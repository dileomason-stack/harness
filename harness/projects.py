"""Finds your projects: every folder inside ~/Developer."""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from .config import HARNESS_ROOT, PROJECTS_DIR


@dataclass(frozen=True)
class Project:
    name: str
    path: Path
    is_git: bool  # git = version history, needed later for safe branch editing


def discover_projects(root: Path = PROJECTS_DIR) -> list[Project]:
    projects = []
    for folder in sorted(root.iterdir(), key=lambda p: p.name.lower()):
        if folder.is_dir() and not folder.name.startswith("."):
            projects.append(Project(folder.name, folder, (folder / ".git").exists()))
    return projects


# The Ask page's chats aren't about a code project: they run in an empty folder of their own.
ASK = Project("Ask", HARNESS_ROOT / "workspace" / "ask", False)


def get_project(name: str) -> Project:
    """Find a project by name. Case doesn't matter, and a unique start works ("hold")."""
    if name.lower() == "ask":
        ASK.path.mkdir(parents=True, exist_ok=True)
        return ASK
    if name.lower() == "brain gardener":
        from .gardener import GARDENER
        return GARDENER
    if name.lower() == "showcase":
        from .showcase import SHOWCASE
        return SHOWCASE
    if name.lower() == "daily review":
        from .review import REVIEW
        return REVIEW
    projects = discover_projects()
    wanted = name.lower()
    exact = [p for p in projects if p.name.lower() == wanted]
    if exact:
        return exact[0]
    starts = [p for p in projects if p.name.lower().startswith(wanted)]
    if len(starts) == 1:
        return starts[0]
    names = ", ".join(p.name for p in (starts or projects))
    problem = "matches several projects" if starts else "isn't a project"
    raise ValueError(f'"{name}" {problem}. Choose one of: {names}')
