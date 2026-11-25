"""Other AI models: a local model through Ollama.

These are plain text-in, text-out models (no tools). So the harness does the work tools would do:
it searches the brain itself and passes the relevant notes, plus the conversation so far, in the prompt.

Each run writes the same files as a Claude run (runs/<id>/meta.json + events.jsonl) and emits events
shaped like Claude Code's, so the translator, dashboard, access log and token counts all just work.
"""
from __future__ import annotations

import json
import os
import re
import time
import urllib.error
import urllib.request
from typing import Iterator

from . import brain
from .config import HARNESS_ROOT

OLLAMA_URL = "http://localhost:11434"
OLLAMA_MODEL = os.environ.get("HARNESS_OLLAMA_MODEL", "qwen3.5:4b")


# ---------- availability ----------

def ollama_available() -> bool:
    try:
        with urllib.request.urlopen(f"{OLLAMA_URL}/api/tags", timeout=2) as r:
            return any(m.get("name") == OLLAMA_MODEL for m in json.load(r).get("models", []))
    except (OSError, ValueError):
        return False


def status() -> dict:
    return {"ollama": {"available": ollama_available(), "model": OLLAMA_MODEL}}


# ---------- context: what the harness hands these models instead of tools ----------

SYSTEM = """You are Mason's assistant inside his personal harness (school, writing, research, planning).
Be concise and practical. Notes from his "brain" (his saved notes and past chats) are included below when
relevant: use them, and say so when you rely on one. If they don't answer something, say you don't know."""

def _recent_work(days: int = 14, limit: int = 6) -> str:
    """Projects he worked on lately (newest first), from the brain's session notes."""
    import re
    folder = brain.BRAIN_DIR / "sessions"
    if not folder.exists():
        return ""
    cutoff, seen = time.time() - days * 86400, {}
    for p in sorted(folder.glob("*.md"), key=lambda p: p.stat().st_mtime, reverse=True):
        if p.stat().st_mtime < cutoff or len(seen) >= limit:
            break
        m = re.match(r"\d{4}-\d{2}-\d{2}-(.+?)-", p.name)
        if m and m.group(1) not in seen:
            title = p.read_text().split("\n", 1)[0].lstrip("# ").strip()
            seen[m.group(1)] = f"- {m.group(1)}: {title} ({time.strftime('%b %d', time.localtime(p.stat().st_mtime))})"
    return "\n".join(seen.values())


def build_prompt(message: str, history: list[tuple[str, str]], private: bool,
                 provider: str = "ollama") -> tuple[str, list[dict]]:
    """(system text, messages). Local gets his brain context."""
    from . import todo
    notes = []
    me = brain.find_note("me")
    if me:
        notes.append(f"--- me.md ---\n{me.read_text()[:2500]}")
    if (recent := _recent_work()):
        notes.append(f"--- what he's worked on lately ---\n{recent}")
    if (todos := todo.open_items()):
        notes.append("--- his to-do list ---\n" + "\n".join(f"- {x['text']} (added {x['added']})" for x in todos[:15]))
    for hit in brain.search(message, limit=3):
        path = brain.find_note(hit["note"])
        if path and path != me:
            notes.append(f"--- {hit['note']} ---\n{path.read_text()[:2500]}")
    system = SYSTEM + ("\n\n=== BRAIN NOTES ===\n" + "\n\n".join(notes) if notes else "")
    messages = []
    for q, a in history[-6:]:  # the conversation so far (last 6 exchanges)
        messages += [{"role": "user", "content": q}, {"role": "assistant", "content": a}]
    messages.append({"role": "user", "content": message})
    return system, messages


# ---------- running ----------

def _events(provider: str, model: str, text: str, tokens_in: int, tokens_out: int, started: float) -> list[dict]:
    """Claude Code-shaped events, so everything downstream handles these runs the same way."""
    mid = f"{provider}-{int(started * 1000)}"
    usage = {"input_tokens": tokens_in, "output_tokens": tokens_out}
    return [
        {"type": "system", "subtype": "init", "model": f"{provider}:{model}", "tools": []},
        {"type": "assistant", "message": {"id": mid, "content": [{"type": "text", "text": text}], "usage": usage}},
        {"type": "result", "subtype": "success", "is_error": False, "result": text, "num_turns": 1,
         "duration_ms": int((time.time() - started) * 1000), "usage": usage, "total_cost_usd": 0.0},
    ]


def ask_ollama(system: str, messages: list[dict]) -> tuple[str, int, int]:
    body = {"model": OLLAMA_MODEL, "messages": [{"role": "system", "content": system}] + messages,
            "stream": False, "think": False, "options": {"num_ctx": 16384}}
    req = urllib.request.Request(f"{OLLAMA_URL}/api/chat", json.dumps(body).encode(), {"content-type": "application/json"})
    with urllib.request.urlopen(req, timeout=300) as r:
        d = json.load(r)
    return d["message"]["content"].strip(), d.get("prompt_eval_count", 0), d.get("eval_count", 0)


def run(provider: str, message: str, history: list[tuple[str, str]], private: bool) -> Iterator[dict]:
    """Yield Claude Code-shaped events for one answer from the local model."""
    started = time.time()
    if provider != "ollama":
        raise ValueError(f"Unknown provider {provider!r}")
    system, messages = build_prompt(message, history, private, provider)
    text, tin, tout = ask_ollama(system, messages)
    yield from _events(provider, OLLAMA_MODEL, text, tin, tout, started)
