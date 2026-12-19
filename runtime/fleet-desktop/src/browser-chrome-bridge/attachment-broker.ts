import type {
  ChromeAttachmentBroker,
  ChromeAttachmentEventPayload,
  ChromeAttachmentResultInput,
} from "./types.js";

const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/u;
const MAX_ATTACHMENT_PNG_BYTES = 2_625_000;
const DEFAULT_ATTACHMENT_TIMEOUT_MS = 10_000;

export interface ChromeAttachmentBrokerDeps {
  readonly emitAttachment: (payload: ChromeAttachmentEventPayload) => void;
  readonly timeoutMs?: number;
  readonly createRequestId?: (seq: number) => string;
  readonly setTimeout?: (callback: () => void, delayMs: number) => unknown;
  readonly clearTimeout?: (timer: unknown) => void;
}

interface PendingAttachment {
  readonly resolve: (result: { readonly delivered: boolean }) => void;
  readonly timer: unknown;
}

/**
 * Delivers browser screenshot and annotation PNGs locally to THIS device's screen document
 * via `pages.attachment` and awaits `pages.attachmentResult` (Contract 6.4).
 *
 * Never posts attachments to the Console server's legacy `/api/v1/browser/attach` route.
 */
export function createChromeAttachmentBroker(deps: ChromeAttachmentBrokerDeps): ChromeAttachmentBroker {
  const timeoutMs = deps.timeoutMs ?? DEFAULT_ATTACHMENT_TIMEOUT_MS;
  const schedule = deps.setTimeout ?? ((cb: () => void, ms: number) => setTimeout(cb, ms));
  const cancel = deps.clearTimeout ?? ((timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  const nextId = deps.createRequestId ?? ((seq: number) => `chrome-attach-${seq}`);

  let seq = 0;
  const pending = new Map<string, PendingAttachment>();

  const settle = (requestId: string, delivered: boolean): boolean => {
    const entry = pending.get(requestId);
    if (!entry) return false;
    pending.delete(requestId);
    cancel(entry.timer);
    entry.resolve({ delivered });
    return true;
  };

  return {
    deliver(input) {
      if (input.pngBase64.length === 0 || !BASE64_RE.test(input.pngBase64)) {
        return Promise.resolve({ delivered: false });
      }
      const decoded = Buffer.from(input.pngBase64, "base64");
      if (decoded.byteLength === 0 || decoded.byteLength > MAX_ATTACHMENT_PNG_BYTES) {
        return Promise.resolve({ delivered: false });
      }
      // Copy into an exact-sized standalone Uint8Array (not a pooled Node Buffer slab).
      const pngBytes = new Uint8Array(decoded.byteLength);
      pngBytes.set(decoded);

      seq += 1;
      const requestId = nextId(seq);

      return new Promise<{ readonly delivered: boolean }>((resolve) => {
        const timer = schedule(() => {
          settle(requestId, false);
        }, timeoutMs);
        pending.set(requestId, { resolve, timer });
        try {
          deps.emitAttachment({
            requestId,
            connectionId: input.surface.connectionId,
            surfaceId: input.surface.surfaceId,
            kind: input.kind,
            pngBytes,
            ...(input.kind === "screenshot" && input.source ? { source: input.source } : {}),
          });
        } catch {
          settle(requestId, false);
        }
      });
    },

    resolveResult(input: ChromeAttachmentResultInput): boolean {
      return settle(input.requestId, input.accepted === true);
    },

    cancelAll(): void {
      for (const requestId of [...pending.keys()]) {
        settle(requestId, false);
      }
    },

    pendingCount(): number {
      return pending.size;
    },
  };
}
