// VinciBot MCP Bridge: offscreen document. Keeps a WebSocket to the local vincibot-mcp server
// (ws://127.0.0.1:<port>), reconnecting with backoff, and relays its requests to the service worker.
// Offscreen documents only get chrome.runtime messaging, so the port and version come from the worker.

let socket = null;
let retry = 1000;
let timer = null;

function report(state) {
  chrome.runtime.sendMessage({ to: "background", kind: "socket", state }).catch(() => {});
}

function browserName() {
  const brands = navigator.userAgentData?.brands ?? [];
  const brand = brands.find((b) => !/not.a.brand|chromium/i.test(b.brand)) ?? brands.find((b) => /chromium/i.test(b.brand));
  return brand ? `${brand.brand} ${brand.version}` : "Chromium browser";
}

async function connect() {
  clearTimeout(timer);
  if (socket && socket.readyState <= 1) return;
  const { port, version } = await chrome.runtime.sendMessage({ to: "background", kind: "config" });
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  socket = ws;
  report("connecting");
  ws.onopen = () => {
    retry = 1000;
    report("connected");
    ws.send(JSON.stringify({ type: "hello", version, browser: browserName() }));
  };
  ws.onmessage = async (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    if (msg.type === "ping" || typeof msg.id !== "number") return;
    const { id, ...request } = msg;
    const reply = await chrome.runtime
      .sendMessage({ to: "background", kind: "request", request })
      .catch((err) => ({ error: String(err?.message ?? err) }));
    if (ws.readyState === 1) ws.send(JSON.stringify({ id, ...(reply ?? { error: "No answer from the extension" }) }));
  };
  ws.onclose = () => {
    if (socket !== ws) return;
    socket = null;
    report("disconnected");
    // The server is not running yet (or stopped): try again, backing off up to 10 s.
    timer = setTimeout(connect, retry);
    retry = Math.min(retry * 2, 10_000);
  };
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.to !== "offscreen") return false;
  const m = msg.message;
  if (m.type === "reconnect") {
    retry = 1000;
    if (socket) socket.close();
    else connect();
    return false;
  }
  if (socket?.readyState === 1) socket.send(JSON.stringify(m));
  return false;
});

connect();
