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
    summary_groups = {}
    final_counts = {}
    ambiguous = set()
    directory = receipts / "SummaryResult"
    for path in sorted(directory.rglob("*.SummaryResult")):
        # Official file names group files by sender, recipient, routing codes and upload date.
        group, sep, suffix = path.stem.rpartition("_")
        if not sep or group.rsplit("_", 1)[-1] != day:
            continue
        if suffix.endswith("-Final"):
            raw = path.read_text(encoding="utf-8-sig").strip()
            value = int(raw) if raw.isascii() and raw.isdecimal() else None
            if group in final_counts and final_counts[group] != value:
                ambiguous.add(group)
            final_counts[group] = value
            continue
        for entry in ET.parse(path).findall(".//{*}DetailList/{*}Message"):
            token = entry.findtext("./{*}Info/{*}Id", "")
            if token in summary_groups:
                ambiguous.update((summary_groups[token], group))
            summaries[token] = entry
            summary_groups[token] = group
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
            if category == "B2PMESSAGE" and any(codeword in token.split("-") for codeword in ("E0401", "E0402")) and confirmed:
                status = "逐批回執相符（字軌檔免日彙總）"
            elif summary is not None and confirmed:
                counts = [summary.findtext("./{*}ResultType/{*}"+key+"/{*}ResultDetailType/{*}Count") for key in ("Total","Good","Failed")]
                status = "雙回執相符" if counts == [str(count),str(count),"0"] else "日彙總筆數需核對"
            rows.append(dict(batch=token, count=count, processCode=code, status=status))
    archived = {row["batch"]: row for row in rows}
    grouped = Counter()
    for token, group in summary_groups.items():
        if token in archived:
            grouped[group] += archived[token]["count"]
        else:
            ambiguous.add(group)
    for row in rows:
        group = summary_groups.get(row["batch"])
        if group is None or row["status"] != "雙回執相符":
            continue
        if group in ambiguous or (group in final_counts and final_counts[group] != grouped[group]):
            row["status"] = "日彙總總數需核對"
        elif group not in final_counts:
            row["status"] = "待日彙總總數檔"
    for group in sorted((set(final_counts) | ambiguous) - set(grouped)):
        if final_counts.get(group) != 0 or group in ambiguous:
            rows.append(dict(batch=group, count=0, processCode=None, status="日彙總缺少對應傳送資料需核對"))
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
