import type { AppUpdater } from "electron-updater";
import semver from "semver";


/**
 * 셸이 자기 자신을 갈아 끼우는 일.
 *
 * 설치본은 미리 받아 두지 않는다. 확인만 주기적으로 하고, 내려받기는 사용자가 창에서 누른 뒤에
 * 시작한다 — 쓰지도 않을 설치본으로 남의 회선과 디스크를 먼저 쓰지 않기 위한 제품 결정이다.
 * 받기를 누른 직전에는 최신 버전을 한 번 더 확인해 그 순간의 최신본을 받고, 이미 받아 둔 상태(`ready`)
 * 에서도 주기 확인을 이어 가 더 새 버전이 나왔을 때만 새 설치본으로 교체한다.
 * 종료할 때 몰래 설치하는 동작은 끈다: 받아 둔 것이 없으면 설치할 것도 없고, 켜 두면
 * 사용자가 누른 적 없는 교체가 앱을 끄는 순간에 일어난다.
 *
 * 재시작은 설치본에게 맡긴다. Windows는 마법사 없이(`/S`) `--force-run`으로, macOS는 시스템 갱신기가
 * 직접 앱을 다시 띄운다. 여기에 Console 갱신이 쓰는 "종료 예약 후 스스로 다시 켜기"를 겹치면
 * 재실행이 두 번 일어나므로, 이 경로는 그 예약을 쓰지 않는다.
 */

export type ShellUpdateStage = "idle" | "available" | "downloading" | "ready" | "error";

export type ShellUpdateCheckResult =
  | { readonly outcome: "up-to-date" }
  | { readonly outcome: "available"; readonly version: string }
  | { readonly outcome: "ready"; readonly version: string }
  | { readonly outcome: "downloading"; readonly version: string | null }
  | { readonly outcome: "error" }
  | { readonly outcome: "busy" };

export interface ShellUpdateSnapshot {
  readonly stage: ShellUpdateStage;
  readonly version: string | null;
  readonly percent: number | null;
  readonly failure: string | null;
}

export interface ShellUpdater {
  /** 주기 확인과 창에서 온 확인이 같은 길을 쓴다 — 결과를 말하는 자리가 하나여야 한다. */
  check(): Promise<void>;
  /** 수동 확인(트레이·네이티브 메뉴)이 완료 결과를 받아 사용자에게 응답할 수 있도록 결과를 돌려준다. */
  checkForResult(): Promise<ShellUpdateCheckResult>;
  download(): Promise<void>;
  restart(): Promise<void>;
  snapshot(): ShellUpdateSnapshot;
  isChecking(): boolean;
}

export interface CreateShellUpdaterDeps {
  readonly updater: AppUpdater;
  readonly currentVersion: () => string;
  readonly publish: (snapshot: ShellUpdateSnapshot) => void;
  readonly onCheckingChange?: (checking: boolean) => void;
  readonly log: (message: string) => void;
  readonly prepareToQuit: () => Promise<void>;
  /**
   * 개발 실행에서 이 동선을 실제로 밟아 보기 위한 갱신 설정 파일. 패키징된 앱은 언제나 자기 릴리스
   * 설정을 쓰므로 이 값을 받지 않는다 — 제품 경로를 바꾸는 스위치가 아니라, 제품 경로를 개발에서 열어
   * 보는 창이다. 주소만 따로 꽂지 않고 설정 파일을 통째로 가리키는 이유는, 내려받기와 설치가 확인과
   * 달리 이 파일을 다시 읽기 때문이다 — 둘이 갈라지면 확인은 되고 내려받기만 실패한다.
   */
  readonly developmentConfigPath?: string;
}

const idle = (): ShellUpdateSnapshot => ({ stage: "idle", version: null, percent: null, failure: null });

function isNewerVersion(candidate: string, baseline: string): boolean {
  const next = semver.parse(candidate);
  const current = semver.parse(baseline);
  return next !== null && current !== null && semver.gt(next, current);
}

export function createShellUpdater(deps: CreateShellUpdaterDeps): ShellUpdater {
  const { updater } = deps;
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.logger = null;
  if (deps.developmentConfigPath) {
    updater.forceDevUpdateConfig = true;
    updater.updateConfigPath = deps.developmentConfigPath;
  }

  let state: ShellUpdateSnapshot = idle();
  let activeCheck: Promise<ShellUpdateCheckResult> | null = null;
  let activeDownload: Promise<void> | null = null;
  let checking = false;
  let restarting = false;

  const publish = (next: ShellUpdateSnapshot): void => {
    state = next;
    deps.publish(next);
  };

  updater.on("download-progress", (progress: { readonly percent?: number }) => {
    if (restarting || state.stage !== "downloading" || state.version === null) return;
    const percent = Math.max(0, Math.min(100, Math.round(progress.percent ?? 0)));
    publish({ stage: "downloading", version: state.version, percent, failure: null });
  });
  updater.on("update-downloaded", (info: { readonly version?: string }) => {
    if (restarting) return;
    const version = info.version ?? state.version;
    if (!version) return;
    publish({ stage: "ready", version, percent: null, failure: null });
  });
  updater.on("error", (error: Error) => {
    deps.log(`shell update failed: ${error.message}`);
    // checkForUpdates()와 downloadUpdate()는 error 이벤트를 먼저 내보낸 뒤 Promise도 reject한다.
    // 진행 중인 작업의 catch가 현재 문맥(ready 보존, 실패 전환)에 맞춰 상태를 정리한다.
    if (checking || activeDownload !== null) return;
    // 사용자가 받기를 기다리던 중이었다면 그 기다림을 실패로 닫는다. 그 밖의 실패는 조용히
    // idle로 돌아간다 — 주기 확인이 못 닿았다는 사실까지 화면에 세울 이유는 없다.
    if (state.stage === "downloading" || state.stage === "ready") publish({ stage: "error", version: state.version, percent: null, failure: "download_failed" });
    else publish(idle());
  });

  const queryLatestVersion = async (): Promise<string | null> => {
    checking = true;
    try {
      const result = await updater.checkForUpdates();
      if (!result || result.isUpdateAvailable === false) return null;
      const version = result.updateInfo?.version ?? null;
      return version !== null && isNewerVersion(version, deps.currentVersion()) ? version : null;
    } finally {
      checking = false;
    }
  };

  const downloadTarget = async (version: string): Promise<void> => {
    publish({ stage: "downloading", version, percent: 0, failure: null });
    try {
      await updater.downloadUpdate();
    } catch (error) {
      deps.log(`shell update download failed: ${error instanceof Error ? error.message : String(error)}`);
      if (!restarting) publish({ stage: "error", version, percent: null, failure: "download_failed" });
    }
  };

  const checkForResult = async (): Promise<ShellUpdateCheckResult> => {
    // 재시작 중이거나 이미 내려받는 중이면 확인을 건너뛴다. 받아 둔 상태(ready)에서는 계속
    // 확인하되, 더 새 버전이 나왔을 때만 자동으로 바꿔 받는다.
    if (restarting) return { outcome: "busy" };
    if (activeDownload !== null || state.stage === "downloading") {
      return { outcome: "downloading", version: state.version };
    }
    if (activeCheck !== null) return activeCheck;
    const task = (async (): Promise<ShellUpdateCheckResult> => {
      let latestVersion: string | null;
      try {
        latestVersion = await queryLatestVersion();
      } catch (error) {
        deps.log(`shell update check failed: ${error instanceof Error ? error.message : String(error)}`);
        if (restarting) return { outcome: "busy" };
        if (activeDownload !== null) return { outcome: "downloading", version: state.version };
        if (state.stage !== "ready" && state.stage !== "available") publish(idle());
        return { outcome: "error" };
      }
      if (restarting) return { outcome: "busy" };
      if (activeDownload !== null) return { outcome: "downloading", version: state.version };
      if (state.stage === "ready") {
        if (state.version === null || latestVersion === null || !isNewerVersion(latestVersion, state.version)) {
          return state.version ? { outcome: "ready", version: state.version } : { outcome: "up-to-date" };
        }
        const replacement = downloadTarget(latestVersion);
        activeDownload = replacement;
        try {
          await replacement;
        } finally {
          if (activeDownload === replacement) activeDownload = null;
        }
        return state.stage === "ready" && state.version
          ? { outcome: "ready", version: state.version }
          : { outcome: "error" };
      }
      if (latestVersion === null) {
        publish(idle());
        return { outcome: "up-to-date" };
      }
      publish({ stage: "available", version: latestVersion, percent: null, failure: null });
      return { outcome: "available", version: latestVersion };
    })();
    activeCheck = task;
    deps.onCheckingChange?.(true);
    try {
      return await task;
    } finally {
      if (activeCheck === task) activeCheck = null;
      deps.onCheckingChange?.(false);
    }
  };

  const check = async (): Promise<void> => {
    await checkForResult();
  };

  const download = async (): Promise<void> => {
    if (restarting) return;
    if (activeDownload !== null) return activeDownload;
    if (state.stage !== "available" && state.stage !== "error") return;
    const fallbackVersion = state.version;
    const priorCheck = activeCheck;
    const task = (async () => {
      // electron-updater는 진행 중인 checkForUpdates()가 있으면 이전 Promise를 그대로 돌려준다.
      // 먼저 돌던 조회가 끝난 뒤 받기 시점의 새 조회를 보내 최신 버전을 확보한다.
      if (priorCheck !== null) await priorCheck;
      if (restarting) return;
      let latestVersion: string | null;
      try {
        latestVersion = await queryLatestVersion();
      } catch (error) {
        deps.log(`shell update check failed: ${error instanceof Error ? error.message : String(error)}`);
        if (!restarting) publish({ stage: "error", version: fallbackVersion, percent: null, failure: "download_failed" });
        return;
      }
      if (restarting) return;
      if (latestVersion === null) {
        publish(idle());
        return;
      }
      await downloadTarget(latestVersion);
    })();
    activeDownload = task;
    try {
      await task;
    } finally {
      if (activeDownload === task) activeDownload = null;
    }
  };

  const restart = async (): Promise<void> => {
    if (state.stage !== "ready" || restarting) return;
    restarting = true;
    try {
      await deps.prepareToQuit();
    } catch (error) {
      restarting = false;
      deps.log(`shell update restart prepare failed: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    // 설치본이 앱을 다시 띄운다. 여기서 재시작을 따로 예약하면 두 번 뜬다.
    // Windows(NSIS, oneClick 아님)는 인자 없이 부르면 설치 마법사가 뜬다. 조용한 설치에서만
    // `--force-run`이 붙으므로 둘 다 켠다. macOS 갱신기는 이 인자를 받지 않아 그 호출은 그대로다.
    if (process.platform === "win32") updater.quitAndInstall(true, true);
    else updater.quitAndInstall();
  };

  return { check, checkForResult, download, restart, snapshot: () => state, isChecking: () => activeCheck !== null };
}
