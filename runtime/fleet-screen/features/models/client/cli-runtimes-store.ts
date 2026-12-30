import { useCallback, useEffect, useSyncExternalStore } from "react";
import {
  CLI_RUNTIMES_CHANGED_CHANNEL,
  isCliRuntimeId,
  type CliRuntimeActionKind,
  type CliRuntimeActionPhase,
  type CliRuntimeErrorCode,
  type CliRuntimeId,
  type CliRuntimeItemDto,
  type CliRuntimesSnapshotDto,
} from "@fleet-console/protocol/features/models/shared/cli-runtimes";

import { subscribeServerConsoleChannel, subscribeServerConsoleReconnect } from "../../../core/client/src/integration/objective-records-sse.js";
import { useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import { createServerBucket } from "../../../core/client/src/runtime/server-bucket.js";
import { isNoActiveConnectionError, type ServerStore } from "../../../core/client/src/runtime/server-store.js";

/**
 * 모델 페이지 「CLI 런타임」 탭 스토어 — 서버별(`models:cli-runtimes`) 버킷.
 *
 * - 조회(`GET /api/v1/models/cli-runtimes`)는 탭 진입·「다시 확인」·SSE 변경 알림·진행 중 폴백 폴링만 부른다.
 * - 설치·업데이트(`POST .../action`)는 사람이 누른 단추(`runCliRuntimeAction`)만 부른다.
 * - 응답은 요청을 시작한 서버의 버킷에만 기록하므로 다른 머신의 상태와 섞이지 않는다.
 */

const CLI_RUNTIMES_PATH = "/api/v1/models/cli-runtimes";

/** 서버가 응답하지 못한 요청 오류. 계약의 오류 코드와 같은 자리(행 복구 영역)에 보인다. */
export type CliRuntimeClientErrorCode = CliRuntimeErrorCode | "request_failed" | "forbidden";

export interface CliRuntimeLocalError {
  readonly kind: CliRuntimeActionKind;
  readonly code: CliRuntimeClientErrorCode;
}

export interface CliRuntimesStoreState {
  readonly snapshot: CliRuntimesSnapshotDto | null;
  /** 첫 조회 또는 「다시 확인」 진행 중. */
  readonly loading: boolean;
  /** 조회 자체가 실패했다(권한·경로 없음 포함). */
  readonly unavailable: boolean;
  /** 요청을 보냈지만 서버 스냅숏이 아직 진행 단계를 보여 주지 않은 행. */
  readonly pending: Readonly<Partial<Record<CliRuntimeId, CliRuntimeActionKind>>>;
  /** 서버가 요청을 받지 않았을 때(409·403·네트워크)의 행별 오류. */
  readonly requestErrors: Readonly<Partial<Record<CliRuntimeId, CliRuntimeLocalError>>>;
}

interface CliRuntimesBucket {
  state: CliRuntimesStoreState;
  generation: number;
  readonly listeners: Set<() => void>;
}

const INITIAL: CliRuntimesStoreState = { snapshot: null, loading: false, unavailable: false, pending: {}, requestErrors: {} };

const bucket = createServerBucket<CliRuntimesBucket>({
  key: "models:cli-runtimes",
  create: () => ({ state: INITIAL, generation: 0, listeners: new Set() }),
  dispose: (entry) => {
    entry.generation += 1;
    entry.state = INITIAL;
    entry.listeners.clear();
  },
});

function patch(target: CliRuntimesBucket, next: Partial<CliRuntimesStoreState>): void {
  target.state = { ...target.state, ...next };
  for (const listener of [...target.listeners]) listener();
}

export const CLI_RUNTIME_PROGRESS_PHASES: readonly CliRuntimeActionPhase[] = ["starting", "downloading", "installing", "verifying"];

export function isCliRuntimeInProgress(item: CliRuntimeItemDto): boolean {
  return CLI_RUNTIME_PROGRESS_PHASES.includes(item.action.phase);
}

function isSnapshot(value: unknown): value is CliRuntimesSnapshotDto {
  const data = value as Partial<CliRuntimesSnapshotDto> | null;
  return Boolean(data) && typeof data === "object" && typeof data!.canManage === "boolean" && Array.isArray(data!.runtimes)
    && data!.runtimes.every((item) => isCliRuntimeId((item as Partial<CliRuntimeItemDto> | null)?.id) && typeof item.action?.phase === "string");
}

/** 새 스냅숏이 진행·오류 단계를 보여 주면 그 행의 낙관적 표시와 요청 오류를 내려놓는다. */
function settle(state: CliRuntimesStoreState, snapshot: CliRuntimesSnapshotDto): Partial<CliRuntimesStoreState> {
  const pending = { ...state.pending };
  for (const item of snapshot.runtimes) {
    if (item.action.phase !== "idle") delete pending[item.id];
  }
  return { snapshot, pending, unavailable: false };
}

/** GET 조회만 한다. `refresh`는 「다시 확인」이 서버 캐시를 건너뛰게 한다. 절대 설치·업데이트를 시작하지 않는다. */
export async function loadCliRuntimes(options: { readonly refresh?: boolean; readonly quiet?: boolean }, server: ServerStore | null): Promise<void> {
  const target = bucket.of(server);
  if (!server) return;
  const generation = ++target.generation;
  if (!options.quiet) patch(target, { loading: true });
  try {
    const response = await server.request(options.refresh ? `${CLI_RUNTIMES_PATH}?refresh=1` : CLI_RUNTIMES_PATH, { method: "GET" });
    const data: unknown = response.ok ? await response.json() : null;
    if (generation !== target.generation) return;
    if (!isSnapshot(data)) {
      patch(target, { loading: false, unavailable: target.state.snapshot === null });
      return;
    }
    patch(target, { ...settle(target.state, data), loading: false });
  } catch (error) {
    if (generation !== target.generation) return;
    const switched = isNoActiveConnectionError(error);
    patch(target, { loading: false, unavailable: !switched && target.state.snapshot === null });
  }
}

function requestErrorCode(status: number, body: unknown): CliRuntimeClientErrorCode {
  const code = (body as { readonly error?: unknown } | null)?.error;
  if (status === 403) return code === "local_only" ? "local_only" : "forbidden";
  if (status === 401) return "forbidden";
  if (status === 409 && (code === "busy" || code === "missing" || code === "unsupported_platform")) return code;
  return "request_failed";
}

/** 사람이 누른 「설치」·「업데이트」 단추 전용. 조회 경로나 자동 효과에서 부르지 않는다. */
export async function runCliRuntimeAction(id: CliRuntimeId, action: CliRuntimeActionKind, server: ServerStore | null): Promise<void> {
  const target = bucket.of(server);
  if (!server || target.state.pending[id]) return;
  const current = target.state.snapshot?.runtimes.find((item) => item.id === id);
  if (!target.state.snapshot?.canManage || (current && isCliRuntimeInProgress(current))) return;
  const { [id]: _cleared, ...requestErrors } = target.state.requestErrors;
  patch(target, { pending: { ...target.state.pending, [id]: action }, requestErrors });
  let failure: CliRuntimeClientErrorCode | null = null;
  try {
    const response = await server.request(`${CLI_RUNTIMES_PATH}/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, action }),
    });
    const data: unknown = await response.json().catch(() => null);
    if (response.ok && isSnapshot(data)) {
      // 조회가 진행 중이었다면 그 응답보다 이 스냅숏이 새롭다.
      target.generation += 1;
      patch(target, { ...settle(target.state, data), loading: false });
      if (data.runtimes.find((item) => item.id === id)?.action.phase === "idle") {
        const { [id]: _done, ...pending } = target.state.pending;
        patch(target, { pending });
      }
      return;
    }
    failure = response.ok ? "request_failed" : requestErrorCode(response.status, data);
  } catch (error) {
    if (isNoActiveConnectionError(error)) {
      const { [id]: _gone, ...pending } = target.state.pending;
      patch(target, { pending });
      return;
    }
    const status = (error as { readonly status?: unknown } | null)?.status;
    failure = typeof status === "number" ? requestErrorCode(status, (error as { readonly body?: unknown }).body) : "request_failed";
  }
  const { [id]: _failed, ...pending } = target.state.pending;
  patch(target, { pending, requestErrors: { ...target.state.requestErrors, [id]: { kind: action, code: failure } } });
}

/** 탭 머리 숫자처럼 읽기만 하는 자리. 비어 있으면 한 번 GET 조회한다. */
export function useCliRuntimesState(): CliRuntimesStoreState {
  const machine = useMachine();
  const subscribe = useCallback((listener: () => void) => {
    const { listeners } = bucket.of(machine);
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, [machine]);
  const read = useCallback(() => bucket.of(machine).state, [machine]);
  const state = useSyncExternalStore(subscribe, read, read);
  useEffect(() => {
    const current = bucket.of(machine).state;
    if (!current.snapshot && !current.loading) void loadCliRuntimes({}, machine);
  }, [machine]);
  return state;
}

const POLL_MS = 2_000;

/**
 * 탭 본문이 쓰는 실시간 구독. SSE 변경 알림과 재연결 때 다시 조회하고,
 * 진행 중인 행이 있는 동안에만 약 2초 폴백 폴링을 돈다(완료·언마운트 시 즉시 멈춘다).
 */
export function useCliRuntimesLive(): CliRuntimesStoreState {
  const machine = useMachine();
  const state = useCliRuntimesState();
  useEffect(() => {
    // 탭 진입: 페이지 머리 숫자가 이미 읽어 둔 스냅숏이 있으면 조용히 한 번 더 GET으로 맞춘다.
    const current = bucket.of(machine).state;
    if (current.snapshot && !current.loading) void loadCliRuntimes({ quiet: true }, machine);
  }, [machine]);
  useEffect(() => {
    const reload = () => { void loadCliRuntimes({ quiet: true }, machine); };
    if (!machine) return;
    const offChange = subscribeServerConsoleChannel(machine, CLI_RUNTIMES_CHANGED_CHANNEL, reload);
    const offReconnect = subscribeServerConsoleReconnect(machine, reload);
    return () => { offChange(); offReconnect(); };
  }, [machine]);
  const busy = Object.keys(state.pending).length > 0 || (state.snapshot?.runtimes.some(isCliRuntimeInProgress) ?? false);
  useEffect(() => {
    if (!busy) return;
    const timer = window.setInterval(() => { void loadCliRuntimes({ quiet: true }, machine); }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [machine, busy]);
  return state;
}

/** 「다시 확인」(GET `?refresh=1`만)과 사람이 누른 설치·업데이트. */
export function useCliRuntimesCommands(): {
  readonly recheck: () => void;
  readonly run: (id: CliRuntimeId, action: CliRuntimeActionKind) => void;
} {
  const machine = useMachine();
  return {
    recheck: useCallback(() => { void loadCliRuntimes({ refresh: true }, machine); }, [machine]),
    run: useCallback((id: CliRuntimeId, action: CliRuntimeActionKind) => { void runCliRuntimeAction(id, action, machine); }, [machine]),
  };
}
