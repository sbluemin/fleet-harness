import {
  MAX_COMMODORE_SESSION_IMAGE_BASE64_BYTES,
  MAX_COMMODORE_SESSION_IMAGE_BYTES,
} from "@fleet-console/protocol/features/commodore/shared/contracts/attachment-budget";

/** The existing Commodore cadence is also its public retry/status contract. */
export const RETRY_DELAYS_MS: readonly number[] = [60_000, 5 * 60_000, 15 * 60_000];
export const RETRY_STEADY_MS = 60 * 60_000;
export const RESIDENT_IDLE_MS = 60 * 60_000;
const TRANSIENT_FAILURES = new Set(["rate_limited", "upstream_error", "network"]);

interface ResidentSession {
  cancel(mode?: "close"): void;
  dispose(): Promise<void>;
  steer(text: string, id: string, meta?: { readonly threadObjectiveId?: string }): boolean;
}

interface Coordinates {
  readonly model: string;
  readonly effort?: string;
  readonly speed?: string;
  readonly language: string;
  readonly accountRevision?: number;
  readonly pluginRevision?: number;
}

export type SessionOpen = "opened" | "replaced" | "restarted";

interface IdlePolicy {
  readonly eligible: () => boolean;
  readonly defer?: () => boolean;
  readonly reclaimed: () => void;
}

/**
 * One resident per conversation. The adapter owns the pending work (including
 * durable delivery, batching and priority). Only this lane can advance it.
 * Reserve the lane before calling the adapter: publishing can synchronously
 * enqueue another input, even before the first await.
 */
export class ResidentSupervisor<S extends ResidentSession, Message> {
  private current: S | null = null;
  private inputs: Coordinates | null = null;
  private imageBytes = 0;
  private encodedBytes = 0;
  private transientFailures = 0;
  private idleSince: number | null = null;
  private reclaimed = false;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryAttempt = 0;
  private running: Promise<void> | null = null;
  private closing: Promise<void> | null = null;
  readonly hosted = new Map<string, Message>();
  rotateNext: Exclude<SessionOpen, "opened"> | null = null;

  constructor(private readonly now: () => number) {}

  get session() { return this.current; }
  get coordinates() { return this.inputs; }
  get inflight() { return this.running; }
  get reclaiming() { return this.closing; }
  get retrying() { return this.retryTimer !== null; }

  drain(turn: () => Promise<void>, settled: () => void, more?: () => boolean): Promise<void> {
    if (this.running) return this.running;
    this.cancelIdle();
    let start!: () => void;
    const flight = new Promise<void>((resolve, reject) => {
      start = () => {
        const run = async () => {
          try {
            if (this.closing) await this.closing;
            do { await turn(); } while (more?.());
          } finally {
            this.running = null;
            settled();
          }
        };
        void run().then(resolve, reject);
      };
    });
    this.running = flight;
    start();
    return flight;
  }

  matches(next: Coordinates): boolean {
    const active = this.inputs;
    return !!active && active.model === next.model && active.effort === next.effort
      && active.speed === next.speed && active.language === next.language
      && active.accountRevision === next.accountRevision && active.pluginRevision === next.pluginRevision;
  }

  /** Snapshot the inputs used to open, never a fresh read after async launch. */
  opened(session: S, inputs: Coordinates) {
    this.current = session;
    this.inputs = inputs;
    this.idleSince = this.now();
    this.reclaimed = false;
    this.rotateNext = null;
    this.transientFailures = this.imageBytes = this.encodedBytes = 0;
  }

  rotation(changed: boolean, bytes: number, encoded: number, protectedIdle: boolean) {
    const replace = this.current && (changed || this.imageBytes + bytes > MAX_COMMODORE_SESSION_IMAGE_BYTES
      || this.encodedBytes + encoded > MAX_COMMODORE_SESSION_IMAGE_BASE64_BYTES);
    const idle = this.reclaimed || (!protectedIdle && this.idleSince !== null && this.now() - this.idleSince > RESIDENT_IDLE_MS);
    const event: SessionOpen | null = this.rotateNext ?? (replace || idle ? "replaced" : this.current ? null : "opened");
    return { event, silentIdle: !this.rotateNext && !replace && idle };
  }

  recordImages(bytes: number, encoded: number) {
    this.imageBytes += bytes;
    this.encodedBytes += encoded;
  }

  finished() { this.idleSince = this.now(); }

  steer(id: string, message: Message, text: string, meta?: { readonly threadObjectiveId?: string }): boolean {
    if (!this.running || this.rotateNext || !this.current) return false;
    this.hosted.set(id, message);
    if (this.current.steer(text, id, meta)) return true;
    this.hosted.delete(id);
    return false;
  }

  takeInput(id: string): Message | undefined {
    const input = this.hosted.get(id);
    this.hosted.delete(id);
    return input;
  }

  cancel(mode?: "close") {
    this.cancelIdle();
    this.resetRetry();
    this.current?.cancel(mode);
  }

  /** Detach before dispose so late events cannot invalidate a replacement. */
  close(): Promise<void> {
    this.cancelIdle();
    const session = this.current;
    if (!session) return this.closing ?? Promise.resolve();
    this.current = null;
    this.inputs = null;
    this.idleSince = null;
    const closing = session.dispose().catch(() => undefined).finally(() => {
      if (this.closing === closing) this.closing = null;
    });
    this.closing = closing;
    return closing;
  }

  cancelIdle() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  scheduleIdle(policy: IdlePolicy) {
    this.cancelIdle();
    if (!this.current || this.running || this.closing || this.retrying || this.hosted.size
      || this.idleSince === null || !policy.eligible()) return;
    const remaining = this.idleSince + RESIDENT_IDLE_MS + 1 - this.now();
    const delay = Math.min(Math.max(policy.defer?.() ? 30_000 : 0, remaining), 2_147_483_647);
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (!this.current || this.running || this.retrying || !policy.eligible() || this.idleSince === null) return;
      if (policy.defer?.() || this.now() - this.idleSince <= RESIDENT_IDLE_MS) {
        this.scheduleIdle(policy);
        return;
      }
      this.reclaimed = true;
      void this.close();
      policy.reclaimed();
    }, delay);
    this.idleTimer.unref?.();
  }

  failed(code: string, compactionFailed = false) {
    // Give transient provider failures one more attempt in the same context.
    if (!compactionFailed && TRANSIENT_FAILURES.has(code)) {
      if (++this.transientFailures < 2) return;
    } else this.transientFailures = 0;
    this.rotateNext ??= "replaced";
  }

  cancelRetry() {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  resetRetry() {
    this.cancelRetry();
    this.retryAttempt = 0;
    this.transientFailures = 0;
  }

  retry(run: () => void, delays = RETRY_DELAYS_MS) {
    this.cancelRetry();
    const delay = delays[this.retryAttempt++] ?? RETRY_STEADY_MS;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      run();
    }, delay);
    this.retryTimer.unref?.();
    return { at: this.now() + delay, steady: this.retryAttempt > delays.length };
  }
}
