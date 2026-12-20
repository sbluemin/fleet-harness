import type { AgentWorkspace } from "../../execution/host/agent/console-resident.js";
import type { AdmiralCommodoreObjectiveSummary, AdmiralOpenAsk } from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { CommodoreTranscriptEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/types";

export interface AdmiralCommodoreOpenAsk extends AdmiralOpenAsk {
  readonly admiralDelegationId?: string;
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
  readonly theaters: readonly { readonly theaterId: string; readonly label: string }[];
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

export interface AdmiralCommodorePort {
  readonly globalPlugins?: {
    revision(): number;
    workspace(): AgentWorkspace;
  };
  resolveGlobalPlugin?(pluginId: string): { readonly id: string; readonly label: string } | null;
  listCommodores(): readonly AdmiralCommodoreRecord[];
  dispatchToCommodore(commodoreId: string, text: string, delegationId: string): {
    readonly commodoreId: string;
    readonly commodoreAlias: string;
    readonly seq: number;
    readonly at: number;
  };
  readCommodore(commodoreId: string, options?: { readonly requestSeq?: number; readonly afterSeq?: number; readonly stateOnly?: boolean; readonly delegationId?: string; readonly limit?: number }): AdmiralCommodoreReadResult | null;
  answerCommodoreAsk(
    commodoreId: string,
    askId: string,
    answers: readonly { readonly questionId: string; readonly selectedOptionIds: readonly string[]; readonly text: string }[],
  ): { readonly askId: string; readonly repeated: boolean };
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
