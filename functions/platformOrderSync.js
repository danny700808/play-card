'use strict';
const averageCostModel = require('./inventoryAverageCost');
const shipmentPolicy = require('./orderShipmentPolicy');

const { onCall, onRequest, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { defineSecret } = require('firebase-functions/params');
const admin = require('firebase-admin');
const crypto = require('crypto');

const EASYSTORE_ACCESS_TOKEN = defineSecret('EASYSTORE_ACCESS_TOKEN');
const MOMO_API_TOKEN = defineSecret('MOMO_API_TOKEN');
const COUPANG_VENDOR_ID = defineSecret('COUPANG_VENDOR_ID');
const COUPANG_ACCESS_KEY = defineSecret('COUPANG_ACCESS_KEY');
const COUPANG_SECRET_KEY = defineSecret('COUPANG_SECRET_KEY');

const REGION = 'us-central1';
const TIME_ZONE = 'Asia/Taipei';
const EASYSTORE_URL = 'https://www.mingtinghuang.com';
const EASYSTORE_API_BASE = '/api/3.0';
const MOMO_ORDER_URL = 'https://api3p.momo.com.tw/VendorApi/OrderQuery';
const MOMO_PRODUCT_URL = 'https://api3p.momo.com.tw/VendorApi/GoodsQueryByMethod';
const MOMO_STOCK_URL = 'https://api3p.momo.com.tw/VendorApi/GoodsStockModify';
const COUPANG_HOST = 'https://api-gateway.coupang.com';
const VERSION = '2026.09.24-confirmed-shipment-cancellation-v12';
const LOCK_MS = 20 * 60 * 1000;
const DEFAULT_LOOKBACK_DAYS = 4;
const DEFAULT_NET_RATE = 0.87;
const ORDER_COLLECTION = 'opsPlatformOrders';
const RUN_COLLECTION = 'opsPlatformSyncRuns';
const PRODUCT_COLLECTION = 'opsInternalProducts';
const INVENTORY_COLLECTION = 'opsInventoryTransactions';
const SETTINGS_COLLECTION = 'opsSettings';
const RUNTIME_DOC = 'platformOrderSyncRuntime';
const SETTINGS_DOC = 'platformOrderSync';
const ADMIN_EMAILS = new Set(['danny700808@gmail.com']);

function clean(value) {
  return String(value == null ? '' : value).trim();
}

function normalizeSku(value) {
  return clean(value)
    .replace(/^'+/, '')
    .replace(/\u00a0/g, ' ')
    .trim()
    .toUpperCase();
}

function numberOrNull(value) {
  if (value === null || value === undefined || clean(value) === '') return null;
  if (typeof value === 'object') {
    if (value.units !== undefined) {
      const units = Number(value.units);
      const nanos = Number(value.nanos || 0);
      if (Number.isFinite(units) && Number.isFinite(nanos)) return units + nanos / 1000000000;
    }
    for (const key of ['amount', 'value', 'price', 'total', 'quantity']) {
      if (value[key] !== undefined) return numberOrNull(value[key]);
    }
  }
  const parsed = Number(String(value).replace(/,/g, '').replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(parsed) ? parsed : null;
}

function firstValue(object, keys) {
  if (!object || typeof object !== 'object') return '';
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(object, key) && clean(object[key]) !== '') return object[key];
  }
  return '';
}

function deepValue(object, path) {
  let cursor = object;
  for (const part of path) {
    if (!cursor || typeof cursor !== 'object') return '';
    cursor = cursor[part];
  }
  return cursor;
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function extractOrders(payload) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== 'object') return [];
  for (const key of ['orders', 'data', 'items', 'results', 'result', 'list', 'listOrder']) {
    if (Array.isArray(payload[key])) return payload[key];
  }
  if (payload.data && typeof payload.data === 'object') {
    for (const key of ['orders', 'items', 'results', 'result', 'list', 'listOrder']) {
      if (Array.isArray(payload.data[key])) return payload.data[key];
    }
  }
  return [];
}

function extractLineItems(order) {
  if (!order || typeof order !== 'object') return [];
  for (const key of ['line_items', 'lineItems', 'items', 'orderItems', 'listItem', 'details', 'products']) {
    if (Array.isArray(order[key])) return order[key];
  }
  return [];
}

function stableId(value, length = 40) {
  return crypto.createHash('sha256').update(clean(value)).digest('hex').slice(0, length);
}

function parseDate(value) {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (value && typeof value.toDate === 'function') return value.toDate();
  const raw = clean(value);
  if (!raw) return null;
  const compact = raw.match(/^(\d{4})(\d{2})(\d{2})(?:[ T]?(\d{2})(\d{2})(\d{2})?)?$/);
  if (compact) {
    const [, year, month, day, hour = '00', minute = '00', second = '00'] = compact;
    const date = new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}+08:00`);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  // Coupang 有些台灣回傳值沒有時區；後端位於 UTC，必須明確視為台灣時間，否則會多加八小時甚至跨日。
  const taiwanLocal = raw.match(/^(\d{4})[-/](\d{2})[-/](\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$/);
  if (taiwanLocal) {
    const [, year, month, day, hour, minute, second = '00', fraction = ''] = taiwanLocal;
    const millis = fraction ? `.${fraction.slice(0, 3).padEnd(3, '0')}` : '';
    const date = new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}${millis}+08:00`);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  const normalized = /^\d{4}[-/]\d{2}[-/]\d{2}(?: \d{2}:\d{2}(?::\d{2})?)?$/.test(raw)
    ? (raw.includes(' ') ? raw.replace(/\//g, '-').replace(' ', 'T') + '+08:00' : raw.replace(/\//g, '-') + 'T00:00:00+08:00')
    : raw;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? null : date;
}

function taiwanDateParts(value) {
  const date = value instanceof Date ? value : parseDate(value);
  if (!date || Number.isNaN(date.getTime())) return null;
  const fields = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(date).reduce((all, part) => {
    if (part.type !== 'literal') all[part.type] = part.value;
    return all;
  }, {});
  return { year: Number(fields.year), month: Number(fields.month), day: Number(fields.day) };
}

function isoDay(date) {
  const parts = taiwanDateParts(date);
  if (!parts) return '';
  return `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
}

function formatTaiwanDayForCoupang(date) {
  return `${isoDay(date)}+08:00`;
}

function formatTaiwanDateTime(date) {
  const source = date instanceof Date ? date : parseDate(date);
  if (!source || Number.isNaN(source.getTime())) return '';
  const fields = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }).formatToParts(source).reduce((all, part) => {
    if (part.type !== 'literal') all[part.type] = part.value;
    return all;
  }, {});
  return `${fields.year}-${fields.month}-${fields.day} ${fields.hour}:${fields.minute}:${fields.second}`;
}

function inferMomoOrderDateFromNumber(orderNo, referenceDate = new Date()) {
  // MOMO 訂單編號如 66071500721372 的第 3～6 碼為 MMDD；僅在 API 沒帶 orderDate 時使用，
  // 絕不以「本次同步時間」替代。跨年時若推得日期落在未來，回推一年。
  const digits = clean(orderNo).replace(/\D/g, '');
  const match = digits.match(/^\d{2}(\d{2})(\d{2})\d{6,}$/);
  if (!match) return null;
  const month = Number(match[1]), day = Number(match[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const referenceParts = taiwanDateParts(referenceDate);
  if (!referenceParts) return null;
  let year = referenceParts.year;
  let candidate = parseDate(`${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
  const candidateParts = taiwanDateParts(candidate);
  if (!candidateParts || candidateParts.month !== month || candidateParts.day !== day) return null;
  if (candidate.getTime() > referenceDate.getTime() + 2 * 24 * 60 * 60 * 1000) {
    candidate = parseDate(`${year - 1}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
  }
  return candidate;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJson(url, options = {}, label = 'API', retries = 2) {
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await fetch(url, options);
      const text = await response.text();
      let data = {};
      if (text.trim()) {
        try {
          data = JSON.parse(text);
        } catch (_) {
          throw new Error(`${label} HTTP ${response.status} 回傳不是 JSON：${text.slice(0, 600)}`);
        }
      }
      if (!response.ok) {
        const message = clean(data.errorMessage || data.message || text).slice(0, 800);
        throw new Error(`${label} HTTP ${response.status}：${message}`);
      }
      if (data && clean(data.errorMessage)) throw new Error(`${label}：${clean(data.errorMessage).slice(0, 800)}`);
      return data;
    } catch (error) {
      lastError = error;
      if (attempt >= retries) break;
      await sleep(Math.min(8000, 800 * (2 ** attempt)));
    }
  }
  throw lastError || new Error(`${label} 無法連線`);
}

const RETURN_REVIEW_KEYWORDS = [
  '退貨', '退款', '已退貨', '已退款', '退訂',
  'refund', 'refunded', 'return', 'returned', 'restocked'
];

const CANCELLED_ORDER_KEYWORDS = [
  '取消', '客戶取消', '買家取消', '賣家取消', '已取消', '取消完成',
  '作廢', '已作廢', '無效', '未成立', '交易失敗', '付款失敗', '付款逾期', '逾期未付',
  'cancel', 'canceled', 'cancelled', 'cancellation', 'void', 'voided',
  'failed', 'failure', 'expired', 'payment failed'
];

// 「未付款／unpaid」只是付款進度，不代表訂單取消。
// EasyStore 貨到付款在出貨、送達前都可能維持 unpaid，仍是有效成交訂單。

// 「退貨」必須是商品已出庫後的退回；尚未出貨前的退款／不要商品，一律視為取消訂單。
const FULFILLMENT_EVIDENCE_KEYWORDS = [
  '出貨確認', '已出貨', '出貨完成', '配送中', '配送結束', '已配送', '送達', '已送達', '已收貨', '已簽收',
  'shipped', 'shipping', 'departure', 'delivering', 'delivered', 'final_delivery', 'final delivery', 'delivery completed'
];

function hasFulfillmentEvidence(line) {
  return shipmentPolicy.shipmentState(line) === 'shipped';
}

function orderLifecycle(line) {
  const text = [line.orderStatus, line.paymentStatus, line.receiptStatus]
    .map((value) => clean(value).toLowerCase()).join(' ');
  if (shipmentPolicy.isClaim(line)) return 'return-candidate';
  if (CANCELLED_ORDER_KEYWORDS.some((keyword) => text.includes(keyword))) return 'cancelled';
  const quantity = Math.round(Number(line.quantity || 0));
  const gross = Number(line.grossAmount || 0);
  if ((!Number.isFinite(quantity) || quantity <= 0) && (!Number.isFinite(gross) || gross <= 0)) return 'cancelled';
  return 'active';
}

function isFreightLine(line) {
  if (line.platform !== 'MOMO') return false;
  const text = [line.sku, line.productName, line.variantName, line.note].map((value) => clean(value).toLowerCase()).join(' ');
  return ['運費', '物流費', '配送費', '宅配費', '超取費', 'shipping', 'freight', 'delivery fee']
    .some((keyword) => text.includes(keyword));
}

function validLine(line) {
  const quantity = Math.round(Number(line.quantity || 0));
  if (!Number.isFinite(quantity) || quantity <= 0) return false;
  if (orderLifecycle(line) !== 'active' || isFreightLine(line)) return false;
  return true;
}

function lineKey(line) {
  return stableId([
    line.platform,
    line.externalOrderId || line.externalOrderNo,
    line.externalLineId || line.sku || 'line'
  ].join('|'));
}

function normalizeLine(base) {
  const quantity = Math.max(0, Math.round(Number(base.quantity || 0)));
  const unitPrice = Math.max(0, Number(base.unitPrice || 0));
  const grossAmount = Math.max(0, Number(base.grossAmount != null ? base.grossAmount : unitPrice * quantity));
  const platform = clean(base.platform);
  const externalOrderId = clean(base.externalOrderId || base.externalOrderNo);
  const reportedOrderedAt = parseDate(base.orderedAt);
  const momoInferredAt = platform === 'MOMO' ? inferMomoOrderDateFromNumber(externalOrderId, reportedOrderedAt || new Date()) : null;
  const incomingDateSource = clean(base.orderDateSource);
  const normalizedIncomingDateSource = incomingDateSource.toLowerCase();
  const momoTrustedTimestamp = normalizedIncomingDateSource === 'momo-api-order-date';
  const momoDateMismatch = !!(momoInferredAt && (!reportedOrderedAt || isoDay(momoInferredAt) !== isoDay(reportedOrderedAt)));
  const useMomoInferredDate = !!(momoInferredAt && (momoDateMismatch || !momoTrustedTimestamp || base.orderTimeEstimated === true));
  const syncReferenceAt = parseDate(base.syncReferenceAt);
  const trustedDateSource = (platform === 'EasyStore' && normalizedIncomingDateSource === 'easystore-created-at')
    || (platform === 'Coupang' && normalizedIncomingDateSource === 'coupang-ordered-at')
    || (platform === 'MOMO' && momoTrustedTimestamp);
  const looksLikeSyncTimestamp = !!(reportedOrderedAt && syncReferenceAt && Math.abs(reportedOrderedAt.getTime() - syncReferenceAt.getTime()) <= 15 * 60 * 1000);
  const explicitlyUntrustedSource = ['sync', 'sync-time', 'synchronized-at', 'legacy-sync', 'missing', 'unknown'].includes(normalizedIncomingDateSource);
  const validatedAgentTimestamp = platform !== 'MOMO' && !!reportedOrderedAt && !looksLikeSyncTimestamp && !explicitlyUntrustedSource;
  const rejectUntrustedTimestamp = platform !== 'MOMO' && !trustedDateSource && !validatedAgentTimestamp;
  const parsedOrderedAt = platform === 'MOMO'
    ? (useMomoInferredDate ? momoInferredAt : (momoTrustedTimestamp ? reportedOrderedAt : null))
    : (rejectUntrustedTimestamp ? null : reportedOrderedAt);
  // 不可再用 new Date() 補下單時間，否則舊訂單會全部變成「本次同步時間」。
  const orderedAt = parsedOrderedAt || new Date(0);
  const line = {
    platform,
    externalOrderId,
    externalOrderNo: clean(base.externalOrderNo || base.externalOrderId),
    externalLineId: clean(base.externalLineId),
    orderedAt,
    hasOriginalOrderDate: !!parsedOrderedAt,
    orderDateSource: rejectUntrustedTimestamp ? (looksLikeSyncTimestamp ? 'sync-time-rejected' : 'untrusted-time-rejected') : (useMomoInferredDate ? 'momo-order-number-inferred' : (trustedDateSource ? normalizedIncomingDateSource : (validatedAgentTimestamp ? 'agent-order-time-validated' : 'missing'))),
    orderTimeEstimated: useMomoInferredDate || base.orderTimeEstimated === true,
    orderDateRepaired: useMomoInferredDate && !!reportedOrderedAt,
    reportedOrderedAt: (useMomoInferredDate || rejectUntrustedTimestamp) && reportedOrderedAt ? reportedOrderedAt.toISOString() : clean(base.reportedOrderedAt),
    statusUpdatedAt: parseDate(base.statusUpdatedAt) || null,
    sku: normalizeSku(base.sku),
    productName: clean(base.productName),
    variantName: clean(base.variantName),
    quantity,
    unitPrice,
    grossAmount,
    currency: clean(base.currency) || 'TWD',
    orderStatus: clean(base.orderStatus),
    paymentStatus: clean(base.paymentStatus),
    fulfillmentStatus: clean(base.fulfillmentStatus),
    shippingStatus: clean(base.shippingStatus),
    releaseStatus: clean(base.releaseStatus),
    receiptStatus: clean(base.receiptStatus),
    cancellationEventId: clean(base.cancellationEventId),
    cancellationQuantity: numberOrNull(base.cancellationQuantity),
    cancellationConfirmed: base.cancellationConfirmed === true,
    confirmedUnshipped: base.confirmedUnshipped === true,
    shipmentConfirmed: base.shipmentConfirmed === true,
    customerName: clean(base.customerName),
    note: clean(base.note),
    platformIds: base.platformIds && typeof base.platformIds === 'object' ? base.platformIds : {}
  };
  const dateFields = ['paidAt', 'shippedAt', 'completedAt', 'settledAt', 'refundedAt', 'cancelledAt'];
  dateFields.forEach((field) => {
    const value = parseDate(base[field]);
    if (value) line[field] = value;
  });
  const actualSettledAmount = numberOrNull(base.actualSettledAmount);
  const refundAmount = numberOrNull(base.refundAmount);
  if (actualSettledAmount != null) line.actualSettledAmount = Math.max(0, actualSettledAmount);
  if (refundAmount != null) line.refundAmount = Math.max(0, refundAmount);
  line.lifecycle = isFreightLine(line) ? 'freight' : orderLifecycle(line);
  line.validSale = line.hasOriginalOrderDate && validLine(line);
  line.id = lineKey(line);
  return line;
}

function orderDateTrust(row) {
  const date = parseDate(row && row.orderedAt);
  if (!date) return 0;
  const source = clean(row && row.orderDateSource).toLowerCase();
  if (['easystore-created-at', 'coupang-ordered-at', 'momo-api-order-date'].includes(source)) return 4;
  if (source === 'momo-order-number-inferred') return 3;
  if (source === 'agent-order-time-validated') return 2;
  if (source === 'platform' && row && row.hasOriginalOrderDate === true) {
    const seen = parseDate(row.firstSeenAt || row.lastSeenAt);
    if (seen && Math.abs(date.getTime() - seen.getTime()) > 15 * 60 * 1000) return 1;
  }
  return 0;
}

function resolvedOrderDateFields(existing, incoming) {
  const existingTrust = orderDateTrust(existing);
  const incomingTrust = orderDateTrust(incoming);
  const useExisting = existingTrust > 0 && existingTrust >= incomingTrust;
  const selected = useExisting ? existing : incoming;
  const selectedDate = parseDate(selected && selected.orderedAt) || new Date(0);
  return {
    orderedAt: admin.firestore.Timestamp.fromDate(selectedDate),
    hasOriginalOrderDate: orderDateTrust(selected) > 0,
    orderDateSource: clean(selected && selected.orderDateSource) || 'missing',
    orderTimeEstimated: selected && selected.orderTimeEstimated === true,
    orderDateRepaired: selected && selected.orderDateRepaired === true,
    reportedOrderedAt: clean(selected && selected.reportedOrderedAt)
  };
}

function lineWithExistingOrderDate(line, existing) {
  if (line && line.hasOriginalOrderDate === true) return line;
  if (orderDateTrust(existing) <= 0) return line;
  const hydrated = {
    ...line,
    orderedAt: parseDate(existing.orderedAt),
    hasOriginalOrderDate: true,
    orderDateSource: clean(existing.orderDateSource),
    orderTimeEstimated: existing.orderTimeEstimated === true,
    orderDateRepaired: existing.orderDateRepaired === true,
    reportedOrderedAt: clean(existing.reportedOrderedAt)
  };
  hydrated.lifecycle = isFreightLine(hydrated) ? 'freight' : orderLifecycle(hydrated);
  hydrated.validSale = validLine(hydrated);
  return hydrated;
}

function easyStoreShipmentFields(order) {
  const fulfillments = Array.isArray(order.fulfillments) ? order.fulfillments : [];
  const shipmentConfirmed = ['fulfilled','partial','partially_fulfilled'].includes(clean(order.fulfillment_status).toLowerCase()) || fulfillments.some(f => ['success','fulfilled','shipped','in_transit','delivered','customer_picked_up'].includes(clean(f.status).toLowerCase()));
  const cancelled = !!parseDate(order.cancelled_at || order.canceled_at) || order.is_cancelled === true;
  return {
    fulfillmentStatus: clean(order.fulfillment_status),
    shipmentConfirmed,
    cancellationConfirmed: cancelled,
    // Explicit full cancellation + complete empty fulfillment history, not merely an absent timestamp.
    confirmedUnshipped: !shipmentConfirmed && (order.fulfillment_status === 'unfulfilled' || (cancelled && Array.isArray(order.fulfillments) && fulfillments.length === 0)),
  };
}

async function fetchEasyStoreOrders(start, end, token) {
  if (!clean(token)) throw new Error('EasyStore Access Token 尚未設定');
  const lines = [];
  const seen = new Set();
  for (let page = 1; page <= 50; page += 1) {
    const params = new URLSearchParams({
      page: String(page),
      limit: '100',
      // EasyStore 文件要求以店鋪時間的 YYYY-MM-DD HH:mm:ss 篩選，不能傳 UTC ISO 字串。
      created_at_min: formatTaiwanDateTime(start),
      created_at_max: formatTaiwanDateTime(end)
    });
    const url = `${EASYSTORE_URL}${EASYSTORE_API_BASE}/orders.json?${params.toString()}`;
    const payload = await fetchJson(url, {
      method: 'GET',
      headers: {
        'EasyStore-Access-Token': token,
        Accept: 'application/json',
        'Content-Type': 'application/json'
      }
    }, 'EasyStore 訂單');
    const orders = extractOrders(payload);
    if (!orders.length) break;
    let added = 0;
    for (const listedOrder of orders) {
      let order = listedOrder;
      const orderId = clean(firstValue(order, ['id', 'order_id', 'number', 'order_number', 'name']));
      if (!orderId || seen.has(orderId)) continue;
      seen.add(orderId);
      added += 1;
      const orderNo = clean(firstValue(order, ['number', 'order_number', 'name', 'ref', 'reference'])) || orderId;
      let items = extractLineItems(order);
      if (!items.length) {
        const detailUrl = `${EASYSTORE_URL}${EASYSTORE_API_BASE}/orders/${encodeURIComponent(orderId)}.json`;
        const detailPayload = await fetchJson(detailUrl, {
          method: 'GET',
          headers: {
            'EasyStore-Access-Token': token,
            Accept: 'application/json',
            'Content-Type': 'application/json'
          }
        }, `EasyStore 訂單 ${orderId} 明細`);
        const detailOrder = detailPayload && (detailPayload.order || detailPayload.data || detailPayload);
        if (detailOrder && typeof detailOrder === 'object') order = { ...order, ...detailOrder };
        items = extractLineItems(order);
      }
      if (!items.length) throw new Error(`EasyStore 訂單 ${orderNo} 沒有商品明細，不能宣告本次抓取完整。`);
      // 只用原始下單時間；updated_at 是物流／付款狀態的更新時間，不能當成今天新訂單。
      const orderedAt = firstValue(order, ['created_at', 'created_on', 'createdAt', 'order_date', 'date']);
      if (!parseDate(orderedAt)) throw new Error(`EasyStore 訂單 ${orderNo} 缺少 created_at，不能用同步時間代替。`);
      const orderStatus = firstValue(order, ['status', 'order_status', 'fulfillment_status']);
      const paymentStatus = firstValue(order, ['financial_status', 'payment_status', 'paid_status']);
      const customerName = clean([
        deepValue(order, ['customer', 'first_name']),
        deepValue(order, ['customer', 'last_name'])
      ].filter(Boolean).join(' ')) || clean(firstValue(order, ['customer_name', 'buyer_name']));
      items.forEach((item, index) => {
        const product = item.product && typeof item.product === 'object' ? item.product : {};
        const variant = item.variant && typeof item.variant === 'object' ? item.variant : {};
        const quantity = numberOrNull(firstValue(item, ['quantity', 'qty', 'fulfillable_quantity'])) || 0;
        const unitPrice = numberOrNull(firstValue(item, ['price', 'unit_price', 'selling_price', 'final_price'])) || 0;
        const subtotal = numberOrNull(firstValue(item, ['subtotal', 'total', 'line_price', 'total_price']));
        lines.push(normalizeLine({
          platform: 'EasyStore',
          externalOrderId: orderId,
          externalOrderNo: orderNo,
          externalLineId: firstValue(item, ['id', 'line_item_id', 'item_id']) || `${index + 1}`,
          orderedAt,
          orderDateSource: 'easystore-created-at',
          paidAt: firstValue(order, ['paid_at', 'paidAt', 'payment_paid_at', 'processed_at']),
          ...easyStoreShipmentFields(order),
          shippedAt: firstValue(order, ['shipped_at', 'fulfilled_at', 'fulfillment_at', 'shipment_at']),
          completedAt: firstValue(order, ['completed_at', 'closed_at', 'delivered_at']),
          settledAt: firstValue(order, ['settled_at', 'payout_at', 'paid_out_at', 'remitted_at']),
          refundedAt: firstValue(order, ['refunded_at', 'refund_at']),
          cancelledAt: firstValue(order, ['cancelled_at', 'canceled_at']),
          actualSettledAmount: firstValue(order, ['actual_settlement_amount', 'payout_amount', 'paid_out_amount', 'remittance_amount']),
          refundAmount: firstValue(order, ['total_refunded', 'refund_amount', 'refunded_amount']),
          sku: firstValue(item, ['sku', 'code', 'product_sku', 'variant_sku']) || firstValue(variant, ['sku', 'code']) || firstValue(product, ['sku', 'code']),
          productName: firstValue(item, ['title', 'name', 'product_title', 'product_name']) || firstValue(product, ['title', 'name']),
          variantName: firstValue(item, ['variant_title', 'variant_name', 'option', 'option_name']) || firstValue(variant, ['title', 'name']),
          quantity,
          unitPrice,
          grossAmount: subtotal == null ? quantity * unitPrice : subtotal,
          currency: firstValue(order, ['currency', 'currency_code']) || 'TWD',
          orderStatus,
          paymentStatus,
          customerName,
          platformIds: {
            productId: clean(firstValue(item, ['product_id', 'productId']) || firstValue(product, ['id', 'product_id'])),
            variantId: clean(firstValue(item, ['variant_id', 'variantId']) || firstValue(variant, ['id', 'variant_id']))
          }
        }));
      });
    }
    if (page === 50 && orders.length >= 100 && added > 0) throw new Error('EasyStore 訂單超過 50 頁，已停止以避免把不完整結果當成完整同步。');
    if (orders.length < 100 || added === 0) break;
    await sleep(120);
  }
  return lines;
}

function momoHeaders(token) {
  return {
    Authorization: `Bearer ${clean(token).replace(/^Bearer\s+/i, '')}`,
    'Content-Type': 'application/json',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36'
  };
}

async function momoPost(url, token, body, label) {
  if (!clean(token)) throw new Error('MOMO API Token 尚未設定');
  return fetchJson(url, {
    method: 'POST',
    headers: momoHeaders(token),
    body: JSON.stringify(body)
  }, label || 'MOMO API');
}

async function fetchMomoOrders(start, end, token) {
  const lines = [];
  for (let page = 1; page <= 30; page += 1) {
    const body = {
      queryDateType: 'OrderDate',
      fromDate: isoDay(start),
      toDate: isoDay(end),
      deliveryType: 'All',
      storeDeliveryType: 'All',
      orderStatus: 'All',
      pageIndex: page,
      maxPerPage: 100
    };
    const payload = await momoPost(MOMO_ORDER_URL, token, body, 'MOMO 訂單');
    const orders = extractOrders(payload);
    if (!orders.length) break;
    for (const order of orders) {
      const orderId = clean(firstValue(order, ['orderNo', 'orderCode', 'orderId', 'id']));
      let items = extractLineItems(order);
      if (!items.length && ['goodsNo', 'goodsCode', 'goodsdtCode', 'entpGoodsNo', 'goodsName'].some((key) => order[key] !== undefined)) items = [order];
      // 僅接受 MOMO 的原始下單欄位；部分回傳把 orderDate 放在商品明細，
      // 但 lastProcDate、shipDate 等流程更新時間一律不得改寫下單日。
      const platformOrderDate = firstValue(order, ['orderDate', 'orderTime', 'createdAt', 'date']) || firstValue(items[0] || {}, ['orderDate', 'orderTime', 'createdAt', 'date']);
      const orderedAt = platformOrderDate || inferMomoOrderDateFromNumber(orderId, end);
      const orderDateSource = platformOrderDate ? 'momo-api-order-date' : 'momo-order-number-inferred';
      if (!parseDate(orderedAt)) continue;
      items.forEach((item, index) => {
        const quantity = numberOrNull(firstValue(item, ['quantity', 'qty', 'orderQty', 'salesQty'])) || 0;
        const subtotal = numberOrNull(firstValue(item, ['orderAmount', 'totalPrice', 'subtotal', 'amount']));
        const unitPrice = numberOrNull(firstValue(item, ['price', 'salePrice', 'unitPrice'])) || (quantity > 0 && subtotal != null ? subtotal / quantity : 0);
        const goodsCode = clean(firstValue(item, ['goodsNo', 'goodsCode', 'productCode']));
        const goodsdtCode = clean(firstValue(item, ['goodsdtCode']));
        const entpGoodsNo = clean(firstValue(item, ['entpGoodsNo', 'sku']));
        lines.push(normalizeLine({
          platform: 'MOMO',
          externalOrderId: orderId,
          externalOrderNo: orderId,
          externalLineId: firstValue(item, ['orderSeq', 'orderDtlNo', 'lineId']) || `${goodsCode}|${goodsdtCode}|${index + 1}`,
          orderedAt: firstValue(item, ['orderDate']) || orderedAt,
          orderDateSource: firstValue(item, ['orderDate']) ? 'momo-api-order-date' : orderDateSource,
          paidAt: firstValue(item, ['paymentDate', 'payDate', 'paidDate']) || firstValue(order, ['paymentDate', 'payDate', 'paidAt']),
          shippedAt: firstValue(item, ['shipDate', 'shippingDate', 'outboundDate']) || firstValue(order, ['shipDate', 'shippingDate']),
          completedAt: firstValue(item, ['deliveryCompleteDate', 'finishDate', 'completeDate']) || firstValue(order, ['deliveryCompleteDate', 'finishDate', 'completeDate']),
          settledAt: firstValue(item, ['settlementDate', 'remittanceDate', 'payOutDate']) || firstValue(order, ['settlementDate', 'remittanceDate', 'payOutDate']),
          refundedAt: firstValue(item, ['refundDate', 'returnCompleteDate']) || firstValue(order, ['refundDate', 'returnCompleteDate']),
          cancelledAt: firstValue(item, ['cancelDate', 'cancelledAt']) || firstValue(order, ['cancelDate', 'cancelledAt']),
          actualSettledAmount: firstValue(item, ['settlementAmount', 'remittanceAmount', 'actualSettlementAmount']) || firstValue(order, ['settlementAmount', 'remittanceAmount', 'actualSettlementAmount']),
          refundAmount: firstValue(item, ['refundAmount', 'returnAmount']) || firstValue(order, ['refundAmount', 'returnAmount']),
          statusUpdatedAt: firstValue(item, ['lastProcDate', 'statusUpdatedAt']) || firstValue(order, ['lastProcDate', 'updatedAt']),
          sku: entpGoodsNo || (goodsCode && goodsdtCode ? `${goodsCode}-${goodsdtCode}` : goodsCode || goodsdtCode),
          productName: firstValue(item, ['goodsName', 'productName', 'name']),
          variantName: [firstValue(item, ['goodsInfo1', 'goodsdtInfo', 'optionName', 'specName']), firstValue(item, ['goodsInfo2'])].filter(Boolean).join(' / '),
          quantity,
          unitPrice,
          grossAmount: subtotal == null ? quantity * unitPrice : subtotal,
          currency: 'TWD',
          orderStatus: firstValue(item, ['itemStatus', 'shipStatus']) || firstValue(order, ['orderStatus', 'status']),
          paymentStatus: '',
          customerName: firstValue(item, ['customerName', 'receiverName']) || firstValue(order, ['customerName', 'buyerName', 'memberName']),
          note: firstValue(item, ['customerDeliveryMessage', 'storeReturnMessage', 'returnReason']),
          platformIds: { goodsCode, goodsdtCode, entpGoodsNo }
        }));
      });
    }
    if (page === 30 && orders.length >= 100) throw new Error('MOMO 訂單超過 30 頁，已停止以避免把不完整結果當成完整同步。');
    if (orders.length < 100) break;
    await sleep(120);
  }
  return lines;
}

function coupangSignedDate() {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z').slice(2);
}

function coupangAuth(method, path, query, accessKey, secretKey) {
  const signedDate = coupangSignedDate();
  const message = signedDate + method.toUpperCase() + path + (query || '');
  const signature = crypto.createHmac('sha256', secretKey).update(message).digest('hex');
  return `CEA algorithm=HmacSHA256, access-key=${accessKey}, signed-date=${signedDate}, signature=${signature}`;
}

async function coupangRequest(config, method, path, queryParams, body, label) {
  const params = new URLSearchParams();
  Object.entries(queryParams || {}).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') params.append(key, String(value));
  });
  const query = params.toString();
  const url = COUPANG_HOST + path + (query ? `?${query}` : '');
  return fetchJson(url, {
    method,
    headers: {
      Authorization: coupangAuth(method, path, query, config.accessKey, config.secretKey),
      'Content-Type': 'application/json;charset=UTF-8',
      Accept: 'application/json',
      'X-EXTENDED-TIMEOUT': '90000',
      'X-MARKET': 'TW',
      'X-Requested-By': config.vendorId
    },
    body: body == null ? undefined : JSON.stringify(body)
  }, label || 'Coupang API');
}

function coupangOrders(payload) {
  if (Array.isArray(payload)) return { rows: payload, nextToken: '' };
  if (!payload || typeof payload !== 'object') return { rows: [], nextToken: '' };
  const data = payload.data;
  if (Array.isArray(data)) return { rows: data, nextToken: clean(payload.nextToken || payload.nextPageToken) };
  if (data && typeof data === 'object') {
    for (const key of ['orders', 'items', 'results']) {
      if (Array.isArray(data[key])) return { rows: data[key], nextToken: clean(data.nextToken || payload.nextToken) };
    }
  }
  return { rows: extractOrders(payload), nextToken: clean(payload.nextToken) };
}

async function fetchCoupangOrders(start, end, config) {
  if (![config.vendorId, config.accessKey, config.secretKey].every(clean)) throw new Error('Coupang API 憑證尚未設定完整');
  const statuses = ['ACCEPT', 'INSTRUCT', 'DEPARTURE', 'DELIVERING', 'FINAL_DELIVERY', 'NONE_TRACKING'];
  const path = `/v2/providers/openapi/apis/api/v5/vendors/${encodeURIComponent(config.vendorId)}/ordersheets`;
  const all = [];
  const seen = new Set();
  for (const status of statuses) {
    let nextToken = '';
    for (let page = 1; page <= 30; page += 1) {
      const payload = await coupangRequest(config, 'GET', path, {
        createdAtFrom: formatTaiwanDayForCoupang(start),
        createdAtTo: formatTaiwanDayForCoupang(end),
        status,
        isCod: '',
        maxPerPage: 50,
        nextToken
      }, null, 'Coupang 訂單');
      const parsed = coupangOrders(payload);
      if (!parsed.rows.length) break;
      for (const order of parsed.rows) {
        const marker = clean(firstValue(order, ['shipmentBoxId', 'orderId', 'id'])) || stableId(JSON.stringify(order), 24);
        if (seen.has(marker)) continue;
        seen.add(marker);
        all.push(order);
      }
      if (!parsed.nextToken || parsed.nextToken === nextToken) break;
      if (page === 30) throw new Error(`Coupang ${status} 訂單超過 30 頁，已停止以避免把不完整結果當成完整同步。`);
      nextToken = parsed.nextToken;
      await sleep(120);
    }
  }
  const lines = [];
  for (const order of all) {
    const orderId = clean(firstValue(order, ['orderId', 'id']) || firstValue(order, ['shipmentBoxId']));
    const shipmentBoxId = clean(firstValue(order, ['shipmentBoxId']));
    // paidAt 只是付款完成；沒有真正下單時間的資料不可被誤當成今天下單。
    const orderedAt = firstValue(order, ['orderedAt', 'createdAt', 'order_date']);
    if (!parseDate(orderedAt)) continue;
    const items = Array.isArray(order.orderItems) ? order.orderItems : extractLineItems(order);
    items.forEach((item, index) => {
      const quantity = numberOrNull(firstValue(item, ['shippingCount', 'quantity', 'qty'])) || 0;
      const unitPrice = numberOrNull(firstValue(item, ['salesPrice', 'salePrice', 'price'])) || 0;
      const subtotal = numberOrNull(firstValue(item, ['orderPrice', 'totalPrice', 'subtotal']));
      const vendorItemId = clean(firstValue(item, ['vendorItemId', 'vendoritemid']));
      lines.push(normalizeLine({
        platform: 'Coupang',
        externalOrderId: orderId || shipmentBoxId,
        externalOrderNo: orderId || shipmentBoxId,
        externalLineId: vendorItemId || `${index + 1}`,
        orderedAt,
        orderDateSource: 'coupang-ordered-at',
        paidAt: firstValue(order, ['paidAt', 'paymentCompletedAt']),
        shippedAt: firstValue(order, ['shippedAt', 'departureAt', 'shipmentAt']),
        completedAt: firstValue(order, ['deliveredAt', 'completedAt', 'finalDeliveryAt']),
        settledAt: firstValue(order, ['settledAt', 'payoutAt', 'remittanceAt']),
        refundedAt: firstValue(order, ['refundedAt', 'returnedAt', 'refundCompletedAt']),
        cancelledAt: firstValue(order, ['cancelledAt', 'canceledAt']),
        actualSettledAmount: firstValue(order, ['actualSettlementAmount', 'payoutAmount', 'remittanceAmount']),
        refundAmount: firstValue(order, ['refundAmount', 'refundedAmount']),
        statusUpdatedAt: firstValue(order, ['updatedAt', 'statusUpdatedAt']),
        sku: firstValue(item, ['externalVendorSkuCode', 'externalVendorSku', 'externalVendorSKU', 'sellerProductItemCode', 'sellerProductCode']) || vendorItemId,
        productName: firstValue(item, ['sellerProductName', 'vendorItemName', 'productName', 'name']),
        variantName: firstValue(item, ['sellerProductItemName', 'vendorItemPackageName', 'itemName', 'optionName']),
        quantity,
        unitPrice,
        grossAmount: subtotal == null ? quantity * unitPrice : subtotal,
        currency: 'TWD',
        orderStatus: firstValue(order, ['status', 'order_status']),
        paymentStatus: firstValue(order, ['status']),
        customerName: deepValue(order, ['orderer', 'name']) || deepValue(order, ['receiver', 'name']),
        platformIds: { vendorItemId, shipmentBoxId }
      }));
    });
  }
  return lines;
}

function normalizeCostLayers(value) {
  return asArray(value).map((layer, index) => {
    const quantity = Math.max(0, Number(firstValue(layer || {}, ['qtyRemaining', 'remainingQty', 'qty', 'quantity']) || 0));
    const unitCost = numberOrNull(firstValue(layer || {}, ['unitCost', 'cost', 'purchasePrice']));
    return {
      layerId: clean(firstValue(layer || {}, ['layerId', 'id'])) || `L${index}`,
      qtyRemaining: quantity,
      originalQty: Math.max(quantity, Number(firstValue(layer || {}, ['originalQty', 'qty', 'quantity']) || quantity)),
      unitCost,
      costKnown: layer && layer.costKnown !== false && unitCost != null,
      receivedAt: firstValue(layer || {}, ['receivedAt', 'date', 'createdAt']) || '1970-01-01T00:00:00.000Z',
      referenceType: clean(firstValue(layer || {}, ['referenceType', 'source'])) || 'unknown',
      referenceId: clean(firstValue(layer || {}, ['referenceId', 'sourceId']))
    };
  }).filter((layer) => layer.qtyRemaining > 0).sort((a, b) => {
    const da = parseDate(a.receivedAt) || new Date(0);
    const db = parseDate(b.receivedAt) || new Date(0);
    return da - db;
  });
}

function materializeCostLayers(raw) {
  const current = Math.max(0, Number(raw.currentStock || 0));
  const layers = normalizeCostLayers(raw.costLayers);
  let tracked = layers.reduce((total, layer) => total + layer.qtyRemaining, 0);
  if (tracked < current) {
    const fallback = numberOrNull(firstValue(raw, ['averageCost', 'latestPurchaseCost', 'purchasePrice']));
    layers.push({
      layerId: `fallback_${stableId(`${current}|${fallback}`, 16)}`,
      qtyRemaining: current - tracked,
      originalQty: current - tracked,
      unitCost: fallback,
      costKnown: fallback != null,
      receivedAt: '1970-01-01T00:00:00.000Z',
      referenceType: 'fallback',
      referenceId: 'LEGACY'
    });
    tracked = current;
  }
  if (tracked > current) {
    let extra = tracked - current;
    for (let index = layers.length - 1; index >= 0 && extra > 0; index -= 1) {
      const take = Math.min(extra, layers[index].qtyRemaining);
      layers[index].qtyRemaining -= take;
      extra -= take;
    }
  }
  return layers.filter((layer) => layer.qtyRemaining > 0);
}

function consumeFifoAllowNegative(raw, quantity) { return averageCostModel.consume(raw,quantity,true); }

async function readSettings(db) {
  const snap = await db.collection(SETTINGS_COLLECTION).doc(SETTINGS_DOC).get();
  const raw = snap.exists ? snap.data() || {} : {};
  return {
    enabled: raw.enabled !== false,
    applyInventory: raw.applyInventory !== false,
    officialInventoryStartAt: parseDate(raw.officialInventoryStartAt),
    lookbackDays: Math.min(30, Math.max(1, Number(raw.lookbackDays || DEFAULT_LOOKBACK_DAYS))),
    estimatedNetRate: Math.min(1, Math.max(0, Number(raw.estimatedNetRate || DEFAULT_NET_RATE))),
    initializeBaselineOnFirstRun: raw.initializeBaselineOnFirstRun !== false,
    missingBeforeReverse: Math.min(5, Math.max(1, Number(raw.missingBeforeReverse || 2))),
    platforms: {
      EasyStore: !(raw.platforms && raw.platforms.EasyStore === false),
      MOMO: !(raw.platforms && raw.platforms.MOMO === false),
      Coupang: !(raw.platforms && raw.platforms.Coupang === false)
    }
  };
}

async function ensureOfficialInventoryMode(db) {
  const ref = db.collection(SETTINGS_COLLECTION).doc(SETTINGS_DOC);
  return db.runTransaction(async (transaction) => {
    const snap = await transaction.get(ref);
    const raw = snap.exists ? snap.data() || {} : {};
    const patch = {};
    if (raw.applyInventory !== true) patch.applyInventory = true;
    if (raw.backfillUnappliedValidOrders !== true) patch.backfillUnappliedValidOrders = true;
    if (!parseDate(raw.officialInventoryStartAt)) {
      patch.officialInventoryStartAt = admin.firestore.FieldValue.serverTimestamp();
    }
    if (Object.keys(patch).length) {
      patch.officialInventoryModeEnabledAt = admin.firestore.FieldValue.serverTimestamp();
      patch.updatedAt = admin.firestore.FieldValue.serverTimestamp();
      patch.updatedBy = 'platform-order-sync-normal-deduct-migration';
      patch.version = VERSION;
      transaction.set(ref, patch, { merge: true });
    }
    return true;
  });
}

async function acquireLock(db, trigger) {
  const ref = db.collection(SETTINGS_COLLECTION).doc(RUNTIME_DOC);
  const now = Date.now();
  return db.runTransaction(async (transaction) => {
    const snap = await transaction.get(ref);
    const row = snap.exists ? snap.data() || {} : {};
    const lockedUntil = row.lockedUntil && typeof row.lockedUntil.toMillis === 'function' ? row.lockedUntil.toMillis() : Number(row.lockedUntilMs || 0);
    if (lockedUntil > now) throw new Error('平台訂單同步正在執行，請稍後再試。');
    const runId = `RUN-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${stableId(`${now}|${trigger}`, 6)}`;
    transaction.set(ref, {
      lockedUntil: admin.firestore.Timestamp.fromMillis(now + LOCK_MS),
      lockedUntilMs: now + LOCK_MS,
      currentRunId: runId,
      currentTrigger: trigger,
      startedAt: admin.firestore.FieldValue.serverTimestamp(),
      version: VERSION
    }, { merge: true });
    return { ref, runId };
  });
}

async function releaseLock(lock, result) {
  await lock.ref.set({
    lockedUntil: admin.firestore.Timestamp.fromMillis(0),
    lockedUntilMs: 0,
    currentRunId: admin.firestore.FieldValue.delete(),
    lastRunId: lock.runId,
    lastStatus: result.status,
    lastSummary: result.summary || {},
    lastFinishedAt: admin.firestore.FieldValue.serverTimestamp(),
    version: VERSION
  }, { merge: true });
}

async function loadProducts(db, indexOnly = false) {
  // Order matching needs identities, not product descriptions, images, or full cost histories.
  const collection = db.collection(PRODUCT_COLLECTION);
  const query = indexOnly ? collection.select('enabled','internalSku','sku','code','productCode','onlinePackSku','onlinePackUnits',
    ...PRICE_CHANNELS.flatMap(channel => ['status','autoSyncEnabled','orderSyncSku'].map(key => 'platformPriceSync.' + channel + '.' + key))) : collection;
  const snap = await query.get();
  const products = [];
  snap.forEach((doc) => {
    const raw = doc.data() || {};
    if (raw.enabled === false) return;
    products.push({ id: doc.id, ref: doc.ref, raw, sku: normalizeSku(raw.internalSku || raw.sku || raw.code || raw.productCode) });
  });
  return products;
}

async function refreshAgentProducts(db, products, changed, requested) {
  const selected = products.filter(product => changed.has(product.id) || requested.has(product.id) ||
    PRICE_CHANNELS.some(channel => {
      const row = priceSyncState(product)[channel];
      return row?.autoSyncEnabled === true && (['agent-required','error','unmapped'].includes(row.status) ||
        (row.status === 'pending' && !!row.orderSyncSku));
    }));
  const live = [];
  for (let i = 0; i < selected.length; i += 100) {
    const docs = await db.getAll(...selected.slice(i,i+100).map(p=>p.ref), {
      fieldMask: [...AGENT_STOCK_FIELDS,'productCode','enabled','productArchived','platformPriceSync','platformMappings','platformListingStatus',
        'sourceProductId','sourceVariantId','platformPricesInitialized','onlinePrice','easyStorePrice','momoPrice','coupangPrice']
    });
    for (const doc of docs) {
      if (!doc.exists) continue;
      const raw = doc.data();
      if (raw.enabled !== false) live.push({id:doc.id,ref:doc.ref,raw,sku:normalizeSku(raw.internalSku || raw.sku || raw.code || raw.productCode)});
    }
  }
  return live;
}

// A separate online SKU identifies orders sold as packs, even when older single
// orders arrive after the listing has switched. POS always uses the internal SKU.
function onlinePack(raw) {
  const sku = normalizeSku(raw.onlinePackSku);
  const units = Number(raw.onlinePackUnits);
  return sku && sku !== normalizeSku(raw.internalSku || raw.sku || raw.code) &&
    Number.isSafeInteger(units) && units > 1 ? {sku, units} : null;
}

function buildProductMap(products) {
  const map = new Map();
  for (const product of products) {
    if (!product.sku) continue;
    const pack = onlinePack(product.raw);
    for (const sku of pack ? [product.sku, pack.sku] : [product.sku]) {
      if (!map.has(sku)) map.set(sku, []);
      map.get(sku).push(product);
    }
  }
  return map;
}

function platformMappingPatch(line) {
  if (line.platform === 'EasyStore') {
    const productId = clean(line.platformIds.productId);
    const variantIds = [clean(line.platformIds.variantId)].filter(Boolean);
    if (!productId && !variantIds.length) return {};
    const value = {};
    if (productId) value.productId = productId;
    if (variantIds.length) value.variantIds = variantIds;
    return { easyStore: value };
  }
  if (line.platform === 'MOMO') {
    const value = {};
    const goodsCode = clean(line.platformIds.goodsCode);
    const goodsdtCode = clean(line.platformIds.goodsdtCode);
    const entpGoodsNo = clean(line.platformIds.entpGoodsNo);
    if (goodsCode) value.goodsCode = goodsCode;
    if (goodsdtCode) value.goodsdtCode = goodsdtCode;
    if (entpGoodsNo) value.entpGoodsNo = entpGoodsNo;
    return Object.keys(value).length ? { momo: value } : {};
  }
  if (line.platform === 'Coupang') {
    return {
      coupang: {
        vendorItemIds: [clean(line.platformIds.vendorItemId)].filter(Boolean)
      }
    };
  }
  return {};
}

function mergePlatformMappings(existing, patch) {
  const result = Object.assign({}, existing || {});
  for (const [platform, value] of Object.entries(patch || {})) {
    const old = result[platform] && typeof result[platform] === 'object' ? result[platform] : {};
    const merged = Object.assign({}, old, value);
    if (platform === 'easyStore') {
      merged.variantIds = [...new Set([...(asArray(old.variantIds)), ...(asArray(value.variantIds))].map(clean).filter(Boolean))];
    }
    if (platform === 'coupang') {
      merged.vendorItemIds = [...new Set([...(asArray(old.vendorItemIds)), ...(asArray(value.vendorItemIds))].map(clean).filter(Boolean))];
    }
    result[platform] = merged;
  }
  return result;
}

function hasOwn(object, key) {
  return !!object && Object.prototype.hasOwnProperty.call(object, key);
}

function productFallbackUnitCost(raw) {
  return averageCostModel.unit(raw);
}

function orderCostSnapshot(existing, inventoryRow, productRaw, quantity) {
  const qty = Math.max(0, Number(quantity || 0));
  const existingCost = hasOwn(existing, 'costTotal') && Number.isFinite(Number(existing.costTotal)) ? Number(existing.costTotal || 0) : null;
  const inventoryCost = inventoryRow && hasOwn(inventoryRow, 'costTotal') && Number.isFinite(Number(inventoryRow.costTotal)) ? Number(inventoryRow.costTotal || 0) : null;
  if (existingCost != null && existingCost > 0) {
    return { costTotal: existingCost, estimated: existing.costEstimated === true, source: clean(existing.costSource) || 'order' };
  }
  if (inventoryCost != null && inventoryCost > 0) {
    return { costTotal: inventoryCost, estimated: false, source: 'inventory-transaction' };
  }
  const unit = productFallbackUnitCost(productRaw);
  if (unit != null && qty > 0 && (existingCost == null || existingCost <= 0 || Number(existing.unknownCostQty || 0) > 0 || clean(existing.costSource) === 'unknown')) {
    return { costTotal: unit * qty, estimated: true, source: 'current-product-estimate' };
  }
  if (existingCost != null) return { costTotal: existingCost, estimated: existing.costEstimated === true, source: clean(existing.costSource) || 'order' };
  if (inventoryCost != null) return { costTotal: inventoryCost, estimated: false, source: 'inventory-transaction' };
  if (unit != null && qty > 0) return { costTotal: unit * qty, estimated: true, source: 'current-product-estimate' };
  return { costTotal: 0, estimated: true, source: 'unknown' };
}

function summarizeCostLayers(layers) {
  const usable = asArray(layers).filter((layer) => Number(layer.qtyRemaining || 0) > 0);
  const totalQty = usable.reduce((total, layer) => total + Number(layer.qtyRemaining || 0), 0);
  const knownQty = usable.reduce((total, layer) => total + (layer.unitCost == null ? 0 : Number(layer.qtyRemaining || 0)), 0);
  const knownValue = usable.reduce((total, layer) => total + (layer.unitCost == null ? 0 : Number(layer.qtyRemaining || 0) * Number(layer.unitCost || 0)), 0);
  return {
    layers: usable,
    averageCost: totalQty > 0 && knownQty === totalQty ? knownValue / totalQty : null,
    inventoryValue: knownValue,
    costIncomplete: totalQty > knownQty
  };
}

async function recordClaimReview(ref, existing, line, runId, status) {
  const merged=shipmentPolicy.mergeEvidence(existing,line);
  await ref.set({
    ...line,...resolvedOrderDateFields(existing,line),
    ...(existing.inventoryApplied === true ? {quantity:existing.quantity,grossAmount:existing.grossAmount||0,costTotal:existing.costTotal||0} : {}),
    shipmentConfirmed:merged.shipmentConfirmed,
    processingStatus: existing.returnHandlingStatus==='completed' ? 'return-processed' : status,
    processingError: status==='cancellation-review' ? '取消尚未確認或出貨資料不明，未自動回補庫存。' : '',
    inventoryApplied:existing.inventoryApplied===true,
    lastSeenAt:admin.firestore.FieldValue.serverTimestamp(),
    firstSeenAt:existing.firstSeenAt||admin.firestore.FieldValue.serverTimestamp(),syncRunId:runId,version:VERSION
  },{merge:true});
  return {status:'return-review',lineId:line.id,productId:clean(existing.productId)};
}

async function reverseCancelledOrder(db, line, productMap, settings, runId, reason) {
  const orderRef = db.collection(ORDER_COLLECTION).doc(line.id);
  const preSnap = await orderRef.get();
  const pre = preSnap.exists ? preSnap.data() || {} : {};
  const review = shipmentPolicy.decision(pre, line);
  if (review !== 'reverse') return recordClaimReview(orderRef, pre, line, runId, review === 'manual-return-review' ? review : 'cancellation-review');
  if (pre.reversalApplied === true || pre.inventoryReversed === true) {
    await orderRef.set({
      ...line,
      ...resolvedOrderDateFields(pre, line),
      statusUpdatedAt: line.statusUpdatedAt ? admin.firestore.Timestamp.fromDate(line.statusUpdatedAt) : null,
      processingStatus: 'inventory-reversed',
      inventoryApplied: false,
      reversalApplied: true,
      reversalReason: clean(reason) || clean(pre.reversalReason),
      lastSeenAt: admin.firestore.FieldValue.serverTimestamp(),
      syncRunId: runId,
      version: VERSION
    }, { merge: true });
    return { status: 'already-reversed', lineId: line.id, productId: clean(pre.productId) };
  }
  if (pre.inventoryApplied !== true) {
    await orderRef.set({
      ...line,
      ...resolvedOrderDateFields(pre, line),
      statusUpdatedAt: line.statusUpdatedAt ? admin.firestore.Timestamp.fromDate(line.statusUpdatedAt) : null,
      processingStatus: 'ignored-cancelled',
      inventoryApplied: false,
      cancellationReason: clean(reason),
      missingFromPlatformCount: 0,
      lastSeenAt: admin.firestore.FieldValue.serverTimestamp(),
      firstSeenAt: pre.firstSeenAt || admin.firestore.FieldValue.serverTimestamp(),
      syncRunId: runId,
      version: VERSION
    }, { merge: true });
    return { status: 'cancelled-ignored', lineId: line.id };
  }

  const matchedBySku = line.sku ? (productMap.get(line.sku) || []) : [];
  const productId = clean(pre.productId) || (matchedBySku.length === 1 ? matchedBySku[0].id : '');
  if (!productId) {
    await orderRef.set({
      ...line,
      ...resolvedOrderDateFields(pre, line),
      processingStatus: 'reversal-error',
      processingError: '訂單已取消，但找不到原中央商品，無法自動回補庫存。',
      lastSeenAt: admin.firestore.FieldValue.serverTimestamp(),
      syncRunId: runId,
      version: VERSION
    }, { merge: true });
    return { status: 'reversal-error', lineId: line.id };
  }

  const productRef = db.collection(PRODUCT_COLLECTION).doc(productId);
  const originalInventoryRef = db.collection(INVENTORY_COLLECTION).doc(`online_${line.id}`);
  const reversalInventoryRef = db.collection(INVENTORY_COLLECTION).doc(`online_reversal_${line.id}`);
  return db.runTransaction(async (transaction) => {
    const [orderSnap, productSnap, originalInventorySnap] = await Promise.all([
      transaction.get(orderRef), transaction.get(productRef), transaction.get(originalInventoryRef)
    ]);
    const existing = orderSnap.exists ? orderSnap.data() || {} : {};
    const decision = shipmentPolicy.decision(existing, line);
    if (decision !== 'reverse' || existing.returnHandlingStatus === 'completed' || existing.returnInventoryApplied === true) {
      transaction.set(orderRef, {shipmentConfirmed: shipmentPolicy.mergeEvidence(existing,line).shipmentConfirmed, processingStatus: existing.returnHandlingStatus === 'completed' ? 'return-processed' : 'cancellation-review', processingError:'出貨／退貨紀錄已變更，保留庫存等待確認。', syncRunId:runId}, {merge:true});
      return {status:'return-review',lineId:line.id,productId};
    }
    if (existing.reversalApplied === true || existing.inventoryReversed === true) {
      return { status: 'already-reversed', lineId: line.id, productId };
    }
    if (existing.inventoryApplied !== true) {
      transaction.set(orderRef, {
        ...line,
        ...resolvedOrderDateFields(existing, line),
        processingStatus: 'ignored-cancelled',
        inventoryApplied: false,
        cancellationReason: clean(reason),
        missingFromPlatformCount: 0,
        lastSeenAt: admin.firestore.FieldValue.serverTimestamp(),
        syncRunId: runId,
        version: VERSION
      }, { merge: true });
      return { status: 'cancelled-ignored', lineId: line.id };
    }
    if (!productSnap.exists) throw new Error(`取消訂單回補失敗，中央商品不存在：${productId}`);
    const raw = productSnap.data() || {};
    const originalQuantity = Math.max(0, Math.round(Number(existing.inventoryDeductedQuantity || existing.quantity || line.quantity || 0)));
    const unitsPerSale = existing.inventoryUnitsPerSale || 1;
    const originalSaleQuantity = originalQuantity / unitsPerSale;
    const alreadyReturned = Math.max(0, Number(existing.cancellationRestockedQuantity || 0));
    const eventId = clean(line.cancellationEventId) || 'full-order-cancellation';
    const eventKey = stableId(eventId);
    const events = {...(existing.cancellationRestockEvents || {})};
    const requested = line.cancellationQuantity == null ? (line.cancellationEventId ? 0 : originalSaleQuantity) : Math.round(Number(line.cancellationQuantity));
    if (!(requested > 0) || requested > originalSaleQuantity) {
      transaction.set(orderRef,{processingStatus:'cancellation-review',processingError:'取消數量缺漏或大於原扣庫數量，未自動回補。',syncRunId:runId},{merge:true});
      return {status:'return-review',lineId:line.id,productId};
    }
    const quantity = Math.min(originalSaleQuantity-alreadyReturned,Math.max(0,requested-Number(events[eventKey]||0)));
    if(quantity <= 0) return {status:'already-reversed',lineId:line.id,productId};
    events[eventKey]=requested;
    const totalReturned=alreadyReturned+quantity;
    const fullyReversed=totalReturned>=originalSaleQuantity;
    const before = Number(raw.currentStock || 0);
    const returnedUnits = quantity * unitsPerSale;
    const after = before + returnedUnits;
    const originalInventory = originalInventorySnap.exists ? originalInventorySnap.data() || {} : {};
    const originalCost = orderCostSnapshot(existing, originalInventory, raw, originalQuantity);
    const cost = {...originalCost,costTotal:originalQuantity>0 ? originalCost.costTotal*returnedUnits/originalQuantity : 0};
    const unitCost = quantity > 0 && Number.isFinite(cost.costTotal) ? cost.costTotal / returnedUnits : null;
    const layerSummary = averageCostModel.snapshot(raw,after);
    transaction.set(productRef, {
      currentStock: after,
      costLayers: layerSummary.layers,
      averageCost: layerSummary.averageCost,
      inventoryValue: layerSummary.inventoryValue,
      costIncomplete: layerSummary.costIncomplete,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedBy: 'platform-order-reconcile',
      version: VERSION
    }, { merge: true });
    transaction.set(orderRef, {
      ...line,
      ...resolvedOrderDateFields(existing, line),
      quantity: originalSaleQuantity,
      sku: clean(existing.sku || line.sku),
      productName: clean(existing.productName || line.productName),
      grossAmount: Number(existing.grossAmount || 0),
      costTotal: Number(existing.costTotal || 0),
      inventoryDeductedQuantity: originalQuantity,
      cancellationRestockedQuantity: totalReturned,
      cancellationRestockEvents: events,
      statusUpdatedAt: line.statusUpdatedAt ? admin.firestore.Timestamp.fromDate(line.statusUpdatedAt) : null,
      productId,
      inventoryApplied: !fullyReversed,
      inventoryReversed: fullyReversed,
      reversalApplied: fullyReversed,
      reversalReason: clean(reason),
      reversalQuantity: quantity,
      reversalCostTotal: cost.costTotal,
      reversalCostEstimated: cost.estimated,
      inventoryBeforeReversal: before,
      inventoryAfterReversal: after,
      processingStatus: fullyReversed ? 'inventory-reversed' : 'cancellation-partial',
      processingError: '',
      missingFromPlatformCount: 0,
      reversedAt: admin.firestore.FieldValue.serverTimestamp(),
      lastSeenAt: admin.firestore.FieldValue.serverTimestamp(),
      syncRunId: runId,
      version: VERSION
    }, { merge: true });
    transaction.set(db.collection(INVENTORY_COLLECTION).doc(`online_reversal_${line.id}_${totalReturned}`), {
      type: 'onlineCancellationReversal',
      platform: clean(line.platform || existing.platform),
      productId,
      productName: clean(raw.internalName || raw.originalName || line.productName || existing.productName),
      sku: normalizeSku(line.sku || existing.sku),
      qtyChange: returnedUnits,
      beforeStock: before,
      afterStock: after,
      unitCost,
      costTotal: cost.costTotal,
      costEstimated: cost.estimated,
      costMethod: 'ORIGINAL_ORDER_OR_ESTIMATE',
      referenceType: 'platformOrderCancellation',
      referenceId: clean(line.externalOrderNo || existing.externalOrderNo),
      orderLineId: line.id,
      note: clean(reason) || '平台訂單取消／未付款，自動回補庫存',
      occurredAt: admin.firestore.FieldValue.serverTimestamp(),
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      createdBy: 'platform-order-reconcile',
      version: VERSION
    }, { merge: true });
    return { status: 'reversed', lineId: line.id, productId, before, after };
  });
}

async function applyOrderLine(db, line, productMap, settings, runId) {
  const orderRef = db.collection(ORDER_COLLECTION).doc(line.id);
  const evidenceSnap = await orderRef.get();
  const evidence = evidenceSnap.exists ? evidenceSnap.data() || {} : {};
  const currentClaim = shipmentPolicy.isClaim(line);
  const claimDecision = shipmentPolicy.decision(evidence,line);
  line = {...line, shipmentConfirmed:shipmentPolicy.mergeEvidence(evidence,line).shipmentConfirmed};
  if(currentClaim) line={...line,sku:line.sku||clean(evidence.sku),productName:line.productName||clean(evidence.productName)};
  if (line.hasOriginalOrderDate !== true) {
    const existingSnap = await orderRef.get();
    const existing = existingSnap.exists ? existingSnap.data() || {} : {};
    line = lineWithExistingOrderDate(line, existing);
    // 狀態更新可以沿用同一筆訂單先前已驗證的下單時間；新訂單則不能拿同步時間冒充。
    if (line.hasOriginalOrderDate === true) return applyOrderLine(db, line, productMap, settings, runId);
    await orderRef.set({
      ...line,
      ...resolvedOrderDateFields(existing, line),
      processingStatus: 'ignored-missing-order-date',
      processingError: '平台未提供可靠下單時間，已排除，避免誤列為本次同步的新訂單。',
      inventoryApplied: existing.inventoryApplied === true,
      lastSeenAt: admin.firestore.FieldValue.serverTimestamp(),
      firstSeenAt: existing.firstSeenAt || admin.firestore.FieldValue.serverTimestamp(),
      syncRunId: runId,
      version: VERSION
    }, { merge: true });
    return { status: 'ignored', lineId: line.id, productId: clean(existing.productId) };
  }
  const lifecycle = line.lifecycle || orderLifecycle(line);
  if (lifecycle === 'freight') {
    const existingSnap = await orderRef.get();
    const existing = existingSnap.exists ? existingSnap.data() || {} : {};
    await orderRef.set({
      ...line,
      ...resolvedOrderDateFields(existing, line),
      processingStatus: 'ignored-freight',
      inventoryApplied: existing.inventoryApplied === true,
      lastSeenAt: admin.firestore.FieldValue.serverTimestamp(),
      firstSeenAt: existing.firstSeenAt || admin.firestore.FieldValue.serverTimestamp(),
      syncRunId: runId,
      version: VERSION
    }, { merge: true });
    return { status: 'ignored', lineId: line.id };
  }
  if (currentClaim || lifecycle === 'return-candidate') {
    const existingSnap = await orderRef.get();
    const existing = existingSnap.exists ? existingSnap.data() || {} : {};
    // Confirmed cancellation AND current unshipped evidence are both required.
    // Historical shipment evidence is sticky and always requires manual receipt.
    if (claimDecision === 'reverse') {
      return reverseCancelledOrder(db, line, productMap, settings, runId, '未出貨前取消／退款，不列為退貨');
    }
    return recordClaimReview(orderRef,existing,line,runId,claimDecision);
  }
  if (lifecycle === 'cancelled' || !line.validSale) {
    return reverseCancelledOrder(db, line, productMap, settings, runId, clean(line.orderStatus || line.paymentStatus || line.note) || '平台顯示取消／未付款');
  }
  if (!line.sku) {
    const existingSnap = await orderRef.get();
    const existing = existingSnap.exists ? existingSnap.data() || {} : {};
    await orderRef.set({
      ...line,
      ...resolvedOrderDateFields(existing, line),
      processingStatus: 'missing-sku',
      inventoryApplied: false,
      lastSeenAt: admin.firestore.FieldValue.serverTimestamp(),
      firstSeenAt: admin.firestore.FieldValue.serverTimestamp(),
      syncRunId: runId,
      version: VERSION
    }, { merge: true });
    return { status: 'missing-sku', lineId: line.id };
  }
  const matches = productMap.get(line.sku) || [];
  if (matches.length !== 1) {
    const existingSnap = await orderRef.get();
    const existing = existingSnap.exists ? existingSnap.data() || {} : {};
    await orderRef.set({
      ...line,
      ...resolvedOrderDateFields(existing, line),
      processingStatus: matches.length > 1 ? 'duplicate-sku' : 'unmatched-sku',
      inventoryApplied: false,
      matchCount: matches.length,
      lastSeenAt: admin.firestore.FieldValue.serverTimestamp(),
      firstSeenAt: admin.firestore.FieldValue.serverTimestamp(),
      syncRunId: runId,
      version: VERSION
    }, { merge: true });
    return { status: matches.length > 1 ? 'duplicate-sku' : 'unmatched-sku', lineId: line.id };
  }
  const product = matches[0];
  const inventoryRef = db.collection(INVENTORY_COLLECTION).doc(`online_${line.id}`);
  const grossAmount = Math.max(0, Number(line.grossAmount || (line.unitPrice * line.quantity) || 0));
  const estimatedNetAmount = Math.round(grossAmount * settings.estimatedNetRate);
  return db.runTransaction(async (transaction) => {
    const [orderSnap, productSnap, inventorySnap] = await Promise.all([
      transaction.get(orderRef), transaction.get(product.ref), transaction.get(inventoryRef)
    ]);
    const existing = orderSnap.exists ? orderSnap.data() || {} : {};
    line={...line,shipmentConfirmed:shipmentPolicy.mergeEvidence(existing,line).shipmentConfirmed};
    if(existing.reversalApplied===true || existing.inventoryReversed===true || Number(existing.cancellationRestockedQuantity)>0) {
      transaction.set(orderRef,{shipmentConfirmed:line.shipmentConfirmed,lastSeenAt:admin.firestore.FieldValue.serverTimestamp(),syncRunId:runId},{merge:true});
      return {status:'already-applied',lineId:line.id,productId:product.id};
    }
    const raw = productSnap.exists ? productSnap.data() || {} : {};
    const previousInventory = inventorySnap.exists ? inventorySnap.data() || {} : {};
    // 所有目前仍有效、且尚未扣過中央庫存的訂單，都按正式訂單扣庫存。
    // order document 的 inventoryApplied 是冪等鎖：同一筆訂單再次同步不會重複扣除。
    const applyInventoryNow = settings.applyInventory;
    if (existing.inventoryApplied === true && existing.reversalApplied !== true && existing.inventoryReversed !== true) {
      const cost = orderCostSnapshot(existing, previousInventory, raw, existing.inventoryDeductedQuantity || line.quantity);
      transaction.set(orderRef, {
        ...line,
        grossAmount,
        ...resolvedOrderDateFields(existing, line),
        statusUpdatedAt: line.statusUpdatedAt ? admin.firestore.Timestamp.fromDate(line.statusUpdatedAt) : null,
        estimatedNetRate: settings.estimatedNetRate,
        estimatedNetAmount,
        costTotal: cost.costTotal,
        costEstimated: cost.estimated,
        costSource: cost.source,
        estimatedProfit: estimatedNetAmount - cost.costTotal,
        inventoryApplied: true,
        inventoryReversed: false,
        reversalApplied: false,
        processingStatus: existing.returnHandlingStatus === 'completed' ? 'return-processed' : 'inventory-applied',
        processingError: '',
        missingFromPlatformCount: 0,
        lastSeenAt: admin.firestore.FieldValue.serverTimestamp(),
        financialUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
        syncRunId: runId,
        version: VERSION
      }, { merge: true });
      return { status: 'already-applied', lineId: line.id, productId: product.id };
    }
    if (!productSnap.exists) throw new Error(`中央商品不存在：${line.sku}`);
    const pack = onlinePack(raw);
    const inventoryUnitsPerSale = pack && pack.sku === line.sku ? pack.units : 1;
    const stockQuantity = line.quantity * inventoryUnitsPerSale;
    const fifo = consumeFifoAllowNegative(raw, stockQuantity);
    const fallbackUnitCost = productFallbackUnitCost(raw);
    const estimatedQty = fallbackUnitCost != null ? Math.max(0, Number(fifo.unknownCostQty || 0)) : 0;
    const effectiveCostTotal = Number(fifo.costTotal || 0) + estimatedQty * Number(fallbackUnitCost || 0);
    const costEstimated = estimatedQty > 0;
    const remainingUnknownCostQty = Math.max(0, Number(fifo.unknownCostQty || 0) - estimatedQty);
    const mappingField = pack && line.sku === product.sku ? 'onlineSingleMappings' : 'platformMappings';
    const platformMappings = mergePlatformMappings(raw[mappingField], platformMappingPatch(line));
    const estimatedProfit = estimatedNetAmount - effectiveCostTotal;
    const productPatch = {
      [mappingField]: platformMappings,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedBy: 'platform-order-sync',
      version: VERSION
    };
    if (applyInventoryNow) {
      productPatch.currentStock = fifo.after;
      productPatch.costLayers = fifo.layers;
      productPatch.averageCost = fifo.averageCost;
      productPatch.inventoryValue = fifo.inventoryValue;
      productPatch.costIncomplete = fifo.costIncomplete;
    }
    transaction.set(product.ref, productPatch, { merge: true });
    transaction.set(orderRef, {
      ...line,
      grossAmount,
      ...resolvedOrderDateFields(existing, line),
      statusUpdatedAt: line.statusUpdatedAt ? admin.firestore.Timestamp.fromDate(line.statusUpdatedAt) : null,
      productId: product.id,
      matchStatus: 'matched',
      processingStatus: applyInventoryNow ? 'inventory-applied' : 'dry-run',
      inventoryApplied: applyInventoryNow,
      inventoryUnitsPerSale,
      inventoryDeductedQuantity: applyInventoryNow ? stockQuantity : 0,
      inventoryReversed: false,
      reversalApplied: false,
      reversalReason: '',
      inventoryBefore: fifo.before,
      inventoryAfter: applyInventoryNow ? fifo.after : fifo.before,
      costTotal: effectiveCostTotal,
      costEstimated,
      costSource: costEstimated ? 'manual-average-estimate' : 'product.averageCost',
      unknownCostQty: remainingUnknownCostQty,
      estimatedNetRate: settings.estimatedNetRate,
      estimatedNetAmount,
      estimatedProfit,
      missingFromPlatformCount: 0,
      firstSeenAt: existing.firstSeenAt || admin.firestore.FieldValue.serverTimestamp(),
      lastSeenAt: admin.firestore.FieldValue.serverTimestamp(),
      inventoryAppliedAt: applyInventoryNow ? admin.firestore.FieldValue.serverTimestamp() : null,
      financialUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
      syncRunId: runId,
      version: VERSION
    }, { merge: true });
    if (applyInventoryNow) {
      transaction.set(inventoryRef, {
        type: 'onlineSale',
        platform: line.platform,
        productId: product.id,
        productName: clean(raw.internalName || raw.originalName || line.productName),
        sku: line.sku,
        qtyChange: -stockQuantity,
        beforeStock: fifo.before,
        afterStock: fifo.after,
        unitCost: stockQuantity > 0 ? effectiveCostTotal / stockQuantity : null,
        costTotal: effectiveCostTotal,
        unknownCostQty: remainingUnknownCostQty,
        costMethod: 'MANUAL_AVERAGE',
        fifoBreakdown: fifo.breakdown,
        referenceType: 'platformOrder',
        referenceId: line.externalOrderNo,
        orderLineId: line.id,
        note: `${line.platform} 網路訂單`,
        occurredAt: admin.firestore.Timestamp.fromDate(line.orderedAt),
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        createdBy: 'platform-order-sync',
        version: VERSION
      }, { merge: true });
    }
    return {
      status: applyInventoryNow ? 'applied' : 'dry-run',
      lineId: line.id,
      productId: product.id,
      before: fifo.before,
      after: applyInventoryNow ? fifo.after : fifo.before
    };
  });
}

async function reconcileMissingPlatformOrders(db, lines, platformFetch, queryFrom, queryTo, productMap, settings, runId) {
  const from = parseDate(queryFrom);
  const to = parseDate(queryTo);
  const output = { reviewed: 0, reversed: 0, errors: 0, changedProductIds: new Set() };
  if (!from || !to) return output;
  const observed = new Map();
  lines.forEach((line) => {
    if (!observed.has(line.platform)) observed.set(line.platform, new Set());
    observed.get(line.platform).add(line.id);
  });
  for (const platform of ['EasyStore', 'MOMO', 'Coupang']) {
    const fetchInfo = platformFetch && platformFetch[platform] || {};
    // 只有平台明確保證查詢區間與所有分頁完整，才可用「本次缺席」判斷取消；單純 status=success 不足以回補庫存。
    if (clean(fetchInfo.status).toLowerCase() !== 'success' || fetchInfo.complete !== true) continue;
    // Coupang 訂單清單不含已完成退貨；未同時完成 returnRequests 查詢前，缺席不能判成取消。
    if (platform === 'Coupang' && fetchInfo.returnsComplete !== true) continue;
    const seen = observed.get(platform) || new Set();
    const snap = await db.collection(ORDER_COLLECTION).where('platform', '==', platform).get();
    for (const doc of snap.docs) {
      if (seen.has(doc.id)) continue;
      const row = doc.data() || {};
      const orderedAt = parseDate(row.orderedAt);
      if (!orderedAt || orderedAt < from || orderedAt > to) continue;
      if (row.inventoryApplied !== true || row.reversalApplied === true || row.inventoryReversed === true) continue;
      if (clean(row.processingStatus) === 'manual-return-review') continue;
      const count = Math.max(0, Number(row.missingFromPlatformCount || 0)) + 1;
      await doc.ref.set({
        processingStatus: 'missing-from-platform-review',
        missingFromPlatformCount: count,
        missingFromPlatformAt: admin.firestore.FieldValue.serverTimestamp(),
        processingError: '平台本次未回傳訂單；缺席不代表取消，未自動回補庫存。',
        syncRunId: runId, version: VERSION
      }, {merge:true});
      output.reviewed += 1;
    }
  }
  return output;
}

// Each sales SKU has its own remote variant and sync state, but the same physical stock.
function singleOffer(product) {
  const pack = onlinePack(product.raw);
  if (!pack || product.raw.onlineSingleEnabled !== true) return null;
  const mappings = product.raw.onlineSingleMappings || {};
  return {
    ...product, singleOffer: true,
    raw: {
      ...product.raw, onlinePackSku: '', onlinePackUnits: 0,
      currentStock: Math.max(0, Number(product.raw.currentStock || 0) - Number(product.raw.reservedStock || 0)),
      platformMappings: mappings, sourceVariantId: '', sourceProductId: '',
      platformInventorySync: product.raw.onlineSingleInventorySync || {}
    }
  };
}

function productTargetStock(product) {
  const pack = onlinePack(product.raw);
  const units = Math.max(0, Math.round(Number(product.raw.currentStock || 0)));
  return pack ? Math.floor(Math.max(0, units - Number(product.raw.reservedStock || 0)) / pack.units) : units;
}

function inventorySyncState(product) {
  return product.raw.platformInventorySync && typeof product.raw.platformInventorySync === 'object'
    ? product.raw.platformInventorySync
    : {};
}

async function updateProductPlatformState(product, platform, result, targetStock) {
  const current = inventorySyncState(product);
  const next = Object.assign({}, current);
  next[platform] = Object.assign({}, current[platform] || {}, result, {
    targetStock,
    lastAttemptAt: admin.firestore.FieldValue.serverTimestamp()
  });
  if (result.status === 'success' || result.status === 'same' || result.status === 'baseline') {
    next[platform].lastSyncedStock = targetStock;
    next[platform].lastSucceededAt = admin.firestore.FieldValue.serverTimestamp();
  }
  next.lastTargetStock = targetStock;
  next.lastUpdatedAt = admin.firestore.FieldValue.serverTimestamp();
  await product.ref.set({ [product.singleOffer ? 'onlineSingleInventorySync' : 'platformInventorySync']: next }, { merge: true });
  product.raw.platformInventorySync = next;
}

async function easyStoreUpdateProduct(product, targetStock, token) {
  const mapping = product.raw.platformMappings && product.raw.platformMappings.easyStore || {};
  const productId = clean(mapping.productId || product.raw.sourceProductId);
  const variantIds = [...new Set([...(asArray(mapping.variantIds)), clean(product.raw.sourceVariantId)].map(clean).filter(Boolean))];
  if (!productId || !variantIds.length) return { status: 'unmapped', message: '缺少 EasyStore productId／variantId' };
  const url = `${EASYSTORE_URL}${EASYSTORE_API_BASE}/products/${encodeURIComponent(productId)}/variants.json`;
  await fetchJson(url, {
    method: 'PUT',
    headers: {
      'EasyStore-Access-Token': token,
      Accept: 'application/json',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ variants: variantIds.map((id) => ({ id, inventory_quantity: targetStock })) })
  }, 'EasyStore 庫存');
  return { status: 'success', message: `已同步 ${variantIds.length} 個規格`, mapping: { productId, variantIds } };
}

const PRICE_CHANNELS = ['EasyStore', 'MOMO', 'Coupang'];
function priceSyncState(product) {
  return product.raw.platformPriceSync && typeof product.raw.platformPriceSync === 'object'
    ? product.raw.platformPriceSync
    : {};
}

function platformTargetPrice(product, platform) {
  const field = platform === 'EasyStore' ? 'easyStorePrice' : (platform === 'MOMO' ? 'momoPrice' : 'coupangPrice');
  let value = numberOrNull(product.raw[field]);
  if (value == null && product.raw.platformPricesInitialized !== true) {
    value = ['easyStorePrice', 'onlinePrice', 'momoPrice', 'coupangPrice']
      .map((key) => numberOrNull(product.raw[key]))
      .find((candidate) => candidate != null);
  }
  return value == null ? null : Math.max(0, Math.round(value));
}

// New editor requests take priority. An old failed channel cannot trigger a write
// to another channel, or turn a routine order refresh into a catalog-wide repricing.
function priceRequestTime(value) {
  const sec = value?.seconds ?? value?._seconds;
  return sec == null ? parseDate(value)?.getTime() || 0 : Number(sec)*1000 + Math.floor(Number(value.nanoseconds ?? value._nanoseconds ?? 0)/1e6);
}

function requestedChannels(product, requests) {
  const sync = priceSyncState(product);
  // Older clients sent only the product ID. Use the most recent editor batch,
  // never an old, unrelated pending channel on the same product.
  const latest = Math.max(0,...PRICE_CHANNELS.map(key => priceRequestTime(sync[key]?.requestedAt)));
  const matching = requests.filter(r => asArray(r?.productIds).map(clean).includes(product.id));
  return PRICE_CHANNELS.filter(key => {
    const stamp = priceRequestTime(sync[key]?.requestedAt);
    if (!matching.length) return !requests.length && stamp === latest;
    return matching.some(row => {
      const channels = asArray(row.platforms);
      if (channels.length && !channels.includes(key)) return false;
      const batch = priceRequestTime(row.requestedAt);
      return batch && stamp ? batch === stamp : stamp === latest;
    });
  });
}

function pricePlan(products, settings, requested, manual, now = Date.now(), requests = []) {
  const selected = new Map();
  let needsReview = 0, deferred = 0, retries = 0;
  for (const product of products) {
    if (!product.sku || product.raw.productArchived === true) continue;
    const channels = [], explicit = requested.has(product.id) ? requestedChannels(product,requests) : [];
    for (const platform of PRICE_CHANNELS) {
      if (!settings.platforms[platform]) continue;
      const row = priceSyncState(product)[platform];
      if (!row || !['pending','agent-required','error','unmapped'].includes(row.status)) continue;
      const pending = row.status === 'pending';
      // An interrupted editor request can be picked up by the next manual or scheduled
      // order run. Only a new, SKU-bound edit grants this right. Imports never set it.
      const bound = !!row.orderSyncSku;
      const resume = bound && !requested.size && !requests.length && row.autoSyncEnabled === true;
      if (pending ? !explicit.includes(platform) && !resume : row.autoSyncEnabled !== true) continue;
      if (bound) {
        const channel = {EasyStore:'easyStore', MOMO:'momo', Coupang:'coupang'}[platform];
        const raw = product.raw, at = priceRequestTime(row.requestedAt);
        if (!at || at > now + 300000 || raw.enabled === false || normalizeSku(row.orderSyncSku) !== sellerSku(product) ||
            !Number.isSafeInteger(row.targetPrice) || row.targetPrice <= 0 || raw[channel+'Price'] !== row.targetPrice ||
            ['missing','inactive','rejected','restricted','draft','pending-review','pending','queued'].includes(raw.platformListingStatus?.[channel]?.status)) {
          needsReview++;
          continue;
        }
      }
      const target = platformTargetPrice(product, platform);
      if (target == null || numberOrNull(row.targetPrice) !== target) { needsReview++; continue; }
      if (!pending) {
        if (row.status === 'unmapped' || (row.status === 'agent-required' && row.retryCount == null) ||
            /配對不唯一|找不到對應|找不到 externalVendorSku|找不到唯一符合|對應多個規格|編號不符|未回傳唯一商品規格|市價空白|與中央 SKU 不符|缺少 EasyStore/.test(clean(row.message))) {
          needsReview++;
          continue;
        }
        const last = parseDate(row.lastAttemptAt)?.getTime() || 0;
        const delay = Math.min(24 * 3600000, 1800000 * 2 ** Math.min(6, Number(row.retryCount) || 0));
        if ((manual && !bound) || requested.size || now < last + delay || retries >= 10) { deferred++; continue; }
        retries++;
      }
      channels.push(platform);
    }
    if (channels.length) selected.set(product.id, channels);
  }
  return { selected, needsReview, deferred };
}

function sellerSku(product) {
  return onlinePack(product.raw)?.sku || product.sku || normalizeSku(product.raw.internalSku || product.raw.sku || product.raw.code || product.raw.productCode);
}

function priceAgentMapping(product, platform) {
  const key = platform === 'Coupang' ? 'coupang' : 'momo';
  const map = product.raw.platformMappings?.[key] || {}, listing = product.raw.platformListingStatus?.[key] || {};
  if (listing.status !== 'active' || !(listing.checkedAt || listing.lastCheckedAt) || !listing.listingId) return map;
  if (key === 'coupang' && !map.sellerProductId) return {...map,sellerProductId:listing.listingId};
  if (key === 'momo' && !map.goodsCode && !map.goodsdtCode && listing.variantId) {
    return {...map,goodsCode:listing.listingId,goodsdtCode:listing.variantId};
  }
  return map;
}

function priceAgentEvidence(product, platform, target, result) {
  const e = result.evidence;
  if (!e) return null; // Older agents only acknowledge a submission.
  const map = priceAgentMapping(product,platform), checked = parseDate(e.checkedAt);
  const parent = clean(platform === 'MOMO' ? map.goodsCode : map.sellerProductId);
  const normalizeId = id => platform === 'MOMO' ? clean(id).padStart(5,'0') : clean(id);
  const variants = (platform === 'MOMO' ? [map.goodsdtCode] : [...asArray(map.vendorItemIds),map.vendorItemId]).filter(Boolean).map(normalizeId);
  const status = e.actualPrice === target ? 'verified' : 'mismatch';
  if (!checked || checked.getTime() > Date.now()+300000 || !clean(e.listingId) || !clean(e.variantId) ||
      (parent && parent !== clean(e.listingId)) || (variants.length && !variants.includes(normalizeId(e.variantId))) ||
      !Number.isSafeInteger(e.actualPrice) || e.actualPrice < 0 || Number(e.expectedPrice) !== target ||
      status !== e.status || e.source !== platform+' API') return null;
  return {actualPrice:e.actualPrice,expectedPrice:target,status,source:e.source,checkedAt:checked.toISOString(),
    listingId:clean(e.listingId),variantId:normalizeId(e.variantId)};
}

// A report may arrive after another edit, even one that sets the same price again.
function unchangedPriceRequest(product, live, platform, target) {
  const before = priceSyncState(product)[platform] || {};
  const after = priceSyncState(live)[platform] || {};
  return live.raw.enabled !== false && live.raw.productArchived !== true &&
    sellerSku(product) === sellerSku(live) && platformTargetPrice(live, platform) === target &&
    before.status === after.status && before.runId === after.runId &&
    versionStamp(before.requestedAt) === versionStamp(after.requestedAt) &&
    numberOrNull(before.targetPrice) === numberOrNull(after.targetPrice);
}

async function updateProductPriceState(db, product, platform, result, targetPrice, runId, report = false) {
  const applied = await db.runTransaction(async tx => {
    const snapshot = await tx.get(product.ref);
    if (!snapshot.exists) return null;
    const live = { raw: snapshot.data() };
    const row = priceSyncState(live)[platform] || {};
    if (report) {
      if (live.raw.enabled === false || live.raw.productArchived === true || platformTargetPrice(live, platform) !== targetPrice ||
          row.status !== 'agent-required' || clean(row.runId) !== runId || numberOrNull(row.targetPrice) !== targetPrice ||
          (product.sku && sellerSku(live) !== product.sku)) return null;
    } else if (!unchangedPriceRequest(product, live, platform, targetPrice)) return null;
    const stamp = admin.firestore.FieldValue.serverTimestamp();
    const { evidence: observation, mapping, ...status } = result;
    const evidence = report ? priceAgentEvidence(live,platform,targetPrice,result) : observation;
    if (report && observation && (!product.sku || !evidence)) return null;
    if (evidence?.status === 'mismatch') status.status = 'error';
    const next = { ...status, targetPrice, lastAttemptAt: stamp, runId, autoSyncEnabled: true,
      retryCount: row.status === 'pending' ? 0 : (Number(row.retryCount) || 0) + (report ? 0 : 1) };
    if (['success','same'].includes(next.status)) Object.assign(next, {lastSyncedPrice:targetPrice,lastSucceededAt:stamp,retryCount:0});
    const patch = { platformPriceSync: { [platform]: next, lastUpdatedAt: stamp } };
    if (mapping && ['success','same'].includes(next.status)) {
      const key = platform === 'EasyStore' ? 'easyStore' : 'coupang';
      const previous = live.raw.platformMappings?.[key] || {};
      if (platform === 'Coupang' || JSON.stringify(previous) === JSON.stringify(product.raw.platformMappings?.[key] || {})) {
        patch.platformMappings = { [key]: mergePlatformMappings(live.raw.platformMappings, { [key]: mapping })[key] };
      }
    }
    const auditKey = {EasyStore:'easyStore',MOMO:'momo',Coupang:'coupang'}[platform];
    const checked = parseDate(live.raw.platformMediaAudit?.[auditKey]?.price?.checkedAt);
    if (evidence && (!checked || checked <= parseDate(evidence.checkedAt))) {
      patch.platformMediaAudit = {[auditKey]:{price:evidence}};
    }
    tx.set(product.ref, patch, {merge:true});
    return { ...row, ...next };
  });
  if (applied && !report) product.raw.platformPriceSync = { ...priceSyncState(product), [platform]: applied };
  return !!applied;
}

async function easyStoreUpdateProductPrice(product, targetPrice, token) {
  const mapping = product.raw.platformMappings?.easyStore || {};
  const listing = product.raw.platformListingStatus?.easyStore || {};
  const verified = listing.status === 'active' && (listing.checkedAt || listing.lastCheckedAt) ? listing : {};
  const unique = values => [...new Set(values.map(clean).filter(Boolean))];
  const productIds = unique([mapping.productId, mapping.listingId, product.raw.sourceProductId, verified.listingId]);
  const variantIds = unique([...asArray(mapping.variantIds), mapping.variantId, product.raw.sourceVariantId, verified.variantId]);
  const sku = sellerSku(product);
  const unmapped = {status:'unmapped',message:'EasyStore 商品編號或規格 SKU 未能唯一配對，未確認更新'};
  if (!sku || productIds.length !== 1 || !/^\d+$/.test(productIds[0]) || variantIds.length > 1 ||
      ['missing','restricted','rejected'].includes(listing.status)) return unmapped;
  if (!clean(token)) return {status:'error',message:'EasyStore Access Token 尚未設定'};
  const [productId] = productIds;
  const url = EASYSTORE_URL + EASYSTORE_API_BASE + '/products/' + productId;
  const headers = { 'EasyStore-Access-Token':token, Accept:'application/json', 'Content-Type':'application/json' };
  async function read() {
    const data = await fetchJson(url + '.json', {headers,signal:AbortSignal.timeout(12000)}, 'EasyStore 規格查價', 1);
    const rows = asArray(data.product?.variants).filter(v => normalizeSku(v.sku) === sku);
    if (clean(data.product?.id) !== productId || rows.length !== 1 || !/^\d+$/.test(clean(rows[0].id)) ||
        (variantIds.length && variantIds[0] !== clean(rows[0].id))) return null;
    return rows[0];
  }
  let variant = await read();
  if (!variant) return unmapped;
  const variantId = clean(variant.id);
  const same = numberOrNull(variant.price) === targetPrice;
  if (!same) {
    const current = await product.ref.get();
    if (!current.exists || !unchangedPriceRequest(product, {raw:current.data()}, 'EasyStore', targetPrice)) {
      return {status:'superseded',message:'目標價已變更，略過本次舊請求'};
    }
    await fetchJson(url + '/variants.json', {
      method:'PUT', headers, signal:AbortSignal.timeout(12000),
      body:JSON.stringify({variants:[{id:variant.id,price:targetPrice}]})
    }, 'EasyStore 售價', 0);
    variant = await read();
    if (!variant || clean(variant.id) !== variantId) return unmapped;
  }
  const actualPrice = numberOrNull(variant.price);
  if (actualPrice == null) return {status:'error',message:'EasyStore 未回傳規格售價'};
  const evidence = {actualPrice, expectedPrice:targetPrice, listingId:productId, variantId,
    status:actualPrice===targetPrice?'verified':'mismatch', checkedAt:new Date().toISOString(), source:'EasyStore API'};
  if (actualPrice !== targetPrice) return {status:'error',message:'EasyStore 已受理，但重新查價仍未一致',evidence};
  return { status:same?'same':'success', message:'EasyStore 已查驗規格售價 ' + actualPrice, evidence, mapping:{productId,variantIds:[variantId]} };
}

async function coupangUpdateProductPrice(product, targetPrice, config) {
  const vendorItemIds = await resolveCoupangItems(product, config);
  if (!vendorItemIds.length) return { status: 'unmapped', message: '找不到 Coupang vendorItemId' };
  const messages = [];
  for (const vendorItemId of vendorItemIds) {
    let current = null;
    try {
      const inventoryPath = `/v2/providers/seller_api/apis/api/v1/marketplace/vendor-items/${encodeURIComponent(vendorItemId)}/inventories`;
      const payload = await coupangRequest(config, 'GET', inventoryPath, {}, null, 'Coupang 售價查詢');
      current = numberOrNull(deepValue(payload, ['data', 'salePrice'])) ?? numberOrNull(firstValue(payload.data || {}, ['salePrice', 'price']));
    } catch (error) {
      current = null;
    }
    if (current != null && Number(current) === Number(targetPrice)) {
      messages.push(`${vendorItemId}:已相同`);
      continue;
    }
    const updatePath = `/v2/providers/seller_api/apis/api/v1/marketplace/vendor-items/${encodeURIComponent(vendorItemId)}/prices/${encodeURIComponent(targetPrice)}`;
    await coupangRequest(config, 'PUT', updatePath, { forceSalePriceUpdate: 'true' }, null, 'Coupang 售價更新');
    messages.push(`${vendorItemId}:${current == null ? '?' : current}→${targetPrice}`);
    await sleep(80);
  }
  return { status: messages.every((message) => message.includes('已相同')) ? 'same' : 'success', message: messages.join('；').slice(0, 600), mapping: { vendorItemIds } };
}

function priceSyncErrorCount(summary) {
  return ['EasyStore', 'MOMO', 'Coupang'].reduce((total, platform) => {
    const row = summary && summary[platform] || {};
    return total + Number(row.error || 0) + Number(row.unmapped || 0);
  }, 0);
}

async function syncCandidatePrices(db, products, settings, credentials, runId = '', options = {}) {
  const summary = {
    candidates: 0,
    EasyStore: { success: 0, same: 0, error: 0, unmapped: 0, manualRequired: 0 },
    MOMO: { success: 0, same: 0, error: 0, unmapped: 0, manualRequired: 0 },
    Coupang: { success: 0, same: 0, error: 0, unmapped: 0, manualRequired: 0 }
  };
  const config = {
    vendorId: credentials.coupangVendorId,
    accessKey: credentials.coupangAccessKey,
    secretKey: credentials.coupangSecretKey
  };
  const plan = options.plan || pricePlan(products, settings, new Set(), false);
  summary.deferred = plan.deferred;
  summary.needsReview = plan.needsReview;
  for (const product of products) {
    if (!product.sku) continue;
    for (const platform of plan.selected.get(product.id) || []) {
      if (!settings.platforms[platform]) continue;
      const targetPrice = platformTargetPrice(product, platform);
      if (targetPrice == null) continue;
      summary.candidates += 1;
      let result;
      try {
        const matches = options.productMap?.get(sellerSku(product));
        if (options.productMap && (matches?.length !== 1 || matches[0].id !== product.id)) {
          result = {status:'unmapped',message:'中央 SKU 無法唯一配對，未送出改價'};
        } else if (platform === 'EasyStore') result = await easyStoreUpdateProductPrice(product, targetPrice, credentials.easyStoreToken);
        else if (platform === 'MOMO') result = { status: 'agent-required', message: '等待店內固定 IP 代理執行 MOMO 規格改價並查驗價格。' };
        else if (targetPrice % 10 !== 0) result = { status: 'manual-required', message: '酷澎台灣售價須為 10 元倍數，請調整目標售價後再同步。' };
        else if (options.deferCoupangToAgent === true) result = { status: 'agent-required', message: '酷澎改價必須由店內固定 IP 代理執行；目標已回傳給本機代理。' };
        else result = await coupangUpdateProductPrice(product, targetPrice, config);
      } catch (error) {
        result = { status: 'error', message: clean(error.message).slice(0, 600) };
      }
      if (result.status === 'superseded' || !await updateProductPriceState(db, product, platform, result, targetPrice, runId)) {
        summary.deferred++;
        continue;
      }
      const bucket = result.status === 'unmapped' ? 'unmapped' : (['manual-required', 'agent-required', 'unsupported'].includes(result.status) ? 'manualRequired' : (result.status === 'same' ? 'same' : (result.status === 'success' ? 'success' : 'error')));
      summary[platform][bucket] += 1;
      await sleep(60);
    }
  }
  return summary;
}

async function fetchMomoProducts(token) {
  const rows = [];
  for (let page = 1; page <= 100; page += 1) {
    const payload = await momoPost(MOMO_PRODUCT_URL, token, {
      queryMethod: 'Stock',
      saleStatus: 'All',
      pageIndex: page,
      maxPerPage: 10000
    }, 'MOMO 商品');
    const result = asArray(payload.result);
    if (!result.length) break;
    for (const product of result) {
      const goodsCode = clean(product.goodsCode);
      const goodsName = clean(product.goodsName);
      for (const item of asArray(product.listGoodsdt)) {
        rows.push({
          goodsCode,
          goodsdtCode: clean(item.goodsdtCode),
          entpGoodsNo: normalizeSku(item.entpGoodsNo),
          goodsName,
          quantity: numberOrNull(item.quantity),
          goodsdtInfo: clean(item.goodsdtInfo)
        });
      }
    }
    const total = Number(payload.totalGoods || 0);
    if (result.length < 10000 || (total && page * 10000 >= total)) break;
    await sleep(150);
  }
  return rows;
}

function buildMomoMaps(rows) {
  const byEntp = new Map();
  const byGoods = new Map();
  const byCombo = new Map();
  const push = (map, key, row) => {
    if (!key) return;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(row);
  };
  rows.forEach((row) => {
    push(byEntp, normalizeSku(row.entpGoodsNo), row);
    push(byGoods, normalizeSku(row.goodsCode), row);
    push(byCombo, normalizeSku(`${row.goodsCode}-${row.goodsdtCode}`), row);
    push(byCombo, normalizeSku(`${row.goodsCode}|${row.goodsdtCode}`), row);
  });
  return { byEntp, byGoods, byCombo };
}

function resolveMomoProduct(product, maps) {
  const existing = product.raw.platformMappings && product.raw.platformMappings.momo || {};
  if (clean(existing.goodsCode) && clean(existing.goodsdtCode)) {
    return [{
      goodsCode: clean(existing.goodsCode),
      goodsdtCode: clean(existing.goodsdtCode),
      entpGoodsNo: normalizeSku(existing.entpGoodsNo || product.sku),
      quantity: null
    }];
  }
  let candidates = maps.byEntp.get(onlinePack(product.raw)?.sku || product.sku) || [];
  if (!candidates.length) candidates = maps.byCombo.get(product.sku) || [];
  if (!candidates.length) candidates = maps.byGoods.get(product.sku) || [];
  const unique = [];
  const seen = new Set();
  candidates.forEach((row) => {
    const key = `${row.goodsCode}|${row.goodsdtCode}`;
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(row);
    }
  });
  return unique;
}

async function syncMomoProducts(products, token) {
  if (!products.length) return new Map();
  const platformRows = await fetchMomoProducts(token);
  const maps = buildMomoMaps(platformRows);
  const updates = [];
  const resultMap = new Map();
  for (const product of products) {
    const targetStock = productTargetStock(product);
    const matches = resolveMomoProduct(product, maps);
    if (!matches.length) {
      resultMap.set(product.id, { status: 'unmapped', message: '找不到 MOMO 對應商品' });
      continue;
    }
    if (matches.length > 1) {
      resultMap.set(product.id, { status: 'duplicate', message: `MOMO 對到 ${matches.length} 個規格` });
      continue;
    }
    const match = matches[0];
    if (match.quantity != null && Number(match.quantity) === targetStock) {
      resultMap.set(product.id, { status: 'same', message: '平台庫存已相同', mapping: match });
      continue;
    }
    updates.push({ product, targetStock, match });
  }
  for (let index = 0; index < updates.length; index += 100) {
    const batch = updates.slice(index, index + 100);
    const payload = await momoPost(MOMO_STOCK_URL, token, {
      listGoodsStockModify: batch.map((row) => ({
        goodsCode: row.match.goodsCode,
        goodsdtCode: row.match.goodsdtCode,
        quantity: row.targetStock
      }))
    }, 'MOMO 庫存');
    const responseMap = new Map(asArray(payload.result).map((row) => [`${clean(row.goodsCode)}|${clean(row.goodsdtCode)}`, row]));
    for (const row of batch) {
      const response = responseMap.get(`${row.match.goodsCode}|${row.match.goodsdtCode}`);
      const ok = response && response.success === true;
      resultMap.set(row.product.id, ok
        ? { status: 'success', message: 'MOMO 庫存更新成功', mapping: row.match }
        : { status: 'error', message: clean(response && response.errorMessage) || 'MOMO 未回傳成功' });
    }
    await sleep(150);
  }
  return resultMap;
}

function recursiveValues(object, key, output = []) {
  if (Array.isArray(object)) {
    object.forEach((item) => recursiveValues(item, key, output));
    return output;
  }
  if (!object || typeof object !== 'object') return output;
  Object.entries(object).forEach(([childKey, value]) => {
    if (childKey === key) output.push(value);
    recursiveValues(value, key, output);
  });
  return output;
}

function collectCoupangItemMappings(object, output = []) {
  if (Array.isArray(object)) {
    object.forEach((item) => collectCoupangItemMappings(item, output));
    return output;
  }
  if (!object || typeof object !== 'object') return output;
  const vendorItemId = clean(object.vendorItemId || object.vendoritemid);
  if (vendorItemId) {
    output.push({
      vendorItemId,
      externalVendorSku: normalizeSku(object.externalVendorSku || object.externalVendorSKU || object.externalVendorSkuCode || object.sellerProductCode || object.sellerProductItemCode)
    });
  }
  Object.values(object).forEach((value) => collectCoupangItemMappings(value, output));
  return output;
}

async function resolveCoupangItems(product, config) {
  const sellerSku = onlinePack(product.raw)?.sku || product.sku;
  const existing = product.raw.platformMappings && product.raw.platformMappings.coupang || {};
  const existingIds = [...new Set(asArray(existing.vendorItemIds).map(clean).filter(Boolean))];
  if (existingIds.length) return existingIds;
  const path = `/v2/providers/seller_api/apis/api/v1/marketplace/seller-products/external-vendor-sku-codes/${encodeURIComponent(sellerSku)}`;
  const summary = await coupangRequest(config, 'GET', path, {}, null, 'Coupang SKU 查詢');
  const summaryMappings = collectCoupangItemMappings(summary);
  let vendorIds = [...new Set(summaryMappings.filter((row) => !row.externalVendorSku || row.externalVendorSku === sellerSku).map((row) => row.vendorItemId))];
  if (vendorIds.length) return vendorIds;
  const sellerIds = [...new Set(recursiveValues(summary, 'sellerProductId').map(clean).filter(Boolean))];
  for (const sellerId of sellerIds) {
    const detailPath = `/v2/providers/seller_api/apis/api/v1/marketplace/seller-products/${encodeURIComponent(sellerId)}`;
    const detail = await coupangRequest(config, 'GET', detailPath, {}, null, 'Coupang 商品查詢');
    const mappings = collectCoupangItemMappings(detail);
    const exact = mappings.filter((row) => row.externalVendorSku === sellerSku);
    const selected = exact.length ? exact : (mappings.length === 1 ? mappings : []);
    vendorIds = [...new Set([...vendorIds, ...selected.map((row) => row.vendorItemId)])];
  }
  return vendorIds;
}

async function syncCoupangProduct(product, targetStock, config) {
  const vendorItemIds = await resolveCoupangItems(product, config);
  if (!vendorItemIds.length) return { status: 'unmapped', message: '找不到 Coupang vendorItemId' };
  const messages = [];
  for (const vendorItemId of vendorItemIds) {
    const inventoryPath = `/v2/providers/seller_api/apis/api/v1/marketplace/vendor-items/${encodeURIComponent(vendorItemId)}/inventories`;
    const currentPayload = await coupangRequest(config, 'GET', inventoryPath, {}, null, 'Coupang 庫存查詢');
    const current = numberOrNull(deepValue(currentPayload, ['data', 'amountInStock'])) ?? numberOrNull(firstValue(currentPayload.data || {}, ['quantity', 'stockQuantity', 'availableStock', 'inventoryQuantity']));
    if (current === targetStock) {
      messages.push(`${vendorItemId}:已相同`);
      continue;
    }
    const updatePath = `/v2/providers/seller_api/apis/api/v1/marketplace/vendor-items/${encodeURIComponent(vendorItemId)}/quantities/${targetStock}`;
    await coupangRequest(config, 'PUT', updatePath, {}, null, 'Coupang 庫存更新');
    messages.push(`${vendorItemId}:${current == null ? '?' : current}→${targetStock}`);
    await sleep(80);
  }
  return { status: messages.every((message) => message.includes('已相同')) ? 'same' : 'success', message: messages.join('；').slice(0, 600), mapping: { vendorItemIds } };
}

async function syncCandidateProducts(db, products, changedProductIds, settings, credentials, runtime) {
  const singleProducts = products.map(singleOffer).filter(Boolean);
  const singleSummary = singleProducts.length
    ? await syncCandidateProducts(db, singleProducts, changedProductIds, settings, credentials, runtime)
    : null;
  const baselineCompleted = runtime.baselineCompleted === true;
  const baselineAt = parseDate(runtime.baselineCompletedAt);
  const candidates = [];
  for (const product of products) {
    if (!product.sku) continue;
    const target = productTargetStock(product);
    const state = inventorySyncState(product);
    const hasPlatformHistory = Object.entries(settings.platforms).some(([platform, enabled]) =>
      enabled && state[platform] && typeof state[platform] === 'object'
    );
    const needsPlatform = Object.entries(settings.platforms).some(([platform, enabled]) => {
      if (!enabled) return false;
      const platformState = state[platform];
      if (!platformState || typeof platformState !== 'object') return hasPlatformHistory;
      const last = platformState.lastSyncedStock;
      if (last === undefined || last === null || last === '') return true;
      return Number(last) !== target;
    });
    const updatedAt = parseDate(product.raw.updatedAt);
    const changedAfterBaseline = baselineCompleted && baselineAt && updatedAt && updatedAt > baselineAt;
    if (changedProductIds.has(product.id) || needsPlatform || (!hasPlatformHistory && changedAfterBaseline)) candidates.push(product);
  }
  const summary = {
    ...(singleSummary ? { singleOffers: singleSummary } : {}),
    candidates: candidates.length,
    baseline: baselineCompleted ? 0 : Math.max(0, products.length - candidates.length),
    EasyStore: { success: 0, same: 0, error: 0, unmapped: 0 },
    MOMO: { success: 0, same: 0, error: 0, unmapped: 0 },
    Coupang: { success: 0, same: 0, error: 0, unmapped: 0 }
  };
  if (!candidates.length) return summary;

  if (settings.platforms.EasyStore) {
    for (const product of candidates) {
      const target = productTargetStock(product);
      let result;
      try {
        result = await easyStoreUpdateProduct(product, target, credentials.easyStoreToken);
      } catch (error) {
        result = { status: 'error', message: clean(error.message).slice(0, 600) };
      }
      const bucket = result.status === 'unmapped' ? 'unmapped' : (result.status === 'same' ? 'same' : (result.status === 'success' ? 'success' : 'error'));
      summary.EasyStore[bucket] += 1;
      await updateProductPlatformState(product, 'EasyStore', result, target);
      if (result.mapping) {
        const mappings = mergePlatformMappings(product.raw.platformMappings, { easyStore: result.mapping });
        await product.ref.set({ [product.singleOffer ? 'onlineSingleMappings' : 'platformMappings']: mappings }, { merge: true });
        product.raw.platformMappings = mappings;
      }
    }
  }

  if (settings.platforms.MOMO) {
    let results;
    try {
      results = await syncMomoProducts(candidates, credentials.momoToken);
    } catch (error) {
      results = new Map(candidates.map((product) => [product.id, { status: 'error', message: clean(error.message).slice(0, 600) }]));
    }
    for (const product of candidates) {
      const target = productTargetStock(product);
      const result = results.get(product.id) || { status: 'error', message: 'MOMO 無同步結果' };
      const bucket = result.status === 'unmapped' || result.status === 'duplicate' ? 'unmapped' : (result.status === 'same' ? 'same' : (result.status === 'success' ? 'success' : 'error'));
      summary.MOMO[bucket] += 1;
      await updateProductPlatformState(product, 'MOMO', result, target);
      if (result.mapping) {
        const mappings = mergePlatformMappings(product.raw.platformMappings, { momo: result.mapping });
        await product.ref.set({ [product.singleOffer ? 'onlineSingleMappings' : 'platformMappings']: mappings }, { merge: true });
        product.raw.platformMappings = mappings;
      }
    }
  }

  if (settings.platforms.Coupang) {
    const config = {
      vendorId: credentials.coupangVendorId,
      accessKey: credentials.coupangAccessKey,
      secretKey: credentials.coupangSecretKey
    };
    for (const product of candidates) {
      const target = productTargetStock(product);
      let result;
      try {
        result = await syncCoupangProduct(product, target, config);
      } catch (error) {
        result = { status: 'error', message: clean(error.message).slice(0, 600) };
      }
      const bucket = result.status === 'unmapped' ? 'unmapped' : (result.status === 'same' ? 'same' : (result.status === 'success' ? 'success' : 'error'));
      summary.Coupang[bucket] += 1;
      await updateProductPlatformState(product, 'Coupang', result, target);
      if (result.mapping) {
        const mappings = mergePlatformMappings(product.raw.platformMappings, { coupang: result.mapping });
        await product.ref.set({ [product.singleOffer ? 'onlineSingleMappings' : 'platformMappings']: mappings }, { merge: true });
        product.raw.platformMappings = mappings;
      }
      await sleep(80);
    }
  }
  return summary;
}

async function fetchAllPlatformLines(settings, credentials, start, end) {
  const result = { lines: [], platforms: {} };
  const tasks = [];
  if (settings.platforms.EasyStore) {
    tasks.push((async () => {
      try {
        const lines = await fetchEasyStoreOrders(start, end, credentials.easyStoreToken);
        result.lines.push(...lines);
        result.platforms.EasyStore = { status: 'success', lines: lines.length, complete: true };
      } catch (error) {
        result.platforms.EasyStore = { status: 'error', error: clean(error.message).slice(0, 800), lines: 0 };
      }
    })());
  }
  if (settings.platforms.MOMO) {
    tasks.push((async () => {
      try {
        const lines = await fetchMomoOrders(start, end, credentials.momoToken);
        result.lines.push(...lines);
        result.platforms.MOMO = { status: 'success', lines: lines.length, complete: true };
      } catch (error) {
        result.platforms.MOMO = { status: 'error', error: clean(error.message).slice(0, 800), lines: 0 };
      }
    })());
  }
  if (settings.platforms.Coupang) {
    tasks.push((async () => {
      try {
        const lines = await fetchCoupangOrders(start, end, {
          vendorId: credentials.coupangVendorId,
          accessKey: credentials.coupangAccessKey,
          secretKey: credentials.coupangSecretKey
        });
        result.lines.push(...lines);
        result.platforms.Coupang = { status: 'success', lines: lines.length, complete: true };
      } catch (error) {
        result.platforms.Coupang = { status: 'error', error: clean(error.message).slice(0, 800), lines: 0 };
      }
    })());
  }
  await Promise.all(tasks);
  const unique = new Map();
  result.lines.forEach((line) => unique.set(line.id, line));
  result.lines = [...unique.values()];
  return result;
}

async function runPlatformOrderSync(trigger) {
  if (!admin.apps.length) admin.initializeApp();
  const db = admin.firestore();
  const lock = await acquireLock(db, trigger);
  const runRef = db.collection(RUN_COLLECTION).doc(lock.runId);
  const startedAt = new Date();
  let finalResult = { status: 'failed', summary: {} };
  await runRef.set({
    runId: lock.runId,
    trigger,
    status: 'running',
    startedAt: admin.firestore.FieldValue.serverTimestamp(),
    version: VERSION
  });
  try {
    await ensureOfficialInventoryMode(db);
    const settings = await readSettings(db);
    if (!settings.enabled) {
      finalResult = { status: 'disabled', summary: { message: '平台訂單同步已停用' } };
      await runRef.set({ status: 'disabled', finishedAt: admin.firestore.FieldValue.serverTimestamp(), settings }, { merge: true });
      return finalResult;
    }
    const credentials = {
      easyStoreToken: EASYSTORE_ACCESS_TOKEN.value(),
      momoToken: MOMO_API_TOKEN.value(),
      coupangVendorId: COUPANG_VENDOR_ID.value(),
      coupangAccessKey: COUPANG_ACCESS_KEY.value(),
      coupangSecretKey: COUPANG_SECRET_KEY.value()
    };
    const end = new Date();
    const start = new Date(end.getTime() - settings.lookbackDays * 24 * 60 * 60 * 1000);
    const products = await loadProducts(db);
    const productMap = buildProductMap(products);
    const fetched = await fetchAllPlatformLines(settings, credentials, start, end);
    const processing = { applied: 0, alreadyApplied: 0, historical: 0, reversed: 0, returnReview: 0, ignored: 0, unmatched: 0, missingSku: 0, dryRun: 0, errors: 0 };
    const changedProductIds = new Set();
    for (const line of fetched.lines) {
      try {
        const result = await applyOrderLine(db, line, productMap, settings, lock.runId);
        if (result.productId && (result.status === 'applied' || result.status === 'reversed')) changedProductIds.add(result.productId);
        if (result.status === 'applied') processing.applied += 1;
        else if (result.status === 'already-applied') processing.alreadyApplied += 1;
        else if (result.status === 'historical') processing.historical += 1;
        else if (result.status === 'reversed') processing.reversed += 1;
        else if (result.status === 'return-review') processing.returnReview += 1;
        else if (result.status === 'ignored' || result.status === 'cancelled-ignored' || result.status === 'already-reversed') processing.ignored += 1;
        else if (result.status === 'missing-sku') processing.missingSku += 1;
        else if (result.status === 'unmatched-sku' || result.status === 'duplicate-sku') processing.unmatched += 1;
        else if (result.status === 'dry-run') processing.dryRun += 1;
      } catch (error) {
        processing.errors += 1;
        const errorRef = db.collection(ORDER_COLLECTION).doc(line.id);
        const errorSnap = await errorRef.get();
        const existing = errorSnap.exists ? errorSnap.data() || {} : {};
        await errorRef.set({
          ...line,
          ...resolvedOrderDateFields(existing, line),
          processingStatus: 'error',
          processingError: clean(error.message).slice(0, 800),
          inventoryApplied: false,
          lastSeenAt: admin.firestore.FieldValue.serverTimestamp(),
          syncRunId: lock.runId,
          version: VERSION
        }, { merge: true });
      }
    }
    const reconciliation = await reconcileMissingPlatformOrders(db, fetched.lines, fetched.platforms, start.toISOString(), end.toISOString(), productMap, settings, lock.runId);
    reconciliation.changedProductIds.forEach((id) => changedProductIds.add(id));
    processing.reversed += reconciliation.reversed;
    processing.errors += reconciliation.errors;
    const refreshedProducts = await loadProducts(db);
    const runtimeSnap = await lock.ref.get();
    const runtime = runtimeSnap.exists ? runtimeSnap.data() || {} : {};
    const inventorySync = settings.applyInventory
      ? await syncCandidateProducts(db, refreshedProducts, changedProductIds, settings, credentials, runtime)
      : { skipped: true, reason: 'applyInventory=false' };
    const priceSync = await syncCandidatePrices(db, refreshedProducts, settings, credentials, lock.runId, { deferCoupangToAgent: true });
    const priceTargets = priceTargetsForAgent(refreshedProducts);
    await lock.ref.set({ baselineCompleted: true, baselineCompletedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
    const platformErrors = Object.values(fetched.platforms).filter((row) => row.status === 'error').length;
    const priceErrors = priceSyncErrorCount(priceSync);
    const status = processing.errors || platformErrors || priceErrors ? 'completed-with-errors' : 'completed';
    const summary = {
      queryFrom: start.toISOString(),
      queryTo: end.toISOString(),
      fetchedLines: fetched.lines.length,
      platformFetch: fetched.platforms,
      processing,
      reconciliation: { reviewed: reconciliation.reviewed, reversed: reconciliation.reversed, errors: reconciliation.errors },
      changedProducts: changedProductIds.size,
      inventorySync,
      priceSync,
      estimatedNetRate: settings.estimatedNetRate,
      applyInventory: settings.applyInventory,
      durationSeconds: Math.round((Date.now() - startedAt.getTime()) / 1000)
    };
    await runRef.set({
      status,
      finishedAt: admin.firestore.FieldValue.serverTimestamp(),
      summary,
      settings,
      version: VERSION
    }, { merge: true });
    await db.collection('opsSyncJobs').doc(lock.runId).set({
      jobNo: lock.runId,
      type: 'platformOrderInventorySync',
      status,
      platforms: Object.keys(settings.platforms).filter((platform) => settings.platforms[platform]),
      productCount: changedProductIds.size,
      orderLineCount: fetched.lines.length,
      note: `訂單 ${fetched.lines.length} 筆；本次正式扣庫存 ${processing.applied} 筆；取消回補 ${processing.reversed} 筆；價格同步異常 ${priceErrors} 項；其他異常 ${processing.errors + platformErrors} 筆`,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      createdBy: trigger,
      version: VERSION
    }, { merge: true });
    finalResult = { status, summary };
    return finalResult;
  } catch (error) {
    const message = clean(error.message || error).slice(0, 1200);
    await runRef.set({
      status: 'failed',
      error: message,
      finishedAt: admin.firestore.FieldValue.serverTimestamp(),
      version: VERSION
    }, { merge: true });
    finalResult = { status: 'failed', summary: { error: message } };
    throw error;
  } finally {
    await releaseLock(lock, finalResult).catch((error) => console.error('release platform sync lock failed', error));
  }
}

async function assertAdmin(request) {
  if (!request.auth || !request.auth.uid) throw new HttpsError('unauthenticated', '請先登入 Firebase 管理者帳號。');
  const email = clean(request.auth.token && request.auth.token.email).toLowerCase();
  if (ADMIN_EMAILS.has(email)) return;
  const db = admin.firestore();
  const adminSnap = await db.collection('admins').doc(request.auth.uid).get();
  if (adminSnap.exists && adminSnap.data().enabled !== false) return;
  throw new HttpsError('permission-denied', '只有管理者可以執行平台同步。');
}

function requestOrigin(request) {
  const headers = request && request.rawRequest && request.rawRequest.headers || {};
  const direct = clean(headers.origin).toLowerCase();
  if (direct) return direct.replace(/\/$/, '');
  const referer = clean(headers.referer || headers.referrer);
  if (!referer) return '';
  try { return new URL(referer).origin.toLowerCase().replace(/\/$/, ''); }
  catch (_) { return ''; }
}

function assertSafeDryRunCaller(request) {
  const source = clean(request && request.data && request.data.source).toLowerCase();
  const origin = requestOrigin(request);
  const allowedOrigins = new Set([
    'https://danny700808.github.io',
    'https://www.mingtinghuang.com',
    'https://mingtinghuang.com'
  ]);
  if (source === 'operations-hub' && allowedOrigins.has(origin)) return;
  throw new HttpsError('permission-denied', '目前只允許從全通路營運中心執行安全測試同步。');
}


function agentRawBody(req) {
  if (req && req.rawBody) return Buffer.from(req.rawBody);
  return Buffer.from(JSON.stringify((req && req.body) || {}), 'utf8');
}

function verifyLocalAgentRequest(req) {
  const timestamp = clean(req && req.headers && req.headers['x-youzi-timestamp']);
  const signature = clean(req && req.headers && req.headers['x-youzi-signature']).toLowerCase();
  const seconds = Number(timestamp || 0);
  if (!Number.isFinite(seconds) || Math.abs(Date.now() / 1000 - seconds) > 10 * 60) {
    throw new Error('本機同步驗證時間已失效。');
  }
  const secret = clean(COUPANG_SECRET_KEY.value());
  if (!secret) throw new Error('Coupang Secret Key 尚未設定。');
  const body = agentRawBody(req);
  const expected = crypto.createHmac('sha256', secret).update(`${timestamp}.`).update(body).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signature, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new Error('本機同步驗證失敗。');
}

function inventoryTargetsForProducts(products, productIds) {
  const wanted = productIds instanceof Set ? productIds : new Set(productIds || []);
  return products
    .filter((product) => wanted.has(product.id) && product.sku)
    .flatMap(product => [product, singleOffer(product)].filter(Boolean))
    .map((product) => ({
      productId: product.id,
      sku: onlinePack(product.raw)?.sku || product.sku,
      targetStock: productTargetStock(product),
      productName: clean(product.raw.internalName || product.raw.originalName || product.raw.name || ''),
    }));
}

function priceTargetsForAgent(products, runId) {
  const targets = [];
  for (const product of products) {
    if (!product.sku) continue;
    const state = priceSyncState(product);
    const coupangState = state.Coupang && typeof state.Coupang === 'object' ? state.Coupang : {};
    if (runId && coupangState.runId !== runId) continue;
    const targetPrice = platformTargetPrice(product, 'Coupang');
    if (clean(coupangState.status).toLowerCase() !== 'agent-required' || targetPrice == null || targetPrice % 10 !== 0) continue;
    targets.push({
      productId: product.id,
      sku: onlinePack(product.raw)?.sku || product.sku,
      platform: 'Coupang',
      targetPrice,
      platformMappings: priceAgentMapping(product,'Coupang')
    });
  }
  return targets;
}

function momoPriceTargetsForAgent(products, runId) {
  return products.filter(p => p.sku && priceSyncState(p).MOMO?.status === 'agent-required' && (!runId || priceSyncState(p).MOMO.runId === runId))
    .map(p => ({productId:p.id,sku:sellerSku(p),platform:'MOMO',targetPrice:platformTargetPrice(p,'MOMO'),
      platformMappings:priceAgentMapping(p,'MOMO')}));
}

async function recordAgentCoupangPriceResults(db, results, originalRunId, reportRunId) {
  const summary = { reported: 0, success: 0, errors: 0, ignored: 0 };
  for (const raw of asArray(results)) {
    const platform = clean(raw && raw.platform) || 'Coupang';
    if (!['MOMO', 'Coupang'].includes(platform)) { summary.ignored += 1; continue; }
    const productId = clean(raw && raw.productId);
    const targetPrice = numberOrNull(raw && raw.targetPrice);
    if (!productId || productId.includes('/') || !Number.isSafeInteger(targetPrice) || targetPrice < 0 || !originalRunId) {
      summary.ignored += 1;
      continue;
    }
    const ref = db.collection(PRODUCT_COLLECTION).doc(productId);
    const product = { id: productId, ref, sku:normalizeSku(raw.sku) };
    const status = clean(raw && raw.status).toLowerCase();
    const result = {
      status: ['success', 'same', 'error', 'manual-required', 'unmapped'].includes(status) ? status : 'error',
      message: clean(raw && raw.message).slice(0, 700),
      executionMode: 'store-windows-agent'
    };
    const vendorItemIds = asArray(raw && raw.vendorItemIds).map(clean).filter(Boolean);
    if (raw.evidence) {
      result.evidence = raw.evidence;
      if (raw.evidence.status === 'mismatch') result.status = 'error';
    }
    if (platform === 'Coupang' && vendorItemIds.length) result.mapping = {vendorItemIds};
    if (!await updateProductPriceState(db, product, platform, result, targetPrice, originalRunId, true)) {
      summary.ignored += 1;
      continue;
    }
    summary.reported += 1;
    if (result.status === 'success' || result.status === 'same') summary.success += 1;
    else summary.errors += 1;
  }
  return summary;
}

async function runPlatformOrderSyncFromAgent(payload) {
  if (!admin.apps.length) admin.initializeApp();
  const db = admin.firestore();
  const trigger = clean(payload && payload.trigger) || 'local-agent';
  const lock = await acquireLock(db, trigger);
  const runRef = db.collection(RUN_COLLECTION).doc(lock.runId);
  const startedAt = new Date();
  let finalResult = { status: 'failed', summary: {} };
  await runRef.set({
    runId: lock.runId,
    trigger,
    status: 'running',
    startedAt: admin.firestore.FieldValue.serverTimestamp(),
    source: 'store-windows-agent',
    version: VERSION,
  });
  try {
    await ensureOfficialInventoryMode(db);
    const settings = await readSettings(db);
    if (!settings.enabled) {
      finalResult = { status: 'disabled', summary: { message: '平台訂單同步已停用' } };
      await runRef.set({ status: 'disabled', finishedAt: admin.firestore.FieldValue.serverTimestamp(), settings }, { merge: true });
      return { ...finalResult, applyInventory: settings.applyInventory, inventoryTargets: [] };
    }
    // 改價回報是一個獨立、極小的工作：不得再抓訂單或依「資料缺席」做取消處理。
    if (payload && payload.priceReportOnly === true) {
      const priceReport = await recordAgentCoupangPriceResults(
        db,
        payload.priceResults,
        clean(payload.priceRunId),
        lock.runId
      );
      const status = priceReport.errors ? 'completed-with-errors' : 'completed';
      const summary = { priceReport, executionMode: 'store-windows-agent', durationSeconds: Math.round((Date.now() - startedAt.getTime()) / 1000) };
      await runRef.set({ status, finishedAt: admin.firestore.FieldValue.serverTimestamp(), summary, source: 'store-windows-agent-price-report', version: VERSION }, { merge: true });
      finalResult = { status, summary };
      return { status, summary, runId: lock.runId, inventoryTargets: [], priceTargets: [] };
    }
    const queryToDate = parseDate(payload && payload.queryTo) || new Date();
    const queryFromDate = parseDate(payload && payload.queryFrom) || new Date(queryToDate.getTime() - settings.lookbackDays * 24 * 60 * 60 * 1000);
    const queryFrom = queryFromDate.toISOString();
    const queryTo = queryToDate.toISOString();
    const platformFetch = payload && payload.platformFetch && typeof payload.platformFetch === 'object' ? { ...payload.platformFetch } : {};
    const rawLines = Array.isArray(payload && payload.lines) ? payload.lines.slice() : [];
    // EasyStore 不受 MOMO／Coupang 固定 IP 限制，由橋接函式直接再抓官方 created_at。
    // 即使店內代理漏掉剛成立的 EasyStore 訂單，這裡仍會補齊並以官方下單時間覆蓋同一筆資料。
    if (settings.platforms.EasyStore) {
      try {
        const easyStoreLines = await fetchEasyStoreOrders(queryFromDate, queryToDate, EASYSTORE_ACCESS_TOKEN.value());
        rawLines.push(...easyStoreLines);
        platformFetch.EasyStore = { status: 'success', lines: easyStoreLines.length, complete: true, source: 'cloud-official-api' };
      } catch (error) {
        const previous = platformFetch.EasyStore && typeof platformFetch.EasyStore === 'object' ? platformFetch.EasyStore : {};
        platformFetch.EasyStore = clean(previous.status).toLowerCase() === 'success'
          ? { ...previous, supplementError: clean(error.message).slice(0, 800) }
          : { status: 'error', error: clean(error.message).slice(0, 800), lines: 0, source: 'cloud-official-api' };
      }
    }
    const unique = new Map();
    rawLines.forEach((row) => {
      const line = normalizeLine({ ...(row || {}), syncReferenceAt: queryToDate });
      unique.set(line.id + (line.cancellationEventId ? ":claim:" + line.cancellationEventId : ""), line);
    });
    const lines = [...unique.values()];
    const products = await loadProducts(db, true);
    const productMap = buildProductMap(products);
    const processing = { applied: 0, alreadyApplied: 0, historical: 0, reversed: 0, returnReview: 0, ignored: 0, unmatched: 0, missingSku: 0, dryRun: 0, errors: 0 };
    const changedProductIds = new Set();
    for (const line of lines) {
      try {
        const result = await applyOrderLine(db, line, productMap, settings, lock.runId);
        if (result.productId && (result.status === 'applied' || result.status === 'reversed')) changedProductIds.add(result.productId);
        if (result.status === 'applied') processing.applied += 1;
        else if (result.status === 'already-applied') processing.alreadyApplied += 1;
        else if (result.status === 'historical') processing.historical += 1;
        else if (result.status === 'reversed') processing.reversed += 1;
        else if (result.status === 'return-review') processing.returnReview += 1;
        else if (result.status === 'ignored' || result.status === 'cancelled-ignored' || result.status === 'already-reversed') processing.ignored += 1;
        else if (result.status === 'missing-sku') processing.missingSku += 1;
        else if (result.status === 'unmatched-sku' || result.status === 'duplicate-sku') processing.unmatched += 1;
        else if (result.status === 'dry-run') processing.dryRun += 1;
      } catch (error) {
        processing.errors += 1;
        const errorRef = db.collection(ORDER_COLLECTION).doc(line.id);
        const errorSnap = await errorRef.get();
        const existing = errorSnap.exists ? errorSnap.data() || {} : {};
        await errorRef.set({
          ...line,
          ...resolvedOrderDateFields(existing, line),
          processingStatus: 'error',
          processingError: clean(error.message).slice(0, 800),
          inventoryApplied: false,
          lastSeenAt: admin.firestore.FieldValue.serverTimestamp(),
          syncRunId: lock.runId,
          version: VERSION,
        }, { merge: true });
      }
    }
    const reconciliation = await reconcileMissingPlatformOrders(db, lines, platformFetch, queryFrom, queryTo, productMap, settings, lock.runId);
    reconciliation.changedProductIds.forEach((id) => changedProductIds.add(id));
    processing.reversed += reconciliation.reversed;
    processing.errors += reconciliation.errors;
    const requestedPriceIds = new Set(asArray(payload && payload.priceProductIds).map(clean).filter(Boolean));
    const refreshedProducts = await refreshAgentProducts(db, products, changedProductIds, requestedPriceIds);
    const inventoryTargets = settings.applyInventory
      ? inventoryTargetsForProducts(refreshedProducts, changedProductIds)
      : [];
    const credentials = {
      easyStoreToken: EASYSTORE_ACCESS_TOKEN.value(),
      momoToken: MOMO_API_TOKEN.value(),
      coupangVendorId: COUPANG_VENDOR_ID.value(),
      coupangAccessKey: COUPANG_ACCESS_KEY.value(),
      coupangSecretKey: COUPANG_SECRET_KEY.value()
    };
    const plan = pricePlan(refreshedProducts, settings, requestedPriceIds, trigger === 'web-manual', Date.now(), asArray(payload?.priceRequests));
    const priceProducts = refreshedProducts.filter(product => plan.selected.has(product.id));
    const priceSync = await syncCandidatePrices(db, priceProducts, settings, credentials, lock.runId,
      { deferCoupangToAgent:true, productMap, plan });
    priceSync.requestedProducts = priceProducts.length;
    priceSync.skippedForNormalOrderSync = !priceProducts.length;
    const priceTargets = priceTargetsForAgent(priceProducts, lock.runId);
    const momoPriceTargets = settings.platforms.MOMO ? momoPriceTargetsForAgent(priceProducts, lock.runId) : [];
    const priceErrors = priceSyncErrorCount(priceSync);
    const status = processing.errors || priceErrors ? 'completed-with-errors' : 'completed';
    const summary = {
      queryFrom,
      queryTo,
      fetchedLines: lines.length,
      platformFetch,
      processing,
      reconciliation: { reviewed: reconciliation.reviewed, reversed: reconciliation.reversed, errors: reconciliation.errors },
      changedProducts: changedProductIds.size,
      applyInventory: settings.applyInventory,
      priceSync,
      executionMode: 'store-windows-agent',
      durationSeconds: Math.round((Date.now() - startedAt.getTime()) / 1000),
    };
    await runRef.set({
      status,
      finishedAt: admin.firestore.FieldValue.serverTimestamp(),
      summary,
      settings,
      source: 'store-windows-agent',
      version: VERSION,
    }, { merge: true });
    await db.collection('opsSyncJobs').doc(lock.runId).set({
      jobNo: lock.runId,
      type: 'platformOrderInventorySync',
      status,
      platforms: Object.keys(platformFetch),
      productCount: changedProductIds.size,
      orderLineCount: lines.length,
      note: `本機代理讀取訂單 ${lines.length} 筆；本次正式扣庫存 ${processing.applied} 筆；取消回補 ${processing.reversed} 筆；價格同步異常 ${priceErrors} 項；其他異常 ${processing.errors} 筆`,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      createdBy: trigger,
      source: 'store-windows-agent',
      version: VERSION,
    }, { merge: true });
    finalResult = { status, summary };
    return { status, summary, applyInventory: settings.applyInventory, inventoryTargets, priceTargets, momoPriceTargets, runId: lock.runId };
  } catch (error) {
    const message = clean(error.message || error).slice(0, 1200);
    await runRef.set({ status: 'failed', error: message, finishedAt: admin.firestore.FieldValue.serverTimestamp(), version: VERSION }, { merge: true });
    finalResult = { status: 'failed', summary: { error: message } };
    throw error;
  } finally {
    await releaseLock(lock, finalResult).catch((error) => console.error('release local-agent sync lock failed', error));
  }
}

// The store agent uses its existing signed bridge, never anonymous Firestore access.
function validateAgentStateOperation(payload) {
  const op=clean(payload.operation),path=clean(payload.path),collection=clean(payload.collection);
  const fields=payload.fields&&typeof payload.fields==='object'&&!Array.isArray(payload.fields)?payload.fields:{};
  const allowed={
    opsPlatformSyncRequests:['status','claimedAt','claimedBy','agentVersion','error','runId','finishedAt',
      'stage','orderFinishedAt','inventoryFinishedAt','priceFinishedAt','progressAt','progressSummary'],
    opsPlatformInventoryQueue:['status','lastAttemptStatus','processedAt','lastAttemptAt','runId','targetStock','results','agentVersion'],
    opsPlatformSyncRuns:['summary','status','localInventoryFinishedAt','agentVersion','coupangPriceAgent','coupangPriceAgentUpdatedAt'],
    opsSettings:['online','status','computerName','computerLabel','lastHeartbeatAt','agentVersion','schedule','currentTrigger','lastRunStartedAt','lastRunFinishedAt','lastRunId','lastRunStatus','lastError']
  };
  if(op==='query'&&['opsPlatformSyncRequests','opsPlatformInventoryQueue'].includes(collection)&&payload.field==='status'&&payload.value==='pending'){
    const afterQueueId=clean(payload.afterQueueId);
    if(afterQueueId&&(collection!=='opsPlatformInventoryQueue'||afterQueueId.includes('/')||['.','..'].includes(afterQueueId)))throw new Error('Invalid queue cursor');
    return {op,collection,limit:Math.max(1,Math.min(500,Math.floor(Number(payload.limit)||20))),afterQueueId};
  }
  const parts=path.split('/');
  if(parts.length!==2||!parts[1]||parts[1]==='.'||parts[1]==='..')throw new Error('Unsupported agent state path');
  if(op==='get'&&['opsInternalProducts','opsPlatformSyncRuns'].includes(parts[0]))return {op,path};
  if(op==='patch'&&hasOwn(allowed,parts[0])&&(parts[0]!=='opsSettings'||parts[1]==='platformLocalAgent')&&Object.keys(fields).every(k=>allowed[parts[0]].includes(k))){
    const command={op,path,fields};
    if(parts[0]==='opsPlatformInventoryQueue'){
      if(hasOwn(payload,'expectedQueueVersion'))command.expectedQueueVersion=payload.expectedQueueVersion;
      else if(hasOwn(payload,'expectedQueueUpdatedAt'))command.expectedQueueUpdatedAt=payload.expectedQueueUpdatedAt;
    }
    return command;
  }
  throw new Error('Unsupported agent state operation');
}
const AGENT_STOCK_FIELDS=['internalSku','sku','code','currentStock','onlinePackSku','onlinePackUnits','onlineSingleEnabled','reservedStock','internalName','originalName','name','updatedAt'];

function versionStamp(value) {
  if (value == null) return '';
  const seconds = value.seconds ?? value._seconds;
  return seconds == null ? clean(value) : String(seconds) + ':' + (value.nanoseconds ?? value._nanoseconds ?? 0);
}

async function handleAgentStateOperation(payload,db=admin.firestore()) {
  const command=validateAgentStateOperation(payload);
  if(command.op==='query'){
    let query=db.collection(command.collection).where('status','==','pending');
    if(command.collection==='opsPlatformInventoryQueue'){
      query=query.orderBy(admin.firestore.FieldPath.documentId());
      if(command.afterQueueId)query=query.startAfter(command.afterQueueId);
    }
    const snap=await query.limit(command.limit).get();
    const rows=snap.docs.map(doc=>[doc.id,command.collection==='opsPlatformInventoryQueue'
      ? {...doc.data(),_queueVersion:versionStamp(doc.updateTime)} : doc.data()]);
    if(command.collection==='opsPlatformInventoryQueue'){
      const ids=[...new Set(rows.map(([id,data])=>clean(data.productId||id)).filter(id=>id&&!id.includes('/')))];
      const products=new Map();
      for(let offset=0;offset<ids.length;offset+=100){
        const docs=await db.getAll(...ids.slice(offset,offset+100).map(id=>db.collection(PRODUCT_COLLECTION).doc(id)),{fieldMask:AGENT_STOCK_FIELDS});
        docs.forEach(doc=>products.set(doc.id,doc.exists?doc.data():{}));
      }
      rows.forEach(([id,data])=>{data._currentProduct=products.get(clean(data.productId||id))||{};});
    }
    return {rows};
  }
  const ref=db.doc(command.path);
  if(command.op==='get'){
    const snap=await ref.get(),data=snap.exists?snap.data():{};
    if(command.path.startsWith('opsInternalProducts/'))return {document:Object.fromEntries(AGENT_STOCK_FIELDS.filter(k=>data[k]!==undefined).map(k=>[k,data[k]]))};
    return {document:{summary:data.summary||{},status:data.status||''}};
  }
  // A new stock event may replace this queue row while the agent contacts the marketplaces.
  if(hasOwn(command,'expectedQueueVersion')||hasOwn(command,'expectedQueueUpdatedAt')){
    return db.runTransaction(async tx=>{
      const snap=await tx.get(ref), data=snap.exists?snap.data():{};
      const same=hasOwn(command,'expectedQueueVersion')
        ? !!command.expectedQueueVersion&&command.expectedQueueVersion===versionStamp(snap.updateTime)
        : versionStamp(command.expectedQueueUpdatedAt)===versionStamp(data.updatedAt);
      if(!same||data.status!=='pending')return {updated:false,reason:'queue-changed'};
      tx.set(ref,command.fields,{merge:true});
      return {updated:true};
    });
  }
  await ref.set(command.fields,{merge:true});return {updated:true};
}

function registerPlatformOrderSync(target) {
  const cloudSecrets = [EASYSTORE_ACCESS_TOKEN, MOMO_API_TOKEN, COUPANG_VENDOR_ID, COUPANG_ACCESS_KEY, COUPANG_SECRET_KEY];

  // 保留原函式名稱只是為了相容既有部署。真正排程由店內 Windows 電腦在 14:00、20:30 執行。
  // Google Cloud 不再呼叫受固定 IP 限制的平台 API。
  target.platformOrderSyncDaily = onSchedule({
    schedule: '0 0 1 1 *',
    timeZone: TIME_ZONE,
    region: 'asia-east1',
    timeoutSeconds: 60,
    memory: '256MiB',
  }, async () => {
    console.log('platformOrderSyncDaily compatibility check only: executionMode=store-windows-agent-14:00-20:30');
  });

  target.syncPlatformOrdersNow = onCall({
    region: [REGION, 'asia-east1'],
    timeoutSeconds: 60,
    memory: '256MiB',
  }, async () => ({
    ok: false,
    status: 'local-agent-required',
    message: 'MOMO 與 Coupang 限制固定 IP，請使用全通路營運中心的「立即同步」，或由店內電腦每天 14:00、20:30 自動執行。',
  }));

  target.platformOrderAgentBridge = onRequest({
    region: [REGION, 'asia-east1'],
    timeoutSeconds: 540,
    memory: '1GiB',
    secrets: [EASYSTORE_ACCESS_TOKEN, MOMO_API_TOKEN, COUPANG_VENDOR_ID, COUPANG_ACCESS_KEY, COUPANG_SECRET_KEY],
    cors: false,
  }, async (req, res) => {
    if (req.method !== 'POST') {
      res.status(405).json({ ok: false, message: 'Method Not Allowed' });
      return;
    }
    try {
      verifyLocalAgentRequest(req);
      const result = req.body&&req.body.action==='agent-state' ? {stateResult:await handleAgentStateOperation(req.body)} : await runPlatformOrderSyncFromAgent(req.body || {});
      res.status(200).json({ ok: true, ...result });
    } catch (error) {
      console.error('[platformOrderAgentBridge]', error);
      res.status(401).json({ ok: false, message: clean(error.message || error).slice(0, 1000) });
    }
  });
}

module.exports = {
  registerPlatformOrderSync,
  _test: {
    onlinePack, buildProductMap, productTargetStock, inventoryTargetsForProducts,
    applyOrderLine,
    reverseCancelledOrder,
    reconcileMissingPlatformOrders,
    easyStoreShipmentFields,
    validateAgentStateOperation,
    handleAgentStateOperation,
    normalizeLine,
    validLine,
    orderLifecycle,
    normalizeSku,
    parseDate,
    inferMomoOrderDateFromNumber,
    orderDateTrust,
    resolvedOrderDateFields,
    platformTargetPrice,
    pricePlan, priceTargetsForAgent, syncCandidatePrices, refreshAgentProducts, easyStoreUpdateProductPrice,
    momoPriceTargetsForAgent,
    recordAgentCoupangPriceResults,
    priceSyncErrorCount,
    consumeFifoAllowNegative,
    extractOrders,
    extractLineItems
  }
};
