export type LoginState = "pending" | "signed_in" | "denied" | "expired" | "failed" | "cancelled";

export type CodexLoginIntent =
  | { readonly mode: "primary" | "add" }
  | { readonly mode: "reauth"; readonly id: string };

/** 구 클라이언트의 빈 요청과 대상이 잘못된 요청은 구별한다. */
export function parseCodexMutation(action: string, body: Record<string, unknown>) {
  const size = Object.keys(body).length;
  const { mode, id } = body;
  const validId = typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/u.test(id);
  if (action === "start") {
    if (!size) return { action, intent: undefined } as const;
    if (size === 1 && (mode === "primary" || mode === "add")) return { action, intent: { mode } } as const;
    if (size === 2 && mode === "reauth" && validId) return { action, intent: { mode, id } } as const;
  }
  if (action === "logout" && !size) return { action, id: undefined } as const;
  if ((action === "logout" || action === "select") && size === 1 && validId) return { action, id } as const;
  if (action === "discover-local" && !size) return { action } as const;
  return null;
}

export interface LoginStatus {
  readonly state: LoginState;
  readonly code?: "duplicate_account" | "account_mismatch";
  readonly message?: string;
}

/**
 * OAuth device-code 로그인 시작 시 화면으로 내려가는 공개 DTO.
 * 서버 전용 비밀(`deviceCode`)은 절대 포함하지 않는다.
 */
export interface LoginStart {
  readonly loginId: string;
  readonly userCode: string;
  readonly verificationUri: string;
  readonly verificationUriComplete?: string;
  readonly expiresAt: number;
  readonly interval: number;
}
