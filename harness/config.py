"""Where everything lives. One place to change paths."""
import os
from pathlib import Path

# The harness repo itself (the folder above this file's folder).
HARNESS_ROOT = Path(__file__).resolve().parent.parent

# The second brain: markdown notes every agent reads. Kept out of git (personal).
BRAIN_DIR = HARNESS_ROOT / "brain"

# One folder per agent run: its settings, its full event log, its errors.
RUNS_DIR = HARNESS_ROOT / "runs"

# Where your coding projects live. Every folder in here shows up as a project.
PROJECTS_DIR = Path(os.environ.get("HARNESS_PROJECTS_DIR", Path.home() / "Developer"))
