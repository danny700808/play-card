"""Exercise the EasyStore transport without making DNS, HTTPS, or shipping calls."""
import json
import unittest
from unittest.mock import Mock, patch

import requests

import shipping_es_route as route


HOST = "www.mingtinghuang.com"
BASE = "https://" + HOST + "/api/3.0"
LIST = BASE + "/orders.json"
ORDER = BASE + "/orders/123.json"
FULFILL = BASE + "/orders/123/fulfillments.json"
TOKEN = "TEST_ONLY_TOKEN"
IP = "1.1.1.1"
PAYLOAD = {"line_items": [{"id": 456, "quantity": 1}], "is_mail": 0}


class RouteTests(unittest.TestCase):
    def setUp(self):
        # A missing mock must fail locally before even resolving a name.
        for name in ("socket.getaddrinfo", "socket.socket.connect"):
            block = patch(name, side_effect=AssertionError("Live network disabled"))
            block.start()
            self.addCleanup(block.stop)
        proxy = patch.object(requests.utils, "get_environ_proxies", return_value={})
        self.proxies = proxy.start()
        self.addCleanup(proxy.stop)
        cache = patch.dict(route._routes, clear=True)
        cache.start()
        self.addCleanup(cache.stop)
        self.source = Mock()
        self.source.es_request.return_value = {"order": {"id": 123}}

    def test_normal_read_preserves_call_and_never_looks_up_dns(self):
        params = {"page": 2, "sort": "id.asc"}
        with patch.object(route, "_lookup") as lookup, patch.object(route, "_exchange") as exchange:
            result = route.order_read(self.source, "GET", LIST, TOKEN, timeout=17, params=params)
        self.assertEqual(result, self.source.es_request.return_value)
        self.source.es_request.assert_called_once()
        call = self.source.es_request.call_args
        self.assertEqual(call.args[:3], ("GET", LIST, TOKEN))
        self.assertEqual(call.kwargs["params"], params)
        self.assertEqual(call.kwargs["timeout"], (5, 17))
        self.assertFalse(call.kwargs["allow_redirects"])
        lookup.assert_not_called()
        exchange.assert_not_called()

    def test_permission_ssl_and_non_connect_errors_are_not_retried(self):
        for error in (RuntimeError("EasyStore HTTP 403: Forbidden"),
                      requests.exceptions.SSLError("certificate verification failed"),
                      requests.ConnectionError(), requests.HTTPError()):
            with self.subTest(error=type(error).__name__), patch.object(route, "_lookup") as lookup, \
                    patch.object(route, "_exchange") as exchange:
                self.source.es_request.side_effect = error
                with self.assertRaises(type(error)):
                    route.order_read(self.source, "GET", ORDER, TOKEN)
                lookup.assert_not_called()
                exchange.assert_not_called()

    def test_slow_dns_and_retry_share_the_original_read_budget(self):
        clock = Mock(return_value=100.0)
        def timeout(*args, **kwargs):
            self.assertEqual(kwargs["timeout"], (5, 18))
            clock.return_value += 19
            raise requests.ReadTimeout()
        def dns(host):
            clock.return_value += 4
            return IP, 15
        self.source.es_request.side_effect = timeout
        with patch.object(route.time, "monotonic", clock), patch.object(route, "_lookup", dns), \
                patch.object(route, "_exchange", return_value={"orders":[]}) as retry:
            self.assertEqual(route.order_read(self.source, "GET", LIST, TOKEN), {"orders":[]})
            retry.assert_called_once_with(LIST, IP, TOKEN, timeout=7)

    def test_no_extra_route_after_read_budget_exhausted(self):
        clock = Mock(return_value=100.0)
        def timeout(*args, **kwargs):
            clock.return_value += 31
            raise requests.ReadTimeout()
        self.source.es_request.side_effect = timeout
        with patch.object(route.time, "monotonic", clock), patch.object(route, "_lookup") as lookup:
            with self.assertRaises(requests.ReadTimeout):
                route.order_read(self.source, "GET", ORDER, TOKEN)
            lookup.assert_not_called()

    def test_cached_route_failure_reserves_remaining_time_for_normal_read(self):
        clock = Mock(return_value=100.0)
        route._routes[HOST] = (IP, 160)
        def timeout(*args, **kwargs):
            clock.return_value += 18
            raise requests.ConnectionError()
        with patch.object(route.time, "monotonic", clock), patch.object(route, "_exchange", timeout):
            route.order_read(self.source, "GET", ORDER, TOKEN)
            self.source.es_request.assert_called_once_with("GET", ORDER, TOKEN, timeout=(5, 7),
                                                          allow_redirects=False)
            self.assertNotIn(HOST, route._routes)

    def test_fallback_is_confined_to_https_store_order_gets(self):
        for method, url in (("POST", LIST), ("GET", ORDER.replace("https:", "http:")),
                            ("GET", ORDER.replace(HOST, HOST + ".invalid")),
                            ("GET", BASE + "/products.json"), ("GET", FULFILL),
                            ("GET", BASE + "/orders/abc.json")):
            with self.subTest(method=method, url=url), patch.object(route, "_lookup") as lookup, \
                    patch.object(route, "_exchange") as exchange:
                self.source.es_request.side_effect = requests.ConnectTimeout()
                with self.assertRaises(requests.ConnectTimeout):
                    route.order_read(self.source, method, url, TOKEN)
                lookup.assert_not_called()
                exchange.assert_not_called()

    def test_dns_query_contains_only_the_hostname_and_dns_options(self):
        answer = {"Status": 0, "Answer": [{"name": HOST + ".", "type": 1, "TTL": 120, "data": IP}]}
        response = Mock(status_code=200)
        response.json.return_value = answer
        with patch.object(requests, "get", return_value=response) as get:
            address, ttl = route._lookup(HOST)
        self.assertEqual(address, IP)
        self.assertGreater(ttl, 0)
        self.assertLessEqual(ttl, 60)
        get.assert_called_once()
        self.assertEqual(get.call_args.args[0], "https://dns.google/resolve")
        self.assertFalse(get.call_args.kwargs["allow_redirects"])
        params = get.call_args.kwargs["params"]
        self.assertEqual(params["name"], HOST)
        self.assertIn(params["type"], ("A", "1", 1))
        sent = repr(get.call_args)
        for sensitive in (TOKEN, "/orders", "Access-Token", "Authorization", "line_items"):
            self.assertNotIn(sensitive, sent)

    def test_dns_empty_private_invalid_or_not_an_a_record_is_not_a_route(self):
        for answers in ([], [{"type": 5, "data": HOST}], [{"type": 1, "data": "invalid"}],
                        [{"type": 1, "data": "127.0.0.1"}], [{"type": 1, "data": "10.0.0.1"}],
                        [{"type": 1, "data": "169.254.169.254"}]):
            with self.subTest(answers=answers), patch.object(requests, "get") as get:
                response = get.return_value
                response.status_code = 200
                response.json.return_value = {"Status": 0, "Answer": [
                    {"name": HOST + ".", "TTL": 60, **a} for a in answers]}
                with self.assertRaises(requests.ConnectionError):
                    route._lookup(HOST)

    def test_normal_submit_is_a_single_post_even_when_rejected(self):
        with patch.object(requests, "post", return_value=Mock(status_code=403)) as post, \
                patch.object(route, "_lookup") as lookup, patch.object(route, "_exchange") as exchange:
            self.assertEqual(route.submit_once(FULFILL, TOKEN, PAYLOAD), 403)
        post.assert_called_once_with(FULFILL, headers={"EasyStore-Access-Token": TOKEN},
                                     json=PAYLOAD, timeout=(8, 30), allow_redirects=False)
        lookup.assert_not_called()
        exchange.assert_not_called()

    def test_unknown_submit_result_must_never_retry_on_another_route(self):
        for error in (requests.ConnectTimeout(), requests.ReadTimeout(), requests.exceptions.SSLError()):
            with self.subTest(error=type(error).__name__), \
                    patch.object(requests, "post", side_effect=error) as post, \
                    patch.object(route, "_lookup") as lookup, patch.object(route, "_exchange") as exchange:
                with self.assertRaises(requests.RequestException):
                    route.submit_once(FULFILL, TOKEN, PAYLOAD)
                post.assert_called_once()
                lookup.assert_not_called()
                exchange.assert_not_called()

    def test_successful_timed_out_read_can_route_a_single_post_until_ttl(self):
        clock = Mock(return_value=100.0)
        params = {"page": 2, "limit": 50}
        self.source.es_request.side_effect = requests.ConnectTimeout()
        with patch.object(route.time, "monotonic", clock), \
                patch.object(route, "_lookup", return_value=(IP, 15)) as lookup, \
                patch.object(route, "_exchange", side_effect=[{"orders": []}, {"order": {"id": 123}}, 201]) as exchange, \
                patch.object(requests, "post", return_value=Mock(status_code=202)) as post:
            self.assertEqual(route.order_read(self.source, "GET", LIST, TOKEN, params=params), {"orders": []})
            lookup.assert_called_once_with(HOST)
            exchange.assert_called_once_with(LIST, IP, TOKEN, timeout=30, params=params)
            self.assertEqual(route.order_read(self.source, "GET", ORDER, TOKEN), {"order": {"id": 123}})
            self.source.es_request.assert_called_once()
            self.assertEqual(route.submit_once(FULFILL, TOKEN, PAYLOAD), 201)
            exchange.assert_called_with(FULFILL, IP, TOKEN, payload=PAYLOAD)
            post.assert_not_called()
            clock.return_value = 115.1
            self.assertEqual(route.submit_once(FULFILL, TOKEN, PAYLOAD), 202)
            post.assert_called_once()
            self.assertEqual(exchange.call_count, 3)
            lookup.assert_called_once()

    def test_failed_or_unrelated_read_cannot_switch_future_writes(self):
        self.source.es_request.side_effect = requests.ReadTimeout()
        with patch.object(route, "_lookup", return_value=(IP, 35)), \
                patch.object(route, "_exchange", side_effect=[RuntimeError("EasyStore HTTP 403"), {"error": "denied"}]), \
                patch.object(requests, "post", return_value=Mock(status_code=201)) as post:
            with self.assertRaisesRegex(RuntimeError, "403"):
                route.order_read(self.source, "GET", ORDER, TOKEN)
            route.order_read(self.source, "GET", ORDER, TOKEN)
            self.assertNotIn(HOST, route._routes)
            self.assertEqual(route.submit_once(FULFILL, TOKEN, PAYLOAD), 201)
            post.assert_called_once()

    def test_failed_routed_write_is_never_replayed_on_normal_route(self):
        route._routes[HOST] = (IP, route.time.monotonic() + 30)
        with patch.object(route, "_exchange", side_effect=requests.ConnectionError()) as exchange, \
                patch.object(requests, "post") as post, patch.object(route, "_lookup") as lookup:
            with self.assertRaises(requests.ConnectionError):
                route.submit_once(FULFILL, TOKEN, PAYLOAD)
            exchange.assert_called_once_with(FULFILL, IP, TOKEN, payload=PAYLOAD)
            post.assert_not_called()
            lookup.assert_not_called()

    def test_cached_tls_failure_and_http_403_never_try_the_default_route(self):
        route._routes[HOST] = (IP, route.time.monotonic() + 30)
        with patch.object(route.urllib3, "HTTPSConnectionPool") as pool, \
                patch.object(route, "_lookup") as lookup:
            send = pool.return_value.__enter__.return_value.urlopen
            send.side_effect = [route.urllib3.exceptions.SSLError("untrusted"),
                                Mock(status=403, data=b"private response")]
            with self.assertRaises(requests.exceptions.SSLError):
                route.order_read(self.source, "GET", ORDER, TOKEN)
            self.assertEqual(send.call_count, 1)
            with self.assertRaisesRegex(RuntimeError, "403") as denied:
                route.order_read(self.source, "GET", ORDER, TOKEN)
            self.assertNotIn("private response", str(denied.exception))
            self.assertEqual(send.call_count, 2)
            lookup.assert_not_called()
            self.source.es_request.assert_not_called()

    def test_proxy_is_never_bypassed_even_with_cached_route(self):
        self.proxies.return_value = {"https": "https://proxy.invalid"}
        route._routes[HOST] = (IP, route.time.monotonic() + 30)
        self.source.es_request.side_effect = requests.ConnectTimeout()
        with patch.object(route, "_lookup") as lookup, patch.object(route, "_exchange") as exchange, \
                patch.object(requests, "post", return_value=Mock(status_code=200)) as post:
            with self.assertRaises(requests.ConnectTimeout):
                route.order_read(self.source, "GET", ORDER, TOKEN)
            self.assertFalse(self.source.es_request.call_args.kwargs["allow_redirects"])
            self.assertEqual(route.submit_once(FULFILL, TOKEN, PAYLOAD), 200)
            post.assert_called_once()
            lookup.assert_not_called()
            exchange.assert_not_called()

    def test_dns_alias_uses_only_matching_records_and_shortest_ttl(self):
        answers = [
            {"name": "unrelated.invalid.", "TTL": 90, "type": 1, "data": "8.8.8.8"},
            {"name": HOST + ".", "TTL": 12, "type": 5, "data": "shop.invalid."},
            {"name": "shop.invalid.", "TTL": 600, "type": 1, "data": IP},
        ]
        with patch.object(requests, "get") as get:
            get.return_value.status_code = 200
            get.return_value.json.return_value = {"Status": 0, "Answer": answers}
            self.assertEqual(route._lookup(HOST), (IP, 12))
            get.return_value.json.return_value = {"Status": 0, "Answer": answers[:1]}
            with self.assertRaises(requests.ConnectionError):
                route._lookup(HOST)
            get.reset_mock()
            with self.assertRaises(requests.ConnectionError):
                route._lookup("unrelated.invalid")
            get.assert_not_called()

    def test_exchange_pins_tls_identity_and_disables_redirects_and_retries(self):
        with patch.object(route.urllib3, "HTTPSConnectionPool") as pool:
            send = pool.return_value.__enter__.return_value.urlopen
            send.return_value.status = 403
            self.assertEqual(route._exchange(FULFILL, IP, TOKEN, payload=PAYLOAD), 403)
            pool.assert_called_once()
            self.assertEqual(pool.call_args.args, (IP,))
            opts = pool.call_args.kwargs
            self.assertEqual(opts["server_hostname"], HOST)
            self.assertEqual(opts["assert_hostname"], HOST)
            self.assertEqual(opts["cert_reqs"], "CERT_REQUIRED")
            self.assertIs(opts["retries"], False)
            send.assert_called_once()
            self.assertEqual(send.call_args.args, ("POST", "/api/3.0/orders/123/fulfillments.json"))
            kwargs = send.call_args.kwargs
            self.assertIs(kwargs["redirect"], False)
            self.assertIs(kwargs["retries"], False)
            self.assertEqual(kwargs["headers"]["Host"], HOST)
            self.assertEqual(kwargs["headers"]["EasyStore-Access-Token"], TOKEN)
            self.assertEqual(json.loads(kwargs["body"]), PAYLOAD)


if __name__ == "__main__":
    unittest.main()
