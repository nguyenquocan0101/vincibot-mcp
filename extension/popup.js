const $ = (id) => document.getElementById(id);
const EDITOR_URL = "https://vinci.matatastudio.com/";

// [dot class, status, hint (HTML)] per state of the connection to the MCP server.
const SOCKET_TEXT = {
  connected: ["on", "Connected", ""],
  connecting: ["wait", "Looking for the server…", ""],
  disconnected: ["off", "Not running", "Start your agent with <code>VINCI_BROWSER=extension</code>"],
};

async function refresh() {
  const s = await chrome.runtime.sendMessage({ to: "background", kind: "popup-status" }).catch(() => null);
  if (!s) return;
  const [cls, text, hint] = SOCKET_TEXT[s.socket] ?? SOCKET_TEXT.disconnected;
  $("server-dot").className = `dot ${cls}`;
  $("server-text").textContent = text;
  const detail = s.socket === "connected" ? `Port ${s.port}` : hint;
  $("server-hint").innerHTML = detail;
  $("server-hint").hidden = !detail;
  $("tab-dot").className = `dot ${s.tab ? "on" : ""}`;
  $("tab-text").textContent = s.tab ? s.tab.title || s.tab.url : "Not in use";
  $("tab-text").title = s.tab ? s.tab.url : "";
  if (document.activeElement !== $("port")) $("port").value = s.port;
  $("version").textContent = `v${s.version}`;
}

$("open").addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ url: EDITOR_URL + "*" });
  if (tab) {
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url: EDITOR_URL });
  }
  window.close();
});

// Popup links (mailto: especially) do not navigate on their own: open them as tabs.
for (const link of document.querySelectorAll("a[data-open]")) {
  link.addEventListener("click", (event) => {
    event.preventDefault();
    chrome.tabs.create({ url: link.href });
    window.close();
  });
}

$("reconnect").addEventListener("click", () => {
  chrome.runtime.sendMessage({ to: "background", kind: "popup-reconnect" });
  setTimeout(refresh, 600);
});

$("save").addEventListener("click", async () => {
  const port = Number($("port").value);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    $("port").focus();
    return;
  }
  await chrome.storage.local.set({ port });
  setTimeout(refresh, 600);
});

refresh();
setInterval(refresh, 1500);
