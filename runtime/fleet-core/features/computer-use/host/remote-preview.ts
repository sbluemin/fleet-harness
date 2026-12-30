import type * as http from "node:http";
import type { ComputerUseWindowIdentity } from "../runtime/platform.js";
import {
  DESKTOP_OFFSCREEN_PREVIEW_STILL_PATH,
  REMOTE_PREVIEW_STATE_PATH,
  REMOTE_PREVIEW_TARGET_PARAM,
  type RemotePreviewState,
  type RemotePreviewTarget,
} from "@fleet-console/protocol/features/computer-use/shared/remote-preview";

/** 화면을 함께 볼 수 있는 서로 다른 원격 세션 수. 원격 full은 보통 하나지만 다시 붙는 사이의 겹침을 견딘다. */
export const REMOTE_PREVIEW_MAX_SESSIONS = 4;

/** 원격 미리보기의 호스트 쪽 상태 — 대상(조작 세션+창) 목록과 보내기 여부. 화면과 시청 수는 공용 원격 스트림이 맡는다. */
export class RemotePreviewHub {
  #targets: readonly RemotePreviewTarget[] = [];
  #sending = false;

  /** 원격 full 구독자에게 보낼 상태. 대상이 없으면 보내기 여부도 의미가 없어 false다. */
  state(): RemotePreviewState {
    return {
      targets: this.#targets,
      target: this.#targets.length === 1 ? this.#targets[0]! : null,
      sending: this.#targets.length > 0 && this.#sending,
    };
  }

  /** 캡처 대상 목록·호스트 설정이 바뀔 때마다 부른다. 원격에 보낼 상태가 달라졌으면 true. */
  update(targets: readonly RemotePreviewTarget[], sending: boolean): boolean {
    const before = JSON.stringify(this.state());
    const byId = new Map<string, RemotePreviewTarget>();
    for (const target of targets) if (!byId.has(target.id)) byId.set(target.id, target);
    this.#targets = [...byId.values()];
    this.#sending = sending;
    return JSON.stringify(this.state()) !== before;
  }
}

/**
 * 호스트 캡처 대상을 원격에 실을 모양으로 줄인다 — 창 번호·pid·창 제목은 빼고 주인과 조작자만 남긴다.
 * 최소화 여부는 원격 카드가 '갱신 멈춤' 대신 사유를 말하도록 참일 때만 싣는다.
 */
export function toRemotePreviewTarget(target: { readonly id: string; readonly ownerKind: "objective" | "commodore"; readonly objectiveId: string | null; readonly commodoreId: string | null; readonly actor: string; readonly minimized?: boolean } | null): RemotePreviewTarget | null {
  return target ? { id: target.id, ownerKind: target.ownerKind, objectiveId: target.objectiveId, commodoreId: target.commodoreId, actor: target.actor, ...(target.minimized === true ? { minimized: true as const } : {}) } : null;
}

/** 이벤트 구독자 판정에 필요한 모양. 서버의 구독자 기록이 이 필드를 들고 있다. */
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
  readonly remoteSession: (req: http.IncomingMessage) => { readonly access: "full" | "monitoring" } | null;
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
    if (pathname === REMOTE_PREVIEW_STATE_PATH) {
      // 호스트 화면 앞의 사람은 실시간 영상을 이미 본다. 이 경로는 원격 기기 전용이다.
      if (deps.isLoopbackListener(req)) { writeJson(res, 404, { error: "not_found" }); return true; }
      if (req.method !== "GET") { writeJson(res, 405, { error: "method_not_allowed" }); return true; }
      const session = deps.remoteSession(req);
      if (session === null) { writeJson(res, 401, { error: "unauthorized" }); return true; }
      // 결정 8cd1a62d: 보기 전용(monitoring) 기기에는 보내지 않는다. 읽기 요청이라 입장 규칙은 통과하므로 여기서 막는다.
      if (session.access !== "full") { writeJson(res, 403, { error: "preview_full_only" }); return true; }
      if (!deps.isSameOriginConsoleRead(req)) { writeJson(res, 403, { error: "forbidden" }); return true; }
      deps.refresh?.();
      res.setHeader("Cache-Control", "no-store");
      writeJson(res, 200, hub.state());
      return true;
    }
    return false;
  };
}
