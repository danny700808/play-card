"""Turnkey MIG 4.1 test outbox. Refuses non-emulator databases and non-test Turnkey."""
import argparse
import hashlib
import json
import os
import re
import secrets
import sqlite3
import time
from urllib.request import Request, urlopen
from datetime import datetime, timezone, timedelta
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path
from xml.etree import ElementTree as ET

from track_guard import TrackError, check_issue, check_range, load_ranges
from google.cloud import firestore
from google.cloud.firestore_v1.base_query import FieldFilter

PROJECT = "demo-youzi-pos-invoice"
EMULATOR = "127.0.0.1:18792"
ROOT = Path("E:/EINVTurnkey-Test")
CONSUMER = "0000000000"
TYPES = {"issue": "F0401", "reissue": "F0401", "cancel": "F0501", "allowance": "G0401"}

def fields(parent, pairs):
    for name, value in pairs:
        ET.SubElement(parent, name).text = str(value)

def rounded(n):
    return int(Decimal(n).quantize(Decimal(1), rounding=ROUND_HALF_UP))

def divide(total, weights):
    """Integer NT dollars by largest remainder, with stable tie breaking."""
    weights = [Decimal(str(w)) for w in weights]
    if total <= 0 or not weights or min(weights) < 0 or not sum(weights):
        raise ValueError("發票金額或品項金額無效")
    parts = [Decimal(total) * w / sum(weights) for w in weights]
    amounts = [int(p) for p in parts]
    for i in sorted(range(len(parts)), key=lambda i: parts[i]-amounts[i], reverse=True)[:total-sum(amounts)]:
        amounts[i] += 1
    return amounts

def unit(amount, qty):
    return format((Decimal(amount)/Decimal(qty)).quantize(Decimal("0.0000001")).normalize(), "f")

SELLER_LENGTHS = {"Name": 60, "Address": 100, "PersonInCharge": 30,
                  "TelephoneNumber": 26, "FacsimileNumber": 26}
PLACEHOLDERS = {"消費者", "測試消費者", "測試買方", "測試買受人"}


def checked_text(value, limit, label):
    if not isinstance(value, str):
        raise ValueError(f"{label}須為文字")
    value = value.strip()
    if not value or len(value) > limit or re.search(r"[\x00-\x1f\ufffe\uffff\ud800-\udfff]", value):
        raise ValueError(f"{label}空白、過長或含無效字元")
    return value


def seller_profile(seller, *, live=False):
    """MIG 4.1 party fields. Omit an unavailable fax; keep phone numbers as text."""
    if not isinstance(seller, dict):
        raise ValueError("缺少賣方資料")
    ban = checked_text(seller.get("Identifier"), 8, "賣方統編")
    if not re.fullmatch("[0-9]{8}", ban) or ban == "00000000":
        raise ValueError("賣方統編錯誤")
    result = {"Identifier": ban}
    for key, limit in SELLER_LENGTHS.items():
        raw = seller.get(key)
        if key == "FacsimileNumber" and (raw is None or isinstance(raw, str) and not raw.strip()):
            continue
        value = checked_text(raw, limit, "賣方 " + key)
        if key in ("TelephoneNumber", "FacsimileNumber"):
            if not re.fullmatch(r"[+()0-9# .\-轉分機]+", value) or len(re.findall("[0-9]", value)) < 6:
                raise ValueError("請核對賣方電話或傳真")
        result[key] = value
    if live and (result["PersonInCharge"] == "測試負責人" or result["TelephoneNumber"] == "0200000000"
                 or result["Address"] == "臺中市豐原區驗證路1號"):
        raise ValueError("不可使用驗證站的模擬賣方資料開立正式發票")
    return result


def buyer_id(value):
    if value == CONSUMER:
        return value
    if not isinstance(value, str) or not re.fullmatch("[0-9]{8}", value) or value == "00000000":
        raise ValueError("請核對買方統一編號")
    return value


def business_name(ban, name, carrier):
    if carrier and (name is None or isinstance(name, str) and not name.strip()):
        return ban
    name = checked_text(name, 60, "買方稅籍名稱")
    if name in PLACEHOLDERS or (re.fullmatch("[0-9]{8}", name) and (not carrier or name != ban)):
        raise ValueError("請核對買方稅籍名稱與統編")
    return name


def consumer_code(random_number):
    # Draw uniformly from 0001..9999 excluding this invoice's anti-forgery number.
    skip = int(random_number)
    value = 1 + secrets.randbelow(9998 if skip else 9999)
    if skip and value >= skip:
        value += 1
    return f"{value:04}"


def party(parent, tag, profile):
    fields(ET.SubElement(parent, tag), profile.items())


def original_buyer(payload, job, seller_id):
    main = ET.fromstring(payload).find("./{*}Main")
    if (main is None or main.findtext("{*}InvoiceNumber") != job.get("number")
            or main.findtext("{*}InvoiceDate") != job.get("date")
            or main.findtext("{*}Seller/{*}Identifier") != seller_id
            or main.findtext("{*}Buyer/{*}Identifier") != job.get("buyer")):
        raise ValueError("折讓買賣方或原發票不符")
    return checked_text(main.findtext("{*}Buyer/{*}Name"), 60, "原發票買方名稱")


def delivery_fields(job, buyer):
    carrier = job.get("carrier", "")
    donation = job.get("donation", "")
    if not isinstance(carrier, str) or not isinstance(donation, str):
        raise ValueError("載具或捐贈碼須為文字")
    if carrier:
        if re.fullmatch(r"/[0-9A-Z.+-]{7}", carrier):
            kind = "3J0002"
        elif re.fullmatch(r"[A-Z]{2}[0-9]{14}", carrier):
            kind = "CQ0001"
        else:
            raise ValueError("載具條碼格式錯誤")
    if donation and (buyer != CONSUMER or not re.fullmatch(r"[0-9]{3,8}", donation)):
        raise ValueError("請核對買方身分與捐贈碼")
    values = [("DonateMark", "1" if donation else "0")]
    if carrier:
        values.extend([("CarrierType", kind), ("CarrierId1", carrier), ("CarrierId2", carrier)])
    values.append(("PrintMark", "N" if carrier or donation else "Y"))
    if donation:
        values.append(("NPOBAN", donation))
    return values

def xml_for(sale, job, number, now, seller, *, allowance_buyer=None):
    action = job["action"]
    kind = TYPES[action]
    date, clock = now.strftime("%Y%m%d"), now.strftime("%H:%M:%S")
    root = ET.Element({"F0401":"Invoice","F0501":"CancelInvoice","G0401":"Allowance"}[kind],
                      xmlns=f"urn:GEINV:eInvoiceMessage:{kind}:4.1")
    buyer = buyer_id(job.get("buyer", CONSUMER))
    seller = seller_profile(seller, live=job.get("environment") == "production")
    if kind=="F0501":
        # For a correction, check the replacement before cancelling the original.
        # BuyerId on the cancellation itself must always refer to the original.
        if "newBuyer" in job or "newBuyerName" in job:
            replacement = buyer_id(job.get("newBuyer"))
            delivery_fields(job, replacement)
            if replacement != CONSUMER:
                business_name(replacement, job.get("newBuyerName"), job.get("carrier"))
        fields(root,[("CancelInvoiceNumber",job["number"]),("InvoiceDate",job["date"]),("BuyerId",buyer),
                     ("SellerId",seller["Identifier"]),("CancelDate",date),("CancelTime",clock),("CancelReason",job["reason"])])
    elif kind=="F0401":
        corrected = action == "reissue" and "newBuyer" in job
        if corrected:
            buyer = buyer_id(job["newBuyer"])
        random_number = f"{secrets.randbelow(10000):04}"
        if buyer == CONSUMER:
            # The sale stores no personal query code. Each new immutable XML owns one.
            buyer_name = consumer_code(random_number)
        else:
            name = job.get("newBuyerName" if corrected else "buyerName")
            buyer_name = business_name(buyer, name, job.get("carrier"))
        main = ET.SubElement(root,"Main")
        fields(main,[("InvoiceNumber",number),("InvoiceDate",date),("InvoiceTime",clock)])
        party(main, "Seller", seller)
        party(main, "Buyer", {"Identifier": buyer, "Name": buyer_name})
        fields(main,[("InvoiceType","07"),*delivery_fields(job,buyer),("RandomNumber",random_number)])
        details = ET.SubElement(root,"Details")
        total = int(sale["total"])
        amounts = divide(total,[i["lineTotal"] for i in sale["items"]])
        net = total if buyer==CONSUMER else rounded(Decimal(total)/Decimal("1.05"))
        detail_amounts = amounts if buyer==CONSUMER else divide(net,amounts)
        for seq,(item,amount) in enumerate(zip(sale["items"],detail_amounts),1):
            row=ET.SubElement(details,"ProductItem")
            fields(row,[("Description",item["name"]),("Quantity",item["qty"]),("UnitPrice",unit(amount,item["qty"])),
                        ("TaxType","1"),("Amount",amount),("SequenceNumber",seq)])
        fields(ET.SubElement(root,"Amount"),[("SalesAmount",net),("FreeTaxSalesAmount",0),("ZeroTaxSalesAmount",0),
               ("TaxType","1"),("TaxRate","0.05"),("TaxAmount",total-net),("TotalAmount",total)])
    else:
        main=ET.SubElement(root,"Main")
        fields(main,[("AllowanceNumber",number),("AllowanceDate",date)])
        party(main, "Seller", seller)
        party(main, "Buyer", {"Identifier": buyer, "Name": checked_text(allowance_buyer, 60, "原發票買方名稱")})
        fields(main,[("AllowanceType","2")])
        details=ET.SubElement(root,"Details")
        amount=int(job["refund"])
        net=rounded(Decimal(amount)/Decimal("1.05"))
        items=job["items"]
        grossparts=divide(amount,[i["lineAmount"] for i in items])
        # Allocate tax across the same lines, preserving the exact gross refund.
        taxes=divide(amount-net,grossparts) if amount>net else [0]*len(items)
        for seq,(i,gross,tax) in enumerate(zip(items,grossparts,taxes),1):
            row=ET.SubElement(details,"ProductItem")
            fields(row,[("OriginalInvoiceDate",job["date"]),("OriginalInvoiceNumber",job["number"]),
                        ("OriginalDescription",i["name"]),("Quantity",i["qty"]),("UnitPrice",unit(gross-tax,i["qty"])),
                        ("Amount",gross-tax),("Tax",tax),("AllowanceSequenceNumber",seq),("TaxType","1")])
        fields(ET.SubElement(root,"Amount"),[("TaxAmount",amount-net),("TotalAmount",net)])
    return ET.tostring(root,encoding="utf-8",xml_declaration=True)

def assert_test():
    if ET.parse(ROOT/"einvUserConfig.xml").findtext(".//execute-environment")!="T":
        raise RuntimeError("Turnkey 執行環境必須是 T（測試）")
    if os.environ.get("FIRESTORE_EMULATOR_HOST")!=EMULATOR:
        raise RuntimeError("必須使用指定的本機測試資料庫")

class Worker:
    invoice_field = "testInvoice"
    pending_field = "invoiceTestPending"
    root = ROOT
    assert_environment = staticmethod(assert_test)

    def __init__(self, data, prefix, first, last, period):
        assert_test()
        self.checkpoint_due = True
        self.proof_config={"qrKeyHex":"00000000000000000000000000000000","businessFormat":"25","a4Eligible":True}
        settings = data / "print-settings.json"
        if settings.is_file():
            self.proof_config.update(json.loads(settings.read_text(encoding="utf-8-sig")))
        self.data=data
        self.seller=seller_profile(json.loads((data/"seller.json").read_text(encoding="utf-8-sig")))
        data.mkdir(parents=True,exist_ok=True)
        self.sql=sqlite3.connect(data/"invoice-outbox.sqlite3")
        self.sql.execute("CREATE TABLE IF NOT EXISTS outbox (id TEXT PRIMARY KEY, kind TEXT, number TEXT, date TEXT, payload BLOB, dispatched INTEGER DEFAULT 0)")
        self.sql.execute("CREATE UNIQUE INDEX IF NOT EXISTS issued_numbers ON outbox(number) WHERE kind='F0401'")
        self.db=firestore.Client(project=PROJECT)
        self.prefix,self.first,self.last,self.period=prefix,first,last,period

        self.status=self.db.collection("opsSettings").document("posInvoiceTransport")
        try:
            self.ranges=load_ranges(data / "invoice-ranges.csv", self.seller["Identifier"], self.period, "驗證")
        except TrackError as exc:
            self.report_track_error(exc)
            raise

    def next_number(self):
        self.sql.execute("CREATE TABLE IF NOT EXISTS blank_numbers(number TEXT PRIMARY KEY)")
        used={r[0] for r in self.sql.execute("SELECT number FROM outbox WHERE kind='F0401' UNION SELECT number FROM blank_numbers")}
        for p in (self.root/"UpCast/B2SSTORAGE/F0401").rglob("*.xml"):
            used.add(ET.parse(p).findtext(".//{*}InvoiceNumber"))
        for n in range(self.first,self.last+1):
            number=f"{self.prefix}{n:08}"
            if number not in used:return number
        raise TrackError("exhausted", "這期測試字軌已用完")

    def allowance_name(self, job):
        if job["action"] != "allowance":
            return None
        row = self.sql.execute("SELECT payload FROM outbox WHERE kind='F0401' AND number=? AND date=?",
                               (job["number"], job["date"])).fetchone()
        if not row:
            raise ValueError("找不到原發票，請由原傳輸主機核對折讓")
        return original_buyer(row[0], job, self.seller["Identifier"])

    def reserve(self,snap,sale,job,ident,now):
        kind=TYPES[job["action"]]
        number=self.next_number() if kind=="F0401" else ("A"+ident[:15].upper() if kind=="G0401" else job["number"])
        date=now.strftime("%Y%m%d")
        payload=xml_for(sale,job,number,now,self.seller, allowance_buyer=self.allowance_name(job))
        return number,date,payload

    def sent_batch(self, filename, kind, payload):
        # Turnkey names a batch after its first input, even when it contains several invoices.
        sent_root=self.root/"SendFile/B2SSTORAGE/BAK"
        batch_root=self.root/"Pack/B2SSTORAGE/BAK"
        expected=ET.fromstring(payload)
        ns="{urn:GEINV:eInvoiceMessage:"+kind+":4.1}"
        field={"F0401":"Main/InvoiceNumber","F0501":"CancelInvoiceNumber","G0401":"Main/AllowanceNumber"}[kind]
        path="./"+"/".join(ns+x for x in field.split("/"))
        identifier=expected.findtext(path)
        def content(element):
            return [(node.tag,node.text) for node in element.iter() if len(node)==0]
        original=content(expected)
        for packed in sorted(batch_root.rglob("*_"+self.seller["Identifier"]+"_*_"+ "v41-"+kind+"-*"),reverse=True):
            count=packed.name.rsplit("_",1)[-1]
            if not count.isdigit() or int(count)<1:continue
            # Even a single-item batch must contain the specific reserved XML.
            if int(count)==1 and not packed.name.startswith(filename+"_"):continue
            sent=sent_root/packed.relative_to(batch_root)
            if not sent.is_file():continue
            raw=packed.read_bytes().removeprefix(b"\xef\xbb\xbf").strip()
            if raw.startswith(b"<?xml"):
                raw=raw.partition(b"?>")[2]
            try:
                parts=ET.fromstring(b"<batch>"+raw+b"</batch>")
            except ET.ParseError:
                # A damaged archive cannot confirm this sale.
                continue
            if len(parts)==int(count) and any(part.findtext(path)==identifier and content(part)==original for part in parts):
                return sent
        return None

    def process(self,snap):
        sale=snap.to_dict()
        job=sale[self.invoice_field]
        action=job["action"]
        kind=TYPES[action]
        key=f"{snap.id}-{job['revision']}-{action}"
        ident=hashlib.sha256(key.encode()).hexdigest()[:24]
        filename=f"POS_{ident}.xml"
        now=datetime.now(timezone(timedelta(hours=8)))
        with self.sql:
            self.sql.execute("BEGIN IMMEDIATE")
            row=self.sql.execute("SELECT number,date,payload,dispatched FROM outbox WHERE id=?",(key,)).fetchone()
            if not row:
                if action in ("cancel","reissue"):
                    original=datetime.strptime(job["date"],"%Y%m%d")
                    if original.date()>now.date() or (original.year,(original.month-1)//2)!=(now.year,(now.month-1)//2):
                        self.finish(snap,job,"review","原發票已跨期或日期異常，請交由會計核對")
                        return
                if kind=="F0401":
                    check_range(self, now)
                number,date,payload=self.reserve(snap,sale,job,ident,now)
                if kind=="F0401":
                    check_issue(self,key,number,date,payload,now)
                self.sql.execute("INSERT INTO outbox(id,kind,number,date,payload) VALUES(?,?,?,?,?)",(key,kind,number,date,payload))
                row=(number,date,payload,0)
        number,date,payload,dispatched=row
        work=self.root/"UpCast/B2SSTORAGE"/kind
        if any((work/"ERR").rglob(filename)):
            self.finish(snap,job,"failed","Turnkey 本機檢核失敗："+filename)
            return
        if not dispatched:
            if kind=="F0401":
                check_issue(self,key,number,date,payload,now)
            self.assert_environment()
            src=work/"SRC"/filename
            if not src.exists() and not any((work/"BAK").rglob(filename)):
                tmp=work/(filename+".tmp")
                tmp.write_bytes(payload)
                # Same E: volume, Windows rename fails if the target already exists.
                try: tmp.rename(src)
                except FileExistsError: pass
            with self.sql:self.sql.execute("UPDATE outbox SET dispatched=1 WHERE id=?",(key,))
        # Print a separate document, not the invoice, only after durable G0401
        # dispatch. Retry an interrupted first attempt through a persistent ledger.
        if (kind=="G0401" and self.invoice_field=="posInvoice" and
                (job.get("change") or {}).get("printSlip") is True):
            seen = self.__dict__.setdefault("_credits_checked",set())
            if key not in seen:
                try:
                    import allowance_delivery
                    allowance_delivery.send(self,snap,number,"折讓單自動列印",early=True)
                except Exception as exc:
                    # Do not fail or repeat the fiscal operation over a spool error.
                    print("折讓單待核對，請檢查出紙",number,type(exc).__name__,flush=True)
                seen.add(key)
        sent=self.sent_batch(filename,kind,payload)
        if not sent:return
        token=sent.name.split("_")[-2]
        receipt=next((self.root/"Unpack/BAK/ProcessResult").rglob(token+".ProcessResult"),None)
        if not receipt:return
        reply=ET.parse(receipt)
        code=reply.findtext(".//{*}Code")
        if reply.findtext(".//{*}MessageType")!=kind or reply.findtext(".//{*}Id")!=token:
            return
        expected_count = sent.name.rsplit("_",1)[-1]
        if code == "00000" and reply.findtext(".//{*}Parameter0") != expected_count:
            self.finish(snap,job,"review","平台回覆筆數與上傳筆數不同，請核對回執")
            return
        if code!="00000" and expected_count!="1":
            self.finish(snap,job,"review","批次含錯誤，請依回執逐筆核對："+token)
            return
        if code!="00000":
            self.finish(snap,job,"failed",f"{code} {reply.findtext('.//{*}Description')}")
            return
        history=job.get("history",[])+[dict(action=action,number=number,date=date,code=code,receipt=receipt.name)]
        if action in ("cancel","allowance") and job.get("change"):
            history[-1]["change"]=job["change"]
            # A still-open older counter UI sends its return lines only in items.
            if action=="allowance" and "lines" not in job["change"] and job.get("items"):
                history[-1]["change"]=dict(job["change"],lines=job["items"])
        new=dict(job,history=history)
        if action=="cancel":
            new.update(action="reissue",state="pending")
        else:
            new.update(state="accepted")
            if kind=="F0401":
                main = ET.fromstring(payload).find("./{*}Main")
                buyer = main.findtext("{*}Buyer/{*}Identifier")
                new.update(number=number, date=date, buyer=buyer,
                           buyerName="" if buyer == CONSUMER else main.findtext("{*}Buyer/{*}Name"))
                new.pop("newBuyer", None)
                new.pop("newBuyerName", None)
                self.attach_proofs(snap,new,payload)
            if kind=="G0401":new["allowanceNumber"]=number
        self.save(snap,new,action=="cancel")

    def attach_proofs(self,snap,job,payload):
        job["printFormats"]=[]
        if ET.fromstring(payload).findtext(".//{*}PrintMark")!="Y":
            return
        config=self.proof_config
        targets=["thermal"]
        if job["buyer"]!=CONSUMER and config.get("a4Eligible"):
            targets.append("a4")
        for layout in targets:
            try:
                from proof import render
                for copy in (False,True):
                    doc=snap.reference.collection("invoiceProofs").document(job["number"]+"-"+layout+("-copy" if copy else ""))
                    data=render(payload,layout,config,test=self.invoice_field=="testInvoice",copy=copy)
                    if len(data)>950000: raise ValueError("檔案超過列印服務容量")
                    doc.set({"number":job["number"],"layout":layout,"pdf":data})
                job["printFormats"].append(layout)
            except Exception as err:
                # Delivery or rendering can be retried independently of fiscal acceptance.
                job["printError"]="列印檔待確認："+str(err)[:120]

    def save(self,snap,new,pending):
        snap.reference.update({self.invoice_field:new,self.pending_field:pending},option=self.db.write_option(last_update_time=snap.update_time))

        self.checkpoint_due = True

    def checkpoint(self):
        folder = self.data / "snapshot"
        folder.mkdir(exist_ok=True)
        body = {"database": f"projects/{PROJECT}/databases/(default)",
                "export_directory": str(folder), "export_name": "pos-" + str(time.time_ns())}
        request = Request(f"http://{EMULATOR}/emulator/v1/projects/{PROJECT}:export",
                          data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
        with urlopen(request, timeout=15) as response:
            response.read()
        self.checkpoint_due = False

    def finish(self,snap,job,state,error):
        self.save(snap,dict(job,state=state,error=error),False)

    def run(self):
        self.process_queue(self.db.collection("opsStoreSales"))

    def log_track_error(self, error):
        # No buyer, order or credential fields go into the shared alert.
        alarm = {"code":error.code, "message":str(error), "period":self.period,
                 "time":int(time.time()*1000)}
        with (self.data/"invoice-alerts.jsonl").open("a",encoding="utf8") as log:
            log.write(json.dumps(alarm,ensure_ascii=False)+"\n")
        return alarm

    def report_track_error(self, error):
        # A blocked transaction needs review even after a later healthy heartbeat.
        self.status.set({"trackAlert":self.log_track_error(error)},merge=True)

    def process_queue(self, collection):
        for snap in collection.where(filter=FieldFilter(self.pending_field,"==",True)).stream():
            self.process_one(snap)

    def process_one(self, snap):
        try:self.process(snap)
        except TrackError as err:
            self.report_track_error(err)
            self.finish(snap,snap.to_dict()[self.invoice_field],"review",str(err))
        except ValueError as err:self.finish(snap,snap.to_dict()[self.invoice_field],"failed",str(err))

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--data",type=Path,required=True)
    parser.add_argument("--first",required=True,type=int)
    parser.add_argument("--last",required=True,type=int)
    parser.add_argument("--prefix",required=True)
    parser.add_argument("--period",required=True,help="YYYY + two-digit bimonthly period")
    args=parser.parse_args()
    worker=Worker(args.data,args.prefix,args.first,args.last,args.period)
    while True:
        try:
            assert_test()
            worker.run()
            if worker.checkpoint_due:
                worker.checkpoint()
        except Exception as err:
            print(type(err).__name__,str(err)[:250],flush=True)
        time.sleep(2)
