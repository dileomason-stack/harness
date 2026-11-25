"""Houses: every place the House hunter found, as something you can act on.

Each search ends with a JSON list of listings; merge() folds it into brain/housing/houses.json, keeping
what you've set yourself (status, note). The dashboard and phone show them as cards with Call / Email /
Map buttons; Home shows upcoming showings; you get a ping 2 hours before a showing you said you're going to.

Status: new → want (want to see it) → called → going (going to a showing) → applied, or passed (not for us).
"""
from __future__ import annotations

import json
import re
import threading
from datetime import date, datetime, timedelta

from .config import BRAIN_DIR

FILE = BRAIN_DIR / "housing" / "houses.json"
STATUSES = ["new", "want", "called", "going", "applied", "passed"]
_lock = threading.Lock()


def key(address: str) -> str:
    """'678 E. Foothill Blvd' and '678 E Foothill Boulevard' are the same house."""
    a = re.sub(r"[^a-z0-9# ]", " ", address.lower())
    for long, short in (("street", "st"), ("boulevard", "blvd"), ("drive", "dr"), ("avenue", "ave"), ("lane", "ln"),
                        ("road", "rd"), ("east", "e"), ("west", "w"), ("north", "n"), ("south", "s"), ("unit", "#")):
        a = re.sub(rf"\b{long}\b", short, a)
    return re.sub(r"\s+", "-", a.strip())


def _load() -> list[dict]:
    try:
        return json.loads(FILE.read_text())
    except (OSError, json.JSONDecodeError):
        return []


def _save(items: list[dict]) -> None:
    FILE.parent.mkdir(parents=True, exist_ok=True)
    FILE.write_text(json.dumps(items, indent=2))


FIELDS = ["address", "beds", "baths", "rent", "lease_start", "distance", "who", "phone", "email", "link", "why",
          "fit", "showing"]


def merge(listings: list[dict]) -> dict:
    """Fold one search's listings in. Returns {"new": n, "updated": n}."""
    today = date.today().isoformat()
    with _lock:
        items = {h["id"]: h for h in _load()}
        new = updated = 0
        for raw in listings:
            if not str(raw.get("address", "")).strip():
                continue
            k = key(raw["address"])
            fresh = {f: raw.get(f) for f in FIELDS if raw.get(f) not in (None, "")}
            if k in items:
                items[k].update(fresh)
                items[k]["last_seen"] = today
                updated += 1
            else:
                items[k] = {"id": k, **fresh, "status": "new", "note": "", "first_seen": today, "last_seen": today}
                new += 1
        _save(list(items.values()))
    return {"new": new, "updated": updated}


def _showing_at(h: dict) -> datetime | None:
    try:
        return datetime.fromisoformat(h["showing"]) if h.get("showing") else None
    except ValueError:
        return None


def listing() -> list[dict]:
    """Upcoming showings first, then what you're working on, then new, then the rest. Passed last."""
    now = datetime.now()
    order = {"going": 0, "want": 1, "called": 2, "new": 3, "applied": 4, "passed": 9}

    def sort_key(h):
        s = _showing_at(h)
        upcoming = s is not None and s > now and h.get("status") != "passed"
        return (h.get("status") == "passed", not upcoming, s or datetime.max, order.get(h.get("status"), 5),
                h.get("fit") != "best", h.get("rent") or 99999)
    items = _load()
    for h in items:
        s = _showing_at(h)
        h["showing_passed"] = bool(s and s < now)
    return sorted(items, key=sort_key)


def update(hid: str, status: str | None = None, note: str | None = None) -> dict:
    with _lock:
        items = _load()
        for h in items:
            if h["id"] == hid:
                if status is not None:
                    if status not in STATUSES:
                        raise ValueError(f"status must be one of {STATUSES}")
                    h["status"] = status
                    if status != "going":
                        h.pop("reminded", None)
                if note is not None:
                    h["note"] = note.strip()[:1000]
                _save(items)
                return h
    raise KeyError(hid)


def ics(hid: str) -> str:
    """A calendar file for a house's showing (tap it on the iPhone to add to Calendar)."""
    h = next(x for x in _load() if x["id"] == hid)
    start = _showing_at(h)
    if not start:
        raise ValueError("No showing time for this house.")
    end = start + timedelta(minutes=30)
    fmt = "%Y%m%dT%H%M%S"
    desc = f"{h.get('who', '')} {h.get('phone', '')}. Be early: showings are short and they don't wait. {h.get('link', '')}"
    esc = lambda t: str(t).replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,").replace("\n", "\\n")  # noqa: E731
    return "\r\n".join([
        "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//harness//houses//EN", "BEGIN:VEVENT",
        f"UID:{hid}-{start:%Y%m%d%H%M}@harness", f"DTSTAMP:{datetime.utcnow():%Y%m%dT%H%M%SZ}",
        f"DTSTART;TZID=America/Los_Angeles:{start.strftime(fmt)}", f"DTEND;TZID=America/Los_Angeles:{end.strftime(fmt)}",
        f"SUMMARY:{esc('House showing: ' + h['address'])}", f"LOCATION:{esc(h['address'] + ', San Luis Obispo, CA')}",
        f"DESCRIPTION:{esc(desc)}", "BEGIN:VALARM", "TRIGGER:-PT1H", "ACTION:DISPLAY", "DESCRIPTION:House showing",
        "END:VALARM", "END:VEVENT", "END:VCALENDAR", ""])


def summary() -> str:
    """One line for the Saturday ping."""
    items = [h for h in _load() if h.get("status") != "passed"]
    new = [h for h in items if h.get("status") == "new" and h.get("first_seen") == date.today().isoformat()]
    now = datetime.now()
    soon = sorted((h for h in items if (s := _showing_at(h)) and now < s < now + timedelta(days=8)), key=_showing_at)
    parts = [f"{len(new)} new place{'s' if len(new) != 1 else ''} fit"]
    if soon:
        s = _showing_at(soon[0])
        parts.append(f"next showing {s:%a} {s:%-I:%M%p}".replace("AM", "am").replace("PM", "pm") + f", {soon[0]['address']}")
    return " · ".join(parts)


def needs() -> list[dict]:
    """For Home → Needs you: showings in the next 2 days, and new places to call."""
    now, out = datetime.now(), []
    items = [h for h in _load() if h.get("status") not in ("passed", "applied")]
    for h in items:
        s = _showing_at(h)
        if s and now < s < now + timedelta(days=2):
            when = ("today" if s.date() == now.date() else "tomorrow") + f" {s:%-I:%M%p}".lower()
            out.append({"level": "warn" if h.get("status") == "going" else "info", "title": "HOUSE SHOWING",
                        "subject": f"{h['address']} · {when}",
                        "detail": f"{h.get('rent', '')} · {h.get('who', '')} {h.get('phone', '')}".strip(" ·"),
                        "ts": now.astimezone().isoformat(timespec="seconds"), "house": h["id"], "phone": h.get("phone", "")})
    fresh = [h for h in items if h.get("status") == "new"]
    if fresh:
        out.append({"level": "info", "title": "NEW HOUSES", "subject": f"{len(fresh)} place{'s' if len(fresh) != 1 else ''} to look at",
                    "detail": "Mark the ones you want to see, then call", "ts": (now - timedelta(hours=1)).astimezone().isoformat(timespec="seconds"),
                    "house": "list"})
    return out


def due_reminders() -> list[dict]:
    """Showings you said you're going to, starting within 2 hours, not reminded yet (marks them reminded)."""
    now, out = datetime.now(), []
    with _lock:
        items = _load()
        for h in items:
            s = _showing_at(h)
            if h.get("status") == "going" and s and now < s <= now + timedelta(hours=2) and h.get("reminded") != h["showing"]:
                h["reminded"] = h["showing"]
                out.append(h)
        if out:
            _save(items)
    return out
