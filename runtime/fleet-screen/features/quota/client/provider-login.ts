import type { CodexLoginIntent, LoginMethod, LoginStart, LoginStatus } from "@fleet-console/protocol/features/models/shared/oauth";
import type { ClientApiCapability } from "@fleet-console/protocol/foundation/infra/src/http/client-ports";

import { LOGIN_PROVIDERS, type LoginProvider } from "@fleet-console/protocol/features/quota/shared/provider-order";
import { getScreenSlots } from "../../../core/client/src/runtime/screen-runtime.js";
import { getActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import { registerConnectionSwitchReset } from "../../../core/client/src/runtime/store-classification.js";
import { refreshAccountSummary, refreshAfterCliChange } from "./summary-store.js";
import { drainResponse } from "../../../connection/response-body.js";

/** 로그인이 멈춘 이유. 「취소」는 실패가 아니라 처음 카드로 돌아가는 것이라 여기에 없다. */
export type LoginFailure = "denied" | "expired" | "failed" | "console_outdated" | NonNullable<LoginStatus["code"]>;

/**
 * 공급자 로그인 카드의 클라이언트 상태. 진행 중 코드·링크는 DTO가 아니라 여기에만 있다.
 * 폴링은 서버가 하고, 이 상태는 서버의 로그인 상태를 읽어 옮길 뿐이다.
 */
export type LoginState =
  | { readonly phase: "idle" }
  | { readonly phase: "starting" }
  | {
    readonly phase: "pending";
    readonly intent?: CodexLoginIntent;
    readonly method?: LoginMethod;
    readonly loginId: string;
    /** 입력하거나 확인할 코드. 코드가 없는 흐름은 빈 문자열이다. */
    readonly userCode: string;
    /** 링크에 코드가 이미 실려 있으면 확인만, 아니면 페이지에서 입력한다. */
    readonly codeInUrl: boolean;
    readonly pasteSupported?: boolean;
    readonly url: string;
    readonly expiresAt: number;
  }
  | { readonly phase: "failed"; readonly reason: LoginFailure; readonly intent?: CodexLoginIntent; readonly method?: LoginMethod }
  | { readonly phase: "signed_in" };

export type LoginStates = Readonly<Record<LoginProvider, LoginState>>;

const STATUS_POLL_MS = 2_000;
const IDLE: LoginState = { phase: "idle" };

function idleStates(): LoginStates {
  return Object.fromEntries(LOGIN_PROVIDERS.map((provider) => [provider, IDLE])) as LoginStates;
}

/* 승인하러 브라우저에 다녀오거나 공급자 탭을 다시 열어도 코드가 사라지지 않도록 상태는 번들에 둔다.
   폴링은 코드의 유효 시간이 끝나면 멈추므로 화면이 없어도 무한히 돌지 않는다. 공급자마다 독립이다. */
let states: LoginStates = idleStates();
const generations = new Map<LoginProvider, number>();
const pollTimers = new Map<LoginProvider, ReturnType<typeof setTimeout>>();
const listeners = new Set<() => void>();

function setState(provider: LoginProvider, next: LoginState): void {
  states = { ...states, [provider]: next };
  for (const listener of listeners) listener();
}

function generation(provider: LoginProvider): number {
  return generations.get(provider) ?? 0;
}

function bump(provider: LoginProvider): number {
  const next = generation(provider) + 1;
  generations.set(provider, next);
  return next;
}

function stopPolling(provider: LoginProvider): void {
  const timer = pollTimers.get(provider);
  if (timer !== undefined) clearTimeout(timer);
  pollTimers.delete(provider);
}

export function subscribeLogins(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** 공급자별 상태의 스냅숏. 바뀔 때만 새 객체다(useStoreSnapshot). */
export function getLoginStates(): LoginStates {
  return states;
}

/** 공급자가 준 링크는 https일 때만 연다(그 외 스킴은 열지 않는다). */
export function safeExternalUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    return new URL(value).protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

/** 새 탭(브라우저) 또는 시스템 브라우저(Desktop)로 연다. */
export function openExternal(url: string): void {
  const safe = safeExternalUrl(url);
  if (safe === null) return;
  const slotOpen = getScreenSlots()?.shell.openExternal;
  if (slotOpen) {
    slotOpen(safe);
    return;
  }
  window.open(safe, "_blank", "noopener,noreferrer");
}

function schedulePoll(api: ClientApiCapability, provider: LoginProvider, captured: number): void {
  stopPolling(provider);
  pollTimers.set(provider, setTimeout(() => { void poll(api, provider, captured); }, STATUS_POLL_MS));
}

async function poll(api: ClientApiCapability, provider: LoginProvider, captured: number): Promise<void> {
  pollTimers.delete(provider);
  const current = states[provider];
  if (captured !== generation(provider) || current.phase !== "pending") return;
  let status: LoginStatus | null = null;
  let missing = false;
  try {
    const response = await api.fetch(`quota/${provider}/status?loginId=${encodeURIComponent(current.loginId)}`);
    if (response.ok) status = await response.json() as LoginStatus;
    else missing = response.status === 404;
  } catch (error) {
    // 호스트 포트는 404도 거절한다. 일시적인 끊김만 다음 차례에 다시 읽는다.
    missing = (error as { status?: unknown } | null)?.status === 404;
  }
  if (captured !== generation(provider)) return;
  // 서버가 이 로그인을 모른다(Console 재시작 등) — 이어서 기다릴 대상이 없다.
  const fail = (reason: LoginFailure) => setState(provider, { phase: "failed", reason, ...carried(current) });
  if (missing) { fail("failed"); return; }
  if (status === null || status.state === "pending") {
    if (Date.now() >= current.expiresAt) { fail("expired"); return; }
    schedulePoll(api, provider, captured);
    return;
  }
  switch (status.state) {
    case "signed_in":
      if (provider !== "antigravity" && current.intent) {
        // 이미 로그인한 행이 있어도 새 연결의 목록을 읽는다. 공급자 화면을 닫아도 완료된다.
        setState(provider, IDLE);
        void refreshAccountSummary(api);
        return;
      }
      if (provider !== "codex") refreshAfterCliChange(api);
      setState(provider, { phase: "signed_in" });
      return;
    case "cancelled":
      setState(provider, IDLE);
      return;
    case "denied":
    case "expired":
      fail(status.state);
      return;
    default:
      fail(status.code === "duplicate_account" || status.code === "account_mismatch" ? status.code : "failed");
  }
}

/** 다시 시도할 때 같은 계정과 같은 방식을 쓴다. */
function carried({ intent, method }: { readonly intent?: CodexLoginIntent; readonly method?: LoginMethod }) {
  return { ...(intent ? { intent } : {}), ...(method ? { method } : {}) };
}

/** Claude는 늘 코드를 받는다. 나머지는 Console이 다른 컴퓨터에 있을 때만 코드로 시작한다. */
function defaultMethod(provider: LoginProvider): LoginMethod | undefined {
  const path = getActiveServer()?.connection.accessPath;
  return provider !== "claude" && path !== undefined && path !== "loopback" ? "code" : undefined;
}

/** 로그인을 시작한다. 서버에 이미 진행 중인 로그인이 있으면 같은 코드를 돌려받는다. */
export async function startLogin(api: ClientApiCapability, provider: LoginProvider, intent?: CodexLoginIntent, method = defaultMethod(provider)): Promise<void> {
  const current = states[provider];
  if (current.phase === "starting" || current.phase === "pending") return;
  stopPolling(provider);
  const captured = bump(provider);
  setState(provider, { phase: "starting" });
  try {
    const response = await api.fetch(`quota/${provider}/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(provider !== "antigravity" && intent && intent.mode !== "primary" ? intent : {}),
        ...(method ? { method } : {}),
      }),
    });
    if (!response.ok) throw new Error("start_failed");
    const started = await response.json() as LoginStart;
    const complete = safeExternalUrl(started.verificationUriComplete);
    // agy가 호스트의 브라우저를 직접 연다. 사용자가 열 링크나 전송할 코드는 없다.
    const url = provider === "antigravity" && started.verificationUri === "" ? "" : complete ?? safeExternalUrl(started.verificationUri);
    if (captured !== generation(provider)) return;
    if (url === null || !started.loginId || typeof started.loginId !== "string" || typeof started.userCode !== "string"
      || !Number.isFinite(started.expiresAt) || started.expiresAt <= Date.now()) throw new Error("invalid_start");
    setState(provider, {
      phase: "pending", loginId: started.loginId, userCode: started.userCode,
      // 원격 리스너는 요청에 없어도 코드로 시작한다. 받은 답이 실제 방식이다.
      ...carried({ intent, method: provider !== "claude" && (started.userCode || (provider === "antigravity" && url)) ? "code" : undefined }),
      ...(started.pasteSupported === false ? { pasteSupported: false } : {}),
      codeInUrl: complete !== null, url, expiresAt: started.expiresAt,
    });
    schedulePoll(api, provider, captured);
  } catch (cause) {
    if (captured !== generation(provider)) return;
    const failure = cause as { status?: unknown; body?: { error?: unknown } } | null;
    // 로그인 확인을 볼 수 없는 연결에서는 이미 로그인한 agy에도 단추가 설 수 있다.
    if (provider === "antigravity" && failure?.body?.error === "status_changed") {
      refreshAfterCliChange(api);
      setState(provider, { phase: "signed_in" });
      return;
    }
    // 코드 방식을 모르는 이전 Console은 요청을 거절한다.
    const outdated = provider !== "claude" && (failure?.body?.error === "local_only" || (method === "code" && failure?.status === 400));
    setState(provider, { phase: "failed", reason: outdated ? "console_outdated" : "failed", ...carried({ intent, method }) });
  }
}

/** Console 컴퓨터로 돌아오는 로그인을 그만두고, 어느 컴퓨터의 브라우저로도 끝낼 수 있는 방식으로 다시 시작한다. */
export async function startCodeLogin(api: ClientApiCapability, provider: LoginProvider): Promise<void> {
  const current = states[provider];
  if (current.phase !== "pending" && current.phase !== "failed") return;
  const cancelled = cancelLogin(api, provider);
  const captured = generation(provider);
  // 서버가 이전 로그인을 끝낸 뒤에 시작해야 한다.
  setState(provider, { phase: "starting" });
  await cancelled;
  if (captured !== generation(provider)) return;
  setState(provider, IDLE);
  await startLogin(api, provider, current.intent, "code");
}

/** 붙여 넣을 코드를 기다리는 로그인인가. Codex의 코드는 거꾸로 로그인 페이지에 입력한다. */
export function acceptsPaste(provider: LoginProvider, login: LoginState): boolean {
  return login.phase === "pending" && (provider === "claude" ? login.pasteSupported !== false : provider === "antigravity" && login.url !== "");
}

/** 코드 전달의 결과. `invalid`는 서버가 코드 모양을 거절한 것(400 invalid_code)이다. */
export type LoginCodeResult = "accepted" | "invalid" | "failed";

/** 승인 페이지에서 받은 코드를 진행 중인 로그인에 전한다. 받아들여져도 승인 확인은 계속 서버가 한다. */
export async function submitLoginCode(api: ClientApiCapability, provider: LoginProvider, code: string): Promise<LoginCodeResult> {
  const current = states[provider];
  if (current.phase !== "pending" || !acceptsPaste(provider, current)) return "failed";
  try {
    const response = await api.fetch(`quota/${provider}/paste`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ loginId: current.loginId, code: code.trim() }),
    });
    drainResponse(response);
    return response.ok ? "accepted" : response.status === 400 ? "invalid" : "failed";
  } catch (error) {
    // 호스트 포트는 비정상 응답을 ApiError로 거절한다 — 공개된 상태 코드만 읽는다.
    return (error as { status?: unknown } | null)?.status === 400 ? "invalid" : "failed";
  }
}

/** 진행 중인 로그인을 그만두고 처음 카드로 돌아간다. */
export async function cancelLogin(api: ClientApiCapability, provider: LoginProvider): Promise<void> {
  const current = states[provider];
  stopPolling(provider);
  bump(provider);
  setState(provider, IDLE);
  if (current.phase !== "pending") return;
  await api.fetch(`quota/${provider}/cancel`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ loginId: current.loginId }),
  }).then(drainResponse, () => undefined);
}

/** 실패 안내나 완료 표시를 걷고 처음 카드로 돌아간다. */
export function resetLogin(provider: LoginProvider): void {
  if (states[provider].phase === "idle") return;
  stopPolling(provider);
  bump(provider);
  setState(provider, IDLE);
}

/** 플러그인이 내려갈 때 폴링을 멈춘다. 서버의 로그인은 그대로 둔다(유효 시간이 지나면 서버가 정리한다). */
export function disposeLogins(): void {
  for (const provider of LOGIN_PROVIDERS) {
    stopPolling(provider);
    bump(provider);
  }
  states = idleStates();
}

registerConnectionSwitchReset("quota:provider-login", () => {
  disposeLogins();
  for (const listener of listeners) listener();
});
