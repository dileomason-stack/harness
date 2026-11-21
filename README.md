# Harness (working name)

A local control center for my coding: launch AI agents into my projects, watch them work, and give them a shared memory ("brain").

Agents run through the official Claude Code CLI in headless mode (`claude -p`) on my normal Claude login — no API key.

## Dashboard

```bash
./start          # builds the page, starts the server, opens http://127.0.0.1:8787
```

Launch agents, watch each one live (steps, tools, token meter), stop them, and open any past run.
Max 2 agents at once. Only reachable from this Mac.

- `harness/server.py`: the web server (FastAPI) the page talks to
- `harness/manager.py`: runs agents in the background and keeps their live timelines
- `harness/events.py`: the translator from Claude's raw events to simple timeline items
- `dashboard/`: the page (React + Tailwind). `node dashboard/scripts/smoke.mjs <url> <folder>` clicks through it and takes screenshots.

## Terminal commands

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
