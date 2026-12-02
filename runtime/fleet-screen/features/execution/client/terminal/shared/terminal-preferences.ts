import { fontFamilyForAxis, type ConsoleFontSettings } from "@fleet-console/protocol/features/settings/shared/fonts";
export type TerminalRenderer = "webgl" | "dom";

export type TerminalInactiveFlush = "saving" | "balanced" | "instant";

export const DEFAULT_TERMINAL_INACTIVE_FLUSH: TerminalInactiveFlush = "balanced";

// 선택하지 않은 패널이 출력을 화면에 옮기는 주기. 활성 패널은 이 설정의 대상이 아니다 — 사용자가
// 보고 있는 터미널을 느리게 만드는 선택지는 만들지 않는다. balanced가 이 설정이 생기기 전의 동작이다.
const TERMINAL_INACTIVE_FLUSH_MS: Record<TerminalInactiveFlush, number> = {
  saving: 500,
  balanced: 250,
  instant: 50,
};

export function terminalInactiveFlushMs(inactiveFlush: TerminalInactiveFlush): number {
  return TERMINAL_INACTIVE_FLUSH_MS[inactiveFlush];
}

export function isTerminalInactiveFlush(value: unknown): value is TerminalInactiveFlush {
  return value === "saving" || value === "balanced" || value === "instant";
}

// 스크롤백 줄 수. xterm 기본값(1000)은 빌드·테스트 로그 한 번이면 앞이 잘린다. 서버 영속이라
// 콘솔을 따라다니고, 바꾸면 열린 터미널에도 곧바로 적용된다(줄이면 그만큼 앞 줄이 버려진다).
export const TERMINAL_SCROLLBACK_CHOICES = [1_000, 10_000, 50_000] as const;

export type TerminalScrollback = (typeof TERMINAL_SCROLLBACK_CHOICES)[number];

export const DEFAULT_TERMINAL_SCROLLBACK: TerminalScrollback = 10_000;

export function isTerminalScrollback(value: unknown): value is TerminalScrollback {
  return TERMINAL_SCROLLBACK_CHOICES.some((choice) => choice === value);
}

// 채팅 폭 프리셋. 대화 컬럼과 입력창이 함께 따르는 하나의 값이고, chat.css의 data-reading-width
// 오버라이드와 한 벌이다 — reading이 UI 글자 크기에 자릿수를 곱한 중앙 컬럼이다. 폰트처럼 서버 영속(플러그인
// 설정)이라 콘솔을 따라다닌다.
export type ChatReadingWidth = "reading" | "wide" | "full";

export const CHAT_READING_WIDTHS = ["reading", "wide", "full"] as const satisfies readonly ChatReadingWidth[];

export const DEFAULT_CHAT_READING_WIDTH: ChatReadingWidth = "reading";

export function isChatReadingWidth(value: unknown): value is ChatReadingWidth {
  return value === "reading" || value === "wide" || value === "full";
}

/**
 * 순환의 다음 단계.
 *
 * `choices`는 지금 이 판면에서 **서로 다른 폭으로 그려지는** 프리셋만 담은 목록이다. 좁은
 * 패널에서는 reading·넓게·전체가 같은 폭으로 접히므로, 그대로 세 단을 돌리면 눌러도 아무 일이
 * 없는 단계가 생긴다. 무엇이 접히는지는 판면의 실제 폭을 아는 쪽(컴포저)이 재서 건넨다.
 */
export function nextChatReadingWidth(
  width: ChatReadingWidth,
  choices: readonly ChatReadingWidth[] = CHAT_READING_WIDTHS,
): ChatReadingWidth {
  const list = choices.length > 0 ? choices : CHAT_READING_WIDTHS;
  const index = list.indexOf(width);
  // 현재 값이 접혀 목록에 없으면(저장된 넓게가 이 폭에서 전체와 같을 때) 첫 단으로 돌아간다.
  return list[(index + 1) % list.length] ?? DEFAULT_CHAT_READING_WIDTH;
}

// 이전 대화 자동 접기. 켜 두면(기본) 새 턴이 설 때마다 앞선 문답을 밴드 뒤로 접는다 — 이 설정이
// 생기기 전의 동작 그대로다. 끄면 앞선 문답을 펼친 채 둔다. 채팅 폭처럼 서버 영속이라 모든 채팅
// 패널과 창이 같은 값을 따르고, 밴드를 손으로 펼치고 접는 것은 그 패널에서만 유효하다.
export const DEFAULT_CHAT_HISTORY_AUTO_FOLD = true;

export type TerminalFontId = "cascadia" | "jetbrains" | "fira-code" | "source-code-pro";

export type TerminalFontSource = "curated" | "custom";

export interface TerminalFontSettings {
  readonly source: TerminalFontSource;
  readonly id: TerminalFontId | null;
  readonly customName: string;
  /* 선택 서체에 없는 CJK 글리프를 그릴 서체. 빈 문자열이면 번들 서체만 쓴다. 주 서체와 다른 축인
     이유는 커버리지가 겹치지 않기 때문이다 — 라틴 등폭 서체 중 CJK를 가진 것은 사실상 없고, 그
     둘을 한 선택지로 묶으면 라틴 취향과 CJK 가독성 중 하나를 포기해야 한다. */
  readonly cjkFallbackName: string;
  readonly family: string;
  readonly size: number;
}

import { fontResolves, quoteFontFamily, sanitizeFontFamilyName, withFontFallback } from "@fleet-console/font-picker/resolve";


export interface CuratedTerminalFont {
  readonly id: TerminalFontId;
  readonly name: string;
  readonly familyName: string;
  readonly meta: string;
}

export interface TerminalFontResolution {
  readonly status: "self-hosted" | "resolved" | "fallback";
  readonly fallbackName: string;
}

interface StoredTerminalFontSettings {
  readonly source?: unknown;
  readonly id?: unknown;
  readonly customName?: unknown;
  readonly cjkFallbackName?: unknown;
  readonly size?: unknown;
}

const SYMBOLS_NERD_FONT_MONO_FAMILY = "Symbols Nerd Font Mono";
/* 번들 CJK 폴백 — 큐레이트 4종도, ui-monospace/SF Mono/Menlo도 CJK 글리프가 없다. 이 서체가
   없으면 한글만 체인을 전부 빠져나가 OS 기본 폴백(비례폭 고딕)이 그리고, 같은 줄의 라틴과 굵기·
   폭이 어긋나 "폰트가 깨진" 것처럼 읽힌다. 번들인 이유는 이것뿐이 아니다: 통짜 CJK 웹폰트는 굵기당
   수 MB고, unicode-range로 쪼갠 서브셋은 첫 CJK 글자에 반응해 반드시 늦게 도착하는데 xterm의
   WebGL 글리프 아틀라스는 터미널 간 모듈 공유라 한 터미널이 비울 수 없어 폴백 글리프가 영구히
   구워진다. 그래서 선대기 가능한 한글 통짜 서브셋 하나만 싣고, 가나·한자는 사용자가 고른 설치
   서체(로드가 없어 아틀라스 경합도 없다)에 맡긴다. */
export const BUNDLED_CJK_FALLBACK_FAMILY = "Nanum Gothic Coding";
const BASE_MONO_FALLBACK_STACK = `ui-monospace, "SF Mono", Menlo, "${SYMBOLS_NERD_FONT_MONO_FAMILY}", monospace`;

/* 사용자가 고른 CJK 폴백이 번들 서체보다 앞에 서고, 번들 서체는 그 뒤에 남는다 — 지우지 않는
   이유는 커버리지가 스크립트마다 갈리기 때문이다. 가나·한자만 있고 한글이 없는 일본어 서체를
   골랐을 때 번들을 치우면 한글이 다시 OS 폴백으로 샌다. 선택 서체 바로 뒤에 두는 이유는 뒤쪽
   (ui-monospace 다음)에 두면 그 제네릭이 플랫폼마다 무엇으로 풀리는지에 CJK 렌더가 의존하기
   때문이다. */
export function terminalFontFallbackStack(cjkFallbackName: string): string {
  const chosen = sanitizeFontFamilyName(cjkFallbackName);
  const head = chosen && chosen !== BUNDLED_CJK_FALLBACK_FAMILY ? `${quoteFontFamily(chosen)}, ` : "";
  return `${head}${quoteFontFamily(BUNDLED_CJK_FALLBACK_FAMILY)}, ${BASE_MONO_FALLBACK_STACK}`;
}

export function curatedTerminalFontFamily(id: TerminalFontId | null, cjkFallbackName: string): string {
  return `${quoteFontFamily(curatedTerminalFontById(id).familyName)}, ${terminalFontFallbackStack(cjkFallbackName)}`;
}

export function defaultTerminalFontFamily(cjkFallbackName: string): string {
  return curatedTerminalFontFamily(DEFAULT_TERMINAL_FONT_ID, cjkFallbackName);
}

const DEFAULT_TERMINAL_FONT_SIZE = 13;
const MIN_TERMINAL_FONT_SIZE = 10;
const MAX_TERMINAL_FONT_SIZE = 22;

export const TERMINAL_FONT_SIZE_RANGE = {
  min: MIN_TERMINAL_FONT_SIZE,
  max: MAX_TERMINAL_FONT_SIZE,
};

export const DEFAULT_TERMINAL_FONT_ID: TerminalFontId = "jetbrains";

export const CURATED_TERMINAL_FONTS: readonly CuratedTerminalFont[] = [
  { id: "cascadia", name: "Cascadia Code", familyName: "Cascadia Code Variable", meta: "Variable · terminal tuned" },
  { id: "jetbrains", name: "JetBrains Mono", familyName: "JetBrains Mono Variable", meta: "Variable · console mono" },
  { id: "fira-code", name: "Fira Code", familyName: "Fira Code Variable", meta: "Variable · ligatures" },
  { id: "source-code-pro", name: "Source Code Pro", familyName: "Source Code Pro Variable", meta: "Variable · Adobe mono" },
];

export const DEFAULT_TERMINAL_FONT = CURATED_TERMINAL_FONTS[1] as CuratedTerminalFont;

export function curatedTerminalFontById(id: TerminalFontId | null): CuratedTerminalFont {
  return CURATED_TERMINAL_FONTS.find((font) => font.id === id) ?? DEFAULT_TERMINAL_FONT;
}

export function createDefaultTerminalFontSettings(): TerminalFontSettings {
  return createCuratedTerminalFontSettings(DEFAULT_TERMINAL_FONT_ID, DEFAULT_TERMINAL_FONT_SIZE, "");
}

export function createCuratedTerminalFontSettings(id: TerminalFontId | null, size: number, cjkFallbackName = ""): TerminalFontSettings {
  const font = curatedTerminalFontById(id);
  const cjk = sanitizeCustomFontFamilyName(cjkFallbackName);
  return {
    source: "curated",
    id: font.id,
    customName: "",
    cjkFallbackName: cjk,
    family: curatedTerminalFontFamily(font.id, cjk),
    size: clampTerminalFontSize(size),
  };
}

export function createCustomTerminalFontSettings(customName: string, size: number, cjkFallbackName = ""): TerminalFontSettings {
  const sanitizedName = sanitizeCustomFontFamilyName(customName);
  const cjk = sanitizeCustomFontFamilyName(cjkFallbackName);
  return {
    source: "custom",
    id: null,
    customName: sanitizedName,
    cjkFallbackName: cjk,
    family: withFontFallback(sanitizedName, defaultTerminalFontFamily(cjk)),
    size: clampTerminalFontSize(size),
  };
}

export function createTerminalFontSettings(settings: TerminalFontSettings, cjkFallbackName: string): TerminalFontSettings {
  return settings.source === "custom"
    ? createCustomTerminalFontSettings(settings.customName, settings.size, cjkFallbackName)
    : createCuratedTerminalFontSettings(settings.id, settings.size, cjkFallbackName);
}

export function parseTerminalFontSettingsValue(value: unknown): TerminalFontSettings | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const stored = value as StoredTerminalFontSettings;
  const size = clampTerminalFontSize(typeof stored.size === "number" ? stored.size : DEFAULT_TERMINAL_FONT_SIZE);
  // 필드가 없는 옛 저장본은 번들 폴백만 쓰던 상태 그대로 읽힌다 — 값 부재가 곧 기본값이라 판본이 필요없다.
  const cjk = typeof stored.cjkFallbackName === "string" ? stored.cjkFallbackName : "";
  if (stored.source === "custom" && typeof stored.customName === "string") {
    return createCustomTerminalFontSettings(stored.customName, size, cjk);
  }
  if (typeof stored.id === "string" && isTerminalFontId(stored.id)) {
    return createCuratedTerminalFontSettings(stored.id, size, cjk);
  }
  return null;
}

export function parseStoredTerminalFontSettings(raw: string | null): TerminalFontSettings {
  if (!raw) return createDefaultTerminalFontSettings();
  try {
    const parsed = parseTerminalFontSettingsValue(JSON.parse(raw) as unknown);
    if (parsed !== null) return parsed;
  } catch {
    // 손상된 localStorage 값은 기본 JetBrains Mono self-hosted 설정으로 복구한다.
  }
  return createDefaultTerminalFontSettings();
}

export function serializeTerminalFontSettings(settings: TerminalFontSettings): string {
  return JSON.stringify({
    source: settings.source,
    id: settings.id,
    customName: settings.customName,
    cjkFallbackName: settings.cjkFallbackName,
    size: settings.size,
  });
}

export function clampTerminalFontSize(size: number): number {
  if (!Number.isFinite(size)) return DEFAULT_TERMINAL_FONT_SIZE;
  return Math.min(MAX_TERMINAL_FONT_SIZE, Math.max(MIN_TERMINAL_FONT_SIZE, Math.round(size)));
}

export function resolveTerminalFont(settings: TerminalFontSettings): TerminalFontResolution {
  if (settings.source === "curated") {
    return { status: "self-hosted", fallbackName: DEFAULT_TERMINAL_FONT.name };
  }
  if (!settings.customName) {
    return { status: "fallback", fallbackName: DEFAULT_TERMINAL_FONT.name };
  }
  return {
    status: fontResolves(settings.customName) ? "resolved" : "fallback",
    fallbackName: DEFAULT_TERMINAL_FONT.name,
  };
}

function isTerminalFontId(value: string): value is TerminalFontId {
  return CURATED_TERMINAL_FONTS.some((font) => font.id === value);
}

function sanitizeCustomFontFamilyName(name: string): string {
  return sanitizeFontFamilyName(name);
}

import { useSyncExternalStore } from "react";

import type { KeyValueStore, SubscribableKeyValueStore } from "../../../../../core/client/src/runtime/screen-storage.js";
import { getTransitionalStorage, hasTransitionalStorage } from "../../../../../core/client/src/runtime/transitional/index.js";
import type { ClientSettingsCapability } from "../../../../settings/shared/client-ports.js";


interface TerminalPrefsState {
  readonly renderer: TerminalRenderer;
  readonly inactiveFlush: TerminalInactiveFlush;
  readonly font: TerminalFontSettings;
  readonly chatReadingWidth: ChatReadingWidth;
  /** 사람이 채팅 폭을 직접 골랐는가(서버에 저장된 값이 있거나 이 실행에서 바꿨다). 고르지 않았으면 화면의 기본 폭이 선다. */
  readonly chatReadingWidthChosen: boolean;
  /** 새 턴이 설 때 앞선 문답을 밴드 뒤로 접는가. 끄면 펼친 채 둔다. */
  readonly chatHistoryAutoFold: boolean;
  readonly scrollback: TerminalScrollback;
  /** 드래그로 고른 글을 곧바로 클립보드에 넣는가. 끄면 선택만 하고, 복사는 ⌘C/Ctrl+Shift+C로 한다. */
  readonly copyOnSelect: boolean;
}

type Listener = () => void;

const RENDERER_KEY = "fleet-plugin.terminal.renderer";
const INACTIVE_FLUSH_KEY = "fleet-plugin.terminal.inactiveFlush";

const listeners = new Set<Listener>();

let loadedFromDevice: SubscribableKeyValueStore | null = readDeviceStorage();
let state: TerminalPrefsState = initState(loadedFromDevice);

function readDeviceStorage(): SubscribableKeyValueStore | null {
  return hasTransitionalStorage() ? getTransitionalStorage().device : null;
}

function hydrateDevicePrefsIfNeeded(): void {
  const device = readDeviceStorage();
  if (!device || device === loadedFromDevice) return;
  loadedFromDevice = device;
  const renderer = readStoredRenderer(device);
  const inactiveFlush = readStoredInactiveFlush(device);
  if (state.renderer !== renderer || state.inactiveFlush !== inactiveFlush) {
    state = { ...state, renderer, inactiveFlush };
  }
}
let settingsCapability: ClientSettingsCapability | null = null;
let chatReadingWidthWriteEpoch = 0;
let chatHistoryAutoFoldWriteEpoch = 0;
let behaviorWriteEpoch = 0;
let terminalSettingsWriteFlight: Promise<void> | null = null;


interface TerminalFontSettingsPort {
  readonly read: () => ConsoleFontSettings;
  readonly subscribe: (listener: () => void) => () => void;
}
let disconnectFontSettings: (() => void) | null = null;

export function connectTerminalFontSettings(port: TerminalFontSettingsPort): void {
  disconnectFontSettings?.();
  const sync = () => {
    const fonts = port.read();
    const value = fonts.terminal ?? fonts.code;
    const selection = value.font;
    const cjk = fonts.code.cjk;
    const font = selection.source === "system"
      ? createCustomTerminalFontSettings(selection.familyName, value.size, cjk)
      : createCuratedTerminalFontSettings(selection.source === "builtin" && selection.id === "jetbrains-mono" ? "jetbrains"
        : selection.source === "builtin" && isTerminalFontId(selection.id) ? selection.id : "jetbrains", value.size, cjk);
    const next = { ...font, family: fontFamilyForAxis(fonts, "code", true) };
    if ((Object.keys(next) as (keyof TerminalFontSettings)[]).some((key) => next[key] !== state.font[key])) patchState({ font: next });
  };
  disconnectFontSettings = port.subscribe(sync);
  sync();
}

export function connectTerminalSettings(settings: ClientSettingsCapability): void {
  // 재연결 시 진행 중인 채팅 폭 하이드레이션을 폐기한다.
  chatReadingWidthWriteEpoch += 1;
  chatHistoryAutoFoldWriteEpoch += 1;
  behaviorWriteEpoch += 1;
  settingsCapability = settings;
  void hydrateTerminalSettingsFromServer();
}

export function getTerminalPrefsSnapshot(): TerminalPrefsState {
  hydrateDevicePrefsIfNeeded();
  return state;
}

export function useTerminalPrefs(): TerminalPrefsState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * 채팅 폭이 지금 쓰는 값 — 사람이 고른 값이 있으면 그 값, 없으면 화면의 기본 폭이다. 캔버스의 기본은 읽기 폭이고,
 * 대화 중심 화면은 서 있는 동안 기본을 전체(Fit)로 바꾼다(setChatReadingWidthDefault). 고른 값은 어느 화면에서나 그대로다.
 */
export function useChatReadingWidth(): ChatReadingWidth {
  const read = () => effectiveChatReadingWidth();
  return useSyncExternalStore(subscribe, read, read);
}

let defaultChatReadingWidth: ChatReadingWidth = DEFAULT_CHAT_READING_WIDTH;

function effectiveChatReadingWidth(): ChatReadingWidth {
  return state.chatReadingWidthChosen ? state.chatReadingWidth : defaultChatReadingWidth;
}

/** 이 화면의 기본 채팅 폭을 둔다 — 돌려준 함수로 앞의 기본을 되살린다. 사람이 고른 폭은 바꾸지 않는다. */
export function setChatReadingWidthDefault(width: ChatReadingWidth): () => void {
  const previous = defaultChatReadingWidth;
  if (previous !== width) {
    defaultChatReadingWidth = width;
    emit();
  }
  return () => {
    if (defaultChatReadingWidth !== width) return;
    defaultChatReadingWidth = previous;
    emit();
  };
}

export function useChatHistoryAutoFold(): boolean {
  return useSyncExternalStore(subscribe, () => state.chatHistoryAutoFold, () => state.chatHistoryAutoFold);
}


export function setTerminalRenderer(renderer: TerminalRenderer): void {
  hydrateDevicePrefsIfNeeded();
  writeStoredRenderer(renderer);
  patchState({ renderer });
}

export function setTerminalInactiveFlush(inactiveFlush: TerminalInactiveFlush): void {
  hydrateDevicePrefsIfNeeded();
  writeStoredInactiveFlush(inactiveFlush);
  patchState({ inactiveFlush });
}

export function setTerminalScrollback(scrollback: TerminalScrollback): void {
  behaviorWriteEpoch += 1;
  patchState({ scrollback });
  void pushBehaviorToServer({ scrollback });
}

export function setTerminalCopyOnSelect(copyOnSelect: boolean): void {
  behaviorWriteEpoch += 1;
  patchState({ copyOnSelect });
  void pushBehaviorToServer({ copyOnSelect });
}

async function pushBehaviorToServer(patch: Record<string, unknown>): Promise<void> {
  const settings = settingsCapability;
  if (!settings) return;
  try {
    await mergeTerminalSettingsRecord(settings, patch);
  } catch {
    // best-effort — write 실패 시 조용히 무시한다.
  }
}

export function setChatReadingWidth(width: ChatReadingWidth): void {
  chatReadingWidthWriteEpoch += 1;
  patchState({ chatReadingWidth: width, chatReadingWidthChosen: true });
  void pushChatReadingWidthToServer(width);
}

export function setChatHistoryAutoFold(autoFold: boolean): void {
  chatHistoryAutoFoldWriteEpoch += 1;
  patchState({ chatHistoryAutoFold: autoFold });
  void pushBehaviorToServer({ chatHistoryAutoFold: autoFold });
}

async function hydrateTerminalSettingsFromServer(): Promise<void> {
  if (!settingsCapability) return;
  const widthEpoch = chatReadingWidthWriteEpoch;
  const autoFoldEpoch = chatHistoryAutoFoldWriteEpoch;
  const behaviorEpoch = behaviorWriteEpoch;
  try {
    const value = await settingsCapability.read();
    if (value !== null && behaviorEpoch === behaviorWriteEpoch) {
      const storedScrollback = value["scrollback"];
      const storedCopyOnSelect = value["copyOnSelect"];
      patchState({
        ...(isTerminalScrollback(storedScrollback) ? { scrollback: storedScrollback } : {}),
        ...(typeof storedCopyOnSelect === "boolean" ? { copyOnSelect: storedCopyOnSelect } : {}),
      });
    }
    if (value !== null) {
      // 채팅 폭은 서버 값이 전부다 — 새 선호라 폰트 같은 localStorage 시드 마이그레이션이 없다.
      // 퇴역한 chatComposerWidth 가 남아 있어도 읽지 않는다: 입력창은 이제 이 값을 그대로 따른다.
      const storedWidth = value["chatReadingWidth"];
      if (isChatReadingWidth(storedWidth) && widthEpoch === chatReadingWidthWriteEpoch) {
        patchState({ chatReadingWidth: storedWidth, chatReadingWidthChosen: true });
      }
      // 값이 없으면 기본(켜짐)이 그대로 선다 — 이 설정이 생기기 전 콘솔의 동작이다.
      const storedAutoFold = value["chatHistoryAutoFold"];
      if (typeof storedAutoFold === "boolean" && autoFoldEpoch === chatHistoryAutoFoldWriteEpoch) {
        patchState({ chatHistoryAutoFold: storedAutoFold });
      }
    }

  } catch {
    // best-effort — read 실패 시 조용히 현 상태 유지.
  }
}

async function pushChatReadingWidthToServer(width: ChatReadingWidth): Promise<void> {
  const settings = settingsCapability;
  if (!settings) return;
  try {
    await mergeTerminalSettingsRecord(settings, { chatReadingWidth: width });
  } catch {
    // best-effort — write 실패 시 조용히 무시한다.
  }
}

export function mergeTerminalSettingsRecord(settings: ClientSettingsCapability, patch: Record<string, unknown>): Promise<void> {
  const merge = async () => {
    const current = await settings.read();
    await settings.write({ ...(current ?? {}), ...patch });
  };
  const previous = terminalSettingsWriteFlight;
  const write = previous ? previous.catch(() => undefined).then(merge) : merge();
  terminalSettingsWriteFlight = write;
  void write.finally(() => {
    if (terminalSettingsWriteFlight === write) terminalSettingsWriteFlight = null;
  }).catch(() => undefined);
  return write;
}

function readStoredRenderer(device: KeyValueStore | null): TerminalRenderer {
  try {
    const stored = device?.get(RENDERER_KEY) ?? null;
    return stored === "webgl" || stored === "dom" ? stored : "webgl";
  } catch {
    return "webgl";
  }
}

function readStoredInactiveFlush(device: KeyValueStore | null): TerminalInactiveFlush {
  try {
    const stored = device?.get(INACTIVE_FLUSH_KEY) ?? null;
    return isTerminalInactiveFlush(stored) ? stored : DEFAULT_TERMINAL_INACTIVE_FLUSH;
  } catch {
    return DEFAULT_TERMINAL_INACTIVE_FLUSH;
  }
}

function writeStoredInactiveFlush(inactiveFlush: TerminalInactiveFlush): void {
  try {
    readDeviceStorage()?.set(INACTIVE_FLUSH_KEY, inactiveFlush);
  } catch {
    // 저장소가 막힌 환경에서는 현재 세션 상태만 유지한다.
  }
}


function writeStoredRenderer(renderer: TerminalRenderer): void {
  try {
    readDeviceStorage()?.set(RENDERER_KEY, renderer);
  } catch {
    // 저장소가 막힌 환경에서는 현재 세션 상태만 유지한다.
  }
}

function emit(): void {
  for (const listener of listeners) listener();
}

function patchState(patch: Partial<TerminalPrefsState>): void {
  state = { ...state, ...patch };
  emit();
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function getSnapshot(): TerminalPrefsState {
  hydrateDevicePrefsIfNeeded();
  return state;
}

function initState(device: KeyValueStore | null): TerminalPrefsState {
  return {
    renderer: readStoredRenderer(device),
    inactiveFlush: readStoredInactiveFlush(device),
    font: createDefaultTerminalFontSettings(),
    chatReadingWidth: DEFAULT_CHAT_READING_WIDTH,
    chatReadingWidthChosen: false,
    chatHistoryAutoFold: DEFAULT_CHAT_HISTORY_AUTO_FOLD,
    scrollback: DEFAULT_TERMINAL_SCROLLBACK,
    copyOnSelect: true,
  };
}
