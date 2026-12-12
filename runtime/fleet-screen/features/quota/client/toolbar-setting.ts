import type { ClientSettingsCapability } from "../../settings/shared/client-ports.js";
import { subscribeConsoleReconnect } from "../../../core/client/src/integration/objective-records-sse.js";
import { isServerBootAuthorized } from "../../../core/client/src/runtime/server-boot.js";
import { getActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import { isConnectionStoppedError, isConnectionSwitchedError, isNoActiveConnectionError } from "../../../core/client/src/runtime/server-store.js";
import { registerConnectionSwitchReset } from "../../../core/client/src/runtime/store-classification.js";

import {
  PROVIDER_ORDER_DEFAULT,
  isProviderId,
  sameProviderOrder,
  sanitizeProviderOrder,
  sanitizeProviderSet,
  shiftProviderOrder,
  toggledProviderSet,
  type ProviderId,
} from "@fleet-console/protocol/features/quota/shared/provider-order";

/**
 * 「도구모음 요약」에 세울 공급자와, 직접 순서를 바꾸면 패널과 요약이 함께 따르는 표시 순서.
 * 값은 Console 설정의 quota 문서에 살고, 팝업 바닥의 글리프 줄이 읽고 쓴다.
 *
 * 저장값이 없거나(키 없음·배열 아님) 아직 읽지 못했으면 지원하는 공급자 전부다 — 첫 사용자도 요약을
 * 본다. 저장된 배열은 그대로 따르고, 빈 배열은 "직접 모두 껐다"는 뜻이라 요약 대신 막대 글리프 하나만 선다.
 * 순서는 `providerOrder`다. 없을 때는 기본 순서이고, 집합(`toolbarProviders`)의 정렬과는 따로다.
 */
export interface QuotaToolbarSetting {
  /** 기본 순서로 정렬된 집합 — 누가 켜져 있는지만 담는다. 표시 순서는 `providerOrder`다. */
  readonly toolbarProviders: readonly ProviderId[];
  /** 레일·입력창 위 요약·모바일 목록이 따르는 순서. */
  readonly providerOrder: readonly ProviderId[];
  /** 레일 기본값과 같은 순서를 직접 저장한 경우도 미설정과 구분한다. */
  readonly hasPersonalOrder: boolean;
  /** 플러그인 문서를 한 번이라도 읽었는가(실패도 읽은 것으로 친다) — 읽기 전에는 요약을 그리지 않는다. */
  readonly loaded: boolean;
}

const DEFAULT_SETTING: QuotaToolbarSetting = {
  toolbarProviders: PROVIDER_ORDER_DEFAULT,
  providerOrder: PROVIDER_ORDER_DEFAULT,
  hasPersonalOrder: false,
  loaded: false,
};

/** 저장된 값을 집합으로 읽는다. 키가 없거나 배열이 아니면 "고른 적 없음"이라 전부를 뜻한다. */
export function storedToolbarProviders(value: unknown): readonly ProviderId[] {
  return Array.isArray(value) ? sanitizeProviderSet(value) : PROVIDER_ORDER_DEFAULT;
}

let setting: QuotaToolbarSetting = DEFAULT_SETTING;
let persisted: QuotaToolbarSetting = DEFAULT_SETTING;
/** 플러그인 문서 전체 — 다른 필드가 생겨도 이 쓰기가 지우지 않게 통째로 들고 있다가 덮어 쓴다. */
let document_: Record<string, unknown> = {};
let capability: ClientSettingsCapability | null = null;
const listeners = new Set<() => void>();
let writeChain: Promise<unknown> = Promise.resolve();
/** 아직 끝나지 않은 쓰기 수 — 첫 읽기가 늦게 와도 사용자가 방금 고른 값을 덮지 않게. */
let pendingWrites = 0;
let switchGeneration = 0;

function emit(): void {
  for (const listener of listeners) listener();
}

registerConnectionSwitchReset("quota:toolbar-setting", () => {
  switchGeneration += 1;
  setting = DEFAULT_SETTING;
  persisted = DEFAULT_SETTING;
  document_ = {};
  pendingWrites = 0;
  writeChain = Promise.resolve();
  emit();
});

function loadQuotaToolbarSetting(next: ClientSettingsCapability): void {
  const capturedGeneration = switchGeneration;
  const originStore = getActiveServer();
  if (originStore !== null && !isServerBootAuthorized(originStore)) return;
  // 첫 읽기를 쓰기 줄의 맨 앞에 세운다 — 쓰기가 읽어 온 문서 위에 얹히고, 늦은 읽기가 새 값을 덮지 않는다.
  const run = writeChain.then(() => next.read()).then((value) => {
    if (capability !== next || capturedGeneration !== switchGeneration || originStore !== getActiveServer()) return;
    document_ = value ?? {};
    persisted = {
      toolbarProviders: storedToolbarProviders(value?.toolbarProviders),
      providerOrder: sanitizeProviderOrder(value?.providerOrder),
      hasPersonalOrder: Array.isArray(value?.providerOrder) && value.providerOrder.some(isProviderId),
      loaded: true,
    };
    if (pendingWrites > 0) return;
    setting = persisted;
    emit();
  }).catch((error: unknown) => {
    // 읽지 못해도 요약은 선다 — 기본(전부)으로 그리고, 다음 쓰기가 문서를 만든다.
    if (capability !== next || capturedGeneration !== switchGeneration || originStore !== getActiveServer() || setting.loaded) return;
    if (isConnectionSwitchedError(error) || isConnectionStoppedError(error) || isNoActiveConnectionError(error)) return;
    persisted = { ...persisted, loaded: true };
    if (pendingWrites > 0) return;
    setting = persisted;
    emit();
  });
  writeChain = run.catch(() => undefined);
}

export function connectQuotaToolbarSetting(next: ClientSettingsCapability): () => void {
  capability = next;
  loadQuotaToolbarSetting(next);
  // 전환 reset이 loaded를 비우므로 재연결 알림으로 새 서버 문서를 다시 읽는다.
  const offReconnect = subscribeConsoleReconnect(() => {
    if (capability === next) loadQuotaToolbarSetting(next);
  });
  return () => {
    offReconnect();
    if (capability === next) capability = null;
  };
}

export function getQuotaToolbarSetting(): QuotaToolbarSetting {
  return setting;
}

export function subscribeQuotaToolbarSetting(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** 한 공급자를 넣거나 뺀다 — 직전 쓰기가 끝나기 전에 연달아 눌러도 낙관 반영된 집합 위에 얹힌다. 순서는 건드리지 않는다. */
export function toggleQuotaToolbarProvider(id: ProviderId, shown: boolean): Promise<void> {
  const current = setting.toolbarProviders;
  if (current.includes(id) === shown) return Promise.resolve();
  return commitQuotaSetting({ toolbarProviders: toggledProviderSet(current, id) });
}

/** 표시 순서를 바꾼다. 문서의 다른 필드(도구모음 선택 포함)는 그대로 둔다. */
export function setQuotaProviderOrder(order: readonly ProviderId[]): Promise<void> {
  const providerOrder = sanitizeProviderOrder(order);
  if (sameProviderOrder(providerOrder, setting.providerOrder)) return Promise.resolve();
  return commitQuotaSetting({ providerOrder, hasPersonalOrder: true });
}

/** 명시적 복구에만 저장 순서를 지워 레일과 팝오버가 각각의 기본 순서로 돌아간다. */
export function restoreQuotaProviderOrder(): Promise<void> {
  if (!setting.hasPersonalOrder) return Promise.resolve();
  return commitQuotaSetting({ providerOrder: PROVIDER_ORDER_DEFAULT, hasPersonalOrder: false });
}

/** 키보드로 한 칸 옮긴다. 줄의 끝이면 저장하지 않는다. */
export function moveQuotaProvider(id: ProviderId, delta: -1 | 1): Promise<void> {
  return setQuotaProviderOrder(shiftProviderOrder(setting.providerOrder, id, delta));
}

/**
 * 낙관 반영 후 저장한다. 실패하면 마지막으로 저장된 값으로 되돌린다. 쓰기는 한 줄로 세운다.
 * 표시 여부만 바꿔도 기본 순서가 개인 순서로 저장되지 않게, 요청한 필드만 최신 문서에 적용한다.
 */
function commitQuotaSetting(
  patch: Pick<QuotaToolbarSetting, "toolbarProviders"> | Pick<QuotaToolbarSetting, "providerOrder" | "hasPersonalOrder">,
): Promise<void> {
  pendingWrites += 1;
  setting = { ...setting, ...patch, loaded: true };
  emit();
  const capturedGeneration = switchGeneration;
  const run = writeChain.then(async () => {
    if (capturedGeneration !== switchGeneration) return;
    const nextDocument = { ...document_ };
    if ("toolbarProviders" in patch) nextDocument.toolbarProviders = [...patch.toolbarProviders];
    else if (patch.hasPersonalOrder) nextDocument.providerOrder = [...patch.providerOrder];
    else delete nextDocument.providerOrder;
    try {
      await capability?.write(nextDocument);
      if (capturedGeneration !== switchGeneration) return;
      document_ = nextDocument;
      persisted = { ...persisted, ...patch, loaded: true };
    } finally {
      // 나중에 누른 항목이 남아 있으면 그 낙관 상태를 유지한다. 마지막 쓰기 후 실패분만 되돌린다.
      if (capturedGeneration === switchGeneration && --pendingWrites === 0) {
        setting = persisted;
        emit();
      }
    }
  });
  writeChain = run.catch(() => undefined);
  return run;
}
