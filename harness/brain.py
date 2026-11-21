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
