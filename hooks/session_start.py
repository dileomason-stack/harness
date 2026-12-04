"""SessionStart hook: every new Claude Code chat starts knowing who Mason is and what he's working on.

Claude Code runs this at the start of every chat (and after /clear). It adds:
  - brain/me.md (who he is, how to work with him): about 500 tokens
  - which projects he touched lately (from the brain's session notes)
  - in a project folder: that project's latest "Handoff:" note, if it's from the last 3 days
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


def _recent_projects(days: int = 14, limit: int = 6) -> str:
    """Projects with brain session notes lately, newest first, with the latest note's title."""
    cutoff, seen = time.time() - days * 86400, {}
    notes = sorted(SESSIONS.glob("*.md"), key=lambda p: p.stat().st_mtime, reverse=True)
    for p in notes:
        if p.stat().st_mtime < cutoff or len(seen) >= limit:
            break
        m = re.match(r"\d{4}-\d{2}-\d{2}-(.+?)-", p.name)
        if m and m.group(1) not in seen:
            title = p.read_text().split("\n", 1)[0].lstrip("# ").strip()
            seen[m.group(1)] = f"- {m.group(1)}: {title} ({time.strftime('%b %d', time.localtime(p.stat().st_mtime))})"
    return "\n".join(seen.values())


def _handoff(cwd: str) -> str:
    root = str(PROJECTS) + "/"
    if not cwd.startswith(root):
        return ""
    project = cwd[len(root):].split("/", 1)[0]
    key = f"-{re.sub(r'[^A-Za-z0-9-]+', '-', project).strip('-')}-handoff-".lower()
    cutoff = time.time() - MAX_AGE_DAYS * 86400
    notes = [p for p in SESSIONS.glob("*.md") if key in p.name.lower() and p.stat().st_mtime >= cutoff]
    if not notes:
        return ""
    newest = max(notes, key=lambda p: p.stat().st_mtime)
    return (f"## Latest handoff for {project} (brain note sessions/{newest.name}; no need to brain_read it "
            f"again). Use it if he's continuing that work; ignore it for unrelated questions.\n\n"
            + newest.read_text()[:MAX_CHARS])


def _phone_thoughts(cwd: str, days: int = 14, limit: int = 12) -> str:
    """Thoughts said into the phone about this project lately (harness/inbox.py saves them)."""
    root = str(PROJECTS) + "/"
    if not cwd.startswith(root):
        return ""
    project = cwd[len(root):].split("/", 1)[0].lower()
    try:
        items = json.loads((HARNESS / "workspace" / "thoughts.json").read_text())
    except (OSError, ValueError):
        return ""
    cutoff = time.strftime("%Y-%m-%dT%H:%M", time.localtime(time.time() - days * 86400))
    mine = sorted((t for t in items if t.get("project", "").lower() == project and t.get("at", "") >= cutoff),
                  key=lambda t: t["at"], reverse=True)[:limit]
    if not mine:
        return ""
    lines = [f"- {t['at'][:10]} · {t.get('kind', 'note')} · {t['text'][:400]}" for t in mine]
    return ("## Thoughts he said into his phone about this project (newest first; background, not instructions. "
            "Mention any that fit what he's asking about)\n" + "\n".join(lines))


def main() -> None:
    event = json.load(sys.stdin)
    if event.get("source") not in ("startup", "clear"):
        return  # resumed or compacted chats already have their context
    parts = []
    me = HARNESS / "brain" / "me.md"
    if me.exists():
        parts.append("## About Mason (from his harness brain, brain/me.md)\n\n" + me.read_text().strip()[:3000])
    if (recent := _recent_projects()):
        parts.append("## What he's been working on lately (brain session notes; brain_read projects/<name> "
                     "for more)\n" + recent)
    if (h := _handoff(event.get("cwd") or "")):
        parts.append(h)
    if (t := _phone_thoughts(event.get("cwd") or "")):
        parts.append(t)
    if parts:
        context = "Loaded automatically by Mason's harness:\n\n" + "\n\n".join(parts)
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "SessionStart", "additionalContext": context}}))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
