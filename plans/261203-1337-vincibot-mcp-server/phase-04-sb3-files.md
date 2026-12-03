---
phase: 4
title: .sb3 save/open
status: pending
effort: 1h
---

# Phase 4 — .sb3 save/open

## Requirements
- `save_sb3({ path, overwrite? })`: `vm.saveProjectSb3()` → base64 across `page.evaluate` → write file. Require `.sb3` extension, absolute or cwd-relative path, refuse overwrite unless `overwrite: true`.
- `open_sb3({ path })`: read file → `vm.loadProject(arrayBuffer)` → return decompiled tree. Warn if the project's device extension differs from matatacar.
- `set_project_title({ title })` via the title input (cosmetic, used as default filename).

## Files
- create `src/tools/sb3-files.ts`

## Validation
- Live acceptance #3: save → `clear_project` → open → `get_project` deep-equals the pre-save tree. Saved file opens via the site's own File → Load menu.
