import type { ExecutionMode } from "@fleet-console/protocol/features/objectives/shared/types";
import type { ConsoleClientCapabilities } from "../../../core/client/src/integration/client-capabilities.js";
import type { OpenFileRequest, OpenResult } from "./navigation.js";
import type { ConversationToolScope, PaneTarget } from "./pane.js";
import type { ReactNode } from "react";

import type { ConsoleLocale, LocalizedText } from "@fleet-console/i18n";
import type { OpenLinkHandler } from "@fleet-console/link/core";
import type { ClientApiCapability } from "@fleet-console/protocol/foundation/infra/src/http/client-ports";
import type { ClientExpandedSurfacesCapability, ClientRailCapability } from "./navigation-ports.js";
import type { ConsoleTheme } from "@fleet-console/protocol/features/settings/shared/theme";
import type { ObjectiveLaunchKind } from "@fleet-console/protocol/features/objectives/shared/records/types";
import type { PaneSearchProvider } from "./pane.js";

/** @deprecated Rail panels now always operate at the Theater root. */
export interface RailPathContext {
  readonly kind: "root" | "worktree" | "directory";
  readonly relPath: string | null;
  readonly label: string;
}

export interface RailPanelContext {
  readonly theaterId: string | null;
  /** 도구의 사령관 소유권은 Theater 경로와 별개다. */
  readonly commodoreId?: string | null | undefined;
  /** @deprecated Always the Theater-root context. */
  readonly pathContext: RailPathContext;
  /** @deprecated Path selection is no longer supported. */
  readonly selectPathContext?: (relPath: string | null) => void;
  readonly api: ClientApiCapability;
  readonly requestExtraWidth?: (px: number | null) => void;
  readonly launchObjective?: (pluginId: string | null, kind: ObjectiveLaunchKind) => void;
  /** 이 도구가 놓인 대화와 그 작업 위치 — 데스크톱 대화의 도구 캡슐·칸에서만 실린다(`ConversationToolScope`). */
  readonly conversation?: ConversationToolScope;
  /** rail 동작이 Objective 대신 확대 표면을 열 때 쓴다. */
  readonly surfaces?: ClientExpandedSurfacesCapability;
  /** 도킹할 수 있는 동작 엔트리가 자기 패널을 열고 닫을 때 쓰는 창구. */
  readonly rail?: ClientRailCapability;
  readonly language?: ConsoleLocale;
  readonly theme?: ConsoleTheme;
  /**
   * 이 패널의 http(s) 링크를 여는 길. document bubble 라우터가 닿지 않는 자리
   * (stopPropagation을 쓰는 렌더 등)에서 명시 호출한다. 모르는 호스트는 싣지
   * 않으며, 없으면 앵커 기본 동작(외부 브라우저·새 탭)으로 떨어진다.
   */
  readonly openLink?: OpenLinkHandler;
}

export interface RailSearchRequest {
  readonly query: string;
  readonly theaterId: string;
  readonly limit: number;
  readonly signal: AbortSignal;
  /** 결과 문자열을 로컬라이즈할 로케일 — 코어가 주입한다. */
  readonly language?: ConsoleLocale;
}

export interface RailSearchResult {
  readonly executionMode?: ExecutionMode | undefined;
  readonly id: string;
  readonly title: string;
  readonly subtitle?: string;
  /** 행 앞에 설 글리프. 생략하면 팔레트는 이 결과를 낸 레일 엔트리의 아이콘을 쓴다. */
  readonly icon?: ReactNode;
  readonly activate: () => void | Promise<void>;
  /** "info"는 선택 불가 메타데이터 행 — 키보드 이동과 활성화에서 빠지고 읽기 전용으로 렌더된다. */
  readonly kind?: "info";
  /** 질의가 이 결과의 대상을 정확히 가리킨다(예: Theater 상대 경로 일치). 팔레트는 그룹과 무관하게 맨 위에 둔다. */
  readonly exact?: boolean;
}

export type RailSearchProvider = (request: RailSearchRequest) => Promise<readonly RailSearchResult[]>;

interface RailContributionBase {
  readonly id: string;
  readonly title: LocalizedText;
  readonly icon: ReactNode | (() => ReactNode);
  readonly side?: "right";
  /**
   * 등록 Theater가 없어도 본문을 연다. 사령관 대화처럼 문맥이 Theater id가 아닌 패널이 등록 때 표시한다.
   * `scope: "fleet"`(Console 전체 도구)과는 다르다 — 레일 아이콘 묶음은 바꾸지 않는다.
   */
  readonly opensWithoutTheater?: boolean;
}

export type RailPanelDescriptor = RailContributionBase & ({
  readonly render: (ctx: RailPanelContext) => ReactNode;
  readonly activate?: never;
  readonly surfaceId?: never;
  readonly search?: RailSearchProvider;
  /** @deprecated Core ignores this field; every panel is Theater-root scoped. */
  readonly pathAware?: boolean;
  readonly defaultWidth?: number;
  readonly preferredExtraWidth?: number;
} | {
  /** 패널을 펼치는 대신 즉시 실행하는 rail 동작. */
  readonly activate: (ctx: RailPanelContext) => void;
  /**
   * 이 동작이 여는 확대 표면의 id. 선언하면 그 표면이 슬롯을 차지하고 있는 동안 rail
   * 아이콘이 펼친 패널과 같은 문법으로 켜진다 — 지금 어디에 있는지를 말하는 자리다.
   *
   * 콜백이 아니라 선언인 이유는 반응성 때문이다. 호스트는 자기 표면 스토어를 구독하고
   * 있으므로 이 값이면 정확히 그 변화에 맞춰 다시 그린다. 콜백을 받으면 무엇에 의존하는지
   * 알 수 없어 열고 닫아도 아이콘이 옛 상태로 남는다.
   */
  readonly surfaceId?: string;
  readonly render?: never;
  readonly search?: never;
  readonly pathAware?: never;
  readonly defaultWidth?: never;
  readonly preferredExtraWidth?: never;
});

/**
 * 레일 엔트리 — 우측 레일의 아이콘 진입점 하나.
 *
 * 예전 `RailPanelDescriptor`는 진입점·본문·검색·기본폭을 한 객체로 묶었다. 그 결합 때문에
 * "아이콘만 있고 펼칠 패널은 없는" Shell이 판별 유니온의 예외 가지로 남았고, 페인을 독립
 * 등록으로 쪼갤 수도 없었다. 엔트리는 이제 **여는 손짓**만 안다.
 *
 * 무엇이 열리는가는 두 가지 중 하나다: `panes`에 적힌 페인들이 레일 표면에 서거나,
 * `activate`가 직접 무언가를 연다.
 */
export interface RailEntryDescriptor {
  readonly handles?: {
    readonly openFile?: (request: OpenFileRequest, host: ConsoleClientCapabilities) => PaneTarget | OpenResult | Promise<PaneTarget | OpenResult>;
  };
  readonly id: string;
  readonly title: LocalizedText;
  readonly icon: ReactNode | (() => ReactNode);
  readonly side?: "right";
  /**
   * 이 도구가 다루는 범위. `theater`(기본)는 지금 서 있는 작전구역을 다루고,
   * `fleet`은 Console 전체에 걸친다. 레일은 두 범위를
   * 구분선으로 갈라 세운다 — 순서는 범위 안에서 등록 순서 그대로다.
   */
  readonly scope?: "theater" | "fleet";
  /**
   * 등록 Theater가 없어도 본문을 연다. 패널 등록(`opensWithoutTheater`)이 투영 때 이 엔트리로 온다.
   * Console 전체 도구(`scope: "fleet"`)와는 다르다.
   */
  readonly opensWithoutTheater?: boolean;
  /**
   * 이 엔트리가 레일 표면에 세우는 페인들의 id. 순서가 곧 왼쪽부터의 배치이며, 호스트는
   * 이 목록에서 `role: "primary"`인 것을 처음에 세우고 나머지는 `panes.open`을 기다린다.
   *
   * 비워 두면 `activate`로 동작을 실행하거나, `search`만 제공하고 레일에는 서지 않는다.
   */
  readonly panes?: readonly string[];
  /**
   * 아이콘을 눌렀을 때 페인을 세우는 대신 실행할 동작. `panes`와 함께 쓰면 동작이 이긴다.
   */
  readonly activate?: (ctx: RailPanelContext) => void;
  /**
   * 이 엔트리가 여는 확대 표면의 id. 선언하면 그 표면이 서 있는 동안 아이콘이 펼친 표면과
   * 같은 문법으로 켜진다 — 지금 어디에 있는지를 말하는 자리다.
   *
   * 콜백이 아니라 선언인 이유는 반응성 때문이다. 호스트는 자기 표면 스토어를 구독하고 있으므로
   * 이 값이면 정확히 그 변화에 맞춰 다시 그린다.
   */
  readonly surfaceId?: string;
  /**
   * 아이콘을 눌러도 캔버스의 활성 Objective 을 풀지 않는다. 레일 도구를 누르면 기본으로 활성이 풀리지만(Map 밖의 누름),
   * 지금 보는 Objective 을 그대로 이어 여는 도구 — 현재 Objective 에 딸린 표면처럼 — 만 켠다.
   */
  readonly keepsObjectiveActive?: boolean;
  /**
   * 대화 중심 화면에서 Objective 대화의 오른쪽 패널은 도구 줄을 세우지 않는다. 이 값을 켠 도구만 거기서도 남아 대상의 글자 탭
   * (구성원 등) 오른쪽에 같은 문법의 글자 단추로 선다 — 지금 보는 대화에서 곧장 이어 가는 도구만 켠다.
   * Theater 를 연 패널과 기존 배치의 레일은 이 값을 읽지 않는다.
   */
  readonly conversationTab?: boolean;
  /**
   * 이 엔트리가 팔레트 검색 결과를 낼 수 있다면 그 공급자.
   *
   * 검색은 보통 페인에 붙는다 — 결과를 고르면 "어느 페인에 어떤 params로" 열지를 알아야 하고,
   * 그 답을 아는 것이 결과를 만든 페인이기 때문이다. 그런데 페인을 세우지 않고 확대 표면을
   * 여는 엔트리도 찾을 것을 갖는다. 그 경우 착지는 `surfaceId`가 말하므로, 검색만 여기 붙는다.
   */
  readonly search?: PaneSearchProvider;
  /**
   * 이 도구가 사람의 손을 기다리는 일의 수 — 호스트가 아이콘 모서리에 수 배지로 세운다. 표면이 닫혀 있어도 선다.
   * 무엇을 세는지는 플러그인이 정하되, 사람이 답해야 할 것(결정 요청처럼)만 센다. 진행 중이거나 읽지 않은 것은 배지가 아니다.
   */
  readonly attention?: RailEntryAttention;
  /**
   * 이 entry가 여는 표면이 레일 패널·확대 표면이 아닐 때(activate 전용) 켜짐을 말하는 법.
   * 선언하면 그 표면이 서 있는 동안 아이콘이 펼친 패널과 같은 문법(아래 brass 선 +
   * aria-pressed)으로 켜진다. 선언하지 않은 entry의 동작은 바뀌지 않는다.
   */
  readonly active?: RailEntryActive;
  /**
   * 이 entry를 목록에 둘지 정하는 문서 단위 판정. 생략하면 둔다.
   * 문서당 정적인 사실(Desktop 셸 여부 등)만 가린다 — Theater·Objective 상태로
   * 가리면 도구모음 칸이 나타났다 사라져 근육 기억을 깨므로 쓰지 않는다.
   */
  readonly visible?: () => boolean;
  /** 모바일 배치 전용 설정. 데스크톱은 읽지 않는다. */
  readonly mobile?: RailEntryMobile;
}

/** 모바일 배치에서 레일 엔트리의 자리를 정하는 선언. */
export interface RailEntryMobile {
  readonly description?: LocalizedText;
  readonly icon?: ReactNode | (() => ReactNode);
  readonly available?: boolean;
  readonly desktop?: false;
  readonly conversationPane?: RailEntryConversationPane;
  readonly finished?: RailEntryMobileFinished;
  readonly destination?: {
    readonly order: number;
    readonly shown?: RailEntryDestinationShown;
    readonly trailing?: RailEntryDestinationTrailing;
    readonly label?: LocalizedText;
    readonly chip?: false;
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

export interface RailEntryDestinationTrailingValue {
  readonly text: string;
  readonly tone?: "muted" | "faint" | "danger";
}

export interface RailEntryDestinationTrailing {
  readonly subscribe: (listener: () => void) => () => void;
  readonly get: (commodoreId: string | null) => RailEntryDestinationTrailingValue | null;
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
 * 레일 아이콘 켜짐의 공급원. 호스트는 `useSyncExternalStore`로 읽으므로 `isActive`는
 * 부작용 없이 같은 상태에 같은 값을 돌려준다.
 */
export interface RailEntryActive {
  readonly subscribe: (listener: () => void) => () => void;
  /** 지금 이 entry의 표면이 서 있는가. */
  readonly isActive: () => boolean;
}

/**
 * 레일 아이콘 배지의 공급원. 호스트는 `useSyncExternalStore`로 읽으므로 `count`는 부작용 없이 같은 상태에 같은 수를 돌려준다.
 * 사령관은 호스트가 건넨다 — 엔트리 범위가 `theater`면 지금 화면이 가리키는 사령관(`ConsoleState.getViewedCommodoreId`), 아니면 null이다.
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
