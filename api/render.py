"""Internal PDF endpoint. The Node function checks user access before signing."""
import hashlib
import hmac
import json
import os
import sys
import time
from http.server import BaseHTTPRequestHandler
from pathlib import Path

_PDF_DIR = Path(__file__).resolve().parent.parent / "packages" / "pdf"
if _PDF_DIR.is_dir() and str(_PDF_DIR) not in sys.path:
    sys.path.insert(0, str(_PDF_DIR))
from print_pdf import render

class handler(BaseHTTPRequestHandler):
    def do_POST(self):
        key = os.getenv("TIMEX_PDF_SECRET", "")
        stamp = self.headers.get("X-TimeX-Timestamp", "")
        size = self.headers.get("Content-Length", "")
        if (len(key) < 32 or not stamp.isascii() or not stamp.isdigit()
                or len(stamp) > 12 or abs(time.time() - int(stamp)) > 60
                or not size.isdigit() or not 0 < int(size) <= 4_000_000):
            return self.send_error(403)
        body = self.rfile.read(int(size))
        signature = hmac.new(key.encode(), stamp.encode() + b"." + body, hashlib.sha256).hexdigest()
        if not hmac.compare_digest(signature, self.headers.get("X-TimeX-Signature", "")):
            return self.send_error(403)
        try:
            pdf = render(json.loads(body))
        except (ValueError, KeyError, TypeError):
            return self.send_error(422)
        if len(pdf) > 4_000_000:
            return self.send_error(413)
        self.send_response(200)
        self.send_header("Content-Type", "application/pdf")
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("Content-Length", str(len(pdf)))
        self.end_headers()
        self.wfile.write(pdf)
