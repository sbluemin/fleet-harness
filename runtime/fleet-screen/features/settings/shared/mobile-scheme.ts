/**
 * 모바일 팔레트의 공개 신호 — 루트(`<html>`) 속성 두 개다.
 *
 * - `data-view-mode="mobile"`: 모바일 배치 전체(Fleet Mobile 앱, 좁은 창).
 * - `data-mobile-scheme="dark" | "light"`: 모바일 전용 색상 모드가 정한 극성.
 *
 * 두 속성이 함께 설 때만 theme.css의 모바일 블록이 매치되고, 그동안 루트 토큰은 Console 테마가
 * 아니라 모바일 팔레트(`--m-*`)를 가리킨다. Console 테마 id(`ctx.theme`)는 그대로 데스크톱 설정
 * 값이므로, 극성이나 테마 id로 분기하는 소비자는 이 신호를 함께 봐야 밝은 바탕에 다크용 색을
 * 깔지 않는다. 값은 호스트가 쓰고, 소비자는 읽기만 한다.
 */
export type MobileScheme = "dark" | "light";
