"""Generate POS proof PDFs from the immutable, transmitted F0401, never from the editable cart."""
from base64 import b64decode, b64encode
from io import BytesIO
from xml.etree import ElementTree as ET

import qrcode
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from reportlab.graphics.barcode.code39 import Standard39
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen.canvas import Canvas


def render(payload, layout, config, *, test=False, copy=False):
    root = ET.fromstring(payload)
    def field(path):
        el = root.find("./" + "/".join("{*}" + k for k in path.split("/")))
        return el.text if el is not None and el.text else ""
    if field("Main/PrintMark") != "Y":
        raise ValueError("載具／捐贈發票不提供一般紙本列印")
    buyer, seller = field("Main/Buyer/Identifier"), field("Main/Seller/Identifier")
    company = buyer != "0000000000"
    if layout not in ("thermal","a4") or (layout=="a4" and not(company and config.get("a4Eligible"))):
        raise ValueError("此交易未啟用格式二")
    font=config.get("fontFile","C:/Windows/Fonts/msjh.ttc")
    if "POS-TW" not in pdfmetrics.getRegisteredFontNames():
        pdfmetrics.registerFont(TTFont("POS-TW",font,subfontIndex=0))
        pdfmetrics.registerFont(TTFont("POS-Bold",config.get("boldFontFile","C:/Windows/Fonts/msjhbd.ttc"),subfontIndex=0))
    number,date,clock,random=[field("Main/"+k) for k in ("InvoiceNumber","InvoiceDate","InvoiceTime","RandomNumber")]
    roc=int(date[:4])-1911
    month=int(date[4:6])
    end=month+(month%2)
    date_iso=f"{date[:4]}-{date[4:6]}-{date[6:]}"
    net,tax,total=[int(field("Amount/"+k)) for k in ("SalesAmount","TaxAmount","TotalAmount")]
    if field("Amount/TaxType")!="1":raise ValueError("本版面限應稅品項")
    items=[[e.findtext("{*}"+k) for k in ("Description","Quantity","UnitPrice","Amount")] for e in root.findall("./{*}Details/{*}ProductItem")]
    out=BytesIO()
    def wrap(value, width, size):
        lines=[""]
        for ch in str(value):
            if lines[-1] and pdfmetrics.stringWidth(lines[-1]+ch,"POS-TW",size)>width*mm:lines.append("")
            lines[-1]+=ch
        return lines
    itemrows=[(wrap(n,50 if layout=="thermal" else 77,8 if layout=="thermal" else 10),q,p,a) for n,q,p,a in items]
    h=297 if layout=="a4" else 106+sum(5+4*len(lines) for lines,*_ in itemrows)+(7 if company else 0)
    w=210 if layout=="a4" else 57
    c=Canvas(out,pagesize=(w*mm,h*mm))
    c.setTitle(("測試 " if test else "")+number+(" 補印" if copy else ""))
    def draw(x,y,text,size=10,align="left",bold=False):
        c.setFont("POS-Bold" if bold else "POS-TW",size)
        {"left":c.drawString,"right":c.drawRightString,"center":c.drawCentredString}[align](x*mm,(h-y)*mm,str(text))
    title="電子發票證明聯"+(" 補印" if copy else "")
    fmt=config.get("businessFormat","")
    if company and not fmt:raise ValueError("缺少營業人申報格式")
    if layout=="thermal":
        key=bytes.fromhex(config["qrKeyHex"])
        if len(key)!=16:raise ValueError("發票 QR Code 金鑰長度不符")
        cipher=Cipher(algorithms.AES(key),modes.CBC(b64decode("Dt8lyToo17X/XkXaQvihuA=="))).encryptor()
        encrypted=b64encode(cipher.update((number+random).encode("ascii")+bytes([2,2]))+cipher.finalize()).decode()
        fixed=f"{number}{roc:03}{date[4:]}{random}{net if company else 0:08X}{total:08X}{buyer if company else '00000000'}{seller}{encrypted}"
        # Limit to complete line items; the fixed item counts tell the scanner how many are present.
        chosen=[]
        for name,qty,price,_ in items:
            fragment=":"+name.replace(":","：")+":"+qty+":"+price
            if len(("".join(chosen)+fragment).encode())>90:break
            chosen.append(fragment)
        left=f"{fixed}:**********:{len(chosen)}:{len(items)}:1"
        right="**"+"".join(chosen)
        if config.get("thermalProfile") == "Q90EC":
            from thermal_q90ec import render_q90ec
            return render_q90ec(test=test, field=field, title=title,
                                period=f"{roc}年{end-1:02}－{end:02}月",
                                date_time=date_iso+" "+clock, number=number,
                                code39=f"{roc:03}{end:02}"+number+random, left=left, right=right,
                                fmt=fmt, items=items, net=net, tax=tax, total=total)
        draw(28.5,6,("測試・" if test else "")+field("Main/Seller/Name")[:15],10,"center",True)
        draw(28.5,14,title,16,"center",True)
        draw(28.5,22,f"{roc}年{end-1:02}－{end:02}月",16,"center",True)
        draw(28.5,30,number[:2]+"-"+number[2:],17,"center",True)
        draw(3,36,date_iso+" "+clock,9);draw(3,42,"隨機碼 "+random,9);draw(54,42,"總計 "+str(total),9,"right")
        draw(3,48,"賣方 "+seller,8)
        if company:draw(54,48,"買方 "+buyer,8,"right");draw(3,53,"格式 "+fmt,8)
        dot = 72 / 203
        bar = Standard39(f"{roc:03}{end:02}"+number+random, barWidth=1.125*dot, ratio=2.8,
                         barHeight=6*mm, checksum=False, quiet=False)
        origin = round((w*mm-bar.width)/(2*dot))*dot
        bar.drawOn(c, origin, (h-61)*mm)
        for x,value in ((6,left),(33,right)):
            qr=qrcode.QRCode(version=6,error_correction=qrcode.constants.ERROR_CORRECT_L,border=0)
            qr.add_data(value.encode());qr.make(fit=True)
            matrix=qr.get_matrix();step=17.5*mm/len(matrix)
            path=c.beginPath()
            for i,row in enumerate(matrix):
                for j,bit in enumerate(row):
                    if bit:path.rect(x*mm+j*step,(h-83)*mm+(len(row)-1-i)*step,step,step)
            c.drawPath(path,fill=1,stroke=0)
        y=95;draw(3,y,"交易明細",10,bold=True)
        for lines,qty,price,amount in itemrows:
            for line in lines:y+=4;draw(3,y,line,8)
            y+=5;draw(3,y,f"{qty} × {price}",8);draw(54,y,amount+" TX",8,"right")
        y+=6;draw(3,y,"總計 "+str(total),9)
        if company:draw(3,y+5,f"應稅銷售額 {net}　稅額 {tax}",8)
    else:
        def header():
            draw(105,20,title,20,"center",True)
            draw(15,33,"交易日期 "+date_iso)
            draw(15,42,"發票號碼 "+number)
            draw(15,51,"買方 "+field("Main/Buyer/Name")[:32]);draw(15,58,"統一編號 "+buyer)
            draw(15,65,"地址 "+field("Main/Buyer/Address"));draw(136,58,"格式 "+fmt);draw(136,65,"隨機碼 "+random)
            for x,t in [(15,"品名"),(108,"數量"),(134,"單價"),(161,"金額"),(181,"備註")]:draw(x,77,t,bold=True)
            c.line(15*mm,(h-80)*mm,195*mm,(h-80)*mm)
            if test:draw(193,17,"測試用",10,"right")
        header();y=88
        for lines,qty,price,amount in itemrows:
            for idx,line in enumerate(lines):
                if y>260:c.showPage();header();y=88
                draw(15,y,line)
                if idx==0:
                    draw(118,y,qty,10,"right");draw(152,y,price,10,"right");draw(175,y,amount,10,"right")
                y+=6
        if y>207:c.showPage();header();y=88
        y+=7
        for text in ("賣方　"+field("Main/Seller/Name"),"統一編號　"+seller,"地址　"+field("Main/Seller/Address"),f"銷售額　{net}","課稅別　應稅",f"營業稅　{tax}",f"總計新臺幣　{total} 元"):
            for line in wrap(text,176,10):draw(15,y,line);y+=7
    c.showPage();c.save()
    return out.getvalue()
