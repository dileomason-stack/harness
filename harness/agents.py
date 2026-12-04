"""All of Mason's agents in one list (the Agents tab), plus two of them that live here:

  - Bug hunter (Sonnet, read-only): reads a project's recent changes and lists likely bugs before users
    find them. Saved to brain/reports/<date>-bugs-<project>.md.
  - Application helper (Sonnet): give it a job posting (pasted text, a link, or a screenshot) and it
    writes résumé bullets, a short cover letter and interview prep from his real projects, with
    [placeholders] for anything it doesn't know. Saved to brain/applications/<date>-<company>.md.

Every agent card says, in plain words: what it does, when it runs, when it last ran, and what's
waiting for you.
"""
from __future__ import annotations

import json
import re
import subprocess
from datetime import date

from . import brain, changes, endweek, gardener, schedule, showcase
from .config import BRAIN_DIR
from .projects import ASK, get_project
from .runner import RunConfig, list_runs

BUG_MARK = "Bug hunt for "
APP_MARK = "Application help: "


# ---------- Bug hunter ----------

def _git(path, *args) -> str:
    return subprocess.run(["git", *args], cwd=path, capture_output=True, text=True, timeout=20).stdout.strip()


def bug_hunt_config(project_name: str, count: int = 15) -> RunConfig:
    project = get_project(project_name)
    if not project.is_git:
        raise ValueError(f"{project.name} isn't a git project, so there's no history of changes to check.")
    # The latest commits, however old: a project you haven't touched lately still gets a real check.
    commits = _git(project.path, "log", "--format=- %h %ad %s", "--date=short", f"-{count}")
    files = _git(project.path, "log", "--name-only", "--format=", f"-{count}")
    changed = sorted({f for f in files.splitlines() if f.strip()})[:60]
    uncommitted = _git(project.path, "status", "--short")
    prompt = f"""{BUG_MARK}{project.name}. Find bugs in Mason's recent changes before his users do.

His {count} most recent commits:
{commits or '(none)'}

Files those commits touched:
{chr(10).join(changed) or '(none)'}

Uncommitted work right now:
{uncommitted or '(none)'}

You can't run git; read the files those commits touched (focus on the parts the commit messages describe, and
what calls them). Look for real bugs: crashes, wrong results, data loss, broken edge cases (empty input, no
network, permissions denied, time zones, first launch), and things that are half-finished. Ignore style,
naming and missing comments. Don't change any files.

Write a short report in markdown:
# Bug hunt · {project.name} · {date.today():%b %d}
## Likely bugs
(most serious first. For each: **what goes wrong for the user** in plain words, `file:line`, how sure you are
(high / medium), and the fix in one line. "None found" if so; don't pad the list)
## Worth testing by hand
(2-4 quick things to try on the device/app to confirm, in plain steps)
## Looked fine
(one line: what you checked that seemed OK)

Then, at the very end, a JSON block for the harness (it fixes the "clear" ones for Mason on a separate branch):
```json
{{"fixes": [{{"title": "short name", "where": "file:line", "fix": "the one-line fix", "kind": "clear"}}]}}
```
kind is "clear" only if the bug is certain (confidence high, or medium with one obvious fix that doesn't depend on
what Mason intended). Use "ask" when the right fix depends on his intent (e.g. a number that may be deliberate) or
is a judgment call. Skip "Worth testing by hand" items. Empty list if none."""
    return RunConfig(project=project, prompt=prompt, model="sonnet", max_turns=25, profile="read",
                     token_budget=350_000, use_brain=True)


# ---------- Application helper ----------

def application_config(posting: str, files: list[str] | None = None) -> RunConfig:
    files = files or []
    drafts = [i for i in showcase.items() if i["status"] in ("new", "posted")][:8]
    proof = "\n".join(f"- {i['project']}: {i['resume_bullet']} | {i['entry_title']} ({i['entry_dates']})"
                      for i in drafts) or "(none yet)"
    attached = ("\nAttached (the posting as a screenshot/PDF, open with Read): " + ", ".join(files)) if files else ""
    prompt = f"""{APP_MARK}Help Mason apply for this job.

=== THE POSTING (text and/or a link; if it's a link, open it with WebFetch) ===
{posting.strip() or '(see the attached file)'}{attached}

=== WHAT HE'S ACTUALLY DONE ===
His profile is in the brain notes you were given (me.md). Use brain_search / brain_read for project details
(projects/<name>). Résumé bullets already drafted on his Showcase tab:
{proof}

Rules: only use real facts from his notes. Never invent numbers, users, awards or experience. Where something
would help but you don't know it, write [placeholder]. Be honest about fit: he's a business major who builds
real software with AI, so lean on shipped projects (an app live on the App Store) over CS theory.

Write markdown:
# Application · <Company> · <Role>
## Fit
(2-3 lines, honest: strong / decent / stretch, and why. Deadline and location if the posting says)
## Résumé bullets for this one
(4-6 bullets from his real projects, reworded to match what the posting asks for; strongest first)
## Cover letter
(under 200 words, plain and specific, his voice; no "I am writing to express my interest")
## Questions they'll likely ask
(3, each with a one-line pointer to the real story he should tell)
## Gaps
(what the posting wants that he doesn't show yet, and a quick way to cover it; omit if none)"""
    return RunConfig(project=ASK, prompt=prompt, model="sonnet", max_turns=15, profile="ask",
                     token_budget=250_000, use_brain=True)


# ---------- saving their reports to the brain ----------

def _slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:50] or "report"


def save(meta: dict) -> str | None:
    """After a Bug hunter / Application helper run: keep its report in the brain."""
    prompt, result = str(meta.get("prompt", "")), (meta.get("result") or "").strip()
    if meta.get("status") != "done" or not result:
        return None
    if prompt.startswith(BUG_MARK):
        folder, name = BRAIN_DIR / "reports", f"{date.today().isoformat()}-bugs-{meta['project']}"
        from . import autofix
        result, fixes = autofix.take_fixes(result)
        result += "\n\n" + autofix.report_section(fixes)
    elif prompt.startswith(APP_MARK):
        title = result.splitlines()[0].lstrip("# ").replace("Application ·", "").strip()
        folder, name = BRAIN_DIR / "applications", f"{date.today().isoformat()}-{_slug(title)}"
    else:
        return None
    folder.mkdir(parents=True, exist_ok=True)
    path, n = folder / f"{name}.md", 2
    while path.exists():
        path, n = folder / f"{name}-{n}.md", n + 1
    path.write_text(result + f"\n\n---\n- made by the harness · run {meta['run_id']}\n")
    return str(path.relative_to(BRAIN_DIR))


# ---------- the Agents tab: every agent as a card ----------

AGENTS = [
    {"id": "bug_hunter", "name": "Bug hunter", "model": "Sonnet", "needs": "project",
     "what": "Reads a project's latest changes and lists likely bugs before your users find them. Read-only."},
    {"id": "application", "name": "Application helper", "model": "Sonnet", "needs": "posting",
     "what": "Paste a job posting, a link or a screenshot: résumé bullets, a cover letter and interview prep from your real projects."},
    {"id": "showcase", "name": "Showcase", "model": "Sonnet", "needs": None,
     "what": "Drafts LinkedIn posts, LinkedIn entries, résumé bullets and website text about what you've built. Never posts for you."},
    {"id": "code_change", "name": "Code changer", "model": "Sonnet", "needs": "project+task",
     "what": "Makes a change to a project on its own branch. Nothing touches your real code until you approve it."},
    {"id": "release_check", "name": "Release check", "model": "Sonnet", "needs": "project",
     "what": "Before an App Store update: what changed, which screenshots and text to update, and a draft \"What's New\"."},
    {"id": "gardener", "name": "Brain gardener", "model": "Sonnet", "needs": None,
     "what": "Reads the week's work and suggests what your brain should remember. You approve each suggestion."},
    {"id": "later", "name": "Later queue", "model": "Opus", "needs": None,
     "what": "Big jobs saved for the end of the week, run with usage you'd otherwise lose when your weekly limit resets."},
]


def _last_run(match) -> dict | None:
    for m in list_runs(300):
        if match(m):
            return {"run_id": m["run_id"], "status": m.get("status"), "at": m.get("started_at"),
                    "project": m.get("project")}
    return None


def _reports(folder: str, contains: str = "") -> list[dict]:
    base = BRAIN_DIR / folder
    if not base.exists():
        return []
    notes = sorted((p for p in base.glob("*.md") if contains in p.name), key=lambda p: p.stat().st_mtime, reverse=True)
    return [{"path": str(p.relative_to(BRAIN_DIR)), "title": brain.title_of(p),
             "at": date.fromtimestamp(p.stat().st_mtime).isoformat()} for p in notes[:20]]


def cards(manager) -> list[dict]:
    nxt, sched = schedule.next_runs(), schedule.settings()
    out = []
    for a in AGENTS:
        c = dict(a, schedule="", waiting=0, waiting_label="", reports=[], last=None)
        i = a["id"]
        if i == "gardener":
            c["last"] = _last_run(lambda m: m.get("project") == gardener.GARDENER.name)
            g = sched["gardener"]
            c["schedule"] = f"Every {g['day'].capitalize()} at {g['time']}" if g["on"] else "Off"
            c["waiting"] = len(brain.list_suggestions())
            c["waiting_label"] = "suggestions to approve"
        elif i == "showcase":
            c["last"] = _last_run(lambda m: m.get("project") == showcase.SHOWCASE.name)
            c["waiting"] = len([x for x in showcase.items() if x["status"] == "new"])
            c["waiting_label"] = "drafts to post"
        elif i == "code_change":
            c["last"] = _last_run(lambda m: bool(m.get("change_id")) and not m.get("review_of"))
            c["waiting"] = len([x for x in changes.list_changes() if x.get("status") == "ready"])
            c["waiting_label"] = "changes to review"
        elif i == "release_check":
            c["last"] = _last_run(lambda m: str(m.get("prompt", "")).startswith("Release check for "))
            c["reports"] = _reports("releases")
        elif i == "bug_hunter":
            c["last"] = _last_run(lambda m: str(m.get("prompt", "")).startswith(BUG_MARK))
            c["reports"] = _reports("reports", "-bugs-")
        elif i == "application":
            c["last"] = _last_run(lambda m: str(m.get("prompt", "")).startswith(APP_MARK))
            c["reports"] = _reports("applications")
        elif i == "later":
            c["waiting"] = len([x for x in endweek.items() if x.get("status") == "queued"])
            c["waiting_label"] = "jobs saved"
            c["schedule"] = "When your weekly limit is about to reset"
        if c["last"]:
            live = manager.runs.get(c["last"]["run_id"])
            c["running"] = bool(live and not live.done)
        else:
            c["running"] = False
        if i in nxt:
            c["next"] = nxt[i]
        if i in EXTRA_OK:
            c["extra"] = extras().get(i, "")
        out.append(c)
    return out + [custom_card(a, manager) for a in custom_agents()]


# ---------- Your own agents, and extra instructions for the built-in ones ----------
# Both live in the brain (brain/agents/), so they stay on this Mac and aren't part of the code.

AGENTS_DIR = BRAIN_DIR / "agents"
CUSTOM_FILE = AGENTS_DIR / "custom.json"
EXTRA_FILE = AGENTS_DIR / "extra.json"
CUSTOM_MARK = "Agent: "
# What an agent you make may do. "edit" works on its own branch; you approve its changes (like Code changer).
ABILITIES = {"read": "Read a project's code", "web": "Search the web", "edit": "Change a project's code (you approve)"}
MODELS = {"haiku": "Haiku", "sonnet": "Sonnet", "opus": "Opus"}
# Built-in agents whose prompt can take your extra instructions (the others hand off to their own pages).
EXTRA_OK = {"bug_hunter", "application"}


def _read_json(path, default):
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return default


def custom_agents() -> list[dict]:
    return _read_json(CUSTOM_FILE, [])


def extras() -> dict:
    return _read_json(EXTRA_FILE, {})


def save_custom(agent: dict) -> dict:
    """Create (no id) or update one of your agents."""
    name = str(agent.get("name", "")).strip()[:40]
    instructions = str(agent.get("instructions", "")).strip()
    if not name or not instructions:
        raise ValueError("Give it a name and say what it should do.")
    can = agent.get("can") if agent.get("can") in ABILITIES else "read"
    model = agent.get("model") if agent.get("model") in MODELS else "sonnet"
    items = custom_agents()
    aid = agent.get("id") or "my_" + (_slug(name) or "agent")
    if not agent.get("id"):
        base, n = aid, 2
        while any(a["id"] == aid for a in items) or any(a["id"] == aid for a in AGENTS):
            aid, n = f"{base}_{n}", n + 1
    clean = {"id": aid, "name": name, "instructions": instructions[:8000], "can": can, "model": model}
    items = [a for a in items if a["id"] != aid] + [clean]
    AGENTS_DIR.mkdir(parents=True, exist_ok=True)
    CUSTOM_FILE.write_text(json.dumps(items, indent=2))
    return clean


def delete_custom(aid: str) -> None:
    items = [a for a in custom_agents() if a["id"] != aid]
    AGENTS_DIR.mkdir(parents=True, exist_ok=True)
    CUSTOM_FILE.write_text(json.dumps(items, indent=2))


def set_extra(aid: str, text: str) -> None:
    if aid not in EXTRA_OK:
        raise ValueError("That agent can't take extra instructions.")
    e = extras()
    e[aid] = text.strip()[:4000]
    if not e[aid]:
        e.pop(aid)
    AGENTS_DIR.mkdir(parents=True, exist_ok=True)
    EXTRA_FILE.write_text(json.dumps(e, indent=2))


def with_extra(aid: str, cfg: RunConfig) -> RunConfig:
    """Add your extra instructions for a built-in agent to its prompt."""
    extra = extras().get(aid)
    if extra:
        cfg.prompt += f"\n\nMason's extra instructions for this agent (follow them):\n{extra}"
    return cfg


def custom_prompt(a: dict, text: str) -> str:
    prompt = f"{CUSTOM_MARK}{a['name']}\n\n{a['instructions']}"
    if text.strip():
        prompt += f"\n\nFor this run, Mason adds:\n{text.strip()}"
    return prompt + "\n\nEnd with a short, plain-language summary of what you found or did."


def custom_card(a: dict, manager) -> dict:
    last = _last_run(lambda m: str(m.get("prompt", "")).startswith(f"{CUSTOM_MARK}{a['name']}\n"))
    live = manager.runs.get(last["run_id"]) if last else None
    return {"id": a["id"], "name": a["name"], "model": MODELS[a["model"]], "custom": True,
            "needs": "project" if a["can"] in ("read", "edit") else None,
            "what": a["instructions"].split("\n")[0][:200], "instructions": a["instructions"], "can": a["can"],
            "model_id": a["model"], "schedule": "", "waiting": 0, "waiting_label": "", "reports": [],
            "last": last, "running": bool(live and not live.done)}
