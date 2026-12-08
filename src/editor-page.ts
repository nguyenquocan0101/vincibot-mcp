import type { CDPSession, Page } from "playwright-core";

/** A DevTools protocol channel to the editor tab (used for the DeviceAccess domain). */
export interface CdpChannel {
  send(method: string, params?: Record<string, unknown>): Promise<any>;
  on(event: string, handler: (params: any) => void): void;
  off(event: string, handler: (params: any) => void): void;
  close(): Promise<void>;
}

/**
 * The few things the server does with the editor tab. Implemented over Playwright (attach and
 * launch modes) and over raw DevTools protocol messages (extension mode, where the browser
 * extension relays them), so the rest of the server does not care how the tab is reached.
 */
export interface EditorPage {
  url(): string;
  isClosed(): boolean;
  /** Run a function (or an expression string) in the page and return its JSON-able result. */
  evaluate<T = unknown>(fn: string | ((arg: any) => unknown), arg?: unknown): Promise<T>;
  /** Resolve once `fn` returns a truthy value in the page. */
  waitForFunction(fn: () => unknown, timeoutMs: number): Promise<void>;
  goto(url: string): Promise<void>;
  reload(): Promise<void>;
  screenshotJpeg(quality: number): Promise<Buffer>;
  bringToFront(): Promise<void>;
  isVisible(selector: string): Promise<boolean>;
  /** A real (trusted) click: Web Bluetooth/Serial open their device chooser only on a user gesture. */
  click(selector: string): Promise<void>;
  cdp(): Promise<CdpChannel>;
  /** Call `handler` on the next main-frame navigation. */
  onceNavigated(handler: () => void): void;
  onClose(handler: () => void): void;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Source text for evaluating `fn(arg)` in the page. tsx/esbuild (keepNames) wraps nested functions in __name(), which the page lacks. */
export function evaluationSource(fn: string | ((arg: any) => unknown), arg?: unknown): string {
  if (typeof fn === "string") return fn;
  return `(() => { const __name = (f) => f; return (${fn.toString()})(${arg === undefined ? "" : JSON.stringify(arg)}); })()`;
}

export class PlaywrightEditorPage implements EditorPage {
  constructor(readonly page: Page) {}

  url() {
    return this.page.url();
  }
  isClosed() {
    return this.page.isClosed();
  }
  evaluate<T>(fn: string | ((arg: any) => unknown), arg?: unknown): Promise<T> {
    return (typeof fn === "string" ? this.page.evaluate(fn) : this.page.evaluate(fn as (a: unknown) => unknown, arg)) as Promise<T>;
  }
  async waitForFunction(fn: () => unknown, timeoutMs: number) {
    await this.page.waitForFunction(fn, undefined, { timeout: timeoutMs });
  }
  async goto(url: string) {
    await this.page.goto(url, { waitUntil: "domcontentloaded" });
  }
  async reload() {
    await this.page.reload({ waitUntil: "domcontentloaded" });
  }
  screenshotJpeg(quality: number) {
    return this.page.screenshot({ type: "jpeg", quality });
  }
  bringToFront() {
    return this.page.bringToFront();
  }
  isVisible(selector: string) {
    return this.page.locator(selector).first().isVisible();
  }
  async click(selector: string) {
    await this.page.locator(selector).first().click({ timeout: 5000 });
  }
  async cdp(): Promise<CdpChannel> {
    const session: CDPSession = await this.page.context().newCDPSession(this.page);
    return {
      send: (method, params) => session.send(method as any, params as any),
      on: (event, handler) => session.on(event as any, handler),
      off: (event, handler) => session.off(event as any, handler),
      close: () => session.detach().catch(() => {}),
    };
  }
  onceNavigated(handler: () => void) {
    this.page.once("framenavigated", (frame) => {
      if (frame === this.page.mainFrame()) handler();
    });
  }
  onClose(handler: () => void) {
    this.page.on("close", handler);
  }
}

/** Sends DevTools protocol commands to one tab and delivers its events. */
export interface CdpTransport {
  send(method: string, params?: Record<string, unknown>): Promise<any>;
  on(listener: (method: string, params: any) => void): () => void;
  /** Bring the tab and its window to the front (outside the protocol). */
  focus(): Promise<void>;
  readonly closed: boolean;
  onClose(handler: (reason: string) => void): void;
}

/** EditorPage over raw DevTools protocol messages, for a tab reached through the browser extension. */
export class CdpEditorPage implements EditorPage {
  private currentUrl: string;
  private navigated: Array<() => void> = [];

  constructor(
    private readonly transport: CdpTransport,
    url: string,
  ) {
    this.currentUrl = url;
    transport.on((method, params) => {
      if (method === "Page.frameNavigated" && !params?.frame?.parentId) {
        this.currentUrl = params.frame.url;
        const handlers = this.navigated.splice(0);
        handlers.forEach((h) => h());
      }
    });
  }

  /** Enable the events this page relies on. */
  async init() {
    await this.transport.send("Page.enable");
  }

  url() {
    return this.currentUrl;
  }
  isClosed() {
    return this.transport.closed;
  }

  async evaluate<T>(fn: string | ((arg: any) => unknown), arg?: unknown): Promise<T> {
    const res = await this.transport.send("Runtime.evaluate", {
      expression: evaluationSource(fn, arg),
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (res.exceptionDetails) {
      const d = res.exceptionDetails;
      throw new Error(d.exception?.description?.split("\n")[0] ?? d.text ?? "Evaluation failed in the page");
    }
    return res.result?.value as T;
  }

  async waitForFunction(fn: () => unknown, timeoutMs: number) {
    const deadline = Date.now() + timeoutMs;
    let last: unknown;
    while (Date.now() < deadline) {
      try {
        if (await this.evaluate(fn)) return;
      } catch (err) {
        last = err; // the page may be navigating
      }
      await sleep(250);
    }
    throw new Error(`Timed out after ${timeoutMs} ms waiting for the editor${last ? ` (${(last as Error).message})` : ""}`);
  }

  async goto(url: string) {
    await this.transport.send("Page.navigate", { url });
    await this.waitForLoad();
  }
  async reload() {
    await this.transport.send("Page.reload", {});
    await this.waitForLoad();
  }
  private async waitForLoad() {
    await sleep(500);
    await this.waitForFunction(() => document.readyState !== "loading", 30_000);
  }

  async screenshotJpeg(quality: number) {
    const res = await this.transport.send("Page.captureScreenshot", { format: "jpeg", quality });
    return Buffer.from(res.data, "base64");
  }
  bringToFront() {
    return this.transport.focus();
  }

  isVisible(selector: string) {
    return this.evaluate<boolean>((sel: string) => {
      const el = document.querySelector(sel) as HTMLElement | null;
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && style.visibility !== "hidden" && style.display !== "none";
    }, selector);
  }

  async click(selector: string) {
    const box = await this.evaluate<{ x: number; y: number } | null>((sel: string) => {
      const el = document.querySelector(sel) as HTMLElement | null;
      if (!el) return null;
      el.scrollIntoView({ block: "center", inline: "center" });
      const r = el.getBoundingClientRect();
      return r.width && r.height ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
    }, selector);
    if (!box) throw new Error(`Element not found or not visible: ${selector}`);
    const at = { x: box.x, y: box.y, button: "left", clickCount: 1 };
    await this.transport.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.y });
    await this.transport.send("Input.dispatchMouseEvent", { type: "mousePressed", ...at });
    await this.transport.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at });
  }

  async cdp(): Promise<CdpChannel> {
    const handlers = new Map<string, Set<(p: any) => void>>();
    const unsubscribe = this.transport.on((method, params) => handlers.get(method)?.forEach((h) => h(params)));
    return {
      send: (method, params) => this.transport.send(method, params),
      on: (event, handler) => {
        if (!handlers.has(event)) handlers.set(event, new Set());
        handlers.get(event)!.add(handler);
      },
      off: (event, handler) => handlers.get(event)?.delete(handler),
      close: async () => {
        handlers.clear();
        unsubscribe();
      },
    };
  }

  onceNavigated(handler: () => void) {
    this.navigated.push(handler);
  }
  onClose(handler: () => void) {
    this.transport.onClose(() => handler());
  }
}
