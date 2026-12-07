import copy
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch, Mock
from uuid import uuid4

from shipping_core import Workbench, ShippingError
from shipping_es_fulfill import fulfill, pending_receipts, prepare_parcel


class WebsiteFulfillmentTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        cfg = Path(tmp.name, "config.json")
        cfg.write_text(json.dumps({"easystore":{"store_url":"https://fixture.invalid","access_token":"test"}}))
        self.w = Workbench(cfg, tmp.name)
        self.key = "EasyStore:123"
        self.order = {"key":self.key, "channel":"官網","platform":"EasyStore","orderNo":"TEST-123","stage":"pending","tracking":"T123",
                      "items":[{"id":"10","sku":"S","quantity":3,"remaining":3},{"id":"11","sku":"B","quantity":1,"remaining":1}]}
        self.w.rows[self.key]=copy.deepcopy(self.order)
        self.body={"key":self.key,"receipt":str(uuid4()),"orderNo":"TEST-123","tracking":"T123",
                   "lines":[{"id":"10","sku":"S","total":3,"before":3,"quantity":2},
                            {"id":"11","sku":"B","total":1,"before":1,"quantity":0}]}
        self.w.fresh_es=Mock(side_effect=lambda key:copy.deepcopy(self.order))
        self.post=patch("shipping_es_fulfill.requests.post").start()
        self.addCleanup(patch.stopall)
        self.post.side_effect=self.accept

    def accept(self,url,**args):
        self.assertEqual(url,"https://fixture.invalid/api/3.0/orders/123/fulfillments.json")
        for line in args["json"]["line_items"]:
            item=next(i for i in self.order["items"] if i["id"]==str(line["id"]))
            item["remaining"]-=line["quantity"]
        self.order["stage"]="partial" if any(i["remaining"] for i in self.order["items"]) else "shipped"
        return Mock(status_code=201)

    def test_partial_only_printed_items_and_tracking(self):
        prepare_parcel(self.w,self.body)
        self.assertEqual(fulfill(self.w,self.body)["stage"],"partial")
        self.assertEqual(self.post.call_args.kwargs["json"],{"line_items":[{"id":10,"quantity":2}],"tracking_number":"T123","is_mail":0})
        self.assertIn(self.key,self.w.rows)
        self.assertEqual(self.w.fresh_es.call_count,3)

    def test_full_and_duplicate_receipts(self):
        for line in self.body["lines"]:line["quantity"]=line["before"]
        duplicate=dict(self.body,receipt=str(uuid4()))
        prepare_parcel(self.w,self.body)
        prepare_parcel(self.w,duplicate)
        self.assertEqual(fulfill(self.w,self.body)["stage"],"shipped")
        self.assertNotIn(self.key,self.w.rows)
        fulfill(self.w,self.body)
        fulfill(self.w,duplicate)
        self.assertEqual(self.post.call_count,1)

    def test_rejected_then_retry(self):
        prepare_parcel(self.w,self.body)
        self.post.side_effect=None
        self.post.return_value=Mock(status_code=403)
        with self.assertRaisesRegex(ShippingError,"403"):fulfill(self.w,self.body)
        self.assertEqual(len(pending_receipts(self.w)),1)
        self.post.side_effect=self.accept
        fulfill(self.w,self.body)
        self.assertEqual(pending_receipts(self.w),[])

    def test_uncertain_never_posts_twice(self):
        prepare_parcel(self.w,self.body)
        import requests
        self.post.side_effect=requests.Timeout()
        with self.assertRaises(ShippingError):fulfill(self.w,self.body)
        with self.assertRaises(ShippingError):fulfill(self.w,self.body)
        self.assertEqual(self.post.call_count,1)
        self.order["items"][0]["remaining"]=1
        self.order["stage"]="partial"
        self.assertEqual(fulfill(self.w,self.body)["stage"],"partial")
        self.assertEqual(self.post.call_count,1)

    def test_mismatched_sku_cannot_fulfill(self):
        prepare_parcel(self.w,self.body)
        self.body["lines"][0]["sku"]="OTHER"
        with self.assertRaises(ShippingError):fulfill(self.w,self.body)
        self.post.assert_not_called()
