"""Reconcile only the merchandise on a submitted website shipping label."""
import time
from datetime import datetime, timezone
import json
import re
import requests


def item_map(row):
    result = {}
    for item in row["items"]:
        key = str(item["id"])
        qty = item.get("remaining")
        if qty is None and row["stage"] == "pending":
            qty = item["quantity"]
        if qty is None and row["stage"] == "shipped":
            qty = 0
        if key in result or type(qty) is not int or not 0 <= qty <= item["quantity"]:
            raise ValueError("無法核對可出貨數量")
        result[key] = (item["sku"], item["quantity"], qty)
    return result


def prepare_parcel(w, body):
    """Read-only platform preflight. Render postal PDF from exactly the selected lines."""
    from shipping_core import ShippingError
    row = w.fresh_es(body["key"])
    try:
        expected = {l["id"]:(l["sku"],l["total"],l["before"]) for l in body["lines"]}
        if row["channel"]!="官網" or row["orderNo"]!=body["orderNo"] or row["stage"] not in ("pending","partial"):
            raise ValueError()
        if expected != item_map(row) or len(expected)!=len(body["lines"]):
            raise ValueError()
        counts = {l["id"]:l["quantity"] for l in body["lines"]}
        if not any(counts.values()) or any(type(q)!=int or not 0<=q<=expected[i][2] for i,q in counts.items()):
            raise ValueError()
    except (TypeError,ValueError,KeyError):
        raise ShippingError("官網商品或剩餘數量已變更，請重新核對。") from None
    with w.connect() as db:
        db.execute("CREATE TABLE IF NOT EXISTS es_print_plan (receipt TEXT PRIMARY KEY, payload TEXT NOT NULL)")
        payload = json.dumps(body, sort_keys=True)
        db.execute("INSERT OR IGNORE INTO es_print_plan VALUES (?,?)", (body["receipt"], payload))
        if db.execute("SELECT payload FROM es_print_plan WHERE receipt=?", (body["receipt"],)).fetchone()[0] != payload:
            raise ShippingError("同一張送印紀錄的內容已改變。")
    pdf = None
    if row.get("shippingMethod")=="postal" and (not row.get("tracking") or row["stage"] == "partial"):
        from shipping_postal import build
        items=[dict(i,quantity=counts[i["id"]]) for i in row["items"] if counts[i["id"]]]
        pdf = build(dict(row,items=items,stage="pending",tracking=""))
    archive_pdf = pdf
    if archive_pdf is None and w.document_matches(row, w.job(body["key"])):
        try:
            content, mime = w.document(body["key"], "print")
        except ShippingError:
            content, mime = w.document(body["key"])
        if mime == "application/pdf":
            archive_pdf = content
    selected = [dict(i,quantity=counts[i["id"]],remaining=0) for i in row["items"] if counts[i["id"]]]
    packed = dict(row, items=selected, stage="shipped", recentWebsitePrint=True, handled=True,
                  handlingAction="print_requested", handlingSource="列印助手送印", printCount=1,
                  documentReady=bool(archive_pdf), canCreate=False, canDownload=bool(archive_pdf))
    if pdf is not None:
        packed.update(documentType="postal-address-v1", tracking="")
    with w.connect() as db:
        db.execute("CREATE TABLE IF NOT EXISTS es_packed_label (receipt TEXT PRIMARY KEY, order_key TEXT, created INTEGER, completed INTEGER, packed TEXT, pdf BLOB)")
        db.execute("DELETE FROM es_packed_label WHERE COALESCE(completed,created) < ?", (int(time.time())-86400,))
        db.execute("INSERT OR IGNORE INTO es_packed_label VALUES (?,?,?,NULL,?,?)",
                   (body["receipt"],body["key"],int(time.time()),json.dumps(packed),archive_pdf))
        if pdf is not None:
            return db.execute("SELECT pdf FROM es_packed_label WHERE receipt=?",(body["receipt"],)).fetchone()[0]
    return None


def completed_parcels(w, live_keys):
    """Keep the latest completed parcel visible for a day without re-opening a live order."""
    with w.connect() as db:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE name='es_packed_label'").fetchone():
            return []
        rows = db.execute("SELECT order_key, completed, packed FROM es_packed_label WHERE completed > ? ORDER BY completed DESC, rowid DESC",
                          (int(time.time())-86400,))
        result = []
        seen = set(live_keys)
        for key, completed, packed in rows:
            if key not in seen:
                row = json.loads(packed)
                row["handledAt"] = datetime.fromtimestamp(completed, timezone.utc).isoformat()
                result.append(row)
                seen.add(key)
        return result


def completed_document(w, key):
    if key in w.rows or not key.startswith("EasyStore:"):
        return None
    with w.connect() as db:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE name='es_packed_label'").fetchone():
            return None
        row = db.execute("SELECT pdf FROM es_packed_label WHERE order_key=? AND completed>? ORDER BY completed DESC, rowid DESC LIMIT 1",
                         (key,int(time.time())-86400)).fetchone()
        return row[0] if row else None


def pending_receipts(w):
    with w.connect() as db:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='es_print_sync'").fetchone():
            return []
        return [json.loads(row["payload"]) for row in db.execute("SELECT payload FROM es_print_sync WHERE phase<>'done'")]



def record_packing_submission(w, body):
    """Persist full-parcel print handling independently of platform fulfillment.

    Partial parcels retain their unprinted remainder in the packing queue.
    Retries must not reset the handling timestamp or increase the print count.
    Only a stored preflight matching the current order can change handling.
    """
    with w.lock, w.connect() as db:
        plan = db.execute("SELECT payload FROM es_print_plan WHERE receipt=?", (body["receipt"],)).fetchone()
        if not plan or json.loads(plan[0]) != body:
            return False
        row = w.rows.get(body["key"])
        if not row or row["orderNo"] != body["orderNo"] or row["channel"] != "官網":
            return False
        try:
            lines = body["lines"]
            expected = {l["id"]:(l["sku"],l["total"],l["before"]) for l in lines}
            if (len(expected) != len(lines) or expected != item_map(row) or
                not any(l["quantity"] > 0 for l in lines) or
                any(type(l["quantity"]) is not int or l["quantity"] != l["before"] for l in lines)):
                return False
        except (KeyError, TypeError, ValueError):
            return False
        old = db.execute("SELECT * FROM handling WHERE order_key=?", (body["key"],)).fetchone()
        if old and old["binding"] == w.handling_binding(row) and old["action"] in ("print_requested", "printed", "processed", "shipped"):
            return True
        w.mark_handled(body["key"], "print_requested", "列印助手送印")
        return True


def fulfill(w, body):
    from shipping_core import ShippingError
    key = body["key"]
    receipt = body.get("receipt", "")
    if not re.fullmatch(r"EasyStore:\d+", key) or not re.fullmatch(r"[a-f0-9-]{36}", receipt):
        raise ShippingError("送印紀錄識別錯誤。")
    with w.lock, w.connect() as db:
        db.execute("CREATE TABLE IF NOT EXISTS es_print_sync (receipt TEXT PRIMARY KEY, order_key TEXT, payload TEXT, phase TEXT)")
        saved = db.execute("SELECT * FROM es_print_sync WHERE receipt=?", (receipt,)).fetchone()
        if saved:
            if saved["order_key"] != key:
                raise ShippingError("送印紀錄與訂單不符。")
            body = json.loads(saved["payload"])
        else:
            if "lines" not in body:
                raise ShippingError("找不到這次送印紀錄。")
            db.execute("CREATE TABLE IF NOT EXISTS es_print_plan (receipt TEXT PRIMARY KEY, payload TEXT NOT NULL)")
            plan = db.execute("SELECT payload FROM es_print_plan WHERE receipt=?", (receipt,)).fetchone()
            if not plan or json.loads(plan[0]) != body:
                raise ShippingError("找不到相符的列印前核對紀錄。")
            row = w.rows.get(key)
            if row is None:
                row = w.fresh_es(key)
                if row["stage"] != "shipped":
                    raise ShippingError("找不到送印時的訂單，請核對官網。")
            if row["channel"] != "官網" or row["orderNo"] != body["orderNo"]:
                raise ShippingError("訂單與送印資料不符。")
            db.execute("INSERT INTO es_print_sync VALUES(?,?,?,?)",(receipt,key,json.dumps(body),"ready"))
            db.commit()
        phase = saved["phase"] if saved else "ready"
        db.commit()
        record_packing_submission(w, body)
        fresh = w.fresh_es(key)
        if fresh["orderNo"] != body["orderNo"] or fresh["channel"] != "官網" or fresh["stage"] not in ("pending","partial","shipped"):
            raise ShippingError("官網訂單狀態已變更。")
        lines = body["lines"]
        try:
            before = {l["id"]:(l["sku"],l["total"],l["before"]) for l in lines}
            qty = {l["id"]:l["quantity"] for l in lines}
            if len(before)!=len(lines) or not any(qty.values()) or any(type(q) is not int or not 0<=q<=before[i][2]<=before[i][1] for i,q in qty.items()):
                raise ValueError()
            live = item_map(fresh)
        except (KeyError,TypeError,ValueError):
            raise ShippingError("無法核對本次送印的商品或數量。") from None
        if live.keys()!=before.keys() or any(live[i][:2]!=before[i][:2] for i in live):
            raise ShippingError("商品或訂購數量與列印時不符。")
        track = str(body.get("tracking") or "").strip()
        expected = {i:before[i][2]-qty[i] for i in live}
        def confirmed(row):
            current = item_map(row)
            return (row["stage"] in ("partial","shipped") and
                    (not track or track in (row.get("tracking") or "").split("、")) and
                    current.keys() == before.keys() and
                    all(current[i][:2] == before[i][:2] and current[i][2]<=expected[i] for i in expected))
        if phase!="done" and not confirmed(fresh):
            if phase=="sent":
                raise ShippingError("前次回寫結果待官網確認，請核對官網出貨紀錄後重試。")
            other = db.execute("SELECT 1 FROM es_print_sync WHERE order_key=? AND phase='sent' AND receipt<>?",(key,receipt)).fetchone()
            if other:
                raise ShippingError("同筆訂單有一筆官網回應待確認，請先核對前次回寫。")
            if live!=before:
                raise ShippingError("剩餘數量已改變，請先核對官網出貨紀錄。")
            prior_tracking = (fresh.get("tracking") or "").split("、")
            if "、" in track or (fresh["stage"]=="pending" and any(prior_tracking) and track not in prior_tracking) or (fresh["stage"]=="partial" and track and track in prior_tracking):
                raise ShippingError("貨運單號與送印時不符，請核對本次包裹。")
            payload={"line_items":[{"id":int(i),"quantity":q} for i,q in qty.items() if q],"is_mail":0}
            if track:
                payload["tracking_number"]=track
            cfg=w.config["easystore"]
            db.execute("UPDATE es_print_sync SET phase='sent' WHERE receipt=?",(receipt,));db.commit()
            try:
                response=requests.post(cfg["store_url"].rstrip("/")+"/api/3.0/orders/"+key.split(":")[1]+"/fulfillments.json",
                    headers={"EasyStore-Access-Token":cfg["access_token"]},json=payload,timeout=(8,30),allow_redirects=False)
            except requests.RequestException:
                raise ShippingError("官網回應中斷，重試會先重讀訂單。") from None
            if response.status_code in (400,401,403,404,422,429):
                db.execute("UPDATE es_print_sync SET phase='ready' WHERE receipt=?",(receipt,));db.commit()
            if not 200 <= response.status_code < 300:
                raise ShippingError("EasyStore 回覆 HTTP "+str(response.status_code)+"，請核對授權或出貨資料。")
            fresh=w.fresh_es(key)
        if not confirmed(fresh):
            raise ShippingError("官網尚未確認本次出貨數量。")
        if fresh["stage"] == "shipped" and phase != "done" and db.execute("SELECT 1 FROM sqlite_master WHERE name='es_packed_label'").fetchone():
            db.execute("UPDATE es_packed_label SET completed=? WHERE receipt=? AND completed IS NULL",
                       (int(time.time()),receipt))
        db.execute("UPDATE es_print_sync SET phase='done' WHERE receipt=?",(receipt,));db.commit()
        w.rows[key]=fresh
        w.save_queue()
        return {"ok":True,"stage":fresh["stage"],"orderNo":fresh["orderNo"]}
