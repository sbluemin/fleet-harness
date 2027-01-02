import type { ClientTheaterInboxCapability, TheaterInboxAddress } from "../../commodore/shared/theater-inbox.js";
import type { ReactNode, RefObject } from "react";
import type { ConsoleLocale } from "@fleet-console/i18n";
import type { ConsoleTheaterSummary } from "./console-state.js";
import type { ConsoleTheme } from "@fleet-console/protocol/features/settings/shared/theme";
/** 왼쪽 사이드바 상단 탐색 묶음의 진입 항목. */
export interface SidebarTopEntryContext {
  readonly compact: boolean;
}

export interface SidebarTopEntryDescriptor {
  readonly id: string;
  readonly placement?: "last";
  readonly render: (context: SidebarTopEntryContext) => ReactNode;
}

/** 컴포저 부속 항목(쿼터 링 등) — 데스크톱 대화는 컨텍스트 레일 카드 맨 아래에 세로로 서고, 그 밖의 자리는 입력창 위 한 줄이다. 호스트가 명시적으로 켠 표면에만 서며 플러그인끼리 의존하지 않는다. */
export interface ComposerTopEntryContext {
  /**
   * 서는 자리 — `"top"` 은 컴포저 위 한 줄(기본), `"capsule"` 은 입력 캡슐 안 오른쪽, `"rail"` 은 데스크톱 컨텍스트 레일 카드 맨 아래의
   * 58px 세로 열이다. 레일 자리의 상세 팝업은 레일 왼쪽으로 열린다.
   */
  readonly placement?: "top" | "capsule" | "rail";
  /** 상세 팝업을 여는 닻 요소. 버튼 포커스는 항목이 소유한다. */
  readonly popoverAnchorRef: RefObject<HTMLElement | null>;
}

export interface ComposerTopEntryDescriptor {
  readonly id: string;
  readonly render: (context: ComposerTopEntryContext) => ReactNode;
}

/** 대화 스테이지(좌측 내비 오른쪽 본문 전체)를 단독으로 차지하는 기능 화면 서술자. */
export interface StageViewDescriptor {
  readonly id: string;
  readonly render: () => ReactNode;
}


/**
 * 상주 기여가 받는 콘솔 전역 사실. 패널이 하나도 열려 있지 않아도 참이어야 하는 것들이다 —
 * 로케일·테마는 열린 화면의 속성이 아니라 콘솔의 속성이므로, 화면을 통해서만 전해지면
 * 아무 화면도 없을 때 플러그인은 기본값에 갇힌다.
 */
export interface PersistentComponentContext {
  readonly language?: ConsoleLocale;
  readonly theme?: ConsoleTheme;
}


/** 화면 없는 상주 기여. 호스트가 콘솔 수명 동안 마운트해 둔다. */
export interface PersistentComponentDescriptor {
  readonly id: string;
  readonly render: (ctx: PersistentComponentContext) => ReactNode;
}


/** 사이드바가 보여 주는 Theater와 화면 언어. 모든 등록 Theater는 동등하게 사용할 수 있다. */
export interface TheaterContributionContext {
  readonly theater: ConsoleTheaterSummary;
  /** @deprecated Mount는 없다. 등록된 모든 Theater에 대해 true이다. */
  readonly active: boolean;
  readonly language: "en" | "ko";
  /**
   * The host's Theater Inbox, scoped to the contributing plugin: `open` takes this plugin's own section id (the `id`
   * it declared in `theaterInboxSections`), and `read` reports this plugin's sections by that same id. Another owner's
   * section reads with its canonical id. Older hosts have none.
   */
  readonly theaterInbox?: ClientTheaterInboxCapability;
  /**
   * 사람이 답할 차례인 보드 결정 수 — 펼친 목록의 줄과 같은 묶음 판정이다. 사령관이 직접 묻는
   * 질문(ask)은 세지 않는다(표식이 따로 센다). 접힌 머리도 답 전까지 결정 얼굴·숫자를 남기는 근거다.
   */
  readonly boardPersonDecisionCount?: number;
}


/** A Theater menu section also knows how to close the menu; close it before opening another surface. */
export interface TheaterMenuContext extends TheaterContributionContext {
  readonly onClose: () => void;
}


export interface TheaterContribution {
  readonly id: string;
  /**
   * A row the host shows directly under this Theater's sidebar header, above its Objective list, while the
   * section is expanded. It is a standing fact about the Theater, laid out on the sidebar row grammar; return
   * nothing to take no space. The host wraps each contribution in its own error boundary.
   */
  readonly row?: (context: TheaterContributionContext) => ReactNode;
  /**
   * The Theater's mark in its sidebar header, in place of the host's initials chip — for a plugin that operates the
   * Theater as a whole (its glyph says who runs it). Return null to keep the initials; the host asks again when
   * `header.subscribe` fires. The host gives the mark an 18px slot outside the header's activation button, so the
   * mark may hold its own button; a click that lands on no button inside the mark activates the header. The first
   * contribution that returns a mark wins.
   */
  readonly mark?: (context: TheaterContributionContext) => ReactNode;
  /** What the header reads from this contribution, besides its mark. */
  readonly header?: TheaterHeaderContribution;
  /**
   * Items in this Theater's actions menu (the header's context menu), after the host's system-prompt item and before
   * the host's own divider. Rows are `button.theater-menu-item` with a `menuitem*` role so the host's arrow-key
   * travel and Escape reach them; call `onClose` before opening another surface.
   */
  readonly menu?: (context: TheaterMenuContext) => ReactNode;
}


/** The Theater facts a contribution lends the sidebar header. Reads do no I/O. */
export interface TheaterHeaderContribution {
  /** Wakes the header when `mark`, `live`, `selected` or `landing` may answer differently. */
  readonly subscribe: (listener: () => void) => () => void;
  /** True while this Theater's operator is working — the host runs its live sweep over the Theater name. */
  readonly live?: (theaterId: string) => boolean;
  /** True when this header's operator conversation is selected, not merely its Theater. */
  readonly selected?: (theaterId: string) => boolean;
  /**
   * The Theater Inbox page the header opens for this Theater, in this plugin's own section id. Null leaves the choice
   * to the next contribution, and finally to the host's system prompt page.
   */
  readonly landing?: (theaterId: string) => TheaterInboxAddress | null;
}
