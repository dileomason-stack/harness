"""Lifetime token usage, kept in a ledger the harness owns.

Claude Code deletes old session logs after a while, so the harness copies each log's per-day token
totals into usage/ledger.json and keeps them forever. Lifetime = everything in the ledger.

Counts every Claude Code log on this Mac: your sessions, their subagents, and harness runs.
claude.ai chats aren't included (they live on Anthropic's servers).
"""
from __future__ import annotations

import json
import threading
import time
from datetime import date, timedelta

from . import sessions
from .config import HARNESS_ROOT

LEDGER = HARNESS_ROOT / "usage" / "ledger.json"
_lock = threading.Lock()
_summary: dict = {}


def _load() -> dict:
    try:
        return json.loads(LEDGER.read_text())
    except (OSError, json.JSONDecodeError):
        return {}


def update() -> dict:
    """Read new lines from every session log, fold them into the ledger, return the summary."""
    with _lock:
        ledger = _load()
        changed = False
        for path in sessions.CLAUDE_PROJECTS.rglob("*.jsonl"):
            try:
                s = sessions._refresh(path)
            except OSError:
                continue
            if not s.tokens_by_day:
                continue
            key = str(path.relative_to(sessions.CLAUDE_PROJECTS))
            entry = ledger.setdefault(key, {"days": {}, "first": s.first_ts})
            for day, total in s.tokens_by_day.items():
                row = [total, s.new_tokens_by_day.get(day, 0)]
                old = entry["days"].get(day)
                # Only ever grow: a rewritten or trimmed log must not lower what was recorded.
                if old is None or row[0] > old[0]:
                    entry["days"][day] = row
                    changed = True
            if s.first_ts and (not entry.get("first") or s.first_ts < entry["first"]):
                entry["first"], changed = s.first_ts, True
        if changed:
            LEDGER.parent.mkdir(exist_ok=True)
            LEDGER.write_text(json.dumps(ledger))
        return _summarize(ledger)


def _summarize(ledger: dict) -> dict:
    week_start = (date.today() - timedelta(days=6)).isoformat()
    total = new = week = week_new = 0
    first = None
    for entry in ledger.values():
        for day, (t, n) in entry["days"].items():
            total += t
            new += n
            if day >= week_start:
                week += t
                week_new += n
        if entry.get("first") and (first is None or entry["first"] < first):
            first = entry["first"]
    global _summary
    _summary = {"lifetime": total, "lifetime_new": new, "week": week, "week_new": week_new,
                "since": first, "logs": len(ledger)}
    return _summary


def summary() -> dict:
    return _summary or _summarize(_load())


def keep_updated(every: float = 60) -> None:
    """Refresh the ledger in the background while the server runs."""
    def loop():
        while True:
            try:
                update()
            except Exception:
                pass
            time.sleep(every)
    threading.Thread(target=loop, daemon=True).start()
