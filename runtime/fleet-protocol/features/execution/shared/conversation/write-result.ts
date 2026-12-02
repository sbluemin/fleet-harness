export interface GroupWriteResult {
  readonly targets: readonly {
    readonly targetId: string;
    readonly outcome: "sent" | "stopped" | "skipped" | "failed";
    readonly reason?: string;
  }[];
  readonly commanderNotified?: boolean;
}
