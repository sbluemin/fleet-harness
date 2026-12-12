export interface GroupWriteResult {
  readonly targets: readonly {
    readonly targetId: string;
    readonly outcome: "sent" | "stopped" | "skipped" | "failed";
    readonly reason?: string;
  }[];
  /** The accepted human input's id, shared by the original and its copies. */
  readonly humanId?: string;
  readonly commanderNotified?: boolean;
}
