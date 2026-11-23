"""Other AI models: a local model through Ollama, and Gemini through Google's official API.

These are plain text-in, text-out models (no tools). So the harness does the work tools would do:
it searches the brain itself and passes the relevant notes, plus the conversation so far, in the prompt.

Each run writes the same files as a Claude run (runs/<id>/meta.json + events.jsonl) and emits events
shaped like Claude Code's, so the translator, dashboard, access log and token counts all just work.
"""
from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.request
from typing import Iterator

from . import brain
from .config import HARNESS_ROOT

OLLAMA_URL = "http://localhost:11434"
OLLAMA_MODEL = os.environ.get("HARNESS_OLLAMA_MODEL", "qwen3.5:4b")
GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta"
_gemini_model_cache: str | None = None


# ---------- availability ----------

def ollama_available() -> bool:
    try:
        with urllib.request.urlopen(f"{OLLAMA_URL}/api/tags", timeout=2) as r:
            return any(m.get("name") == OLLAMA_MODEL for m in json.load(r).get("models", []))
    except (OSError, ValueError):
        return False


def gemini_key() -> str | None:
    """Read the key from the private .env file (never from anywhere that gets committed)."""
    env = HARNESS_ROOT / ".env"
    if env.exists():
        for line in env.read_text().splitlines():
            if line.strip().startswith("GEMINI_API_KEY="):
                key = line.split("=", 1)[1].strip().strip('"').strip("'")
                return key or None
    return os.environ.get("GEMINI_API_KEY") or None


def gemini_model() -> str | None:
    """The newest 'flash' model the key can use (fast and generous on the free tier). Looked up once."""
    global _gemini_model_cache
    if _gemini_model_cache or not (key := gemini_key()):
        return _gemini_model_cache
    try:
        req = urllib.request.Request(f"{GEMINI_URL}/models?pageSize=200", headers={"x-goog-api-key": key})
        with urllib.request.urlopen(req, timeout=10) as r:
            models = json.load(r).get("models", [])
    except (OSError, ValueError):
        return None
    usable = [m["name"].removeprefix("models/") for m in models
              if "generateContent" in m.get("supportedGenerationMethods", [])
              and "flash" in m["name"] and not any(x in m["name"] for x in ("lite", "image", "tts", "live", "exp", "preview"))]
    _gemini_model_cache = sorted(usable)[-1] if usable else None
    return _gemini_model_cache


def status() -> dict:
    return {"ollama": {"available": ollama_available(), "model": OLLAMA_MODEL},
            "gemini": {"available": bool(gemini_key()), "model": gemini_model() if gemini_key() else None}}


# ---------- context: what the harness hands these models instead of tools ----------

SYSTEM = """You are Mason's assistant inside his personal harness (school, writing, research, planning).
Be concise and practical. Notes from his "brain" (his saved notes and past chats) are included below when
relevant: use them, and say so when you rely on one. If they don't answer something, say you don't know."""


def build_prompt(message: str, history: list[tuple[str, str]], private: bool) -> tuple[str, list[dict]]:
    """(system text, messages) with relevant brain notes. Private-safe: the caller decides who gets it."""
    notes = []
    me = brain.find_note("me")
    if me:
        notes.append(f"--- me.md ---\n{me.read_text()[:2500]}")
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


def ask_gemini(system: str, messages: list[dict]) -> tuple[str, int, int]:
    key, model = gemini_key(), gemini_model()
    if not key or not model:
        raise RuntimeError("Gemini isn't set up: add GEMINI_API_KEY to ~/Developer/harness/.env")
    body = {"systemInstruction": {"parts": [{"text": system}]},
            "contents": [{"role": "model" if m["role"] == "assistant" else "user", "parts": [{"text": m["content"]}]}
                         for m in messages]}
    req = urllib.request.Request(f"{GEMINI_URL}/models/{model}:generateContent", json.dumps(body).encode(),
                                 {"content-type": "application/json", "x-goog-api-key": key})
    try:
        with urllib.request.urlopen(req, timeout=180) as r:
            d = json.load(r)
    except urllib.error.HTTPError as e:
        detail = e.read().decode(errors="replace")[:300]
        raise RuntimeError(f"Gemini said {e.code}: {detail}") from None
    parts = (d.get("candidates") or [{}])[0].get("content", {}).get("parts", [])
    text = "".join(p.get("text", "") for p in parts).strip() or "(Gemini returned no text.)"
    u = d.get("usageMetadata", {})
    return text, u.get("promptTokenCount", 0), u.get("candidatesTokenCount", 0)


def run(provider: str, message: str, history: list[tuple[str, str]], private: bool) -> Iterator[dict]:
    """Yield Claude Code-shaped events for one answer from Ollama or Gemini."""
    started = time.time()
    if provider == "gemini" and private:
        raise RuntimeError("Refusing to send a private chat to Gemini's free tier.")
    system, messages = build_prompt(message, history, private)
    if provider == "ollama":
        text, tin, tout = ask_ollama(system, messages)
        model = OLLAMA_MODEL
    elif provider == "gemini":
        text, tin, tout = ask_gemini(system, messages)
        model = gemini_model() or "gemini"
    else:
        raise ValueError(f"Unknown provider {provider!r}")
    yield from _events(provider, model, text, tin, tout, started)
