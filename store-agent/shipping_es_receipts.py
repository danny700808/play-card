"""Keep failed print acknowledgements separate from the active packing queue.

An archive is not a fulfillment. Keep the original sync phase, plan, print
history and label intact. Only the exact receipt is retired, never a SKU.
"""
import json
import time

import requests


def ensure_archive(db):
    db.execute("""CREATE TABLE IF NOT EXISTS es_receipt_archive (
        receipt TEXT PRIMARY KEY, order_key TEXT NOT NULL, reason TEXT NOT NULL,
        archived INTEGER NOT NULL)""")


def archive(db, receipt, key, reason):
    if reason not in ("cancelled", "shipped", "operator"):
        raise ValueError("Unknown receipt disposition")
    ensure_archive(db)
    return db.execute("""INSERT OR IGNORE INTO es_receipt_archive
        SELECT receipt,order_key,?,? FROM es_print_sync
        WHERE receipt=? AND order_key=? AND phase<>'done'""",
        (reason, int(time.time()), receipt, key)).rowcount


def archived(db, receipt):
    return db.execute("SELECT 1 FROM es_receipt_archive WHERE receipt=?", (receipt,)).fetchone() is not None


def has_sync(db):
    return db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='es_print_sync'").fetchone()


def pending_receipts(w):
    with w.connect() as db:
        if not has_sync(db):
            return []
        return [json.loads(row["payload"]) for row in db.execute("""
            SELECT s.payload FROM es_print_sync s
            LEFT JOIN es_receipt_archive a ON a.receipt=s.receipt
            WHERE s.phase<>'done' AND a.receipt IS NULL ORDER BY s.rowid""")]


def dismissed_receipts(w):
    # Let an offline desk discard its stale retry copy even when another
    # workstation completed the sync. Do not broadcast customer information.
    with w.connect() as db:
        if not has_sync(db):
            return []
        return [r[0] for r in db.execute("""
            SELECT s.receipt FROM es_print_sync s LEFT JOIN es_receipt_archive a
            ON a.receipt=s.receipt WHERE a.receipt IS NOT NULL OR s.phase='done'
            ORDER BY (a.receipt IS NOT NULL) DESC, s.rowid DESC LIMIT 1024""")]


def reconcile_receipts(w, fresh_rows):
    """Use fresh GETs only, before terminal orders are filtered from the desk.

    The normal cursor no longer includes many previously printed orders.
    Recheck a bounded rotation of those exceptions. A timeout, omission,
    partial fulfillment or the passage of time alone cannot close a receipt.
    """
    outstanding = pending_receipts(w)
    if not outstanding:
        return set()
    observed = {r["key"]: r for r in fresh_rows}
    missing = sorted({p["key"] for p in outstanding} - observed.keys())
    if missing:
        start = getattr(w, "_receipt_cursor", 0) % len(missing)
        for offset, key in enumerate((missing[start:] + missing[:start])[:3], 1):
            w._receipt_cursor = start + offset
            try:
                observed[key] = w.fresh_es(key)
            except (requests.RequestException, TimeoutError):
                # One unavailable store must not stall all channels for three
                # consecutive timeouts. The next refresh resumes at the next key.
                break
            except Exception:
                # Retain the retry. Never log raw platform errors or customer data.
                continue
    terminal = set()
    with w.lock, w.connect() as db:
        for p in outstanding:
            row = observed.get(p["key"]) or {}
            if (row.get("key") != p["key"] or row.get("channel") != "官網"
                    or row.get("orderNo") != p["orderNo"]
                    or row.get("stage") not in ("cancelled", "shipped")):
                continue
            if archive(db, p["receipt"], p["key"], row["stage"]):
                terminal.add(p["key"])
    return terminal
