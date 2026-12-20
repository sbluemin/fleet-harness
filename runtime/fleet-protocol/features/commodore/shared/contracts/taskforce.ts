/**
 * TaskForce(TF) 공유 계약 — 브라우저 번들도 읽으므로 순수 타입·상수만 둔다.
 *
 * 호스트 저장소는 Console 데이터의 `taskforce/<TF UUID>/`에 산다: `state.json` 한 건과
 * 덧붙이기만 하는 `ledger.jsonl`, 이미지 사본 `images/<seq>/`. 사령관 1:1 기록
 * (`commodore/<UUID>/transcript.jsonl`)에는 TF 발언을 절대 쓰지 않는다.
 */

export const TASKFORCE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * 논의 턴 상한 — 마지막 사람 발언 이후의 사령관 발언이 이 수에 닿으면 체인이 멈춘다.
 * 사람이 TF마다 15·25·제한 안 함(`null`) 중에서 고른다. 새 TF는 15로 시작한다.
 */
export const TASKFORCE_CHAIN_LIMITS = [15, 25, null] as const;
export type TaskforceChainLimit = (typeof TASKFORCE_CHAIN_LIMITS)[number];
export const DEFAULT_TASKFORCE_CHAIN_LIMIT: TaskforceChainLimit = 15;

export const MAX_TASKFORCE_NAME = 40;
export const MAX_TASKFORCE_TOPIC = 4000;
export const MAX_TASKFORCE_TEXT = 16_000;
/** 사령관이 taskforce_post 로 한 번에 말할 수 있는 상한 — 넘으면 도구가 거절하고 줄이라 안내한다. 사람 발언 경로에는 적용하지 않는다. */
export const MAX_TASKFORCE_POST_TEXT = 2_000;
/** 프롬프트가 권하는 발언 길이 — 강제가 아닌 안내다. */
export const RECOMMENDED_TASKFORCE_POST_TEXT = 800;
export const MAX_TASKFORCE_MEMBERS = 32;
export const MAX_TASKFORCE_ACTIONS = 8;
export const MAX_TASKFORCE_IMAGES = 15;
export const MAX_TASKFORCE_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_TASKFORCE_LEDGER_PAGE = 500;
export const DEFAULT_TASKFORCE_LEDGER_PAGE = 200;

/** 원장 system 항목 코드 — 최소 집합. 체인·참가·종료 전이를 가리킨다. */
export const TASKFORCE_SYSTEM_CODES = [
  "created",
  "topic-changed",
  "member-added",
  "member-removed",
  "chain-paused",
  "chain-resumed",
  // 이전 버전의 원장 항목을 읽기 위한 코드 — 새 상태 전이는 만들지 않는다.
  "closed",
  "reopened",
  "close-proposed",
] as const;
export type TaskforceSystemCode = (typeof TASKFORCE_SYSTEM_CODES)[number];

export type TaskforceSpeaker =
  | { kind: "person" }
  | { kind: "admiral" }
  | { kind: "commodore"; commodoreId: string }
  | { kind: "system"; code: TaskforceSystemCode };

export type TaskforceImageMime = "image/png" | "image/jpeg" | "image/gif" | "image/webp";

export type TaskforceLedgerImage = {
  id: string;
  mime: TaskforceImageMime;
  name: string;
  size: number;
};

export type TaskforceAction = {
  kind: string;
  objectiveId: string;
  title: string;
  missionId?: string;
};

export type TaskforcePluginReference = {
  readonly kind: "plugin";
  readonly id: string;
  readonly label: string;
};

export type TaskforceLedgerEntry = {
  seq: number;
  at: number;
  speaker: TaskforceSpeaker;
  text: string;
  mentions: string[];
  /** 상한에 막힌 지목은 원문 그대로 두고, 재개가 승인한 성원만 판단한다. */
  deferred?: boolean;
  replyTo?: number;
  /** 명시적 replyTo가 없고 그 턴에 전달된 판단 대상이 하나일 때만 쓰는 화면용 연결. */
  respondingTo?: number;
  /** 사람이 명시적으로 대체한 앞선 사람 발언의 seq. 일반 답글과 보충 질문은 생략한다. */
  supersedes?: number;
  /** topic-changed의 변경 전 주제. 변경 후 주제는 text에 남긴다. */
  previousTopic?: string;
  /** 제독 위임으로 시작한 발언(또는 해당 위임과 연결된 제독 발언)의 위임 ID. */
  admiralDelegationId?: string;
  actions?: TaskforceAction[];
  images?: TaskforceLedgerImage[];
  contextReferences?: TaskforcePluginReference[];
};

/** 쌓을 때 넘기는 모양 — seq·at 는 저장소가 찍는다. */
export type TaskforceLedgerInput = Omit<TaskforceLedgerEntry, "seq" | "at">;

/** 말 수 — 사람이 `person`, 사령관이 `commodore`. system 항목은 세지 않는다. */
export type TaskforceCounts = {
  person: number;
  commodore: number;
};

/**
 * 판단 스냅샷 — 지금 판단 중인 성원(`judging`)과 성원별 마지막 결과(`outcomes`).
 * `outcomes`는 판단이 끝난 성원만 든다: 말했으면 `spoke`, 말 없이 턴을 끝냈으면
 * `silent`, 턴이 오류·취소로 끝나 항목이 다시 줄을 섰으면 `failed`. 휘발성이라
 * 재시작하면 비어 있을 수 있다.
 */
export type TaskforceJudgingSnapshot = {
  judging: string[];
  /** 대기·실행 중인 judging 중 실제 턴에 전달된 성원. 이전 스냅샷은 구분하지 않는다. */
  reviewing?: string[];
  outcomes: Record<string, { outcome: "spoke" | "silent" | "failed"; at: number }>;
  at: number;
};

export type TaskforceState = {
  id: string;
  name: string;
  topic: string;
  members: string[];
  createdAt: number;
  readSeq: Record<string, number>;
  chain: {
    count: number;
    limit: TaskforceChainLimit;
    paused: boolean;
    /** 자동 정지를 일으킨 원장 발언과 아직 유효한 지목. 옛 정지는 한도만 초기화한다. */
    pause?: { seq: number; targets: string[] };
  };
  lastSeq: number;
  /** 말 수 — 없는 옛 state.json은 읽을 때 0으로 둔다(그 전 말은 세지 않는다). */
  counts: TaskforceCounts;
  /** 판단 스냅샷 — 런타임이 남긴 마지막 모습. 읽을 때만 쓰고 판단은 사건으로 따라간다. */
  judging?: TaskforceJudgingSnapshot;
};

export type TaskforceStateChange =
  | "created"
  | "updated"
  | "member-added"
  | "member-removed"
  | "continued"
  | "read"
  /** 원장 append로 lastSeq·chain이 바뀌었다 — 원장 사건과 함께 나간다. 읽음 확인은 `read`다. */
  | "ledger";

/** 사이드바·목록이 그리는 한 줄 요약. 미리보기는 마지막 원장 항목이다. */
export interface TaskforceSummary {
  readonly id: string;
  readonly name: string;
  readonly topic: string;
  readonly members: readonly string[];
  readonly lastSeq: number;
  readonly createdAt: number;
  /** 말 수 — 개요 탭이 「발언 N개 (사람 a · 사령관 b)」를 원장 paging 없이 그린다. */
  readonly counts: TaskforceCounts;
  /** 지금 판단 중인 성원 — 사이드바의 pulsing dot이 이것만 본다. */
  readonly judging: readonly string[];
  /** 연속 발언 상한으로 토론이 일시정지되었는지 여부 — 콘솔·원탁 목록과 헤더가 같은 상태를 가리킨다. */
  readonly chainPaused?: boolean;
  readonly preview?: { readonly seq: number; readonly at: number; readonly text: string; readonly speaker: TaskforceSpeaker };
}

export interface TaskforceLedgerPage {
  readonly entries: readonly TaskforceLedgerEntry[];
  /** 더 오래된 항목이 남아 있다 — 첫 항목의 seq 를 `before` 로 넘겨 이어 읽는다. */
  readonly hasMore: boolean;
}

/** 판단 상태 — judging은 대기와 실행 전체, reviewing은 실행 중인 성원, outcomes는 마지막 결과다. */
export interface TaskforceJudgingStatus {
  readonly taskforceId: string;
  readonly judging: readonly string[];
  readonly reviewing?: readonly string[];
  readonly outcomes: Readonly<Record<string, { readonly outcome: "spoke" | "silent" | "failed"; readonly at: number }>>;
  readonly at: number;
}

/**
 * `commodore` 채널로 함께 나가는 TF 사건 — 화면은 응답이 아니라 이 사건으로 갱신되므로
 * 라우트 응답은 확인용이다. 런타임(판단·깨움)은 판단 상태 사건을 여기서 낸다.
 */
export interface TaskforceJudgingEvent extends TaskforceJudgingStatus {
  readonly op: "taskforce-judging";
}
export type TaskforceEvent =
  | { readonly op: "taskforce-state"; readonly taskforceId: string; readonly state: TaskforceState; readonly change: TaskforceStateChange }
  | { readonly op: "taskforce-ledger"; readonly clientSendId?: string; readonly taskforceId: string; readonly entry: TaskforceLedgerEntry }
  | TaskforceJudgingEvent
  | { readonly op: "taskforce-removed"; readonly taskforceId: string };

/** 라우트 이름 — Console 서버에는 `/api/v1/<이름>` 으로 걸린다. */
export const TASKFORCE_ROUTE_NAMES = {
  list: "taskforce/list",
  create: "taskforce/create",
  read: "taskforce/read",
  post: "taskforce/post",
  update: "taskforce/update",
  addMembers: "taskforce/members/add",
  removeMembers: "taskforce/members/remove",
  continue: "taskforce/continue",
  delete: "taskforce/delete",
  image: "taskforce/image",
} as const;

/** 브라우저가 부르는 주소. */
export const TASKFORCE_ROUTES = {
  list: "/api/v1/taskforce/list",
  create: "/api/v1/taskforce/create",
  read: "/api/v1/taskforce/read",
  post: "/api/v1/taskforce/post",
  update: "/api/v1/taskforce/update",
  addMembers: "/api/v1/taskforce/members/add",
  removeMembers: "/api/v1/taskforce/members/remove",
  continue: "/api/v1/taskforce/continue",
  delete: "/api/v1/taskforce/delete",
  image: "/api/v1/taskforce/image",
} as const;

export type TaskforceCreateInput = {
  name: string;
  topic: string;
  members: string[];
  /** 생략하면 방만 만든다. 첫 질문에 지목이 없으면 전원에게 묻는다. */
  initialQuestion?: Pick<TaskforcePostInput, "text" | "mentions">;
};

export type TaskforcePostInput = {
  taskforceId: string;
  text: string;
  mentions?: string[];
  replyTo?: number;
  /** 사람이 명시적으로 대체한 앞선 사람 발언의 seq. 일반 답글과 보충 질문은 생략한다. */
  supersedes?: number;
  images?: {
    name: string;
    mime: TaskforceImageMime;
    dataBase64: string;
  }[];
  contextReferences?: TaskforcePluginReference[];
};

export type TaskforceUpdateInput = {
  taskforceId: string;
  name?: string;
  topic?: string;
  chainLimit?: TaskforceChainLimit;
};
