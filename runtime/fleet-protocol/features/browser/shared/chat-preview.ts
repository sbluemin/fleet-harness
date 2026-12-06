/** 사령관 채팅에 표시할 참가자 하나의 작업 탭. 목표의 수명(ownerId)과 카드를 모으는 사령관(spaceId)은 별개다. */
export interface BrowserChatPreview {
  readonly ownerId: string;
  readonly participantId: string;
  readonly actorLabel: string;
  readonly spaceId: string;
  readonly tabId: string;
  readonly title: string;
  readonly url: string;
  /** 현재 실행 중인 도구 이름. 호출 인자나 지난 동작 기록은 싣지 않는다. */
  readonly action: string | null;
}
