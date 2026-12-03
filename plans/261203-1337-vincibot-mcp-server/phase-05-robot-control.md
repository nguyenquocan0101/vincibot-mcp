---
phase: 5
title: Robot connect / upload / run
status: pending
effort: 4h
---

# Phase 5 — Robot connect / upload / run

## Requirements
- **Verify first (load-bearing):** in the Playwright-launched headed Chrome, click the BLE and USB connect buttons and confirm the native device chooser appears and the user can pick the robot. Record result in `reports/device-chooser-check.md`.
  - If it fails: add `VINCI_CDP_URL` mode in `session.ts` — `chromium.connectOverCDP()` to the user's own Chrome launched with `--remote-debugging-port=9222 --user-data-dir=<dedicated dir>`. No other module changes.
- `connect_robot({ via: 'ble'|'usb' })`: click `[class*="ble-button"]` / `[class*="usb-button"]`, tell Claude the user must pick the device in the browser window, poll store (`scratchGui.device` / connection state — discover exact field during verification) up to 60 s, return connected/not.
- `upload_program()`: ensure connected, click `[class*="download-button"]`, wait for and report the site's upload result (dialog/toast text, discovered during verification).
- `run_program()` / `stop_program()`: click start/stop buttons.
- `robot_status()` folded into `status` tool from phase 1.

## Files
- modify `src/session.ts` (CDP fallback only if needed)
- create `src/tools/robot.ts`
- create `plans/261203-1337-vincibot-mcp-server/reports/device-chooser-check.md`

## Validation
- Live acceptance #4 with a real robot: connect → upload a "move forward 10 cm + show smile" program → robot executes. Without a robot: tools return a clear "not connected" error, never hang past their timeout.

## Risks
- Upload confirmation dialogs or firmware prompts → handle only the observed dialogs; surface unknown dialogs' text to Claude instead of auto-clicking.
