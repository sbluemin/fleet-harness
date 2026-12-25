/**
 * `popups` 도메인 브리지 동작 계약 (`bridge/popups.ts`).
 *
 * - 확정된 팝업 층 구조(`E-chrome-split`, `view-pool`)의 단일 사각형 목록 통로(`popups.setSlots`)와
 *   계약 6.3 수명 계수 통로(`popups.setState`)를 정의한다.
 * - 화면 문서(및 떼어낸 브라우저 창)가 미리 열어 둔 4개 슬롯(`primary`, `guard`, `toast`, `rail`)의
 *   화면 문서 CSS px 사각형 목록을 계산해 보내고, 메인은 크롬 좌표 계산 없이 그대로 `setBounds`만 적용한다.
 * - Node·DOM·Electron을 가져오지 않는다.
 */

import type { BridgeActionSpec, BridgeEventSpec } from "./shell.js";

export const POPUP_LAYER_SLOT_IDS = ["primary", "guard", "toast", "rail"] as const;
export type PopupLayerSlotId = (typeof POPUP_LAYER_SLOT_IDS)[number];

/** 비가드 슬롯의 기본 겹침 우선순위. `guard`는 메인에서 항상 최상단으로 고정된다. */
export const POPUP_LAYER_SLOT_DEFAULT_Z: Readonly<Record<PopupLayerSlotId, number>> = Object.freeze({
  primary: 10,
  rail: 20,
  toast: 30,
  guard: 50,
});

export const POPUP_LAYER_URL_PATH = "/popup.html";
export const POPUP_LAYER_SLOT_QUERY_PARAM = "slot";
const DEFAULT_APP_ORIGIN = "fleet-desktop://app";

const MAX_POPUP_COORD_PX = 16_384;
const MAX_POPUP_COUNT = 1_024;
const MAX_POPUP_Z_INDEX = 1_000;

const SLOT_ID_SET: ReadonlySet<string> = new Set<string>(POPUP_LAYER_SLOT_IDS);

export interface BridgePopupRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type BridgePopupSlotInputMode = "hold" | "passive";

export interface BridgePopupSlotRect {
  readonly slot: PopupLayerSlotId;
  /** 화면 문서 CSS px 사각형. null이면 해당 슬롯을 호스트 뷰 뒤로 주차한다. */
  readonly rect: BridgePopupRect | null;
  /** 비가드 슬롯 간 겹침 우선순위. 메인은 `guard`를 항상 모든 슬롯 위로 고정한다. */
  readonly zIndex: number;
  /** 차단 입력(`hold`) 또는 비차단(`passive`) 표시. */
  readonly inputMode: BridgePopupSlotInputMode;
  /**
   * 선택적 입력 히트 사각형(화면 문서 CSS px).
   * - 생략(`undefined`): `rect` 전체가 슬롯 입력 영역이다.
   * - `null`: 슬롯 뷰 전체를 클릭 통과로 취급해 포인터 입력을 아래 뷰로 전달한다.
   * - 사각형 지정: 해당 영역만 슬롯이 직접 받고 바깥(그림자 여백 등)은 아래 뷰로 전달한다.
   */
  readonly hitRect?: BridgePopupRect | null;
}

export interface BridgePopupSetStateInput {
  readonly holdCount: number;
  readonly showCount: number;
}

export interface BridgePopupSetSlotsInput {
  readonly slots: readonly BridgePopupSlotRect[];
}

export type BridgePopupToastMouseType = "mouseDown" | "mouseUp" | "contextMenu";

export interface BridgePopupMouseModifiers {
  readonly shift: boolean;
  readonly control: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
}

export interface BridgePopupCompleteToastMouseInput {
  readonly type: BridgePopupToastMouseType;
  readonly modifiers: BridgePopupMouseModifiers;
}

export function isPopupLayerSlotId(value: unknown): value is PopupLayerSlotId {
  return typeof value === "string" && SLOT_ID_SET.has(value);
}

/** 화면 문서가 `window.open`으로 풀 슬롯을 열 때 사용하는 고정 앱 URL을 만든다. */
export function buildPopupSlotUrl(origin: string, slot: PopupLayerSlotId): string {
  const normalized = origin.endsWith("/") ? origin.slice(0, -1) : origin;
  return `${normalized}${POPUP_LAYER_URL_PATH}?${POPUP_LAYER_SLOT_QUERY_PARAM}=${slot}`;
}

/**
 * `setWindowOpenHandler`가 허용할 정확히 한 모양의 풀 URL(`fleet-desktop://app/popup.html?slot=<id>`)만
 * 통과시킨다. 경로·출처 불일치, 여분의 쿼리·해시, 알 수 없는 슬롯은 모두 null로 거절한다.
 */
export function parsePopupSlotUrl(
  rawUrl: string,
  expectedOrigin: string = DEFAULT_APP_ORIGIN,
): PopupLayerSlotId | null {
  if (typeof rawUrl !== "string" || rawUrl.length === 0 || rawUrl.length > 256) return null;
  if (rawUrl.includes("\\") || rawUrl.includes("..") || /%2e|%2f|%5c/iu.test(rawUrl)) return null;
  let parsed: URL;
  let expected: URL;
  try {
    parsed = new URL(rawUrl);
    expected = new URL(expectedOrigin);
  } catch {
    return null;
  }
  if (
    parsed.protocol !== expected.protocol
    || parsed.hostname !== expected.hostname
    || parsed.port !== expected.port
    || parsed.username !== ""
    || parsed.password !== ""
  ) {
    return null;
  }
  if (parsed.pathname !== POPUP_LAYER_URL_PATH) return null;
  if (parsed.hash !== "") return null;

  const entries = [...parsed.searchParams.entries()];
  if (entries.length !== 1) return null;
  const [key, value] = entries[0]!;
  if (key !== POPUP_LAYER_SLOT_QUERY_PARAM) return null;
  return isPopupLayerSlotId(value) ? value : null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

export function validatePopupRect(raw: unknown): BridgePopupRect | null {
  if (!isPlainRecord(raw)) return null;
  if (
    !isFiniteInRange(raw.x, 0, MAX_POPUP_COORD_PX)
    || !isFiniteInRange(raw.y, 0, MAX_POPUP_COORD_PX)
    || !isFiniteInRange(raw.width, 1, MAX_POPUP_COORD_PX)
    || !isFiniteInRange(raw.height, 1, MAX_POPUP_COORD_PX)
  ) {
    return null;
  }
  return { x: raw.x, y: raw.y, width: raw.width, height: raw.height };
}

/**
 * 화면 문서 CSS px 사각형을 확대 배율(`zoom`)로 DIP로 옮긴 뒤 창 콘텐츠 범위(`0..contentWidth`,
 * `0..contentHeight`) 안으로만 잘라낸다. 크롬 여백·줄 높이·레일 폭 따위의 좌표 가감은 일절 하지 않는다.
 * 창 범위 밖으로 완전히 벗어난 사각형은 null을 돌려준다.
 */
export function clampCssRectToWindowBounds(
  rect: BridgePopupRect,
  zoom: number,
  contentBounds: { readonly width: number; readonly height: number },
): BridgePopupRect | null {
  if (
    !Number.isFinite(rect.x)
    || !Number.isFinite(rect.y)
    || !Number.isFinite(rect.width)
    || !Number.isFinite(rect.height)
    || !Number.isFinite(zoom)
    || zoom <= 0
    || !Number.isFinite(contentBounds.width)
    || !Number.isFinite(contentBounds.height)
  ) {
    return null;
  }
  const maxW = Math.floor(contentBounds.width);
  const maxH = Math.floor(contentBounds.height);
  if (maxW <= 0 || maxH <= 0) return null;

  const rawX1 = Math.round(rect.x * zoom);
  const rawY1 = Math.round(rect.y * zoom);
  const rawX2 = Math.round((rect.x + rect.width) * zoom);
  const rawY2 = Math.round((rect.y + rect.height) * zoom);

  const x1 = Math.max(0, Math.min(maxW, rawX1));
  const y1 = Math.max(0, Math.min(maxH, rawY1));
  const x2 = Math.max(0, Math.min(maxW, rawX2));
  const y2 = Math.max(0, Math.min(maxH, rawY2));

  const width = x2 - x1;
  const height = y2 - y1;
  if (width <= 0 || height <= 0) return null;
  return { x: x1, y: y1, width, height };
}

function validatePopupSetStateArgs(raw: unknown): BridgePopupSetStateInput | null {
  if (!isPlainRecord(raw)) return null;
  const { holdCount, showCount } = raw;
  if (
    typeof holdCount !== "number"
    || !Number.isSafeInteger(holdCount)
    || holdCount < 0
    || holdCount > MAX_POPUP_COUNT
  ) {
    return null;
  }
  if (
    typeof showCount !== "number"
    || !Number.isSafeInteger(showCount)
    || showCount < 0
    || showCount > MAX_POPUP_COUNT
  ) {
    return null;
  }
  return { holdCount, showCount };
}

function validatePopupSetSlotsArgs(raw: unknown): BridgePopupSetSlotsInput | null {
  if (!isPlainRecord(raw) || !Array.isArray(raw.slots)) return null;
  if (raw.slots.length > POPUP_LAYER_SLOT_IDS.length) return null;

  const seen = new Set<PopupLayerSlotId>();
  const slots: BridgePopupSlotRect[] = [];
  for (const item of raw.slots) {
    if (!isPlainRecord(item)) return null;
    if (!isPopupLayerSlotId(item.slot)) return null;
    if (seen.has(item.slot)) return null;
    seen.add(item.slot);

    const inputMode = item.inputMode;
    if (inputMode !== "hold" && inputMode !== "passive") return null;

    const zIndex = item.zIndex;
    if (
      typeof zIndex !== "number"
      || !Number.isSafeInteger(zIndex)
      || zIndex < 0
      || zIndex > MAX_POPUP_Z_INDEX
    ) {
      return null;
    }

    let rect: BridgePopupRect | null;
    if (item.rect === null) {
      rect = null;
    } else {
      rect = validatePopupRect(item.rect);
      if (rect === null) return null;
    }

    let hasHitRect = false;
    let hitRect: BridgePopupRect | null = null;
    if (item.hitRect !== undefined) {
      if (item.slot !== "toast" || inputMode !== "passive") return null;
      hasHitRect = true;
      if (item.hitRect === null) {
        hitRect = null;
      } else {
        hitRect = validatePopupRect(item.hitRect);
        if (hitRect === null) return null;
      }
    }

    slots.push({
      slot: item.slot,
      rect,
      zIndex,
      inputMode,
      ...(hasHitRect ? { hitRect } : {}),
    });
  }

  return { slots };
}

function validateCompleteToastMouseArgs(raw: unknown): BridgePopupCompleteToastMouseInput | null {
  if (!isPlainRecord(raw)) return null;
  if (raw.type !== "mouseDown" && raw.type !== "mouseUp" && raw.type !== "contextMenu") return null;
  if (!isPlainRecord(raw.modifiers)) return null;
  const { shift, control, alt, meta } = raw.modifiers;
  if (
    typeof shift !== "boolean"
    || typeof control !== "boolean"
    || typeof alt !== "boolean"
    || typeof meta !== "boolean"
  ) {
    return null;
  }
  return {
    type: raw.type,
    modifiers: { shift, control, alt, meta },
  };
}

function definePopupsAction<TName extends string, TArgs, TResult>(
  spec: Omit<BridgeActionSpec<TName, TArgs, TResult>, "_result">,
): BridgeActionSpec<TName, TArgs, TResult> {
  return spec;
}

/**
 * `popups` 도메인 고정 동작 목록.
 * - `popups.setState`: 계약 6.3 `hold()`/`show()` 계수(화면 팝업이 `PopupLayerSlot`으로 오를 때 사용)
 * - `popups.setSlots`: 데스크톱 React 크롬 및 뷰 풀의 단일 팝업 사각형 목록 통로
 * - `popups.completeToastMouse`: 메인이 수신한 실제 토스트 `before-mouse-event`에 해당 DOM 이벤트의 modifier 4비트만 결합해 통과 전달을 마무리한다(대상·좌표 전달 금지).
 */
export const POPUPS_BRIDGE_ACTIONS = {
  setState: definePopupsAction<"popups.setState", BridgePopupSetStateInput, { readonly ok: true }>({
    name: "popups.setState",
    budget: { capacity: 60, refillPerSecond: 120 },
    detachedAllowed: true,
    validate: validatePopupSetStateArgs,
  }),
  setSlots: definePopupsAction<"popups.setSlots", BridgePopupSetSlotsInput, { readonly ok: true }>({
    name: "popups.setSlots",
    budget: { capacity: 120, refillPerSecond: 240 },
    detachedAllowed: true,
    validate: validatePopupSetSlotsArgs,
  }),
  completeToastMouse: definePopupsAction<
    "popups.completeToastMouse",
    BridgePopupCompleteToastMouseInput,
    { readonly ok: true }
  >({
    name: "popups.completeToastMouse",
    budget: { capacity: 120, refillPerSecond: 240 },
    detachedAllowed: true,
    validate: validateCompleteToastMouseArgs,
  }),
} as const;

export const POPUPS_BRIDGE_EVENTS: Readonly<Record<string, BridgeEventSpec>> = {} as const;

export type PopupsBridgeActionKey = keyof typeof POPUPS_BRIDGE_ACTIONS;
export type PopupsBridgeActionSpec = (typeof POPUPS_BRIDGE_ACTIONS)[PopupsBridgeActionKey];
export type PopupsBridgeActionName = PopupsBridgeActionSpec["name"];

export const POPUPS_BRIDGE_ACTION_LIST: readonly PopupsBridgeActionSpec[] =
  Object.values(POPUPS_BRIDGE_ACTIONS);

export const POPUPS_BRIDGE_ACTIONS_BY_NAME: ReadonlyMap<
  PopupsBridgeActionName,
  PopupsBridgeActionSpec
> = new Map(POPUPS_BRIDGE_ACTION_LIST.map((spec) => [spec.name, spec]));
