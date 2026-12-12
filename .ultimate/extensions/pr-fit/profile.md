# The setup a PR is judged against

- One user, phone-first. Ultimate is evaluated as a daily driver replacing another coding agent.
- Several projects run as systemd units (`ultimate@<path>.service`) on one Linux box, reached from the phone over a
  Tailscale tailnet. No Cloudflare, no multi-user access.
- Models: claude-code (Opus for @ultimate, Sonnet for coordinators and workers) on a Claude Max subscription; Ollama
  Cloud for scouts; reviews relayed to Antigravity (Gemini on Google AI Pro); an OpenAI API key only for voice
  transcription. Never openai-codex for work, no other Google or paid API keys.
- Heavy use of: branches and coordinators, the lander (checks, then push to the fork), voice, the Docs viewer, the
  Plans and project-bar (project-rail) personal extensions, memory and self-improvement passes at compaction.
- Cost-conscious: fewer model calls, cheaper reviews and less prompt-cache churn are worth a lot.
- The fork carries local changes and merges upstream (HazAT/ultimate) often. Standing rule: avoid local edits to files
  upstream churns. A PR that is likely to merge upstream anyway is better waited for than cherry-picked.
- Local features already carried: the lander's PR mode, per-person lander settings, usage-limit backup models,
  Docs, project-rail.
- Personal features live in `~/.ultimate/extensions`, not in the clone.
- Not used: Shopify or company setups, Windows or macOS specifics, Google models outside Antigravity, MCP-heavy workflows, several users.
