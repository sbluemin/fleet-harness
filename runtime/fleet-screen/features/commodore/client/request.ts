import { apiOfServer } from "../../../core/client/src/integration/http-capabilities.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { serverReached } from "./board.js";

/** 사령관 요청은 그 사령관이 사는 머신으로 보낸다. 머신이 없으면 보내지 않는다. */
export async function post<T>(server: ServerStore | null, path: string, body: unknown, signal?: AbortSignal, clientSendId?: string): Promise<T> {
  if (!server) throw new Error("not_installed");
  let response: Response;
  try {
    response = await apiOfServer(server).fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(clientSendId ? { "x-fleet-client-send": clientSendId } : {}) },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });
  }
  catch (error) {
    const failure = error as { name?: unknown; status?: unknown; body?: { error?: unknown; details?: unknown } } | null;
    const code = failure?.body?.error;
    const result = failure?.name === "ApiError" && typeof failure.status === "number" && typeof code === "string" && /^[a-z_]{1,64}$/.test(code)
      ? Object.assign(new Error(code), { status: failure.status, details: failure.body?.details }) : error;
    // 이동 전 보드 요청 helper와 같은 연결 증거다. 네트워크·인가·일시 거절은 게이트를 풀지 않는다.
    const status = typeof result === "object" && result !== null ? (result as { status?: unknown }).status : undefined;
    if (typeof status === "number" && status !== 401 && status !== 408 && status !== 429 && status < 500) serverReached(server);
    throw result;
  }
  const payload = await response.json().catch(() => null) as (T & { error?: string; details?: unknown }) | null;
  if (!response.ok) throw Object.assign(new Error(payload?.error ?? `http_${response.status}`), { status: response.status, details: payload?.details });
  serverReached(server);
  return payload as T;
}
