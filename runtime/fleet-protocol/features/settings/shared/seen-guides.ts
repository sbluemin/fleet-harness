/**
 * 한 번만 보이는 안내의 본 기록 키. 설정의 `seenFeatureTours`에 쌓인다. 안내를 없애면 키도 여기서 뺀다.
 */

/** 최초 설정 가이드. 닫힐 때 쌓여 다음 실행에 다시 서지 않는다. */
export const COMMISSIONING_SEEN_KEY = "commissioning";

/**
 * 태스크포스 소개 카드의 본 기록 키 — 아직 보지 않은 기존 사용자에게 데스크톱 콘솔 시작 시 한 번 뜨는 팝업이다.
 * 한 번 배포한 키는 바꾸지 않는다. 바꾸면 이미 본 사람에게 같은 안내가 다시 선다.
 */
export const TASKFORCE_INTRO_SEEN_KEY = "taskforce-intro";

/**
 * 퀘이커 부관단 사령관 진급 카드의 본 기록 키 — 데스크톱 콘솔 시작 시 한 번 뜬다.
 * 한 번 배포한 키는 바꾸지 않는다. 바꾸면 이미 본 사람에게 같은 안내가 다시 선다.
 */
export const QUAKER_PROMOTION_SEEN_KEY = "quaker-promotion";

/**
 * 목표 보드(칸반) 소개 카드의 본 기록 키 — 데스크톱 콘솔 시작 시 한 번 뜬다.
 * 한 번 배포한 키는 바꾸지 않는다. 바꾸면 이미 본 사람에게 같은 안내가 다시 선다.
 */
export const OBJECTIVES_BOARD_INTRO_SEEN_KEY = "objectives-board-intro";

/**
 * 더 월드(실험 기능) 소개 카드의 본 기록 키 — 실험 기능을 켜지 않은 기존 사용자에게 데스크톱 콘솔 시작 시 한 번 뜬다.
 * 한 번 배포한 키는 바꾸지 않는다. 바꾸면 이미 본 사람에게 같은 안내가 다시 선다.
 */
export const THE_WORLD_INTRO_SEEN_KEY = "the-world-intro";

/**
 * 데스크톱 컴패니언(실험 기능) 소개 카드의 본 기록 키 — Fleet Desktop에서 컴패니언을 켜지 않은 기존 사용자에게 시작 시 한 번 뜬다.
 * 한 번 배포한 키는 바꾸지 않는다. 바꾸면 이미 본 사람에게 같은 안내가 다시 선다.
 */
export const DESKTOP_COMPANION_INTRO_SEEN_KEY = "desktop-companion-intro";

/**
 * 사령관 목표 패널 소개 카드의 본 기록 키 — 아직 보지 않은 기존 사용자에게 데스크톱 콘솔 시작 시 한 번 뜬다.
 * 한 번 배포한 키는 바꾸지 않는다. 바꾸면 이미 본 사람에게 같은 안내가 다시 선다.
 */
export const OBJECTIVE_PANEL_INTRO_SEEN_KEY = "objective-panel-intro";

export const PROVIDER_SIGN_IN_SEEN_KEY = "provider-sign-in";

export const FLEET_CHROME_INTRO_SEEN_KEY = "fleet-chrome-intro";

/**
 * 제독 소개 카드의 본 기록 키.
 * 한 번 배포한 키는 바꾸지 않는다. 바꾸면 이미 본 사람에게 같은 안내가 다시 선다.
 */
export const ADMIRAL_INTRO_SEEN_KEY = "admiral-intro";

/** 지금 있는 안내의 키 전부. */
export const SEEN_GUIDE_KEYS = [
  COMMISSIONING_SEEN_KEY,
  TASKFORCE_INTRO_SEEN_KEY,
  QUAKER_PROMOTION_SEEN_KEY,
  OBJECTIVES_BOARD_INTRO_SEEN_KEY,
  THE_WORLD_INTRO_SEEN_KEY,
  DESKTOP_COMPANION_INTRO_SEEN_KEY,
  OBJECTIVE_PANEL_INTRO_SEEN_KEY,
  PROVIDER_SIGN_IN_SEEN_KEY,
  FLEET_CHROME_INTRO_SEEN_KEY,
  ADMIRAL_INTRO_SEEN_KEY,
] as const;
