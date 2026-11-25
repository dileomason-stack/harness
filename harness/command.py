"""The command bar: tell the harness what you want in plain words, and it decides what to do.

The local model (free, private: nothing leaves the Mac just to decide) turns your words into one action:

  chat           start a new Ask chat (the router then picks Local, Gemini or Claude for the answer)
  claude_code    open Claude Code in Terminal on a project, optionally with a first message
  resume         reopen your latest Claude Code session on a project
  edit           a safe edit: an agent changes a project on its own branch, you review before merging
  release_check  check a project is ready to ship
  bug_hunt       look for bugs in a project's recent changes
  apply          help with a job application (posting text, link or screenshot)
  house_hunt     search SLO rental listings against his wishlist
  daily_review   write today's review now
  learn          brain gardener: suggest what to remember from recent work
  note           save a note to the brain
  todo           add to your to-do list (shows in the daily review until you tick it off)
  queue          add a job to the end-of-week queue
  showcase       draft LinkedIn / résumé / website text about recent work
  status         plan usage, what's running, what needs you
  open           go to a page of the dashboard

Cheap, harmless actions run straight away. Ones that spend real tokens or touch code (edit, release check,
learn) come back as a plan you OK first.
"""
from __future__ import annotations

import json
import re
import urllib.request
from dataclasses import asdict, dataclass

from . import providers
from .projects import discover_projects

ACTIONS = ["chat", "claude_code", "resume", "edit", "release_check", "bug_hunt", "apply", "house_hunt", "daily_review", "learn",
           "note", "todo", "queue", "showcase", "status", "open"]
NEEDS_OK = {"edit", "release_check", "learn", "showcase", "bug_hunt", "apply", "house_hunt"}
NEEDS_PROJECT = {"claude_code", "resume", "edit", "release_check", "bug_hunt", "queue"}
PAGES = ["home", "houses", "code", "ask", "agents", "brain"]


@dataclass
class Plan:
    action: str
    project: str = ""
    text: str = ""       # the message, task, or note body
    title: str = ""      # note title / queue job title
    private: bool = False
    page: str = ""
    summary: str = ""    # one line in plain words: what will happen
    needs_ok: bool = False
    decided_by: str = ""
    files: list = None   # attached files (paths under the Ask uploads folder), e.g. phone screenshots

    def __post_init__(self):
        self.files = list(self.files or [])

    def to_dict(self) -> dict:
        return asdict(self)


SCHEMA = {
    "type": "object",
    "properties": {
        "action": {"type": "string", "enum": ACTIONS},
        "project": {"type": "string"},
        "text": {"type": "string"},
        "title": {"type": "string"},
        "private": {"type": "boolean"},
        "page": {"type": "string", "enum": PAGES + [""]},
    },
    "required": ["action", "project", "text", "title", "private", "page"],
}

GUIDE = """You turn what Mason types into ONE action for his harness. Reply with JSON only.

Actions:
- chat: a question, writing help, school work, brainstorming, anything conversational. text = his message as-is.
- claude_code: he wants to work on / code / fix / build something in a project himself. project required. text = what to start with (may be empty).
- resume: continue / reopen / go back to his last Claude Code session on a project. project required.
- edit: he asks the harness to make a change to a project's code or files FOR him ("have an agent...", "make a branch that...", "go change X"). project required. text = the task.
- release_check: is a project ready to ship / release / submit to the App Store / TestFlight. project required.
- bug_hunt: find bugs / check a project for bugs / what might be broken. project required.
- house_hunt: find a house / rental / place to live, check listings. text = only NEW wishlist details he gave (else "").
- apply: help with a job or internship application, a cover letter, tailoring his résumé to a posting. text = the posting text or link as-is.
- daily_review: write or redo today's review / morning brief.
- learn: update the brain / what should I remember / run the gardener.
- note: save information/facts to remember (not a task). title = short title, text = the content to save.
- todo: something HE needs to do later ("remind me to", "I need to", "don't let me forget to", "todo"). text = the task, short, as an instruction to himself.
- queue: do something later / at the end of the week / when tokens are spare. project required. text = the task.
- showcase: draft a LinkedIn post / LinkedIn entry / résumé bullet / website update about his work. project if one is named, text = what to focus on.
- status: how much usage/tokens are left, what's running, what needs him.
- open: go to a page OF THE DASHBOARD (home, ask, agents, brain). page required.
  "open claude code ..." or "open <project>" is NOT this: that's claude_code.

When unsure, use chat. private = true if it involves health, money, grades, passwords or other personal matters.
Projects: {projects}
Use a project name exactly as listed, or "" if none fits."""

EXAMPLES = [
    ("explain the difference between stocks and bonds", {"action": "chat", "text": "explain the difference between stocks and bonds"}),
    ("open claude code on holdthisthought and fix the widget crash", {"action": "claude_code", "project": "HoldThisThought", "text": "fix the widget crash"}),
    ("pick up where I left off on the harness", {"action": "resume", "project": "harness"}),
    ("have an agent add a dark mode toggle to HoldThisThought", {"action": "edit", "project": "HoldThisThought", "text": "add a dark mode toggle"}),
    ("is HoldThisThought ready for testflight?", {"action": "release_check", "project": "HoldThisThought"}),
    ("remember that my econ midterm is Dec 4", {"action": "note", "title": "Econ midterm date", "text": "My econ midterm is Dec 4."}),
    ("remind me to email my econ professor about the midterm", {"action": "todo", "text": "Email econ professor about the midterm"}),
    ("i need to renew my parking permit this week", {"action": "todo", "text": "Renew parking permit this week"}),
    ("how much claude do I have left this week", {"action": "status"}),
    ("write a linkedin post about the hackathon", {"action": "showcase", "text": "a LinkedIn post about the hackathon"}),
    ("what should I post about this week", {"action": "showcase", "text": "what's worth posting this week"}),
    ("show me the brain", {"action": "open", "page": "brain"}),
    ("look for bugs in whenworks", {"action": "bug_hunt", "project": "whenworks"}),
    ("find me houses near campus", {"action": "house_hunt", "text": ""}),
    ("help me apply to this: https://jobs.example.com/123 product intern", {"action": "apply", "text": "https://jobs.example.com/123 product intern"}),
    ("open claude code in the harness and look at the router", {"action": "claude_code", "project": "harness", "text": "look at the router"}),
    ("at the end of the week write tests for the harness", {"action": "queue", "project": "harness", "text": "write tests"}),
]


def _project_names() -> list[str]:
    return [p.name for p in discover_projects()]


def match_project(name: str) -> str:
    """Best match for what the model (or you) called the project, or '' if none."""
    if not name:
        return ""
    names = _project_names()
    key = re.sub(r"[^a-z0-9]", "", name.lower())
    for n in names:
        if re.sub(r"[^a-z0-9]", "", n.lower()) == key:
            return n
    hits = [n for n in names if key and key in re.sub(r"[^a-z0-9]", "", n.lower())]
    return hits[0] if len(hits) == 1 else ""


def _ask_local(message: str) -> dict:
    full = {"action": "chat", "project": "", "text": "", "title": "", "private": False, "page": ""}
    shots = []
    for q, a in EXAMPLES:
        shots += [{"role": "user", "content": q}, {"role": "assistant", "content": json.dumps(full | a)}]
    body = {"model": providers.OLLAMA_MODEL, "stream": False, "think": False, "format": SCHEMA,
            "options": {"temperature": 0, "num_ctx": 8192},
            "messages": [{"role": "system", "content": GUIDE.replace("{projects}", ", ".join(_project_names()))}]
            + shots + [{"role": "user", "content": message}]}
    req = urllib.request.Request(f"{providers.OLLAMA_URL}/api/chat", json.dumps(body).encode(),
                                 {"content-type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(json.load(r)["message"]["content"])


def _summary(p: Plan) -> str:
    return {
        "chat": "Start a new Ask chat (the router picks the model)",
        "claude_code": f"Open Claude Code on {p.project}" + (f": “{p.text[:80]}”" if p.text else ""),
        "resume": f"Reopen your latest Claude Code session on {p.project}",
        "edit": f"Agent edits {p.project} on its own branch (Sonnet), you review before merging: “{p.text[:100]}”",
        "release_check": f"Release check on {p.project} (Sonnet, read-only)",
        "bug_hunt": f"Bug hunter reads {p.project}'s latest changes and lists likely bugs (Sonnet, read-only)",
        "apply": "Application helper: résumé bullets, cover letter and interview prep for this posting (Sonnet)",
        "house_hunt": "House hunter searches SLO listings against your wishlist (Sonnet, web only)",
        "daily_review": "Write today's review now (Haiku)",
        "learn": "Brain gardener reads the last 7 days and suggests notes (Sonnet)",
        "note": f"Save a note to the brain: “{p.title}”",
        "todo": f"Add to your to-do list: “{p.text[:100]}”",
        "queue": f"Add to the end-of-week queue for {p.project}: “{p.text[:100]}”",
        "showcase": "Draft LinkedIn, résumé and website text" + (f" for {p.project}" if p.project else "")
                    + (f": \u201c{p.text[:80]}\u201d" if p.text else "") + " (Sonnet)",
        "status": "Show plan usage and what's going on",
        "open": f"Go to {p.page.capitalize()}",
    }[p.action]


def finish(p: Plan) -> Plan:
    """Clean up a plan (from the model, or sent back by the dashboard) so it's safe to run."""
    if p.action not in ACTIONS:
        p.action = "chat"
    p.project = match_project(p.project)
    if p.action in NEEDS_PROJECT and not p.project:
        raise ValueError(f"Which project? Say one of: {', '.join(_project_names())}")
    if p.action == "open" and p.page not in PAGES:
        p.action, p.page = "status", ""
    if p.action in ("note", "todo", "queue", "edit", "chat", "apply") and not p.text.strip() and not p.files:
        raise ValueError("I need a bit more: what should it say or do?")
    if p.action == "note" and not p.title.strip():
        p.title = p.text.strip().split("\n")[0][:60]
    p.needs_ok = p.action in NEEDS_OK
    p.summary = _summary(p) + (f" (+{len(p.files)} file{'s' if len(p.files) > 1 else ''})" if p.files else "")
    return p


def decide(message: str, files: list[str] | None = None) -> Plan:
    """Your words (+ any attached files) -> one Plan. Uses the local model; if it isn't running, treats it as a chat."""
    message, files = message.strip(), list(files or [])
    if not message and files:  # just a screenshot, no words: keep it on the to-do list to look at later
        return finish(Plan("todo", text=f"Look at the {'file' if len(files) == 1 else 'files'} you sent from your phone",
                           files=files, decided_by="no words: saved for later"))
    if providers.ollama_available():
        try:
            d = _ask_local(message + (f"\n(He attached {len(files)} file(s), e.g. a screenshot.)" if files else ""))
            plan = Plan(**{k: d.get(k, "") or ("" if k != "private" else False) for k in SCHEMA["properties"]},
                        decided_by="Local", files=files)
            if plan.action == "chat":
                plan.text = message  # never let the model paraphrase your question
            if plan.action == "open" and re.search(r"claude ?code|terminal", message, re.I):
                plan.action = "claude_code"  # "open Claude Code on X" means a coding session, not a page
            if plan.action == "apply":
                plan.text = message  # keep the posting exactly as pasted
            if files and plan.action not in ("chat", "note", "todo", "apply"):
                plan.action, plan.text = "chat", message  # only these can use files; a chat can read them
            return finish(plan)
        except ValueError:
            raise
        except Exception:
            pass
    return finish(Plan("chat", text=message, files=files, decided_by="fallback (Local isn't running)"))
