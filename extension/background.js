// VinciBot MCP Bridge: service worker.
// The offscreen document holds the WebSocket to the local vincibot-mcp server (it outlives this
// worker's idle shutdowns); this worker does the work that needs extension APIs: attaching the
// debugger to the Vinci editor tab, relaying an allow-listed set of DevTools commands, and
// forwarding the tab's events back to the server.

const DEFAULT_PORT = 47821;
const EDITOR_ORIGIN = "https://vinci.matatastudio.com";
// Only what vincibot-mcp needs: run its helper in the editor, click buttons, take screenshots,
// reload the editor, and answer the robot's device chooser.
const ALLOWED = new Set([
  "Runtime.evaluate",
  "Page.enable",
  "Page.navigate",
  "Page.reload",
  "Page.captureScreenshot",
  "Page.bringToFront",
  "Input.dispatchMouseEvent",
  "DeviceAccess.enable",
  "DeviceAccess.disable",
  "DeviceAccess.selectPrompt",
  "DeviceAccess.cancelPrompt",
]);

const state = { tabId: null };

async function config() {
  const { port = DEFAULT_PORT } = await chrome.storage.local.get("port");
  return { port, version: chrome.runtime.getManifest().version };
}

async function attachedTab() {
  if (state.tabId === null) {
    const { tabId = null } = await chrome.storage.session.get("tabId");
    state.tabId = tabId;
  }
  return state.tabId;
}

async function setAttached(tabId) {
  state.tabId = tabId;
  await chrome.storage.session.set({ tabId });
}

function isEditor(url) {
  return typeof url === "string" && url.startsWith(EDITOR_ORIGIN + "/");
}

async function ensureOffscreen() {
  const existing = await chrome.runtime.getContexts?.({ contextTypes: ["OFFSCREEN_DOCUMENT"] }).catch(() => []);
  if (existing && existing.length) return;
  try {
    await chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: ["BLOBS"],
      justification: "Keep the connection to the local vincibot-mcp server open while the editor is in use.",
    });
  } catch (err) {
    if (!/single offscreen|already exists/i.test(String(err))) console.warn("offscreen", err);
  }
}

function toServer(message) {
  chrome.runtime.sendMessage({ to: "offscreen", message }).catch(() => {});
}

/** Attach the debugger to a Vinci editor tab, opening one if none is open. */
async function attach(url) {
  if (!isEditor(url)) throw new Error(`Refusing to attach outside ${EDITOR_ORIGIN}`);
  const current = await attachedTab();
  if (current !== null) {
    const tab = await chrome.tabs.get(current).catch(() => null);
    if (tab && isEditor(tab.url)) return { url: tab.url, title: tab.title ?? "" };
    await detach();
  }
  const tabs = await chrome.tabs.query({ url: EDITOR_ORIGIN + "/*" });
  let tab = tabs.find((t) => t.active) ?? tabs[0];
  if (!tab) {
    tab = await chrome.tabs.create({ url, active: true });
    await waitForLoad(tab.id);
    tab = await chrome.tabs.get(tab.id);
  }
  await chrome.debugger.attach({ tabId: tab.id }, "1.3").catch((err) => {
    if (!/already attached/i.test(String(err))) throw err;
  });
  await setAttached(tab.id);
  return { url: tab.url ?? url, title: tab.title ?? "" };
}

async function detach() {
  const tabId = await attachedTab();
  await setAttached(null);
  if (tabId !== null) await chrome.debugger.detach({ tabId }).catch(() => {});
}

function waitForLoad(tabId) {
  return new Promise((resolve) => {
    const done = (id, info) => {
      if (id === tabId && info.status === "complete") {
        chrome.tabs.onUpdated.removeListener(done);
        resolve();
      }
    };
    chrome.tabs.onUpdated.addListener(done);
    setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(done);
      resolve();
    }, 30_000);
  });
}

async function cdp(method, params) {
  if (!ALLOWED.has(method)) throw new Error(`${method} is not allowed by the VinciBot MCP Bridge`);
  const tabId = await attachedTab();
  if (tabId === null) throw new Error("No editor tab attached");
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab || !isEditor(tab.url)) {
    await detach();
    throw new Error("The attached tab is no longer the Vinci editor");
  }
  if (method === "Page.navigate" && !isEditor(params?.url)) throw new Error(`Navigation outside ${EDITOR_ORIGIN} is not allowed`);
  return chrome.debugger.sendCommand({ tabId }, method, params ?? {});
}

async function focus() {
  const tabId = await attachedTab();
  if (tabId === null) return;
  const tab = await chrome.tabs.update(tabId, { active: true });
  if (tab?.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true });
}

/** Requests from the server, relayed by the offscreen document. */
async function handle(request) {
  switch (request.type) {
    case "attach":
      return attach(request.url);
    case "cdp":
      return cdp(request.method, request.params);
    case "focus":
      return focus();
    default:
      throw new Error(`Unknown request ${request.type}`);
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.to !== "background") return false;
  if (msg.kind === "request") {
    handle(msg.request).then(
      (result) => sendResponse({ result: result ?? null }),
      (err) => sendResponse({ error: String(err?.message ?? err) }),
    );
    return true;
  }
  if (msg.kind === "config") {
    config().then(sendResponse);
    return true;
  }
  if (msg.kind === "socket") {
    // Offscreen reports the socket state; the popup reads it from storage.
    chrome.storage.session.set({ socket: msg.state });
    if (msg.state !== "connected") detach();
    return false;
  }
  if (msg.kind === "popup-status") {
    Promise.all([chrome.storage.session.get(["socket"]), attachedTab(), config()]).then(async ([s, tabId, cfg]) => {
      const tab = tabId === null ? null : await chrome.tabs.get(tabId).catch(() => null);
      sendResponse({ socket: s.socket ?? "disconnected", port: cfg.port, tab: tab ? { title: tab.title, url: tab.url } : null, version: chrome.runtime.getManifest().version });
    });
    return true;
  }
  if (msg.kind === "popup-reconnect") {
    ensureOffscreen().then(() => toServer({ type: "reconnect" }));
    return false;
  }
  return false;
});

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (source.tabId !== state.tabId) return;
  toServer({ type: "event", method, params });
});

chrome.debugger.onDetach.addListener(async (source, reason) => {
  if (source.tabId !== (await attachedTab())) return;
  await setAttached(null);
  // "canceled_by_user": the user closed the "started debugging this browser" bar.
  toServer({ type: "detached", reason });
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  if (tabId === (await attachedTab())) {
    await setAttached(null);
    toServer({ type: "detached", reason: "the editor tab was closed" });
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.port) toServer({ type: "reconnect" });
});

// Keep the offscreen document (and so the connection) alive across browser and worker restarts.
chrome.runtime.onStartup.addListener(ensureOffscreen);
chrome.runtime.onInstalled.addListener(() => {
  ensureOffscreen();
  chrome.alarms.create("keepalive", { periodInMinutes: 1 });
});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "keepalive") ensureOffscreen();
});
ensureOffscreen();
