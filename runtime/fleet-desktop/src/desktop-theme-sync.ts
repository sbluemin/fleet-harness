import { readEntryPalette, type EntryPalette } from "./entry-page.js";

interface DesktopTitleBarOverlay {
  readonly color: string;
  readonly symbolColor: string;
  readonly height: number;
}

/** 네이티브 컨트롤이 세로 가운데를 맞출 웹 쪽 맨 위 줄의 CSS 높이. 싣지 않는 옛 Console이면 셸의 기본값(52px)을 쓴다. */
export interface DesktopChromeGeometry {
  readonly band: number;
}

export interface DesktopThemeSnapshot {
  readonly theme: string;
  readonly titleBarOverlay: DesktopTitleBarOverlay;
  readonly chrome?: DesktopChromeGeometry;
  /** 진입 화면·종료 인사·창 바탕의 색. 이 필드를 싣지 않는 Console이거나 모양이 어긋나면 없다. */
  readonly entry?: EntryPalette;
}

const ELECTRON_COLOR_PATTERN = /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i;
const MIN_TITLE_BAR_OVERLAY_HEIGHT = 24;
const MAX_TITLE_BAR_OVERLAY_HEIGHT = 128;
const DESKTOP_THEME_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/**
 * 받아들일 수 있는 필드만 골라 새로 만든다. 팔레트가 어긋나도 제목 표시줄 색은 살린다 — 둘은 따로 쓰인다.
 * 지난 실행에 기억해 둔 스냅샷도 같은 문을 지난다.
 */
export function readDesktopThemeSnapshot(value: unknown): DesktopThemeSnapshot | null {
  if (!isRecord(value) || !isDesktopThemeId(value.theme) || !isRecord(value.titleBarOverlay)) return null;
  const { color, symbolColor, height } = value.titleBarOverlay;
  if (!isElectronColor(color) || !isElectronColor(symbolColor) || !isTitleBarOverlayHeight(height)) return null;
  const entry = readEntryPalette(value.entry);
  // 크롬 기하가 어긋나면 그 필드만 버린다 — 제목 표시줄 색과 팔레트는 따로 쓰인다.
  const band = isRecord(value.chrome) && isTitleBarOverlayHeight(value.chrome.band) ? value.chrome.band : null;
  return { theme: value.theme, titleBarOverlay: { color, symbolColor, height }, ...(band !== null ? { chrome: { band } } : {}), ...(entry ? { entry } : {}) };
}

function isDesktopThemeId(value: unknown): value is string {
  return typeof value === "string" && DESKTOP_THEME_ID_PATTERN.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isElectronColor(value: unknown): value is string {
  return typeof value === "string" && ELECTRON_COLOR_PATTERN.test(value);
}

function isTitleBarOverlayHeight(value: unknown): value is number {
  return typeof value === "number"
    && Number.isInteger(value)
    && value >= MIN_TITLE_BAR_OVERLAY_HEIGHT
    && value <= MAX_TITLE_BAR_OVERLAY_HEIGHT;
}
