import { spawn } from "node:child_process";

import { expect, it } from "vitest";

import { AGY_MIN_VERSION, createAntigravityRuntime, isSupportedAgyVersion, parseAgyVersion } from "../src/antigravity/index.js";
import { RuntimeError } from "../src/canonical/index.js";

// agy reports its version in ACP `initialize` as `agentInfo.version` (measured on 1.5.27).
const fakeAgy = (agentInfo: unknown) => String.raw`
const readline = require("node:readline");
const write = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { method, id } = JSON.parse(line);
  if (method === "initialize") write({ id, result: { protocolVersion: 1, ${agentInfo === undefined ? "" : `agentInfo: ${JSON.stringify(agentInfo)}`} } });
  if (method === "session/new") write({ id, result: { sessionId: "fixture", configOptions: [{ id: "model", currentValue: "fixture-model" }] } });
});
`;

function open(agentInfo: unknown) {
  return createAntigravityRuntime({
    geminiDir: process.cwd(),
    executable: { command: "fixture-agy", prefixArgs: [] },
    spawnProcess: ({ cwd }) => spawn(process.execPath, ["-e", fakeAgy(agentInfo)], { cwd, env: {}, stdio: ["pipe", "pipe", "pipe"] }),
  }).open({ model: "fixture-model", cwd: process.cwd() });
}

it("compares agy versions against the 1.5.28 floor", () => {
  expect(AGY_MIN_VERSION).toBe("1.5.28");
  const supported = (text: string) => isSupportedAgyVersion(parseAgyVersion(text)!);
  expect(supported("1.5.28")).toBe(true);
  expect(supported("agy 1.5.29\n")).toBe(true);
  expect(supported("1.6.0")).toBe(true);
  expect(supported("2.0.0")).toBe(true);
  expect(supported("1.5.27")).toBe(false);
  expect(supported("1.4.99")).toBe(false);
  expect(supported("0.9.0")).toBe(false);
  expect(parseAgyVersion("unknown")).toBeNull();
});

it("refuses to open a session on agy older than 1.5.28 with the unsupported runtime error", async () => {
  const error = await open({ name: "Antigravity ACP Server", version: "1.5.27" }).then(() => null, (caught: unknown) => caught);
  expect(error).toBeInstanceOf(RuntimeError);
  expect(error).toMatchObject({ code: "unsupported" });
  expect((error as Error).message).toContain("1.5.28");
});

it("opens on agy 1.5.28 and on an agy that does not report a version", async () => {
  for (const agentInfo of [{ name: "Antigravity ACP Server", version: "1.5.28" }, undefined, { name: "Antigravity ACP Server" }]) {
    const session = await open(agentInfo);
    await session.close();
  }
});
