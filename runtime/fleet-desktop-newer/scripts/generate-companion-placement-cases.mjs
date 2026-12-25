// The protocol module owns the chat placement rules. Rust keeps its own copy, and a cargo test checks it against the cases this writes.
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { outputFiles } = await build({ stdin: { contents: `export * from "@fleet-console/protocol/features/workspace/shared/companion-chat-placement";`, resolveDir: root }, bundle: true, write: false, format: "esm", platform: "neutral", mainFields: ["module", "main"], logLevel: "error" });
const placement = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);

// Main display, a display to the left and above, a narrow one, a short one and one too small for the minimum width.
const areas = [[0, 25, 1440, 875], [-1921, -301, 1920, 1055], [0, 0, 960, 540], [100, 40, 801, 1100], [0, 0, 400, 380]];
const spots = [null, [0, 0], [0.2, 0.55], [0.5, 0.5], [0.5, 0.05], [0.5, 0.95], [1, 1]];
const sizes = [[460, 620], [321, 361], [1001, 803]];
const cases = [];
for (const [x, y, width, height] of areas) {
  const area = { x, y, width, height };
  for (const spot of spots) {
    for (const actorSize of spot ? [30, 72] : [0]) {
      const anchor = spot && { x: Math.round(width * spot[0]), y: Math.round(height * spot[1]), actorSize };
      for (const [w, h] of sizes) {
        const chat = placement.computeCompanionChatBounds(area, anchor, { width: w, height: h });
        const moved = { x: chat.x - 700, y: chat.y + 333, width: w, height: h };
        cases.push([area, anchor, [w, h], chat, placement.computeCompanionPlanningBounds(area, chat, anchor), moved, placement.fitCompanionBounds(area, moved)].map(pack));
      }
    }
  }
}
writeFileSync(join(root, "src-tauri/gen/companion-placement-cases.json"), `[\n${cases.map((entry) => JSON.stringify(entry)).join(",\n")}\n]\n`);
console.info(`companion placement: ${cases.length} cases`);

function pack(value) {
  return value && !Array.isArray(value) ? Object.values(value) : value;
}
