import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import os from "node:os";
import path from "node:path";
import { candidateEndpoints, runningBrowsers, type Endpoint } from "./browser-discovery.js";
import { CdpEditorPage, PlaywrightEditorPage, type EditorPage } from "./editor-page.js";
import { ExtensionBridge, EXTENSION_PORT } from "./extension-bridge.js";
import { installHelper } from "./page-helper.js";

export const VINCI_URL = process.env.VINCI_URL ?? "https://vinci.matatastudio.com/";

const READY_TIMEOUT_MS = 45_000;
/** Chrome asks the user to "Allow" each new remote-debugging client; leave time to click it. */
const CONNECT_TIMEOUT_MS = 60_000;
const EXTENSION_WAIT_MS = 20_000;

/** How the server reaches the editor. */
export type BrowserMode = "attach" | "launch" | "extension";

export function browserMode(): BrowserMode {
  // A pinned DevTools endpoint always means attach (the tests rely on it never opening a browser).
  if (process.env.VINCI_CDP_URL) return "attach";
  const mode = (process.env.VINCI_BROWSER ?? "attach").toLowerCase();
  if (mode === "attach" || mode === "launch" || mode === "extension") return mode;
  throw new Error(`VINCI_BROWSER must be attach, launch or extension (got "${process.env.VINCI_BROWSER}")`);
}

const ENABLE_STEPS =
  "In that browser open chrome://inspect/#remote-debugging and turn on \"Allow remote debugging for this browser instance\" (Chrome 144 or newer; Edge: edge://inspect/#remote-debugging), then try again and click Allow if the browser asks.";
const OTHER_MODES =
  "Other ways in: set VINCI_BROWSER=launch to let the server open its own browser (no setup), or VINCI_BROWSER=extension with the vincibot-mcp browser extension (older Chrome, no remote-debugging switch).";

/**
 * Works in the Vinci editor tab, reached one of three ways (VINCI_BROWSER):
 * - attach (default): the browser the user already has open, over its DevTools endpoint;
 * - launch: a Chrome/Edge the server starts itself, with its own profile that keeps the sign-in;
 * - extension: the user's browser through the companion extension (older Chrome).
 */
export class VinciSession {
  readonly mode = browserMode();
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private bridge: ExtensionBridge | null = null;
  private page: EditorPage | null = null;
  private starting: Promise<EditorPage> | null = null;
  private browserName = "";

  async getPage(): Promise<EditorPage> {
    if (this.page && !this.page.isClosed() && this.alive()) {
      await this.ensureHelper(this.page);
      return this.page;
    }
    if (!this.starting) {
      this.starting = this.start().finally(() => {
        this.starting = null;
      });
    }
    return this.starting;
  }

  /** What we are attached to, for status output. */
  get attachedTo(): string | null {
    if (!this.alive()) return null;
    if (this.mode === "extension") return `${this.browserName} via the vincibot-mcp extension`;
    if (this.mode === "launch") return `${this.browserName} launched by vincibot-mcp`;
    return `${this.browserName} ${this.browser!.version()}`;
  }

  /** Call a method of the in-page `window.__vinci` helper. */
  async call<T>(method: string, ...args: unknown[]): Promise<T> {
    const page = await this.getPage();
    return page.evaluate<T>(
      async ([m, a]: [string, unknown[]]) => {
        const helper = (window as any).__vinci;
        if (!helper || typeof helper[m] !== "function") throw new Error(`Unknown helper method ${m}`);
        return helper[m](...a);
      },
      [method, args],
    );
  }

  /** Stop. Attach and extension modes only detach (the user's browser stays open); launch mode closes the browser it started. */
  async close(): Promise<void> {
    this.page = null;
    this.browser = null;
    const context = this.context;
    this.context = null;
    if (this.mode === "launch") await context?.close().catch(() => {});
    await this.bridge?.close().catch(() => {});
  }

  private alive(): boolean {
    if (this.mode === "attach") return !!this.browser?.isConnected();
    if (this.mode === "launch") return !!this.context;
    return !!this.bridge?.connected;
  }

  private async start(): Promise<EditorPage> {
    const page = this.mode === "extension" ? await this.startExtension() : await this.startPlaywright();
    page.onClose(() => {
      if (this.page === page) this.page = null;
    });
    this.page = page;
    await this.ensureHelper(page);
    return page;
  }

  private async startPlaywright(): Promise<EditorPage> {
    let context: BrowserContext;
    if (this.mode === "launch") {
      context = await this.launch();
    } else {
      const { browser, name } = await this.attach();
      this.browser = browser;
      this.browserName = name;
      browser.on("disconnected", () => {
        if (this.browser === browser) {
          this.browser = null;
          this.page = null;
        }
      });
      const first = browser.contexts()[0];
      if (!first) throw new Error(`Attached to ${name} but it has no open window. Open a browser window and try again.`);
      context = first;
    }
    const pages = context.pages();
    let page: Page | undefined = pages.find((p) => p.url().startsWith(VINCI_URL));
    if (!page) {
      // A freshly launched browser opens one blank tab: use it rather than adding another.
      page = this.mode === "launch" ? pages.find((p) => p.url() === "about:blank") : undefined;
      page ??= await context.newPage();
      await page.goto(VINCI_URL, { waitUntil: "domcontentloaded" });
    }
    return new PlaywrightEditorPage(page);
  }

  /** Launch mode: start Chrome (or Edge, or Playwright's Chromium) with a profile of our own, so the Vinci sign-in survives restarts. */
  private async launch(): Promise<BrowserContext> {
    const profile = process.env.VINCI_PROFILE_DIR ?? path.join(os.homedir(), ".vincibot-mcp", "browser-profile");
    const channels = process.env.VINCI_BROWSER_CHANNEL ? [process.env.VINCI_BROWSER_CHANNEL] : ["chrome", "msedge", "chromium"];
    const failures: string[] = [];
    for (const channel of channels) {
      try {
        const context = await chromium.launchPersistentContext(profile, {
          channel: channel === "chromium" ? undefined : channel,
          headless: false,
          viewport: null,
          args: ["--no-first-run", "--no-default-browser-check"],
        });
        this.context = context;
        this.browserName = channel === "msedge" ? "Edge" : channel === "chrome" ? "Chrome" : "Chromium";
        context.on("close", () => {
          if (this.context === context) {
            this.context = null;
            this.page = null;
          }
        });
        return context;
      } catch (err) {
        const message = (err as Error).message;
        if (/ProcessSingleton|user data directory is already in use|SingletonLock/i.test(message)) {
          throw new Error(`The browser profile ${profile} is already in use, probably by another vincibot-mcp in launch mode. Close that browser window (or that server), or set VINCI_PROFILE_DIR to another folder.`);
        }
        failures.push(`${channel}: ${message.split("\n")[0]}`);
      }
    }
    throw new Error(`Could not launch a browser (${failures.join("; ")}). Install Google Chrome or Microsoft Edge, or run "npx playwright-core install chromium".`);
  }

  private async startExtension(): Promise<EditorPage> {
    if (!this.bridge) {
      const bridge = new ExtensionBridge();
      await bridge.start();
      this.bridge = bridge;
    }
    const hello = await this.bridge.waitForExtension(EXTENSION_WAIT_MS);
    this.browserName = hello.browser;
    const { tab, transport } = await this.bridge.attach(VINCI_URL);
    const page = new CdpEditorPage(transport, tab.url);
    await page.init();
    return page;
  }

  private async attach(): Promise<{ browser: Browser; name: string }> {
    const pinned = process.env.VINCI_CDP_URL;
    const endpoints: Endpoint[] = pinned ? [{ browser: "Browser", url: pinned }] : await candidateEndpoints();
    const failures: string[] = [];
    for (const ep of endpoints) {
      try {
        const browser = await chromium.connectOverCDP(ep.url, { timeout: CONNECT_TIMEOUT_MS });
        return { browser, name: ep.browser };
      } catch (err) {
        failures.push(`${ep.browser} (${ep.url}): ${(err as Error).message.split("\n")[0]}`);
      }
    }

    if (pinned) throw new Error(`Could not connect to VINCI_CDP_URL=${pinned}: ${failures.join("; ")}`);
    const running = await runningBrowsers();
    const chromiumBased = running.filter((b) => b !== "Firefox");
    if (chromiumBased.length === 0) {
      throw new Error(
        (running.includes("Firefox")
          ? "Only Firefox is open; the VinciBot editor needs Chrome or Edge (Web Bluetooth). Open Chrome, then: " + ENABLE_STEPS
          : "No browser is open. Ask the user to open Chrome (or Edge). Then: " + ENABLE_STEPS) +
          " " +
          OTHER_MODES,
      );
    }
    throw new Error(`${chromiumBased.join(", ")} is open but does not accept connections yet. ${ENABLE_STEPS} ${OTHER_MODES}`);
  }

  /** Wait until the editor is usable and the helper is installed; recover once from the site's crash screen. */
  private async ensureHelper(page: EditorPage): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await page.waitForFunction(() => {
          const sb = (window as any).ScratchBlocks;
          const ws = sb?.getMainWorkspace?.();
          // The toolbox shows the robot's own blocks once the device and its project are set up.
          return !!ws?.getFlyout?.()?.getWorkspace?.()?.getTopBlocks?.(false)?.some((b: any) => String(b.type).startsWith("matatacar"));
        }, READY_TIMEOUT_MS);
        // Evaluate as source text with a `__name` shim: esbuild/tsx (keepNames) wraps nested
        // functions in __name(), which does not exist inside the page.
        await page.evaluate(`(() => { const __name = (f) => f; return (${installHelper.toString()})(); })()`);
        // A freshly opened editor sets its sprite up a moment after the toolbox appears.
        await page.waitForFunction(() => (window as any).__vinci?.status().ready, 15_000).catch(() => {
          throw new Error("Scratch VM or its robot sprite not found in the page");
        });
        return;
      } catch (err) {
        const crashed = await page.evaluate<boolean>(() => /something went wrong/i.test(document.body.innerText)).catch(() => false);
        if (attempt === 0 && crashed) {
          await page.reload();
          continue;
        }
        throw new Error(`Vinci editor did not become ready: ${(err as Error).message}`);
      }
    }
  }
}

export { EXTENSION_PORT };
