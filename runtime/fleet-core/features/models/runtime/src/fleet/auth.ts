import { validateApiKeyByProbe, type AuthProbeRequest } from "../auth/validation.js";
import { isAuthValidationSuccess } from "../auth/validation.js";
import { type AuthValidationFailureResult, type AuthValidationFailureStatus, type AuthValidationResult } from "../auth/types.js";

export type AuthKeyValidationResult =
  | AuthValidationFailureResult
  | { readonly providerId: string; readonly status: "success" };

export const ANTHROPIC_AUTH_PROVIDER_ID = "Anthropic API";
export const ANTHROPIC_API_BASE_URL = "https://api.anthropic.com";

/**
 * 키 검증 프로브가 부르는 모델 목록 경로. 추론 토큰을 쓰지 않으므로 크레딧을 소모하지 않는다.
 * 공식 문서(https://platform.claude.com/docs/en/api/errors, 2026-11-18 열람): 잘못된·폐기된 키는
 * 401 `authentication_error`, 권한 없는 키는 403 `permission_error`다 — 공통 판정기가 그대로 읽는다.
 */
export const ANTHROPIC_MODELS_URL = `${ANTHROPIC_API_BASE_URL}/v1/models`;

export async function validateAnthropicApiKey(request: {
  readonly providerId: string;
  readonly apiKey: string;
  readonly url?: string;
  readonly timeoutMs?: AuthProbeRequest["timeoutMs"];
}): Promise<AuthValidationResult> {
  // 빈 키는 요청 전에 막는다. 키 없는 요청의 응답은 키가 맞다는 증거가 아니다.
  if (request.apiKey.trim().length === 0) return { providerId: request.providerId, status: "unauthorized" };
  return validateApiKeyByProbe({ providerId: request.providerId, timeoutMs: request.timeoutMs }, (signal) =>
    fetch(request.url ?? ANTHROPIC_MODELS_URL, {
      method: "GET", redirect: "error",
      headers: { accept: "application/json", "x-api-key": request.apiKey, "anthropic-version": "2023-06-01" },
      signal,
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
