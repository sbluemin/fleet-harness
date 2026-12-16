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

/** 총량과 분류 내역의 근거는 독립적이다. 내역은 하위 항목까지 하나의 근거를 쓴다. */
export interface ContextSources {
  readonly totalSource?: "measured" | "estimated";
  readonly breakdownSource?: "measured" | "estimated";
}

/** 이전 저널처럼 출처가 없는 경우에는 필드를 만들지 않는다. */
export function contextSources(value: { readonly totalSource?: unknown; readonly breakdownSource?: unknown }): ContextSources {
  const { totalSource, breakdownSource } = value;
  return {
    ...(totalSource === "measured" || totalSource === "estimated" ? { totalSource } : {}),
    ...(breakdownSource === "measured" || breakdownSource === "estimated" ? { breakdownSource } : {}),
  };
}
