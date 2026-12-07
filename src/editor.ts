import type { EditorPage } from "./editor-page.js";
import { EXTENSIONS, extensionOf, withStaticBlocks, type Catalog, type ExtensionInfo } from "./catalog.js";
import {
  collectOpcodes,
  collectVariables,
  compileScript,
  decompileScripts,
  defineProcedures,
  procedureCalls,
  proceduresIn,
  ScriptError,
  type DecompiledScript,
  type Procedures,
  type Script,
  type VmBlock,
} from "./script.js";
import type { VinciSession } from "./session.js";

interface Snapshot {
  target: string;
  blocks: Record<string, VmBlock>;
  variables: Array<{ id: string; name: string; type: string; value: unknown }>;
  /** Comment text by block id. */
  comments?: Record<string, string>;
}

export interface ProjectView {
  target: string;
  variables: Array<{ name: string; type: string; value: unknown }>;
  scripts: DecompiledScript[];
}

/** Scripts checked against the editor and ready to insert. */
interface Prepared {
  catalog: Catalog;
  procedures: Procedures;
}

/** High-level editor operations used by the MCP tools. */
export class Editor {
  private catalogCache: { page: EditorPage; extensions: string; catalog: Catalog } | null = null;

  constructor(readonly session: VinciSession) {}

  /** The editor's blocks. Re-read when the page or its loaded extensions change. */
  async catalog(): Promise<Catalog> {
    const page = await this.session.getPage();
    const loaded = await this.session.call<string[]>("extensions");
    const extensions = loaded.join(",");
    if (this.catalogCache?.page !== page || this.catalogCache.extensions !== extensions) {
      const raw = await this.session.call<Catalog>("catalog");
      const catalog = withStaticBlocks(raw);
      // Right after a project load the toolbox may not show a loaded extension's blocks yet:
      // use that read once but don't cache it, so the next call reads the full toolbox.
      const pending = EXTENSIONS.some((e) => loaded.includes(e.id) && !raw.blocks.some((b) => b.opcode.startsWith(`${e.id}_`)));
      if (pending) return catalog;
      this.catalogCache = { page, extensions, catalog };
      // A reload or navigation can change the toolbox (e.g. another device selected).
      page.onceNavigated(() => {
        if (this.catalogCache?.page === page) this.catalogCache = null;
      });
    }
    return this.catalogCache.catalog;
  }

  /** Ids of the extensions loaded in the editor. */
  async loadedExtensions(): Promise<string[]> {
    return this.session.call<string[]>("extensions");
  }

  async loadExtension(ext: ExtensionInfo): Promise<Catalog> {
    await this.session.call("loadExtension", ext.id);
    return this.catalog();
  }

  async project(): Promise<ProjectView> {
    const [snap, catalog] = await Promise.all([this.session.call<Snapshot>("snapshot"), this.catalog()]);
    return {
      target: snap.target,
      variables: snap.variables.filter((v) => v.type === "" || v.type === "list").map(({ name, type, value }) => ({ name, type: type || "variable", value })),
      scripts: decompileScripts(snap.blocks, catalog, snap.comments),
    };
  }

  /**
   * Check scripts against the editor without changing its program. Loads the extensions
   * their opcodes need (which adds those categories to the toolbox). `replacing` names the
   * scripts about to be removed ("all" for set_project), so their procedures may be redefined.
   * Throws ScriptError listing every problem.
   */
  async prepare(scripts: Script[], replacing: "all" | string[] = []): Promise<Prepared> {
    const catalog = await this.loadExtensionsFor(scripts);
    const existing: Procedures = {};
    const previous: Procedures = {};
    let calls = new Map<string, Set<string>>();
    if (replacing !== "all") {
      const snap = await this.session.call<Snapshot>("snapshot");
      for (const [code, p] of Object.entries(proceduresIn(snap.blocks))) (replacing.includes(p.definitionId) ? previous : existing)[code] = p;
      calls = procedureCalls(snap.blocks);
    }
    const { procedures, problems } = defineProcedures(scripts, existing, previous);
    const all: string[] = [];
    // A replaced definition must keep the proccode and argument ids that calls in other scripts rely on.
    for (const [code, before] of Object.entries(previous)) {
      const callers = [...(calls.get(code) ?? [])].filter((id) => replacing === "all" || !replacing.includes(id));
      if (!callers.length) continue;
      const after = procedures[code];
      if (!after) all.push(`procedure "${code}" is still called by script(s) ${callers.join(", ")}; keep its PROCCODE or update those scripts too`);
      else if (after.argumentids.join() !== before.argumentids.join())
        all.push(`changing the arguments of "${code}" would break its calls in script(s) ${callers.join(", ")}; keep ARGUMENTS ${JSON.stringify(before.argumentnames)} or rewrite everything with set_project`);
    }
    scripts.forEach((script, i) => {
      const found = [...problems[i]];
      try {
        compileScript(script, catalog, {}, procedures);
      } catch (e) {
        if (!(e instanceof ScriptError)) throw e;
        found.push(...e.problems);
      }
      all.push(...found.map((p) => (scripts.length > 1 ? `scripts[${i}] ${p}` : p)));
    });
    if (all.length) throw new ScriptError(all);
    return { catalog, procedures };
  }

  /** Insert prepared scripts in order (at x/y when given, else below the others). Returns them as the editor now holds them. */
  async insert(prepared: Prepared, scripts: Script[], x?: number, y?: number): Promise<DecompiledScript[]> {
    const topIds: string[] = [];
    for (const script of scripts) {
      const names = collectVariables(script, prepared.catalog);
      const ids = names.length ? await this.session.call<Record<string, string>>("ensureVariables", names) : {};
      const xml = compileScript(script, prepared.catalog, ids, prepared.procedures);
      const [topId] = await this.session.call<string[]>("insertXml", xml, x, y);
      topIds.push(topId);
    }
    const now = (await this.project()).scripts;
    return topIds.map((id) => {
      const inserted = now.find((s) => s.id === id);
      if (!inserted) throw new Error("Script was inserted but not found in the project afterwards");
      return inserted;
    });
  }

  /** Delete a script. Refuses a My Blocks definition that other scripts still call (it would leave them broken). */
  async deleteScript(id: string, allowCalledDefinition = false): Promise<void> {
    if (!allowCalledDefinition) {
      const snap = await this.session.call<Snapshot>("snapshot");
      const defined = Object.values(proceduresIn(snap.blocks)).find((p) => p.definitionId === id);
      const callers = defined ? [...(procedureCalls(snap.blocks).get(defined.proccode) ?? [])].filter((c) => c !== id) : [];
      if (defined && callers.length) throw new Error(`Script ${id} defines "${defined.proccode}", which script(s) ${callers.join(", ")} still call; delete or change those first`);
    }
    const deleted = await this.session.call<boolean>("deleteScript", id);
    if (!deleted) throw new Error(`No script with id ${id} (call get_project for current ids)`);
  }

  async clear(): Promise<number> {
    return this.session.call<number>("clearScripts");
  }

  /** Load the allow-listed extensions whose blocks the scripts use but the editor lacks. */
  private async loadExtensionsFor(scripts: Script[]): Promise<Catalog> {
    const catalog = await this.catalog();
    const known = new Set(catalog.blocks.map((b) => b.opcode));
    const needed = new Set<ExtensionInfo>();
    for (const op of collectOpcodes(scripts)) {
      const ext = known.has(op) ? undefined : extensionOf(op);
      if (ext) needed.add(ext);
    }
    for (const ext of needed) await this.session.call("loadExtension", ext.id);
    return needed.size ? this.catalog() : catalog;
  }
}
