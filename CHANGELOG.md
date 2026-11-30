# Changelog

All notable changes to HarnessHub are documented in this file.

## [0.1.0-rc] - Unreleased (Preparing v0.1.0)

### Added
- **External Changes (drift)**: Changes made outside HarnessHub to items it manages (an installer repointing a skill link, a hand-edited MCP entry) are listed under **External Changes** instead of being counted in Apply Changes, so Apply only ever applies your own edits and never silently reverts someone else's. Each one can be kept (the registry takes the on-disk version, or the item is pinned when the registry cannot express it) or restored to HarnessHub's version on its own, with a backup. Baseline per harness in `~/.harness-hub/drift-baseline.json`; `POST /api/drift/resolve`.
- **Declarative Harness Descriptors & Claude Code Support**: Harnesses are now data (`HarnessDescriptor`) driven by one generic adapter; add a harness with a YAML file in `~/.harness-hub/harnesses/` and no code. Ships Claude Code (`~/.claude.json` + `~/.claude/skills`, `/mcp/claude`, `claude mcp list` live probe). New harnesses are scanned automatically on service start.

### Fixed
- Codex, OpenCode and Hermes entries keep fields HarnessHub does not model (e.g. Hermes `connect_timeout`, Codex `startup_timeout_sec`) when HarnessHub rewrites them, and such fields alone no longer count as a pending change.
- Cross-harness MCP merge no longer lets one harness inherit another's per-harness `env` / `args` / `headers`, transport (stdio vs URL) or tool filters on sync (e.g. `HINDSIGHT_MCP_HARNESS` or a Hermes `tools.include` leaking into Codex).
- A harness with no recorded allocation for an MCP no longer plans to remove that MCP from its config.
- Skills a harness already ships in a nested folder (Hermes categories, Claude plugin-synced skills) are no longer linked a second time at the top level.
- Applying a plan re-reads the config first, so writes a harness made after the plan (e.g. Claude Code updating `~/.claude.json`) are kept.
- With several T3 Antigravity profiles, the in-use profile (non-empty, most recently modified config) is chosen instead of the first directory name.

- **Multi-Harness Discovery & Origin Attribution (`@harness-hub/core`)**: Automatic discovery across Codex, OpenCode, Hermes, Antigravity, Claude, Gemini, and shared `~/.agents/skills`, with SHA-256 deduplication, divergent conflict reporting, nested category support, and portability linting.
- **Safe Bidirectional Sync Adapters**: Inspectable `SyncPlan` preview, timestamped pre-mutation backups, manifest-tracked symlinks, and structured TOML/JSON/YAML config syncing for Codex, OpenCode, Hermes, and Antigravity.
- **One-Click Skill Library Organizer**: Safely consolidates scattered duplicates into `~/.agents/skills`, flattens multi-hop symlinks, preserves nested categories, and supports full undo archives.
- **Built-in Streamable HTTP MCP Gateway & Skill Fallback (`@harness-hub/server`, `@harness-hub/skills-mcp`)**: Per-harness endpoints (`/mcp/:harness`) with tool filtering (`disabledTools`), runtime secret injection (`${ENV}` and `op://`), shared Hermes OAuth token reuse/refresh, and standard MCP `tools/call` skill access (`list_skills`, `search_skills`, `read_skill`).
- **Live Headless Verifier**: Probes upstream HTTP/Gateway MCPs, symlink/config integrity, and `codex app-server` readiness.
- **Visual Allocation Matrix Web UI (`@harness-hub/web`)**: React + Tailwind + `@dnd-kit` drag-and-drop and toggle matrix, Origin & Category filters, Markdown `SKILL.md` & portability inspector, Apply Diff & Rollback History, Settings panel (`127.0.0.1` vs `0.0.0.0` + `scrypt` passcode), and installable PWA app support.
- **Daemon Installer & Isolated English Demo**: Cross-platform `launchd` / `systemd --user` service installer (`setup` & `service` CLI) and zero-risk sandbox (`pnpm demo`).
