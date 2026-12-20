import type { AdmiralCommodoreObjectiveSummary } from "@fleet-console/protocol/features/admiral/shared/contracts";

export interface AdmiralCommodoreOpenAsk {
  readonly id: string;
  readonly reason: string;
  readonly objectiveId?: string | null;
  readonly questions: readonly {
    readonly id: string;
    readonly header?: string;
    readonly text: string;
    readonly multiSelect?: boolean;
    readonly options: readonly { readonly id: string; readonly label: string; readonly description?: string }[];
  }[];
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

export type AdmiralCommodoreTranscriptSnippet =
  | { readonly seq: number; readonly at: number; readonly kind: "text"; readonly text: string }
  | { readonly seq: number; readonly at: number; readonly kind: "message"; readonly text: string }
  | { readonly seq: number; readonly at: number; readonly kind: "result"; readonly outcome: "ok" | "error" | "cancelled"; readonly error?: string; readonly detail?: string };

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
  listCommodores(): readonly AdmiralCommodoreRecord[];
  dispatchToCommodore(commodoreId: string, text: string): {
    readonly commodoreId: string;
    readonly commodoreAlias: string;
    readonly seq: number;
    readonly at: number;
  };
  readCommodore(commodoreId: string, options?: { readonly requestSeq?: number; readonly afterSeq?: number; readonly limit?: number }): AdmiralCommodoreReadResult | null;
  answerCommodoreAsk(
    commodoreId: string,
    askId: string,
    answers: readonly { readonly questionId: string; readonly selectedOptionIds: readonly string[]; readonly text: string }[],
  ): { readonly askId: string; readonly repeated: boolean };
}

export interface AdmiralObjectiveDetail extends AdmiralCommodoreObjectiveSummary {
  readonly commodoreId: string;
  readonly results?: readonly { readonly label: string; readonly note?: string; readonly kind: string }[];
  readonly criteriaTotal: number;
  readonly criteriaMet: number;
}

export interface AdmiralObjectivesPort {
  listObjectives(commodoreId?: string): readonly AdmiralObjectiveDetail[];
}
