import { MAX_COMMODORE_MESSAGE_IMAGES } from "@fleet-console/protocol/features/commodore/shared/contracts/attachment-budget";
import { createHash } from "node:crypto";
import { CONSOLE_UPDATE_CAPABILITY } from "@fleet-console/protocol/api/contract";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { app, BaseWindow, BrowserWindow, clipboard, dialog, globalShortcut, Menu, nativeImage, powerMonitor, protocol, safeStorage, screen, session, shell, systemPreferences, Tray, WebContentsView, type Session, type WebContents } from "electron";

import { recoverConsoleLockSlot } from "@fleet-console/lifecycle";
import { DESKTOP_BROWSER_CLEAR_PROFILE, DESKTOP_BROWSER_FRAME_MAX_BYTES, DESKTOP_BROWSER_PROFILE_ID, REMOTE_FILE_CHOOSER_MAX_FILE_BYTES, REMOTE_FILE_CHOOSER_MAX_FILES, REMOTE_FILE_CHOOSER_MAX_TOTAL_BYTES, type DesktopBrowserPlatform, type RemoteBrowserUploadFile, type ViewerCaptureProfile } from "@fleet-console/protocol/desktop";
import { FLEET_CORE_PACKAGE_NAME, FLEET_CORE_RELEASE_ASSETS, readConsoleReleaseTagOverride } from "@fleet-console/protocol/release";

import { autoUpdater } from "electron-updater";

import type { CompanionPickedImages } from "../bridge/companion.js";
import { DEFAULT_COMPANION_BEHAVIOR_PREFERENCES, type BridgeAppUpdateState, type BridgeOsPermissionStatus, type CompanionFocusTarget } from "../bridge/index.js";
import { createDesktopLifecycle } from "./app-lifecycle.js";
import {
  createCompanionController,
  createElectronCompanionDisplaySource,
  type CompanionChatWindowLike,
  type CompanionController,
  type CompanionOverlayWindowLike,
} from "./companion-controller.js";
import { persistProfileSessionCookies, PROFILE_SESSION_COOKIE_MAX_AGE_SECONDS, PROFILE_SESSION_COOKIE_PERSIST_TIMEOUT_MS, type ProfileCookieJar, type ProfileCookieRecord } from "./browser-profile-cookies.js";
import { describeConsoleLockRecoverDialog, describeConsoleLockRecoverRefusedDialog, isConsoleConflict, showBootFailureAndExit, showConsoleConflictAndQuit } from "./boot-dialogs.js";
import { createConsoleControls } from "./console-controls.js";
import { createHydratedDesktopEnvironment, migrateLegacyBrowserProfileRoot, resolveBrowserProfileRoot, resolveDesktopUserDataDirectory, resolveLegacyBrowserProfileRoot } from "./environment.js";
import { chooseWindowsStartup, type StartupChoices } from "./windows-startup.js";
import { chooseStartupConsole, pushEntrySnapshot, waitForEntryAction, type EntryPalette } from "./entry-page.js";
import { checkHomeConsoleContract, readHomeRunningVersion, recoverIncompatibleHomeConsole, REQUIRED_UPDATE_RELEASE_TIMEOUT_MS } from "./home-contract.js";
import { createQuitFarewell, farewellSnapshot } from "./quit-farewell.js";
import { applyDesktopDockIcon, applyDesktopIdentity } from "./identity.js";
import { createLaunchController, type RuntimeEntryState } from "./launch-controller.js";
import { isWslConnectionKey, wslConnectionKey, WslConsoleManager, type MaintenanceOffer } from "./wsl-console-manager.js";
import { createWslHost } from "./wsl-host.js";
import { createSshHost, readSshConfigHosts } from "./ssh-host.js";
import { SshConsoleManager } from "./ssh-console-manager.js";
import { createServerBundle, npmCliBeside } from "./runtime/server-bundle.js";
import { findAccessLinkArgument, FLEET_PROTOCOL, isFleetProtocolLink, isRemoteConsoleOrigin } from "./console-links.js";
import { releaseFetchBody } from "./remote-access.js";
import { browserDocumentUserAgent, installRequestGuard, setRequestGuardStripShellUserAgent } from "./request-guard.js";
import { createShellNetwork } from "./shell-network.js";
import { createDesktopLogger, describeError, type DesktopLogger } from "./logging.js";
import { createManagedUpdateSubscriptions, readManagedContract, type DelegatedUpdate } from "./desktop-update-sync.js";
import { installApplicationMenu } from "./menu.js";
import { resolveDesktopResourcePaths } from "./resource-paths.js";
import { createConsoleInstallerDependencies, installConsole, prepareConsole, promotePreparedConsole, reconcileConsoleInstallations, sweepConsolePreparations } from "./runtime/console-installer.js";
import { bootstrapNodeRuntime, isManagedNodeRuntimeValid, reconcileNodeRuntime, satisfiesNodeEngine, type NodeRuntimeManifest } from "./runtime/node-bootstrap.js";
import { createReleaseChecker, downloadVerifiedConsoleTarball, selectPackagedConsoleProcurement } from "./runtime/release-check.js";
import { resolveRuntimePaths } from "./runtime/runtime-paths.js";
import { HOME_CONNECTION_KEY, SidecarSupervisor, type SidecarRuntime } from "./sidecar-supervisor.js";
import { createManagedConnections, type ManagedLookupEntry, type ManagedLookupResult } from "./managed-connections.js";
import { configureTray, createDesktopTray, shouldConfigureTray } from "./tray.js";
import { detectMacFullScreenSpace } from "./macos-fullscreen.js";
import { createWindowsFullScreenDetector } from "./windows-fullscreen.js";
import { createDisabledNativeUpdateActions, type NativeUpdateActions } from "./update-controller.js";
import { createShellUpdater, type ShellUpdater } from "./shell-update.js";
import { createTitleBarOverlayRefresher, type TitleBarOverlayRefresher, type DesktopTitleBarOverlay } from "./title-bar-overlay-refresh.js";
import { createOwnScreenComputerCapture, openScreenRecordingSettings, requestAccessibilityPermission } from "./computer-capture.js";
import { createFleetChromeHost } from "./fleet-chrome/host.js";
import { connectFleetChrome } from "./fleet-chrome-connection.js";
import { computerUseHelperConfiguration, createComputerUseHost } from "./computer-use-host.js";
import { createBrowserPasswordPageAgent, type PasswordPrompt } from "./browser-password-page.js";
import { createDesktopBrowserViews, type BrowserSurfaceHost } from "./browser-views.js";
import { createBrowserOpenHandoffCoordinator, routeFleetProtocolLink } from "./browser-open-handoff.js";
import { createManagedBrowserHost } from "./browser-host.js";
import { createRecorder } from "./recorder.js";
import { createBrowserRemoteShell } from "./browser-remote-shell.js";
import { browserJsonHeaders, isSshConnectionKey, managedBrowserHeaders, shellPublishHeaders, sshConnectionKey, type ManagedBrowserConnection } from "./browser-connection.js";
import { chromeImportSources, readChromeCookies, toElectronCookie } from "./chrome-cookies.js";
import { createBrowserHistoryStorage, readChromeHistory } from "./browser-history.js";
import { createBrowserPasswordVault } from "./browser-password-vault.js";
import { DESKTOP_BROWSER_HISTORY, DESKTOP_BROWSER_CHROME_HISTORY } from "@fleet-console/protocol/desktop/browser-history";
import { DESKTOP_BROWSER_PASSWORDS } from "@fleet-console/protocol/desktop/browser-passwords";
import { createHiddenBrowserParkingHost, type DesktopShellWindow } from "./shell-window.js";
import {
  applyOwnScreenWindowPolicy,
  createSecureCompanionChatWindow,
  createSecureCompanionOverlayWindow,
  createSecureShellWindow,
  installDetachedSessionPermissionHandlers,
  CONVERSATION_TOP_ROW,
  resolveWindowsTitleBarOverlay,
  trafficLightPosition,
} from "./window-policy.js";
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
import {
  createConnectionRelay,
  type HomeRelayLifecycleEvent,
  type ManagedRelayLifecycleEvent,
} from "./connection-relay.js";
import {
  createConnectionSocketRelay,
  openManagedPublisherWebSocket,
  openRemoteViewerStreamWebSocket,
} from "./connection-socket-relay.js";
import {
  createDetachedPresenceRelay,
  type DetachedPresenceRelay,
} from "./detached-presence-relay.js";
import { createDeviceStorage } from "./device-storage.js";
import { createHomeShellRepublisher, type HomeShellRepublisher } from "./home-shell-republisher.js";
import { createRemoteShellPublisher, DESKTOP_SHELL_CAPABILITIES, DESKTOP_SHELL_PATH } from "./remote-shell-publisher.js";
import { createRemoteStreamPublisher, type RemoteStreamPublisher } from "./remote-stream-publisher.js";
import { migrateLegacyDeviceStorage, migrateLegacyPairingCookies } from "./legacy-migration/index.js";
import { createManagedLifecycleBridge, createManagedSshPort, createManagedWslPort, joinManagedPorts } from "./managed-lifecycle-bridge.js";
import {
  createOwnScreenController,
  createOwnScreenStartNavigationHandler,
  toBridgeAppUpdateState,
  toBridgeConnectionRecords,
  toCompanionConnections,
} from "./own-screen-controller.js";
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
import { withOwnModal } from "./native-modal-guard.js";
import { createThemeMemory } from "./theme-memory.js";
import { createDesktopState, zoomFactorForLevel } from "./desktop-state.js";
import { resolveInitialWindow, trackWindowState } from "./window-state.js";

type RuntimeProgress = (state: RuntimeEntryState, detail?: string, progress?: number) => Promise<void>;

const PACKAGE_NAME = "@dotobokuri/fleet-console";
/** 막 열린 화면이 첫 내용을 채우는 동안에는 내려받기와 npm 설치가 끼어들지 않게 한다. */
const CONSOLE_PREPARATION_DELAY_MS = 10_000;
/** 컴패니언 채팅에 붙일 수 있는 이미지. 화면이 다시 확인하고 줄이므로 여기서는 읽을 만한 것만 거른다. */
const COMPANION_IMAGE_TYPES: Readonly<Record<string, string>> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif",
};
const COMPANION_IMAGE_READ_LIMIT = 64 * 1024 * 1024;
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
// 백그라운드로 연 시험 앱도 창 표시나 진입 화면 전환 중의 WebContents.focus()로 전면에 올 수 있다.
const startInactive = !isPackaged && process.platform === "darwin" && process.env.FLEET_E2E_DESKTOP_BACKGROUND === "1";
const desktopResources = resolveDesktopResourcePaths(isPackaged);

if (process.platform === "win32") {
  // Chromium은 창을 숨길 때 투명도를 0으로 남기고, 띄울 때 애니메이션으로 되돌린다. 그사이 Windows에서 애니메이션을 끄면
  // 되돌리지 않아 투명 창이 앱을 다시 켤 때까지 비어 있다. 켜져 있어도 카드가 서서히 짙어져 이어져 보이지 않는다.
  app.commandLine.appendSwitch("wm-window-animations-disabled");
}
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
  // Windows는 x64 Desktop이 ARM64 OS에서 에뮬레이션으로 돌 수 있으므로 Electron의 번역 여부로 실제 OS 아키텍처를 넘긴다.
  const environment = await createHydratedDesktopEnvironment(
    app.getPath("userData"),
    app.getVersion(),
    desktopResources.serviceRoot,
    isPackaged,
    process.env,
    process.platform === "win32"
      ? { runningUnderARM64Translation: Boolean(app.runningUnderARM64Translation) }
      : undefined,
  );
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
  migrateLegacyDeviceStorage({ userDataDir: app.getPath("userData"), consoleLockPath: path.join(environment.consoleDir, "console.lock"), log: (message) => logger.info(message) });
  const releases = createReleaseChecker();
  const requiredReleases = createReleaseChecker({ timeoutMilliseconds: REQUIRED_UPDATE_RELEASE_TIMEOUT_MS });
  let skipNextPackagedReleaseCheck = false;
  let applyPreparedConsole = false;
  let pushRuntimeProgress: RuntimeProgress | null = null;
  const initialServiceVersion = readInstalledVersion(isPackaged ? runtimePaths.latest : desktopResources.serviceRoot) ?? "";
  const supervisor = new SidecarSupervisor({
    ...(isPackaged
      ? { resolveRuntime: () => resolvePackagedRuntime(runtimePaths, releases, (state, detail, progress) => pushRuntimeProgress?.(state, detail, progress) ?? Promise.resolve(), logger, { skipReleaseCheck: skipNextPackagedReleaseCheck, applyPrepared: applyPreparedConsole }) }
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
  let onStartupEntryDismissed: (() => void) | null = null;
  const dismissStartupEntry = (): void => {
    const view = startupEntry;
    startupEntry = null;
    pushRuntimeProgress = null;
    if (!view) return;
    try { window?.stack.removeVeil(view); } catch { /* 창이 먼저 닫혔다. */ }
    try { view.webContents.close(); } catch { /* 이미 닫힌 렌더러. */ }
    onStartupEntryDismissed?.();
    if (startInactive) return;
    try { window?.consoleContents.focus(); } catch { /* 닫힌 창. */ }
  };
  let localConsoleOrigin: string | null = null;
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
  const browserPlatform: DesktopBrowserPlatform | undefined = process.platform === "darwin" || process.platform === "win32" ? process.platform : undefined;
  const browserHostLabel = (): string => os.hostname().replace(/\.local$/iu, "").replace(/[\u0000-\u001f\u007f]/gu, "").trim().slice(0, 200);
  const computerUseHelper = computerUseHelperConfiguration(environment.serviceEnv, !isPackaged);
  const startComputerUseHost = () => browserPlatform ? createComputerUseHost({
    platform: browserPlatform, hostLabel: browserHostLabel, helper: computerUseHelper, log: (message) => logger.info(message),
  }) : null;
  let computerUseHost = startComputerUseHost();
  const startChrome = () => browserPlatform ? connectFleetChrome(createFleetChromeHost({
    nodePath: desktopResources.nodePath, dataDir: environment.dataDir, channel: isPackaged ? "prod" : "dev",
    copyClipboard: (text) => clipboard.writeText(text), log: (message) => logger.info(message),
  })) : null;
  let chromeConnection = startChrome();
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
  const themeMemory = createThemeMemory(path.join(app.getPath("userData"), "desktop-theme.json"));
  const rememberedTheme = themeMemory.load();
  chromeBand = rememberedTheme?.chrome?.band;
  let entryPalette: EntryPalette | undefined = rememberedTheme?.entry;
  // 집 Console만의 전환 잠금. 사용자 재시작과 관리자 업데이트는 서로를 대기열에 넣지 않는다.
  let quitting = false;
  let homeTransition: Promise<unknown> | null = null;
  let homeUpdateFailed = false;
  let homeUpdating = false;
  async function exclusiveHome<T>(run: () => Promise<T>): Promise<T> {
    if (quitting || homeTransition) throw new Error("manager_busy");
    const work = run();
    homeTransition = work;
    ownScreenHomeDetailsHook?.();
    try { return await work; } finally { homeTransition = null; ownScreenHomeDetailsHook?.(); }
  }
  let shellUpdater: ShellUpdater | null = null;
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
    isPointerPressed?(): boolean;
    frontmostAppPid?(): number;
  }
  /** 제독이 선 창의 누르기를 고치는 함수. 다른 앱에서 단추를 누르고 있는지도 알려 주고, 초점도 아래 앱에 넘긴다. */
  type WindowsOverlayInput = ((handle: Buffer) => void) & { isPointerPressed?(): boolean; passFocusBelow?(handle: Buffer): boolean };
  let windowsOverlayInput: WindowsOverlayInput | null = null;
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
      // 평문 없이 원격 시청자에게 릴레이한다.
      remoteShell.notePassword(prompt);
      ownScreenPasswordPromptHook?.(prompt);
    },
    log: (message) => logger.info(message),
  });
  const desktopState = createDesktopState(path.join(app.getPath("userData"), "desktop-state.json"));
  const pickCompanionImages = async (): Promise<CompanionPickedImages> => {
    // 패널은 앱을 앞으로 데려오지 않는다. 앞에 있지 않은 앱의 고르기 창은 쓰던 앱 뒤에 뜬다.
    app.focus({ steal: true });
    const chosen = await dialog.showOpenDialog({
      properties: ["openFile", "multiSelections"],
      filters: [{ name: "Images", extensions: Object.keys(COMPANION_IMAGE_TYPES) }],
    });
    const files: CompanionPickedImages["files"][number][] = [];
    for (const filePath of chosen.filePaths.slice(0, MAX_COMMODORE_MESSAGE_IMAGES)) {
      const type = COMPANION_IMAGE_TYPES[path.extname(filePath).slice(1).toLowerCase()];
      const stat = await fs.promises.stat(filePath);
      if (!type || !stat.isFile() || stat.size > COMPANION_IMAGE_READ_LIMIT) continue;
      files.push({ name: path.basename(filePath), type, data: await fs.promises.readFile(filePath) });
    }
    return { files };
  };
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
    const shot = await bounded(contents.debugger.sendCommand("Page.captureScreenshot", {
      format: "jpeg",
      quality: profile.quality,
      ...(profile.quality < 85 ? { optimizeForSpeed: true } : {}),
    }) as Promise<{ data?: unknown }>, 3_000);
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
  let ownScreenManagedNavigationFailedHook: ((
    surfaceRef: ChromeSurfaceRef,
    info: Parameters<NonNullable<BrowserSurfaceHost["navigationFailed"]>>[0],
  ) => void) | null = null;
  let ownScreenManagedNavigationSucceededHook: ((surfaceRef: ChromeSurfaceRef) => void) | null = null;
  const activeBrowserDisplay: BrowserSurfaceHost & { conceal(): void } = {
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
    navigationFailed: (info) => {
      const active = ownScreenActiveManagedSurface;
      if (active) ownScreenManagedNavigationFailedHook?.(active, info);
    },
    navigationSucceeded: () => {
      const active = ownScreenActiveManagedSurface;
      if (active) ownScreenManagedNavigationSucceededHook?.(active);
    },
    refresh: () => { resolveActiveOwnScreenDisplay()?.refresh(); },
    dispose: () => { resolveActiveOwnScreenDisplay()?.dispose(); },
    conceal: () => {
      const active = ownScreenActiveManagedSurface;
      ownScreenActiveManagedSurface = null;
      ownScreenActiveManagedDisplay = null;
      if (active) ownScreenManagedSurfaceConcealHook?.(active);
    },
  };
  const hiddenBrowserParkingHost = createHiddenBrowserParkingHost({
    BaseWindowCtor: BaseWindow,
    mainWindow: () => window,
    displayForBounds: (bounds) => {
      try {
        const display = screen.getDisplayMatching(bounds);
        return { bounds: display.bounds, workArea: display.workArea, scaleFactor: display.scaleFactor };
      } catch {
        const primary = screen.getPrimaryDisplay();
        return { bounds: primary.bounds, workArea: primary.workArea, scaleFactor: primary.scaleFactor };
      }
    },
    platform: process.platform,
  });
  const browserHost = createManagedBrowserHost({
    display: activeBrowserDisplay,
    log: (message) => logger.error(message),
    createSession: (connection: ManagedBrowserConnection, surface: BrowserSurfaceHost) => createDesktopBrowserViews({
    shell: () => {
      if (!window || window.isDestroyed()) return null;
      if (!window.isVisible()) return hiddenBrowserParkingHost;
      const scale = (base: BaseWindow) => { try { return screen.getDisplayMatching(base.getBounds()).scaleFactor; } catch { return 1; } };
      return createOwnScreenPageHost(window, scale);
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
          preload: desktopResources.browserPromptPreloadPath,
          focusOnNavigation: false, nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true,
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
    ...(connection.accessPath === "ssh" ? {} : { accessPath: connection.accessPath }),
    captureViewerFrame,
    createRecorder,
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
    onWatch: (viewId, watching) => {
      ownScreenStreamPublisher?.onBrowserWatchChanged(connection.origin, viewId, watching);
    },
    onRemoteWatch: (viewId, watching) => {
      remoteShell.setWatched(viewId, watching);
    },
    onViewClosed: (viewId) => {
      ownScreenStreamPublisher?.onBrowserViewClosed(connection.origin, viewId);
    },
    onViewViewportChanged: (viewId, info) => {
      ownScreenStreamPublisher?.onBrowserViewViewportChanged(connection.origin, viewId, info);
    },
    relayExtras: () => remoteShell.relayExtras(),
    bindRelay: (flush) => remoteShell.setFlush(flush),
    onBrowserOpenHandoff: (target) => {
      ownScreenBrowserOpenHandoffHook?.({
        connectionId: ownScreenResolveManagedConnectionIdHook?.(connection) ?? null,
        ...target,
      });
    },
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
  let ownScreenWslObserveHook: ((connections: readonly ManagedBrowserConnection[], keepKeys: ReadonlySet<string>) => Promise<void>) | null = null;
  let ownScreenStreamPublisher: RemoteStreamPublisher | null = null;
  /** 증명된 홈·WSL 콘솔에만 엔진을 맞춘다. 원격 origin 에는 연결도 자격도 없다. */
  const syncManagedBrowsers = async (shownOrigin: string | null): Promise<void> => {
    if (quitting) return;
    const generation = ++managedSyncGeneration;
    const open = (): boolean => generation === appliedManagedSyncGeneration && window !== null && !window.isDestroyed();
    const homeLookup = await lookupManaged((key) => key === HOME_CONNECTION_KEY, () => supervisor.managedBrowserLookup());
    const results = [homeLookup];
    const wslLookup = wslConsoles
      ? await lookupManaged(isWslConnectionKey, () => wslConsoles.managedBrowserLookup())
      : null;
    if (wslLookup) results.push(wslLookup);
    const sshLookup = await lookupManaged(isSshConnectionKey, () => sshConsoles.managedBrowserLookup());
    results.push(sshLookup);
    if (quitting || generation < appliedManagedSyncGeneration) return;
    appliedManagedSyncGeneration = generation;
    const { connections: next, kept } = managedConnections.settle(results);
    // WSL 목록 자체를 읽지 못한 경우에만 기존 스트림을 보존한다. 개별 미증명과 홈은 제외한다.
    managedUpdates.sync(
      next.filter(({ key }) => !kept.includes(key) && (key !== HOME_CONNECTION_KEY || isPackaged)),
      wslLookup?.entries === "failed" ? next.filter(({ key }) => isWslConnectionKey(key)) : [],
    );
    if (kept.length > 0) logger.info(`managed connections kept on their last proof: ${kept.join(", ")}`);
    if (ownScreenHomeObserveHook && homeLookup.entries !== "failed") {
      const provenHome = homeLookup.entries.find((entry) => entry.kind === "proven" && entry.connection.key === HOME_CONNECTION_KEY);
      if (provenHome && provenHome.kind === "proven") {
        await ownScreenHomeObserveHook({ origin: provenHome.connection.origin, token: provenHome.connection.token });
      } else if (homeLookup.entries.length === 0) {
        await ownScreenHomeObserveHook(null);
      }
    }
    if (ownScreenWslObserveHook) {
      // A list wsl.exe could not give says nothing about those Consoles, so they stay as they were.
      const seen = [wslLookup, sshLookup].flatMap((lookup) => lookup && lookup.entries !== "failed" ? lookup.entries : []);
      const provenWsl = seen
        .filter((entry): entry is Extract<ManagedLookupEntry, { readonly kind: "proven" }> => entry.kind === "proven")
        .map((entry) => entry.connection);
      const unverifiedWslKeys = new Set(
        seen
          .filter((entry): entry is Extract<ManagedLookupEntry, { readonly kind: "unverified" }> => entry.kind === "unverified")
          .map((entry) => entry.key),
      );
      if (wslLookup?.entries === "failed") for (const { key } of next) if (isWslConnectionKey(key)) unverifiedWslKeys.add(key);
      await ownScreenWslObserveHook(provenWsl, unverifiedWslKeys);
    }
    if (quitting || generation !== appliedManagedSyncGeneration) return;
    // Computer Use and Chrome act on this computer itself. A Console on another computer does not get them.
    const onThisComputer = next.filter(({ key }) => !isSshConnectionKey(key));
    computerUseHost?.sync(onThisComputer);
    chromeConnection?.sync(onThisComputer);
    if (!open()) return;
    await browserHost.sync(next, shownOrigin, open);
    ownScreenStreamPublisher?.syncManagedConnections(next);
  };
  const managedConnectionFor = async (origin: string): Promise<ManagedBrowserConnection | null> => {
    if (isRemoteConsoleOrigin(origin)) return null;
    const home = await supervisor.managedBrowser();
    if (home?.origin === origin) return home;
    const elsewhere = await Promise.all([wslConsoles?.managedBrowsers() ?? [], sshConsoles.managedBrowsers()]);
    return elsewhere.flat().find((connection) => connection.origin === origin) ?? null;
  };
  let refreshNativeUpdateActions: (() => void) | null = null;
  let ownScreenZoomAppliedHook: ((zoom: number) => void) | null = null;
  let ownScreenManagedOriginHook: (() => string | null) | null = null;
  const currentShownConsoleOrigin = (): string | null =>
    (ownScreenManagedOriginHook?.() ?? localConsoleOrigin);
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
   * 집·관리 WSL Console이 기동·채택될 때 관리 셸 증명(`homeOrigin`, 버전, 기능 목록)을 게시한다.
   */
  const publishShellHome = async (
    origin: string,
    provenConnection?: ManagedBrowserConnection | null,
  ): Promise<"accepted" | "unauthorized" | "rejected" | "failed"> => {
    const home = localConsoleOrigin;
    if (!home) return "rejected";
    try {
      // 이 origin 이 증명된 매니지드 콘솔일 때만 락 토큰을 싣는다. 원격·비관리에는 자격을 보내지 않는다.
      const managed = provenConnection && provenConnection.origin === origin && !isRemoteConsoleOrigin(origin)
        ? provenConnection
        : await managedConnectionFor(origin);
      const headers = shellPublishHeaders(origin, managed);
      const put = (body: Record<string, unknown>) => consoleFetch(`${origin}${DESKTOP_SHELL_PATH}`, {
        method: "PUT",
        headers,
        body: JSON.stringify(body),
      });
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
  /**
   * WSL Consoles this Desktop manages (Windows only). A packaged Desktop uses the Linux user's own Fleet directory and
   * standard slot; a development run keeps runtime and data in a directory of its own, so it never touches that user's
   * Fleet data, and takes its Console package from FLEET_DESKTOP_WSL_CONSOLE_TARBALL.
   */
  const wslHost = createWslHost();
  const wslCache = path.join(app.getPath("userData"), "wsl-runtime-cache");
  const readTarball = async (file: string, packageName = PACKAGE_NAME) => {
    // 이 컴퓨터에서 메타데이터만 읽는다. 확인만으로 패키지 코드를 실행하지 않는다.
    const tar = process.platform === "win32" ? path.win32.join(process.env.SystemRoot ?? process.env.WINDIR ?? "C:\\Windows", "System32", "tar.exe") : "tar";
    const { stdout } = await promisify(execFile)(tar, ["-xOf", file, "package/package.json"], { windowsHide: true, timeout: 20_000, maxBuffer: 1024 * 1024 });
    const metadata = JSON.parse(stdout) as { name?: unknown; version?: unknown; fleetConsoleCapabilities?: unknown };
    if (metadata.name !== packageName || typeof metadata.version !== "string" || !/^\d+\.\d+\.\d+(?:-exp\.\d+)?$/u.test(metadata.version)) throw new Error("wsl_console_tarball_invalid");
    return { version: metadata.version, capable: Array.isArray(metadata.fleetConsoleCapabilities) && metadata.fleetConsoleCapabilities.includes(CONSOLE_UPDATE_CAPABILITY) };
  };
  const wslConsoleTarget = async () => {
    if (!isPackaged) {
      const local = process.env.FLEET_DESKTOP_WSL_CONSOLE_TARBALL;
      if (!local || !path.isAbsolute(local)) throw new Error("wsl_console_tarball_unset");
      const { version } = await readTarball(local);
      return { version, tarball: async (directory?: string) => {
        if (!directory) return local;
        const file = path.join(directory, "console.tgz");
        await fs.promises.copyFile(local, file);
        return file;
      } };
    }
    const decision = selectPackagedConsoleProcurement(await releases.check(""), null);
    if (decision.action !== "install") throw new Error("console_release_unavailable");
    const release = decision.release;
    return { version: release.version, tarball: (directory = wslCache) => downloadVerifiedConsoleTarball(release, { directory }) };
  };
  const verifyPackage = (packageName: string) => async (file: string, version: string, artifact: DelegatedUpdate["artifact"]): Promise<void> => {
    if (artifact) {
      const hash = createHash("sha256");
      for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
      if ((await fs.promises.stat(file)).size !== artifact.size || hash.digest("hex") !== artifact.sha256) throw new Error("checksum_mismatch");
    }
    const metadata = await readTarball(file, packageName);
    if (metadata.version !== version || !metadata.capable) throw new Error("target_changed");
  };
  /**
   * Consoles on Linux servers over the person's own SSH login. They run `fleet-core`, the package without the screen. A
   * development run keeps runtime and data apart on the server too, and takes its package from FLEET_DESKTOP_SSH_CORE_TARBALL.
   */
  const sshCache = path.join(app.getPath("userData"), "ssh-runtime-cache");
  const coreReleases = createReleaseChecker({ timeoutMilliseconds: REQUIRED_UPDATE_RELEASE_TIMEOUT_MS, assets: FLEET_CORE_RELEASE_ASSETS });
  const sshConsoleTarget = async () => {
    const local = isPackaged ? undefined : process.env.FLEET_DESKTOP_SSH_CORE_TARBALL;
    if (local !== undefined || !isPackaged) {
      if (!local || !path.isAbsolute(local)) throw new Error("ssh_core_tarball_unset");
      return { version: (await readTarball(local, FLEET_CORE_PACKAGE_NAME)).version, tarball: async () => local };
    }
    const decision = selectPackagedConsoleProcurement(await coreReleases.check(""), null);
    if (decision.action !== "install") throw new Error("core_release_unavailable");
    const release = decision.release;
    return { version: release.version, tarball: (directory = sshCache) => downloadVerifiedConsoleTarball(release, { directory }) };
  };
  const sshHost = createSshHost({
    targets: () => sshConsoles.addresses(),
    log: (message) => logger.info(message),
    onChange: () => { void syncManagedBrowsers(currentShownConsoleOrigin()); ownScreenWslSyncHook?.(); },
    ...(isPackaged || !process.env.FLEET_DESKTOP_SSH_CONFIG ? {} : { extraArguments: ["-F", process.env.FLEET_DESKTOP_SSH_CONFIG] }),
  });
  const sshConsoles: SshConsoleManager = new SshConsoleManager({
    host: sshHost,
    ownerId: environment.ownerId,
    registryFile: path.join(app.getPath("userData"), "ssh-consoles.json"),
    cacheDirectory: sshCache,
    fleetDirectory: isPackaged ? ".fleet" : `.fleet-dev/${environment.ownerId.slice(0, 8)}`,
    isolatedData: !isPackaged,
    desktopVersion: app.getVersion(),
    development: !isPackaged,
    packageName: FLEET_CORE_PACKAGE_NAME,
    systemCa: process.env.FLEET_CONSOLE_NO_SYSTEM_CA !== "1",
    nodeManifest: () => JSON.parse(fs.readFileSync(path.resolve(sourceDirectory, "build", "node-runtime.json"), "utf8")) as NodeRuntimeManifest,
    consoleTarget: sshConsoleTarget,
    consoleTarball: async () => (await sshConsoleTarget()).tarball(),
    verifyCandidate: verifyPackage(FLEET_CORE_PACKAGE_NAME),
    confirmMaintenance: (label, offer) => confirmMaintenance(label, offer),
    bundle: (tarball, arch) => createServerBundle({ tarball, arch, directory: sshCache, node: desktopResources.nodePath, npmCli: npmCliBeside(fs.realpathSync(desktopResources.nodePath)) }),
    ...(isPackaged ? {} : { extraEnvironment: readDevelopmentWslEnvironment(process.env.FLEET_DESKTOP_SSH_CONSOLE_ENV) }),
    log: logger,
    onChange: () => { void syncManagedBrowsers(currentShownConsoleOrigin()); ownScreenWslSyncHook?.(); },
  });
  const confirmMaintenance = async (label: string, offer: MaintenanceOffer): Promise<boolean> => {
    const ko = entryLanguage === "ko";
    const name = offer.kind === "node-only" ? "Node.js" : "Fleet Console";
    const result = await dialog.showMessageBox({ type: "warning", defaultId: 0, cancelId: 0,
      buttons: ko ? ["취소", "업데이트"] : ["Cancel", "Update"], message: `${label} · ${name} ${offer.installed} → ${offer.target}`,
      detail: ko ? "이 Console의 세션을 종료하고 다시 시작합니다." : "Sessions on this Console will end and the Console will restart." });
    return result.response === 1;
  };
  let ownScreenWslSyncHook: (() => void) | null = null;
  let ownScreenHomeDetailsHook: (() => void) | null = null;
  let ownScreenUpdateEmitHook: ((state: BridgeAppUpdateState) => void) | null = null;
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
    verifyCandidate: verifyPackage(PACKAGE_NAME),
    confirmMaintenance,
    consoleTarball: async () => (await wslConsoleTarget()).tarball(),
    ...(isPackaged ? {} : { extraEnvironment: readDevelopmentWslEnvironment(process.env.FLEET_DESKTOP_WSL_CONSOLE_ENV) }),
    log: logger,
    onChange: () => { void syncManagedBrowsers(currentShownConsoleOrigin()); ownScreenWslSyncHook?.(); },
  });
  let recoverUpdate: ((key: string, origin: string) => Promise<void>) | undefined;
  async function replaceHome(intent: DelegatedUpdate) {
    if (!isPackaged) throw new Error("shell_update_required");
    const expected = await supervisor.proveUpdate(intent.connection, intent.fromVersion);
    const node = JSON.parse(fs.readFileSync(path.resolve(sourceDirectory, "build", "node-runtime.json"), "utf8")) as NodeRuntimeManifest;
    if (readInstalledVersion(runtimePaths.latest) !== intent.fromVersion || !await isManagedNodeRuntimeValid(runtimePaths.node, node, process.platform)) throw new Error("shell_update_required");
    if (quitting) throw new Error("handoff_aborted");
    await intent.claim();
    const { release } = await releases.check(intent.fromVersion);
    if (!release || release.version !== intent.targetVersion || intent.artifact && (release.tarball.size !== intent.artifact.size || release.tarball.sha256 !== intent.artifact.sha256)) throw new Error("target_changed");
    await installConsole({ paths: runtimePaths, nodeRoot: runtimePaths.node, packageName: PACKAGE_NAME, release,
      allowExperimentVersion: readConsoleReleaseTagOverride(process.env).kind === "tag", nodeRuntimeVersion: node.version, platform: process.platform,
      canPromote: () => !quitting,
      beforePromote: async () => {
        if (quitting || readInstalledVersion(runtimePaths.latest) !== intent.fromVersion) throw new Error("target_changed");
        await supervisor.stopForUpdate(intent.connection, expected, intent.permit, () => quitting);
        if (quitting) throw new Error("handoff_aborted");
      },
    });
    if (quitting || readInstalledVersion(runtimePaths.latest) !== intent.targetVersion) throw new Error("version_mismatch");
    const next = await supervisor.startOrAdopt(undefined, {
      nodePath: path.join(runtimePaths.node, process.platform === "win32" ? "node.exe" : "bin/node"), cliPath: path.join(runtimePaths.latest, "dist", "cli.mjs"),
      serviceRoot: runtimePaths.latest, serviceVersion: intent.targetVersion,
    }, () => !quitting);
    const origin = new URL(next).origin;
    const proof = await supervisor.managedBrowser();
    if (!proof || proof.origin !== origin || proof.token === expected.token) throw new Error("target_changed");
    await supervisor.proveUpdate(proof, intent.targetVersion);
    localConsoleOrigin = origin;
    return origin;
  }
  /**
   * WSL로 시작하면 이 컴퓨터 Console의 업데이트를 기다리지 않는다. 대신 화면이 열린 뒤 다음 시작에 쓸 설치본을 준비한다.
   * 실행 중인 Console과 `latest`는 건드리지 않으므로 전환 잠금(exclusiveHome)도 잡지 않는다.
   */
  const consolePreparation = new AbortController();
  let consolePreparationPending = false;
  const scheduleConsolePreparation = (prepare: boolean): void => {
    if (consolePreparationPending || consolePreparation.signal.aborted) return;
    consolePreparationPending = true;
    setTimeout(() => {
      void prepareNextConsole(prepare)
        .catch((error: unknown) => { if (!consolePreparation.signal.aborted) logger.error(`home Console preparation failed: ${describeError(error)}`); })
        .finally(() => { consolePreparationPending = false; });
    }, CONSOLE_PREPARATION_DELAY_MS).unref();
  };
  async function prepareNextConsole(prepare: boolean): Promise<void> {
    const { signal } = consolePreparation;
    if (signal.aborted) return;
    await sweepConsolePreparations(runtimePaths);
    const installed = readInstalledVersion(runtimePaths.latest);
    if (!prepare || !installed) return;
    const { release } = await requiredReleases.check(readInstalledVersion(runtimePaths.prepared) ?? installed);
    const node = JSON.parse(fs.readFileSync(path.resolve(sourceDirectory, "build", "node-runtime.json"), "utf8")) as NodeRuntimeManifest;
    if (!release || signal.aborted || !await isManagedNodeRuntimeValid(runtimePaths.node, node, process.platform)) return;
    const { version } = await prepareConsole({ paths: runtimePaths, nodeRoot: runtimePaths.node, packageName: PACKAGE_NAME, release, signal,
      allowExperimentVersion: readConsoleReleaseTagOverride(process.env).kind === "tag", nodeRuntimeVersion: node.version, platform: process.platform });
    logger.info(`home Console ${version} is ready for the next start`);
  }
  const managedUpdates = createManagedUpdateSubscriptions({
    async run(intent) {
      const { key } = intent.connection;
      if (quitting) throw new Error("handoff_aborted");
      let origin: string;
      if (key === HOME_CONNECTION_KEY) {
        origin = await exclusiveHome(async () => {
          homeUpdateFailed = false;
          homeUpdating = true;
          try { return await replaceHome(intent); }
          catch (error) { homeUpdateFailed = true; throw error; }
          finally { homeUpdating = false; }
        });
      } else {
        if (isSshConnectionKey(key)) origin = await sshConsoles.update(key.slice(sshConnectionKey("").length), intent);
        else if (wslConsoles && isWslConnectionKey(key)) origin = await wslConsoles.update(key.slice("wsl:".length), intent);
        else throw new Error("target_changed");
      }
      const updated = isSshConnectionKey(key) ? await managedConnectionFor(origin) : null;
      const info = await readManagedContract(origin, undefined, updated ? managedBrowserHeaders(updated) : {});
      if (info.server.id !== intent.serverId || info.server.version !== intent.targetVersion || !info.capabilities.includes(CONSOLE_UPDATE_CAPABILITY)) throw new Error("version_mismatch");
      await recoverUpdate?.(key, origin);
      await syncManagedBrowsers(currentShownConsoleOrigin());
    },
    onFailure: (_key, reason) => logger.error(`managed Console update failed: ${reason}`),
  });
  homeConsoleExited = () => { ownScreenHomeDetailsHook?.(); void syncManagedBrowsers(currentShownConsoleOrigin()); };
  const startManagedObservation = () => {
    if (browserSyncTimer) return;
    browserSyncTimer = setInterval(() => { void syncManagedBrowsers(currentShownConsoleOrigin()); }, 15_000);
    browserSyncTimer.unref?.();
    wslConsoles?.watch(15_000);
    sshConsoles.watch(15_000);
    sshConsoles.connectAll();
  };
  startManagedObservation();
  /** Console을 보여 주고 있는 창만 인사한다 — 진입 화면에서 떠날 때는 이미 그 화면이 떠 있다. */
  let consoleShown = false;
  let ownScreenDisposeHook: (() => void) | null = null;
  let ownScreenCutoutsHook: (() => void) | null = null;
  let ownScreenExternalAddHook: ((link: string) => void) | null = null;
  let ownScreenBrowserOpenHandoffHook: ((payload: { readonly connectionId?: string | null; readonly commodoreId?: string; readonly objectiveId?: string }) => void) | null = null;
  let ownScreenResolveManagedConnectionIdHook: ((connection: ManagedBrowserConnection) => string | null) | null = null;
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
  let companionControllerRef: CompanionController | null = null;
  const lifecycle = createDesktopLifecycle(app, async () => {
    const ownScreenDeviceStorage = createDeviceStorage(path.join(app.getPath("userData"), "desktop-device-storage.json"));
    const ownScreenKnownHostsPath = path.join(environment.dataDir, "remote", "known-hosts.json");
    const ownScreenRegistry = createConnectionRegistry({
      statePath: path.join(app.getPath("userData"), "desktop-connections.json"),
      cookiesPath: path.join(app.getPath("userData"), "desktop-relay-cookies.json"),
      knownHostsPath: ownScreenKnownHostsPath,
      cookieCipher: createSafeStorageCookieCipher(safeStorage),
      pins: remotePins,
      initialLocale: desktopState.locale.load() ?? entryLanguage,
      log: (message) => logger.info(message),
    });
    // 옛 셸이 session.defaultSession에 남긴 원격 페어링 쿠키를 한 번만 새 연결 쿠키 저장소로 넘긴다(옛 저장소는 읽기만).
    try {
      await migrateLegacyPairingCookies({
        userDataDir: app.getPath("userData"),
        knownHostsPath: ownScreenKnownHostsPath,
        registry: ownScreenRegistry,
        readLegacyCookies: (origin) => consoleSession.cookies.get({ url: origin }),
        log: (message) => logger.info(message),
      });
    } catch {
      logger.info("legacy-cookie-migration failed unexpectedly; continuing startup");
    }
    const ownScreenSession = session.fromPartition(DESKTOP_SCREEN_PARTITION);
    const ownScreenUserAgent = `FleetDesktop Electron/${process.versions.electron}`;
    let ownScreenHomeRepublisher: HomeShellRepublisher | null = null;
    const handleHomeRelayEvent = (event: HomeRelayLifecycleEvent): void => {
      if (event.kind === "disconnected") {
        ownScreenHomeRepublisher?.onHomeRelayDisconnected(event.origin);
      } else {
        void ownScreenHomeRepublisher?.onHomeEventStreamOpened(event.origin);
      }
    };
    const handleManagedRelayEvent = (event: ManagedRelayLifecycleEvent): void => {
      const key = sshConsoles.has(event.managedKey) ? sshConnectionKey(event.managedKey) : wslConnectionKey(event.managedKey);
      if (event.kind === "disconnected") {
        ownScreenHomeRepublisher?.onManagedWslRelayDisconnected(key, event.origin);
      } else {
        void ownScreenHomeRepublisher?.onManagedWslEventStreamOpened(key, event.origin);
      }
    };
    const ownScreenRelay = createConnectionRelay({
      registry: ownScreenRegistry,
      userAgent: ownScreenUserAgent,
      resolveProxy: (url) => ownScreenSession.resolveProxy(url),
      onHomeRelayEvent: handleHomeRelayEvent,
      onManagedRelayEvent: handleManagedRelayEvent,
      onHomeCompanionAppearanceInvalidated: (kind) => {
        companionControllerRef?.invalidateAppearance(kind);
      },
      log: (message) => logger.info(message),
    });
    const ownScreenRemoteShellPublisher = createRemoteShellPublisher({
      registry: ownScreenRegistry,
      relayHandler: ownScreenRelay.handler,
      getHomeOrigin: () => localConsoleOrigin,
      appVersion: app.getVersion(),
      capabilities: DESKTOP_SHELL_CAPABILITIES,
      userAgent: ownScreenUserAgent,
      log: (message) => logger.info(message),
    });
    let ownScreenMainWindowId = "main";
    let ownScreenChrome: OwnScreenChromeController | null = null;
    let teardownOwnScreenConnectionResources: ((id: string) => void) | null = null;
    const ownScreenMainChromeFramesHandler = (request: Request): Response =>
      ownScreenChrome?.handleChromeFramesRequest(request, { allowedWindowId: ownScreenMainWindowId })
      ?? new Response("Not Found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    const ownScreenDetachedChromeFramesHandler = (request: Request): Response =>
      ownScreenChrome?.handleChromeFramesRequest(request, { disallowedWindowId: ownScreenMainWindowId })
      ?? new Response("Not Found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    if (!ownScreenSession.protocol.isProtocolHandled(DESKTOP_APP_SCHEME)) {
      ownScreenSession.protocol.handle(
        DESKTOP_APP_SCHEME,
        createDesktopAppProtocolHandler({
          screenDistDir: desktopResources.screenDistDir,
          relayHandler: ownScreenRelay.handler,
          chromeFramesHandler: ownScreenMainChromeFramesHandler,
          log: (message) => logger.info(message),
        }),
      );
      installScreenSessionRequestGate(ownScreenSession, {
        onBlocked: (originOrScheme) => logger.info(`own-screen blocked external request: ${originOrScheme}`),
      });
    }
    const ownScreenDetachedSession = session.fromPartition(DESKTOP_DETACHED_WINDOW_PARTITION);
    const ownScreenDetachedContents = new Set<WebContents>();
    if (!ownScreenDetachedSession.protocol.isProtocolHandled(DESKTOP_APP_SCHEME)) {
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
      installDetachedSessionPermissionHandlers(ownScreenDetachedSession, {
        isDetachedContents: (wc) => ownScreenDetachedContents.has(wc),
        onPermissionDenied: (permission, phase) =>
          logger.info(`own-screen detached permission ${phase} denied permission=${permission}`),
      });
    }
    let screenBridge: ScreenBridge | null = null;
    let ownScreenDetachedPresence: DetachedPresenceRelay | null = null;
    const ownScreenSocketRelay = createConnectionSocketRelay({
      registry: ownScreenRegistry,
      userAgent: ownScreenUserAgent,
      onHomeRelayEvent: handleHomeRelayEvent,
      onManagedRelayEvent: handleManagedRelayEvent,
      emitMessage: (ownerSender, event) => {
        if (ownScreenDetachedPresence?.handleSocketMessage(ownerSender, event)) return;
        screenBridge?.emit(
          "connections.socketMessage",
          event,
          ownerSender ? { sender: ownerSender as BridgeWebContents } : undefined,
        );
      },
      emitClosed: (ownerSender, event) => {
        if (ownScreenDetachedPresence?.handleSocketClosed(ownerSender, event)) return;
        screenBridge?.emit(
          "connections.socketClosed",
          event,
          ownerSender ? { sender: ownerSender as BridgeWebContents } : undefined,
        );
      },
      log: (message) => logger.info(message),
    });
    ownScreenDetachedPresence = createDetachedPresenceRelay({
      socketRelay: ownScreenSocketRelay,
      emitPresenceEvent: (windowId, payload) => {
        screenBridge?.emit("chrome.presenceEvent", payload, { windowId, surface: payload.surface });
      },
    });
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
      const showApprovalDialog = () => (
        parent
          ? withOwnModal(parent, () => dialog.showMessageBox(parent, options))
          : dialog.showMessageBox(options)
      );
      const answer = companionControllerRef
        ? await companionControllerRef.withNativeDialogFocusGuard(showApprovalDialog)
        : await showApprovalDialog();
      return answer.response === 1;
    };
    const ownScreenJoinExecutor = createConnectionJoinExecutor({
      registry: ownScreenRegistry,
      relay: ownScreenRelay,
      isSelfOrigin: createHomeSelfOriginChecker(() => localConsoleOrigin),
      confirmApproval: confirmOwnScreenRemoteApproval,
      deviceName: os.hostname(),
      onJoined: async (id, reason) => {
        await ownScreenRemoteShellPublisher.onJoined(id, reason);
      },
      onBeforeForget: (connection, cookieHeader) => {
        ownScreenRemoteShellPublisher.clearOnForget(
          connection.id,
          connection.origin && connection.fingerprint
            ? {
              origin: connection.origin,
              fingerprint: connection.fingerprint,
              closed: connection.closed,
              cookieHeader,
            }
            : null,
        );
      },
      onConnectionTeardown: (id) => {
        ownScreenRemoteShellPublisher.stopConnection(id);
        ownScreenSocketRelay.closeForConnection(id);
        ownScreenChrome?.closeConnection(id);
        teardownOwnScreenConnectionResources?.(id);
      },
      onRemoveStoragePrefix: (prefix) => {
        ownScreenDeviceStorage.removePrefix(prefix);
        screenBridge?.emit("shell.storagePrefixRemoved", { prefix });
      },
      log: (message) => logger.info(message),
    });
    const sshPort = createManagedSshPort(sshConsoles, () => readSshConfigHosts());
    const ownScreenManagedLifecycle = createManagedLifecycleBridge({
      registry: ownScreenRegistry,
      managedHome: {
        state: () => supervisor.managedState(),
        updateStatus: () => ({ updating: homeUpdating, failed: homeUpdateFailed }),
        run: (action) => exclusiveHome(async () => {
          homeUpdateFailed = false;
          const url = action === "restart"
            ? await supervisor.restart().catch((error: unknown) => retryAfterLockRecover(error, () => supervisor.startOrAdopt()))
            : await startHomeConsole();
          const origin = new URL(url).origin;
          localConsoleOrigin = origin;
          ownScreenRemoteShellPublisher.onHomeOriginChanged(origin);
          await syncManagedBrowsers(currentShownConsoleOrigin() ?? origin);
          void publishShellHome(origin);
          return origin;
        }),
        version: () => readInstalledVersion(isPackaged ? runtimePaths.latest : desktopResources.serviceRoot),
        permissions: () => readMacOsPermissions(),
      },
      managedWsl: joinManagedPorts(wslConsoles === null ? null : createManagedWslPort(wslConsoles), sshPort),
      managedSsh: sshPort,
      powerMonitor,
      emitWake: (event) => {
        screenBridge?.emit("connections.wake", event);
        if (event.reason === "online") {
          companionControllerRef?.setConnections(
            toCompanionConnections(ownScreenRegistry, ownScreenManagedLifecycle.cachedDetails),
          );
        }
      },
      emitManagedTargetsChanged: (targets) => {
        screenBridge?.emit("shell.managedTargetsChanged", { targets });
        companionControllerRef?.setConnections(
          toCompanionConnections(ownScreenRegistry, ownScreenManagedLifecycle.cachedDetails),
        );
      },
      emitManagedDetailsChanged: (event) => {
        screenBridge?.emit("shell.managedDetailsChanged", event);
        companionControllerRef?.setConnections(
          toCompanionConnections(ownScreenRegistry, ownScreenManagedLifecycle.cachedDetails),
        );
      },
      onManagedConnectionRemoved: (id) => {
        ownScreenRelay.cancelConnection(id);
        ownScreenRemoteShellPublisher.stopConnection(id);
        ownScreenSocketRelay.closeForConnection(id);
        ownScreenChrome?.closeConnection(id);
        teardownOwnScreenConnectionResources?.(id);
      },
      requestPermission: (kind) => {
        if (process.platform !== "darwin") return false;
        if (kind === "screen-recording") {
          openScreenRecordingSettings((message) => logger.info(message));
          return true;
        }
        requestAccessibilityPermission((message) => logger.info(message));
        return true;
      },
      openLogsFolder: async () => {
        await shell.openPath(path.join(app.getPath("userData"), "logs"));
      },
      log: (message) => logger.info(message),
    });
    ownScreenWslSyncHook = () => {
      void ownScreenManagedLifecycle.syncManagedWsl().then(() => screenBridge?.emit("shell.managedSshJobsChanged", { jobs: ownScreenManagedLifecycle.sshJobs() }));
    };
    // The first list pass above also registers servers restored from the last run.
    const wakeServers = (): void => sshConsoles.wake();
    powerMonitor.on("resume", wakeServers);
    recoverUpdate = async (key, origin) => {
      if (key === HOME_CONNECTION_KEY) {
        ownScreenRelay.cancelConnection(HOME_CONNECTION_ID);
        ownScreenRemoteShellPublisher.onHomeOriginChanged(origin);
        ownScreenManagedLifecycle.notifyHomeRecovered(origin, "update");
        void publishShellHome(origin);
      } else {
        const id = ownScreenRegistry.findByManagedKey(key.slice(key.indexOf(":") + 1))?.id;
        if (id) ownScreenRelay.cancelConnection(id);
        await ownScreenManagedLifecycle.syncManagedWsl();
      }
    };
    ownScreenHomeDetailsHook = () => { void ownScreenManagedLifecycle.refreshHomeDetails(); };
    void ownScreenManagedLifecycle.syncManagedWsl();
    ownScreenHomeRepublisher = createHomeShellRepublisher({
      publishShellHome: async (origin, provenConnection) => {
        const managedBefore = provenConnection && provenConnection.origin === origin && !isRemoteConsoleOrigin(origin)
          ? provenConnection
          : await managedConnectionFor(origin);
        const outcome = await publishShellHome(origin, managedBefore);
        return { outcome, token: managedBefore?.token ?? null };
      },
      onHomeInstanceChanged: async ({ origin, originChanged }) => {
        if (originChanged) {
          ownScreenRelay.cancelConnection(HOME_CONNECTION_ID);
        }
        localConsoleOrigin = origin;
        ownScreenRemoteShellPublisher.onHomeOriginChanged(origin);
        ownScreenManagedLifecycle.notifyHomeRecovered(origin, "self-recovery");
      },
      reconcileManagedHome: () => syncManagedBrowsers(currentShownConsoleOrigin()),
      log: (message) => logger.info(message),
    });
    ownScreenHomeObserveHook = (home) => ownScreenHomeRepublisher!.observeManagedHome(home);
    ownScreenWslObserveHook = (connections, keepKeys) => ownScreenHomeRepublisher!.observeManagedWsl(connections, { keepKeys });
    const ownScreenDisplayScale = (base: BaseWindow): number => {
      try {
        return screen.getDisplayMatching(base.getBounds()).scaleFactor;
      } catch {
        return 1;
      }
    };
    const ownScreenPopupPools = createPopupLayerPoolRegistry<WebContentsView>();
    const ownScreenDetachedShells = new Map<string, DesktopShellWindow>();
    let ownScreenMainPopupPool: PopupLayerPool<WebContentsView> | null = null;
    let unregisterMainPopupPool: (() => void) | null = null;
    let detachMainChromeTarget: (() => void) | null = null;
    const ownScreenPasswordRevealViews = new WeakMap<object, WebContentsView>();
    const ownScreenPasswordRevealStore = createPasswordRevealDocumentStore();
    const detachOwnScreenPasswordRevealSession = ownScreenPasswordRevealStore.attachToSession(
      session.fromPartition(PASSWORD_REVEAL_PARTITION),
    );
    const ownScreenPasswordReveal = createPasswordRevealController({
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
    });
    // 캡션은 버튼과 기호만 그린다. 브라우저 부착 여부·화면 종류와 무관하게 바탕은 항상 투명(#00000000)으로
    // 비워 아래 실제 표면 색(대화·우측 레일·설정/보관함 스크림·목표 보드 구분선·브라우저 크롬 등)이 그대로 비치게 한다.
    let screenOverlay: DesktopTitleBarOverlay = resolveWindowsTitleBarOverlay({
      ...(rememberedTheme?.titleBarOverlay.symbolColor ? { symbolColor: rememberedTheme.titleBarOverlay.symbolColor } : {}),
      ...(rememberedTheme?.titleBarOverlay.height !== undefined ? { height: rememberedTheme.titleBarOverlay.height } : {}),
    });
    const detachedOverlays = new Set<TitleBarOverlayRefresher>();
    const browserOverlay = (): DesktopTitleBarOverlay => resolveWindowsTitleBarOverlay({
      symbolColor: screenOverlay.symbolColor,
      height: CONVERSATION_TOP_ROW,
    });
    const mainOverlay = (): DesktopTitleBarOverlay => resolveWindowsTitleBarOverlay({
      symbolColor: screenOverlay.symbolColor,
      height: screenOverlay.height,
      startupVeil: {
        active: startupEntry !== null,
        ...(entryPalette ? { scheme: entryPalette.scheme } : {}),
      },
    });
    onStartupEntryDismissed = () => {
      overlayRefresher?.applyOverlay(mainOverlay());
    };
    const ownScreenManagedSurfaceIds = new Map<string, string>();
    const ownScreenPageSlots: PageSlotController<WebContentsView> = createPageSlotController<WebContentsView>({
        popupPools: ownScreenPopupPools,
        getMainWindow: () => {
          if (!window || window.isDestroyed()) return null;
          const active = window;
          return {
            windowId: ownScreenMainWindowId,
            pageHost: createOwnScreenPageHost(active, ownScreenDisplayScale),
            getContentBounds: () => active.getContentBounds(),
            getZoomFactor: () => (active.consoleContents.isDestroyed() ? 1 : active.consoleContents.getZoomFactor()),
            isDestroyed: () => active.isDestroyed(),
          };
        },
        events: {
          emitViewportChanged: (viewport) => {
            screenBridge?.emit("pages.viewportChanged", viewport);
          },
          emitPresentationChanged: (entry) => {
            overlayRefresher?.applyOverlay(mainOverlay());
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
            titleBarOverlay: browserOverlay(),
            ...(chromeBand !== undefined ? { chromeBand } : {}),
            ...(ownScreenDetachedSession
              ? { screenPreloadPath: desktopResources.screenPreloadPath, screenSession: ownScreenDetachedSession }
              : {}),
          });
          const caption = process.platform === "win32" ? createTitleBarOverlayRefresher(detachedShell.base, {
            screen,
            initialOverlay: browserOverlay(),
            getZoomFactor: () => detachedShell.consoleContents.getZoomFactor(),
          }) : null;
          if (caption) detachedOverlays.add(caption);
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
            resolvePointerTargetBelow: (sourceView, point) =>
              detachedShell.stack.resolvePointerTargetBelow(sourceView, point),
            log: (message) => logger.info(message),
          });
          ownScreenDetachedContents.add(detachedShell.consoleContents);
          detachedShell.consoleContents.once("destroyed", () => {
            ownScreenDetachedContents.delete(detachedShell.consoleContents);
          });
          applyOwnScreenWindowPolicy(detachedShell.consoleContents, {
            role: "detached",
            installSessionPermissionHandlers: false,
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
              caption?.refresh();
              onZoomChanged(detachedShell.consoleContents.getZoomFactor());
              ownScreenChrome?.notifyWindowMetricsChanged(windowId);
            }
          });
          detachedShell.base.once("closed", () => {
            ownScreenDetachedContents.delete(detachedShell.consoleContents);
            if (caption) {
              caption.stop();
              detachedOverlays.delete(caption);
            }
            ownScreenDetachedShells.delete(windowId);
            ownScreenDetachedPresence?.closeWindow(windowId);
            ownScreenPasswordReveal?.clearForWindow(windowId);
            detachDetachedChrome();
            detachDetachedBridge();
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
              ownScreenDetachedPresence?.closeWindow(windowId);
              detachDetachedChrome();
              detachDetachedBridge();
            },
            closeDocument: () => {
              ownScreenDetachedContents.delete(detachedShell.consoleContents);
              if (caption) {
                caption.stop();
                detachedOverlays.delete(caption);
              }
              ownScreenDetachedShells.delete(windowId);
              ownScreenPasswordReveal?.clearForWindow(windowId);
              try {
                if (!detachedShell.consoleContents.isDestroyed()) detachedShell.consoleContents.close();
              } catch { /* already closed */ }
            },
          };
        },
        onSurfaceChanged: (surface) => {
          const rec = ownScreenRegistry.get(surface.connectionId);
          if (rec && rec.managedKey !== null) {
            const presentation = ownScreenPageSlots.getPresentation(surface);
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
          ownScreenPasswordReveal.clearForWindow(windowId);
          ownScreenChrome?.syncSurfacePresentation(surface);
        },
        log: (message) => logger.info(message),
      });
    const ownScreenDefaultSurfaceId = (connectionId: string): string =>
      ownScreenManagedSurfaceIds.get(connectionId) ?? "global";
    const ownScreenManagedRouter = createOwnScreenManagedOriginRouter({
      listConnections: () => ownScreenRegistry.listInternal(),
      getDefaultSurfaceId: ownScreenDefaultSurfaceId,
      onSurfacePrompt: (surface, prompt) => {
        ownScreenPasswordReveal.syncPrompt(surface, prompt);
        ownScreenChrome?.updateManagedPasswordPrompt(surface, prompt);
      },
      log: (message) => logger.info(message),
    });
    for (const [viewId, origin] of ownScreenTrackedViewOrigins) {
      ownScreenManagedRouter.bindViewOrigin(viewId, origin);
    }
    ownScreenViewOriginBindHook = (viewId, origin) => ownScreenManagedRouter.bindViewOrigin(viewId, origin);
    ownScreenViewOriginUnbindHook = (viewId, origin) => ownScreenManagedRouter.unbindViewOrigin(viewId, origin);
    const ownScreenFetchManagedConsole = createOwnScreenManagedConsoleFetcher({
      getConnection: (connectionId) => ownScreenRegistry.get(connectionId),
      getManagedConnection: managedConnectionFor,
      buildHeaders: (origin, managed) => ({
        ...browserJsonHeaders(origin),
        ...(managed ? managedBrowserHeaders(managed) : {}),
      }),
      fetch: consoleFetch,
    });
    let ownScreenAppearanceScheme: "dark" | "light" = entryPalette?.scheme ?? "dark";
    let ownScreenAppearanceForeground: string | undefined;
    ownScreenChrome = createOwnScreenChromeController({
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
      openRemoteStreamSocket: ({ connectionId, onMessage, onClose }) => openRemoteViewerStreamWebSocket({
        registry: ownScreenRegistry,
        connectionId,
        userAgent: ownScreenUserAgent,
        onMessage,
        onClose,
        log: (message) => logger.info(message),
      }),
      setPresenceActive: ({ surface, active, windowId }) =>
        ownScreenDetachedPresence?.setPresenceActive({ windowId, surface, active }) ?? { ok: true as const },
      sendPresence: ({ windowId, payload }) =>
        ownScreenDetachedPresence?.sendPresence({ windowId, payload }) ?? { ok: false },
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
      onViewportPanChanged: (surface, x, y) => {
        ownScreenPageSlots.setViewportPan(surface, { x, y });
      },
      onViewportPanInput: (surface, input) => {
        const rec = ownScreenRegistry.get(surface.connectionId);
        if (rec?.managedKey !== null && rec?.origin) {
          browserHost.dispatchPanInput(rec.origin, input);
        }
      },
      pickRemoteFiles: pickRemoteUploadFiles,
      runLocalPasswordAction: async (surface, action, username, origin) => {
        if (!ownScreenManagedRouter.promptForSurface(surface, browserPasswordAgent.prompt())) return;
        await browserPasswordAgent.chromeAction(action, username, origin);
      },
      setPasswordReveal: (surface, windowId, promptId, rect) => {
        const targetBase = windowId === ownScreenMainWindowId
          ? (window && !window.isDestroyed() ? window.base : null)
          : (ownScreenDetachedShells.get(windowId)?.base ?? null);
        const targetContents = windowId === ownScreenMainWindowId
          ? (window && !window.isDestroyed() ? window.consoleContents : null)
          : (ownScreenDetachedShells.get(windowId)?.consoleContents ?? null);
        ownScreenPasswordReveal.update({
          surface,
          windowId,
          promptId,
          rect,
          prompt: ownScreenManagedRouter.promptForSurface(surface, browserPasswordAgent.prompt()),
          zoom: targetContents && !targetContents.isDestroyed() ? targetContents.getZoomFactor() : 1,
          viewportBounds: targetBase && !targetBase.isDestroyed() ? targetBase.getContentBounds() : null,
          style: {
            scheme: ownScreenAppearanceScheme,
            ...(ownScreenAppearanceForeground ? { foreground: ownScreenAppearanceForeground } : {}),
          },
        });
      },
      hidePasswordRevealForSurface: (surface) => {
        ownScreenPasswordReveal.clearForSurface(surface);
      },
      onManagedSurfaceClosed: (_surface, leaseId) => {
        browserHost.relaySurface({ id: leaseId, status: "closed" });
      },
      log: (message) => logger.info(message),
    });
    const ownScreenBrowserDisplays = new Map<string, BrowserSurfaceHost>();
    teardownOwnScreenConnectionResources = (id) => {
      ownScreenPageSlots.closeConnection(id);
      ownScreenManagedSurfaceIds.delete(id);
      if (ownScreenActiveManagedSurface?.connectionId === id) {
        ownScreenActiveManagedSurface = null;
        ownScreenActiveManagedDisplay = null;
      }
      const prefix = `${id}\0`;
      for (const [displayKey, host] of [...ownScreenBrowserDisplays.entries()]) {
        if (displayKey.startsWith(prefix)) {
          host.dispose?.();
          ownScreenBrowserDisplays.delete(displayKey);
        }
      }
    };
    ownScreenManagedOriginHook = () => {
      if (ownScreenActiveManagedSurface) {
        const rec = ownScreenRegistry.get(ownScreenActiveManagedSurface.connectionId);
        if (rec && rec.managedKey !== null && rec.origin) return rec.origin;
        return null;
      }
      return localConsoleOrigin;
    };
    ownScreenZoomAppliedHook = (zoom) => {
      ownScreenPageSlots.notifyMainWindowZoomChanged(zoom);
      ownScreenChrome?.notifyWindowMetricsChanged(ownScreenMainWindowId);
    };
    ownScreenManagedSurfaceApplyHook = (surfaceRef, surface, chrome, origin) => {
      ownScreenChrome?.applyManagedSurface(surfaceRef, surface, chrome, origin);
    };
    ownScreenManagedSurfaceConcealHook = (surfaceRef) => {
      ownScreenChrome?.concealManagedSurface(surfaceRef);
    };
    ownScreenManagedNavigationFailedHook = (surfaceRef, info) => {
      ownScreenChrome?.notifyManagedNavigationFailed(surfaceRef, info);
    };
    ownScreenManagedNavigationSucceededHook = (surfaceRef) => {
      ownScreenChrome?.clearManagedNavigationFailure(surfaceRef);
    };
    ownScreenPasswordPromptHook = (prompt) => {
      ownScreenManagedRouter.syncPasswordPrompt(prompt);
    };
    ownScreenBrowserDisplayFor = (origin) => {
      const surface = ownScreenManagedRouter.resolveSurfaceForOrigin(origin);
      if (!surface) return null;
      const displayKey = `${surface.connectionId}\0${surface.surfaceId}`;
      let host = ownScreenBrowserDisplays.get(displayKey);
      if (!host) {
        host = ownScreenPageSlots.createBrowserSurfaceHost(surface);
        ownScreenBrowserDisplays.set(displayKey, host);
      }
      return { surface, host };
    };
    const ownScreenComputerCapture = createOwnScreenComputerCapture({
      resolveManagedOrigin: (target) => {
        const connection = ownScreenRegistry.get(target);
        if (!connection || connection.managedKey === null || connection.requiresJoin || !connection.origin) {
          return null;
        }
        return connection.origin;
      },
      fetch: consoleFetch,
      ...(computerUseHelper.platformVersion === 1 && computerUseHelper.executable
        ? { verifier: { executable: computerUseHelper.executable, env: computerUseHelper.env } }
        : {}),
      log: (message) => logger.info(message),
    });
    const storedThemeHint = ownScreenDeviceStorage.get("fleet-console.theme-hint");
    const initialCompanionTheme: "dark" | "light" =
      entryPalette?.scheme
      ?? (storedThemeHint === "light" || storedThemeHint === "whites" || storedThemeHint === "daywatch" || storedThemeHint === "drydock"
        ? "light"
        : "dark");
    // 화면이 듣기 시작했다고 알릴 때까지 들고 있는다. 숨은 본 창이 다시 불러오는 중에 바로 보낸 신호는 사라진다.
    let pendingCompanionFocusTarget: CompanionFocusTarget | null = null;
    let companionFocusReady = false;
    const deliverCompanionFocus = (): void => {
      if (!companionFocusReady || !pendingCompanionFocusTarget) return;
      const target = pendingCompanionFocusTarget;
      pendingCompanionFocusTarget = null;
      screenBridge?.emit("companion.focusCommodore", target);
    };
    // P1: 호버 진입 시 메인 스레드를 멈추지 않으면서 클릭 시 채팅이 포커스를 받기 전에
    // 직전 전면 외부 앱 PID·번들 정보를 확정한다. 캐시가 신선하면 동기 반환하고,
    // 만료/미스 시에만 짧은 타임아웃 가드된 비동기 조회를 완료한다.
    let cachedDarwinFrontmostPid: number | null = null;
    /** 이 앱 말고 마지막으로 앞에 있던 앱. 제독을 거치지 않고 옮겨 간 앱도 놓치지 않게 바뀔 때마다 적는다. */
    let lastDarwinFrontmostPid: number | null = null;
    if (process.platform === "darwin") {
      systemPreferences.subscribeWorkspaceNotification("NSWorkspaceDidActivateApplicationNotification", () => {
        const pid = macLocalAuth?.frontmostAppPid?.() ?? 0;
        if (pid > 0 && pid !== process.pid) lastDarwinFrontmostPid = pid;
      });
    }
    let cachedDarwinFrontmostAtMs = 0;
    let darwinFrontmostInFlight: Promise<number | null> | null = null;
    const darwinAppMetaByPid = new Map<number, { readonly bundlePath?: string; readonly bundleId?: string }>();
    const DARWIN_FRONTMOST_CACHE_TTL_MS = 10_000;
    const DARWIN_IGNORED_FRONTMOST_BUNDLES = new Set<string>([
      "com.apple.loginwindow",
      "com.apple.SecurityAgent",
    ]);
    const execFileTextAsync = (file: string, args: readonly string[], timeoutMs: number): Promise<string | null> =>
      new Promise((resolve) => {
        execFile(
          file,
          [...args],
          { encoding: "utf8", timeout: timeoutMs, windowsHide: true },
          (err, stdout) => {
            if (err || typeof stdout !== "string") {
              resolve(null);
              return;
            }
            resolve(stdout);
          },
        );
      });
    const captureDarwinFrontmostAppPid = (): number | null | Promise<number | null> => {
      if (process.platform !== "darwin") return null;
      const nowMs = Date.now();
      if (cachedDarwinFrontmostPid !== null && nowMs - cachedDarwinFrontmostAtMs < DARWIN_FRONTMOST_CACHE_TTL_MS) {
        return cachedDarwinFrontmostPid;
      }
      if (darwinFrontmostInFlight) return darwinFrontmostInFlight;
      darwinFrontmostInFlight = (async (): Promise<number | null> => {
        try {
          const asnRaw = await execFileTextAsync("lsappinfo", ["front"], 200);
          const asn = asnRaw?.trim() ?? "";
          if (!asn) return null;
          const info = await execFileTextAsync(
            "lsappinfo",
            ["info", "-only", "pid", "-only", "bundleID", "-only", "bundlepath", "-app", asn],
            200,
          );
          if (!info) return null;
          const match = /\bpid\s*=\s*(\d+)/u.exec(info);
          if (!match) return null;
          const pid = Number(match[1]);
          if (!Number.isInteger(pid) || pid <= 0) return null;
          // 우리 콘솔 본창이 초점을 갖고 있으면 외부 앱 복원 대상을 잡지 않는다.
          if (pid === process.pid) {
            if (window && !window.isDestroyed() && window.base.isFocused()) return null;
            return lastDarwinFrontmostPid !== null && isProcessAlive(lastDarwinFrontmostPid) ? lastDarwinFrontmostPid : null;
          }
          const bundleIdMatch = /bundleID\s*=\s*"([^"]+)"/u.exec(info);
          const bundleId = bundleIdMatch?.[1]?.trim();
          if (bundleId && DARWIN_IGNORED_FRONTMOST_BUNDLES.has(bundleId)) return null;
          const bundlePathMatch = /bundle path\s*=\s*"([^"]+)"/u.exec(info);
          const bundlePath = bundlePathMatch?.[1]?.trim();
          if (bundleId || bundlePath) {
            if (darwinAppMetaByPid.size >= 16) {
              const oldest = darwinAppMetaByPid.keys().next().value;
              if (oldest !== undefined) darwinAppMetaByPid.delete(oldest);
            }
            darwinAppMetaByPid.set(pid, {
              ...(bundlePath ? { bundlePath } : {}),
              ...(bundleId ? { bundleId } : {}),
            });
          }
          cachedDarwinFrontmostPid = pid;
          cachedDarwinFrontmostAtMs = Date.now();
          lastDarwinFrontmostPid = pid;
          return pid;
        } catch {
          return null;
        } finally {
          darwinFrontmostInFlight = null;
        }
      })();
      return darwinFrontmostInFlight;
    };
    const isProcessAlive = (pid: number): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (error) {
        return (error as NodeJS.ErrnoException | null)?.code === "EPERM";
      }
    };
    const restoreDarwinFrontmostAppPid = (pid: number): void => {
      if (process.platform !== "darwin" || !Number.isInteger(pid) || pid <= 0 || pid === process.pid) return;
      cachedDarwinFrontmostPid = null;
      cachedDarwinFrontmostAtMs = 0;
      const cachedMeta = darwinAppMetaByPid.get(pid);
      const script = [
        "function run(argv) {",
        '  ObjC.import("AppKit");',
        "  const targetPid = Number(argv[0]);",
        '  if (!Number.isInteger(targetPid) || targetPid <= 0) return "gone";',
        "  const target = $.NSRunningApplication.runningApplicationWithProcessIdentifier(targetPid);",
        '  if (!target || target.isNil() || target.terminated) return "gone";',
        "  target.activateWithOptions(2);",
        "  $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.035));",
        '  if (target.active) return "activated";',
        "  const url = target.bundleURL;",
        '  if (url && !url.isNil()) return "bundle:" + ObjC.unwrap(url.path);',
        '  return "fallback";',
        "}",
      ].join("\n");
      execFile(
        "osascript",
        ["-l", "JavaScript", "-e", script, "--", String(pid)],
        { encoding: "utf8", timeout: 1_500, windowsHide: true },
        (_err, stdout) => {
          const out = typeof stdout === "string" ? stdout.trim() : "";
          if (out === "activated" || out === "gone") return;
          // macOS 14+/27 협력 활성화 정책으로 백그라운드 osascript의 activateWithOptions(2)가 무시될 때
          // 프로세스가 살아 있는 경우에 한해 LaunchServices(`/usr/bin/open`) 경로로 포커스를 복원한다.
          // app.hide()를 쓰지 않으므로 투명 오버레이 패널 창은 숨겨지지 않는다.
          if (!isProcessAlive(pid)) return;
          const jxaBundlePath = out.startsWith("bundle:") ? out.slice("bundle:".length).trim() : "";
          const bundlePath = jxaBundlePath || cachedMeta?.bundlePath || "";
          if (bundlePath) {
            execFile("/usr/bin/open", [bundlePath], { timeout: 1_500, windowsHide: true }, () => undefined);
            return;
          }
          if (cachedMeta?.bundleId) {
            execFile("/usr/bin/open", ["-b", cachedMeta.bundleId], { timeout: 1_500, windowsHide: true }, () => undefined);
          }
        },
      );
    };
    const windowsFullScreenDetector = createWindowsFullScreenDetector({
      platform: process.platform,
      selfPid: process.pid,
    });
    const streamConsoleContents = () =>
      window && !window.isDestroyed() && !window.consoleContents.isDestroyed() ? window.consoleContents : null;
    const ownScreenRemoteStreamPublisher = createRemoteStreamPublisher({
      openPublisherSocket: (params) => openManagedPublisherWebSocket({
        ...params,
        log: (message) => logger.info(message),
      }),
      resolveConnection: (connectionId) => {
        const rec = ownScreenRegistry.get(connectionId);
        return rec
          ? {
            id: rec.id,
            origin: rec.origin,
            requiresJoin: rec.requiresJoin,
            approved: rec.approved,
            closed: rec.closed,
          }
          : null;
      },
      resolveConnectionIdByOrigin: (origin) =>
        ownScreenRegistry
          .listInternal()
          .find((rec) => rec.managedKey !== null && !rec.requiresJoin && rec.approved && !rec.closed && rec.origin === origin)
          ?.id ?? null,
      getConsoleContents: streamConsoleContents,
      getBrowserView: (origin, viewId) => browserHost.getViewForStream(origin, viewId),
      setBrowserJpegFallback: (origin, viewId, options) => browserHost.setStreamJpegFallback(origin, viewId, options),
      emitCommand: (command) => {
        const sender = streamConsoleContents();
        if (sender) screenBridge?.emit("streamSender.command", command, { sender });
      },
      emitRawFrame: (frame) => {
        const sender = streamConsoleContents();
        if (sender) screenBridge?.emit("streamSender.frame", frame, { sender });
      },
      userAgent: () =>
        window && !window.isDestroyed() && !window.consoleContents.isDestroyed()
          ? window.consoleContents.getUserAgent()
          : app.userAgentFallback,
      fetch: consoleFetch,
      log: (message) => logger.info(message),
    });
    ownScreenStreamPublisher = ownScreenRemoteStreamPublisher;
    // 컴패니언은 시작할 때 고른 서버를 따른다. 등록이 사라졌거나 고르지 않았으면 집 서버다.
    const startupConnectionId = (): string | null => {
      const key = wslConsoles ? desktopState.startupConsole.load() : null;
      return key && key !== HOME_CONNECTION_ID ? ownScreenRegistry.findByManagedKey(key)?.id ?? null : null;
    };
    const companionController = createCompanionController({
      showChatInactive: startInactive,
      platform: process.platform,
      store: desktopState.companion,
      initialLocale: desktopState.locale.load() ?? entryLanguage,
      initialTheme: initialCompanionTheme,
      initialHomeConnectionId: ownScreenRegistry.homeId(),
      initialStartupConnectionId: startupConnectionId(),
      initialConnections: toCompanionConnections(ownScreenRegistry, ownScreenManagedLifecycle.cachedDetails),
      initialMainWindowVisible: true,
      displays: createElectronCompanionDisplaySource(screen),
      ...(process.platform === "darwin"
        ? {
            subscribeActiveSpace: (listener: () => void) => {
              const id = systemPreferences.subscribeWorkspaceNotification("NSWorkspaceActiveSpaceDidChangeNotification", () => listener());
              return () => systemPreferences.unsubscribeWorkspaceNotification(id);
            },
            detectMacFullScreenSpace: (area: Electron.Rectangle) => detectMacFullScreenSpace(screen.getDisplayMatching(area).bounds),
            isOwnMainWindowFullScreenOnDisplay: (area: Electron.Rectangle) => {
              if (!window || window.isDestroyed() || !window.isVisible() || !window.isFullScreen()) return false;
              return screen.getDisplayMatching(window.getBounds()).id === screen.getDisplayMatching(area).id;
            },
          }
        : {}),
      ...(process.platform === "darwin" ? { pickImages: pickCompanionImages } : {}),
      isPointerPressed: () => (process.platform === "darwin" ? macLocalAuth : windowsOverlayInput)?.isPointerPressed?.() === true,
      captureFrontmostApp: captureDarwinFrontmostAppPid,
      restoreFrontmostApp: restoreDarwinFrontmostAppPid,
      passFocusBelow: (chat) => windowsOverlayInput?.passFocusBelow?.((chat as unknown as BrowserWindow).getNativeWindowHandle()) === true,
      ...(process.platform === "darwin" ? { activateApp: () => app.focus({ steal: true }) } : {}),
      detectWindowsFullScreenApp: () => windowsFullScreenDetector.check(),
      stopWindowsFullScreenDetector: () => windowsFullScreenDetector.stop(),
      globalShortcut: {
        register: (accelerator, callback) => globalShortcut.register(accelerator, callback),
        unregister: (accelerator) => globalShortcut.unregister(accelerator),
      },
      createOverlayWindow: (workArea) => {
        const win = createSecureCompanionOverlayWindow(BrowserWindow, {
          bounds: { x: workArea.x, y: workArea.y, width: workArea.width, height: workArea.height },
          iconPath: desktopResources.iconPath,
          platform: process.platform,
          screenPreloadPath: desktopResources.screenPreloadPath,
          screenSession: ownScreenSession,
          onPermissionDenied: (permission, phase) => {
            logger.info(`companion overlay permission ${phase} denied permission=${permission}`);
          },
        });
        if (process.platform === "win32") {
          try {
            // hookWindowMessage는 반환값을 바꿀 수 없어 이 창에만 네이티브 처리기를 붙인다.
            windowsOverlayInput ??= createRequire(import.meta.url)(`./companion-overlay-${process.arch}.node`) as WindowsOverlayInput;
            windowsOverlayInput(win.getNativeWindowHandle());
          } catch (error) {
            logger.error(`companion overlay input unavailable: ${describeError(error)}`);
          }
        }
        const wc = win.webContents;
        wc.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => {
          if (!isInPlace && isMainFrame) ownScreenSocketRelay.closeForSender(wc);
        });
        wc.on("render-process-gone", () => {
          ownScreenSocketRelay.closeForSender(wc);
        });
        wc.once("destroyed", () => {
          ownScreenSocketRelay.closeForSender(wc);
        });
        return win as unknown as CompanionOverlayWindowLike;
      },
      createChatWindow: (bounds) => {
        const win = createSecureCompanionChatWindow(BrowserWindow, {
          bounds,
          iconPath: desktopResources.iconPath,
          platform: process.platform,
          screenPreloadPath: desktopResources.screenPreloadPath,
          screenSession: ownScreenSession,
          onPermissionDenied: (permission, phase) => {
            logger.info(`companion chat permission ${phase} denied permission=${permission}`);
          },
        });
        const wc = win.webContents;
        wc.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => {
          if (!isInPlace && isMainFrame) ownScreenSocketRelay.closeForSender(wc);
        });
        wc.on("render-process-gone", () => {
          ownScreenSocketRelay.closeForSender(wc);
        });
        wc.once("destroyed", () => {
          ownScreenSocketRelay.closeForSender(wc);
        });
        return win as unknown as CompanionChatWindowLike;
      },
      hideMainWindow: () => window?.hide(),
      showMainWindow: async (commodoreId, objectiveId, connectionId, screen, askId) => {
        const payload: CompanionFocusTarget | null = (connectionId || commodoreId || objectiveId || screen)
          ? {
              ...(connectionId ? { connectionId } : {}),
              ...(commodoreId ? { commodoreId } : {}),
              ...(objectiveId ? { objectiveId } : {}),
              ...(askId ? { askId } : {}),
              ...(screen ? { surface: screen.surface, ...(screen.section ? { section: screen.section } : {}), ...(screen.taskforceId ? { taskforceId: screen.taskforceId } : {}) } : {}),
            }
          : null;
        if (payload) {
          pendingCompanionFocusTarget = payload;
        }
        try {
          await lifecycle.show();
        } catch (error) {
          if (pendingCompanionFocusTarget === payload) pendingCompanionFocusTarget = null;
          throw error;
        }
        deliverCompanionFocus();
      },
      getMainWindowBounds: () => (window && !window.isDestroyed() ? window.getBounds() : null),
      getBridge: () => screenBridge,
      onCloseSenderSockets: (contents) => {
        ownScreenSocketRelay.closeForSender(contents);
      },
      onStateChanged: () => {
        refreshNativeUpdateActions?.();
      },
      log: (message) => logger.info(message),
    });
    companionControllerRef = companionController;
    const handleCompanionPowerPause = (): void => {
      companionController.setPowerPaused(true);
    };
    const handleCompanionPowerResume = (): void => {
      companionController.setPowerPaused(false);
    };
    const handleCompanionOnBattery = (): void => {
      companionController.setOnBattery(true);
    };
    const handleCompanionOnAc = (): void => {
      companionController.setOnBattery(false);
    };
    powerMonitor.on("lock-screen", handleCompanionPowerPause);
    powerMonitor.on("unlock-screen", handleCompanionPowerResume);
    powerMonitor.on("suspend", handleCompanionPowerPause);
    powerMonitor.on("resume", handleCompanionPowerResume);
    powerMonitor.on("on-battery", handleCompanionOnBattery);
    powerMonitor.on("on-ac", handleCompanionOnAc);
    try {
      if (typeof powerMonitor.isOnBatteryPower === "function") {
        companionController.setOnBattery(powerMonitor.isOnBatteryPower());
      }
    } catch {
      // 초기 배터리 전원 조회 실패는 무시한다.
    }
    // 진입 선택은 배포판 등록에만 묶는다. 화면의 최근 연결이나 수신한 링크는 WSL을 깨울 권한이 없다.
    let startupId: string | null = null;
    let choosingStartup = false;
    const selectStartup = async (launching: boolean): Promise<string | null> => {
      const current = window;
      if (!wslConsoles || !current || choosingStartup || quitting || current.isDestroyed()) return null;
      const lang = (desktopState.locale.load() ?? entryLanguage).toLowerCase().startsWith("ko") ? "ko" : "en";
      const ko = lang === "ko";
      const closing = () => quitting || current.isDestroyed() || current !== window;
      const choose = async (choices: StartupChoices) => {
        if (launching) {
          const entry = startupEntry?.webContents;
          if (!entry || entry.isDestroyed()) return null;
          return chooseStartupConsole(entry, { ...choices, lang });
        }
        // 실행 중에는 작업 중인 화면을 다시 적재하지 않는다. 선택을 취소하면 현재 연결도 그대로다.
        const buttons = [ko ? "이 컴퓨터" : "This computer", ...choices.distros.map(name => name + " (WSL)"), ko ? "취소" : "Cancel"];
        const cancelId = buttons.length - 1;
        const answer = await withOwnModal(current.base, () => dialog.showMessageBox(current.base, {
          type: "question", buttons, cancelId, defaultId: cancelId, noLink: true,
          message: choices.reason === "failed"
            ? (ko ? "WSL을 시작하지 못했습니다. 다시 선택해 주세요." : "WSL could not start. Choose another Console or try again.")
            : (ko ? "어디에서 시작할까요?" : "Which Console should open?"),
          detail: ko ? "지금 전환하고 다음 실행에도 이 선택을 기억합니다. WSL을 선택하면 배포판도 함께 시작됩니다."
            : "Switch now and remember this choice at launch. Choosing WSL also starts its distribution.",
        }));
        return answer.response === cancelId ? null : answer.response - 1;
      };
      choosingStartup = true;
      try {
        return await chooseWindowsStartup({
          remembered: launching ? desktopState.startupConsole.load() : null,
          targets: () => wslConsoles.startupTargets(),
          choose,
          closing,
          start: async ({ key, distro }) => {
            if (launching) await pushRuntimeProgress?.("wsl", distro);
            const origin = await wslConsoles.start(key);
            await ownScreenManagedLifecycle.syncManagedWsl();
            const connection = ownScreenRegistry.findByManagedKey(key);
            if (!connection || connection.origin !== origin) throw new Error("wsl_startup_unavailable");
            return connection.id;
          },
          remember: (key) => {
            desktopState.startupConsole.save(key);
            companionController.setStartupConnectionId(startupConnectionId());
          },
        });
      } catch {
        logger.info("Could not load Windows startup choices");
        return launching ? HOME_CONNECTION_ID : null;
      } finally {
        choosingStartup = false;
      }
    };
    const ownScreenController = createOwnScreenController({
      startupId: () => consoleShown ? null : startupId,
      chooseStartupConsole: () => consoleShown ? selectStartup(false) : Promise.resolve(null),
      platform: process.platform,
      appVersion: app.getVersion(),
      initialLocale: entryLanguage,
      ...(chromeBand !== undefined ? { initialBandHeight: chromeBand } : {}),
      deviceStorage: ownScreenDeviceStorage,
      desktopState,
      openLocalPath: (file) => shell.openPath(file),
      openExternal: (external) => shell.openExternal(external),
      getWindow: () => window,
      connections: {
        registry: ownScreenRegistry,
        relay: ownScreenRelay,
        joinExecutor: ownScreenJoinExecutor,
        socketRelay: ownScreenSocketRelay,
        managedLifecycle: ownScreenManagedLifecycle,
      },
      pages: ownScreenPageSlots,
      capture: ownScreenComputerCapture,
      streamSender: ownScreenRemoteStreamPublisher,
      companion: companionController,
      chrome: ownScreenChrome,
      updates: {
        state: () => (shellUpdater ? toBridgeAppUpdateState(shellUpdater.snapshot()) : { phase: "idle" }),
        check: () => shellUpdater?.check(),
        download: () => shellUpdater?.download(),
        install: () => shellUpdater?.restart(),
      },
      onBandChanged: (nextBand) => {
        chromeBand = nextBand;
        screenOverlay = resolveWindowsTitleBarOverlay({
          symbolColor: screenOverlay.symbolColor,
          height: nextBand,
        });
        overlayRefresher?.applyOverlay(mainOverlay());
        placeTrafficLights();
      },
      onSignalReady: () => {
        if (consoleShown) {
          ownScreenExternalAdd.markDocumentReady();
          ownScreenBrowserOpenHandoff.markDocumentReady();
          companionFocusReady = true;
          deliverCompanionFocus();
        }
      },
      onLocaleChanged: (nextLocale) => {
        ownScreenRegistry.setLocale(nextLocale);
        ownScreenChrome?.notifyLocaleChanged();
        refreshNativeUpdateActions?.();
      },
      onAppearanceChanged: (appearance, _backdropTransparent) => {
        ownScreenAppearanceScheme = appearance.scheme;
        const hex = /^#(?:[\da-f]{6}|[\da-f]{8})$/iu;
        if (!hex.test(appearance.background) || !hex.test(appearance.foreground)) {
          logger.info("own-screen onAppearanceChanged ignored non-sRGB-hex color; keeping last valid overlay");
          return;
        }
        ownScreenAppearanceForeground = appearance.foreground;
        screenOverlay = resolveWindowsTitleBarOverlay({
          symbolColor: appearance.foreground,
          height: ownScreenController.currentBandHeight(),
        });
        overlayRefresher?.applyOverlay(mainOverlay());
        for (const caption of detachedOverlays) caption.applyOverlay(browserOverlay());
      },
      publishShellHome: (origin) => ownScreenHomeRepublisher.noteActiveOrigin(origin),
      onHomeServerRegistered: () => {
        logger.info("own-screen registered home server connection seam");
      },
      updatesEnabled: isPackaged || Boolean(process.env.FLEET_DESKTOP_DEV_UPDATE_FEED),
      log: (message) => logger.info(message),
    });
    const ownScreenExtraTopicPolicies = new Map<string, BridgeTopicPolicy>([
      ["detached.themeChanged", { audience: "detached" }],
      ["detached.localeChanged", { audience: "detached" }],
      ["detached.fontsScaleChanged", { audience: "detached" }],
    ]);
    screenBridge = createScreenBridge({
      getBootstrap: (role, caller) => {
        if (role === "detached") return ownScreenController.getDetachedBootstrapData(caller);
        if (role === "companion-overlay") return ownScreenController.getCompanionOverlayBootstrapData();
        if (role === "companion-chat") return ownScreenController.getCompanionChatBootstrapData();
        return ownScreenController.getBootstrapData();
      },
      handlers: ownScreenController.handlers,
      extraTopicPolicies: ownScreenExtraTopicPolicies,
      log: (message) => logger.info(message),
    });
    companionController.start();
    ownScreenUpdateEmitHook = (state) => { screenBridge?.emit("updates.stateChanged", state); };
    const unsubOwnScreenRegistry = ownScreenRegistry.subscribe(() => {
      companionController.setHomeConnectionId(ownScreenRegistry.homeId());
      companionController.setStartupConnectionId(startupConnectionId());
      companionController.setConnections(
        toCompanionConnections(ownScreenRegistry, ownScreenManagedLifecycle.cachedDetails),
      );
      screenBridge?.emit("connections.changed", {
        all: toBridgeConnectionRecords(ownScreenRegistry.listProjections(), ownScreenManagedLifecycle.cachedDetails),
        homeId: ownScreenRegistry.homeId(),
      });
    });
    const ownScreenExternalAdd = createExternalAccessLinkCoordinator({
      joinExecutor: ownScreenJoinExecutor,
      onBeforeHandleLink: async () => {
        await lifecycle.show();
      },
      emitExternalAdd: (result) => {
        screenBridge?.emit("connections.externalAdd", result);
      },
      log: (message) => logger.info(message),
    });
    ownScreenExternalAddHook = (link) => ownScreenExternalAdd.enqueue(link);
    const ownScreenBrowserOpenHandoff = createBrowserOpenHandoffCoordinator({
      onBeforeDeliver: async () => {
        if (process.platform === "darwin") app.focus({ steal: true });
        await lifecycle.show();
        if (process.platform === "darwin") app.focus({ steal: true });
      },
      emit: (payload) => {
        screenBridge?.emit("shell.openBrowserHandoff", payload);
      },
      log: (message) => logger.info(message),
    });
    ownScreenBrowserOpenHandoffHook = (payload) => ownScreenBrowserOpenHandoff.enqueue(payload);
    ownScreenResolveManagedConnectionIdHook = (connection) => {
      if (connection.key === HOME_CONNECTION_KEY) return ownScreenRegistry.homeId();
      if (isWslConnectionKey(connection.key) || isSshConnectionKey(connection.key)) {
        const wslId = ownScreenRegistry.findByManagedKey(connection.key.slice(connection.key.indexOf(":") + 1))?.id;
        if (wslId) return wslId;
      }
      return ownScreenRegistry.listInternal().find((entry) => entry.origin === connection.origin)?.id ?? null;
    };
    let detachScreenBridge: (() => void) | null = null;
    let detachOwnScreenCapture: (() => void) | null = null;
    let unbindOwnScreenWindow: (() => void) | null = null;
    ownScreenDisposeHook = (): void => {
      onStartupEntryDismissed = null;
      recoverUpdate = undefined;
      ownScreenWslSyncHook = null;
      ownScreenHomeDetailsHook = null;
      ownScreenUpdateEmitHook = null;
      ownScreenExternalAdd.markDocumentNotReady();
      ownScreenExternalAddHook = null;
      ownScreenBrowserOpenHandoff.markDocumentNotReady();
      companionFocusReady = false;
      ownScreenBrowserOpenHandoffHook = null;
      ownScreenResolveManagedConnectionIdHook = null;
      ownScreenManagedLifecycle.dispose();
      ownScreenDetachedPresence?.dispose();
      ownScreenSocketRelay.dispose();
      ownScreenRelay.dispose();
      ownScreenHomeObserveHook = null;
      ownScreenWslObserveHook = null;
      ownScreenHomeRepublisher.dispose();
      ownScreenRemoteShellPublisher.dispose();
      unsubOwnScreenRegistry();
      detachScreenBridge?.();
      detachScreenBridge = null;
      detachOwnScreenCapture?.();
      detachOwnScreenCapture = null;
      ownScreenComputerCapture.dispose();
      ownScreenRemoteStreamPublisher.dispose();
      if (ownScreenStreamPublisher === ownScreenRemoteStreamPublisher) {
        ownScreenStreamPublisher = null;
      }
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
      ownScreenManagedRouter.clear();
      ownScreenTrackedViewOrigins.clear();
      ownScreenManagedSurfaceApplyHook = null;
      ownScreenManagedSurfaceConcealHook = null;
      ownScreenManagedOriginHook = null;
      ownScreenZoomAppliedHook = null;
      ownScreenBrowserDisplayFor = null;
      ownScreenActiveManagedSurface = null;
      ownScreenActiveManagedDisplay = null;
      ownScreenBrowserDisplays.clear();
      ownScreenPasswordReveal.disposeAll();
      detachOwnScreenPasswordRevealSession();
      ownScreenChrome?.dispose();
      ownScreenChrome = null;
      ownScreenDetachedShells.clear();
      ownScreenPageSlots.dispose();
      powerMonitor.removeListener("resume", wakeServers);
      powerMonitor.removeListener("lock-screen", handleCompanionPowerPause);
      powerMonitor.removeListener("unlock-screen", handleCompanionPowerResume);
      powerMonitor.removeListener("suspend", handleCompanionPowerPause);
      powerMonitor.removeListener("resume", handleCompanionPowerResume);
      powerMonitor.removeListener("on-battery", handleCompanionOnBattery);
      powerMonitor.removeListener("on-ac", handleCompanionOnAc);
      companionController.dispose();
      if (companionControllerRef === companionController) companionControllerRef = null;
      // 창이 아직 열려 있는 종료 준비(farewell) 구간에는 IPC 처리기를 선해제하지 않고 호출만 정지시켜
      // `No handler registered for 'fleet-desktop:call'` 오류 폭주를 막는다.
      if (screenBridge?.beginShutdown) {
        screenBridge.beginShutdown();
      }
      const bridgeToDispose = screenBridge;
      app.once("will-quit", () => {
        bridgeToDispose?.dispose();
      });
      ownScreenController.dispose();
    };
    ownScreenCutoutsHook = () => ownScreenController.notifyCutoutsChanged();

    const launch = createLaunchController({
      startInactive,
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
          titleBarOverlay: mainOverlay(),
          ...(chromeBand !== undefined ? { chromeBand } : {}),
          screenPreloadPath: desktopResources.screenPreloadPath,
          screenSession: ownScreenSession,
          // 숨기기·띄우기마다 setBackgroundThrottling 을 바꾸지 않는다. macOS 에서 숨은 동안 다시 불러온 문서는
          // 띄울 때 false 로 바꾸면 보임 상태를 전달받지 못해, 창 크기를 바꿀 때까지 빈 화면에 멈춘다.
          backgroundThrottling: true,
          // Windows에서는 창을 줄였다 숨겨도 버퍼가 그대로여서 macOS에만 건다.
          ...(process.platform === "darwin" ? { hideRelease: { displayBounds: (bounds) => screen.getDisplayMatching(bounds).bounds } } : {}),
        });
        window = createdWindow;
        ownScreenController.resetSignalReady();
        // maximize()는 숨은 창도 먼저 띄우므로 첫 show 뒤에 건다.
        if (initialWindow.maximized) createdWindow.base.once("show", () => createdWindow.base.maximize());
        trackWindowState(createdWindow.base, desktopState.window, createdWindow);
        overlayRefresher = process.platform === "win32"
          ? createTitleBarOverlayRefresher(createdWindow.base, {
            screen,
            initialOverlay: mainOverlay(),
            getZoomFactor: () => createdWindow.consoleContents.getZoomFactor(),
          })
          : null;
        createdWindow.onVisibilityChange((visible) => {
          companionController.setMainWindowVisible(visible);
          browserHost.places();
          if (visible) hiddenBrowserParkingHost.hide();
        });
        createdWindow.base.on("minimize", () => {
          companionController.setMainWindowMinimized(true);
        });
        createdWindow.base.on("restore", () => {
          companionController.setMainWindowMinimized(false);
        });
        createdWindow.base.on("show", () => {
          companionController.setMainWindowMinimized(false);
        });
        createdWindow.base.on("enter-full-screen", () => {
          companionController.notifyMainWindowFullScreenChanged();
        });
        createdWindow.base.on("leave-full-screen", () => {
          companionController.notifyMainWindowFullScreenChanged();
        });
        createdWindow.base.on("focus", () => {
          lastDarwinFrontmostPid = null;
          cachedDarwinFrontmostPid = null;
          cachedDarwinFrontmostAtMs = 0;
          companionController.clearCapturedFrontmostApp();
          companionController.notifyMainWindowFocused();
        });
        createdWindow.base.once("closed", () => {
          companionController.setMainWindowVisible(false);
          ownScreenExternalAdd.markDocumentNotReady();
          ownScreenBrowserOpenHandoff.markDocumentNotReady();
          companionFocusReady = false;
          ownScreenRelay.cancelAll();
          ownScreenSocketRelay.closeForSender(createdWindow.consoleContents);
          detachOwnScreenCapture?.();
          detachOwnScreenCapture = null;
          ownScreenComputerCapture.clear();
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
          ownScreenController.dispose();
          browserHost.stopAll();
          hiddenBrowserParkingHost.dispose();
          overlayRefresher?.stop();
          overlayRefresher = null;
          // BaseWindow closed does not destroy child WebContentsView renderers — close explicitly.
          dismissStartupEntry();
          try {
            if (!createdWindow.consoleContents.isDestroyed()) createdWindow.consoleContents.close();
          } catch { /* already torn down */ }
          window = null;
          consoleShown = false;
        });
        controls.attachWindow(createdWindow);
        lifecycle.attachWindow(createdWindow);
        ownScreenMainWindowId = "main";
        unregisterMainPopupPool?.();
        ownScreenMainPopupPool?.dispose();
        ownScreenMainPopupPool = createPopupLayerPool<WebContentsView>({
          windowId: ownScreenMainWindowId,
          openerContents: createdWindow.consoleContents,
          hostWindow: createdWindow.base,
          getContentBounds: () => createdWindow.getContentBounds(),
          getZoomFactor: () =>
            (createdWindow.consoleContents.isDestroyed() ? 1 : createdWindow.consoleContents.getZoomFactor()),
          createSlotView: (_slot, opts, sanitized) =>
            createElectronPopupSlotView(WebContentsView, opts, sanitized),
          setPopupPool: (next) => createdWindow.stack.setPopupPool(next),
          resolvePointerTargetBelow: (sourceView, point) =>
            createdWindow.stack.resolvePointerTargetBelow(sourceView, point),
          log: (message) => logger.info(message),
        });
        unregisterMainPopupPool = ownScreenPopupPools.register(ownScreenMainWindowId, ownScreenMainPopupPool);
        applyOwnScreenWindowPolicy(createdWindow.consoleContents, {
          role: "main",
          allowPopupWindowOpen: (details) => ownScreenMainPopupPool?.handleWindowOpen(details) ?? null,
          isCaptureReservationActive: () => ownScreenComputerCapture.isReservationActive(),
          isCompanionChatContents: (wc) => companionControllerRef?.isChatWebContents(wc) === true,
          onPermissionDenied: (permission, phase) => logger.info(`own-screen permission ${phase} denied permission=${permission}`),
        });
        detachOwnScreenCapture?.();
        detachOwnScreenCapture = ownScreenComputerCapture.attach(createdWindow.consoleContents);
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
        createdWindow.consoleContents.on("did-start-navigation", createOwnScreenStartNavigationHandler({
          clearComputerCapture: () => { ownScreenComputerCapture.clear(); },
          markDocumentNotReady: () => {
            ownScreenExternalAdd.markDocumentNotReady();
            ownScreenBrowserOpenHandoff.markDocumentNotReady();
            companionFocusReady = false;
          },
          cancelAllRelays: () => { ownScreenRelay.cancelAll(); },
          closeSenderSockets: () => { ownScreenSocketRelay.closeForSender(createdWindow.consoleContents); },
        }));
        createdWindow.consoleContents.on("render-process-gone", () => {
          ownScreenComputerCapture.clear();
          ownScreenExternalAdd.markDocumentNotReady();
          ownScreenBrowserOpenHandoff.markDocumentNotReady();
          companionFocusReady = false;
          ownScreenRelay.cancelAll();
          ownScreenSocketRelay.closeForSender(createdWindow.consoleContents);
        });
        createdWindow.consoleContents.on("did-navigate", (_event, url) => {
          if (isDesktopAppOrigin(url)) controls.onConsoleCommitted(createdWindow.consoleContents);
        });
        createdWindow.consoleContents.on("before-input-event", (event) => { if (startupEntry) event.preventDefault(); });
        createdWindow.consoleContents.on("zoom-changed", (_event, zoomDirection) => {
          controls.zoomChanged(createdWindow.consoleContents, zoomDirection);
          refreshNativeChrome();
          ownScreenController.notifyCutoutsChanged();
          ownScreenPageSlots.notifyMainWindowZoomChanged(createdWindow.consoleContents.getZoomFactor());
          ownScreenChrome?.notifyWindowMetricsChanged(ownScreenMainWindowId);
          browserHost.refresh();
        });
        // 칸의 자리와 페이지 자리는 이 셸이 정한다 — 창 크기가 바뀌면 같은 틱에 Console·크롬·페이지를 함께 다시 놓는다.
        createdWindow.base.on("resize", () => {
          if (createdWindow.isReleasing()) return;
          const bounds = createdWindow.stack.layoutConsole();
          startupEntry?.setBounds(bounds);
          ownScreenPageSlots.notifyMainWindowResized();
          ownScreenChrome?.notifyWindowMetricsChanged(ownScreenMainWindowId);
          browserHost.refresh();
        });
        // 시작 시 복원되는 줌은 이벤트를 내지 않는다 — 로드가 끝난 자리에서 네이티브 크롬의 기하를 재확인한다.
        createdWindow.consoleContents.on("did-finish-load", () => {
          refreshNativeChrome();
          ownScreenController.notifyCutoutsChanged();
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
        overlayRefresher?.applyOverlay(mainOverlay());
        await startupEntry.webContents.loadFile(desktopResources.entryPagePath);
        if (!startInactive) startupEntry.webContents.focus();
        return createdWindow;
      },
      screenUrl: DESKTOP_SCREEN_ENTRY_URL,
      waitForScreenReady: async () => {
        try {
          const signaled = await ownScreenController.waitForSignalReady(3_000);
          logger.info(`own-screen signalReady ${signaled ? "received" : "timed out; continuing dismiss"}`);
          ownScreenExternalAdd.markDocumentReady();
          ownScreenBrowserOpenHandoff.markDocumentReady();
          companionFocusReady = true;
          deliverCompanionFocus();
        } finally {
          if (!startInactive && window && !window.isDestroyed()) startupEntry?.webContents.focus();
        }
      },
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
      dismissEntry: dismissStartupEntry,
      handoffOrigin: (origin) => {
        localConsoleOrigin = origin;
        ownScreenRemoteShellPublisher.onHomeOriginChanged(origin);
        // 집 Console 기동·채택 결과를 연결 명부·수명 다리·관리 브라우저에 넘긴다.
        ownScreenManagedLifecycle.notifyHomeRecovered(origin, "self-recovery");
        ownScreenController.registerHomeServerConnection({ origin });
        controls.handoffStarted();
        placeTrafficLights();
        void syncManagedBrowsers(origin);
      },
      // 프로그램이 건 줌은 zoom-changed를 내지 않는다 — 저장 줌을 건 뒤 신호등을 실제 줌에 다시 맞춘다(Windows 오버레이는 손대지 않는다).
      onConsoleLoaded: () => {
        consoleShown = true;
        controls.onConsoleLoaded();
        placeTrafficLights();
        ownScreenController.notifyCutoutsChanged();
        ownScreenExternalAdd.markDocumentReady();
        ownScreenBrowserOpenHandoff.markDocumentReady();
        companionFocusReady = true;
        deliverCompanionFocus();
        if (isPackaged) scheduleConsolePreparation(startupId !== null && startupId !== HOME_CONNECTION_ID);
      },
      onFirstRunFailure: async () => showFirstRunFailure(),
      onWindowReady: (push) => { pushRuntimeProgress = push; },
      pushEntry: pushEntrySnapshot,
      beforeStart: async () => {
        startupId = await selectStartup(true);
      },
      startOrAdopt: async (report) => {
        // 통합 사이드바에는 집 Console이 필요하다. WSL로 들어갈 때만 설치된 버전을 우선하며
        // 설치본이 없거나 API가 맞지 않으면 아래 필수 설치·복구 경로를 그대로 거친다.
        // 미룬 업데이트는 화면이 열린 뒤 따로 준비하고, 여기서는 지난번에 준비된 것만 켜기 전에 바꿔 넣는다.
        skipNextPackagedReleaseCheck = applyPreparedConsole = startupId !== null && startupId !== HOME_CONNECTION_ID;
        try {
          return await startHomeConsole(report);
        } finally {
          skipNextPackagedReleaseCheck = applyPreparedConsole = false;
        }
      },
      checkHomeContract: (origin) => checkHomeConsoleContract(origin, { fetch: consoleFetch }),
      ...(isPackaged
        ? {
          recoverHomeConsole: async ({ origin, wait, push }) => {
            try {
              let nodeManifest: NodeRuntimeManifest | null = null;
              return await recoverIncompatibleHomeConsole({
                installedVersion: () => readInstalledVersion(runtimePaths.latest),
                runningVersion: origin ? () => readHomeRunningVersion(origin, { fetch: consoleFetch }) : undefined,
                checkRelease: (currentVersion) => requiredReleases.check(currentVersion),
                ensureNodeRuntime: async () => {
                  nodeManifest = await ensurePackagedNodeRuntime(runtimePaths, push);
                  await reconcileConsoleInstallations(runtimePaths, createInstallerFileSystem());
                },
                downloadTarball: async (release) => {
                  await fs.promises.mkdir(runtimePaths.console, { recursive: true });
                  const downloadDir = await fs.promises.mkdtemp(path.join(runtimePaths.console, ".required-download-"));
                  try {
                    const tarballPath = await downloadVerifiedConsoleTarball(release, { directory: downloadDir });
                    return {
                      path: tarballPath,
                      cleanup: () => fs.promises.rm(downloadDir, { recursive: true, force: true }),
                    };
                  } catch (error) {
                    await fs.promises.rm(downloadDir, { recursive: true, force: true }).catch(() => {});
                    throw error;
                  }
                },
                stopSidecar: async () => {
                  wait("stop-ladder");
                  await supervisor.stop();
                },
                installRelease: async (release, tarballPath) => {
                  const manifest = nodeManifest ?? await ensurePackagedNodeRuntime(runtimePaths, push);
                  const installerDependencies = createConsoleInstallerDependencies();
                  await installConsole({
                    paths: runtimePaths,
                    nodeRoot: runtimePaths.node,
                    packageName: PACKAGE_NAME,
                    release,
                    allowExperimentVersion: readConsoleReleaseTagOverride(process.env).kind === "tag",
                    nodeRuntimeVersion: manifest.version,
                    platform: process.platform,
                    dependencies: {
                      ...installerDependencies,
                      downloadTarball: async () => tarballPath,
                    },
                  });
                },
                startSidecar: async () => {
                  skipNextPackagedReleaseCheck = true;
                  try {
                    return await startHomeConsole({ wait });
                  } finally {
                    skipNextPackagedReleaseCheck = false;
                  }
                },
                onProgress: (state, detail, progress) => push(state === "checking" ? "compatibility" : state, detail, progress),
                log: (message) => logger.info(message),
              });
            } catch (error) {
              logger.error(`home console required update failed: ${describeError(error)}`);
              throw error;
            }
          },
        }
        : {}),
      waitForUpdateRetry: async () => {
        const currentWindow = window;
        const entryView = startupEntry;
        if (!currentWindow || currentWindow.isDestroyed() || !entryView || entryView.webContents.isDestroyed()) return false;
        return new Promise<boolean>((resolve) => {
          let settled = false;
          const finish = (clicked: boolean): void => {
            if (settled) return;
            settled = true;
            currentWindow.base.off("closed", onAbort);
            entryView.webContents.off("destroyed", onAbort);
            app.off("before-quit", onAbort);
            resolve(clicked);
          };
          const onAbort = (): void => finish(false);
          currentWindow.base.once("closed", onAbort);
          entryView.webContents.once("destroyed", onAbort);
          app.once("before-quit", onAbort);
          void waitForEntryAction(entryView.webContents).then(finish, () => finish(false));
        });
      },
    });
    return launch.start() as Promise<DesktopShellWindow>;
  }, async () => {
    await farewell.run(async () => {
      // 한 대상의 정지 실패로 다른 대상의 정지가 진행 중일 때 관리 권한을 복원하지 않는다.
      const tasks = [
        async () => {
          const chrome = chromeConnection;
          chromeConnection = null;
          await chrome?.stop();
        },
        async () => {
          const stopping = computerUseHost;
          computerUseHost = null;
          await stopping?.stop();
        },
        async () => { await homeTransition?.catch(() => {}); await supervisor.stop(); },
        () => wslConsoles?.stopAll(),
        () => sshConsoles.stopAll(),
        persistOpenProfileSessionCookies,
      ];
      const settled = await Promise.allSettled(tasks.map(async (run) => run()));
      const failure = settled.find((result) => result.status === "rejected");
      if (failure) throw failure.reason;
    });
    // 실패 후 창이 살아남을 수 있는 동안은 브리지와 화면을 폐기하지 않는다.
    managedUpdates.stop();
    for (const dispose of [ownScreenDisposeHook, () => browserHost.stopAll(), () => hiddenBrowserParkingHost.dispose(), () => remoteShell.cleanupAll()]) {
      try { dispose?.(); } catch (error) { logger.error(`desktop quit cleanup failed: ${describeError(error)}`); }
    }
    ownScreenDisposeHook = null;
  }, {
    shouldKeepAliveOnWindowAllClosed: () => companionControllerRef?.isAlive() === true,
    onBeforeQuit: () => {
      quitting = true;
      consolePreparation.abort();
      appliedManagedSyncGeneration = ++managedSyncGeneration;
      managedConnections.settle([]);
      if (browserSyncTimer) clearInterval(browserSyncTimer);
      browserSyncTimer = null;
      wslConsoles?.beginQuit();
      sshConsoles.beginQuit();
      managedUpdates.pause();
      companionControllerRef?.prepareForQuit();
    },
    onQuitPreparationFailed: async () => {
      await Promise.allSettled([homeTransition, wslConsoles?.recoverFromFailedQuit(), sshConsoles.recoverFromFailedQuit()]);
      computerUseHost ??= startComputerUseHost();
      chromeConnection ??= startChrome();
      managedUpdates.resume();
      quitting = false;
      startManagedObservation();
      ownScreenHomeDetailsHook?.();
      ownScreenWslSyncHook?.();
      void syncManagedBrowsers(currentShownConsoleOrigin()).catch((error) => logger.error(`managed recovery failed: ${describeError(error)}`));
      companionControllerRef?.recoverFromFailedQuit();
    },
  });
  // 갱신기는 패키징된 앱에서만 산다. 개발 실행에서는 갱신 소스를 직접 지정했을 때만 깨어난다 —
  // 이 동선을 눈으로 확인하려면 어딘가에서 한 번은 실제로 밟아 봐야 하기 때문이다.
  const developmentConfigPath = isPackaged ? undefined : writeDevelopmentUpdateConfig(app.getPath("userData"), process.env.FLEET_DESKTOP_DEV_UPDATE_FEED, logger);
  shellUpdater = isPackaged || developmentConfigPath
    ? createShellUpdater({
      updater: autoUpdater,
      currentVersion: () => app.getVersion(),
      publish: (snapshot) => {
        ownScreenUpdateEmitHook?.(toBridgeAppUpdateState(snapshot));
        refreshNativeUpdateActions?.();
      },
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
    zoomIn: () => { controls.zoomIn(); refreshNativeChrome(); ownScreenCutoutsHook?.(); },
    zoomOut: () => { controls.zoomOut(); refreshNativeChrome(); ownScreenCutoutsHook?.(); },
    actualSize: () => { controls.actualSize(); refreshNativeChrome(); ownScreenCutoutsHook?.(); },
    reloadConsole: () => controls.reloadConsole(),
    consoleReady: () => controls.consoleReady(),
    getLocale: () => desktopState.locale.load() ?? entryLanguage,
    updates,
    companion: {
      isSnoozed: () => companionControllerRef?.getState().snoozed === true,
      getLocale: () => desktopState.locale.load() ?? entryLanguage,
      toggleSnoozed: () => {
        if (!companionControllerRef) return;
        companionControllerRef.toggleSnoozed();
        refreshNativeUpdateActions?.();
      },
      resetPosition: () => {
        companionControllerRef?.resetPosition();
      },
      summonChat: () => {
        companionControllerRef?.summonChat();
      },
      openPlanning: () => {
        companionControllerRef?.openPlanning();
      },
      getPreferences: () =>
        companionControllerRef?.getPreferences()
        ?? desktopState.companion.load().preferences
        ?? DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
      setPreferences: (patch: Parameters<CompanionController["setPreferences"]>[0]) => {
        companionControllerRef?.setPreferences(patch);
        refreshNativeUpdateActions?.();
      },
      getShortcutAccelerator: () => {
        const sc = companionControllerRef?.getShortcut();
        return sc && sc.enabled && sc.status === "registered" ? sc.accelerator : null;
      },
      listDisplays: () => companionControllerRef?.listDisplays() ?? [],
      selectDisplay: (displayId: number) => {
        companionControllerRef?.selectDisplay(displayId);
        refreshNativeUpdateActions?.();
      },
    },
  };
  trayHolder.current = createDesktopTray(process.platform, Tray, desktopResources, actions, Menu);
  refreshNativeUpdateActions = () => {
    installApplicationMenu(Menu, actions, process.platform, window && !window.isDestroyed() ? window.base : undefined);
    // macOS에서는 context menu가 좌클릭을 가로채므로, 클릭으로 창을 표시하는 트레이에 메뉴를 절대 붙이지 않는다.
    if (shouldConfigureTray(process.platform) && trayHolder.current) configureTray(trayHolder.current, Menu, actions);
  };
  refreshNativeUpdateActions();
  await lifecycle.start();
  // 액세스 링크는 창을 하나 더 만들지 않고 새 셸(`--own-screen`) 메인 `add()` + `connections.externalAdd` 경로로 넘긴다.
  deliverAccessLink = (link) => {
    routeFleetProtocolLink(link, {
      onBrowserDeepLink: (target) => ownScreenBrowserOpenHandoffHook?.({ connectionId: null, ...target }),
      onOtherLink: (other) => ownScreenExternalAddHook?.(other),
    });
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

async function ensurePackagedNodeRuntime(
  runtimePaths: ReturnType<typeof resolveRuntimePaths>,
  progress: RuntimeProgress,
): Promise<NodeRuntimeManifest> {
  const manifest = JSON.parse(fs.readFileSync(path.resolve(sourceDirectory, "build", "node-runtime.json"), "utf8")) as NodeRuntimeManifest;
  // isValid 판정 전에 reconcile을 먼저 돌려, 교체 중 종료로 node가 사라지고 node.rollback만 남은 경우
  // 다운로드(오프라인 시 실패)로 가기 전에 유효한 이전 런타임을 복원한다(console latest.rollback과 대칭).
  await reconcileNodeRuntime(runtimePaths.node);
  if (!(await isManagedNodeRuntimeValid(runtimePaths.node, manifest, process.platform))) {
    await progress("node", undefined, 0);
    await bootstrapNodeRuntime({ destination: runtimePaths.node, manifest, platform: process.platform, architecture: process.arch });
  }
  return manifest;
}

async function resolvePackagedRuntime(
  runtimePaths: ReturnType<typeof resolveRuntimePaths>,
  releases: ReturnType<typeof createReleaseChecker>,
  progress: RuntimeProgress,
  logger: DesktopLogger,
  options: { readonly skipReleaseCheck?: boolean; readonly applyPrepared?: boolean } = {},
): Promise<SidecarRuntime> {
  try {
    if (!options.skipReleaseCheck) await progress("checking");
    const manifest = await ensurePackagedNodeRuntime(runtimePaths, progress);
    const engine = readConsoleNodeEngine(runtimePaths.latest);
    if (!satisfiesNodeEngine(manifest.version, engine)) throw new Error("managed_node_engine_unsupported");
    await reconcileConsoleInstallations(runtimePaths, createInstallerFileSystem());
    if (options.applyPrepared) {
      try {
        const version = await promotePreparedConsole(runtimePaths, manifest.version);
        if (version) logger.info(`home Console ${version} was prepared earlier and is now installed`);
      } catch (error) {
        logger.error(`prepared Console was not used: ${describeError(error)}`);
      }
    }
    const installedVersion = readInstalledVersion(runtimePaths.latest);
    if (!options.skipReleaseCheck || !installedVersion) {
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

/** macOS 화면 기록·손쉬운 사용 권한 상태를 묻지 않고 읽기만 한다. */
function readMacOsPermissions(): {
  readonly screenRecording: BridgeOsPermissionStatus;
  readonly accessibility: BridgeOsPermissionStatus;
} | undefined {
  if (process.platform !== "darwin") return undefined;
  let screenRecording: BridgeOsPermissionStatus = "not-determined";
  try {
    const raw = systemPreferences.getMediaAccessStatus("screen");
    if (raw === "granted" || raw === "denied" || raw === "not-determined" || raw === "restricted") {
      screenRecording = raw;
    }
  } catch { /* unreadable TCC state */ }
  let accessibility: BridgeOsPermissionStatus = "denied";
  try {
    accessibility = systemPreferences.isTrustedAccessibilityClient(false) ? "granted" : "denied";
  } catch { /* unreadable TCC state */ }
  return { screenRecording, accessibility };
}
