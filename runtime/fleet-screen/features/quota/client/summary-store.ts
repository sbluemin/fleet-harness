import type { ClientApiCapability } from "@fleet-console/protocol/foundation/infra/src/http/client-ports";

import type { QuotaSummaryDto } from "@fleet-console/protocol/features/ai-gateway/shared/quota";
import { subscribeConsoleReconnect } from "../../../core/client/src/integration/objective-records-sse.js";
import { isServerBootAuthorized } from "../../../core/client/src/runtime/server-boot.js";
import { getActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import { registerConnectionSwitchReset } from "../../../core/client/src/runtime/store-classification.js";

/**
 * 사용 한도 요약의 공유 원천 — 팝업 패널과 도구모음 요약이 같은 한 장을 읽는다.
 *
 * 폴링의 주인은 하나다. 팝업이 열려 있으면 팝업 패널이 자기 주기(60초, 화면이 보일 때)로 읽고 그 결과를
 * 여기에 싣는다. 팝업이 닫혀 있고 요약이 서 있을 때만 요약이 같은 주기로 읽는다 — 둘이 동시에 폴링하지 않는다.
 * 요청은 Gateway가 single-flight로 묶고 5분 캐시로 답하므로, 겹친 한 번도 upstream을 두 번 부르지 않는다.
 */

const POLL_MS = 60_000;

export interface QuotaSummarySnapshot {
  readonly data: QuotaSummaryDto | null;
  /** 마지막으로 읽은 시각(ms). 0이면 아직 읽지 않았다. */
  readonly checkedAt: number;
}

type SummaryResponse = QuotaSummaryDto & { readonly revalidating?: boolean };

let snapshot: QuotaSummarySnapshot = { data: null, checkedAt: 0 };
const listeners = new Set<() => void>();
let api: ClientApiCapability | null = null;
let panelHolds = 0;
let summaryHolds = 0;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let inFlight = false;
let switchGeneration = 0;

function emit(next: QuotaSummarySnapshot): void {
  snapshot = next;
  for (const listener of listeners) listener();
}

registerConnectionSwitchReset("quota:summary", () => {
  switchGeneration += 1;
  inFlight = false;
  emit({ data: null, checkedAt: 0 });
});

export function getQuotaSummarySnapshot(): QuotaSummarySnapshot {
  return snapshot;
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
    if (api === next && summaryHolds > 0 && panelHolds === 0) void readSummary();
  });
  return () => {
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
export function publishQuotaSummary(data: QuotaSummaryDto, checkedAt: number): void {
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

async function readSummary(): Promise<void> {
  const capability = api;
  const originStore = getActiveServer();
  if (capability === null || inFlight || panelHolds > 0) return;
  if (originStore !== null && !isServerBootAuthorized(originStore)) return;
  const capturedGeneration = switchGeneration;
  inFlight = true;
  let revalidating = false;
  try {
    // 그릴 것이 없을 때만 만료된 캐시라도 먼저 받는다 — 패널의 첫 읽기와 같은 규칙.
    const response = await capability.fetch(snapshot.data === null ? "quota/summary?stale=1" : "quota/summary");
    if (!response.ok || capturedGeneration !== switchGeneration || originStore !== getActiveServer()) return;
    const result = await response.json() as SummaryResponse;
    // 그사이 패널이 열렸거나 서버가 바뀌었으면 늦게 온 답을 버린다.
    if (panelHolds > 0 || capturedGeneration !== switchGeneration || originStore !== getActiveServer()) return;
    revalidating = result.revalidating === true;
    emit({ ...snapshot, data: result, checkedAt: revalidating ? snapshot.checkedAt : Date.now() });
  } catch {
    // 요약은 곁눈의 신호다 — 실패는 다음 주기가 다시 묻는다. 오류 안내는 패널의 몫이다.
  } finally {
    if (capturedGeneration === switchGeneration) inFlight = false;
  }
  // 만료된 캐시를 받았으면 Gateway가 뒤에서 갱신 중이다 — 곧바로 다시 물어 그 single-flight에 합류한다(패널과 같은 규칙).
  if (revalidating && capturedGeneration === switchGeneration && originStore === getActiveServer()) void readSummary();
}
