import { chromium, type Browser, type Page } from "playwright";
import { candidateEndpoints, runningBrowsers, type Endpoint } from "./browser-discovery.js";
import { installHelper } from "./page-helper.js";

export const VINCI_URL = process.env.VINCI_URL ?? "https://vinci.matatastudio.com/";

const READY_TIMEOUT_MS = 45_000;
/** Chrome asks the user to "Allow" each new remote-debugging client; leave time to click it. */
const CONNECT_TIMEOUT_MS = 60_000;

const ENABLE_STEPS =
  "In that browser open chrome://inspect/#remote-debugging and turn on \"Allow remote debugging for this browser instance\" (Chrome 144 or newer; Edge: edge://inspect/#remote-debugging), then try again and click Allow if the browser asks.";

/**
 * Attaches to a browser the user already has open (never launches one) and works in
 * its Vinci tab, opening one if needed. Set VINCI_CDP_URL to pin a specific endpoint.
 */
export class VinciSession {
  private browser: Browser | null = null;
  private page: Page | null = null;
  private starting: Promise<Page> | null = null;
  private browserName = "";

  async getPage(): Promise<Page> {
    if (this.page && !this.page.isClosed() && this.browser?.isConnected()) {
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

  /** Which browser we are attached to, for status output. */
  get attachedTo(): string | null {
    return this.browser?.isConnected() ? `${this.browserName} ${this.browser.version()}` : null;
  }

  /** Call a method of the in-page `window.__vinci` helper. */
  async call<T>(method: string, ...args: unknown[]): Promise<T> {
    const page = await this.getPage();
    return page.evaluate(
      async ([m, a]) => {
        const helper = (window as any).__vinci;
        if (!helper || typeof helper[m] !== "function") throw new Error(`Unknown helper method ${m}`);
        return helper[m](...a);
      },
      [method, args] as [string, unknown[]],
    ) as Promise<T>;
  }

  /** Drop our connection. The user's browser and tabs stay open: we only detach. */
  async close(): Promise<void> {
    this.page = null;
    this.browser = null;
  }

  private async start(): Promise<Page> {
    const { browser, name } = await this.attach();
    this.browser = browser;
    this.browserName = name;
    browser.on("disconnected", () => {
      if (this.browser === browser) {
        this.browser = null;
        this.page = null;
      }
    });

    const pages = browser.contexts().flatMap((c) => c.pages());
    let page = pages.find((p) => p.url().startsWith(VINCI_URL));
    if (!page) {
      const context = browser.contexts()[0];
      if (!context) throw new Error(`Attached to ${name} but it has no open window. Open a browser window and try again.`);
      page = await context.newPage();
      await page.goto(VINCI_URL, { waitUntil: "domcontentloaded" });
    }
    page.on("close", () => {
      if (this.page === page) this.page = null;
    });
    this.page = page;
    await this.ensureHelper(page);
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
        running.includes("Firefox")
          ? "Only Firefox is open; the VinciBot editor needs Chrome or Edge (Web Bluetooth). Open Chrome, then: " + ENABLE_STEPS
          : "No browser is open. Ask the user to open Chrome (or Edge). Then: " + ENABLE_STEPS,
      );
    }
    throw new Error(`${chromiumBased.join(", ")} is open but does not accept connections yet. ${ENABLE_STEPS}`);
  }

  /** Wait until the editor is usable and the helper is installed; recover once from the site's crash screen. */
  private async ensureHelper(page: Page): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await page.waitForFunction(
          () => {
            const sb = (window as any).ScratchBlocks;
            const ws = sb?.getMainWorkspace?.();
            return !!ws?.getFlyout?.()?.getWorkspace?.()?.getTopBlocks?.(false)?.length;
          },
          undefined,
          { timeout: READY_TIMEOUT_MS },
        );
        // Evaluate as source text with a `__name` shim: esbuild/tsx (keepNames) wraps nested
        // functions in __name(), which does not exist inside the page.
        await page.evaluate(`(() => { const __name = (f) => f; return (${installHelper.toString()})(); })()`);
        const ready = await page.evaluate(() => (window as any).__vinci.status().ready);
        if (ready) return;
        throw new Error("Scratch VM not found in the page");
      } catch (err) {
        const crashed = await page
          .evaluate(() => /something went wrong/i.test(document.body.innerText))
          .catch(() => false);
        if (attempt === 0 && crashed) {
          await page.reload({ waitUntil: "domcontentloaded" });
          continue;
        }
        throw new Error(`Vinci editor did not become ready: ${(err as Error).message}`);
      }
    }
  }
}
