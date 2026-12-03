#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { mkdir, readFile, writeFile, access } from "node:fs/promises";
import path from "node:path";
import { describeBlock } from "./catalog.js";
import { Editor } from "./editor.js";
import { ScriptError, type Script } from "./script.js";
import { VinciSession } from "./session.js";
import { robotAction } from "./robot.js";

const INSTRUCTIONS = `Controls the VinciBot block editor at vinci.matatastudio.com inside the browser the user already has open (it never launches its own). If a tool reports that no browser is reachable, relay the steps it gives to the user.
Workflow: call list_blocks (no args) for the block index, list_blocks with a category for argument details, then write programs with add_script or set_project, and read them back with get_project.
A script is an array of blocks run top to bottom; a block is {"op": "<opcode>", "args": {...}}. Value args take a literal or a reporter block object; statement args (SUBSTACK, SUBSTACK2) take a nested array of blocks. Missing args use defaults.
Robot programs start with a hat block such as matatacarEvents_whenRobotStart.
To run on the robot: connect_robot (the user picks the device in the browser), then upload_program.`;

const session = new VinciSession();
const editor = new Editor(session);
const server = new McpServer({ name: "vincibot", version: "0.1.0" }, { instructions: INSTRUCTIONS });

const blockSchema = z
  .object({
    op: z.string().describe("Block opcode from list_blocks, e.g. matatacarMotion_movePosition"),
    args: z.record(z.string(), z.any()).optional().describe("Argument values: literal, reporter block {op,args}, or (statement args) an array of blocks"),
  })
  .passthrough();
const scriptSchema = z.array(blockSchema).min(1).describe("Blocks run top to bottom; usually starts with a hat block");

type ToolResult = { content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }>; isError?: boolean };

const json = (value: unknown): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(value, null, 2) }] });

/** Run a tool body and turn errors into tool errors Claude can act on. */
async function run(fn: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await fn();
  } catch (err) {
    const message = err instanceof ScriptError ? err.message : `Error: ${(err as Error).message}`;
    return { content: [{ type: "text", text: message }], isError: true };
  }
}

const resolvePath = (p: string) => path.resolve(process.cwd(), p);

server.registerTool(
  "status",
  {
    description:
      "Attach to the user's open browser (Chrome/Edge with remote debugging allowed), open the Vinci editor tab if needed, and report its state: browser, ready, device, project title, script count, robot connection. Errors explain what the user must do when no browser can be reached.",
    inputSchema: {},
  },
  () => run(async () => json({ ...(await session.call<object>("status")), browser: session.attachedTo })),
);

server.registerTool(
  "screenshot",
  { description: "Screenshot of the editor window, to visually check blocks or dialogs.", inputSchema: {} },
  () =>
    run(async () => {
      const page = await session.getPage();
      const data = (await page.screenshot({ type: "jpeg", quality: 70 })).toString("base64");
      return { content: [{ type: "image", data, mimeType: "image/jpeg" }] };
    }),
);

server.registerTool(
  "list_blocks",
  {
    description:
      "List available blocks. Without arguments: compact index of every opcode by category. With category (e.g. Motion, Light, Control) or opcode: full argument details (types, menu values, defaults).",
    inputSchema: {
      category: z.string().optional().describe("Category name, e.g. Events, Motion, Motor, Effect, Light, Sound, Music, Sensors, Control, Operators, Variables"),
      opcode: z.string().optional().describe("A single opcode to describe"),
    },
  },
  ({ category, opcode }) =>
    run(async () => {
      const catalog = await editor.catalog();
      if (opcode || category) {
        const blocks = catalog.blocks.filter((b) =>
          opcode ? b.opcode === opcode : b.category.toLowerCase() === category!.toLowerCase(),
        );
        if (!blocks.length) {
          const cats = [...new Set(catalog.blocks.map((b) => b.category))].join(", ");
          throw new Error(opcode ? `Unknown opcode ${opcode}` : `Unknown category ${category}. Categories: ${cats}`);
        }
        return { content: [{ type: "text", text: blocks.map(describeBlock).join("\n") }] };
      }
      const byCategory = new Map<string, string[]>();
      for (const b of catalog.blocks) {
        const list = byCategory.get(b.category) ?? [];
        list.push(`  ${b.opcode} [${b.shape}] ${b.text}`);
        byCategory.set(b.category, list);
      }
      const text = [...byCategory].map(([cat, lines]) => `${cat}:\n${lines.join("\n")}`).join("\n");
      return { content: [{ type: "text", text }] };
    }),
);

server.registerTool(
  "get_project",
  { description: "Read the open program: variables and every script (with id and position) in the script format.", inputSchema: {} },
  () => run(async () => json(await editor.project())),
);

server.registerTool(
  "add_script",
  {
    description: "Validate and add a script to the editor. Variables referenced by name are created. Returns the script as stored (with its id).",
    inputSchema: { script: scriptSchema, x: z.number().optional(), y: z.number().optional() },
  },
  ({ script, x, y }) => run(async () => json(await editor.addScript(script as Script, x, y))),
);

server.registerTool(
  "replace_script",
  {
    description: "Replace an existing script (by id from get_project) with a new one at the same position.",
    inputSchema: { id: z.string(), script: scriptSchema },
  },
  ({ id, script }) =>
    run(async () => {
      const existing = (await editor.project()).scripts.find((s) => s.id === id);
      if (!existing) throw new Error(`No script with id ${id} (call get_project for current ids)`);
      await editor.validate(script as Script);
      await editor.deleteScript(id);
      return json(await editor.addScript(script as Script, existing.x, existing.y));
    }),
);

server.registerTool(
  "delete_script",
  { description: "Delete a script by id (from get_project).", inputSchema: { id: z.string() } },
  ({ id }) =>
    run(async () => {
      await editor.deleteScript(id);
      return json({ deleted: id });
    }),
);

server.registerTool(
  "clear_project",
  { description: "Delete every script in the editor. Variables are kept.", inputSchema: {} },
  () => run(async () => json({ deletedScripts: await editor.clear() })),
);

server.registerTool(
  "set_project",
  {
    description: "Replace the whole program: validates every script first, then clears the editor and adds them in order.",
    inputSchema: { scripts: z.array(scriptSchema).min(1) },
  },
  ({ scripts }) =>
    run(async () => {
      const problems: string[] = [];
      for (const [i, s] of scripts.entries()) {
        try {
          await editor.validate(s as Script);
        } catch (e) {
          if (!(e instanceof ScriptError)) throw e;
          problems.push(...e.problems.map((p) => `scripts[${i}] ${p}`));
        }
      }
      if (problems.length) throw new ScriptError(problems);
      await editor.clear();
      const added = [];
      for (const s of scripts) added.push(await editor.addScript(s as Script));
      return json(added);
    }),
);

server.registerTool(
  "save_sb3",
  {
    description: "Save the program as a .sb3 file on this computer (opens later with open_sb3 or the site's File menu).",
    inputSchema: { path: z.string().describe("File path ending in .sb3; relative paths resolve from the server's working directory"), overwrite: z.boolean().optional() },
  },
  ({ path: p, overwrite }) =>
    run(async () => {
      if (!p.toLowerCase().endsWith(".sb3")) throw new Error("path must end with .sb3");
      const file = resolvePath(p);
      if (!overwrite && (await access(file).then(() => true, () => false))) throw new Error(`${file} exists; pass overwrite: true to replace it`);
      const base64 = await session.call<string>("saveSb3");
      await mkdir(path.dirname(file), { recursive: true });
      const bytes = Buffer.from(base64, "base64");
      await writeFile(file, bytes);
      return json({ saved: file, bytes: bytes.length });
    }),
);

server.registerTool(
  "open_sb3",
  { description: "Load a .sb3 file into the editor (replaces the current program) and return its scripts.", inputSchema: { path: z.string() } },
  ({ path: p }) =>
    run(async () => {
      const file = resolvePath(p);
      const bytes = await readFile(file);
      await session.call("loadSb3", bytes.toString("base64"));
      return json(await editor.project());
    }),
);

server.registerTool(
  "connect_robot",
  {
    description:
      "Start connecting to the VinciBot via Bluetooth or USB. The user must pick the robot in the device chooser shown in the browser window; waits up to timeoutSeconds for the connection.",
    inputSchema: { via: z.enum(["ble", "usb"]).default("ble"), timeoutSeconds: z.number().min(5).max(180).default(60) },
  },
  ({ via, timeoutSeconds }) => run(async () => json(await robotAction(session, { kind: "connect", via, timeoutSeconds }))),
);

server.registerTool(
  "upload_program",
  { description: "Upload the current program to the connected robot using the editor's upload button, and report what the editor showed.", inputSchema: {} },
  () => run(async () => json(await robotAction(session, { kind: "upload" }))),
);

server.registerTool(
  "run_program",
  { description: "Press the editor's start (play) button.", inputSchema: {} },
  () => run(async () => json(await robotAction(session, { kind: "start" }))),
);

server.registerTool(
  "stop_program",
  { description: "Press the editor's stop button.", inputSchema: {} },
  () => run(async () => json(await robotAction(session, { kind: "stop" }))),
);

const shutdown = async () => {
  await session.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.stdin.on("close", shutdown);

await server.connect(new StdioServerTransport());
console.error("vincibot MCP server running on stdio");
