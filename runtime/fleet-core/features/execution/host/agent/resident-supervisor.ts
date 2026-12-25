import {
  MAX_COMMODORE_SESSION_IMAGE_BASE64_BYTES,
  MAX_COMMODORE_SESSION_IMAGE_BYTES,
} from "@fleet-console/protocol/features/commodore/shared/contracts/attachment-budget";

/** The existing Commodore cadence is also its public retry/status contract. */
export const RETRY_DELAYS_MS: readonly number[] = [60_000, 5 * 60_000, 15 * 60_000];
export const RETRY_STEADY_MS = 60 * 60_000;
export const RESIDENT_IDLE_MS = 60 * 60_000;
/** 메시지 탓이 아닌 공급자·네트워크 오류. */
export const TRANSIENT_FAILURES: ReadonlySet<string> = new Set(["rate_limited", "upstream_error", "network"]);

interface ResidentSession {
  cancel(mode?: "close"): void;
  dispose(): Promise<void>;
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
  get attempts() { return this.retryAttempt; }
  get retrying() { return this.retryTimer !== null; }

  drain(turn: () => Promise<void>, settled: () => void, more?: () => boolean): Promise<void> {
    if (this.running) return this.running;
    this.cancelIdle();
    let start!: (work: Promise<void>) => void;
    const flight = new Promise<void>((resolve) => { start = resolve; });
    this.running = flight;
    start(this.run(turn, settled, more));
    return flight;
  }

  private async run(turn: () => Promise<void>, settled: () => void, more?: () => boolean) {
    try {
      if (this.closing) await this.closing;
      do { await turn(); } while (more?.());
    } finally {
      this.running = null;
      settled();
    }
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

  steer(id: string, message: Message, send: (session: S, id: string) => boolean): boolean {
    if (!this.running || this.rotateNext || !this.current) return false;
    this.hosted.set(id, message);
    let accepted = false;
    try {
      accepted = send(this.current, id);
      return accepted;
    } finally {
      if (!accepted) this.hosted.delete(id);
    }
  }

  takeInput(id: string): Message | undefined {
    const input = this.hosted.get(id);
    this.hosted.delete(id);
    return input;
  }

  cancel(mode?: "close") {
    this.cancelIdle();
    this.resetRetry();
    if (this.running || mode === "close") this.current?.cancel(mode);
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

/** 원문 → 정규화 코드. 분류에 걸리지 않으면 `turn_failed`. */
export function residentFailureCode(message: string): string {
  const text = message.trim();
  if (!text) return "turn_failed";
  // 자식이 assistant에 실은 API 오류 코드 — 미로그인의 정확한 이름이다.
  if (text === "authentication_failed") return "agent_signed_out";
  // 내부 코드 한 낱말은 그대로 쓴다(session_disposed·gateway_unavailable 등).
  if (/^[a-z][a-z0-9_]{0,63}$/u.test(text)) return text;
  if (/disposed/iu.test(text)) return "session_disposed";
  // 입력 자체가 한도를 넘은 경우 — 같은 메시지를 다시 보내도 풀리지 않는다(격리 판정의 근거).
  if (/prompt is too long|prompt too long|context[ _-]?(length|window)[^.]{0,40}(exceed|too long)|context_length_exceeded/iu.test(text)) return "prompt_too_long";
  if (/image[^.]{0,80}(too large|exceeds?|\bover\b|\bmax(imum)?\b|\b5\s*mb\b)/iu.test(text)) return "image_too_large";
  if (/\b413\b|request (body|entity) too large|payload too large|too many bytes/iu.test(text)) return "payload_too_large";
  if (/\b429\b|rate[ _-]?limit|overloaded|too many requests|quota|usage limit/iu.test(text)) return "rate_limited";
  if (/\b5\d\d\b|internal server error|bad gateway|service unavailable|server_error/iu.test(text)) return "upstream_error";
  if (/ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|network error|fetch failed|socket hang|timeout|connection error/iu.test(text)) return "network";
  if (/\b400\b|invalid[ _-]?request|malformed|message required|base64 image blocks/iu.test(text)) return "invalid_request";
  // 로그인이 없다 — 자식은 끝나지 않고 `Not logged in · Please run /login` 결과를 낸다(2.1.329 실측). cli_exited·turn_failed와
  // 구별해야 화면이 로그인 동선을 말하고 같은 원인으로 자동 재시도하지 않는다.
  if (/not logged in|authentication[_ ]failed|please run \/login|no codex sign-in|no codex account is selected|codex account pinned to this turn is no longer available/iu.test(text)) return "agent_signed_out";
  // 턴이 끝나기 전에 자식 프로세스가 끝났다 — 세션이 아니라 프로세스 사건이다.
  if (/exited with code|exited with signal|was ended by SIG|process (exited|terminated)/iu.test(text)) return "cli_exited";
  return "turn_failed";
}
