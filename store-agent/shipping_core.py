"""Shipping workbench: read platform orders and retain official courier documents.

This module never changes inventory/prices. No shipment mutation runs during sync.
Coupang contracts: developers.coupang.com/zh-TW/api/shipments/
  for-taiwan-onlyarrange-shipment-for-directly-integrated-courier
  for-taiwan-onlydownload-invoice-for-direct-integrated-courier
"""
from __future__ import annotations

import hashlib
import base64
import importlib.util
import json
import sqlite3
import threading
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlparse

import re
import requests
from shipping_images import match_product_image
from shipping_delivery import DeliveryBridge
from shipping_deadlines import deadline_fields
from shipping_momo_deadlines import lookup as lookup_momo_deadlines
from shipping_es_delivery import selected_delivery
from shipping_es_route import order_read
from shipping_es_receipts import ensure_archive, dismissed_receipts, reconcile_receipts
from shipping_payments import easystore_payment, coupang_payment, momo_payment
from shipping_active_queue import POLICY, pending as queue_pending, visible as queue_visible, parsed_time, expired as queue_expired

TZ = timezone(timedelta(hours=8))
CARRIERS = {"TWL_HCT": "新竹物流", "TWL_KERRY": "嘉里大榮",
            "TWL_FM": "全家", "TWL_711": "7-11"}
CP_RECONCILE_SECONDS = 20
CP_RECONCILE_ATTEMPTS = 6
spec = importlib.util.spec_from_file_location("shipping_order_source",
                                            Path(__file__).parent / "lib/order_source.py")
source = importlib.util.module_from_spec(spec)
spec.loader.exec_module(source)


class ShippingError(Exception):
    pass


class CvsPrintError(ShippingError):
    """A customer-safe reason the host could not verify a store label."""


class IncompleteOrders(ShippingError):
    """An unreadable page must not be treated as a successful empty search."""


def check_order_page(platform, payload, orders):
    if isinstance(payload, dict) and (payload.get("success") is False or payload.get("error") or payload.get("errors")):
        raise IncompleteOrders()
    if orders or isinstance(payload, list):
        return
    if isinstance(payload, dict):
        keys = ("orders", "data", "items", "results")
        if platform != "Coupang":
            keys += ("result", "list", "listOrder")
        data = payload.get("data")
        if any(isinstance(payload.get(k), list) or
               (k != "data" and isinstance(data, dict) and isinstance(data.get(k), list)) for k in keys):
            return
        if (platform == "MOMO" and payload.get("success") is True
                and str(payload.get("totalOrders")) == "0" and payload.get("listOrder") is None):
            return
    raise IncompleteOrders()


def sync_error_message(platform, error):
    """Only fixed messages cross to the packing desk, never upstream details."""
    if platform == "Coupang" and isinstance(error, source.CoupangAPIError):
        if error.reason == "key_expired":
            return "酷澎 API 金鑰已過期，請在主機更新授權後再讀取訂單；酷澎訂單尚未更新，暫停申請出貨。"
        if error.status_code in (401, 403):
            return "酷澎連線授權遭拒，請在主機核對 API 金鑰與連線設定；酷澎訂單尚未更新，暫停申請出貨。"
        if error.status_code == 429:
            return "酷澎暫時限制查詢次數，請稍後再讀取；酷澎訂單尚未更新，暫停申請出貨。"
    name = {"Coupang": "酷澎"}.get(platform, platform)
    if isinstance(error, IncompleteOrders):
        return f"{name} 回傳的訂單清單不完整，已保留前次資料，暫停此平台出貨。請重新讀取訂單。"
    if isinstance(error, (requests.Timeout, TimeoutError)):
        return f"{name} 讀取逾時，已保留前次資料，暫停此平台出貨。請稍後重新讀取訂單。"
    return f"{name} 讀取失敗（{type(error).__name__}）；此平台資料不可用於申請出貨。"


def text(v):
    return "" if v is None else str(v).strip()


def now():
    return datetime.now(TZ).isoformat(timespec="seconds")


def safe_image(v):
    return text(v) if urlparse(text(v)).scheme == "https" else ""


def channel(source_name):
    value = text(source_name).lower()
    if value in ("shopee", "shopee-taiwan"):
        return "蝦皮"
    if value in ("line", "line-shopping", "line-shopping-taiwan"):
        return "LINE"
    if value in ("sf", "web", "online-store", "online_store", "storefront"):
        return "官網"
    return "來源待確認"


def normalize_es(o):
    address = o.get("shipping_address") or o.get("pickup_address") or {}
    cancelled = bool(o.get("is_cancelled") or o.get("cancelled_at"))
    items = []
    for i in o.get("line_items") or []:
        if i.get("is_deleted"):
            continue
        q = int(i.get("quantity") or 0)
        remaining = i.get("fulfillable_quantity")
        items.append({"id": text(i["id"]), "sku": text(i.get("sku")),
                      "name": text(i.get("product_name") or i.get("title")),
                      "variant": text(i.get("variant_name")), "quantity": q,
                      "remaining": int(remaining) if remaining is not None else None,
                      "image": safe_image(i.get("image_url")), "imageSource": "訂單規格圖片",
                      "properties": i.get("properties") or []})
    fs = [f for f in o.get("fulfillments") or [] if not f.get("cancelled_at")]
    # Keep carrier unchanged: it participates in saved-label/handling bindings.
    # Shipping Fee is a charge caption, not the delivery service name.
    delivery_names = [text(f.get("tracking_company")) for f in fs]
    if not any(delivery_names):
        delivery_names = [text(f.get("name")) for f in o.get("shipping_fees") or []
                          if not f.get("is_deleted")]
    delivery_names = [n for n in delivery_names if n and n.lower() not in
                      ("shipping fee", "shipping", "運費", "預設物流", "預設物流 (一般包裹)")]
    status = text(o.get("fulfillment_status"))
    stage = ("cancelled" if cancelled else
             "pending" if status == "unfulfilled" else
             "partial" if status in ("partial", "partially_fulfilled") else
             "shipped" if status == "fulfilled" else "review")
    row = {**easystore_payment(o), "key": "EasyStore:" + text(o["id"]), "platform": "EasyStore",
            "channel": channel(o.get("source_name")), "sourceName": text(o.get("source_name")),
            "orderNo": text(o.get("name") or o.get("order_number") or o.get("number")),
            "internalOrderNo": text(o.get("order_number")),
            "externalId": text(o["id"]), "packageId": "", "date": text(o.get("created_at")),
            "stage": stage, "status": status, "platformPrinted": False, "payment": text(o.get("financial_status")),
            "recipient": " ".join(filter(None, [text(address.get("first_name") or address.get("receiver_first_name")),
                                               text(address.get("last_name") or address.get("receiver_last_name"))])),
            "phone": text(address.get("receiver_phone") or address.get("phone")),
            "pickupStore": text(address.get("name")) if not o.get("shipping_address") else "",
            "address": "".join(text(address.get(k))
                for k in ("zip", "province", "city", "address1", "address2")),
            "note": "\n".join(filter(None, [text(o.get("note")), text(o.get("remark"))])),
            "carrier": "、".join(text(f.get("name")) for f in o.get("shipping_fees") or []),
            "deliveryMethod": "、".join(dict.fromkeys(delivery_names)),
            "tracking": "、".join(text(f.get("tracking_number")) for f in fs
                               if f.get("tracking_number")),
            "items": items, "canCreate": False, "canDownload": False,
            "blockReason": "尚待接通 EasyStore／蝦皮正式貨運單服務；讀取訂單不會申請出貨。"}
    if row['channel'] in ('官網', 'LINE') and ((not row['tracking'] and stage == 'pending') or (row['channel']=='官網' and stage=='partial')):
        row.update(selected_delivery(o))
        if row.get('shippingMethod') == 'postal':
            row['canCreate'] = bool(row['recipient'] and row['phone'] and row['address'] and items)
            row['blockReason'] = '' if row['canCreate'] else '郵局標籤缺少收件資料或商品明細。'
    return row


def cp_carrier(o):
    value = text(o.get("deliveryCompanyCode") or o.get("deliveryCompanyName"))
    mapping = {"新竹物流": "TWL_HCT", "新竹貨運": "TWL_HCT", "HCT": "TWL_HCT",
               "嘉里大榮": "TWL_KERRY", "嘉里": "TWL_KERRY", "KERRY": "TWL_KERRY",
               "全家": "TWL_FM", "FamilyMart": "TWL_FM",
               "7-11": "TWL_711", "7-ELEVEN": "TWL_711"}
    return value if value in CARRIERS else mapping.get(value, "")


def normalize_cp(o, *, claims_checked=False, has_payment_claim=False, duplicate_order=False):
    items = []
    has_claim = False
    for i in o.get("orderItems") or []:
        cancelled = int(i.get("cancelCount") or 0)
        held = int(i.get("holdCountForCancel") or 0)
        has_claim |= bool(cancelled or held or i.get("canceled"))
        items.append({"id": text(i.get("vendorItemId")), "sku": text(i.get("externalVendorSkuCode")),
                      "name": text(i.get("sellerProductName") or i.get("vendorItemName")),
                      "platformName": text(i.get("vendorItemName")),
                      "variant": text(i.get("sellerProductItemName")),
                      "quantity": max(0, int(i.get("shippingCount") or 0)-cancelled-held),
                      "orderedQuantity": int(i.get("shippingCount") or 0),
                      "cancelledQuantity": cancelled, "heldQuantity": held,
                      "image": "", "imageSource": ""})
    status = text(o.get("status"))
    tracking = text(o.get("invoiceNumber"))
    carrier = cp_carrier(o)
    stage = {"ACCEPT": "pending", "INSTRUCT": "pending", "DEPARTURE": "label",
             "DELIVERING": "shipped", "FINAL_DELIVERY": "shipped",
             "NONE_TRACKING": "shipped"}.get(status, "review")
    if has_claim:
        stage = "review"
    r = o.get("receiver") or {}
    can_create = (status in ("ACCEPT", "INSTRUCT") and not tracking and not has_claim and
                  bool(items) and all(i["quantity"] > 0 for i in items))
    can_download = bool(tracking and carrier and status != "ACCEPT" and not has_claim)
    reason = ""
    if has_claim:
        reason = "含取消／退款申請數量，請先核對，暫停產生貨運單。"
    elif not carrier and tracking:
        reason = "物流公司代碼尚未辨識，無法安全下載正式貨運單。"
    elif not can_create and not can_download:
        reason = "此狀態尚不能申請或下載貨運單。"
    return {**coupang_payment(o, claims_checked, has_payment_claim, duplicate_order),
            "key": "Coupang:" + text(o["shipmentBoxId"]), "platform": "Coupang",
            "channel": "酷澎", "sourceName": "Coupang", "externalId": text(o["orderId"]),
            "orderNo": text(o["orderId"]), "packageId": text(o["shipmentBoxId"]),
            "date": text(o.get("orderedAt")), "status": status, "stage": stage, "payment": "已付款",
            "recipient": text(r.get("name")), "phone": text(r.get("safeNumber")),
            "address": "".join(text(r.get(k)) for k in ("postCode", "addr1", "addr2")),
            "note": text(o.get("parcelPrintMessage")), "tracking": tracking,
            "carrier": text(o.get("deliveryCompanyName")), "carrierCode": carrier,
            "items": items, "canCreate": can_create, "canDownload": can_download,
            "blockReason": reason}


def normalize_momo(o, parcels=None):
    # Official print API requires all orderSeq values belonging to one courier label,
    # INCLUDING freight rows; freight must never appear as a physical packing item.
    result = []
    groups = {}
    for i in o.get("listItem") or []:
        group = (text(i.get("deliveryNo")), text(i.get("deliveryType")),
                 text(i.get("deliveryCompany")), text(i.get("outplaceSeq")),
                 text(i.get("receiverAddress")), text(i.get("itemStatus")), text(i.get("shipStatus")))
        if parcels and not i.get("deliveryNo"):
            group += (parcels.get(text(i.get("orderSeq")), ""),)
        groups.setdefault(group, []).append(i)
    physical_groups = [g for g in groups.values() if any(i.get("goodsType") != "運費" for i in g)]
    unallocated_freight = [i for g in groups.values()
                          if not any(i.get("goodsType") != "運費" for i in g) for i in g]
    for group_items in groups.values():
        i = group_items[0]
        status = text(i.get("itemStatus"))
        cancelled = status in ("系統確認訂單已取消", "客戶取消", "已取消", "取消完成")
        shipped = status in ("出貨確認", "配送結束")
        printed = text(i.get("shipStatus")) == "供應商已列印宅配單"
        # CVS generation is distinct from physical printing. OrderQuery can
        # still say 出貨通知 after assigning a valid convenience-store label.
        acquired = text(i.get("shipStatus")) == "已產生超取出貨單"
        label_ready = printed or acquired
        stage = "cancelled" if cancelled else "shipped" if shipped else "label" if label_ready else "review"
        if not cancelled and not shipped and not label_ready and status.startswith("出貨通知"):
            stage = "pending"
        seqs = sorted(text(line["orderSeq"]) for line in group_items)
        courier = text(i.get("deliveryCompany"))
        method = "third" if text(i.get("deliveryType")) == "第三方物流" else (
            "seven" if courier.startswith("7-11") else "family" if courier.startswith("全家") else "")
        dely = {"7-11店到店":"22", "7-11倉到店":"21", "全家店到店":"29",
                "全家倉到店":"27", "全家冷凍店到店":"24", "全家冷凍倉到店":"23"}.get(courier, "")
        changed = any(text(line.get("changedAddress")) for line in group_items)
        if changed and not cancelled:
            stage = "review"
        custom = text(i.get("deliveryType")) == "宅配-廠商出貨"
        if custom:
            method = "vendor"
        supported = bool(method and (method == "third" or dely))
        can_create = supported and stage == "pending" and not changed and not text(i.get("deliveryNo"))
        can_download = supported and (label_ready or shipped) and not cancelled and not changed
        if custom:
            name, address = text(i.get("receiverName")), text(i.get("receiverAddress"))
            address_ok = bool(name and address and not re.search(r'[＊*○◯●]', name+address))
            can_create = stage == "pending" and not changed and address_ok and not text(i.get("deliveryNo"))
            can_download = False
        physical = [line for line in group_items if line.get("goodsType") != "運費"]
        if not physical:
            continue
        if any(int(line.get("quantity") or 0) <= 0 for line in physical):
            can_create = False
        result.append({**momo_payment(o, group_items, split=len(physical_groups) > 1,
                                     unallocated_freight=unallocated_freight),
            "key": "MOMO:" + text(o["orderNo"]) + ":" + ",".join(seqs),
            "platform": "MOMO", "channel": "MOMO", "sourceName": "MOMO",
            "orderNo": text(o["orderNo"]), "externalId": text(o["orderNo"]),
            "unallocatedFreight": bool(unallocated_freight), "packageId": ",".join(seqs), "date": "", "status": status, "stage": stage,
            **({"documentType":"momo-address-v1"} if custom else {}),
            "shippingMethod": method, "delyGb": dely, "orderSeqs": seqs, "platformPrinted": printed,
            "platformAcquired": acquired,
            "payment": "", "recipient": text(i.get("receiverName")),
            "phone": text(i.get("ivr")) if custom else "", "address": text(i.get("receiverAddress")),
            "note": text(i.get("customerDeliveryMessage")),
            "carrier": text(i.get("deliveryCompany")), "tracking": text(i.get("deliveryNo")),
            "items": [{"id": text(line["orderSeq"]), "sku": text(line.get("entpGoodsNo")),
                "name": text(line.get("goodsName")), "variant": " / ".join(filter(None,
                    [text(line.get("goodsInfo1")), text(line.get("goodsInfo2"))])),
                "quantity": int(line.get("quantity") or 0), "image": "", "imageSource": ""}
                for line in physical],
            "canCreate": can_create, "canDownload": can_download,
            "blockReason": "此訂單已由 MOMO 取消，不需出貨或列印。" if cancelled else "有更換地址資料，請先於 MOMO 核對地址狀態。" if changed else (
                "" if can_create or can_download else "請先在 momo 核對完整收件人和地址。" if custom and not address_ok else "此配送方式或訂單狀態暫不支援產生貨運單。")})
    return result


class Workbench:
    def __init__(self, config_path, data_dir):
        self.config = json.loads(Path(config_path).read_text(encoding="utf-8-sig"))
        self.data_dir = Path(data_dir)
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.refresh_lock = threading.Lock()
        self.rows = {}
        self.errors = {}
        self.updated = ""
        self.days = 3
        self.images = {}
        self.image_worker = None
        self.image_pending = set()
        self.delivery_bridge = DeliveryBridge(self.data_dir)
        self.db_path = self.data_dir / "shipping.sqlite3"
        with self.connect() as db:
            db.execute("""CREATE TABLE IF NOT EXISTS jobs (
                order_key TEXT PRIMARY KEY, state TEXT NOT NULL, carrier TEXT,
                tracking TEXT, document TEXT, mime TEXT, error TEXT, updated TEXT)""")
            db.execute("""CREATE TABLE IF NOT EXISTS events (
                id INTEGER PRIMARY KEY, order_key TEXT, action TEXT, created TEXT)""")
            db.execute("""CREATE TABLE IF NOT EXISTS documents (
                order_key TEXT, kind TEXT, document TEXT, mime TEXT,
                PRIMARY KEY(order_key,kind))""")
            if "binding" not in {r["name"] for r in db.execute("PRAGMA table_info(jobs)")}:
                db.execute("ALTER TABLE jobs ADD COLUMN binding TEXT")
            db.execute("""CREATE TABLE IF NOT EXISTS shopee_original_refs (
                order_key TEXT PRIMARY KEY, order_no TEXT NOT NULL, binding TEXT NOT NULL,
                tracking TEXT NOT NULL)""")
            db.execute("""CREATE TABLE IF NOT EXISTS handling (
                order_key TEXT PRIMARY KEY, action TEXT NOT NULL, binding TEXT NOT NULL,
                source TEXT NOT NULL, updated TEXT NOT NULL, print_count INTEGER NOT NULL DEFAULT 0)""")
            db.execute("""CREATE TABLE IF NOT EXISTS product_images (
                sku TEXT PRIMARY KEY, payload TEXT NOT NULL, updated TEXT NOT NULL)""")
            db.execute("CREATE TABLE IF NOT EXISTS momo_packing_groups (order_no TEXT, seq TEXT, parcel TEXT, PRIMARY KEY(order_no,seq))")
            db.execute('CREATE TABLE IF NOT EXISTS momo_two_boxes (order_no TEXT, item_seq TEXT, PRIMARY KEY(order_no,item_seq))')
            ensure_archive(db)
            db.execute('CREATE TABLE IF NOT EXISTS packing_dismissals (order_key TEXT PRIMARY KEY, updated TEXT NOT NULL)')
        self.queue_path = self.data_dir / 'packing-active-queue.json'
        self.refresh_cursors = {}
        self.refresh_pending = {}
        self.refresh_frozen = {}
        if self.queue_path.exists():
            saved = json.loads(self.queue_path.read_text(encoding='utf-8'))
            if saved.get('version') != POLICY or not isinstance(saved.get('rows'), list):
                raise ShippingError('包貨工作清單快取格式不符，請保留檔案並檢查主機。')
            self.rows = {r['key']:r for r in saved['rows']}
            self.refresh_cursors = saved.get('cursors', {})
            self.errors = {r['platform']:'主機重啟後等待重新核對訂單。' for r in self.rows.values()}

    def queue_handling(self, rows):
        keys = list({r['key'] for r in rows})
        records, dismissed = {}, set()
        with self.connect() as db:
            for offset in range(0, len(keys), 400):
                group = keys[offset:offset+400]
                records.update({h['order_key']:dict(h) for h in db.execute(
                    'SELECT * FROM handling WHERE order_key IN ('+','.join('?' for _ in group)+')', group)})
                dismissed.update(h['order_key'] for h in db.execute(
                    'SELECT order_key FROM packing_dismissals WHERE order_key IN ('+','.join('?' for _ in group)+')', group))
        valid = {r['key']:records[r['key']] for r in rows if r['key'] in records
                 and records[r['key']]['binding'] == self.handling_binding(r)}
        valid.update({key:{'dismissed':True} for key in dismissed})
        return valid

    def queue_rows(self, rows, pending_only=False):
        records = self.queue_handling(rows)
        predicate = queue_pending if pending_only else queue_visible
        return [r for r in rows if predicate(r, records.get(r['key'])) and (not pending_only or not queue_expired(r))]

    def queue_candidates(self, rows):
        candidates = []
        for row in rows:
            old = self.rows.get(row['key'])
            if old and self.handling_binding(old) == self.handling_binding(row):
                row = self.preserve_queue_deadline(row)
            candidates.append(self.refresh_frozen.get(row['key'], row))
        return self.queue_rows(candidates)

    def save_queue(self):
        # Caller holds self.lock. Never delete shipment reservations or receipts.
        visible = self.queue_rows(list(self.rows.values()))
        self.rows = {r['key']:r for r in visible}
        temp = self.queue_path.with_suffix('.tmp')
        temp.write_text(json.dumps({'version':POLICY, 'rows':visible, 'cursors':self.refresh_cursors},
                                   ensure_ascii=False), encoding='utf-8')
        temp.replace(self.queue_path)

    def pending_before_refresh(self, platform):
        return self.refresh_pending.get(platform, [])

    @staticmethod
    def handling_binding(row):
        payload = {k: row.get(k) for k in ("key", "address", "tracking", "carrier")}
        payload["items"] = [{k: i.get(k) for k in ("id", "sku", "variant", "quantity")}
                            for i in row["items"]]
        return hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()

    def record_print_submission(self, key, source_name="工作台"):
        with self.lock:
            row = self.rows.get(key, {})
            # The Shopee helper verifies the original locally before submission.
            if (row.get("platform"), row.get("channel")) != ("EasyStore", "蝦皮"):
                self.document(key)
            return self.mark_handled(key, "print_requested", source_name)

    def mark_handled(self, key, action, source_name="工作台"):
        if action not in ("acquired", "print_requested", "printed", "shipped", "processed", "reopen"):
            raise ShippingError("不支援的處理狀態。")
        with self.lock:
            row = self.rows.get(key)
            if not row:
                raise ShippingError("找不到這筆訂單，請重新讀取。")
            if action == "reopen" and row["stage"] in ("shipped", "cancelled"):
                raise ShippingError("平台已確認出貨或取消，不能移回未處理；需要補印可直接重印。")
            if action == "reopen" and row.get("channel") == "官網" and row.get("shippingMethod") == "postal":
                from shipping_es_fulfill import guard_new_parcel
                guard_new_parcel(self, key)
            if action == "acquired":
                self.document(key)
            with self.connect() as db:
                old = db.execute("SELECT * FROM handling WHERE order_key=?", (key,)).fetchone()
                count = (old["print_count"] if old else 0) + (action == "print_requested")
                # A reprint must not downgrade a confirmed shipment/printed record.
                saved_action = old["action"] if (old and action in ("acquired", "print_requested")
                    and old["binding"] == self.handling_binding(row)
                    and old["action"] in ("printed", "shipped")) else action
                saved_source = old["source"] if saved_action != action else source_name
                saved_time = old["updated"] if saved_action != action else now()
                db.execute("INSERT OR REPLACE INTO handling VALUES (?,?,?,?,?,?)",
                           (key, saved_action, self.handling_binding(row), saved_source, saved_time, count))
                if action == 'processed' and queue_expired(row):
                    db.execute('INSERT OR REPLACE INTO packing_dismissals VALUES (?,?)', (key, now()))
            self.event(key, "handling-" + action)
            self.save_queue()
        return {"ok": True}

    IMAGE_WAIT_SECONDS = 0.5

    def refresh_images(self):
        cfg = self.config.get("easystore") or {}
        if not cfg.get("access_token"):
            return
        with self.lock:
            skus = {i["sku"] for row in self.queue_rows(list(self.rows.values()), pending_only=True) for i in row["items"]
                    if i["sku"] and not i.get("image")}
            if not skus:
                return
            # Only pictures can finish late. Readers share one bounded pool,
            # never holding an order lock while talking to the image API.
            self.image_pending.update(skus)
            if not self.image_worker or not self.image_worker.is_alive():
                self.image_worker = threading.Thread(target=self._fill_images, args=(cfg,),
                                                     name="shipping-images", daemon=True)
                self.image_worker.start()
            worker = self.image_worker
        worker.join(self.IMAGE_WAIT_SECONDS)

    def _fill_images(self, cfg):
        def lookup(sku):
            try:
                payload = source.es_request("GET", cfg["store_url"].rstrip("/")+"/api/3.0/products.json",
                    cfg["access_token"], timeout=(3, 6), allow_redirects=False, params={"skus": sku, "limit": 100})
                result = match_product_image(payload, sku)
                with self.connect() as db:
                    db.execute("INSERT OR REPLACE INTO product_images VALUES (?,?,?)",
                               (sku, json.dumps(result), now()))
                with self.lock:
                    self.images[sku] = result
            except Exception:
                pass  # A picture failure must not hide or roll back an order.

        with ThreadPoolExecutor(max_workers=4) as pool:
            while True:
                with self.lock:
                    if not self.image_pending:
                        self.image_worker = None
                        return
                    batch = self.image_pending.copy()
                try:
                    missing, hits = batch.copy(), {}
                    with self.connect() as db:
                        for sku in batch:
                            cached = db.execute("SELECT * FROM product_images WHERE sku=?", (sku,)).fetchone()
                            if not cached:
                                continue
                            try:
                                picture = json.loads(cached["payload"])
                                if not isinstance(picture, dict) or picture.get("image") and not safe_image(picture["image"]):
                                    continue
                                hits[sku] = {k: picture[k] for k in ("image", "imageSource", "imageProductId") if k in picture}
                                if str(cached["updated"])[:10] == now()[:10]:
                                    missing.discard(sku)
                            except (ValueError, TypeError):
                                continue
                    with self.lock:
                        self.images.update(hits)
                    list(pool.map(lookup, sorted(missing)))
                except sqlite3.Error:
                    pass
                finally:
                    with self.lock:
                        self.image_pending.difference_update(batch)

    @contextmanager
    def connect(self):
        db = sqlite3.connect(self.db_path, timeout=30)
        db.row_factory = sqlite3.Row
        try:
            with db:
                yield db
        finally:
            db.close()

    def job(self, key):
        with self.connect() as db:
            row = db.execute("SELECT * FROM jobs WHERE order_key=?", (key,)).fetchone()
            return dict(row) if row else {}

    def save_job(self, key, **values):
        old = self.job(key)
        old.update(values)
        with self.connect() as db:
            db.execute("""INSERT OR REPLACE INTO jobs
              (order_key,state,carrier,tracking,document,mime,error,updated,binding)
              VALUES (?,?,?,?,?,?,?,?,?)""",
              (key, old.get("state", "new"), old.get("carrier", ""), old.get("tracking", ""),
               old.get("document", ""), old.get("mime", ""), old.get("error", ""), now(),
               old.get("binding", "")))

    def event(self, key, action):
        with self.connect() as db:
            db.execute("INSERT INTO events(order_key,action,created) VALUES (?,?,?)", (key, action, now()))

    def reserve_creation(self, key, carrier=""):
        # A durable reservation survives crashes, including the gap after platform success.
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            old = db.execute("SELECT state FROM jobs WHERE order_key=?", (key,)).fetchone()
            if old and old["state"] in ("sending", "uncertain", "arranged", "downloading", "ready", "download-failed", "ack-sending", "ack-uncertain"):
                raise ShippingError("已有出貨申請紀錄，請先核對平台結果；不會重複申請。")
            db.execute("""INSERT OR REPLACE INTO jobs(order_key,state,carrier,error,updated)
                          VALUES (?,'sending',?,'',?)""", (key, carrier, now()))

    def read_es(self, start, end):
        cfg = self.config["easystore"]
        rows = []
        raw_orders = {}
        # Read-only seller-screen observations fill API gaps. These never
        # override a formal API carrier or change shipment/document bindings.
        try:
            observations = json.loads((self.data_dir / "delivery-observations.json").read_text(encoding="utf-8"))
            if not isinstance(observations, dict):
                observations = {}
        except (OSError, ValueError):
            observations = {}
        for page in range(1, 51):
            payload = order_read(source, "GET", cfg["store_url"].rstrip("/") + "/api/3.0/orders.json",
                cfg["access_token"], timeout=30,
                params={"page": page, "limit": 100, "sort": "id.asc", "created_at_min": start.isoformat(),
                        "created_at_max": end.isoformat()})
            orders = source.extract_orders(payload)
            check_order_page("EasyStore", payload, orders)
            pages = int(payload.get("page_count") or 0) if isinstance(payload, dict) else 0
            if pages and not orders and (pages > 1 or page > 1):
                raise IncompleteOrders()
            for order in orders:
                row = normalize_es(order)
                raw_orders[row["key"]] = order
                rows.append(row)
            if (page >= pages if pages else len(orders) < 100):
                for old in self.pending_before_refresh('EasyStore'):
                    if old['key'] in raw_orders:
                        continue
                    payload = order_read(source, 'GET', cfg['store_url'].rstrip('/')+'/api/3.0/orders/'+old['externalId']+'.json',
                                                cfg['access_token'], timeout=30)
                    raw = payload.get('order')
                    if not isinstance(raw, dict) or text(raw.get('id')) != old['externalId']:
                        raise ShippingError('未處理訂單尚未完整核對，已保留原清單。')
                    raw_orders[old['key']] = raw
                    rows.append(normalize_es(raw))
                # Check even printed orders before the queue hides terminal rows.
                # A frozen printed copy must not outlive an authoritative cancellation.
                closed = reconcile_receipts(self, rows)
                if closed:
                    with self.lock:
                        for key in closed:
                            self.refresh_frozen.pop(key, None)
                            self.rows.pop(key, None)
                    rows = [r for r in rows if r["key"] not in closed]
                return self.enrich_es_delivery(self.queue_candidates(rows), raw_orders, observations)
        raise ShippingError("EasyStore 超過 50 頁，未完整讀取。")

    def enrich_es_delivery(self, rows, raw_orders, observations):
        missing = [r for r in self.queue_rows(rows, pending_only=True) if r["channel"] == "蝦皮"
                   and r["stage"] not in ("cancelled", "shipped")]
        # Every refresh requests live screen evidence, even if an older
        # observation exists. Identifiers only cross the loopback bridge.
        results, error = self.delivery_bridge.read([
            {k: r[k] for k in ("key", "externalId", "orderNo")} for r in missing])
        for row in missing:
            found = results.get(row["key"])
            if found:
                observations[row["key"]] = {**found, "orderNo": row["orderNo"],
                    "sourceUpdatedAt": raw_orders[row["key"]].get("updated_at"),
                    "binding": self.handling_binding(row), "source": "EasyStore 蝦皮通路後台",
                    "verifiedAt": now()}
            elif error != 'not-configured':
                read_note = {
                    'offline': '主機配送讀取助手未連線，請開啟主機 Chrome。',
                    'login': '請在主機 Chrome 重新登入 EasyStore。',
                    'timeout': '配送資料讀取逾時，請再按讀取最新訂單。',
                }.get(error, 'EasyStore 蝦皮通路尚未讀到此單物流，請核對後台。')
                if not row.get('deliveryMethod'):
                    row['deliveryMethodNote'] = read_note
                row['shippingDeadlineNote'] = read_note
        if results:
            path = self.data_dir / 'delivery-observations.json'
            temp = path.with_suffix('.tmp')
            temp.write_text(json.dumps(observations, ensure_ascii=False), encoding='utf-8')
            temp.replace(path)
        for row in rows:
            self.apply_delivery_observation(row, raw_orders[row["key"]], observations.get(row["key"]))
        return rows

    def apply_delivery_observation(self, row, raw, observation):
        if row.get("channel") != "蝦皮" or not isinstance(observation, dict):
            return
        try:
            verified = datetime.fromisoformat(observation["verifiedAt"])
            age = datetime.now(TZ) - verified
            name = observation["deliveryMethod"]
            if (not timedelta(0) <= age <= timedelta(hours=24)
                    or observation.get("orderNo") != row["orderNo"]
                    or observation.get("sourceUpdatedAt") != raw.get("updated_at")
                    or observation.get("binding") != self.handling_binding(row)
                    or observation.get("source") != "EasyStore 蝦皮通路後台"
                    or not isinstance(name, str) or not 1 <= len(name.strip()) <= 100):
                return
            if not row.get('deliveryMethod'):
                row["deliveryMethod"] = name.strip()
                row["deliveryMethodSource"] = observation["source"]
                row["deliveryMethodVerifiedAt"] = observation["verifiedAt"]
            row.update(deadline_fields(observation.get('shippingDeadlineText'),
                                       observation['verifiedAt'], observation['source']))
        except (KeyError, TypeError, ValueError):
            return

    def momo_parcel_map(self, number):
        with self.connect() as db:
            return dict(db.execute("SELECT seq,parcel FROM momo_packing_groups WHERE order_no=?", (number,)).fetchall())

    def read_momo(self, start, end):
        rows = {}
        for status in ('NotShipped', 'Printed'):
            # OrderDate precedes payment. Recheck open, unprinted orders over
            # the supported lookback so a later payment can enter the queue.
            since = end - timedelta(days=29) if status == 'NotShipped' else start
            for page in range(1, 31):
                payload = self.momo_request('OrderQuery', {
                    'queryDateType': 'OrderDate', 'fromDate': since.strftime('%Y-%m-%d'),
                    'toDate': end.strftime('%Y-%m-%d'), 'deliveryType': 'All',
                    'storeDeliveryType': 'All', 'orderStatus': status,
                    'pageIndex': page, 'maxPerPage': 100})
                orders = source.extract_orders(payload)
                check_order_page("MOMO", payload, orders)
                for order in orders:
                    rows.update((r['key'], r) for r in normalize_momo(order, self.momo_parcel_map(text(order["orderNo"]))))
                if len(orders) < 100:
                    if int(payload.get("totalOrders") or 0) > (page-1)*100 + len(orders):
                        raise IncompleteOrders()
                    break
            else:
                raise ShippingError('MOMO 超過 30 頁，未完整讀取。')
        seen = {r['orderNo'] for r in rows.values()}
        for number in dict.fromkeys(r['orderNo'] for r in self.pending_before_refresh('MOMO')):
            if number not in seen:
                rows.update((r['key'], r) for r in self.momo_order_rows(number))
        return self.enrich_momo_deadlines(self.queue_candidates(list(rows.values())), start.date())

    def enrich_momo_deadlines(self, rows, start):
        pending_keys = {r['key'] for r in self.queue_rows(rows, pending_only=True)}
        targets = {r['orderNo'] for r in rows if r['key'] in pending_keys}
        if not targets:
            return rows
        expires = time.monotonic() + 40
        def query(lo, hi):
            found = set()
            for page in range(1, 31):
                remaining = expires - time.monotonic()
                if remaining < 2:
                    raise TimeoutError('MOMO deadline read timeout')
                response = requests.post('https://api3p.momo.com.tw/VendorApi/OrderQuery',
                    headers=source.momo_headers(self.config['momo']['momo_token']),
                    timeout=(min(3, remaining/2), min(12, remaining/2)),
                    json={'queryDateType': 'LastShipDate', 'fromDate': lo.isoformat(),
                          'toDate': hi.isoformat(), 'deliveryType': 'All',
                          'storeDeliveryType': 'All', 'orderStatus': 'All',
                          'pageIndex': page, 'maxPerPage': 100})
                response.raise_for_status()
                payload = response.json()
                if payload.get('errorMessage'):
                    raise ShippingError('MOMO 最晚出貨日期查詢失敗。')
                orders = source.extract_orders(payload)
                found.update(text(o['orderNo']) for o in orders)
                if len(orders) < 100:
                    if int(payload.get('totalOrders') or 0) > (page-1)*100+len(orders):
                        raise ShippingError('MOMO 最晚出貨日期查詢不完整。')
                    return found
            raise ShippingError('MOMO 最晚出貨日期查詢超過頁數。')
        try:
            matches = lookup_momo_deadlines(targets, start, start+timedelta(days=29), query, now())
        except Exception:
            matches = {}
        for row in rows:
            if row['orderNo'] in matches:
                row.update(matches[row['orderNo']])
            elif row['orderNo'] in targets:
                row['shippingDeadlineNote'] = 'MOMO 尚未回傳可核對的最晚出貨日期；請核對官方後台。'
        missing = [r for r in rows if r['key'] in pending_keys and not r.get('shippingDeadlineAt')]
        found, error = self.delivery_bridge.read([
            {**{k:r[k] for k in ('key','externalId','orderNo')},
             'orderSeqs':[i['id'] for i in r['items']]} for r in missing], kind='momo')
        verified = now()
        for row in missing:
            evidence = found.get(row['key'])
            if not evidence:
                if error in ('offline','not-configured'):
                    row['shippingDeadlineNote'] = '主機配送讀取助手未連線，請啟用 Chrome 的配送讀取助手並保持 MOMO 登入。'
                elif error == 'login':
                    row['shippingDeadlineNote'] = '請在主機 Chrome 重新登入 MOMO 後台。'
                elif error == 'timeout':
                    row['shippingDeadlineNote'] = 'MOMO 後台期限讀取逾時，尚未確認期限。'
                elif error == 'upgrade-required':
                    row['shippingDeadlineNote'] = '主機配送讀取助手仍在執行舊版，請在 Chrome 擴充功能重新載入 1.1.0 版後更新訂單。'
                continue
            fields = deadline_fields(evidence.get('shippingDeadlineText'), verified, 'MOMO 官方後台最晚出貨時間')
            if fields.get('shippingDeadlineAt'):
                row.update(fields)
                row.pop('shippingDeadlineNote',None)
        return rows

    def read_cp(self, start, end):
        cfg = self.config["coupang"]
        path = f"/v2/providers/openapi/apis/api/v5/vendors/{cfg['vendor_id']}/ordersheets"
        start_date, end_date = source.coupang_day_query_range(start, end)
        def read_status(status):
            orders_for_status = []
            token = ""
            for _ in range(30):
                params = {"createdAtFrom": start_date, "createdAtTo": end_date,
                          "status": status, "isCod": "", "maxPerPage": 50}
                if token:
                    params["nextToken"] = token
                payload = source.coupang_request(cfg, "GET", path, params)
                orders, token = source.coupang_orders_from_payload(payload)
                check_order_page("Coupang", payload, orders)
                orders_for_status.extend(orders)
                if not token:
                    break
            else:
                raise ShippingError("酷澎超過 30 頁，未完整讀取。")
            return orders_for_status
        rows = {}
        statuses = ("ACCEPT", "INSTRUCT", "DEPARTURE")
        # Only independent read queries overlap. Preserve status precedence,
        # sequential pagination, and the subsequent return/cancellation checks.
        with ThreadPoolExecutor(max_workers=2) as pool:
            for orders in pool.map(read_status, statuses):
                for o in orders:
                    rows[text(o["shipmentBoxId"])] = o
        for old in self.pending_before_refresh('Coupang'):
            if old['packageId'] not in rows:
                payload = source.coupang_request(cfg, 'GET', path+'/'+old['packageId'])
                raw = payload.get('data')
                if not isinstance(raw, dict) or text(raw.get('shipmentBoxId')) != old['packageId']:
                    raise ShippingError('未處理包裹尚未完整核對，已保留原清單。')
                rows[old['packageId']] = raw
        candidates = self.queue_candidates([normalize_cp(o) for o in rows.values()])
        working = {r['key'] for r in self.queue_rows(candidates, pending_only=True)}
        # Include handled siblings: a split purchase is still split after one parcel is printed.
        order_ids = Counter(text(o["orderId"]) for o in rows.values())
        rows = {key:o for key,o in rows.items() if 'Coupang:'+key in working}
        if not rows:
            return []
        # Returns are a separate official API; order sheets alone can retain the
        # original payment while a refund is pending. Failure must not confirm it.
        try:
            claim_dates = [parsed_time(o.get('orderedAt')) for o in rows.values()]
            claims_start = min([start]+[d for d in claim_dates if d])
            claims, complete, _errors = source.fetch_coupang_return_rows(
                cfg, claims_start.isoformat(), end.isoformat(), 30, 50)
        except Exception:
            claims, complete = [], False
        claimed_orders = {text(c.get("訂單ID")) for c in claims}
        return [normalize_cp(o, claims_checked=complete,
                    has_payment_claim=text(o["orderId"]) in claimed_orders,
                    duplicate_order=order_ids[text(o["orderId"])] > 1)
                for o in rows.values()]

    def refresh(self, days=3):
        if not self.refresh_lock.acquire(blocking=False):
            # Multiple tabs share the same read, rather than receiving a partial snapshot.
            if not self.refresh_lock.acquire(timeout=150):
                raise ShippingError("訂單讀取時間較長，請稍後重新讀取。")
            self.refresh_lock.release()
            return self.snapshot()
        try:
            days = max(1, min(3, int(days)))
            end = datetime.now(TZ)
            start = (end-timedelta(days=days-1)).replace(hour=0, minute=0, second=0, microsecond=0)
            with self.lock:
                self.save_queue()
                pending = self.queue_rows(list(self.rows.values()), pending_only=True)
                self.refresh_pending = {platform:[r for r in pending if r['platform']==platform]
                                        for platform in ('EasyStore','MOMO','Coupang')}
                active_keys = {r['key'] for r in pending}
                self.refresh_frozen = {r['key']:r for r in self.rows.values() if r['key'] not in active_keys}
            def discovery_start(platform):
                cursor = parsed_time(self.refresh_cursors.get(platform))
                # Bootstrap once, then overlap only the last successful read.
                # Failed/offline refreshes never advance this cursor.
                if not cursor or cursor > end:
                    return start
                return cursor - timedelta(hours=2)
            started = time.monotonic()
            timings = {}
            def timed_read(fn, since, platform):
                before = time.monotonic()
                try:
                    return fn(since, end)
                finally:
                    timings[platform] = round((time.monotonic()-before)*1000)
            with ThreadPoolExecutor(max_workers=3) as pool:
                futures = {pool.submit(timed_read, fn, discovery_start(name), name): name for name, fn in
                           (("EasyStore", self.read_es), ("MOMO", self.read_momo), ("Coupang", self.read_cp))}
                for future in as_completed(futures):
                    name = futures[future]
                    try:
                        rows = future.result()
                        with self.lock:
                            pending_keys = {r['key'] for r in self.refresh_pending[name]}
                            # Retain recent printed rows locally, without re-reading
                            # their deadlines, photos or individual platform records.
                            retained = [r for r in self.rows.values() if r['platform']==name and r['key'] not in pending_keys]
                            merged = {r['key']:r for r in retained}
                            merged.update({r['key']:r for r in rows})
                            checked = {r['key']:r for r in self.queue_rows(list(merged.values()))}
                            self.rows = {k: v for k, v in self.rows.items() if v["platform"] != name}
                            self.rows.update(checked)
                            self.refresh_cursors[name] = end.isoformat()
                            self.errors.pop(name, None)
                    except Exception as e:
                        # Never emit upstream exception text: it can contain customer data/credentials.
                        with self.lock:
                            self.errors[name] = sync_error_message(name, e)
            self.refresh_images()
            with self.lock:
                self.updated = now()
                self.days = days
                self.save_queue()
                # Keep only coarse local timing, never API responses, IDs or customer data.
                stats = dict(updated=self.updated, platformMs=timings, failed=sorted(self.errors),
                             totalMs=round((time.monotonic()-started)*1000),
                             waitingForPictures=bool(self.image_pending))
            try:
                path = self.data_dir / "refresh-timing.json"
                recent = []
                if path.is_file() and path.stat().st_size < 65536:
                    try:
                        records = json.loads(path.read_text(encoding="utf-8"))
                        if isinstance(records, list):
                            recent = records[-95:]
                    except (ValueError, RecursionError):
                        pass
                tmp = path.with_suffix(".tmp")
                tmp.write_text(json.dumps(recent+[stats]), encoding="utf-8")
                tmp.replace(path)
            except OSError:
                pass
            return self.snapshot()
        finally:
            self.refresh_lock.release()

    def two_box_items(self, key):
        if not key.startswith('MOMO:'):
            return set()
        parts = key.split(':')
        if len(parts) != 3:
            return set()
        with self.connect() as db:
            held = db.execute('SELECT item_seq FROM momo_two_boxes WHERE order_no=?', (parts[1],))
            return set(parts[2].split(',')) & {r['item_seq'] for r in held}

    @staticmethod
    def can_select_boxes(row):
        items = row.get('items', [])
        return (row.get('shippingMethod') == 'third' and row.get('stage') == 'pending'
                and row.get('canCreate') and not row.get('tracking')
                and len(items) == 1 and items[0].get('quantity') == 1)

    def set_momo_boxes(self, key, boxes):
        if not isinstance(key, str) or not key.startswith('MOMO:') or type(boxes) is not int or boxes not in (1, 2):
            raise ShippingError('請選擇 momo 宅配訂單的一箱或兩箱。')
        with self.lock:
            row = next((r for r in self.snapshot()['orders'] if r['key'] == key), {})
            if not row.get('canSelectMomoBoxes'):
                raise ShippingError('訂單已異動或已處理，請更新後核對 momo 貨運單。')
            fresh = self.fresh_momo(key)
            if not self.can_select_boxes(fresh) or self.handling_binding(fresh) != self.handling_binding(row):
                raise ShippingError('商品或物流已異動，請重新讀取訂單。')
            item = (fresh['orderNo'], fresh['items'][0]['id'])
            with self.connect() as db:
                if boxes == 2:
                    db.execute('INSERT OR IGNORE INTO momo_two_boxes VALUES (?,?)', item)
                else:
                    db.execute('DELETE FROM momo_two_boxes WHERE order_no=? AND item_seq=?', item)
            return {'boxes': boxes}

    def require_single_box(self, key):
        if self.two_box_items(key):
            raise ShippingError('此商品已選分兩箱，請至 momo 店＋核對兩箱的正式貨運單。')

    def snapshot(self):
        with self.lock:
            rows = []
            for original in self.queue_rows(list(self.rows.values())):
                row = dict(original)
                job = self.job(row["key"])
                row["jobState"] = job.get("state", "")
                row["documentReady"] = self.document_matches(row, job)
                row["documentBinding"] = self.document_binding(original)
                with self.connect() as db:
                    row["documentKinds"] = [r["kind"] for r in db.execute(
                        "SELECT kind FROM documents WHERE order_key=?", (row["key"],))]
                row["jobError"] = job.get("error", "")
                row["stale"] = row["platform"] in self.errors
                if row["stale"]:
                    row["canCreate"] = row["canDownload"] = False
                with self.connect() as db:
                    handled = db.execute("SELECT * FROM handling WHERE order_key=?", (row["key"],)).fetchone()
                valid_handled = handled and handled["binding"] == self.handling_binding(row)
                action = handled["action"] if valid_handled else ""
                # Wing can arrange a label without a workbench job/handling row.
                # This proves arrangement, not document acquisition or printing.
                # Preserve explicit local reopen and changed-binding review rules.
                external_arranged = (not handled and not row["stale"] and
                    row["platform"] == "Coupang" and row.get("status") == "DEPARTURE" and
                    row["stage"] == "label" and bool(text(row.get("tracking"))))
                platform_done = (row["stage"] in ("shipped", "cancelled") or row.get("platformPrinted", False) or
                                 row.get("platformAcquired", False) or external_arranged)
                row["handled"] = action != "reopen" if action else platform_done
                row["handlingChanged"] = bool(handled and not valid_handled and not platform_done)
                row["handlingAction"] = action or ("shipped" if row["stage"] == "shipped" else
                    "cancelled" if row["stage"] == "cancelled" else "printed" if row.get("platformPrinted") else
                    "acquired" if row.get("platformAcquired") else "arranged" if external_arranged else "")
                row["handlingSource"] = handled["source"] if valid_handled else "平台"
                row["handledAt"] = handled["updated"] if valid_handled else ""
                row["printCount"] = handled["print_count"] if valid_handled else 0
                if row.get("channel") == "官網" and row.get("shippingMethod") == "postal":
                    from shipping_es_fulfill import submitted_postal
                    try:
                        saved = submitted_postal(self, row["key"])
                    except ShippingError as exc:
                        # Never substitute a generated job PDF for a missing or changed submitted original.
                        row.update(documentReady=False, canCreate=False, canDownload=False, blockReason=str(exc))
                    else:
                        if saved:
                            row.update(websiteReprintReceipt=saved[0], documentReady=True,
                                       canCreate=False, canDownload=True, blockReason="")
                # Platform shipment/cancellation is authoritative. A prior local
                # reopen or print confirmation must not downgrade that status.
                # Keep the local history/count intact for audit and reprints.
                if row["stage"] in ("shipped", "cancelled"):
                    row["handled"] = True
                    row["handlingAction"] = row["stage"]
                    row["handlingSource"] = "平台"
                    row["handledAt"] = ""
                row["items"] = [dict(i, **self.images.get(i["sku"], {})) if not i.get("image")
                                else dict(i) for i in row["items"]]
                if row['platform'] == 'MOMO':
                    row['canSelectMomoBoxes'] = bool(self.can_select_boxes(row) and not job and
                        not row['stale'] and not row['handled'] and not row['handlingChanged'])
                    row['momoTwoBoxes'] = bool(self.two_box_items(row['key']))
                    row['canSelectMomoItems'] = (row['stage']=='pending' and row['canCreate'] and len(row['items'])>1
                        and not row.get('unallocatedFreight') and not any((row.get('tracking'), job, row['handled'], row['handlingChanged'], row['stale'], row['momoTwoBoxes'])))
                    if row['momoTwoBoxes']:
                        row['canCreate'] = row['canDownload'] = row['documentReady'] = False
                if row['channel']=='蝦皮' and row['handled'] and not row['stale'] and not row['handlingChanged']:
                    row['canLookupShopeeOriginal'] = True
                    with self.connect() as db:
                        ref = db.execute('SELECT tracking FROM shopee_original_refs WHERE order_key=? AND order_no=? AND binding=?',
                                         (row['key'], row['orderNo'], self.handling_binding(original))).fetchone()
                    if ref:
                        row['savedOriginalTracking'] = ref['tracking']
                rows.append(row)
            from shipping_es_fulfill import completed_parcels, pending_receipts
            rows.extend(completed_parcels(self, self.rows))
            return {"localShopeePrintEvent":True, "pendingReceipts":pending_receipts(self),
                    "dismissedReceipts":dismissed_receipts(self), "orders": rows, "errors": self.errors, "updated": self.updated, "days": self.days, "queuePolicy":POLICY,
                    "connectors": [
                        {"name": "酷澎", "status": "已接備貨與取單", "detail": "付款完成可確認備貨後取單；新出貨待實單驗收。"},
                        {"name": "MOMO", "status": "既有貨運單已驗證", "detail": "新出貨待實單驗收；部分 PDF 需輸入供應商統編。"},
                        {"name": "蝦皮（經 EasyStore）", "status": "仍需至 EasyStore 確認", "detail": "已確認 EasyStore 可出貨及印蝦皮服務單；本工作台提供對應訂單入口，尚未一鍵接通。"},
                        {"name": "官網直購／LINE", "status": "已接訂單與包貨明細", "detail": "正式出貨及貨運單尚未接通；依原始來源分類，不與蝦皮匯入訂單混淆。"}]}

    def fresh_cp(self, key, *, timeout=None):
        if not key.startswith("Coupang:") or not key.split(":", 1)[1].isdigit():
            raise ShippingError("這個平台尚未接通貨運單服務。")
        cfg = self.config["coupang"]
        if timeout is not None:
            cfg = {**cfg, "request_timeout_seconds": timeout}
        box = key.split(":", 1)[1]
        payload = source.coupang_request(cfg, "GET",
            f"/v2/providers/openapi/apis/api/v5/vendors/{cfg['vendor_id']}/ordersheets/{box}")
        raw = payload.get("data")
        if not isinstance(raw, dict) or text(raw.get("shipmentBoxId")) != box:
            raise ShippingError("未取得此包裹的即時訂單資料，已停止操作。")
        return self.preserve_queue_deadline(normalize_cp(raw))

    def preserve_queue_deadline(self, row):
        old = self.rows.get(row['key'], {})
        if not row.get('shippingDeadlineAt') and old.get('shippingDeadlineAt'):
            for field in ('shippingDeadlineText','shippingDeadlineAt','shippingDeadlinePrecision',
                          'shippingDeadlineSource','shippingDeadlineVerifiedAt','shippingDeadlineNote'):
                if field in old:
                    row[field] = old[field]
        return row

    def revalidate_queued_document(self, key):
        # Expired exceptions are deliberately not polled in the background.
        # Check the exact order on demand before handing out a cached label.
        with self.lock:
            old = self.rows.get(key)
            if not old or not queue_expired(old):
                return
            reader = {'EasyStore':self.fresh_es, 'MOMO':self.fresh_momo, 'Coupang':self.fresh_cp}[old['platform']]
            fresh = reader(key)
            if fresh['stage'] in ('shipped','cancelled','review') or self.document_binding(fresh) != self.document_binding(old):
                raise ShippingError('平台訂單或物流資料已變更，請先核對，這次尚未送印。')

    def fresh_es(self, key):
        number = key.partition(':')[2]
        if not key.startswith('EasyStore:') or not number.isdigit():
            raise ShippingError('EasyStore 訂單識別不正確。')
        cfg = self.config['easystore']
        payload = order_read(source, 'GET', cfg['store_url'].rstrip('/')+'/api/3.0/orders/'+number+'.json',
                                    cfg['access_token'], timeout=30)
        raw = payload.get('order')
        if not isinstance(raw, dict) or text(raw.get('id')) != number:
            raise ShippingError('未取得即時訂單資料，已停止取單。')
        return self.preserve_queue_deadline(normalize_es(raw))

    def preview_for_desk(self, key, options=None):
        with self.lock:
            row = self.rows.get(key, {})
            if row.get('channel') != '蝦皮':
                return self.preview(key, options)
            if not any(r['key'] == key and r.get('canLookupShopeeOriginal') for r in self.snapshot()['orders']):
                raise ShippingError('這筆訂單尚無可核對的補印紀錄。')
            fresh = self.fresh_es(key)
            def lines(order):
                return sorted((i['id'], i['sku'], i['quantity']) for i in order['items'])
            if (fresh['key'] != key or fresh['channel'] != '蝦皮' or fresh['orderNo'] != row['orderNo']
                    or fresh['stage'] in ('partial','review','cancelled') or lines(row) != lines(fresh)):
                raise ShippingError('訂單或商品已變更，請在蝦皮核對原貨運單。')
            tracking = fresh.get('tracking', '')
            if tracking and not re.fullmatch(r'[A-Za-z0-9-]{1,40}', tracking):
                raise ShippingError('這筆訂單有多個或無法核對的物流單號，請在平台選擇原包裹。')
            if row.get('tracking') and row['tracking'] != tracking:
                raise ShippingError('原物流單號已變更，請先在平台核對。')
            return {'key':key, 'orderNo':fresh['orderNo'], 'tracking':tracking, 'action':'original'}

    def preview(self, key, options=None):
        options = dict(options or {})
        with self.lock:
            if key.startswith('EasyStore:'):
                from shipping_es_fulfill import guard_new_parcel
                guard_new_parcel(self, key)
                row = self.fresh_es(key)
                if row.get('shippingMethod') != 'postal' or not row['canCreate']:
                    raise ShippingError(row['blockReason'] or '此訂單需由原物流服務取得正式貨運單。')
                row['action'] = 'postal'
                row['fingerprint'] = self.fingerprint(row, {})
                return row
            if key.startswith("MOMO:"):
                self.require_single_box(key)
                row = self.fresh_momo(key)
                if not row["canCreate"] and not row["canDownload"]:
                    raise ShippingError(row["blockReason"])
                row["action"] = "address" if row["shippingMethod"]=="vendor" else "download" if row["canDownload"] else "create"
                row["fingerprint"] = self.fingerprint(row, options)
                return row
            row = self.fresh_cp(key)
            carrier = row.get("carrierCode")
            if carrier not in CARRIERS:
                raise ShippingError("平台尚未提供可核對的配送方式，請核對原訂單；不以手動選項替代。")
            if options.get('carrier') and options['carrier'] != carrier:
                raise ShippingError("配送方式與原訂單不一致，未建立出貨。")
            row["carrierCode"] = carrier
            if not row["canCreate"] and not row["canDownload"]:
                raise ShippingError(row["blockReason"])
            row["action"] = "download" if row["tracking"] else "create"
            if row["action"] == "create":
                if carrier in ("TWL_FM", "TWL_711") and not text(options.get("returnCenterCode")):
                    raise ShippingError("超商出貨需要酷澎退貨地址代碼。")
                if carrier in ("TWL_HCT", "TWL_KERRY"):
                    if not text(options.get("outboundShippingPlaceCode")):
                        options["outboundShippingPlaceCode"] = self.cp_single_outbound()
                    if not text(options.get("outboundShippingPlaceCode")).isdigit():
                        raise ShippingError("宅配出貨需要酷澎出貨地址代碼。")
            row["shipmentOptions"] = options
            # A second fresh read at submission must match reviewed contents and destination.
            row["fingerprint"] = self.fingerprint(row, options)
            return row

    def cp_single_outbound(self):
        """Only auto-select when the complete official list has one usable place."""
        payload = source.coupang_request(self.config["coupang"], "GET",
            "/v2/providers/marketplace_openapi/apis/api/v2/vendor/shipping-place/outbound",
            query_params={"pageNum": 1, "pageSize": 50})
        places = [p for p in payload.get("content", []) if p.get("usable") is True
                  and text(p.get("outboundShippingPlaceCode")).isdigit()]
        if payload.get("pagination", {}).get("totalPages") != 1 or len(places) != 1:
            raise ShippingError("酷澎有多個或沒有可用出貨地址，請選定出貨地址代碼。")
        return text(places[0]["outboundShippingPlaceCode"])

    def acknowledge_cp(self, row, options):
        # Reserve durably BEFORE the platform mutation. A crash/timeout never
        # silently repeats the acknowledgement or continues into shipment.
        key = row["key"]
        self.reserve_creation(key, row["carrierCode"])
        self.save_job(key, state="ack-sending")
        self.event(key, "acknowledgement-requested")
        cfg = self.config["coupang"]
        try:
            path = f"/v2/providers/openapi/apis/api/v4/vendors/{cfg['vendor_id']}/ordersheets/acknowledgement"
            headers = {"Authorization": source.coupang_auth("PATCH", path, "", cfg["access_key"], cfg["secret_key"]),
                       "Content-Type": "application/json;charset=UTF-8", "X-MARKET": "TW",
                       "X-Requested-By": cfg["vendor_id"]}
            res = requests.patch("https://api-gateway.coupang.com" + path, headers=headers,
                json={"vendorId": cfg["vendor_id"], "shipmentBoxIds": [int(row["packageId"])]},
                timeout=(10, 90), allow_redirects=False)
            receipt = res.json().get("data", {}).get("responseList", []) if res.status_code == 200 else []
            if not any(text(r.get("shipmentBoxId")) == row["packageId"] and r.get("succeed") is True for r in receipt):
                raise ShippingError("酷澎未確認備貨成功。")
            # The buyer can edit their address until acknowledgement. The
            # official contract requires a new single-order read afterwards.
            fresh = self.fresh_cp(key)
        except Exception:
            self.save_job(key, state="ack-uncertain", error="備貨結果尚未確認；重新讀取平台狀態後再處理。")
            raise ShippingError("備貨結果尚未確認，已停止取單；請讀取最新訂單後再試，不會自動重送。")
        self.save_job(key, state="acknowledged", error="")
        self.event(key, "acknowledged")
        if fresh["status"] != "INSTRUCT" or not fresh["canCreate"] or fresh["tracking"]:
            raise ShippingError("備貨後訂單狀態已變更，請讀取最新訂單後再核對。")
        fresh["carrierCode"] = fresh.get("carrierCode") or row["carrierCode"]
        comparison = {**fresh, "status": row["status"]}
        if self.fingerprint(comparison, options) != row["fingerprint"]:
            raise ShippingError("備貨後收件資料或商品已變更，已停止申請貨運單；請讀取最新訂單後核對。")
        return fresh

    @staticmethod
    def document_binding(row):
        fields = {k: row.get(k) for k in
            ("key", "recipient", "phone", "address", "items", "tracking", "carrier",
             "shippingMethod", "delyGb", "orderSeqs")}
        if row.get('selectedDelivery'):
            fields['selectedDelivery'] = row['selectedDelivery']
        return hashlib.sha256(json.dumps(fields,
            ensure_ascii=False, sort_keys=True).encode()).hexdigest()

    def document_matches(self, row, job):
        return bool(row and row.get("stage") not in ("cancelled", "review")
                    and row.get("platform") not in self.errors
                    and job.get("state") == "ready" and job.get("document")
                    and job.get("binding") == self.document_binding(row))

    @staticmethod
    def fingerprint(row, options):
        reviewed = {k: row.get(k) for k in
                    ("key", "status", "recipient", "phone", "address", "items", "carrierCode",
                     "tracking", "shippingMethod", "delyGb", "orderSeqs")}
        reviewed["options"] = {k: text(options.get(k)) for k in
                               ("carrier", "returnCenterCode", "outboundShippingPlaceCode")}
        if row.get('selectedDelivery'):
            reviewed['selectedDelivery'] = row['selectedDelivery']
        return hashlib.sha256(json.dumps(reviewed, sort_keys=True, ensure_ascii=False).encode()).hexdigest()

    def _cp_request(self, action, body, binary=False):
        cfg = self.config["coupang"]
        path = f"/v2/providers/openapi/apis/api/v1/vendors/{cfg['vendor_id']}/orders/directIntegration/{action}"
        headers = {"Authorization": source.coupang_auth("POST", path, "", cfg["access_key"], cfg["secret_key"]),
                   "Content-Type": "application/json;charset=UTF-8", "X-MARKET": "TW",
                   "X-Requested-By": cfg["vendor_id"]}
        res = requests.post("https://api-gateway.coupang.com" + path, headers=headers,
                            json=body, timeout=(10, 90), allow_redirects=False)
        if res.status_code != 200:
            raise ShippingError(f"酷澎貨運單服務回覆 HTTP {res.status_code}，未確認成功。")
        return res if binary else res.json()

    def process(self, key, options, fingerprint):
        result = self._process(key, options, fingerprint)
        # A postal address PDF is not a carrier shipment or a print receipt.
        # Its order remains pending until the packing PC acknowledges submission.
        if self.rows.get(key, {}).get('documentType') not in ('postal-address-v1','momo-address-v1'):
            self.mark_handled(key, "acquired")
        return result

    def reconcile_cp(self, reviewed, options):
        """Resolve an ambiguous arrange result using only bounded official GETs.

        Never clear the durable creation reservation, even on read failures.
        Only status/tracking may advance without a new packing review.
        """
        key = reviewed["key"]
        deadline = time.monotonic() + CP_RECONCILE_SECONDS
        self.event(key, "arrange-reconcile-started")
        for attempt in range(CP_RECONCILE_ATTEMPTS):
            remaining = deadline - time.monotonic()
            if remaining < 2:
                break
            try:
                # The transport uses separate connect/read timeouts. Reserve
                # time for both, and never inherit the normal 60-second read.
                fresh = self.fresh_cp(key, timeout=min(3, int(remaining / 2)))
            except (requests.RequestException, TimeoutError, source.CoupangAPIError) as exc:
                self.event(key, "arrange-reconcile-read-failed:" + type(exc).__name__)
            else:
                comparable = {**fresh, "status": reviewed["status"],
                              "tracking": reviewed["tracking"],
                              "carrierCode": fresh.get("carrierCode") or reviewed["carrierCode"]}
                same = (all(fresh.get(k) == reviewed.get(k) for k in
                            ("key", "externalId", "packageId", "orderNo")) and
                        self.fingerprint(comparable, options) == self.fingerprint(reviewed, options))
                if (not same or fresh.get("stage") in ("cancelled", "review") or
                        fresh.get("status") not in ("INSTRUCT", "DEPARTURE", "DELIVERING", "FINAL_DELIVERY", "NONE_TRACKING")):
                    self.event(key, "arrange-reconcile-order-changed")
                    self.save_job(key, state="uncertain", error="查詢發現訂單取消、資料或物流異動，已停止取單；不會重送出貨。")
                    raise ShippingError("查詢發現訂單取消、資料或物流異動，請重新核對；未重送出貨。")
                if time.monotonic() >= deadline:
                    break
                if fresh.get("tracking") and fresh.get("canDownload"):
                    self.save_job(key, state="arranged", tracking=fresh["tracking"],
                                  carrier=fresh["carrierCode"], error="")
                    self.event(key, "arrange-reconciled")
                    return fresh
            if attempt + 1 < CP_RECONCILE_ATTEMPTS:
                time.sleep(min(2, max(0, deadline - time.monotonic())))
        self.event(key, "arrange-reconcile-unconfirmed")
        self.save_job(key, state="uncertain", error="限時查詢仍未確認原單，已保留申請紀錄；不會重送出貨。")
        raise ShippingError("限時查詢仍未確認原單，請稍後查詢平台結果；不會重新申請出貨。")

    def _process(self, key, options, fingerprint):
        with self.lock:
            row = self.preview(key, options)
            if not fingerprint or row["fingerprint"] != fingerprint:
                raise ShippingError("訂單、地址或物流選項已變更，請重新核對後再送出。")
            job = self.job(key)
            if row.get('action') in ('postal','address'):
                from shipping_postal import build
                if self.document_matches(row, job) and (self.data_dir / job['document']).is_file():
                    self.rows[key] = row
                    return {'ready': True, 'key': key, 'reused': True}
                try:
                    content = build(row)
                except (ValueError, OSError) as exc:
                    raise ShippingError(str(exc)) from exc
                binding = self.document_binding(row)
                filename = 'postal-' + hashlib.sha256((key+binding).encode()).hexdigest() + '.pdf'
                temporary = self.data_dir / (filename+'.tmp')
                temporary.write_bytes(content); temporary.replace(self.data_dir / filename)
                self.save_job(key, state='ready', document=filename, mime='application/pdf',
                              binding=binding, tracking='', carrier=row['carrier'], error='')
                self.rows[key] = row
                self.event(key, 'postal-address-label-created')
                return {'ready': True, 'key': key, 'reused': False}
            if job.get("state") in ("sending", "uncertain") and not row["tracking"]:
                if row.get("action") != "download":
                    if row["platform"] != "Coupang":
                        raise ShippingError("前次申請結果未確認，已阻止重複申請；請先查平台結果。")
                    row = {**self.reconcile_cp(row, row["shipmentOptions"]),
                           "shipmentOptions": row["shipmentOptions"]}
            if row["platform"] == "MOMO":
                return self.process_momo(row, job)
            options = row["shipmentOptions"]
            if job.get("state") in ("ack-sending", "ack-uncertain"):
                if row["status"] == "ACCEPT":
                    raise ShippingError("前次備貨結果尚未確認，已阻止重送；請先核對酷澎平台。")
                self.save_job(key, state="acknowledged", error="")
            if row["status"] == "ACCEPT":
                row = self.acknowledge_cp(row, options)
            carrier = row["carrierCode"]
            tracking = row["tracking"]
            if not tracking:
                self.reserve_creation(key, carrier)
                self.event(key, "arrange-requested")
                body = {"shipmentBoxId": int(row["packageId"]), "deliveryCompanyCode": carrier}
                if carrier in ("TWL_FM", "TWL_711"):
                    body["returnCenterCode"] = text(options["returnCenterCode"])
                else:
                    body["outboundShippingPlaceCode"] = int(options["outboundShippingPlaceCode"])
                try:
                    # Official endpoint takes a list of shipment instructions.
                    payload = self._cp_request("arrangeShipment", [body])
                    receipt = payload.get(row["packageId"], {})
                    if receipt.get("success") is not True or not receipt.get("invoiceNumber"):
                        raise ShippingError("酷澎未回傳成功及正式運單號，請核對平台結果。")
                    tracking = text(receipt["invoiceNumber"])
                    self.save_job(key, state="arranged", tracking=tracking)
                    self.event(key, "arranged")
                except Exception as exc:
                    self.save_job(key, state="uncertain", error="申請結果未確認，請先查平台；不會自動重送。")
                    # Persist only the exception category, never upstream text
                    # containing customer data, credentials or response bodies.
                    self.event(key, "arrange-unconfirmed:" + type(exc).__name__)
                    row = self.reconcile_cp(row, options)
                    carrier, tracking = row["carrierCode"], row["tracking"]
            if (self.document_matches(row, job) and job.get("tracking") == tracking and
                    job.get("carrier") == carrier and (self.data_dir / job.get("document", "_")).is_file()):
                return {"ready": True, "key": key, "reused": True}
            self.save_job(key, state="downloading", tracking=tracking, carrier=carrier, error="")
            try:
                res = self._cp_request("downloadInvoices",
                    {"deliveryCompanyCode": carrier,
                     "invoicePrintDtoList": [{"shipmentBoxId": int(row["packageId"]),
                                              "invoiceNumber": tracking}]}, binary=True)
                mime = res.headers.get("Content-Type", "").split(";")[0].lower()
                data = res.content
                if mime == "application/pdf" and data.startswith(b"%PDF-"):
                    ext = ".pdf"
                elif mime == "text/html" and b"<" in data[:1000] and len(data) > 300:
                    ext = ".html"
                else:
                    raise ShippingError("平台沒有回傳有效的 PDF／HTML 貨運單。")
                filename = hashlib.sha256((key + tracking).encode()).hexdigest() + ext
                temp = self.data_dir / (filename + ".tmp")
                temp.write_bytes(data)
                temp.replace(self.data_dir / filename)
                row.update(tracking=tracking, stage="label", canCreate=False, canDownload=True)
                self.rows[key] = row
                self.save_job(key, state="ready", document=filename, mime=mime, error="",
                              binding=self.document_binding(row))
                self.event(key, "document-downloaded")
                return {"ready": True, "key": key, "reused": False}
            except Exception:
                self.save_job(key, state="download-failed", error="單號已保留，文件下載失敗；重試只會取回文件。")
                raise ShippingError("貨運單下載失敗，原單號已保留，重試不會重新申請出貨。")

    def provide_document(self, key, content, binding):
        """Owner supplies an official PDF for a channel without a label API."""
        with self.lock:
            row = self.rows.get(key)
            if not row or row["platform"] != "EasyStore" or row["stage"] in ("cancelled", "review"):
                raise ShippingError("此訂單不能提供貨運單。")
            if row["platform"] in self.errors or binding != self.document_binding(row):
                raise ShippingError("訂單資料已異動，請重新讀取後核對。")
            if not content.startswith(b"%PDF-") or len(content) > 8_000_000:
                raise ShippingError("請選擇 8 MB 以內的平台正式 PDF 貨運單。")
            filename = "provided-" + hashlib.sha256((key + binding).encode()).hexdigest() + ".pdf"
            temporary = self.data_dir / (filename + ".tmp")
            temporary.write_bytes(content)
            temporary.replace(self.data_dir / filename)
            self.save_job(key, state="ready", document=filename, mime="application/pdf",
                          binding=binding, tracking=row.get("tracking", ""), error="")
            self.event(key, "owner-provided-official-pdf")
            self.mark_handled(key, "acquired")
            return {"ok": True}

    def document(self, key, kind="label"):
        if key in self.rows and self.rows[key].get("channel") == "官網" and self.rows[key].get("shippingMethod") == "postal":
            from shipping_es_fulfill import submitted_postal
            saved = submitted_postal(self, key, fetch=kind in ("label", "print"))
            if saved:
                if kind not in ("label", "print"):
                    raise ShippingError("請開啟原寄件單 PDF 預覽。")
                return saved[1], "application/pdf"
        if key not in self.rows and kind in ("label", "print"):
            from shipping_es_fulfill import completed_document
            original = completed_document(self, key)
            if original:
                return original, "application/pdf"
        self.require_single_box(key)
        job = self.job(key)
        if not self.document_matches(self.rows.get(key), job):
            raise ShippingError("請先重新核對並取得正式貨運單；舊文件與目前訂單尚未確認一致。")
        if self.rows[key].get("documentType")=="momo-address-v1":
            if kind=="print":
                return (self.data_dir/job["document"]).read_bytes(),"application/pdf"
            if kind=="preview":
                raise ShippingError("請開啟寄件單 PDF 預覽。")
        if kind in ("preview", "print"):
            from shipping_preview import preview_pdf, print_pdf
            if job["mime"] != "application/pdf":
                raise ShippingError("此文件請開啟原單查看。")
            fn = preview_pdf if kind == "preview" else print_pdf
            content = fn((self.data_dir / job["document"]).read_bytes(), self.data_dir, self.rows[key])
            if not content:
                if self.rows[key].get("shippingMethod") in ("seven", "family"):
                    raise ShippingError("超商原單尚未通過解密、版型或條碼核對，未提供列印檔。")
                raise ShippingError("此 PDF 需輸入密碼或由原單檢視器開啟。")
            return content, "image/png" if kind == "preview" else "application/pdf"
        if kind != "label":
            if kind not in ("detail", "combined"):
                raise ShippingError("文件類型不正確。")
            with self.connect() as db:
                doc = db.execute("SELECT * FROM documents WHERE order_key=? AND kind=?",
                                 (key, kind)).fetchone()
                if not doc:
                    raise ShippingError("平台未提供這種文件。")
                return (self.data_dir / doc["document"]).read_bytes(), doc["mime"]
        return (self.data_dir / job["document"]).read_bytes(), job["mime"]

    def momo_request(self, endpoint, body):
        res = requests.post("https://api3p.momo.com.tw/VendorApi/" + endpoint,
                            headers=source.momo_headers(self.config["momo"]["momo_token"]),
                            json=body, timeout=(10, 60), allow_redirects=False)
        if res.status_code != 200:
            raise ShippingError(f"MOMO 回覆 HTTP {res.status_code}。")
        payload = res.json()
        if payload.get("success") is False or payload.get("errorMessage"):
            raise ShippingError("MOMO 拒絕此請求；請核對訂單是否已異動或細項不完整。")
        return payload

    def momo_order_rows(self, number, parcels=None):
        if not number.isdigit():
            raise ShippingError("MOMO 訂單識別不正確。")
        end = datetime.now(TZ)
        rows = []
        for page in range(1, 31):
            payload = self.momo_request("OrderQuery", {
                "listOrderNo": [number], "queryDateType": "OrderDate",
                "fromDate": end.strftime("%Y-%m-%d"), "toDate": end.strftime("%Y-%m-%d"),
                "deliveryType": "All", "storeDeliveryType": "All", "orderStatus": "All",
                "pageIndex":page, "maxPerPage":100})
            orders = source.extract_orders(payload)
            for raw in orders:
                if text(raw.get('orderNo')) != number:
                    raise ShippingError('MOMO 指定訂單查詢回傳不符，已保留原清單。')
                rows.extend(normalize_momo(raw, self.momo_parcel_map(number) if parcels is None else parcels))
            if len(orders) < 100:
                if not rows:
                    raise ShippingError('MOMO 未處理訂單尚未完整核對，已保留原清單。')
                return rows
        raise ShippingError('MOMO 指定訂單超過查詢頁數，已保留原清單。')

    def select_momo_items(self, key, selected):
        """Partition pending order sequences before requesting any carrier document."""
        if not isinstance(selected,list) or not selected or any(not isinstance(i,str) or not re.fullmatch(r"[0-9]{1,6}",i) for i in selected) or len(selected)!=len(set(selected)):
            raise ShippingError("請勾選本次要寄的商品明細。")
        with self.refresh_lock, self.lock:
            current = next((r for r in self.snapshot()["orders"] if r["key"] == key), None)
            if not current or not current.get("canSelectMomoItems"):
                raise ShippingError("此包裹已變更，請重新整理再勾選。")
            row = self.fresh_momo(key)
            retained = self.rows[key]
            if self.document_binding(row) != self.document_binding(retained) or not row["canCreate"] or row["stage"] != "pending":
                raise ShippingError("商品或收件資料已變更，請更新訂單。")
            ids = {i["id"] for i in row["items"]}
            wanted = set(selected)
            if not wanted <= ids:
                raise ShippingError("本次選取包含其他包裹的商品。")
            if wanted == ids:
                return {"key":key}
            # Freight rows travel with the first selected parcel, never on their own.
            first = wanted | (set(row["orderSeqs"]) - ids)
            second = ids - wanted
            number = row["orderNo"]
            first_id = ",".join(sorted(first))
            second_id = ",".join(sorted(second))
            assignments = {seq:first_id for seq in first} | {seq:second_id for seq in second}
            parcels = self.momo_parcel_map(number) | assignments
            first_key, second_key = ("MOMO:"+number+":"+group for group in (first_id,second_id))
            new = {r["key"]:r for r in self.momo_order_rows(number,parcels)}
            if not all(k in new and new[k]["stage"]=="pending" and new[k]["canCreate"] for k in (first_key,second_key)):
                raise ShippingError("平台商品分組已改變，請更新後再分批。")
            # Compare just the physical lines of each candidate against the reviewed group.
            for k, seqs in ((first_key,first),(second_key,second)):
                candidate = dict(row, key=k, orderSeqs=sorted(seqs), items=[i for i in row["items"] if i["id"] in seqs])
                if self.document_binding(candidate) != self.document_binding(new[k]):
                    raise ShippingError("分批時收件資料或商品已變更，請重新整理。")
            with self.connect() as db:
                db.executemany("INSERT OR REPLACE INTO momo_packing_groups VALUES (?,?,?)",
                               [(number,seq,parcel) for seq,parcel in assignments.items()])
            self.rows.pop(key,None)
            for k in (first_key,second_key):
                self.rows[k] = {**{field:value for field,value in retained.items() if field.startswith('shippingDeadline')}, **new[k]}
            self.save_queue()
            return {"key":first_key, "remainingKey":second_key}

    def fresh_momo(self, key):
        parts = key.split(':')
        if len(parts) != 3 or not parts[1].isdigit():
            raise ShippingError('MOMO 訂單識別不正確。')
        for row in self.momo_order_rows(parts[1]):
            if row['key'] == key:
                return self.preserve_queue_deadline(row)
        raise ShippingError("訂單細項或包裹已變更，請重新讀取訂單後再操作。")

    def process_momo(self, row, job):
        key = row["key"]
        # Cache is used only AFTER a fresh platform read verifies the package still exists.
        # With a current, non-empty tracking number and identical binding, the
        # saved official document is reusable. If MOMO omits deliveryNo, ask
        # its reprint endpoint instead of guessing that an old label is current.
        if (row.get("tracking") and self.document_matches(row, job) and
                (self.data_dir / job["document"]).is_file()):
            self.rows[key] = row
            return {"ready": True, "key": key, "reused": True}
        method = row["shippingMethod"]
        create_endpoints = {"third": "OrderShippingStatusConfirmThirdPartyDelivery",
            "seven": "OrderShippingStatusConfirmSevenStoreDelivery",
            "family": "OrderShippingStatusConfirmFamilyStoreDelivery"}
        print_endpoints = {"third": "OrderShippingThirdPartyPrintLabel",
            "seven": "OrderShippingSevenStorePrintLabel", "family": "OrderShippingFamilyStorePrintLabel"}
        if row["action"] == "create":
            self.reserve_creation(key)
            self.event(key, "arrange-requested")
            body = {"listItem": [{"newBoxYn": "1", "deliveryStatus": "Shipped", "deliveryNote": "",
                "orderList": [{"orderNo": row["orderNo"], "orderSeq": seq}
                              for seq in row["orderSeqs"]]}]}
            if row["delyGb"]:
                body["delyGb"] = row["delyGb"]
            try:
                payload = self.momo_request(create_endpoints[method], body)
                receipts = payload.get("confirmDeliveryDetailResList") or []
                if len(receipts) != 1 or receipts[0].get("success") is not True or not receipts[0].get("slipNo"):
                    raise ShippingError("MOMO 未確認此包裹已產生正式單號。")
                receipt = receipts[0]
                self.save_job(key, state="arranged", tracking=text(receipt["slipNo"]))
                self.event(key, "arranged")
            except Exception:
                self.save_job(key, state="uncertain", error="申請結果未確認，請核對 MOMO；不會自動重送。")
                raise ShippingError("MOMO 申請結果未確認，已停止自動重試。")
        else:
            part = {"orderList": [{"orderNo": row["orderNo"], "orderSeq": ",".join(row["orderSeqs"])}]}
            if row["delyGb"]:
                part["delyGb"] = row["delyGb"]
            payload = self.momo_request(print_endpoints[method], {"listItem": [part]})
            receipts = payload.get("orderPrintLabelResList") or []
            if len(receipts) != 1:
                raise ShippingError("MOMO 未回傳唯一的正式貨運單，請核對包裹。")
            receipt = receipts[0]
        try:
            encoded = receipt.get("printLabel") or receipt.get("printLable")
            if not isinstance(encoded, str):
                raise ShippingError("MOMO 貨運單資料空白。")
            # Actual official response verified as base64 PDF, not a remote arbitrary URL.
            pdf = base64.b64decode(encoded, validate=True)
            if not pdf.startswith(b"%PDF-"):
                raise ShippingError("MOMO 未回傳有效 PDF。")
            filename = hashlib.sha256((key + now()).encode()).hexdigest() + ".pdf"
            temp = self.data_dir / (filename + ".tmp")
            temp.write_bytes(pdf)
            temp.replace(self.data_dir / filename)
            auxiliary = []
            for kind, field in (("detail", "printDetail"), ("combined", "printAll")):
                encoded_extra = receipt.get(field)
                if not isinstance(encoded_extra, str) or not encoded_extra:
                    continue
                try:
                    extra_pdf = base64.b64decode(encoded_extra, validate=True)
                except (ValueError, TypeError):
                    continue
                if not extra_pdf.startswith(b"%PDF-"):
                    continue
                extra_name = filename[:-4] + "-" + kind + ".pdf"
                (self.data_dir / extra_name).write_bytes(extra_pdf)
                auxiliary.append((key, kind, extra_name, "application/pdf"))
            with self.connect() as db:
                db.execute("DELETE FROM documents WHERE order_key=?", (key,))
                db.executemany("INSERT INTO documents VALUES (?,?,?,?)", auxiliary)
            row.update(stage="label", canCreate=False, canDownload=True)
            if row["action"] == "create":
                row["tracking"] = text(receipt["slipNo"])
            self.rows[key] = row
            self.save_job(key, state="ready", document=filename, mime="application/pdf", error="",
                          tracking=row["tracking"], binding=self.document_binding(row))
            self.event(key, "document-downloaded")
            return {"ready": True, "key": key, "reused": False}
        except Exception:
            self.save_job(key, state="download-failed", error="單據尚未保存；請重新核對後取回原貨運單。")
            raise ShippingError("MOMO 文件未能保存；下次會先確認平台狀態，再取回原貨運單。")



