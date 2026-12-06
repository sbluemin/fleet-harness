/** 현재 채팅에 표시할 작업 탭 하나. 표시 탭이나 스페이스만으로 조작자를 추측하지 않는다. */
export interface BrowserChatPreview {
  readonly ownerId: string;
  readonly participantId: string;
  readonly spaceId: string;
  readonly tabId: string;
  readonly title: string;
  readonly url: string;
  /** 현재 실행 중인 도구 이름. 호출 인자나 지난 동작 기록은 싣지 않는다. */
  readonly action: string | null;
}
