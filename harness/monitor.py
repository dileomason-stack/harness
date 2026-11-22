"""Data for the Brain Monitor screen.

  graph()      the 3D brain: brain notes, project files and projects as nodes, plus links
  activity()   the access log: every READ / SEARCH / WRITE / LOAD by every chat and agent
  overview()   actors (chats + agents), alerts, token budget, brain vitals, system stats

Everything comes from data the harness already keeps (runs/, threads/, brain/).
"""
from __future__ import annotations

import re
import subprocess
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import psutil

from .config import BRAIN_DIR
from .manager import RunManager, load_items, read_meta
from .projects import discover_projects
from .runner import list_runs
from .threads import list_threads

DAILY_TOKEN_BUDGET = 2_000_000  # a soft target for the "budget today" panel; change to taste
FILES_PER_PROJECT = 500         # cap so huge repos don't swamp the sphere
CODE_EXTENSIONS = {".swift", ".py", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".md", ".json", ".html", ".css",
                   ".sh", ".yml", ".yaml", ".toml", ".gs", ".sql", ".txt", ".plist", ".mdx", ".scss"}
SKIP_DIRS = {"node_modules", ".git", ".venv", "dist", "build", ".next", "DerivedData", "runs", "brain", "threads"}
WIKI_LINK = re.compile(r"\[\[([^\]|#]+)")

ACTION_OF = {"Read": "READ", "Grep": "SEARCH", "Glob": "SEARCH", "Edit": "WRITE", "Write": "WRITE",
             "NotebookEdit": "WRITE", "Bash": "RUN", "WebFetch": "WEB", "WebSearch": "WEB"}


# ---------- 3D brain graph ----------

def _project_files(path: Path) -> list[str]:
    files: list[str] = []
    if (path / ".git").exists():
        out = subprocess.run(["git", "ls-files"], cwd=path, capture_output=True, text=True, timeout=10).stdout
        files = out.splitlines()
    else:
        for p in path.rglob("*"):
            if any(part in SKIP_DIRS or part.startswith(".") for part in p.relative_to(path).parts):
                continue
            if p.is_file():
                files.append(str(p.relative_to(path)))
            if len(files) > FILES_PER_PROJECT * 4:
                break
    files = [f for f in files if Path(f).suffix.lower() in CODE_EXTENSIONS
             and not any(part in SKIP_DIRS for part in Path(f).parts)]
    return sorted(files)[:FILES_PER_PROJECT]


def _notes() -> dict[str, Path]:
    return {str(p.relative_to(BRAIN_DIR)): p for p in sorted(BRAIN_DIR.rglob("*.md")) if p.name != "README.md"}


def graph() -> dict:
    nodes, links = [], []
    projects = discover_projects()
    project_names = {p.name.lower(): p.name for p in projects}

    for project in projects:
        nodes.append({"id": f"project:{project.name}", "kind": "project", "label": project.name, "project": project.name})
        for rel in _project_files(project.path):
            fid = f"file:{project.name}/{rel}"
            try:  # file length: the sphere draws one point per ~40 lines, so big files are big clumps
                with open(project.path / rel, "rb") as fh:
                    lines = fh.read(2_000_000).count(b"\n")
            except OSError:
                lines = 0
            nodes.append({"id": fid, "kind": "file", "label": Path(rel).name, "project": project.name,
                          "path": rel, "lines": lines})
            links.append({"source": fid, "target": f"project:{project.name}"})

    notes = _notes()
    stem_to_id = {Path(rel).stem.lower(): f"note:{rel}" for rel in notes}
    for rel, path in notes.items():
        nid = f"note:{rel}"
        stem = Path(rel).stem
        project = project_names.get(stem.lower()) if rel.startswith("projects/") else None
        nodes.append({"id": nid, "kind": "note", "label": stem, "project": project, "path": rel})
        if project:
            links.append({"source": nid, "target": f"project:{project}"})
        for target in WIKI_LINK.findall(path.read_text()):
            tid = stem_to_id.get(target.strip().lower())
            if tid and tid != nid:
                links.append({"source": nid, "target": tid, "kind": "wiki"})
    return {"nodes": nodes, "links": links}


# ---------- Access log ----------

_finished_cache: dict[str, list[dict]] = {}  # finished runs never change, so parse them once


def _run_items(manager: RunManager, run_id: str) -> list[dict]:
    live = manager.runs.get(run_id)
    if live and not live.done:
        return list(live.items)
    if run_id not in _finished_cache:
        _finished_cache[run_id] = load_items(run_id) or []
    return _finished_cache[run_id]


def _actor(meta: dict, titles: dict[str, str]) -> tuple[str, str, str]:
    """(actor id, label, kind): a chat is one actor across all its messages; an agent run is its own."""
    if tid := meta.get("thread_id"):
        return tid, titles.get(tid, "chat"), "chat"
    prompt = " ".join(meta.get("prompt", "").split())
    return meta["run_id"], (prompt[:40] or f"agent · {meta['project']}"), "agent"


def _target(path: str | None, meta: dict) -> tuple[str, str]:
    """(display text, graph node id) for a touched path."""
    project, root = meta["project"], meta.get("project_path", "")
    if path and not path.startswith("/"):  # relative paths are relative to the project
        path = f"{root}/{path.lstrip('./')}" if path not in (".", "./") else root
    if path and root and (path == root or path.startswith(root + "/")):
        rel = path[len(root) + 1:]
        return (rel or project), (f"file:{project}/{rel}" if rel else f"project:{project}")
    return (path or project), f"project:{project}"


def _recent_metas(hours: int = 24, limit: int = 80) -> list[dict]:
    cutoff = datetime.now(timezone.utc) - timedelta(hours=hours)
    return [m for m in list_runs(limit) if datetime.fromisoformat(m["started_at"]) >= cutoff]


def activity(manager: RunManager, limit: int = 300) -> list[dict]:
    titles = {t.thread_id: t.title for t in list_threads()}
    entries = []
    for meta in _recent_metas():
        actor_id, label, actor_kind = _actor(meta, titles)
        base = {"run_id": meta["run_id"], "actor": actor_id, "actor_label": label, "actor_kind": actor_kind,
                "project": meta["project"]}
        for note in meta.get("brain_notes") or []:
            entries.append(base | {"id": f"{meta['run_id']}:load:{note}", "ts": meta["started_at"], "action": "LOAD",
                                   "target": f"brain/{note}", "node": f"note:{note}", "tool": "brain"})
        for i, item in enumerate(_run_items(manager, meta["run_id"])):
            if item.get("kind") != "tool":
                continue
            text, node = _target(item.get("path"), meta)
            action = ACTION_OF.get(item["name"], "TOOL")
            if action == "SEARCH":
                text = f"{item['detail']}  in {text}" if item.get("path") else item["detail"]
            entries.append(base | {"id": f"{meta['run_id']}:{i}", "ts": item.get("ts") or meta["started_at"],
                                   "action": action, "tool": item["name"], "target": text, "node": node})
    entries.sort(key=lambda e: e["ts"])
    return entries[-limit:]


# ---------- Overview panels ----------

_cpu_history: list[float] = []


def _system() -> dict:
    cpu = psutil.cpu_percent(interval=None)
    _cpu_history.append(cpu)
    del _cpu_history[:-60]
    mem = psutil.virtual_memory()
    return {"cpu": cpu, "cpu_history": list(_cpu_history), "ram_used_gb": round(mem.used / 1e9, 1),
            "ram_total_gb": round(mem.total / 1e9, 1), "ram_percent": mem.percent}


def overview(manager: RunManager) -> dict:
    now = datetime.now(timezone.utc)
    today = now.astimezone().date()
    threads = {t.thread_id: t for t in list_threads()}
    metas = _recent_metas(hours=24)
    log = activity(manager)

    actors: dict[str, dict] = {}
    for meta in reversed(metas):  # oldest first, so later runs overwrite "last" fields
        actor_id, label, kind = _actor(meta, {k: t.title for k, t in threads.items()})
        a = actors.setdefault(actor_id, {"id": actor_id, "label": label, "kind": kind, "project": meta["project"],
                                         "reads": 0, "searches": 0, "writes": 0, "tokens": 0, "runs": 0})
        a["runs"] += 1
        a["tokens"] += meta.get("tokens_used") or 0
        a["model"] = meta.get("model")
        a["last_prompt"] = meta.get("prompt", "")[:140]
        a["last_at"] = meta.get("ended_at") or meta["started_at"]
        live = manager.runs.get(meta["run_id"])
        running = bool(live and not live.done)
        if kind == "chat":
            thread = threads.get(actor_id)
            a["status"] = "working" if running else ("done" if thread and thread.archived else "waiting")
        else:
            a["status"] = "running" if running else (meta.get("status") or "done")
    for e in log:
        a = actors.get(e["actor"])
        if a:
            key = {"READ": "reads", "SEARCH": "searches", "WRITE": "writes"}.get(e["action"])
            if key:
                a[key] += 1
            a["last_action"] = f"{e['action']} {e['target']}"
    actor_list = sorted(actors.values(), key=lambda a: (a["status"] not in ("working", "running"), a["last_at"]),
                        reverse=False)
    actor_list = sorted(actor_list, key=lambda a: a["last_at"], reverse=True)
    actor_list.sort(key=lambda a: a["status"] not in ("working", "running"))

    alerts = []
    for meta in metas:
        status = meta.get("status")
        live = manager.runs.get(meta["run_id"])
        if status == "running" and not (live and not live.done):
            status = "interrupted"
        title = {"over_budget": "OVER BUDGET", "error": "RUN ERROR", "interrupted": "INTERRUPTED"}.get(status)
        if title:
            detail = (f"stopped at {meta.get('tokens_used', 0):,} tokens (budget {meta.get('token_budget', 0):,})"
                      if status == "over_budget" else meta.get("prompt", "")[:90])
            alerts.append({"level": "warn" if status != "error" else "error", "title": title,
                           "subject": meta["project"], "detail": detail, "ts": meta.get("ended_at") or meta["started_at"]})
    for a in actor_list:
        if a["kind"] == "chat" and a["status"] == "waiting":
            alerts.append({"level": "info", "title": "WAITING FOR YOU", "subject": a["label"],
                           "detail": f"{a['project']} · replied {a['last_at'][11:16]} UTC", "ts": a["last_at"]})
    if manager.active_count() >= 2:
        alerts.append({"level": "warn", "title": "AT LIMIT", "subject": "2 / 2 running",
                       "detail": "new launches wait until one finishes", "ts": now.isoformat(timespec="seconds")})
    alerts.sort(key=lambda x: x["ts"], reverse=True)

    budget: dict[str, int] = {}
    for meta in list_runs(500):
        if datetime.fromisoformat(meta["started_at"]).astimezone().date() == today:
            budget[meta["project"]] = budget.get(meta["project"], 0) + (meta.get("tokens_used") or 0)

    notes = _notes()
    link_count, linked = 0, set()
    stems = {Path(r).stem.lower(): r for r in notes}
    for rel, path in notes.items():
        for target in WIKI_LINK.findall(path.read_text()):
            if (t := stems.get(target.strip().lower())):
                link_count += 1
                linked.update({rel, t})

    lanes_since = now - timedelta(minutes=30)
    lanes = [{"actor": e["actor"], "ts": e["ts"], "action": e["action"]} for e in log
             if datetime.fromisoformat(e["ts"]) >= lanes_since]

    return {
        "system": _system(),
        "actors": actor_list[:12],
        "alerts": alerts[:12],
        "budget": {"today": sum(budget.values()), "daily": DAILY_TOKEN_BUDGET,
                   "by_project": sorted(budget.items(), key=lambda kv: kv[1], reverse=True)},
        "vitals": {"notes": len(notes), "links": link_count, "unlinked": len(notes) - len(linked),
                   "projects": len(discover_projects()), "chats": len(threads),
                   "events_24h": len(log)},
        "lanes": lanes,
        "active": manager.active_count(),
        "server_time": time.time(),
    }
