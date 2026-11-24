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
from pathlib import Path

from . import sessions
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


def send(title: str, message: str) -> None:
    if not enabled():
        return
    esc = lambda t: t.replace("\\", "\\\\").replace('"', '\\"')[:200]  # noqa: E731
    subprocess.run(["osascript", "-e", f'display notification "{esc(message)}" with title "{esc(title)}" sound name "Glass"'],
                   capture_output=True, timeout=10)


def after_run(meta: dict) -> None:
    """on_finish hook: announce the harness jobs worth announcing (not every Ask reply)."""
    project, status = meta.get("project"), meta.get("status")
    if status not in ("done", "error", "over_budget"):
        return
    prompt = str(meta.get("prompt", ""))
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


def tab_tint_on() -> bool:
    """Are the red-tab hooks installed? Then a finished session shows in its Terminal tab instead of a popup."""
    try:
        return "attention.sh" in (Path.home() / ".claude" / "settings.json").read_text()
    except OSError:
        return False


def watch_sessions(every: float = 5) -> None:
    """Background: notice Claude Code sessions finishing their turn (popup, unless tabs turn red instead)."""
    def loop():
        last: dict[str, str] = {}
        first = True
        while True:
            try:
                own = {m["session_id"] for m in list_runs(1000) if m.get("session_id")}
                for s in sessions.recent_sessions(hours=6, exclude=own):
                    status = s.status()
                    if (not first and last.get(s.session_id) == "working" and status == "waiting"
                            and not (s.entrypoint == "cli" and tab_tint_on())):
                        where = sessions.main_project(s) or "Claude Code"
                        send(f"Claude finished · {where}", s.label)
                    last[s.session_id] = status
                first = False
            except Exception:
                pass
            time.sleep(every)
    threading.Thread(target=loop, daemon=True).start()
