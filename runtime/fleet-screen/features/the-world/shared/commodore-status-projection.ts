import {
  canonicalModelId,
  findRosterRow,
  type ModelRoster,
} from "@fleet-console/protocol/features/models/shared/models";
import type {
  CommodoreRunStatus,
  CommodoreRunStep,
} from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type {
  MongleActivity,
  MongleState,
} from "@fleet-console/protocol/features/workspace/shared/avatars";

/**
 * 더 월드(The World)와 데스크톱 컴패니언(Companion)이 공유하는 사령관 상태·모델 단일 투영 모듈.
 *
 * - 상태 우선순위: `error`(오류/재시도 대기) > `decision`(확인 필요) > `running`(작업 중/단계) > `queued`(전달 대기) > `idle`(대기 중).
 *   기본 콘솔(`commodoreMongleState`)과 동일하게 오류·재시도가 팀 작업이나 대기에 가려지지 않게 우선 판정한다.
 * - `run.phase === "turn"`이고 `run.step == null`이면 절대 `"delegate"`로 폴백하지 않고 `step: null, activity: null`(일반 `작업 중`)로 유지한다.
 * - 원시 모델 ID(`opus[1m]`) 대신 콘솔 설정 탭과 동일한 사람 친화적 표시명(`Opus · HIGH`)으로 포맷하며, 원문은 툴팁(`rawTitle`)으로 분리한다.
 */

export type CommodoreStatusKind = "decision" | "running" | "queued" | "error" | "idle";

export type CommodoreStatusLocale = "ko" | "en";

export interface LocalizedStatusLabel {
  readonly ko: string;
  readonly en: string;
}

export const COMMODORE_STATUS_PRIORITY: Readonly<Record<CommodoreStatusKind, number>> = {
  error: 4,
  decision: 3,
  running: 2,
  queued: 1,
  idle: 0,
};

export const COMMODORE_STATUS_LABELS: Readonly<Record<CommodoreStatusKind, LocalizedStatusLabel>> = {
  decision: { ko: "확인 필요", en: "Needs Input" },
  running: { ko: "작업 중", en: "Working" },
  queued: { ko: "전달 대기", en: "Queued" },
  error: { ko: "오류", en: "Error" },
  idle: { ko: "대기 중", en: "Idle" },
};

export const COMMODORE_RETRYING_LABEL: LocalizedStatusLabel = {
  ko: "재시도 대기",
  en: "Retrying",
};

export const COMMODORE_STEP_LABELS: Readonly<Record<CommodoreRunStep, LocalizedStatusLabel>> = {
  think: { ko: "구상 중", en: "Thinking" },
  read: { ko: "코드 탐색 중", en: "Reading" },
  edit: { ko: "코드 수정 중", en: "Editing" },
  run: { ko: "명령 실행 중", en: "Running" },
  fetch: { ko: "자료 조회 중", en: "Fetching" },
  delegate: { ko: "위임 지시 중", en: "Delegating" },
  text: { ko: "답변 작성 중", en: "Writing" },
  compact: { ko: "기억 정리 중", en: "Compacting" },
};

const COMMODORE_RUN_STEP_SET: ReadonlySet<string> = new Set<CommodoreRunStep>([
  "think",
  "read",
  "edit",
  "run",
  "fetch",
  "delegate",
  "text",
  "compact",
]);

export function normalizeCommodoreStatusLocale(locale?: string | null): CommodoreStatusLocale {
  return typeof locale === "string" && locale.toLowerCase().startsWith("en") ? "en" : "ko";
}

export function isCommodoreRunStep(value: unknown): value is CommodoreRunStep {
  return typeof value === "string" && COMMODORE_RUN_STEP_SET.has(value);
}

export interface CommodoreStatusInput {
  readonly run?: Pick<CommodoreRunStatus, "phase" | "step"> | null | undefined;
  readonly openAsksCount?: number | undefined;
  readonly hasQueuedMessages?: boolean | undefined;
  /** 소속 진행 중 목표 또는 라이브 작업 티커가 활성인지 여부 (더 월드 투영 보조). */
  readonly hasActiveObjective?: boolean | undefined;
  /** 소속 목표 중 검토·사람 확인 대기 항목이 있는지 여부 (더 월드 투영 보조). */
  readonly hasObjectiveAttention?: boolean | undefined;
  /** 소속 진행 중 목표의 라이브 작업 단계 (사령관 자체 `run.step`이 비었을 때 사용). */
  readonly objectiveWorkStep?: CommodoreRunStep | string | null | undefined;
}

export interface ResolvedCommodoreStatus {
  readonly kind: CommodoreStatusKind;
  readonly priority: number;
  readonly mongleState: MongleState;
  readonly activity: MongleActivity | null;
  readonly step: CommodoreRunStep | null;
  readonly needsAttention: boolean;
  readonly isRunning: boolean;
  readonly isQueued: boolean;
  readonly isError: boolean;
  readonly isRetrying: boolean;
  readonly openAsksCount: number;
}

/**
 * 사령관 실행 상태(`run`), 열린 질문 수(`openAsksCount`), 대기 메시지 여부(`hasQueuedMessages`),
 * 소속 진행/검토 목표 상태를 단일 진실원 규칙으로 투영한다.
 */
export function resolveCommodoreStatus(input: CommodoreStatusInput): ResolvedCommodoreStatus {
  const openAsksCount = Math.max(0, input.openAsksCount ?? 0);
  const phase = input.run?.phase ?? "idle";
  const isTurnRunning = phase === "turn";
  const hasActiveObjective = input.hasActiveObjective === true;
  const isRetrying = phase === "retrying";
  const isError = phase === "error" || isRetrying;
  const isRunning = !isError && (isTurnRunning || hasActiveObjective);
  const isQueued = !isError && input.hasQueuedMessages === true;
  const needsAttention = openAsksCount > 0 || input.hasObjectiveAttention === true;
  const rawStep = isError
    ? null
    : isTurnRunning && isCommodoreRunStep(input.run?.step)
      ? input.run.step
      : hasActiveObjective && isCommodoreRunStep(input.objectiveWorkStep)
        ? input.objectiveWorkStep
        : null;

  let kind: CommodoreStatusKind;
  let mongleState: MongleState;
  if (isError) {
    kind = "error";
    mongleState = "error";
  } else if (needsAttention) {
    kind = "decision";
    mongleState = "decision";
  } else if (isRunning) {
    kind = "running";
    mongleState = "running";
  } else if (isQueued) {
    kind = "queued";
    mongleState = "awaiting";
  } else {
    kind = "idle";
    mongleState = "idle";
  }

  return {
    kind,
    priority: COMMODORE_STATUS_PRIORITY[kind],
    mongleState,
    activity: rawStep,
    step: rawStep,
    needsAttention,
    isRunning,
    isQueued,
    isError,
    isRetrying,
    openAsksCount,
  };
}

export interface CommodoreActorStatusLike {
  readonly state: MongleState;
  readonly workStep?: string | null | undefined;
  readonly activity?: MongleActivity | null | undefined;
  readonly needsAttention?: boolean | undefined;
  readonly askCount?: number | undefined;
  readonly isRetrying?: boolean | undefined;
}

export function isCommodoreActivelyWorking(input: {
  readonly actor?: CommodoreActorStatusLike | null | undefined;
  readonly villageCommodoreRunning?: boolean | undefined;
  readonly villageTeamWorking?: boolean | undefined;
  readonly villageWorkStep?: string | null | undefined;
  readonly districtActiveWorkSteps?: readonly (string | null | undefined)[] | undefined;
}): boolean {
  return (
    input.actor?.state === "running"
    || Boolean(input.actor?.workStep)
    || input.villageCommodoreRunning === true
    || input.villageTeamWorking === true
    || Boolean(input.villageWorkStep)
    || (input.districtActiveWorkSteps?.some((step) => Boolean(step)) ?? false)
  );
}

/**
 * 이미 투영된 사령관 액터(`WorldActorSpec` 등)에서 동일한 상태 계약을 복원한다.
 */
export function resolveCommodoreStatusFromActor(
  actor: CommodoreActorStatusLike,
): ResolvedCommodoreStatus {
  const askCount = Math.max(0, actor.askCount ?? 0);
  const isRetrying = actor.isRetrying === true;
  const isError = actor.state === "error" || isRetrying;
  const needsAttention = actor.needsAttention === true || actor.state === "decision" || askCount > 0;
  const isRunning = !isError && actor.state === "running";
  const isQueued = !isError && actor.state === "awaiting";
  const candidateStep = actor.workStep ?? actor.activity ?? null;
  const step = isRunning && isCommodoreRunStep(candidateStep) ? candidateStep : null;

  let kind: CommodoreStatusKind;
  let mongleState: MongleState;
  if (isError) {
    kind = "error";
    mongleState = "error";
  } else if (needsAttention) {
    kind = "decision";
    mongleState = "decision";
  } else if (isRunning) {
    kind = "running";
    mongleState = "running";
  } else if (isQueued) {
    kind = "queued";
    mongleState = "awaiting";
  } else {
    kind = "idle";
    mongleState = "idle";
  }

  return {
    kind,
    priority: COMMODORE_STATUS_PRIORITY[kind],
    mongleState,
    activity: step,
    step,
    needsAttention,
    isRunning,
    isQueued,
    isError,
    isRetrying,
    openAsksCount: askCount,
  };
}

/**
 * `run.step`을 공식 한국어/영어 라벨로 변환한다. `null`·미지정이면 일반 작업 중(`작업 중` / `Working`)을 돌려준다.
 */
export function formatCommodoreStepLabel(
  step: CommodoreRunStep | string | null | undefined,
  locale?: string | null,
): string {
  const lang = normalizeCommodoreStatusLocale(locale);
  if (isCommodoreRunStep(step)) {
    return COMMODORE_STEP_LABELS[step][lang];
  }
  return COMMODORE_STATUS_LABELS.running[lang];
}

/**
 * 사령관 상태를 공식 한국어/영어 라벨로 변환한다.
 * `includeStep`이 `true`(기본)이고 `kind === "running"`이면 `step`이 있을 때 단계 라벨을, 없으면 `작업 중`/`Working`을 반환한다.
 */
export function formatCommodoreStatusLabel(
  status: Pick<ResolvedCommodoreStatus, "kind" | "step" | "isRetrying">,
  locale?: string | null,
  options?: { readonly includeStep?: boolean | undefined },
): string {
  const lang = normalizeCommodoreStatusLocale(locale);
  const includeStep = options?.includeStep ?? true;
  if (status.kind === "running") {
    return includeStep ? formatCommodoreStepLabel(status.step, lang) : COMMODORE_STATUS_LABELS.running[lang];
  }
  if (status.kind === "error" && status.isRetrying) {
    return COMMODORE_RETRYING_LABEL[lang];
  }
  return COMMODORE_STATUS_LABELS[status.kind][lang];
}

const NATIVE_MODEL_LABELS: Readonly<Record<string, string>> = {
  "fable[1m]": "Fable",
  "opus[1m]": "Opus",
  "sonnet[1m]": "Sonnet",
  "haiku[1m]": "Haiku",
  fable: "Fable",
  opus: "Opus",
  sonnet: "Sonnet",
  haiku: "Haiku",
};

const EFFORT_LABELS: Readonly<Record<string, string>> = {
  low: "LOW",
  medium: "MED",
  high: "HIGH",
  xhigh: "XHIGH",
  max: "MAX",
  persistent: "PERSISTENT",
};

function formatHumanModelName(rawModel: string, roster?: ModelRoster | null): string {
  if (roster) {
    const row = findRosterRow(roster, rawModel);
    if (row?.label) return row.label;
  }
  const canonical = canonicalModelId(rawModel);
  const named = NATIVE_MODEL_LABELS[canonical] ?? NATIVE_MODEL_LABELS[rawModel];
  if (named) return named;

  const bare = canonical.includes("--")
    ? canonical.slice(canonical.lastIndexOf("--") + 2)
    : canonical;
  const cleaned = bare.replace(/\[1m\]$/iu, "");
  return cleaned
    .split(/[-_]+/u)
    .filter(Boolean)
    .map((token) =>
      /^(gpt|o\d|glm|qwen)/iu.test(token)
        ? token.toUpperCase()
        : token.charAt(0).toUpperCase() + token.slice(1),
    )
    .join(" ");
}

export interface FormattedCommodoreModel {
  readonly modelName: string;
  readonly effortLabel: string | null;
  readonly displayLabel: string;
  readonly rawTitle: string;
}

/**
 * 원시 모델·강도 ID(`opus[1m]`, `high`)를 콘솔 설정 탭과 동일한 사람 친화적 표기(`Opus · HIGH`)로 변환한다.
 * 원시 ID는 툴팁(`rawTitle`)으로 내려 UI 본문 노출을 막는다.
 */
export function formatCommodoreModelLabel(
  rawModel: string | null | undefined,
  rawEffort?: string | null | undefined,
  roster?: ModelRoster | null,
): FormattedCommodoreModel | null {
  const trimmedModel = typeof rawModel === "string" ? rawModel.trim() : "";
  if (trimmedModel.length === 0 || trimmedModel === "default") return null;

  const trimmedEffort = typeof rawEffort === "string" ? rawEffort.trim() : "";
  const hasEffort = trimmedEffort.length > 0 && trimmedEffort.toLowerCase() !== "auto";

  const modelName = formatHumanModelName(trimmedModel, roster);
  const effortLabel = hasEffort
    ? (EFFORT_LABELS[trimmedEffort.toLowerCase()] ?? trimmedEffort.toUpperCase())
    : null;
  const displayLabel = effortLabel ? `${modelName} · ${effortLabel}` : modelName;
  const rawTitle = hasEffort ? `${trimmedModel} · ${trimmedEffort}` : trimmedModel;

  return {
    modelName,
    effortLabel,
    displayLabel,
    rawTitle,
  };
}
