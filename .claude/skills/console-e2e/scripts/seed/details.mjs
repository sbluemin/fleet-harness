// Leave one Voyage criterion open so the objective stays in progress.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { commanderTool } from "./commander.mjs";

export async function seedDetails({ api, objectiveId, fakeDir }) {
  const tool = await commanderTool(fakeDir, objectiveId);
  await api("POST", "/api/v1/objectives/objective/patch", { objectiveId, patch: { note: "Synthetic objective-detail fixture. Review the shared files and sealed evidence. No provider calls or real build measurements are represented." } });
  const [first, second] = tool("objective_read").objective.criteria;
  const root = tool("shared_dir").root;
  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, "fixture.log"), "Synthetic fixture log; not an actual build or verification result.\n");
  writeFileSync(path.join(root, "fixture.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"));
  writeFileSync(path.join(root, "notes.md"), "# Shared fixture notes\n\nSynthetic files for objective-detail verification.\n");
  const result = tool("criterion_seal", {
    n: first.n,
    summary: "Attached a synthetic log and image.",
    evidence: [{ path: "fixture.log" }, { path: "fixture.png" }],
  });
  if (!result.ok || !result.unsealed?.includes(second.n)) throw new Error("details: expected the second criterion to remain open");
}
