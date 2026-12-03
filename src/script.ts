/**
 * The script format Claude reads and writes, and its conversion to/from Scratch.
 *
 * A script is an array of blocks run top to bottom. A block is
 *   { "op": "<opcode>", "args": { "<ARG>": <literal | block | script> } }
 * where statement args (SUBSTACK, SUBSTACK2) take a script and value args take
 * a literal or a reporter block. Missing args use the editor's defaults.
 */
import type { ArgInfo, BlockInfo, Catalog } from "./catalog.js";

export type Literal = string | number | boolean;
export interface BlockSpec {
  op: string;
  args?: Record<string, Literal | BlockSpec | BlockSpec[]>;
}
export type Script = BlockSpec[];

export interface DecompiledScript {
  id: string;
  x: number;
  y: number;
  blocks: Script;
}

const isBlock = (v: unknown): v is BlockSpec => !!v && typeof v === "object" && !Array.isArray(v) && typeof (v as any).op === "string";

function escapeXml(s: string): string {
  return s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]!);
}

/** Variable names referenced anywhere in the script (so they can be created before inserting). */
export function collectVariables(script: Script, catalog: Catalog): string[] {
  const byOp = new Map(catalog.blocks.map((b) => [b.opcode, b]));
  const names = new Set<string>();
  const visit = (b: BlockSpec) => {
    const info = byOp.get(b.op);
    for (const [name, value] of Object.entries(b.args ?? {})) {
      if (info?.args[name]?.kind === "variable" && typeof value === "string") names.add(value);
      else if (Array.isArray(value)) value.forEach(visit);
      else if (isBlock(value)) visit(value);
    }
  };
  script.forEach(visit);
  return [...names];
}

export class ScriptError extends Error {
  constructor(public readonly problems: string[]) {
    super(`Invalid script:\n- ${problems.join("\n- ")}`);
  }
}

/** Compile a script to Scratch XML. Throws ScriptError listing every problem found. */
export function compileScript(script: Script, catalog: Catalog, variableIds: Record<string, string> = {}): string {
  const byOp = new Map(catalog.blocks.map((b) => [b.opcode, b]));
  const problems: string[] = [];

  const suggest = (op: string) => {
    const needle = op.toLowerCase().split("_").pop() ?? op.toLowerCase();
    const close = catalog.blocks.filter((b) => b.opcode.toLowerCase().includes(needle)).slice(0, 3);
    return close.length ? ` (did you mean ${close.map((b) => b.opcode).join(", ")}?)` : " (use list_blocks to see valid opcodes)";
  };

  const matchOption = (value: string, options: Array<[string, string]>): string | undefined => {
    const exact = options.find(([, v]) => v === value);
    if (exact) return exact[1];
    const lower = value.toLowerCase();
    return options.find(([t, v]) => v.toLowerCase() === lower || t.toLowerCase() === lower)?.[1];
  };

  const literal = (arg: ArgInfo, value: Literal, path: string): string | undefined => {
    const text = String(value);
    if (arg.options?.length) {
      const matched = matchOption(text, arg.options);
      if (matched === undefined) problems.push(`${path}: "${text}" is not one of [${arg.options.map(([, v]) => v).join(", ")}]`);
      return matched;
    }
    if (arg.shadowType?.startsWith("math_") && (text.trim() === "" || Number.isNaN(Number(text)))) {
      problems.push(`${path}: expected a number, got "${text}"`);
    } else if (arg.shadowType === "colour_picker" && !/^#[0-9a-f]{6}$/i.test(text)) {
      problems.push(`${path}: expected a color like #ff0000, got "${text}"`);
    } else if (arg.shadowType === "faceLed" && !/^[01]{128}$/.test(text)) {
      problems.push(`${path}: expected 128 characters of 0/1 (16x8 LED matrix)`);
    }
    return text;
  };

  const shadowXml = (arg: ArgInfo, fieldValue: string | undefined) =>
    arg.shadowType
      ? `<shadow type="${escapeXml(arg.shadowType)}">${
          arg.shadowField ? `<field name="${escapeXml(arg.shadowField)}">${escapeXml(fieldValue ?? arg.default ?? "")}</field>` : ""
        }</shadow>`
      : "";

  const argXml = (info: BlockInfo, name: string, arg: ArgInfo, value: Literal | BlockSpec | BlockSpec[] | undefined, path: string): string => {
    switch (arg.kind) {
      case "statement": {
        if (value === undefined) return "";
        if (!Array.isArray(value)) {
          problems.push(`${path}: expected a script (array of blocks)`);
          return "";
        }
        const inner = sequenceXml(value, `${path}`, false);
        return inner ? `<statement name="${escapeXml(name)}">${inner}</statement>` : "";
      }
      case "variable": {
        if (typeof value !== "string" || !value) {
          problems.push(`${path}: expected a variable name`);
          return "";
        }
        const id = variableIds[value] ?? value;
        return `<field name="${escapeXml(name)}" id="${escapeXml(id)}" variabletype="">${escapeXml(value)}</field>`;
      }
      case "field": {
        const v = value === undefined ? arg.default ?? "" : isBlock(value) || Array.isArray(value) ? undefined : literal(arg, value, path);
        if (isBlock(value) || Array.isArray(value)) problems.push(`${path}: this argument only accepts a literal value`);
        return `<field name="${escapeXml(name)}">${escapeXml(v ?? "")}</field>`;
      }
      case "input": {
        if (Array.isArray(value)) {
          problems.push(`${path}: expected a value or reporter block, got a script`);
          return "";
        }
        if (isBlock(value)) {
          if (arg.boolean && byOp.get(value.op)?.shape === "reporter") problems.push(`${path}: needs a boolean block, ${value.op} is a reporter`);
          const nested = blockXml(value, path, "value");
          if (!nested) return "";
          return `<value name="${escapeXml(name)}">${shadowXml(arg, undefined)}${nested}</value>`;
        }
        if (arg.boolean) {
          if (value !== undefined) problems.push(`${path}: expected a boolean reporter block (e.g. operator_gt)`);
          return "";
        }
        const v = value === undefined ? undefined : literal(arg, value, path);
        return `<value name="${escapeXml(name)}">${shadowXml(arg, v)}</value>`;
      }
    }
  };

  /** context "value": block sits in an input socket; "stack": block is part of a sequence. */
  function blockXml(spec: BlockSpec, path: string, context: "value" | "stack", nextXml = ""): string {
    if (!isBlock(spec)) {
      problems.push(`${path}: expected a block object with "op"`);
      return "";
    }
    const info = byOp.get(spec.op);
    if (!info) {
      problems.push(`${path}: unknown opcode "${spec.op}"${suggest(spec.op)}`);
      return "";
    }
    const isValueShape = info.shape === "reporter" || info.shape === "boolean";
    if (context === "value" && !isValueShape) problems.push(`${path}: ${spec.op} is a ${info.shape} block and cannot be used as a value`);
    if (context === "stack" && isValueShape) problems.push(`${path}: ${spec.op} is a ${info.shape} and must be placed inside another block's argument`);

    for (const name of Object.keys(spec.args ?? {})) {
      if (!info.args[name]) {
        const valid = Object.keys(info.args);
        problems.push(`${path}.args.${name}: ${spec.op} has no argument ${name}${valid.length ? ` (valid: ${valid.join(", ")})` : " (it takes no arguments)"}`);
      }
    }
    const inner = Object.entries(info.args)
      .map(([name, arg]) => argXml(info, name, arg, spec.args?.[name], `${path}.args.${name}`))
      .join("");
    return `<block type="${escapeXml(spec.op)}">${inner}${nextXml}</block>`;
  }

  function sequenceXml(blocks: Script, path: string, topLevel: boolean): string {
    let xml = "";
    for (let i = blocks.length - 1; i >= 0; i--) {
      const p = `${path}[${i}]`;
      const info = isBlock(blocks[i]) ? byOp.get(blocks[i].op) : undefined;
      if (info?.shape === "hat" && (i > 0 || !topLevel)) problems.push(`${p}: hat block ${info.opcode} can only start a top-level script`);
      if ((info?.shape === "cap" || info?.terminal) && i < blocks.length - 1) problems.push(`${p}: ${info.opcode} ends a script; nothing can follow it`);
      xml = blockXml(blocks[i], p, "stack", xml ? `<next>${xml}</next>` : "");
    }
    return xml;
  }

  if (!Array.isArray(script) || script.length === 0) throw new ScriptError(["script must be a non-empty array of blocks"]);
  const xml = sequenceXml(script, "script", true);
  if (problems.length) throw new ScriptError(problems);
  return `<xml xmlns="http://www.w3.org/1999/xhtml">${xml}</xml>`;
}

/** Scratch VM block (as stored in target.blocks._blocks). */
export interface VmBlock {
  id: string;
  opcode: string;
  next: string | null;
  parent: string | null;
  inputs: Record<string, { name: string; block: string | null; shadow: string | null }>;
  fields: Record<string, { name: string; value: string; id?: string }>;
  shadow: boolean;
  topLevel: boolean;
  x?: number;
  y?: number;
}

/** Convert VM blocks into the script format, one entry per top-level script (ordered top to bottom). */
export function decompileScripts(blocks: Record<string, VmBlock>, catalog: Catalog): DecompiledScript[] {
  const byOp = new Map(catalog.blocks.map((b) => [b.opcode, b]));

  const shadowValue = (id: string): Literal | undefined => {
    const s = blocks[id];
    const field = s && Object.values(s.fields)[0];
    if (!field) return undefined;
    const v = field.value;
    if (s.opcode.startsWith("math_") && v.trim() !== "" && !Number.isNaN(Number(v))) return Number(v);
    return v;
  };

  const sequence = (startId: string | null): Script => {
    const out: Script = [];
    for (let id = startId; id && blocks[id]; id = blocks[id].next) out.push(block(id));
    return out;
  };

  const block = (id: string): BlockSpec => {
    const b = blocks[id];
    const info = byOp.get(b.opcode);
    const args: NonNullable<BlockSpec["args"]> = {};
    for (const [name, f] of Object.entries(b.fields)) args[name] = f.value;
    for (const [name, input] of Object.entries(b.inputs)) {
      const isStatement = info ? info.args[name]?.kind === "statement" : name.startsWith("SUBSTACK");
      if (isStatement) {
        if (input.block) args[name] = sequence(input.block);
      } else if (input.block && input.block !== input.shadow) {
        args[name] = block(input.block);
      } else if (input.shadow) {
        const v = shadowValue(input.shadow);
        if (v !== undefined) args[name] = v;
      }
    }
    return Object.keys(args).length ? { op: b.opcode, args } : { op: b.opcode };
  };

  return Object.values(blocks)
    .filter((b) => b.topLevel && !b.shadow)
    .sort((a, b) => (a.y ?? 0) - (b.y ?? 0) || (a.x ?? 0) - (b.x ?? 0))
    .map((b) => ({ id: b.id, x: Math.round(b.x ?? 0), y: Math.round(b.y ?? 0), blocks: sequence(b.id) }));
}
