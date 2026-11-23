"""The engine: launches one Claude Code agent in headless mode and streams what it does.

How a run works:
1. Build the `claude -p` command: model, turn limit, allowed tools, brain notes.
2. Start it as a child process inside the project's folder.
3. Claude prints one JSON "event" per line while it works (stream-json):
   it started, it said something, it used a tool, it finished.
4. We read each line the moment it arrives, save it to the run's log,
   and pass it on to whoever is watching (the terminal now, the dashboard later).

It uses the official `claude` program with your normal login, never an API key.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Iterator

from .brain import build_context, notes_for
from .config import BRAIN_DIR, HARNESS_ROOT, RUNS_DIR
from .projects import Project

# Permission profiles: which tools an agent gets.
#   read  can look at code but can't change files or run commands (coding agents and chats)
#   ask   the Ask page: web search plus the brain tools, no access to your files
PROFILES: dict[str, list[str]] = {
    "read": ["Read", "Grep", "Glob"],
    "ask": ["WebSearch", "WebFetch", "Read"],
    # Only Claude Code's tool search (it looks up connector tools when needed, so they don't fill memory),
    # plus the read-only Gmail tools it's given.
    "review": ["ToolSearch"],
    "none": [],  # thinking only: everything it needs is in the prompt
    # Safe editing: can change files, but only inside its own copy of the project (see changes.py).
    "edit": ["Read", "Grep", "Glob", "Edit", "Write"],
}
# What's pre-approved, when narrower than the tool list. Ask may only read files you uploaded:
# "Read(./uploads/**)" allows reading inside its uploads folder; every other Read is denied (tested).
ALLOWED = {"ask": ["WebSearch", "WebFetch", "Read(./uploads/**)"]}
BRAIN_TOOLS = ["mcp__harness__brain_search", "mcp__harness__brain_read",
               "mcp__harness__brain_save_session", "mcp__harness__brain_suggest_edit"]
PROFILE_HAS_BRAIN_TOOLS = {"ask"}

ASK_GUIDE = """
# This chat
You are Mason's general assistant inside his harness: school, writing, research, planning.
It is not tied to a code project. Be concise and practical.
When he mentions earlier conversations or things he told you before, use brain_search first:
every past Ask chat is saved in the brain under chats/, along with his project notes.
The harness saves this chat to the brain automatically; don't call brain_save_session for it.
If Mason attaches files, they're listed in his message as uploads/...: open them with Read."""


@dataclass
class RunConfig:
    project: Project
    prompt: str
    model: str = "sonnet"   # haiku = cheapest, sonnet = everyday, opus = hardest jobs
    max_turns: int = 10     # each turn = one think-then-use-a-tool step
    profile: str = "read"
    use_brain: bool = True
    # Chats: continue an existing Claude Code conversation instead of starting fresh.
    session_id: str | None = None   # which conversation (None = a new one)
    resume: bool = False            # True = this conversation already exists, continue it
    thread_id: str | None = None    # the dashboard chat this run belongs to
    # Safety cap on total tokens processed (every turn re-reads the conversation so far,
    # so this grows fast). The run is stopped if it goes over.
    token_budget: int = 120_000
    # Extra tool rules for special runs (the daily review's read-only Gmail access).
    extra_allowed: list[str] = field(default_factory=list)
    disallowed: list[str] = field(default_factory=list)
    use_account_connectors: bool = False  # load the connectors from your Claude account (Gmail etc.)
    json_schema: dict | None = None       # ask for a structured (JSON) answer in this shape
    change_id: str | None = None          # safe editing: the change (branch + copy) this run works in
    review_of: str | None = None          # the change this run is reviewing
    # Other models (see providers.py / router.py): who answers, and what they need to know.
    provider: str = "claude"              # claude | ollama | gemini
    history: list = field(default_factory=list)  # earlier (question, answer) pairs, for non-Claude models
    private: bool = False
    route: dict | None = None             # the router's choice + reason, shown in the dashboard


EDIT_GUIDE = """
# Editing
You are working in a separate copy of this project on its own git branch. Mason reviews your changes
before anything reaches his real project, so make the change properly, but keep it focused:
change only what the task needs, match the existing style, and don't reformat unrelated code.
Don't commit (the harness does that) and don't run builds or installs.
End with: what you changed (file by file), why, and how Mason can test it."""


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _now_precise() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def build_command(cfg: RunConfig, session_id: str, context: str) -> list[str]:
    tools = ",".join(PROFILES[cfg.profile])
    allowed = ALLOWED.get(cfg.profile, PROFILES[cfg.profile]) + (BRAIN_TOOLS if cfg.profile in PROFILE_HAS_BRAIN_TOOLS else []) + cfg.extra_allowed
    cmd = [
        "claude", "-p",                       # headless: the prompt comes in on stdin
        "--output-format", "stream-json",     # one JSON event per line, live
        "--verbose",                          # required for stream-json
        "--model", cfg.model,
        "--max-turns", str(cfg.max_turns),
        "--tools", tools,                     # the only built-in tools it has
        "--allowedTools", ",".join(allowed),  # ...and they're pre-approved
        "--permission-mode", "dontAsk",       # anything else is denied, not asked about
        "--permission-prompts", "none",       # nobody is there to answer prompts
    ]
    if not cfg.use_account_connectors:
        cmd += ["--strict-mcp-config"]        # no connectors (Gmail etc.) unless asked for
    if cfg.disallowed:
        cmd += ["--disallowedTools", ",".join(cfg.disallowed)]
    if cfg.json_schema:
        cmd += ["--json-schema", json.dumps(cfg.json_schema)]
    if cfg.profile in PROFILE_HAS_BRAIN_TOOLS:
        cmd += ["--mcp-config", json.dumps({"mcpServers": {"harness": {
            "command": str(HARNESS_ROOT / ".venv" / "bin" / "python"),
            "args": ["-m", "harness.mcp_server"],
            "env": {"PYTHONPATH": str(HARNESS_ROOT)}}}})]
    if cfg.resume:
        cmd += ["--resume", session_id]       # continue the conversation, with its memory
    else:
        cmd += ["--session-id", session_id]   # our own ID, so we can continue it later
    if context:
        # Only on a conversation's first message: Claude Code keeps its instructions after that.
        cmd += ["--append-system-prompt", context]
    return cmd


# Runs in progress, so the dashboard can stop one: run_id -> its claude process.
_ACTIVE: dict[str, subprocess.Popen] = {}
_STOP_REQUESTED: set[str] = set()


def request_stop(run_id: str) -> bool:
    proc = _ACTIVE.get(run_id)
    if not proc:
        return False
    _STOP_REQUESTED.add(run_id)
    proc.terminate()
    return True


def _new_run_id(project: Project) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", project.name.lower()).strip("-")
    # The random ending keeps two runs started in the same second from colliding.
    return f"{datetime.now():%Y%m%d-%H%M%S}-{slug}-{uuid.uuid4().hex[:4]}"


def _write_meta(run_dir, meta: dict) -> None:
    (run_dir / "meta.json").write_text(json.dumps(meta, indent=2))


def run_text_model(cfg: RunConfig) -> Iterator[dict]:
    """A run answered by Ollama or Gemini: same files and events as a Claude run."""
    from . import providers

    run_id = _new_run_id(cfg.project)
    run_dir = RUNS_DIR / run_id
    run_dir.mkdir(parents=True)
    meta = {"run_id": run_id, "project": cfg.project.name, "project_path": str(cfg.project.path),
            "prompt": cfg.prompt, "model": cfg.model, "provider": cfg.provider, "profile": "text",
            "max_turns": 1, "brain_chars": 0, "brain_notes": [], "session_id": None, "thread_id": cfg.thread_id,
            "route": cfg.route, "started_at": _now(), "status": "running", "token_budget": cfg.token_budget}
    _write_meta(run_dir, meta)
    yield {"type": "harness_start", "run_id": run_id, "meta": meta}
    result = None
    try:
        with open(run_dir / "events.jsonl", "w") as log:
            for event in providers.run(cfg.provider, cfg.prompt, cfg.history, cfg.private):
                event["harness_ts"] = _now_precise()
                log.write(json.dumps(event) + "\n")
                if event["type"] == "result":
                    result = event
                yield event
        status = "done"
    except Exception as e:  # model not running, bad key, network...
        (run_dir / "stderr.log").write_text(str(e))
        yield {"type": "assistant", "message": {"id": f"err-{run_id}", "content": [{"type": "text", "text": f"⚠️ {e}"}]}}
        status = "error"
    usage = (result or {}).get("usage") or {}
    meta.update(status=status, ended_at=_now(), num_turns=1, duration_ms=(result or {}).get("duration_ms"),
                tokens_used=usage.get("input_tokens", 0) + usage.get("output_tokens", 0), usage=usage,
                api_equivalent_usd=0.0, result=(result or {}).get("result"))
    _write_meta(run_dir, meta)


def run_agent(cfg: RunConfig) -> Iterator[dict]:
    """Start an agent and yield each event as it happens."""
    if cfg.provider != "claude":
        yield from run_text_model(cfg)
        return
    if cfg.profile not in PROFILES:
        raise ValueError(f"Unknown profile {cfg.profile!r}. Options: {', '.join(PROFILES)}")

    run_id = _new_run_id(cfg.project)
    run_dir = RUNS_DIR / run_id
    run_dir.mkdir(parents=True)
    session_id = cfg.session_id or str(uuid.uuid4())
    context = build_context(cfg.project.name) if cfg.use_brain and not cfg.resume else ""
    if cfg.profile == "ask" and not cfg.resume:
        context += ASK_GUIDE
    if cfg.profile == "edit" and not cfg.resume:
        context += EDIT_GUIDE

    meta = {
        "run_id": run_id,
        "project": cfg.project.name,
        "project_path": str(cfg.project.path),
        "prompt": cfg.prompt,
        "model": cfg.model,
        "profile": cfg.profile,
        "max_turns": cfg.max_turns,
        "brain_chars": len(context),
        # Which brain notes it was given (the Monitor shows these as LOAD lines).
        "brain_notes": [str(n.relative_to(BRAIN_DIR)) for n in notes_for(cfg.project.name)] if context else [],
        "session_id": session_id,
        "thread_id": cfg.thread_id,
        "change_id": cfg.change_id,
        "review_of": cfg.review_of,
        "provider": "claude",
        "route": cfg.route,
        "resumed": cfg.resume,
        "started_at": _now(),
        "status": "running",
    }
    _write_meta(run_dir, meta)

    # Never let a stray API key make this a paid run: in -p mode it would win over your login.
    env = os.environ.copy()
    env.pop("ANTHROPIC_API_KEY", None)

    stderr_file = open(run_dir / "stderr.log", "w")
    proc = subprocess.Popen(
        build_command(cfg, session_id, context),
        cwd=cfg.project.path,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=stderr_file,  # to a file, so a chatty error stream can't jam the pipe
        text=True,
        env=env,
    )
    proc.stdin.write(cfg.prompt)
    proc.stdin.close()
    _ACTIVE[run_id] = proc

    yield {"type": "harness_start", "run_id": run_id, "meta": meta}

    result: dict | None = None
    rate_limit: dict | None = None  # your plan's usage windows, as Claude Code reports them
    stopped = False
    over_budget = False
    tokens_used = 0
    counted_messages: set[str] = set()
    try:
        with open(run_dir / "events.jsonl", "w") as log:
            for line in proc.stdout:
                line = line.strip()
                if not line:
                    continue
                try:
                    event = json.loads(line)
                except json.JSONDecodeError:
                    event = {"type": "raw", "text": line}
                # Stamp when it happened (Claude's events don't carry a time), for the access log.
                event["harness_ts"] = _now_precise()
                log.write(json.dumps(event) + "\n")
                log.flush()
                if event.get("type") == "result":
                    result = event
                if event.get("type") == "rate_limit_event":
                    rate_limit = event.get("rate_limit_info") | {"as_of": event["harness_ts"]}
                yield event

                # Token budget: add up each model call once (one call can arrive as several events).
                message = event.get("message", {}) if event.get("type") == "assistant" else {}
                if message.get("id") and message["id"] not in counted_messages:
                    counted_messages.add(message["id"])
                    u = message.get("usage", {})
                    tokens_used += sum(u.get(k, 0) for k in ("input_tokens", "cache_creation_input_tokens",
                                                             "cache_read_input_tokens", "output_tokens"))
                    yield {"type": "harness_tokens", "tokens_used": tokens_used,
                           "token_budget": cfg.token_budget}
                    if tokens_used > cfg.token_budget:
                        over_budget = True
                        proc.terminate()
                        yield {"type": "harness_over_budget", "tokens_used": tokens_used,
                               "token_budget": cfg.token_budget}
                        break
        proc.wait()
    except (KeyboardInterrupt, GeneratorExit):
        stopped = True
        proc.terminate()
        raise
    finally:
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
        stderr_file.close()
        _ACTIVE.pop(run_id, None)
        if run_id in _STOP_REQUESTED:
            _STOP_REQUESTED.discard(run_id)
            stopped = True

        if stopped:
            status = "stopped"
        elif over_budget:
            status = "over_budget"
        elif result and not result.get("is_error") and result.get("subtype") == "success":
            status = "done"
        else:
            status = "error"
        meta.update(
            status=status,
            tokens_used=tokens_used,
            token_budget=cfg.token_budget,
            ended_at=_now(),
            exit_code=proc.returncode,
            num_turns=(result or {}).get("num_turns"),
            duration_ms=(result or {}).get("duration_ms"),
            # What the run would cost on the paid API. On your plan it isn't billed,
            # but it's a good way to compare how heavy runs are.
            api_equivalent_usd=(result or {}).get("total_cost_usd"),
            usage=(result or {}).get("usage"),
            result=(result or {}).get("result"),
            structured_output=(result or {}).get("structured_output"),
            rate_limit=rate_limit,
        )
        _write_meta(run_dir, meta)


def fill_tokens(meta: dict) -> dict:
    """Older runs didn't record tokens_used; work it out from their final usage."""
    if meta.get("tokens_used") is None and meta.get("usage"):
        u = meta["usage"]
        meta["tokens_used"] = sum(u.get(k, 0) for k in ("input_tokens", "cache_creation_input_tokens",
                                                        "cache_read_input_tokens", "output_tokens"))
    return meta


def list_runs(limit: int = 20) -> list[dict]:
    if not RUNS_DIR.exists():
        return []
    metas = []
    for run_dir in sorted(RUNS_DIR.iterdir(), reverse=True):
        meta_file = run_dir / "meta.json"
        if meta_file.exists():
            metas.append(fill_tokens(json.loads(meta_file.read_text())))
        if len(metas) >= limit:
            break
    return metas
