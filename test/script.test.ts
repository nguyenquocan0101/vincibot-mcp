import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { withVariableBlocks, type Catalog } from "../src/catalog.js";
import { collectVariables, compileScript, ScriptError, type Script } from "../src/script.js";

const catalog: Catalog = withVariableBlocks(JSON.parse(readFileSync(new URL("./fixtures/catalog.json", import.meta.url), "utf8")));

const problemsOf = (script: unknown): string[] => {
  try {
    compileScript(script as Script, catalog);
    return [];
  } catch (e) {
    if (e instanceof ScriptError) return e.problems;
    throw e;
  }
};

describe("compileScript", () => {
  it("fills every input with a shadow and applies overrides", () => {
    const xml = compileScript(
      [
        { op: "matatacarEvents_whenRobotStart" },
        { op: "control_repeat", args: { TIMES: 3, SUBSTACK: [{ op: "matatacarMotion_movePosition", args: { DIRECTION: "backward", VALUE: 5 } }] } },
      ],
      catalog,
    );
    expect(xml).toContain('<block type="matatacarEvents_whenRobotStart"><next><block type="control_repeat">');
    expect(xml).toContain('<field name="NUM">3</field>');
    expect(xml).toContain('<statement name="SUBSTACK"><block type="matatacarMotion_movePosition">');
    expect(xml).toContain('<shadow type="matatacarMotion_menu_motionTrend"><field name="motionTrend">backward</field></shadow>');
    expect(xml).toContain('<shadow type="matatacarMotion_menu_motionPosUnit"><field name="motionPosUnit">cm</field></shadow>');
  });

  it("nests reporters inside inputs while keeping the shadow", () => {
    const xml = compileScript(
      [
        {
          op: "control_if",
          args: {
            CONDITION: { op: "operator_lt", args: { OPERAND1: { op: "matatacarSensors_getObstacleDistance" }, OPERAND2: 10 } },
            SUBSTACK: [{ op: "matatacarMotion_motionStopMoving" }],
          },
        },
      ],
      catalog,
    );
    expect(xml).toContain('<value name="CONDITION"><block type="operator_lt">');
    expect(xml).toContain('<value name="OPERAND1"><shadow type="text"><field name="TEXT"></field></shadow><block type="matatacarSensors_getObstacleDistance">');
  });

  it("matches menu values case-insensitively and by label", () => {
    const xml = compileScript([{ op: "control_stop", args: { STOP_OPTION: "ALL" } }], catalog);
    expect(xml).toContain('<field name="STOP_OPTION">all</field>');
  });

  it("writes variables by name with their ids", () => {
    const script: Script = [{ op: "data_setvariableto", args: { VARIABLE: "score", VALUE: 0 } }];
    expect(collectVariables(script, catalog)).toEqual(["score"]);
    expect(compileScript(script, catalog, { score: "v1" })).toContain('<field name="VARIABLE" id="v1" variabletype="">score</field>');
  });

  it("escapes XML in literals", () => {
    const xml = compileScript([{ op: "control_wait", args: { DURATION: { op: "operator_join", args: { STRING1: "<a&b>" } } } }], catalog);
    expect(xml).toContain('<field name="TEXT">&lt;a&amp;b&gt;</field>');
  });

  it("reports every problem with its path", () => {
    const problems = problemsOf([
      { op: "matatacarMotion_movePosition", args: { DIRECTION: "sideways", VALUE: "far", SPEED: 3 } },
      { op: "matatacarMotion_moveForward" },
      { op: "matatacarEvents_whenRobotStart" },
      { op: "operator_add" },
      { op: "control_if", args: { CONDITION: { op: "operator_add" } } },
      { op: "matatacarLight_rgbLedAllSet", args: { COLOR: "red" } },
    ]);
    expect(problems).toEqual(
      expect.arrayContaining([
        expect.stringContaining('script[0].args.DIRECTION: "sideways" is not one of [forward, backward]'),
        expect.stringContaining('script[0].args.VALUE: expected a number, got "far"'),
        expect.stringContaining("script[0].args.SPEED: matatacarMotion_movePosition has no argument SPEED"),
        expect.stringContaining('script[1]: unknown opcode "matatacarMotion_moveForward"'),
        expect.stringContaining("script[2]: hat block matatacarEvents_whenRobotStart can only start"),
        expect.stringContaining("script[3]: operator_add is a reporter and must be placed inside"),
        expect.stringContaining("script[4].args.CONDITION: needs a boolean block"),
        expect.stringContaining("script[5].args.COLOR: expected a color"),
      ]),
    );
  });

  it("uses its own variable blocks even when the flyout lists frozen ones", () => {
    const raw: Catalog = JSON.parse(readFileSync(new URL("./fixtures/catalog.json", import.meta.url), "utf8"));
    raw.blocks.push({
      opcode: "data_setvariableto",
      category: "Variables",
      shape: "command",
      text: "set laps to 0",
      args: { VARIABLE: { kind: "field", default: "laps", options: [["laps", "laps"]] }, VALUE: { kind: "input", shadowType: "text", shadowField: "TEXT", default: "0" } },
    });
    const merged = withVariableBlocks(raw);
    const set = merged.blocks.filter((b) => b.opcode === "data_setvariableto");
    expect(set).toHaveLength(1);
    expect(set[0].args.VARIABLE.kind).toBe("variable");
    expect(collectVariables([{ op: "data_setvariableto", args: { VARIABLE: "newVar" } }], merged)).toEqual(["newVar"]);
  });

  it("rejects blocks after forever", () => {
    expect(problemsOf([{ op: "control_forever" }, { op: "matatacarMotion_motionStopMoving" }])).toEqual([
      "script[0]: control_forever ends a script; nothing can follow it",
    ]);
  });

  it("rejects an empty script", () => {
    expect(problemsOf([])).toEqual(["script must be a non-empty array of blocks"]);
  });
});
