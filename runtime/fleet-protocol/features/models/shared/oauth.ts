/** 인증이 바뀌면 화면이 로컬 전용 상태를 다시 읽는다. 이벤트에는 계정 정보를 넣지 않는다. */
export const CLI_AUTH_CHANGED_CHANNEL = "cli-auth-changed";
export type CliAuthProvider = "claude" | "antigravity";
export interface CliAuthState {
  readonly provider: CliAuthProvider;
  readonly status: "signed_in" | "signed_out" | "missing" | "unsupported" | "other_auth" | "unknown";
  readonly email?: string;
  /** Console-local handle of the selected Claude home. Never a provider user ID. */
  readonly accountId?: string;
  /** 로컬 로그인 관측의 불투명한 버전. 계정 식별자나 자격이 아니며 저장하지 않는다. */
  readonly authRevision?: string;
  readonly busy?: "login" | "logout";
  readonly code?: "timeout" | "failed" | "unsupported";
}

export function parseCliLogout(body: Record<string, unknown>) {
  const { confirmed, authRevision } = body;
  if (Object.keys(body).length !== 2 || confirmed !== true || typeof authRevision !== "string"
    || !/^[A-Za-z0-9_-]{1,64}$/.test(authRevision)) return null;
  return { confirmed, authRevision } as const;
}

export type LoginState = "pending" | "signed_in" | "denied" | "expired" | "failed" | "cancelled";

export type CodexLoginIntent =
  | { readonly mode: "primary" | "add" }
  | { readonly mode: "reauth"; readonly id: string };

/** 사람이 Console과 다른 컴퓨터의 브라우저를 쓴다. 그 브라우저는 Console 컴퓨터의 localhost로 돌아올 수 없다. */
export type LoginMethod = "code";

/** 시작 요청에서 로그인 방식을 떼어 낸다. 모르는 방식은 거절한다. */
export function takeLoginMethod(body: Record<string, unknown>): { readonly method?: LoginMethod; readonly body: Record<string, unknown> } | null {
  if (!Object.hasOwn(body, "method")) return { body };
  const { method, ...rest } = body;
  return method === "code" ? { method, body: rest } : null;
}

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
  return null;
}

export interface LoginStatus {
  readonly state: LoginState;
  readonly code?: "duplicate_account" | "account_mismatch";
  readonly message?: string;
}

/**
 * CLI 로그인 시작 시 화면으로 내려가는 공개 DTO.
 * CLI가 브라우저 흐름을 사용하면 userCode는 빈 문자열이다.
 */
export interface LoginStart {
  readonly loginId: string;
  readonly userCode: string;
  readonly verificationUri: string;
  readonly verificationUriComplete?: string;
  /** 이전 Claude CLI에는 코드 입력 경로가 없다. */
  readonly pasteSupported?: boolean;
  readonly expiresAt: number;
  readonly interval: number;
}
