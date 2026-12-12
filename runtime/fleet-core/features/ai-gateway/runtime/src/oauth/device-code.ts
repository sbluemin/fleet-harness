export interface DeviceCodeConfig {
  readonly authorizationUrl: string;
  readonly tokenUrl: string;
  readonly clientId: string;
  /** 시작 요청에 함께 보낼 scope. 없으면 보내지 않는다. */
  readonly scope?: string;
  readonly headers?: Readonly<Record<string, string>>;
}

export interface DeviceAuthorization {
  /** 서버 메모리에만 보관한다. 브라우저 응답에는 공개 필드를 명시적으로 골라 담는다. */
  readonly deviceCode: string;
  readonly userCode: string;
  readonly verificationUri: string;
  readonly verificationUriComplete?: string;
  readonly pasteSupported?: boolean;
  readonly expiresAt: number;
  readonly interval: number;
}

export type DevicePollResult =
  | { readonly state: "pending" | "slow_down" | "denied" | "expired" }
  | {
    readonly state: "authorized";
    readonly accessToken: string;
    readonly accessExpiresAt?: number;
    /** 갱신 가능한 흐름만 싣는다. 세션 밖으로는 `authorized` 콜백에만 넘어가고 공개 DTO에는 들어가지 않는다. */
    readonly refreshToken?: string;
    /** 공급자가 토큰과 함께 정한 계정(예: ChatGPT 워크스페이스). 저장 항목이 그대로 물려받는다. */
    readonly accountId?: string;
    /** 선택 OIDC ID 토큰. 서버 메모리에서 정제된 표시 정보 추출에만 쓰고 공개 DTO·저장소에 원문을 남기지 않는다. */
    readonly idToken?: string;
  };

export class OAuthRequestError extends Error {
  constructor(readonly status?: number) {
    // 공급자 오류 본문·fetch 예외에는 토큰이나 개인정보가 실릴 수 있다. 원문을 보존하지 않는다.
    super(status === undefined ? "OAuth request failed" : `OAuth request failed (HTTP ${status})`);
  }
}

export function oauthRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

export function httpsUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : undefined;
  } catch { return undefined; }
}

/** 제한된 JSON 입출력. 리다이렉트·무한 본문·무한 대기는 허용하지 않는다. */
export async function requestOAuthJson(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
): Promise<{ readonly status: number; readonly body: Record<string, unknown> }> {
  const signal = init.signal
    ? AbortSignal.any([init.signal, AbortSignal.timeout(10_000)])
    : AbortSignal.timeout(10_000);
  try {
    const response = await fetchImpl(url, { ...init, signal, redirect: "error" });
    if (response.url && response.url !== url) throw new OAuthRequestError();
    if (response.status >= 300 && response.status < 400) throw new OAuthRequestError(response.status);
    const reader = response.body?.getReader();
    if (!reader) {
      if (!response.ok) return { status: response.status, body: {} };
      throw new OAuthRequestError(response.status);
    }
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 262_144) throw new OAuthRequestError(response.status);
        chunks.push(value);
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
    let body: Record<string, unknown> | undefined;
    try { body = oauthRecord(JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch { /* 오류 본문은 비어 있거나 JSON이 아닐 수도 있다. */ }
    if (!body && response.ok) throw new OAuthRequestError(response.status);
    return { status: response.status, body: body ?? {} };
  } catch (error) {
    throw error instanceof OAuthRequestError ? error : new OAuthRequestError();
  }
}

export function createDeviceCodeClient(deps: {
  readonly config: DeviceCodeConfig;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}) {
  const { config } = deps;
  const now = deps.now ?? Date.now;
  const fetchImpl = deps.fetch ?? fetch;
  const headers = { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded", ...config.headers };
  return {
    async start(signal: AbortSignal): Promise<DeviceAuthorization> {
      const { status, body } = await requestOAuthJson(fetchImpl, config.authorizationUrl, {
        method: "POST", headers, signal,
        body: new URLSearchParams({ client_id: config.clientId, ...(config.scope ? { scope: config.scope } : {}) }),
      });
      const verificationUri = httpsUrl(body.verification_uri);
      const complete = body.verification_uri_complete === undefined ? undefined : httpsUrl(body.verification_uri_complete);
      if (status !== 200 || typeof body.device_code !== "string" || !body.device_code
        || typeof body.user_code !== "string" || !body.user_code || !verificationUri
        || (body.verification_uri_complete !== undefined && !complete)) throw new OAuthRequestError(status);
      const lifetime = typeof body.expires_in === "number" && Number.isFinite(body.expires_in) ? body.expires_in : 900;
      const interval = typeof body.interval === "number" && Number.isFinite(body.interval) ? body.interval : 5;
      return {
        deviceCode: body.device_code, userCode: body.user_code, verificationUri,
        ...(complete ? { verificationUriComplete: complete } : {}),
        expiresAt: now() + Math.min(1800, Math.max(60, lifetime)) * 1000,
        interval: Math.min(1800, Math.max(1, interval)),
      };
    },
    async pollOnce(authorization: DeviceAuthorization, signal: AbortSignal): Promise<DevicePollResult> {
      if (authorization.expiresAt <= now()) return { state: "expired" };
      const { status, body } = await requestOAuthJson(fetchImpl, config.tokenUrl, {
        method: "POST", headers,
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:device_code",
          device_code: authorization.deviceCode, client_id: config.clientId,
        }), signal,
      });
      if (status === 200 && typeof body.access_token === "string" && body.access_token.trim()) {
        // 토큰의 명시한 수명, 또는 JWT exp만 읽는다. 갱신 토큰은 그대로 넘기고, 저장·갱신은 이 클라이언트의 몫이 아니다.
        const jwtExpiry = jwtExpiresAt(body.access_token);
        const expiresAt = typeof body.expires_in === "number" && Number.isFinite(body.expires_in) && body.expires_in > 0
          ? now() + body.expires_in * 1000 : jwtExpiry;
        const refreshToken = typeof body.refresh_token === "string" && body.refresh_token.trim() ? body.refresh_token : undefined;
        return {
          state: "authorized", accessToken: body.access_token,
          ...(expiresAt === undefined ? {} : { accessExpiresAt: expiresAt }),
          ...(refreshToken === undefined ? {} : { refreshToken }),
        };
      }
      switch (body.error) {
        case "authorization_pending": return { state: "pending" };
        case "slow_down": return { state: "slow_down" };
        case "access_denied": return { state: "denied" };
        case "expired_token": return { state: "expired" };
        default: throw new OAuthRequestError(status);
      }
    },
  };
}

/** 서명은 검증하지 않는다. 공급자가 방금 준 토큰에서 표시·만료용 claim만 읽는다. */
export function jwtPayload(token: string): Record<string, unknown> | undefined {
  try {
    return oauthRecord(JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")));
  } catch { return undefined; }
}

export function jwtExpiresAt(token: string): number | undefined {
  const exp = jwtPayload(token)?.exp;
  return typeof exp === "number" && Number.isFinite(exp) && exp > 0 ? exp * 1000 : undefined;
}
