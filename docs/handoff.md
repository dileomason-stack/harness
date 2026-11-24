---
description: Save a handoff note to Mason's brain so this session can be cleared and continued fresh
---

This session has grown large, and every message re-reads all of it. Mason is about to start fresh with /clear.
Save what the next session needs so nothing important is lost.

1. Call the `brain_save_session` tool (harness MCP) for the project this session is about. Title: "Handoff: <topic>".
   Summary, as short bullet points with specifics (file paths, names, numbers, commands):
   - **Goal:** what we're working toward
   - **Done so far:** what changed, and where
   - **Decisions:** what was decided and why (including things we ruled out)
   - **Current state:** what works, what's broken, anything half-finished or uncommitted
   - **Next step:** the exact next thing to do
   Keep it under 300 words. Leave out anything already in the code, git history or the project's brain note.
2. If something durable about the project changed (not just this session), also call `brain_suggest_edit`
   on `projects/<Project>`.
3. Then reply with only this, filling in the project:
   "Saved. Now type **/clear**, then start with: *Continue <Project> from my last handoff.*"

$ARGUMENTS
