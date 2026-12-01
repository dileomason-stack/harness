"""The bridge between Claude Code and the harness brain (an MCP server).

MCP (Model Context Protocol) is the standard way to give Claude Code extra tools. Claude Code
starts this program in the background and can then call the tools below in any session.

Tools:
  brain_search        find notes about a project or topic
  brain_read          read one note
  brain_save_session  save a summary of the work just done (a new note, saved right away)
  brain_suggest_edit  propose a change to an existing note (waits for Mason's approval)

Later (Fri): ask_model, to hand side jobs to Gemini, ChatGPT or a local model.

Register it once with:
  claude mcp add --scope user harness -e PYTHONPATH=<repo> -- <repo>/.venv/bin/python -m harness.mcp_server
"""
from __future__ import annotations

from mcp.server.mcpserver import MCPServer

from . import brain

server = MCPServer(
    name="harness",
    instructions=(
        "Mason's shared memory ('brain'). Before working on a project, search or read its note. "
        "After meaningful work, save a short session summary. Never edit brain files directly: "
        "use brain_suggest_edit, which Mason approves."
    ),
)


@server.tool()
def brain_search(query: str) -> str:
    """Search Mason's brain notes (projects, preferences, past session summaries). Returns matching notes with snippets."""
    results = brain.search(query)
    if not results:
        return "No matching notes."
    return "\n\n".join(f"{r['note']} — {r['title']}\n" + "\n".join(f"  {s[:200]}" for s in r["snippet"])
                       for r in results)


@server.tool()
def brain_read(note: str) -> str:
    """Read one brain note, e.g. 'me', 'rules', 'projects/HoldThisThought'. Also lists its links.
    A project note also includes that project's 2 most recent session summaries (handoffs included)."""
    path = brain.find_note(note)
    if path is None:
        names = ", ".join(brain.rel_of(p) for p in brain.all_notes())
        return f"No note called {note!r}. Notes: {names}"
    links = brain.links_of(path)
    backlinks = brain.backlinks_of(path)
    footer = ""
    if links or backlinks:
        footer = f"\n\n---\nLinks to: {', '.join(links) or 'none'}\nLinked from: {', '.join(backlinks) or 'none'}"
    recent = ""
    rel = brain.rel_of(path)
    if rel.startswith("projects/"):  # a project note comes with its latest session summaries / handoffs
        project = rel.removeprefix("projects/").removesuffix(".md")
        for p in brain.recent_sessions_for(project, 2):
            recent += f"\n\n=== Recent session: {brain.rel_of(p)} ===\n{p.read_text()}"
    return path.read_text() + footer + recent


@server.tool()
def brain_save_session(project: str, title: str, summary: str) -> str:
    """Save a summary of this session's work as a new brain note. Use plain bullets: what changed,
    decisions made (and why), open problems, and the next step. project = folder name in ~/Developer."""
    rel = brain.save_session(project, title, summary)
    return f"Saved brain/{rel}"


@server.tool()
def brain_suggest_edit(note: str, content: str, reason: str, mode: str = "append") -> str:
    """Propose a change to a brain note. mode 'append' adds content to the end; 'replace' swaps the
    whole note. Changes to existing notes wait for Mason's approval (except notes in ideas/,
    which apply right away); a note that doesn't exist yet is created."""
    result = brain.suggest_edit(note, content, reason, mode)
    if result["status"] == "created":
        return f"Created new note brain/{result['note']}"
    if result["status"] == "applied":
        return f"Updated brain/{result['note']} (ideas/ notes don't need approval)."
    return f"Suggestion {result['id']} for brain/{result['note']} is waiting for Mason's approval in the harness."


if __name__ == "__main__":
    server.run("stdio")
