"""The small AI model that runs on this Mac (Ollama): free, private, no usage limits.

Used for quick chores: naming chats, sorting thoughts from your phone, the "welcome back" recap.
Everything that uses it has a plain fallback, so the harness still works without Ollama installed.
"""
from __future__ import annotations

import json
import re
import urllib.request

from .providers import OLLAMA_MODEL, OLLAMA_URL


def ask(prompt: str, *, as_json: bool = False, max_words: int = 200, timeout: float = 90) -> str:
    """The model's answer as text ("" if it isn't running). With as_json, the answer is a JSON string."""
    body = {"model": OLLAMA_MODEL, "prompt": prompt, "stream": False, "think": False,
            "options": {"temperature": 0.2, "num_predict": max_words * 2}}
    if as_json:
        body["format"] = "json"
    req = urllib.request.Request(f"{OLLAMA_URL}/api/generate", json.dumps(body).encode(),
                                 {"content-type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            text = json.load(r).get("response", "")
    except (OSError, ValueError):
        return ""
    return re.sub(r"<think>.*?</think>", "", text, flags=re.S).strip()


def ask_json(prompt: str, **kw) -> dict:
    try:
        out = json.loads(ask(prompt, as_json=True, **kw) or "{}")
        return out if isinstance(out, dict) else {}
    except ValueError:
        return {}
