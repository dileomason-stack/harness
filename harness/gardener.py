"""The brain gardener: how the harness learns over time.

It reads the last week of raw experience (session summaries, Ask chats, saved chats, daily reviews)
next to the notes everything relies on (me.md and the project notes), and proposes edits:
new decisions, status changes, preferences, corrections, outdated facts.

Every proposal becomes a suggestion Mason approves or rejects in the Brain tab. Rejected ones are
shown to the gardener next time so it stops repeating them. It never edits rules.md: an agent
rewriting its own rules is off limits.
"""
from __future__ import annotations

from datetime import datetime, timedelta

from . import brain
from .config import BRAIN_DIR, HARNESS_ROOT
from .projects import Project
from .runner import RunConfig

GARDENER = Project("Brain gardener", HARNESS_ROOT / "workspace" / "gardener", False)
RAW_FOLDERS = ["sessions", "chats", "daily", "notes"]
PER_NOTE = 2_500       # characters of each raw note
RAW_TOTAL = 40_000     # cap on all raw notes together (~10k tokens)
PROTECTED = {"rules.md", "README.md"}

SCHEMA = {
    "type": "object",
    "properties": {"suggestions": {"type": "array", "maxItems": 8, "items": {
        "type": "object",
        "properties": {
            "note": {"type": "string", "description": "brain path, e.g. me.md or projects/HoldThisThought.md"},
            "mode": {"type": "string", "enum": ["append", "replace"]},
            "content": {"type": "string"},
            "reason": {"type": "string", "description": "one sentence: what was learned and from where"},
        },
        "required": ["note", "mode", "content", "reason"]}}},
    "required": ["suggestions"],
}

PROMPT = """You are the gardener of Mason's "brain": the markdown notes every AI chat and agent reads before working.
Your job: turn the last week of raw experience into durable, useful knowledge in the right notes.

Propose edits (at most 8) when the raw notes show something that should change what a future chat or agent does:
- decisions and why; project status changes (shipped, blocked, next step); new projects
- Mason's preferences, corrections he made ("no, I meant..."), recurring problems
- facts in the current notes that are now wrong or outdated
Skip trivia, one-off questions and anything already in the notes. Prefer "append" with a short "## Learned (date)" or
"## Status (date)" section of 1-5 bullets. Use "replace" only to fix wrong facts, and then return the FULL corrected note.
Never edit rules.md or README.md. Keep notes short: every line costs tokens each time an agent reads it.
If nothing is worth changing, return an empty list.

Don't repeat these recently rejected suggestions:
{rejected}

=== CURRENT NOTES (what agents read today) ===
{current}

=== RAW EXPERIENCE (last {days} days) ===
{raw}
"""


def _clip(text: str, n: int) -> str:
    return text if len(text) <= n else text[:n] + "\n[...cut]"


def build_prompt(days: int = 7) -> str:
    cutoff = (datetime.now() - timedelta(days=days)).timestamp()
    current = []
    for p in brain.all_notes():
        rel = brain.rel_of(p)
        if rel == "me.md" or rel.startswith("projects/"):
            current.append(f"--- {rel} ---\n{p.read_text().strip()}")
    raw, used = [], 0
    recent = sorted((p for f in RAW_FOLDERS for p in (BRAIN_DIR / f).glob("*.md") if p.stat().st_mtime >= cutoff),
                    key=lambda p: p.stat().st_mtime, reverse=True)
    for p in recent:
        chunk = f"--- {brain.rel_of(p)} ---\n{_clip(p.read_text().strip(), PER_NOTE)}"
        if used + len(chunk) > RAW_TOTAL:
            break
        raw.append(chunk)
        used += len(chunk)
    rejected = [f"- {s['note']}: {s['content'][:160]!r}" for s in brain.list_suggestions(status="rejected")[-10:]]
    pending = [f"- {s['note']}: {s['content'][:160]!r}" for s in brain.list_suggestions()]
    text = PROMPT.format(rejected="\n".join(rejected) or "(none)", current="\n\n".join(current),
                         raw="\n\n".join(raw) or "(nothing new)", days=days)
    if pending:
        text += "\n\nAlready waiting for approval (don't duplicate):\n" + "\n".join(pending)
    return text


def config() -> RunConfig:
    GARDENER.path.mkdir(parents=True, exist_ok=True)
    return RunConfig(project=GARDENER, prompt=build_prompt(), model="sonnet", max_turns=3, profile="none",
                     use_brain=False, token_budget=120_000, json_schema=SCHEMA)


def save(meta: dict) -> list[dict]:
    """After the gardener runs: turn its proposals into suggestions waiting in the Brain tab."""
    if meta.get("project") != GARDENER.name or meta.get("status") != "done":
        return []
    out = []
    for s in ((meta.get("structured_output") or {}).get("suggestions") or []):
        note = s.get("note", "").strip().removeprefix("brain/")
        if not note or note.split("/")[-1] in PROTECTED or not s.get("content", "").strip():
            continue
        try:
            out.append(brain.suggest_edit(note, s["content"], s.get("reason", ""), s.get("mode", "append"),
                                          source="brain gardener"))
        except ValueError:
            continue
    return out
