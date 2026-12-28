import type { Display, Screen } from "electron";

import {
  ADMIRAL_TALK_AWAY,
  admiralTalkReturnsFocus,
  stepAdmiralTalk,
  stepAdmiralTalkElsewhere,
  type AdmiralTalk,
  type AdmiralTalkEvent,
} from "@fleet-console/protocol/features/workspace/shared/admiral-talk";
import {
  ADMIRAL_QUICK_WIDTH,
  COMPANION_CHAT_DEFAULT_HEIGHT,
  COMPANION_CHAT_DEFAULT_WIDTH,
  ADMIRAL_WAYS_SIZE,
  carryCompanionHome,
  computeAdmiralQuickBounds,
  computeAdmiralWaysPlacement,
  computeCompanionChatBounds,
  enlargeCompanionBounds,
  fitCompanionBounds,
  resizeCompanionBounds,
  type AdmiralWaysPlacement,
  type CompanionBounds,
} from "@fleet-console/protocol/features/workspace/shared/companion-chat-placement";
import {
  DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
  DEFAULT_COMPANION_SHORTCUT_ACCELERATOR,
  isValidCompanionShortcutAccelerator,
  normalizeCompanionBehaviorPreferences,
  sanitizeCompanionConnectionLabel,
  type CompanionAnchor,
  type CompanionAppearanceInvalidationKind,
  type CompanionBehaviorPreferences,
  type CompanionBehaviorPreferencesPatch,
  type CompanionChatTarget,
  type CompanionConnectionDescriptor,
  type CompanionDisplayDescriptor,
  type CompanionDropInput,
  type CompanionFlowRequest,
  type CompanionMainWindowSurface,
  type CompanionModelsSection,
  type CompanionOpenChatInput,
  type CompanionOpenFlowInput,
  type CompanionOpenMainWindowInput,
  type CompanionOverlayBootstrapData,
  type CompanionOverlayPointerState,
  type CompanionPickedImages,
  type CompanionPointerInput,
  type CompanionAvatarFlight,
  type CompanionAvatarFlightInput,
  type CompanionChatHopInput,
  type CompanionChatReadyInput,
  type CompanionChatSeatInput,
  type CompanionEnlargeChatInput,
  type CompanionChatHopPhase,
  type CompanionChatHopTarget,
  type CompanionDeckInput,
  type CompanionDeckTarget,
  type CompanionMoveChatInput,
  type CompanionQuickSizeInput,
  type CompanionResizeChatInput,
  type CompanionSavedPosition,
  type CompanionSetShortcutInput,
  type CompanionShortcutState,
  type CompanionShortcutStatus,
  type CompanionStateSnapshot,
  type CompanionTalkInput,
  type CompanionWorkArea,
} from "../bridge/companion.js";
import { isMachineConnectionOf } from "@fleet-console/protocol/remote/machines";
import { isValidConnectionId } from "../bridge/connections.js";
import { DESKTOP_COMPANION_OVERLAY_URL } from "./app-scheme.js";
import type { CompanionStateStore } from "./desktop-state.js";
import { chatHitBounds, clipBounds, containsBounds, NO_CHAT_OVERFLOW, roomAround, unionBounds, type CompanionChatOverflow } from "./companion-chat-room.js";
import { isKoreanMenuLocale } from "./menu.js";
import type { BridgeWebContents, ScreenBridge } from "./screen-bridge.js";

/** 앱이 소유한 채팅 창의 표시·입력을 조율하고 별도의 제독 오버레이를 관리한다. */

/** Space를 옮기면 알림과 포커스 잃음의 순서가 정해져 있지 않다. 이 안에 이어지면 한 번의 이동으로 본다. */
/** 갑판의 그림자와 눈금이 번지는 폭. */
const DECK_RIM = 28;
/** 제독 곁의 말에 일어나는 일. */
const BESIDE_ADMIRAL: ReadonlySet<AdmiralTalkEvent["type"]> = new Set(["replied", "relayed", "silent", "seen", "passed"]);

function besideAdmiral(talk: AdmiralTalk, event: AdmiralTalkEvent): AdmiralTalk {
  const away: AdmiralTalk = { ...talk, form: "away" };
  const next = stepAdmiralTalk(away, event);
  return next === away ? talk : { ...next, form: talk.form };
}

/** 닫히는 채팅 카드가 다 흐려지기까지. `companion-chat-hop.css`의 전환과 같다. */
const CHAT_FADE_MS = 260;
/** 갑판이 내려가고 제독이 제자리로 돌아가기까지. 안쪽이 먼저 알리면 바로 거둔다. */
const DECK_FOLD_LIMIT_MS = 700;
/** 채팅 열기 아바타 이동이 끝나지 않아도 창 모양을 카드로 되돌리는 한도. */
const CHAT_HOP_LIMIT_MS = 2_000;
/** 채팅이 닫힐 때 제독 아바타가 돌아오기까지. 안쪽이 먼저 알리면 바로 거둔다. */
const CHAT_FOLD_LIMIT_MS = 1_100;
const MACOS_OVERLAY_POINTER_POLL_MS = 50;
const MACOS_OVERLAY_POINTER_IDLE_1_MS = 200;
const MACOS_OVERLAY_POINTER_IDLE_2_MS = 350;
const MACOS_OVERLAY_POINTER_IDLE_1_AFTER_MS = 1_500;
const MACOS_OVERLAY_POINTER_IDLE_2_AFTER_MS = 5_000;
const SUMMON_FALLBACK_TIMEOUT_MS = 600;
const FRONTMOST_CAPTURE_GUARD_MS = 250;
/** 퀵 입력이 그려지기를 기다렸다가 활성화하는 상한. */
const QUICK_DRAWN_LIMIT_MS = 250;
/** 첫 채팅이 준비됐다고 알리지 않아도 이만큼 지나면 창을 보인다. 지난 그림이 남은 창은 새 그림이 오른 뒤에 보인다. */
const CHAT_READY_TIMEOUT_MS = 1_500;
/** 커서가 카드 위에 있는지 다시 보는 간격. 이보다 빨리 뛰어들어 누르면 뒤 앱이 받는다. */
const CHAT_PASSTHROUGH_POLL_MS = 16;
/** 단추를 놓은 뒤에도 화면이 끌기를 끝냈다고 알리지 않으면 기다리는 시간. */
const CHAT_MOVE_LOST_MS = 300;
/** 화면이 새로 그린 것이 창에 오르는 두 장쯤의 시간. */
const DRAWN_MS = 34;
/** macOS가 막 띄우거나 드러낸 채팅 창을 화면에 올리기까지. 2장 합성(DRAWN_MS)에 여유를 더한다. */
const MAC_CHAT_SHOWN_MS = 68;
/** 다른 앱으로 간 뒤 제독이 바탕화면으로 나오기까지. 잠깐 다녀올 때는 드나들지 않는다. */
const AVATAR_LEAVE_MS = 350;
/** 나올 때가 됐지만 아직 우리 앱의 다른 창에 있거나 채팅이 움직이는 중이면 다시 보는 간격. */
const AVATAR_LEAVE_RETRY_MS = 300;
/** 채팅 안을 눌러 돌아왔을 때 제독이 뒤따르기까지. 닫기 단추를 누른 것이면 제독은 그대로 있는다. */
const AVATAR_RETURN_PRESSED_MS = 160;
/** 채팅이 제독의 자리를 알려 주거나 비운 자리를 다시 그리기를 기다리는 한도. */
const AVATAR_SEAT_LIMIT_MS = 250;
/** 채팅과 바탕화면 사이의 이동이 끝나지 않아도 제독을 도착한 것으로 치는 한도. */
const AVATAR_FLIGHT_LIMIT_MS = 1_500;
/** 바탕화면의 제독이 선 자세로 돌아왔다는 소식을 기다리는 한도. 채팅을 열기로 한 때부터 잰다. */
const STAND_LIMIT_MS = 300;
/** 제독 곁의 말이 그려졌다는 소식을 기다리는 한도. */
const WORDS_HANDOFF_MS = 200;
/** 크게 펼친 카드가 화면에서 원래 크기로 다 줄어들기까지. 화면의 움직임(340ms)이 늦게 시작해도 넉넉하게 둔다. */
const CHAT_SHRINK_MS = 500;
/** 퀵 입력이 닫히며 물러나는 움직임(240ms)이 끝날 때까지 창을 붙드는 시간. */
const QUICK_CLOSE_MS = 260;
/** 담긴 것의 높이를 듣기 전의 퀵 입력. 모드 줄과 입력 한 줄이다. */
const QUICK_DEFAULT_HEIGHT = 92;
/** 모니터를 넘긴 창이 그려졌다는 소식을 기다리는 한도. */
const DISPLAY_DRAWN_TIMEOUT_MS = 250;
/** Windows에서 배율이 바뀐 뒤 WM_DPICHANGED가 창 크기를 덮어쓰는지 다시 확인하는 시점(ms). */
const WINDOWS_DISPLAY_SETTLE_DELAYS_MS = [150, 450] as const;
const WINDOWS_FULLSCREEN_POLL_MS = 1_800;
/** 전체 화면으로 드나드는 연출이 끝난 뒤의 창 배치를 한 번 더 확인한다. */
const MACOS_FULLSCREEN_SETTLE_MS = 700;

export interface CompanionGlobalShortcutAdapter {
  register(accelerator: string, callback: () => void): boolean;
  unregister(accelerator: string): void;
}

export interface CompanionWebContentsLike extends BridgeWebContents {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener?(event: string, listener: (...args: unknown[]) => void): unknown;
  setBackgroundThrottling?(allowed: boolean): void;
}

export interface CompanionOverlayWindowLike {
  readonly webContents: CompanionWebContentsLike;
  isDestroyed(): boolean;
  isVisible(): boolean;
  getBounds?(): CompanionBounds;
  getContentBounds?(): CompanionBounds;
  setBounds(bounds: CompanionBounds): void;
  setShape?(rects: CompanionBounds[]): void;
  setOpacity?(opacity: number): void;
  setIgnoreMouseEvents(ignore: boolean, options?: { readonly forward?: boolean }): void;
  setAlwaysOnTop(flag: boolean, level?: "floating" | "screen-saver"): void;
  setVisibleOnAllWorkspaces?(
    visible: boolean,
    options?: { readonly visibleOnFullScreen?: boolean; readonly skipTransformProcessType?: boolean },
  ): void;
  showInactive(): void;
  hide(): void;
  destroy(): void;
  loadURL(url: string): Promise<void>;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  once(event: string, listener: (...args: unknown[]) => void): unknown;
}

export interface CompanionChatWindowLike {
  setViewport(bounds: CompanionBounds | null): void;
  deferFullScreenClose?(close: () => void): boolean;
  readonly webContents: CompanionWebContentsLike;
  isDestroyed(): boolean;
  isVisible(): boolean;
  isEnabled?(): boolean;
  setOpacity?(opacity: number): void;
  /** 초점을 옮기지 않고 같은 층의 맨 앞에 둔다. */
  moveTop?(): void;
  isFocused(): boolean;
  getBounds(): CompanionBounds;
  setIgnoreMouseEvents(ignore: boolean, options?: { readonly forward?: boolean }): void;
  /** Windows: 창에서 보이고 누를 수 있는 자리. 그 밖은 뒤 앱의 것이다. */
  setShape?(rects: CompanionBounds[]): void;
  setBounds(bounds: CompanionBounds): void;
  setAlwaysOnTop(flag: boolean, level?: "floating" | "screen-saver"): void;
  setVisibleOnAllWorkspaces?(
    visible: boolean,
    options?: { readonly visibleOnFullScreen?: boolean; readonly skipTransformProcessType?: boolean },
  ): void;
  show(): void;
  showInactive(): void;
  focus(): void;
  blur(): void;
  hide(): void;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  once(event: string, listener: (...args: unknown[]) => void): unknown;
}

export interface CompanionDisplayInfo {
  readonly id: number;
  readonly label?: string;
  readonly primary: boolean;
  readonly workArea: CompanionWorkArea;
  readonly bounds?: CompanionBounds;
}

export interface CompanionDisplaySource {
  getPrimaryWorkArea(): CompanionWorkArea;
  getAllDisplays?(): readonly CompanionDisplayInfo[];
  getDisplayMatching?(bounds: CompanionBounds): CompanionDisplayInfo | null;
  getCursorScreenPoint?(): { readonly x: number; readonly y: number };
  subscribe(listener: () => void): () => void;
}

export interface CompanionControllerDeps {
  readonly platform: NodeJS.Platform;
  readonly store: CompanionStateStore;
  readonly initialLocale: string;
  readonly initialTheme: "dark" | "light";
  readonly initialHomeConnectionId: string | null;
  /** 시작할 때 고른 서버. 집이거나 고르지 않았으면 `null`이다. */
  readonly initialConnections?: readonly CompanionConnectionDescriptor[];
  readonly initialMainWindowVisible?: boolean;
  readonly displays: CompanionDisplaySource;
  readonly createOverlayWindow: (workArea: CompanionWorkArea) => CompanionOverlayWindowLike;
  readonly getChatWindow: () => CompanionChatWindowLike;
  /** `screen`을 주면 메인 창이 사령관·목표 대신 그 화면(모델 페이지 등)을 연다. */
  readonly showMainWindow: (
    commodoreId?: string,
    objectiveId?: string,
    connectionId?: string,
    screen?: { readonly surface: CompanionMainWindowSurface; readonly section?: CompanionModelsSection; readonly taskforceId?: string },
    askId?: string,
  ) => void | Promise<unknown>;
  readonly getMainWindowBounds?: () => CompanionBounds | null;
  readonly showChatInactive?: boolean;
  /** macOS: 보이는 Space가 바뀔 때마다 알린다. 전체 화면 앱으로 옮긴 것도 포함한다. */
  readonly subscribeActiveSpace?: (listener: () => void) => () => void;
  /** macOS: 채팅 창을 열기 직전의 전면 외부 앱 PID를 기록한다(`app.hide()` 회귀 없이 포커스 복원). 비동기 반환도 허용한다. */
  readonly captureFrontmostApp?: () => number | null | Promise<number | null>;
  /** macOS: 채팅 창을 닫은 뒤 기록해 둔 직전 전면 외부 앱으로 OS 포커스를 복원한다. */
  readonly restoreFrontmostApp?: (pid: number) => void;
  /** Windows: 이 창이 전경이면 바로 아래 앱에 초점을 넘긴다. 넘겼으면 참이다. */
  readonly passFocusBelow?: (chat: CompanionChatWindowLike) => boolean;
  /** 우리 앱의 창(떼어낸 브라우저 등)이 초점을 갖고 있다. 다른 앱으로 간 것이 아니다. */
  readonly isAppFocused?: () => boolean;
  /** macOS: 앱을 활성으로 만든다. 쓰던 앱은 위에서 기록해 두었다가 닫을 때 되살린다. */
  readonly activateApp?: () => void;
  /** macOS: 직전 전면 앱 비동기 조회 최대 대기 시간(ms). 기본 250ms. */
  readonly frontmostCaptureTimeoutMs?: number;
  /** Windows: 현재 전면 외부 앱이 전체화면(영상·게임·브라우저 F11·프레젠테이션) 상태인지 조회한다. */
  readonly detectWindowsFullScreenApp?: () => boolean | Promise<boolean>;
  /** macOS: 이 작업 영역의 모니터가 전체 화면 앱을 보이고 있는지 한 번 확인한다. 알 수 없으면 `null`이다. */
  readonly detectMacFullScreenSpace?: (workArea: CompanionWorkArea) => Promise<boolean | null>;
  /** macOS: 우리 콘솔 본창이 이 모니터에서 전체 화면으로 열려 있는가. 참이면 전체 화면 숨김을 적용하지 않는다. */
  readonly isOwnMainWindowFullScreenOnDisplay?: (workArea: CompanionWorkArea) => boolean;
  /** Windows 전체화면 감지 폴링 주기(ms). 기본 1800ms. */
  readonly fullScreenPollIntervalMs?: number;
  readonly globalShortcut?: CompanionGlobalShortcutAdapter;
  /** macOS: 이미지를 창에 붙이지 않고 고른다. 투명한 창에 붙이면 운영체제가 빈 곳까지 회색으로 덮는다. */
  readonly pickImages?: () => Promise<CompanionPickedImages>;
  /** 어느 앱에서든 마우스 단추를 누르고 있는가. */
  readonly isPointerPressed?: () => boolean;
  readonly getBridge: () => ScreenBridge | null;
  readonly onCloseSenderSockets?: (contents: BridgeWebContents) => void;
  readonly onStateChanged?: () => void;
  readonly pointerPollIntervalMs?: number;
  readonly now?: () => number;
  readonly log?: (message: string) => void;
}

export interface CompanionController {
  isEnabled(): boolean;
  /** 컴패니언 세션이 살아 있는가(창 닫기 뒤에도 앱을 유지해야 하는가). */
  isAlive(): boolean;
  /** 앱 기동 시 상시 컴패니언 세션을 시작한다. 숨김 상태면 창을 띄우지 않는다. */
  start(): void;
  getState(): CompanionStateSnapshot;
  getShortcut(): CompanionShortcutState;
  getPreferences(): CompanionBehaviorPreferences;
  setPreferences(patch: CompanionBehaviorPreferencesPatch): CompanionStateSnapshot;
  getOverlayBootstrapData(): CompanionOverlayBootstrapData;
  getChatTarget(): CompanionChatTarget;
  getInitialBounds(): CompanionBounds;
  prepareScreen(): void;
  revealScreen(): void;
  closeScreen(): boolean;
  setEnabled(enabled: boolean): CompanionStateSnapshot;
  toggleEnabled(): CompanionStateSnapshot;
  setSnoozed(snoozed: boolean): CompanionStateSnapshot;
  toggleSnoozed(): CompanionStateSnapshot;
  resetPosition(): { readonly ok: true };
  setShortcut(input: CompanionSetShortcutInput): CompanionStateSnapshot;
  summonChat(): { readonly ok: true };
  /** 제독 채팅을 작전 입안을 고른 채 연다. */
  openPlanning(): { readonly ok: true };
  /** 콘솔 창에서 보고 있는 서버의 제독 대화·입안을 컴패니언 창으로 연다. 숨긴 제독은 숨긴 채 둔다. */
  openChat(input?: CompanionOpenChatInput): { readonly ok: boolean };
  /** 콘솔 창에서 보고 있는 서버의 플로우를 컴패니언 창으로 연다. 숨긴 제독은 숨긴 채 둔다. */
  openFlow(input?: CompanionOpenFlowInput): { readonly ok: boolean };
  /** 콘솔 창에서 컴패니언 창의 플로우를 닫는다. */
  closeFlow(): { readonly ok: true };
  /** 컴패니언 대화 창이 현재 플로우를 표시 중인지 기록한다. */
  reportFlowOpen(open: boolean): { readonly ok: true };
  /** 더 월드에 제독이 보이는 동안 바탕화면 제독만 내린다. */
  setWorldVisible(visible: boolean, active?: boolean): { readonly ok: true };
  enter(): { readonly ok: true };
  setPointerPassthrough(passthrough: boolean, shape?: CompanionPointerInput["shape"]): { readonly ok: true };
  /** 제독이나 채팅에서 일어난 일을 콘솔과 같은 규칙에 넘기고, 정해진 모습에 창을 맞춘다. */
  talk(input: CompanionTalkInput): { readonly ok: true };
  /** 퀵 입력에 담긴 것의 높이와, 카드 밖으로 편 목록이 넘친 만큼. */
  setQuickSize(size: CompanionQuickSizeInput): { readonly ok: true };
  setDeck(input: CompanionDeckInput): { readonly ok: true };
  /** 채팅의 변이나 모서리를 끌고 있다. 손을 떼면 크기를 기억한다. */
  resizeChat(input: CompanionResizeChatInput): { readonly ok: true };
  /** 채팅 카드를 끌어 옮기고 있다. */
  moveChat(input: CompanionMoveChatInput): { readonly ok: true };
  /** 플로우를 보는 동안 채팅 카드를 잠시 키우거나 되돌린다. 저장하지 않는다. */
  enlargeChat(input: CompanionEnlargeChatInput): { readonly ok: true };
  /** 채팅 여닫기 아바타 이동 단계(떠날 채비·그림·도착·복귀 완료)를 받는다. `leaving`의 답은 바탕화면의 제독이 선 자세로 돌아온 뒤에, `drawn`의 답은 바탕화면의 제독을 내린 뒤에 온다. 비행 아바타는 그때까지 같은 자리에 겹쳐 서 있는다. */
  chatHop(input: CompanionChatHopInput): { readonly ok: true } | Promise<{ readonly ok: true }>;
  /** 채팅 안에서 제독이 앉는 자리를 알렸거나, 돌아온 제독이 그 자리에 그려졌다. */
  chatSeat(input: CompanionChatSeatInput): { readonly ok: true };
  /** 채팅과 바탕화면 사이를 오가는 제독이 그려졌거나 도착했다. */
  avatarFlight(input: CompanionAvatarFlightInput): { readonly ok: true };
  pickImages(): Promise<CompanionPickedImages>;
  pointerPressed(): { readonly pressed: boolean };
  /** 접은 카드의 자리에 제독 곁의 말이 그려졌다. */
  wordsShown(): { readonly ok: true };
  /** 새로 만든 채팅 창이 글을 받을 준비가 됐다. */
  chatReady(input?: CompanionChatReadyInput): { readonly ok: true };
  savePosition(position: CompanionDropInput): { readonly ok: true };
  listDisplays(): readonly { readonly id: number; readonly label: string; readonly active: boolean }[];
  selectDisplay(displayId: number): { readonly ok: true };
  /** 끄는 제독을 따라 창을 다른 모니터로 옮긴다. 놓을 때(`savePosition`) 그 모니터를 기억한다. */
  dragToDisplay(displayId: number): { readonly ok: true };
  /** 채팅으로 떠나려는 바탕화면의 제독이 선 자세로 그려졌다. */
  stood(nonce: number): { readonly ok: true };
  /** 옮긴 창에 제독이 그려졌다. */
  displayDrawn(): { readonly ok: true };
  /** 오버레이에 실제로 그려진 제독의 현재 자리를 기록한다. 보이지 않으면 null이다. */
  reportAnchor(anchor: CompanionAnchor | null): { readonly ok: true };
  openMainWindow(input?: CompanionOpenMainWindowInput): Promise<{ readonly ok: true }>;
  setMainWindowVisible(visible: boolean): void;
  setMainWindowMinimized(minimized: boolean): void;
  notifyMainWindowFocused(previousAppPid?: number | null): void;
  matchesChatPlacement(bounds: CompanionBounds): boolean;
  notifyMainWindowFullScreenChanged(fullscreen?: boolean): void;
  toggleWorkArea(): void;
  setHomeConnectionId(connectionId: string | null): void;
  /** 시작 서버를 바꾼다. 제독, 소식, 채팅이 모두 이 서버를 따른다. `null`이면 집 서버다. */
  setServerConnectionId(connectionId: string | null): void;
  setConnections(connections: readonly CompanionConnectionDescriptor[]): void;
  setTheme(theme: "dark" | "light"): void;
  setLocale(locale: string): void;
  setPowerPaused(paused: boolean): void;
  setOnBattery(onBattery: boolean): void;
  /** OS 네이티브 확인 대화상자 표시 중 컴패니언 채팅 창의 alwaysOnTop을 일시 낮춰 가림을 방지한다. */
  withNativeDialogFocusGuard<T>(work: () => Promise<T>): Promise<T>;
  /** 열린 컴패니언 오버레이가 해당 홈 원천(`avatarFuzz` 또는 `avatars`)만 다시 읽도록 무효화 신호를 보낸다. */
  invalidateAppearance(kind: CompanionAppearanceInvalidationKind): void;
  /** 명시적 종료·업데이트 재시작 직전에 호출한다. 모든 컴패니언 창을 close guard 없이 즉시 파기한다. */
  prepareForQuit(): void;
  /** 종료 준비가 실패해 앱이 살아남았을 때 `quitting` 표식을 풀고 필요 시 오버레이를 복원한다. */
  recoverFromFailedQuit(): void;
  dispose(): void;
}

function normalizeWorkArea(area: CompanionWorkArea): CompanionWorkArea {
  return {
    x: Number.isFinite(area.x) ? Math.round(area.x) : 0,
    y: Number.isFinite(area.y) ? Math.round(area.y) : 0,
    width: Number.isFinite(area.width) && area.width > 0 ? Math.round(area.width) : 1280,
    height: Number.isFinite(area.height) && area.height > 0 ? Math.round(area.height) : 720,
    scaleFactor: Number.isFinite(area.scaleFactor) && area.scaleFactor > 0 ? area.scaleFactor : 1,
  };
}

function sameBounds(a: CompanionBounds, b: CompanionBounds): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function sameWorkArea(a: CompanionWorkArea, b: CompanionWorkArea): boolean {
  return sameBounds(a, b) && a.scaleFactor === b.scaleFactor;
}

function normalizeCompanionConnections(
  raw: readonly CompanionConnectionDescriptor[] | undefined,
  homeConnectionId: string | null,
  startup: CompanionConnectionDescriptor | null = null,
): readonly CompanionConnectionDescriptor[] {
  const seen = new Set<string>();
  const list: CompanionConnectionDescriptor[] = [];
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (!entry || !isValidConnectionId(entry.id) || seen.has(entry.id)) continue;
      seen.add(entry.id);
      const kind = entry.kind === "home" || entry.kind === "remote" || entry.kind === "wsl"
        ? entry.kind
        : entry.id === homeConnectionId
          ? "home"
          : "remote";
      list.push({
        id: entry.id,
        kind,
        label: sanitizeCompanionConnectionLabel(entry.label, kind === "home" ? "Home" : entry.id),
      });
    }
  }
  if (homeConnectionId && isValidConnectionId(homeConnectionId) && !seen.has(homeConnectionId)) {
    list.unshift({ id: homeConnectionId, kind: "home", label: "Home" });
    seen.add(homeConnectionId);
  }
  // 따르는 WSL이 멈춰 목록에서 빠져도 제독을 거두지 않는다. 집 서버가 끊겼을 때와 같다.
  if (startup && isValidConnectionId(startup.id) && !seen.has(startup.id)) list.push(startup);
  return list;
}

function sameCompanionConnections(
  a: readonly CompanionConnectionDescriptor[],
  b: readonly CompanionConnectionDescriptor[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i]!.id !== b[i]!.id || a[i]!.kind !== b[i]!.kind || a[i]!.label !== b[i]!.label) return false;
  }
  return true;
}

export function createCompanionController(deps: CompanionControllerDeps): CompanionController {
  const platform: "darwin" | "win32" | "unknown" =
    deps.platform === "darwin" || deps.platform === "win32" ? deps.platform : "unknown";

  const prefs = deps.store.load();
  const now = deps.now ?? (() => Date.now());
  // 컴패니언은 상시 동작한다. 옛 설정의 `enabled: false`가 남아 있어도 켜진 것으로 다룬다.
  const enabled = true;
  let sessionActive = false;
  // 숨김은 저장해 앱을 다시 켜거나 업데이트 재시작 뒤에도 유지한다.
  let snoozed = prefs.snoozed === true;
  /** 사람이 변이나 모서리를 끌어 고른 크기. */
  let chosenSize = prefs.chatSize;
  let preferredSize = chosenSize ?? { width: COMPANION_CHAT_DEFAULT_WIDTH, height: COMPANION_CHAT_DEFAULT_HEIGHT };
  let pinnedDisplayId: number | undefined = prefs.displayId;
  let activeDisplayId: number | undefined = prefs.displayId;
  let position: CompanionSavedPosition | undefined = prefs.position;
  let shortcutEnabled = prefs.shortcut?.enabled ?? true;
  let shortcutAccelerator =
    prefs.shortcut?.accelerator && isValidCompanionShortcutAccelerator(prefs.shortcut.accelerator)
      ? prefs.shortcut.accelerator
      : DEFAULT_COMPANION_SHORTCUT_ACCELERATOR;
  let registeredShortcutAccelerator: string | null = null;
  let shortcutStatus: CompanionShortcutStatus = "disabled";
  let behaviorPreferences: CompanionBehaviorPreferences = normalizeCompanionBehaviorPreferences(
    prefs.preferences,
    DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
  );
  const savePrefs = (): void => {
    deps.store.save({
      enabled,
      ...(snoozed ? { snoozed: true } : {}),
      ...(chosenSize ? { chatSize: chosenSize } : {}),
      shortcut: { enabled: shortcutEnabled, accelerator: shortcutAccelerator },
      preferences: behaviorPreferences,
      ...(pinnedDisplayId !== undefined ? { displayId: pinnedDisplayId } : {}),
      ...(position ? { position } : {}),
    });
  };
  let locale = deps.initialLocale;
  let theme: "dark" | "light" = deps.initialTheme;
  let homeConnectionId = deps.initialHomeConnectionId;
  let chosenConnectionId: string | null = null;
  const serverConnectionId = (): string | null => chosenConnectionId ?? homeConnectionId;
  let connections: readonly CompanionConnectionDescriptor[] = [];
  const mergeConnections = (
    next: readonly CompanionConnectionDescriptor[] | undefined,
  ): readonly CompanionConnectionDescriptor[] => normalizeCompanionConnections(
    next,
    homeConnectionId,
    chosenConnectionId === null
      ? null
      : connections.find((entry) => entry.id === chosenConnectionId)
        ?? { id: chosenConnectionId, kind: "wsl", label: "WSL" },
  );
  connections = mergeConnections(deps.initialConnections);
  let mainWindowVisible = deps.initialMainWindowVisible ?? true;
  let mainWindowMinimized = false;
  /** 메인 창 렌더러가 보고한 더 월드(3D 제독) 활성 여부(최소화·가려짐 중에도 유지). */
  let worldReportedActive = false;
  /** 메인 창 렌더러가 보고한 더 월드(3D 제독) 가시 여부. */
  let worldReportedVisible = false;
  /** 더 월드가 화면에 보이는 동안 바탕화면 제독이 물러나 있다. */
  let hiddenByWorld = false;
  /** 컴패니언 대화 창이 현재 플로우를 표시 중이다. */
  let flowOpen = false;
  let flowRequestNonce = 0;
  let pendingFlowRequest: CompanionFlowRequest | null = null;

  const resolveAllowedConnectionId = (requested?: string | null): string | null => {
    if (requested !== undefined && requested !== null) {
      if (!isValidConnectionId(requested)) return null;
      // The screen alone lists the machines behind a paired server; here they go with that server.
      if (connections.some((entry) => entry.id === requested || isMachineConnectionOf(requested, entry.id))) return requested;
      if (connections.length === 0 && homeConnectionId !== null && requested === homeConnectionId) {
        return requested;
      }
      return null;
    }
    const server = serverConnectionId();
    if (server !== null && isValidConnectionId(server)) {
      return server;
    }
    return connections[0]?.id ?? null;
  };

  const resolveActiveWorkArea = (preferMainWindowDisplay = false): CompanionWorkArea => {
    const allDisplays = deps.displays.getAllDisplays?.() ?? [];
    if (allDisplays.length > 0) {
      if (pinnedDisplayId !== undefined) {
        const pinned = allDisplays.find((d) => d.id === pinnedDisplayId);
        if (pinned) {
          activeDisplayId = pinned.id;
          return normalizeWorkArea(pinned.workArea);
        }
      }
      if (preferMainWindowDisplay && deps.getMainWindowBounds && deps.displays.getDisplayMatching) {
        const mainBounds = deps.getMainWindowBounds();
        if (mainBounds) {
          const matched = deps.displays.getDisplayMatching(mainBounds);
          if (matched) {
            activeDisplayId = matched.id;
            return normalizeWorkArea(matched.workArea);
          }
        }
      }
      if (activeDisplayId !== undefined) {
        const current = allDisplays.find((d) => d.id === activeDisplayId);
        if (current) {
          return normalizeWorkArea(current.workArea);
        }
      }
      const primary = allDisplays.find((d) => d.primary) ?? allDisplays[0]!;
      activeDisplayId = primary.id;
      return normalizeWorkArea(primary.workArea);
    }
    return normalizeWorkArea(deps.displays.getPrimaryWorkArea());
  };

  let workArea = resolveActiveWorkArea(false);

  let overlayWindow: CompanionOverlayWindowLike | null = null;
  let overlayContents: BridgeWebContents | null = null;
  let detachOverlayBridge: (() => void) | null = null;
  let overlayLoaded = false;
  let overlayPassthrough = true;
  let overlayHasShape = false;
  /** 마지막으로 받은 창 모양. 제독이 오가는 동안에는 창 전체를 쓰고, 끝나면 되돌린다. */
  let overlayShape: CompanionPointerInput["shape"] | null = null;
  let overlayVisible = false;
  /** 오버레이에 실제로 그려져 있는 제독의 최근 화면 자리. 숨김·모니터 전환·파기 때는 비워 엉뚱한 홉을 막는다. */
  let liveOverlayAnchor: CompanionAnchor | null = null;
  const clearLiveOverlayAnchor = (): void => { liveOverlayAnchor = null; };
  const visibleOverlayAnchor = (): CompanionAnchor | undefined => (
    overlayVisible
    && !snoozed
    && !hiddenByWorld
    && !hiddenByFullScreen
    && !powerPaused
    && liveOverlayAnchor !== null
      ? { ...liveOverlayAnchor }
      : undefined
  );
  /** 모니터를 넘긴 창을 새 자리에 그릴 때까지 투명하게 둔 동안에만 있다. */
  let overlayVeilTimer: ReturnType<typeof setTimeout> | null = null;
  /** 이번에 끄는 동안 모니터를 넘었다. */
  let crossedDisplay = false;
  let hiddenByFullScreen = false;
  let fullScreenPollTimer: ReturnType<typeof setTimeout> | null = null;
  let fullScreenCheckInFlight = false;
  let fullScreenMonitorGeneration = 0;
  let powerPaused = false;
  let onBattery = false;
  let batteryStillOverride = false;
  let nativeDialogGuardDepth = 0;
  let overlayPointerTimer: ReturnType<typeof setTimeout> | null = null;
  let lastEmittedPointer: CompanionOverlayPointerState | null = null;
  let lastCursorScreenX: number | null = null;
  let lastCursorScreenY: number | null = null;
  let lastCursorMovedAtMs = 0;

  let chatWindow: CompanionChatWindowLike | null = null;
  /** 새로 만든 채팅 창을 투명하게 둔 동안에만 있다. */
  let chatVeilTimer: ReturnType<typeof setTimeout> | null = null;
  /** 숨은 창에 불투명한 지난 그림이 남아 있다. 다시 열 때는 새 그림이 화면에 오른 것을 확인하고 드러낸다. */
  let chatPictureLeft = false;
  let chatFoldAt = 0;
  /** 가린 창마다 붙는 번호. 화면은 이 번호의 그림이 오른 뒤에 되돌려 준다. */
  let chatVeilSeq = 0;
  let chatVeilDrawn = false;
  let chatVeilTypable = false;
  /** 콘솔 안의 제독과 같은 규칙이 정한 상태. 아래 두 값은 여기서 읽은 것이다. */
  let talk: AdmiralTalk = ADMIRAL_TALK_AWAY;
  let chatOpen = false;
  /** 채팅을 연 채 다른 앱으로 갔다. */
  let chatLeft = false;
  let chatReturns = 0;
  /** 채팅을 연 채 다른 앱으로 간 동안 제독이 바탕화면에 나와 있다. */
  let avatarOut = false;
  /** 채팅과 바탕화면 사이를 오가는 중이다. 바탕화면의 창이 그린다. */
  let avatarFlight: CompanionAvatarFlight | null = null;
  /** 채팅 안의 자리를 비웠다. */
  let avatarVacant = false;
  /** 채팅에 자리를 묻는 중이다. 돌아오는 동안에는 자리가 바뀔 때마다 다시 듣는다. */
  let avatarAsk: "out" | "in" | null = null;
  let avatarSeq = 0;
  let avatarLeaveTimer: ReturnType<typeof setTimeout> | null = null;
  let avatarReturnTimer: ReturnType<typeof setTimeout> | null = null;
  let avatarLimitTimer: ReturnType<typeof setTimeout> | null = null;
  let chatConnectionId: string | null = null;
  // 퀵 입력은 기본 제독을 따르고, Dock·트레이는 마지막으로 열었던 화면을 따른다.
  let lastScreenConnectionId: string | null = null;
  let chatAnchor: CompanionAnchor | null = null;
  let quickHeight = QUICK_DEFAULT_HEIGHT;
  let chatOverflow: CompanionChatOverflow = NO_CHAT_OVERFLOW;
  /** 퀵 입력 카드 밖에 띄운 말풍선 각각의 자리(창 왼쪽 위 DIP). 빈 곳 클릭 통과와 Windows 창 모양에 쓴다. */
  let quickBubbles: readonly CompanionBounds[] = [];
  /** 움직임 중 출발·도착·사라지는 말풍선까지 포함한 Windows 창 모양 영역. */
  let quickBubbleVisuals: readonly CompanionBounds[] = [];
  /** 창 왼쪽 위에서 잰 카드의 자리. 창을 끌면 카드도 함께 간다. */
  let roomSize = { width: 0, height: 0 };
  let placedRoom: CompanionBounds | null = null;
  let beforeSystemLayout: CompanionBounds | null = null;
  // 실제 창은 카드까지만 보인다. 그 안의 문서는 작업 영역을 기준으로 그린다.
  let viewport: CompanionBounds | null = null;
  let moveOffset = { x: 0, y: 0 };
  let cardInRoom: CompanionBounds = { x: 0, y: 0, width: 0, height: 0 };
  let resizeStart: CompanionBounds | null = null;
  /** Windows에서 크기를 바꾼 뒤 카드보다 넓은 창을 그대로 두고 있다. */
  let roomHeld = false;
  let moveStart: CompanionBounds | null = null;
  /** 옮기기 시작할 때의 `chatHome`. */
  let moveHome: CompanionBounds | null = null;
  let moveReleasedAt: number | null = null;
  /** 사람이 끌어 옮긴 채팅 카드의 화면 좌표. 옮기지 않았거나 닫으면 `null`이다. */
  let chatPlaced: { readonly x: number; readonly y: number } | null = null;
  let windowsDisplaySettleTimers: ReturnType<typeof setTimeout>[] = [];
  let chatPassthrough = false;
  let chatPassthroughTimer: ReturnType<typeof setInterval> | null = null;
  let chatPlanning = false;
  /** 크게 펼치기 전의 카드. 화면 좌표이고, 펼치지 않았으면 `null`이다. */
  let chatHome: CompanionBounds | null = null;
  /** 제목을 두 번 눌러 채운 작업 영역은 Flow가 닫혀도 유지한다. */
  let workAreaHome: CompanionBounds | null = null;
  /** 줄어드는 중인 카드의 앞 자리. 창 안의 좌표이고, Windows에서 창 모양이 카드보다 먼저 작아져 그림을 자르지 않게 한다. */
  let chatShrinkFrom: CompanionBounds | null = null;
  let chatShrinkTimer: ReturnType<typeof setTimeout> | null = null;
  let chatHopPhase: CompanionChatHopPhase = "idle";
  let chatHopSeq = 0;
  let chatHopDrawn = false;
  /** 이번 이동을 시작한 `talk.selectionNonce`. 앞선 이동의 늦은 `stood`를 거른다. */
  let standNonce = 0;
  /** 제독이 몸을 세우는 동안의 한도. 서거나 한도가 지나면 null이다. */
  let standTimer: ReturnType<typeof setTimeout> | null = null;
  let standResolves: (() => void)[] = [];
  let chatAvatarHeld = false;
  let chatHopTimer: ReturnType<typeof setTimeout> | null = null;
  let chatHoldTimer: ReturnType<typeof setTimeout> | null = null;
  let chatHoldResolve: (() => void) | null = null;
  /** 전면 앱 선캡처 대기로 창 표시(`show()`)가 아직 미뤄져 있는지. */
  let chatPresentPending = false;
  /** 창 표시 전에 도착한 `drawn` 이동 순번. `presentChat`이 창을 띄운 직후 인계를 이어 간다. */
  let chatDrawnPendingShow = -1;
  /** 채팅 창을 띄운 때와 투명함을 걷은 때 가운데 나중. */
  let chatShownAt = 0;
  let chatFoldTimer: ReturnType<typeof setTimeout> | null = null;
  let chatHideTimer: ReturnType<typeof setTimeout> | null = null;
  let closeReleases = false;
  /** 갑판이 퀵 입력에서 넓어졌으면 그 카드의 자리. */
  let deckFrom: CompanionBounds | null = null;
  /** 갑판을 끌어 옮겼고, 바탕화면의 제독은 아직 따라 서지 않았다. */
  let deckPlaced = false;
  /** 갑판에서 누를 수 있는 자리. 창 왼쪽 위에서 잰다. */
  let deckRects: readonly CompanionBounds[] = [];
  let deckMoving = true;
  /** 갑판에 선 제독이 그려졌다. */
  let deckDrawn = false;
  /** 다른 모니터로 옮긴 갑판을 새 자리에 그릴 때까지 투명하게 둔 동안에만 있다. */
  let deckVeilTimer: ReturnType<typeof setTimeout> | null = null;
  /** 접힌 갑판이 아직 내려가는 중이다. 안쪽이 끝났다고 알리지 못해도 거둔다. */
  let deckFoldTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * 퀵 입력이 보이기까지. 카드가 제자리에 그려지기를 기다리다(`waiting`) 창을 보이고(`unveiled`), 화면에 오른 뒤에야 제독 곁의 말을
   * 거둔다(`shown`). 둘 다 없는 순간을 만들지 않는다.
   */
  let quickStage: "waiting" | "unveiled" | "shown" = "waiting";
  /** macOS에서 입력 준비가 직전 앱 조회보다 먼저 끝났다. 초점을 준 뒤 드러낸다. */
  let quickDrawnPendingShow = false;
  let presentDrawnQuick: (() => void) | null = null;
  /** 이번에 연 퀵 입력의 높이를 들었다. */
  let quickMeasured = false;
  /** 접은 카드가 아직 남아, 제독 곁의 말이 그 자리에 그려지기를 기다린다. */
  let foldTimer: ReturnType<typeof setTimeout> | null = null;
  let foldReleases = false;
  /** 퀵 입력이 닫히며 물러나는 중이다. 움직임이 끝난 뒤에 창을 숨긴다. */
  let quickFoldTimer: ReturnType<typeof setTimeout> | null = null;
  let quickCloseReleases = false;
  let quickShownTimer: ReturnType<typeof setTimeout> | null = null;
  let previousFrontAppPid: number | null = null;
  let chatShowGeneration = 0;
  let pendingSummonOnOverlayLoad: { readonly openMode?: "plan" } | null = null;
  let summonFallbackTimer: ReturnType<typeof setTimeout> | null = null;

  let unsubscribeDisplays: (() => void) | null = null;
  let unsubscribeActiveSpace: (() => void) | null = null;
  let quitting = false;
  let disposed = false;

  const currentShortcutState = (): CompanionShortcutState => ({
    enabled: shortcutEnabled,
    accelerator: shortcutAccelerator,
    status: shortcutStatus,
  });

  const isBatteryStillActive = (): boolean =>
    onBattery
    && behaviorPreferences.stillOnBattery
    && !batteryStillOverride
    && behaviorPreferences.motionMode !== "still";

  const effectivePreferences = (): CompanionBehaviorPreferences => {
    if (isBatteryStillActive()) {
      return { ...behaviorPreferences, motionMode: "still" };
    }
    return { ...behaviorPreferences };
  };

  const listDisplaysInternal = (): readonly CompanionDisplayDescriptor[] => {
    const allDisplays = deps.displays.getAllDisplays?.() ?? [];
    if (allDisplays.length === 0) return [];
    const ko = isKoreanMenuLocale(locale);
    const currentId = activeDisplayId ?? pinnedDisplayId ?? allDisplays.find((d) => d.primary)?.id ?? allDisplays[0]!.id;
    return allDisplays.map((display, index) => {
      const suffix = display.primary ? (ko ? " (주 모니터)" : " (Primary)") : "";
      const baseLabel = display.label && display.label.trim().length > 0
        ? display.label.trim()
        : ko
          ? `디스플레이 ${index + 1}`
          : `Display ${index + 1}`;
      return {
        id: display.id,
        label: `${baseLabel}${suffix} — ${Math.round(display.workArea.width)}×${Math.round(display.workArea.height)}`,
        active: display.id === currentId,
        ...(display.bounds ? { bounds: display.bounds } : {}),
      };
    });
  };

  let lastDisplaysSignature = JSON.stringify(listDisplaysInternal());

  const mayHideOnFullScreen = (): boolean =>
    enabled
    && sessionActive
    && !snoozed
    && !hiddenByWorld
    && !powerPaused
    && !quitting
    && !disposed
    && behaviorPreferences.hideOnFullScreen
    && overlayWindow !== null
    && !overlayWindow.isDestroyed();

  const shouldMonitorWindowsFullScreen = (): boolean =>
    platform === "win32" && deps.detectWindowsFullScreenApp !== undefined && mayHideOnFullScreen();

  const hideOverlayForFullScreen = (): void => {
    if (hiddenByFullScreen) return;
    hiddenByFullScreen = true;
    clearLiveOverlayAnchor();
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      try {
        overlayWindow.setIgnoreMouseEvents(true, { forward: true });
      } catch {
        // 무시
      }
      try {
        overlayWindow.hide();
      } catch {
        // 무시
      }
    }
    overlayVisible = false;
    overlayPassthrough = true;
    clearOverlayHover();
    emitStateChanged();
  };

  const showOverlayAfterFullScreen = (): void => {
    if (!hiddenByFullScreen) return;
    hiddenByFullScreen = false;
    if (snoozed || hiddenByWorld || powerPaused || quitting || disposed) return;
    if (!overlayWindow || overlayWindow.isDestroyed()) return;
    applyOverlayPassthrough(true, true);
    overlayWindow.showInactive();
    overlayVisible = true;
    startOverlayPointerSync();
    emitStateChanged();
  };

  const stopFullScreenMonitor = (restoreIfHidden = false): void => {
    fullScreenMonitorGeneration += 1;
    if (fullScreenPollTimer !== null) {
      clearTimeout(fullScreenPollTimer);
      fullScreenPollTimer = null;
    }
    fullScreenCheckInFlight = false;
    if (restoreIfHidden && enabled && sessionActive && !snoozed && !hiddenByWorld && !powerPaused && !quitting && !disposed) {
      showOverlayAfterFullScreen();
    } else {
      hiddenByFullScreen = false;
    }
  };

  const scheduleNextFullScreenPoll = (): void => {
    if (fullScreenPollTimer !== null) {
      clearTimeout(fullScreenPollTimer);
      fullScreenPollTimer = null;
    }
    if (!shouldMonitorWindowsFullScreen()) return;
    const intervalMs = Math.max(200, Math.round(deps.fullScreenPollIntervalMs ?? WINDOWS_FULLSCREEN_POLL_MS));
    fullScreenPollTimer = setTimeout(() => {
      fullScreenPollTimer = null;
      runWindowsFullScreenCheck();
    }, intervalMs);
  };

  const runWindowsFullScreenCheck = (): void => {
    if (!shouldMonitorWindowsFullScreen() || fullScreenCheckInFlight) return;
    fullScreenCheckInFlight = true;
    const gen = fullScreenMonitorGeneration;
    let probeResult: boolean | Promise<boolean>;
    try {
      probeResult = deps.detectWindowsFullScreenApp!();
    } catch {
      fullScreenCheckInFlight = false;
      if (gen === fullScreenMonitorGeneration && shouldMonitorWindowsFullScreen()) {
        scheduleNextFullScreenPoll();
      }
      return;
    }
    void Promise.resolve(probeResult)
      .then((isFullScreen) => {
        if (gen !== fullScreenMonitorGeneration || !shouldMonitorWindowsFullScreen()) return;
        // 사람이 앞에 띄운 채팅과 함께 있으면 전체 화면에서도 제독을 숨기지 않는다.
        if (isFullScreen !== true) showOverlayAfterFullScreen();
        else if (!chatOpen || chatLeft) hideOverlayForFullScreen();
      })
      .catch(() => undefined)
      .finally(() => {
        if (gen === fullScreenMonitorGeneration) {
          fullScreenCheckInFlight = false;
          if (shouldMonitorWindowsFullScreen()) {
            scheduleNextFullScreenPoll();
          }
        }
      });
  };

  /**
   * macOS 패널은 Electron이 전체 화면 위 표시를 늘 켜 두어 창 설정으로는 숨길 수 없다.
   * Space나 모니터가 바뀔 때만 제독이 있는 모니터를 확인해 창을 숨긴다. 알 수 없으면 그대로 둔다.
   */
  const checkMacFullScreen = (): void => {
    const detect = deps.detectMacFullScreenSpace;
    if (!detect || !mayHideOnFullScreen()) {
      stopFullScreenMonitor(true);
      return;
    }
    if (deps.isOwnMainWindowFullScreenOnDisplay?.(workArea) === true) {
      // 우리 콘솔 본창이 이 모니터에서 전체 화면이면 제독을 숨기지 않는다.
      showOverlayAfterFullScreen();
      return;
    }
    fullScreenMonitorGeneration += 1;
    const gen = fullScreenMonitorGeneration;
    const probe = (): void => {
      if (deps.isOwnMainWindowFullScreenOnDisplay?.(workArea) === true) {
        showOverlayAfterFullScreen();
        return;
      }
      void detect(workArea).then((isFullScreen) => {
        if (gen !== fullScreenMonitorGeneration || !mayHideOnFullScreen()) return;
        if (deps.isOwnMainWindowFullScreenOnDisplay?.(workArea) === true) {
          showOverlayAfterFullScreen();
          return;
        }
        if (isFullScreen === true) hideOverlayForFullScreen();
        else if (isFullScreen === false) showOverlayAfterFullScreen();
      }).catch(() => undefined);
    };
    if (fullScreenPollTimer !== null) clearTimeout(fullScreenPollTimer);
    fullScreenPollTimer = setTimeout(() => {
      fullScreenPollTimer = null;
      probe();
    }, MACOS_FULLSCREEN_SETTLE_MS);
    probe();
  };

  const syncFullScreenMonitor = (): void => {
    if (platform === "darwin") {
      checkMacFullScreen();
      return;
    }
    if (platform !== "win32") return;
    if (!shouldMonitorWindowsFullScreen()) {
      stopFullScreenMonitor(true);
      return;
    }
    if (!fullScreenCheckInFlight && fullScreenPollTimer === null) {
      runWindowsFullScreenCheck();
    }
  };

  /** 채팅이 화면을 채웠다. 이때는 다른 앱의 전체 화면에 끼어들지 않는다. */
  const fillsScreen = (): boolean => talk.form === "chat" && (workAreaHome !== null || beforeSystemLayout !== null);

  /** 퀵 입력과 갑판은 쓰던 앱 위에 선다. 채팅은 보통 창이라 다른 앱을 누르면 그 뒤로 간다. */
  const applyChatLayer = (): void => {
    if (!chatWindow || chatWindow.isDestroyed()) return;
    if (talk.form === "chat" || nativeDialogGuardDepth > 0) chatWindow.setAlwaysOnTop(false);
    else chatWindow.setAlwaysOnTop(true, "floating");
    if (platform !== "darwin") return;
    chatWindow.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: !fillsScreen(), skipTransformProcessType: true });
  };

  /** 화면에서 잰 카드의 자리. */
  const cardBounds = (): CompanionBounds => {
    const room = chatWindow && !chatWindow.isDestroyed() ? chatWindow.getBounds() : { x: 0, y: 0 };
    return { ...cardInRoom, x: room.x + cardInRoom.x, y: room.y + cardInRoom.y };
  };

  /** Windows는 작업 영역과 같은 투명 창을 최대화로 판정한다. 카드의 좌표계는 두고 실제 창만 1 DIP 줄인다. */
  const chatRoomBounds = (room: CompanionBounds, area = room, needed = room): CompanionBounds => {
    if (platform !== "win32" || !sameBounds(room, area)) return room;
    const { x, y, width, height } = area;
    // 끌면서 넓힌 여백부터 비워 그림자와 고정된 변을 지킨다.
    if (needed.x + needed.width < x + width) return { ...room, width: width - 1 };
    if (needed.y + needed.height < y + height) return { ...room, height: height - 1 };
    if (needed.x > x) return { ...room, x: x + 1, width: width - 1 };
    if (needed.y > y) return { ...room, y: y + 1, height: height - 1 };
    return { ...room, height: Math.max(1, height - 1) };
  };

  /** 이동 연출과 퀵 입력은 작업 영역이 필요하다. 평소에는 작업 전환기에 카드와 그림자만 보인다. */
  const placeCard = (card: CompanionBounds, fresh = false): void => {
    if (!chatWindow || chatWindow.isDestroyed() || beforeSystemLayout) return;
    const { x, y, width, height } = workAreaAround(card);
    const area = { x, y, width, height };
    // Mac에서 끄는 동안에는 창을 작업 영역에 펴 두고 카드만 옮긴다. 창, 뷰와 카드는 서로 다른 프로세스가 그려,
    // 걸음마다 함께 옮기면 다른 프레임에 도착해 카드가 잘리고 튄다. Windows는 창을 펼 때 한 장이 비어 창째 옮긴다.
    const roams = platform === "darwin" && moveStart !== null;
    const compact = talk.form === "chat" && chatHopPhase === "idle" && !roams;
    const needed = compact ? clipBounds(roomAround(card), area) : area;
    let room = needed;
    if (compact) {
      if (placedRoom && chatShrinkTimer !== null && containsBounds(placedRoom, card)) room = placedRoom;
      // Windows는 창 원점을 옮길 때 지난 그림을 한 장 더 보일 수 있다. 끄는 동안은 모자라는 쪽만 넓히고,
      // 놓은 뒤에도 초점을 잃을 때까지 그대로 둔다. 창 모양은 카드와 그림자만 남긴다.
      if (roomHeld && placedRoom) {
        if (resizeStart) room = clipBounds(unionBounds(placedRoom, room), area);
        else if (card.width === cardInRoom.width && card.height === cardInRoom.height) {
          room = clipBounds(unionBounds({ ...placedRoom, x: card.x - cardInRoom.x, y: card.y - cardInRoom.y }, room), area);
        } else roomHeld = false;
      }
    } else roomHeld = false;
    room = chatRoomBounds(room, area, needed);
    if (fresh || !sameBounds(chatWindow.getBounds(), room)) {
      applyWindowBounds(chatWindow, room);
    }
    // 창과 뷰를 반대로 옮겨 이전 그림도 다음 그림도 같은 화면 좌표에 둔다.
    viewport = talk.form === "chat" ? { ...area, x: area.x - room.x, y: area.y - room.y } : null;
    chatWindow.setViewport(viewport);
    placedRoom = room;
    roomSize = room;
    cardInRoom = { ...card, x: card.x - room.x, y: card.y - room.y };
    applyChatHits();
  };

  /** 갑판은 작업 영역을 기준으로 그린다. 제독이 뛰어오르고, 사람이 갑판을 끌고, 말이 쌓여도 잘리지 않는다. */
  const placeDeck = (): void => {
    if (!chatWindow || chatWindow.isDestroyed()) return;
    const { x, y, width, height } = workArea;
    // 갑판에서 돌아온 창은 보통 크기로 선다.
    chatHome = null;
    viewport = null;
    roomHeld = false;
    chatWindow.setViewport(null);
    const room = chatRoomBounds({ x, y, width, height });
    applyWindowBounds(chatWindow, room);
    placedRoom = room;
    roomSize = room;
    cardInRoom = { x: 0, y: 0, width, height };
    applyChatHits();
  };

  const pointInRects = (x: number, y: number, rects: readonly CompanionBounds[]): boolean => rects.some((rect) => isPointInBounds(x, y, rect));

  /** 화면 좌표의 커서가 카드, 펼친 목록, 또는 퀵 입력 위 말풍선 위에 있는가. 말풍선 사이 빈 곳은 거짓이다. */
  const isPointInChatHit = (x: number, y: number): boolean => {
    if (isPointInBounds(x, y, chatHitBounds(cardBounds(), chatOverflow))) return true;
    if (talk.form !== "quick" || quickBubbles.length === 0) return false;
    const room = chatWindow && !chatWindow.isDestroyed() ? chatWindow.getBounds() : { x: 0, y: 0 };
    return pointInRects(x - room.x, y - room.y, quickBubbles);
  };

  /** Windows 창 모양에 넣을 말풍선 영역. 움직임 중 출발·도착·사라지는 말풍선과 그림자가 잘리지 않게 둘레 여유를 둔다. */
  const quickBubbleShapes = (roomWidth: number, roomHeight: number): CompanionBounds[] => {
    const rects = quickBubbleVisuals.length > 0 ? quickBubbleVisuals : quickBubbles;
    return rects.map((rect) => {
      const x = Math.max(0, rect.x - DECK_RIM);
      const y = Math.max(0, rect.y - DECK_RIM);
      return {
        x,
        y,
        width: Math.max(1, Math.min(roomWidth, rect.x + rect.width + DECK_RIM) - x),
        height: Math.max(1, Math.min(roomHeight, rect.y + rect.height + DECK_RIM) - y),
      };
    });
  };

  /** Windows에서 작업 영역 전체나 그림자 여유(DECK_RIM)까지 덮는 동안, 빈 곳 클릭을 아래 앱으로 넘기기 위해 커서를 살핀다. */
  const winNeedsHitPoll = (): boolean => chatOpen && (chatHopPhase === "open" || (talk.form === "quick" && quickBubbles.length > 0));

  /** 카드와 펼친 목록만 누를 수 있고, 나머지 투명한 자리는 뒤 앱의 것이다. */
  const applyChatHits = (): void => {
    if (!chatWindow || chatWindow.isDestroyed()) return;
    if (platform === "win32") {
      // 열기 비행이나 퀵 말풍선이 떠 있는 동안에는 그림자 여유·말풍선 사이 빈 곳 클릭을 아래 앱으로 넘긴다.
      const pollHits = winNeedsHitPoll();
      const cursor = pollHits ? deps.displays.getCursorScreenPoint?.() : undefined;
      if (pollHits && cursor) {
        const passes = resizeStart === null && moveStart === null && !isPointInChatHit(cursor.x, cursor.y);
        if (passes !== chatPassthrough) {
          chatPassthrough = passes;
          chatWindow.setIgnoreMouseEvents(passes, { forward: true });
        }
      } else if (chatPassthrough === chatOpen) {
        // 접는 동안 눌리면 창이 다시 앞에 와서, 숨은 뒤에도 초점을 쥔다.
        chatPassthrough = !chatOpen;
        chatWindow.setIgnoreMouseEvents(chatPassthrough);
      }
      if (!chatOpen && deckFoldTimer === null && chatFoldTimer === null && chatHideTimer === null && quickFoldTimer === null) return;
      const { width: roomWidth, height: roomHeight } = roomSize;
      if (deckFoldTimer !== null || chatFoldTimer !== null || chatHideTimer !== null || talk.form === "deck" || chatHopPhase !== "idle") {
        // 창 모양 밖은 그림도 잘린다. 움직이는 동안에는 자르지 않고, 멈춘 뒤에는 그림자와 눈금까지 남긴다.
        const shown = deckMoving || deckFoldTimer !== null || chatFoldTimer !== null || chatHideTimer !== null || chatHopPhase !== "idle" || deckRects.length === 0
          ? [{ x: 0, y: 0, width: roomWidth, height: roomHeight }]
          : deckRects.map((rect) => {
            const x = Math.max(0, rect.x - DECK_RIM);
            const y = Math.max(0, rect.y - DECK_RIM);
            return { x, y, width: Math.max(1, Math.min(roomWidth, rect.x + rect.width + DECK_RIM) - x), height: Math.max(1, Math.min(roomHeight, rect.y + rect.height + DECK_RIM) - y) };
          });
        chatWindow.setShape?.(shown);
        return;
      }
      const card = chatHitBounds(cardInRoom, chatOverflow);
      const visible = roomAround(chatShrinkFrom ? unionBounds(card, chatShrinkFrom) : card);
      const { width, height } = roomSize;
      const x = Math.max(0, visible.x);
      const y = Math.max(0, visible.y);
      const cardShape: CompanionBounds = {
        x,
        y,
        width: Math.max(1, Math.min(width, visible.x + visible.width) - x),
        height: Math.max(1, Math.min(height, visible.y + visible.height) - y),
      };
      const bubbleShapes = talk.form === "quick" || quickFoldTimer !== null ? quickBubbleShapes(width, height) : [];
      chatWindow.setShape?.([cardShape, ...bubbleShapes]);
      return;
    }
    const cursor = deps.displays.getCursorScreenPoint?.();
    if (platform !== "darwin" || !cursor) return;
    // 크기를 바꾸거나 카드를 끄는 손은 카드보다 앞서 간다. 끝날 때까지 창이 붙든다.
    const passes = !chatOpen || (talk.form === "deck"
      ? !pointInRects(cursor.x - cardBounds().x, cursor.y - cardBounds().y, deckRects)
      : resizeStart === null && moveStart === null && !isPointInChatHit(cursor.x, cursor.y));
    if (passes === chatPassthrough) return;
    chatPassthrough = passes;
    chatWindow.setIgnoreMouseEvents(passes, { forward: true });
  };

  const finishChatResize = (card: CompanionBounds): void => {
    if (resizeStart === null) return;
    const changed = card.width !== resizeStart.width || card.height !== resizeStart.height;
    resizeStart = null;
    if (chatPlaced !== null) chatPlaced = { x: card.x, y: card.y };
    if (changed) {
      chosenSize = preferredSize = { width: card.width, height: card.height };
      savePrefs();
    }
    placeCard(card);
    if (roomHeld && !chatWindow?.isFocused()) settleChatRoom();
    emitChatTargetChanged();
  };

  /** 넓혀 둔 창을 카드와 그림자에 맞춘다. 작업 전환기에 빈 자리가 보이지 않는다. */
  const settleChatRoom = (): void => {
    if (resizeStart !== null) finishChatResize(cardBounds());
    if (!roomHeld) return;
    roomHeld = false;
    placeCard(cardBounds());
  };

  const endChatShrink = (): void => {
    if (chatShrinkTimer !== null) clearTimeout(chatShrinkTimer);
    chatShrinkTimer = null;
    chatShrinkFrom = null;
  };

  const stopChatHits = (): void => {
    if (chatPassthroughTimer !== null) clearInterval(chatPassthroughTimer);
    chatPassthroughTimer = null;
  };

  /** 끄는 동안 펴 둔 창은 화면 전체의 클릭을 받는다. 화면이 놓았다고 알리지 못하면 여기서 끝낸다. */
  const endLostMove = (): void => {
    if (platform !== "darwin" || moveStart === null || !deps.isPointerPressed || deps.isPointerPressed()) {
      moveReleasedAt = null;
      return;
    }
    moveReleasedAt ??= Date.now();
    if (Date.now() - moveReleasedAt < CHAT_MOVE_LOST_MS) return;
    moveReleasedAt = null;
    moveStart = null;
    moveHome = null;
    placeCard(cardBounds());
    emitChatTargetChanged();
  };

  const startChatHits = (): void => {
    applyChatHits();
    const needsPoll = platform === "darwin" || (platform === "win32" && winNeedsHitPoll());
    if (!needsPoll) {
      if (platform === "win32") stopChatHits();
      return;
    }
    if (chatPassthroughTimer !== null) return;
    chatPassthroughTimer = setInterval(() => {
      endLostMove();
      applyChatHits();
    }, CHAT_PASSTHROUGH_POLL_MS);
  };

  /** 사람이 창을 다른 모니터로 옮겼으면 그 모니터를 따른다. */
  const workAreaAround = (bounds: CompanionBounds): CompanionWorkArea => {
    const display = deps.displays.getDisplayMatching?.(bounds);
    return display ? normalizeWorkArea(display.workArea) : workArea;
  };

  const currentState = (): CompanionStateSnapshot => {
    const chatFront = isChatInFront();
    const chatVisibleNow = chatWindow !== null && !chatWindow.isDestroyed() && chatWindow.isVisible();
    const holdsChatAvatar = !mainWindowMinimized && !avatarOut && avatarFlight === null && (
      chatAvatarHeld || (talk.form === "chat" && chatVisibleNow && chatVeilTimer === null && chatHopPhase === "idle" && chatAnchor === null)
    );
    return {
      enabled,
      overlayVisible: !snoozed && !hiddenByWorld && overlayVisible && overlayWindow !== null && !overlayWindow.isDestroyed(),
      snoozed,
      paused: powerPaused,
      mainWindowVisible,
      homeConnectionId,
      serverConnectionId: serverConnectionId(),
      connections,
      displays: listDisplaysInternal(),
      chatOpen: chatOpen && !quitting,
      chatConnectionId,
      chatPlanning: chatPlanning && deckDrawn,
      chatAvatarHeld: holdsChatAvatar,
      chatInFront: chatFront,
      ...(avatarFlight ? { avatarFlight } : {}),
      flowOpen: chatOpen && flowOpen,
      worldHidden: hiddenByWorld,
      shortcut: currentShortcutState(),
      preferences: effectivePreferences(),
      batteryStillActive: isBatteryStillActive(),
    };
  };

  const quickBounds = (): CompanionBounds =>
    computeAdmiralQuickBounds(workArea, chatAnchor, { width: ADMIRAL_QUICK_WIDTH, height: quickHeight });
  const quickBoundsInWorkArea = (): CompanionBounds => {
    const bounds = quickBounds();
    return { ...bounds, x: bounds.x - workArea.x, y: bounds.y - workArea.y };
  };
  const quickOccupiedInWorkArea = (): CompanionBounds | undefined => {
    if (quickBubbles.length === 0) return undefined;
    const room = chatWindow && !chatWindow.isDestroyed() ? chatWindow.getBounds() : { x: workArea.x, y: workArea.y };
    const dx = room.x - workArea.x;
    const dy = room.y - workArea.y;
    let combined = quickBoundsInWorkArea();
    for (const bubble of quickBubbles) {
      combined = unionBounds(combined, { x: bubble.x + dx, y: bubble.y + dy, width: bubble.width, height: bubble.height });
    }
    return combined;
  };
  const quickSideForCard = (): "left" | "right" | "center" => {
    if (!chatAnchor) return "right";
    const qb = quickBoundsInWorkArea();
    const centerX = qb.x + qb.width / 2;
    if (Math.abs(chatAnchor.x - centerX) <= 36) return "center";
    return chatAnchor.x > centerX ? "right" : "left";
  };
  /** 키보드로 펴는 두 갈래가 설 자리. 오버레이가 펴는 자리와 같고, 창 왼쪽 위에서 잰다. */
  const waysInRoom = (anchor: CompanionAnchor): AdmiralWaysPlacement => {
    const { side, x, y } = computeAdmiralWaysPlacement(workArea, anchor, ADMIRAL_WAYS_SIZE);
    const card = quickBounds();
    return { side, x: workArea.x + x - card.x + cardInRoom.x, y: workArea.y + y - card.y + cardInRoom.y };
  };
  /** 바탕화면에 아직 서지 않은 제독이 돌아갈 자리. 앱을 켜며 연 채팅도 그 곁에 선다. */
  const restingAnchor = (): CompanionAnchor | null => position && !snoozed
    ? { x: Math.round(position.xRatio * workArea.width), y: Math.round(position.yRatio * workArea.height) }
    : null;
  const chatBounds = (): CompanionBounds => talk.form === "quick"
    ? quickBounds()
    : computeCompanionChatBounds(workArea, chatAnchor ?? restingAnchor(), preferredSize);

  const setTalk = (next: AdmiralTalk): void => {
    if (next.form !== "chat") leaveChatAvatar();
    const changesLayer = next.form !== "away" && talk.form !== next.form;
    const enteringQuick = changesLayer && next.form === "quick";
    // 새로 고른 것이 있으면 초점은 그것이 정한다.
    if (next.selectionNonce !== talk.selectionNonce) chatLeft = false;
    talk = next;
    if (next.form !== "chat") workAreaHome = null;
    if (changesLayer || next.form === "away") cancelQuickShow();
    if (enteringQuick) {
      quickStage = "waiting";
      quickMeasured = false;
    }
    // 닫는 도중 퀵 입력을 다시 열면 지난 화면이 비친다. 새 화면의 준비 신호로 드러낸다.
    if (enteringQuick && !deps.showChatInactive && chatWindow && !chatWindow.isDestroyed()) {
      veilChat(chatWindow);
    }
    if (changesLayer) applyChatLayer();
    chatOpen = next.form !== "away";
    // 갑판에는 제독도 함께 선다. 다 내려간 뒤에 바탕화면의 제독이 이어 선다.
    if (next.form === "deck") chatPlanning = true;
  };

  const unveilDeck = (): void => {
    deckVeilTimer = null;
    if (chatVeilTimer === null && chatWindow && !chatWindow.isDestroyed()) chatWindow.setOpacity?.(1);
  };

  const endDeckFold = (): void => {
    if (deckFoldTimer !== null) clearTimeout(deckFoldTimer);
    deckFoldTimer = null;
    deckFrom = null;
    deckPlaced = false;
    deckRects = [];
    deckMoving = true;
    deckDrawn = false;
    chatPlanning = talk.form === "deck";
  };

  const finishStand = (): void => {
    if (standTimer !== null) clearTimeout(standTimer);
    standTimer = null;
    const resolves = standResolves;
    standResolves = [];
    for (const resolve of resolves) resolve();
  };

  const clearChatHopTimers = (): void => {
    finishStand();
    if (chatHopTimer !== null) clearTimeout(chatHopTimer);
    chatHopTimer = null;
    if (chatHoldTimer !== null) clearTimeout(chatHoldTimer);
    chatHoldTimer = null;
    chatDrawnPendingShow = -1;
    if (chatHoldResolve !== null) {
      const resolve = chatHoldResolve;
      chatHoldResolve = null;
      resolve();
    }
    if (chatFoldTimer !== null) clearTimeout(chatFoldTimer);
    chatFoldTimer = null;
    if (chatHideTimer !== null) clearTimeout(chatHideTimer);
    chatHideTimer = null;
  };

  const endChatHop = (): void => {
    clearChatHopTimers();
    chatHopPhase = "idle";
    chatHopDrawn = false;
    chatAvatarHeld = false;
    closeReleases = false;
    moveStart = null;
    if (platform === "win32") stopChatHits();
  };

  const chatHopTarget = (): CompanionChatHopTarget => ({
    phase: chatHopPhase,
    seq: chatHopSeq,
    area: { x: workArea.x, y: workArea.y, width: workArea.width, height: workArea.height },
    anchor: chatAnchor,
  });

  const armChatHopTimer = (): void => {
    if (chatHopTimer !== null) clearTimeout(chatHopTimer);
    chatHopTimer = setTimeout(() => {
      chatHopTimer = null;
      if (chatHopPhase !== "open") return;
      const visible = chatWindow !== null && !chatWindow.isDestroyed() && chatWindow.isVisible();
      // 앱을 켠 뒤 처음에는 3D의 첫 장이 오래 걸릴 수 있다. 창이 제독을 그렸다고 알릴 때까지 바탕화면의 제독이 서 있는다.
      if (visible && !chatHopDrawn) return;
      chatHopPhase = "idle";
      chatHopDrawn = visible;
      chatAvatarHeld = visible && talk.form === "chat" && overlayVisible && !snoozed;
      if (platform === "win32") stopChatHits();
      placeCard(cardBounds());
      emitChatTargetChanged();
      emitStateChanged();
    }, CHAT_HOP_LIMIT_MS);
  };

  /** `held`면 제독이 이미 채팅 창 안에 서 있다. 바탕화면의 제독은 그사이 나서지 않는다. */
  const startOpenChatHop = (held: boolean): void => {
    clearChatHopTimers();
    closeReleases = false;
    chatHopSeq += 1;
    chatHopPhase = "open";
    chatHopDrawn = held;
    chatAvatarHeld = held;
    standNonce = talk.selectionNonce;
    if (!held) standTimer = setTimeout(finishStand, STAND_LIMIT_MS);
    armChatHopTimer();
    if (platform === "win32" && chatOpen) startChatHits();
  };

  const deckTarget = (): CompanionDeckTarget => ({
    area: { x: workArea.x, y: workArea.y, width: workArea.width, height: workArea.height },
    anchor: chatAnchor,
    ...(deckPlaced ? { placed: true as const } : {}),
    ...(deckFrom ? { from: deckFrom } : {}),
  });

  const chatEnlarge = (): Pick<CompanionChatTarget, "enlarge"> => {
    if (beforeSystemLayout || workAreaHome || talk.form !== "chat" || !chatWindow || chatWindow.isDestroyed()) return {};
    if (chatHome !== null) return { enlarge: "on" };
    const card = cardBounds();
    return enlargeCompanionBounds(workAreaAround(card), card) ? { enlarge: "can" } : {};
  };

  const currentChatTarget = (): CompanionChatTarget => {
    const occupied = talk.form === "quick" ? quickOccupiedInWorkArea() : undefined;
    return {
      talk,
      connectionId: chatConnectionId ?? serverConnectionId(),
      card: viewport
        ? { ...cardInRoom, x: cardInRoom.x - viewport.x, y: cardInRoom.y - viewport.y }
        : cardInRoom,
      ...(talk.form === "quick" && quickMeasured ? { measured: true as const } : {}),
      ...(foldTimer !== null ? { folding: true as const } : {}),
      ...(quickFoldTimer !== null ? { quickClosing: true as const } : {}),
      ...(talk.form === "quick" ? { quickBounds: quickBoundsInWorkArea(), quickSide: quickSideForCard() } : {}),
      ...(occupied ? { quickOccupied: occupied } : {}),
      ...(talk.form === "quick" && chatAnchor ? { ways: waysInRoom(chatAnchor) } : {}),
      ...(talk.form === "deck" ? { deck: deckTarget() } : {}),
      ...(talk.form === "chat" || chatHopPhase === "close" ? { hop: chatHopTarget() } : {}),
      ...((talk.form === "chat" || talk.form === "deck") && chatUndrawn() ? { veil: chatVeilSeq } : {}),
      ...(chatReturns > 0 ? { returned: chatReturns } : {}),
      ...(avatarSeq > 0 ? { seat: { seq: avatarSeq, ...(avatarVacant ? { vacant: true as const } : {}), ...(avatarAsk ? { ask: true as const } : {}) } } : {}),
      ...chatEnlarge(),
      ...(pendingFlowRequest ? { flowRequest: pendingFlowRequest } : {}),
    };
  };

  const clearAvatarTimers = (): void => {
    for (const timer of [avatarLeaveTimer, avatarReturnTimer, avatarLimitTimer]) if (timer !== null) clearTimeout(timer);
    avatarLeaveTimer = null;
    avatarReturnTimer = null;
    avatarLimitTimer = null;
  };

  const limitAvatar = (finish: () => void, ms: number): void => {
    if (avatarLimitTimer !== null) clearTimeout(avatarLimitTimer);
    avatarLimitTimer = setTimeout(() => {
      avatarLimitTimer = null;
      finish();
    }, ms);
  };

  const avatarAway = (): boolean => avatarOut || avatarFlight !== null;

  /** 채팅을 연 채 다른 앱을 쓰고 있어, 제독이 바탕화면에 서야 한다. */
  const wantsAvatarOut = (): boolean => chatLeft && talk.form === "chat" && overlayVisible && !snoozed && !hiddenByWorld
    && !powerPaused && !quitting && !disposed && !deps.showChatInactive;

  /**
   * 제독이 오가는 동안의 창 모양. Windows는 모양 밖의 그림을 자르므로 창 전체를 쓰고, 그동안 누른 것은 뒤 앱에 넘긴다.
   */
  const applyFlightShape = (): void => {
    if (platform !== "win32" || !overlayWindow?.setShape || overlayWindow.isDestroyed()) return;
    if (avatarFlight) {
      overlayWindow.setShape([]);
      overlayWindow.setIgnoreMouseEvents(true, { forward: true });
      return;
    }
    if (overlayShape?.length) overlayWindow.setShape(overlayShape === "drag" ? [] : overlayShape);
    overlayWindow.setIgnoreMouseEvents(!overlayHasShape);
  };

  const setAvatarFlight = (next: CompanionAvatarFlight | null): void => {
    const changes = (avatarFlight === null) !== (next === null);
    avatarFlight = next;
    if (changes) applyFlightShape();
  };

  /** 채팅이나 바탕화면이 사라지거나 숨었다. 움직이지 않고 채팅 안의 제독으로 되돌린다. */
  const resetAvatar = (): void => {
    clearAvatarTimers();
    if (avatarAway() || avatarVacant || avatarAsk) avatarSeq += 1;
    setAvatarFlight(null);
    avatarOut = false;
    avatarVacant = false;
    avatarAsk = null;
  };

  /** 채팅이 닫히거나 다른 모습이 된다. 돌아가던 제독은 그 자리에서 바탕화면으로 되돌아 나온다. */
  const leaveChatAvatar = (): void => {
    if (avatarLeaveTimer !== null) clearTimeout(avatarLeaveTimer);
    if (avatarReturnTimer !== null) clearTimeout(avatarReturnTimer);
    avatarLeaveTimer = null;
    avatarReturnTimer = null;
    avatarAsk = null;
    avatarOut = false;
    if (avatarFlight?.way === "in") {
      avatarSeq += 1;
      setAvatarFlight({ ...avatarFlight, seq: avatarSeq, way: "out" });
      limitAvatar(arriveAvatarOut, AVATAR_FLIGHT_LIMIT_MS);
    } else if (avatarFlight === null && avatarLimitTimer !== null) {
      clearTimeout(avatarLimitTimer);
      avatarLimitTimer = null;
    }
  };

  const arriveAvatarOut = (): void => {
    if (avatarLimitTimer !== null) clearTimeout(avatarLimitTimer);
    avatarLimitTimer = null;
    avatarAsk = null;
    setAvatarFlight(null);
    if (talk.form === "chat") {
      avatarOut = true;
      avatarVacant = true;
    }
    emitStateChanged();
    emitChatTargetChanged();
    // 나온 제독이 멈춰 있는 커서 밑에 설 수 있다.
    lastEmittedPointer = null;
    pollOverlayPointer();
  };

  /** 채팅이 앉은 제독을 다시 그렸다. 바탕화면의 제독을 거둔다. */
  const settleAvatarIn = (): void => {
    if (avatarLimitTimer !== null) clearTimeout(avatarLimitTimer);
    avatarLimitTimer = null;
    setAvatarFlight(null);
    avatarOut = false;
    chatHopDrawn = true;
    // 전체 화면 앱 때문에 바탕화면의 창이 숨어 있어도, 다시 뜰 때 제독이 둘이 되지 않게 채팅이 쥔다.
    chatAvatarHeld = !snoozed;
    emitStateChanged();
  };

  const arriveAvatarIn = (): void => {
    avatarAsk = null;
    avatarVacant = false;
    limitAvatar(settleAvatarIn, AVATAR_SEAT_LIMIT_MS);
    emitChatTargetChanged();
  };

  const askSeat = (way: "out" | "in", without: () => void): void => {
    avatarSeq += 1;
    avatarAsk = way;
    limitAvatar(without, AVATAR_SEAT_LIMIT_MS);
    emitChatTargetChanged();
  };

  const leaveToDesktop = (): void => {
    if (!wantsAvatarOut() || avatarAway() || avatarAsk) return;
    // 최소화한 채팅의 제독은 이미 바탕화면에 서 있다.
    if (mainWindowMinimized || !chatWindow?.isVisible()) arriveAvatarOut();
    else askSeat("out", arriveAvatarOut);
  };

  const waitToLeave = (ms = AVATAR_LEAVE_MS): void => {
    if (avatarLeaveTimer !== null || !wantsAvatarOut() || avatarOut) return;
    avatarLeaveTimer = setTimeout(() => {
      avatarLeaveTimer = null;
      if (!wantsAvatarOut() || avatarOut) return;
      const busy = avatarAway() || avatarAsk !== null || avatarLimitTimer !== null || chatHopPhase !== "idle" || chatVeilTimer !== null
        || nativeDialogGuardDepth > 0 || deps.isAppFocused?.() === true;
      if (busy) {
        waitToLeave(AVATAR_LEAVE_RETRY_MS);
        return;
      }
      if (!shouldMonitorWindowsFullScreen()) {
        leaveToDesktop();
        return;
      }
      void Promise.resolve().then(deps.detectWindowsFullScreenApp).catch(() => false).then((full) => {
        if (!wantsAvatarOut()) return;
        if (full === true && mayHideOnFullScreen()) hideOverlayForFullScreen();
        else leaveToDesktop();
      });
    }, ms);
  };

  /** 채팅이 다시 앞에 왔다. 나와 있던 제독이 지금 선 자리에서 채팅으로 돌아간다. */
  const comeBack = (): void => {
    if (avatarReturnTimer !== null) clearTimeout(avatarReturnTimer);
    avatarReturnTimer = null;
    if (talk.form !== "chat" || !avatarAway() || avatarFlight?.way === "in" || avatarAsk === "in" || (avatarOut && !avatarVacant)) return;
    // 채팅에는 나눈 말이 모두 있다.
    if (talk.words && talk.words.phase !== "sent") talk = { ...talk, words: null };
    if (liveOverlayAnchor) chatAnchor = { ...liveOverlayAnchor };
    if (avatarFlight) {
      // 나오던 중이다. 뜬 자리에서 방향만 바꾼다.
      avatarSeq += 1;
      avatarAsk = "in";
      setAvatarFlight({ ...avatarFlight, seq: avatarSeq, way: "in" });
      limitAvatar(arriveAvatarIn, AVATAR_FLIGHT_LIMIT_MS);
      emitChatTargetChanged();
      emitStateChanged();
      return;
    }
    askSeat("in", arriveAvatarIn);
  };

  /** 채팅 문서에서 잰 자리를 작업 영역 좌표로 바꾼다. 다른 모니터에 있으면 `null`이다. */
  const seatInWorkArea = ({ x, y, size }: { readonly x: number; readonly y: number; readonly size: number }) => {
    if (!chatWindow || chatWindow.isDestroyed()) return null;
    const room = chatWindow.getBounds();
    const seat = { x: room.x + (viewport?.x ?? 0) + x - workArea.x, y: room.y + (viewport?.y ?? 0) + y - workArea.y, size };
    return seat.x >= 0 && seat.x <= workArea.width && seat.y >= 0 && seat.y <= workArea.height ? seat : null;
  };

  const emitStateChanged = (): void => {
    // 숨긴 제독과 월드의 제독은 바탕화면에 나오지 않는다. 채팅 안의 제독이 자리를 지킨다.
    const returns = (snoozed || hiddenByWorld) && (avatarAway() || avatarVacant || avatarAsk !== null);
    if (returns) resetAvatar();
    waitToLeave();
    deps.getBridge()?.emit("companion.stateChanged", currentState());
    deps.onStateChanged?.();
    if (returns) emitChatTargetChanged();
  };

  const emitChatTargetChanged = (): void => {
    deps.getBridge()?.emit("companion.chatTargetChanged", currentChatTarget());
  };

  const emitDisplayChanged = (): void => {
    const displays = listDisplaysInternal();
    lastDisplaysSignature = JSON.stringify(displays);
    deps.getBridge()?.emit("companion.displayChanged", { workArea, displays });
  };

  const isPointInBounds = (x: number, y: number, bounds: CompanionBounds): boolean =>
    x >= bounds.x
    && x < bounds.x + bounds.width
    && y >= bounds.y
    && y < bounds.y + bounds.height;

  const samePointerState = (
    a: CompanionOverlayPointerState | null,
    b: CompanionOverlayPointerState,
  ): boolean => {
    if (!a || a.inside !== b.inside) return false;
    if (!a.inside || !b.inside) return true;
    return a.x === b.x && a.y === b.y;
  };

  const clearPendingSelection = (): void => {
    pendingSummonOnOverlayLoad = null;
    if (summonFallbackTimer !== null) {
      clearTimeout(summonFallbackTimer);
      summonFallbackTimer = null;
    }
  };

  const clearOverlayHover = (): void => {
    lastEmittedPointer = { inside: false };
    deps.getBridge()?.emit("companion.pointerChanged", { inside: false });
  };

  const stopOverlayPointerSync = (): void => {
    if (overlayPointerTimer !== null) {
      clearTimeout(overlayPointerTimer);
      overlayPointerTimer = null;
    }
    lastEmittedPointer = null;
    lastCursorScreenX = null;
    lastCursorScreenY = null;
  };

  const nextPointerPollDelayMs = (): number => {
    if (deps.pointerPollIntervalMs !== undefined) {
      return Math.max(16, Math.round(deps.pointerPollIntervalMs));
    }
    if (!overlayPassthrough) return MACOS_OVERLAY_POINTER_POLL_MS;
    const idleForMs = Math.max(0, now() - lastCursorMovedAtMs);
    if (idleForMs >= MACOS_OVERLAY_POINTER_IDLE_2_AFTER_MS) {
      return MACOS_OVERLAY_POINTER_IDLE_2_MS;
    }
    if (idleForMs >= MACOS_OVERLAY_POINTER_IDLE_1_AFTER_MS) {
      return MACOS_OVERLAY_POINTER_IDLE_1_MS;
    }
    return MACOS_OVERLAY_POINTER_POLL_MS;
  };

  const scheduleNextOverlayPointerPoll = (): void => {
    if (overlayPointerTimer !== null) {
      clearTimeout(overlayPointerTimer);
      overlayPointerTimer = null;
    }
    if (
      platform !== "darwin"
      || !sessionActive
      || !overlayVisible
      || powerPaused
      || quitting
      || disposed
      || !overlayWindow
      || overlayWindow.isDestroyed()
      || !deps.displays.getCursorScreenPoint
    ) {
      return;
    }
    overlayPointerTimer = setTimeout(() => {
      overlayPointerTimer = null;
      pollOverlayPointer();
      scheduleNextOverlayPointerPoll();
    }, nextPointerPollDelayMs());
  };

  // macOS에서는 Electron `setIgnoreMouseEvents(true, { forward: true })`가 비포커스·비활성 패널 창으로
  // OS 마우스 이동 이벤트를 전달하지 않는다. 오버레이 창이 보이는 동안만 커서 위치를 조회하되,
  // 포인터가 멈춘 유휴 구간에서는 주기를 50ms → 200ms → 350ms로 완화해 상시 CPU 깨움을 줄인다.
  const pollOverlayPointer = (): void => {
    if (
      platform !== "darwin"
      || !sessionActive
      || !overlayVisible
      || powerPaused
      || quitting
      || disposed
      || !overlayWindow
      || overlayWindow.isDestroyed()
      || !deps.displays.getCursorScreenPoint
    ) {
      stopOverlayPointerSync();
      return;
    }
    let cursor: { readonly x: number; readonly y: number };
    try {
      cursor = deps.displays.getCursorScreenPoint();
    } catch {
      return;
    }
    if (!Number.isFinite(cursor.x) || !Number.isFinite(cursor.y)) return;

    const roundedX = Math.round(cursor.x);
    const roundedY = Math.round(cursor.y);
    if (lastCursorScreenX !== roundedX || lastCursorScreenY !== roundedY) {
      lastCursorScreenX = roundedX;
      lastCursorScreenY = roundedY;
      lastCursorMovedAtMs = now();
    }

    const overlayBounds = overlayWindow.getContentBounds?.() ?? overlayWindow.getBounds?.() ?? workArea;
    const coveredByChat =
      chatOpen
      && chatWindow !== null
      && !chatWindow.isDestroyed()
      && chatWindow.isVisible()
      && talk.form !== "deck"
      && !avatarOut
      && isPointInChatHit(cursor.x, cursor.y);

    const next: CompanionOverlayPointerState =
      !coveredByChat && isPointInBounds(cursor.x, cursor.y, overlayBounds)
        ? {
            inside: true,
            x: Math.round(cursor.x - overlayBounds.x),
            y: Math.round(cursor.y - overlayBounds.y),
          }
        : { inside: false };

    if (samePointerState(lastEmittedPointer, next)) return;
    lastEmittedPointer = next;
    deps.getBridge()?.emit("companion.pointerChanged", next);
  };

  const startOverlayPointerSync = (): void => {
    if (
      platform !== "darwin"
      || !deps.displays.getCursorScreenPoint
      || !sessionActive
      || !overlayVisible
      || powerPaused
      || quitting
      || disposed
      || !overlayWindow
      || overlayWindow.isDestroyed()
    ) {
      return;
    }
    lastEmittedPointer = null;
    lastCursorMovedAtMs = now();
    pollOverlayPointer();
    scheduleNextOverlayPointerPoll();
  };

  const applyOverlayPassthrough = (passthrough: boolean, force = false): void => {
    if (!overlayWindow || overlayWindow.isDestroyed()) {
      overlayPassthrough = true;
      return;
    }
    if (!force && overlayPassthrough === passthrough) return;
    overlayPassthrough = passthrough;
    if (platform === "win32" && overlayWindow.setShape) {
      // 터치는 마우스 이동보다 먼저 도착한다. 커서가 떠나거나 퀵을 닫아도 이미 그린 자리는 계속 받는다.
      if (force) overlayWindow.setIgnoreMouseEvents(!overlayHasShape);
      return;
    }
    if (passthrough) {
      overlayWindow.setIgnoreMouseEvents(true, { forward: true });
    } else {
      overlayWindow.setIgnoreMouseEvents(false);
    }
  };

  const applyWindowBounds = (
    target: Pick<CompanionOverlayWindowLike, "setBounds" | "getBounds">,
    bounds: CompanionBounds,
  ): void => {
    target.setBounds(bounds);
    if (platform !== "win32") return;
    // 배율이 다른 모니터로 옮기거나 배율이 바뀌면 Windows가 옛 배율로 잰 크기를 다시 제안한다. 옮긴 뒤 한 번 더 맞춘다.
    const placed = target.getBounds?.();
    if (placed && !sameBounds(placed, bounds)) {
      target.setBounds(bounds);
    }
  };

  const fillWorkArea = (target: Pick<CompanionOverlayWindowLike, "setBounds" | "getBounds">): void => {
    applyWindowBounds(target, { x: workArea.x, y: workArea.y, width: workArea.width, height: workArea.height });
  };

  const scaleAnchorToWorkArea = (
    anchor: CompanionAnchor,
    from: CompanionWorkArea,
    to: CompanionWorkArea,
  ): CompanionAnchor => {
    const rx = from.width > 0 ? anchor.x / from.width : 0.8;
    const ry = from.height > 0 ? anchor.y / from.height : 0.8;
    const padX = Math.min(40, Math.floor(to.width / 2));
    const padY = Math.min(40, Math.floor(to.height / 2));
    return {
      ...anchor,
      x: Math.max(padX, Math.min(to.width - padX, Math.round(rx * to.width))),
      y: Math.max(padY, Math.min(to.height - padY, Math.round(ry * to.height))),
    };
  };

  const clearWindowsDisplaySettle = (): void => {
    for (const timer of windowsDisplaySettleTimers) clearTimeout(timer);
    windowsDisplaySettleTimers = [];
  };

  const reconcileWindowsDisplayBounds = (): void => {
    if (platform !== "win32" || quitting || disposed || !sessionActive) return;
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      const placed = overlayWindow.getBounds?.();
      if (
        !placed
        || placed.x !== workArea.x
        || placed.y !== workArea.y
        || placed.width !== workArea.width
        || placed.height !== workArea.height
      ) {
        fillWorkArea(overlayWindow);
      }
    }
    if (chatOpen && chatWindow && !chatWindow.isDestroyed() && placedRoom && !beforeSystemLayout) {
      const placed = chatWindow.getBounds();
      if (!sameBounds(placed, placedRoom)) {
        applyWindowBounds(chatWindow, placedRoom);
      }
      // 배율이 낮아질 때 WM_DPICHANGED가 창 크기와 영역을 되돌린 뒤 새 배율 기준으로 다시 맞춘다.
      applyChatHits();
    }
  };

  const scheduleWindowsDisplaySettle = (): void => {
    if (platform !== "win32") return;
    clearWindowsDisplaySettle();
    for (const delay of WINDOWS_DISPLAY_SETTLE_DELAYS_MS) {
      const timer = setTimeout(() => {
        windowsDisplaySettleTimers = windowsDisplaySettleTimers.filter((entry) => entry !== timer);
        reconcileWindowsDisplayBounds();
      }, delay);
      windowsDisplaySettleTimers.push(timer);
    }
  };

  const chatBoundsAfterDisplayChange = (sameDisplay: boolean): CompanionBounds => {
    if (talk.form === "chat" && chatPlaced !== null && sameDisplay) {
      const desired: CompanionBounds = {
        x: chatPlaced.x,
        y: chatPlaced.y,
        width: preferredSize.width,
        height: preferredSize.height,
      };
      return containsBounds(workArea, desired) ? desired : fitCompanionBounds(workArea, desired);
    }
    chatPlaced = null;
    return chatBounds();
  };

  const placeOverlay = (): void => {
    if (overlayWindow && !overlayWindow.isDestroyed()) fillWorkArea(overlayWindow);
  };

  const unveilOverlay = (): void => {
    if (overlayVeilTimer === null) return;
    clearTimeout(overlayVeilTimer);
    overlayVeilTimer = null;
    if (overlayWindow && !overlayWindow.isDestroyed()) overlayWindow.setOpacity?.(1);
  };

  const handleDisplayMetricsChanged = (): void => {
    const prevArea = workArea;
    const prevDisplayId = activeDisplayId;
    const next = resolveActiveWorkArea(false);
    const changed = !sameWorkArea(prevArea, next);
    const nextDisplaysSig = JSON.stringify(listDisplaysInternal());
    const displaysListChanged = nextDisplaysSig !== lastDisplaysSignature;
    if (changed) {
      workArea = next;
      if (workAreaHome !== null) {
        workAreaHome = null;
        applyChatLayer();
      }
      clearLiveOverlayAnchor();
      if (chatAnchor) chatAnchor = scaleAnchorToWorkArea(chatAnchor, prevArea, next);
      placeOverlay();
      if (chatOpen) {
        chatHome = null;
        if (talk.form === "deck") placeDeck();
        else placeCard(chatBoundsAfterDisplayChange(activeDisplayId === prevDisplayId), true);
        emitChatTargetChanged();
      }
      scheduleWindowsDisplaySettle();
      emitDisplayChanged();
      if (overlayPointerTimer !== null) {
        lastEmittedPointer = null;
        pollOverlayPointer();
      }
    } else if (displaysListChanged) {
      emitDisplayChanged();
    }
    if (platform === "darwin" && (changed || displaysListChanged)) syncFullScreenMonitor();
    if (displaysListChanged) {
      emitStateChanged();
    } else {
      deps.onStateChanged?.();
    }
  };

  const ensureDisplaySubscription = (): void => {
    if (unsubscribeDisplays) return;
    unsubscribeDisplays = deps.displays.subscribe(handleDisplayMetricsChanged);
    unsubscribeActiveSpace = deps.subscribeActiveSpace?.(() => {
      syncFullScreenMonitor();
    }) ?? null;
  };

  const stopDisplaySubscription = (): void => {
    clearWindowsDisplaySettle();
    unsubscribeDisplays?.();
    unsubscribeDisplays = null;
    unsubscribeActiveSpace?.();
    unsubscribeActiveSpace = null;
  };

  /**
   * 입력창이 생기기 전에 친 글은 사라진다. 그래서 새 창은 글을 받을 수 있을 때까지 투명하게 둔다.
   * 띄우기를 미루지는 않는다. Windows에서는 앞 창이 되는 데도 시간이 걸려 그만큼 더 늦게 열린다.
   */
  const veilChat = (window: CompanionChatWindowLike): void => {
    if (chatVeilTimer !== null) clearTimeout(chatVeilTimer);
    window.setOpacity?.(0);
    chatVeilSeq += 1;
    chatVeilDrawn = !chatPictureLeft;
    chatVeilTypable = false;
    chatVeilTimer = setTimeout(allowUntypedChat, CHAT_READY_TIMEOUT_MS);
  };

  const allowUntypedChat = (): void => {
    chatVeilTypable = true;
    unveilChat();
  };

  /** 가린 창의 새 그림이 아직 화면에 오르지 않았다. 드러내면 닫기 전의 대화가 비친다. */
  const chatUndrawn = (): boolean => chatVeilTimer !== null && !chatVeilDrawn;

  const unveilChat = (): void => {
    // 다시 쓰는 창에는 지난 대화가 남아 있다. 시간 경과나 앞선 입력창의 준비 신호만으로 드러내지 않는다.
    if (chatVeilTimer === null) return;
    if (talk.form === "quick" ? quickStage === "waiting" : !chatVeilDrawn || !chatVeilTypable) return;
    clearTimeout(chatVeilTimer);
    chatVeilTimer = null;
    chatPictureLeft = false;
    chatShownAt = now();
    if (chatWindow && !chatWindow.isDestroyed()) chatWindow.setOpacity?.(1);
    if (talk.form === "deck" || talk.form === "chat") emitStateChanged();
  };

  const stopChat = (): void => {
    resetAvatar();
    chatPresentPending = false;
    stopFold();
    stopQuickFold();
    stopChatHits();
    if (chatVeilTimer !== null) clearTimeout(chatVeilTimer);
    chatVeilTimer = null;
    cancelQuickShow();
    endDeckFold();
    endChatHop();
  };

  const destroyOverlayWindow = (): void => {
    clearPendingSelection();
    stopOverlayPointerSync();
    stopFullScreenMonitor(false);
    unveilOverlay();
    crossedDisplay = false;
    const target = overlayWindow;
    const contents = overlayContents;
    overlayWindow = null;
    overlayContents = null;
    overlayLoaded = false;
    overlayVisible = false;
    overlayPassthrough = true;
    clearLiveOverlayAnchor();
    detachOverlayBridge?.();
    detachOverlayBridge = null;
    if (contents) {
      deps.onCloseSenderSockets?.(contents);
    }
    if (target && !target.isDestroyed()) {
      try {
        target.setIgnoreMouseEvents(true, { forward: true });
      } catch {
        // 파기 직전 실패는 무시한다.
      }
      try {
        target.destroy();
      } catch {
        // 이미 닫힌 창은 무시한다.
      }
    }
  };

  const resetChatSelection = (next: AdmiralTalk = ADMIRAL_TALK_AWAY): void => {
    setTalk(next);
    beforeSystemLayout = null;
    chatConnectionId = null;
    chatAnchor = null;
    resizeStart = null;
    roomHeld = false;
    moveStart = null;
    moveHome = null;
    chatHome = null;
    chatPlaced = null;
    endChatShrink();
  };

  const ensureOverlayWindow = (): void => {
    if (!sessionActive || snoozed || hiddenByWorld || quitting || disposed) return;
    workArea = resolveActiveWorkArea(true);
    ensureDisplaySubscription();

    if (overlayWindow && !overlayWindow.isDestroyed()) {
      placeOverlay();
      if (!overlayVisible && !hiddenByFullScreen) {
        applyOverlayPassthrough(true, true);
        overlayWindow.showInactive();
        overlayVisible = true;
        startOverlayPointerSync();
      }
      syncFullScreenMonitor();
      return;
    }

    const created = deps.createOverlayWindow(workArea);
    const createdContents = created.webContents;
    overlayWindow = created;
    overlayHasShape = false;
    overlayShape = null;
    overlayContents = createdContents;
    overlayLoaded = false;
    overlayPassthrough = true;
    // 부트스트랩 경합 방지: loadURL 직전부터 overlayVisible=true를 권위 상태로 세우고
    // 명시적으로 진입한 세션에서만 표시한다.
    overlayVisible = true;

    const bridge = deps.getBridge();
    detachOverlayBridge = bridge
      ? bridge.attach(created.webContents, { role: "companion-overlay", windowId: "companion-overlay" })
      : null;

    created.setAlwaysOnTop(true, "floating");
    if (platform === "darwin") {
      // 프로세스 종류를 바꾸면 Dock 아이콘이 사라지므로 그대로 둔다.
      created.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    }
    created.setBounds({
      x: workArea.x,
      y: workArea.y,
      width: workArea.width,
      height: workArea.height,
    });
    // 기본 상태는 항상 빈 영역 클릭 통과다.
    created.setIgnoreMouseEvents(true, { forward: true });

    created.webContents.on("did-finish-load", () => {
      if (overlayWindow !== created || created.isDestroyed()) return;
      overlayLoaded = true;
      applyOverlayPassthrough(true, true);
      emitStateChanged();
      emitDisplayChanged();
      emitChatTargetChanged();
      if (powerPaused) {
        deps.getBridge()?.emit("companion.powerPaused", { paused: true });
      }
      startOverlayPointerSync();
      if (pendingSummonOnOverlayLoad) {
        const request = pendingSummonOnOverlayLoad;
        pendingSummonOnOverlayLoad = null;
        deps.getBridge()?.emit("companion.summonRequested", request);
      }
    });

    created.once("closed", () => {
      if (overlayWindow === created) {
        clearPendingSelection();
        stopOverlayPointerSync();
        stopFullScreenMonitor(false);
        overlayWindow = null;
        overlayContents = null;
        overlayLoaded = false;
        overlayVisible = false;
        overlayPassthrough = true;
        detachOverlayBridge?.();
        detachOverlayBridge = null;
        deps.onCloseSenderSockets?.(createdContents);
        emitStateChanged();
      }
    });

    void created.loadURL(DESKTOP_COMPANION_OVERLAY_URL).catch((error: unknown) => {
      if (overlayWindow === created && sessionActive && !quitting && !disposed) {
        destroyOverlayWindow();
        emitStateChanged();
      }
      deps.log?.(`companion overlay load failed: ${error instanceof Error ? error.message : String(error)}`);
    });
    created.showInactive();
    syncFullScreenMonitor();
  };

  const restoreCapturedFrontmostApp = (): void => {
    if (platform !== "darwin" || previousFrontAppPid === null || quitting || disposed) {
      previousFrontAppPid = null;
      return;
    }
    const pid = previousFrontAppPid;
    previousFrontAppPid = null;
    try {
      deps.restoreFrontmostApp?.(pid);
    } catch {
      // 이전 앱이 이미 종료된 경우 등은 조용히 무시한다.
    }
  };

  const setChatBackgroundThrottling = (window: CompanionChatWindowLike, enabled: boolean): void => {
    // Windows에서 숨길 때마다 이 설정을 바꾸면 재표시 후 입력이 렌더러에 전달되지 않을 수 있다.
    // 기본값(true)을 유지해 Chromium이 창의 가시성에 따라 조절하도록 둔다.
    if (platform === "win32") return;
    try {
      window.webContents.setBackgroundThrottling?.(enabled);
    } catch {
      // 무시
    }
  };

  const isChatInFront = (): boolean => chatOpen
    // 나와 있는 제독에게는 채팅이 닫힌 것과 같다. 온 답과 소식이 제독 곁에 보인다.
    && !avatarOut
    && (talk.form !== "quick" || quickStage === "shown")
    // 새로 만든 창의 갑판이 그려지기 전에 제독을 내리면 그사이 아무도 없다.
    && (talk.form !== "deck" || chatVeilTimer === null);

  const showQuick = (): void => {
    quickShownTimer = null;
    if (talk.form !== "quick") return;
    if (quickStage === "waiting") {
      quickDrawnPendingShow = chatPresentPending;
      if (quickDrawnPendingShow) {
        presentDrawnQuick?.();
        return;
      }
      quickStage = "unveiled";
      unveilChat();
      // 답 말풍선을 눌러 열었을 때는 답이 퀵 카드 위 말풍선으로 옮겨가므로, 드러난 즉시 오버레이의 답 말풍선을 내려 겹침을 막는다.
      if (talk.words?.phase === "reply") {
        quickStage = "shown";
        emitStateChanged();
        return;
      }
      // 바쁜 Windows에서는 창이 화면에 오르기까지 두세 장이 더 걸린다. 말을 먼저 거두면 그사이가 빈다.
      quickShownTimer = setTimeout(showQuick, platform === "win32" ? DRAWN_MS * 3 : DRAWN_MS);
      return;
    }
    quickStage = "shown";
    emitStateChanged();
  };

  /** 퀵 입력이 다 그려졌거나 `QUICK_DRAWN_LIMIT_MS`가 지나면 끝난다. */
  const whenQuickDrawn = (): Promise<void> => new Promise((resolve) => {
    const timer = setTimeout(resolve, QUICK_DRAWN_LIMIT_MS);
    presentDrawnQuick = () => {
      presentDrawnQuick = null;
      clearTimeout(timer);
      resolve();
    };
  });

  const cancelQuickShow = (): void => {
    quickDrawnPendingShow = false;
    if (quickShownTimer !== null) clearTimeout(quickShownTimer);
    quickShownTimer = null;
  };

  /** `faded`면 카드나 갑판이 다 물러난 뒤에 숨긴다. 아니면 보이던 대화가 창에 그대로 남는다. */
  const hideChatWindow = (faded = false): void => {
    stopChatHits();
    if (!chatWindow || chatWindow.isDestroyed()) return;
    // 드러나기 전에 다시 닫힌 창에는 그 전의 대화가 아직 있다. 표시는 새 그림을 드러낼 때만 지운다.
    if (!faded && chatWindow.isVisible()) chatPictureLeft = true;
    setChatBackgroundThrottling(chatWindow, true);
    try {
      // macOS 창은 내용물이 보인 채 숨기면 blur 페이드가 남아 먼저 투명하게 내린다.
      // showChatInactive 모드는 재오픈 시 veilChat을 건너뛰므로 투명 상태로 남지 않게 제외한다.
      if (platform === "darwin" && !deps.showChatInactive) chatWindow.setOpacity?.(0);
      chatWindow.hide();
      applyChatLayer();
    } catch {
      // 이미 숨겨졌을 수 있다.
    }
  };

  // Windows는 숨은 창을 전경에 남기기도 한다. 숨기기 전에 아직 전경일 때만 초점을 넘긴다.
  const passChatFocusBelow = (): boolean =>
    platform === "win32" && nativeDialogGuardDepth === 0 && !!chatWindow && !chatWindow.isDestroyed()
    && deps.passFocusBelow?.(chatWindow) === true;

  const releaseChatFocus = (): void => {
    if (!chatWindow || chatWindow.isDestroyed()) return;
    try {
      if (platform !== "win32") {
        chatWindow.blur();
      } else if (chatWindow.isFocused() && nativeDialogGuardDepth === 0) {
        // 최상위 창에서 바로 blur하면 작업 표시줄이나 오버레이가 입력을 받을 수 있다.
        // 일반 창 순서에서 포커스를 놓고, 재사용할 대화창의 최상위 속성을 복구한다.
        chatWindow.setAlwaysOnTop(false);
        try {
          chatWindow.blur();
        } finally {
          applyChatLayer();
        }
      }
    } catch {
      // 이미 포커스가 없을 수 있다.
    }
  };

  const stopFold = (): void => {
    if (foldTimer !== null) clearTimeout(foldTimer);
    foldTimer = null;
  };

  const stopQuickFold = (): void => {
    if (quickFoldTimer !== null) clearTimeout(quickFoldTimer);
    quickFoldTimer = null;
    quickCloseReleases = false;
  };

  const finishQuickFold = (): void => {
    if (quickFoldTimer === null) return;
    const shouldRelease = quickCloseReleases;
    stopQuickFold();
    quickBubbles = [];
    quickBubbleVisuals = [];
    if (!chatOpen && deckFoldTimer === null && chatFoldTimer === null && foldTimer === null) {
      hideChatWindow(true);
      if (shouldRelease) releaseChatFocus();
      emitChatTargetChanged();
    }
  };

  const finishFold = (): void => {
    if (foldTimer === null) return;
    stopFold();
    quickBubbles = [];
    quickBubbleVisuals = [];
    emitChatTargetChanged();
    if (foldReleases) releaseChatFocus();
    // 안쪽이 스스로 비운 뒤에 숨긴다. 그림이 남은 채 숨기면 다음에 뜰 때 비친다.
    setTimeout(() => { if (!chatOpen && foldTimer === null && quickFoldTimer === null) hideChatWindow(true); }, DRAWN_MS * 2);
  };

  /** 끄는 제독을 따라 다른 모니터로 간다. */
  const crossToDisplay = (target: CompanionDisplayInfo): void => {
    crossedDisplay = true;
    clearLiveOverlayAnchor();
    activeDisplayId = target.id;
    // 끄는 중에 화면 구성이 바뀌어도 앞서 고른 모니터로 되돌아가지 않는다.
    pinnedDisplayId = target.id;
    workArea = normalizeWorkArea(target.workArea);
    // 옮긴 직후 한 장은 옛 자리로 그린 그림이다. 새 자리에 그릴 때까지 비춰 보이지 않게 한다.
    if (overlayVeilTimer !== null) clearTimeout(overlayVeilTimer);
    overlayWindow?.setOpacity?.(0);
    overlayVeilTimer = setTimeout(unveilOverlay, DISPLAY_DRAWN_TIMEOUT_MS);
    placeOverlay();
    emitDisplayChanged();
    lastEmittedPointer = null;
    deps.onStateChanged?.();
  };

  /** 끌던 갑판이 다른 모니터로 넘어갔으면 그리로 옮기고, 그 모니터에서 커서가 있는 자리를 준다. */
  const carryDeck = (anchor: CompanionAnchor): CompanionAnchor | null => {
    const displays = deps.displays.getAllDisplays?.() ?? [];
    const from = displays.find((display) => display.id === activeDisplayId)?.bounds;
    const dropped = { x: workArea.x + anchor.x, y: workArea.y + anchor.y };
    if (!from || isPointInBounds(dropped.x, dropped.y, from)) return null;
    // 창 밖의 좌표는 배율이 다른 모니터에서 어긋난다. 터치는 커서를 옮기지 않으므로 커서가 아직 안에 있으면 쓰지 않는다.
    const cursor = deps.displays.getCursorScreenPoint?.();
    const { x, y } = cursor && !isPointInBounds(cursor.x, cursor.y, from) ? cursor : dropped;
    const target = displays.find((display) => display.id !== activeDisplayId && display.bounds && isPointInBounds(x, y, display.bounds));
    if (!target) return null;
    crossToDisplay(target);
    return { ...anchor, x: Math.round(x - workArea.x), y: Math.round(y - workArea.y) };
  };

  /** 갑판이 다 내려갔다. 바탕화면의 제독을 다시 세우고 창을 거둔다. `cleared`면 화면이 갑판을 걷었다고 알렸다. */
  const finishDeckFold = (cleared = false): void => {
    if (deckFoldTimer === null) return;
    endDeckFold();
    emitStateChanged();
    // 제독이 그려지기 전에 창을 거두면 한 번 깜빡인다.
    setTimeout(() => {
      if (!chatOpen && deckFoldTimer === null && chatFoldTimer === null) hideChatWindow(cleared);
      // 접은 입안이 멈춰 있는 커서 밑에 설 수 있다. 커서가 움직이지 않아도 한 번 더 알려야 바로 누를 수 있다.
      lastEmittedPointer = null;
      pollOverlayPointer();
    }, DRAWN_MS * 2);
  };

  const notifyFlowClosed = (connectionId: string | null): void => {
    const hadFlow = flowOpen || pendingFlowRequest !== null;
    flowOpen = false;
    pendingFlowRequest = null;
    if (hadFlow || !chatOpen) {
      deps.getBridge()?.emit("companion.flowClosed", { connectionId });
    }
  };

  /** 채팅 닫기 비행이 끝났다. 바탕화면의 제독을 먼저 그린 뒤 초점을 놓고 창과 이동 상태를 거둔다. */
  const finishChatClose = (drawn = false): void => {
    if (chatFoldTimer === null) return;
    clearTimeout(chatFoldTimer);
    chatFoldTimer = null;
    // 움직임을 줄이면 흐려지지 않고 바로 끝난다.
    const faded = drawn && now() - chatFoldAt >= CHAT_FADE_MS;
    chatHopDrawn = false;
    chatAvatarHeld = false;
    emitStateChanged();
    // 오버레이가 제독을 그린 뒤 초점을 놓고 창을 숨겨 macOS 창 접힘 깜빡임·카드 번쩍임·빈 프레임을 막는다.
    if (chatHideTimer !== null) clearTimeout(chatHideTimer);
    chatHideTimer = setTimeout(() => {
      chatHideTimer = null;
      if (!chatOpen && deckFoldTimer === null && chatFoldTimer === null) {
        // 일반 창인 채팅은 초점을 넘기는 순간 다른 앱에 가려진다. 제독이 돌아온 뒤에 넘긴다.
        const shouldRelease = closeReleases && !passChatFocusBelow();
        closeReleases = false;
        const closedConnectionId = chatConnectionId;
        hideChatWindow(faded);
        if (shouldRelease) releaseChatFocus();
        endChatHop();
        avatarVacant = false;
        emitChatTargetChanged();
        if (shouldRelease) restoreCapturedFrontmostApp();
        notifyFlowClosed(closedConnectionId);
      }
      lastEmittedPointer = null;
      pollOverlayPointer();
    }, DRAWN_MS * 2);
  };

  /** 창을 접는다. 답을 기다리는 말처럼 접힌 뒤에도 남는 것은 `next`에 있다. */
  const closeChatInternal = (
    emit = true,
    restoreFocus = true,
    // 창을 거두는 경로다. 포커스를 넘긴 뒤에는 콘솔로 돌아갈 때처럼 못 본 답을 남긴다.
    next = stepAdmiralTalk({ ...talk, ways: false }, { type: restoreFocus ? "close" : "console" }),
    afterFullScreen = false,
  ): void => {
    if (!afterFullScreen && chatOpen && !quitting && !disposed) {
      const generation = chatShowGeneration;
      if (chatWindow?.deferFullScreenClose?.(() => {
        if (quitting || disposed || !chatOpen || generation !== chatShowGeneration) return;
        closeChatInternal(emit, restoreFocus, next, true);
      })) return;
    }
    chatShowGeneration += 1;
    chatPresentPending = false;
    clearPendingSelection();
    stopFold();
    stopQuickFold();
    const wasOpen = chatOpen;
    const prevForm = talk.form;
    const prevAnchor = chatAnchor;
    const prevConnectionId = chatConnectionId;
    const lowersDeck = emit && wasOpen && prevForm === "deck" && overlayVisible;
    // 제독이 나와 있으면 데려올 것이 없다. 카드만 흐려진다.
    const vacant = avatarAway();
    const lowersChat = emit && wasOpen && prevForm === "chat" && overlayVisible && !snoozed && !hiddenByWorld
      && (vacant || (prevAnchor !== null && chatHopDrawn && chatAvatarHeld));
    const wasQuickMeasured = quickMeasured;
    resetChatSelection(next);
    if (chatWindow && !chatWindow.isDestroyed()) {
      const folds = !lowersDeck && !lowersChat && emit && wasOpen && next.words !== null && overlayVisible;
      const lowersQuick = !lowersDeck && !lowersChat && !folds && emit && wasOpen && prevForm === "quick" && wasQuickMeasured && !snoozed && !hiddenByWorld;
      const releases = !deps.showChatInactive && restoreFocus && wasOpen && (lowersChat || !passChatFocusBelow());
      foldReleases = folds && releases && platform === "win32";
      quickCloseReleases = lowersQuick && releases && platform === "win32";
      closeReleases = lowersChat && releases;
      if (releases && !folds && !lowersChat && !lowersQuick) releaseChatFocus();
      if (folds) {
        // 제독 곁의 말은 다른 창에 그려진다. 그것이 카드 자리에 나온 뒤에 카드를 거두고 함께 줄어들기 시작한다.
        stopChatHits();
        applyChatHits();
        foldTimer = setTimeout(finishFold, WORDS_HANDOFF_MS);
      } else if (lowersQuick) {
        // 퀵 입력 카드와 위 말풍선이 부드럽게 물러난 뒤에 창을 숨긴다. 누르는 것은 바로 뒤 앱의 것이다.
        stopChatHits();
        quickFoldTimer = setTimeout(finishQuickFold, QUICK_CLOSE_MS);
        applyChatHits();
      } else if (lowersDeck) {
        endChatHop();
        // 갑판이 내려가는 동안 창을 남긴다. 누르는 것은 이미 뒤 앱의 것이다.
        stopChatHits();
        deckFoldTimer = setTimeout(finishDeckFold, DECK_FOLD_LIMIT_MS);
        applyChatHits();
      } else if (lowersChat) {
        if (chatHopTimer !== null) clearTimeout(chatHopTimer);
        chatHopTimer = null;
        if (chatHoldTimer !== null) clearTimeout(chatHoldTimer);
        chatHoldTimer = null;
        chatAnchor = prevAnchor;
        chatHopSeq += 1;
        chatHopPhase = "close";
        placeCard(cardBounds());
        chatAvatarHeld = !vacant;
        avatarVacant = vacant;
        // 카드가 흐려지며 아바타가 돌아가는 동안 누르는 것은 뒤 앱의 것이다.
        stopChatHits();
        chatFoldTimer = setTimeout(finishChatClose, CHAT_FOLD_LIMIT_MS);
        chatFoldAt = now();
        applyChatHits();
      } else {
        quickBubbles = [];
        quickBubbleVisuals = [];
        endDeckFold();
        endChatHop();
        avatarVacant = false;
        hideChatWindow();
      }
    } else {
      quickBubbles = [];
      quickBubbleVisuals = [];
      endChatHop();
    }
    // macOS에서는 app.hide()를 호출하면 app.isHidden()=true가 되어 overlayWindow까지 OS 레벨에서
    // 함께 숨겨지므로(showInactive로도 복구되지 않음) app.hide()를 쓰지 않고 chatWindow.blur()+hide() 후
    // 직전 전면 앱 PID를 활성화해 바탕화면 오버레이 가시를 유지하면서 OS 포커스만 복원한다.
    if (wasOpen && restoreFocus && !lowersChat) {
      restoreCapturedFrontmostApp();
    } else if (!restoreFocus) {
      previousFrontAppPid = null;
    }
    // 대화를 닫으면 오버레이도 기본 클릭 통과로 되돌리고 모든 플랫폼에서 호버 이름표 잔상을 정리한다.
    applyOverlayPassthrough(true, true);
    clearOverlayHover();
    if (emit && wasOpen) {
      emitChatTargetChanged();
      emitStateChanged();
      if (!lowersChat) notifyFlowClosed(prevConnectionId);
    } else if (!lowersChat) {
      flowOpen = false;
      pendingFlowRequest = null;
    }
  };

  /** 채팅 창이 보인 상태에서 `drawn` 인계를 마무리하고(필요하면 macOS 합성 대기) 대기 중인 약속을 푼다. */
  const completeChatHopDrawn = (seq: number): Promise<{ readonly ok: true }> | { readonly ok: true } => {
    chatDrawnPendingShow = -1;
    if (chatHopTimer !== null) {
      clearTimeout(chatHopTimer);
      chatHopTimer = null;
    }
    allowUntypedChat();
    chatHopDrawn = true;
    // macOS에서 막 보인 창은 아직 화면에 없을 수 있다. 글을 받을 준비가 먼저 끝나 이미 드러낸 창도 같다.
    const holdMs = platform === "darwin" ? Math.min(MAC_CHAT_SHOWN_MS, chatShownAt + MAC_CHAT_SHOWN_MS - now()) : 0;
    const finishHold = (): void => {
      const done = chatHoldResolve;
      chatHoldResolve = null;
      if (seq === chatHopSeq && chatOpen && talk.form === "chat") {
        chatAvatarHeld = overlayVisible && !snoozed;
        if (chatHopPhase === "open") armChatHopTimer();
        emitStateChanged();
      }
      done?.();
    };
    if (holdMs > 0) {
      if (chatHoldTimer !== null) clearTimeout(chatHoldTimer);
      if (chatHoldResolve !== null) {
        // 창 표시 전부터 이미 기다리던 약속을 그대로 이어 받는다.
        chatHoldTimer = setTimeout(() => {
          chatHoldTimer = null;
          finishHold();
        }, holdMs);
        return { ok: true };
      }
      return new Promise<{ readonly ok: true }>((resolve) => {
        chatHoldResolve = () => resolve({ ok: true });
        chatHoldTimer = setTimeout(() => {
          chatHoldTimer = null;
          finishHold();
        }, holdMs);
      });
    }
    finishHold();
    return { ok: true };
  };

  /** 창이 드러나기를 기다리던 `drawn`을 마무리한다. */
  const completePendingChatHop = (): void => {
    if (chatDrawnPendingShow !== chatHopSeq || talk.form !== "chat" || chatHopDrawn || chatUndrawn() || !chatWindow?.isVisible()) return;
    void completeChatHopDrawn(chatHopSeq);
  };

  const presentChat = (capture: Promise<void> | null): void => {
    // 앱을 활성화하는 동안에는 그리기가 밀린다. macOS의 숨은 퀵 입력은 투명한 채 먼저 그린 뒤에 활성화해야 일찍 보인다.
    const waitForFrontmostCapture = capture
      ?? (platform === "darwin" && !deps.showChatInactive && talk.form === "quick" && chatWindow && !chatWindow.isVisible() ? whenQuickDrawn() : null);
    chatShowGeneration += 1;
    const showGen = chatShowGeneration;
    chatPresentPending = waitForFrontmostCapture !== null;
    const present = (): void => {
      if (showGen === chatShowGeneration) chatPresentPending = false;
      if (
        showGen !== chatShowGeneration
        || !chatOpen
        || quitting
        || disposed
        || !chatWindow
        || chatWindow.isDestroyed()
      ) {
        return;
      }
      const wasHidden = !chatWindow.isVisible();
      if (wasHidden) chatShownAt = now();
      if (deps.showChatInactive) {
        chatWindow.showInactive();
      } else {
        // 한글 조합이 끊기지 않게 앱을 활성화한 뒤 입력 초점을 준다.
        deps.activateApp?.();
        const asked = platform === "win32" ? chatWindow.getBounds() : null;
        chatWindow.show();
        // Windows는 사람의 입력 없이 연 창에 초점을 주지 않고 뒤에 두기도 한다. 층을 한 번 올렸다 내려 보통 창들의 맨 앞에 둔다.
        if (platform === "win32" && talk.form === "chat") {
          chatWindow.setAlwaysOnTop(true, "floating");
          applyChatLayer();
        }
        // 숨어 있는 동안 새로 붙은 모니터로 옮긴 창을 Windows가 주 모니터에 띄울 때가 있다.
        const shown = asked && chatWindow.getBounds();
        if (asked && shown && (shown.x !== asked.x || shown.y !== asked.y || shown.width !== asked.width || shown.height !== asked.height)) chatWindow.setBounds(asked);
        chatWindow.focus();
      }
      if (quickDrawnPendingShow && talk.form === "quick") showQuick();
      if (waitForFrontmostCapture !== null && wasHidden && talk.form !== "quick" && chatUndrawn()) {
        // 숨은 동안 그린 것은 화면에 올랐다고 볼 수 없다. 뜬 창에서 다시 확인한다.
        chatVeilSeq += 1;
        emitChatTargetChanged();
      }
      completePendingChatHop();
    };
    if (waitForFrontmostCapture !== null) {
      // macOS는 숨은 패널에서도 drawn을 보낸다. 직전 앱의 초점은 그대로 두고,
      // 투명한 패널을 먼저 띄워 새 화면이 처음부터 그 패널에 그려지게 한다.
      if (talk.form === "quick" && chatWindow && !chatWindow.isVisible()) chatWindow.showInactive();
      void waitForFrontmostCapture.finally(present);
    } else present();
  };

  const bindChat = (): void => {
    const created = deps.getChatWindow();
    chatWindow = created;
    chatPassthrough = false;
    applyChatLayer();
    // 파일 선택 등 창에 딸린 시트(macOS)나 부모를 비활성화하는 모달은 외부 전환이 아니다.
    let sheetOpen = false;
    created.on("sheet-begin", () => { sheetOpen = true; });
    created.on("sheet-end", () => { sheetOpen = false; });
    // 끌어 옮긴 창이 카드를 다른 자리에 데려갔다. 누를 수 있는 자리도 따라간다.
    if (platform === "win32") {
      // 커서가 같은 앱의 이 창으로 들어오면 제독 창은 떠난 줄 모른다. macOS는 커서를 직접 읽어 안다.
      let toldAt = 0;
      created.webContents.on("before-mouse-event", (_event, mouse) => {
        const { type } = mouse as { readonly type?: string };
        if ((type !== "mouseMove" && type !== "mouseEnter") || now() - toldAt < 100) return;
        toldAt = now();
        clearOverlayHover();
      });
    } else if (platform === "darwin" && !deps.showChatInactive) {
      // 패널은 글을 끌어 고르면 키 입력만 받고 다른 앱 뒤에 남는다. 눌렀으면 보통 창처럼 앞으로 꺼낸다.
      created.webContents.on("before-mouse-event", (_event, mouse) => {
        if (talk.form !== "chat" || (mouse as { readonly type?: string }).type !== "mouseDown") return;
        deps.activateApp?.();
        created.moveTop?.();
      });
    }
    created.on("moved", () => {
      if (created !== chatWindow) return;
      // 모니터 배치가 바뀌면 macOS가 창을 예전 자리로 되돌린다. 작업 영역은 그대로라 다른 알림이 오지 않는다.
      const { x, y } = created.getBounds();
      if (platform === "darwin" && talk.form === "deck" && (x !== workArea.x || y !== workArea.y)) placeDeck();
      else applyChatHits();
    });
    created.on("blur", () => {
      if (created !== chatWindow || !chatOpen || quitting || disposed || created.isDestroyed()) return;
      // Windows에서 끌다가 다른 앱으로 넘어가면 놓은 것을 화면이 모른다. 여기서 끝낸다.
      if (platform === "win32") settleChatRoom();
      if (nativeDialogGuardDepth > 0 || sheetOpen || created.isEnabled?.() === false) return;
      // 바깥을 눌렀다. 사용자가 선택한 창에 포커스를 남기고, 이전 앱을 다시 활성화하지 않는다.
      runTalk({ type: "outside" });
      chatLeft = talk.form === "chat";
      if (!chatLeft) return;
      if (avatarReturnTimer !== null) clearTimeout(avatarReturnTimer);
      avatarReturnTimer = null;
      waitToLeave();
    });
    created.webContents.on("did-finish-load", () => {
      if (chatWindow !== created || created.isDestroyed()) return;
      // 첫 선택·로드 중 재선택 경합 보완: 부트스트랩 이후 변경된 최신 선택 대상을 즉시 재전달한다.
      emitStateChanged();
      emitChatTargetChanged();
      if (!deps.showChatInactive && !chatPresentPending && chatOpen && !quitting && !disposed && created.isVisible()) {
        created.focus();
      }
    });

    created.webContents.on("render-process-gone", () => {
      if (chatWindow !== created || quitting || disposed) return;
      stopChat();
      resetChatSelection();
      flowOpen = false;
      pendingFlowRequest = null;
      emitChatTargetChanged();
      emitStateChanged();
    });
    created.once("closed", () => {
      if (created !== chatWindow) return;
      chatWindow = null;
      stopChat();
      resetChatSelection();
    });
  };

  const ensureAndShowChatWindow = (waitForFrontmostCapture: Promise<void> | null = null, keepBounds: CompanionBounds | null = null, skipVeil = false): void => {
    if (!sessionActive || quitting || disposed || !chatOpen) return;
    workArea = resolveActiveWorkArea(false);
    const bounds = keepBounds ?? chatBounds();

    if (!chatWindow || chatWindow.isDestroyed()) bindChat();
    if (!chatWindow) return;
    stopFold();
    stopQuickFold();
    // 숨은 창에는 지난번 그림이 남아 있다. 새로 그릴 때까지 비치게 두고, 그동안에도 글은 받는다.
    if (!skipVeil && !deps.showChatInactive && !chatWindow.isVisible() && (talk.form !== "quick" || chatVeilTimer === null)) veilChat(chatWindow);
    else if (platform === "darwin" && !chatWindow.isVisible() && chatVeilTimer === null && deckVeilTimer === null) chatWindow.setOpacity?.(1);
    if (talk.form === "deck") placeDeck();
    else placeCard(bounds, !chatWindow.isVisible());

    // 채팅창이 열리거나 이동할 때 오버레이 호버 이름표 잔상을 즉시 정리한다.
    clearOverlayHover();
    setChatBackgroundThrottling(chatWindow, false);
    presentChat(waitForFrontmostCapture);
    startChatHits();

    // 아직 불러오는 중인 대화 창은 bootstrap + did-finish-load로 최신 대상을 받는다.
    // 카드가 그려졌는지를 먼저 알려야 오버레이가 제독 곁의 말을 일찍 거두지 않는다.
    emitStateChanged();
    emitChatTargetChanged();
  };

  const stopSession = (): void => {
    chatShowGeneration += 1;
    clearPendingSelection();
    previousFrontAppPid = null;
    stopDisplaySubscription();
    stopChat();
    destroyOverlayWindow();
  };

  const captureFrontmostAppNonBlocking = (): void => {
    if (deps.showChatInactive || platform !== "darwin" || !deps.captureFrontmostApp) return;
    try {
      const result = deps.captureFrontmostApp();
      if (typeof result === "number") {
        if (Number.isInteger(result) && result > 0) previousFrontAppPid = result;
        return;
      }
      if (result && typeof (result as Promise<number | null>).then === "function") {
        void (result as Promise<number | null>).then((pid) => {
          if (disposed || quitting) return;
          if (typeof pid === "number" && Number.isInteger(pid) && pid > 0) {
            previousFrontAppPid = pid;
          }
        }).catch(() => undefined);
      }
    } catch {
      // 포커스 선캡처 실패는 오버레이 조작을 막지 않는다.
    }
  };

  // P1: 채팅이 포커스를 받기 전에 직전 전면 외부 앱 PID를 확정한다.
  // 캐시가 신선하거나 이미 호버 중 캡처된 경우 동기(null)로 통과하고, 미스 시에만
  // 짧은 타임아웃 가드된 조회가 끝난 뒤 채팅창을 활성화한다.
  const captureFrontmostBeforeActivate = (): Promise<void> | null => {
    if (deps.showChatInactive || platform !== "darwin" || !deps.captureFrontmostApp || previousFrontAppPid !== null) {
      return null;
    }
    try {
      const result = deps.captureFrontmostApp();
      if (typeof result === "number") {
        if (Number.isInteger(result) && result > 0) previousFrontAppPid = result;
        return null;
      }
      if (result && typeof (result as Promise<number | null>).then === "function") {
        const timeoutMs = Math.max(20, Math.round(deps.frontmostCaptureTimeoutMs ?? FRONTMOST_CAPTURE_GUARD_MS));
        return new Promise<void>((resolve) => {
          let settled = false;
          const done = (): void => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve();
          };
          const timer = setTimeout(done, timeoutMs);
          void (result as Promise<number | null>)
            .then((pid) => {
              if (!disposed && !quitting && typeof pid === "number" && Number.isInteger(pid) && pid > 0) {
                previousFrontAppPid = pid;
              }
            })
            .catch(() => undefined)
            .finally(done);
        });
      }
    } catch {
      // 조회 실패는 채팅 열기를 막지 않는다.
    }
    return null;
  };

  const unregisterGlobalShortcut = (): void => {
    if (registeredShortcutAccelerator !== null && deps.globalShortcut) {
      try {
        deps.globalShortcut.unregister(registeredShortcutAccelerator);
      } catch {
        // 이미 해제된 단축키는 무시한다.
      }
    }
    registeredShortcutAccelerator = null;
  };

  const hasOpenChat = (): boolean =>
    chatOpen && chatWindow !== null && !chatWindow.isDestroyed() && chatWindow.isVisible();

  /** 규칙을 돌리고, 바뀐 만큼만 창을 맞춘다. 무엇이 열리고 닫힐지는 여기서 정하지 않는다. */
  const runTalk = (
    event: AdmiralTalkEvent,
    { connectionId = chatConnectionId ?? resolveAllowedConnectionId(), anchor, holdsFocus = false }: {
      readonly connectionId?: string | null;
      readonly anchor?: CompanionAnchor;
      /** 초점이 아직 채팅 창에 있다. 닫으면서 쓰던 앱으로 돌려준다. */
      readonly holdsFocus?: boolean;
    } = {},
  ): { readonly ok: true } => {
    if (!sessionActive || quitting || disposed) return { ok: true };
    if (event.type === "console") event = { type: "chat" };
    if (talk.form === "chat" && chatWindow && !chatWindow.isDestroyed()) {
      const calls = event.type === "summon" || event.type === "press" || event.type === "toggle-chat";
      // 나와 있는 제독이나 그 곁의 말을 눌렀다. macOS는 누르는 순간 채팅에 초점을 주기도 하므로 초점만 보고 닫지 않는다.
      const called = avatarAway() && (event.type === "words" || (calls && event.type !== "summon"));
      if (called || (calls && !chatWindow.isFocused())) {
        // 채팅은 다른 창 뒤에 있을 수 있고, Windows에서는 최소화할 수도 있다. 닫지 않고 앞으로 꺼낸다.
        presentChat(captureFrontmostBeforeActivate());
        if (chatWindow.isFocused()) comeBack();
        return { ok: true };
      }
    }
    const before = talk;
    const wasOpen = hasOpenChat();
    const movesServer = chatConnectionId !== null && connectionId !== chatConnectionId;
    const step = movesServer ? stepAdmiralTalkElsewhere : stepAdmiralTalk;
    // 나와 있는 제독 곁의 말은 채팅을 닫았을 때와 같은 규칙을 따른다. 채팅은 열린 채다.
    const next = BESIDE_ADMIRAL.has(event.type) && before.form === "chat" && !movesServer && wantsAvatarOut()
      ? besideAdmiral(before, event)
      : step(before, event);
    if (next === before && !movesServer) {
      return { ok: true };
    }
    if (next.form === "away") {
      if (before.form !== "away") {
        closeChatInternal(true, admiralTalkReturnsFocus(event) || holdsFocus, next);
        return { ok: true };
      }
      setTalk(next);
      emitChatTargetChanged();
      return { ok: true };
    }
    // 창 생성/로드 전에 권위 상태를 먼저 갱신해 첫 선택·재선택 부트스트랩 경합을 제거한다.
    const captureWait = !wasOpen && platform === "darwin" ? captureFrontmostBeforeActivate() : null;
    if (next.form === "deck" && before.form !== "deck") deckFrom = wasOpen && before.form === "quick" ? quickBoundsInWorkArea() : null;
    // 다시 펴는 갑판은 내려가던 것을 이어받는다.
    if (deckFoldTimer !== null) endDeckFold();
    const resumingClose = before.form === "away" && next.form === "chat" && chatFoldTimer !== null;
    setTalk(next);
    if (next.form !== "deck") chatPlanning = false;
    if (next.form !== "chat") chatPlaced = null;
    if (next.form !== "quick") {
      quickBubbles = [];
      quickBubbleVisuals = [];
    }
    chatConnectionId = connectionId;
    if (next.form === "chat") lastScreenConnectionId = connectionId;
    if (wasOpen && before.form === next.form && before.selectionNonce === next.selectionNonce) {
      emitChatTargetChanged();
      // 바탕화면의 제독도 새 서버를 따라간다.
      if (movesServer) emitStateChanged();
      return { ok: true };
    }
    // 퀵 입력이 열린 채 채팅으로 넓어져도 연 순간의 제독 곁에 선다.
    if (anchor && !(wasOpen && before.form === "quick")) chatAnchor = { ...anchor };
    // 앞 앱을 알아보느라 아직 뜨지 않은 창도 연 것이다. 그사이 온 소식이 제독의 자리를 지우지 않게 한다.
    else if (!wasOpen && before.form === "away" && !resumingClose) chatAnchor = null;
    if (next.form === "chat" && before.form !== "chat") {
      // 카드만 흐려지던 채팅을 다시 열었으면 제독은 바탕화면에 있다.
      const held = resumingClose && !avatarVacant;
      if (avatarFlight || avatarVacant) resetAvatar();
      if (overlayVisible && !snoozed && !hiddenByWorld && chatAnchor !== null) startOpenChatHop(held || (before.form === "deck" && deckDrawn));
      else endChatHop();
    } else if (next.form !== "chat") {
      endChatHop();
    }
    // 이미 초점을 가진 창이다. 다시 띄우지 않아야 짓던 글자가 끊기지 않는다.
    if (wasOpen && before.form !== next.form && next.form !== "quick" && !movesServer && (before.form !== "chat" || chatWindow?.isFocused() === true || deps.showChatInactive)) {
      if (next.form === "deck") placeDeck();
      else {
        if (before.form === "deck") endDeckFold();
        placeCard(chatBounds(), before.form === "deck");
      }
      emitChatTargetChanged();
      emitStateChanged();
      return { ok: true };
    }
    // 채팅 안에서 서버나 고른 것만 바꿨다. 사람이 옮기거나 키운 창을 제독 옆으로 되돌리지 않는다.
    const keepBounds = wasOpen && (!anchor || avatarAway()) && before.form === "chat" && chatWindow
      ? cardBounds()
      : null;
    if (!keepBounds) chatPlaced = null;
    if (!wasOpen) {
      quickHeight = QUICK_DEFAULT_HEIGHT;
      chatOverflow = NO_CHAT_OVERFLOW;
      quickBubbles = [];
      quickBubbleVisuals = [];
    }
    ensureAndShowChatWindow(captureWait, keepBounds, resumingClose);
    return { ok: true };
  };

  const syncWorldHidden = (): void => {
    // Windows에서는 퀵 입력도 같은 창을 쓴다. 이전 월드가 보낸 가시성으로 제독을 숨기면
    // 채팅으로 넓힐 때 이동이 생략되고 화면과 바탕화면에 제독이 따로 남는다.
    const nextWorldHidden = talk.form !== "quick" && worldReportedVisible && mainWindowVisible && !mainWindowMinimized;
    if (nextWorldHidden === hiddenByWorld) return;
    hiddenByWorld = nextWorldHidden;
    if (hiddenByWorld) {
      clearLiveOverlayAnchor();
      stopOverlayPointerSync();
      stopFullScreenMonitor(false);
      if (overlayWindow && !overlayWindow.isDestroyed()) {
        try {
          overlayWindow.setIgnoreMouseEvents(true, { forward: true });
        } catch {
          // 무시
        }
        try {
          overlayWindow.hide();
        } catch {
          // 무시
        }
      }
      overlayVisible = false;
      overlayPassthrough = true;
      clearOverlayHover();
      emitStateChanged();
      return;
    }
    if (sessionActive && !snoozed && !powerPaused && !quitting && !disposed) {
      ensureOverlayWindow();
    }
    emitStateChanged();
  };

  const startSession = (): void => {
    if (disposed || quitting || sessionActive) return;
    sessionActive = true;
    ensureDisplaySubscription();
    if (!snoozed && !hiddenByWorld && !powerPaused) {
      try {
        ensureOverlayWindow();
      } catch (error) {
        deps.log?.('companion overlay unavailable: ' + String(error));
      }
    }
    emitStateChanged();
  };

  const summonChatInternal = (openMode?: "plan"): { readonly ok: true } => {
    if (!enabled || quitting || disposed) return { ok: true };
    // 이미 떠 있으면 제독의 자리를 다시 물을 것이 없다. 최소화한 채팅도 여기서 꺼낸다.
    if (hasOpenChat() || talk.form === "chat") return runTalk(openMode ? { type: "chat", mode: openMode } : { type: "summon" });
    if (platform === "darwin") {
      captureFrontmostAppNonBlocking();
    }
    if (!sessionActive) {
      startSession();
    }
    // 제독을 숨겨 두었거나 월드가 떠 있어 오버레이가 없으면 아바타를 드러내지 않고 창만 띄운다.
    if (snoozed || hiddenByWorld || !overlayVisible) {
      clearPendingSelection();
      return runTalk(openMode ? { type: "chat", mode: openMode } : { type: "summon" });
    }
    clearPendingSelection();
    const request = openMode ? { openMode } : {};
    if (overlayLoaded) deps.getBridge()?.emit("companion.summonRequested", request);
    else pendingSummonOnOverlayLoad = request;
    // 오버레이가 제독의 자리를 알려 주지 못해도 단축키는 홈 제독 채팅을 연다.
    // 실제로 그려진 마지막 자리가 있으면 그 자리에서 뛰고, 없으면 이동 없이 연다.
    summonFallbackTimer = setTimeout(() => {
      summonFallbackTimer = null;
      if (!sessionActive || quitting || disposed || chatOpen) return;
      pendingSummonOnOverlayLoad = null;
      const anchor = visibleOverlayAnchor();
      runTalk(openMode ? { type: "chat", mode: openMode } : { type: "summon" }, anchor ? { anchor } : {});
    }, SUMMON_FALLBACK_TIMEOUT_MS);
    return { ok: true };
  };

  const syncGlobalShortcut = (): void => {
    const shouldRegister = enabled && shortcutEnabled && !quitting && !disposed && deps.globalShortcut !== undefined;
    if (!shouldRegister) {
      unregisterGlobalShortcut();
      shortcutStatus = "disabled";
      return;
    }
    if (registeredShortcutAccelerator === shortcutAccelerator && shortcutStatus === "registered") {
      return;
    }
    unregisterGlobalShortcut();
    try {
      const ok = deps.globalShortcut!.register(shortcutAccelerator, () => {
        summonChatInternal();
      });
      if (ok) {
        registeredShortcutAccelerator = shortcutAccelerator;
        shortcutStatus = "registered";
      } else {
        registeredShortcutAccelerator = null;
        shortcutStatus = "conflict";
        deps.log?.(`companion globalShortcut conflict accelerator=${shortcutAccelerator}`);
      }
    } catch (error) {
      registeredShortcutAccelerator = null;
      shortcutStatus = "conflict";
      deps.log?.(`companion globalShortcut register failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  // 초기 기동 시 이미 컴패니언이 켜져 있으면 전역 단축키를 동기화한다.
  syncGlobalShortcut();

  return {
    isEnabled(): boolean {
      return enabled;
    },

    isAlive(): boolean {
      return sessionActive && !quitting && !disposed;
    },

    start(): void {
      startSession();
    },

    getState(): CompanionStateSnapshot {
      return currentState();
    },

    getShortcut(): CompanionShortcutState {
      return currentShortcutState();
    },

    getPreferences(): CompanionBehaviorPreferences {
      return effectivePreferences();
    },

    setPreferences(patch: CompanionBehaviorPreferencesPatch): CompanionStateSnapshot {
      const prevEffective = effectivePreferences();
      const prevBatteryStillActive = isBatteryStillActive();
      const next = normalizeCompanionBehaviorPreferences({ ...behaviorPreferences, ...patch }, behaviorPreferences);
      const changed =
        next.actorSize !== behaviorPreferences.actorSize
        || next.motionMode !== behaviorPreferences.motionMode
        || next.hideOnFullScreen !== behaviorPreferences.hideOnFullScreen
        || next.stillOnBattery !== behaviorPreferences.stillOnBattery;

      // P2: 배터리 절전 강제 중 사용자가 직접 차분하게/활발하게를 선택하면 일시 예외를 활성화하고,
      // 가만히를 직접 선택하거나 stillOnBattery 옵션을 변경하면 일시 예외를 해제한다.
      let nextBatteryStillOverride = batteryStillOverride;
      if (patch.motionMode === "still" || patch.stillOnBattery !== undefined) {
        nextBatteryStillOverride = false;
      } else if ((patch.motionMode === "calm" || patch.motionMode === "lively") && onBattery && next.stillOnBattery) {
        nextBatteryStillOverride = true;
      }

      const hideOnFullScreenChanged = next.hideOnFullScreen !== behaviorPreferences.hideOnFullScreen;
      const overrideChanged = nextBatteryStillOverride !== batteryStillOverride;
      if (!changed && !overrideChanged) return currentState();

      behaviorPreferences = next;
      batteryStillOverride = nextBatteryStillOverride;
      if (changed) {
        savePrefs();
      }
      if (hideOnFullScreenChanged) {
        syncFullScreenMonitor();
      }
      const nextEffective = effectivePreferences();
      const nextBatteryStillActive = isBatteryStillActive();
      if (
        changed
        || prevEffective.motionMode !== nextEffective.motionMode
        || prevBatteryStillActive !== nextBatteryStillActive
      ) {
        deps.getBridge()?.emit("companion.preferencesChanged", {
          preferences: nextEffective,
          batteryStillActive: nextBatteryStillActive,
        });
        emitStateChanged();
      }
      return currentState();
    },

    getOverlayBootstrapData(): CompanionOverlayBootstrapData {
      const visible = enabled && !snoozed && !hiddenByWorld && !quitting && !disposed && (overlayVisible || (overlayWindow !== null && !overlayWindow.isDestroyed()));
      return {
        schemaVersion: 1,
        document: "companion-overlay",
        platform,
        locale,
        theme,
        enabled,
        overlayVisible: visible,
        snoozed,
        paused: powerPaused,
        mainWindowVisible,
        homeConnectionId,
        serverConnectionId: serverConnectionId(),
        connections,
        displays: listDisplaysInternal(),
        workArea,
        chatOpen,
        chatPlanning: chatPlanning && deckDrawn,
        chatAvatarHeld,
        chatInFront: isChatInFront(),
        talk,
        ...(position ? { position } : {}),
        preferences: effectivePreferences(),
        batteryStillActive: isBatteryStillActive(),
        shortcut: currentShortcutState(),
      };
    },

    getChatTarget: currentChatTarget,

    getInitialBounds(): CompanionBounds {
      return chatRoomBounds(clipBounds(roomAround(chatBounds()), workArea), workArea);
    },

    prepareScreen(): void {
      if (!chatWindow || chatWindow.isDestroyed()) bindChat();
      if (chatOpen) return;
      setTalk(stepAdmiralTalk(talk, { type: "chat" }));
      chatConnectionId = resolveAllowedConnectionId(lastScreenConnectionId) ?? resolveAllowedConnectionId();
      lastScreenConnectionId = chatConnectionId;
      placeCard(chatBounds(), true);
      startChatHits();
      emitChatTargetChanged();
      emitStateChanged();
    },

    revealScreen(): void {
      if (chatOpen && talk.form !== "quick") {
        // 트레이는 앱을 활성화하지 않는다. 다른 앱 뒤에 있는 채팅을 앞으로 꺼낸다.
        if (talk.form === "chat" && !chatWindow?.isFocused()) presentChat(captureFrontmostBeforeActivate());
        return;
      }
      const connectionId = resolveAllowedConnectionId(lastScreenConnectionId) ?? resolveAllowedConnectionId();
      const anchor = !hasOpenChat() ? visibleOverlayAnchor() : undefined;
      clearPendingSelection();
      runTalk({ type: "chat" }, { connectionId, ...(anchor ? { anchor } : {}) });
    },

    closeScreen(): boolean {
      if (!chatOpen || quitting || disposed) return false;
      closeChatInternal();
      return true;
    },

    setEnabled(_nextEnabled: boolean): CompanionStateSnapshot {
      // 컴패니언은 상시 동작한다. 옛 설정의 켜기·끄기 호출은 상태를 바꾸지 않는다.
      return currentState();
    },

    toggleEnabled(): CompanionStateSnapshot {
      return currentState();
    },

    setSnoozed(nextSnoozed: boolean): CompanionStateSnapshot {
      const normalized = nextSnoozed === true;
      if (!enabled || quitting || disposed) {
        return currentState();
      }
      if (snoozed === normalized) return currentState();
      snoozed = normalized;
      savePrefs();
      if (snoozed) {
        clearLiveOverlayAnchor();
        if (talk.form === "quick") closeChatInternal(true, true);
        stopOverlayPointerSync();
        stopFullScreenMonitor(false);
        if (overlayWindow && !overlayWindow.isDestroyed()) {
          try {
            overlayWindow.setIgnoreMouseEvents(true, { forward: true });
          } catch {
            // 무시
          }
          try {
            overlayWindow.hide();
          } catch {
            // 무시
          }
        }
        overlayVisible = false;
        overlayPassthrough = true;
        emitChatTargetChanged();
        emitStateChanged();
      } else {
        if (!sessionActive) startSession();
        else if (!hiddenByWorld && !powerPaused) {
          ensureOverlayWindow();
        }
        emitStateChanged();
      }
      return currentState();
    },

    toggleSnoozed(): CompanionStateSnapshot {
      if (!enabled || quitting || disposed) return currentState();
      if (!snoozed) {
        return this.setSnoozed(true);
      }
      return this.setSnoozed(false);
    },

    resetPosition(): { readonly ok: true } {
      if (quitting || disposed) return { ok: true };
      position = undefined;
      clearLiveOverlayAnchor();
      savePrefs();
      if (enabled && sessionActive) deps.getBridge()?.emit("companion.positionReset", {});
      return { ok: true };
    },

    setShortcut(input: CompanionSetShortcutInput): CompanionStateSnapshot {
      let changed = false;
      if (typeof input.enabled === "boolean" && shortcutEnabled !== input.enabled) {
        shortcutEnabled = input.enabled;
        changed = true;
      }
      if (typeof input.accelerator === "string") {
        const trimmed = input.accelerator.trim();
        if (isValidCompanionShortcutAccelerator(trimmed) && shortcutAccelerator !== trimmed) {
          shortcutAccelerator = trimmed;
          changed = true;
        }
      }
      if (changed) {
        savePrefs();
        syncGlobalShortcut();
        emitStateChanged();
      }
      return currentState();
    },

    summonChat(): { readonly ok: true } {
      return summonChatInternal();
    },

    openPlanning(): { readonly ok: true } {
      return summonChatInternal("plan");
    },

    openChat(input: CompanionOpenChatInput = {}): { readonly ok: boolean } {
      if (quitting || disposed) return { ok: false };
      if (!sessionActive) startSession();
      const connectionId = input.connectionId !== undefined
        ? resolveAllowedConnectionId(input.connectionId)
        : resolveAllowedConnectionId();
      if (input.connectionId !== undefined && connectionId === null) {
        deps.log?.(`companion openChat rejected disallowed connectionId=${input.connectionId}`);
        return { ok: false };
      }
      clearPendingSelection();
      const event: AdmiralTalkEvent = input.openMode === "deck"
        ? { type: "planning", on: true }
        : input.notice
          ? { type: "chat", notice: input.notice }
          : input.openMode === "plan" || input.openMode === "ask" || input.openMode === "chat"
            ? { type: "chat", mode: input.openMode }
            : { type: "chat" };
      const anchor = !hasOpenChat() ? visibleOverlayAnchor() : undefined;
      runTalk(event, { connectionId, ...(anchor ? { anchor } : {}) });
      return { ok: true };
    },

    openFlow(input: CompanionOpenFlowInput = {}): { readonly ok: boolean } {
      if (quitting || disposed) return { ok: false };
      if (!sessionActive) startSession();
      const connectionId = input.connectionId !== undefined
        ? resolveAllowedConnectionId(input.connectionId)
        : resolveAllowedConnectionId();
      if (input.connectionId !== undefined && connectionId === null) {
        deps.log?.(`companion openFlow rejected disallowed connectionId=${input.connectionId}`);
        return { ok: false };
      }
      if (hiddenByWorld) {
        // 더 월드에서 플로우를 열면 월드가 내려가는 중이다. IPC 순서 경합으로 바로 닫히지 않게 먼저 푼다.
        worldReportedVisible = false;
        worldReportedActive = false;
        syncWorldHidden();
      }
      clearPendingSelection();
      const wasChatOpen = talk.form === "chat" && (connectionId === null || chatConnectionId === connectionId);
      flowRequestNonce += 1;
      pendingFlowRequest = {
        nonce: flowRequestNonce,
        action: "open",
        ...(connectionId !== null ? { connectionId } : {}),
        ...(input.commodoreId !== undefined ? { commodoreId: input.commodoreId } : {}),
        ...(input.searchQuery !== undefined ? { searchQuery: input.searchQuery } : {}),
        ...(input.clearCommodoreFilter !== undefined ? { clearCommodoreFilter: input.clearCommodoreFilter } : {}),
        ...(input.whole !== undefined ? { whole: input.whole } : {}),
        direct: wasChatOpen ? false : (input.direct ?? true),
      };
      flowOpen = true;
      const anchor = !hasOpenChat() ? visibleOverlayAnchor() : undefined;
      runTalk({ type: "flow" }, { connectionId, ...(anchor ? { anchor } : {}) });
      return { ok: true };
    },

    closeFlow(): { readonly ok: true } {
      if (!chatOpen || quitting || disposed) return { ok: true };
      flowRequestNonce += 1;
      pendingFlowRequest = { nonce: flowRequestNonce, action: "leave" };
      emitChatTargetChanged();
      return { ok: true };
    },

    reportFlowOpen(open: boolean): { readonly ok: true } {
      const normalized = open === true;
      if (flowOpen === normalized) return { ok: true };
      flowOpen = normalized;
      emitStateChanged();
      return { ok: true };
    },

    setWorldVisible(visible: boolean, active?: boolean): { readonly ok: true } {
      const nextVisible = visible === true;
      const nextActive = typeof active === "boolean" ? active : nextVisible;
      if (worldReportedVisible === nextVisible && worldReportedActive === nextActive) return { ok: true };
      worldReportedVisible = nextVisible;
      worldReportedActive = nextActive;
      syncWorldHidden();
      return { ok: true };
    },

    enter() {
      if (!disposed && !quitting) {
        if (!sessionActive) startSession();
        else if (!snoozed && !hiddenByWorld && !overlayVisible) {
          ensureOverlayWindow();
          emitStateChanged();
        }
      }
      return { ok: true };
    },

    setPointerPassthrough(passthrough: boolean, shape?: CompanionPointerInput["shape"]): { readonly ok: true } {
      if (!sessionActive || quitting || disposed) {
        applyOverlayPassthrough(true, true);
        return { ok: true };
      }
      if (platform === "win32" && shape && overlayWindow?.setShape && !overlayWindow.isDestroyed()) {
        // 포인터를 붙들고 끄는 동안은 창 경계가 한 프레임 늦어 몸이 잘리지 않게 한다.
        // setShape([])는 창 전체다. 그릴 것이 없을 때는 모양을 풀지 않고 입력만 끈다.
        const hasShape = shape.length > 0;
        overlayShape = shape;
        if (avatarFlight) {
          overlayHasShape = hasShape;
          return { ok: true };
        }
        if (hasShape) overlayWindow.setShape(shape === "drag" ? [] : shape);
        if (hasShape !== overlayHasShape) {
          overlayHasShape = hasShape;
          overlayWindow.setIgnoreMouseEvents(!hasShape);
        }
      }
      const becomingInteractive = passthrough !== true && overlayPassthrough === true;
      if (becomingInteractive && platform === "darwin" && !chatOpen) {
        // P1(고칠 것 6): 호버 진입 시 메인 스레드를 블로킹하지 않고 비동기·캐시 방식으로 전면 외부 앱 PID를 갱신한다.
        captureFrontmostAppNonBlocking();
      }
      applyOverlayPassthrough(passthrough === true);
      return { ok: true };
    },

    talk({ event, connectionId: requested, anchor }: CompanionTalkInput): { readonly ok: true } {
      const connectionId = requested === undefined ? undefined : resolveAllowedConnectionId(requested);
      if (connectionId === null) {
        deps.log?.(`companion talk rejected disallowed connectionId=${requested}`);
        return { ok: true };
      }
      clearPendingSelection();
      if (anchor && overlayVisible && !snoozed && !hiddenByWorld && !hiddenByFullScreen && !powerPaused) {
        liveOverlayAnchor = { ...anchor };
      }
      return runTalk(event, {
        ...(connectionId !== undefined ? { connectionId } : {}),
        ...(anchor ? { anchor } : {}),
        // 창이 스스로 바깥이라고 알렸다. 카드 둘레의 그림자를 눌러 초점이 옮겨 가지 않았다.
        holdsFocus: event.type === "outside",
      });
    },

    setQuickSize({ height, drawn, bubbles, bubbleVisuals, ...overflow }: CompanionQuickSizeInput): { readonly ok: true } {
      if (talk.form !== "quick") return { ok: true };
      chatOverflow = overflow;
      const nextBubbles = bubbles ?? [];
      const nextVisuals = bubbleVisuals ?? [];
      const sameRects = (a: readonly CompanionBounds[], b: readonly CompanionBounds[]): boolean =>
        a.length === b.length && a.every((r, i) => {
          const prev = b[i]!;
          return r.x === prev.x && r.y === prev.y && r.width === prev.width && r.height === prev.height;
        });
      const bubblesChanged = !sameRects(nextBubbles, quickBubbles);
      const visualsChanged = !sameRects(nextVisuals, quickBubbleVisuals);
      quickBubbles = nextBubbles;
      quickBubbleVisuals = nextVisuals;
      const first = !quickMeasured && height > 0;
      if (first || (height > 0 && height !== quickHeight)) {
        quickMeasured = true;
        quickHeight = height;
        // 보이기 전에 높이가 바뀌었으면 그 높이로 그려질 때까지 다시 기다린다.
        if (quickStage === "waiting") cancelQuickShow();
        placeCard(quickBounds());
        if (platform === "win32") startChatHits();
        emitChatTargetChanged();
      } else if (bubblesChanged) {
        if (platform === "win32") startChatHits();
        else applyChatHits();
        emitChatTargetChanged();
      } else if (visualsChanged) {
        applyChatHits();
      } else applyChatHits();
      if (drawn && quickStage === "waiting" && !quickDrawnPendingShow && quickShownTimer === null) {
        quickShownTimer = setTimeout(showQuick, DRAWN_MS / 2);
      }
      return { ok: true };
    },

    resizeChat({ edge, dx, dy, phase }: CompanionResizeChatInput): { readonly ok: true } {
      if (beforeSystemLayout || talk.form !== "chat" || !chatWindow || chatWindow.isDestroyed()) return { ok: true };
      if (phase === "start") {
        // 크게 펼친 카드의 변을 끌면 그때부터는 사람이 고른 크기다.
        chatHome = null;
        if (workAreaHome !== null) {
          workAreaHome = null;
          applyChatLayer();
        }
        resizeStart = cardBounds();
        roomHeld = platform === "win32";
        applyChatHits();
        return { ok: true };
      }
      if (resizeStart === null) return { ok: true };
      const next = resizeCompanionBounds(resizeStart, edge, dx, dy, workAreaAround(resizeStart));
      if (phase === "end") {
        finishChatResize(next);
        return { ok: true };
      }
      placeCard(next);
      emitChatTargetChanged();
      return { ok: true };
    },

    enlargeChat({ on }: CompanionEnlargeChatInput): { readonly ok: true } {
      if (beforeSystemLayout || workAreaHome || talk.form !== "chat" || !chatWindow || chatWindow.isDestroyed() || on === (chatHome !== null)) return { ok: true };
      const card = cardBounds();
      const next = on ? enlargeCompanionBounds(workAreaAround(card), card) : chatHome;
      if (!next) return { ok: true };
      chatHome = on ? card : null;
      endChatShrink();
      if (!on) {
        chatShrinkFrom = cardInRoom;
        chatShrinkTimer = setTimeout(() => {
          endChatShrink();
          if (talk.form === "chat") {
            placeCard(cardBounds());
            emitChatTargetChanged();
          }
        }, CHAT_SHRINK_MS);
      }
      placeCard(next);
      emitChatTargetChanged();
      return { ok: true };
    },

    moveChat({ x, y, phase, dragging }: CompanionMoveChatInput): { readonly ok: true } {
      if (beforeSystemLayout || talk.form !== "chat" || !chatWindow || chatWindow.isDestroyed()) return { ok: true };
      if (workAreaHome) return { ok: true };
      const cur = cardBounds();
      if (phase === "start") {
        moveStart = cur;
        // 끌기 시작 시 문서의 원점을 활성 작업 영역 기준으로 환산한다.
        const origin = chatWindow.getBounds();
        moveOffset = { x: origin.x + (viewport?.x ?? 0) - workArea.x, y: origin.y + (viewport?.y ?? 0) - workArea.y };
        moveHome = chatHome;
        applyChatHits();
        return { ok: true };
      }
      let crossed = false;
      if (dragging) {
        const displays = deps.displays.getAllDisplays?.() ?? [];
        const fromDisplay = displays.find((display) => display.id === activeDisplayId)?.bounds;
        const cursor = deps.displays.getCursorScreenPoint?.();
        if (fromDisplay && cursor && !isPointInBounds(cursor.x, cursor.y, fromDisplay)) {
          const target = displays.find((display) => display.id !== activeDisplayId && display.bounds && isPointInBounds(cursor.x, cursor.y, display.bounds));
          if (target) {
            crossed = true;
            const oldArea = workArea;
            crossToDisplay(target);
            if (chatAnchor) chatAnchor = scaleAnchorToWorkArea(chatAnchor, oldArea, workArea);
          }
        }
      }
      // 넘어간 모니터가 작으면 거기에 맞춘다. 넘치면 오른쪽 단추와 아래쪽이 화면 밖에 놓인다.
      // 줄어든 크기는 사람이 고른 것이 아니라서 저장하지 않는다. 넓은 모니터로 돌아오면 고른 크기로 선다.
      const size = crossed && chatHome === null ? preferredSize : cur;
      const width = Math.min(size.width, workArea.width);
      const height = Math.min(size.height, workArea.height);
      const nextX = Math.max(workArea.x, Math.min(workArea.x + Math.max(0, workArea.width - width), workArea.x + x + moveOffset.x));
      const nextY = Math.max(workArea.y, Math.min(workArea.y + Math.max(0, workArea.height - height), workArea.y + y + moveOffset.y));
      // 크게 펼친 카드는 돌아갈 자리도 함께 옮긴다. 사람이 놓은 자리는 돌아갈 자리다.
      if (chatHome !== null && moveHome !== null && moveStart !== null) chatHome = carryCompanionHome(workArea, moveHome, moveStart, { x: nextX, y: nextY });
      const placed = chatHome ?? { x: nextX, y: nextY };
      chatPlaced = { x: placed.x, y: placed.y };
      if (phase === "end") {
        if (pinnedDisplayId !== prefs.displayId) savePrefs();
        moveStart = null;
        moveHome = null;
      }
      placeCard({ x: nextX, y: nextY, width, height }, crossed);
      emitChatTargetChanged();
      return { ok: true };
    },

    chatHop({ phase, seq }: CompanionChatHopInput): { readonly ok: true } | Promise<{ readonly ok: true }> {
      if (seq !== chatHopSeq) return { ok: true };
      const chatVisible = chatWindow !== null && !chatWindow.isDestroyed() && chatWindow.isVisible();
      if (phase === "leaving") {
        if (standTimer === null) return { ok: true };
        return new Promise<{ readonly ok: true }>((resolve) => { standResolves.push(() => resolve({ ok: true })); });
      }
      if (phase === "drawn") {
        if (talk.form === "chat" && !chatHopDrawn) {
          if (chatVisible && !chatUndrawn()) return completeChatHopDrawn(seq);
          if ((chatPresentPending || chatVisible) && chatOpen && chatWindow !== null && !chatWindow.isDestroyed()) {
            // 창이 아직 뜨지 않았거나 가려져 있다. 창이 드러난 뒤 바탕화면 제독을 내릴 때까지 비행을 보류한다.
            if (chatHoldResolve !== null) {
              const prev = chatHoldResolve;
              chatHoldResolve = null;
              prev();
            }
            chatDrawnPendingShow = seq;
            return new Promise<{ readonly ok: true }>((resolve) => {
              chatHoldResolve = () => resolve({ ok: true });
            });
          }
        }
        return { ok: true };
      }
      if (phase === "landed") {
        if (chatHopTimer !== null) clearTimeout(chatHopTimer);
        chatHopTimer = null;
        if (chatHopPhase === "open") {
          if (chatVisible && chatVeilTimer !== null) allowUntypedChat();
          chatHopPhase = "idle";
          chatHopDrawn = chatVisible;
          if (chatHoldTimer === null) {
            chatAvatarHeld = chatVisible && talk.form === "chat" && overlayVisible && !snoozed;
          }
          if (platform === "win32") stopChatHits();
          placeCard(cardBounds());
          emitChatTargetChanged();
          emitStateChanged();
        }
        return { ok: true };
      }
      finishChatClose(true);
      return { ok: true };
    },

    chatSeat({ seq, spot, shown }: CompanionChatSeatInput): { readonly ok: true } {
      if (seq !== avatarSeq) return { ok: true };
      if (shown) {
        if (avatarAsk === null && !avatarVacant && avatarAway()) settleAvatarIn();
        return { ok: true };
      }
      const way = avatarAsk;
      if (way === null) return { ok: true };
      const seat = spot ? seatInWorkArea(spot) : null;
      if (avatarFlight) {
        // 돌아가는 동안 카드를 옮기거나 플로우를 여닫으면 새 자리로 간다.
        if (seat && way === "in") {
          setAvatarFlight({ ...avatarFlight, seat });
          emitStateChanged();
        }
        return { ok: true };
      }
      if (!seat || !overlayVisible) {
        if (way === "out") arriveAvatarOut();
        else arriveAvatarIn();
        return { ok: true };
      }
      if (way === "out") avatarAsk = null;
      avatarOut = false;
      setAvatarFlight({ seq, way, seat });
      limitAvatar(way === "out" ? arriveAvatarOut : arriveAvatarIn, AVATAR_FLIGHT_LIMIT_MS);
      emitStateChanged();
      return { ok: true };
    },

    avatarFlight({ seq, phase }: CompanionAvatarFlightInput): { readonly ok: true } {
      if (!avatarFlight || avatarFlight.seq !== seq) return { ok: true };
      if (phase === "drawn") {
        if (avatarFlight.way === "out" && talk.form === "chat" && !avatarVacant) {
          avatarVacant = true;
          emitChatTargetChanged();
        }
        return { ok: true };
      }
      if (avatarFlight.way === "out") arriveAvatarOut();
      else if (avatarAsk === "in") arriveAvatarIn();
      return { ok: true };
    },

    setDeck({ rects, moving, anchor, dragging, drawn, gone }: CompanionDeckInput): { readonly ok: true } {
      if (gone) {
        finishDeckFold(true);
        return { ok: true };
      }
      if (talk.form !== "deck") return { ok: true };
      deckRects = rects;
      deckMoving = moving;
      if (drawn && !deckDrawn) {
        deckDrawn = true;
        emitStateChanged();
      }
      if (!anchor) {
        // 옮겨 간 자리에 그린 뒤에 온 첫 소식이다. 그 그림이 화면에 오르면 보인다.
        if (deckVeilTimer !== null) {
          clearTimeout(deckVeilTimer);
          deckVeilTimer = setTimeout(unveilDeck, DRAWN_MS / 2);
        }
        applyChatHits();
        return { ok: true };
      }
      const crossed = carryDeck(anchor);
      if (dragging && !crossed) return { ok: true };
      chatAnchor = crossed ?? { ...anchor };
      deckFrom = null;
      deckPlaced = !dragging;
      if (crossed) {
        // 옮긴 직후 한 장은 옛 자리로 그린 그림이다.
        chatWindow?.setOpacity?.(0);
        if (deckVeilTimer !== null) clearTimeout(deckVeilTimer);
        deckVeilTimer = setTimeout(unveilDeck, DISPLAY_DRAWN_TIMEOUT_MS);
      }
      placeDeck();
      emitChatTargetChanged();
      return { ok: true };
    },

    wordsShown(): { readonly ok: true } {
      finishFold();
      return { ok: true };
    },

    pointerPressed(): { readonly pressed: boolean } {
      return { pressed: deps.isPointerPressed?.() === true };
    },

    async pickImages(): Promise<CompanionPickedImages> {
      if (!deps.pickImages || !chatOpen) return { files: [] };
      const picked = await this.withNativeDialogFocusGuard(deps.pickImages);
      // 고르는 창이 가져간 초점을 쓰던 입력창에 돌려준다.
      if (chatOpen && chatWindow && !chatWindow.isDestroyed()) {
        chatWindow.show();
        chatWindow.focus();
      }
      return picked;
    },

    chatReady({ drawn }: CompanionChatReadyInput = {}): { readonly ok: true } {
      // 퀵 입력은 카드가 제자리에 선 뒤에 보인다.
      if (talk.form === "quick") return { ok: true };
      if (drawn === undefined) {
        const veil = chatVeilTimer;
        setTimeout(() => { if (veil !== null && veil === chatVeilTimer) allowUntypedChat(); }, DRAWN_MS);
      } else if (drawn === chatVeilSeq && chatVeilTimer !== null && chatWindow && !chatWindow.isDestroyed() && chatWindow.isVisible()) {
        chatVeilDrawn = true;
        completePendingChatHop();
        unveilChat();
      }
      return { ok: true };
    },

    savePosition({ anchor, ...next }: CompanionDropInput): { readonly ok: true } {
      position = next;
      if (anchor && overlayVisible && !snoozed && !hiddenByWorld && !hiddenByFullScreen && !powerPaused) {
        liveOverlayAnchor = { ...anchor };
      }
      // 사람이 놓은 모니터가 메뉴에서 고른 것보다 나중이다. 다시 켜도 그 모니터에 선다.
      if (activeDisplayId !== undefined && (deps.displays.getAllDisplays?.().length ?? 0) > 1) pinnedDisplayId = activeDisplayId;
      savePrefs();
      if (anchor && deckPlaced && talk.form === "deck") {
        // 갑판을 놓은 자리가 화면 끝이면 제독은 조금 안쪽에 선다. 갑판에서 돌아갈 자리도 거기다.
        deckPlaced = false;
        chatAnchor = anchor;
        emitChatTargetChanged();
      }
      if (!crossedDisplay) return { ok: true };
      crossedDisplay = false;
      if (anchor && chatOpen && talk.form !== "deck" && !beforeSystemLayout) {
        chatAnchor = anchor;
        chatHome = null;
        chatPlaced = null;
        if (workAreaHome !== null) {
          workAreaHome = null;
          applyChatLayer();
        }
        placeCard(chatBounds(), true);
        emitChatTargetChanged();
      }
      // 끄는 동안 창을 숨기면 손에서 놓친다. 넘어간 모니터의 전체 화면은 놓은 뒤에 본다.
      if (platform === "darwin") syncFullScreenMonitor();
      return { ok: true };
    },

    dragToDisplay(displayId: number): { readonly ok: true } {
      if (!sessionActive || quitting || disposed || !overlayWindow || overlayWindow.isDestroyed()) return { ok: true };
      const target = deps.displays.getAllDisplays?.().find((display) => display.id === displayId);
      if (!target || target.id === activeDisplayId) return { ok: true };
      crossToDisplay(target);
      return { ok: true };
    },

    stood(nonce: number): { readonly ok: true } {
      if (nonce >= standNonce) finishStand();
      return { ok: true };
    },

    displayDrawn(): { readonly ok: true } {
      unveilOverlay();
      return { ok: true };
    },

    reportAnchor(anchor: CompanionAnchor | null): { readonly ok: true } {
      if (!overlayVisible || snoozed || hiddenByWorld || hiddenByFullScreen || powerPaused || quitting || disposed) {
        liveOverlayAnchor = null;
        return { ok: true };
      }
      liveOverlayAnchor = anchor ? { ...anchor } : null;
      return { ok: true };
    },

    listDisplays(): readonly CompanionDisplayDescriptor[] {
      return listDisplaysInternal();
    },

    selectDisplay(displayId: number): { readonly ok: true } {
      const allDisplays = deps.displays.getAllDisplays?.() ?? [];
      const matched = allDisplays.find((d) => d.id === displayId);
      if (!matched) return { ok: true };
      if (matched.id !== activeDisplayId) {
        chatPlaced = null;
        clearLiveOverlayAnchor();
      }
      pinnedDisplayId = matched.id;
      activeDisplayId = matched.id;
      savePrefs();
      handleDisplayMetricsChanged();
      return { ok: true };
    },

    async openMainWindow(input?: CompanionOpenMainWindowInput) {
      const hasTarget = input?.connectionId !== undefined
        || input?.commodoreId !== undefined
        || input?.objectiveId !== undefined
        || input?.surface !== undefined
        || input?.askId !== undefined;
      if (!hasTarget) {
        // 대상이나 화면을 지정하지 않았으면 마지막에 보던 서버와 화면 그대로 메인 창만 앞으로 꺼낸다.
        previousFrontAppPid = null;
        void Promise.resolve(deps.showMainWindow()).catch((error: unknown) => {
          deps.log?.(`companion openMainWindow failed: ${error instanceof Error ? error.message : String(error)}`);
        });
        return { ok: true };
      }
      const targetConnectionId = input?.connectionId !== undefined
        ? resolveAllowedConnectionId(input.connectionId)
        : (chatConnectionId ?? serverConnectionId());
      if (input?.connectionId !== undefined && targetConnectionId === null) {
        deps.log?.(`companion openMainWindow rejected disallowed connectionId=${input.connectionId}`);
        return { ok: true };
      }
      // 메인 콘솔 창을 열 때는 이전 외부 앱 복원 대기를 비워 새 메인 창 포커스를 뺏기지 않게 한다.
      previousFrontAppPid = null;
      const passConnectionId =
        targetConnectionId !== null
        && (input?.connectionId !== undefined || (chatConnectionId !== null && chatConnectionId !== homeConnectionId));
      const screen = input?.surface !== undefined
        ? {
            surface: input.surface,
            ...(input.section !== undefined ? { section: input.section } : {}),
            ...(input.taskforceId !== undefined ? { taskforceId: input.taskforceId } : {}),
          }
        : undefined;
      if (input?.askId) {
        if (!targetConnectionId || targetConnectionId !== chatConnectionId || !chatOpen) return { ok: true };
      }
      const showCall = input?.askId && targetConnectionId
        ? deps.showMainWindow(input.commodoreId, undefined, targetConnectionId, undefined, input.askId)
        : screen
        ? deps.showMainWindow(input?.commodoreId, input?.objectiveId, passConnectionId ? targetConnectionId : undefined, screen)
        : passConnectionId
        ? deps.showMainWindow(input?.commodoreId, input?.objectiveId, targetConnectionId)
        : input?.objectiveId !== undefined
          ? deps.showMainWindow(input.commodoreId, input.objectiveId)
          : deps.showMainWindow(input?.commodoreId);
      void Promise.resolve(showCall).catch((error: unknown) => {
        deps.log?.(`companion openMainWindow failed: ${error instanceof Error ? error.message : String(error)}`);
      });
      return { ok: true };
    },

    setMainWindowVisible(visible: boolean): void {
      const next = visible === true;
      if (mainWindowVisible === next) return;
      mainWindowVisible = next;
      if (!next) mainWindowMinimized = false;
      syncWorldHidden();
      if (platform === "darwin") syncFullScreenMonitor();
      emitStateChanged();
    },

    setMainWindowMinimized(minimized: boolean): void {
      const next = minimized === true;
      if (mainWindowMinimized === next) return;
      mainWindowMinimized = next;
      // 최소화에서 복원할 때 더 월드가 열려 있으면 렌더러 visibilitychange보다 먼저 오버레이를 내려 겹침을 막는다.
      if (!next && mainWindowVisible && worldReportedActive) {
        worldReportedVisible = true;
      }
      syncWorldHidden();
      emitStateChanged();
    },

    notifyMainWindowFocused(previousAppPid: number | null = null): void {
      // 채팅을 연 뒤 여러 앱을 오갔으면 닫을 때 마지막에 쓰던 앱으로 돌아간다.
      if (chatOpen && previousAppPid !== null) previousFrontAppPid = previousAppPid;
      if (chatLeft) {
        chatLeft = false;
        // 창 안을 눌러 돌아왔으면 누른 것이 초점을 정한다.
        if (chatOpen && talk.form === "chat" && deps.isPointerPressed?.() !== true) {
          chatReturns += 1;
          emitChatTargetChanged();
        }
      }
      if (avatarLeaveTimer !== null) clearTimeout(avatarLeaveTimer);
      avatarLeaveTimer = null;
      if (avatarAsk === "out") {
        // 아직 떠나지 않았다.
        resetAvatar();
        emitChatTargetChanged();
      }
      if (deps.isPointerPressed?.() !== true) comeBack();
      else if (avatarAway()) avatarReturnTimer ??= setTimeout(comeBack, AVATAR_RETURN_PRESSED_MS);
      // 최소화 복원 애니메이션 중 focus가 restore보다 먼저 올 수 있다. 포커스를 받았으면 최소화가 풀린 것이다.
      if (mainWindowMinimized) {
        mainWindowMinimized = false;
        emitStateChanged();
      }
      // 가려졌던 콘솔 창이 클릭·전환으로 앞에 나오면 더 월드가 열려 있는 즉시 오버레이를 내린다.
      if (mainWindowVisible && worldReportedActive) {
        worldReportedVisible = true;
        syncWorldHidden();
      }
    },

    toggleWorkArea(): void {
      if (beforeSystemLayout || talk.form !== "chat" || !chatWindow || chatWindow.isDestroyed()) return;
      const card = cardBounds();
      const { x, y, width, height } = workAreaAround(card);
      const restore = workAreaHome;
      workAreaHome = restore ? null : chatHome ?? card;
      chatHome = null;
      endChatShrink();
      // 아래쪽 테두리까지 창 안에 그린다.
      placeCard(restore ?? chatRoomBounds({ x, y, width, height }));
      applyChatLayer();
      emitChatTargetChanged();
    },

    matchesChatPlacement(bounds: CompanionBounds): boolean {
      return placedRoom !== null && sameBounds(bounds, placedRoom);
    },

    notifyMainWindowFullScreenChanged(fullscreen = false): void {
      if (chatWindow && !chatWindow.isDestroyed() && talk.form === "chat") {
        if (fullscreen) {
          const { width, height } = chatWindow.getBounds();
          const room = placedRoom ?? workArea;
          beforeSystemLayout ??= { ...cardInRoom, x: room.x + cardInRoom.x, y: room.y + cardInRoom.y };
          viewport = null;
          chatWindow.setViewport(null);
          roomSize = { width, height };
          cardInRoom = { x: 0, y: 0, width, height };
          applyChatHits();
        } else if (beforeSystemLayout) {
          const card = beforeSystemLayout;
          beforeSystemLayout = null;
          placeCard(fitCompanionBounds(workArea, card), true);
        } else if (platform === "win32") return;
        applyChatLayer();
        emitChatTargetChanged();
      }
      if (platform === "darwin") syncFullScreenMonitor();
    },

    setHomeConnectionId(connectionId: string | null): void {
      if (homeConnectionId === connectionId) return;
      homeConnectionId = connectionId;
      connections = mergeConnections(connections);
      emitStateChanged();
      if (chatOpen) {
        emitChatTargetChanged();
      }
    },

    setServerConnectionId(connectionId: string | null): void {
      const next = connectionId === homeConnectionId ? null : connectionId;
      if (chosenConnectionId === next) return;
      chosenConnectionId = next;
      connections = mergeConnections(connections);
      emitStateChanged();
      if (chatOpen) {
        emitChatTargetChanged();
      }
    },

    setConnections(nextConnections: readonly CompanionConnectionDescriptor[]): void {
      const normalized = mergeConnections(nextConnections);
      if (sameCompanionConnections(connections, normalized)) return;
      connections = normalized;
      emitStateChanged();
    },

    setTheme(nextTheme: "dark" | "light"): void {
      if (theme === nextTheme) return;
      theme = nextTheme;
      deps.getBridge()?.emit("companion.themeChanged", { theme });
    },

    setLocale(nextLocale: string): void {
      if (locale === nextLocale) return;
      locale = nextLocale;
      deps.getBridge()?.emit("companion.localeChanged", { locale });
      emitDisplayChanged();
      emitStateChanged();
    },

    setPowerPaused(nextPaused: boolean): void {
      const normalized = nextPaused === true;
      if (powerPaused === normalized) return;
      powerPaused = normalized;
      if (powerPaused) {
        clearLiveOverlayAnchor();
        stopOverlayPointerSync();
        stopFullScreenMonitor(false);
        stopChatHits();
      } else if (sessionActive && !snoozed && !hiddenByWorld && !quitting && !disposed) {
        if (chatOpen) startChatHits();
        if (!overlayVisible && overlayWindow && !overlayWindow.isDestroyed()) {
          applyOverlayPassthrough(true, true);
          overlayWindow.showInactive();
          overlayVisible = true;
        }
        startOverlayPointerSync();
        syncFullScreenMonitor();
      }
      deps.getBridge()?.emit("companion.powerPaused", { paused: powerPaused });
      emitStateChanged();
    },

    setOnBattery(nextOnBattery: boolean): void {
      const normalized = nextOnBattery === true;
      if (onBattery === normalized) return;
      const prevEffective = effectivePreferences();
      const prevBatteryStillActive = isBatteryStillActive();
      onBattery = normalized;
      if (!onBattery) {
        batteryStillOverride = false;
      }
      const nextEffective = effectivePreferences();
      const nextBatteryStillActive = isBatteryStillActive();
      if (
        prevEffective.motionMode !== nextEffective.motionMode
        || prevBatteryStillActive !== nextBatteryStillActive
      ) {
        deps.getBridge()?.emit("companion.preferencesChanged", {
          preferences: nextEffective,
          batteryStillActive: nextBatteryStillActive,
        });
        emitStateChanged();
      }
    },

    async withNativeDialogFocusGuard<T>(work: () => Promise<T>): Promise<T> {
      const shouldLower =
        nativeDialogGuardDepth === 0
        && chatWindow !== null
        && !chatWindow.isDestroyed();
      nativeDialogGuardDepth += 1;
      if (shouldLower && chatWindow && !chatWindow.isDestroyed()) {
        try {
          chatWindow.setAlwaysOnTop(false);
        } catch {
          // 무시
        }
      }
      try {
        return await work();
      } finally {
        nativeDialogGuardDepth = Math.max(0, nativeDialogGuardDepth - 1);
        if (nativeDialogGuardDepth === 0 && !quitting && !disposed && chatWindow && !chatWindow.isDestroyed()) {
          try {
            applyChatLayer();
          } catch {
            // 무시
          }
        }
      }
    },

    invalidateAppearance(kind: CompanionAppearanceInvalidationKind): void {
      if (disposed || quitting || !enabled) return;
      if (!overlayVisible || !overlayWindow || overlayWindow.isDestroyed()) return;
      deps.getBridge()?.emit("companion.appearanceInvalidated", { kind });
    },

    prepareForQuit(): void {
      quitting = true;
      unregisterGlobalShortcut();
      stopSession();
    },

    recoverFromFailedQuit(): void {
      if (disposed) return;
      quitting = false;
      syncGlobalShortcut();
      if (sessionActive) {
        ensureDisplaySubscription();
        if (!snoozed && !hiddenByWorld) ensureOverlayWindow();
        if (chatOpen) startChatHits();
        emitStateChanged();
      }
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      quitting = true;
      unregisterGlobalShortcut();
      stopSession();
    },
  };
}

export function createElectronCompanionDisplaySource(
  screenApi: Pick<Screen, "getPrimaryDisplay" | "on" | "removeListener">
    & Partial<Pick<Screen, "getCursorScreenPoint" | "getAllDisplays" | "getDisplayMatching">>,
): CompanionDisplaySource {
  const toWorkArea = (display: Display): CompanionWorkArea => ({
    x: display.workArea.x,
    y: display.workArea.y,
    width: display.workArea.width,
    height: display.workArea.height,
    scaleFactor: display.scaleFactor,
  });
  const toInfo = (display: Display, primaryId: number): CompanionDisplayInfo => ({
    id: display.id,
    ...(typeof display.label === "string" && display.label.length > 0 ? { label: display.label } : {}),
    primary: display.id === primaryId,
    workArea: toWorkArea(display),
    ...(display.bounds
      ? { bounds: { x: display.bounds.x, y: display.bounds.y, width: display.bounds.width, height: display.bounds.height } }
      : {}),
  });
  const readPrimary = (): CompanionWorkArea => toWorkArea(screenApi.getPrimaryDisplay());
  return {
    getPrimaryWorkArea: readPrimary,
    ...(typeof screenApi.getAllDisplays === "function"
      ? {
          getAllDisplays: () => {
            const primaryId = screenApi.getPrimaryDisplay().id;
            return screenApi.getAllDisplays!().map((display) => toInfo(display, primaryId));
          },
        }
      : {}),
    ...(typeof screenApi.getDisplayMatching === "function"
      ? {
          getDisplayMatching: (bounds: CompanionBounds) => {
            const primaryId = screenApi.getPrimaryDisplay().id;
            const matched = screenApi.getDisplayMatching!(bounds);
            return matched ? toInfo(matched, primaryId) : null;
          },
        }
      : {}),
    ...(typeof screenApi.getCursorScreenPoint === "function"
      ? {
          getCursorScreenPoint: () => {
            const point = screenApi.getCursorScreenPoint!();
            return { x: point.x, y: point.y };
          },
        }
      : {}),
    subscribe(listener: () => void): () => void {
      const onChange = (): void => listener();
      screenApi.on("display-metrics-changed", onChange);
      screenApi.on("display-added", onChange);
      screenApi.on("display-removed", onChange);
      return () => {
        screenApi.removeListener("display-metrics-changed", onChange);
        screenApi.removeListener("display-added", onChange);
        screenApi.removeListener("display-removed", onChange);
      };
    },
  };
}
