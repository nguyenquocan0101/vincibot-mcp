# Device chooser check (2026-12-03, no robot present)

- Connect UI: link icon at the workspace top-left (`SegmentedComponent_connect-btns`). Clicking it slides out the USB and BLE buttons; collapsed, the BLE button has opacity 0 and sits under the link icon.
- Clicking BLE in the Playwright-launched headed Chrome calls `navigator.bluetooth.requestDevice` and the promise stays pending (not rejected) for 6 s+, i.e. the chooser is waiting for a pick. Same click also shows an antd "Important Notice" about firmware versions; harmless.
- Connection state: `vm.runtime.peripheralExtensions.VinciBot.isConnected()`; store `scratchGui.connectionModal`.
- Clicking the BLE/USB button opens the site's connection dialog flow (`openConnectionDialog`).

Not yet verified (needs the robot): that picking the device connects, and what `upload_program` shows during upload. If the chooser does not appear for the user, use `VINCI_CDP_URL` mode.
