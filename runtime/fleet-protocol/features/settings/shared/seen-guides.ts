/**
 * 한 번만 보이는 안내의 본 기록 키. 설정의 `seenFeatureTours`에 쌓인다. 안내를 없애면 키도 여기서 뺀다.
 * 새 기능 카드의 키는 한 번 배포하면 바꾸지 않는다. 바꾸면 이미 본 사람에게 같은 카드가 다시 선다.
 */

/** 최초 설정 가이드. 닫힐 때 쌓여 다음 실행에 다시 서지 않는다. */
export const COMMISSIONING_SEEN_KEY = "commissioning";

/** 지금 있는 안내의 키 전부. */
export const SEEN_GUIDE_KEYS = [
  COMMISSIONING_SEEN_KEY,
] as const;
