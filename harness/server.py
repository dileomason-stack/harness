"""The web server: the dashboard talks to this.

Only reachable from this Mac (127.0.0.1), never from the network.

  GET  /api/projects              your projects
  GET  /api/runs                  recent runs
  POST /api/runs                  launch an agent
  GET  /api/runs/{id}/stream      live timeline of a run (Server-Sent Events)
  POST /api/runs/{id}/stop        stop a running agent
  GET  /api/stats                 today's runs and tokens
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
from .manager import MAX_CONCURRENT, RunManager, TooManyRuns, load_items
from .projects import discover_projects, get_project
from .runner import PROFILES, RunConfig, list_runs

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
                                     "api_equivalent_usd")} | {"status": status}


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


# The built dashboard (dashboard/dist) is served at "/" once it exists.
_dist = HARNESS_ROOT / "dashboard" / "dist"
if _dist.exists():
    app.mount("/", StaticFiles(directory=_dist, html=True), name="dashboard")
