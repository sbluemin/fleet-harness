import fs from "node:fs";
import path from "node:path";
import { isViewerCaptureQuality, type ViewerCaptureQuality } from "@fleet-console/protocol/desktop";

import {
  isValidCompanionActorPositionKey,
  isValidCompanionShortcutAccelerator,
  isValidCompanionSnapEdge,
  isValidCompanionTaskforceSeenKey,
  normalizeCompanionBehaviorPreferences,
  type CompanionBehaviorPreferences,
  type CompanionSavedActorPosition,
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

/** 데스크톱 컴패니언(실험 기능) 설정 — 기본 꺼짐이다. */
export interface CompanionShortcutPrefs {
  readonly enabled: boolean;
  readonly accelerator: string;
}

export interface CompanionPrefs {
  readonly chatSize?: { readonly width: number; readonly height: number };
  readonly displayId?: number;
  readonly actorPositions?: Readonly<Record<string, CompanionSavedActorPosition>>;
  readonly seenTaskforceSeq?: Readonly<Record<string, number>>;
  readonly shortcut?: CompanionShortcutPrefs;
  readonly preferences?: CompanionBehaviorPreferences;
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
      fileSystem.writeFileSync(temporaryPath, `${JSON.stringify({ ...read(), ...patch })}\n`, "utf8");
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
    locale: {
      load: () => read().locale ?? null,
      save: (locale) => {
        if (locale.length > 0 && locale.length <= 32 && LOCALE_PATTERN.test(locale)) write({ locale });
      },
    },
    companion: {
      load: () => read().companion ?? { enabled: false },
      save: (prefs) => write({ companion: prefs }),
    },
  };
}

const MAX_SAVED_COMPANION_ACTOR_POSITIONS = 64;
const MAX_SAVED_COMPANION_TASKFORCE_SEEN = 256;

function parseCompanionSeenTaskforceSeq(value: unknown): Readonly<Record<string, number>> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const out: Record<string, number> = {};
  let count = 0;
  for (const [key, rawSeq] of Object.entries(value as Record<string, unknown>)) {
    if (count >= MAX_SAVED_COMPANION_TASKFORCE_SEEN) break;
    if (!isValidCompanionTaskforceSeenKey(key) || !isFiniteNumber(rawSeq)) continue;
    const seq = Math.floor(rawSeq);
    if (seq <= 0) continue;
    out[key] = seq;
    count += 1;
  }
  return count > 0 ? out : undefined;
}

function parseCompanionActorPositions(value: unknown): Readonly<Record<string, CompanionSavedActorPosition>> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const out: Record<string, CompanionSavedActorPosition> = {};
  let count = 0;
  for (const [id, entry] of Object.entries(value as Record<string, unknown>)) {
    if (count >= MAX_SAVED_COMPANION_ACTOR_POSITIONS) break;
    if (!isValidCompanionActorPositionKey(id) || typeof entry !== "object" || entry === null || Array.isArray(entry)) continue;
    const { xRatio, yRatio, snappedEdge, pinned } = entry as Record<string, unknown>;
    if (!isFiniteNumber(xRatio) || !isFiniteNumber(yRatio)) continue;
    if (snappedEdge !== null && !isValidCompanionSnapEdge(snappedEdge)) continue;
    out[id] = {
      xRatio: Math.min(1, Math.max(0, xRatio)),
      yRatio: Math.min(1, Math.max(0, yRatio)),
      snappedEdge,
      ...(typeof pinned === "boolean" ? { pinned } : {}),
    };
    count += 1;
  }
  return count > 0 ? out : undefined;
}

function parseCompanionPrefs(value: unknown): CompanionPrefs | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const { enabled } = record;
  if (typeof enabled !== "boolean") return null;
  let chatSize: { readonly width: number; readonly height: number } | undefined;
  const size = record.chatSize;
  if (typeof size === "object" && size !== null) {
    const { width, height } = size as Record<string, unknown>;
    if (isFiniteNumber(width) && width > 0 && isFiniteNumber(height) && height > 0) {
      chatSize = { width, height };
    }
  }
  const displayId = isFiniteNumber(record.displayId) ? Math.trunc(record.displayId) : undefined;
  const actorPositions = parseCompanionActorPositions(record.actorPositions);
  const seenTaskforceSeq = parseCompanionSeenTaskforceSeq(record.seenTaskforceSeq);
  let shortcut: CompanionShortcutPrefs | undefined;
  const rawShortcut = record.shortcut;
  if (typeof rawShortcut === "object" && rawShortcut !== null && !Array.isArray(rawShortcut)) {
    const sc = rawShortcut as Record<string, unknown>;
    if (typeof sc.enabled === "boolean" && isValidCompanionShortcutAccelerator(sc.accelerator)) {
      shortcut = { enabled: sc.enabled, accelerator: sc.accelerator.trim() };
    }
  }
  const preferences = typeof record.preferences === "object" && record.preferences !== null && !Array.isArray(record.preferences)
    ? normalizeCompanionBehaviorPreferences(record.preferences)
    : undefined;
  return {
    enabled,
    ...(chatSize ? { chatSize } : {}),
    ...(displayId !== undefined ? { displayId } : {}),
    ...(actorPositions ? { actorPositions } : {}),
    ...(seenTaskforceSeq ? { seenTaskforceSeq } : {}),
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
