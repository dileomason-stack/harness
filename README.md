# Harness

![The Harness map: every project, note and agent session as a live 3D network](docs/images/map.jpg)

A local control center for coding with AI agents. It runs on your Mac and lets you:

- **Launch Claude Code agents** into any of your projects, watch each step live, and stop them
- **Give every agent a shared memory** (the "brain"): plain markdown notes about you and your projects that every AI chat reads before it starts
- **Automate routine checks** on a schedule: a daily project review, a weekly brain cleanup, daily backups
- **Fix bugs with review**: an agent fixes clear bugs on a separate Git branch, and the fix merges only after tests pass and a second reviewer agent approves it
- **Keep private things private**: quick chores and private questions go to a small local model (Ollama), so they never leave your computer

Everything runs on your own Claude login through the official Claude Code CLI (`claude -p`). There is no API key and no extra cost beyond your Claude plan. The dashboard only listens on `127.0.0.1`, so nothing outside your Mac can reach it.

> I'm a business student who builds software by building real projects. I made this to run my own work (an iOS app, a website, school projects), and I'm sharing it so you can build your own.

| The brain: notes every agent reads | Agents you can launch in one click |
|---|---|
| ![Brain page](docs/images/brain.jpg) | ![Agents page](docs/images/agents.jpg) |

**Code:** run several Claude Code chats at once, side by side in a grid.

![Four Claude Code chats running at once in a grid](docs/images/code-grid.jpg)

<sub>Screenshots use made-up demo projects and notes.</sub>

---

## What you need

| | Why |
|---|---|
| **A Mac** | Autostart and the menu bar dot use macOS features. The core server works anywhere Python runs. |
| **[Claude Code](https://docs.claude.com/en/docs/claude-code)**, logged in | The harness runs your agents through it |
| **Python 3.11+** | The server |
| **Node.js 20+** | Builds the dashboard page |
| **Git** | Bug-fix branches and backups |
| [Ollama](https://ollama.com) *(optional)* | The private local model. Everything has a plain fallback without it. |

## Set it up (about 10 minutes)

### 1. Get the code

```bash
cd ~/Developer            # the harness treats every folder in here as a project
git clone https://github.com/dileomason-stack/harness.git
cd harness
```

Keep your projects somewhere else? Set `HARNESS_PROJECTS_DIR=/path/to/projects` before starting.

### 2. Start your brain

The brain is a folder of markdown notes. It's in `.gitignore`, so your notes never get uploaded. Make the two notes every agent reads:

```bash
mkdir -p brain/projects
cat > brain/me.md <<'EOF'
# Me
- What I do, what I'm learning, what I'm building.
- How I like to work: short answers, ask before anything destructive, etc.
EOF
cat > brain/rules.md <<'EOF'
# Rules for agents
- Don't publish, send, or delete anything without asking.
- Explain changes in plain language.
EOF
```

Optional: add `brain/projects/<FolderName>.md` for each project (named exactly like its folder). An agent working in that project reads its note. Keep notes short, because every line is re-read on every run.

### 3. Start the dashboard

```bash
./start
```

The first run installs the Python and dashboard packages, which takes a minute or two. Then it opens **http://127.0.0.1:8787**.

To start it automatically every time you log in (it also restarts if it crashes):

```bash
./autostart on        # also: off | restart | status
```

### 4. Connect the brain to Claude Code (recommended)

This gives *every* Claude Code chat, including ones you start yourself, tools to search, read, and save brain notes:

```bash
claude mcp add --scope user harness -e PYTHONPATH="$PWD" -- "$PWD/.venv/bin/python" -m harness.mcp_server
```

Then add the startup hook, so each new chat begins already knowing who you are and what you worked on lately:

```bash
python3 hooks/install.py           # remove later with: python3 hooks/install.py --remove
```

It only adds its own entry to `~/.claude/settings.json` and leaves everything else alone.

Want Claude to save handoff notes before you `/clear` a long chat? Copy `docs/handoff.md` to `~/.claude/skills/handoff/SKILL.md`, and add the text of `docs/claude-brain-instructions.md` to your `~/.claude/CLAUDE.md`.

### 5. Optional extras

**Private local model:**
```bash
brew install ollama && ollama serve &
ollama pull qwen3.5:4b              # or pick another and set HARNESS_OLLAMA_MODEL=<model>
```

**Menu bar dot** (lights up when an agent needs you):
```bash
./menubar.sh on
```

### 6. Make it yours

The prompts were written for me, so they mention "Mason" in places (mostly `harness/agents.py` and `harness/gardener.py`). Search for it and swap in your name:

```bash
grep -rn "Mason" harness hooks docs
```

The agents list lives in `harness/agents.py`, so that's the place to add your own. Each one is a prompt plus a few settings (model, token budget, whether it reads the brain).

---

## Using it

**Dashboard:** launch agents, watch each one live (steps, tools, a token meter), stop them, and open any past run. At most 2 agents run at once.

**From the terminal:**

```bash
python3 -m harness projects                              # list your projects
python3 -m harness run MyApp "summarize this project" --model haiku
python3 -m harness runs                                  # recent runs
python3 -m harness chat MyApp --model haiku              # a continuing chat in one project
python3 -m harness threads                               # list chats
python3 -m harness brain MyApp                           # which notes an agent there reads
```

Every run is logged in `runs/<run-id>/`: `meta.json` holds the settings and result, and `events.jsonl` holds everything the agent did.

## How it fits together

| File | What it does |
|---|---|
| `harness/runner.py` | The engine: builds the `claude -p` command, streams its events, logs the run, and stops it if it goes over its token budget |
| `harness/manager.py` | Runs agents in the background and keeps their live timelines |
| `harness/events.py` | Translates Claude's raw events into simple timeline items |
| `harness/server.py` | The web server (FastAPI) the dashboard talks to |
| `harness/brain.py` | Picks which notes an agent reads (your core notes plus its project's note) |
| `harness/mcp_server.py` | The bridge that gives Claude Code its brain tools |
| `harness/schedule.py` | Scheduled jobs: daily review, backups, weekly cleanup |
| `harness/autofix.py` | The bug-fix flow: fix on a branch, run tests, reviewer agent, then merge |
| `harness/gardener.py` | Weekly brain cleanup; every change waits for your approval |
| `harness/local_ai.py` | Small chores on the local model |
| `dashboard/` | The page (React + TypeScript + Tailwind) |

## Privacy and safety

- Your `brain/`, run logs, chats, and settings are in `.gitignore`. They stay on your Mac.
- The dashboard listens only on `127.0.0.1`.
- Agents can't publish or send anything on their own. Edits to existing brain notes wait for your approval, and bug fixes merge only after tests pass and a reviewer agent signs off.

## License

MIT. Use it, change it, build your own.
