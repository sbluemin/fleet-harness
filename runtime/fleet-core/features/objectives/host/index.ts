export { createObjectiveStorage } from "./storage.js";

import { OBJECTIVE_LAUNCH_CHANGED_EVENT_CHANNEL, OBJECTIVE_SUBAGENTS_CHANGED_EVENT_CHANNEL } from "@fleet-console/protocol/features/objectives/shared/records/types";
import type { CommodoreBoardAdapter } from "../shared/commodore-board.js";
import type { ObjectivesFeatureDeps } from "./deps.js";
import { createCommodoreBoardWatch, type StallNoticeSnapshot } from "./commodore-board.js";
import { createCommodoreBoardTools } from "./console-tools.js";
import { boardMemoryEvidence, boardMemorySummary } from "./memory-board.js";
import { createLaunchService } from "./launch.js";
import { boardDeltaNotice, commanderFreshTurnNotice, interruptedMemberMissionsNotice, memberFreshTurnNotice } from "./prompts.js";
import { createCommanderMcpTools, createMemberMcpTools, createSwarmCommanderMcpTools, FLEET_COMMANDER_MCP_SERVER, FLEET_MEMBER_MCP_SERVER, FLEET_SWARM_COMMANDER_MCP_SERVER } from "./objective-tools.js";
import { createGhPrLookup, createPrStatusService, type PrStatusService } from "./pr-status.js";
import { createObjectiveRoutes } from "./routes.js";
import { runsWithoutMissions } from "@fleet-console/protocol/features/objectives/shared/execution-mode";
import { createObjectiveStore } from "./store.js";
import { ObjectiveStoreError } from "./store.js";
import fs from "node:fs";
import { OBJECTIVE_CHANNEL, type ObjectiveEvent } from "@fleet-console/protocol/features/objectives/shared/types";
import { RESULT_LIMITS } from "@fleet-console/protocol/features/objectives/shared/results";

export type { ObjectivesFeatureDeps } from "./deps.js";
export { FLEET_COMMANDER_MCP_SERVER, FLEET_MEMBER_MCP_SERVER, FLEET_SWARM_COMMANDER_MCP_SERVER } from "./objective-tools.js";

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

    // 서브에이전트 기록은 화면만 다시 그린다 — 보드 시각도 지휘관·사령관에게 갈 알림도 건드리지 않는다.
    on(OBJECTIVE_SUBAGENTS_CHANGED_EVENT_CHANNEL, (sessionId) => {
      const current = store.find(sessionId) ?? store.findMember(sessionId)?.objective;
      if (current) store.refresh(current.id);
    });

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

    const stallNoticesByCommodore = new Map<string, Map<string, StallNoticeSnapshot>>();
    const stallNoticesFor = (commodoreId: string) => {
      let map = stallNoticesByCommodore.get(commodoreId);
      if (!map) stallNoticesByCommodore.set(commodoreId, map = new Map());
      return map;
    };

    // 사령관은 Console feature다. 보드 의미와 도구만 명시 계약으로 건넨다.
    const board: CommodoreBoardAdapter = {
      tools: (commodoreId, turn) => createCommodoreBoardTools(deps, store, launch, commodoreId, turn.readAttachments, turn.isPersonSource, turn.resolveTaskforceId, stallNoticesFor(commodoreId), turn.delegationId),
      watch: (commodoreId, sink) => createCommodoreBoardWatch({
        reads: store,
        objectives: (id) => store.list(id),
        subscribeObjectives: (listener) => deps.events.subscribe(OBJECTIVE_CHANNEL, (payload) => listener(payload as ObjectiveEvent)),
        ...(deps.consoleControl ? { observe: (objectiveId) => launch.observeBoard(objectiveId) } : {}),
        notifyCommanderRest: (objectiveId) => launch.notifyCommanderRest(objectiveId),
        stallNotices: stallNoticesFor(commodoreId),
        resumeFailures: { take: (id) => launch.takeResumeFailures(id), subscribe: (listener) => launch.subscribeResumeFailures(listener) },
      }, commodoreId, sink),
      objective: (commodoreId, id) => {
        const objective = store.find(id);
        return objective?.commodoreId === commodoreId ? { id: objective.id, commodoreId, title: objective.title, ...(objective.executionMode ? { executionMode: objective.executionMode } : {}), requestSource: objective.requestSource, ...(objective.removed ? { removed: true as const } : {}) } : null;
      },
      memoryEvidence: (commodoreId, objectiveIds, options) => boardMemoryEvidence(store, commodoreId, objectiveIds, options),
      // 메모리 정리용 짧은 보드 요약 — 이 사령관 소유 기록만 읽는다. 진행 중 목표가 오래된 보관 목표에 밀리지 않게 먼저 담는다.
      boardSummary: (commodoreId, options) => boardMemorySummary(store.records(commodoreId), commodoreId, options),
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
    const swarmCommanderTools = createSwarmCommanderMcpTools(deps, store, launch, prStatus);
    const isCommander = (sessionId: string): boolean => store.findMember(sessionId) === null && store.find(sessionId) !== null;
    // Swarm과 항해의 지휘관은 같은 서버를 쓴다. 승격해도 도구 연결이 바뀌지 않는다.
    const usesSwarmTools = (sessionId: string): boolean => runsWithoutMissions(store.find(sessionId)?.executionMode);
    registerCleanup(deps.registerMcp(FLEET_COMMANDER_MCP_SERVER, commanderTools, {
      admit: (caller) => caller.kind === "objectiveRecord" && isCommander(caller.objectiveId) && !usesSwarmTools(caller.objectiveId),
      refusal: "not_commander",
      alwaysLoad: true,
      mainThreadOnly: true,
    }));
    registerCleanup(deps.registerMcp(FLEET_SWARM_COMMANDER_MCP_SERVER, swarmCommanderTools, {
      admit: (caller) => caller.kind === "objectiveRecord" && isCommander(caller.objectiveId) && usesSwarmTools(caller.objectiveId),
      refusal: "not_swarm_commander",
      alwaysLoad: true,
      mainThreadOnly: true,
    }));
    registerCleanup(deps.registerMcp(FLEET_MEMBER_MCP_SERVER, createMemberMcpTools(deps, store, launch, prStatus), {
      admit: (caller) => caller.kind === "objectiveRecord" && store.findMember(caller.objectiveId) !== null,
      refusal: "not_member",
      alwaysLoad: true,
      mainThreadOnly: true,
    }));
    return {
      routes,
      board,
      dispose,
      listAll: store.all,
      /** 화면이 만든 지휘관 레코드를 새 목표로 세운다. 방식을 보내지 않는 옛 앱의 목표도 여기서 Swarm이 된다. */
      adoptCreated: (objectiveId: string) => { if (!store.recorded(objectiveId)) store.adopt(objectiveId, { by: "human" }); },
      executionModeOf: (objectiveId: string) => {
        const found = store.find(objectiveId);
        return found && !found.removed ? found.executionMode : undefined;
      },
      isCommanderSession: isCommander,
      isParticipantSession: (sessionId: string) => store.findMember(sessionId) !== null || store.find(sessionId) !== null,
      cliSessionContext: {
        role(sessionId: string): "commander" | "swarm-commander" | "member" | null {
          if (store.findMember(sessionId) !== null) return "member";
          const current = store.find(sessionId);
          if (!current) return null;
          return runsWithoutMissions(current.executionMode) ? "swarm-commander" : "commander";
        },
        boardUpdatedAt(sessionId: string): number | undefined {
          const current = store.findMember(sessionId)?.objective ?? store.find(sessionId);
          return current?.boardUpdatedAt;
        },
        decorateOpeningPrompt(
          sessionId: string,
          opening: {
            readonly mode: "resumed" | "fresh";
            readonly hadPriorSession: boolean;
            readonly lastActiveAt?: number;
            readonly lastBoardUpdatedAt?: number;
          },
          prompt: string,
        ): string {
          if (prompt.trimStart().startsWith("/")) return prompt;
          const memberMatch = store.findMember(sessionId);
          const current = memberMatch?.objective ?? store.find(sessionId);
          if (!current) return prompt;
          const lang = deps.objectiveRecords.get(current.id)?.objectiveLanguage === "ko" ? "ko" : "en";
          const mode = current.executionMode;
          if (opening.mode === "resumed") {
            deps.consoleControl?.consumeFreshNotice?.(sessionId);
            const delta = boardDeltaNotice(current, sessionId, opening.lastBoardUpdatedAt ?? opening.lastActiveAt, lang);
            return delta ? `${delta}${prompt}` : prompt;
          }
          const wasMarkedFresh = deps.consoleControl?.isNextOpenFresh?.(sessionId) === true;
          if (!opening.hadPriorSession && !wasMarkedFresh) return prompt;
          deps.consoleControl?.consumeFreshNotice?.(sessionId);
          if (prompt.includes("지휘관 새 세션") || prompt.includes("commander fresh session")
            || prompt.includes("구성원 「") && prompt.includes("새 세션]")
            || prompt.includes("member \"") && prompt.includes("fresh session]")) {
            return prompt;
          }
          if (memberMatch) {
            const memberRole = current.members.find((m) => m.id === memberMatch.memberId)?.role ?? "member";
            return `${memberFreshTurnNotice(current.id, memberRole, lang, mode)}${prompt}`;
          }
          const memberNotice = !runsWithoutMissions(mode)
            ? interruptedMemberMissionsNotice(current, (id) => deps.consoleControl?.isNextOpenFresh?.(id) ?? false, lang)
            : "";
          return `${commanderFreshTurnNotice(current.id, lang, memberNotice, current.members.length === 0, mode)}${prompt}`;
        },
      },
      evidenceDirectory(sessionId: string): string | null {
        const objective = store.findMember(sessionId)?.objective ?? store.find(sessionId);
        return objective && !objective.removed && !objective.archived ? store.sharedDir(objective.commodoreId, objective.id) : null;
      },
      forgetOwner: (commodoreId: string) => {
        stallNoticesByCommodore.delete(commodoreId);
        store.forgetOwner(commodoreId);
      },
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
export type ObjectivesFeature = ReturnType<typeof createObjectivesFeature>;
