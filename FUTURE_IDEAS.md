# Future ideas

- Dock app: Safari → File → Add to Dock, own icon (planned Sat Nov 28)
- ~~Auto-start the harness when the Mac turns on~~ done Nov 23: `./autostart on`
- Phone access over a private Tailscale connection (after the week)
- Name the harness and its agents
- Token-saving experiment: test Ponytail, Token Savior, ashlr-plugin one at a time on the same 5 questions (loaded per run with --plugin-dir, not installed globally); compare tokens, time, and answer quality. Keep only what wins.
- "Lean mode": short custom system prompt instead of Claude Code's default (saves ~3–6k tokens per turn); test answer quality first.
- File uploads in Ask (PDFs, slides, images for school readings) — planned Fri Nov 27 with Gemini (long documents)
- Import claude.ai chat history (Settings → data export) into brain/chats/ so past claude.ai chats are searchable
- Rust branch (after the Python version is finished, per my mentor's suggestion): on a `rust` git branch, rebuild the backend in Rust with the SAME /api endpoints so the React + TypeScript dashboard works unchanged. Start with the Claude Code session-log reader (sessions.py + usage.py, ~1 GB of logs) and measure before/after speed and memory; then the server; agent runs keep calling `claude -p`.
- Monitor "focus mode" (my mentor: "too much info displayed"): default to 3D brain + Needs you + daily review Top 3; everything else behind a Details toggle.
- Muse Spark (Meta Model API, OpenAI-compatible, $20 free credits then paid, US public preview since Jul 2026) as another non-private provider. Grok's API has no free tier any more; the free Grok/Meta AI apps can't be automated within their terms.
