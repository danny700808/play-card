"""Read-only order locators for the authenticated invoice desk, never an issuance authority."""
from contextlib import closing
from datetime import datetime
import json
from pathlib import Path
import re
import sqlite3
import unicodedata
from urllib.parse import unquote


def _open(path):
    return closing(sqlite3.connect(Path(path).resolve().as_uri() + "?mode=ro", uri=True, timeout=2))


def _tables(db):
    return {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}


def _date(value):
    try:
        return datetime.fromisoformat(value).isoformat(timespec="seconds")
    except (TypeError, ValueError):
        return ""


def identify(core, read, key, binding):
    """Resolve a stored host key via the store's GET endpoint for history only."""
    if not binding or not re.fullmatch(r"EasyStore:[0-9]{1,30}",key):
        return None
    raw = read(key)
    row = core.normalize_es(raw)
    if (row.get("platform") != "EasyStore" or row.get("key") != key or raw.get("is_deleted")
            or "EasyStore:"+str(raw.get("id")) != key or row.get("channel") not in {"蝦皮","官網"}):
        return None
    fingerprint = core.Workbench.handling_binding
    # Tracking sometimes arrives after printing. Do not waive any other field
    # or reuse this less restrictive match for creating invoices or shipments.
    if fingerprint(row) != binding and not (row.get("stage") == "shipped" and row.get("tracking")
            and fingerprint(dict(row,tracking="")) == binding):
        return None
    return row["channel"],row["orderNo"]


def search(shipping_db, query, *, invoice_db=None, rows=(), limit=25, unresolved=None, verified_refs=None):
    """Find by order or current/previous invoice number. Recheck the original before any action.

    rows, if supplied, must come from the authenticated host, not from a search request.
    An outbox number or shipment acknowledgement is NOT a fiscal acceptance receipt.
    """
    q = unicodedata.normalize("NFKC", query if isinstance(query, str) else "").upper().strip()
    q = re.sub(r"[- ]", "", q)
    if not re.fullmatch(r"[A-Z0-9]{3,30}|#[0-9]{1,30}", q):
        raise ValueError("請輸入至少 3 碼訂單號、完整官網 #單號或發票號碼")
    exact = re.fullmatch(r"YZES([0-9]{1,26})",q)
    requested_key = "EasyStore:"+exact[1] if exact else None
    limit = min(50, max(1, int(limit)))
    sources, dates, states, numbers = {}, {}, {}, {}
    def add(key, channel, ref, when):
        pattern = {"蝦皮": r"[0-9A-Z]{14}", "官網": r"#[0-9]{1,30}"}.get(channel)
        if (not pattern or not re.fullmatch(r"EasyStore:[0-9]{1,30}", key or "")
                or not isinstance(ref, str) or not re.fullmatch(pattern, ref)):
            return
        sources.setdefault(key, set()).add((channel, ref))
        dates[key] = max(_date(when), dates.get(key, ""))

    with _open(shipping_db) as db:
        tables = _tables(db)
        handled = {key: (binding, updated) for key, binding, updated in db.execute("""
            SELECT order_key,binding,updated FROM handling WHERE order_key LIKE 'EasyStore:%'
            AND action IN ('print_requested','printed','processed','shipped')""")}
        if "shopee_original_refs" in tables:
            for key, ref, binding in db.execute("SELECT order_key,order_no,binding FROM shopee_original_refs"):
                if key in handled and binding and binding == handled[key][0]:
                    add(key, "蝦皮", ref, handled[key][1])
        if "es_print_sync" in tables:
            for key, receipt, body in db.execute("SELECT order_key,receipt,payload FROM es_print_sync"):
                if key not in handled:
                    continue
                try:
                    p = json.loads(body)
                except (TypeError, ValueError):
                    continue
                if isinstance(p, dict) and p.get("key") == key and p.get("receipt") == receipt:
                    add(key, "官網", p.get("orderNo"), handled[key][1])

    # Historical observations are an order-number index only; never reuse cached delivery data.
    try:
        observed = json.loads(Path(shipping_db).with_name("delivery-observations.json").read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        observed = {}
    if isinstance(observed, dict):
        for key, (binding, updated) in handled.items():
            item = observed.get(key)
            if (isinstance(item, dict) and binding and item.get("binding") == binding
                    and item.get("source") == "EasyStore 蝦皮通路後台"):
                add(key, "蝦皮", item.get("orderNo"), updated)
    for row in rows:
        if row.get("platform") == "EasyStore" and row.get("handled") is True:
            add(row.get("key"), row.get("channel"), row.get("orderNo"), row.get("handledAt"))

    if invoice_db is not None:
        with _open(invoice_db) as db:
            tables = _tables(db)
            if "shipping_invoice" in tables:
                for key, ref, state, created in db.execute("SELECT order_key,ref,state,created FROM shipping_invoice"):
                    if state in {"submitted","waiting","already_opened","review","digital","new"} and isinstance(ref,str):
                        add(key, "官網" if ref.startswith("#") else "蝦皮", ref, created)
                        states[key] = state
            if "outbox" in tables:
                for ident, number in db.execute("SELECT id,number FROM outbox WHERE kind='F0401' AND id LIKE 'manual-ref-%'"):
                    match = re.fullmatch(r"manual-ref-(.+)-([1-9][0-9]{0,8})-(?:reissue|issue)", ident)
                    if match and re.fullmatch(r"[A-Z]{2}[0-9]{8}", number or ""):
                        ref, rev = match.groups()
                        numbers.setdefault(unquote(ref), []).append((int(rev), number))

    # Only re-use a host lookup for the same handled shipment. Never use a
    # caller-provided order number or a conflicting record to fill this gap.
    for key,(binding,when) in handled.items():
        if requested_key and key!=requested_key:
            continue
        if key in sources or not binding or not re.fullmatch(r"EasyStore:[0-9]{1,30}",key):
            continue
        pair = (verified_refs or {}).get((key,binding))
        if pair:
            add(key,*pair,when)
        elif unresolved is not None:
            unresolved.append((key,binding))
    result = []
    for key, refs in sources.items():
        if len(refs) != 1:
            continue
        channel, ref = next(iter(refs))
        invoices = sorted(numbers.get(ref, []), reverse=True)
        if requested_key:
            if key != requested_key:
                continue
        elif q not in ref and not any(q in num for _, num in invoices):
            continue
        result.append(dict(platform="EasyStore", key=key, channel=channel, orderNo=ref,
                           handled=True, handledAt=dates[key], invoiceNumber=invoices[0][1] if invoices else "",
                           invoiceState=states.get(key, "unknown")))
    result.sort(key=lambda r: (r["orderNo"] == q or r["orderNo"].lstrip("#") == q or
                               any(num == q for _, num in numbers.get(r["orderNo"], [])), r["handledAt"]), reverse=True)
    return result[:limit]
