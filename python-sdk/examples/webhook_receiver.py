"""Call accept() from an HTTPS handler with the original request body."""

import base64
import hashlib
import hmac
import json
import re
import secrets
import sqlite3
import time


def accept(raw: bytes, headers, secret: str, db: sqlite3.Connection) -> bool:
    """Store an authenticated final record once. Return True for a valid retry."""
    delivery = headers.get("webhook-id", "")
    stamp = headers.get("webhook-timestamp", "")
    if not delivery or not re.fullmatch(r"[0-9]{1,12}", stamp):
        return False
    if abs(int(stamp) - int(time.time())) > 300 or not re.fullmatch(
        r"whsec_[A-Za-z0-9+/]{43}=", secret
    ):
        return False
    mac = hmac.new(base64.b64decode(secret[6:], validate=True), digestmod=hashlib.sha256)
    mac.update((delivery + "." + stamp + ".").encode())
    mac.update(raw)
    token = b"v1," + base64.b64encode(mac.digest())
    candidates = headers.get("webhook-signature", "").encode().split()
    if not any(hmac.compare_digest(token, item) for item in candidates):
        return False
    event = json.loads(raw)
    data = event.get("data") if isinstance(event, dict) else None
    if not isinstance(data, dict) or event.get("type") != "record.final":
        return False
    if data.get("record_id") != delivery or data.get("status") != "final":
        return False
    with db:
        db.execute(
            "CREATE TABLE IF NOT EXISTS final_records(id TEXT PRIMARY KEY, body BLOB NOT NULL)"
        )
        db.execute("INSERT OR IGNORE INTO final_records VALUES (?, ?)", (delivery, raw))
    return True


if __name__ == "__main__":
    key = secrets.token_bytes(32)
    secret = "whsec_" + base64.b64encode(key).decode()
    stamp = str(int(time.time()))
    body = b'{"type":"record.final","data":{"record_id":"dispatch","status":"final"}}'
    signature = hmac.digest(key, f"dispatch.{stamp}.".encode() + body, "sha256")
    headers = {
        "webhook-id": "dispatch",
        "webhook-timestamp": stamp,
        "webhook-signature": "v1," + base64.b64encode(signature).decode(),
    }
    store = sqlite3.connect(":memory:")
    try:
        results = [accept(body, headers, secret, store) for _ in range(2)]
        count = store.execute("SELECT COUNT(*) FROM final_records").fetchone()[0]
        print(json.dumps(dict(accepted=results[0], retry=results[1], stored=count)))
    finally:
        store.close()
