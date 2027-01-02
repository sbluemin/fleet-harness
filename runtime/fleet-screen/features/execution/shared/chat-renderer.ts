import type { OpenUIOpenPort } from "@fleet-console/markdown/openui";
import type { PresenceConversationScope } from "@fleet-console/protocol/foundation/presence/contract";
import type { ComposerQuote } from "@fleet-console/protocol/features/execution/client/composer-primitives/quotes";
import type { ClientNavigateCapability } from "../../workbench/shared/navigation.js";
import type { ComponentType, ReactNode } from "react";
export type { OpenUIDraftPort, OpenUIEntityAvatarState, OpenUIOpenPort, OpenUIOpenTarget, OpenUIResolvedEntity } from "@fleet-console/markdown/openui";

import type { ConversationReference } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import type { ConversationDecision, ConversationParticipant, ConversationSpeaker, GroupTimelineEntry } from "./conversation/types.js";
import type { MongleActivity } from "@fleet-console/protocol/features/commodore/shared/avatars";

export interface CommodoreFileTarget {
  readonly commodoreId: string;
  readonly navigate: ClientNavigateCapability;
  readonly theaters: () => readonly { readonly theaterId: string; readonly status: "available" | "missing" }[];
}


/** Reference-only attachments never open the Objective preview route. */
/** `quote` — 다른 표면이 입력창에 붙여 보낸 인용(`Execution composer quotes`). */
/** `preview` — image bytes at the Objectives attachment route (`/api/v1/objectives/attachment/file?…`) or the Commodore feature's attachment route (`/api/v1/commodore/attachment?…`); never a host filesystem path. */
export type AgentChatTranscriptAttachment = { readonly id: string } | { readonly preview: { readonly id: string; readonly url: string } } | { readonly lapsed: true } | { readonly reference: string } | { readonly quote: ComposerQuote };

/**
 * References the person placed inside their words. The text carries `CONVERSATION_REFERENCE_MARK` (`Execution conversation`)
 * once per reference, in order; a plain-text bubble shows a token in each place. The author verifies the pairing before sending.
 */
export type AgentChatTranscriptReference = ConversationReference;

/**
 * What a reference token does and wears — the plugin owns its targets. Without `open` a token is not a button; without `mark` it shows
 * only its label. `describe` is the token's accessible name (defaults to the label).
 */
export interface AgentChatReferenceHost {
  readonly open?: (id: string) => void;
  readonly mark?: (id: string, commodoreId?: string) => ReactNode;
  readonly describe?: (reference: AgentChatTranscriptReference) => string;
}

/**
 * Agent conversation — the conversation-layout grammar ObjectiveRecords use (the person's bubbles on the right, speakers' bubbles on
 * the left with their mongle mark and name, quiet centre lines for everything that is not speech, a working line above the
 * composer), offered to plugins that keep their own conversation. Entries are the public group timeline vocabulary plus `note`.
 */
export type AgentConversationEntry =
  | GroupTimelineEntry
  /** A quiet centre line that is not anyone's speech — a session change or a failure notice. */
  | {
      readonly kind: "note";
      readonly id: string;
      readonly at: number | null;
      readonly text: string;
      readonly tone?: "warn";
      /** Optional domain-owned quiet row content (collapsible history, folded group toggle, unread divider). */
      readonly render?: ReactNode;
      /** Underlying entry IDs represented by this row for reveal lookup. */
      readonly entryIds?: readonly string[];
    };

export interface AgentConversationProps {
  /** Inherit the surface's conversation colors when its identity is independent of its speakers. */
  readonly inheritAccent?: boolean;
  /** Only the conversation owner can identify the ledger. A speaker may belong to many rooms. */
  readonly presence?: { readonly scope: PresenceConversationScope; readonly conversationId: string };
  /**
   * Where this conversation keeps its reading position. Give it to a conversation that mixes many owners, so that it does not
   * overwrite the position of the first speaker's own conversation. Omitted, the position follows the conversation's owner.
   */
  readonly readingPlace?: string;
  /** Makes each speaker's mark and name a button. `label` is its accessible name. Omitted, they stay plain. */
  readonly openSpeaker?: {
    readonly label: (speaker: ConversationSpeaker) => string;
    readonly open: (speaker: ConversationSpeaker, entryId: string) => void;
  } | undefined;
  readonly entries: readonly AgentConversationEntry[];
  /** Who takes part and what they are doing now — the latest bubble mark of each speaker shows that face. */
  readonly participants: readonly ConversationParticipant[];
  /**
   * Marks (avatars) beside agent bubbles. Omitted, they show once more than one agent takes part. Pass `false` when only one
   * agent ever speaks in bubbles and the other participants appear only in relay lines, as in a one-to-one Commodore chat.
   */
  readonly speakerMarks?: boolean;
  /**
   * Nameplates (speaker name and section chip) above agent bubbles. Defaults to `true`.
   * Pass `false` in one-to-one Commodore chats where the top avatar header already identifies the speaker.
   */
  readonly speakerNames?: boolean;
  /** Speakers working right now — the working line above the composer. */
  readonly working: readonly ConversationSpeaker[];
  readonly language: "en" | "ko";
  /** The commodore UUID whose face a `commodore` speaker's mongle shows — the same face as the card and list. */
  readonly commodoreId?: string;
  /**
   * The group a speaker belongs to, shown as a chip in the speaker's own tone before the name on its bubble heads. Return null to
   * show nothing. Omitted, names stand alone.
   */
  readonly speakerSection?: ((speaker: ConversationSpeaker) => string | null) | null;
  /**
   * What a working `commodore` speaker is doing in its turn (its `run.step`). The working line names it in plain words after the
   * speaker's name instead of tool names. Objective speakers' activity comes from their own sessions; omitted, the line says "working".
   */
  readonly commodoreActivity?: MongleActivity | null;
  /** Still reading the first page — the empty line says so instead of `empty`. */
  readonly loading?: boolean;
  /** The line or custom empty surface shown when there are no entries. */
  readonly empty?: ReactNode;
  /** Domain-owned accessible names; omitted names keep the standard conversation vocabulary. */
  readonly accessibleNames?: { readonly log?: string; readonly composer?: string };
  /** Older entries exist above the first one — a text button at the top reads them. The view keeps its place as they arrive. */
  readonly older?: { readonly label: string; readonly loading: boolean; readonly load: () => void } | null;
  /** Bring this entry into view and mark it briefly. A new `nonce` repeats the request for the same entry. */
  readonly reveal?: { readonly entryId: string; readonly nonce: number; readonly align?: "center" | "top"; readonly smoothOnly?: boolean; readonly followAtEnd?: boolean; readonly applied?: () => void } | null;
  /** The speaker identifies the owning Commodore in multi-participant rooms. */
  readonly onOpenReportObjective?: ((objectiveId: string, commodoreId?: string, entryId?: string) => void) | undefined;
  /** A board-action line's link (`label`) and what it opens. Without it the line only unfolds its reason. */
  readonly openBoardAction?: { readonly label: string; readonly open: (entry: Extract<GroupTimelineEntry, { kind: "board-action" }>) => void } | null;
  /** Render Commodore consultations, human questions and runtime alerts as cards. */
  readonly commodoreExchanges?: boolean;
  /** After the latest entries, inside the scrolling log and above the working line. Follows the bottom while the person is there. */
  readonly cards?: ReactNode;
  /**
   * Covers the log from above the composer. It is not inside the scrolling log and not inside the measured dock,
   * so showing or growing it does not move the conversation.
   */
  readonly overlay?: ReactNode;
  /**
   * A one-line decision queue that lives in the measured dock, above the composer. When present, `line` takes the summary row's place
   * and `card` is expanded content above the row. The dock grows with it and the log follows the bottom like any other dock growth,
   * so only what the person presses moves the conversation.
   */
  readonly decision?: { readonly line: ReactNode; readonly card: ReactNode } | null;
  /**
   * The surface's composer seats `decision` itself, joined to its capsule as one composer shell (desktop). The conversation then
   * draws neither part; it only ends the log at the dock's top edge while a decision waits and lets the decision take the place of the
   * working line.
   */
  readonly decisionInComposer?: boolean;
  /** Optional domain-owned inline content, header and footer; omitted parts keep the standard message renderer. */
  readonly messageContent?: (entry: Extract<GroupTimelineEntry, { kind: "message" }>) => {
    readonly header?: ReactNode;
    readonly body?: ReactNode;
    readonly footer?: ReactNode;
    /** Seated after the first block of the message body. */
    readonly lead?: ReactNode;
    /** Below the bubble, outside it. */
    readonly after?: ReactNode;
    /** Another message took this one's place: draw it quietly, or leave only `after`. */
    readonly replaced?: "quiet" | "folded" | undefined;
    /** Supplied by the conversation owner, never by Markdown. */
    readonly fileTarget?: CommodoreFileTarget | undefined;
  } | undefined;
  /** Below the working line — the plugin's own composer, or a way back. */
  readonly composer?: ReactNode;
  /** Seat the working line above the composer. "persistent" keeps the desktop Commodore capsule visible while reading history. */
  readonly inlineWorking?: boolean | "persistent";
  /** Replace only the inline working line with the turn activity or the TaskForce judging roster. */
  readonly workingCapsule?: "commodore" | "taskforce";
  /** Opt this conversation into the host's plugin summaries (the quota ring) in the row above the composer. Desktop conversations seat them at the bottom of the context rail instead, so the row never shows them there. Omitted on read-only records. */
  readonly composerTopEntries?: boolean;
  /**
   * Content seated at the left end of the row above the composer (the Commodore conversation's settings). When present, the row
   * becomes three cells and the working line moves to its center; conversations without it keep the working line on the left.
   */
  readonly composerLead?: ReactNode;
  /** How the person's inline references (a message's `references`) open and look. */
  readonly references?: AgentChatReferenceHost;
  /**
   * Send a clicked answer as the person's message. One trusted click,
   * one send, leaving the composer's draft untouched. Omit it on read-only conversations. `speaker` is who offered the answer;
   * a conversation with one agent may ignore it.
   */
  readonly onOpenUISend?: (text: string, speaker: ConversationSpeaker) => void;
  /** Fill the surface composer with the clicked OpenUI draft text without sending. Omit on read-only records. */
  readonly onOpenUIDraft?: (text: string, speaker: ConversationSpeaker) => void;
  /** Plugin-owned objective/mission navigation. Without it those targets are inert. HTTPS uses the host's normal link chooser. */
  readonly openUIOpen?: OpenUIOpenPort;
}

/**
 * Decision card — the card a group conversation shows when someone waits on the person's answer (questions, choices, an own
 * answer, where the answer goes), offered to plugins that ask the person from their own surface. The card sends only through
 * `decision.answer`; without it the send button stays locked. A rejection keeps the person's choices and shows one failure line.
 */
export interface AgentDecisionCardProps {
  readonly decision: ConversationDecision;
  /** Who asks — their mark and name head the card. */
  readonly asker: ConversationSpeaker | null;
  readonly language: "en" | "ko";
  /** The commodore UUID whose face a `commodore` asker's mark shows — the same face as the card and list. */
  readonly commodoreId?: string;
  /** The answer was accepted — the plugin takes the card down. */
  readonly onAnswered: (decisionId: string) => void;
}

/** Host-provided chat renderer. Plugins receive it on the install context (`ctx.chat`). */
export interface ClientAgentChatCapability {
  readonly Conversation: ComponentType<AgentConversationProps>;
  readonly DecisionCard: ComponentType<AgentDecisionCardProps>;
}
