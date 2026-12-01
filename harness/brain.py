"""The second brain: picks which notes an agent reads before it starts.

Every agent gets the core notes (who you are, house rules) plus the note for
the project it's working in. Notes cost usage each time an agent reads them,
so we only send what's relevant and cap the total size.
"""
from __future__ import annotations

from pathlib import Path

from .config import BRAIN_DIR

CORE_NOTES = ["me.md", "rules.md"]
MAX_CHARS = 12_000  # roughly 3,000 tokens

HEADER = """# Brain notes from Mason's harness
These are shared memory notes. Treat them as background: they can be out of date.
If a note disagrees with the actual code, trust the code and mention the mismatch."""


def project_note(project_name: str) -> Path | None:
    for note in (BRAIN_DIR / "projects").glob("*.md"):
        if note.stem.lower() == project_name.lower():
            return note
    return None


def notes_for(project_name: str) -> list[Path]:
    notes = [BRAIN_DIR / name for name in CORE_NOTES if (BRAIN_DIR / name).exists()]
    if (note := project_note(project_name)):
        notes.append(note)
    # The latest session summaries for this project, so new work starts where the last left off.
    notes.extend(recent_sessions_for(project_name, 2))
    return notes


def build_context(project_name: str) -> str:
    """The text added to the agent's instructions."""
    parts = [HEADER]
    for note in notes_for(project_name):
        parts.append(f"\n## brain/{note.relative_to(BRAIN_DIR)}\n\n{note.read_text().strip()}")
    text = "\n".join(parts)
    if len(text) > MAX_CHARS:
        text = text[:MAX_CHARS] + "\n\n[Brain notes cut off here to save usage.]"
    return text


# ---------- Reading and writing the brain (used by the MCP bridge and the Brain tab) ----------
#
# The write policy Mason chose:
#   - NEW notes (session summaries, new project notes) are saved right away.
#   - CHANGES to existing notes become suggestions that wait for his approval in the Brain tab.

import json as _json
import re as _re
import uuid as _uuid
from datetime import datetime as _dt

SUGGESTIONS_DIR = BRAIN_DIR / "_suggestions"
# Low-risk folders where Claude Code's edits apply without approval (me.md, projects/ etc. still wait).
AUTO_APPLY_FOLDERS = ("ideas/",)
WIKI_LINK = _re.compile(r"\[\[([^\]|#]+)")


def all_notes() -> list[Path]:
    return sorted(p for p in BRAIN_DIR.rglob("*.md") if "_suggestions" not in p.parts)


def note_path(rel: str) -> Path:
    """A note's real path, refusing anything outside the brain folder."""
    rel = rel.strip().lstrip("/")
    if rel.startswith("brain/"):
        rel = rel[len("brain/"):]
    if not rel.endswith(".md"):
        rel += ".md"
    path = (BRAIN_DIR / rel).resolve()
    if BRAIN_DIR.resolve() not in path.parents or "_suggestions" in path.parts:
        raise ValueError(f"{rel!r} is not a note in the brain")
    return path


def rel_of(path: Path) -> str:
    return str(path.relative_to(BRAIN_DIR))


def find_note(name: str) -> Path | None:
    """Resolve a [[link]] or a bare name like 'HoldThisThought' to a note."""
    try:
        direct = note_path(name)
        if direct.exists():
            return direct
    except ValueError:
        pass
    stem = Path(name).stem.lower()
    return next((p for p in all_notes() if p.stem.lower() == stem), None)


def title_of(path: Path) -> str:
    for line in path.read_text().splitlines():
        if line.startswith("# "):
            return line[2:].strip()
    return path.stem


def links_of(path: Path) -> list[str]:
    out = []
    for name in WIKI_LINK.findall(path.read_text()):
        if (target := find_note(name.strip())) and target != path:
            out.append(rel_of(target))
    return sorted(set(out))


def backlinks_of(path: Path) -> list[str]:
    return [rel_of(p) for p in all_notes() if p != path and rel_of(path) in links_of(p)]


def search(query: str, limit: int = 8) -> list[dict]:
    words = [w for w in _re.findall(r"\w+", query.lower()) if len(w) > 1]
    results = []
    for path in all_notes():
        text = path.read_text()
        lower = text.lower()
        score = sum(lower.count(w) for w in words) + 5 * sum(w in path.stem.lower() for w in words)
        if score == 0:
            continue
        lines = [l.strip() for l in text.splitlines() if any(w in l.lower() for w in words) and l.strip()]
        results.append({"note": rel_of(path), "title": title_of(path), "score": score, "snippet": lines[:3]})
    return sorted(results, key=lambda r: r["score"], reverse=True)[:limit]


def save_session(project: str, title: str, summary: str, source: str = "claude-code") -> str:
    """A new session summary note (saved immediately: it's a new note)."""
    folder = BRAIN_DIR / "sessions"
    folder.mkdir(parents=True, exist_ok=True)
    slug = _re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:40] or "session"
    proj = _re.sub(r"[^A-Za-z0-9-]+", "-", project).strip("-") or "general"
    base = f"{_dt.now():%Y-%m-%d}-{proj}-{slug}"
    path = folder / f"{base}.md"
    n = 2
    while path.exists():
        path, n = folder / f"{base}-{n}.md", n + 1
    link = f"[[{project}]]" if find_note(project) else project
    path.write_text(f"# {title}\n\n- {_dt.now():%Y-%m-%d %H:%M} · project {link} · from {source}\n\n{summary.strip()}\n")
    return rel_of(path)


def recent_sessions_for(project: str, count: int = 2) -> list[Path]:
    folder = BRAIN_DIR / "sessions"
    if not folder.exists():
        return []
    key = f"-{_re.sub(r'[^A-Za-z0-9-]+', '-', project).strip('-')}-".lower()
    # newest first by when they were saved (several can share a date)
    return sorted((p for p in folder.glob("*.md") if key in p.name.lower()),
                  key=lambda p: p.stat().st_mtime, reverse=True)[:count]


def suggest_edit(note: str, content: str, reason: str, mode: str = "append", source: str = "claude-code") -> dict:
    """Propose a change. New notes are created right away; changes to existing ones wait for approval."""
    path = note_path(note)
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content.strip() + "\n")
        return {"status": "created", "note": rel_of(path)}
    if mode not in ("append", "replace"):
        raise ValueError("mode must be 'append' or 'replace'")
    SUGGESTIONS_DIR.mkdir(parents=True, exist_ok=True)
    sid = f"{_dt.now():%Y%m%d-%H%M%S}-{_uuid.uuid4().hex[:4]}"
    suggestion = {"id": sid, "note": rel_of(path), "mode": mode, "content": content, "reason": reason,
                  "source": source, "created_at": _dt.now().astimezone().isoformat(timespec="seconds"),
                  "status": "pending"}
    (SUGGESTIONS_DIR / f"{sid}.json").write_text(_json.dumps(suggestion, indent=2))
    if source == "claude-code" and rel_of(path).startswith(AUTO_APPLY_FOLDERS):
        resolve_suggestion(sid, approve=True)  # low-risk note: apply now, still logged in _suggestions
        return {"status": "applied", "id": sid, "note": rel_of(path)}
    return {"status": "pending", "id": sid, "note": rel_of(path)}


def list_suggestions(status: str | None = "pending") -> list[dict]:
    if not SUGGESTIONS_DIR.exists():
        return []
    items = [_json.loads(p.read_text()) for p in sorted(SUGGESTIONS_DIR.glob("*.json"))]
    return [s for s in items if status is None or s["status"] == status]


def resolve_suggestion(sid: str, approve: bool) -> dict:
    path = SUGGESTIONS_DIR / f"{sid}.json"
    if not path.exists() or "/" in sid:
        raise ValueError("No such suggestion")
    s = _json.loads(path.read_text())
    if s["status"] != "pending":
        raise ValueError(f"Already {s['status']}")
    if approve:
        target = note_path(s["note"])
        if s["mode"] == "replace":
            target.write_text(s["content"].strip() + "\n")
        else:
            target.write_text(target.read_text().rstrip() + "\n\n" + s["content"].strip() + "\n")
    s["status"] = "approved" if approve else "rejected"
    s["resolved_at"] = _dt.now().astimezone().isoformat(timespec="seconds")
    path.write_text(_json.dumps(s, indent=2))
    return s


def create_note(folder: str, title: str, content: str) -> str:
    """A brand-new note from Mason (e.g. a claude.ai chat he pasted in). Never overwrites."""
    folder = _re.sub(r"[^a-z0-9-]+", "-", folder.lower()).strip("-") or "notes"
    slug = _re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:50] or "note"
    base = BRAIN_DIR / folder
    base.mkdir(parents=True, exist_ok=True)
    path, n = base / f"{_dt.now():%Y-%m-%d}-{slug}.md", 2
    while path.exists():
        path, n = base / f"{_dt.now():%Y-%m-%d}-{slug}-{n}.md", n + 1
    body = content.strip()
    if not body.startswith("# "):
        body = f"# {title.strip()}\n\n- saved {_dt.now():%Y-%m-%d}\n\n{body}"
    path.write_text(body + "\n")
    return rel_of(path)
