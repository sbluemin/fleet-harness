/**
 * 정체성 톤 — 아바타·목표가 쓰는 여덟 키. 각 키는 테마의 `--id-<key>` 토큰이다.
 */
export const IDENTITY_TONES = ["crimson", "amber", "moss", "teal", "cerulean", "indigo", "plum", "rose"] as const;

export type IdentityTone = (typeof IDENTITY_TONES)[number];

export function isIdentityTone(value: unknown): value is IdentityTone {
  return typeof value === "string" && (IDENTITY_TONES as readonly string[]).includes(value);
}


