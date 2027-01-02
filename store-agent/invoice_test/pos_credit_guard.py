"""Read-only check of a POS allowance against its reserved F0401 and accepted history."""
from decimal import Decimal, ROUND_HALF_UP
from xml.etree import ElementTree as ET
import json
import re


def _require(ok, message="門市折讓與原票或退貨紀錄不符，請核對。"):
    if not ok:
        raise ValueError(message)


def _text(value, limit):
    _require(isinstance(value, str) and value.strip() and len(value) <= limit
             and not re.search(r"[\x00-\x1f\ufffe\uffff\ud800-\udfff]", value),
             "請核對品名、經辦人、折讓原因與買方同意紀錄。")
    return value


def _integer(n, minimum=1):
    _require(type(n) is int and minimum <= n <= 999999999, "請核對折讓金額和數量。")
    return n


def _same(a, b):
    # Python equality would treat True as 1, including in nested line items.
    def canonical(x):
        return json.dumps(x, sort_keys=True, allow_nan=False, separators=(",", ":"))
    return canonical(a) == canonical(b)


def _divide(total, weights):
    """Match worker.divide and POS returnParts, including stable ties."""
    _require(all(type(w) in (int, float) and 0 <= w <= 9007199254740991 for w in weights))
    weights = [Decimal(str(w)) for w in weights]
    base = sum(weights)
    _require(base > 0)
    shares = [total*w/base for w in weights]
    amounts = [int(p) for p in shares]
    for i in sorted(range(len(shares)), key=lambda k: shares[k]-amounts[k], reverse=True)[:total-sum(amounts)]:
        amounts[i] += 1
    return amounts


def _original(sale, job, payload):
    doc = ET.fromstring(payload)
    main = doc.find("./{*}Main")
    _require(doc.tag == "{urn:GEINV:eInvoiceMessage:F0401:4.1}Invoice"
             and main.findtext("{*}InvoiceNumber") == job["number"]
             and main.findtext("{*}InvoiceDate") == job["date"]
             and main.findtext("{*}Buyer/{*}Identifier") == job["buyer"])
    company = job["buyer"] != "0000000000"
    if company:
        _require(main.findtext("{*}Buyer/{*}Name") == job["buyerName"].strip())
    items, total = sale["items"], _integer(sale["total"])
    rows = doc.findall("./{*}Details/{*}ProductItem")
    _require(isinstance(items, list) and 0 < len(items) == len(rows) <= 999)
    gross = _divide(total, [i["lineTotal"] for i in items])
    net = int((Decimal(total)/Decimal("1.05")).quantize(Decimal(1), rounding=ROUND_HALF_UP)) if company else total
    invoiced = _divide(net, gross) if company else gross
    for tag, expected in (("TotalAmount", total), ("SalesAmount", net), ("TaxAmount", total-net)):
        _require(doc.findtext("./{*}Amount/{*}"+tag) == str(expected))
    for seq, (row, item, amount) in enumerate(zip(rows, items, invoiced), 1):
        qty = _integer(item["qty"])
        _require(row.findtext("{*}SequenceNumber") == str(seq)
                 and row.findtext("{*}Description") == _text(item["name"], 512)
                 and row.findtext("{*}Quantity") == str(qty)
                 and row.findtext("{*}Amount") == str(amount)
                 and Decimal(row.findtext("{*}UnitPrice")) ==
                     (Decimal(amount)/qty).quantize(Decimal("0.0000001")),
                 "原發票明細與銷售單不一致。")
    return [[i["qty"], amount] for i, amount in zip(items, gross)]


def _position(items, row, current):
    if "lineId" in row:
        lid = row["lineId"]
        _require(isinstance(lid, str) and re.fullmatch("[1-9][0-9]{0,2}", lid) and int(lid) <= len(items))
        index = int(lid)-1
    else:
        # Only historical rows can omit the ID. Names alone must be unique.
        _require(not current)
        matches = [k for k, item in enumerate(items)
                   if (item.get("productId") == row["productId"] if row.get("productId")
                       else row.get("name") == item["name"] and (not row.get("sku") or row["sku"] == item.get("sku")))]
        _require(len(matches) == 1, "舊退貨明細無法比對原品項，請先核對。")
        index = matches[0]
    item = items[index]
    if current or "productId" in row:
        _require(row["productId"] and row["productId"] == item["productId"])
    if current or "name" in row:
        _require(row["name"] == item["name"])
    if "sku" in row:
        _require(row["sku"] == (item.get("sku") or ""))
    return index


def _deduct(items, balances, entry, revision, job, refs, *, current):
    change = entry["change"]
    kind, refund = change["kind"], _integer(change["refund"])
    ref = _text(change["ref"], 80).strip().upper()
    _require(ref not in refs and change["number"] == job["number"] and change["date"] == job["date"]
             and kind in ("price", "return", "mixed") and type(change.get("printSlip", False)) is bool)
    refs.add(ref)
    if current or "revision" in change:
        _require(_integer(change["revision"]) == revision)
    if current:
        for key, limit in (("operator", 180), ("evidence", 80), ("reason", 80), ("at", 40)):
            _text(change[key], limit)
        _require(job["returnId"] == change["ref"] and _integer(job["refund"]) == refund
                 and _same(job["items"], change["lines"]), "申請折讓與送出明細不一致。")
    lines = change.get("lines", change.get("items", entry.get("items")))
    _require(isinstance(lines, list) and 0 < len(lines) <= len(items), "舊折讓缺少可核對的退貨明細。")
    # Before per-line credits, lineAmount was a gross weight before order discounts.
    legacy = not current and kind == "return" and all("returnedQty" not in row for row in lines)
    amounts = _divide(refund, [r["lineAmount"] for r in lines]) if legacy else [_integer(r["lineAmount"]) for r in lines]
    _require(sum(amounts) == refund)
    touched, modes = set(), set()
    for row, amount in zip(lines, amounts):
        i = _position(items, row, current)
        left, balance = balances[i]
        qty = _integer(row["qty"])
        returned = qty if legacy else _integer(row["returnedQty"], 0)
        _require(i not in touched and qty <= left and 0 < amount <= balance, "折讓超過原品項的剩餘數量或金額。")
        touched.add(i)
        if returned:
            _require(returned == qty and (legacy or amount == (2*balance*qty + left)//(2*left)))
            modes.add("return")
        else:
            _require(qty == left and not any(row.get(k) for k in
                     ("restock", "restockQty", "notRestockedQty", "qtyChange", "inventoryApplied"))
                     and row.get("disposition", "price") == "price", "只退差價不得回補庫存。")
            modes.add("price")
        balances[i] = [left-returned, balance-amount]
        _require(left > returned or balance == amount)
    _require(modes == ({"price", "return"} if kind == "mixed" else {kind}))
    return refund


def _validate(sale, job, payload):
    _require(sale.get("source") != "manual" and "shippingOrigin" not in sale and not sale.get("testInvoice")
             and sale.get("status") != "voided" and not sale.get("posVoidPending")
             and sale["invoicePending"] is True and job["environment"] == "production"
             and job["state"] == "pending" and job["action"] == "allowance"
             and _same(sale["posInvoice"], job))
    balances = _original(sale, job, payload)
    h = job["history"]
    _require(isinstance(h, list) and h and h[0]["action"] == "issue"
             and all(e["code"] == "00000" and _text(e["receipt"], 512) for e in h))
    base = 0
    # POS cancellation and reissue share the same command revision.
    while base+1 < len(h) and h[base+1]["action"] == "cancel":
        _require(h[base+1]["number"] == h[base]["number"] and h[base+2]["action"] == "reissue"
                 and h[base+2]["number"] != h[base]["number"])
        base += 2
    _require(h[base]["number"] == job["number"] and h[base]["date"] == job["date"])
    revision = 1+base//2
    refs, documents, total = set(), set(), 0
    for entry in h[base+1:]:
        _require(entry["action"] == "allowance" and entry["number"] not in documents)
        documents.add(_text(entry["number"], 40))
        total += _deduct(sale["items"], balances, entry, revision, job, refs, current=False)
        revision += 1
    _require(_integer(job["revision"]) == revision+1)
    total += _deduct(sale["items"], balances, job, revision, job, refs, current=True)
    _require(_integer(sale["returnedAmount"]) == total <= sale["total"]
             and _integer(sale["returnRevision"]) == len(refs), "銷售單已折讓總額或版本不符。")


def validate(sale, job, original_payload):
    """Validate only a pending POS allowance. Never write or reserve anything."""
    try:
        _validate(sale, job, original_payload)
    except (KeyError, TypeError, AttributeError, IndexError, ArithmeticError, ET.ParseError,
            LookupError, UnicodeError, RecursionError) as err:
        raise ValueError("門市折讓或原始開票檔缺少可核對的資料。") from err
