import { WebSocketServer, type WebSocket } from "ws";
import type { IncomingMessage } from "node:http";
import type { CdpTransport } from "./editor-page.js";

/** The companion extension's ID, fixed by the public `key` in extension/manifest.json. */
export const EXTENSION_ID = "ejjblemhmcpjeoaehijbeagdmgjgnboe";
export const EXTENSION_PORT = Number(process.env.VINCI_EXTENSION_PORT ?? 47821);
const REQUEST_TIMEOUT_MS = 60_000;

export interface ExtensionHello {
  version: string;
  browser: string;
}

export interface AttachedTab {
  url: string;
  title: string;
}

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };

/**
 * Loopback WebSocket server the browser extension connects to (extension mode). It accepts only
 * the companion extension (checked by the Origin header the browser sets), keeps one connection,
 * and relays DevTools protocol commands for the one Vinci tab the extension attaches to.
 */
export class ExtensionBridge {
  private server: WebSocketServer | null = null;
  private socket: WebSocket | null = null;
  private hello: ExtensionHello | null = null;
  private helloWaiters: Array<(h: ExtensionHello) => void> = [];
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private listeners = new Set<(method: string, params: any) => void>();
  private tab: { closed: boolean; closeHandlers: Array<(reason: string) => void> } | null = null;
  private pingTimer: NodeJS.Timeout | null = null;

  /** Start listening (idempotent). Fails clearly when another server already holds the port. */
  async start(): Promise<void> {
    if (this.server) return;
    const allowed = new Set([`chrome-extension://${EXTENSION_ID}`, ...(process.env.VINCI_EXTENSION_ORIGIN ? [process.env.VINCI_EXTENSION_ORIGIN] : [])]);
    const server = new WebSocketServer({
      host: "127.0.0.1",
      port: EXTENSION_PORT,
      // Web pages can open loopback sockets too: only the companion extension may connect.
      verifyClient: ({ req }: { req: IncomingMessage }) => allowed.has(req.headers.origin ?? ""),
    });
    await new Promise<void>((resolve, reject) => {
      server.once("listening", () => resolve());
      server.once("error", (err: NodeJS.ErrnoException) =>
        reject(
          err.code === "EADDRINUSE"
            ? new Error(`Port ${EXTENSION_PORT} is already in use, probably by another vincibot-mcp in extension mode (only one can serve the extension). Close it, or set VINCI_EXTENSION_PORT here and the same port in the extension's popup.`)
            : err,
        ),
      );
    });
    server.on("connection", (socket) => this.adopt(socket));
    this.server = server;
    this.pingTimer = setInterval(() => this.post({ type: "ping" }), 20_000);
    this.pingTimer.unref();
  }

  get connected(): ExtensionHello | null {
    return this.socket ? this.hello : null;
  }

  /** Wait until the extension has connected and said hello. */
  waitForExtension(timeoutMs: number): Promise<ExtensionHello> {
    if (this.socket && this.hello) return Promise.resolve(this.hello);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.helloWaiters = this.helloWaiters.filter((w) => w !== done);
        reject(
          new Error(
            `The vincibot-mcp browser extension is not connected (waited ${Math.round(timeoutMs / 1000)} s on 127.0.0.1:${EXTENSION_PORT}). Install it (chrome://extensions, Developer mode, "Load unpacked" the extension folder of vincibot-mcp), make sure its popup shows the same port, and keep the browser open.`,
          ),
        );
      }, timeoutMs);
      const done = (h: ExtensionHello) => {
        clearTimeout(timer);
        resolve(h);
      };
      this.helloWaiters.push(done);
    });
  }

  /** Ask the extension to attach the debugger to the Vinci tab (opening one if needed). */
  async attach(url: string): Promise<{ tab: AttachedTab; transport: CdpTransport }> {
    const tab = (await this.request("attach", { url })) as AttachedTab;
    this.tab?.closeHandlers.forEach((h) => h("replaced"));
    const state = { closed: false, closeHandlers: [] as Array<(reason: string) => void> };
    this.tab = state;
    const transport: CdpTransport = {
      send: (method, params) => {
        if (state.closed) return Promise.reject(new Error("The extension detached from the Vinci tab; the next tool call attaches again."));
        return this.request("cdp", { method, params: params ?? {} });
      },
      on: (listener) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
      },
      focus: () => this.request("focus", {}).then(() => undefined),
      get closed() {
        return state.closed;
      },
      onClose: (handler) => state.closeHandlers.push(handler),
    };
    return { tab, transport };
  }

  async close(): Promise<void> {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.markDetached("server stopped");
    this.socket?.close();
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
    this.server = null;
  }

  private request(type: string, payload: Record<string, unknown>): Promise<any> {
    const socket = this.socket;
    if (!socket) return Promise.reject(new Error("The vincibot-mcp browser extension is not connected."));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`The browser extension did not answer "${type}" within ${REQUEST_TIMEOUT_MS / 1000} s`));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      socket.send(JSON.stringify({ id, type, ...payload }));
    });
  }

  private post(message: Record<string, unknown>) {
    if (this.socket?.readyState === 1) this.socket.send(JSON.stringify(message));
  }

  private adopt(socket: WebSocket) {
    // One extension at a time: a new connection (e.g. after the worker restarted) replaces the old.
    if (this.socket && this.socket !== socket) this.socket.close(4000, "replaced");
    this.socket = socket;
    this.hello = null;
    socket.on("message", (data) => this.onMessage(socket, data.toString()));
    socket.on("close", () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.hello = null;
      this.markDetached("the extension disconnected");
      for (const [id, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error("The browser extension disconnected"));
        this.pending.delete(id);
      }
    });
  }

  private onMessage(socket: WebSocket, raw: string) {
    let msg: any;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.type === "hello") {
      this.hello = { version: String(msg.version ?? "?"), browser: String(msg.browser ?? "browser") };
      this.helloWaiters.splice(0).forEach((w) => w(this.hello!));
      return;
    }
    if (msg.type === "event") {
      this.listeners.forEach((l) => l(msg.method, msg.params));
      return;
    }
    if (msg.type === "detached") {
      this.markDetached(String(msg.reason ?? "detached"));
      return;
    }
    if (typeof msg.id === "number") {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(String(msg.error)));
      else p.resolve(msg.result);
    }
  }

  private markDetached(reason: string) {
    const tab = this.tab;
    if (!tab || tab.closed) return;
    tab.closed = true;
    tab.closeHandlers.forEach((h) => h(reason));
  }
}
