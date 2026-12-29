import type { AdmiralQuery, AdmiralQueryInbox } from "../../commodore/host/admiral-query.js";
import type { DeckTurn } from "../../commodore/host/deck-speech.js";
import type { ResidentImage } from "../../execution/host/agent/resident-attachments.js";
import type { DelegationRouteRow } from "./fleet/routes.js";
import type { FleetCall } from "./fleet/wire.js";
import type { AgentWorkspace } from "../../execution/host/agent/console-resident.js";
import type { AdmiralCommodoreObjectiveSummary, AdmiralDelegation, AdmiralMachine, AdmiralMachineRef, AdmiralOpenAsk } from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { CommodoreTranscriptEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/types";

/** 위임에 함께 실을 사람 이미지 — 제독 기록의 보존 사본에서 읽은 바이트다. */
export type AdmiralForwardImage = ResidentImage;

export interface AdmiralCommodoreOpenAsk extends AdmiralOpenAsk {
  readonly admiralDelegationId?: string;
  readonly taskforceId?: string;
}

/** 다른 머신의 사령관이면 답이 나중에 온다. 이 콘솔의 사령관에게는 언제나 그 자리에서 답한다. */
export type MaybePromise<T> = T | Promise<T>;

export interface AdmiralCommodoreRecord {
  readonly machine?: AdmiralMachineRef;
  readonly commodoreId: string;
  readonly alias?: string;
  /** 다른 머신에 같은 이름이 있으면 머신을 괄호로 붙인 이름이다. 그때 원래 이름은 `plainLabel`이다. */
  readonly label: string;
  readonly plainLabel?: string;
  readonly description?: string;
  readonly phase: "off" | "idle" | "turn" | "retrying" | "error";
  readonly step?: string | null;
  readonly acceptsMessage: boolean;
  readonly openAsks: readonly AdmiralCommodoreOpenAsk[];
  readonly unreadAnsweredTaskforceIds?: readonly string[];
  readonly theaters: readonly { readonly theaterId: string; readonly label: string }[];
}

export interface AdmiralTaskforceRecord {
  readonly machine?: AdmiralMachineRef;
  readonly taskforceId: string;
  readonly name: string;
  readonly plainName?: string;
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
    readonly phaseReason?: string;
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
  { kind: "message" | "text" | "result" | "tool" | "skipped" | "undelivered" | "requeued" | "wake" | "delegation-report" | "error" }>;

export interface AdmiralCommodoreReadResult {
  readonly answerPending?: boolean;
  /** 이 위임에서 적은 하던 일이 남아 있다. */
  readonly errandOpen?: boolean;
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

export interface AdmiralObjectiveClosingResult {
  readonly replies: Readonly<Record<string, string>>;
  readonly settled: readonly string[];
}

export type { AdmiralQueryInbox };

/** 다른 머신에 닿는 길. 머신을 둔 함대에만 있다. */
export interface AdmiralFleetPort {
  machines(): readonly AdmiralMachine[];
  /** 지금 이어져 있고 상태를 다 받았다. */
  isLive(machineId: string): boolean;
  /** 이 위임의 지금 기록을 읽을 수 있다. 아니면 원장을 그대로 둔다. 함대에서 뺀 머신은 기다리지 않고 읽게 한다. */
  isReadable(item: Pick<AdmiralDelegation, "machine" | "id" | "targetKind" | "taskforceId" | "objectives">): boolean;
  /** 이 콘솔에 없는 기록을 곧 동기로 읽을 수 있게 받아 둔다. 이 콘솔의 것이면 아무것도 하지 않는다. */
  load(method: "readCommodore" | "readTaskforce", id: string, options?: object): Promise<void>;
  /** 본체 원장이 바뀌었다. 지켜볼 위임을 머신에 다시 알린다. */
  ledgerChanged(): void;
  connect(ledger: AdmiralFleetLedger): () => void;
}

export interface AdmiralFleetLedger {
  /** 이 머신에 맡긴 위임에서 뽑은, 그 머신이 알아야 할 것. */
  watch(machineId: string): { readonly routes: readonly DelegationRouteRow[]; readonly reads: readonly FleetCall[] };
  /** 이 머신의 상태를 새로 받았다. `joined`는 끊겼다 이어진 뒤의 첫 상태다. */
  changed(machineId: string, joined: boolean): void;
  /** 머신의 목록이나 이어짐이 바뀌었다. */
  machinesChanged(): void;
}

export interface AdmiralCommodorePort {
  readonly fleet?: AdmiralFleetPort;
  readonly globalPlugins?: {
    revision(): number;
    workspace(): AgentWorkspace;
  };
  resolveGlobalPlugin?(pluginId: string): { readonly id: string; readonly label: string } | null;
  listCommodores(): readonly AdmiralCommodoreRecord[];
  dispatchToCommodore(commodoreId: string, text: string, delegationId: string, images?: readonly AdmiralForwardImage[]): MaybePromise<{
    readonly commodoreId: string;
    readonly commodoreAlias: string;
    readonly seq: number;
    readonly at: number;
  }>;
  /** 읽기 전용 질문 — 사령관 본체가 1:1 기록 없이 답한다. 답은 `connectQueryInbox`로 비동기로 온다. */
  askCommodore?(commodoreId: string, query: AdmiralQuery, inbox?: AdmiralQueryInbox): {
    readonly commodoreId: string;
    readonly commodoreAlias: string;
  };
  refreshAskRoutes?(commodoreId: string): void;
  connectDelegations?(route: (commodoreId: string, objectiveId?: string, origin?: string, turn?: string) => string | undefined): () => void;
  connectQueryInbox?(inbox: AdmiralQueryInbox): () => void;
  /** 갑판에서 사령관이 하는 말 한마디. 말하지 못하면 이유를 코드로 던진다. 없으면 사령관은 입안에서 말하지 않는다. */
  speakOnDeck?(commodoreId: string, turn: DeckTurn, signal: AbortSignal): Promise<string>;
  /** 이 입안에서 한 말이 그 사령관의 평소 세션에 이미 남아 있는가. */
  recallsDeck?(commodoreId: string, planId: string): boolean;
  /** 입안이 끝났다. */
  leaveDeck?(planId: string): void;
  /** 답을 더는 기다리지 않는 질문을 끊는다. 줄에 있으면 빼고, 답하는 중이면 그 턴만 멈춘다. */
  cancelAsk?(commodoreId: string, queryId: string): void;
  /**
   * 위임 하나를 거둔다. 줄에 있으면 빼고(`queued`), 그 위임으로 도는 턴이면 멈춘다(`running`). 같은 사령관의 다른 일은 그대로 잇는다.
   */
  recallDelegation?(commodoreId: string, delegationId: string, messageSeq?: number): MaybePromise<"queued" | "running" | "none">;
  /** 받는 쪽 기록에 이 위임이 올라간 자리. 없으면 null. */
  deliveredSeq?(target: { readonly commodoreId: string } | { readonly taskforceId: string }, delegationId: string): number | null;
  readObjectiveClosing?(commodoreId: string, objectiveIds: readonly string[], options?: { readonly afterSeq?: number; readonly afterAt?: number; readonly delegationId?: string }): AdmiralObjectiveClosingResult;
  readCommodore(commodoreId: string, options?: { readonly requestSeq?: number; readonly afterSeq?: number; readonly stateOnly?: boolean; readonly delegationId?: string; readonly limit?: number }): AdmiralCommodoreReadResult | null;
  answerCommodoreAsk(
    commodoreId: string,
    askId: string,
    answers: readonly { readonly questionId: string; readonly selectedOptionIds: readonly string[]; readonly text: string }[],
  ): MaybePromise<{ readonly askId: string; readonly repeated: boolean }>;
  listTaskforces?(): readonly AdmiralTaskforceRecord[];
  dispatchToTaskforce?(taskforceId: string, text: string, delegationId: string, mentions?: readonly string[], images?: readonly AdmiralForwardImage[]): MaybePromise<{
    readonly taskforceId: string;
    readonly taskforceName: string;
    readonly memberIds: readonly string[];
    readonly seq: number;
    readonly at: number;
  }>;
  postToTaskforce?(taskforceId: string, text: string, options?: {
    readonly mentions?: readonly string[];
    readonly replyTo?: number;
    readonly delegationId?: string;
  }): MaybePromise<{
    readonly taskforceId: string;
    readonly taskforceName: string;
    readonly seq: number;
    readonly at: number;
  }>;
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
  readonly criteriaTotal: number;
  readonly criteriaMet: number;
}

export interface AdmiralObjectivesPort {
  listObjectives(commodoreId?: string): readonly AdmiralObjectiveDetail[];
}
