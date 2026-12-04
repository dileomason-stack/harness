""""Where was I?": a short recap on the Map when you come back to your Mac.

When the Mac wakes up (or the harness starts) after being away a while, the local model (local_ai.py) reads the
latest brain session notes of the projects you touched in the last few days and writes one line each: where it
stands and the next step. Free and private. Without Ollama it shows each project's latest note title instead.
"""
from __future__ import annotations

import json
import re
import threading
import time
from datetime import datetime
from pathlib import Path

from . import inbox, local_ai
from .config import BRAIN_DIR, HARNESS_ROOT

STORE = HARNESS_ROOT / "workspace" / "recap.json"
AWAY_MINUTES = 30      # a gap this long between the harness's once-a-minute checks = the Mac was asleep
MIN_HOURS_BETWEEN = 3  # don't redo it after a short nap
DAYS = 4
MAX_PROJECTS = 5
_last_tick = 0.0
_busy = threading.Lock()

PROMPT = """Someone is sitting back down at their computer. Using ONLY the notes below, tell them where each project
stands so they can pick up quickly. Plain everyday words, no jargon. Reply with JSON only:
{{"projects": [{{"project": "<name>", "where": "<what was last done, max 15 words>", "next": "<the next step, max 12 words, or empty>"}}]}}
Keep the projects in the order given. Don't invent anything that isn't in the notes.

{notes}"""

_PROJECT = re.compile(r"· project \[?\[?([^·\]\n]+?)\]?\]? ·")


def _note_project(text: str) -> str | None:
    m = _PROJECT.search(text[:400])
    return m.group(1).strip() if m else None


def _gist(text: str, limit: int = 1200) -> str:
    """The parts of a session note that matter for picking up: title, next step, open problems, current state."""
    title = text.split("\n", 1)[0].lstrip("# ").strip()
    keep = []
    for m in re.finditer(r"^##+ *(Next step|Next|Open[^\n]*|Current state)\s*\n(.*?)(?=^##|\Z)", text, re.M | re.S | re.I):
        keep.append(m.group(2).strip())
    body = "\n".join(keep) or text.split("\n", 3)[-1]
    return f"{title}\n{body}"[:limit]


def latest_by_project() -> list[tuple[str, list[Path]]]:
    cutoff = time.time() - DAYS * 86400
    notes = sorted((BRAIN_DIR / "sessions").glob("*.md"), key=lambda p: p.stat().st_mtime, reverse=True)
    out: dict[str, list[Path]] = {}
    for p in notes:
        if p.stat().st_mtime < cutoff:
            break
        project = _note_project(p.read_text(errors="replace"))
        if project and (project in out or len(out) < MAX_PROJECTS):
            out.setdefault(project, []).append(p)
    return list(out.items())


def build() -> dict:
    groups = latest_by_project()
    thoughts = [t for t in inbox.load() if not t["seen"]]
    blocks, fallback = [], []
    for project, paths in groups:
        texts = [p.read_text(errors="replace") for p in paths[:2]]
        blocks.append(f"## {project}\n" + "\n---\n".join(_gist(t) for t in texts))
        fallback.append({"project": project, "where": texts[0].split("\n", 1)[0].lstrip("# ").strip(), "next": ""})
    lines = []
    if blocks:
        got = local_ai.ask_json(PROMPT.format(notes="\n\n".join(blocks)[:9000]), max_words=500, timeout=180)
        names = {p for p, _ in groups}
        lines = [{"project": str(x.get("project", "")), "where": str(x.get("where", "")).strip(),
                  "next": str(x.get("next", "")).strip()}
                 for x in got.get("projects", []) if isinstance(x, dict) and x.get("project") in names and x.get("where")]
    for row in lines or fallback:
        row["thoughts"] = sum(1 for t in thoughts if t["project"] == row["project"])
        row["when"] = next((datetime.fromtimestamp(ps[0].stat().st_mtime).isoformat(timespec="minutes")
                            for p, ps in groups if p == row["project"]), "")
    return {"at": datetime.now().isoformat(timespec="minutes"), "lines": lines or fallback,
            "by_ai": bool(lines), "dismissed": False}


def current() -> dict | None:
    try:
        return json.loads(STORE.read_text())
    except (OSError, ValueError):
        return None


def refresh() -> dict | None:
    if not _busy.acquire(blocking=False):
        return current()
    try:
        r = build()
        STORE.parent.mkdir(parents=True, exist_ok=True)
        STORE.write_text(json.dumps(r, indent=1))
        return r
    finally:
        _busy.release()


def dismiss() -> None:
    if (r := current()):
        r["dismissed"] = True
        STORE.write_text(json.dumps(r, indent=1))


def working() -> bool:
    return _busy.locked()


def on_tick() -> None:
    """Called once a minute. Makes a fresh recap after the Mac wakes up or the harness starts."""
    global _last_tick
    now = time.time()
    woke = not _last_tick or now - _last_tick > AWAY_MINUTES * 60
    _last_tick = now
    if not woke:
        return
    r = current()
    try:
        age_h = (datetime.now() - datetime.fromisoformat(r["at"])).total_seconds() / 3600 if r else 99
    except (KeyError, ValueError):
        age_h = 99
    if age_h >= MIN_HOURS_BETWEEN:
        threading.Thread(target=refresh, daemon=True).start()
