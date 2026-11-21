# Harness (working name)

A local control center for my coding: launch AI agents into my projects, watch them work, and give them a shared memory ("brain").

Agents run through the official Claude Code CLI in headless mode (`claude -p`) on my normal Claude login — no API key.

## Run it (Day 1: terminal)

```bash
python3 -m harness projects                      # list projects in ~/Developer
python3 -m harness brain HoldThisThought         # which notes an agent there reads
python3 -m harness run Personal-Website "summarize this project" --model haiku
python3 -m harness runs                          # recent runs
```

Every run is logged in `runs/<run-id>/` (`meta.json` = settings + result, `events.jsonl` = everything the agent did).

## How it fits together

- `harness/runner.py` — the engine: builds the `claude -p` command, streams its JSON events, logs the run
- `harness/brain.py` — picks which brain notes an agent reads (core notes + its project's note)
- `harness/projects.py` — finds projects in ~/Developer
- `brain/` — markdown memory (private, not in git)

Agents are read-only for now (Read, Grep, Glob). Nothing sends, publishes, or edits on its own.
