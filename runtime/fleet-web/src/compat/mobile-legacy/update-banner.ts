/**
 * 지원 하한보다 앞선 옛 모바일 앱(`FleetMobile`)용 정적 업데이트 안내 배너(계약 v0.27 §9).
 *
 * 옛 모바일 앱(`mobile-v0.2.0`~`v0.10.0`)은 앱 자체 업데이트 안내 코드가 없고
 * User-Agent가 `FleetMobile/0.1.0`으로 고정되어 있으므로, 호환 문서가 버전을 판별해
 * 하한보다 앞선 세대에만 TestFlight·Firebase 업데이트 안내를 정적 배너로 띄운다.
 */

export const MOBILE_LEGACY_MIN_SUPPORTED_VERSION = "0.9.0";

const MOBILE_UA_PATTERN = /(?:^|\s)FleetMobile\/\d/u;
const SEMVER_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/u;

export type MobileLegacyVersionStatus = "pre-0.4.0" | "below-floor" | "supported";

interface ParsedSemver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: string | null;
}

function parseSemver(raw: string): ParsedSemver | null {
  const match = SEMVER_PATTERN.exec(raw.trim());
  if (!match) return null;
  const major = Number.parseInt(match[1] ?? "", 10);
  const minor = Number.parseInt(match[2] ?? "", 10);
  const patch = Number.parseInt(match[3] ?? "", 10);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  return {
    major,
    minor,
    patch,
    prerelease: match[4] ?? null,
  };
}

export function compareSemver(left: string, right: string): number | null {
  const a = parseSemver(left);
  const b = parseSemver(right);
  if (a === null || b === null) return null;
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  if (a.prerelease === null && b.prerelease !== null) return 1;
  if (a.prerelease !== null && b.prerelease === null) return -1;
  if (a.prerelease !== null && b.prerelease !== null) {
    return a.prerelease.localeCompare(b.prerelease);
  }
  return 0;
}

export interface ClassifyMobileLegacyVersionInput {
  readonly userAgent: string;
  readonly appVersion: string | null;
  readonly minSupportedVersion?: string;
}

/**
 * 옛 모바일 앱 버전 판별 3갈래(계약 v0.27 §9):
 * 1. `__fleetMobileAppearance.app.version`이 있고 하한(`0.9.0`) 이상 → `"supported"` (배너 미표시)
 * 2. `__fleetMobileAppearance.app.version`이 있고 하한 미만 → `"below-floor"` (배너 표시)
 * 3. User-Agent가 `FleetMobile/\d`인데 버전 전역이 없음 → `"pre-0.4.0"` (0.4.0 이전 세대, 배너 표시)
 */
export function classifyMobileLegacyVersion(
  input: ClassifyMobileLegacyVersionInput,
): MobileLegacyVersionStatus {
  const floor = input.minSupportedVersion ?? MOBILE_LEGACY_MIN_SUPPORTED_VERSION;
  const trimmedVersion = input.appVersion?.trim() ?? "";
  if (trimmedVersion.length > 0) {
    const compared = compareSemver(trimmedVersion, floor);
    if (compared === null) return "below-floor";
    return compared >= 0 ? "supported" : "below-floor";
  }
  if (MOBILE_UA_PATTERN.test(input.userAgent)) {
    return "pre-0.4.0";
  }
  return "supported";
}

export function shouldShowMobileLegacyUpdateBanner(status: MobileLegacyVersionStatus): boolean {
  return status !== "supported";
}

export interface MobileLegacyBannerCopy {
  readonly message: string;
  readonly dismissLabel: string;
}

export function formatMobileLegacyBannerCopy(
  locale: string,
  status: MobileLegacyVersionStatus,
  appVersion: string | null,
): MobileLegacyBannerCopy {
  const korean = locale.toLowerCase().startsWith("ko");
  const cleanVersion = status === "below-floor" && appVersion && appVersion.trim().length > 0
    ? appVersion.trim().replace(/^v/u, "")
    : null;
  if (korean) {
    return {
      message: cleanVersion !== null
        ? `이전 버전의 Fleet Mobile(v${cleanVersion})입니다. TestFlight 또는 Firebase App Distribution에서 앱을 업데이트하세요.`
        : "이전 버전의 Fleet Mobile입니다. TestFlight 또는 Firebase App Distribution에서 앱을 업데이트하세요.",
      dismissLabel: "알림 닫기",
    };
  }
  return {
    message: cleanVersion !== null
      ? `You are using an older Fleet Mobile (v${cleanVersion}). Update the app via TestFlight or Firebase App Distribution.`
      : "You are using an older Fleet Mobile. Update the app via TestFlight or Firebase App Distribution.",
    dismissLabel: "Dismiss notification",
  };
}

export interface MountMobileLegacyUpdateBannerOptions {
  readonly document: Document | null;
  readonly status: MobileLegacyVersionStatus;
  readonly appVersion: string | null;
  readonly locale?: string;
}

export interface MobileLegacyUpdateBannerHandle {
  getStatus(): MobileLegacyVersionStatus;
  isVisible(): boolean;
  getElement(): HTMLElement | null;
  setLocale(locale: string): void;
  update(status: MobileLegacyVersionStatus, appVersion: string | null): void;
  dispose(): void;
}

export function mountMobileLegacyUpdateBanner(
  options: MountMobileLegacyUpdateBannerOptions,
): MobileLegacyUpdateBannerHandle {
  const doc = options.document;
  let status = options.status;
  let appVersion = options.appVersion;
  let locale = options.locale ?? doc?.documentElement?.lang ?? "en";
  let dismissed = false;
  let disposed = false;

  let rootElement: HTMLElement | null = null;
  let messageElement: HTMLElement | null = null;
  let dismissButton: HTMLButtonElement | null = null;

  const onDismiss = (): void => {
    dismissed = true;
    unmountElement();
  };

  function unmountElement(): void {
    if (dismissButton !== null) {
      dismissButton.removeEventListener("click", onDismiss);
      dismissButton = null;
    }
    if (rootElement !== null) {
      rootElement.remove();
      rootElement = null;
    }
    messageElement = null;
  }

  function syncDom(): void {
    if (disposed || doc === null || !doc.body) return;
    if (dismissed || !shouldShowMobileLegacyUpdateBanner(status)) {
      unmountElement();
      return;
    }

    if (rootElement === null) {
      const container = doc.createElement("div");
      container.setAttribute("role", "status");
      container.setAttribute("aria-live", "polite");
      container.setAttribute("data-fleet-mobile-legacy-banner", "");
      container.style.position = "fixed";
      container.style.top = "calc(var(--fleet-shell-inset-top, 0px) + 8px)";
      container.style.left = "12px";
      container.style.right = "12px";
      container.style.zIndex = "1000";
      container.style.display = "flex";
      container.style.alignItems = "center";
      container.style.justifyContent = "space-between";
      container.style.gap = "10px";
      container.style.padding = "10px 12px";
      container.style.borderRadius = "10px";
      container.style.background = "var(--surface, #1c1f26)";
      container.style.color = "var(--text, #eef1f7)";
      container.style.border = "1px solid var(--border, rgba(255, 255, 255, 0.14))";
      container.style.boxShadow = "0 8px 24px rgba(0, 0, 0, 0.32)";
      container.style.fontSize = "13px";
      container.style.lineHeight = "1.4";

      const text = doc.createElement("span");
      text.style.flex = "1 1 auto";

      const close = doc.createElement("button");
      close.type = "button";
      close.textContent = "×";
      close.style.flex = "0 0 auto";
      close.style.border = "none";
      close.style.background = "transparent";
      close.style.color = "var(--text-muted, #9aa4b2)";
      close.style.fontSize = "16px";
      close.style.lineHeight = "1";
      close.style.padding = "4px 6px";
      close.style.cursor = "pointer";
      close.addEventListener("click", onDismiss);

      container.appendChild(text);
      container.appendChild(close);
      doc.body.appendChild(container);

      rootElement = container;
      messageElement = text;
      dismissButton = close;
    }

    const copy = formatMobileLegacyBannerCopy(locale, status, appVersion);
    rootElement.setAttribute("data-mobile-legacy-status", status);
    if (messageElement !== null) {
      messageElement.textContent = copy.message;
    }
    if (dismissButton !== null) {
      dismissButton.setAttribute("aria-label", copy.dismissLabel);
    }
  }

  syncDom();

  return {
    getStatus: () => status,
    isVisible: () => rootElement !== null && !dismissed && !disposed,
    getElement: () => rootElement,
    setLocale(nextLocale: string): void {
      if (disposed || nextLocale.trim().length === 0) return;
      locale = nextLocale.trim();
      syncDom();
    },
    update(nextStatus: MobileLegacyVersionStatus, nextAppVersion: string | null): void {
      if (disposed) return;
      status = nextStatus;
      appVersion = nextAppVersion;
      syncDom();
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      unmountElement();
    },
  };
}
