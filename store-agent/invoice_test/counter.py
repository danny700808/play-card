"""Serve the existing operations POS locally with only the test Firebase app."""
import argparse
import re
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit
from worker import EMULATOR, PROJECT, assert_test
from google.cloud import firestore

BASE=Path(__file__).resolve().parents[2]
SDK=["firebase-app-compat.js","firebase-firestore-compat.js"]
SCRIPTS=["operations-invoice-live.js","operations-invoice-test.js","functions/inventoryAverageCost.js","operations-phase1.js"]
STYLES=["operations-phase1.css","operations-mobile-pos-v4.css"]
def run(data):
    assert_test()
    db=firestore.Client(project=PROJECT)
    product=db.collection("opsInternalProducts").document("test-string")
    if not product.get().exists:
        product.create(dict(internalName="測試琴弦",internalSku="TEST105",currentStock=100,averageCost=40,storePrice=105,enabled=True))
    markup=(BASE/"operations-hub.html").read_text(encoding="utf8")
    markup=re.sub(r'<script\b[^>]*>.*?</script>|<link\b[^>]*>', '', markup, flags=re.S|re.I)
    markup=markup.replace('</head>',''.join(f'<link rel="stylesheet" href="/{x}">' for x in STYLES)+'</head>')
    markup=markup.replace('<body class="ops-body">','<body class="ops-body"><div style="background:#fff0be;text-align:center;padding:8px">發票驗證環境 ・ 測試商品與款項</div>')
    markup=markup.replace('</body>',''.join(f'<script src="/{x}"></script>' for x in SDK+SCRIPTS)+'</body>')
    allowed={x:BASE/x for x in STYLES+SCRIPTS}
    allowed.update({x:data/x for x in SDK})
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.headers.get("Host")!="127.0.0.1:18791":
                self.send_error(403);return
            path=urlsplit(self.path).path.lstrip('/')
            if path in ("","operations-hub.html"):
                body=markup.encode();kind="text/html"
            elif path in allowed:
                body=allowed[path].read_bytes();kind="text/css" if path.endswith(".css") else "text/javascript"
            else:self.send_error(404);return
            self.send_response(200)
            self.send_header("Content-Type",kind+"; charset=utf-8")
            self.send_header("Cache-Control","no-store")
            self.send_header("X-Frame-Options","DENY")
            self.end_headers();self.wfile.write(body)
    ThreadingHTTPServer(("127.0.0.1",18791),Handler).serve_forever()

if __name__=="__main__":
    p=argparse.ArgumentParser();p.add_argument("--data",type=Path,required=True)
    run(p.parse_args().data)
