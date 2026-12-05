// Round-trip check through the real MCP stdio server: for each project file, open it, read it
// with get_project, write that back with set_project into a blank project, save, and compare both
// programs block by block (ids and positions ignored; number shadows compared by value). Opening a
// file loads its extensions, so this does not prove that set_project loads them: run it on a
// freshly reloaded editor tab and check extension auto-loading separately.
// Usage: npm run build && npm run roundtrip -- <file.mc|file.sb3>...
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const files = process.argv.slice(2).map((f) => path.resolve(f));
if (!files.length) throw new Error("usage: npm run roundtrip -- <file.mc|file.sb3>...");
const work = mkdtempSync(path.join(os.tmpdir(), "vincibot-roundtrip-"));

const client = new Client({ name: "roundtrip", version: "0.0.0" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: ["dist/index.js"], env: process.env as Record<string, string>, stderr: "inherit" }));

type Result = { content: Array<{ type: string; text?: string }>; isError?: boolean };
async function call(name: string, args: Record<string, unknown> = {}) {
  const res = (await client.callTool({ name, arguments: args })) as Result;
  const text = res.content.map((c) => c.text ?? "").join("");
  if (res.isError) throw new Error(`${name}: ${text}`);
  return JSON.parse(text);
}

/** project.json of an sb3/mc zip. */
const projectJson = (file: string) => JSON.parse(execFileSync("unzip", ["-p", file, "project.json"], { maxBuffer: 1 << 28 }).toString());

const PRIMITIVE_SHADOWS = new Set(["math_number", "math_positive_number", "math_whole_number", "math_integer", "math_angle", "colour_picker", "text"]);

/** Every sprite's scripts as order-independent normalized trees (dropped: loose dropdown menus, which do nothing). */
function programOf(file: string): string[] {
  const out: string[] = [];
  for (const target of projectJson(file).targets) {
    const blocks: Record<string, any> = target.blocks;
    const node = (ref: unknown): unknown => {
      if (Array.isArray(ref)) return { prim: String(ref[1]) }; // compressed primitive: [type, value, (id)]
      const b = typeof ref === "string" ? blocks[ref] : undefined;
      if (!b) return null;
      if (Array.isArray(b)) return { prim: String(b[1]) };
      // The editor now gives some inputs a ranged number shadow (math_0to100_number) where older
      // files stored a plain number; only the value matters.
      if (b.shadow && (PRIMITIVE_SHADOWS.has(b.opcode) || b.opcode.startsWith("math_"))) return { prim: String(Object.values<any>(b.fields)[0]?.[0] ?? "") };
      const ids: string[] = b.mutation?.argumentids ? JSON.parse(b.mutation.argumentids) : [];
      const inputs: Record<string, unknown> = {};
      for (const [name, value] of Object.entries<any>(b.inputs ?? {}).sort(([a], [z]) => a.localeCompare(z))) {
        const key = ids.includes(name) ? `arg${ids.indexOf(name)}` : name;
        inputs[key] = node(value[1]);
      }
      const fields = Object.fromEntries(Object.entries<any>(b.fields ?? {}).sort(([a], [z]) => a.localeCompare(z)).map(([k, v]) => [k, v[0]]));
      const mutation = b.mutation && { proccode: b.mutation.proccode, argumentnames: b.mutation.argumentnames, warp: String(b.mutation.warp) };
      return { op: b.opcode, fields, inputs, mutation, next: b.next ? node(b.next) : null };
    };
    for (const [id, b] of Object.entries<any>(blocks)) {
      if (Array.isArray(b) || !b.topLevel || b.shadow) continue;
      if (b.opcode.includes("_menu_") && !b.next) continue;
      out.push(`${target.name}: ${JSON.stringify(node(id))}`);
    }
  }
  return out.sort();
}

let failed = 0;
try {
  const blank = path.join(work, "blank.sb3");
  await call("clear_project");
  await call("save_sb3", { path: blank });
  for (const file of files) {
    const name = path.basename(file);
    try {
      const opened = await call("open_sb3", { path: file });
      const scripts = opened.scripts.map((s: { blocks: unknown[] }) => s.blocks);
      await call("open_sb3", { path: blank });
      await call("set_project", { scripts });
      const saved = path.join(work, `${name}.sb3`);
      await call("save_sb3", { path: saved, overwrite: true });
      // get_project reads the robot sprite only, so compare that target's scripts.
      const sprite = (lines: string[]) => lines.filter((l) => !l.startsWith("Stage: "));
      const [before, after] = [sprite(programOf(file)).map((l) => l.replace(/^[^:]+: /, "")), sprite(programOf(saved)).map((l) => l.replace(/^[^:]+: /, ""))];
      const missing = before.filter((l) => !after.includes(l));
      const extra = after.filter((l) => !before.includes(l));
      if (missing.length || extra.length) {
        failed++;
        console.log(`FAIL ${name}: ${missing.length} script(s) differ`);
        for (const m of missing) {
          // Show where it diverges from the closest rewritten script.
          const common = (a: string, b: string) => [...a].findIndex((c, i) => c !== b[i]);
          const best = extra.map((e) => ({ e, at: common(m, e) })).sort((a, b) => b.at - a.at)[0];
          const at = best ? best.at : 0;
          console.log(`  original : …${m.slice(Math.max(0, at - 200), at + 250)}`);
          if (best) console.log(`  rewritten: …${best.e.slice(Math.max(0, at - 200), at + 250)}`);
        }
      } else {
        console.log(`ok   ${name}: ${before.length} script(s) identical`);
      }
    } catch (err) {
      failed++;
      console.log(`FAIL ${name}: ${(err as Error).message.slice(0, 1500)}`);
    }
  }
} finally {
  await client.close();
}
console.log(failed ? `${failed} of ${files.length} failed` : `all ${files.length} identical`);
process.exit(failed ? 1 : 0);
