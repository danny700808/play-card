"""Simulate EasyStore checkout data, without contacting a store or creating a parcel."""
import json
import unittest

from shipping_core import normalize_es


class EasyStoreCheckoutTests(unittest.TestCase):
    def checkout(self, data):
        return normalize_es({"id":42, "name":"TEST42", "source_name":"sf",
            "fulfillment_status":"unfulfilled", "shipping_fees":None,
            "pickup_address":{"service_provider":"ecpaylogistics-tw", "json":data}})

    def test_checkout_accepts_json_or_object_and_keeps_leading_zeroes(self):
        for subtype, method in (("UNIMARTC2C","seven"), ("FAMIC2C","family")):
            obj = {"LogisticsSubType":subtype, "CVSStoreID":"003456"}
            for value in (obj, json.dumps(obj)):
                row = self.checkout(value)
                self.assertEqual(row["shippingMethod"], method)
                self.assertEqual(row["selectedDelivery"]["storeId"], "003456")
                self.assertFalse(row["canCreate"])

    def test_unknown_or_malformed_checkout_stays_unresolved(self):
        for value in (None, "x", "[]", {"LogisticsSubType":["FAMI"]},
                      {"LogisticsSubType":"UNIMART", "CVSStoreID":" "},
                      {"LogisticsSubType":"UNIMART", "CVSStoreID":True}):
            row = self.checkout(value)
            self.assertNotIn("shippingMethod", row)
            self.assertIn("待確認", row["deliveryMethod"])
            self.assertFalse(row["canCreate"])
