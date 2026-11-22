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
from datetime import datetime

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .brain import project_note
from .config import HARNESS_ROOT
from .manager import MAX_CONCURRENT, RunManager, TooManyRuns, load_items, read_meta
from .projects import discover_projects, get_project
from .runner import PROFILES, RunConfig, list_runs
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


@app.get("/api/runs")
def runs(limit: int = 50):
    return [_run_summary(m) for m in list_runs(limit)]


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
    cfg = RunConfig(project, req.prompt, model=req.model, max_turns=req.max_turns,
                    token_budget=req.token_budget, use_brain=req.use_brain)
    try:
        live = manager.start(cfg)
    except TooManyRuns as e:
        raise HTTPException(429, str(e))
    return {"run_id": live.run_id}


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

class NewThreadRequest(BaseModel):
    project: str
    message: str = Field(min_length=1, max_length=50_000)
    model: str = "sonnet"
    max_turns: int = Field(15, ge=1, le=100)
    token_budget: int = Field(150_000, ge=5_000, le=2_000_000)


class MessageRequest(BaseModel):
    message: str = Field(min_length=1, max_length=50_000)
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
    }


def _get_thread(thread_id: str) -> Thread:
    thread = load_thread(thread_id)
    if thread is None:
        raise HTTPException(404, "No such chat.")
    return thread


def _send(thread: Thread, message: str, model: str | None, max_turns: int, token_budget: int) -> str:
    model = model or thread.model
    if model not in MODELS:
        raise HTTPException(400, f"Model must be one of {MODELS}")
    if _running_run(thread):
        raise HTTPException(409, "Claude is still replying in this chat. Wait or stop it first.")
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
    thread = new_thread(project, req.message, req.model)
    try:
        run_id = _send(thread, req.message, req.model, req.max_turns, req.token_budget)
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
    return {"run_id": _send(thread, req.message, req.model, req.max_turns, req.token_budget)}


@app.post("/api/threads/{thread_id}/stop")
def stop_thread(thread_id: str):
    run_id = _running_run(_get_thread(thread_id))
    if not run_id or not manager.stop(run_id):
        raise HTTPException(404, "Nothing is running in this chat.")
    return {"ok": True}


@app.patch("/api/threads/{thread_id}")
def update_thread(thread_id: str, req: ThreadPatch):
    thread = _get_thread(thread_id)
    if req.title is not None:
        thread.title = req.title
    if req.archived is not None:
        thread.archived = req.archived
    thread.save()
    return _thread_summary(thread)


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
    """Resume a Claude Code session in a new Terminal window."""
    from . import sessions
    s = sessions.find(session_id)
    if s is None:
        raise HTTPException(404, "No such Claude Code session.")
    sessions.open_in_terminal(s)
    return {"ok": True, "working": s.status() == "working"}


# The built dashboard (dashboard/dist) is served at "/" once it exists.
_dist = HARNESS_ROOT / "dashboard" / "dist"
if _dist.exists():
    app.mount("/", StaticFiles(directory=_dist, html=True), name="dashboard")
