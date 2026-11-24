"""Add (or remove) the red-tab hooks in ~/.claude/settings.json. Backs the file up first.

  python hooks/install.py           add them
  python hooks/install.py --remove  take them out again
"""
import json
import shutil
import sys
import time
from pathlib import Path

SETTINGS = Path.home() / ".claude" / "settings.json"
SCRIPT = Path(__file__).resolve().parent / "attention.sh"
EVENTS = {"Stop": "on", "Notification": "on", "UserPromptSubmit": "off", "PostToolUse": "off"}


def ours(group: dict) -> bool:
    return any(str(SCRIPT) in h.get("command", "") for h in group.get("hooks", []))


settings = json.loads(SETTINGS.read_text()) if SETTINGS.exists() else {}
backup = SETTINGS.with_name(f"settings.backup-{time.strftime('%Y%m%d-%H%M%S')}.json")
if SETTINGS.exists():
    shutil.copy(SETTINGS, backup)

hooks = settings.setdefault("hooks", {})
for event, mode in EVENTS.items():
    groups = [g for g in hooks.get(event, []) if not ours(g)]  # drop old copies of ours, keep anything else
    if "--remove" not in sys.argv:
        groups.append({"hooks": [{"type": "command", "command": f"{SCRIPT} {mode}", "timeout": 10}]})
    if groups:
        hooks[event] = groups
    else:
        hooks.pop(event, None)
if not hooks:
    settings.pop("hooks")

SETTINGS.write_text(json.dumps(settings, indent=2) + "\n")
print(("Removed" if "--remove" in sys.argv else "Added") + f" the red-tab hooks. Backup: {backup.name}")
print("New Claude Code sessions pick this up; restart open ones (or type /hooks) to load it.")
