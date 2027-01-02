import type { DecisionDraft } from "./decision-draft.js";
import type { OpenUIOpenPort } from "@fleet-console/markdown/openui";
import type { ComposerQuote } from "@fleet-console/protocol/features/execution/client/composer-primitives/quotes";
import type { ReactNode } from "react";

import type { LocalizedText } from "@fleet-console/i18n";
import type { CommodoreReportObjectiveState } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { ComposerContextReference, ConversationReference } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import type { GroupWriteResult } from "@fleet-console/protocol/features/execution/shared/conversation/write-result";

export type { GroupWriteResult };

/** 그룹 대화의 읽기 계약. 실행 원장과 플러그인 보드를 복제 저장하지 않는 표시 모델이다. */
export type ConversationSpeakerKind = "human" | "commander" | "member" | "commodore" | "objectiveRecord";

export interface ConversationSpeaker {
  /** 이름에 목표 제목이 들어간 경우에만 제공한다. */
  readonly objectiveExecutionMode?: import("@fleet-console/protocol/features/objectives/shared/types").ExecutionMode | undefined;
  readonly kind: ConversationSpeakerKind;
  readonly name: string;
  readonly objectiveId?: string;
  readonly commodoreId?: string;
  readonly mark?: { readonly number: number; readonly tone: string };
}

export interface ConversationPreview {
  readonly text: string;
  readonly at: number | null;
  readonly kind: "message" | "decision";
  readonly speaker?: ConversationSpeaker;
}

/** 맡은 이가 사람에게 넘긴 사실 — 이유는 번역하지 않고, 돌려주기 실패는 reject 한다. */
export interface ConversationHanded {
  readonly label: LocalizedText;
  readonly reason: string;
  readonly giveBack?: { readonly label: LocalizedText; readonly run: () => Promise<void> };
}

/** 넘김 카드·안내. 답은 원래 보드·입력창이나 옮겨 간 대화에서 하고, 이곳은 그 자리로 가는 길을 보인다. */
export interface ConversationHold {
  /** 답이 다른 대화에 선 안내. 질문·답·돌려주기 없이 제목과 이동 단추만 보이며 폰에도 선다. */
  readonly notice?: true;
  /** 같은 대상에 새 넘김이 서면 바뀌는 열쇠. */
  readonly id: string;
  readonly title: LocalizedText;
  readonly createdAt: number;
  readonly handed: ConversationHanded;
  readonly route?: LocalizedText;
  /** 공급자가 대화 칸 목적지로 이동한다. */
  readonly reveal?: { readonly label: LocalizedText; readonly run: () => void };
}

export interface DecisionEvidence {
  readonly selected: readonly string[];
  readonly at: number;
  readonly reason: string;
}

export interface ConversationDecision {
  /** 같은 질문을 함께 띄우거나 다시 여는 표면은 한 초안을 공유한다. */
  readonly draft?: DecisionDraft;
  readonly id: string;
  readonly title: string;
  readonly createdAt: number;
  readonly questions: readonly {
    readonly evidence?: DecisionEvidence | undefined;
    readonly id: string;
    /** 질문 위에 칩으로 서는 짧은 머리말. 없으면 서지 않는다. */
    readonly header?: string;
    readonly text: string;
    readonly multiSelect: boolean;
    readonly options: readonly { readonly id: string; readonly label: string; readonly description?: string }[];
  }[];
  /** 사람이 직접 쓰는 답 한 칸의 글자 수 상한 — 플러그인이 받는 상한을 그대로 건넨다. 없으면 호스트가 막지 않는다. */
  readonly answerMaxLength?: number;
  /** 이 질문에서 선택지를 고른 뒤 입력하는 덧붙임의 이름. */
  readonly noteLabel?: LocalizedText;
  /** 결정 쓰기는 플러그인의 승인 표면을 통해서만 한다. 열 곳이 없는 요청(보드 밖의 질문)은 주지 않고, 그때 열기 단추가 서지 않는다. */
  readonly open?: () => void;
  /** 기존 질문 제출 경로. 오래된 요청/전달 실패는 reject한다. 목표 보드 결정은 이 카드로 받지 않는다. */
  readonly answer?: (answers: readonly GroupDecisionAnswer[]) => Promise<void>;
  /** 지금 이 요청을 사람 대신 다루는 맡은 이의 한마디(예: 「사령관이 답하는 중」). 사람도 답할 수 있다. 머리 끝에 무채색으로 선다. */
  readonly handler?: LocalizedText;
  /**
   * 맡은 이가 이 요청을 사람에게 넘겼다 — `label` 은 머리말, `reason` 은 맡은 이가 쓴 넘긴 이유(번역하지 않는다). `giveBack` 이 있으면
   * 사람이 요청을 맡은 이에게 돌려주는 단추가 선다. 실패는 reject 한다.
   */
  readonly handed?: ConversationHanded;
  /** 보낸 답이 갈 곳 한 줄 — 보내기 단추 곁에 선다. */
  readonly route?: LocalizedText;
}

/** 플러그인이 보내는 명부 한 줄 — 발화자 표식. */
export type ConversationMember = ConversationSpeaker;

export interface ConversationParticipant {
  readonly speaker: ConversationSpeaker;
  readonly activity: "running" | "background" | "awaiting" | "idle" | "ended" | "unknown";
  /** 그 참여자 원장에서 지금 열린 턴의 좌표(메시지의 `turn` 과 같은 값). 아직 말이 없는 턴도 열린 순간부터 선다. 모르면 없다. */
  readonly turn?: string;
}

/** 덧붙인 말이 함께 간 보드 행위. */
export type ConversationMessageVia = "start" | "plan" | "steer";

/** 지휘관 자문(`consult`·`consult-reply`)과 사령관이 다른 사령관에게 보낸 전언(`sent`). */
export type DelegationVia = "consult" | "consult-reply" | "sent";

/**
 * 사령관 보드 스냅숏(`commodore-board-client.ts`)이 싣는 자문 답 상태.
 */
export interface ConversationConsultReply {
  readonly delivery?: "waiting" | "delivered" | "uncertain";
  readonly noAdvice?: true;
}

/** 사령관·태스크포스 응답 첫 줄에 연결된 목표의 턴 수행 동작. 단순 언급이면 생략한다. */
export type ConversationReportObjectiveState = CommodoreReportObjectiveState;

/** 감시자 응답이 명시적으로 보고하거나 보드에서 추가·시작한 목표 목록 — 있으면 왼쪽 사령관 응답 첫 줄에 목표 문양과 이름을 세운다. */
export interface ConversationMessageReport {
  readonly blockId: string;
  readonly objectives: readonly {
    readonly id: string;
    readonly title: string;
    readonly state?: ConversationReportObjectiveState;
    readonly receivedAt?: number;
  }[];
  readonly receivedAt?: number;
}

type EntryCoordinate = { readonly id: string; readonly at: number | null };
export type GroupTimelineEntry = EntryCoordinate & (
  /**
   * `via` — 그 말이 함께 간 보드 행위(개시·구상·방향 수정). 사람·사령관이 그 행위에 덧붙인 말이면 선다.
   * `undelivered` — 받는 쪽이 끝내 받지 못한 사람의 말(꺼진 사령관에 남은 말 등). 말풍선에 「전달되지 않음」이 선다.
   * `pending` — 받는 쪽이 아직 이 말을 집어가지 않았다. 접수 직후의 표시이고, 처리가 시작되거나 취소되면 걷힌다.
   * `turn` — 그 말을 한 발화자 원장의 턴 좌표. 같은 값이면 한 턴(지시 하나에 대한 응답)이다. 턴 접기가 읽고, 없으면 그 말은 접지 않는다.
   * `references` — 사람이 문면 속 자리에 둔 참조(`./references.ts`). 평문 말풍선만 그 자리에 토큰을 세운다.
   * `report` — 사령관이 명시적으로 보고하는 목표 목록. 왼쪽 사령관 응답 첫 줄에만 문양과 이름을 세운다.
   */
  | { readonly kind: "message"; readonly objectiveId: string; readonly speaker: ConversationSpeaker; readonly text: string; readonly format?: "markdown"; readonly references?: readonly ConversationReference[]; readonly readMedia?: readonly { readonly id: string; readonly recording: boolean }[]; readonly attachments?: readonly ({ readonly id: string } | { readonly preview: { readonly id: string; readonly url: string } } | { readonly lapsed: true } | { readonly reference: string } | { readonly quote: ComposerQuote })[]; readonly streaming: boolean; readonly recipient?: ConversationSpeaker; readonly copied?: boolean; readonly via?: ConversationMessageVia; readonly undelivered?: true; readonly deliveryNote?: string; readonly pending?: true; readonly turn?: string; readonly report?: ConversationMessageReport }
  /**
   * 사람·사령관의 말 없이 플러그인이 혼자 보낸 지시(구성원 실패·미보고 알림 등). 발화자가 아니라 출처이므로 말풍선이 아닌
   * 가운데 줄로 선다. `pluginId` 는 출처 이름·표식을 고르는 열쇠일 뿐 화면에 그대로 쓰지 않는다.
   */
  | { readonly kind: "plugin-notice"; readonly objectiveId: string; readonly pluginId: string; readonly recipient: ConversationSpeaker; readonly text: string; readonly format?: "markdown" }
  /** `turn` — 보낸 쪽 원장에서 이 전언을 낸 턴(메시지의 `turn` 과 같은 좌표). 받은 쪽 원장만 본 전언에는 없다. `via`·`noAdvice`·`correlationId` 는 지휘관 자문이다. */
  | { readonly kind: "delegation"; readonly sender: ConversationSpeaker; readonly recipients: readonly ConversationSpeaker[]; readonly text: string; readonly result: string; readonly ok?: boolean; readonly received: boolean; readonly turn?: string; readonly attachments?: readonly ({ readonly id: string } | { readonly preview: { readonly id: string; readonly url: string } } | { readonly lapsed: true } | { readonly reference: string } | { readonly quote: ComposerQuote })[]; readonly via?: DelegationVia; readonly noAdvice?: true; readonly correlationId?: string }
  | { readonly kind: "member-joined" | "member-left"; readonly speaker: ConversationSpeaker }
  /**
   * `target` — 여러 목표를 오가는 기록(사령관 대화)에서 이 줄이 가리키는 목표. 있으면 줄은 그 이름(`label`)과 지휘관 얼굴을 싣고,
   * 이유(`text`)가 없으면 접지 않는다 — 열 목표(`id`)가 있으면 줄 전체가 그 목표를 여는 단추이고, 없으면(id 없는 추가·정리·병합,
   * 보드에 없는 목표) 글자 줄이다. 없으면 한 목표 안의 줄(그룹 대화)이라 이유를 펼치는 지금의 줄이다.
   * `status` — 행위 낱말·이름 뒤에 따로 서는 결말(답을 기다림·실패 사유). `failed` 면 신호 잉크다.
   * `voicedAs` — 이 행위에 덧붙인 말이 있으면 그 말이 이 `via` 의 말풍선으로 따로 선다. 그 말풍선이 있으면 이 줄은 비켜선다(같은 행위를 두 번 세우지 않는다).
   */
  | { readonly kind: "board-action"; readonly speaker: ConversationSpeaker; readonly objectiveId: string; readonly action: LocalizedText; readonly text: string; readonly target?: { readonly id?: string; readonly label?: LocalizedText }; readonly status?: { readonly text: LocalizedText; readonly failed?: true }; readonly targetState?: { readonly text: LocalizedText; readonly tone: "active" | "done" | "warn" | "fail" | "neutral" }; readonly voicedAs?: ConversationMessageVia; readonly actionKey?: string; readonly correlationId?: string }
  /**
   * 사람이 결정 요청에 보낸 답 — 요청 하나에 한 줄, 답한 시각(`at`)의 자리에 선다. 질문마다 머리말(있으면)·질문·답(고른 선택지와 쓴 말).
   * 「결정 안 함」으로 닫힌 요청의 줄은 질문마다 `declined` 가 서고 답은 빈 글이다.
   * 보드가 결정으로 남긴 답만 싣는다. 사람의 말과 같은 오른쪽 말풍선으로, 받는 이는 대화의 지휘관이다.
   */
  | { readonly kind: "decision-answer"; readonly answers: readonly { readonly header?: string; readonly question: string; readonly answer: string; readonly declined?: true }[] }
  /**
   * 세션 런타임 오류 또는 실패로 닫힌 턴(`error`·`turn-end(ok:false)`).
   * CLI 미설치·미로그인은 전용 `cliFailure` 계약으로 다루고, 그 밖의 런타임 실패는 이 줄로 흘려 Flow와 타임라인에 즉시 드러낸다.
   */
  | { readonly kind: "session-error"; readonly objectiveId: string; readonly speaker: ConversationSpeaker; readonly code: string; readonly turn?: string; readonly durationMs?: number }
);

/** Objectives 등 플러그인이 기존 ObjectiveCluster 포트로 보내는 보드 사실. */
export interface ObjectiveClusterConversation {
  readonly objectiveId: string;
  /** 플러그인이 기록한 목표의 대화일 때만 true다. 일반 Objective의 빈 보드·명부·동작으로 추정하지 않는다. */
  readonly recordedObjective?: boolean;
  /**
   * 이 보드를 연 사령관의 별칭 — 그룹 대화가 사령관 발화자의 역할 이름(「Commodore」)을 이 별칭으로 읽는다.
   * 없으면 역할 이름을 화면 언어로 읽는다. 보드를 공급하는 쪽(objectives)이 호스트 창구로 읽어 싣는다.
   */
  readonly commodoreAlias?: string | null;
  readonly members: readonly ConversationMember[];
  readonly events: readonly GroupTimelineEntry[];
  readonly truncated?: boolean;
  readonly decision: ConversationDecision | null;
  /** 넘김 카드·다른 대화로 옮긴 결정의 안내 — 넘긴 순서대로. 없으면 서지 않는다. */
  readonly holds?: readonly ConversationHold[];
  /**
   * 보드 사건(`board-action`) 줄에서 그 행위의 기록을 연다 — 사령관 행위면 읽기 전용 사령관 기록을 그 턴 위치로. 쓰기는 없다.
   * 플러그인이 줄 id 로 자기 기록을 찾는다. 없으면 그 줄은 펼침만 있다.
   */
  readonly openBoardAction?: (entryId: string) => void;
  /** 플러그인이 소유한 목표·미션 열기. 없으면 OpenUI의 내부 대상은 정적 글자다. */
  readonly openUIOpen?: OpenUIOpenPort;
  readonly actions?: GroupConversationActions;
}

export type GroupMessageTarget =
  | { readonly kind: "commander" }
  | { readonly kind: "member"; readonly objectiveId: string }
  | { readonly kind: "all" }
  | { readonly kind: "commodore" };
export interface GroupDecisionAnswer {
  readonly questionId: string;
  readonly selectedOptionIds: readonly string[];
  readonly text: string;
}
export interface GroupConversationActions {
  /** 대화가 소유한 사령관의 도구·탭만 참조한다. */
  readonly commodoreId?: string;
  /**
   * `attachmentIds` 는 사람이 입력창에 올린 이미지(실행 기능의 런치 첨부 id)다. 지휘관 또는 구성원 한 명에게만 실린다 —
   * id 하나는 한 세션에만 묶이므로 「모두」·사령관 받는 이에는 입력창이 싣지 않는다.
   * `contextReferences` 는 문장 속 비수신 인라인 참조(설치 플러그인·도구·탭)다.
   */
  readonly send: (
    target: GroupMessageTarget,
    text: string,
    attachmentIds?: readonly string[],
    clientSendId?: string,
    contextReferences?: readonly ComposerContextReference[],
  ) => Promise<GroupWriteResult>;
  readonly stopAll: () => Promise<GroupWriteResult>;
  /** 보드 동작 — 입력창 위 제안 줄. 보드가 없는 대화(목표가 아닌 채팅)에는 없다. */
  readonly board?: GroupBoardActions;
  /** 지휘관 모델·강도 설정(`/model` · `/effort` 슬래시 설정 드릴다운). */
  readonly commanderLaunch?: {
    readonly model?: string;
    readonly effort?: string;
    readonly patch: (launch: { readonly model?: string; readonly effort?: string }) => Promise<void>;
  };
}

/** 제안 칩의 글리프 — 호스트가 입력창과 같은 선 굵기로 그린다. */
export type GroupBoardActionGlyph = "plan" | "start" | "steer" | "complete" | "handOff";

/** 제안 줄의 칩 하나 — 보드의 상태 사다리가 고른 사람의 할 일. */
export interface GroupBoardAction {
  /** `run` 이 돌려받는 열쇠. */
  readonly id: string;
  readonly label: LocalizedText;
  /** 칩 부제(예: 「구성원 7」·고친 보드 종류). */
  readonly detail?: LocalizedText;
  readonly glyph: GroupBoardActionGlyph;
  /** 지금 할 일 — `primary` 는 첫 칩, `review` 는 검토 대기의 완료다. 없으면 보조 칩이다. */
  readonly emphasis?: "primary" | "review";
  /**
   * 있으면 칩을 고를 때 입력창 안에 동작 칩이 앉고 쓰는 말이 곧 덧붙일 말이다. 그동안 받는 이는 지휘관으로 고정된다.
   * `prefill` 은 입력이 비었을 때 미리 채울 지난 말이다. 없으면 칩이 곧 실행이다.
   */
  readonly context?: { readonly placeholder: LocalizedText; readonly required: boolean; readonly maxLength: number; readonly prefill?: string };
  /** 말 없이 실행하는 칩을 두 번 눌러야 보낸다(첫 누름 뒤 잠시 안에 다시). */
  readonly confirm?: boolean;
  /** 지금 누를 수 없는 까닭 — 칩이 잠기고 이 말이 title 로 선다. */
  readonly unavailable?: LocalizedText;
}

/**
 * 보드 동작의 결과. `done` — 보냈다(입력창의 동작 칩과 덧붙일 말을 걷는다). `held` — 플러그인 패널(`renderPanel`)이 이어받았다
 * (말과 칩은 그대로 둔다). `failed` — 거절됐다(말을 지키고 자동 재시도하지 않는다). `notice` 는 입력창의 알림 줄로 선다.
 */
export interface GroupBoardRunResult {
  readonly outcome: "done" | "held" | "failed";
  readonly notice?: { readonly text: LocalizedText; readonly tone: "info" | "warn" };
  /**
   * 패널이 끝낸 동작의 id(`settle` 전용) — 입력창은 그 동작을 제출할 때 덧붙일 말로 넘긴 초안만 걷고, 그 뒤에 새로 쓴 말은 남긴다.
   * 없으면 초안을 건드리지 않는다. 덧붙일 말을 받지 않는 동작(완료·압축 등)은 초안과 무관하다.
   */
  readonly actionId?: string;
}

/** 플러그인 패널이 받는 문맥 — 패널이 이어받은 동작을 끝내면 `settle` 로 입력창에 알린다. */
export interface GroupBoardPanelContext {
  readonly language: "en" | "ko";
  readonly settle: (result: GroupBoardRunResult) => void;
}

/**
 * 보드 동작의 계약. 상태 사다리·서버 경로·거절 사유의 문구는 플러그인이 소유하고, 호스트는 제안 줄·입력창 안 동작 칩·＋ 메뉴 행을
 * 그린다. 보내기↔정지(중단)와 받는 이 메시지는 `send`·`stopAll` 그대로다.
 */
export interface GroupBoardActions {
  /** 제안 줄의 칩 — 지금 할 일이 첫 칩, 함께 성립하는 보조가 둘째 칩이다. 비면 칩이 서지 않는다. */
  readonly suggestions: readonly GroupBoardAction[];
  /** 제안 줄(칩 1~2개)에 싣지 못한 같은 상태의 나머지 동작 — ＋ 메뉴의 보드 행으로 선다. 칩과 같은 규칙으로 앉거나 실행된다. */
  readonly more?: readonly GroupBoardAction[];
  /**
   * 평범한 메시지는 지휘관에게만 간다(완료한 목표) — @ 목록에 구성원·「모두」가 서지 않고, 앞서 고른 그런 받는 이는 걷힌다.
   * 목표 밖의 사령관은 그대로 고른다. 동작 칩은 제안 줄의 규칙 그대로다.
   */
  readonly commanderOnly?: boolean;
  /** 평범한 메시지가 갈 곳이 없다(지휘관이 서기 전) — 동작 칩을 고른 말만 보낸다. */
  readonly actionsOnly?: boolean;
  /** `actionsOnly` 일 때 입력창 자리표시 — 없으면 호스트 기본 문구(`group.board.placeholder`)를 쓴다. */
  readonly placeholder?: LocalizedText;
  /**
   * 제안 줄 앞의 한 줄. `lock` — 잠긴 동작의 까닭(`reveal` 이 있으면 「보기」 링크), `working` — 진행 중 안내,
   * `awaiting` — 허용을 기다리는 참여자(호스트가 대화의 요청 카드로 가는 링크를 붙인다).
   */
  readonly note?: { readonly tone: "lock" | "working" | "awaiting"; readonly text: LocalizedText; readonly reveal?: { readonly label: LocalizedText; readonly run: () => void } };
  /** 칩 뒤의 짧은 안내(예: 「덧붙일 말은 입력창에」). */
  readonly hint?: LocalizedText;
  /** ＋ 메뉴의 컨텍스트 압축(/compact) 행 — 두 번 눌러 보낸다. `sessions` 는 보낼 곳의 수, 0 이면 행이 잠긴다. */
  readonly compact?: { readonly sessions: number; readonly run: () => Promise<GroupBoardRunResult> };
  readonly run: (actionId: string, context: string) => Promise<GroupBoardRunResult>;
  /** 입력창 바로 위에 뜨는 플러그인 칸(후속 후보 고르기). 띄울 것이 없으면 null 을 그린다. 자리와 면은 호스트가 진다. */
  readonly renderPanel?: (ctx: GroupBoardPanelContext) => ReactNode;
}

export interface GroupTimelineSnapshot {
  readonly rootObjectiveId: string | null;
  readonly entries: readonly GroupTimelineEntry[];
  readonly participants: readonly ConversationParticipant[];
  readonly working: readonly ConversationSpeaker[];
  readonly decision: ConversationDecision | null;
  readonly holds: readonly ConversationHold[];
  readonly preview: ConversationPreview | null;
  readonly loading: boolean;
  readonly truncated: boolean;
  readonly unavailableObjectiveIds: readonly string[];
  /** 루트(지휘관) 채팅이 CLI 없음·미로그인 원인으로 실패했을 때의 최신 원인 — C2 원인 카드와 C1 재확인이 읽는다. */
  readonly cliFailure?: "missing" | "signedout" | null;
  /** 위 실패 직전 사람이 보낸 말 — C2 카드의 「다시 보내기」가 같은 말을 다시 보낸다. */
  readonly cliFailurePrompt?: string | null;
  /** 사람이 멈춰 닫힌 턴들 — 누구의 턴이 언제 닫혔는지. 플로우가 그 일을 완료와 가른다. */
  readonly stops?: readonly { readonly objectiveId: string; readonly at: number }[];
}
