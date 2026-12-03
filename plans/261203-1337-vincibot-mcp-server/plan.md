---
title: "VinciBot MCP server"
description: "Local stdio MCP server that lets Claude Code/Desktop write, save and upload VinciBot block programs by driving vinci.matatastudio.com in a Playwright browser."
status: in-progress
priority: P2
effort: 14h
branch: feat/vincibot-mcp
tags: [mcp, playwright, scratch, robot]
blockedBy: []
blocks: []
created: 2026-12-03
---

# VinciBot MCP server

## Contract

- **Outcome:** From Claude Code/Desktop the user describes a robot behaviour; Claude builds it as blocks in the live Vinci editor, saves it as `.sb3`, and uploads/runs it on the VinciBot.
- **Constraints:** Local stdio MCP (TypeScript, Node 22). Drive only the site's own editor (no BLE protocol reverse-engineering). Blocks-only authoring (Python view is generated + locked). User signs in and picks the BLE/USB device themselves. No credentials handled by the server.
- **Non-goals:** Cloud save to Matatalab account, AI-training ("AI" menu), remote/claude.ai web MCP, firmware upload, editing site UI.
- **Acceptance:**
  1. `get_project` returns the open program as a readable script tree.
  2. `add_script` with a multi-block spec (event + repeat + motion + light) renders in the editor with every input filled (no empty slots).
  3. `save_sb3` → `clear` → `open_sb3` round-trips to an identical script tree.
  4. With a real robot: `connect_robot` (user picks device) + `upload_program` makes the robot run the program.

## Evidence (probed live 2026-12-03)

- Site = scratch-gui fork. VM reachable at `store.getState().scratchGui.vm` (Redux store found via React fiber); `window.ScratchBlocks` is global.
- Extensions: `matatacarEvents|Motion|Motor|Performance|Light|Sound|Music|Sensors` (~80 opcodes) + core Scratch `control_*`, `operator_*`, `data_*`. Arg schema + menu items in `vm.runtime._blockInfo[].blocks[].info.arguments` / `.menus`.
- Opcode form `extensionId_opcode`; menu shadow = `{ext}_menu_{menuName}` with field `{menuName}`; numbers = `math_number/NUM`.
- **Write path proven:** `ScratchBlocks.Xml.domToWorkspace(xml, ws)` renders + syncs to VM with shadows. Raw `vm.loadProject` without shadows renders empty slots (rejected).
- `vm.saveProjectSb3()` returns a Blob (≈70 KB); `vm.loadProject(buffer)` loads.
- UI hooks: `.SegmentedComponent_ble-button…`, `…_usb-button…`, `.gui_download-button…` (upload), `.gui_start-button…`, `.gui_stop-button…`; tabs "Upload" / "Python Preview". Class hashes are build-specific → match by stable prefix (`[class*="ble-button"]`).

## Architecture

```
Claude Code/Desktop ──stdio──> MCP server (Node)
                                 ├─ session.ts  : Playwright persistent Chromium (profile dir), page lifecycle
                                 ├─ bridge.ts   : page.evaluate helpers (locate vm/store/ScratchBlocks)
                                 ├─ catalog.ts  : block catalog from _blockInfo + flyout XML templates
                                 ├─ compile.ts  : script spec (JSON) -> Scratch XML (pure, unit-tested)
                                 ├─ decompile.ts: VM blocks -> script spec tree (pure, unit-tested)
                                 └─ tools/*     : MCP tool handlers
```

Script spec (what Claude writes):
```json
{ "op": "matatacarEvents_whenRobotStart", "next": [
  { "op": "control_repeat", "args": { "TIMES": 3 }, "substack": [
    { "op": "matatacarMotion_movePosition", "args": { "DIRECTION": "backward", "VALUE": 5 } } ] } ] }
```
Args may be literals or nested reporter specs (`{ "op": "matatacarSensors_getObstacleDistance" }`).

## Phases

| # | Phase | Status | Depends |
|---|---|---|---|
| 1 | [Scaffold + browser session](phase-01-scaffold-browser-session.md) | pending | — |
| 2 | [Block catalog + read project](phase-02-catalog-and-read.md) | pending | 1 |
| 3 | [Script compiler + write tools](phase-03-compile-and-write.md) | pending | 2 |
| 4 | [.sb3 save/open](phase-04-sb3-files.md) | pending | 1 |
| 5 | [Robot connect / upload / run](phase-05-robot-control.md) | pending | 1 |
| 6 | [Register, docs, end-to-end check](phase-06-register-docs-e2e.md) | pending | 3,4,5 |

## Key risks

- **Load-bearing unknown:** Web Bluetooth/Serial device chooser inside Playwright-launched Chromium. Mitigation in phase 5: launch headed Chrome channel; if chooser does not appear, fall back to attaching over CDP to the user's own Chrome started with `--remote-debugging-port` (same tools, only `session.ts` changes).
- Site redeploy changes hashed class names / internals → stable-prefix selectors, one `bridge.ts` choke point, `status` tool reports what was not found.
- Spec errors from Claude → compiler validates opcode, arg names, menu values (when menu has no `acceptReporters`) and returns precise errors.

## Unresolved questions

- BLE or USB on the user's side, and is a robot available for phase 5 testing?
- Exact upload flow after clicking the download button (dialog? progress?) — discovered in phase 5.
