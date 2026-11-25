"""Schedules: run agents on a timer, so their results are waiting for you.

  - Daily review: every day at a set time (default 8:00 AM). If the Mac was asleep then, it runs as soon
    as the Mac wakes up that day. It won't run twice in one day (a review you started by hand counts).
  - Brain gardener: once a week (default Sunday 9:00 AM). If that time was missed, it runs at the next
    chance, as long as it hasn't run since.
  - House hunter: once a week (default Saturday 10:00 AM, after Cal West posts the week's showings on Friday).
All of them are skipped while your 5-hour plan window is nearly used up (they try again later).
Also once a day: a backup of the brain, chats and drafts to iCloud Drive (harness/backup.py, no AI).
Settings live in workspace/settings.json under "schedule"; change them from the dashboard or the API.
"""
from __future__ import annotations

import json
import threading
import time
from datetime import datetime, timedelta

from . import gardener, plan, review
from .config import HARNESS_ROOT
from .runner import list_runs

SETTINGS = HARNESS_ROOT / "workspace" / "settings.json"
DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
DEFAULTS = {"daily_review": {"on": True, "time": "08:00"},
            "gardener": {"on": True, "day": "sun", "time": "09:00"},
            # Cal West posts the coming week's showings on Fridays: check Saturday morning.
            "house_hunter": {"on": True, "day": "sat", "time": "10:00"}}


def _weekly_jobs() -> dict:
    """Weekly agents: how to tell one of its runs apart, and how to start one."""
    from . import agents  # (agents imports this module)
    return {
        "gardener": (lambda m: m.get("project") == gardener.GARDENER.name, gardener.config),
        "house_hunter": (lambda m: str(m.get("prompt", "")).startswith(agents.HOUSE_MARK), agents.house_config),
    }
SKIP_IF_5H_USED = 0.9


def settings() -> dict:
    try:
        saved = json.loads(SETTINGS.read_text()).get("schedule", {})
    except (OSError, json.JSONDecodeError):
        saved = {}
    return {job: {**DEFAULTS[job], **saved.get(job, {})} for job in DEFAULTS}


def update(job: str, changes: dict) -> dict:
    if job not in DEFAULTS:
        raise ValueError(f"Unknown schedule {job!r}")
    if "time" in changes:
        datetime.strptime(changes["time"], "%H:%M")  # raises ValueError if not like 08:00
    if "day" in changes and changes["day"] not in DAYS:
        raise ValueError(f"day must be one of {DAYS}")
    try:
        data = json.loads(SETTINGS.read_text())
    except (OSError, json.JSONDecodeError):
        data = {}
    sched = data.setdefault("schedule", {})
    sched[job] = {**settings()[job], **{k: v for k, v in changes.items() if k in DEFAULTS[job]}}
    SETTINGS.parent.mkdir(parents=True, exist_ok=True)
    SETTINGS.write_text(json.dumps(data, indent=2))
    return settings()


def _at(day: datetime, hhmm: str) -> datetime:
    h, m = map(int, hhmm.split(":"))
    return day.replace(hour=h, minute=m, second=0, microsecond=0)


def _last_started(project: str | None = None, match=None) -> datetime | None:
    """When this agent last started (local time), whether by schedule or by hand."""
    for meta in list_runs(500):  # newest first
        if (match(meta) if match else meta.get("project") == project):
            return datetime.fromisoformat(meta["started_at"]).astimezone().replace(tzinfo=None)
    return None


def next_runs(now: datetime | None = None) -> dict:
    """When each schedule fires next (for the dashboard)."""
    now = now or datetime.now()
    s, out = settings(), {}
    d = s["daily_review"]
    if d["on"]:
        t = _at(now, d["time"])
        out["daily_review"] = (t if t > now else t + timedelta(days=1)).isoformat(timespec="minutes")
    for job in _weekly_jobs():
        g = s[job]
        if g["on"]:
            t = _at(now, g["time"]) + timedelta(days=(DAYS.index(g["day"]) - now.weekday()) % 7)
            out[job] = (t if t > now else t + timedelta(days=7)).isoformat(timespec="minutes")
    return out


def due(now: datetime | None = None) -> list[str]:
    """Which jobs should start right now."""
    now = now or datetime.now()
    s, jobs = settings(), []

    d = s["daily_review"]
    if d["on"] and now >= _at(now, d["time"]):
        last = _last_started(review.REVIEW.name)
        if not last or last.date() < now.date():
            jobs.append("daily_review")

    for job, (match, _) in _weekly_jobs().items():
        g = s[job]
        if not g["on"]:
            continue
        # the most recent scheduled moment that has already passed
        moment = _at(now, g["time"]) - timedelta(days=(now.weekday() - DAYS.index(g["day"])) % 7)
        if moment > now:
            moment -= timedelta(days=7)
        last = _last_started(match=match)
        if not last or last < moment:
            jobs.append(job)
    return jobs


def _plan_nearly_used() -> bool:
    five = (plan.current() or {}).get("five_hour") or {}
    return five.get("used", 0) >= SKIP_IF_5H_USED


def keep_running(manager, every: float = 60) -> None:
    """Background: check once a minute and start whatever is due."""
    from .manager import TooManyRuns
    configs = {"daily_review": review.config, **{j: start for j, (_, start) in _weekly_jobs().items()}}

    def loop():
        time.sleep(20)  # let the server finish starting
        while True:
            try:
                from . import backup  # once a day, no AI: copy the brain etc. to iCloud Drive
                if backup.due():
                    backup.run()
            except Exception:
                pass
            try:
                from . import notify
                notify.house_reminders()  # a ping 2 hours before a showing you're going to
            except Exception:
                pass
            try:
                jobs = due()
                if jobs and not _plan_nearly_used():
                    for job in jobs:
                        try:
                            manager.start(configs[job]())
                        except TooManyRuns:
                            break  # busy: try again next minute
            except Exception:
                pass
            time.sleep(every)
    threading.Thread(target=loop, daemon=True).start()
