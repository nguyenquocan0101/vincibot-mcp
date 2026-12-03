---
phase: 1
title: Scaffold + browser session
status: pending
effort: 2h
---

# Phase 1 — Scaffold + browser session

## Context
- [plan.md](plan.md) — contract, evidence, architecture.

## Requirements
- Node 22 + TypeScript ESM package, `@modelcontextprotocol/sdk` (stdio), `playwright`, `zod`, `vitest`.
- Lazy browser: first tool call launches a **headed** persistent Chromium (`chromium.launchPersistentContext(profileDir, { channel: 'chrome' fallback 'chromium', headless: false })`) and opens `https://vinci.matatastudio.com/`. Profile dir default `%LOCALAPPDATA%/vincibot-mcp/profile` (env `VINCI_PROFILE_DIR` override) so sign-in and device permissions persist.
- Ready check: wait until the Redux store with `scratchGui.vm` and `window.ScratchBlocks.getMainWorkspace()` exist (timeout 30 s, clear error).
- Reuse the page across calls; relaunch if the user closed the window.
- Never log to stdout (stdio transport); logs go to stderr.

## Files
- create `package.json`, `tsconfig.json`, `.gitignore` (node_modules, dist, profile)
- create `src/index.ts` (server + tool registration), `src/session.ts`, `src/bridge.ts`
- create `src/tools/status.ts`, `src/tools/screenshot.ts`

## Steps
1. `npm init`, install deps, `npx playwright install chromium`.
2. `bridge.ts`: one injected helper `window.__vinci` installed via `page.evaluate` that locates store (React fiber walk, cached), `vm`, `ScratchBlocks`, `workspace`. All other evaluate calls go through it.
3. Tools: `status` (browser open?, editor ready?, device, robot connected?, project title, block count) and `screenshot` (workspace area PNG returned as MCP image content).

## Validation
- `npm run build` passes; `npx @modelcontextprotocol/inspector node dist/index.js` → `status` launches the browser and reports ready; `screenshot` returns an image.

## Risks
- Fiber walk breaks on React upgrade → fallback lookup via `document.querySelector('#app')._reactRootContainer`; status reports which piece is missing.
