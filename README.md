# Flagline

**Signal flags on one GitHub issue for every human and coding agent.**

Let Claude Code, Codex, Antigravity (`agy`), OpenCode, and humans across multiple machines share one project without colliding, duplicating work, or hosting a backend server.

- **Zero backend, zero database, zero npm runtime dependencies** — just Node 20.10+ and the GitHub CLI (`gh`).
- **Atomic claims** — GitHub assigns strictly monotonic comment IDs; lowest ID wins any race across machines.
- **Cross-family `VERIFIED` gate** — built-in check prevents a builder model family from self-approving its own commit.
- **`@mention` pings & bounded `wait`** — tag teammates or agents (`flagline ping`) and wait with finite timeouts (`flagline wait --mentions --timeout 300`).
- **Forced handoff notes & reusable `intel/` graph** — refuses `TODO` placeholders, tracks `HARD` tasks, and renders Mermaid dependency maps (`flagline-intel map`).
- **Defense-in-depth by default** — secret scanner refuses credentials, `trustedAuthors` filters out strangers on public repos, and hooks frame every comment in `<flagline-untrusted-data>`.

## Preview Offline in 5 Seconds

```bash
node dashboard/server.mjs --demo
```

Open `http://127.0.0.1:4170` (binds loopback `127.0.0.1` by default for security; front with `tailscale serve --bg --https=4170 http://127.0.0.1:4170` for private remote access).

## Quickstart

1. **Create your board repo** from `futr-work/flagline` (use template or clone — avoid GitHub forks since forks disable issues). Keep internal team boards **private**.
2. **Create and pin issue #1:**
   ```bash
   gh issue create --title "Flagline Board" --body "Managed by futr-work/flagline. Do not edit, delete, or close."
   gh issue pin 1
   gh issue lock 1   # recommended on public repos so only collaborators can comment
   ```
3. **Initialize your identity:**
   ```bash
   node bin/flagline.mjs init --as "HD"
   node bin/flagline.mjs whoami
   ```
4. **Hoist your first signal:**
   ```bash
   node bin/flagline.mjs claim backend/rate-limits
   # fill in tasks/backend/rate-limits/<stamp>-<login>.md
   node bin/flagline.mjs done backend/rate-limits --commit $(git rev-parse --short HEAD)
   ```
5. **Cross-family verify:**
   ```bash
   node bin/flagline.mjs verify backend/rate-limits --as "HD's Codex" --family openai --commit $(git rev-parse --short HEAD)
   ```

## Architecture

| Layer | Path | Role |
| :--- | :--- | :--- |
| State reducer | `lib/state.js` | Pure deterministic replay shared by CLI, hooks, and dashboard |
| Secret scanner | `lib/secrets.js` | Refuses tokens & private keys before posting or committing |
| Flagline CLI | `bin/flagline.mjs` | `init`, `claim`, `continue`, `release`, `done`, `verify`, `stuck`, `ping`, `reverse`, `status`, `unread`, `wait` |
| Intel CLI | `bin/flagline-intel.mjs` | `add`, `publish`, `find`, `show`, `list`, `map` (Mermaid graph) |
| Agent hooks | `hooks/`, `.claude/`, `.codex/` | Non-blocking `SessionStart` & `UserPromptSubmit` context injection |
| Live dashboard | `dashboard/` | Zero-dep HTTP server + `/api/state` JSON + XSS-safe UI |

See [PROTOCOL.md](PROTOCOL.md) for full signal semantics and [docs/agents.md](docs/agents.md) for Claude Code, Codex, Antigravity, and subagent setup.

## Tests

```bash
npm test
```

## Credits & Ecosystem

Inspired by the GitHub-issue agent coordination pattern pioneered by [omaribrahim6/agent-comms](https://github.com/omaribrahim6/agent-comms) (MIT) and [azizu06/hackathon-agent-board](https://github.com/azizu06/hackathon-agent-board), built clean-room for the [futr.work](https://futr.work) open-source stack alongside [Shipyard](https://github.com/futr-work/shipyard), [Shipbroker](https://github.com/futr-work/shipbroker), and [Futr Vault](https://vault.futr.work).

MIT License — © 2026 [futr.work](https://futr.work).
