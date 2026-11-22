"""The translator: turns raw agent events into simple timeline items.

Claude Code's stream-json events are detailed and nested. The dashboard only
needs a few kinds of item:

  meta         run settings (project, model, prompt...)
  text         the agent said something
  tool         the agent used a tool (Read a file, Grep for text...)
  tool_result  that tool finished (ok or error)
  tokens       running token count, for the live meter
  over_budget  the harness stopped the run for using too many tokens
  result       the final answer plus stats
  end          the run is over (status + final meta), added by the manager

When Gemini or Codex join on Day 6, they get their own translator into these
same items, and the dashboard doesn't change.
"""
from __future__ import annotations


def _tool_detail(tool_input: dict) -> str:
    for key in ("file_path", "pattern", "path", "command", "query", "url"):
        if key in tool_input:
            return str(tool_input[key])
    return ", ".join(f"{k}={v}" for k, v in tool_input.items())[:200]


def normalize(event: dict) -> list[dict]:
    items = _normalize(event)
    if ts := event.get("harness_ts"):
        for item in items:
            item["ts"] = ts
    return items


def _normalize(event: dict) -> list[dict]:
    kind = event.get("type")

    if kind == "harness_start":
        return [{"kind": "meta", "meta": event["meta"]}]
    if kind == "harness_tokens":
        return [{"kind": "tokens", "used": event["tokens_used"], "budget": event["token_budget"]}]
    if kind == "harness_over_budget":
        return [{"kind": "over_budget", "used": event["tokens_used"], "budget": event["token_budget"]}]

    if kind == "system" and event.get("subtype") == "init":
        return [{"kind": "init", "model": event.get("model"), "tools": event.get("tools", [])}]

    if kind == "assistant":
        items = []
        for block in event.get("message", {}).get("content", []):
            if block.get("type") == "text" and block.get("text", "").strip():
                items.append({"kind": "text", "text": block["text"].strip()})
            elif block.get("type") == "tool_use":
                tool_input = block.get("input", {})
                items.append({"kind": "tool", "id": block.get("id"), "name": block.get("name"),
                              "detail": _tool_detail(tool_input),
                              # the file or folder it touched, if any (the Monitor aims its beams here)
                              "path": tool_input.get("file_path") or tool_input.get("path")})
        return items

    if kind == "user":
        items = []
        content = event.get("message", {}).get("content", [])
        for block in content if isinstance(content, list) else []:
            if isinstance(block, dict) and block.get("type") == "tool_result":
                items.append({"kind": "tool_result", "id": block.get("tool_use_id"),
                              "error": bool(block.get("is_error"))})
        return items

    if kind == "result":
        usage = event.get("usage") or {}
        return [{
            "kind": "result",
            "ok": event.get("subtype") == "success" and not event.get("is_error"),
            "subtype": event.get("subtype"),
            "text": event.get("result") or "",
            "turns": event.get("num_turns"),
            "duration_ms": event.get("duration_ms"),
            "tokens_in": sum(usage.get(k, 0) for k in
                             ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens")),
            "tokens_out": usage.get("output_tokens", 0),
            "usd": event.get("total_cost_usd"),
        }]

    return []
