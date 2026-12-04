"""Code tabs: real Claude Code chats running inside the dashboard, one per tab (like Orca).

Each tab is the normal interactive `claude`, in a project folder, attached to a pseudo-terminal the
dashboard draws with xterm.js. Each tab gets its own conversation id up front (--session-id), so:
  - the rest of the harness (Needs you, usage, hand-off) sees it like any other Claude Code chat, and
  - after the dashboard restarts, a tab shows as closed and Reopen continues it (--resume).

Desktop only: the terminal is a keyboard into your Mac, so it refuses connections that come through
the Tailscale address (your phone) and only answers on this Mac itself.
"""
from __future__ import annotations

import asyncio
import fcntl
import json
import os
import re
import pty
import shlex
import signal
import struct
import subprocess
import termios
import threading
import time
import uuid
from pathlib import Path

from .config import HARNESS_ROOT

SAVED = HARNESS_ROOT / "workspace" / "terminals.json"
SCROLLBACK = 400_000  # bytes of output kept per tab, replayed when you switch back to it
_lock = threading.Lock()
# Screen modes claude turns on/off (full-screen view, mouse, paste...). A window that connects later must get
# them too, or the replayed output lands on the wrong screen and lines double up / overlap.
MODE = re.compile(rb"\x1b\[\?([\d;]+)([hl])")
CLEAR = b"\x1b[2J"
_ESC = re.compile(rb"\x1b\[[0-9;?<>=]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\\\)|\x1b.")
# Words only Claude Code's popups show: permission prompts and the multiple-choice question box.
_PROMPT = re.compile(r"(?:Do\s*you\s*want|Would\s*you\s*like)\s*to\s*proceed|tell\s*Claude\s*what\s*to\s*do|Enter\s*to\s*select|Esc\s*to\s*cancel")
# Things the terminal sends on its own that aren't you answering: window focus in/out, replies to screen queries
# (cursor position, device info, colors), and the F5 dictation key. These must not clear the "waiting for you" flag.
_AUTO = re.compile(r"\x1b\[[IO]|\x1b\[[\d;?>]*[Rcn]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1bP[^\x1b]*\x1b\\|\x1b\[15~")


class Term:
    def __init__(self, tid: str, project: str, cwd: str, session_id: str, title: str):
        self.id, self.project, self.cwd, self.session_id, self.title = tid, project, cwd, session_id, title
        self.named = False  # True once you've named it yourself (then it's never renamed for you)
        self.proc: subprocess.Popen | None = None
        self.fd: int | None = None
        self.buffer = bytearray()
        self.modes: dict[bytes, bytes] = {}
        self.listeners: set[tuple[asyncio.AbstractEventLoop, asyncio.Queue]] = set()
        self.started = time.time()
        self.size = (120, 32)
        self.prompt_up = False  # a permission / question popup is on screen (cleared when you press a key)
        self.since_key = bytearray()  # output since your last keypress: only a popup drawn after it counts
        self.gen = 0  # which run of `claude` this tab is on (a hand-off or Reopen starts a new one)

    @property
    def alive(self) -> bool:
        return self.proc is not None and self.proc.poll() is None

    def info(self) -> dict:
        return {"id": self.id, "project": self.project, "cwd": self.cwd, "session_id": self.session_id,
                "title": self.title, "named": self.named, "alive": self.alive, "started": self.started}

    # --- running it ---

    def spawn(self, args: list[str]) -> None:
        master, slave = pty.openpty()
        env = os.environ.copy()
        env.pop("ANTHROPIC_API_KEY", None)  # your plan, never a paid API key
        env.update(TERM="xterm-256color", COLORTERM="truecolor", HARNESS_TAB=self.id)
        self.proc = subprocess.Popen(["claude", *args], cwd=self.cwd, stdin=slave, stdout=slave, stderr=slave,
                                     env=env, start_new_session=True, close_fds=True)
        os.close(slave)
        self.fd = master
        self.gen += 1
        self.resize(*self.size)
        threading.Thread(target=self._read, args=(master, self.gen), daemon=True).start()

    def _read(self, fd: int, gen: int) -> None:
        while True:
            try:
                data = os.read(fd, 65536)
            except OSError:
                data = b""
            if not data:
                break
            self.buffer += data
            self.since_key += data
            del self.since_key[:-6000]
            if not self.prompt_up and _PROMPT.search(_ESC.sub(b" ", bytes(self.since_key)).decode("utf-8", "ignore")):
                self.prompt_up = True
            for m in MODE.finditer(data):
                for n in m.group(1).split(b";"):
                    self.modes[n] = m.group(2)
            if len(self.buffer) > SCROLLBACK:
                del self.buffer[: len(self.buffer) - SCROLLBACK]
            self._broadcast(data)
        if gen == self.gen:  # not replaced by a newer chat in this tab
            note = b"\r\n\x1b[2m[chat closed. Reopen to continue it.]\x1b[0m\r\n"
            self.buffer += note
            self._broadcast(note)
        try:
            os.close(fd)
        except OSError:
            pass
        if self.fd == fd:
            self.fd = None

    def _broadcast(self, data: bytes) -> None:
        for loop, q in list(self.listeners):
            loop.call_soon_threadsafe(q.put_nowait, data)

    def write(self, data: str) -> None:
        if self.fd is not None:
            if _AUTO.sub("", data):  # you typed or answered (if the popup is still up, its next redraw sets this again)
                self.prompt_up = False
                self.since_key.clear()
            os.write(self.fd, data.encode())

    def replay(self) -> bytes:
        """What a newly connected window needs: the current screen modes, then output since the last full repaint."""
        modes = sorted(self.modes.items(), key=lambda kv: kv[0] != b"1049")  # full-screen switch first
        start = self.buffer.rfind(CLEAR)
        return b"".join(b"\x1b[?" + n + v for n, v in modes) + bytes(self.buffer[max(start, 0):])

    def redraw(self) -> None:
        """Make claude repaint the whole screen (it does on any size change): nudge the width and back."""
        if self.fd is None:
            return
        cols, rows = self.size
        fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols - 1, 0, 0))
        self._winch()
        time.sleep(0.05)
        fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
        self._winch()

    def _winch(self) -> None:
        """Tell claude the size changed. The terminal doesn't do it here: claude runs in its own session."""
        if self.alive:
            try:
                os.killpg(self.proc.pid, signal.SIGWINCH)
            except ProcessLookupError:
                pass

    def resize(self, cols: int, rows: int) -> None:
        self.size = (max(20, min(cols, 500)), max(5, min(rows, 200)))
        if self.fd is not None:
            fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack("HHHH", self.size[1], self.size[0], 0, 0))
            self._winch()

    def stop(self) -> None:
        if self.alive:
            try:
                os.killpg(self.proc.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            for _ in range(30):
                if not self.alive:
                    break
                time.sleep(0.1)


tabs: dict[str, Term] = {}


def _save() -> None:
    SAVED.parent.mkdir(parents=True, exist_ok=True)
    SAVED.write_text(json.dumps([{k: v for k, v in t.info().items() if k != "alive"} for t in tabs.values()], indent=2))


def load() -> None:
    """At startup: bring back last time's tabs, closed (Reopen continues each chat)."""
    try:
        for d in json.loads(SAVED.read_text()):
            t = Term(d["id"], d["project"], d["cwd"], d["session_id"], d.get("title", ""))
            t.started = d.get("started", time.time())
            t.named = d.get("named", False)
            t.buffer += b"\x1b[2m[The dashboard restarted. Press Reopen to continue this chat.]\x1b[0m\r\n"
            tabs[t.id] = t
    except (OSError, json.JSONDecodeError, KeyError):
        pass


def asking(t: "Term") -> bool:
    """Claude Code is showing a popup that waits for you: a permission prompt or a multiple-choice question."""
    return t.prompt_up


def listing() -> list[dict]:
    return [t.info() for t in sorted(tabs.values(), key=lambda t: t.started)]


def open_tab(project: str, cwd: Path, title: str = "", resume: str | None = None, first: str = "") -> Term:
    """A new tab: a fresh chat (or, with resume=<id>, an existing one) in that folder."""
    with _lock:
        sid = resume or str(uuid.uuid4())
        t = Term(uuid.uuid4().hex[:8], project, str(cwd), sid, title or project)
        t.named = bool(title) and title != project
        t.spawn(["--resume", sid] if resume else ["--session-id", sid, *([first] if first else [])])
        tabs[t.id] = t
        _save()
    return t


def reopen(tid: str) -> Term:
    t = tabs[tid]
    if not t.alive:
        t.buffer += b"\r\n"
        t.spawn(["--resume", t.session_id])
    return t


def restart_fresh(tid: str, first: str, title: str = "") -> Term:
    """Hand-off: close this tab's chat and start a new one in the same tab, with a first message."""
    t = tabs[tid]
    t.stop()
    t.session_id = str(uuid.uuid4())
    if title:
        t.title = title
    t.buffer += b"\x1b[2J\x1b[H"  # clear the screen for the new chat
    t._broadcast(b"\x1b[2J\x1b[H")
    t.spawn(["--session-id", t.session_id, first])
    _save()
    return t


def close(tid: str) -> None:
    t = tabs.pop(tid, None)
    if t:
        t.stop()
    _save()


def rename(tid: str, title: str) -> None:
    tabs[tid].title = title.strip()[:60] or tabs[tid].title
    tabs[tid].named = bool(title.strip())
    _save()


def auto_name(tid: str, session_id: str, name: str) -> None:
    """A name picked for you (naming.py). Skipped if you named it yourself or it moved on to another chat."""
    t = tabs.get(tid)
    if t and not t.named and t.session_id == session_id:
        t.title = name[:60]
        _save()


def by_session(session_id: str) -> Term | None:
    return next((t for t in tabs.values() if t.session_id == session_id and t.alive), None)


def stop_all() -> None:
    for t in tabs.values():
        t.stop()


def command_line(t: Term) -> str:  # for "open in Terminal instead"
    return f"cd {shlex.quote(t.cwd)} && claude --resume {t.session_id}"
