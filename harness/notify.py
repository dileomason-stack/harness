"""Mac notifications: a ping when Claude finishes, so you don't have to watch.

  - a Claude Code session goes from working to "your turn" (anywhere: terminal, desktop app, IDE)
  - a harness job finishes that you'd otherwise wait on: daily review, release check, change ready,
    end-of-week queue job, brain gardener
Turn it off with the bell button in the dashboard (saved in workspace/settings.json).
"""
from __future__ import annotations

import json
import subprocess
import threading
import time

from . import push, sessions
from .config import HARNESS_ROOT
from .runner import list_runs

SETTINGS = HARNESS_ROOT / "workspace" / "settings.json"


def enabled() -> bool:
    try:
        return json.loads(SETTINGS.read_text()).get("notifications", True)
    except (OSError, json.JSONDecodeError):
        return True


def set_enabled(on: bool) -> None:
    SETTINGS.parent.mkdir(parents=True, exist_ok=True)
    try:
        data = json.loads(SETTINGS.read_text())
    except (OSError, json.JSONDecodeError):
        data = {}
    data["notifications"] = on
    SETTINGS.write_text(json.dumps(data, indent=2))


def send(title: str, message: str, url: str = "/") -> None:
    if not enabled():
        return
    threading.Thread(target=push.send, args=(title, message, url), daemon=True).start()  # your phone, if you turned it on
    esc = lambda t: t.replace("\\", "\\\\").replace('"', '\\"')[:200]  # noqa: E731
    subprocess.run(["osascript", "-e", f'display notification "{esc(message)}" with title "{esc(title)}" sound name "Glass"'],
                   capture_output=True, timeout=10)


def after_run(meta: dict) -> None:
    """on_finish hook: announce the harness jobs worth announcing (not every Ask reply)."""
    project, status = meta.get("project"), meta.get("status")
    if status not in ("done", "error", "over_budget"):
        return
    prompt = str(meta.get("prompt", ""))
    cid = meta.get("change_id") or meta.get("review_of")
    if cid:  # the auto-fixer sends its own pings; skip the generic "ready to review" ones
        try:
            from . import changes
            if changes.load(cid).get("auto"):
                return
        except Exception:
            pass
    if project == "Daily review":
        send("Daily review ready", "Your Top 3 for today is on the Monitor.")
    elif project == "Brain gardener":
        send("Brain gardener done", "New suggestions are waiting in Brain → To review.")
    elif prompt.startswith("Release check for "):
        send("Release check done", f"{project}: checklist saved in Brain → Release checks.")
    elif meta.get("change_id"):
        send("Change ready to review", f"{project}: {prompt[:80]}")
    elif meta.get("review_of"):
        send("Reviewer finished", f"{project}: verdict is on the Changes tab.")
    elif prompt.startswith("Bug hunt for "):
        send("Bug hunt done", f"{project}: report is on Agents → Bug hunter.")
    elif prompt.startswith("Application help: "):
        send("Application draft ready", "Agents → Application helper.")
    elif prompt.startswith("House hunt: "):
        from . import houses
        send("House hunt done", houses.summary(), "/#houses")


def house_reminders() -> None:
    """Called every minute: a ping 2 hours before a showing you said you're going to."""
    from . import houses
    for h in houses.due_reminders():
        when = h["showing"][11:16]
        send(f"House showing at {when}", f"{h['address']} · be early, they don't wait · {h.get('phone', '')}".strip(" ·"), "/#houses")


def watch_sessions(every: float = 5) -> None:
    """Background: notice Claude Code sessions finishing their turn."""
    def loop():
        last: dict[str, str] = {}
        first = True
        while True:
            try:
                own = {m["session_id"] for m in list_runs(1000) if m.get("session_id")}
                for s in sessions.recent_sessions(hours=6, exclude=own):
                    status = s.status()
                    if not first and last.get(s.session_id) == "working" and status == "waiting":
                        where = sessions.main_project(s) or "Claude Code"
                        send(f"Claude finished · {where}", s.label)
                    last[s.session_id] = status
                first = False
            except Exception:
                pass
            time.sleep(every)
    threading.Thread(target=loop, daemon=True).start()
