// bridge/*.ts is the single catalog. Rust reads names, budgets, roles and audiences from the JSON this writes.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { outputFiles } = await build({ entryPoints: [join(root, "bridge/index.ts")], bundle: true, write: false, format: "esm", platform: "neutral", mainFields: ["module", "main"], logLevel: "error" });
const bridge = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);
const EXCLUDED = new Set(["chrome", "pages", "popups"]);
const ROLES = ["main", "companion-overlay", "companion-chat"];
const actions = {};
for (const [domain, catalog] of Object.entries(bridge.DESKTOP_BRIDGE_DOMAINS)) {
  if (EXCLUDED.has(domain)) continue;
  for (const spec of Object.values(catalog)) actions[spec.name] = { budget: spec.budget, roles: (spec.allowedRoles ?? ["main"]).filter((role) => ROLES.includes(role)) };
}
const events = {};
for (const spec of Object.values(bridge.DESKTOP_BRIDGE_EVENTS)) {
  if (EXCLUDED.has(spec.topic.split(".")[0])) continue;
  const audience = Array.isArray(spec.audience) ? spec.audience : spec.audience === "detached" ? [] : ["main"];
  events[spec.topic] = { audience: audience.filter((role) => ROLES.includes(role)) };
}
mkdirSync(join(root, "src-tauri/gen"), { recursive: true });
writeFileSync(join(root, "src-tauri/gen/bridge-catalog.json"), `${JSON.stringify({ actions, events }, null, 2)}\n`);
console.info(`bridge catalog: ${Object.keys(actions).length} actions, ${Object.keys(events).length} events`);
