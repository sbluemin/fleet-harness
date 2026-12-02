import type * as http from "node:http";
import { DESKTOP_COMPUTER_USE_EVENT, DESKTOP_COMPUTER_USE_EVENTS_PATH, DESKTOP_COMPUTER_USE_HEARTBEAT_MS, DESKTOP_COMPUTER_USE_ID, DESKTOP_COMPUTER_USE_RELAY_MAX_BYTES, DESKTOP_COMPUTER_USE_RELAY_PATH, isDesktopComputerUseRelayBody } from "@fleet-console/protocol/desktop";
import type { RouteHandler } from "@fleet-console/infra/http/routing";
import type { ComputerUseRelayHub } from "./desktop-relay.js";

interface ComputerUseDesktopRouteDeps {
  readonly relay: ComputerUseRelayHub;
  /** 루프백이 아니면 이 통로는 없는 것처럼 404. */
  readonly isLoopbackListener: (req: http.IncomingMessage) => boolean;
  /** 플릿 브라우저 Desktop 통로와 같은 판정: 락 토큰 + 관리 소유자 헤더 + 렌더러가 아님. */
  readonly managerGate: (req: http.IncomingMessage) => "ok" | "missing" | "forbidden";
  readonly readJsonBody: <T>(req: http.IncomingMessage, maxBytes?: number) => Promise<T | null>;
  readonly writeJson: (res: http.ServerResponse, status: number, body: unknown) => void;
  readonly writeNoContent: (res: http.ServerResponse) => void;
  readonly withSecurityHeaders: (extra: http.OutgoingHttpHeaders) => http.OutgoingHttpHeaders;
  readonly encodeSseData: (event: string, payload: unknown) => string;
  readonly heartbeatMs?: number;
}

/**
 * 관리 Desktop이 띄운 컴퓨터 사용 헬퍼의 표준 입출력 통로. Desktop 메인 프로세스만 연다.
 * 원격 리스너와 다른 셸은 브라우저 Desktop 통로와 같은 판정으로 막힌다.
 */
export function createComputerUseDesktopRouter(deps: ComputerUseDesktopRouteDeps): RouteHandler {
  const { relay, isLoopbackListener, managerGate, readJsonBody, writeJson, writeNoContent, withSecurityHeaders, encodeSseData } = deps;
  const heartbeatMs = deps.heartbeatMs ?? DESKTOP_COMPUTER_USE_HEARTBEAT_MS;
  return async ({ req, res, pathname }) => {
    if (pathname !== DESKTOP_COMPUTER_USE_EVENTS_PATH && pathname !== DESKTOP_COMPUTER_USE_RELAY_PATH) return false;
    if (!isLoopbackListener(req)) { writeJson(res, 404, { error: "not_found" }); return true; }
    const gate = managerGate(req);
    if (gate !== "ok") { writeJson(res, gate === "missing" ? 401 : 403, { error: gate === "missing" ? "unauthorized" : "forbidden" }); return true; }
    if (pathname === DESKTOP_COMPUTER_USE_RELAY_PATH) {
      if (req.method !== "POST") { writeJson(res, 405, { error: "Method not allowed" }); return true; }
      const body = await readJsonBody<unknown>(req, DESKTOP_COMPUTER_USE_RELAY_MAX_BYTES);
      if (!isDesktopComputerUseRelayBody(body)) { writeJson(res, 400, { error: "invalid_desktop_computer_use_relay" }); return true; }
      if (!relay.receive(body)) { writeJson(res, 409, { error: "stale_channel" }); return true; }
      writeNoContent(res);
      return true;
    }
    if (req.method !== "GET") { writeJson(res, 405, { error: "Method not allowed" }); return true; }
    const channel = new URL(req.url ?? "/", "http://console.invalid").searchParams.get("channel");
    if (channel === null || !DESKTOP_COMPUTER_USE_ID.test(channel)) { writeJson(res, 400, { error: "invalid_channel" }); return true; }
    res.writeHead(200, withSecurityHeaders({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache" }));
    res.setTimeout(0);
    res.write(":connected\n\n");
    const write = (chunk: string) => { if (!res.writableEnded && !res.destroyed) res.write(chunk); };
    const detach = relay.attach(channel, {
      send: (command) => {
        if (res.writableEnded || res.destroyed) throw new Error("computer_use_relay_closed");
        res.write(encodeSseData(DESKTOP_COMPUTER_USE_EVENT, command));
      },
      close: () => { if (!res.writableEnded) res.end(); },
    });
    const heartbeat = setInterval(() => write(":heartbeat\n\n"), heartbeatMs);
    heartbeat.unref();
    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      detach();
    };
    res.on("close", cleanup);
    res.on("error", cleanup);
    return true;
  };
}
