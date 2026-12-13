"""Private first-page previews. Original platform documents remain unchanged."""
import hashlib
import io
import json
import threading

_render_lock = threading.Lock()  # PDFium is not thread safe.


def _trim_preview_margin(image):
    """Zoom the screen preview only, retaining all nonwhite marks and padding."""
    from PIL import Image, ImageChops
    rgb = image.convert("RGB")
    background = Image.new("RGB", rgb.size, "white")
    difference = ImageChops.difference(rgb, background)
    bounds = difference.getbbox()
    difference.close()
    background.close()
    if not bounds:
        return rgb
    padding = max(20, round(max(bounds[2] - bounds[0], bounds[3] - bounds[1]) * .04))
    left, top, right, bottom = bounds
    result = rgb.crop((max(0, left - padding), max(0, top - padding),
                       min(rgb.width, right + padding), min(rgb.height, bottom + padding)))
    rgb.close()
    return result


def print_pdf(content, data_dir, row):
    """Unlock a copy; validated CVS labels keep 1:1 content on 100 x 150 mm."""
    if row["platform"] != "MOMO":
        return None
    from shipping_core import CvsPrintError
    method = row.get("shippingMethod", "")
    cvs = method in ("seven", "family")
    settings_file = data_dir / "document-settings.json"
    if not settings_file.exists():
        if cvs:
            raise CvsPrintError("主機尚未設定 MOMO 原單解密密碼。")
        return None
    password = str(json.loads(settings_file.read_text(encoding="utf-8")).get("momoPdfPassword", ""))
    if not password:
        if cvs:
            raise CvsPrintError("主機尚未設定 MOMO 原單解密密碼。")
        return None
    try:
        import pypdfium2 as pdfium
        import pypdfium2.raw as raw
    except ImportError:
        if cvs:
            raise CvsPrintError("主機缺少讀取 MOMO 原單的 PDF 元件。")
        return None
    digest = hashlib.sha256(content + ("print-v2-cvs:" + method + ":" + password).encode()).hexdigest()
    target = data_dir / f"print-{digest}.pdf"
    with _render_lock:
        if target.is_file():
            return target.read_bytes()
        try:
            output = io.BytesIO()
            with pdfium.PdfDocument(content, password=password) as pdf:
                pdf.save(output, flags=raw.FPDF_REMOVE_SECURITY)
            result = output.getvalue()
            # Fail closed if the saved copy still requires a password.
            with pdfium.PdfDocument(result) as check:
                if not len(check):
                    if cvs:
                        raise CvsPrintError("MOMO 超商原單沒有可列印的頁面。")
                    return None
            if cvs:
                try:
                    from shipping_cvs_layout import normalize_cvs_pdf, LayoutError
                    from pypdf.errors import PdfReadError
                except ImportError:
                    raise CvsPrintError("主機缺少超商原單的版型或條碼核對元件。")
                try:
                    result, _ = normalize_cvs_pdf(result, method)
                except LayoutError as exc:
                    raise CvsPrintError(str(exc)) from exc
                except PdfReadError as exc:
                    raise CvsPrintError("MOMO 超商原單的 PDF 結構無法讀取。") from exc
        except pdfium.PdfiumError:
            if cvs:
                raise CvsPrintError("主機無法開啟 MOMO 超商原單，請核對原始 PDF 和解密密碼。")
            return None
        temporary = target.with_suffix(".tmp")
        temporary.write_bytes(result)
        temporary.replace(target)
        return result


def preview_pdf(content, data_dir, row):
    try:
        import pypdfium2 as pdfium
    except ImportError:
        return None
    normalized = row["platform"] == "MOMO" and row.get("shippingMethod") in ("seven", "family")
    if normalized:
        content = print_pdf(content, data_dir, row)
        if not content:
            return None
    settings_file = data_dir / "document-settings.json"
    settings = json.loads(settings_file.read_text(encoding="utf-8")) if settings_file.exists() else {}
    password = str(settings.get("momoPdfPassword", "")) if row["platform"] == "MOMO" and not normalized else ""
    # Verified Coupang HCT PDFs contain sideways text on a portrait page.
    # Only the on-screen preview is turned upright; printing uses the original PDF.
    rotation = 270 if row["platform"] == "Coupang" and row.get("carrierCode") == "TWL_HCT" else 0
    trim = False  # CVS preview now renders the exact prepared print PDF.
    digest = hashlib.sha256(content + f"preview-v3-cvs:{rotation}:{trim}:{password}".encode()).hexdigest()
    target = data_dir / f"preview-{digest}.png"
    with _render_lock:
        if target.is_file():
            return target.read_bytes()
        try:
            with pdfium.PdfDocument(content, password=password or None) as pdf:
                if not len(pdf):
                    return None
                page = pdf[0]
                width, height = page.get_size()
                scale = min(2, 1400 / max(width, height))
                bitmap = page.render(scale=scale, rotation=rotation)
                image = bitmap.to_pil()
                if trim:
                    cropped = _trim_preview_margin(image)
                    image.close()
                    image = cropped
                output = io.BytesIO()
                image.save(output, format="PNG")
                image.close()
                bitmap.close()
                page.close()
        except pdfium.PdfiumError:
            return None
        temporary = target.with_suffix(".tmp")
        temporary.write_bytes(output.getvalue())
        temporary.replace(target)
        return output.getvalue()
