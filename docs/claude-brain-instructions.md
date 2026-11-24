# Mason's brain (harness)

Mason keeps a shared memory ("brain") in ~/Developer/harness/brain, reachable through the `harness` MCP tools.

- Starting work on one of his projects: call `brain_read` on `projects/<ProjectFolder>` (or `brain_search`) for context and recent session summaries.
- After meaningful work (a feature, a fix, a decision): call `brain_save_session` with a short summary: what changed, decisions and why, open problems, next step.
- To change an existing note, use `brain_suggest_edit`; Mason approves it in the harness. Don't edit brain files directly.
- When a session gets long, Mason types `/handoff` (saves a handoff note), then `/clear`. When he says "continue <Project> from my last handoff", `brain_read` `projects/<Project>`: its newest "Handoff:" session is where to pick up.
- Skip all of this for quick one-off questions.
