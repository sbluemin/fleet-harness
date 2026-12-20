// A position in rendered text, independent of window width. No transcript content
// crosses the Desktop bridge. Omit the position to follow the latest messages.
export interface ConversationPosition {
  readonly entryId: string;
  readonly textOffset?: number;
}

export type CompanionResumeTarget =
  | { readonly kind: "admiral"; readonly position?: ConversationPosition }
  | { readonly kind: "commodore"; readonly commodoreId: string; readonly position?: ConversationPosition }
  | { readonly kind: "objective"; readonly commodoreId: string; readonly objectiveId: string }
  | { readonly kind: "taskforce"; readonly taskforceId: string; readonly position?: ConversationPosition };

export interface CompanionResumeRequest {
  readonly connectionId: string;
  readonly target: CompanionResumeTarget;
}
