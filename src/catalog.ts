/** Block catalog: what the editor offers, read live from the page (see page-helper `catalog`). */

export type BlockShape = "hat" | "command" | "cap" | "c-block" | "c-block-else" | "reporter" | "boolean";

export interface ArgInfo {
  /**
   * field: literal set on the block itself; input: socket with a shadow (accepts reporters);
   * statement: nested script; variable: variable name; custom: My Blocks argument handled by script.ts
   */
  kind: "field" | "input" | "statement" | "variable" | "custom";
  /** custom args: how to fill it, shown by list_blocks */
  hint?: string;
  shadowType?: string;
  shadowField?: string;
  default?: string;
  options?: Array<[string, string]>;
  /** options come from the editor's state (trained AI models, recognition labels...): other values are accepted */
  dynamic?: boolean;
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
 * My Blocks. The flyout only lists calls of procedures already defined (one
 * `procedures_call` per definition), so the shapes are declared here and script.ts
 * compiles them from the definition's proccode.
 */
export const PROCEDURE_BLOCKS: BlockInfo[] = [
  {
    opcode: "procedures_definition",
    category: "My Blocks",
    shape: "hat",
    text: "define [PROCCODE]",
    args: {
      PROCCODE: { kind: "custom", hint: 'block label with %s (text/number) or %b (boolean) per argument, e.g. "shoot with power %s"' },
      ARGUMENTS: { kind: "custom", hint: "argument names, one per %s/%b in order (omit when there are none)" },
      WARP: { kind: "custom", hint: "true = run without screen refresh (default false)" },
    },
  },
  {
    opcode: "procedures_call",
    category: "My Blocks",
    shape: "command",
    text: "[PROCCODE]",
    args: {
      PROCCODE: { kind: "custom", hint: "proccode of a procedures_definition in the editor or in the same set_project call" },
      INPUTS: { kind: "custom", hint: "one value per argument in order: literal or reporter block for %s, boolean block (or null) for %b" },
    },
  },
  {
    opcode: "argument_reporter_string_number",
    category: "My Blocks",
    shape: "reporter",
    text: "[VALUE]",
    args: { VALUE: { kind: "custom", hint: "name of a %s argument of the enclosing definition" } },
  },
  {
    opcode: "argument_reporter_boolean",
    category: "My Blocks",
    shape: "boolean",
    text: "[VALUE]",
    args: { VALUE: { kind: "custom", hint: "name of a %b argument of the enclosing definition" } },
  },
];

/**
 * Replace the flyout's variable and My Blocks entries (present only once a variable or
 * procedure exists, frozen to the current names) by the definitions above.
 */
export function withStaticBlocks(catalog: Catalog): Catalog {
  const myBlocks = catalog.categories.find((c) => c.id === "myBlocks")?.name ?? "My Blocks";
  const dynamic = (op: string) => op.startsWith("data_") || op.startsWith("procedures_") || op.startsWith("argument_");
  return {
    ...catalog,
    blocks: [
      ...catalog.blocks.filter((b) => !dynamic(b.opcode)),
      ...VARIABLE_BLOCKS,
      ...PROCEDURE_BLOCKS.map((b) => ({ ...b, category: myBlocks })),
    ],
  };
}

export interface ExtensionInfo {
  id: string;
  name: string;
  description: string;
}

/**
 * Extensions the editor's "Add extension" dialog offers for VinciBot. Their blocks
 * (opcode prefix = id) only exist once loaded. Only these ids are ever passed to the
 * editor: an unknown id makes it fetch a script from an arbitrary URL.
 */
export const EXTENSIONS: ExtensionInfo[] = [
  { id: "irc", name: "IR Remote", description: "official IR remote control buttons" },
  { id: "legoMotor", name: "MOTOR", description: "LEGO 9686 series motors (Smart Sports kicker, shooter, claw)" },
  { id: "dcMotor", name: "DC MOTOR", description: "2-pin DC motor" },
  { id: "servo", name: "SERVO", description: "3-pin servo" },
  { id: "teachableMachine", name: "TinyML", description: "speech, ToF and image models" },
  { id: "iot", name: "IoT", description: "Wi-Fi, weather, MQTT" },
  { id: "temperatureHumiditySensor", name: "DHT11 Sensor", description: "temperature and humidity" },
  { id: "rotaryAngleSensor", name: "Rotary Angle Sensor", description: "rotary angle sensor" },
  { id: "joystick", name: "Joystick", description: "joystick" },
  { id: "ledStrip", name: "LED Strip", description: "LED strip" },
  { id: "servo360", name: "360° Servo", description: "continuous rotation servo" },
  { id: "pins", name: "Pins", description: "Module Link Unit pins" },
  { id: "gamepad", name: "Bluetooth Controller", description: "bluetooth gamepad" },
  { id: "ports", name: "Multi-Port Connection Cable", description: "one-to-two USB-C expansion cable" },
  { id: "vision", name: "Vision", description: "AI Vision Module camera and screen" },
  { id: "board", name: "Expansion Board for 2025 MWRC", description: "motors and 360° servos" },
  { id: "board2026", name: "Expansion Board for 2026 MWRC", description: "motors and 360° servos" },
  { id: "tm2scratch", name: "TM2Scratch", description: "your own Teachable Machine image and sound models" },
];

/** The extension that provides an opcode, if it is one of EXTENSIONS. */
export function extensionOf(opcode: string): ExtensionInfo | undefined {
  return EXTENSIONS.find((e) => opcode.startsWith(`${e.id}_`));
}

/** Look up an extension by id or display name (case-insensitive). */
export function findExtension(idOrName: string): ExtensionInfo | undefined {
  const key = idOrName.toLowerCase();
  return EXTENSIONS.find((e) => e.id.toLowerCase() === key || e.name.toLowerCase() === key);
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
  if (a.kind === "custom") return `${name}: ${a.hint ?? "value"}`;
  if (a.boolean) return `${name}: boolean reporter block`;

  let type = "value";
  if (a.dynamic) {
    const now = a.options?.length ? `currently [${a.options.map(([, value]) => value).join(", ")}]` : "currently empty";
    type = `menu filled from the editor's state, ${now}; other values are accepted`;
  } else if (a.options?.length) {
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
