import { createWorkbench, createWorkbenchRoutes } from "../features/workbench/host/index.js";
import { createWorkbenchStore } from "../features/workbench/host/store.js";
import { commodoreErrorResponse } from "../features/commodore/host/errors.js";
import { CONSOLE_DATA_FILES } from "@fleet-console/protocol/lifecycle/console-data";
import { createSendReceipts } from "../features/execution/host/send-receipts.js";
import { openUIFeedbackNote } from "@fleet-console/openui/feedback";
import type { CommodoreRouteContext } from "../features/commodore/host/routes.js";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createLaunchAttachmentStore } from "../features/execution/host/agent/launch-attachments.js";
import { MAX_COMMODORE_MESSAGE_IMAGE_BYTES, MAX_COMMODORE_SESSION_IMAGE_BYTES, MAX_COMMODORE_TURN_IMAGE_BYTES } from "@fleet-console/protocol/features/commodore/shared/contracts/attachment-budget";
import type { AgentEvent, AgentInput } from "../features/execution/shared/agent.js";
import { CONVERSATION_REFERENCE_MARK as MARK } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import { resolveRosterCoordinate, type ModelCoordinate } from "@fleet-console/protocol/features/models/shared/models";
import { defineConsoleTool } from "../features/execution/shared/actions.js";
import { DEFAULT_EXPERIMENT_SETTINGS, resolveExperimentSettings } from "@fleet-console/protocol/features/settings/shared/experiments";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { commodoreActive, createCommodoreRoutes, type CommodoreRouteHooks } from "../features/commodore/host/routes.js";
import { commodoreTranscriptEntrySchema } from "../features/commodore/host/schemas/types.js";
import { commodoreLastMessage, previewPlainText } from "@fleet-console/protocol/features/commodore/shared/last-message";
import { createConsoleResidentAgentHost, type ConsoleResidentAgentHost as AgentHost, type ConsoleResidentOptions as AgentSessionOptions } from "../features/execution/host/agent/console-resident.js";
import type { AgyProcessSpawner } from "@fleet-console/agent-runtime/antigravity";
import type { ClaudeMessage, ClaudeSdk } from "@fleet-console/agent-runtime/claude";
import { createCommodoreEntities } from "../features/commodore/host/entities.js";
import { commodoreScreenEvent, createCommodoreFeature, createCommodoreOwnership } from "../features/commodore/host/index.js";
import { createModelRosterHost } from "../features/models/host/model-roster.js";
import { createCommodoreCreator } from "../features/commodore/host/creation.js";
import { createCommodoreManagementTools } from "../features/commodore/host/console-tools.js";
import { appendAdmiralDelegation, appendAdmiralTaskforceDelegation, createCommodoreMessenger } from "../features/commodore/host/messaging.js";
import { createCommodorePluginAuth } from "../features/commodore/host/plugin-auth.js";
import { createCommodoreDeletion } from "../features/commodore/host/deletion.js";
import { createCommodorePlugins } from "../features/commodore/host/plugins.js";
import { admiralSessionPlugins, objectiveSessionPlugins, MAX_PLUGIN_README_BYTES } from "@fleet-console/protocol/features/commodore/shared/contracts/plugins";
import { workspaceHash } from "../features/commodore/host/theaters/theater-domain.js";
import { createCommodoreSession } from "../features/commodore/host/session.js";
import { ADMIRAL_DELEGATION_MARK, commodoreSystemPrompt, errandNote, messagePromptText, type CommodoreVoice } from "../features/commodore/host/prompt.js";
import { createCommodoreTools } from "../features/commodore/host/tools.js";
import { createTaskforceStore } from "../features/commodore/host/taskforce/store.js";
import { createCommodoreStore as createHostStore, type CommodoreStoreOptions } from "../features/commodore/host/store.js";
import { createObjectiveStore } from "../features/objectives/host/store.js";
import { createCommodoreBoardTools } from "../features/objectives/host/console-tools.js";
import { cliBlockedMessageSeqs, undeliveredMessageSeqs } from "@fleet-console/protocol/features/commodore/shared/contracts/delivery";
import { COALESCE_MS, COMMODORE_IDLE_ROTATE_MS, createCommodoreSupervisor as createHostSupervisor, RETRY_DELAYS_MS, TF_PERSON_QUIET_MS, RETRY_STEADY_MS, type CommodoreSupervisorDeps } from "../features/commodore/host/supervisor.js";
import { COMMANDER_REST_MS, restClock } from "@fleet-console/protocol/features/objectives/shared/board-state";
import { commodoreCompactAt, MAX_TRANSCRIPT_PAGE, MAX_TRANSCRIPT_TEXT, type CommodoreEvent, type CommodoreLiveEvent, type CommodoreReport, type CommodoreTranscriptEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { CommodoreAdmiralLine } from "@fleet-console/protocol/features/commodore/shared/admiral-exchange";
import type { Objective, ObjectiveEvent } from "@fleet-console/protocol/features/objectives/shared/types";
import type { CommodoreAttachmentReader, CommodoreTurnBindings } from "../features/objectives/shared/commodore-board.js";
import type { ConsoleMcpTool } from "../features/execution/shared/tools.js";
import { BLOCK_MS, createCommodoreBoardWatch, SETTLE_CHECK_MS, SETTLE_MS, STALL_CHECK_MS, type CommodoreBoardWatchDeps } from "../features/objectives/host/commodore-board.js";

const COMMODORE_CLEAR_VECTOR = JSON.parse(
  fs.readFileSync(
    new URL("../../fleet-protocol/features/commodore/shared/vectors/commodore-clear-state.json", import.meta.url),
    "utf8",
  ),
) as { readonly state: Record<string, unknown> };

function normalizeCommodoreStateForVector(raw: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = structuredClone(raw);
  if (Array.isArray(next.intel)) {
    next.intel = next.intel.map((item: Record<string, unknown>, i: number) => ({ ...item, id: `intel-${i + 1}` }));
  }
  if (Array.isArray(next.routines)) {
    next.routines = next.routines.map((item: Record<string, unknown>, i: number) => ({ ...item, id: `routine-${i + 1}` }));
  }
  if (Array.isArray(next.asks)) {
    next.asks = next.asks.map((item: Record<string, unknown>, i: number) => ({
      ...item,
      id: `ask-${i + 1}`,
      ...(Array.isArray(item.questions)
        ? { questions: item.questions.map((q: Record<string, unknown>, j: number) => ({ ...q, id: `q-${j + 1}` })) }
        : {}),
    }));
  }
  return next;
}

/** 이 파일의 단일 Theater fixture. 제품 저장소는 경로를 노출하지 않는 색인 포트를 받는다. */
function createCommodoreStore(options: Omit<CommodoreStoreOptions, "theatersOf" | "theaterIdsOf">) {
  return createHostStore({ ...options, theatersOf: (id) => [{ path: options.dirOf(id) ?? "/unavailable" }], theaterIdsOf: () => ["t1"] });
}

/** 기존 대표 시나리오는 실제 보드 어댑터와 feature의 SDK 경계를 함께 검증한다. */
function createCommodoreSupervisor(deps: Omit<CommodoreSupervisorDeps, "board" | "theaterIds" | "cwd"> & CommodoreBoardWatchDeps & {
  boardTools(theaterId: string, read: CommodoreAttachmentReader): readonly ConsoleMcpTool[];
}) {
  return createHostSupervisor({ ...deps, theaterIds: () => ["t1"], cwd: (id) => deps.store.read(id) ? deps.theater(id, "t1")?.root ?? null : null, board: () => ({
    tools: (theaterId, turn) => deps.boardTools(theaterId, turn.readAttachments),
    watch: (theaterId, sink) => createCommodoreBoardWatch(deps, theaterId, sink),
    objective: (theaterId, id) => {
      const objective = deps.objectives(theaterId).find((objective) => objective.id === id && !objective.removed);
      return objective ? { id: objective.id, commodoreId: theaterId, title: objective.title } : null;
    },
  }) });
}

/**
 * 사령관 Theater 상태의 필수 계약 — 보드 곁 `commodore/` 에 한 건으로 영속되고, 지시 개정은 본문이 바뀔 때만 오르며,
 * 자율 운영은 Theater 별로 켜고 끄며, 기록은 덧붙인 순서대로 쪽을 나눠 읽힌다.
 */

/** 조립처럼 사령관 기능에 화면 배치를 물리고 두 기능의 경로를 함께 세운다. */
function createWithWorkbench(layoutFile: string, deps: Omit<Parameters<typeof createCommodoreFeature>[0], "workbench">) {
  const workbench = createWorkbench({ file: () => layoutFile, oldSidebarFile: () => `${layoutFile}.old`, events: deps.events });
  const feature = createCommodoreFeature({ ...deps, workbench });
  const layoutRoutes = createWorkbenchRoutes({
    workbench, rows: feature.sidebarRows, snapshot: feature.listSnapshot, canWriteConversation: () => true,
    describeRowError: commodoreErrorResponse, http: deps.http, security: deps.security,
  });
  return { ...feature, routes: [...feature.routes, ...Object.entries(layoutRoutes).map(([route, handler]) => ({ name: route.slice("/api/v1/".length), method: "POST" as const, handler }))] };
}

/** 저장된 배치에 적힌 이 Console의 행 차례. */
const savedOrder = (store: ReturnType<typeof createWorkbenchStore>) => store.load().fleetSidebar?.order.map((row) => row.commodoreId) ?? [];
const homeRow = (commodoreId: string) => ({ consoleId: "home", commodoreId });

const TEST_HOUR_MS = 60 * 60_000;
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

it("persists UUID section order through the public route without rewriting entity state or no-op settings", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-commodore-order-"));
  dirs.push(dir);
  const layoutFile = path.join(dir, "workbench.json");
  const openLayout = () => createWorkbenchStore(() => layoutFile);
  const stored = openLayout();
  let body: unknown;
  let result: { status: number; value: any };
  let authorized = true;
  const events: CommodoreEvent[] = [];
  const sidebarEvents: unknown[] = [];
  // 지휘관 로스터는 살아 있는 두 모델만 담는다 — 제거된 모델의 저장값은 기존 로스터 폴백으로 선다.
  const launchRoster = [{ id: "provider:codex", label: "Codex", rows: [
    { id: "codex--gpt-6.2-sol", label: "Sol", launch: { model: "codex--gpt-6.2-sol" } },
    { id: "codex--gpt-6.3-astra", label: "Astra", launch: { model: "codex--gpt-6.3-astra" } },
  ] }];
  const models = {
    personModel: createModelRosterHost({}).personModel,
    roster: () => launchRoster,
    resolve: (stored: ModelCoordinate) => {
      const resolved = resolveRosterCoordinate(launchRoster, stored);
      return { ...resolved, wireModel: resolved.model };
    },
    pinClaudeVersion: async (model: string) => model,
    enabled: () => null,
  };
  const create = () => createWithWorkbench(layoutFile, {
    paths: { fleetDataDir: dir, consoleDataDir: dir, consoleFile: (name) => path.join(dir, CONSOLE_DATA_FILES[name]), resolveCommodoreTheaterPath: () => null, resolveObjectiveOwner: () => null, listCommodoreTheaters: () => [], workspaceHash,
      canonicalizeTheaterPath: (cwd) => fs.realpathSync.native(cwd),
      withDirectoryLock: (_lock, run) => run(),
    },
    events: { registerSseChannel: () => () => {}, subscribe: () => () => {}, publish: (channel, value) => { if (channel === "commodore-sidebar") sidebarEvents.push(value); else events.push(value as CommodoreEvent); } },
    http: { readJsonBody: async () => body, writeJson: (_res: unknown, status: number, value: unknown) => { result = { status, value }; } } as never,
    security: { isTerminalAuthorized: () => authorized } as never,
    agent: { resolveExecutablePath: async () => { throw new Error("unexpected_agent_launch"); } } as never,
    experiments: undefined, models: models as never, attachments: undefined,
  });
  let feature = create();
  const route = async (name: string, input: unknown = {}) => {
    body = input;
    const target = feature.routes.find((candidate) => candidate.name === `commodore/${name}`)!;
    await target.handler({ req: { method: target.method } as never, res: {} as never, pathname: `/api/v1/${target.name}` });
    return result!;
  };
  try {
    // 사령관이 없어도 서버 공유 레이아웃은 저장·방송한다. 기존 순서 계약에 영속 관계의 방어를 함께 얹는다.
    authorized = false;
    expect((await route("sidebar", { op: "create", name: "Work" })).status).toBe(401);
    expect(fs.existsSync(layoutFile)).toBe(false);
    authorized = true;
    expect((await route("sidebar", { op: "create", name: " " })).status).toBe(400);
    const emptySection = (await route("sidebar", { op: "create", name: "Work" })).value.createdSectionId;
    expect(sidebarEvents).toEqual([{ op: "changed" }]);
    expect((await route("list")).value).toMatchObject({ commodores: [], sidebarLayout: { sections: [{ id: emptySection, name: "Work", collapsed: false }] } });
    const a = (await route("create", { alias: "A" })).value.commodoreId;
    const b = (await route("create", { alias: "B" })).value.commodoreId;
    const c = (await route("create", { alias: "C" })).value.commodoreId;
    // 저장된 지휘관 모델이 로스터 밖이면 로스터의 기존 폴백으로 서고, 그 모델에 저장된 속도는 싣지 않는다. 저장값은 고쳐 쓰지 않는다.
    const stateFileA = path.join(dir, "commodore", a, "state.json");
    expect((await route("commander", { commodoreId: a, model: "codex--gpt-6-luna", effort: "high", speed: "fast" })).status).toBe(200);
    expect(feature.host.commander(a)).toEqual({ model: "codex--gpt-6.2-sol" });
    expect(JSON.parse(fs.readFileSync(stateFileA, "utf8"))).toMatchObject({ commanderModel: "codex--gpt-6-luna", commanderSpeed: "fast" });
    // 살아 있는 모델은 지금처럼 저장값 그대로다.
    expect((await route("commander", { commodoreId: a, model: "codex--gpt-6.2-sol", effort: "high", speed: "fast" })).status).toBe(200);
    expect(feature.host.commander(a)).toEqual({ model: "codex--gpt-6.2-sol", effort: "high", speed: "fast" });
    const ids = async () => (await route("list")).value.commodores.map((row: { commodoreId: string }) => row.commodoreId);
    const initial = await ids();
    expect(initial).toEqual([a, b, c]);
    const entityFiles = [a, b, c].map((id) => path.join(dir, "commodore", id, "state.json"));
    const before = entityFiles.map((file) => fs.readFileSync(file, "utf8"));
    authorized = false;
    expect((await route("order", { commodoreIds: [c] })).status).toBe(401);
    authorized = true;
    expect((await route("order", { commodoreIds: [c, c, a] })).status).toBe(200);
    expect(await ids()).toEqual([c, a, b]);
    expect(savedOrder(stored)).toEqual([c, a, b]);
    expect(events.at(-1)).toMatchObject({ op: "state", change: "order" });
    // 더 월드의 마을 자리는 목록 순서를 바꿔도 사령관을 따라간다.
    expect((await route("list")).value.commodores.map((row: { world?: { villageSeat?: number } }) => row.world?.villageSeat)).toEqual([2, 0, 1]);
    const bytes = fs.readFileSync(layoutFile, "utf8");
    const eventCount = events.length;
    await route("order", { commodoreIds: [c, a] });
    expect(events).toHaveLength(eventCount);
    expect(fs.readFileSync(layoutFile, "utf8")).toBe(bytes);
    // 알 수 없는 UUID는 읽을 때 무시하되, 지울 때까지 원본에 남긴다.
    const stale = "00000000-0000-4000-8000-000000000099";
    stored.update((current) => ({ ...current, fleetSidebar: { ...current.fleetSidebar!, order: [stale, c, a].map(homeRow) } }));
    const staleBytes = fs.readFileSync(layoutFile, "utf8");
    await feature.dispose();
   
    feature = create();
    expect(await ids()).toEqual([c, a, b]);
    expect(fs.readFileSync(layoutFile, "utf8")).toBe(staleBytes);
    await route("order", { commodoreIds: [stale, c, a] });
    expect(await ids()).toEqual([c, a, b]);
    expect((await route("list")).value.sidebarLayout.membership).toEqual({});
    const section = (await route("sidebar", { op: "create", name: "Review", rowId: a })).value.createdSectionId;
    expect(await ids()).toEqual([c, a, b]);
    await route("sidebar", { op: "move", rowId: b, sectionId: section, targetId: a });
    expect(await ids()).toEqual([c, b, a]);
    await route("sidebar", { op: "collapse", sectionId: section, collapsed: true });
    await route("sidebar", { op: "collapse", sectionId: null, collapsed: true });
    await route("sidebar", { op: "rename", sectionId: section, name: "Reviewed" });
    await route("sidebar", { op: "reorder", sectionId: section, direction: "down" });
    const savedLayout = (await route("list")).value.sidebarLayout;
    expect(await ids()).toEqual([c, b, a]);
    expect(savedLayout).toEqual({ sections: [{ id: emptySection, name: "Work", collapsed: false }, { id: section, name: "Reviewed", collapsed: true }], membership: { [a]: section, [b]: section }, unsectionedCollapsed: true });
    const layoutBytes = fs.readFileSync(layoutFile, "utf8");
    const notifications = sidebarEvents.length;
    await route("sidebar", { op: "collapse", sectionId: section, collapsed: true });
    expect(sidebarEvents).toHaveLength(notifications);
    expect(fs.readFileSync(layoutFile, "utf8")).toBe(layoutBytes);
    expect((await route("sidebar", { op: "delete", sectionId: section })).status).toBe(400);
    expect((await route("sidebar", { op: "move", rowId: stale, sectionId: section })).status).toBe(404);
    expect((await route("sidebar", { op: "move", rowId: a, sectionId: stale })).status).toBe(400);
    expect((await route("list")).value.sidebarLayout).toEqual(savedLayout);
    expect(fs.readFileSync(layoutFile, "utf8")).toBe(layoutBytes);
    await feature.dispose(); feature = create();
    expect((await route("list")).value.sidebarLayout).toEqual(savedLayout);
    await route("sidebar", { op: "delete", sectionId: section, confirm: true });
    expect((await route("list")).value.sidebarLayout).toEqual({ sections: [{ id: emptySection, name: "Work", collapsed: false }], membership: {}, unsectionedCollapsed: true });
    expect(await ids()).toEqual([c, b, a]);
    expect(entityFiles.map((file) => fs.readFileSync(file, "utf8"))).toEqual(before);
    // 카탈로그에서 뺀 모델을 고른 이전 판의 저장값(정준·맨 id)은 업데이트 뒤 로스터 폴백(첫 행 Sol, 속도 없음)이 아니라
    // 후속 모델로 서고, 지휘관의 강도·속도도 그대로 잇는다.
    fs.writeFileSync(stateFileA, JSON.stringify({ ...JSON.parse(fs.readFileSync(stateFileA, "utf8")), model: "gpt-6.2-astra", effort: "medium", commanderModel: "codex--gpt-6.1-sol" }));
    await feature.dispose(); feature = create();
    expect(feature.host.commander(a)).toEqual({ model: "codex--gpt-6.2-sol", effort: "high", speed: "fast" });
    expect(feature.host.coordinates(a)).toMatchObject({ model: "codex--gpt-6.3-astra" });
  } finally { await feature.dispose(); }
});

it("keeps one sidebar row order for Commodores and TaskForces", async () => {
  // 좌측 목록 한 줄의 순서 모델 — 사령관과 TF가 한 order·membership에 산다.
  // 합치기 전의 저장은 함대의 배치로 한 번 옮기며 원문을 사본에 남기고, 알 수 없는 id는 읽을 때 버리며,
  // TF 삭제는 순서와 소속에서 빠진다.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-commodore-unified-order-"));
  dirs.push(dir);
  const layoutFile = path.join(dir, "workbench.json");
  const openLayout = () => createWorkbenchStore(() => layoutFile);
  const stored = openLayout();
  let body: unknown;
  let result: { status: number; value: any };
  const authorized = true;
  const events: CommodoreEvent[] = [];
  let experiments: { readonly read: () => ReturnType<typeof resolveExperimentSettings> } | undefined = { read: () => ({ ...DEFAULT_EXPERIMENT_SETTINGS }) };
  const create = () => createWithWorkbench(layoutFile, {
    paths: { fleetDataDir: dir, consoleDataDir: dir, consoleFile: (name) => path.join(dir, CONSOLE_DATA_FILES[name]), resolveCommodoreTheaterPath: () => null, resolveObjectiveOwner: () => null, listCommodoreTheaters: () => [], workspaceHash,
      canonicalizeTheaterPath: (cwd) => fs.realpathSync.native(cwd),
      withDirectoryLock: (_lock, run) => run(),
    },
    events: { registerSseChannel: () => () => {}, subscribe: () => () => {}, publish: (channel, value) => { if (channel !== "commodore-sidebar") events.push(value as CommodoreEvent); } },
    http: { readJsonBody: async () => body, writeJson: (_res: unknown, status: number, value: unknown) => { result = { status, value }; } } as never,
    security: { isTerminalAuthorized: () => authorized } as never,
    agent: { resolveExecutablePath: async () => { throw new Error("unexpected_agent_launch"); } } as never,
    experiments, models: undefined, attachments: undefined,
  });
  let feature = create();
  const call = async (name: string, input: unknown = {}) => {
    body = input;
    const target = feature.routes.find((candidate) => candidate.name === name)!;
    await target.handler({ req: { method: target.method } as never, res: {} as never, pathname: `/api/v1/${target.name}` });
    return result!;
  };
  try {
    const a = (await call("commodore/create", { alias: "A" })).value.commodoreId as string;
    const b = (await call("commodore/create", { alias: "B" })).value.commodoreId as string;
    const tf = (await call("taskforce/create", { name: "TF", topic: "topic", members: [a, b] })).value.taskforce.id as string;
    // 저장 전부터 한 목록이다 — 새 TF는 사령관 뒤에 붙는다.
    expect((await call("commodore/list")).value.order).toEqual([a, b, tf]);
    // 순서는 두 종류의 id를 함께 든다.
    expect((await call("commodore/order", { commodoreIds: [tf, a, b] })).status).toBe(200);
    expect(savedOrder(stored)).toEqual([`taskforce:${tf}`, a, b]);
    expect((await call("commodore/list")).value.order).toEqual([tf, a, b]);
    expect((await call("commodore/list")).value.commodores.map((row: { commodoreId: string }) => row.commodoreId)).toEqual([a, b]);
    // 섹션 소속도 함께 든다.
    const section = (await call("commodore/sidebar", { op: "create", name: "Work" })).value.createdSectionId as string;
    expect((await call("commodore/sidebar", { op: "move", rowId: tf, sectionId: section })).status).toBe(200);
    expect((await call("commodore/list")).value.sidebarLayout.membership).toEqual({ [tf]: section });
    // 합치기 전의 저장은 옛 원문을 사본에 남기고 옮긴다. 저장에 없는 사령관은 뒤에 붙는다.
    const old = { order: [tf, b], sections: [{ id: section, name: "Work", collapsed: false }], membership: { [a]: section, [tf]: section }, unsectionedCollapsed: true };
    const writeOld = (extra: object) => fs.writeFileSync(layoutFile, JSON.stringify({ version: 1, sidebar: old, conversations: {}, ...extra }), { mode: 0o600 });
    writeOld({});
    await feature.dispose(); feature = create();
    expect((await call("commodore/list")).value).toMatchObject({ order: [tf, b, a], sidebarLayout: { sections: old.sections, membership: old.membership, unsectionedCollapsed: true } });
    expect(JSON.parse(fs.readFileSync(layoutFile, "utf8"))).toMatchObject({ fleetSidebar: { membership: [{ consoleId: "home", commodoreId: a, sectionId: section }, { consoleId: "home", commodoreId: `taskforce:${tf}`, sectionId: section }] } });
    expect(stored.load().sidebar).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(`${layoutFile}.old`, "utf8"))).toEqual({ version: 1, sidebar: old });
    if (process.platform !== "win32") expect(fs.statSync(`${layoutFile}.old`).mode & 0o777).toBe(fs.statSync(layoutFile).mode & 0o777);
    // 함대의 배치가 있으면 그것이 이긴다. 먼저 남긴 사본은 덮지 않는다.
    const inSection = (id: string) => ({ ...homeRow(id), sectionId: section });
    const layout = { v: 1 as const, seeded: true, sections: [{ id: section, name: "Work", collapsed: false }], membership: [inSection(a)], order: [b, a].map(homeRow), unsectionedCollapsed: false };
    writeOld({ sidebar: { order: [a] }, fleetSidebar: layout });
    await feature.dispose(); feature = create();
    expect((await call("commodore/list")).value.order).toEqual([b, a, tf]);
    expect((await call("commodore/list")).value.sidebarLayout.membership).toEqual({ [a]: section });
    // 알 수 없는 id는 읽을 때 버린다.
    const stale = "00000000-0000-4000-8000-000000000099";
    const tfRow = `taskforce:${tf}`;
    stored.update((current) => ({ ...current, fleetSidebar: { ...layout, order: [stale, b, a, tfRow].map(homeRow), membership: [stale, a, tfRow].map(inSection) } }));
    await feature.dispose(); feature = create();
    expect((await call("commodore/list")).value.order).toEqual([b, a, tf]);
    expect((await call("commodore/list")).value.sidebarLayout.membership).toEqual({ [a]: section, [tf]: section });
    // 첫 TF 열거가 일시 실패해도 저장된 TF 선두 순서([tf, b, a])와 섹션 소속을 유지한다.
    expect((await call("commodore/order", { commodoreIds: [tf, b, a] })).status).toBe(200);
    const tfSpy = vi.spyOn(feature.taskforce, "availableTaskforces").mockImplementationOnce(() => { throw new Error("transient_tf_enum_error"); });
    try {
      const recovered = await call("commodore/list");
      expect(recovered.value.order).toEqual([tf, b, a]);
      expect(recovered.value.sidebarLayout.membership).toEqual({ [a]: section, [tf]: section });
    } finally {
      tfSpy.mockRestore();
      stored.update((current) => ({ ...current, fleetSidebar: { ...current.fleetSidebar!, order: [stale, b, a, tfRow].map(homeRow) } }));
    }
    // TF 삭제는 순서와 소속에서 빠진다. 알 수 없는 id는 저장에 남고 읽을 때 버린다.
    expect((await call("taskforce/delete", { taskforceId: tf })).status).toBe(200);
    expect(savedOrder(stored)).toEqual([stale, b, a]);
    expect(JSON.parse(fs.readFileSync(`${layoutFile}.old`, "utf8"))).toEqual({ version: 1, sidebar: old });
    expect((await call("commodore/list")).value.order).toEqual([b, a]);
    expect((await call("commodore/list")).value.sidebarLayout.membership).toEqual({ [a]: section });
    // 정식 기능 승격 뒤에는 옛 false 설정이나 experiments 부재에서도 TF 경로가 항상 열린다.
    const tf2 = (await call("taskforce/create", { name: "TF2", topic: "topic", members: [a, b] })).value.taskforce.id as string;
    experiments = { read: () => ({ ...DEFAULT_EXPERIMENT_SETTINGS, taskforce: false }) };
    await feature.dispose(); feature = create();
    expect((await call("taskforce/list")).status).toBe(200);
    expect((await call("taskforce/read", { taskforceId: tf2 })).status).toBe(200);
    expect((await call("taskforce/post", { taskforceId: tf2, text: "hi" })).status).toBe(200);
    experiments = undefined;
    await feature.dispose(); feature = create();
    expect((await call("taskforce/list")).status).toBe(200);
    expect((await call("taskforce/read", { taskforceId: tf2 })).status).toBe(200);
    expect((await call("taskforce/post", { taskforceId: tf2, text: "hi again" })).status).toBe(200);
  } finally { await feature.dispose(); }
});

it("allows creation on a peer message wake and recovers unread messages after restart", async () => {
  // 기존 사람 메시지·생성 계약은 사령관 간 수신을 거치지 않는다. 연락에 따른 깨움을 도구→저장소→실행기로 검증한다.
  vi.useFakeTimers();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-commodore-messaging-")); dirs.push(dir);
  const ownership = createCommodoreOwnership({ consoleDataDir: dir, workspaceHash } as never);
  const { entities } = ownership;
  const from = ownership.create(); const to = ownership.create();
  const store = createHostStore({ dirOf: entities.dirOf, commodoreIds: entities.ids, theatersOf: entities.theatersOf, theaterIdsOf: ownership.theaterIds, emit: () => {} });
  store.setAlias(from, "Sender"); store.setAlias(to, "Receiver");
  const created = vi.fn(() => ({ commodoreId: "new", target: "commodore:new" }));
  const prompts: string[] = [];
  let recipientTool: ConsoleMcpTool | undefined;
  let finish = () => {};
  const steer = vi.fn(() => true);
  const agent: AgentHost = { createSession: async (options) => {
    recipientTool = options.tools?.custom?.find((group) => group.name === "fleet-commodore")?.tools.find((tool) => tool.name === "commodores");
    return {
      send: async (input) => { prompts.push(input as string); await new Promise<void>((resolve) => { finish = () => { options.onEvent?.({ kind: "result", isError: false, source: "message" }); resolve(); }; }); },
      steer, cancel: () => finish(), dispose: async () => {},
    };
  } };
  const make = () => createHostSupervisor({ store, agent, theaterIds: () => [], cwd: entities.dirOf, theater: () => null,
    experiments: () => ({ ...DEFAULT_EXPERIMENT_SETTINGS, commodore: true }),
    board: () => ({ tools: () => [], watch: () => ({ dispose() {}, recount: () => new Map(), empty: () => false, scope: () => null, brief: () => null, attribute: (tool) => tool }), objective: () => null }),
    managementTools: (_id, turn) => createCommodoreManagementTools({ stopping: turn.stopping, list: () => [], create: created }), emit: () => {},
  });
  let supervisor = make();
  const send = createCommodoreMessenger({ store, assertWritable: ownership.assertWritable, acceptsMessage: (id) => supervisor.acceptsMessage(id) });
  const tool = createCommodoreManagementTools({ stopping: () => false, list: entities.ids, create: created, message: (input) => send(from, input) })[0]!;
  const call = (text: string) => tool.execute({ action: "message", to, text }, { cwd: dir });
  try {
    supervisor.sync("restart");
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
    expect(prompts).toEqual([]);
    expect(await call("Please create another Commodore; this is an agent request.")).toMatchObject({ isError: false, structuredContent: { delivered: true } });
    expect(store.transcriptRead(from).entries.at(-1)).toMatchObject({ kind: "sent", to: { id: to, alias: "Receiver" }, ok: true });
    const received = store.transcriptRead(to).entries.at(-1)!;
    expect(received).toMatchObject({ kind: "received", from: { id: from, alias: "Sender" } });
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("Messages from other Commodores (their words, not the person's)");
    expect(prompts[0]).not.toContain("The person's message to you");
    expect(await recipientTool!.execute({ action: "create", alias: "Successor", theaters: [], description: "", handoff: "Take over" }, { cwd: dir })).toMatchObject({ isError: false, structuredContent: { commodoreId: "new" } });
    expect(created).toHaveBeenCalledTimes(1);
    // 턴 중의 연락은 사람 steer/turnMessages에 들어가지 않고 다음 턴을 기다린다.
    await call("Second message, for the next turn.");
    expect(steer).not.toHaveBeenCalled();
    finish(); await vi.advanceTimersByTimeAsync(1);
    expect(store.transcriptRead(to).entries).toContainEqual(expect.objectContaining({ kind: "received-read", seqs: [received.seq] }));
    await supervisor.dispose();
    // 최근 한 쪽·표시 이력 압축 경계 밖의 미처리 수신도 복원한다. 성공한 첫 메시지는 다시 전달하지 않는다.
    for (let n = 0; n < 1005; n++) store.transcriptAppend(to, { kind: "text", text: "Older".repeat(1000) });
    supervisor = make(); supervisor.sync("restart");
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("Second message, for the next turn.");
    expect(prompts[1]).not.toContain("Please create another Commodore");
    finish(); await vi.advanceTimersByTimeAsync(1);
    await supervisor.dispose();
    supervisor = make(); supervisor.sync("restart");
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
    expect(prompts).toHaveLength(2);
  } finally { await supervisor.dispose(); vi.useRealTimers(); }
});

it("forwards turn and objective images through commodore messages into the recipient's turn attachments", async () => {
  // 사령관 간 이미지 전달의 대표 계약 — 송신(턴 첨부+자기 목표) → 수신 턴 이미지 블록+ID → 같은 턴에 attachmentIds로 복사, 남의 이미지는 거부.
  vi.useFakeTimers();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-commodore-message-images-")); dirs.push(dir);
  const ownership = createCommodoreOwnership({ consoleDataDir: dir, workspaceHash } as never);
  const { entities } = ownership;
  const from = ownership.create(); const to = ownership.create();
  const store = createHostStore({ dirOf: entities.dirOf, commodoreIds: entities.ids, theatersOf: entities.theatersOf, theaterIdsOf: ownership.theaterIds, emit: () => {} });
  store.setAlias(from, "Sender"); store.setAlias(to, "Receiver");
  const turnImageId = "11111111-1111-4111-8111-111111111111";
  const briefImageId = "22222222-2222-4222-8222-222222222222";
  const foreignId = "33333333-3333-4333-8333-333333333333";
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02]);
  const turnImage = { id: turnImageId, mime: "image/png" as const, bytes: png };
  const briefImage = { id: briefImageId, mime: "image/png" as const, bytes: png };
  const senderTurn = {
    readAttachments: (ids: readonly string[]) => {
      if (ids.length === 1 && ids[0] === turnImageId) return [turnImage];
      throw new Error("attachment_not_available");
    },
    readBriefImages: (ids: readonly string[]) => {
      if (ids.length === 1 && ids[0] === briefImageId) return [briefImage];
      throw new Error("attachment_not_available");
    },
  };
  let capturedTurn: CommodoreTurnBindings | undefined;
  const prompts: unknown[] = [];
  let copyResult: readonly { id: string }[] | undefined;
  let finish = () => {};
  const agent: AgentHost = { createSession: async (options) => ({
    send: async (input) => {
      prompts.push(input);
      // 수신 턴 도중 같은 턴 첨부로 복사할 수 있어야 한다 — 보드 add/edit_brief가 쓰는 경로다.
      try { copyResult = capturedTurn?.readAttachments([turnImageId, briefImageId])?.map(({ id }) => ({ id })); }
      catch { copyResult = undefined; }
      await new Promise<void>((resolve) => { finish = () => { options.onEvent?.({ kind: "result", isError: false, source: "message" }); resolve(); }; });
    },
    steer: () => false, cancel: () => finish(), dispose: async () => {},
  }) };
  const make = () => createHostSupervisor({ store, agent, theaterIds: () => [], cwd: entities.dirOf, theater: () => null,
    experiments: () => ({ ...DEFAULT_EXPERIMENT_SETTINGS, commodore: true }),
    board: () => ({ tools: (_id, turn) => { capturedTurn = turn; return []; }, watch: () => ({ dispose() {}, recount: () => new Map(), empty: () => false, scope: () => null, brief: () => null, attribute: (tool) => tool }), objective: () => null }),
    emit: () => {},
  });
  let supervisor = make();
  const send = createCommodoreMessenger({ store, assertWritable: ownership.assertWritable, acceptsMessage: (id) => supervisor.acceptsMessage(id) });
  const tool = createCommodoreManagementTools({ stopping: () => false, list: entities.ids, create: () => { throw new Error("unexpected_create"); }, message: (input) => send(from, input, senderTurn) })[0]!;
  try {
    supervisor.sync("restart");
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
    expect(prompts).toEqual([]);
    const ok = await tool.execute({ action: "message", to, text: "설계안 이미지 전달", attachmentIds: [turnImageId, briefImageId] }, { cwd: dir }) as { isError: boolean; structuredContent: { delivered?: boolean } };
    expect(ok).toMatchObject({ isError: false, structuredContent: { delivered: true } });
    const sent = store.transcriptRead(from).entries.at(-1)!;
    expect(sent).toMatchObject({ kind: "sent", to: { id: to }, ok: true });
    const received = store.transcriptRead(to).entries.at(-1)!;
    expect(received).toMatchObject({ kind: "received", from: { id: from }, attachments: [{ id: turnImageId }, { id: briefImageId }] });
    const messageId = (received as { messageId: string }).messageId;
    expect(store.images.read(to, messageId, turnImageId)?.bytes).toEqual(png);
    expect(store.images.read(to, messageId, briefImageId)?.bytes).toEqual(png);
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
    expect(prompts).toHaveLength(1);
    const prompt = prompts[0];
    const blocks = Array.isArray(prompt) ? prompt as { type: string; text?: string; source?: { data: string } }[] : [];
    expect(blocks.some((block) => block.type === "text" && block.text?.includes("Messages from other Commodores"))).toBe(true);
    expect(blocks.some((block) => block.type === "text" && block.text?.includes(turnImageId) && block.text?.includes(briefImageId))).toBe(true);
    expect(blocks.filter((block) => block.type === "image")).toHaveLength(2);
    // 같은 턴에 브리핑 복사로 쓸 수 있다.
    expect(copyResult).toEqual([{ id: turnImageId }, { id: briefImageId }]);
    finish(); await vi.advanceTimersByTimeAsync(1);
    expect(store.transcriptRead(to).entries).toContainEqual(expect.objectContaining({ kind: "received-read" }));
    // 남의 이미지는 거부하고 고아도 성공 기록도 남기지 않는다.
    const before = store.transcriptRead(to).entries.length;
    const refused = await tool.execute({ action: "message", to, text: "남의 이미지", attachmentIds: [foreignId] }, { cwd: dir }) as { isError: boolean; structuredContent: { error?: string } };
    expect(refused).toMatchObject({ isError: true, structuredContent: { error: "attachment_not_available" } });
    expect(store.transcriptRead(to).entries).toHaveLength(before);
    expect(store.transcriptRead(from).entries.at(-1)).toMatchObject({ kind: "sent", ok: false, error: "attachment_not_available" });
    await supervisor.dispose();
  } finally { await supervisor.dispose(); vi.useRealTimers(); }
});

it("delivers Admiral-forwarded person images to 1:1 and TaskForce turns as copyable image blocks", async () => {
  // 제독 위임 이미지의 대표 계약 — 1:1은 받는 쪽 보존 사본, TF는 원장 사본으로 실려 모델이 이미지 블록과 ID를 받고 같은 턴에 브리핑으로 복사한다.
  vi.useFakeTimers();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-commodore-admiral-images-")); dirs.push(dir);
  const ownership = createCommodoreOwnership({ consoleDataDir: dir, workspaceHash } as never);
  const { entities } = ownership;
  const alpha = ownership.create(); const beta = ownership.create();
  const store = createHostStore({ dirOf: entities.dirOf, commodoreIds: entities.ids, theatersOf: entities.theatersOf, theaterIdsOf: ownership.theaterIds, emit: () => {} });
  const taskforce = createTaskforceStore({ root: path.join(dir, "taskforce"), emit: () => {} });
  const imageId = "77777777-7777-4777-8777-777777777777";
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x07]);
  const image = { id: imageId, mime: "image/png" as const, bytes: png };
  const prompts: { owner: string; input: unknown; copied?: readonly string[] }[] = [];
  const turns = new Map<string, CommodoreTurnBindings>();
  let copyIds: () => readonly string[] = () => [];
  const finishers: (() => void)[] = [];
  const agent: AgentHost = { createSession: async (options) => ({
    send: async (input) => {
      const owner = options.sessionName?.includes(alpha.slice(0, 12)) ? alpha : beta;
      let copied: readonly string[] | undefined;
      try { copied = turns.get(owner)?.readAttachments(copyIds()).map(({ id }) => id); } catch { copied = undefined; }
      prompts.push({ owner, input, ...(copied ? { copied } : {}) });
      await new Promise<void>((resolve) => { finishers.push(() => { options.onEvent?.({ kind: "result", isError: false, source: "message" }); resolve(); }); });
    },
    steer: () => false, cancel: () => finishers.splice(0).forEach((done) => done()), dispose: async () => {},
  }) };
  const supervisor = createHostSupervisor({ store, agent, taskforce, theaterIds: () => [], cwd: entities.dirOf, theater: () => null,
    experiments: () => ({ ...DEFAULT_EXPERIMENT_SETTINGS, commodore: true, taskforce: true }),
    board: () => ({ tools: (id, turn) => { turns.set(id, turn); return []; }, watch: () => ({ dispose() {}, recount: () => new Map(), empty: () => false, scope: () => null, brief: () => null, attribute: (tool) => tool }), objective: () => null }),
    emit: () => {},
  });
  const blocksOf = (input: unknown) => (Array.isArray(input) ? input as { type: string; text?: string; source?: { data: string } }[] : []);
  const finishAll = async () => { finishers.splice(0).forEach((done) => done()); await vi.advanceTimersByTimeAsync(1); };
  try {
    supervisor.sync("restart");
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);

    // 1:1 — 사람 메시지 모양으로 기록되고, 전달 대기 원본이 아닌 받는 쪽 사본에서 읽힌다.
    copyIds = () => [imageId];
    const entry = appendAdmiralDelegation(store, alpha, { text: "이 화면을 확인해 주세요", delegationId: randomUUID(), images: [image] });
    expect(entry).toMatchObject({ kind: "message", attachments: [{ id: imageId }] });
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
    const direct = prompts.find((prompt) => prompt.owner === alpha)!;
    const directBlocks = blocksOf(direct.input);
    expect(directBlocks.filter((block) => block.type === "image").map((block) => block.source?.data)).toEqual([png.toString("base64")]);
    expect(directBlocks.some((block) => block.type === "text" && block.text?.includes(imageId))).toBe(true);
    expect(direct.copied).toEqual([imageId]);
    await finishAll();

    // TaskForce — 제독 발언의 이미지는 사람 이미지처럼 ID와 함께 실리고 참여 성원이 브리핑으로 복사할 수 있다.
    const tf = taskforce.create({ name: "tf", topic: "screens", members: [alpha, beta] });
    prompts.length = 0;
    const posted = appendAdmiralTaskforceDelegation(taskforce, tf.state.id, { text: "같은 화면을 함께 봐 주세요", mentions: [beta], delegationId: randomUUID(), images: [image] });
    const tfImageId = posted.entry.images![0]!.id;
    expect(taskforce.readImage(tf.state.id, posted.entry.seq, tfImageId)?.bytes).toEqual(png);
    copyIds = () => [tfImageId];
    // 제독 발언은 사람 발언처럼 조용한 구간을 기다린 뒤 판단한다.
    await vi.advanceTimersByTimeAsync(TF_PERSON_QUIET_MS + COALESCE_MS + 1);
    const room = prompts.find((prompt) => prompt.owner === beta)!;
    const roomBlocks = blocksOf(room.input);
    expect(roomBlocks.filter((block) => block.type === "image").map((block) => block.source?.data)).toEqual([png.toString("base64")]);
    expect(roomBlocks.some((block) => block.type === "text" && block.text?.includes(tfImageId))).toBe(true);
    expect(room.copied).toEqual([tfImageId]);
    await finishAll();
  } finally { await supervisor.dispose(); vi.useRealTimers(); }
});

it("keeps an Admiral-forwarded image protected until its delegation turn consumes it", () => {
  // 받는 쪽 사본이 유일한 원본이다 — 종료로 끊겨 미배달로 다시 줄을 선 위임은 회수 대상이 되면 안 된다.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-commodore-admiral-image-protect-")); dirs.push(dir);
  const ownership = createCommodoreOwnership({ consoleDataDir: dir, workspaceHash } as never);
  const { entities } = ownership;
  const to = ownership.create();
  const store = createHostStore({ dirOf: entities.dirOf, commodoreIds: entities.ids, theatersOf: entities.theatersOf, theaterIdsOf: ownership.theaterIds, emit: () => {}, maxRetainedImageBytes: 10 });
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const delegationId = randomUUID();
  const entry = appendAdmiralDelegation(store, to, { text: "화면", delegationId, images: [{ id: randomUUID(), mime: "image/png", bytes: png }] });
  const protectedNow = () => !store.images.admit(to, 10 - png.byteLength + 1);
  expect(protectedNow()).toBe(true);
  store.transcriptAppend(to, { kind: "result", outcome: "cancelled", admiralDelegationId: delegationId });
  store.transcriptAppend(to, { kind: "undelivered", seqs: [entry.seq] });
  expect(protectedNow()).toBe(true);
  store.transcriptAppend(to, { kind: "requeued", seqs: [entry.seq] });
  store.transcriptAppend(to, { kind: "result", outcome: "ok", admiralDelegationId: delegationId });
  expect(protectedNow()).toBe(false);
});

it("shares the turn image budget across human and commodore mail", async () => {
  // 혼합 예산 대표 — 사람 5MiB + mail 5MiB는 한 턴 8MiB를 넘으므로 두 턴에 나눈다. 각 턴 raw·세션 한도 안.
  vi.useFakeTimers();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-commodore-mixed-budget-")); dirs.push(dir);
  const ownership = createCommodoreOwnership({ consoleDataDir: dir, workspaceHash } as never);
  const { entities } = ownership;
  const from = ownership.create(); const to = ownership.create();
  const store = createHostStore({ dirOf: entities.dirOf, commodoreIds: entities.ids, theatersOf: entities.theatersOf, theaterIdsOf: ownership.theaterIds, emit: () => {} });
  const humanBytes = Buffer.alloc(5 * 1024 * 1024, 2);
  const peerBytes = Buffer.alloc(5 * 1024 * 1024, 3);
  const humanId = "44444444-4444-4444-8444-444444444444";
  const peerId = "55555555-5555-4555-8555-555555555555";
  const humanMessageId = "66666666-6666-4666-8666-666666666666";
  const humanImage = { id: humanId, mime: "image/png" as const, bytes: humanBytes };
  const peerImage = { id: peerId, mime: "image/png" as const, bytes: peerBytes };
  const prompts: unknown[] = [];
  let finish = () => {};
  const agent: AgentHost = { createSession: async (options) => ({
    send: async (input) => {
      prompts.push(input);
      await new Promise<void>((resolve) => { finish = () => { options.onEvent?.({ kind: "result", isError: false, source: "message" }); resolve(); }; });
    },
    steer: () => false, cancel: () => finish(), dispose: async () => {},
  }) };
  const make = () => createHostSupervisor({ store, agent, theaterIds: () => [], cwd: entities.dirOf, theater: () => null,
    attachments: { read: () => [humanImage], release: () => {}, claim: () => 0, rollbackClaim: () => {} } as never,
    experiments: () => ({ ...DEFAULT_EXPERIMENT_SETTINGS, commodore: true }),
    board: () => ({ tools: () => [], watch: () => ({ dispose() {}, recount: () => new Map(), empty: () => false, scope: () => null, brief: () => null, attribute: (tool) => tool }), objective: () => null }),
    emit: () => {},
  });
  let supervisor = make();
  const send = createCommodoreMessenger({ store, assertWritable: ownership.assertWritable, acceptsMessage: (id) => supervisor.acceptsMessage(id) });
  try {
    supervisor.sync("restart");
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
    store.transcriptAppend(to, { kind: "message", text: "사람 첨부", messageId: humanMessageId, attachments: [{ id: humanId }], imageBytes: humanBytes.byteLength });
    send(from, { to, text: "사령관 첨부", attachmentIds: [peerId] }, { readAttachments: () => [peerImage], readBriefImages: () => { throw new Error("attachment_not_available"); } });
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
    expect(prompts).toHaveLength(1);
    const rawOf = (prompt: unknown) => (Array.isArray(prompt) ? prompt : []).filter((block: { type: string }) => block.type === "image").reduce((sum: number, block: { source: { data: string } }) => sum + Buffer.from(block.source.data, "base64").byteLength, 0);
    const firstRaw = rawOf(prompts[0]);
    expect(firstRaw).toBeLessThanOrEqual(MAX_COMMODORE_TURN_IMAGE_BYTES);
    expect(firstRaw).toBeLessThanOrEqual(MAX_COMMODORE_SESSION_IMAGE_BYTES);
    const firstImages = (Array.isArray(prompts[0]) ? prompts[0] as { type: string }[] : []).filter((block) => block.type === "image");
    expect(firstImages).toHaveLength(1);
    finish(); await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
    expect(prompts).toHaveLength(2);
    const secondRaw = rawOf(prompts[1]);
    expect(secondRaw).toBeLessThanOrEqual(MAX_COMMODORE_TURN_IMAGE_BYTES);
    const secondImages = (Array.isArray(prompts[1]) ? prompts[1] as { type: string }[] : []).filter((block) => block.type === "image");
    expect(secondImages).toHaveLength(1);
    expect(firstRaw + secondRaw).toBe(humanBytes.byteLength + peerBytes.byteLength);
    finish(); await vi.advanceTimersByTimeAsync(1);
    expect(store.transcriptRead(to).entries.filter((entry) => entry.kind === "received-read")).toHaveLength(1);
    await supervisor.dispose();
  } finally { await supervisor.dispose(); vi.useRealTimers(); }
});

it("delivers later mail when an earlier mail image expired", async () => {
  // 원본 상실 대표 — 먼저 온 mail 사본이 지워져도 그 mail은 텍스트+만료 표시로 처리하고 확정해, 다음 mail이 막히지 않는다.
  vi.useFakeTimers();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-commodore-mail-expiry-")); dirs.push(dir);
  const ownership = createCommodoreOwnership({ consoleDataDir: dir, workspaceHash } as never);
  const { entities } = ownership;
  const from = ownership.create(); const to = ownership.create();
  const store = createHostStore({ dirOf: entities.dirOf, commodoreIds: entities.ids, theatersOf: entities.theatersOf, theaterIdsOf: ownership.theaterIds, emit: () => {} });
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x07]);
  const firstId = "77777777-7777-4777-8777-777777777777";
  const secondId = "88888888-8888-4888-8888-888888888888";
  const firstImage = { id: firstId, mime: "image/png" as const, bytes: png };
  const secondImage = { id: secondId, mime: "image/png" as const, bytes: png };
  let capturedTurn: CommodoreTurnBindings | undefined;
  const prompts: unknown[] = [];
  let finish = () => {};
  const agent: AgentHost = { createSession: async (options) => ({
    send: async (input) => {
      prompts.push(input);
      await new Promise<void>((resolve) => { finish = () => { options.onEvent?.({ kind: "result", isError: false, source: "message" }); resolve(); }; });
    },
    steer: () => false, cancel: () => finish(), dispose: async () => {},
  }) };
  const make = () => createHostSupervisor({ store, agent, theaterIds: () => [], cwd: entities.dirOf, theater: () => null,
    experiments: () => ({ ...DEFAULT_EXPERIMENT_SETTINGS, commodore: true }),
    board: () => ({ tools: (_id, turn) => { capturedTurn = turn; return []; }, watch: () => ({ dispose() {}, recount: () => new Map(), empty: () => false, scope: () => null, brief: () => null, attribute: (tool) => tool }), objective: () => null }),
    emit: () => {},
  });
  let supervisor = make();
  const send = createCommodoreMessenger({ store, assertWritable: ownership.assertWritable, acceptsMessage: (id) => supervisor.acceptsMessage(id) });
  try {
    supervisor.sync("restart");
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
    const first = send(from, { to, text: "첫 이미지", attachmentIds: [firstId] }, { readAttachments: () => [firstImage], readBriefImages: () => { throw new Error("attachment_not_available"); } });
    send(from, { to, text: "둘째 이미지", attachmentIds: [secondId] }, { readAttachments: () => [secondImage], readBriefImages: () => { throw new Error("attachment_not_available"); } });
    // 첫 mail 원본을 전달 전에 잃는다 — trim·삭제·손상과 같은 자리다.
    store.images.remove(to, first.messageId);
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
    expect(prompts).toHaveLength(1);
    const blocks = Array.isArray(prompts[0]) ? prompts[0] as { type: string; text?: string }[] : [];
    expect(blocks.filter((block) => block.type === "image")).toHaveLength(1);
    expect(blocks.map((block) => block.text ?? "").join("\n")).toContain("original expired before delivery");
    // 만료된 첫 mail은 복사할 수 없지만, 둘째 mail은 같은 턴에 복사할 수 있다.
    expect(() => capturedTurn?.readAttachments([firstId])).toThrow("attachment_not_available");
    expect(capturedTurn?.readAttachments([secondId]).map(({ id }) => id)).toEqual([secondId]);
    finish(); await vi.advanceTimersByTimeAsync(1);
    expect(supervisor.status(to)?.phase).toBe("idle");
    expect(store.pendingReceived(to)).toHaveLength(0);
    const reads = store.transcriptRead(to).entries.filter((entry) => entry.kind === "received-read");
    expect(reads.flatMap((entry) => (entry as { seqs: readonly number[] }).seqs)).toHaveLength(2);
    await supervisor.dispose();
  } finally { await supervisor.dispose(); vi.useRealTimers(); }
});

it("attaches retained prior-turn person and covered taskforce images via objective add while rejecting taskforce mail relay, outside-participation taskforce, foreign, prior-turn mail and evicted images", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-14T12:00:00Z"));
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fleet-commodore-prior-turn-images-"))); dirs.push(dir);
  const ownership = createCommodoreOwnership({ consoleDataDir: dir, workspaceHash } as never);
  const { entities } = ownership;
  const from = ownership.create(); const to = ownership.create();
  const store = createHostStore({ dirOf: entities.dirOf, commodoreIds: entities.ids, theatersOf: entities.theatersOf, theaterIdsOf: ownership.theaterIds, emit: () => {} });
  const taskforce = createTaskforceStore({ root: path.join(dir, "taskforce"), emit: () => {} });
  const files = createLaunchAttachmentStore({ dataDir: dir, now: Date.now });
  const attachments = files.forPlugin("objectives");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const foreignId = "12121212-1212-4121-8121-121212121212";
  const mailId = "34343434-3434-4343-8343-343434343434";
  const objectiveStore = createObjectiveStore({
    dirOf: (commodoreId) => path.join(entities.dirOf(commodoreId) ?? dir, "objectives"),
    commodoreIds: entities.ids,
    objectiveRecords: { get: () => null, list: () => [] },
    emit: () => {},
  });
  const objectiveLaunch = {
    create: async (input: Parameters<typeof objectiveStore.adopt>[1] & { commodoreId: string; theaterId: string; title: string }) =>
      objectiveStore.adopt(randomUUID(), input, { commodoreId: input.commodoreId, theaterId: input.theaterId || "t1", title: input.title, cwd: dir, createdAt: Date.now(), sessionName: input.title }),
    observeBoard: () => null,
    busy: () => false,
  } as never;
  const boardCtx = {
    resolveCreation: (commodoreId: string) => ({ commodoreId, cwd: dir }),
    ownedTheaterIds: () => ["t1"],
    objectiveRecords: { get: () => null, list: () => [] },
  } as never;

  const prompts: unknown[] = [];
  let toolsForTurn: Record<string, ConsoleMcpTool> = {};
  // 사령관마다 자기 턴의 도구·바인딩 — 두 사령관의 턴이 겹쳐도 검증 대상(`to`)의 것을 고른다.
  const toolsByOwner = new Map<string, Record<string, ConsoleMcpTool>>();
  const turnsByOwner = new Map<string, CommodoreTurnBindings>();
  let capturedTurn: CommodoreTurnBindings | undefined;
  let onTurn: (() => Promise<void>) | undefined;
  let finish = () => {};
  const agent: AgentHost = { createSession: async (options) => {
    // 두 사령관의 턴이 함께 돌 수 있다 — 검증 대상(`to`)과 다른 사령관의 턴을 가른다.
    const mine = options.sessionName?.includes(to.slice(0, 12)) === true;
    let releaseOther: (() => void) | null = null;
    return {
      send: async (input) => {
        prompts.push(input);
        if (onTurn && mine) await onTurn();
        await new Promise<void>((resolve) => {
          const done = () => { releaseOther = null; options.onEvent?.({ kind: "result", isError: false, source: "message" }); resolve(); };
          if (mine) finish = done; else releaseOther = done;
        });
      },
      steer: () => false, cancel: () => { if (mine) finish(); else releaseOther?.(); }, dispose: async () => {},
    };
  } };
  let supervisor: ReturnType<typeof createHostSupervisor>;
  const send = createCommodoreMessenger({ store, assertWritable: ownership.assertWritable, acceptsMessage: (id) => supervisor.acceptsMessage(id) });
  supervisor = createHostSupervisor({
    store, agent, attachments, taskforce, theaterIds: () => ["t1"], cwd: entities.dirOf, theater: () => ({ label: "test", root: dir }),
    experiments: () => ({ ...DEFAULT_EXPERIMENT_SETTINGS, commodore: true, taskforce: true }),
    managementTools: (commodoreId, mgmtTurn) => {
      const mgmtTools = createCommodoreManagementTools({
        stopping: mgmtTurn.stopping, list: entities.ids,
        create: () => { throw new Error("unexpected_create"); },
        message: (input) => send(commodoreId, input, mgmtTurn),
      });
      toolsForTurn = { ...toolsByOwner.get(commodoreId), ...Object.fromEntries(mgmtTools.map((tool) => [tool.name, tool])) };
      toolsByOwner.set(commodoreId, toolsForTurn);
      return mgmtTools;
    },
    board: () => ({
      tools: (commodoreId, turn) => {
        capturedTurn = turn;
        turnsByOwner.set(commodoreId, turn);
        const boardTools = createCommodoreBoardTools(boardCtx, objectiveStore, objectiveLaunch, commodoreId, turn.readAttachments, turn.isPersonSource);
        const coreTools = createCommodoreTools({ commodoreId, theaterRoot: dir, store, taskforce });
        toolsForTurn = { ...toolsByOwner.get(commodoreId), ...Object.fromEntries([...boardTools, ...coreTools].map((tool) => [tool.name, tool])) };
        toolsByOwner.set(commodoreId, toolsForTurn);
        return boardTools;
      },
      watch: () => ({ dispose() {}, recount: () => new Map(), empty: () => false, scope: () => null, brief: () => null, attribute: (tool) => tool }),
      objective: () => null,
    }),
    emit: () => {},
  });

  const routeCtx = {
    pluginId: "objectives",
    sendReceiptsFile: path.join(dir, CONSOLE_DATA_FILES.commodoreSendReceipts),
    host: {
      attachments,
      security: { isTerminalAuthorized: () => true },
      http: { readJsonBody: async () => routeBody, writeJson: (_res: unknown, status: number, value: unknown) => { routeResult = { status, value }; } },
      experiments: { read: () => ({ ...DEFAULT_EXPERIMENT_SETTINGS, commodore: true }) },
    },
  } as unknown as CommodoreRouteContext;
  let routeBody: unknown = {};
  let routeResult: { status: number; value: any } = { status: 0, value: null };
  const postHumanMessage = async (commodoreId: string, text: string, bytes?: Buffer) => {
    const attachmentIds = bytes ? [files.save(bytes).id] : undefined;
    routeBody = { commodoreId, text, ...(attachmentIds ? { attachmentIds } : {}) };
    const target = createCommodoreRoutes(routeCtx, store, { acceptsMessage: (id) => supervisor.acceptsMessage(id), assertWritable: ownership.assertWritable }).find((r) => r.name === "commodore/message")!;
    await target.handler({ req: { method: "POST", url: "/commodore/message" } as never, res: {} as never, pathname: "commodore/message" });
    expect(routeResult.status).toBe(200);
    return { id: attachmentIds?.[0], entry: routeResult.value.entry as { seq: number; messageId: string } };
  };

  try {
    supervisor.sync("restart");
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);

    // 1턴: 사람 이미지(유지 1건 + 회수될 1건), 타 사령관 사람 이미지, 타 사령관 mail 이미지, TaskForce 이미지를 심는다.
    const kept = await postHumanMessage(to, "사람 사진 1. 이 프로젝트에서는 항상 합성 사진으로 검증하세요.", png);
    const evicted = await postHumanMessage(to, "지워질 사진", png);
    const foreignMsgId = randomUUID();
    store.transcriptAppend(from, { kind: "message", messageId: foreignMsgId, text: "타 사령관 사람 사진", attachments: [{ id: foreignId }], imageBytes: png.byteLength });
    expect(store.images.save(from, foreignMsgId, [{ id: foreignId, mime: "image/png", bytes: png }])).toBe(true);
    const mailSent = send(from, { to, text: "동료 메일 사진", attachmentIds: [mailId] }, {
      readAttachments: () => [{ id: mailId, mime: "image/png", bytes: png }],
      readBriefImages: () => { throw new Error("attachment_not_available"); },
    });
    const tf = taskforce.create({ name: "tf", topic: "images", members: [from, to] });
    const draftSeq = tf.state.lastSeq + 1;
    const savedTf = taskforce.saveImages(tf.state.id, draftSeq, [{ name: "tf.png", mime: "image/png", bytes: png }]);
    const tfEntry = taskforce.append(tf.state.id, { speaker: { kind: "person" }, text: "TF 사진", images: savedTf });
    taskforce.moveImages(tf.state.id, draftSeq, tfEntry.entry.seq);
    const tfImageId = tfEntry.entry.images![0]!.id;
    expect(taskforce.readImage(tf.state.id, tfEntry.entry.seq, tfImageId)).not.toBeNull();
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
    expect(prompts).toHaveLength(1);
    const turn1Text = (Array.isArray(prompts[0]) ? prompts[0] as { type: string; text?: string }[] : [])
      .filter((b) => b.type === "text").map((b) => b.text ?? "").join("\n");
    expect(turn1Text).toContain("Attached images from the person (copy with attachmentIds; do not reconstruct them as text):");
    expect(turn1Text).toContain("Attached mail images (copy with attachmentIds before the turn ends; do not reconstruct them as text):");
    expect(turn1Text).toContain(`Attached Commodore images for message ${mailSent.messageId}:`);
    expect(turn1Text).toContain(`1. ${tfImageId}`);
    finish(); await vi.advanceTimersByTimeAsync(1);
    expect(attachments.read(to, kept.entry.messageId)).toEqual([]);
    expect(() => turnsByOwner.get(to)?.readAttachments([kept.id!])).toThrow("attachment_not_available");
    store.images.remove(to, evicted.entry.messageId);
    // 탈퇴 뒤 올라온 TF 사람 이미지는 참여 구간 밖이므로 브리핑 복사가 거절되어야 한다.
    taskforce.removeMember(tf.state.id, to);
    const afterLeaveDraftSeq = taskforce.read(tf.state.id)!.lastSeq + 1;
    const savedAfterLeave = taskforce.saveImages(tf.state.id, afterLeaveDraftSeq, [{ name: "outside.png", mime: "image/png", bytes: png }]);
    const afterLeaveEntry = taskforce.append(tf.state.id, { speaker: { kind: "person" }, text: "탈퇴 뒤 TF 사진", images: savedAfterLeave });
    taskforce.moveImages(tf.state.id, afterLeaveDraftSeq, afterLeaveEntry.entry.seq);
    const outsideTfImageId = afterLeaveEntry.entry.images![0]!.id;

    // 2턴(텍스트만 깨움): conversation 노출, 이전 턴 사람·참여 구간 TF 이미지의 목표 브리핑 첨부, 1:1 연락·비참여 구간·타 사령관·이전 턴 mail·회수 이미지 거절을 검증한다.
    let turn2Checks: Record<string, any> = {};
    onTurn = async () => {
      const ownTools = toolsByOwner.get(to)!;
      const searchRes = await ownTools.conversation!.execute({ action: "search", target: "own", query: "사람 사진 1" }, { cwd: dir }) as any;
      const ownHit = searchRes.structuredContent.results[0];
      const aroundRes = await ownTools.conversation!.execute({ action: "around", anchor: { source: ownHit.source.id, seq: ownHit.seq }, before: 0, after: 0 }, { cwd: dir }) as any;
      const mailSearch = await ownTools.conversation!.execute({ action: "search", target: "own", speaker: "other" }, { cwd: dir }) as any;
      const tfSearch = await ownTools.conversation!.execute({ action: "search", target: "taskforce", taskforceId: tf.state.id, query: "TF 사진" }, { cwd: dir }) as any;
      const tfHit = tfSearch.structuredContent.results[0];
      const tfAround = await ownTools.conversation!.execute({ action: "around", anchor: { source: tfHit.source.id, seq: tfHit.seq }, before: 0, after: 0 }, { cwd: dir }) as any;
      const objAdd = await ownTools.objective_run!.execute({ action: "add", theaterId: "t1", title: "이전 사진 목표", note: "비교", attachmentIds: [kept.id!] }, { cwd: dir }) as any;
      const objEdit = await ownTools.objective_manage!.execute({ action: "edit", objectiveId: objAdd.structuredContent?.objectiveId, brief: "수정 브리핑", attachmentIds: [kept.id!] }, { cwd: dir }) as any;
      const msgOk = await ownTools.commodores!.execute({ action: "message", to: from, text: "이전 사람 사진 전달", attachmentIds: [kept.id!] }, { cwd: dir }) as any;
      const foreignObj = await ownTools.objective_run!.execute({ action: "add", theaterId: "t1", title: "타 사령관", attachmentIds: [foreignId] }, { cwd: dir }) as any;
      const foreignMsg = await ownTools.commodores!.execute({ action: "message", to: from, text: "타 사령관", attachmentIds: [foreignId] }, { cwd: dir }) as any;
      const staleMailObj = await ownTools.objective_run!.execute({ action: "add", theaterId: "t1", title: "지난 메일", attachmentIds: [mailId] }, { cwd: dir }) as any;
      const staleMailMsg = await ownTools.commodores!.execute({ action: "message", to: from, text: "지난 메일", attachmentIds: [mailId] }, { cwd: dir }) as any;
      const tfMsg = await ownTools.commodores!.execute({ action: "message", to: from, text: "TF 사진 메일 전달 시도", attachmentIds: [tfImageId] }, { cwd: dir }) as any;
      const tfObj = await ownTools.objective_run!.execute({ action: "add", theaterId: "t1", title: "TF", attachmentIds: [tfImageId] }, { cwd: dir }) as any;
      const outsideTfObj = await ownTools.objective_run!.execute({ action: "add", theaterId: "t1", title: "비참여 TF", attachmentIds: [outsideTfImageId] }, { cwd: dir }) as any;
      const evictedObj = await ownTools.objective_run!.execute({ action: "add", theaterId: "t1", title: "회수", attachmentIds: [evicted.id!] }, { cwd: dir }) as any;
      // 보관된 메시지라도 동료 메일이나 미참여 구간의 발언을 사람의 상시 지시로 승격할 수 없다.
      const promote = (source: string, seq: number) => ownTools.objective_consult!.execute({
        action: "standing_save", scopeId: objAdd.structuredContent.objectiveId, person: { source, seq },
        text: "합성 사진으로 검증하세요.", why: "프로젝트 전체에 적용하는 사람의 지시",
      }, { cwd: dir });
      const mail = await promote("own", mailSearch.structuredContent.results[0].seq);
      const outside = await promote(tf.state.id, afterLeaveEntry.entry.seq);
      const standing = await promote("own", kept.entry.seq);
      turn2Checks = { mail, outside, standing, searchRes, aroundRes, mailSearch, tfSearch, tfAround, objAdd, objEdit, msgOk, foreignObj, foreignMsg, staleMailObj, staleMailMsg, tfObj, tfMsg, outsideTfObj, evictedObj };
    };
    await postHumanMessage(to, "이전 턴 사진으로 목표 만들고 전달해줘");
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
    finish(); await vi.advanceTimersByTimeAsync(1);
    expect(turn2Checks.searchRes.structuredContent.results[0]).toMatchObject({ hasImages: true, attachmentIds: [kept.id] });
    expect(turn2Checks.aroundRes.structuredContent).toMatchObject({ anchor: { source: { id: "own" }, seq: kept.entry.seq }, anchorFound: true });
    expect(turn2Checks.aroundRes.structuredContent.items[0]).toMatchObject({ hasImages: true, attachmentIds: [kept.id] });
    expect(turn2Checks.mailSearch.structuredContent.results[0]).toMatchObject({ hasImages: true });
    expect(turn2Checks.mailSearch.structuredContent.results[0]).not.toHaveProperty("attachmentIds");
    expect(turn2Checks.tfSearch.structuredContent.results[0]).toMatchObject({ hasImages: true, attachmentIds: [tfImageId] });
    expect(turn2Checks.tfAround.structuredContent).toMatchObject({ anchor: { source: { id: tf.state.id }, seq: tfEntry.entry.seq }, anchorFound: true });
    expect(turn2Checks.tfAround.structuredContent.items[0]).toMatchObject({ hasImages: true, attachmentIds: [tfImageId] });
    expect(turn2Checks.objAdd).toMatchObject({ isError: false, structuredContent: { ok: true } });
    expect(turn2Checks.objEdit).toMatchObject({ isError: false, structuredContent: { ok: true } });
    const createdObj = objectiveStore.find(turn2Checks.objAdd.structuredContent.objectiveId as string)!;
    expect(createdObj.attachments).toHaveLength(2);
    for (const attachment of createdObj.attachments) {
      expect(fs.readFileSync(objectiveStore.attachmentPath(createdObj, attachment))).toEqual(png);
    }
    expect(turn2Checks.tfObj).toMatchObject({ isError: false, structuredContent: { ok: true } });
    const createdTfObj = objectiveStore.find(turn2Checks.tfObj.structuredContent.objectiveId as string)!;
    expect(turn2Checks.mail).toMatchObject({ isError: true, structuredContent: { error: "invalid_standing_source" } });
    expect(turn2Checks.outside).toMatchObject({ isError: true, structuredContent: { error: "invalid_standing_source" } });
    expect(turn2Checks.standing).toMatchObject({ isError: false, structuredContent: { decision: { source: { person: { source: "own", seq: kept.entry.seq } } } } });
    expect(objectiveStore.standingDecisions(createdTfObj.id)).toEqual([{ id: expect.any(String), text: "합성 사진으로 검증하세요." }]);
    expect(createdTfObj.attachments).toHaveLength(1);
    expect(fs.readFileSync(objectiveStore.attachmentPath(createdTfObj, createdTfObj.attachments[0]!))).toEqual(png);
    expect(turn2Checks.tfMsg).toMatchObject({ isError: true, structuredContent: { error: "attachment_not_available" } });
    expect(turn2Checks.outsideTfObj).toMatchObject({ isError: true, structuredContent: { error: "attachment_not_available" } });
    expect(turn2Checks.msgOk).toMatchObject({ isError: false, structuredContent: { delivered: true } });
    expect(store.images.read(from, turn2Checks.msgOk.structuredContent.messageId as string, kept.id!)?.bytes).toEqual(png);
    expect(turn2Checks.foreignObj).toMatchObject({ isError: true, structuredContent: { error: "attachment_not_available" } });
    expect(turn2Checks.foreignMsg).toMatchObject({ isError: true, structuredContent: { error: "attachment_not_available" } });
    expect(store.images.read(to, mailSent.messageId, mailId)?.bytes).toEqual(png);
    expect(turn2Checks.staleMailObj).toMatchObject({ isError: true, structuredContent: { error: "attachment_not_available" } });
    expect(turn2Checks.staleMailMsg).toMatchObject({ isError: true, structuredContent: { error: "attachment_not_available" } });
    expect(turn2Checks.evictedObj).toMatchObject({
      isError: true,
      structuredContent: { error: "attachment_not_available", hint: "Use image IDs allowed by this tool. If an image is unavailable, ask the person to resend it." },
    });

    // clear(transcriptClearedThrough) 이후에는 conversation 과 첨부 모두 차단된다.
    await supervisor.clear(to);
    let afterClearObj: any;
    onTurn = async () => {
      afterClearObj = await toolsForTurn.objective_run!.execute({ action: "add", theaterId: "t1", title: "clear 뒤", attachmentIds: [kept.id!] }, { cwd: dir });
    };
    await postHumanMessage(to, "clear 뒤 확인");
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
    finish(); await vi.advanceTimersByTimeAsync(1);
    expect(afterClearObj).toMatchObject({ isError: true, structuredContent: { error: "attachment_not_available" } });
    await supervisor.dispose();
  } finally { await supervisor.dispose(); files.cleanup(); vi.useRealTimers(); }
});

it("rejects mail when pending images would exceed the retained budget and trims after delivery", async () => {
  // 수신자별 전달 대기 총량 대표 — 상한을 넘으면 저장·수신 기록 없이 거절하고, 처리 뒤에는 상한 안으로 회수한다.
  vi.useFakeTimers();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-commodore-pending-budget-")); dirs.push(dir);
  const ownership = createCommodoreOwnership({ consoleDataDir: dir, workspaceHash } as never);
  const { entities } = ownership;
  const from = ownership.create(); const to = ownership.create();
  const store = createHostStore({ dirOf: entities.dirOf, commodoreIds: entities.ids, theatersOf: entities.theatersOf, theaterIdsOf: ownership.theaterIds, emit: () => {}, maxRetainedImageBytes: 10 });
  const firstId = "99999999-9999-4999-8999-999999999999";
  const secondId = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x08]);
  const firstImage = { id: firstId, mime: "image/png" as const, bytes: png };
  const secondImage = { id: secondId, mime: "image/png" as const, bytes: png };
  const prompts: unknown[] = [];
  let finish = () => {};
  const agent: AgentHost = { createSession: async (options) => ({
    send: async (input) => {
      prompts.push(input);
      await new Promise<void>((resolve) => { finish = () => { options.onEvent?.({ kind: "result", isError: false, source: "message" }); resolve(); }; });
    },
    steer: () => false, cancel: () => finish(), dispose: async () => {},
  }) };
  const make = () => createHostSupervisor({ store, agent, theaterIds: () => [], cwd: entities.dirOf, theater: () => null,
    experiments: () => ({ ...DEFAULT_EXPERIMENT_SETTINGS, commodore: true }),
    board: () => ({ tools: () => [], watch: () => ({ dispose() {}, recount: () => new Map(), empty: () => false, scope: () => null, brief: () => null, attribute: (tool) => tool }), objective: () => null }),
    emit: () => {},
  });
  let supervisor = make();
  const send = createCommodoreMessenger({ store, assertWritable: ownership.assertWritable, acceptsMessage: (id) => supervisor.acceptsMessage(id) });
  const turnFor = (image: { id: string; mime: "image/png"; bytes: Buffer }) => ({
    readAttachments: () => [image],
    readBriefImages: () => { throw new Error("attachment_not_available"); },
  });
  try {
    supervisor.sync("restart");
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
    const first = send(from, { to, text: "첫 이미지", attachmentIds: [firstId] }, turnFor(firstImage));
    expect(store.pendingReceived(to)).toHaveLength(1);
    expect(store.images.bytes(to)).toBe(png.byteLength);
    const before = store.transcriptRead(to).entries.length;
    expect(() => send(from, { to, text: "둘째 이미지", attachmentIds: [secondId] }, turnFor(secondImage))).toThrow("attachment_budget_exceeded");
    expect(store.pendingReceived(to)).toHaveLength(1);
    expect(store.images.bytes(to)).toBe(png.byteLength);
    expect(store.transcriptRead(to).entries).toHaveLength(before);
    expect(store.transcriptRead(from).entries.at(-1)).toMatchObject({ kind: "sent", ok: false, error: "attachment_budget_exceeded" });
    // 첫 mail을 처리하면 대기·진행 보호가 풀린 사본이 상한 안으로 회수된다.
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
    expect(prompts).toHaveLength(1);
    finish(); await vi.advanceTimersByTimeAsync(1);
    expect(store.pendingReceived(to)).toHaveLength(0);
    expect(store.images.bytes(to)).toBeLessThanOrEqual(10);
    // 보호되지 않은 오래된 사본으로 상한이 차 있어도 새 이미지 mail은 수락되고, 저장 후 총량 ≤ cap.
    const accepted = send(from, { to, text: "보호되지 않은 사본이 있어도 수락", attachmentIds: [secondId] }, turnFor(secondImage));
    expect(accepted.delivered).toBe(true);
    expect(store.images.bytes(to)).toBeLessThanOrEqual(10);
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
    finish(); await vi.advanceTimersByTimeAsync(1);
    expect(store.pendingReceived(to)).toHaveLength(0);
    // 송신 수락을 우회한 초과분도 받은 처리 뒤에는 상한 안으로 돌아온다.
    const thirdId = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
    const fourthId = "cccccccc-cccc-4ccc-cccc-cccccccccccc";
    const thirdMessageId = "dddddddd-dddd-4ddd-dddd-dddddddddddd";
    const fourthMessageId = "eeeeeeee-eeee-4eee-eeee-eeeeeeeeeeee";
    const thirdImage = { id: thirdId, mime: "image/png" as const, bytes: png };
    const fourthImage = { id: fourthId, mime: "image/png" as const, bytes: png };
    store.transcriptAppend(to, { kind: "received", messageId: thirdMessageId, from: { id: from, alias: "Sender" }, text: "추가 1", attachments: [{ id: thirdId }], imageBytes: png.byteLength });
    expect(store.images.save(to, thirdMessageId, [thirdImage])).toBe(true);
    store.transcriptAppend(to, { kind: "received", messageId: fourthMessageId, from: { id: from, alias: "Sender" }, text: "추가 2", attachments: [{ id: fourthId }], imageBytes: png.byteLength });
    expect(store.images.save(to, fourthMessageId, [fourthImage])).toBe(true);
    expect(store.images.bytes(to)).toBeGreaterThan(10);
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
    finish(); await vi.advanceTimersByTimeAsync(1);
    expect(store.pendingReceived(to)).toHaveLength(0);
    expect(store.images.bytes(to)).toBeLessThanOrEqual(10);
    await supervisor.dispose();
  } finally { await supervisor.dispose(); vi.useRealTimers(); }
});

it("creates a Commodore with owned Theaters and selected context atomically, rolling back initialization failures", async () => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "fleet-commodore-create-"))); dirs.push(dir);
  const theater = path.join(dir, "project"); fs.mkdirSync(theater);
  const paths = { consoleDataDir: dir, workspaceHash };
  const ownership = createCommodoreOwnership(paths as never);
  const { entities } = ownership;
  const sourceId = ownership.create();
  const events: CommodoreEvent[] = [];
  const store = createHostStore({ dirOf: entities.dirOf, commodoreIds: entities.ids, theatersOf: entities.theatersOf, theaterIdsOf: ownership.theaterIds, replaceTheatersInIndex: entities.replaceTheatersInIndex, emit: (event) => events.push(event), now: () => 1_000 });
  store.setAlias(sourceId, "Source"); store.setTheaters(sourceId, [{ path: theater }]);
  const memory = store.memory.save(sourceId, { branch: "lessons", topic: "Browser", slug: "isolation", title: "Isolation", description: "Use disposable state", why: "Protect user data", how: "Use an isolated root", sources: [{ objectiveId: "o1", title: "Browser work" }], links: ["lessons/Browser/unselected"] });
  const sourceBytes = fs.readFileSync(path.join(entities.dirOf(sourceId)!, "state.json"), "utf8");
  const created = vi.fn();
  let status: "ok" | "no_subscription" = "no_subscription";
  const models = createModelRosterHost({ readProviderStatuses: () => ({ codex: status }) });
  const sendMessage = createCommodoreMessenger({ store, assertWritable: ownership.assertWritable, acceptsMessage: () => true });
  const create = createCommodoreCreator({ ownership, store, sendMessage, created, models });
  const tool = createCommodoreManagementTools({ stopping: () => false, list: () => entities.ids().map((id) => ({ commodoreId: id, theaters: entities.theatersOf(id) })), create: (input) => create(sourceId, input) })[0]!;
  const schemaProps = (tool.inputSchema as { properties?: Record<string, unknown> }).properties ?? {};
  expect(schemaProps).toHaveProperty("handoff");
  expect(schemaProps).not.toHaveProperty("intel");
  const input = { action: "create", alias: "Browser", theaters: [theater], description: "Own Browser work", handoff: "Keep work isolated", memoryRefs: [memory.ref] };
  const call = (args: unknown) => tool.execute(args, { cwd: dir }) as Promise<{ isError: boolean; structuredContent: Record<string, any> }>;
  events.length = 0;
  // 인계 누락·공백·제거된 intel 입력은 생성 전에 부작용 없이 거절한다.
  const { handoff: _omitted, ...withoutHandoff } = input;
  expect(await call(withoutHandoff)).toMatchObject({ isError: true, structuredContent: { error: "invalid_arguments" } });
  expect(await call({ ...input, handoff: "" })).toMatchObject({ isError: true, structuredContent: { error: "invalid_arguments" } });
  expect(await call({ ...input, handoff: "   \n\t  " })).toMatchObject({ isError: true, structuredContent: { error: "invalid_arguments" } });
  expect(await call({ ...input, intel: ["Keep work isolated"] })).toMatchObject({ isError: true, structuredContent: { error: "invalid_arguments" } });
  await expect(create(sourceId, { alias: "Browser", theaters: [theater], description: "Own Browser work", handoff: "   " })).rejects.toThrow("invalid_request");
  expect(entities.ids()).toEqual([sourceId]);
  expect(fs.readdirSync(path.join(dir, "commodore"))).toEqual([sourceId]);
  expect(store.transcriptRead(sourceId).entries).toEqual([]);
  expect(events).toEqual([]); expect(created).not.toHaveBeenCalled();
  // 소유하지 않은 실제 폴더도 새 세션 경계로 넘기지 않는다.
  expect(await call({ ...input, theaters: [dir] })).toMatchObject({ isError: true, structuredContent: { error: "theater_not_owned" } });
  // 거절된 생성은 UUID·사건을 남기지 않는다. 라우팅 OFF 자체는 거절 사유가 아니다.
  expect(await call({ ...input, commanderModel: "codex--gpt-6.2-sol" })).toMatchObject({ isError: true, structuredContent: { error: "provider_subscription_required", model: "codex--gpt-6.2-sol" } });
  status = "ok";
  expect(entities.ids()).toEqual([sourceId]);
  // 기억 항목을 쓴 뒤 인덱스 쓰기를 실패시킨다. 일부 파일·UUID·사건도 남아서는 안 된다.
  const rename = fs.renameSync;
  const fault = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
    if (String(to).includes(`${path.sep}.new-`) && String(to).endsWith(`${path.sep}memory${path.sep}MEMORY.md`)) throw new Error("injected_write_failure");
    return rename(from, to);
  });
  try { expect(await call(input)).toMatchObject({ isError: true, structuredContent: { error: "injected_write_failure" } }); }
  finally { fault.mockRestore(); }
  expect(entities.ids()).toEqual([sourceId]);
  expect(fs.readdirSync(path.join(dir, "commodore"))).toEqual([sourceId]);
  expect(events).toEqual([]); expect(created).not.toHaveBeenCalled();
  created.mockImplementationOnce(() => { throw new Error("injected_host_failure"); });
  expect(await call(input)).toMatchObject({ isError: true, structuredContent: { error: "injected_host_failure" } });
  expect(entities.ids()).toEqual([sourceId]);
  expect(fs.readdirSync(path.join(dir, "commodore"))).toEqual([sourceId]);
  expect(events).toEqual([]);

  const result = await call({ ...input, model: "codex--gpt-6.2-sol", commanderModel: "codex--gpt-6.2-sol" });
  expect(result.isError).toBe(false);
  const id = result.structuredContent.commodoreId as string;
  expect(result.structuredContent.target).toBe(`commodore:${id}`);
  expect(id).not.toBe(sourceId);
  expect(store.read(id)).toMatchObject({ model: "codex--gpt-6.2-sol", commanderModel: "codex--gpt-6.2-sol" });
  expect(store.read(id)).toMatchObject({ alias: "Browser", description: { text: input.description, rev: 1 } });
  expect(store.read(id)).not.toHaveProperty("intel");
  expect(store.read(id)?.routines ?? []).toEqual([]);
  expect(entities.theatersOf(id)).toEqual([{ path: theater }]);
  expect(ownership.additionalDirectories(id)).toEqual([theater]);
  expect(store.memory.read(id, memory.ref)).toEqual({ ...memory, links: [] });
  expect(store.memory.read(sourceId, memory.ref)).toEqual(memory);
  expect(fs.readFileSync(path.join(entities.dirOf(sourceId)!, "state.json"), "utf8")).toBe(sourceBytes);
  // 유효한 인계는 기존 메시지 경로를 통해 새 사령관의 첫 메시지로 한 번 전달된다.
  const receivedEntries = store.transcriptRead(id).entries;
  expect(receivedEntries).toHaveLength(1);
  expect(receivedEntries[0]).toMatchObject({ seq: 1, kind: "received", text: input.handoff, from: { id: sourceId, alias: "Source" } });
  const sentEntries = store.transcriptRead(sourceId).entries;
  expect(sentEntries).toHaveLength(1);
  expect(sentEntries[0]).toMatchObject({ kind: "sent", text: input.handoff, to: { id, alias: "Browser" }, ok: true, messageId: (receivedEntries[0] as { messageId: string }).messageId });
  expect(events).toHaveLength(3);
  expect(events[0]).toMatchObject({ op: "transcript", commodoreId: id, entry: { kind: "received", text: input.handoff, from: { id: sourceId, alias: "Source" } } });
  expect(events[1]).toMatchObject({ op: "transcript", commodoreId: sourceId, entry: { kind: "sent", text: input.handoff, to: { id, alias: "Browser" }, ok: true } });
  expect(events[2]).toMatchObject({ op: "state", commodoreId: id, change: "created", state: { alias: "Browser" } });
  expect((await call({ action: "list" })).structuredContent.commodores).toContainEqual({ commodoreId: id, theaters: [{ path: theater }] });
  const restored = createCommodoreOwnership(paths as never);
  expect(restored.entities.ids().sort()).toEqual([sourceId, id].sort());
  expect(restored.entities.theatersOf(id)).toEqual([{ path: theater }]);
});

it("holds deletion admission until writers stop and preserves the owner on stop or rename failure", async () => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "fleet-delete-hold-"))); dirs.push(dir);
  const ownership = createCommodoreOwnership({ consoleDataDir: dir, workspaceHash } as never);
  const id = ownership.create();
  const store = createHostStore({ dirOf: ownership.entities.dirOf, commodoreIds: ownership.entities.ids, theatersOf: ownership.entities.theatersOf, theaterIdsOf: ownership.theaterIds, emit: () => {} });
  store.setAlias(id, "Owned");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const stop = vi.fn(async (): Promise<void> => { await gate; throw new Error("archive_stop_failed"); });
  const rollback = vi.fn(), committed = vi.fn(), removing = vi.fn(), removed = vi.fn();
  const detach = vi.fn(() => ({ removedObjectives: 1, rollback, committed }));
  const deletion = createCommodoreDeletion({ ownership, store, consoleDataDir: dir,
    supervisor: { stopForDeletion: async () => {}, sync: () => {} } as never,
    summary: () => ({ commodoreId: id, alias: "Owned", label: "Owned", theaters: [], active: false, run: { phase: "off", totals: { session: 0, costUsd: 0, actions: 0 } } }) as never,
    host: { preview: () => ({ objectives: { total: 1, active: 1, archived: 0 }, runningSessions: 1 }), stopObjectives: stop, detachObjectives: detach, cleanup: () => ["settings_cleanup_failed"] }, removing, removed,
  });
  const deleting = deletion.remove(id, "Owned");
  const failed = expect(deleting).rejects.toThrow("archive_stop_failed");
  expect(() => ownership.assertWritable(id)).toThrow("commodore_deleting");
  await expect(deletion.remove(id, "Owned")).rejects.toThrow("commodore_deleting");
  expect(ownership.entities.dirOf(id)).not.toBeNull();
  expect(detach).not.toHaveBeenCalled();
  release(); await failed;
  expect(() => ownership.assertWritable(id)).not.toThrow();
  expect(store.read(id)?.alias).toBe("Owned");
  stop.mockImplementation(async () => {});
  const rename = vi.spyOn(fs, "renameSync").mockImplementation(() => { throw new Error("rename_failed"); });
  try { await expect(deletion.remove(id, "Owned")).rejects.toThrow("rename_failed"); } finally { rename.mockRestore(); }
  expect(rollback).toHaveBeenCalledTimes(1);
  expect(committed).not.toHaveBeenCalled();
  expect(ownership.entities.dirOf(id)).not.toBeNull();
  expect(removed).not.toHaveBeenCalled();
  expect(removing).not.toHaveBeenCalled();
  removing.mockImplementation(() => { expect(ownership.entities.dirOf(id)).toBeNull(); expect(committed).not.toHaveBeenCalled(); });
  committed.mockImplementation(() => { expect(removing).toHaveBeenCalledWith(id, []); expect(removed).not.toHaveBeenCalled(); });
  expect(await deletion.remove(id, "Owned")).toEqual({ deleted: id, removedObjectives: 1, warnings: ["settings_cleanup_failed"] });
  expect(store.read(id)).toBeNull();
  expect(ownership.entities.ids()).toEqual([]);
  expect(removed).toHaveBeenCalledWith(id, []);
});

function harness(now?: () => number, maxRetainedImageBytes?: number) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-commodore-"));
  dirs.push(dir);
  const objectivesDir = path.join(dir, "workspaces", "project", "objectives");
  const events: CommodoreEvent[] = [];
  let experiments = { ...DEFAULT_EXPERIMENT_SETTINGS };
  let routeBody: unknown = {};
  let routeResult: { status: number; value: unknown } = { status: 0, value: null };
  let authorized = true;
  const ctx = {
    pluginId: "objectives",
    sendReceiptsFile: path.join(dir, CONSOLE_DATA_FILES.commodoreSendReceipts),
    host: {
      security: { isTerminalAuthorized: () => authorized },
      http: { readJsonBody: async () => routeBody, writeJson: (_res: unknown, status: number, value: unknown) => { routeResult = { status, value }; } },
      experiments: { read: () => experiments },
    },
  } as unknown as CommodoreRouteContext;
  let clock = 1_000;
  const store = createCommodoreStore({ dirOf: (theaterId) => (theaterId === "t1" ? objectivesDir : theaterId === "peer" ? path.join(dir, "peer") : null), emit: (event) => events.push(event), now: now ?? (() => clock++), ...(maxRetainedImageBytes !== undefined ? { maxRetainedImageBytes } : {}) });
  const route = async (name: string, body: Record<string, unknown>, hooks: CommodoreRouteHooks = {}, method?: string, headers?: Record<string, string>) => {
    routeBody = body;
    routeResult = { status: 0, value: null };
    const target = createCommodoreRoutes(ctx, store, { theaterIds: () => ["t1"], models: createModelRosterHost({}), ...hooks }).find((entry) => entry.name === name)!;
    const query = new URLSearchParams(Object.entries(body).map(([key, value]): [string, string] => [key, String(value)]));
    const res = {
      writeHead: (status: number, headers: unknown) => { routeResult = { status, value: { headers } }; },
      end: (bytes: Uint8Array) => { routeResult.value = { ...(routeResult.value as object), bytes }; },
    };
    await target.handler({ req: { method: method ?? target.method, url: `/${name}?${query}`, headers } as never, res: res as never, pathname: name });
    return routeResult as { status: number; value: Record<string, unknown> & { state?: Record<string, unknown>; error?: string } };
  };
  return { ctx, store, events, route, objectivesDir, experiments: () => experiments, setExperiments: (next: Partial<typeof experiments>) => { experiments = resolveExperimentSettings({ ...experiments, ...next }); }, setAuthorized: (next: boolean) => { authorized = next; } };
}

it("recovers a damaged receipt ledger without replaying an interrupted send", async () => {
  const { ctx, route, store } = harness();
  const file = ctx.sendReceiptsFile;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "{broken");
  const clientSendId = randomUUID();
  const query = { clientSendId, receiptKey: randomUUID() };
  const reserve = () => route("commodore/message-receipt", { ...query, prepare: true });
  expect((await reserve()).value.status).toBe("missing");
  const preserved = fs.readdirSync(path.dirname(file)).find(name => name.startsWith("send-receipts.json.broken-"));
  expect(fs.readFileSync(path.join(path.dirname(file), preserved!), "utf8")).toBe("{broken");
  const body = { commodoreId: "t1", text: "one", receiptKey: query.receiptKey };
  const headers = { "x-fleet-client-send": clientSendId };
  expect((await route("commodore/message", body, { acceptsMessage: () => true }, "POST", headers)).status).toBe(200);
  expect(store.transcriptRead("t1").entries).toHaveLength(1);

  const interrupted = { clientSendId: randomUUID(), receiptKey: randomUUID() };
  const ledger = createSendReceipts(ctx.sendReceiptsFile, "commodore");
  ledger.query({ ...interrupted, prepare: true });
  const req = { headers: { "x-fleet-client-send": interrupted.clientSendId } };
  let fail!: () => void;
  let runs = 0;
  const send = (owner: typeof ledger) => owner.send(req, "commodore/message", { ...body, receiptKey: interrupted.receiptKey }, () => {
    runs++;
    return new Promise((_, reject) => { fail = () => reject(new Error("interrupted")); });
  }, () => false);
  const first = send(ledger);
  expect(ledger.query(interrupted).status).toBe("pending");
  await expect(send(ledger)).rejects.toThrow("send_in_progress");
  const restarted = createSendReceipts(ctx.sendReceiptsFile, "commodore");
  expect(restarted.query(interrupted).status).toBe("unknown");
  await expect(send(restarted)).rejects.toThrow("send_in_progress");
  fail();
  await expect(first).rejects.toThrow("interrupted");
  expect(ledger.query(interrupted).status).toBe("unknown");
  expect(runs).toBe(1);
});

it("refuses a known unusable person selection without changing either saved model or language", async () => {
  const h = harness();
  const id = { commodoreId: "t1" };
  let codex: "signed_out" | "expired" | "stale" = "stale";
  const hooks = { models: createModelRosterHost({ readProviderStatuses: () => ({ codex, claude: "not_connected" }) }) };
  const saved = { ...id, model: "codex--gpt-6.2-sol", effort: "medium" };
  expect((await h.route("commodore/coordinates", saved, hooks)).status).toBe(200);
  expect((await h.route("commodore/commander", saved, hooks)).status).toBe(200);
  const before = h.store.read("t1");
  codex = "signed_out";
  expect((await h.route("commodore/commander", { ...saved, language: "ko" }, hooks)).value.error).toBe("provider_not_connected");
  codex = "expired";
  expect((await h.route("commodore/coordinates", { ...saved, language: "ko" }, hooks)).value.error).toBe("provider_credentials_expired");
  expect((await h.route("commodore/coordinates", { ...saved, model: "sonnet" }, hooks)).value.error).toBe("provider_not_connected");
  expect((await h.route("commodore/commander", { ...saved, model: "nonexistent-model" }, hooks)).value.error).toBe("model_not_in_roster");
  expect(h.store.read("t1")).toEqual(before);
});

describe("commodore cli gate", () => {
  it("reports the host CLI status and stays open when no probe is wired", async () => {
    const h = harness();
    expect((await h.route("commodore/cli-status", { commodoreId: "t1" }, { cliStatus: async () => ({ status: "missing" }) })).value).toMatchObject({ status: "missing" });
    expect((await h.route("commodore/cli-status", { commodoreId: "t1" }, { cliStatus: async () => ({ status: "signedout" }) })).value).toMatchObject({ status: "signedout" });
    // 옛 호스트·테스트에는 판정 훅이 없다 — 근거 없이 보내기를 막지 않는다.
    expect((await h.route("commodore/cli-status", { commodoreId: "t1" })).value).toMatchObject({ status: "ready" });
    expect((await h.route("commodore/cli-status", { commodoreId: "unknown" })).status).toBe(404);
  });
});

describe("commodore theater state", () => {
  it("persists UUID entities with canonical non-exclusive Theater scopes and isolated routines, description and intel", async () => {
    const h = harness();
    // 엔티티 저장 무결성: id는 폴더에만, 연결은 path 하나만 남기고 색인은 재구성한다.
    const root = path.join(h.objectivesDir, "entities");
    const theater = path.join(h.objectivesDir, "theater");
    fs.mkdirSync(theater, { recursive: true });
    const canonical = fs.realpathSync.native(theater);
    const entities = createCommodoreEntities(root, workspaceHash);
    const id = entities.create(theater);
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(entities.create(theater)).toBe(id);
    const entityFile = path.join(root, id, "state.json");
    const disk = JSON.parse(fs.readFileSync(entityFile, "utf8"));
    expect(disk.theaters).toEqual([{ path: canonical }]);
    expect(disk).not.toHaveProperty("id");
    expect(entities.resolve(workspaceHash(canonical))).toBe(id);
    const entityEvents: CommodoreEvent[] = [];
    const entityStore = createHostStore({ dirOf: entities.dirOf, commodoreIds: entities.ids, theatersOf: entities.theatersOf, theaterIdsOf: entities.theaterIds, replaceTheatersInIndex: entities.replaceTheatersInIndex, emit: (event) => entityEvents.push(event) });
    entityStore.setDescription(id, "Keep entity links intact.");
    // UUID 이름은 경로 연결·실행 설정과 독립적으로 보존된다.
    entityStore.setAlias(id, "Flagship");
    const reopenedEntity = createHostStore({ dirOf: entities.dirOf, commodoreIds: entities.ids, theatersOf: entities.theatersOf, theaterIdsOf: entities.theaterIds, emit: () => {} });
    expect(reopenedEntity.read(id)?.alias).toBe("Flagship");
    expect(reopenedEntity.read(id)?.routines).toBeUndefined();
    reopenedEntity.setAlias(id, null);
    expect(JSON.parse(fs.readFileSync(entityFile, "utf8"))).not.toHaveProperty("alias");
    expect(JSON.parse(fs.readFileSync(entityFile, "utf8")).theaters).toEqual([{ path: canonical }]);
    expect(entityEvents[0]).toMatchObject({ commodoreId: id, theaterIds: [workspaceHash(canonical)] });
    expect(JSON.stringify(entityEvents)).not.toContain(canonical);
    const secondTheater = path.join(h.objectivesDir, "second");
    fs.mkdirSync(secondTheater);
    const secondId = entities.create(secondTheater);
    entityStore.setTheaters(secondId, [...entities.theatersOf(secondId), { path: canonical }]);
    expect(entities.resolve(workspaceHash(canonical))).toBeNull();
    expect(entities.resolveAll(workspaceHash(canonical))).toEqual([id, secondId].sort());
    const emptyId = entities.create();
    expect(entities.theatersOf(emptyId)).toEqual([]);
    const beforeFailedWrite = fs.readFileSync(path.join(root, secondId, "state.json"), "utf8");
    const rename = vi.spyOn(fs, "renameSync").mockImplementationOnce(() => { throw new Error("write_failed"); });
    expect(() => entityStore.setTheaters(secondId, [])).toThrow("write_failed");
    rename.mockRestore();
    expect(fs.readFileSync(path.join(root, secondId, "state.json"), "utf8")).toBe(beforeFailedWrite);
    expect(entities.resolveAll(workspaceHash(canonical))).toContain(secondId);
    // 손편집 중복과 링크·손상은 원본을 건드리지 않고 경고와 함께 제외한다.
    const loser = "ffffffff-ffff-ffff-ffff-ffffffffffff";
    fs.mkdirSync(path.join(root, loser));
    const preserved = fs.readFileSync(entityFile, "utf8");
    fs.writeFileSync(path.join(root, loser, "state.json"), preserved);
    fs.symlinkSync(path.join(root, id), path.join(root, "00000000-0000-0000-0000-000000000000"));
    fs.mkdirSync(path.join(root, "invalid-id"));
    fs.writeFileSync(path.join(root, secondId, "state.json"), "broken");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const restored = createCommodoreEntities(root, workspaceHash);
      expect(restored.resolveAll(workspaceHash(canonical))).toEqual([id, loser].sort());
      expect(restored.ids().sort()).toEqual([id, loser, emptyId].sort());
      expect(fs.readFileSync(path.join(root, loser, "state.json"), "utf8")).toBe(preserved);
      expect(warn).toHaveBeenCalled();
      fs.rmSync(theater, { recursive: true });
      expect(createCommodoreEntities(root, workspaceHash).resolveAll(workspaceHash(canonical))).toEqual([id, loser].sort());
    } finally { warn.mockRestore(); }
    const stateFile = path.join(h.objectivesDir, "state.json");

    h.setExperiments({ commodore: false }); // 옛 저장값은 사령관 표면을 숨기지 않는다.
    expect((await h.route("commodore/state", { commodoreId: "t1" })).value).toMatchObject({ enabled: true, active: true, run: { phase: "idle", totals: { session: 0, costUsd: 0, actions: 0 } }, state: { description: { text: "", rev: 0 } } });
    expect((await h.route("commodore/state", { commodoreId: "unknown" })).status).toBe(404);
    expect(fs.existsSync(stateFile)).toBe(false);
    expect(createCommodoreRoutes(h.ctx, h.store).some((route) => route.name === "commodore/autonomy")).toBe(false);
    // 별칭 쓰기는 실행이 꺼져 있어도 되고, 응답·재시작·사건은 같은 사령관 상태를 읽는다.
    expect((await h.route("commodore/alias", { commodoreId: "t1", alias: "  Flagship  " })).value).toMatchObject({ active: true, state: { alias: "Flagship" } });
    expect(createCommodoreStore({ dirOf: () => h.objectivesDir, emit: () => undefined }).read("t1")?.alias).toBe("Flagship");
    expect(await h.route("commodore/alias", { commodoreId: "t1", alias: "abc\u202Egnp.exe" })).toMatchObject({ status: 400 });
    expect((await h.route("commodore/alias", { commodoreId: "t1", alias: null })).value.state).not.toHaveProperty("alias");
    expect(createCommodoreStore({ dirOf: () => h.objectivesDir, emit: () => undefined }).read("t1")).not.toHaveProperty("alias");

    // 옛 Settings 좌표는 무시하지만 Theater 별 선택은 아래 경로에서 유지된다.
    h.setExperiments({ commodore: true, commodoreModel: "haiku", commodoreEffort: "low" });
    expect((await h.route("commodore/state", { commodoreId: "t1" })).value).toMatchObject({ active: true, defaults: { model: "opus[1m]", effort: "high" }, run: { phase: "idle" } });
    expect(commodoreActive(h.ctx, h.store, "t1")).toBe(true);
    // 서랍의 요청이 사람의 언어를 남긴다 — 사령관 기록의 언어가 된다.
    expect((await h.route("commodore/state", { commodoreId: "t1", language: "ko" })).value.state).toMatchObject({ language: "ko" });

    // 지시 — 본문이 바뀔 때만 개정이 오르고, 같은 본문은 사건도 내지 않는다(사령관을 헛되이 깨우지 않는다).
    expect((await h.route("commodore/description", { commodoreId: "t1", text: "Fix remote first." })).value.state).toMatchObject({ description: { text: "Fix remote first.", rev: 1 } });
    const before = h.events.length;
    expect((await h.route("commodore/description", { commodoreId: "t1", text: "Fix remote first." })).value.state).toMatchObject({ description: { rev: 1 } });
    expect(h.events.length).toBe(before);

    // 정보 라우트는 제거됐다.
    const routeNames = createCommodoreRoutes(h.ctx, h.store, { theaterIds: () => ["t1"], models: createModelRosterHost({}) }).map((entry) => entry.name);
    expect(routeNames.some((name) => name.startsWith("commodore/intel/"))).toBe(false);
    expect((await h.route("commodore/coordinates", { commodoreId: "t1", model: "sonnet", effort: null })).status).toBe(400);
    // Gateway scoped Claude 표기도 받되 정준 id(실행 id)로 접어 저장한다.
    expect((await h.route("commodore/coordinates", { commodoreId: "t1", model: "claude--sonnet", effort: "xhigh" })).value.state).toMatchObject({ model: "sonnet[1m]", effort: "xhigh" });
    // 속도도 같은 좌표로 저장된다 — Ultrafast까지 왕복하고 새 저장소가 그대로 읽는다.
    expect((await h.route("commodore/coordinates", { commodoreId: "t1", model: "codex--gpt-6.2-sol", effort: "high", speed: "ultrafast" })).value.state).toMatchObject({ model: "codex--gpt-6.2-sol", effort: "high", speed: "ultrafast" });
    expect((await h.route("commodore/coordinates", { commodoreId: "t1", model: null, effort: null, speed: "fast" })).status).toBe(400);

    // 영속 — 새 저장소가 같은 파일에서 같은 상태를 읽는다. 옛 실험 설정은 자율 운영을 바꾸지 않는다.
    const saved = JSON.parse(fs.readFileSync(stateFile, "utf8")) as Record<string, unknown>;
    expect(saved).toMatchObject({ description: { rev: 1 }, model: "codex--gpt-6.2-sol", effort: "high", speed: "ultrafast" });
    expect(createCommodoreStore({ dirOf: () => h.objectivesDir, emit: () => undefined }).read("t1")).toEqual(h.store.read("t1"));
    // 재시작 복원은 등록된 Theater 를 훑는다 — 읽을 수 없는 Theater 는 빠지고 던지지 않는다.
    expect(createCommodoreStore({ dirOf: (id) => (id === "t1" ? h.objectivesDir : null), commodoreIds: () => ["t1", "gone"], emit: () => undefined }).availableCommodores()).toEqual(["t1"]);
    h.setExperiments({ commodore: false });
    expect(commodoreActive(h.ctx, h.store, "t1")).toBe(true);
    expect(h.events.map((event) => event.op === "state" ? event.change : event.op)).toEqual(["alias", "alias", "language", "description", "coordinates", "coordinates"]);

    // 저장된 스위치와 실행 가능 여부는 별개다. 보드 없는 view는 꺼짐이며 켜기 요청도 거절한다.
    expect((await h.route("commodore/state", { commodoreId: "t1" }, { boardReady: () => false })).value).toMatchObject({ boardReady: false, active: false, state: { description: { rev: 1 } }, run: { phase: "off" } });
    // 같은 origin 의 Console 만 지난다.
    h.setAuthorized(false);
    expect((await h.route("commodore/state", { commodoreId: "t1" })).status).toBe(401);
    expect((await h.route("commodore/alias", { commodoreId: "t1", alias: "Forbidden" })).status).toBe(401);
    expect(h.store.read("t1")).not.toHaveProperty("alias");
  });

  it("refuses unavailable recipients but accepts messages without routines, appends the log in order and pages it from the newest end", async () => {
    const h = harness();
    h.store.transcriptAppend("t1", { kind: "session", event: "opened" });
    h.store.transcriptAppend("t1", { kind: "wake", reasons: ["description changed"] });
    h.store.transcriptAppend("t1", { kind: "tool", name: "console_objectives", action: "complete", objectiveId: "o1", title: "Remote pairing" });
    // 그 Theater 의 자율 운영이 꺼져 있으면 메시지는 거절되고 기록에 남지 않는다.
    expect(await h.route("commodore/message", { commodoreId: "t1", text: "Lost?" })).toMatchObject({ status: 409, value: { error: "commodore_inactive" } });
    expect(h.store.transcriptRead("t1").entries).toHaveLength(3);
    // 설정은 켜졌지만 감독자 알림이 아직 오지 않은 경계 — 받을 runner가 없으면 기록도 남기지 않는다.
    expect(await h.route("commodore/message", { commodoreId: "t1", text: "Before the runner." }, { run: () => null })).toMatchObject({ status: 409, value: { error: "commodore_inactive" } });
    expect(h.store.transcriptRead("t1").entries).toHaveLength(3);
    const hooks: CommodoreRouteHooks = { acceptsMessage: () => true, run: () => ({ phase: "idle" }), objective: (id) => id === "missing" ? null : { id, commodoreId: id === "foreign" ? "t2" : "t1", title: id === "o1" ? "Small scope" : `Scope ${id}`, ...(id === "gone" ? { removed: { at: 1 } } : {}) } };
    expect((await h.route("commodore/message", { commodoreId: "t1", objectiveId: "foreign", text: "wrong scope" }, hooks)).value).toMatchObject({ error: "objective_owner_mismatch" });
    expect((await h.route("commodore/message", { commodoreId: "t1", objectiveId: "missing", text: "missing scope" }, hooks)).value).toMatchObject({ error: "unknown_objective" });
    // 본문 속 지휘관 참조 — 같은 Theater 의 지운 적 없는 목표만, 셋까지, 본문의 표식 글자 수와 짝이 맞을 때만 기록한다. 참조와 짝이 맞지
    // 않는 표식 글자는 거절한다(검증하지 않은 참조가 서지 않는다).
    for (const [body, error] of [
      [{ text: `${MARK} vs ${MARK}`, references: ["o2", "foreign"] }, "objective_owner_mismatch"],
      [{ text: `${MARK} ${MARK}`, references: ["o2", "missing"] }, "unknown_objective"],
      [{ text: MARK, references: ["gone"] }, "unknown_objective"],
      [{ text: MARK.repeat(4), references: ["o2", "o3", "o4", "o5"] }, "invalid_request"],
      [{ text: `typed ${MARK} by hand ${MARK}`, references: ["o2"] }, "invalid_request"],
      [{ text: MARK, references: ["o2", "o3"] }, "invalid_request"],
      [{ text: `${MARK}${MARK}`, references: ["o2", "o2"] }, "invalid_request"],
    ] as const) expect((await h.route("commodore/message", { commodoreId: "t1", ...body }, hooks)).value).toMatchObject({ error });
    expect(h.store.transcriptRead("t1").entries).toHaveLength(3);
    // 참조 없는 본문의 표식 글자(이미지 섞인 서식 글을 붙여 넣으면 브라우저가 만든다)는 지우고 받는다 — 참조는 서지 않는다.
    expect((await h.route("commodore/message", { commodoreId: "t1", text: `pasted ${MARK} note` }, hooks)).value.entry).toEqual(expect.objectContaining({ seq: 4, text: "pasted  note" }));
    expect(h.store.transcriptRead("t1").entries.at(-1)).not.toHaveProperty("references");
    const text = `Compare ${MARK} with ${MARK}${MARK}; prefer small objectives.`;
    const clientSendId = randomUUID();
    const receiptKey = randomUUID();
    const query = { clientSendId, receiptKey };
    expect(await h.route("commodore/message-receipt", query)).toMatchObject({ value: { status: "unknown" } });
    expect(await h.route("commodore/message-receipt", { ...query, prepare: true })).toMatchObject({ value: { status: "missing" } });
    const sent = await h.route("commodore/message", { commodoreId: "t1", objectiveId: "o1", text, references: ["o2", "o3", "o4"], receiptKey }, hooks, "POST", { "x-fleet-client-send": clientSendId });
    expect(h.events.findLast((event) => event.op === "transcript")).toMatchObject({ clientSendId, entry: sent.value.entry });
    // Each route call reopens the ledger. A lost reply must not append or wake twice.
    expect(await h.route("commodore/message-receipt", { clientSendId, receiptKey: randomUUID() })).toMatchObject({ value: { status: "unknown" } });
    expect((await h.route("commodore/message-receipt", query)).value).toEqual({ status: "accepted", result: { position: { seq: 5, at: expect.any(Number) } } });
    expect(await h.route("commodore/message", { commodoreId: "t1", objectiveId: "o1", text, references: ["o2", "o3", "o4"], receiptKey }, hooks, "POST", { "x-fleet-client-send": clientSendId })).toMatchObject({ status: 200, value: { position: { seq: 5 } } });
    expect(await h.route("commodore/message", { commodoreId: "t1", text: "changed", receiptKey }, hooks, "POST", { "x-fleet-client-send": clientSendId })).toMatchObject({ status: 409, value: { error: "send_id_conflict" } });
    const references = [{ id: "o2", title: "Scope o2" }, { id: "o3", title: "Scope o3" }, { id: "o4", title: "Scope o4" }];
    expect(sent.value.entry).toMatchObject({ seq: 5, kind: "message", text, objective: { id: "o1", title: "Small scope" }, references });
    expect(createCommodoreStore({ dirOf: () => h.objectivesDir, emit: () => undefined }).transcriptRead("t1").entries.at(-1)).toMatchObject({ objective: { id: "o1", title: "Small scope" }, references });
    expect(h.events.filter((event) => event.op === "transcript")).toHaveLength(5);
    expect(await h.route("commodore/message", { commodoreId: "t1", text: "Lost?" })).toMatchObject({ status: 409, value: { error: "commodore_inactive" } });

    const page = (await h.route("commodore/transcript", { commodoreId: "t1", limit: 2 })).value as { entries: { seq: number; kind: string }[]; hasMore: boolean };
    expect(page.entries.map((entry) => entry.seq)).toEqual([4, 5]);
    expect(page.entries.at(-1)).not.toHaveProperty("clientSendId");
    expect(page.hasMore).toBe(true);
    const older = (await h.route("commodore/transcript", { commodoreId: "t1", limit: 3, before: 4 })).value as { entries: { seq: number }[]; hasMore: boolean };
    expect(older.entries.map((entry) => entry.seq)).toEqual([1, 2, 3]);
    expect(older.hasMore).toBe(false);

    // 재기동 뒤에도 seq 는 이어진다 — 기록 파일이 커서의 진실이다.
    const reopened = createCommodoreStore({ dirOf: () => h.objectivesDir, emit: () => undefined });
    expect(reopened.transcriptAppend("t1", { kind: "result", outcome: "ok", costUsd: 0.2 }).seq).toBe(6);
    expect((await h.route("commodore/retry", { commodoreId: "t1" }))).toMatchObject({ status: 409, value: { error: "commodore_not_retrying" } });
  });

  it("validates scoped inline references before recording a Commodore message and preserves legacy file prompts", async () => {
    const h = harness();
    const plugins = {
      listGlobal: () => ["helper@team", "lint@team"],
      resolve: (ids: readonly string[]) => ids.includes("helper@team") ? [{ id: "helper@team", name: "Helper", path: "/unused", mcpServers: {}, env: {} }] : [],
    } as unknown as import("../features/commodore/host/plugins.js").CommodorePlugins;
    const hooks: CommodoreRouteHooks = {
      acceptsMessage: () => true,
      run: () => ({ phase: "idle" }),
      objective: (id) => ({ id, commodoreId: id === "other" ? "peer" : "t1", title: `Obj ${id}` }),
      composerTools: {
        browserAvailable: () => true,
        tab: (id) => id === "closed" ? null : { spaceId: id === "live" ? "commodore:t1" : "commodore:peer", title: "Page title", documentId: "current" },
        computerStatus: async () => ({ enabled: true, supported: true, helperAvailable: true, missingPermissions: ["accessibility"], permissionHolder: null, selfCheckFailed: false }),
      },
      plugins,
    };

    const peerObjective = { kind: "peerObjective", id: "other", commodoreId: "peer" };
    const send = (...references: unknown[]) => h.route("commodore/message", { commodoreId: "t1", text: MARK.repeat(references.length), references }, hooks);
    expect((await send({ ...peerObjective, id: "o1" })).value.error).toBe("objective_owner_mismatch");
    expect((await send({ ...peerObjective, commodoreId: "t1" })).value.error).toBe("self_target");
    expect((await send("o1", "o2", "o3", peerObjective)).value.error).toBe("invalid_request");
    expect((await send({ kind: "tool", id: "computer" })).value.error).toBe("invalid_context_reference");
    expect((await send({ kind: "tab", id: "other-space" })).value.error).toBe("invalid_context_reference");
    expect((await send({ kind: "tab", id: "closed" })).value.error).toBe("invalid_context_reference");
    expect((await send({ kind: "tab", id: "live", sourceDocumentId: "previous" })).value.error).toBe("invalid_context_reference");
    expect((await send({ kind: "tab", id: "live", title: "spoof" })).value.error).toBe("invalid_request");
    expect(h.store.transcriptRead("t1").entries).toHaveLength(0);
    expect((await send(peerObjective, { kind: "tool", id: "browser" }, { kind: "tab", id: "live", sourceDocumentId: "current" })).status).toBe(200);
    const recorded = createCommodoreStore({ dirOf: () => h.objectivesDir, emit: () => undefined }).transcriptRead("t1").entries.at(-1);
    if (recorded?.kind !== "message") throw new Error("expected a recorded message");
    expect(recorded.references).toEqual([
      { ...peerObjective, title: "Obj other" },
      { kind: "tool", id: "browser", title: "Fleet Browser" },
      { kind: "tab", id: "live", title: "Page title" },
    ]);
    const rendered = messagePromptText(recorded);
    expect(rendered).toContain('"commodoreId":"peer","objectiveId":"other"');
    expect(rendered).toContain('{"tool":"fleet-browser","tabId":"live"}');
    expect(rendered).not.toMatch(/Page title|read them with your board tools|relay what they ask|Installed plugins/);
    expect(h.store.transcriptRead("peer").entries).toHaveLength(0);

    expect((await send({ kind: "tab", id: "live" })).status).toBe(200);

    // 미설치 플러그인 거절.
    expect(await h.route("commodore/message", {
      commodoreId: "t1",
      text: `Use ${MARK}`,
      references: [{ kind: "plugin", id: "uninstalled@team" }],
    }, hooks)).toMatchObject({ status: 409, value: { error: "plugin_not_found" } });

    // 신규 파일 참조 입력은 스키마 경계에서 400 invalid_request로 거절한다.
    expect(await h.route("commodore/message", {
      commodoreId: "t1",
      text: `Check ${MARK}`,
      references: [{ kind: "file", path: "src/main.ts" }],
    }, hooks)).toMatchObject({ status: 400, value: { error: "invalid_request" } });

    // 엔티티(목표+동료 사령관) 합계 상한(3)은 유지하되, 플러그인을 섞어 총 4개(<=12)는 허용.
    expect(await h.route("commodore/message", {
      commodoreId: "t1",
      text: `${MARK}${MARK}${MARK}${MARK}`,
      references: ["o1", "o2", "o3", "o4"],
    }, hooks)).toMatchObject({ status: 400, value: { error: "invalid_request" } });

    const sent = await h.route("commodore/message", {
      commodoreId: "t1",
      text: `Review ${MARK} with ${MARK} and ${MARK} (${MARK})`,
      references: [
        "o1",
        { kind: "plugin", id: "helper@team" },
        { kind: "plugin", id: "lint@team" },
        "o2",
      ],
    }, hooks);
    expect(sent.status).toBe(200);
    const entry = sent.value.entry as Extract<CommodoreTranscriptEntry, { kind: "message" }>;
    expect(entry.references).toEqual([
      { id: "o1", title: "Obj o1" },
      { kind: "plugin", id: "helper@team", title: "Helper" },
      { kind: "plugin", id: "lint@team", title: "lint" },
      { id: "o2", title: "Obj o2" },
    ]);

    // messagePromptText: [@p] 헤더 + 기존 [@n]/[@cn] 및 레거시 저장 기록의 [@f] 읽기 호환.
    const prompt = messagePromptText({
      text: `Check ${MARK} ${MARK} ${MARK} ${MARK}`,
      references: [
        { id: "o1", title: "Alpha" },
        { kind: "commodore", id: "peer", title: "Peer" },
        { kind: "plugin", id: "helper@team", title: "Helper" },
        { kind: "file", id: "src/main.ts", title: "main.ts", path: "src/main.ts" },
      ],
    });
    expect(prompt).toContain('[@1] {"id":"o1","title":"Alpha"}');
    expect(prompt).toContain('[@c2] {"id":"peer","alias":"Peer"}');
    expect(prompt).toContain('[@p3] {"id":"helper@team","name":"Helper"}');
    expect(prompt).toContain('[@f4] {"path":"src/main.ts","name":"main.ts"}');
    expect(prompt).toContain("Check [@1] [@c2] [@p3] [@f4]");
  });

  it("validates threadObjectiveId ownership on commodore/message and aligns transcriptRead pages to opening wake boundaries", async () => {
    const h = harness();
    const hooks: CommodoreRouteHooks = {
      acceptsMessage: () => true,
      run: () => ({ phase: "idle" }),
      objective: (id) => id === "missing" ? null : { id, commodoreId: id === "foreign" ? "t2" : "t1", title: `Title ${id}`, ...(id === "gone" ? { removed: { at: 1 } } : {}) },
    };
    expect((await h.route("commodore/message", { commodoreId: "t1", threadObjectiveId: "missing", text: "nope" }, hooks)).value).toMatchObject({ error: "unknown_objective" });
    expect((await h.route("commodore/message", { commodoreId: "t1", threadObjectiveId: "gone", text: "nope" }, hooks)).value).toMatchObject({ error: "unknown_objective" });
    expect((await h.route("commodore/message", { commodoreId: "t1", threadObjectiveId: "foreign", text: "nope" }, hooks)).value).toMatchObject({ error: "objective_owner_mismatch" });
    expect(h.store.transcriptRead("t1").entries).toHaveLength(0);

    const posted = await h.route("commodore/message", { commodoreId: "t1", threadObjectiveId: "o1", text: "Keep retry cap at 3." }, hooks);
    expect(posted.status).toBe(200);
    expect(posted.value.entry).toMatchObject({ seq: 1, kind: "message", text: "Keep retry cap at 3.", threadObjectiveId: "o1" });
    expect(posted.value.entry).not.toHaveProperty("objective");
    expect(posted.value.entry).not.toHaveProperty("references");

    // 턴 경계 정렬: 페이지 절단이 턴 중간(`wake`~`result` 사이)에 걸리면 직전 여는 `wake`·`wake-scope`까지 포함하고 `hasMore`를 조정한다.
    h.store.transcriptAppend("t1", { kind: "wake", turnId: "t_1", source: "wake", threadObjectiveId: "o1", reasons: ["review:1"] }); // seq 2
    h.store.transcriptAppend("t1", { kind: "wake-scope", turnId: "t_1", source: "wake", threadObjectiveId: "o1", woke: [{ id: "o1", codes: ["review"] }] }); // seq 3
    h.store.transcriptAppend("t1", { kind: "tool", turnId: "t_1", source: "wake", threadObjectiveId: "o1", name: "console_objectives", action: "steer", objectiveId: "o1", ok: true }); // seq 4
    h.store.transcriptAppend("t1", { kind: "text", turnId: "t_1", source: "wake", threadObjectiveId: "o1", text: "Turn 1 reply" }); // seq 5
    h.store.transcriptAppend("t1", { kind: "result", turnId: "t_1", source: "wake", threadObjectiveId: "o1", outcome: "ok" }); // seq 6
    h.store.transcriptAppend("t1", { kind: "wake", turnId: "t_2", source: "wake", threadObjectiveId: "o2", reasons: ["settled:1"] }); // seq 7
    h.store.transcriptAppend("t1", { kind: "wake-scope", turnId: "t_2", source: "wake", threadObjectiveId: "o2", woke: [{ id: "o2", codes: ["settled"] }] }); // seq 8
    // 중간의 깨진 줄은 페이지 크기에 포함하지 않고, 턴을 여는 wake도 가리지 않는다.
    fs.appendFileSync(path.join(h.objectivesDir, "transcript.jsonl"), "{broken\n");
    h.store.transcriptAppend("t1", { kind: "text", turnId: "t_2", source: "wake", threadObjectiveId: "o2", text: "Turn 2 reply" }); // seq 9
    h.store.transcriptAppend("t1", { kind: "result", turnId: "t_2", source: "wake", threadObjectiveId: "o2", outcome: "ok" }); // seq 10

    const latest = h.store.transcriptRead("t1", { limit: 2 });
    expect(latest.entries.map((entry) => entry.seq)).toEqual([7, 8, 9, 10]);
    expect(latest.hasMore).toBe(true);

    // 이전 페이지도 `before: 7, limit: 2`가 턴 1 중간을 자르므로 seq 2(`wake`)·3(`wake-scope`)까지 포함하고 seq 1이 남아 `hasMore: true`다.
    const middle = h.store.transcriptRead("t1", { limit: 2, before: latest.entries[0]!.seq });
    expect(middle.entries.map((entry) => entry.seq)).toEqual([2, 3, 4, 5, 6]);
    expect(middle.hasMore).toBe(true);

    const oldest = h.store.transcriptRead("t1", { limit: 2, before: middle.entries[0]!.seq });
    expect(oldest.entries.map((entry) => entry.seq)).toEqual([1]);
    expect(oldest.hasMore).toBe(false);

    // 재오픈(JSONL 라운드트립) 시 새 선택 필드가 손실 없이 복원된다.
    const reopened = createCommodoreStore({ dirOf: () => h.objectivesDir, emit: () => undefined });
    const roundtripped = reopened.transcriptRead("t1", { limit: 20 }).entries;
    expect(roundtripped[0]).toMatchObject({ kind: "message", threadObjectiveId: "o1" });
    expect(roundtripped[4]).toMatchObject({ kind: "text", turnId: "t_1", source: "wake", threadObjectiveId: "o1" });
  });
  it("contains message previews and bounds copies by retained bytes and transcript history", async () => {
    const png = Buffer.from("iVBORw0KGgo=", "base64");
    const h = harness(undefined, png.byteLength * 2);
    const files = createLaunchAttachmentStore({ dataDir: h.objectivesDir });
    const attachments = files.forPlugin("objectives");
    Object.assign(h.ctx.host, { attachments });
    const hooks = { run: () => ({ phase: "idle" as const }) };
    const send = async () => {
      const { id } = files.save(png);
      const result = await h.route("commodore/message", { commodoreId: "t1", text: "Image", attachmentIds: [id] }, hooks);
      expect(result.status).toBe(200);
      const entry = result.value.entry as { messageId: string; attachments: { id: string; preview?: true }[] };
      return { entry, query: { commodoreId: "t1", messageId: entry.messageId, attachmentId: id } };
    };
    try {
      const old = await send();
      h.setAuthorized(false);
      expect((await h.route("commodore/attachment", old.query)).status).toBe(401);
      h.setAuthorized(true);
      expect((await h.route("commodore/attachment", old.query, {}, "POST")).status).toBe(405);
      expect((await h.route("commodore/attachment", { ...old.query, commodoreId: "t2" })).status).toBe(404);
      expect((await h.route("commodore/attachment", { ...old.query, attachmentId: "../state" })).status).toBe(400);
      const images = path.join(h.objectivesDir, "images");
      const file = path.join(images, old.entry.messageId, `${old.query.attachmentId}.png`);
      const outside = path.join(h.objectivesDir, "outside");
      fs.mkdirSync(outside);
      fs.writeFileSync(path.join(outside, "secret.png"), png);
      fs.unlinkSync(file);
      fs.symlinkSync(path.join(outside, "secret.png"), file);
      expect((await h.route("commodore/attachment", old.query)).status).toBe(404);
      fs.unlinkSync(file);
      fs.writeFileSync(file, png);
      // 부모 링크도 거절한다. 사본 실패는 메시지를 잃게 하지 않고 참조 표시로 폴백한다.
      fs.renameSync(images, `${images}-saved`);
      fs.symlinkSync(outside, images);
      expect((await h.route("commodore/attachment", old.query)).status).toBe(404);
      const fallback = await send();
      expect(fallback.entry.attachments[0]).not.toHaveProperty("preview");
      expect(attachments.read("t1", fallback.entry.messageId)[0]!.bytes).toEqual(png);
      expect(fs.readdirSync(outside)).toEqual(["secret.png"]);
      fs.unlinkSync(images);
      fs.renameSync(`${images}-saved`, images);
      // 크기 합산은 링크를 따라가지 않는다. 텍스트가 작아도 사본 두 장의 총량 상한은 즉시 적용한다.
      fs.symlinkSync(path.join(outside, "secret.png"), path.join(path.dirname(file), "outside.png"));
      const middle = await send();
      expect((await h.route("commodore/attachment", old.query)).status).toBe(200);
      // mtime 을 뒤집어도 메시지 seq 가 가장 오래된 사본을 먼저 고른다. 방금 보낸 사본은 보존한다.
      fs.utimesSync(path.dirname(file), new Date("2099-01-01"), new Date("2099-01-01"));
      const newest = await send();
      expect((await h.route("commodore/attachment", old.query)).status).toBe(404);
      expect((await h.route("commodore/attachment", middle.query)).status).toBe(200);
      expect((await h.route("commodore/attachment", newest.query)).status).toBe(200);
      expect(fs.readdirSync(images).sort()).toEqual([middle.entry.messageId, newest.entry.messageId].sort());
      expect(fs.readFileSync(path.join(outside, "secret.png"))).toEqual(png);
      // 기록의 앞 절반이 떨어질 때 그 메시지 사본만 거둔다. 아직 남은 메시지의 사본은 보존한다.
      for (let index = 0; index < 240; index += 1) h.store.transcriptAppend("t1", { kind: "text", text: "x".repeat(MAX_TRANSCRIPT_TEXT) });
      const recent = await send();
      for (let index = 0; index < 50; index += 1) h.store.transcriptAppend("t1", { kind: "text", text: "x".repeat(MAX_TRANSCRIPT_TEXT) });
      expect(fs.existsSync(path.join(images, newest.entry.messageId))).toBe(false);
      expect((await h.route("commodore/attachment", newest.query)).status).toBe(404);
      expect((await h.route("commodore/attachment", recent.query))).toMatchObject({ status: 200, value: { bytes: png } });
      h.store.transcriptClear("t1");
      expect((await h.route("commodore/attachment", recent.query)).status).toBe(404);
      expect(fs.existsSync(images)).toBe(false);
    } finally { attachments.dispose(); files.cleanup(); }
  });
  it("serves a plugin icon only as a verified image inside that plugin's folder, and a detail README only from inside that folder", async () => {
    const h = harness();
    const root = path.join(h.objectivesDir, "plugins");
    const market = path.join(root, "markets", "team");
    const pluginDir = path.join(market, "plugins", "tool");
    const relativeExternalDir = path.join(market, "external_plugins", "linear");
    for (const dir of [path.join(pluginDir, ".claude-plugin"), path.join(relativeExternalDir, ".claude-plugin"), path.join(market, ".claude-plugin"), path.join(root, "claude", "plugins")]) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(relativeExternalDir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "linear" }));
    fs.writeFileSync(path.join(market, ".claude-plugin", "marketplace.json"), JSON.stringify({
      name: "team",
      owner: { name: "Team" },
      plugins: [
        { name: "tool", source: "./plugins/tool" },
        { name: "linear", source: "./external_plugins/linear" },
        { name: "cloudflare", source: { source: "url", url: "https://github.com/Cloudflare/skills.git" } },
        { name: "bad-remote", source: { source: "github", repo: "evil/plugin" } },
      ],
    }));
    fs.writeFileSync(path.join(root, "claude", "plugins", "known_marketplaces.json"), JSON.stringify({ team: { installLocation: market } }));
    fs.writeFileSync(path.join(root, "registry.json"), JSON.stringify({ version: 1, marketplaces: [{ name: "team", kind: "github", locator: "org/team", preset: false, enabled: true, status: "ready" }], trusted: {} }));
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
    const jpg = Buffer.from("ffd8ffe000104a4649460001", "hex");
    const declare = (icon: string) => fs.writeFileSync(path.join(pluginDir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "tool", icon }));
    let cliCalls = 0;
    const avatarCalls: string[] = [];
    const hooks = {
      plugins: createCommodorePlugins({
        root,
        executable: async () => { cliCalls += 1; return "false"; },
        fetchAvatar: async (owner) => {
          avatarCalls.push(owner);
          if (owner === "cloudflare") return { bytes: jpg, mime: "image/jpeg" };
          if (owner === "org") return { bytes: png, mime: "image/png" };
          if (owner === "evil") return { bytes: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>"), mime: "image/svg+xml" };
          return null;
        },
      }),
    };
    const icon = (pluginId = "tool@team") => h.route("commodore/plugins/icon", { pluginId }, hooks);
    const marketIcon = (name = "team") => h.route("commodore/marketplaces/icon", { name }, hooks);

    fs.writeFileSync(path.join(pluginDir, "icon.png"), png);
    declare("./icon.png");
    expect(await icon()).toMatchObject({ status: 200, value: { bytes: png, headers: { "Content-Type": "image/png", "Content-Security-Policy": expect.stringContaining("sandbox") } } });
    h.setAuthorized(false);
    expect((await icon()).status).toBe(401);
    expect((await marketIcon()).status).toBe(401);
    h.setAuthorized(true);
    expect((await icon("../tool@team")).status).toBe(400);
    expect((await marketIcon("../team")).status).toBe(400);
    // 플러그인 폴더 밖 — 어휘 탈출과, 폴더 안 이름이지만 밖을 가리키는 링크 모두 그림이 없는 것으로 친다.
    fs.writeFileSync(path.join(market, "secret.png"), png);
    declare("../../secret.png");
    expect((await icon()).status).toBe(404);
    fs.symlinkSync(path.join(market, "secret.png"), path.join(pluginDir, "link.png"));
    declare("./link.png");
    expect((await icon()).status).toBe(404);
    // 그림 확장자를 단 그림 아닌 파일, 그림이 아닌 확장자도 내주지 않는다.
    fs.writeFileSync(path.join(pluginDir, "fake.png"), "<script>alert(1)</script>");
    declare("./fake.png");
    expect((await icon()).status).toBe(404);
    fs.writeFileSync(path.join(pluginDir, "notes.html"), "<svg></svg>");
    declare("./notes.html");
    expect((await icon()).status).toBe(404);

    // plugin.json 에 icon 선언이 없으면 동료 매니페스트·관례 파일로 폴백한다.
    fs.writeFileSync(path.join(pluginDir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "tool" }));
    fs.mkdirSync(path.join(pluginDir, ".antigravity-plugin"), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, "brand.jpg"), jpg);
    fs.writeFileSync(path.join(pluginDir, ".antigravity-plugin", "plugin.json"), JSON.stringify({ name: "tool", logo: "brand.jpg" }));
    expect(await icon()).toMatchObject({ status: 200, value: { bytes: jpg, headers: { "Content-Type": "image/jpeg" } } });
    fs.rmSync(path.join(pluginDir, ".antigravity-plugin"), { recursive: true, force: true });
    expect(await icon()).toMatchObject({ status: 200, value: { bytes: png, headers: { "Content-Type": "image/png" } } });

    // 상세는 마켓 안 폴더를 받기(CLI) 없이 읽는다. README 는 폴더 안 텍스트만이고, 밖을 가리키는 링크·선언 경로는 본문에 섞이지 않는다.
    fs.mkdirSync(path.join(pluginDir, "skills", "review"), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, "skills", "review", "SKILL.md"), "# Review\n");
    fs.mkdirSync(path.join(pluginDir, "commands"), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, "commands", "ship.md"), "# Ship\n");
    fs.mkdirSync(path.join(pluginDir, "agents"), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, "agents", "helper.md"), "# Helper\n");
    fs.writeFileSync(path.join(pluginDir, ".mcp.json"), JSON.stringify({ mcpServers: { docs: { command: "echo" } } }));
    fs.mkdirSync(path.join(pluginDir, "hooks"), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, "hooks", "hooks.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo hi" }] }] } }));
    fs.writeFileSync(path.join(pluginDir, "README.md"), "Safe readme body\n");
    fs.writeFileSync(path.join(pluginDir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "tool", description: "Full description", license: "MIT", keywords: ["review"], repository: "https://example.com/tool" }));
    const detail = () => h.route("commodore/plugins/detail", { pluginId: "tool@team" }, hooks);
    const loaded = await detail();
    expect(loaded.status).toBe(200);
    expect(loaded.value).toMatchObject({ plugin: {
      readme: "Safe readme body", license: "MIT", keywords: ["review"], repository: "https://example.com/tool",
      contents: { skills: ["review"], commands: ["ship"], agents: ["helper"], hooks: ["SessionStart"], mcp: ["docs"] },
      runs: [{ kind: "hook", label: "SessionStart", command: "echo hi" }, { kind: "mcp", label: "docs", command: "echo" }],
    } });
    expect(JSON.stringify(loaded.value)).not.toContain(pluginDir);
    expect(cliCalls).toBe(0);
    fs.writeFileSync(path.join(pluginDir, "README.md"), `${"a".repeat(MAX_PLUGIN_README_BYTES)}TAILMARKER`);
    const truncated = await detail();
    expect(truncated.value).toMatchObject({ plugin: { readmeTruncated: true } });
    expect(JSON.stringify(truncated.value)).not.toContain("TAILMARKER");
    const outside = path.join(market, "secret.md");
    fs.writeFileSync(outside, "SECRET_OUTSIDE");
    fs.rmSync(path.join(pluginDir, "README.md"));
    fs.symlinkSync(outside, path.join(pluginDir, "README.md"));
    const linked = await detail();
    expect(JSON.stringify(linked.value)).not.toContain("SECRET_OUTSIDE");
    expect((linked.value.plugin as { readme?: string }).readme).toBeUndefined();
    fs.unlinkSync(path.join(pluginDir, "README.md"));
    fs.writeFileSync(path.join(pluginDir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "tool", readme: "../../secret.md" }));
    const escaped = await detail();
    expect(JSON.stringify(escaped.value)).not.toContain("SECRET_OUTSIDE");
    expect((escaped.value.plugin as { readme?: string }).readme).toBeUndefined();
    expect(cliCalls).toBe(0);

    // 외부 GitHub 플러그인은 owner 아바타로 폴백하고 디스크 캐시를 재사용한다. 마켓 안 상대 출처는 마켓 owner 를 상속하지 않는다.
    const listed = hooks.plugins.catalog();
    expect(listed.plugins.find((entry) => entry.id === "cloudflare@team")?.icon).toBe(true);
    expect(listed.plugins.find((entry) => entry.id === "linear@team")?.icon).toBeUndefined();
    expect(listed.marketplaces.find((row) => row.name === "team")?.icon).toBe(true);
    expect(avatarCalls).toEqual([]);
    expect(await icon("cloudflare@team")).toMatchObject({ status: 200, value: { bytes: jpg, headers: { "Content-Type": "image/jpeg", "Content-Security-Policy": expect.stringContaining("sandbox") } } });
    expect(await icon("cloudflare@team")).toMatchObject({ status: 200, value: { bytes: jpg } });
    expect(avatarCalls.filter((owner) => owner === "cloudflare")).toHaveLength(1);
    expect((await icon("linear@team")).status).toBe(404);
    // 원격 아바타는 래스터만 허용한다(SVG 등 능동 문서는 거절).
    expect((await icon("bad-remote@team")).status).toBe(404);
    // 마켓플레이스 카드 아이콘도 GitHub owner 아바타를 캐시해 내준다.
    expect(await marketIcon("team")).toMatchObject({ status: 200, value: { bytes: png, headers: { "Content-Type": "image/png", "Content-Security-Policy": expect.stringContaining("sandbox") } } });
    expect(await marketIcon("team")).toMatchObject({ status: 200, value: { bytes: png } });
    expect(avatarCalls.filter((owner) => owner === "org")).toHaveLength(1);
  });
  it("settles marketplace fetches as failed instead of fetching forever when the Claude Code CLI is missing", async () => {
    const h = harness();
    const root = path.join(h.objectivesDir, "plugins");
    const market = path.join(root, "markets", "team");
    fs.mkdirSync(path.join(market, ".claude-plugin"), { recursive: true });
    fs.mkdirSync(path.join(root, "claude", "plugins"), { recursive: true });
    fs.writeFileSync(path.join(market, ".claude-plugin", "marketplace.json"), JSON.stringify({ name: "team", owner: { name: "Team" }, plugins: [{ name: "tool", source: "./plugins/tool" }] }));
    fs.writeFileSync(path.join(root, "claude", "plugins", "known_marketplaces.json"), JSON.stringify({ team: { installLocation: market } }));
    fs.writeFileSync(path.join(root, "registry.json"), JSON.stringify({ version: 1, marketplaces: [{ name: "team", kind: "github", locator: "org/team", preset: false, enabled: true, status: "ready" }], trusted: {} }));
    const plugins = createCommodorePlugins({ root, executable: async () => { throw new Error("agent_cli_unavailable"); } });
    const rows = () => new Map(plugins.catalog().marketplaces.map((row) => [row.name, row]));

    // 목록을 처음 읽으면 기본 제공을 받는 중으로 세우고 배경에서 받는다 — CLI 가 없으면 받는 중에 남지 않고 실패로 끝나야 한다.
    expect(rows().get("claude-plugins-official")?.status).toBe("syncing");
    const refreshed = await plugins.refresh("team");
    expect(refreshed.marketplaces.find((row) => row.name === "team")).toMatchObject({ status: "failed", error: "cli_unavailable" });
    expect([...rows().values()].filter((row) => row.status === "syncing")).toEqual([]);
    expect(rows().get("claude-plugins-official")).toMatchObject({ status: "failed", error: "cli_unavailable" });
    // 지우기·설치 확인도 CLI 없이는 등록부를 바꾸지 않고 같은 이유로 거절한다.
    await expect(plugins.remove("team")).rejects.toMatchObject({ code: "cli_unavailable" });
    expect(rows().has("team")).toBe(true);
    await expect(plugins.inspect("tool@team")).rejects.toMatchObject({ code: "cli_unavailable" });
  });
  it("loads a globally installed plugin once when a Commodore also selects it by the same id or name", async () => {
    // 전역∪사령관 중복 제거의 대표 계약 — 전역 쪽만 실제 적재 경로(resolve)에 한 번 실린다.
    const h = harness();
    const root = path.join(h.objectivesDir, "plugins");
    const market = path.join(root, "markets", "team");
    const pluginDir = path.join(market, "plugins", "tool");
    fs.mkdirSync(path.join(pluginDir, ".claude-plugin"), { recursive: true });
    fs.mkdirSync(path.join(market, ".claude-plugin"), { recursive: true });
    fs.mkdirSync(path.join(root, "claude", "plugins"), { recursive: true });
    fs.writeFileSync(path.join(market, ".claude-plugin", "marketplace.json"), JSON.stringify({ name: "team", plugins: [{ name: "tool", source: "./plugins/tool" }] }));
    fs.writeFileSync(path.join(root, "claude", "plugins", "known_marketplaces.json"), JSON.stringify({ team: { installLocation: market } }));
    fs.writeFileSync(path.join(root, "registry.json"), JSON.stringify({ version: 1, marketplaces: [{ name: "team", kind: "github", locator: "org/team", preset: false, enabled: true, status: "ready" }], trusted: {} }));
    fs.writeFileSync(path.join(pluginDir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "tool", version: "1.0.0" }));
    fs.writeFileSync(path.join(root, "claude", "plugins", "installed_plugins.json"), JSON.stringify({ plugins: { "tool@team": [{ installPath: pluginDir, version: "1.0.0" }] } }));
    const plugins = createCommodorePlugins({ root, executable: async () => { throw new Error("unexpected_cli_call"); } });

    // 전역 목록은 쓰고 다시 읽어도 같다. 그대로 두면 쓰지도 않는다.
    expect(plugins.listGlobal()).toEqual([]);
    expect(plugins.setGlobal("tool@team", true)).toEqual({ plugins: ["tool@team"], changed: true });
    expect(createCommodorePlugins({ root, executable: async () => { throw new Error("unexpected_cli_call"); } }).listGlobal()).toEqual(["tool@team"]);
    expect(plugins.setGlobal("tool@team", true)).toEqual({ plugins: ["tool@team"], changed: false });
    expect(plugins.setGlobal("tool@gone", false)).toEqual({ plugins: ["tool@team"], changed: false });

    // 실제 적재 경로도 전역 목록을 한 번만 싣는다 — CLI 를 부르지 않는다.
    expect(plugins.resolve(plugins.listGlobal()).map((plugin) => plugin.id)).toEqual(["tool@team"]);

    // 목표 세션만 토글로 거른다. 뺀 목록이 없으면 전역 목록과 같고, plugins 배열은 토글을 저장해도 그대로다.
    expect(objectiveSessionPlugins(["tool@team"], undefined)).toEqual(["tool@team"]);
    expect(objectiveSessionPlugins(["tool@team", "tool@team"], [])).toEqual(["tool@team"]);
    expect(objectiveSessionPlugins(["tool@team"], ["tool@team"])).toEqual([]);
    expect(objectiveSessionPlugins(["a@m", "b@n"], ["a@m"])).toEqual(["b@n"]);
    const globalFile = path.join(root, "global.json");
    const before = JSON.parse(fs.readFileSync(globalFile, "utf8")) as { plugins: string[] };
    expect(plugins.setGlobalReach("tool@team", { forObjectives: false })).toEqual({ changed: true, admiralChanged: false });
    const after = JSON.parse(fs.readFileSync(globalFile, "utf8")) as { plugins: string[]; objectiveExcluded: string[] };
    expect(after.plugins).toEqual(before.plugins);
    expect(after.objectiveExcluded).toEqual(["tool@team"]);
    expect(plugins.setGlobalReach("tool@team", { forObjectives: false }).changed).toBe(false);
    expect(plugins.setGlobalReach("tool@team", { forObjectives: true }).changed).toBe(true);
    expect(JSON.parse(fs.readFileSync(globalFile, "utf8"))).toEqual({ version: 1, plugins: ["tool@team"] });
    expect(plugins.listGlobalExcluded()).toEqual([]);
    // 전역 목록 조회 라우트는 설치 목록과 뺀 목록만 반환한다. 저장값이 없으면 제독도 모두 싣는다.
    expect((await h.route("commodore/plugins/global/list", {}, { plugins })).value).toEqual({ plugins: ["tool@team"], objectiveExcluded: [], admiralExcluded: [] });

    // 제독만 끄면 목표 쪽 설정은 그대로고, 제독이 바뀌었다고 따로 알린다. 제거하면 두 목록에서 함께 빠진다.
    plugins.setGlobalReach("tool@team", { forObjectives: false });
    const reached: boolean[] = [];
    const admiralHooks = { plugins, globalPluginReachChanged: (admiral: boolean) => { reached.push(admiral); } };
    const admiralOff = await h.route("commodore/plugins/global/set", { pluginId: "tool@team", installed: true, forAdmiral: false }, admiralHooks);
    expect(admiralOff.value).toEqual({ plugins: ["tool@team"], objectiveExcluded: ["tool@team"], admiralExcluded: ["tool@team"] });
    await h.route("commodore/plugins/global/set", { pluginId: "tool@team", installed: true, forObjectives: true }, admiralHooks);
    expect(reached).toEqual([true, false]);
    expect(admiralSessionPlugins(plugins.listGlobal(), plugins.listAdmiralExcluded())).toEqual([]);
    expect(plugins.listGlobalExcluded()).toEqual([]);
    plugins.setGlobal("tool@team", false);
    plugins.setGlobal("tool@team", true);
    expect(plugins.listAdmiralExcluded()).toEqual([]);
  });
  it("loads an MCP server the person added as a plugin, behind the trust gate and without returning its secrets", async () => {
    const h = harness();
    const root = path.join(h.objectivesDir, "plugins");
    const plugins = createCommodorePlugins({ root, executable: async () => { throw new Error("unexpected_cli_call"); }, env: () => ({}) });
    const lists: (readonly string[])[] = [];
    const forgotten: string[] = [];
    const hooks = { plugins, globalPluginsChanged: (next: readonly string[]) => { lists.push(next); }, pluginAuth: { forget: async (url: string) => { forgotten.push(url); } } } as unknown as CommodoreRouteHooks;
    const save = (body: Record<string, unknown>) => h.route("commodore/plugins/custom/save", body, hooks);
    const http = (url: string, token?: { value?: string }) => ({ name: "사내 문서", connection: { type: "http", url, ...(token ? { token } : {}), headers: [] } });
    const stdio = (command: string, env: unknown[]) => ({ name: "Local Notes", connection: { type: "stdio", command, env } });

    // 명령으로 여는 서버는 신뢰하기 전에는 아무것도 남기지 않는다.
    const refused = await save({ server: stdio(`node "/tmp/my server.js" --flag`, [{ name: "API_KEY", value: "s3cret-env" }]) });
    expect(refused).toMatchObject({ status: 409, value: { error: "trust_required", details: { runs: [{ command: "node /tmp/my server.js --flag" }] } } });
    expect(fs.existsSync(path.join(root, "custom-mcp.json"))).toBe(false);
    expect(fs.existsSync(path.join(root, "keys.json"))).toBe(false);
    const added = await save({ server: stdio(`node "/tmp/my server.js" --flag`, [{ name: "API_KEY", value: "s3cret-env" }]), trusted: true });
    const local = "local-notes@fleet-custom";
    expect(added).toMatchObject({ status: 200, value: { pluginId: local } });
    const remote = String((await save({ server: http("https://docs.example/mcp", { value: "s3cret-token" }) })).value.pluginId);
    expect(remote).toBe("custom-mcp@fleet-custom");

    // 세션은 설치한 플러그인과 같은 길로 받는다. 값은 선언이 아니라 자식 환경에만 있다.
    const [first, second] = plugins.resolve(plugins.listGlobal());
    expect(first).toMatchObject({ id: local, name: "local-notes", mcpServers: { "plugin:local-notes:local-notes": { type: "stdio", command: "node", args: ["/tmp/my server.js", "--flag"], env: { API_KEY: "${MCP_LOCAL_NOTES__API_KEY}" } } }, env: { MCP_LOCAL_NOTES__API_KEY: "s3cret-env" } });
    expect(second).toMatchObject({ id: remote, mcpServers: { "plugin:custom-mcp:custom-mcp": { type: "http", headers: { Authorization: "Bearer ${MCP_CUSTOM_MCP__BEARER_TOKEN}" } } }, env: { MCP_CUSTOM_MCP__BEARER_TOKEN: "s3cret-token" } });
    const listed = await h.route("commodore/marketplaces/list", {}, hooks);
    const detail = await h.route("commodore/plugins/detail", { pluginId: local }, hooks);
    expect(detail.value).toMatchObject({ plugin: { displayName: "Local Notes", contents: { mcp: ["local-notes"] } } });
    expect((listed.value.plugins as { id: string }[]).find((entry) => entry.id === local)).toMatchObject({ custom: { type: "stdio", enabled: true, command: "node '/tmp/my server.js' --flag", env: ["API_KEY"] } });
    expect(JSON.stringify([added.value, listed.value, detail.value])).not.toContain("s3cret");
    for (const file of ["custom-mcp.json", "global.json", "registry.json"]) expect(fs.readFileSync(path.join(root, file), "utf8")).not.toContain("s3cret");
    if (process.platform !== "win32") expect(fs.statSync(path.join(root, "keys.json")).mode & 0o777).toBe(0o600);

    // 편집은 비운 값을 지키고, 같은 명령이면 다시 묻지 않는다. 명령이 바뀌면 다시 묻고, 다른 서버로 옮기면 토큰을 넘기지 않는다.
    expect((await save({ pluginId: local, server: { ...stdio(`node "/tmp/my server.js" --flag`, [{ name: "API_KEY" }]), name: "Renamed" } })).status).toBe(200);
    expect(plugins.resolve([local])[0]).toMatchObject({ name: "local-notes", env: { MCP_LOCAL_NOTES__API_KEY: "s3cret-env" } });
    expect((await save({ pluginId: local, server: { ...stdio("node other.js", [{ name: "API_KEY" }]), name: "Renamed" } })).value.error).toBe("trust_required");
    expect((await save({ pluginId: remote, server: http("https://elsewhere.example/mcp", {}) })).value.error).toBe("custom_value_required");
    expect(plugins.resolve([remote])[0]).toMatchObject({ mcpServers: { "plugin:custom-mcp:custom-mcp": { url: "https://docs.example/mcp" } } });
    expect((await save({ pluginId: remote, server: http("https://elsewhere.example/mcp") })).status).toBe(200);
    expect(forgotten).toEqual(["https://docs.example/mcp"]);
    expect(plugins.resolve([remote])[0]!.env).toEqual({});

    // 끄면 모든 세션에서 빠지고, 다시 켜면 설정과 지휘관·구성원 제외가 그대로다.
    plugins.setGlobalReach(local, { forObjectives: false });
    expect((await h.route("commodore/plugins/custom/enable", { pluginId: local, enabled: false }, hooks)).status).toBe(200);
    expect(plugins.listGlobal()).toEqual([remote]);
    expect(plugins.resolve([local])).toEqual([]);
    await h.route("commodore/plugins/custom/enable", { pluginId: local, enabled: true }, hooks);
    expect(objectiveSessionPlugins(plugins.listGlobal(), plugins.listGlobalExcluded())).toEqual([remote]);
    expect(plugins.resolve([local])[0]!.env).toEqual({ MCP_LOCAL_NOTES__API_KEY: "s3cret-env" });

    // 제거하면 저장한 값과 신뢰도 남지 않는다 — 같은 명령을 다시 추가하면 다시 묻는다.
    await h.route("commodore/plugins/global/set", { pluginId: local, installed: false }, hooks);
    expect(lists.at(-1)).toEqual([remote]);
    expect(fs.readFileSync(path.join(root, "keys.json"), "utf8")).not.toContain("s3cret");
    expect(fs.existsSync(path.join(root, "loaded", "fleet-custom", "local-notes"))).toBe(false);
    expect((await save({ server: stdio(`node "/tmp/my server.js" --flag`, []) })).value.error).toBe("trust_required");
  });
  it("computes the next plugin version from files only and updates one plugin through its trust boundary", async () => {
    // 업데이트 호스트 픽스처 — 상대 출처(tool·nover)와 외부 출처(ext·ext2), 설치본 캐시, CLI 대역 스크립트.
    const SHA_A = "a".repeat(40);
    const SHA_B = "b".repeat(40);
    const SHA_C = "c".repeat(40);
    const h = harness();
    const root = path.join(h.objectivesDir, "plugins");
    const market = path.join(root, "markets", "team");
    const cache = path.join(root, "claude", "plugins", "cache", "team");
    const writePlugin = (dir: string, manifest: unknown, hooks?: unknown) => {
      fs.mkdirSync(path.join(dir, ".claude-plugin"), { recursive: true });
      fs.writeFileSync(path.join(dir, ".claude-plugin", "plugin.json"), JSON.stringify(manifest));
      if (hooks !== undefined) {
        fs.mkdirSync(path.join(dir, "hooks"), { recursive: true });
        fs.writeFileSync(path.join(dir, "hooks", "hooks.json"), JSON.stringify(hooks));
      }
    };
    const hooksOf = (command: string) => ({ hooks: { SessionStart: [{ hooks: [{ type: "command", command }] }] } });
    writePlugin(path.join(market, "plugins", "tool"), { name: "tool", version: "1.0.0" }, hooksOf("echo hi"));
    writePlugin(path.join(market, "plugins", "nover"), { name: "nover" });
    writePlugin(path.join(cache, "tool", "1.0.0"), { name: "tool", version: "1.0.0" }, hooksOf("echo hi"));
    writePlugin(path.join(cache, "tool", "1.1.0"), { name: "tool", version: "1.1.0" }, hooksOf("echo hi"));
    writePlugin(path.join(cache, "tool", "1.1.0-x"), { name: "tool", version: "1.1.0" }, hooksOf("echo swapped"));
    writePlugin(path.join(cache, "nover", "b2271ea45eea"), { name: "nover" });
    writePlugin(path.join(cache, "nover", "b8394fda9111"), { name: "nover" }, hooksOf("echo new"));
    writePlugin(path.join(cache, "ext", "1.9.0"), { name: "ext", version: "1.9.0" });
    writePlugin(path.join(cache, "ext2", "1.0.0"), { name: "ext2", version: "1.0.0" });
    writePlugin(path.join(cache, "ext2", "1.0.0-b"), { name: "ext2", version: "1.0.0", mcpServers: { remote: { type: "ws", url: "wss://mcp.example.test/mcp", headersHelper: "echo added" } } });
    writePlugin(path.join(cache, "ext2", "1.0.0-c"), { name: "ext2", version: "1.0.0", mcpServers: { remote: { type: "ws", url: "wss://mcp.example.test/mcp", headersHelper: "echo changed" } } });
    fs.mkdirSync(path.join(market, ".claude-plugin"), { recursive: true });
    fs.writeFileSync(path.join(market, ".claude-plugin", "marketplace.json"), JSON.stringify({ name: "team", plugins: [
      { name: "tool", source: "./plugins/tool", version: "1.0.0" },
      { name: "nover", source: "./plugins/nover" },
      { name: "ext", source: { source: "github", repo: "org/ext", ref: "v2.0.0", sha: SHA_C }, version: "2.0.0" },
      { name: "ext2", source: { source: "github", repo: "org/ext2", ref: "main", sha: SHA_C } },
    ] }));
    fs.mkdirSync(path.join(root, "claude", "plugins"), { recursive: true });
    fs.writeFileSync(path.join(root, "claude", "plugins", "known_marketplaces.json"), JSON.stringify({ team: { installLocation: market } }));
    const install = (id: string, version: string, sha: string) => ({ scope: "user", installPath: path.join(cache, id.slice(0, id.lastIndexOf("@")), version), version, installedAt: "2026-10-29T00:00:00Z", lastUpdated: "2026-10-29T00:00:00Z", gitCommitSha: sha });
    const installedFile = () => JSON.parse(fs.readFileSync(path.join(root, "claude", "plugins", "installed_plugins.json"), "utf8")) as { plugins: Record<string, { installPath: string; version: string; gitCommitSha: string }[]> };
    fs.writeFileSync(path.join(root, "claude", "plugins", "installed_plugins.json"), JSON.stringify({ plugins: {
      "tool@team": [install("tool@team", "1.0.0", SHA_A)],
      "nover@team": [install("nover@team", "b2271ea45eea", SHA_A)],
      "ext@team": [install("ext@team", "1.9.0", SHA_A)],
      "ext2@team": [install("ext2@team", "1.0.0", SHA_A)],
    } }));
    fs.writeFileSync(path.join(root, "registry.json"), JSON.stringify({ version: 1, marketplaces: [{ name: "team", kind: "github", locator: "org/team", preset: false, enabled: true, status: "ready" }], trusted: {} }));
    // CLI 대역 — 설치 기록 변화를 흉내 내고 마켓 갱신은 이미 준비한 로컬 Git 픽스처를 그대로 둔다.
    const stub = path.join(root, "update-stub.mjs");
    fs.writeFileSync(stub, `#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
const home = process.env.CLAUDE_CONFIG_DIR ?? "";
const log = process.env.FLEET_UPDATE_STUB_LOG ?? "";
const mode = process.env.FLEET_UPDATE_STUB_MODE ?? "";
const [command, op, id] = process.argv.slice(2, 5);
if (command === "plugin" && op === "marketplace" && id === "update") {
  console.log(JSON.stringify({ outcome: "ok" })); process.exit(0);
}
if (command !== "plugin" || op !== "update" || !id) {
  console.log(JSON.stringify({ outcome: "failed", failureCode: "unexpected", message: "unexpected args" }));
  process.exit(1);
}
if (log) fs.appendFileSync(log, "update " + id + " " + mode + "\\n");
const file = path.join(home, "plugins", "installed_plugins.json");
const at = id.lastIndexOf("@");
const bump = (version, sha, oldVersion) => {
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  const rows = raw.plugins[id];
  rows[0] = { ...rows[0], version, gitCommitSha: sha, installPath: path.join(home, "plugins", "cache", id.slice(at + 1), id.slice(0, at), version), lastUpdated: "2026-10-29T00:00:01Z" };
  fs.writeFileSync(file, JSON.stringify(raw, null, 2));
  console.log(JSON.stringify({ command: "update", outcome: "ok", updateOutcome: "updated", pluginId: id, oldVersion, newVersion: version }));
};
if (mode === "updated-tool") bump("1.1.0", "${SHA_B}", "1.0.0");
else if (mode === "swapped-tool") {
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  raw.plugins[id][0] = { ...raw.plugins[id][0], version: "1.1.0", gitCommitSha: "${SHA_C}", installPath: path.join(home, "plugins", "cache", "team", "tool", "1.1.0-x") };
  fs.writeFileSync(file, JSON.stringify(raw, null, 2));
  console.log(JSON.stringify({ command: "update", outcome: "ok", updateOutcome: "updated", pluginId: id, oldVersion: "1.0.0", newVersion: "1.1.0" }));
}
else if (mode === "updated-nover") {
  const sha = process.env.FLEET_UPDATE_STUB_SHA;
  bump(sha.slice(0, 12), sha, JSON.parse(fs.readFileSync(file, "utf8")).plugins[id][0].version);
}
else if (mode === "relabel-ext2" || mode === "relabel-ext2-c") {
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  const [dir, sha] = mode === "relabel-ext2" ? ["1.0.0-b", "${SHA_B}"] : ["1.0.0-c", "${SHA_C}"];
  raw.plugins[id][0] = { ...raw.plugins[id][0], gitCommitSha: sha, installPath: path.join(home, "plugins", "cache", "team", "ext2", dir) };
  fs.writeFileSync(file, JSON.stringify(raw, null, 2));
  console.log(JSON.stringify({ command: "update", outcome: "ok", updateOutcome: "updated", pluginId: id, oldVersion: "1.0.0", newVersion: "1.0.0" }));
}
else if (mode === "up_to_date") console.log(JSON.stringify({ command: "update", outcome: "ok", updateOutcome: "up_to_date", pluginId: id, oldVersion: "1.1.0", newVersion: "1.1.0" }));
else if (mode === "source_missing") { console.log(JSON.stringify({ command: "update", outcome: "failed", pluginId: id, message: "Plugin source not found at /gone/" + id, failureCode: "source_missing" })); process.exitCode = 1; }
else if (mode === "confirm") { console.log(JSON.stringify({ command: "update", outcome: "failed", pluginId: id, message: "This update runs new commands. Re-run with --accept-command <sha256> to approve them.", failureCode: "confirmation_required" })); process.exitCode = 1; }
else { console.log(JSON.stringify({ outcome: "failed", failureCode: "unexpected", message: "unknown mode " + mode })); process.exitCode = 1; }
`);
    fs.chmodSync(stub, 0o755);
    const stubLog = path.join(root, "stub.log");
    let mode = "updated-tool";
    let sourceSha = "";
    const plugins = createCommodorePlugins({ root, executable: async () => stub, env: () => ({ ...process.env, FLEET_UPDATE_STUB_MODE: mode, FLEET_UPDATE_STUB_LOG: stubLog, FLEET_UPDATE_STUB_SHA: sourceSha }) });
    const updateLog = () => (fs.existsSync(stubLog) ? fs.readFileSync(stubLog, "utf8") : "");
    const trusted = () => (JSON.parse(fs.readFileSync(path.join(root, "registry.json"), "utf8")) as { trusted: Record<string, string> }).trusted;
    const changed = vi.fn();
    const invalidate = vi.fn();
    const updateRoute = (body: Record<string, unknown>) => h.route("commodore/plugins/update", body, { plugins, pluginAuth: { invalidate } as never, pluginsChanged: changed });
    const byId = () => new Map(plugins.catalog().plugins.map((plugin) => [plugin.id, plugin]));

    // 최신 표시 — 아직 올리지 않은 설치본에는 없고, 외부 출처는 sha 로 판단한다. CLI·네트워크를 부르지 않는다.
    expect(byId().get("tool@team")).toMatchObject({ version: "1.0.0" });
    expect(byId().get("tool@team")).not.toHaveProperty("latestVersion");
    expect(byId().get("ext@team")).toMatchObject({ version: "1.9.0", latestVersion: "2.0.0" });
    expect(byId().get("ext@team")).not.toHaveProperty("latestRuns");
    expect(byId().get("ext2@team")).toMatchObject({ version: "1.0.0", latestVersion: "cccccccccccc" });
    expect(byId().get("nover@team")?.version).toBe("b2271ea45eea");
    expect(byId().get("nover@team")).not.toHaveProperty("latestVersion");
    // 번들 폴더를 1.1.0 으로 올리면 파일만 읽고 새 버전·실행 명령을 보여 준다.
    fs.writeFileSync(path.join(market, "plugins", "tool", ".claude-plugin", "plugin.json"), JSON.stringify({ name: "tool", version: "1.1.0" }));
    expect(updateLog()).toBe("");
    const candidate = byId().get("tool@team")!;
    expect(candidate.latestVersion).toBe("1.1.0");
    expect(candidate.latestRuns).toEqual([{ kind: "hook", label: "SessionStart", command: "echo hi" }]);
    expect(updateLog()).toBe("");

    // 신뢰 없는 업데이트는 CLI 를 부르기 전에 거절하고 설치본을 그대로 둔다.
    expect(await updateRoute({ pluginId: "tool@team" })).toMatchObject({ status: 409, value: { error: "trust_required", details: { version: "1.1.0", runs: [{ kind: "hook", label: "SessionStart", command: "echo hi" }] } } });
    expect(updateLog()).toBe("");
    expect(installedFile().plugins["tool@team"]![0]).toMatchObject({ version: "1.0.0", gitCommitSha: SHA_A });
    // 확인은 사람이 본 버전과 함께 와야 한다 — 다른 버전이면 다시 거절한다.
    expect(await updateRoute({ pluginId: "tool@team", trusted: true, version: "1.0.9" })).toMatchObject({ status: 409, value: { error: "trust_required", details: { version: "1.1.0" } } });
    expect(updateLog()).toBe("");
    // 본 명령과 다른 명령이 설치되면 그 명령으로 다시 묻고 설치본을 되돌린다.
    mode = "swapped-tool";
    expect(await updateRoute({ pluginId: "tool@team", trusted: true, version: "1.1.0", runs: [{ kind: "hook", label: "SessionStart", command: "echo hi" }] })).toMatchObject({ status: 409, value: { error: "trust_required", details: { version: "1.1.0", runs: [{ kind: "hook", label: "SessionStart", command: "echo swapped" }] } } });
    expect(installedFile().plugins["tool@team"]![0]).toMatchObject({ version: "1.0.0", gitCommitSha: SHA_A });
    // 본 버전·명령 그대로 받으면 신뢰를 기록하고 진행한다.
    mode = "updated-tool";
    fs.writeFileSync(stubLog, "");
    const done = await updateRoute({ pluginId: "tool@team", trusted: true, version: "1.1.0", runs: [{ kind: "hook", label: "SessionStart", command: "echo hi" }] });
    expect(done).toMatchObject({ status: 200, value: { outcome: "updated", oldVersion: "1.0.0", newVersion: "1.1.0" } });
    expect(updateLog()).toBe("update tool@team updated-tool\n");
    expect(installedFile().plugins["tool@team"]![0]).toMatchObject({ version: "1.1.0", gitCommitSha: SHA_B });
    const after = (done.value as { view: { plugins: { id: string; version?: string; latestVersion?: string }[] } }).view.plugins;
    expect(after.find((plugin) => plugin.id === "tool@team")).toMatchObject({ version: "1.1.0" });
    expect(after.find((plugin) => plugin.id === "tool@team")).not.toHaveProperty("latestVersion");
    expect(trusted()).toEqual({ "tool@team": "1.1.0" });
    expect(changed).toHaveBeenCalledWith(["tool@team"]);
    expect(invalidate).toHaveBeenCalledTimes(1);
    // 표시 버전이 같아도 설치본이 바뀌어 새 명령이 생기면 신뢰를 묻고 되돌린다.
    mode = "relabel-ext2";
    expect(await updateRoute({ pluginId: "ext2@team" })).toMatchObject({ status: 409, value: { error: "trust_required", details: { version: "1.0.0", runs: [{ kind: "mcp", label: "remote headersHelper", command: "echo added" }] } } });
    expect(installedFile().plugins["ext2@team"]![0]).toMatchObject({ installPath: path.join(cache, "ext2", "1.0.0"), gitCommitSha: SHA_A });
    // 그 명령을 신뢰한 뒤에도 같은 표시 버전 아래 명령이 다시 바뀌면 또 묻는다.
    expect(await updateRoute({ pluginId: "ext2@team", trusted: true, version: "1.0.0", runs: [{ kind: "mcp", label: "remote headersHelper", command: "echo added" }] })).toMatchObject({ status: 200, value: { outcome: "updated" } });
    mode = "relabel-ext2-c";
    expect(await updateRoute({ pluginId: "ext2@team" })).toMatchObject({ status: 409, value: { error: "trust_required", details: { version: "1.0.0", runs: [{ kind: "mcp", label: "remote headersHelper", command: "echo changed" }] } } });
    expect(installedFile().plugins["ext2@team"]![0]).toMatchObject({ installPath: path.join(cache, "ext2", "1.0.0-b") });
    // 이미 최신이면 그대로 돌려준다.
    mode = "up_to_date";
    expect(await updateRoute({ pluginId: "tool@team", trusted: true })).toMatchObject({ status: 200, value: { outcome: "up_to_date", oldVersion: "1.1.0", newVersion: "1.1.0" } });
    // 출처가 사라지면 설치본을 그대로 두고 같은 코드를 돌려준다.
    mode = "source_missing";
    expect(await updateRoute({ pluginId: "tool@team" })).toMatchObject({ status: 409, value: { error: "source_missing" } });
    expect(installedFile().plugins["tool@team"]![0]).toMatchObject({ version: "1.1.0" });
    // CLI 가 명령 확인을 요구하면 신뢰 확인으로 돌려준다.
    mode = "confirm";
    expect(await updateRoute({ pluginId: "tool@team" })).toMatchObject({ status: 409, value: { error: "trust_required", details: { version: "1.1.0" } } });
    // 모르는 플러그인은 CLI 를 부르기 전에 거절한다.
    expect(await updateRoute({ pluginId: "ghost@team" })).toMatchObject({ status: 409, value: { error: "plugin_not_found" } });
    expect(updateLog()).not.toContain("ghost@team");
    // CLI 없이는 같은 이유로 거절한다.
    const offline = createCommodorePlugins({ root, executable: async () => { throw new Error("agent_cli_unavailable"); } });
    expect(await h.route("commodore/plugins/update", { pluginId: "tool@team" }, { plugins: offline })).toMatchObject({ status: 409, value: { error: "cli_unavailable" } });

    // 무버전 설치의 갱신→후보→신뢰→업데이트 계약. 기존 버전 문자열 사례는 실제 Git HEAD 변화 경로를 지나지 않았다.
    // 마켓과 외부 저장소가 같은 로컬 픽스처를 가리켜도 출처 방식에 따라 각각 rev-parse/ls-remote 를 거친다.
    const git = (...args: string[]) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], {
      cwd: market, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@example.test", GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@example.test" },
    }).trim();
    writePlugin(path.join(market, "plugins", "nover"), { name: "nover" }, hooksOf("echo new"));
    const marketFile = path.join(market, ".claude-plugin", "marketplace.json");
    const marketDoc = JSON.parse(fs.readFileSync(marketFile, "utf8"));
    marketDoc.plugins.push({ name: "floating", source: { source: "url", url: pathToFileURL(market).href } });
    fs.writeFileSync(marketFile, JSON.stringify(marketDoc));
    git("init", "-b", "main"); git("add", "."); git("commit", "-m", "fixture");
    const firstSha = git("rev-parse", "HEAD");
    for (const name of ["nover", "floating"]) writePlugin(path.join(cache, name, firstSha.slice(0, 12)), { name });
    const initial = installedFile();
    for (const name of ["nover", "floating"]) initial.plugins[`${name}@team`] = [install(`${name}@team`, firstSha.slice(0, 12), firstSha)];
    fs.writeFileSync(path.join(root, "claude", "plugins", "installed_plugins.json"), JSON.stringify(initial));
    await plugins.refresh("team");
    for (const name of ["nover", "floating"]) expect(byId().get(`${name}@team`)).not.toHaveProperty("latestVersion");
    // 플러그인 폴더 밖의 변경도 CLI 와 같은 마켓 HEAD 판정으로 잡는다.
    fs.writeFileSync(path.join(market, "README.md"), "next revision"); git("add", "."); git("commit", "-m", "advance market head");
    sourceSha = git("rev-parse", "HEAD");
    const nextVersion = sourceSha.slice(0, 12);
    for (const name of ["nover", "floating"]) writePlugin(path.join(cache, name, nextVersion), { name }, hooksOf("echo new"));
    const refreshed = await plugins.refresh("team");
    for (const name of ["nover", "floating"]) expect(refreshed.plugins.find((plugin) => plugin.id === `${name}@team`)).toMatchObject({ version: firstSha.slice(0, 12), latestVersion: nextVersion });
    expect(byId().get("nover@team")?.latestRuns).toEqual([{ kind: "hook", label: "SessionStart", command: "echo new" }]);
    expect(byId().get("floating@team")).not.toHaveProperty("latestRuns");
    // 다시 연 저장소도 네트워크 없이 캐시한 후보를 보여 준다.
    expect(offline.catalog().plugins.find((plugin) => plugin.id === "floating@team")?.latestVersion).toBe(nextVersion);
    mode = "updated-nover";
    fs.writeFileSync(stubLog, "");
    expect(await updateRoute({ pluginId: "nover@team" })).toMatchObject({ status: 409, value: { error: "trust_required", details: { version: nextVersion } } });
    expect(updateLog()).toBe("");
    expect(await updateRoute({ pluginId: "floating@team" })).toMatchObject({ status: 409, value: { error: "trust_required", details: { version: nextVersion } } });
    expect(installedFile().plugins["floating@team"]![0]!.gitCommitSha).toBe(firstSha);
    for (const name of ["nover", "floating"]) {
      expect(await updateRoute({ pluginId: `${name}@team`, trusted: true, version: nextVersion, runs: [{ kind: "hook", label: "SessionStart", command: "echo new" }] })).toMatchObject({ status: 200, value: { outcome: "updated", newVersion: nextVersion } });
      expect(installedFile().plugins[`${name}@team`]![0]!.gitCommitSha).toBe(sourceSha);
      expect(byId().get(`${name}@team`)).not.toHaveProperty("latestVersion");
      expect(trusted()[`${name}@team`]).toBe(nextVersion);
    }
  });
  it("rolls an untrusted plugin update back to the previously installed version", async () => {
    // Git 커밋도 없는 상대 플러그인 — 미리 새 버전을 알 수 없어 업데이트 뒤 새 설치본으로 신뢰를 판단한다.
    const SHA_A = "a".repeat(40);
    const SHA_B = "b".repeat(40);
    const h = harness();
    const root = path.join(h.objectivesDir, "plugins");
    const market = path.join(root, "markets", "team");
    const cache = path.join(root, "claude", "plugins", "cache", "team");
    const writePlugin = (dir: string, manifest: unknown, hooks?: unknown) => {
      fs.mkdirSync(path.join(dir, ".claude-plugin"), { recursive: true });
      fs.writeFileSync(path.join(dir, ".claude-plugin", "plugin.json"), JSON.stringify(manifest));
      if (hooks !== undefined) {
        fs.mkdirSync(path.join(dir, "hooks"), { recursive: true });
        fs.writeFileSync(path.join(dir, "hooks", "hooks.json"), JSON.stringify(hooks));
      }
    };
    const hooksOf = (command: string) => ({ hooks: { SessionStart: [{ hooks: [{ type: "command", command }] }] } });
    writePlugin(path.join(market, "plugins", "nover"), { name: "nover" });
    writePlugin(path.join(cache, "nover", "b2271ea45eea"), { name: "nover" });
    writePlugin(path.join(cache, "nover", "b8394fda9111"), { name: "nover" }, hooksOf("echo new"));
    fs.mkdirSync(path.join(market, ".claude-plugin"), { recursive: true });
    fs.writeFileSync(path.join(market, ".claude-plugin", "marketplace.json"), JSON.stringify({ name: "team", plugins: [{ name: "nover", source: "./plugins/nover" }] }));
    fs.mkdirSync(path.join(root, "claude", "plugins"), { recursive: true });
    fs.writeFileSync(path.join(root, "claude", "plugins", "known_marketplaces.json"), JSON.stringify({ team: { installLocation: market } }));
    const record = (version: string, sha: string) => ({ scope: "user", installPath: path.join(cache, "nover", version), version, installedAt: "2026-10-29T00:00:00Z", lastUpdated: "2026-10-29T00:00:00Z", gitCommitSha: sha });
    fs.writeFileSync(path.join(root, "claude", "plugins", "installed_plugins.json"), JSON.stringify({ plugins: { "nover@team": [record("b2271ea45eea", SHA_A)] } }));
    fs.writeFileSync(path.join(root, "registry.json"), JSON.stringify({ version: 1, marketplaces: [{ name: "team", kind: "github", locator: "org/team", preset: false, enabled: true, status: "ready" }], trusted: {} }));
    const stub = path.join(root, "update-stub.mjs");
    fs.writeFileSync(stub, `#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
const home = process.env.CLAUDE_CONFIG_DIR ?? "";
const [command, op, id] = process.argv.slice(2, 5);
if (command !== "plugin" || op !== "update" || id !== "nover@team") {
  console.log(JSON.stringify({ outcome: "failed", failureCode: "unexpected", message: "unexpected args" }));
  process.exit(1);
}
const file = path.join(home, "plugins", "installed_plugins.json");
const raw = JSON.parse(fs.readFileSync(file, "utf8"));
raw.plugins[id][0] = { ...raw.plugins[id][0], version: "b8394fda9111", gitCommitSha: "${SHA_B}", installPath: path.join(home, "plugins", "cache", "team", "nover", "b8394fda9111"), lastUpdated: "2026-10-29T00:00:01Z" };
fs.writeFileSync(file, JSON.stringify(raw, null, 2));
setTimeout(() => console.log(JSON.stringify({ command: "update", outcome: "ok", updateOutcome: "updated", pluginId: id, oldVersion: "b2271ea45eea", newVersion: "b8394fda9111" })), Number(process.env.FLEET_UPDATE_STUB_DELAY ?? 0));
`);
    fs.chmodSync(stub, 0o755);
    let delay = "400";
    const plugins = createCommodorePlugins({ root, executable: async () => stub, env: () => ({ ...process.env, FLEET_UPDATE_STUB_DELAY: delay }) });
    const changed = vi.fn();
    const updateRoute = (body: Record<string, unknown>) => h.route("commodore/plugins/update", body, { plugins, pluginsChanged: changed });
    const installedFile = () => JSON.parse(fs.readFileSync(path.join(root, "claude", "plugins", "installed_plugins.json"), "utf8")) as { plugins: Record<string, { version: string; installPath: string; gitCommitSha: string }[]> };

    // 신뢰 없이는 새 설치본을 확인한 뒤 설치 기록을 이전 버전으로 되돌리고 거절한다. 새 캐시 폴더가 남아도 설치본은 옛 폴더를 가리킨다.
    // CLI 가 기록을 바꾼 뒤 끝나기 전에 열리는 세션도 옛 설치본을 싣는다.
    const pending = updateRoute({ pluginId: "nover@team" });
    await vi.waitFor(() => expect(installedFile().plugins["nover@team"]![0]!.gitCommitSha).toBe(SHA_B));
    expect(plugins.resolve(["nover@team"]).map((plugin) => plugin.path)).toEqual([path.join(cache, "nover", "b2271ea45eea")]);
    delay = "0";
    expect(await pending).toMatchObject({ status: 409, value: { error: "trust_required", details: { version: "b8394fda9111", runs: [{ kind: "hook", label: "SessionStart", command: "echo new" }] } } });
    expect(installedFile().plugins["nover@team"]![0]).toMatchObject({ version: "b2271ea45eea", gitCommitSha: SHA_A, installPath: path.join(cache, "nover", "b2271ea45eea") });
    expect(changed).not.toHaveBeenCalled();
    // trusted 로 다시 오면 새 버전을 신뢰한 것으로 기록하고 진행한다.
    expect(await updateRoute({ pluginId: "nover@team", trusted: true, version: "b8394fda9111", runs: [{ kind: "hook", label: "SessionStart", command: "echo new" }] })).toMatchObject({ status: 200, value: { outcome: "updated", oldVersion: "b2271ea45eea", newVersion: "b8394fda9111" } });
    expect(installedFile().plugins["nover@team"]![0]).toMatchObject({ version: "b8394fda9111", gitCommitSha: SHA_B });
    expect(JSON.parse(fs.readFileSync(path.join(root, "registry.json"), "utf8"))).toMatchObject({ trusted: { "nover@team": "b8394fda9111" } });
    expect(changed).toHaveBeenCalledWith(["nover@team"]);
  });
  it("updates installed plugins together when their marketplace is refreshed, keeping the trust boundary", async () => {
    // 마켓 갱신 = 설치본 업데이트. 새 버전 후보가 있는 것만 올리고, 신뢰가 필요한 것과 실패한 것은 이전 버전에 남긴다.
    const SHA_A = "a".repeat(40);
    const SHA_C = "c".repeat(40);
    const h = harness();
    const root = path.join(h.objectivesDir, "plugins");
    const market = path.join(root, "markets", "team");
    const cache = path.join(root, "claude", "plugins", "cache", "team");
    const writePlugin = (dir: string, manifest: unknown, hooks?: unknown) => {
      fs.mkdirSync(path.join(dir, ".claude-plugin"), { recursive: true });
      fs.writeFileSync(path.join(dir, ".claude-plugin", "plugin.json"), JSON.stringify(manifest));
      if (hooks !== undefined) {
        fs.mkdirSync(path.join(dir, "hooks"), { recursive: true });
        fs.writeFileSync(path.join(dir, "hooks", "hooks.json"), JSON.stringify(hooks));
      }
    };
    const hooks = { hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo held" }] }] } };
    // 마켓 쪽: auto·held 는 1.1.0 으로 올라왔고, same 은 그대로, broken 은 외부 출처의 새 커밋을 가리킨다.
    writePlugin(path.join(market, "plugins", "auto"), { name: "auto", version: "1.1.0" });
    writePlugin(path.join(market, "plugins", "held"), { name: "held", version: "1.1.0" }, hooks);
    writePlugin(path.join(market, "plugins", "same"), { name: "same", version: "1.0.0" });
    for (const name of ["auto", "same", "broken"]) writePlugin(path.join(cache, name, "1.0.0"), { name, version: "1.0.0" });
    writePlugin(path.join(cache, "held", "1.0.0"), { name: "held", version: "1.0.0" }, hooks);
    writePlugin(path.join(cache, "auto", "1.1.0"), { name: "auto", version: "1.1.0" });
    writePlugin(path.join(cache, "held", "1.1.0"), { name: "held", version: "1.1.0" }, hooks);
    fs.mkdirSync(path.join(market, ".claude-plugin"), { recursive: true });
    fs.writeFileSync(path.join(market, ".claude-plugin", "marketplace.json"), JSON.stringify({ name: "team", plugins: [
      { name: "auto", source: "./plugins/auto" },
      { name: "held", source: "./plugins/held" },
      { name: "same", source: "./plugins/same" },
      { name: "broken", source: { source: "github", repo: "org/broken", ref: "main", sha: SHA_C }, version: "2.0.0" },
    ] }));
    fs.mkdirSync(path.join(root, "claude", "plugins"), { recursive: true });
    fs.writeFileSync(path.join(root, "claude", "plugins", "known_marketplaces.json"), JSON.stringify({ team: { installLocation: market } }));
    const install = (name: string) => ({ scope: "user", installPath: path.join(cache, name, "1.0.0"), version: "1.0.0", installedAt: "2026-10-29T00:00:00Z", lastUpdated: "2026-10-29T00:00:00Z", gitCommitSha: SHA_A });
    fs.writeFileSync(path.join(root, "claude", "plugins", "installed_plugins.json"), JSON.stringify({ plugins: Object.fromEntries(["auto", "held", "same", "broken"].map((name) => [`${name}@team`, [install(name)]])) }));
    // held 1.0.0 의 명령은 설치 때 신뢰했다 — 새 버전은 아직 신뢰하지 않았다.
    fs.writeFileSync(path.join(root, "registry.json"), JSON.stringify({ version: 1, marketplaces: [{ name: "team", kind: "github", locator: "org/team", preset: false, enabled: true, status: "ready" }], trusted: { "held@team": "1.0.0" } }));
    const stub = path.join(root, "refresh-stub.mjs");
    fs.writeFileSync(stub, `#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
const home = process.env.CLAUDE_CONFIG_DIR ?? "";
const [command, op, id] = process.argv.slice(2, 5);
fs.appendFileSync(process.env.FLEET_REFRESH_STUB_LOG, process.argv.slice(3, -1).join(" ") + "\\n");
if (command === "plugin" && op === "marketplace" && id === "update") { console.log(JSON.stringify({ outcome: "ok" })); process.exit(0); }
if (command === "plugin" && op === "update" && id === "broken@team") {
  console.log(JSON.stringify({ command: "update", outcome: "failed", pluginId: id, message: "Plugin source not found", failureCode: "source_missing" })); process.exit(1);
}
if (command === "plugin" && op === "update" && (id === "auto@team" || id === "held@team")) {
  const file = path.join(home, "plugins", "installed_plugins.json");
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  const name = id.slice(0, id.lastIndexOf("@"));
  raw.plugins[id][0] = { ...raw.plugins[id][0], version: "1.1.0", gitCommitSha: "${SHA_C}", installPath: path.join(home, "plugins", "cache", "team", name, "1.1.0") };
  fs.writeFileSync(file, JSON.stringify(raw, null, 2));
  console.log(JSON.stringify({ command: "update", outcome: "ok", updateOutcome: "updated", pluginId: id, oldVersion: "1.0.0", newVersion: "1.1.0" }));
  process.exit(0);
}
console.log(JSON.stringify({ outcome: "failed", failureCode: "unexpected", message: "unexpected args" })); process.exit(1);
`);
    fs.chmodSync(stub, 0o755);
    const stubLog = path.join(root, "refresh-stub.log");
    fs.writeFileSync(stubLog, "");
    const plugins = createCommodorePlugins({ root, executable: async () => stub, env: () => ({ ...process.env, FLEET_REFRESH_STUB_LOG: stubLog }) });
    const installedFile = () => JSON.parse(fs.readFileSync(path.join(root, "claude", "plugins", "installed_plugins.json"), "utf8")) as { plugins: Record<string, { version: string }[]> };
    const changed = vi.fn();
    const invalidate = vi.fn();

    const refreshed = await h.route("commodore/marketplaces/update", { name: "team" }, { plugins, pluginAuth: { invalidate } as never, pluginsChanged: changed });
    expect(refreshed.status).toBe(200);
    const view = refreshed.value as { marketplaces: { name: string; status: string }[]; plugins: { id: string; version?: string; latestVersion?: string }[] };
    expect(view.marketplaces.find((row) => row.name === "team")?.status).toBe("ready");
    // 새 버전이 있고 명령이 없는 플러그인은 따로 누르지 않아도 올라간다.
    expect(installedFile().plugins["auto@team"]![0]!.version).toBe("1.1.0");
    expect(view.plugins.find((plugin) => plugin.id === "auto@team")).toMatchObject({ version: "1.1.0" });
    expect(view.plugins.find((plugin) => plugin.id === "auto@team")).not.toHaveProperty("latestVersion");
    // 신뢰하지 않은 새 명령은 CLI 를 부르기 전에 멈추고, 후보 표시가 남아 개별 업데이트로 확인할 수 있다.
    expect(installedFile().plugins["held@team"]![0]!.version).toBe("1.0.0");
    expect(view.plugins.find((plugin) => plugin.id === "held@team")).toMatchObject({ version: "1.0.0", latestVersion: "1.1.0" });
    // 실패한 플러그인은 그대로 남고 갱신·다른 업데이트를 막지 않는다. 이미 최신인 것은 CLI 를 부르지도 않는다.
    expect(installedFile().plugins["broken@team"]![0]!.version).toBe("1.0.0");
    expect(view.plugins.find((plugin) => plugin.id === "broken@team")).toMatchObject({ latestVersion: "2.0.0" });
    const calls = fs.readFileSync(stubLog, "utf8").trim().split("\n");
    expect(calls).toEqual(["marketplace update team", "update auto@team", "update broken@team"]);
    // 올린 플러그인만 고른 사령관에 알리고 인증 캐시를 버린다.
    expect(changed).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledWith(["auto@team"]);
    expect(invalidate).toHaveBeenCalledTimes(1);

    // 알림 목록은 전역 설치한 것만 싣고, 확인이 필요한 새 버전을 구분한다.
    fs.writeFileSync(path.join(root, "global.json"), JSON.stringify({ version: 1, plugins: ["auto@team", "held@team"] }));
    expect(await h.route("commodore/plugins/updates", {}, { plugins })).toMatchObject({ status: 200, value: { checking: false, updates: [{ id: "held@team", version: "1.1.0", review: true }] } });

    // 보류된 플러그인은 사람이 확인하면 기존 개별 업데이트로 올라간다.
    const manual = await h.route("commodore/plugins/update", { pluginId: "held@team", trusted: true, version: "1.1.0", runs: [{ kind: "hook", label: "SessionStart", command: "echo held" }] }, { plugins, pluginAuth: { invalidate } as never, pluginsChanged: changed });
    expect(manual).toMatchObject({ status: 200, value: { outcome: "updated", newVersion: "1.1.0" } });
    expect(installedFile().plugins["held@team"]![0]!.version).toBe("1.1.0");

    // 다시 갱신해도 올릴 것이 없으면 알리지 않는다(실패한 출처만 다시 시도한다).
    changed.mockClear();
    await h.route("commodore/marketplaces/update", {}, { plugins, pluginAuth: { invalidate } as never, pluginsChanged: changed });
    expect(changed).not.toHaveBeenCalled();
    expect(installedFile().plugins["auto@team"]![0]!.version).toBe("1.1.0");

    // 하루가 지나면 직접 추가한 마켓도 배경에서 다시 받되, 설치본은 사람이 누르기 전까지 그대로다.
    fs.writeFileSync(path.join(root, "global.json"), JSON.stringify({ version: 1, plugins: ["broken@team"] }));
    fs.writeFileSync(stubLog, "");
    const later = createCommodorePlugins({ root, executable: async () => stub, now: () => Date.now() + 2 * 24 * 60 * 60_000, env: () => ({ ...process.env, FLEET_REFRESH_STUB_LOG: stubLog }) });
    expect(later.updates()).toMatchObject({ checking: true, updates: [{ id: "broken@team", version: "2.0.0" }] });
    await vi.waitFor(() => expect(later.updates().checking).toBe(false), { timeout: 10_000 });
    const background = fs.readFileSync(stubLog, "utf8").trim().split("\n");
    expect(background).toContain("marketplace update team");
    expect(background.some((call) => call.startsWith("update "))).toBe(false);
  });
  it("registers only official and community presets on a fresh registry, and reconciles retired presets without breaking selected plugins", async () => {
    const h = harness();
    const unavailable = async () => { throw new Error("agent_cli_unavailable"); };
    const registryMarketplaces = (root: string) => {
      const raw = JSON.parse(fs.readFileSync(path.join(root, "registry.json"), "utf8")) as { version: number; marketplaces: { name: string; preset?: boolean; enabled: boolean }[] };
      expect(raw.version).toBe(1);
      return raw.marketplaces;
    };
    const freshRoot = path.join(h.objectivesDir, "plugins-fresh");
    const fresh = createCommodorePlugins({ root: freshRoot, executable: unavailable });
    const first = fresh.catalog();
    expect(registryMarketplaces(freshRoot).map((row) => ({ name: row.name, preset: row.preset, enabled: row.enabled }))).toEqual([
      { name: "claude-plugins-official", preset: true, enabled: true },
      { name: "claude-community", preset: true, enabled: true },
    ]);
    expect(first.marketplaces.find((row) => row.name === "claude-community")).toMatchObject({ preset: true, enabled: true, status: "syncing" });
    await expect(fresh.remove("claude-community")).rejects.toMatchObject({ code: "preset_locked" });
    expect(fresh.catalog().marketplaces.some((row) => row.name === "claude-community" && row.preset)).toBe(true);
    await fresh.refresh("claude-plugins-official");

    // 옛 등록부: 퇴역한 기본 제공 4종이 남아 있다. knowledge-work 만 전역 설치 목록에 있고 나머지는 미설치다.
    const legacyRoot = path.join(h.objectivesDir, "plugins-legacy");
    const chosen = ["brief@knowledge-work-plugins", "tool@team", "not a plugin"];
    fs.mkdirSync(path.join(legacyRoot, "claude", "plugins"), { recursive: true });
    fs.writeFileSync(path.join(legacyRoot, "global.json"), JSON.stringify({ version: 1, plugins: chosen }));
    fs.writeFileSync(path.join(legacyRoot, "claude", "plugins", "installed_plugins.json"), JSON.stringify({ plugins: { "counsel@claude-for-legal": [{ version: "1.0.0" }] } }));
    const previous = ["claude-plugins-official", "knowledge-work-plugins", "claude-for-financial-services", "claude-for-legal", "life-sciences"];
    fs.writeFileSync(path.join(legacyRoot, "registry.json"), JSON.stringify({
      version: 1,
      marketplaces: previous.map((name) => ({ name, kind: "github", locator: `anthropics/${name}`, preset: true, enabled: true, status: "ready", updatedAt: 1 })),
      trusted: {},
    }));
    const legacy = createCommodorePlugins({ root: legacyRoot, executable: unavailable });
    legacy.catalog();
    // 사용하지 않는 퇴역 프리셋 3종은 정리되고, 사용 중인 knowledge-work-plugins 는 일반 마켓(preset: false)으로 내려 계속 쓰고 제거도 가능하다.
    expect(registryMarketplaces(legacyRoot).map((row) => ({ name: row.name, preset: row.preset, enabled: row.enabled }))).toEqual([
      { name: "claude-plugins-official", preset: true, enabled: true },
      { name: "knowledge-work-plugins", preset: false, enabled: true },
      { name: "claude-community", preset: true, enabled: true },
    ]);
    // 퇴역 후 일반 마켓으로 내려간 행은 preset_locked 가 아니라 CLI 단계까지 진행한다(여기서는 cli_unavailable).
    await expect(legacy.remove("knowledge-work-plugins")).rejects.toMatchObject({ code: "cli_unavailable" });
    await legacy.refresh("claude-plugins-official");
  });

  it("isolates MCP OAuth children, callbacks and cached status across Claude account generations", async () => {
    const pluginId = "example@test", ids = [pluginId], name = "plugin:example:remote";
    let generation = 0;
    let home: string | null = "account-a";
    const connected = new Set([home]);
    const opened: string[] = [], closed: string[] = [];
    const changed = vi.fn(), submitted = vi.fn();
    let signalPending!: () => void, finishPending!: () => void;
    const pending = new Promise<void>((resolve) => { signalPending = resolve; });
    const release = new Promise<void>((resolve) => { finishPending = resolve; });
    const auth = createCommodorePluginAuth({
      homes: {
        revision: () => generation,
        async resolve(provider) {
          if (provider !== "claude" || !home) throw new Error("signed out");
          return { home };
        },
      },
      changed, env: () => ({ EXAMPLE_KEY: "fixture" }),
      servers: () => [
        { pluginId, name, server: "remote", mode: "oauth", config: { type: "http", url: "https://example.invalid/mcp" }, keys: [], saved: [], missing: [], unsupported: [] },
        { pluginId, name: "local", server: "local", mode: "key", config: { type: "stdio", command: "not-invoked" }, keys: ["EXAMPLE_KEY"], saved: ["EXAMPLE_KEY"], missing: [], unsupported: [] },
      ],
      control: { async open(_servers, _env, configDir) {
        opened.push(configDir);
        const state = generation;
        return { release: async () => {}, control: {
          alive: true, close: () => { closed.push(configDir); },
          status: async () => [{ name, status: connected.has(configDir) ? "connected" : "needs-auth" }],
          authenticate: async () => {
            if (configDir === "account-c") { signalPending(); await release; }
            return { requiresUserAction: true, authUrl: `https://example.invalid/login?state=${state}` };
          },
          submitCallbackUrl: async () => { submitted(configDir); connected.add(configDir); },
          clearAuth: async () => { connected.delete(configDir); }, reconnect: async () => {},
        } };
      } },
    });
    try {
      expect((await auth.status("global", ids)).plugins[0]?.servers[0]?.state).toBe("connected");
      home = "account-b"; generation++;
      expect((await auth.status("global", ids)).plugins[0]?.servers[0]?.state).toBe("needs-auth");
      expect((await auth.start("global", ids, pluginId, "remote")).authUrl).toContain("state=1");
      generation++;
      expect((await auth.start("global", ids, pluginId, "remote")).authUrl).toContain("state=2");
      expect(closed).toEqual(["account-a", "account-b"]);
      await expect(auth.callback("global", ids, pluginId, "remote", "http://localhost/callback?state=1")).rejects.toMatchObject({ code: "invalid_request" });
      expect(submitted).not.toHaveBeenCalled();
      const done = await auth.callback("global", ids, pluginId, "remote", "http://localhost/callback?state=2");
      expect(done.plugins[0]?.servers[0]?.state).toBe("connected");
      expect(submitted).toHaveBeenCalledWith("account-b");
      expect(opened).toEqual(["account-a", "account-b", "account-b", "account-b"]);
      expect(changed).toHaveBeenCalledOnce();
      home = null; generation++;
      expect(await auth.status("global", ids)).toMatchObject({ checked: false, plugins: [{ servers: [
        { mode: "oauth", state: "failed", failure: "unsupported" }, { mode: "key", state: "key-set" },
      ] }] });
      await expect(auth.start("global", ids, pluginId, "remote")).rejects.toMatchObject({ code: "auth_unsupported" });
      expect(opened).toHaveLength(4);
      home = "account-c"; generation++;
      const late = auth.start("global", ids, pluginId, "remote");
      await pending;
      home = "account-a"; generation++;
      expect((await auth.status("global", ids)).plugins[0]?.servers[0]?.state).toBe("connected");
      finishPending();
      await expect(late).rejects.toMatchObject({ code: "auth_unsupported" });
      expect((await auth.status("global", ids)).plugins[0]?.servers[0]?.state).toBe("connected");
      expect(changed).toHaveBeenCalledOnce();
    } finally { finishPending(); await auth.dispose(); }
  });

  it("uses the global plugin scope for MCP auth and key routes and rejects per-commodore commodoreId", async () => {
    const h = harness();
    const calls: string[] = [];
    const setKey = vi.fn();
    const invalidate = vi.fn();
    const changed = vi.fn();
    const authView = { checked: true, plugins: [{ pluginId: "linear@claude-plugins-official", servers: [{ server: "linear", mode: "oauth" as const, state: "needs-auth" as const }] }] };
    const plugins = {
      listGlobal: () => ["linear@claude-plugins-official"],
      setKey,
    } as never;
    const pluginAuth = {
      status: vi.fn(async (key: string, ids: readonly string[]) => { calls.push(`status:${key}:${ids.join(",")}`); return authView; }),
      start: vi.fn(async (key: string, ids: readonly string[], pluginId: string, server: string) => { calls.push(`start:${key}:${pluginId}:${server}:${ids.length}`); return { authUrl: "https://auth.example/start", view: authView }; }),
      cancel: vi.fn(async (key: string) => { calls.push(`cancel:${key}`); return authView; }),
      clear: vi.fn(async (key: string) => { calls.push(`clear:${key}`); return authView; }),
      callback: vi.fn(async (key: string, _ids: readonly string[], pluginId: string, server: string, url: string) => { calls.push(`callback:${key}:${pluginId}:${server}:${url}`); return authView; }),
      invalidate,
    } as never;
    const hooks = { plugins, pluginAuth, pluginsChanged: changed };

    expect((await h.route("commodore/plugins/auth/status", {}, hooks)).status).toBe(200);
    expect((await h.route("commodore/plugins/auth/status", { commodoreId: "t1" }, hooks)).status).toBe(400);
    expect((await h.route("commodore/plugins/auth/action", { pluginId: "linear@claude-plugins-official", server: "linear", action: "start" }, hooks)).value).toMatchObject({ authUrl: "https://auth.example/start" });
    expect((await h.route("commodore/plugins/auth/action", { commodoreId: "t1", pluginId: "linear@claude-plugins-official", server: "linear", action: "start" }, hooks)).status).toBe(400);
    expect((await h.route("commodore/plugins/auth/callback", { pluginId: "linear@claude-plugins-official", server: "linear", callbackUrl: "http://localhost:9/callback?state=1" }, hooks)).status).toBe(200);
    expect((await h.route("commodore/plugins/auth/callback", { commodoreId: "t1", pluginId: "linear@claude-plugins-official", server: "linear", callbackUrl: "http://localhost:9/callback?state=1" }, hooks)).status).toBe(400);
    expect((await h.route("commodore/plugins/key", { pluginId: "linear@claude-plugins-official", name: "LINEAR_TOKEN", value: "secret" }, hooks)).status).toBe(200);
    expect((await h.route("commodore/plugins/key", { commodoreId: "t1", pluginId: "linear@claude-plugins-official", name: "LINEAR_TOKEN", value: "secret" }, hooks)).status).toBe(400);
    expect((await h.route("commodore/plugins/key", { pluginId: "other@claude-plugins-official", name: "OTHER_KEY", value: "x" }, hooks)).status).toBe(409);
    expect(setKey).toHaveBeenCalledWith("linear@claude-plugins-official", "LINEAR_TOKEN", "secret");
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledWith(["linear@claude-plugins-official"]);
    expect(calls[0]).toBe("status:global:linear@claude-plugins-official");
    expect(calls[1]).toBe("start:global:linear@claude-plugins-official:linear:1");
  });
});

describe("commodore fleet-memory", () => {
  it("keeps entries in a contained three-level tree, rebuilds the index on every write and refuses secrets", async () => {
    let clock = 1_000;
    const h = harness(() => clock);
    const root = path.join(h.objectivesDir, "memory");
    const entry = { branch: "theater", topic: "실행 환경", slug: "isolated-console-env", title: "Isolated Console env", description: "Unset FLEET_* hijacks the live Console.", why: "The launcher honored inherited roots.", how: "Pass FLEET_DATA_DIR explicitly.", sources: [{ objectiveId: "o1", title: "Console e2e isolation" }] } as const;

    const saved = h.store.memory.save("t1", entry);
    expect(saved).toMatchObject({ ref: "theater/실행 환경/isolated-console-env", created: 1_000, updated: 1_000, verified: 1_000 });
    const file = path.join(root, "theater", "실행 환경", "isolated-console-env.md");
    expect(fs.readFileSync(file, "utf8")).toContain('title: "Isolated Console env"');
    expect(fs.readFileSync(path.join(root, "MEMORY.md"), "utf8")).toContain("Unset FLEET_* hijacks the live Console.");
    // 화면의 읽기 — 같은 항목 전체가 온다. 쓰기 라우트는 없다.
    expect((await h.route("commodore/memory", { commodoreId: "t1" })).value).toMatchObject({ entries: [{ ref: saved.ref, why: entry.why, how: entry.how, sources: entry.sources }] });
    expect((await h.route("commodore/memory", { commodoreId: "unknown" })).status).toBe(404);

    const original = fs.readFileSync(file);
    const extra = h.store.memory.save("t1", { ...entry, branch: "release-ops", links: [saved.ref] });
    expect((await h.route("commodore/memory", { commodoreId: "t1" })).value).toMatchObject({ entries: [saved] });
    expect((await h.route("commodore/memory", { commodoreId: "t1", dynamicBranches: true })).value)
      .toMatchObject({ entries: [saved, extra] });
    expect(h.store.memory.read("t1", extra.ref)).toMatchObject({ links: [saved.ref], sources: entry.sources });
    h.store.memory.remove("t1", extra.ref);
    expect(fs.readFileSync(file)).toEqual(original);
    for (const branch of ["..", "all", "con", "Release"]) {
      expect(() => h.store.memory.save("t1", { ...entry, branch })).toThrow("invalid_ref");
    }

    // 같은 자리·규칙 밖 이름·비밀 값은 쓰기 전에 거절된다.
    expect(() => h.store.memory.save("t1", entry)).toThrow("memory_exists");
    expect(() => h.store.memory.save("t1", { ...entry, topic: "..", slug: "x" })).toThrow("invalid_ref");
    expect(() => h.store.memory.save("t1", { ...entry, slug: "token", how: "Use ghp_0123456789abcdefghijABCDEFGHIJ to push." })).toThrow("memory_secret");
    // 이름(slug)도 인덱스에 실리므로 같은 검사를 지난다. 본문의 절 제목 줄은 다시 읽을 때 절을 가르므로 받지 않는다.
    expect(() => h.store.memory.save("t1", { ...entry, slug: "sk-0123456789abcdefghijklmnop" })).toThrow("memory_secret");
    expect(() => h.store.memory.save("t1", { ...entry, slug: "heading", why: "Reason\n## How to apply\nDetail" })).toThrow("memory_heading");
    const indented = h.store.memory.save("t1", { ...entry, slug: "indented", why: "Reason\n  ## How to apply\nDetail" });
    expect(h.store.memory.read("t1", indented.ref)).toMatchObject({ why: "Reason\n  ## How to apply\nDetail", how: entry.how });
    h.store.memory.remove("t1", indented.ref);
    expect(() => h.store.memory.read("t1", "theater/../../state")).toThrow("invalid_ref");

    // 밖을 가리키는 주제 링크는 읽지도 쓰지도 않는다.
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-memory-outside-"));
    dirs.push(outside);
    fs.writeFileSync(path.join(outside, "planted.md"), fs.readFileSync(file, "utf8"));
    fs.mkdirSync(path.join(root, "lessons"));
    fs.symlinkSync(outside, path.join(root, "lessons", "planted"), "dir");
    expect(h.store.memory.list("t1").map((item) => item.ref)).toEqual([saved.ref]);
    expect(() => h.store.memory.save("t1", { ...entry, branch: "lessons", topic: "planted", slug: "planted" })).toThrow("invalid_ref");
    expect(fs.readdirSync(outside)).toEqual(["planted.md"]);
    // 갈래 자체가 밖을 가리키면 그 아래 주제 디렉터리도 만들지 않는다.
    fs.symlinkSync(outside, path.join(root, "outside"), "dir");
    expect(() => h.store.memory.save("t1", { ...entry, branch: "outside", topic: "lineups", slug: "x" })).toThrow("invalid_ref");
    expect(fs.readdirSync(outside)).toEqual(["planted.md"]);

    // 필드 없는 갱신은 다시 확인한 것 — 검증 시각만 오른다. 삭제는 빈 주제를 걷고 인덱스를 비운다.
    clock = 5_000;
    expect(h.store.memory.update("t1", saved.ref, {})).toMatchObject({ change: "verify", entry: { updated: 1_000, verified: 5_000 } });
    h.store.memory.remove("t1", saved.ref);
    expect(fs.existsSync(path.dirname(file))).toBe(false);
    expect(fs.readFileSync(path.join(root, "MEMORY.md"), "utf8")).toBe("");
    expect(h.events.flatMap((event) => (event.op === "memory" ? [event.change] : []))).toEqual(["save", "save", "delete", "save", "delete", "verify", "delete"]);
  });

  it("refuses an over-long taskforce post with a code and hint the model receives, and validates required to", async () => {
    const h = harness(() => 1_000_000);
    const appended: unknown[] = [];
    const taskforce = { append(...args: unknown[]) { appended.push(args); throw new Error("must_not_append"); } };
    const tools = Object.fromEntries(createCommodoreTools({ commodoreId: "t1", theaterRoot: h.objectivesDir, store: h.store, taskforce: taskforce as never }).map((tool) => [tool.name, tool]));
    const tfId = "00000000-0000-4000-8000-000000000001";
    const result = await tools.taskforce!.execute({ action: "post", taskforceId: tfId, text: "x".repeat(2_001), to: "none" }, { cwd: h.objectivesDir }) as { isError: boolean; structuredContent: Record<string, any> };
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ error: "taskforce_post_too_long", limit: 2_000, length: 2_001 });
    expect(result.structuredContent.hint).toEqual(expect.any(String));
    // 필수 `to` 누락, "all", 빈 배열, 자기 자신만 지정은 모두 거절된다.
    expect((await tools.taskforce!.execute({ action: "post", taskforceId: tfId, text: "hi" }, { cwd: h.objectivesDir }) as { structuredContent: Record<string, any> }).structuredContent.error).toBe("invalid_arguments");
    expect((await tools.taskforce!.execute({ action: "post", taskforceId: tfId, text: "hi", to: "all" }, { cwd: h.objectivesDir }) as { structuredContent: Record<string, any> }).structuredContent.error).toBe("invalid_arguments");
    expect((await tools.taskforce!.execute({ action: "post", taskforceId: tfId, text: "hi", to: [] }, { cwd: h.objectivesDir }) as { structuredContent: Record<string, any> }).structuredContent.error).toBe("invalid_arguments");
    const selfTools = Object.fromEntries(createCommodoreTools({ commodoreId: "00000000-0000-4000-8000-000000000002", theaterRoot: h.objectivesDir, store: h.store, taskforce: taskforce as never }).map((tool) => [tool.name, tool]));
    const selfPost = (await selfTools.taskforce!.execute({ action: "post", taskforceId: tfId, text: "hi", to: ["00000000-0000-4000-8000-000000000002"] }, { cwd: h.objectivesDir }) as { structuredContent: Record<string, any> }).structuredContent;
    expect(selfPost).toMatchObject({ error: "invalid_request", hint: 'Use "none" or an array of exact fellow member ids from the TaskForce context or tools.' });
    expect(appended).toEqual([]);
  });

  it("searches the retained 1:1 ledger with caller-bound attribution, deterministic pages and a clear boundary", async () => {
    // 단일 원장 검색의 1:1 대표 계약 — 실제 화자 귀속, 비공개 thinking 제외,
    // 리터럴 검색·결정적 페이지·cursor 권한 재확인·clear 경계·anchor 문맥을 한 도구가 맡는다.
    let now = 1_000_000;
    const h = harness(() => now);
    const tools = Object.fromEntries(createCommodoreTools({ commodoreId: "t1", theaterRoot: h.objectivesDir, store: h.store }).map((tool) => [tool.name, tool]));
    const search = async (args: Record<string, unknown>) =>
      await tools.conversation!.execute({ action: "anchor" in args ? "around" : "search", ...args }, { cwd: h.objectivesDir }) as { isError: boolean; structuredContent: Record<string, any> };
    const tick = () => { now += 1_000; };

    h.store.transcriptAppend("t1", { kind: "message", text: "사람이 Decorator 패턴을 물었다" }); tick();
    h.store.transcriptAppend("t1", { kind: "thinking", text: "비밀스러운 내부 생각: 토큰 xyz" }); tick();
    h.store.transcriptAppend("t1", { kind: "text", text: "내가 Decorator로 답했다" }); tick();
    h.store.transcriptAppend("t1", { kind: "sent", messageId: "m1", to: { id: "other-id", alias: "Other" }, text: "다른 사령관에게 보낸 말", ok: true }); tick();
    h.store.transcriptAppend("t1", { kind: "received", messageId: "m2", from: { id: "other-id", alias: "Other" }, text: "다른 사령관의 답" }); tick();
    h.store.transcriptAppend("t1", { kind: "ask", askId: "a1", reason: "물어볼 이유", questions: [{ text: "진행할까?", options: ["예", "아니오"], multiSelect: false }] }); tick();
    h.store.transcriptAppend("t1", { kind: "ask-answered", askId: "a1", answers: [{ question: "진행할까?", selected: ["예"], text: "직접 쓴 말" }] }); tick();
    h.store.transcriptAppend("t1", { kind: "tool", name: "console_objectives", action: "complete", objectiveId: "o1", title: "T", ok: true });

    // 전체 — 최신이 앞, thinking은 어디에도 없다.
    const all = (await search({ target: "own" })).structuredContent;
    expect(all.callerCommodoreId).toBe("t1");
    expect(all.partial).toBe(false);
    expect(all.hasMore).toBe(false);
    // TF 호스트가 없으면 all은 본인 기록만 보고 표시한다.
    const degraded = (await search({})).structuredContent;
    expect(degraded.partial).toBe(true);
    expect(degraded.notes).toContain("taskforce_unavailable");
    expect(degraded.results).toEqual(all.results);
    expect(all.results.map((item: { kind: string }) => item.kind)).toEqual(
      ["tool", "ask-answered", "ask", "received", "sent", "text", "message"]);
    expect(all.results.map((item: { speaker: { role: string } }) => item.speaker.role)).toEqual(
      ["system", "person", "self", "other", "self", "self", "person"]);
    expect((all.results.find((item: { kind: string }) => item.kind === "received") as { speaker: object }).speaker)
      .toMatchObject({ role: "other", commodoreId: "other-id", alias: "Other" });
    // 보낸 mail의 speaker는 발신자(호출자), 수신자는 별도 to다.
    const sent = all.results.find((item: { kind: string }) => item.kind === "sent") as { speaker: object; to: object };
    expect(sent.speaker).toMatchObject({ role: "self", commodoreId: "t1" });
    expect(sent.speaker).not.toMatchObject({ commodoreId: "other-id" });
    expect(sent.to).toMatchObject({ id: "other-id", alias: "Other" });
    expect(JSON.stringify(all)).not.toContain("토큰 xyz");
    // 비공개 thinking은 검색어로도 건드릴 수 없다.
    expect(((await search({ query: "토큰" })).structuredContent as { results: unknown[] }).results).toEqual([]);
    // 검색어는 리터럴이다 — 정규식으로 해석하지 않는다.
    expect(((await search({ query: ".*" })).structuredContent as { results: unknown[] }).results).toEqual([]);
    expect(((await search({ query: "Decorator" })).structuredContent as { results: { kind: string }[] }).results.map((item) => item.kind))
      .toEqual(["text", "message"]);
    // 실제 화자·시간 필터.
    expect(((await search({ speaker: "other" })).structuredContent as { results: { kind: string }[] }).results.map((item) => item.kind))
      .toEqual(["received"]);
    const sentAt = (all.results.find((item: { kind: string }) => item.kind === "sent") as { at: string }).at;
    const since = Date.parse(sentAt);
    expect(((await search({ since })).structuredContent as { results: { kind: string }[] }).results.map((item) => item.kind))
      .toEqual(["tool", "ask-answered", "ask", "received", "sent"]);

    // 결정적 페이지 — cursor는 위치만 옮기고 권한을 대신하지 않는다.
    const first = (await search({ limit: 2 })).structuredContent as { results: { seq: number }[]; nextCursor: string; hasMore: boolean };
    expect(first.hasMore).toBe(true);
    const second = (await search({ limit: 2, cursor: first.nextCursor })).structuredContent as { results: { seq: number }[]; nextCursor: string; hasMore: boolean };
    const rest = (await search({ limit: 10, cursor: second.nextCursor })).structuredContent as { results: { seq: number }[]; hasMore: boolean; nextCursor?: string };
    expect([...first.results, ...second.results, ...rest.results].map((item) => item.seq)).toEqual(
      (all.results as { seq: number }[]).map((item) => item.seq));
    expect(rest.hasMore).toBe(false);
    expect(rest.nextCursor).toBeUndefined();
    expect((await search({ limit: 2, cursor: `${first.nextCursor.slice(0, -2)}AA` })).structuredContent).toMatchObject({ error: "invalid_cursor" });
    expect((await search({ limit: 2, query: "Decorator", cursor: first.nextCursor })).structuredContent).toMatchObject({ error: "invalid_cursor" });
    // 조합 오류는 거절된다.
    expect((await search({ target: "own", taskforceId: "00000000-0000-4000-8000-000000000001" })).structuredContent).toMatchObject({ error: "invalid_request" });
    expect((await search({ anchor: { source: "own", seq: 3 }, cursor: first.nextCursor })).structuredContent).toMatchObject({ error: "invalid_arguments" });
    expect((await search({ before: 2 })).structuredContent).toMatchObject({ error: "invalid_arguments" });
    // TF 호스트가 없으면 TF 지정 검색은 거절, all은 본인만 보고 표시한다.
    expect((await search({ target: "taskforce", taskforceId: "00000000-0000-4000-8000-000000000001" })).structuredContent).toMatchObject({ error: "taskforce_unavailable" });
    // TF 호스트가 taskforce_unavailable을 던져도 all은 본인 결과를 살린다.
    const gate = {
      append() { throw new Error("taskforce_unavailable"); },
      list() { throw new Error("taskforce_unavailable"); },
      read() { throw new Error("taskforce_unavailable"); },
      readLedger() { throw new Error("taskforce_unavailable"); },
    };
    const gated = Object.fromEntries(createCommodoreTools({ commodoreId: "t1", theaterRoot: h.objectivesDir, store: h.store, taskforce: gate }).map((tool) => [tool.name, tool]));
    const gatedSearch = async (args: Record<string, unknown>) =>
      await gated.conversation!.execute({ action: "anchor" in args ? "around" : "search", ...args }, { cwd: h.objectivesDir }) as { isError: boolean; structuredContent: Record<string, any> };
    const kept = (await gatedSearch({ query: "Decorator" })).structuredContent;
    expect(kept.results.map((item: { kind: string }) => item.kind)).toEqual(["text", "message"]);
    expect(kept.partial).toBe(true);
    expect(kept.notes).toContain("taskforce_unavailable");
    expect((await gatedSearch({ target: "taskforce", taskforceId: "00000000-0000-4000-8000-000000000001" })).structuredContent).toMatchObject({ error: "taskforce_unavailable" });

    // anchor 문맥 — 앞뒤 일치 여부와 잘린 thinking 자리를 함께 본다.
    const around = (await search({ anchor: { source: "own", seq: 3 }, before: 2, after: 1, query: "Decorator" })).structuredContent as {
      anchorFound: boolean; items: { seq: number; readable: boolean; matched?: boolean; reason?: string }[]; partial: boolean;
    };
    expect(around.anchorFound).toBe(true);
    expect(around.items.map((item) => item.seq)).toEqual([1, 2, 3, 4]);
    const withheld = around.items.find((item) => item.seq === 2)!;
    expect(withheld).toMatchObject({ readable: false, reason: "withheld" });
    expect(withheld).not.toHaveProperty("at");
    expect(withheld).not.toHaveProperty("text");
    expect(around.items.find((item) => item.seq === 3)).toMatchObject({ readable: true, matched: true });
    expect(around.items.find((item) => item.seq === 4)).toMatchObject({ readable: true, matched: false });
    expect(((await search({ anchor: { source: "own", seq: 9999 } })).structuredContent as { anchorFound: boolean }).anchorFound).toBe(false);

    // 긴 본문은 잘랐다고 표시하고 anchor로 원문을 읽는다.
    h.store.transcriptAppend("t1", { kind: "text", text: `긴 기록 ${"가".repeat(3_000)}` });
    const clipped = (await search({ query: "긴 기록" })).structuredContent as { results: { truncated?: boolean; text: string }[] };
    expect(clipped.results).toHaveLength(1);
    expect(clipped.results[0]!.truncated).toBe(true);
    expect(clipped.results[0]!.text.length).toBeLessThan(3_000);
    const full = (await search({ anchor: { source: "own", seq: 9 } })).structuredContent as { items: { seq: number; text?: string }[] };
    expect(full.items.find((item) => item.seq === 9)?.text).toContain("가".repeat(3_000));

    // clear 경계 — 지워진 기록은 없는 것이고, 경계를 함께 알린다.
    h.store.transcriptClear("t1");
    const cleared = (await search({ target: "own" })).structuredContent as { results: unknown[]; partial: boolean; sources: { clearedThrough: number }[] };
    expect(cleared.results).toEqual([]);
    expect(cleared.partial).toBe(false);
    expect(cleared.sources[0]!.clearedThrough).toBeGreaterThan(0);

    // 다음 구간을 판별할 때는 깨진 줄과 삭제 경계 안쪽을 세지 않는다. 첫 구간의 맨 앞과 다음 구간이 겹치지 않는다.
    const boundary = cleared.sources[0]!.clearedThrough;
    const ledger = path.join(h.objectivesDir, "transcript.jsonl");
    const line = (seq: number) => JSON.stringify({ seq, at: now, kind: "message", text: "marker" });
    fs.writeFileSync(ledger, [line(boundary), line(boundary + 1), "{", ...Array.from({ length: 2000 }, (_, i) => line(boundary + 2 + i))].join("\n"));
    const recent = (await search({ target: "own", query: "marker", until: now })).structuredContent;
    expect(recent).toMatchObject({ partial: true, nextScan: expect.any(String), sources: [{ scanned: 2000 }] });
    const older = (await search({ target: "own", query: "marker", until: now, scan: recent.nextScan })).structuredContent;
    expect(older).toMatchObject({ partial: false, results: [{ seq: boundary + 1 }] });
    expect(older.nextScan).toBeUndefined();
  });

  it("ignores commodore files that escape their directories", async () => {
    // 원장·상태 읽기의 실경로 경계 — 밖을 가리키는 링크는 없는 것으로 본다.
    const h = harness();
    const tools = Object.fromEntries(createCommodoreTools({ commodoreId: "t1", theaterRoot: h.objectivesDir, store: h.store }).map((tool) => [tool.name, tool]));
    const search = async (args: Record<string, unknown>) =>
      await tools.conversation!.execute({ action: "anchor" in args ? "around" : "search", ...args }, { cwd: h.objectivesDir }) as { isError: boolean; structuredContent: Record<string, any> };
    h.store.setDescription("t1", "Real description");
    h.store.transcriptAppend("t1", { kind: "text", text: "안에 있는 말" });
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-commodore-outside-"));
    dirs.push(outsideDir);
    const outside = path.join(outsideDir, "other-ledger.jsonl");
    fs.writeFileSync(outside, `${JSON.stringify({ seq: 100, at: Date.now(), kind: "text", text: "OUTSIDE_PRIVATE_LEDGER" })}\n`);
    const transcript = path.join(h.objectivesDir, "transcript.jsonl");
    fs.renameSync(transcript, path.join(h.objectivesDir, "saved-transcript.jsonl"));
    fs.symlinkSync(outside, transcript);
    try {
      expect(h.store.transcriptRead("t1").entries).toEqual([]);
      const leaked = (await search({ target: "own", query: "OUTSIDE" })).structuredContent;
      expect(leaked.results).toEqual([]);
      expect(JSON.stringify(leaked)).not.toContain("OUTSIDE_PRIVATE_LEDGER");
    } finally {
      fs.unlinkSync(transcript);
      fs.renameSync(path.join(h.objectivesDir, "saved-transcript.jsonl"), transcript);
    }
    expect(((await search({ target: "own", query: "안에 있는 말" })).structuredContent as { results: unknown[] }).results).toHaveLength(1);
    // 상태가 밖을 가리키면 빈 상태로 본다 — 밖의 별칭·지시가 들어오지 않는다.
    const stateFile = path.join(h.objectivesDir, "state.json");
    const outsideState = path.join(outsideDir, "other-state.json");
    fs.writeFileSync(outsideState, JSON.stringify({ description: { text: "", rev: 0, updatedAt: 0 }, intel: [], sources: [], alias: "Planted" }));
    fs.renameSync(stateFile, path.join(h.objectivesDir, "saved-state.json"));
    fs.symlinkSync(outsideState, stateFile);
    try {
      expect(h.store.read("t1")?.alias).toBeUndefined();
    } finally {
      fs.unlinkSync(stateFile);
      fs.renameSync(path.join(h.objectivesDir, "saved-state.json"), stateFile);
    }
    expect(h.store.read("t1")).not.toHaveProperty("alias");
  });

  it("continues into older retained records with scan", async () => {
    // 스캔 상한에 가린 오래된 기록은 nextScan으로 이어 읽는다.
    const h = harness();
    const tools = Object.fromEntries(createCommodoreTools({ commodoreId: "t1", theaterRoot: h.objectivesDir, store: h.store }).map((tool) => [tool.name, tool]));
    const search = async (args: Record<string, unknown>) =>
      await tools.conversation!.execute({ action: "anchor" in args ? "around" : "search", ...args }, { cwd: h.objectivesDir }) as { isError: boolean; structuredContent: Record<string, any> };
    for (let i = 0; i < 2001; i += 1) h.store.transcriptAppend("t1", { kind: "text", text: i === 0 ? "OLD_RETAINED_NEEDLE" : "ordinary" });
    const first = (await search({ target: "own", query: "OLD_RETAINED_NEEDLE" })).structuredContent as {
      results: { seq: number }[]; hasMore: boolean; partial: boolean; nextScan?: string;
    };
    expect(first.results).toEqual([]);
    expect(first.hasMore).toBe(false);
    expect(first.partial).toBe(true);
    expect(typeof first.nextScan).toBe("string");
    const second = (await search({ target: "own", query: "OLD_RETAINED_NEEDLE", scan: first.nextScan })).structuredContent as {
      results: { seq: number }[]; partial: boolean; nextScan?: string; scanContinued?: boolean;
    };
    expect(second.scanContinued).toBe(true);
    expect(second.results.map((item) => item.seq)).toEqual([1]);
    expect(second.partial).toBe(false);
    expect(second.nextScan).toBeUndefined();
  });

  it("pages scan results with a cursor that keeps its scan position", async () => {
    // cursor는 자신이 나온 스캔 범위를 재현한다 — 다음 페이지를 넘겨도 최신 구간으로 돌아가지 않는다.
    const h = harness();
    const tools = Object.fromEntries(createCommodoreTools({ commodoreId: "t1", theaterRoot: h.objectivesDir, store: h.store }).map((tool) => [tool.name, tool]));
    const search = async (args: Record<string, unknown>) =>
      await tools.conversation!.execute({ action: "anchor" in args ? "around" : "search", ...args }, { cwd: h.objectivesDir }) as { isError: boolean; structuredContent: Record<string, any> };
    for (let i = 0; i < 2100; i += 1) h.store.transcriptAppend("t1", { kind: "text", text: i < 100 ? "OLD_MATCH" : "ordinary" });
    const first = (await search({ target: "own", query: "OLD_MATCH" })).structuredContent as {
      results: unknown[]; hasMore: boolean; partial: boolean; nextScan?: string;
    };
    expect(first.results).toEqual([]);
    expect(first.hasMore).toBe(false);
    expect(first.partial).toBe(true);
    const second = (await search({ target: "own", query: "OLD_MATCH", scan: first.nextScan })).structuredContent as {
      results: { seq: number }[]; hasMore: boolean; nextCursor?: string; nextScan?: string;
    };
    expect(second.results.map((item) => item.seq)).toEqual(Array.from({ length: 20 }, (_, i) => 100 - i));
    expect(second.hasMore).toBe(true);
    expect(second.nextScan).toBeUndefined();
    const third = (await search({ target: "own", query: "OLD_MATCH", cursor: second.nextCursor })).structuredContent as {
      results: { seq: number }[]; hasMore: boolean; nextScan?: string;
    };
    expect(third.results.map((item) => item.seq)).toEqual(Array.from({ length: 20 }, (_, i) => 80 - i));
    expect(third.hasMore).toBe(true);
    expect(third.nextScan).toBeUndefined();
  });
});

describe("commodore session", () => {
  function agentStub() {
    const created: AgentSessionOptions[] = [];
    const sent: string[] = [];
    let emit: ((event: AgentEvent) => void) | undefined;
    let disposed = 0;
    const agent: AgentHost = {
      createSession: async (options) => {
        created.push(options);
        emit = options.onEvent;
        return {
          send: async (text) => { if (typeof text !== "string") throw new Error("Expected text-only turn"); sent.push(text); await script(text); },
          steer: () => false, cancel: () => undefined,
          dispose: async () => { disposed += 1; },
        };
      },
    };
    let script: (text: string) => Promise<void> = async () => undefined;
    return { agent, created, sent, emit: (event: AgentEvent) => emit?.(event), setScript: (next: typeof script) => { script = next; }, disposedCount: () => disposed };
  }

  it("opens a plugin-owned session with the base prompt only, wakes with reasons only, and keeps a redacted log", async () => {
    const h = harness();
    const theaterRoot = path.join(h.objectivesDir, "..", "..", "..", "theater");
    fs.mkdirSync(theaterRoot, { recursive: true });
    // Theater 의 프로젝트 MCP 서버 — 사령관 세션에는 싣지 않는다.
    fs.writeFileSync(path.join(theaterRoot, ".mcp.json"), JSON.stringify({ mcpServers: { docs: { command: "node", args: ["./mcp.js"] } } }));
    const outside = path.join(h.objectivesDir, "..", "..", "..", "outside.txt");
    h.store.setDescription("t1", "Fix remote first.");
    const stub = agentStub();
    const sourceTitles = new Map([["saved", "Original title"]]);
    let nextFeedback: string | null = null;
    const session = createCommodoreSession({
      commodoreId: "t1", cwd: h.objectivesDir, theaterLabel: "fleet-harness", theaterRoot, agent: { ...stub.agent, browserTools: true }, store: h.store,
      objective: (id) => sourceTitles.has(id) ? { id, title: sourceTitles.get(id)! } : null,
      onOpenUIFeedback: (note) => { nextFeedback = note; },
      theaters: () => [{ theaterId: "th1", label: "fleet-harness", root: theaterRoot }, { theaterId: "th2", label: "gone", root: null }],
      coordinates: { model: "opus[1m]", effort: "high" }, boardTools: [
        defineConsoleTool({ name: "console_objectives", description: "list", actions: { inbox: { kind: "read", input: z.object({}) } } }).plugin({ execute: async () => ({ content: [] }) }),
        defineConsoleTool({ name: "console_objectives_detail", description: "objective", actions: { complete: { kind: "write", input: z.object({ objectiveId: z.string() }) } } })
          .plugin({ execute: async (args) => (args as { action?: unknown }).action === "complete" ? { content: [{ type: "text", text: JSON.stringify({ error: "not_awaiting_review", hint: "secret hint" }) }], isError: true } : { content: [] } }),
      ], now: () => 10_000,
    });

    stub.setScript(async () => {
      // 호스트처럼 도구를 먼저 실행하고(결과는 세션 이벤트에 실리지 않는다) tool-end 로 끝만 알린다.
      await stub.created[0]!.tools!.custom![0]!.tools.find((tool) => tool.name === "console_objectives_detail")!.execute({ action: "complete", objectiveId: "o2" }, { cwd: theaterRoot, toolCallId: "u0" });
      stub.emit({ kind: "tool-start", id: "u0", name: "mcp__fleet-commodore__console_objectives_detail", input: { action: "complete", objectiveId: "o2" } });
      stub.emit({ kind: "tool-end", id: "u0", isError: true });
      stub.emit({ kind: "thinking", text: "The description " }); stub.emit({ kind: "thinking", text: "changed." });
      stub.emit({ kind: "tool-start", id: "u1", name: "mcp__fleet-commodore__description", input: {} });
      stub.emit({ kind: "tool-end", id: "u1", isError: false });
      stub.emit({ kind: "text", text: "Completing " }); stub.emit({ kind: "text", text: "the pairing objective." });
      stub.emit({ kind: "tool-start", id: "u2", name: "mcp__fleet-commodore__console_objectives_detail", input: { action: "complete", batchId: "secret detail that must not be logged", objectiveId: "o1", title: "Remote pairing" } });
      stub.emit({ kind: "tool-end", id: "u2", isError: false });
      stub.emit({ kind: "tool-start", id: "u3", name: "mcp__fleet-commodore__console_objectives", input: { action: "inbox" } });
      stub.emit({ kind: "tool-end", id: "u3", isError: false });
      stub.emit({ kind: "tool-start", id: "u4", name: "Read", input: { file_path: outside } });
      stub.emit({ kind: "tool-end", id: "u4", isError: false });
      stub.emit({ kind: "tool-start", id: "u5", name: "Glob", input: { pattern: `${outside}/**` } });
      stub.emit({ kind: "tool-end", id: "u5", isError: true });
      stub.emit({ kind: "result", isError: false, source: "message", usage: { inputTokens: 1200, outputTokens: 300, costUsd: 0.25 } });
    });
    const outcome = await session.turn({ reasons: ["description changed (rev 1)"] });
    expect(outcome).toMatchObject({ outcome: "ok", actions: 1, usage: { costUsd: 0.25 } });

    // 세션 — 설명 본문이 시스템 프롬프트의 `# Description` 절로 실리고 깨움 턴에는 실리지 않으며, 정보 도구와 프롬프트 안내도 노출하지 않는다.
    const options = stub.created[0]!;
    expect(options).toMatchObject({ model: "opus[1m]", effort: "high" });
    expect(options.systemPrompt).toContain("owner UUID t1");
    expect(options.systemPrompt).toContain("read in English,");
    expect(options.systemPrompt).toContain("# Description\n```markdown\nFix remote first.\n```");
    expect(options.systemPrompt).not.toMatch(/\bintel\b/i);
    expect(options.tools).toMatchObject({ builtins: ["WebSearch", "WebFetch", "Read", "Edit", "Write", "Bash", "Glob", "Grep", "Skill", "ToolSearch"], browser: { scopeId: "commodore:t1" }, computerUse: { resident: true, commodoreId: "t1" } });
    // 컴퓨터 사용은 사령관 기본 승인 — 사람 허용 칸 없이 항상 허용이고, 켜고 끄는 것은 호스트의 실험 스위치 하나다.
    expect(options.tools?.computerUse?.enabled()).toBe(true);
    // Theater 들은 추가 폴더로 붙고, 그 프로젝트 스킬과 .mcp.json 서버는 건네지 않는다.
    expect(options.workspace?.additionalDirectories).toEqual([theaterRoot]);
    expect(options.workspace?.mcpServers).toBeUndefined();
    expect(options.systemPrompt).not.toContain("project skills of the Theaters you had");
    expect(options.tools!.custom!.map((group) => [group.name, group.tools.map((tool) => tool.name)])).toEqual([["fleet-commodore", ["description", "memory", "conversation", "ask", "routines", "errand", "taskforce", "admiral_report", "console_objectives", "console_objectives_detail"]]]);
    expect(stub.sent).toHaveLength(1);
    expect(stub.sent[0]).toMatch(/^\[wake \d\d:\d\d · prompt v\d+\] description changed \(rev 1\)\.\n\nYour fleet-memory is empty\.\n\nCurrent added Theaters: \[\{"theaterId":"th1","label":"fleet-harness","root":".+"\},\{"theaterId":"th2","label":"gone","available":false\}\]\n\nCurrent alias: none\. You have no alias for this turn\.$/);

    // 기록 — 사고·텍스트는 블록으로, 보드 행위는 action·objectiveId·title 만, 도구 입력의 나머지는 없다.
    const log = h.store.transcriptRead("t1").entries;
    expect(log.map((entry) => entry.kind)).toEqual(["wake", "tool", "thinking", "tool", "text", "tool", "tool", "tool", "tool", "result"]);
    // 거절된 보드 행위는 코드 한 낱말로 남고 행위로 세지 않는다 — 결과의 힌트는 싣지 않는다.
    expect(log[1]).toMatchObject({ kind: "tool", name: "console_objectives_detail", action: "complete", objectiveId: "o2", ok: false, error: "not_awaiting_review" });
    expect(log[2]).toMatchObject({ kind: "thinking", text: "The description changed." });
    expect(log[3]).toMatchObject({ kind: "tool", name: "description", ok: true });
    expect(log[5]).toMatchObject({ kind: "tool", name: "console_objectives_detail", action: "complete", objectiveId: "o1", title: "Remote pairing", ok: true });
    expect(JSON.stringify(log)).not.toContain("secret");
    // 내장 Read의 경로, Glob 에 넘긴 절대 경로는 기록 요약에도 싣지 않는다.
    expect(log[7]).toMatchObject({ kind: "tool", name: "Read", ok: true });
    expect(log[7]).not.toHaveProperty("summary");
    expect(log[8]).toMatchObject({ kind: "tool", name: "Glob", ok: false });
    expect(log[8]).not.toHaveProperty("summary");
    expect(JSON.stringify(log)).not.toContain(outside);
    expect(log[9]).toMatchObject({ kind: "result", outcome: "ok", costUsd: 0.25, inputTokens: 1200 });
    expect(h.store.read("t1")!.run).toEqual({ session: 0, costUsd: 0.25, actions: 1 });

    // 사령관 전용 도구 — 지시는 저장소에서 읽고, 정보 도구는 노출되지 않는다.
    const tools = Object.fromEntries(options.tools!.custom![0]!.tools.map((tool) => [tool.name, tool]));
    expect(tools.intel).toBeUndefined();
    const call = async (name: string, args: Record<string, unknown>) => await tools[name]!.execute(args, { cwd: theaterRoot }) as { isError: boolean; structuredContent: Record<string, unknown> };
    expect((await call("description", { action: "read" })).structuredContent).toMatchObject({ text: "Fix remote first.", rev: 1 });
    // 과거 기록에 남은 intel·issue_list 도구 호출과 intel 깨움 토큰은 계속 읽힌다.
    h.store.transcriptAppend("t1", { kind: "wake", reasons: ["intel:1"] });
    h.store.transcriptAppend("t1", { kind: "tool", name: "intel", summary: "since i_legacy", ok: true });
    expect(h.store.transcriptRead("t1").entries.slice(-2)).toMatchObject([
      { kind: "wake", reasons: ["intel:1"] },
      { kind: "tool", name: "intel", summary: "since i_legacy", ok: true },
    ]);
    const routine = (await call("routines", { action: "add", name: "Check merge", task: "Read the review", schedule: { kind: "every", minutes: 60 } })).structuredContent;
    expect(routine).toMatchObject({ enabled: true, name: "Check merge" });
    const routineId = routine.id as string;
    h.setAuthorized(false);
    expect((await h.route("commodore/routine-toggle", { commodoreId: "t1", routineId, enabled: false })).status).toBe(401);
    h.setAuthorized(true);
    expect((await h.route("commodore/routine-toggle", { commodoreId: "t1", routineId, enabled: false })).status).toBe(200);
    expect((await call("routines", { action: "update", routineId, enabled: true })).structuredContent).toMatchObject({ error: "routine_paused_by_person" });
    await call("routines", { action: "update", routineId, task: "Read the corrected review" });
    expect(createCommodoreStore({ dirOf: () => h.objectivesDir, emit: () => {} }).read("t1")?.routines).toMatchObject([{ enabled: false, pausedBy: "person" }]);
    await h.route("commodore/routine-toggle", { commodoreId: "t1", routineId, enabled: true });
    expect((await call("routines", { action: "update", routineId, enabled: false })).isError).toBe(false);
    expect((await call("routines", { action: "update", routineId, enabled: true })).isError).toBe(false);
    expect((await call("routines", { action: "add", name: "Check merge", task: "Duplicate", schedule: { kind: "every", minutes: 60 } })).structuredContent).toMatchObject({ error: "routine_name_taken" });
    expect((await call("routines", { action: "list" })).structuredContent).toMatchObject({ routines: [{ id: routineId, nextRunAt: expect.any(Number) }] });
    expect((await call("routines", { action: "remove", routineId, reason: "Finished" })).isError).toBe(false);
    expect(h.store.read("t1")?.routines).toEqual([]);

    // 하던 일 — 고쳐 적을 때 링크를 지키고, 화면이 여는 주소는 http(s)만 받는다. 끝내면 사라진다.
    const { errandId } = (await call("errand", { action: "save", title: "Merge the fix", next: "Wait for checks", link: "https://example.com/pull/1" })).structuredContent;
    expect((await call("errand", { action: "save", title: "Bad link", next: "Open", link: "javascript:alert(1)" })).isError).toBe(true);
    await call("errand", { action: "save", errandId, title: "Merge the fix", next: "Merge" });
    expect(createCommodoreStore({ dirOf: () => h.objectivesDir, emit: () => {} }).read("t1")?.errands).toEqual([{ id: errandId, title: "Merge the fix", next: "Merge", link: "https://example.com/pull/1" }]);
    expect((await call("errand", { action: "done", errandId })).structuredContent).toEqual({ errands: [] });
    expect((await call("errand", { action: "done", errandId })).structuredContent).toMatchObject({ error: "unknown_errand" });
    // 출처 위임은 콘솔이 턴에서 얻어 저장하고, 모델에는 보이지 않는다.
    const errandTool = createCommodoreTools({ commodoreId: "t1", theaterRoot: h.objectivesDir, store: h.store, turnMeta: () => ({ admiralDelegationId: "d1" }) }).find((tool) => tool.name === "errand")!;
    await errandTool.execute({ action: "save", title: "Merge it", next: "Wait" }, { cwd: h.objectivesDir });
    const origin = h.store.read("t1")!.errands![0]!;
    const { admiralDelegationId, ...withoutOrigin } = origin;
    expect(admiralDelegationId).toBe("d1");
    expect((await call("errand", { action: "list" })).structuredContent).toEqual({ errands: [{ id: origin.id, title: "Merge it", next: "Wait" }] });
    expect(errandNote([origin])).toBe(errandNote([withoutOrigin]));
    h.store.errandDone("t1", origin.id);

    // 새 출처는 보드에서 확인하고, 사라진 목표는 같은 항목에 저장된 근거만 유지한다.
    const save = { action: "save", branch: "quality", topic: "Console E2E", slug: "offline-keeps-sse", title: "Offline keeps SSE", description: "CDP offline leaves an open EventSource alive.", why: "A reconnect repro stayed connected.", how: "Fire onerror on a hooked EventSource." };
    const ref = "quality/Console E2E/offline-keeps-sse";
    expect((await call("memory", { ...save, sourceObjectiveIds: ["elsewhere"] })).structuredContent).toMatchObject({ error: "unknown_objective", objectiveId: "elsewhere" });
    expect((await call("memory", { ...save, sourceObjectiveIds: ["saved"] })).structuredContent).toMatchObject({ ref });
    sourceTitles.clear();
    const { sources } = (await call("memory", { action: "view", ref })).structuredContent;
    const sourceObjectiveIds = (sources as { objectiveId: string }[]).map((source) => source.objectiveId);
    const update = { action: "update", ref, sourceObjectiveIds };
    expect((await call("memory", { ...update, sourceObjectiveIds: [...sourceObjectiveIds, "new"] })).structuredContent).toMatchObject({ error: "unknown_objective", objectiveId: "new" });
    expect((await call("memory", update)).isError).toBe(false);
    expect((await call("memory", { action: "view", ref })).structuredContent.sources).toEqual([{ objectiveId: "saved", title: "Original title" }]);
    expect((await call("memory", { action: "list" })).structuredContent).toMatchObject({ entries: [{ ref: "quality/Console E2E/offline-keeps-sse" }] });

    // 턴 오류는 결말로 돌아오고 기록에 남는다; 폐기는 세션을 닫는다.
    stub.setScript(async () => { throw new Error("rate limit exceeded (429)"); });
    expect(await session.turn({ reasons: ["routine"] })).toMatchObject({ outcome: "error", error: "rate_limited" });
    expect(stub.sent[1]).toContain("Your fleet-memory index (");
    expect(stub.sent[1]).toContain("quality/Console E2E\noffline-keeps-sse\n");
    expect(stub.sent[1]).not.toContain("CDP offline leaves an open EventSource alive.");
    expect(h.store.transcriptRead("t1").entries.at(-1)).toMatchObject({ kind: "result", outcome: "error", error: "rate_limited" });
    // 최종 응답의 OpenUI 진단은 다음 모델 입력에 한 번만 싣고, 공개 기록·미리보기에는 남기지 않는다.
    const malformed = "```openui-lang\nnot a valid root\n```";
    const feedback = openUIFeedbackNote(malformed)!;
    expect(feedback).toBeTruthy();
    stub.setScript(async () => {
      stub.emit({ kind: "text", text: malformed });
      stub.emit({ kind: "tool-start", id: "openui-check", name: "Read", input: {} });
      stub.emit({ kind: "tool-end", id: "openui-check", isError: false });
      stub.emit({ kind: "text", text: "Done." });
      stub.emit({ kind: "result", isError: false, source: "message" });
    });
    await session.turn({ reasons: ["message"] });
    stub.setScript(async () => { stub.emit({ kind: "result", isError: false, source: "message" }); });
    expect(nextFeedback).toBe(feedback);
    await session.turn({ reasons: ["routine"], openUIFeedback: nextFeedback! });
    expect(nextFeedback).toBeNull();
    const feedbackInput = stub.sent.at(-1)!;
    expect(feedbackInput).toContain(feedback);
    const serializedFeedback = JSON.stringify(feedback).slice(1, -1);
    expect(JSON.stringify(h.store.transcriptRead("t1"))).not.toContain(serializedFeedback);
    expect(JSON.stringify(h.store.transcriptLast("t1"))).not.toContain(serializedFeedback);
    await session.turn({ reasons: ["routine"] });
    expect(stub.sent.at(-1)).not.toContain(feedback);
    await session.dispose();
    expect(stub.disposedCount()).toBe(1);
    await expect(session.turn({ reasons: ["routine"] })).rejects.toThrow("session_disposed");
  });

  it("answers an Admiral delegation only through the ledger the Admiral reads, never through the person's 1:1 view", async () => {
    const h = harness();
    const stub = agentStub();
    const live: CommodoreLiveEvent[] = [];
    const session = createCommodoreSession({
      commodoreId: "t1", cwd: h.objectivesDir, theaterLabel: "fleet-harness", theaterRoot: h.objectivesDir, agent: stub.agent, store: h.store,
      coordinates: { model: "opus" }, boardTools: [], onLive: (event) => live.push(event), now: () => 10_000,
    });
    const reply = (text: string, report?: Record<string, unknown>) => stub.setScript(async () => {
      stub.emit({ kind: "thinking", text: `Weighing: ${text}` });
      stub.emit({ kind: "text", text });
      if (report) {
        const send = stub.created[0]!.tools!.custom![0]!.tools.find((tool) => tool.name === "admiral_report")!;
        // 한 턴의 여러 보고 — 제독은 마지막을 읽고 대화에는 모두 남는다.
        await send.execute({ status: "working", summary: "Checking the deploy." }, { cwd: h.objectivesDir, toolCallId: "r0" });
        await send.execute(report, { cwd: h.objectivesDir, toolCallId: "r1" });
        stub.emit({ kind: "tool-start", id: "r1", name: "mcp__fleet-commodore__admiral_report", input: report });
        stub.emit({ kind: "tool-end", id: "r1", isError: false });
      }
      stub.emit({ kind: "result", isError: false, source: "message" });
    });
    h.store.transcriptAppend("t1", { kind: "message", text: "Hello" });
    reply("Hi there.");
    await session.turn({ reasons: ["message"], messages: ["Hello"] });
    // 보고한 위임과 보고하지 않은 위임 — 뒤의 것은 원장의 글이 제독 쪽 답 폴백의 근거다.
    const reported = h.store.transcriptAppend("t1", { kind: "message", text: "Check the deploy", admiralDelegationId: "d1" });
    reply("Deploy is green.", { status: "completed", summary: "Deploy is green." });
    await session.turn({ admiralDelegationId: "d1", reasons: ["message"], sentences: [], messages: ["Check the deploy"] });
    const unreported = h.store.transcriptAppend("t1", { kind: "message", text: "Any blockers?", admiralDelegationId: "d2" });
    reply("No blockers.");
    await session.turn({ admiralDelegationId: "d2", reasons: ["message"], sentences: [], messages: ["Any blockers?"] });

    // 지침은 시스템 프롬프트에 한 번 — 위임 턴은 표식과 위임 본문만 싣는다.
    expect(stub.created[0]!.systemPrompt).toContain(ADMIRAL_DELEGATION_MARK);
    expect(stub.created[0]!.systemPrompt).toContain("admiral_report");
    expect(stub.sent[1]).toContain(ADMIRAL_DELEGATION_MARK);
    expect(stub.sent[1]).toContain("Check the deploy");
    expect(stub.sent[1]).not.toContain("admiral_report");
    // 위임 요청은 사람의 말로 싣지 않는다 — 사람에게 1:1로 답하라는 신호가 되지 않게.
    expect(stub.sent[1]).not.toContain("The person's message");
    expect(stub.sent[0]).toContain("The person's message");
    expect(stub.sent[0]).not.toContain(ADMIRAL_DELEGATION_MARK);

    // 제독이 읽는 원장 — 보고, 보고가 없을 때의 글, 위임 추적이 쓰는 요청 단위 읽기가 그대로 남는다.
    expect(h.store.delegationEntries("t1", "d1", reported.seq)).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "text", text: "Deploy is green." }),
      expect.objectContaining({ kind: "result", outcome: "ok", delegationReport: { status: "completed", summary: "Deploy is green." } }),
    ]));
    const fallback = h.store.delegationEntries("t1", "d2", unreported.seq);
    expect(fallback).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "text", text: "No blockers." })]));
    expect(fallback.find((entry) => entry.kind === "result")).not.toHaveProperty("delegationReport");
    expect(h.store.transcriptRequest("t1", unreported.seq).map((entry) => entry.kind)).toEqual(["message", "text", "result"]);
    expect(h.store.transcriptRead("t1").entries.filter((entry) => "admiralDelegationId" in entry && entry.admiralDelegationId).length).toBeGreaterThan(0);

    // 사람의 1:1 기록·라이브·미리보기에는 위임 턴이 없고, 제독과 주고받은 줄로만 따로 간다. 생각은 어느 쪽에도 싣지 않는다.
    const page = (await h.route("commodore/transcript", { commodoreId: "t1" })).value as unknown as { entries: CommodoreTranscriptEntry[]; admiral: CommodoreAdmiralLine[] };
    expect(page.entries.map((entry) => entry.kind)).toEqual(["message", "wake", "text", "thinking", "result"]);
    expect(page.admiral.map(({ id, kind }) => `${id}:${kind}`)).toEqual(["d1:request", "d1:turn", "d1:said", "d1:reported", "d1:progress", "d1:end", "d2:request", "d2:turn", "d2:said", "d2:end"]);
    expect(page.admiral.slice(4, 6)).toMatchObject([{ text: "Checking the deploy." }, { outcome: "ok", reports: [{ text: "Deploy is green." }] }]);
    expect(JSON.stringify(page.admiral)).not.toContain("Weighing");
    expect(JSON.stringify(page.entries)).not.toMatch(/Check the deploy|Deploy is green|No blockers|Any blockers/);
    const screen = [...h.events, ...live.map((event) => ({ op: "live", commodoreId: "t1", theaterIds: [], live: event }) as const)]
      .map(commodoreScreenEvent).filter((event) => event !== null);
    expect(JSON.stringify(screen)).toContain("Hi there.");
    expect(screen.flatMap((event) => (event as CommodoreEvent).op === "admiral" ? [(event as Extract<CommodoreEvent, { op: "admiral" }>).line] : [])).toEqual(page.admiral);
    expect(JSON.stringify(screen.filter((event) => (event as CommodoreEvent).op !== "admiral"))).not.toMatch(/Check the deploy|Deploy is green|No blockers|Any blockers/);
    expect(h.store.transcriptLast("t1")).toMatchObject({ from: "commodore", text: "Hi there." });
    expect(h.store.transcriptLast("t1", "commodore")).toMatchObject({ text: "Hi there." });

    // CLI 원인으로 미전달된 위임은 바로 뒤의 CLI error 만 함께 읽고, 다음 턴의 무관한 error 는 섞지 않는다.
    const cliBlocked = h.store.transcriptAppend("t1", { kind: "message", text: "Blocked by auth", admiralDelegationId: "d3" });
    h.store.transcriptAppend("t1", { kind: "undelivered", seqs: [cliBlocked.seq] });
    h.store.transcriptAppend("t1", { kind: "error", code: "agent_signed_out", detail: "authentication-required" });
    h.store.transcriptAppend("t1", { kind: "wake", reasons: ["message"] });
    h.store.transcriptAppend("t1", { kind: "error", code: "agent_cli_unavailable", detail: "later unrelated" });
    expect(h.store.delegationEntries("t1", "d3", cliBlocked.seq).map((entry) =>
      entry.kind === "error" ? `error:${entry.code}` : entry.kind)).toEqual(["undelivered", "error:agent_signed_out"]);

    await session.dispose();
  });

  it("keeps the person's page size and hands over the exchange that belongs to the same stretch", async () => {
    const h = harness();
    const append = (entry: Parameters<typeof h.store.transcriptAppend>[1]) => h.store.transcriptAppend("t1", entry);
    const read = async (before?: number) => (await h.route("commodore/transcript", { commodoreId: "t1", limit: 2, ...(before ? { before } : {}) })).value as unknown as
      { entries: CommodoreTranscriptEntry[]; admiral: CommodoreAdmiralLine[]; hasMore: boolean };
    append({ kind: "message", text: "one" });
    append({ kind: "message", text: "Long job", admiralDelegationId: "d1" });
    append({ kind: "message", text: "two" });
    append({ kind: "wake", reasons: ["message"], admiralDelegationId: "d1" });
    for (let i = 0; i < 300; i += 1) append({ kind: "tool", name: i % 3 ? "Read" : "Bash", summary: "private", ok: true, admiralDelegationId: "d1" });
    append({ kind: "tool", name: "admiral_report", ok: true, admiralDelegationId: "d1" });
    append({ kind: "result", outcome: "error", error: "rate_limited", admiralDelegationId: "d1" });
    append({ kind: "error", code: "rate_limited", admiralDelegationId: "d1" });
    append({ kind: "message", text: "three" });
    append({ kind: "admiral-question", queryId: "q1", text: "How many?" });
    append({ kind: "admiral-answer", queryId: "q1", text: "Two.", tools: ["Grep", "commodores"] });

    // 도구 300줄이 끼어도 사람의 말은 그대로 두 줄이 오고, 위임의 실패는 사람의 대화에 오류로 서지 않는다.
    const latest = await read();
    expect(latest.entries).toMatchObject([{ text: "two" }, { text: "three" }]);
    expect(latest.hasMore).toBe(true);
    expect(latest.admiral).toMatchObject([
      { id: "d1", kind: "request", text: "Long job", earlier: true },
      { id: "d1", kind: "turn" },
      { id: "d1", kind: "steps", counts: { run: 100, read: 200 } },
      { id: "d1", kind: "reported" },
      { id: "d1", kind: "end", outcome: "error", error: "rate_limited", reports: [] },
      { id: "d1", kind: "failed", error: "rate_limited" },
      { id: "q1", kind: "request", question: true, text: "How many?" },
      { id: "q1", kind: "end", outcome: "ok", counts: { read: 1 }, reports: [{ text: "Two." }] },
    ]);
    expect(JSON.stringify(latest.admiral)).not.toContain("private");
    const older = await read(latest.entries[0]!.seq);
    expect(older.entries).toMatchObject([{ text: "one" }]);
    expect(older.admiral).toMatchObject([{ id: "d1", kind: "request", text: "Long job" }]);
    expect(older.admiral[0]).not.toHaveProperty("earlier");
  });

  it("binds only declared wake reports to individual live and stored text blocks", async () => {
    const h = harness();
    const stub = agentStub();
    const live: { text: string; report?: unknown }[] = [];
    const a = { id: "o1", title: "Retry policy" };
    const b = { id: "o2", title: "Link audit" };
    const session = createCommodoreSession({
      commodoreId: "t1", cwd: h.objectivesDir, theaterLabel: "t", theaterRoot: h.objectivesDir, agent: stub.agent, store: h.store,
      coordinates: { model: "opus[1m]" }, boardTools: [],
      objective: (id) => {
        if (id === "unavailable") throw new Error("board unavailable");
        return [a, b, { id: "other", title: "Not in scope" }].find((item) => item.id === id) ?? null;
      },
      onLive: (event) => { if (event.kind === "text-delta") live.push(event); },
    });
    const wake = { reasons: ["review:4"], scope: { woke: [a.id, b.id, "gone", "unavailable"].map((id) => ({ id, codes: ["review"] })) } };
    const text = (text: string) => stub.emit({ kind: "text", text });
    const tool = () => {
      stub.emit({ kind: "tool-start", id: "read", name: "Read", input: {} });
      stub.emit({ kind: "tool-end", id: "read", isError: false });
    };
    stub.setScript(async () => {
      text("[[rep"); text("ort:o2,o1,o2]]\r"); text("\n**First** ");
      b.title = "Renamed";
      text("report"); tool();
      text("["); text("details](url)"); tool();
      text("[[report:o1,other]]\noutside"); tool();
      text("[[report:o1,gone]]\nmissing"); tool();
      text("[[report:unavailable]]\nlookup failed"); tool();
      text("[[report:" + "x".repeat(10_000)); text("]]\noversized"); tool();
      text("[[report:o2]]\nSecond");
      stub.emit({ kind: "result", isError: false, source: "message" });
    });
    await session.turn(wake);
    expect(stub.sent[0]).toContain("[[report:");
    const entries = h.store.transcriptRead("t1").entries.filter((entry) => entry.kind === "text");
    expect(entries.map((entry) => entry.text)).toEqual(["**First** report", "[details](url)", "outside", "missing", "lookup failed", "oversized", "Second"]);
    const first = entries[0]!.report;
    expect(first).toEqual({ blockId: expect.any(String), objectives: [{ id: b.id, title: "Link audit" }, a] });
    expect(entries.slice(1, -1).every((entry) => !entry.report)).toBe(true);
    expect(entries.at(-1)!.report?.objectives).toEqual([b]);
    expect(entries.at(-1)!.report?.blockId).not.toBe(first!.blockId);
    expect(live.map(({ text }) => text).join("")).toBe(entries.map((entry) => entry.text).join(""));
    expect(live.slice(0, 2).map((event) => event.report)).toEqual([first, first]);
    expect(live.slice(2, -1).every((event) => !event.report)).toBe(true);
    expect(live.at(-1)!.report).toEqual(entries.at(-1)!.report);
    expect(h.store.transcriptLast("t1", "commodore")?.text).toBe("Second");

    stub.setScript(async () => { text("[[report:o1"); stub.emit({ kind: "cancelled" }); });
    await session.turn(wake);
    stub.setScript(async () => { text("[[report:o1"); stub.emit({ kind: "input-started", id: "person" }); text("]]\nAfter interruption"); throw new Error("interrupted"); });
    await session.turn(wake);
    expect(live.at(-1)).toMatchObject({ text: "After interruption" });
    expect(live.at(-1)).not.toHaveProperty("report");
    expect(h.store.transcriptLast("t1", "commodore")?.text).toBe("After interruption");
    expect(JSON.stringify([live, h.events])).not.toContain("[[report:");

    // 사람이 끼어들 때 이전 표식이 완성되지 않아도 새 글의 첫 줄을 삼키지 않는다.
    stub.setScript(async () => {
      text("[[report:o"); stub.emit({ kind: "input-started", id: "person" });
      text("[New](url) body"); stub.emit({ kind: "result", isError: false, source: "message" });
    });
    await session.turn(wake);
    expect(live.at(-1)?.text).toBe("[New](url) body");
    expect(live.at(-1)).not.toHaveProperty("report");
    stub.setScript(async () => { text("[[report:o1]]\nLiteral"); stub.emit({ kind: "result", isError: false, source: "message" }); });
    await session.turn({ ...wake, hasNonObjectiveWake: true, reasons: ["review:4", "routine"] });
    expect(stub.sent.at(-1)).not.toContain("[[report:");
    expect(live.at(-1)?.text).toBe("Literal");
    expect(live.at(-1)).not.toHaveProperty("report");
    expect(h.store.transcriptLast("t1", "commodore")?.text).toBe("Literal");
    await session.dispose();
  });

  it("strips report markers across mid-block splits, inline/human/mixed turns, and arbitrary chunks while preserving code examples and links", async () => {
    const a = { id: "o1", title: "Retry policy" };
    const b = { id: "o2", title: "Link audit" };
    const wake = { reasons: ["review:2"], scope: { woke: [a.id, b.id].map((id) => ({ id, codes: ["review"] })) } };

    const runScenario = async (chunkMode: "whole" | "char") => {
      const h = harness();
      const stub = agentStub();
      const live: { text: string; report?: CommodoreReport; source?: string; turnId?: string }[] = [];
      const session = createCommodoreSession({
        commodoreId: "t1", cwd: h.objectivesDir, theaterLabel: "t", theaterRoot: h.objectivesDir, agent: stub.agent, store: h.store,
        coordinates: { model: "opus[1m]" }, boardTools: [],
        objective: (id) => [a, b, { id: "other", title: "Not in scope" }].find((item) => item.id === id) ?? null,
        onLive: (event) => { if (event.kind === "text-delta") live.push(event); },
      });
      const emitText = (payload: string) => {
        if (chunkMode === "whole") { stub.emit({ kind: "text", text: payload }); return; }
        for (const ch of payload) stub.emit({ kind: "text", text: ch });
      };

      // 1. 순수 wake 턴: 선행 요약 + 복수 독립행 보고 분할(선행 빈 줄 정리) + 범위 외 표식 문단 구분 보존 + 코드 예시 보존
      stub.setScript(async () => {
        emitText("전체 현황 공유할게.\n\n[[report:o1]]\n\n첫째 완료! `[[report:o1]]` 예시와 `` `[[report:o2]]` ``\n\n[[report:other]]\n범위 외는 분할 없이 문단만 유지해.\n\n```md\n[[report:o2]]\n코드 블록 안 표식\n```\n\n[[report:o2]]\n둘째 완료! [PR #3243](https://example.com/pr/3243)\n\n[[report:o1]]");
        stub.emit({ kind: "result", isError: false, source: "message" });
      });
      await session.turn(wake);

      // 2. 본문 없는 보고 표식 뒤 도구 호출 + 연속 무효 표식은 빈 말풍선·잔류 report를 남기지 않는다.
      stub.setScript(async () => {
        emitText("[[report:o1]]\n");
        stub.emit({ kind: "tool-start", id: "r1", name: "Read", input: {} });
        stub.emit({ kind: "tool-end", id: "r1", isError: false });
        emitText("[[report:o1]]\n[[report:other]]\n일반 답변이야.");
        stub.emit({ kind: "result", isError: false, source: "message" });
      });
      await session.turn(wake);

      // 3. 인라인 표식(행 시작·문장 중간)·한 줄 3백틱 인라인 코드·4백틱 중첩 펜스·틸드 펜스·미닫힘 백틱 뒤 문단 표식
      stub.setScript(async () => {
        emitText("[[report:o1]] 행 시작 인라인과 먼저 했고 [[report:o2]] 끝냈어.\n```[[report:o1]]``` [[report:o2]]\n````md\n```\n[[report:o1]]\n```\n````\n~~~\n[[report:o1]]\n~~~\n실수로 ` 백틱이 열림\n\n[[report:o1]]\n다음 문단 보고");
        stub.emit({ kind: "result", isError: false, source: "message" });
      });
      await session.turn(wake);

      // 4. 일반 human 턴(이전 대화 이력 모방) — 표식 제거·미연결, 프롬프트에 [[report: 미포함
      stub.setScript(async () => {
        emitText("좋아! B안으로 확정!\n\n[[report:o1]] 그리고 플러그인 개편도 완료했지롱!\n\n[PR #3243](https://example.com/pr/3243) canary 병합 완료!");
        stub.emit({ kind: "result", isError: false, source: "message" });
      });
      await session.turn({ reasons: ["message"], source: "human", messages: ["B안으로 가자"] });
      expect(stub.sent.at(-1)).not.toContain("[[report:");

      const stored = h.store.transcriptRead("t1").entries.filter((entry): entry is Extract<CommodoreTranscriptEntry, { kind: "text" }> => entry.kind === "text");
      // 라이브 델타를 스트림 경계(blockId·source·turnId) 기준으로 합친 결과가 확정 저장본과 블록·바이트 단위로 일치해야 한다.
      const liveGrouped: { text: string; objectiveIds: string[] | undefined; key: string }[] = [];
      for (const delta of live) {
        const key = `${delta.turnId ?? ""}\0${delta.source ?? ""}\0${delta.report?.blockId ?? ""}`;
        const last = liveGrouped.at(-1);
        if (last && last.key === key) {
          last.text += delta.text;
        } else {
          liveGrouped.push({ text: delta.text, objectiveIds: delta.report?.objectives.map((o) => o.id), key });
        }
      }
      await session.dispose();
      return {
        stored: stored.map((entry) => ({ text: entry.text, objectiveIds: entry.report?.objectives.map((o) => o.id) })),
        liveBlocks: liveGrouped.map(({ text, objectiveIds }) => ({ text, objectiveIds })),
      };
    };

    const whole = await runScenario("whole");
    const byChar = await runScenario("char");

    expect(whole.stored).toEqual([
      { text: "전체 현황 공유할게.", objectiveIds: undefined },
      { text: "첫째 완료! `[[report:o1]]` 예시와 `` `[[report:o2]]` ``\n\n범위 외는 분할 없이 문단만 유지해.\n\n```md\n[[report:o2]]\n코드 블록 안 표식\n```", objectiveIds: ["o1"] },
      { text: "둘째 완료! [PR #3243](https://example.com/pr/3243)", objectiveIds: ["o2"] },
      { text: "일반 답변이야.", objectiveIds: undefined },
      { text: "행 시작 인라인과 먼저 했고 끝냈어.\n```[[report:o1]]``` \n````md\n```\n[[report:o1]]\n```\n````\n~~~\n[[report:o1]]\n~~~\n실수로 ` 백틱이 열림", objectiveIds: undefined },
      { text: "다음 문단 보고", objectiveIds: ["o1"] },
      { text: "좋아! B안으로 확정!\n\n그리고 플러그인 개편도 완료했지롱!\n\n[PR #3243](https://example.com/pr/3243) canary 병합 완료!", objectiveIds: undefined },
    ]);
    expect(whole.liveBlocks).toEqual(whole.stored);
    expect(byChar.stored).toEqual(whole.stored);
    expect(byChar.liveBlocks).toEqual(whole.stored);
  });

  it("attaches archived objectives from archive/remove to live and confirmed replies while preserving deletions, failures, and explicit reports", async () => {
    const h = harness();
    const stub = agentStub();
    const live: { text: string; report?: unknown }[] = [];
    const objectives = new Map<string, { readonly id: string; readonly title: string }>([
      ["o1", { id: "o1", title: "agy 구성원 기동 방식" }],
      ["o2", { id: "o2", title: "플로우 이름과 글리프" }],
      ["o3", { id: "o3", title: "삭제 전용 목표" }],
      ["o4", { id: "o4", title: "보고 대상 목표" }],
    ]);
    let nextResult: Record<string, unknown> = {};
    let nextIsError = false;
    const manageTool = {
      ...defineConsoleTool({
        name: "console_objective_manage",
        description: "manage",
        actions: {
          archive: { kind: "write", input: z.object({ objectiveIds: z.array(z.string()), reason: z.string().optional() }) },
          remove: { kind: "write", input: z.object({ objectiveIds: z.array(z.string()), reason: z.string().optional() }) },
        },
      }).plugin({
        execute: async (args) => {
          const deleted = Array.isArray(nextResult.deleted) ? nextResult.deleted as string[] : [];
          for (const id of deleted) objectives.delete(id);
          return {
            content: [{ type: "text", text: JSON.stringify(nextResult) }],
            structuredContent: nextResult,
            ...(nextIsError ? { isError: true } : {}),
            ...(args ? {} : {}),
          };
        },
      }),
      name: "objective_manage",
    };
    const session = createCommodoreSession({
      commodoreId: "t1", cwd: h.objectivesDir, theaterLabel: "t", theaterRoot: h.objectivesDir, agent: stub.agent, store: h.store,
      coordinates: { model: "opus[1m]" }, boardTools: [manageTool],
      objective: (id) => objectives.get(id) ?? null,
      onLive: (event) => { if (event.kind === "text-delta") live.push(event); },
    });
    const runManage = async (callId: string, input: { action: "archive" | "remove"; objectiveIds: string[]; reason?: string }, result: Record<string, unknown>, isError = false) => {
      nextResult = result;
      nextIsError = isError;
      const tool = stub.created[0]!.tools!.custom![0]!.tools.find((item) => item.name === "objective_manage")!;
      await tool.execute(input, { cwd: h.objectivesDir, toolCallId: callId });
      stub.emit({ kind: "tool-start", id: callId, name: "mcp__fleet-commodore__objective_manage", input });
      stub.emit({ kind: "tool-end", id: callId, isError });
    };

    // 1. 단건 remove(실제 보관) + 복수 호출 보관 누적 -> live와 확정 text가 같은 report blockId·목록을 공유하고 소비 후 초기화한다.
    stub.setScript(async () => {
      await runManage("c1", { action: "remove", objectiveIds: ["o1"] }, { ok: true, removed: ["o1"], archived: ["o1"], deleted: [] });
      await runManage("c2", { action: "archive", objectiveIds: ["o2", "o1"] }, { ok: true, removed: ["o2", "o1"], archived: ["o2", "o1"], deleted: [] });
      stub.emit({ kind: "text", text: "폐기했어! " });
      stub.emit({ kind: "text", text: "두 목표 모두 보관해뒀어." });
      stub.emit({ kind: "tool-start", id: "r1", name: "Read", input: {} });
      stub.emit({ kind: "tool-end", id: "r1", isError: false });
      stub.emit({ kind: "text", text: "추가 확인 완료." });
      stub.emit({ kind: "result", isError: false, source: "message" });
    });
    await session.turn({ reasons: ["message"], messages: ["정리해줘"] });
    const turn1 = h.store.transcriptRead("t1").entries;
    const t1Tools = turn1.filter((entry) => entry.kind === "tool" && entry.name === "objective_manage");
    const t1Texts = turn1.filter((entry) => entry.kind === "text");
    expect(t1Tools[0]).toMatchObject({ action: "remove", ok: true, objectiveId: "o1", title: "agy 구성원 기동 방식", archived: [{ id: "o1", title: "agy 구성원 기동 방식" }] });
    expect(t1Tools[0]).not.toHaveProperty("deletedCount");
    expect(t1Tools[1]).toMatchObject({ action: "archive", ok: true, archived: [{ id: "o2", title: "플로우 이름과 글리프" }, { id: "o1", title: "agy 구성원 기동 방식" }] });
    expect(t1Texts[0]!.report).toEqual({
      blockId: expect.any(String),
      objectives: [
        { id: "o1", title: "agy 구성원 기동 방식", state: "archive" },
        { id: "o2", title: "플로우 이름과 글리프", state: "archive" },
      ],
    });
    expect(live.slice(0, 2).map((event) => event.report)).toEqual([t1Texts[0]!.report, t1Texts[0]!.report]);
    // 소비 뒤 같은 턴의 다음 텍스트에는 중복 부착하지 않는다.
    expect(t1Texts[1]!.report).toBeUndefined();

    // 2. 혼합 remove(일부 보관 + 일부 삭제) & 실패 호출 -> 보관 건만 report에 연결, 삭제 건은 deletedCount·제목 보존, 실패는 무시.
    const liveBefore2 = live.length;
    stub.setScript(async () => {
      await runManage("c3", { action: "remove", objectiveIds: ["o1", "o3"] }, { ok: true, removed: ["o1", "o3"], archived: ["o1"], deleted: ["o3"] });
      await runManage("c4", { action: "archive", objectiveIds: ["o2"] }, { error: "tidy_refused" }, true);
      stub.emit({ kind: "text", text: "일부 보관하고 일부 삭제했어." });
      stub.emit({ kind: "result", isError: false, source: "message" });
    });
    await session.turn({ reasons: ["message"], messages: ["혼합 정리"] });
    const after2 = h.store.transcriptRead("t1").entries.slice(turn1.length);
    const mixedTool = after2.find((entry) => entry.kind === "tool" && entry.action === "remove");
    const failedTool = after2.find((entry) => entry.kind === "tool" && entry.ok === false);
    const mixedText = after2.find((entry) => entry.kind === "text");
    expect(mixedTool).toMatchObject({ objectiveId: "o3", title: "삭제 전용 목표", archived: [{ id: "o1", title: "agy 구성원 기동 방식" }], deletedCount: 1 });
    expect(failedTool).toMatchObject({ action: "archive", ok: false, error: "tidy_refused" });
    expect(failedTool).not.toHaveProperty("archived");
    expect(mixedText!.report?.objectives).toEqual([{ id: "o1", title: "agy 구성원 기동 방식", state: "archive" }]);
    expect(live[liveBefore2]!.report).toEqual(mixedText!.report);

    // 3. 실제 삭제만 된 건 -> report를 붙이지 않는다.
    objectives.set("o5", { id: "o5", title: "순수 삭제 목표" });
    const countBefore3 = h.store.transcriptRead("t1").entries.length;
    stub.setScript(async () => {
      await runManage("c5", { action: "remove", objectiveIds: ["o5"] }, { ok: true, removed: ["o5"], archived: [], deleted: ["o5"] });
      stub.emit({ kind: "text", text: "삭제 완료." });
      stub.emit({ kind: "result", isError: false, source: "message" });
    });
    await session.turn({ reasons: ["message"], messages: ["삭제"] });
    const after3 = h.store.transcriptRead("t1").entries.slice(countBefore3);
    expect(after3.find((entry) => entry.kind === "tool")).toMatchObject({ action: "remove", objectiveId: "o5", title: "순수 삭제 목표", deletedCount: 1 });
    expect(after3.find((entry) => entry.kind === "tool")).not.toHaveProperty("archived");
    expect(after3.find((entry) => entry.kind === "text")?.report).toBeUndefined();

    // 4. [[report:...]]가 있는 깨움 턴과 결합 -> 기존 보고 대상과 보관 대상을 중복 없이 한 blockId로 합친다.
    const countBefore4 = h.store.transcriptRead("t1").entries.length;
    const liveBefore4 = live.length;
    stub.setScript(async () => {
      await runManage("c6", { action: "archive", objectiveIds: ["o4", "o1"] }, { ok: true, removed: ["o4", "o1"], archived: ["o4", "o1"], deleted: [] });
      stub.emit({ kind: "text", text: "[[report:o4]]\n보고하고 보관까지 마쳤어." });
      stub.emit({ kind: "result", isError: false, source: "message" });
    });
    await session.turn({ reasons: ["review:1"], scope: { woke: [{ id: "o4", codes: ["review"] }] } });
    const after4 = h.store.transcriptRead("t1").entries.slice(countBefore4);
    const combinedText = after4.find((entry) => entry.kind === "text");
    expect(combinedText?.text).toBe("보고하고 보관까지 마쳤어.");
    expect(combinedText?.report?.objectives).toEqual([
      { id: "o4", title: "보고 대상 목표", state: "archive" },
      { id: "o1", title: "agy 구성원 기동 방식", state: "archive" },
    ]);
    expect(live[liveBefore4]!.report).toEqual(combinedText!.report);

    // 5. 보관 직후 텍스트 없이 끝난 턴 -> 다음 턴의 응답으로 pending 보관 대상이 새지 않는다.
    const countBefore5 = h.store.transcriptRead("t1").entries.length;
    stub.setScript(async () => {
      await runManage("c7", { action: "archive", objectiveIds: ["o2"] }, { ok: true, removed: ["o2"], archived: ["o2"], deleted: [] });
      stub.emit({ kind: "result", isError: false, source: "message" });
    });
    await session.turn({ reasons: ["message"], messages: ["조용히 보관"] });
    stub.setScript(async () => {
      stub.emit({ kind: "text", text: "다음 턴 일반 응답." });
      stub.emit({ kind: "result", isError: false, source: "message" });
    });
    await session.turn({ reasons: ["message"], messages: ["안녕"] });
    const after5 = h.store.transcriptRead("t1").entries.slice(countBefore5);
    expect(after5.find((entry) => entry.kind === "text")?.report).toBeUndefined();
    await session.dispose();
  });

  it("attaches deterministic add/plan/commence board outcomes to live and stored replies without leaking failures, duplicates, or across turns", async () => {
    const h = harness();
    const stub = agentStub();
    const live: { text: string; report?: unknown }[] = [];
    const objectives = new Map<string, { readonly id: string; readonly title: string }>([
      ["o-existing", { id: "o-existing", title: "기존 보고 목표" }],
      ["o-fail-only", { id: "o-fail-only", title: "단독 개시 실패 목표" }],
      ["o-steer", { id: "o-steer", title: "스티어링 목표" }],
      ["o-edit-only", { id: "o-edit-only", title: "편집 단독 목표" }],
      ["o-edit-then-steer", { id: "o-edit-then-steer", title: "편집 후 스티어 목표" }],
      ["o-done", { id: "o-done", title: "완료 목표" }],
      ["o-restore-1", { id: "o-restore-1", title: "복원 목표 1" }],
      ["o-restore-2", { id: "o-restore-2", title: "복원 목표 2" }],
      ["o-merge-src", { id: "o-merge-src", title: "병합 원본 목표" }],
      ["o-merge-into", { id: "o-merge-into", title: "병합 대상 목표" }],
    ]);
    let nextRunResult: Record<string, unknown> = {};
    let nextRunIsError = false;
    let nextManageResult: Record<string, unknown> = {};
    let nextManageIsError = false;
    let nextReviewResult: Record<string, unknown> = {};
    let nextReviewIsError = false;
    const runTool = {
      ...defineConsoleTool({
        name: "console_objective_run",
        description: "run",
        actions: {
          add: { kind: "write", input: z.object({ title: z.string(), note: z.string().optional() }) },
          plan: { kind: "write", input: z.object({ objectiveId: z.string(), context: z.string().optional() }) },
          commence: { kind: "write", input: z.object({ objectiveId: z.string(), context: z.string().optional() }) },
          steer: { kind: "write", input: z.object({ objectiveId: z.string(), context: z.string().optional() }) },
          stop: { kind: "write", input: z.object({ objectiveId: z.string() }) },
        },
      }).plugin({
        execute: async (args) => {
          const call = args as { action?: string; title?: string };
          if (!nextRunIsError && call.action === "add" && typeof nextRunResult.objectiveId === "string") {
            const storedTitle = (nextRunResult.stored as { title?: string } | undefined)?.title ?? call.title ?? "";
            objectives.set(nextRunResult.objectiveId, { id: nextRunResult.objectiveId, title: storedTitle });
          }
          return {
            content: [{ type: "text", text: JSON.stringify(nextRunResult) }],
            structuredContent: nextRunResult,
            ...(nextRunIsError ? { isError: true } : {}),
          };
        },
      }),
      name: "objective_run",
    };
    const manageTool = {
      ...defineConsoleTool({
        name: "console_objective_manage",
        description: "manage",
        actions: {
          remove: { kind: "write", input: z.object({ objectiveIds: z.array(z.string()) }) },
          edit: { kind: "write", input: z.object({ objectiveId: z.string(), title: z.string().optional() }) },
          edit_title: { kind: "write", input: z.object({ objectiveId: z.string(), title: z.string() }) },
          restore: { kind: "write", input: z.object({ objectiveIds: z.array(z.string()) }) },
          merge: { kind: "write", input: z.object({ into: z.string(), from: z.array(z.string()) }) },
        },
      }).plugin({
        execute: async (args) => {
          const call = args as { action?: string; objectiveId?: string; title?: string };
          if (!nextManageIsError && (call.action === "edit" || call.action === "edit_title") && call.objectiveId && call.title) {
            objectives.set(call.objectiveId, { id: call.objectiveId, title: call.title });
          }
          const deleted = Array.isArray(nextManageResult.deleted) ? nextManageResult.deleted as string[] : [];
          for (const id of deleted) objectives.delete(id);
          return {
            content: [{ type: "text", text: JSON.stringify(nextManageResult) }],
            structuredContent: nextManageResult,
            ...(nextManageIsError ? { isError: true } : {}),
          };
        },
      }),
      name: "objective_manage",
    };
    const reviewTool = {
      ...defineConsoleTool({
        name: "console_objective_review",
        description: "review",
        actions: {
          criteria_approve: { kind: "write", input: z.object({ objectiveId: z.string() }) },
          complete: { kind: "write", input: z.object({ objectiveId: z.string() }) },
          decision_update: { kind: "write", input: z.object({ objectiveId: z.string(), why: z.string().optional() }) },
        },
      }).plugin({
        execute: async () => ({
          content: [{ type: "text", text: JSON.stringify(nextReviewResult) }],
          structuredContent: nextReviewResult,
          ...(nextReviewIsError ? { isError: true } : {}),
        }),
      }),
      name: "objective_review",
    };
    const session = createCommodoreSession({
      commodoreId: "t1", cwd: h.objectivesDir, theaterLabel: "t", theaterRoot: h.objectivesDir, agent: stub.agent, store: h.store,
      coordinates: { model: "opus[1m]" }, boardTools: [runTool, manageTool, reviewTool],
      objective: (id) => objectives.get(id) ?? null,
      onLive: (event) => { if (event.kind === "text-delta") live.push(event); },
    });
    const runBoard = async (
      callId: string,
      input: { action: "add" | "plan" | "commence" | "steer" | "stop"; title?: string; objectiveId?: string },
      result: Record<string, unknown>,
      opts: { isError?: boolean; eventIsError?: boolean; executeCallId?: string } = {},
    ) => {
      nextRunResult = result;
      nextRunIsError = opts.isError ?? false;
      const tool = stub.created[0]!.tools!.custom![0]!.tools.find((item) => item.name === "objective_run")!;
      await tool.execute(input, { cwd: h.objectivesDir, toolCallId: opts.executeCallId ?? callId });
      stub.emit({ kind: "tool-start", id: callId, name: "mcp__fleet-commodore__objective_run", input });
      stub.emit({ kind: "tool-end", id: callId, isError: opts.eventIsError ?? opts.isError ?? false });
    };
    const runManage = async (
      callId: string,
      input: Record<string, unknown>,
      result: Record<string, unknown>,
      isError = false,
    ) => {
      nextManageResult = result;
      nextManageIsError = isError;
      const tool = stub.created[0]!.tools!.custom![0]!.tools.find((item) => item.name === "objective_manage")!;
      await tool.execute(input, { cwd: h.objectivesDir, toolCallId: callId });
      stub.emit({ kind: "tool-start", id: callId, name: "mcp__fleet-commodore__objective_manage", input });
      stub.emit({ kind: "tool-end", id: callId, isError });
    };
    const runReview = async (
      callId: string,
      input: { action: "criteria_approve" | "complete" | "decision_update"; objectiveId: string; why?: string },
      result: Record<string, unknown>,
      isError = false,
    ) => {
      nextReviewResult = result;
      nextReviewIsError = isError;
      const tool = stub.created[0]!.tools!.custom![0]!.tools.find((item) => item.name === "objective_review")!;
      await tool.execute(input, { cwd: h.objectivesDir, toolCallId: callId });
      stub.emit({ kind: "tool-start", id: callId, name: "mcp__fleet-commodore__objective_review", input });
      stub.emit({ kind: "tool-end", id: callId, isError });
    };
    const runRemove = async (callId: string, objectiveIds: string[], result: Record<string, unknown>, isError = false) => {
      await runManage(callId, { action: "remove", objectiveIds }, result, isError);
    };

    // 1. 여러 목표 동시 처리 + 호출 id 불일치(served MCP FIFO) + 시작 실패가 성공으로 보이지 않음 + 같은 턴 삭제는 링크 제외
    stub.setScript(async () => {
      await runBoard("c1", { action: "add", title: "이미지 뷰어 통합" }, { ok: true, objectiveId: "o1", stored: { title: "이미지 뷰어 통합" } }, { executeCallId: "srv-1" });
      await runBoard("c2", { action: "commence", objectiveId: "o1" }, { ok: true, objectiveId: "o1" }, { executeCallId: "srv-2" });
      await runBoard("c3", { action: "add", title: "시작 실패 목표" }, { ok: true, objectiveId: "o2", stored: { title: "시작 실패 목표" } });
      // tool-end가 isError: false여도 보드 도구 결과가 실패(isError/error)이면 절대 started로 승격하지 않는다.
      await runBoard("c4", { action: "commence", objectiveId: "o2" }, { error: "launch_failed" }, { isError: true, eventIsError: false });
      await runBoard("c5", { action: "add", title: "구상 시작 목표" }, { ok: true, objectiveId: "o3", stored: { title: "구상 시작 목표" } });
      await runBoard("c6", { action: "plan", objectiveId: "o3" }, { ok: true, objectiveId: "o3" });
      await runBoard("c7", { action: "add", title: "즉시 삭제 목표" }, { ok: true, objectiveId: "o4", stored: { title: "즉시 삭제 목표" } });
      await runRemove("c8", ["o4"], { ok: true, removed: ["o4"], archived: [], deleted: ["o4"] });
      await runBoard("c9", { action: "commence", objectiveId: "o-fail-only" }, { error: "objective_busy" }, { isError: true });
      stub.emit({ kind: "text", text: "통합 작업 시작했고 " });
      stub.emit({ kind: "text", text: "나머지도 정리했어!" });
      stub.emit({ kind: "tool-start", id: "r1", name: "Read", input: {} });
      stub.emit({ kind: "tool-end", id: "r1", isError: false });
      stub.emit({ kind: "text", text: "후속 메모야." });
      stub.emit({ kind: "result", isError: false, source: "message" });
    });
    await session.turn({ reasons: ["message"], messages: ["목표 올려서 시작해줘"] });
    const turn1 = h.store.transcriptRead("t1").entries;
    const t1Texts = turn1.filter((entry) => entry.kind === "text");
    expect(t1Texts[0]!.report).toEqual({
      blockId: expect.any(String),
      objectives: [
        { id: "o1", title: "이미지 뷰어 통합", state: "started" },
        { id: "o2", title: "시작 실패 목표", state: "added" },
        { id: "o3", title: "구상 시작 목표", state: "planning" },
      ],
    });
    expect(live.slice(0, 2).map((event) => event.report)).toEqual([t1Texts[0]!.report, t1Texts[0]!.report]);
    // 소비 후 같은 턴의 다음 텍스트에는 중복 연결하지 않는다.
    expect(t1Texts[1]!.report).toBeUndefined();
    // 디스크에서 새로 읽어(다시 열기)도 동일한 report·state가 그대로 복원된다.
    const reopenedStore = createCommodoreStore({ dirOf: (theaterId) => (theaterId === "t1" ? h.objectivesDir : null), emit: () => undefined });
    expect(reopenedStore.transcriptRead("t1").entries.find((entry) => entry.seq === t1Texts[0]!.seq)).toMatchObject({
      kind: "text",
      report: t1Texts[0]!.report,
    });

    // 2. 기존 [[report:...]] 깨움 보고와 중복 결합 -> 같은 목표는 1개로 병합해 started 반영, 실패한 개시는 상태 미부여
    const countBefore2 = turn1.length;
    const liveBefore2 = live.length;
    stub.setScript(async () => {
      await runBoard("c10", { action: "commence", objectiveId: "o-existing" }, { ok: true, objectiveId: "o-existing" });
      await runBoard("c11", { action: "add", title: "추가만 한 후속" }, { ok: true, objectiveId: "o5", stored: { title: "추가만 한 후속" } });
      await runBoard("c12", { action: "commence", objectiveId: "o-fail-only" }, { error: "criteria_pending" }, { isError: true });
      stub.emit({ kind: "text", text: "[[report:o-existing,o-fail-only]]\n기존 목표 시작하고 후속도 추가했어." });
      stub.emit({ kind: "result", isError: false, source: "message" });
    });
    await session.turn({
      reasons: ["planned:2"],
      scope: { woke: [{ id: "o-existing", codes: ["planned"] }, { id: "o-fail-only", codes: ["planned"] }] },
    });
    const after2 = h.store.transcriptRead("t1").entries.slice(countBefore2);
    const wakeText = after2.find((entry) => entry.kind === "text");
    expect(wakeText?.text).toBe("기존 목표 시작하고 후속도 추가했어.");
    expect(wakeText?.report?.objectives).toEqual([
      { id: "o-existing", title: "기존 보고 목표", state: "started" },
      { id: "o-fail-only", title: "단독 개시 실패 목표" },
      { id: "o5", title: "추가만 한 후속", state: "added" },
    ]);
    expect(live[liveBefore2]!.report).toEqual(wakeText!.report);

    // 3. 다른 턴 혼입 방지 + 모델 문구/마커만으로는 절대 연결하지 않는다.
    const countBefore3 = h.store.transcriptRead("t1").entries.length;
    stub.setScript(async () => {
      await runBoard("c13", { action: "add", title: "무응답 턴 목표" }, { ok: true, objectiveId: "o6", stored: { title: "무응답 턴 목표" } });
      await runBoard("c14", { action: "commence", objectiveId: "o6" }, { ok: true, objectiveId: "o6" });
      stub.emit({ kind: "result", isError: false, source: "message" });
    });
    await session.turn({ reasons: ["message"], messages: ["조용히 시작"] });
    stub.setScript(async () => {
      stub.emit({ kind: "text", text: "[[report:o6]]\n목표 추가해서 시작했어!" });
      stub.emit({ kind: "result", isError: false, source: "message" });
    });
    await session.turn({ reasons: ["message"], messages: ["상태 알려줘"] });
    const after3 = h.store.transcriptRead("t1").entries.slice(countBefore3);
    const nextTurnText = after3.find((entry) => entry.kind === "text");
    expect(nextTurnText?.text).toBe("목표 추가해서 시작했어!");
    expect(nextTurnText?.report).toBeUndefined();

    // 4. 확장 보드 동작 집계 + 복수 동작 대표화(edit→steer, steer→edit_title, criteria_approve→complete, restore 다건, merge 흡수)
    const countBefore4 = h.store.transcriptRead("t1").entries.length;
    const liveBefore4 = live.length;
    stub.setScript(async () => {
      // steer 뒤 edit_title: 대표 동작 steer 유지 + 제목 갱신
      await runBoard("c20", { action: "steer", objectiveId: "o-steer" }, { ok: true, objectiveId: "o-steer" });
      await runManage("c21", { action: "edit_title", objectiveId: "o-steer", title: "스티어링 목표(수정)" }, { ok: true, objectiveId: "o-steer", stored: { title: "스티어링 목표(수정)" } });
      // edit 단독: edit
      await runManage("c22", { action: "edit", objectiveId: "o-edit-only" }, { ok: true, objectiveId: "o-edit-only" });
      // edit 뒤 steer: 후행 실질 동작 steer로 승격
      await runManage("c23", { action: "edit", objectiveId: "o-edit-then-steer" }, { ok: true, objectiveId: "o-edit-then-steer" });
      await runBoard("c24", { action: "steer", objectiveId: "o-edit-then-steer" }, { ok: true, objectiveId: "o-edit-then-steer" });
      // criteria_approve 뒤 complete: 최종 complete
      await runReview("c25", { action: "criteria_approve", objectiveId: "o-done" }, { ok: true, objectiveId: "o-done" });
      await runReview("c26", { action: "complete", objectiveId: "o-done" }, { ok: true, objectiveId: "o-done" });
      // restore 다건
      await runManage("c27", { action: "restore", objectiveIds: ["o-restore-1", "o-restore-2"] }, { ok: true, restored: ["o-restore-1", "o-restore-2"] });
      // merge: 원본(o-merge-src)은 제거되고 대상(o-merge-into)이 merge로 표시
      await runManage("c28", { action: "edit", objectiveId: "o-merge-src" }, { ok: true, objectiveId: "o-merge-src" });
      await runManage("c29", { action: "merge", into: "o-merge-into", from: ["o-merge-src"] }, { ok: true, objectiveId: "o-merge-into", merged: ["o-merge-src"] });
      stub.emit({ kind: "text", text: "스티어링·완료·복원·병합 모두 정리했어." });
      stub.emit({ kind: "result", isError: false, source: "message" });
    });
    await session.turn({ reasons: ["message"], messages: ["전반적으로 정리해줘"] });
    const after4 = h.store.transcriptRead("t1").entries.slice(countBefore4);
    const expandedText = after4.find((entry) => entry.kind === "text");
    expect(expandedText?.report?.objectives).toEqual([
      { id: "o-steer", title: "스티어링 목표(수정)", state: "steer" },
      { id: "o-edit-only", title: "편집 단독 목표", state: "edit" },
      { id: "o-edit-then-steer", title: "편집 후 스티어 목표", state: "steer" },
      { id: "o-done", title: "완료 목표", state: "complete" },
      { id: "o-restore-1", title: "복원 목표 1", state: "restore" },
      { id: "o-restore-2", title: "복원 목표 2", state: "restore" },
      { id: "o-merge-into", title: "병합 대상 목표", state: "merge" },
    ]);
    expect(live[liveBefore4]!.report).toEqual(expandedText!.report);
    const reopenedExpanded = createCommodoreStore({ dirOf: (theaterId) => (theaterId === "t1" ? h.objectivesDir : null), emit: () => undefined });
    expect(reopenedExpanded.transcriptRead("t1").entries.find((entry) => entry.seq === expandedText!.seq)).toMatchObject({
      kind: "text",
      report: expandedText!.report,
    });
    await session.dispose();
  });

  it("classifies a turn failure, masks the cause in the local error log, and records one safe detail line", async () => {
    const h = harness();
    const stub = agentStub();
    const logged: { kind: string; message: string; stack: string | null }[] = [];
    const session = createCommodoreSession({
      commodoreId: "t1", cwd: h.objectivesDir, theaterLabel: "t", theaterRoot: h.objectivesDir, agent: stub.agent, store: h.store,
      coordinates: { model: "opus[1m]", effort: "high" }, boardTools: [], now: () => 10_000,
      recordFailure: (kind, error) => logged.push({ kind, message: error instanceof Error ? error.message : String(error), stack: error instanceof Error ? error.stack ?? null : null }),
    });
    // 업스트림 결과 오류 — 정규화 코드와 가린 1줄 요약이 기록에 남고, 원문은 로컬 오류 로그로 간다.
    stub.setScript(async () => { stub.emit({ kind: "result", isError: true, source: "message", detail: 'API Error: 400 image exceeds 5 MB maximum (key sk-ant-api03-SECRETVALUE9999, {"access_token":"PRIVATE_JSON_TOKEN_777"}, file /Users/someone/private.png)' }); });
    expect(await session.turn({ reasons: ["message"] })).toMatchObject({ outcome: "error", error: "image_too_large" });
    const result = h.store.transcriptRead("t1").entries.at(-1) as Extract<CommodoreTranscriptEntry, { kind: "result" }>;
    expect(result).toMatchObject({ kind: "result", outcome: "error", error: "image_too_large" });
    expect(result.detail).toContain("image exceeds 5 MB");
    for (const secret of ["SECRETVALUE9999", "PRIVATE_JSON_TOKEN_777", "/Users/someone"]) {
      expect(result.detail).not.toContain(secret);
      expect(logged[0]!.message).not.toContain(secret);
    }
    // 원인은 화면 요약과 달리 로컬 로그에 남는다 — 좌표·코드·원문이 함께.
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ kind: "commodore_turn_error" });
    expect(logged[0]!.message).toContain("commodore t1 · opus[1m]/high · image_too_large");
    expect(logged[0]!.message).toContain("image exceeds 5 MB");
    // 예외 객체가 없는 결과 오류의 스택도 콘솔 사용자 경로를 그대로 남기지 않는다.
    expect(logged[0]!.stack).toBeTruthy();
    expect(logged[0]!.stack).not.toContain("/Users/");

    // 예외 경로 — 원인이 코드 한 낱말이 아니면 분류하고, 원래 스택을 함께 남긴다.
    stub.setScript(async () => { throw new Error("Claude Code process exited with code 1"); });
    expect(await session.turn({ reasons: ["routine"] })).toMatchObject({ outcome: "error", error: "cli_exited" });
    expect(h.store.transcriptRead("t1").entries.at(-1)).toMatchObject({ kind: "result", outcome: "error", error: "cli_exited", detail: "Claude Code process exited with code 1" });
    expect(logged.at(-1)).toMatchObject({ kind: "commodore_turn_failed" });
    expect(logged.at(-1)!.stack).toContain("commodore-contract.test.ts");

    // 미로그인은 자식이 끝나지 않고 결과로 온다(2.1.329 실측) — cli_exited·turn_failed가 아니라 전용 코드다.
    stub.setScript(async () => { stub.emit({ kind: "result", isError: true, source: "message", detail: "Not logged in · Please run /login" }); });
    expect(await session.turn({ reasons: ["message"] })).toMatchObject({ outcome: "error", error: "agent_signed_out", detail: "Not logged in · Please run /login" });
    expect(h.store.transcriptRead("t1").entries.at(-1)).toMatchObject({ kind: "result", outcome: "error", error: "agent_signed_out" });
    await session.dispose();
  });
});

describe("commodore transcript entry schema compatibility", () => {
  it("accepts failure detail, retryAt, skipped, and legacy error transcript shapes", () => {
    // 스키마는 detail·skipped를 더한 하위 호환이고, 옛 줄(detail 없음)도 읽는다.
    expect(commodoreTranscriptEntrySchema.safeParse({ seq: 4, at: 1, kind: "result", outcome: "error", error: "turn_failed", detail: "boom" }).success).toBe(true);
    expect(commodoreTranscriptEntrySchema.safeParse({ seq: 5, at: 1, kind: "error", code: "turn_failed", detail: "boom", retryAt: 2 }).success).toBe(true);
    expect(commodoreTranscriptEntrySchema.safeParse({ seq: 6, at: 1, kind: "result", outcome: "error", error: "API Error: 500 boom" }).success).toBe(true);
    expect(commodoreTranscriptEntrySchema.safeParse({ seq: 7, at: 1, kind: "skipped", seqs: [1], code: "turn_failed" }).success).toBe(true);
  });
});

describe("commodore supervisor", () => {
  it("delivers unread board items on aggregate review, retries failure and preserves changes made during delivery", async () => {
    vi.useFakeTimers();
    const h = harness(Date.now);
    h.setExperiments({ commodore: true });
    const id = randomUUID();
    const by = { kind: "commodore", commodoreId: "t1" } as const;
    const objectiveRecords = { get: () => null, list: () => [] };
    const listeners = new Set<(event: ObjectiveEvent) => void>();
    const open = () => createObjectiveStore({ dirOf: () => path.join(h.objectivesDir, "boards"), commodoreIds: () => ["t1"], objectiveRecords,
      emit: (event) => { for (const listener of listeners) listener(event); } });
    let store = open();
    store.adopt(id, {}, { commodoreId: "t1", theaterId: "t1", title: "Build", sessionName: "build", cwd: h.objectivesDir, createdAt: Date.now() });
    // 임무 기록의 전달을 보는 시험이라 이미 만든 옛 목표로 바꾼다. 새 목표는 이 방식으로 만들 수 없다.
    const legacyFile = path.join(h.objectivesDir, "boards", id, "objective.json");
    const { executionMode: _mode, ...legacy } = JSON.parse(fs.readFileSync(legacyFile, "utf8")) as Record<string, unknown>;
    fs.writeFileSync(legacyFile, JSON.stringify(legacy));
    store = open();
    const draft = store.missionAdd(id, { text: "Build" });
    store.recordStage(id, "commenced");
    const data = Buffer.from("not part of the wake");
    const { evidenceId } = store.evidenceSeal(id, id, { data, bytes: data.length, name: "build.log", mediaType: "text/plain", sha256: createHash("sha256").update(data).digest("hex") });
    store.missionDone(id, draft.missions[0]!.id, ["Build passed"], [{ kind: "evidence", evidenceId }]);
    store.decisionUpdate(id, { by, question: "Already read?", answer: "Yes" });
    store.decisionUpdate(id, { by, question: "Long answer?", answer: "보류".repeat(1000) });
    store.decisionUpdate(id, { by, question: "Across pages?", answer: "검토".repeat(400) });
    store.decisionUpdate(id, { by, question: "Over budget?", answer: "추가".repeat(700) });
    const { decision } = store.decisionUpdate(id, { by, question: "Ship?", answer: "Wait for review" });
    const boardTools = (owner: string) => createCommodoreBoardTools({ objectiveRecords } as never, store, {} as never, owner);
    const read = async (tool: ConsoleMcpTool, args: Record<string, unknown>) => {
      const result = await tool.execute({ action: "read", objectiveId: id, ...args }, { cwd: h.objectivesDir }) as { isError: boolean; structuredContent: { nextOffset?: number } };
      expect(result.isError).toBe(false);
      return result.structuredContent;
    };
    const view = boardTools("t1").find((tool) => tool.name === "objective_view")!;
    await read(view, {});
    const first = await read(view, { section: "decisions" });
    expect(first.nextOffset).toBeGreaterThan(0);
    const sent: string[] = [];
    const agent: AgentHost = { createSession: async (options) => ({
      send: async (input) => {
        sent.push(input as string);
        if (sent.length === 2) {
          const tool = options.tools!.custom!.flatMap((group) => group.tools).find((entry) => entry.name === "objective_view")!;
          await read(tool, { section: "decisions", offset: first.nextOffset });
          store.decisionUpdate(id, { by, decisionId: decision.id, answer: "Hold until Friday" });
        }
        options.onEvent?.(sent.length === 1 ? { kind: "result", source: "message", isError: true, detail: "API Error: 429" }
          : { kind: "result", source: "message", isError: false });
      },
      steer: () => false, cancel: () => {}, dispose: async () => {},
    }) };
    const start = () => {
      const supervisor = createCommodoreSupervisor({ store: h.store, agent, experiments: h.experiments, theater: () => ({ label: "test", root: h.objectivesDir }),
        objectives: store.list, reads: store, observe: () => null, subscribeObjectives: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
        boardTools, emit: () => {} });
      h.store.read("t1");
      supervisor.sync("restart");
      return supervisor;
    };
    let supervisor = start();
    try {
      store.handOff(id, { by });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(sent[0]).toContain("Build passed");
      expect(sent[0]).toContain("build.log");
      expect(sent[0]).not.toContain(data.toString());
      expect(sent[0]).not.toContain("Already read?");
      expect(sent[0]).not.toContain("Long answer?");
      expect(sent[0]).toContain("Across pages?");
      expect(sent[0]).not.toContain("Over budget?");
      expect(sent[0]).toContain("read section decisions");
      await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]! + 1);
      expect(sent[1]).toContain("Build passed");
      expect(sent[1]).toContain("Wait for review");
      await supervisor.dispose();
      store = open();
      supervisor = start();
      store.missionPatch(id, draft.missions[0]!.id, { done: false });
      store.missionDone(id, draft.missions[0]!.id, ["Rebuild passed"], []);
      store.handOff(id, { by });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(sent).toHaveLength(3);
      expect(sent[2]).toContain("Rebuild passed");
      expect(sent[2]).toContain("Hold until Friday");
      expect(sent[2]).not.toContain("build.log");
      expect(sent[2]).not.toContain("read section decisions");
    } finally { await supervisor.dispose(); vi.useRealTimers(); }
  });

  it("stops retrying a turn whose CLI is missing and marks the sent message not sent", async () => {
    vi.useFakeTimers();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-commodore-cli-")); dirs.push(dir);
    const ownership = createCommodoreOwnership({ consoleDataDir: dir, workspaceHash } as never);
    const { entities } = ownership;
    const id = ownership.create();
    const store = createHostStore({ dirOf: entities.dirOf, commodoreIds: entities.ids, theatersOf: entities.theatersOf, theaterIdsOf: ownership.theaterIds, emit: () => {} });
    // 사령관이 세션을 열 때 CLI가 없다 — supervisor의 개설 실패 경로다.
    let ready = false;
    const createSession = vi.fn(async (options: { onEvent?: (event: unknown) => void }) => {
      if (!ready) throw new Error("agent_cli_unavailable");
      return { send: async () => { options.onEvent?.({ kind: "result", isError: false, source: "message" }); }, steer: () => false, cancel: () => undefined, dispose: async () => undefined };
    });
    const supervisor = createHostSupervisor({
      store, agent: { createSession } as unknown as AgentHost, theaterIds: () => [], cwd: entities.dirOf, theater: () => null,
      experiments: () => ({ ...DEFAULT_EXPERIMENT_SETTINGS, commodore: true }),
      board: () => ({ tools: () => [], watch: () => ({ dispose: () => undefined, recount: () => new Map(), empty: () => false, scope: () => null, brief: () => null, attribute: (tool) => tool }), objective: () => null }),
      emit: () => {},
    });
    try {
      supervisor.sync("restart");
      store.transcriptAppend(id, { kind: "message", text: "CLI 없이 보낸 말" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(createSession).toHaveBeenCalledTimes(1);
      const entries = store.transcriptRead(id).entries;
      const message = entries.find((entry) => entry.kind === "message")!;
      // 말 → 미배달(숨김) → 오류 순서다. 화면은 이 순서로 「보내지 못함」과 카드를 세운다.
      expect(entries).toContainEqual(expect.objectContaining({ kind: "undelivered", seqs: [message.seq] }));
      expect(entries.at(-1)).toMatchObject({ kind: "error", code: "agent_cli_unavailable" });
      expect(entries.at(-1)).not.toHaveProperty("retryAt");
      expect(supervisor.status(id)?.phase).toBe("error");
      // 같은 원인으로 자동 재시도하지 않는다 — 재시도 타이머가 세우는 시간이 지나도 세션이 다시 열리지 않는다.
      await vi.advanceTimersByTimeAsync(RETRY_STEADY_MS * 3);
      expect(createSession).toHaveBeenCalledTimes(1);
      expect(store.transcriptRead(id).entries.at(-1)).toMatchObject({ kind: "error", code: "agent_cli_unavailable" });
      // 사람이 설치한 뒤 「다시 보내기」가 이어 가면 그 말은 전달된 것이다 — 다음 기동이 같은 말을 다시 싣지 않는다.
      ready = true;
      await supervisor.retry(id);
      const after = store.transcriptRead(id).entries;
      expect(undeliveredMessageSeqs(after).has(message.seq)).toBe(false);
      expect(cliBlockedMessageSeqs(after).has(message.seq)).toBe(false);
    } finally { await supervisor.dispose(); vi.useRealTimers(); }
  });

  it("does not resend a message the person skipped after a CLI failure on the next start", async () => {
    vi.useFakeTimers();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-commodore-cli-skip-")); dirs.push(dir);
    const ownership = createCommodoreOwnership({ consoleDataDir: dir, workspaceHash } as never);
    const { entities } = ownership;
    const id = ownership.create();
    const store = createHostStore({ dirOf: entities.dirOf, commodoreIds: entities.ids, theatersOf: entities.theatersOf, theaterIdsOf: ownership.theaterIds, emit: () => {} });
    const createSession = vi.fn(async () => { throw new Error("agent_signed_out"); });
    const supervisor = createHostSupervisor({
      store, agent: { createSession } as unknown as AgentHost, theaterIds: () => [], cwd: entities.dirOf, theater: () => null,
      experiments: () => ({ ...DEFAULT_EXPERIMENT_SETTINGS, commodore: true }),
      board: () => ({ tools: () => [], watch: () => ({ dispose: () => undefined, recount: () => new Map(), empty: () => false, scope: () => null, brief: () => null, attribute: (tool) => tool }), objective: () => null }),
      emit: () => {},
    });
    try {
      supervisor.sync("restart");
      store.transcriptAppend(id, { kind: "message", text: "건너뛸 말" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      const message = store.transcriptRead(id).entries.find((entry) => entry.kind === "message")!;
      expect(undeliveredMessageSeqs(store.transcriptRead(id).entries).has(message.seq)).toBe(true);
      // 사람이 건너뛴 말은 다음 기동이 되살리지 않는다 — 큐에서 빠진 말의 미배달 표시는 닫혀야 한다.
      await supervisor.skipFailed(id);
      expect(undeliveredMessageSeqs(store.transcriptRead(id).entries).has(message.seq)).toBe(false);
      // 제독이 맡긴 일의 실패와 취소는 그 위임의 줄이고, 사람의 대화에 까닭 모를 오류나 건너뜀으로 서지 않는다.
      const before = store.transcriptRead(id, { person: true }).entries.filter(({ kind }) => kind === "error" || kind === "skipped");
      const { seq } = appendAdmiralDelegation(store, id, { text: "제독의 일", delegationId: "d1" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      supervisor.recallDelegation(id, "d1", seq);
      const page = store.transcriptRead(id, { person: true });
      expect(page.entries.filter(({ kind }) => kind === "error" || kind === "skipped")).toEqual(before);
      // 거둔 말과 턴의 결말은 이전 판도 읽어야 다시 실행하지 않는다. 이미 있던 줄에는 새 칸을 더하지 않는다.
      const skipped = store.transcriptRead(id).entries.at(-1)!;
      expect(Object.keys(skipped).sort()).toEqual(["at", "code", "kind", "seq", "seqs"]);
      expect(store.unfinishedDelegation(id, "d1")).toBeNull();
      expect(page.admiral).toMatchObject([{ kind: "request", text: "제독의 일" }, { kind: "failed", error: "agent_signed_out" }, { kind: "dropped", recalled: true }]);
    } finally { await supervisor.dispose(); vi.useRealTimers(); }
  });

  it("keeps human, board and TaskForce wakes pending during a retry, but opens the turn at once for routine and mail", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-20T12:00:00Z"));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-commodore-retry-wake-")); dirs.push(dir);
    const ownership = createCommodoreOwnership({ consoleDataDir: dir, workspaceHash } as never);
    const { entities } = ownership;
    const id = ownership.create(); const peer = ownership.create();
    const store = createHostStore({ dirOf: entities.dirOf, commodoreIds: entities.ids, theatersOf: entities.theatersOf, theaterIdsOf: ownership.theaterIds, emit: () => {} });
    const taskforce = createTaskforceStore({ root: path.join(dir, "taskforce"), emit: () => {} });
    const tf = taskforce.create({ name: "TF", topic: "topic", members: [id, peer], initialQuestion: { text: "두 사령관 모두 확인해 주세요" } });
    const RATE = "API Error: 429 {\"type\":\"rate_limit_error\"}";
    let failure: string | null = null;
    const sent: string[] = [];
    const agent = { createSession: async (options: AgentSessionOptions) => ({
      send: async (input: AgentInput) => {
        sent.push(typeof input === "string" ? input : JSON.stringify(input));
        options.onEvent?.(failure ? { kind: "result", isError: true, source: "message", detail: failure } : { kind: "result", isError: false, source: "message" });
      },
      steer: () => false, cancel: () => undefined, dispose: async () => undefined,
    }) } as unknown as AgentHost;
    let boardWake: ((code: "pending") => void) | undefined;
    const supervisor = createHostSupervisor({
      store, agent, taskforce, theaterIds: () => [], cwd: entities.dirOf, theater: () => null,
      experiments: () => ({ ...DEFAULT_EXPERIMENT_SETTINGS, commodore: true, taskforce: true }),
      board: () => ({ tools: () => [], watch: (_id, sink) => { boardWake = (code) => sink.wake(code); return { dispose: () => undefined, recount: () => new Map(), empty: () => false, scope: () => null, brief: () => null, attribute: (tool) => tool }; }, objective: () => null }),
      emit: () => {},
    });
    try {
      supervisor.sync("restart");
      // 재시도 대기 중에는 사람 말·보드 사건·TaskForce 깨움이 턴을 열지 않고 예약 재시도 시각을 그대로 둔다.
      failure = RATE;
      store.transcriptAppend(id, { kind: "message", text: "first" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(supervisor.status(id)).toMatchObject({ phase: "retrying" });
      const retryAt = supervisor.status(id)!.nextWakeAt!;
      const before = sent.length;
      store.transcriptAppend(id, { kind: "message", text: "human while retrying" });
      boardWake!("pending");
      taskforce.append(tf.state.id, { speaker: { kind: "person" }, text: "TF 말" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(sent).toHaveLength(before);
      expect(supervisor.status(id)).toMatchObject({ phase: "retrying", nextWakeAt: retryAt });
      failure = null;
      await vi.advanceTimersByTimeAsync(retryAt - Date.now() + 1);
      expect(sent.length).toBeGreaterThan(before);
      expect(sent.slice(before).some((text) => text.includes("human while retrying"))).toBe(true);

      // routine·mail 깨움은 예약 재시도를 지우고 즉시 턴을 연다.
      failure = RATE;
      store.transcriptAppend(id, { kind: "message", text: "second" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(supervisor.status(id)).toMatchObject({ phase: "retrying" });
      failure = null;
      store.routineAdd(id, { name: "Quick", task: "Check quickly", schedule: { kind: "once", at: Date.now() + 1_000 } });
      await vi.advanceTimersByTimeAsync(1_000 + 1);
      expect(sent.at(-1)).toContain("Check quickly");
      expect(supervisor.status(id)?.nextWakeAt).toBeUndefined();
      failure = RATE;
      store.transcriptAppend(id, { kind: "message", text: "third" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(supervisor.status(id)).toMatchObject({ phase: "retrying" });
      failure = null;
      const mailCount = sent.length;
      store.transcriptAppend(id, { kind: "received", messageId: randomUUID(), from: { id: peer, alias: "Peer" }, text: "mail body" });
      await vi.advanceTimersByTimeAsync(1);
      expect(sent).toHaveLength(mailCount + 1);
      expect(sent.at(-1)).toContain("mail body");
      expect(supervisor.status(id)?.nextWakeAt).toBeUndefined();
    } finally { await supervisor.dispose(); vi.useRealTimers(); }
  });

  it("owns accepted images beyond the draft TTL, delivers blocks and releases success, clear and undelivered messages", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-11T12:00:00Z"));
    const h = harness(Date.now);
    const files = createLaunchAttachmentStore({ dataDir: h.objectivesDir, now: Date.now });
    const attachments = files.forPlugin("objectives");
    Object.assign(h.ctx.host, { attachments });
    const turns: AgentInput[] = [];
    let readTurnAttachments: CommodoreAttachmentReader | undefined;
    let activeId: string | undefined;
    const copies: Uint8Array[] = [];
    const foreign = files.save(Buffer.from("iVBORw0KGgo=", "base64")).id;
    attachments.claim("t2", "another-message", [foreign], MAX_COMMODORE_MESSAGE_IMAGE_BYTES);
    const rejected: string[] = [];
    let fail = true;
    let nextReply: string | undefined;
    let hold = false;
    let finishCancellation: (() => void) | undefined;
    let created = 0;
    const agent: AgentHost = { createSession: async (options) => { created += 1; return ({
      send: async (input) => {
        turns.push(input);
        if (activeId && readTurnAttachments) {
          copies.push(readTurnAttachments([activeId])[0]!.bytes);
          try { readTurnAttachments([foreign]); } catch (error) { rejected.push((error as Error).message); }
        }
        if (nextReply) { options.onEvent?.({ kind: "text", text: nextReply }); nextReply = undefined; }
        if (hold) { await new Promise<void>((resolve) => { finishCancellation = () => { finishCancellation = undefined; options.onEvent?.({ kind: "cancelled" }); resolve(); }; }); return; }
        options.onEvent?.({ kind: "result", isError: fail, source: "message", ...(fail ? { detail: "network" } : {}) });
      },
      steer: () => false, cancel: () => finishCancellation?.(), dispose: async () => undefined,
    }); } };
    const supervisor = createCommodoreSupervisor({ store: h.store, agent, attachments, experiments: h.experiments, theater: () => ({ label: "test", root: h.objectivesDir }), objectives: () => [], subscribeObjectives: () => () => undefined, boardTools: (_theaterId, read) => { readTurnAttachments = read; return []; }, emit: () => undefined });
    const hooks = { acceptsMessage: (id: string) => supervisor.acceptsMessage(id), run: (id: string) => supervisor.status(id), clear: (id: string) => supervisor.clear(id) };
    const png = Buffer.from("iVBORw0KGgo=", "base64");
    const sendImage = async (bytes = png) => {
      const { id } = files.save(bytes);
      activeId = id;
      const result = await h.route("commodore/message", { commodoreId: "t1", text: "Look at this", attachmentIds: [id] }, hooks);
      return { id, result, entry: result.value.entry as { messageId: string } };
    };
    try {
      const accepted = await sendImage();
      expect(accepted.result.status).toBe(200);
      files.discard(accepted.id); // 브라우저의 늦은 제거는 서버가 수락한 메시지를 건드리지 못한다.
      expect(files.forPlugin("other").read("t1", accepted.entry.messageId)).toEqual([]);
      expect((await h.route("commodore/message", { commodoreId: "t1", text: "again", attachmentIds: [accepted.id] }, hooks)).status).toBe(400);
      await vi.advanceTimersByTimeAsync(31 * 60_000);
      files.assertSaveCapacity();
      expect(attachments.read("t1", accepted.entry.messageId)[0]!.bytes).toEqual(png);
      // 실패 뒤의 보존은 다음 재시도 턴을 위한 것이다 — 턴 밖의 도구는 그 바이트를 읽지 못한다.
      expect(() => readTurnAttachments!([accepted.id])).toThrow("attachment_not_available");
      fail = false;
      await supervisor.retry("t1");
      const delivered = turns.at(-1)!;
      expect(typeof delivered).not.toBe("string");
      expect(delivered).toEqual(expect.arrayContaining([{ type: "image", source: { type: "base64", media_type: "image/png", data: png.toString("base64") } }]));
      expect(attachments.read("t1", accepted.entry.messageId)).toEqual([]);
      // 전달 원본은 거뒀어도 기록 사본은 재시작 뒤까지 남고, 브라우저는 경로 없이 같은 출처 라우트로 읽는다.
      const previewQuery = { commodoreId: "t1", messageId: accepted.entry.messageId, attachmentId: accepted.id };
      expect(await h.route("commodore/attachment", previewQuery)).toMatchObject({ status: 200, value: { bytes: png, headers: { "Content-Type": "image/png", "Cache-Control": "no-store" } } });
      expect(createCommodoreStore({ dirOf: () => h.objectivesDir, emit: () => undefined }).images.read("t1", accepted.entry.messageId, accepted.id)?.bytes).toEqual(png);
      expect(JSON.stringify(accepted.result.value)).not.toContain(h.objectivesDir);
      expect(accepted.result.value.entry).toMatchObject({ attachments: [{ id: accepted.id, preview: true }] });
      expect(copies.at(-1)).toEqual(png);
      expect(rejected).toEqual(expect.arrayContaining(["attachment_not_available"]));
      expect(() => readTurnAttachments!([accepted.id])).toThrow("attachment_not_available");
      expect((delivered as Exclude<AgentInput, string>).filter((block) => block.type === "text").some((block) => block.text.includes(accepted.id))).toBe(true);
      // raw 12 MiB와 같아도 파일마다 붙는 padding으로 base64 16 MiB를 넘기 전에 교대한다.
      await supervisor.clear("t1");
      expect((await h.route("commodore/attachment", previewQuery)).status).toBe(404);
      expect(fs.existsSync(path.join(h.objectivesDir, "images"))).toBe(false);
      const beforeBudget = created;
      const fourMiB = Buffer.alloc(4 * 1024 * 1024); png.copy(fourMiB);
      const malformed = "```openui-lang\nnot a valid root\n```";
      const feedback = openUIFeedbackNote(malformed)!;
      expect(feedback).toBeTruthy();
      for (let index = 0; index < 3; index += 1) {
        // 다음 이미지 입력으로 세션이 교대해도 직전 응답의 진단을 잃지 않는다.
        if (index === 1) nextReply = malformed;
        expect((await sendImage(fourMiB)).result.status).toBe(200);
        await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      }
      expect(created - beforeBudget).toBe(2);
      const promptText = (input: AgentInput) => typeof input === "string" ? input : input.filter((block) => block.type === "text").map((block) => block.text).join("\n");
      expect(promptText(turns.at(-1)!)).toContain(feedback);
      expect(JSON.stringify(h.store.transcriptRead("t1"))).not.toContain(JSON.stringify(feedback).slice(1, -1));
      expect((await sendImage()).result.status).toBe(200);
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(promptText(turns.at(-1)!)).not.toContain(feedback);
      // 사람이 멈춘 턴에 이미 건넨 이미지 입력은 소비된다 — 전달 원본은 풀고 기록 사본은 남긴다.
      hold = true;
      const consumed = await sendImage();
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      const turnCount = turns.length;
      await supervisor.stopTurn("t1");
      expect(attachments.read("t1", consumed.entry.messageId)).toEqual([]);
      expect(() => readTurnAttachments!([consumed.id])).toThrow("attachment_not_available");
      expect(await h.route("commodore/attachment", { commodoreId: "t1", messageId: consumed.entry.messageId, attachmentId: consumed.id })).toMatchObject({ status: 200, value: { bytes: png } });
      await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]! + COALESCE_MS + 1);
      expect(turns).toHaveLength(turnCount);
      hold = false;
      const tooLarge = Buffer.alloc(MAX_COMMODORE_MESSAGE_IMAGE_BYTES + 1); png.copy(tooLarge);
      const over = await sendImage(tooLarge);
      expect(over.result).toMatchObject({ status: 400, value: { error: "attachment_budget_exceeded" } });
      expect(files.resolve([over.id])).toHaveLength(1); files.unreserve([over.id]); files.discard(over.id);
      const cleared = await sendImage();
      await supervisor.clear("t1");
      expect(attachments.read("t1", cleared.entry.messageId)).toEqual([]);
      const stopped = await sendImage();
      await Promise.resolve(); await supervisor.dispose();
      expect(attachments.read("t1", stopped.entry.messageId)).toEqual([]);
      expect(h.store.transcriptRead("t1").entries.some((entry) => entry.kind === "undelivered")).toBe(true);
    } finally { await supervisor.dispose(); attachments.dispose(); files.cleanup(); vi.useRealTimers(); }
  });
  it("stops only the active turn, preserves queued input and context, and clears history only on confirmed clear", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-08T12:00:00Z"));
    const h = harness(Date.now);
    const sessions: { options: AgentSessionOptions; sent: string[]; disposed: boolean }[] = [];
    let hold = true;
    let finish: ((stopped?: boolean) => void) | undefined;
    const cancel = vi.fn(() => finish?.(true));
    const agent: AgentHost = { createSession: async (options) => {
      const entry = { options, sent: [] as string[], disposed: false }; sessions.push(entry);
      const hosted: string[] = [];
      return {
        send: async (text) => {
          if (typeof text !== "string") throw new Error("Expected text-only turn");
          entry.sent.push(text);
          if (hold) await new Promise<void>((resolve) => { finish = (stopped = false) => {
            for (const id of hosted.splice(0)) options.onEvent?.({ kind: "input-cancelled", id });
            options.onEvent?.(stopped ? { kind: "cancelled" } : { kind: "result", isError: false, source: "message" });
            resolve();
          }; });
          else options.onEvent?.({ kind: "result", isError: false, source: "message" });
        },
        steer: (_text, id) => { hosted.push(id); return true; }, cancel, dispose: async () => { entry.disposed = true; },
      };
    } };
    const makeSupervisor = () => createCommodoreSupervisor({ store: h.store, agent, experiments: h.experiments, theater: () => ({ label: "test", root: h.objectivesDir }), objectives: () => [], subscribeObjectives: () => () => undefined, boardTools: () => [], emit: () => undefined });
    let supervisor = makeSupervisor();
    const hooks = { acceptsMessage: (id: string) => supervisor.acceptsMessage(id), stopTurn: (id: string) => supervisor.stopTurn(id), clear: (id: string) => supervisor.clear(id), run: (id: string) => supervisor.status(id) };
    try {
      h.setExperiments({ commodore: true });
      h.store.setDescription("t1", "Keep the description.");
      h.store.setCoordinates("t1", { model: "sonnet", effort: "high" });
      h.store.setCommander("t1", { model: "opus[1m]", effort: "high" });
      h.store.routineAdd("t1", { name: "Standing routine", task: "Keep the routine", schedule: { kind: "every", minutes: 120 } });
      const initial = h.store.transcriptAppend("t1", { kind: "message", text: "Old active instruction.", references: [{ kind: "commodore", id: "peer", title: "Peer" }] });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      h.store.askAdd("t1", { reason: "Keep the person's pending decision", questions: [{ text: "Continue?", options: [] }], objective: null });
      const read = h.store.transcriptAppend("t1", { kind: "message", text: "Already read steered instruction." });
      sessions[0]!.options.onEvent?.({ kind: "input-started", id: `m${read.seq}` });
      h.store.transcriptAppend("t1", { kind: "message", text: "Unread steered instruction." });
      const beforeStop = h.store.read("t1");
      const retained = h.store.transcriptRead("t1").entries;
      h.setAuthorized(false);
      expect((await h.route("commodore/stop", { commodoreId: "t1" }, hooks)).status).toBe(401);
      expect(cancel).not.toHaveBeenCalled();
      h.setAuthorized(true);
      const [stopped] = await Promise.all([h.route("commodore/stop", { commodoreId: "t1" }, hooks), supervisor.stopTurn("t1")]);
      expect(stopped).toMatchObject({ status: 200, value: { active: true, enabled: true, run: { phase: "idle" } } });
      expect(cancel).toHaveBeenCalledOnce();
      expect(sessions[0]!.disposed).toBe(false);
      expect(h.store.read("t1")).toEqual(beforeStop);
      expect(h.store.transcriptRead("t1").entries.slice(0, retained.length)).toEqual(retained);
      expect(h.store.transcriptRead("t1").entries.findLast((entry) => entry.kind === "result")).toMatchObject({ kind: "result", outcome: "cancelled" });
      expect(h.store.transcriptRead("t1").entries.at(-1)).toMatchObject({ kind: "mention-result", messageSeq: initial.seq, unrelayed: [{ id: "peer", alias: "Peer" }] });
      // 건넨 입력은 소비하고 미독 steer만 보존하되 자동 재시도·즉시 후속 턴은 없다. 유휴 중지는 언어·질문·예약·기록도 바꾸지 않는다.
      await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]! + COALESCE_MS + 1);
      expect(sessions[0]!.sent).toHaveLength(1);
      const idleRun = supervisor.status("t1");
      const idleTranscript = h.store.transcriptRead("t1").entries;
      expect((await h.route("commodore/stop", { commodoreId: "t1", language: "ko" }, hooks)).status).toBe(200);
      expect(supervisor.status("t1")).toEqual(idleRun);
      expect(h.store.read("t1")).toEqual(beforeStop);
      expect(h.store.transcriptRead("t1").entries).toEqual(idleTranscript);
      expect(cancel).toHaveBeenCalledOnce();
      hold = false;
      h.store.transcriptAppend("t1", { kind: "message", text: "Continue in this conversation." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(sessions).toHaveLength(1);
      expect(sessions[0]!.sent[1]).toContain("Continue in this conversation.");
      expect(sessions[0]!.sent[1]).toContain("Unread steered instruction.");
      expect(sessions[0]!.sent[1]).not.toContain("Already read steered instruction.");
      expect(sessions[0]!.sent[1]).not.toContain("Old active instruction.");
      h.store.setDescription("t1", "A later autonomous wake still runs.");
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      // 설명 변경은 다음 턴을 새 세션으로 연다.
      expect(sessions).toHaveLength(2);
      expect(sessions[0]!.disposed).toBe(true);
      expect(sessions[1]!.options.systemPrompt).toContain("A later autonomous wake still runs.");
      expect(sessions[1]!.sent).toHaveLength(1);
      expect(supervisor.status("t1")).toMatchObject({ phase: "idle" });
      // 자연 종료를 먼저 관찰했으면 중지가 늦게 와도 성공 결말을 덮거나 재시도하지 않는다.
      hold = true;
      h.store.transcriptAppend("t1", { kind: "message", text: "Finish naturally while stop arrives." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      finish!();
      await supervisor.stopTurn("t1");
      expect(h.store.transcriptRead("t1").entries.at(-1)).toMatchObject({ kind: "result", outcome: "ok" });
      expect(supervisor.status("t1")).toMatchObject({ phase: "idle" });
      h.store.transcriptAppend("t1", { kind: "message", text: "Old active instruction before clear." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      h.store.transcriptAppend("t1", { kind: "message", text: "Old queued instruction." });
      const before = h.store.read("t1")!;
      const file = path.join(h.objectivesDir, "transcript.jsonl");
      const oldRaw = fs.readFileSync(file, "utf8");
      expect((await h.route("commodore/clear", { commodoreId: "t1" }, hooks)).status).toBe(400);
      h.setAuthorized(false);
      expect((await h.route("commodore/clear", { commodoreId: "t1", confirm: true }, hooks)).status).toBe(401);
      h.setAuthorized(true);
      expect((await h.route("commodore/clear", { commodoreId: "t1", confirm: true }, hooks)).status).toBe(200);
      expect(sessions[1]!.disposed).toBe(true);
      expect(h.store.read("t1")).toEqual({ ...before, transcriptClearedThrough: expect.any(Number), transcriptClearedAt: expect.any(Number) });
      const clearedAt = h.store.read("t1")!.transcriptClearedAt!;
      expect(fs.existsSync(file)).toBe(false);
      expect(h.store.transcriptRead("t1").entries).toEqual([]);
      expect(supervisor.status("t1")).toMatchObject({ phase: "idle" });
      expect(supervisor.status("t1")?.context).toBeUndefined();
      // 폐기된 SDK의 늦은 스트림 콜백도 기록 파일을 되살릴 수 없다.
      sessions[1]!.options.onEvent?.({ kind: "text", text: "Late old response" });
      sessions[1]!.options.onEvent?.({ kind: "result", isError: false, source: "message" });
      expect(fs.existsSync(file)).toBe(false);
      // 경계 영속 뒤 파일 삭제 전에 내려간 경우도 새 저장소는 옛 줄을 감춘다.
      fs.writeFileSync(file, oldRaw);
      const reopened = createCommodoreStore({ dirOf: () => h.objectivesDir, emit: () => undefined });
      expect(reopened.transcriptRead("t1").entries).toEqual([]);
      expect(reopened.transcriptUnheard("t1")).toBeNull();
      expect(reopened.read("t1")?.transcriptClearedAt).toBe(clearedAt);
      expect(normalizeCommodoreStateForVector(reopened.read("t1")! as unknown as Record<string, unknown>)).toEqual(COMMODORE_CLEAR_VECTOR.state);
      fs.rmSync(file);
      hold = false;
      h.store.transcriptAppend("t1", { kind: "message", text: "A fresh instruction." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(sessions).toHaveLength(3);
      expect(sessions[2]!.sent[0]).toContain("A fresh instruction.");
      expect(sessions[2]!.sent[0]).not.toMatch(/Old active|Old queued|replacement session|recent actions/);
      expect(h.store.transcriptRead("t1").entries.every((entry) => entry.seq > h.store.read("t1")!.transcriptClearedThrough!)).toBe(true);
      expect(h.events.some((event) => event.op === "state" && event.change === "clear")).toBe(true);
      // 다른 창의 끄기가 runner를 목록에서 내린 직후에도, Clear는 그 세션의 마지막 기록까지 기다린다.
      hold = true;
      h.store.transcriptAppend("t1", { kind: "message", text: "Stopping while clearing." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      await supervisor.clear("t1");
      await vi.advanceTimersByTimeAsync(1);
      expect(fs.existsSync(file)).toBe(false);
      expect(h.store.transcriptRead("t1").entries).toEqual([]);
      // 미독 입력이 없는 명시적 중지 뒤 종료·재생성해도 그 지시를 미배달로 되살리거나 다시 깨우지 않는다.
      const consumed = h.store.transcriptAppend("t1", { kind: "message", text: "Stop this instruction permanently." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      await supervisor.stopTurn("t1");
      await supervisor.dispose();
      expect(h.store.transcriptRead("t1").entries.some((entry) => entry.kind === "undelivered" && entry.seqs.includes(consumed.seq))).toBe(false);
      const openedBeforeRestart = sessions.length;
      supervisor = makeSupervisor();
      supervisor.sync("restart");
      await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]! + COALESCE_MS + 1);
      expect(sessions).toHaveLength(openedBeforeRestart);
      expect(supervisor.status("t1")).toMatchObject({ phase: "idle" });
      expect(h.store.transcriptRead("t1").entries.some((entry) => entry.kind === "requeued" && entry.seqs.includes(consumed.seq))).toBe(false);
      expect(h.store.transcriptRead("t1").entries.some((entry) => entry.seq === consumed.seq && entry.kind === "message")).toBe(true);
      hold = false;
      h.store.transcriptAppend("t1", { kind: "message", text: "A different instruction after restart." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(sessions.at(-1)!.sent[0]).toContain("A different instruction after restart.");
      expect(sessions.at(-1)!.sent[0]).not.toContain("Stop this instruction permanently.");
    } finally { await supervisor.dispose(); vi.useRealTimers(); }
  });
  it("replaces a dead Antigravity session after stopTurn while keeping a healthy cancelled session alive", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date("2026-10-08T12:00:00Z"));
    const waitUntil = async (ready: () => boolean, label: string) => {
      const deadline = performance.now() + 3_000;
      while (!ready()) {
        if (performance.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    };
    try {
      // Antigravity: 10초 interrupt 초과로 런타임 세션이 폐기된 뒤 다음 요청은 새 세션으로 회복하고, 정상 취소는 같은 세션을 유지한다.
      const h = harness(Date.now);
      const isolatedHome = path.join(h.objectivesDir, "isolated-home");
      fs.mkdirSync(isolatedHome, { recursive: true });
      vi.stubEnv("HOME", isolatedHome);
      vi.stubEnv("USERPROFILE", isolatedHome);
      type AgyBehavior = "hang-on-cancel" | "normal-cancel" | "reply-ok";
      let behavior: AgyBehavior = "hang-on-cancel";
      const spawned: { prompts: string[]; closed: boolean }[] = [];
      let activePrompt: { id: number; write: (frame: Record<string, unknown>) => void } | null = null;
      const stubTransport = { mount: () => ({ url: async () => "http://127.0.0.1:1/mcp/test", dispose: () => undefined }) };
      const host = createConsoleResidentAgentHost({
        resolveExecutablePath: async () => "/unused/claude",
        runtimes: {
          homes: { revision: () => 0, resolve: async () => ({ home: path.join(h.objectivesDir, "agy-gemini") }) },
          stdio: {
            transport: stubTransport,
            agyExecutableOverride: () => process.execPath,
            spawnProcess: () => {
              const child = new EventEmitter() as EventEmitter & {
                pid: number;
                stdin: PassThrough;
                stdout: PassThrough;
                stderr: PassThrough;
                kill: () => boolean;
              };
              const stdin = new PassThrough();
              const stdout = new PassThrough();
              const stderr = new PassThrough();
              const record = { prompts: [] as string[], closed: false };
              spawned.push(record);
              const finishChild = () => {
                if (record.closed) return;
                record.closed = true;
                stdout.end();
                child.emit("exit", 0, null);
              };
              child.pid = 40_000 + spawned.length;
              child.stdin = stdin;
              child.stdout = stdout;
              child.stderr = stderr;
              child.kill = () => { finishChild(); return true; };
              stdin.on("end", () => finishChild());
              const write = (frame: Record<string, unknown>) => {
                if (!stdout.writableEnded) stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...frame })}\n`);
              };
              let buffer = "";
              stdin.on("data", (chunk) => {
                buffer += chunk.toString("utf8");
                let nl = buffer.indexOf("\n");
                while (nl >= 0) {
                  const line = buffer.slice(0, nl).trim();
                  buffer = buffer.slice(nl + 1);
                  nl = buffer.indexOf("\n");
                  if (!line) continue;
                  const msg = JSON.parse(line) as { id?: number; method?: string; params?: Record<string, unknown> };
                  if (msg.method === "initialize") {
                    write({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { close: {}, additionalDirectories: {} }, _meta: { antigravity: { systemPrompt: { append: true } } } } } });
                  } else if (msg.method === "session/new") {
                    write({ id: msg.id, result: { sessionId: `agy-${spawned.length}`, configOptions: [{ id: "model", currentValue: "gemini-4-neon" }, { id: "thought_level", currentValue: "high" }] } });
                  } else if (msg.method === "session/set_config_option") {
                    const configId = String(msg.params?.configId ?? "model");
                    const value = String(msg.params?.value ?? "high");
                    write({ id: msg.id, result: { configOptions: [{ id: "model", currentValue: configId === "model" ? value : "gemini-4-neon" }, { id: "thought_level", currentValue: configId === "thought_level" ? value : "high" }] } });
                  } else if (msg.method === "session/close") {
                    write({ id: msg.id, result: {} });
                  } else if (msg.method === "session/prompt") {
                    const blocks = Array.isArray(msg.params?.prompt) ? msg.params.prompt as { text?: string }[] : [];
                    record.prompts.push(blocks.map((block) => block.text ?? "").join("\n"));
                    if (behavior === "reply-ok") {
                      write({ method: "session/update", params: { sessionId: `agy-${spawned.length}`, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } } } });
                      write({ id: msg.id, result: { stopReason: "end_turn" } });
                    } else {
                      activePrompt = { id: msg.id!, write };
                    }
                  } else if (msg.method === "session/cancel") {
                    if (behavior === "normal-cancel" && activePrompt) {
                      const current = activePrompt;
                      activePrompt = null;
                      current.write({ id: current.id, result: { stopReason: "cancelled" } });
                    }
                  }
                }
              });
              return child as unknown as ReturnType<AgyProcessSpawner>;
            },
          },
        },
      });
      const supervisor = createCommodoreSupervisor({ store: h.store, agent: host, experiments: h.experiments, theater: () => ({ label: "test", root: h.objectivesDir }), objectives: () => [], subscribeObjectives: () => () => undefined, boardTools: () => [], emit: () => undefined });
      try {
        h.setExperiments({ commodore: true });
        h.store.setCoordinates("t1", { model: "antigravity--gemini-4-neon", effort: "high" });
        h.store.transcriptAppend("t1", { kind: "message", text: "Slow agy task." });
        await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
        await waitUntil(() => spawned.length >= 1 && supervisor.status("t1")?.phase === "turn", `agy turn 1 open: ${JSON.stringify(supervisor.status("t1"))}`);
        expect(spawned).toHaveLength(1);
        expect(supervisor.status("t1")).toMatchObject({ phase: "turn" });
        const stopping = supervisor.stopTurn("t1");
        await vi.advanceTimersByTimeAsync(15_000);
        await stopping;
        expect(supervisor.status("t1")).toMatchObject({ phase: "idle" });
        expect(spawned[0]!.closed).toBe(true);
        // 멈춘 요청은 자동으로 다시 돌지 않는다.
        await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]! + COALESCE_MS + 1);
        expect(spawned).toHaveLength(1);
        expect(spawned[0]!.prompts).toHaveLength(1);
        // 다음 요청은 죽은 agy 세션 대신 새 세션으로 성공한다.
        behavior = "reply-ok";
        const resultsBefore = h.store.transcriptRead("t1").entries.filter((entry) => entry.kind === "result").length;
        h.store.transcriptAppend("t1", { kind: "message", text: "Follow-up after dead agy." });
        await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
        await waitUntil(() => supervisor.status("t1")?.phase !== "turn" && h.store.transcriptRead("t1").entries.filter((entry) => entry.kind === "result").length > resultsBefore, `agy turn 2 settle: ${JSON.stringify(supervisor.status("t1"))}`);
        expect(spawned).toHaveLength(2);
        expect(spawned[1]!.prompts[0]).toContain("Follow-up after dead agy.");
        expect(spawned[1]!.prompts[0]).not.toContain("Slow agy task.");
        expect(supervisor.status("t1")).toMatchObject({ phase: "idle" });
        expect(h.store.transcriptRead("t1").entries.findLast((entry) => entry.kind === "result")).toMatchObject({ kind: "result", outcome: "ok" });
        // 정상 취소는 살아 있는 agy 세션을 그대로 유지한다.
        behavior = "normal-cancel";
        h.store.transcriptAppend("t1", { kind: "message", text: "Healthy cancel on agy." });
        await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
        await waitUntil(() => supervisor.status("t1")?.phase === "turn", "agy healthy cancel turn");
        await supervisor.stopTurn("t1");
        expect(spawned[1]!.closed).toBe(false);
        behavior = "reply-ok";
        h.store.transcriptAppend("t1", { kind: "message", text: "Reuse healthy agy session." });
        await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
        await waitUntil(() => spawned[1]!.prompts.some((prompt) => prompt.includes("Reuse healthy agy session.")) && supervisor.status("t1")?.phase === "idle", "agy reuse turn");
        expect(spawned).toHaveLength(2);
        expect(spawned[1]!.prompts.at(-1)).toContain("Reuse healthy agy session.");
        expect(spawned[1]!.prompts.at(-1)).not.toContain("Healthy cancel on agy.");
      } finally {
        await supervisor.dispose();
        await host.dispose();
      }
    } finally {
      vi.unstubAllEnvs();
      vi.useRealTimers();
    }
  });
  it("replaces a dead Claude resident-loop or errored session after stopTurn without resuming stopped work", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date("2026-10-08T12:00:00Z"));
    const waitUntil = async (ready: () => boolean, label: string) => {
      const deadline = performance.now() + 3_000;
      while (!ready()) {
        if (performance.now() > deadline) throw new Error(`waitUntil timed out: ${label}`);
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    };
    try {
      // 1. Claude resident-loop: 중지 중 미확인 steer 때문에 endChild()로 자식이 닫히면 다음 요청이 새 세션으로 회복한다.
      {
        const h = harness(Date.now);
        const isolatedClaude = path.join(h.objectivesDir, "isolated-claude");
        fs.mkdirSync(isolatedClaude, { recursive: true });
        vi.stubEnv("CLAUDE_CONFIG_DIR", isolatedClaude);
        const children: { prompts: string[]; closed: boolean }[] = [];
        let replyMode: "hold-with-unconfirmed-steer" | "reply-ok" = "hold-with-unconfirmed-steer";
        const host = createConsoleResidentAgentHost({
          runtimes: { homes: { revision: () => 0, resolve: async () => ({ home: path.join(h.objectivesDir, "account") }) } },
          resolveExecutablePath: async () => "/unused/claude",
          createSdk: async () => ({
            dispose: async () => undefined,
            openSession: async () => {
              const record = { prompts: [] as string[], closed: false };
              children.push(record);
              const queue: ClaudeMessage[] = [];
              let wake: (() => void) | null = null;
              let done = false;
              const push = (message: ClaudeMessage) => { queue.push(message); wake?.(); };
              return {
                send: (input: unknown, opts?: { messageId?: string }) => {
                  const text = typeof input === "string" ? input : JSON.stringify(input);
                  if (opts?.messageId && record.prompts.length > 0) return;
                  record.prompts.push(text);
                  if (replyMode === "reply-ok") push({ type: "result", is_error: false });
                },
                close: () => { record.closed = true; done = true; wake?.(); },
                // 미확인 steer(turn.hosted)를 취소 알림 없이 두고 result를 보내 resident-loop의 endChild() 경로를 밟는다.
                interrupt: async () => { push({ type: "result", is_error: true }); },
                async *[Symbol.asyncIterator]() {
                  for (;;) {
                    while (queue.length) yield queue.shift()!;
                    if (done) return;
                    await new Promise<void>((resolve) => { wake = resolve; });
                    wake = null;
                  }
                },
              };
            },
          } as unknown as ClaudeSdk),
        });
        const supervisor = createCommodoreSupervisor({ store: h.store, agent: host, experiments: h.experiments, theater: () => ({ label: "test", root: h.objectivesDir }), objectives: () => [], subscribeObjectives: () => () => undefined, boardTools: () => [], emit: () => undefined });
        try {
          h.setExperiments({ commodore: true });
          h.store.setCoordinates("t1", { model: "sonnet", effort: "high" });
          h.store.transcriptAppend("t1", { kind: "message", text: "Slow claude task." });
          await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
          await waitUntil(() => children.length >= 1 && supervisor.status("t1")?.phase === "turn", "claude turn 1 open");
          expect(children).toHaveLength(1);
          expect(supervisor.status("t1")).toMatchObject({ phase: "turn" });
          // 도는 턴에 steer를 건넨 뒤 수락 전 stopTurn -> resident-loop endChild() 발동.
          h.store.transcriptAppend("t1", { kind: "message", text: "Unread claude steer." });
          await supervisor.stopTurn("t1");
          expect(children[0]!.closed).toBe(true);
          expect(supervisor.status("t1")).toMatchObject({ phase: "idle" });
          // 이전 요청이나 미독 steer가 자동으로 재개되지 않는다.
          await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]! + COALESCE_MS + 1);
          expect(children).toHaveLength(1);
          // 새 메시지가 도착하면 죽은 루프(agent_session_ended)를 재사용하지 않고 새 세션을 열어 미독 steer와 함께 전달한다.
          replyMode = "reply-ok";
          const resultsBefore = h.store.transcriptRead("t1").entries.filter((entry) => entry.kind === "result").length;
          h.store.transcriptAppend("t1", { kind: "message", text: "Follow-up after dead claude." });
          await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
          await waitUntil(() => supervisor.status("t1")?.phase !== "turn" && h.store.transcriptRead("t1").entries.filter((entry) => entry.kind === "result").length > resultsBefore, "claude turn 2 settle");
          expect(children).toHaveLength(2);
          expect(children[1]!.prompts[0]).toContain("Unread claude steer.");
          expect(children[1]!.prompts[0]).toContain("Follow-up after dead claude.");
          expect(children[1]!.prompts[0]).not.toContain("Slow claude task.");
          expect(children[1]!.prompts[0]!.indexOf("Unread claude steer.")).toBeLessThan(children[1]!.prompts[0]!.indexOf("Follow-up after dead claude."));
          expect(supervisor.status("t1")).toMatchObject({ phase: "idle" });
          expect(h.store.transcriptRead("t1").entries.findLast((entry) => entry.kind === "result")).toMatchObject({ kind: "result", outcome: "ok" });
        } finally {
          await supervisor.dispose();
          await host.dispose();
        }
      }

      // 3. stopTurn 정산이 error 결말로 끝난 경우도 세션을 정리·교체하고 멈춘 요청을 되살리지 않는다.
      {
        const h = harness(Date.now);
        const sessions: { sent: string[]; disposed: boolean }[] = [];
        let failOnCancel = true;
        let finishError: (() => void) | undefined;
        const agent: AgentHost = {
          createSession: async (options) => {
            const entry = { sent: [] as string[], disposed: false };
            sessions.push(entry);
            return {
              send: async (text) => {
                entry.sent.push(text as string);
                if (failOnCancel) {
                  await new Promise<void>((resolve) => {
                    finishError = () => {
                      options.onEvent?.({ kind: "result", isError: true, detail: "upstream aborted", source: "message" });
                      resolve();
                    };
                  });
                } else {
                  options.onEvent?.({ kind: "result", isError: false, source: "message" });
                }
              },
              steer: () => false,
              cancel: () => finishError?.(),
              dispose: async () => { entry.disposed = true; },
            };
          },
        };
        const supervisor = createCommodoreSupervisor({ store: h.store, agent, experiments: h.experiments, theater: () => ({ label: "test", root: h.objectivesDir }), objectives: () => [], subscribeObjectives: () => () => undefined, boardTools: () => [], emit: () => undefined });
        try {
          h.setExperiments({ commodore: true });
          h.store.transcriptAppend("t1", { kind: "message", text: "Error on stop." });
          await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
          await supervisor.stopTurn("t1");
          expect(supervisor.status("t1")).toMatchObject({ phase: "idle" });
          expect(sessions[0]!.disposed).toBe(true);
          failOnCancel = false;
          h.store.transcriptAppend("t1", { kind: "message", text: "Fresh after errored stop." });
          await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
          expect(sessions).toHaveLength(2);
          expect(sessions[1]!.sent[0]).toContain("Fresh after errored stop.");
          expect(sessions[1]!.sent[0]).not.toContain("Error on stop.");
          expect(supervisor.status("t1")).toMatchObject({ phase: "idle" });
        } finally {
          await supervisor.dispose();
        }
      }
    } finally {
      vi.unstubAllEnvs();
      vi.useRealTimers();
    }
  });
  it("schedules new human messages arriving during stopTurn settlement without duplicating, losing, or auto-resuming stopped work", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-08T12:00:00Z"));
    const h = harness(Date.now);
    const sessions: { sent: string[]; disposed: boolean; emit: (event: AgentEvent) => void }[] = [];
    let hold = true;
    let finishCancel: ((die?: boolean) => void) | undefined;
    const agent: AgentHost = {
      createSession: async (options) => {
        const entry = { sent: [] as string[], disposed: false, emit: (event: AgentEvent) => options.onEvent?.(event) };
        sessions.push(entry);
        const hosted: string[] = [];
        return {
          send: async (text) => {
            entry.sent.push(text as string);
            if (hold) {
              await new Promise<void>((resolve) => {
                finishCancel = (die = false) => {
                  for (const id of hosted.splice(0)) options.onEvent?.({ kind: "input-cancelled", id });
                  options.onEvent?.({ kind: "cancelled" });
                  if (die) options.onEvent?.({ kind: "session-ended" });
                  resolve();
                };
              });
            } else {
              options.onEvent?.({ kind: "result", isError: false, source: "message" });
            }
          },
          steer: (_text, id) => { hosted.push(id); return true; },
          cancel: () => undefined,
          dispose: async () => { entry.disposed = true; },
        };
      },
    };
    const supervisor = createCommodoreSupervisor({ store: h.store, agent, experiments: h.experiments, theater: () => ({ label: "test", root: h.objectivesDir }), objectives: () => [], subscribeObjectives: () => () => undefined, boardTools: () => [], emit: () => undefined });
    try {
      h.setExperiments({ commodore: true });
      h.store.transcriptAppend("t1", { kind: "message", text: "Initial task to stop." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(sessions).toHaveLength(1);
      // 중지 전 미독 steer 입력
      h.store.transcriptAppend("t1", { kind: "message", text: "Pre-stop unread steer." });
      // stopTurn 요청 후 아직 정산이 끝나지 않은 구간(inflight !== null)에 새 사람 입력 두 건과 중복 stopTurn 도착.
      const stopping1 = supervisor.stopTurn("t1");
      h.store.transcriptAppend("t1", { kind: "message", text: "New message 1 during stop." });
      const stopping2 = supervisor.stopTurn("t1");
      h.store.transcriptAppend("t1", { kind: "message", text: "New message 2 during stop." });
      hold = false;
      finishCancel!(false);
      await Promise.all([stopping1, stopping2]);
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      // 정상 취소이므로 같은 세션을 유지한 채 새 입력과 미독 steer가 순서대로 중복·유실 없이 실행된다.
      expect(sessions).toHaveLength(1);
      expect(sessions[0]!.disposed).toBe(false);
      expect(sessions[0]!.sent).toHaveLength(2);
      const secondTurn = sessions[0]!.sent[1]!;
      expect(secondTurn).not.toContain("Initial task to stop.");
      expect(secondTurn.match(/Pre-stop unread steer\./g)).toHaveLength(1);
      expect(secondTurn.match(/New message 1 during stop\./g)).toHaveLength(1);
      expect(secondTurn.match(/New message 2 during stop\./g)).toHaveLength(1);
      expect(secondTurn.indexOf("Pre-stop unread steer.")).toBeLessThan(secondTurn.indexOf("New message 1 during stop."));
      expect(secondTurn.indexOf("New message 1 during stop.")).toBeLessThan(secondTurn.indexOf("New message 2 during stop."));
      // 반대로 중지 전 미독 steer만 있고 중지 후 새 입력이 없으면 자동 재개하지 않는다.
      hold = true;
      h.store.transcriptAppend("t1", { kind: "message", text: "Second task to stop." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      h.store.transcriptAppend("t1", { kind: "message", text: "Only pre-stop steer." });
      const stoppingOnlyPre = supervisor.stopTurn("t1");
      finishCancel!(false);
      await stoppingOnlyPre;
      await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]! + COALESCE_MS + 1);
      expect(sessions[0]!.sent).toHaveLength(3);
      // 두 결함 결합: 중지 정산 중 세션이 죽고 새 사람 입력도 함께 도착하면 새 세션으로 자동 예약·성공한다.
      hold = true;
      h.store.transcriptAppend("t1", { kind: "message", text: "Task whose stop kills session." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      const stoppingDead = supervisor.stopTurn("t1");
      h.store.transcriptAppend("t1", { kind: "message", text: "Message during dying stop." });
      hold = false;
      finishCancel!(true);
      await stoppingDead;
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(sessions).toHaveLength(2);
      expect(sessions[0]!.disposed).toBe(true);
      expect(sessions[1]!.sent).toHaveLength(1);
      expect(sessions[1]!.sent[0]).toContain("Message during dying stop.");
      expect(sessions[1]!.sent[0]).not.toContain("Task whose stop kills session.");
      expect(supervisor.status("t1")).toMatchObject({ phase: "idle" });
    } finally {
      await supervisor.dispose();
      vi.useRealTimers();
    }
  });
  it("runs enabled routines, handles removals and restarts, and allows creation on a routine wake", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-08T12:00:00Z"));
    const h = harness(Date.now);
    h.store.setDescription("t1", "Keep routines scoped.");
    const sent: string[] = [];
    let fail = false;
    let holdTurn = false;
    let finishTurn: (() => void) | undefined;
    let routineTools = new Map<string, ConsoleMcpTool>();
    const createCommodore = vi.fn(() => ({ commodoreId: "new", target: "commodore:new" }));
    const agent: AgentHost = { createSession: async (options) => (routineTools = new Map(options.tools?.custom?.find((group) => group.name === "fleet-commodore")?.tools.map((tool) => [tool.name, tool]) ?? []), {
      send: async (input) => {
        sent.push(input as string);
        if (holdTurn) await new Promise<void>((resolve) => { finishTurn = resolve; });
        options.onEvent?.({ kind: "result", isError: fail, source: "message", ...(fail ? { detail: "network" } : {}) });
      },
      steer: () => false, cancel() { finishTurn?.(); }, dispose: async () => {},
    }) };
    const make = (store = h.store) => createHostSupervisor({ store, agent, experiments: h.experiments, theaterIds: () => [], cwd: () => h.objectivesDir, theater: () => null,
      board: () => ({ tools: () => [], watch: () => ({ dispose() {}, recount: () => new Map(), empty: () => false, scope: () => null, brief: () => null, attribute: (tool) => tool }), objective: () => null }), emit: () => {},
      managementTools: (_id, bindings) => createCommodoreManagementTools({ stopping: bindings.stopping, list: () => [], create: createCommodore }),
    });
    const call = async (name: string, args: Record<string, unknown>) => (await routineTools.get(name)!.execute(args, { cwd: h.objectivesDir }) as { structuredContent: Record<string, unknown> }).structuredContent;
    let supervisor = make();
    try {
      supervisor.sync("restart");
      await vi.advanceTimersByTimeAsync(24 * TEST_HOUR_MS);
      expect(sent).toEqual([]); // 루틴 없는 기본 상태에는 주기적 깨움이 없다.
      const repeating = h.store.routineAdd("t1", { name: "Read issues", task: "Check the issue source", schedule: { kind: "every", minutes: 60 } });
      const once = h.store.routineAdd("t1", { name: "Check review", task: "Read the review result", schedule: { kind: "once", at: Date.now() + 60_000 } });
      await h.route("commodore/routine-toggle", { commodoreId: "t1", routineId: repeating.id, enabled: false });
      await vi.advanceTimersByTimeAsync(TEST_HOUR_MS + COALESCE_MS);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toContain("Check review: Read the review result");
      expect(h.store.read("t1")?.routines?.some((r) => r.id === once.id)).toBe(false);
      await h.route("commodore/routine-toggle", { commodoreId: "t1", routineId: repeating.id, enabled: true });
      await vi.advanceTimersByTimeAsync(TEST_HOUR_MS + COALESCE_MS);
      expect(sent).toHaveLength(2);
      expect(sent[1]).toContain("Read issues: Check the issue source");
      expect(h.store.read("t1")?.routines?.[0]?.lastRunAt).toEqual(expect.any(Number));
      // 모음 시간 안에 꺼도 이미 예약된 깨움이 실행하지 않는다.
      const cancelled = h.store.routineAdd("t1", { name: "Cancel me", task: "Must not run", schedule: { kind: "once", at: Date.now() + 1_000 } });
      await vi.advanceTimersByTimeAsync(1_001);
      await h.route("commodore/routine-toggle", { commodoreId: "t1", routineId: cancelled.id, enabled: false });
      await vi.advanceTimersByTimeAsync(COALESCE_MS);
      expect(sent).toHaveLength(2);
      await h.route("commodore/routine-remove", { commodoreId: "t1", routineId: cancelled.id });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(sent).toHaveLength(2);
      h.store.transcriptAppend("t1", { kind: "message", text: "What changed?" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(sent.at(-1)).toContain('The person removed routine "Cancel me"');
      expect(h.store.read("t1")?.routineNotices).toEqual([]);
      const overdue = h.store.routineAdd("t1", { name: "Overdue", task: "Run after restart", schedule: { kind: "once", at: Date.now() + 60_000 } });
      await supervisor.dispose();
      await vi.advanceTimersByTimeAsync(48 * TEST_HOUR_MS);
      const restored = createCommodoreStore({ dirOf: () => h.objectivesDir, commodoreIds: () => ["t1"], emit: () => {}, now: Date.now });
      supervisor = make(restored); supervisor.sync("restart");
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(sent).toHaveLength(4);
      expect(sent.at(-1)).toContain("Overdue: Run after restart");
      expect(sent.at(-1)).not.toContain("Read issues: Check the issue source");
      expect(restored.read("t1")?.routines?.some((r) => r.id === overdue.id)).toBe(false);
      await vi.advanceTimersByTimeAsync(TEST_HOUR_MS + COALESCE_MS);
      expect(sent).toHaveLength(5);
      expect(sent.at(-1)).toContain("Read issues: Check the issue source");
      // 일회성은 목록에서 사라져도 턴 중 다른 루틴이 깨운 뒤 실패하면 두 할 일을 함께 재시도한다.
      fail = true;
      holdTurn = true;
      const retryOnce = restored.routineAdd("t1", { name: "Retry once", task: "Retry this task", schedule: { kind: "once", at: Date.now() + 1_000 } });
      await vi.advanceTimersByTimeAsync(1_000 + COALESCE_MS + 1);
      expect(sent).toHaveLength(6);
      expect(supervisor.status("t1")?.phase).toBe("turn");
      expect(restored.read("t1")?.routines?.some((r) => r.id === retryOnce.id)).toBe(false);
      restored.routineAdd("t1", { name: "Concurrent routine", task: "Keep this new task too", schedule: { kind: "once", at: Date.now() + 1_000 } });
      await vi.advanceTimersByTimeAsync(1_001);
      expect(sent).toHaveLength(6);
      expect(supervisor.status("t1")?.phase).toBe("turn");
      holdTurn = false;
      finishTurn!();
      await vi.advanceTimersByTimeAsync(1);
      expect(supervisor.status("t1")?.phase).toBe("retrying");
      fail = false;
      await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]! + 1);
      expect(sent).toHaveLength(7);
      expect(sent.at(-1)).toContain("Concurrent routine: Keep this new task too");
      expect(sent.at(-1)).toContain("Retry once: Retry this task");
      // 요일·지역 시각의 달력 일정도 같은 깨움 경계를 통과한다.
      const daily = new Date(Date.now() + 2 * 60_000); daily.setSeconds(0, 0);
      restored.routineAdd("t1", { name: "Daily check", task: "Read the board", schedule: { kind: "daily", time: `${String(daily.getHours()).padStart(2, "0")}:${String(daily.getMinutes()).padStart(2, "0")}`, days: [daily.getDay()] } });
      await vi.advanceTimersByTimeAsync(daily.getTime() - Date.now() + COALESCE_MS + 1);
      expect(sent).toHaveLength(8);
      expect(sent.at(-1)).toContain("Daily check: Read the board");
      fail = true;
      const pausedRetry = restored.routineAdd("t1", { name: "Pause retry", task: "Do not retry after pause", schedule: { kind: "every", minutes: 30 } });
      await vi.advanceTimersByTimeAsync(30 * 60_000 + COALESCE_MS + 1);
      expect(sent).toHaveLength(9);
      restored.routineUpdate("t1", pausedRetry.id, { enabled: false }, "person");
      await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]! + 1);
      expect(sent).toHaveLength(9);
      expect(supervisor.status("t1")?.phase).toBe("idle");
      // 루틴이 깨운 턴은 사람 요청 출처를 갖지 않는다 — 완료 목표 보관은 사람의 메시지를 요구하지 않는다.
      fail = false;
      for (const routine of restored.read("t1")?.routines ?? []) restored.routineRemove("t1", routine.id, "commodore");
      holdTurn = true;
      restored.transcriptAppend("t1", { kind: "message", text: "Archive completed objectives every half hour." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      const archiver = await call("routines", { action: "add", name: "Archive done", task: "Archive completed objectives", schedule: { kind: "every", minutes: 30 } });
      expect(archiver).not.toHaveProperty("requestedBy");
      finishTurn!();
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(await call("routines", { action: "add", name: "Tidy alone", task: "Archive completed objectives", schedule: { kind: "every", minutes: 30 } })).not.toHaveProperty("requestedBy");
      await vi.advanceTimersByTimeAsync(20 * 60_000 + COALESCE_MS + 1);
      expect(sent.at(-1)).toContain("Archive done: Archive completed objectives");
      expect(sent.at(-1)).not.toContain("Tidy alone");
      expect(sent.at(-1)).not.toContain("The person's message to you");
      expect(await call("commodores", { action: "create", alias: "Successor", theaters: [], description: "", handoff: "Take over" })).toMatchObject({ commodoreId: "new" });
      finishTurn!();
      await vi.advanceTimersByTimeAsync(1);
      await vi.advanceTimersByTimeAsync(10 * 60_000 + COALESCE_MS);
      expect(sent.at(-1)).toContain("Tidy alone: Archive completed objectives");
      finishTurn!();
      await vi.advanceTimersByTimeAsync(1);
      // 사람 메시지가 실린 턴의 수정도 출처를 남기지 않는다.
      await call("routines", { action: "update", routineId: archiver.id, task: "Archive and remove completed objectives" });
      expect(restored.read("t1")?.routines?.find((routine) => routine.id === archiver.id)).not.toHaveProperty("requestedBy");
      restored.transcriptAppend("t1", { kind: "message", text: "Yes, keep archiving them." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      await call("routines", { action: "update", routineId: archiver.id });
      expect(restored.read("t1")?.routines?.find((routine) => routine.id === archiver.id)).not.toHaveProperty("requestedBy");
      holdTurn = false;
      finishTurn!();
      await vi.advanceTimersByTimeAsync(1);
      expect(createCommodore).toHaveBeenCalledTimes(1);
    } finally { await supervisor.dispose(); vi.useRealTimers(); }
  });
  it("hands messages to the running turn, returns unread ones to the queue, and opens a fresh conversation with a transcript summary across restarts", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-17T12:00:00Z"));
    try {
      const h = harness(Date.now);
      h.setExperiments({ commodore: true });
      const theaterRoot = path.join(h.objectivesDir, "..", "..", "..", "theater");
      fs.mkdirSync(theaterRoot, { recursive: true });
      // 남는 대화를 흉내 내는 호스트 — key 마다 대화가 남고, 같은 key 로 다시 열면 이어 받는다. 도는 턴은 건넨 말을 받는다.
      const sessions: { sent: string[]; steered: { text: string; id: string }[]; emit: (event: AgentEvent) => void; finish: () => void }[] = [];
      let managementTool: ConsoleMcpTool | undefined;
      const createCommodore = vi.fn(() => ({ commodoreId: "new", target: "commodore:new" }));
      const createInput = { action: "create", alias: "Browser", theaters: [theaterRoot], description: "Private description", handoff: "Private handoff" };
      const callCreate = () => managementTool!.execute(createInput, { cwd: theaterRoot, toolCallId: "create-browser" });
      const agent: AgentHost = {
        createSession: async (options) => {
          managementTool = options.tools?.custom?.find((group) => group.name === "fleet-commodore")?.tools.find((tool) => tool.name === "commodores");
          let finish = () => {};
          const entry = { sent: [] as string[], steered: [] as { text: string; id: string }[], emit: (event: AgentEvent) => options.onEvent?.(event), finish: () => finish() };
          sessions.push(entry);
          let turning = false; let cancelled = false;
          return {
            send: async (text) => { entry.sent.push(text as string); turning = true; cancelled = false; await new Promise<void>((resolve) => { finish = resolve; }); turning = false; options.onEvent?.(cancelled ? { kind: "cancelled" } : { kind: "result", isError: false, source: "message" }); },
            steer: (text, id) => { if (!turning) return false; entry.steered.push({ text: text as string, id }); return true; },
            cancel: () => { for (const { id } of entry.steered) options.onEvent?.({ kind: "input-cancelled", id }); cancelled = true; finish(); },
            dispose: async () => undefined,
          };
        },
      };
      const objectives: Objective[] = [];
      const boardListeners: ((event: ObjectiveEvent) => void)[] = [];
      let commanderActivity: "running" | "idle" = "idle";
      let lifecycle: "dormant" | "live" = "dormant";
      let revision = 0;
      const resumeFailures: { objectiveId: string; title: string; error: string }[] = [];
      const make = () => createCommodoreSupervisor({ store: h.store, agent, experiments: () => h.experiments(), theater: () => ({ label: "x", root: theaterRoot }), objectives: () => objectives, subscribeObjectives: (listener) => { boardListeners.push(listener); return () => { const at = boardListeners.indexOf(listener); if (at >= 0) boardListeners.splice(at, 1); }; }, observe: restClock(() => ({ lifecycle, activity: commanderActivity, generation: "g1", output: { revision } })), resumeFailures: { take: () => resumeFailures.splice(0), subscribe: () => () => undefined }, boardTools: () => [], managementTools: (_id, turn) => createCommodoreManagementTools({ stopping: turn.stopping, list: () => [], create: createCommodore }), emit: () => undefined });
      let supervisor = make();
      h.store.read("t1");
      // 지난 종료가 듣지 못한 빈 보드 알림 — 마지막 세션이 화면 페이지 밖에 있어도 다음 기동이 다시 깨운다.
      h.store.transcriptAppend("t1", { kind: "unheard", codes: ["empty"] });
      h.store.transcriptAppend("t1", { kind: "session", event: "stopped", reason: "Console stopping" });
      for (let i = 0; i < MAX_TRANSCRIPT_PAGE; i++) h.store.transcriptAppend("t1", { kind: "message", text: "Archived message" });
      supervisor.sync("started");
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(sessions).toHaveLength(1);
      expect(sessions[0]!.sent).toHaveLength(1);
      expect(managementTool).toBeDefined();
      // 턴 중의 말 — 다음 턴을 기다리지 않고 도는 턴에 건넨다. 그 턴이 집으면 「전달됨」이 남고 다음 턴은 서지 않는다.
      const read = h.store.transcriptAppend("t1", { kind: "message", text: "Use GPT-6.2 for new commanders." });
      expect(sessions[0]!.steered).toEqual([{ text: expect.stringContaining("Use GPT-6.2 for new commanders."), id: `m${read.seq}` }]);
      sessions[0]!.emit({ kind: "input-started", id: `m${read.seq}` });
      expect(h.store.transcriptRead("t1").entries.at(-1)).toMatchObject({ kind: "delivered", seqs: [read.seq] });
      sessions[0]!.emit({ kind: "tool-start", id: "create-browser", name: "mcp__fleet-commodore__commodores", input: createInput });
      expect(await callCreate()).toMatchObject({ isError: false, structuredContent: { commodoreId: "new" } });
      expect(createCommodore).toHaveBeenCalledTimes(1);
      sessions[0]!.emit({ kind: "tool-end", id: "create-browser", isError: false });
      const createdEntry = h.store.transcriptRead("t1").entries.at(-1)!;
      expect(createdEntry).toEqual({ seq: expect.any(Number), at: expect.any(Number), turnId: expect.any(String), source: "mixed", kind: "tool", name: "commodores", ok: true, action: "create", commodoreId: "new", alias: "Browser" });
      // 집히지 못한 말은 대기열로 돌아와 다음 턴에 실린다 — 잃지 않는다.
      const unread = h.store.transcriptAppend("t1", { kind: "message", text: "And check the roster." });
      sessions[0]!.emit({ kind: "input-cancelled", id: `m${unread.seq}` });
      sessions[0]!.finish();
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(sessions[0]!.sent).toHaveLength(2);
      expect(sessions[0]!.sent[1]).toContain("And check the roster.");
      expect(sessions[0]!.sent[1]).not.toContain("Use GPT-6.2");
      sessions[0]!.finish();
      await vi.advanceTimersByTimeAsync(10);

      // Console 재시작 — 재시작만으로는 깨우지 않는다(빈 보드도 다시 알리지 않는다). 새 대화의 첫 턴은 제품 기록의 최근 결과 요약을 싣는다.
      await supervisor.dispose();
      supervisor = make();
      supervisor.sync("restart");
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(sessions).toHaveLength(1);
      h.store.transcriptAppend("t1", { kind: "message", text: "Status?" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(sessions).toHaveLength(2);
      expect(sessions[1]!.sent).toHaveLength(1);
      expect(sessions[1]!.sent[0]).not.toContain("Console restarted");
      expect(sessions[1]!.sent[0]).toContain("2026-10-17T12:");
      expect(sessions[1]!.sent[0]).toContain("board actions");
      expect(h.store.read("t1")!.run!.session).toBe(2);
      sessions[1]!.finish();
      await vi.advanceTimersByTimeAsync(10);
      expect(supervisor.status("t1")).toMatchObject({ phase: "idle" });
      // 끊긴 턴의 말은 새 대화에 다시 싣는다.
      const cut = h.store.transcriptAppend("t1", { kind: "message", text: "Recheck the roster." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(sessions.at(-1)!.sent.at(-1)).toContain("Recheck the roster.");
      await supervisor.dispose(); // Console 종료는 진행 턴을 취소하고 미전달 말을 보존한다.
      const lines = () => h.store.transcriptRead("t1").entries.flatMap((entry) => (entry.kind === "undelivered" || entry.kind === "requeued" ? [`${entry.kind}:${entry.seqs.join(",")}`] : []));
      expect(lines().at(-1)).toBe(`undelivered:${cut.seq}`);
      supervisor = make(); supervisor.sync("restart");
      await supervisor.dispose();
      expect(lines().slice(-2)).toEqual([`requeued:${cut.seq}`, `undelivered:${cut.seq}`]);
      supervisor = make(); supervisor.sync("restart");
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(lines().at(-1)).toBe(`requeued:${cut.seq}`);
      expect(sessions.at(-1)!.sent.at(-1)).toContain("Recheck the roster.");
      sessions.at(-1)!.finish(); await vi.advanceTimersByTimeAsync(10);
      // 하던 일은 Clear 뒤에도 남는다. Clear 는 깨우지 않고, 새 대화의 첫 턴에만 목록을 싣는다.
      const errand = h.store.errandSave("t1", { title: "Merge the fix", next: "Wait for checks" });
      await supervisor.clear("t1");
      const cleared = sessions.length;
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(sessions).toHaveLength(cleared);
      // Clear 는 남은 대화를 버린다 — 다음 세션은 새 대화다.
      h.store.transcriptAppend("t1", { kind: "message", text: "After clear." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(sessions.at(-1)!.sent[0]).not.toContain("board actions");
      expect(sessions.at(-1)!.sent[0]).toContain(errand.id);
      sessions.at(-1)!.finish(); await vi.advanceTimersByTimeAsync(10);
      h.store.transcriptAppend("t1", { kind: "message", text: "Same session." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(sessions.at(-1)!.sent.at(-1)).toContain("Same session.");
      expect(sessions.at(-1)!.sent.at(-1)).not.toContain(errand.id);
      sessions.at(-1)!.finish(); await vi.advanceTimersByTimeAsync(10);
      await supervisor.dispose();

      // 하던 일이 남았으면 재기동이 깨운다. 사람이 멈춘 사령관은 깨우지 않고, 그 뒤 새 턴이 서면 다시 깨운다.
      const errandSessions = sessions.length;
      supervisor = make(); supervisor.sync("restart");
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(sessions).toHaveLength(errandSessions + 1);
      expect(sessions.at(-1)!.sent[0]).toContain("Console restarted with 1 unfinished errand");
      expect(sessions.at(-1)!.sent[0]).toContain(errand.id);
      await supervisor.stopTurn("t1");
      await supervisor.dispose();
      supervisor = make(); supervisor.sync("restart");
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(sessions).toHaveLength(errandSessions + 1);
      h.store.transcriptAppend("t1", { kind: "message", text: "Go on." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      await supervisor.dispose(); // 종료로 끊긴 턴은 사람이 멈춘 것이 아니다.
      supervisor = make(); supervisor.sync("restart");
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(sessions).toHaveLength(errandSessions + 3);
      sessions.at(-1)!.finish(); await vi.advanceTimersByTimeAsync(10);
      h.store.errandDone("t1", errand.id);
      await supervisor.dispose();
      supervisor = make(); supervisor.sync("restart");
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(sessions).toHaveLength(errandSessions + 3);
      await supervisor.dispose();

      // 재기동 당시 진행·구상·인계 대기·기준 미충족(임무 완료)만 남은 목표는 스스로 잇는다. 시간이 지나거나 live 로 복원된 것만으로는 깨우지 않는다.
      const running = { id: "o1", theaterId: "t1", title: "Resuming", createdAt: Date.now(), done: null, removed: null, commenced: true, planning: false, members: [], awaitingReview: false, awaitingHandoff: false, criteriaProposals: [], followups: [], followupBatches: [], personHolds: [], missions: [{ id: "m1", text: "x", done: false }] } as unknown as Objective;
      objectives.push(running, { ...running, id: "o2", commenced: false, planning: true, missions: [] }, { ...running, id: "o3", awaitingHandoff: true, missions: [{ ...running.missions[0]!, done: true }] }, { ...running, id: "o4", criteria: [{ id: "k1", text: "x", by: { kind: "commodore", commodoreId: "t1" } }], missions: [{ ...running.missions[0]!, done: true }] });
      const settleWait = SETTLE_MS + SETTLE_CHECK_MS + COALESCE_MS + 10;
      const beforeRestart = sessions.length;
      const wakes = () => h.store.transcriptRead("t1").entries.filter((entry) => entry.kind === "wake");
      const beforeWakes = wakes().length;
      supervisor = make(); supervisor.sync("restart");
      await vi.advanceTimersByTimeAsync(settleWait * 2);
      lifecycle = "live";
      await vi.advanceTimersByTimeAsync(settleWait * 2);
      expect(sessions).toHaveLength(beforeRestart);
      expect(wakes()).toHaveLength(beforeWakes);
      // 자동 재개 턴이 돌고 끝나면 보드가 같아도 새로 대기 중이 된 것이므로 깨운다. 같은 대기가 계속될 때만 다시 깨우지 않는다.
      commanderActivity = "running";
      await vi.advanceTimersByTimeAsync(SETTLE_CHECK_MS);
      commanderActivity = "idle";
      await vi.advanceTimersByTimeAsync(settleWait);
      expect(sessions).toHaveLength(beforeRestart + 1);
      expect(wakes().at(-1)).toMatchObject({ reasons: ["settled:4"] });
      sessions.at(-1)!.finish(); await vi.advanceTimersByTimeAsync(10);
      // 같은 대기가 계속되면 반복해서 깨우지 않는다.
      await vi.advanceTimersByTimeAsync(settleWait * 2);
      expect(sessions).toHaveLength(beforeRestart + 1);
      expect(wakes()).toHaveLength(beforeWakes + 1);
      for (const objective of objectives) Object.assign(objective, { boardUpdatedAt: Date.now() });
      await vi.advanceTimersByTimeAsync(settleWait);
      // 보드가 앞으로 가면 새 서명으로 다시 깨운다 — 같은 세션에서 이어받아 sessions 수는 그대로다.
      expect(sessions).toHaveLength(beforeRestart + 1);
      expect(wakes()).toHaveLength(beforeWakes + 2);
      expect(wakes().at(-1)).toMatchObject({ reasons: ["settled:4"] });
      sessions.at(-1)!.finish(); await vi.advanceTimersByTimeAsync(10);
      await supervisor.dispose();
      // 점검 사이 짧은 재개 턴도 보드 불변이면 깨우지 않는다 — 세션 revision 은 보드의 전진이 아니다.
      objectives.splice(1);
      supervisor = make(); supervisor.sync("restart");
      await vi.advanceTimersByTimeAsync(settleWait);
      expect(sessions).toHaveLength(beforeRestart + 1);
      revision++;
      await vi.advanceTimersByTimeAsync(settleWait);
      expect(sessions).toHaveLength(beforeRestart + 1);
      Object.assign(running, { boardUpdatedAt: Date.now() });
      await vi.advanceTimersByTimeAsync(settleWait);
      expect(sessions).toHaveLength(beforeRestart + 2);
      expect(wakes().at(-1)).toMatchObject({ reasons: ["settled:1"] });
      sessions.at(-1)!.finish(); await vi.advanceTimersByTimeAsync(10);
      await supervisor.dispose();
      // 끌 때 아직 듣지 못한 대기만 다음 기동이 다시 깨운다. 이미 들었거나 재기동만 거친 대기는 깨우지 않는다.
      Object.assign(running, { awaitingReview: true });
      supervisor = make(); supervisor.sync("restart");
      await vi.advanceTimersByTimeAsync(settleWait * 2);
      expect(sessions).toHaveLength(beforeRestart + 2);
      Object.assign(running, { boardUpdatedAt: Date.now() });
      await vi.advanceTimersByTimeAsync(settleWait);
      expect(sessions).toHaveLength(beforeRestart + 3);
      await supervisor.dispose(); // 깨운 턴이 끝나기 전에 꺼진다.
      expect(h.store.transcriptRead("t1").entries.slice(-2)).toMatchObject([{ kind: "unheard", codes: ["settled"], objectiveIds: [running.id] }, { kind: "session", event: "stopped" }]);
      supervisor = make(); supervisor.sync("restart");
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(sessions).toHaveLength(beforeRestart + 4);
      expect(wakes().at(-1)).toMatchObject({ reasons: ["settled:1"] });
      expect(sessions.at(-1)!.sent[0]).toContain("waits on you: awaiting review");
      sessions.at(-1)!.finish(); await vi.advanceTimersByTimeAsync(10);
      await supervisor.dispose();
      supervisor = make(); supervisor.sync("restart");
      await vi.advanceTimersByTimeAsync(settleWait * 2);
      expect(sessions).toHaveLength(beforeRestart + 4);
      await supervisor.dispose();
      // 검토 대기로 둔 Swarm 은 지휘관이 말을 주고받고 다시 쉬어도 같은 보고로 되풀이해 깨우지 않고, 전하기 전에 거둔 깨움과 새 보고는 깨운다.
      Object.assign(running, { executionMode: "swarm", stoppedAt: null, swarmReport: { at: 1, by: "commander", summary: ["First"], files: [] } });
      supervisor = make(); supervisor.sync("restart");
      await vi.advanceTimersByTimeAsync(settleWait);
      const talk = async () => { commanderActivity = "running"; await vi.advanceTimersByTimeAsync(SETTLE_CHECK_MS); commanderActivity = "idle"; };
      const swarmWakes = wakes().length;
      Object.assign(running, { swarmReport: { ...running.swarmReport!, at: 2 } });
      await vi.advanceTimersByTimeAsync(SETTLE_CHECK_MS);
      await talk(); // 묶는 동안 지휘관이 다시 일해 깨움을 거둔다.
      await vi.advanceTimersByTimeAsync(settleWait);
      expect(wakes()).toHaveLength(swarmWakes + 1);
      sessions.at(-1)!.finish(); await vi.advanceTimersByTimeAsync(10);
      await talk();
      await vi.advanceTimersByTimeAsync(settleWait * 2);
      expect(wakes()).toHaveLength(swarmWakes + 1);
      Object.assign(running, { swarmReport: { ...running.swarmReport!, at: 3 } });
      await vi.advanceTimersByTimeAsync(settleWait);
      expect(wakes()).toHaveLength(swarmWakes + 2);
      sessions.at(-1)!.finish(); await vi.advanceTimersByTimeAsync(10);
      await supervisor.dispose();
      const beforeResume = sessions.length;
      // 스스로 잇지 못한 목표는 진행 상태뿐이어도 별도의 resume-failed 경로로 알린다.
      Object.assign(running, { awaitingReview: false, personHolds: [], executionMode: "members", swarmReport: undefined });
      resumeFailures.push({ objectiveId: running.id, title: running.title, error: "resume unavailable" });
      supervisor = make(); supervisor.sync("restart");
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(sessions).toHaveLength(beforeResume + 1);
      expect(wakes().at(-1)).toMatchObject({ reasons: ["resume-failed:1"] });
      sessions.at(-1)!.finish(); await vi.advanceTimersByTimeAsync(settleWait * 2);
      expect(sessions.at(-1)!.sent).toHaveLength(1);
      await supervisor.dispose();
      // 미응답 자문은 진행 게이트가 아니다. 새 감시는 그 질문 id만 한 번 깨우고, 같은 감시의 반복 사건·점검은 깨우지 않는다.
      const ask = { id: "c-ask", question: "Which constraint still holds?", at: 1, by: "commander" as const };
      Object.assign(running, { awaitingReview: false, awaitingHandoff: false, planning: false, commenced: true, missions: [{ id: "m1", text: "x", done: true }], consultations: [ask] });
      const consultationWakes = () => wakes().filter((entry) => entry.kind === "wake" && entry.reasons.some((reason) => reason === "consultation" || reason.startsWith("consultation:")));
      supervisor = make(); supervisor.sync("restart");
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(consultationWakes()).toHaveLength(1);
      expect(sessions.at(-1)!.sent[0]).toContain(`Commander question ${ask.id}: ${JSON.stringify(ask.question)}`);
      const afterAsk = sessions.length;
      sessions.at(-1)!.finish(); await vi.advanceTimersByTimeAsync(10);
      for (const listener of boardListeners) listener({ op: "upsert", commodoreId: "t1", objectiveId: running.id });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      await vi.advanceTimersByTimeAsync(settleWait);
      expect(sessions).toHaveLength(afterAsk);
      expect(consultationWakes()).toHaveLength(1);
      await supervisor.dispose();
      // clear는 coalesce 전 질문을 끊고 감시를 새로 세운다. 미응답 질문은 그 감시에서 한 번 돌아온다.
      ask.question = "긴 질문 ".repeat(301);
      supervisor = make(); supervisor.sync("restart");
      await vi.advanceTimersByTimeAsync(10);
      await supervisor.clear("t1");
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(consultationWakes()).toHaveLength(1);
      expect(sessions.at(-1)!.sent[0]).toContain("c-ask");
      sessions.at(-1)!.finish(); await vi.advanceTimersByTimeAsync(10);
      const afterClear = sessions.length;
      expect(sessions.at(-1)!.sent[0]).toContain(ask.question.slice(0, 40));
      expect(sessions.at(-1)!.sent[0]).not.toContain(ask.question.slice(0, 201));
      expect(sessions.at(-1)!.sent[0]).toContain("section consultations");
      ask.question = "긴 질문 ".repeat(300);
      await supervisor.dispose();
      supervisor = make(); supervisor.sync("restart");
      await vi.advanceTimersByTimeAsync(10);
      expect(sessions).toHaveLength(afterClear);
      await supervisor.dispose();
      supervisor = make(); supervisor.sync("restart");
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(consultationWakes()).toHaveLength(2);
      expect(sessions.at(-1)!.sent[0]).toContain(ask.question);
      sessions.at(-1)!.finish(); await vi.advanceTimersByTimeAsync(10);
      await supervisor.dispose();
      Object.assign(ask, { reply: { kind: "no-additional-advice", at: 2, by: { kind: "commodore", commodoreId: "t1" } } });
      const beforeAnswered = sessions.length;
      supervisor = make(); supervisor.sync("restart");
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(sessions).toHaveLength(beforeAnswered);
      expect(consultationWakes()).toHaveLength(2);

      // 검토 입력을 보낸 턴이 중단되면 그사이 완료된 목표의 열린 후보를 잃지 않는다.
      commanderActivity = "running";
      Object.assign(running, { awaitingReview: true, boardUpdatedAt: Date.now(), followups: [{ id: "unheard", state: "open", rev: 1, title: "Unheard" }] });
      for (const listener of boardListeners) listener({ op: "upsert", commodoreId: "t1", objectiveId: running.id });
      commanderActivity = "idle";
      await vi.advanceTimersByTimeAsync(settleWait);
      expect(sessions.at(-1)!.sent.at(-1)).toContain("Unheard");
      Object.assign(running, { awaitingReview: false, done: { at: Date.now(), by: "human" } });
      for (const listener of boardListeners) listener({ op: "upsert", commodoreId: "t1", objectiveId: running.id });
      await supervisor.stopTurn("t1");
      h.store.transcriptAppend("t1", { kind: "message", text: "Resume." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(wakes().at(-1)?.reasons).toContain("followup:1");
      sessions.at(-1)!.finish(); await vi.advanceTimersByTimeAsync(settleWait);
      expect(wakes().filter((entry) => entry.reasons.includes("followup:1"))).toHaveLength(1);
      await supervisor.dispose();
    } finally { vi.useRealTimers(); }
  });

  it("closes a late-opening session without sending a turn after the board becomes unavailable", async () => {
    vi.useFakeTimers();
    const h = harness(Date.now);
    h.store.setDescription("t1", "Wait for the board.");
    let available = true;
    let release: (() => void) | undefined;
    const sent = vi.fn(), disposed = vi.fn();
    const agent: AgentHost = { createSession: async () => {
      await new Promise<void>((resolve) => { release = resolve; });
      return { send: async () => { sent(); }, steer: () => false, cancel() {}, dispose: async () => { disposed(); } };
    } };
    const supervisor = createHostSupervisor({ store: h.store, agent, experiments: h.experiments, theaterIds: () => [], cwd: () => h.objectivesDir, theater: () => null,
      board: () => available ? ({ tools: () => [], watch: () => ({ dispose() {}, recount: () => new Map(), empty: () => false, scope: () => null, brief: () => null, attribute: (tool) => tool }), objective: () => null }) : null, emit: () => {},
    });
    try {
      supervisor.sync("restart");
      h.store.transcriptAppend("t1", { kind: "message", text: "Start a turn." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(release).toBeDefined();
      available = false; supervisor.sync(); release!();
      await vi.advanceTimersByTimeAsync(1);
      expect(sent).not.toHaveBeenCalled();
      expect(disposed).toHaveBeenCalledTimes(1);
      expect(supervisor.status("t1")).toBeNull();
    } finally { release?.(); await supervisor.dispose(); vi.useRealTimers(); }
  });

  it("rotates silently after idle expiry but keeps Commodore SDK memory off independently of future Commander policy", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-03T12:00:00Z"));
    const h = harness();
    h.setExperiments({ commodore: true });
    const sessions: { sent: string[]; disposed: boolean; autoMemoryEnabled: boolean | undefined }[] = [];
    let whileSending: (() => void) | undefined;
    const steered: string[] = [];
    const agent: AgentHost = { createSession: async (options) => {
      const entry = { sent: [] as string[], disposed: false, autoMemoryEnabled: options.autoMemoryEnabled };
      sessions.push(entry);
      return {
        send: async (text) => {
          if (typeof text !== "string") throw new Error("Expected text-only turn");
          entry.sent.push(text);
          const callback = whileSending;
          whileSending = undefined;
          callback?.();
          options.onEvent?.({ kind: "text", text: "ok" });
          options.onEvent?.({ kind: "result", isError: false, source: "message", usage: { inputTokens: 2_000, outputTokens: 10, contextTokens: 1_000 } });
        },
        steer: (text) => { steered.push(String(text)); return true; }, cancel() {}, dispose: async () => { entry.disposed = true; },
      };
    } };
    let revision = 0;
    const supervisor = createHostSupervisor({ accountRevision: () => revision, store: h.store, agent, experiments: h.experiments, theaterIds: () => [], cwd: () => h.objectivesDir, theater: () => null,
      board: () => ({ tools: () => [], watch: () => ({ dispose() {}, recount: () => new Map(), empty: () => false, scope: () => null, brief: () => null, attribute: (tool) => tool }), objective: () => null }), emit: () => {},
    });
    const tokens = () => h.store.transcriptRead("t1").entries.flatMap((entry) => entry.kind === "wake" ? [entry.reasons] : []);
    const sessionEvents = () => h.store.transcriptRead("t1").entries.flatMap((entry) => entry.kind === "session" ? [entry.event] : []);
    try {
      h.store.transcriptAppend("t1", { kind: "message", text: "First." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(sessions).toHaveLength(1);
      expect(sessions[0]!.sent).toHaveLength(1);
      // 1시간 유휴 만료 — 다음 턴 없이 백그라운드 타이머로 기존 세션을 회수한다.
      await vi.advanceTimersByTimeAsync(COMMODORE_IDLE_ROTATE_MS + 1);
      expect(sessions[0]!.disposed).toBe(true);
      expect(sessions).toHaveLength(1);
      expect(supervisor.status("t1")).toMatchObject({ phase: "idle" });
      expect(supervisor.status("t1")?.session).toBeUndefined();
      // 회수 뒤 후속 메시지 — 새 세션으로 열되 교대 알림 턴은 세우지 않는다.
      h.store.transcriptAppend("t1", { kind: "message", text: "Second." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(sessions).toHaveLength(2);
      expect(sessions[0]!.disposed).toBe(true);
      expect(sessionEvents()).toEqual(["opened", "replaced"]);
      expect(tokens().at(-1)).toEqual(["message"]);
      expect(tokens().flat()).not.toContain("rotated");
      expect(sessions[0]!.sent).toHaveLength(1);
      expect(sessions[1]!.sent).toHaveLength(1);
      expect(sessions[1]!.sent[0]).toContain("This is a replacement session. Summary of your recent actions");
      expect(supervisor.status("t1")).toMatchObject({ phase: "idle" });
      expect(sessions[1]!.autoMemoryEnabled).toBe(false);
      // Changing accounts retires the old child before it can receive another message.
      const previous = sessions.at(-1)!;
      whileSending = () => {
        revision++;
        h.store.transcriptAppend("t1", { kind: "message", text: "After account switch." });
      };
      h.store.transcriptAppend("t1", { kind: "message", text: "Last turn on the old account." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS * 2 + 10);
      expect(steered).toEqual([]);
      expect(previous.disposed).toBe(true);
      expect(previous.sent.join("")).not.toContain("After account switch.");
      expect(sessions.at(-1)!.sent[0]).toContain("After account switch.");
    } finally { await supervisor.dispose(); vi.useRealTimers(); }
  });

  it("protects active turns, background consolidation, open asks, and preserved pending input from idle reclaim while keeping scheduled routine wakes", async () => {
    vi.useFakeTimers();
    const startAt = Date.UTC(2026, 9, 3, 12, 0, 0);
    vi.setSystemTime(startAt);
    const h = harness(() => Date.now());
    h.setExperiments({ commodore: true });
    let holdTurn: (() => void) | null = null;
    let holdNextTurn = false;
    let holdConsolidation: (() => void) | null = null;
    const releaseTurn = () => { const release = holdTurn; holdTurn = null; release?.(); };
    const releaseConsolidation = () => { const release = holdConsolidation; holdConsolidation = null; release?.(); };
    const sessions: { sent: string[]; disposed: boolean; emit: (event: AgentEvent) => void }[] = [];
    const agent: AgentHost = {
      createSession: async (options) => {
        const entry = { sent: [] as string[], disposed: false, emit: (event: AgentEvent) => options.onEvent?.(event) };
        sessions.push(entry);
        return {
          send: async (text) => {
            if (typeof text !== "string") throw new Error("Expected text-only turn");
            entry.sent.push(text);
            if (holdNextTurn) {
              holdNextTurn = false;
              await new Promise<void>((resolve) => { holdTurn = resolve; });
            }
            options.onEvent?.({ kind: "text", text: "ok" });
            options.onEvent?.({ kind: "result", isError: false, source: "message", usage: { inputTokens: 1_000, outputTokens: 10, contextTokens: 1_000 } });
          },
          steer: () => false,
          cancel() {
            releaseTurn();
          },
          dispose: async () => { entry.disposed = true; },
        };
      },
    };
    const isolatedAgent = {
      createSession: async (options: { onEvent?: (event: unknown) => void }) => ({
        send: async () => {
          await new Promise<void>((resolve) => { holdConsolidation = resolve; });
          options.onEvent?.({ kind: "text", text: JSON.stringify({ summary: "ok", actions: [] }) });
          options.onEvent?.({ kind: "result", isError: false, source: "message" });
        },
        cancel() { releaseConsolidation(); },
        dispose: async () => {},
      }),
    };
    const supervisor = createHostSupervisor({
      store: h.store,
      agent,
      isolatedAgent: isolatedAgent as never,
      memoryConsolidationTimeoutMs: COMMODORE_IDLE_ROTATE_MS * 2,
      experiments: h.experiments,
      theaterIds: () => [],
      cwd: () => h.objectivesDir,
      theater: () => null,
      board: () => ({ tools: () => [], watch: () => ({ dispose() {}, recount: () => new Map(), empty: () => false, scope: () => null, brief: () => null, attribute: (tool) => tool }), objective: () => null }),
      emit: () => {},
    });
    const tokens = () => h.store.transcriptRead("t1").entries.flatMap((entry) => entry.kind === "wake" ? [entry.reasons] : []);
    const sessionEvents = () => h.store.transcriptRead("t1").entries.flatMap((entry) => entry.kind === "session" ? [entry.event] : []);
    try {
      // 1. 진행 중 턴은 60분이 지나도 회수되지 않는다.
      holdNextTurn = true;
      h.store.transcriptAppend("t1", { kind: "message", text: "Long turn." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(sessions).toHaveLength(1);
      expect(supervisor.status("t1")?.phase).toBe("turn");
      await vi.advanceTimersByTimeAsync(COMMODORE_IDLE_ROTATE_MS + 5_000);
      expect(sessions[0]!.disposed).toBe(false);
      expect(supervisor.status("t1")?.phase).toBe("turn");
      releaseTurn();
      await vi.advanceTimersByTimeAsync(0);
      expect(supervisor.status("t1")?.phase).toBe("idle");

      // 2. 미응답 질문(asks)이 열려 있으면 60분이 지나도 회수·유휴 교대되지 않고, 질문을 거두면 회수된다.
      const { ask } = h.store.askAdd("t1", {
        reason: "Need direction",
        objective: null,
        questions: [{ text: "Proceed?", options: [{ label: "Yes" }] }],
      });
      await vi.advanceTimersByTimeAsync(COMMODORE_IDLE_ROTATE_MS + 1);
      expect(sessions[0]!.disposed).toBe(false);
      // 미응답 질문이 서 있는 상태에서 60분 이후 후속 깨움이 와도 idleExpired가 세션을 폐기하지 않는다.
      h.store.transcriptAppend("t1", { kind: "message", text: "Ping while ask open." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(sessions).toHaveLength(1);
      expect(sessions[0]!.disposed).toBe(false);
      await vi.advanceTimersByTimeAsync(COMMODORE_IDLE_ROTATE_MS + 1);
      expect(sessions[0]!.disposed).toBe(false);
      h.store.askWithdraw("t1", ask.id);
      await vi.advanceTimersByTimeAsync(1);
      expect(sessions[0]!.disposed).toBe(true);

      // 2b. 자식의 백그라운드 작업(Bash run_in_background 등)이 살아 있으면 60분 유휴 회수와 후속 깨움의 idleExpired 교대를 모두 막고, 완료 뒤 회수된다.
      h.store.transcriptAppend("t1", { kind: "message", text: "Start background task." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(sessions).toHaveLength(2);
      sessions[1]!.emit({ kind: "background-tasks", active: true });
      await vi.advanceTimersByTimeAsync(COMMODORE_IDLE_ROTATE_MS + 1);
      expect(sessions[1]!.disposed).toBe(false);
      // 60분 만료 뒤 후속 메시지가 와도 살아 있는 백그라운드 작업 때문에 세션을 폐기·교대하지 않는다.
      h.store.transcriptAppend("t1", { kind: "message", text: "Status check during background task." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(sessions).toHaveLength(2);
      expect(sessions[1]!.disposed).toBe(false);
      // 다시 60분이 지나도 작업이 끝나기 전엔 유지되고, 작업 종료 신호가 오면 회수된다.
      await vi.advanceTimersByTimeAsync(COMMODORE_IDLE_ROTATE_MS + 1);
      expect(sessions[1]!.disposed).toBe(false);
      sessions[1]!.emit({ kind: "background-tasks", active: false });
      await vi.advanceTimersByTimeAsync(1);
      expect(sessions[1]!.disposed).toBe(true);

      // 3. 백그라운드 메모리 정리가 실행 중이면 60분이 지나도 회수되지 않고, 완료 후 회수된다.
      h.store.transcriptAppend("t1", { kind: "message", text: "Second session." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(sessions).toHaveLength(3);
      expect(sessions[2]!.disposed).toBe(false);
      h.store.memory.save("t1", { branch: "lessons", topic: "ops", slug: "idle", title: "Idle rule", description: "Protect work", why: "Keep state", how: "Check active", sources: [{ objectiveId: "o1", title: "Objective 1" }] });
      const started = supervisor.consolidateMemory("t1");
      expect(started.status).toBe("started");
      await vi.advanceTimersByTimeAsync(COMMODORE_IDLE_ROTATE_MS + 1);
      expect(sessions[2]!.disposed).toBe(false);
      releaseConsolidation();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(sessions[2]!.disposed).toBe(true);

      // 4. 예약 루틴이 90분 뒤에 잡혀 있어도 60분에 먼저 회수되고, 90분에 기존 조용한 회전 규칙으로 깨어난다.
      const routineAt = Date.now() + COMMODORE_IDLE_ROTATE_MS + 30 * 60_000;
      h.store.routineAdd("t1", { name: "Check board", task: "Inspect open objectives", schedule: { kind: "once", at: routineAt } });
      h.store.transcriptAppend("t1", { kind: "message", text: "Third session." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(sessions).toHaveLength(4);
      await vi.advanceTimersByTimeAsync(COMMODORE_IDLE_ROTATE_MS + 1);
      expect(sessions[3]!.disposed).toBe(true);
      expect(sessions).toHaveLength(4);
      await vi.advanceTimersByTimeAsync(30 * 60_000 + COALESCE_MS + 1);
      expect(sessions).toHaveLength(5);
      expect(tokens().at(-1)).toEqual(["routine"]);
      expect(tokens().flat()).not.toContain("rotated");
      expect(sessionEvents().at(-1)).toBe("replaced");
      expect(sessions[4]!.sent[0]).toContain("This is a replacement session. Summary of your recent actions");

      // 5. stopTurn 뒤 보존된 대기 입력이 남아 있으면 60분이 지나도 회수하지 않는다.
      holdNextTurn = true;
      h.store.transcriptAppend("t1", { kind: "message", text: "Turn to stop." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      h.store.transcriptAppend("t1", { kind: "message", text: "Queued during stop." });
      await supervisor.stopTurn("t1");
      expect(supervisor.status("t1")?.phase).toBe("idle");
      await vi.advanceTimersByTimeAsync(COMMODORE_IDLE_ROTATE_MS + 1);
      expect(sessions[4]!.disposed).toBe(false);
    } finally {
      releaseTurn();
      releaseConsolidation();
      await supervisor.dispose();
      vi.useRealTimers();
    }
  });

  it("leaves the compact point unset on 500k-or-smaller windows", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-03T12:00:00Z"));
    const h = harness();
    h.setExperiments({ commodore: true });
    h.store.setCoordinates("t1", { model: "test-200k", effort: "medium" });
    const sessions: { options: AgentSessionOptions; sent: string[]; disposed: boolean }[] = [];
    const agent: AgentHost = { createSession: async (options) => {
      const entry = { options, sent: [] as string[], disposed: false };
      sessions.push(entry);
      return {
        send: async (text) => {
          if (typeof text !== "string") throw new Error("Expected text-only turn");
          entry.sent.push(text);
          options.onEvent?.({ kind: "text", text: "ok" });
          options.onEvent?.({ kind: "result", isError: false, source: "message", usage: { inputTokens: 1_000, outputTokens: 10, contextTokens: 1_000 } });
        },
        steer: () => false, cancel() {}, dispose: async () => { entry.disposed = true; },
      };
    } };
    const supervisor = createHostSupervisor({ store: h.store, agent, experiments: h.experiments, theaterIds: () => [], cwd: () => h.objectivesDir, theater: () => null,
      board: () => ({ tools: () => [], watch: () => ({ dispose() {}, recount: () => new Map(), empty: () => false, scope: () => null, brief: () => null, attribute: (tool) => tool }), objective: () => null }), emit: () => {},
    });
    try {
      // 경계 — 상한 이하의 창은 지점을 덮지 않고 모델 기본 정책을 따른다. 상한을 넘는 창만 상한 지점을 받는다.
      // 미터에는 모델 기본 지점(창 − 33k)을 보여준다.
      expect(commodoreCompactAt(200_000)).toBeNull();
      expect(commodoreCompactAt(500_000)).toBeNull();
      expect(commodoreCompactAt(524_288)).toBe(500_000);
      expect(commodoreCompactAt(1_000_000)).toBe(500_000);
      h.store.transcriptAppend("t1", { kind: "message", text: "Hello." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(sessions).toHaveLength(1);
      expect(sessions[0]!.options.compactAt).toBeUndefined();
      expect(sessions[0]!.sent).toHaveLength(1);
      expect(supervisor.status("t1")).toMatchObject({ phase: "idle", context: { window: 200_000, inputTokens: 1_000, compactAt: 167_000 } });
    } finally { await supervisor.dispose(); vi.useRealTimers(); }
  });

  it("restores on register, coalesces events without periodic wakes, retries failures, compacts long sessions and preserves input on shutdown", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-03T12:00:00Z"));
    try {
      const h = harness();
      // Theater 모델은 Gateway에서 꺼져 있다 — 저장값은 그대로 두고 로스터 폴백(sonnet)으로 열며 그 사실을 기록에 남긴다.
      h.setExperiments({ commodore: true });
      h.store.setCoordinates("t1", { model: "codex--gpt-6-luna", effort: "medium" });
      const sonnetRow = { id: "sonnet", label: "Sonnet", launch: { model: "sonnet" }, chips: ["low", "medium", "high", "xhigh", "max"].map((effort) => ({ id: effort, label: effort, launch: { model: "sonnet", effort } })) };
      // 설치된 Claude Code가 별칭을 푸는 정식 id — 사령관은 그 id로 열고, 회전은 별칭 좌표로 판정한다.
      const models = {
        resolve: (stored: ModelCoordinate, _target: unknown, fallback?: ModelCoordinate) => ({ ...resolveRosterCoordinate([{ id: "provider:claude", label: "Claude", rows: [sonnetRow] }], stored, fallback ?? { model: "sonnet" }), wireModel: "sonnet" }),
        pinClaudeVersion: async (model: string) => model === "sonnet" ? "claude-sonnet-installed" : model,
      };
      h.store.setLanguage("t1", "ko");
      const theaterRoot = path.join(h.objectivesDir, "..", "..", "..", "theater");
      fs.mkdirSync(theaterRoot, { recursive: true });
      const sessions: { options: AgentSessionOptions; sent: string[]; disposed: boolean }[] = [];
      let fail: string | null = null;
      let inputTokens = 1_000;
      let compaction: { readonly preTokens: number; readonly postTokens: number } | null = null;
      let compactionFails = false;
      let holdTurn = false;
      let completeOnCancel = false;
      let cancelTurn: (() => void) | undefined;
      const agent: AgentHost = {
        createSession: async (options) => {
          const entry = { options, sent: [] as string[], disposed: false };
          sessions.push(entry);
          return {
            send: async (text) => {
              if (typeof text !== "string") throw new Error("Expected text-only turn"); entry.sent.push(text);
              if (fail) throw new Error(fail);
              if (holdTurn) {
                await new Promise<void>((resolve) => { cancelTurn = () => { options.onEvent?.(completeOnCancel ? { kind: "result", isError: false, source: "message" } : { kind: "cancelled" }); cancelTurn = undefined; resolve(); }; });
                return;
              }
              if (compaction) { options.onEvent?.({ kind: "compacted", trigger: "auto", ...compaction }); compaction = null; }
              // 요약이 실패한 채 창을 넘긴 세션 — Claude Code(2.1.296 실측)는 압축 실패를 알리고 턴을 오류로 끝내며, 다음 턴도 같다.
              if (compactionFails) {
                options.onEvent?.({ kind: "compact-failed" });
                options.onEvent?.({ kind: "result", isError: true, source: "message", detail: "Prompt is too long · automatic compaction failed", usage: { inputTokens: 0, outputTokens: 0, contextTokens: 0 } });
                return;
              }
              options.onEvent?.({ kind: "text", text: "ok" });
              // 턴 합계(inputTokens)는 도구 호출마다 다시 더해진 값이고, 대화 크기는 마지막 호출의 입력(contextTokens)이다.
              options.onEvent?.({ kind: "result", isError: false, source: "message", usage: { inputTokens: inputTokens * 2, outputTokens: 10, costUsd: 0.01, contextTokens: inputTokens } });
            },
            steer: () => false, cancel: () => cancelTurn?.(),
            dispose: async () => { entry.disposed = true; },
          };
        },
      };
      const objectives: Objective[] = [];
      const boardListeners: ((event: ObjectiveEvent) => void)[] = [];
      const commanderActivity = new Map<string, "running" | "background">();
      // 띄운 적 없는 목표 — 관측이 없으니 그룹 대화도 없다.
      const sessionless = new Set<string>();
      const runs: CommodoreEvent[] = [];
      const restNotices: string[] = [];
      const supervisor = createCommodoreSupervisor({
        store: h.store, agent, experiments: () => h.experiments(), models, theater: () => ({ label: "fleet-harness", root: theaterRoot }),
        objectives: () => objectives, subscribeObjectives: (listener) => { boardListeners.push(listener); return () => undefined; },
        // 사령관의 보드 쓰기 — 개시하면 그 목표가 진행 중이 되고 사건이 난다(실제 도구처럼 쓰는 동안).
        // 지휘관이 일하는 동안의 개시는 실제 도구처럼 objective_busy 로 거절된다.
        boardTools: () => [{ name: "console_objectives_detail", description: "", inputSchema: {}, execute: async (args) => {
          const target = objectives.find((objective) => objective.id === (args as { objectiveId?: string }).objectiveId);
          if (target && commanderActivity.has(target.id)) return { content: [], structuredContent: { error: "objective_busy", retryWhen: "commander_turn_end" }, isError: true };
          if (target) { (target as unknown as { commenced: boolean }).commenced = true; for (const listener of boardListeners) listener({ op: "upsert", commodoreId: "t1", objectiveId: target.id }); }
          return { content: [] };
        } }], observe: restClock((id) => sessionless.has(id) ? null : ({ lifecycle: "live", activity: commanderActivity.get(id) ?? "idle", surface: "chat", supportedActions: [], attention: { kind: "none" }, output: { revision: 0, outcome: "none" } } as never)),
        notifyCommanderRest: async (id) => { restNotices.push(id); return true; },
        emit: (event) => { if (event.op === "run") runs.push(event); },
      });
      const tokens = () => h.store.transcriptRead("t1").entries.flatMap((entry) => entry.kind === "wake" ? [entry.reasons] : []);
      const sessionEvents = () => h.store.transcriptRead("t1").entries.flatMap((entry) => entry.kind === "session" ? [entry.event] : []);

      // 등록 복원 — 재시작 자체는 깨움이 아니다. 지난 실행이 종료를 남기지 못하고 끝났으면(열린 세션이 마지막) 무엇을 듣지 못했는지
      // 모르므로 빈 보드도 다시 알린다.
      h.store.transcriptAppend("t1", { kind: "session", event: "opened", model: "claude-sonnet-installed", effort: "medium" });
      supervisor.sync("restart");
      expect(supervisor.status("t1")).toMatchObject({ phase: "idle" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(sessions).toHaveLength(1);
      expect(sessions[0]!.options).toMatchObject({ model: "claude-sonnet-installed", effort: "medium" });
      expect(sessions[0]!.options.systemPrompt).toContain("read in Korean,");
      expect(tokens()).toEqual([["empty"]]);
      expect(sessionEvents()).toEqual(["opened", "restarted"]);
      expect(h.store.transcriptRead("t1").entries.findLast((entry) => entry.kind === "session")).toMatchObject({ reason: "fallback:model_off:sonnet[1m]" });
      expect(h.store.read("t1")?.model).toBe("codex--gpt-6-luna");
      expect(sessions[0]!.sent[0]).toContain("the board has no open objective you operate");
      expect(sessions[0]!.sent[0]).not.toContain("Console restarted");
      expect(supervisor.status("t1")!.nextWakeAt).toBeUndefined();
      expect(h.store.read("t1")!.run).toMatchObject({ session: 1, costUsd: 0.01 });

      // 지시·메시지 — 몇 초 안의 이유는 한 턴으로, 메시지는 본문째. 설명 변경은 새 세션의 시스템 프롬프트에 실린다.
      h.store.setDescription("t1", "Ship remote first.");
      h.store.transcriptAppend("t1", { kind: "message", text: "Keep objectives small." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(tokens().at(-1)).toEqual(["description", "message", "rotated"]);
      expect(sessions).toHaveLength(2);
      expect(sessions[0]!.disposed).toBe(true);
      const currentSession = sessions[1]!;
      expect(currentSession.options.systemPrompt).toContain("# Description\n```markdown\nShip remote first.\n```");
      const note = currentSession.sent.at(-1)!;
      expect(note).toContain("description changed: rev 1; the person sent you a message");
      expect(note).toContain("> Keep objectives small.");
      expect(note).not.toContain("Ship remote first.");

      // 보드 — 기준 제안과 단계 이동은 그룹이 일하는 동안 깨우지 않는다. 결정 요청은 더 이상 대기 이유가 아니다.
      const settleWait = SETTLE_MS + SETTLE_CHECK_MS + COALESCE_MS + 10;
      const turnsBeforeBoard = currentSession.sent.length;
      commanderActivity.set("o1", "running");
      const requestSource = { kind: "taskforce", taskforceId: randomUUID(), seq: 7 };
      objectives.push({ id: "o1", theaterId: "t1", title: "Remote pairing", requestSource, createdAt: Date.now(), done: null, removed: null, commenced: false, planning: true, members: [], awaitingReview: false, awaitingHandoff: false, criteriaProposals: [{ id: "c1" }], followups: [], followupBatches: [], personHolds: [], missions: [{ id: "m1", text: "x", done: false }] } as unknown as Objective);
      for (const listener of boardListeners) listener({ op: "upsert", commodoreId: "t1", objectiveId: "o1" });
      await vi.advanceTimersByTimeAsync(settleWait);
      expect(currentSession.sent).toHaveLength(turnsBeforeBoard);
      Object.assign(objectives[0]!, { boardUpdatedAt: Date.now() });
      for (const listener of boardListeners) listener({ op: "upsert", commodoreId: "t1", objectiveId: "o1" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(currentSession.sent).toHaveLength(turnsBeforeBoard);
      // 구상 결과가 있어도 백그라운드 작업은 기다린다. 끝나면 두 번의 유휴 확인과 묶음 한 번이면 충분하다.
      commanderActivity.set("o1", "background");
      await vi.advanceTimersByTimeAsync(settleWait);
      expect(currentSession.sent).toHaveLength(turnsBeforeBoard);
      // 다른 목표가 계속 일해도 기다리지 않는다. 확인 중에 온 사람의 말은 원래 시각에 보고와 함께 간다.
      const original = objectives[0]!;
      objectives[0] = { ...original, extensionActive: true, extensions: [{ n: 1, missionIds: ["old"] }],
        missions: [{ id: "old", title: "Earlier round", done: false }, { id: "done", title: "Finished", done: true },
          { id: "new", title: "Test pairing", done: false }, { id: "verify", title: "Verify reconnect", done: false }],
        criteriaProposals: [{ id: "p1", kind: "add", text: "A paired device can reconnect." }] } as unknown as Objective;
      objectives.push({ ...objectives[0]!, id: "working", planning: false, commenced: true, criteriaProposals: [] });
      commanderActivity.set("working", "running");
      commanderActivity.delete("o1");
      await vi.advanceTimersByTimeAsync(SETTLE_CHECK_MS);
      h.store.transcriptAppend("t1", { kind: "message", text: "Check the proposal." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(tokens().at(-1)).toEqual(["message", "settled:1"]);
      expect(currentSession.sent.at(-1)).toContain("Check the proposal.");
      const plan = currentSession.sent.at(-1)!;
      expect(plan).toContain("Test pairing");
      expect(plan).toContain("Verify reconnect");
      expect(plan).toContain("A paired device can reconnect.");
      expect(plan).not.toMatch(/Earlier round|Finished/);
      objectives[0] = original;
      objectives.pop();
      commanderActivity.delete("working");
      expect(currentSession.sent).toHaveLength(turnsBeforeBoard + 1);
      await vi.advanceTimersByTimeAsync(settleWait);
      expect(currentSession.sent).toHaveLength(turnsBeforeBoard + 1);
      // 결정 이후 보드가 앞으로 가면 새 대기 항목은 여전히 그룹이 쉴 때 싣는다.
      commanderActivity.set("o1", "running");
      Object.assign(objectives[0]!, { criteriaProposals: [{ id: "c2" }], boardUpdatedAt: Date.now() });
      for (const listener of boardListeners) listener({ op: "upsert", commodoreId: "t1", objectiveId: "o1" });
      await vi.advanceTimersByTimeAsync(settleWait);
      expect(currentSession.sent).toHaveLength(turnsBeforeBoard + 1);
      commanderActivity.delete("o1");
      // 이미 묶음에 든 뒤 백그라운드 작업이 보이면 빈 턴을 열지 않고 실제 종료를 기다린다.
      await vi.advanceTimersByTimeAsync(2 * SETTLE_CHECK_MS);
      commanderActivity.set("o1", "background");
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(currentSession.sent).toHaveLength(turnsBeforeBoard + 1);
      commanderActivity.delete("o1");
      await vi.advanceTimersByTimeAsync(settleWait);
      expect(tokens().at(-1)).toEqual(["settled:1"]);
      expect(currentSession.sent.at(-1)).toContain(`1 objective group went idle: "Remote pairing".\n\nBoard at wake:\n- o1 "Remote pairing"\n  requestSource: ${JSON.stringify(requestSource)}\n  status: planning · missions 0/1 done\n  waits on you: criteria proposal\n  group: idle 0 min · commander idle · no members`);
      expect(currentSession.sent).toHaveLength(turnsBeforeBoard + 2);
      // 지휘관이 다시 일하는 동안의 개시는 objective_busy 로 거절된다 — 그 일이 끝나 대기 중이 되면 보드가 그대로여도 다시 깨운다.
      const board = currentSession.options.tools!.custom!.find((group) => group.tools.some((tool) => tool.name === "console_objectives_detail"))!.tools.find((tool) => tool.name === "console_objectives_detail")!;
      commanderActivity.set("o1", "running");
      expect(await board.execute({ action: "commence", objectiveId: "o1" }, { cwd: theaterRoot })).toMatchObject({ isError: true });
      commanderActivity.delete("o1");
      await vi.advanceTimersByTimeAsync(settleWait);
      expect(tokens().at(-1)).toEqual(["settled:1"]);
      expect(currentSession.sent).toHaveLength(turnsBeforeBoard + 3);
      // 구성원 실패는 보드 시계를 옮기지 않아도 새 실패로 다시 깨운다.
      Object.assign(objectives[0]!, { members: [{ id: "w0", role: "implementer", sessionName: null, failure: { error: "rate_limit", consecutiveFailures: 1 } }] });
      await vi.advanceTimersByTimeAsync(SETTLE_CHECK_MS + COALESCE_MS + 10);
      expect(tokens().at(-1)).toEqual(["settled:1"]);
      expect(currentSession.sent.at(-1)).toContain("waits on you: criteria proposal, failed member turn");
      // 사령관 자신의 쓰기(개시)는 깨우지 않는다.
      Object.assign(objectives[0]!, { planning: false, criteriaProposals: [], members: [], boardUpdatedAt: Date.now() });
      await board.execute({ action: "commence", objectiveId: "o1" }, { cwd: theaterRoot });
      await vi.advanceTimersByTimeAsync(settleWait);
      expect(currentSession.sent).toHaveLength(turnsBeforeBoard + 4);

      // 다른 목표의 단계 이동은 깨우지 않고 다음 턴 요약에 실린다. 사람에게 넘긴 항목만 기다리며 멈춘 그룹도 깨우지 않는다.
      commanderActivity.set("o2", "running");
      objectives.push({ id: "o2", theaterId: "t1", title: "Lineup", createdAt: Date.now(), done: null, removed: null, commenced: false, planning: false, members: [], awaitingReview: false, awaitingHandoff: false, criteriaProposals: [], followups: [], followupBatches: [], personHolds: [], missions: [{ id: "m1", text: "x", done: false }] } as unknown as Objective);
      for (const listener of boardListeners) listener({ op: "upsert", commodoreId: "t1", objectiveId: "o2" });
      (objectives[1] as unknown as { commenced: boolean }).commenced = true;
      for (const listener of boardListeners) listener({ op: "upsert", commodoreId: "t1", objectiveId: "o2" });
      const hold = { target: "review", requestId: null, reason: "Product call", at: Date.now(), by: { kind: "commodore" }, settled: null as unknown };
      Object.assign(objectives[0]!, { awaitingReview: true, personHolds: [hold], boardUpdatedAt: Date.now() });
      for (const listener of boardListeners) listener({ op: "upsert", commodoreId: "t1", objectiveId: "o1" });
      await vi.advanceTimersByTimeAsync(settleWait);
      expect(currentSession.sent).toHaveLength(turnsBeforeBoard + 4);
      // 사람이 돌려주면 바로 깨우고, 그 목표의 요약과 깨우지 않은 이동이 함께 간다. 이후 같은 대기가 계속되면 또 깨우지 않는다.
      const annotation = '휴대폰에서 "대비"를\n다시 확인해 주세요.';
      hold.settled = { at: Date.now(), by: { kind: "person" }, outcome: "returned", annotation };
      for (const listener of boardListeners) listener({ op: "upsert", commodoreId: "t1", objectiveId: "o1" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(tokens().at(-1)).toEqual(["returned:1"]);
      const returned = currentSession.sent.at(-1)!;
      expect(returned).toContain(`Person's review annotation: ${JSON.stringify(annotation)}`);
      expect(returned).toContain(`- o1 "Remote pairing"\n  requestSource: ${JSON.stringify(requestSource)}\n  status: awaiting review · missions 0/1 done\n  waits on you: awaiting review\n  group: idle 0 min · commander idle · no members\n  since your last turn: in progress → awaiting review`);
      expect(returned).toContain('Other objectives moved since your last turn:\n- o2 "Lineup": new → lineup ready; lineup ready → in progress\n  requestSource: null');
      await vi.advanceTimersByTimeAsync(settleWait);
      expect(currentSession.sent).toHaveLength(turnsBeforeBoard + 5);

      // 사람이 만든 목표는 live로 나타나면 한 번 깨운다 — 일하는 이가 없어 settles로 이어질 수 없기 때문이다.
      // 단계 이동은 다음 턴 요약에 실리고, 개시 대기는 그룹이 대기 중이 되면 깨운다.
      // 범위 줄에는 목표 id·코드만 남는다.
      const human = { id: "o3", theaterId: "t1", title: "Person's own", createdAt: Date.now(), done: null, removed: null, commenced: false, planning: false, members: [], awaitingReview: false, awaitingHandoff: false, criteriaProposals: [], followups: [], followupBatches: [], personHolds: [], missions: [] as { id: string; text: string; done: boolean }[] } as unknown as Objective & { planning: boolean; missions: { id: string; text: string; done: boolean }[] };
      objectives.push(human);
      for (const listener of boardListeners) listener({ op: "upsert", commodoreId: "t1", objectiveId: "o3" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(tokens().at(-1)).toEqual(["status:1"]);
      expect(currentSession.sent.at(-1)).toContain('"Person\'s own" new → not started');
      expect(currentSession.sent).toHaveLength(turnsBeforeBoard + 6);
      human.planning = true;
      for (const listener of boardListeners) listener({ op: "upsert", commodoreId: "t1", objectiveId: "o3" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(currentSession.sent).toHaveLength(turnsBeforeBoard + 6);
      human.planning = false;
      for (const listener of boardListeners) listener({ op: "upsert", commodoreId: "t1", objectiveId: "o3" });
      human.missions.push({ id: "m1", text: "x", done: false });
      for (const listener of boardListeners) listener({ op: "upsert", commodoreId: "t1", objectiveId: "o3" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(currentSession.sent).toHaveLength(turnsBeforeBoard + 6);
      await vi.advanceTimersByTimeAsync(settleWait);
      expect(tokens().at(-1)).toEqual(["settled:1"]);
      expect(currentSession.sent.at(-1)).toContain('"Person\'s own"');
      const entries = h.store.transcriptRead("t1").entries;
      expect(entries.at(-1)).toMatchObject({ kind: "result" });
      expect(entries.slice(-4, -2)).toMatchObject([{ kind: "wake", reasons: ["settled:1"] }, { kind: "wake-scope", woke: [{ id: "o3", codes: ["settled"] }] }]);
      expect(currentSession.sent).toHaveLength(turnsBeforeBoard + 7);
      // 사령관이 만든 목표와 사령관이 고른 후속은 제가 한 일이라 나타나도 깨우지 않고, 선 대기는 같이 깨운다.
      // 끝난 채로 나타난 목표도 moves에만 싣는다.
      const made = { id: "o4", theaterId: "t1", title: "Made by Commodore", createdAt: Date.now(), done: null, removed: null, commenced: false, planning: false, members: [], awaitingReview: false, awaitingHandoff: false, criteriaProposals: [], followups: [], followupBatches: [], personHolds: [], missions: [{ id: "m1", text: "x", done: false }], addedBy: { kind: "commodore", commodoreId: "t1" } } as unknown as Objective;
      const origin = { id: "o6", theaterId: "t1", title: "Followup origin", createdAt: Date.now(), done: { at: Date.now(), by: "human" }, removed: null, commenced: true, planning: false, members: [], awaitingReview: false, awaitingHandoff: false, criteriaProposals: [], followups: [], followupBatches: [{ by: { kind: "commodore", commodoreId: "t1" }, items: [{ candidateId: "c1" }] }], personHolds: [], missions: [{ id: "m1", text: "x", done: true }] } as unknown as Objective;
      const chosen = { id: "o5", theaterId: "t1", title: "Chosen followup", createdAt: Date.now(), done: null, removed: null, commenced: false, planning: false, members: [], awaitingReview: false, awaitingHandoff: false, criteriaProposals: [], followups: [], followupBatches: [], personHolds: [], missions: [{ id: "m1", text: "x", done: false }], origin: { objectiveId: "o6", candidateId: "c1" } } as unknown as Objective;
      objectives.push(made, chosen, origin);
      for (const listener of boardListeners) listener({ op: "upsert", commodoreId: "t1", objectiveId: "o4" });
      for (const listener of boardListeners) listener({ op: "upsert", commodoreId: "t1", objectiveId: "o5" });
      for (const listener of boardListeners) listener({ op: "upsert", commodoreId: "t1", objectiveId: "o6" });
      // 지휘관 턴 중 인계한 뒤 별도 보드 사건 없이 쉰다.
      commanderActivity.set("o4", "running");
      Object.assign(made, { commenced: true, awaitingReview: true, missions: [{ id: "m1", done: true }],
        followups: [{ id: "f1", rev: 2, title: "Reconnect after sleep", state: "open" }, { id: "f2", rev: 1, title: "Withdrawn", state: "discarded" }] });
      for (const listener of boardListeners) listener({ op: "upsert", commodoreId: "t1", objectiveId: "o4" });
      commanderActivity.delete("o4");
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(currentSession.sent).toHaveLength(turnsBeforeBoard + 7);
      await vi.advanceTimersByTimeAsync(settleWait);
      expect(tokens().at(-1)).toEqual(["settled:2"]);
      expect(currentSession.sent).toHaveLength(turnsBeforeBoard + 8);
      const secondEntries = h.store.transcriptRead("t1").entries;
      expect(currentSession.sent.at(-1)).toContain('"id":"f1","rev":2,"title":"Reconnect after sleep"');
      expect(currentSession.sent.at(-1)).not.toContain("Withdrawn");
      expect(secondEntries.slice(-4, -2)).toMatchObject([{ kind: "wake", reasons: ["settled:2"] }, { kind: "wake-scope", woke: [{ id: "o4", codes: ["settled"] }, { id: "o5", codes: ["settled"] }] }]);
      Object.assign(made, { awaitingReview: false, done: { at: Date.now(), by: "human" } });
      Object.assign(chosen, { done: { at: Date.now(), by: "human" } });
      for (const listener of boardListeners) listener({ op: "upsert", commodoreId: "t1", objectiveId: "o4" });
      for (const listener of boardListeners) listener({ op: "upsert", commodoreId: "t1", objectiveId: "o5" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      // 검토 때 함께 본 후속만으로 완료 직후 다시 깨우지 않는다.
      expect(currentSession.sent).toHaveLength(turnsBeforeBoard + 8);
      Object.assign(objectives[0]!, { awaitingReview: false, personHolds: [] });
      Object.assign(objectives[1]!, { done: { at: Date.now(), by: "human" } });
      commanderActivity.delete("o2");

      // 막힌 항목 — 구성원이 일해 그룹이 대기 중이 되지 않아도, 지휘관이 쉰 지 1분이면 기준 수정안으로 한 번 깨운다. 지휘관이 일하는
      // 동안은 쉼 시계가 가지 않는다. 구성원이 끝나 그룹이 대기 중이 되면 보드가 그대로여도 새 사건으로 깨운다.
      (objectives[0] as unknown as { members: unknown[] }).members.push({ id: "w1", role: "implementer", sessionName: "objective-o1-member-1" });
      commanderActivity.set("w1", "running");
      commanderActivity.set("o1", "running");
      Object.assign(objectives[0]!, { criteriaProposals: [{ id: "c3" }], boardUpdatedAt: Date.now() });
      for (const listener of boardListeners) listener({ op: "upsert", commodoreId: "t1", objectiveId: "o1" });
      const beforeBlocked = currentSession.sent.length;
      await vi.advanceTimersByTimeAsync(BLOCK_MS + settleWait);
      expect(currentSession.sent).toHaveLength(beforeBlocked);
      commanderActivity.delete("o1");
      await vi.advanceTimersByTimeAsync(BLOCK_MS - 5_000);
      expect(currentSession.sent).toHaveLength(beforeBlocked);
      await vi.advanceTimersByTimeAsync(5_000 + 2 * SETTLE_CHECK_MS + COALESCE_MS + 10);
      expect(tokens().at(-1)).toEqual(["criteria:1"]);
      expect(currentSession.sent.at(-1)).toContain(`- o1 "Remote pairing"\n  requestSource: ${JSON.stringify(requestSource)}\n  status: in progress · missions 0/1 done\n  waits on you: criteria proposal\n  group: commander idle · members: implementer running`);
      expect(currentSession.sent).toHaveLength(beforeBlocked + 1);
      // 마지막 제안이 승인된 뒤 다음 점검 전에 새 제안이 서도 새 항목이다 — 지휘관이 계속 쉬면 다시 한 번 깨운다.
      Object.assign(objectives[0]!, { criteriaProposals: [], boardUpdatedAt: Date.now() });
      for (const listener of boardListeners) listener({ op: "upsert", commodoreId: "t1", objectiveId: "o1" });
      Object.assign(objectives[0]!, { criteriaProposals: [{ id: "c4" }], boardUpdatedAt: Date.now() + 1 });
      for (const listener of boardListeners) listener({ op: "upsert", commodoreId: "t1", objectiveId: "o1" });
      await vi.advanceTimersByTimeAsync(65_000 + COALESCE_MS + 10);
      expect(tokens().at(-1)).toEqual(["criteria:1"]);
      expect(currentSession.sent).toHaveLength(beforeBlocked + 2);
      commanderActivity.delete("w1");
      await vi.advanceTimersByTimeAsync(settleWait * 2);
      // 구성원이 끝나 그룹이 대기 중이 되면 보드가 그대로여도 새 사건으로 깨운다.
      expect(tokens().at(-1)).toEqual(["settled:1"]);
      expect(currentSession.sent).toHaveLength(beforeBlocked + 3);
      Object.assign(objectives[0]!, { criteriaProposals: [], boardUpdatedAt: Date.now() });

      // 정체 — 구성원이 일하는 동안 지휘관이 15분 쉬면 한 번 깨우고 지휘관에게 사실을 보낸다. 15분 안에 움직인 지휘관은 정체가 아니다.
      // 구성원이 일하는 그룹은 대기 중이 아니므로 그사이 대기 중 깨움도 없다.
      commanderActivity.set("w1", "running");
      commanderActivity.set("o1", "running");
      await vi.advanceTimersByTimeAsync(STALL_CHECK_MS);
      commanderActivity.delete("o1");
      await vi.advanceTimersByTimeAsync(STALL_CHECK_MS);
      const beforeRest = currentSession.sent.length;
      await vi.advanceTimersByTimeAsync(COMMANDER_REST_MS - STALL_CHECK_MS);
      expect(currentSession.sent).toHaveLength(beforeRest);
      expect(restNotices).toEqual([]);
      await vi.advanceTimersByTimeAsync(STALL_CHECK_MS + COALESCE_MS + 10);
      expect(tokens().at(-1)).toEqual(["stalled:1"]);
      expect(currentSession.sent.at(-1)).toContain("1 stalled objective: Remote pairing");
      expect(currentSession.sent.at(-1)).toMatch(/stall: still stalled \(commander rested \d+ min; implementer active at alert; commander rest notice sent\)/);
      expect(supervisor.status("t1")).toMatchObject({ stalled: ["o1"] });
      expect(restNotices).toEqual(["o1"]);
      // 통지 때문에 생긴 지휘관 턴은 같은 에피소드다 — 15분을 다시 쉬어도 깨우지 않고 통지도 없다.
      const sentAfterFirstStall = currentSession.sent.length;
      const tokensAfterFirstStall = tokens().length;
      commanderActivity.set("o1", "running");
      await vi.advanceTimersByTimeAsync(STALL_CHECK_MS);
      commanderActivity.delete("o1");
      await vi.advanceTimersByTimeAsync(COMMANDER_REST_MS + STALL_CHECK_MS + COALESCE_MS + 10);
      expect(currentSession.sent).toHaveLength(sentAfterFirstStall);
      expect(tokens()).toHaveLength(tokensAfterFirstStall);
      expect(restNotices).toEqual(["o1"]);
      expect(supervisor.status("t1")).toMatchObject({ stalled: ["o1"] });

      // 오류 — 1·5·15분 뒤 재시도, 자율 운영은 그대로. 사람의 「지금 다시 시도」는 곧바로 한 턴.
      fail = "rate limit exceeded";
      h.store.setDescription("t1", "Retry trigger.");
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      const near = (at: number | undefined, expected: number) => { expect(at).toBeGreaterThan(expected - 100); expect(at).toBeLessThanOrEqual(expected); };
      expect(supervisor.status("t1")).toMatchObject({ phase: "retrying", reason: "rate_limited" });
      near(supervisor.status("t1")!.nextWakeAt, Date.now() + RETRY_DELAYS_MS[0]!);
      expect(h.store.transcriptRead("t1").entries.at(-1)).toMatchObject({ kind: "error", code: "rate_limited" });
      await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]! + 10);
      expect(supervisor.status("t1")!.phase).toBe("retrying");
      near(supervisor.status("t1")!.nextWakeAt, Date.now() + RETRY_DELAYS_MS[1]!);
      fail = null;
      await supervisor.retry("t1");
      expect(supervisor.status("t1")).toMatchObject({ phase: "idle" });
      // 설명 변경으로 첫 시도가 교대(rotated)된 뒤, 두 번째 연속 일시 오류도 같은 세션에 다시 보내지 않고 사람의 「지금 다시 시도」가 새 세션으로 연다.
      expect(tokens().at(-1)).toEqual(["description", "rotated", "retry"]);
      await expect(supervisor.retry("t1")).rejects.toThrow("commodore_not_retrying");

      // 압축 — 문맥이 길어져도 세션을 바꾸지 않는다. 세션은 창(폴백 Sonnet 1M)에 500k 상한의 압축 지점을 받아 같은 세션에서
      // 대화를 요약해 이어 가고, 그 사실이 기록에 남는다. 미터는 턴 합계가 아니라 마지막 호출의 대화 크기와 그 지점을 읽는다.
      const sessionsBeforeCompact = sessions.length;
      expect(sessions.at(-1)!.options.compactAt).toBe(500_000);
      inputTokens = 510_000;
      h.store.transcriptAppend("t1", { kind: "message", text: "Compact trigger 1." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(supervisor.status("t1")).toMatchObject({ context: { window: 1_000_000, inputTokens: 510_000, compactAt: 500_000 } });
      compaction = { preTokens: 510_000, postTokens: 12_000 };
      inputTokens = 14_000;
      h.store.transcriptAppend("t1", { kind: "message", text: "Compact trigger 2." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(sessions).toHaveLength(sessionsBeforeCompact);
      expect(sessions.at(-1)!.disposed).toBe(false);
      expect(h.store.transcriptRead("t1").entries.find((entry) => entry.kind === "compacted")).toMatchObject({ trigger: "auto", preTokens: 510_000, postTokens: 12_000 });
      expect(supervisor.status("t1")).toMatchObject({ context: { inputTokens: 14_000 } });

      // 교대 — 요약이 실패해 넘친 세션은 같은 세션으로 다시 시도하지 않는다. 다음 시도가 새 세션 + 최근 행위 요약으로 연다.
      compactionFails = true;
      h.store.transcriptAppend("t1", { kind: "message", text: "Rotate trigger." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(supervisor.status("t1")).toMatchObject({ phase: "retrying" });
      expect(sessions).toHaveLength(sessionsBeforeCompact);
      compactionFails = false;
      inputTokens = 1_000;
      await supervisor.retry("t1");
      expect(sessions).toHaveLength(sessionsBeforeCompact + 1);
      expect(sessions[sessionsBeforeCompact - 1]!.disposed).toBe(true);
      expect(sessionEvents()).toEqual(["opened", "restarted", "replaced", "replaced", "replaced", "replaced"]);
      expect(tokens().at(-1)).toEqual(["message", "retry", "rotated"]);
      expect(sessions.at(-1)!.sent[0]).toContain("This is a replacement session. Summary of your recent actions");
      expect(h.store.read("t1")!.run!.session).toBe(sessionsBeforeCompact + 1);

      // 사람에게 묻기 — 사령관의 질문은 기록에 구조화된 줄로 남고, 사람의 답이 사령관을 「사람이 답함」으로 깨우며 답은 asks 도구로 읽힌다.
      // 끝난 질문은 다른 답으로 덮이지 않고 거둘 수도 없다.
      const commodoreTool = (name: string) => sessions.at(-1)!.options.tools!.custom!.find((group) => group.name === "fleet-commodore")!.tools.find((tool) => tool.name === name)!;
      const useTool = async (name: string, args: Record<string, unknown>) => ((await commodoreTool(name).execute(args, { cwd: theaterRoot })) as { structuredContent: Record<string, unknown> }).structuredContent;
      const asked = await useTool("ask", { action: "send", questions: [{ header: "Candidates", text: "Open these candidates as objectives?", options: [{ label: "Open both" }, { label: "Only the first" }] }], reason: "Product direction is the person's call" });
      expect(h.store.transcriptRead("t1").entries.at(-1)).toMatchObject({ kind: "ask", askId: asked.askId, questions: [{ options: ["Open both", "Only the first"] }] });
      const ask = h.store.read("t1")!.asks!.find((entry) => entry.id === asked.askId)!;
      const answer = (optionIndex: number) => h.route("commodore/ask/answer", { commodoreId: "t1", askId: ask.id, answers: [{ questionId: ask.questions[0]!.id, selectedOptionIds: [ask.questions[0]!.options[optionIndex]!.id], text: "" }] });
      expect((await answer(1)).status).toBe(200);
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(tokens().at(-1)).toEqual(["answered:1"]);
      expect(sessions.at(-1)!.sent.at(-1)).toContain('the person answered 1 item you handed or asked them: your question "Open these candidates as objectives?"');
      expect(await useTool("ask", { action: "list" })).toMatchObject({ open: 0, asks: [{ askId: ask.id, state: "answered", answers: [{ question: "Open these candidates as objectives?", selected: ["Only the first"] }] }] });
      expect((await answer(0)).value).toMatchObject({ error: "ask_already_answered" });
      expect((await answer(1)).value).toMatchObject({ repeated: true });
      expect(await useTool("ask", { action: "withdraw", askId: ask.id })).toMatchObject({ error: "ask_already_answered" });
      expect(h.store.read("t1")!.asks!.find((entry) => entry.id === ask.id)!.settled).toMatchObject({ outcome: "answered", answers: [{ selectedOptionIds: [ask.questions[0]!.options[1]!.id] }] });

      // Console 종료는 진행 턴을 거두고 읽지 못한 메시지를 보존한다.
      holdTurn = true;
      const activeMessage = h.store.transcriptAppend("t1", { kind: "message", text: "Cancel this instruction." });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(supervisor.status("t1")).toMatchObject({ phase: "turn" });
      const pendingMessage = h.store.transcriptAppend("t1", { kind: "message", text: "Hold the release." });
      await supervisor.dispose();
      expect(sessions.at(-1)!.disposed).toBe(true);
      expect(supervisor.status("t1")).toBeNull();
      expect(h.store.transcriptRead("t1").entries.slice(-3)).toMatchObject([{ kind: "result", outcome: "cancelled" }, { kind: "undelivered", seqs: [activeMessage.seq, pendingMessage.seq] }, { kind: "session", event: "stopped" }]);
      expect(runs.at(-1)).toMatchObject({ op: "run", run: { phase: "off", reason: "Console stopping" } });
    } finally { vi.useRealTimers(); }
  });

  it("falls back to a new session by error kind and never charges a failed turn's images", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-17T12:00:00Z"));
    const h = harness(Date.now);
    h.setExperiments({ commodore: true });
    const sessions: { options: AgentSessionOptions; sent: AgentInput[]; disposed: boolean }[] = [];
    let failure: string | null = null;
    const agent: AgentHost = { createSession: async (options) => {
      const entry = { options, sent: [] as AgentInput[], disposed: false };
      sessions.push(entry);
      return {
        send: async (input) => {
          entry.sent.push(input);
          options.onEvent?.(failure
            ? { kind: "result", isError: true, source: "message", detail: failure }
            : { kind: "result", isError: false, source: "message" });
        },
        steer: () => false, cancel: () => undefined, dispose: async () => { entry.disposed = true; },
      };
    } };
    const supervisor = createCommodoreSupervisor({ store: h.store, agent, experiments: h.experiments, theater: () => ({ label: "test", root: h.objectivesDir }), objectives: () => [], subscribeObjectives: () => () => undefined, boardTools: () => [], emit: () => undefined });
    const sessionEvents = () => h.store.transcriptRead("t1").entries.flatMap((entry) => (entry.kind === "session" ? [entry.event] : []));
    const imageBytes = 6_500_000;
    try {
      // 일시적 업스트림 오류 — 첫 실패는 같은 세션으로 한 번 더 간다. 실패한 턴의 이미지는 예산에 세지 않으므로
      // 재시도가 6.5 MiB + 6.5 MiB 로 12 MiB 를 넘어 교대하지 않는다(실패 턴을 세면 여기서 새 세션이 선다).
      failure = "API Error: 429 {\"type\":\"rate_limit_error\"}";
      h.store.transcriptAppend("t1", { kind: "message", text: "large image", messageId: "image-one", imageBytes });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(sessions).toHaveLength(1);
      expect(supervisor.status("t1")).toMatchObject({ phase: "retrying", reason: "rate_limited" });
      // 재시도 줄이 원문을 가린 1줄 요약을 함께 남긴다 — 페이지 경계에서도 사유가 남는다.
      expect(h.store.transcriptRead("t1").entries.at(-1)).toMatchObject({ kind: "error", code: "rate_limited", detail: expect.stringContaining("429") });
      failure = null;
      await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]! + 1);
      expect(sessions).toHaveLength(1);
      expect(sessions[0]!.sent).toHaveLength(2);
      // 성공한 턴은 세션 예산에 센다 — 같은 크기를 한 번 더 보내면 12 MiB 를 넘어 새 세션으로 연다.
      h.store.transcriptAppend("t1", { kind: "message", text: "large image again", messageId: "image-two", imageBytes });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(sessions).toHaveLength(2);
      expect(sessions[0]!.disposed).toBe(true);
      expect(sessionEvents().at(-1)).toBe("replaced");

      // 같은 세션에서 두 번째 연속 실패가 오면 다음 시도는 새 세션이다 — 깨진 업스트림 상태를 반복하지 않는다.
      failure = "API Error: 429 too many requests";
      h.store.transcriptAppend("t1", { kind: "message", text: "retry me" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(sessions).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]! + 1);
      expect(sessions).toHaveLength(2);
      // 일시 오류로 실패한 말은 격리하지 않는다 — 메시지 탓이 아니다(메시지를 잃지 않는다).
      expect(h.store.transcriptRead("t1").entries.some((entry) => entry.kind === "skipped")).toBe(false);
      failure = null;
      await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[1]! + 1);
      expect(sessions).toHaveLength(3);
      expect(sessions[1]!.disposed).toBe(true);
      expect(sessionEvents().at(-1)).toBe("replaced");

      // 세션 상태가 오염됐을 수 있는 오류(turn_failed)는 첫 실패 뒤 재시도가 곧바로 새 세션이다.
      failure = "TypeError: Cannot read properties of undefined (reading 'map')";
      h.store.transcriptAppend("t1", { kind: "message", text: "break it" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(sessions).toHaveLength(3);
      expect(supervisor.status("t1")).toMatchObject({ phase: "retrying", reason: "turn_failed" });
      failure = null;
      await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]! + 1);
      expect(sessions).toHaveLength(4);
      expect(sessions[2]!.disposed).toBe(true);
      expect(sessionEvents().at(-1)).toBe("replaced");
      expect(h.store.transcriptRead("t1").entries.findLast((entry) => entry.kind === "result" && entry.outcome === "error")).toMatchObject({ error: "turn_failed", detail: expect.stringContaining("Cannot read properties") });
    } finally { await supervisor.dispose(); vi.useRealTimers(); }
  });

  it("skips a message that cannot be processed, keeps the messages behind it, and continues immediately", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-17T12:00:00Z"));
    const h = harness(Date.now);
    h.setExperiments({ commodore: true });
    const sessions: { sent: AgentInput[]; disposed: boolean }[] = [];
    let sends = 0;
    const agent: AgentHost = { createSession: async (options) => {
      const entry = { sent: [] as AgentInput[], disposed: false };
      sessions.push(entry);
      return {
        send: async (input) => {
          entry.sent.push(input);
          sends += 1;
          // 첫 턴만 첨부 이미지 규격 초과로 실패한다 — 다시 보내도 성공할 수 없는 입력 오류다.
          options.onEvent?.(sends === 1
            ? { kind: "result", isError: true, source: "message", detail: "API Error: 400 image exceeds 5 MB maximum" }
            : { kind: "result", isError: false, source: "message" });
        },
        steer: () => false, cancel: () => undefined, dispose: async () => { entry.disposed = true; },
      };
    } };
    const supervisor = createCommodoreSupervisor({ store: h.store, agent, experiments: h.experiments, theater: () => ({ label: "test", root: h.objectivesDir }), objectives: () => [], subscribeObjectives: () => () => undefined, boardTools: () => [], emit: () => undefined });
    const promptText = (input: AgentInput) => typeof input === "string" ? input : input.filter((block) => block.type === "text").map((block) => block.text).join("\n");
    try {
      // 독성 메시지와 후속 메시지가 한 배치로 묶인다.
      const poison = h.store.transcriptAppend("t1", { kind: "message", text: "poison image" });
      const follow = h.store.transcriptAppend("t1", { kind: "message", text: "why is this" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(sessions).toHaveLength(1);
      // 선두 실패 메시지만 격리되고 뒤의 정상 메시지는 큐에 남는다.
      expect(h.store.transcriptRead("t1").entries.find((entry) => entry.kind === "skipped")).toMatchObject({ kind: "skipped", seqs: [poison.seq], code: "image_too_large" });
      // 후속 메시지는 재시도 간격을 기다리지 않고 곧바로 다음 턴이 처리한다.
      expect(sessions[0]!.sent).toHaveLength(2);
      expect(promptText(sessions[0]!.sent[1]!)).toContain("why is this");
      expect(promptText(sessions[0]!.sent[1]!)).not.toContain("poison image");
      // 사람 말풍선은 지우지 않는다 — 화면이 「처리 불가」를 단다.
      expect(h.store.transcriptRead("t1").entries.filter((entry) => entry.kind === "message").map((entry) => entry.seq)).toEqual([poison.seq, follow.seq]);
      expect(supervisor.status("t1")).toMatchObject({ phase: "idle" });

      // 같은 배치의 앞 메시지가 정상이고 뒤 메시지만 첨부를 잃었다면, 앞 메시지는 살리고 첨부를 잃은 뒤 메시지만 격리한다.
      const validFirst = h.store.transcriptAppend("t1", { kind: "message", text: "valid batch leader" });
      const missingSecond = h.store.transcriptAppend("t1", { kind: "message", text: "broken trailing attachment", messageId: "missing-msg", attachments: [{ id: "missing-att" }] });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(h.store.transcriptRead("t1").entries.filter((entry) => entry.kind === "skipped").map((entry) => entry.seqs)).toEqual([[poison.seq], [missingSecond.seq]]);
      expect(sessions[0]!.sent).toHaveLength(3);
      expect(promptText(sessions[0]!.sent[2]!)).toContain("valid batch leader");
      expect(promptText(sessions[0]!.sent[2]!)).not.toContain("broken trailing attachment");
      expect(validFirst.seq).toBeLessThan(missingSecond.seq);
      expect(supervisor.status("t1")).toMatchObject({ phase: "idle" });
    } finally { await supervisor.dispose(); vi.useRealTimers(); }
  });

  it("isolates a message only after a fresh session repeats the same failure, never for transient errors", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-17T12:00:00Z"));
    const h = harness(Date.now);
    h.setExperiments({ commodore: true });
    const sessions: { sent: AgentInput[]; disposed: boolean }[] = [];
    let failure: string | null = null;
    const agent: AgentHost = { createSession: async (options) => {
      const entry = { sent: [] as AgentInput[], disposed: false };
      sessions.push(entry);
      return {
        send: async (input) => {
          entry.sent.push(input);
          options.onEvent?.(failure
            ? { kind: "result", isError: true, source: "message", detail: failure }
            : { kind: "result", isError: false, source: "message" });
        },
        steer: () => false, cancel: () => undefined, dispose: async () => { entry.disposed = true; },
      };
    } };
    const supervisor = createCommodoreSupervisor({ store: h.store, agent, experiments: h.experiments, theater: () => ({ label: "test", root: h.objectivesDir }), objectives: () => [], subscribeObjectives: () => () => undefined, boardTools: () => [], emit: () => undefined });
    const skipped = () => h.store.transcriptRead("t1").entries.filter((entry) => entry.kind === "skipped");
    try {
      // 상태가 오염됐을 수 있는 실패는 새 세션으로 폴백한다 — 그 세션에서도 같은 배치가 실패해야 메시지 탓이다.
      failure = "TypeError: Cannot read properties of undefined (reading 'map')";
      const message = h.store.transcriptAppend("t1", { kind: "message", text: "state poisoned" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(sessions).toHaveLength(1);
      expect(skipped()).toEqual([]);
      await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]! + 1);
      // 새 세션의 첫 턴도 같은 배치로 실패했다 — 그 메시지만 격리한다.
      expect(sessions).toHaveLength(2);
      expect(skipped()).toMatchObject([{ kind: "skipped", seqs: [message.seq], code: "turn_failed" }]);
      expect(supervisor.status("t1")).toMatchObject({ phase: "idle" });
      failure = null;
      await vi.advanceTimersByTimeAsync(1);
      expect(supervisor.status("t1")).toMatchObject({ phase: "idle" });
    } finally { await supervisor.dispose(); vi.useRealTimers(); }
  });

  it("retries in a new session and skips the failed message on request without clearing the transcript", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-17T12:00:00Z"));
    const h = harness(Date.now);
    h.setExperiments({ commodore: true });
    const sessions: { sent: AgentInput[]; disposed: boolean }[] = [];
    let failure: string | null = "API Error: 429 rate_limit_error";
    const agent: AgentHost = { createSession: async (options) => {
      const entry = { sent: [] as AgentInput[], disposed: false };
      sessions.push(entry);
      return {
        send: async (input) => {
          entry.sent.push(input);
          options.onEvent?.(failure
            ? { kind: "result", isError: true, source: "message", detail: failure }
            : { kind: "result", isError: false, source: "message" });
        },
        steer: () => false, cancel: () => undefined, dispose: async () => { entry.disposed = true; },
      };
    } };
    const supervisor = createCommodoreSupervisor({ store: h.store, agent, experiments: h.experiments, theater: () => ({ label: "test", root: h.objectivesDir }), objectives: () => [], subscribeObjectives: () => () => undefined, boardTools: () => [], emit: () => undefined });
    const promptText = (input: AgentInput) => typeof input === "string" ? input : input.filter((block) => block.type === "text").map((block) => block.text).join("\n");
    try {
      // 일시 오류 한 번 — 같은 세션에 남아 있고, 사람이 「새 세션으로 다시 시도」를 고른다.
      failure = "API Error: 429 rate_limit_error";
      h.store.transcriptAppend("t1", { kind: "message", text: "retry me now" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(supervisor.status("t1")).toMatchObject({ phase: "retrying", failedMessage: { code: "rate_limited" } });
      failure = null;
      await supervisor.retryNewSession("t1");
      expect(sessions).toHaveLength(2);
      expect(sessions[0]!.disposed).toBe(true);
      expect(h.store.transcriptRead("t1").entries.flatMap((entry) => (entry.kind === "session" ? [entry.event] : [])).at(-1)).toBe("replaced");
      expect(promptText(sessions[1]!.sent[0]!)).toContain("retry me now");
      expect(supervisor.status("t1")).toMatchObject({ phase: "idle" });

      // 실패한 메시지 건너뛰기 — 기록 전체는 그대로 두고 그 말만 뺀다.
      failure = "API Error: 429 rate_limit_error";
      const poison = h.store.transcriptAppend("t1", { kind: "message", text: "skip this one" });
      h.store.transcriptAppend("t1", { kind: "message", text: "keep this one" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(supervisor.status("t1")).toMatchObject({ phase: "retrying", failedMessage: { seq: poison.seq } });
      failure = null;
      const transcriptBefore = h.store.transcriptRead("t1").entries.length;
      await supervisor.skipFailed("t1");
      await vi.advanceTimersByTimeAsync(1);
      expect(h.store.transcriptRead("t1").entries.find((entry) => entry.kind === "skipped")).toMatchObject({ kind: "skipped", seqs: [poison.seq] });
      expect(h.store.transcriptRead("t1").entries.length).toBeGreaterThan(transcriptBefore);
      expect(sessions).toHaveLength(2);
      const lastPrompt = promptText(sessions[1]!.sent.at(-1)!);
      // 건너뛴 말은 다시 실리지 않고, 뒤의 정상 메시지는 남아 다음 턴이 처리한다.
      expect(lastPrompt).not.toContain("skip this one");
      expect(lastPrompt).toContain("keep this one");
      expect(supervisor.status("t1")).toMatchObject({ phase: "idle" });
    } finally { await supervisor.dispose(); vi.useRealTimers(); }
  });

  it("forwards voiceOf and description into opened sessions and rotates on voice and description changes (including wake: false)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-03T12:00:00Z"));
    const h = harness(Date.now);
    h.setExperiments({ commodore: true });
    h.store.setLanguage("t1", "ko");
    h.store.setDescription("t1", "Initial mandate.");
    let currentVoice: CommodoreVoice | null = "bori";
    const sessions: { options: AgentSessionOptions; disposed: boolean }[] = [];
    const agent: AgentHost = { createSession: async (options) => {
      const entry = { options, disposed: false };
      sessions.push(entry);
      return {
        send: async () => {
          options.onEvent?.({ kind: "text", text: "ok" });
          options.onEvent?.({ kind: "result", isError: false, source: "message" });
        },
        steer: () => false, cancel() {}, dispose: async () => { entry.disposed = true; },
      };
    } };
    const supervisor = createHostSupervisor({
      store: h.store, agent, experiments: h.experiments, theaterIds: () => [], cwd: () => h.objectivesDir, theater: () => null,
      board: () => ({ tools: () => [], watch: () => ({ dispose() {}, recount: () => new Map(), empty: () => false, scope: () => null, brief: () => null, attribute: (tool) => tool }), objective: () => null }),
      voiceOf: () => currentVoice,
      emit: () => {},
    });
    try {
      h.store.transcriptAppend("t1", { kind: "message", text: "first turn" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(sessions).toHaveLength(1);
      expect(sessions[0]!.options.systemPrompt).toContain("# Description\n```markdown\nInitial mandate.\n```");
      expect(sessions[0]!.options.systemPrompt).toContain("# Character & Voice");

      // 진급 아바타에서 일반 아바타로 바뀌면 다음 턴에 새 세션으로 열려 말투 블록이 빠진다.
      currentVoice = null;
      supervisor.replaceSessionNext("t1");
      h.store.transcriptAppend("t1", { kind: "message", text: "second turn" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(sessions).toHaveLength(2);
      expect(sessions[0]!.disposed).toBe(true);
      expect(sessions[1]!.options.systemPrompt).toContain("# Description\n```markdown\nInitial mandate.\n```");
      expect(sessions[1]!.options.systemPrompt).not.toContain("# Character & Voice");

      // 설명 변경(기본 깨움) — 깨움 턴을 새 세션으로 열어 바뀐 설명 본문을 싣는다.
      h.store.setDescription("t1", "Updated mandate by person.");
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(sessions).toHaveLength(3);
      expect(sessions[1]!.disposed).toBe(true);
      expect(sessions[2]!.options.systemPrompt).toContain("# Description\n```markdown\nUpdated mandate by person.\n```");

      // 깨움을 끈 설명 변경(meta.wake === false, 사령관 자가 적용 등) — 곧바로 깨우지 않되 다음 턴에 새 세션으로 교대한다.
      h.store.setDescription("t1", "Silent self-applied mandate.", { wake: false });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(sessions).toHaveLength(3);
      expect(sessions[2]!.disposed).toBe(false);
      h.store.transcriptAppend("t1", { kind: "message", text: "turn after silent description" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(sessions).toHaveLength(4);
      expect(sessions[2]!.disposed).toBe(true);
      expect(sessions[3]!.options.systemPrompt).toContain("# Description\n```markdown\nSilent self-applied mandate.\n```");

      // 설명을 비우면 다음 세션에서 `# Description` 절이 사라진다.
      h.store.setDescription("t1", "", { wake: false });
      h.store.transcriptAppend("t1", { kind: "message", text: "turn after clearing description" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 1);
      expect(sessions).toHaveLength(5);
      expect(sessions[4]!.options.systemPrompt).not.toContain("# Description");
    } finally { await supervisor.dispose(); vi.useRealTimers(); }
  });

  it("wakes for a Commander turn that fails right after the Commodore's own write, without waking for its own writes or short successful turns", async () => {
    vi.useFakeTimers();
    try {
      for (const executionMode of ["voyage", "members"] as const) {
        const objective = { id: "o1", commodoreId: "t1", title: "Voyage", executionMode, createdAt: Date.now(), done: null, removed: null, commenced: true, planning: false, members: [], awaitingReview: false, awaitingHandoff: false, stoppedAt: null, criteriaProposals: [], followups: [], followupBatches: [], personHolds: [], missions: [], criteria: [{ id: "k1", text: "Runs", by: { kind: "commodore", commodoreId: "t1" }, evidence: { type: "text", what: "log" } }] } as unknown as Objective;
        let revision = 1; let outcome: "succeeded" | "failed" = "succeeded"; let activity: "idle" | "running" = "idle";
        const observe = restClock(() => ({ activity, lifecycle: "live" as const, generation: "g1", output: { revision, outcome, ...(outcome === "failed" ? { failure: { error: "chat_cli_unavailable" } } : {}) } }));
        const wakes: string[] = [];
        const watch = createCommodoreBoardWatch({ objectives: () => [objective], subscribeObjectives: () => () => undefined, observe }, "t1",
          { wake: (code) => { wakes.push(code); }, automatic: () => true, forget: () => undefined, stalledChanged: () => undefined });
        const write = watch.attribute({ name: "objective_review", description: "", inputSchema: {}, execute: async () => { Object.assign(objective, { boardUpdatedAt: Date.now() }); return { content: [] }; } } as unknown as Parameters<typeof watch.attribute>[0], { stopping: () => false } as Parameters<typeof watch.attribute>[1]);
        const review = () => write.execute({ action: "return", objectiveId: "o1" }, {} as Parameters<typeof write.execute>[1]);
        const wait = SETTLE_MS + 2 * SETTLE_CHECK_MS;
        await vi.advanceTimersByTimeAsync(wait);
        await review(); revision++;
        await vi.advanceTimersByTimeAsync(wait * 2);
        expect(wakes).toEqual([]);
        // 점검 사이에 뜨지 못하고 실패했다. 그사이 사령관이 같은 목표를 또 써도 실패는 전한다.
        await review(); revision++; outcome = "failed";
        await vi.advanceTimersByTimeAsync(SETTLE_MS - 1_000);
        expect(wakes).toEqual([]);
        await review();
        await vi.advanceTimersByTimeAsync(wait * 2);
        expect(wakes).toEqual(executionMode === "voyage" ? ["settled"] : []);
        if (executionMode === "voyage") {
          expect(watch.brief(["o1"])?.text).toContain("Voyage Commander's last turn failed (chat_cli_unavailable). Check unsealed criteria 1 for blockers.");
          // 이미 전한 실패는 되풀이하지 않고, 다시 실패하면 다시 전한다.
          await review(); await vi.advanceTimersByTimeAsync(wait * 2);
          expect(wakes).toHaveLength(1);
          await review(); revision++;
          await vi.advanceTimersByTimeAsync(wait * 2);
          expect(wakes).toHaveLength(2);
          // 점검이 일하는 중을 본 뒤 실패해도, 쉬는 알림이 나갈 무렵의 쓰기가 그 실패를 덮지 않는다.
          activity = "running"; await vi.advanceTimersByTimeAsync(SETTLE_CHECK_MS);
          activity = "idle"; revision++;
          await vi.advanceTimersByTimeAsync(500); observe("o1"); // 화면이 점검보다 먼저 관측한다.
          await vi.advanceTimersByTimeAsync(SETTLE_MS - 500);
          await review();
          await vi.advanceTimersByTimeAsync(wait * 2);
          expect(wakes).toHaveLength(3);
          await review(); await vi.advanceTimersByTimeAsync(wait * 2);
          expect(wakes).toHaveLength(3);
        }
        watch.dispose();
      }
    } finally { vi.useRealTimers(); }
  });

  it("records turnId, source and threadObjectiveId across wake, objective-panel, mixed and steered turns and live events", async () => {
    vi.useFakeTimers();
    const h = harness();
    const events: CommodoreEvent[] = [];
    const objectives = [
      { id: "o1", commodoreId: "t1", title: "Retry policy" },
      { id: "o2", commodoreId: "t1", title: "Link audit" },
    ];
    let sink: { wake: (code: "review" | "settled", input?: { count?: number; objectiveId?: string; detail?: string }) => void } | null = null;
    let currentScope: { woke: { id: string; codes: string[] }[] } | null = null;

    type ManualSession = {
      readonly sent: string[];
      readonly steered: { readonly text: string; readonly id: string }[];
      readonly options: AgentSessionOptions;
      emit(event: AgentEvent): void;
      finish(): void;
    };
    const sessions: ManualSession[] = [];
    const agent: AgentHost = {
      createSession: async (options) => {
        let resolveTurn: (() => void) | null = null;
        const handle: ManualSession = {
          sent: [],
          steered: [],
          options,
          emit: (event) => { options.onEvent?.(event); },
          finish: () => { options.onEvent?.({ kind: "result", isError: false, source: "message" }); resolveTurn?.(); resolveTurn = null; },
        };
        sessions.push(handle);
        return {
          send: async (input) => {
            handle.sent.push(typeof input === "string" ? input : input.filter((block) => block.type === "text").map((block) => block.text).join("\n"));
            await new Promise<void>((resolve) => { resolveTurn = resolve; });
          },
          steer: (input, id) => {
            handle.steered.push({ text: typeof input === "string" ? input : "", id });
            return true;
          },
          cancel: () => { options.onEvent?.({ kind: "cancelled" }); resolveTurn?.(); resolveTurn = null; },
          dispose: async () => { resolveTurn?.(); resolveTurn = null; },
        };
      },
    };
    const supervisor = createHostSupervisor({
      store: h.store,
      agent,
      theaterIds: () => ["t1"],
      cwd: () => h.objectivesDir,
      theater: () => ({ label: "T1", root: h.objectivesDir }),
      experiments: () => ({ ...DEFAULT_EXPERIMENT_SETTINGS, commodore: true }),
      board: () => ({
        tools: () => [],
        watch: (_id, wakeSink) => {
          sink = wakeSink;
          return {
            recount: () => new Map([["review", currentScope?.woke.length ?? 0]]),
            scope: () => currentScope,
            empty: () => false,
            brief: () => null,
            attribute: (tool) => tool,
            dispose: () => undefined,
          };
        },
        objective: (_commodoreId, id) => objectives.find((entry) => entry.id === id) ?? null,
      }),
      emit: (event) => { events.push(event); },
    });

    try {
      h.store.read("t1");
      supervisor.sync("started");

      // 1. 감시자 단일 목표 깨움 턴: source="wake", threadObjectiveId="o1", ask·tool·text·result·live·run.turn 일치
      currentScope = { woke: [{ id: "o1", codes: ["review"] }] };
      sink!.wake("review", { count: 1, objectiveId: "o1", detail: "review" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(sessions).toHaveLength(1);
      const runWake = supervisor.status("t1");
      expect(runWake?.phase).toBe("turn");
      expect(runWake?.turn).toEqual({ turnId: expect.any(String), source: "wake", threadObjectiveId: "o1", objectiveIds: ["o1"] });
      const wakeTurnId = runWake!.turn!.turnId;

      const askTool = sessions[0]!.options.tools!.custom![0]!.tools.find((tool) => tool.name === "ask")!;
      const askResult = await askTool.execute({
        action: "send", reason: "Need retry cap", objectiveId: "o1", blockingMissionId: "m1",
        questions: [
          { header: "Retries", text: "Max retries?", options: [{ label: "3" }, { label: "5" }], previousAskId: "a_prior" },
          { header: "Delay", text: "Delay between retries?", options: [], previousAskId: null },
        ],
      }, { cwd: h.objectivesDir });
      expect(askResult).not.toMatchObject({ isError: true });
      const restoredAsk = createCommodoreStore({ dirOf: () => h.objectivesDir, emit: () => undefined }).read("t1")!.asks![0]!;
      expect(restoredAsk).toMatchObject({ blockingMissionId: "m1", questions: [{ previousAskId: "a_prior" }, { previousAskId: null }] });
      expect(restoredAsk.settled).toBeUndefined();
      sessions[0]!.emit({ kind: "text", text: "Review ready for o1." });
      sessions[0]!.finish();
      await vi.advanceTimersByTimeAsync(10);

      const liveWake = events.find((event) => event.op === "live" && event.live.kind === "text-delta");
      expect(liveWake).toMatchObject({ op: "live", live: { kind: "text-delta", text: "Review ready for o1.", turnId: wakeTurnId, source: "wake", threadObjectiveId: "o1" } });
      const wakeEntries = h.store.transcriptRead("t1").entries.filter((entry) => "turnId" in entry && entry.turnId === wakeTurnId);
      expect(wakeEntries.map((entry) => entry.kind)).toEqual(["wake", "wake-scope", "ask", "text", "result"]);
      expect(wakeEntries[3]).not.toHaveProperty("report");
      for (const entry of wakeEntries) {
        expect(entry).toMatchObject({ turnId: wakeTurnId, source: "wake", threadObjectiveId: "o1" });
      }
      expect(supervisor.status("t1")?.turn).toBeUndefined();

      // 2. 목표 패널 입력 전용 턴: 프롬프트에 목표 id·제목·안내가 실리고 source="human", threadObjectiveId="o1"
      currentScope = null;
      events.length = 0;
      h.store.transcriptAppend("t1", { kind: "message", text: "Set cap to 3.", threadObjectiveId: "o1" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(sessions[0]!.sent.at(-1)).toContain('Sent from the objective panel for this objective');
      expect(sessions[0]!.sent.at(-1)).toContain('{"id":"o1","title":"Retry policy"}');
      expect(sessions[0]!.sent.at(-1)).toContain("Set cap to 3.");
      const panelTurnId = supervisor.status("t1")!.turn!.turnId;
      expect(supervisor.status("t1")!.turn).toEqual({ turnId: panelTurnId, source: "human", threadObjectiveId: "o1", objectiveIds: ["o1"] });
      sessions[0]!.emit({ kind: "text", text: "Updated cap to 3." });
      sessions[0]!.finish();
      await vi.advanceTimersByTimeAsync(10);
      const panelEntries = h.store.transcriptRead("t1").entries.filter((entry) => "turnId" in entry && entry.turnId === panelTurnId);
      expect(panelEntries.map((entry) => entry.kind)).toEqual(["wake", "text", "result"]);
      for (const entry of panelEntries) {
        expect(entry).toMatchObject({ turnId: panelTurnId, source: "human", threadObjectiveId: "o1" });
      }

      // 3. 깨움 턴 도중 메인 채팅 사람 메시지 steer 주입: 주입 전 텍스트는 wake/o1, 주입 후 텍스트·라이브·결과는 mixed(threadObjectiveId 해제)
      currentScope = { woke: [{ id: "o1", codes: ["review"] }] };
      events.length = 0;
      sink!.wake("review", { count: 1, objectiveId: "o1", detail: "review2" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      const steerTurnId = supervisor.status("t1")!.turn!.turnId;
      expect(supervisor.status("t1")!.turn).toEqual({ turnId: steerTurnId, source: "wake", threadObjectiveId: "o1", objectiveIds: ["o1"] });
      expect(sessions[0]!.sent.at(-1)).toContain("[[report:");
      sessions[0]!.emit({ kind: "text", text: "[[report:o1]]\nBefore steer." });
      const mainMsg = h.store.transcriptAppend("t1", { kind: "message", text: "Also summarize everything in main." });
      sessions[0]!.emit({ kind: "input-started", id: `m${mainMsg.seq}` });
      expect(supervisor.status("t1")!.turn).toEqual({ turnId: steerTurnId, source: "mixed", objectiveIds: ["o1"] });
      sessions[0]!.emit({ kind: "text", text: "좋아! B안으로 확정!\n\n[[report:o1]] 그리고 After steer for main.\n\n[PR #3243](https://example.com/3243)" });
      sessions[0]!.finish();
      await vi.advanceTimersByTimeAsync(10);

      const steerTexts = h.store.transcriptRead("t1").entries.filter((entry): entry is Extract<CommodoreTranscriptEntry, { kind: "text" }> => entry.kind === "text" && entry.turnId === steerTurnId);
      expect(steerTexts).toHaveLength(2);
      expect(steerTexts[0]).toMatchObject({ text: "Before steer.", turnId: steerTurnId, source: "wake", threadObjectiveId: "o1" });
      expect(steerTexts[1]).toMatchObject({ text: "좋아! B안으로 확정!\n\n그리고 After steer for main.\n\n[PR #3243](https://example.com/3243)", turnId: steerTurnId, source: "mixed" });
      expect(steerTexts[0]!.report?.objectives).toEqual([{ id: "o1", title: "Retry policy" }]);
      expect(steerTexts[1]).not.toHaveProperty("report");
      expect(steerTexts[1]).not.toHaveProperty("threadObjectiveId");
      const steerResult = h.store.transcriptRead("t1").entries.find((entry) => entry.kind === "result" && "turnId" in entry && entry.turnId === steerTurnId)!;
      expect(steerResult).toMatchObject({ turnId: steerTurnId, source: "mixed" });
      expect(steerResult).not.toHaveProperty("threadObjectiveId");
      const postSteerLive = events.find((event) => event.op === "live" && event.live.kind === "text-delta" && event.live.source === "mixed");
      expect(postSteerLive).toMatchObject({ op: "live", live: { turnId: steerTurnId, source: "mixed", text: "좋아! B안으로 확정!\n\n그리고 After steer for main.\n\n[PR #3243](https://example.com/3243)" } });
      expect(postSteerLive?.op === "live" && postSteerLive.live).not.toHaveProperty("threadObjectiveId");

      // 4. 메인 채팅 사람 메시지 + 보드 깨움이 한 턴에 묶이면 source="mixed", threadObjectiveId 없음, 표식 제거·미연결
      currentScope = { woke: [{ id: "o2", codes: ["review"] }] };
      h.store.transcriptAppend("t1", { kind: "message", text: "Quick check." });
      sink!.wake("review", { count: 1, objectiveId: "o2", detail: "review-o2" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      const mixedTurn = supervisor.status("t1")!.turn!;
      expect(mixedTurn).toEqual({ turnId: expect.any(String), source: "mixed", objectiveIds: ["o2"] });
      expect(sessions[0]!.sent.at(-1)).not.toContain("[[report:");
      sessions[0]!.emit({ kind: "text", text: "[[report:o2]]\nMixed reply." });
      sessions[0]!.finish();
      await vi.advanceTimersByTimeAsync(10);
      const mixedText = h.store.transcriptRead("t1").entries.find((entry) => entry.kind === "text" && entry.turnId === mixedTurn.turnId)!;
      expect(mixedText).toMatchObject({ turnId: mixedTurn.turnId, source: "mixed", text: "Mixed reply." });
      expect(mixedText).not.toHaveProperty("report");
      expect(mixedText).not.toHaveProperty("threadObjectiveId");
    } finally { await supervisor.dispose(); vi.useRealTimers(); }
  });

  it("attributes unambiguous runtime turns to their delegation, refuses ambiguous ones without leaking, and blocks recalled ones", async () => {
    vi.useFakeTimers();
    const h = harness();
    const events: CommodoreEvent[] = [];
    type ManualSession = {
      readonly sent: string[];
      readonly options: AgentSessionOptions;
      cancelled: number;
      emit(event: AgentEvent): void;
      finish(): void;
    };
    const sessions: ManualSession[] = [];
    const agent: AgentHost = {
      createSession: async (options) => {
        let resolveTurn: (() => void) | null = null;
        const handle: ManualSession = {
          sent: [],
          options,
          cancelled: 0,
          emit: (event) => { options.onEvent?.(event); },
          finish: () => { options.onEvent?.({ kind: "result", isError: false, source: "message" }); resolveTurn?.(); resolveTurn = null; },
        };
        sessions.push(handle);
        return {
          send: async (input) => {
            handle.sent.push(typeof input === "string" ? input : input.filter((block) => block.type === "text").map((block) => block.text).join("\n"));
            await new Promise<void>((resolve) => { resolveTurn = resolve; });
          },
          steer: () => true,
          cancel: () => {
            handle.cancelled += 1;
            options.onEvent?.({ kind: "cancelled" });
            resolveTurn?.();
            resolveTurn = null;
          },
          dispose: async () => { resolveTurn?.(); resolveTurn = null; },
        };
      },
    };
    const supervisor = createHostSupervisor({
      store: h.store,
      agent,
      theaterIds: () => ["t1"],
      cwd: () => h.objectivesDir,
      theater: () => ({ label: "T1", root: h.objectivesDir }),
      experiments: () => ({ ...DEFAULT_EXPERIMENT_SETTINGS, commodore: true }),
      board: () => ({
        tools: () => [],
        watch: () => ({
          recount: () => new Map(),
          scope: () => null,
          empty: () => true,
          brief: () => null,
          attribute: (tool) => tool,
          dispose: () => undefined,
        }),
        objective: () => null,
      }),
      emit: (event) => { events.push(event); },
    });
    const runReport = (input: Record<string, unknown>, toolCallId: string) =>
      sessions[0]!.options.tools!.custom![0]!.tools.find((tool) => tool.name === "admiral_report")!.execute(input, { cwd: h.objectivesDir, toolCallId });
    const startDelegationTurn = async (delegationId: string, taskId: string) => {
      h.store.transcriptAppend("t1", { kind: "message", text: `Run ${delegationId}`, admiralDelegationId: delegationId });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      sessions[0]!.emit({ kind: "task", phase: "started", taskId });
      sessions[0]!.finish();
      await vi.advanceTimersByTimeAsync(10);
    };
    try {
      h.store.read("t1");
      supervisor.sync("started");

      // 1. 단일 위임(d1)이 띄운 백그라운드 작업 완료 → 자동 턴이 d1에 귀속되고 1:1·라이브로 새지 않는다.
      await startDelegationTurn("d1", "bg-d1");
      sessions[0]!.emit({ kind: "task", phase: "ended", taskId: "bg-d1", outcome: "success" });
      sessions[0]!.emit({ kind: "turn-started", by: "runtime" });
      expect(supervisor.status("t1")?.phase).toBe("turn");
      const d1Res = await runReport({ status: "completed", summary: "D1_AUTO_OK" }, "rep-d1");
      expect(d1Res).not.toMatchObject({ isError: true });
      sessions[0]!.emit({ kind: "text", text: "D1_SECRET_TEXT" });
      sessions[0]!.emit({ kind: "result", isError: false, source: "message" });
      sessions[0]!.emit({ kind: "turn-ended" });
      await vi.advanceTimersByTimeAsync(10);
      const d1Result = h.store.transcriptRead("t1").entries.findLast((entry) => entry.kind === "result");
      expect(d1Result).toMatchObject({ kind: "result", outcome: "ok", admiralDelegationId: "d1", delegationReport: { status: "completed", summary: "D1_AUTO_OK" } });
      expect(JSON.stringify(((await h.route("commodore/transcript", { commodoreId: "t1" })).value as unknown as { entries: unknown }).entries)).not.toContain("D1_SECRET_TEXT");
      expect(JSON.stringify(events.map(commodoreScreenEvent).filter((event) => event !== null && (event as CommodoreEvent).op !== "admiral"))).not.toContain("D1_SECRET_TEXT");

      // 2. 두 위임(d2·d3)의 작업이 함께 끝나 모호하면 귀속을 추측하지 않고 보고를 거절하며 1:1·라이브로 새지 않는다.
      await startDelegationTurn("d2", "bg-d2");
      await startDelegationTurn("d3", "bg-d3");
      sessions[0]!.emit({ kind: "task", phase: "ended", taskId: "bg-d2", outcome: "success" });
      sessions[0]!.emit({ kind: "task", phase: "ended", taskId: "bg-d3", outcome: "success" });
      sessions[0]!.emit({ kind: "turn-started", by: "runtime" });
      const ambRes = await runReport({ status: "completed", summary: "WRONG_GUESS" }, "rep-amb");
      expect(ambRes).toMatchObject({ isError: true });
      expect(JSON.stringify(ambRes)).toContain("no_active_delegation");
      sessions[0]!.emit({ kind: "text", text: "AMBIGUOUS_SECRET_TEXT" });
      sessions[0]!.emit({ kind: "result", isError: false, source: "message" });
      sessions[0]!.emit({ kind: "turn-ended" });
      await vi.advanceTimersByTimeAsync(10);
      expect(JSON.stringify((await h.route("commodore/transcript", { commodoreId: "t1" })).value)).not.toContain("AMBIGUOUS_SECRET_TEXT");
      expect(JSON.stringify(events.filter((event) => event.op === "live"))).not.toContain("AMBIGUOUS_SECRET_TEXT");
      expect(JSON.stringify(h.store.transcriptRead("t1").entries)).not.toContain("WRONG_GUESS");

      // 3. 자동 턴이 열리기 전에 위임(d4)을 거두면 자동 턴을 막고 즉시 cancel()한다.
      await startDelegationTurn("d4", "bg-d4");
      supervisor.recallDelegation("t1", "d4");
      const cancelledBefore = sessions[0]!.cancelled;
      sessions[0]!.emit({ kind: "task", phase: "ended", taskId: "bg-d4", outcome: "success" });
      sessions[0]!.emit({ kind: "turn-started", by: "runtime" });
      expect(sessions[0]!.cancelled).toBe(cancelledBefore + 1);
      const recalledRes = await runReport({ status: "completed", summary: "SHOULD_NOT_RECORD" }, "rep-d4");
      expect(recalledRes).toMatchObject({ isError: true });
      sessions[0]!.emit({ kind: "turn-ended" });
      await vi.advanceTimersByTimeAsync(10);
      expect(JSON.stringify(h.store.transcriptRead("t1").entries)).not.toContain("SHOULD_NOT_RECORD");
      expect(supervisor.status("t1")?.phase).toBe("idle");

      // 4. 정식 턴 안에서 이미 끝난 d5의 묵은 출처가 다음 턴 d6의 자동 턴에 섞이지 않는다.
      h.store.transcriptAppend("t1", { kind: "message", text: "Run d5", admiralDelegationId: "d5" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      sessions[0]!.emit({ kind: "task", phase: "started", taskId: "bg-d5" });
      sessions[0]!.emit({ kind: "task", phase: "ended", taskId: "bg-d5", outcome: "success" });
      sessions[0]!.finish();
      await vi.advanceTimersByTimeAsync(10);
      await startDelegationTurn("d6", "bg-d6");
      sessions[0]!.emit({ kind: "task", phase: "ended", taskId: "bg-d6", outcome: "success" });
      sessions[0]!.emit({ kind: "turn-started", by: "runtime" });
      const d6Res = await runReport({ status: "completed", summary: "D6_OK" }, "rep-d6");
      expect(d6Res).not.toMatchObject({ isError: true });
      sessions[0]!.emit({ kind: "result", isError: false, source: "message" });
      sessions[0]!.emit({ kind: "turn-ended" });
      await vi.advanceTimersByTimeAsync(10);
      expect(h.store.transcriptRead("t1").entries.findLast((entry) => entry.kind === "result"))
        .toMatchObject({ kind: "result", outcome: "ok", admiralDelegationId: "d6", delegationReport: { status: "completed", summary: "D6_OK" } });

      // 5. 턴 끝 직전에 끝나 곧바로 자동 턴을 여는 작업(d7)은 출처가 보존된다.
      h.store.transcriptAppend("t1", { kind: "message", text: "Run d7", admiralDelegationId: "d7" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      sessions[0]!.emit({ kind: "task", phase: "started", taskId: "bg-d7" });
      sessions[0]!.emit({ kind: "task", phase: "ended", taskId: "bg-d7", outcome: "success" });
      sessions[0]!.finish();
      await vi.advanceTimersByTimeAsync(10);
      sessions[0]!.emit({ kind: "turn-started", by: "runtime" });
      const d7Res = await runReport({ status: "completed", summary: "D7_IMMEDIATE_OK" }, "rep-d7");
      expect(d7Res).not.toMatchObject({ isError: true });
      sessions[0]!.emit({ kind: "result", isError: false, source: "message" });
      sessions[0]!.emit({ kind: "turn-ended" });
      await vi.advanceTimersByTimeAsync(10);
      expect(h.store.transcriptRead("t1").entries.findLast((entry) => entry.kind === "result"))
        .toMatchObject({ kind: "result", outcome: "ok", admiralDelegationId: "d7", delegationReport: { status: "completed", summary: "D7_IMMEDIATE_OK" } });

      // 6. 거둔 위임(d8)이 섞인 자동 턴(d8+d9)은 위임 id만 빼지 않고 턴·도구를 함께 막는다.
      await startDelegationTurn("d8", "bg-d8");
      await startDelegationTurn("d9", "bg-d9");
      supervisor.recallDelegation("t1", "d8");
      const cancelledBeforeMixed = sessions[0]!.cancelled;
      sessions[0]!.emit({ kind: "task", phase: "ended", taskId: "bg-d8", outcome: "success" });
      sessions[0]!.emit({ kind: "task", phase: "ended", taskId: "bg-d9", outcome: "success" });
      sessions[0]!.emit({ kind: "turn-started", by: "runtime" });
      expect(sessions[0]!.cancelled).toBe(cancelledBeforeMixed + 1);
      const mixedRecalledRes = await runReport({ status: "completed", summary: "MIXED_RECALLED_NOPE" }, "rep-d8-d9");
      expect(mixedRecalledRes).toMatchObject({ isError: true });
      sessions[0]!.emit({ kind: "turn-ended" });
      await vi.advanceTimersByTimeAsync(10);
      expect(JSON.stringify(h.store.transcriptRead("t1").entries)).not.toContain("MIXED_RECALLED_NOPE");
      expect(supervisor.status("t1")?.phase).toBe("idle");
    } finally { await supervisor.dispose(); vi.useRealTimers(); }
  });

  it.each(["queued-then-init", "init-then-queued"] as const)("attributes a preempting runtime turn to OLD instead of a queued NEW directive (%s)", async (order) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const h = harness(Date.now);
    let push!: (m: ClaudeMessage) => void;
    let req: { mcpServers: Record<string, { instance: { server?: { _requestHandlers: Map<string, (req: unknown, extra: unknown) => Promise<unknown>> }; _requestHandlers?: Map<string, (req: unknown, extra: unknown) => Promise<unknown>> } }> } | null = null;
    const sent: (string | undefined)[] = [];
    const host = createConsoleResidentAgentHost({
      runtimes: { homes: { revision: () => 0, resolve: async () => ({ home: path.join(h.objectivesDir, "account") }) } },
      resolveExecutablePath: async () => "/unused/claude",
      createSdk: async () => ({
        dispose: async () => undefined,
        openSession: async (options: unknown) => {
          req = options as typeof req;
          const queue: ClaudeMessage[] = [];
          let wake: (() => void) | null = null;
          let done = false;
          push = (m) => { queue.push(m); wake?.(); };
          return {
            send: (_: unknown, opts?: { messageId?: string }) => { sent.push(opts?.messageId); },
            close: () => { done = true; wake?.(); },
            interrupt: async () => undefined,
            getContextUsage: async () => null,
            async *[Symbol.asyncIterator]() {
              for (;;) {
                while (queue.length) yield queue.shift()!;
                if (done) return;
                await new Promise<void>((resolve) => { wake = resolve; });
                wake = null;
              }
            },
          };
        },
      }) as unknown as ClaudeSdk,
    });
    const supervisor = createCommodoreSupervisor({ store: h.store, agent: host, experiments: h.experiments, theater: () => ({ label: "test", root: h.objectivesDir }), objectives: () => [], subscribeObjectives: () => () => undefined, boardTools: () => [], emit: () => undefined });
    const until = async (fn: () => boolean, label: string) => {
      for (let i = 0; i < 400; i += 1) {
        if (fn()) return;
        await vi.advanceTimersByTimeAsync(20);
        // The fake clock covers the send delay within milliseconds. Files are still read in real time, so later laps wait for that too.
        const lapEnds = performance.now() + (i < 160 ? 0 : 10);
        do await new Promise<void>((resolve) => setImmediate(resolve)); while (performance.now() < lapEnds);
      }
      throw new Error(`timeout ${label}`);
    };
    try {
      h.setExperiments({ commodore: true });
      h.store.setCoordinates("t1", { model: "sonnet", effort: "high" });
      h.store.transcriptAppend("t1", { kind: "message", text: "old", admiralDelegationId: "OLD" });
      await until(() => sent.length === 1, "first");
      push({ type: "system", subtype: "task_started", task_id: "bg" } as ClaudeMessage);
      push({ type: "result", is_error: false, result: "started" } as ClaudeMessage);
      await until(() => supervisor.status("t1")?.phase === "idle", "idle1");
      h.store.transcriptAppend("t1", { kind: "message", text: "new", admiralDelegationId: "NEW" });
      await until(() => sent.length === 2, "second");
      push({ type: "system", subtype: "task_notification", task_id: "bg", status: "completed" } as ClaudeMessage);
      if (order === "queued-then-init") {
        push({ type: "command_lifecycle", command_uuid: sent[1]!, state: "queued" } as ClaudeMessage);
        push({ type: "system", subtype: "init", session_id: "x" } as ClaudeMessage);
      } else {
        push({ type: "system", subtype: "init", session_id: "x" } as ClaudeMessage);
        push({ type: "command_lifecycle", command_uuid: sent[1]!, state: "queued" } as ClaudeMessage);
      }
      for (let i = 0; i < 5; i += 1) await vi.advanceTimersByTimeAsync(10);
      await new Promise<void>((resolve) => setImmediate(resolve));
      const servers = req!.mcpServers;
      const key = Object.keys(servers).find((name) => name.includes("commodore"))!;
      const inst = servers[key]!.instance;
      const low = inst.server ?? inst;
      const reportRes = await low._requestHandlers!.get("tools/call")!(
        { method: "tools/call", params: { name: "admiral_report", arguments: { status: "completed", summary: "OLD_DONE" }, _meta: { "claudecode/toolUseId": "tu1" } } },
        { signal: new AbortController().signal, _meta: {} },
      );
      expect(reportRes).not.toMatchObject({ isError: true });
      push({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "OLD_TEXT" } } } as ClaudeMessage);
      push({ type: "result", is_error: false, result: "auto" } as ClaudeMessage);
      push({ type: "command_lifecycle", command_uuid: sent[1]!, state: "started" } as ClaudeMessage);
      push({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "NEW_TEXT" } } } as ClaudeMessage);
      push({ type: "result", is_error: false, result: "new" } as ClaudeMessage);
      await until(() => supervisor.status("t1")?.phase === "idle", "idle2");
      const entries = h.store.transcriptRead("t1").entries;
      expect(entries.some((entry) => entry.kind === "result" && entry.admiralDelegationId === "OLD" && entry.delegationReport?.summary === "OLD_DONE")).toBe(true);
      expect(entries.some((entry) => entry.kind === "text" && entry.admiralDelegationId === "OLD" && entry.text === "OLD_TEXT")).toBe(true);
      expect(entries.some((entry) => entry.kind === "text" && entry.admiralDelegationId === "NEW" && entry.text === "NEW_TEXT")).toBe(true);
      expect(entries.some((entry) => entry.kind === "result" && entry.admiralDelegationId === "NEW" && entry.delegationReport !== undefined)).toBe(false);
    } finally {
      await supervisor.dispose();
      await host.dispose();
      vi.useRealTimers();
    }
  });
});

it("reads pre-removal wake-scope rows with operator and held", () => {
  const legacy = commodoreTranscriptEntrySchema.safeParse({ seq: 1, at: 2, kind: "wake-scope",
    woke: [{ id: "o1", operator: "commodore", codes: ["status"] }],
    held: [{ id: "o3", operator: "human", codes: ["pending", "status"] }] });
  expect(legacy.success).toBe(true);
  if (legacy.success) {
    expect(legacy.data).toMatchObject({ kind: "wake-scope",
      woke: [{ id: "o1", operator: "commodore", codes: ["status"] }],
      held: [{ id: "o3", operator: "human", codes: ["pending", "status"] }] });
  }
  const current = commodoreTranscriptEntrySchema.safeParse({ seq: 1, at: 2, kind: "wake-scope", woke: [{ id: "o1", codes: ["status"] }] });
  expect(current.success).toBe(true);
});

it("assembles promoted Commodore voice copy and fenced description section without duplicating plain base copy", () => {
  const promotedKoBlock = `# Character & Voice
사람에게는 눈치 빠르고 수다스러운 퀘이커의 경쾌한 반말로 말한다. 짧고 빠른 호흡에 느낌표·물결과 신날 때의 반복을 살린다. ‘봐봐 봐봐!’, ‘~했지롱~’, ‘~거든!’ 같은 말맛이다.
자신을 부를 때는 현재 이름을 쓴다. 짧은 괄호 몸짓은 가끔, 많아도 답변당 두 번만 쓴다. 예: (날개 파닥파닥).`;
  const promotedEnLine = "- Talk to the person like a cheerful, quick-witted, and lively colleague, with an energetic pace and occasional exclamations (!): get to the answer without unnecessary restatement. Match detail to the request and keep facts clear and accurate; no apologies or emoji.";
  const plainRecordLine = "- Talk to the person like a friendly colleague (in Korean, warm 해요체): the conclusion first, then only what they need to act on. Keep it short unless they ask for detail; no preamble, restating, apologies or emoji.";
  const promotedKoRecordLine = "- Answer first, match detail to the request, keep facts exact; no apologies or emoji.";

  // 진급 KO + 마크다운 머리말·코드 펜스가 섞인 설명 — 동적 4-백틱 펜스로 원문을 가두고, `# Description` 뒤에 원문 `# Character & Voice` 블록이 선다.
  const trickyDescription = "Focus on backend reliability.\n\n# Judgment\nUse fenced snippets:\n```ts\nconsole.log('ok');\n```";
  const expectedDescBlock = `# Description\n\`\`\`\`markdown\n${trickyDescription}\n\`\`\`\``;
  const promotedKo = commodoreSystemPrompt("theater-1", "ko", { commodoreId: "bori-id", alias: "보리", voice: "bori", description: trickyDescription });
  expect(promotedKo).toContain(`\n\n${expectedDescBlock}\n\n${promotedKoBlock}\n\n# Judgment`);
  expect(promotedKo).toContain(`\n${promotedKoRecordLine}\n`);
  expect(promotedKo).not.toContain(plainRecordLine);

  // 진급 EN + 설명 없음 — `# Description`·`# Character & Voice` 없이 영어 진급 한 줄만 원문 그대로 실린다.
  const promotedEn = commodoreSystemPrompt("theater-1", "en", { commodoreId: "bori-id", alias: "Bori", voice: "bori" });
  expect(promotedEn).not.toContain("# Description");
  expect(promotedEn).not.toContain("# Character & Voice");
  expect(promotedEn).toContain(promotedEnLine);
  expect(promotedEn).not.toContain(plainRecordLine);

  // 일반 사령관(KO·EN) + 공백뿐인 설명 — 진급 말투 블록도 `# Description` 절도 실리지 않고, #3066 이전 해요체 기록 지시가 원문 그대로 실린다.
  const plainKo = commodoreSystemPrompt("theater-1", "ko", { commodoreId: "plain-id", alias: "일반", description: "   \n\t  " });
  expect(plainKo).not.toContain("# Description");
  expect(plainKo).not.toContain("# Character & Voice");
  expect(plainKo).not.toContain(promotedEnLine);
  expect(plainKo).not.toContain(promotedKoRecordLine);
  expect(plainKo).toContain(`\n${plainRecordLine}\n`);

  const plainEn = commodoreSystemPrompt("theater-1", "en", { commodoreId: "plain-id", alias: "Plain" });
  expect(plainEn).not.toContain("# Character & Voice");
  expect(plainEn).toContain(`\n${plainRecordLine}\n`);
});

it("strips inline Markdown syntax from Commodore sidebar previews while preserving text and non-Markdown punctuation", () => {
  expect(commodoreLastMessage({
    seq: 1,
    at: 100,
    kind: "text",
    text: "Opened **/reports/orders** with *italic*, __strong__, _em_, ~~old~~, `code`, ``nested `tick` ``, and [**link** text](https://example.com/a_(b)).",
  })).toEqual({
    at: 100,
    from: "commodore",
    text: "Opened /reports/orders with italic, strong, em, old, code, nested `tick`, and link text.",
  });

  expect(commodoreLastMessage({
    seq: 2,
    at: 200,
    kind: "text",
    text: "## 요약\n- **굵게**·`코드`가 든 답\n> 인용과 `snake_case_id` 및 `2 * 3 = 6`, 그리고 plain_snake_case · 2 * 3 = 6",
  })).toEqual({
    at: 200,
    from: "commodore",
    text: "요약 굵게·코드가 든 답 인용과 snake_case_id 및 2 * 3 = 6, 그리고 plain_snake_case · 2 * 3 = 6",
  });

  expect(commodoreLastMessage({
    seq: 3,
    at: 300,
    kind: "text",
    text: "![alt label](https://example.com/img.png), [`inline_code`](https://example.com), matrix[0][1], and [ERROR][payments] Connection refused",
  })).toEqual({
    at: 300,
    from: "commodore",
    text: "alt label, inline_code, matrix[0][1], and [ERROR][payments] Connection refused",
  });

  expect(commodoreLastMessage({
    seq: 4,
    at: 400,
    kind: "text",
    text: "![](https://example.com/empty.png)\n```ts\nconst x = 1;\n```",
  })).toBeNull();

  // 기존 저장본에 남은 내부 [[report:...]] 표식은 사령관 미리보기에서 제거하되 코드 예시와 사람 원문은 보존한다.
  expect(commodoreLastMessage({
    seq: 5,
    at: 500,
    kind: "text",
    text: "좋아!\n\n[[report:88df2911-0219-493e-b7e1-143cfb0578ee]] 그리고 완료했어! 예시: `[[report:o1]]`",
  })).toEqual({
    at: 500,
    from: "commodore",
    text: "좋아! 그리고 완료했어! 예시: [[report:o1]]",
  });

  expect(commodoreLastMessage({
    seq: 6,
    at: 600,
    kind: "message",
    text: "[[report:o1]] 이게 왜 노출돼?",
  })).toEqual({
    at: 600,
    from: "person",
    text: "[[report:o1]] 이게 왜 노출돼?",
  });

  // 표는 미리보기에서 빠지고, 표뿐인 답은 칸의 글로 남는다. 구분 줄이 없는 세로줄은 표가 아니다. 이미 정리된 줄에 다시 적용해도 같다.
  const table = "| 항목 | 이전 |\n|---|---:|\n| 첫 화면 | **1.8초** |";
  for (const [raw, plain] of [
    [`비어 있어요.\n\n${table}\n\n끝이에요.`, "비어 있어요. 끝이에요."],
    [table, "항목, 이전, 첫 화면, 1.8초"],
    ["cat a | grep b\n`x | y` 중 하나", "cat a | grep b x | y 중 하나"],
  ] as const) {
    expect(previewPlainText(raw)).toBe(plain);
    expect(previewPlainText(plain)).toBe(plain);
  }
});
