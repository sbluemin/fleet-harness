import { createContext, useSyncExternalStore, type ReactNode, type RefObject } from "react";

import { getConsoleRouteBase, navigateConsoleRoute } from "../../../core/client/src/integration/console-location.js";
import { getViewModeSnapshot } from "../../../core/client/src/integration/view-mode-store.js";
import { setMobileDestination, setMobileSettingsReturn } from "../../../core/client/src/chrome/mobile/mobile-store.js";

/**
 * 설정의 문 — 어디서 부르든 설정 표면 하나가 선다.
 *
 * 설정은 화면 가운데 모달로 선다 — 대화의 세부 정보 자리인 오른쪽 패널은 그대로 남는다.
 * 모달의 열림·섹션은 이 모듈이 진다(호스트 번들 안의 모듈 상태 — 플러그인은 pane 목표로 들어오고, 그 길은
 * feature-capabilities 의 showTarget 이 이 문으로 돌린다).
 */

/** The mounted section may consume Escape without taking ownership of the modal focus or scrim. */
export const SettingsSectionEscape = createContext<RefObject<(() => boolean) | null> | null>(null);

/** The mounted section may project an inline action (e.g. Reset all) into the modal's non-scrolling header. */
export const SettingsModalHeaderAction = createContext<((action: ReactNode) => void) | null>(null);

/**
 * The settings return-to-work action. Present only while the modal knows which conversation composer it was opened from;
 * calling it closes the modal and the modal returns focus to that composer.
 */
export const SettingsReturnToWork = createContext<(() => void) | null>(null);

interface SettingsModalState {
  readonly open: boolean;
  /** 주소 id(코어 섹션 id 또는 `plugin:section`). null 이면 기본 섹션. */
  readonly section: string | null;
}

/** 연 쪽이 함께 말한 의도 — 모달 상태(열림·섹션)와 따로 진다. 닫힌 모달을 새로 열면 비운다. */
export interface SettingsSurfaceIntent {
  readonly searchQuery?: string;
  readonly archiveTarget?: { readonly id: string; readonly title: string };
  /** 열면서 펼쳐 강조할 항목(`data-settings-item`). `seq` 가 바뀔 때마다 한 번만 펼친다. */
  readonly reveal: { readonly itemId: string; readonly seq: number } | null;
  /** 이 모달을 연 대화의 정규 키 — 닫으면 그 대화 입력창으로 돌아간다. 연 쪽이 말하지 않았으면 null. */
  readonly returnConversationId: string | null;
}

const NO_INTENT: SettingsSurfaceIntent = { reveal: null, returnConversationId: null };

let modal: SettingsModalState = { open: false, section: null };
let intent: SettingsSurfaceIntent = NO_INTENT;
let revealSeq = 0;
const listeners = new Set<() => void>();

function emit(next: SettingsModalState, nextIntent: SettingsSurfaceIntent = intent): void {
  const intentChanged = nextIntent !== intent;
  if (!intentChanged && next.open === modal.open && next.section === modal.section) return;
  // 의도만 바뀌어도 구독자가 다시 읽도록 상태 객체를 새로 세운다(값은 같다).
  modal = { open: next.open, section: next.section };
  intent = nextIntent;
  for (const listener of listeners) listener();
}

export function subscribeSettingsModal(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getSettingsModalSnapshot(): SettingsModalState {
  return modal;
}

export function getSettingsSurfaceIntent(): SettingsSurfaceIntent {
  return intent;
}

export function useSettingsModal(): SettingsModalState {
  return useSyncExternalStore(subscribeSettingsModal, getSettingsModalSnapshot, getSettingsModalSnapshot);
}

/** 모달을 그 섹션으로 연다. 섹션을 말하지 않으면 보던 섹션을 지킨다(다시 열면 읽던 자리). */
export function openSettingsModal(section?: string | null): void {
  // 닫힌 모달을 새로 열면 지난번 연 쪽의 강조·복귀 대상을 물려받지 않는다.
  emit({ open: true, section: section === undefined ? modal.section : section }, modal.open ? intent : NO_INTENT);
}

export function closeSettingsModal(): void {
  emit({ ...modal, open: false });
}

export function setSettingsModalSection(section: string): void {
  emit({ ...modal, section });
}

/**
 * 설정 모달을 연다. 섹션은 주소 id 로 받는다.
 * 모달은 /objectives 에만 서므로 다른 화면에서 부르는 데스크톱 쪽은 먼저 그 화면으로 간다.
 */
export function openSettingsSurface(section?: string, options?: SettingsSurfaceOptions): void {
  if (getViewModeSnapshot().effective === "mobile") {
    const base = getConsoleRouteBase();
    const rawPath = window.location.pathname;
    const stripped = (base && rawPath.startsWith(base) ? rawPath.slice(base.length) : rawPath).replace(/\/+$/, "");
    const search = section ? `?section=${encodeURIComponent(section)}` : "";
    if (stripped === "/settings") {
      if (window.location.search === search) return;
      navigateConsoleRoute("/settings", search, true);
      return;
    }
    setMobileSettingsReturn(window.location.search);
    navigateConsoleRoute("/settings", search);
    return;
  }
  if (options === undefined) {
    openSettingsModal(section ?? null);
    return;
  }
  const base = modal.open ? intent : NO_INTENT;
  emit({ open: true, section: section ?? null }, {
    ...(options.searchQuery !== undefined ? { searchQuery: options.searchQuery } : {}),
    ...(options.archiveTarget ? { archiveTarget: options.archiveTarget } : {}),
    reveal: options.itemId ? { itemId: options.itemId, seq: ++revealSeq } : base.reveal,
    returnConversationId: options.returnConversationId !== undefined ? options.returnConversationId : base.returnConversationId,
  });
}

export interface SettingsSurfaceOptions {
  readonly searchQuery?: string;
  readonly archiveTarget?: { readonly id: string; readonly title: string };
  /** 섹션 안에서 펼쳐 강조할 항목 id(`data-settings-item`). */
  readonly itemId?: string;
  /** 설정을 닫을 때 입력창 포커스를 돌려줄 대화의 정규 키(`ConversationStageComposerContext`). */
  readonly returnConversationId?: string | null;
}

/** 보관함의 모든 입구는 같은 설정 탭을 연다. */
export function openConsoleArchive(): void {
  if (getViewModeSnapshot().effective === "mobile") {
    setMobileDestination({ kind: "archive" });
    navigateConsoleRoute("/objectives");
    return;
  }
  if (!window.location.pathname.startsWith(`${getConsoleRouteBase()}/objectives`)) navigateConsoleRoute("/objectives");
  openSettingsModal("archive");
}
