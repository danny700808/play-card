"""57 mm XP-Q90EC counter layout. One PDF page per paper slip."""
from io import BytesIO

import qrcode
from reportlab.graphics.barcode.code39 import Standard39
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfgen.canvas import Canvas


DOT = 72 / 203
WIDTH = 57 * mm
FACE = 90 * mm
LEFT, RIGHT = 44, 412  # printable band is [36, 420) at 203 dpi
CENTER = 228
QR_TOP = 520
MODULE = 4
BAR_TOP, BAR_BOTTOM = 452, 500


def _symbols(c, height, code39, left, right):
    bar = Standard39(code39, barWidth=DOT, ratio=3, gap=2*DOT,
                     barHeight=(BAR_BOTTOM-BAR_TOP)*DOT, checksum=False, quiet=False)
    x = round((WIDTH-bar.width)/(2*DOT))
    if x < LEFT:
        raise ValueError("一維條碼超出感熱機可印範圍")
    bar.drawOn(c, x*DOT, height-BAR_BOTTOM*DOT)
    # Version 6 uses 41 modules. A shared top edge and integral pitch keep both
    # symbols identical in size even when the item list is short.
    for x, value in ((44, left), (248, right)):
        qr = qrcode.QRCode(version=6, error_correction=qrcode.constants.ERROR_CORRECT_L, border=0)
        qr.add_data(value.encode("utf-8"))
        qr.make(fit=False)
        path = c.beginPath()
        for i, row in enumerate(qr.get_matrix()):
            start = None
            for j, bit in enumerate(row + [False]):
                if bit and start is None:
                    start = j
                if not bit and start is not None:
                    path.rect((x+start*MODULE)*DOT, height-(QR_TOP+(i+1)*MODULE)*DOT,
                              (j-start)*MODULE*DOT, MODULE*DOT)
                    start = None
        c.drawPath(path, fill=1, stroke=0)


def render_q90ec(*, test, field, title, period, date_time, number, code39, left, right,
                fmt, items, net, tax, total, brief=False):
    buyer = field("Main/Buyer/Identifier")
    company = buyer != "0000000000"
    if company and brief:
        raise ValueError("有買方統編的證明聯須接續列印明細")
    if field("Main/PrintMark") != "Y" or field("Main/DonateMark") == "1" or field("Main/CarrierType"):
        raise ValueError("載具／捐贈發票不提供一般紙本列印")
    if not buyer or not items or (company and not fmt):
        raise ValueError("缺少買方、明細或申報格式")

    def wrap(value, limit, size=9):
        line = ""
        for ch in value:
            if line and pdfmetrics.stringWidth(line+ch, "POS-TW", size) > limit*DOT:
                yield line
                line = ""
            line += ch
        yield line

    # For the separate slip, reserve room for the printer head-to-cut distance.
    rows = []
    y = 744 if company else 148
    rows.append((y, "交易明細", 10, True))
    for name, qty, price, amount in items:
        for line in wrap(name, RIGHT-LEFT):
            y += 32
            rows.append((y, line, 9, False))
        cost = f"{qty} × {price}"
        amount = str(amount)+" TX"
        if pdfmetrics.stringWidth(cost+"  "+amount, "POS-TW", 9) > (RIGHT-LEFT)*DOT:
            for line in wrap(cost, RIGHT-LEFT):
                y += 32
                rows.append((y, line, 9, False))
            cost = ""
        y += 34
        rows.append((y, cost, 9, False, amount))
    y += 40
    rows.append((y, "總計 "+str(total), 10, True))
    if company:
        for line in wrap(f"應稅銷售額 {net}　稅額 {tax}", RIGHT-LEFT):
            y += 34
            rows.append((y, line, 9, False))
    detail_height = (y+52)*DOT
    height = detail_height if company else FACE
    out = BytesIO()
    c = Canvas(out, pagesize=(WIDTH, height))
    c.setTitle(("測試 " if test else "")+f"{number} {title} · XP-Q90EC")

    def text(x, baseline, value, size, align="left", bold=False, limit=RIGHT-LEFT):
        font = "POS-Bold" if bold else "POS-TW"
        length = pdfmetrics.stringWidth(value, font, size)
        c.saveState()
        c.translate(x*DOT, height-baseline*DOT)
        c.scale(min(1, limit*DOT/max(length, 0.01)), 1)
        c.setFont(font, size)
        {"center": c.drawCentredString, "left": c.drawString,
         "right": c.drawRightString}[align](0, 0, value)
        c.restoreState()

    text(CENTER, 141, ("測試・" if test else "")+field("Main/Seller/Name")[:15], 10, "center", True)
    text(CENTER, 196, title, 17.5, "center", True)
    text(CENTER, 250, period, 17.5, "center", True)
    text(CENTER, 306, number[:2]+"-"+number[2:], 19, "center", True)
    text(LEFT, 341, date_time, 9.5)
    text(LEFT, 373, "隨機碼 "+field("Main/RandomNumber"), 9.5, limit=162)
    text(RIGHT, 373, "總計 "+str(total), 9.5, "right", limit=196)
    text(LEFT, 406 if company else 411, "賣方 "+field("Main/Seller/Identifier"), 9, limit=178)
    if company:
        text(RIGHT, 406, "買方 "+buyer, 9, "right", limit=178)
        text(LEFT, 438, "格式 "+fmt, 9)
    _symbols(c, height, code39, left, right)
    if not brief:
        if not company:
            c.showPage()
            height = detail_height
            c.setPageSize((WIDTH, height))
        for baseline, value, size, bold, *amount in rows:
            text(LEFT, baseline, value, size, bold=bold)
            if amount:
                text(RIGHT, baseline, amount[0], size, "right")
    c.showPage()
    c.save()
    return out.getvalue()
