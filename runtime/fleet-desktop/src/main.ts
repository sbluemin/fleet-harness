import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { app, BaseWindow, clipboard, dialog, Menu, nativeImage, Notification, powerMonitor, protocol, safeStorage, screen, session, shell, systemPreferences, Tray, WebContentsView, type Session } from "electron";

import { recoverConsoleLockSlot } from "@fleet-console/lifecycle";
import { DESKTOP_BROWSER_CLEAR_PROFILE, DESKTOP_BROWSER_FRAME_MAX_BYTES, DESKTOP_BROWSER_REMOTE_CONTROL_CAPABILITY, DESKTOP_BROWSER_SURFACE_CAPABILITY, DESKTOP_BROWSER_VIEWER_CAPABILITY, DESKTOP_BROWSER_PROFILE_ID, REMOTE_FILE_CHOOSER_MAX_FILE_BYTES, REMOTE_FILE_CHOOSER_MAX_FILES, REMOTE_FILE_CHOOSER_MAX_TOTAL_BYTES, type DesktopBrowserPlatform, type RemoteBrowserUploadFile, type ViewerCaptureProfile } from "@fleet-console/protocol/desktop";
import { readConsoleReleaseTagOverride } from "@fleet-console/protocol/release";

import { autoUpdater } from "electron-updater";

import { createDesktopLifecycle } from "./app-lifecycle.js";
import { persistProfileSessionCookies, PROFILE_SESSION_COOKIE_MAX_AGE_SECONDS, PROFILE_SESSION_COOKIE_PERSIST_TIMEOUT_MS, type ProfileCookieJar, type ProfileCookieRecord } from "./browser-profile-cookies.js";
import { describeConsoleLockRecoverDialog, describeConsoleLockRecoverRefusedDialog, isConsoleConflict, showBootFailureAndExit, showConsoleConflictAndQuit } from "./boot-dialogs.js";
import { createConsoleControls } from "./console-controls.js";
import { handOffWindowToConsole, republishShellHomeOnArrival, type ShellHomePublication } from "./console-handoff.js";
import { createHydratedDesktopEnvironment, migrateLegacyBrowserProfileRoot, resolveBrowserProfileRoot, resolveDesktopUserDataDirectory, resolveLegacyBrowserProfileRoot } from "./environment.js";
import { measureBrandTarget, pushEntrySnapshot, type EntryPalette } from "./entry-page.js";
import { createQuitFarewell, farewellSnapshot } from "./quit-farewell.js";
import { applyDesktopDockIcon, applyDesktopIdentity } from "./identity.js";
import { createLaunchController, type RuntimeEntryState } from "./launch-controller.js";
import { createDesktopNotifier } from "./desktop-notices.js";
import { createHostPickerView } from "./host-picker-view.js";
import { createConsoleSectionController } from "./console-section-controller.js";
import { isWslConnectionKey, WslConsoleManager, wslConsoleDetail } from "./wsl-console-manager.js";
import { createWslHost } from "./wsl-host.js";
import { CONSOLE_SIDEBAR_CAPABILITY, CONSOLE_DIRECTORY_CAPABILITY, CONSOLE_ROSTER_CAPABILITY, CONSOLE_ROSTER_SEAMLESS_CAPABILITY, CONSOLE_UNIFIED_SIDEBAR_CAPABILITY, CONSOLE_WSL_CAPABILITY } from "@fleet-console/protocol/desktop/console-section";
import { findAccessLinkArgument, FLEET_PROTOCOL, isConsoleOrigin, isFleetProtocolLink, isRemoteConsoleOrigin } from "./console-links.js";
import { confirmRemoteIdentity, releaseFetchBody } from "./remote-access.js";
import { browserDocumentUserAgent, installRequestGuard, setRequestGuardStripShellUserAgent } from "./request-guard.js";
import { consoleTarget, createRemoteBridge, type RemoteBridge } from "./remote-bridge.js";
import { createShellNetwork } from "./shell-network.js";
import { createDesktopLogger, describeError, type DesktopLogger } from "./logging.js";
import { createDesktopThemeSynchronizer } from "./desktop-theme-sync.js";
import { createDesktopUpdateSynchronizer, createSupervisedConsoleUpdateSubscription } from "./desktop-update-sync.js";
import { createDesktopWindowCommandSynchronizer, createFullscreenController, type FullscreenController } from "./desktop-window-command.js";
import { installApplicationMenu } from "./menu.js";
import { resolveDesktopResourcePaths } from "./resource-paths.js";
import { createConsoleInstallerDependencies, installConsole, reconcileConsoleInstallations, repairConsoleNativeExecutables } from "./runtime/console-installer.js";
import { bootstrapNodeRuntime, isManagedNodeRuntimeValid, reconcileNodeRuntime, satisfiesNodeEngine, type NodeRuntimeManifest } from "./runtime/node-bootstrap.js";
import { createReleaseChecker, downloadVerifiedConsoleTarball, selectPackagedConsoleProcurement } from "./runtime/release-check.js";
import { resolveRuntimePaths } from "./runtime/runtime-paths.js";
import { HOME_CONNECTION_KEY, SidecarSupervisor, type SidecarRuntime } from "./sidecar-supervisor.js";
import { createManagedConnections, type ManagedLookupEntry, type ManagedLookupResult } from "./managed-connections.js";
import { configureTray, createDesktopTray, shouldConfigureTray } from "./tray.js";
import { createConsoleRelaunchController, createDisabledNativeUpdateActions, createNoopConsoleRelaunchController, type NativeUpdateActions } from "./update-controller.js";
import { createShellUpdateCommandSynchronizer, createShellUpdatePublisher, createShellUpdater, type ShellUpdater } from "./shell-update.js";
import { createTitleBarOverlayRefresher, type TitleBarOverlayRefresher, type DesktopTitleBarOverlay } from "./title-bar-overlay-refresh.js";
import { installComputerCapture, openScreenRecordingSettings, requestAccessibilityPermission } from "./computer-capture.js";
import { computerUseHelperConfiguration, createComputerUseHost } from "./computer-use-host.js";
import { createBrowserSurface, createMainPageHost, type SurfaceControl } from "./browser-surface.js";
import { createBrowserPasswordPageAgent, type PasswordPrompt } from "./browser-password-page.js";
import { createBrowserActions } from "./browser-actions.js";
import { createDesktopBrowserViews, type BrowserSurfaceHost } from "./browser-views.js";
import { createManagedBrowserHost } from "./browser-host.js";
import { createBrowserRemoteShell } from "./browser-remote-shell.js";
import { createRemoteBrowserViewer } from "./browser-viewer.js";
import { browserJsonHeaders, managedBrowserHeaders, shellPublishHeaders, type ManagedBrowserConnection } from "./browser-connection.js";
import { chromeImportSources, readChromeCookies, toElectronCookie } from "./chrome-cookies.js";
import { createBrowserHistoryStorage, readChromeHistory } from "./browser-history.js";
import { createBrowserPasswordVault } from "./browser-password-vault.js";
import { DESKTOP_BROWSER_HISTORY, DESKTOP_BROWSER_CHROME_HISTORY } from "@fleet-console/protocol/desktop/browser-history";
import { DESKTOP_BROWSER_PASSWORDS } from "@fleet-console/protocol/desktop/browser-passwords";
import { type DesktopShellWindow } from "./shell-window.js";
import { applyOwnScreenWindowPolicy, applyWindowPolicy, CANVAS_FAR_BACKGROUND_COLOR, localFontsConsentDialog, confinePickerNavigation, consoleWindowChrome, createSecureShellWindow, INITIAL_WINDOWS_TITLE_BAR_OVERLAY, CONVERSATION_TOP_ROW, trafficLightPosition } from "./window-policy.js";
import {
  createDesktopAppProtocolHandler,
  createDetachedWindowAppProtocolHandler,
  DESKTOP_APP_SCHEME,
  DESKTOP_DETACHED_WINDOW_PARTITION,
  DESKTOP_SCREEN_ENTRY_URL,
  DESKTOP_SCREEN_PARTITION,
  installDetachedWindowRequestGate,
  installScreenSessionRequestGate,
  isDesktopAppOrigin,
  registerDesktopAppScheme,
} from "./app-scheme.js";
import { createConnectionJoinExecutor, createExternalAccessLinkCoordinator, createHomeSelfOriginChecker, MAX_PENDING_EXTERNAL_LINKS, type RemoteApprovalPrompt } from "./connection-join.js";
import { createConnectionRegistry, createSafeStorageCookieCipher, HOME_CONNECTION_ID } from "./connection-registry.js";
import { createConnectionRelay } from "./connection-relay.js";
import { createConnectionSocketRelay } from "./connection-socket-relay.js";
import { createDeviceStorage } from "./device-storage.js";
import { createHomeShellRepublisher, type HomeShellRepublisher } from "./home-shell-republisher.js";
import { migrateLegacyDeviceStorage, migrateLegacyPairingCookies } from "./legacy-migration/index.js";
import { createManagedLifecycleBridge, createManagedWslPort } from "./managed-lifecycle-bridge.js";
import { createOwnScreenController, isOwnScreenMode, toBridgeConnectionRecords } from "./own-screen-controller.js";
import {
  createOwnScreenChromeController,
  createOwnScreenManagedConsoleFetcher,
  createOwnScreenManagedOriginRouter,
  createRelayBackedRemoteFetch,
  type OwnScreenChromeController,
} from "./own-screen-chrome-controller.js";
import {
  createLockedPasswordRevealViewFactory,
  createPasswordRevealController,
  createPasswordRevealDocumentStore,
  PASSWORD_REVEAL_PARTITION,
} from "./browser-chrome-bridge/password-reveal.js";
import type { ChromeSurfaceRef } from "../bridge/chrome.js";
import {
  createOwnScreenPageHost,
  createPageSlotController,
  DESKTOP_BROWSER_WINDOW_URL,
  type PageSlotController,
} from "./page-slot-controller.js";
import {
  createElectronPopupSlotView,
  createPopupLayerPool,
  createPopupLayerPoolRegistry,
  type PopupLayerPool,
} from "./popup-layer-pool.js";
import { createScreenBridge, type BridgeTopicPolicy, type BridgeWebContents, type ScreenBridge } from "./screen-bridge.js";
import { keepWindowEnabled, withOwnModal } from "./native-modal-guard.js";
import { createSwitchHold } from "./switch-hold.js";
import { createThemeMemory, opaqueTitleBarOverlay } from "./theme-memory.js";
import { createDesktopState, zoomFactorForLevel } from "./desktop-state.js";
import { resolveInitialWindow, trackWindowState } from "./window-state.js";

type RuntimeProgress = (state: RuntimeEntryState, detail?: string, progress?: number) => Promise<void>;

const PACKAGE_NAME = "@dotobokuri/fleet-console";
// Console 계약의 경로 리터럴 — 다른 동기화기와 같은 방식으로 여기서 선언한다(Console 내부를 import하지 않는다).
const DESKTOP_SHELL_PATH = "/api/v1/desktop/shell";
/** 이 셸이 해석하는 Console 신호(window-policy의 local-fonts 항해). Console 계약의 리터럴을 여기서 선언한다. */
const DESKTOP_SHELL_CAPABILITIES = [CONSOLE_SIDEBAR_CAPABILITY, "local-fonts", CONSOLE_DIRECTORY_CAPABILITY, CONSOLE_ROSTER_CAPABILITY, CONSOLE_ROSTER_SEAMLESS_CAPABILITY, CONSOLE_UNIFIED_SIDEBAR_CAPABILITY, DESKTOP_BROWSER_SURFACE_CAPABILITY, DESKTOP_BROWSER_VIEWER_CAPABILITY, DESKTOP_BROWSER_REMOTE_CONTROL_CAPABILITY, ...(process.platform === "win32" ? [CONSOLE_WSL_CAPABILITY] : [])];
const DESKTOP_BROWSER_CHROME_PROFILES = "Fleet.chromeProfiles";
const DESKTOP_BROWSER_IMPORT_COOKIES = "Fleet.importChromeCookies";
/** 세션 파티션 이름은 콘솔이 짓는다 — 뷰와 같은 모양만 받아 임의 세션에 쿠키가 들어가지 않게 한다. */
const BROWSER_PARTITION = /^fleet-browser-[A-Za-z0-9._:-]{1,64}$/u;
/**
 * 영속 브라우저 프로필의 세션. Console 전역 브라우저의 모든 스페이스(디폴트와 사령관들)가
 * 같은 로그인을 함께 쓴다. 임시 모드도 Console 이 보낸 단일 partition 을 공유한다.
 *
 * 콘솔은 **id 만** 보내고 경로는 여기서 만든다 — 임의 경로가 셸로 흘러들 길을 두지 않는다.
 * macOS·Linux 에서 이 경로는 userData 안이어야 한다. 네트워크 서비스 샌드박스가 그 밖에는
 * 쿠키 저장소를 만들지 못한다. Windows 만 Roaming 을 피하려고 Fleet 루트를 쓴다.
 */
const browserProfileSessions = new Map<string, Session>();
function useBrowserSession(target: Session): Session {
  installRequestGuard(target);
  // 워커 fetch는 session.setUserAgent를 따르지 않는다. 요청에 실린 UA에서 셸 표기만 뺀다.
  setRequestGuardStripShellUserAgent(target, true);
  return target;
}
function browserProfileSession(profile: string): Session {
  if (!DESKTOP_BROWSER_PROFILE_ID.test(profile)) throw new Error("browser_profile_invalid");
  const cached = browserProfileSessions.get(profile);
  if (cached) return cached;
  const directory = path.join(resolveBrowserProfileRoot(app.getPath("userData"), app.isPackaged), profile);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const created = useBrowserSession(session.fromPath(directory));
  browserProfileSessions.set(profile, created);
  return created;
}

/** 이번 실행에서 이미 열린 영속 프로필만. 임시 파티션은 이 맵에 없다. */
function openProfileCookieJars(): ProfileCookieJar[] {
  return [...browserProfileSessions.values()].map((target) => ({
    // Electron 43.1.0의 Cookie와 cookies.get 문서에는 파티션 키(CHIPS) 필드가 없다. get이 파티션 쿠키를 돌려주는지는 확인하지 못함.
    get: async () => (await target.cookies.get({})).map((cookie): ProfileCookieRecord => ({
      name: cookie.name,
      value: cookie.value,
      ...(cookie.domain !== undefined ? { domain: cookie.domain } : {}),
      ...(cookie.hostOnly !== undefined ? { hostOnly: cookie.hostOnly } : {}),
      ...(cookie.path !== undefined ? { path: cookie.path } : {}),
      ...(cookie.secure !== undefined ? { secure: cookie.secure } : {}),
      ...(cookie.httpOnly !== undefined ? { httpOnly: cookie.httpOnly } : {}),
      ...(cookie.session !== undefined ? { session: cookie.session } : {}),
      sameSite: cookie.sameSite,
    })),
    set: (details) => target.cookies.set(details),
    flush: () => target.cookies.flushStore(),
  }));
}
/** 쿠키가 들어갈 자리 — 전역 브라우저의 영속 프로필 또는 임시 파티션. Console 창의 쿠키 저장소는 받지 않는다. */
function browserTargetSession(params: Record<string, unknown>): { readonly session: Session; readonly label: string } | null {
  const profile = typeof params.browserProfile === "string" ? params.browserProfile : null;
  if (profile !== null) return DESKTOP_BROWSER_PROFILE_ID.test(profile) ? { session: browserProfileSession(profile), label: `profile ${profile}` } : null;
  const partition = typeof params.partition === "string" && BROWSER_PARTITION.test(params.partition) ? params.partition : null;
  if (partition === null) return null;
  const partitioned = useBrowserSession(session.fromPartition(partition));
  return { session: partitioned, label: partition };
}
const sourceDirectory = path.dirname(fileURLToPath(import.meta.url));
const isPackaged = app.isPackaged;
const ownScreenMode = isOwnScreenMode(process.argv);
const desktopResources = resolveDesktopResourcePaths(isPackaged);

// 특권 앱 스킴 등록은 반드시 app.whenReady() 전에 호출해야 한다.
registerDesktopAppScheme(protocol);

applyDesktopIdentity(app);
if (!isPackaged) app.setPath("userData", resolveDesktopUserDataDirectory(app.getPath("userData"), desktopResources.serviceRoot, false));
if (isPackaged) app.setAsDefaultProtocolClient(FLEET_PROTOCOL);
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else void boot().catch((error: unknown) => {
  if (error instanceof Error && error.message === "console_lock_recover_declined") {
    app.exit(1);
    return;
  }
  if (isConsoleConflict(error)) {
    return showConsoleConflictAndQuit(error, { showMessageBox: (options) => dialog.showMessageBox(options), quit: () => app.quit(), logDirectory: readBootLogDirectory() });
  }
  // 실제 원인(cause 체인·자식 프로세스 stderr 포함)을 로그 파일에 남긴다 — Finder/트레이 실행 시 stderr는
  // 어디에도 보이지 않으므로, 이 파일 로그가 개발 진단과 퍼블리싱된 앱의 사용자 이슈 수집의 SSoT다.
  logBootFailure(error);
  process.stderr.write(`Fleet Console bootstrap failed: ${describeError(error)}\n`);
  // 로그만 남기고 조용히 사라지면 Finder로 연 사용자에게는 앱이 그냥 뜨지 않은 것이다.
  showBootFailureAndExit(error, {
    showErrorBox: (title, content) => dialog.showErrorBox(title, content),
    exit: (code) => app.exit(code),
    logDirectory: readBootLogDirectory(),
  });
});

const trayHolder: { current: Tray | null } = { current: null };
let bootLogger: DesktopLogger | null = null;

// macOS는 앱이 준비되기 전에도 open-url을 던진다. boot()가 끝나기 전에 도착한 링크를 잃지
// 않도록 여기서 먼저 받아 두고, 배관이 서면 그때 흘려보낸다.
const pendingAccessLinks: string[] = [];
let deliverAccessLink: ((link: string) => void) | null = null;

function receiveAccessLink(link: string | null): void {
  if (link === null) return;
  if (deliverAccessLink) {
    deliverAccessLink(link);
    return;
  }
  const existingIdx = pendingAccessLinks.indexOf(link);
  if (existingIdx !== -1) {
    pendingAccessLinks.splice(existingIdx, 1);
    pendingAccessLinks.push(link);
    return;
  }
  let dropped = 0;
  while (pendingAccessLinks.length >= MAX_PENDING_EXTERNAL_LINKS) {
    pendingAccessLinks.shift();
    dropped += 1;
  }
  pendingAccessLinks.push(link);
  if (dropped > 0) {
    bootLogger?.info(`pre-boot access link queue overflow: dropped=${dropped}`);
  }
}

app.on("open-url", (event, url) => {
  event.preventDefault();
  receiveAccessLink(isFleetProtocolLink(url) ? url : null);
});
app.on("second-instance", (_event, argv) => receiveAccessLink(findAccessLinkArgument(argv)));

async function boot(): Promise<void> {
  await app.whenReady();
  applyDesktopDockIcon(app, desktopResources.iconPath);
  const runtimePaths = resolveRuntimePaths(os.homedir());
  const environment = await createHydratedDesktopEnvironment(app.getPath("userData"), app.getVersion(), desktopResources.serviceRoot, isPackaged);
  const logger = createDesktopLogger(path.join(app.getPath("userData"), "logs"));
  bootLogger = logger;
  // 세션이나 히스토리 저장이 대상 디렉터리를 만들기 전에 옮긴다. 실패해도 앱은 띄운다.
  // 그 실행에서 대상이 비어 있는 동안만 다음 실행이 다시 시도한다. 대상에 파일이 생기면 occupied로 건너뛰고 원본은 남는다.
  try {
    const browserProfileMigration = migrateLegacyBrowserProfileRoot({
      targetRoot: resolveBrowserProfileRoot(app.getPath("userData"), app.isPackaged),
      legacyRoot: resolveLegacyBrowserProfileRoot(),
      isPackaged,
    });
    if (browserProfileMigration === "moved") logger.info("moved legacy browser profiles under userData so cookie storage is inside the network sandbox");
    else if (browserProfileMigration === "occupied") logger.info("left legacy browser profiles in place because the userData profile directory already has content");
  } catch (error) {
    logger.warn?.(`browser profile migration failed: ${describeError(error)}`);
  }
  if (ownScreenMode) {
    migrateLegacyDeviceStorage({ userDataDir: app.getPath("userData"), consoleLockPath: path.join(environment.consoleDir, "console.lock"), log: (message) => logger.info(message) });
  }
  const releases = createReleaseChecker();
  let pushRuntimeProgress: RuntimeProgress | null = null;
  const initialServiceVersion = readInstalledVersion(isPackaged ? runtimePaths.latest : desktopResources.serviceRoot) ?? "";
  const supervisor = new SidecarSupervisor({
    ...(isPackaged
      ? { resolveRuntime: () => resolvePackagedRuntime(runtimePaths, releases, (state, detail, progress) => pushRuntimeProgress?.(state, detail, progress) ?? Promise.resolve(), logger) }
      : { nodePath: desktopResources.nodePath, cliPath: desktopResources.cliPath, serviceRoot: desktopResources.serviceRoot }),
    env: environment.serviceEnv,
    lockFile: path.join(environment.consoleDir, "console.lock"),
    ownerId: environment.ownerId,
    legacyLockCleanup: isPackaged,
    serviceVersion: initialServiceVersion,
    // The Console section is composed further down; the manager only learns that its Console ended.
    onUnexpectedExit: () => homeConsoleExited(),
    log: logger,
  });
  let homeConsoleExited: () => void = () => {};
  let window: DesktopShellWindow | null = null;
  let startupEntry: WebContentsView | null = null;
  const dismissStartupEntry = (): void => {
    const view = startupEntry;
    startupEntry = null;
    pushRuntimeProgress = null;
    if (!view) return;
    try { window?.stack.removeVeil(view); } catch { /* 창이 먼저 닫혔다. */ }
    try { view.webContents.close(); } catch { /* 이미 닫힌 렌더러. */ }
    try { window?.consoleContents.focus(); } catch { /* 닫힌 창. */ }
  };
  let policy: ReturnType<typeof applyWindowPolicy> | null = null;
  let cancelComputerCapture: (() => void) | null = null;
  let localConsoleOrigin: string | null = null;
  // 창이 지금 보고 있는 콘솔. 셸 갱신 상태는 이 주소에 게시하고 명령도 이 주소에서 듣는다 —
  // 원격 콘솔을 보고 있어도 이 앱은 이 기계의 앱이므로, 그 화면에서도 같은 줄이 서야 한다.
  let servingConsoleOrigin: string | null = null;
  // 원격 콘솔은 자체서명 인증서 뒤에서 세션을 요구한다. Node의 fetch는 둘 다 갖지 못하므로 그 origin으로 가는
  // 메인 프로세스 요청은 인증서 핀과 세션 쿠키를 갖춘 세션을 타야 한다 — 다만 창의 것이어서는 안 된다(shell-network.ts).
  const consoleSession = session.defaultSession;
  // 이름 앞에 `persist:`를 두지 않아 메모리에만 산다 — 베껴 온 자격이 디스크에 두 번째 사본으로 남지 않는다.
  const shellSession = session.fromPartition("fleet-shell");
  // 형제 포트 쿠키를 요청과 응답 양쪽에서 뺀다. 브라우저 뷰가 나중에 표시를 얹어도 이 필터는 남는다.
  installRequestGuard(consoleSession);
  installRequestGuard(shellSession);
  const shellNetwork = createShellNetwork({
    windowSession: consoleSession,
    shellSession,
    isRemote: isRemoteConsoleOrigin,
    log: (message) => logger.error(message),
  });
  const remotePins = shellNetwork.pins;
  const consoleFetch = shellNetwork.fetch;
  const browserPlatform: DesktopBrowserPlatform | undefined = process.platform === "darwin" || process.platform === "win32" || process.platform === "linux" ? process.platform : undefined;
  const browserHostLabel = (): string => os.hostname().replace(/\.local$/iu, "").replace(/[\u0000-\u001f\u007f]/gu, "").trim().slice(0, 200);
  const computerUseHelper = computerUseHelperConfiguration(environment.serviceEnv, !isPackaged);
  const computerUseHost = browserPlatform ? createComputerUseHost({
    platform: browserPlatform, hostLabel: browserHostLabel, helper: computerUseHelper, log: (message) => logger.info(message),
  }) : null;
  const managedCaptureOrigin = (): string | null => {
    const origin = policy?.currentConsoleOrigin();
    return origin && computerUseHost?.managesOrigin(origin) ? origin : null;
  };
  let overlayRefresher: TitleBarOverlayRefresher | null = null;
  /**
   * 줌·모니터가 바뀌면 네이티브 크롬의 기하를 다시 맞춘다. Windows는 캡션 버튼 스트립의
   * 높이를, macOS는 신호등의 세로 자리를 — 둘 다 페이지 줌을 스스로 따라가지 못한다.
   * 한 창에서 둘 중 하나만 산다.
   */
  // 맨 위 줄 높이 — Console 이 테마 스냅샷의 chrome.band 로 알린다(대화 중심 화면의 52px). 신호등은 그 줄 가운데에 선다.
  let chromeBand: number | undefined;
  const placeTrafficLights = (): void => {
    if (process.platform !== "darwin" || !window || window.isDestroyed()) return;
    // 넘겨주기 중에는 창이 아직 진입 화면 배율이다 — 곧 적용될 저장 줌 자리에 미리 세워, 진입 마크가 Console 배율의
    // 맨 위 줄에 내려앉는 순간부터 Console 적재 뒤까지 신호등이 한 자리에 머문다.
    const pendingZoomLevel = controls.pendingZoomLevel();
    const zoomFactor = pendingZoomLevel === null ? window.consoleContents.getZoomFactor() : zoomFactorForLevel(pendingZoomLevel);
    window.setWindowButtonPosition(trafficLightPosition(zoomFactor, chromeBand));
  };
  const refreshNativeChrome = (): void => {
    overlayRefresher?.refresh();
    placeTrafficLights();
  };
  const entryLanguage = app.getLocale().toLowerCase().startsWith("ko") ? "ko" : "en";
  const retryAfterLockRecover = async (error: unknown, retry: () => Promise<string>): Promise<string> => {
    const options = describeConsoleLockRecoverDialog(error, readBootLogDirectory(), entryLanguage);
    if (!options) throw error;
    const choice = await dialog.showMessageBox(options);
    if (choice.response !== 0) throw new Error("console_lock_recover_declined");
    const lockFile = path.join(environment.consoleDir, "console.lock");
    const result = await recoverConsoleLockSlot(lockFile, environment.dataDir);
    if (result.kind === "refused") {
      await dialog.showMessageBox(describeConsoleLockRecoverRefusedDialog(result, entryLanguage, lockFile));
      throw new Error("console_lock_recover_declined");
    }
    logger.info(`cleared a stuck Console lock (${result.kind}) and is starting again`);
    return retry();
  };
  const startHomeConsole = (report?: Parameters<SidecarSupervisor["startOrAdopt"]>[0]): Promise<string> => (
    supervisor.startOrAdopt(report).catch((error: unknown) => retryAfterLockRecover(error, () => supervisor.startOrAdopt(report)))
  );
  /**
   * 호스트를 갈아타는 동안 옛 화면을 붙잡아 두는 판. 진입 화면·종료 인사처럼 수동적인 로컬 뷰다 — 어디로도
   * 항해하지 않고 창도 열지 않으며, 원격 콘솔의 렌더러와는 아무것도 나누지 않는다.
   */
  const switchHold = createSwitchHold({
    shell: () => window,
    createView: () => {
      const view = new WebContentsView({
        webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, backgroundThrottling: false },
      });
      // 판은 Console 위에 합성된다 — 옛 화면 한 장이 차기 전에는 아래가 그대로 비친다.
      view.setBackgroundColor("#00000000");
      view.webContents.on("will-navigate", (event) => event.preventDefault());
      view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      return view;
    },
    pagePath: desktopResources.switchPagePath,
    lang: entryLanguage,
    scheme: () => entryPalette?.scheme ?? "dark",
    band: () => (chromeBand ?? CONVERSATION_TOP_ROW) * (window && !window.isDestroyed() ? window.consoleContents.getZoomFactor() : 1),
    log: (message) => logger.info(message),
  });
  /**
   * 사용자 테마는 Windows 제목 표시줄만의 일이 아니다 — 진입 화면·종료 인사·창 바탕도 따른다. 그래서
   * 구독은 모든 플랫폼에서 열고, 제목 표시줄 적용만 Windows 리프레셔(다른 OS에선 null)가 맡는다.
   */
  const themeMemory = createThemeMemory(path.join(app.getPath("userData"), "desktop-theme.json"));
  const rememberedTheme = themeMemory.load();
  let companionOverlay: DesktopTitleBarOverlay = rememberedTheme?.titleBarOverlay ?? INITIAL_WINDOWS_TITLE_BAR_OVERLAY;
  let companionOverlayRefresher: TitleBarOverlayRefresher | null = null;
  chromeBand = rememberedTheme?.chrome?.band;
  let entryPalette: EntryPalette | undefined = rememberedTheme?.entry;
  /** 브라우저 표면이 서면 채운다 — 테마가 바뀌면 열려 있는 크롬 문서를 새 색으로 다시 칠한다. */
  let browserRetheme: (() => void) | null = null;
  let themeOrigin: string | null = null;
  const themeSynchronizer = createDesktopThemeSynchronizer({
    fetch: consoleFetch,
    applyTheme: (snapshot) => {
      // 이 필드를 싣지 않는 Console이면 무엇을 칠할지 모른다 — 창과 종료 인사 모두 기본 판으로 돌아간다.
      const prevEntry = entryPalette;
      entryPalette = snapshot.entry;
      if (JSON.stringify(prevEntry) !== JSON.stringify(entryPalette)) browserRetheme?.();
      const nextCompanionOverlay = opaqueTitleBarOverlay(snapshot);
      if (
        companionOverlay.color !== nextCompanionOverlay.color
        || companionOverlay.symbolColor !== nextCompanionOverlay.symbolColor
        || companionOverlay.height !== nextCompanionOverlay.height
      ) {
        companionOverlay = nextCompanionOverlay;
        companionOverlayRefresher?.applyOverlay(companionOverlay);
      }
      if (snapshot.entry && themeOrigin !== null && themeOrigin === localConsoleOrigin) themeMemory.save(snapshot);
      if (!window || window.isDestroyed()) return;
      const canvas = snapshot.entry?.canvas ?? CANVAS_FAR_BACKGROUND_COLOR;
      window.base.setBackgroundColor(canvas);
      window.consoleView.setBackgroundColor(canvas);
      // 판이 옛 화면을 쥐고 있는 동안 타이틀바·신호등은 그 화면에 맞춰 둔다 — 판이 흐려지는 순간 같이 바뀐다.
      switchHold.atReveal(() => {
        if (!window || window.isDestroyed()) return;
        // 리프레셔가 현재 모니터 배율 보정을 소유한다 — 창이 아직 없으면 적용할 곳도 없다.
        overlayRefresher?.applyOverlay(snapshot.titleBarOverlay);
        if (chromeBand !== snapshot.chrome?.band) {
          chromeBand = snapshot.chrome?.band;
          refreshNativeChrome();
        }
      });
    },
  });
  const synchronizeThemeAt = async (origin: string): Promise<void> => {
    themeOrigin = origin;
    await themeSynchronizer.start(origin);
  };
  /**
   * 테마 오버레이와 달리 이 구독은 플랫폼을 가리지 않는다 — 콘솔이 스스로 갈아 끼울 수 없는
   * 설치 레이아웃은 어느 OS에서나 셸이 수행해야 한다. updates는 아래에서 만들어지므로
   * 여기서는 그때 채워질 자리만 잡는다.
   */
  let applyDelegatedUpdate: ((version: string) => void) | null = null;
  const supervisedConsoleUpdates = createSupervisedConsoleUpdateSubscription(createDesktopUpdateSynchronizer({
    fetch: consoleFetch,
    applyUpdate: (version) => applyDelegatedUpdate?.(version),
  }));
  /**
   * 이 구독은 **이 셸이 감독하는 설치본**에 대한 것이다. 그래서 창이 어느 콘솔을 보든 집 콘솔에 붙어 있다.
   * 원격에서 집 콘솔의 업데이트를 누르는 사람은 이 창 앞에 없다. 창이 남의 콘솔을 보고 있어도
   * 그 요청은 수행돼야 한다. 반대로 창이 서 있는 남의 콘솔의 요청은 듣지 않는다. 그 요청에
   * 이쪽 앱이 재시작되면 정작 그 호스트는 갱신되지 않는다.
   */
  const followSupervisedConsoleUpdates = (): Promise<void> => supervisedConsoleUpdates.follow(localConsoleOrigin);
  /**
   * 셸 자신의 갱신 명령은 반대다 — 창이 어느 콘솔을 보고 있든 그 화면의 사용자가 이 기계의 앱을
   * 갱신하려는 것이므로, 원격 콘솔에서도 듣는다. 수행 대상은 언제나 이 앱 하나뿐이다.
   */
  let shellUpdater: ShellUpdater | null = null;
  const publishShellUpdate = createShellUpdatePublisher({
    fetch: consoleFetch,
    origin: () => servingConsoleOrigin,
    log: (message) => logger.error(message),
  });
  const shellUpdateCommands = createShellUpdateCommandSynchronizer({
    fetch: consoleFetch,
    perform: (command) => {
      if (command === "check") void shellUpdater?.check();
      else if (command === "download") void shellUpdater?.download();
      else void shellUpdater?.restart();
    },
  });
  const subscribeShellUpdates = async (origin: string): Promise<void> => {
    servingConsoleOrigin = origin;
    await shellUpdateCommands.start(origin);
    // 새로 붙은 화면은 이 셸이 이미 아는 상태를 모른다 — 지금 값을 한 번 게시해 두 자리를 맞춘다.
    if (shellUpdater) publishShellUpdate(shellUpdater.snapshot());
  };
  /**
   * 창 조작 명령 — 콘솔이 이 창의 네이티브 전체화면을 켜고 끈다. 셸 갱신 명령처럼 창이 보고 있는
   * 콘솔에서 듣는다. 전체화면 진입·이탈은 OS가 이미 사용자에게 내준 조작이라 별도 확인을 두지 않는다.
   */
  let consoleFullscreen: FullscreenController | null = null;
  let browserViewer: ReturnType<typeof createRemoteBrowserViewer> | null = null;
  let selectBrowserSpace: ((spaceId: string) => void) | null = null;
  const windowCommands = createDesktopWindowCommandSynchronizer({
    fetch: consoleFetch,
    perform: (command, spaceId) => {
      if (command === "request-accessibility-permission") {
        // 관리 중인 홈·WSL 콘솔에서 온 활성 창 명령만 이 기기의 권한을 요청할 수 있다.
        if (windowCommandOrigin !== null && managedCaptureOrigin() === windowCommandOrigin) requestAccessibilityPermission((message) => logger.info(message));
        else logger.info("computer capture accessibility request ignored: unmanaged or inactive console");
        return;
      }
      if (command === "open-screen-recording-settings") {
        // 화면 기록 설정만 연다. OS 권한 안내를 띄우지 않고, 원격 콘솔을 보고 있는 창은 이 기계의 설정을 열지 않는다.
        if (windowCommandOrigin !== null && managedCaptureOrigin() === windowCommandOrigin) openScreenRecordingSettings((message) => logger.info(message));
        else logger.info("computer capture screen recording settings ignored: unmanaged or inactive console");
        return;
      }
      // 막 적재된 화면이 첫 목록을 칠했다 — 붙잡아 둔 옛 화면을 걷는다. 이 스트림이 듣는 콘솔의 알림만 온다.
      if (command === "console-ready") {
        if (windowCommandOrigin !== null) switchHold.ready(windowCommandOrigin);
        return;
      }
      // 이 Desktop 이 관리하지 않는 Console 화면에서 사람이 브라우저 단추를 눌렀다 — 보기 전용 셸을 열거나 닫는다. 관리 Console 을 보는 동안에는 아무 일도 없다.
      if (command === "toggle-browser-viewer") { if (!ownScreenMode) browserViewer?.toggle(); return; }
      if (command === "select-browser-space") {
        if (spaceId) selectBrowserSpace?.(spaceId);
        return;
      }
      consoleFullscreen?.perform(command);
    },
  });
  /** 창 명령을 듣고 있는 콘솔. */
  let windowCommandOrigin: string | null = null;
  /**
   * 넘겨주기 안에서는 같은 콘솔이면 다시 열지 않는다. 이 채널은 명령을 걸어 두지 않으므로, 적재 전에 열어 둔
   * 스트림을 적재 뒤에 다시 열면 그 틈에 도착한 ready를 잃는다. 기동·갱신 뒤 재연결(`restart`)은 예전처럼 다시 연다 —
   * 그사이 콘솔이 이 채널을 새로 갖게 됐을 수 있다.
   */
  const listenWindowCommands = async (origin: string, restart = false): Promise<void> => {
    if (!restart && windowCommandOrigin === origin) return;
    windowCommandOrigin = origin;
    await windowCommands.start(origin);
  };
  /**
   * Objective 브라우저의 네이티브 뷰. 창이 어느 콘솔에 있든 그 콘솔의 탭을 이 창에 그린다 — 원격 콘솔로 건너가면
   * 그 콘솔의 에이전트가 이 기계의 Chromium 을 움직인다. 브라우저는 Desktop 앱의 기능이고 원격에서도 같은 경험이어야
   * 한다는 제품 결정이다. 뷰는 세션 파티션에 격리되어 이 앱의 쿠키·로그인과 섞이지 않는다.
   */
  const browserHistoryStorage = createBrowserHistoryStorage(resolveBrowserProfileRoot(app.getPath("userData"), app.isPackaged));
  /**
   * 비밀번호 금고는 프로필이 아니라 Desktop 하나가 통째로 소유한다 — 모든 스페이스가 공유하고
   * 임시 세션에서도 같은 금고를 읽고 쓴다. 디스크에는 암호문과 메타데이터만 남는다.
   */
  const execFileAsync = promisify(execFile);
  interface MacLocalAuthAddon {
    canAuthenticate(): boolean;
    authenticate(reason: string): Promise<void>;
  }
  const macLocalAuth: MacLocalAuthAddon | null = (() => {
    if (process.platform !== "darwin") return null;
    const req = createRequire(import.meta.url);
    const here = path.dirname(fileURLToPath(import.meta.url));
    for (const candidate of [
      path.join(here, "mac-local-auth.node"),
      path.join(here.replace(/app\.asar([\\/])/u, "app.asar.unpacked$1"), "mac-local-auth.node"),
    ]) {
      try {
        if (fs.existsSync(candidate)) return req(candidate) as MacLocalAuthAddon;
      } catch {
        /* 다음 경로 확인 */
      }
    }
    return null;
  })();
  const browserPasswordVault = createBrowserPasswordVault({
    root: app.getPath("userData"),
    safeStorage,
    systemPreferences,
    clipboard,
    osAuth: {
      canPrompt: () => {
        if (process.platform === "darwin") return macLocalAuth?.canAuthenticate() === true;
        return process.platform === "win32";
      },
      prompt: async (reason) => {
        if (process.platform === "darwin") {
          if (!macLocalAuth) throw new Error("os_auth_unavailable");
          await macLocalAuth.authenticate(reason);
          return;
        }
        if (process.platform === "win32") {
          const { stdout } = await execFileAsync(
            "powershell.exe",
            [
              "-NoProfile",
              "-NonInteractive",
              "-Command",
              "$null = [Windows.Security.Credentials.UI.UserConsentVerifier, Windows.Security.Credentials.UI, ContentType=WindowsRuntime]; $avail = [Windows.Security.Credentials.UI.UserConsentVerifier]::CheckAvailabilityAsync().GetAwaiter().GetResult(); if ($avail -ne 'Available') { Write-Output 'unavailable'; exit 2 }; $res = [Windows.Security.Credentials.UI.UserConsentVerifier]::RequestVerificationAsync($env:FLEET_OS_AUTH_REASON).GetAwaiter().GetResult(); Write-Output $res; if ($res -eq 'Verified') { exit 0 } elseif ($res -eq 'Canceled') { exit 3 } else { exit 4 }",
            ],
            { timeout: 120_000, windowsHide: true, env: { ...process.env, FLEET_OS_AUTH_REASON: reason } },
          );
          if (!String(stdout).includes("Verified")) throw new Error(String(stdout).trim() || "os_auth_failed");
        }
      },
    },
  });
  // 비밀번호 자동완성·저장 제안 — 크롬 카드 동작을 받으면 금고로만 잇고 Console 으로는 보내지 않는다.
  // 카드 표시는 act 가 돌려주는 최신 SurfaceControl 로 붙인다(스냅샷 경로가 아니라 동작 경로에서만 손에 닿는다).
  // act 가 돌려주는 최신 SurfaceControl 로 카드 표시를 붙인다. onPrompt 가 act 보다 먼저 오면
  // 다음 act 에서 붙인다 — surfaceControl 이 null 인 동안 카드를 버리지 않는다.
  const applyPasswordPrompt = (control: SurfaceControl, prompt: PasswordPrompt | null): void => {
    if (prompt === null) {
      const overlay = control.ui().overlay;
      if (overlay && (overlay.kind === "password-prompt" || overlay.kind === "password-picker")) control.patch({ overlay: null, suggestions: [] });
      return;
    }
    if (prompt.kind === "save-prompt") {
      control.patch({ overlay: { kind: "password-prompt", origin: prompt.origin, username: prompt.username, password: prompt.password, mode: prompt.mode }, suggestions: [] });
    } else {
      control.patch({ overlay: { kind: "password-picker", origin: prompt.origin, usernames: [...prompt.usernames], origins: [...prompt.origins] }, suggestions: [] });
    }
  };
  const showPendingPasswordPrompt = (control: SurfaceControl): void => {
    const pending = browserPasswordAgent.prompt();
    if (!pending) return;
    const overlay = control.ui().overlay;
    if (overlay && (overlay.kind === "password-prompt" || overlay.kind === "password-picker")) return;
    applyPasswordPrompt(control, pending);
  };
  let surfaceControl: SurfaceControl | null = null;
  const remoteShell = createBrowserRemoteShell();
  const watchedPermissionSessions = new WeakSet<Session>();
  const watchPermissions = (target: Session): void => {
    if (watchedPermissionSessions.has(target)) return;
    watchedPermissionSessions.add(target);
    target.setPermissionRequestHandler((webContents, permission, callback, details) => {
      // 원격 시청자가 없을 때는 로컬 Fleet Browser 기본 권한 동작을 유지해 120초 대기·거절을 막는다.
      if (!remoteShell.isWatched(webContents.id)) {
        callback(true);
        return;
      }
      const rawMedia = (details as { mediaTypes?: unknown }).mediaTypes;
      const mediaTypes = Array.isArray(rawMedia) ? rawMedia.filter((item): item is "video" | "audio" => item === "video" || item === "audio") : undefined;
      let requestOrigin = "";
      const requestingUrl = (details as { requestingUrl?: unknown }).requestingUrl;
      if (typeof requestingUrl === "string") { try { requestOrigin = new URL(requestingUrl).origin; } catch { requestOrigin = ""; } }
      remoteShell.requestPermission({ webContentsId: webContents.id, permission, origin: requestOrigin, ...(mediaTypes && mediaTypes.length > 0 ? { mediaTypes } : {}), callback });
    });
  };
  let ownScreenPasswordPromptHook: ((prompt: PasswordPrompt | null) => void) | null = null;
  const browserPasswordAgent = createBrowserPasswordPageAgent({
    vault: browserPasswordVault,
    onPrompt: (prompt) => {
      // 평문 없이 원격 시청자에게도 릴레이한다. 이 기계의 카드는 관리 표면에서만 띄운다.
      remoteShell.notePassword(prompt);
      ownScreenPasswordPromptHook?.(prompt);
      const control = surfaceControl;
      if (!control || browserSurface.viewing()) return;
      applyPasswordPrompt(control, prompt);
    },
    log: (message) => logger.info(message),
  });
  /**
   * 브라우저 표면(칸·독립 창)과 그 크롬. 크롬 문서는 셸의 정적 자산이고 Console 의 문서·렌더러를 거치지 않는다 — 사람의 동작은 Console 의 기존 REST 로 돌아가고,
   * 상태는 스냅샷으로 온다. 문서는 sandbox·Node 없음이고 사전 로드 스크립트도 없다 — 주입 프로그램만 main 이 넣는다.
   */
  // 줌·창·브라우저 탭 표시줄 모양이 한 파일에 남는다. 브라우저 표면이 첫 모양을 여기서 읽으므로 표면보다 먼저 연다.
  const desktopState = createDesktopState(path.join(app.getPath("userData"), "desktop-state.json"));
  const chromeViewPreferences = { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, backgroundThrottling: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false, webviewTag: false, allowRunningInsecureContent: false } as const;
  let chromeProgram: string | null = null;
  // 분리 창의 캡션 띠와 표면의 주소줄이 같은 줌을 보게 한다 — 주소줄 띠는 이 줌에 비례한다.
  const consoleZoomFactor = (): number => window && !window.isDestroyed() ? window.consoleContents.getZoomFactor() : 1;
  const browserActions = createBrowserActions({
    fetch: consoleFetch,
    origin: () => browserHost.shownOrigin(),
    headers: () => {
      const shown = browserHost.shownConnection();
      return shown ? managedBrowserHeaders(shown) : {};
    },
    lang: entryLanguage,
    openExternal: (url) => { void shell.openExternal(url); },
    log: (message) => logger.info(message),
  });
  const browserSurface = createBrowserSurface({
    main: () => window,
    // 크롬은 로컬 파일, 칸막이는 data: 문서만 싣고 둘 다 항해를 막는다. 콘솔로 요청하지 않으므로 쿠키 가드를 달지 않는다.
    createChromeView: () => new WebContentsView({ webPreferences: { ...chromeViewPreferences, partition: "fleet-browser-chrome" } }),
    createDividerView: () => new WebContentsView({ webPreferences: { ...chromeViewPreferences, partition: "fleet-browser-divider" } }),
    createWindow: () => {
      const base = new BaseWindow({
        ...consoleWindowChrome({ platform: process.platform, titleBarOverlay: companionOverlay, chromeBand: CONVERSATION_TOP_ROW }),
        show: false, width: 1000, height: 760, minWidth: 460, minHeight: 360, title: "Fleet Browser", frame: true, alwaysOnTop: false,
        movable: true, resizable: true, minimizable: true, maximizable: true, fullscreenable: true,
        ...(entryPalette ? { backgroundColor: entryPalette.canvas } : {}),
      });
      // 분리 창도 페이지 뷰를 담으므로 메인 셸과 같이 네이티브 모달이 창을 잠그지 못하게 한다.
      keepWindowEnabled(base);
      const refresher = process.platform === "win32" ? createTitleBarOverlayRefresher(base, { screen, initialOverlay: companionOverlay, getZoomFactor: consoleZoomFactor, inset: () => browserSurface.captionInset("window") }) : null;
      companionOverlayRefresher = refresher;
      const refreshChrome = () => {
        if (base.isDestroyed()) return;
        if (process.platform === "darwin") base.setWindowButtonPosition(trafficLightPosition(1, CONVERSATION_TOP_ROW));
        refresher?.refresh();
      };
      base.once("closed", () => { refresher?.stop(); if (companionOverlayRefresher === refresher) companionOverlayRefresher = null; });
      base.on("move", refreshChrome);
      base.on("resize", refreshChrome);
      refreshChrome();
      return base;
    },
    chromeDir: desktopResources.browserChromeDir,
    // 패키지된 앱은 한 번 읽어 두고, 개발 실행은 표면을 열 때마다 새로 읽는다(문서 프로그램을 바꾸고 다시 열어 확인할 수 있게).
    program: () => (isPackaged ? (chromeProgram ??= fs.readFileSync(path.join(desktopResources.browserChromeDir, "chrome.js"), "utf8")) : fs.readFileSync(path.join(desktopResources.browserChromeDir, "chrome.js"), "utf8")),
    colors: () => entryPalette ? { scheme: entryPalette.scheme, tokens: { ...(entryPalette.browser ?? {}) }, ...(entryPalette.fonts ? { fonts: { ...entryPalette.fonts } } : {}) } : null,
    lang: entryLanguage,
    platform: process.platform,
    zoom: consoleZoomFactor,
    stripPrefs: desktopState.browserStrip,
    scaleFactor: (base) => { try { return screen.getDisplayMatching(base.getBounds()).scaleFactor; } catch { return 1; } },
    // 동작의 주인은 지금 서 있는 표면의 주인이다. 보기 전용 셸의 표면이면 그 셸로 가고(Console 로 쓰기 요청을 보내는 관리 표면의 처리기를 타지 않는다),
    // 관리 세션의 표면이면 관리 처리기로 간다 — 보기 셸이 아직 닫히는 중이어도 관리 표면의 동작이 그쪽으로 새지 않는다.
    // 비밀번호 카드 동작은 Console 이 아니라 이 기계의 금고·채움기로만 간다(보기 전용 셸에는 페이지 뷰가 없어 버린다).
    act: (control, role, action) => {
      surfaceControl = control;
      if (action.action === "password-pick" || action.action === "password-save" || action.action === "password-dismiss" || action.action === "password-never") {
        if (browserSurface.viewing()) browserViewer?.act(control, role, action);
        else void browserPasswordAgent.chromeAction(action.action, action.action === "password-pick" ? action.username : undefined, action.action === "password-pick" ? action.origin : undefined);
        return;
      }
      if (!browserSurface.viewing() && !control.ui().busy && (action.action === "dialog-close" || (action.action === "overlay" && action.kind === null))) {
        if (browserPasswordAgent.cancelPrompt()) return;
      }
      // control 이 늦게 생겨 못 보여 준 카드가 있으면 붙인다.
      if (!browserSurface.viewing()) showPendingPasswordPrompt(control);
      if (browserSurface.viewing()) browserViewer?.act(control, role, action); else browserActions(control, role, action);
    },
    relay: (surface) => { if (browserSurface.viewing()) { if (surface.status === "closed") browserViewer?.closed(); } else browserHost.relaySurface(surface); },
    // 표면의 자리·모양이 바뀌면 캡션 띠의 높이도 다시 본다(Windows 만 — 다른 OS 에서는 리프레셔가 없다). 높이가 그대로면 아무 일도 하지 않는다.
    changed: () => { browserHost.places(); overlayRefresher?.refresh(); companionOverlayRefresher?.refresh(); },
    reducedMotion: () => systemPreferences.getAnimationSettings().prefersReducedMotion,
    log: (message) => logger.info(message),
  });
  selectBrowserSpace = (spaceId) => browserSurface.selectSpace(spaceId);
  browserRetheme = () => browserSurface.retheme();
  const pickRemoteUploadFiles = async ({ multiple }: { readonly multiple: boolean }): Promise<{
    readonly cancelled: boolean;
    readonly files?: readonly RemoteBrowserUploadFile[];
    readonly error?: string;
  }> => {
    const properties: ("openFile" | "multiSelections")[] = multiple ? ["openFile", "multiSelections"] : ["openFile"];
    const parent = window && !window.isDestroyed() ? window.base : null;
    const chosen = parent
      ? await withOwnModal(parent, () => dialog.showOpenDialog(parent, { properties }))
      : await dialog.showOpenDialog({ properties });
    if (chosen.canceled || chosen.filePaths.length === 0) return { cancelled: true };
    if (chosen.filePaths.length > REMOTE_FILE_CHOOSER_MAX_FILES) return { cancelled: true, error: "fileChooser.tooLarge" };
    const files: RemoteBrowserUploadFile[] = [];
    let total = 0;
    for (const filePath of chosen.filePaths) {
      const stat = await fs.promises.stat(filePath);
      if (!stat.isFile() || stat.size > REMOTE_FILE_CHOOSER_MAX_FILE_BYTES) return { cancelled: true, error: "fileChooser.tooLarge" };
      total += stat.size;
      if (total > REMOTE_FILE_CHOOSER_MAX_TOTAL_BYTES) return { cancelled: true, error: "fileChooser.tooLarge" };
      const bytes = await fs.promises.readFile(filePath);
      files.push({ name: path.basename(filePath), contentBase64: bytes.toString("base64") });
    }
    return { cancelled: false, files };
  };
  browserViewer = createRemoteBrowserViewer({
    display: browserSurface,
    fetch: consoleFetch,
    lang: entryLanguage,
    localAct: browserActions,
    viewerQuality: desktopState.browserViewer,
    openExternal: (url) => { void shell.openExternal(url); },
    pickFiles: pickRemoteUploadFiles,
    log: (message) => logger.info(message),
  });
  /**
   * 시청 프레임 한 장. 그림은 **페이지의 레이아웃 뷰포트**다 — 뷰 bounds 가 아니다. 화질 프로필은 이 시청 캡처
   * 한 곳에만 쓴다(로컬 표시·에이전트 스크린샷과 무관).
   *
   * 레이아웃이 뷰 자리와 같으면(네이티브) `capturePage` 가 가장 싸고 숨은 뷰에서도 렌더링을 강제한다. 다르면
   * (원격 맞춤·프리셋·에이전트 에뮬레이션) CDP 로 화면 뷰포트를 그대로 받는다 — `capturePage` 는 뷰 자리만 담는다.
   * CDP 에 clip 을 주지 않는다: clip 은 스크롤 위치에서 문서 좌표로 읽히고 라이브 뷰에 캡처용 에뮬레이션을 건다.
   * 어느 경로든 응답이 멎을 수 있으므로 시간을 제한한다.
   */
  const captureViewerFrame = async (view: WebContentsView, options: { readonly profile: ViewerCaptureProfile }): Promise<{ jpeg: Buffer; width: number; height: number; cssWidth?: number; cssHeight?: number } | null> => {
    const contents = view.webContents;
    if (contents.isDestroyed()) return null;
    const profile = options.profile;
    const bounded = async <T,>(work: Promise<T>, ms: number): Promise<T | null> => {
      try {
        return await Promise.race([work, new Promise<null>((resolve) => { setTimeout(() => resolve(null), ms); })]);
      } catch { return null; }
    };
    // 페이지의 실제 레이아웃 — 원격 맞춤·에뮬레이션이면 뷰 bounds 와 다르다. 프레임 CSS 메타와 원격 좌표의 기준이다.
    let cssWidth: number | null = null;
    let cssHeight: number | null = null;
    const metrics = await bounded(contents.debugger.sendCommand("Page.getLayoutMetrics", {}) as Promise<{ cssLayoutViewport?: { clientWidth?: unknown; clientHeight?: unknown } }>, 2_000);
    const metricWidth = Number(metrics?.cssLayoutViewport?.clientWidth);
    const metricHeight = Number(metrics?.cssLayoutViewport?.clientHeight);
    if (metricWidth >= 1 && metricWidth <= 10_000 && metricHeight >= 1 && metricHeight <= 10_000) { cssWidth = Math.round(metricWidth); cssHeight = Math.round(metricHeight); }
    /** 캡처 결과를 프로필 예산으로 줄이고 JPEG 로 만든다. CSS 메타는 그림이 아니라 레이아웃에서 온다. */
    const finish = (image: ReturnType<typeof nativeImage.createFromBuffer> | null): { jpeg: Buffer; width: number; height: number; cssWidth?: number; cssHeight?: number } | null => {
      if (!image || image.isEmpty()) return null;
      let sized = image;
      const size = sized.getSize();
      if (size.width > profile.maxWidth) sized = sized.resize({ width: profile.maxWidth, height: Math.max(1, Math.round(size.height * (profile.maxWidth / size.width))), quality: "good" });
      const scaled = sized.getSize();
      if (scaled.height > profile.maxHeight) sized = sized.resize({ height: profile.maxHeight, width: Math.max(1, Math.round(scaled.width * (profile.maxHeight / scaled.height))), quality: "good" });
      const jpeg = sized.toJPEG(profile.quality);
      if (jpeg.length === 0 || jpeg.length > DESKTOP_BROWSER_FRAME_MAX_BYTES) return null;
      const encoded = sized.getSize();
      return { jpeg, width: encoded.width, height: encoded.height, ...(cssWidth !== null && cssHeight !== null ? { cssWidth, cssHeight } : {}) };
    };
    const capturePage = () => bounded(contents.capturePage({ x: 0, y: 0, width: 0, height: 0 }, { stayHidden: false, stayAwake: true }), 3_000);
    const bounds = view.getBounds();
    const emulated = cssWidth !== null && cssHeight !== null
      && (Math.abs(bounds.width - cssWidth) > 1 || Math.abs(bounds.height - cssHeight) > 1);
    if (!emulated) {
      const framed = finish(await capturePage());
      if (framed) return framed;
    }
    // 화면 뷰포트 그대로 — clip 없이 받아 스크롤·라이브 에뮬레이션 부작용을 피한다.
    const shot = await bounded(contents.debugger.sendCommand("Page.captureScreenshot", { format: "jpeg", quality: profile.quality, optimizeForSpeed: true }) as Promise<{ data?: unknown }>, 3_000);
    if (typeof shot?.data === "string" && shot.data.length > 0) {
      const framed = finish(nativeImage.createFromBuffer(Buffer.from(shot.data, "base64")));
      if (framed) return framed;
    }
    // CDP 가 답하지 않으면 뷰 자리라도 보낸다 — CSS 메타는 레이아웃 값이므로 원격 좌표는 그대로 맞는다.
    if (emulated) return finish(await capturePage());
    return null;
  };
  let ownScreenBrowserDisplayFor: ((origin: string | null) => { readonly surface: ChromeSurfaceRef; readonly host: BrowserSurfaceHost } | null) | null = null;
  let ownScreenActiveManagedSurface: ChromeSurfaceRef | null = null;
  let ownScreenActiveManagedDisplay: BrowserSurfaceHost | null = null;
  const ownScreenTrackedViewOrigins = new Map<string, string>();
  let ownScreenViewOriginBindHook: ((viewId: string, origin: string) => void) | null = null;
  let ownScreenViewOriginUnbindHook: ((viewId: string, origin: string) => void) | null = null;
  const resolveActiveOwnScreenDisplay = (): BrowserSurfaceHost | null => {
    if (ownScreenActiveManagedDisplay) return ownScreenActiveManagedDisplay;
    const resolved = ownScreenBrowserDisplayFor?.(ownScreenManagedOriginHook?.() ?? null);
    if (resolved) {
      ownScreenActiveManagedSurface = resolved.surface;
      ownScreenActiveManagedDisplay = resolved.host;
    }
    return ownScreenActiveManagedDisplay;
  };
  let ownScreenManagedSurfaceApplyHook: ((
    surfaceRef: ChromeSurfaceRef,
    surface: Parameters<BrowserSurfaceHost["apply"]>[0],
    chrome: Parameters<BrowserSurfaceHost["apply"]>[1],
    origin: Parameters<BrowserSurfaceHost["apply"]>[2],
  ) => void) | null = null;
  let ownScreenManagedSurfaceConcealHook: ((surfaceRef: ChromeSurfaceRef) => void) | null = null;
  const activeBrowserDisplay: BrowserSurfaceHost & { conceal(): void } = ownScreenMode
    ? {
      apply: (surface, chrome, origin, viewOnly) => {
        const resolved = ownScreenBrowserDisplayFor?.(origin ?? null);
        if (!resolved) return;
        ownScreenActiveManagedSurface = resolved.surface;
        ownScreenActiveManagedDisplay = resolved.host;
        resolved.host.apply(surface, chrome, origin, viewOnly);
        ownScreenManagedSurfaceApplyHook?.(resolved.surface, surface, chrome, origin);
      },
      target: () => resolveActiveOwnScreenDisplay()?.target() ?? null,
      lastPage: () => resolveActiveOwnScreenDisplay()?.lastPage() ?? null,
      inputLocked: () => resolveActiveOwnScreenDisplay()?.inputLocked() ?? false,
      refresh: () => { resolveActiveOwnScreenDisplay()?.refresh(); },
      dispose: () => { resolveActiveOwnScreenDisplay()?.dispose(); },
      conceal: () => {
        const active = ownScreenActiveManagedSurface;
        ownScreenActiveManagedSurface = null;
        ownScreenActiveManagedDisplay = null;
        if (active) ownScreenManagedSurfaceConcealHook?.(active);
      },
    }
    : browserSurface;
  const browserHost = createManagedBrowserHost({
    display: activeBrowserDisplay,
    log: (message) => logger.error(message),
    createSession: (connection: ManagedBrowserConnection, surface: BrowserSurfaceHost) => createDesktopBrowserViews({
    shell: () => {
      if (!window || window.isDestroyed()) return null;
      const scale = (base: BaseWindow) => { try { return screen.getDisplayMatching(base.getBounds()).scaleFactor; } catch { return 1; } };
      return ownScreenMode ? createOwnScreenPageHost(window, scale) : createMainPageHost(window, scale);
    },
    consoleContents: () => window && !window.isDestroyed() ? window.consoleContents : null,
    surface,
    // 항해는 에이전트도 수행한다 — 페이지 적재가 Console의 입력 포커스를 가져가면 안 된다.
    // 사람이 뷰를 직접 클릭해 포커스를 옮기는 경로는 그대로 둔다.
    // 영속 프로필이면 그 프로필의 디스크 세션에, 아니면 Objective 의 메모리 파티션에 뷰를 연다.
    createView: (partition, profile, guest) => {
      // 팝업은 Chromium 이 opener 의 설정·세션으로 이미 만든 webContents 를 받는다 — 같은 세션이라 아래 세션 설정은 다시 걸어도 같다.
      const view = guest ? new WebContentsView({ webContents: guest }) : new WebContentsView({
        webPreferences: {
          ...(profile === null ? { partition } : { session: browserProfileSession(profile) }),
          focusOnNavigation: false, nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, backgroundThrottling: false,
        },
      });
      // 뷰 출처 표식보다 먼저. 파티션 세션은 이 생성에서 처음 생긴다. 프로필 세션도 여기서 같은 UA 로 다시 맞춘다.
      useBrowserSession(view.webContents.session);
      watchPermissions(view.webContents.session);
      return view;
    },
    product: () => `Chrome/${process.versions.chrome}`,
    // 셸의 표기를 뺀 일반 Chrome UA — 페이지가 Electron 앱 안에 있다고 알 이유가 없다. 요청 헤더도 같은 함수로 표기만 뺀다.
    userAgent: () => browserDocumentUserAgent(window && !window.isDestroyed() && !window.consoleContents.isDestroyed() ? window.consoleContents.getUserAgent() : app.userAgentFallback),
    auth: () => ({ token: connection.token, ownerId: connection.ownerId }),
    hostLabel: browserHostLabel,
    ...(browserPlatform ? { platform: browserPlatform } : {}),
    accessPath: connection.accessPath,
    captureViewerFrame,
    fetch: consoleFetch,
    log: (message) => logger.info(message),
    // 영속·임시 세션을 가리지 않고 모든 뷰에 붙는다 — 스페이스 공유 금고 하나로 자동완성·저장 판정을 한다.
    passwords: browserPasswordAgent,
    onView: (view, viewId) => {
      const contentsId = view.webContents.id;
      remoteShell.bindView(contentsId, viewId);
      ownScreenTrackedViewOrigins.set(viewId, connection.origin);
      ownScreenViewOriginBindHook?.(viewId, connection.origin);
      view.webContents.once("destroyed", () => {
        remoteShell.unbindView(contentsId);
        if (ownScreenTrackedViewOrigins.get(viewId) === connection.origin) {
          ownScreenTrackedViewOrigins.delete(viewId);
        }
        ownScreenViewOriginUnbindHook?.(viewId, connection.origin);
      });
    },
    onWatch: (viewId, watching) => remoteShell.setWatched(viewId, watching),
    relayExtras: () => remoteShell.relayExtras(),
    bindRelay: (flush) => remoteShell.setFlush(flush),
    /**
     * 창을 든 기계에서만 답할 수 있는 명령 — 이 기계의 Google Chrome 프로필과 그 쿠키. 뷰는 파티션에 격리되어
     * 있으므로 쿠키는 그 파티션의 세션에만 들어가고 창의 쿠키 저장소는 건드리지 않는다.
     */
    shellCommand: async (method, params) => {
      const handled = await remoteShell.command(method, params, browserPasswordAgent);
      if (handled.handled) return handled.result ?? {};
      if (method === DESKTOP_BROWSER_PASSWORDS) return browserPasswordVault.command(params);
      if (method === DESKTOP_BROWSER_CHROME_PROFILES) return chromeImportSources();
      if (method === DESKTOP_BROWSER_HISTORY) return browserHistoryStorage.command(params);
      if (method === DESKTOP_BROWSER_CHROME_HISTORY) {
        if (typeof params.profileId !== "string") throw new Error("chrome_profile_not_found");
        return { entries: readChromeHistory({ profileId: params.profileId, tempRoot: app.getPath("temp") }) };
      }
      if (method === DESKTOP_BROWSER_IMPORT_COOKIES) {
        const target = browserTargetSession(params);
        const profileId = typeof params.profileId === "string" ? params.profileId : null;
        if (!target || !profileId) throw new Error("chrome_import_invalid");
        const cookies = await readChromeCookies({ profileId, tempRoot: app.getPath("temp"), log: (message) => logger.info(message) });
        const jar = target.session.cookies;
        let imported = 0;
        for (const cookie of cookies) { try { await jar.set(toElectronCookie(cookie)); imported += 1; } catch { /* 이 쿠키는 못 넣는다 */ } }
        logger.info(`imported ${imported}/${cookies.length} cookies from Chrome profile ${profileId} into ${target.label}`);
        return { cookies: imported };
      }
      if (method === DESKTOP_BROWSER_CLEAR_PROFILE) {
        const profile = typeof params.browserProfile === "string" ? params.browserProfile : null;
        if (profile === null || !DESKTOP_BROWSER_PROFILE_ID.test(profile)) throw new Error("browser_profile_invalid");
        // 콘솔이 이 프로필의 뷰를 먼저 모두 닫고 부른다 — Windows 는 열려 있는 파일을 지우지 못한다.
        const target = browserProfileSession(profile);
        // 종료 때 만료를 붙여 남긴 세션 쿠키도 이 저장소에 있으므로 함께 지워진다.
        await target.clearStorageData();
        // 저장소 비우기는 HTTP 디스크 캐시와 컴파일된 스크립트 캐시를 남긴다 — 방문한 페이지의 본문과 주소가 거기 남는다.
        await target.clearCache();
        await target.clearCodeCaches({});
        browserHistoryStorage.clear(profile);
        logger.info(`cleared browser profile ${profile}`);
        return { cleared: true };
      }
      throw new Error("desktop_shell_unsupported");
    },
    // 크기 한도는 browser-views 가 디코드 전에 검사했다. 여기서는 필요한 사본만 만든다 — 전체면 자르지 않고, 같은 크기면
    // 늘이지 않고, 표면 밖이 없으면 캔버스를 만들지 않는다. 표면 밖 여백은 불투명 흰색이다.
    composeCapture: (png, { crop, place, size, format, quality }) => {
      let image = nativeImage.createFromBuffer(png);
      if (image.isEmpty()) throw new Error("browser_capture_invalid_image");
      const surface = image.getSize();
      if (crop.x !== 0 || crop.y !== 0 || crop.width !== surface.width || crop.height !== surface.height) image = image.crop(crop);
      if (crop.width !== place.width || crop.height !== place.height) image = image.resize({ width: place.width, height: place.height, quality: "best" });
      if (place.x !== 0 || place.y !== 0 || place.width !== size.width || place.height !== size.height) {
        const part = image.getSize();
        const bitmap = image.toBitmap();
        const row = place.width * 4;
        if (part.width !== place.width || part.height !== place.height || bitmap.length !== row * place.height) throw new Error("browser_capture_invalid_image");
        const canvas = Buffer.alloc(size.width * size.height * 4, 0xff);
        for (let y = 0; y < place.height; y += 1) bitmap.copy(canvas, ((place.y + y) * size.width + place.x) * 4, y * row, (y + 1) * row);
        image = nativeImage.createFromBitmap(canvas, { width: size.width, height: size.height });
      }
      return (format === "jpeg" ? image.toJPEG(quality) : image.toPNG()).toString("base64");
    },
  }),
  });
  let browserSyncTimer: ReturnType<typeof setInterval> | null = null;
  let managedSyncGeneration = 0;
  let appliedManagedSyncGeneration = 0;
  // 브라우저 엔진과 컴퓨터 사용 헬퍼가 함께 따르는 하나의 판단. 판단하지 못한 조회는 마지막 증명으로 잠시 버티고, 관리가 끝난 것을 본 조회는 곧바로 끊는다.
  const managedConnections = createManagedConnections();
  const lookupManaged = async (owns: (key: string) => boolean, lookup: () => Promise<readonly ManagedLookupEntry[]>): Promise<ManagedLookupResult> => {
    try {
      return { owns, entries: await lookup() };
    } catch (error) {
      logger.error(`managed browser lookup failed: ${describeError(error)}`);
      return { owns, entries: "failed" };
    }
  };
  let ownScreenHomeObserveHook: ((home: { readonly origin: string; readonly token: string } | null) => Promise<void>) | null = null;
  /** 증명된 홈·WSL 콘솔에만 엔진을 맞춘다. 원격 origin 에는 연결도 자격도 없다. */
  const syncManagedBrowsers = async (shownOrigin: string | null): Promise<void> => {
    const generation = ++managedSyncGeneration;
    const open = (): boolean => generation === appliedManagedSyncGeneration && window !== null && !window.isDestroyed();
    const homeLookup = await lookupManaged((key) => key === HOME_CONNECTION_KEY, () => supervisor.managedBrowserLookup());
    const results = [homeLookup];
    if (wslConsoles) results.push(await lookupManaged(isWslConnectionKey, () => wslConsoles.managedBrowserLookup()));
    if (generation < appliedManagedSyncGeneration) return;
    appliedManagedSyncGeneration = generation;
    const { connections: next, kept } = managedConnections.settle(results);
    if (kept.length > 0) logger.info(`managed connections kept on their last proof: ${kept.join(", ")}`);
    if (ownScreenHomeObserveHook && homeLookup.entries !== "failed") {
      const provenHome = homeLookup.entries.find((entry) => entry.kind === "proven" && entry.connection.key === HOME_CONNECTION_KEY);
      if (provenHome && provenHome.kind === "proven") {
        await ownScreenHomeObserveHook({ origin: provenHome.connection.origin, token: provenHome.connection.token });
      } else if (homeLookup.entries.length === 0) {
        await ownScreenHomeObserveHook(null);
      }
    }
    computerUseHost?.sync(next);
    if (!open()) return;
    // 표면의 주인은 하나다. 창이 관리 Console(또는 아무 Console 도 아닌 곳)로 가면 보기 전용 셸을 먼저 닫고 나서 관리 세션이 표면을 세운다.
    const unmanaged = shownOrigin !== null && !next.some((connection) => connection.origin === shownOrigin) ? shownOrigin : null;
    if (!ownScreenMode && unmanaged === null) browserViewer?.follow(null);
    await browserHost.sync(next, shownOrigin, open);
    // 창이 이 Desktop 이 관리하지 않는 Console 을 보고 있으면 그 Console 의 브라우저는 보기 전용 셸로만 열린다.
    if (!ownScreenMode && open()) browserViewer?.follow(browserHost.shownOrigin() === null ? unmanaged : null);
  };
  const managedConnectionFor = async (origin: string): Promise<ManagedBrowserConnection | null> => {
    if (isRemoteConsoleOrigin(origin)) return null;
    const home = await supervisor.managedBrowser();
    if (home?.origin === origin) return home;
    if (wslConsoles === null) return null;
    return (await wslConsoles.managedBrowsers()).find((connection) => connection.origin === origin) ?? null;
  };
  /**
   * 창이 서 있는 콘솔을 셸의 배관이 따라간다 — 테마, 셸 갱신 명령, 창 명령, 브라우저 표면.
   * 감독하는 설치본의 갱신 구독만은 따라가지 않고 집 콘솔에 남는다(followSupervisedConsoleUpdates).
   * 매니지드 콘솔의 브라우저 엔진은 창이 다른 콘솔을 봐도 멈추지 않는다.
   * `stillCurrent`가 거짓이 되면 멈춘다: 원격이 오류 문서에 착지해 집으로 되돌아가는 동안, 늦게 끝난 원격 쪽 동기화가
   * 집으로 옮겨 간 배관을 다시 원격으로 끌고 가지 않게 한다.
   */
  const followConsole = async (origin: string, stillCurrent: () => boolean = () => true, restart = false): Promise<void> => {
    if (!stillCurrent()) return;
    await synchronizeThemeAt(origin);
    if (!stillCurrent()) return;
    await followSupervisedConsoleUpdates();
    await subscribeShellUpdates(origin);
    await listenWindowCommands(origin, restart);
    if (!stillCurrent()) return;
    await syncManagedBrowsers(origin);
  };
  /**
   * 적재 전에 창을 새 콘솔 쪽으로 미리 돌린다(console-handoff). 판이 옛 화면을 쥔 뒤라 이 변화는 그 아래에서 일어난다.
   * - 매니지드 콘솔의 브라우저 엔진은 닫지 않고 주차한다. 원격·비관리 콘솔에는 엔진을 붙이지 않고 네이티브 표면만 내린다.
   * - 새 콘솔의 테마로 창 바탕을 칠하고(타이틀바·신호등은 판이 걷히는 순간), 그 콘솔의 ready를 듣기 시작한다.
   */
  const prepareConsoleSwitch = async (origin: string): Promise<void> => {
    await syncManagedBrowsers(origin);
    await Promise.all([synchronizeThemeAt(origin), listenWindowCommands(origin)]);
  };
  /** 몇 번째 넘겨주기인가. 뒤에 온 넘겨주기가 있으면 앞선 것의 동기화와 되돌리기는 손을 떼야 한다. */
  let handoffGeneration = 0;
  let refreshNativeUpdateActions: (() => void) | null = null;
  let ownScreenZoomAppliedHook: ((zoom: number) => void) | null = null;
  let ownScreenManagedOriginHook: (() => string | null) | null = null;
  const currentShownConsoleOrigin = (): string | null =>
    (ownScreenMode ? (ownScreenManagedOriginHook?.() ?? localConsoleOrigin) : (policy?.currentConsoleOrigin() ?? null));
  const zoomState = desktopState.zoom;
  const controls = createConsoleControls({
    zoomState,
    refreshNativeActions: () => refreshNativeUpdateActions?.(),
    zoomApplied: () => {
      browserHost.refresh();
      if (window && !window.isDestroyed() && !window.consoleContents.isDestroyed()) {
        ownScreenZoomAppliedHook?.(window.consoleContents.getZoomFactor());
      }
    },
  });
  /**
   * 다른 콘솔로 건너가는 화면은 Console 안에 있다. Desktop이 남기는 것은 인증서 한 겹뿐이라,
   * 이 다리는 메뉴에도 트레이에도 나타나지 않는다.
   */
  const notifier = createDesktopNotifier<BaseWindow>({
    notification: Notification,
    dialog: {
      showSheet: (parent, options) => dialog.showMessageBox(parent, options),
      showDetached: (options) => dialog.showMessageBox(options),
    },
    parent: () => {
      const shown = window;
      if (!shown || shown.isDestroyed() || !shown.base.isVisible() || shown.base.isMinimized()) return null;
      return shown.base;
    },
    detachedDialogBlocks: process.platform === "darwin",
    log: (message) => logger.error(message),
  });
  /**
   * 창이 어느 콘솔에 있든 "이 셸이 띄운 콘솔이 어디인가"는 알려 준다. 집이 아닌 콘솔이 서빙한
   * 화면은 자기가 떠나온 곳을 알 수 없으므로 — 원격이든 이 기계의 다른 콘솔이든 — 이것이 없으면
   * 돌아갈 길이 사라진다. 이 값이 창보다 먼저 도착해야 하는 이유는 console-handoff.ts에 있다.
   */
  const publishShellHome = async (origin: string): Promise<ShellHomePublication> => {
    const home = localConsoleOrigin;
    if (!home) return "rejected";
    try {
      // 이 origin 이 증명된 매니지드 콘솔일 때만 락 토큰을 싣는다. 원격·비관리에는 자격을 보내지 않는다.
      const headers = shellPublishHeaders(origin, await managedConnectionFor(origin));
      const put = (body: Record<string, unknown>) => consoleFetch(`${origin}${DESKTOP_SHELL_PATH}`, {
        method: "PUT",
        headers,
        body: JSON.stringify(body),
      });
      // 돌아갈 줄이 버전 표기보다 중요하다. 게시 전체는 창을 띄우는 마감(console-handoff.ts)과 경주하므로,
      // 어느 Console이든 받는 집만 적은 몸을 먼저 보내 마감이 이겨도 집은 남게 한다.
      const response = await put({ homeOrigin: home });
      // 본문을 들고 있으면 다음 게시가 방금 연 연결을 재사용하지 못한다.
      await releaseFetchBody(response);
      // 세션이 아직 없는 원격 콘솔은 401로 답한다 — 재기동 직후라면 화면이 곧 되살리므로 오류가 아니다.
      if (response.status === 401) return "unauthorized";
      // 경로가 어긋나면 404가 조용히 돌아온다 — 돌아갈 줄이 사라진 이유를 로그에서 찾을 수 있어야 한다.
      if (!response.ok) {
        logger.error(`shell home publish rejected status=${response.status}`);
        return "rejected";
      }
      // 버전과 능력은 그 위에 덧쓴다. 이 키를 모르는 옛 Console은 400으로 거절한다 — 능력을 빼고 버전만 다시
      // 보내고, 그것도 거절되면 이미 게시된 집이 그대로 선다.
      const capable = await put({ homeOrigin: home, version: app.getVersion(), capabilities: DESKTOP_SHELL_CAPABILITIES });
      await releaseFetchBody(capable);
      const versioned = capable.status === 400 ? await put({ homeOrigin: home, version: app.getVersion() }) : capable;
      if (versioned !== capable) await releaseFetchBody(versioned);
      if (!versioned.ok && versioned.status !== 400) logger.error(`shell version publish rejected status=${versioned.status}`);
      return "accepted";
    } catch (error) {
      logger.error(`shell home publish failed: ${describeError(error)}`);
      return "failed";
    }
  };
  const bridge: RemoteBridge = createRemoteBridge({
    pins: remotePins,
    policy: () => policy,
    sessionFetch: (input, init) => consoleSession.fetch(input, init),
    // 지문 대조 뒤에 브리지가 부른다. 소켓 둘이면 조인 뒤 확인과 문서 적재가 새 연결을 덜 연다.
    preconnect: (origin) => { consoleSession.preconnect({ url: origin, numSockets: 2 }); },
    localOrigin: () => localConsoleOrigin,
    isManagedLocal: async (origin) => wslConsoles !== null && (await wslConsoles.origins()).includes(origin),
    deviceName: os.hostname().replace(/\.local$/iu, ""),
    loadConsole: (url) => {
      const generation = ++handoffGeneration;
      const current = (): boolean => generation === handoffGeneration;
      return handOffWindowToConsole({
        publishShellHome: async (origin) => { await publishShellHome(origin); },
        holdScreen: () => switchHold.freeze(),
        prepare: (origin) => prepareConsoleSwitch(origin),
        loadUrl: async (target) => { await window?.loadURL(target); },
        // 적재가 실패했으면 창은 아직 옛 콘솔에 서 있다(정책은 확정 전) — 미리 돌린 배관을 그리로 되돌린다.
        restore: async () => {
          const at = policy?.currentConsoleOrigin() ?? null;
          if (at === null || !current()) return;
          await followConsole(at, current);
        },
        loaded: (origin) => { if (current()) switchHold.loaded(origin); },
        synchronizeTheme: (origin) => followConsole(origin, current),
      }, url);
    },
    hold: switchHold,
    openPicker: (url) => picker.open(url),
    closePicker: () => picker.close(),
    notify: (notice) => notifier.show(notice),
    log: (message) => logger.error(message),
  });
  /**
   * 집의 목록을 지금 보고 있는 콘솔 위에 펼치는 덮개. 화면은 집이 그리고, Desktop은 그 렌더러를
   * 얹었다 걷는 일만 한다 — 어느 콘솔을 고를지도, 그 이름도 여기서 정하지 않는다.
   */
  const picker = createHostPickerView({
    createView: () => {
      const view = new WebContentsView({
        webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, backgroundThrottling: false },
      });
      // 덮개는 아래 콘솔 위에 합성된다 — 목록을 보는 동안에도 어느 콘솔에 서 있었는지가 남아야 한다.
      view.setBackgroundColor("#00000000");
      return view;
    },
    shell: () => window,
    confine: (contents) => confinePickerNavigation(contents, localConsoleOrigin ?? "", (url) => consoleTarget(url, localConsoleOrigin) !== null),
    attachBridge: (contents) => { bridge.attachPicker(contents); consoleSection.observeHomeOverlay(contents); },
    log: (message) => logger.error(message),
  });
  /**
   * WSL Consoles this Desktop manages (Windows only). A packaged Desktop uses the Linux user's own Fleet directory and
   * standard slot; a development run keeps runtime and data in a directory of its own, so it never touches that user's
   * Fleet data, and takes its Console package from FLEET_DESKTOP_WSL_CONSOLE_TARBALL.
   */
  const wslHost = createWslHost();
  const wslCache = path.join(app.getPath("userData"), "wsl-runtime-cache");
  const wslConsoleTarget = async () => {
    if (!isPackaged) {
      const local = process.env.FLEET_DESKTOP_WSL_CONSOLE_TARBALL;
      if (!local || !path.isAbsolute(local)) throw new Error("wsl_console_tarball_unset");
      // Read metadata only on Windows; no package code runs and no distribution wakes for a version check.
      const { stdout } = await promisify(execFile)(path.win32.join(process.env.SystemRoot ?? process.env.WINDIR ?? "C:\\Windows", "System32", "tar.exe"), ["-xOf", local, "package/package.json"], { windowsHide: true, timeout: 20_000, maxBuffer: 1024 * 1024 });
      const metadata = JSON.parse(stdout) as { name?: unknown; version?: unknown };
      if (metadata.name !== PACKAGE_NAME || typeof metadata.version !== "string" || !/^\d+\.\d+\.\d+(?:-exp\.\d+)?$/u.test(metadata.version)) throw new Error("wsl_console_tarball_invalid");
      return { version: metadata.version, tarball: async () => local };
    }
    const found = await releases.check("");
    const decision = selectPackagedConsoleProcurement(found, null);
    if (decision.action !== "install") throw new Error("console_release_unavailable");
    const release = decision.release;
    return { version: release.version, tarball: () => downloadVerifiedConsoleTarball(release, { directory: wslCache }) };
  };
  let ownScreenWslSyncHook: (() => void) | null = null;
  const wslConsoles = wslHost === null ? null : new WslConsoleManager({
    host: wslHost,
    ownerId: environment.ownerId,
    registryFile: path.join(app.getPath("userData"), "wsl-consoles.json"),
    cacheDirectory: wslCache,
    fleetDirectory: isPackaged ? ".fleet" : `.fleet-dev/${environment.ownerId.slice(0, 8)}`,
    isolatedData: !isPackaged,
    desktopVersion: app.getVersion(),
    development: !isPackaged,
    packageName: PACKAGE_NAME,
    // Same opt-out as the Windows Console (FLEET_CONSOLE_NO_SYSTEM_CA=1), decided here and handed in.
    systemCa: process.env.FLEET_CONSOLE_NO_SYSTEM_CA !== "1",
    nodeManifest: () => JSON.parse(fs.readFileSync(path.resolve(sourceDirectory, "build", "node-runtime.json"), "utf8")) as NodeRuntimeManifest,
    consoleTarget: wslConsoleTarget,
    consoleTarball: async () => (await wslConsoleTarget()).tarball(),
    ...(isPackaged ? {} : { extraEnvironment: readDevelopmentWslEnvironment(process.env.FLEET_DESKTOP_WSL_CONSOLE_ENV) }),
    log: logger,
    onChange: () => { void consoleSection.refresh(); void syncManagedBrowsers(currentShownConsoleOrigin()); ownScreenWslSyncHook?.(); },
  });
  const consoleSection = createConsoleSectionController({
    home: () => localConsoleOrigin,
    fetch: (url, init) => fetch(url, init),
    // 원격 명부는 창 세션의 페어링 쿠키로 읽는다. 조인은 열 때만 하고, 여기서는 부르지 않는다.
    rosterFetch: (url, init) => consoleFetch(url, init),
    confirmIdentity: (hostname, port, fingerprint) => confirmRemoteIdentity(hostname, port, fingerprint, 5_000),
    pinRemote: (record) => remotePins.pin(record),
    pinMark: () => remotePins.mark(),
    reconcileRemotes: (records, mark) => remotePins.reconcile(records, mark),
    open: (origin) => bridge.open(origin),
    add: (url) => picker.open(url).catch((error) => bridge.report(error)),
    manage: (url) => picker.open(url).catch((error) => bridge.report(error)),
    /**
     * This Desktop manages the Console its window lives on (docs/console-lifecycle-contract.md, "Management,
     * operation, and access path"). The controller judges authority from this state; the actions below only carry
     * out what it allowed. Stopping the home Console is Quit's, never an in-window action.
     */
    managedHome: {
      state: () => supervisor.managedState(),
      run: async (action, follow) => {
        if (action === "stop") throw new Error("console_home_stop_unsupported");
        // The management surface is served by the Console that is about to go away.
        picker.close();
        const url = action === "restart"
          ? await supervisor.restart().catch((error: unknown) => retryAfterLockRecover(error, () => supervisor.startOrAdopt()))
          : await startHomeConsole();
        const origin = new URL(url).origin;
        // A Console that starts again may publish another port: the home origin follows it before the window does.
        localConsoleOrigin = origin;
        // The update subscription follows home even when the window stays on another Console.
        await followSupervisedConsoleUpdates();
        // A window that stood on another Console stays there; its list shows this one again.
        await syncManagedBrowsers(policy?.currentConsoleOrigin() ?? origin);
        if (follow) await bridge.open(origin);
      },
    },
    confirmStart: async (label) => {
      if (!window || window.isDestroyed()) return false;
      const korean = entryLanguage === "ko";
      const parent = window.base;
      return (await withOwnModal(parent, () => dialog.showMessageBox(parent, {
        type: "question",
        title: korean ? "콘솔 시작" : "Start console",
        message: korean ? `“${label}” 콘솔을 시작할까요?` : `Start the “${label}” console?`,
        detail: korean ? "Fleet Desktop이 관리하는 콘솔이에요. 지금 보고 있는 콘솔은 그대로 열려 있어요." : "Fleet Desktop manages this console. The console you are viewing stays open.",
        buttons: korean ? ["취소", "시작"] : ["Cancel", "Start"], defaultId: 1, cancelId: 0, noLink: true,
      }))).response === 1;
    },
    ...(wslConsoles === null ? {} : {
      managedConsoles: {
        list: async () => (await wslConsoles.list()).map((view) => ({
          key: view.key, label: view.distro, origin: view.origin, version: view.version, path: "wsl" as const,
          state: { management: view.management, lifecycle: view.lifecycle, identityProven: view.identityProven },
          detail: wslConsoleDetail(view),
        })),
        run: (key, action) => action === "start" ? wslConsoles.start(key) : action === "restart" ? wslConsoles.restart(key) : wslConsoles.stop(key).then(() => null),
        takeOver: (key) => wslConsoles.takeOver(key),
        update: (key) => wslConsoles.update(key),
        remove: (key) => wslConsoles.remove(key),
        wsl: {
          distros: () => wslConsoles.distros(),
          inspect: async (distro) => { const seen = await wslConsoles.inspect(distro); return { distro: seen.distro, user: seen.user, runtime: seen.runtime, missingTools: seen.missingTools, existing: seen.existing, ownFleet: seen.ownFleet }; },
          add: async (distro) => { wslConsoles.add(distro); },
        },
      },
    }),
    confirmUnmanage: async (label) => {
      if (!window || window.isDestroyed()) return false;
      const korean = entryLanguage === "ko";
      const parent = window.base;
      return (await withOwnModal(parent, () => dialog.showMessageBox(parent, {
        type: "question",
        title: korean ? "관리 해제" : "Stop managing",
        message: korean ? `“${label}” 콘솔을 관리 대상에서 뺄까요?` : `Stop managing the “${label}” console?`,
        detail: korean ? "등록만 지워요. 콘솔 데이터, 설치한 런타임, 배포판은 그대로 남아요." : "Only the registration is removed. The console's data, the installed runtime, and the distribution stay.",
        buttons: korean ? ["취소", "관리 해제"] : ["Cancel", "Stop managing"], defaultId: 0, cancelId: 0, noLink: true,
      }))).response === 1;
    },
    confirmForget: async (label) => {
      if (!window || window.isDestroyed()) return false;
      const korean = entryLanguage === "ko";
      const parent = window.base;
      return (await withOwnModal(parent, () => dialog.showMessageBox(parent, {
        type: "warning",
        title: korean ? "저장한 콘솔 빼기" : "Forget saved console",
        message: korean ? `“${label}” 콘솔을 목록에서 뺄까요?` : `Forget “${label}” from this computer?`,
        detail: korean ? "다시 연결하려면 새 액세스 링크가 있어야 해요." : "A new access link will be needed to connect again.",
        buttons: korean ? ["취소", "빼기"] : ["Cancel", "Forget"], defaultId: 0, cancelId: 0, noLink: true,
      }))).response === 1;
    },
    report: (error) => bridge.report(error),
  });
  homeConsoleExited = () => { void consoleSection.refresh(); void syncManagedBrowsers(currentShownConsoleOrigin()); };
  browserSyncTimer = setInterval(() => { void syncManagedBrowsers(currentShownConsoleOrigin()); }, 15_000);
  browserSyncTimer.unref?.();
  wslConsoles?.watch(15_000);
  /** Console을 보여 주고 있는 창만 인사한다 — 진입 화면에서 떠날 때는 이미 그 화면이 떠 있다. */
  let consoleShown = false;
  let ownScreenDisposeHook: (() => void) | null = null;
  let ownScreenCutoutsHook: (() => void) | null = null;
  let ownScreenExternalAddHook: ((link: string) => void) | null = null;
  const createEntryView = (): WebContentsView => {
    const view = new WebContentsView({
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, backgroundThrottling: false },
    });
    // 시작·종료 판은 수동적이다. Console 위에 합성할 뿐 항해·팝업·브리지 통로는 없다.
    view.setBackgroundColor("#00000000");
    view.webContents.on("will-navigate", (event) => event.preventDefault());
    view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    return view;
  };
  const farewell = createQuitFarewell({
    shell: () => consoleShown && window && !window.isDestroyed() ? window : null,
    createView: createEntryView,
    entryPagePath: desktopResources.entryPagePath,
    snapshot: (phase) => farewellSnapshot(entryLanguage, !isPackaged, phase, entryPalette),
    pushEntry: pushEntrySnapshot,
    log: (message) => logger.error(message),
  });
  // 세션 쿠키는 이 저장 단계 안에서만 만료가 붙는다. 상한을 넘기거나 실패해도 종료는 계속한다.
  const persistOpenProfileSessionCookies = (): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const work = persistProfileSessionCookies(openProfileCookieJars(), Math.floor(Date.now() / 1000), PROFILE_SESSION_COOKIE_MAX_AGE_SECONDS).then((failed) => {
      if (failed > 0) logger.warn?.(`browser profile session cookie persist failed for ${failed} operations`);
    }).catch((error: unknown) => {
      logger.warn?.(`browser profile session cookies were not fully persisted: ${describeError(error)}`);
    });
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        logger.warn?.("browser profile session cookie persist timed out");
        resolve();
      }, PROFILE_SESSION_COOKIE_PERSIST_TIMEOUT_MS);
    });
    return Promise.race([work, timeout]).finally(() => { if (timer) clearTimeout(timer); });
  };
  const lifecycle = createDesktopLifecycle(app, async () => {
    const ownScreenDeviceStorage = ownScreenMode
      ? createDeviceStorage(path.join(app.getPath("userData"), "desktop-device-storage.json"))
      : null;
    const ownScreenKnownHostsPath = path.join(environment.dataDir, "remote", "known-hosts.json");
    const ownScreenRegistry = ownScreenMode
      ? createConnectionRegistry({
        statePath: path.join(app.getPath("userData"), "desktop-connections.json"),
        cookiesPath: path.join(app.getPath("userData"), "desktop-relay-cookies.json"),
        knownHostsPath: ownScreenKnownHostsPath,
        cookieCipher: createSafeStorageCookieCipher(safeStorage),
        pins: remotePins,
        log: (message) => logger.info(message),
      })
      : null;
    if (ownScreenRegistry) {
      await migrateLegacyPairingCookies({
        userDataDir: app.getPath("userData"),
        knownHostsPath: ownScreenKnownHostsPath,
        registry: ownScreenRegistry,
        readLegacyCookies: (origin) => consoleSession.cookies.get({ url: origin }),
        log: (message) => logger.info(message),
      });
    }
    const ownScreenSession = ownScreenMode ? session.fromPartition(DESKTOP_SCREEN_PARTITION) : null;
    let ownScreenHomeRepublisher: HomeShellRepublisher | null = null;
    const ownScreenRelay = ownScreenRegistry && ownScreenSession
      ? createConnectionRelay({
        registry: ownScreenRegistry,
        userAgent: `FleetDesktop Electron/${process.versions.electron}`,
        resolveProxy: (url) => ownScreenSession.resolveProxy(url),
        onHomeRelayEvent: (event) => {
          if (event.kind === "disconnected") {
            ownScreenHomeRepublisher?.onHomeRelayDisconnected(event.origin);
          } else {
            void ownScreenHomeRepublisher?.onHomeEventStreamOpened(event.origin);
          }
        },
        log: (message) => logger.info(message),
      })
      : null;
    let ownScreenMainWindowId = "main";
    let ownScreenChrome: OwnScreenChromeController | null = null;
    const ownScreenMainChromeFramesHandler = (request: Request): Response =>
      ownScreenChrome?.handleChromeFramesRequest(request, { allowedWindowId: ownScreenMainWindowId })
      ?? new Response("Not Found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    const ownScreenDetachedChromeFramesHandler = (request: Request): Response =>
      ownScreenChrome?.handleChromeFramesRequest(request, { disallowedWindowId: ownScreenMainWindowId })
      ?? new Response("Not Found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    if (ownScreenSession && !ownScreenSession.protocol.isProtocolHandled(DESKTOP_APP_SCHEME)) {
      ownScreenSession.protocol.handle(
        DESKTOP_APP_SCHEME,
        createDesktopAppProtocolHandler({
          screenDistDir: desktopResources.screenDistDir,
          ...(ownScreenRelay ? { relayHandler: ownScreenRelay.handler } : {}),
          chromeFramesHandler: ownScreenMainChromeFramesHandler,
          log: (message) => logger.info(message),
        }),
      );
      installScreenSessionRequestGate(ownScreenSession, {
        onBlocked: (originOrScheme) => logger.info(`own-screen blocked external request: ${originOrScheme}`),
      });
    }
    const ownScreenDetachedSession = ownScreenMode ? session.fromPartition(DESKTOP_DETACHED_WINDOW_PARTITION) : null;
    if (ownScreenDetachedSession && !ownScreenDetachedSession.protocol.isProtocolHandled(DESKTOP_APP_SCHEME)) {
      ownScreenDetachedSession.protocol.handle(
        DESKTOP_APP_SCHEME,
        createDetachedWindowAppProtocolHandler({
          screenDistDir: desktopResources.screenDistDir,
          chromeFramesHandler: ownScreenDetachedChromeFramesHandler,
          log: (message) => logger.info(message),
        }),
      );
      installDetachedWindowRequestGate(ownScreenDetachedSession, {
        onBlocked: (originOrScheme) => logger.info(`own-screen detached blocked request: ${originOrScheme}`),
      });
    }
    let screenBridge: ScreenBridge | null = null;
    const ownScreenSocketRelay = ownScreenRegistry
      ? createConnectionSocketRelay({
        registry: ownScreenRegistry,
        emitMessage: (ownerSender, event) => {
          screenBridge?.emit(
            "connections.socketMessage",
            event,
            ownerSender ? { sender: ownerSender as BridgeWebContents } : undefined,
          );
        },
        emitClosed: (ownerSender, event) => {
          screenBridge?.emit(
            "connections.socketClosed",
            event,
            ownerSender ? { sender: ownerSender as BridgeWebContents } : undefined,
          );
        },
        log: (message) => logger.info(message),
      })
      : null;
    const confirmOwnScreenRemoteApproval = async (prompt: RemoteApprovalPrompt): Promise<boolean> => {
      const formattedFingerprint = prompt.fingerprint.match(/.{1,4}/gu)?.join(" ") ?? prompt.fingerprint;
      const isKo = (desktopState.locale.load() ?? entryLanguage).toLowerCase().startsWith("ko");
      const options: Electron.MessageBoxOptions = isKo
        ? {
          type: "question",
          title: prompt.repairing ? "원격 콘솔 다시 연결" : "원격 콘솔 연결 확인",
          message: prompt.repairing
            ? `"${prompt.label}"에 다시 연결할까요?`
            : `"${prompt.label}"에 연결할까요?`,
          detail: `주소: ${prompt.hostname}:${prompt.port}\n인증서 SHA-256 지문:\n${formattedFingerprint}\n\n서버 화면에 표시된 지문과 일치할 때만 연결하세요.`,
          buttons: ["취소", "연결"],
          defaultId: 0,
          cancelId: 0,
        }
        : {
          type: "question",
          title: prompt.repairing ? "Reconnect remote console" : "Confirm remote console",
          message: prompt.repairing
            ? `Reconnect to "${prompt.label}"?`
            : `Connect to "${prompt.label}"?`,
          detail: `Address: ${prompt.hostname}:${prompt.port}\nCertificate SHA-256 fingerprint:\n${formattedFingerprint}\n\nConnect only if this matches the fingerprint shown on the server.`,
          buttons: ["Cancel", "Connect"],
          defaultId: 0,
          cancelId: 0,
        };
      const parent = window && !window.isDestroyed() ? window.base : null;
      const answer = parent
        ? await withOwnModal(parent, () => dialog.showMessageBox(parent, options))
        : await dialog.showMessageBox(options);
      return answer.response === 1;
    };
    const ownScreenJoinExecutor = ownScreenRegistry
      ? createConnectionJoinExecutor({
        registry: ownScreenRegistry,
        ...(ownScreenRelay ? { relay: ownScreenRelay } : {}),
        isSelfOrigin: createHomeSelfOriginChecker(() => localConsoleOrigin),
        confirmApproval: confirmOwnScreenRemoteApproval,
        deviceName: os.hostname(),
        onConnectionTeardown: (id) => {
          ownScreenSocketRelay?.closeForConnection(id);
          ownScreenChrome?.closeConnection(id);
        },
        onRemoveStoragePrefix: (prefix) => {
          ownScreenDeviceStorage?.removePrefix(prefix);
          screenBridge?.emit("shell.storagePrefixRemoved", { prefix });
        },
        log: (message) => logger.info(message),
      })
      : null;
    const ownScreenManagedLifecycle = ownScreenRegistry
      ? createManagedLifecycleBridge({
        registry: ownScreenRegistry,
        managedHome: {
          state: () => supervisor.managedState(),
          run: async (action) => {
            const url = action === "restart"
              ? await supervisor.restart().catch((error: unknown) => retryAfterLockRecover(error, () => supervisor.startOrAdopt()))
              : await startHomeConsole();
            const origin = new URL(url).origin;
            localConsoleOrigin = origin;
            await followSupervisedConsoleUpdates();
            await syncManagedBrowsers(currentShownConsoleOrigin() ?? origin);
            void publishShellHome(origin);
            return origin;
          },
        },
        ...(wslConsoles === null ? {} : {
          managedWsl: createManagedWslPort(wslConsoles),
        }),
        powerMonitor,
        emitWake: (event) => {
          screenBridge?.emit("connections.wake", event);
        },
        emitManagedTargetsChanged: (targets) => {
          screenBridge?.emit("shell.managedTargetsChanged", { targets });
        },
        emitManagedDetailsChanged: (event) => {
          screenBridge?.emit("shell.managedDetailsChanged", event);
        },
        log: (message) => logger.info(message),
      })
      : null;
    ownScreenWslSyncHook = ownScreenManagedLifecycle
      ? () => { void ownScreenManagedLifecycle.syncManagedWsl(); }
      : null;
    if (ownScreenManagedLifecycle) {
      void ownScreenManagedLifecycle.syncManagedWsl();
    }
    ownScreenHomeRepublisher = ownScreenMode
      ? createHomeShellRepublisher({
        publishShellHome: async (origin) => {
          const managedBefore = await managedConnectionFor(origin);
          const outcome = await publishShellHome(origin);
          return { outcome, token: managedBefore?.token ?? null };
        },
        onHomeInstanceChanged: async ({ origin, originChanged }) => {
          if (originChanged) {
            ownScreenRelay?.cancelConnection(HOME_CONNECTION_ID);
          }
          localConsoleOrigin = origin;
          if (ownScreenManagedLifecycle) {
            ownScreenManagedLifecycle.notifyHomeRecovered(origin, "self-recovery");
          } else {
            ownScreenRegistry?.registerHome({ origin });
          }
          await followSupervisedConsoleUpdates().catch((error: unknown) => {
            logger.error(`own-screen supervised console updates follow failed: ${describeError(error)}`);
          });
        },
        reconcileManagedHome: () => syncManagedBrowsers(localConsoleOrigin),
        log: (message) => logger.info(message),
      })
      : null;
    ownScreenHomeObserveHook = ownScreenHomeRepublisher
      ? (home) => ownScreenHomeRepublisher!.observeManagedHome(home)
      : null;
    const ownScreenDisplayScale = (base: BaseWindow): number => {
      try {
        return screen.getDisplayMatching(base.getBounds()).scaleFactor;
      } catch {
        return 1;
      }
    };
    const ownScreenPopupPools = ownScreenMode ? createPopupLayerPoolRegistry<WebContentsView>() : null;
    const ownScreenDetachedShells = new Map<string, DesktopShellWindow>();
    let ownScreenMainPopupPool: PopupLayerPool<WebContentsView> | null = null;
    let unregisterMainPopupPool: (() => void) | null = null;
    let detachMainChromeTarget: (() => void) | null = null;
    const ownScreenPasswordRevealViews = new WeakMap<object, WebContentsView>();
    const ownScreenPasswordRevealStore = ownScreenMode ? createPasswordRevealDocumentStore() : null;
    const detachOwnScreenPasswordRevealSession = ownScreenPasswordRevealStore
      ? ownScreenPasswordRevealStore.attachToSession(session.fromPartition(PASSWORD_REVEAL_PARTITION))
      : null;
    const ownScreenPasswordReveal = ownScreenMode && ownScreenPasswordRevealStore
      ? createPasswordRevealController({
        store: ownScreenPasswordRevealStore,
        createView: (() => {
          let capturedView: WebContentsView | null = null;
          const lockedFactory = createLockedPasswordRevealViewFactory(
            (prefs) => {
              capturedView = new WebContentsView({ webPreferences: prefs });
              return capturedView as unknown as ReturnType<Parameters<typeof createLockedPasswordRevealViewFactory>[0]>;
            },
            ownScreenPasswordRevealStore,
            {
              onBlockedRequest: (redacted) => logger.info(`own-screen password reveal blocked request: ${redacted}`),
              onLoadFailed: (info) => logger.info(`own-screen password reveal load failed code=${info.errorCode} url=${info.url}`),
            },
          );
          return (preferences) => {
            capturedView = null;
            const handle = lockedFactory(preferences);
            if (capturedView) ownScreenPasswordRevealViews.set(handle, capturedView);
            return handle;
          };
        })(),
        mount: {
          attach(windowId, handle, bounds) {
            const view = ownScreenPasswordRevealViews.get(handle);
            const targetBase = windowId === ownScreenMainWindowId
              ? (window && !window.isDestroyed() ? window.base : null)
              : (ownScreenDetachedShells.get(windowId)?.base ?? null);
            if (!view || !targetBase || targetBase.isDestroyed()) return;
            targetBase.contentView.addChildView(view);
            view.setBounds(bounds);
          },
          updateBounds(_windowId, handle, bounds) {
            const view = ownScreenPasswordRevealViews.get(handle);
            if (view && !view.webContents.isDestroyed()) view.setBounds(bounds);
          },
          detach(windowId, handle) {
            const view = ownScreenPasswordRevealViews.get(handle);
            const targetBase = windowId === ownScreenMainWindowId
              ? (window && !window.isDestroyed() ? window.base : null)
              : (ownScreenDetachedShells.get(windowId)?.base ?? null);
            if (!view || !targetBase || targetBase.isDestroyed()) return;
            try { targetBase.contentView.removeChildView(view); } catch { /* already removed */ }
          },
        },
      })
      : null;
    const ownScreenManagedSurfaceIds = new Map<string, string>();
    const ownScreenPageSlots: PageSlotController<WebContentsView> | null = ownScreenMode && ownScreenPopupPools
      ? createPageSlotController<WebContentsView>({
        popupPools: ownScreenPopupPools,
        getMainWindow: () => {
          if (!window || window.isDestroyed()) return null;
          const active = window;
          return {
            windowId: ownScreenMainWindowId,
            pageHost: createOwnScreenPageHost(active, ownScreenDisplayScale),
            getContentBounds: () => active.base.getContentBounds(),
            getZoomFactor: () => (active.consoleContents.isDestroyed() ? 1 : active.consoleContents.getZoomFactor()),
            isDestroyed: () => active.isDestroyed(),
          };
        },
        events: {
          emitViewportChanged: (viewport) => {
            screenBridge?.emit("pages.viewportChanged", viewport);
          },
          emitPresentationChanged: (entry) => {
            screenBridge?.emit("pages.presentationChanged", entry);
          },
          emitHostRequest: (request) => {
            screenBridge?.emit("pages.hostRequest", request);
          },
          emitAttachment: (event) => {
            screenBridge?.emit("pages.attachment", event);
          },
        },
        createDetachedWindow: ({ windowId, surface, onClosed, onResize, onZoomChanged }) => {
          const detachedShell = createSecureShellWindow(BaseWindow, WebContentsView, {
            iconPath: desktopResources.iconPath,
            platform: process.platform,
            ...(entryPalette ? { backgroundColor: entryPalette.canvas } : {}),
            ...(rememberedTheme ? { titleBarOverlay: rememberedTheme.titleBarOverlay } : {}),
            ...(chromeBand !== undefined ? { chromeBand } : {}),
            ...(ownScreenDetachedSession
              ? { screenPreloadPath: desktopResources.screenPreloadPath, screenSession: ownScreenDetachedSession }
              : {}),
          });
          ownScreenDetachedShells.set(windowId, detachedShell);
          const detachedPool = createPopupLayerPool<WebContentsView>({
            windowId,
            openerContents: detachedShell.consoleContents,
            hostWindow: detachedShell.base,
            getContentBounds: () => detachedShell.base.getContentBounds(),
            getZoomFactor: () =>
              (detachedShell.consoleContents.isDestroyed() ? 1 : detachedShell.consoleContents.getZoomFactor()),
            createSlotView: (_slot, opts, sanitized) =>
              createElectronPopupSlotView(WebContentsView, opts, sanitized),
            setPopupPool: (next) => detachedShell.stack.setPopupPool(next),
            log: (message) => logger.info(message),
          });
          applyOwnScreenWindowPolicy(detachedShell.consoleContents, {
            allowPopupWindowOpen: (details) => detachedPool.handleWindowOpen(details),
            onPermissionDenied: (permission, phase) =>
              logger.info(`own-screen detached permission ${phase} denied permission=${permission}`),
          });
          const detachDetachedBridge = screenBridge
            ? screenBridge.attach(detachedShell.consoleContents, { role: "detached", windowId, surface })
            : () => {};
          const detachDetachedChrome = ownScreenChrome
            ? ownScreenChrome.attachDetachedWindow(windowId, surface, (_topic, snapshot) => {
              screenBridge?.emit("chrome.snapshot", snapshot, { windowId, surface: snapshot.surface });
            })
            : () => {};
          detachedShell.consoleContents.on("did-finish-load", () => {
            ownScreenChrome?.notifyWindowMetricsChanged(windowId);
          });
          detachedShell.base.on("resize", () => {
            detachedShell.stack.layoutConsole();
            onResize();
            ownScreenChrome?.notifyWindowMetricsChanged(windowId);
          });
          detachedShell.base.on("enter-full-screen", () => {
            ownScreenChrome?.notifyWindowMetricsChanged(windowId);
          });
          detachedShell.base.on("leave-full-screen", () => {
            ownScreenChrome?.notifyWindowMetricsChanged(windowId);
          });
          detachedShell.consoleContents.on("zoom-changed", () => {
            if (!detachedShell.consoleContents.isDestroyed()) {
              onZoomChanged(detachedShell.consoleContents.getZoomFactor());
              ownScreenChrome?.notifyWindowMetricsChanged(windowId);
            }
          });
          detachedShell.base.once("closed", () => {
            ownScreenDetachedShells.delete(windowId);
            ownScreenPasswordReveal?.clearForWindow(windowId);
            detachDetachedChrome();
            onClosed();
          });
          void detachedShell.loadURL(DESKTOP_BROWSER_WINDOW_URL).catch((error: unknown) => {
            logger.error(`own-screen detached browser window load failed: ${describeError(error)}`);
          });
          detachedShell.show();
          return {
            windowId,
            window: {
              isDestroyed: () => detachedShell.base.isDestroyed(),
              isMinimized: () => detachedShell.base.isMinimized(),
              isMaximized: () => detachedShell.base.isMaximized(),
              isFullScreen: () => detachedShell.base.isFullScreen(),
              minimize: () => detachedShell.base.minimize(),
              maximize: () => detachedShell.base.maximize(),
              unmaximize: () => detachedShell.base.unmaximize(),
              restore: () => detachedShell.base.restore(),
              show: () => detachedShell.base.show(),
              focus: () => detachedShell.base.focus(),
              close: () => detachedShell.base.close(),
            },
            pageHost: createOwnScreenPageHost(detachedShell, ownScreenDisplayScale),
            popupPool: detachedPool,
            getContentBounds: () => detachedShell.base.getContentBounds(),
            getZoomFactor: () =>
              (detachedShell.consoleContents.isDestroyed() ? 1 : detachedShell.consoleContents.getZoomFactor()),
            detachBridge: () => {
              detachDetachedChrome();
              detachDetachedBridge();
            },
            closeDocument: () => {
              ownScreenDetachedShells.delete(windowId);
              ownScreenPasswordReveal?.clearForWindow(windowId);
              try {
                if (!detachedShell.consoleContents.isDestroyed()) detachedShell.consoleContents.close();
              } catch { /* already closed */ }
            },
          };
        },
        onSurfaceChanged: (surface) => {
          const rec = ownScreenRegistry?.get(surface.connectionId);
          if (rec && rec.managedKey !== null) {
            const presentation = ownScreenPageSlots?.getPresentation(surface) ?? "none";
            if (presentation !== "none") {
              ownScreenManagedSurfaceIds.set(rec.id, surface.surfaceId);
              ownScreenActiveManagedSurface = { connectionId: rec.id, surfaceId: surface.surfaceId };
              ownScreenActiveManagedDisplay = ownScreenBrowserDisplayFor?.(rec.origin)?.host ?? ownScreenActiveManagedDisplay;
            }
            if (rec.origin && browserHost.shownOrigin() !== rec.origin) {
              void syncManagedBrowsers(rec.origin);
            }
          }
          browserHost.places();
          ownScreenChrome?.syncSurfacePresentation(surface);
        },
        onSelectSpace: (surface, spaceId) => {
          ownScreenChrome?.handleSelectSpace(surface, spaceId);
        },
        onForwardedShortcutsChanged: (chords) => {
          ownScreenChrome?.setForwardedShortcuts(chords);
        },
        onAttachmentResult: (input) => {
          ownScreenChrome?.handleAttachmentResult(input);
        },
        onDetachedWindowClosed: (windowId, surface) => {
          ownScreenDetachedShells.delete(windowId);
          ownScreenPasswordReveal?.clearForWindow(windowId);
          ownScreenChrome?.syncSurfacePresentation(surface);
        },
        log: (message) => logger.info(message),
      })
      : null;
    const ownScreenDefaultSurfaceId = (connectionId: string): string =>
      ownScreenManagedSurfaceIds.get(connectionId) ?? "global";
    const ownScreenManagedRouter = ownScreenMode && ownScreenRegistry
      ? createOwnScreenManagedOriginRouter({
        listConnections: () => ownScreenRegistry.listInternal(),
        getDefaultSurfaceId: ownScreenDefaultSurfaceId,
        onSurfacePrompt: (surface, prompt) => {
          ownScreenPasswordReveal?.syncPrompt(surface, prompt);
          ownScreenChrome?.updateManagedPasswordPrompt(surface, prompt);
        },
        log: (message) => logger.info(message),
      })
      : null;
    if (ownScreenManagedRouter) {
      for (const [viewId, origin] of ownScreenTrackedViewOrigins) {
        ownScreenManagedRouter.bindViewOrigin(viewId, origin);
      }
      ownScreenViewOriginBindHook = (viewId, origin) => ownScreenManagedRouter.bindViewOrigin(viewId, origin);
      ownScreenViewOriginUnbindHook = (viewId, origin) => ownScreenManagedRouter.unbindViewOrigin(viewId, origin);
    }
    const ownScreenFetchManagedConsole = ownScreenRegistry
      ? createOwnScreenManagedConsoleFetcher({
        getConnection: (connectionId) => ownScreenRegistry.get(connectionId),
        getManagedConnection: managedConnectionFor,
        buildHeaders: (origin, managed) => ({
          ...browserJsonHeaders(origin),
          ...(managed ? managedBrowserHeaders(managed) : {}),
        }),
        fetch: consoleFetch,
      })
      : null;
    let ownScreenAppearanceScheme: "dark" | "light" = entryPalette?.scheme ?? "dark";
    let ownScreenAppearanceForeground: string | undefined;
    ownScreenChrome = ownScreenMode && ownScreenPageSlots && ownScreenRegistry && ownScreenRelay && ownScreenFetchManagedConsole
      ? createOwnScreenChromeController({
        platform: process.platform,
        lang: () => ((desktopState.locale.load() ?? entryLanguage).toLowerCase().startsWith("ko") ? "ko" : "en"),
        pageSlots: ownScreenPageSlots,
        getConnectionInfo: (connectionId) => {
          const rec = ownScreenRegistry.get(connectionId);
          if (!rec) return null;
          return {
            connectionId: rec.id,
            managed: rec.managedKey !== null,
            origin: rec.origin,
            serverIdentity: {
              origin: rec.origin,
              host: rec.hostname,
              port: rec.port,
              fingerprint: rec.fingerprint,
              displayLabel: rec.label,
            },
          };
        },
        fetchManagedConsole: ownScreenFetchManagedConsole,
        createRemoteFetch: (connectionId) => createRelayBackedRemoteFetch(connectionId, ownScreenRelay.handler),
        getWindowMetrics: (windowId) => {
          if (windowId === ownScreenMainWindowId && window && !window.isDestroyed()) {
            const zoom = window.consoleContents.isDestroyed() ? 1 : window.consoleContents.getZoomFactor();
            const fullScreen = window.base.isFullScreen();
            return {
              zoom,
              cutouts: fullScreen ? { leading: 0, trailing: 0 } : null,
            };
          }
          const detachedInfo = ownScreenPageSlots.getDetachedWindowBoundsInfo(windowId);
          const detachedShell = ownScreenDetachedShells.get(windowId);
          const fullScreen = detachedShell && !detachedShell.base.isDestroyed() ? detachedShell.base.isFullScreen() : false;
          return {
            zoom: detachedInfo?.zoom ?? 1,
            cutouts: fullScreen ? { leading: 0, trailing: 0 } : null,
          };
        },
        emitHostRequest: (payload) => {
          screenBridge?.emit("pages.hostRequest", payload);
        },
        emitAttachment: (payload) => {
          screenBridge?.emit("pages.attachment", payload);
        },
        openExternal: (url) => {
          void shell.openExternal(url);
        },
        stripStore: desktopState.browserStrip,
        viewerQualityStore: desktopState.browserViewer,
        pickRemoteFiles: pickRemoteUploadFiles,
        runLocalPasswordAction: async (surface, action, username, origin) => {
          if (!ownScreenManagedRouter?.promptForSurface(surface, browserPasswordAgent.prompt())) return;
          await browserPasswordAgent.chromeAction(action, username, origin);
        },
        setPasswordReveal: (surface, windowId, promptId, rect) => {
          const targetBase = windowId === ownScreenMainWindowId
            ? (window && !window.isDestroyed() ? window.base : null)
            : (ownScreenDetachedShells.get(windowId)?.base ?? null);
          const targetContents = windowId === ownScreenMainWindowId
            ? (window && !window.isDestroyed() ? window.consoleContents : null)
            : (ownScreenDetachedShells.get(windowId)?.consoleContents ?? null);
          ownScreenPasswordReveal?.update({
            surface,
            windowId,
            promptId,
            rect,
            prompt: ownScreenManagedRouter?.promptForSurface(surface, browserPasswordAgent.prompt()) ?? null,
            zoom: targetContents && !targetContents.isDestroyed() ? targetContents.getZoomFactor() : 1,
            viewportBounds: targetBase && !targetBase.isDestroyed() ? targetBase.getContentBounds() : null,
            style: {
              scheme: ownScreenAppearanceScheme,
              ...(ownScreenAppearanceForeground ? { foreground: ownScreenAppearanceForeground } : {}),
            },
          });
        },
        hidePasswordRevealForSurface: (surface) => {
          ownScreenPasswordReveal?.clearForSurface(surface);
        },
        onManagedSurfaceClosed: (_surface, leaseId) => {
          browserHost.relaySurface({ id: leaseId, status: "closed" });
        },
        log: (message) => logger.info(message),
      })
      : null;
    const ownScreenBrowserDisplays = new Map<string, BrowserSurfaceHost>();
    ownScreenManagedOriginHook = ownScreenMode
      ? () => {
        if (ownScreenActiveManagedSurface) {
          const rec = ownScreenRegistry?.get(ownScreenActiveManagedSurface.connectionId);
          if (rec && rec.managedKey !== null && rec.origin) return rec.origin;
          return null;
        }
        return localConsoleOrigin;
      }
      : null;
    ownScreenZoomAppliedHook = ownScreenMode
      ? (zoom) => {
        ownScreenPageSlots?.notifyMainWindowZoomChanged(zoom);
        ownScreenChrome?.notifyWindowMetricsChanged(ownScreenMainWindowId);
      }
      : null;
    ownScreenManagedSurfaceApplyHook = ownScreenChrome
      ? (surfaceRef, surface, chrome, origin) => {
        ownScreenChrome?.applyManagedSurface(surfaceRef, surface, chrome, origin);
      }
      : null;
    ownScreenManagedSurfaceConcealHook = ownScreenChrome
      ? (surfaceRef) => {
        ownScreenChrome?.concealManagedSurface(surfaceRef);
      }
      : null;
    ownScreenPasswordPromptHook = ownScreenManagedRouter
      ? (prompt) => {
        ownScreenManagedRouter.syncPasswordPrompt(prompt);
      }
      : null;
    ownScreenBrowserDisplayFor = ownScreenPageSlots && ownScreenManagedRouter
      ? (origin) => {
        const surface = ownScreenManagedRouter.resolveSurfaceForOrigin(origin);
        if (!surface) return null;
        const displayKey = `${surface.connectionId}\0${surface.surfaceId}`;
        let host = ownScreenBrowserDisplays.get(displayKey);
        if (!host) {
          host = ownScreenPageSlots.createBrowserSurfaceHost(surface);
          ownScreenBrowserDisplays.set(displayKey, host);
        }
        return { surface, host };
      }
      : null;
    const ownScreenController = ownScreenMode && ownScreenChrome
      ? createOwnScreenController({
        platform: process.platform,
        appVersion: app.getVersion(),
        initialLocale: entryLanguage,
        ...(chromeBand !== undefined ? { initialBandHeight: chromeBand } : {}),
        deviceStorage: ownScreenDeviceStorage!,
        desktopState,
        openExternal: (external) => shell.openExternal(external),
        getWindow: () => window,
        ...(ownScreenRegistry && ownScreenRelay && ownScreenJoinExecutor && ownScreenSocketRelay && ownScreenManagedLifecycle
          ? {
            connections: {
              registry: ownScreenRegistry,
              relay: ownScreenRelay,
              joinExecutor: ownScreenJoinExecutor,
              socketRelay: ownScreenSocketRelay,
              managedLifecycle: ownScreenManagedLifecycle,
            },
          }
          : {}),
        ...(ownScreenPageSlots ? { pages: ownScreenPageSlots } : {}),
        chrome: ownScreenChrome,
        onBandChanged: (nextBand) => {
          chromeBand = nextBand;
          refreshNativeChrome();
        },
        onLocaleChanged: () => {
          ownScreenChrome?.notifyLocaleChanged();
        },
        onAppearanceChanged: (appearance, backdropTransparent) => {
          ownScreenAppearanceScheme = appearance.scheme;
          const hex = /^#(?:[\da-f]{6}|[\da-f]{8})$/iu;
          if (!hex.test(appearance.background) || !hex.test(appearance.foreground)) {
            logger.info("own-screen onAppearanceChanged ignored non-sRGB-hex color; keeping last valid overlay");
            return;
          }
          ownScreenAppearanceForeground = appearance.foreground;
          const color = backdropTransparent ? "#00000000" : appearance.background;
          const symbolColor = appearance.foreground;
          overlayRefresher?.applyOverlay({
            color,
            symbolColor,
            height: ownScreenController?.currentBandHeight() ?? (chromeBand ?? CONVERSATION_TOP_ROW),
          });
        },
        publishShellHome: (origin) =>
          ownScreenHomeRepublisher ? ownScreenHomeRepublisher.noteActiveOrigin(origin) : publishShellHome(origin),
        onHomeServerRegistered: () => {
          logger.info("own-screen registered home server connection seam");
        },
        updatesEnabled: isPackaged || Boolean(process.env.FLEET_DESKTOP_DEV_UPDATE_FEED),
        log: (message) => logger.info(message),
      })
      : null;
    const ownScreenExtraTopicPolicies = new Map<string, BridgeTopicPolicy>([
      ["detached.themeChanged", { audience: "detached" }],
      ["detached.localeChanged", { audience: "detached" }],
      ["detached.fontsScaleChanged", { audience: "detached" }],
    ]);
    screenBridge = ownScreenController
      ? createScreenBridge({
        getBootstrap: (role, caller) =>
          role === "detached"
            ? ownScreenController.getDetachedBootstrapData(caller)
            : ownScreenController.getBootstrapData(),
        handlers: ownScreenController.handlers,
        extraTopicPolicies: ownScreenExtraTopicPolicies,
        log: (message) => logger.info(message),
      })
      : null;
    const unsubOwnScreenRegistry = ownScreenRegistry && screenBridge
      ? ownScreenRegistry.subscribe(() => {
        screenBridge?.emit("connections.changed", {
          all: toBridgeConnectionRecords(ownScreenRegistry.listProjections()),
          homeId: ownScreenRegistry.homeId(),
        });
      })
      : null;
    const ownScreenExternalAdd = ownScreenJoinExecutor && screenBridge
      ? createExternalAccessLinkCoordinator({
        joinExecutor: ownScreenJoinExecutor,
        onBeforeHandleLink: async () => {
          await lifecycle.show();
        },
        emitExternalAdd: (result) => {
          screenBridge?.emit("connections.externalAdd", result);
        },
        log: (message) => logger.info(message),
      })
      : null;
    ownScreenExternalAddHook = ownScreenExternalAdd ? (link) => ownScreenExternalAdd.enqueue(link) : null;
    let detachScreenBridge: (() => void) | null = null;
    let unbindOwnScreenWindow: (() => void) | null = null;
    ownScreenDisposeHook = (): void => {
      ownScreenWslSyncHook = null;
      ownScreenExternalAdd?.markDocumentNotReady();
      ownScreenExternalAddHook = null;
      ownScreenManagedLifecycle?.dispose();
      ownScreenSocketRelay?.dispose();
      ownScreenRelay?.dispose();
      ownScreenHomeObserveHook = null;
      ownScreenHomeRepublisher?.dispose();
      unsubOwnScreenRegistry?.();
      detachScreenBridge?.();
      detachScreenBridge = null;
      detachMainChromeTarget?.();
      detachMainChromeTarget = null;
      unbindOwnScreenWindow?.();
      unbindOwnScreenWindow = null;
      unregisterMainPopupPool?.();
      unregisterMainPopupPool = null;
      ownScreenMainPopupPool?.dispose();
      ownScreenMainPopupPool = null;
      ownScreenPasswordPromptHook = null;
      ownScreenViewOriginBindHook = null;
      ownScreenViewOriginUnbindHook = null;
      ownScreenManagedRouter?.clear();
      ownScreenTrackedViewOrigins.clear();
      ownScreenManagedSurfaceApplyHook = null;
      ownScreenManagedSurfaceConcealHook = null;
      ownScreenManagedOriginHook = null;
      ownScreenZoomAppliedHook = null;
      ownScreenBrowserDisplayFor = null;
      ownScreenActiveManagedSurface = null;
      ownScreenActiveManagedDisplay = null;
      ownScreenBrowserDisplays.clear();
      ownScreenPasswordReveal?.disposeAll();
      detachOwnScreenPasswordRevealSession?.();
      ownScreenChrome?.dispose();
      ownScreenChrome = null;
      ownScreenDetachedShells.clear();
      ownScreenPageSlots?.dispose();
      screenBridge?.dispose();
      ownScreenController?.dispose();
    };
    ownScreenCutoutsHook = ownScreenController ? () => ownScreenController.notifyCutoutsChanged() : null;

    const launch = createLaunchController({
      createWindow: async () => {
        const initialWindow = resolveInitialWindow(
          desktopState.window.load(),
          screen.getAllDisplays().map((display) => display.workArea),
          screen.getPrimaryDisplay().workArea,
        );
        const createdWindow = createSecureShellWindow(BaseWindow, WebContentsView, {
          iconPath: desktopResources.iconPath,
          platform: process.platform,
          bounds: initialWindow.bounds,
          ...(entryPalette ? { backgroundColor: entryPalette.canvas } : {}),
          ...(rememberedTheme ? { titleBarOverlay: rememberedTheme.titleBarOverlay } : {}),
          ...(chromeBand !== undefined ? { chromeBand } : {}),
          ...(ownScreenSession ? { screenPreloadPath: desktopResources.screenPreloadPath, screenSession: ownScreenSession } : {}),
        });
        window = createdWindow;
        ownScreenController?.resetSignalReady();
        // maximize()는 숨은 창도 먼저 띄우므로 첫 show 뒤에 건다.
        if (initialWindow.maximized) createdWindow.base.once("show", () => createdWindow.base.maximize());
        trackWindowState(createdWindow.base, desktopState.window);
        consoleFullscreen = createFullscreenController(createdWindow.base);
        overlayRefresher = process.platform === "win32"
          ? createTitleBarOverlayRefresher(createdWindow.base, {
            screen,
            initialOverlay: rememberedTheme?.titleBarOverlay ?? INITIAL_WINDOWS_TITLE_BAR_OVERLAY,
            getZoomFactor: () => createdWindow.consoleContents.getZoomFactor(),
            inset: () => (ownScreenMode ? 0 : browserSurface.captionInset("pane")),
          })
          : null;
        createdWindow.base.once("closed", () => {
          ownScreenExternalAdd?.markDocumentNotReady();
          ownScreenRelay?.cancelAll();
          ownScreenSocketRelay?.closeForSender(createdWindow.consoleContents);
          detachScreenBridge?.();
          detachScreenBridge = null;
          detachMainChromeTarget?.();
          detachMainChromeTarget = null;
          ownScreenPasswordReveal?.clearForWindow(ownScreenMainWindowId);
          unbindOwnScreenWindow?.();
          unbindOwnScreenWindow = null;
          unregisterMainPopupPool?.();
          unregisterMainPopupPool = null;
          ownScreenMainPopupPool?.dispose();
          ownScreenMainPopupPool = null;
          ownScreenController?.dispose();
          cancelComputerCapture?.();
          cancelComputerCapture = null;
          themeSynchronizer.stop();
          supervisedConsoleUpdates.stop();
          browserViewer?.stop();
          browserHost.stopAll();
          consoleFullscreen?.stop();
          consoleFullscreen = null;
          windowCommands.stop();
          windowCommandOrigin = null;
          switchHold.release("window_closed");
          overlayRefresher?.stop();
          overlayRefresher = null;
          picker.close();
          consoleSection.close();
          // BaseWindow closed does not destroy child WebContentsView renderers — close explicitly.
          dismissStartupEntry();
          try {
            if (!createdWindow.consoleContents.isDestroyed()) createdWindow.consoleContents.close();
          } catch { /* already torn down */ }
          window = null;
          policy = null;
          consoleShown = false;
        });
        controls.attachWindow(createdWindow);
        lifecycle.attachWindow(createdWindow);
        if (ownScreenController && screenBridge) {
          ownScreenMainWindowId = "main";
          unregisterMainPopupPool?.();
          ownScreenMainPopupPool?.dispose();
          ownScreenMainPopupPool = createPopupLayerPool<WebContentsView>({
            windowId: ownScreenMainWindowId,
            openerContents: createdWindow.consoleContents,
            hostWindow: createdWindow.base,
            getContentBounds: () => createdWindow.base.getContentBounds(),
            getZoomFactor: () =>
              (createdWindow.consoleContents.isDestroyed() ? 1 : createdWindow.consoleContents.getZoomFactor()),
            createSlotView: (_slot, opts, sanitized) =>
              createElectronPopupSlotView(WebContentsView, opts, sanitized),
            setPopupPool: (next) => createdWindow.stack.setPopupPool(next),
            log: (message) => logger.info(message),
          });
          unregisterMainPopupPool = ownScreenPopupPools?.register(ownScreenMainWindowId, ownScreenMainPopupPool) ?? null;
          applyOwnScreenWindowPolicy(createdWindow.consoleContents, {
            allowPopupWindowOpen: (details) => ownScreenMainPopupPool?.handleWindowOpen(details) ?? null,
            onPermissionDenied: (permission, phase) => logger.info(`own-screen permission ${phase} denied permission=${permission}`),
          });
          detachScreenBridge = screenBridge.attach(createdWindow.consoleContents, {
            role: "main",
            windowId: ownScreenMainWindowId,
          });
          detachMainChromeTarget?.();
          detachMainChromeTarget = ownScreenChrome
            ? ownScreenChrome.attachMainWindow(ownScreenMainWindowId, (_topic, snapshot) => {
              screenBridge?.emit("chrome.snapshot", snapshot, { windowId: ownScreenMainWindowId, surface: snapshot.surface });
            })
            : null;
          unbindOwnScreenWindow = ownScreenController.bindWindow(createdWindow, screenBridge);
          createdWindow.consoleContents.on("did-start-navigation", (_event, _url, _isInPlace, isMainFrame) => {
            if (isMainFrame) {
              ownScreenExternalAdd?.markDocumentNotReady();
              ownScreenRelay?.cancelAll();
              ownScreenSocketRelay?.closeForSender(createdWindow.consoleContents);
            }
          });
          createdWindow.consoleContents.on("render-process-gone", () => {
            ownScreenExternalAdd?.markDocumentNotReady();
            ownScreenRelay?.cancelAll();
            ownScreenSocketRelay?.closeForSender(createdWindow.consoleContents);
          });
          createdWindow.consoleContents.on("did-navigate", (_event, url) => {
            if (isDesktopAppOrigin(url)) controls.onConsoleCommitted(createdWindow.consoleContents);
          });
        } else {
          policy = applyWindowPolicy(createdWindow.consoleContents, async (external) => shell.openExternal(external), {
            onPermissionDenied: (permission, phase) => logger.info(`window permission ${phase} denied permission=${permission}`),
            confirmRemoteLocalFonts: async (origin) => !createdWindow.isDestroyed()
              && (await withOwnModal(createdWindow.base, () => dialog.showMessageBox(createdWindow.base, localFontsConsentDialog(origin)))).response === 1,
          });
          cancelComputerCapture = installComputerCapture(createdWindow.consoleContents, managedCaptureOrigin, (message) => logger.info(message),
            computerUseHelper.platformVersion === 1 && computerUseHelper.executable
              ? { executable: computerUseHelper.executable, env: computerUseHelper.env } : undefined);
          consoleSection.attach(createdWindow.consoleContents);
          bridge.attach(createdWindow.consoleContents);
          // 붙잡아 둔 옛 화면 아래의 렌더러가 죽었다 — 판만 남기지 않는다.
          createdWindow.consoleContents.on("render-process-gone", () => switchHold.release("render_gone"));
          createdWindow.consoleContents.on("did-navigate", (_event, url) => {
            // 창이 어디로 옮겨 가든 덮개는 따라가지 않는다 — 새 콘솔 위에 남은 옛 목록은 거짓말이다.
            picker.close();
            // 셸이 넘긴 항해는 도착 전에 게시했다. 그 밖의 도착 — 새로고침, 재기동한 콘솔로 화면이 스스로
            // 되돌아온 경우 — 는 여기서 게시한다. 재기동한 콘솔은 앞선 게시를 잊었기 때문이다.
            let origin: string;
            try { origin = new URL(url).origin; } catch { return; }
            if (!isConsoleOrigin(origin) || policy?.currentConsoleOrigin() !== origin) return;
            controls.onConsoleCommitted(createdWindow.consoleContents);
            void republishShellHomeOnArrival({
              publish: publishShellHome,
              stillAt: (at) => !createdWindow.isDestroyed() && policy?.currentConsoleOrigin() === at,
            }, origin).then((outcome) => {
              if (outcome !== "accepted") logger.error(`shell home republish after arrival ended outcome=${outcome} origin=${origin}`);
            });
          });
        }
        createdWindow.consoleContents.on("before-input-event", (event) => { if (startupEntry) event.preventDefault(); });
        createdWindow.consoleContents.on("zoom-changed", (_event, zoomDirection) => {
          controls.zoomChanged(createdWindow.consoleContents, zoomDirection);
          refreshNativeChrome();
          ownScreenController?.notifyCutoutsChanged();
          ownScreenPageSlots?.notifyMainWindowZoomChanged(createdWindow.consoleContents.getZoomFactor());
          ownScreenChrome?.notifyWindowMetricsChanged(ownScreenMainWindowId);
          browserHost.refresh();
        });
        // 칸의 자리와 페이지 자리는 이 셸이 정한다 — 창 크기가 바뀌면 같은 틱에 Console·크롬·페이지를 함께 다시 놓는다.
        createdWindow.base.on("resize", () => {
          const bounds = createdWindow.stack.layoutConsole();
          startupEntry?.setBounds(bounds);
          ownScreenPageSlots?.notifyMainWindowResized();
          ownScreenChrome?.notifyWindowMetricsChanged(ownScreenMainWindowId);
          browserHost.refresh();
        });
        // 시작 시 복원되는 줌은 이벤트를 내지 않는다 — 로드가 끝난 자리에서 네이티브 크롬의 기하를 재확인한다.
        createdWindow.consoleContents.on("did-finish-load", () => {
          refreshNativeChrome();
          ownScreenController?.notifyCutoutsChanged();
          if (ownScreenChrome) {
            detachMainChromeTarget?.();
            detachMainChromeTarget = ownScreenChrome.attachMainWindow(ownScreenMainWindowId, (_topic, snapshot) => {
              screenBridge?.emit("chrome.snapshot", snapshot, { windowId: ownScreenMainWindowId, surface: snapshot.surface });
            });
            ownScreenChrome.notifyWindowMetricsChanged(ownScreenMainWindowId);
          }
        });
        // 스냅·최대화 전환(Win+Shift+화살표 등)은 moved 없이 모니터를 건널 수 있다 — 게이트가
        // no-op이므로 상태 전환마다 배율 정합을 재확인해도 비용이 없다.
        createdWindow.base.on("maximize", () => refreshNativeChrome());
        createdWindow.base.on("unmaximize", () => refreshNativeChrome());
        createdWindow.base.on("restore", () => refreshNativeChrome());
        refreshNativeUpdateActions?.();
        startupEntry = createEntryView();
        startupEntry.setBounds(createdWindow.stack.layoutConsole());
        // attached/nonzero 뷰에서 먼저 적재해야 프레임이 멎지 않는다. 최상단 판이 아래 Console로의 입력을 막는다.
        createdWindow.stack.presentVeil(startupEntry);
        await startupEntry.webContents.loadFile(desktopResources.entryPagePath);
        startupEntry.webContents.focus();
        return createdWindow;
      },
      ...(ownScreenController ? {
        screenUrl: DESKTOP_SCREEN_ENTRY_URL,
        waitForScreenReady: async () => {
          const signaled = await ownScreenController.waitForSignalReady(3_000);
          logger.info(`own-screen signalReady ${signaled ? "received" : "timed out; continuing dismiss"}`);
          ownScreenExternalAdd?.markDocumentReady();
        },
      } : {}),
      dev: !isPackaged,
      lang: entryLanguage,
      desktopVersion: app.getVersion(),
      consoleVersion: () => isPackaged ? readInstalledVersion(runtimePaths.latest) : null,
      palette: () => entryPalette,
      // 진입 화면은 제 배율(대개 1)로 그려지고 Console 배율은 넘겨받은 뒤에야 적용된다(controls.onConsoleLoaded) —
      // 그래서 넘겨받을 배율은 지금 창이 아니라 저장된 줌에서 읽는다.
      zoom: () => window && !window.isDestroyed()
        ? { page: startupEntry?.webContents.getZoomFactor() ?? window.consoleContents.getZoomFactor(), console: zoomFactorForLevel(zoomState.load()) }
        : undefined,
      entryContents: () => startupEntry?.webContents,
      brandTarget: async () => {
        if (!window || window.isDestroyed()) return undefined;
        startupEntry?.webContents.focus();
        const target = await measureBrandTarget(window.consoleContents);
        logger.info(`entry brand target ${target ? JSON.stringify(target) : "unavailable; using fallback"}`);
        return target;
      },
      dismissEntry: dismissStartupEntry,
      handoffOrigin: (origin) => {
        localConsoleOrigin = origin;
        if (ownScreenController) {
          // 집 Console 기동·채택 결과를 "집 서버 연결 등록" 이음매와 연결 명부·수명 다리에 넘긴다.
          if (ownScreenManagedLifecycle) {
            ownScreenManagedLifecycle.notifyHomeRecovered(origin, "self-recovery");
          } else {
            ownScreenRegistry?.registerHome({ origin });
          }
          ownScreenController.registerHomeServerConnection({ origin });
          controls.handoffStarted();
          placeTrafficLights();
          void followSupervisedConsoleUpdates().catch((error: unknown) => {
            logger.error(`own-screen supervised console updates follow failed: ${describeError(error)}`);
          });
          void syncManagedBrowsers(origin);
          return;
        }
        policy?.activateConsoleOrigin(origin);
        controls.handoffStarted();
        placeTrafficLights();
        void publishShellHome(origin);
      },
      ...(ownScreenController ? {} : { synchronizeTheme: (origin: string) => followConsole(origin, () => true, true) }),
      // 프로그램이 건 줌은 zoom-changed를 내지 않는다 — 저장 줌을 건 뒤 신호등을 실제 줌에 다시 맞춘다(Windows 오버레이는 손대지 않는다).
      onConsoleLoaded: () => { consoleShown = true; controls.onConsoleLoaded(); placeTrafficLights(); ownScreenController?.notifyCutoutsChanged(); ownScreenExternalAdd?.markDocumentReady(); },
      onFirstRunFailure: async () => showFirstRunFailure(),
      onWindowReady: (push) => { pushRuntimeProgress = push; },
      pushEntry: pushEntrySnapshot,
      startOrAdopt: (report) => startHomeConsole(report),
    });
    return launch.start() as Promise<DesktopShellWindow>;
  }, () => farewell.run(async () => {
    ownScreenDisposeHook?.();
    ownScreenDisposeHook = null;
    if (browserSyncTimer) clearInterval(browserSyncTimer);
    browserSyncTimer = null;
    cancelComputerCapture?.();
    browserViewer?.stop();
    browserHost.stopAll();
    remoteShell.cleanupAll();
    bridge.dispose();
    wslConsoles?.unwatch();
    // Quit ends the WSL Consoles this Desktop manages together with its own, each through its stop request.
    await Promise.all([computerUseHost?.stop(), supervisor.stop(), wslConsoles?.stopAll(), persistOpenProfileSessionCookies()]);
  }));
  const consoleRelaunch = isPackaged
    ? createConsoleRelaunchController({
      currentVersion: () => readInstalledVersion(runtimePaths.latest) ?? "",
      prepareToQuit: () => lifecycle.prepareToQuit(),
      relaunch: () => app.relaunch(),
      quit: () => app.quit(),
    })
    : createNoopConsoleRelaunchController();
  // 종료 준비가 실패하면 앱은 그대로 남고 다음 요청을 다시 받는다. 그 실패는 진단 기록에만 남긴다.
  applyDelegatedUpdate = (version) => {
    void consoleRelaunch.applyRequested(version).catch((error: unknown) => logger.error(`console relaunch failed: ${describeError(error)}`));
  };
  // 갱신기는 패키징된 앱에서만 산다. 개발 실행에서는 갱신 소스를 직접 지정했을 때만 깨어난다 —
  // 이 동선을 눈으로 확인하려면 어딘가에서 한 번은 실제로 밟아 봐야 하기 때문이다.
  const developmentConfigPath = isPackaged ? undefined : writeDevelopmentUpdateConfig(app.getPath("userData"), process.env.FLEET_DESKTOP_DEV_UPDATE_FEED, logger);
  shellUpdater = isPackaged || developmentConfigPath
    ? createShellUpdater({
      updater: autoUpdater,
      currentVersion: () => app.getVersion(),
      publish: (snapshot) => { publishShellUpdate(snapshot); refreshNativeUpdateActions?.(); },
      log: (message) => logger.error(message),
      prepareToQuit: () => lifecycle.prepareToQuit(),
      ...(developmentConfigPath ? { developmentConfigPath } : {}),
    })
    : null;
  const updates: NativeUpdateActions = shellUpdater === null
    ? createDisabledNativeUpdateActions()
    : {
      enabled: () => true,
      stage: () => shellUpdater?.snapshot().stage ?? "idle",
      version: () => shellUpdater?.snapshot().version ?? null,
      check: () => { void shellUpdater?.check(); },
      download: () => { void shellUpdater?.download(); },
      restart: () => { void shellUpdater?.restart(); },
    };
  const actions = {
    show: () => { void lifecycle.show(); },
    quit: () => { void lifecycle.quit(); },
    diagnostics: () => { void shell.openPath(path.join(app.getPath("userData"), "logs")); },
    // 줌이 바뀌면 떠 있는 호스트 목록을 걷는다 — 판을 매단 칩이 어디로 갔는지는 아래 콘솔만 안다.
    zoomIn: () => { picker.close(); controls.zoomIn(); refreshNativeChrome(); ownScreenCutoutsHook?.(); },
    zoomOut: () => { picker.close(); controls.zoomOut(); refreshNativeChrome(); ownScreenCutoutsHook?.(); },
    actualSize: () => { picker.close(); controls.actualSize(); refreshNativeChrome(); ownScreenCutoutsHook?.(); },
    reloadConsole: () => controls.reloadConsole(),
    consoleReady: () => controls.consoleReady(),
    updates,
  };
  trayHolder.current = createDesktopTray(process.platform, Tray, desktopResources, actions);
  refreshNativeUpdateActions = () => {
    installApplicationMenu(Menu, actions, process.platform, window && !window.isDestroyed() ? window.base : undefined);
    // macOS에서는 context menu가 좌클릭을 가로채므로, 클릭으로 창을 표시하는 트레이에 메뉴를 절대 붙이지 않는다.
    if (shouldConfigureTray(process.platform) && trayHolder.current) configureTray(trayHolder.current, Menu, actions);
  };
  refreshNativeUpdateActions();
  await lifecycle.start();
  // 링크는 창을 하나 더 만들지 않는다 — 새 셸(`--own-screen`)은 메인 `add()` + `connections.externalAdd`로,
  // 구 셸은 이미 떠 있는 Console의 remote-bridge 경로로 넘긴다.
  deliverAccessLink = (link) => {
    if (ownScreenMode) {
      ownScreenExternalAddHook?.(link);
      return;
    }
    void lifecycle.show()
      .then(() => bridge.receiveLink(link))
      .catch((error: unknown) => bridge.report(error));
  };
  for (const link of pendingAccessLinks.splice(0)) deliverAccessLink(link);
  receiveAccessLink(findAccessLinkArgument(process.argv));
  // 고정 주기 확인. 주기를 사용자가 바꾸는 설정은 두지 않는다 — 확인은 값싸고, 조절 가능한 주기는
  // "왜 아직 안 왔나"라는 질문만 하나 더 만든다. 지금 확인하고 싶은 사람에게는 화면의 직접 확인이 있다.
  if (shellUpdater) {
    void shellUpdater.check();
    setInterval(() => { void shellUpdater?.check(); }, 60 * 60 * 1_000);
  }
}

async function resolvePackagedRuntime(runtimePaths: ReturnType<typeof resolveRuntimePaths>, releases: ReturnType<typeof createReleaseChecker>, progress: RuntimeProgress, logger: DesktopLogger): Promise<SidecarRuntime> {
  try {
    await progress("checking");
    const manifest = JSON.parse(fs.readFileSync(path.resolve(sourceDirectory, "build", "node-runtime.json"), "utf8")) as NodeRuntimeManifest;
    const engine = readConsoleNodeEngine(runtimePaths.latest);
    if (!satisfiesNodeEngine(manifest.version, engine)) throw new Error("managed_node_engine_unsupported");
    // isValid 판정 전에 reconcile을 먼저 돌려, 교체 중 종료로 node가 사라지고 node.rollback만 남은 경우
    // 다운로드(오프라인 시 실패)로 가기 전에 유효한 이전 런타임을 복원한다(console latest.rollback과 대칭).
    await reconcileNodeRuntime(runtimePaths.node);
    if (!(await isManagedNodeRuntimeValid(runtimePaths.node, manifest, process.platform))) {
      await progress("node", undefined, 0);
      await bootstrapNodeRuntime({ destination: runtimePaths.node, manifest, platform: process.platform, architecture: process.arch });
    }
    await reconcileConsoleInstallations(runtimePaths, createInstallerFileSystem());
    const installedVersion = readInstalledVersion(runtimePaths.latest);
    if (installedVersion) await repairConsoleNativeExecutables(runtimePaths.latest, process.platform, process.arch, createInstallerFileSystem());
    const result = await releases.check(installedVersion ?? "");
    const decision = selectPackagedConsoleProcurement(result, installedVersion);
    if (decision.action === "refuse") throw new Error("console_runtime_unavailable");
    if (decision.action === "install") {
      await progress("installing", `Fleet Console ${decision.release.version}`, 0);
      try {
        await installConsole({ paths: runtimePaths, nodeRoot: runtimePaths.node, packageName: PACKAGE_NAME, release: decision.release, allowExperimentVersion: readConsoleReleaseTagOverride(process.env).kind === "tag", nodeRuntimeVersion: manifest.version, platform: process.platform });
      } catch (error) {
        if (!installedVersion) throw error;
        await progress("offline", "install-failed");
      }
    } else if (decision.unavailable) {
      await progress("offline", "unreachable");
    }
    const serviceVersion = readInstalledVersion(runtimePaths.latest);
    if (!serviceVersion) throw new Error("console_runtime_unavailable");
    if (!satisfiesNodeEngine(manifest.version, readConsoleNodeEngine(runtimePaths.latest))) throw new Error("managed_node_engine_unsupported");
    return { nodePath: path.join(runtimePaths.node, process.platform === "win32" ? "node.exe" : "bin/node"), cliPath: path.join(runtimePaths.latest, "dist", "cli.mjs"), serviceRoot: runtimePaths.latest, serviceVersion };
  } catch (error) {
    // 실제 원인(cause 체인·npm lifecycle의 stderr 등)을 로그 파일에 남긴 뒤, 조달 불가를 상위로 알린다.
    // console_runtime_unavailable로 감쌀 때도 cause를 보존해 상위 핸들러/telemetry가 원인을 추적할 수 있게 한다.
    logger.error(`console runtime procurement failed: ${describeError(error)}`);
    if (!readInstalledVersion(runtimePaths.latest)) throw new Error("console_runtime_unavailable", { cause: error });
    throw error;
  }
}

/** Development isolation only: extra variables for a managed WSL Console, as a JSON object of plain strings. */
function readDevelopmentWslEnvironment(raw: string | undefined): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  } catch { return {}; }
}

function createInstallerFileSystem(): Parameters<typeof reconcileConsoleInstallations>[1] {
  const dependencies = createConsoleInstallerDependencies();
  return dependencies.fileSystem;
}

async function showFirstRunFailure(): Promise<boolean> {
  const result = await dialog.showMessageBox({ type: "error", title: "Fleet Console setup failed", message: "Fleet Console could not be installed.", detail: "Check your connection and retry; nothing was left half-installed.", buttons: ["Retry", "Quit"], defaultId: 0, cancelId: 1 });
  if (result.response === 0) return true;
  app.quit();
  return false;
}

/**
 * 개발 실행의 갱신 설정. 체크아웃 안이 아니라 이 실행의 userData에 쓴다 — 저장소에 남는 파일이
 * 되어서는 안 되고, 데이터 디렉터리를 갈아 끼우면 이 설정도 함께 갈린다.
 */
function writeDevelopmentUpdateConfig(userDataDirectory: string, feedUrl: string | undefined, logger: DesktopLogger): string | undefined {
  if (!feedUrl) return undefined;
  try {
    const configPath = path.join(userDataDirectory, "dev-app-update.yml");
    fs.writeFileSync(configPath, `provider: generic\nurl: ${feedUrl}\n`, { mode: 0o600 });
    return configPath;
  } catch (error) {
    logger.error(`development update config unavailable: ${describeError(error)}`);
    return undefined;
  }
}

function readBootLogDirectory(): string | null {
  try {
    return path.join(app.getPath("userData"), "logs");
  } catch {
    return null;
  }
}

function logBootFailure(error: unknown): void {
  try {
    const logger = bootLogger ?? createDesktopLogger(path.join(app.getPath("userData"), "logs"));
    logger.error(`bootstrap failed: ${describeError(error)}`);
  } catch {
    // 로깅 자체의 실패가 종료 처리를 막아서는 안 되므로 무시한다.
  }
}

function readInstalledVersion(root: string): string | null {
  try {
    const packageJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as { version?: unknown };
    return typeof packageJson.version === "string" ? packageJson.version : null;
  } catch {
    return null;
  }
}

function readConsoleNodeEngine(root: string): string | null {
  try {
    const packageJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as { engines?: { node?: unknown } };
    return typeof packageJson.engines?.node === "string" ? packageJson.engines.node : null;
  } catch {
    return null;
  }
}
