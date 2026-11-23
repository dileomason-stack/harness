"""Your Claude plan's real usage: the 5-hour and weekly windows, and when they reset.

Every Claude Code run reports them (a "rate_limit_event"), so we take the newest one from the harness's
runs. If that's older than 30 minutes and the dashboard is open, a tiny check run refreshes it
(Haiku, short instructions, no tools: about 2k tokens).
"""
from __future__ import annotations

import json
import os
import subprocess
import threading
import time
from datetime import datetime, timezone

from .config import HARNESS_ROOT, RUNS_DIR

STALE_SECONDS = 30 * 60
_latest: dict | None = None
_lock = threading.Lock()
last_viewed = 0.0  # when the dashboard last asked; refresh only while someone's looking


def _from_runs() -> dict | None:
    """The newest rate-limit report saved in any run (meta.json first, then older event logs)."""
    best = None
    for run_dir in sorted(RUNS_DIR.glob("*/"), reverse=True)[:60]:
        meta_file = run_dir / "meta.json"
        try:
            rl = json.loads(meta_file.read_text()).get("rate_limit")
        except (OSError, json.JSONDecodeError):
            continue
        if rl and (best is None or rl["as_of"] > best["as_of"]):
            best = rl
    if best is None:  # runs from before we saved it in meta: look in their event logs
        for f in sorted(RUNS_DIR.glob("*/events.jsonl"), reverse=True)[:30]:
            for line in f.read_text().splitlines():
                if '"rate_limit_event"' in line:
                    e = json.loads(line)
                    rl = (e.get("rate_limit_info") or {}) | {"as_of": e.get("harness_ts", "")}
                    if best is None or rl["as_of"] > best["as_of"]:
                        best = rl
    return best


def _probe() -> dict | None:
    env = {k: v for k, v in os.environ.items() if k != "ANTHROPIC_API_KEY"}
    folder = HARNESS_ROOT / "workspace" / "probe"
    folder.mkdir(parents=True, exist_ok=True)
    try:
        out = subprocess.run(
            ["claude", "-p", "--model", "haiku", "--max-turns", "1", "--tools", "", "--strict-mcp-config",
             "--system-prompt", "Reply with the single word ok.", "--no-session-persistence",
             "--output-format", "stream-json", "--verbose"],
            input="ok", capture_output=True, text=True, env=env, timeout=90, cwd=folder).stdout
    except (subprocess.TimeoutExpired, OSError):
        return None
    for line in out.splitlines():
        if '"rate_limit_event"' in line:
            e = json.loads(line)
            return e["rate_limit_info"] | {"as_of": datetime.now(timezone.utc).isoformat(timespec="milliseconds")}
    return None


def _age(rl: dict | None) -> float:
    if not rl or not rl.get("as_of"):
        return float("inf")
    return time.time() - datetime.fromisoformat(rl["as_of"].replace("Z", "+00:00")).timestamp()


def current(refresh_if_stale: bool = False) -> dict | None:
    global _latest
    with _lock:
        found = _from_runs()
        if found and _age(found) < _age(_latest):
            _latest = found
        if refresh_if_stale and _age(_latest) > STALE_SECONDS:
            if (fresh := _probe()):
                _latest = fresh
    return summary(_latest)


def summary(rl: dict | None) -> dict | None:
    if not rl:
        return None
    windows = rl.get("unifiedWindows") or {}
    out = {"as_of": rl.get("as_of")}
    for key, name in (("five_hour", "five_hour"), ("seven_day", "week")):
        w = windows.get(key)
        if w:
            out[name] = {"used": w.get("utilization", 0.0), "status": w.get("status"),
                         "resets_at": datetime.fromtimestamp(w["resetsAt"], timezone.utc).isoformat(timespec="seconds")}
    return out


def keep_fresh(every: float = 300) -> None:
    """Background: while the dashboard is being viewed, keep the numbers under 30 minutes old."""
    def loop():
        while True:
            if time.time() - last_viewed < 15 * 60:
                try:
                    current(refresh_if_stale=True)
                except Exception:
                    pass
            time.sleep(every)
    threading.Thread(target=loop, daemon=True).start()
