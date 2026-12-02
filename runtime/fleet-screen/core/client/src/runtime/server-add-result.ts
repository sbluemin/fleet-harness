import type { ServerAddResult } from "../../../../slots/index.js";
import type { CoreMessageKey } from "../i18n/index.js";

/**
 * 계약 v0.45 `ServerAddResult`의 알려진 12개 실패 사유 코드.
 * 화면은 `reason`을 코드로만 해석하며 원문 문자열을 사람에게 그대로 보이지 않는다.
 */
export const KNOWN_SERVER_ADD_FAILURE_REASONS = [
  "pairing_target_invalid",
  "pin_mismatch",
  "unreachable",
  "remote_link_rejected",
  "host_mismatch",
  "paired_device_limit",
  "too_many_attempts",
  "busy",
  "remote_link_cookie_failed",
  "remote_target_persist_failed",
  "remote_host_is_self",
  "approval_canceled",
] as const;

export type KnownServerAddFailureReason = (typeof KNOWN_SERVER_ADD_FAILURE_REASONS)[number];

const REASON_TO_MESSAGE_KEY: Readonly<Record<Exclude<KnownServerAddFailureReason, "approval_canceled" | "remote_host_is_self">, CoreMessageKey>> = {
  pairing_target_invalid: "screen.addError.pairingTargetInvalid",
  pin_mismatch: "screen.addError.pinMismatch",
  unreachable: "screen.addError.unreachable",
  remote_link_rejected: "screen.addError.remoteLinkRejected",
  host_mismatch: "screen.addError.hostMismatch",
  paired_device_limit: "screen.addError.pairedDeviceLimit",
  too_many_attempts: "screen.addError.tooManyAttempts",
  busy: "screen.addError.busy",
  remote_link_cookie_failed: "screen.addError.remoteLinkCookieFailed",
  remote_target_persist_failed: "screen.addError.remoteTargetPersistFailed",
};

export type ServerAddOutcome =
  | { readonly kind: "added"; readonly id: string }
  | { readonly kind: "canceled" }
  | { readonly kind: "self"; readonly message: string }
  | { readonly kind: "error"; readonly message: string };

export type ScreenTranslator = (key: CoreMessageKey, params?: Readonly<Record<string, string | number>>) => string;

function retryAfterSeconds(retryAfterMs: number | undefined): number | null {
  if (typeof retryAfterMs !== "number" || !Number.isFinite(retryAfterMs) || retryAfterMs <= 0) return null;
  return Math.max(1, Math.ceil(retryAfterMs / 1_000));
}

/**
 * `ServerManagement.add`와 `ServerManagement.onExternalAdd` 결과를 사람 문장으로 변환한다.
 * - `approval_canceled`: 사람이 런타임 확인을 스스로 취소했으므로 실패 알림을 띄우지 않는다(`kind: "canceled"`).
 * - `remote_host_is_self`: 홈 서버를 고르고 안내 문장을 보인다(`kind: "self"`).
 * - `too_many_attempts`·`busy`: `retryAfterMs`가 양수이면 "N초 뒤 다시 시도하세요."를 덧붙인다.
 * - 그 밖의 알 수 없는 코드(서버 오류 코드 포함): 원문을 절대 노출하지 않고 일반 문장으로 돌린다.
 */
export function describeServerAddResult(result: ServerAddResult, t: ScreenTranslator): ServerAddOutcome {
  if (result.ok) {
    return { kind: "added", id: result.id };
  }
  const code = typeof result.reason === "string" ? result.reason : "";
  if (code === "approval_canceled") {
    return { kind: "canceled" };
  }
  if (code === "remote_host_is_self") {
    return { kind: "self", message: t("screen.addError.remoteHostIsSelf") };
  }
  const key = Object.prototype.hasOwnProperty.call(REASON_TO_MESSAGE_KEY, code)
    ? REASON_TO_MESSAGE_KEY[code as keyof typeof REASON_TO_MESSAGE_KEY]
    : undefined;
  if (!key) {
    return { kind: "error", message: t("screen.addError.generic") };
  }
  const base = t(key);
  if (code === "too_many_attempts" || code === "busy") {
    const seconds = retryAfterSeconds(result.retryAfterMs);
    if (seconds !== null) {
      return { kind: "error", message: `${base} ${t("screen.addError.retryAfterSeconds", { seconds })}` };
    }
  }
  return { kind: "error", message: base };
}
