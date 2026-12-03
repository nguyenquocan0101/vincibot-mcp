/** Block catalog: what the editor offers, read live from the page (see page-helper `catalog`). */

export type BlockShape = "hat" | "command" | "cap" | "c-block" | "c-block-else" | "reporter" | "boolean";

export interface ArgInfo {
  /** field: literal set on the block itself; input: socket with a shadow (accepts reporters); statement: nested script; variable: variable name */
  kind: "field" | "input" | "statement" | "variable";
  shadowType?: string;
  shadowField?: string;
  default?: string;
  options?: Array<[string, string]>;
  /** boolean socket with no shadow (e.g. `if` condition) */
  boolean?: boolean;
}

export interface BlockInfo {
  opcode: string;
  category: string;
  shape: BlockShape;
  /** nothing can be attached below it (cap blocks, `forever`) */
  terminal?: boolean;
  text: string;
  args: Record<string, ArgInfo>;
}

export interface Catalog {
  categories: Array<{ id: string; name: string }>;
  blocks: BlockInfo[];
}

/**
 * Variable blocks only appear in the flyout once a variable exists, so they are
 * declared here. Variables referenced by name are created automatically on write.
 */
export const VARIABLE_BLOCKS: BlockInfo[] = [
  {
    opcode: "data_setvariableto",
    category: "Variables",
    shape: "command",
    text: "set [VARIABLE] to [VALUE]",
    args: {
      VARIABLE: { kind: "variable" },
      VALUE: { kind: "input", shadowType: "text", shadowField: "TEXT", default: "0" },
    },
  },
  {
    opcode: "data_changevariableby",
    category: "Variables",
    shape: "command",
    text: "change [VARIABLE] by [VALUE]",
    args: {
      VARIABLE: { kind: "variable" },
      VALUE: { kind: "input", shadowType: "math_number", shadowField: "NUM", default: "1" },
    },
  },
  {
    opcode: "data_variable",
    category: "Variables",
    shape: "reporter",
    text: "[VARIABLE]",
    args: { VARIABLE: { kind: "variable" } },
  },
];

/**
 * Replace the flyout's variable blocks (present only once a variable exists, with
 * VARIABLE frozen to the current names) by the definitions above.
 */
export function withVariableBlocks(catalog: Catalog): Catalog {
  return { ...catalog, blocks: [...catalog.blocks.filter((b) => !b.opcode.startsWith("data_")), ...VARIABLE_BLOCKS] };
}

/** Hints for shadow types whose literal format is not obvious from the default value. */
const SHADOW_HINTS: Record<string, string> = {
  faceLed: "LED matrix image: 128 chars of '0'/'1', 16 columns x 8 rows, row by row",
  colour_picker: "color as #rrggbb",
  note: "MIDI note number (60 = middle C)",
};

function describeArg(name: string, a: ArgInfo): string {
  if (a.kind === "statement") return `${name}: nested script (array of blocks)`;
  if (a.kind === "variable") return `${name}: variable name (created if missing)`;
  if (a.boolean) return `${name}: boolean reporter block`;

  let type = "value";
  if (a.options?.length) {
    type = `one of [${a.options.map(([text, value]) => (text === value ? value : `${value} (${text})`)).join(", ")}]`;
  } else if (a.shadowType && SHADOW_HINTS[a.shadowType]) {
    type = SHADOW_HINTS[a.shadowType];
  } else if (a.shadowType?.startsWith("math_")) {
    type = "number";
  } else if (a.shadowType === "text") {
    type = "text";
  }
  const notes: string[] = [];
  if (a.default !== undefined && a.default !== "" && a.shadowType !== "faceLed") notes.push(`default ${a.default}`);
  notes.push(a.kind === "field" ? "literal only" : "or a reporter block");
  return `${name}: ${type} (${notes.join("; ")})`;
}

export function describeBlock(b: BlockInfo): string {
  const args = Object.entries(b.args).map(([n, a]) => `    - ${describeArg(n, a)}`);
  return [`${b.opcode} [${b.shape}] "${b.text}"`, ...args].join("\n");
}
