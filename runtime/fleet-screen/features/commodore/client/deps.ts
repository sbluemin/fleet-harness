import type { ComponentType, ReactNode } from "react";
import type { ClientAgentChatCapability } from "../../execution/shared/chat-renderer.js";
import type { ClientRailCapability } from "../../workspace/shared/navigation-ports.js";
import type { ClientNavigateCapability } from "../../workspace/shared/navigation.js";
import type { ClientTheaterInboxCapability } from "../../workspace/shared/theater-inbox.js";
import type { ClientApiCapability } from "@fleet-console/protocol/foundation/infra/src/http/client-ports";
import type { ClientComposerCapability } from "../../execution/shared/composer-ports.js";
import type { ClientConsoleEventsCapability } from "../../workspace/shared/navigation-ports.js";
import type { ClientConsoleStateCapability } from "../../workspace/shared/console-state.js";
import type { ClientConversationCapability } from "../../workspace/shared/conversation-surfaces.js";
import type { ClientExperimentsCapability } from "../../settings/shared/client-ports.js";
import type { ClientModelsCapability } from "../../models/shared/model-ports.js";
import type { ClientObjectiveRecordsCapability } from "../../execution/shared/client-contract.js";
export interface CommodoreClientDeps {
  readonly chat: ClientAgentChatCapability;
  readonly rail: ClientRailCapability;
  readonly api: ClientApiCapability;
  readonly consoleEvents: ClientConsoleEventsCapability;
  readonly consoleState: ClientConsoleStateCapability;
  readonly experiments: ClientExperimentsCapability;
  readonly models: ClientModelsCapability;
  readonly composer: ClientComposerCapability;
  readonly conversation?: ClientConversationCapability;
  readonly theaterInbox?: ClientTheaterInboxCapability;
  readonly objectiveRecords: ClientObjectiveRecordsCapability;
  readonly navigate: ClientNavigateCapability;
  /**
   * 작업 탭 「목표」 섹션의 지휘관 목록 — workspace 목록을 직접 가져오면 순환이 생기므로 조립(호스트)이 렌더러와 배치를 넘긴다.
   * 없으면 목표 섹션이 서지 않고 작업 탭은 루틴만 둔다.
   */
  readonly tasksList?: CommodoreTasksList;
  /** 폰 「지휘관 세션」 탭 본문과 확인 필요 수. 없으면 탭이 서지 않는다. */
  readonly mobileSessions?: CommodoreMobileSessions;
  /** 폰 사령관 세부의 이름·모양 편집 및 삭제 시트. */
  readonly mobileActions?: CommodoreMobileActions;
  /** 콘솔 태스크포스 헤더에서 더 월드 원탁으로 이어가기 위한 선택 포트. */
  readonly worldRoundtable?: {
    readonly isEnabled: () => boolean;
    readonly subscribeEnabled: (listener: () => void) => () => void;
    readonly openTaskforce: (taskforceId: string) => void;
  };
}
/** 작업 탭 「목표」 섹션의 목록이 고른 줄 — 지휘관은 id, 시작 전 등은 목록의 열기 동작을 쓴다. */
export interface CommodoreTasksListSelection {
  readonly objectiveId: string | null;
  readonly open: (() => void) | undefined;
  /** 대화 기록이 있는가 — 없으면 시작 전 목표라 시작 화면으로 보낸다. */
  readonly hasRecord: boolean;
}
/** 작업 탭 「목표」 섹션이 쓰는 목록 렌더러. */
export interface CommodoreTasksListProps {
  readonly commodoreId: string;
  readonly selectedId: string | null;
  readonly heading: ReactNode;
  readonly showBar?: boolean;
  readonly flat?: boolean;
  /** 우측 진행 링·분수와 상태색 제목의 컴팩트 목표 카드를 쓴다(사령관 레일 목표 팝업 전용). */
  readonly compactObjective?: boolean;
  readonly onSelect?: ((selection: CommodoreTasksListSelection) => void) | undefined;
}
export interface CommodoreTasksList {
  readonly List: ComponentType<CommodoreTasksListProps>;
}

export interface CommodoreMobileSessions {
  readonly List: ComponentType<{ readonly commodoreId: string; readonly leave: (run: () => void) => void }>;
  readonly useAttentionCount?: (commodoreId: string) => number;
}

export interface CommodoreMobileActions {
  readonly editLook: (target: { readonly commodoreId: string; readonly label: string; readonly alias: string }) => void;
  readonly delete: (commodoreId: string) => void;
}
