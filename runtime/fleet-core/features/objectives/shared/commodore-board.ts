import type { ExecutionMode, ObjectiveRequestSource } from "@fleet-console/protocol/features/objectives/shared/types";
import type { AttachmentHost } from "../../execution/shared/agent.js";
import type { ConsoleMcpTool } from "../../execution/shared/tools.js";
import type { CommodoreScopeItem } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
export type CommodoreAttachmentReader = (ids: readonly string[]) => ReturnType<AttachmentHost["read"]>;

export type CommodoreBoardWakeCode = "settled" | "status" | "decision" | "review" | "criteria" | "pending" | "planned" | "followup" | "followup-failed" | "member-failed" | "stalled" | "empty" | "answered" | "returned" | "resume-failed" | "consultation";

export interface CommodoreWakeScope {
  readonly woke: readonly CommodoreScopeItem[];
}

/** 생성 당시 출처. 실제 수신처는 현재 위임 원장으로 정한다. */
export function objectiveDelegation(objective?: { readonly requestSource?: ObjectiveRequestSource | null } | null) {
  return objective?.requestSource?.kind === "admiral" ? objective.requestSource.delegationId : undefined;
}

export interface CommodoreTurnBindings {
  readonly delegationId?: () => string | undefined;
  readonly isPersonSource?: (anchor: { readonly source: string; readonly seq: number }) => boolean;
  /** 세션 짧은 TF 참조(예: T1)를 원 UUID로 해석한다. 낡거나 권한이 바뀐 참조면 예외로 거절한다. */
  readonly resolveTaskforceId?: (refOrId: string) => string;
  readonly readAttachments: CommodoreAttachmentReader;
  /** 보내는 사령관이 자기 목표에 붙인 이미지 — 이번 턴 첨부와 같은 ID 공간으로 복사한다. 남의 목표는 읽지 않는다. */
  readonly readBriefImages: CommodoreAttachmentReader;
  /** 이 턴이 그 사령관에게서 받은 말이 하나뿐이면 그 말의 id — 답장이 무엇에 대한 답인지 채운다. */
  readonly answering?: (peerId: string) => string | undefined;
  stopping(): boolean;
}

export interface CommodoreWakeSink {
  delegationFor?(objectiveId: string, origin?: string): string | undefined;
  /** 실험 기능이 꺼지면 보드 감시와 지휘관 정체 통지를 멈춘다. */
  automatic(): boolean;
  wake(code: CommodoreBoardWakeCode, input?: { readonly count?: number; readonly bump?: boolean; readonly detail?: string; readonly detailId?: string; readonly objectiveId?: string }): void;
  forget(objectiveId: string): void;
  stalledChanged(ids: readonly string[]): void;
  /**
   * 지난 종료가 듣지 못했다고 남긴 깨움 — 감시가 막 섰을 때 이미 대기 중인 그룹은 여기 든 목표(`all` 이면 모두)만 깨운다.
   * 없으면 기동만으로는 깨우지 않는다.
   */
  readonly unheard?: { readonly all: boolean; readonly objectiveIds: readonly string[] } | null;
}

/** 보드 의미·관측·자기 쓰기 판정의 수명은 어댑터가 소유한다. */
export interface CommodoreBoardWatch {
  /** 묶음 대기 중 다시 일한 그룹의 유휴 깨움만 거둔다. */
  stillIdle?(objectiveId: string): boolean;
  recount(delegationId?: string): ReadonlyMap<CommodoreBoardWakeCode, number>;
  scope(pending: ReadonlyMap<string, readonly string[]>, delegationId?: string): CommodoreWakeScope | null;
  empty(): boolean;
  /**
   * 이번 턴에 모델이 읽을 보드 요약 — 깨운 목표마다 단계·임무·대기·그룹 활동과 지난 턴 뒤의 단계 이동, 그리고 깨우지 않은 목표의
   * 단계 이동. 이동 기록은 이 호출이 비운다. 집계형 깨움을 포함한 변경분은 성공한 턴에서만 확인한다.
   * 실패·중단한 턴은 이번 요약이 임시로 막은 후속 깨움을 되돌린다.
   */
  brief(objectiveIds: readonly string[], scope?: CommodoreWakeScope | null, delegationId?: string, consultationIds?: ReadonlyMap<string, readonly string[]>, returnIds?: ReadonlyMap<string, readonly string[]>): { text: string; acknowledge(): void; rollback?(): void } | null;
  attribute(tool: ConsoleMcpTool, turn: CommodoreTurnBindings): ConsoleMcpTool;
  dispose(): void;
}

/** 메모리 정리 재확인용 보드 근거 한 건 — 해당 사령관 소유 목표의 제한된 요약만 담는다. */
export interface CommodoreBoardMemoryEvidence {
  readonly objectiveId: string;
  readonly title: string;
  readonly status: "open" | "done" | "archived" | "removed";
  readonly updatedAt: number;
  readonly summary: string;
}

/** 메모리 정리용 짧은 보드 요약의 첨부 PR 한 건 — 상태·제목은 관측된 것만 싣는다. */
export interface CommodoreBoardMemorySummaryPr {
  readonly number: number;
  readonly state?: "open" | "merged" | "closed";
  readonly title?: string;
}

/** 메모리 정리용 짧은 보드 요약 한 줄 — 해당 사령관 소유의 진행 중·완료·보관 목표만 담는다(제거된 목표 제외). */
export interface CommodoreBoardMemorySummaryItem {
  readonly objectiveId: string;
  readonly title: string;
  readonly status: "open" | "done" | "archived";
  readonly updatedAt: number;
  readonly prs: readonly CommodoreBoardMemorySummaryPr[];
}

export interface CommodoreBoardAdapter {
  tools(commodoreId: string, turn: CommodoreTurnBindings): readonly ConsoleMcpTool[];
  watch(commodoreId: string, sink: CommodoreWakeSink): CommodoreBoardWatch;
  objective(commodoreId: string, id: string): { readonly id: string; readonly commodoreId: string; readonly title: string; readonly executionMode?: ExecutionMode; readonly requestSource?: ObjectiveRequestSource | null; readonly removed?: true } | null;
  /** 메모리 정리 재확인용 보드 근거 읽기 — 요청한 목표 id(및 선택적 최근 목표) 중 이 사령관 소유 목표만 제한된 요약으로 돌려준다. */
  memoryEvidence?(commodoreId: string, objectiveIds: readonly string[], options?: { readonly recentLimit?: number }): readonly CommodoreBoardMemoryEvidence[];
  /**
   * 메모리 정리용 짧은 보드 요약 — 이 사령관 소유 목표만, 진행 중(open)을 최신순으로 먼저 담고 남은 한도에 완료·보관 목표를 최신순으로 담는다.
   * 제목·PR 제목은 정리·마스킹된 짧은 문자열이다.
   */
  boardSummary?(commodoreId: string, options?: { readonly limit?: number }): readonly CommodoreBoardMemorySummaryItem[];
  language?(commodoreId: string): "en" | "ko" | null;
  /** 보내는 사령관의 자기 목표 이미지 — 남의 목표·임의 경로는 읽지 않는다. */
  briefImages?(commodoreId: string): CommodoreAttachmentReader;
}

export interface CommodoreBoardHost {
  registerBoard(adapter: CommodoreBoardAdapter): () => void;
  /** `speed`: 사람이 그 모델에 고른 속도(일반·Fast·Ultrafast). 없으면 Model catalog 설정을 따른다. */
  commander(commodoreId: string): { readonly model: string; readonly effort?: string; readonly speed?: "standard" | "fast" | "ultrafast" } | null;
  /** 그 사령관 세션이 지금 도는 모델·강도. 세션이 없으면 null. */
  session(commodoreId: string): { readonly model: string; readonly effort?: string } | null;
  /** 세션이 없어도 그 사령관의 해석된 모델·강도. 저장된 사령관이 없으면 null. */
  coordinates(commodoreId: string): { readonly model: string; readonly effort?: string } | null;
}
