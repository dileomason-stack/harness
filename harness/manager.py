"""Keeps track of agents running in the background for the dashboard.

Each run gets its own thread that reads the engine's events, translates them
into timeline items and keeps them in memory. The web page reads those items
as they arrive. Finished runs are read back from their log in runs/.
"""
from __future__ import annotations

import json
import threading
from dataclasses import dataclass, field

from .config import RUNS_DIR
from .events import normalize
from .runner import RunConfig, fill_tokens, request_stop, run_agent

MAX_CONCURRENT = 2  # protects your usage: at most 2 agents at once


@dataclass
class LiveRun:
    run_id: str
    meta: dict
    items: list[dict] = field(default_factory=list)
    done: bool = False


class TooManyRuns(Exception):
    pass


class RunManager:
    def __init__(self) -> None:
        self.runs: dict[str, LiveRun] = {}
        self._lock = threading.Lock()
        self.on_finish: list = []  # functions called with a run's final meta when it ends

    def active_count(self) -> int:
        return sum(1 for r in self.runs.values() if not r.done)

    def start(self, cfg: RunConfig) -> LiveRun:
        with self._lock:
            if self.active_count() >= MAX_CONCURRENT:
                raise TooManyRuns(f"Already running {MAX_CONCURRENT} agents. Wait for one to finish or stop one.")
            events = run_agent(cfg)
            first = next(events)  # harness_start: the process is launched and we know the run_id
            live = LiveRun(first["run_id"], first["meta"], items=normalize(first))
            self.runs[live.run_id] = live
        threading.Thread(target=self._consume, args=(events, live), daemon=True).start()
        return live

    def _consume(self, events, live: LiveRun) -> None:
        try:
            for event in events:
                live.items.extend(normalize(event))
        except Exception as e:  # a crash in one run must not take down the server
            live.items.append({"kind": "text", "text": f"Harness error: {e}"})
        finally:
            meta = read_meta(live.run_id) or live.meta
            live.meta = meta
            for hook in self.on_finish:
                try:
                    hook(meta)
                except Exception as e:  # a hook failing must not break the run
                    live.items.append({"kind": "text", "text": f"Harness hook error: {e}"})
            live.items.append({"kind": "end", "status": meta.get("status"), "meta": meta})
            live.done = True

    def stop(self, run_id: str) -> bool:
        return request_stop(run_id)


def read_meta(run_id: str) -> dict | None:
    meta_file = RUNS_DIR / run_id / "meta.json"
    return fill_tokens(json.loads(meta_file.read_text())) if meta_file.exists() else None


def load_items(run_id: str) -> list[dict] | None:
    """Rebuild a finished run's timeline from its log on disk."""
    meta = read_meta(run_id)
    if meta is None:
        return None
    items = [{"kind": "meta", "meta": meta}]
    events_file = RUNS_DIR / run_id / "events.jsonl"
    if events_file.exists():
        for line in events_file.read_text().splitlines():
            try:
                items.extend(normalize(json.loads(line)))
            except json.JSONDecodeError:
                continue
    if meta.get("status") == "over_budget":
        items.append({"kind": "over_budget", "used": meta.get("tokens_used"), "budget": meta.get("token_budget")})
    status = meta.get("status")
    if status == "running":  # its log says running, but no live thread has it: the harness was closed mid-run
        status = meta["status"] = "interrupted"
    items.append({"kind": "end", "status": status, "meta": meta})
    return items
