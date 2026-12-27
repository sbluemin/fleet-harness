import fs from "node:fs";
import path from "node:path";
import { isViewerCaptureQuality, type ViewerCaptureQuality } from "@fleet-console/protocol/desktop";

import {
  isValidCompanionShortcutAccelerator,
  normalizeCompanionBehaviorPreferences,
  type CompanionBehaviorPreferences,
  type CompanionSavedPosition,
} from "../bridge/companion.js";

export const DEFAULT_ZOOM_LEVEL = 0;
export const MIN_ZOOM_LEVEL = -3;
export const MAX_ZOOM_LEVEL = 3;

/** Chromium 줌 레벨을 배율로 바꾼다 — 레벨 한 칸이 1.2배다(webContents.setZoomLevel과 같은 식). */
export function zoomFactorForLevel(zoomLevel: number): number {
  return 1.2 ** clampZoomLevel(zoomLevel);
}

interface DesktopStateFileSystem {
  readFileSync(path: string, encoding: "utf8"): string;
  mkdirSync(path: string, options: { recursive: true }): string | undefined;
  writeFileSync(path: string, data: string, encoding: "utf8"): void;
  renameSync(oldPath: string, newPath: string): void;
}

export interface ZoomState {
  load(): number;
  save(zoomLevel: number): void;
}

/** 마지막 메인 창. 좌표·크기는 최대화 전(normal) 값이고, 최대화 여부는 따로 둔다. */
export interface WindowState {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly maximized: boolean;
}

export interface WindowStateStore {
  load(): WindowState | null;
  save(state: WindowState): void;
}

/** 플릿 브라우저 탭 표시줄의 모양 — 세로 레일을 펼쳐 두는가, 세로인가 가로인가, 접힌 레일이 포인터에 스스로 펼쳐지는가. */
export interface BrowserStripPrefs {
  readonly pinned: boolean;
  readonly orientation: "vertical" | "horizontal";
  readonly autoExpand: boolean;
}

export interface BrowserStripStore {
  load(): BrowserStripPrefs | null;
  save(prefs: BrowserStripPrefs): void;
}

/** 원격 브라우저 시청 스트리밍 화질 — 이 기계의 선호다. */
export interface BrowserViewerStore {
  load(): ViewerCaptureQuality;
  save(quality: ViewerCaptureQuality): void;
}

/** 화면이 알린 마지막 BCP 47 언어 태그 — 런타임 자기 UI·네이티브 메뉴·트레이가 다음 기동에도 따른다. */
export interface LocaleStore {
  load(): string | null;
  save(locale: string): void;
}

/** 데스크톱 컴패니언 설정 — 상시 동작하며 숨김 여부와 자리·단축키를 기억한다. */
export interface CompanionShortcutPrefs {
  readonly enabled: boolean;
  readonly accelerator: string;
}

export interface CompanionPrefs {
  readonly screenSize?: { readonly width: number; readonly height: number };
  readonly displayId?: number;
  /** 사람이 마지막으로 놓은 제독의 자리. */
  readonly position?: CompanionSavedPosition;
  readonly shortcut?: CompanionShortcutPrefs;
  readonly preferences?: CompanionBehaviorPreferences;
  /** 사람이 제독을 숨겨 두었다. 앱을 다시 켜거나 업데이트로 재시작해도 유지한다. */
  readonly snoozed?: boolean;
  readonly enabled: boolean;
}

export interface CompanionStateStore {
  load(): CompanionPrefs;
  save(prefs: CompanionPrefs): void;
}

/** desktop-state.json 한 파일을 줌·창·브라우저 탭 표시줄·언어·컴패니언이 나눠 쓴다 — 한쪽을 쓸 때 다른 쪽을 지우지 않는다. */
export interface DesktopState {
  readonly zoom: ZoomState;
  readonly window: WindowStateStore;
  readonly browserStrip: BrowserStripStore;
  readonly browserViewer: BrowserViewerStore;
  readonly locale: LocaleStore;
  readonly startupConsole: { load(): string | null; save(key: string): void };
  readonly companion: CompanionStateStore;
}

export function clampZoomLevel(zoomLevel: number): number {
  if (!Number.isFinite(zoomLevel)) return DEFAULT_ZOOM_LEVEL;
  return Math.min(MAX_ZOOM_LEVEL, Math.max(MIN_ZOOM_LEVEL, zoomLevel));
}

interface PersistedDesktopState {
  zoomLevel?: number;
  window?: WindowState;
  browserStrip?: BrowserStripPrefs;
  viewerQuality?: ViewerCaptureQuality;
  locale?: string;
  startupConsole?: string;
  companion?: CompanionPrefs;
}

const LOCALE_PATTERN = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/u;

export function createDesktopState(statePath: string, fileSystem: DesktopStateFileSystem = fs): DesktopState {
  const temporaryPath = `${statePath}.tmp`;
  // 필드마다 따로 검증한다 — 깨진 창 값이 줌을, 깨진 줌 값이 창을 버리게 하지 않는다.
  const read = (): PersistedDesktopState => {
    try {
      const parsed: unknown = JSON.parse(fileSystem.readFileSync(statePath, "utf8"));
      if (typeof parsed !== "object" || parsed === null) return {};
      const record = parsed as Record<string, unknown>;
      const state: PersistedDesktopState = {};
      if (typeof record.zoomLevel === "number") state.zoomLevel = record.zoomLevel;
      const window = parseWindowState(record.window);
      if (window) state.window = window;
      const browserStrip = parseBrowserStrip(record.browserStrip);
      if (browserStrip) state.browserStrip = browserStrip;
      if (isViewerCaptureQuality(record.viewerQuality)) state.viewerQuality = record.viewerQuality;
      if (typeof record.locale === "string" && record.locale.length <= 32 && LOCALE_PATTERN.test(record.locale)) {
        state.locale = record.locale;
      }
      if (typeof record.startupConsole === "string" && /^(?:home|[0-9a-f-]{36})$/u.test(record.startupConsole)) {
        state.startupConsole = record.startupConsole;
      }
      const companion = parseCompanionPrefs(record.companion);
      if (companion) state.companion = companion;
      return state;
    } catch {
      return {};
    }
  };
  const write = (patch: PersistedDesktopState): void => {
    try {
      fileSystem.mkdirSync(path.dirname(statePath), { recursive: true });
      const next = { ...read(), ...patch };
      const stored = { ...next, ...(next.companion ? { companion: serializeCompanionPrefs(next.companion) } : {}) };
      fileSystem.writeFileSync(temporaryPath, `${JSON.stringify(stored)}\n`, "utf8");
      fileSystem.renameSync(temporaryPath, statePath);
    } catch {
      // 영속은 최선 노력이다 — 읽기 전용 userData가 Console을 멈추게 하지 않는다.
    }
  };
  return {
    zoom: {
      load: () => clampZoomLevel(read().zoomLevel ?? DEFAULT_ZOOM_LEVEL),
      save: (zoomLevel) => write({ zoomLevel: clampZoomLevel(zoomLevel) }),
    },
    window: {
      load: () => read().window ?? null,
      save: (state) => write({ window: state }),
    },
    browserStrip: {
      load: () => read().browserStrip ?? null,
      save: (prefs) => write({ browserStrip: { pinned: prefs.pinned, orientation: prefs.orientation, autoExpand: prefs.autoExpand } }),
    },
    browserViewer: {
      load: () => read().viewerQuality ?? "balanced",
      save: (quality) => write({ viewerQuality: quality }),
    },
    startupConsole: {
      load: () => read().startupConsole ?? null,
      save: (key) => write({ startupConsole: key }),
    },
    locale: {
      load: () => read().locale ?? null,
      save: (locale) => {
        if (locale.length > 0 && locale.length <= 32 && LOCALE_PATTERN.test(locale)) write({ locale });
      },
    },
    companion: {
      load: () => read().companion ?? { enabled: true },
      save: (prefs) => write({ companion: prefs }),
    },
  };
}

/** 저장 파일에서 홈 제독의 자리를 가리키는 키. 사령관 자리를 함께 저장하던 때의 형식을 그대로 읽고 쓴다. */
const ADMIRAL_POSITION_KEY = "__admiral__";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function serializeCompanionPrefs({ position, ...prefs }: CompanionPrefs): Record<string, unknown> {
  return {
    ...prefs,
    // snappedEdge가 없으면 이전 버전이 이 자리를 통째로 버린다.
    ...(position ? { actorPositions: { [ADMIRAL_POSITION_KEY]: { ...position, snappedEdge: null } } } : {}),
  };
}

function parseCompanionPrefs(value: unknown): CompanionPrefs | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  // 상시 컴패니언으로 통합된 뒤에는 옛 파일의 enabled: false도 켜진 상태로 읽는다.
  const enabled = true;
  const snoozed = record.snoozed === true ? true : undefined;
  let screenSize: { readonly width: number; readonly height: number } | undefined;
  const size = record.screenSize;
  if (typeof size === "object" && size !== null) {
    const { width, height } = size as Record<string, unknown>;
    if (isFiniteNumber(width) && width > 0 && isFiniteNumber(height) && height > 0) {
      screenSize = { width, height };
    }
  }
  const displayId = isFiniteNumber(record.displayId) ? Math.trunc(record.displayId) : undefined;
  const saved = isRecord(record.actorPositions) ? record.actorPositions[ADMIRAL_POSITION_KEY] : undefined;
  const position = isRecord(saved) && isFiniteNumber(saved.xRatio) && isFiniteNumber(saved.yRatio)
    ? { xRatio: Math.min(1, Math.max(0, saved.xRatio)), yRatio: Math.min(1, Math.max(0, saved.yRatio)) }
    : undefined;
  let shortcut: CompanionShortcutPrefs | undefined;
  const rawShortcut = record.shortcut;
  if (typeof rawShortcut === "object" && rawShortcut !== null && !Array.isArray(rawShortcut)) {
    const sc = rawShortcut as Record<string, unknown>;
    if (typeof sc.enabled === "boolean" && isValidCompanionShortcutAccelerator(sc.accelerator)) {
      shortcut = { enabled: sc.enabled, accelerator: sc.accelerator.trim() };
    }
  }
  let preferences: CompanionBehaviorPreferences | undefined;
  if (isRecord(record.preferences)) {
    preferences = normalizeCompanionBehaviorPreferences(record.preferences);
    // 없어진 '현재 자리 고정'은 제독에게 '가만히'와 같았다.
    if (record.preferences.roamRange === "pinned" || (isRecord(saved) && saved.pinned === true)) {
      preferences = { ...preferences, motionMode: "still" };
    }
  }
  return {
    enabled,
    ...(snoozed ? { snoozed } : {}),
    ...(screenSize ? { screenSize } : {}),
    ...(displayId !== undefined ? { displayId } : {}),
    ...(position ? { position } : {}),
    ...(shortcut ? { shortcut } : {}),
    ...(preferences ? { preferences } : {}),
  };
}

function parseBrowserStrip(value: unknown): BrowserStripPrefs | null {
  if (typeof value !== "object" || value === null) return null;
  const { pinned, orientation, autoExpand } = value as Record<string, unknown>;
  if (typeof pinned !== "boolean" || typeof autoExpand !== "boolean" || (orientation !== "vertical" && orientation !== "horizontal")) return null;
  return { pinned, orientation, autoExpand };
}

function parseWindowState(value: unknown): WindowState | null {
  if (typeof value !== "object" || value === null) return null;
  const { x, y, width, height, maximized } = value as Record<string, unknown>;
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(width) || !isFiniteNumber(height)) return null;
  if (width <= 0 || height <= 0) return null;
  return { x, y, width, height, maximized: maximized === true };
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}
