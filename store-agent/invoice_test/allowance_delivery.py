"""One Q90EC allowance slip per dispatched G0401. Reprints use the original, never a new credit."""
from xml.etree import ElementTree as ET
import hashlib
import re
import time

from google.cloud import firestore
import allowance_slip
import invoice_printer
import manual
from worker import original_buyer
from shipping_invoice import Review


def need(ok):
    if not ok:
        raise Review("折讓單與主機紀錄不同，請重新核對")


def read_credit(w, snap, number, early=False):
    """Bind to the original and all preceding successful adjustments on this workstation."""
    sale = snap.to_dict()
    job = sale["posInvoice"]
    need(job["environment"] == "production" and not sale.get("posVoidPending")
         and job["action"] == "allowance" and job["state"] == ("pending" if early else "accepted")
         and sale.get("invoicePending") is early and re.fullmatch(r"A[A-F0-9]{15}", number)
         and w.proof_config.get("thermalProfile") == "Q90EC")
    if not early and snap.reference.parent.id == "manualInvoices":
        guard = w.anchor(snap).get().to_dict() or {}
        need(guard.get("accepted") == manual.seal(sale, job)
             and guard.get("shippingOrigin") == sale.get("shippingOrigin"))
    issuance = w.sql.execute("SELECT id,payload FROM outbox WHERE kind='F0401' AND number=? AND date=? AND dispatched=1",
                             (job["number"],job["date"])).fetchall()
    need(len(issuance)==1 and issuance[0][0].rsplit("-",2)[0] == snap.id)
    original = issuance[0][1]
    buyer_name = original_buyer(original,job,w.seller["Identifier"])
    remaining = int(ET.fromstring(original).findtext("./{*}Amount/{*}TotalAmount"))
    need(remaining == sale["total"])
    history = job["history"]
    idx = max((i for i,h in enumerate(history) if h["action"] in ("issue","reissue")
               and h["number"]==job["number"] and h["date"]==job["date"]),default=-1)
    need(idx>=0 and history[idx]["code"]=="00000" and history[idx].get("receipt"))
    credits = history[idx+1:]
    if early:
        credits = credits + [dict(number=number,change=job["change"],action="allowance")]
    seen = set()
    for entry in credits:
        auto = early and entry is credits[-1]
        no = entry["number"]
        need(no not in seen and entry["action"] == "allowance"
             and (auto or entry["code"]=="00000" and entry.get("receipt")))
        seen.add(no)
        records = w.sql.execute("SELECT id,date,payload FROM outbox WHERE kind='G0401' AND number=? AND dispatched=1",
                                (no,)).fetchall()
        need(len(records)==1)
        key,date,payload = records[0]
        need(key.rsplit("-",2)[0]==snap.id and key.endswith("-allowance"))
        ident = hashlib.sha256(key.encode()).hexdigest()[:24]
        need(no == "A"+ident[:15].upper())
        data = allowance_slip.parse(payload)
        need((data["number"],data["date"],data["original"],data["issued"],data["seller"],data["buyer"],data["buyer_name"])
             == (no,date,job["number"],job["date"],w.seller["Identifier"],job["buyer"],buyer_name))
        need(auto or entry["date"]==date)
        change = entry.get("change") or {}
        need(data["gross"] == change.get("refund",data["gross"]))
        remaining -= data["gross"]
        need(remaining>=0)
        if no!=number:
            continue
        need(not early or auto)
        stored = w.db.collection("posInvoiceReservations").document(ident).get().to_dict() or {}
        need((stored.get("station"),stored.get("number"),stored.get("date"),stored.get("payload")) ==
             (w.station,number,date,payload))
        if auto:
            need(job["revision"]==int(key.rsplit("-",2)[1]) and change.get("printSlip") is True
                 and job["items"]==change["lines"] and job["refund"]==data["gross"])
            if snap.reference.parent.id == "manualInvoices":
                need(stored.get("command")==manual.command(sale))
            work=w.root/"UpCast/B2SSTORAGE/G0401"
            filename="POS_"+ident+".xml"
            need(not any((work/"ERR").rglob(filename)))
            src=work/"SRC"/filename
            need((src.is_file() and src.read_bytes()==payload) or
                 any(p.read_bytes()==payload for p in (work/"BAK").rglob(filename)) or
                 w.sent_batch(filename,"G0401",payload))
        return payload,remaining
    raise Review("找不到已確認的折讓紀錄")


def decide(prior, copy, now):
    if not prior:
        if copy:
            raise Review("尚無列印紀錄，請重新核對")
        return "print"
    if not copy:
        return "exists" if prior.get("delivery")=="submitted" else "review"
    if now - prior.get("reservedAt",now) < (120 if prior.get("delivery")=="reserved" else 20):
        raise Review("剛送過列印，請先確認副機是否已出紙")
    return "copy"


def send(w,snap,number,operator,*,early=False,copy=False):
    need(not early or not copy)
    ledger = snap.reference.collection("invoiceProofs").document(number+"-allowance")
    payload,balance = read_credit(w,snap,number,early)
    data = allowance_slip.printer_data(payload,w.proof_config,balance=balance,copy=copy)

    @firestore.transactional
    def reserve(tx):
        need(snap.reference.get(transaction=tx).update_time == snap.update_time)
        prior = ledger.get(transaction=tx).to_dict() or {}
        now=time.time()
        action=decide(prior,copy,now)
        if action in ("exists","review"):
            return action
        tx.set(ledger,dict(format="allowance",number=number,count=prior.get("count",0)+1,
               delivery="reserved",reservedAt=now,openedAt=firestore.SERVER_TIMESTAMP,openedBy=operator))
        return action

    with invoice_printer.printer() as submit:
        action=reserve(w.db.transaction())
        if action in ("exists","review"):
            return dict(confirmCopy=True,message=("本張已送印。" if action=="exists" else "前次送印結果待核對。")+
                        "請先檢查出紙，確定要補印折讓單？")
        try:
            result=submit(data)
            ledger.update({"delivery":"submitted","spoolId":result},timeout=8)
        except Exception as err:
            try:
                ledger.update({"delivery":"uncertain"},timeout=8)
            except Exception:
                pass
            raise Review("折讓單送印結果待確認，請檢查副機，勿重複送出") from err
    return dict(message="折讓單已送交副機 Q90EC，請確認出紙。")


def handle(w,b,operator,uid):
    need(uid and not uid.startswith("packing-") and b["scope"] in ("pos","manual")
         and type(b["copy"]) is bool and b["id"] not in (".","..") and re.fullmatch(r"[^/\\]{1,512}",b["id"])
         and b["id"].startswith("manual-")== (b["scope"]=="manual")
         and re.fullmatch(r"A[A-F0-9]{15}",b["allowanceNumber"]))
    col=w.status.collection("manualInvoices") if b["scope"]=="manual" else w.db.collection("opsStoreSales")
    snap=col.document(b["id"]).get()
    need(snap.exists and snap.to_dict()["posInvoice"]["number"]==b["number"])
    return send(w,snap,b["allowanceNumber"],operator,copy=b["copy"])
