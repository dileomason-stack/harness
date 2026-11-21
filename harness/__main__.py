"""Terminal commands for the harness (the dashboard replaces most of this tomorrow).

  python3 -m harness projects
  python3 -m harness run <project> "what to do" [--model haiku|sonnet|opus] [--max-turns N] [--budget TOKENS]
  python3 -m harness runs
  python3 -m harness brain <project>
  python3 -m harness chat <project> [--model haiku]   (a continuing conversation)
  python3 -m harness threads
  .venv/bin/python -m harness serve      (the dashboard)
"""
from __future__ import annotations

import argparse
import sys

from .brain import build_context, notes_for
from .projects import discover_projects, get_project
from .runner import RunConfig, list_runs, run_agent

DIM, BOLD, GREEN, RED, CYAN, RESET = "\033[2m", "\033[1m", "\033[32m", "\033[31m", "\033[36m", "\033[0m"


def describe_tool_input(tool_input: dict) -> str:
    for key in ("file_path", "pattern", "path", "command", "query"):
        if key in tool_input:
            return str(tool_input[key])[:100]
    return str(tool_input)[:100]


def print_event(event: dict) -> None:
    kind = event.get("type")
    if kind == "harness_start":
        m = event["meta"]
        print(f"{BOLD}▶ {m['project']}{RESET} · {m['model']} · {m['profile']} tools · "
              f"brain {m['brain_chars']:,} chars · run {m['run_id']}")
    elif kind == "system" and event.get("subtype") == "init":
        print(f"{DIM}  started · tools: {', '.join(event.get('tools', []))}{RESET}")
    elif kind == "assistant":
        for block in event.get("message", {}).get("content", []):
            if block.get("type") == "text" and block.get("text", "").strip():
                print(f"\n{block['text'].strip()}\n")
            elif block.get("type") == "tool_use":
                print(f"{CYAN}  🔧 {block['name']}{RESET} {DIM}{describe_tool_input(block.get('input', {}))}{RESET}")
    elif kind == "user":
        for block in event.get("message", {}).get("content", []):
            if isinstance(block, dict) and block.get("type") == "tool_result" and block.get("is_error"):
                print(f"{RED}     ↳ tool error{RESET}")
    elif kind == "harness_over_budget":
        print(f"{RED}■ stopped: used {event['tokens_used']:,} tokens, over the "
              f"{event['token_budget']:,} budget{RESET} {DIM}(raise it with --budget){RESET}")
    elif kind == "result":
        usage = event.get("usage", {})
        tokens_in = sum(usage.get(k, 0) for k in
                        ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"))
        ok = event.get("subtype") == "success" and not event.get("is_error")
        mark = f"{GREEN}✅ done" if ok else f"{RED}❌ {event.get('subtype')}"
        print(f"{mark}{RESET} in {event.get('duration_ms', 0) / 1000:.1f}s · "
              f"{event.get('num_turns')} turns · {tokens_in:,} tokens in, "
              f"{usage.get('output_tokens', 0):,} out · "
              f"~${event.get('total_cost_usd') or 0:.3f} if it were the paid API")


def cmd_projects(_args) -> None:
    for p in discover_projects():
        print(f"  {p.name:<28} {'git' if p.is_git else DIM + 'no git' + RESET}")


def cmd_run(args) -> None:
    cfg = RunConfig(get_project(args.project), args.prompt, model=args.model,
                    max_turns=args.max_turns, use_brain=not args.no_brain,
                    token_budget=args.budget)
    try:
        for event in run_agent(cfg):
            print_event(event)
    except KeyboardInterrupt:
        print(f"\n{RED}■ stopped{RESET}")


def cmd_runs(_args) -> None:
    for m in list_runs():
        tokens = f"{m['tokens_used']:,}" if m.get("tokens_used") is not None else "-"
        print(f"  {m['run_id']:<40} {m['status']:<12} {m['model']:<7} {tokens:>9} tok  {m['prompt'][:45]}")


def cmd_brain(args) -> None:
    project = get_project(args.project)
    print(f"{BOLD}Notes an agent in {project.name} reads:{RESET}")
    for note in notes_for(project.name):
        print(f"  {note}")
    print(f"{DIM}{len(build_context(project.name)):,} characters total{RESET}")


def cmd_chat(args) -> None:
    from .threads import load_thread, new_thread, record_turn, turn_config

    thread = None
    if args.thread:
        thread = load_thread(args.thread)
        if thread is None:
            raise ValueError(f"No chat called {args.thread}")
        project_name = thread.project
    else:
        if not args.project:
            raise ValueError("Give a project, or --thread <id> to continue a chat")
        project_name = get_project(args.project).name
    print(f"{BOLD}Chat in {project_name}{RESET} {DIM}· {args.model or (thread.model if thread else 'sonnet')} · "
          f"type /quit to leave{RESET}")

    while True:
        try:
            message = input(f"\n{GREEN}you ›{RESET} ").strip()
        except (EOFError, KeyboardInterrupt):
            print()
            break
        if not message:
            continue
        if message in ("/quit", "/exit"):
            break
        if thread is None:
            thread = new_thread(get_project(project_name), message, args.model or "sonnet")
        cfg = turn_config(thread, message, args.model, max_turns=args.max_turns, token_budget=args.budget)
        try:
            for event in run_agent(cfg):
                if event["type"] == "harness_start":
                    record_turn(thread, event["run_id"], cfg.model)
                    continue
                print_event(event)
        except KeyboardInterrupt:
            print(f"\n{RED}■ stopped{RESET}")
    if thread:
        print(f"{DIM}Chat saved: {thread.thread_id}  (continue with: chat --thread {thread.thread_id}){RESET}")


def cmd_threads(_args) -> None:
    from .threads import list_threads
    for t in list_threads():
        state = "done" if t.archived else ""
        print(f"  {t.thread_id:<42} {t.project:<18} {len(t.run_ids):>2} msgs  {state:<5} {t.title[:40]}")


def cmd_serve(args) -> None:
    import webbrowser
    import uvicorn  # only needed for the dashboard: lives in .venv

    url = f"http://127.0.0.1:{args.port}"
    print(f"{BOLD}Harness dashboard:{RESET} {url}  {DIM}(Ctrl-C to quit){RESET}")
    if not args.no_open:
        webbrowser.open(url)
    uvicorn.run("harness.server:app", host="127.0.0.1", port=args.port, log_level="warning")


def main() -> None:
    parser = argparse.ArgumentParser(prog="harness", description="Mason's agent harness")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("projects", help="list projects").set_defaults(func=cmd_projects)
    run = sub.add_parser("run", help="launch an agent in a project")
    run.add_argument("project")
    run.add_argument("prompt")
    run.add_argument("--model", default="sonnet")
    run.add_argument("--max-turns", type=int, default=10)
    run.add_argument("--budget", type=int, default=120_000, help="max tokens before the run is stopped")
    run.add_argument("--no-brain", action="store_true", help="skip the brain notes")
    run.set_defaults(func=cmd_run)
    sub.add_parser("runs", help="list recent runs").set_defaults(func=cmd_runs)
    brain = sub.add_parser("brain", help="show which notes a project's agents read")
    brain.add_argument("project")
    brain.set_defaults(func=cmd_brain)

    chat = sub.add_parser("chat", help="chat with Claude in a project (continues across messages)")
    chat.add_argument("project", nargs="?")
    chat.add_argument("--thread", help="continue an existing chat")
    chat.add_argument("--model", default=None)
    chat.add_argument("--max-turns", type=int, default=15)
    chat.add_argument("--budget", type=int, default=150_000)
    chat.set_defaults(func=cmd_chat)
    sub.add_parser("threads", help="list chats").set_defaults(func=cmd_threads)

    serve = sub.add_parser("serve", help="start the dashboard server")
    serve.add_argument("--port", type=int, default=8787)
    serve.add_argument("--no-open", action="store_true", help="don't open the browser")
    serve.set_defaults(func=cmd_serve)

    args = parser.parse_args()
    try:
        args.func(args)
    except ValueError as e:
        sys.exit(f"{RED}{e}{RESET}")


if __name__ == "__main__":
    main()
