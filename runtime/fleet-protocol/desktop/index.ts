import path from "node:path";
import {
  DESKTOP_BROWSER_PROFILE_ID,
  isDesktopBrowserChrome,
  type DesktopBrowserChrome,
} from "./browser-chrome.js";
import {
  isRemoteBrowserFileChooserPrompt,
  isRemoteBrowserPasswordPrompt,
  isRemoteBrowserPermissionPrompt,
  isRemoteBrowserSelectPopup,
  isViewerCaptureQuality,
  type RemoteBrowserFileChooserPrompt,
  type RemoteBrowserPasswordPrompt,
  type RemoteBrowserPermissionPrompt,
  type RemoteBrowserSelectPopup,
  type ViewerCaptureQuality,
} from "./browser-remote.js";
export * from "./browser-chrome.js";
export * from "./browser-remote.js";
import type {
  BrowserExecutionHost,
  DesktopBrowserAccessPath,
  DesktopBrowserPlatform,
  DesktopBrowserSurface,
  DesktopBrowserSurfaceRelay,
} from "./browser-surface.js";
export * from "./browser-surface.js";
export * from "./computer-use-relay.js";
export * from "./record.js";
export * from "./browser-record.js";

export const DESKTOP_COMPUTER_CAPTURE_PATH = "/api/v1/desktop/computer-capture";
export interface DesktopComputerCaptureTarget {
  readonly id: string;
  readonly pid: number;
  readonly windowId: number;
  readonly processStartedAt: number;
  readonly title: string;
}
export function isDesktopComputerCaptureTarget(value: unknown): value is DesktopComputerCaptureTarget {
  if (!value || typeof value !== "object") return false;
  const target = value as Partial<DesktopComputerCaptureTarget>;
  return typeof target.id === "string" && /^[a-zA-Z0-9-]{1,80}$/.test(target.id)
    && Number.isSafeInteger(target.pid) && (target.pid ?? 0) > 0
    && Number.isSafeInteger(target.windowId) && (target.windowId ?? 0) > 0
    && Number.isFinite(target.processStartedAt) && (target.processStartedAt ?? 0) > 0
    && typeof target.title === "string" && target.title.length <= 4096;
}

export type ConsoleOwnerKind = "cli" | "desktop";

export interface ConsoleOwnerMetadata {
  readonly kind: ConsoleOwnerKind;
  readonly id: string;
  readonly protocolVersion: number;
}

export interface DesktopProtocolEnvironment {
  readonly owner: ConsoleOwnerMetadata;
  readonly resourceRoot: string;
  /** The managing Desktop asked for the lock token on every loopback request. */
  readonly localKeyRequired: boolean;
}

export interface CanonicalConsolePaths {
  readonly dir: string;
  readonly lockFile: string;
  readonly dataDir: string;
  readonly stateFile: string;
  readonly settingsFile: string;
  readonly capturesDir: string;
}

export interface ResolveCanonicalConsolePathsInput {
  readonly tmpDir: string;
  readonly uid: number;
  readonly fleetDataDir: string;
  readonly consoleDirOverride?: string;
}

export interface ResolveCanonicalLocalConsolePathsInput {
  readonly packageRoot: string;
}

export const DESKTOP_PROTOCOL_VERSION = 1;
export const DESKTOP_RESOURCE_ROOT_ENV = "FLEET_CONSOLE_RESOURCE_ROOT";
export const DESKTOP_OWNER_ID_ENV = "FLEET_CONSOLE_OWNER_ID";
export const DESKTOP_OWNER_KIND_ENV = "FLEET_CONSOLE_OWNER_KIND";
export const DESKTOP_PROTOCOL_VERSION_ENV = "FLEET_CONSOLE_PROTOCOL_VERSION";
/**
 * Set to `required` by a Desktop whose managed Console runs on a machine other people also use, where loopback alone
 * admits their accounts too. The Console then refuses every loopback request that does not prove the lock token. Unset
 * keeps the loopback listener open to local browsers and tools. Consoles older than this setting ignore it.
 */
export const DESKTOP_LOCAL_KEY_ENV = "FLEET_CONSOLE_LOCAL_KEY";
export const DESKTOP_LOCAL_KEY_REQUIRED = "required";
/**
 * Carries the lock token as proof of entry only. Requests a screen document started use this header, never
 * `Authorization`, so relaying them does not give the document the managing Desktop's own rights.
 */
export const LOCAL_KEY_HEADER = "x-fleet-local-key";
export const DESKTOP_RESOURCE_ROOT_MARKER = ".fleet-console-resource-root";
export const DESKTOP_DEVELOPMENT_ENV = "FLEET_CONSOLE_DESKTOP_DEVELOPMENT";
/**
 * Optional capability a shell grants its managed Console: the shell procures Console builds from
 * this source. A managed Console without it runs under a shell that cannot install what Console's
 * own updater would offer, so its updates wait for a shell update instead.
 */
export const DESKTOP_CONSOLE_SOURCE_ENV = "FLEET_DESKTOP_CONSOLE_SOURCE";
export const DESKTOP_CONSOLE_SOURCE_GITHUB_RELEASE = "github-release";

const LOCK_DIR_NAME = "fleet-console";
const LOCK_FILE_NAME = "console.lock";
const CONSOLE_DATA_DIR_NAME = "console";
const CONSOLE_STATE_FILE_NAME = "state.json";
const CONSOLE_SETTINGS_FILE_NAME = "settings.json";
const CONSOLE_CAPTURES_DIR_NAME = "captures";

export function hasDesktopGithubReleaseConsoleSource(env: Readonly<Record<string, string | undefined>>): boolean {
  return env[DESKTOP_CONSOLE_SOURCE_ENV] === DESKTOP_CONSOLE_SOURCE_GITHUB_RELEASE;
}

export function isDesktopDevelopmentEnvironment(env: Readonly<Record<string, string | undefined>>): boolean {
  return env[DESKTOP_DEVELOPMENT_ENV] === "1";
}

export function isCompatibleDesktopOwner(owner: ConsoleOwnerMetadata | undefined, version: string, expected: { readonly id: string; readonly version: string }): boolean {
  return owner?.kind === "desktop"
    && owner.id === expected.id
    && owner.protocolVersion === DESKTOP_PROTOCOL_VERSION
    && version === expected.version;
}

export function resolveCanonicalStableConsolePaths(input: ResolveCanonicalConsolePathsInput): CanonicalConsolePaths {
  const dir = input.consoleDirOverride ?? path.join(input.tmpDir, `${LOCK_DIR_NAME}-${input.uid}-stable`);
  const dataDir = input.consoleDirOverride ?? path.join(input.fleetDataDir, CONSOLE_DATA_DIR_NAME);
  return {
    dir,
    lockFile: path.join(dir, LOCK_FILE_NAME),
    dataDir,
    stateFile: path.join(dataDir, CONSOLE_STATE_FILE_NAME),
    settingsFile: path.join(dataDir, CONSOLE_SETTINGS_FILE_NAME),
    capturesDir: path.join(dataDir, CONSOLE_CAPTURES_DIR_NAME),
  };
}

export function resolveCanonicalLocalConsolePaths(input: ResolveCanonicalLocalConsolePathsInput): CanonicalConsolePaths {
  const dir = path.join(path.resolve(input.packageRoot, "..", ".."), ".fleet", CONSOLE_DATA_DIR_NAME);
  return {
    dir,
    lockFile: path.join(dir, LOCK_FILE_NAME),
    dataDir: dir,
    stateFile: path.join(dir, CONSOLE_STATE_FILE_NAME),
    settingsFile: path.join(dir, CONSOLE_SETTINGS_FILE_NAME),
    capturesDir: path.join(dir, CONSOLE_CAPTURES_DIR_NAME),
  };
}

export function formatDesktopResourceRootMarker(): string {
  return `${DESKTOP_PROTOCOL_VERSION}\n`;
}

export function isDesktopResourceRootMarkerValid(content: string): boolean {
  return content.trim() === String(DESKTOP_PROTOCOL_VERSION);
}

// ---------- Objective Browser 네이티브 뷰 ----------
//
// 창을 든 셸이 Objective 브라우저의 탭을 자기 창 안의 실제 Chromium 뷰로 그린다. 사람은 그 뷰를 직접 보고
// 만지며, 픽셀을 찍어 보내는 일이 없다. 방향은 셸의 다른 동기화와 같다 — 셸이 콘솔의 스냅샷을 구독하고,
// 그 결과(CDP 응답·이벤트·뷰 크기)를 relay 로 되돌려 보낸다. 브라우저 정책·탭 상태·도구는 콘솔이 소유한다.

export const DESKTOP_BROWSER_PATH = "/api/v1/desktop/browser";
export const DESKTOP_BROWSER_EVENTS_PATH = "/api/v1/desktop/browser/events";
export const DESKTOP_BROWSER_RELAY_PATH = "/api/v1/desktop/browser/relay";
export const DESKTOP_BROWSER_FRAME_PATH = "/api/v1/desktop/browser/frame";
export const DESKTOP_BROWSER_EVENT = "desktop:browser";
/** 경량 명령 델타 SSE 이벤트 — views·chrome 없이 새로 걸린 명령만 내린다(capability 협상 구독자 전용). */
export const DESKTOP_BROWSER_COMMANDS_EVENT = "desktop:browser:commands";
/** 셸이 SSE 구독 시 지원하는 경량 전송 능력을 쉼표 구분 토큰으로 알리는 헤더(소문자로 읽는다). */
export const DESKTOP_BROWSER_CAPABILITIES_HEADER = "x-fleet-browser-capabilities";
/** 명령 dispatch·완료 시 전체 스냅샷 대신 `DESKTOP_BROWSER_COMMANDS_EVENT` 델타를 받을 수 있음을 뜻하는 능력 토큰. */
export const DESKTOP_BROWSER_COMMAND_DELTA_CAPABILITY = "command-delta";
/** 네이티브 뷰가 현재 Console의 Objective 스트림을 열 때만 셸이 붙이는 뷰 id. 인증·Desktop 권한 표식이 아니다. */
export const DESKTOP_BROWSER_VIEW_HEADER = "x-fleet-browser-view";
/** 관리 Desktop 메인 프로세스가 락 토큰과 함께 보내는 소유자 식별 헤더(소문자로 읽는다). 원격·렌더러 요청에는 없다. */
export const DESKTOP_BROWSER_OWNER_HEADER = "x-fleet-browser-owner";
/** 관리 Desktop 프레임 업로드와 보기 전용 뷰어 응답이 공유하는 프레임 메타 헤더. */
export const DESKTOP_BROWSER_FRAME_WIDTH_HEADER = "x-fleet-frame-width";
export const DESKTOP_BROWSER_FRAME_HEIGHT_HEADER = "x-fleet-frame-height";
export const DESKTOP_BROWSER_FRAME_SEQ_HEADER = "x-fleet-frame-seq";
export const DESKTOP_BROWSER_FRAME_AT_HEADER = "x-fleet-frame-at";
/** 보기 전용 JPEG 프레임 1장의 바이트 상한. */
export const DESKTOP_BROWSER_FRAME_MAX_BYTES = 4 * 1024 * 1024;


export interface DesktopBrowserHello {
  readonly product: string;
  readonly userAgent: string;
  /** 관리 Desktop 머신의 정제된 표시 이름(호스트명 등, 경로·자격 미포함). */
  readonly hostLabel?: string;
  readonly platform?: DesktopBrowserPlatform;
  /** 관리 Desktop이 이 콘솔에 닿는 경로 — 네이티브 홈 콘솔은 loopback, Windows WSL 매니지드 콘솔은 wsl. */
  readonly accessPath?: DesktopBrowserAccessPath;
}

/**
 * 셸이 띄워야 하는 뷰 하나.
 *
 * `visible` 은 **사용자 presentation** 뿐이다 — 브라우저 표면에 이 탭을 그릴지(표시 탭이고 표면이 열려 있을 때). 자리와 크기는 셸만
 * 정한다(표면의 페이지 영역). 셸은 macOS CDP 를 위해 네이티브 뷰를 숨기거나 0×0 으로 두지 않고, 보이지 않을 때는 Console 뒤에 parking 한 뒤
 * 실제 DIP 를 `sizes` 로 올린다. 표면이 닫혀도 뷰는 살아 있고, 실행 크기는 그 뷰의 `sizes` relay 가 말한다.
 */
export interface DesktopBrowserView {
  readonly id: string;
  /** 브라우저 id(현재 Console 전역 `global`). 필드 이름은 옛 Objective 단위와의 호환을 유지한다. */
  readonly objectiveId: string;
  /** Electron 세션 파티션 — Console 전역 브라우저의 모든 스페이스가 공유하며 앱 수명 동안만 산다. */
  readonly partition: string;
  /**
   * 영속 브라우저 프로필의 id. `null` 이면 이 뷰는 위 `partition` 의 메모리 세션에 산다.
   * 값이 있으면 셸이 자기 데이터 루트 아래에서 경로를 만들어 디스크 세션을 연다 — 콘솔은 경로를 보내지 않는다.
   *
   * 양쪽 방향의 옛 짝을 모두 견뎌야 한다. 옛 셸은 이 필드를 모르고 `partition` 만 읽어 임시 세션으로 떨어지고,
   * **옛 콘솔**은 이 필드를 아예 싣지 않으므로 검사는 없는 것(`undefined`)을 `null` 과 같이 받아들인다 —
   * 그러지 않으면 스냅샷 하나가 통째로 거부되어 새 Desktop 이 옛 Console 에서 탭을 열지 못한다.
   */
  readonly profile?: string | null;
  /** 표면에 이 탭을 그릴지. 네이티브 `setVisible` 이 아니다. */
  readonly visible: boolean;
  /** 처음 열 때의 주소. 그 뒤의 항해는 CDP 명령으로 온다. */
  readonly url: string;
  /**
   * 콘솔이 페이지의 alert·confirm 을 받아 크롬 안에서 답하게 하는가. 셸은 이 값이 참일 때만 OS 메시지 상자를 띄우지 않는다 —
   * 옛 콘솔은 이 필드를 싣지 않으므로, 답할 길이 없는 그 콘솔에서는 OS 상자가 그대로 뜬다.
   */
  readonly pageDialogs?: boolean;
  /** 에이전트(사령관·지휘관·구성원)가 연 작업 탭인가. 선택 필드이므로 옛 콘솔은 싣지 않는다. */
  readonly agent?: boolean;
}

/**
 * 콘솔이 어떤 뷰의 디버거로 보내려는 CDP 명령. 결과는 relay 의 `results` 로 돌아온다.
 * `viewId` 가 `DESKTOP_BROWSER_SHELL_VIEW` 면 뷰가 아니라 셸 자신에게 묻는 명령이다(`Fleet.*`) — 이 기계의 Chrome
 * 프로필을 세고 그 쿠키를 세션 파티션에 넣는 일처럼, 창을 든 기계에서만 답할 수 있는 것.
 */
export interface DesktopBrowserCommand { readonly id: number; readonly viewId: string; readonly method: string; readonly params: Record<string, unknown> }
export const DESKTOP_BROWSER_SHELL_VIEW = "shell";
/** 셸이 이 기계의 Google Chrome 프로필을 센다. 결과: `{ available, reason, profiles }`. */
export const DESKTOP_BROWSER_CHROME_PROFILES = "Fleet.chromeProfiles";
/**
 * 셸이 Chrome 프로필의 쿠키를 대상 세션에 넣는다. 인자: `{ partition, profileId, browserProfile }`,
 * 결과: `{ cookies }`. `browserProfile` 이 있으면 그 영속 프로필로, 없으면 `partition` 의 메모리 세션으로 간다.
 */
export const DESKTOP_BROWSER_IMPORT_COOKIES = "Fleet.importChromeCookies";
/** 셸이 영속 브라우저 프로필의 저장소를 비운다. 인자: `{ browserProfile }`, 결과: `{ cleared: true }`. */
export const DESKTOP_BROWSER_CLEAR_PROFILE = "Fleet.clearBrowserProfile";

export interface DesktopBrowserCommandsDelta {
  /** 스냅샷과 같은 세대 번호 — 재연결·초기 스냅샷과의 순서를 가른다. */
  readonly generation: number;
  /** 이 Console 프로세스의 수명 표 — 바뀐 콘솔의 명령을 옛 수명에 흘리지 않는다. */
  readonly epoch?: string;
  /** 방금 새로 걸린 명령(배치 순서 유지). 셸은 `executed` 로 중복 실행을 막는다. */
  readonly commands: readonly DesktopBrowserCommand[];
}

export interface DesktopBrowserSnapshot {
  /** 스냅샷마다 오른다 — 셸이 옛 스냅샷을 새 것 위에 덮어쓰지 않게. */
  readonly generation: number;
  readonly views: readonly DesktopBrowserView[];
  /** 아직 결과를 받지 못한 명령 전부. 셸은 이미 실행한 id 를 건너뛴다. */
  readonly commands: readonly DesktopBrowserCommand[];
  /**
   * Console 이 현재 사용하는 유효 단축키 조합 목록(shortcut-bindings 문법, 예: "Mod+Shift+KeyB").
   * 네이티브 뷰에 포커스가 있을 때 일치하는 단축키를 Console 창으로 중계하기 위해 셸에 전달한다.
   * 선택 필드이므로 옛 Console 은 싣지 않고, 옛 셸은 이를 무시한다.
   */
  readonly shortcuts?: readonly string[];
  /**
   * 이 스냅샷을 낸 Console 프로세스의 수명 표. generation 과 명령 id 는 프로세스마다 처음부터 다시 세므로, 셸은 이 값이
   * 바뀌면(같은 origin 에 스트림만 다시 붙은 원격 Console 의 재기동) 옛 수명의 뷰·실행 기록·generation 을 버린다.
   * 선택 필드이므로 옛 Console 은 싣지 않고, 옛 셸은 이를 무시한다.
   */
  readonly epoch?: string;
  /** Console 이 소유한 단 하나의 브라우저 표면(칸 또는 독립 창). 없으면 표면이 닫혀 있다. */
  readonly surface?: DesktopBrowserSurface | null;
  /** 셸이 크롬(주소줄·세로 탭 표시줄·추가 메뉴)에 그릴 브라우저 상태. 표면이 열려 있는 동안 상태가 바뀔 때마다 실린다. */
  readonly chrome?: DesktopBrowserChrome | null;
  /** 원격·비관리 보기 전용 뷰어 또는 로컬 채팅 공유 카드가 열람 중이라 최신 프레임 송출이 필요한 뷰 id 목록. 비어 있으면 송출하지 않는다. */
  readonly watchedViewIds?: readonly string[];
  /** 원격(비로컬) 뷰어가 열람 중이라 권한·파일 선택기 릴레이가 필요한 뷰 id 목록. 없으면 `watchedViewIds` 와 같게 취급한다. */
  readonly remoteWatchedViewIds?: readonly string[];
  /**
   * 시청자가 고른 스트리밍 화질 — 시청 프레임 캡처에만 쓰인다. 선택 필드이므로 옛 Console 은 싣지 않고,
   * 옛 셸은 무시해 현행(balanced) 동작으로 남는다.
   */
  readonly viewerCapture?: ViewerCaptureQuality;
  /**
   * Console 이 페이지 팝업(`window.open` 의 새 창)을 opener 와 이어진 새 탭으로 받아들인다. 선택 필드이므로 옛 Console 은
   * 싣지 않고, 그때 셸은 팝업을 지금처럼 같은 뷰에서 연다. 옛 셸은 이 필드를 무시한다.
   */
  readonly popups?: boolean;
  /**
   * Console 이 탭형 열기(`target=_blank`·기능 없는 `window.open`·수정키 클릭·form POST)도 새 탭으로 받아들인다. 선택 필드이므로
   * 옛 Console 은 싣지 않고, 그때 셸은 탭형 열기를 지금처럼 같은 뷰에서 연다. 옛 셸은 이 필드를 무시한다.
   * `full` 은 지금 새 탭을 더 받지 못하는(스페이스·전체 상한) 뷰의 id — 그 뷰가 여는 창은 셸이 같은 뷰에서 연다. 이 판정은
   * createWindow 를 돌려주기 전에 동기로 해야 해서 스냅샷으로 내려 보낸다. 값이 낡았을 수 있으므로(동시 열기) 최종 판정은
   * Console 의 `adoptPopup` 이 한다.
   */
  readonly tabOpens?: { readonly full: readonly string[] };
}


export const DESKTOP_BROWSER_VIEWER_PATH = "/api/v1/browser/viewer/chrome";
export const DESKTOP_BROWSER_VIEWER_EVENTS_PATH = "/api/v1/browser/viewer/chrome/events";
export const DESKTOP_BROWSER_VIEWER_EVENT = "browser:viewer";
/**
 * 보기 전용 셸이 그릴 것 — 크롬 투영에서 사람의 조작에만 쓰이는 값(페이지 대화상자, 스페이스의 제어권·부탁·포인터)을 뺀 것과 실행 호스트.
 * 브라우저가 한 번도 열리지 않았으면 `chrome` 은 null 이다.
 */
export interface DesktopBrowserViewerSnapshot {
  readonly chrome: DesktopBrowserChrome | null;
  readonly executionHost: BrowserExecutionHost;
  /** 원격 조작 capability 를 갖춘 Desktop 이면 true. 옛 콘솔에서는 생략되며 보기 전용으로 떨어진다. */
  readonly remoteControl?: boolean;
  readonly shortcuts?: readonly string[];
  readonly selectPopup?: RemoteBrowserSelectPopup | null;
  readonly permissionPrompts?: readonly RemoteBrowserPermissionPrompt[];
  readonly passwordPrompt?: RemoteBrowserPasswordPrompt | null;
  readonly fileChooser?: RemoteBrowserFileChooserPrompt | null;
}

/** 셸 → 콘솔. 어느 필드든 비어 있을 수 있다. */
export interface DesktopBrowserRelay {
  readonly surface?: DesktopBrowserSurfaceRelay;
  /** 셸이 처음 붙을 때 한 번 — 이 셸의 Chromium 과 실행 호스트 메타데이터. */
  readonly hello?: DesktopBrowserHello;
  readonly attached?: readonly string[];
  readonly detached?: readonly string[];
  /**
   * 뷰 **하나**의 실제 크기(DIP)와 화면 배율. parking·presented 모두, 생성 직후와 bounds 가 바뀔 때마다
   * 올린다. 다른 탭·활성 패널 자리와 섞지 않는다 — 캡처·입력은 요청한 `viewId` 의 이 값만 본다.
   */
  readonly sizes?: readonly { readonly viewId: string; readonly width: number; readonly height: number; readonly scale: number }[];
  readonly results?: readonly { readonly id: number; readonly result?: unknown; readonly error?: string }[];
  readonly events?: readonly { readonly viewId: string; readonly method: string; readonly params: Record<string, unknown> }[];
  /**
   * 페이지가 연 팝업 창. 셸은 opener 관계를 유지한 새 뷰를 이미 만들어 첫 이동을 붙잡아 두었고(`about:blank`), Console 이 그
   * 뷰를 탭으로 받아 준비를 마친 뒤 `url` 로 보낸다. 스냅샷이 `popups` 를 실은 Console 에만 보낸다.
   */
  readonly popups?: readonly DesktopBrowserPopup[];
  readonly selectPopup?: RemoteBrowserSelectPopup | null;
  readonly permissionPrompts?: readonly RemoteBrowserPermissionPrompt[];
  readonly passwordPrompt?: RemoteBrowserPasswordPrompt | null;
}

/** 셸이 만든 팝업 뷰 하나. `openerViewId` 는 `window.open` 을 부른 뷰다. */
export interface DesktopBrowserPopup {
  readonly viewId: string;
  readonly openerViewId: string;
  readonly url: string;
  /** 백그라운드 탭(Cmd·중간 클릭) — Console 은 이 탭을 선택하지도, 에이전트의 현재 탭을 옮기지도 않는다. */
  readonly background?: boolean;
  /** 셸·Chromium 이 `url` 을 이미 적재 중이다(POST·blob 열기는 첫 이동을 붙잡지 않는다) — Console 은 이동 없이 등록만 한다. */
  readonly loaded?: boolean;
  /**
   * 창 기능 팝업(`window.open(url, name, "popup,…")`, Chromium disposition `new-window` + 기능) — 크롬에서는 별도 창이다.
   * Console 은 이 탭이 닫힐 때 삽입 관계가 잊혔어도 opener 로 돌아간다. 탭형 열기(`_blank`·기능 없는 `window.open`·수정키
   * 클릭·form POST)와 옛 셸은 이 값을 싣지 않는다 — 그러면 Console 은 탭형으로 본다.
   */
  readonly windowPopup?: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isSafeId = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9._:-]{1,128}$/u.test(value);

export function isDesktopBrowserView(value: unknown): value is DesktopBrowserView {
  return isRecord(value) && isSafeId(value.id) && typeof value.objectiveId === "string" && isSafeId(value.partition)
    && (value.profile === undefined || value.profile === null || (typeof value.profile === "string" && DESKTOP_BROWSER_PROFILE_ID.test(value.profile)))
    && typeof value.visible === "boolean" && typeof value.url === "string" && (value.pageDialogs === undefined || typeof value.pageDialogs === "boolean")
    && (value.agent === undefined || typeof value.agent === "boolean");
}

export function isDesktopBrowserCommand(value: unknown): value is DesktopBrowserCommand {
  return isRecord(value) && isFiniteNumber(value.id) && isSafeId(value.viewId) && typeof value.method === "string" && /^[A-Za-z]+\.[A-Za-z]+$/u.test(value.method) && isRecord(value.params);
}

export function isDesktopBrowserCommandsDelta(value: unknown): value is DesktopBrowserCommandsDelta {
  return isRecord(value) && isFiniteNumber(value.generation)
    && (value.epoch === undefined || typeof value.epoch === "string")
    && Array.isArray(value.commands) && value.commands.every(isDesktopBrowserCommand);
}

export function hasDesktopBrowserCapability(header: string | readonly string[] | undefined, capability: string): boolean {
  if (header === undefined) return false;
  const target = capability.trim().toLowerCase();
  if (!target) return false;
  const values = typeof header === "string" ? [header] : header;
  for (const raw of values) {
    for (const token of raw.split(",")) {
      if (token.trim().toLowerCase() === target) return true;
    }
  }
  return false;
}

export function isDesktopBrowserSnapshot(value: unknown): value is DesktopBrowserSnapshot {
  return isRecord(value) && isFiniteNumber(value.generation) && Array.isArray(value.views) && value.views.every(isDesktopBrowserView)
    && Array.isArray(value.commands) && value.commands.every(isDesktopBrowserCommand)
    && (value.shortcuts === undefined || (Array.isArray(value.shortcuts) && value.shortcuts.every((item) => typeof item === "string")))
    && (value.epoch === undefined || typeof value.epoch === "string")
    && (value.surface === undefined || value.surface === null || isDesktopBrowserSurface(value.surface))
    && (value.chrome === undefined || value.chrome === null || isDesktopBrowserChrome(value.chrome))
    && (value.watchedViewIds === undefined || (Array.isArray(value.watchedViewIds) && value.watchedViewIds.length <= 64 && value.watchedViewIds.every(isSafeId)))
    && (value.remoteWatchedViewIds === undefined || (Array.isArray(value.remoteWatchedViewIds) && value.remoteWatchedViewIds.length <= 64 && value.remoteWatchedViewIds.every(isSafeId)))
    && (value.viewerCapture === undefined || isViewerCaptureQuality(value.viewerCapture))
    && (value.popups === undefined || typeof value.popups === "boolean")
    && (value.tabOpens === undefined || (isRecord(value.tabOpens) && Array.isArray(value.tabOpens.full) && value.tabOpens.full.length <= 256 && value.tabOpens.full.every(isSafeId)));
}

export function isDesktopBrowserSurface(value: unknown): value is DesktopBrowserSurface {
  return isRecord(value) && isSafeId(value.id) && isSafeId(value.browserId) && (value.mode === "pane" || value.mode === "window")
    && (value.focusRequest === undefined || (Number.isSafeInteger(value.focusRequest) && Number(value.focusRequest) >= 0));
}

const isShortText = (value: unknown, max = 4096): value is string => typeof value === "string" && value.length <= max;

export function isDesktopBrowserViewerSnapshot(value: unknown): value is DesktopBrowserViewerSnapshot {
  if (!isRecord(value) || (value.chrome !== null && !isDesktopBrowserChrome(value.chrome))) return false;
  if (value.remoteControl !== undefined && typeof value.remoteControl !== "boolean") return false;
  if (value.shortcuts !== undefined && !(Array.isArray(value.shortcuts) && value.shortcuts.every((item) => typeof item === "string"))) return false;
  if (value.selectPopup !== undefined && value.selectPopup !== null && !isRemoteBrowserSelectPopup(value.selectPopup)) return false;
  if (value.permissionPrompts !== undefined && !(Array.isArray(value.permissionPrompts) && value.permissionPrompts.length <= 32 && value.permissionPrompts.every(isRemoteBrowserPermissionPrompt))) return false;
  if (value.passwordPrompt !== undefined && value.passwordPrompt !== null && !isRemoteBrowserPasswordPrompt(value.passwordPrompt)) return false;
  if (value.fileChooser !== undefined && value.fileChooser !== null && !isRemoteBrowserFileChooserPrompt(value.fileChooser)) return false;
  const host = value.executionHost;
  return isRecord(host) && typeof host.managed === "boolean" && typeof host.connected === "boolean"
    && (host.status === "connected" || host.status === "manager_disconnected" || host.status === "unmanaged")
    && (host.hostLabel === null || isShortText(host.hostLabel, 256))
    && (host.platform === null || host.platform === "darwin" || host.platform === "win32" || host.platform === "linux")
    && (host.accessPath === null || host.accessPath === "loopback" || host.accessPath === "wsl");
}

export function isDesktopBrowserHello(value: unknown): value is DesktopBrowserHello {
  return isRecord(value) && typeof value.product === "string" && typeof value.userAgent === "string"
    && (value.hostLabel === undefined || isShortText(value.hostLabel, 256))
    && (value.platform === undefined || value.platform === "darwin" || value.platform === "win32" || value.platform === "linux")
    && (value.accessPath === undefined || value.accessPath === "loopback" || value.accessPath === "wsl");
}

export function isDesktopBrowserRelay(value: unknown): value is DesktopBrowserRelay {
  if (!isRecord(value)) return false;
  if (value.surface !== undefined && !(isRecord(value.surface) && isSafeId(value.surface.id) && ["opened", "closed"].includes(String(value.surface.status)))) return false;
  if (value.hello !== undefined && !isDesktopBrowserHello(value.hello)) return false;
  for (const key of ["attached", "detached"] as const) if (value[key] !== undefined && !(Array.isArray(value[key]) && (value[key] as unknown[]).every(isSafeId))) return false;
  if (value.sizes !== undefined && !(Array.isArray(value.sizes) && value.sizes.every((entry) => isRecord(entry) && isSafeId(entry.viewId) && isFiniteNumber(entry.width) && isFiniteNumber(entry.height) && isFiniteNumber(entry.scale)))) return false;
  if (value.results !== undefined && !(Array.isArray(value.results) && value.results.every((entry) => isRecord(entry) && isFiniteNumber(entry.id) && (entry.error === undefined || typeof entry.error === "string")))) return false;
  if (value.events !== undefined && !(Array.isArray(value.events) && value.events.every((entry) => isRecord(entry) && isSafeId(entry.viewId) && typeof entry.method === "string" && isRecord(entry.params)))) return false;
  if (value.popups !== undefined && !(Array.isArray(value.popups) && value.popups.length <= 16 && value.popups.every((entry) => isRecord(entry) && isSafeId(entry.viewId) && isSafeId(entry.openerViewId) && isShortText(entry.url, 8192) && (entry.background === undefined || typeof entry.background === "boolean") && (entry.loaded === undefined || typeof entry.loaded === "boolean") && (entry.windowPopup === undefined || typeof entry.windowPopup === "boolean")))) return false;
  if (value.selectPopup !== undefined && value.selectPopup !== null && !isRemoteBrowserSelectPopup(value.selectPopup)) return false;
  if (value.permissionPrompts !== undefined && !(Array.isArray(value.permissionPrompts) && value.permissionPrompts.length <= 32 && value.permissionPrompts.every(isRemoteBrowserPermissionPrompt))) return false;
  if (value.passwordPrompt !== undefined && value.passwordPrompt !== null && !isRemoteBrowserPasswordPrompt(value.passwordPrompt)) return false;
  return true;
}

/**
 * 화면공유가 실패한 뒤 미리보기가 읽는 화면 기록 사유.
 * Desktop이 macOS `denied` / `not-determined` / `restricted`를 이 코드 하나로 접어 보내고,
 * 그 외(허용·판독 실패·해당 없음·다른 플랫폼)는 null이다.
 * 창 제목·경로·오류 원문·OS 상태 문자열은 싣지 않는다.
 */
export const DESKTOP_SCREEN_PERMISSION_PATH = "/api/v1/desktop/screen-permission";
/**
 * 화면 기록 사유를 쓰는 Desktop 메인 프로세스의 User-Agent.
 * 렌더러는 이 헤더를 바꾸지 못하므로 페이지가 사유를 지어낼 수 없다. 비밀이 아니다.
 */
export const DESKTOP_SCREEN_PERMISSION_REPORT_AGENT = "FleetShell-ScreenPermission";
export const DESKTOP_SCREEN_PERMISSION_REASONS = ["screen_recording_permission_required"] as const;
export type DesktopScreenPermissionReason = (typeof DESKTOP_SCREEN_PERMISSION_REASONS)[number];
export interface DesktopScreenPermissionSnapshot {
  readonly reason: DesktopScreenPermissionReason | null;
}

export function isDesktopScreenPermissionSnapshot(value: unknown): value is DesktopScreenPermissionSnapshot {
  return isRecord(value) && Object.keys(value).length === 1
    && (value.reason === null || (typeof value.reason === "string" && (DESKTOP_SCREEN_PERMISSION_REASONS as readonly string[]).includes(value.reason)));
}

/**
 * 창이 자기를 든 셸에게 시키는 창 조작. 방향은 셸 갱신 명령과 같다(창 → Console → 그 창의 셸 SSE)
 * 이지만, 명령은 걸어 두지 않고 지금 붙어 있는 셸에만 흘린다 — 나중에 붙은 셸이 사용자가 잊은
 * 전체화면 전환을 수행하면 창이 저 혼자 커진다. 스냅샷 경로는 옛 Console을 가려내는 데만 쓰이고
 * 늘 빈 명령을 돌려준다.
 */
// `DESKTOP_WINDOW_COMMAND_PATH`는 browser-surface.ts에 있다(화면 번들이 Node 없이 가져간다).
export const DESKTOP_WINDOW_COMMAND_EVENTS_PATH = "/api/v1/desktop/window/command/events";
export const DESKTOP_WINDOW_COMMAND_EVENT = "desktop:window-command";
/**
 * `request-accessibility-permission`은 화면공유 창 식별이 손쉬운 사용 권한 부족으로 실패했을 때 사람이 미리보기에서 누른 요청이다.
 * TCC는 Console 자식(osascript)을 띄운 앱 — 창을 든 Desktop — 을 기준으로 판정하므로 그 앱이 묻는다.
 * `open-screen-recording-settings`는 화면 기록 권한이 없어 공유가 실패했을 때 사람이 누른 요청이다.
 * Desktop은 고정된 화면 기록 설정 주소만 열고, OS 권한 안내를 새로 띄우지 않는다. 모르는 옛 셸은 프레임을 버린다.
 *
 * `console-ready`는 명령이라기보다 알림이다 — 막 적재된 화면이 첫 데이터를 반영해 한 번 그렸다는 사실. 호스트를 갈아타는 셸은
 * 그때까지 옛 화면을 붙잡아 두었다가 걷는다. 걸어 두지 않는 채널이라 셸은 적재 *전에* 새 콘솔의 이 스트림을 연다.
 * 모르는 옛 셸은 프레임을 버리고, 이 명령을 모르는 옛 Console은 400으로 답하므로 셸은 상한 타이머로 걷는다.
 *
 * `toggle-browser-viewer`는 이 Console 을 관리하지 않는 Desktop 창에서 사람이 브라우저 단추를 누른 것이다. 그 셸이 자기 보기 전용
 * 플릿 브라우저 셸을 열거나 닫는다 — 열림 상태는 셸만 안다. 관리 창의 셸과 모르는 옛 셸은 이 명령을 버린다.
 *
 * `select-browser-space`는 좌측 사이드바에서 사령관·지휘관을 골랐을 때 플릿 브라우저를 그 스페이스(`spaceId`)로 옮겨 달라는 요청이다.
 * 열려 있으면 곧바로 옮기고, 닫혀 있으면 열지 않은 채 기억했다가 다음에 열 때 그 스페이스로 연다. 모르는 옛 셸은 프레임을 버린다.
 */
export const DESKTOP_WINDOW_COMMANDS = ["enter-fullscreen", "leave-fullscreen", "request-accessibility-permission", "open-screen-recording-settings", "console-ready", "toggle-browser-viewer", "select-browser-space"] as const;
export type DesktopWindowCommand = (typeof DESKTOP_WINDOW_COMMANDS)[number];
export interface DesktopWindowCommandSnapshot {
  readonly command: DesktopWindowCommand | null;
  readonly spaceId?: string;
}

export function isDesktopWindowCommand(value: unknown): value is DesktopWindowCommand {
  return typeof value === "string" && (DESKTOP_WINDOW_COMMANDS as readonly string[]).includes(value);
}

export function isDesktopWindowCommandSnapshot(value: unknown): value is DesktopWindowCommandSnapshot {
  if (!isRecord(value)) return false;
  for (const key of Object.keys(value)) if (key !== "command" && key !== "spaceId") return false;
  if (value.command !== null && !isDesktopWindowCommand(value.command)) return false;
  if (value.command === "select-browser-space") return isSafeId(value.spaceId);
  return value.spaceId === undefined;
}

export { readDesktopEntryFonts, type DesktopEntryFonts, type DesktopFontAxis } from "./fonts.js";

export * from "./fleet-chrome.js";
