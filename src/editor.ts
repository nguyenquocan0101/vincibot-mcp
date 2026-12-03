import type { Page } from "playwright";
import { withVariableBlocks, type Catalog } from "./catalog.js";
import { collectVariables, compileScript, decompileScripts, type DecompiledScript, type Script, type VmBlock } from "./script.js";
import type { VinciSession } from "./session.js";

interface Snapshot {
  target: string;
  blocks: Record<string, VmBlock>;
  variables: Array<{ id: string; name: string; type: string; value: unknown }>;
}

export interface ProjectView {
  target: string;
  variables: Array<{ name: string; type: string; value: unknown }>;
  scripts: DecompiledScript[];
}

/** High-level editor operations used by the MCP tools. */
export class Editor {
  private catalogCache: { page: Page; catalog: Catalog } | null = null;

  constructor(readonly session: VinciSession) {}

  async catalog(): Promise<Catalog> {
    const page = await this.session.getPage();
    if (this.catalogCache?.page !== page) {
      const raw = await this.session.call<Catalog>("catalog");
      this.catalogCache = { page, catalog: withVariableBlocks(raw) };
      // A reload or navigation can change the toolbox (e.g. another device selected).
      page.once("framenavigated", () => {
        if (this.catalogCache?.page === page) this.catalogCache = null;
      });
    }
    return this.catalogCache.catalog;
  }

  async project(): Promise<ProjectView> {
    const [snap, catalog] = await Promise.all([this.session.call<Snapshot>("snapshot"), this.catalog()]);
    return {
      target: snap.target,
      variables: snap.variables.filter((v) => v.type === "" || v.type === "list").map(({ name, type, value }) => ({ name, type: type || "variable", value })),
      scripts: decompileScripts(snap.blocks, catalog),
    };
  }

  /** Throws ScriptError listing every problem; touches nothing. */
  async validate(script: Script): Promise<void> {
    compileScript(script, await this.catalog());
  }

  /** Validate, create referenced variables, insert. Returns the new script as the editor now holds it. */
  async addScript(script: Script, x?: number, y?: number): Promise<DecompiledScript> {
    const catalog = await this.catalog();
    compileScript(script, catalog); // validate before touching the editor
    const names = collectVariables(script, catalog);
    const ids = names.length ? await this.session.call<Record<string, string>>("ensureVariables", names) : {};
    const xml = compileScript(script, catalog, ids);
    const [topId] = await this.session.call<string[]>("insertXml", xml, x, y);
    const inserted = (await this.project()).scripts.find((s) => s.id === topId);
    if (!inserted) throw new Error("Script was inserted but not found in the project afterwards");
    return inserted;
  }

  async deleteScript(id: string): Promise<void> {
    const deleted = await this.session.call<boolean>("deleteScript", id);
    if (!deleted) throw new Error(`No script with id ${id} (call get_project for current ids)`);
  }

  async clear(): Promise<number> {
    return this.session.call<number>("clearScripts");
  }
}
