/**
 * `pages` 도메인 브리지 동작·푸시 주제 목록과 순수 인자 검증 (`bridge/pages.ts`).
 *
 * - 계약 6.4 `PageSlot`의 고정 동작과 푸시 주제를 정의한다.
 * - `pages.setBounds`는 화면 문서(및 떼어낸 브라우저 창)가 페이지 영역의 CSS px 사각형을
 *   메인으로 보내는 유일한 페이지 좌표 통로다.
 * - Node·DOM·Electron을 가져오지 않는다.
 */

import type { BrowserScreenshotSource } from "@fleet-console/protocol/desktop/browser-chrome";
import { isValidConnectionId } from "./connections.js";
import type {
  BridgeActionSpec,
  BridgeEventAudience,
  BridgeEventSpec,
} from "./shell.js";

const SAFE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,120}$/u;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/u;
const SHORTCUT_CHORD_PATTERN = /^[^\u0000-\u001f\u007f]{1,64}$/u;
const MAX_PAGE_COORD_PX = 16_384;
const MAX_FORWARDED_SHORTCUTS = 128;

export interface BridgePageBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface BridgePageViewport {
  readonly width: number;
  readonly height: number;
}

export type BridgePagePresentation = "attached" | "detached" | "none";

export interface BridgePagePresentationEntry {
  readonly connectionId: string;
  readonly surfaceId: string;
  readonly presentation: BridgePagePresentation;
}

export interface BridgePageSurfaceRef {
  readonly connectionId: string;
  readonly surfaceId: string;
}

export interface BridgePageAttachInput extends BridgePageSurfaceRef {
  readonly bounds: BridgePageBounds | null;
}

export type BridgePageAttachResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string };

export interface BridgePageSetBoundsInput extends BridgePageSurfaceRef {
  readonly bounds: BridgePageBounds;
  /** 수평 슬라이드 전환 중이면 우측 창 경계 클리핑 대신 정착 폭을 유지해 매 프레임 웹 뷰포트 리사이즈를 막는다. */
  readonly sliding?: boolean;
}

export interface BridgePageSelectSpaceInput extends BridgePageSurfaceRef {
  readonly spaceId: string;
}

export interface BridgePageForwardedShortcutsInput {
  readonly chords: readonly string[];
}

export interface BridgePageAttachmentResultInput {
  readonly requestId: string;
  readonly accepted: boolean;
}

export interface BridgePageHostRequestEvent {
  readonly connectionId: string;
  readonly surfaceId: string;
  readonly action: "show" | "hide";
}

export interface BridgePageAttachmentEvent {
  readonly requestId: string;
  readonly connectionId: string;
  readonly surfaceId: string;
  readonly kind: "screenshot" | "annotation";
  readonly pngBytes: Uint8Array;
  readonly source?: BrowserScreenshotSource;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSafeId(value: unknown): value is string {
  return typeof value === "string" && SAFE_ID_PATTERN.test(value);
}

function isFiniteInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

export function validatePageBounds(raw: unknown): BridgePageBounds | null {
  if (!isPlainRecord(raw)) return null;
  if (
    !isFiniteInRange(raw.x, 0, MAX_PAGE_COORD_PX)
    || !isFiniteInRange(raw.y, 0, MAX_PAGE_COORD_PX)
    || !isFiniteInRange(raw.width, 0, MAX_PAGE_COORD_PX)
    || !isFiniteInRange(raw.height, 0, MAX_PAGE_COORD_PX)
  ) {
    return null;
  }
  return { x: raw.x, y: raw.y, width: raw.width, height: raw.height };
}

function validatePageSurfaceArgs(raw: unknown): BridgePageSurfaceRef | null {
  if (!isPlainRecord(raw)) return null;
  if (!isValidConnectionId(raw.connectionId) || !isSafeId(raw.surfaceId)) return null;
  return { connectionId: raw.connectionId, surfaceId: raw.surfaceId };
}

function validatePageAttachArgs(raw: unknown): BridgePageAttachInput | null {
  const surface = validatePageSurfaceArgs(raw);
  if (!surface || !isPlainRecord(raw)) return null;
  if (raw.bounds === null) {
    return { ...surface, bounds: null };
  }
  const bounds = validatePageBounds(raw.bounds);
  if (!bounds) return null;
  return { ...surface, bounds };
}

function validatePageSetBoundsArgs(raw: unknown): BridgePageSetBoundsInput | null {
  const surface = validatePageSurfaceArgs(raw);
  if (!surface || !isPlainRecord(raw)) return null;
  const bounds = validatePageBounds(raw.bounds);
  if (!bounds) return null;
  if (raw.sliding !== undefined && typeof raw.sliding !== "boolean") return null;
  return raw.sliding === true ? { ...surface, bounds, sliding: true } : { ...surface, bounds };
}

function validatePageSelectSpaceArgs(raw: unknown): BridgePageSelectSpaceInput | null {
  const surface = validatePageSurfaceArgs(raw);
  if (!surface || !isPlainRecord(raw)) return null;
  if (!isSafeId(raw.spaceId)) return null;
  return { ...surface, spaceId: raw.spaceId };
}

function validateForwardedShortcutsArgs(raw: unknown): BridgePageForwardedShortcutsInput | null {
  if (!isPlainRecord(raw) || !Array.isArray(raw.chords)) return null;
  if (raw.chords.length > MAX_FORWARDED_SHORTCUTS) return null;
  const chords: string[] = [];
  for (const item of raw.chords) {
    if (typeof item !== "string" || !SHORTCUT_CHORD_PATTERN.test(item)) return null;
    chords.push(item);
  }
  return { chords };
}

function validateAttachmentResultArgs(raw: unknown): BridgePageAttachmentResultInput | null {
  if (!isPlainRecord(raw)) return null;
  if (typeof raw.requestId !== "string" || !REQUEST_ID_PATTERN.test(raw.requestId)) return null;
  if (typeof raw.accepted !== "boolean") return null;
  return { requestId: raw.requestId, accepted: raw.accepted };
}

function definePagesAction<TName extends string, TArgs, TResult>(
  spec: Omit<BridgeActionSpec<TName, TArgs, TResult>, "_result">,
): BridgeActionSpec<TName, TArgs, TResult> {
  return spec;
}

function definePagesEvent<TTopic extends string, TSubscribeMethod extends string, TPayload>(
  topic: TTopic,
  subscribeMethod: TSubscribeMethod,
  policy: {
    readonly audience?: BridgeEventAudience;
    readonly windowScoped?: boolean;
    readonly surfaceScoped?: boolean;
  } = {},
): BridgeEventSpec<TTopic, TSubscribeMethod, TPayload> {
  return {
    topic,
    subscribeMethod,
    ...(policy.audience !== undefined ? { audience: policy.audience } : {}),
    ...(policy.windowScoped !== undefined ? { windowScoped: policy.windowScoped } : {}),
    ...(policy.surfaceScoped !== undefined ? { surfaceScoped: policy.surfaceScoped } : {}),
  };
}

/**
 * `pages` 도메인 고정 동작 목록.
 * - `pages.setBounds`만 떼어낸 브라우저 창에서 호출을 허용한다(`detachedAllowed: true`,
 *   메인이 호출자의 바인딩 표면과 일치하는지 추가 검증한다).
 */
export const PAGES_BRIDGE_ACTIONS = {
  attach: definePagesAction<"pages.attach", BridgePageAttachInput, BridgePageAttachResult>({
    name: "pages.attach",
    budget: { capacity: 10, refillPerSecond: 2 },
    detachedAllowed: false,
    validate: validatePageAttachArgs,
  }),
  setBounds: definePagesAction<"pages.setBounds", BridgePageSetBoundsInput, { readonly ok: true }>({
    name: "pages.setBounds",
    budget: { capacity: 120, refillPerSecond: 240 },
    detachedAllowed: true,
    validate: validatePageSetBoundsArgs,
  }),
  detach: definePagesAction<"pages.detach", BridgePageSurfaceRef, { readonly ok: true }>({
    name: "pages.detach",
    budget: { capacity: 10, refillPerSecond: 2 },
    detachedAllowed: false,
    validate: validatePageSurfaceArgs,
  }),
  selectSpace: definePagesAction<"pages.selectSpace", BridgePageSelectSpaceInput, { readonly ok: true }>({
    name: "pages.selectSpace",
    budget: { capacity: 20, refillPerSecond: 5 },
    detachedAllowed: false,
    validate: validatePageSelectSpaceArgs,
  }),
  focusWindow: definePagesAction<"pages.focusWindow", BridgePageSurfaceRef, { readonly ok: true }>({
    name: "pages.focusWindow",
    budget: { capacity: 10, refillPerSecond: 2 },
    detachedAllowed: false,
    validate: validatePageSurfaceArgs,
  }),
  closeWindow: definePagesAction<"pages.closeWindow", BridgePageSurfaceRef, { readonly ok: true }>({
    name: "pages.closeWindow",
    budget: { capacity: 10, refillPerSecond: 2 },
    detachedAllowed: false,
    validate: validatePageSurfaceArgs,
  }),
  setForwardedShortcuts: definePagesAction<
    "pages.setForwardedShortcuts",
    BridgePageForwardedShortcutsInput,
    { readonly ok: true }
  >({
    name: "pages.setForwardedShortcuts",
    budget: { capacity: 10, refillPerSecond: 2 },
    detachedAllowed: false,
    validate: validateForwardedShortcutsArgs,
  }),
  attachmentResult: definePagesAction<
    "pages.attachmentResult",
    BridgePageAttachmentResultInput,
    { readonly ok: true }
  >({
    name: "pages.attachmentResult",
    budget: { capacity: 20, refillPerSecond: 5 },
    detachedAllowed: false,
    validate: validateAttachmentResultArgs,
  }),
} as const;

export const PAGES_BRIDGE_EVENTS = {
  "pages.viewportChanged": definePagesEvent<
    "pages.viewportChanged",
    "pagesViewportChanged",
    BridgePageViewport | null
  >("pages.viewportChanged", "pagesViewportChanged", { audience: "main" }),
  "pages.presentationChanged": definePagesEvent<
    "pages.presentationChanged",
    "pagesPresentationChanged",
    BridgePagePresentationEntry
  >("pages.presentationChanged", "pagesPresentationChanged", { audience: "main" }),
  "pages.hostRequest": definePagesEvent<
    "pages.hostRequest",
    "pagesHostRequest",
    BridgePageHostRequestEvent
  >("pages.hostRequest", "pagesHostRequest", { audience: "main" }),
  "pages.attachment": definePagesEvent<
    "pages.attachment",
    "pagesAttachment",
    BridgePageAttachmentEvent
  >("pages.attachment", "pagesAttachment", { audience: "main" }),
} as const;

export type PagesBridgeActionKey = keyof typeof PAGES_BRIDGE_ACTIONS;
export type PagesBridgeActionSpec = (typeof PAGES_BRIDGE_ACTIONS)[PagesBridgeActionKey];
export type PagesBridgeActionName = PagesBridgeActionSpec["name"];

export const PAGES_BRIDGE_ACTION_LIST: readonly PagesBridgeActionSpec[] =
  Object.values(PAGES_BRIDGE_ACTIONS);

export const PAGES_BRIDGE_ACTIONS_BY_NAME: ReadonlyMap<
  PagesBridgeActionName,
  PagesBridgeActionSpec
> = new Map(PAGES_BRIDGE_ACTION_LIST.map((spec) => [spec.name, spec]));
