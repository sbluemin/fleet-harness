import { useCallback, useSyncExternalStore } from "react";

import { getViewModeSnapshot } from "../../../../core/client/src/integration/view-mode-store.js";
import { useOptionalActiveServerStore } from "../../../../core/client/src/runtime/screen-context.js";
import type { KeyValueStore, SubscribableKeyValueStore } from "../../../../core/client/src/runtime/screen-storage.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import {
  getTransitionalStorage,
  hasTransitionalStorage,
  subscribeTransitionalServer,
} from "../../../../core/client/src/runtime/transitional/index.js";
import { getGlobalSettingsStoreState } from "../../../settings/client/global-settings-store.js";
import { setContextFlyout } from "../conversation/context-rail/store.js";
import { getConversationSurface, subscribeConversationSurface } from "../conversation/conversation-surface-store.js";
import { isCommandBoardEnabled, subscribeCommandBoardEnabled } from "./command-board-experiment.js";

/**
 * 지휘판(Command Board) 클라이언트 상태 — 좌측 사이드바 상단 고정 행과 ⌘B, 우측 컨텍스트 레일 딥링크가
 * 함께 여닫는다. 모든 사령관의 목표를 4열(시작 전 · 진행 중 · 검토 대기 · 완료)과 3종 보기(보드 · 사령관별 · 검토 대기함)로
 * 보여 주며, 사령관·지휘관 대화로 옮겨 가면 자동으로 닫혀 대화가 가운데 칸에 선다.
 *
 * - `open`·`selectedCommodores`·대화 표면 nonce 기준선은 서버별 `ServerStore.retain("workspace:command-board")`에 보존한다.
 * - `viewMode`는 기기 선호라 `storage.device`에 옛 키 이름 그대로 저장한다.
 */

export type CommandBoardViewMode = "unified" | "commodore" | "triage";

export const COMMAND_BOARD_RETAIN_KEY = "workspace:command-board";
const VIEW_MODE_KEY = "fleet-console.commandBoard.viewMode";

function readDeviceStorage(): SubscribableKeyValueStore | null {
  return hasTransitionalStorage() ? getTransitionalStorage().device : null;
}

function readViewModeFromStorage(device: KeyValueStore | null): CommandBoardViewMode {
  try {
    const stored = device?.get(VIEW_MODE_KEY) ?? null;
    return stored === "unified" || stored === "commodore" || stored === "triage" ? stored : "unified";
  } catch {
    return "unified";
  }
}

function writeSavedViewMode(mode: CommandBoardViewMode): void {
  try {
    readDeviceStorage()?.set(VIEW_MODE_KEY, mode);
  } catch {
    // 저장이 막혀도 이번 세션의 선택은 유지한다.
  }
}

export interface CommandBoardStoreState {
  readonly open: boolean;
  readonly viewMode: CommandBoardViewMode;
  readonly selectedCommodores: ReadonlySet<string>;
}

const EMPTY_SET: ReadonlySet<string> = new Set();

let loadedFromDevice: SubscribableKeyValueStore | null = readDeviceStorage();
let deviceViewMode: CommandBoardViewMode = readViewModeFromStorage(loadedFromDevice);

function hydrateDeviceViewModeIfNeeded(): void {
  const device = readDeviceStorage();
  if (!device || device === loadedFromDevice) return;
  loadedFromDevice = device;
  deviceViewMode = readViewModeFromStorage(device);
}

interface CommandBoardBucket {
  readonly server: ServerStore | null;
  open: boolean;
  selectedCommodores: ReadonlySet<string>;
  lastSurfaceNonce: number;
  snapshot: CommandBoardStoreState;
}

function makeSnapshot(open: boolean, selectedCommodores: ReadonlySet<string>): CommandBoardStoreState {
  return {
    open,
    viewMode: deviceViewMode,
    selectedCommodores,
  };
}

function createBucket(server: ServerStore | null): CommandBoardBucket {
  return {
    server,
    open: false,
    selectedCommodores: EMPTY_SET,
    lastSurfaceNonce: getConversationSurface(server)?.nonce ?? 0,
    snapshot: makeSnapshot(false, EMPTY_SET),
  };
}

function disposeBucket(bucket: CommandBoardBucket): void {
  bucket.open = false;
  bucket.selectedCommodores = EMPTY_SET;
  bucket.snapshot = makeSnapshot(false, EMPTY_SET);
}

const unboundBucket = createBucket(null);
const listeners = new Set<() => void>();
let activeServer: ServerStore | null = null;

function resolveBucket(target?: ServerStore | null): CommandBoardBucket {
  const server = target === undefined ? activeServer : target;
  if (!server) return unboundBucket;
  return server.retain(COMMAND_BOARD_RETAIN_KEY, () => createBucket(server), disposeBucket);
}

function readBucketSnapshot(bucket: CommandBoardBucket): CommandBoardStoreState {
  hydrateDeviceViewModeIfNeeded();
  if (bucket.snapshot.viewMode !== deviceViewMode) {
    bucket.snapshot = { ...bucket.snapshot, viewMode: deviceViewMode };
  }
  return bucket.snapshot;
}

function emit(): void {
  for (const listener of [...listeners]) listener();
}

function updateBucket(
  bucket: CommandBoardBucket,
  patch: { readonly open?: boolean; readonly selectedCommodores?: ReadonlySet<string> },
): void {
  const nextOpen = patch.open ?? bucket.open;
  const nextSelected = patch.selectedCommodores ?? bucket.selectedCommodores;
  bucket.open = nextOpen;
  bucket.selectedCommodores = nextSelected;
  bucket.snapshot = makeSnapshot(nextOpen, nextSelected);
  if (bucket.server === activeServer) emit();
}

function isCommandBoardEnabledFor(server: ServerStore | null): boolean {
  return server !== null
    ? getGlobalSettingsStoreState(server).state?.experiments.commandBoard === true
    : isCommandBoardEnabled();
}

subscribeTransitionalServer((nextStore) => {
  if (activeServer === nextStore) return;
  activeServer = nextStore;
  if (nextStore !== null) {
    const bucket = resolveBucket(nextStore);
    if (bucket.open && !isCommandBoardEnabledFor(nextStore)) {
      bucket.open = false;
      bucket.snapshot = makeSnapshot(false, bucket.selectedCommodores);
    }
  }
  emit();
});

// 사령관·TF·시작 전 목표 등 플러그인 대화가 같은 서버에서 새로 열리면 지휘판을 닫아 대화가 바로 보이게 한다.
// 서버 전환으로 다른 서버의 보존 표면이 보이는 경우는 서버별 nonce 비교로 걸러, 돌아온 서버의 지휘판을 닫지 않는다.
subscribeConversationSurface(() => {
  const server = activeServer;
  const bucket = resolveBucket(server);
  const current = getConversationSurface(server);
  const nextNonce = current?.nonce ?? 0;
  const openedNewSurface = current !== null && nextNonce !== bucket.lastSurfaceNonce;
  bucket.lastSurfaceNonce = nextNonce;
  if (openedNewSurface && bucket.open) {
    updateBucket(bucket, { open: false });
  }
});

// 실험이 꺼지면 열려 있던 해당 서버의 보드도 닫는다 — 꺼진 기능의 화면이 가운데 칸에 남지 않게.
subscribeCommandBoardEnabled(() => {
  const server = activeServer;
  const bucket = resolveBucket(server);
  if (bucket.open && !isCommandBoardEnabledFor(server)) {
    updateBucket(bucket, { open: false });
  }
});

export function getCommandBoardState(targetServer?: ServerStore | null): CommandBoardStoreState {
  return readBucketSnapshot(resolveBucket(targetServer));
}

export function subscribeCommandBoard(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useCommandBoardState(): CommandBoardStoreState {
  const contextServer = useOptionalActiveServerStore();
  const getSnapshot = useCallback(
    () => readBucketSnapshot(resolveBucket(contextServer ?? undefined)),
    [contextServer],
  );
  return useSyncExternalStore(subscribeCommandBoard, getSnapshot, getSnapshot);
}

export function isCommandBoardOpen(targetServer?: ServerStore | null): boolean {
  return resolveBucket(targetServer).open;
}

export function useCommandBoardOpen(): boolean {
  const contextServer = useOptionalActiveServerStore();
  const getSnapshot = useCallback(
    () => resolveBucket(contextServer ?? undefined).open,
    [contextServer],
  );
  return useSyncExternalStore(subscribeCommandBoard, getSnapshot, () => false);
}

export function openCommandBoard(
  options?: { readonly commodoreId?: string },
  targetServer?: ServerStore | null,
): boolean {
  const server = targetServer === undefined ? activeServer : targetServer;
  if (getViewModeSnapshot().effective === "mobile" || !isCommandBoardEnabledFor(server)) return false;
  const bucket = resolveBucket(server);
  setContextFlyout(null, server);
  const commodoreId = options?.commodoreId;
  if (commodoreId) {
    updateBucket(bucket, { open: true, selectedCommodores: new Set([commodoreId]) });
    return true;
  }
  if (!bucket.open) updateBucket(bucket, { open: true });
  return true;
}

export function closeCommandBoard(targetServer?: ServerStore | null): void {
  const bucket = resolveBucket(targetServer);
  if (!bucket.open) return;
  updateBucket(bucket, { open: false });
}

export function toggleCommandBoard(targetServer?: ServerStore | null): boolean {
  const server = targetServer === undefined ? activeServer : targetServer;
  if (getViewModeSnapshot().effective === "mobile") return false;
  if (!isCommandBoardEnabledFor(server)) {
    closeCommandBoard(server);
    return false;
  }
  const bucket = resolveBucket(server);
  if (bucket.open) {
    closeCommandBoard(server);
    return true;
  }
  return openCommandBoard(undefined, server);
}

export function setCommandBoardViewMode(viewMode: CommandBoardViewMode): void {
  hydrateDeviceViewModeIfNeeded();
  if (deviceViewMode === viewMode) return;
  deviceViewMode = viewMode;
  writeSavedViewMode(viewMode);
  const activeBucket = resolveBucket();
  activeBucket.snapshot = makeSnapshot(activeBucket.open, activeBucket.selectedCommodores);
  emit();
}

export function toggleCommandBoardCommodoreFilter(
  commodoreId: string,
  targetServer?: ServerStore | null,
): void {
  const bucket = resolveBucket(targetServer);
  const next = new Set(bucket.selectedCommodores);
  if (next.has(commodoreId)) next.delete(commodoreId);
  else next.add(commodoreId);
  updateBucket(bucket, { selectedCommodores: next });
}

export function clearCommandBoardCommodoreFilter(targetServer?: ServerStore | null): void {
  const bucket = resolveBucket(targetServer);
  if (bucket.selectedCommodores.size === 0) return;
  updateBucket(bucket, { selectedCommodores: EMPTY_SET });
}

/** 테스트 격리용 초기화. */
export function __resetCommandBoardStoreForTests(targetServer?: ServerStore | null): void {
  const server = targetServer === undefined ? activeServer : targetServer;
  const bucket = resolveBucket(server);
  deviceViewMode = "unified";
  bucket.lastSurfaceNonce = getConversationSurface(server)?.nonce ?? 0;
  bucket.open = false;
  bucket.selectedCommodores = EMPTY_SET;
  bucket.snapshot = makeSnapshot(false, EMPTY_SET);
  emit();
}
