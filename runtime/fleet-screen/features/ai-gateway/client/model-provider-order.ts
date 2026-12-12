export const MODEL_PROVIDER_ORDER = ["claude", "codex", "antigravity", "anthropic", "gemini"] as const;

function providerRank(providerId: string | null | undefined): number {
  if (!providerId) return MODEL_PROVIDER_ORDER.length;
  const index = MODEL_PROVIDER_ORDER.indexOf(providerId as (typeof MODEL_PROVIDER_ORDER)[number]);
  return index >= 0 ? index : MODEL_PROVIDER_ORDER.length;
}

/**
 * 모델 화면·라우팅 풀·사령관/지휘관 모델 목록의 공통 공급자 표시 순서 비교자.
 * Claude → Codex → Antigravity → Anthropic → Gemini 순이며, 미등록 공급자는 입력 순서를 보존해 뒤로 보낸다.
 * 표시 순서 전용이며 소진 우선순위나 쿼터 링 개인 정렬을 바꾸지 않는다.
 */
export function compareModelProviders(
  a: string | null | undefined,
  b: string | null | undefined,
): number {
  return providerRank(a) - providerRank(b);
}
