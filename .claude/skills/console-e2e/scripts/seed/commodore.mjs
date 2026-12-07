// Scoped turns for seed profiles that drive the owned fake Commodore.
import { readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { until } from "./lib.mjs";

const TIMEOUT_MS = 60_000;
const sessionIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function prepareSeedCommodore({ api, consoleDir, fakeDir, commodoreId }) {
  const cwd = path.join(realpathSync(consoleDir), "commodore", commodoreId);
  const sdkDir = path.join(fakeDir, "sdk-mcp");
  const post = (route, body) => api("POST", `/api/v1/commodore/${route}`, { commodoreId, ...body });

  async function idleState() {
    const state = await post("state");
    const { run } = state;
    if (run?.phase === "off" || run?.phase === "error") throw new Error(`Commodore ${commodoreId} is ${run.phase}: ${run.reason ?? "not ready"}`);
    return run?.phase === "idle" && run.session ? state : null;
  }

  const messageAndWait = async (text) => {
    const { entry } = await post("message", { text });
    if (!Number.isInteger(entry?.seq)) throw new Error(`missing message sequence for ${commodoreId}`);
    await until(async () => {
      const { entries } = await post("transcript");
      // A turn already in flight can finish after the message was queued. Require the wake that took the message.
      const wake = entries.findLast((row) => row.seq > entry.seq && row.kind === "wake" && row.reasons.some((reason) => reason === "message" || reason.startsWith("message:")));
      const result = wake && entries.find((row) => row.seq > wake.seq && row.kind === "result");
      if (result && (result.outcome !== "ok" || result.costUsd !== 0)) {
        throw new Error(`fake Commodore ${commodoreId} turn "${text}" did not complete successfully at zero cost: ${result.error ?? result.outcome}`);
      }
      const state = await idleState();
      return result && state;
    }, TIMEOUT_MS, `completed fake Commodore ${commodoreId} turn "${text}"`);
  };

  function launch() {
    const rows = readFileSync(path.join(fakeDir, "log.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
    const index = rows.findLastIndex((row) => row.event === "launch" && row.mode === "sdk" && row.cwd === cwd);
    const pid = rows[index]?.pid;
    if (!pid || rows.slice(index + 1).some((row) => row.event === "exit" && row.pid === pid)) {
      throw new Error(`no live fake SDK launch for Commodore ${commodoreId}`);
    }
    // A resident launch may pass neither --session-id nor --resume. The tools report has the fake's effective ID.
    const report = JSON.parse(readFileSync(path.join(sdkDir, `tools-${pid}.json`), "utf8"));
    if (report.pid !== pid || report.cwd !== cwd || !sessionIdPattern.test(report.sessionId) || !Array.isArray(report.servers?.["fleet-commodore"]?.tools)) {
      throw new Error(`no ready fleet-commodore SDK session for Commodore ${commodoreId}`);
    }
    return { pid, sessionId: report.sessionId };
  }

  // Do not queue any fixture during preparation: a pending description turn can run before this message.
  await messageAndWait("Prepare synthetic seed session");
  launch();

  async function scriptedTurn(file, contents, text) {
    // Refuse a leftover request instead of overwriting it or falling back to the shared file.
    writeFileSync(file, contents, { flag: "wx", mode: 0o600 });
    try {
      await messageAndWait(text);
    } finally {
      rmSync(file, { force: true });
    }
  }

  return {
    async call(calls, text) {
      const { theaterIds } = await until(idleState, TIMEOUT_MS, `idle Commodore ${commodoreId} before "${text}"`);
      for (const { server, tool, args } of calls) {
        if (server === "fleet-commodore" && tool === "objective_run" && args?.action === "add" && !theaterIds?.includes(args.theaterId)) {
          throw new Error(`seed Theater ${args.theaterId ?? "(missing)"} is not owned by Commodore ${commodoreId}`);
        }
      }
      const { pid, sessionId } = launch();
      const before = new Set(readdirSync(sdkDir));
      await scriptedTurn(path.join(fakeDir, `sdk-calls-${sessionId}`), JSON.stringify({ sessionId, calls }), text);
      const reports = readdirSync(sdkDir).filter((name) => !before.has(name) && name.startsWith("calls-") && name.endsWith(`-${pid}.json`));
      if (reports.length !== 1) throw new Error(`expected one SDK report for ${commodoreId} turn "${text}", got ${reports.length}`);
      const report = JSON.parse(readFileSync(path.join(sdkDir, reports[0]), "utf8"));
      if (report.sessionId !== sessionId || report.calls.length !== calls.length) throw new Error(`incomplete SDK report for ${commodoreId} turn "${text}"`);
      return report.calls.map(({ server, tool, isError, errorCode, result }, i) => {
        if (server !== calls[i].server || tool !== calls[i].tool) throw new Error(`unexpected SDK call for ${commodoreId} turn "${text}": ${server}/${tool}`);
        if (isError || errorCode) throw new Error(`${server}/${tool} refused for ${commodoreId}: ${errorCode ?? "tool error"}`);
        return result.structuredContent ?? JSON.parse(result.content?.[0]?.text ?? "{}");
      });
    },
    async reply(reply, text) {
      await until(idleState, TIMEOUT_MS, `idle Commodore ${commodoreId} before "${text}"`);
      const { sessionId } = launch();
      await scriptedTurn(path.join(fakeDir, `reply-${sessionId}.md`), reply, text);
    },
  };
}

export async function addSeedObjectives(turn, make, commodoreId, theaterId, titles) {
  // Match the execution-only toolTitle in runtime/fleet-core/features/objectives/host/console-tools.ts.
  // Validate the whole title batch before dispatch; the tool still receives the original titles.
  const maxTitleCodePoints = 20;
  const expectedTitles = Array.from(titles, (title, i) => {
    const trimmed = typeof title === "string" ? title.trim() : "";
    if (!trimmed) throw new Error(`Seed objective title #${i + 1} must be a non-empty string after trimming`);
    if (Array.from(trimmed).length > maxTitleCodePoints) {
      throw new Error(`Seed objective title #${i + 1} exceeds ${maxTitleCodePoints} Unicode code points after trimming`);
    }
    return trimmed;
  });
  const results = await turn.call(titles.map((title) => ({
    server: "fleet-commodore", tool: "objective_run", args: { action: "add", title, theaterId },
  })), `Create ${titles.join(", ")}`);
  const owned = await make.objectives(commodoreId);
  return results.map((result, i) => {
    const found = owned.find((item) => item.id === result.objectiveId);
    if (result.ok !== true || found?.title !== expectedTitles[i] || found.theaterId !== theaterId) {
      throw new Error(`SDK result for "${titles[i]}" did not match the objective read back for Commodore ${commodoreId} in Theater ${theaterId}`);
    }
    return found;
  });
}
