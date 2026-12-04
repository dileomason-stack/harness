"""Short, plain names for Code chats you didn't name yourself, like "Fix login crash" or "Map search box".

Your local model (Ollama, free, on this Mac) reads everything you've asked so far and picks 2-4 words. It
names the chat after your 1st message, then looks again after your 3rd and 8th, since a first message is often
vague ("before we start, I have some UI changes"). If the model isn't running, it falls back to Claude Code's
own title for the chat, cut short.
"""
from __future__ import annotations

import re
import threading

from . import local_ai

CHECKS = (1, 3, 8)  # name it after this many of your messages
_done: dict[str, int] = {}  # session id -> how many of your messages its name is based on
_lock = threading.Lock()

PROMPT = """Name this coding chat in 2 to 4 plain words, like a label on a folder. Reply with ONLY the name.

Rules:
- Say what the chat is mainly about overall, in everyday words a non-programmer understands.
- If it covers several different things, give ONE broader name for the theme. Never join topics with "and".
- Only use what's in the messages below. Don't guess or invent.
- Don't use the project name ("{project}"). No quotes, no punctuation at the end, no emoji.

What the person asked, in order:
{asked}
{extra}
Name:"""


def _clean(text: str) -> str:
    text = re.sub(r"<think>.*?</think>", "", text, flags=re.S).strip().splitlines()[0] if text.strip() else ""
    text = re.sub(r"^(name|title)\s*:\s*", "", text, flags=re.I)
    text = text.strip(" \"'`*.:-–—")
    words = text.split()
    if not words or len(words) > 6:
        return ""
    name = " ".join(words[:5])
    return name[0].upper() + name[1:]


def _ask_local(project: str, asked: str, ai_title: str) -> str:
    extra = f"Claude's own title for it: {ai_title}\n" if ai_title else ""
    return _clean(local_ai.ask(PROMPT.format(project=project, asked=asked[:5000], extra=extra), max_words=10, timeout=60))


def _fallback(ai_title: str, asked: str) -> str:
    src = ai_title or asked
    words = re.sub(r"[^\w' -]", " ", src).split()
    return _clean(" ".join(words[:4]))


def name_for(project: str, asked: str, ai_title: str = "", count: int = 1) -> str:
    # Claude Code's own title only describes the start of the chat, so it's a hint just for the first name.
    try:
        name = _ask_local(project, asked, ai_title if count < 3 else "")
    except (OSError, ValueError, KeyError):
        name = ""
    return name or _fallback(ai_title, asked)


def maybe_name(tid: str, session_id: str, project: str, prompts: list[str], count: int, ai_title: str, on_name) -> None:
    """(Re)name this chat in the background when you reach 1, 3 or 8 messages in it."""
    due = max((c for c in CHECKS if count >= c), default=0)
    if not due or not prompts:
        return
    with _lock:
        if _done.get(session_id, 0) >= due:
            return
        _done[session_id] = due
    asked = "\n".join(f"{i + 1}. {p}" for i, p in enumerate(prompts))

    def work():
        name = name_for(project, asked, ai_title, due)
        if name:
            on_name(tid, session_id, name)
    threading.Thread(target=work, daemon=True).start()
