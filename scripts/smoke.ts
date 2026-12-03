// End-to-end check against the live site through the real MCP stdio server.
// Usage: npm run build && npm run smoke [-- <output-dir>]
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const outDir = process.argv[2] ?? mkdtempSync(path.join(os.tmpdir(), "vincibot-smoke-"));
const client = new Client({ name: "smoke", version: "0.0.0" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: ["dist/index.js"], env: process.env as Record<string, string>, stderr: "inherit" }));

type Result = { content: Array<{ type: string; text?: string; data?: string }>; isError?: boolean };
async function call(name: string, args: Record<string, unknown> = {}): Promise<Result> {
  const res = (await client.callTool({ name, arguments: args })) as Result;
  console.log(`- ${name}${res.isError ? " (error)" : ""}`);
  return res;
}
const text = (r: Result) => r.content.map((c) => c.text ?? "").join("");
const parsed = (r: Result) => {
  assert.ok(!r.isError, text(r));
  return JSON.parse(text(r));
};

const program = [
  [
    { op: "matatacarEvents_whenRobotStart" },
    { op: "data_setvariableto", args: { VARIABLE: "laps", VALUE: 0 } },
    {
      op: "control_repeat",
      args: {
        TIMES: 3,
        SUBSTACK: [
          { op: "matatacarMotion_movePosition", args: { DIRECTION: "forward", VALUE: 20 } },
          { op: "matatacarMotion_moveAngle", args: { DIRECTION: "left", VALUE: 90 } },
          { op: "matatacarLight_rgbLedAllSet", args: { COLOR: "#00ff00" } },
          { op: "data_changevariableby", args: { VARIABLE: "laps", VALUE: 1 } },
        ],
      },
    },
  ],
  [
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
];

try {
  const status = parsed(await call("status"));
  assert.equal(status.ready, true);

  const index = text(await call("list_blocks"));
  assert.match(index, /matatacarMotion_movePosition/);
  assert.match(text(await call("list_blocks", { category: "Motion" })), /DIRECTION: one of \[forward, backward\]/);

  const bad = await call("add_script", { script: [{ op: "matatacarMotion_movePosition", args: { DIRECTION: "up" } }] });
  assert.ok(bad.isError && /not one of/.test(text(bad)), "invalid script must be rejected");

  const added = parsed(await call("set_project", { scripts: program }));
  assert.equal(added.length, 2);

  const project = parsed(await call("get_project"));
  assert.equal(project.scripts.length, 2);
  assert.ok(project.variables.some((v: { name: string }) => v.name === "laps"));
  const first = project.scripts[0].blocks;
  assert.equal(first[2].op, "control_repeat");
  assert.equal(first[2].args.TIMES, 3);
  assert.equal(first[2].args.SUBSTACK[0].args.DIRECTION, "forward");
  assert.equal(first[2].args.SUBSTACK[0].args.POS_UNIT, "cm", "default menu value filled in");
  assert.equal(project.scripts[1].blocks[1].args.CONDITION.args.OPERAND1.op, "matatacarSensors_getObstacleDistance");

  const file = path.join(outDir, "smoke.sb3");
  parsed(await call("save_sb3", { path: file, overwrite: true }));
  assert.equal(parsed(await call("clear_project")).deletedScripts, 2);
  assert.equal(parsed(await call("get_project")).scripts.length, 0);
  const reopened = parsed(await call("open_sb3", { path: file }));
  assert.deepEqual(
    reopened.scripts.map((s: { blocks: unknown }) => s.blocks),
    project.scripts.map((s: { blocks: unknown }) => s.blocks),
    "save/open round trip",
  );

  const replaced = parsed(await call("replace_script", { id: reopened.scripts[1].id, script: [{ op: "matatacarEvents_whenRobotStart" }, { op: "matatacarPerformance_doDance" }] }));
  assert.equal(replaced.blocks[1].op, "matatacarPerformance_doDance");

  const shot = await call("screenshot");
  const image = shot.content.find((c) => c.type === "image");
  assert.ok(image?.data);
  writeFileSync(path.join(outDir, "editor.jpg"), Buffer.from(image.data, "base64"));

  const robot = parsed(await call("status")).robot;
  console.log("robot:", JSON.stringify(robot));
  if (!robot.connected) {
    // Without a robot nearby this only proves the connect flow reaches the device chooser and times out cleanly.
    const connect = parsed(await call("connect_robot", { via: "ble", timeoutSeconds: 5 }));
    assert.equal(connect.connected, false);
    const upload = await call("upload_program");
    assert.ok(upload.isError && /not connected/.test(text(upload)));
  }
  const runResult = parsed(await call("run_program"));
  console.log("run_program:", JSON.stringify(runResult.dialogs));
  const after = (await call("screenshot")).content.find((c) => c.type === "image");
  if (after?.data) writeFileSync(path.join(outDir, "after-run.jpg"), Buffer.from(after.data, "base64"));
  const stop = await call("stop_program");
  // Without a robot the start button opens a dialog; stop must then fail fast with its text, not hang.
  if (runResult.dialogs.length) assert.ok(stop.isError && /dialog is open/.test(text(stop)), text(stop));
  else assert.ok(!stop.isError, text(stop));

  // A fresh server whose first call loads a project that already has variables:
  // the catalog is read while `laps` exists, and new variables must still work.
  await client.close();
  const fresh = new Client({ name: "smoke-fresh", version: "0.0.0" });
  await fresh.connect(new StdioClientTransport({ command: process.execPath, args: ["dist/index.js"], env: process.env as Record<string, string>, stderr: "inherit" }));
  try {
    const call2 = async (name: string, args: Record<string, unknown> = {}) => {
      const r = (await fresh.callTool({ name, arguments: args })) as Result;
      console.log(`- [fresh] ${name}${r.isError ? " (error)" : ""}`);
      return parsed(r);
    };
    await call2("open_sb3", { path: file });
    const withNew = await call2("add_script", {
      script: [{ op: "matatacarEvents_whenRobotStart" }, { op: "data_setvariableto", args: { VARIABLE: "speed", VALUE: 50 } }, { op: "data_changevariableby", args: { VARIABLE: "laps", VALUE: 2 } }],
    });
    assert.equal(withNew.blocks[1].args.VARIABLE, "speed");
    const names = (await call2("get_project")).variables.map((v: { name: string }) => v.name);
    assert.ok(names.includes("speed") && names.includes("laps"), `variables: ${names}`);
  } finally {
    await fresh.close();
  }
  console.log(`\nSMOKE OK — artifacts in ${outDir}`);
} finally {
  await client.close();
}
