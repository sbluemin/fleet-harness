export const CHROME_PREVIEW_PATH = "/api/v1/browser/chrome/preview";

/** 사령관 채팅에 표시할 참가자 하나의 작업 탭. 목표의 수명(ownerId)과 카드를 모으는 사령관(spaceId)은 별개다. */
export interface BrowserChatPreview {
  /** 내장 브라우저는 생략한다. Chrome의 tabId는 제어가 끝나면 폐기되는 미리보기 ID다. */
  readonly source?: "chrome";
  readonly ownerId: string;
  readonly participantId: string;
  readonly actorLabel: string;
  readonly spaceId: string;
  readonly tabId: string;
  readonly title: string;
  readonly url: string;
  /** 현재 실행 중인 도구 이름. 호출 인자나 지난 동작 기록은 싣지 않는다. */
  readonly action: string | null;
  /** Chrome의 마지막 조작과 짧은 대상 이름. 입력값은 전달하지 않는다. */
  readonly chromeActivity?: "input" | "link" | "button" | "click" | "scroll" | "read" | "capture";
  readonly chromeActivityLabel?: string;
  /** C1: 인계 대기 중(`action === "handoff"`)일 때의 만료 시각(epoch ms). 없으면 무기한 또는 일반 작업. */
  readonly handoffExpiresAt?: number | null;
  /** C1: 인계 대기 중일 때 카드 툴팁·안내에 쓸 짧은 사유. */
  readonly handoffReason?: string | null;
}
