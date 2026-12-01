"""Bug hunter authority: fix the clear bugs on a branch, test and review them, merge the safe ones.

Flow (all on a separate copy of the project, see changes.py):
  1. The Bug hunter ends its report with a JSON block: each finding is "clear" (one obvious fix) or "ask".
  2. All "clear" findings go to one editing agent on one branch. "ask" findings are pinged to Mason as questions.
  3. When it finishes, the harness runs the project's test command in that copy, then starts the reviewer.
  4. Merge into the branch Mason was on, but ONLY if: tests ran and passed, the reviewer says looks_good with
     no high/medium issues, and the change is small. Otherwise it waits in the Changes tab and Mason is pinged.
Never pushes, never builds or uploads to TestFlight, and every merge is its own commit (undo with git revert).
Level (workspace/settings.json -> "autofix"): "off" | "fix" (branch + ping, Mason merges) | "merge" (default).
"""
from __future__ import annotations

import json
import re
import subprocess
import threading
import time
from pathlib import Path

from . import changes, notify, schedule
from .config import BRAIN_DIR
from .manager import TooManyRuns
from .projects import Project
from .runner import RunConfig

# How to run a project's tests, inside the copy. No entry = the agent may fix on a branch, but never auto-merges.
TEST_COMMANDS = {"HoldThisThought": "./Tests/run-parser-tests.sh"}
MAX_FILES, MAX_LINES, MAX_FIXES = 5, 150, 4
TEST_TIMEOUT = 600

_manager = None
_review_schema: dict = {}


def setup(manager, review_schema: dict) -> None:
    global _manager, _review_schema
    _manager, _review_schema = manager, review_schema
    manager.on_finish.append(after_run)


def level() -> str:
    try:
        value = json.loads(schedule.SETTINGS.read_text()).get("autofix", {}).get("level", "merge")
    except (OSError, json.JSONDecodeError):
        value = "merge"
    return value if value in ("off", "fix", "merge") else "merge"


def take_fixes(report: str) -> tuple[str, list[dict]]:
    """Split the trailing ```json {"fixes": [...]}``` block off a bug report."""
    blocks = list(re.finditer(r"```json\s*(\{.*?\})\s*```", report, re.S))
    if not blocks:
        return report, []
    try:
        fixes = json.loads(blocks[-1].group(1)).get("fixes", [])
    except (json.JSONDecodeError, AttributeError):
        return report, []
    return (report[:blocks[-1].start()] + report[blocks[-1].end():]).strip(), [f for f in fixes if isinstance(f, dict)]


STATUS = "**Status:** "


def report_section(fixes: list[dict]) -> str:
    """The "## Auto-fix" part of a saved bug report. Its Status line is updated as the fix moves along."""
    clear = [f for f in fixes if f.get("kind") == "clear"][:MAX_FIXES]
    ask = [f for f in fixes if f.get("kind") == "ask"]
    lines = ["## Auto-fix"]
    lines += [f"- Fixing: {f.get('title', '')} (`{f.get('where', '')}`)" for f in clear]
    lines += [f"- Your call: {f.get('title', '')}. {f.get('fix', '')}" for f in ask]
    if level() == "off":
        status = "auto-fix is off."
    elif not clear:
        status = "nothing clear enough to fix automatically."
    else:
        status = "fixing on a separate branch… (this line updates when it's done)"
    return "\n".join(lines + ["", STATUS + status])


def _note(bug_run: str | None, status: str) -> None:
    """Update the Status line of the bug report made by run `bug_run`. Retries briefly: it may not be saved yet."""
    if not bug_run:
        return

    def work():
        for _ in range(15):
            for p in (BRAIN_DIR / "reports").glob("*-bugs-*.md"):
                text = p.read_text()
                if f"run {bug_run}" in text and STATUS in text:
                    p.write_text(re.sub(r"^\*\*Status:\*\* .*$", lambda _: STATUS + status, text, count=1, flags=re.M))
                    return
            time.sleep(2)
    threading.Thread(target=work, daemon=True).start()


def after_run(meta: dict) -> None:
    """on_finish hook: starts a fix after a bug hunt, tests+reviews after the fix, merges after the review."""
    try:
        if str(meta.get("prompt", "")).startswith("Bug hunt for "):
            _start_fix(meta)
        elif meta.get("change_id"):
            c = changes.load(meta["change_id"])
            if c.get("auto") and c["status"] in ("ready", "no_changes") and not c.get("checked"):
                threading.Thread(target=_check, args=(c["id"],), daemon=True).start()
            elif c.get("auto") and meta.get("status") != "done":
                _note(c.get("bug_run"), f"the fixer stopped early ({meta.get('status')}). Nothing was merged.")
        elif meta.get("review_of"):
            c = changes.load(meta["review_of"])
            if c.get("auto") and c["status"] == "ready":
                _decide(c["id"])
    except Exception as e:  # never break the run that triggered this
        notify.send("Auto-fix problem", str(e)[:150])


def _start_fix(meta: dict) -> None:
    if meta.get("status") != "done" or level() == "off":
        return
    _, fixes = take_fixes(meta.get("result") or "")
    clear = [f for f in fixes if f.get("kind") == "clear"][:MAX_FIXES]
    ask = [f for f in fixes if f.get("kind") == "ask"]
    project = meta["project"]
    if ask:
        notify.send("Bug hunt: your call", f"{project}: " + " | ".join(str(f.get("title", ""))[:60] for f in ask[:3]))
    if not clear:
        return
    lines = "\n".join(f"- {f.get('title')}: {f.get('where', '')}. Fix: {f.get('fix', '')}" for f in clear)
    task = (f"Fix these bugs the Bug hunter found in {project}:\n{lines}\n\n"
            "Read the code first and fix only these, minimally. For each parser or logic fix, add a test case to "
            "the project's existing tests (see CLAUDE.md for where they live). Don't run builds or tests: the "
            "harness runs them afterwards.")
    change, copy = changes.start(project, task)
    changes._save(change | {"auto": True, "bug_run": meta.get("run_id")})
    cfg = RunConfig(copy, task, model="sonnet", max_turns=30, token_budget=400_000, profile="edit",
                    change_id=change["id"])
    try:
        live = _manager.start(cfg)
    except TooManyRuns:
        changes.discard(change["id"])
        _note(meta.get("run_id"), "skipped: too many agents were running. Run the Bug hunter again later.")
        notify.send("Auto-fix waiting", f"{project}: too many agents running; fix skipped. Ask again later.")
        return
    changes.attach_run(change["id"], live.run_id)


def _run_tests(c: dict) -> tuple[bool | None, str]:
    cmd = TEST_COMMANDS.get(c["project"])
    if not cmd:
        return None, "no test command set for this project"
    try:
        r = subprocess.run(cmd, shell=True, cwd=c["worktree"], capture_output=True, text=True, timeout=TEST_TIMEOUT)
    except subprocess.TimeoutExpired:
        return False, f"tests timed out after {TEST_TIMEOUT}s"
    return r.returncode == 0, (r.stdout + r.stderr).strip()[-1500:]


def _check(cid: str) -> None:
    c = changes.load(cid)
    if c["status"] == "no_changes":
        _note(c.get("bug_run"), "the fixer looked but made no edits.")
        notify.send("Auto-fix: nothing changed", f"{c['project']}: the agent made no edits.")
        return
    ok, output = _run_tests(c)
    c = changes.load(cid) | {"checked": True, "tests": {"passed": ok, "output": output}}
    changes._save(c)
    if ok is False:
        _note(c.get("bug_run"), f"**not merged**: tests failed. The fix is waiting in Changes (branch `{c['branch']}`).")
        notify.send("Auto-fix: tests failed", f"{c['project']}: fix is on a branch, see Changes. Needs you.", "/")
        return
    d = changes.diff(cid)
    prompt = (f"Review this code change before it is merged. The task was: {c['task']!r}.\n"
              "Check for bugs, broken behavior, things the task asked for that are missing, and risky side effects. "
              "You can read files in this copy of the project. Be concrete; don't nitpick style.\n\n"
              f"DIFF\n{d[:40_000]}")
    cfg = RunConfig(Project(c["project"], Path(c["worktree"]), True), prompt, model="sonnet", max_turns=10,
                    profile="read", token_budget=150_000, review_of=cid, json_schema=_review_schema)
    try:
        _manager.start(cfg)
    except TooManyRuns:
        _note(c.get("bug_run"), "**not merged**: tests passed but the review was skipped (too many agents). "
                                "Waiting in Changes.")
        notify.send("Auto-fix: review skipped", f"{c['project']}: too many agents running. Review it in Changes.")


def _size(c: dict) -> tuple[int, int]:
    nums = [int(n) for n in re.findall(r"(\d+) (?:insertion|deletion)", c.get("stats", ""))]
    return len(c.get("files", [])), sum(nums)


def _decide(cid: str) -> None:
    c = changes.load(cid)
    review, tests = c.get("review") or {}, (c.get("tests") or {}).get("passed")
    files, lines = _size(c)
    bad = [i for i in review.get("issues", []) if i.get("severity") in ("high", "medium")]
    why = None
    if level() != "merge":
        why = "auto-merge is off"
    elif tests is not True:
        why = "no passing test run"
    elif review.get("verdict") != "looks_good" or bad:
        why = "the reviewer had concerns"
    elif files > MAX_FILES or lines > MAX_LINES:
        why = f"it's big ({files} files, {lines} lines)"
    tested = "tests passed" if tests else "no tests run" if tests is None else "tests failed"
    if why:
        summary = f" Reviewer: {review['summary']}" if review.get("summary") else ""
        _note(c.get("bug_run"), f"**not merged**: {why} ({tested}). Waiting in Changes "
                                f"(branch `{c['branch']}`).{summary}")
        notify.send("Auto-fix ready: needs you", f"{c['project']}: {why}. Review it in Changes.", "/")
        return
    try:
        changes.merge(cid)
    except changes.ChangeError as e:
        _note(c.get("bug_run"), f"**not merged**: {e} Waiting in Changes.")
        notify.send("Auto-fix couldn't merge", f"{c['project']}: {str(e)[:120]}", "/")
        return
    _note(c.get("bug_run"), f"**merged** into `{c['base_branch']}`: {files} file(s), {lines} lines, tests passed, "
                            "reviewer clean. Undo with git revert.")
    notify.send("Auto-fixed and merged", f"{c['project']}: {files} file(s), tests passed, reviewer clean. Undo: git revert.", "/")
