"""Validation at the Turnkey boundary for manager-entered invoices. No inventory or payment writes."""
import hashlib
import json
import re
from urllib.parse import quote
from worker import CONSUMER, checked_text, buyer_id, business_name, delivery_fields


def fingerprint(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True,
                                    separators=(",", ":"), allow_nan=False).encode()).hexdigest()


def seal(sale, job):
    # Only the worker can write the last accepted state in posInvoiceReservations.
    data = {k: sale[k] for k in ("orderKey", "requestId", "sourceRef", "operator", "method", "items", "total")}
    data.update({k: job.get(k) for k in ("number", "date", "buyer", "buyerName", "carrier", "donation", "history")})
    # Existing records keep their original seal. Bind the source and agreed prices
    # to new adjusted invoices throughout acceptance, reprints and allowances.
    if "shippingAdjustment" in sale:
        data["shippingAdjustment"] = sale["shippingAdjustment"]
    return fingerprint(data)


def command(sale):
    job = sale["posInvoice"]
    return fingerprint([seal(sale, job), job])


def validate(doc_id, sale, anchor):
    try:
        _validate(doc_id, sale, anchor)
    except (KeyError, TypeError, IndexError, AttributeError, UnicodeError) as exc:
        raise ValueError("其他發票欄位格式不正確") from exc


def _validate(doc_id, sale, anchor):
    j = sale["posInvoice"]
    ref, key = sale["sourceRef"], sale["requestId"]
    if not re.fullmatch(r"[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}", key):
        raise ValueError("開立識別碼不符")
    expected = "manual-id-" + key
    if ref:
        expected = "manual-ref-" + quote(checked_text(ref, 48, "來源單號"), safe="~()*!.'-")
    if (doc_id != expected or sale["orderKey"] != expected or sale["source"] != "manual"
            or sale["invoicePending"] is not True or j["state"] != "pending"
            or j["action"] not in ("issue", "allowance", "cancel", "reissue") or j["environment"] != "production"):
        raise ValueError("其他發票來源或狀態不符")
    checked_text(sale["operator"], 180, "經辦人")
    buyer = buyer_id(j["buyer"])
    if buyer != CONSUMER:
        business_name(buyer, j.get("buyerName"), "")
    carrier, donation = j.get("carrier"), j.get("donation")
    method = 3 if donation else (1 if carrier.startswith("/") else 2) if carrier else 0
    if (carrier and donation or buyer != CONSUMER and method or type(sale["method"]) is not int
            or sale["method"] != method):
        raise ValueError("請核對買受人及交付方式")
    delivery_fields(j, buyer)
    lines = {}
    for idx, item in enumerate(sale["items"], 1):
        qty, price, amount = item["qty"], item["unitPrice"], item["lineTotal"]
        if (item["lineId"] != str(idx) or type(qty) is not int or type(price) is not int
                or type(amount) is not int or qty <= 0 or price <= 0 or qty * price != amount):
            raise ValueError("其他發票數量、單價或小計不符")
        lines[str(idx)] = [checked_text(item["name"], 100, "品項"), qty, amount]
    if (not 1 <= len(lines) <= 999 or type(sale["total"]) is not int
            or not 0 < sale["total"] <= 999999999 or sum(v[2] for v in lines.values()) != sale["total"]):
        raise ValueError("其他發票總計或項數不符")
    h = j["history"]
    if not isinstance(h, list) or type(j["revision"]) is not int or j["revision"] != len(h) + 1:
        raise ValueError("請核對發票回執版本")
    if j["action"] == "issue":
        if anchor or h or any(k in j for k in ("number", "date", "change", "newBuyer", "items", "refund")):
            raise ValueError("此原單已開立或已有異動，請勿重複開票")
        return
    if j["action"] in ("cancel", "reissue"):
        from shipping_correction import validate_history
        validate_history(sale,j)
        if (not anchor or anchor.get("shippingOrigin",sale.get("shippingOrigin")) != sale.get("shippingOrigin")
                or (j["action"] == "cancel" and anchor.get("accepted") != seal(sale,j))
                or (j["action"] == "reissue" and anchor.get("cancelled") != command(sale))):
            raise ValueError("出貨原單或已確認作廢紀錄不符")
        return
    # A replacement has a distinct number. Its original issue and cancellation remain in history.
    base = 2 if [r["action"] for r in h[:3]] == ["issue","cancel","reissue"] else 0
    if (not h or h[0]["action"] != "issue" or h[base]["number"] != j["number"] or h[base]["date"] != j["date"]
            or any(x["code"] != "00000" or not x["receipt"] for x in h)
            or not anchor or anchor.get("accepted") != seal(sale, j)):
        raise ValueError("原發票或歷次折讓與傳輸主機的回執不符")
    seen = set()
    for revision, entry in enumerate(h[base+1:] + [j], base+1):
        c = entry["change"]
        ref = checked_text(c["ref"], 80, "退貨單號").upper()
        if (entry["action"] != "allowance" or c["kind"] not in ("return", "price", "mixed") or ref in seen
                or c["revision"] != revision or c["number"] != j["number"] or c["date"] != j["date"]):
            raise ValueError("重複折讓或原單版本不符")
        seen.add(ref)
        if "printSlip" in c and type(c["printSlip"]) is not bool:
            raise ValueError("請核對折讓單列印選項")
        for field, limit in [("operator", 180), ("evidence", 80), ("reason", 80), ("at", 40)]:
            checked_text(c[field], limit, "退貨與合意紀錄")
        subtotal, touched, modes = 0, set(), set()
        for item in c["lines"]:
            lid = item["lineId"]
            name, left, balance = lines[lid]
            qty, amount, returned = item["qty"], item["lineAmount"], item["returnedQty"]
            if (lid in touched or item["name"] != name or type(qty) is not int or type(amount) is not int
                    or type(returned) is not int or not 0 < qty <= left or not 0 < amount <= balance):
                raise ValueError("超過原品項可退數量或金額")
            if returned:
                modes.add("return")
                if returned != qty or amount != (2 * balance * qty + left) // (2 * left):
                    raise ValueError("實退數量或退貨金額不符")
            else:
                modes.add("price")
                if qty != left:
                    raise ValueError("退差價不可扣減商品數量")
            touched.add(lid)
            lines[lid] = [name, left - returned, balance - amount]
            subtotal += amount
        if modes != ({"return", "price"} if c["kind"] == "mixed" else {c["kind"]}):
            raise ValueError("請核對折讓方式和退貨數量")
        if not subtotal or subtotal != c["refund"]:
            raise ValueError("折讓明細合計不符")
    if j["refund"] != subtotal or j["returnId"] != c["ref"] or j["items"] != c["lines"]:
        raise ValueError("折讓申請與明細不符")
