---
phase: 2
title: Block catalog + read project
status: pending
effort: 2h
---

# Phase 2 — Block catalog + read project

## Requirements
- `list_blocks({ category? })`: for each block: opcode, category, block type (command/reporter/boolean/hat/C-block), text, args (name, type, default, menu items + whether reporters accepted). Sources: `vm.runtime._blockInfo` for matatacar extensions; flyout XML (`workspace.getFlyout()` per category) for core `control_/operator_/data_` blocks. Without `category` return a compact index (opcode + text) to save tokens.
- Cache per page load; also keep each block's **flyout XML template** (used by phase 3 for correct shadow types).
- `get_project()`: decompile editing target's top-level scripts into the spec format from plan.md, with `id` and `x,y` per script; include variables/lists.

## Files
- create `src/catalog.ts`, `src/decompile.ts`, `src/tools/list-blocks.ts`, `src/tools/get-project.ts`
- create `test/decompile.test.ts` (fixture = VM blocks JSON captured from the live site)

## Steps
1. Capture fixtures from the live editor (blocks map of a sample program) into `test/fixtures/`.
2. Decompile: walk `topLevel` blocks → `next` chain; inputs → literal from shadow field, or nested spec when a non-shadow block occupies the input; `SUBSTACK/SUBSTACK2` → `substack/substack2`.
3. Catalog: switch flyout to each category via `workspace.toolbox_`/`vm` state, read templates with `ScratchBlocks.Xml.blockToDom`.

## Validation
- Unit tests for decompile pass. Live: `list_blocks({category:'Motion'})` lists `matatacarMotion_movePosition` with DIRECTION menu [forward, backward]; `get_project` on the default project returns its scripts.
