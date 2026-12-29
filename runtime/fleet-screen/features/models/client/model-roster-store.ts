import { useEffect, useSyncExternalStore } from "react";
import { MODEL_ROSTER_CHANGED_CHANNEL, MODEL_ROSTER_PATH, parseModelRoster, type ModelRoster, type ModelRosterTarget } from "@fleet-console/protocol/features/models/shared/models";
import { OBJECTIVE_CATALOG_CHANGED_EVENT } from "../../execution/client/objective-records.js";
import { launchProviderFromGroupId } from "./components/launch-provider-glyphs.js";
import type { ExperimentModelOption } from "@fleet-console/protocol/features/settings/shared/experiments";

import { subscribeConsoleChannel, subscribeConsoleReconnect } from "../../../core/client/src/integration/objective-records-sse.js";
import { isServerBootAuthorized } from "../../../core/client/src/runtime/server-boot.js";
import { getActiveServer, requestServer } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { registerConnectionSwitchReset } from "../../../core/client/src/runtime/store-classification.js";

/**
 * 모델 로스터의 브라우저 캐시 — 호스트 번들 안에 하나다. 플러그인은 `ctx.models`로, 코어 화면은 이 모듈로 읽는다.
 *
 * 다시 읽는 때는 넷이다: 모델 설정을 저장한 이 탭의 카탈로그 변경 이벤트, 서버 브로드캐스트(다른 탭·기기의 저장),
 * 스트림 재접속(단절 중 놓친 브로드캐스트), 화면 복귀. 새 값이 오기 전까지는 지난 값을 그대로 보인다.
 */

interface InflightRosterRequest {
  readonly promise: Promise<ModelRoster>;
  readonly generation: number;
  readonly originStore: ServerStore | null;
  readonly startedOpen: boolean;
}

const cache = new Map<ModelRosterTarget, ModelRoster>();
const inflight = new Map<ModelRosterTarget, InflightRosterRequest>();
const stale = new Set<ModelRosterTarget>();
/** 한 번이라도 읽기를 시작한 대상 — 첫 읽기가 진행 중이거나 실패해 캐시에 없어도 다시 읽기 신호를 받는다. */
const requested = new Set<ModelRosterTarget>();
/** 같은 전환 안에서 새 서버가 열린 뒤 이미 완료된 대상 — 지연된 전환 재연결 신호의 중복 재조회를 막는다. */
const loadedOpenInSwitch = new Set<ModelRosterTarget>();
const listeners = new Set<() => void>();
let wired = false;
let switchGeneration = 0;
let pendingSwitchReconnect = false;

function emit(): void {
  for (const listener of listeners) listener();
}

function resetModelRosterForSwitch(): void {
  switchGeneration += 1;
  pendingSwitchReconnect = true;
  const capturedGeneration = switchGeneration;
  queueMicrotask(() => {
    // unmount 뒤 정리 초기화처럼 활성 서버 없이 끝난 경우는 전환 재연결 합류를 남기지 않는다.
    if (capturedGeneration === switchGeneration && getActiveServer() === null) {
      pendingSwitchReconnect = false;
    }
  });
  cache.clear();
  inflight.clear();
  stale.clear();
  loadedOpenInSwitch.clear();
  // 언마운트되지 않는 소비자의 수요 집합(requested)은 남겨 전환 뒤 재연결 알림이 다시 읽게 한다.
  emit();
}

registerConnectionSwitchReset("models:model-roster", resetModelRosterForSwitch);

/** 캐시를 거치지 않고 그 서버의 로스터를 읽는다. */
export async function fetchModelRoster(target: ModelRosterTarget, server: ServerStore | null): Promise<ModelRoster> {
  const response = await requestServer(`${MODEL_ROSTER_PATH}?target=${target}`, undefined, server);
  if (!response.ok) throw new Error(`Model roster request failed: ${response.status}`);
  const body = await response.json() as { readonly roster?: unknown };
  // An older server can still offer retired gateway groups. Leave native and fallback groups alone.
  return parseModelRoster(body.roster).filter((group) =>
    !group.id.startsWith("provider:") || launchProviderFromGroupId(group.id) !== null);
}

function load(target: ModelRosterTarget, markStale = false): Promise<ModelRoster> {
  requested.add(target);
  const running = inflight.get(target);
  if (running) {
    // 변경·재연결 신호가 비행 중 요청과 겹치면 끝난 뒤 다시 읽고, 단순 조회 합류는 그대로 기다린다.
    if (markStale) stale.add(target);
    return running.promise;
  }
  const capturedGeneration = switchGeneration;
  const originStore = getActiveServer();
  if (originStore !== null && !isServerBootAuthorized(originStore)) return Promise.resolve([]);
  const startedOpen = originStore === null || originStore.connection.status.get() === "open";
  const request = fetchModelRoster(target, originStore)
    .then((roster) => {
      if (capturedGeneration !== switchGeneration || originStore !== getActiveServer()) return [];
      cache.set(target, roster);
      if (startedOpen && pendingSwitchReconnect) loadedOpenInSwitch.add(target);
      emit();
      return roster;
    })
    .catch(() => (capturedGeneration === switchGeneration && originStore === getActiveServer() ? cache.get(target) ?? [] : []))
    .finally(() => {
      if (capturedGeneration !== switchGeneration || originStore !== getActiveServer()) return;
      if (inflight.get(target)?.promise === request) inflight.delete(target);
      if (stale.delete(target)) void load(target, false);
    });
  inflight.set(target, { promise: request, generation: capturedGeneration, originStore, startedOpen });
  return request;
}

/**
 * 읽기를 시작한 적 있는 대상만 다시 읽는다 — 아무도 보지 않는 대상까지 미리 당기지 않는다. 캐시가 아니라 요청 기록을 도는
 * 이유: 첫 읽기가 진행 중이면 끝난 뒤 한 번 더 읽어야 하고(옛 응답이 바뀐 로스터를 덮지 않게), 실패했으면 재접속·화면 복귀·
 * 변경 신호에서 다시 읽어야 열린 선택기가 「읽는 중」에 갇히지 않는다.
 */
export function refreshModelRoster(): void {
  for (const target of requested) void load(target, true);
}

function handleConsoleReconnect(): void {
  const coalescingSwitch = pendingSwitchReconnect;
  pendingSwitchReconnect = false;
  const activeStore = getActiveServer();
  for (const target of requested) {
    if (coalescingSwitch) {
      if (loadedOpenInSwitch.has(target)) continue;
      const running = inflight.get(target);
      // 같은 전환 안에서 새 서버가 열린 뒤 이미 시작한 요청에는 합류만 하고 중복 재조회를 예약하지 않는다.
      if (running && running.generation === switchGeneration && running.originStore === activeStore && running.startedOpen) {
        continue;
      }
    }
    void load(target, true);
  }
  loadedOpenInSwitch.clear();
}

function wire(): void {
  if (wired || typeof window === "undefined") return;
  wired = true;
  // 다른 탭·기기에서 저장한 변경. 운영 카탈로그(새 세션·캔버스)도 같은 이벤트로 다시 읽게 창 이벤트로 넘긴다 —
  // 이 탭의 저장 경로가 이미 쓰는 신호라 받는 쪽은 출처를 가리지 않는다.
  subscribeConsoleChannel(MODEL_ROSTER_CHANGED_CHANNEL, () => window.dispatchEvent(new Event(OBJECTIVE_CATALOG_CHANGED_EVENT)));
  window.addEventListener(OBJECTIVE_CATALOG_CHANGED_EVENT, refreshModelRoster);
  subscribeConsoleReconnect(handleConsoleReconnect);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") refreshModelRoster();
  });
}

/**
 * 앱 시작 때 한 번 — 다른 탭·기기에서 바꾼 로스터 브로드캐스트를 듣는다. 선택기가 하나도 열려 있지 않아도 운영 카탈로그
 * (새 세션·채팅 좌표·캔버스)가 같은 신호로 다시 읽어야 하기 때문이다.
 */
export function installModelRosterSync(): void {
  wire();
}

/** 지금 캐시된 로스터. 부수효과가 없다 — 아직 읽지 않았으면 null이다(읽기는 `loadModelRoster`가 시작한다). */
export function readModelRoster(target: ModelRosterTarget): ModelRoster | null {
  return cache.get(target) ?? null;
}

export function loadModelRoster(target: ModelRosterTarget): Promise<ModelRoster> {
  wire();
  const cached = cache.get(target);
  return cached ? Promise.resolve(cached) : load(target, false);
}

export function subscribeModelRoster(listener: () => void): () => void {
  wire();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 코어 화면의 로스터 구독 — 첫 마운트가 읽기를 시작하고, 바뀌면 다시 그린다. 읽기 전에는 null. */
export function useModelRoster(target: ModelRosterTarget): ModelRoster | null {
  useEffect(() => {
    wire();
    void loadModelRoster(target);
  }, [target]);
  return useSyncExternalStore(subscribeModelRoster, () => cache.get(target) ?? null, () => null);
}

/** 옛 `ExperimentModelOption` 모양 — deprecated `experiments.modelOptions()`와 이행 중인 화면만 쓴다. */
export function rosterModelOptions(roster: ModelRoster): readonly ExperimentModelOption[] {
  return roster.flatMap((group) => {
    const provider = launchProviderFromGroupId(group.id) ?? undefined;
    return group.rows.map((row) => ({
      id: row.launch.model ?? row.id,
      label: row.label,
      ...(provider ? { provider } : {}),
      ...(row.contextWindow ? { contextWindow: row.contextWindow } : {}),
      effortLevels: row.chips?.map((chip) => chip.id) ?? [],
    }));
  });
}
