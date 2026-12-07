export { createObjectiveStorage } from "./storage.js";

import { OBJECTIVE_LAUNCH_CHANGED_EVENT_CHANNEL } from "@fleet-console/protocol/features/objectives/shared/records/types";
import type { CommodoreBoardAdapter, CommodoreBoardMemoryEvidence } from "../shared/commodore-board.js";
import type { Objective } from "@fleet-console/protocol/features/objectives/shared/types";
import type { ObjectivesFeatureDeps } from "./deps.js";
import { createCommodoreBoardWatch } from "./commodore-board.js";
import { createCommodoreBoardTools } from "./console-tools.js";
import { createLaunchService } from "./launch.js";
import { createCommanderMcpTools, createMemberMcpTools, FLEET_COMMANDER_MCP_SERVER, FLEET_MEMBER_MCP_SERVER } from "./objective-tools.js";
import { createGhPrLookup, createPrStatusService, type PrStatusService } from "./pr-status.js";
import { createObjectiveRoutes } from "./routes.js";
import { createObjectiveStore } from "./store.js";
import { ObjectiveStoreError } from "./store.js";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { OBJECTIVE_CHANNEL, type ObjectiveEvent } from "@fleet-console/protocol/features/objectives/shared/types";
import { RESULT_LIMITS } from "@fleet-console/protocol/features/objectives/shared/results";

export type { ObjectivesFeatureDeps } from "./deps.js";
export { FLEET_COMMANDER_MCP_SERVER, FLEET_MEMBER_MCP_SERVER } from "./objective-tools.js";

/**
 * 목표 — Theater 의 에이전트 Objective 하나하나가 목표다.
 *
 * 목표와 실행 신분은 사령관의 `objectives/<목표>/objective.json`에 함께 산다.
 * Objective은 실행·화면 호환을 위한 메모리 어댑터이고, 변경은 전부 `objectives:objective` 사건으로 브라우저에 닿는다.
 * 목표를 수행하는 세션은 역할 서버 하나만 받는다 — 지휘관은 `fleet-commander` 로, 구성원은 `fleet-member` 로.
 * 보드는 `console_objectives`(목록 화면)·`console_objectives_detail`(목표 화면)로,
 * 사령관 세션은 같은 보드를 `fleet-commodore` 의 성격별 `objective_*` 도구로 쓴다.
 */
const objectiveIdOf = (payload: unknown): string | null => {
  const objectiveId = (payload as { objectiveId?: unknown } | null)?.objectiveId;
  return typeof objectiveId === "string" ? objectiveId : null;
};

export function createObjectivesFeature(deps: ObjectivesFeatureDeps) {
  const cleanups: Array<() => void> = [];
  const registerCleanup = (cleanup: () => void) => { cleanups.push(cleanup); };
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    for (const cleanup of cleanups.reverse()) {
      try { cleanup(); } catch (error) { console.warn("[objectives] cleanup failed:", error); }
    }
    cleanups.length = 0;
  };
  try {
    const dirOf = (commodoreId: string): string | null => deps.storage?.directory(commodoreId) ?? null;
    const releaseChannel = deps.events.registerSseChannel(OBJECTIVE_CHANNEL);
    registerCleanup(releaseChannel);
    let prStatus: PrStatusService | undefined;
    let watchQuiet: () => void = () => {};
    const store = createObjectiveStore({ dirOf, storage: deps.storage, commodoreIds: () => deps.storage?.owners().map((owner) => owner.commodoreId) ?? [], objectiveRecords: deps.objectiveRecords, coordinates: (objectiveId) => deps.consoleControl?.coordinates?.(objectiveId) ?? null, advertisedTools: (objectiveId) => deps.consoleControl?.advertisedTools?.(objectiveId) ?? null, liveSwitch: !!deps.consoleControl?.setCoordinates, observe: (objectiveId) => deps.consoleControl?.observe(objectiveId) ?? null, onAssignment: () => watchQuiet(), emit: (event, source) => {
      deps.events.publish(OBJECTIVE_CHANNEL, event);
      // 관측 자체는 PR 대상·완료 여부를 바꾸지 않는다. 화면 방송만 하고 같은 응답을 다시 스캔하지 않는다.
      if (source !== "pr-observation") prStatus?.refresh(event.objectiveId);
    } });
    prStatus = createPrStatusService(store, { lookup: createGhPrLookup({ cwd: deps.paths.consoleDataDir, objectiveCwd: (objectiveId) => deps.paths.resolveObjectivePath?.(objectiveId) ?? null }), onError: (code) => console.warn(`[objectives] ${code}`) });
    registerCleanup(() => prStatus!.dispose());
    const collectEvidence = () => { try { store.evidenceCollect(); } catch { console.warn("[objectives] evidence_cleanup_failed"); } };
    collectEvidence();

    // 기동·통지는 한 서비스여야 한다 — 라우트와 Console 도구가 각자 만들면 같은 목표의 기동이 겹친다.
    const launch = createLaunchService(deps, store, {
      commodoreCommander: (commodoreId) => deps.commodoreCommander?.(commodoreId) ?? null,
      commodoreSession: (commodoreId) => deps.commodoreSession?.(commodoreId) ?? null,
      commodoreCoordinates: (commodoreId) => deps.commodoreCoordinates?.(commodoreId) ?? null,
      commodoreAutoMemoryEnabled: deps.commodoreAutoMemoryEnabled,
    });
    watchQuiet = () => launch.watchReportQuiet();
    registerCleanup(() => launch.dispose());
    // 옛 정리 데이터는 기간으로 지우지 않는다. 이관 실패는 원본을 둔 채 다음 주기·재시작에서 재시도한다.
    const migrateRemoved = () => { void launch.migrateRemoved().catch((error) => console.warn(`[objectives] removed archive recovery failed: ${error instanceof Error ? error.message : "unexpected_failure"}`)); };
    const evidenceGc = setInterval(() => { collectEvidence(); migrateRemoved(); }, RESULT_LIMITS.evidenceGcMs);
    evidenceGc.unref?.();
    registerCleanup(() => clearInterval(evidenceGc));
    const on = (channel: string, run: (objectiveId: string, payload: unknown) => void) => {
      const off = deps.events.subscribe(channel, (payload) => {
        const objectiveId = objectiveIdOf(payload);
        if (!objectiveId) return;
        try { run(objectiveId, payload); } catch (error) { console.warn(`[objectives] ${channel} failed: ${error instanceof Error ? error.message : String(error)}`); }
      });
      registerCleanup(off);
    };
    // 지휘관이 닫히면 담당도 함께 닫는다. 레코드는 복원 불가로 확정될 때(purged) 거둔다 — 유예 동안 복원하면 목표도 돌아온다.
    // 후속으로 만든 Objective 이 지워지거나 돌아오면 그 원본의 배치 표시(생성됨·삭제됨)도 다시 방송한다.
    on("objective:deleted", (objectiveId) => { launch.objectiveRecordDeleted(objectiveId); launch.followupTargetChanged(objectiveId); });
    on("objective:purged", (objectiveId) => { launch.objectiveRecordPurged(objectiveId); launch.followupTargetChanged(objectiveId); });
    // 원본이 복원되면 멈춰 있던 후속 생성을 같은 키로 이어 간다(지운 동안에는 만들지 않는다). 사라진 동안 놓았던 구성원의 이번 턴 뒤
    // 예약도 다시 건다 — 삭제 유예에서 되돌렸든 보관에서 되살렸든(완료 해제 포함) 같은 사건이다.
    on("objective:restored", (objectiveId) => {
      launch.markNextOpenFresh(objectiveId);
      const current = store.find(objectiveId);
      if (current) {
        for (const member of current.members) launch.markNextOpenFresh(member.id);
      }
      launch.objectiveRecordChanged(objectiveId);
      launch.resumeFollowups(objectiveId);
      launch.followupTargetChanged(objectiveId);
      launch.resumeReservations(objectiveId);
    });
    // 사이드바·채팅 보관은 launch.archive를 거치지 않고 이 사건만 낸다. 레코드 보관도 같은 사건을 내므로 판단 세션 폐기는 여기만 둔다.
    // 사건 id는 루트와 구성원 세션으로 나뉘어 온다. 세션이 없는 키는 게이트웨이가 넘긴다.
    on("objective:archived", (objectiveId) => {
      launch.objectiveRecordChanged(objectiveId);
      launch.followupTargetChanged(objectiveId);
      void launch.releaseRoutingSession(objectiveId);
    });
    on("objective:renamed", (objectiveId) => launch.objectiveRecordChanged(objectiveId));
    // 사람이 채팅 화면에서 모델을 바꾸거나 옛 터미널 목표가 채팅으로 채택·재개돼도 명단은 지금 세션 좌표를 말해야 한다 — 지휘관이든 구성원이든 그 목표를 다시 방송한다.
    on(OBJECTIVE_LAUNCH_CHANGED_EVENT_CHANNEL, (objectiveId) => launch.objectiveRecordChanged(objectiveId));

    migrateRemoved();
    // 기동 시 보관되지 않은 진행 중/대기 목표 세션은 다음 열기에서 새 세션으로 열리도록 표시한다.
    for (const current of store.all()) {
      if (current.archived || current.removed) continue;
      launch.markNextOpenFresh(current.id);
      for (const member of current.members) launch.markNextOpenFresh(member.id);
    }
    // 완료 여부가 아니라 미완료 Core 요청만 재접수한다. 과거 완료 목표의 자동 보관은 하지 않는다.
    // 그다음 진행 중이던 목표를 잇는다 — 재시작 때문에 사령관이 지휘관을 깨울 일이 없게.
    void launch.resumeObjectiveIntents().catch((error) => console.warn(`[objectives] Objective request recovery failed: ${error instanceof Error ? error.message : "unexpected_failure"}`))
      .then(() => launch.resumeInProgress())
      .catch((error) => console.warn(`[objectives] In-progress resume failed: ${error instanceof Error ? error.message : "unexpected_failure"}`));
    // 끝나지 않은 후속 생성 — 재시작 전에 creating 으로 남은 항목을 같은 목표 ID로 이어 간다.
    try { launch.resumeFollowups(); }
    catch (error) { console.warn(`[objectives] follow-up resume skipped: ${error instanceof Error ? error.message : String(error)}`); }
    // 구성원의 모델 예약 — 「다음 재개」 시절의 옛 기록은 적용으로 거두고, 이번 턴 뒤를 기다리던 예약은 감시를 다시 건다.
    try { launch.resumeReservations(); }
    catch (error) { console.warn(`[objectives] member reservation resume skipped: ${error instanceof Error ? error.message : String(error)}`); }
    // 이미 live 인 지휘관·구성원 — 이 다음에 실패 판정이 바뀌면 열린 보드가 upsert 로 받는다. 활동 사건 채널은 없다.
    try { launch.watchLiveOutcomes(); }
    catch (error) { console.warn(`[objectives] outcome watch skipped: ${error instanceof Error ? error.message : String(error)}`); }
    // 배정된 준비 임무의 무보고 — 대상이 없으면 타이머를 걸지 않는다. 이후 배정이 다시 건다.
    try { launch.watchReportQuiet(); }
    catch (error) { console.warn(`[objectives] report quiet watch skipped: ${error instanceof Error ? error.message : String(error)}`); }

    const routes = createObjectiveRoutes(deps, store, launch, prStatus);
    // 합동 캠페인 일괄 확정으로 생성한 휴면 목표는 사령관 SDK 자동 턴을 깨우지 않는다(명시적 개시 전 무과금 안전장치).
    const silentCreationIds = new Set<string>();

    // 사령관은 Console feature다. 보드 의미와 도구만 명시 계약으로 건넨다.
    const board: CommodoreBoardAdapter = {
      tools: (commodoreId, turn) => createCommodoreBoardTools(deps, store, launch, commodoreId, turn.readAttachments),
      watch: (commodoreId, sink) => createCommodoreBoardWatch({
        objectives: (id) => store.list(id),
        subscribeObjectives: (listener) => deps.events.subscribe(OBJECTIVE_CHANNEL, (payload) => listener(payload as ObjectiveEvent)),
        ...(deps.consoleControl ? { observe: (objectiveId) => launch.observeBoard(objectiveId) } : {}),
        notifyCommanderRest: (objectiveId) => launch.notifyCommanderRest(objectiveId),
        isSilentCreation: (objectiveId) => silentCreationIds.has(objectiveId),
        resumeFailures: { take: (id) => launch.takeResumeFailures(id), subscribe: (listener) => launch.subscribeResumeFailures(listener) },
      }, commodoreId, sink),
      objective: (commodoreId, id) => {
        const objective = store.find(id);
        return objective?.commodoreId === commodoreId ? { id: objective.id, commodoreId, title: objective.title, ...(objective.removed ? { removed: true as const } : {}) } : null;
      },
      memoryEvidence: (commodoreId, objectiveIds, options) => {
        const picked = new Map<string, Objective>();
        for (const id of objectiveIds.slice(0, 20)) {
          if (picked.has(id)) continue;
          const found = store.find(id);
          if (found && found.commodoreId === commodoreId) picked.set(found.id, found);
        }
        const recentLimit = Math.max(0, Math.min(5, options?.recentLimit ?? 0));
        if (recentLimit > 0) {
          const recent = [...store.records(commodoreId)]
            .sort((a, b) => objectiveUpdatedAt(b) - objectiveUpdatedAt(a))
            .slice(0, recentLimit);
          for (const found of recent) {
            if (!picked.has(found.id)) picked.set(found.id, found);
          }
        }
        return [...picked.values()].map(formatBoardMemoryEvidence);
      },
      // 목표 라우트가 남긴 언어 중 가장 최근 것 — 사령관에 저장된 언어가 없을 때만 쓴다.
      language: (commodoreId) => {
        const latest = deps.objectiveRecords.list().filter((node) => node.commodoreId === commodoreId && (node.objectiveLanguage === "ko" || node.objectiveLanguage === "en")).sort((a, b) => b.ts.updatedAt - a.ts.updatedAt)[0];
        return latest?.objectiveLanguage === "ko" ? "ko" : "en";
      },
      // 보내는 사령관의 자기 목표 이미지 — 남의 목표·임의 경로는 읽지 않는다.
      briefImages: (commodoreId) => (ids) => {
        const unavailable = (detail?: string) => new ObjectiveStoreError("attachment_not_available", undefined, { hint: "Use image IDs allowed by this tool. If an image is unavailable, ask the person to resend it.", ...(detail ? { detail } : {}) });
        if (!ids.length || new Set(ids).size !== ids.length) throw unavailable();
        const own = new Map(store.list(commodoreId).flatMap((objective) => (objective.attachments ?? []).map((attachment) => [attachment.id, { objective, attachment }] as const)));
        return ids.map((id) => {
          const found = own.get(id);
          if (!found) throw unavailable();
          let file: string;
          try { file = store.attachmentPath(found.objective, found.attachment); }
          catch { throw unavailable(); }
          let fd: number;
          try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); }
          catch { throw unavailable(); }
          try {
            const stat = fs.fstatSync(fd);
            if (!stat.isFile()) throw unavailable();
            const data = fs.readFileSync(fd);
            if (data.byteLength !== found.attachment.bytes) throw unavailable();
            return { id, mime: found.attachment.type, bytes: data };
          } catch (error) {
            if (error instanceof ObjectiveStoreError) throw error;
            throw unavailable();
          } finally { try { fs.closeSync(fd); } catch { /* 닫기 실패는 무시 */ } }
        });
      },
    };

    // 같은 보드 코드 한 곳을 공유한다 — 역할 서버는 자기 세션에만 토큰을 낸다(예약 등록·역할 승인).
    const commanderTools = createCommanderMcpTools(deps, store, launch, prStatus);
    const isCommander = (sessionId: string): boolean => store.findMember(sessionId) === null && store.find(sessionId) !== null;
    registerCleanup(deps.registerMcp(FLEET_COMMANDER_MCP_SERVER, commanderTools, {
      admit: (caller) => caller.kind === "objectiveRecord" && isCommander(caller.objectiveId),
      refusal: "not_commander",
      alwaysLoad: true,
    }));
    registerCleanup(deps.registerMcp(FLEET_MEMBER_MCP_SERVER, createMemberMcpTools(deps, store, launch, prStatus), {
      admit: (caller) => caller.kind === "objectiveRecord" && store.findMember(caller.objectiveId) !== null,
      refusal: "not_member",
      alwaysLoad: true,
    }));
    const createDormantObjective = async (input: {
      readonly commodoreId: string;
      readonly theaterId: string;
      readonly title: string;
      readonly note?: string | undefined;
      readonly requestSource?: { readonly kind: "direct" } | { readonly kind: "taskforce"; readonly taskforceId: string; readonly seq?: number | undefined } | undefined;
      readonly language?: "ko" | "en" | undefined;
    }) => {
      const objectiveId = randomUUID();
      if (silentCreationIds.size >= 500) {
        const oldest = silentCreationIds.values().next().value;
        if (oldest !== undefined) silentCreationIds.delete(oldest);
      }
      silentCreationIds.add(objectiveId);
      try {
        const created = await launch.create(
          {
            objectiveId,
            commodoreId: input.commodoreId,
            theaterId: input.theaterId,
            theaterIdSpecified: Boolean(input.theaterId),
            title: input.title,
            ...(input.note ? { note: input.note } : {}),
            ...(input.requestSource ? { requestSource: input.requestSource } : {}),
          },
          { language: input.language ?? "ko", actor: "human" },
        );
        return {
          id: created.id,
          commodoreId: created.commodoreId,
          theaterId: created.theaterId,
          title: created.title,
        };
      } catch (error) {
        silentCreationIds.delete(objectiveId);
        throw error;
      }
    };
    return {
      routes,
      board,
      dispose,
      listAll: store.all,
      createDormantObjective,
      isCommanderSession: (sessionId: string) => store.findMember(sessionId) === null && store.find(sessionId) !== null,
      forgetOwner: store.forgetOwner,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
export type ObjectivesFeature = ReturnType<typeof createObjectivesFeature>;

const MAX_BOARD_EVIDENCE_SUMMARY = 400;

function objectiveUpdatedAt(objective: Objective): number {
  return objective.boardUpdatedAt ?? objective.done?.at ?? objective.removed?.at ?? objective.createdAt;
}

function formatBoardMemoryEvidence(objective: Objective): CommodoreBoardMemoryEvidence {
  const status: CommodoreBoardMemoryEvidence["status"] = objective.removed ? "removed" : objective.archived ? "archived" : objective.done ? "done" : "open";
  const parts: string[] = [`status=${status}`];
  if (objective.removed?.reason) parts.push(`removed: ${objective.removed.reason}`);
  if (objective.removed?.mergedInto) parts.push(`mergedInto: ${objective.removed.mergedInto.id}`);
  for (const decision of objective.decisions.slice(-2)) {
    const chosen = decision.question.options.filter((option) => decision.answer.selectedOptionIds.includes(option.id)).map((option) => option.label);
    const label = [decision.question.header ?? decision.question.text, chosen.length ? chosen.join(", ") : null].filter(Boolean).join(" -> ");
    if (label) parts.push(`decision: ${label}`);
  }
  const metCount = objective.criteria.filter((criterion) => criterion.met).length;
  if (objective.criteria.length > 0) parts.push(`criteria: ${metCount}/${objective.criteria.length} met`);
  for (const result of objective.results.slice(-2)) {
    const ref = result.kind === "pr" ? `PR #${result.number}` : result.label || result.kind;
    if (ref) parts.push(`result: ${ref}`);
  }
  const retro = objective.handoff?.retrospective;
  if (retro) {
    for (const point of [...retro.wentWell.slice(0, 1).map((item) => item.point), ...retro.fellShort.slice(0, 1).map((item) => item.point)]) {
      if (point.trim()) parts.push(`handoff: ${point}`);
    }
  }
  const raw = parts.join(" | ").replace(/\s+/gu, " ").trim();
  const masked = raw
    .replace(/\b(bearer)\s+[A-Za-z0-9._~+/=-]{8,}/giu, "$1 ***")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/gu, "sk-***")
    .replace(/\/(?:Users|home)\/[^/\s"']+/gu, "/$HOME")
    .replace(/[A-Za-z]:\\Users\\[^\\\s"']+/gu, "C:\\Users\\***");
  const summary = masked.length > MAX_BOARD_EVIDENCE_SUMMARY ? `${masked.slice(0, MAX_BOARD_EVIDENCE_SUMMARY - 1)}…` : masked;
  return {
    objectiveId: objective.id,
    title: objective.title.slice(0, 120),
    status,
    updatedAt: objectiveUpdatedAt(objective),
    summary,
  };
}
