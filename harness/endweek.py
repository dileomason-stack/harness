"""End-of-week queue ("use it or lose it").

Your weekly Claude limit resets on a schedule and unused usage doesn't carry over. During the week you
save big jobs here. Near the reset, the harness offers to run them (one at a time, on Opus) and stops
on its own when the week is nearly used up (STOP_AT) or the reset arrives.

Two kinds of job:
  report  read-only: e.g. a deep code review. The answer is saved to brain/reports/.
  edit    safe editing: works on its own branch (see changes.py). Results wait in the Changes tab.
Nothing is ever merged automatically.
"""
from __future__ import annotations

import json
import re
import subprocess
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

from . import changes, plan, sessions
from .config import BRAIN_DIR, HARNESS_ROOT
from .projects import discover_projects, get_project
from .runner import RunConfig

QUEUE_DIR = HARNESS_ROOT / "queue"
STOP_AT = 0.90            # stop starting new jobs at 90% of the weekly limit
OFFER_WITHIN_HOURS = 30   # offer the queue when the reset is this close...
OFFER_IF_UNUSED = 0.30    # ...and at least this much of the week is unused

_state = {"running": False, "started_at": None, "stopped_reason": None}
_lock = threading.Lock()
_caffeinate: subprocess.Popen | None = None


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _path(qid: str) -> Path:
    if not re.fullmatch(r"[a-z0-9-]+", qid):
        raise ValueError("Bad id")
    return QUEUE_DIR / f"{qid}.json"


def items() -> list[dict]:
    if not QUEUE_DIR.exists():
        return []
    return sorted((json.loads(p.read_text()) for p in QUEUE_DIR.glob("*.json")), key=lambda i: i["created_at"])


def _save(item: dict) -> None:
    QUEUE_DIR.mkdir(exist_ok=True)
    _path(item["id"]).write_text(json.dumps(item, indent=2))


def add(project: str, prompt: str, kind: str = "report", model: str = "opus", title: str = "", source: str = "you") -> dict:
    if kind not in ("report", "edit"):
        raise ValueError("kind must be report or edit")
    get_project(project)  # raises if unknown
    slug = re.sub(r"[^a-z0-9]+", "-", (title or prompt).lower()).strip("-")[:30] or "job"
    item = {"id": f"{datetime.now():%Y%m%d-%H%M%S}-{slug}-{uuid.uuid4().hex[:4]}", "title": title or prompt[:80],
            "project": project, "prompt": prompt, "kind": kind, "model": model, "status": "queued",
            "source": source, "created_at": _now(), "run_id": None, "change_id": None, "output": None}
    _save(item)
    return item


def remove(qid: str) -> None:
    p = _path(qid)
    if p.exists() and json.loads(p.read_text())["status"] != "running":
        p.unlink()


def suggestions() -> list[dict]:
    """Big, useful jobs for projects you've been active in (last 14 days) that aren't queued already."""
    queued = {(i["project"], i["title"]) for i in items() if i["status"] in ("queued", "running")}
    active: list[str] = []
    since = datetime.now(timezone.utc) - timedelta(days=14)
    for p in discover_projects():
        if not p.is_git:
            continue
        recent = subprocess.run(["git", "log", "-1", f"--since={since.isoformat()}", "--format=%h"], cwd=p.path,
                                capture_output=True, text=True, timeout=10).stdout.strip()
        if recent:
            active.append(p.name)
    for s in sessions.recent_sessions(hours=24 * 14):
        if (name := sessions.main_project(s)) and name not in active:
            active.append(name)
    out = []
    for name in active[:5]:
        for title, kind, prompt in (
            (f"Deep code review: {name}", "report",
             "Do a thorough code review of this whole project. Find real bugs, risky code (data loss, crashes, "
             "security), dead code, and missing tests. Rank findings by impact, with file and line, and a concrete fix "
             "for each. Don't change any files."),
            (f"Write missing tests: {name}", "edit",
             "Find the most important untested logic in this project and add focused tests for it, following the "
             "project's existing test setup. Don't change app code; if something looks buggy, note it in your summary."),
        ):
            if (name, title) not in queued:
                out.append({"project": name, "title": title, "kind": kind, "prompt": prompt, "model": "opus"})
    return out


def _start_item(item: dict, manager) -> None:
    project = get_project(item["project"])
    change = None
    if item["kind"] == "edit":
        change, project = changes.start(item["project"], item["prompt"])
    cfg = RunConfig(project=project, prompt=item["prompt"], model=item["model"],
                    max_turns=40 if item["kind"] == "edit" else 30, token_budget=1_500_000,
                    profile="edit" if change else "read", change_id=change["id"] if change else None)
    live = manager.start(cfg)
    if change:
        changes.attach_run(change["id"], live.run_id)
    item.update(status="running", run_id=live.run_id, change_id=change["id"] if change else None, started_at=_now())
    _save(item)


def finish(meta: dict) -> None:
    """on_finish hook: mark the job done and save report output."""
    for item in items():
        if item.get("run_id") != meta.get("run_id"):
            continue
        item["status"] = "done" if meta.get("status") == "done" else "failed"
        item["finished_at"] = _now()
        item["tokens"] = meta.get("tokens_used")
        if item["kind"] == "report" and meta.get("result"):
            folder = BRAIN_DIR / "reports"
            folder.mkdir(parents=True, exist_ok=True)
            slug = re.sub(r"[^a-z0-9]+", "-", item["title"].lower()).strip("-")[:50]
            path = folder / f"{datetime.now():%Y-%m-%d}-{slug}.md"
            path.write_text(f"# {item['title']}\n\n- end-of-week queue · {item['model']} · run {meta['run_id']}\n\n"
                            + meta["result"].strip() + "\n")
            item["output"] = str(path.relative_to(BRAIN_DIR))
        elif item["kind"] == "edit":
            item["output"] = f"change {item.get('change_id')}"
        _save(item)


def offer() -> dict | None:
    """Is it time to suggest running the queue? (reset is close and plenty is unused)"""
    p = plan.current()
    week = (p or {}).get("week")
    if not week or _state["running"]:
        return None
    hours_left = (datetime.fromisoformat(week["resets_at"]) - datetime.now(timezone.utc)).total_seconds() / 3600
    unused = 1 - week["used"]
    if 0 < hours_left <= OFFER_WITHIN_HOURS and unused >= OFFER_IF_UNUSED:
        return {"unused": unused, "resets_at": week["resets_at"], "hours_left": hours_left,
                "queued": sum(1 for i in items() if i["status"] == "queued")}
    return None


def state() -> dict:
    return dict(_state)


def start(manager) -> None:
    global _caffeinate
    with _lock:
        if _state["running"]:
            return
        _state.update(running=True, started_at=_now(), stopped_reason=None)
        try:  # keep the Mac awake while the queue runs
            _caffeinate = subprocess.Popen(["caffeinate", "-i"])
        except OSError:
            _caffeinate = None
    threading.Thread(target=_worker, args=(manager,), daemon=True).start()


def stop(reason: str = "stopped by you") -> None:
    global _caffeinate
    with _lock:
        _state.update(running=False, stopped_reason=reason)
        if _caffeinate:
            _caffeinate.terminate()
            _caffeinate = None


def _worker(manager) -> None:
    """Start the next job whenever nothing from the queue is running, until done, nearly used up, or reset."""
    reset_at = ((plan.current() or {}).get("week") or {}).get("resets_at")
    while _state["running"]:
        running = [i for i in items() if i["status"] == "running"]
        for i in running:  # a job whose run vanished (server restart): mark it failed
            live = manager.runs.get(i["run_id"] or "")
            if live is None or live.done:
                if live is None:
                    i["status"] = "failed"
                    _save(i)
        if not any(i["status"] == "running" for i in items()):
            week = ((plan.current(refresh_if_stale=True) or {}).get("week") or {})
            if week.get("used", 0) >= STOP_AT:
                stop(f"weekly usage reached {week['used']:.0%}")
                break
            if reset_at and datetime.now(timezone.utc) >= datetime.fromisoformat(reset_at):
                stop("the weekly limit reset")
                break
            nxt = next((i for i in items() if i["status"] == "queued"), None)
            if nxt is None:
                stop("the queue is done")
                break
            try:
                _start_item(nxt, manager)
            except Exception as e:  # e.g. too many agents already running: try again shortly
                if "Already running" not in str(e):
                    nxt.update(status="failed", error=str(e)[:300])
                    _save(nxt)
        time.sleep(15)
