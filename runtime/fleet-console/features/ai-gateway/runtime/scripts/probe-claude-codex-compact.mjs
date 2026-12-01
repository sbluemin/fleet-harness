#!/usr/bin/env node
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";

const MODEL = "claude-gateway--codex--gpt-6-luna";
const URL = "https://chatgpt.com/backend-api/codex/responses";
const PRESSURE = 256_000;
const LIMIT = { requests: 14, input: 50_000, output: 12_000 };
const HELP = `Usage: node scripts/probe-claude-codex-compact.mjs --scratch-dir <owned directory> --claude-bin <absolute path> [--mode manual|auto|both] [--fixture | --confirm-live-provider --auth-path <Console auth.json>]

The installed Claude CLI talks only to a loopback Gateway, using isolated state and no hooks.
Fixture mode makes no external requests. Live mode uses the Console Codex sign-in read-only,
records actual upstream usage before inflating the test pressure, and stops on error or budget.
`;

function hash(value) { return createHash("sha256").update(value).digest("hex"); }
function sse(events) { return events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(""); }
function eventsFrom(text) {
  return text.split(/\r?\n/).flatMap(line => {
    if (!line.startsWith("data: ")) return [];
    try { return [JSON.parse(line.slice(6))]; } catch { return []; }
  });
}
function inputText(body) {
  return (body.input ?? []).flatMap(item => typeof item.content === "string"
    ? [item.content] : (item.content ?? []).map(part => part.text ?? "")).join("\n");
}
function fixtureResponse(kind, canary) {
  const id = "probe-" + randomUUID();
  const item = kind === "compact" ? { type: "compaction", encrypted_content: "fixture-checkpoint-" + canary } : undefined;
  return new Response(sse([
    { type: "response.created", response: { id, model: "gpt-6-luna" } },
    ...(item ? [{ type: "response.output_item.added", output_index: 0, item: { type: "compaction", encrypted_content: "" } }] : []),
    item ? { type: "response.output_item.done", output_index: 0, item } : {
      type: "response.output_text.delta", item_id: "fixture-output", output_index: 0, content_index: 0,
      delta: kind === "summary" ? `The durable fact is ${canary}.` : canary,
    },
    { type: "response.completed", response: { id, model: "gpt-6-luna", usage: { input_tokens: 60, output_tokens: 10 } } },
  ]), { headers: { "content-type": "text/event-stream" } });
}

async function scenario(gateway, options, mode, auth, budget) {
  const root = await mkdtemp(path.join(options.scratchDir, `${mode}-`));
  const home = path.join(root, "home");
  const config = path.join(root, "claude");
  const tmp = path.join(root, "tmp");
  const theater = path.join(root, "theater");
  await Promise.all([home, config, tmp, theater].map(dir => mkdir(dir, { mode: 0o700 })));
  const settings = path.join(config, "settings.json");
  await writeFile(settings, "{}", { mode: 0o600 });
  const canary = `FLEET-COD-${randomUUID().slice(0, 8)}`;
  const instruction = "Preserve the exact FLEET-COD identifier in the handoff.";
  const calls = [];
  let inFlight = false;
  const fetchUpstream = async (input, init) => {
    if (String(input) !== URL && input?.url !== URL) throw new Error("unexpected_upstream");
    if (inFlight || budget.stop || budget.requests >= LIMIT.requests) throw new Error("upstream_probe_budget_closed");
    const body = JSON.parse(String(init?.body));
    const text = inputText(body);
    const lastText = inputText({ input: body.input?.slice(-1) });
    const kind = body.input?.at(-1)?.type === "compaction_trigger" ? "compact"
      : /Render the compacted conversation as/.test(lastText) ? "summary"
      : body.input?.[0]?.type === "compaction" ? "replay"
      : lastText.includes("FLEET_PROBE_PRESSURE") ? "pressure" : "turn";
    inFlight = true;
    const call = { at: new Date().toISOString(), request: ++budget.requests, kind, inputTokens: null, outputTokens: null };
    calls.push(call);
    try {
      const upstream = options.fixture ? fixtureResponse(kind, canary)
        : await fetch(input, { ...init, redirect: "error", signal: AbortSignal.any([...(init?.signal ? [init.signal] : []), AbortSignal.timeout(90_000)]) });
      const raw = await upstream.text();
      call.status = upstream.status;
      const events = eventsFrom(raw);
      const complete = events.findLast(event => event.type === "response.completed");
      const usage = complete?.response?.usage;
      if (Number.isSafeInteger(usage?.input_tokens) && Number.isSafeInteger(usage?.output_tokens)) {
        // Responses includes cached input in input_tokens. Never account using rewritten SSE.
        call.inputTokens = usage.input_tokens;
        call.outputTokens = usage.output_tokens;
        budget.input += call.inputTokens;
        budget.output += call.outputTokens;
      } else budget.stop = "unknown_usage";
      if (!upstream.ok || !complete || complete.response?.status === "incomplete") budget.stop ??= "upstream_failed";
      if (budget.input >= LIMIT.input || budget.output >= LIMIT.output) budget.stop ??= "token_threshold";
      const checkpoint = kind === "compact" ? events.find(event => event.type === "response.output_item.done" && event.item?.type === "compaction")?.item.encrypted_content
        : body.input?.[0]?.type === "compaction" ? body.input[0].encrypted_content : undefined;
      call.checkpointHash = typeof checkpoint === "string" ? hash(checkpoint) : null;
      if (kind === "compact") {
        const added = events.find(event => event.type === "response.output_item.added" && event.item?.type === "compaction")?.item.encrypted_content;
        call.addedCheckpointHash = typeof added === "string" ? hash(added) : null;
        call.doneCheckpointHash = call.checkpointHash;
        call.customInstructionsSeen = text.includes(instruction) || String(body.instructions).includes(instruction);
        if (options.rawCompactDir) {
          await writeFile(path.join(options.rawCompactDir, `compact-request-${call.request}.sse`), raw, { mode: 0o600, flag: "wx" });
        }
      }
      if (kind === "replay") call.recalled = events.filter(e => e.type === "response.output_text.delta").map(e => e.delta).join("").includes(canary);
      const rewritten = kind === "pressure" && mode === "auto" && complete
        ? sse(events.map(event => ["response.created", "response.completed"].includes(event.type) && event.response
          ? { ...event, response: { ...event.response, usage: { output_tokens: 0, ...event.response.usage,
            input_tokens: PRESSURE, input_tokens_details: { cached_tokens: 0 } } } }
          : event)) : raw;
      const headers = new Headers(upstream.headers);
      headers.delete("content-encoding"); headers.delete("content-length");
      return new Response(rewritten, { status: upstream.status, headers });
    } catch (error) {
      budget.stop ??= "upstream_exception";
      throw error;
    } finally { inFlight = false; }
  };

  const router = gateway.createAiGatewayRouter({ originator: "fleet-console", readAuth: () => auth,
    fetch: fetchUpstream, compactionStore: gateway.createClaudeCodexCompactionStore({ directory: root }) });
  const server = createServer((req, res) => {
    const pathname = new globalThis.URL(req.url ?? "/", "http://127.0.0.1").pathname;
    void router.handle({ req, res, pathname }).then(handled => {
      if (!handled && !res.writableEnded) res.writeHead(404).end();
    }).catch(() => { if (!res.headersSent) res.writeHead(500); res.end(); });
  });
  let child;
  let timeout;
  const startedAt = new Date().toISOString();
  try {
    await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    const sid = randomUUID();
    child = spawn(options.claudeBin, ["--print", "--model", MODEL, "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
      "--session-id", sid, "--tools", "", "--settings", settings, "--setting-sources", "user", "--autocompact", "auto"], {
      cwd: theater,
      env: {
        HOME: home, CLAUDE_CONFIG_DIR: config, TMPDIR: tmp, CLAUDE_CODE_TMPDIR: tmp,
        PATH: "/usr/bin:/bin", FLEET_DATA_DIR: path.join(root, "fleet"),
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: "1",
        ...(mode === "auto" ? { CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "20" } : {}),
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, ANTHROPIC_API_KEY: "sk-ant-fixture-loopback-not-a-provider-key",
      }, stdio: ["pipe", "pipe", "pipe"],
    });
    child.stderr.resume();
    child.stdin.on("error", () => {});
    const prompts = [
      `Remember the exact durable identifier ${canary}. Reply STORED.`,
      mode === "manual" ? `/compact ${instruction}` : "FLEET_PROBE_PRESSURE. Reply PRESSURE_READY.",
      "What exact durable FLEET-COD identifier did I ask you to remember? Reply with it and nothing else.",
    ];
    const traces = [];
    const clientUsage = [];
    let version = null;
    let finalRecall = false;
    let failed = false;
    let sent = 0;
    const sendNext = () => {
      if (budget.stop || failed || sent === prompts.length) { child.stdin.end(); return; }
      child.stdin.write(JSON.stringify({ type: "user", session_id: sid, message: { role: "user", content: prompts[sent++] } }) + "\n");
    };
    createInterface({ input: child.stdout }).on("line", line => {
      let event;
      try { event = JSON.parse(line); } catch { return; }
      if (event.type === "system" && event.subtype === "init") version = event.claude_code_version ?? null;
      if (event.type === "system" && event.subtype === "compact_boundary") traces.push(event.compact_metadata?.trigger);
      if (event.type === "result") {
        failed ||= event.is_error === true;
        clientUsage.push(event.usage?.input_tokens ?? null);
        if (sent === prompts.length) finalRecall = String(event.result).includes(canary);
        sendNext();
      }
    });
    timeout = setTimeout(() => child.kill("SIGKILL"), 120_000);
    sendNext();
    const exit = await new Promise((resolve, reject) => { child.once("error", reject); child.once("close", resolve); });
    const compact = calls.find(call => call.kind === "compact");
    const replay = calls.find(call => call.kind === "replay" && call.checkpointHash && call.checkpointHash === compact?.checkpointHash);
    return { run: options.fixture ? null : mode === "manual" ? 1 : 2, mode, startedAt, version, exit,
      boundaryObserved: traces.includes(mode), nativeCompaction: Boolean(compact?.checkpointHash),
      customInstructionsSeen: mode === "manual" ? compact?.customInstructionsSeen ?? false : null,
      checkpointReplayed: Boolean(replay), finalRecall, clientUsage, calls,
      success: exit === 0 && !failed && !budget.stop && traces.includes(mode) && Boolean(replay?.recalled) && finalRecall
        && (mode === "auto" || compact?.customInstructionsSeen === true),
    };
  } finally {
    clearTimeout(timeout);
    if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    server.closeAllConnections();
    server.close();
    router.dispose();
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    help: { type: "boolean" }, fixture: { type: "boolean" }, "confirm-live-provider": { type: "boolean" },
    "scratch-dir": { type: "string" }, "claude-bin": { type: "string" }, "auth-path": { type: "string" },
    mode: { type: "string", default: "both" }, "prior-ledger": { type: "string" }, "raw-compact-dir": { type: "string" },
  } });
  if (values.help) { process.stdout.write(HELP); return; }
  const fixture = values.fixture === true;
  if (fixture === (values["confirm-live-provider"] === true) || !["manual", "auto", "both"].includes(values.mode)
      || !path.isAbsolute(values["scratch-dir"] ?? "") || !path.isAbsolute(values["claude-bin"] ?? "")
      || (!fixture && !path.isAbsolute(values["auth-path"] ?? ""))) throw new Error("invalid_probe_options");
  const scratchDir = await realpath(values["scratch-dir"]);
  const rawCompactDir = values["raw-compact-dir"] ? await realpath(values["raw-compact-dir"]) : undefined;
  const prior = values["prior-ledger"] ? JSON.parse(await readFile(values["prior-ledger"], "utf8")) : undefined;
  if (prior && (fixture || values.mode !== "auto" || prior.fixture !== false || prior.model !== MODEL
      || prior.scenarios?.length !== 1 || prior.scenarios[0]?.mode !== "manual" || !rawCompactDir
      || !["requests", "input", "output"].every(key => Number.isSafeInteger(prior.budget?.[key])
        && prior.budget[key] >= 0 && prior.budget[key] < LIMIT[key]))) throw new Error("invalid_prior_ledger");
  const claudeBin = await realpath(values["claude-bin"]);
  const gateway = await import("../dist/index.js");
  let auth = { accessToken: "fixture-not-a-provider-token", accountId: "fixture-account" };
  if (!fixture) {
    const codex = gateway.createCodexOAuth({ authService: gateway.createProviderAuthService({ authPath: values["auth-path"] }),
      fetch: async () => { throw new Error("auth_probe_is_read_only"); } });
    auth = await codex.readSubscription().finally(() => codex.dispose());
    if (!auth) throw new Error("codex_sign_in_unavailable");
  }
  const runDir = await mkdtemp(path.join(scratchDir, "fleet-codex-compact-"));
  await chmod(runDir, 0o700);
  const budget = { requests: prior?.budget.requests ?? 0, input: prior?.budget.input ?? 0, output: prior?.budget.output ?? 0, stop: null };
  const priorUsage = { ...budget };
  const result = { fixture, model: MODEL, scenarios: [], priorUsage, budget,
    pressure: "The isolated CLI threshold is lowered and only the loopback response usage is amplified; the production gateway receives the compact request unchanged." };
  for (const mode of ["manual", "auto"]) {
    if (values.mode !== "both" && values.mode !== mode) continue;
    if (budget.stop || result.scenarios.some(entry => !entry.success)) break;
    let completed;
    try { completed = await scenario(gateway, { fixture, claudeBin, scratchDir: runDir, rawCompactDir }, mode, auth, budget); }
    catch { budget.stop ??= "probe_error"; completed = { mode, success: false }; }
    result.scenarios.push(completed);
  }
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (!result.scenarios.length || result.scenarios.some(entry => !entry.success)) process.exitCode = 1;
}

await main().catch(error => {
  process.stderr.write(`Compact probe did not start (${error instanceof Error ? error.name : "unknown"}).\n${HELP}`);
  process.exitCode = 2;
});
