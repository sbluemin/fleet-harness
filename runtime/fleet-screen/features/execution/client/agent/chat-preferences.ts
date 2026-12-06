import { useSyncExternalStore } from "react";

import type { ClientSettingsCapability } from "../../../settings/shared/client-ports.js";

// 채팅 폭 프리셋. 대화 컬럼과 입력창이 함께 따르는 하나의 값이고, chat.css의 data-reading-width
// 오버라이드와 한 벌이다 — reading이 UI 글자 크기에 자릿수를 곱한 중앙 컬럼이다. 서버 영속이라
// 콘솔을 따라다닌다.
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

// 이전 대화 자동 접기. 켜 두면(기본) 새 턴이 설 때마다 앞선 문답을 밴드 뒤로 접는다.
// 끄면 앞선 문답을 펼친 채 둔다. 채팅 폭처럼 서버 영속이라 모든 채팅 패널과 창이 같은 값을
// 따르고, 밴드를 손으로 펼치고 접는 것은 그 패널에서만 유효하다.
export const DEFAULT_CHAT_HISTORY_AUTO_FOLD = true;

export interface ChatPrefsState {
  readonly chatReadingWidth: ChatReadingWidth;
  /** 사람이 채팅 폭을 직접 골랐는가(서버에 저장된 값이 있거나 이 실행에서 바꿨다). 고르지 않았으면 화면의 기본 폭이 선다. */
  readonly chatReadingWidthChosen: boolean;
  /** 새 턴이 설 때 앞선 문답을 밴드 뒤로 접는가. 끄면 펼친 채 둔다. */
  readonly chatHistoryAutoFold: boolean;
}

type Listener = () => void;

const listeners = new Set<Listener>();

let state: ChatPrefsState = {
  chatReadingWidth: DEFAULT_CHAT_READING_WIDTH,
  chatReadingWidthChosen: false,
  chatHistoryAutoFold: DEFAULT_CHAT_HISTORY_AUTO_FOLD,
};

let defaultChatReadingWidth: ChatReadingWidth = DEFAULT_CHAT_READING_WIDTH;
let settingsCapability: ClientSettingsCapability | null = null;
let chatReadingWidthWriteEpoch = 0;
let chatHistoryAutoFoldWriteEpoch = 0;
let executionSettingsWriteFlight: Promise<void> | null = null;

export function connectChatSettings(settings: ClientSettingsCapability): void {
  // 재연결 시 진행 중인 하이드레이션을 폐기한다.
  chatReadingWidthWriteEpoch += 1;
  chatHistoryAutoFoldWriteEpoch += 1;
  settingsCapability = settings;
  void hydrateChatSettingsFromServer();
}

export function getChatPrefsSnapshot(): ChatPrefsState {
  return state;
}

export function subscribeChatPrefs(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/**
 * 채팅 폭이 지금 쓰는 값 — 사람이 고른 값이 있으면 그 값, 없으면 화면의 기본 폭이다.
 * 대화 중심 화면은 서 있는 동안 기본을 전체(Fit)로 바꾼다(setChatReadingWidthDefault).
 */
export function useChatReadingWidth(): ChatReadingWidth {
  const read = () => effectiveChatReadingWidth();
  return useSyncExternalStore(subscribeChatPrefs, read, read);
}

export function getEffectiveChatReadingWidth(): ChatReadingWidth {
  return effectiveChatReadingWidth();
}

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
  return useSyncExternalStore(subscribeChatPrefs, () => state.chatHistoryAutoFold, () => state.chatHistoryAutoFold);
}

export function setChatReadingWidth(width: ChatReadingWidth): void {
  chatReadingWidthWriteEpoch += 1;
  patchState({ chatReadingWidth: width, chatReadingWidthChosen: true });
  void pushExecutionSettingsPatch({ chatReadingWidth: width });
}

export function setChatHistoryAutoFold(autoFold: boolean): void {
  chatHistoryAutoFoldWriteEpoch += 1;
  patchState({ chatHistoryAutoFold: autoFold });
  void pushExecutionSettingsPatch({ chatHistoryAutoFold: autoFold });
}

async function hydrateChatSettingsFromServer(): Promise<void> {
  const settings = settingsCapability;
  if (!settings) return;
  const widthEpoch = chatReadingWidthWriteEpoch;
  const autoFoldEpoch = chatHistoryAutoFoldWriteEpoch;
  try {
    const value = await settings.read();
    if (value === null) return;
    const storedWidth = value["chatReadingWidth"];
    if (isChatReadingWidth(storedWidth) && widthEpoch === chatReadingWidthWriteEpoch) {
      patchState({ chatReadingWidth: storedWidth, chatReadingWidthChosen: true });
    }
    const storedAutoFold = value["chatHistoryAutoFold"];
    if (typeof storedAutoFold === "boolean" && autoFoldEpoch === chatHistoryAutoFoldWriteEpoch) {
      patchState({ chatHistoryAutoFold: storedAutoFold });
    }
  } catch {
    // best-effort — read 실패 시 조용히 현 상태 유지.
  }
}

async function pushExecutionSettingsPatch(patch: Record<string, unknown>): Promise<void> {
  const settings = settingsCapability;
  if (!settings) return;
  try {
    await mergeExecutionSettingsRecord(settings, patch);
  } catch {
    // best-effort — write 실패 시 조용히 무시한다.
  }
}

export function mergeExecutionSettingsRecord(settings: ClientSettingsCapability, patch: Record<string, unknown>): Promise<void> {
  const merge = async () => {
    const current = await settings.read();
    await settings.write({ ...(current ?? {}), ...patch });
  };
  const previous = executionSettingsWriteFlight;
  const write = previous ? previous.catch(() => undefined).then(merge) : merge();
  executionSettingsWriteFlight = write;
  void write.finally(() => {
    if (executionSettingsWriteFlight === write) executionSettingsWriteFlight = null;
  }).catch(() => undefined);
  return write;
}

function emit(): void {
  for (const listener of listeners) listener();
}

function patchState(patch: Partial<ChatPrefsState>): void {
  state = { ...state, ...patch };
  emit();
}
