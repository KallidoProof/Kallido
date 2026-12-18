"""Receive signed record.final events. Set KALLIDO_WEBHOOK_DB to a SQLite file.

Store the one-time webhook.secret in record_secrets under its record_id.
Serve /webhooks/kallido behind an HTTPS endpoint.
"""

from __future__ import annotations

from contextlib import closing

import base64
import hmac
import json
import os
import re
import sqlite3
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer



def verify(raw_body: bytes, signature: str, timestamp: str, secret: str,
           delivery: str, now: int | None = None) -> bool:
    if not delivery or not re.fullmatch(r"[0-9]{1,12}", timestamp):
        return False
    if abs(int(timestamp) - (int(time.time()) if now is None else now)) > 300:
        return False
    if not re.fullmatch(r"whsec_[A-Za-z0-9+/]{43}=", secret):
        return False
    key = base64.b64decode(secret[6:], validate=True)
    signed = f"{delivery}.{timestamp}.".encode() + raw_body
    expected = b"v1," + base64.b64encode(hmac.digest(key, signed, "sha256"))
    return any(hmac.compare_digest(token.encode(), expected) for token in signature.split())


def receive(db: sqlite3.Connection, body: bytes, headers) -> int:
    delivery = headers.get("webhook-id", "")
    row = db.execute("SELECT secret FROM record_secrets WHERE record_id=?", (delivery,)).fetchone()
    if not row or not verify(body, headers.get("webhook-signature", ""),
                             headers.get("webhook-timestamp", ""), row[0], delivery):
        return 401
    event = json.loads(body)
    if not isinstance(event, dict) or event.get("type") != "record.final":
        return 400
    record = event.get("data")
    if not isinstance(record, dict) or (record.get("record_id"), record.get("status")) != (delivery, "final"):
        return 400
    db.execute("INSERT OR IGNORE INTO deliveries VALUES (?, ?)", (delivery, body.decode()))
    return 200


def init_db(path: str) -> None:
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("CREATE TABLE IF NOT EXISTS record_secrets(record_id TEXT PRIMARY KEY, secret TEXT NOT NULL)")
        db.execute("CREATE TABLE IF NOT EXISTS deliveries(delivery_id TEXT PRIMARY KEY, payload TEXT NOT NULL)")


class Receiver(BaseHTTPRequestHandler):
    db_path = "webhooks.sqlite"

    def do_POST(self) -> None:
        status = 404
        if self.path == "/webhooks/kallido":
            try:
                size = int(self.headers.get("Content-Length", ""))
                if not 0 <= size <= 1024 * 1024:
                    raise ValueError("Body exceeds limit")
                body = self.rfile.read(size)
                with closing(sqlite3.connect(self.db_path)) as db, db:
                    status = receive(db, body, self.headers)
            except ValueError:
                status = 400
            except sqlite3.Error:
                status = 503
        self.send_response(status)
        self.end_headers()


if __name__ == "__main__":
    Receiver.db_path = os.environ.get("KALLIDO_WEBHOOK_DB", Receiver.db_path)
    init_db(Receiver.db_path)
    address = ("127.0.0.1", int(os.environ.get("PORT", "8080")))
    ThreadingHTTPServer(address, Receiver).serve_forever()
