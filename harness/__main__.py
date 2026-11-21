"""Terminal commands for the harness (the dashboard replaces most of this tomorrow).

  python3 -m harness projects
  python3 -m harness run <project> "what to do" [--model haiku|sonnet|opus] [--max-turns N] [--budget TOKENS]
  python3 -m harness runs
  python3 -m harness brain <project>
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
