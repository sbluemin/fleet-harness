import type { ClientApiCapability } from "@fleet-console/protocol/foundation/infra/src/http/client-ports";

import type { ProviderDto, ProviderStatus, QuotaSummaryDto, QuotaWindow } from "@fleet-console/protocol/features/models/shared/quota";
import type { ProviderId } from "@fleet-console/protocol/features/quota/shared/provider-order";
import { MODEL_ROSTER_CHANGED_CHANNEL } from "@fleet-console/protocol/features/models/shared/models";
import { CLI_AUTH_CHANGED_CHANNEL, type CliAuthProvider } from "@fleet-console/protocol/features/models/shared/oauth";
import { subscribeConsoleChannel, subscribeConsoleReconnect } from "../../../core/client/src/integration/objective-records-sse.js";
import { isServerBootAuthorized } from "../../../core/client/src/runtime/server-boot.js";
import { getActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import { registerConnectionSwitchReset } from "../../../core/client/src/runtime/store-classification.js";

/**
 * 사용 한도 요약의 공유 원천 — 팝업 패널과 도구모음 요약이 같은 한 장을 읽는다.
 *
 * 폴링의 주인은 하나다. 팝업이 열려 있으면 팝업 패널이 자기 주기(60초, 화면이 보일 때)로 읽고 그 결과를
 * 여기에 싣는다. 팝업이 닫혀 있고 요약이 서 있을 때만 요약이 같은 주기로 읽는다 — 둘이 동시에 폴링하지 않는다.
 * 요청은 모델 호스트가 single-flight로 묶고 5분 캐시로 답하므로, 겹친 한 번도 upstream을 두 번 부르지 않는다.
 */

const POLL_MS = 60_000;

export interface AntigravityRefreshState {
  readonly inFlight: boolean;
}

export interface QuotaSummarySnapshot {
  readonly data: QuotaSummaryDto | null;
  /** 마지막으로 읽은 시각(ms). 0이면 아직 읽지 않았다. */
  readonly checkedAt: number;
}

type SummaryResponse = QuotaSummaryDto & { readonly revalidating?: boolean };

const VALID_PROVIDER_STATUSES: ReadonlySet<string> = new Set<ProviderStatus>([
  "ok",
  "not_connected",
  "signed_out",
  "expired",
  "no_subscription",
  "stale",
  "error",
]);

const IDLE_ANTIGRAVITY: AntigravityRefreshState = { inFlight: false };

let snapshot: QuotaSummarySnapshot = { data: null, checkedAt: 0 };
let antigravityState: AntigravityRefreshState = IDLE_ANTIGRAVITY;
const listeners = new Set<() => void>();
let api: ClientApiCapability | null = null;
let panelHolds = 0;
let summaryHolds = 0;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let inFlight = false;
let switchGeneration = 0;
// 요약 요청이 시작될 때 읽는 로컬 순서. 서버 시각이나 프로세스별 순번과 비교하지 않는다.
let summarySeq = 0;
let invalidatedAt = 0;
const awaitingBaseline = new Set<"claude" | "codex">();
let antigravityLatest: { readonly seq: number; readonly dto: ProviderDto } | null = null;

function emit(next: QuotaSummarySnapshot): void {
  snapshot = next;
  for (const listener of listeners) listener();
}

function emitAntigravity(next: AntigravityRefreshState): void {
  antigravityState = next;
  for (const listener of listeners) listener();
}

/** 화면용 DTO만 거른다. 수동 갱신과 캐시 병합은 공급자의 원본 창을 유지한다. */
export function providerDtoOf(
  data: QuotaSummaryDto | null | undefined,
  id: ProviderId,
): ProviderDto | undefined {
  const provider = data?.providers?.[id];
  if (id !== "antigravity" || !provider?.windows) return provider;
  const windows = provider.windows.filter((window) => {
    if (window.scope?.startsWith("pool:")) return window.scope !== "pool:claude-and-gpt-models";
    // 단일 그룹 응답에는 풀 scope가 없고, 그룹 이름이 라벨에만 남는다.
    return !/^Claude and GPT models(?:$| - )/i.test(window.label ?? "");
  });
  return windows.length === provider.windows.length ? provider : { ...provider, windows };
}

function withAntigravityDto(data: QuotaSummaryDto, dto: ProviderDto): QuotaSummaryDto {
  return { ...data, providers: { ...data.providers, antigravity: dto } };
}

function isValidProviderDto(value: unknown): value is ProviderDto {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const status = (value as { readonly status?: unknown }).status;
  return typeof status === "string" && VALID_PROVIDER_STATUSES.has(status);
}

function liveCachedWindows(previous: ProviderDto | undefined, now: number): readonly QuotaWindow[] | null {
  if (previous?.windows === undefined || previous.windows.length === 0) return null;
  const remaining = previous.windows.filter((window) => window.resetsAt === undefined || window.resetsAt > now);
  return remaining.length > 0 ? remaining : null;
}

/**
 * 수동 새로고침이 실패해도(전송 실패 또는 창 없는 오류 DTO) 직전 캐시의 아직 만료되지 않은
 * 창을 `status: "stale"`로 보존한다. 모든 창이 만료됐거나 인증/구독 종결 상태이면 캐시를 버린다.
 */
export function mergeAntigravityDto(
  previous: ProviderDto | undefined,
  incoming: ProviderDto | undefined,
  now = Date.now(),
): ProviderDto {
  if (
    incoming?.status === "signed_out"
    || incoming?.status === "not_connected"
    || incoming?.status === "expired"
    || incoming?.status === "no_subscription"
  ) {
    return incoming;
  }
  const message = incoming?.message;
  if (incoming === undefined || (incoming.status === "error" && incoming.windows === undefined && incoming.fetchedAt === undefined)) {
    const remaining = liveCachedWindows(previous, now);
    if (remaining !== null && previous !== undefined) {
      return {
        ...previous,
        windows: remaining,
        status: "stale",
        ...(message !== undefined ? { message } : {}),
      };
    }
    return { status: "error", ...(message !== undefined ? { message } : {}) };
  }
  return incoming;
}

export function getAntigravityRevision(): number {
  return summarySeq;
}

/**
 * 수동 새로고침이 끝난 뒤 늦게 도착한 `GET quota/summary`가 최신 Antigravity 값을
 * 덮어쓰지 않도록 조정한다. 구버전 서버가 `antigravity` 필드를 생략한 경우도 보존한다.
 */
export function reconcileSummaryWithAntigravity(
  incoming: QuotaSummaryDto,
  startedAtRevision: number,
): QuotaSummaryDto | null {
  // 이전 연결의 응답은 첫 목록이나 새 확인 시각으로도 게시하지 않는다.
  if (startedAtRevision < invalidatedAt) return null;
  const current = snapshot.data;
  // 재기동하면 revision과 snapshotSeq가 모두 작아질 수 있다. 재연결 후 첫 목록부터 다시 비교한다.
  for (const provider of ["claude", "codex"] as const) {
    const key = `${provider}Accounts` as const;
    const previous = awaitingBaseline.has(provider) ? undefined : current?.[key];
    const next = incoming[key];
    if (next) awaitingBaseline.delete(provider);
    if (current && previous && (!next || next.revision < previous.revision
      || (next.revision === previous.revision && (next.snapshotSeq ?? 0) < (previous.snapshotSeq ?? 0)))) {
      incoming = { ...incoming, [key]: previous, providers: { ...incoming.providers, [provider]: current.providers[provider] } };
    }
  }
  if (antigravityLatest === null) return incoming;
  if (startedAtRevision < antigravityLatest.seq) {
    return withAntigravityDto(incoming, antigravityLatest.dto);
  }
  if (incoming.providers.antigravity === undefined) {
    return withAntigravityDto(incoming, antigravityLatest.dto);
  }
  antigravityLatest = null;
  return incoming;
}

registerConnectionSwitchReset("quota:summary", () => {
  switchGeneration += 1;
  awaitingBaseline.clear();
  inFlight = false;
  antigravityLatest = null;
  antigravityState = IDLE_ANTIGRAVITY;
  emit({ data: null, checkedAt: 0 });
});

export function quotaServerGeneration(): number {
  return switchGeneration;
}

export function getQuotaSummarySnapshot(): QuotaSummarySnapshot {
  return snapshot;
}

export function getAntigravityRefreshState(): AntigravityRefreshState {
  return antigravityState;
}

export function subscribeQuotaSummary(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** 플러그인 설치가 API 능력을 건넨다. 도구모음 항목의 render()는 문맥을 받지 않기 때문이다. */
export function connectQuotaSummaryApi(next: ClientApiCapability): () => void {
  api = next;
  emitApi();
  // 전환 reset 뒤 언마운트되지 않는 요약이 60초 폴링을 기다리지 않게 재연결 알림에서 바로 읽는다.
  const offReconnect = subscribeConsoleReconnect(() => {
    if (api !== next) return;
    invalidatePendingReads();
    awaitingBaseline.add("claude");
    awaitingBaseline.add("codex");
    if (panelHolds) void refreshAccountSummary(next, false);
    else if (summaryHolds) void readSummary();
  });
  const offRoster = subscribeConsoleChannel(MODEL_ROSTER_CHANGED_CHANNEL, () => {
    if (api === next && (summaryHolds || panelHolds)) void refreshAccountSummary(next);
  });
  const offAuth = subscribeConsoleChannel(CLI_AUTH_CHANGED_CHANNEL, () => {
    if (api === next) refreshAfterCliChange(next);
  });
  return () => {
    offAuth();
    offRoster();
    offReconnect();
    if (api !== next) return;
    api = null;
    emitApi();
  };
}

const apiListeners = new Set<() => void>();

function emitApi(): void {
  for (const listener of apiListeners) listener();
}

/** 팝업 패널이 쓸 API 능력 — 설치 전이나 해제 뒤에는 null이다. */
export function getQuotaApi(): ClientApiCapability | null {
  return api;
}

export function subscribeQuotaApi(listener: () => void): () => void {
  apiListeners.add(listener);
  return () => { apiListeners.delete(listener); };
}

/** 팝업 패널이 화면에 선 그대로를 싣는다. */
export function publishQuotaSummary(data: QuotaSummaryDto | null, checkedAt: number): void {
  if (!data || typeof data !== "object" || !data.providers || typeof data.providers !== "object") return;
  if (snapshot.data === data && snapshot.checkedAt === checkedAt) return;
  emit({ ...snapshot, data, checkedAt });
}

/** 팝업 패널이 서 있는 동안 쥔다. 놓으면 요약이 폴링을 이어받는다. */
export function holdQuotaPanel(): () => void {
  panelHolds += 1;
  syncPolling();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    panelHolds -= 1;
    syncPolling();
  };
}

/** 도구모음 요약이 서 있는 동안 쥔다. 처음 쥐거나 값이 한 주기보다 오래됐으면 곧바로 한 번 읽는다. */
export function holdQuotaSummary(): () => void {
  summaryHolds += 1;
  syncPolling();
  if (panelHolds === 0 && Date.now() - snapshot.checkedAt >= POLL_MS) void readSummary();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    summaryHolds -= 1;
    syncPolling();
  };
}

function syncPolling(): void {
  const wanted = summaryHolds > 0 && panelHolds === 0;
  if (wanted && pollTimer === null) {
    pollTimer = setInterval(() => {
      if (document.visibilityState === "visible") void readSummary();
    }, POLL_MS);
  } else if (!wanted && pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

/**
 * Antigravity 즉시 새로고침(수동).
 * 사용자가 팝업 우측 상단 새로고침 버튼(`summary?force=1`과 병행)으로
 * Antigravity 새로고침 버튼을 눌렀을 때만 호출하며, 초기 표시·60초 자동 폴링·`stale=1` 재검증·
 * 로그인 후 단일 공급자 갱신·도구모음 요약 폴링에서는 부르지 않는다. 호스트가 15분마다 자동으로 읽은 값은
 * 평소의 `GET quota/summary` 폴링으로 들어오고, 이 POST는 호스트에서 그 자동 조회와 같은
 * single-flight 조회를 지난다.
 */
export async function refreshAntigravityQuota(explicitApi?: ClientApiCapability): Promise<void> {
  const capability = explicitApi ?? api;
  const originStore = getActiveServer();
  if (capability === null || antigravityState.inFlight) return;
  if (originStore !== null && !isServerBootAuthorized(originStore)) return;
  const capturedGeneration = switchGeneration;
  const revision = invalidatedAt;
  emitAntigravity({ inFlight: true });
  try {
    const response = await capability.fetch("quota/antigravity/refresh", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    if (capturedGeneration !== switchGeneration || revision !== invalidatedAt || originStore !== getActiveServer()) return;
    if (!response.ok) throw new Error("antigravity_refresh_failed");
    const raw = await response.json() as unknown;
    if (capturedGeneration !== switchGeneration || revision !== invalidatedAt || originStore !== getActiveServer()) return;
    if (!isValidProviderDto(raw)) throw new Error("antigravity_invalid_dto");
    const previous = snapshot.data?.providers.antigravity;
    const nextDto = mergeAntigravityDto(previous, raw);
    summarySeq += 1;
    antigravityLatest = { seq: summarySeq, dto: nextDto };
    const nextData = snapshot.data !== null ? withAntigravityDto(snapshot.data, nextDto) : snapshot.data;
    antigravityState = IDLE_ANTIGRAVITY;
    emit({ ...snapshot, data: nextData });
  } catch {
    if (capturedGeneration !== switchGeneration || revision !== invalidatedAt || originStore !== getActiveServer()) return;
    const previous = snapshot.data?.providers.antigravity;
    const fallbackDto = mergeAntigravityDto(previous, undefined);
    summarySeq += 1;
    antigravityLatest = { seq: summarySeq, dto: fallbackDto };
    const nextData = snapshot.data !== null ? withAntigravityDto(snapshot.data, fallbackDto) : snapshot.data;
    antigravityState = IDLE_ANTIGRAVITY;
    emit({ ...snapshot, data: nextData });
  }
}

/** 연결이나 CLI 계정이 바뀌면 이전 GET과 수동 조회의 늦은 응답을 모두 버린다. */
function invalidatePendingReads(): void {
  invalidatedAt = ++summarySeq;
  inFlight = false;
  antigravityLatest = null;
  emitAntigravity(IDLE_ANTIGRAVITY);
}

export function refreshAfterCliChange(
  capability: ClientApiCapability,
  cleared?: { provider: CliAuthProvider; status: "signed_out" | "not_connected"; accountId: string | null },
): void {
  invalidatePendingReads();
  // 새 요약을 받지 못하더라도 로그아웃·조회 철회가 확인된 계정의 사용량을 계속 보이면 안 된다.
  const data = snapshot.data;
  if (data && cleared) {
    const accounts = data.claudeAccounts;
    const quota = { status: cleared.status };
    const providers = cleared.provider === "claude" && accounts?.selectedId !== cleared.accountId
      ? data.providers : { ...data.providers, [cleared.provider]: quota };
    const next = cleared.provider === "claude" && accounts && cleared.accountId
      ? { ...data, providers, claudeAccounts: { ...accounts, rows: accounts.rows.map((row) =>
          row.id === cleared.accountId ? { ...row, quota, refreshing: false } : row) } }
      : { ...data, providers };
    emit({ ...snapshot, data: next });
  }
  void refreshAccountSummary(capability, false);
}

/** 계정 변경 알림은 패널이 열려 있어도 공유 저장소에 바로 반영한다. */
export async function refreshAccountSummary(capability: ClientApiCapability, stale = true): Promise<void> {
  const origin = getActiveServer();
  if (origin !== null && !isServerBootAuthorized(origin)) return;
  const generation = switchGeneration;
  const agyRevision = getAntigravityRevision();
  try {
    const response = await capability.fetch(stale ? "quota/summary?stale=1" : "quota/summary");
    if (!response.ok) return;
    const data = await response.json() as SummaryResponse;
    if (generation !== switchGeneration || origin !== getActiveServer() || !data?.providers) return;
    const reconciled = reconcileSummaryWithAntigravity(data, agyRevision);
    if (!reconciled) return;
    publishQuotaSummary(reconciled, data.revalidating ? snapshot.checkedAt : Date.now());
    if (stale && data.revalidating) await refreshAccountSummary(capability, false);
  } catch {
    // 일시적인 조회 실패는 기존 폴링으로 복구한다.
  }
}

async function readSummary(): Promise<void> {
  const capability = api;
  const originStore = getActiveServer();
  if (capability === null || inFlight || panelHolds > 0) return;
  if (originStore !== null && !isServerBootAuthorized(originStore)) return;
  const capturedGeneration = switchGeneration;
  const startedAtRevision = summarySeq;
  inFlight = true;
  let revalidating = false;
  try {
    // 그릴 것이 없을 때만 만료된 캐시라도 먼저 받는다 — 패널의 첫 읽기와 같은 규칙.
    const response = await capability.fetch(snapshot.data === null ? "quota/summary?stale=1" : "quota/summary");
    if (!response.ok || capturedGeneration !== switchGeneration || originStore !== getActiveServer()) return;
    const result = await response.json() as SummaryResponse;
    if (!result || typeof result !== "object" || !result.providers || typeof result.providers !== "object") return;
    // 그사이 패널이 열렸거나 서버가 바뀌었으면 늦게 온 답을 버린다.
    if (panelHolds > 0 || capturedGeneration !== switchGeneration || originStore !== getActiveServer()) return;
    const reconciled = reconcileSummaryWithAntigravity(result, startedAtRevision);
    if (!reconciled) return;
    revalidating = result.revalidating === true;
    publishQuotaSummary(reconciled, revalidating ? snapshot.checkedAt : Date.now());
  } catch {
    // 요약은 곁눈의 신호다 — 실패는 다음 주기가 다시 묻는다. 오류 안내는 패널의 몫이다.
  } finally {
    if (capturedGeneration === switchGeneration && startedAtRevision >= invalidatedAt) inFlight = false;
  }
  // 만료된 캐시를 받았으면 모델 호스트가 뒤에서 갱신 중이다 — 곧바로 다시 물어 그 single-flight에 합류한다(패널과 같은 규칙).
  if (revalidating && capturedGeneration === switchGeneration && originStore === getActiveServer()) void readSummary();
}
