import type * as http from "node:http";
import { DESKTOP_BROWSER_CAPABILITIES_HEADER, DESKTOP_BROWSER_COMMAND_DELTA_CAPABILITY, DESKTOP_BROWSER_COMMANDS_EVENT, DESKTOP_BROWSER_EVENT, DESKTOP_BROWSER_EVENTS_PATH, DESKTOP_BROWSER_FRAME_CSS_HEIGHT_HEADER, DESKTOP_BROWSER_FRAME_CSS_WIDTH_HEADER, DESKTOP_BROWSER_FRAME_HEIGHT_HEADER, DESKTOP_BROWSER_FRAME_MAX_BYTES, DESKTOP_BROWSER_FRAME_PATH, DESKTOP_BROWSER_FRAME_WIDTH_HEADER, DESKTOP_BROWSER_OPEN_EVENT, DESKTOP_BROWSER_PATH, DESKTOP_BROWSER_RECORD_CAPABILITY, DESKTOP_BROWSER_RELAY_PATH, DESKTOP_BROWSER_VIEW_HEADER, hasDesktopBrowserCapability, isDesktopBrowserRelay, type DesktopBrowserSnapshot, type FleetBrowserOpenTarget } from "@fleet-console/protocol/desktop";
import type { DesktopEngine, DesktopEngineDeps } from "./desktop-engine.js";
import type { BrowserService } from "./service.js";

export interface DesktopBrowserSseSubscriber {
  readonly owner: string;
  /** `desktop:browser:commands` 경량 명령 델타 수신 가능 여부(구형 셸은 false). */
  readonly commandDelta: boolean;
}

/**
 * 구독자별 capability(`commandDelta`)에 따라 `DesktopEngine` 의 전체 스냅샷·경량 명령 델타를 SSE 로 분배한다.
 * 서버 부트스트랩과 통합 테스트가 같은 구현을 공유한다.
 */
export function createDesktopBrowserSsePublisher(deps: {
  readonly subscribers: Map<http.ServerResponse, DesktopBrowserSseSubscriber>;
  readonly encodeSseData: (event: string, payload: unknown) => string;
  readonly snapshot: () => DesktopBrowserSnapshot;
  readonly beforePublish?: () => void;
}): Pick<DesktopEngineDeps, "publish" | "publishCommands"> {
  const { subscribers, encodeSseData, snapshot, beforePublish } = deps;
  return {
    publish: (fullSnapshot, host) => {
      if (subscribers.size === 0) return;
      beforePublish?.();
      let full: string | null = null;
      let empty: string | null = null;
      for (const [res, subscriber] of [...subscribers]) {
        if (res.writableEnded || res.destroyed) {
          subscribers.delete(res);
          continue;
        }
        try {
          if (subscriber.owner === host) {
            full ??= encodeSseData(DESKTOP_BROWSER_EVENT, fullSnapshot);
            res.write(full);
          } else {
            empty ??= encodeSseData(DESKTOP_BROWSER_EVENT, { generation: fullSnapshot.generation, epoch: fullSnapshot.epoch, views: [], commands: [] });
            res.write(empty);
          }
        } catch {
          subscribers.delete(res);
        }
      }
    },
    publishCommands: (delta, host) => {
      if (subscribers.size === 0) return;
      beforePublish?.();
      let deltaFrame: string | null = null;
      let fullFrame: string | null = null;
      let emptyFrame: string | null = null;
      for (const [res, subscriber] of [...subscribers]) {
        if (res.writableEnded || res.destroyed) {
          subscribers.delete(res);
          continue;
        }
        try {
          if (subscriber.owner === host) {
            if (subscriber.commandDelta) {
              // 명령 완료·취소(`commands: []`)는 델타 구독자에게 다시 보낼 상태가 없다 — 셸은 실행 id 를 이미 기억한다.
              if (delta.commands.length === 0) continue;
              deltaFrame ??= encodeSseData(DESKTOP_BROWSER_COMMANDS_EVENT, delta);
              res.write(deltaFrame);
            } else {
              // 구형 셸은 전체 스냅샷 이벤트만 읽으므로 기존 계약대로 전체 스냅샷을 보낸다.
              fullFrame ??= encodeSseData(DESKTOP_BROWSER_EVENT, snapshot());
              res.write(fullFrame);
            }
          } else if (!subscriber.commandDelta) {
            emptyFrame ??= encodeSseData(DESKTOP_BROWSER_EVENT, { generation: delta.generation, epoch: delta.epoch, views: [], commands: [] });
            res.write(emptyFrame);
          }
        } catch {
          subscribers.delete(res);
        }
      }
    },
  };
}

interface BrowserDesktopRouteDeps {
  readonly desktopEngine: DesktopEngine;
  readonly browserService: BrowserService;
  readonly desktopBrowserSseSubscribers: Map<http.ServerResponse, DesktopBrowserSseSubscriber>;
  /** 루프백이 아니면 엔진 채널은 존재하지 않는 것처럼 404. */
  readonly isLoopbackListener: (req: http.IncomingMessage) => boolean;
  /**
   * 관리 Desktop 메인 프로세스인가. 락 토큰·소유자 헤더·브라우저 렌더러가 아님을 모두 본다.
   * `missing` 은 토큰이 없을 때(401), `forbidden` 은 토큰은 있으나 소유자·출처가 다를 때(403).
   */
  readonly managerGate: (req: http.IncomingMessage) => "ok" | "missing" | "forbidden";
  readonly readJsonBody: <T>(req: http.IncomingMessage, maxBytes?: number) => Promise<T | null>;
  readonly writeJson: (res: http.ServerResponse, status: number, body: unknown) => void;
  readonly writeNoContent: (res: http.ServerResponse) => void;
  readonly withSecurityHeaders: (extra: http.OutgoingHttpHeaders) => http.OutgoingHttpHeaders;
  readonly encodeSseData: (event: string, payload: unknown) => string;
}
const DESKTOP_BROWSER_RELAY_MAX_BYTES = 64 * 1024 * 1024;
const MANAGER_OWNER = "manager";

/**
 * 실행 중인 관리 Desktop SSE 구독자에게 웹→앱 플릿 브라우저 열기 핸드오프를 발행한다.
 * 관리 Desktop이 실제로 연결되어 있고 살아 있는 스트림이 1개 이상일 때만 true를 반환한다.
 */
export function publishDesktopBrowserOpenHandoff(deps: {
  readonly desktopEngine: Pick<DesktopEngine, "connected" | "currentHost">;
  readonly subscribers: Map<http.ServerResponse, DesktopBrowserSseSubscriber>;
  readonly encodeSseData: (event: string, payload: unknown) => string;
  readonly target: FleetBrowserOpenTarget;
}): boolean {
  const { desktopEngine, subscribers, encodeSseData, target } = deps;
  if (!desktopEngine.connected || desktopEngine.currentHost !== MANAGER_OWNER || subscribers.size === 0) {
    return false;
  }
  let frame: string | null = null;
  let delivered = false;
  for (const [res, subscriber] of [...subscribers]) {
    if (res.destroyed || res.writableEnded) {
      subscribers.delete(res);
      continue;
    }
    if (subscriber.owner !== MANAGER_OWNER) continue;
    frame ??= encodeSseData(DESKTOP_BROWSER_OPEN_EVENT, target);
    try {
      res.write(frame);
      delivered = true;
    } catch {
      subscribers.delete(res);
    }
  }
  return delivered;
}

export function createBrowserDesktopRouter(deps: BrowserDesktopRouteDeps) {
  const { desktopEngine, browserService, desktopBrowserSseSubscribers, isLoopbackListener, managerGate, readJsonBody, writeJson, writeNoContent, withSecurityHeaders, encodeSseData } = deps;
  return async ({ req, res, pathname }: { req: http.IncomingMessage; res: http.ServerResponse; pathname: string }): Promise<boolean> => {
    if (pathname !== DESKTOP_BROWSER_PATH && pathname !== DESKTOP_BROWSER_EVENTS_PATH && pathname !== DESKTOP_BROWSER_RELAY_PATH && pathname !== DESKTOP_BROWSER_FRAME_PATH) return false;
    if (!isLoopbackListener(req)) { writeJson(res, 404, { error: "not_found" }); return true; }
    const gate = managerGate(req);
    if (gate !== "ok") { writeJson(res, gate === "missing" ? 401 : 403, { error: gate === "missing" ? "unauthorized" : "forbidden" }); return true; }
    if (pathname === DESKTOP_BROWSER_FRAME_PATH) return acceptFrame(req, res);
    if (pathname === DESKTOP_BROWSER_RELAY_PATH) {
      if (req.method !== "POST") { writeJson(res, 405, { error: "Method not allowed" }); return true; }
      const body = await readJsonBody<unknown>(req, DESKTOP_BROWSER_RELAY_MAX_BYTES);
      if (!isDesktopBrowserRelay(body)) { writeJson(res, 400, { error: "invalid_desktop_browser_relay" }); return true; }
      desktopEngine.relay(MANAGER_OWNER, body);
      writeNoContent(res);
      return true;
    }
    if (req.method !== "GET") { writeJson(res, 405, { error: "Method not allowed" }); return true; }
    if (desktopEngine.currentHost !== MANAGER_OWNER) desktopEngine.setHost(MANAGER_OWNER);
    const snapshotFor = () => desktopEngine.snapshot();
    if (pathname === DESKTOP_BROWSER_PATH) { writeJson(res, 200, snapshotFor()); return true; }
    res.writeHead(200, withSecurityHeaders({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache" }));
    res.write(":connected\n\n");
    const commandDelta = hasDesktopBrowserCapability(
      req.headers[DESKTOP_BROWSER_CAPABILITIES_HEADER],
      DESKTOP_BROWSER_COMMAND_DELTA_CAPABILITY,
    );
    const record = hasDesktopBrowserCapability(
      req.headers[DESKTOP_BROWSER_CAPABILITIES_HEADER],
      DESKTOP_BROWSER_RECORD_CAPABILITY,
    );
    desktopEngine.subscriberOpened(MANAGER_OWNER, { record });
    browserService.reconcile();
    res.setTimeout?.(0);
    desktopBrowserSseSubscribers.set(res, { owner: MANAGER_OWNER, commandDelta });
    res.write(encodeSseData(DESKTOP_BROWSER_EVENT, snapshotFor()));
    let cleanedUp = false;
    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      clearInterval(keepalive);
      desktopBrowserSseSubscribers.delete(res);
      desktopEngine.subscriberClosed(MANAGER_OWNER, { record });
      browserService.reconcile();
    };
    const keepalive = setInterval(() => {
      if (res.writableEnded || res.destroyed) {
        cleanup();
        return;
      }
      try {
        res.write(":keepalive\n\n");
      } catch {
        cleanup();
      }
    }, 25_000);
    keepalive.unref?.();
    res.on("close", cleanup);
    res.on("error", cleanup);
    return true;
  };

  async function acceptFrame(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
    if (req.method !== "POST") { writeJson(res, 405, { error: "Method not allowed" }); return true; }
    const type = req.headers["content-type"];
    if (typeof type !== "string" || !type.startsWith("image/jpeg")) { writeJson(res, 400, { error: "invalid_frame" }); return true; }
    const viewId = req.headers[DESKTOP_BROWSER_VIEW_HEADER];
    const width = headerInt(req, DESKTOP_BROWSER_FRAME_WIDTH_HEADER);
    const height = headerInt(req, DESKTOP_BROWSER_FRAME_HEIGHT_HEADER);
    if (typeof viewId !== "string" || !viewId || width === null || height === null) { writeJson(res, 400, { error: "invalid_frame" }); return true; }
    // CSS 크기는 선택 — 없으면 픽셀 크기와 같다(구형 셸 호환). 있으면 1~10000 검증한다.
    const cssWidth = optionalHeaderInt(req, DESKTOP_BROWSER_FRAME_CSS_WIDTH_HEADER);
    const cssHeight = optionalHeaderInt(req, DESKTOP_BROWSER_FRAME_CSS_HEIGHT_HEADER);
    if (cssWidth === null || cssHeight === null) { writeJson(res, 400, { error: "invalid_frame" }); return true; }
    const bytes = await readRawBody(req, DESKTOP_BROWSER_FRAME_MAX_BYTES);
    if (!bytes || bytes.length < 2 || bytes[0] !== 0xff || bytes[1] !== 0xd8) { writeJson(res, 400, { error: "invalid_frame" }); return true; }
    if (!desktopEngine.ingestFrame(viewId, bytes, width, height, cssWidth ?? undefined, cssHeight ?? undefined)) { writeJson(res, 404, { error: "tab_not_found" }); return true; }
    writeNoContent(res);
    return true;
  }
}

function headerInt(req: http.IncomingMessage, name: string): number | null {
  const value = req.headers[name];
  if (typeof value !== "string" || !/^[0-9]{1,5}$/u.test(value)) return null;
  const parsed = Number(value);
  return parsed >= 1 && parsed <= 10000 ? parsed : null;
}

function optionalHeaderInt(req: http.IncomingMessage, name: string): number | undefined | null {
  const value = req.headers[name];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !/^[0-9]{1,5}$/u.test(value)) return null;
  const parsed = Number(value);
  return parsed >= 1 && parsed <= 10000 ? parsed : null;
}

async function readRawBody(req: http.IncomingMessage, maxBytes: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > maxBytes) return null;
    chunks.push(buffer);
  }
  return chunks.length === 0 ? null : Buffer.concat(chunks);
}
