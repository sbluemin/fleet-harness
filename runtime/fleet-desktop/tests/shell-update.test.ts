import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import type { AppUpdater } from "electron-updater";

import { createShellUpdater, type ShellUpdateSnapshot } from "../src/shell-update.js";
import { buildUpdateMenuItems, type ApplicationMenuActions } from "../src/menu.js";
import { createNativeUpdateActions } from "../src/update-controller.js";

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type FakeCheckResult = { isUpdateAvailable: boolean; updateInfo: { version: string } } | null;

/**
 * Mirrors electron-updater 6.6.2 AppUpdater.checkForUpdates/downloadUpdate:
 * overlapping checkForUpdates calls return the same in-flight promise, and
 * failures emit "error" before rejecting.
 */
function createFakeUpdater(initialFeedVersion: string | null = "1.2.0") {
  const emitter = new EventEmitter();
  let feedVersion: string | null = initialFeedVersion;
  let checkedVersion: string | null = null;
  let inFlightCheck: Promise<FakeCheckResult> | null = null;
  const performCheck = vi.fn(async (): Promise<FakeCheckResult> => {
    const version = feedVersion;
    checkedVersion = version;
    return version === null ? null : { isUpdateAvailable: true, updateInfo: { version } };
  });
  const checkForUpdates = vi.fn(() => {
    if (inFlightCheck !== null) return inFlightCheck;
    inFlightCheck = performCheck()
      .then((result) => {
        inFlightCheck = null;
        return result;
      })
      .catch((error: unknown) => {
        inFlightCheck = null;
        emitter.emit("error", error instanceof Error ? error : new Error(String(error)));
        throw error;
      });
    return inFlightCheck;
  });
  const performDownload = vi.fn(async () => {
    if (checkedVersion === null) throw new Error("Please check update first");
    emitter.emit("download-progress", { percent: 50 });
    emitter.emit("update-downloaded", { version: checkedVersion });
    return [];
  });
  const downloadUpdate = vi.fn(async () => {
    try {
      return await performDownload();
    } catch (error) {
      emitter.emit("error", error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
  });
  const quitAndInstall = vi.fn();
  const updater = Object.assign(emitter, {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    logger: console,
    forceDevUpdateConfig: false,
    updateConfigPath: null,
    checkForUpdates,
    downloadUpdate,
    quitAndInstall,
  }) as unknown as AppUpdater;
  return {
    updater,
    emitter,
    performCheck,
    checkForUpdates,
    performDownload,
    downloadUpdate,
    quitAndInstall,
    setFeedVersion: (next: string | null) => { feedVersion = next; },
    getCheckedVersion: () => checkedVersion,
  };
}

describe("shell updater latest-version transitions", () => {
  it("re-checks right before downloading so a newer feed version replaces the notified one", async () => {
    const fake = createFakeUpdater("1.2.0");
    const published: ShellUpdateSnapshot[] = [];
    const shellUpdater = createShellUpdater({
      updater: fake.updater,
      currentVersion: () => "1.1.0",
      publish: (snapshot) => published.push(snapshot),
      log: () => undefined,
      prepareToQuit: async () => undefined,
    });

    await shellUpdater.check();
    expect(shellUpdater.snapshot()).toEqual({ stage: "available", version: "1.2.0", percent: null, failure: null });

    fake.setFeedVersion("1.3.0");
    await shellUpdater.download();

    expect(fake.performCheck).toHaveBeenCalledTimes(2);
    expect(fake.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(fake.getCheckedVersion()).toBe("1.3.0");
    expect(shellUpdater.snapshot()).toEqual({ stage: "ready", version: "1.3.0", percent: null, failure: null });
    expect(published.some((entry) => entry.stage === "downloading" && entry.version === "1.2.0")).toBe(false);
  });

  it("serializes download re-check after an in-flight coalesced check so post-click feed updates win", async () => {
    const fake = createFakeUpdater("1.2.0");
    const shellUpdater = createShellUpdater({
      updater: fake.updater,
      currentVersion: () => "1.1.0",
      publish: () => undefined,
      log: () => undefined,
      prepareToQuit: async () => undefined,
    });

    await shellUpdater.check();
    expect(shellUpdater.snapshot()).toEqual({ stage: "available", version: "1.2.0", percent: null, failure: null });

    // Start a background check that is still in-flight with 1.2.0 when the feed advances and user clicks download.
    const inFlightGate = createDeferred<void>();
    fake.performCheck.mockImplementationOnce(async () => {
      await inFlightGate.promise;
      return { isUpdateAvailable: true, updateInfo: { version: "1.2.0" } };
    });

    const backgroundCheck = shellUpdater.check();
    fake.setFeedVersion("1.3.0");
    const userDownload = shellUpdater.download();

    // Without serialization, coalesced checkForUpdates() would return the in-flight 1.2.0 promise and download 1.2.0.
    inFlightGate.resolve();
    await Promise.all([backgroundCheck, userDownload]);

    expect(fake.performCheck).toHaveBeenCalledTimes(3);
    expect(fake.getCheckedVersion()).toBe("1.3.0");
    expect(fake.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(shellUpdater.snapshot()).toEqual({ stage: "ready", version: "1.3.0", percent: null, failure: null });
  });

  it("handles pre-download re-check failure with error + retry and clears to idle when withdrawn", async () => {
    const fake = createFakeUpdater("1.2.0");
    const logs: string[] = [];
    const shellUpdater = createShellUpdater({
      updater: fake.updater,
      currentVersion: () => "1.1.0",
      publish: () => undefined,
      log: (message) => logs.push(message),
      prepareToQuit: async () => undefined,
    });

    await shellUpdater.check();
    fake.performCheck.mockRejectedValueOnce(new Error("feed_unreachable"));

    await shellUpdater.download();
    expect(fake.downloadUpdate).not.toHaveBeenCalled();
    expect(shellUpdater.snapshot()).toEqual({ stage: "error", version: "1.2.0", percent: null, failure: "download_failed" });
    expect(logs.some((line) => line.includes("feed_unreachable"))).toBe(true);

    // Retry from error re-checks and downloads the latest version.
    fake.setFeedVersion("1.3.0");
    await shellUpdater.download();
    expect(fake.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(shellUpdater.snapshot()).toEqual({ stage: "ready", version: "1.3.0", percent: null, failure: null });

    // Withdrawn update on pre-download re-check resets to idle without downloading.
    const fakeWithdrawn = createFakeUpdater("1.2.0");
    const withdrawnUpdater = createShellUpdater({
      updater: fakeWithdrawn.updater,
      currentVersion: () => "1.1.0",
      publish: () => undefined,
      log: () => undefined,
      prepareToQuit: async () => undefined,
    });
    await withdrawnUpdater.check();
    fakeWithdrawn.performCheck.mockResolvedValueOnce({ isUpdateAvailable: false, updateInfo: { version: "1.1.0" } });
    await withdrawnUpdater.download();
    expect(fakeWithdrawn.downloadUpdate).not.toHaveBeenCalled();
    expect(withdrawnUpdater.snapshot()).toEqual({ stage: "idle", version: null, percent: null, failure: null });
  });

  it("checks while ready, preserves ready unless strictly newer, and reports replacement download failure", async () => {
    const fake = createFakeUpdater("1.2.0");
    const shellUpdater = createShellUpdater({
      updater: fake.updater,
      currentVersion: () => "1.1.0",
      publish: () => undefined,
      log: () => undefined,
      prepareToQuit: async () => undefined,
    });

    await shellUpdater.check();
    await shellUpdater.download();
    expect(shellUpdater.snapshot()).toEqual({ stage: "ready", version: "1.2.0", percent: null, failure: null });

    // Same, older, null, and failed check all keep ready(1.2.0) without re-downloading.
    await shellUpdater.check();
    fake.setFeedVersion("1.1.5");
    await shellUpdater.check();
    fake.setFeedVersion(null);
    await shellUpdater.check();
    fake.performCheck.mockRejectedValueOnce(new Error("transient_check_error"));
    await shellUpdater.check();

    expect(fake.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(shellUpdater.snapshot()).toEqual({ stage: "ready", version: "1.2.0", percent: null, failure: null });

    // Strictly newer version automatically replaces ready(1.2.0) -> ready(1.3.0).
    fake.setFeedVersion("1.3.0");
    await shellUpdater.check();
    expect(fake.downloadUpdate).toHaveBeenCalledTimes(2);
    expect(shellUpdater.snapshot()).toEqual({ stage: "ready", version: "1.3.0", percent: null, failure: null });

    // If a subsequent replacement download fails, state moves to error rather than keeping stale ready.
    fake.setFeedVersion("1.4.0");
    fake.performDownload.mockRejectedValueOnce(new Error("replacement_download_failed"));
    await shellUpdater.check();
    expect(shellUpdater.snapshot()).toEqual({ stage: "error", version: "1.4.0", percent: null, failure: "download_failed" });
  });

  it("deduplicates concurrent check/download calls and ignores check while downloading", async () => {
    const fake = createFakeUpdater("1.2.0");
    const checkGate = createDeferred<void>();
    const recheckGate = createDeferred<void>();
    const downloadGate = createDeferred<void>();
    const shellUpdater = createShellUpdater({
      updater: fake.updater,
      currentVersion: () => "1.1.0",
      publish: () => undefined,
      log: () => undefined,
      prepareToQuit: async () => undefined,
    });

    fake.performCheck.mockImplementationOnce(async () => {
      await checkGate.promise;
      return { isUpdateAvailable: true, updateInfo: { version: "1.2.0" } };
    });
    const checkA = shellUpdater.check();
    const checkB = shellUpdater.check();
    checkGate.resolve();
    await Promise.all([checkA, checkB]);
    expect(fake.checkForUpdates).toHaveBeenCalledTimes(1);

    const downloadStarted = createDeferred<void>();
    fake.performCheck.mockImplementationOnce(async () => {
      await recheckGate.promise;
      return { isUpdateAvailable: true, updateInfo: { version: "1.3.0" } };
    });
    fake.performDownload.mockImplementationOnce(async () => {
      downloadStarted.resolve();
      await downloadGate.promise;
      fake.emitter.emit("update-downloaded", { version: "1.3.0" });
      return [];
    });

    const downloadA = shellUpdater.download();
    const downloadB = shellUpdater.download();
    recheckGate.resolve();
    await downloadStarted.promise;
    await shellUpdater.check();
    downloadGate.resolve();
    await Promise.all([downloadA, downloadB]);

    expect(fake.checkForUpdates).toHaveBeenCalledTimes(2);
    expect(fake.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(shellUpdater.snapshot()).toEqual({ stage: "ready", version: "1.3.0", percent: null, failure: null });
  });

  it("blocks replacement once restart begins during an in-flight ready check and ignores restart while replacing", async () => {
    const fake = createFakeUpdater("1.2.0");
    const prepareGate = createDeferred<void>();
    const checkGate = createDeferred<void>();
    const shellUpdater = createShellUpdater({
      updater: fake.updater,
      currentVersion: () => "1.1.0",
      publish: () => undefined,
      log: () => undefined,
      prepareToQuit: () => prepareGate.promise,
    });

    await shellUpdater.check();
    await shellUpdater.download();

    fake.performCheck.mockImplementationOnce(async () => {
      await checkGate.promise;
      return { isUpdateAvailable: true, updateInfo: { version: "1.3.0" } };
    });
    const inFlightCheck = shellUpdater.check();
    const pendingRestart = shellUpdater.restart();

    checkGate.resolve();
    await inFlightCheck;
    expect(fake.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(fake.quitAndInstall).not.toHaveBeenCalled();

    prepareGate.resolve();
    await pendingRestart;
    expect(fake.quitAndInstall).toHaveBeenCalledTimes(1);

    // Restart called while an automatic replacement download is running is ignored until ready.
    const fakeReplacing = createFakeUpdater("1.2.0");
    const replaceDownloadGate = createDeferred<void>();
    const prepareToQuit = vi.fn(async () => undefined);
    const replacingUpdater = createShellUpdater({
      updater: fakeReplacing.updater,
      currentVersion: () => "1.1.0",
      publish: () => undefined,
      log: () => undefined,
      prepareToQuit,
    });

    const replaceDownloadStarted = createDeferred<void>();
    await replacingUpdater.check();
    await replacingUpdater.download();
    fakeReplacing.setFeedVersion("1.3.0");
    fakeReplacing.performDownload.mockImplementationOnce(async () => {
      replaceDownloadStarted.resolve();
      await replaceDownloadGate.promise;
      fakeReplacing.emitter.emit("update-downloaded", { version: "1.3.0" });
      return [];
    });

    const replacingCheck = replacingUpdater.check();
    await replaceDownloadStarted.promise;
    expect(replacingUpdater.snapshot().stage).toBe("downloading");

    await replacingUpdater.restart();
    expect(prepareToQuit).not.toHaveBeenCalled();
    expect(fakeReplacing.quitAndInstall).not.toHaveBeenCalled();

    replaceDownloadGate.resolve();
    await replacingCheck;
    expect(replacingUpdater.snapshot()).toEqual({ stage: "ready", version: "1.3.0", percent: null, failure: null });

    await replacingUpdater.restart();
    expect(prepareToQuit).toHaveBeenCalledTimes(1);
    expect(fakeReplacing.quitAndInstall).toHaveBeenCalledTimes(1);
  });
});

describe("shell updater restart ordering", () => {
  it("finishes prepareToQuit before calling quitAndInstall when ready", async () => {
    const { updater, quitAndInstall } = createFakeUpdater();
    const events: string[] = [];
    let finishPrepare!: () => void;
    let resolvePrepareStarted!: () => void;
    const prepareStarted = new Promise<void>((resolve) => { resolvePrepareStarted = resolve; });
    quitAndInstall.mockImplementation(() => { events.push("quitAndInstall"); });

    const shellUpdater = createShellUpdater({
      updater,
      currentVersion: () => "1.1.0",
      publish: () => undefined,
      log: () => undefined,
      prepareToQuit: () => new Promise<void>((resolve) => {
        events.push("prepare:start");
        resolvePrepareStarted();
        finishPrepare = () => { events.push("prepare:end"); resolve(); };
      }),
    });

    await shellUpdater.check();
    await shellUpdater.download();
    expect(shellUpdater.snapshot().stage).toBe("ready");

    const pendingRestart = shellUpdater.restart();
    const duplicateRestart = shellUpdater.restart();
    await prepareStarted;
    expect(quitAndInstall).not.toHaveBeenCalled();

    finishPrepare();
    await Promise.all([pendingRestart, duplicateRestart]);
    expect(events).toEqual(["prepare:start", "prepare:end", "quitAndInstall"]);
    expect(quitAndInstall).toHaveBeenCalledTimes(1);
  });

  it("skips quitAndInstall if prepareToQuit fails and allows a retry", async () => {
    const { updater, quitAndInstall } = createFakeUpdater();
    const logs: string[] = [];
    let attempt = 0;
    const shellUpdater = createShellUpdater({
      updater,
      currentVersion: () => "1.1.0",
      publish: () => undefined,
      log: (message) => logs.push(message),
      prepareToQuit: async () => {
        attempt += 1;
        if (attempt === 1) throw new Error("sidecar_stop_failed");
      },
    });

    await shellUpdater.check();
    await shellUpdater.download();

    await shellUpdater.restart();
    expect(quitAndInstall).not.toHaveBeenCalled();
    expect(logs.some((line) => line.includes("sidecar_stop_failed"))).toBe(true);

    await shellUpdater.restart();
    expect(quitAndInstall).toHaveBeenCalledTimes(1);
  });
});

describe("native tray/menu manual update check feedback", () => {
  const menuActions = (updates: ApplicationMenuActions["updates"], locale = "ko-KR"): ApplicationMenuActions => ({
    show: vi.fn(),
    quit: vi.fn(),
    diagnostics: vi.fn(),
    zoomIn: vi.fn(),
    zoomOut: vi.fn(),
    actualSize: vi.fn(),
    reloadConsole: vi.fn(),
    consoleReady: () => false,
    getLocale: () => locale,
    updates,
  });

  it("shows checking state in the native menu and reports up-to-date, error, and actionable available/ready dialogs", async () => {
    const fake = createFakeUpdater(null);
    const checkGate = createDeferred<void>();
    fake.performCheck.mockImplementationOnce(async () => {
      await checkGate.promise;
      return { isUpdateAvailable: false, updateInfo: { version: "1.1.0" } };
    });
    const checkingEvents: boolean[] = [];
    const shellUpdater = createShellUpdater({
      updater: fake.updater,
      currentVersion: () => "1.1.0",
      publish: () => undefined,
      onCheckingChange: (checking) => checkingEvents.push(checking),
      log: () => undefined,
      prepareToQuit: async () => undefined,
    });
    const showMessageBox = vi.fn(async () => ({ response: 0 }));
    const updates = createNativeUpdateActions({
      updater: shellUpdater,
      currentVersion: () => "1.1.0",
      getLocale: () => "ko-KR",
      showMessageBox,
    });

    updates.check();
    expect(checkingEvents).toEqual([true]);
    expect(buildUpdateMenuItems(menuActions(updates, "ko-KR"))).toEqual([
      { label: "업데이트 확인 중…", enabled: false },
    ]);
    expect(buildUpdateMenuItems(menuActions(updates, "en-US"))).toEqual([
      { label: "Checking for Updates…", enabled: false },
    ]);

    checkGate.resolve();
    await vi.waitFor(() => expect(showMessageBox).toHaveBeenCalledTimes(1));
    expect(checkingEvents).toEqual([true, false]);
    expect(showMessageBox).toHaveBeenLastCalledWith(expect.objectContaining({
      type: "info",
      title: "업데이트 확인",
      message: "이미 최신 버전입니다.",
    }));

    // Failure during manual check reports an error dialog rather than remaining silent.
    fake.performCheck.mockRejectedValueOnce(new Error("offline"));
    updates.check();
    await vi.waitFor(() => expect(showMessageBox).toHaveBeenCalledTimes(2));
    expect(showMessageBox).toHaveBeenLastCalledWith(expect.objectContaining({
      type: "warning",
      message: "업데이트를 확인할 수 없습니다.",
    }));

    // Available update dialog invokes download when primary button (response === 0) is chosen.
    fake.setFeedVersion("1.2.0");
    updates.check();
    await vi.waitFor(() => expect(showMessageBox).toHaveBeenCalledTimes(3));
    expect(showMessageBox).toHaveBeenLastCalledWith(expect.objectContaining({
      message: "새 업데이트가 있습니다.",
      buttons: ["다운로드", "나중에"],
    }));
    await vi.waitFor(() => expect(fake.downloadUpdate).toHaveBeenCalledTimes(1));
    expect(shellUpdater.snapshot()).toEqual({ stage: "ready", version: "1.2.0", percent: null, failure: null });
  });
});
