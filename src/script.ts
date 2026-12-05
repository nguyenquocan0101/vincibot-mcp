/**
 * The script format Claude reads and writes, and its conversion to/from Scratch.
 *
 * A script is an array of blocks run top to bottom. A block is
 *   { "op": "<opcode>", "args": { "<ARG>": <literal | block | script> } }
 * where statement args (SUBSTACK, SUBSTACK2) take a script and value args take
 * a literal or a reporter block. Missing args use the editor's defaults.
 *
 * My Blocks use their own args:
 *   { "op": "procedures_definition", "args": { "PROCCODE": "shoot %s", "ARGUMENTS": ["power"] } } (hat)
 *   { "op": "procedures_call", "args": { "PROCCODE": "shoot %s", "INPUTS": [80] } }
 *   { "op": "argument_reporter_string_number", "args": { "VALUE": "power" } }
 */
import type { ArgInfo, BlockInfo, Catalog } from "./catalog.js";

export type Literal = string | number | boolean;
export type ArgValue = Literal | null | BlockSpec | ArgValue[];
export interface BlockSpec {
  op: string;
  args?: Record<string, ArgValue>;
  /** Comment shown beside the block in the editor. */
  comment?: string;
}
export type Script = BlockSpec[];

export interface DecompiledScript {
  id: string;
  x: number;
  y: number;
  blocks: Script;
}

/** A My Blocks procedure as the editor stores it (prototype mutation). */
export interface ProcedureInfo {
  proccode: string;
  argumentids: string[];
  argumentnames: string[];
  argumentdefaults: string[];
  warp: boolean;
}
/** Procedures by proccode. */
export type Procedures = Record<string, ProcedureInfo>;

const DEFINITION = "procedures_definition";
const CALL = "procedures_call";
const ARG_REPORTERS: Record<string, "s" | "b"> = { argument_reporter_string_number: "s", argument_reporter_boolean: "b" };

const isBlock = (v: unknown): v is BlockSpec => !!v && typeof v === "object" && !Array.isArray(v) && typeof (v as any).op === "string";

function escapeXml(s: string): string {
  return s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]!);
}

/** Argument placeholders of a proccode in order: "s"/"n" take text or numbers, "b" a boolean. */
export function argumentTypes(proccode: string): Array<"s" | "n" | "b"> {
  return [...proccode.matchAll(/%([snb])/g)].map((m) => m[1] as "s" | "n" | "b");
}

const ID_CHARS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const newArgumentId = () => Array.from({ length: 20 }, () => ID_CHARS[Math.floor(Math.random() * ID_CHARS.length)]).join("");

/**
 * Register the procedures defined by `scripts` (a script defines one when it starts with
 * procedures_definition) on top of `existing` ones. A procedure redefining one of `previous`
 * (definitions being replaced) keeps the ids of same-named arguments, so calls elsewhere stay
 * bound; other arguments get fresh ids. Problems are reported per script index; nothing throws.
 */
export function defineProcedures(
  scripts: unknown[],
  existing: Procedures = {},
  previous: Procedures = {},
): { procedures: Procedures; problems: string[][] } {
  const procedures: Procedures = { ...existing };
  const problems = scripts.map(() => [] as string[]);
  scripts.forEach((script, i) => {
    const head = Array.isArray(script) ? script[0] : undefined;
    if (!isBlock(head) || head.op !== DEFINITION) return;
    const at = (arg: string) => `script[0].args.${arg}`;
    const proccode = head.args?.PROCCODE;
    if (typeof proccode !== "string" || !proccode.trim()) {
      problems[i].push(`${at("PROCCODE")}: expected the block label, e.g. "shoot with power %s"`);
      return;
    }
    const types = argumentTypes(proccode);
    const names = head.args?.ARGUMENTS ?? [];
    if (!Array.isArray(names) || names.some((n) => typeof n !== "string" || !n.trim())) {
      problems[i].push(`${at("ARGUMENTS")}: expected an array of argument names`);
      return;
    }
    const argNames = names as string[];
    if (argNames.length !== types.length) {
      problems[i].push(`${at("ARGUMENTS")}: "${proccode}" has ${types.length} placeholder(s) (%s/%n/%b) but ${argNames.length} argument name(s)`);
      return;
    }
    if (new Set(argNames).size !== argNames.length) problems[i].push(`${at("ARGUMENTS")}: argument names must be unique`);
    const warp = head.args?.WARP ?? false;
    if (typeof warp !== "boolean") problems[i].push(`${at("WARP")}: expected true or false`);
    if (procedures[proccode]) {
      problems[i].push(
        `${at("PROCCODE")}: procedure "${proccode}" is already defined${existing[proccode] ? " in the editor (replace that script instead)" : " by another script"}`,
      );
      return;
    }
    const before = previous[proccode];
    procedures[proccode] = {
      proccode,
      argumentids: argNames.map((n, k) => (before && before.argumentnames[k] === n ? before.argumentids[k] : newArgumentId())),
      argumentnames: argNames,
      argumentdefaults: types.map((t) => (t === "b" ? "false" : "")),
      warp: warp === true,
    };
  });
  return { procedures, problems };
}

/** Variable names referenced anywhere in the script (so they can be created before inserting). */
export function collectVariables(script: Script, catalog: Catalog): string[] {
  const byOp = new Map(catalog.blocks.map((b) => [b.opcode, b]));
  const names = new Set<string>();
  const visitValue = (value: ArgValue | undefined) => {
    if (Array.isArray(value)) value.forEach(visitValue);
    else if (isBlock(value)) visit(value);
  };
  const visit = (b: BlockSpec) => {
    const info = byOp.get(b.op);
    for (const [name, value] of Object.entries(b.args ?? {})) {
      if (info?.args[name]?.kind === "variable" && typeof value === "string") names.add(value);
      else visitValue(value);
    }
  };
  script.forEach(visit);
  return [...names];
}

/** Every opcode used in the scripts, nested blocks included. */
export function collectOpcodes(scripts: unknown[]): Set<string> {
  const ops = new Set<string>();
  const visit = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(visit);
    else if (isBlock(v)) {
      ops.add(v.op);
      Object.values(v.args ?? {}).forEach(visit);
    }
  };
  visit(scripts);
  return ops;
}

export class ScriptError extends Error {
  constructor(public readonly problems: string[]) {
    super(`Invalid script:\n- ${problems.join("\n- ")}`);
  }
}

/**
 * Compile a script to Scratch XML. Throws ScriptError listing every problem found.
 * `procedures` must hold every procedure the script defines or calls (see defineProcedures);
 * when omitted, the script's own definition is the only one known.
 */
export function compileScript(script: Script, catalog: Catalog, variableIds: Record<string, string> = {}, procedures?: Procedures): string {
  const byOp = new Map(catalog.blocks.map((b) => [b.opcode, b]));
  const problems: string[] = [];
  let procs = procedures;
  if (!procs) {
    const defined = defineProcedures([script]);
    procs = defined.procedures;
    problems.push(...defined.problems[0]);
  }
  const procTable = procs;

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
    if (arg.dynamic) return arg.options ? matchOption(text, arg.options) ?? text : text;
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

  const argXml = (name: string, arg: ArgInfo, value: ArgValue | undefined, path: string): string => {
    switch (arg.kind) {
      case "custom":
        return "";
      case "statement": {
        if (value === undefined) return "";
        if (!Array.isArray(value)) {
          problems.push(`${path}: expected a script (array of blocks)`);
          return "";
        }
        const inner = sequenceXml(value as Script, `${path}`, false);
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
        if (isBlock(value) || Array.isArray(value)) problems.push(`${path}: this argument only accepts a literal value`);
        const v = value === undefined || value === null ? arg.default ?? "" : isBlock(value) || Array.isArray(value) ? undefined : literal(arg, value, path);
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
          if (value !== undefined && value !== null) problems.push(`${path}: expected a boolean reporter block (e.g. operator_gt)`);
          return "";
        }
        const v = value === undefined || value === null ? undefined : literal(arg, value, path);
        return `<value name="${escapeXml(name)}">${shadowXml(arg, v)}</value>`;
      }
    }
  };

  const mutationXml = (p: ProcedureInfo, prototype: boolean) =>
    `<mutation proccode="${escapeXml(p.proccode)}" argumentids="${escapeXml(JSON.stringify(p.argumentids))}"${
      prototype
        ? ` argumentnames="${escapeXml(JSON.stringify(p.argumentnames))}" argumentdefaults="${escapeXml(JSON.stringify(p.argumentdefaults))}"`
        : ""
    } warp="${p.warp}"></mutation>`;

  /** Arguments of the definition whose body is being compiled (argument reporters must name one). */
  let definitionArgs: Map<string, "s" | "b"> | null = null;

  function procedureXml(spec: BlockSpec, path: string, nextXml: string): string {
    const code = spec.args?.PROCCODE;
    if (typeof code !== "string" || !code) {
      problems.push(`${path}.args.PROCCODE: expected the procedure's label (proccode)`);
      return "";
    }
    const proc = procTable[code];
    if (!proc) {
      if (spec.op === CALL) {
        const known = Object.keys(procTable);
        problems.push(
          `${path}.args.PROCCODE: no procedure "${code}" is defined${known.length ? ` (defined: ${known.map((k) => `"${k}"`).join(", ")})` : ""}; define it with procedures_definition first`,
        );
      }
      return ""; // a definition's own problems were reported by defineProcedures
    }
    const types = argumentTypes(proc.proccode);
    if (spec.op === DEFINITION) {
      const values = proc.argumentids
        .map(
          (id, i) =>
            `<value name="${escapeXml(id)}"><shadow type="${types[i] === "b" ? "argument_reporter_boolean" : "argument_reporter_string_number"}"><field name="VALUE">${escapeXml(
              proc.argumentnames[i],
            )}</field></shadow></value>`,
        )
        .join("");
      return `<block type="${DEFINITION}"><statement name="custom_block"><shadow type="procedures_prototype">${mutationXml(proc, true)}${values}</shadow></statement>${nextXml}</block>`;
    }

    const inputs = spec.args?.INPUTS ?? [];
    if (!Array.isArray(inputs)) {
      problems.push(`${path}.args.INPUTS: expected an array with one value per argument`);
      return "";
    }
    if (inputs.length > proc.argumentids.length) problems.push(`${path}.args.INPUTS: "${code}" takes ${proc.argumentids.length} input(s), got ${inputs.length}`);
    const textShadow = (t: string) => `<shadow type="text"><field name="TEXT">${escapeXml(t)}</field></shadow>`;
    const values = proc.argumentids
      .map((id, i) => {
        const v = inputs[i];
        const p = `${path}.args.INPUTS[${i}]`;
        const name = escapeXml(id);
        if (Array.isArray(v)) {
          problems.push(`${p}: expected a value or reporter block, got a script`);
          return "";
        }
        if (types[i] === "b") {
          if (v === undefined || v === null) return "";
          if (!isBlock(v)) {
            problems.push(`${p}: argument "${proc.argumentnames[i] ?? i}" is a boolean; give a boolean block or null`);
            return "";
          }
          if (byOp.get(v.op)?.shape === "reporter") problems.push(`${p}: needs a boolean block, ${v.op} is a reporter`);
          const nested = blockXml(v, p, "value");
          return nested ? `<value name="${name}">${nested}</value>` : "";
        }
        if (isBlock(v)) {
          const nested = blockXml(v, p, "value");
          return nested ? `<value name="${name}">${textShadow("")}${nested}</value>` : "";
        }
        return `<value name="${name}">${textShadow(v === undefined || v === null ? "" : String(v))}</value>`;
      })
      .join("");
    return `<block type="${CALL}">${mutationXml(proc, false)}${values}${nextXml}</block>`;
  }

  function argumentReporterXml(spec: BlockSpec, path: string): string {
    const name = spec.args?.VALUE;
    if (typeof name !== "string" || !name) {
      problems.push(`${path}.args.VALUE: expected an argument name`);
      return "";
    }
    if (definitionArgs) {
      const type = definitionArgs.get(name);
      const wanted = ARG_REPORTERS[spec.op];
      if (!type) problems.push(`${path}.args.VALUE: the enclosing definition has no argument "${name}" (arguments: ${[...definitionArgs.keys()].join(", ") || "none"})`);
      else if (type !== wanted) problems.push(`${path}: "${name}" is a ${type === "b" ? "boolean" : "text/number"} argument; use ${type === "b" ? "argument_reporter_boolean" : "argument_reporter_string_number"}`);
    }
    return `<block type="${spec.op}"><field name="VALUE">${escapeXml(name)}</field></block>`;
  }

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
    let xml: string;
    if (spec.op === DEFINITION || spec.op === CALL) xml = procedureXml(spec, path, nextXml);
    else if (ARG_REPORTERS[spec.op]) xml = argumentReporterXml(spec, path);
    else {
      const inner = Object.entries(info.args)
        .map(([name, arg]) => argXml(name, arg, spec.args?.[name], `${path}.args.${name}`))
        .join("");
      xml = `<block type="${escapeXml(spec.op)}">${inner}${nextXml}</block>`;
    }
    return withComment(xml, spec.comment, path);
  }

  /** Attach a comment bubble to the block whose XML starts `xml` (an editor comment, shown beside it). */
  function withComment(xml: string, comment: unknown, path: string): string {
    if (comment === undefined || comment === null || comment === "" || !xml) return xml;
    if (typeof comment !== "string") {
      problems.push(`${path}.comment: expected text`);
      return xml;
    }
    const lines = comment.split("\n").reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 34)), 0);
    const height = Math.min(400, Math.max(90, 62 + 22 * lines));
    return xml.replace(/^<block[^>]*>/, (open) => `${open}<comment pinned="true" minimized="false" w="260" h="${height}">${escapeXml(comment)}</comment>`);
  }

  function sequenceXml(blocks: Script, path: string, topLevel: boolean): string {
    // A lone reporter may sit loose on the workspace, as Scratch allows.
    const lone = topLevel && blocks.length === 1 && isBlock(blocks[0]) && ["reporter", "boolean"].includes(byOp.get(blocks[0].op)?.shape ?? "");
    let xml = "";
    for (let i = blocks.length - 1; i >= 0; i--) {
      const p = `${path}[${i}]`;
      const info = isBlock(blocks[i]) ? byOp.get(blocks[i].op) : undefined;
      if (info?.shape === "hat" && (i > 0 || !topLevel)) problems.push(`${p}: hat block ${info.opcode} can only start a top-level script`);
      if ((info?.shape === "cap" || info?.terminal) && i < blocks.length - 1) problems.push(`${p}: ${info.opcode} ends a script; nothing can follow it`);
      xml = blockXml(blocks[i], p, lone ? "value" : "stack", xml ? `<next>${xml}</next>` : "");
    }
    return xml;
  }

  if (!Array.isArray(script) || script.length === 0) throw new ScriptError(["script must be a non-empty array of blocks"]);
  const head = script[0];
  if (isBlock(head) && head.op === DEFINITION && typeof head.args?.PROCCODE === "string") {
    const proc = procTable[head.args.PROCCODE];
    if (proc) definitionArgs = new Map(proc.argumentnames.map((n, i) => [n, argumentTypes(proc.proccode)[i] === "b" ? "b" : "s"]));
  }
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
  mutation?: Record<string, unknown>;
  shadow: boolean;
  topLevel: boolean;
  x?: number;
  y?: number;
}

const parseList = (s: unknown): string[] => {
  try {
    const v = JSON.parse(String(s ?? "[]"));
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
};

/** Procedures defined in the editor, by proccode, with the id of the script defining each. */
export function proceduresIn(blocks: Record<string, VmBlock>): Record<string, ProcedureInfo & { definitionId: string }> {
  const out: Record<string, ProcedureInfo & { definitionId: string }> = {};
  for (const b of Object.values(blocks)) {
    if (b.opcode !== "procedures_prototype" || !b.mutation || !b.parent || blocks[b.parent]?.opcode !== DEFINITION) continue;
    const m = b.mutation;
    const proccode = String(m.proccode ?? "");
    out[proccode] = {
      proccode,
      argumentids: parseList(m.argumentids),
      argumentnames: parseList(m.argumentnames),
      argumentdefaults: parseList(m.argumentdefaults),
      warp: m.warp === true || m.warp === "true",
      definitionId: b.parent,
    };
  }
  return out;
}

/** For each proccode, the ids of the top-level scripts that call it. */
export function procedureCalls(blocks: Record<string, VmBlock>): Map<string, Set<string>> {
  const calls = new Map<string, Set<string>>();
  for (const b of Object.values(blocks)) {
    if (b.opcode !== CALL || !b.mutation) continue;
    let top = b;
    for (let guard = 0; top.parent && blocks[top.parent] && guard < 10000; guard++) top = blocks[top.parent];
    const code = String(b.mutation.proccode ?? "");
    calls.set(code, (calls.get(code) ?? new Set()).add(top.id));
  }
  return calls;
}

/** Convert VM blocks into the script format, one entry per top-level script (ordered top to bottom). */
export function decompileScripts(blocks: Record<string, VmBlock>, catalog: Catalog, comments: Record<string, string> = {}): DecompiledScript[] {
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

  const inputValue = (input: { block: string | null; shadow: string | null } | undefined): ArgValue | undefined => {
    if (!input) return undefined;
    if (input.block && input.block !== input.shadow) return block(input.block);
    return input.shadow ? shadowValue(input.shadow) : undefined;
  };

  const procedureBlock = (b: VmBlock): BlockSpec => {
    const args: NonNullable<BlockSpec["args"]> = {};
    if (b.opcode === DEFINITION) {
      const protoId = b.inputs.custom_block?.block ?? b.inputs.custom_block?.shadow;
      const m = (protoId && blocks[protoId]?.mutation) || {};
      args.PROCCODE = String(m.proccode ?? "");
      const names = parseList(m.argumentnames);
      if (names.length) args.ARGUMENTS = names;
      if (m.warp === true || m.warp === "true") args.WARP = true;
    } else {
      const m = b.mutation ?? {};
      args.PROCCODE = String(m.proccode ?? "");
      const ids = parseList(m.argumentids);
      if (ids.length) args.INPUTS = ids.map((id) => inputValue(b.inputs[id]) ?? null);
    }
    return { op: b.opcode, args };
  };

  const block = (id: string): BlockSpec => {
    const spec = blockWithoutComment(id);
    return comments[id] ? { ...spec, comment: comments[id] } : spec;
  };

  const blockWithoutComment = (id: string): BlockSpec => {
    const b = blocks[id];
    if (b.opcode === DEFINITION || b.opcode === CALL) return procedureBlock(b);
    const info = byOp.get(b.opcode);
    const args: NonNullable<BlockSpec["args"]> = {};
    for (const [name, f] of Object.entries(b.fields)) args[name] = f.value;
    for (const [name, input] of Object.entries(b.inputs)) {
      const isStatement = info ? info.args[name]?.kind === "statement" : name.startsWith("SUBSTACK");
      if (isStatement) {
        if (input.block) args[name] = sequence(input.block);
      } else {
        const v = inputValue(input);
        if (v !== undefined) args[name] = v;
      }
    }
    return Object.keys(args).length ? { op: b.opcode, args } : { op: b.opcode };
  };

  // A dropdown menu block dragged out of its socket is left loose on the workspace and does nothing.
  const orphanMenu = (b: VmBlock) => !b.next && b.opcode.includes("_menu_") && !byOp.has(b.opcode);

  return Object.values(blocks)
    .filter((b) => b.topLevel && !b.shadow && !orphanMenu(b))
    .sort((a, b) => (a.y ?? 0) - (b.y ?? 0) || (a.x ?? 0) - (b.x ?? 0))
    .map((b) => ({ id: b.id, x: Math.round(b.x ?? 0), y: Math.round(b.y ?? 0), blocks: sequence(b.id) }));
}
