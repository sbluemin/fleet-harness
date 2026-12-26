import type { FailureNoticeProps } from "../../../../features/execution/client/components/failure-notice.js";

import type { CoreMessageKey } from "../i18n/index.js";

type Translate = (key: CoreMessageKey) => string;

export function describeTheaterRegistrationError(error: unknown, t: Translate): string {
  const message = error instanceof Error ? error.message : String(error);
  if (message === "claude_trust_locked") return t("chrome.directoryBrowser.trustLocked");
  return message.startsWith("claude_trust_") ? `${t("chrome.directoryBrowser.trustFailure")} (${message})` : message;
}

/**
 * Console core가 소유하는 실패 코드를 사람이 읽는 세 조각으로 옮긴다.
 *
 * 매핑은 코드를 아는 쪽이 소유한다 — SDK는 형태만 고정하고 어떤 코드가 어떤 문장이 되는지는
 * 알지 않는다. 플러그인이 소유한 코드는 그 플러그인이 같은 방식으로 자기 매핑을 둔다.
 */
export function describeTheaterFolderFailure(code: string | undefined, t: Translate): FailureNoticeProps {
  function notice(title: CoreMessageKey, cause: CoreMessageKey, tone: "warn" | "coral"): FailureNoticeProps {
    return { title: t(title), cause: t(cause), diagnostic: code, tone };
  }

  switch (code) {
    case "invalid_path":
      return notice("chrome.failure.folder.invalidPath.title", "chrome.failure.folder.invalidPath.cause", "warn");
    case "not_found":
      return notice("chrome.failure.folder.notFound.title", "chrome.failure.folder.notFound.cause", "warn");
    case "forbidden":
      return notice("chrome.failure.folder.forbidden.title", "chrome.failure.folder.forbidden.cause", "warn");
    case "invalid_folder":
      return notice("chrome.failure.folder.invalidFolder.title", "chrome.failure.folder.invalidFolder.cause", "coral");
    case "unauthorized":
    case "Unauthorized":
      return notice("chrome.failure.folder.unauthorized.title", "chrome.failure.folder.unauthorized.cause", "coral");
    default:
      return notice("chrome.failure.folder.generic.title", "chrome.failure.folder.generic.cause", "warn");
  }
}
