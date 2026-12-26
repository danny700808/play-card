"""One original only. Never fall back to the default printer or the parcel printer."""
import re
from contextlib import contextmanager

QUEUE = "Youzi-Q90EC"
SHARE = r"\\YOUZI-2\Youzi-Q90EC"
REMOTE = r"\\YOUZI-2\Xprinter XP-Q90EC"


def verify_route(local, remote):
    for status, name, port in ((local, QUEUE, SHARE), (remote, REMOTE, "USB005")):
        if (status["pPrinterName"].lower() != name.lower() or
                status["pPortName"].lower() != port.lower() or
                status["pDriverName"] != "XP-58C" or status["Status"] != 0):
            raise ValueError("副機發票機 Q90EC 未就緒或路徑不符，請先核對佇列")


def raster_pages(pdf, number, gross, buyer):
    """Render native dots. No resizing, no ink outside the validated head width."""
    import numpy as np
    import pymupdf
    import zxingcpp

    if not re.fullmatch("[A-Z]{2}[0-9]{8}", number):
        raise ValueError("發票號碼不符")
    company = buyer != "0000000000"
    pages = []
    with pymupdf.open(stream=pdf, filetype="pdf") as doc:
        if len(doc) != (1 if company else 2) or "XP-Q90EC" not in doc.metadata["title"]:
            raise ValueError("發票頁數或機型版面不符")
        for idx, page in enumerate(doc):
            if page.rect.height > 7200 or abs(page.rect.width - 57*72/25.4) > .1:
                raise ValueError("發票頁面尺寸超出範圍")
            pix = page.get_pixmap(colorspace=pymupdf.csGRAY, dpi=203)
            a = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width)
            if (a[:, :36] < 128).any() or (a[:, 420:] < 128).any() or not (a < 128).any():
                raise ValueError("發票內容超出 384 點可印範圍或空白")
            mono = np.ascontiguousarray(np.where(a[:, 36:420] < 128, 0, 255).astype('uint8'))
            if idx == 0:
                marks = zxingcpp.read_barcodes(mono)
                bars = [m.bytes for m in marks if m.format == zxingcpp.BarcodeFormat.Code39]
                qrs = sorted([m.bytes for m in marks if m.format == zxingcpp.BarcodeFormat.QRCode])
                if (len(marks) != 3 or len(bars) != 1 or len(qrs) != 2 or not qrs[0].startswith(b"**")
                        or not qrs[1].startswith(number.encode()) or len(bars[0]) != 19
                        or bars[0][5:15] != number.encode() or bars[0][-4:] != qrs[1][17:21]
                        or qrs[1][29:37] != f"{gross:08X}".encode()
                        or qrs[1][37:45] != (buyer if company else "00000000").encode()):
                    raise ValueError("Q90EC 列印前三碼、金額或買方核對失敗")
            pages.append(np.packbits(mono == 0, axis=1).tobytes())
    return pages


def native_job(pages):
    # Same XP-58C 24-row stripes and paper advance as the measured Windows output.
    block = 48 * 24
    data = bytearray()
    for pixels in pages:
        if not pixels or len(pixels) % 48:
            raise ValueError("感熱點陣資料不完整")
        data.extend(bytes.fromhex("1b401d55420218"))
        for off in range(0, len(pixels), block):
            if off:
                data.extend(b"\x1bJ\x18")
            data.extend(bytes.fromhex("1d76300030001800"))
            data.extend(pixels[off:off+block].ljust(block, b"\0"))
        data.extend(bytes.fromhex("1d531b721d54"))
    if not data:
        raise ValueError("沒有可送印的發票")
    return bytes(data)


@contextmanager
def printer():
    import win32print as spool
    handle = spool.OpenPrinter(QUEUE)
    try:
        remote = spool.OpenPrinter(SHARE)
        try:
            verify_route(spool.GetPrinter(handle, 2), spool.GetPrinter(remote, 2))
        finally:
            spool.ClosePrinter(remote)

        def submit(data):
            job = spool.StartDocPrinter(handle, 1, ("Youzi invoice", None, "RAW"))
            try:
                spool.StartPagePrinter(handle)
                if spool.WritePrinter(handle, data) != len(data):
                    raise OSError("列印資料未完整送達")
                spool.EndPagePrinter(handle)
                spool.EndDocPrinter(handle)
            except Exception:
                spool.AbortPrinter(handle)
                raise
            return job
        yield submit
    finally:
        spool.ClosePrinter(handle)
