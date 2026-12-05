// Captures the live block catalog and a sample VM snapshot into test/fixtures for unit tests.
// catalog.json holds the default toolbox; catalog-extensions.json the blocks every allow-listed
// extension adds (captured by loading them all, which changes the open editor's toolbox).
import { writeFileSync } from "node:fs";
import { EXTENSIONS, extensionOf, type Catalog } from "../src/catalog.js";
import { VinciSession } from "../src/session.js";

const session = new VinciSession();
try {
  const catalog = await session.call<Catalog>("catalog");
  const base = { ...catalog, blocks: catalog.blocks.filter((b) => !extensionOf(b.opcode)) };
  writeFileSync("test/fixtures/catalog.json", JSON.stringify(base, null, 2));
  const snapshot = await session.call("snapshot");
  writeFileSync("test/fixtures/snapshot-default.json", JSON.stringify(snapshot, null, 2));

  for (const ext of EXTENSIONS) await session.call("loadExtension", ext.id);
  const full = await session.call<Catalog>("catalog");
  const extensions = { categories: full.categories.filter((c) => EXTENSIONS.some((e) => e.id === c.id)), blocks: full.blocks.filter((b) => extensionOf(b.opcode)) };
  writeFileSync("test/fixtures/catalog-extensions.json", JSON.stringify(extensions, null, 2));
  console.log("ok", base.blocks.length, "blocks,", extensions.blocks.length, "extension blocks");
} finally {
  await session.close();
}
// The CDP connection keeps the event loop alive; the browser itself stays open.
process.exit(0);
