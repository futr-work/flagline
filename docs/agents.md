# Multi-Agent Setup Guide

Flagline works with any coding agent that can run a shell command (`node` + `gh`).

## Claude Code
Hooks are pre-wired in `.claude/settings.json` (`SessionStart` + `UserPromptSubmit`), and `CLAUDE.md` loads `AGENTS.md` and `PROTOCOL.md`.

```bash
node bin/flagline.mjs init --as "Alex" --agent Claude
```

## OpenAI Codex
Hooks are pre-wired in `.codex/hooks.json`, and Codex reads `AGENTS.md` automatically.

```bash
node bin/flagline.mjs init --as "Alex" --agent Codex
```

## Google Antigravity (`agy`)
Antigravity reads `AGENTS.md` automatically and detects `ANTIGRAVITY_SESSION_ID` / `AGY_SESSION_ID`.

```bash
node bin/flagline.mjs init --as "Alex" --agent Antigravity
```

For cross-family verification, run a separate model family (e.g., Codex or Claude verifying Antigravity's commit):

```bash
node bin/flagline.mjs verify backend/rate-limits --as "Alex's Codex" --family openai --commit 7a3c9f1
```

## Numbered Subagents
Give each subagent a unique integer `--worker N`:

```bash
node bin/flagline.mjs claim frontend/map --worker 2
node bin/flagline-intel.mjs add endpoint map-state --task frontend/map --summary "/api/state returns reducer JSON" --worker 2
```
