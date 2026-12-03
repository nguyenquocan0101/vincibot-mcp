---
phase: 6
title: Register, docs, end-to-end check
status: pending
effort: 2h
---

# Phase 6 — Register, docs, end-to-end check

## Requirements
- `README.md` (Vietnamese + English short): install, build, register:
  - Claude Code: `claude mcp add vincibot -- node W:/vincibotmcp/dist/index.js`
  - Claude Desktop: `claude_desktop_config.json` snippet.
  - First run: sign in / grant device permission in the opened window; env vars `VINCI_PROFILE_DIR`, `VINCI_CDP_URL`.
- Tool descriptions written for Claude: workflow hint in server instructions ("call list_blocks before writing; get_project after writing to verify").
- `npm test` (vitest unit) + `npm run smoke` (Playwright script hitting the live site: status → add_script → save → open → compare).

## Files
- create `README.md`, `scripts/smoke.ts`

## Validation
- Fresh Claude Code session with the server registered: prompt "cho robot đi tới 20 cm, quay trái, bật đèn xanh, lặp 3 lần" produces correct blocks in the editor and a saved `.sb3`.
- All four acceptance criteria in plan.md checked off.
