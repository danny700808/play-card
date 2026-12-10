"""Turnkey MIG 4.1 test outbox. Refuses non-emulator databases and non-test Turnkey."""
import argparse
import hashlib
import json
import os
import secrets
import sqlite3
import time
from urllib.request import Request, urlopen
from datetime import datetime
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path
from xml.etree import ElementTree as ET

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

def party(parent, tag, ban, seller, buyer_name=None):
    person = ET.SubElement(parent, tag)
    if tag == "Seller":
        fields(person, [(key, seller[key]) for key in ("Identifier", "Name", "Address")])
    else:
        fields(person, [("Identifier", ban), ("Name", buyer_name or ("測試消費者" if ban == CONSUMER else "測試買受人"))])

def xml_for(sale, job, number, now, seller):
    action = job["action"]
    kind = TYPES[action]
    date, clock = now.strftime("%Y%m%d"), now.strftime("%H:%M:%S")
    root = ET.Element({"F0401":"Invoice","F0501":"CancelInvoice","G0401":"Allowance"}[kind],
                      xmlns=f"urn:GEINV:eInvoiceMessage:{kind}:4.1")
    buyer = job.get("buyer") or CONSUMER
    buyer_name = job.get("newBuyerName",job.get("buyerName")) if kind=="F0401" else job.get("buyerName")
    if job.get("environment")=="production" and not buyer_name:
        raise ValueError("缺少正式買方名稱")
    if kind=="F0501":
        fields(root,[("CancelInvoiceNumber",job["number"]),("InvoiceDate",job["date"]),("BuyerId",buyer),
                     ("SellerId",seller["Identifier"]),("CancelDate",date),("CancelTime",clock),("CancelReason",job["reason"])])
    elif kind=="F0401":
        buyer = job.get("newBuyer",buyer)
        main = ET.SubElement(root,"Main")
        fields(main,[("InvoiceNumber",number),("InvoiceDate",date),("InvoiceTime",clock)])
        party(main,"Seller",seller["Identifier"],seller)
        party(main,"Buyer",buyer,seller,buyer_name)
        fields(main,[("InvoiceType","07"),("DonateMark","0"),("PrintMark","Y"),("RandomNumber",f"{secrets.randbelow(10000):04}")])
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
        party(main,"Seller",seller["Identifier"],seller)
        party(main,"Buyer",buyer,seller,buyer_name)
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
        self.data=data
        self.seller=json.loads((data/"seller.json").read_text(encoding="utf8"))
        data.mkdir(parents=True,exist_ok=True)
        self.sql=sqlite3.connect(data/"invoice-outbox.sqlite3")
        self.sql.execute("CREATE TABLE IF NOT EXISTS outbox (id TEXT PRIMARY KEY, kind TEXT, number TEXT, date TEXT, payload BLOB, dispatched INTEGER DEFAULT 0)")
        self.sql.execute("CREATE UNIQUE INDEX IF NOT EXISTS issued_numbers ON outbox(number) WHERE kind='F0401'")
        self.db=firestore.Client(project=PROJECT)
        self.prefix,self.first,self.last,self.period=prefix,first,last,period

    def next_number(self):
        used={r[0] for r in self.sql.execute("SELECT number FROM outbox WHERE kind='F0401'")}
        for p in (self.root/"UpCast/B2SSTORAGE/F0401").rglob("*.xml"):
            used.add(ET.parse(p).findtext(".//{*}InvoiceNumber"))
        for n in range(self.first,self.last+1):
            number=f"{self.prefix}{n:08}"
            if number not in used:return number
        raise ValueError("這期測試字軌已用完")

    def reserve(self,snap,sale,job,ident,now):
        kind=TYPES[job["action"]]
        number=self.next_number() if kind=="F0401" else ("A"+ident[:15].upper() if kind=="G0401" else job["number"])
        date=now.strftime("%Y%m%d")
        payload=xml_for(sale,job,number,now,self.seller)
        return number,date,payload

    def process(self,snap):
        sale=snap.to_dict()
        job=sale[self.invoice_field]
        action=job["action"]
        kind=TYPES[action]
        key=f"{snap.id}-{job['revision']}-{action}"
        ident=hashlib.sha256(key.encode()).hexdigest()[:24]
        filename=f"POS_{ident}.xml"
        now=datetime.now()
        with self.sql:
            self.sql.execute("BEGIN IMMEDIATE")
            row=self.sql.execute("SELECT number,date,payload,dispatched FROM outbox WHERE id=?",(key,)).fetchone()
            if not row:
                if kind=="F0401" and now.strftime("%Y")+f"{(now.month+1)//2:02}"!=self.period:
                    raise ValueError("字軌期別與今天不符")
                number,date,payload=self.reserve(snap,sale,job,ident,now)
                self.sql.execute("INSERT INTO outbox(id,kind,number,date,payload) VALUES(?,?,?,?,?)",(key,kind,number,date,payload))
                row=(number,date,payload,0)
        number,date,payload,dispatched=row
        work=self.root/"UpCast/B2SSTORAGE"/kind
        if any((work/"ERR").rglob(filename)):
            self.finish(snap,job,"failed","Turnkey 本機檢核失敗："+filename)
            return
        if not dispatched:
            self.assert_environment()
            src=work/"SRC"/filename
            if not src.exists() and not any((work/"BAK").rglob(filename)):
                tmp=work/(filename+".tmp")
                tmp.write_bytes(payload)
                # Same E: volume, Windows rename fails if the target already exists.
                try: tmp.rename(src)
                except FileExistsError: pass
            with self.sql:self.sql.execute("UPDATE outbox SET dispatched=1 WHERE id=?",(key,))
        archive=self.root/"SendFile/B2SSTORAGE/BAK"
        sent=next(archive.rglob(filename+"_*"),None)
        if not sent:return
        token=sent.name.split("_")[-2]
        receipt=next((self.root/"Unpack/BAK/ProcessResult").rglob(token+".ProcessResult"),None)
        if not receipt:return
        reply=ET.parse(receipt)
        code=reply.findtext(".//{*}Code")
        if code!="00000":
            self.finish(snap,job,"failed",f"{code} {reply.findtext('.//{*}Description')}")
            return
        history=job.get("history",[])+[dict(action=action,number=number,date=date,code=code,receipt=receipt.name)]
        new=dict(job,history=history)
        if action=="cancel":
            new.update(action="reissue",state="pending")
        else:
            new.update(state="accepted")
            if kind=="F0401":
                if "newBuyerName" in job:new["buyerName"]=job["newBuyerName"]
                new.update(number=number,date=date,buyer=job.get("newBuyer",job.get("buyer") or CONSUMER))
            if kind=="G0401":new["allowanceNumber"]=number
        self.save(snap,new,action=="cancel")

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
        for snap in self.db.collection("opsStoreSales").where(filter=FieldFilter(self.pending_field,"==",True)).stream():
            try:self.process(snap)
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
