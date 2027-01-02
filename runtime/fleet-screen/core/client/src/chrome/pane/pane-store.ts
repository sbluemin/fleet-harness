import { useSyncExternalStore } from "react";

import type { PaneOpenRequest } from "../../../../../features/workbench/shared/pane.js";
import { createListenerSet } from "../../integration/listener-set.js";
import { getFleetLead, subscribeFleetLead } from "../../runtime/fleet.js";
import { createServerBucket } from "../../runtime/server-bucket.js";

/**
 * 페인마다 기억하는 주소(params). 화면의 틀이라 함대의 대표에 하나만 둔다.
 *
 * 페인은 엔트리가 열리면 자동으로 선다. 여기에는 `replaceParams`로 주소를 얻었거나 팔레트·딥링크가 착지 params를
 * 심은 페인만 있다. 패널을 닫아도 주소는 남아 다시 열 때 그 자리로 돌아간다.
 */

export const PANE_STORE_RETAIN_KEY = "core:pane";

export type PaneParams = Readonly<Record<string, string>>;

export interface PaneInstance {
  readonly paneId: string;
  readonly params: PaneParams;
}

interface PaneStoreBucket {
  instances: readonly PaneInstance[];
}

const NO_INSTANCES: readonly PaneInstance[] = [];
const listeners = createListenerSet();
const buckets = createServerBucket<PaneStoreBucket>({
  key: PANE_STORE_RETAIN_KEY,
  create: () => ({ instances: NO_INSTANCES }),
  dispose: (bucket) => { bucket.instances = NO_INSTANCES; },
});

const getBucket = (): PaneStoreBucket => buckets.of(getFleetLead());
subscribeFleetLead(listeners.emit);

function emit(next: readonly PaneInstance[]): void {
  getBucket().instances = next;
  listeners.emit();
}

export function getPaneInstances(): readonly PaneInstance[] {
  return getBucket().instances;
}

export function getPaneParams(paneId: string): PaneParams | undefined {
  return getBucket().instances.find((instance) => instance.paneId === paneId)?.params;
}

function setPaneParams(paneId: string, params: PaneParams): void {
  const current = getBucket().instances;
  const next = { paneId, params };
  emit(current.some((instance) => instance.paneId === paneId)
    ? current.map((instance) => (instance.paneId === paneId ? next : instance))
    : [...current, next]);
}

/** 착지할 params를 심는다. 이미 선 페인이면 params만 갈아 끼운다 — 본문이 재마운트되면 스크롤과 포커스를 잃는다. */
export function openPane(request: PaneOpenRequest): void {
  setPaneParams(request.paneId, request.params ?? {});
}

/** 페인의 주소를 잊는다. */
export function closePane(paneId: string): void {
  const current = getBucket().instances;
  const next = current.filter((instance) => instance.paneId !== paneId);
  if (next.length !== current.length) emit(next);
}

/** 같은 페인이 다른 대상으로 갈아탄다. 값이 같으면 알리지 않는다. */
export function replacePaneParams(paneId: string, params: PaneParams): void {
  const current = getPaneParams(paneId);
  if (current && sameParams(current, params)) return;
  setPaneParams(paneId, params);
}

function sameParams(a: PaneParams, b: PaneParams): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => a[key] === b[key]);
}

export function usePaneParams(paneId: string | undefined): PaneParams | undefined {
  const read = () => (paneId === undefined ? undefined : getPaneParams(paneId));
  return useSyncExternalStore(listeners.subscribe, read, read);
}

/** 테스트 전용 — 모듈 스코프 상태를 초기화한다. */
export function __resetPaneStoreForTests(): void {
  getBucket().instances = NO_INSTANCES;
  buckets.unbound.instances = NO_INSTANCES;
}
