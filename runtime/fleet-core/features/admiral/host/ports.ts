import type { AgentWorkspace } from "../../execution/host/agent/console-resident.js";
import type { AdmiralCommodoreObjectiveSummary, AdmiralOpenAsk } from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { CommodoreTranscriptEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/types";

/** 위임에 함께 실을 사람 이미지 — 제독 기록의 보존 사본에서 읽은 바이트다. */
export interface AdmiralForwardImage {
  readonly id: string;
  readonly mime: "image/png" | "image/jpeg" | "image/gif" | "image/webp";
  readonly bytes: Uint8Array;
}

export interface AdmiralCommodoreOpenAsk extends AdmiralOpenAsk {
  readonly admiralDelegationId?: string;
  readonly taskforceId?: string;
}

export interface AdmiralCommodoreRecord {
  readonly commodoreId: string;
  readonly alias?: string;
  readonly label: string;
  readonly description?: string;
  readonly phase: "off" | "idle" | "turn" | "retrying" | "error";
  readonly step?: string | null;
  readonly acceptsMessage: boolean;
  readonly openAsks: readonly AdmiralCommodoreOpenAsk[];
  readonly unreadAnsweredTaskforceIds?: readonly string[];
  readonly theaters: readonly { readonly theaterId: string; readonly label: string }[];
}

export interface AdmiralTaskforceRecord {
  readonly taskforceId: string;
  readonly name: string;
  readonly topic: string;
  readonly members: readonly { readonly commodoreId: string; readonly label: string; readonly acceptsMessage: boolean }[];
  readonly judging: readonly string[];
  readonly chainPaused: boolean;
  readonly lastSeq: number;
  readonly createdAt: number;
}

export interface AdmiralTaskforceEntry {
  readonly seq: number;
  readonly at: number;
  readonly speaker:
    | { readonly kind: "person" }
    | { readonly kind: "admiral" }
    | { readonly kind: "commodore"; readonly commodoreId: string; readonly alias: string }
    | { readonly kind: "system"; readonly code: string };
  readonly text: string;
  readonly mentions: readonly string[];
  readonly replyTo?: number;
  readonly admiralDelegationId?: string;
  readonly actions?: readonly { readonly kind: string; readonly objectiveId: string; readonly title: string }[];
}

export interface AdmiralTaskforceReadResult {
  readonly taskforceId: string;
  readonly name: string;
  readonly topic: string;
  readonly members: readonly {
    readonly commodoreId: string;
    readonly label: string;
    readonly inRoom: boolean;
    readonly phase: "off" | "idle" | "turn" | "retrying" | "error";
    readonly acceptsMessage: boolean;
    readonly readSeq: number;
    readonly openAsks: readonly AdmiralCommodoreOpenAsk[];
    readonly unreadAnsweredTfAsks: number;
  }[];
  readonly judging: readonly string[];
  readonly reviewing: readonly string[];
  readonly outcomes: Readonly<Record<string, { readonly outcome: "spoke" | "silent" | "failed"; readonly at: number }>>;
  readonly pendingJudgmentMembers: readonly string[];
  readonly chain: {
    readonly count: number;
    readonly limit: number | null;
    readonly paused: boolean;
    readonly pauseSeq?: number;
    readonly pendingTargets?: readonly string[];
  };
  readonly lastSeq: number;
  readonly entries: readonly AdmiralTaskforceEntry[];
  readonly hasMore: boolean;
}

export type AdmiralCommodoreTranscriptSnippet = Extract<CommodoreTranscriptEntry,
  { kind: "message" | "text" | "result" | "tool" | "skipped" | "undelivered" | "requeued" | "wake" }>;

export interface AdmiralCommodoreReadResult {
  readonly commodoreId: string;
  readonly alias: string;
  readonly description?: string;
  readonly phase: "off" | "idle" | "turn" | "retrying" | "error";
  readonly step?: string | null;
  readonly acceptsMessage: boolean;
  readonly openAsks: readonly AdmiralCommodoreOpenAsk[];
  readonly entries: readonly AdmiralCommodoreTranscriptSnippet[];
  readonly theaters: readonly { readonly theaterId: string; readonly label: string }[];
}

export interface AdmiralQueryInbox {
  reply(input: { readonly commodoreId: string; readonly queryId: string; readonly text: string; readonly tools: readonly { readonly name: string; readonly ok: boolean }[] }): void;
  failed(input: { readonly commodoreId: string; readonly queryId: string; readonly code: string; readonly tools: readonly { readonly name: string; readonly ok: boolean }[] }): void;
}

export interface AdmiralCommodorePort {
  readonly globalPlugins?: {
    revision(): number;
    workspace(): AgentWorkspace;
  };
  resolveGlobalPlugin?(pluginId: string): { readonly id: string; readonly label: string } | null;
  listCommodores(): readonly AdmiralCommodoreRecord[];
  dispatchToCommodore(commodoreId: string, text: string, delegationId: string, images?: readonly AdmiralForwardImage[]): {
    readonly commodoreId: string;
    readonly commodoreAlias: string;
    readonly seq: number;
    readonly at: number;
  };
  /** 읽기 전용 질문 — 사령관 1:1 기록·메인 세션과 분리돼 돈다. 답은 `connectQueryInbox`로 비동기로 온다. */
  askCommodore?(commodoreId: string, query: { readonly queryId: string; readonly question: string; readonly expiresAt: number }): {
    readonly commodoreId: string;
    readonly commodoreAlias: string;
  };
  connectQueryInbox?(inbox: AdmiralQueryInbox): () => void;
  readCommodore(commodoreId: string, options?: { readonly requestSeq?: number; readonly afterSeq?: number; readonly stateOnly?: boolean; readonly delegationId?: string; readonly limit?: number }): AdmiralCommodoreReadResult | null;
  answerCommodoreAsk(
    commodoreId: string,
    askId: string,
    answers: readonly { readonly questionId: string; readonly selectedOptionIds: readonly string[]; readonly text: string }[],
  ): { readonly askId: string; readonly repeated: boolean };
  listTaskforces?(): readonly AdmiralTaskforceRecord[];
  dispatchToTaskforce?(taskforceId: string, text: string, delegationId: string, mentions?: readonly string[], images?: readonly AdmiralForwardImage[]): {
    readonly taskforceId: string;
    readonly taskforceName: string;
    readonly memberIds: readonly string[];
    readonly seq: number;
    readonly at: number;
  };
  postToTaskforce?(taskforceId: string, text: string, options?: {
    readonly mentions?: readonly string[];
    readonly replyTo?: number;
    readonly delegationId?: string;
  }): {
    readonly taskforceId: string;
    readonly taskforceName: string;
    readonly seq: number;
    readonly at: number;
  };
  readTaskforce?(taskforceId: string, options?: {
    readonly afterSeq?: number;
    readonly limit?: number;
    readonly stateOnly?: boolean;
  }): AdmiralTaskforceReadResult | null;
}

export interface AdmiralObjectiveDetail extends AdmiralCommodoreObjectiveSummary {
  readonly commodoreId: string;
  readonly results?: readonly { readonly label: string; readonly note?: string; readonly kind: string; readonly url?: string }[];
  readonly completion?: { readonly at: number; readonly by?: "human" | "commander" | "commodore" | "objectiveRecord" };
  readonly latestRecord?: readonly string[];
  readonly attention?: "failed" | "stopped" | "review";
  readonly criteriaTotal: number;
  readonly criteriaMet: number;
}

export interface AdmiralObjectivesPort {
  listObjectives(commodoreId?: string): readonly AdmiralObjectiveDetail[];
}
