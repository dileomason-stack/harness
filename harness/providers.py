"""Other AI models: a local model through Ollama, and Gemini through Google's official API.

These are plain text-in, text-out models (no tools). So the harness does the work tools would do:
it searches the brain itself and passes the relevant notes, plus the conversation so far, in the prompt.

Each run writes the same files as a Claude run (runs/<id>/meta.json + events.jsonl) and emits events
shaped like Claude Code's, so the translator, dashboard, access log and token counts all just work.
"""
from __future__ import annotations

import json
import os
import re
import ssl
import time
import urllib.error
import urllib.request
from typing import Iterator

import certifi

from . import brain
from .config import HARNESS_ROOT

OLLAMA_URL = "http://localhost:11434"
OLLAMA_MODEL = os.environ.get("HARNESS_OLLAMA_MODEL", "qwen3.5:4b")
GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta"
_gemini_models_cache: list[str] | None = None
_gemini_last_good: str | None = None
# python.org Python on macOS ships without trusted certificates; use certifi's bundle for HTTPS.
_TLS = ssl.create_default_context(cafile=certifi.where())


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


def gemini_models() -> list[str]:
    """Plain Gemini Flash models the key can use, best first (newest version, then the 'latest' aliases).
    Looked up once. Skips lite/image/tts/omni/preview variants, which are often not on the free tier."""
    global _gemini_models_cache
    if _gemini_models_cache is not None or not (key := gemini_key()):
        return _gemini_models_cache or []
    try:
        req = urllib.request.Request(f"{GEMINI_URL}/models?pageSize=200", headers={"x-goog-api-key": key})
        with urllib.request.urlopen(req, timeout=10, context=_TLS) as r:
            names = [m["name"].removeprefix("models/") for m in json.load(r).get("models", [])
                     if "generateContent" in m.get("supportedGenerationMethods", [])]
    except (OSError, ValueError):
        return []
    numbered = sorted((n for n in names if re.fullmatch(r"gemini-\d+(\.\d+)?-flash", n)),
                      key=lambda n: [int(x) for x in n.split("-")[1].split(".")], reverse=True)
    aliases = [n for n in ("gemini-flash-latest", "gemini-flash-lite-latest") if n in names]
    _gemini_models_cache = numbered[:3] + aliases
    return _gemini_models_cache


def gemini_model() -> str | None:
    """The model to try first: whichever answered last time, else the best one."""
    models = gemini_models()
    return _gemini_last_good if _gemini_last_good in models else (models[0] if models else None)


def status() -> dict:
    return {"ollama": {"available": ollama_available(), "model": OLLAMA_MODEL},
            "gemini": {"available": bool(gemini_key()), "model": gemini_model() if gemini_key() else None}}


# ---------- context: what the harness hands these models instead of tools ----------

SYSTEM = """You are Mason's assistant inside his personal harness (school, writing, research, planning).
Be concise and practical. Notes from his "brain" (his saved notes and past chats) are included below when
relevant: use them, and say so when you rely on one. If they don't answer something, say you don't know."""

# Gemini's free tier may use what's sent to improve Google's products, so it gets no brain notes,
# no to-dos and nothing about his projects: just this line. Questions that need his notes go to
# Local or Claude instead (see router.py).
GEMINI_SYSTEM = """You are the assistant of a college student (business major) who also builds software.
Be concise and practical. You don't have his notes or history; if a question depends on them, say so."""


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
    """(system text, messages). Local gets his brain context; Gemini gets none of it."""
    if provider == "gemini":
        system = GEMINI_SYSTEM
    else:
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


def ask_gemini(system: str, messages: list[dict]) -> tuple[str, int, int, str]:
    """Ask Gemini; if a model is busy (503), out of free quota (429), retired (404) or slow, try the next one."""
    global _gemini_last_good
    key, first = gemini_key(), gemini_model()
    if not key or not first:
        raise RuntimeError("Gemini isn't set up: add GEMINI_API_KEY to ~/Developer/harness/.env")
    body = json.dumps({"systemInstruction": {"parts": [{"text": system}]},
                       "contents": [{"role": "model" if m["role"] == "assistant" else "user", "parts": [{"text": m["content"]}]}
                                    for m in messages]}).encode()
    tried = []
    for model in [first] + [m for m in gemini_models() if m != first]:
        req = urllib.request.Request(f"{GEMINI_URL}/models/{model}:generateContent", body,
                                     {"content-type": "application/json", "x-goog-api-key": key})
        try:
            with urllib.request.urlopen(req, timeout=90, context=_TLS) as r:
                d = json.load(r)
        except urllib.error.HTTPError as e:
            if e.code in (404, 429, 500, 503):
                tried.append(f"{model} ({e.code})")
                continue
            raise RuntimeError(f"Gemini said {e.code}: {e.read().decode(errors='replace')[:300]}") from None
        except TimeoutError:
            tried.append(f"{model} (timed out)")
            continue
        _gemini_last_good = model
        parts = (d.get("candidates") or [{}])[0].get("content", {}).get("parts", [])
        text = "".join(p.get("text", "") for p in parts if not p.get("thought")).strip() or "(Gemini returned no text.)"
        u = d.get("usageMetadata", {})
        return text, u.get("promptTokenCount", 0), u.get("candidatesTokenCount", 0), model
    raise RuntimeError("Gemini is busy or out of free quota right now. Tried: " + ", ".join(tried))


def run(provider: str, message: str, history: list[tuple[str, str]], private: bool) -> Iterator[dict]:
    """Yield Claude Code-shaped events for one answer from Ollama or Gemini."""
    started = time.time()
    if provider == "gemini" and private:
        raise RuntimeError("Refusing to send a private chat to Gemini's free tier.")
    system, messages = build_prompt(message, history, private, provider)
    if provider == "ollama":
        text, tin, tout = ask_ollama(system, messages)
        model = OLLAMA_MODEL
    elif provider == "gemini":
        text, tin, tout, model = ask_gemini(system, messages)
    else:
        raise ValueError(f"Unknown provider {provider!r}")
    yield from _events(provider, model, text, tin, tout, started)
