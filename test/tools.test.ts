// Contract tests through the real MCP stdio server: the tool list, each tool's behaviour hints,
// and that every tool answers with a tool error (not a crash or a protocol error) when no
// browser is reachable. VINCI_CDP_URL points at a closed port, so no real browser is touched.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const UNREACHABLE = "http://127.0.0.1:9";

// Every tool by name, with arguments that pass its input schema.
const CALLS: Record<string, Record<string, unknown>> = {
  status: {},
  screenshot: {},
  list_blocks: {},
  get_project: {},
  add_script: { script: [{ op: "matatacarEvents_whenRobotStart" }] },
  replace_script: { id: "x", script: [{ op: "matatacarEvents_whenRobotStart" }] },
  delete_script: { id: "x" },
  clear_project: {},
  set_project: { scripts: [[{ op: "matatacarEvents_whenRobotStart" }]] },
  save_sb3: { path: "out.sb3" },
  open_sb3: { path: "project.sb3" },
  save_to_account: { title: "test", mode: "new" },
  connect_robot: { via: "usb", ask: false, timeoutSeconds: 5 },
  upload_program: {},
  run_program: {},
  stop_program: {},
};

// The behaviour hints each tool must declare, all four as explicit booleans.
const HINTS: Record<string, Record<string, boolean>> = {
  status: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  screenshot: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  list_blocks: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  get_project: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  add_script: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  replace_script: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  delete_script: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  clear_project: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  set_project: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  save_sb3: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  open_sb3: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  save_to_account: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  connect_robot: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  upload_program: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  run_program: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  stop_program: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
};

let client: Client;
let work: string;

beforeAll(async () => {
  work = mkdtempSync(path.join(os.tmpdir(), "vincibot-tools-"));
  writeFileSync(path.join(work, "project.sb3"), "not a real project");
  client = new Client({ name: "tools-test", version: "0.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [require.resolve("tsx/cli"), path.resolve("src/index.ts")],
      cwd: work,
      env: { ...(process.env as Record<string, string>), VINCI_CDP_URL: UNREACHABLE },
      stderr: "ignore",
    }),
  );
}, 60_000);

afterAll(async () => {
  await client?.close();
  rmSync(work, { recursive: true, force: true });
});

describe("tool list", () => {
  it("exposes exactly the documented tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(Object.keys(CALLS).sort());
    expect(Object.keys(HINTS).sort()).toEqual(Object.keys(CALLS).sort());
  });

  it("declares all four behaviour hints on every tool, as booleans", async () => {
    const { tools } = await client.listTools();
    for (const tool of tools) {
      const a = tool.annotations ?? {};
      for (const hint of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"] as const) {
        expect(typeof a[hint], `${tool.name}.${hint}`).toBe("boolean");
      }
      expect(a, tool.name).toMatchObject(HINTS[tool.name]);
      // A read-only tool cannot also be destructive.
      if (a.readOnlyHint) expect(a.destructiveHint, tool.name).toBe(false);
    }
  });

  it("marks the tools that overwrite programs, files, account projects or the robot as destructive", async () => {
    const { tools } = await client.listTools();
    const destructive = tools.filter((t) => t.annotations?.destructiveHint).map((t) => t.name).sort();
    expect(destructive).toEqual(["clear_project", "delete_script", "open_sb3", "replace_script", "save_sb3", "save_to_account", "set_project", "upload_program"]);
    const readOnly = tools.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name).sort();
    expect(readOnly).toEqual(["get_project", "screenshot", "status"]);
  });
});

describe("without a reachable browser", () => {
  for (const [name, args] of Object.entries(CALLS)) {
    it(`${name} returns a tool error that names the browser endpoint`, async () => {
      const result = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ text?: string }> };
      expect(result.isError, name).toBe(true);
      const text = result.content.map((c) => c.text ?? "").join("");
      // open_sb3 reads its file before it needs the browser; the others fail on the connection.
      expect(text, name).toMatch(name === "open_sb3" ? /VINCI_CDP_URL|sb3|project/i : /VINCI_CDP_URL/);
    }, 30_000);
  }

  it("save_sb3 checks the file extension before touching the browser", async () => {
    const result = (await client.callTool({ name: "save_sb3", arguments: { path: "out.txt" } })) as { isError?: boolean; content: Array<{ text?: string }> };
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/\.sb3 or \.mc/);
  });

  it("set_project rejects an empty program by its input schema", async () => {
    const result = (await client.callTool({ name: "set_project", arguments: { scripts: [] } })) as { isError?: boolean; content: Array<{ text?: string }> };
    expect(result.isError).toBe(true);
  });
});
