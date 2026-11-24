"""Backup: copy everything the harness has learned to iCloud Drive, once a day.

The code is in git; this covers what git ignores (it's personal): the brain, chats, Showcase drafts,
changes, queue, the usage ledger and run logs. A few MB in total.
Copies go to iCloud Drive/Harness Backup/, so they're on Apple's servers and your other devices too.
Nothing is ever deleted from the backup, so a note deleted by mistake can still be found there.
To restore on a new Mac: clone the code, then copy these folders back into ~/Developer/harness.
"""
from __future__ import annotations

import json
import subprocess
from datetime import datetime
from pathlib import Path

from .config import HARNESS_ROOT

DEST = Path.home() / "Library" / "Mobile Documents" / "com~apple~CloudDocs" / "Harness Backup"
FOLDERS = ["brain", "threads", "showcase", "changes", "queue", "usage", "runs",
           "workspace/ask/uploads"]  # files you attached (phone screenshots etc.)
STAMP = HARNESS_ROOT / "workspace" / "last_backup.json"


def last() -> dict | None:
    try:
        return json.loads(STAMP.read_text())
    except (OSError, json.JSONDecodeError):
        return None


def run() -> dict:
    if not DEST.parent.exists():
        raise RuntimeError("iCloud Drive isn't turned on for this Mac.")
    DEST.mkdir(exist_ok=True)
    copied = []
    for name in FOLDERS:
        src = HARNESS_ROOT / name
        if src.exists():
            (DEST / name).mkdir(parents=True, exist_ok=True)
            # -a keeps dates; no --delete, so the backup never loses something you deleted locally
            subprocess.run(["rsync", "-a", f"{src}/", f"{DEST / name}/"], check=True, timeout=300)
            copied.append(name)
    for extra in [Path.home() / ".claude" / "CLAUDE.md", Path.home() / ".claude" / "commands" / "handoff.md"]:
        if extra.exists():
            (DEST / "claude-config").mkdir(exist_ok=True)
            subprocess.run(["cp", str(extra), str(DEST / "claude-config" / extra.name)], check=True, timeout=30)
    size = subprocess.run(["du", "-sh", str(DEST)], capture_output=True, text=True).stdout.split("\t")[0]
    info = {"at": datetime.now().isoformat(timespec="seconds"), "folders": copied, "size": size, "to": str(DEST)}
    STAMP.parent.mkdir(parents=True, exist_ok=True)
    STAMP.write_text(json.dumps(info, indent=2))
    return info


def due() -> bool:
    info = last()
    return not info or info["at"][:10] < datetime.now().date().isoformat()
