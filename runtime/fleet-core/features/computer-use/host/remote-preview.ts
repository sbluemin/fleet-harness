import type * as http from "node:http";
import type { ComputerUseWindowIdentity } from "../runtime/platform.js";
import {
  DESKTOP_OFFSCREEN_PREVIEW_STILL_PATH,
  REMOTE_PREVIEW_FRAME_PATH,
  REMOTE_PREVIEW_STATE_PATH,
  REMOTE_PREVIEW_TARGET_PARAM,
  type RemotePreviewState,
  type RemotePreviewTarget,
} from "@fleet-console/protocol/features/computer-use/shared/remote-preview";

/**
 * 원격 미리보기의 호스트 쪽 — 대상(조작 세션+창) 목록과 그것을 보는 원격 full 세션들. 화면 자체는 공용 원격 스트림이 나른다.
 *
 * `computer-preview/frame` 은 예전 휴대폰 앱이 정지 화면을 기다리던 경로다. 정지 화면을 올리는 화면은 없어서
 * 새 장 없이 끝난다. 시청 수에는 계속 들어간다.
 * - 대상이 사라지거나 호스트가 보내기를 끄면 기다리던 요청을 끝낸다.
 * - 한 세션은 대상마다 기다리는 요청 하나만 가진다(같은 대상의 새 요청이 앞 요청을 밀어낸다). 서로 다른 세션은 상한까지만.
 */

/** 동시에 받아 갈 수 있는 서로 다른 원격 세션 수. 원격 full은 보통 하나지만 다시 붙는 사이의 겹침을 견딘다. */
export const REMOTE_PREVIEW_MAX_SESSIONS = 4;
/** 마지막 요청 뒤 이 시간 안에는 아직 보는 중으로 친다 — 응답과 다음 요청 사이의 틈을 시청 종료로 읽지 않는다. */
export const REMOTE_PREVIEW_WATCH_GRACE_MS = 3000;
/** 새 장이 없을 때 한 요청이 기다리는 최대 시간. */
export const REMOTE_PREVIEW_WAIT_MS = 10_000;

export type RemotePreviewWatch =
  | { readonly kind: "unavailable" }
  | { readonly kind: "busy" }
  | { readonly kind: "ended" }
  | { readonly kind: "superseded" }
  | { readonly kind: "timeout" };

interface Waiter {
  readonly resolve: (result: RemotePreviewWatch) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

interface TargetSlot {
  target: RemotePreviewTarget;
  readonly waiters: Map<string, Waiter>;
  readonly seen: Map<string, number>;
}

export interface RemotePreviewHubOptions {
  /** 시청 세션 수가 바뀔 때. 호스트 Desktop에 알려 뽑기를 켜고 끈다. */
  readonly onViewersChanged: (count: number) => void;
  readonly now?: () => number;
  readonly waitMs?: number;
  readonly graceMs?: number;
  readonly maxSessions?: number;
}

export class RemotePreviewHub {
  readonly #options: RemotePreviewHubOptions;
  readonly #now: () => number;
  #slots = new Map<string, TargetSlot>();
  #sending = false;
  #count = 0;
  #sweep: ReturnType<typeof setTimeout> | null = null;

  constructor(options: RemotePreviewHubOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  /** 원격 full 구독자에게 보낼 상태. 대상이 없으면 보내기 여부도 의미가 없어 false다. */
  state(): RemotePreviewState {
    const targets = [...this.#slots.values()].map((slot) => slot.target);
    return {
      targets,
      target: targets.length === 1 ? targets[0]! : null,
      sending: targets.length > 0 && this.#sending,
    };
  }

  viewers(): number {
    return this.#count;
  }

  /**
   * 캡처 대상 목록·호스트 설정이 바뀔 때마다 부른다. 목록에서 빠진 대상은 그 대상의 대기 요청만
   * 독립적으로 정리한다. 보내기가 꺼지면 모든 대상의 대기 요청을 끝낸다. 원격에 보낼 상태가 달라졌으면 true.
   */
  update(targets: readonly RemotePreviewTarget[] | RemotePreviewTarget | null, sending: boolean): boolean {
    const before = JSON.stringify(this.state());
    const list = targets === null ? [] : Array.isArray(targets) ? targets : [targets];
    const nextById = new Map<string, RemotePreviewTarget>();
    for (const item of list) {
      if (!nextById.has(item.id)) nextById.set(item.id, item);
    }
    this.#sending = sending;
    for (const [id, slot] of this.#slots) {
      if (!nextById.has(id)) {
        this.#endSlot(slot);
        this.#slots.delete(id);
      }
    }
    const ordered = new Map<string, TargetSlot>();
    for (const [id, nextTarget] of nextById) {
      const existing = this.#slots.get(id);
      if (existing) {
        existing.target = nextTarget;
        ordered.set(id, existing);
      } else {
        ordered.set(id, { target: nextTarget, waiters: new Map(), seen: new Map() });
      }
    }
    this.#slots = ordered;
    if (!this.#sending || this.#slots.size === 0) {
      for (const slot of this.#slots.values()) this.#endSlot(slot);
    }
    this.#recount();
    return JSON.stringify(this.state()) !== before;
  }

  /**
   * 원격 full 세션 하나가 지정 대상을 본다. 대상이 끝나거나 대기 시간이 지나면 풀린다.
   * `targetId`가 없는 구버전 요청은 활성 대상이 정확히 하나일 때만 혼입 없이 그 대상으로 연결한다.
   */
  watch(session: string, targetId: string | null, signal?: AbortSignal): Promise<RemotePreviewWatch> {
    if (!this.#sending) return Promise.resolve({ kind: "unavailable" });
    const slot = targetId !== null
      ? (this.#slots.get(targetId) ?? null)
      : (this.#slots.size === 1 ? (this.#slots.values().next().value ?? null) : null);
    if (!slot) return Promise.resolve({ kind: "unavailable" });
    const active = this.#activeSessions();
    if (!active.has(session) && active.size >= (this.#options.maxSessions ?? REMOTE_PREVIEW_MAX_SESSIONS)) {
      return Promise.resolve({ kind: "busy" });
    }
    slot.seen.set(session, this.#now());
    const previous = slot.waiters.get(session);
    if (previous) {
      slot.waiters.delete(session);
      clearTimeout(previous.timer);
      previous.resolve({ kind: "superseded" });
    }
    return new Promise<RemotePreviewWatch>((resolve) => {
      let settled = false;
      const finish = (result: RemotePreviewWatch) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        resolve(result);
      };
      const onAbort = () => {
        if (slot.waiters.get(session)?.resolve !== finish) return;
        slot.waiters.delete(session);
        clearTimeout(timer);
        slot.seen.set(session, this.#now());
        finish({ kind: "ended" });
        this.#recount();
      };
      const timer = setTimeout(() => {
        if (slot.waiters.get(session)?.resolve !== finish) return;
        slot.waiters.delete(session);
        slot.seen.set(session, this.#now());
        finish({ kind: "timeout" });
        this.#recount();
      }, this.#options.waitMs ?? REMOTE_PREVIEW_WAIT_MS);
      slot.waiters.set(session, { resolve: finish, timer });
      if (signal?.aborted) onAbort();
      else signal?.addEventListener("abort", onAbort, { once: true });
      this.#recount();
    });
  }

  /** 세션이 끝났다(회수·만료). 그 세션의 모든 대상 대기·시청 흔적을 바로 지운다. */
  forgetSession(session: string): void {
    for (const slot of this.#slots.values()) {
      const waiter = slot.waiters.get(session);
      if (waiter) {
        slot.waiters.delete(session);
        clearTimeout(waiter.timer);
        waiter.resolve({ kind: "ended" });
      }
      slot.seen.delete(session);
    }
    this.#recount();
  }

  dispose(): void {
    for (const slot of this.#slots.values()) this.#endSlot(slot);
    this.#slots.clear();
    this.#recount();
    if (this.#sweep) clearTimeout(this.#sweep);
    this.#sweep = null;
  }

  /** 한 대상의 기다림·시청 흔적을 끝낸다. */
  #endSlot(slot: TargetSlot): void {
    for (const waiter of slot.waiters.values()) {
      clearTimeout(waiter.timer);
      waiter.resolve({ kind: "ended" });
    }
    slot.waiters.clear();
    slot.seen.clear();
  }

  #activeSessions(): Set<string> {
    const now = this.#now();
    const grace = this.#options.graceMs ?? REMOTE_PREVIEW_WATCH_GRACE_MS;
    const active = new Set<string>();
    for (const slot of this.#slots.values()) {
      for (const [session, at] of slot.seen) {
        if (!slot.waiters.has(session) && now - at >= grace) slot.seen.delete(session);
      }
      for (const session of slot.waiters.keys()) active.add(session);
      for (const session of slot.seen.keys()) active.add(session);
    }
    return active;
  }

  #recount(): void {
    const active = this.#activeSessions();
    const count = active.size;
    if (count !== this.#count) {
      this.#count = count;
      this.#options.onViewersChanged(count);
    }
    this.#scheduleSweep();
  }

  /** 기다림 없이 흔적만 남은 세션은 유예가 지나면 빠진다 — 그 시점에 다시 센다. */
  #scheduleSweep(): void {
    if (this.#sweep) clearTimeout(this.#sweep);
    this.#sweep = null;
    const grace = this.#options.graceMs ?? REMOTE_PREVIEW_WATCH_GRACE_MS;
    let earliest = Number.POSITIVE_INFINITY;
    for (const slot of this.#slots.values()) {
      for (const [session, at] of slot.seen) {
        if (!slot.waiters.has(session)) earliest = Math.min(earliest, at + grace);
      }
    }
    if (!Number.isFinite(earliest)) return;
    this.#sweep = setTimeout(() => { this.#sweep = null; this.#recount(); }, Math.max(1, earliest - this.#now()));
    this.#sweep.unref?.();
  }
}

/**
 * 호스트 캡처 대상을 원격에 실을 모양으로 줄인다 — 창 번호·pid·창 제목은 빼고 주인과 조작자만 남긴다.
 * 최소화 여부는 원격 카드가 '갱신 멈춤' 대신 사유를 말하도록 참일 때만 싣는다.
 */
export function toRemotePreviewTarget(target: { readonly id: string; readonly ownerKind: "objective" | "commodore"; readonly objectiveId: string | null; readonly commodoreId: string | null; readonly actor: string; readonly minimized?: boolean } | null): RemotePreviewTarget | null {
  return target ? { id: target.id, ownerKind: target.ownerKind, objectiveId: target.objectiveId, commodoreId: target.commodoreId, actor: target.actor, ...(target.minimized === true ? { minimized: true as const } : {}) } : null;
}

/** SSE 구독자 판정에 필요한 모양. 서버의 구독자 기록이 이 필드를 들고 있다. */
export interface RemotePreviewSubscriber {
  readonly audience: "local" | "remote";
  readonly client: "desktop" | "browser" | "objective-browser";
  /** 원격 세션의 등급. 루프백 구독자는 null이다. */
  readonly access: "full" | "monitoring" | null;
}

/** 미리보기 상태는 원격 full 화면에만 간다. monitoring·루프백·Desktop 안 네이티브 뷰는 받지 않는다. */
export function receivesRemotePreviewState(subscriber: RemotePreviewSubscriber): boolean {
  return subscriber.audience === "remote" && subscriber.access === "full" && subscriber.client !== "objective-browser";
}

/** 시청자 수는 장을 뽑는 쪽, 곧 이 Console을 띄운 로컬 Desktop에만 간다. */
export function receivesRemotePreviewViewers(subscriber: RemotePreviewSubscriber): boolean {
  return subscriber.audience === "local" && subscriber.client === "desktop";
}

export interface RemotePreviewRouteDeps {
  readonly hub: RemotePreviewHub;
  readonly isLoopbackListener: (req: http.IncomingMessage) => boolean;
  readonly isExactConsoleOrigin: (req: http.IncomingMessage) => boolean;
  readonly isSameOriginConsoleRead: (req: http.IncomingMessage) => boolean;
  /** Electron 창에서 온 요청인가(클라이언트 셸 표식과 같은 UA 판정). */
  readonly isDesktopClient: (req: http.IncomingMessage) => boolean;
  /** 원격 리스너 요청의 세션. 루프백이거나 세션이 없으면 null. */
  readonly remoteSession: (req: http.IncomingMessage) => { readonly handle: string; readonly access: "full" | "monitoring" } | null;
  readonly writeJson: (res: http.ServerResponse, status: number, body: unknown) => void;
  readonly withSecurityHeaders: (headers: http.OutgoingHttpHeaders) => http.OutgoingHttpHeaders;
  /** 상태를 읽기 전에 캡처 대상·설정에 맞춘다(서버의 syncRemotePreview). */
  readonly refresh?: () => void;
  readonly captureTarget: (targetId: string) => (ComputerUseWindowIdentity & { readonly id: string; readonly offscreen: boolean | null }) | null;
  readonly captureStill: (target: ComputerUseWindowIdentity, signal: AbortSignal) => Promise<Buffer | null>;
}

const TARGET_ID = /^[A-Za-z0-9-]{1,64}$/u;

export function createRemotePreviewRouter(deps: RemotePreviewRouteDeps): (ctx: { readonly req: http.IncomingMessage; readonly res: http.ServerResponse; readonly pathname: string }) => Promise<boolean> {
  const { hub, writeJson } = deps;
  const stillInFlight = new Set<string>();
  return async ({ req, res, pathname }) => {
    if (pathname === DESKTOP_OFFSCREEN_PREVIEW_STILL_PATH) {
      if (!deps.isLoopbackListener(req)) { writeJson(res, 404, { error: "not_found" }); return true; }
      if (req.method !== "POST") { writeJson(res, 405, { error: "method_not_allowed" }); return true; }
      if (!deps.isExactConsoleOrigin(req) || !deps.isDesktopClient(req)) { writeJson(res, 403, { error: "forbidden" }); return true; }
      const params = new URL(req.url ?? "/", "http://localhost").searchParams;
      const targetId = params.get(REMOTE_PREVIEW_TARGET_PARAM);
      if (pathname === DESKTOP_OFFSCREEN_PREVIEW_STILL_PATH) {
        res.setHeader("Cache-Control", "no-store");
        if (!targetId || !TARGET_ID.test(targetId) || params.size !== 1) { writeJson(res, 400, { error: "invalid_request" }); return true; }
        const candidate = deps.captureTarget(targetId);
        let jpeg: Buffer | null = null;
        if (!stillInFlight.has(targetId) && candidate?.id === targetId && candidate.offscreen === true) {
          const controller = new AbortController();
          const abort = () => controller.abort();
          res.once("close", abort);
          stillInFlight.add(targetId);
          try {
            const captured = await deps.captureStill(candidate, controller.signal);
            const current = deps.captureTarget(targetId);
            if (!controller.signal.aborted && current?.id === targetId && current.offscreen === true) jpeg = captured;
          } finally {
            stillInFlight.delete(targetId);
            res.off("close", abort);
          }
        }
        if (res.writableEnded || res.destroyed) return true;
        res.writeHead(jpeg ? 200 : 204, deps.withSecurityHeaders({
          "Cache-Control": "no-store",
          ...(jpeg ? { "Content-Type": "image/jpeg", "Content-Length": String(jpeg.length) } : {}),
        }));
        res.end(jpeg ?? undefined);
        return true;
      }
    }
    if (pathname === REMOTE_PREVIEW_FRAME_PATH || pathname === REMOTE_PREVIEW_STATE_PATH) {
      // 호스트 화면 앞의 사람은 실시간 영상을 이미 본다. 이 경로는 원격 기기 전용이다.
      if (deps.isLoopbackListener(req)) { writeJson(res, 404, { error: "not_found" }); return true; }
      if (req.method !== "GET") { writeJson(res, 405, { error: "method_not_allowed" }); return true; }
      const session = deps.remoteSession(req);
      if (session === null) { writeJson(res, 401, { error: "unauthorized" }); return true; }
      // 결정 8cd1a62d: 보기 전용(monitoring) 기기에는 보내지 않는다. 읽기 요청이라 입장 규칙은 통과하므로 여기서 막는다.
      if (session.access !== "full") { writeJson(res, 403, { error: "preview_full_only" }); return true; }
      if (!deps.isSameOriginConsoleRead(req)) { writeJson(res, 403, { error: "forbidden" }); return true; }
      if (pathname === REMOTE_PREVIEW_STATE_PATH) {
        deps.refresh?.();
        res.setHeader("Cache-Control", "no-store");
        writeJson(res, 200, hub.state());
        return true;
      }
      const params = new URL(req.url ?? "/", "http://localhost").searchParams;
      const rawTarget = params.get(REMOTE_PREVIEW_TARGET_PARAM);
      if (rawTarget !== null && !TARGET_ID.test(rawTarget)) {
        writeJson(res, 400, { error: "invalid_target" });
        return true;
      }
      const controller = new AbortController();
      const abort = () => controller.abort();
      res.once("close", abort);
      const result = await hub.watch(session.handle, rawTarget, controller.signal);
      res.off("close", abort);
      if (res.writableEnded || res.destroyed) return true;
      if (result.kind === "unavailable") { writeJson(res, 409, { error: "preview_unavailable" }); return true; }
      if (result.kind === "busy") { writeJson(res, 429, { error: "preview_busy" }); return true; }
      res.writeHead(204, deps.withSecurityHeaders({ "Cache-Control": "no-store" }));
      res.end();
      return true;
    }
    return false;
  };
}
