"""Phone pings: the same "Claude finished" / "ready to review" notifications, on your iPhone.

Uses standard web push (no extra app, no account): the Harness web app on your Home Screen asks
permission once, and the phone gives us an address to send to. Messages are encrypted for your
phone before they leave the Mac; Apple's push service only delivers them.

Keys and phone addresses live in workspace/push/ (git-ignored, never backed up to GitHub).
"""
from __future__ import annotations

import base64
import json
import threading

from cryptography.hazmat.primitives import serialization
from py_vapid import Vapid
from pywebpush import WebPushException, webpush

from .config import HARNESS_ROOT

FOLDER = HARNESS_ROOT / "workspace" / "push"
KEY = FOLDER / "vapid_private.pem"
SUBS = FOLDER / "subscriptions.json"
CONTACT = "mailto:harness@localhost"  # web push wants a contact; a placeholder, never your real email
_lock = threading.Lock()


def _vapid() -> Vapid:
    FOLDER.mkdir(parents=True, exist_ok=True)
    if not KEY.exists():
        v = Vapid()
        v.generate_keys()
        v.save_key(str(KEY))
        KEY.chmod(0o600)
    return Vapid.from_file(str(KEY))


def public_key() -> str:
    """What the phone needs to subscribe (URL-safe base64, no padding)."""
    raw = _vapid().public_key.public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _subs() -> list[dict]:
    try:
        return json.loads(SUBS.read_text())
    except (OSError, json.JSONDecodeError):
        return []


def _save(subs: list[dict]) -> None:
    FOLDER.mkdir(parents=True, exist_ok=True)
    SUBS.write_text(json.dumps(subs, indent=2))


def subscribe(sub: dict) -> int:
    if not str(sub.get("endpoint", "")).startswith("https://") or not sub.get("keys"):
        raise ValueError("That isn't a push subscription.")
    with _lock:
        subs = [s for s in _subs() if s["endpoint"] != sub["endpoint"]] + [{"endpoint": sub["endpoint"], "keys": sub["keys"]}]
        _save(subs)
    return len(subs)


def unsubscribe(endpoint: str) -> None:
    with _lock:
        _save([s for s in _subs() if s["endpoint"] != endpoint])


def count() -> int:
    return len(_subs())


def send(title: str, body: str, url: str = "/") -> int:
    """Ping every subscribed phone. Returns how many got it. Dead subscriptions are dropped."""
    subs = _subs()
    if not subs:
        return 0
    payload = json.dumps({"title": title[:120], "body": body[:240], "url": url})
    sent, dead = 0, []
    for s in subs:
        try:
            webpush(s, payload, vapid_private_key=str(KEY), vapid_claims={"sub": CONTACT}, ttl=3600, timeout=10)
            sent += 1
        except WebPushException as e:
            if e.response is not None and e.response.status_code in (404, 410):
                dead.append(s["endpoint"])
        except Exception:
            pass
    if dead:
        with _lock:
            _save([s for s in _subs() if s["endpoint"] not in dead])
    return sent
