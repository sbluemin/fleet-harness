/**
 * 「더 월드 (The World)」 인월드 합동 캠페인 & 플레이북 보드 공유 계약.
 *
 * 호스트(Node)와 브라우저 클라이언트가 함께 소비하는 순수 TypeScript 계층이다.
 * 보안 불변식:
 * - 원시 파일시스템 절대경로(`path` · `cwd`)는 이 DTO에 절대 포함하지 않는다.
 * - 초안 저장·조회 단계에서는 어떤 사령관 목표나 유료 모델 턴도 생성·시작하지 않는다.
 * - 일괄 발주는 사람이 표를 검토한 뒤 `confirmed: true`와 일치하는 `revision`·`expectedSlotCount`를
 *   명시적으로 제출할 때만 휴면(dormant) 목표를 생성·연결한다.
 */

export const THE_WORLD_CAMPAIGNS_PATH = "/api/v1/the-world/campaigns" as const;
export const THE_WORLD_CAMPAIGN_DISPATCH_PATH = "/api/v1/the-world/campaigns/dispatch" as const;
export const THE_WORLD_CAMPAIGN_STATUS_PATH = "/api/v1/the-world/campaigns/status" as const;
export const THE_WORLD_PLAYBOOKS_PATH = "/api/v1/the-world/playbooks" as const;

export type WorldCampaignExecutionMode = "parallel" | "sequential";
export type WorldCampaignSourceKind = "roundtable" | "district" | "playbook" | "manual";
export type WorldCampaignStatus = "draft" | "active" | "completed" | "archived";
export type WorldCampaignStatusAction = "archive" | "complete" | "reopen" | "delete";

export const WORLD_CAMPAIGN_LIMITS = {
  maxCampaigns: 60,
  maxPlaybooks: 40,
  maxSlots: 18,
  maxStages: 5,
  maxTitleChars: 120,
  maxSummaryChars: 1000,
  maxRoleChars: 80,
  maxBriefChars: 2000,
  maxPlaybookNameChars: 80,
  maxPlaybookDescriptionChars: 300,
} as const;

export interface WorldCampaignSlot {
  readonly slotId: string;
  readonly commodoreId: string;
  readonly theaterId: string;
  readonly theaterLabel: string;
  readonly role: string;
  readonly objectiveTitle: string;
  readonly briefSummary: string;
  /** 1부터 시작하는 실행 단계. `parallel`은 1단계 동시 착수, `sequential`은 단계별 순차 안내. */
  readonly stage: number;
  /** 명시적 확정 전 `null`, 일괄 발주 확정 후 실제 생성된 목표 UUID. */
  readonly objectiveId: string | null;
  readonly dispatchedAt: number | null;
}

export interface WorldCampaign {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly sourceKind: WorldCampaignSourceKind;
  readonly sourceId: string | null;
  readonly sourceLabel: string | null;
  readonly executionMode: WorldCampaignExecutionMode;
  readonly status: WorldCampaignStatus;
  /** 초안 수정·발주마다 단조 증가하는 리비전(명시적 확정 표 일치 검증용). */
  readonly revision: number;
  readonly slots: readonly WorldCampaignSlot[];
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly dispatchedAt: number | null;
  readonly completedAt: number | null;
  readonly playbookId: string | null;
}

export interface WorldCampaignPlaybookSlot {
  readonly commodoreId: string;
  readonly theaterId: string;
  readonly theaterLabel: string;
  readonly role: string;
  readonly objectiveTitle: string;
  readonly briefSummary: string;
  readonly stage: number;
}

export interface WorldCampaignPlaybook {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly executionMode: WorldCampaignExecutionMode;
  readonly slots: readonly WorldCampaignPlaybookSlot[];
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly usageCount: number;
}

export interface WorldCampaignSlotDraftInput {
  readonly slotId?: string | undefined;
  readonly commodoreId: string;
  readonly theaterId: string;
  readonly theaterLabel: string;
  readonly role: string;
  readonly objectiveTitle: string;
  readonly briefSummary: string;
  readonly stage: number;
}

export interface WorldCampaignDraftSaveRequest {
  readonly id?: string | undefined;
  readonly title: string;
  readonly summary?: string | undefined;
  readonly sourceKind: WorldCampaignSourceKind;
  readonly sourceId?: string | null | undefined;
  readonly sourceLabel?: string | null | undefined;
  readonly executionMode: WorldCampaignExecutionMode;
  readonly playbookId?: string | null | undefined;
  readonly slots: readonly WorldCampaignSlotDraftInput[];
}

export interface WorldCampaignDraftSaveResponse {
  readonly campaign: WorldCampaign;
  readonly generatedAt: number;
}

export interface WorldCampaignDispatchRequest {
  readonly campaignId: string;
  readonly revision: number;
  readonly expectedSlotCount: number;
  /** 사람이 발주 확인 표를 명시적으로 확정했을 때만 `true`를 보낸다. */
  readonly confirmed: true;
  readonly language?: "ko" | "en" | undefined;
}

export interface WorldCampaignCreatedObjective {
  readonly slotId: string;
  readonly commodoreId: string;
  readonly theaterId: string;
  readonly objectiveId: string;
  readonly title: string;
}

export interface WorldCampaignDispatchResponse {
  readonly campaign: WorldCampaign;
  readonly createdObjectives: readonly WorldCampaignCreatedObjective[];
  readonly generatedAt: number;
}

export interface WorldCampaignStatusRequest {
  readonly campaignId: string;
  readonly action: WorldCampaignStatusAction;
}

export interface WorldCampaignStatusResponse {
  readonly campaign?: WorldCampaign | undefined;
  readonly deletedId?: string | undefined;
  readonly generatedAt: number;
}

export interface WorldPlaybookSaveRequest {
  readonly action: "save";
  readonly id?: string | undefined;
  readonly name: string;
  readonly description?: string | undefined;
  readonly executionMode: WorldCampaignExecutionMode;
  readonly slots: readonly WorldCampaignPlaybookSlot[];
}

export interface WorldPlaybookDeleteRequest {
  readonly action: "delete";
  readonly playbookId: string;
}

export type WorldPlaybookMutationRequest =
  | WorldPlaybookSaveRequest
  | WorldPlaybookDeleteRequest;

export interface WorldPlaybookMutationResponse {
  readonly playbook?: WorldCampaignPlaybook | undefined;
  readonly deletedId?: string | undefined;
  readonly generatedAt: number;
}

export interface WorldCampaignsStateResponse {
  readonly campaigns: readonly WorldCampaign[];
  readonly playbooks: readonly WorldCampaignPlaybook[];
  readonly generatedAt: number;
}
