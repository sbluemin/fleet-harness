import { useSyncExternalStore } from "react";

import type { PaneCloseContext, PaneMount, PaneOpenRequest, PaneRole } from "@fleet-console/protocol/features/workspace/shared/pane";
import { createListenerSet } from "../../integration/listener-set.js";
import type { ServerStore } from "../../runtime/server-store.js";
import { getTransitionalServer } from "../../runtime/transitional/index.js";

/**
 * 표면에 서 있는 페인 인스턴스들(`core:pane`, 서버별 `ServerStore.retain` 분리).
 *
 * primary 페인은 보통 여기 없다 — 엔트리가 열리면 그 엔트리의 primary가 자동으로 선다. 다만
 * primary가 `replaceParams`로 주소를 얻었거나 팔레트·딥링크가 착지 params를 먼저 심은 뒤에는
 * 그 주소만 기억하는 인스턴스가 선다. 표면은 이를 추가 열로 세지 않고 자동 primary에 합친다.
 *
 * keepAlive 페인은 닫혀도 목록에서 빠지지 않고 `visible: false`로 남는다. 그것이 PTY와 읽던
 * 자리를 지키는 방식이며, 지금 플러그인들이 portal parking·DOM relocate로 각자 하던 일이다.
 */

export const PANE_STORE_RETAIN_KEY = "core:pane";

export interface PaneInstance {
  readonly paneId: string;
  readonly instanceId: string;
  readonly params: Readonly<Record<string, string>>;
  readonly mount: PaneMount;
  /** false면 살아 있되 보이지 않는다(keepAlive). 호스트가 `inert`로 격리한다. */
  readonly visible: boolean;
}

interface PaneStoreState {
  /** 레일 표면에 선 detail·aside 페인들. 순서가 곧 primary 오른쪽으로의 배치다. */
  readonly rail: readonly PaneInstance[];
  readonly focusedPaneId: string | null;
}

interface PaneStoreBucket {
  state: PaneStoreState;
  instanceSeq: number;
}

const EMPTY_PANE_STATE: PaneStoreState = { rail: [], focusedPaneId: null };
const listeners = createListenerSet();
const unboundBucket: PaneStoreBucket = { state: EMPTY_PANE_STATE, instanceSeq: 0 };

function getBucket(targetStore?: ServerStore | null): PaneStoreBucket {
  const store = targetStore === undefined ? getTransitionalServer() : targetStore;
  if (!store) return unboundBucket;
  return store.retain<PaneStoreBucket>(
    PANE_STORE_RETAIN_KEY,
    () => ({ state: EMPTY_PANE_STATE, instanceSeq: 0 }),
    (bucket) => {
      bucket.state = EMPTY_PANE_STATE;
      bucket.instanceSeq = 0;
    },
  );
}

function emit(bucket: PaneStoreBucket, next: PaneStoreState): void {
  bucket.state = next;
  listeners.emit();
}

export const subscribePaneStore = listeners.subscribe;

/** 활성 서버 전환 시 구독자가 새 서버의 페인 상태를 즉시 읽도록 알린다. */
export function notifyPaneStoreActiveServerChanged(): void {
  listeners.emit();
}

export function getPaneStoreSnapshot(targetStore?: ServerStore | null): PaneStoreState {
  return getBucket(targetStore).state;
}

/**
 * 페인을 연다. 이미 서 있으면 params만 갈아 끼운다 — 같은 자리에서 문서를 갈아타는 것이
 * 새 열을 세우는 것보다 훨씬 흔하고, 그때 본문이 재마운트되면 스크롤과 포커스를 잃는다.
 */
export function openPane(request: PaneOpenRequest, options: { readonly keepAlive?: boolean } = {}): void {
  const mount = request.mount ?? "rail";
  if (mount !== "rail") return; // 확대 표면은 expanded-surface 스토어가 소유한다.

  const bucket = getBucket();
  const state = bucket.state;
  const params = request.params ?? {};
  const existing = state.rail.find((instance) => instance.paneId === request.paneId);

  if (existing) {
    emit(bucket, {
      rail: state.rail.map((instance) => (instance.paneId === request.paneId
        ? { ...instance, params, visible: true }
        : instance)),
      focusedPaneId: request.focus === false ? state.focusedPaneId : request.paneId,
    });
    return;
  }

  bucket.instanceSeq += 1;
  const instance: PaneInstance = {
    paneId: request.paneId,
    instanceId: `pane-${bucket.instanceSeq}`,
    params,
    mount,
    visible: true,
  };
  emit(bucket, {
    rail: [...state.rail, instance],
    focusedPaneId: request.focus === false ? state.focusedPaneId : request.paneId,
  });
  void options;
}

/**
 * 페인을 닫는다. `keepAlive` 페인은 목록에 남되 보이지 않게 된다 — 본문이 살아 있어야 다음에
 * 열 때 읽던 자리로 돌아간다.
 */
export function closePane(
  paneId: string,
  options: { readonly keepAlive?: boolean; readonly onClose?: (ctx: PaneCloseContext) => void } = {},
): void {
  const bucket = getBucket();
  const state = bucket.state;
  const target = state.rail.find((instance) => instance.paneId === paneId);
  if (!target) return;

  const rail = options.keepAlive
    ? state.rail.map((instance) => (instance.paneId === paneId ? { ...instance, visible: false } : instance))
    : state.rail.filter((instance) => instance.paneId !== paneId);

  emit(bucket, {
    rail,
    focusedPaneId: state.focusedPaneId === paneId ? null : state.focusedPaneId,
  });
  // 인스턴스가 정리된 **뒤에** 알린다 — 통보를 받은 쪽이 상태를 되돌리며 다시 스토어를 읽으므로,
  // 먼저 부르면 아직 서 있는 자기 자신을 보게 된다.
  options.onClose?.({ paneId, params: target.params });
}

/**
 * 엔트리를 갈아탈 때 그 표면의 페인들을 정리한다. `keepAlive`를 선언한 것만 주차된 채 남는다.
 */
export function resetSurfacePanes(
  descriptors: ReadonlyMap<string, { readonly keepAlive?: boolean; readonly role?: string }>,
  arriving?: ReadonlySet<string>,
): void {
  const bucket = getBucket();
  const state = bucket.state;
  const exempt = (paneId: string) => arriving?.has(paneId) === true && descriptors.get(paneId)?.role === "primary";
  const rail = state.rail
    .filter((instance) => exempt(instance.paneId) || descriptors.get(instance.paneId)?.keepAlive === true)
    .map((instance) => (
      exempt(instance.paneId) || !instance.visible ? instance : { ...instance, visible: false }
    ));
  const unchanged = rail.length === state.rail.length
    && rail.every((instance, index) => instance === state.rail[index]);
  if (unchanged && state.focusedPaneId === null) return;
  emit(bucket, { rail, focusedPaneId: null });
}

/**
 * 같은 페인이 다른 대상으로 갈아탄다. **가시성은 건드리지 않는다.**
 */
export function replacePaneParams(
  paneId: string,
  params: Readonly<Record<string, string>>,
  role: PaneRole,
): void {
  const bucket = getBucket();
  const state = bucket.state;
  const target = state.rail.find((instance) => instance.paneId === paneId);
  if (target) {
    if (sameParams(target.params, params)) return;
    emit(bucket, {
      ...state,
      rail: state.rail.map((instance) => (instance.paneId === paneId ? { ...instance, params } : instance)),
    });
    return;
  }

  if (role !== "primary") return;

  emit(bucket, {
    rail: [...state.rail, {
      paneId,
      instanceId: `pane-primary-${paneId}`,
      params,
      mount: "rail",
      visible: true,
    }],
    focusedPaneId: state.focusedPaneId,
  });
}

function sameParams(a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => a[key] === b[key]);
}

export function focusPane(paneId: string): void {
  const bucket = getBucket();
  const state = bucket.state;
  if (state.focusedPaneId === paneId) return;
  emit(bucket, { ...state, focusedPaneId: paneId });
}

export function useRailPanes(): readonly PaneInstance[] {
  return useSyncExternalStore(subscribePaneStore, () => getPaneStoreSnapshot().rail, () => getPaneStoreSnapshot().rail);
}

export function useFocusedPaneId(): string | null {
  return useSyncExternalStore(
    subscribePaneStore,
    () => getPaneStoreSnapshot().focusedPaneId,
    () => getPaneStoreSnapshot().focusedPaneId,
  );
}

/** 테스트 전용 — 모듈 스코프 상태를 초기화한다. */
export function __resetPaneStoreForTests(): void {
  const active = getBucket();
  active.state = EMPTY_PANE_STATE;
  active.instanceSeq = 0;
  unboundBucket.state = EMPTY_PANE_STATE;
  unboundBucket.instanceSeq = 0;
}
