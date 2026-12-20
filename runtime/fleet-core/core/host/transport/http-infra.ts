import type http from "node:http";

import { PUBLIC_READ_ADDRESSES } from "@fleet-console/protocol/api/public-addresses";

const CONNECT_SRC_DIRECTIVE = ["'self'", "ws:", "wss:", ...PUBLIC_READ_ADDRESSES].join(" ");

// connect-src의 외부 읽기 주소는 @fleet-console/protocol/api/public-addresses의 PUBLIC_READ_ADDRESSES
// 고정 목록에서만 읽어 경로 단위 정확 일치로 허용한다(계약 7절 중계 규칙 2). 출처 전체나 와일드카드는 열지 않는다.
// img-src의 blob:은 새 세션 첨부 썸네일(object URL) 전용 허용이다 — blob URL은 같은 오리진
// 스크립트만 만들 수 있어 외부 로딩 표면을 넓히지 않고, data: 우회는 이미지 원본을 base64 문자열로
// 브라우저 상태에 눌러앉힌다.
export const CONSOLE_SECURITY_HEADERS = {
  "Content-Security-Policy": `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://img.shields.io; font-src 'self' data:; connect-src ${CONNECT_SRC_DIRECTIVE}; object-src 'none'; base-uri 'none'`,
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
} as const;

export function withSecurityHeaders(headers: http.OutgoingHttpHeaders = {}): http.OutgoingHttpHeaders {
  return { ...CONSOLE_SECURITY_HEADERS, ...headers };
}

export const SSE_KEEPALIVE_INTERVAL_MS = 30_000;

export function encodeSseData(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * 주기 프레임은 주석이 아니라 이름 있는 `heartbeat` 사건이다.
 *
 * 주석 프레임은 EventSource의 어떤 리스너에도 닿지 않아, 받는 쪽은 오류 없이 멈춘 연결을 알아챌
 * 수 없다. 사건으로 보내야 클라이언트가 마지막 수신 시각으로 생존을 판정한다. 빈 data는 브라우저가
 * 사건을 버리므로 최소 데이터를 싣는다.
 */
export function startSseKeepaliveLifecycle(
  res: http.ServerResponse,
  onCleanup: () => void,
  write: (data: string) => void = (data) => { res.write(data); },
): () => void {
  res.setTimeout?.(0);
  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    clearInterval(interval);
    onCleanup();
  };
  const interval = setInterval(() => {
    if (res.writableEnded || res.destroyed) {
      cleanup();
      return;
    }
    try {
      write(encodeSseData("heartbeat", {}));
    } catch {
      cleanup();
    }
  }, SSE_KEEPALIVE_INTERVAL_MS);
  interval.unref();

  res.on("close", cleanup);
  res.on("error", cleanup);
  return cleanup;
}

/**
 * 요청이 이 기계 자신에게서 왔는가.
 *
 * 쓰기 허용 판정이 이 답에 걸리므로 코어가 소유한다 — 플러그인이 각자 판정하면
 * 그중 하나는 `::ffff:127.0.0.1`이나 대괄호 IPv6를 놓치고, 놓친 쪽만 문이 넓어진다.
 */
export function isLoopbackRemoteAddress(address: string | undefined): boolean {
  const normalized = normalizeRemoteAddress(address);
  return normalized === "127.0.0.1" || normalized === "::1";
}

function normalizeRemoteAddress(address: string | undefined): string | null {
  if (!address) return null;
  const normalized = stripIpv6Brackets(address).toLowerCase();
  if (normalized === "::ffff:127.0.0.1") return "127.0.0.1";
  return normalized;
}

function stripIpv6Brackets(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}
