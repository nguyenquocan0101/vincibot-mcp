#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { mkdir, readFile, writeFile, access } from "node:fs/promises";
import path from "node:path";
import { describeBlock, EXTENSIONS, extensionOf, type BlockInfo, type Catalog } from "./catalog.js";
import { Editor } from "./editor.js";
import { ScriptError, type Script } from "./script.js";
import { VinciSession } from "./session.js";
import { robotAction } from "./robot.js";

const INSTRUCTIONS = `Controls the VinciBot block editor at vinci.matatastudio.com in a browser: by default the one the user already has open; VINCI_BROWSER=launch makes the server open its own, and VINCI_BROWSER=extension goes through the VinciBot MCP Bridge extension. If a tool reports that no browser is reachable, relay the steps it gives to the user.
Workflow: call list_blocks (no args) for the block index, list_blocks with a category for argument details, then write programs with add_script or set_project, and read them back with get_project.
A script is an array of blocks run top to bottom; a block is {"op": "<opcode>", "args": {...}}. Value args take a literal or a reporter block object; statement args (SUBSTACK, SUBSTACK2) take a nested array of blocks. Missing args use defaults.
Robot programs start with a hat block such as matatacarEvents_whenRobotStart.
Extensions (MOTOR = legoMotor, IR Remote = irc, TinyML = teachableMachine, IoT = iot, servos, sensors...) add blocks: they load automatically when a script uses their opcodes, and list_blocks with category=<extension id> loads one and shows its blocks.
My Blocks: a script starting with {"op":"procedures_definition","args":{"PROCCODE":"shoot %s","ARGUMENTS":["power"]}} defines a block; call it with {"op":"procedures_call","args":{"PROCCODE":"shoot %s","INPUTS":[80]}}; inside the definition read an argument with {"op":"argument_reporter_string_number","args":{"VALUE":"power"}} (%b arguments: argument_reporter_boolean).
open_sb3 also opens the site's .mc project files (e.g. the official tutorial programs).
To run on the robot: upload_program (it asks the user to connect the robot first when needed), or connect_robot then upload_program.`;

const session = new VinciSession();
const editor = new Editor(session);
const server = new McpServer({ name: "vincibot", version: "0.2.0" }, { instructions: INSTRUCTIONS });

const blockSchema = z
  .object({
    op: z.string().describe("Block opcode from list_blocks, e.g. matatacarMotion_movePosition"),
    args: z.record(z.string(), z.any()).optional().describe("Argument values: literal, reporter block {op,args}, or (statement args) an array of blocks"),
    comment: z.string().optional().describe("Comment shown beside this block in the editor"),
  })
  .passthrough();
const scriptSchema = z.array(blockSchema).min(1).describe("Blocks run top to bottom; usually starts with a hat block");

type ToolResult = { content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }>; isError?: boolean };

const json = (value: unknown): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(value, null, 2) }] });

/** Run a tool body and turn errors into tool errors the agent can act on. */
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
    // Reads editor state; opens the editor tab if none is open, which changes no user data.
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    description:
      "Reach the Vinci editor (attach to the user's browser, launch one, or go through the bridge extension, per VINCI_BROWSER), open the editor tab if needed, and report its state: browser and mode, ready, device, project title, script count, robot connection. Errors explain what the user must do when no browser can be reached.",
    inputSchema: {},
  },
  () => run(async () => json({ ...(await session.call<object>("status")), browser: session.attachedTo, browserMode: session.mode })),
);

server.registerTool(
  "screenshot",
  { annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true }, description: "Screenshot of the editor window, to visually check blocks or dialogs.", inputSchema: {} },
  () =>
    run(async () => {
      const page = await session.getPage();
      const data = (await page.screenshotJpeg(70)).toString("base64");
      return { content: [{ type: "image", data, mimeType: "image/jpeg" }] };
    }),
);

/**
 * Blocks of a category: an exact toolbox category name, else an extension id or exact name
 * (loaded if needed), else a case-insensitive match. So "Motor" is the built-in category
 * and "MOTOR" or "legoMotor" the MOTOR extension.
 */
async function categoryBlocks(name: string): Promise<BlockInfo[]> {
  const catalog = await editor.catalog();
  const extBlocks = async (id: string) => {
    const of = (c: Catalog) => c.blocks.filter((b) => b.opcode.startsWith(`${id}_`));
    const present = of(catalog);
    return present.length ? present : of(await editor.loadExtension(EXTENSIONS.find((e) => e.id === id)!));
  };
  const lower = name.toLowerCase();
  const exact = catalog.blocks.filter((b) => b.category === name);
  if (exact.length) return exact;
  const ext = EXTENSIONS.find((e) => e.id.toLowerCase() === lower || e.name === name);
  if (ext) return extBlocks(ext.id);
  const loose = catalog.blocks.filter((b) => b.category.toLowerCase() === lower);
  if (loose.length) return loose;
  const byName = EXTENSIONS.find((e) => e.name.toLowerCase() === lower);
  return byName ? extBlocks(byName.id) : [];
}

server.registerTool(
  "list_blocks",
  {
    // Asking for an extension's blocks loads that extension into the editor.
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    description:
      "List available blocks. Without arguments: compact index of every opcode by category, plus the extensions that can be added. With category (e.g. Motion, Light, Control, My Blocks, or an extension id such as legoMotor, which loads it) or opcode: full argument details (types, menu values, defaults).",
    inputSchema: {
      category: z
        .string()
        .optional()
        .describe(
          "Category name (Events, Motion, Motor, Effect, Light, Sound, Music, Sensors, Control, Operators, Variables, My Blocks) or an extension id/name (legoMotor, irc, teachableMachine, iot, ...)",
        ),
      opcode: z.string().optional().describe("A single opcode to describe"),
    },
  },
  ({ category, opcode }) =>
    run(async () => {
      if (opcode) {
        let catalog = await editor.catalog();
        const ext = extensionOf(opcode);
        if (ext && !catalog.blocks.some((b) => b.opcode === opcode)) catalog = await editor.loadExtension(ext);
        const block = catalog.blocks.find((b) => b.opcode === opcode);
        if (!block) throw new Error(`Unknown opcode ${opcode}`);
        return { content: [{ type: "text", text: describeBlock(block) }] };
      }
      if (category) {
        const blocks = await categoryBlocks(category);
        if (!blocks.length) {
          const cats = [...new Set((await editor.catalog()).blocks.map((b) => b.category))].join(", ");
          throw new Error(`Unknown category ${category}. Categories: ${cats}. Extensions: ${EXTENSIONS.map((e) => e.id).join(", ")}`);
        }
        return { content: [{ type: "text", text: blocks.map(describeBlock).join("\n") }] };
      }
      const [catalog, loaded] = await Promise.all([editor.catalog(), editor.loadedExtensions()]);
      const byCategory = new Map<string, string[]>();
      for (const b of catalog.blocks) {
        const list = byCategory.get(b.category) ?? [];
        list.push(`  ${b.opcode} [${b.shape}] ${b.text}`);
        byCategory.set(b.category, list);
      }
      const extensions = EXTENSIONS.map((e) => `  ${e.id} (${e.name}): ${e.description}${loaded.includes(e.id) ? " [loaded]" : ""}`);
      const text = [
        ...[...byCategory].map(([cat, lines]) => `${cat}:\n${lines.join("\n")}`),
        `Extensions (loaded automatically when a script uses their opcodes; list_blocks category=<id> loads one and lists its blocks):\n${extensions.join("\n")}`,
      ].join("\n");
      return { content: [{ type: "text", text }] };
    }),
);

server.registerTool(
  "get_project",
  { annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true }, description: "Read the open program: variables and every script (with id and position) in the script format.", inputSchema: {} },
  () => run(async () => json(await editor.project())),
);

server.registerTool(
  "add_script",
  {
    // Each call adds another script.
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    description:
      "Validate and add a script to the editor. Variables referenced by name are created and extensions whose blocks it uses are loaded. Returns the script as stored (with its id).",
    inputSchema: { script: scriptSchema, x: z.number().optional(), y: z.number().optional() },
  },
  ({ script, x, y }) =>
    run(async () => {
      const scripts = [script as Script];
      const [added] = await editor.insert(await editor.prepare(scripts), scripts, x, y);
      return json(added);
    }),
);

server.registerTool(
  "replace_script",
  {
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    description: "Replace an existing script (by id from get_project) with a new one at the same position.",
    inputSchema: { id: z.string(), script: scriptSchema },
  },
  ({ id, script }) =>
    run(async () => {
      const existing = (await editor.project()).scripts.find((s) => s.id === id);
      if (!existing) throw new Error(`No script with id ${id} (call get_project for current ids)`);
      const scripts = [script as Script];
      const prepared = await editor.prepare(scripts, [id]); // checks that calls elsewhere stay bound
      await editor.deleteScript(id, true);
      const [added] = await editor.insert(prepared, scripts, existing.x, existing.y);
      return json(added);
    }),
);

server.registerTool(
  "delete_script",
  {
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    description: "Delete a script by id (from get_project). A My Blocks definition that other scripts still call is refused.",
    inputSchema: { id: z.string() },
  },
  ({ id }) =>
    run(async () => {
      await editor.deleteScript(id);
      return json({ deleted: id });
    }),
);

server.registerTool(
  "clear_project",
  { annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true }, description: "Delete every script in the editor. Variables are kept.", inputSchema: {} },
  () => run(async () => json({ deletedScripts: await editor.clear() })),
);

server.registerTool(
  "set_project",
  {
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    description:
      "Replace the whole program: validates every script first (My Blocks may be defined in one script and called from others), then clears the editor and adds them in order.",
    inputSchema: { scripts: z.array(scriptSchema).min(1) },
  },
  ({ scripts }) =>
    run(async () => {
      const list = scripts as Script[];
      const prepared = await editor.prepare(list, "all");
      await editor.clear();
      return json(await editor.insert(prepared, list));
    }),
);

server.registerTool(
  "save_sb3",
  {
    // Can overwrite an existing file when asked to.
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    description: "Save the program as a .sb3 (or the site's .mc) file on this computer (opens later with open_sb3 or the site's File menu).",
    inputSchema: {
      path: z.string().describe("File path ending in .sb3 or .mc; relative paths resolve from the server's working directory"),
      overwrite: z.boolean().optional(),
    },
  },
  ({ path: p, overwrite }) =>
    run(async () => {
      if (!/\.(sb3|mc)$/i.test(p)) throw new Error("path must end with .sb3 or .mc");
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
  {
    // Replaces the program open in the editor.
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    description: "Load a .sb3 or .mc project file into the editor (replaces the current program and loads the extensions it uses) and return its scripts.",
    inputSchema: { path: z.string() },
  },
  ({ path: p }) =>
    run(async () => {
      const file = resolvePath(p);
      const bytes = await readFile(file);
      await session.call("loadSb3", bytes.toString("base64"));
      return json(await editor.project());
    }),
);

/** The site's own project-name rule (menu bar checkProjectName); it rejects other names silently. */
const NAME_FORBIDDEN = /[`~!@#$%^&*\-+=<>?:"{}|.,/;'\\[\]·~！@#￥%……&*——\-+={}|《》？：“”【】、；‘’，。、]/;

server.registerTool(
  "save_to_account",
  {
    // "update" overwrites an account project; "new" creates one more project on every call.
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    description:
      'Save the open program to the signed-in user\'s account on vinci.matatastudio.com ("My Projects"), using the editor\'s own Save. mode "new" (default) always creates a new project; "update" overwrites the account project the editor is linked to (status.accountProjectId), or the one given by projectId (an id returned by an earlier save). The user must be signed in in that browser.',
    inputSchema: {
      title: z.string().describe("Project name: 1-30 characters, letters, digits and spaces only (no - . , : / or other symbols)"),
      mode: z.enum(["new", "update"]).default("new"),
      projectId: z.number().int().positive().optional().describe('With mode "update": the account project to overwrite'),
    },
  },
  ({ title, mode, projectId }) =>
    run(async () => {
      const name = title.trim();
      if (!name || name.length > 30 || NAME_FORBIDDEN.test(name))
        throw new Error(`Invalid project name "${title}": the site accepts 1-30 characters without symbols such as - . , : / etc.`);
      if (projectId && mode !== "update") throw new Error('projectId is only used with mode "update"');
      return json(await session.call("saveToAccount", name, mode, projectId));
    }),
);

type Via = "ble" | "usb";

/**
 * Ask the user, through the client (MCP elicitation), whether to connect the robot now and over
 * which link. Returns the link, null when the user declines, undefined when the client cannot ask.
 */
async function askToConnect(reason: string, via: Via): Promise<Via | null | undefined> {
  if (!server.server.getClientCapabilities()?.elicitation) return undefined;
  const answer = await server.server.elicitInput({
    message: `${reason}Connect the VinciBot now? Plug it in with the USB cable or turn it on for Bluetooth; the robot is picked in the browser automatically.`,
    requestedSchema: {
      type: "object",
      properties: { via: { type: "string", title: "Connection", enum: ["usb", "ble"], enumNames: ["USB cable", "Bluetooth"], default: via } },
      required: ["via"],
    },
  });
  if (answer.action !== "accept") return null;
  return answer.content?.via === "ble" || answer.content?.via === "usb" ? answer.content.via : via;
}

/** Before an action that needs the robot: if it is not connected, ask the user and connect. Returns the connect result, or null when nothing was done. */
async function connectIfNeeded(reason: string): Promise<object | null> {
  const robot = await session.call<{ connected: boolean }>("robot");
  if (robot.connected) return null;
  const via = await askToConnect(reason, "usb");
  if (via === undefined) return null; // the client cannot ask: the action reports the missing robot itself
  if (via === null) throw new Error("The robot is not connected and the user chose not to connect it now");
  const result = (await robotAction(session, { kind: "connect", via, timeoutSeconds: 90 })) as { connected: boolean; note?: string };
  if (!result.connected) throw new Error(`Could not connect the robot: ${result.note ?? "unknown reason"}`);
  return result;
}

server.registerTool(
  "connect_robot",
  {
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    description:
      "Connect the VinciBot over USB or Bluetooth. Unless ask is false, the user is first asked (in the client) whether to connect and over which link. The robot is then picked in the browser's device chooser automatically: by name over Bluetooth, and over USB once the user has granted its port to the site (the very first USB connect still needs the user to pick the port). Waits up to timeoutSeconds.",
    inputSchema: {
      via: z.enum(["ble", "usb"]).default("usb"),
      timeoutSeconds: z.number().min(5).max(180).default(60),
      ask: z.boolean().default(true).describe("Ask the user to confirm before connecting (skipped when the client cannot ask)"),
    },
  },
  ({ via, timeoutSeconds, ask }) =>
    run(async () => {
      const robot = await session.call<{ connected: boolean }>("robot");
      if (robot.connected) return json({ connected: true, note: "Already connected" });
      let link: Via = via;
      if (ask) {
        const answer = await askToConnect("", via);
        if (answer === null) return json({ connected: false, note: "The user chose not to connect" });
        if (answer) link = answer;
      }
      return json(await robotAction(session, { kind: "connect", via: link, timeoutSeconds }));
    }),
);

server.registerTool(
  "upload_program",
  {
    // Replaces the program stored on the robot.
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    description:
      "Upload the current program to the robot using the editor's upload button, and report what the editor showed. If the robot is not connected, the user is asked whether to connect it first (when the client can ask).",
    inputSchema: {},
  },
  () =>
    run(async () => {
      const connected = await connectIfNeeded("Uploading needs the robot. ");
      const result = await robotAction(session, { kind: "upload" });
      return json(connected ? { connectedFirst: connected, ...result } : result);
    }),
);

server.registerTool(
  "run_program",
  {
    // Pressing start again restarts the program.
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    description: "Press the editor's start (play) button. If the robot is not connected, the user is asked whether to connect it first (when the client can ask).",
    inputSchema: {},
  },
  () =>
    run(async () => {
      const connected = await connectIfNeeded("Running needs the robot. ");
      const result = await robotAction(session, { kind: "start" });
      return json(connected ? { connectedFirst: connected, ...result } : result);
    }),
);

server.registerTool(
  "stop_program",
  { annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true }, description: "Press the editor's stop button.", inputSchema: {} },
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
