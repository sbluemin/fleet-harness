// Swarm and Voyage use the same Commander server. Bind to the objective's launch,
// since other Commanders can be running against the same fake directory.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { until } from "./lib.mjs";

const SERVER = "fleet-swarm-commander";

export function logRows(fakeDir) {
  try {
    return readFileSync(path.join(fakeDir, "log.jsonl"), "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
  } catch {
    return [];
  }
}

export async function commanderLaunch(fakeDir, objectiveId) {
  const launch = await until(() => logRows(fakeDir).findLast((row) => row.event === "launch" && row.callerSessionId === objectiveId),
    60_000, `fake Commander launch for ${objectiveId}`);
  if (!launch.mcpServers?.some((server) => server.name === SERVER)) {
    throw new Error(`Commander for ${objectiveId} launched without ${SERVER}`);
  }
  return launch;
}

export async function commanderTool(fakeDir, objectiveId) {
  const { pid } = await commanderLaunch(fakeDir, objectiveId);
  return (name, args = {}) => {
    const output = execFileSync(process.execPath, [fileURLToPath(new URL("../fake-claude-mcp.mjs", import.meta.url)),
      "--dir", fakeDir, "--pid", String(pid), "--server", SERVER, "--tool", name, "--args", JSON.stringify(args)], { encoding: "utf8" });
    const result = JSON.parse(output);
    const body = result.structuredContent ?? JSON.parse(result.content?.[0]?.text ?? "{}");
    if (result.isError || body.error) throw new Error(`${name} refused for ${objectiveId}: ${body.error ?? "tool error"}`);
    return body;
  };
}
