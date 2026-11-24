"""Chats ("threads"): continuing conversations with Claude inside one project.

A thread is a small JSON file in threads/ that remembers:
  - which project it's in and its title
  - the Claude Code conversation ID (session_id) that holds its memory
  - the list of runs, one per message you sent

Sending a message = one run of the engine with "continue this conversation".
The runs/ folder keeps the full log of each reply, same as agent runs.

Status:
  working  Claude is replying right now
  waiting  Claude finished; your turn
  done     you archived it
"""
from __future__ import annotations

import json
import re
import uuid
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path

from .config import HARNESS_ROOT
from .projects import Project, get_project
from .runner import RunConfig

THREADS_DIR = HARNESS_ROOT / "threads"
CLAUDE_SESSIONS = Path.home() / ".claude" / "projects"


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


@dataclass
class Thread:
    thread_id: str
    project: str
    title: str
    session_id: str
    model: str = "sonnet"
    profile: str = "read"
    created_at: str = field(default_factory=_now)
    updated_at: str = field(default_factory=_now)
    archived: bool = False
    run_ids: list[str] = field(default_factory=list)
    carry: str = ""  # summary carried over from an earlier chat ("Start fresh"), sent with the first message

    @property
    def path(self) -> Path:
        return THREADS_DIR / f"{self.thread_id}.json"

    def save(self) -> None:
        THREADS_DIR.mkdir(exist_ok=True)
        self.path.write_text(json.dumps(asdict(self), indent=2))


def _title_from(message: str) -> str:
    first_line = message.strip().splitlines()[0] if message.strip() else "New chat"
    return first_line[:60] + ("…" if len(first_line) > 60 else "")


def new_thread(project: Project, first_message: str, model: str = "sonnet", profile: str = "read") -> Thread:
    slug = re.sub(r"[^a-z0-9]+", "-", project.name.lower()).strip("-")
    thread = Thread(
        thread_id=f"{datetime.now():%Y%m%d-%H%M%S}-{slug}-{uuid.uuid4().hex[:4]}",
        project=project.name,
        title=_title_from(first_message),
        session_id=str(uuid.uuid4()),
        model=model,
        profile=profile,
    )
    thread.save()
    return thread


def load_thread(thread_id: str) -> Thread | None:
    path = THREADS_DIR / f"{thread_id}.json"
    if not path.exists():
        return None
    return Thread(**json.loads(path.read_text()))


def list_threads(include_archived: bool = True) -> list[Thread]:
    if not THREADS_DIR.exists():
        return []
    threads = [Thread(**json.loads(p.read_text())) for p in THREADS_DIR.glob("*.json")]
    threads = [t for t in threads if include_archived or not t.archived]
    return sorted(threads, key=lambda t: t.updated_at, reverse=True)


def session_exists(session_id: str) -> bool:
    """Did Claude Code actually save this conversation? (If the first message failed early, it may not have.)"""
    return any(CLAUDE_SESSIONS.glob(f"*/{session_id}.jsonl"))


def turn_config(thread: Thread, message: str, model: str | None = None, **limits) -> RunConfig:
    """The engine settings for sending one message in this chat."""
    model = model or thread.model
    return RunConfig(
        project=get_project(thread.project),
        prompt=message,
        model=model,
        session_id=thread.session_id,
        resume=session_exists(thread.session_id),
        thread_id=thread.thread_id,
        profile=thread.profile,
        **limits,
    )


def record_turn(thread: Thread, run_id: str, model: str) -> None:
    thread.run_ids.append(run_id)
    thread.model = model
    thread.updated_at = _now()
    thread.archived = False  # writing in a done chat reopens it
    thread.save()


def export_to_brain(thread: Thread) -> str | None:
    """Save an Ask chat to the brain (brain/chats/), so future chats can search it. Rewritten after each reply."""
    from .brain import BRAIN_DIR
    from .manager import read_meta

    lines = [f"# {thread.title}", "",
             f"- Ask chat · started {thread.created_at[:10]} · last {thread.updated_at[:16].replace('T', ' ')} UTC · {thread.model}", ""]
    for run_id in thread.run_ids:
        meta = read_meta(run_id) or {}
        if meta.get("prompt"):
            lines += ["## Mason", "", meta["prompt"].strip(), ""]
        if meta.get("result"):
            lines += ["## Claude", "", meta["result"].strip(), ""]
    folder = BRAIN_DIR / "chats"
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{thread.thread_id}.md"
    path.write_text("\n".join(lines))
    return str(path.relative_to(BRAIN_DIR))
