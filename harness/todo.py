"""To-do list: things you text or say to the harness ("remind me to email my econ professor").

Lives in the brain as brain/todo.md (plain checkboxes you can also edit by hand). The daily review
reads the open ones, so they show up in your morning brief until you tick them off.
"""
from __future__ import annotations

import re
from datetime import date

from .config import BRAIN_DIR

PATH = BRAIN_DIR / "todo.md"
HEADER = "# To-do\n\nThings Mason asked the harness to remember to do. Ticked items are done.\n\n"
LINE = re.compile(r"^- \[( |x)\] (.*?)(?:  _\(added (.*?)\)_)?$")


def _lines() -> list[str]:
    return PATH.read_text().splitlines() if PATH.exists() else []


def items() -> list[dict]:
    out = []
    for i, line in enumerate(_lines()):
        if (m := LINE.match(line)):
            text, _, files = m.group(2).partition(" · 📎 ")
            out.append({"id": i, "done": m.group(1) == "x", "text": text, "added": m.group(3) or "",
                        "files": [f for f in files.split(", ") if f]})
    return out


def open_items() -> list[dict]:
    return [t for t in items() if not t["done"]]


def add(text: str, files: list[str] | None = None) -> dict:
    text = " ".join(text.split()).replace(" · 📎 ", " - ")
    if files:  # attached screenshots/files: paths in the Ask uploads folder
        text += " · 📎 " + ", ".join(files)
    if not text:
        raise ValueError("Nothing to add.")
    PATH.parent.mkdir(parents=True, exist_ok=True)
    if not PATH.exists():
        PATH.write_text(HEADER)
    with PATH.open("a") as f:
        f.write(f"- [ ] {text}  _(added {date.today():%b %d})_\n")
    return items()[-1]


def set_done(item_id: int, done: bool = True) -> None:
    lines = _lines()
    if not (0 <= item_id < len(lines)) or not LINE.match(lines[item_id]):
        raise KeyError(item_id)
    lines[item_id] = re.sub(r"^- \[( |x)\]", "- [x]" if done else "- [ ]", lines[item_id])
    PATH.write_text("\n".join(lines) + "\n")
