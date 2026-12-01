"""Data for the Brain Monitor screen.

  graph()      the 3D brain: brain notes, project files and projects as nodes, plus links
  activity()   the access log: every READ / SEARCH / WRITE / LOAD by every chat and agent
  overview()   actors (Claude Code sessions + harness chats + agents), "needs you", tokens, activity lanes
  projects()   per project: git branch, uncommitted changes, last commit, last activity, open sessions

Data comes from what the harness keeps (runs/, threads/, brain/) plus your Claude Code session logs.
"""
from __future__ import annotations

import re
import subprocess
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

from . import handoff, plan, sessions, usage
from .config import BRAIN_DIR, PROJECTS_DIR
from .manager import RunManager, load_items, read_meta
from .projects import discover_projects
from .runner import list_runs
from .threads import list_threads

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


AGENT_ROLE = [("Bug hunt for ", "bug hunt"), ("Application help: ", "job help"), ("House hunt: ", "house hunt"),
              ("Release check for ", "release check"), ("Review this code change", "review"), ("Fix these bugs", "fix")]
_names_cache: tuple[float, dict[str, str]] = (0.0, {})


def short_names() -> dict[str, str]:
    """Actor id -> a short name by project: "harness", "harness 2", "ask", "HoldThisThought bug hunt".
    Open Code tabs come first, in tab order, so the map and log use the same names as the sidebar."""
    global _names_cache
    if time.time() - _names_cache[0] < 3:
        return _names_cache[1]
    from . import terminals  # here to avoid a circular import
    names: dict[str, str] = {}
    counts: dict[str, int] = {}

    def nxt(base: str) -> str:
        counts[base] = counts.get(base, 0) + 1
        return base if counts[base] == 1 else f"{base} {counts[base]}"
    for t in terminals.listing():
        if t["alive"] and t["session_id"] not in names:
            names[t["session_id"]] = nxt(t["project"])
    for s in sessions.recent_sessions(hours=24, exclude=_harness_session_ids()):
        if s.session_id not in names:
            names[s.session_id] = nxt(sessions.main_project(s) or "home")
    for meta in _recent_metas():
        if meta.get("thread_id"):
            if meta["thread_id"] not in names:
                names[meta["thread_id"]] = nxt("ask")
            continue
        prompt = meta.get("prompt", "")
        role = next((r for mark, r in AGENT_ROLE if prompt.startswith(mark)), "agent")
        project = meta.get("project", "")
        names[meta["run_id"]] = nxt(role if project.lower() in ("ask", "") else project if role == "agent" else f"{project} {role}")
    _names_cache = (time.time(), names)
    return names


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


def brain_action(tool: str) -> str:
    return "SEARCH" if "search" in tool else "READ" if "read" in tool else "WRITE"


def _ts(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def _harness_session_ids() -> set[str]:
    """Claude Code sessions the harness itself started (already shown as chats/agents)."""
    return {m["session_id"] for m in list_runs(1000) if m.get("session_id")}


def _session_target(path: str | None, cwd: str, fallback: str | None) -> tuple[str, str, str | None]:
    """(display text, graph node id, project) for a path touched in a Claude Code session."""
    if path and not path.startswith("/"):
        path = f"{cwd}/{path}"
    project = sessions.project_of(path) if path else None
    if project:
        root = str(PROJECTS_DIR / project)
        rel = path[len(root) + 1:] if path.startswith(root + "/") else ""
        return (rel or project), (f"file:{project}/{rel}" if rel else f"project:{project}"), project
    return (path or fallback or "~"), (f"project:{fallback}" if fallback else "core"), fallback


def activity(manager: RunManager, limit: int = 400) -> list[dict]:
    entries = []

    # Harness chats and agents
    titles = {t.thread_id: t.title for t in list_threads()}
    names = short_names()
    for meta in _recent_metas():
        actor_id, label, actor_kind = _actor(meta, titles)
        base = {"run_id": meta["run_id"], "actor": actor_id, "actor_label": names.get(actor_id, label),
                "actor_topic": label, "actor_kind": actor_kind,
                "project": meta["project"]}
        for note in meta.get("brain_notes") or []:
            entries.append(base | {"id": f"{meta['run_id']}:load:{note}", "ts": meta["started_at"], "action": "LOAD",
                                   "target": f"brain/{note}", "node": f"note:{note}", "tool": "brain"})
        for i, item in enumerate(_run_items(manager, meta["run_id"])):
            if item.get("kind") != "tool":
                continue
            text, node = _target(item.get("path"), meta)
            action = ACTION_OF.get(item["name"], "TOOL")
            if item["name"].startswith("mcp__harness__brain"):  # the brain tools: show what was searched or read
                action = brain_action(item["name"])
                text, node = f"brain: {item['detail']}", "core"
            if action == "SEARCH":
                text = f"{item['detail']}  in {text}" if item.get("path") else item["detail"]
            entries.append(base | {"id": f"{meta['run_id']}:{i}", "ts": item.get("ts") or meta["started_at"],
                                   "action": action, "tool": item["name"], "target": text, "node": node})

    # Your Claude Code sessions (terminal, desktop app, IDE)
    cutoff = datetime.now(timezone.utc) - timedelta(hours=24)
    for s in sessions.recent_sessions(hours=24, exclude=_harness_session_ids()):
        fallback = sessions.main_project(s)
        base = {"run_id": s.session_id, "actor": s.session_id, "actor_label": names.get(s.session_id, s.label),
                "actor_topic": s.label, "actor_kind": "session"}
        for e in s.entries:
            when = _ts(e["ts"])
            if when < cutoff:
                continue
            text, node, project = _session_target(e.get("path"), e.get("cwd", ""), fallback)
            action = ACTION_OF.get(e["tool"], "TOOL")
            if e["tool"].startswith("mcp__harness__brain"):
                action = brain_action(e["tool"])
            if not e.get("path") or action == "RUN":
                text = e["detail"][:140]
            elif action == "SEARCH":
                text = f"{e['detail'][:80]}  in {text}"
            entries.append(base | {"id": f"s:{s.session_id}:{e['n']}", "ts": when.isoformat(timespec="milliseconds"),
                                   "action": action, "tool": e["tool"], "target": text, "node": node,
                                   "project": project or "other"})

    entries.sort(key=lambda e: _ts(e["ts"]))
    return entries[-limit:]


# ---------- Overview ----------

def overview(manager: RunManager) -> dict:
    now = datetime.now(timezone.utc)
    today = now.astimezone().date().isoformat()
    threads = {t.thread_id: t for t in list_threads()}
    titles = {k: t.title for k, t in threads.items()}
    metas = _recent_metas(hours=24)
    log = activity(manager)
    recent = sessions.recent_sessions(hours=24, exclude=_harness_session_ids())

    actors: dict[str, dict] = {}
    for s in recent:
        actors[s.session_id] = {
            "id": s.session_id, "label": s.label, "kind": "session", "project": sessions.main_project(s) or "~",
            "status": s.status(), "model": s.model, "branch": s.branch, "can_open": True,
            "reads": 0, "searches": 0, "writes": 0,
            "tokens": s.tokens_by_day.get(today, 0), "new_tokens": s.new_tokens_by_day.get(today, 0),
            "last_prompt": s.last_prompt[:140], "context": s.context,
            "last_at": datetime.fromtimestamp(s.mtime, timezone.utc).isoformat(timespec="seconds"),
        }
    for meta in reversed(metas):  # oldest first, so later runs overwrite "last" fields
        actor_id, label, kind = _actor(meta, titles)
        a = actors.setdefault(actor_id, {"id": actor_id, "label": label, "kind": kind, "project": meta["project"],
                                         "reads": 0, "searches": 0, "writes": 0, "tokens": 0, "new_tokens": 0,
                                         "can_open": False})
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
            status = meta.get("status") or "done"
            a["status"] = "running" if running else ("interrupted" if status == "running" else status)
    for e in log:
        if (a := actors.get(e["actor"])):
            key = {"READ": "reads", "SEARCH": "searches", "WRITE": "writes"}.get(e["action"])
            if key:
                a[key] += 1
            a["last_action"] = f"{e['action']} {e['target']}"
    names = short_names()
    for a in actors.values():
        a["topic"] = a["label"]
        a["label"] = names.get(a["id"], a["label"])
    order = {"working": 0, "running": 0, "waiting": 1}
    actor_list = sorted(actors.values(), key=lambda a: a["last_at"], reverse=True)
    actor_list.sort(key=lambda a: order.get(a["status"], 2))

    # Needs you: things waiting on a decision or a reply from you.
    needs = []
    for s in recent:
        if s.status() == "waiting" and s.last_turn_end and now - _ts(s.last_turn_end) < timedelta(hours=1):
            needs.append({"level": "info", "title": "CLAUDE FINISHED", "subject": names.get(s.session_id, s.label),
                          "detail": f"you asked: {s.last_prompt[:80]}",
                          "ts": _ts(s.last_turn_end).isoformat(timespec="seconds"), "open": s.session_id})
    for s in recent:
        job = handoff.jobs.get(s.session_id, {})
        ts = datetime.fromtimestamp(s.mtime, timezone.utc).isoformat(timespec="seconds")
        if job.get("state") == "writing":
            needs.append({"level": "info", "title": "HANDING OFF…", "subject": names.get(s.session_id, s.label), "ts": ts,
                          "detail": "Sonnet is writing the handoff note; a fresh chat opens when it's saved"})
        elif job.get("state") == "error" and time.time() - job["finished"] < 3600:
            needs.append({"level": "error", "title": "HAND-OFF FAILED", "subject": names.get(s.session_id, s.label), "ts": ts,
                          "detail": job["error"] + " · nothing was closed", "open": s.session_id,
                          "handoff": s.session_id})
        elif job.get("state") == "done":
            continue  # moved to a fresh chat
        elif (s.context >= sessions.CONTEXT_FRESH and s.status() != "working"
                and now - datetime.fromtimestamp(s.mtime, timezone.utc) < timedelta(hours=6)):
            needs.append({"level": "warn", "title": "TIME FOR A FRESH CHAT", "subject": names.get(s.session_id, s.label), "ts": ts,
                          "detail": f"re-reads {s.context // 1000}k tokens per message · Hand off moves you to a fresh chat",
                          "open": s.session_id, "handoff": s.session_id})
    for a in actor_list:
        if a["kind"] == "chat" and a["status"] == "waiting" and now - _ts(a["last_at"]) < timedelta(hours=6):
            needs.append({"level": "info", "title": "CHAT REPLIED", "subject": a["label"],
                          "detail": f"{a['project']} · harness chat", "ts": a["last_at"]})
    for meta in metas:
        status = meta.get("status")
        live = manager.runs.get(meta["run_id"])
        if status == "running" and not (live and not live.done):
            status = "interrupted"
        title = {"over_budget": "OVER BUDGET", "error": "RUN ERROR", "interrupted": "INTERRUPTED"}.get(status)
        # Old news once the same agent has since finished a run fine, or after 12 hours.
        later_ok = any(m["project"] == meta["project"] and m["started_at"] > meta["started_at"]
                       and m.get("status") == "done" for m in metas)
        if title and (later_ok or now - _ts(meta.get("ended_at") or meta["started_at"]) > timedelta(hours=12)):
            title = None
        if title:
            detail = (f"stopped at {meta.get('tokens_used', 0):,} tokens (budget {meta.get('token_budget', 0):,})"
                      if status == "over_budget" else meta.get("prompt", "")[:90])
            needs.append({"level": "warn" if status != "error" else "error", "title": title,
                          "subject": meta["project"], "detail": detail,
                          "ts": meta.get("ended_at") or meta["started_at"]})
    from . import endweek  # here to avoid a circular import
    if (o := endweek.offer()):
        needs.append({"level": "info", "title": "USE IT OR LOSE IT",
                      "subject": f"{o['unused']:.0%} of this week's Claude usage is unused",
                      "detail": f"resets in {o['hours_left']:.0f}h · {o['queued']} job(s) queued · open Queue to run them",
                      "ts": now.isoformat(timespec="seconds"), "queue": True})
    from . import changes  # here to avoid a circular import
    for c in changes.list_changes():
        if c["status"] == "ready":
            verdict = (c.get("review") or {}).get("verdict")
            needs.append({"level": "warn" if verdict == "has_concerns" else "info", "title": "CHANGES TO REVIEW",
                          "subject": f"{c['project']}: {' '.join(c['task'].split())[:60]}",
                          "detail": f"{c.get('stats') or ''}" + (f" · reviewer: {verdict.replace('_', ' ')}" if verdict else ""),
                          "ts": c.get("finished_at") or c["created_at"], "change": c["id"]})
    from . import showcase  # here to avoid a circular import
    for n in showcase.nudges()[:2]:
        needs.append({"level": "info", "title": "NOT POSTED YET", "subject": n["project"],
                      "detail": f"{n['commits']} commits lately and nothing on LinkedIn · Showcase can draft it",
                      "ts": (now - timedelta(days=1)).isoformat(timespec="seconds"), "showcase": n["project"]})
    from . import houses  # here to avoid a circular import
    needs.extend(houses.needs())
    if manager.active_count() >= 2:
        needs.append({"level": "warn", "title": "AT LIMIT", "subject": "2 / 2 harness agents running",
                      "detail": "new launches wait until one finishes", "ts": now.isoformat(timespec="seconds")})
    needs.sort(key=lambda x: _ts(x["ts"]), reverse=True)

    # Tokens today, by project: harness runs + Claude Code sessions.
    by_project: dict[str, int] = {}
    total = new = 0
    for meta in list_runs(500):
        if _ts(meta["started_at"]).astimezone().date().isoformat() == today:
            t = meta.get("tokens_used") or 0
            by_project[meta["project"]] = by_project.get(meta["project"], 0) + t
            total += t
            new += t - ((meta.get("usage") or {}).get("cache_read_input_tokens") or 0)
    for s in sessions.recent_sessions(hours=30, exclude=_harness_session_ids()):
        t = s.tokens_by_day.get(today, 0)
        if t:
            name = sessions.main_project(s) or "other"
            by_project[name] = by_project.get(name, 0) + t
            total += t
            new += s.new_tokens_by_day.get(today, 0)

    lanes_since = now - timedelta(minutes=30)
    lanes = [{"actor": e["actor"], "ts": e["ts"], "action": e["action"]} for e in log if _ts(e["ts"]) >= lanes_since]

    return {
        "actors": actor_list[:14],
        "needs_you": needs[:10],
        "plan": plan.current(),
        "budget": {"today": total, "today_new": new, **usage.summary(),
                   "by_project": sorted(by_project.items(), key=lambda kv: kv[1], reverse=True)},
        "lanes": lanes,
        "active": manager.active_count(),
        "notes": len(_notes()),
    }


# ---------- Projects ----------

_git_cache: dict[str, tuple[float, dict]] = {}


def _git(path: Path, *args: str) -> str:
    return subprocess.run(["git", *args], cwd=path, capture_output=True, text=True, timeout=5).stdout.strip()


def _git_info(path: Path) -> dict:
    cached = _git_cache.get(str(path))
    if cached and time.time() - cached[0] < 15:
        return cached[1]
    info: dict = {}
    if (path / ".git").exists():
        info["branch"] = _git(path, "rev-parse", "--abbrev-ref", "HEAD")
        info["changes"] = len([l for l in _git(path, "status", "--porcelain").splitlines() if l.strip()])
        last = _git(path, "log", "-1", "--format=%ct|%s")
        if "|" in last:
            ts, subject = last.split("|", 1)
            info["last_commit_at"] = datetime.fromtimestamp(int(ts), timezone.utc).isoformat(timespec="seconds")
            info["last_commit"] = subject[:80]
    _git_cache[str(path)] = (time.time(), info)
    return info


def projects(manager: RunManager) -> list[dict]:
    log = activity(manager)
    last_activity: dict[str, str] = {}
    for e in log:
        last_activity[e["project"]] = e["ts"]
    open_sessions: dict[str, int] = {}
    for s in sessions.recent_sessions(hours=24, exclude=_harness_session_ids()):
        if s.status() in ("working", "waiting") and (name := sessions.main_project(s)):
            open_sessions[name] = open_sessions.get(name, 0) + 1
    out = []
    for p in discover_projects():
        out.append({"name": p.name, "is_git": p.is_git, **_git_info(p.path),
                    "last_activity": last_activity.get(p.name), "open_sessions": open_sessions.get(p.name, 0)})
    out.sort(key=lambda r: max(r.get("last_activity") or "", r.get("last_commit_at") or ""), reverse=True)
    return out
