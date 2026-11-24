"""Add (or with --remove, take out) the harness SessionStart hook in ~/.claude/settings.json.

Only touches its own entry; everything else in your settings is left exactly as it was.
"""
import json
import sys
from pathlib import Path

SETTINGS = Path.home() / ".claude" / "settings.json"
SCRIPT = Path(__file__).resolve().parent / "session_start.py"
COMMAND = f"python3 {SCRIPT}"

data = json.loads(SETTINGS.read_text()) if SETTINGS.exists() else {}
hooks = data.setdefault("hooks", {})
groups = [g for g in hooks.get("SessionStart", [])
          if not any(str(SCRIPT) in h.get("command", "") for h in g.get("hooks", []))]
if "--remove" not in sys.argv:
    groups.append({"hooks": [{"type": "command", "command": COMMAND, "timeout": 10}]})
if groups:
    hooks["SessionStart"] = groups
else:
    hooks.pop("SessionStart", None)
if not hooks:
    data.pop("hooks", None)
SETTINGS.write_text(json.dumps(data, indent=2) + "\n")
print("Removed" if "--remove" in sys.argv else "Installed", "the harness SessionStart hook in", SETTINGS)
