"""Reconcile a day's archived Turnkey uploads against both official receipt types."""
import argparse
import json
from collections import Counter
from datetime import date
from pathlib import Path
from xml.etree import ElementTree as ET


def reconcile(root, day):
    receipts = root / "Unpack/BAK"
    results = {p.stem: p for p in (receipts / "ProcessResult").rglob("*.ProcessResult") if day in p.stem}
    summaries = {}
    for path in (receipts / "SummaryResult").rglob("*.SummaryResult"):
        for entry in ET.parse(path).findall(".//{*}DetailList/{*}Message"):
            token = entry.findtext("./{*}Info/{*}Id", "")
            if day in token:
                summaries[token] = entry
    rows = []
    for category in ("B2SSTORAGE", "B2PMESSAGE"):
        folder = root / "SendFile" / category / "BAK" / day
        for path in sorted(folder.rglob("*")):
            if not path.is_file():
                continue
            parts = path.name.rsplit("_", 2)
            if len(parts) != 3 or not parts[2].isdigit():
                continue
            token, count = parts[1], int(parts[2])
            process = ET.parse(results[token]) if token in results else None
            summary = summaries.get(token)
            code = process.findtext(".//{*}Result/{*}Info/{*}Code") if process is not None else None
            declared = process.findtext(".//{*}Result/{*}Info/{*}Parameter0") if process is not None else None
            matched = process is not None and process.findtext(".//{*}MessageInfo/{*}Id") == token
            confirmed = matched and code == "00000" and declared == str(count)
            status = "待逐批回執" if process is None else ("待日彙總" if confirmed else "逐批回執需核對")
            if summary is not None and confirmed:
                counts = [summary.findtext("./{*}ResultType/{*}"+key+"/{*}ResultDetailType/{*}Count") for key in ("Total","Good","Failed")]
                status = "雙回執相符" if counts == [str(count),str(count),"0"] else "日彙總筆數需核對"
            rows.append(dict(batch=token, count=count, processCode=code, status=status))
    return rows


def unmatched_local(root, db, day):
    """Identify exact locally reserved XML documents absent from the signed upload archive."""
    expected = db.execute("SELECT kind, payload FROM outbox WHERE date=?", (day,)).fetchall()
    if not expected:
        return 0
    def signature(node):
        return tuple((el.tag,el.text or "") for el in node.iter() if len(el)==0)
    sent = Counter()
    folder = root / "Pack/B2SSTORAGE/BAK"
    sent_folder = root / "SendFile/B2SSTORAGE/BAK"
    # A late transmission can belong to a prior-day checkout.
    for archive in sorted(folder.glob("[0-9]*")):
        if archive.name < day:
            continue
        for path in archive.rglob("*"):
            if not path.is_file() or not (sent_folder/path.relative_to(folder)).is_file():
                continue
            content = path.read_bytes().strip()
            if content.startswith(b"<?xml"):
                content = content.split(b"?>",1)[1]
            for item in ET.fromstring(b"<batch>"+content+b"</batch>"):
                sent[signature(item)] += 1
    missing = 0
    for _, payload in expected:
        key = signature(ET.fromstring(payload))
        if sent[key]:
            sent[key] -= 1
        else:
            missing += 1
    return missing


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=Path)
    parser.add_argument("--day", default=date.today().strftime("%Y%m%d"))
    args = parser.parse_args()
    print(json.dumps(reconcile(args.root,args.day),ensure_ascii=False,indent=2))
