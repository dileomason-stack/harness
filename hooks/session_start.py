"""SessionStart hook: when you open Claude Code in a project, hand it that project's latest handoff.

Claude Code runs this at the start of every chat (and after /clear). If the project has a "Handoff:"
note in the brain from the last 3 days, it's added to the chat's context, so Claude picks up where you
left off without having to remember to look. Otherwise it adds nothing (zero tokens).
Standard library only, so it starts fast. Never blocks Claude Code: any error = add nothing.
"""
import json
import re
import sys
import time
from pathlib import Path

HARNESS = Path(__file__).resolve().parent.parent
SESSIONS = HARNESS / "brain" / "sessions"
PROJECTS = Path.home() / "Developer"
MAX_AGE_DAYS = 3
MAX_CHARS = 4000


def main() -> None:
    event = json.load(sys.stdin)
    if event.get("source") not in ("startup", "clear"):
        return  # resumed or compacted chats already have their context
    cwd = event.get("cwd") or ""
    root = str(PROJECTS) + "/"
    if not cwd.startswith(root):
        return
    project = cwd[len(root):].split("/", 1)[0]
    key = f"-{re.sub(r'[^A-Za-z0-9-]+', '-', project).strip('-')}-handoff-".lower()
    cutoff = time.time() - MAX_AGE_DAYS * 86400
    notes = [p for p in SESSIONS.glob("*.md") if key in p.name.lower() and p.stat().st_mtime >= cutoff]
    if not notes:
        return
    newest = max(notes, key=lambda p: p.stat().st_mtime)
    text = newest.read_text()[:MAX_CHARS]
    context = (f"Latest handoff for {project} (brain note sessions/{newest.name}, loaded automatically by "
               f"Mason's harness; no need to brain_read it again). Use it if he's continuing that work; "
               f"ignore it for unrelated questions.\n\n{text}")
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "SessionStart", "additionalContext": context}}))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
