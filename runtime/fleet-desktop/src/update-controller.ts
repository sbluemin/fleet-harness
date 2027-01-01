import type { ShellUpdateCheckResult, ShellUpdater, ShellUpdateStage } from "./shell-update.js";

/**
 * 네이티브 메뉴가 셸 갱신에 대해 할 수 있는 일. 창 안의 알림·버전 행과 같은 상태를 읽고 같은 명령을 보낸다 —
 * 두 자리가 서로 다른 사실을 말하지 않게 하기 위해 상태는 한 곳(셸 갱신기)에만 있다.
 */
export interface NativeUpdateActions {
  readonly enabled: () => boolean;
  readonly checking?: () => boolean;
  readonly stage: () => ShellUpdateStage;
  readonly version: () => string | null;
  readonly check: () => void;
  readonly download: () => void;
  readonly restart: () => void;
}

export interface ManualUpdateCheckDialogOptions {
  readonly type: "info" | "warning";
  readonly title: string;
  readonly message: string;
  readonly detail?: string;
  readonly buttons: readonly string[];
  readonly defaultId: number;
  readonly cancelId: number;
}

export interface CreateNativeUpdateActionsDeps {
  readonly updater: ShellUpdater;
  readonly currentVersion: () => string;
  readonly getLocale?: () => string | null | undefined;
  readonly isQuitting?: () => boolean;
  readonly showMessageBox: (options: ManualUpdateCheckDialogOptions) => Promise<{ readonly response: number }>;
}

function isKoreanLocale(locale?: string | null): boolean {
  return typeof locale === "string" && locale.trim().toLowerCase().startsWith("ko");
}

export function describeManualUpdateCheckDialog(
  result: ShellUpdateCheckResult,
  currentVersion: string,
  locale?: string | null,
): ManualUpdateCheckDialogOptions | null {
  const ko = isKoreanLocale(locale);
  const title = ko ? "업데이트 확인" : "Check for Updates";
  switch (result.outcome) {
    case "busy":
      return null;
    case "up-to-date":
      return {
        type: "info",
        title,
        message: ko ? "이미 최신 버전입니다." : "You’re up to date.",
        detail: ko
          ? `현재 버전: Fleet Console ${currentVersion}`
          : `Fleet Console ${currentVersion} is the latest version.`,
        buttons: [ko ? "확인" : "OK"],
        defaultId: 0,
        cancelId: 0,
      };
    case "available":
      return {
        type: "info",
        title,
        message: ko ? "새 업데이트가 있습니다." : "Update Available",
        detail: ko
          ? `Fleet Console ${result.version} 버전을 다운로드할 수 있습니다.`
          : `Fleet Console ${result.version} is available to download.`,
        buttons: ko ? ["다운로드", "나중에"] : ["Download", "Later"],
        defaultId: 0,
        cancelId: 1,
      };
    case "ready":
      return {
        type: "info",
        title,
        message: ko ? "업데이트를 설치할 준비가 되었습니다." : "Update Ready",
        detail: ko
          ? `재시작하면 Fleet Console ${result.version} 버전으로 업데이트됩니다.`
          : `Restart to update to Fleet Console ${result.version}.`,
        buttons: ko ? ["재시작", "나중에"] : ["Restart", "Later"],
        defaultId: 0,
        cancelId: 1,
      };
    case "downloading":
      return {
        type: "info",
        title,
        message: ko ? "업데이트를 다운로드하는 중입니다." : "Downloading Update",
        ...(result.version
          ? {
            detail: ko
              ? `Fleet Console ${result.version} 버전을 다운로드하고 있습니다.`
              : `Fleet Console ${result.version} is downloading.`,
          }
          : {}),
        buttons: [ko ? "확인" : "OK"],
        defaultId: 0,
        cancelId: 0,
      };
    case "error":
      return {
        type: "warning",
        title,
        message: ko ? "업데이트를 확인할 수 없습니다." : "Couldn’t Check for Updates",
        detail: ko
          ? "네트워크 연결을 확인한 뒤 다시 시도해 주세요."
          : "Check your connection and try again.",
        buttons: [ko ? "확인" : "OK"],
        defaultId: 0,
        cancelId: 0,
      };
  }
}

export function createNativeUpdateActions(deps: CreateNativeUpdateActionsDeps): NativeUpdateActions {
  let manualCheckInFlight = false;
  return {
    enabled: () => true,
    checking: () => deps.updater.isChecking(),
    stage: () => deps.updater.snapshot().stage,
    version: () => deps.updater.snapshot().version,
    check: () => {
      if (manualCheckInFlight) return;
      manualCheckInFlight = true;
      void (async () => {
        try {
          const result = await deps.updater.checkForResult();
          if (deps.isQuitting?.()) return;
          const dialogOptions = describeManualUpdateCheckDialog(result, deps.currentVersion(), deps.getLocale?.());
          if (!dialogOptions) return;
          const { response } = await deps.showMessageBox(dialogOptions);
          if (deps.isQuitting?.() || response !== 0) return;
          if (result.outcome === "available") void deps.updater.download();
          else if (result.outcome === "ready") void deps.updater.restart();
        } catch {
          // 네이티브 대화 상자 실패로 메인 프로세스가 죽지 않게 막는다.
        } finally {
          manualCheckInFlight = false;
        }
      })();
    },
    download: () => { void deps.updater.download(); },
    restart: () => { void deps.updater.restart(); },
  };
}

export function createDisabledNativeUpdateActions(): NativeUpdateActions {
  return {
    enabled: () => false,
    checking: () => false,
    stage: () => "idle",
    version: () => null,
    check: () => undefined,
    download: () => undefined,
    restart: () => undefined,
  };
}
