import type { MongleRole, MongleState } from "@fleet-console/protocol/features/workspace/shared/avatars";
import type { ConversationPillOwner } from "./conversation-pill.js";
import type { ReactNode } from "react";
import type { ConsoleTheme } from "@fleet-console/protocol/features/settings/shared/theme";
import type { ObjectiveCluster } from "../../objectives/shared/objective-clusters.js";
/** 가운데 칸에 선 플러그인 대화가 받는 문맥. `params` 는 연 쪽이 넘긴 값 그대로다(호스트는 해석하지 않는다). */
export interface ConversationSurfaceContext {
  readonly params: Readonly<Record<string, unknown>>;
  readonly language: "en" | "ko";
  readonly theme: ConsoleTheme;
  /** 이 대화를 걷는다 — 가운데 칸은 직전에 보던 Objective 대화로 돌아간다. */
  readonly close: () => void;
  /**
   * 이 대화가 대신하는 Objective(`standInObjectiveId`)의 그룹 입력창 — 호스트가 그 id 의 묶음 대화 계약(`ObjectiveCluster.conversation`)
   * 으로 그린다. 아직 서지 않은 Objective 이라 보드 동작(`GroupConversationActions.board`)이 입력창의 일이다. 대신하는 Objective 이
   * 없거나 구버전 호스트면 없다.
   */
  readonly composer?: () => ReactNode;
}


/** 대화 중심 화면 오른쪽 패널(Theater Inbox 등)의 본문 배치 — 기본 읽기 열(`read`) 또는 칸 전체(`fill`). */
export type ConversationPanelLayout = "read" | "fill";


/** 대화 상단 아바타 헤더의 명단 팝오버 항목. */
export interface ConversationHeaderMember {
  readonly id: string;
  readonly name: string;
  readonly avatarKey: string;
  readonly role?: MongleRole;
  readonly state: MongleState;
  readonly activityObjectiveId?: string | null;
  readonly active?: boolean;
  readonly ariaLabel?: string;
  readonly onPress?: () => void;
}

/** 대화 상단 알칩의 명단 팝오버 구성(인원 수·제목·지휘관 항목). */
export interface ConversationHeaderRosterConfig {
  /** 알칩과 팝오버 제목에 표시할 총 참여 인원 수. */
  readonly count: number;
  readonly subtitle?: string;
  /** 지휘관 등 리드까지 명단 맨 앞에 표시할 때(원장 복귀 등). */
  readonly leadEntry?: ConversationHeaderMember;
  /**
   * 알칩에서 명단 팝오버를 여는 방식:
   * - `chip`: 제목은 비활성 텍스트로 두고 오른쪽 `N명 ▾` 칩 버튼이 명단을 연다(지휘관 목표).
   * - `pill`: 알칩 본체(`방 이름 · N명 ▾`) 전체가 명단 팝오버 트리거로 동작한다(태스크포스).
   */
  readonly triggerMode?: "chip" | "pill";
}

/** 모바일 초상 헤더 어휘를 공유하는 데스크톱 아바타 헤더 구성(독립 아바타 + 아래 둥근 이름 알약). */
export interface ConversationAvatarHeaderConfig {
  /** 이 세션의 컨텍스트는 우측 칩 대신 대표 아바타와 이름표에서 연다. */
  readonly context?: import("./context-rail.js").ContextRailSession | undefined;
  /** 대표 아바타(사령관·지휘관). 태스크포스처럼 대등 사령관 스택을 쓰는 표면은 생략하고 `stage`를 넘긴다. */
  readonly lead?: {
    readonly key: string;
    readonly role: MongleRole;
    readonly label: string;
    readonly state?: MongleState;
    readonly activityObjectiveId?: string | null;
    /** 지정하면 호버·키보드 포커스 시 대표 아바타의 개별 이름 라벨을 띄운다(지휘관 등). */
    readonly tooltip?: string;
    readonly ariaLabel?: string;
  };
  /** 좌측 사이드바 복수 아바타 컴포넌트(예: `TaskforceStack`)를 80×80 상단 무대에 그대로 올린다. */
  readonly stage?: ReactNode;
  readonly members?: readonly ConversationHeaderMember[];
  /** 명단 팝오버 설정 — 구성원이 있는 지휘관 목표나 태스크포스에서 전원 명단을 연다. */
  readonly roster?: ConversationHeaderRosterConfig;
  /** 소속 섹션 칩 — 사령관 1:1 헤더 이름 알약에서 이름 앞에 시그니처 톤 칩으로 세운다. */
  readonly section?: string | null;
  /** 이름에 대표 아바타의 시그니처 색상(말풍선 머리 `SpeakerName` 과 같은 식)을 입힌다. */
  readonly titleTone?: boolean;
}

export interface ConversationSurfaceDescriptor {
  /** `ctx.conversation.open` 이 부르는 이름. 플러그인 사이에서 고유해야 한다. */
  readonly id: string;
  /** 전언을 펼칠 때도 머리에 남는 이 대화의 주인. */
  readonly pillOwner?: (ctx: ConversationSurfaceContext) => ConversationPillOwner | null;
  /** 머리 pill 의 이름과 부제. */
  readonly title: (ctx: ConversationSurfaceContext) => string;
  readonly subtitle?: (ctx: ConversationSurfaceContext) => string | null;
  /** 머리 pill 의 표식(16px 안팎) — `avatar` 가 없을 때만 선다. 둘 다 없으면 글만 선다. */
  readonly mark?: () => ReactNode;
  /**
   * 이 대화의 주인(예: 사령관 대화면 그 Theater)의 몽글 아바타 키와 역할. 있으면 호스트가 머리 pill 에 20px, 오른쪽 패널 머리에 64px
   * 아바타를 세우고 대화 중심 화면에서 고칠 수 있게 한다. 없으면 `mark` 가 두 자리에 선다.
   * `state` 는 그 주인의 지금 얼굴(`mongleStateOf` 로 고른 값)이다 — 생략하면 쉼(idle)이다. 값이 바뀌면 `subscribe` 로 알린다.
   */
  readonly avatar?: (ctx: ConversationSurfaceContext) => { readonly key: string; readonly role: MongleRole; readonly label: string; readonly state?: MongleState } | null;
  /**
   * 상단 헤더를 독립 아바타 + 아래 이름 알약 형태로 그릴 때 선언한다(사령관 메인 대화·시작 전/완료 목표).
   * 생략하거나 null 을 돌려주면 기존 알약 칩(`ConversationPill`)을 그대로 쓴다.
   */
  readonly avatarHeader?: (ctx: ConversationSurfaceContext) => ConversationAvatarHeaderConfig | null;
  /**
   * 오른쪽 패널 머리의 이름(`title`)을 고치는 길. 함수를 돌려주면 호스트가 그 이름을 Objective 대화 머리와 같은 문법(같은 자리 캐럿 편집,
   * Enter·blur 확정, Esc 취소)으로 고칠 수 있게 하고, 앞뒤 공백을 걷어 비지 않았고 지금 이름과 다른 새 이름만 넘긴다.
   * 없거나 null 이면(예: 읽기 전용 대화) 이름은 글로만 선다.
   */
  readonly rename?: (ctx: ConversationSurfaceContext) => ((title: string) => void) | null;
  /** 상단 이름 pill 을 눌렀을 때 열리는 프로필 팝오버 하단에 붙이는 보조 내용. */
  readonly profileFooter?: (ctx: ConversationSurfaceContext, close: () => void) => ReactNode;
  /** `avatar`(와 머리의 다른 값)가 읽는 플러그인 상태가 바뀌면 깨운다 — 호스트가 머리 pill·오른쪽 패널 머리를 다시 그린다. */
  readonly subscribe?: (listener: () => void) => () => void;
  readonly render: (ctx: ConversationSurfaceContext) => ReactNode;
  /** 대화 칸 오른쪽에 붙는 표면 소유 보조 패널(예: 사령관 목표 패널). 호스트가 채팅 → 카드레일 → 패널 순으로 배치한다. */
  readonly sidePanel?: (ctx: ConversationSurfaceContext) => ReactNode;
  /** 보조 패널이 현재 열림 상태인가(좁은 창 사이드바 자동 축소 판정에 사용). */
  readonly sidePanelOpen?: (ctx: ConversationSurfaceContext) => boolean;
  /**
   * 머리 pill 바로 오른쪽 단추 묶음(Objective 대화의 pill 단추 묶음과 같은 자리·같은 캡슐)에 설 이 대화의 동작. 호스트가 자리와 면을
   * 진다 — 그 줄은 Desktop 에서 창을 끄는 자리라, 본문이 맨 위 줄에 단추를 띄우면 pill 밖에서는 눌리지 않는다. 없거나 null 이면 묶음이 서지 않는다.
   */
  readonly actions?: (ctx: ConversationSurfaceContext) => ReactNode;
  /**
   * 머리 줄 도구모음의 꼬리 — 알림 종 바로 오른쪽에 붙는다. Objective 대화의 「⋯」 넘침 측정이 걷는
   * 도구 목록 밖에 서므로 끝까지 남는다. 없거나 null 이면 비운다.
   */
  readonly toolbarTail?: (ctx: ConversationSurfaceContext) => ReactNode;
  /**
   * 본문 위 컨텍스트 창 칩을 걷는다 — 대화 영역을 지도처럼 통째로 쓰는 표면용.
   * 채팅으로 돌아오면 그대로 다시 선다. 없거나 false 면 그대로 둔다.
   */
  readonly hideContextRail?: (ctx: ConversationSurfaceContext) => boolean;
  /** 데스크톱 배치를 떠나 표면을 걷기 직전 한 번 부른다. tabId 는 활성 오른쪽 패널 id 이며, 없으면 null 이다. 폰 착지는 플러그인이 정한다. */
  readonly onLeaveDesktop?: (context: { readonly params: Readonly<Record<string, unknown>>; readonly tabId: string | null }) => void;
  /**
   * 이 대화가 대신하는 Theater 와 그 Theater Inbox 섹션(플러그인 자기 섹션 id). 대화 중심 화면은 Inbox 시트 대신 오른쪽 패널에
   * Theater 를 세우는데, 이 대화가 가운데 칸에 선 동안 그 섹션은 대화가 대신한다.
   */
  readonly theater?: (ctx: ConversationSurfaceContext) => { readonly theaterId: string; readonly inboxSection: string } | null;
  /**
   * 이 대화가 아직 서지 않은 Objective 대화를 대신하면 그 Objective id(예: 시작 전 목표 — 개시하면 그 id 의 지휘관이 선다). 있으면
   * 호스트가 그 id 의 묶음 대화 입력창(`composer`)과 목표 문맥을 연결한다. 없거나 null 이면 일반 플러그인 대화다.
   */
  readonly standInObjectiveId?: (ctx: ConversationSurfaceContext) => string | null;
  /** 목표 대화를 대신하는 표면의 소유 사령관. 도구 작업대는 그 사령관과 공유한다. */
  readonly commodoreId?: (ctx: ConversationSurfaceContext) => string | null;
  /**
   * 이 대화의 에이전트 세션이 쓰는 플릿 브라우저 — 서버에서 그 세션을 만들 때 `tools.browser` 로 준 `scopeId` 를 돌려준다.
   * 있으면 호스트가 머리 pill 바로 옆(대화 동작 맨 앞)에 Objective 대화와 같은 지구본을 세우고, 누르면 이 플러그인 id 와
   * scopeId 로 찾은 플릿 브라우저를 대화 옆 칸에 연다. 세션이 아직 한 번도 서지 않았으면 가짜 세션을 만들지 않고 까닭만 말한다.
   * 없거나 null 이면 지구본을 세우지 않는다. `attach` 를 주면 그 칸 브라우저의 「주석 첨부」·「스크린샷 첨부」가 이 대화의 입력창에
   * 이미지를 붙인다(보내지는 않는다). 없으면 그 칸에서 첨부할 곳이 없다.
   */
  readonly sessionBrowser?: (ctx: ConversationSurfaceContext) => { readonly scopeId: string; readonly attach?: (files: readonly File[]) => void } | null;
}


export interface ClientConversationCapability {
  /** 대화 중심 화면이 지금 서 있는가(데스크톱 + 실험 기능 켬). 꺼져 있으면 플러그인은 지금까지의 표면을 쓴다. */
  isActive(): boolean;
  /** 켜짐·꺼짐과 지금 선 대화가 바뀌면 깨운다. */
  subscribe(listener: () => void): () => void;
  /**
   * 가운데 칸에 대화를 세운다. 꺼져 있으면 아무 일도 하지 않고 false 를 돌려준다. 대화가 한 Theater 의 것이면 등록된 Theater id 를
   * `params.theaterId`(문자열)로 싣는다 — 호스트는 그 값을 가운데 대화의 Theater 로 읽어 머리 도구모음·오른쪽 패널을 그 Theater 로 연다.
   * 없으면 Theater 도구는 비활성으로 선다.
   */
  open(surfaceId: string, params?: Readonly<Record<string, unknown>>): boolean;
  /** 지금 선 대화를 걷는다. surfaceId 를 주면 그 대화일 때만 걷는다. */
  close(surfaceId?: string): void;
  /** 지금 가운데 칸에 선 플러그인 대화. 없으면 null — 같은 값이면 같은 참조를 돌려준다. */
  current(): { readonly surfaceId: string; readonly params: Readonly<Record<string, unknown>> } | null;
  /**
   * 지금 화면에 선 Objective 대화의 주인 id — 대화 중심 화면의 가운데 칸, 모바일이면 열린 Objective 화면. 없으면 null.
   * 대화 중심 화면이 꺼진 호스트(모바일)에서도 그 대화를 실제로 볼 때만 여는 연결이 읽는다. subscribe 가 바뀜을 깨운다.
   */
  subjectObjectiveId?(): string | null;
  /**
   * 그룹 대화 참여자의 원장(가운데 칸에 읽기 전용으로 세운 그 참여자의 기존 본문) — 지금 연 참여자 id(지휘관이면 루트 id), 대화를 보고
   * 있으면 null. `subscribeLedger` 가 바뀜을 깨운다.
   */
  ledgerObjectiveId?(rootObjectiveId: string): string | null;
  /** 원장을 연다 — 루트 id 면 지휘관, 구성원 id 면 그 구성원, null 이면 대화로 돌아간다. 호스트 「구성원」 탭의 줄 누름과 같다. */
  openLedger?(rootObjectiveId: string, objectiveId: string | null): void;
  subscribeLedger?(listener: () => void): () => void;
}
