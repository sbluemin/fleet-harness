// Maintenance only: builds consume their own checked-in resources, never another host's sources.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as appearance from "../assets/mongle/appearance.mts";

const root = fileURLToPath(new URL("../", import.meta.url));
const check = process.argv[2] === "--check";
if (process.argv.length !== (check ? 3 : 2)) throw new Error("Usage: sync-mongle.mts [--check]");

function sync(path: string, content: string) {
  const file = resolve(root, path);
  const expected = content.replaceAll("\r\n", "\n");
  if (check) {
    let current: string | undefined;
    try {
      current = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (current !== expected) {
      console.error(`${current === undefined ? "Missing" : "Stale"} generated Mongle asset: ${path}`);
      process.exitCode = 1;
    }
  } else {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, expected);
  }
}

// Keep the public UI module's existing Record types, including exhaustiveness against the protocol.
const records: Partial<Record<keyof typeof appearance, string>> = {
  PLUSH_VIVID_TONES: "IdentityTone, MongleRgb",
  FLEET_PASTEL_TONES: "IdentityTone, MongleRgb",
  QUAKER_PASTEL_TONES: "QuakerMorph, MongleRgb",
  MONGLE_SHAPE_CODE: "MongleShape, number",
  QUAKER_MORPH_CODE: "QuakerMorph, number",
  MONGLE_STATE_CODE: "MongleState, number",
  MONGLE_ACTIVITY_CODE: "MongleActivity, number",
  MONGLE_ROLE_CODE: "MongleRole, number",
  ACTIVITY_CYCLE_MS: 'MongleActivity | "default", number',
};
const constants = (Object.keys(appearance) as (keyof typeof appearance)[]).sort().map(key => {
  const record = records[key];
  const type = record ? `: Readonly<Record<${record}>>` : "";
  const value = JSON.stringify(appearance[key]);
  return `export const ${key}${type} = ${value}${record ? "" : " as const"};`;
});
const shader = (name: string) => readFileSync(resolve(root, `assets/mongle/${name}.mts`), "utf8").trimEnd();

sync("runtime/fleet-screen/features/character/look/mongle-glsl.ts", `// Generated from assets/mongle by scripts/sync-mongle.mts. Do not edit.
import type { MongleActivity, MongleRole, MongleShape, MongleState, QuakerMorph } from "@fleet-console/protocol/features/workspace/shared/avatars";
import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";

export type MongleRgb = readonly [number, number, number];
${constants.join("\n")}

${shader("vertex")}

${shader("fragment")}
`);
