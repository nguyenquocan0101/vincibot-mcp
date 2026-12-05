import type { CDPSession, Page } from "playwright";
import type { VinciSession } from "./session.js";

/** Robots advertise themselves as "VinciBot…" over Bluetooth. */
const ROBOT_NAME = /^VinciBot/i;

/**
 * Answer the browser's device chooser for the user during a connect: over Bluetooth pick the
 * device named VinciBot… through CDP's DeviceAccess domain; over USB reuse the robot's port if
 * the user granted it to the site before (the first time the user still picks it once).
 */
async function autoPickDevice(page: Page, session: VinciSession, via: "ble" | "usb") {
  let picked: string | null = null;
  let cdp: CDPSession | null = null;
  const onPrompt = (event: { id: string; devices: Array<{ id: string; name: string }> }) => {
    const robot = event.devices.find((d) => ROBOT_NAME.test(d.name));
    if (!robot || picked) return; // the event repeats as more devices are found
    picked = robot.name;
    cdp?.send("DeviceAccess.selectPrompt", { id: event.id, deviceId: robot.id }).catch(() => {
      picked = null;
    });
  };
  try {
    cdp = await page.context().newCDPSession(page);
    await cdp.send("DeviceAccess.enable");
    cdp.on("DeviceAccess.deviceRequestPrompted", onPrompt);
  } catch {
    cdp = null; // older browsers: the user picks in the chooser
  }
  const grantedPorts = via === "usb" ? await session.call<unknown[]>("reuseGrantedSerialPort", true) : [];
  return {
    picked: () => picked,
    grantedPorts,
    async dispose() {
      if (via === "usb") await session.call("reuseGrantedSerialPort", false).catch(() => {});
      if (cdp) {
        cdp.off("DeviceAccess.deviceRequestPrompted", onPrompt);
        await cdp.send("DeviceAccess.disable").catch(() => {});
        await cdp.detach().catch(() => {});
      }
    },
  };
}

/** Buttons in the editor's bottom-right panel. Class names carry build hashes, so match on stable prefixes. */
const SELECTORS = {
  /** Link icon at the top-left of the workspace; clicking it slides out the USB and BLE buttons. */
  connectMenu: '[class*="SegmentedComponent_connect-btns"]',
  ble: '[class*="SegmentedComponent_ble-button"]',
  usb: '[class*="SegmentedComponent_usb-button"]',
  upload: '[class*="gui_download-button"] [role="button"]',
  start: '[class*="gui_start-button"]',
  stop: '[class*="gui_stop-button"]',
} as const;

interface RobotState {
  connected: boolean;
  connection: unknown;
  openModals: string[];
  alerts: string[];
  firmware: string | null;
}

export type RobotAction =
  | { kind: "connect"; via: "ble" | "usb"; timeoutSeconds: number }
  | { kind: "upload" }
  | { kind: "start" }
  | { kind: "stop" };

const UPLOAD_WATCH_MS = 30_000;

export async function robotAction(session: VinciSession, action: RobotAction) {
  const page = await session.getPage();
  const state = () => session.call<RobotState>("robot");
  /** Text of the site's open modal dialogs (they block every button behind them). */
  const dialogs = () =>
    page.evaluate(() =>
      Array.from(document.querySelectorAll(".ReactModal__Content"))
        .map((m) => (m as HTMLElement).innerText.replace(/\s+/g, " ").trim())
        .filter(Boolean),
    );
  const click = async (selector: string) => {
    const open = await dialogs();
    if (open.length) throw new Error(`A dialog is open in the editor and blocks the buttons: "${open.join(" | ")}". Ask the user to handle or close it, or use the screenshot tool.`);
    const button = page.locator(selector).first();
    if (!(await button.isVisible())) throw new Error(`Editor button not found (${selector}); the site layout may have changed`);
    await button.click({ timeout: 5000 });
  };

  switch (action.kind) {
    case "connect": {
      if ((await state()).connected) return { connected: true, note: "Already connected" };
      await page.bringToFront();
      // The BLE button is transparent and stacked under the link icon until the menu is expanded.
      const collapsed = await page
        .locator(SELECTORS.ble)
        .first()
        .evaluate((el) => getComputedStyle(el).opacity === "0");
      if (collapsed) {
        await click(SELECTORS.connectMenu);
        await page.waitForTimeout(600); // slide-out animation
      }
      const picker = await autoPickDevice(page, session, action.via);
      try {
        // A real (trusted) click: Web Bluetooth/Serial only open the device chooser on a user gesture.
        await click(SELECTORS[action.via]);
        const deadline = Date.now() + action.timeoutSeconds * 1000;
        while (Date.now() < deadline) {
          const s = await state();
          if (s.connected) return { connected: true, firmware: s.firmware, device: picker.picked() ?? (action.via === "usb" ? "USB" : undefined) };
          await page.waitForTimeout(1000);
        }
      } finally {
        await picker.dispose();
      }
      const s = await state();
      const firstUsb = action.via === "usb" && picker.grantedPorts.length === 0;
      return {
        connected: false,
        note: `Not connected after ${action.timeoutSeconds}s. ${
          firstUsb
            ? "This site has no USB permission for the robot yet: the user must pick the robot's port once in the chooser under the address bar of the Vinci browser window; later connects reuse it."
            : action.via === "ble"
              ? "No Bluetooth device named VinciBot answered: check the robot is on, nearby and not connected elsewhere, and that the computer's Bluetooth is on."
              : "The robot's USB port did not open: check the cable and that no other program or tab uses the robot."
        } Then call connect_robot again.`,
        openModals: s.openModals,
        alerts: s.alerts,
      };
    }
    case "upload": {
      const before = await state();
      if (!before.connected) throw new Error("Robot is not connected; call connect_robot first");
      await click(SELECTORS.upload);
      // Report what the editor shows while uploading; stop once it settles.
      const seenModals = new Set<string>();
      const seenAlerts = new Set<string>();
      const deadline = Date.now() + UPLOAD_WATCH_MS;
      let quietSince = Date.now();
      while (Date.now() < deadline) {
        await page.waitForTimeout(500);
        const s = await state();
        const busy = s.openModals.length > 0;
        s.openModals.forEach((m) => seenModals.add(m));
        s.alerts.forEach((a) => seenAlerts.add(a));
        if (busy) quietSince = Date.now();
        else if (Date.now() - quietSince > 3000 && (seenModals.size || seenAlerts.size)) break;
      }
      const after = await state();
      return {
        connected: after.connected,
        modalsShown: [...seenModals],
        alertsShown: [...seenAlerts],
        stillOpen: after.openModals,
        note: "Use the screenshot tool if the result is unclear.",
      };
    }
    case "start":
    case "stop":
      await click(SELECTORS[action.kind]);
      await page.waitForTimeout(800);
      return { clicked: action.kind, robot: await state(), dialogs: await dialogs() };
  }
}
