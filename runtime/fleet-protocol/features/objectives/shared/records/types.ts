import type { ExecutionMode } from "../execution-mode.js";
export * from "./archive.js";

export interface ObjectiveGeometry {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly zIndex: number;
}

export interface ObjectiveTimestamps {
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ChildSession {
  [key: string]: unknown;
  readonly id: string;
  readonly ts: ObjectiveTimestamps;
}

/** 자식은 부모 레코드에만 저장된다. 이 필드는 Objective 자신의 메타데이터가 아니다. */
export interface ObjectiveRecord {
  readonly commodoreId: string;
  readonly cwd?: string;
  [key: string]: unknown;
  readonly sessions?: readonly ChildSession[];
  readonly id: string;
  readonly theaterId: string;
  /** null은 Console core 소유이며, 문자열은 플러그인의 이름공간이다. */
  readonly title: string;
  /** 자식 조회·화면용 파생 뷰에만 있다. state.json의 최상위 Objective에는 저장하지 않는다. */
  readonly parentObjectiveId?: string;
  /** 최신 수행 방식 — 응답 시 실시간 투영된다. */
  readonly executionMode?: ExecutionMode;
  readonly ts: ObjectiveTimestamps;
}

export interface ObjectiveLaunchInfo {
  readonly sessionName: string | null;
  readonly model?: string;
  readonly effort?: string;
  /** launch 때 예약한 좌표가 아니라 첫 턴의 provider 세션이 실제로 잡혔는가. */
  readonly started: boolean;
}

/** 휴면 launch로 태어난 Objective인지 나타내는 영속 마커. */
export function wasObjectiveBornDormant(payload: Record<string, unknown>): boolean {
  return payload.dormantBorn === true;
}

/**
 * 이 빌드가 만든 Objective 레코드. 디스크에서 복원한 예전 세션에는 없다.
 * message 도구 이주 문장은 이 표식이 없는 세션에만 한 번 붙인다.
 */
export const MESSAGE_CHANNEL_KNOWN_KEY = "messageChannelKnown";

export function messageChannelKnown(payload: Record<string, unknown> | null | undefined): boolean {
  return payload?.[MESSAGE_CHANNEL_KNOWN_KEY] === true;
}

export function readObjectiveLaunch(payload: Record<string, unknown>): ObjectiveLaunchInfo {
  const value = payload.session;
  const session = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  return {
    sessionName: typeof session.sessionName === "string" && session.sessionName.length > 0 ? session.sessionName : null,
    ...(typeof session.model === "string" && session.model.length > 0 ? { model: session.model } : {}),
    ...(typeof session.effort === "string" && session.effort.length > 0 ? { effort: session.effort } : {}),
    // Fleet이 첫 턴을 자식에 건넨 시각(`startedAt`). 이관 전 레코드는 그때 받아 적던 CLI 좌표가 같은 사실을 말한다.
    started: (typeof session.startedAt === "string" && session.startedAt.length > 0)
      || (typeof session.id === "string" && session.id.length > 0
        && typeof session.capturedAt === "string" && session.capturedAt.length > 0
        && session.source !== "launch"),
  };
}

function retainLaunchPolicy(written: Record<string, unknown>, live: Record<string, unknown> | null | undefined, key: "userQuestions"): Record<string, unknown> {
  const policy = live?.[key];
  if (policy === "blocked" || policy === "default") return written[key] === policy ? written : { ...written, [key]: policy };
  if (!(key in written)) return written;
  const next = { ...written };
  delete next[key];
  return next;
}

/**
 * @deprecated 사람 질문 정책은 더 이상 없다 — Console이 띄우는 Claude 세션은 `AskUserQuestion`을 늘 뺀다. API v1
 * 플러그인의 import가 깨지지 않도록 남긴 payload 도우미이며, 호스트는 이 값을 읽지 않는다.
 */
export type UserQuestions = "blocked" | "default";

/** @deprecated `UserQuestions` 참고. 호스트는 이 값을 읽지 않는다. */
export function userQuestionsBlocked(payload: Record<string, unknown> | null | undefined): boolean {
  return payload?.userQuestions === "blocked";
}

/** @deprecated `UserQuestions` 참고. 다른 payload 키는 그대로 두고 그 값만 바꾼다. 값이 같으면 같은 객체를 돌려준다. */
export function withUserQuestions(payload: Record<string, unknown>, policy: UserQuestions): Record<string, unknown> {
  if (payload.userQuestions === policy) return payload;
  return { ...payload, userQuestions: policy };
}

/** @deprecated `UserQuestions` 참고. 기존 값을 옮긴다. */
export function retainUserQuestions(written: Record<string, unknown>, live: Record<string, unknown> | null | undefined): Record<string, unknown> {
  return retainLaunchPolicy(written, live, "userQuestions");
}

/** 기존 세션 좌표·이름·실행 정책을 유지하며 프리셋을 바꾼다. */
export function withObjectiveLaunchPreset(payload: Record<string, unknown>, preset: { readonly model?: string; readonly effort?: string }): Record<string, unknown> {
  const value = payload.session;
  const session = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  return { ...payload, session: { ...session, ...(preset.model !== undefined ? { model: preset.model } : {}), ...(preset.effort !== undefined ? { effort: preset.effort } : {}) } };
}

export interface ObjectiveRecordCreateInput {
  readonly commodoreId: string;
  readonly cwd?: string;
  [key: string]: unknown;
  readonly id?: string;
  readonly theaterId: string;
  /** null은 Console core 소유이며, 문자열은 플러그인의 이름공간이다. */
  readonly title: string;
  readonly createdAt?: number;
}

export interface ObjectiveRecordPatchInput {
  [key: string]: unknown;
  readonly title?: string;
}

/**
 * 서버 안 이벤트 채널 — Objective(자식 세션 포함)의 `readObjectiveLaunch` 투영(세션 이름·표면·모델·effort·개시)이 실제로
 * 바뀌면 한 번 난다. 채팅의 모델 적용, 채팅↔터미널 전환, 재개·세션 캡처가 모두 같은 호스트 patch 를 지나므로 이 채널 하나로
 * 전부 들린다. 힌트일 뿐 값은 싣지 않는다 — 구독자는 `objectiveRecords.get` 으로 지금 값을 다시 읽는다. 브라우저로는 나가지 않는다.
 */
export const OBJECTIVE_LAUNCH_CHANGED_EVENT_CHANNEL = "objective:launch-changed";

/**
 * 서버 안 이벤트 채널 — 세션이 부른 서브에이전트 기록(`subagentCalls`)이 바뀌었다. 값은 싣지 않으며 브라우저로도 나가지 않는다.
 */
export const OBJECTIVE_SUBAGENTS_CHANGED_EVENT_CHANNEL = "objective:subagents-changed";

export interface ObjectiveLaunchChangedEvent {
  readonly objectiveId: string;
  /** 자식 세션이면 그 부모 Objective, 최상위 Objective 이면 null. */
  readonly parentObjectiveId: string | null;
}

/** 세션이 직접 부른 서브에이전트 하나. `state` 는 CLI 가 알려 준 값만 싣는다 — 없으면 모르는 것이다. */
export interface SubagentCall {
  readonly id: string;
  readonly at: number;
  readonly label?: string;
  readonly agent?: string;
  readonly state?: SubagentCallState;
}
export type SubagentCallState = "running" | "completed" | "failed" | "stopped";
const SUBAGENT_CALL_STATES: ReadonlySet<unknown> = new Set<SubagentCallState>(["running", "completed", "failed", "stopped"]);

/** 부른 횟수 전체와 최근 몇 건. 세션 레코드(`subagentCalls`)에 남아 저널 상한과 Console 재기동을 넘긴다. */
export interface SubagentCalls {
  readonly total: number;
  readonly recent: readonly SubagentCall[];
  /** `recent` 에서 밀려난 호출의 id — 다시 부른 것을 새 호출로 세지 않으려고만 쓴다. */
  readonly older?: readonly string[];
}

export function readSubagentCalls(payload: Record<string, unknown> | null | undefined): SubagentCalls | null {
  const value = payload?.subagentCalls as Partial<SubagentCalls> | null | undefined;
  if (!value || typeof value !== "object" || !Array.isArray(value.recent)) return null;
  const recent = (value.recent as readonly Partial<SubagentCall>[]).flatMap((call) => call && typeof call.id === "string" && typeof call.at === "number" ? [{
    id: call.id, at: call.at,
    ...(typeof call.label === "string" ? { label: call.label } : {}),
    ...(typeof call.agent === "string" ? { agent: call.agent } : {}),
    ...(SUBAGENT_CALL_STATES.has(call.state) ? { state: call.state } : {}),
  }] : []);
  const total = typeof value.total === "number" && Number.isSafeInteger(value.total) ? Math.max(value.total, recent.length) : recent.length;
  const older = Array.isArray(value.older) ? (value.older as readonly unknown[]).filter((id): id is string => typeof id === "string") : [];
  return total > 0 ? { total, recent, ...(older.length ? { older } : {}) } : null;
}

export interface ObjectiveLaunchVariantChip {
  readonly id: string;
  readonly label: string;
  readonly launch: Readonly<Record<string, string>>;
  /** 이 강도의 지능 점수(Gateway 레지스트리). 점수가 없으면 생략한다 — 화면 안내용이고 실행·라우팅은 읽지 않는다. */
  readonly intelligence?: number;
}

export interface ObjectiveLaunchVariantRow {
  readonly id: string;
  readonly label: string;
  readonly starred?: boolean;
  readonly launch: Readonly<Record<string, string>>;
  readonly chips?: readonly ObjectiveLaunchVariantChip[];
  /**
   * The canonical ladder `chips` sit on, in order, when a surface renders them as
   * one axis rather than a list. A row may offer only part of it — a model that
   * supports low/high/max leaves the second and fourth positions empty, and that
   * gap is the point: spacing the offered rungs evenly would put `high` in the
   * middle of an axis where it belongs three fifths along. Absent means the
   * surface has nothing but `chips` to go on and should treat them as the axis.
   */
  readonly effortAxis?: readonly string[];
  /** 게이트 뒤로 숨는 apex 티어의 강도 id들(사다리 순). 비어 있거나 생략되면 트랙은 게이트 없이 전체 축을 보인다. */
  readonly gatedEfforts?: readonly string[];
  /** 이 모델이 담을 수 있는 문맥 토큰 수. 모르면 생략한다. */
  readonly contextWindow?: number;
  /** 모델 호스트가 판정한 한도 풀과 그 범위. 카탈로그 모델이 아니거나 모르면 생략한다. */
  readonly quotaPool?: string;
  /**
   * 이 모델이 무는 쿼터 범위 전부(가장 좁은 것이 마지막) — 선언된 풀과 모델 자신의 하위 한도.
   * 범위 없는 공급자 공통 창은 여기 오지 않는다: 모든 모델이 함께 읽는다.
   */
  readonly quotaScopes?: readonly string[];
  /** 같은 모델을 Fast로도 돌릴 수 있다(Codex). 행 id는 하나이고, 일반·Fast는 선택기가 속도로 따로 고른다. */
  readonly fastSupported?: boolean;
  /** 같은 모델을 Ultrafast로도 돌릴 수 있다(Codex). Fast 위에 한 등급 더 있다. */
  readonly ultrafastSupported?: boolean;
}

export interface ObjectiveLaunchVariantGroup {
  readonly id: string;
  readonly label: string;
  readonly rows: readonly ObjectiveLaunchVariantRow[];
}
export interface ObjectiveLaunchKind {
  readonly id: string;
  readonly type: string;
  readonly title: string;
  readonly disabled?: boolean;
  readonly disabledReason?: string;
  readonly variants?: readonly ObjectiveLaunchVariantGroup[];
}

export interface ObjectiveCatalogPlugin {
  readonly id: string | null;
  readonly title: string;
  readonly kinds: readonly ObjectiveLaunchKind[];
}

export type ObjectiveLaunchCatalogProvider = () => readonly ObjectiveLaunchKind[] | Promise<readonly ObjectiveLaunchKind[]>;
