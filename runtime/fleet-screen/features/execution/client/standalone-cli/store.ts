import { useCallback, useSyncExternalStore, type ComponentType } from "react";
import { createServerBucket, requestServer } from "../../../../core/client/src/runtime/server-bucket.js";
import { isConnectionSwitchedError, isNoActiveConnectionError, type ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import type { TerminalSurfaceProps } from "../terminal/shared/terminal-surface.js";

type TerminalSurfaceComponent = ComponentType<TerminalSurfaceProps>;
let terminalSurfacePromise: Promise<TerminalSurfaceComponent> | null = null;
let loadedTerminalSurface: TerminalSurfaceComponent | null = null;

/** 이미 지연 로드가 끝난 터미널 표면 컴포넌트를 동기 반환한다(재오픈 시 Suspense 지연 없음). */
export function getLoadedTerminalSurface(): TerminalSurfaceComponent | null {
  return loadedTerminalSurface;
}

/** 독립 CLI 터미널을 처음 열 때만 `@xterm/*` 포함 표면을 지연 로드한다. */
export function loadTerminalSurface(): Promise<TerminalSurfaceComponent> {
  if (loadedTerminalSurface) return Promise.resolve(loadedTerminalSurface);
  terminalSurfacePromise ??= import("../terminal/shared/terminal-surface.js")
    .then((mod) => {
      loadedTerminalSurface = mod.TerminalSurface;
      return mod.TerminalSurface;
    })
    .catch((err: unknown) => {
      terminalSurfacePromise = null;
      throw err;
    });
  return terminalSurfacePromise;
}

/**
 * 독립 CLI(Claude Code) 패널과 선택 팔레트의 화면 상태. Console 하나에 1슬롯이다.
 *
 * 패널을 닫는 것은 숨기는 것이다 — 표면(터미널)은 마운트된 채 남아 PTY와 화면·스크롤·입력 줄을 그대로 쥐고,
 * 다시 열면 같은 화면이 선다. PTY가 끝났을 때(`/exit` 또는 팔레트 종료)만 그 CLI의 표면을 걷고,
 * 다음 열기가 그때 보는 Theater에서 새로 띄운다.
 * 서버별 `ServerStore.retain("execution:standalone-cli")`로 분리되어 전환 시 팔레트(`paletteOpen`)만 닫고
 * 각 서버의 슬롯 상태는 복귀 시 즉시 복원된다.
 */
export const STANDALONE_CLI_RETAIN_KEY = "execution:standalone-cli";
export const STANDALONE_CLI_KINDS = ["claude"] as const;
export type StandaloneCliKind = (typeof STANDALONE_CLI_KINDS)[number];

export interface StandaloneCliPlacement {
  readonly commodoreId: string;
  readonly theaterId: string;
}

export interface StandaloneCliSlotViewState {
  /** 표면이 붙어 있는 CLI의 자리. null이면 붙은 CLI가 없다. */
  readonly placement: StandaloneCliPlacement | null;
  /** 서버가 보고한 설치 여부. 아직 조회 전이면 true로 두어 클릭을 막지 않는다. */
  readonly installed: boolean;
  /** 서버에서 살아 있는 PTY가 있거나 클라이언트에 마운트되어 실패하지 않은 상태. */
  readonly live: boolean;
  /** 서버가 쥔 자리(새로고침 뒤에도 살아 있는 CLI에 다시 붙기 위한 스냅샷). */
  readonly serverPlacement: StandaloneCliPlacement | null;
  /** 새 CLI를 붙일 때마다 하나씩 오른다 — 끝난 CLI의 표면을 새 표면으로 갈아 끼우는 key다. */
  readonly generation: number;
  /** 이 세대의 CLI를 띄우지 못했다. 열린 동안 실패 화면을 보이고, 다음 선택 시 새 세대로 다시 띄운다. */
  readonly failed: boolean;
}

export interface StandaloneCliViewState {
  /** 현재 화면에 서 있는 CLI. null이면 숨김 상태다. */
  readonly activeCli: StandaloneCliKind | null;
  /** 가장 최근에 열었던 CLI — 팔레트 기본 포커스 자리. */
  readonly lastCli: StandaloneCliKind | null;
  /** CLI 선택 팔레트가 열려 있는가. */
  readonly paletteOpen: boolean;
  /** 팔레트를 열 시점에 보고 있던 사령관·작전 구역. */
  readonly viewed: { readonly commodoreId: string | null; readonly theaterId: string | null };
  /** 붙은 CLI도 없고 고를 Theater도 없어 안내를 보이는 중인가. */
  readonly needsTheater: boolean;
  /** 열 때마다 하나씩 오른다 — 터미널이 키보드 포커스를 다시 잡는 신호다. */
  readonly focusRequest: number;
  readonly slots: Readonly<Record<StandaloneCliKind, StandaloneCliSlotViewState>>;
}

const STATE_PATH = "/api/v1/standalone-cli/state";
const STOP_PATH = "/api/v1/standalone-cli/stop";

function emptySlot(): StandaloneCliSlotViewState {
  return { placement: null, installed: true, live: false, serverPlacement: null, generation: 0, failed: false };
}

function createInitialState(): StandaloneCliViewState {
  return {
    activeCli: null,
    lastCli: null,
    paletteOpen: false,
    viewed: { commodoreId: null, theaterId: null },
    needsTheater: false,
    focusRequest: 0,
    slots: {
      claude: emptySlot(),
    },
  };
}

interface StandaloneCliBucket {
  state: StandaloneCliViewState;
  refreshSeq: number;
  returnFocus: HTMLElement | null;
}

function createBucket(): StandaloneCliBucket {
  return {
    state: createInitialState(),
    refreshSeq: 0,
    returnFocus: null,
  };
}

function disposeBucket(bucket: StandaloneCliBucket): void {
  bucket.refreshSeq += 1;
  bucket.returnFocus = null;
  bucket.state = createInitialState();
}

const standaloneCliBucket = createServerBucket<StandaloneCliBucket>({
  key: STANDALONE_CLI_RETAIN_KEY,
  create: createBucket,
  dispose: disposeBucket,
});

function getBucket(targetStore?: ServerStore | null): StandaloneCliBucket {
  return standaloneCliBucket.current(targetStore);
}

const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of [...listeners]) listener();
}

function write(bucket: StandaloneCliBucket, next: StandaloneCliViewState): void {
  bucket.state = next;
  emit();
}

standaloneCliBucket.subscribeActive((nextStore, reason, previousStore) => {
  if (reason === "initial") return;
  if (previousStore !== null && previousStore !== nextStore) {
    const prevBucket = standaloneCliBucket.peek(previousStore);
    if (prevBucket) {
      prevBucket.returnFocus = null;
      if (prevBucket.state.paletteOpen) {
        prevBucket.state = { ...prevBucket.state, paletteOpen: false };
      }
    }
  }
  emit();
});

function rememberReturnFocus(bucket: StandaloneCliBucket): void {
  if (typeof document === "undefined") return;
  const active = document.activeElement;
  bucket.returnFocus = active instanceof HTMLElement
    && active !== document.body
    && active.closest(".standalone-cli-layer") === null
    && active.closest(".standalone-cli-palette-overlay") === null
    ? active
    : null;
}

/** 닫힌 패널·팔레트가 포커스를 돌려줄 곳을 한 번 꺼낸다. */
export function takeStandaloneCliReturnFocus(targetStore?: ServerStore | null): HTMLElement | null {
  const bucket = getBucket(targetStore);
  const target = bucket.returnFocus;
  bucket.returnFocus = null;
  return target;
}

export function getStandaloneCliState(targetStore?: ServerStore | null): StandaloneCliViewState {
  return getBucket(targetStore).state;
}

export function isStandaloneCliLayerOpen(targetStore?: ServerStore | null): boolean {
  const current = getBucket(targetStore).state;
  return current.activeCli !== null || current.needsTheater;
}

export function subscribeStandaloneCli(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useStandaloneCliState(): StandaloneCliViewState {
  const bucket = standaloneCliBucket.useActive();
  const getSnapshot = useCallback(
    () => bucket.state,
    [bucket],
  );
  return useSyncExternalStore(subscribeStandaloneCli, getSnapshot, getSnapshot);
}

interface ServerSlotPayload {
  readonly live?: unknown;
  readonly installed?: unknown;
  readonly commodoreId?: unknown;
  readonly theaterId?: unknown;
}

function parseServerSlot(raw: unknown): { readonly live: boolean; readonly installed: boolean; readonly placement: StandaloneCliPlacement | null } | null {
  if (!raw || typeof raw !== "object") return null;
  const slot = raw as ServerSlotPayload;
  const placement = typeof slot.commodoreId === "string" && typeof slot.theaterId === "string"
    ? { commodoreId: slot.commodoreId, theaterId: slot.theaterId }
    : null;
  return {
    live: slot.live === true,
    installed: slot.installed !== false,
    placement,
  };
}

async function fetchServerSlots(targetStore: ServerStore | null): Promise<{ readonly live: boolean; readonly installed: boolean; readonly placement: StandaloneCliPlacement | null } | null> {
  try {
    const response = await requestServer(STATE_PATH, undefined, targetStore);
    if (!response.ok) return null;
    const payload = await response.json() as { readonly slots?: Readonly<Record<string, unknown>> };
    if (!payload.slots || typeof payload.slots !== "object") return null;
    return parseServerSlot(payload.slots["claude"]);
  } catch {
    return null;
  }
}

/** 서버의 자리 상태를 다시 읽는다. 팔레트와 전역 플러그인 화면이 열릴 때 부른다. */
export async function refreshStandaloneCliState(targetStore?: ServerStore | null): Promise<void> {
  await refreshServerState(targetStore);
}

async function refreshServerState(targetStore?: ServerStore | null): Promise<void> {
  const { server: resolvedStore, bucket } = standaloneCliBucket.resolve(targetStore);
  const seq = ++bucket.refreshSeq;
  const remote = await fetchServerSlots(resolvedStore);
  if (!remote || seq !== bucket.refreshSeq) return;
  const prev = bucket.state.slots["claude"];
  const mountedLive = prev.placement !== null && !prev.failed;
  write(bucket, {
    ...bucket.state,
    slots: {
      claude: {
        ...prev,
        installed: remote.installed,
        live: remote.live || mountedLive,
        serverPlacement: remote.placement,
      },
    },
  });
}

/**
 * Ctrl+`.
 * - 팔레트가 열려 있으면 닫는다.
 * - 터미널이 열려 있으면 1키로 즉시 숨긴다(PTY·스크롤백 유지).
 * - 둘 다 닫혀 있으면 미니멀 CLI 선택 팔레트를 연다.
 */
export async function toggleStandaloneCli(
  viewed: { readonly commodoreId: string | null; readonly theaterId: string | null },
  targetStore?: ServerStore | null,
): Promise<void> {
  const { server: resolvedStore, bucket } = standaloneCliBucket.resolve(targetStore);
  if (bucket.state.paletteOpen) {
    closeStandaloneCliPalette(resolvedStore);
    return;
  }
  if (bucket.state.activeCli !== null || bucket.state.needsTheater) {
    write(bucket, { ...bucket.state, activeCli: null, needsTheater: false });
    return;
  }
  rememberReturnFocus(bucket);
  write(bucket, { ...bucket.state, paletteOpen: true, viewed, needsTheater: false });
  await refreshServerState(resolvedStore);
}

/**
 * Ctrl+Shift+`. 터미널이 열려 있는 상태에서도 바로 CLI 선택 팔레트를 여닫는다.
 */
export async function switchStandaloneCli(
  viewed: { readonly commodoreId: string | null; readonly theaterId: string | null },
  targetStore?: ServerStore | null,
): Promise<void> {
  const { server: resolvedStore, bucket } = standaloneCliBucket.resolve(targetStore);
  if (bucket.state.paletteOpen) {
    closeStandaloneCliPalette(resolvedStore);
    return;
  }
  if (bucket.state.activeCli === null) rememberReturnFocus(bucket);
  write(bucket, { ...bucket.state, paletteOpen: true, viewed, needsTheater: false });
  await refreshServerState(resolvedStore);
}

export function closeStandaloneCliPalette(targetStore?: ServerStore | null): void {
  const bucket = getBucket(targetStore);
  if (!bucket.state.paletteOpen) return;
  write(bucket, {
    ...bucket.state,
    paletteOpen: false,
    ...(bucket.state.activeCli !== null ? { focusRequest: bucket.state.focusRequest + 1 } : {}),
  });
}

/**
 * 팔레트에서 CLI를 고른다. 살아 있는 세션이 있으면 그대로 복귀하고, 없으면 현재 작전 구역(또는 폴백 선택)에서 새로 띄운다.
 */
export async function selectStandaloneCli(
  cli: StandaloneCliKind,
  fallbackPlacement?: StandaloneCliPlacement | null,
  targetStore?: ServerStore | null,
): Promise<void> {
  const bucket = getBucket(targetStore);
  const slot = bucket.state.slots[cli];
  if (!slot.installed) return;

  // 이미 마운트되어 살아 있는 CLI는 숨겼던 그대로 다시 보인다.
  if (slot.placement !== null && !slot.failed) {
    write(bucket, {
      ...bucket.state,
      activeCli: cli,
      lastCli: cli,
      paletteOpen: false,
      needsTheater: false,
      focusRequest: bucket.state.focusRequest + 1,
    });
    return;
  }

  const viewedPlacement = bucket.state.viewed.commodoreId !== null && bucket.state.viewed.theaterId !== null
    ? { commodoreId: bucket.state.viewed.commodoreId, theaterId: bucket.state.viewed.theaterId }
    : null;
  const placement = (slot.live ? slot.serverPlacement : null)
    ?? viewedPlacement
    ?? fallbackPlacement
    ?? slot.serverPlacement
    ?? (slot.failed ? slot.placement : null);

  if (placement === null) {
    write(bucket, {
      ...bucket.state,
      activeCli: null,
      paletteOpen: false,
      needsTheater: true,
    });
    return;
  }

  await loadTerminalSurface();

  write(bucket, {
    ...bucket.state,
    activeCli: cli,
    lastCli: cli,
    paletteOpen: false,
    needsTheater: false,
    focusRequest: bucket.state.focusRequest + 1,
    slots: {
      ...bucket.state.slots,
      [cli]: {
        ...slot,
        placement,
        live: true,
        failed: false,
        generation: slot.generation + 1,
      },
    },
  });
}

/** 팔레트에서 살아 있는 CLI 세션을 종료한다. 서버가 종료를 확인한 경우에만 슬롯과 터미널을 걷는다. */
export async function stopStandaloneCli(cli: StandaloneCliKind, targetStore?: ServerStore | null): Promise<void> {
  const { server: resolvedStore, bucket } = standaloneCliBucket.resolve(targetStore);
  try {
    const response = await requestServer(STOP_PATH, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cli }),
    }, resolvedStore);
    if (!response.ok) {
      await refreshServerState(resolvedStore);
      return;
    }
  } catch (error) {
    if (isConnectionSwitchedError(error) || isNoActiveConnectionError(error)) return;
    await refreshServerState(resolvedStore);
    return;
  }
  const slot = bucket.state.slots[cli];
  const nextActive = bucket.state.activeCli === cli ? null : bucket.state.activeCli;
  const nextLast = bucket.state.lastCli === cli ? null : bucket.state.lastCli;
  write(bucket, {
    ...bucket.state,
    activeCli: nextActive,
    lastCli: nextLast,
    slots: {
      ...bucket.state.slots,
      [cli]: {
        ...slot,
        placement: null,
        serverPlacement: null,
        live: false,
        failed: false,
      },
    },
  });
}

/** 이 세대의 CLI를 띄우지 못했다. 실패 화면은 그대로 두고, 다음 선택이 새 세대로 다시 띄우게 표시만 한다. */
export function failStandaloneCli(cli: StandaloneCliKind, generation: number, targetStore?: ServerStore | null): void {
  const bucket = getBucket(targetStore);
  const slot = bucket.state.slots[cli];
  if (slot.generation !== generation || slot.placement === null || slot.failed) return;
  write(bucket, {
    ...bucket.state,
    slots: {
      ...bucket.state.slots,
      [cli]: { ...slot, live: false, failed: true },
    },
  });
}

/** PTY가 끝났다. 표면을 걷고 해당 CLI가 열려 있었다면 닫는다. */
export function endStandaloneCli(cli: StandaloneCliKind, generation: number, targetStore?: ServerStore | null): void {
  const bucket = getBucket(targetStore);
  const slot = bucket.state.slots[cli];
  if (slot.generation !== generation || slot.placement === null) return;
  const nextActive = bucket.state.activeCli === cli ? null : bucket.state.activeCli;
  const nextLast = bucket.state.lastCli === cli ? null : bucket.state.lastCli;
  write(bucket, {
    ...bucket.state,
    activeCli: nextActive,
    lastCli: nextLast,
    needsTheater: false,
    slots: {
      ...bucket.state.slots,
      [cli]: {
        ...slot,
        placement: null,
        serverPlacement: null,
        live: false,
        failed: false,
      },
    },
  });
}
