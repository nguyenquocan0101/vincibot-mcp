/**
 * Code that runs inside the Vinci editor page. `installHelper` is serialized by
 * Playwright (fn.toString()), so it must stay self-contained: no imports, no
 * references to module scope. It installs `window.__vinci`, the single choke
 * point between the MCP server and the site's internals (Redux store, Scratch VM,
 * ScratchBlocks workspace).
 */
export function installHelper(): boolean {
  const w = window as any;
  if (w.__vinci) return true;

  let cachedStore: any = null;

  function findStore(): any {
    if (cachedStore) return cachedStore;
    const el = Array.from(document.querySelectorAll("*")).find((e) =>
      Object.keys(e).some((k) => k.startsWith("__reactContainer") || k.startsWith("__reactFiber") || k.startsWith("__reactInternalInstance")),
    ) as any;
    if (!el) return null;
    const key = Object.keys(el).find((k) => k.startsWith("__react"))!;
    let fiber = el[key];
    if (fiber && fiber.stateNode && fiber.stateNode._internalRoot) fiber = fiber.stateNode._internalRoot.current;
    const stack = [fiber];
    let visited = 0;
    while (stack.length && visited < 50000) {
      const f = stack.pop();
      visited++;
      if (!f) continue;
      const p = f.memoizedProps;
      if (p && p.store && typeof p.store.getState === "function" && p.store.getState().scratchGui) {
        cachedStore = p.store;
        return cachedStore;
      }
      if (f.child) stack.push(f.child);
      if (f.sibling) stack.push(f.sibling);
    }
    return null;
  }

  const gui = () => findStore()?.getState().scratchGui;
  const vm = () => gui()?.vm;
  const SB = () => w.ScratchBlocks;
  const ws = () => SB()?.getMainWorkspace();

  function requireReady() {
    if (!vm() || !ws()) throw new Error("Vinci editor is not ready (store/VM/workspace not found)");
  }

  function shapeOf(b: any): string {
    if (b.outputConnection) {
      const check = b.outputConnection.check_;
      return check && check.includes("Boolean") ? "boolean" : "reporter";
    }
    const statements = b.inputList.filter((i: any) => i.type === SB().NEXT_STATEMENT).length;
    if (!b.previousConnection) return "hat";
    if (statements > 0) return statements > 1 ? "c-block-else" : "c-block";
    if (!b.nextConnection) return "cap";
    return "command";
  }

  function optionsOf(field: any): Array<[string, string]> | undefined {
    if (!field || typeof field.getOptions !== "function") return undefined;
    try {
      return field.getOptions().map((o: any) => [typeof o[0] === "string" ? o[0] : String(o[1]), String(o[1])]);
    } catch {
      return undefined;
    }
  }

  function describeBlock(b: any, category: string) {
    const args: Record<string, any> = {};
    for (const input of b.inputList) {
      for (const field of input.fieldRow) {
        if (!field.name) continue;
        args[field.name] = { kind: "field", default: String(field.getValue()), options: optionsOf(field) };
      }
      if (!input.name || input.type === SB().DUMMY_INPUT) continue;
      if (input.type === SB().NEXT_STATEMENT) {
        args[input.name] = { kind: "statement" };
        continue;
      }
      const target = input.connection && input.connection.targetBlock();
      const arg: any = { kind: "input" };
      if (target && target.isShadow()) {
        arg.shadowType = target.type;
        const f = target.inputList.flatMap((i: any) => i.fieldRow).find((x: any) => x.name);
        if (f) {
          arg.shadowField = f.name;
          arg.default = String(f.getValue());
          arg.options = optionsOf(f);
        }
      }
      const check = input.connection && input.connection.check_;
      if (check && check.includes("Boolean")) arg.boolean = true;
      args[input.name] = arg;
    }
    return {
      opcode: b.type,
      category,
      shape: shapeOf(b),
      terminal: !!b.previousConnection && !b.nextConnection,
      text: b.toString().replace(/\s+/g, " ").trim(),
      args,
    };
  }

  function catalog() {
    requireReady();
    const flyoutWs = ws().getFlyout().getWorkspace();
    const toolbox = ws().getToolbox();
    const categories: Array<{ id: string; name: string }> = (toolbox?.categoryMenu_?.categories_ ?? []).map((c: any) => ({
      id: c.id_,
      name: String(c.name_).replace(/^%\{BKY_CATEGORY_(\w+)\}$/, (_m: string, n: string) => n.charAt(0) + n.slice(1).toLowerCase()),
    }));
    const catName = (type: string) => {
      const prefix = type.split("_")[0];
      const map: Record<string, string> = { control: "control", operator: "operators", data: "variables", procedures: "myBlocks" };
      const id = map[prefix] ?? prefix;
      return categories.find((c) => c.id === id)?.name ?? prefix;
    };
    // Extension blocks carry a readable template ("move [DIRECTION] for [VALUE] [POS_UNIT]").
    const templates: Record<string, string> = {};
    for (const ext of vm().runtime._blockInfo ?? []) {
      for (const b of ext.blocks ?? []) if (b.info?.opcode && b.info.text) templates[`${ext.id}_${b.info.opcode}`] = String(b.info.text);
    }
    const blocks = flyoutWs.getTopBlocks(true).map((b: any) => {
      const d = describeBlock(b, catName(b.type));
      if (templates[b.type]) d.text = templates[b.type];
      return d;
    });
    return { categories, blocks };
  }

  function snapshot() {
    requireReady();
    const target = vm().editingTarget;
    const stage = vm().runtime.getTargetForStage();
    const vars = (t: any) =>
      Object.values(t.variables as Record<string, any>).map((v: any) => ({ id: v.id, name: v.name, type: v.type, value: v.value }));
    return {
      target: target.getName(),
      blocks: target.blocks._blocks,
      variables: target === stage ? vars(stage) : [...vars(stage), ...vars(target)],
    };
  }

  function nextFreeY(): number {
    const tops = ws().getTopBlocks(false);
    let bottom = 40;
    for (const b of tops) {
      const xy = b.getRelativeToSurfaceXY();
      const hw = b.getHeightWidth();
      bottom = Math.max(bottom, xy.y + hw.height + 48);
    }
    return bottom;
  }

  function insertXml(xml: string, x?: number, y?: number): string[] {
    requireReady();
    const dom = SB().Xml.textToDom(xml);
    const posY = y ?? nextFreeY();
    const posX = x ?? 40;
    const ids: string[] = SB().Xml.domToWorkspace(dom, ws());
    const top = ws().getBlockById(ids[0]);
    if (top) {
      const xy = top.getRelativeToSurfaceXY();
      top.moveBy(posX - xy.x, posY - xy.y);
    }
    return ids;
  }

  function deleteScript(id: string): boolean {
    requireReady();
    const b = ws().getBlockById(id);
    if (!b) return false;
    if (b.getParent()) throw new Error(`Block ${id} is not the top of a script`);
    b.dispose(false);
    return true;
  }

  function clearScripts(): number {
    requireReady();
    const tops = ws().getTopBlocks(false);
    for (const b of tops) b.dispose(false);
    return tops.length;
  }

  function ensureVariables(names: string[]): Record<string, string> {
    requireReady();
    const result: Record<string, string> = {};
    for (const name of names) {
      let v = ws().getVariable(name, "");
      if (!v) v = ws().createVariable(name, "");
      result[name] = v.getId();
    }
    return result;
  }

  async function saveSb3(): Promise<string> {
    requireReady();
    const blob: Blob = await vm().saveProjectSb3();
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  async function loadSb3(base64: string): Promise<void> {
    requireReady();
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    await vm().loadProject(bytes.buffer);
    // Scratch GUI keeps a sprite selected; make sure the robot sprite is the editing target.
    const sprite = vm().runtime.targets.find((t: any) => !t.isStage && t.isOriginal);
    if (sprite) vm().setEditingTarget(sprite.id);
  }

  function robot() {
    const peripheral = vm()?.runtime?.peripheralExtensions?.VinciBot;
    const modals = gui()?.modals ?? {};
    const openModals = Object.entries(modals)
      .filter(([, v]: [string, any]) => v === true || v?.visible === true)
      .map(([k]) => k);
    const alerts = (gui()?.alerts?.alertsList ?? []).map((a: any) => String(a.content ?? a.message ?? a.alertId ?? JSON.stringify(a)));
    return {
      connected: !!peripheral?.isConnected?.(),
      connection: gui()?.connectionModal ?? null,
      openModals,
      alerts,
      firmware: peripheral?.versionString ?? null,
    };
  }

  function status() {
    const g = gui();
    return {
      robot: robot(),
      ready: !!(vm() && ws()),
      crashed: /something went wrong/i.test(document.body.innerText),
      projectTitle: g?.projectTitle ?? null,
      device: g?.device ?? null,
      programMode: g?.programMode ?? null,
      editingTarget: vm()?.editingTarget?.getName() ?? null,
      scriptCount: ws() ? ws().getTopBlocks(false).length : 0,
    };
  }

  w.__vinci = { findStore, gui, vm, catalog, snapshot, insertXml, deleteScript, clearScripts, ensureVariables, saveSb3, loadSb3, robot, status };
  return true;
}
