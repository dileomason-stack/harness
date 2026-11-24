"""Your Claude Code sessions (terminal, desktop app, IDE), read from the logs Claude Code keeps.

Claude Code saves every session as a .jsonl file in ~/.claude/projects/<folder>/<session-id>.jsonl,
one JSON line per event: your prompts, Claude's replies, each tool call, timestamps, token usage.
We read those files (never write them) so the Monitor can show work done outside the harness.

Big files are read incrementally: we remember how far we got and only read new lines.
"""
from __future__ import annotations

import json
import os
import shlex
import subprocess
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

from .config import PROJECTS_DIR

CLAUDE_PROJECTS = Path.home() / ".claude" / "projects"
WORKING_SECONDS = 90  # log written this recently = Claude is mid-reply

# How big a conversation is = how much Claude re-reads on EVERY message you send.
# Past these, a fresh chat (with a short summary carried over) is much cheaper.
CONTEXT_LONG = 80_000
CONTEXT_FRESH = 150_000


def context_level(tokens: int) -> str:
    return "fresh" if tokens >= CONTEXT_FRESH else "long" if tokens >= CONTEXT_LONG else "ok"


@dataclass
class Session:
    path: Path
    session_id: str
    offset: int = 0
    title: str = ""
    first_prompt: str = ""
    last_prompt: str = ""
    cwd: str = ""
    branch: str = ""
    model: str = ""
    entrypoint: str = ""
    first_ts: str = ""
    last_ts: str = ""
    turn_ended: bool = False          # last thing in the log was "Claude finished its turn"
    last_turn_end: str = ""
    entries: list[dict] = field(default_factory=list)   # tool calls, oldest first
    tokens_by_day: dict[str, int] = field(default_factory=dict)      # everything processed, incl. cache re-reads
    new_tokens_by_day: dict[str, int] = field(default_factory=dict)  # excluding cache re-reads
    context: int = 0                  # size of the conversation Claude re-reads on every message (latest)
    _seen_messages: set[str] = field(default_factory=set)
    mtime: float = 0.0

    @property
    def label(self) -> str:
        text = self.title or self.first_prompt or "Claude Code session"
        return " ".join(text.split())[:60]

    def status(self) -> str:
        if datetime.now().timestamp() - self.mtime < WORKING_SECONDS and not self.turn_ended:
            return "working"
        return "waiting" if self.turn_ended else "idle"


_cache: dict[Path, Session] = {}


def _local_day(ts: str) -> str:
    return datetime.fromisoformat(ts.replace("Z", "+00:00")).astimezone().date().isoformat()


def _prompt_text(content) -> str | None:
    """A real typed prompt (not a tool result or a system reminder)."""
    if isinstance(content, str):
        text = content
    elif isinstance(content, list):
        if any(isinstance(b, dict) and b.get("type") == "tool_result" for b in content):
            return None
        text = " ".join(b.get("text", "") for b in content if isinstance(b, dict) and b.get("type") == "text")
    else:
        return None
    text = text.strip()
    if not text or text.startswith("<") and ("system-reminder" in text[:40] or "command-" in text[:40]):
        return None
    return text


def _process(s: Session, e: dict) -> None:
    kind = e.get("type")
    ts = e.get("timestamp")
    if ts:
        s.first_ts = s.first_ts or ts
        s.last_ts = ts
    if kind == "ai-title":
        s.title = e.get("aiTitle") or s.title
    elif kind == "system" and e.get("subtype") == "turn_duration":
        s.turn_ended = True
        s.last_turn_end = ts or s.last_turn_end
    elif kind == "user":
        s.cwd = e.get("cwd") or s.cwd
        s.entrypoint = e.get("entrypoint") or s.entrypoint
        if e.get("isMeta"):
            return
        text = _prompt_text((e.get("message") or {}).get("content"))
        if text:
            s.first_prompt = s.first_prompt or text[:200]
            s.last_prompt = text[:200]
            s.turn_ended = False
    elif kind == "assistant":
        s.cwd = e.get("cwd") or s.cwd
        s.branch = e.get("gitBranch") or s.branch
        msg = e.get("message") or {}
        s.model = msg.get("model") or s.model
        s.turn_ended = False
        mid = msg.get("id")
        if mid and mid not in s._seen_messages and ts:
            s._seen_messages.add(mid)
            u = msg.get("usage") or {}
            used = sum(u.get(k, 0) or 0 for k in ("input_tokens", "cache_creation_input_tokens",
                                                  "cache_read_input_tokens", "output_tokens"))
            day = _local_day(ts)
            s.tokens_by_day[day] = s.tokens_by_day.get(day, 0) + used
            s.new_tokens_by_day[day] = s.new_tokens_by_day.get(day, 0) + used - (u.get("cache_read_input_tokens", 0) or 0)
            s.context = sum(u.get(k, 0) or 0 for k in ("input_tokens", "cache_creation_input_tokens",
                                                     "cache_read_input_tokens"))
        for block in msg.get("content") or []:
            if isinstance(block, dict) and block.get("type") == "tool_use":
                inp = block.get("input") or {}
                detail = next((str(inp[k]) for k in ("file_path", "pattern", "command", "path", "url", "query")
                               if k in inp), block.get("name", ""))
                s.entries.append({
                    "n": len(s.entries), "ts": ts or s.last_ts, "tool": block.get("name", "Tool"),
                    "path": inp.get("file_path") or inp.get("notebook_path") or inp.get("path"),
                    "detail": detail[:300], "cwd": s.cwd,
                })


def _refresh(path: Path) -> Session:
    s = _cache.get(path) or Session(path=path, session_id=path.stem)
    _cache[path] = s
    st = path.stat()
    s.mtime = st.st_mtime
    if st.st_size < s.offset:  # file was rewritten: start over
        s = _cache[path] = Session(path=path, session_id=path.stem, mtime=st.st_mtime)
    if st.st_size == s.offset:
        return s
    with open(path, "rb") as f:
        f.seek(s.offset)
        data = f.read()
    end = data.rfind(b"\n")
    if end < 0:
        return s
    for raw in data[: end + 1].splitlines():
        try:
            _process(s, json.loads(raw))
        except (json.JSONDecodeError, UnicodeDecodeError, TypeError, ValueError):
            continue
    s.offset += end + 1
    return s


def recent_sessions(hours: float = 24 * 7, exclude: set[str] | None = None) -> list[Session]:
    """Sessions with activity in the last `hours`, newest first. `exclude` = session ids the harness ran itself."""
    if not CLAUDE_PROJECTS.exists():
        return []
    cutoff = datetime.now().timestamp() - hours * 3600
    out = []
    for path in CLAUDE_PROJECTS.glob("*/*.jsonl"):
        try:
            if path.stat().st_mtime < cutoff or (exclude and path.stem in exclude):
                continue
            s = _refresh(path)
        except OSError:
            continue
        if s.entrypoint == "sdk-cli":  # headless runs (claude -p) from scripts and tests, not your sessions
            continue
        if s.first_prompt or s.entries:  # skip empty or system-only logs
            out.append(s)
    return sorted(out, key=lambda s: s.mtime, reverse=True)


def project_of(path: str | None) -> str | None:
    """Which ~/Developer project a path belongs to (by folder), if any."""
    root = str(PROJECTS_DIR) + "/"
    if path and path.startswith(root):
        return path[len(root):].split("/", 1)[0] or None
    return None


def main_project(s: Session) -> str | None:
    """A session's project: its folder if it ran inside one, else where most of its tool calls landed."""
    if (p := project_of(s.cwd + "/")):
        return p
    counts: dict[str, int] = {}
    for e in s.entries:
        if (p := project_of(e.get("path"))):
            counts[p] = counts.get(p, 0) + 1
    return max(counts, key=counts.get) if counts else None


def find(session_id: str) -> Session | None:
    for path in CLAUDE_PROJECTS.glob(f"*/{session_id}.jsonl"):
        return _refresh(path)
    return None


def open_in_terminal(s: Session) -> None:
    """Resume a session in a new Terminal window: cd <its folder> && claude --resume <id>."""
    folder = s.cwd if s.cwd and os.path.isdir(s.cwd) else str(Path.home())
    command = f"cd {shlex.quote(folder)} && claude --resume {shlex.quote(s.session_id)}"
    script = command.replace("\\", "\\\\").replace('"', '\\"')
    subprocess.run(["osascript", "-e", f'tell application "Terminal" to do script "{script}"',
                    "-e", 'tell application "Terminal" to activate'], check=True, timeout=10)


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")
