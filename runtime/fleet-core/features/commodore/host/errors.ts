import { PersonOnlyError } from "../../console-use/host/person-only.js";

/** 사령관 저장소의 거절 — 보드 구현에 의존하지 않는 feature 자체 오류다. */
export class CommodoreStoreError extends Error {
  constructor(readonly code: string, message?: string, readonly details?: Record<string, unknown>) {
    super(message ?? code);
    this.name = "CommodoreStoreError";
  }
}

const NOT_FOUND = new Set(["unknown_commodore", "theater_unavailable", "unknown_routine", "unknown_ask", "unknown_memory"]);
const INVALID = new Set(["invalid_request", "invalid_folder_grant", "invalid_ref"]);

/** 이 기능의 거절을 HTTP 응답으로. 이 기능의 거절이 아니면 null이다. */
export function commodoreErrorResponse(error: unknown): { readonly status: number; readonly body: Record<string, unknown> } | null {
  if (error instanceof PersonOnlyError) return { status: 403, body: { error: error.code } };
  if (!(error instanceof CommodoreStoreError)) return null;
  const status = NOT_FOUND.has(error.code) ? 404 : INVALID.has(error.code) || error.code.startsWith("attachment_") ? 400 : 409;
  return { status, body: { error: error.code, ...(error.details ? { details: error.details } : {}) } };
}

/**
 * 오류 코드로 내보낼 수 있는 모양인가 — 한 낱말 소문자·밑줄 64자 이하만 그대로 쓰고, 아니면 그 경계의 일반 코드로 접는다.
 * 라우트의 HTTP 오류 본문과 도구 거절, 감독자의 실패 분류가 같은 규칙을 쓴다.
 */
export function safeErrorCode(value: string, fallback = "commodore_failed"): string {
  return /^[a-z_]{1,64}$/.test(value) ? value : fallback;
}

/** TaskForce 저장소의 거절 — 보드 구현에 의존하지 않는 feature 자체 오류다. */
export class TaskforceStoreError extends Error {
  constructor(readonly code: string, message?: string, readonly details?: Record<string, unknown>) {
    super(message ?? code);
    this.name = "TaskforceStoreError";
  }
}
