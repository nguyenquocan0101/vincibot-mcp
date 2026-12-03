---
phase: 3
title: Script compiler + write tools
status: pending
effort: 3h
---

# Phase 3 — Script compiler + write tools

## Requirements
- `compile.ts` (pure): spec → Scratch XML using the catalog's flyout templates: copy the template, override field values / numbers / text, replace a shadow's content with a nested reporter block when the arg is a spec (keep the shadow, as Scratch does). Chains via `<next>`, C-blocks via `<statement name="SUBSTACK">`.
- Validation errors (all collected, not first-only): unknown opcode, unknown arg, menu value not in items (when menu does not accept reporters), reporter placed in a statement slot, hat not first. Error text names the path (`next[0].substack[0].args.DIRECTION`).
- Tools:
  - `add_script({ script, x?, y? })` — inject via `ScratchBlocks.Xml.domToWorkspace`, auto-place to avoid overlap, return new script id + decompiled result.
  - `replace_script({ id, script })`, `delete_script({ id })`, `clear_project()`.
  - `set_project({ scripts: [...] })` — clear + add all (one call for whole programs).
  - `create_variable({ name, type: 'variable'|'list' })`.
- After write: `workspace.cleanUp()` optional flag; return decompiled tree so Claude can verify.

## Files
- create `src/compile.ts`, `src/tools/write-scripts.ts`
- create `test/compile.test.ts` (round-trip: spec → XML → (fixture VM parse) → decompile == spec)

## Validation
- Unit tests: valid spec compiles; each error class produces a path-specific message.
- Live acceptance #2: event + repeat + motion + light script renders with **no empty input slots** (screenshot) and `get_project` matches the spec.

## Risks
- Template ids collide when inserting twice → strip `id` attributes from templates before insert.
