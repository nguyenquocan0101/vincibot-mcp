// Records the README demo: a real MCP client drives the server over stdio while a
// throwaway Chromium (separate profile, headless) is screencast to video.
// Usage: npm run build && npm run demo   (needs ffmpeg on PATH)
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, type Page } from "playwright-core";

const OUT = path.resolve("docs/assets");
const PORT = 9333;
const VIEW = { width: 1280, height: 800 };
const work = mkdtempSync(path.join(os.tmpdir(), "vincibot-demo-"));
const framesDir = path.join(work, "frames");
mkdirSync(framesDir);
mkdirSync(OUT, { recursive: true });

const context = await chromium.launchPersistentContext(path.join(work, "profile"), {
  channel: process.env.DEMO_BROWSER_CHANNEL ?? "chrome",
  headless: true,
  viewport: VIEW,
  args: [`--remote-debugging-port=${PORT}`],
});
// tsx (keepNames) wraps nested functions in __name(), which the page lacks.
await context.addInitScript("window.__name = (f) => f");
const page = context.pages()[0] ?? (await context.newPage());
await page.goto("https://vinci.matatastudio.com/", { waitUntil: "domcontentloaded" });

// Screencast every painted frame with its timestamp.
const frames: { file: string; t: number }[] = [];
const cdp = await context.newCDPSession(page);
cdp.on("Page.screencastFrame", async ({ data, metadata, sessionId }) => {
  const file = path.join(framesDir, `${String(frames.length).padStart(5, "0")}.jpg`);
  writeFileSync(file, Buffer.from(data, "base64"));
  frames.push({ file, t: metadata.timestamp ?? Date.now() / 1000 });
  await cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
});

const logo = `data:image/svg+xml;base64,${readFileSync(path.join(OUT, "logo.svg")).toString("base64")}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Caption bar + tool-call card drawn on top of the editor (pointer-events: none). */
async function overlay(p: Page, o: { title?: string; caption?: string; call?: string; result?: string; ok?: boolean }) {
  await p.evaluate(
    ({ o, logo }) => {
      document.getElementById("__demo")?.remove();
      const root = document.createElement("div");
      root.id = "__demo";
      root.style.cssText = "position:fixed;inset:0;z-index:2147483647;pointer-events:none;font-family:Segoe UI,Helvetica,Arial,sans-serif";
      const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
      if (o.title) {
        root.innerHTML = `<div style="position:absolute;inset:0;background:linear-gradient(135deg,#1b1f3b,#3a2a7a);display:flex;flex-direction:column;align-items:center;justify-content:center;color:#fff;gap:18px">
          <img src="${logo}" style="width:150px;height:150px"/>
          <div style="font-size:52px;font-weight:700;letter-spacing:-1px">${esc(o.title)}</div>
          <div style="font-size:24px;opacity:.85;max-width:900px;text-align:center">${esc(o.caption ?? "")}</div></div>`;
      } else {
        const card = o.call
          ? `<div style="position:absolute;right:24px;bottom:110px;width:470px;background:#11152bee;color:#e8ecff;border-radius:14px;padding:14px 18px;box-shadow:0 10px 30px #0006;font:15px/1.45 Consolas,monospace">
              <div style="color:#8fa2ff;font:600 13px Segoe UI,sans-serif;letter-spacing:.06em;margin-bottom:6px">CLAUDE → MCP TOOL CALL</div>
              <div style="white-space:pre-wrap">${esc(o.call)}</div>
              ${o.result ? `<div style="margin-top:10px;padding-top:10px;border-top:1px solid #ffffff22;white-space:pre-wrap;color:${o.ok === false ? "#ff8a8a" : "#5cf2c4"}">${esc(o.result)}</div>` : ""}
            </div>`
          : "";
        root.innerHTML = `${card}<div style="position:absolute;left:50%;bottom:28px;transform:translateX(-50%);background:#000c;color:#fff;font-size:24px;padding:12px 26px;border-radius:12px;max-width:1100px;text-align:center">${esc(o.caption ?? "")}</div>`;
      }
      document.body.appendChild(root);
    },
    { o, logo },
  );
}

const client = new Client({ name: "demo", version: "0.0.0" });
type Result = { content: Array<{ type: string; text?: string }>; isError?: boolean };
const text = (r: Result) => r.content.map((c) => c.text ?? "").join("");

try {
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 85, maxWidth: VIEW.width, maxHeight: VIEW.height });
  await overlay(page, { title: "vincibot-mcp", caption: "Claude writes, checks and saves VinciBot block programs in the browser you already have open" });
  await sleep(3500);

  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["dist/index.js"],
      env: { ...(process.env as Record<string, string>), VINCI_CDP_URL: `http://127.0.0.1:${PORT}` },
      stderr: "inherit",
    }),
  );
  const call = async (name: string, args: Record<string, unknown> = {}) =>
    (await client.callTool({ name, arguments: args })) as Result;

  const scene = async (caption: string, callText: string, fn: () => Promise<{ result: string; ok?: boolean }>, hold = 3200) => {
    await overlay(page, { caption, call: callText });
    await sleep(900);
    const { result, ok } = await fn();
    await overlay(page, { caption, call: callText, result, ok });
    await sleep(hold);
  };

  await scene("Claude attaches to the open browser and finds the editor", "status()", async () => {
    const s = JSON.parse(text(await call("status")));
    return { result: `ready: ${s.ready} · scripts: ${s.scripts ?? 0}` };
  });

  await scene("It learns every block the editor offers", "list_blocks()", async () => {
    const idx = text(await call("list_blocks"));
    const cats = idx.split("\n").filter((l) => /^\S.*:$/.test(l)).length;
    const blocks = idx.split("\n").filter((l) => l.startsWith("  ")).length;
    return { result: `${blocks} blocks in ${cats} categories` };
  });

  await scene(
    "Bad input is rejected before the editor is touched",
    `add_script([
  { op: "matatacarMotion_movePosition",
    args: { DIRECTION: "up" } }
])`,
    async () => ({ result: text(await call("add_script", { script: [{ op: "matatacarMotion_movePosition", args: { DIRECTION: "up" } }] })), ok: false }),
    3800,
  );

  const square = [
    { op: "matatacarEvents_whenRobotStart" },
    { op: "data_setvariableto", args: { VARIABLE: "laps", VALUE: 0 } },
    {
      op: "control_repeat",
      args: {
        TIMES: 4,
        SUBSTACK: [
          { op: "matatacarMotion_movePosition", args: { DIRECTION: "forward", VALUE: 20 } },
          { op: "matatacarMotion_moveAngle", args: { DIRECTION: "left", VALUE: 90 } },
          { op: "matatacarLight_rgbLedAllSet", args: { COLOR: "#00ff00" } },
          { op: "data_changevariableby", args: { VARIABLE: "laps", VALUE: 1 } },
        ],
      },
    },
    { op: "matatacarPerformance_doDance" },
  ];
  await scene(
    '"Drive a 20 cm square, flash green at each corner, then dance"',
    `set_project([[
  whenRobotStart, set laps to 0,
  repeat 4 { move forward 20, turn left 90,
             LEDs #00ff00, change laps by 1 },
  doDance ]])`,
    async () => {
      const r = JSON.parse(text(await call("set_project", { scripts: [square] })));
      return { result: `1 script written · ${JSON.stringify(r[0].blocks).match(/"op"/g)!.length} blocks` };
    },
    4200,
  );

  await scene(
    '"And stop when something is closer than 10 cm"',
    `add_script([
  whenObstacleDetected,
  if obstacle distance < 10 { stop moving }
  else { say } ])`,
    async () => {
      await call("add_script", {
        x: 520,
        y: 60,
        script: [
          { op: "matatacarEvents_whenObstacleDetected" },
          {
            op: "control_if_else",
            args: {
              CONDITION: { op: "operator_lt", args: { OPERAND1: { op: "matatacarSensors_getObstacleDistance" }, OPERAND2: 10 } },
              SUBSTACK: [{ op: "matatacarMotion_motionStopMoving" }],
              SUBSTACK2: [{ op: "matatacarSound_say", args: {} }],
            },
          },
        ],
      });
      return { result: "script added with id" };
    },
    4000,
  );

  await scene("It reads the program back to check its work", "get_project()", async () => {
    const p = JSON.parse(text(await call("get_project")));
    return { result: `${p.scripts.length} scripts · variables: ${p.variables.map((v: { name: string }) => v.name).join(", ")}` };
  });

  await overlay(page, {});
  await page.screenshot({ path: path.join(OUT, "editor.png") });

  await scene("…and saves it as a .sb3 file you can open anywhere", 'save_sb3({ path: "square.sb3" })', async () => {
    const r = JSON.parse(text(await call("save_sb3", { path: path.join(work, "square.sb3"), overwrite: true })));
    return { result: `saved square.sb3 · ${r.bytes} bytes` };
  });

  await scene(
    "With a VinciBot nearby: connect_robot, then upload_program",
    "connect_robot({ via: \"ble\" })\nupload_program()",
    async () => ({ result: "you pick the robot in the browser's device chooser" }),
    3500,
  );

  await overlay(page, { title: "vincibot-mcp", caption: "github.com/nguyenquocan0101/vincibot-mcp" });
  await sleep(3000);
  await cdp.send("Page.stopScreencast");
} finally {
  await client.close().catch(() => {});
  await context.close();
}

// Frames arrive only when the page repaints: give each one its real on-screen duration.
const list = frames
  .map((f, i) => {
    const next = frames[i + 1]?.t ?? f.t + 1;
    return `file '${f.file.replace(/\\/g, "/")}'\nduration ${Math.max(0.02, next - f.t).toFixed(3)}`;
  })
  .join("\n");
const listFile = path.join(work, "frames.txt");
writeFileSync(listFile, `${list}\nfile '${frames.at(-1)!.file.replace(/\\/g, "/")}'\n`);

const mp4 = path.join(OUT, "demo.mp4");
const gif = path.join(OUT, "demo.gif");
execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", listFile, "-vf", "fps=30,format=yuv420p", "-c:v", "libx264", "-crf", "23", "-movflags", "+faststart", mp4]);
execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", mp4, "-vf", "fps=8,scale=880:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer", gif]);
rmSync(work, { recursive: true, force: true });
console.log(`demo written: ${mp4}, ${gif}, ${path.join(OUT, "editor.png")}`);
