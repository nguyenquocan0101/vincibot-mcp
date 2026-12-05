import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { extensionOf, findExtension, withStaticBlocks, type Catalog } from "../src/catalog.js";
import {
  collectOpcodes,
  compileScript,
  decompileScripts,
  defineProcedures,
  procedureCalls,
  proceduresIn,
  ScriptError,
  type Script,
  type VmBlock,
} from "../src/script.js";

const fixture = (name: string): Catalog => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const catalog: Catalog = withStaticBlocks(fixture("catalog.json"));
/** The editor after every allow-listed extension was added. */
const withExtensions: Catalog = (() => {
  const base = fixture("catalog.json");
  const ext = fixture("catalog-extensions.json");
  return withStaticBlocks({ categories: [...base.categories, ...ext.categories], blocks: [...base.blocks, ...ext.blocks] });
})();
/** VM blocks of the official "Basketball 1 - Three-point Shooting" program (My Blocks with an argument, MOTOR and IR Remote blocks). */
const basketball: Record<string, VmBlock> = JSON.parse(readFileSync(new URL("./fixtures/procedures-vm-blocks.json", import.meta.url), "utf8"));

const problemsOf = (script: unknown): string[] => {
  try {
    compileScript(script as Script, catalog);
    return [];
  } catch (e) {
    if (e instanceof ScriptError) return e.problems;
    throw e;
  }
};

const shoot: Script = [
  { op: "procedures_definition", args: { PROCCODE: "shoot %s if %b", ARGUMENTS: ["power", "ready"] } },
  {
    op: "control_if",
    args: {
      CONDITION: { op: "argument_reporter_boolean", args: { VALUE: "ready" } },
      SUBSTACK: [{ op: "matatacarMotion_movePosition", args: { VALUE: { op: "argument_reporter_string_number", args: { VALUE: "power" } } } }],
    },
  },
];

describe("My Blocks", () => {
  it("compiles a definition with its prototype and argument shadows", () => {
    const { procedures } = defineProcedures([shoot]);
    const proc = procedures["shoot %s if %b"];
    const xml = compileScript(shoot, catalog, {}, procedures);
    const ids = JSON.stringify(proc.argumentids).replace(/"/g, "&quot;");
    expect(xml).toContain(
      `<block type="procedures_definition"><statement name="custom_block"><shadow type="procedures_prototype"><mutation proccode="shoot %s if %b" argumentids="${ids}" argumentnames="[&quot;power&quot;,&quot;ready&quot;]" argumentdefaults="[&quot;&quot;,&quot;false&quot;]" warp="false"></mutation>`,
    );
    expect(xml).toContain(`<value name="${proc.argumentids[0]}"><shadow type="argument_reporter_string_number"><field name="VALUE">power</field></shadow></value>`);
    expect(xml).toContain(`<value name="${proc.argumentids[1]}"><shadow type="argument_reporter_boolean"><field name="VALUE">ready</field></shadow></value>`);
    expect(xml).toContain('<block type="argument_reporter_boolean"><field name="VALUE">ready</field></block>');
  });

  it("compiles calls against the definition's argument ids", () => {
    const call: Script = [
      { op: "matatacarEvents_whenRobotStart" },
      { op: "procedures_call", args: { PROCCODE: "shoot %s if %b", INPUTS: [80, { op: "matatacarSensors_isButtonPressed" }] } },
      { op: "procedures_call", args: { PROCCODE: "shoot %s if %b", INPUTS: [{ op: "operator_random" }] } },
    ];
    const { procedures } = defineProcedures([shoot, call]);
    const [power, ready] = procedures["shoot %s if %b"].argumentids;
    const xml = compileScript(call, catalog, {}, procedures);
    expect(xml).toContain(`<mutation proccode="shoot %s if %b" argumentids="[&quot;${power}&quot;,&quot;${ready}&quot;]" warp="false"></mutation>`);
    expect(xml).toContain(`<value name="${power}"><shadow type="text"><field name="TEXT">80</field></shadow></value>`);
    expect(xml).toContain(`<value name="${ready}"><block type="matatacarSensors_isButtonPressed">`);
    expect(xml).toContain(`<value name="${power}"><shadow type="text"><field name="TEXT"></field></shadow><block type="operator_random">`);
  });

  it("reports malformed definitions and calls", () => {
    expect(problemsOf([{ op: "procedures_definition", args: { PROCCODE: "go %s %s", ARGUMENTS: ["a"] } }])).toEqual([
      'script[0].args.ARGUMENTS: "go %s %s" has 2 placeholder(s) (%s/%n/%b) but 1 argument name(s)',
    ]);
    expect(problemsOf([{ op: "matatacarEvents_whenRobotStart" }, { op: "procedures_call", args: { PROCCODE: "jump" } }])).toEqual([
      'script[1].args.PROCCODE: no procedure "jump" is defined; define it with procedures_definition first',
    ]);
    expect(problemsOf([{ op: "procedures_definition", args: { PROCCODE: "go %s", ARGUMENTS: ["speed"] } }, { op: "procedures_call", args: { PROCCODE: "go %s", INPUTS: [1, 2] } }])).toEqual([
      'script[1].args.INPUTS: "go %s" takes 1 input(s), got 2',
    ]);
    expect(
      problemsOf([
        { op: "procedures_definition", args: { PROCCODE: "go %s", ARGUMENTS: ["speed"] } },
        { op: "matatacarMotion_movePosition", args: { VALUE: { op: "argument_reporter_string_number", args: { VALUE: "sped" } } } },
      ]),
    ).toEqual(['script[1].args.VALUE.args.VALUE: the enclosing definition has no argument "sped" (arguments: speed)']);
  });

  it("rejects a procedure defined twice", () => {
    const def: Script = [{ op: "procedures_definition", args: { PROCCODE: "dance" } }];
    expect(defineProcedures([def, def]).problems[1]).toEqual(['script[0].args.PROCCODE: procedure "dance" is already defined by another script']);
    const existing = defineProcedures([def]).procedures;
    expect(defineProcedures([def], existing).problems[0][0]).toMatch(/already defined in the editor/);
  });

  it("keeps argument ids when a definition is replaced, so calls elsewhere stay bound", () => {
    const def = (names: string[]): Script => [{ op: "procedures_definition", args: { PROCCODE: "go %s %s", ARGUMENTS: names } }];
    const previous = defineProcedures([def(["speed", "time"])]).procedures;
    const same = defineProcedures([def(["speed", "time"])], {}, previous).procedures["go %s %s"];
    expect(same.argumentids).toEqual(previous["go %s %s"].argumentids);
    const renamed = defineProcedures([def(["speed", "seconds"])], {}, previous).procedures["go %s %s"];
    expect(renamed.argumentids[0]).toBe(previous["go %s %s"].argumentids[0]);
    expect(renamed.argumentids[1]).not.toBe(previous["go %s %s"].argumentids[1]);
  });

  it("finds which scripts call each procedure", () => {
    const calls = procedureCalls(basketball);
    expect([...calls.keys()].sort()).toEqual(["Green basketball frame", "Red basketball frame", "Shooting strength %s", "Yellow basketball frame"]);
    for (const tops of calls.values()) for (const id of tops) expect(basketball[id].topLevel).toBe(true);
  });

  it("allows a lone reporter on the workspace but not in a stack", () => {
    expect(problemsOf([{ op: "matatacarSensors_getTimer" }])).toEqual([]);
    expect(problemsOf([{ op: "matatacarEvents_whenRobotStart" }, { op: "matatacarSensors_getTimer" }])).toHaveLength(1);
  });

  it("decompiles definitions, calls and argument reporters from the VM", () => {
    const scripts = decompileScripts(basketball, catalog).map((s) => s.blocks);
    const strength = scripts.find((s) => s[0].op === "procedures_definition" && s[0].args?.PROCCODE === "Shooting strength %s")!;
    expect(strength[0]).toEqual({ op: "procedures_definition", args: { PROCCODE: "Shooting strength %s", ARGUMENTS: ["Shooting strength"] } });
    const json = JSON.stringify(scripts);
    expect(json).toContain('{"op":"argument_reporter_string_number","args":{"VALUE":"Shooting strength"}}');
    expect(json).toContain('{"op":"procedures_call","args":{"PROCCODE":"Shooting strength %s","INPUTS":["84"]}}');
    expect(json).toContain('{"op":"procedures_call","args":{"PROCCODE":"Red basketball frame"}}');
    expect(Object.keys(proceduresIn(basketball)).sort()).toEqual(["Green basketball frame", "Red basketball frame", "Shooting strength %s", "Yellow basketball frame"]);
  });

  it("recompiles the whole decompiled program, extension blocks included", () => {
    const scripts = decompileScripts(basketball, withExtensions).map((s) => s.blocks);
    expect([...collectOpcodes(scripts)].filter((op) => extensionOf(op)).sort()).toEqual(["irc_isIrButtonPressed", "irc_whenIrButtonPressed", "legoMotor_legoMotorRun"]);
    const { procedures, problems } = defineProcedures(scripts);
    expect(problems.flat()).toEqual([]);
    for (const s of scripts) expect(() => compileScript(s, withExtensions, {}, procedures)).not.toThrow();
  });
});

describe("comments", () => {
  it("attaches a comment bubble to any block, My Blocks included", () => {
    const xml = compileScript(
      [
        { op: "procedures_definition", args: { PROCCODE: "go" }, comment: "Định nghĩa khối <go>" },
        { op: "matatacarMotion_motionStopMoving", comment: "Dừng lại" },
      ],
      catalog,
    );
    expect(xml).toMatch(/^<xml[^>]*><block type="procedures_definition"><comment pinned="true" minimized="false" w="260" h="\d+">Định nghĩa khối &lt;go&gt;<\/comment>/);
    expect(xml).toContain('<block type="matatacarMotion_motionStopMoving"><comment pinned="true" minimized="false" w="260" h="90">Dừng lại</comment>');
    expect(problemsOf([{ op: "matatacarMotion_motionStopMoving", comment: 3 }])).toEqual(["script[0].comment: expected text"]);
  });

  it("reads comments back by block id", () => {
    const top = Object.values(basketball).find((b) => b.topLevel && b.opcode === "irc_whenIrButtonPressed")!;
    const [script] = decompileScripts(basketball, withExtensions, { [top.id]: "Bấm play để bắt đầu" }).filter((s) => s.id === top.id);
    expect(script.blocks[0]).toMatchObject({ op: "irc_whenIrButtonPressed", comment: "Bấm play để bắt đầu" });
  });
});

describe("extensions", () => {
  it("maps opcodes and names to allow-listed extensions", () => {
    expect(extensionOf("legoMotor_legoMotorRun")?.id).toBe("legoMotor");
    expect(extensionOf("irc_whenIrButtonPressed")?.name).toBe("IR Remote");
    expect(extensionOf("matatacarMotor_motionStopMotor")).toBeUndefined();
    expect(findExtension("MOTOR")?.id).toBe("legoMotor");
    expect(findExtension("tinyml")?.id).toBe("teachableMachine");
  });

  it("accepts values outside a menu filled from the editor's state", () => {
    // The trained TinyML models and their labels are not known when the catalog is read.
    const script: Script = [
      { op: "teachableMachine_loadAiModel", args: { AI_MODEL: "1" } },
      { op: "control_if", args: { CONDITION: { op: "teachableMachine_isTofAIRecognition", args: { AI_COMPARE: "1", TOF_RECOGNITION_RESULT: "cube" } } } },
    ];
    expect(() => compileScript(script, withExtensions)).not.toThrow();
    expect(() => compileScript([{ op: "legoMotor_legoMotorRun", args: { ROTATE: "sideways" } }], withExtensions)).toThrow(/is not one of \[clockwise, counterclockwise\]/);
  });

  it("finds the extension opcodes a script needs", () => {
    const ops = collectOpcodes([[{ op: "irc_whenIrButtonPressed" }, { op: "control_if", args: { SUBSTACK: [{ op: "legoMotor_legoMotorRun" }] } }]]);
    expect([...ops].map(extensionOf).filter(Boolean).map((e) => e!.id)).toEqual(["irc", "legoMotor"]);
  });
});
