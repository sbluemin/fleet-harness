import type { ExecutionMode, VoyageCriterionFields } from "@fleet-console/protocol/features/objectives/shared/types";
import type { ReactNode } from "react";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import type { ConversationConsultReply } from "../../execution/shared/conversation/types.js";

/** 사람에게 넘긴 대기 항목 — 목록 한 줄에 필요한 것만. 처리 UI는 `renderInboxDetail`이 그린다. */
export type CommodoreInboxKind = "criteria" | "review" | "followup";
export interface CommodoreInboxHold {
  readonly kind: CommodoreInboxKind;
  readonly at: number;
  readonly reason: string;
}
export type CommodoreBoardActor = "human" | "commander"
  | { readonly kind: "commodore"; readonly commodoreId: string; readonly why?: string }
  | { readonly kind: "objectiveRecord"; readonly objectiveId: string; readonly title: string | null };

/** 사령관 표면이 읽는 보드 투영. 보드 구현·판정 함수는 플러그인 밖으로 나오지 않는다. */
export interface CommodoreBoardObjective {
  readonly commodoreId: string;
  readonly id: string;
  readonly theaterId: string;
  readonly executionMode?: ExecutionMode | undefined;
  readonly title: string;
  readonly createdAt: number;
  readonly done: object | null;
  readonly removed: object | null;
  /** 보관됨 — 완료와 독립이다. 끝난 목표 목록에는 완료 후 보관한 목표도 들어 있다. */
  readonly archived?: boolean;
  readonly commenced: boolean;
  readonly started?: boolean;
  readonly planning?: boolean;
  readonly stopped?: boolean;
  readonly awaitingReview: boolean;
  readonly awaitingHandoff: boolean;
  /** 사람에게 넘겨 지금 사람이 답할 항목. 완료한 목표의 후속도 포함한다. 오래 기다린 순은 화면이 `at`으로 정한다. */
  readonly inboxHolds: readonly CommodoreInboxHold[];
  readonly missions: readonly {
    readonly id?: string;
    readonly title?: string;
    readonly text?: string;
    readonly done: unknown;
  }[];
  /** 항해의 진척을 세는 기준의 봉인. 다른 방식에서는 쓰지 않는다. */
  readonly criteria?: readonly Pick<VoyageCriterionFields, "seal" | "returned">[];
  readonly running: boolean;
  readonly waiting: boolean;
  /** 목표 상세 패널이 `add`·`plan` 단계 상세로 읽는 브리핑·구상 요청 문구. */
  readonly brief?: string;
  readonly planRequest?: string;
  readonly addedBy: { readonly objectiveId: string; readonly title: string | null } | Extract<CommodoreBoardActor, { kind: "commodore" }> | null;
  readonly actions?: readonly { readonly id: string; readonly at: number; readonly kind: string; readonly by: CommodoreBoardActor; readonly proposalText?: string }[];
  readonly decisions: readonly {
    readonly id: string; readonly at: number; readonly by?: CommodoreBoardActor;
    readonly question: { readonly text: string; readonly options: readonly { readonly id: string; readonly label: string }[] };
    readonly answer: { readonly selectedOptionIds: readonly string[]; readonly text: string };
  }[];
  /** 지휘관이 이 사령관에게 구한 자문 — 답(`text` 가 null 이면 「추가 의견 없음」)과 지휘관에게 닿은 상태. */
  readonly consults?: readonly {
    readonly id: string; readonly question: string; readonly at: number;
    readonly reply?: { readonly text: string | null; readonly at: number; readonly delivery?: ConversationConsultReply["delivery"] };
  }[];
}

export interface CommodoreBoardSnapshot {
  readonly loaded: boolean;
  readonly objectives: readonly CommodoreBoardObjective[];
}

export interface CommodoreBoardClient {
  /** 사령관 요청이 인가된 서버에 닿았다 — 보드의 일시 조회 게이트도 같은 연결 증거를 받는다. */
  serverReached(server: ServerStore | null): void;
  read(commodoreId: string, server: ServerStore | null): CommodoreBoardSnapshot;
  /** 함대의 어느 머신이든 목표가 바뀌면 부른다. */
  subscribe(listener: () => void): () => void;
  finished(commodoreId: string, server: ServerStore | null): readonly CommodoreBoardObjective[];
  finishedLoaded(commodoreId: string, server: ServerStore | null): boolean;
  findFinished(id: string, server: ServerStore | null): CommodoreBoardObjective | null;
  loadFinished(commodoreId: string, server: ServerStore | null): void;
  subscribeFinished(listener: () => void): () => void;
  /** 여는 함수의 `server`는 그 목표가 사는 머신이다. */
  openObjective(objectiveId: string, theaterId: string, server: ServerStore | null): void;
  openObjectiveFromCluster(theaterId: string | undefined, objectiveId: string | undefined, server: ServerStore | null): void;
  openObjectiveOnPhone(objectiveId: string, theaterId: string | undefined, server: ServerStore | null): void;
  revealObjective(input: { readonly objectiveId: string }, server: ServerStore | null): void;
  renderObjectiveAvatar(commodoreId: string, objectiveId: string, size: number): ReactNode;
  /** 넘긴 후속 후보 카드 — 채택·폐기·돌려주기는 보드의 사람용 경로 그대로다. `open` 은 그 목표로 가는 길. */
  renderHandedFollowup(objectiveId: string, options: { readonly language: "en" | "ko"; readonly open: () => void; readonly onEnded?: (() => void) | undefined }): ReactNode;
  /** 넘긴 기준·검토를 그 자리에서 처리한다. 후속은 `renderHandedFollowup`. */
  renderInboxDetail(objectiveId: string, kind: Exclude<CommodoreInboxKind, "followup">, options: { readonly language: "en" | "ko"; readonly onEnded?: (() => void) | undefined }): ReactNode;
  /**
   * 한 줄 결정에 놓는 빠른 답 — 한 번에 끝나는 경우에만 단추를 세우고(기준: 모두 승인, 검토: 후속 후보가 없을 때의 완료) 아니면 아무것도 그리지 않는다.
   * 그 밖은 `renderInboxDetail`의 펼친 카드가 맡는다. 실패는 `onFailed`로 돌려준다.
   */
  renderInboxQuick(objectiveId: string, kind: Exclude<CommodoreInboxKind, "followup">, options: { readonly language: "en" | "ko"; readonly onFailed: (error: unknown) => void }): ReactNode;
  /** 검토 대기 목표를 한마디(`context`)와 함께 넓힌다 — 넘긴 검토는 「사람이 답함」으로 끝나고 새 계획 회차가 열린다. 실패는 서버 코드를 던진다. */
  extend(objectiveId: string, language: "en" | "ko", context: string, server: ServerStore | null): Promise<void>;
}
