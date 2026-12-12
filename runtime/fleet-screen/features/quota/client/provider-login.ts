import type { CodexLoginIntent, LoginStart, LoginStatus } from "@fleet-console/protocol/features/ai-gateway/shared/oauth";
import type { QuotaSummaryDto } from "@fleet-console/protocol/features/ai-gateway/shared/quota";
import type { ClientApiCapability } from "@fleet-console/protocol/foundation/infra/src/http/client-ports";

import { LOGIN_PROVIDERS, type LoginProvider } from "@fleet-console/protocol/features/quota/shared/provider-order";
import { getScreenSlots } from "../../../core/client/src/runtime/screen-runtime.js";
import { registerConnectionSwitchReset } from "../../../core/client/src/runtime/store-classification.js";
import { getAntigravityRevision, getQuotaApi, publishQuotaSummary, reconcileSummaryWithAntigravity, refreshAccountSummary } from "./summary-store.js";

/** 로그인이 멈춘 이유. 「취소」는 실패가 아니라 처음 카드로 돌아가는 것이라 여기에 없다. */
export type LoginFailure = "denied" | "expired" | "failed" | NonNullable<LoginStatus["code"]>;

/**
 * 공급자 로그인 카드의 클라이언트 상태. 진행 중 코드·링크는 DTO가 아니라 여기에만 있다.
 * 폴링은 서버가 하고, 이 상태는 서버의 로그인 상태를 읽어 옮길 뿐이다.
 */
export type LoginState =
  | { readonly phase: "idle" }
  /** Claude만: 연결 동의를 켜고 CLI의 기본 로그인을 찾는 중. 없으면 곧 `starting`으로 이어진다. */
  | { readonly phase: "finding" }
  | { readonly phase: "starting" }
  | {
    readonly phase: "pending";
    readonly intent?: CodexLoginIntent;
    readonly loginId: string;
    /** 입력하거나 확인할 코드. 코드가 없는 흐름은 빈 문자열이다. */
    readonly userCode: string;
    /** 링크에 코드가 이미 실려 있으면 확인만, 아니면 페이지에서 입력한다. */
    readonly codeInUrl: boolean;
    readonly url: string;
    readonly expiresAt: number;
  }
  | { readonly phase: "failed"; readonly reason: LoginFailure; readonly intent?: CodexLoginIntent }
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
let switchGeneration = 0;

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

/** 새 탭(브라우저) 또는 시스템 브라우저(Desktop·Mobile)로 연다. */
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
  } catch {
    // 일시적인 끊김은 다음 차례에 다시 읽는다.
  }
  if (captured !== generation(provider)) return;
  // 서버가 이 로그인을 모른다(Console 재시작 등) — 이어서 기다릴 대상이 없다.
  const fail = (reason: LoginFailure) => setState(provider, { phase: "failed", reason, ...(current.intent ? { intent: current.intent } : {}) });
  if (missing) { fail("failed"); return; }
  if (status === null || status.state === "pending") {
    if (Date.now() >= current.expiresAt) { fail("expired"); return; }
    schedulePoll(api, provider, captured);
    return;
  }
  switch (status.state) {
    case "signed_in":
      if (provider === "codex" && current.intent) {
        // 이미 로그인한 행이 있어도 새 연결의 목록을 읽는다. 공급자 화면을 닫아도 완료된다.
        setState(provider, IDLE);
        void refreshAccountSummary(api);
        return;
      }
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

/** 로그인을 시작한다. 서버에 이미 진행 중인 로그인이 있으면 같은 코드를 돌려받는다. */
export async function startLogin(api: ClientApiCapability, provider: LoginProvider, intent?: CodexLoginIntent): Promise<void> {
  const current = states[provider];
  if (current.phase === "starting" || current.phase === "pending") return;
  stopPolling(provider);
  const captured = bump(provider);
  setState(provider, { phase: "starting" });
  try {
    const response = await api.fetch(`quota/${provider}/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: provider === "codex" && intent ? JSON.stringify(intent) : "{}",
    });
    if (!response.ok) throw new Error("start_failed");
    const started = await response.json() as LoginStart;
    const complete = safeExternalUrl(started.verificationUriComplete);
    const url = complete ?? safeExternalUrl(started.verificationUri);
    if (captured !== generation(provider)) return;
    if (url === null || typeof started.loginId !== "string" || typeof started.userCode !== "string") throw new Error("invalid_start");
    setState(provider, {
      phase: "pending", loginId: started.loginId, userCode: started.userCode,
      ...(intent ? { intent } : {}),
      codeInUrl: complete !== null, url, expiresAt: started.expiresAt,
    });
    schedulePoll(api, provider, captured);
  } catch {
    if (captured === generation(provider)) setState(provider, { phase: "failed", reason: "failed", ...(intent ? { intent } : {}) });
  }
}

const NEEDS_LOGIN = new Set<string>(["not_connected", "signed_out", "expired"]);

/**
 * Claude 로그인 단추. 연결 동의를 켜 CLI의 기본 로그인(터미널 claude와 같은 것)을 먼저 찾고, 있으면 그대로 연결돼
 * 사용량이 보인다. 없을 때만 로그인 카드가 열린다(`startLogin`). 이 상태는 번들에 있으므로 사령관 채팅의 상태 줄처럼
 * 패널 밖에서 불러도 패널이 열릴 때 같은 카드가 선다.
 */
export async function beginClaudeLogin(api: ClientApiCapability): Promise<void> {
  const current = states.claude;
  if (current.phase === "finding" || current.phase === "starting" || current.phase === "pending") return;
  stopPolling("claude");
  const captured = bump("claude");
  const agyRevision = getAntigravityRevision();
  setState("claude", { phase: "finding" });
  try {
    const response = await api.fetch("quota/connect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: "claude", connected: true }),
    });
    if (!response.ok) throw new Error("connect_failed");
    const summary = await response.json() as QuotaSummaryDto;
    if (captured !== generation("claude")) return;
    // 패널이 같은 요약을 그린다 — 찾은 결과가 카드가 사라지기 전에 먼저 선다.
    publishQuotaSummary(reconcileSummaryWithAntigravity(summary, agyRevision), Date.now());
    setState("claude", IDLE);
    if (NEEDS_LOGIN.has(summary.providers.claude?.status ?? "")) await startLogin(api, "claude");
  } catch {
    if (captured === generation("claude")) setState("claude", { phase: "failed", reason: "failed" });
  }
}

/** 코드 전달의 결과. `invalid`는 서버가 코드 모양을 거절한 것(400 invalid_code)이다. */
export type LoginCodeResult = "accepted" | "invalid" | "failed";

/** 승인 페이지에서 받은 코드를 진행 중인 로그인에 전한다. 받아들여져도 승인 확인은 계속 서버가 한다. */
export async function submitLoginCode(api: ClientApiCapability, provider: LoginProvider, code: string): Promise<LoginCodeResult> {
  const current = states[provider];
  if (current.phase !== "pending") return "failed";
  try {
    const response = await api.fetch(`quota/${provider}/paste`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ loginId: current.loginId, code: code.trim() }),
    });
    return response.ok ? "accepted" : response.status === 400 ? "invalid" : "failed";
  } catch (error) {
    // 호스트 포트는 비정상 응답을 ApiError로 거절한다 — 공개된 상태 코드만 읽는다.
    return (error as { status?: unknown } | null)?.status === 400 ? "invalid" : "failed";
  }
}

/** 진행 중인 로그인을 그만두고 처음 카드로 돌아간다. */
export function cancelLogin(api: ClientApiCapability, provider: LoginProvider): void {
  const current = states[provider];
  stopPolling(provider);
  bump(provider);
  setState(provider, IDLE);
  if (current.phase !== "pending") return;
  void api.fetch(`quota/${provider}/cancel`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ loginId: current.loginId }),
  }).catch(() => undefined);
}

/** 실패 안내나 완료 표시를 걷고 처음 카드로 돌아간다. */
export function resetLogin(provider: LoginProvider): void {
  if (states[provider].phase === "idle") return;
  stopPolling(provider);
  bump(provider);
  setState(provider, IDLE);
}

/** Claude의 사용량 연결 동의를 거둔다(터미널 claude 로그인은 유지). */
export async function disconnectQuotaProvider(
  provider: "claude",
  explicitApi?: ClientApiCapability,
): Promise<boolean> {
  const capability = explicitApi ?? getQuotaApi();
  if (capability === null) return false;
  const startGeneration = switchGeneration;
  const agyRevision = getAntigravityRevision();
  try {
    const response = await capability.fetch("quota/connect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider, connected: false }),
    });
    if (!response.ok || startGeneration !== switchGeneration) return false;
    const summary = await response.json() as QuotaSummaryDto;
    if (startGeneration !== switchGeneration) return false;
    publishQuotaSummary(reconcileSummaryWithAntigravity(summary, agyRevision), Date.now());
    return true;
  } catch {
    return false;
  }
}

/** Console에 저장된 OAuth 공급자(Codex) 자격을 로그아웃한다. */
export async function logoutQuotaProvider(
  provider: Exclude<LoginProvider, "claude">,
  explicitApi?: ClientApiCapability,
): Promise<boolean> {
  const capability = explicitApi ?? getQuotaApi();
  if (capability === null) return false;
  resetLogin(provider);
  const startGeneration = switchGeneration;
  const agyRevision = getAntigravityRevision();
  try {
    const response = await capability.fetch(`quota/${provider}/logout`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    if (!response.ok || startGeneration !== switchGeneration) return false;
    const summary = await response.json() as QuotaSummaryDto;
    if (startGeneration !== switchGeneration) return false;
    publishQuotaSummary(reconcileSummaryWithAntigravity(summary, agyRevision), Date.now());
    return true;
  } catch {
    return false;
  }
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
  switchGeneration += 1;
  disposeLogins();
  for (const listener of listeners) listener();
});
