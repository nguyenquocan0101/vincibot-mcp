/**
 * Code that runs inside the Vinci editor page. `installHelper` is serialized by
 * Playwright (fn.toString()), so it must stay self-contained: no imports, no
 * references to module scope. It installs `window.__vinci`, the single choke
 * point between the MCP server and the site's internals (Redux store, Scratch VM,
 * ScratchBlocks workspace).
 */
export function installHelper(): boolean {
  const w = window as any;
  // Bump when the helper's methods change: a page that outlives a server upgrade keeps the old helper otherwise.
  const VERSION = 18;
  if (w.__vinci?.version === VERSION) return true;

  let cachedStore: any = null;

  /** First React fiber (depth-first from the root) for which `match` returns a value. */
  function findInFibers<T>(match: (fiber: any) => T | undefined): T | undefined {
    const el = Array.from(document.querySelectorAll("*")).find((e) =>
      Object.keys(e).some((k) => k.startsWith("__reactContainer") || k.startsWith("__reactFiber") || k.startsWith("__reactInternalInstance")),
    ) as any;
    if (!el) return undefined;
    const key = Object.keys(el).find((k) => k.startsWith("__react"))!;
    let fiber = el[key];
    if (fiber && fiber.stateNode && fiber.stateNode._internalRoot) fiber = fiber.stateNode._internalRoot.current;
    const stack = [fiber];
    let visited = 0;
    while (stack.length && visited < 50000) {
      const f = stack.pop();
      visited++;
      if (!f) continue;
      const found = match(f);
      if (found !== undefined) return found;
      if (f.child) stack.push(f.child);
      if (f.sibling) stack.push(f.sibling);
    }
    return undefined;
  }

  function findStore(): any {
    if (cachedStore) return cachedStore;
    cachedStore =
      findInFibers((f) => {
        const p = f.memoizedProps;
        return p && p.store && typeof p.store.getState === "function" && p.store.getState().scratchGui ? p.store : undefined;
      }) ?? null;
    return cachedStore;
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
          // A menu filled by a function (recognition labels) or a site-defined dropdown that is
          // not the extension's own "<ext>_menu_*" (trained AI models, cities) lists only what
          // exists right now, so other values must stay valid.
          const prefix = String(b.type).split("_")[0];
          if (arg.options && (typeof f.menuGenerator_ === "function" || !String(target.type).startsWith(`${prefix}_menu_`))) arg.dynamic = true;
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
      // TM2Scratch's toolbox category carries the name "undefined"; fall back to its id.
      name: String(c.name_ == null || c.name_ === "undefined" ? c.id_ : c.name_).replace(/^%\{BKY_CATEGORY_(\w+)\}$/, (_m: string, n: string) =>
        n === "MYBLOCKS" ? "My Blocks" : n.charAt(0) + n.slice(1).toLowerCase(),
      ),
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

  /** Ids of the extensions loaded in the editor (built-in VinciBot categories included). */
  function extensions(): string[] {
    const loaded = vm()?.extensionManager?._loadedExtensions;
    return loaded ? Array.from(loaded.keys() as Iterable<string>).sort() : [];
  }

  /**
   * Load an extension the way the "Add extension" dialog does, then wait until its
   * blocks are in the toolbox. The server only passes ids from its allow-list.
   */
  async function loadExtension(id: string): Promise<void> {
    requireReady();
    if (!/^[A-Za-z0-9]+$/.test(id)) throw new Error(`Invalid extension id ${id}`);
    const manager = vm().extensionManager;
    if (!manager.isExtensionLoaded(id)) await manager.loadExtensionURL(id);
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      if (ws().getFlyout().getWorkspace().getTopBlocks(false).some((b: any) => b.type.startsWith(`${id}_`))) return;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`Extension ${id} loaded but its blocks did not appear in the toolbox`);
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
      // Comments attached to blocks, by block id.
      comments: Object.fromEntries(
        Object.values(target.comments ?? {})
          .filter((c: any) => c && c.blockId && target.blocks._blocks[c.blockId])
          .map((c: any) => [c.blockId, String(c.text ?? "")]),
      ),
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
    // A script's comment column can reach below its blocks.
    for (const c of ws().getTopComments?.(false) ?? []) {
      const xy = c.getXY?.();
      const hw = c.getHeightWidth?.();
      if (xy && hw && !Number.isNaN(xy.y)) bottom = Math.max(bottom, xy.y + hw.height + 48);
    }
    return bottom;
  }

  async function insertXml(xml: string, x?: number, y?: number): Promise<string[]> {
    requireReady();
    const dom = SB().Xml.textToDom(xml);
    const posY = y ?? nextFreeY();
    const posX = x ?? 40;
    const ids: string[] = SB().Xml.domToWorkspace(dom, ws());
    const top = ws().getBlockById(ids[0]);
    if (top) {
      const xy = top.getRelativeToSurfaceXY();
      top.moveBy(posX - xy.x, posY - xy.y);
      // Block comments from XML are created with events off, so the VM never hears of them and
      // would not save them. Lay them out in one column right of the script (each level with its
      // block, pushed down so none overlaps the one above), then announce each to the VM.
      const known = vm().editingTarget.comments ?? {};
      const commented = top
        .getDescendants(false)
        .filter((b: any) => b.comment && b.comment.id && !known[b.comment.id])
        .sort((a: any, b: any) => a.getRelativeToSurfaceXY().y - b.getRelativeToSurfaceXY().y);
      // Comment text areas are created on the next animation frame; a hidden tab may never
      // paint, so wait a bounded time and keep the estimated heights if they are still missing.
      if (commented.length) await new Promise((r) => { requestAnimationFrame(() => setTimeout(r, 0)); setTimeout(r, 300); });
      const column = top.getRelativeToSurfaceXY().x + top.getHeightWidth().width + 40;
      let nextY = -Infinity;
      for (const block of commented) {
        const comment = block.comment;
        const y = Math.max(block.getRelativeToSurfaceXY().y, nextY);
        // Without this flag cleared, the comment re-places itself beside its block when it is first shown.
        comment.needsAutoPositioning_ = false;
        if (typeof comment.moveTo === "function") comment.moveTo(column, y);
        // The height from XML is an estimate; grow the bubble until its rendered text fits.
        const area = comment.textarea_ as HTMLTextAreaElement | undefined;
        const hidden = area ? area.scrollHeight - area.clientHeight : 0;
        if (hidden > 0 && typeof comment.setSize === "function") {
          const size = comment.getHeightWidth();
          comment.setSize(size.width, size.height + hidden + 4);
        }
        nextY =y + (comment.getHeightWidth?.().height ?? 90) + 12;
        SB().Events.fire(new (SB().Events.CommentCreate)(comment));
      }
    }
    return ids;
  }

  /** Delete a script with its block comments: the VM keeps a deleted block's comment (and would save it) otherwise. */
  function disposeScript(top: any): void {
    const comments = vm().editingTarget.comments ?? {};
    for (const block of top.getDescendants(false)) if (block.comment?.id) delete comments[block.comment.id];
    top.dispose(false);
  }

  function deleteScript(id: string): boolean {
    requireReady();
    const b = ws().getBlockById(id);
    if (!b) return false;
    if (b.getParent()) throw new Error(`Block ${id} is not the top of a script`);
    disposeScript(b);
    return true;
  }

  function clearScripts(): number {
    requireReady();
    const tops = ws().getTopBlocks(false);
    for (const b of tops) disposeScript(b);
    // Comments left pointing at blocks that no longer exist (some project files carry them) go too.
    const target = vm().editingTarget;
    for (const [id, c] of Object.entries<any>(target.comments ?? {})) if (c.blockId && !ws().getBlockById(c.blockId)) delete target.comments[id];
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

  /**
   * Save the open program to the signed-in user's account ("My Projects") through the menu
   * bar's own Save handler. mode "new" forgets the cloud project the editor is linked to
   * first, so a new project is created and none is overwritten; "update" overwrites the
   * linked one, or the account project `projectId` when given (the editor is then linked to it).
   * The title must already satisfy the site's name rule (checked by the server).
   */
  async function saveToAccount(title: string, mode: "new" | "update", projectId?: number): Promise<{ id: unknown; title: string }> {
    requireReady();
    const store = findStore();
    const state = () => store.getState().scratchGui;
    if (state().userState?.loginState !== "LOGGED") throw new Error("Not signed in to vinci.matatastudio.com in this browser. Ask the user to sign in (top right), then try again.");
    if (mode === "update" && projectId) store.dispatch({ type: "scratch-gui/project-state/SET_MATA_PROJECT_ID", mataProjectId: projectId });
    const linked = state().projectState?.mataProjectId ?? null;
    if (mode === "update" && !linked) throw new Error('The open program is not linked to a project in the account yet; use mode "new" or give projectId');
    // The menu bar component that owns the Save button (saveToServerHandler) and its uploader (uploadRef).
    const saver = findInFibers((f) => (f.stateNode && typeof f.stateNode.saveToServerHandler === "function" ? f.stateNode : undefined));
    if (!saver?.uploadRef?.downloadProject) throw new Error("The editor's Save button was not found; the site layout may have changed");

    store.dispatch({ type: "projectTitle/SET_PROJECT_TITLE", title });
    if (mode === "new") store.dispatch({ type: "scratch-gui/project-state/SET_MATA_PROJECT_ID", mataProjectId: null });
    // The uploader reads title and project id from its props: wait until React has passed the new ones down.
    const expectedId = mode === "new" ? null : linked;
    for (let i = 0; i < 50; i++) {
      const p = saver.uploadRef.props;
      if (p.projectFilename === `${title}.mc` && (p.mataProjectId ?? null) === expectedId) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const p = saver.uploadRef.props;
    if (p.projectFilename !== `${title}.mc` || (p.mataProjectId ?? null) !== expectedId) throw new Error("The editor did not take the new title; nothing was saved");

    const result = await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Save did not finish within 50 s; check the editor (screenshot) and My Projects")), 50000);
      saver.saveToServerHandler((ok: (id: unknown) => void, fail: (e: unknown) => void) =>
        saver.uploadRef.downloadProject(
          (id: unknown) => {
            clearTimeout(timer);
            ok(id); // the site records the new project id and shows its "saved" message
            resolve(id);
          },
          (err: unknown) => {
            clearTimeout(timer);
            try {
              fail(err);
            } catch {
              // the site's handler expects a JSON string; other errors are reported below
            }
            reject(new Error(`Save failed: ${typeof err === "string" ? err : (err as any)?.message ?? JSON.stringify(err)}`));
          },
        ),
      );
    });
    return { id: state().projectState?.mataProjectId ?? result, title };
  }

  /**
   * While `on`, the site's USB connect (navigator.serial.requestPort) gets the robot's port
   * from the ports the user already granted this site, instead of opening the chooser again.
   * Returns the granted ports that match the robot's filter (empty: the chooser is needed once).
   */
  async function reuseGrantedSerialPort(on: boolean): Promise<Array<{ usbVendorId?: number; usbProductId?: number }>> {
    const serial = (navigator as any).serial;
    if (!serial) return [];
    if (!serial.__vinciOriginalRequestPort) {
      const original = serial.requestPort.bind(serial);
      serial.__vinciOriginalRequestPort = original;
      serial.requestPort = async (options?: { filters?: Array<{ usbVendorId?: number; usbProductId?: number }> }) => {
        if (serial.__vinciReuse) {
          const filters = options?.filters ?? [];
          const ports = await serial.getPorts();
          const port = ports.find((p: any) => {
            const info = p.getInfo();
            return !filters.length || filters.some((f) => (f.usbVendorId === undefined || f.usbVendorId === info.usbVendorId) && (f.usbProductId === undefined || f.usbProductId === info.usbProductId));
          });
          if (port) return port;
        }
        return original(options);
      };
    }
    serial.__vinciReuse = on;
    const ports = await serial.getPorts();
    return ports.map((p: any) => p.getInfo()).filter((i: any) => i.usbVendorId === 12346);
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
      ready: !!(vm() && ws() && vm().editingTarget),
      crashed: /something went wrong/i.test(document.body.innerText),
      projectTitle: g?.projectTitle ?? null,
      signedIn: g?.userState?.loginState === "LOGGED",
      /** Project in the user's account the editor saves to ("update"); null = not saved there yet. */
      accountProjectId: g?.projectState?.mataProjectId ?? null,
      device: g?.device ?? null,
      programMode: g?.programMode ?? null,
      editingTarget: vm()?.editingTarget?.getName() ?? null,
      scriptCount: ws() ? ws().getTopBlocks(false).length : 0,
    };
  }

  w.__vinci = { version: VERSION, findStore, gui, vm, catalog, extensions, loadExtension, saveToAccount, reuseGrantedSerialPort, snapshot, insertXml, deleteScript, clearScripts, ensureVariables, saveSb3, loadSb3, robot, status };
  return true;
}
