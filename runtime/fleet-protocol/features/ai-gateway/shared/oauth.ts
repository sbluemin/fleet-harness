export type LoginState = "pending" | "signed_in" | "denied" | "expired" | "entitlement_required" | "failed" | "cancelled";

export interface LoginStatus {
  readonly state: LoginState;
  readonly actionUrl?: string;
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
