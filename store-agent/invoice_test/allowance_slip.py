"""MOF electronic invoice directions, attachment 1 II.1, figure 3 (2026-04-22).
Render exactly one 57 mm slip from the transmitted G0401. Never infer refunds from the cart.
"""
from datetime import datetime
from io import BytesIO
import re
from xml.etree import ElementTree as ET

from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen.canvas import Canvas

from worker import CONSUMER, unit


def require(ok):
    if not ok:
        raise ValueError("折讓單與原始檔不符，請核對原單")


def day(value):
    require(re.fullmatch(r"\d{8}", value))
    return datetime.strptime(value, "%Y%m%d").date().isoformat()


def parse(payload):
    root = ET.fromstring(payload)
    require(root.tag == "{urn:GEINV:eInvoiceMessage:G0401:4.1}Allowance")
    main = root.find("{*}Main")
    a = root.find("{*}Amount")
    lines = []
    for idx, row in enumerate(root.findall("./{*}Details/{*}ProductItem"), 1):
        def field(key):
            return row.findtext("{*}" + key) or ""
        reference = (field("OriginalInvoiceNumber"), field("OriginalInvoiceDate"))
        if idx == 1:
            original = reference
        require(reference == original and re.fullmatch(r"[A-Z]{2}[0-9]{8}", reference[0]))
        name, qty = field("OriginalDescription"), int(field("Quantity"))
        net, tax = int(field("Amount")), int(field("Tax"))
        require(qty > 0 and tax >= 0 and net >= 0 and net+tax > 0 and name.strip()
                and field("AllowanceSequenceNumber") == str(idx)
                and field("TaxType") == "1" and field("UnitPrice") == unit(net, qty))
        lines.append((name, qty, field("UnitPrice"), net, tax))
    net, tax = int(a.findtext("{*}TotalAmount")), int(a.findtext("{*}TaxAmount"))
    require(lines and sum(r[3] for r in lines) == net and sum(r[4] for r in lines) == tax)
    def value(path):
        return main.findtext("/".join("{*}" + k for k in path.split("/"))) or ""
    number = value("AllowanceNumber")
    require(re.fullmatch("A[A-F0-9]{15}", number) and value("AllowanceType") == "2")
    seller, buyer = value("Seller/Identifier"), value("Buyer/Identifier")
    require(re.fullmatch("[0-9]{8}", seller) and (buyer == CONSUMER or re.fullmatch("[0-9]{8}", buyer)))
    require(value("Seller/Name") and value("Buyer/Name"))
    return dict(number=number, date=value("AllowanceDate"), original=original[0], issued=original[1],
                seller=seller, seller_name=value("Seller/Name"), buyer=buyer,
                buyer_name=value("Buyer/Name"), lines=lines, net=net, tax=tax, gross=net+tax)


def render(payload, config, *, balance=None, sample=False, copy=False):
    d = parse(payload)
    if balance is not None:
        require(type(balance) is int and balance >= 0)
    if "POS-TW" not in pdfmetrics.getRegisteredFontNames():
        pdfmetrics.registerFont(TTFont("POS-TW",config.get("fontFile","C:/Windows/Fonts/msjh.ttc"),subfontIndex=0))
    if "POS-Bold" not in pdfmetrics.getRegisteredFontNames():
        pdfmetrics.registerFont(TTFont("POS-Bold",config.get("boldFontFile","C:/Windows/Fonts/msjhbd.ttc"),subfontIndex=0))
    # XP-58C head is 384 dots at 203dpi. Inset another 7 dots at either side.
    left, right = 5.5, 51.5
    rows = []
    def label(y, text, size=9, bold=False, align="left", x=None, limit=None, fit=False):
        font = "POS-Bold" if bold else "POS-TW"
        text = str(text)
        if x is None:
            x = {"left":left, "right":right, "center":28.5}[align]
        available = limit or right-left
        width = pdfmetrics.stringWidth(text, font, size)/mm
        scale = min(1, available/max(width, 0.01))
        require(scale >= (.69 if fit else .999))
        rows.append((y, x, text, font, size, scale, align))
    def rule(y, heavy=False):
        rows.append((y, None, heavy))
    def wrap(text, size=9, width=46):
        line = ""
        for ch in text:
            if line and pdfmetrics.stringWidth(line+ch, "POS-TW", size) > width*mm:
                yield line
                line = ""
            line += ch
        yield line
    if sample:
        label(5.4, "測試樣張　非正式憑證", 10, True, "center")
    # Date and original invoice number are bold. First section always ends at 90mm.
    for i, s in enumerate(("營業人銷貨退回、","進貨退出或","折讓證明單")):
        label(13.3+i*7.1, s, 17, True, "center", fit=True)
    label(34.4, day(d["date"]), 13, True, "center")
    rule(37, True)
    consumer = d["buyer"] == CONSUMER
    # For B2C the XML name is a private verification code, never a person's printed name.
    seller_name = "賣方名稱："+d["seller_name"]
    buyer_name = "買方名稱："+("" if consumer else d["buyer_name"])
    def party(s):
        for size in (9, 8.5, 8, 7.6):
            lines = list(wrap(s, size))
            if len(lines) <= 4:
                return lines, size
        return list(wrap(s, 7.6, 49)), 7.6
    sn, s_size = party(seller_name)
    bn, b_size = party(buyer_name)
    # Adaptive vertical gaps keep long business names within the legal header.
    require(max(len(sn),len(bn)) <= 4)
    gap = (45 - (len(sn)+len(bn)-2)*3.6)/5
    y = 42
    label(y,"賣方統編："+d["seller"])
    y += gap
    for n, line in enumerate(sn):
        if n: y += 3.6
        label(y,line,s_size,fit=True)
    y += gap
    label(y,"發票開立日期："+day(d["issued"]),8.5,fit=True)
    y += gap
    label(y,d["original"],12,True)
    y += gap
    label(y,"買方統編："+("" if consumer else d["buyer"]))
    y += gap
    for n, line in enumerate(bn):
        if n: y += 3.6
        label(y,line,b_size,fit=True)
    rule(90,True)
    label(95.2,"品名",9,True)
    label(100,"數量 × 單價",8.2)
    label(100,"未稅金額　課稅別",8.2,False,"right")
    rule(102)
    y=102
    for name, qty, price, net, _ in d["lines"]:
        for item in wrap(name):
            y+=4.8
            label(y,item)
        count = f"{qty} × {price}"
        amount = f"{net:,}  TX"
        y += 4.8
        label(y,count,9)
        if pdfmetrics.stringWidth(count+"    "+amount,"POS-TW",9) > 46*mm:
            y += 4.8
        label(y,amount,9,True,"right")
        rule(y+2)
        y += 2.5
    for text, val in (("營業稅額合計",d["tax"]),("金額（不含稅之進貨額）合計",d["net"])):
        y += 5
        label(y,text,8.5)
        if pdfmetrics.stringWidth(text+"  "+f"{val:,}","POS-TW",9)>46*mm:
            y += 4.6
        label(y,f"{val:,}",9,True,"right")
    rule(y+2.4, True)
    y += 9
    label(y,"簽收人：",10,True)
    y += 15
    rule(y)
    y += 5.2
    label(y,"折讓單號 "+d["number"],8.5,fit=True)
    for title, amt in (("本次折讓（含稅）",d["gross"]),("折讓後餘額",balance)):
        if amt is None:
            continue
        y += 6.3
        label(y,title,9,True)
        label(y,f"{amt:,} 元",11,True,"right",limit=20,fit=True)
    if copy or sample:
        y += 7
        label(y, "測試樣張　非正式憑證" if sample else "補印",10,True,"center")
    h = y+7
    require(h<2400)
    out=BytesIO()
    c=Canvas(out,pagesize=(57*mm,h*mm))
    c.setTitle(("SAMPLE " if sample else "")+"G0401 "+d["number"]+" XP-Q90EC")
    for row in rows:
        y,x = row[:2]
        if x is None:
            c.setLineWidth(1 if row[2] else .55)
            c.line(left*mm,(h-y)*mm,right*mm,(h-y)*mm)
            continue
        text,font,size,scale,align=row[2:]
        c.saveState()
        c.translate(x*mm,(h-y)*mm)
        c.scale(scale,1)
        c.setFont(font,size)
        {"left":c.drawString,"right":c.drawRightString,"center":c.drawCentredString}[align](0,0,text)
        c.restoreState()
    c.showPage()
    c.save()
    return out.getvalue()


def printer_data(payload,config,**options):
    import numpy as np
    import pymupdf
    from invoice_printer import native_job
    pdf = render(payload, config, **options)
    with pymupdf.open(stream=pdf, filetype="pdf") as doc:
        require(len(doc)==1 and abs(doc[0].rect.width-57*mm)<.1)
        pix=doc[0].get_pixmap(colorspace=pymupdf.csGRAY,dpi=203)
        black=np.frombuffer(pix.samples,dtype=np.uint8).reshape(pix.height,pix.width)<128
        require(black.any() and not black[:,:36].any() and not black[:,420:].any())
        return native_job([np.packbits(black[:,36:420],axis=1).tobytes()])
