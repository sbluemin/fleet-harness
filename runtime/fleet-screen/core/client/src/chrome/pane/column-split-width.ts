import type { KeyValueStore } from "../../runtime/screen-storage.js";

/** 오른쪽 분할 칸 왼쪽 수직 구분선 폭(CSS px). */
export const COLUMN_SPLIT_DIVIDER_PX = 4;
export const COLUMN_SPLIT_KEYBOARD_STEP_PX = 16;
export const COLUMN_SPLIT_KEYBOARD_COARSE_STEP_PX = 64;

export interface ColumnSplitWidthSpec {
  /** 기기 저장소(`storage.device`) 키. */
  readonly storageKey: string;
  /** 저장된 값이 없을 때의 기본 폭(CSS px). */
  readonly defaultWidthPx: number;
  /** 오른쪽 분할 칸의 최소 폭(CSS px). */
  readonly minWidthPx: number;
  /** 오른쪽 분할 칸의 고정 최대 폭(CSS px, 선택). 컨테이너 기반 상한과 둘 중 작은 값을 쓴다. */
  readonly maxWidthPx?: number;
  /** 왼쪽 본문(콘솔·채팅 열 등)이 유지해야 할 최소 폭(CSS px). */
  readonly leadingMinWidthPx: number;
  /** 구분선 및 분할 칸 바깥 여백이 차지하는 추가 폭(CSS px, 기본 `COLUMN_SPLIT_DIVIDER_PX`). */
  readonly chromeWidthPx?: number;
  /** 키보드 1회 조절 폭(CSS px, 기본 16). */
  readonly keyboardStepPx?: number;
  /** Shift+키보드 조절 폭(CSS px, 기본 64). */
  readonly keyboardCoarseStepPx?: number;
}

/** 바깥 분할 컨테이너 폭에서 오른쪽 분할 칸이 가질 수 있는 최대 폭(px). */
export function maxColumnSplitWidth(containerWidth: number, spec: ColumnSplitWidthSpec): number {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) return 0;
  const chrome = spec.chromeWidthPx ?? COLUMN_SPLIT_DIVIDER_PX;
  const byContainer = Math.max(0, Math.floor(containerWidth - spec.leadingMinWidthPx - chrome));
  return spec.maxWidthPx !== undefined ? Math.min(byContainer, spec.maxWidthPx) : byContainer;
}

/** 분할 컨테이너가 오른쪽 칸을 조절할 만큼 넓은지 여부. */
export function canResizeColumnSplit(containerWidth: number, spec: ColumnSplitWidthSpec): boolean {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) return false;
  return maxColumnSplitWidth(containerWidth, spec) > spec.minWidthPx;
}

/**
 * 원하는 오른쪽 분할 칸 폭을 허용 범위(`[minWidthPx, maxColumnSplitWidth]`) 안으로 클램프한다.
 * 컨테이너 폭이 아직 실측 전(`<= 0`)이면 `minWidthPx`(및 선택적 `maxWidthPx`)만 보장하고 자르지 않는다.
 */
export function clampColumnSplitWidth(
  desired: number,
  containerWidth: number,
  spec: ColumnSplitWidthSpec,
): number {
  const safeDesired = Number.isFinite(desired) && desired > 0 ? desired : spec.defaultWidthPx;
  const rounded = Math.round(safeDesired);
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) {
    const capped = spec.maxWidthPx !== undefined ? Math.min(spec.maxWidthPx, rounded) : rounded;
    return Math.max(spec.minWidthPx, capped);
  }
  const max = maxColumnSplitWidth(containerWidth, spec);
  if (max <= spec.minWidthPx) return max;
  return Math.max(spec.minWidthPx, Math.min(max, rounded));
}

/** 기기 저장소에서 마지막 분할 칸 폭을 읽는다. 없거나 잘못된 값이면 기본 폭을 반환한다. */
export function readColumnSplitWidth(
  storage: KeyValueStore | null | undefined,
  spec: ColumnSplitWidthSpec,
): number {
  if (!storage) return spec.defaultWidthPx;
  try {
    const raw = storage.get(spec.storageKey);
    if (raw === null) return spec.defaultWidthPx;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) return spec.defaultWidthPx;
    const rounded = Math.round(parsed);
    const capped = spec.maxWidthPx !== undefined ? Math.min(spec.maxWidthPx, rounded) : rounded;
    return Math.max(spec.minWidthPx, capped);
  } catch {
    return spec.defaultWidthPx;
  }
}

/** 분할 칸 폭을 기기 저장소에 정수 CSS px 문자열로 기록한다. */
export function writeColumnSplitWidth(
  storage: KeyValueStore | null | undefined,
  width: number,
  spec: ColumnSplitWidthSpec,
): void {
  if (!storage || !Number.isFinite(width) || width <= 0) return;
  try {
    storage.set(spec.storageKey, String(Math.round(width)));
  } catch {
    // 저장소 한도 초과 시에도 현재 세션의 칸 폭 조작은 계속 동작한다.
  }
}

/**
 * 구분선 키보드 조절 산수. 구분선은 오른쪽 분할 칸 왼쪽에 서므로 ArrowLeft가 오른쪽 칸을 넓힌다.
 */
export function resizeColumnSplitWithKeyboard(
  current: number,
  key: string,
  containerWidth: number,
  spec: ColumnSplitWidthSpec,
  coarse = false,
): number {
  const step = coarse
    ? (spec.keyboardCoarseStepPx ?? COLUMN_SPLIT_KEYBOARD_COARSE_STEP_PX)
    : (spec.keyboardStepPx ?? COLUMN_SPLIT_KEYBOARD_STEP_PX);
  const clamped = clampColumnSplitWidth(current, containerWidth, spec);
  switch (key) {
    case "ArrowLeft":
      return clampColumnSplitWidth(clamped + step, containerWidth, spec);
    case "ArrowRight":
      return clampColumnSplitWidth(clamped - step, containerWidth, spec);
    case "Home":
      return clampColumnSplitWidth(spec.minWidthPx, containerWidth, spec);
    case "End":
      return clampColumnSplitWidth(maxColumnSplitWidth(containerWidth, spec), containerWidth, spec);
    default:
      return current;
  }
}
