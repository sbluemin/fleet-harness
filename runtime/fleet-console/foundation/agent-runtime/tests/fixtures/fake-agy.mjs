// Account-free fake for the ACP stdio transport. Never starts the real CLI.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const [mode, geminiFlag, geminiDir] = args;
if (mode !== "acp" || geminiFlag !== "--gemini-dir" || !path.isAbsolute(geminiDir ?? "") || args.length !== 3) {
  process.exit(2);
}
writeFileSync(path.join(geminiDir, "fake-agy-started"), "test only\n");
if (process.env.FAKE_AGY_STUBBORN === "1") {
  process.on("SIGTERM", () => {});
  setInterval(() => {}, 1_000);
}
// More than a pipe buffer; an undrained stderr can stall the protocol.
process.stderr.write("diagnostic\n".repeat(30_000));
createInterface({ input: process.stdin, terminal: false }).on("line", (line) => {
  const request = JSON.parse(line);
  const response = request.method === "initialize"
    ? { result: { protocolVersion: 1, agentInfo: { name: "agy", version: "1.5.20" }, agentCapabilities: {}, authMethods: [] } }
    : { error: { code: -32601, message: "Method not implemented by the fake" } };
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: request.id, ...response })}\n`);
});
