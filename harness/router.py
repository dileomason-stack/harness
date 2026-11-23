"""The router: picks which model answers an Ask message, and says why.

Simple, readable rules (first match wins), so you can always tell why something went where:
  1. You picked a model yourself                      -> that model
  2. Files attached                                   -> Claude Haiku (it can open them)
  3. Refers to earlier chats / needs the web          -> Claude Haiku (brain search + web tools)
  4. Code, errors, or "think hard"                    -> Claude Sonnet
  5. Private (switch on, or sensitive words)          -> Local (never leaves your Mac)
  6. Long text (a reading, an article)                -> Gemini (free, handles long documents)
  7. Everything else                                  -> Local if it's running, else Gemini, else Claude Haiku
Gemini never gets private messages (its free tier may use what you send to improve Google's products).
"""
from __future__ import annotations

import re
from dataclasses import dataclass

from . import providers

CHOICES = ["auto", "local", "gemini", "haiku", "sonnet", "opus"]

PAST = re.compile(r"\b(remember|earlier|last time|before|previous(ly)?|what did i|did i (say|tell)|my notes|my brain)\b", re.I)
WEB = re.compile(r"\b(today|latest|current|news|price|this week|search (the )?web|look up|deadline for|when (is|does))\b", re.I)
CODE = re.compile(r"```|\b(code|bug|error|exception|stack ?trace|function|compile|regex|sql|python|swift|javascript|typescript|think hard)\b", re.I)
PRIVATE = re.compile(r"\b(password|ssn|social security|bank|account number|medical|health|diagnos|therapy|salary|grades?|gpa|private|confidential)\b", re.I)
LONG = 6000  # characters


@dataclass
class Route:
    provider: str  # claude | ollama | gemini
    model: str     # haiku/sonnet/opus for Claude; the model name otherwise
    label: str     # short name shown in the dashboard
    reason: str


def _claude(model: str, reason: str) -> Route:
    return Route("claude", model, f"Claude {model.capitalize()}", reason)


def decide(message: str, choice: str = "auto", files: bool = False, private: bool = False) -> Route:
    local_ok = providers.ollama_available()
    gemini_ok = bool(providers.gemini_key())
    sensitive = private or bool(PRIVATE.search(message))

    if choice in ("haiku", "sonnet", "opus"):
        return _claude(choice, "you picked it")
    if choice == "local":
        if local_ok:
            return Route("ollama", providers.OLLAMA_MODEL, "Local", "you picked it")
        return _claude("haiku", "you picked Local, but Ollama isn't running")
    if choice == "gemini":
        if sensitive:
            return Route("ollama", providers.OLLAMA_MODEL, "Local", "looks private, so not sent to Gemini") if local_ok \
                else _claude("haiku", "looks private, so not sent to Gemini")
        if gemini_ok:
            return Route("gemini", providers.gemini_model() or "gemini", "Gemini", "you picked it")
        return _claude("haiku", "you picked Gemini, but no API key is set")

    # auto
    if files:
        return _claude("haiku", "has attachments to open")
    if PAST.search(message):
        return _claude("haiku", "refers to earlier chats or notes (can search your brain)")
    if WEB.search(message):
        return _claude("haiku", "needs current info (can search the web)")
    if CODE.search(message):
        return _claude("sonnet", "code or a tricky problem")
    if sensitive:
        return Route("ollama", providers.OLLAMA_MODEL, "Local", "looks private: stays on your Mac") if local_ok \
            else _claude("haiku", "looks private (Local isn't running)")
    if len(message) > LONG and gemini_ok:
        return Route("gemini", providers.gemini_model() or "gemini", "Gemini", "long text: free, handles long documents")
    if local_ok:
        return Route("ollama", providers.OLLAMA_MODEL, "Local", "everyday question: free and private")
    if gemini_ok:
        return Route("gemini", providers.gemini_model() or "gemini", "Gemini", "everyday question: free")
    return _claude("haiku", "fallback (no free model is set up)")
