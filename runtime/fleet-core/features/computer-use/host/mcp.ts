import { randomUUID } from "node:crypto";
import { release as systemRelease } from "node:os";
import { createExecutorSessionManager, createServedMcpEndpoint, type McpHttpTransport } from "@fleet-console/agent-runtime/mcp";
import { createMcpToolRegistry, createMcpToolSnapshotStore } from "@fleet-console/agent-runtime/tools";
import { createEmbeddedMcpServer, defineTool, type ClaudeGatewayMcpServer } from "@fleet-console/agent-runtime/claude";
import type { AdmiralMcpSession } from "../../execution/shared/admiral-mcp.js";
import type { ConsoleMcpTool } from "../../execution/shared/tools.js";
import { z } from "zod";
import type { ObjectiveRecord } from "@fleet-console/protocol/features/objectives/shared/records/types";
import type { ComputerUseService } from "./computer-use.js";
import type { ComputerUseHostState, ComputerUseResult } from "../runtime/platform.js";
import { gateResult, renderSessionEnd, textResult } from "./computer-use-render.js";
import { computerUseFeedbackTool } from "./computer-use-tools.js";
import type { createFeedbackStore, FeedbackFields } from "../../feedback/store.js";

export const FLEET_COMPUTER_USE_MCP_SERVER = "fleet-computer-use";

export interface ComputerUseMcpDeps {
  readonly transport?: McpHttpTransport;
  readonly service: ComputerUseService;
  readonly feedback?: { readonly store: ReturnType<typeof createFeedbackStore>; readonly fleetVersion: string };
  readonly onFailure?: (kind: string, error: unknown) => void;
  /**
   * 호출자 Objective 단위 판정의 재료. 주어지면 조회·정리를 포함한 **모든** 도구가 실험 플래그와
   * 그 Objective의 토글을 둘 다 요구한다. 없으면(테스트·플러그인 없는
   * 구성) 실험 플래그만 본다.
   */
  readonly objectiveRecords?: () => readonly ObjectiveRecord[];
  readonly resolveObjective?: (id: string) => ObjectiveRecord | null;
  readonly experimentEnabled?: () => boolean;
  readonly language?: () => "en" | "ko" | null;
  /**
   * 패널 안 허용 요청 브로커를 호스트 조립이 주입한다.
   * 주어지면 허용받지 않은 Objective 호출은 거부 대신 붙잡혀 그 패널에 카드를 띄운다. 답은 거절 또는 계속 허용이다.
   */
  readonly requests?: ComputerUseRequestPort;
  /**
   * 호출한 세션 → 사용 컨텍스트. 자식 세션은 루트(contextId)의 허용과 기기를 함께 쓴다. `shared` 는 자식 세션이 있는 묶음이라는
   * 뜻이고, 그때만 기기 소유자를 루트 하나로 정규화해 참가자들이 직렬로 나눠 쓴다. 없으면 호출한 Objective 자신이다.
   */
  readonly useContext?: (objectiveId: string) => ComputerUseScope | null;
  /** 공유 묶음에서 기기를 쓰는 참가자가 바뀌었다 — 호스트가 사용 스냅숏(조작자)을 다시 흘린다. */
  readonly onActorChange?: () => void;
}

export interface ComputerUseScope {
  readonly contextId: string;
  readonly participantId: string;
  readonly shared: boolean;
}

function scopeOf(deps: ComputerUseMcpDeps, objectiveId: string): ComputerUseScope {
  return deps.useContext?.(objectiveId) ?? { contextId: objectiveId, participantId: objectiveId, shared: false };
}

/** Objective 호출자에게만 붙는 설명 — 플러그인 호출자는 카드를 띄우지 않는다. */
const OBJECTIVE_REQUEST_NOTE = " Desktop calls may wait up to 4 min for device access in the Objective panel.";

/** 요청 브로커 중 컴퓨터 사용이 쓰는 몫. */
export interface ComputerUseRequestPort {
  hold(input: {
    readonly objectiveId: string;
    readonly participantId?: string;
    readonly capability: "computer";
    readonly tool: string;
    readonly signal?: AbortSignal;
    readonly authorized: () => boolean;
    readonly withdrawn?: () => boolean;
  }): Promise<"always" | "authorized" | "declined" | "no_response" | "stopped" | "withdrawn">;
}

export function readComputerUseFlag(payload: Record<string, unknown> | undefined): { readonly enabled: true; readonly language: "en" | "ko" } | null {
  const value = payload?.computerUse;
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (record.enabled !== true) return null;
  return { enabled: true, language: record.language === "ko" ? "ko" : "en" };
}

/** 세션 라벨 → 호출자 Objective id. Chat 세션은 `chat:` 접두를 단다. */
export function objectiveIdFromSessionLabel(label: string | undefined): string {
  const value = label ?? "";
  return value.startsWith("chat:") ? value.slice(5) : value;
}

type ComputerUseRefusal = "experiment_disabled" | "objectiveRecord_not_authorized" | "plugin_not_authorized" | "caller_unresolved" | "declined_by_user" | "no_response" | "desktop_required" | "desktop_update_required";

const REFUSAL_REMEDY = {
  experiment_disabled: { actor: "user", surface: "settings", path: ["Settings", "Experiments", "Computer Use"] },
  objectiveRecord_not_authorized: { actor: "none", surface: "none", path: [] },
  plugin_not_authorized: { actor: "user", surface: "caller_menu", path: ["Caller menu", "Computer Use"] },
  caller_unresolved: { actor: "none", surface: "none", path: [] },
  declined_by_user: { actor: "user", surface: "objectiveRecord_panel", path: ["Objective panel", "Computer Use request"] },
  no_response: { actor: "user", surface: "objectiveRecord_panel", path: ["Objective panel", "Computer Use request"] },
  desktop_required: { actor: "user", surface: "none", path: [] },
  desktop_update_required: { actor: "user", surface: "none", path: [] },
} as const satisfies Record<ComputerUseRefusal, { readonly actor: string; readonly surface: string; readonly path: readonly string[] }>;

const DESKTOP_HOST_INSTRUCTION = "Relay the message to the user. Retry only after they complete that step. Do not try another route to their desktop for this request.";

const REFUSAL_INSTRUCTION: Record<ComputerUseRefusal, string> = {
  experiment_disabled: "Computer Use is turned off for this Console, so the host refused this call. This is not a transient failure. Do not retry and do not look for another route to the user's computer. Ask the user to turn on Settings > Experiments > Computer Use, then stop and wait for them. Once they do, repeat this exact call: it succeeds with no restart and no reconnection.",
  objectiveRecord_not_authorized: "Do not retry or use another route to the person's computer. Report the missing authorization and stop.",
  plugin_not_authorized: "You have not been authorized to use the computer, so the host refused this call. This is not a transient failure. Do not retry and do not look for another route to the user's computer. Ask the user to turn on Computer Use in your own ··· menu, then stop and wait for them. Once they do, repeat this exact call: it succeeds with no restart and no reconnection.",
  caller_unresolved: "This session is not bound to a Console Objective, so Computer Use can never answer it. Do not retry and do not ask the user to change a setting — nothing they can turn on fixes this. Continue without the computer.",
  declined_by_user: "The person declined this Computer Use request in the Objective panel. Do not request Computer Use again in this turn and do not look for another route to the user's computer. Continue the task without the computer, and tell the person what you could not do.",
  no_response: "Nobody answered the Computer Use request in the Objective panel within four minutes, so the host refused this call. Do not keep calling Computer Use tools in this turn. Continue without the computer, and tell the person they can allow it from the panel card the next time you ask.",
  // 관리 Desktop 연결 문제는 권한 거절이 아니다 — 사람이 할 일은 message가 말하고, 지시는 두 사유가 같다(문구 자문 b2eae033).
  desktop_required: DESKTOP_HOST_INSTRUCTION,
  desktop_update_required: DESKTOP_HOST_INSTRUCTION,
};

const REFUSAL_MESSAGE: Record<ComputerUseRefusal, Record<"en" | "ko", string>> = {
  experiment_disabled: {
    en: "Computer Use is turned off. Turn on Settings > Experiments > Computer Use — it applies immediately, with no restart.",
    ko: "컴퓨터 사용이 꺼져 있습니다. 설정 > 실험 기능 > 컴퓨터 사용을 켜 주세요. 켜면 다시 연결하지 않아도 곧바로 이어집니다.",
  },
  objectiveRecord_not_authorized: {
    en: "Computer Use is not authorized for this Objective.",
    ko: "이 목표에 컴퓨터 사용이 허용되지 않았습니다.",
  },
  plugin_not_authorized: {
    en: "Computer Use is not allowed here. Turn on Computer Use in the ··· menu of the one you are talking to — it applies immediately, with no restart.",
    ko: "여기에는 컴퓨터 사용이 허용되지 않았습니다. 대화 상대의 ··· 메뉴에서 「컴퓨터 사용」을 켜 주세요. 켜면 다시 연결하지 않아도 곧바로 이어집니다.",
  },
  caller_unresolved: {
    en: "This session is not bound to a Console Objective, so Computer Use is unavailable to it.",
    ko: "이 세션은 Console 목표에 묶여 있지 않아 컴퓨터 사용을 쓸 수 없습니다.",
  },
  declined_by_user: {
    en: "You declined Computer Use for this Objective. It continues without the computer.",
    ko: "이 목표의 컴퓨터 사용을 거절했습니다. 컴퓨터 없이 계속합니다.",
  },
  no_response: {
    en: "The Computer Use request got no answer, so it was declined. It continues without the computer.",
    ko: "컴퓨터 사용 요청에 답이 없어 거절로 처리했습니다. 컴퓨터 없이 계속합니다.",
  },
  desktop_required: {
    en: "The Computer Use connection is down. Reconnect the Fleet Desktop that manages this Console.",
    ko: "컴퓨터 사용 연결이 끊겼습니다. 이 Console을 관리하는 Fleet Desktop을 다시 연결해 주세요.",
  },
  desktop_update_required: {
    en: "The Fleet Desktop managing this Console is connected but is not providing Computer Use. Update Fleet Desktop.",
    ko: "이 Console을 관리하는 Fleet Desktop은 연결되어 있지만 컴퓨터 사용을 제공하지 않습니다. Fleet Desktop을 업데이트해 주세요.",
  },
};

function refuse(reason: ComputerUseRefusal, objectiveId: string | null, language: "en" | "ko") {
  // 거절·무응답과 메뉴가 없는 목표 미허용 fallback은 이번 턴에서 다시 두드릴 길이 아니다.
  const actionable = reason === "experiment_disabled" || reason === "plugin_not_authorized" || reason === "desktop_required" || reason === "desktop_update_required";
  return { content: [{ type: "text" as const, text: JSON.stringify({
    error: "computer_use_not_authorized", reason,
    retryable: actionable, retryAfter: actionable ? "user_action" : "never",
    remedy: { ...REFUSAL_REMEDY[reason], ...(objectiveId ? { objectiveId } : {}) },
    agentInstruction: REFUSAL_INSTRUCTION[reason],
    message: REFUSAL_MESSAGE[reason][language],
  }) }], isError: true };
}

/**
 * 호출자 Objective 단위 판정. 실험 플래그와 그 Objective의 토글이
 * 둘 다 참일 때만 통과하고, 어느 쪽이 막았는지를 구분해 돌려준다. 신원이 풀리지 않으면 거부한다.
 */
function computerUseDenial(deps: ComputerUseMcpDeps, sessionLabel: string | undefined): { readonly reason: ComputerUseRefusal; readonly objectiveId: string | null; readonly language: "en" | "ko" } | null {
  if (!deps.objectiveRecords) return null;
  // 자식 세션의 허용은 루트의 것이다 — 판정은 루트 노드의 payload 와 루트 키의 허가로 한다.
  const id = scopeOf(deps, objectiveIdFromSessionLabel(sessionLabel)).contextId;
  const fallback = deps.language?.() ?? "en";
  const objectiveRecord = deps.resolveObjective?.(id) ?? deps.objectiveRecords().find((op) => op.id === id);
  if (!objectiveRecord) return { reason: "caller_unresolved", objectiveId: null, language: fallback };
  const flag = readComputerUseFlag(objectiveRecord);
  const language = flag?.language ?? fallback;
  if (deps.experimentEnabled?.() !== true) return { reason: "experiment_disabled", objectiveId: objectiveRecord.id, language };
  if (!flag) return { reason: "objectiveRecord_not_authorized", objectiveId: objectiveRecord.id, language };
  return null;
}

/**
 * 헬퍼를 띄울 관리 Desktop이 지금 없다. 비관리 Console은 지원하지 않는 것으로 앞에서 걸러진다.
 * 끊긴 동안에도 도구는 남겨 두고 호출만 거절한다 — Desktop이 다시 붙으면 재연결 없이 다음 호출부터 쓴다.
 */
function desktopRefusal(deps: ComputerUseMcpDeps, language: "en" | "ko") {
  const status = deps.service.host().status;
  if (status === "manager_disconnected") return refuse("desktop_required", null, language);
  if (status === "desktop_outdated") return refuse("desktop_update_required", null, language);
  return null;
}

/** 피드백 기록의 OS. 헬퍼는 관리 Desktop 기기에서 돌므로 Console의 OS가 아니라 그 Desktop의 것을 적는다. */
function feedbackOs(host: ComputerUseHostState, helperOs: string | undefined): string {
  const platform = host.platform ?? process.platform;
  if (helperOs) return `${platform === "win32" ? "Windows" : platform === "darwin" ? "macOS" : platform} ${helperOs}`;
  return host.platform ? `${host.platform} ${host.osRelease ?? "unknown"}` : `${process.platform} ${systemRelease()}`;
}

function denyComputerUse(deps: ComputerUseMcpDeps, sessionLabel: string | undefined) {
  const denial = computerUseDenial(deps, sessionLabel);
  return denial ? refuse(denial.reason, denial.objectiveId, denial.language) : null;
}

/**
 * 허용받지 않은 Objective 호출을 붙잡아 그 패널에 허용 요청 카드를 띄운다. 카드는 그 Objective의 허용만 묻는다 —
 * 실험 스위치를 끈 것은 사람이 이미 내린 답이므로 붙잡지 않고 바로 거부하고, 기다리는 사이 스위치가 꺼지면
 * 카드를 거두고 같은 사유로 거부한다.
 */
async function holdComputerUse(deps: ComputerUseMcpDeps, sessionLabel: string, tool: string, signal: AbortSignal) {
  const denial = computerUseDenial(deps, sessionLabel);
  if (!denial) return null;
  const requests = deps.requests;
  if (!requests || !denial.objectiveId || denial.reason !== "objectiveRecord_not_authorized") return refuse(denial.reason, denial.objectiveId, denial.language);
  const outcome = await requests.hold({
    objectiveId: denial.objectiveId,
    participantId: scopeOf(deps, objectiveIdFromSessionLabel(sessionLabel)).participantId,
    capability: "computer",
    tool,
    signal,
    authorized: () => computerUseDenial(deps, sessionLabel) === null,
    withdrawn: () => deps.experimentEnabled?.() !== true,
  });
  if (outcome === "declined") return refuse("declined_by_user", denial.objectiveId, denial.language);
  if (outcome === "no_response") return refuse("no_response", denial.objectiveId, denial.language);
  if (outcome === "withdrawn") return refuse("experiment_disabled", denial.objectiveId, denial.language);
  if (outcome === "stopped") return refuse(denial.reason, denial.objectiveId, denial.language);
  return denyComputerUse(deps, sessionLabel);
}
export interface ComputerUseMcpConnection extends AdmiralMcpSession {
  recordCaller(label: string): { readonly owner: string; readonly actor: string } | null;
  cancelSession(label: string): void;
  dispose(): Promise<void>;
}

/** 플러그인 에이전트 세션 하나에 묻어 들어가는 기기 조작 서버 — Objective 신원이 없는 호출자용. */
export interface ComputerUsePluginConnection {
  recordCaller(): { readonly owner: string; readonly actor: string } | null;
  readonly embeddedServer: ClaudeGatewayMcpServer;
  /** `embeddedServer`와 같은 도구·같은 핸들러를 정의 목록으로 — 프로세스 안 서버를 받지 못하는 런타임에 HTTP 로 내줄 때 쓴다. */
  readonly tools: readonly ConsoleMcpTool[];
  readonly toolNames: readonly string[];
  /** 허용을 거둔 순간 — 진행 중 호출을 끊고 잡고 있던 기기를 놓는다. 다음 호출은 `enabled()`가 거부한다. */
  revoke(): void;
  dispose(): Promise<void>;
}

export interface ComputerUsePluginOptions {
  readonly enabled: () => boolean;
  readonly language?: () => "en" | "ko" | null;
  /**
   * 상주 호출자(사령관)용. 실험 스위치가 꺼진 채 열린 세션에도 서버를 내준다 — 호출은 여전히 호출마다 스위치를 묻고
   * 거부하므로, 사람이 스위치를 켜는 순간 다시 연결하지 않아도 다음 호출부터 쓴다. 지원하지 않는 플랫폼에는 내주지 않는다.
   */
  readonly resident?: boolean;
  /** 이 연결을 쓰는 사령관. 기기를 잡은 동안 사용 표식(objective-use)이 이 사령관을 말한다. */
  readonly commodoreId?: string;
}

/** Console 조회 MCP와 도구·토큰·소유권을 공유하지 않는 기기 조작 서버. */
export function createComputerUseMcpHost(deps: ComputerUseMcpDeps) {
  const connections = new Set<ComputerUseMcpConnection>();
  const pluginConnections = new Set<ComputerUsePluginConnection>();
  // 진행 중인 도구 호출을 호출자 Objective별로 기억한다 — 허용을 거둘 때 아직 기기를 잡기 전
  // (대상 풀이 중)인 호출까지 끊어야 한다. 소유자 라벨은 잡은 뒤에만 서므로 그것만으로는 모자란다.
  const inFlight = new Map<string, Set<AbortController>>();
  const participantInFlight = new Map<string, Set<AbortController>>();
  const objectiveRecordOwners = new Map<string, string>();
  // 사령관 세션의 기기 소유자 → 사령관. Objective 소유자(objectiveRecordOwners)와 겹치지 않는다.
  const commodoreOwners = new Map<string, string>();
  // 기기를 지금 쓰는(마지막으로 부른) 참가자 — 공유 소유자에서는 루트와 다르다. 캡처 스냅숏의 actor 가 읽는다.
  const ownerActors = new Map<string, string>();
  // 연결마다 공유 묶음을 가진다 — 턴 종료·허용 회수가 모든 연결의 묶음에 닿도록 호스트가 이 고리를 돈다.
  const groupHooks = new Set<{ leave(contextId: string, participantId: string): boolean; revoke(contextId: string): void }>();
  let disposed = false;
  const feedbackEnabled = () => deps.feedback !== undefined && deps.service.status().enabled && (deps.experimentEnabled?.() ?? true);
  const feedbackSchema = z.fromJSONSchema(computerUseFeedbackTool.inputSchema);
  const fileFeedback = async (input: unknown, actor: string, sessionKey: string, objectiveId?: string) => {
    if (!deps.feedback || !feedbackEnabled()) return refuse("experiment_disabled", objectiveId ?? null, deps.language?.() ?? "en");
    const parsed = feedbackSchema.safeParse(input);
    if (!parsed.success || !(parsed.data as FeedbackFields).summary.trim()) return textResult("error invalid_params: Check the documented feedback fields.", true);
    const helper = deps.service.helperInfo();
    try {
      const { id, occurrences } = await deps.feedback.store.submit(parsed.data as FeedbackFields, {
        actor, sessionKey, objectiveId, fleetVersion: deps.feedback.fleetVersion,
        helperVersion: helper?.helperVersion, os: feedbackOs(deps.service.host(), helper?.os),
        recentCalls: deps.service.recentCalls(sessionKey),
      });
      return textResult(occurrences === 1 ? `filed ${id}` : `updated ${id} (occurrences ${occurrences})`);
    } catch (error) {
      if (error instanceof Error && error.message === "invalid_feedback_fields") return textResult("error invalid_params: Check the documented feedback fields.", true);
      // 파일 경로나 사용자 텍스트는 모델과 진단 로그에 싣지 않는다.
      deps.onFailure?.("computer_use_feedback_write_failed", new Error("feedback_write_failed"));
      return textResult("error feedback_write_failed: The feedback could not be saved.", true);
    }
  };
  return {
    objectiveIdForOwner: (owner: string) => objectiveRecordOwners.get(owner) ?? null,
    /** 그 소유자의 기기를 지금 쓰는 참가자(호출한 세션). 공유 묶음이 아니면 소유 Objective 자신이다. */
    actorForOwner: (owner: string) => ownerActors.get(owner) ?? objectiveRecordOwners.get(owner) ?? null,
    /** 그 소유자의 기기를 쓰는 사령관(사령관 세션의 호출). 목표 세션이면 null. */
    commodoreIdForOwner: (owner: string) => commodoreOwners.get(owner) ?? null,
    connect(): ComputerUseMcpConnection {
      if (disposed) throw new Error("Computer Use MCP host is disposed");
      const prefix = randomUUID();
      const owner = (label: string) => `${prefix}:${label}`;
      const concurrentOwner = (scope: ComputerUseScope) => owner(`p:${scope.contextId}:${scope.participantId}`);
      const owners = new Set<string>();
      const actors = new Set<string>();
      const controller = new AbortController();
      const registry = createMcpToolRegistry();
      const sessions = createMcpToolSnapshotStore();
      const snapshotStore = {
        ...sessions,
        getToolsForSession: (token: string) => sessions.getToolsForSession(token).filter(({ name }) => name !== computerUseFeedbackTool.name || feedbackEnabled()),
        getToolNamesForSession: (token: string) => new Set([...sessions.getToolNamesForSession(token)].filter((name) => name !== computerUseFeedbackTool.name || feedbackEnabled())),
      };
      /**
       * 공유 묶음 — 자식 세션이 있는 컨텍스트의 참가자들이 기기 하나를 나눠 쓴다. 소유자 라벨은 루트 하나(`${prefix}:${contextId}`)라
       * 서비스의 단일 점유 규칙은 묶음 밖과의 경계로만 남는다. 묶음 안에서는:
       * - 호출은 거부 대신 줄을 서 한 번에 하나씩 기기에 닿는다(`tail`).
       * - 한 참가자의 취소(턴 종료·중단)는 그 참가자에게만 곧바로 「취소됨」을 돌려준다. 서비스에 넘기는 신호는 묶음의 수명뿐이라
       *   기기를 놓지 않는다 — 네이티브 호출은 취소 신호를 받지 못하므로(브로커를 멈추는 것만이 취소다) 이미 보낸 조작은 끝까지
       *   돌고 그 결과는 버려지며, 다음 호출은 그것이 끝난 뒤에야 시작한다. 동시에 두 조작이 기기에 닿는 일은 없다.
       * - 기기는 마지막 참가자가 빠질 때(턴 종료·computer_session end) 놓는다.
       */
      interface SharedGroup { readonly label: string; readonly lifetime: AbortController; readonly participants: Set<string>; readonly calls: Map<AbortController, string>; tail: Promise<unknown> }
      const groups = new Map<string, SharedGroup>();
      const releaseGroup = (contextId: string) => {
        const group = groups.get(contextId);
        if (!group) return;
        groups.delete(contextId);
        for (const call of group.calls.keys()) call.abort();
        group.calls.clear();
        group.participants.clear();
        group.lifetime.abort();
        deps.service.release(group.label);
        owners.delete(group.label);
        objectiveRecordOwners.delete(group.label);
        ownerActors.delete(group.label);
      };
      /** 한 참가자가 묶음에서 빠진다 — 그 참가자의 호출만 끊고, 남은 참가자가 없으면 기기를 놓는다. 묶음이 있었으면 true. */
      const leaveGroup = (contextId: string, participantId: string): boolean => {
        const group = groups.get(contextId);
        if (!group) return false;
        for (const [call, participant] of group.calls) if (participant === participantId) { call.abort(); group.calls.delete(call); }
        group.participants.delete(participantId);
        deps.service.forgetViews(owner(participantId));
        if (group.participants.size === 0) releaseGroup(contextId);
        return true;
      };
      const groupHook = { leave: leaveGroup, revoke: releaseGroup };
      groupHooks.add(groupHook);
      const cancelled = (): ComputerUseResult => ({ content: [{ type: "text", text: JSON.stringify({ error: "computer_use_call_cancelled", hint: "Your turn ended or was stopped, so this call was cancelled for you. The shared Computer Use session stays with the other participants. An action already sent to the app may still complete; read the window again before acting." }) }], isError: true });
      type SharedStep =
        | { readonly kind: "result"; readonly value: ComputerUseResult }
        | { readonly kind: "branch"; readonly next: Promise<ComputerUseResult> };
      const runConcurrentParticipant = async (spec: ReturnType<ComputerUseService["specs"]>[number], args: unknown, context: Parameters<ReturnType<ComputerUseService["specs"]>[number]["execute"]>[1], scope: ComputerUseScope) => {
        const participantLabel = concurrentOwner(scope);
        const actor = owner(scope.participantId);
        owners.add(participantLabel);
        actors.add(actor);
        objectiveRecordOwners.set(participantLabel, scope.contextId);
        ownerActors.set(participantLabel, scope.participantId);
        const call = new AbortController();
        const groupCalls = inFlight.get(scope.contextId) ?? new Set<AbortController>();
        groupCalls.add(call);
        inFlight.set(scope.contextId, groupCalls);
        const participantKey = `${scope.contextId}:${scope.participantId}`;
        const ownCalls = participantInFlight.get(participantKey) ?? new Set<AbortController>();
        ownCalls.add(call);
        participantInFlight.set(participantKey, ownCalls);
        const signals = [call.signal, controller.signal, ...(context.signal ? [context.signal] : [])];
        try {
          return await deps.service.execute(spec.id, args, participantLabel, AbortSignal.any(signals), { actor });
        } finally {
          groupCalls.delete(call);
          if (groupCalls.size === 0) inFlight.delete(scope.contextId);
          ownCalls.delete(call);
          if (ownCalls.size === 0) participantInFlight.delete(participantKey);
        }
      };
      const runShared = async (spec: ReturnType<ComputerUseService["specs"]>[number], args: unknown, context: Parameters<ReturnType<ComputerUseService["specs"]>[number]["execute"]>[1], scope: ComputerUseScope) => {
        let group = groups.get(scope.contextId);
        if (!group) {
          group = { label: owner(scope.contextId), lifetime: new AbortController(), participants: new Set(), calls: new Map(), tail: Promise.resolve() };
          groups.set(scope.contextId, group);
        }
        const shared = group;
        owners.add(shared.label);
        objectiveRecordOwners.set(shared.label, scope.contextId);
        const actor = owner(scope.participantId);
        actors.add(actor);
        if (spec.id === "computer_session" && sessionEndSchema.safeParse(args).success) {
          // 부른 참가자의 참여만 끝낸다 — 기기는 마지막 참가자가 빠질 때 놓는다.
          leaveGroup(scope.contextId, scope.participantId);
          const groupReleased = !groups.has(scope.contextId);
          if (groupReleased) await deps.service.waitForRelease();
          deps.service.rememberSessionEnd(actor);
          const deviceReleased = groupReleased && deps.service.activeOperators().length === 0;
          return renderSessionEnd(deviceReleased);
        }
        shared.participants.add(scope.participantId);
        deps.onActorChange?.();
        const call = new AbortController();
        shared.calls.set(call, scope.participantId);
        const mine = AbortSignal.any([call.signal, controller.signal, ...(context.signal ? [context.signal] : [])]);
        const run: Promise<SharedStep> = shared.tail.then(async (): Promise<SharedStep> => {
          if (mine.aborted || shared.lifetime.signal.aborted) return { kind: "result", value: cancelled() };
          if (deps.service.supportsConcurrency() === true && ownerActors.get(shared.label) && ownerActors.get(shared.label) !== scope.participantId) {
            shared.calls.delete(call);
            if (![...shared.calls.values()].includes(scope.participantId)) shared.participants.delete(scope.participantId);
            const next = runConcurrentParticipant(spec, args, context, scope);
            // 마지막 대기 호출까지 모두 분기해 그룹이 비면 남겨진 공유 소유자·헬퍼를 즉시 회수한다.
            if (groups.get(scope.contextId) === shared && shared.participants.size === 0 && shared.calls.size === 0) {
              releaseGroup(scope.contextId);
            }
            return { kind: "branch", next };
          }
          if (ownerActors.get(shared.label) !== scope.participantId) { ownerActors.set(shared.label, scope.participantId); deps.onActorChange?.(); }
          const value = await deps.service.execute(spec.id, args, shared.label, AbortSignal.any([shared.lifetime.signal, controller.signal]), { actor, canDeliver: () => !mine.aborted });
          return { kind: "result", value };
        });
        shared.tail = run.then(() => undefined, () => undefined);
        try {
          const settled = await new Promise<SharedStep>((resolve, reject) => {
            const onAbort = () => resolve({ kind: "result", value: cancelled() });
            if (mine.aborted) { onAbort(); return; }
            mine.addEventListener("abort", onAbort, { once: true });
            run.then((value) => { mine.removeEventListener("abort", onAbort); resolve(mine.aborted ? { kind: "result", value: cancelled() } : value); }, (error) => { mine.removeEventListener("abort", onAbort); reject(error); });
          });
          return settled.kind === "branch" ? await settled.next : settled.value;
        } finally { shared.calls.delete(call); }
      };
      const sessionEndSchema = z.strictObject({ op: z.literal("end") });
      for (const spec of deps.service.specs()) {
        registry.registerAgentTool({ ...spec, ...(deps.requests ? { description: spec.description + OBJECTIVE_REQUEST_NOTE } : {}), execute: async (args, context) => {
          if (!context.sessionLabel || controller.signal.aborted) return { content: [{ type: "text", text: "Computer Use session or arguments unavailable" }], isError: true };
          if (!deps.service.status().supported) return gateResult("computer_use_platform_unsupported");
          const offline = desktopRefusal(deps, deps.language?.() ?? "en");
          if (offline) return offline;
          // 허용은 도구 호출마다 다시 읽는다 — Objective 토글과 실험 끄기는 재연결 없이 다음 호출부터 듣는다.
          // Objective의 허용을 받지 않았으면 패널에서 사람의 답을 기다린다.
          const denied = await holdComputerUse(deps, context.sessionLabel, spec.id, AbortSignal.any([controller.signal, ...(context.signal ? [context.signal] : [])]));
          if (denied) return denied;
          if (controller.signal.aborted) return { content: [{ type: "text", text: "Computer Use session unavailable" }], isError: true };
          const scope = scopeOf(deps, objectiveIdFromSessionLabel(context.sessionLabel));
          if (scope.shared) {
            const existingGroup = groups.get(scope.contextId);
            if (deps.service.supportsConcurrency() === true && (!existingGroup || !existingGroup.participants.has(scope.participantId))) {
              return runConcurrentParticipant(spec, args, context, scope);
            }
            return runShared(spec, args, context, scope);
          }
          const sessionLabel = owner(context.sessionLabel);
          owners.add(sessionLabel);
          actors.add(sessionLabel);
          const objectiveId = objectiveIdFromSessionLabel(context.sessionLabel);
          objectiveRecordOwners.set(sessionLabel, objectiveId);
          const call = new AbortController();
          const calls = inFlight.get(objectiveId) ?? new Set<AbortController>();
          calls.add(call);
          inFlight.set(objectiveId, calls);
          const signals = [call.signal, controller.signal, ...(context.signal ? [context.signal] : [])];
          return spec.execute(args, { ...context, sessionLabel, signal: AbortSignal.any(signals) })
            .finally(() => { calls.delete(call); if (calls.size === 0) inFlight.delete(objectiveId); });
        } });
      }
      if (deps.feedback) {
        const { name, description, inputSchema } = computerUseFeedbackTool;
        registry.registerAgentTool({
          id: name, tag: name, title: name, promptSnippet: "", whenToUse: [], whenNotToUse: [], usageGuidelines: [], description, parameters: inputSchema,
          execute: async (args, context) => {
            if (!context.sessionLabel || controller.signal.aborted || context.signal?.aborted) return refuse("caller_unresolved", null, deps.language?.() ?? "en");
            const objectiveId = objectiveIdFromSessionLabel(context.sessionLabel);
            const scope = scopeOf(deps, objectiveId);
            return fileFeedback(args, scope.participantId, owner(scope.shared ? scope.participantId : context.sessionLabel), scope.contextId);
          },
        });
      }
      const server = createServedMcpEndpoint({ transport: deps.transport, serverInfo: { name: FLEET_COMPUTER_USE_MCP_SERVER }, toolSnapshotStore: snapshotStore });
      const manager = createExecutorSessionManager({ runtimes: [{ name: FLEET_COMPUTER_USE_MCP_SERVER, runtime: { registry, snapshotStore, server, onFailure: deps.onFailure } }] });
      let closed = false;
      let closing: Promise<void> | null = null;
      const release = (label: string) => {
        const id = owner(label);
        // 터미널(PTY) 루트의 라벨은 루트 id 그대로라 공유 묶음의 소유자 라벨과 같아진다 — 그 기기는 묶음이 마지막 참가자와 함께 놓는다.
        if (![...groups.values()].some((group) => group.label === id)) { deps.service.release(id); owners.delete(id); objectiveRecordOwners.delete(id); ownerActors.delete(id); }
        // 공유 묶음의 참가자라면 그 참가자만 묶음 또는 동시 참가자 세션에서 뺀다 — 다른 참가자의 호출은 그대로 간다.
        const scope = scopeOf(deps, objectiveIdFromSessionLabel(label));
        const participantLabel = concurrentOwner(scope);
        if (owners.has(participantLabel)) {
          deps.service.release(participantLabel);
          owners.delete(participantLabel);
          objectiveRecordOwners.delete(participantLabel);
          ownerActors.delete(participantLabel);
          deps.service.forgetViews(owner(scope.participantId));
        }
        leaveGroup(scope.contextId, scope.participantId);
      };
      const cleanup = () => {
        for (const contextId of [...groups.keys()]) releaseGroup(contextId);
        for (const id of owners) { deps.service.release(id); objectiveRecordOwners.delete(id); ownerActors.delete(id); }
        for (const actor of actors) deps.service.forgetRecent(actor);
        actors.clear();
        owners.clear(); manager.cleanup();
      };
      const connection: ComputerUseMcpConnection = {
        // 같은 연결에서 이 참가자가 이미 받은 소유권만 빌린다. 공유 소유자의 마지막 조작자는 호출자 신원이 아니다.
        recordCaller: (label) => {
          if (closed || !deps.service.status().enabled || computerUseDenial(deps, label)) return null;
          const scope = scopeOf(deps, objectiveIdFromSessionLabel(label));
          if (!scope.shared) {
            const id = owner(label);
            return owners.has(id) ? { owner: id, actor: id } : null;
          }
          const actor = owner(scope.participantId);
          const group = groups.get(scope.contextId);
          if (group?.participants.has(scope.participantId)) return { owner: group.label, actor };
          const participantLabel = concurrentOwner(scope);
          return owners.has(participantLabel) ? { owner: participantLabel, actor } : null;
        },
        getEndpoint: async () => { if (closed) throw new Error("Computer Use MCP disposed"); return manager.getEndpoint(); },
        issueSessionToken: (request) => {
          if (closed) throw new Error("Computer Use MCP disposed");
          // 실험 스위치는 런치가 이 서버를 싣는지를 정한다. 꺼져 있으면 토큰을 내지 않고, 런치는 토큰이 없는
          // 서버를 빼므로 그 세션에는 도구가 없다. 켜진 채 연 세션은 도중에 꺼도 도구가 남지만 호출은 바로
          // 거부되고(호출마다 판정), 꺼진 채 연 세션은 도중에 켜도 다음 자식 런치(새 세션·재개·휴면 해제·
          // 표면 전환)부터 도구를 받는다 — Agent CLI의 MCP 구성은 spawn 시점에 고정된다.
          if (!deps.service.status().enabled) { manager.releaseSessionToken(request.label); return []; }
          return manager.issueSessionToken(request);
        },
        cancelSession: release,
        releaseSessionToken: (label) => { release(label); manager.releaseSessionToken(label); },
        cleanup,
        dispose: () => {
          if (closing) return closing;
          closed = true;
          controller.abort();
          cleanup();
          groupHooks.delete(groupHook);
          connections.delete(connection);
          closing = server.stop();
          return closing;
        },
      };
      connections.add(connection);
      return connection;
    },
    /**
     * Objective이 아닌 호출자(플러그인 에이전트 세션)에게 붙는 서버. HTTP 세션 토큰 대신 세션에
     * 묻어 들어가는 임베디드 서버이고, 허용은 호출마다 `enabled()`와 실험 스위치를 함께 묻는다.
     * 소유자 라벨은 연결마다 유일해 `revoke()`가 자기
     * 것만 놓는다. 실험 스위치가 꺼져 있으면 서버를 내주지 않는다(null) — Objective 런치와 같이 꺼진 채
     * 연 세션에는 도구가 없다.
     */
    connectPlugin(options: ComputerUsePluginOptions): ComputerUsePluginConnection | null {
      if (disposed) throw new Error("Computer Use MCP host is disposed");
      const status = deps.service.status();
      if (!(options.resident ? status.supported : status.enabled)) return null;
      const owner = `${randomUUID()}:plugin`;
      if (options.commodoreId) commodoreOwners.set(owner, options.commodoreId);
      const controller = new AbortController();
      const calls = new Set<AbortController>();
      let closed = false;
      const language = () => options.language?.() ?? deps.language?.() ?? "en";
      // 한 도구의 핸들러는 하나다 — 프로세스 안 서버(Claude)와 HTTP 로 내주는 목록(`tools`)이 같은 함수를 부른다.
      const handlers: { readonly id: string; readonly description: string; readonly inputSchema: Readonly<Record<string, unknown>>; readonly schema: unknown; readonly run: (args: unknown, context?: { readonly signal?: AbortSignal }) => Promise<{ content: readonly Readonly<Record<string, unknown>>[]; isError?: boolean }> }[] = deps.service.specs().map((spec) => {
        const schema = z.fromJSONSchema(spec.parameters as Parameters<typeof z.fromJSONSchema>[0]);
        const run = async (args: unknown, context?: { readonly signal?: AbortSignal }): Promise<{ content: readonly Readonly<Record<string, unknown>>[]; isError?: boolean }> => {
          if (closed || controller.signal.aborted || context?.signal?.aborted) return { content: [{ type: "text", text: "Computer Use session unavailable" }], isError: true };
          if (!deps.service.status().supported) return gateResult("computer_use_platform_unsupported");
          const offline = desktopRefusal(deps, language());
          if (offline) return offline;
          // 허용은 도구 호출마다 다시 읽는다 — 플러그인 소유자의 허용과 실험 끄기는 재연결 없이 다음 호출부터 듣는다.
          if (deps.experimentEnabled?.() !== true) return refuse("experiment_disabled", null, language());
          if (!options.enabled()) return refuse("plugin_not_authorized", null, language());
          const parsed = schema.safeParse(args);
          if (!parsed.success) return { content: [{ type: "text", text: "Computer Use arguments invalid" }], isError: true };
          const call = new AbortController();
          calls.add(call);
          try {
            const signals = [call.signal, controller.signal, ...(context?.signal ? [context.signal] : [])];
            const result = await spec.execute(parsed.data, { cwd: "", sessionLabel: owner, signal: AbortSignal.any(signals) });
            // 호출 중에 허용이 걷혔으면 이미 모은 결과도 내보내지 않는다 — 거부의 의미가 시간에 따라 새면 안 된다.
            if (!options.enabled()) return refuse("plugin_not_authorized", null, language());
            return result as { content: readonly Readonly<Record<string, unknown>>[]; isError?: boolean };
          } finally {
            calls.delete(call);
          }
        };
        return { id: spec.id, description: spec.description, inputSchema: spec.parameters as Readonly<Record<string, unknown>>, schema, run };
      });
      const includeFeedback = deps.feedback !== undefined && (options.resident ? status.supported : feedbackEnabled());
      if (includeFeedback) {
        const { name, description, inputSchema } = computerUseFeedbackTool;
        handlers.push({ id: name, description, inputSchema: inputSchema as Readonly<Record<string, unknown>>, schema: feedbackSchema, run: async (args, context) => {
          if (closed || controller.signal.aborted || context?.signal?.aborted) return refuse("caller_unresolved", null, language());
          return fileFeedback(args, owner, owner);
        } });
      }
      const embeddedServer = createEmbeddedMcpServer({ name: FLEET_COMPUTER_USE_MCP_SERVER, tools: handlers.map(({ id, description, schema, run }) => defineTool(id, description, schema as unknown as Record<string, unknown>, (args) => run(args))) });
      const revoke = () => {
        for (const call of calls) call.abort();
        calls.clear();
        deps.service.release(owner);
      };
      const connection: ComputerUsePluginConnection = {
        recordCaller: () => !closed && options.enabled() && deps.experimentEnabled?.() === true && deps.service.status().enabled
          ? { owner, actor: owner } : null,
        embeddedServer,
        tools: handlers.map(({ id, description, inputSchema, run }): ConsoleMcpTool => ({ name: id, description, inputSchema, execute: (args, context) => run(args, context) })),
        toolNames: [...deps.service.specs().map((spec) => spec.id), ...(includeFeedback ? [computerUseFeedbackTool.name] : [])],
        revoke,
        dispose: async () => {
          if (closed) return;
          closed = true;
          controller.abort();
          revoke();
          deps.service.forgetRecent(owner);
          commodoreOwners.delete(owner);
          pluginConnections.delete(connection);
        },
      };
      pluginConnections.add(connection);
      return connection;
    },
    /**
     * 한 Objective의 허용을 거둘 때 부른다. 그 Objective(터미널·Chat 세션 어느 쪽이든)의 진행 중
     * 호출을 끊고, 기기를 잡고 있으면 즉시 놓는다 — 다음 호출이 거부되는 것만으로는 이미 인가를
     * 통과해 대상을 풀고 있는 호출이나 진행 중인 조작이 멈추지 않는다.
     */
    revokeObjective(objectiveId: string): void {
      // 자식 세션의 허용은 루트의 것이라 거두는 것도 루트 전체다(묶음의 모든 참가자 호출과 기기).
      const contextId = scopeOf(deps, objectiveId).contextId;
      for (const call of inFlight.get(contextId) ?? []) call.abort();
      for (const hook of groupHooks) hook.revoke(contextId);
      deps.service.releaseWhere((label) =>
        objectiveRecordOwners.get(label) === contextId
        || label.endsWith(`:${contextId}`)
        || label.endsWith(`:chat:${contextId}`));
    },
    /**
     * 한 참가자의 턴이 끝났다. 공유 묶음이면 그 참가자의 호출만 끊고 묶음에서 빼며, 기기는 마지막 참가자가 빠질 때 놓는다.
     * 동시 점유 모드에서는 그 참가자의 전용 세션만 놓아 같은 목표의 다른 참가자를 방해하지 않는다.
     */
    endParticipant(objectiveId: string): void {
      const scope = scopeOf(deps, objectiveId);
      if (scope.shared) {
        for (const hook of groupHooks) hook.leave(scope.contextId, scope.participantId);
        const participantKey = `${scope.contextId}:${scope.participantId}`;
        for (const call of participantInFlight.get(participantKey) ?? []) call.abort();
        deps.service.releaseWhere((label) => label.endsWith(`:p:${scope.contextId}:${scope.participantId}`));
        return;
      }
      for (const call of inFlight.get(objectiveId) ?? []) call.abort();
      deps.service.releaseWhere((label) =>
        objectiveRecordOwners.get(label) === objectiveId
        || label.endsWith(`:${objectiveId}`)
        || label.endsWith(`:chat:${objectiveId}`));
    },
    async dispose(): Promise<void> {
      disposed = true;
      await Promise.all([...connections].map((connection) => connection.dispose()));
      await Promise.all([...pluginConnections].map((connection) => connection.dispose()));
      await deps.service.stop();
    },
  };
}
