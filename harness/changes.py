"""Safe editing: agents change code on their own branch, in their own copy of the project.

1. start()   makes a git worktree (a second, separate folder of the project) on a new branch
             harness/<task>-<id>, starting from the commit the project is on right now.
2. The agent runs inside that folder with edit tools. Your real folder is never touched.
3. finish()  saves the agent's work as a commit on its branch (or cleans up if it changed nothing).
4. You look at the diff in the Changes tab, optionally ask the reviewer agent, optionally
   revise()  send it back with notes (on exact lines, or general): the same agent, in the same copy,
             fixes them and adds another commit. Repeat until it's right. Then
   merge()   brings the branch into the branch you were on, or
   discard() deletes the copy and the branch.

Note: the copy starts from your last commit, so uncommitted work in your folder isn't in it.
"""
from __future__ import annotations

import json
import re
import subprocess
import uuid
from datetime import datetime, timezone
from pathlib import Path

from .config import HARNESS_ROOT
from .projects import Project, get_project

WORKTREES = HARNESS_ROOT / "worktrees"
CHANGES = HARNESS_ROOT / "changes"


class ChangeError(Exception):
    pass


def _git(cwd: Path, *args: str, check: bool = True) -> str:
    r = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, timeout=60)
    if check and r.returncode != 0:
        raise ChangeError(f"git {' '.join(args)} failed: {(r.stderr or r.stdout).strip()[:400]}")
    return r.stdout.strip()


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _path(cid: str) -> Path:
    if not re.fullmatch(r"[a-z0-9-]+", cid):
        raise ChangeError("Bad change id")
    return CHANGES / f"{cid}.json"


def load(cid: str) -> dict:
    p = _path(cid)
    if not p.exists():
        raise ChangeError("No such change")
    return json.loads(p.read_text())


def _save(change: dict) -> None:
    CHANGES.mkdir(exist_ok=True)
    _path(change["id"]).write_text(json.dumps(change, indent=2))


def list_changes() -> list[dict]:
    if not CHANGES.exists():
        return []
    return sorted((json.loads(p.read_text()) for p in CHANGES.glob("*.json")),
                  key=lambda c: c["created_at"], reverse=True)


def start(project_name: str, task: str) -> tuple[dict, Project]:
    """Make the separate copy + branch. Returns the change record and a Project pointing at the copy."""
    project = get_project(project_name)
    if not project.is_git:
        raise ChangeError(f"{project.name} doesn't use git yet, so changes can't be kept separate.")
    base_branch = _git(project.path, "rev-parse", "--abbrev-ref", "HEAD")
    base_commit = _git(project.path, "rev-parse", "HEAD")
    slug = re.sub(r"[^a-z0-9]+", "-", task.lower()).strip("-")[:30] or "task"
    cid = f"{datetime.now():%Y%m%d-%H%M%S}-{slug}-{uuid.uuid4().hex[:4]}"
    branch = f"harness/{slug}-{cid[-4:]}"
    folder = WORKTREES / project.name / cid
    folder.parent.mkdir(parents=True, exist_ok=True)
    _git(project.path, "worktree", "add", "-b", branch, str(folder), base_commit)
    change = {"id": cid, "project": project.name, "repo": str(project.path), "worktree": str(folder),
              "branch": branch, "base_branch": base_branch, "base_commit": base_commit, "task": task,
              "status": "working", "created_at": _now(), "run_id": None, "review": None}
    _save(change)
    return change, Project(project.name, folder, True)


def attach_run(cid: str, run_id: str) -> None:
    change = load(cid)
    change["run_id"] = run_id
    _save(change)


def finish(meta: dict) -> dict | None:
    """After the agent's run: commit its work on the branch (on_finish hook)."""
    cid = meta.get("change_id")
    if not cid:
        return None
    change = load(cid)
    wt = Path(change["worktree"])
    if not wt.exists():
        return None
    _git(wt, "add", "-A")
    if not _git(wt, "status", "--porcelain"):
        if change.get("rounds"):  # a revision that changed nothing: the earlier work is still there
            change["status"] = "ready"
            change["last_round"] = "no further changes"
        else:
            change["status"] = "no_changes"
            _cleanup(change)
    else:
        title = " ".join(change["task"].split())[:72]
        _git(wt, "-c", "user.name=Harness agent", "-c", "user.email=harness@localhost",
             "commit", "-q", "-m", f"harness: {title}", "-m", f"Agent run {meta['run_id']} ({meta.get('model')}).")
        change["status"] = "ready"
        change.pop("last_round", None)
        change["stats"] = _git(wt, "diff", "--shortstat", f"{change['base_commit']}..HEAD")
        change["files"] = _git(wt, "diff", "--name-status", f"{change['base_commit']}..HEAD").splitlines()
    change["run_status"] = meta.get("status")
    change["finished_at"] = _now()
    _save(change)
    return change


def revise(cid: str, notes: str) -> tuple[dict, Project]:
    """Send a ready change back to its agent with Mason's notes. Returns the change and a Project at its copy."""
    change = load(cid)
    if change["status"] != "ready":
        raise ChangeError(f"This change is {change['status']}; only changes waiting for review can be sent back.")
    if not Path(change["worktree"]).exists():
        raise ChangeError("The copy of the project for this change is gone.")
    change["rounds"] = change.get("rounds", 0) + 1
    change.setdefault("feedback", []).append({"at": _now(), "notes": notes})
    change["status"] = "working"
    change["review"] = None  # the old review was about the old version
    _save(change)
    return change, Project(change["project"], Path(change["worktree"]), True)


def diff(cid: str) -> str:
    change = load(cid)
    repo = Path(change["repo"])
    return _git(repo, "diff", f"{change['base_commit']}..{change['branch']}", check=False)


def merge(cid: str) -> dict:
    change = load(cid)
    if change["status"] != "ready":
        raise ChangeError(f"This change is {change['status']}, not ready to merge.")
    repo = Path(change["repo"])
    current = _git(repo, "rev-parse", "--abbrev-ref", "HEAD")
    if current != change["base_branch"]:
        raise ChangeError(f"{change['project']} is on branch {current} now, but this change was made from "
                          f"{change['base_branch']}. Switch back to {change['base_branch']} first.")
    r = subprocess.run(["git", "merge", "--no-ff", "--no-edit", "-m",
                        f"Merge harness change: {' '.join(change['task'].split())[:60]}", change["branch"]],
                       cwd=repo, capture_output=True, text=True, timeout=60)
    if r.returncode != 0:
        subprocess.run(["git", "merge", "--abort"], cwd=repo, capture_output=True, timeout=30)
        raise ChangeError("Couldn't merge cleanly (it touches the same lines as your own work). Nothing was changed. "
                          f"Details: {(r.stderr or r.stdout).strip()[:300]}")
    change["status"] = "merged"
    change["resolved_at"] = _now()
    _cleanup(change)
    _save(change)
    return change


def discard(cid: str) -> dict:
    change = load(cid)
    if change["status"] in ("merged", "discarded"):
        raise ChangeError(f"Already {change['status']}.")
    change["status"] = "discarded"
    change["resolved_at"] = _now()
    _cleanup(change)
    _save(change)
    return change


def _cleanup(change: dict) -> None:
    repo = Path(change["repo"])
    subprocess.run(["git", "worktree", "remove", "--force", change["worktree"]], cwd=repo, capture_output=True, timeout=60)
    subprocess.run(["git", "branch", "-D", change["branch"]], cwd=repo, capture_output=True, timeout=30)
    subprocess.run(["git", "worktree", "prune"], cwd=repo, capture_output=True, timeout=30)


def save_review(cid: str, review: dict) -> None:
    change = load(cid)
    change["review"] = review
    _save(change)
