"""Validate an allocation table copied/exported from BTB004W before issuing F0401."""
import csv
import re
from pathlib import Path
from xml.etree import ElementTree as ET


class TrackError(ValueError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def load_ranges(path, seller, period, environment):
    """Use explicit environment, BAN and period. Keep eight-digit endpoints as text."""
    ranges = []
    try:
        with Path(path).open(encoding="utf-8-sig", newline="") as fp:
            for row in csv.DictReader(fp):
                if (row["環境"], row["營業人統編"], row["發票期別"], row["發票類別"], row["狀態"]) != (
                        environment, seller, period, "一般稅額計算", "已配號"):
                    raise TrackError("source", "配號表的環境、統編、期別、類別或狀態不符")
                prefix, start, end = (row[k] for k in ("發票字軌名稱", "發票起號", "發票訖號"))
                if (not re.fullmatch("[A-Z]{2}", prefix) or
                        not all(re.fullmatch("[0-9]{8}", v) for v in (start, end)) or
                        not re.fullmatch("[1-9][0-9]*", row["已配本數"]) or
                        int(end) - int(start) + 1 != int(row["已配本數"]) * 50):
                    raise TrackError("format", "配號表字軌、起訖號碼或本數不符")
                ranges.append((prefix, int(start), int(end)))
    except (OSError, UnicodeError, KeyError, TypeError, csv.Error) as exc:
        raise TrackError("source", "無法讀取配號表，請核對 BTB004W 配號資料") from exc
    if not ranges:
        raise TrackError("source", "配號表沒有已配號區間")
    ranges.sort()
    for prev, curr in zip(ranges, ranges[1:]):
        if prev[0] == curr[0] and prev[2] >= curr[1]:
            raise TrackError("overlap", "配號表區間重複，請核對來源")
    return tuple(ranges)


def check_range(worker, today):
    if worker.period != f"{today.year:04d}{(today.month + 1)//2:02d}":
        raise TrackError("period", "發票字軌非當期，請核對期別")
    if not (isinstance(worker.prefix, str) and re.fullmatch("[A-Z]{2}", worker.prefix)
            and type(worker.first) is int and type(worker.last) is int
            and 0 <= worker.first <= worker.last <= 99999999):
        raise TrackError("format", "字軌或起訖號碼不正確")
    if not any(prefix == worker.prefix and start <= worker.first <= worker.last <= end
               for prefix, start, end in worker.ranges):
        raise TrackError("scope", "開票號段不在同一筆已配字軌內，請核對配號")


def check_issue(worker, key, number, date, payload, today):
    check_range(worker, today)
    if not (isinstance(number, str) and re.fullmatch(r"[A-Z]{2}[0-9]{8}", number)
            and number[:2] == worker.prefix and worker.first <= int(number[2:]) <= worker.last):
        raise TrackError("scope", "發票號碼不在本機獲配範圍內")
    try:
        root = ET.fromstring(payload)
        main = root.find("./{*}Main")
        if not (main is not None and main.findtext("{*}InvoiceNumber") == number
                and main.findtext("{*}Seller/{*}Identifier") == worker.seller["Identifier"]
                and main.findtext("{*}InvoiceDate") == date
                and date[:4] == worker.period[:4]
                and date[4:6] in (f"{int(worker.period[-2:])*2-1:02}", f"{int(worker.period[-2:])*2:02}")
                and main.findtext("{*}InvoiceType") == "07"):
            raise TrackError("payload", "開票檔與配號、賣方或發票類別不符")
    except (ET.ParseError, TypeError, AttributeError) as exc:
        raise TrackError("payload", "無法核對開票檔與配號") from exc
    if worker.sql.execute("SELECT 1 FROM outbox WHERE number=? AND kind='F0401' AND id<>?",
                          (number, key)).fetchone():
        raise TrackError("duplicate", "本機已使用此發票號碼，請核對原單")
    if worker.sql.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='blank_numbers'").fetchone():
        if worker.sql.execute("SELECT 1 FROM blank_numbers WHERE number=?", (number,)).fetchone():
            raise TrackError("blank", "此號碼已申報空白字軌，請核對配號")


def ensure_unused(exists):
    if exists:
        raise TrackError("duplicate", "發票號碼已由本店或其他櫃台使用，請核對配號")
