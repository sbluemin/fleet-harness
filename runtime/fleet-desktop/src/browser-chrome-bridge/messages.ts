import type { ChromeLang } from "../../bridge/chrome.js";

/**
 * Main-process localized copy used by chrome bridge action responses (error/info toasts)
 * and `viewOnly.place` projection labels.
 *
 * Kept self-contained inside `src/browser-chrome-bridge/` so main-process chrome bridge
 * handlers and snapshot projection depend on no legacy chrome document assets.
 */
const en: Readonly<Record<string, string>> = {
  "viewOnly.host": "Running on {host}",
  "viewOnly.wsl": "Windows managing Desktop (WSL)",
  "viewOnly.desktop": "Managing Desktop",
  "viewOnly.unmanagedPlace": "No managing Desktop",
  "viewOnly.disconnectedPlace": "Managing Desktop disconnected",
  "viewOnly.disconnectedHost": "{host} · Disconnected",
  "tabLimit.space": "This space already has {limit} tabs, the most it can hold. Close one to open another.",
  "tabLimit.total": "The browser already has {limit} tabs across all spaces, the most it can hold. Close one to open another.",
  "unavailable.desktop_required": "No Fleet Desktop window is showing this Console, so the browser can't open.",
  "unavailable.shared": "Browser paused: this Console is also open in a browser tab or on a phone.",
  "requestFailed": "The browser could not complete that request.",
  "error.tabLimit": "The browser has reached its tab limit. Close a tab and try again.",
  "error.urlInvalid": "That address couldn't be opened here.",
  "error.fileUrlBlocked": "file: URLs are not served by the Fleet Browser. Serve the folder over HTTP instead.",
  "error.agentInControl": "The agent is driving this tab. Take over to use it yourself.",
  "error.engineBusy": "The browser engine is busy. Try again in a moment.",
  "error.surfaceBusy": "Another browser surface is busy. Try again in a moment.",
  "error.fileStageFailed": "The selected files could not be uploaded to the remote browser.",
  "error.viewerReadOnly": "This browser view is read-only.",
  "error.tabNotFound": "That tab is no longer open.",
  "error.spaceNotFound": "That browser space is no longer open.",
  "error.callInterrupted": "The browser action was interrupted because the session or space changed.",
  "error.profileFollowsHome": "This machine follows the main computer's browser setting.",
  "error.profileShared": "This machine shares the main computer's browser profile. Clear it there.",
  "error.tunnelFailed": "The tunnel to this machine's port couldn't be opened.",
  "error.profileUnknown": "That browser profile does not exist.",
  "error.captureNotReady": "The page is not ready to capture yet. Try again in a moment.",
  "error.captureChanged": "The page size changed during capture. Try again.",
  "error.captureFailed": "Could not capture the page image. Try again.",
  "error.remoteInputUnavailable": "Remote browser control is temporarily unavailable.",
  "error.historyInvalid": "Browsing history data could not be read.",
  "error.sessionNotFound": "That browser session is no longer available.",
  "error.unauthorized": "This browser action is not authorized.",
  "profile.switchedPersistent": "Now using my profile.",
  "profile.switchedEphemeral": "Now using a temporary session.",
  "profile.alsoDefault": "Start new Sessions this way too",
  "profile.defaultPersistent": "New Sessions start in my profile — agents are signed in too.",
  "profile.defaultEphemeral": "New Sessions start in a temporary session.",
  "profile.cleared": "Cleared my profile.",
  "import.done": "Imported {count} cookies and {history} history entries. Reload the page to use the cookies.",
  "import.historyOnly": "Imported {history} history entries. Cookies could not be imported; your history is available in address suggestions.",
  "import.cookiesOnly": "Imported {count} cookies, but history could not be read. Close Chrome and try again.",
  "import.chromeRequired": "Google Chrome must be installed on this computer to import from it.",
  "import.profileNotFound": "That Chrome profile no longer exists.",
  "import.cookiesMissing": "That Chrome profile has no cookie database.",
  "import.cookiesLocked": "Google Chrome is holding its cookie database open. Quit Chrome, then import again.",
  "import.failed": "Chrome data could not be imported. Try again.",
  "fileChooser.tooLarge": "Selected files exceed the upload limit (max 10 files, 25 MiB each, 50 MiB total).",
  "navError.unsafePort": "This port is blocked for security.",
  "navError.connectionRefused": "The server refused the connection.",
  "navError.nameNotResolved": "Couldn't find this site.",
  "navError.timedOut": "The site took too long to respond.",
  "navError.offline": "No internet connection.",
  "navError.connectionInterrupted": "The connection was interrupted.",
  "navError.unreachable": "Couldn't reach this address.",
  "navError.tooManyRedirects": "This page redirected too many times.",
  "navError.ssl": "Couldn't open a secure connection.",
  "navError.blocked": "This page was blocked.",
  "navError.failed": "Couldn't load this page.",
};

const ko: Readonly<Record<string, string>> = {
  "viewOnly.host": "{host}에서 실행 중",
  "viewOnly.wsl": "Windows 관리 Desktop (WSL)",
  "viewOnly.desktop": "관리 Desktop",
  "viewOnly.unmanagedPlace": "관리 Desktop 없음",
  "viewOnly.disconnectedPlace": "관리 Desktop 연결 끊김",
  "viewOnly.disconnectedHost": "{host} · 연결 끊김",
  "tabLimit.space": "이 스페이스에는 탭을 {limit}개까지 열 수 있어요. 하나를 닫고 다시 열어 주세요.",
  "tabLimit.total": "모든 스페이스를 합쳐 탭을 {limit}개까지 열 수 있어요. 하나를 닫고 다시 열어 주세요.",
  "unavailable.desktop_required": "이 Console을 보고 있는 Fleet Desktop 창이 없어서 브라우저를 열 수 없어요.",
  "unavailable.shared": "브라우저가 일시 중지됐어요. 이 Console이 브라우저 탭이나 휴대폰에서도 열려 있어요.",
  "requestFailed": "브라우저가 요청을 처리하지 못했어요.",
  "error.tabLimit": "브라우저 탭 수 한도에 다다랐어요. 탭을 하나 닫고 다시 시도해 주세요.",
  "error.urlInvalid": "이 주소는 여기서 열 수 없어요.",
  "error.fileUrlBlocked": "플릿 브라우저는 file: 주소를 열 수 없어요. 폴더를 HTTP로 띄워 열어 주세요.",
  "error.agentInControl": "에이전트가 이 탭을 다루고 있어요. 직접 쓰려면 제어권을 가져와 주세요.",
  "error.engineBusy": "브라우저 엔진이 바빠서 요청을 처리하지 못했어요. 잠시 뒤 다시 시도해 주세요.",
  "error.surfaceBusy": "다른 브라우저 표면이 작업 중이에요. 잠시 뒤 다시 시도해 주세요.",
  "error.fileStageFailed": "고른 파일을 원격 브라우저로 올리지 못했어요.",
  "error.viewerReadOnly": "이 브라우저 화면은 보기 전용이에요.",
  "error.tabNotFound": "그 탭은 이미 닫혔어요.",
  "error.spaceNotFound": "그 브라우저 스페이스를 찾지 못했어요.",
  "error.callInterrupted": "세션이나 스페이스가 바뀌어 브라우저 동작이 중단됐어요.",
  "error.profileFollowsHome": "이 머신은 본체 브라우저의 설정을 따라요.",
  "error.profileShared": "이 머신은 본체 브라우저의 프로필을 함께 써요. 본체에서 비워 주세요.",
  "error.tunnelFailed": "이 머신의 포트로 터널을 열지 못했어요.",
  "error.profileUnknown": "존재하지 않는 브라우저 프로필이에요.",
  "error.captureNotReady": "페이지를 아직 캡처할 준비가 되지 않았어요. 잠시 뒤 다시 시도해 주세요.",
  "error.captureChanged": "캡처하는 동안 페이지 크기가 바뀌었어요. 다시 시도해 주세요.",
  "error.captureFailed": "페이지 이미지를 캡처하지 못했어요. 다시 시도해 주세요.",
  "error.remoteInputUnavailable": "원격 브라우저 제어를 잠시 쓸 수 없어요.",
  "error.historyInvalid": "방문 기록 데이터를 읽지 못했어요.",
  "error.sessionNotFound": "그 브라우저 세션을 더 이상 찾을 수 없어요.",
  "error.unauthorized": "이 브라우저 동작의 권한이 없어요.",
  "profile.switchedPersistent": "내 프로필을 쓰고 있어요.",
  "profile.switchedEphemeral": "임시 세션을 쓰고 있어요.",
  "profile.alsoDefault": "새 Session도 이렇게 열기",
  "profile.defaultPersistent": "새 Session은 내 프로필로 시작해요. 에이전트도 로그인된 상태로 움직여요.",
  "profile.defaultEphemeral": "새 Session은 임시 세션으로 시작해요.",
  "profile.cleared": "내 프로필을 비웠어요.",
  "import.done": "쿠키 {count}개와 방문 기록 {history}개를 가져왔어요. 새로고침하면 쿠키가 적용돼요.",
  "import.historyOnly": "방문 기록 {history}개를 가져왔어요. 쿠키는 가져오지 못했지만 방문 기록은 주소창 제안에서 쓸 수 있어요.",
  "import.cookiesOnly": "쿠키 {count}개를 가져왔지만 방문 기록은 읽지 못했어요. Chrome을 닫고 다시 시도해 주세요.",
  "import.chromeRequired": "이 컴퓨터에 Google Chrome이 설치돼 있어야 가져올 수 있어요.",
  "import.profileNotFound": "그 Chrome 프로필을 찾지 못했어요.",
  "import.cookiesMissing": "그 Chrome 프로필에 쿠키 데이터베이스가 없어요.",
  "import.cookiesLocked": "Google Chrome이 쿠키 데이터베이스를 열고 있어요. Chrome을 닫고 다시 가져와 주세요.",
  "import.failed": "Chrome 데이터를 가져오지 못했어요. 다시 시도해 주세요.",
  "fileChooser.tooLarge": "파일 크기나 개수 한도를 넘겼어요(최대 10개, 파일당 25 MiB, 합계 50 MiB).",
  "navError.unsafePort": "보안상 차단된 포트라서 열 수 없어요.",
  "navError.connectionRefused": "서버가 연결을 거부했어요.",
  "navError.nameNotResolved": "이 주소를 찾을 수 없어요.",
  "navError.timedOut": "응답이 너무 오래 걸려 연결하지 못했어요.",
  "navError.offline": "인터넷에 연결되어 있지 않아요.",
  "navError.connectionInterrupted": "연결이 중간에 끊겼어요.",
  "navError.unreachable": "이 주소에 연결할 수 없어요.",
  "navError.tooManyRedirects": "페이지가 너무 여러 번 리디렉션됐어요.",
  "navError.ssl": "보안 연결에 문제가 있어 열지 못했어요.",
  "navError.blocked": "보안 정책에 의해 이 페이지가 차단됐어요.",
  "navError.failed": "이 페이지에 연결할 수 없어요.",
};

/**
 * Maps a Chromium navigation error description / code to a localized message key.
 * Returns `null` for user-cancelled navigations (`-3` / `ERR_ABORTED`) and non-failure control states.
 */
export function navigationFailureMessageKey(
  error: string | null | undefined,
  errorCode?: number,
): string | null {
  if (errorCode === -3) return null;
  const raw = (error ?? "").trim().toUpperCase();
  if (!raw) {
    return typeof errorCode === "number" && errorCode < 0 ? "navError.failed" : null;
  }
  const code = raw.startsWith("NET::") ? raw.slice(5) : raw;
  if (
    code === "ERR_ABORTED"
    || code === "PAGE_DIALOG_OPEN"
    || code === "CANNOT GO BACK"
    || code === "CANNOT GO FORWARD"
  ) {
    return null;
  }
  switch (code) {
    case "ERR_UNSAFE_PORT":
      return "navError.unsafePort";
    case "ERR_CONNECTION_REFUSED":
      return "navError.connectionRefused";
    case "ERR_NAME_NOT_RESOLVED":
      return "navError.nameNotResolved";
    case "ERR_TIMED_OUT":
    case "ERR_CONNECTION_TIMED_OUT":
      return "navError.timedOut";
    case "ERR_INTERNET_DISCONNECTED":
    case "ERR_NETWORK_CHANGED":
      return "navError.offline";
    case "ERR_CONNECTION_RESET":
    case "ERR_CONNECTION_CLOSED":
    case "ERR_EMPTY_RESPONSE":
    case "ERR_CONNECTION_FAILED":
      return "navError.connectionInterrupted";
    case "ERR_ADDRESS_UNREACHABLE":
    case "ERR_NETWORK_ACCESS_DENIED":
    case "ERR_ADDRESS_INVALID":
      return "navError.unreachable";
    case "ERR_TOO_MANY_REDIRECTS":
      return "navError.tooManyRedirects";
    case "ERR_BLOCKED_BY_CLIENT":
    case "ERR_BLOCKED_BY_RESPONSE":
      return "navError.blocked";
    default:
      if (code.startsWith("ERR_CERT_") || code.startsWith("ERR_SSL_")) {
        return "navError.ssl";
      }
      if (code.startsWith("ERR_")) {
        return "navError.failed";
      }
      return typeof errorCode === "number" && errorCode < 0 ? "navError.failed" : null;
  }
}

export type ChromeBridgeTranslator = (key: string, values?: Readonly<Record<string, string>>) => string;

export function createChromeBridgeTranslator(lang: ChromeLang): ChromeBridgeTranslator {
  const table = lang === "ko" ? ko : en;
  return (key, values) =>
    (table[key] ?? en[key] ?? key).replace(/\{(\w+)\}/gu, (_match, name: string) => values?.[name] ?? "");
}
