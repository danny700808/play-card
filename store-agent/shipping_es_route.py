"""Optional, store-specific DNS failover for the shipping workstation only.

Only a timed-out GET can initiate DNS failover. A fulfillment POST always
uses ONE route, with no redirects, automatic retries or alternate POST.
"""
import ipaddress
import json
import math
import re
import threading
import time
from urllib.parse import urlencode, urlsplit

import requests
import urllib3

_STORE = "www.mingtinghuang.com"
_BASE = "https://" + _STORE + "/api/3.0/orders"
_READ = re.compile(re.escape(_BASE) + r"(?:/[0-9]+)?\.json")
_WRITE = re.compile(re.escape(_BASE) + r"/[0-9]+/fulfillments\.json")
_routes = {}
_lock = threading.Lock()


def _lookup(host):
    # No session, headers, merchant parameters or credentials from the order.
    if host != _STORE:
        raise requests.ConnectionError("Unknown store")
    try:
        response = requests.get("https://dns.google/resolve",
            params={"name":host, "type":"A", "edns_client_subnet":"0.0.0.0/0"},
            timeout=(3, 4), allow_redirects=False)
        if response.status_code != 200:
            raise ValueError()
        answer = response.json()
        if answer.get("Status") != 0 or answer.get("TC"):
            raise ValueError()
        records = answer.get("Answer", [])
        current = host
        ttl = 60
        # Only follow the answer to our own public name. Never use an
        # unrelated additional record, private address, or unbounded TTL.
        for _ in range(9):
            rr = [r for r in records if r["name"].lower().rstrip(".") == current]
            alias = next((r for r in rr if r["type"] == 5), None)
            if alias is not None:
                current = alias["data"].lower().rstrip(".")
                ttl = min(ttl, int(alias["TTL"]))
                continue
            for r in rr:
                if r["type"] != 1:
                    continue
                ip = ipaddress.IPv4Address(r["data"])
                if ip.is_global and not ip.is_multicast and not ip.is_reserved:
                    return str(ip), max(0, min(ttl, int(r["TTL"])))
            break
    except (ValueError, KeyError, TypeError, AttributeError, requests.RequestException):
        pass
    raise requests.ConnectionError("官網備援名稱查詢失敗。")


def _exchange(url, ip, token, *, params=None, timeout=30, payload=None):
    writing = payload is not None
    if not (_WRITE if writing else _READ).fullmatch(url):
        raise requests.ConnectionError("Unexpected order endpoint")
    path = urlsplit(url).path
    if params and not writing:
        path += "?" + urlencode(params, doseq=True)
    # The IP is only a socket destination. Host, SNI and certificate
    # verification all use the original shop hostname, including for writes.
    try:
        with urllib3.HTTPSConnectionPool(ip, port=443, server_hostname=_STORE,
                assert_hostname=_STORE, cert_reqs="CERT_REQUIRED", ca_certs=requests.certs.where(),
                timeout=urllib3.Timeout(connect=6, read=timeout, total=None if writing else timeout),
                retries=False) as pool:
            response = pool.urlopen("POST" if writing else "GET", path,
                headers={"Host":_STORE, "Accept":"application/json", "Content-Type":"application/json",
                         "EasyStore-Access-Token":token},
                body=json.dumps(payload).encode("utf-8") if writing else None,
                retries=False, redirect=False)
            if writing:
                return response.status
            if not 200 <= response.status < 300:
                raise RuntimeError("EasyStore HTTP " + str(response.status))
            return json.loads(response.data)
    except urllib3.exceptions.SSLError:
        raise requests.exceptions.SSLError("官網憑證核對失敗。") from None
    except (urllib3.exceptions.HTTPError, OSError, ValueError, TypeError):
        raise requests.ConnectionError("官網連線中斷。") from None


def _active():
    with _lock:
        route = _routes.get(_STORE)
        if route and route[1] > time.monotonic():
            return route[0]
    return None


def order_read(source, method, url, token, timeout=30, **kwargs):
    if method != "GET" or not _READ.fullmatch(url):
        return source.es_request(method, url, token, timeout=timeout, **kwargs)
    if set(kwargs) - {"params"} or requests.utils.get_environ_proxies(url):
        # Custom merchant headers must never follow a redirect, even behind a proxy.
        kwargs["allow_redirects"] = False
        return source.es_request(method, url, token, timeout=timeout, **kwargs)

    # Share a per-read budget across routes. Reserve time for DNS and a
    # second GET rather than stacking two independent 30 s read timeouts.
    deadline = time.monotonic() + timeout
    def remaining():
        left = math.ceil(deadline - time.monotonic())
        if left <= 0:
            raise requests.ReadTimeout("官網讀取訂單逾時。") from None
        return left

    first_read = min(18, timeout)
    ip = _active()
    if ip:
        try:
            return _exchange(url, ip, token, timeout=first_read, **kwargs)
        except requests.exceptions.SSLError:
            raise
        except requests.ConnectionError:
            with _lock:
                if _routes.get(_STORE, (None,))[0] == ip:
                    _routes.pop(_STORE, None)
            left = remaining()
            connect = min(5, left / 2)
            return source.es_request(method, url, token, timeout=(connect, left-connect),
                                     allow_redirects=False, **kwargs)
    try:
        return source.es_request(method, url, token, timeout=(5,first_read), allow_redirects=False, **kwargs)
    except (requests.ConnectTimeout, requests.ReadTimeout):
        if remaining() < 8:  # DNS itself may take 3 s to connect and 4 s to read.
            raise
    ip, ttl = _lookup(_STORE)
    expires = time.monotonic() + min(ttl,60)
    result = _exchange(url, ip, token, timeout=remaining(), **kwargs)
    if isinstance(result, dict) and ("order" in result or "orders" in result):
        with _lock:
            _routes[_STORE] = (ip, expires)
    return result


def submit_once(url, token, payload):
    # The existing fulfillment state machine has already persisted 'sent'.
    # Never replay an ambiguous request, including on connection failure.
    ip = _active() if _WRITE.fullmatch(url) and not requests.utils.get_environ_proxies(url) else None
    if ip:
        return _exchange(url, ip, token, payload=payload)
    return requests.post(url, headers={"EasyStore-Access-Token":token},
                         json=payload, timeout=(8,30), allow_redirects=False).status_code
