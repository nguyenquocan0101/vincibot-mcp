// Captures the live block catalog and a sample VM snapshot into test/fixtures for unit tests.
import { writeFileSync } from "node:fs";
import { VinciSession } from "../src/session.js";

const session = new VinciSession();
try {
  const catalog = await session.call("catalog");
  writeFileSync("test/fixtures/catalog.json", JSON.stringify(catalog, null, 2));
  const snapshot = await session.call("snapshot");
  writeFileSync("test/fixtures/snapshot-default.json", JSON.stringify(snapshot, null, 2));
  console.log("ok", (catalog as any).blocks.length, "blocks");
} finally {
  await session.close();
}
