"""The release checker: before you submit an App Store update, what needs updating besides the code?

It finds the last release (the newest "TestFlight build ..." / "Release ..." commit, else the newest tag),
lists everything that changed since then (commits AND uncommitted work), then one read-only agent
compares that with the App Store listing (AppStore/listing.md), screenshots and privacy notes, and writes
a checklist plus a draft "What's New". Saved to brain/releases/<date>-<project>.md.
"""
from __future__ import annotations

import re
import subprocess
from datetime import date

from .config import BRAIN_DIR
from .projects import get_project
from .runner import RunConfig

RELEASE_COMMIT = re.compile(r"(testflight build|release|submit|v\d+\.\d+)", re.I)


def _git(path, *args) -> str:
    return subprocess.run(["git", *args], cwd=path, capture_output=True, text=True, timeout=20).stdout.strip()


def last_release(path) -> tuple[str, str]:
    """(commit, description) of the last release."""
    for line in _git(path, "log", "--format=%H|%s|%cr", "-200").splitlines():
        sha, subject, when = line.split("|", 2)
        if RELEASE_COMMIT.search(subject):
            return sha, f"{subject} ({when})"
    tag = _git(path, "describe", "--tags", "--abbrev=0")
    if tag:
        return _git(path, "rev-list", "-n1", tag), f"tag {tag}"
    first = _git(path, "rev-list", "--max-parents=0", "HEAD").splitlines()[0]
    return first, "the first commit (no release found)"


def config(project_name: str) -> RunConfig:
    project = get_project(project_name)
    base, label = last_release(project.path)
    commits = _git(project.path, "log", "--format=- %s", f"{base}..HEAD")
    committed = _git(project.path, "diff", "--stat=120", f"{base}..HEAD")
    uncommitted = _git(project.path, "status", "--short")
    prompt = f"""Release check for {project.name}. Mason is preparing the next App Store update.

The last release was: {label}.
Commits since then:
{commits or '(none)'}

Files changed in those commits:
{committed or '(none)'}

Uncommitted work right now (probably part of the next release too):
{uncommitted or '(none)'}

Read the App Store listing (AppStore/listing.md if it exists) and whatever code you need to understand the changes.
Then write a short release checklist in markdown:
# Release check · {project.name} · {date.today():%b %d}
## What changed (for users)
(plain-language bullets: features added, changed, removed, fixes)
## Update before submitting
(checkboxes "- [ ]": screenshots (name the screens that changed), description / keywords, Notes for App Review,
privacy policy + App Privacy answers (only if data handling changed), version/build numbers; say "no change needed" where so)
## Draft "What's New"
(2-4 short lines in Mason's voice, ready to paste)
## Risks
(anything that looks unfinished, uncommitted, or likely to get rejected; omit if none)
Be concrete and short. Don't change any files."""
    return RunConfig(project=project, prompt=prompt, model="sonnet", max_turns=15, profile="read",
                     token_budget=250_000, use_brain=True)


def save(meta: dict) -> str | None:
    if not str(meta.get("prompt", "")).startswith("Release check for ") or meta.get("status") != "done":
        return None
    folder = BRAIN_DIR / "releases"
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{date.today().isoformat()}-{meta['project']}.md"
    path.write_text(meta["result"].strip() + f"\n\n---\n- made by the harness release checker · run {meta['run_id']}\n")
    return str(path.relative_to(BRAIN_DIR))
