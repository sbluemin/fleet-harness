import type { BrowserExecutionHost, BrowserSurfaceModeKind } from "@fleet-console/protocol/desktop/browser-surface";
import * as React from "react";

import { getScreenSlots } from "../../../core/client/src/runtime/screen-runtime.js";
import { getFleetMachines, onEveryMachine } from "../../../core/client/src/runtime/fleet.js";
import { useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import { isServerBootAuthorized } from "../../../core/client/src/runtime/server-boot.js";
import { createServerBucket } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { resolveBrowserSurfaceMode } from "./browser-page-slot.js";

/**
 * 플릿 브라우저의 크롬(주소줄·탭 레일·메뉴·주석)은 Desktop 셸이 그린다. 이 모듈이 아는 것은 Console 쪽에 남은 두 가지뿐이다:
 * 이 Console 에서 브라우저를 열 수 있는가(지구본이 읽는다), 그리고 Desktop 이 넘긴 이미지를 받을 입력창 손잡이.
 */

// ---------- 플러그인 대화의 스크린샷 첨부 ----------

/**
 * 지금 보는 플러그인 대화(사령관 등)의 입력창 손잡이. 이 대화는 활성 Objective 가 아니라서 분리 창이 Objective 로는 첨부 대상을 찾지 못한다 —
 * 대화 칸(ConversationStage)이 그 대화가 서 있는 동안만 여기에 올리고, 떠나면 거둔다. 분리 창은 활성 Objective 가 없을 때만 이것을 쓴다.
 */
let pluginAttach: ((files: readonly File[]) => void) | null = null;
const pluginAttachListeners = new Set<() => void>();

/** 올린 손잡이를 돌려준다 — 거둘 때는 자기가 올린 것일 때만 비운다(다른 대화가 이미 바꿔 놓았으면 그대로 둔다). */
export function publishBrowserPluginAttach(attach: (files: readonly File[]) => void): () => void {
  pluginAttach = attach;
  for (const listener of pluginAttachListeners) listener();
  return () => {
    if (pluginAttach !== attach) return;
    pluginAttach = null;
    for (const listener of pluginAttachListeners) listener();
  };
}

const subscribePluginAttach = (listener: () => void) => { pluginAttachListeners.add(listener); return () => { pluginAttachListeners.delete(listener); }; };

export function useBrowserPluginAttach(): ((files: readonly File[]) => void) | null {
  return React.useSyncExternalStore(subscribePluginAttach, () => pluginAttach, () => null);
}

// ---------- 브라우저를 열 수 있는가 ----------

/**
 * 못 여는 까닭. `desktop_required` 는 관리 Desktop 이 없거나 그 연결이 끊긴 것이다.
 * 어느 화면인지는 `surfaceMode` 가 말한다. `native` 는 관리 Desktop, `remote` 는 원격 조작 자격이 있는 Desktop,
 * `viewer` 는 보기 전용이다. 웹에는 브라우저 뷰가 없다.
 */
export type BrowserUnavailableReason = "desktop_required";
/** 표면 종류는 Desktop 프로토콜이 선언한 값을 그대로 쓴다 — Console 화면은 자기 사본을 두지 않는다. */
export type BrowserSurfaceMode = BrowserSurfaceModeKind;
/** 실행 호스트도 Desktop 프로토콜의 계약 하나뿐이다. */
export type { BrowserExecutionHost } from "@fleet-console/protocol/desktop/browser-surface";
/** 아직 묻지 않았거나 답을 못 받았으면 null — 그때는 문을 닫지 않는다(모르는 것을 못 쓰는 것으로 보이지 않게). */
export type BrowserEngineState = {
  readonly available: boolean;
  readonly reason?: BrowserUnavailableReason;
  readonly surfaceMode: BrowserSurfaceMode;
  readonly executionHost: BrowserExecutionHost;
} | null;

const UNMANAGED_HOST: BrowserExecutionHost = { managed: false, connected: false, status: "unmanaged", hostLabel: null, platform: null, accessPath: null };

interface EngineBucket {
  state: BrowserEngineState;
  askedAt: number;
  inflight: Promise<void> | null;
  readonly listeners: Set<() => void>;
}

const buckets = createServerBucket<EngineBucket>({
  key: "browser:engine",
  create: () => ({ state: null, askedAt: 0, inflight: null, listeners: new Set() }),
  dispose: (bucket) => bucket.listeners.clear(),
});
/** 패널이 열려 있지 않은 동안에도 다른 화면이 붙었다 떠난 사실을 글리프가 따라가는 간격. */
const ENGINE_RECHECK_MS = 10_000;

function sameEngine(current: BrowserEngineState, next: Exclude<BrowserEngineState, null>): boolean {
  if (current === null) return false;
  return current.available === next.available && current.reason === next.reason && current.surfaceMode === next.surfaceMode
    && current.executionHost.status === next.executionHost.status && current.executionHost.hostLabel === next.executionHost.hostLabel
    && current.executionHost.accessPath === next.executionHost.accessPath && current.executionHost.connected === next.executionHost.connected
    && current.executionHost.machineOff === next.executionHost.machineOff;
}

/** 스트림으로 같은 사실을 들은 쪽(패널)이 알려 준다 — 글리프가 다음 물음까지 기다리지 않게. */
export function publishBrowserEngine(next: Exclude<BrowserEngineState, null>, server: ServerStore | null): void {
  const bucket = buckets.of(server);
  if (sameEngine(bucket.state, next)) return;
  bucket.state = next;
  for (const listener of [...bucket.listeners]) listener();
}

/** 왜 못 여는지. 머신 관리에서 꺼 둔 것은 연결이 끊긴 것이 아니다. */
export function browserHostReason(host: BrowserExecutionHost): "terminal.browser.machineOff" | "terminal.browser.managerDisconnected" | "terminal.browser.unmanaged" | null {
  if (host.machineOff) return "terminal.browser.machineOff";
  return host.status === "manager_disconnected" ? "terminal.browser.managerDisconnected" : host.status === "unmanaged" ? "terminal.browser.unmanaged" : null;
}

export function readBrowserEngineBody(body: { readonly available?: unknown; readonly reason?: unknown; readonly surfaceMode?: unknown; readonly executionHost?: Partial<BrowserExecutionHost> | null }, server: ServerStore | null): Exclude<BrowserEngineState, null> | null {
  if (typeof body.available !== "boolean") return null;
  const reported = body.executionHost;
  const executionHost: BrowserExecutionHost = reported && (reported.status === "connected" || reported.status === "manager_disconnected" || reported.status === "unmanaged")
    ? {
      managed: reported.managed === true,
      connected: reported.connected === true,
      status: reported.status,
      hostLabel: typeof reported.hostLabel === "string" ? reported.hostLabel : null,
      platform: reported.platform === "darwin" || reported.platform === "win32" || reported.platform === "linux" ? reported.platform : null,
      accessPath: reported.accessPath === "loopback" || reported.accessPath === "wsl" ? reported.accessPath : null,
      ...(reported.machineOff === true ? { machineOff: true as const } : {}),
    }
    : body.available ? { ...UNMANAGED_HOST, managed: true, connected: true, status: "connected" } : UNMANAGED_HOST;
  const surfaceMode: BrowserSurfaceMode = body.surfaceMode === "native" || body.surfaceMode === "remote" || body.surfaceMode === "viewer"
    ? body.surfaceMode
    : resolveBrowserSurfaceMode(
      getScreenSlots()?.pages ?? null,
      server?.kind ?? "home",
      null,
    );
  return body.available ? { available: true, surfaceMode, executionHost } : { available: false, reason: "desktop_required", surfaceMode, executionHost };
}

export function refreshBrowserEngine(server: ServerStore): void {
  void (buckets.of(server).inflight ?? Promise.resolve()).then(() => askEngine(server));
}

function askEngine(server: ServerStore): void {
  // 웹·원격도 서버의 surfaceMode 를 따른다 — 링크 안내와 지구본의 까닭이 그 값을 읽는다.
  const bucket = buckets.of(server);
  if (bucket.inflight || !isServerBootAuthorized(server)) return;
  bucket.askedAt = Date.now();
  bucket.inflight = Promise.resolve()
    .then(() => server.request("/api/v1/browser"))
    .then(async (response) => {
      if (!response?.ok) return;
      const next = readBrowserEngineBody(await response.json() as Parameters<typeof readBrowserEngineBody>[0], server);
      if (next) publishBrowserEngine(next, server);
    })
    .catch(() => undefined)
    .finally(() => { bucket.inflight = null; });
}

/** 전역 호스트(`BrowserSessionHost`) 한 곳에서만 함대의 머신마다 묻는다 — 개별 소비 컴포넌트가 부수 요청을 내지 않게 한다. */
export function watchBrowserEngine(): () => void {
  const offMachines = onEveryMachine((server) => {
    askEngine(server);
    return server.subscribeStatus((status) => { if (status === "open") refreshBrowserEngine(server); });
  });
  if (typeof document === "undefined") return offMachines;
  // 보는 화면이 있거나 아직 답을 못 받은 머신만 주기로 다시 묻는다.
  const recheck = () => {
    if (document.visibilityState !== "visible") return;
    for (const server of getFleetMachines()) {
      const bucket = buckets.of(server);
      if ((bucket.listeners.size > 0 || bucket.state === null) && Date.now() - bucket.askedAt > ENGINE_RECHECK_MS) askEngine(server);
    }
  };
  document.addEventListener("visibilitychange", recheck);
  const timer = setInterval(recheck, ENGINE_RECHECK_MS);
  return () => { offMachines(); document.removeEventListener("visibilitychange", recheck); clearInterval(timer); };
}

/** 문서 수준 라우터가 쓰는 가용성 스냅샷 — 아직 묻지 못했으면 null(모르는 것을 못 쓰는 것으로 보지 않는다). */
export function getBrowserEngineSnapshot(server: ServerStore | null): BrowserEngineState {
  return buckets.of(server).state;
}

/** 가장 가까운 `MachineScope`의 머신에서 브라우저를 열 수 있는지. 캡션의 지구본 문은 이것으로 닫히고 열린다. */
export function useBrowserEngine(): BrowserEngineState {
  const machine = useMachine();
  const subscribe = React.useCallback((listener: () => void) => {
    const { listeners } = buckets.of(machine);
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, [machine]);
  const read = React.useCallback(() => getBrowserEngineSnapshot(machine), [machine]);
  return React.useSyncExternalStore(subscribe, read, () => null);
}
