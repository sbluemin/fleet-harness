import { afterEach, expect, it, vi } from "vitest";
import type { ClaudeGatewaySdkOptions, ClaudeGatewayTurn, createClaudeGatewaySdk } from "@fleet-console/agent-runtime/claude";
import { createCodexTurnBinder, FLEET_EXECUTION_SLOT_HEADER, readExecutionSlotHeader } from "@fleet-console/ai-gateway";
import { chooseRoutingModels, releaseAllRoutingSessions } from "./routing-model.js";

const first = "11111111-1111-4111-8111-111111111111";
const second = "22222222-2222-4222-8222-222222222222";

afterEach(async () => {
  vi.useRealTimers();
  await releaseAllRoutingSessions();
});

function harness() {
  let selected = "A";
  const readSelectedPin = vi.fn(() => ({ id: selected, connectionKey: selected }));
  const binder = createCodexTurnBinder({
    readSelectedPin,
    readSubscription: (pin) => pin ? { accountId: pin.id, accessToken: "synthetic" } : null,
  });
  const calls: Array<{ account: () => Promise<string>; turn: ClaudeGatewayTurn }> = [];
  const choose = (run: (account: () => Promise<string>, turn: ClaudeGatewayTurn) => Promise<void>,
    objectiveId = first, signal?: AbortSignal, model = "codex--gpt-6.2-sol") => {
    const createSdk = async (options: ClaudeGatewaySdkOptions) => {
      const header = options.env?.ANTHROPIC_CUSTOM_HEADERS?.split("\n").find(line => line.startsWith(`${FLEET_EXECUTION_SLOT_HEADER}:`));
      const slotToken = readExecutionSlotHeader(header?.split(":")[1]);
      const account = async () => {
        const result = await binder.resolveAuth({ slotHeaderPresent: !!header, ...(slotToken ? { slotToken } : {}) });
        return result.status === "ok" ? result.auth.accountId : result.reason;
      };
      return {
        async startTurn(turn: ClaudeGatewayTurn) {
          calls.push({ account, turn });
          await run(account, turn);
          return (async function* () {
            yield { type: "result", subtype: "success", structured_output: { t0: "c0", t0_difficulty: "low" } };
          })();
        },
        async dispose() {},
      };
    };
    return chooseRoutingModels({
      objectiveId, judge: { model }, ...(signal ? { signal } : {}), baseUrl: "http://127.0.0.1:9/ai-gateway",
      instructions: ["Assign."], state: {}, criteria: { c0: "opus[1m]" }, tasks: ["t0"],
      difficulty: { instructions: ["Rate."], criteria: { low: "given", medium: "local", high: "design", xhigh: "open" } },
      spawnProcess: () => { throw new Error("Unexpected spawn"); },
      codexTurns: binder, createSdk: createSdk as unknown as typeof createClaudeGatewaySdk,
    });
  };
  return { choose, calls, readSelectedPin, selectB: () => { selected = "B"; } };
}

it("keeps retries on A while a parallel judgment and the next resumed judgment use B", async () => {
  const { choose, calls, selectB } = harness();
  const seen: string[] = [];
  await choose(async (account) => {
    seen.push(await account());
    selectB();
    await choose(async (other) => { expect(await other()).toBe("B"); }, second);
    seen.push(await account());
  });
  await choose(async (account) => { seen.push(await account()); });
  expect(seen).toEqual(["A", "A", "B"]);
  expect(calls[0]!.turn.sessionId).toBeTruthy();
  expect(calls[2]!.turn.resume).toBe(calls[0]!.turn.sessionId);
  for (const call of calls) expect(await call.account()).toBe("invalid_slot");
});

it.each(["cancel", "timeout"])("releases the judgment slot on %s", async (reason) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { choose, calls } = harness();
  const controller = new AbortController();
  const pending = choose(async (_, turn) => {
    const signal = turn.abortController!.signal;
    await new Promise<void>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  }, first, controller.signal);
  const rejected = expect(pending).rejects.toThrow();
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  expect(await calls[0]!.account()).toBe("A");
  if (reason === "cancel") controller.abort();
  else vi.advanceTimersByTime(30_000);
  await rejected;
  expect(await calls[0]!.account()).toBe("invalid_slot");
});

it("does not read Codex selection for Claude judgments", async () => {
  const { choose, readSelectedPin } = harness();
  await choose(async () => {}, first, undefined, "opus[1m]");
  expect(readSelectedPin).not.toHaveBeenCalled();
});
