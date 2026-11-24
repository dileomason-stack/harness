"""Showcase: turn the work you're doing into things recruiters can see, while it's still fresh.

  - nudges (free, no AI): projects with lots of recent work that you haven't posted about yet
  - the Showcase agent (Sonnet, no tools): reads what you actually did (brain session notes, git history,
    project notes) and drafts, for each moment worth sharing: a LinkedIn post, a LinkedIn Projects/Experience
    entry, a résumé bullet and a website blurb
  - "Add to website": a safe edit on Personal-Website (its own branch; you review it on Changes)

Nothing is ever posted for you: LinkedIn doesn't let apps edit your profile, and posts go out only when
you copy them in yourself. Your voice: put 2-3 of your past posts in brain/showcase/voice.md and the drafts
will match them.
"""
from __future__ import annotations

import json
import re
import subprocess
import uuid
from datetime import datetime, timedelta, timezone

from . import brain, sessions
from .config import BRAIN_DIR, HARNESS_ROOT
from .projects import Project, discover_projects
from .runner import RunConfig

SHOWCASE = Project("Showcase", HARNESS_ROOT / "workspace" / "showcase", False)
ITEMS_DIR = HARNESS_ROOT / "showcase"
WEBSITE = "Personal-Website"
DAYS = 21                 # how far back "recent work" goes
NUDGE_COMMITS = 8         # this many commits (or session notes x3) in DAYS = worth posting about
SKIP = {"harness"}        # don't nag about these (the harness itself is shared on Sunday)

SCHEMA = {
    "type": "object",
    "properties": {"moments": {"type": "array", "maxItems": 4, "items": {
        "type": "object",
        "properties": {
            "project": {"type": "string", "description": "folder name exactly as given"},
            "headline": {"type": "string", "description": "the moment in a few words, e.g. 'Shipped SeeSpeak at a hackathon'"},
            "why_now": {"type": "string", "description": "one sentence: why this is worth sharing"},
            "linkedin_post": {"type": "string"},
            "entry_title": {"type": "string", "description": "LinkedIn Projects/Experience title"},
            "entry_dates": {"type": "string", "description": "e.g. 'Nov 2026' or 'Sep 2026 – present'"},
            "entry_description": {"type": "string", "description": "2-4 short bullet lines for the LinkedIn entry"},
            "skills": {"type": "array", "items": {"type": "string"}, "maxItems": 6},
            "resume_bullet": {"type": "string"},
            "website_blurb": {"type": "string", "description": "2-3 sentences for his website's Projects section"},
        },
        "required": ["project", "headline", "why_now", "linkedin_post", "entry_title", "entry_dates",
                     "entry_description", "skills", "resume_bullet", "website_blurb"]}}},
    "required": ["moments"],
}

PROMPT = """You help Mason, a Cal Poly business student who builds software with AI, show his work to recruiters.
Below is what he actually did recently. Pick the {n} moment(s) most worth sharing that he hasn't posted about
yet, and draft everything he needs for each.

Rules:
- Only use facts that appear below. Never invent numbers, users, awards, teammates or results. If something
  important is unknown (e.g. placement at a hackathon), write [placeholder] so he fills it in.
- Credit teammates' work as the team's; describe Mason's own part (e.g. "I led the screens and design").
- LinkedIn post: first line is a hook, then 3-6 short lines: what it is, what he did, one thing he learned,
  a link placeholder if relevant. Plain language, no hashtag walls (max 3), no emoji spam, no "thrilled to announce".
- Résumé bullet: one line, starts with a strong verb, concrete.
- Skip anything already posted (listed below).
{focus}
=== HIS VOICE ===
{voice}

=== ABOUT MASON ===
{me}

=== ALREADY POSTED (skip these) ===
{posted}

=== RECENT WORK (last {days} days) ===
{work}
"""


# ---------- items (drafts you can copy, mark posted, or dismiss) ----------

def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def items() -> list[dict]:
    if not ITEMS_DIR.exists():
        return []
    out = [json.loads(p.read_text()) for p in ITEMS_DIR.glob("*.json")]
    return sorted(out, key=lambda i: i["created_at"], reverse=True)


def get(item_id: str) -> dict:
    path = ITEMS_DIR / f"{item_id}.json"
    if not re.fullmatch(r"[\w-]+", item_id) or not path.exists():
        raise KeyError(item_id)
    return json.loads(path.read_text())


def _save(item: dict) -> None:
    ITEMS_DIR.mkdir(exist_ok=True)
    (ITEMS_DIR / f"{item['id']}.json").write_text(json.dumps(item, indent=2))


def set_status(item_id: str, status: str) -> dict:
    if status not in ("new", "posted", "dismissed"):
        raise ValueError("status must be new, posted or dismissed")
    item = get(item_id)
    item["status"] = status
    item[f"{status}_at"] = _now()
    _save(item)
    return item


# ---------- what you did recently ----------

def _git_log(path, days: int) -> list[str]:
    try:
        out = subprocess.run(["git", "log", f"--since={days} days ago", "--format=%ad %s", "--date=short", "-60"],
                             cwd=path, capture_output=True, text=True, timeout=10).stdout
    except (OSError, subprocess.TimeoutExpired):
        return []
    return [l for l in out.splitlines() if l.strip()]


def _session_notes(project: str, days: int) -> list:
    cutoff = (datetime.now() - timedelta(days=days)).timestamp()
    key = f"-{re.sub(r'[^A-Za-z0-9-]+', '-', project)}-".lower()
    folder = BRAIN_DIR / "sessions"
    if not folder.exists():
        return []
    return sorted((p for p in folder.glob("*.md") if key in p.name.lower() and p.stat().st_mtime >= cutoff),
                  key=lambda p: p.stat().st_mtime, reverse=True)


def activity(days: int = DAYS) -> list[dict]:
    """Per project: recent commits, session notes and Claude Code session titles."""
    titles: dict[str, list[str]] = {}
    for s in sessions.recent_sessions(hours=24 * days):
        if (p := sessions.main_project(s)):
            titles.setdefault(p, []).append(s.label)
    out = []
    for p in discover_projects():
        commits = _git_log(p.path, days) if p.is_git else []
        notes = _session_notes(p.name, days)
        if commits or notes or titles.get(p.name):
            out.append({"project": p.name, "commits": commits, "notes": notes, "titles": titles.get(p.name, [])})
    return out


def nudges() -> list[dict]:
    """Projects with real recent work and nothing posted or drafted about them lately. Free: no AI."""
    recent_items = [i for i in items() if i["status"] in ("new", "posted")
                    and datetime.fromisoformat(i["created_at"]) > datetime.now(timezone.utc) - timedelta(days=30)]
    covered = {i["project"] for i in recent_items}
    out = []
    for a in activity():
        weight = len(a["commits"]) + 3 * len(a["notes"])
        if a["project"] in SKIP or a["project"] == WEBSITE or a["project"] in covered or weight < NUDGE_COMMITS:
            continue
        out.append({"project": a["project"], "commits": len(a["commits"]), "sessions": len(a["notes"]) + len(a["titles"])})
    return sorted(out, key=lambda n: n["commits"], reverse=True)


# ---------- the agent ----------

def build_prompt(focus: str = "", project: str = "") -> str:
    work, used = [], 0
    for a in activity():
        if project and a["project"] != project:
            continue
        if a["project"] == WEBSITE and not project:
            continue
        note = brain.find_note(f"projects/{a['project']}")
        chunk = [f"## {a['project']}"]
        if note:
            chunk.append("Project note:\n" + note.read_text().strip()[:2000])
        if a["commits"]:
            chunk.append("Commits:\n" + "\n".join(a["commits"][:40]))
        if a["titles"]:
            chunk.append("Claude Code sessions: " + "; ".join(dict.fromkeys(a["titles"]))[:800])
        for p in a["notes"][:4]:
            chunk.append(f"Session note {p.name}:\n" + p.read_text().strip()[:1500])
        text = "\n\n".join(chunk)
        if used + len(text) > 45_000:
            break
        work.append(text)
        used += len(text)
    posted = [f"- {i['project']}: {i['headline']}" for i in items() if i["status"] == "posted"][:20]
    voice_note = BRAIN_DIR / "showcase" / "voice.md"
    me = brain.find_note("me")
    focus_text = ""
    if focus or project:
        focus_text = f"- Focus on this request: {focus or 'the ' + project + ' project'}\n"
    return PROMPT.format(
        n="1-2" if (focus or project) else "2-4", focus=focus_text, days=DAYS,
        voice=voice_note.read_text().strip()[:4000] if voice_note.exists()
        else "(no samples yet) Clear, genuine, professional college student. Specific over hype.",
        me=me.read_text().strip()[:2500] if me else "(none)",
        posted="\n".join(posted) or "(nothing yet)",
        work="\n\n".join(work) or "(no recent activity found)")


def config(focus: str = "", project: str = "") -> RunConfig:
    SHOWCASE.path.mkdir(parents=True, exist_ok=True)
    return RunConfig(project=SHOWCASE, prompt=build_prompt(focus, project), model="sonnet", max_turns=3,
                     profile="none", use_brain=False, token_budget=120_000, json_schema=SCHEMA)


def save(meta: dict) -> list[dict]:
    """After the agent runs: each moment becomes a draft card on the Showcase tab, plus a brain note."""
    if meta.get("project") != SHOWCASE.name or meta.get("status") != "done":
        return []
    names = {p.name for p in discover_projects()}
    existing = {(i["project"], i["headline"].lower()) for i in items()}
    saved, lines = [], [f"# Showcase drafts {datetime.now():%Y-%m-%d}\n"]
    for m in ((meta.get("structured_output") or {}).get("moments") or []):
        if (m.get("project"), m.get("headline", "").lower()) in existing:
            continue
        slug = re.sub(r"[^a-z0-9]+", "-", m.get("headline", "moment").lower()).strip("-")[:40]
        item = {"id": f"{datetime.now():%Y%m%d-%H%M%S}-{slug}-{uuid.uuid4().hex[:4]}", "status": "new",
                "created_at": _now(), "run_id": meta.get("run_id"),
                "project": m.get("project") if m.get("project") in names else m.get("project", ""),
                **{k: m.get(k, "") for k in ("headline", "why_now", "linkedin_post", "entry_title", "entry_dates",
                                             "entry_description", "resume_bullet", "website_blurb")},
                "skills": m.get("skills") or [], "change_id": None}
        _save(item)
        saved.append(item)
        lines.append(f"## {item['project']}: {item['headline']}\n\n{item['linkedin_post']}\n\n"
                     f"- Résumé: {item['resume_bullet']}\n")
    if saved:
        folder = BRAIN_DIR / "showcase"
        folder.mkdir(parents=True, exist_ok=True)
        (folder / f"{datetime.now():%Y-%m-%d-%H%M}-drafts.md").write_text("\n".join(lines))
    return saved


def website_task(item: dict) -> str:
    """The instructions for the safe edit that adds this to the Projects section of the website."""
    return (f"Add or update the \"{item['project']}\" project in the Projects section of index.html "
            f"(<section class=\"projects\">). Follow the exact pattern of the existing <article class=\"proj reveal\"> "
            f"entries (same structure, classes and tone). Use id=\"{re.sub(r'[^a-z0-9]+', '-', item['project'].lower())}\". "
            f"No video or images unless files for it already exist in the repo; don't add new assets. "
            f"Title: {item['entry_title']}. Dates: {item['entry_dates']}. Text:\n{item['website_blurb']}\n"
            f"Keep any [placeholder] as-is. Change nothing else on the page.")
