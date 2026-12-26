/**
 * Minimal native shell copy (QR camera overlay, fatal gateway/renderer error, and page-recovery notice).
 * Server list, pairing, and per-server error strings live in `@fleet-console/screen`.
 */

export interface ShellStrings {
  readonly wordmark: string;
  readonly failed: string;
  readonly retry: string;
  readonly cancel: string;
  readonly close: string;
  readonly scanCaption: string;
  readonly allowCamera: string;
  readonly cameraAsk: string;
  readonly cameraOff: (ios: boolean) => string;
  readonly notFleetCode: string;
  readonly pageRecovered: string;
  readonly describe: (code: string | undefined) => string;
}

const KO: ShellStrings = {
  wordmark: "Fleet",
  failed: "Console 화면을 열지 못했어요.",
  retry: "다시 시도",
  cancel: "취소",
  close: "닫기",
  scanCaption: "Console의 QR 코드를 비춰 주세요",
  allowCamera: "카메라 허용",
  cameraAsk: "Fleet은 코드를 읽을 때만 카메라를 써요. 아무것도 녹화하거나 보내지 않아요.",
  cameraOff: (ios) => `Fleet의 카메라 접근이 꺼져 있어요. ${ios ? "설정" : "Android 설정"}에서 켜 주세요.`,
  notFleetCode: "Fleet 접속 링크가 아닌 코드예요.",
  pageRecovered: "Console 화면이 멈춰서 다시 불러왔어요. 첨부하던 이미지가 있으면 다시 추가해 주세요.",
  describe(code) {
    switch (code) {
      case "remote_host_readiness_unsupported":
        return "이 기기의 웹 보기가 Fleet에 필요한 인증된 준비 채널을 지원하지 않아요. 시스템 WebView를 업데이트한 뒤 다시 시도해 주세요.";
      case "webview_renderer_gone":
        return "Console 화면이 잇따라 멈춰서 자동으로 다시 불러오지 않았어요. 다시 시도해 주세요.";
      default:
        return "로컬 게이트웨이 또는 Console 화면을 시작하지 못했어요. 다시 시도해 주세요.";
    }
  },
};

const EN: ShellStrings = {
  wordmark: "Fleet",
  failed: "Fleet could not open Console.",
  retry: "Try again",
  cancel: "Cancel",
  close: "Close",
  scanCaption: "Point the camera at the console's QR code",
  allowCamera: "Allow camera",
  cameraAsk: "Fleet needs the camera to read the code. Nothing is recorded or sent anywhere.",
  cameraOff: (ios) => `Camera access is turned off for Fleet. Turn it on in ${ios ? "Settings" : "Android settings"}.`,
  notFleetCode: "That code is not a Fleet access link.",
  pageRecovered: "The Console page stopped, so Fleet reloaded it. Add any image you were attaching again.",
  describe(code) {
    switch (code) {
      case "remote_host_readiness_unsupported":
        return "This device's web view cannot provide the authenticated readiness channel Fleet requires.";
      case "webview_renderer_gone":
        return "The Console page stopped again right after reloading, so Fleet did not reload it on its own.";
      default:
        return "Fleet could not start its local gateway or screen. Try again.";
    }
  },
};

function deviceLocale(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    return "en";
  }
}

export function shellStrings(locale: string = deviceLocale()): ShellStrings {
  return locale.toLowerCase().startsWith("ko") ? KO : EN;
}
