/**
 * 컨텍스트 창의 MCP·스킬 항목 출처 축. 서버(`fleet-core`)가 파일 경로·설치 출처를 해석해
 * 이 구조화 값만 내려보내며, 원시 파일시스템 경로는 브라우저 DTO에 싣지 않는다.
 */
export type ContextRowOrigin = "fleet" | "fleet_plugin" | "home" | "project" | "managed" | "builtin";

/** 홈·프로젝트 출처 안의 세부 갈래(개인·홈 플러그인·Claude 계정 동기화·로컬). */
export type ContextRowOriginKind = "user" | "plugin" | "account" | "local";

export const CONTEXT_ROW_ORIGINS: ReadonlySet<string> = new Set<ContextRowOrigin>([
  "fleet",
  "fleet_plugin",
  "home",
  "project",
  "managed",
  "builtin",
]);

export const CONTEXT_ROW_ORIGIN_KINDS: ReadonlySet<string> = new Set<ContextRowOriginKind>([
  "user",
  "plugin",
  "account",
  "local",
]);
