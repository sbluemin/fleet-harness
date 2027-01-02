import type { PaneSearchProvider } from "./pane.js";
import type { ReactNode } from "react";

import type { ConsoleLocale, LocalizedText } from "@fleet-console/i18n";

/**
 * 오른쪽 패널과 폰이 함께 쓰는 진입점 하나 — 이름과 아이콘, 그리고 세울 페인을 말한다.
 * 데스크톱에는 설정과 Theater Inbox 탭만 서고, 사령관과 목표의 엔트리는 폰의 목적지다(`mobile`).
 */
export interface RailEntryDescriptor {
  readonly id: string;
  readonly title: LocalizedText;
  readonly icon: ReactNode | (() => ReactNode);
  /** 이 엔트리가 세우는 페인들의 id. 비워 두면 `search`만 제공하고 패널에는 서지 않는다. */
  readonly panes?: readonly string[];
  /** 폰에서 대화 정보 화면의 탭으로 서는 엔트리. 페인은 `mobile.conversationPane`이 말한다. */
  readonly conversationTab?: boolean;
  /** 이 엔트리가 팔레트 검색 결과를 낼 수 있다면 그 공급자. 페인 없이 검색만 제공할 수도 있다. */
  readonly search?: PaneSearchProvider;
  /**
   * 이 엔트리가 사람의 손을 기다리는 일의 수. 사람이 답해야 할 것(결정 요청처럼)만 센다.
   * 진행 중이거나 읽지 않은 것은 세지 않는다.
   */
  readonly attention?: RailEntryAttention;
  /** 모바일 배치 전용 설정. 데스크톱은 읽지 않는다. */
  readonly mobile?: RailEntryMobile;
}

/** 모바일 배치에서 레일 엔트리의 자리를 정하는 선언. */
export interface RailEntryMobile {
  readonly icon?: ReactNode | (() => ReactNode);
  readonly desktop?: false;
  readonly conversationPane?: RailEntryConversationPane;
  readonly finished?: RailEntryMobileFinished;
  readonly destination?: {
    readonly order: number;
    readonly shown?: RailEntryDestinationShown;
    readonly label?: LocalizedText;
  };
}

export interface RailEntryMobileFinished {
  readonly subscribe: (listener: () => void) => () => void;
  readonly items: (commodoreId: string | null, locale: ConsoleLocale) => readonly RailEntryFinishedItem[];
}

export interface RailEntryFinishedItem {
  readonly id: string;
  readonly title: string;
  readonly detail?: string;
  readonly avatarObjectiveId?: string;
  readonly open: () => void;
}

export interface RailEntryConversationPane {
  readonly paneId: string;
  readonly tabs?: {
    readonly subscribe: (listener: () => void) => () => void;
    readonly read: (objectiveId: string) => RailEntryConversationTabsState;
    readonly select: (tabId: string, objectiveId: string) => void;
  };
  readonly shown?: {
    readonly subscribe: (listener: () => void) => () => void;
    readonly get: (objectiveId: string) => boolean;
  };
}

export interface RailEntryDestinationShown {
  readonly subscribe: (listener: () => void) => () => void;
  readonly get: (commodoreId: string | null) => boolean;
}

export interface RailEntryConversationTab {
  readonly id: string;
  readonly title: LocalizedText;
  readonly external?: boolean;
  readonly dot?: { readonly tone: "attention" | "unseen"; readonly label: LocalizedText };
}

export interface RailEntryConversationTabsState {
  readonly tabs: readonly RailEntryConversationTab[];
  readonly selected: string;
}

/**
 * 사람의 손을 기다리는 일의 공급원. 호스트는 `useSyncExternalStore`로 읽으므로 `count`는 부작용 없이 같은 상태에 같은 수를 돌려준다.
 * 사령관은 호스트가 건넨다.
 */
export interface RailEntryAttention {
  readonly subscribe: (listener: () => void) => () => void;
  /** 지금 기다리는 수. 0 이하면 배지를 거둔다. */
  readonly count: (commodoreId: string | null) => number;
  /** 배지의 이름 — 아이콘 이름 뒤에 붙어 말풍선과 스크린 리더가 읽는다(예: "결정 요청 2"). */
  readonly label: (count: number, locale: ConsoleLocale) => string;
  readonly items?: (commodoreId: string | null, locale: ConsoleLocale) => readonly RailEntryAttentionItem[];
}

export interface RailEntryAttentionItem {
  readonly id: string;
  readonly clusterId?: string;
  readonly title: string;
  readonly reason: string;
  readonly open: () => void;
}
