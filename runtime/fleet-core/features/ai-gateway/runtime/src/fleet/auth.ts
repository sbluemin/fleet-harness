import { ANTHROPIC_AUTH_PROVIDER_ID, validateAnthropicApiKey } from "../upstream/anthropic/index.js";
import { GEMINI_AUTH_PROVIDER_ID, validateGeminiApiKey } from "../upstream/gemini/index.js";
import { isAuthValidationSuccess } from "../auth/validation.js";
import { type AuthValidationFailureResult, type AuthValidationFailureStatus, type AuthValidationResult } from "../auth/types.js";

export type AuthKeyValidationResult =
  | AuthValidationFailureResult
  | { readonly providerId: string; readonly status: "success" };

/**
 * Gemini API 키는 공급자 폴더의 모델 목록 프로브로 확인한다. 추론 토큰을 쓰지 않는다. 잘못된 키는
 * 401이 아니라 400 `API_KEY_INVALID`로 거절되며 그 판정은 프로브가 소유한다.
 */
export async function validateGeminiAuthKey(apiKey: string): Promise<AuthKeyValidationResult> {
  return toKeyValidationResult(await validateGeminiApiKey({
    providerId: GEMINI_AUTH_PROVIDER_ID,
    apiKey,
  }));
}

/**
 * Anthropic API 키는 공급자 폴더의 모델 목록 프로브(`GET /v1/models`)로 확인한다. 추론 토큰을 쓰지
 * 않아 크레딧을 소모하지 않는다. 잘못된 키는 401로 거절된다.
 */
export async function validateAnthropicAuthKey(apiKey: string): Promise<AuthKeyValidationResult> {
  return toKeyValidationResult(await validateAnthropicApiKey({
    providerId: ANTHROPIC_AUTH_PROVIDER_ID,
    apiKey,
  }));
}

function toKeyValidationResult(validation: AuthValidationResult): AuthKeyValidationResult {
  if (isAuthValidationSuccess(validation)) {
    return { providerId: validation.providerId, status: "success" };
  }
  return {
    providerId: validation.providerId,
    status: validation.status as AuthValidationFailureStatus,
    detail: validation.detail,
  };
}
