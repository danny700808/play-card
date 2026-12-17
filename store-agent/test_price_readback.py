"""Readback and SKU isolation regression tests. No platform calls or credentials."""
import unittest
from unittest.mock import Mock, patch
from types import SimpleNamespace
from datetime import datetime, timezone

from pathlib import Path

if not (Path(__file__).parent / "lib" / "inventory_source.py").exists():
    raise unittest.SkipTest("These offline tests require the installed inventory adapter.")

import youzi_sync_agent as agent
import momo_price_sync as mo


def cp_item(sku="T-2P", variant=91):
    return {"externalVendorSku": sku, "vendorItemId": variant}


def cp_catalog(*items, seller=25):
    return {"code": "SUCCESS", "data": {"sellerProductId": seller, "items": list(items)}}


def cp_stock(price, variant=91, **kwargs):
    return {"code": "SUCCESS", "data": {"sellerItemId": variant, "salePrice": price, **kwargs}}


class CoupangReadback(unittest.TestCase):
    def setUp(self):
        source = agent.INVENTORY_SOURCE
        self.ctx = patch.multiple(
            source, coupang_query_product=Mock(return_value=cp_catalog(cp_item("T-1", 90), cp_item())),
            coupang_query_by_external_sku=Mock(return_value={"code": "SUCCESS", "data": [{"sellerProductId": 25}]}),
            coupang_query_inventory=Mock(return_value=cp_stock("1500.00")),
            coupang_update_price=Mock(return_value={"code": "SUCCESS"}),
            coupang_resolve_items=Mock(side_effect=AssertionError("Must not use the stock resolver")),
            coupang_request=Mock(side_effect=AssertionError("Unexpected live request"))
        )
        self.ctx.start()
        self.addCleanup(self.ctx.stop)
        self.source = source
        self.snooze = patch.object(agent.time, "sleep")
        self.snooze.start()
        self.addCleanup(self.snooze.stop)
        self.mapping = {"sellerProductId": "25", "vendorItemIds": ["91"]}

    def check(self, expected="error", price=1500, sku="T-2P"):
        target = {"sku": sku, "targetPrice": price, "productId": "key", "platformMappings": self.mapping}
        out = agent.sync_coupang_price_targets({}, [target], Mock())
        item = out["items"][0]
        self.assertEqual(item["status"], expected, item)
        self.assertEqual(out["success"], int(expected in ("same", "success")))
        self.assertEqual(out["errors"], int(expected == "error"))
        self.assertEqual(out["skipped"], int(expected == "manual-required"))
        self.source.coupang_resolve_items.assert_not_called()
        self.source.coupang_request.assert_not_called()
        return item

    def test_same_price_avoids_all_writes(self):
        item = self.check("same")
        self.source.coupang_query_by_external_sku.assert_not_called()
        self.source.coupang_query_inventory.assert_called_once_with({}, "91")
        self.source.coupang_update_price.assert_not_called()
        self.assertEqual(item["evidence"]["status"], "verified")
        self.assertEqual(item["evidence"]["listingId"], "25")
        self.assertEqual(item["evidence"]["variantId"], "91")

    def test_change_and_check_authoritative_price_not_list_price(self):
        self.source.coupang_query_inventory.side_effect = [cp_stock(1690, priceTag=1500), cp_stock(1500)]
        item = self.check("success")
        self.source.coupang_update_price.assert_called_once_with({}, "91", 1500)
        self.assertEqual(self.source.coupang_query_inventory.call_count, 2)
        self.assertEqual(item["evidence"]["actualPrice"], 1500)
        self.assertEqual(item["vendorItemIds"], ["91"])

    def test_change_acknowledged_but_value_stale(self):
        self.source.coupang_query_inventory.return_value = cp_stock(1690)
        item = self.check()
        self.assertEqual(item["evidence"]["status"], "mismatch")
        self.assertEqual(item["evidence"]["actualPrice"], 1690)
        self.assertEqual(self.source.coupang_update_price.call_count, 1)

    def test_different_variant_on_readback_is_not_a_success(self):
        self.source.coupang_query_inventory.side_effect = [cp_stock(1690), cp_stock(1500, variant=90)]
        self.assertNotIn("evidence", self.check())
        self.assertEqual(self.source.coupang_update_price.call_count, 1)

    def test_no_write_for_invalid_price_bad_id_or_ambiguous_mapping(self):
        for price in [None, "", 0, -10, True, "NaN", "Infinity", 1499.99, "1499.99999999999999"]:
            with self.subTest(price=price):
                self.check(price=price)
        self.check("manual-required", price=1501)
        self.check(sku="")
        for values in [["90", "91"], ["bad-id"], ["/../91"]]:
            self.mapping["vendorItemIds"] = values
            self.check()
        self.source.coupang_query_inventory.assert_not_called()
        self.source.coupang_query_product.assert_not_called()
        self.source.coupang_update_price.assert_not_called()

    def test_wrong_pack_seller_or_multiple_exact_options_are_rejected(self):
        for template in (cp_catalog(cp_item("T-1")), cp_catalog(cp_item("T-2P", 90)),
                         cp_catalog(cp_item(), cp_item("T-2P", 92)), cp_catalog(cp_item(), seller=26),
                         cp_catalog({"sellerProductCode": "T-2P", "vendorItemId": 91})):
            self.source.coupang_query_product.return_value = template
            self.check()
        self.source.coupang_update_price.assert_not_called()
        self.source.coupang_query_inventory.assert_not_called()

    def test_error_empty_or_untrusted_inventory_never_triggers_write(self):
        for payload in ({}, {"code": "FAIL", "data": {"salePrice": 1800}}, cp_stock(None),
                        cp_stock(1500, variant=90), cp_stock(1700, externalVendorSku="T-1"),
                        {"code": "SUCCESS", "data": {"salePrice": 1900}}):
            self.source.coupang_query_inventory.return_value = payload
            self.check()
        self.source.coupang_update_price.assert_not_called()

    def test_rejected_update_not_marked_success(self):
        self.source.coupang_query_inventory.return_value = cp_stock(1690)
        self.source.coupang_update_price.return_value = {"code": "ERROR"}
        self.check()
        self.assertEqual(self.source.coupang_query_inventory.call_count, 1)

    def test_missing_mapping_only_resolves_using_unique_verified_external_sku(self):
        self.mapping = {}
        self.check("same")
        self.source.coupang_query_by_external_sku.assert_called_once_with({}, "T-2P")
        self.source.coupang_query_product.assert_called_once_with({}, "25")
        self.source.coupang_query_by_external_sku.return_value = {"code": "SUCCESS", "data": [{"vendorItemId": 91}]}
        self.check()
        self.source.coupang_query_by_external_sku.return_value = {"code": "SUCCESS", "data": [{"sellerProductId": 25}, {"sellerProductId": 26}]}
        self.source.coupang_query_product.side_effect = [cp_catalog(cp_item()), cp_catalog(cp_item("T-2P", 92), seller=26)]
        self.check()
        self.source.coupang_update_price.assert_not_called()


class MomoReadback(unittest.TestCase):
    def row(self, price=1690, market=1990, sku="T-2P", variant="00002"):
        return {"result": [{"goodsCode": "G", "listGoodsdt": [
            {"entpGoodsNo": sku, "goodsdtCode": variant, "salePrice": price, "custPrice": market}
        ]}]}

    def ok(self):
        return {"success": True, "listItem": [{"goodsCode": "G", "goodsdtCode": "00002", "success": True}]}

    def check(self, replies, expected="error", price=1500, sku="T-2P", mapping=None, catalog=None):
        if mapping is None:
            mapping = {"goodsCode": "G", "goodsdtCode": "002"}
        self.source = SimpleNamespace(momo_post=Mock(side_effect=replies), momo_query_all=Mock(return_value=catalog or []))
        out = mo.sync_targets({"momo": {"momo_token": "fixture"}}, [
            {"productId": "key", "sku": sku, "targetPrice": price, "platformMappings": mapping}
        ], Mock(), self.source, clock=lambda: datetime(2026, 12, 17, 12, tzinfo=timezone.utc))
        row = out["items"][0]
        self.assertEqual(row["status"], expected, row)
        self.assertEqual(out["success"], int(expected in ("same", "success")))
        self.assertEqual(out["errors"], int(expected == "error"))
        self.assertEqual(self.source.momo_post.call_count, len(replies))
        return row

    def test_no_market_needed_for_matching_price(self):
        item = self.check([self.row(1500, None)], "same")
        self.assertEqual(item["evidence"]["status"], "verified")
        self.assertEqual(item["evidence"]["variantId"], "00002")

    def test_missing_market_or_bad_input_does_not_write(self):
        for market in [None, "", "   ", 0, False, -1, "NaN"]:
            item = self.check([self.row(market=market)])
            self.assertEqual(item["evidence"]["status"], "mismatch")
            self.assertEqual(self.source.momo_post.call_args.args[0], mo.QUERY)
        self.check([], sku="  ")
        self.check([], price="1499.9999999999999999")

    def test_verified_price_change_never_invents_market(self):
        item = self.check([self.row(), self.ok(), self.row(1500)], "success")
        sent = self.source.momo_post.call_args_list[1].args
        self.assertEqual(sent[0], mo.MODIFY)
        self.assertEqual(sent[2]["listItem"][0]["custPrice"], 1990)
        self.assertEqual(sent[2]["listItem"][0]["salePrice"], 1500)
        self.assertEqual(item["evidence"]["actualPrice"], 1500)

    def test_exact_sku_and_variant_required_both_before_and_after(self):
        for bad in [self.row(1500, sku="T-1"), self.row(1500, variant="00003")]:
            self.check([bad])
            self.assertNotIn("evidence", self.check([self.row(), self.ok(), bad]))
        stale = self.check([self.row(), self.ok(), self.row(1690)])
        self.assertEqual(stale["evidence"]["status"], "mismatch")
        self.check([self.row(), self.ok(), self.row(1500, 2000)])

    def test_no_silent_fallback_for_conflicting_partial_mapping(self):
        catalog = [{"goodsCode": "G", "goodsdtCode": "002", "entpGoodsNo": "T-2P"}]
        self.check([], mapping={"goodsCode": "OTHER"}, catalog=catalog)
        self.check([], mapping={"goodsdtCode": "003"}, catalog=catalog)
        self.check([], mapping={}, catalog=catalog * 2)
        self.check([self.row(1500)], "same", mapping={}, catalog=catalog)


if __name__ == "__main__":
    unittest.main()
