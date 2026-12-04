"""The web server: the dashboard talks to this.

Only reachable from this Mac (127.0.0.1), never from the network.

  GET  /api/projects              your projects
  GET  /api/runs                  recent runs
  POST /api/runs                  launch an agent
  GET  /api/runs/{id}/stream      live timeline of a run (Server-Sent Events)
  POST /api/runs/{id}/stop        stop a running agent
  GET  /api/stats                 today's runs and tokens

  Chats (threads):
  GET   /api/threads              all chats, newest activity first
  POST  /api/threads              start a chat with a first message
  GET   /api/threads/{id}         one chat with all its messages
  POST  /api/threads/{id}/messages   send a message
  POST  /api/threads/{id}/stop    stop the reply in progress
  PATCH /api/threads/{id}         rename, mark done, or reopen
"""
from __future__ import annotations

import asyncio
import json
import re
import subprocess
from datetime import datetime
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import todo
from .brain import project_note
from .config import HARNESS_ROOT, PROJECTS_DIR
from .manager import MAX_CONCURRENT, RunManager, TooManyRuns, load_items, read_meta
from .projects import Project, discover_projects, get_project
from .runner import PROFILES, RunConfig, list_runs
from . import providers, router, sessions
from .threads import Thread, list_threads, load_thread, new_thread, record_turn, turn_config

app = FastAPI(title="Harness")
manager = RunManager()

MODELS = ["haiku", "sonnet", "opus"]


class LaunchRequest(BaseModel):
    project: str
    prompt: str = Field(min_length=1, max_length=20_000)
    model: str = "sonnet"
    max_turns: int = Field(10, ge=1, le=100)
    token_budget: int = Field(120_000, ge=5_000, le=2_000_000)
    use_brain: bool = True
    edit: bool = False  # safe editing: work on a separate branch + copy, review before merging


def _run_summary(meta: dict) -> dict:
    live = manager.runs.get(meta["run_id"])
    status = meta.get("status")
    if status == "running" and (live is None or live.done):
        status = "interrupted"
    return {k: meta.get(k) for k in ("run_id", "project", "prompt", "model", "started_at", "ended_at",
                                     "num_turns", "duration_ms", "tokens_used", "token_budget",
                                     "api_equivalent_usd", "thread_id")} | {"status": status}


@app.get("/api/projects")
def projects():
    runs = list_runs(500)
    last_run = {}
    for m in runs:  # newest first, so the first one seen per project is its latest
        last_run.setdefault(m["project"], m.get("started_at"))
    return [{"name": p.name, "is_git": p.is_git, "has_note": project_note(p.name) is not None,
             "last_run": last_run.get(p.name)} for p in discover_projects()]


class NewProject(BaseModel):
    name: str = Field(min_length=1, max_length=60)


@app.post("/api/projects")
def projects_new(req: NewProject, request: Request):
    """A new, empty project: a folder in ~/Developer with git set up, ready for a Code chat."""
    _local_only(request.headers.get("host"))
    name = re.sub(r"\s+", "-", req.name.strip())
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", name):
        raise HTTPException(400, "Use letters, numbers, dashes or underscores (spaces become dashes).")
    path = PROJECTS_DIR / name
    if any(p.name.lower() == name.lower() for p in PROJECTS_DIR.iterdir()):
        raise HTTPException(409, f"There's already a project called {name}.")
    path.mkdir(parents=True)
    subprocess.run(["git", "init", "-q", "-b", "main"], cwd=path, capture_output=True, timeout=20)
    (path / "README.md").write_text(f"# {name}\n")
    return {"name": name}


@app.get("/api/runs")
def runs(limit: int = 50):
    return [_run_summary(m) for m in list_runs(limit)]


@app.get("/api/runs/{run_id}")
def run_detail(run_id: str):
    """One run's status and final answer (the phone screen uses this to show chat replies)."""
    live = manager.runs.get(run_id)
    meta = (live.meta if live else None) or read_meta(run_id)
    if not meta:
        raise HTTPException(404, "No such run.")
    return {"run_id": run_id, "status": meta.get("status"), "result": meta.get("result") or "",
            "provider": meta.get("provider") or "Claude", "model": meta.get("model"),
            "done": not (live and not live.done)}


@app.get("/api/models")
def models_status():
    """Which models are set up: Claude always; Local (Ollama) when installed."""
    return providers.status()


@app.get("/api/options")
def options():
    return {"models": MODELS, "profiles": list(PROFILES), "max_concurrent": MAX_CONCURRENT}


@app.post("/api/runs")
def launch(req: LaunchRequest):
    if req.model not in MODELS:
        raise HTTPException(400, f"Model must be one of {MODELS}")
    try:
        project = get_project(req.project)
    except ValueError as e:
        raise HTTPException(400, str(e))
    change = None
    if req.edit:
        if manager.active_count() >= MAX_CONCURRENT:
            raise HTTPException(429, f"Already running {MAX_CONCURRENT} agents. Wait for one to finish or stop one.")
        try:
            change, project = changes.start(project.name, req.prompt)
        except changes.ChangeError as e:
            raise HTTPException(400, str(e))
    cfg = RunConfig(project, req.prompt, model=req.model, max_turns=req.max_turns,
                    token_budget=req.token_budget, use_brain=req.use_brain,
                    profile="edit" if change else "read", change_id=change["id"] if change else None)
    try:
        live = manager.start(cfg)
    except TooManyRuns as e:
        if change:
            changes.discard(change["id"])
        raise HTTPException(429, str(e))
    if change:
        changes.attach_run(change["id"], live.run_id)
    return {"run_id": live.run_id, "change_id": change["id"] if change else None}


@app.post("/api/runs/{run_id}/stop")
def stop(run_id: str):
    if not manager.stop(run_id):
        raise HTTPException(404, "That run isn't running.")
    return {"ok": True}


@app.get("/api/runs/{run_id}/stream")
async def stream(run_id: str, request: Request):
    live = manager.runs.get(run_id)
    if live is None and load_items(run_id) is None:
        raise HTTPException(404, "No such run.")

    async def events():
        if live is None:  # finished before this server started: replay its log
            for item in load_items(run_id) or []:
                yield f"data: {json.dumps(item)}\n\n"
            return
        sent = 0
        while not await request.is_disconnected():
            while sent < len(live.items):
                yield f"data: {json.dumps(live.items[sent])}\n\n"
                sent += 1
            if live.done and sent >= len(live.items):
                return
            await asyncio.sleep(0.15)

    return StreamingResponse(events(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache"})


@app.get("/api/stats")
def stats():
    today = datetime.now().astimezone().date()
    runs_today = tokens_today = 0
    for m in list_runs(500):
        started = datetime.fromisoformat(m["started_at"]).astimezone().date()
        if started != today:
            continue
        runs_today += 1
        tokens_today += m.get("tokens_used") or 0
    return {"runs_today": runs_today, "tokens_today": tokens_today,
            "active": manager.active_count(), "max_concurrent": MAX_CONCURRENT}


# ---------- Chats ----------

class Upload(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    data_b64: str = Field(max_length=40_000_000)  # ~30 MB file


UPLOAD_TYPES = {".heic", ".pdf", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".txt", ".md", ".csv", ".json", ".py", ".swift", ".html"}


@app.post("/api/uploads")
def upload(req: Upload):
    """Save a file for an Ask chat. Ask can read only files in this uploads folder."""
    import base64
    import re as _re
    import uuid as _uuid
    from .projects import ASK
    suffix = Path(req.name).suffix.lower()
    if suffix not in UPLOAD_TYPES:
        raise HTTPException(400, f"Can't attach {suffix or 'that'} files. Try PDF, images, or text.")
    safe = _re.sub(r"[^A-Za-z0-9._ -]+", "_", Path(req.name).name)[:120]
    folder = ASK.path / "uploads" / f"{datetime.now():%Y%m%d-%H%M%S}-{_uuid.uuid4().hex[:4]}"
    folder.mkdir(parents=True, exist_ok=True)
    try:
        (folder / safe).write_bytes(base64.b64decode(req.data_b64, validate=True))
    except ValueError:
        raise HTTPException(400, "That file didn't upload correctly.")
    if suffix == ".heic":  # iPhone photo format: convert so Claude can read it
        jpg = (folder / safe).with_suffix(".jpg")
        subprocess.run(["sips", "-s", "format", "jpeg", str(folder / safe), "--out", str(jpg)],
                       capture_output=True, timeout=60)
        if jpg.exists():
            (folder / safe).unlink()
            safe = jpg.name
    return {"path": str((folder / safe).relative_to(ASK.path)), "name": safe}


def _uploads_only(files: list[str]) -> list[str]:
    """Keep only real files inside the Ask uploads folder (never trust a path from the browser)."""
    from .projects import ASK
    root = (ASK.path / "uploads").resolve()
    return [f for f in files if root in (ASK.path / f).resolve().parents and (ASK.path / f).exists()]


@app.get("/api/uploads/{path:path}")
def get_upload(path: str):
    """Show an uploaded file (e.g. a screenshot attached to a to-do)."""
    from fastapi.responses import FileResponse
    if not _uploads_only([path]):
        raise HTTPException(404, "No such file.")
    from .projects import ASK
    return FileResponse(ASK.path / path)


def _with_files(message: str, files: list[str]) -> str:
    from .projects import ASK
    ok = []
    for f in files:
        p = (ASK.path / f).resolve()
        if (ASK.path / "uploads").resolve() in p.parents and p.exists():
            ok.append(str(p.relative_to(ASK.path.resolve())))
    if not ok:
        return message
    return message + "\n\nAttached files (open with Read): " + ", ".join(ok)


class NewThreadRequest(BaseModel):
    project: str
    message: str = Field(min_length=1, max_length=50_000)
    files: list[str] = []
    private: bool = False
    model: str = "sonnet"
    max_turns: int = Field(15, ge=1, le=100)
    token_budget: int = Field(150_000, ge=5_000, le=2_000_000)


class MessageRequest(BaseModel):
    message: str = Field(min_length=1, max_length=50_000)
    files: list[str] = []
    private: bool = False
    model: str | None = None
    max_turns: int = Field(15, ge=1, le=100)
    token_budget: int = Field(150_000, ge=5_000, le=2_000_000)


class ThreadPatch(BaseModel):
    title: str | None = Field(None, min_length=1, max_length=120)
    archived: bool | None = None


def _running_run(thread: Thread) -> str | None:
    for run_id in thread.run_ids:
        live = manager.runs.get(run_id)
        if live and not live.done:
            return run_id
    return None


def _thread_summary(thread: Thread) -> dict:
    metas = [m for m in (read_meta(r) for r in thread.run_ids) if m]
    status = "working" if _running_run(thread) else "done" if thread.archived else "waiting"
    last = metas[-1] if metas else {}
    return {
        "thread_id": thread.thread_id, "project": thread.project, "title": thread.title,
        "model": thread.model, "created_at": thread.created_at, "updated_at": thread.updated_at,
        "status": status, "messages": len(thread.run_ids),
        "tokens_total": sum(m.get("tokens_used") or 0 for m in metas),
        "last_reply": (last.get("result") or "")[:200], "last_status": last.get("status"),
        "context": (ctx := _thread_context(thread)), "context_level": sessions.context_level(ctx),
        "carry": thread.carry if not thread.run_ids else "",
    }


def _thread_context(thread: Thread) -> int:
    """How much Claude re-reads per message in this chat (0 if Claude hasn't answered in it)."""
    s = sessions.find(thread.session_id)
    return s.context if s else 0


def _get_thread(thread_id: str) -> Thread:
    thread = load_thread(thread_id)
    if thread is None:
        raise HTTPException(404, "No such chat.")
    return thread


def _history(thread: Thread) -> list[tuple[str, str]]:
    pairs = []
    for run_id in thread.run_ids:
        m = read_meta(run_id) or {}
        if m.get("prompt") and m.get("result"):
            pairs.append((m["prompt"], m["result"]))
    return pairs


def _send(thread: Thread, message: str, model: str | None, max_turns: int, token_budget: int,
          files: bool = False, private: bool = False) -> str:
    model = model or thread.model
    if thread.carry and not thread.run_ids:  # a fresh chat: hand over the summary of the old one
        message = f"(Picking up from an earlier chat. Summary of it:\n{thread.carry})\n\n{message}"
    allowed = router.CHOICES if thread.project == "Ask" else MODELS
    if model not in allowed:
        raise HTTPException(400, f"Model must be one of {allowed}")
    if _running_run(thread):
        raise HTTPException(409, "Still replying in this chat. Wait or stop it first.")
    if thread.project == "Ask":
        route = router.decide(message, model, files=files, private=private)
        info = {"choice": model, "provider": route.provider, "model": route.model, "label": route.label, "reason": route.reason}
        if route.provider != "claude":
            cfg = RunConfig(get_project("Ask"), message, model=route.label.lower(), provider=route.provider,
                            history=_history(thread), private=private, thread_id=thread.thread_id, route=info)
        else:
            # Catch Claude up on answers other models gave in this chat (its own memory only has its turns).
            others = [(q, a) for rid, (q, a) in zip(thread.run_ids, _history(thread))
                      if (read_meta(rid) or {}).get("provider", "claude") != "claude"]
            if others:
                recap = "\n".join(f"Q: {q[:500]}\nA: {a[:800]}" for q, a in others[-4:])
                message = f"(Earlier in this chat, answered by another model:\n{recap})\n\n{message}"
            cfg = turn_config(thread, message, route.model, max_turns=max_turns, token_budget=token_budget)
            cfg.route = info
        try:
            live = manager.start(cfg)
        except TooManyRuns as e:
            raise HTTPException(429, str(e))
        record_turn(thread, live.run_id, model)
        return live.run_id
    cfg = turn_config(thread, message, model, max_turns=max_turns, token_budget=token_budget)
    try:
        live = manager.start(cfg)
    except TooManyRuns as e:
        raise HTTPException(429, str(e))
    record_turn(thread, live.run_id, model)
    return live.run_id


@app.get("/api/threads")
def threads(project: str | None = None):
    return [_thread_summary(t) for t in list_threads() if project in (None, t.project)]


@app.post("/api/threads")
def start_thread(req: NewThreadRequest):
    try:
        project = get_project(req.project)
    except ValueError as e:
        raise HTTPException(400, str(e))
    thread = new_thread(project, req.message, req.model, profile="ask" if project.name == "Ask" else "read")
    try:
        run_id = _send(thread, _with_files(req.message, req.files), req.model, req.max_turns, req.token_budget,
                       files=bool(req.files), private=req.private)
    except HTTPException:
        thread.path.unlink(missing_ok=True)  # don't leave an empty chat behind
        raise
    return {"thread_id": thread.thread_id, "run_id": run_id}


@app.get("/api/threads/{thread_id}")
def get_thread(thread_id: str):
    thread = _get_thread(thread_id)
    turns = []
    for run_id in thread.run_ids:
        live = manager.runs.get(run_id)
        meta = (live.meta if live else None) or read_meta(run_id) or {}
        turns.append({"run_id": run_id, "message": meta.get("prompt", ""), "model": meta.get("model"),
                      "started_at": meta.get("started_at"), "live": bool(live and not live.done)})
    return _thread_summary(thread) | {"turns": turns}


@app.post("/api/threads/{thread_id}/messages")
def send_message(thread_id: str, req: MessageRequest):
    thread = _get_thread(thread_id)
    return {"run_id": _send(thread, _with_files(req.message, req.files), req.model, req.max_turns, req.token_budget,
                            files=bool(req.files), private=req.private)}


@app.post("/api/threads/{thread_id}/stop")
def stop_thread(thread_id: str):
    run_id = _running_run(_get_thread(thread_id))
    if not run_id or not manager.stop(run_id):
        raise HTTPException(404, "Nothing is running in this chat.")
    return {"ok": True}


HANDOFF = """Write a handoff note so this conversation can continue in a NEW chat that can't see the old one.
Include only what's needed to carry on: the goal, key facts and decisions (with numbers, names, dates),
what's already been done or answered, and open questions / the next step. Plain bullet points, under 250 words.
Don't add anything that isn't in the conversation."""


@app.post("/api/threads/{thread_id}/fresh")
def fresh_thread(thread_id: str):
    """Start fresh: summarize this chat, open a new one that starts from the summary, archive the old one.
    The full old chat stays in the brain (brain/chats/), so "what did we say about..." still finds details."""
    old = _get_thread(thread_id)
    if _running_run(old):
        raise HTTPException(409, "Still replying in this chat. Wait or stop it first.")
    pairs = _history(old)
    if not pairs:
        raise HTTPException(400, "Nothing to carry over yet.")
    transcript = "\n\n".join(f"YOU: {q}\nASSISTANT: {a}" for q, a in pairs)
    if len(transcript) > 40_000:  # keep the start (the goal) and the most recent part
        transcript = transcript[:8_000] + "\n\n[...]\n\n" + transcript[-32_000:]
    try:  # the local model writes it: free, and private chats stay on the Mac
        summary, *_ = providers.ask_ollama(HANDOFF, [{"role": "user", "content": transcript}])
        by = "Local"
    except Exception:
        summary = "\n".join(f"- You asked: {q[:300]}\n  Answer: {a[:500]}" for q, a in pairs[-3:])
        by = "last messages (Local isn't running)"
    new = new_thread(get_project(old.project), "\u21aa " + old.title.lstrip("\u21aa "), old.model, profile=old.profile)
    new.title = "\u21aa " + old.title.lstrip("\u21aa ")
    new.carry = summary.strip()
    new.save()
    old.archived = True
    old.save()
    return {"thread_id": new.thread_id, "summary": new.carry, "summarized_by": by}


@app.patch("/api/threads/{thread_id}")
def update_thread(thread_id: str, req: ThreadPatch):
    thread = _get_thread(thread_id)
    if req.title is not None:
        thread.title = req.title
    if req.archived is not None:
        thread.archived = req.archived
    thread.save()
    return _thread_summary(thread)


# ---------- Ask chats are saved to the brain after every reply ----------

def _save_ask_chat(meta: dict) -> None:
    if meta.get("thread_id") and meta.get("project") == "Ask":
        from .threads import export_to_brain
        if (thread := load_thread(meta["thread_id"])):
            export_to_brain(thread)


manager.on_finish.append(_save_ask_chat)


# ---------- Safe editing: changes on branches ----------

from . import changes  # noqa: E402

manager.on_finish.append(changes.finish)

REVIEW_SCHEMA = {
    "type": "object",
    "properties": {
        "verdict": {"type": "string", "enum": ["looks_good", "has_concerns"]},
        "summary": {"type": "string", "description": "2-3 sentences for Mason, plain language"},
        "issues": {"type": "array", "items": {"type": "object", "properties": {
            "file": {"type": "string"}, "problem": {"type": "string"},
            "severity": {"type": "string", "enum": ["high", "medium", "low"]}},
            "required": ["file", "problem", "severity"]}},
    },
    "required": ["verdict", "summary", "issues"],
}


def _save_review(meta: dict) -> None:
    if meta.get("review_of") and meta.get("status") == "done" and meta.get("structured_output"):
        changes.save_review(meta["review_of"], meta["structured_output"] | {"run_id": meta["run_id"]})


manager.on_finish.append(_save_review)

from . import autofix  # noqa: E402

autofix.setup(manager, REVIEW_SCHEMA)  # after changes.finish and _save_review: it reads what they saved


def _change_or_404(cid: str) -> dict:
    try:
        return changes.load(cid)
    except changes.ChangeError as e:
        raise HTTPException(404, str(e))


@app.get("/api/changes")
def list_changes_api():
    out = []
    for c in changes.list_changes():
        live = manager.runs.get(c.get("run_id") or "")
        if c["status"] == "working" and not (live and not live.done):
            c["status"] = "interrupted"
        out.append(c)
    return out


@app.get("/api/changes/{cid}")
def get_change(cid: str):
    c = _change_or_404(cid)
    meta = read_meta(c["run_id"]) if c.get("run_id") else None
    return c | {"diff": changes.diff(cid) if c["status"] in ("ready", "working") else "",
                "agent_summary": (meta or {}).get("result")}


@app.post("/api/changes/{cid}/merge")
def merge_change(cid: str):
    _change_or_404(cid)
    try:
        return changes.merge(cid)
    except changes.ChangeError as e:
        raise HTTPException(409, str(e))


@app.post("/api/changes/{cid}/discard")
def discard_change(cid: str):
    _change_or_404(cid)
    try:
        return changes.discard(cid)
    except changes.ChangeError as e:
        raise HTTPException(409, str(e))


class LineNote(BaseModel):
    file: str
    line: str = ""     # "line 42" / "removed line" (shown to the agent as-is)
    code: str = ""     # the line's text, so the agent can find it even if numbers shift
    note: str = Field(..., max_length=4000)


class Revision(BaseModel):
    notes: list[LineNote] = []
    message: str = Field("", max_length=20_000)


@app.post("/api/changes/{cid}/revise")
def revise_change(cid: str, req: Revision):
    """Send it back: the same agent fixes your notes in the same copy (and remembers what it did)."""
    c = _change_or_404(cid)
    if not req.notes and not req.message.strip():
        raise HTTPException(400, "Add a note on a line, or say what to fix.")
    lines = [f"- {n.file} ({n.line or 'near'}: `{n.code.strip()[:160]}`): {n.note.strip()}" for n in req.notes]
    notes = "\n".join(lines) + (("\n" if lines else "") + req.message.strip() if req.message.strip() else "")
    prompt = (f"Mason looked at your change (the task was: {c['task']!r}) and wants these fixed before he merges it.\n\n"
              f"{notes}\n\nFix them in this same copy. Keep the rest of your work unless a note says otherwise. "
              "When you're done, reply with a short list: each note and what you did about it.")
    meta = read_meta(c["run_id"]) if c.get("run_id") else None
    session = (meta or {}).get("session_id")
    try:
        change, project = changes.revise(cid, notes)
    except changes.ChangeError as e:
        raise HTTPException(409, str(e))
    cfg = RunConfig(project, prompt, model=(meta or {}).get("model") or "sonnet", max_turns=25, token_budget=300_000,
                    profile="edit", change_id=cid, session_id=session, resume=bool(session))
    try:
        live = manager.start(cfg)
    except TooManyRuns as e:
        c2 = changes.load(cid); c2["status"] = "ready"; changes._save(c2)
        raise HTTPException(429, str(e))
    changes.attach_run(cid, live.run_id)
    return {"run_id": live.run_id, "round": change["rounds"]}


@app.post("/api/changes/{cid}/review")
def review_change(cid: str):
    """The change reviewer: a second, read-only agent checks the diff for bugs."""
    c = _change_or_404(cid)
    if c["status"] != "ready":
        raise HTTPException(409, "Only changes that are ready can be reviewed.")
    d = changes.diff(cid)
    prompt = (f"Review this code change before Mason merges it. The task was: {c['task']!r}.\n"
              "Check for bugs, broken behavior, things the task asked for that are missing, and risky side effects. "
              "You can read files in this copy of the project for context. Be concrete; don't nitpick style.\n\n"
              f"DIFF\n{d[:40_000]}")
    cfg = RunConfig(Project(c["project"], Path(c["worktree"]), True), prompt, model="sonnet", max_turns=10,
                    profile="read", token_budget=150_000, review_of=cid, json_schema=REVIEW_SCHEMA)
    try:
        live = manager.start(cfg)
    except TooManyRuns as e:
        raise HTTPException(429, str(e))
    return {"run_id": live.run_id}


# ---------- Release checker ----------

from . import release  # noqa: E402

manager.on_finish.append(release.save)


class ReleaseRequest(BaseModel):
    project: str


@app.post("/api/agents/release-check")
def release_check(req: ReleaseRequest):
    try:
        cfg = release.config(req.project)
    except ValueError as e:
        raise HTTPException(400, str(e))
    try:
        live = manager.start(cfg)
    except TooManyRuns as e:
        raise HTTPException(429, str(e))
    return {"run_id": live.run_id}


# ---------- Plan usage + end-of-week queue ----------

from . import endweek, plan  # noqa: E402

plan.keep_fresh()
manager.on_finish.append(endweek.finish)


class QueueAdd(BaseModel):
    project: str
    prompt: str = Field(min_length=1, max_length=20_000)
    kind: str = "report"
    model: str = "opus"
    title: str = ""
    source: str = "you"


@app.get("/api/plan")
def plan_usage(refresh: bool = False):
    plan.last_viewed = __import__("time").time()
    return plan.current(refresh_if_stale=refresh)


@app.get("/api/queue")
def queue_list():
    return {"items": endweek.items(), "state": endweek.state(), "offer": endweek.offer(),
            "suggestions": endweek.suggestions(), "stop_at": endweek.STOP_AT}


@app.post("/api/queue")
def queue_add(req: QueueAdd):
    if req.model not in MODELS:
        raise HTTPException(400, f"Model must be one of {MODELS}")
    try:
        return endweek.add(req.project, req.prompt, req.kind, req.model, req.title, req.source)
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.delete("/api/queue/{qid}")
def queue_remove(qid: str):
    try:
        endweek.remove(qid)
    except ValueError as e:
        raise HTTPException(400, str(e))
    return {"ok": True}


@app.post("/api/queue/start")
def queue_start():
    if not any(i["status"] == "queued" for i in endweek.items()):
        raise HTTPException(400, "The queue is empty.")
    endweek.start(manager)
    return endweek.state()


@app.post("/api/queue/stop")
def queue_stop():
    endweek.stop()
    return endweek.state()


# ---------- Mac notifications ----------

from . import notify  # noqa: E402

notify.watch_sessions()


@app.get("/api/notify")
def notify_get():
    return {"enabled": notify.enabled()}


@app.post("/api/notify")
def notify_set(on: bool):
    notify.set_enabled(on)
    if on:
        notify.send("Harness", "Notifications are on.")
    return {"enabled": notify.enabled()}


# ---------- Brain gardener (learning) ----------

from . import gardener  # noqa: E402

manager.on_finish.append(gardener.save)


@app.post("/api/brain/learn")
def brain_learn():
    try:
        live = manager.start(gardener.config())
    except TooManyRuns as e:
        raise HTTPException(429, str(e))
    return {"run_id": live.run_id}


# ---------- Schedules: gardener and house hunter weekly ----------

from . import schedule  # noqa: E402

schedule.keep_running(manager)


class ScheduleChange(BaseModel):
    on: bool | None = None
    time: str | None = None
    day: str | None = None


@app.get("/api/backup")
def backup_status():
    from . import backup
    return backup.last() or {}


@app.post("/api/backup")
def backup_now():
    from . import backup
    try:
        return backup.run()
    except (RuntimeError, subprocess.SubprocessError) as e:
        raise HTTPException(500, str(e))


@app.get("/api/schedule")
def schedule_get():
    return {"settings": schedule.settings(), "next": schedule.next_runs()}


@app.post("/api/schedule/{job}")
def schedule_set(job: str, change: ScheduleChange):
    try:
        schedule.update(job, change.model_dump(exclude_none=True))
    except ValueError as e:
        raise HTTPException(400, str(e))
    return schedule_get()


# Lifetime token ledger: refreshed in the background every minute.
from . import usage  # noqa: E402

usage.keep_updated()


# ---------- Brain tab ----------

from . import brain as brain_mod  # noqa: E402


class NoteSave(BaseModel):
    path: str
    content: str = Field(max_length=500_000)


@app.get("/api/brain/notes")
def brain_notes():
    out = []
    for p in brain_mod.all_notes():
        rel = brain_mod.rel_of(p)
        out.append({"path": rel, "title": brain_mod.title_of(p), "folder": str(Path(rel).parent),
                    "updated": datetime.fromtimestamp(p.stat().st_mtime).astimezone().isoformat(timespec="seconds"),
                    "links": len(brain_mod.links_of(p)), "size": p.stat().st_size})
    return out


@app.get("/api/brain/note")
def brain_note(path: str):
    try:
        p = brain_mod.find_note(path) or brain_mod.note_path(path)
    except ValueError as e:
        raise HTTPException(400, str(e))
    if not p.exists():
        raise HTTPException(404, "No such note.")
    return {"path": brain_mod.rel_of(p), "title": brain_mod.title_of(p), "content": p.read_text(),
            "links": brain_mod.links_of(p), "backlinks": brain_mod.backlinks_of(p),
            "pending": [s for s in brain_mod.list_suggestions() if s["note"] == brain_mod.rel_of(p)]}


@app.put("/api/brain/note")
def brain_save(req: NoteSave):
    """Mason editing his own notes directly (no approval needed: it's him)."""
    try:
        p = brain_mod.note_path(req.path)
    except ValueError as e:
        raise HTTPException(400, str(e))
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(req.content)
    return {"ok": True, "path": brain_mod.rel_of(p)}


class NewNote(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    content: str = Field(min_length=1, max_length=500_000)
    folder: str = "notes"


@app.post("/api/brain/notes")
def brain_create(req: NewNote):
    """Mason adding a new note (e.g. a claude.ai chat he wants to keep)."""
    return {"path": brain_mod.create_note(req.folder, req.title, req.content)}


@app.get("/api/brain/search")
def brain_search_api(q: str):
    return brain_mod.search(q, limit=20)


@app.get("/api/brain/suggestions")
def brain_suggestions():
    return brain_mod.list_suggestions()


@app.post("/api/brain/suggestions/{sid}/{decision}")
def brain_decide(sid: str, decision: str):
    if decision not in ("approve", "reject"):
        raise HTTPException(400, "decision must be approve or reject")
    try:
        return brain_mod.resolve_suggestion(sid, decision == "approve")
    except ValueError as e:
        raise HTTPException(400, str(e))


# ---------- Brain Monitor ----------

from . import monitor  # noqa: E402

_graph_cache: dict = {"at": 0.0, "data": None}


@app.get("/api/monitor/graph")
def monitor_graph():
    import time
    if _graph_cache["data"] is None or time.time() - _graph_cache["at"] > 60:
        _graph_cache.update(at=time.time(), data=monitor.graph())
    return _graph_cache["data"]


@app.get("/api/monitor/activity")
def monitor_activity(limit: int = 300):
    return monitor.activity(manager, limit)


@app.get("/api/monitor/overview")
def monitor_overview():
    return monitor.overview(manager)


@app.get("/api/monitor/projects")
def monitor_projects():
    return monitor.projects(manager)


@app.post("/api/sessions/{session_id}/open")
def open_session(session_id: str):
    """Show a Claude Code session: its open Terminal tab, the Claude app, or (only if it's not open) a new tab."""
    s = sessions.find(session_id)
    if s is None:
        raise HTTPException(404, "No such Claude Code session.")
    return {"ok": True, "where": sessions.open_session(s), "working": s.status() == "working"}


@app.post("/api/sessions/{session_id}/handoff")
def handoff_session(session_id: str):
    """Hand off for me: write the handoff note, save it to the brain, start a fresh chat in its place."""
    from . import handoff
    try:
        return handoff.start(session_id)
    except KeyError:
        raise HTTPException(404, "No such Claude Code session.")
    except ValueError as e:
        raise HTTPException(409, str(e))




# ---------- Showcase: drafts for LinkedIn, your résumé and your website ----------

from . import showcase  # noqa: E402

manager.on_finish.append(showcase.save)


class ShowcaseRun(BaseModel):
    focus: str = Field("", max_length=2_000)
    project: str = ""


class ShowcaseStatus(BaseModel):
    status: str


def _showcase_running() -> str | None:
    for m in list_runs(30):
        live = manager.runs.get(m["run_id"])
        if m["project"] == showcase.SHOWCASE.name and live and not live.done:
            return m["run_id"]
    return None


@app.get("/api/showcase")
def showcase_list():
    return {"items": [i for i in showcase.items() if i["status"] != "dismissed"],
            "nudges": showcase.nudges(), "running": _showcase_running()}


@app.post("/api/showcase/run")
def showcase_run(req: ShowcaseRun):
    if _showcase_running():
        raise HTTPException(409, "Already drafting. It takes a minute or two.")
    project = ""
    if req.project:
        try:
            project = get_project(req.project).name
        except ValueError as e:
            raise HTTPException(400, str(e))
    try:
        live = manager.start(showcase.config(req.focus, project))
    except TooManyRuns as e:
        raise HTTPException(429, str(e))
    return {"run_id": live.run_id}


@app.post("/api/showcase/{item_id}/status")
def showcase_status(item_id: str, req: ShowcaseStatus):
    try:
        return showcase.set_status(item_id, req.status)
    except KeyError:
        raise HTTPException(404, "No such draft.")
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.post("/api/showcase/{item_id}/website")
def showcase_website(item_id: str):
    """Safe edit on the website: its own branch, you review it on Changes before it goes anywhere."""
    try:
        item = showcase.get(item_id)
    except KeyError:
        raise HTTPException(404, "No such draft.")
    r = launch(LaunchRequest(project=showcase.WEBSITE, prompt=showcase.website_task(item), model="sonnet", edit=True))
    item["change_id"] = r["change_id"]
    showcase._save(item)
    return r


# ---------- Command bar: say what you want, the harness decides what to do ----------

from . import command  # noqa: E402


class CommandText(BaseModel):
    text: str = Field("", max_length=50_000)
    files: list[str] = []


class CommandPlan(BaseModel):
    action: str
    project: str = ""
    text: str = ""
    title: str = ""
    private: bool = False
    page: str = ""
    files: list[str] = []


def _open_claude_code(project_name: str, first_message: str = "") -> None:
    """A new Terminal window running Claude Code in the project, optionally with a first message."""
    import shlex
    path = get_project(project_name).path
    cmd = f"cd {shlex.quote(str(path))} && claude" + (f" {shlex.quote(first_message)}" if first_message else "")
    script = cmd.replace("\\", "\\\\").replace('"', '\\"')
    subprocess.run(["osascript", "-e", f'tell application "Terminal" to do script "{script}"',
                    "-e", 'tell application "Terminal" to activate'], check=True, timeout=10)


def _status_text() -> str:
    lines = []
    p = plan.current() or {}
    for key, name in (("five_hour", "5-hour window"), ("week", "This week")):
        if w := p.get(key):
            at = datetime.fromisoformat(w["resets_at"]).astimezone()
            if at < datetime.now().astimezone():  # the window reset since the last measurement
                lines.append(f"- **{name}:** reset at {at:%-I:%M %p}, so close to 0% used")
            else:
                lines.append(f"- **{name}:** {round(w['used'] * 100)}% used (resets {at:%a %-I:%M %p})")
    if not lines:
        lines.append("- Plan usage: not measured yet (it updates after any Claude run)")
    running = [m for m in list_runs(50) if m.get("status") == "running" and manager.runs.get(m["run_id"])
               and not manager.runs[m["run_id"]].done]
    lines.append(f"- **Running:** {len(running)}" + (" (" + ", ".join(m["project"] for m in running) + ")" if running else ""))
    ready = [c for c in changes.list_changes() if c["status"] == "ready"]
    lines.append(f"- **Changes to review:** {len(ready)}")
    lines.append(f"- **Brain suggestions waiting:** {len(brain_mod.list_suggestions())}")
    return "\n".join(lines)


def _execute(p: command.Plan) -> dict:
    """Carry out a finished plan. Returns what the dashboard should do next (go to a page, show text...)."""
    a = p.action
    if a == "chat":
        r = start_thread(NewThreadRequest(project="Ask", message=p.text or "What's in this?", files=p.files,
                                          model="auto", private=p.private))
        return {"go": "ask", "thread_id": r["thread_id"], "message": "Started a new chat."}
    if a == "claude_code":
        _open_claude_code(p.project, p.text)
        return {"message": f"Opened Claude Code on {p.project} in Terminal."}
    if a == "resume":
        own = {m["session_id"] for m in list_runs(1000) if m.get("session_id")}
        latest = next((s for s in sessions.recent_sessions(hours=24 * 30, exclude=own)
                       if sessions.main_project(s) == p.project), None)
        if latest is None:
            _open_claude_code(p.project)
            return {"message": f"No recent session on {p.project}, so I opened a new one."}
        where = sessions.open_session(latest)
        return {"message": {"desktop": f"“{latest.label}” is in the Claude app: switched to it.",
                            "focused": f"“{latest.label}” was already open: brought its tab to the front.",
                            "opened": f"Reopened “{latest.label}” in Terminal."}[where]}
    if a == "edit":
        r = launch(LaunchRequest(project=p.project, prompt=p.text, model="sonnet", edit=True))
        return {"go": "agents", "agent": "code_change", "message": "Agent is working on its own branch. You'll review it before anything changes."} | r
    if a == "release_check":
        r = release_check(ReleaseRequest(project=p.project))
        return {"go": "agents", "agent": "release_check", "message": "Release check started. A few minutes."} | r
    if a == "learn":
        r = brain_learn()
        return {"go": "agents", "agent": "gardener", "message": "Brain gardener is reading the last 7 days."} | r
    if a == "note":
        files = _uploads_only(p.files)
        body = p.text + ("\n\nAttached: " + ", ".join(f"workspace/ask/{f}" for f in files) if files else "")
        path = brain_mod.create_note("notes", p.title, body)
        return {"message": f"Saved to the brain: {path}"}
    if a == "todo":
        item = todo.add(p.text, _uploads_only(p.files))
        return {"message": f"Added to your to-do list: {item['text']}"}
    if a == "queue":
        item = endweek.add(p.project, p.text, kind="report", title=p.text[:80])
        return {"go": "agents", "agent": "later", "message": f"Queued for the end of the week: {item['title']}"}
    if a == "showcase":
        r = showcase_run(ShowcaseRun(focus=p.text, project=p.project))
        return {"go": "agents", "agent": "showcase", "message": "Drafting LinkedIn, résumé and website text. About a minute."} | r
    if a == "bug_hunt":
        r = agents_run("bug_hunter", AgentRun(project=p.project))
        return {"go": "agents", "agent": "bug_hunter", "message": "Bug hunter is reading the code. A few minutes."} | r
    if a == "apply":
        r = agents_run("application", AgentRun(text=p.text, files=p.files))
        return {"go": "agents", "agent": "application", "message": "Application helper is on it. About a minute."} | r
    if a == "house_hunt":
        extra = p.text.strip()  # new details add to the wishlist instead of replacing it
        r = agents_run("house_hunter", AgentRun(text=agents.wishlist() + (f"\n- {extra}" if extra else "")))
        return {"go": "agents", "agent": "house_hunter", "message": "House hunter is searching listings. A few minutes."} | r
    if a == "status":
        return {"text": _status_text()}
    if a == "open":
        return {"go": p.page}
    raise HTTPException(400, f"Unknown action {a!r}")


class TodoAdd(BaseModel):
    text: str = Field(..., min_length=1, max_length=500)


class TodoDone(BaseModel):
    id: int
    done: bool = True


@app.get("/api/todo")
def todo_list():
    return {"items": todo.items()}


@app.post("/api/todo")
def todo_add(req: TodoAdd):
    return todo.add(req.text)


@app.post("/api/todo/done")
def todo_done(req: TodoDone):
    try:
        todo.set_done(req.id, req.done)
    except KeyError:
        raise HTTPException(404, "No such to-do.")
    return {"items": todo.items()}


# ---------- Thoughts from your phone, and "where was I?" (inbox.py, recap.py) ----------

from . import inbox, recap  # noqa: E402


class ThoughtMove(BaseModel):
    project: str = Field(min_length=1, max_length=120)


@app.get("/api/inbox")
def inbox_list():
    return inbox.listing()


@app.post("/api/inbox/check")
def inbox_check():
    return {"added": inbox.check(), **inbox.listing()}


@app.post("/api/inbox/seen")
def inbox_seen():
    inbox.mark_seen()
    return inbox.listing()


@app.post("/api/inbox/{tid}/move")
def inbox_move(tid: str, req: ThoughtMove):
    inbox.move(tid, req.project)
    return inbox.listing()


@app.delete("/api/inbox/{tid}")
def inbox_delete(tid: str):
    inbox.remove(tid)
    return inbox.listing()


@app.get("/api/recap")
def recap_get():
    return {"recap": recap.current(), "working": recap.working()}


@app.post("/api/recap/refresh")
def recap_refresh():
    import threading
    threading.Thread(target=recap.refresh, daemon=True).start()
    return {"recap": recap.current(), "working": True}


@app.post("/api/recap/dismiss")
def recap_dismiss():
    recap.dismiss()
    return {"recap": recap.current(), "working": recap.working()}


@app.post("/api/command")
def command_decide(req: CommandText):
    """Decide what to do. Runs it straight away unless it needs your OK (then the dashboard asks)."""
    if not req.text.strip() and not req.files:
        raise HTTPException(400, "Say or attach something first.")
    try:
        p = command.decide(req.text, _uploads_only(req.files))
    except ValueError as e:
        raise HTTPException(400, str(e))
    if p.needs_ok:
        return {"plan": p.to_dict(), "done": False}
    return {"plan": p.to_dict(), "done": True, "result": _execute(p)}


@app.post("/api/command/run")
def command_run(req: CommandPlan):
    """Run a plan you OK'd (or changed) in the dashboard."""
    try:
        p = command.Plan(**req.model_dump(), decided_by="you")
        p.files = _uploads_only(p.files)
        p = command.finish(p)
    except ValueError as e:
        raise HTTPException(400, str(e))
    return {"plan": p.to_dict(), "done": True, "result": _execute(p)}


# ---------- Agents tab: every agent as a card, one Run endpoint ----------

from . import agents  # noqa: E402

manager.on_finish.append(agents.save)


class AgentRun(BaseModel):
    project: str = ""
    text: str = Field("", max_length=50_000)
    files: list[str] = []


@app.get("/api/agents")
def agents_list():
    return agents.cards(manager)


@app.post("/api/agents/mine")
def agents_save(body: dict):
    """Make a new agent of your own, or change one (send its id)."""
    try:
        return agents.save_custom(body)
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.delete("/api/agents/mine/{agent_id}")
def agents_delete(agent_id: str):
    agents.delete_custom(agent_id)
    return {"ok": True}


@app.post("/api/agents/{agent_id}/extra")
def agents_extra(agent_id: str, body: dict):
    """Your extra instructions for a built-in agent, added to its prompt every run."""
    try:
        agents.set_extra(agent_id, str(body.get("text", "")))
    except ValueError as e:
        raise HTTPException(400, str(e))
    return {"ok": True}


@app.post("/api/agents/{agent_id}/run")
def agents_run(agent_id: str, req: AgentRun):
    """Run one agent from its card."""
    try:
        if agent_id == "gardener":
            return brain_learn()
        if agent_id == "showcase":
            return showcase_run(ShowcaseRun(focus=req.text, project=req.project))
        if agent_id == "release_check":
            return release_check(ReleaseRequest(project=req.project))
        if agent_id == "code_change":
            if not req.text.strip():
                raise HTTPException(400, "Say what to change.")
            return launch(LaunchRequest(project=req.project, prompt=req.text, model="sonnet", edit=True,
                                        max_turns=30, token_budget=400_000))
        if agent_id == "bug_hunter":
            cfg = agents.bug_hunt_config(req.project)
        elif agent_id == "application":
            files = _uploads_only(req.files)
            if not req.text.strip() and not files:
                raise HTTPException(400, "Paste the job posting, a link to it, or attach a screenshot.")
            cfg = agents.application_config(req.text, files)
        elif agent_id == "house_hunter":
            cfg = agents.house_config(req.text)
        else:
            mine = next((a for a in agents.custom_agents() if a["id"] == agent_id), None)
            if not mine:
                raise HTTPException(404, "No such agent.")
            prompt = agents.custom_prompt(mine, req.text)
            if mine["can"] == "edit":
                if not req.project:
                    raise HTTPException(400, "Pick a project.")
                return launch(LaunchRequest(project=req.project, prompt=prompt, model=mine["model"], edit=True,
                                            max_turns=30, token_budget=400_000))
            if mine["can"] == "read":
                if not req.project:
                    raise HTTPException(400, "Pick a project.")
                cfg = RunConfig(project=get_project(req.project), prompt=prompt, model=mine["model"], max_turns=25,
                                profile="read", token_budget=350_000, use_brain=True)
            else:
                cfg = RunConfig(project=get_project("ask"), prompt=prompt, model=mine["model"], max_turns=25,
                                profile="ask", token_budget=350_000, use_brain=True)
        cfg = agents.with_extra(agent_id, cfg)
    except ValueError as e:
        raise HTTPException(400, str(e))
    try:
        return {"run_id": manager.start(cfg).run_id}
    except TooManyRuns as e:
        raise HTTPException(429, str(e))


# ---------- Houses (from the House hunter) ----------

from fastapi.responses import Response  # noqa: E402

from . import houses  # noqa: E402


class HouseUpdate(BaseModel):
    status: str | None = None
    note: str | None = Field(None, max_length=1000)


@app.get("/api/houses")
def houses_list():
    return {"houses": houses.listing(), "statuses": houses.STATUSES}


@app.post("/api/houses/{hid}")
def houses_update(hid: str, req: HouseUpdate):
    try:
        return houses.update(hid, req.status, req.note)
    except KeyError:
        raise HTTPException(404, "No such house.")
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.get("/api/houses/{hid}/showing.ics")
def houses_ics(hid: str):
    try:
        body = houses.ics(hid)
    except (StopIteration, ValueError) as e:
        raise HTTPException(404, str(e) or "No such house.")
    return Response(body, media_type="text/calendar",
                    headers={"Content-Disposition": f'attachment; filename="showing-{hid}.ics"'})


# ---------- Phone pings (web push) ----------

from . import push  # noqa: E402


class PushSub(BaseModel):
    endpoint: str
    keys: dict


@app.get("/api/push")
def push_info():
    return {"key": push.public_key(), "phones": push.count()}


@app.post("/api/push/subscribe")
def push_subscribe(sub: PushSub):
    try:
        n = push.subscribe(sub.model_dump())
    except ValueError as e:
        raise HTTPException(400, str(e))
    push.send("Phone pings are on", "You'll get a ping here when Claude finishes or something needs you.")
    return {"phones": n}


@app.post("/api/push/unsubscribe")
def push_unsubscribe(sub: PushSub):
    push.unsubscribe(sub.endpoint)
    return {"phones": push.count()}


# ---------- Code tabs: Claude Code chats inside the dashboard ----------

from fastapi import WebSocket, WebSocketDisconnect  # noqa: E402
from fastapi import Request  # noqa: E402

from . import terminals  # noqa: E402

terminals.load()
LOCAL_HOSTS = {"localhost", "127.0.0.1", "[::1]"}


def _local_only(host: str | None) -> None:
    """The terminal is a keyboard into this Mac: only from the Mac itself, never via the Tailscale address."""
    if (host or "").rsplit(":", 1)[0] not in LOCAL_HOSTS:
        raise HTTPException(403, "Code tabs only work on the Mac itself.")


class TabOpen(BaseModel):
    project: str
    session_id: str = ""   # continue this chat instead of starting a new one
    title: str = ""


@app.get("/api/tabs")
def tabs_list(request: Request):
    _local_only(request.headers.get("host"))
    from . import naming
    out = []
    for t in terminals.listing():
        s = sessions.find(t["session_id"])
        if s and t["alive"] and not t["named"]:  # no name from you: pick a short, plain one
            naming.maybe_name(t["id"], t["session_id"], t["project"], s.prompts, s.prompt_count, s.title or "",
                              terminals.auto_name)
        term = terminals.by_session(t["session_id"]) if (s and t["alive"]) else None
        out.append(t | {"status": s.status() if (s and t["alive"]) else ("closed" if not t["alive"] else "new"),
                        "label": s.label if s else "", "context": s.context if s else 0,
                        "asking": bool(term and s.pending and terminals.asking(term)),
                        "failed": bool(s and t["alive"] and s.failed)})
    return out


@app.post("/api/tabs")
def tabs_open(req: TabOpen, request: Request):
    _local_only(request.headers.get("host"))
    try:
        project = get_project(req.project)
    except ValueError as e:
        raise HTTPException(400, str(e))
    if req.session_id:
        existing = terminals.by_session(req.session_id)
        if existing:
            return existing.info()
        s = sessions.find(req.session_id)
        if s is None:
            raise HTTPException(404, "Couldn't find that chat.")
        if sessions.terminal_process_for(s):
            raise HTTPException(409, "That chat is still open in Terminal. Quit it there first (or keep using it there).")
        t = terminals.open_tab(project.name, Path(s.cwd) if s.cwd and Path(s.cwd).is_dir() else project.path,
                               title=req.title, resume=req.session_id)
    else:
        t = terminals.open_tab(project.name, project.path, title=req.title)
    return t.info()


@app.get("/api/tabs/recent")
def tabs_recent(request: Request):
    """Recent Claude Code chats you could continue in a tab (not already open in one)."""
    _local_only(request.headers.get("host"))
    from .monitor import _harness_session_ids
    open_ids = {t["session_id"] for t in terminals.listing()}
    out = []
    for s in sessions.recent_sessions(hours=24 * 5, exclude=_harness_session_ids() | open_ids)[:12]:
        out.append({"session_id": s.session_id, "label": s.label, "project": sessions.main_project(s) or Path(s.cwd or "~").name,
                    "last": s.last_ts, "in_terminal": bool(sessions.terminal_process_for(s))})
    return out


@app.post("/api/tabs/upload")
async def tabs_upload(request: Request, name: str = "file"):
    """A file or screenshot dropped/pasted into a terminal: save it on the Mac and hand back the path."""
    _local_only(request.headers.get("host"))
    import re
    import time
    data = await request.body()
    if not data or len(data) > 50_000_000:
        raise HTTPException(400, "Empty or too large (50 MB max).")
    folder = Path.home() / ".harness-uploads"
    folder.mkdir(exist_ok=True)
    safe = re.sub(r"[^A-Za-z0-9._-]", "_", Path(name).name)[:80] or "file"
    path = folder / f"{int(time.time())}-{safe}"
    path.write_bytes(data)
    return {"path": str(path)}


@app.get("/api/tabs/{tid}/diff")
def tabs_diff(tid: str, request: Request):
    """What this chat's project has changed since the last commit (for the Changes panel)."""
    _local_only(request.headers.get("host"))
    t = terminals.tabs.get(tid)
    if t is None:
        raise HTTPException(404, "No such tab.")
    import subprocess

    def git(*args: str, cwd: str | None = None) -> str:
        r = subprocess.run(["git", *args], cwd=cwd or t.cwd, capture_output=True, text=True, timeout=15)
        return r.stdout if r.returncode == 0 else ""

    root = git("rev-parse", "--show-toplevel").strip()  # paths from `git status` are relative to this
    if not root:
        return {"repo": False, "branch": "", "files": []}
    branch = git("rev-parse", "--abbrev-ref", "HEAD").strip()
    files = []
    status = git("status", "--porcelain", "-uall", cwd=root).splitlines()
    for line in status[:60]:
        code, path = line[:2], line[3:].strip().strip('"')
        if " -> " in path:
            path = path.split(" -> ")[1]
        if code == "??":
            r = subprocess.run(["git", "diff", "--no-index", "--", "/dev/null", path], cwd=root,
                               capture_output=True, text=True, timeout=15)  # exits 1 when files differ
            patch = r.stdout
            label = "new"
        else:
            patch = git("diff", "HEAD", "--", path, cwd=root)
            label = "deleted" if "D" in code else "changed"
        files.append({"path": path, "status": label, "patch": patch[:60_000]})
    return {"repo": True, "branch": branch, "files": files}


@app.post("/api/tabs/{tid}/reopen")
def tabs_reopen(tid: str, request: Request):
    _local_only(request.headers.get("host"))
    if tid not in terminals.tabs:
        raise HTTPException(404, "No such tab.")
    return terminals.reopen(tid).info()


@app.post("/api/tabs/{tid}/rename")
def tabs_rename(tid: str, body: dict, request: Request):
    _local_only(request.headers.get("host"))
    if tid not in terminals.tabs:
        raise HTTPException(404, "No such tab.")
    terminals.rename(tid, str(body.get("title", "")))
    return {"ok": True}


class TypeText(BaseModel):
    text: str


@app.post("/api/tabs/{tid}/type")
def tabs_type(tid: str, req: TypeText, request: Request):
    """Put text into a chat's prompt (as a paste, not sent): "Send to another chat" in the Code tab."""
    _local_only(request.headers.get("host"))
    origin = (request.headers.get("origin") or "").split("://", 1)[-1].rsplit(":", 1)[0]
    if origin and origin not in LOCAL_HOSTS:
        raise HTTPException(403, "Only the dashboard on this Mac can type into a chat.")
    t = terminals.tabs.get(tid)
    if not t or not t.alive:
        raise HTTPException(404, "That chat isn't open.")
    t.write("\x1b[200~" + req.text.replace("\x1b", "") + "\x1b[201~")
    return {"ok": True}


class OpenFile(BaseModel):
    path: str
    line: int = 0


VSCODE = Path("/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code")


@app.post("/api/tabs/{tid}/open-file")
def tabs_open_file(tid: str, req: OpenFile, request: Request):
    """Cmd+click a file path in a Code tab: open it in VS Code at that line (paths are relative to the chat's folder)."""
    _local_only(request.headers.get("host"))
    t = terminals.tabs.get(tid)
    if not t:
        raise HTTPException(404, "No such tab.")
    p = Path(req.path).expanduser()
    p = (p if p.is_absolute() else Path(t.cwd) / p).resolve()
    if not p.is_file() or not p.is_relative_to(Path.home()):
        raise HTTPException(404, "Couldn't find that file.")
    if VSCODE.exists():
        subprocess.Popen([str(VSCODE), "-g", f"{p}:{max(req.line, 1)}"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    else:
        subprocess.Popen(["open", str(p)])
    return {"ok": True, "path": str(p)}


@app.delete("/api/tabs/{tid}")
def tabs_close(tid: str, request: Request):
    _local_only(request.headers.get("host"))
    terminals.close(tid)
    return {"ok": True}


@app.websocket("/api/tabs/{tid}/ws")
async def tabs_ws(ws: WebSocket, tid: str):
    # Also check which page is connecting: a website open in another browser tab must never get a keyboard into this Mac.
    origin = (ws.headers.get("origin") or "").split("://", 1)[-1].rsplit(":", 1)[0]
    if (ws.headers.get("host") or "").rsplit(":", 1)[0] not in LOCAL_HOSTS or origin not in LOCAL_HOSTS or tid not in terminals.tabs:
        await ws.close(code=4403)
        return
    await ws.accept()
    t = terminals.tabs[tid]
    loop, q = asyncio.get_running_loop(), asyncio.Queue()
    t.listeners.add((loop, q))
    await ws.send_bytes(t.replay())
    first = True

    async def pump():
        while True:
            await ws.send_bytes(await q.get())

    sender = asyncio.create_task(pump())
    try:
        while True:
            msg = json.loads(await ws.receive_text())
            if msg.get("type") == "input":
                terminals.tabs[tid].write(str(msg.get("data", "")))
            elif msg.get("type") == "resize":
                tab, size = terminals.tabs[tid], (int(msg.get("cols", 120)), int(msg.get("rows", 32)))
                same = tab.size == size
                tab.resize(*size)
                if first and same:  # same size: claude won't repaint by itself, and the replay may be stale
                    await asyncio.to_thread(tab.redraw)
                first = False
    except (WebSocketDisconnect, KeyError, RuntimeError):
        pass
    finally:
        sender.cancel()
        t.listeners.discard((loop, q))


manager.on_finish.append(notify.after_run)  # last: everything else is saved before the ping

# The built dashboard page. Mounted last so it never hides an /api route.
_dist = HARNESS_ROOT / "dashboard" / "dist"
if _dist.exists():
    app.mount("/", StaticFiles(directory=_dist, html=True), name="dashboard")
