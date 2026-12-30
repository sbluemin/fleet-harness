import { useCallback, useSyncExternalStore } from "react";

import type { ClientSettingsCapability } from "../../settings/shared/client-ports.js";
import { subscribeServerConsoleOpen } from "../../../core/client/src/integration/objective-records-sse.js";
import { onEveryMachine } from "../../../core/client/src/runtime/fleet.js";
import { useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import { isServerBootAuthorized } from "../../../core/client/src/runtime/server-boot.js";
import { createServerBucket } from "../../../core/client/src/runtime/server-bucket.js";
import { isConnectionStoppedError, isNoActiveConnectionError, type ServerStore } from "../../../core/client/src/runtime/server-store.js";

import {
  PROVIDER_ORDER_DEFAULT,
  isProviderId,
  sameProviderOrder,
  sanitizeProviderOrder,
  sanitizeProviderSet,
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
  /** 레일·입력창 위 요약이 따르는 순서. */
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

interface SettingBucket {
  setting: QuotaToolbarSetting;
  persisted: QuotaToolbarSetting;
  /** 플러그인 문서 전체 — 다른 필드가 생겨도 이 쓰기가 지우지 않게 통째로 들고 있다가 덮어 쓴다. */
  document: Record<string, unknown>;
  writeChain: Promise<unknown>;
  /** 아직 시작하지 않은 읽기가 줄에 있으면 겹쳐 읽지 않는다. */
  readQueued: boolean;
  /** 아직 끝나지 않은 쓰기 수 — 첫 읽기가 늦게 와도 사용자가 방금 고른 값을 덮지 않게. */
  pendingWrites: number;
  readonly listeners: Set<() => void>;
}

const buckets = createServerBucket<SettingBucket>({
  key: "quota:toolbar-setting",
  create: () => ({
    setting: DEFAULT_SETTING,
    persisted: DEFAULT_SETTING,
    document: {},
    writeChain: Promise.resolve(),
    readQueued: false,
    pendingWrites: 0,
    listeners: new Set(),
  }),
  dispose: (bucket) => bucket.listeners.clear(),
});
let capability: ClientSettingsCapability | null = null;

function show(bucket: SettingBucket, next: QuotaToolbarSetting): void {
  bucket.setting = next;
  for (const listener of [...bucket.listeners]) listener();
}

function loadQuotaToolbarSetting(server: ServerStore): void {
  const source = capability;
  const bucket = buckets.of(server);
  if (!source || bucket.readQueued || !isServerBootAuthorized(server)) return;
  bucket.readQueued = true;
  // 첫 읽기를 쓰기 줄의 맨 앞에 세운다 — 쓰기가 읽어 온 문서 위에 얹히고, 늦은 읽기가 새 값을 덮지 않는다.
  bucket.writeChain = bucket.writeChain.then(() => {
    bucket.readQueued = false;
    return source.read(server);
  }).then((value) => {
    bucket.document = value ?? {};
    bucket.persisted = {
      toolbarProviders: storedToolbarProviders(value?.toolbarProviders),
      providerOrder: sanitizeProviderOrder(value?.providerOrder),
      hasPersonalOrder: Array.isArray(value?.providerOrder) && value.providerOrder.some(isProviderId),
      loaded: true,
    };
    if (bucket.pendingWrites === 0) show(bucket, bucket.persisted);
  }).catch((error: unknown) => {
    // 읽지 못해도 요약은 선다 — 기본(전부)으로 그리고, 다음 쓰기가 문서를 만든다.
    if (bucket.setting.loaded || isConnectionStoppedError(error) || isNoActiveConnectionError(error)) return;
    bucket.persisted = { ...bucket.persisted, loaded: true };
    if (bucket.pendingWrites === 0) show(bucket, bucket.persisted);
  });
}

/** 함대의 머신마다 자기 문서를 읽고, 스트림이 다시 열리면 놓친 변경을 읽는다. */
export function connectQuotaToolbarSetting(next: ClientSettingsCapability): () => void {
  capability = next;
  const offMachines = onEveryMachine((server) => {
    loadQuotaToolbarSetting(server);
    return subscribeServerConsoleOpen(server, () => loadQuotaToolbarSetting(server));
  });
  return () => {
    offMachines();
    if (capability === next) capability = null;
  };
}

export function getQuotaToolbarSetting(server: ServerStore | null): QuotaToolbarSetting {
  return buckets.of(server).setting;
}

export function subscribeQuotaToolbarSetting(server: ServerStore | null, listener: () => void): () => void {
  const { listeners } = buckets.of(server);
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** 가장 가까운 `MachineScope`의 표시 설정. */
export function useQuotaToolbarSetting(): QuotaToolbarSetting {
  const machine = useMachine();
  const subscribe = useCallback((listener: () => void) => subscribeQuotaToolbarSetting(machine, listener), [machine]);
  const read = useCallback(() => getQuotaToolbarSetting(machine), [machine]);
  return useSyncExternalStore(subscribe, read, read);
}

/** 표시 순서를 바꾼다. 문서의 다른 필드(도구모음 선택 포함)는 그대로 둔다. */
export function setQuotaProviderOrder(server: ServerStore | null, order: readonly ProviderId[]): Promise<void> {
  const providerOrder = sanitizeProviderOrder(order);
  if (sameProviderOrder(providerOrder, buckets.of(server).setting.providerOrder)) return Promise.resolve();
  return commitQuotaSetting(server, { providerOrder, hasPersonalOrder: true });
}

/** 명시적 복구에만 저장 순서를 지워 레일과 팝오버가 각각의 기본 순서로 돌아간다. */
export function restoreQuotaProviderOrder(server: ServerStore | null): Promise<void> {
  if (!buckets.of(server).setting.hasPersonalOrder) return Promise.resolve();
  return commitQuotaSetting(server, { providerOrder: PROVIDER_ORDER_DEFAULT, hasPersonalOrder: false });
}

/** 낙관 반영 후 저장한다. 실패하면 마지막으로 저장된 값으로 되돌린다. 쓰기는 한 줄로 세운다. */
function commitQuotaSetting(server: ServerStore | null, patch: Pick<QuotaToolbarSetting, "providerOrder" | "hasPersonalOrder">): Promise<void> {
  const bucket = buckets.of(server);
  bucket.pendingWrites += 1;
  show(bucket, { ...bucket.setting, ...patch, loaded: true });
  const run = bucket.writeChain.then(async () => {
    const nextDocument = { ...bucket.document };
    if (patch.hasPersonalOrder) nextDocument.providerOrder = [...patch.providerOrder];
    else delete nextDocument.providerOrder;
    try {
      await capability?.write(server, nextDocument);
      bucket.document = nextDocument;
      bucket.persisted = { ...bucket.persisted, ...patch, loaded: true };
    } finally {
      // 나중에 누른 항목이 남아 있으면 그 낙관 상태를 유지한다. 마지막 쓰기 후 실패분만 되돌린다.
      if (--bucket.pendingWrites === 0) show(bucket, bucket.persisted);
    }
  });
  bucket.writeChain = run.catch(() => undefined);
  return run;
}
