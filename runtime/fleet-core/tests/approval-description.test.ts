import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createApprovalCore } from "@fleet-console/approval";
import type { CommodoreEvent } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { DEFAULT_EXPERIMENT_SETTINGS } from "@fleet-console/protocol/features/settings/shared/experiments";
import { afterEach, expect, it, vi } from "vitest";

import { APPROVAL_ANSWER_PATH, createApprovalRouter } from "../core/host/bootstrap/approval-routes.js";
import { bindDescriptionProposals } from "../features/commodore/host/description-proposals.js";
import { createCommodoreStore as createHostStore } from "../features/commodore/host/store.js";
import { COALESCE_MS, createCommodoreSupervisor } from "../features/commodore/host/supervisor.js";
import { createCommodoreTools } from "../features/commodore/host/tools.js";
import type { ConsoleResidentAgentHost } from "../features/execution/host/agent/console-resident.js";

/**
 * 설명 제안의 저장·권한·깨움 경계.
 * 타인 대상은 승인 전에는 반영되지 않고, 사람 라우트가 아닌 곳(꺼진 인가·사령관 도구)은 승인하지 못하며, 같은 대상의 새 제안이 이전 것을 밀어낸다.
 * 제안자는 자기 제안만 거두고, 남의 제안은 거절된다.
 * 자기 대상 `propose` 는 승인 없이 즉시 저장·방송하되 자신을 깨우거나 대기 중인 타인의 제안을 밀어내지 않고, 이후 사람이 승인한 문안이 우선한다.
 */

const dirs: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

it("does not apply a description until the person approves, and a new proposal replaces the open one", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-approval-"));
  dirs.push(root);
  const ids = ["a", "b", "c"];
  for (const id of ids) fs.mkdirSync(path.join(root, id));
  const store = createHostStore({
    dirOf: (id) => ids.includes(id) ? path.join(root, id) : null,
    theatersOf: () => [{ path: root }],
    theaterIdsOf: () => ["t"],
    emit: () => {},
  });
  const filePath = path.join(root, "approvals", "requests.json");
  let body: unknown;
  let result = { status: 0, value: {} as { request?: { status?: string }; error?: string } };
  let authorized = true;

  const open = () => {
    const core = createApprovalCore({ filePath: () => filePath });
    const known = (id: string) => ids.includes(id);
    const binding = bindDescriptionProposals({ core, store, known });
    const router = createApprovalRouter({
      core,
      isAuthorized: () => authorized,
      readJsonBody: async () => body,
      writeJson: (_res, status, value) => { result = { status, value: value as typeof result.value }; },
    });
    return { core, binding, router };
  };
  let opened = open();
  const answer = async (id: string, decision: "approve" | "reject") => {
    body = { id, decision };
    await opened.router({ req: { method: "POST" } as never, res: {} as never, pathname: APPROVAL_ANSWER_PATH });
    return result;
  };

  const tools = Object.fromEntries(createCommodoreTools({
    commodoreId: "a", theaterRoot: root, store, proposals: opened.binding.forCommodore("a"),
  }).map((tool) => [tool.name, tool]));
  expect(tools.description).toBeDefined();
  expect(Object.keys(tools.description!.actionSchema?.actions ?? {})).toEqual(["read", "propose", "proposals", "withdraw"]);
  expect(Object.keys(tools)).not.toContain("intel");
  expect(Object.keys(tools)).not.toContain("propose_description");
  expect(Object.keys(tools).some((name) => name.includes("answer") || name.includes("approve"))).toBe(false);

  const propose = async (text: string) => ((await tools.description!.execute({ action: "propose", targetId: "b", text }, { cwd: root })) as { structuredContent: { id: string; status: string } }).structuredContent;
  const first = await propose("Ship the smaller fix.");
  expect(store.read("b")?.description).toMatchObject({ text: "", rev: 0 });
  const secondResult = opened.binding.forCommodore("c").propose("b", "Ship the larger fix.");
  expect(secondResult.kind).toBe("pending");
  if (secondResult.kind !== "pending") throw new Error("expected pending");
  const second = secondResult.request;
  expect(store.read("b")?.description).toMatchObject({ text: "", rev: 0 });
  expect(opened.binding.forCommodore("a").list()).toEqual([]);
  expect(second.payload).toMatchObject({ replaced: true });
  expect(opened.binding.forCommodore("c").list().map((request) => request.id)).toEqual([second.id]);
  const refused = await tools.description!.execute({ action: "withdraw", id: second.id }, { cwd: root }) as { isError: boolean; structuredContent: { error?: string } };
  expect(refused.isError).toBe(true);
  expect(refused.structuredContent.error).toBe("not_proposer");
  expect(opened.binding.forCommodore("c").list().map((request) => request.id)).toEqual([second.id]);

  store.setDescription("b", "The person wrote this.");
  authorized = false;
  expect((await answer(second.id, "approve")).status).toBe(401);
  expect(store.read("b")?.description.text).toBe("The person wrote this.");
  authorized = true;
  const approved = await answer(second.id, "approve");
  expect(approved.status).toBe(200);
  expect(approved.value.request?.status).toBe("approved");
  expect(store.read("b")?.description).toMatchObject({ text: "Ship the larger fix.", rev: 2 });
  expect((await answer(first.id, "approve")).status).toBe(404);
  expect((await answer(second.id, "approve")).value.error).toBe("unknown_request");

  const own = await propose("A later wording.");
  expect(store.read("b")?.description.text).toBe("Ship the larger fix.");
  const withdrawn = await tools.description!.execute({ action: "withdraw", id: own.id }, { cwd: root }) as { isError: boolean; structuredContent: { status?: string; reason?: string } };
  expect(withdrawn.isError).toBe(false);
  expect(withdrawn.structuredContent).toMatchObject({ status: "withdrawn", reason: "proposer" });
  expect(store.read("b")?.description.text).toBe("Ship the larger fix.");
  expect(opened.binding.forCommodore("a").list()).toEqual([]);

  opened.binding.dispose();
  opened.core.dispose();
});

it("applies self-targeted propose immediately without waking self or displacing another pending proposal, and lets a later approval take precedence", async () => {
  vi.useFakeTimers();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-approval-self-"));
  dirs.push(root);
  const ids = ["a", "c"];
  for (const id of ids) fs.mkdirSync(path.join(root, id));
  const emitted: CommodoreEvent[] = [];
  const store = createHostStore({
    dirOf: (id) => ids.includes(id) ? path.join(root, id) : null,
    commodoreIds: () => ids,
    theatersOf: () => [{ path: root }],
    theaterIdsOf: () => ["t"],
    emit: (event) => emitted.push(event),
  });
  const core = createApprovalCore({ filePath: () => path.join(root, "approvals", "requests.json") });
  const settled: Array<{ proposerId: string; status: string; reason?: string }> = [];
  const replaced: string[] = [];
  let onSettled: (proposerId: string, status: string, reason?: string) => void = () => {};
  const binding = bindDescriptionProposals({
    core,
    store,
    known: (id) => ids.includes(id),
    onSettled: (proposerId, status, reason) => {
      settled.push({ proposerId, status, ...(reason ? { reason } : {}) });
      onSettled(proposerId, status, reason);
    },
    onReplaced: (proposerId) => replaced.push(proposerId),
  });
  let body: unknown;
  let routeResult = { status: 0, value: {} as { request?: { status?: string }; error?: string } };
  const router = createApprovalRouter({
    core,
    isAuthorized: () => true,
    readJsonBody: async () => body,
    writeJson: (_res, status, value) => { routeResult = { status, value: value as typeof routeResult.value }; },
  });
  const answer = async (id: string, decision: "approve" | "reject") => {
    body = { id, decision };
    await router({ req: { method: "POST" } as never, res: {} as never, pathname: APPROVAL_ANSWER_PATH });
    return routeResult;
  };

  const sentByCommodore = new Map<string, string[]>();
  let selfEditResult: { isError?: boolean; structuredContent?: Record<string, unknown> } | undefined;
  let unchangedResult: { isError?: boolean; structuredContent?: Record<string, unknown> } | undefined;
  const agent: ConsoleResidentAgentHost = {
    createSession: async (options) => {
      const commodoreId = options.callerSessionId?.replace(/^commodore:/, "") ?? "";
      const descriptionTool = options.tools?.custom?.flatMap((group) => group.tools).find((tool) => tool.name === "description");
      const sent = sentByCommodore.get(commodoreId) ?? [];
      sentByCommodore.set(commodoreId, sent);
      return {
        send: async (input) => {
          sent.push(typeof input === "string" ? input : "");
          if (commodoreId === "a" && sent.length === 1) {
            if (!descriptionTool) throw new Error("missing description tool");
            selfEditResult = await descriptionTool.execute({ action: "propose", targetId: "a", text: "Self wording from A." }, { cwd: root }) as { isError?: boolean; structuredContent?: Record<string, unknown> };
            unchangedResult = await descriptionTool.execute({ action: "propose", targetId: "a", text: "Self wording from A." }, { cwd: root }) as { isError?: boolean; structuredContent?: Record<string, unknown> };
          }
          options.onEvent?.({ kind: "text", text: "ok" });
          options.onEvent?.({ kind: "result", isError: false, source: "message", usage: { inputTokens: 10, outputTokens: 5, costUsd: 0, contextTokens: 10 } });
        },
        steer: () => false,
        cancel: () => {},
        dispose: async () => {},
      };
    },
  };

  const supervisor = createCommodoreSupervisor({
    store,
    agent,
    theaterIds: () => ["t"],
    cwd: (id) => ids.includes(id) ? path.join(root, id) : null,
    theater: () => ({ label: "test", root }),
    experiments: () => ({ ...DEFAULT_EXPERIMENT_SETTINGS, commodore: true }),
    proposals: (commodoreId) => binding.forCommodore(commodoreId),
    board: () => ({
      tools: () => [],
      watch: () => ({ dispose() {}, recount: () => new Map(), empty: () => false, scope: () => null, brief: () => null, attribute: (tool) => tool }),
      objective: () => null,
    }),
    emit: () => {},
  });
  onSettled = (proposerId, status, reason) => supervisor.noteProposal(proposerId, "description-proposal", reason ?? status);

  try {
    supervisor.sync("started");
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);

    // 1. 타인(c)이 a의 설명 변경을 제안 — 승인 전에는 반영되지 않고 a도 깨어나지 않는다.
    const pendingForA = binding.forCommodore("c").propose("a", "Approved wording from C.");
    expect(pendingForA.kind).toBe("pending");
    if (pendingForA.kind !== "pending") throw new Error("expected pending");
    expect(store.read("a")?.description).toMatchObject({ text: "", rev: 0 });
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
    expect(sentByCommodore.get("a") ?? []).toEqual([]);

    // 2. a가 자신의 턴 안에서 propose(targetId: "a") 호출 — 즉시 저장·방송되지만 자기 깨움도 없고 c의 대기 제안도 그대로 남는다.
    emitted.length = 0;
    store.transcriptAppend("a", { kind: "message", text: "Update your own description." });
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
    expect(sentByCommodore.get("a")).toHaveLength(1);
    expect(selfEditResult?.isError).not.toBe(true);
    expect(selfEditResult?.structuredContent).toEqual({
      targetId: "a",
      status: "applied",
      rev: 1,
      updatedAt: expect.any(String),
    });
    expect(unchangedResult?.isError).toBe(true);
    expect(unchangedResult?.structuredContent).toEqual({ error: "unchanged" });
    expect(store.read("a")?.description).toMatchObject({ text: "Self wording from A.", rev: 1 });
    const persisted = JSON.parse(fs.readFileSync(path.join(root, "a", "state.json"), "utf8")) as { description: Record<string, unknown> };
    expect(persisted.description).toMatchObject({ text: "Self wording from A.", rev: 1 });
    expect(Object.keys(persisted.description).sort()).toEqual(["rev", "text", "updatedAt"]);
    expect(emitted.some((event) => event.op === "state" && event.commodoreId === "a" && event.change === "description" && event.state.description.text === "Self wording from A." && event.state.description.rev === 1)).toBe(true);
    expect(core.snapshot().requests.map((request) => request.id)).toEqual([pendingForA.request.id]);
    expect(binding.forCommodore("c").list().map((request) => request.id)).toEqual([pendingForA.request.id]);
    expect(binding.forCommodore("a").list()).toEqual([]);
    expect(replaced).toEqual([]);
    expect(settled).toEqual([]);

    // 턴 종료 뒤 시간이 지나도 자기 수정으로 다시 깨어나지 않는다.
    await vi.advanceTimersByTimeAsync(COALESCE_MS * 2);
    expect(sentByCommodore.get("a")).toHaveLength(1);
    const wakesAfterSelf = store.transcriptRead("a").entries.flatMap((entry) => entry.kind === "wake" ? [entry.reasons] : []);
    expect(wakesAfterSelf).toEqual([["message"]]);

    // 3. 이후 사람이 대기 중이던 c의 제안을 승인하면 승인한 문안이 우선 반영되고 a가 description changed로 깨어난다.
    const approved = await answer(pendingForA.request.id, "approve");
    expect(approved.status).toBe(200);
    expect(approved.value.request?.status).toBe("approved");
    expect(store.read("a")?.description).toMatchObject({ text: "Approved wording from C.", rev: 2 });
    expect(settled).toEqual([{ proposerId: "c", status: "approved" }]);

    await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
    expect(sentByCommodore.get("a")).toHaveLength(2);
    expect(sentByCommodore.get("a")!.at(-1)).toContain("description changed: rev 2");
    const wakesAfterApprove = store.transcriptRead("a").entries.flatMap((entry) => entry.kind === "wake" ? [entry.reasons] : []);
    expect(wakesAfterApprove).toEqual([["message"], ["description", "rotated"]]);
  } finally {
    await supervisor.dispose();
    binding.dispose();
    core.dispose();
  }
});
