"""Paper B2C to B2B correction. A successful cancel receipt is required for reissue."""
from datetime import datetime, timedelta, timezone
import re

from worker import CONSUMER, checked_text, buyer_id, business_name


TZ = timezone(timedelta(hours=8))


def check_period(date, now):
    day = datetime.strptime(date, "%Y%m%d").date()
    today = now.astimezone(TZ).date()
    if (day > today or day.year != today.year or (day.month-1)//2 != (today.month-1)//2):
        raise ValueError("原發票跨期或日期異常，請交由會計核對")


def _validate_change(sale, job):
    ref = sale["sourceRef"]
    c = job["change"]
    if (not re.fullmatch(r"(?:[0-9A-Z]{14}|#[0-9]{1,30})", ref)
            or ("shippingOrigin" in sale and not re.fullmatch(r"EasyStore:[0-9]{1,30}",sale["shippingOrigin"]))
            or c["sourceRef"] != ref or c["kind"] != "buyer"
            or c["number"] != job["number"] or c["date"] != job["date"]
            or type(c["revision"]) is not int or c["revision"] != 1
            or type(c["originalTotal"]) is not int or c["originalTotal"] != sale["total"]
            or not re.fullmatch(r"[A-Z]{2}[0-9]{8}",job["number"])
            or not re.fullmatch(r"[0-9]{8}",job["date"])):
        raise ValueError("更正申請與出貨原訂單、版本或金額不符")
    if (sale["method"] != 0 or job["buyer"] != CONSUMER or job.get("carrier") or job.get("donation")
            or any(k in job for k in ("items","refund","allowanceNumber","returnId"))
            or sale.get("returnedAmount") or sale.get("reported") or job.get("reported")):
        raise ValueError("限未申報、未退貨的原紙本二聯發票")
    paper = (c["paperRecovered"], c["neverDelivered"], c["queueClear"])
    if (not all(type(v) is bool for v in paper) or paper[0] == paper[1] or (paper[1] and not paper[2])
            or c["consent"] is not True or c["unreported"] is not True):
        raise ValueError("請確認紙本已收回，或未交付且已無待印，並核對買方同意與未申報狀態")
    new_id = buyer_id(job["newBuyer"])
    if (new_id == CONSUMER or new_id != c["newBuyer"] or c["newBuyerName"] != job["newBuyerName"]
            or business_name(new_id, job["newBuyerName"], "") != job["newBuyerName"]):
        raise ValueError("請核對新統編與完整公司抬頭")
    if checked_text(c["reason"], 20, "作廢原因") != job["reason"]:
        raise ValueError("作廢原因不一致")
    checked_text(c["operator"],180,"更正經辦人")
    checked_text(c["evidence"],80,"買方同意證明")
    stamp = datetime.fromisoformat(checked_text(c["at"],40,"確認時間").replace("Z","+00:00"))
    if stamp.tzinfo is None:
        raise ValueError("請核對更正確認時間")
    check_period(job["date"], stamp)


def validate_history(sale, job):
    h = job["history"]
    expected = ["issue"] if job["action"] == "cancel" else ["issue", "cancel"]
    if ([r["action"] for r in h] != expected
            or any(r["code"] != "00000" or not r["receipt"] or r["number"] != job["number"] for r in h)
            or h[0]["date"] != job["date"] or (len(h) == 2 and h[1]["change"] != job["change"])):
        raise ValueError("原始開票或作廢回執不符，不能更正")
    _validate_change(sale,job)


def correction_request(sale, *, buyer, title, reason, evidence, operator, paper_recovered, consent,
                       unreported, never_delivered=False, queue_clear=False, now=None):
    """Build an update from the current sale. The worker separately verifies its protected anchor."""
    import manual
    inv = sale["posInvoice"]
    if (sale.get("invoicePending") is not False or inv["action"] != "issue" or inv["state"] != "accepted"
            or type(inv["revision"]) is not int or inv["revision"] != 1 or len(inv["history"]) != 1
            or any(k in inv for k in ("change","newBuyer","newBuyerName"))):
        raise ValueError("原發票尚未確認、已更正或已有折讓")
    at = (now or datetime.now(TZ)).astimezone(TZ)
    check_period(inv["date"], at)
    change = dict(kind="buyer",sourceRef=sale["sourceRef"],number=inv["number"],date=inv["date"],
                  revision=1,originalTotal=sale["total"],newBuyer=buyer,newBuyerName=title,
                  reason=checked_text(reason,20,"作廢原因"),evidence=checked_text(evidence,80,"買方同意證明"),
                  operator=checked_text(operator,180,"經辦人"),at=at.isoformat(timespec="seconds"),
                  consent=consent,unreported=unreported,paperRecovered=paper_recovered,
                  neverDelivered=never_delivered,queueClear=queue_clear)
    job = dict(inv,action="cancel",state="pending",revision=2,newBuyer=buyer,newBuyerName=title,
               reason=change["reason"],change=change)
    update = dict(posInvoice=job,invoicePending=True)
    manual.validate(sale["orderKey"],dict(sale,**update),{"accepted":manual.seal(sale,inv)})
    return update
