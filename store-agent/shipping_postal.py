"""Postal address labels only. No tracking/barcode or platform shipment mutation."""
import hashlib
import io
import json
import re
from pathlib import Path
from reportlab.pdfgen import canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from pypdf import PdfReader, PdfWriter

MM = 72/25.4
PROFILE = 'postal-address-v1'
FONT = 'YouziPostal'
SENDER = ('柚子樂器／黃銘廷', '420 台中市豐原區圓環東路347號', '0952-010-015')


def clean(value):
    return ' '.join(str(value or '').split())


def postal_binding(row):
    return hashlib.sha256(json.dumps({k:row.get(k) for k in ('key','orderNo','recipient','phone','address','items')},
        ensure_ascii=False, sort_keys=True).encode()).hexdigest()


def build(row):
    vendor = row.get('platform')=='MOMO' and row.get('channel')=='MOMO' and row.get('documentType')=='momo-address-v1' and row.get('shippingMethod')=='vendor'
    if vendor:
        if not re.fullmatch(r'MOMO:'+re.escape(clean(row.get('orderNo')))+r':[0-9]{1,6}(?:,[0-9]{1,6}){0,99}',row['key']) or re.search(r'[＊*○◯●]',clean(row['recipient'])+clean(row['address'])):
            raise ValueError('請核對 momo 收件地址。')
    elif not row.get('key','').startswith('EasyStore:') or row.get('channel') not in ('官網','LINE'):
        raise ValueError('郵局標籤來源不符。')
    if (not vendor and row.get('shippingMethod') != 'postal') or row.get('tracking') or row.get('stage') != 'pending':
        raise ValueError('此訂單不能建立郵局寄件標籤。')
    for field in (('recipient','address','orderNo') if vendor else ('recipient','phone','address','orderNo')):
        if not clean(row.get(field)):
            raise ValueError('郵局標籤缺少收件人、電話、地址或訂單編號。')
    if not row.get('items'):
        raise ValueError('郵局標籤缺少商品明細。')
    if FONT not in pdfmetrics.getRegisteredFontNames():
        pdfmetrics.registerFont(TTFont(FONT, str(Path('C:/Windows/Fonts/msjh.ttc')), subfontIndex=0))
    output = io.BytesIO()
    c = canvas.Canvas(output, pagesize=(100*MM,150*MM), invariant=1)

    def page():
        # Keep the feed direction and PDF page size required by the label helper.
        c.translate(100*MM, 0)
        c.rotate(90)
        c.setLineWidth(.6)

    def put(x, y, text, size=10):
        c.setFont(FONT, size)
        c.drawString(x*MM, (100-y)*MM, text)

    def rule(y):
        c.line(4*MM, (100-y)*MM, 146*MM, (100-y)*MM)

    def check(x, y, text, checked=False):
        c.rect(x*MM, (100-y)*MM, 3*MM, 3*MM)
        if checked:
            c.saveState()
            c.setLineWidth(1.2)
            c.line((x+.5)*MM, (100-y+1.5)*MM, (x+1.2)*MM, (100-y+.6)*MM)
            c.line((x+1.2)*MM, (100-y+.6)*MM, (x+2.6)*MM, (100-y+2.5)*MM)
            c.restoreState()
        put(x+4.5, y, text, 8)

    def postcode(x, y, address):
        match = re.match(r'^(\d{3}(?:-?\d{2,3})?)(?!\d)', address)
        digits = match[1].replace('-', '') if match else ''
        for i in range(6):
            left = x + i*4.8 + (1.8 if i >= 3 else 0)
            c.rect(left*MM, (99-y)*MM, 4.8*MM, 5.5*MM)
            if i < len(digits):
                put(left+1.2, y, digits[i], 10)
        return address[match.end():].strip() if match else address

    def wrap(text, width, size):
        line = ''
        for char in clean(text):
            if line and pdfmetrics.stringWidth(line+char, FONT, size) > width*MM:
                yield line
                line = ''
            line += char
        if line:
            yield line

    page()
    title = (clean(row.get('carrier')) or '郵局')+'寄件單' if vendor else '郵局寄件標籤'
    put(4, 6, title, 10)
    put(92, 6, '訂單：'+clean(row['orderNo']), 9)
    rule(8)
    put(4, 16, '寄件人：'+SENDER[0], 11)
    postcode(54, 16, SENDER[1])
    put(4, 22, '地址：'+SENDER[1], 9)
    put(4, 28, '電話：'+SENDER[2])
    postal_carrier = not vendor or not clean(row.get('carrier')) or '郵' in row['carrier']
    if postal_carrier:
        put(94, 15, '特約戶編號：____________', 8)
        check(94, 22, '報值')
        check(113, 22, '保價')
        put(94, 28, '金額：________________', 8)
    rule(31)
    put(35, 39, '收件人：')
    address = postcode(55, 39, clean(row['address']))
    recipient_lines = list(wrap('地址：'+address, 109, 12))
    recipient_lines.extend(wrap('姓名：'+clean(row['recipient']), 109, 12))
    phone = clean(row.get('phone'))
    if vendor and re.fullmatch(r'[0-9]{7}', phone):
        phone = '0971191888 分機 '+phone
    phone_lines = list(wrap('收件人電話：'+(phone or '未提供'), 52, 10))
    if vendor:
        phone_lines.extend(wrap('本批明細：'+','.join(i['id'] for i in row['items']),52,10))
    items = []
    for item in row['items']:
        if not item.get('name') or type(item.get('quantity')) is not int or item['quantity'] < 1:
            raise ValueError('郵局標籤商品資料不完整。')
        label = ' '.join(filter(None, [clean(item['name']), clean(item.get('variant')),
                                       clean(item.get('sku')), '× '+str(item['quantity'])]))
        items.extend(wrap(label, 84, 9))
    pages = max((len(recipient_lines)+3)//4, (len(items)+2)//3, (len(phone_lines)+2)//3)
    for index in range(pages):
        if index:
            c.showPage()
            page()
            put(4, 15, title+' · 續頁', 13)
            put(4, 23, '訂單：'+clean(row['orderNo']), 11)
            rule(31)
            put(35, 39, '收件資料')
        for i,line in enumerate(recipient_lines[index*4:index*4+4]):
            put(35, 45+i*5.7, line, 12)
        rule(65)
        put(60, 70, '內裝物品／商品明細', 9)
        for i,line in enumerate(phone_lines[index*3:index*3+3]):
            put(4, 73+i*4.5, line)
        for i,line in enumerate(items[index*3:index*3+3]):
            put(60, 74+i*4.2, line, 9)
        rule(84)
        if postal_carrier:
            put(4, 90, '無法投遞處理方式', 9)
            check(32, 90, '退回寄件人（另付退回費）', checked=True)
            check(77, 90, '拋棄')
            check(91, 90, '改投（寄）（改寄另付資費）')
            put(4, 96, '改寄地址：________________________________', 8)
        put(102, 96, '託運單號由承運商提供' if vendor else '郵件條碼由郵局交寄時提供', 8)
    c.save()
    writer = PdfWriter(); writer.append(PdfReader(io.BytesIO(output.getvalue())))
    writer.add_metadata({'/YouziProfile':'momo-address-v1' if vendor else PROFILE, '/YouziOrderKey':row['key'],
                         '/YouziOrderNo':row['orderNo'], '/YouziPostalBinding':postal_binding(row)})
    result=io.BytesIO(); writer.write(result); return result.getvalue()
