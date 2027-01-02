import type { ComponentType, ReactNode } from "react";
import type { ClientAgentChatCapability } from "../../execution/shared/chat-renderer.js";
import type { ClientRailCapability } from "../../workbench/shared/navigation-ports.js";
import type { ClientNavigateCapability } from "../../workbench/shared/navigation.js";
import type { ClientTheaterInboxCapability } from "../shared/theater-inbox.js";
import type { ClientConsoleEventsCapability } from "../../workbench/shared/navigation-ports.js";
import type { ClientConsoleStateCapability } from "../../workbench/shared/console-state.js";
import type { ClientConversationCapability } from "../../workbench/shared/conversation-surfaces.js";
import type { ClientModelsCapability } from "../../models/shared/model-ports.js";
import type { ClientObjectiveRecordsCapability } from "../../execution/shared/client-contract.js";
export interface CommodoreClientDeps {
  readonly chat: ClientAgentChatCapability;
  readonly rail: ClientRailCapability;
  readonly consoleEvents: ClientConsoleEventsCapability;
  readonly consoleState: ClientConsoleStateCapability;
  readonly models: ClientModelsCapability;
  readonly conversation?: ClientConversationCapability;
  readonly theaterInbox?: ClientTheaterInboxCapability;
  readonly objectiveRecords: ClientObjectiveRecordsCapability;
  readonly navigate: ClientNavigateCapability;
  /** 폰 「지휘관 세션」 탭 본문과 확인 필요 수. 없으면 탭이 서지 않는다. */
  readonly mobileSessions?: CommodoreMobileSessions;
  /** 폰 사령관 세부의 이름·모양 편집 및 삭제 시트. */
  readonly mobileActions?: CommodoreMobileActions;
  /** 콘솔 태스크포스 헤더에서 더 월드 원탁으로 이어가기 위한 선택 포트. */
  readonly worldRoundtable?: {
    readonly openTaskforce: (taskforceId: string) => void;
  };
}
export interface CommodoreMobileSessions {
  readonly List: ComponentType<{ readonly commodoreId: string; readonly leave: (run: () => void) => void }>;
  readonly useAttentionCount?: (commodoreId: string) => number;
}

export interface CommodoreMobileActions {
  readonly editLook: (target: { readonly commodoreId: string; readonly label: string; readonly alias: string }) => void;
  readonly delete: (commodoreId: string) => void;
}
