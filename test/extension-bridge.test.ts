// The loopback bridge the browser extension connects to, driven by a fake extension client.
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";

process.env.VINCI_EXTENSION_PORT = "47899";
const { ExtensionBridge, EXTENSION_ID } = await import("../src/extension-bridge.js");
const { CdpEditorPage } = await import("../src/editor-page.js");

const URL = "ws://127.0.0.1:47899";
let bridge: InstanceType<typeof ExtensionBridge> | null = null;

/** A stand-in for the extension: answers attach and relays CDP commands to `onCdp`. */
function fakeExtension(onCdp: (method: string, params: any) => unknown, origin = `chrome-extension://${EXTENSION_ID}`) {
  const ws = new WebSocket(URL, { origin });
  const sent: any[] = [];
  ws.on("open", () => ws.send(JSON.stringify({ type: "hello", version: "test", browser: "Chrome 109" })));
  ws.on("message", (data) => {
    const msg = JSON.parse(data.toString());
    sent.push(msg);
    if (msg.type === "attach") ws.send(JSON.stringify({ id: msg.id, result: { url: "https://vinci.matatastudio.com/", title: "Vinci" } }));
    if (msg.type === "cdp") ws.send(JSON.stringify({ id: msg.id, result: onCdp(msg.method, msg.params) }));
  });
  return { ws, sent };
}

afterEach(async () => {
  await bridge?.close();
  bridge = null;
});

describe("ExtensionBridge", () => {
  it("accepts the companion extension, attaches and relays commands and events", async () => {
    bridge = new ExtensionBridge();
    await bridge.start();
    const calls: string[] = [];
    const ext = fakeExtension((method) => {
      calls.push(method);
      return method === "Runtime.evaluate" ? { result: { value: 42 } } : {};
    });
    const hello = await bridge.waitForExtension(5000);
    expect(hello.browser).toBe("Chrome 109");

    const { tab, transport } = await bridge.attach("https://vinci.matatastudio.com/");
    expect(tab.url).toBe("https://vinci.matatastudio.com/");
    const page = new CdpEditorPage(transport, tab.url);
    await page.init();
    expect(await page.evaluate(() => 1 + 1)).toBe(42);
    expect(calls).toEqual(["Page.enable", "Runtime.evaluate"]);

    const seen: string[] = [];
    transport.on((method) => seen.push(method));
    ext.ws.send(JSON.stringify({ type: "event", method: "DeviceAccess.deviceRequestPrompted", params: { id: "p" } }));
    await new Promise((r) => setTimeout(r, 100));
    expect(seen).toEqual(["DeviceAccess.deviceRequestPrompted"]);

    let closedWith = "";
    page.onClose(() => (closedWith = "closed"));
    ext.ws.send(JSON.stringify({ type: "detached", reason: "canceled_by_user" }));
    await new Promise((r) => setTimeout(r, 100));
    expect(closedWith).toBe("closed");
    expect(page.isClosed()).toBe(true);
    await expect(page.evaluate(() => 1)).rejects.toThrow(/detached/);
    ext.ws.close();
  });

  it("refuses connections that do not come from the companion extension", async () => {
    bridge = new ExtensionBridge();
    await bridge.start();
    const rejected = await new Promise<boolean>((resolve) => {
      const ws = new WebSocket(URL, { origin: "https://evil.example" });
      ws.on("open", () => resolve(false));
      ws.on("error", () => resolve(true));
    });
    expect(rejected).toBe(true);
    expect(bridge.connected).toBeNull();
  });

  it("explains how to install the extension when none connects", async () => {
    bridge = new ExtensionBridge();
    await bridge.start();
    await expect(bridge.waitForExtension(200)).rejects.toThrow(/Load unpacked/);
  });

  it("reports a clear error when another server holds the port", async () => {
    bridge = new ExtensionBridge();
    await bridge.start();
    const second = new ExtensionBridge();
    await expect(second.start()).rejects.toThrow(/already in use/);
  });
});

describe("CdpEditorPage", () => {
  it("clicks with trusted mouse events at the element's centre", async () => {
    const sent: Array<[string, any]> = [];
    const transport = {
      closed: false,
      send: async (method: string, params: any) => {
        sent.push([method, params]);
        return method === "Runtime.evaluate" ? { result: { value: { x: 10, y: 20 } } } : {};
      },
      on: () => () => {},
      focus: async () => {},
      onClose: () => {},
    };
    const page = new CdpEditorPage(transport, "https://vinci.matatastudio.com/");
    await page.click("#start");
    expect(sent.filter(([m]) => m === "Input.dispatchMouseEvent").map(([, p]) => p.type)).toEqual(["mouseMoved", "mousePressed", "mouseReleased"]);
    expect(sent[0][1].expression).toContain('"#start"');
  });
});
