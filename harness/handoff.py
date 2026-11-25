"""Hand off for me: the whole /handoff → /clear → "continue" routine, in one click.

When a Claude Code chat gets long, every message re-reads the whole thing. This:
  1. asks Claude (Sonnet, a throwaway copy of that chat: --fork-session, not saved) to write the handoff:
     goal, what's done, decisions, current state, next step. No tools, it just writes.
  2. saves it to the brain as a "Handoff:" session note (same as /handoff would).
  3. closes the old chat (if it's open in a Terminal tab) and starts a fresh one in that same tab,
     told to read the note first. Nothing runs twice, and the old chat stays in history.
It costs about one more message in the old chat (it has to read it once to summarise it).
"""
from __future__ import annotations

import json
import os
import shlex
import signal
import subprocess
import threading
import time
from pathlib import Path

from . import brain, sessions, terminals

PROMPT = """Stop what you were doing. This chat is getting long, so Mason is moving to a fresh one.
Write the handoff note the fresh chat will start from. Don't use any tools; just reply with the note,
in this shape (markdown, under 400 words, concrete: file names, commands, decisions):

## Goal
## Done so far
## Decisions (and why)
## Current state (what works, what's broken, anything uncommitted)
## Next step
"""

# session id -> {"state": "writing" | "done" | "error", "note": ..., "error": ..., "where": ...}
jobs: dict[str, dict] = {}


def _write_note(s: sessions.Session) -> str:
    folder = s.cwd if s.cwd and os.path.isdir(s.cwd) else str(Path.home())
    out = subprocess.run(
        ["claude", "-p", PROMPT, "--resume", s.session_id, "--fork-session", "--no-session-persistence",
         "--model", "sonnet", "--output-format", "json", "--max-turns", "1", "--disallowedTools", "*"],
        cwd=folder, capture_output=True, text=True, timeout=600)
    try:
        result = json.loads(out.stdout)
    except json.JSONDecodeError:
        raise RuntimeError((out.stderr or out.stdout or "Claude didn't answer.").strip()[:300])
    text = (result.get("result") or "").strip()
    if result.get("is_error") or not text:
        raise RuntimeError(text[:300] or "Claude didn't write a handoff.")
    return text


def _fresh_chat_command(s: sessions.Session, note: str) -> str:
    folder = s.cwd if s.cwd and os.path.isdir(s.cwd) else str(Path.home())
    first = _first_message(note)
    return f"cd {shlex.quote(folder)} && claude {shlex.quote(first)}"


def _restart_in_tab(s: sessions.Session, command: str) -> str:
    """Close the old chat and run `command` where it was (same Terminal tab). Returns where it opened."""
    escaped = command.replace("\\", "\\\\").replace('"', '\\"')
    tab = sessions.terminal_process_for(s)
    if tab:
        os.kill(int(tab["pid"]), signal.SIGTERM)  # like quitting Claude Code; the chat is already saved
        for _ in range(50):
            try:
                os.kill(int(tab["pid"]), 0)
                time.sleep(0.1)
            except ProcessLookupError:
                break
        script = f'''tell application "Terminal"
  repeat with w in windows
    try
    repeat with t in tabs of w
      if tty of t is "{tab['tty']}" and (count of processes of t) > 0 then
        do script "{escaped}" in t
        set selected of t to true
        set index of w to 1
      end if
    end repeat
    end try
  end repeat
  activate
end tell'''
        subprocess.run(["osascript", "-e", script], check=True, capture_output=True, timeout=10)
        return "same tab"
    subprocess.run(["osascript", "-e", f'tell application "Terminal" to do script "{escaped}"',
                    "-e", 'tell application "Terminal" to activate'], check=True, timeout=10)
    return "new tab"


def _first_message(note: str) -> str:
    return f"Continue from my handoff ({note}, loaded above; if not, brain_read it) and pick up at its Next step."


def _work(s: sessions.Session) -> None:
    job = jobs[s.session_id]
    try:
        text = _write_note(s)
        project = sessions.main_project(s) or (Path(s.cwd).name if s.cwd else "general")
        job["note"] = brain.save_session(project, f"Handoff: {s.label}", text, source="harness hand-off")
        tab = terminals.by_session(s.session_id)
        if tab:  # a Code tab in the dashboard: the fresh chat starts in that same tab
            terminals.restart_fresh(tab.id, _first_message(job["note"]))
            job["where"] = "same dashboard tab"
        else:
            job["where"] = _restart_in_tab(s, _fresh_chat_command(s, job["note"]))
        job["state"] = "done"
    except Exception as e:  # shown on the dashboard; nothing was closed
        job.update(state="error", error=str(e)[:300])
    job["finished"] = time.time()


def start(session_id: str) -> dict:
    s = sessions.find(session_id)
    if s is None:
        raise KeyError(session_id)
    if s.status() == "working":
        raise ValueError("Claude is still replying in that chat. Try again when it's done.")
    if jobs.get(session_id, {}).get("state") == "writing":
        return jobs[session_id]
    jobs[session_id] = {"state": "writing", "started": time.time()}
    threading.Thread(target=_work, args=(s,), daemon=True).start()
    return jobs[session_id]
