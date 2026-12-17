"""Offline regression tests for the installed inventory agent. No live credentials required."""
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import os
import subprocess
import sys
import unittest
from unittest.mock import MagicMock, Mock, patch

from pathlib import Path

if not (Path(__file__).parent / "lib" / "inventory_source.py").exists():
    raise unittest.SkipTest("These offline tests require the installed inventory adapter.")

import youzi_sync_agent as y


def iso_age(hours=0):
    return (datetime.now(timezone.utc) - timedelta(hours=hours)).isoformat()


def item():
    return {
        "status": "pending", "lastAttemptStatus": "error", "sku": "A", "productId": "pid",
        "updatedAt": iso_age(6), "lastAttemptAt": iso_age(1), "targetStock": 2, "_queueVersion": "rev-a",
        "_currentProduct": {"currentStock": 2, "internalSku": "A", "updatedAt": iso_age(6)},
        "results": {
            "MOMO": {"status": "NOT_RUN", "message": "", "success": False},
            "EasyStore": {"status": "SKIPPED_SAME_STOCK", "success": True},
            "Coupang": {"status": "SKIPPED_NOT_FOUND", "message": "Coupang 找不到 externalVendorSku=A", "success": False},
        },
    }


class QueueAndStockTests(unittest.TestCase):
    def test_amount_in_stock_has_priority_and_zero_is_a_real_value(self):
        read = y.INVENTORY_SOURCE.coupang_extract_current_stock
        self.assertEqual(read({"quantity": 9, "data": {"amountInStock": 0}}), 0)
        self.assertEqual(read({"data": {"amountInStock": "27"}}), 27)
        self.assertEqual(read({"data": {"stockQuantity": 1}}), 1)
        self.assertIsNone(read({"data": {}}))

    def collect(self, row, fresh=()):
        fs = Mock()
        fs.run_query_equal.return_value = [("queue-a", row)]
        deferred, versions = [], {}
        targets = y.get_pending_queue(fs, deferred=deferred, versions=versions, fresh_targets=fresh)
        fs.get_document.assert_not_called()
        return targets, deferred, versions

    def test_unmatched_kept_pending_and_no_duplicate_write(self):
        row = item()
        row["updatedAt"] = {"_seconds": int(y.time.time()) - 7200, "_nanoseconds": 44}
        self.assertEqual(self.collect(row), ([], ["queue-a"], {}))
        fs = Mock()
        y.update_queue_results(fs, {"items": [], "deferred": 1}, "test", {})
        fs.patch_document.assert_not_called()

    def test_negative_stock_matches_only_zero_and_recent_unchanged_event(self):
        row = item()
        row["targetStock"] = 0
        row["_currentProduct"]["currentStock"] = -1
        self.assertEqual(self.collect(row), ([], ["queue-a"], {}))
        self.assertEqual(row["_currentProduct"]["currentStock"], -1)
        for overrides in ({"updatedAt": iso_age()}, {"updatedAt": None}, {"currentStock": 1},
                          {"currentStock": None}, {"currentStock": ""}, {"currentStock": "-inf"},
                          {"currentStock": "-0.5"}, {"currentStock": "not a number"}):
            with self.subTest(overrides=overrides):
                changed = {**row["_currentProduct"], **overrides}
                self.assertFalse(y.defer_unmapped_stock(row, changed, "A", y.time.time()))
        self.assertEqual(len(self.collect(dict(row, targetStock=2))[0]), 1)
        fresh = self.collect(row, [{"productId": "pid"}])[0]
        self.assertEqual(y.merge_targets(fresh)[0]["targetStock"], 0)

    def test_rename_requires_receipt_for_the_current_attempt_and_sku(self):
        row = dict(item(), sku="legacy")
        self.assertEqual(len(self.collect(row)[0]), 1)
        fs = Mock()
        report = {"items": [{"queueId": "queue-a", "sku": "A", "targetStock": 2,
                              "success": False, "platforms": row["results"]}]}
        y.update_queue_results(fs, report, "job", {"queue-a": {"expectedQueueVersion": "rev-a"}})
        fields = fs.patch_document.call_args.args[1]
        self.assertNotIn("sku", fields)
        self.assertNotIn("attemptedSku", fields)
        self.assertNotIn("attemptedSku", row["results"]["Coupang"])
        self.assertEqual(fields["results"]["Coupang"]["attemptedSku"], "A")
        self.assertEqual(fields["results"]["Coupang"]["attemptedAt"], fields["lastAttemptAt"])
        self.assertEqual(fields["status"], "pending")
        row.update(fields)
        self.assertEqual(self.collect(row), ([], ["queue-a"], {}))
        self.assertEqual(len(self.collect(row, [{"sku": "A"}])[0]), 1)
        self.assertEqual(len(self.collect(dict(row, updatedAt=iso_age()))[0]), 1)
        self.assertEqual(len(self.collect(dict(row, lastAttemptAt=iso_age(.1)))[0]), 1)
        for updates in ({"internalSku": "B"}, {"currentStock": 1}, {"updatedAt": iso_age()}, {"updatedAt": None}):
            with self.subTest(updates=updates):
                self.assertEqual(len(self.collect(dict(row, _currentProduct={**row["_currentProduct"], **updates}))[0]), 1)
        row["lastAttemptAt"] = row["results"]["Coupang"]["attemptedAt"] = iso_age(25)
        row["updatedAt"] = row["_currentProduct"]["updatedAt"] = iso_age(26)
        self.assertEqual(len(self.collect(row)[0]), 1)

    def test_child_output_utf8_does_not_modify_parent_environment(self):
        # Replace inventory execution with an isolated print-only Python child.
        child_run = subprocess.run
        def offline_child(command, **kwargs):
            self.assertIn("inventory_source.py", command[1])
            self.assertEqual(kwargs["env"]["PYTHONIOENCODING"], "utf-8")
            code = "import sys;print('三平台庫存已比對');print('異常待查', file=sys.stderr)"
            return child_run([sys.executable, "-B", "-c", code], **kwargs)
        logger = Mock()
        with patch.dict(os.environ, {"PYTHONIOENCODING": "ascii"}), \
                patch.object(y, "TEMP_DIR", MagicMock()), patch.object(y, "create_inventory_excel"), \
                patch.object(y, "build_inventory_temp_config"), patch.object(y.subprocess, "run", side_effect=offline_child):
            with self.assertRaisesRegex(RuntimeError, "沒有產生結果檔"):
                y.run_inventory_sync({}, [{"sku": "A"}], logger)
            self.assertEqual(os.environ["PYTHONIOENCODING"], "ascii")
        logger.write.assert_any_call("庫存程式｜三平台庫存已比對")
        logger.write.assert_any_call("庫存錯誤｜異常待查")

    def test_no_delay_on_new_event_or_expiry(self):
        for extra in ({"lastAttemptStatus": "pending"}, {"updatedAt": iso_age()},
                      {"lastAttemptAt": None}, {"lastAttemptAt": iso_age(-5)},
                      {"sku": "B"}, {"updatedAt": iso_age(28), "lastAttemptAt": iso_age(25),
                                     "_currentProduct": {"internalSku": "A", "currentStock": 2, "updatedAt": iso_age(27)}}):
            with self.subTest(extra=extra):
                row = dict(item(), **extra)
                self.assertEqual(len(self.collect(row)[0]), 1)
        for change in ({"currentStock": 0}, {"updatedAt": iso_age()}, {"updatedAt": "unknown"}):
            row = item()
            row["_currentProduct"].update(change)
            targets, deferred, versions = self.collect(row)
            self.assertEqual(targets[0]["targetStock"], change.get("currentStock", 2))
            self.assertFalse(deferred)
            self.assertEqual(versions["queue-a"], {"expectedQueueVersion": "rev-a"})
        for key in ({"sku": "a"}, {"productId": "pid"}):
            self.assertEqual(len(self.collect(item(), [key])[0]), 1)

    def test_network_error_not_classified_as_missing(self):
        for status, message in (("SKIPPED_NOT_FOUND", "timed out"), ("PARTIAL_ERROR", "429"),
                                ("NOT_RUN", "server unavailable"), ("ERROR", "")):
            row = item()
            row["results"]["Coupang"] = {"status": status, "message": message, "success": False}
            self.assertEqual(len(self.collect(row)[0]), 1)

    def test_pack_skus_keep_both_entries(self):
        row = item()
        row["_currentProduct"].update(onlinePackSku="A2", onlinePackUnits=2, currentStock=2, onlineSingleEnabled=True)
        targets, deferred, _ = self.collect(row)
        self.assertEqual([(v["sku"], v["targetStock"]) for v in targets], [("A", 2), ("A2", 1)])
        self.assertFalse(deferred)

    def test_newer_event_is_not_overwritten(self):
        fs = Mock()
        fs.patch_document.return_value = {"updated": False, "reason": "queue-changed"}
        report = {"items": [{"queueId": "a", "targetStock": 3, "success": True}]}
        y.update_queue_results(fs, report, "job", {"a": {"expectedQueueVersion": "old"}})
        self.assertEqual(report["superseded"], 1)
        self.assertEqual(fs.patch_document.call_count, 1)
        self.assertEqual(fs.patch_document.call_args.kwargs, {"expectedQueueVersion": "old"})

    def test_queue_cursor_and_old_server(self):
        fs = y.FirestoreRest.__new__(y.FirestoreRest)
        page = {"rows": [["a", {}], ["b", {}]]}
        for last, expected in ((page, ["a", "b"]), ({"rows": [["c", {}]]}, ["a", "b", "c"])):
            fs._state = Mock(side_effect=[page, last])
            rows = fs.run_query_equal("opsPlatformInventoryQueue", "status", "pending", limit=2)
            self.assertEqual([row[0] for row in rows], expected)
            self.assertEqual(fs._state.call_args.kwargs["afterQueueId"], "b")

    def test_manual_retry_is_specific(self):
        rows = [("1", {"reason": "manual-price-anomaly-recheck", "productIds": ["a"]}),
                ("2", {"reason": "platform-price-change", "productIds": ["a", "b"]}),
                ("3", {"reason": "other", "productIds": ["c"]})]
        self.assertEqual(y.requested_price_product_ids(rows), ["a", "b"])


class ProgressTests(unittest.TestCase):
    def setUp(self):
        self.events = []
        self.fs = Mock()
        self.fs.get_document.return_value = {"status": "completed", "summary": {}}
        self.fs.run_query_equal.return_value = [("stale", item())]
        self.fs.patch_document.side_effect = self.record
        self.bridge = {"status": "completed", "runId": "run_1",
                       "summary": {"fetchedLines": 5, "processing": {"errors": 0},
                                   "priceSync": {"deferred": 7, "needsReview": 9}}}
        self.network = patch.object(y.requests.sessions.Session, "request", side_effect=AssertionError("network")).start()
        self.addCleanup(patch.stopall)
        for fn in ("RunLogger", "SingleRunLock", "atomic_write_json", "notify_failure"):
            patch.object(y, fn).start()
        patch.object(y, "load_json", return_value={"agent": {"project_id": "test"}}).start()
        patch.object(y, "FirestoreRest", return_value=self.fs).start()
        patch.object(y, "fetch_orders", return_value=([{}], {"MOMO": {"status": "success"}}, "x", "y")).start()
        patch.object(y, "call_bridge", return_value=self.bridge).start()
        self.inventory = patch.object(y, "run_inventory_sync", return_value={"targets": 0, "success": 0, "errors": 0, "items": []}).start()
        for fn in ("sync_coupang_price_targets", "sync_momo_price_targets"):
            patch.object(y, fn, return_value={"targets": 0, "success": 0, "errors": 0, "items": []}).start()

    def record(self, path, fields, **options):
        if path.startswith("opsPlatformSyncRequests/"):
            self.events.append(deepcopy(fields))
        if path.startswith("opsPlatformInventoryQueue/"):
            raise AssertionError("unused stale queue row must not be re-written")

    def run_once(self):
        result = y.perform_sync("web-manual", [("job", {})])
        self.network.assert_not_called()
        return result

    def test_distinct_stages_and_terminal_receipt(self):
        self.assertEqual(self.run_once()["status"], "completed")
        self.assertEqual([x["stage"] for x in self.events], ["orders", "inventory", "price", "done"])
        self.assertEqual(self.events[1]["runId"], "run_1")
        self.assertIn("orderFinishedAt", self.events[1])
        self.assertIn("inventoryFinishedAt", self.events[2])
        self.assertIn("priceFinishedAt", self.events[-1])
        progress = self.events[-1]["progressSummary"]
        self.assertEqual(progress["orders"]["lines"], 5)
        self.assertEqual(progress["inventory"]["deferred"], 1)
        self.assertEqual(progress["price"]["deferred"], 7)
        self.assertEqual(progress["price"]["needsReview"], 9)

    def test_price_request_scopes_stay_separate_in_the_bridge_payload(self):
        stamp = {"_seconds": 123, "_nanoseconds": 900}
        rows = [("job1", {"reason": "platform-price-change", "productIds": ["a", "a"],
                          "platforms": ["EasyStore"], "requestedAt": stamp, "requestedBy": "private"}),
                ("job2", {"reason": "manual-price-anomaly-recheck", "productIds": ["a", "b"],
                          "platforms": ["Coupang"], "requestedAt": "2026-12-17T00:00:00Z"}),
                ("old", {"reason": "platform-price-change", "productIds": ["c"]}),
                ("unrelated", {"reason": "other", "productIds": ["d"]})]
        y.perform_sync("web-manual", rows)
        payload = y.call_bridge.call_args.args[1]
        self.assertEqual(payload["priceProductIds"], ["a", "b", "c"])
        self.assertEqual(payload["priceRequests"], [
            {"productIds": ["a"], "platforms": ["EasyStore"], "requestedAt": stamp},
            {"productIds": ["a", "b"], "platforms": ["Coupang"], "requestedAt": "2026-12-17T00:00:00Z"},
            {"productIds": ["c"], "platforms": [], "requestedAt": None},
        ])
        self.network.assert_not_called()

    def test_cloud_partial_never_relabelled_success(self):
        self.bridge["status"] = "completed-with-errors"
        self.assertEqual(self.run_once()["status"], "completed-with-errors")
        self.assertEqual(self.events[-1]["status"], "completed-with-errors")

    def test_old_bridge_falls_back_to_status_and_run_id(self):
        def old(path, fields, **kw):
            if "progressAt" in fields:
                raise RuntimeError("Unsupported agent state operation")
            self.record(path, fields, **kw)
        self.fs.patch_document.side_effect = old
        self.assertEqual(self.run_once()["status"], "completed")
        self.assertEqual(self.events[-1]["runId"], "run_1")
        self.assertNotIn("progressAt", self.events[-1])

    def test_failed_inventory_preserves_order_stage(self):
        self.inventory.side_effect = RuntimeError("inventory stage failed")
        with self.assertRaises(RuntimeError):
            self.run_once()
        final = self.events[-1]
        self.assertEqual(final["stage"], "failed")
        self.assertEqual(final["runId"], "run_1")
        self.assertEqual(final["progressSummary"]["orders"]["lines"], 5)
        self.assertNotIn("priceFinishedAt", final)

    def test_heartbeat_failure_after_completion_leaves_receipt_intact(self):
        self.fs.set_document.side_effect = [None, RuntimeError("interrupted")]
        self.assertEqual(self.run_once()["status"], "completed")
        self.assertEqual(self.events[-1]["status"], "completed")

    def test_bridge_disabled_stops_inventory(self):
        self.bridge["status"] = "disabled"
        with self.assertRaises(RuntimeError):
            self.run_once()
        self.inventory.assert_not_called()
        self.assertEqual(self.events[-1]["status"], "failed")


if __name__ == "__main__":
    unittest.main()
