/** One UUID per intentional send. A status read never delivers a message. */
export const CLIENT_SEND_HEADER = "x-fleet-client-send";
export const SEND_RECEIPT_PATH = "message-receipt";
export interface SendReceiptQuery {
  readonly clientSendId: string;
  /** Private to this send. The UUID in the SSE echo alone cannot read the result. */
  readonly receiptKey: string;
  /** Reserve before the first attempt so a lost record cannot mean "not sent". */
  readonly prepare?: boolean;
}
export interface SendReceipt {
  readonly status: "missing" | "pending" | "accepted" | "unknown";
  /** Only routing outcomes and message positions, never conversation content. */
  readonly result?: {
    readonly position?: { readonly seq: number; readonly at: number };
    readonly humanId?: string;
    readonly notified?: boolean | null;
    readonly targets?: readonly { readonly targetId: string; readonly outcome: "sent" | "skipped" | "failed" }[];
  };
}
