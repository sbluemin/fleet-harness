import { attachProviderQuotaRisk } from "./pressure.js";
import type { CodexAccountsDto, CodexAccountView } from "@fleet-console/protocol/features/models/shared/quota";
import { accountQuotaKey, isLastGoodKey, QUOTA_LAST_GOOD_PROVIDERS, type AccountQuotaKey, type QuotaLastGoodProviderId, type QuotaLastGoodStore } from "./last-good.js";
import type { ProviderDto, ProviderResult, ProviderSuccess, QuotaSummaryDto } from "./types.js";
import { sanitizeProviderError } from "./windows.js";

export const QUOTA_CACHE_TTL_MS = 5 * 60_000;
/**
 * 배정 경로(`peekSummary`)가 믿는 값의 최대 나이. 패널의 stale 표시는 이 기한과 무관하게
 * 마지막 성공값을 잇는다 — 사람은 "N분 전 데이터" 표시로 나이를 판단하지만, 배정은 그러지 못한다.
 */
const STALE_TTL_MS = 1_800_000;

type ProviderId = QuotaLastGoodProviderId | "anthropic";
type CacheKey = ProviderId | AccountQuotaKey;
type AccountPin = { readonly id: string; readonly connectionKey: string };
interface AccountRoster {
  readonly revision: number;
  readonly selectedId: string | null;
  readonly rows: readonly (CodexAccountView & AccountPin & { needsLogin?: boolean })[];
}

type FetchAccount = (pin?: AccountPin) => Promise<ProviderResult>;

/** status 서명에 세는 공급자 — 마지막 성공값을 저장하지 않는 Anthropic도 키 저장·삭제가 메뉴에 닿아야 한다. */
const STATUS_SIGNATURE_PROVIDERS: readonly ProviderId[] = [...QUOTA_LAST_GOOD_PROVIDERS, "anthropic"];

export interface QuotaService {
  peekSummary(): QuotaSummaryDto | undefined;
  /** 캐시를 내주기 전에 연결 목록만 맞춘다. 변경 알림이면 직전 선택부터 즉시 무효화한다. */
  syncAccounts(changed?: boolean): Promise<void>;
  /** CLI 계정이 바뀌어도 수집 동의를 그대로 따르며, 다른 공급자의 자격은 읽지 않는다. */
  syncClaudeAuth(): Promise<void>;
  /** 로그인·로그아웃이 알려 준 확정값. 이전 진행 중 조회가 이 값을 되살리지 못한다. */
  record(id: ProviderId, value: ProviderResult): void;
  /**
   * 패널이 기다리지 않고 먼저 그릴 마지막 값. 나이 상한이 없다 — 사람은 "N분 전" 표시로
   * 나이를 판단한다. 다만 리셋이 지난 창과 만료된 크레딧은 이미 틀린 값이라 뺀다. 공급자 하나라도
   * 캐시에 없거나 남을 창이 없으면 종전 단일 요약은 undefined다. 계정 목록이 있으면 선택은
   * 즉시 알리고 아직 조회 중인 행을 표시한다. `expired`이면 `getSummary`로 갱신한다.
   */
  readCachedSummary(): { readonly summary: QuotaSummaryDto; readonly expired: boolean } | undefined;
  getSummary(options?: {
    readonly force?: boolean;
    readonly forceProvider?: ProviderId;
  }): Promise<QuotaSummaryDto>;
  /**
   * 캐시를 지금 만료시켜 다음 조회가 다시 읽게 한다. 값은 지우지 않는다 — `readCachedSummary`가
   * 그릴 마지막 값은 남고, `expired`만 선다. 지출 원장처럼 upstream 밖에서 값이 바뀌는 공급자가 쓴다.
   */
  expire(id: ProviderId): void;
}

export interface QuotaServiceDeps {
  readonly isClaudeConnected: (pin?: AccountPin) => Promise<boolean>;
  readonly isClaudeSignedOut?: () => boolean;
  readonly fetchClaude: FetchAccount;
  readonly fetchCodex: FetchAccount;
  readonly listCodexAccounts?: () => Promise<AccountRoster>;
  readonly listClaudeAccounts?: () => Promise<AccountRoster>;
  readonly fetchAnthropic?: () => Promise<ProviderResult>;
  /**
   * 마지막 성공 사용량. 호스트가 파일 자리를 정해 넘긴다. 없으면 이 프로세스 메모리만 쓴다.
   * 읽기에 실패하거나 파일이 깨져 있으면 빈 값으로 시작한다.
   */
  readonly lastGoodStore?: QuotaLastGoodStore;
  readonly now?: () => number;
  readonly platform?: NodeJS.Platform;
  /** 공급자 status가 바뀔 때. 로스터가 메뉴를 다시 읽게 하는 자리. 실패는 조회를 막지 않는다. */
  readonly onProviderStatusChanged?: () => void;
}

interface CacheEntry {
  readonly value: ProviderDto;
  readonly expiresAt: number;
}

function isProviderSuccess(value: ProviderResult): value is ProviderSuccess {
  return value.status === "ok"
    && Array.isArray(value.windows)
    && typeof value.fetchedAt === "number";
}

/** 리셋이 지난 창과 만료가 지난 크레딧을 뺀다. 창이 있었는데 하나도 남지 않으면 null. */
export function withoutLapsedWindows(value: ProviderDto, at: number): ProviderDto | null {
  const windows = value.windows ?? [];
  const current = windows.filter((window) => window.resetsAt === undefined || window.resetsAt > at);
  if (windows.length > 0 && current.length === 0) return null;
  // 크레딧도 창과 같다. 가장 이른 만료가 지나면 남은 개수를 알 수 없으므로 뺀다.
  const creditsLapsed = value.credits?.nextExpiresAt !== undefined && value.credits.nextExpiresAt <= at;
  if (current.length === windows.length && !creditsLapsed) return value;
  const { credits, ...rest } = value;
  return { ...rest, windows: current, ...(credits && !creditsLapsed ? { credits } : {}) };
}

export function createQuotaService(deps: QuotaServiceDeps): QuotaService {
  const now = deps.now ?? Date.now;
  const fetchers: Record<ProviderId, () => Promise<ProviderResult>> = {
    claude: deps.fetchClaude,
    codex: deps.fetchCodex,
    anthropic: deps.fetchAnthropic ?? (async () => ({ status: "signed_out" })),
  };
  const cache = new Map<CacheKey, CacheEntry>();
  const lastGood = new Map<CacheKey, ProviderSuccess>();
  const subscriptions = ["claude", "codex"] as const;
  const lists = { claude: deps.listClaudeAccounts, codex: deps.listCodexAccounts };
  const rosters: Partial<Record<QuotaLastGoodProviderId, AccountRoster>> = {};
  let accountRead: Promise<void> | undefined;
  const keyOf = (provider: QuotaLastGoodProviderId, row: AccountPin) => accountQuotaKey(provider, row.id, row.connectionKey);
  const selectedKey = (provider: QuotaLastGoodProviderId) => {
    const roster = rosters[provider];
    const row = roster?.rows.find(({ id }) => id === roster.selectedId);
    return row && keyOf(provider, row);
  };
  let statusSignature = "";
  const notifyStatus = (): void => {
    // 같은 상태 사이의 선택 변경도 알리되 폴링 자체가 다시 알림을 일으키지는 않는다.
    const next = JSON.stringify([
      ...STATUS_SIGNATURE_PROVIDERS.map((id) => cache.get(id)?.value.status),
      ...subscriptions.map((provider) => {
        const accounts = rosters[provider];
        return [accounts?.revision, accounts?.selectedId, accounts?.rows.map((row) => {
          const key = keyOf(provider, row);
          return [key, cache.get(key)?.value.status];
        })];
      }),
    ]);
    if (next === statusSignature) return;
    statusSignature = next;
    try {
      deps.onProviderStatusChanged?.();
    } catch {
      // 구독자가 실패해도 사용량 조회는 그대로다.
    }
  };
  if (deps.lastGoodStore) {
    try {
      const saved = deps.lastGoodStore.read();
      for (const [id, value] of Object.entries(saved)) {
        if (value && isLastGoodKey(id)) lastGood.set(id, value);
      }
    } catch {
      // 깨진 저장소는 없는 것과 같다. 다음 성공이 파일을 다시 쓴다.
    }
  }
  const inFlight = new Map<CacheKey, { readonly revision: number | undefined; readonly task: Promise<ProviderDto> }>();
  /** 공급자별 마지막 추론 관측 시각. 그보다 먼저 시작한 조회는 관측값을 덮지 못한다. */
  const observedAt = new Map<CacheKey, number>();
  const revisions = new Map<CacheKey, number>();

  function adoptAccounts(provider: QuotaLastGoodProviderId, next: AccountRoster): void {
    const retired = new Set<CacheKey>();
    for (const source of [lastGood, cache, inFlight]) {
      for (const key of source.keys()) if (key === provider || key.startsWith(`${provider}:`)) retired.add(key);
    }
    rosters[provider] = next;
    for (const row of next.rows) {
      const key = keyOf(provider, row);
      retired.delete(key);
      if (row.needsLogin) cache.set(key, { value: { status: "signed_out" }, expiresAt: Infinity });
    }
    let dirty = false;
    for (const key of retired) {
      inFlight.delete(key);
      cache.delete(key);
      observedAt.delete(key);
      revisions.delete(key);
      if (lastGood.delete(key)) dirty = true;
    }
    if (dirty) persist();
  }

  async function syncAccounts(changed = false): Promise<void> {
    if (changed) {
      for (const provider of subscriptions) delete rosters[provider];
      accountRead = undefined;
    }
    if (!accountRead) {
      const read: Promise<void> = Promise.all(subscriptions.map(async (provider) => {
        const list = lists[provider];
        if (!list) return;
        try {
          const next = await list();
          if (accountRead === read) adoptAccounts(provider, next);
        } catch {
          if (accountRead === read) delete rosters[provider];
        }
      })).then(() => {}).finally(() => { if (accountRead === read) accountRead = undefined; });
      accountRead = read;
    }
    await waitForAccounts();
    if (changed) notifyStatus();
  }

  async function waitForAccounts(): Promise<void> {
    while (accountRead) await accountRead;
  }

  /**
   * 조회가 시작된 뒤 추론 관측이 들어왔다면 그 관측값. 조회 응답은 시작 시점의 upstream 상태라,
   * 늦게 도착해도 더 새로운 관측(예: 추론 전의 빈 key 응답 대 추론 직후의 사용량)을 이기면 안 된다.
   */
  function observationSince(id: CacheKey, startedAt: number): ProviderDto | undefined {
    const at = observedAt.get(id);
    return at !== undefined && at > startedAt ? cache.get(id)?.value : undefined;
  }

  async function load(provider: ProviderId, force: boolean, pin?: AccountPin): Promise<ProviderDto> {
    const id = pin && provider !== "anthropic" ? keyOf(provider, pin) : provider;
    if (provider === "claude") {
      const revision = revisions.get(id);
      const connected = await deps.isClaudeConnected(pin);
      if (revision !== revisions.get(id)) return cache.get(id)?.value ?? { status: "not_connected" };
      if (!connected || (!pin && deps.isClaudeSignedOut?.())) {
        const value: ProviderDto = connected ? { status: "signed_out" }
          : { status: "not_connected", method: (deps.platform ?? process.platform) === "darwin" ? "keychain" : "file" };
        if (inFlight.has(id)) revisions.set(id, (revision ?? 0) + 1);
        cache.set(id, { value, expiresAt: now() });
        forget(id);
        return value;
      }
    }
    // 계정 행의 강제 갱신 중에는 일반 읽기도 합류해야 stale=1 후속 읽기가 옛 값을 다시 싣지 않는다.
    const pending = inFlight.get(id);
    if (pin && pending) return pending.task;
    const cached = cache.get(id);
    if (!force && cached && cached.expiresAt > now() && (!pin || withoutLapsedWindows(cached.value, now()) !== null)) {
      const value = presentable(cached.value);
      if (value.status !== "error" || cached.value.status === "error") return value;
      cache.delete(id);
    }
    // record()가 revision을 올리면 진행 중 읽기는 자기 결과를 버린다. force가 그 읽기에
    // 합류하면 방금 무효화된 값이 캐시 TTL 동안 남는다. 그 경우에는 새 읽기를 시작한다.
    const invalidated = pending !== undefined && revisions.get(id) !== pending.revision;
    if (pending && !(force && invalidated)) return pending.task;
    const startedAt = now();
    const revision = revisions.get(id);
    const probe = async (): Promise<ProviderDto> => {
      let result: ProviderResult;
      try {
        result = await (pin ? (provider === "claude" ? deps.fetchClaude(pin) : deps.fetchCodex(pin)) : fetchers[provider]());
      } catch (error) {
        result = { status: "error", message: sanitizeProviderError(error) };
      }
      if (pin) {
        await waitForAccounts();
        // 삭제한 자리에는 현재 값조차 없으므로 cache.get()이 아니라 진행 중 조회 자체를 대조한다.
        if (provider === "anthropic" || !rosters[provider]?.rows.some((row) => keyOf(provider, row) === id) || inFlight.get(id)?.task !== task) {
          return { status: "not_connected" };
        }
      }
      const newer = revisions.get(id) !== revision ? cache.get(id)?.value : observationSince(id, startedAt);
      if (newer) return newer;
      const settledAt = now();
      const value = applySettled(id, result, settledAt);
      cache.set(id, { value, expiresAt: settledAt + QUOTA_CACHE_TTL_MS });
      return value;
    };
    const task = probe().finally(() => {
      if (inFlight.get(id)?.task === task) inFlight.delete(id);
    });
    inFlight.set(id, { revision, task });
    return task;
  }

  /** 창에 붙은 파생 판정은 저장하지 않는다. 읽는 쪽에서 다시 계산한다. */
  function stripDerived(value: ProviderSuccess): ProviderSuccess {
    return {
      ...value,
      windows: value.windows.map(({ risk: _risk, ...window }) => window),
    };
  }

  function persist(): void {
    const store = deps.lastGoodStore;
    if (!store) return;
    const providers: ReturnType<QuotaLastGoodStore["read"]> = {};
    for (const [id, value] of lastGood) {
      if (isLastGoodKey(id) && value.windows.length > 0) providers[id] = stripDerived(value);
    }
    try {
      store.write(providers);
    } catch {
      // 디스크가 거절해도 이번 조회 결과는 메모리에 남긴다.
    }
  }

  /** 확정된 로그아웃·만료·구독 없음. 이전 계정 값이 파일에 남으면 재시작 뒤 되살아난다. */
  function forget(id: CacheKey): void {
    if (!lastGood.delete(id)) return;
    persist();
  }

  /**
   * `observed`를 넘길 때만 관측 시각을 옮긴다. 요금제나 지난 창을 정리하려고 같은 값을
   * 다시 적는 경우에는 늦은 조회를 막는 시각을 과거로 되돌리지 않는다.
   */
  function remember(id: CacheKey, value: ProviderSuccess, observed?: number): void {
    lastGood.set(id, stripDerived(value));
    if (observed !== undefined) observedAt.set(id, observed);
    persist();
  }

  /**
   * 창이 있는 성공은 마지막 값을 갈아 끼운다. 창이 없는 성공은 저장값을 지우거나 stale로
   * 바꾸지 않는다. 리셋 전인 창만 이번 조회 시각의 ok로 잇는다. 요금제는 새 응답에 있을 때만 갈아 끼운다.
   */
  function applySettled(id: CacheKey, result: ProviderResult, at: number): ProviderDto {
    if (isProviderSuccess(result) && result.windows.length > 0) {
      const previous = lastGood.get(id);
      const value: ProviderSuccess = {
        ...result,
        ...(result.plan || !previous?.plan ? {} : { plan: previous.plan }),
        ...(result.method || !previous?.method ? {} : { method: previous.method }),
        ...(result.cycleDays !== undefined || previous?.cycleDays === undefined ? {} : { cycleDays: previous.cycleDays }),
        ...(result.credits || !previous?.credits ? {} : { credits: previous.credits }),
      };
      remember(id, value, at);
      return value;
    }
    if (isProviderSuccess(result)) return presentEmptySuccess(id, result, at);
    // 예외 대신 오류 결과를 돌려주는 조회(자격 증명 저장소를 읽지 못함 등)도 실패다.
    if (result.status === "error") return staleOrError(id, result.message, at);
    forget(id);
    return result;
  }

  /**
   * 창이 없는 성공. 저장값을 지우거나 stale로 바꾸지 않는다.
   * `fetchedAt`은 이번 조회 시각이다. 직전 창의 시각을 두면 배정이 관측 나이로 stale을 고른다.
   * 리셋이 지난 창은 뺀다.
   */
  function presentEmptySuccess(id: CacheKey, result: ProviderSuccess, at: number): ProviderDto {
    const previous = lastGood.get(id);
    const plan = result.plan ?? previous?.plan;
    const method = result.method ?? previous?.method;
    // 잔액은 사용량 응답 안에 같이 오므로 이번 값이 우선이고, 없을 때만 이전 값을 잇는다.
    const creditBalance = result.creditBalance ?? previous?.creditBalance;
    const kept = previous === undefined ? null : withoutLapsedWindows({
      ...previous,
      status: "ok",
      fetchedAt: at,
      ...(plan ? { plan } : {}),
      ...(method ? { method } : {}),
    }, at);
    const windows = kept?.windows ?? [];
    if (windows.length === 0) {
      return {
        status: "ok",
        windows: [],
        fetchedAt: at,
        ...(plan ? { plan } : {}),
        ...(method ? { method } : {}),
        ...(creditBalance ? { creditBalance } : {}),
      };
    }
    const value: ProviderSuccess = {
      status: "ok",
      windows,
      fetchedAt: at,
      ...(plan ? { plan } : {}),
      ...(method ? { method } : {}),
      ...(kept?.cycleDays !== undefined ? { cycleDays: kept.cycleDays } : {}),
      ...(kept?.credits ? { credits: kept.credits } : {}),
      ...(creditBalance ? { creditBalance } : {}),
    };
    remember(id, value, at);
    return value;
  }

  /**
   * 조회가 실패하면 마지막 성공값을 나이와 무관하게 잇는다. 단, 리셋 시각이 지난 창의 수치는
   * 이미 틀린 값이므로 뺀다. 읽을 창이 하나도 남지 않으면 오류다.
   */
  function staleOrError(id: CacheKey, message: string | undefined, at: number): ProviderDto {
    const previous = lastGood.get(id);
    const failure: ProviderDto = { status: "error", ...(message ? { message } : {}) };
    if (!previous) return failure;
    return presentable({ ...previous, status: "stale", ...(message ? { message } : {}) }, at, failure);
  }

  /** stale 값을 지금 시각에 맞춰 다듬는다. 리셋이 지나 남은 창이 없으면 `failure`를 돌려준다. */
  function presentable(value: ProviderDto, at = now(), failure?: ProviderDto): ProviderDto {
    if (value.status !== "stale") return value;
    return withoutLapsedWindows(value, at)
      ?? failure
      ?? { status: "error", ...(value.message ? { message: value.message } : {}) };
  }

  function withRisk(provider: ProviderDto): ProviderDto {
    return attachProviderQuotaRisk(provider, now());
  }

  async function loadAccounts(provider: QuotaLastGoodProviderId, force: boolean): Promise<ProviderDto | undefined> {
    if (!lists[provider]) return load(provider, force);
    await syncAccounts();
    await Promise.all(rosters[provider]?.rows.map(({ id, connectionKey, needsLogin }) => needsLogin ? undefined : load(provider, force, { id, connectionKey })) ?? []);
    return undefined;
  }

  // 목록 변경 없이도 stale 조회와 갱신 완료 응답이 역순으로 도착할 수 있다.
  let snapshotSeq = 0;
  /** 화면에는 허용된 표시 필드만, 단일 공급자 자리에는 지금 선택한 한 행만 실린다. */
  function project(provider: QuotaLastGoodProviderId, at: number, legacy?: ProviderDto): {
    readonly value: ProviderDto;
    readonly accounts?: CodexAccountsDto;
    readonly expired: boolean;
  } {
    if (legacy) return { value: withRisk(legacy), expired: false };
    const accounts = rosters[provider];
    if (!accounts) return { value: { status: "error" }, expired: false };
    const { revision, selectedId } = accounts;
    let expired = false;
    const rows = accounts.rows.map(({ id, primary, shortTag, email, workspace, connectionKey }) => {
      const key = keyOf(provider, { id, connectionKey });
      const cached = cache.get(key);
      const current = cached && withoutLapsedWindows(cached.value, at);
      const refreshing = !cached || !current || (cached.expiresAt <= at && current.status !== "not_connected") || inFlight.has(key);
      if (refreshing) expired = true;
      return {
        id, primary, shortTag,
        ...(email ? { email } : {}),
        ...(workspace ? { workspace } : {}),
        ...(refreshing ? { refreshing: true } : {}),
        quota: withRisk(current ?? staleOrError(key, undefined, at)),
      };
    });
    return {
      value: rows.find(({ id }) => id === selectedId)?.quota ?? { status: "not_connected" },
      accounts: { revision, snapshotSeq: ++snapshotSeq, selectedId, rows },
      expired,
    };
  }

  return {
    syncAccounts,
    async syncClaudeAuth() {
      if (lists.claude) {
        await loadAccounts("claude", true);
        notifyStatus();
        return;
      }
      revisions.set("claude", (revisions.get("claude") ?? 0) + 1);
      cache.set("claude", { value: { status: "not_connected" }, expiresAt: now() });
      forget("claude");
      await load("claude", true);
      notifyStatus();
    },
    record(id, value) {
      // 연결 키 없는 단일 관측은 어느 계정에도 귀속시키지 않는다.
      if (id !== "anthropic" && lists[id]) return;
      revisions.set(id, (revisions.get(id) ?? 0) + 1);
      const at = now();
      const settled = applySettled(id, value, at);
      cache.set(id, {
        value: settled,
        expiresAt: at + QUOTA_CACHE_TTL_MS,
      });
      notifyStatus();
    },
    peekSummary() {
      if (cache.size === 0 && !rosters.codex && !rosters.claude) return undefined;
      const read = (id: CacheKey): ProviderDto => {
        const value = cache.get(id)?.value;
        if (!value || (typeof value.fetchedAt === "number" && now() - value.fetchedAt > STALE_TTL_MS)) {
          return { status: "error", message: "Quota has not been refreshed." };
        }
        return withRisk(id.includes(":") ? withoutLapsedWindows(value, now()) ?? { status: "error" } : value);
      };
      const current = (provider: QuotaLastGoodProviderId): ProviderDto => {
        const key = lists[provider] ? selectedKey(provider) : provider;
        return key ? read(key) : { status: rosters[provider] ? "not_connected" : "error" };
      };
      return { providers: { claude: current("claude"), codex: current("codex"), anthropic: read("anthropic") } };
    },
    readCachedSummary() {
      const at = now();
      let expired = false;
      const read = (id: ProviderId): ProviderDto | null => {
        const cached = cache.get(id);
        if (!cached) return null;
        // 다시 읽어도 upstream을 부르지 않는 항목(연결 전 Claude)은 갱신을 예고하지 않는다.
        const waitsOnUpstream = cached.value.status !== "not_connected";
        if (cached.expiresAt <= at && waitsOnUpstream) expired = true;
        // stale은 조회 경로와 같은 판정(남은 창이 없으면 오류)을, 성공값은 창이 모두 지나면 기다림을 고른다.
        const value = cached.value.status === "stale" ? presentable(cached.value, at) : withoutLapsedWindows(cached.value, at);
        return value === null ? null : withRisk(value);
      };
      const anthropic = read("anthropic");
      const legacyClaude = lists.claude ? null : read("claude");
      const legacyCodex = lists.codex ? null : read("codex");
      if (!rosters.claude && !rosters.codex && (!legacyCodex || !legacyClaude || !anthropic)) return undefined;
      const claude = project("claude", at, legacyClaude ?? undefined);
      const codex = project("codex", at, legacyCodex ?? undefined);
      return {
        summary: {
          providers: { claude: claude.value, codex: codex.value, anthropic: anthropic ?? { status: "error" } },
          ...(claude.accounts ? { claudeAccounts: claude.accounts } : {}),
          ...(codex.accounts ? { codexAccounts: codex.accounts } : {}),
        },
        expired: expired || codex.expired || claude.expired || !anthropic,
      };
    },
    async getSummary(options = {}) {
      const force = (provider: ProviderId) => options.force === true || options.forceProvider === provider;
      const authRevision = revisions.get("claude");
      const [oldClaude, oldCodex, anthropic] = await Promise.all([
        loadAccounts("claude", force("claude")), loadAccounts("codex", force("codex")), load("anthropic", force("anthropic")),
      ]);
      await waitForAccounts();
      const claude = project("claude", now(), authRevision === revisions.get("claude") ? oldClaude : cache.get("claude")?.value ?? oldClaude);
      const codex = project("codex", now(), oldCodex);
      notifyStatus();
      return {
        ...(claude.accounts ? { claudeAccounts: claude.accounts } : {}),
        ...(codex.accounts ? { codexAccounts: codex.accounts } : {}),
        providers: { claude: claude.value, codex: codex.value, anthropic: withRisk(anthropic) },
      };
    },
    expire(id) {
      const keys = id !== "anthropic" && lists[id] ? rosters[id]?.rows.map((row) => keyOf(id, row)) ?? [] : [id];
      for (const key of keys) {
        const cached = cache.get(key);
        if (cached) cache.set(key, { ...cached, expiresAt: now() });
      }
    },
  };
}
