"""Print approved paper originals once from the durable F0401. Receipt reconciliation stays with the issuer."""
from pathlib import Path
from types import SimpleNamespace
from xml.etree import ElementTree as ET
import sys, time, json, sqlite3, hashlib, os, re, logging
from datetime import datetime
BASE = Path(sys.prefix).resolve().parent
DATA = BASE / "data"
if __name__ == "__main__":
    sys.path.insert(0, str(BASE / "app"))
from decimal import Decimal
import invoice_printer, shipping_invoice, manual
from track_guard import load_ranges, check_issue
from worker import Worker, seller_profile, CONSUMER, divide, rounded, unit
from google.cloud import firestore

def require(ok, reason):
    if not ok:
        raise ValueError(reason)

def context():
    import store_cloud
    from store_key import print_profile
    require(sys.flags.isolated and not os.environ.get("FIRESTORE_EMULATOR_HOST"), "environment")
    cfg = json.loads((DATA/"settings.json").read_text(encoding="utf-8-sig"))
    require(cfg["approvedForProduction"] is True and cfg["storeOnly"] is True
            and cfg["seller"]["Identifier"]=="99680937" and store_cloud.store_scope_enabled(cfg), "configuration")
    root = Path(cfg["turnkeyDirectory"]).resolve(strict=True)
    require(ET.parse(root/"einvUserConfig.xml").findtext(".//execute-environment")=="P","station")
    seller=seller_profile(cfg["seller"],live=True)
    profile=print_profile(cfg,DATA)
    ranges=load_ranges(DATA/"invoice-ranges.csv",seller["Identifier"],cfg["period"],"正式")
    db=store_cloud.store_client()
    try:
        sql=sqlite3.connect((DATA/"production-outbox.sqlite3").as_uri()+"?mode=ro",uri=True,timeout=3)
    except Exception:
        db.close()
        raise
    return SimpleNamespace(root=root,station=cfg["stationId"],seller=seller,proof_config=profile,db=db,sql=sql,
        ranges=ranges,prefix=cfg["prefix"],period=cfg["period"],first=cfg["firstUnused"],last=cfg["last"],
        manual_enabled=cfg.get("manualInvoicesEnabled") is True)

def paper(payload):
    xml=ET.fromstring(payload)
    main=xml.find("./{*}Main")
    return (main.findtext("{*}PrintMark")=="Y" and not main.findtext("{*}CarrierType")
            and not main.findtext("{*}CarrierId1") and not main.findtext("{*}CarrierId2")
            and not main.findtext("{*}NPOBAN") and main.findtext("{*}DonateMark")=="0")

def receipt_ok(w,key,payload,receipt,kind="F0401"):
    name="POS_"+hashlib.sha256(key.encode()).hexdigest()[:24]+".xml"
    batch=Worker.sent_batch(w,name,kind,payload)
    if not batch:return False
    token,count=batch.name.split("_")[-2:]
    if receipt != token+".ProcessResult":return False
    path=next((w.root/"Unpack/BAK/ProcessResult").rglob(receipt),None)
    if not path:return False
    reply=ET.parse(path)
    return all(reply.findtext(".//{*}"+k)==v for k,v in (
        ("Code","00000"),("MessageType",kind),("Id",token),("Parameter0",count)))

def validate_cart(sale,job,payload):
    """Compare the actual paper lines, including the sale discount and company tax split."""
    items=sale["items"]
    total=sale["total"]
    require(items and type(total) is int and total>0,"total")
    if sale.get("source")!="manual":
        require(sale.get("saleType")=="sale" and sale.get("fulfillmentStatus")=="delivered"
            and sale.get("status") in ("completed","awaiting_payment")
            and total==sale.get("orderTotal") and sale["subtotal"]-sale["discount"]==total
            and sale["manualDiscount"]+sale["pointDiscount"]==sale["discount"]>=0
            and sum(i["lineTotal"] for i in items)==sale["subtotal"]
            and all(i["qty"]>0 and i["unitPrice"]>=0 and
                    i["qty"]*i["unitPrice"]==i["lineTotal"] for i in items),"POS amounts")
    xml=ET.fromstring(payload)
    lines=xml.findall("./{*}Details/{*}ProductItem")
    amounts=divide(total,[i["lineTotal"] for i in items])
    net=total if job["buyer"]==CONSUMER else rounded(Decimal(total)/Decimal("1.05"))
    if job["buyer"]!=CONSUMER:
        amounts=divide(net,amounts)
    require(len(lines)==len(items) and xml.findtext("./{*}Amount/{*}SalesAmount")==str(net)
        and xml.findtext("./{*}Amount/{*}TaxAmount")==str(total-net)
        and xml.findtext("./{*}Amount/{*}TotalAmount")==str(total),"invoice totals")
    for idx,(item,line,amount) in enumerate(zip(items,lines,amounts),1):
        values={"SequenceNumber":str(idx),"Description":item["name"],"Quantity":str(item["qty"]),
                "UnitPrice":unit(amount,item["qty"]),"Amount":str(amount),"TaxType":"1"}
        require(all(line.findtext("{*}"+k)==v for k,v in values.items()),"invoice items")


def verify_dispatch(w,key,no,day,payload,ident):
    check_issue(w,key,no,day,payload,datetime.now(shipping_invoice.TZ))
    name="POS_"+ident+".xml"
    work=w.root/"UpCast/B2SSTORAGE/F0401"
    require(not any((work/"ERR").rglob(name)),"local rejection")
    src=work/"SRC"/name
    staged=src.is_file()
    if staged:
        require(src.read_bytes()==payload,"original has changed")
    archived=not staged and any(f.read_bytes()==payload for f in (work/"BAK").rglob(name))
    sent=Worker.sent_batch(w,name,"F0401",payload)
    require(staged or archived or sent,"dispatch unconfirmed")
    if sent:
        token=sent.name.split("_")[-2]
        receipt=token+".ProcessResult"
        # A rejection can reach the disk before it reaches the invoice document.
        if any((w.root/"Unpack/BAK/ProcessResult").rglob(receipt)):
            require(receipt_ok(w,key,payload,receipt),"rejected receipt")


def validate_replacement(w,docid,rev,inv,no,pending):
    # A replacement is a new F0401. A cancellation or allowance can never trigger a print.
    chain=inv["history"] if pending else inv["history"][:-1]
    require(len(chain)==2*(int(rev)-1) and all(
        h.get("action")==("cancel" if i%2 else "reissue" if i else "issue")
        and h.get("code")=="00000" and h.get("receipt") and h.get("number")!=no
        and (not i%2 or h["number"]==chain[i-1]["number"]) for i,h in enumerate(chain)),"correction chain")
    prior,cancel=chain[-2:]
    key=f"{docid}-{rev}-cancel"
    row=w.sql.execute("SELECT number,date,payload FROM outbox WHERE id=? AND kind='F0501' AND dispatched=1",
        (key,)).fetchone()
    require(row and row[:2]==(prior["number"],cancel["date"]),"prior cancellation")
    xml=ET.fromstring(row[2])
    require(xml.findtext("{*}CancelInvoiceNumber")==prior["number"]
        and xml.findtext("{*}InvoiceDate")==prior["date"]
        and xml.findtext("{*}CancelDate")==cancel["date"]
        and xml.findtext("{*}SellerId")==w.seller["Identifier"]
        and receipt_ok(w,key,row[2],cancel["receipt"],kind="F0501"),"cancel receipt")
    if pending:
        require(inv.get("number")==prior["number"] and inv.get("date")==prior["date"]
            and xml.findtext("{*}BuyerId")==inv["buyer"] and "newBuyer" in inv,"original identity")
        return dict(inv,buyer=inv["newBuyer"],buyerName=inv["newBuyerName"])
    return inv


def ready(w,row,early=True):
    key,no,day,payload=row
    docid,rev,action=key.rsplit("-",2)
    replacement=action=="reissue"
    if replacement and (not early or docid.startswith("manual-")):return "changed"
    require(((rev=="1" and action=="issue") or (replacement and rev.isdigit() and int(rev)>=2))
        and "/" not in docid and re.fullmatch("[A-Z]{2}[0-9]{8}",no),"issue")
    if not paper(payload):return "digital"
    other=docid.startswith("manual-")
    if other:
        doc=w.db.collection("opsSettings").document("posInvoiceTransport").collection("manualInvoices").document(docid)
    else:
        doc=w.db.collection("opsStoreSales").document(docid)
    snap=doc.get(timeout=12)
    sale=snap.to_dict() or {}
    if not snap.exists:return "waiting"
    if "shippingOrigin" in sale:return "shipping"
    inv=sale.get("posInvoice") or {}
    if inv.get("state") in ("failed","review"):return "review"
    if inv.get("action")!=action or inv.get("revision")!=int(rev):return "changed"
    if inv.get("carrier") or inv.get("donation"):return "digital"
    if sale.get("status")=="voided" or any(sale.get(k) for k in
            ("testInvoice","posVoidPending","returnedAmount","returnRevision","shippingAdjustment")):
        return "changed"
    require(inv.get("environment")=="production","environment")
    pending=inv.get("state")=="pending"
    if pending:
        if not early:return "waiting"
        require(sale.get("invoicePending") is True,"pending")
        if not replacement:
            require(inv.get("history")==[] and not any(k in inv for k in
                ("change","number","date","newBuyer","newBuyerName","refund")),"first issue")
    else:
        require(sale.get("invoicePending") is False and inv.get("state")=="accepted"
            and inv.get("number")==no and inv.get("date")==day,"status")
        history=inv["history"]
        require((replacement or len(history)==1) and history[-1].get("code")=="00000" and history[-1].get("action")==action
            and history[-1].get("number")==no and history[-1].get("date")==day,"history")
    if replacement:
        inv=validate_replacement(w,docid,rev,inv,no,pending)
    ledger=doc.collection("invoiceProofs").document(no+"-opened")
    ident=hashlib.sha256(key.encode()).hexdigest()[:24]
    reservations=w.db.collection("posInvoiceReservations")
    reservation=reservations.document(ident)
    refs=[ledger,reservation]
    if pending:
        allocation=w.db.collection("posInvoiceNumbers").document(w.seller["Identifier"]+w.period+no)
        refs.append(allocation)
        if other:
            anchor=reservations.document("confirmed-"+docid)
            refs.append(anchor)
    records={r.reference.path:r for r in w.db.get_all(refs,timeout=12)}
    require(set(records)=={r.path for r in refs},"incomplete read")
    opened=records[ledger.path]
    if opened.exists:
        return "review" if (opened.to_dict() or {}).get("delivery") in ("reserved","uncertain") else "already_opened"
    original=records[reservation.path].to_dict() or {}
    require(original.get("station")==w.station and original.get("number")==no and original.get("date")==day
        and original.get("payload")==payload,"reservation")
    if original.get("shippingOrigin") is not None:return "shipping"
    if other:
        require(sale.get("source")=="manual" and "shippingOrigin" in original and "command" in original,"manual")
    else:
        require("shippingOrigin" not in original and "command" not in original and sale.get("source")!="manual","source")
    if pending:
        allocated=records[allocation.path].to_dict() or {}
        require(allocated.get("saleId")==docid and allocated.get("reservation")==ident,"allocation")
        if other:
            require(w.manual_enabled and not records[anchor.path].exists and
                original["command"]==manual.command(sale),"manual reservation")
            manual.validate(docid,sale,None)
        verify_dispatch(w,key,no,day,payload,ident)
        validate_cart(sale,inv,payload)
        # The number is for rendering only. Leave pending flags and receipts to the issuer.
        inv=dict(inv,number=no,date=day)
        data=shipping_invoice.render_original(w,inv,sale["total"],payload)
    else:
        if early:
            validate_cart(sale,inv,payload)
        require(receipt_ok(w,key,payload,history[-1]["receipt"]),"receipt")
        # POS corrections share a revision between cancellation and replacement.
        # The verified key is authoritative, unlike a one-based history index.
        data=(shipping_invoice.render_original(w,inv,sale["total"],payload) if replacement else
              shipping_invoice.original_bytes(w,snap,inv,sale["total"]))
    return snap,inv,ledger,data


def send_once(w,prepared):
    snap,inv,ledger,data=prepared
    @firestore.transactional
    def claim(tx):
        current=snap.reference.get(transaction=tx)
        if not current.exists or current.update_time!=snap.update_time:return "refresh"
        if ledger.get(transaction=tx).exists:return "already_opened"
        tx.create(ledger,dict(count=1,format="thermal",openedAt=firestore.SERVER_TIMESTAMP,
            openedBy="門市自動列印",delivery="reserved",reservedAt=time.time(),
            number=inv["number"],date=inv["date"],revision=inv["revision"]))
        return "reserved"
    with invoice_printer.printer() as submit:
        state=claim(w.db.transaction())
        if state!="reserved":return state
        try:
            result=submit(data)
            require(isinstance(result,int) and result>0,"spool")
        except Exception:
            try:ledger.update({"delivery":"uncertain"},timeout=10)
            except Exception:pass
            return "uncertain"
        try:ledger.update({"delivery":"submitted","spoolId":result},timeout=10)
        except Exception:return "uncertain"
        return "submitted:"+str(result)

# The issue queue belongs to the existing service. Keep our progress in a separate file.
FIRST_DAY = "20270101"
def open_progress(path):
    state=sqlite3.connect(path)
    state.execute("""CREATE TABLE IF NOT EXISTS results(
        day TEXT, number TEXT, result TEXT NOT NULL, updated TEXT NOT NULL,
        PRIMARY KEY(day,number))""")
    return state

def finish(state,day,no,result):
    with state:
        state.execute("INSERT OR IGNORE INTO results VALUES (?,?,?,?)",
            (day,no,result,datetime.now().isoformat(timespec="seconds")))
    logging.info("%s %s %s",day,no,result)

def activate(w,state):
    # Exclude the original backlog even across service restarts. Never reset the delivery log.
    with state:
        state.execute("CREATE TABLE IF NOT EXISTS early_print (id INTEGER PRIMARY KEY, boundary INTEGER NOT NULL)")
        if not state.execute("SELECT 1 FROM early_print WHERE id=1").fetchone():
            boundary=w.sql.execute("SELECT COALESCE(MAX(rowid),0) FROM outbox").fetchone()[0]
            state.execute("INSERT INTO early_print VALUES(1,?)",(boundary,))
    w.early_after=state.execute("SELECT boundary FROM early_print WHERE id=1").fetchone()[0]


def cycle(w,state,delays):
    # Read short snapshots only. Never keep an outbox read transaction open during I/O.
    rows=w.sql.execute("""SELECT rowid,id,number,date FROM outbox WHERE kind='F0401'
        AND dispatched=1 AND date>=? AND (id LIKE '%-1-issue' OR
        (rowid>? AND id LIKE '%-reissue' AND id NOT LIKE 'manual-%')) ORDER BY rowid""",(FIRST_DAY,w.early_after)).fetchall()
    for rowid,key,no,day in rows:
        if state.execute("SELECT 1 FROM results WHERE day=? AND number=?",(day,no)).fetchone():continue
        when,count=delays.get((day,no),(0,0))
        if time.monotonic()<when:continue
        record=w.sql.execute("""SELECT id,number,date,payload FROM outbox WHERE id=? AND number=?
            AND date=? AND dispatched=1 AND kind='F0401'""",(key,no,day)).fetchone()
        if not record:continue
        try:
            prepared=ready(w,record,early=rowid>w.early_after)
            if isinstance(prepared,str):
                result=prepared
            else:
                result=send_once(w,prepared)
            if result=="refresh":
                delays[(day,no)]=(time.monotonic()+0.15,count)
                continue
            if result=="waiting":
                delays[(day,no)]=(time.monotonic()+min(60,8+count*2),count+1)
                if count==0 or count%60==0:logging.info("%s waiting for receipt",no)
                continue
        except Exception as exc:
            # No second submission after an ambiguous spool result. The shared ledger is
            # committed before sending. Any later check sees the reservation and stops.
            if count<2 or count%15==0:logging.warning("%s preflight/connection %s",no,type(exc).__name__)
            delays[(day,no)]=(time.monotonic()+min(60,2**min(count,6)),count+1)
            continue
        finish(state,day,no,result)
        delays.pop((day,no),None)

def monitor():
    import msvcrt
    from logging.handlers import RotatingFileHandler
    with (DATA/"store-autoprint.lock").open("a+b") as lock:
        lock.seek(0)
        try:msvcrt.locking(lock.fileno(),msvcrt.LK_NBLCK,1)
        except OSError:return
        logging.basicConfig(level=logging.INFO,format="%(asctime)s %(levelname)s %(message)s",
            handlers=[RotatingFileHandler(DATA/"store-autoprint.log",maxBytes=512000,backupCount=3,encoding="utf-8")])
        logging.info("Starting storefront paper originals | Youzi-Q90EC")
        state=open_progress(DATA/"store-autoprint.sqlite3")
        delays={}
        while True:
            w=None
            try:
                marker=(DATA/"settings.json").stat().st_mtime_ns
                w=context()
                activate(w,state)
                version=None
                logging.info("Connected | read-only retail outbox")
                while (DATA/"settings.json").stat().st_mtime_ns==marker:
                    current=w.sql.execute("PRAGMA data_version").fetchone()[0]
                    if current!=version or any(time.monotonic()>=t for t,n in delays.values()):
                        cycle(w,state,delays)
                        version=current
                    time.sleep(0.25)
            except Exception as exc:
                logging.warning("Station not ready | %s",type(exc).__name__)
                time.sleep(25)
            finally:
                if w:
                    w.sql.close()
                    w.db.close()

if __name__=="__main__" and sys.argv[1:]==["--monitor"]:
    monitor()
