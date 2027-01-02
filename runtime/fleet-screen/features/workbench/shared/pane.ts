import type { ClientConsoleStateCapability } from "./console-state.js";
import type { ClientRailCapability } from "./navigation-ports.js";
import type { ReactNode } from "react";

import type { ConsoleLocale } from "@fleet-console/i18n";
import type { ConversationPillTakeover } from "./mobile.js";

/**
 * 페인(Pane) — 오른쪽 패널이나 폰 화면에 서는 본문 하나.
 *
 * 기하와 포커스는 호스트가 소유하고, 기능은 본문만 그린다.
 */
export interface PaneDescriptor {
  /** **콘솔 전체에서 유일해야 한다.** 호스트는 이 값을 그대로 주소로 쓰며, 먼저 등록된 페인이 이긴다. */
  readonly id: string;
  /**
   * - `primary` — 엔트리가 열리면 서는 본문.
   * - `detail` — 폰의 대화 정보 화면이 따로 세우는 본문(`RailEntryMobile.conversationPane`).
   */
  readonly role: PaneRole;
  readonly render: (ctx: PaneContext) => ReactNode;
  /**
   * 처음 설 때의 폭을 픽셀 대신 **등급**으로 말한다. 호스트가 등급 → px를 해석한다.
   *
   * 픽셀을 직접 고르면 그 값이 자기 본문의 `@container` 문턱과 어긋나도 아무도 잡지 못한다 —
   * 설정 페인이 360을 선언했는데 테마 격자가 2열이 되는 문턱은 420이어서, 기본 상태에서 그
   * 격자가 한 번도 2열로 서지 못한 일이 실제로 있었다. 등급은 그 어긋남을 구조적으로 막는다:
   * 픽셀표와 브레이크포인트가 호스트 한 곳에 함께 있고, 계약 테스트가 둘의 관계를 지킨다.
   *
   * - `narrow` — 폭이 판독을 거의 바꾸지 않는 목록.
   * - `standard` — 계량기·행 카드가 한 줄에 서야 하는 본문.
   * - `wide` — 안에서 2열 격자가 서야 하는 본문.
   * - `broad` — 제목·컨트롤 행이 세로로 접히지 않고 한 줄에 서야 하는 본문(설정).
   */
  readonly widthClass?: PaneWidthClass;
  /**
   * 이 페인이 팔레트 검색 결과를 낼 수 있다면 그 공급자. 결과를 고르면 호스트는 '어느 페인에
   * 어떤 params로' 열지를 알아야 하고, 그 답을 아는 것은 결과를 만든 페인이다.
   */
  readonly search?: PaneSearchProvider;
}

/**
 * 페인이 처음 설 때 원하는 폭의 등급. px 해석은 호스트가 소유한다.
 */
export type PaneWidthClass = "narrow" | "standard" | "wide" | "broad";

export type PaneRole = "primary" | "detail";

/** 페인 본문이 받는 것. */
export interface PaneContext {
  readonly rail: ClientRailCapability;
  readonly consoleState: ClientConsoleStateCapability;
  /** 무엇을 열었는지 — 페인이 스스로 정의한 사전. 주소 복원의 단위이기도 하다. */
  readonly params: Readonly<Record<string, string>>;
  readonly theaterId: string | null;
  readonly panes: PanesCapability;
  /** 이 페인의 수명에 묶인 신호. 페인이 실제로 헐릴 때 abort된다 — 요청을 여기 묶으면 늦은 응답이 다음 페인에 착지하지 않는다. */
  readonly signal: AbortSignal;
  readonly language?: ConsoleLocale;
  /** 모바일 목적지 화면에서만 실리는 상단 막대 창구. */
  readonly mobileBar?: ClientMobileBarCapability;
}

export interface ClientMobileBarCapability {
  set(bar: MobileBarSpec): void;
  leave(fold: () => void, run: () => void): void;
}

export interface MobileBarSpec {
  readonly title: string;
  readonly subtitle?: string;
  readonly depth: number;
  readonly onBack?: () => void;
  readonly pill?: MobileBarPill;
  readonly portrait?: MobileBarPortrait;
  readonly round?: boolean;
  readonly surface?: "glass";
  readonly actions?: readonly MobileBarAction[];
  readonly menu?: {
    readonly caption?: string;
    readonly label?: string;
    readonly items: readonly MobileBarMenuItem[];
  };
}

export interface MobileBarPill {
  readonly takeover?: ConversationPillTakeover | null;
  readonly label: string;
  readonly avatar: ReactNode;
  readonly avatarKey?: string;
  readonly onPress: () => void;
}

export interface MobileBarPortrait {
  readonly label: string;
  readonly avatar: ReactNode;
  readonly avatarKey?: string;
  readonly section?: string | null;
  readonly toneKey?: string | null;
  readonly onPress: () => void;
}

export interface MobileBarAction {
  readonly id: string;
  readonly label: string;
  readonly icon: ReactNode;
  readonly pressed?: boolean;
  readonly run: () => void;
}

export interface MobileBarMenuItem {
  readonly id: string;
  readonly label: string;
  readonly icon?: ReactNode;
  readonly destructive?: boolean;
  readonly disabled?: boolean;
  readonly checked?: boolean;
  readonly run: () => void;
}

export interface PanesCapability {
  /** 같은 페인에서 다른 대상으로 갈아탄다(주소도 함께 바뀐다). */
  replaceParams(next: Readonly<Record<string, string>>): void;
}

export interface PaneOpenRequest {
  readonly paneId: string;
  readonly params?: Readonly<Record<string, string>>;
}

export interface PaneSearchRequest {
  readonly query: string;
  readonly theaterId: string;
  /** 검색 대상 폴더를 소유한 사령관. 알 때만 싣는다. */
  readonly commodoreId?: string | null;
  readonly limit: number;
  readonly signal: AbortSignal;
  readonly language?: ConsoleLocale;
}

/**
 * 팔레트 결과 하나.
 *
 * `activate`가 `PaneTarget`을 **돌려주는** 것이 계약의 핵심이다. 예전처럼 콜백 안에서
 * 모듈 싱글턴에 타깃을 적어 두고 나중에 마운트된 패널이 그것을 주워 가면, 늦게 뜨거나 다른
 * Theater에 붙은 페인이 그 값을 잘못 소비한다. 타깃을 값으로 돌려주면 호스트가 한 손짓으로
 * '어느 Theater의 어느 페인을 어떤 params로 열고 포커스까지' 처리한다.
 */
export interface PaneSearchResult {
  readonly id: string;
  readonly title: string;
  readonly subtitle?: string;
  /** 행 앞에 설 글리프. 생략하면 팔레트는 이 결과를 낸 레일 엔트리의 아이콘을 쓴다. */
  readonly icon?: ReactNode;
  /** 열 자리를 값으로 돌려준다. 아무것도 열지 않는 결과라면 반환을 생략한다. */
  readonly activate: () => PaneTarget | void | Promise<PaneTarget | void>;
  /** "info"는 선택 불가 메타데이터 행 — 키보드 이동과 활성화에서 빠진다. */
  readonly kind?: "info";
  /** 질의가 이 결과의 대상을 정확히 가리킨다(예: Theater 상대 경로 일치). 팔레트는 그룹과 무관하게 맨 위에 둔다. */
  readonly exact?: boolean;
}

export type PaneSearchProvider = (request: PaneSearchRequest) => Promise<readonly PaneSearchResult[]>;

/** 팔레트·딥링크가 착지할 자리. 호스트가 Theater 전환부터 포커스까지 한 번에 수행한다. */
export interface PaneTarget {
  readonly paneId: string;
  readonly params?: Readonly<Record<string, string>>;
  readonly theaterId?: string;
}
