import { chromium, type BrowserContext, type Page } from "playwright";
import os from "node:os";
import path from "node:path";
import { installHelper } from "./page-helper.js";

export const VINCI_URL = process.env.VINCI_URL ?? "https://vinci.matatastudio.com/";

const READY_TIMEOUT_MS = 45_000;

function defaultProfileDir(): string {
  const base = process.env.LOCALAPPDATA ?? path.join(os.homedir(), ".cache");
  return path.join(base, "vincibot-mcp", "profile");
}

/**
 * Owns the browser that shows the Vinci editor. Launches lazily on first use and
 * relaunches if the user closed the window. Two modes:
 * - default: Playwright persistent Chromium (headed) with its own profile dir, so
 *   sign-in and device permissions survive restarts;
 * - VINCI_CDP_URL: attach to the user's own Chrome started with
 *   --remote-debugging-port, for when the device chooser must come from real Chrome.
 */
export class VinciSession {
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private starting: Promise<Page> | null = null;

  async getPage(): Promise<Page> {
    if (this.page && !this.page.isClosed()) {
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

  async close(): Promise<void> {
    const ctx = this.context;
    this.context = null;
    this.page = null;
    if (ctx && !process.env.VINCI_CDP_URL) await ctx.close().catch(() => {});
  }

  private async start(): Promise<Page> {
    const context = await this.openContext();
    this.context = context;
    context.on("close", () => {
      if (this.context === context) {
        this.context = null;
        this.page = null;
      }
    });

    let page = context.pages().find((p) => p.url().startsWith(VINCI_URL));
    if (!page) {
      page = context.pages().find((p) => p.url() === "about:blank") ?? (await context.newPage());
      await page.goto(VINCI_URL, { waitUntil: "domcontentloaded" });
    }
    page.on("close", () => {
      if (this.page === page) this.page = null;
    });
    this.page = page;
    await this.ensureHelper(page);
    return page;
  }

  private async openContext(): Promise<BrowserContext> {
    const cdp = process.env.VINCI_CDP_URL;
    if (cdp) {
      const browser = await chromium.connectOverCDP(cdp);
      return browser.contexts()[0] ?? (await browser.newContext());
    }
    const options = {
      headless: false,
      viewport: null,
      args: ["--enable-experimental-web-platform-features"],
    };
    const profileDir = process.env.VINCI_PROFILE_DIR ?? defaultProfileDir();
    try {
      // Prefer the installed Google Chrome: its Bluetooth/Serial device chooser is the real one.
      return await chromium.launchPersistentContext(profileDir, { ...options, channel: "chrome" });
    } catch {
      return await chromium.launchPersistentContext(profileDir, options);
    }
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
