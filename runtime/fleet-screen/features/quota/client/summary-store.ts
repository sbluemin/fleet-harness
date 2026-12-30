import { useCallback, useSyncExternalStore } from "react";

import type { ProviderDto, ProviderStatus, QuotaSummaryDto, QuotaWindow } from "@fleet-console/protocol/features/models/shared/quota";
import type { ProviderId } from "@fleet-console/protocol/features/quota/shared/provider-order";
import { MODEL_ROSTER_CHANGED_CHANNEL } from "@fleet-console/protocol/features/models/shared/models";
import { CLI_AUTH_CHANGED_CHANNEL, type CliAuthProvider } from "@fleet-console/protocol/features/models/shared/oauth";
import { apiOfServer } from "../../../core/client/src/integration/http-capabilities.js";
import { subscribeLiveConsoleChannel, subscribeLiveConsoleReconnect } from "../../../core/client/src/integration/objective-records-sse.js";
import { useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import { isServerBootAuthorized } from "../../../core/client/src/runtime/server-boot.js";
import { createServerBucket } from "../../../core/client/src/runtime/server-bucket.js";
import { NoActiveConnectionError, type ServerStore } from "../../../core/client/src/runtime/server-store.js";

/**
 * 사용 한도 요약의 공유 원천 — 팝업 패널과 도구모음 요약이 같은 한 장을 읽는다. 계정은 머신마다 다르므로 머신마다 한 장이고,
 * 한 번 읽은 머신으로 돌아오면 지난 값을 곧바로 보인다.
 *
 * 폴링의 주인은 머신마다 하나다. 팝업이 열려 있으면 팝업 패널이 자기 주기(60초, 화면이 보일 때)로 읽고 그 결과를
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

interface SummaryBucket {
  snapshot: QuotaSummarySnapshot;
  antigravity: AntigravityRefreshState;
  readonly listeners: Set<() => void>;
  panelHolds: number;
  summaryHolds: number;
  pollTimer: ReturnType<typeof setInterval> | null;
  inFlight: boolean;
  /** 요약 요청이 시작될 때 읽는 로컬 순서. 서버 시각이나 프로세스별 순번과 비교하지 않는다. */
  seq: number;
  invalidatedAt: number;
  readonly awaitingBaseline: Set<"claude" | "codex">;
  antigravityLatest: { readonly seq: number; readonly dto: ProviderDto } | null;
}

const buckets = createServerBucket<SummaryBucket>({
  key: "quota:summary",
  create: () => ({
    snapshot: { data: null, checkedAt: 0 },
    antigravity: IDLE_ANTIGRAVITY,
    listeners: new Set(),
    panelHolds: 0,
    summaryHolds: 0,
    pollTimer: null,
    inFlight: false,
    seq: 0,
    invalidatedAt: 0,
    awaitingBaseline: new Set(),
    antigravityLatest: null,
  }),
  dispose: (bucket) => {
    if (bucket.pollTimer !== null) clearInterval(bucket.pollTimer);
    bucket.pollTimer = null;
    bucket.listeners.clear();
  },
});

/** 이 머신의 사용 한도 경로로 보내는 요청. */
export function requestQuota(server: ServerStore | null, path: string, init?: RequestInit): Promise<Response> {
  return server ? apiOfServer(server).fetch(`quota/${path}`, init) : Promise.reject(new NoActiveConnectionError());
}

function emit(bucket: SummaryBucket, next: QuotaSummarySnapshot): void {
  bucket.snapshot = next;
  for (const listener of [...bucket.listeners]) listener();
}

function emitAntigravity(bucket: SummaryBucket, next: AntigravityRefreshState): void {
  bucket.antigravity = next;
  for (const listener of [...bucket.listeners]) listener();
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

export function getAntigravityRevision(server: ServerStore | null): number {
  return buckets.of(server).seq;
}

/**
 * 수동 새로고침이 끝난 뒤 늦게 도착한 `GET quota/summary`가 최신 Antigravity 값을
 * 덮어쓰지 않도록 조정한다. 구버전 서버가 `antigravity` 필드를 생략한 경우도 보존한다.
 */
export function reconcileSummaryWithAntigravity(
  server: ServerStore | null,
  incoming: QuotaSummaryDto,
  startedAtRevision: number,
): QuotaSummaryDto | null {
  const bucket = buckets.of(server);
  // 이전 연결의 응답은 첫 목록이나 새 확인 시각으로도 게시하지 않는다.
  if (startedAtRevision < bucket.invalidatedAt) return null;
  const current = bucket.snapshot.data;
  // 재기동하면 revision과 snapshotSeq가 모두 작아질 수 있다. 재연결 후 첫 목록부터 다시 비교한다.
  for (const provider of ["claude", "codex"] as const) {
    const key = `${provider}Accounts` as const;
    const previous = bucket.awaitingBaseline.has(provider) ? undefined : current?.[key];
    const next = incoming[key];
    if (next) bucket.awaitingBaseline.delete(provider);
    if (current && previous && (!next || next.revision < previous.revision
      || (next.revision === previous.revision && (next.snapshotSeq ?? 0) < (previous.snapshotSeq ?? 0)))) {
      incoming = { ...incoming, [key]: previous, providers: { ...incoming.providers, [provider]: current.providers[provider] } };
    }
  }
  if (bucket.antigravityLatest === null) return incoming;
  if (startedAtRevision < bucket.antigravityLatest.seq) {
    return withAntigravityDto(incoming, bucket.antigravityLatest.dto);
  }
  if (incoming.providers.antigravity === undefined) {
    return withAntigravityDto(incoming, bucket.antigravityLatest.dto);
  }
  bucket.antigravityLatest = null;
  return incoming;
}

export function getQuotaSummarySnapshot(server: ServerStore | null): QuotaSummarySnapshot {
  return buckets.of(server).snapshot;
}

export function getAntigravityRefreshState(server: ServerStore | null): AntigravityRefreshState {
  return buckets.of(server).antigravity;
}

export function subscribeQuotaSummary(server: ServerStore | null, listener: () => void): () => void {
  const { listeners } = buckets.of(server);
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** 가장 가까운 `MachineScope`의 요약. */
export function useQuotaSummary(): QuotaSummarySnapshot {
  const machine = useMachine();
  const subscribe = useCallback((listener: () => void) => subscribeQuotaSummary(machine, listener), [machine]);
  const read = useCallback(() => getQuotaSummarySnapshot(machine), [machine]);
  return useSyncExternalStore(subscribe, read, read);
}

export function useAntigravityRefreshState(): AntigravityRefreshState {
  const machine = useMachine();
  const subscribe = useCallback((listener: () => void) => subscribeQuotaSummary(machine, listener), [machine]);
  const read = useCallback(() => getAntigravityRefreshState(machine), [machine]);
  return useSyncExternalStore(subscribe, read, read);
}

/** 함대의 머신마다 재연결과 계정 변경을 듣고 그 머신의 요약만 다시 읽는다. */
export function connectQuotaSummary(): () => void {
  const offs = [
    // 재연결하면 계정 기준선을 초기화하고, 요약이 60초 폴링을 기다리지 않게 바로 읽는다.
    subscribeLiveConsoleReconnect((server) => {
      const bucket = buckets.of(server);
      invalidatePendingReads(bucket);
      bucket.awaitingBaseline.add("claude");
      bucket.awaitingBaseline.add("codex");
      if (bucket.panelHolds) void refreshAccountSummary(server, false);
      else if (bucket.summaryHolds) void readSummary(server);
    }),
    subscribeLiveConsoleChannel(MODEL_ROSTER_CHANGED_CHANNEL, (_payload, server) => {
      const bucket = buckets.of(server);
      if (bucket.summaryHolds || bucket.panelHolds) void refreshAccountSummary(server);
    }),
    subscribeLiveConsoleChannel(CLI_AUTH_CHANGED_CHANNEL, (_payload, server) => refreshAfterCliChange(server)),
  ];
  return () => { for (const off of offs) off(); };
}

/** 팝업 패널이 화면에 선 그대로를 싣는다. */
export function publishQuotaSummary(server: ServerStore | null, data: QuotaSummaryDto | null, checkedAt: number): void {
  const bucket = buckets.of(server);
  if (!data || typeof data !== "object" || !data.providers || typeof data.providers !== "object") return;
  if (bucket.snapshot.data === data && bucket.snapshot.checkedAt === checkedAt) return;
  emit(bucket, { data, checkedAt });
}

/** 팝업 패널이 서 있는 동안 쥔다. 놓으면 요약이 폴링을 이어받는다. */
export function holdQuotaPanel(server: ServerStore | null): () => void {
  return hold(server, "panelHolds");
}

/** 도구모음 요약이 서 있는 동안 쥔다. 처음 쥐거나 값이 한 주기보다 오래됐으면 곧바로 한 번 읽는다. */
export function holdQuotaSummary(server: ServerStore | null): () => void {
  const release = hold(server, "summaryHolds");
  const { panelHolds, snapshot } = buckets.of(server);
  if (panelHolds === 0 && Date.now() - snapshot.checkedAt >= POLL_MS) void readSummary(server);
  return release;
}

function hold(server: ServerStore | null, kind: "panelHolds" | "summaryHolds"): () => void {
  const bucket = buckets.of(server);
  bucket[kind] += 1;
  syncPolling(server, bucket);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    bucket[kind] -= 1;
    syncPolling(server, bucket);
  };
}

function syncPolling(server: ServerStore | null, bucket: SummaryBucket): void {
  const wanted = bucket.summaryHolds > 0 && bucket.panelHolds === 0;
  if (wanted && bucket.pollTimer === null) {
    bucket.pollTimer = setInterval(() => {
      if (document.visibilityState === "visible") void readSummary(server);
    }, POLL_MS);
  } else if (!wanted && bucket.pollTimer !== null) {
    clearInterval(bucket.pollTimer);
    bucket.pollTimer = null;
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
export async function refreshAntigravityQuota(server: ServerStore | null): Promise<void> {
  const bucket = buckets.of(server);
  if (server === null || bucket.antigravity.inFlight || !isServerBootAuthorized(server)) return;
  const revision = bucket.invalidatedAt;
  const adopt = (raw: ProviderDto | undefined): void => {
    const { snapshot } = bucket;
    const dto = mergeAntigravityDto(snapshot.data?.providers.antigravity, raw);
    bucket.seq += 1;
    bucket.antigravityLatest = { seq: bucket.seq, dto };
    bucket.antigravity = IDLE_ANTIGRAVITY;
    emit(bucket, { ...snapshot, data: snapshot.data !== null ? withAntigravityDto(snapshot.data, dto) : null });
  };
  emitAntigravity(bucket, { inFlight: true });
  try {
    const response = await requestQuota(server, "antigravity/refresh", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    if (revision !== bucket.invalidatedAt) return;
    if (!response.ok) throw new Error("antigravity_refresh_failed");
    const raw = await response.json() as unknown;
    if (revision !== bucket.invalidatedAt) return;
    if (!isValidProviderDto(raw)) throw new Error("antigravity_invalid_dto");
    adopt(raw);
  } catch {
    if (revision === bucket.invalidatedAt) adopt(undefined);
  }
}

/** 연결이나 CLI 계정이 바뀌면 이전 GET과 수동 조회의 늦은 응답을 모두 버린다. */
function invalidatePendingReads(bucket: SummaryBucket): void {
  bucket.invalidatedAt = ++bucket.seq;
  bucket.inFlight = false;
  bucket.antigravityLatest = null;
  emitAntigravity(bucket, IDLE_ANTIGRAVITY);
}

export function refreshAfterCliChange(server: ServerStore | null, signedOut?: CliAuthProvider): void {
  const bucket = buckets.of(server);
  invalidatePendingReads(bucket);
  // 새 요약을 받지 못하더라도 로그아웃이 확인된 계정의 사용량을 계속 보이면 안 된다.
  const { snapshot } = bucket;
  if (snapshot.data && signedOut) {
    emit(bucket, { ...snapshot, data: { ...snapshot.data, providers: { ...snapshot.data.providers, [signedOut]: { status: "signed_out" } } } });
  }
  void refreshAccountSummary(server, false);
}

/** 계정 변경 알림은 패널이 열려 있어도 공유 저장소에 바로 반영한다. */
export async function refreshAccountSummary(server: ServerStore | null, stale = true): Promise<void> {
  if (!isServerBootAuthorized(server)) return;
  const agyRevision = getAntigravityRevision(server);
  try {
    const response = await requestQuota(server, stale ? "summary?stale=1" : "summary");
    if (!response.ok) return;
    const data = await response.json() as SummaryResponse;
    if (!data?.providers) return;
    const reconciled = reconcileSummaryWithAntigravity(server, data, agyRevision);
    if (!reconciled) return;
    publishQuotaSummary(server, reconciled, data.revalidating ? getQuotaSummarySnapshot(server).checkedAt : Date.now());
    if (stale && data.revalidating) await refreshAccountSummary(server, false);
  } catch {
    // 일시적인 조회 실패는 기존 폴링으로 복구한다.
  }
}

async function readSummary(server: ServerStore | null): Promise<void> {
  const bucket = buckets.of(server);
  if (bucket.inFlight || bucket.panelHolds > 0 || !isServerBootAuthorized(server)) return;
  const startedAtRevision = bucket.seq;
  bucket.inFlight = true;
  let revalidating = false;
  try {
    // 그릴 것이 없을 때만 만료된 캐시라도 먼저 받는다 — 패널의 첫 읽기와 같은 규칙.
    const response = await requestQuota(server, bucket.snapshot.data === null ? "summary?stale=1" : "summary");
    if (!response.ok) return;
    const result = await response.json() as SummaryResponse;
    if (!result || typeof result !== "object" || !result.providers || typeof result.providers !== "object") return;
    // 그사이 패널이 열렸으면 늦게 온 답을 버린다.
    if (bucket.panelHolds > 0) return;
    const reconciled = reconcileSummaryWithAntigravity(server, result, startedAtRevision);
    if (!reconciled) return;
    revalidating = result.revalidating === true;
    publishQuotaSummary(server, reconciled, revalidating ? bucket.snapshot.checkedAt : Date.now());
  } catch {
    // 요약은 곁눈의 신호다 — 실패는 다음 주기가 다시 묻는다. 오류 안내는 패널의 몫이다.
  } finally {
    if (startedAtRevision >= bucket.invalidatedAt) bucket.inFlight = false;
  }
  // 만료된 캐시를 받았으면 모델 호스트가 뒤에서 갱신 중이다 — 곧바로 다시 물어 그 single-flight에 합류한다(패널과 같은 규칙).
  if (revalidating) void readSummary(server);
}
