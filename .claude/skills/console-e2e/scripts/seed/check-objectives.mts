// Run through isolated-env before serve. Both storage layers can change files on read.
import { cpSync, existsSync, lstatSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { createConsoleDataPaths } from "../../../../../runtime/fleet-core/core/host/bootstrap/paths.ts";
import { createCommodoreOwnership } from "../../../../../runtime/fleet-core/features/commodore/host/ownership.ts";
import { createObjectiveStorage } from "../../../../../runtime/fleet-core/features/objectives/host/storage.ts";
import { createObjectiveStore } from "../../../../../runtime/fleet-core/features/objectives/host/store.ts";
import { artifactTarget, storedResultsSchema } from "../../../../../runtime/fleet-core/features/objectives/host/schemas/results.ts";
import { createConsoleDurableStateStore } from "../../../../../runtime/fleet-core/features/workspace/host/durable-state.ts";
import { workspaceHash } from "../../../../../runtime/fleet-core/features/workspace/host/theaters/theater-domain.ts";

const source = process.env.FLEET_CONSOLE_DATA_DIR;
if (!source || !existsSync(join(source, "commodore"))) throw new Error("Expected a seeded isolated Console");
if (existsSync(join(source, "console.lock"))) throw new Error("Stop the isolated Console first");

// The board reader silently quarantines invalid records. Ask the product schema for detail.
function rejection(results: unknown) {
  const parsed = storedResultsSchema.safeParse(results);
  if (parsed.success) return "board reader quarantined objective.json";
  if (Array.isArray(results)) {
    for (const [i, result] of results.entries()) {
      if (result?.kind !== "artifact") continue;
      try { artifactTarget(result.url); }
      catch { return `results[${i}].url: invalid artifact URL`; }
    }
  }
  return `results: ${parsed.error.issues[0]?.message}`;
}

const dir = mkdtempSync(join(realpathSync(tmpdir()), "seed-"));
try {
  cpSync(source, dir, { recursive: true, filter(file) {
    const stat = lstatSync(file);
    if (!stat.isDirectory() && !stat.isFile()) throw new Error(`Expected a regular file or directory: ${relative(source, file)}`);
    return true;
  } });
  const files = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter(file => {
    const parts = file.split(sep);
    return parts.length === 5 && parts[0] === "commodore" && parts[2] === "objectives" && /^objective\.json(?:$|\.broken-)/.test(parts[4]!);
  });
  if (!files.length) throw new Error("No seeded objective.json files found");

  const paths = createConsoleDataPaths({ env: { FLEET_CONSOLE_DATA_DIR: dir } });
  const ownership = createCommodoreOwnership({ consoleDataDir: dir, workspaceHash } as Parameters<typeof createCommodoreOwnership>[0]);
  const archive = createObjectiveStorage({ directory: dir, stateStore: createConsoleDurableStateStore({ paths }), owners: ownership.objectives });
  archive.load();
  const board = createObjectiveStore({
    storage: archive.board, dirOf: archive.board.directory, commodoreIds: ownership.entities.ids,
    objectiveRecords: { get: () => null, list: () => [] }, emit: () => {},
  });
  const loaded = new Map<string, unknown>();
  for (const { commodoreId } of archive.board.owners()) {
    for (const doc of archive.board.list(commodoreId)) {
      loaded.set(join("commodore", commodoreId, "objectives", doc.id, "objective.json"), doc.results);
    }
    board.records(commodoreId); // Forces the second read even for pending boards.
  }
  let failed = 0;
  for (const file of files) {
    if (loaded.has(file) && existsSync(join(dir, file))) continue;
    const reason = file.includes("objective.json.broken-") ? "already quarantined"
      : loaded.has(file) ? rejection(loaded.get(file))
      : "missing from Objective storage (check [objectives] warnings and archive.json)";
    console.error(`${file}: ${reason}`);
    failed++;
  }
  console.log(`Read ${files.length - failed}/${files.length} seeded Objectives`);
  if (failed) process.exitCode = 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
