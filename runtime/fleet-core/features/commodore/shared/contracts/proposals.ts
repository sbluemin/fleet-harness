/**
 * 사령관의 설명을 바꾸는 승인 제안 — 승인 코어에 등록하는 타입.
 * 기억(memory)은 여기 없다. 사령관이 직접 쓰는 메모라 승인을 타지 않는다.
 * 화면은 이 모양을 `approval:state` 스냅숏의 `type` 으로 가른다.
 */

/** 설명 변경 제안 — 대상 사령관마다 열린 제안은 하나다. */
export const DESCRIPTION_PROPOSAL_TYPE = "commodore.description";

export interface DescriptionProposalPayload {
  /** 제안한 사령관. */
  readonly proposerId: string;
  /** 설명을 바꿀 다른 사령관. 자기 대상 변경은 승인 제안 없이 즉시 반영된다. */
  readonly targetId: string;
  /** 제안 문안. `MAX_DESCRIPTION` 이내. 승인하면 그 순간의 설명을 이 문안으로 덮어쓴다. */
  readonly text: string;
  /** 이 제안이 같은 대상의 이전 제안을 밀어냈으면 참. 카드의 「이전 제안을 대신했어요」. 끝난 제안의 이력은 아니다. */
  readonly replaced?: true;
}
