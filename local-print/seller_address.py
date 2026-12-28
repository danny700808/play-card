"""Structured Shopee seller delivery. No carrier PDF, tracking, or printer access."""
import hashlib
import io
import re
import unicodedata

from packing_footer import FONT, MM, font, validate as validate_footer, wrap
from packing_sheet import prepend, validate as validate_sheet
from pypdf import PdfReader
import pypdfium2 as pdfium
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfgen import canvas
import zxingcpp

PROFILE = 'shopee-address-v1'
FIELDS = {'recipient': '姓名', 'phone': '電話', 'address': '地址'}
MASK = re.compile(r'[*＊●•○〇◯■□…⋯？?�█✱✳Ｏｏ]|[xXｘＸ]{2,}|未提供|待確認|已隱藏|已遮蔽|不提供|未知')


def validate(options):
    if (options.get('printProfile') != PROFILE or options.get('shippingMethod') != 'seller-home'
            or options.get('channel') != '蝦皮' or options.get('tracking', '') != ''
            or 'pdfBase64' in options or 'packingFooter' not in options
            or not isinstance(options.get('orderKey'), str)
            or not re.fullmatch(r'EasyStore:[0-9]{1,30}', options['orderKey'])
            or not isinstance(options.get('orderNo'), str)
            or not re.fullmatch(r'[A-Z0-9]{14}', options['orderNo'])):
        raise ValueError('賣家宅配僅接受蝦皮訂單的收件資料，請重新核對物流方式。')
    values = options.get('sellerAddress')
    if not isinstance(values, dict) or not {'recipient', 'address'} <= values.keys() <= FIELDS.keys():
        raise ValueError('賣家宅配需要收件姓名及地址，電話可省略。')
    cleaned = {}
    for key, limit in (('recipient', 100), ('phone', 50), ('address', 240)):
        value = values.get(key, '')
        if key == 'phone' and value == '':
            continue
        if (not isinstance(value, str) or not value.strip() or len(value) > limit
                or not value.replace('\u3000', ' ').isprintable()
                or MASK.search(value) or options['orderNo'] in value.upper()):
            raise ValueError('賣家宅配' + FIELDS[key] + '缺漏、遮碼或格式不正確，尚未送印。')
        cleaned[key] = ' '.join(value.split())
    if not re.search(r'[^\W\d_]', cleaned['recipient']) or cleaned['recipient'] in ('無', '匿名', '保密'):
        raise ValueError('賣家宅配姓名不完整，尚未送印。')
    phone = re.sub(r'[ ()-]', '', unicodedata.normalize('NFKC', cleaned.get('phone', '')))
    if 'phone' in cleaned and not re.fullmatch(r'(?:0|\+?886)[2-9][0-9]{7,9}(?:(?:#|轉|分機|ext\.?)[0-9]{1,10})?', phone, re.I):
        raise ValueError('賣家宅配電話不完整，尚未送印。')
    if len(cleaned['address']) < 8 or not re.search(r'[\u3400-\u9fff]', cleaned['address']):
        raise ValueError('賣家宅配地址不完整，尚未送印。')
    return cleaned


def build_pdf(address):
    font()
    title = '賣家宅配'
    fields = [(label, address[k]) for k, label in FIELDS.items() if k in address]
    expected = title + ''.join(label + value for label, value in fields)
    glyphs = pdfmetrics.getFont(FONT).face.charToGlyph
    if any(not glyphs.get(ord(c)) for c in expected):
        raise ValueError('賣家宅配資料含無法列印的字元，請先核對。')
    width, height = 100 * MM, 150 * MM
    margin = 7 * MM
    for size in (19, 18, 17, 16, 15, 14, 13, 12):
        sections = [(label, wrap(value, width - 2 * margin, size)) for label, value in fields]
        section_heights = [24 + len(lines) * size * 1.35 for _, lines in sections]
        gap = (height - 2 * margin - 48 - sum(section_heights)) / len(sections)
        if gap >= 6:
            break
    else:
        raise ValueError('賣家宅配資料過長，無法完整排入單張，尚未送印。')
    output = io.BytesIO()
    c = canvas.Canvas(output, pagesize=(width, height), invariant=1)
    c.setTitle(title)
    c.setFont(FONT, 25)
    c.drawCentredString(width / 2, height - margin - 25, title)
    y = height - margin - 39
    c.setLineWidth(1.5)
    c.line(margin, y, width - margin, y)
    c.setLineWidth(.6)
    y -= 9
    for i, (label, lines) in enumerate(sections):
        y -= gap / 2
        c.setFont(FONT, 12)
        c.drawString(margin, y - 12, label)
        y -= 24
        c.setFont(FONT, size)
        for line in lines:
            c.drawString(margin, y - size, line)
            y -= size * 1.35
        y -= gap / 2
        if i < len(sections) - 1:
            c.line(margin, y, width - margin, y)
    c.showPage()
    c.save()
    raw = output.getvalue()
    reader = PdfReader(io.BytesIO(raw))
    if (len(reader.pages) != 1 or reader.pages[0].rotation
            or ''.join(reader.pages[0].extract_text().split()) != ''.join(expected.split())):
        raise ValueError('賣家宅配收件文字核對失敗，尚未送印。')
    return raw


def prepare_seller(job, options):
    address = validate(options)
    footer = validate_footer(options['packingFooter'], options['channel'])
    if footer['orderNo'] != options['orderNo'] or (job / 'source.pdf').exists():
        raise ValueError('賣家宅配單據與訂單不一致，尚未送印。')
    sheet = validate_sheet(options['packingSheet'], footer) if 'packingSheet' in options else None
    if sheet and (sheet['channel'] != '蝦皮' or sheet['tracking']
                  or sheet['recipient'] and sheet['recipient'] != address['recipient']):
        raise ValueError('包貨明細與賣家宅配資料不一致，尚未送印。')
    raw = build_pdf(address)
    with pdfium.PdfDocument(raw) as document:
        page = document[0]
        if any(abs(pt / MM - mm) > .1 for pt, mm in zip(page.get_size(), (100, 150))):
            raise ValueError('賣家宅配紙張尺寸錯誤，尚未送印。')
        bmp = page.render(scale=203/72)
        try:
            image = bmp.to_pil().convert('L')
            pixels = image.point(lambda p: 0 if p < 160 else 255)
            bounds = pixels.point(lambda p: 255 - p).getbbox()
            if (not bounds or min(bounds[0], bounds[1], image.width - bounds[2], image.height - bounds[3]) < 20
                    or zxingcpp.read_barcodes(image) or zxingcpp.read_barcodes(pixels)):
                raise ValueError('賣家宅配標籤內容或邊界異常，尚未送印。')
            pixels.convert('RGB').save(job/'label-1-print.png', dpi=(203, 203))
        finally:
            bmp.close()
    (job/'labels.pdf').write_bytes(raw)
    identity = '\0'.join((PROFILE, options['orderKey'], options['orderNo']))
    result = {'pages': 1, 'paper': '100x150', 'paperMm': [100, 150], 'dpi': 203, 'barcodeCount': 0,
              'printProfile': PROFILE, 'layoutVersion': PROFILE,
              'labelIdentity': hashlib.sha256(identity.encode()).hexdigest()}
    return prepend(job, result, sheet) if sheet else result
