import type { Display, Screen } from "electron";

import {
  ADMIRAL_TALK_AWAY,
  admiralTalkReturnsFocus,
  stepAdmiralTalk,
  stepAdmiralTalkElsewhere,
  type AdmiralTalk,
  type AdmiralTalkEvent,
} from "@fleet-console/protocol/features/admiral/shared/admiral-talk";
import {
  COMPANION_CHAT_EDGE_MARGIN,
  ADMIRAL_QUICK_WIDTH,
  COMPANION_CHAT_DEFAULT_HEIGHT,
  COMPANION_CHAT_DEFAULT_WIDTH,
  ADMIRAL_WAYS_SIZE,
  computeAdmiralChips,
  computeAdmiralQuickBounds,
  computeAdmiralWaysPlacement,
  computeCompanionChatBounds,
  fitCompanionBounds,
  type AdmiralWaysPlacement,
  type CompanionBounds,
} from "@fleet-console/protocol/features/companion/shared/companion-chat-placement";
import {
  DEFAULT_CONSOLE_MOTION_LEVEL,
  isConsoleMotionLevel,
  type ConsoleMotionLevel,
} from "@fleet-console/protocol/features/settings/shared/motion";
import { FLEET_FEED_ROW_ID } from "@fleet-console/protocol/features/workbench/shared/fleet-sidebar";
import {
  DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
  DEFAULT_COMPANION_SHORTCUT_ACCELERATOR,
  isValidCompanionShortcutAccelerator,
  MAX_OUT_COMMODORES,
  normalizeCompanionBehaviorPreferences,
  sanitizeCompanionConnectionLabel,
  type CompanionAnchor,
  type CompanionAppearanceInvalidationKind,
  type CompanionBehaviorPreferences,
  type CompanionBehaviorPreferencesPatch,
  type CompanionChatTarget,
  type CompanionCommodoreRef,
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
  type CompanionOutCommodore,
  type CompanionUnreadInput,
  type CompanionOverlayPointerState,
  type CompanionPickedImages,
  type CompanionPointerInput,
  type CompanionAvatarFlight,
  type CompanionAvatarFlightInput,
  type CompanionAvatarSpot,
  type CompanionChatReadyInput,
  type CompanionChatSeatInput,
  type CompanionDeckInput,
  type CompanionDeckTarget,
  type CompanionDeskAsk,
  type CompanionDeskPatch,
  type CompanionDeskPins,
  type CompanionDeskPerson,
  type CompanionDeskShape,
  type CompanionDeskState,
  type CompanionDeskToggleInput,
  type CompanionQuickSizeInput,
  type CompanionSavedPosition,
  type CompanionSetCommodoreOutInput,
  type CompanionSetShortcutInput,
  type CompanionShortcutState,
  type CompanionShortcutStatus,
  type CompanionStateSnapshot,
  type CompanionTalkInput,
  type CompanionWorkArea,
  companionRoomId,
} from "../bridge/companion.js";
import { isMachineConnectionOf } from "@fleet-console/protocol/remote/machines";
import { isValidConnectionId } from "../bridge/connections.js";
import { DESKTOP_COMPANION_OVERLAY_URL } from "./app-scheme.js";
import type { CompanionDisplayRef, CompanionStateStore } from "./desktop-state.js";
import { chatHitBounds, containsBounds, growBounds, NO_CHAT_OVERFLOW, roomAround, unionBounds, type CompanionChatOverflow } from "./companion-chat-room.js";
import {
  bindConsoleObstacleWatch,
  pickFreeCommodorePosition,
  resolveConsoleObstacle,
  sameOptionalBounds,
} from "./companion-commodore-avoidance.js";
import { isKoreanMenuLocale } from "./menu.js";
import type { BridgeWebContents, ScreenBridge } from "./screen-bridge.js";

/** 보통 창의 콘솔, 퀵 입력과 갑판의 투명한 패널, 떠다니는 제독의 오버레이를 조율한다. */

/** 갑판의 그림자와 눈금이 번지는 폭. */
const DECK_RIM = 28;
/** 꺼낸 사령관이나 단체방 하나. */
interface OutCommodore extends CompanionCommodoreRef {
  position: CompanionSavedPosition;
  /** 사람이 직접 끌어 옮긴 자리인가. 자동 배치된 캐릭터만 크기 변경 시 겹침을 피하도록 다시 띄운다. */
  placedByUser: boolean;
  /** 퀵 입력을 쓰지 않는 동안 곁에 남은 말. */
  words: AdmiralTalk["words"];
  flight: CompanionAvatarFlight | null;
  /** 떠나는 그림이 사이드바의 자리에 섰거나, 뛰지 않고 나왔다. */
  away: boolean;
  /** 이번에 켠 뒤로 그 서버에 닿은 적이 있다. 그전에는 그릴 모습을 모른다. */
  reached: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  unread?: boolean;
}

const commodoreKey = ({ connectionId, commodoreId }: CompanionCommodoreRef): string => `${connectionId}/${commodoreId}`;

/** 처음 꺼낸 사령관들이 서는 자리. 말과 퀵 입력이 옆으로 펴지므로 제독이 처음 서는 오른쪽 아래에서 위로 쌓는다. */
const COMMODORE_SLOTS: readonly CompanionSavedPosition[] = [0.915, 0.58].flatMap((xRatio) => [0.74, 0.61, 0.48, 0.35, 0.22].map((yRatio) => ({ xRatio, yRatio })));
/** 새로 꺼낸 사령관은 정보를 받고 셰이더를 준비한 뒤에 뛴다. 그래도 못 뛰면 제자리에 세운다. */
const COMMODORE_FLIGHT_LIMIT_MS = 6_000;
/** 바탕화면에서 돌려보낼 때 화면이 사이드바의 자리를 알려 주기를 기다리는 한도. */
const COMMODORE_SEAT_LIMIT_MS = 250;

/** 제독 곁의 말에 일어나는 일. */
const BESIDE_ADMIRAL: ReadonlySet<AdmiralTalkEvent["type"]> = new Set(["replied", "relayed", "silent", "seen", "passed"]);

function besideAdmiral(talk: AdmiralTalk, event: AdmiralTalkEvent): AdmiralTalk {
  const away: AdmiralTalk = { ...talk, form: "away" };
  const next = stepAdmiralTalk(away, event);
  return next === away ? talk : { ...next, form: talk.form };
}

/** 갑판이 내려가고 제독이 제자리로 돌아가기까지. 안쪽이 먼저 알리면 바로 거둔다. */
const DECK_FOLD_LIMIT_MS = 700;
const MACOS_OVERLAY_POINTER_POLL_MS = 50;
const MACOS_OVERLAY_POINTER_IDLE_1_MS = 200;
const MACOS_OVERLAY_POINTER_IDLE_2_MS = 350;
const MACOS_OVERLAY_POINTER_IDLE_1_AFTER_MS = 1_500;
const MACOS_OVERLAY_POINTER_IDLE_2_AFTER_MS = 5_000;
const SUMMON_FALLBACK_TIMEOUT_MS = 600;
const FRONTMOST_CAPTURE_GUARD_MS = 250;
/** 퀵 입력이 그려지기를 기다렸다가 활성화하는 상한. */
const QUICK_DRAWN_LIMIT_MS = 250;
/** 가린 창의 새 그림이 올랐다는 소식이 없어도 이만큼 지나면 보인다. */
const CHAT_READY_TIMEOUT_MS = 1_500;
/** 커서가 카드 위에 있는지 다시 보는 간격. 이보다 빨리 뛰어들어 누르면 뒤 앱이 받는다. */
const CHAT_PASSTHROUGH_POLL_MS = 16;
/** 화면이 새로 그린 것이 창에 오르는 두 장쯤의 시간. */
const DRAWN_MS = 34;
/** 채팅과 바탕화면 사이의 이동이 끝나지 않아도 제독을 도착한 것으로 치는 한도. */
const AVATAR_FLIGHT_LIMIT_MS = 1_500;
/** 제독 곁의 말이 그려졌다는 소식을 기다리는 한도. */
const WORDS_HANDOFF_MS = 200;
/** 퀵 입력이 닫히며 물러나는 움직임(240ms)이 끝날 때까지 창을 붙드는 시간. */
const QUICK_CLOSE_MS = 260;
/** 담긴 것의 높이를 듣기 전의 퀵 입력. 모드 줄과 입력 한 줄이다. */
const QUICK_DEFAULT_HEIGHT = 92;
/** 모니터를 넘긴 창이 그려졌다는 소식을 기다리는 한도. */
const DISPLAY_DRAWN_TIMEOUT_MS = 250;
/** 두 칸이 다 물러났다는 소식이 끝내 없을 때 창을 거두는 한도. */
const DESK_GONE_LIMIT_MS = 1_500;
/** 두 칸만 펼쳐 둔 동안 커서를 살피는 간격. 커서가 쉬면 뜸하게 본다. */
const DESK_POLL_MS = 32;
const DESK_IDLE_POLL_MS = 120;
const DESK_IDLE_AFTER_MS = 1_500;
/** Windows는 창 모양 밖의 그림도 자른다. 칸의 그림자가 번지는 폭이다. */
const DESK_SHADOW = 32;
/** Windows에서 배율이 바뀐 뒤 WM_DPICHANGED가 창 크기를 덮어쓰는지 다시 확인하는 시점(ms). */
const WINDOWS_DISPLAY_SETTLE_DELAYS_MS = [150, 450] as const;
const WINDOWS_FULLSCREEN_POLL_MS = 1_800;
/** 전체 화면으로 드나드는 연출이 끝난 뒤의 창 배치를 한 번 더 확인한다. */
const MACOS_FULLSCREEN_SETTLE_MS = 700;

/** 바탕화면에 펼친 왼쪽과 가운데 칸. */
interface DeskOpen {
  readonly left: boolean;
  readonly center: boolean;
}
const DESK_CLOSED: DeskOpen = { left: false, center: false };
/** 사람이 고정을 바꾸기 전의 값. */
const DESK_PINS: CompanionDeskPins = { left: true, center: false };
const NO_DESK_SHAPE: CompanionDeskShape = { rects: [], left: 0, center: null, view: null, talking: null, heard: 0, settled: true };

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
  setAlwaysOnTop(flag: boolean, level?: "floating" | "screen-saver", relativeLevel?: number): void;
  getNativeWindowHandle?(): Buffer;
  setVisibleOnAllWorkspaces?(
    visible: boolean,
    options?: { readonly visibleOnFullScreen?: boolean; readonly skipTransformProcessType?: boolean },
  ): void;
  showInactive(): void;
  /** 초점을 주지 않고 같은 층의 맨 앞으로 올린다. */
  moveTop?(): void;
  hide(): void;
  destroy(): void;
  loadURL(url: string): Promise<void>;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  once(event: string, listener: (...args: unknown[]) => void): unknown;
}

/** 문서가 서는 두 창이 함께 가진 것. */
export interface CompanionChatWindowLike {
  isDestroyed(): boolean;
  isVisible(): boolean;
  isEnabled?(): boolean;
  isFocused(): boolean;
  setOpacity?(opacity: number): void;
  getBounds(): CompanionBounds;
  setBounds(bounds: CompanionBounds): void;
  setAlwaysOnTop(flag: boolean, level?: "floating" | "screen-saver", relativeLevel?: number): void;
  getNativeWindowHandle?(): Buffer;
  show(): void;
  showInactive(): void;
  focus(): void;
  blur(): void;
  hide(): void;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  once(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener?(event: string, listener: (...args: unknown[]) => void): unknown;
}

/** 시스템 버튼이 있는 보통 창. 끌기, 크기 조절, 최대화와 화면 붙이기는 OS가 한다. */
export interface CompanionConsoleWindowLike extends CompanionChatWindowLike {
  deferFullScreenClose?(close: () => void): boolean;
  isMinimized?(): boolean;
  isMaximized(): boolean;
  isFullScreen(): boolean;
  getContentBounds(): CompanionBounds;
  /** 최대화나 전체 화면을 풀었을 때의 자리. */
  getNormalBounds(): CompanionBounds;
}

/** 퀵 입력과 갑판이 서는 투명한 패널. */
export interface CompanionPanelLike extends CompanionChatWindowLike {
  setIgnoreMouseEvents(ignore: boolean, options?: { readonly forward?: boolean }): void;
  /** Windows: 보이고 누를 수 있는 자리. 그 밖은 뒤 앱의 것이다. */
  setShape(rects: CompanionBounds[]): void;
  setVisibleOnAllWorkspaces?(
    visible: boolean,
    options?: { readonly visibleOnFullScreen?: boolean; readonly skipTransformProcessType?: boolean },
  ): void;
  getNativeWindowHandle?(): Buffer;
}

export interface CompanionScreenLike {
  readonly webContents: CompanionWebContentsLike;
  readonly console: CompanionConsoleWindowLike;
  readonly panel: CompanionPanelLike;
  /** macOS: 타 앱 전체 화면 Space 위에서만 쓰는 NonactivatingPanel 투명 패널. */
  readonly fullScreenPanel?: CompanionPanelLike;
  /** 콘솔이 열려 있는 동안 패널에 붙는 퀵 입력 자식 뷰의 마우스 이벤트를 구독한다. */
  readonly onQuickMouseEvent?: (listener: (mouse: unknown) => void) => () => void;
  /** 문서를 이 창으로 옮긴다. */
  host(where: "console" | "panel" | "fullscreen-panel"): void;
  /** 콘솔 창이 열려 있는 동안 퀵 입력 자식 뷰가 설 패널을 고른다. */
  hostQuickSlot?(where: "panel" | "fullscreen-panel"): void;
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
  readonly getScreen: () => CompanionScreenLike;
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
  readonly passFocusBelow?: (window: CompanionChatWindowLike) => boolean;
  /** macOS: 앱을 활성으로 만든다. 쓰던 앱은 위에서 기록해 두었다가 닫을 때 되살린다. */
  readonly activateApp?: () => void;
  /** macOS: 바탕화면 클릭(Show Desktop)이 패널과 아바타 창을 밀어내지 않도록 stationary 속성을 유지한다. */
  readonly keepWindowStationary?: (window: { getNativeWindowHandle?(): Buffer }) => void;
  /** macOS: 현재 Space가 우리 콘솔이 아닌 다른 앱의 전체 화면인지 동기적으로 판별한다. */
  readonly isThirdPartyFullScreenSpace?: (workArea: CompanionWorkArea) => boolean;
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
  readonly initialMotion?: ConsoleMotionLevel;
  readonly persistMotion?: (motion: ConsoleMotionLevel) => void;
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
  getMotion(): ConsoleMotionLevel;
  setMotion(next: ConsoleMotionLevel, options?: { readonly persist?: boolean }): CompanionStateSnapshot;
  hasLegacySmoothMotion(): boolean;
  clearLegacySmoothMotion(): void;
  getOverlayBootstrapData(): CompanionOverlayBootstrapData;
  getChatTarget(): CompanionChatTarget;
  getInitialBounds(): CompanionBounds;
  prepareScreen(): void;
  /** 콘솔을 앞으로 꺼냈으면 참이다. */
  revealScreen(): boolean;
  /** 에이전트가 콘솔을 쓰려 한다. 숨었거나 작게 물러난 콘솔을 포커스 없이 다시 보인다. */
  showScreenQuietly(): void;
  closeScreen(): boolean;
  /** 투명 패널(가운데·양옆 칸, 퀵 입력, 갑판)의 OS 닫기 요청을 평소의 닫기 길로 돌린다. */
  closePanel(): boolean;
  setEnabled(enabled: boolean): CompanionStateSnapshot;
  toggleEnabled(): CompanionStateSnapshot;
  setSnoozed(
    snoozed: boolean,
    options?: { readonly seat?: CompanionAvatarSpot; readonly fromDesktop?: boolean },
  ): CompanionStateSnapshot;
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
  /** 사령관을 바탕화면에 꺼내거나 사이드바로 돌려보낸다. `fromDesktop`이면 화면에 사이드바의 자리를 묻는다. */
  setCommodoreOut(input: CompanionSetCommodoreOutInput, fromDesktop?: boolean): { readonly ok: true };
  /** 콘솔 창이 지금 보이는 사령관의 대화. */
  reportViewedCommodore(commodore: CompanionCommodoreRef | null): { readonly ok: true };
  /** 꺼낸 단체방에 읽지 않은 답이 있는지. */
  reportUnread(input: CompanionUnreadInput): { readonly ok: true };
  enter(): { readonly ok: true };
  setPointerPassthrough(passthrough: boolean, shape?: CompanionPointerInput["shape"]): { readonly ok: true };
  /** 제독이나 채팅에서 일어난 일을 콘솔과 같은 규칙에 넘기고, 정해진 모습에 창을 맞춘다. */
  /** `fromScreen`이면 콘솔이나 퀵 입력에서, 아니면 바탕화면에서 일어난 일이다. */
  talk(input: CompanionTalkInput, fromScreen?: boolean): { readonly ok: true };
  /** 퀵 입력에 담긴 것의 높이와, 카드 밖으로 편 목록이 넘친 만큼. */
  setQuickSize(size: CompanionQuickSizeInput): { readonly ok: true };
  setDeck(input: CompanionDeckInput): { readonly ok: true };
  /** 칩을 눌렀다. */
  toggleDesk(input: CompanionDeskToggleInput): { readonly ok: true };
  /** 화면 안에서 칸을 펴거나 접었다. */
  openDesk(patch: CompanionDeskPatch): { readonly ok: true };
  setDesk(shape: CompanionDeskShape): { readonly ok: true };
  /** 채팅 안에서 제독이 앉는 자리를 알렸거나, 돌아온 제독이 그 자리에 그려졌다. */
  chatSeat(input: CompanionChatSeatInput): { readonly ok: true };
  /** 채팅과 바탕화면 사이를 오가는 제독이 그려졌거나 도착했다. */
  avatarFlight(input: CompanionAvatarFlightInput): { readonly ok: true };
  pickImages(): Promise<CompanionPickedImages>;
  pointerPressed(): { readonly pressed: boolean };
  /** 접은 카드의 자리에 제독 곁의 말이 그려졌다. */
  wordsShown(): { readonly ok: true };
  /** 가린 창의 새 그림이 화면에 올랐다. */
  chatReady(input?: CompanionChatReadyInput): { readonly ok: true };
  savePosition(position: CompanionDropInput): { readonly ok: true };
  listDisplays(): readonly { readonly id: number; readonly label: string; readonly active: boolean }[];
  selectDisplay(displayId: number): { readonly ok: true };
  /** 끄는 제독을 따라 창을 다른 모니터로 옮긴다. 놓을 때(`savePosition`) 그 모니터를 기억한다. */
  dragToDisplay(displayId: number): { readonly ok: true };
  /** 옮긴 창에 제독이 그려졌다. */
  displayDrawn(): { readonly ok: true };
  /** 오버레이에 실제로 그려진 제독의 현재 자리를 기록한다. 보이지 않으면 null이다. */
  reportAnchor(anchor: CompanionAnchor | null): { readonly ok: true };
  openMainWindow(input?: CompanionOpenMainWindowInput): Promise<{ readonly ok: true }>;
  setMainWindowVisible(visible: boolean): void;
  setMainWindowMinimized(minimized: boolean): void;
  notifyMainWindowFocused(previousAppPid?: number | null): void;
  notifyMainWindowFullScreenChanged(): void;
  setHomeConnectionId(connectionId: string | null): void;
  setConnections(connections: readonly CompanionConnectionDescriptor[]): void;
  setTheme(theme: "dark" | "light"): void;
  setLocale(locale: string): void;
  setPowerPaused(paused: boolean): void;
  setOnBattery(onBattery: boolean): void;
  /** OS 네이티브 확인 대화상자 표시 중 컴패니언 채팅 창의 alwaysOnTop을 일시 낮춰 가림을 방지한다. */
  withNativeDialogFocusGuard<T>(work: () => Promise<T>): Promise<T>;
  /** 열린 컴패니언 오버레이가 해당 홈 원천(`avatarFuzz` 또는 `avatars`)만 다시 읽도록 무효화 신호를 보낸다. */
  invalidateAppearance(kind: CompanionAppearanceInvalidationKind, connectionId?: string): void;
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

/**
 * macOS는 모니터를 다시 꽂을 때 새 displayId를 주고, 옛 번호를 다른 모니터에 주기도 한다.
 * 번호와 이름이 모두 일치하는 모니터를 먼저 찾고, 이름이 있을 때는 빠진 번호를 이름으로 잇는다.
 */
function matchDisplay(
  connected: readonly CompanionDisplayInfo[],
  target: CompanionDisplayRef,
): CompanionDisplayInfo | null {
  const exact = connected.find((d) => d.id === target.displayId && d.label === target.label);
  if (exact) return exact;
  if (target.label) {
    return connected.find((d) => d.label === target.label) ?? null;
  }
  return connected.find((d) => d.id === target.displayId) ?? null;
}

function toDisplayRef(display: CompanionDisplayInfo): CompanionDisplayRef {
  return { displayId: display.id, ...(display.label ? { label: display.label } : {}) };
}

function normalizeCompanionConnections(
  raw: readonly CompanionConnectionDescriptor[] | undefined,
  homeConnectionId: string | null,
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
        ...(isValidConnectionId(entry.fleetId) ? { fleetId: entry.fleetId } : {}),
      });
    }
  }
  if (homeConnectionId && isValidConnectionId(homeConnectionId) && !seen.has(homeConnectionId)) {
    list.unshift({ id: homeConnectionId, kind: "home", label: "Home" });
    seen.add(homeConnectionId);
  }
  return list;
}

function sameCompanionConnections(
  a: readonly CompanionConnectionDescriptor[],
  b: readonly CompanionConnectionDescriptor[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i]!.id !== b[i]!.id || a[i]!.kind !== b[i]!.kind || a[i]!.label !== b[i]!.label || a[i]!.fleetId !== b[i]!.fleetId) return false;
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
  // 다만 이번 업데이트 전 넣어 둔 설정은 기본 꺼냄으로 한 번만 맞추고, 표시를 저장해 다시 넣으면 유지한다.
  const restoredAdmiral = prefs.snoozed === true && prefs.admiralDefaultRestored !== true;
  let snoozed = prefs.snoozed === true && !restoredAdmiral;
  /** 모니터마다 사람이 마지막으로 둔 콘솔 창. 자리는 그 모니터의 왼쪽 위에서 잰다. */
  let consolePlaces = prefs.consolePlaces ?? [];
  /** 콘솔 창을 마지막에 둔 모니터. 제독을 거치지 않고 열 때 이 모니터로 복원한다. */
  let lastConsoleDisplay: CompanionDisplayRef | undefined = prefs.consoleDisplay;
  let pinnedDisplayId: number | undefined = prefs.displayId;
  let pinnedDisplayLabel: string | undefined = prefs.displayLabel;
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
  let legacySmoothMotion = prefs.legacySmoothMotion === true;
  let motion: ConsoleMotionLevel = deps.initialMotion ?? (legacySmoothMotion ? "smooth" : DEFAULT_CONSOLE_MOTION_LEVEL);
  const outCommodores = new Map<string, OutCommodore>();
  for (const { connectionId, commodoreId, position, placedByUser } of prefs.commodores ?? []) {
    // 값이 없는 옛 기록은 사람이 직접 옮긴 자리로 보아 업데이트 후 크기 변경에도 건드리지 않는다.
    const out: OutCommodore = { connectionId, commodoreId, position, placedByUser: placedByUser !== false, words: null, flight: null, away: true, reached: false, timer: null };
    outCommodores.set(commodoreKey(out), out);
  }
  let commodoreSeq = 0;
  /** 콘솔 창이 보이는 사령관의 대화. */
  let viewedCommodore: string | null = null;
  /** 퀵 입력을 쓰고 있거나 마지막에 쓴 사령관. 제독이면 `null`이다. `talk`는 이쪽과의 상태다. */
  let talkCommodore: string | null = null;
  /** 퀵 입력이 사령관의 것인 동안 제독 곁에 남은 말. */
  let admiralWords: AdmiralTalk["words"] = null;
  let deskPins: CompanionDeskPins | null = prefs.deskPins ?? null;
  const savePrefs = (): void => {
    deps.store.save({
      enabled,
      ...(outCommodores.size > 0 ? {
        commodores: [...outCommodores.values()].map(({ connectionId, commodoreId, position, placedByUser }) => ({
          connectionId,
          commodoreId,
          position,
          placedByUser,
        })),
      } : {}),
      ...(snoozed ? { snoozed: true } : {}),
      admiralDefaultRestored: true,
      ...(deskPins ? { deskPins } : {}),
      ...(prefs.chatSize ? { chatSize: prefs.chatSize } : {}),
      shortcut: { enabled: shortcutEnabled, accelerator: shortcutAccelerator },
      preferences: behaviorPreferences,
      ...(legacySmoothMotion ? { legacySmoothMotion: true } : {}),
      ...(pinnedDisplayId !== undefined ? { displayId: pinnedDisplayId } : {}),
      ...(pinnedDisplayId !== undefined && pinnedDisplayLabel ? { displayLabel: pinnedDisplayLabel } : {}),
      ...(position ? { position } : {}),
      ...(prefs.chatPlace ? { chatPlace: prefs.chatPlace } : {}),
      ...(consolePlaces.length > 0 ? { consolePlaces } : {}),
      ...(lastConsoleDisplay ? { consoleDisplay: lastConsoleDisplay } : {}),
    });
  };
  if (restoredAdmiral) savePrefs();
  let locale = deps.initialLocale;
  let theme: "dark" | "light" = deps.initialTheme;
  let homeConnectionId = deps.initialHomeConnectionId;
  // 제독은 함대에 하나다. WSL이나 SSH 콘솔을 보고 있어도 바탕화면 제독은 이 컴퓨터 콘솔의 것이다.
  const serverConnectionId = (): string | null => homeConnectionId;
  let connections: readonly CompanionConnectionDescriptor[] = [];
  const mergeConnections = (
    next: readonly CompanionConnectionDescriptor[] | undefined,
  ): readonly CompanionConnectionDescriptor[] => normalizeCompanionConnections(next, homeConnectionId);
  connections = mergeConnections(deps.initialConnections);
  let mainWindowVisible = deps.initialMainWindowVisible ?? true;
  let mainWindowMinimized = false;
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

  const fleetLeadConnectionId = (id: string | null): string | null => {
    if (id === null) return null;
    const exact = connections.find((entry) => entry.id === id);
    if (exact) return exact.fleetId ?? exact.id;
    return connections.find((entry) => isMachineConnectionOf(id, entry.id))?.id ?? id;
  };

  /** 화면이 볼 연결. 화면은 한 번에 한 함대만 본다. 말하는 상대가 먼저이고, 없으면 두 칸이 보던 곳을 따른다. */
  const screenConnectionId = (): string | null => isDeskOpen() && talk.form === "away"
    ? deskConnectionId ?? serverConnectionId()
    : chatConnectionId ?? serverConnectionId();

  /** 지금 바탕화면에 그릴 사령관들. 한 번 닿은 서버가 끊겨도 마지막 모습으로 남는다. */
  const shownCommodores = (): OutCommodore[] => [...outCommodores.values()].filter((out) => {
    out.reached ||= resolveAllowedConnectionId(out.connectionId) !== null;
    return out.reached;
  });
  const commodoreFlies = (): boolean => [...outCommodores.values()].some(({ flight }) => flight !== null);

  const resolveActiveWorkArea = (preferMainWindowDisplay = false): CompanionWorkArea => {
    const allDisplays = deps.displays.getAllDisplays?.() ?? [];
    if (allDisplays.length > 0) {
      if (pinnedDisplayId !== undefined) {
        const pinned = matchDisplay(allDisplays, {
          displayId: pinnedDisplayId,
          ...(pinnedDisplayLabel ? { label: pinnedDisplayLabel } : {}),
        });
        if (pinned) {
          activeDisplayId = pinned.id;
          const labelChanged = Boolean(pinned.label) && pinned.label !== pinnedDisplayLabel;
          if (pinned.id !== pinnedDisplayId || labelChanged) {
            pinnedDisplayId = pinned.id;
            if (pinned.label) pinnedDisplayLabel = pinned.label;
            if (sessionActive) savePrefs();
          }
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
  /** 제독이 마지막으로 선 자리. 콘솔에 앉아 있어도 여기로 돌아온다. */
  let lastAdmiralAnchor: CompanionAnchor | null = null;
  const clearLiveOverlayAnchor = (): void => { liveOverlayAnchor = null; };
  const visibleOverlayAnchor = (): CompanionAnchor | undefined => (
    overlayVisible
    && !snoozed
    && !hiddenByFullScreen
    && !powerPaused
    && liveOverlayAnchor !== null
      ? { ...liveOverlayAnchor }
      : undefined
  );
  /** 콘솔로 돌아가는 비행 중에는 도착할 때까지 창과 제독이 남는다. */
  const admiralReturning = (): boolean => avatarFlight?.way === "in" || avatarAsk === "in";
  /** 바탕화면에 제독이 나와 있다. 꺼낸 사령관만 있어도 창은 떠 있으므로 창과 따로 본다. */
  const admiralShown = (): boolean => overlayVisible && (!snoozed || admiralReturning());
  /** 제독·사령관·태스크포스 가운데 돌아가는 중인 것을 빼고 하나라도 바탕화면에 나와 있다. */
  const hasCompanionOut = (): boolean => !snoozed || shownCommodores().some((out) => out.flight?.way !== "in");
  /** 바탕화면의 창을 띄워 둘 까닭이 있다. 제독을 넣어도 꺼낸 사령관은 남는다. */
  const wantsOverlay = (): boolean => !snoozed || admiralReturning() || shownCommodores().length > 0;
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

  let screen: CompanionScreenLike | null = null;
  let unbindScreenListeners: (() => void) | null = null;
  /** 지금 문서가 선 창. */
  let chatWindow: CompanionChatWindowLike | null = null;
  /** 창을 투명하게 가린 동안에만 있다. */
  let chatVeilTimer: ReturnType<typeof setTimeout> | null = null;
  /** 콘솔 창이 열려 있는 동안 퀵 입력 패널을 투명하게 가린 동안에만 있다. */
  let quickPanelVeilTimer: ReturnType<typeof setTimeout> | null = null;
  let stopQuickMouseWatch: (() => void) | null = null;
  /** 콘솔 창(`talk.form === "chat"`)이 열려 있는 동안 투명 패널에 함께 띄운 퀵 입력. */
  let overlayQuick: { talk: AdmiralTalk; commodore: string | null; connectionId: string | null } | null = null;
  /** 가린 창마다 붙는 번호. 화면은 이 번호의 그림이 오른 뒤에 되돌려 준다. */
  let chatVeilSeq = 0;
  /** 콘솔 안의 제독과 같은 규칙이 정한 상태. 아래 두 값은 여기서 읽은 것이다. */
  let talk: AdmiralTalk = ADMIRAL_TALK_AWAY;
  let chatOpen = false;
  /** 채팅을 연 채 다른 앱으로 갔다. */
  let chatLeft = false;
  let chatReturns = 0;
  /** 제독이 바탕화면에 나가 있어 콘솔의 상단 아바타를 흐리게 남긴다. */
  let admiralAway = !snoozed;
  /** 채팅과 바탕화면 사이를 오가는 중이다. 바탕화면의 창이 그린다. */
  let avatarFlight: CompanionAvatarFlight | null = null;
  /** 바탕화면에서 제독을 넣을 때 콘솔 상단 아바타의 자리를 묻는 중이다. */
  let avatarAsk: "in" | null = null;
  let avatarSeq = 0;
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
  /** 패널이 덮은 자리. */
  let placedRoom: CompanionBounds | null = null;
  /** 패널 왼쪽 위에서 잰 카드의 자리. */
  let cardInRoom: CompanionBounds = { x: 0, y: 0, width: 0, height: 0 };
  /** 앱이 마지막으로 놓은 창의 자리. 여기서 달라졌으면 사람이 옮긴 것이다. */
  let consolePlaced: CompanionBounds | null = null;
  let windowsDisplaySettleTimers: ReturnType<typeof setTimeout>[] = [];
  let chatPassthrough = false;
  let chatPassthroughTimer: ReturnType<typeof setTimeout> | null = null;
  /** 바탕화면에 펼친 두 칸. 말하는 상태와 따로라 퀵 입력을 여닫아도 왼쪽은 남는다. */
  let desk = DESK_CLOSED;
  /** 화면이 마지막으로 알린 두 칸의 자리와 거기 선 것. */
  let deskShape = NO_DESK_SHAPE;
  /** 모두 접혀서 물러나는 중이다. 다 물러난 뒤에 창을 거둔다. */
  let deskGoneTimer: ReturnType<typeof setTimeout> | null = null;
  /** 두 칸에 무엇을 세우라고 한 마지막 말. */
  let deskAsk: CompanionDeskAsk | null = null;
  let deskAskSeq = 0;
  /** 두 칸이 보는 머신. */
  let deskConnectionId: string | null = null;
  /** 가운데 칸에서 말하고 있는 사람. 제독이면 `""`, 사령관이면 그 열쇠이고, 아무와도 말하지 않으면 `null`이다. */
  let deskTalking: string | null = null;
  /** 전체 채팅에 읽지 않은 말이 있다. 캐릭터 곁의 「목록」에 점을 찍는다. */
  let feedUnread = false;
  /** 가운데 칸의 플로우를 연 주인. 제독이면 `{}`이고 사령관·태스크포스면 그 참조다. */
  let deskFlowOwner: CompanionDeskPerson | null = null;
  /** 가운데 칸을 부른 캐릭터의 자리. 꺼낸 사령관·태스크포스에서 연 칸도 그 자리에서 펼쳐진다. */
  let deskAskAnchor: CompanionAnchor | null = null;
  /** 콘솔을 여는 동안 접어 둔 칸. 콘솔을 닫으면 그대로 돌려놓는다. */
  let deskKept = DESK_CLOSED;
  /** 제독을 재우며 두 칸을 한꺼번에 접었다. 좁아서 밀려나 있던 칸도 화면이 되돌리지 않는다. */
  let deskDismissed = false;
  /** 가운데에 보던 것을 그대로 이어 연 콘솔의 번호. */
  let carriedNonce: number | null = null;
  let pointerWasPressed = false;
  let panelCursor = { x: 0, y: 0, movedAt: 0 };
  /** 대화 옆에 일을 펴 달라고 한 순서와 그 주인. */
  let sidePanelAsk: NonNullable<CompanionChatTarget["openSidePanel"]> | null = null;
  const isDeskOpen = (): boolean => desk.left || desk.center;
  const isPinned = (side: keyof DeskOpen): boolean => (deskPins ?? DESK_PINS)[side];
  /** 펴져 있고 고정하지 않은 칸. 두 칸 밖을 누르면 닫힌다. */
  const isLoose = (side: keyof DeskOpen): boolean => desk[side] && !isPinned(side);
  const hasLoose = (): boolean => isLoose("left") || isLoose("center");
  /** 마지막으로 접은 것이 밖을 눌러서였다. */
  let deskOutside = false;
  /** 퀵 입력을 접고 바로 같은 창에 칸을 편다. */
  let deskFollows = false;
  let lastConsoleObstacle: CompanionBounds | null = null;
  let stopConsoleObstacleWatch: (() => void) | null = null;
  let chatPlanning = false;
  /** 닫히는 중이다. 제독이 떠난 뒤에 창을 거둔다. */
  let chatClosing: { readonly connectionId: string | null; readonly releases: boolean } | null = null;
  let chatCloseTimer: ReturnType<typeof setTimeout> | null = null;
  /** 전면 앱 선캡처 대기로 창 표시(`show()`)가 아직 미뤄져 있는지. */
  let chatPresentPending = false;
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
  let activeOverlayQuickPanel: "panel" | "fullscreen-panel" = "panel";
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
    && wantsOverlay()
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
    // 주인과 함께 숨는다. 문서는 그대로라 읽던 자리와 쓰던 글이 남는다.
    if (panelStays() && !chatOpen) hidePanelWindow();
    clearOverlayHover();
    emitStateChanged();
  };

  const showOverlayAfterFullScreen = (): void => {
    if (!hiddenByFullScreen) return;
    hiddenByFullScreen = false;
    syncPanelHostForCurrentSpace();
    if (!wantsOverlay() || powerPaused || quitting || disposed) return;
    if (!overlayWindow || overlayWindow.isDestroyed()) return;
    applyOverlayPassthrough(true, true);
    overlayWindow.showInactive();
    overlayVisible = true;
    startOverlayPointerSync();
    if (isDeskOpen() && !chatOpen) {
      showDeskWindow();
      emitChatTargetChanged();
    }
    emitStateChanged();
  };

  const stopFullScreenMonitor = (restoreIfHidden = false): void => {
    fullScreenMonitorGeneration += 1;
    if (fullScreenPollTimer !== null) {
      clearTimeout(fullScreenPollTimer);
      fullScreenPollTimer = null;
    }
    fullScreenCheckInFlight = false;
    if (restoreIfHidden && enabled && sessionActive && wantsOverlay() && !powerPaused && !quitting && !disposed) {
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
        // 사람이 앞에 띄운 채팅과 함께 있으면 전체 화면에서도 제독을 숨기지 않는다. 앱이 켜지는 동안 닫거나 최소화한 콘솔 창은 앞에 있는 것이 아니다.
        const consoleAway = talk.form === "chat" && (!mainWindowVisible || mainWindowMinimized);
        if (isFullScreen !== true) showOverlayAfterFullScreen();
        else if (!chatOpen || chatLeft || consoleAway) hideOverlayForFullScreen();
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

  /**
   * Windows의 floating은 창을 작업 표시줄 바로 뒤에 끼운다. 전체 화면 앱이 앞이면 작업 표시줄이 맨 위에서 내려가므로,
   * 그때 부르면 창도 항상 위를 잃고 작업 표시줄이 돌아온 뒤에도 다른 앱 뒤에 남는다.
   */
  const topLevel = platform === "win32" ? "screen-saver" : "floating";

  const allPanels = (target: CompanionScreenLike | null = screen): readonly CompanionPanelLike[] => {
    if (!target) return [];
    const list: CompanionPanelLike[] = [];
    if (!target.panel.isDestroyed()) list.push(target.panel);
    if (target.fullScreenPanel && !target.fullScreenPanel.isDestroyed()) list.push(target.fullScreenPanel);
    return list;
  };

  const isAnyPanel = (
    win: CompanionChatWindowLike | null | undefined,
    target: CompanionScreenLike | null = screen,
  ): win is CompanionPanelLike =>
    !!win && !!target && (win === target.panel || (!!target.fullScreenPanel && win === target.fullScreenPanel));

  const hasFullScreenPanel = (): boolean =>
    platform === "darwin" && !!screen?.fullScreenPanel && !screen.fullScreenPanel.isDestroyed();

  const isOverThirdPartyFullScreen = (): boolean =>
    platform === "darwin" && (hiddenByFullScreen || deps.isThirdPartyFullScreenSpace?.(workArea) === true);

  const preferredPanelHost = (): "panel" | "fullscreen-panel" =>
    isOverThirdPartyFullScreen() && hasFullScreenPanel() ? "fullscreen-panel" : "panel";

  const activePanel = (): CompanionPanelLike | null => {
    if (!screen) return null;
    if (talk.form === "chat") {
      if (activeOverlayQuickPanel === "fullscreen-panel" && screen.fullScreenPanel && !screen.fullScreenPanel.isDestroyed()) {
        return screen.fullScreenPanel;
      }
      return !screen.panel.isDestroyed() ? screen.panel : null;
    }
    if (isAnyPanel(chatWindow, screen) && !chatWindow.isDestroyed()) return chatWindow;
    return !screen.panel.isDestroyed() ? screen.panel : null;
  };

  /** 퀵 입력과 갑판은 쓰던 앱과 전체 화면 앱 위에 선다. */
  const applyPanelLayer = (): void => {
    for (const panel of allPanels()) {
      if (nativeDialogGuardDepth > 0) panel.setAlwaysOnTop(false);
      else panel.setAlwaysOnTop(true, topLevel);
      if (platform === "darwin") {
        panel.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
        deps.keepWindowStationary?.(panel);
      }
    }
  };

  const isScreenReady = (): boolean =>
    screen !== null && !screen.console.isDestroyed() && !screen.panel.isDestroyed();

  const ensureScreen = (): boolean => {
    if (isScreenReady()) return true;
    if (quitting || disposed) return false;
    try {
      bindChat();
    } catch {
      return false;
    }
    return isScreenReady();
  };

  const hostTarget = (where: "console" | "panel" | "fullscreen-panel"): CompanionChatWindowLike | null => {
    if (!screen) return null;
    if (where === "console") return screen.console;
    if (where === "fullscreen-panel" && screen.fullScreenPanel && !screen.fullScreenPanel.isDestroyed()) {
      return screen.fullScreenPanel;
    }
    return screen.panel;
  };

  /** 문서는 하나다. 채팅이면 보통 창에, 퀵 입력과 갑판이면 현재 Space에 맞는 투명한 패널에 세운다. */
  const hostChat = (where: "console" | "panel" | "fullscreen-panel"): void => {
    const resolved = where === "fullscreen-panel" && !hasFullScreenPanel() ? "panel" : where;
    let target = hostTarget(resolved);
    if (!target || target.isDestroyed()) {
      if (!ensureScreen()) return;
      target = hostTarget(where === "fullscreen-panel" && !hasFullScreenPanel() ? "panel" : where);
    }
    if (!screen || !target || target.isDestroyed() || chatWindow === target) return;
    const prev = chatWindow;
    // 떠나는 창을 가리던 것은 그 창에서 끝난다.
    if (chatVeilTimer !== null) clearTimeout(chatVeilTimer);
    chatVeilTimer = null;
    stopChatHits();
    const effective = target === screen.console ? "console" : target === screen.fullScreenPanel ? "fullscreen-panel" : "panel";
    screen.host(effective);
    chatWindow = target;
    if (isAnyPanel(prev) && prev !== target && !prev.isDestroyed() && prev.isVisible()) {
      try {
        if (platform === "darwin" && !deps.showChatInactive) prev.setOpacity?.(0);
        prev.hide();
      } catch {
        // 이미 숨겨졌을 수 있다.
      }
    }
  };

  /** 타 앱 전체 화면 Space에서 데스크톱 Space로 돌아오면 일반 투명 패널로 문서를 되돌린다. */
  const syncPanelHostForCurrentSpace = (): void => {
    if (platform !== "darwin" || !screen || quitting || disposed) return;
    if (isOverThirdPartyFullScreen()) return;
    if (screen.fullScreenPanel && chatWindow === screen.fullScreenPanel) {
      const wasVisible = !screen.fullScreenPanel.isDestroyed() && screen.fullScreenPanel.isVisible();
      hostChat("panel");
      if (chatOpen && talk.form === "quick") {
        placeQuick();
        if (wasVisible && chatWindow && !chatWindow.isDestroyed()) {
          chatWindow.setOpacity?.(1);
          chatWindow.show();
          chatWindow.focus();
          liftOverlay();
        }
        startChatHits();
      } else if (chatOpen && talk.form === "deck") {
        placeDeck();
        if (wasVisible && chatWindow && !chatWindow.isDestroyed()) {
          chatWindow.setOpacity?.(1);
          chatWindow.show();
          chatWindow.focus();
          liftOverlay();
        }
        startChatHits();
      } else if (isDeskOpen() && !hiddenByFullScreen) {
        showDeskWindow();
      }
      emitChatTargetChanged();
    }
    if (talk.form === "chat" && activeOverlayQuickPanel === "fullscreen-panel" && overlayQuick === null) {
      activeOverlayQuickPanel = "panel";
      screen.hostQuickSlot?.("panel");
    }
  };

  /** 패널은 작업 영역을 모두 덮는다. Windows는 작업 영역과 같은 투명 창을 최대화로 판정하므로 1 DIP 줄인다. */
  const placePanel = (): CompanionBounds | null => {
    const panel = activePanel();
    if (!panel || panel.isDestroyed()) return null;
    const { x, y, width, height } = workArea;
    const room = { x, y, width, height: platform === "win32" ? Math.max(1, height - 1) : height };
    if (!sameBounds(panel.getBounds(), room)) applyWindowBounds(panel, room);
    placedRoom = room;
    return room;
  };

  const placeQuick = (): void => {
    const room = placePanel();
    if (!room) return;
    const card = quickBounds();
    cardInRoom = { ...card, x: card.x - room.x, y: card.y - room.y };
    applyChatHits();
  };

  /** 갑판은 작업 영역을 기준으로 그린다. 제독이 뛰어오르고, 사람이 갑판을 끌고, 말이 쌓여도 잘리지 않는다. */
  const placeDeck = (): void => {
    if (!placePanel()) return;
    cardInRoom = { x: 0, y: 0, width: workArea.width, height: workArea.height };
    applyChatHits();
  };

  const pointInRects = (x: number, y: number, rects: readonly CompanionBounds[]): boolean => rects.some((rect) => isPointInBounds(x, y, rect));

  /** 지금 열려 있는 퀵 입력의 상태. 콘솔과 함께 띄운 퀵 입력이 먼저다. */
  const activeQuickTalk = (): AdmiralTalk | null => overlayQuick ? overlayQuick.talk : talk.form === "quick" ? talk : null;
  const isOverlayQuickPanelActive = (): boolean => talk.form === "chat" && (overlayQuick !== null || foldTimer !== null || quickFoldTimer !== null);

  /** 화면 좌표의 커서가 투명 패널의 누를 수 있는 자리(퀵 입력·갑판·두 칸) 위에 있는가. */
  const isPointInPanelHit = (x: number, y: number): boolean => {
    const panel = activePanel();
    if (!panel || panel.isDestroyed()) return false;
    const room = panel.getBounds();
    if (talk.form === "chat") {
      if (overlayQuick === null) return false;
      return pointInRects(x - room.x, y - room.y, [chatHitBounds(cardInRoom, chatOverflow), ...quickBubbles]);
    }
    if (!hiddenByFullScreen) {
      // 고정하지 않은 가운데 칸만 떠 있는 동안 밖을 누르는 한 번은 칸만 접는다. 퀵 입력이 함께 떠 있으면 다른 아바타를 누를 수 있게 비워 둔다.
      if (isLoose("center") && !chatOpen) return isPointInBounds(x, y, room);
      if (isDeskOpen() && pointInRects(x - room.x, y - room.y, deskShape.rects)) return true;
    }
    if (!chatOpen) return false;
    return pointInRects(x - room.x, y - room.y, talk.form === "deck" ? deckRects : [chatHitBounds(cardInRoom, chatOverflow), ...quickBubbles]);
  };

  /** 화면 좌표의 커서가 보통 창이나, 퀵 입력의 카드·펼친 목록·말풍선 위에 있는가. 말풍선 사이 빈 곳은 거짓이다. */
  const isPointInChatHit = (x: number, y: number): boolean => {
    if (talk.form === "chat") {
      const consoleHit = chatWindow !== null && !chatWindow.isDestroyed() && chatWindow.isVisible() && !mainWindowMinimized && isPointInBounds(x, y, chatWindow.getBounds());
      const panel = activePanel();
      const panelHit = panel !== null && !panel.isDestroyed() && panel.isVisible() && isPointInPanelHit(x, y);
      return consoleHit || panelHit;
    }
    if (!chatWindow || chatWindow.isDestroyed()) return false;
    return isPointInPanelHit(x, y);
  };

  /** 두 칸이 펼쳐져 있거나 아직 물러나는 중이다. 퀵 입력과 갑판이 물러나도 투명한 창을 남길 까닭이다. */
  const panelStays = (): boolean => isDeskOpen() || deskGoneTimer !== null || deskFollows;

  /** Windows에서 말풍선 사이 빈 곳과 칸 그림자 자리의 클릭을 아래 앱·캐릭터로 넘기려고 커서를 살핀다. */
  const winNeedsHitPoll = (): boolean => {
    const quickActive = activeQuickTalk() !== null;
    if (talk.form === "chat") return overlayQuick !== null && quickBubbles.length > 0;
    return (!isLoose("center") || chatOpen) && ((quickActive && quickBubbles.length > 0) || isDeskOpen());
  };

  /** 패널에서는 카드와 펼친 목록만 누를 수 있고, 나머지 투명한 자리는 뒤 앱의 것이다. */
  const applyChatHits = (reason: "layout" | "poll" = "layout"): void => {
    const panel = activePanel();
    const overlayQuickActive = isOverlayQuickPanelActive();
    if (!panel || panel.isDestroyed() || (chatWindow !== panel && !overlayQuickActive)) return;
    const panelDeskOpen = talk.form !== "chat" && isDeskOpen() && !hiddenByFullScreen;
    const panelDeskStays = talk.form !== "chat" && panelStays() && !hiddenByFullScreen;
    const panelInputOpen = overlayQuick !== null || (talk.form !== "chat" && chatOpen);
    if (platform === "win32") {
      const pollHits = winNeedsHitPoll();
      const cursor = pollHits ? deps.displays.getCursorScreenPoint?.() : undefined;
      if (pollHits && cursor) {
        if (cursor.x !== panelCursor.x || cursor.y !== panelCursor.y) panelCursor = { x: cursor.x, y: cursor.y, movedAt: now() };
        const passes = !isPointInPanelHit(cursor.x, cursor.y);
        if (passes !== chatPassthrough) {
          chatPassthrough = passes;
          panel.setIgnoreMouseEvents(passes, { forward: true });
        }
      } else if (chatPassthrough === (panelInputOpen || panelDeskOpen)) {
        // 접는 동안 눌리면 창이 다시 앞에 와서, 숨은 뒤에도 초점을 쥔다.
        chatPassthrough = !panelInputOpen && !panelDeskOpen;
        panel.setIgnoreMouseEvents(chatPassthrough);
      }
      // 커서 이동은 클릭 통과만 바꾼다. 퀵 입력과 말풍선의 창 모양은 배치가 바뀔 때 맞춘다.
      if (reason === "poll" && pollHits) return;
      if (!panelInputOpen && deckFoldTimer === null && quickFoldTimer === null && foldTimer === null && !panelDeskStays) return;
      const { width: roomWidth, height: roomHeight } = placedRoom ?? workArea;
      const clip = (rect: CompanionBounds): CompanionBounds => {
        const x = Math.max(0, rect.x);
        const y = Math.max(0, rect.y);
        return { x, y, width: Math.max(1, Math.min(roomWidth, rect.x + rect.width) - x), height: Math.max(1, Math.min(roomHeight, rect.y + rect.height) - y) };
      };
      if (talk.form !== "chat" && (desk.center || (panelDeskStays && !deskShape.settled))) {
        // 칸이 커지고 미끄러지는 동안에도, 가운데 칸의 넓은 그림자도 잘리지 않게 창 전체를 쓰고, 다 멈춘 뒤에 줄인다.
        panel.setShape([{ x: 0, y: 0, width: roomWidth, height: roomHeight }]);
        return;
      }
      if (talk.form !== "chat" && (deckFoldTimer !== null || talk.form === "deck")) {
        // 창 모양 밖은 그림도 잘린다. 움직이는 동안에는 자르지 않고, 멈춘 뒤에는 그림자와 눈금까지 남긴다.
        const whole = deckMoving || deckFoldTimer !== null || deckRects.length === 0;
        panel.setShape(whole ? [{ x: 0, y: 0, width: roomWidth, height: roomHeight }] : deckRects.map((rect) => clip(growBounds(rect, DECK_RIM))));
        return;
      }
      const bubbles = quickBubbleVisuals.length > 0 ? quickBubbleVisuals : quickBubbles;
      const quickUp = panelInputOpen || quickFoldTimer !== null || foldTimer !== null;
      const shape = [
        ...(quickUp ? [clip(roomAround(chatHitBounds(cardInRoom, chatOverflow))), ...bubbles.map((rect) => clip(growBounds(rect, DECK_RIM)))] : []),
        ...(panelDeskStays ? deskShape.rects.map((rect) => clip(growBounds(rect, DESK_SHADOW))) : []),
      ];
      // 빈 모양은 창 전체라는 뜻이다. 아직 그린 것이 없으면 누를 수 없는 한 점만 남긴다.
      panel.setShape(shape.length > 0 ? shape : [{ x: 0, y: 0, width: 1, height: 1 }]);
      return;
    }
    const cursor = deps.displays.getCursorScreenPoint?.();
    if (platform !== "darwin" || !cursor) return;
    if (cursor.x !== panelCursor.x || cursor.y !== panelCursor.y) panelCursor = { x: cursor.x, y: cursor.y, movedAt: now() };
    const passes = !isPointInPanelHit(cursor.x, cursor.y);
    if (passes === chatPassthrough) return;
    chatPassthrough = passes;
    panel.setIgnoreMouseEvents(passes, { forward: true });
  };

  const stopChatHits = (): void => {
    if (chatPassthroughTimer !== null) clearTimeout(chatPassthroughTimer);
    chatPassthroughTimer = null;
    pointerWasPressed = false;
  };

  /** 빈 바탕을 눌러도 macOS가 blur를 보내지 않는 경우를 대비해 외부 클릭을 감시해야 하는 패널 표면이 열려 있는가. */
  const hasDismissiblePanelSurface = (): boolean =>
    overlayQuick !== null || (talk.form !== "chat" && (chatOpen || hasLoose()));

  /** 빈 바탕을 눌러도 macOS는 이 창의 초점을 거두지 않을 때가 있다. 누르기 시작한 자리를 보고 퀵 입력·갑판과 고정하지 않은 칸을 접는다. */
  const notePress = (): void => {
    const pressed = deps.isPointerPressed?.() === true;
    const began = pressed && !pointerWasPressed;
    pointerWasPressed = pressed;
    if (!began || !hasDismissiblePanelSurface() || chatPresentPending || nativeDialogGuardDepth > 0) return;
    const { x, y } = panelCursor;
    // 캐릭터와 제독 곁의 칩은 밖이 아니다. 그 위에서는 제독 창이 클릭을 받는다.
    const otherDisplay = deps.displays.getAllDisplays?.().some(({ id, workArea: area }) => id !== activeDisplayId && isPointInBounds(x, y, area)) === true;
    if (!otherDisplay && !(chatPassthrough && overlayPassthrough)) return;
    if (talk.form === "chat" && overlayQuick !== null) {
      closeOverlayQuick(false, stepAdmiralTalk({ ...overlayQuick.talk, ways: false }, { type: "outside" }));
      return;
    }
    const hadChat = chatOpen;
    if (hasLoose()) foldLoose(otherDisplay && !hadChat);
    if (hadChat) runTalk({ type: "outside" });
  };

  const startChatHits = (): void => {
    applyChatHits();
    const needsPoll = (talk.form !== "chat" || isOverlayQuickPanelActive())
      && (platform === "darwin" || (platform === "win32" && winNeedsHitPoll()));
    if (!needsPoll) {
      stopChatHits();
      return;
    }
    const poll = (): void => {
      const activeInput = overlayQuick !== null || (talk.form !== "chat" && chatOpen);
      const wait = activeInput ? CHAT_PASSTHROUGH_POLL_MS
        : now() - panelCursor.movedAt < DESK_IDLE_AFTER_MS ? DESK_POLL_MS : DESK_IDLE_POLL_MS;
      chatPassthroughTimer = setTimeout(() => {
        applyChatHits("poll");
        if (platform === "darwin" && hasDismissiblePanelSurface()) notePress();
        if (chatPassthroughTimer !== null) poll();
      }, wait);
    };
    if (chatPassthroughTimer === null) {
      if (platform === "darwin") pointerWasPressed = deps.isPointerPressed?.() === true;
      poll();
    }
  };

  const commodoreStates = (): readonly CompanionOutCommodore[] => shownCommodores().map(({ connectionId, commodoreId, position, flight, away, unread }) => ({
    connectionId, commodoreId, position, ...(flight ? { flight } : {}), ...(away ? { away: true as const } : {}), ...(unread ? { unread: true as const } : {}),
  }));

  const currentConsoleObstacle = (): CompanionBounds | null =>
    resolveConsoleObstacle(screen?.console, workArea, {
      talkForm: talk.form,
      mainWindowVisible,
      mainWindowMinimized,
      quitting,
    });
  /** 두 칸이 덮은 자리. 캐릭터는 칸이 물러나기 시작할 때까지 비켜서 있는다. */
  const currentDesk = (): CompanionDeskState | null => {
    const { left, center, view, talking, working } = deskShape;
    if (!panelStays() || (left === 0 && !center)) return null;
    return {
      ...(left > 0 ? { left } : {}),
      ...(center ? {
        center,
        ...(view && desk.center ? { view } : {}),
        ...(view === "flow" && desk.center && deskFlowOwner ? { flow: deskFlowOwner } : {}),
        ...(working && talking && desk.center ? { work: talking } : {}),
      } : {}),
    };
  };
  const syncConsoleObstacle = (): void => {
    const next = currentConsoleObstacle();
    if (sameOptionalBounds(lastConsoleObstacle, next)) return;
    lastConsoleObstacle = next;
    if (wantsOverlay() && overlayVisible && !quitting && !disposed) emitStateChanged();
  };

  const currentState = (): CompanionStateSnapshot => {
    const commodores = commodoreStates();
    const consoleObstacle = currentConsoleObstacle();
    const shownDesk = currentDesk();
    lastConsoleObstacle = consoleObstacle;
    return {
      ...(commodores.length > 0 ? { commodores } : {}),
      ...(shownDesk ? { desk: shownDesk } : {}),
      ...(feedUnread ? { feedUnread } : {}),
      ...(consoleObstacle ? { consoleObstacle } : {}),
      enabled,
      overlayVisible: (!snoozed || admiralReturning()) && overlayVisible && overlayWindow !== null && !overlayWindow.isDestroyed(),
      snoozed,
      admiralAway,
      paused: powerPaused,
      mainWindowVisible,
      homeConnectionId,
      serverConnectionId: serverConnectionId(),
      connections,
      displays: listDisplaysInternal(),
      chatOpen: chatOpen && !quitting,
      chatConnectionId,
      chatPlanning: standsOnDeck(),
      chatAvatarHeld: false,
      chatInFront: isChatInFront(),
      ...(avatarFlight ? { avatarFlight } : {}),
      flowOpen: chatOpen && flowOpen,
      worldHidden: false,
      shortcut: currentShortcutState(),
      preferences: effectivePreferences(),
      motion,
      batteryStillActive: isBatteryStillActive(),
    };
  };

  /** 왼쪽 칸이 덮지 않은 작업 영역. 퀵 입력이 설 폭이 남지 않으면 칸 위에 선다. */
  const openArea = (): CompanionWorkArea => {
    const left = isDeskOpen() ? deskShape.left : 0;
    const width = workArea.width - left;
    return width < ADMIRAL_QUICK_WIDTH + COMPANION_CHAT_EDGE_MARGIN * 2 ? workArea : { ...workArea, x: workArea.x + left, width };
  };
  /** 앵커는 작업 영역에서 잰다. 좁힌 영역의 왼쪽 위에서 잰 값으로 바꾼다. */
  const fromArea = (area: CompanionWorkArea, anchor: CompanionAnchor): CompanionAnchor => ({ ...anchor, x: anchor.x - (area.x - workArea.x) });
  const quickBounds = (): CompanionBounds => {
    const area = openArea();
    return computeAdmiralQuickBounds(area, chatAnchor && fromArea(area, chatAnchor), { width: ADMIRAL_QUICK_WIDTH, height: quickHeight });
  };
  const quickBoundsInWorkArea = (): CompanionBounds => {
    const bounds = quickBounds();
    return { ...bounds, x: bounds.x - workArea.x, y: bounds.y - workArea.y };
  };
  const quickOccupiedInWorkArea = (): CompanionBounds | undefined => {
    if (quickBubbles.length === 0) return undefined;
    const panel = activePanel();
    const room = panel && !panel.isDestroyed() ? panel.getBounds() : { x: workArea.x, y: workArea.y };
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
    const area = openArea();
    const { side, x, y } = computeAdmiralWaysPlacement(area, fromArea(area, anchor), ADMIRAL_WAYS_SIZE);
    const card = quickBounds();
    return { side, x: area.x + x - card.x + cardInRoom.x, y: workArea.y + y - card.y + cardInRoom.y };
  };
  /** 모니터와 창 자리를 재는 그 왼쪽 위, 거기서 기억한 창. */
  const consoleSpot = (display: CompanionDisplayInfo | null | undefined) => {
    const { x, y } = display?.bounds ?? display?.workArea ?? workArea;
    const id = display?.id ?? activeDisplayId ?? 0;
    const label = display?.label;
    const connected = deps.displays.getAllDisplays?.() ?? [];
    // macOS는 다시 꽂은 모니터에 새 번호를 주고, 쓰던 번호를 다른 모니터에 주기도 한다. 이름까지 같아야 그 모니터이고, 빠진 번호는 이름으로 잇는다.
    const place = consolePlaces.find((entry) => entry.displayId === id && entry.label === label)
      ?? (label ? consolePlaces.find((entry) => entry.label === label && !connected.some((other) => other.id === entry.displayId && other.label === label)) : undefined);
    return { id, label, x, y, place };
  };
  /** 제독이 현재 서 있는 모니터. */
  const resolveAdmiralDisplay = (): CompanionDisplayInfo | null => {
    const allDisplays = deps.displays.getAllDisplays?.() ?? [];
    if (allDisplays.length === 0) return null;
    return allDisplays.find((d) => d.id === activeDisplayId) ?? allDisplays.find((d) => d.primary) ?? allDisplays[0]!;
  };

  /** 콘솔을 마지막에 둔 모니터. 빠져 있거나 기억이 없으면 `null`이다. */
  const resolveLastConsoleDisplay = (): CompanionDisplayInfo | null => {
    if (!lastConsoleDisplay) return null;
    const allDisplays = deps.displays.getAllDisplays?.() ?? [];
    if (allDisplays.length === 0) return null;
    const matched = matchDisplay(allDisplays, lastConsoleDisplay);
    if (!matched) return null;
    const labelChanged = Boolean(matched.label) && matched.label !== lastConsoleDisplay.label;
    if (matched.id !== lastConsoleDisplay.displayId || labelChanged) {
      lastConsoleDisplay = toDisplayRef(matched);
      if (sessionActive) savePrefs();
    }
    return matched;
  };

  const rememberConsoleDisplay = (display: CompanionDisplayInfo): void => {
    const next = toDisplayRef(display);
    if (lastConsoleDisplay?.displayId === next.displayId && lastConsoleDisplay.label === next.label) return;
    lastConsoleDisplay = next;
    savePrefs();
  };

  /** 지정한 모니터(없으면 제독이 있는 모니터)에서 마지막으로 쓰던 자리와 크기. 제독이나 사령관이 선 곳은 보지 않는다. */
  const consoleBounds = (targetDisplay?: CompanionDisplayInfo | null): CompanionBounds => {
    const display = targetDisplay ?? resolveAdmiralDisplay();
    const targetArea = display ? normalizeWorkArea(display.workArea) : workArea;
    const { place, ...at } = consoleSpot(display);
    const size = prefs.chatSize ?? { width: COMPANION_CHAT_DEFAULT_WIDTH, height: COMPANION_CHAT_DEFAULT_HEIGHT };
    // 모니터를 나누지 않던 때에 저장한 자리는 그 자리가 속한 모니터에서만 잇는다.
    const kept = place ? { x: at.x + place.x, y: at.y + place.y, width: place.width, height: place.height } : prefs.chatPlace && { ...prefs.chatPlace, ...size };
    if (!kept || (!place && !isPointInBounds(kept.x + kept.width / 2, kept.y + kept.height / 2, targetArea))) {
      return computeCompanionChatBounds(targetArea, size);
    }
    return containsBounds(targetArea, kept) ? kept : fitCompanionBounds(targetArea, kept);
  };

  const placeConsole = (source: "last" | "admiral" = "admiral"): void => {
    const target = screen?.console;
    if (!target || target.isDestroyed() || target.isMaximized() || target.isFullScreen()) return;
    const display = source === "last"
      ? (resolveLastConsoleDisplay() ?? resolveAdmiralDisplay())
      : resolveAdmiralDisplay();
    applyWindowBounds(target, consoleBounds(display));
    consolePlaced = target.getBounds();
    if (source === "admiral" && display && (deps.displays.getAllDisplays?.().length ?? 0) > 1) {
      rememberConsoleDisplay(display);
    }
  };

  /** 사람이 창을 옮기거나 크기를 바꿨으면 창이 있는 모니터의 것으로 기억한다. 앱이 놓은 자리는 사람이 고른 것이 아니다. */
  const rememberConsole = (): void => {
    const target = screen?.console;
    if (!target || target.isDestroyed()) return;
    const at = target.getNormalBounds();
    const from = consolePlaced ?? at;
    const moved = Math.abs(at.x - from.x) > 1 || Math.abs(at.y - from.y) > 1;
    const resized = Math.abs(at.width - from.width) > 1 || Math.abs(at.height - from.height) > 1;
    if (!moved && !resized) return;
    consolePlaced = at;
    const matched = deps.displays.getDisplayMatching?.(at);
    const { id, label, x, y, place } = consoleSpot(matched);
    consolePlaces = [
      ...consolePlaces.filter((entry) => entry !== place),
      { displayId: id, ...(label ? { label } : {}), x: at.x - x, y: at.y - y, width: at.width, height: at.height },
    ];
    if (matched && ((deps.displays.getAllDisplays?.().length ?? 0) > 1 || lastConsoleDisplay === undefined)) {
      lastConsoleDisplay = toDisplayRef(matched);
    }
    savePrefs();
  };

  const setTalk = (next: AdmiralTalk): void => {
    if (next.form !== "chat" && overlayQuick !== null) {
      closeOverlayQuick(false, stepAdmiralTalk({ ...overlayQuick.talk, ways: false }, { type: "outside" }), false);
    }
    // 문서가 콘솔로 옮겨 가면 바탕화면의 두 칸은 남을 수 없다. 콘솔을 닫을 때 돌려놓게 모습만 적어 둔다.
    if (next.form === "chat" && talk.form !== "chat") {
      deskKept = desk;
      // 따로 고른 것이 없으면 콘솔이 가운데에 보던 것을 그대로 잇는다.
      carriedNonce = desk.center && !next.notice && !next.openAsk && !next.openPlan && !next.openFlow ? next.selectionNonce : null;
      dropDesk();
    }
    const changesLayer = next.form !== "away" && talk.form !== next.form;
    const enteringQuick = changesLayer && next.form === "quick";
    // 새로 고른 것이 있으면 초점은 그것이 정한다.
    if (next.selectionNonce !== talk.selectionNonce) chatLeft = false;
    talk = next;
    if (changesLayer || next.form === "away") cancelQuickShow();
    if (enteringQuick) {
      quickStage = "waiting";
      quickMeasured = false;
    }
    if (next.form !== "away") hostChat(next.form === "chat" ? "console" : preferredPanelHost());
    // 닫는 도중 퀵 입력을 다시 열면 지난 화면이 비친다. 새 화면의 준비 신호로 드러낸다. 펼쳐 둔 칸까지 가리지는 않는다.
    if (enteringQuick && (!panelStays() || hiddenByFullScreen || chatWindow === screen?.fullScreenPanel) && !deps.showChatInactive && chatWindow && !chatWindow.isDestroyed()) {
      veilChat(chatWindow);
    }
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

  const deckTarget = (): CompanionDeckTarget => ({
    area: { x: workArea.x, y: workArea.y, width: workArea.width, height: workArea.height },
    anchor: chatAnchor,
    ...(deckPlaced ? { placed: true as const } : {}),
    ...(deckFrom ? { from: deckFrom } : {}),
  });

  const currentChatTarget = (): CompanionChatTarget => {
    const quick = activeQuickTalk();
    const quickOpen = quick !== null;
    const occupied = quickOpen ? quickOccupiedInWorkArea() : undefined;
    const speakingKey = overlayQuick ? overlayQuick.commodore : talkCommodore;
    const speaking = speakingKey === null ? undefined : outCommodores.get(speakingKey);
    const commodoreWords = [...outCommodores.values()].flatMap(({ connectionId, commodoreId, words }) =>
      words && (connectionId !== speaking?.connectionId || commodoreId !== speaking.commodoreId) ? [{ connectionId, commodoreId, words }] : []);
    const currentAdmiralWords = speaking ? (overlayQuick ? talk.words : admiralWords) : undefined;
    return {
      talk,
      ...(overlayQuick ? { quickTalk: overlayQuick.talk } : {}),
      ...(speaking ? { commodore: { connectionId: speaking.connectionId, commodoreId: speaking.commodoreId }, admiralWords: currentAdmiralWords } : {}),
      ...(commodoreWords.length > 0 ? { commodoreWords } : {}),
      connectionId: screenConnectionId(),
      card: cardInRoom,
      ...(quickOpen && quickMeasured ? { measured: true as const } : {}),
      ...(foldTimer !== null ? { folding: true as const } : {}),
      ...(quickFoldTimer !== null ? { quickClosing: true as const } : {}),
      ...(quickOpen ? { quickBounds: quickBoundsInWorkArea(), quickSide: quickSideForCard() } : {}),
      ...(occupied ? { quickOccupied: occupied } : {}),
      ...(quickOpen && chatAnchor ? { ways: waysInRoom(chatAnchor) } : {}),
      ...(talk.form === "deck" ? { deck: deckTarget() } : {}),
      ...(chatClosing ? { chatClosing: true as const } : {}),
      ...((talk.form === "chat" || talk.form === "deck" || (talk.form === "away" && panelStays())) && chatVeilTimer !== null ? { veil: chatVeilSeq } : {}),
      ...(chatReturns > 0 ? { returned: chatReturns } : {}),
      ...(avatarAsk !== null ? { seat: { seq: avatarSeq, ask: true as const } } : {}),
      ...(pendingFlowRequest ? { flowRequest: pendingFlowRequest } : {}),
      ...(talk.form !== "chat" && panelStays() && !hiddenByFullScreen ? { desk: { ...desk, from: deskOrigin(), pins: deskPins ?? DESK_PINS, ...(deskAsk ? { ask: deskAsk } : {}), ...(deskDismissed ? { dismissed: true as const } : {}), ...(deskOutside ? { outside: true as const } : {}) } } : {}),
      ...(talk.form === "chat" && carriedNonce === talk.selectionNonce ? { carried: true as const } : {}),
      ...(sidePanelAsk ? { openSidePanel: sidePanelAsk } : {}),
    };
  };

  const clearAvatarLimit = (): void => {
    if (avatarLimitTimer !== null) clearTimeout(avatarLimitTimer);
    avatarLimitTimer = null;
  };

  const limitAvatar = (finish: () => void, ms: number): void => {
    if (avatarLimitTimer !== null) clearTimeout(avatarLimitTimer);
    avatarLimitTimer = setTimeout(() => {
      avatarLimitTimer = null;
      finish();
    }, ms);
  };

  /** OS가 콘솔 창을 최소화해 두었다. 앱을 끌 때처럼 이미 닫힌 창에 물으면 예외가 나 종료가 멈춘다. */
  const isConsoleMinimized = (): boolean => screen !== null && !screen.console.isDestroyed() && screen.console.isMinimized?.() === true;

  /** 갑판에 제독이 서 있다. 갑판이 내려가기 전까지 바탕화면의 몸을 내린다. */
  const standsOnDeck = (): boolean => chatPlanning && deckDrawn && avatarFlight === null;

  /**
   * 제독이 오가는 동안의 창 모양. Windows는 모양 밖의 그림을 자르므로 창 전체를 쓰고, 그동안 누른 것은 뒤 앱에 넘긴다.
   */
  const applyFlightShape = (): void => {
    if (platform !== "win32" || !overlayWindow?.setShape || overlayWindow.isDestroyed()) return;
    if (avatarFlight || commodoreFlies()) {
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

  /** 진행 중인 제독의 꺼내기·넣기 비행을 정리한다. */
  const resetAvatar = (): void => {
    clearAvatarLimit();
    if (avatarFlight !== null || avatarAsk !== null) avatarSeq += 1;
    setAvatarFlight(null);
    avatarAsk = null;
    admiralAway = !snoozed;
  };

  const finishAdmiralOut = (): void => {
    clearAvatarLimit();
    avatarAsk = null;
    setAvatarFlight(null);
    admiralAway = !snoozed;
    emitStateChanged();
    lastEmittedPointer = null;
    pollOverlayPointer();
  };

  const finishAdmiralIn = (): void => {
    clearAvatarLimit();
    avatarAsk = null;
    setAvatarFlight(null);
    admiralAway = false;
    if (!hasCompanionOut()) dismissDeskForEmptyDesktop();
    retireOverlay();
    emitChatTargetChanged();
    emitStateChanged();
  };

  const askSeat = (without: () => void, limitMs = COMMODORE_SEAT_LIMIT_MS): void => {
    avatarSeq += 1;
    avatarAsk = "in";
    limitAvatar(without, limitMs);
    emitChatTargetChanged();
  };

  /** 화면 문서가 지금 보이는 자리. 콘솔 창이거나, 바탕화면에 펴 둔 가운데 칸이다. 보이지 않으면 `null`이다. */
  const currentDocRoom = (): CompanionBounds | null => {
    if (!screen) return null;
    if (chatWindow === screen.panel) return desk.center && !screen.panel.isDestroyed() && screen.panel.isVisible() ? screen.panel.getBounds() : null;
    return mainWindowVisible && !mainWindowMinimized && !screen.console.isDestroyed() && screen.console.isVisible()
      ? screen.console.getContentBounds()
      : null;
  };

  /** 사이드바가 지금 보이는 자리. 콘솔 창이나, 바탕화면에 펴 둔 왼쪽 칸이다. 보이지 않으면 `null`이다. */
  const sideBarRoom = (): CompanionBounds | null => {
    if (!screen) return null;
    if (chatWindow === screen.panel) return desk.left && !screen.panel.isDestroyed() && screen.panel.isVisible() ? screen.panel.getBounds() : null;
    return mainWindowVisible && !mainWindowMinimized && !screen.console.isDestroyed() ? screen.console.getContentBounds() : null;
  };

  /** 문서에서 잰 자리를 작업 영역 좌표로 바꾼다. `room`은 문서가 선 창이다. 다른 모니터에 있으면 `null`이다. */
  const seatInWorkArea = ({ x, y, size }: { readonly x: number; readonly y: number; readonly size: number }, room: CompanionBounds | null) => {
    if (!room) return null;
    const seat = { x: room.x + x - workArea.x, y: room.y + y - workArea.y, size };
    return seat.x >= 0 && seat.x <= workArea.width && seat.y >= 0 && seat.y <= workArea.height ? seat : null;
  };

  const emitStateChanged = (): void => {
    deps.getBridge()?.emit("companion.stateChanged", currentState());
    deps.onStateChanged?.();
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
    // 아바타는 좌·중·우 칸보다 위에 있으므로 칸과 겹쳐도 포인터와 클릭을 받는다.
    // 퀵 입력·콘솔 위에서만 오버레이를 통과시켜 입력 카드와 대화창 클릭을 방해하지 않는다.
    const coveredByChat = (
      (chatOpen || overlayQuick !== null)
      && chatWindow !== null
      && !chatWindow.isDestroyed()
      && talk.form !== "deck"
      && isPointInChatHit(cursor.x, cursor.y)
    );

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
    if ((talk.form === "quick" || talk.form === "deck" || overlayQuick !== null || panelStays()) && screen && !screen.panel.isDestroyed() && placedRoom) {
      if (!sameBounds(screen.panel.getBounds(), placedRoom)) applyWindowBounds(screen.panel, placedRoom);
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
    const changed = !sameWorkArea(prevArea, next) || prevDisplayId !== activeDisplayId;
    const nextDisplaysSig = JSON.stringify(listDisplaysInternal());
    const displaysListChanged = nextDisplaysSig !== lastDisplaysSignature;
    if (changed) {
      workArea = next;
      clearLiveOverlayAnchor();
      if (chatAnchor) chatAnchor = scaleAnchorToWorkArea(chatAnchor, prevArea, next);
      placeOverlay();
      if (talk.form === "deck") placeDeck();
      else if (talk.form === "quick" || overlayQuick !== null) placeQuick();
      else if (panelStays()) placeDesk();
      if (chatOpen || overlayQuick !== null || isDeskOpen()) emitChatTargetChanged();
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
      syncPanelHostForCurrentSpace();
    }) ?? null;
  };

  const stopDisplaySubscription = (): void => {
    clearWindowsDisplaySettle();
    unsubscribeDisplays?.();
    unsubscribeDisplays = null;
    unsubscribeActiveSpace?.();
    unsubscribeActiveSpace = null;
  };

  /** 숨은 창에는 지난 그림이 남아 있다. 새 그림이 화면에 오를 때까지 투명하게 둔다. */
  const veilChat = (window: CompanionChatWindowLike): void => {
    if (chatVeilTimer !== null) clearTimeout(chatVeilTimer);
    window.setOpacity?.(0);
    chatVeilSeq += 1;
    chatVeilTimer = setTimeout(() => unveilChat(true), CHAT_READY_TIMEOUT_MS);
  };

  const unveilChat = (force = false): void => {
    if (chatVeilTimer === null || (!force && talk.form === "quick" && quickStage === "waiting")) return;
    clearTimeout(chatVeilTimer);
    chatVeilTimer = null;
    if (force && talk.form === "quick" && quickStage === "waiting") {
      cancelQuickShow();
      quickStage = "shown";
    }
    if (chatWindow && !chatWindow.isDestroyed()) chatWindow.setOpacity?.(1);
    if (talk.form === "deck" || talk.form === "chat" || (force && talk.form === "quick")) emitStateChanged();
    else if (talk.form === "away" && panelStays()) emitChatTargetChanged();
  };

  const veilQuickPanel = (panel: CompanionPanelLike): void => {
    if (quickPanelVeilTimer !== null) clearTimeout(quickPanelVeilTimer);
    panel.setOpacity?.(0);
    quickPanelVeilTimer = setTimeout(() => unveilQuickPanel(true), CHAT_READY_TIMEOUT_MS);
  };

  const unveilQuickPanel = (force = false): void => {
    if (quickPanelVeilTimer === null || (!force && overlayQuick !== null && quickStage === "waiting")) return;
    clearTimeout(quickPanelVeilTimer);
    quickPanelVeilTimer = null;
    if (force && overlayQuick !== null && quickStage === "waiting") {
      cancelQuickShow();
      quickStage = "shown";
      emitStateChanged();
    }
    const panel = activePanel();
    if (panel && !panel.isDestroyed()) panel.setOpacity?.(1);
  };

  const hideOverlayQuickPanel = (): void => {
    if (quickPanelVeilTimer !== null) clearTimeout(quickPanelVeilTimer);
    quickPanelVeilTimer = null;
    stopChatHits();
    for (const panel of allPanels()) {
      if (chatWindow === panel || !panel.isVisible()) continue;
      try {
        if (platform === "darwin" && !deps.showChatInactive) panel.setOpacity?.(0);
        panel.hide();
      } catch {
        // 이미 숨겨졌을 수 있다.
      }
    }
  };

  const stopChat = (): void => {
    stopConsoleObstacleWatch?.();
    stopConsoleObstacleWatch = null;
    stopQuickMouseWatch?.();
    stopQuickMouseWatch = null;
    lastConsoleObstacle = null;
    overlayQuick = null;
    resetAvatar();
    chatPresentPending = false;
    deskKept = DESK_CLOSED;
    dropDesk();
    stopFold();
    stopQuickFold();
    stopChatHits();
    if (chatVeilTimer !== null) clearTimeout(chatVeilTimer);
    chatVeilTimer = null;
    if (quickPanelVeilTimer !== null) clearTimeout(quickPanelVeilTimer);
    quickPanelVeilTimer = null;
    cancelQuickShow();
    endDeckFold();
    stopChatClose();
    hideOverlayQuickPanel();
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
    chatConnectionId = null;
    chatAnchor = null;
  };

  const ensureOverlayWindow = (): void => {
    if (!sessionActive || !wantsOverlay() || quitting || disposed) return;
    workArea = resolveActiveWorkArea(true);
    ensureDisplaySubscription();

    if (overlayWindow && !overlayWindow.isDestroyed()) {
      placeOverlay();
      if (!overlayVisible && !hiddenByFullScreen) {
        applyOverlayPassthrough(true, true);
        overlayWindow.showInactive();
        overlayVisible = true;
        liftOverlay();
        startOverlayPointerSync();
      }
      syncFullScreenMonitor();
      return;
    }

    const created = deps.createOverlayWindow(workArea);
    const createdContents = created.webContents;
    // macOS는 창이 완전히 가려지면 그리기를 멈추도록 표시 전에 한 번만 설정한다.
    if (platform === "darwin") createdContents.setBackgroundThrottling?.(true);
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

    // macOS에서는 오버레이를 패널(floating, relativeLevel=0)보다 한 층 위(relativeLevel=1)에 두어
    // 좌측·중앙·우측 칸이나 퀵 입력이 초점을 받아도 아바타가 패널 뒤로 가려지지 않게 한다.
    if (platform === "darwin") created.setAlwaysOnTop(true, topLevel, 1);
    else created.setAlwaysOnTop(true, topLevel);
    if (platform === "darwin") {
      // 프로세스 종류를 바꾸면 Dock 아이콘이 사라지므로 그대로 둔다.
      created.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
      deps.keepWindowStationary?.(created);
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
    liftOverlay();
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

  const setChatBackgroundThrottling = (throttled: boolean): void => {
    // Windows에서 숨길 때마다 이 설정을 바꾸면 재표시 후 입력이 렌더러에 전달되지 않을 수 있다.
    // 기본값(true)을 유지해 Chromium이 창의 가시성에 따라 조절하도록 둔다.
    if (platform === "win32") return;
    try {
      screen?.webContents.setBackgroundThrottling?.(throttled);
    } catch {
      // 무시
    }
  };

  const isChatInFront = (): boolean => (
    overlayQuick !== null && quickStage === "shown"
  ) || (
    chatOpen
    // 콘솔이 열려 있어도 바탕화면의 제독은 사령관처럼 그대로 활동한다.
    && talk.form !== "chat"
    && (talk.form !== "quick" || quickStage === "shown")
    // 새로 만든 창의 갑판이 그려지기 전에 제독을 내리면 그사이 아무도 없다.
    && (talk.form !== "deck" || chatVeilTimer === null)
  );

  const showQuick = (): void => {
    quickShownTimer = null;
    const currentQuick = activeQuickTalk();
    if (!currentQuick) return;
    if (quickStage === "waiting") {
      quickDrawnPendingShow = chatPresentPending;
      if (quickDrawnPendingShow) {
        presentDrawnQuick?.();
        return;
      }
      quickStage = "unveiled";
      if (overlayQuick !== null) unveilQuickPanel();
      else unveilChat();
      // 답 말풍선을 눌러 열었을 때는 답이 퀵 카드 위 말풍선으로 옮겨가므로, 드러난 즉시 오버레이의 답 말풍선을 내려 겹침을 막는다.
      if (currentQuick.words?.phase === "reply") {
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

  const hideChatWindow = (): void => {
    if (panelStays() && !hiddenByFullScreen && screen && chatWindow === screen.panel) {
      // 퀵 입력만 물러났다. 펼쳐 둔 칸은 제자리에 남는다.
      liftOverlay();
      startChatHits();
      return;
    }
    stopChatHits();
    if (!screen || !chatWindow || chatWindow.isDestroyed()) return;
    if (chatWindow === screen.console) rememberConsole();
    if (chatVeilTimer !== null) clearTimeout(chatVeilTimer);
    chatVeilTimer = null;
    setChatBackgroundThrottling(true);
    try {
      // macOS 창은 내용물이 보인 채 숨기면 사라지는 연출이 남아 먼저 투명하게 내린다.
      // showChatInactive 모드는 재오픈 시 veilChat을 건너뛰므로 투명 상태로 남지 않게 제외한다.
      if (platform === "darwin" && !deps.showChatInactive) chatWindow.setOpacity?.(0);
      chatWindow.hide();
    } catch {
      // 이미 숨겨졌을 수 있다.
    }
  };

  const hidePanelWindow = (): void => {
    const panel = activePanel();
    if (!panel || panel.isDestroyed() || chatWindow !== panel) return;
    stopChatHits();
    setChatBackgroundThrottling(true);
    try {
      panel.hide();
    } catch {
      // 이미 숨겨졌을 수 있다.
    }
  };

  const placeDesk = (): void => {
    if (placePanel()) applyChatHits();
  };

  /** 쓰던 앱의 초점을 그대로 두고 투명한 창에 두 칸을 띄운다. 나오는 움직임은 창이 보인 뒤에 화면이 시작한다. */
  const showDeskWindow = (): void => {
    if (!isDeskOpen() || talk.form === "chat" || quitting || disposed) return;
    if (!ensureScreen()) return;
    hostChat("panel");
    if (!chatWindow || chatWindow.isDestroyed() || hiddenByFullScreen) return;
    placeDesk();
    setChatBackgroundThrottling(false);
    if (!chatWindow.isVisible()) {
      // 문서가 콘솔에서 막 옮겨 왔으면 콘솔의 그림이 남아 있다. 새 그림이 오를 때까지 비치지 않게 하고, 화면은 그 뒤에 움직인다.
      if (!deps.showChatInactive && chatVeilTimer === null) veilChat(chatWindow);
      chatWindow.showInactive();
    }
    liftOverlay();
    startChatHits();
  };

  /** 투명 패널(좌·중·우 칸, 퀵 입력, 갑판)이 초점을 받거나 올라올 때도 바탕화면 아바타가 패널 뒤로 가지 않게 유지한다. */
  const liftOverlay = (): void => {
    const panel = activePanel();
    if (
      !overlayVisible
      || !overlayWindow
      || overlayWindow.isDestroyed()
      || !panel
      || panel.isDestroyed()
      || !panel.isVisible()
      || (talk.form === "chat" && overlayQuick === null)
    ) return;
    overlayWindow.moveTop?.();
  };

  const clearDeskGone = (): void => {
    if (deskGoneTimer !== null) clearTimeout(deskGoneTimer);
    deskGoneTimer = null;
  };

  /** 물러나는 움직임 없이 바로 비운다. */
  const dropDesk = (): void => {
    clearDeskGone();
    desk = DESK_CLOSED;
    deskDismissed = false;
    deskOutside = false;
    deskShape = { ...NO_DESK_SHAPE, heard: deskAskSeq };
    deskTalking = null;
    deskFlowOwner = null;
    deskAskAnchor = null;
  };

  /** 바탕화면에 나와 있는 캐릭터가 하나도 남지 않으면 좌측·중앙 칸과 복원 예정 상태를 함께 접는다. */
  const dismissDeskForEmptyDesktop = (): void => {
    deskKept = DESK_CLOSED;
    if (isDeskOpen()) {
      deskDismissed = true;
      moveDesk(DESK_CLOSED);
    }
  };

  const finishDeskGone = (): void => {
    if (deskGoneTimer === null) return;
    dropDesk();
    emitStateChanged();
    emitChatTargetChanged();
    // 다 물러났다. 퀵 입력이나 갑판이 남아 있으면 누를 수 있는 자리만 줄인다.
    if (!chatOpen && deckFoldTimer === null && foldTimer === null && quickFoldTimer === null) hideChatWindow();
    else startChatHits();
  };

  /** 두 칸은 오래 펼쳐 두고 여러 앱을 오간다. 열 때의 앱을 기억하지 않고, 접는 지금 마지막에 쓰던 앱을 물어 돌아간다. */
  const returnToLastApp = (): void => {
    previousFrontAppPid = null;
    if (platform !== "darwin" || deps.showChatInactive || !deps.captureFrontmostApp) return;
    void Promise.resolve().then(() => deps.captureFrontmostApp!()).then((pid) => {
      if (chatOpen || typeof pid !== "number") return;
      previousFrontAppPid = pid;
      restoreCapturedFrontmostApp();
    }).catch(() => undefined);
  };

  /** 투명한 창에 초점이 남아 있고 더 말할 것이 없으면 쓰던 앱에 돌려준다. */
  const giveFocusBack = (): void => {
    if (chatOpen || !chatWindow || chatWindow.isDestroyed() || !chatWindow.isFocused()) return;
    // macOS의 blur는 창을 내렸다가 다시 올려 남은 칸과 물러나는 칸이 깜빡인다. 쓰던 앱만 앞으로 부르면 초점은 따라간다.
    if (platform !== "darwin" && !passChatFocusBelow()) releaseChatFocus();
    returnToLastApp();
  };

  /** 사람이 말하거나 눌러 볼 것을 투명한 창에 띄웠다. 그 창에 초점을 준다. 한글 조합이 끊기지 않게 앱을 먼저 활성화한다. */
  const focusPanel = (): void => {
    if (deps.showChatInactive || !screen || !isAnyPanel(chatWindow) || chatWindow.isDestroyed() || !chatWindow.isVisible()) return;
    deps.activateApp?.();
    chatWindow.show();
    chatWindow.focus();
    liftOverlay();
  };

  const personKey = (person: CompanionDeskPerson): string => person.commodore ? commodoreKey(person.commodore) : "";

  /** 두 칸을 이 모습으로 펴고 접는다. 무엇을 보일지는 화면이 정한다. `returnFocus`가 거짓이면 사람이 이미 다른 곳을 골랐다. */
  const moveDesk = (next: DeskOpen, returnFocus = true, outside = false): void => {
    const was = desk;
    const hadLoose = hasLoose();
    // 물러나는 중에 접으라는 말이 한 번 더 올 수 있다. 창을 거두는 일은 그대로 남긴다.
    const leaving = deskGoneTimer !== null;
    desk = { left: next.left, center: next.center };
    deskOutside = outside;
    clearDeskGone();
    if (isDeskOpen()) {
      deskDismissed = false;
      showDeskWindow();
    } else if (leaving || was.left || was.center) deskGoneTimer = setTimeout(finishDeskGone, DESK_GONE_LIMIT_MS);
    if (was.center && !desk.center) {
      deskTalking = null;
      deskFlowOwner = null;
      if (pendingFlowRequest) notifyFlowClosed(screenConnectionId());
      startChatHits();
      lastEmittedPointer = null;
    }
    // 밖을 눌러 접은 창이나 접힌 칸에 초점이 남아 있다. 쓰던 앱에 돌려준다. 고정하지 않은 칸이 남았으면 쥐고 있어야 밖을 누른 것을 안다.
    // 고정한 가운데가 남았으면 거기서 글을 쓰던 중일 수 있어 그대로 둔다.
    if (returnFocus && !hasLoose() && !desk.center && (was.center || !isDeskOpen() || hadLoose)) giveFocusBack();
    if (talk.form === "quick") placeQuick();
    emitChatTargetChanged();
    emitStateChanged();
    if (was.center && !desk.center) pollOverlayPointer();
  };

  /** 두 칸 밖을 눌렀다. 고정하지 않은 칸을 모두 접는다. */
  const foldLoose = (returnFocus = true): void => {
    if (!hasLoose()) return;
    moveDesk({ left: desk.left && isPinned("left"), center: desk.center && isPinned("center") }, returnFocus, true);
  };

  /** 가운데 칸을 접는다. 왼쪽은 그대로 둔다. */
  const closeCenter = (returnFocus = true): void => {
    if (desk.center) moveDesk({ ...desk, center: false }, returnFocus);
  };

  /** 가운데 칸에서 읽고 있는 답은 캐릭터 곁에 다시 띄우지 않는다. */
  const clearReadWords = (): void => {
    if (deskTalking === null) return;
    const out = outCommodores.get(deskTalking);
    if (deskTalking === (talkCommodore ?? "")) talk = { ...talk, words: null };
    else if (deskTalking === "") admiralWords = null;
    else if (out) out.words = null;
  };

  /**
   * 퀵 입력이나 갑판을 접고 가운데 칸에 자리를 내준다. 제독이 나와 있지 않으면 접으면서 창을 숨기는데, 바로 다시 띄워도
   * macOS의 blur가 뒤늦게 와서 막 편 칸을 바깥을 누른 것으로 알고 접는다. 창을 숨기지 않고 그대로 이어 쓴다.
   */
  const yieldQuickToDesk = (): void => {
    deskFollows = true;
    try { closeChatInternal(true, false, stepAdmiralTalk({ ...talk, ways: false }, { type: "outside" })); }
    finally { deskFollows = false; }
  };

  /**
   * 가운데 칸에 그 사람의 대화나 플로우를 세운다. 바탕화면에 나와 있지 않은 사령관도 된다.
   * 콘솔이 열려 있으면 문서가 하나라 콘솔을 접고 편다.
   */
  const askDesk = (
    to: CompanionDeskAsk["to"],
    person: CompanionDeskPerson,
    extra: Pick<CompanionDeskAsk, "notice" | "ask" | "latest"> = {},
    anchor?: CompanionAnchor,
  ): void => {
    if (!sessionActive || quitting || disposed) return;
    if (talk.form === "chat") {
      if (screen?.console.deferFullScreenClose?.(() => { if (talk.form === "chat") askDesk(to, person, extra, anchor); })) return;
      closeChatInternal(true, false);
      if (chatClosing) {
        // 제독이 창에서 뛰어나오기를 기다리면 문서를 옮길 수 없다. 창을 바로 거두고 바탕화면의 제독이 제자리에 선다.
        resetAvatar();
        finishChatClose();
      }
    } else if (chatOpen) yieldQuickToDesk();
    deskConnectionId = fleetLeadConnectionId(person.commodore?.connectionId ?? null)
      ?? (to === "flow" ? fleetLeadConnectionId(pendingFlowRequest?.connectionId ?? null) : undefined)
      ?? serverConnectionId();
    deskAsk = { seq: ++deskAskSeq, to, person: person.commodore ?? { connectionId: serverConnectionId() }, ...extra };
    deskFlowOwner = to === "flow" ? person : null;
    deskAskAnchor = anchor ? { ...anchor } : null;
    // 화면이 따라오기 전까지 무엇을 세웠는지 먼저 적어 둔다.
    const { working: _before, ...shape } = deskShape;
    deskShape = { ...shape, view: to, talking: to === "talk" ? person : null };
    deskTalking = to === "talk" ? personKey(person) : null;
    clearReadWords();
    moveDesk({ ...desk, center: true });
    focusPanel();
  };

  /** 콘솔을 닫으면 열기 전에 펼쳐 두었던 칸이 돌아온다. 바탕화면에 나와 있는 캐릭터가 없으면 열지 않는다. */
  const restoreDesk = (): boolean => {
    const kept = deskKept;
    deskKept = DESK_CLOSED;
    carriedNonce = null;
    if (!(kept.left || kept.center) || !hasCompanionOut() || talk.form !== "away" || !sessionActive || quitting || disposed) return false;
    moveDesk(kept, false);
    if (kept.center || hasLoose()) focusPanel();
    return true;
  };

  /** 가운데 칸이 커지며 나오고 돌아갈 자리. 플로우는 그 칩이고, 나머지는 부른 캐릭터가 선 곳이다. */
  const deskOrigin = (): { readonly x: number; readonly y: number } | null => {
    const anchor = deskAskAnchor ?? visibleOverlayAnchor();
    if (!anchor || !placedRoom) return null;
    const area = openArea();
    const { x, y } = deskAsk?.to === "flow" ? computeAdmiralChips(area, fromArea(area, anchor)).flow : fromArea(area, anchor);
    return { x: x + area.x - placedRoom.x, y: y + workArea.y - placedRoom.y };
  };

  // Windows는 숨은 창을 전경에 남기기도 한다. 숨기기 전에 아직 전경일 때만 초점을 넘긴다.
  const passWindowFocusBelow = (target: CompanionChatWindowLike | null | undefined): boolean =>
    platform === "win32" && nativeDialogGuardDepth === 0 && !!target && !target.isDestroyed()
    && deps.passFocusBelow?.(target) === true;

  const passChatFocusBelow = (): boolean => passWindowFocusBelow(chatWindow);
  const passPanelFocusBelow = (): boolean => passWindowFocusBelow(activePanel());

  const releaseWindowFocus = (target: CompanionChatWindowLike | null | undefined): void => {
    if (!target || target.isDestroyed()) return;
    try {
      if (platform !== "win32") {
        target.blur();
      } else if (target.isFocused() && nativeDialogGuardDepth === 0) {
        // 최상위 창에서 바로 blur하면 작업 표시줄이나 오버레이가 입력을 받을 수 있다.
        // 일반 창 순서에서 포커스를 놓고, 재사용할 패널의 최상위 속성을 복구한다.
        target.setAlwaysOnTop(false);
        try {
          target.blur();
        } finally {
          applyPanelLayer();
        }
      }
    } catch {
      // 이미 포커스가 없을 수 있다.
    }
  };

  const releaseChatFocus = (): void => releaseWindowFocus(chatWindow);
  const releasePanelFocus = (): void => releaseWindowFocus(activePanel());

  /** 콘솔 창이 열려 있는 동안 투명 패널에 띄운 퀵 입력을 보여 주고 초점을 준다. */
  const presentOverlayQuick = (capture: Promise<void> | null): void => {
    const panel = activePanel();
    if (!panel || panel.isDestroyed()) return;
    const quietly = deps.showChatInactive || presentsQuietly;
    const waitForFrontmostCapture = capture
      ?? (platform === "darwin" && !deps.showChatInactive && !panel.isVisible() ? whenQuickDrawn() : null);
    chatShowGeneration += 1;
    const showGen = chatShowGeneration;
    chatPresentPending = waitForFrontmostCapture !== null;
    const present = (): void => {
      if (showGen === chatShowGeneration) chatPresentPending = false;
      if (showGen !== chatShowGeneration || overlayQuick === null || quitting || disposed || panel.isDestroyed()) return;
      if (quietly) {
        panel.showInactive();
      } else {
        deps.activateApp?.();
        const asked = platform === "win32" ? panel.getBounds() : null;
        panel.show();
        if (platform === "win32" && asked && !sameBounds(panel.getBounds(), asked)) panel.setBounds(asked);
        panel.focus();
      }
      liftOverlay();
      if (quickDrawnPendingShow && overlayQuick !== null) showQuick();
    };
    if (waitForFrontmostCapture !== null) {
      if (!panel.isVisible()) {
        panel.showInactive();
        liftOverlay();
      }
      void waitForFrontmostCapture.finally(present);
    } else present();
  };

  const saveOverlayQuickWords = (targetKey: string | null, words: AdmiralTalk["words"]): void => {
    if (targetKey === null) {
      talk = { ...talk, words };
      return;
    }
    const out = outCommodores.get(targetKey);
    if (out) out.words = words;
  };

  /** 콘솔 창을 건드리지 않고 투명 패널의 퀵 입력만 닫는다. */
  const closeOverlayQuick = (
    restoreFocus = true,
    next = overlayQuick ? stepAdmiralTalk({ ...overlayQuick.talk, ways: false }, { type: restoreFocus ? "close" : "console" }) : ADMIRAL_TALK_AWAY,
    emit = true,
  ): void => {
    if (overlayQuick === null) return;
    const prevCommodore = overlayQuick.commodore;
    const wasQuickMeasured = quickMeasured;
    const besideShown = prevCommodore === null ? admiralShown() : overlayVisible;
    saveOverlayQuickWords(prevCommodore, next.words);
    overlayQuick = null;
    chatShowGeneration += 1;
    chatPresentPending = false;
    cancelQuickShow();
    stopFold();
    stopQuickFold();
    const panel = activePanel();
    if (panel && !panel.isDestroyed()) {
      const folds = emit && next.words !== null && besideShown;
      const lowersQuick = !folds && emit && wasQuickMeasured && (prevCommodore !== null || !snoozed);
      const releases = !deps.showChatInactive && restoreFocus && !passPanelFocusBelow();
      foldReleases = folds && releases && platform === "win32";
      quickCloseReleases = lowersQuick && releases && platform === "win32";
      if (releases && !folds && !lowersQuick) releasePanelFocus();
      if (folds) {
        stopChatHits();
        applyChatHits();
        foldTimer = setTimeout(finishFold, WORDS_HANDOFF_MS);
      } else if (lowersQuick) {
        stopChatHits();
        quickFoldTimer = setTimeout(finishQuickFold, QUICK_CLOSE_MS);
        applyChatHits();
      } else {
        quickBubbles = [];
        quickBubbleVisuals = [];
        hideOverlayQuickPanel();
      }
    } else {
      quickBubbles = [];
      quickBubbleVisuals = [];
    }
    if (restoreFocus) restoreCapturedFrontmostApp();
    else previousFrontAppPid = null;
    applyOverlayPassthrough(true, true);
    clearOverlayHover();
    if (emit) {
      emitChatTargetChanged();
      emitStateChanged();
    }
  };

  /** 콘솔 창이 열려 있는 동안 투명 패널의 퀵 입력을 열거나 다른 아바타로 옮긴다. */
  const openOverlayQuick = (
    targetKey: string | null,
    nextTalk: AdmiralTalk,
    connectionId: string | null,
    anchor?: CompanionAnchor,
  ): void => {
    if (!sessionActive || quitting || disposed) return;
    workArea = resolveActiveWorkArea(false);
    if (!ensureScreen()) return;
    const targetHost = preferredPanelHost();
    activeOverlayQuickPanel = targetHost;
    screen?.hostQuickSlot?.(targetHost);
    const panel = activePanel();
    if (!screen || !panel || panel.isDestroyed()) return;
    for (const sibling of allPanels()) {
      if (sibling !== panel && sibling !== chatWindow && sibling.isVisible()) {
        try {
          if (platform === "darwin" && !deps.showChatInactive) sibling.setOpacity?.(0);
          sibling.hide();
        } catch {
          // 이미 숨겨졌을 수 있다.
        }
      }
    }
    const wasVisible = panel.isVisible() && overlayQuick !== null;
    const captureWait = !wasVisible && platform === "darwin" ? captureFrontmostBeforeActivate() : null;
    if (overlayQuick !== null && overlayQuick.commodore !== targetKey) {
      saveOverlayQuickWords(overlayQuick.commodore, overlayQuick.talk.words);
    }
    if (targetKey === null) talk = { ...talk, words: null };
    else {
      const incoming = outCommodores.get(targetKey);
      if (incoming) incoming.words = null;
    }
    stopFold();
    stopQuickFold();
    cancelQuickShow();
    overlayQuick = { talk: nextTalk, commodore: targetKey, connectionId };
    chatAnchor = anchor ? { ...anchor } : null;
    quickStage = "waiting";
    quickMeasured = false;
    quickHeight = QUICK_DEFAULT_HEIGHT;
    chatOverflow = NO_CHAT_OVERFLOW;
    quickBubbles = [];
    quickBubbleVisuals = [];
    const hidden = !panel.isVisible();
    if (!deps.showChatInactive && (hidden || wasVisible)) veilQuickPanel(panel);
    else if (platform === "darwin" && hidden && quickPanelVeilTimer === null) panel.setOpacity?.(1);
    placeQuick();
    clearOverlayHover();
    setChatBackgroundThrottling(false);
    presentOverlayQuick(captureWait);
    if (platform === "darwin") pointerWasPressed = deps.isPointerPressed?.() === true;
    startChatHits();
    emitStateChanged();
    emitChatTargetChanged();
  };

  /** 콘솔 창이 열려 있는 동안 퀵 입력에서 일어나는 일을 처리한다. 콘솔 창은 닫거나 옮기지 않는다. */
  const runOverlayQuickEvent = (
    event: AdmiralTalkEvent,
    targetKey: string | null,
    connectionId: string | null,
    anchor?: CompanionAnchor,
    holdsFocus = false,
  ): { readonly ok: true } => {
    if (!sessionActive || quitting || disposed) return { ok: true };
    if (event.type === "console") event = { type: "chat" };
    const sameTarget = overlayQuick !== null && overlayQuick.commodore === targetKey;
    if (event.type === "chat" || event.type === "toggle-chat" || event.type === "flow" || event.type === "planning") {
      if (overlayQuick !== null) {
        closeOverlayQuick(false, stepAdmiralTalk({ ...overlayQuick.talk, ways: false }, { type: "console" }), false);
      }
      if (targetKey !== null) {
        const out = outCommodores.get(targetKey);
        if (out) {
          out.words = null;
          emitChatTargetChanged();
          previousFrontAppPid = null;
          void Promise.resolve(deps.showMainWindow(out.commodoreId, undefined, out.connectionId)).catch((error: unknown) => {
            deps.log?.(`companion commodore open failed: ${error instanceof Error ? error.message : String(error)}`);
          });
        }
        return { ok: true };
      }
      if (event.type === "planning" || event.type === "flow") {
        return runAdmiralTalk(event, { connectionId, ...(anchor ? { anchor } : {}) });
      }
      previousFrontAppPid = null;
      const targetConnectionId = connectionId ?? serverConnectionId();
      void Promise.resolve(
        deps.showMainWindow(undefined, undefined, targetConnectionId ?? undefined, { surface: "admiral" }),
      ).catch((error: unknown) => {
        deps.log?.(`companion admiral open failed: ${error instanceof Error ? error.message : String(error)}`);
      });
      return { ok: true };
    }
    const existingWords = targetKey === null ? talk.words : outCommodores.get(targetKey)?.words ?? null;
    const baseTalk: AdmiralTalk = sameTarget ? overlayQuick!.talk : { ...ADMIRAL_TALK_AWAY, words: existingWords };
    const next = stepAdmiralTalk(baseTalk, event);
    if (next === baseTalk && sameTarget) return { ok: true };
    if (next.form === "away") {
      if (sameTarget) closeOverlayQuick(admiralTalkReturnsFocus(event) || holdsFocus, next);
      else if (BESIDE_ADMIRAL.has(event.type)) {
        saveOverlayQuickWords(targetKey, next.words);
        emitChatTargetChanged();
      }
      return { ok: true };
    }
    if (next.form !== "quick") return { ok: true };
    if (sameTarget && overlayQuick!.talk.selectionNonce === next.selectionNonce) {
      overlayQuick = { ...overlayQuick!, talk: next };
      emitChatTargetChanged();
      return { ok: true };
    }
    openOverlayQuick(targetKey, next, connectionId, anchor);
    return { ok: true };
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
    if (talk.form === "chat") {
      if (overlayQuick === null) {
        hideOverlayQuickPanel();
        if (shouldRelease) releasePanelFocus();
        emitChatTargetChanged();
      }
      return;
    }
    if (!chatOpen && deckFoldTimer === null && foldTimer === null) {
      hideChatWindow();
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
    if (talk.form === "chat") {
      if (foldReleases) releasePanelFocus();
      setTimeout(() => { if (overlayQuick === null && foldTimer === null && quickFoldTimer === null) hideOverlayQuickPanel(); }, DRAWN_MS * 2);
      return;
    }
    if (foldReleases) releaseChatFocus();
    // 안쪽이 스스로 비운 뒤에 숨긴다. 그림이 남은 채 숨기면 다음에 뜰 때 비친다.
    setTimeout(() => { if (!chatOpen && foldTimer === null && quickFoldTimer === null) hideChatWindow(); }, DRAWN_MS * 2);
  };

  /** 끄는 제독을 따라 다른 모니터로 간다. */
  const crossToDisplay = (target: CompanionDisplayInfo): void => {
    crossedDisplay = true;
    clearLiveOverlayAnchor();
    activeDisplayId = target.id;
    // 끄는 중에 화면 구성이 바뀌어도 앞서 고른 모니터로 되돌아가지 않는다.
    pinnedDisplayId = target.id;
    pinnedDisplayLabel = target.label;
    workArea = normalizeWorkArea(target.workArea);
    // 옮긴 직후 한 장은 옛 자리로 그린 그림이다. 새 자리에 그릴 때까지 비춰 보이지 않게 한다.
    if (overlayVeilTimer !== null) clearTimeout(overlayVeilTimer);
    overlayWindow?.setOpacity?.(0);
    overlayVeilTimer = setTimeout(unveilOverlay, DISPLAY_DRAWN_TIMEOUT_MS);
    placeOverlay();
    if (panelStays()) placeDesk();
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

  /** 갑판이 다 내려갔다. 바탕화면의 제독을 다시 세우고 창을 거둔다. */
  const finishDeckFold = (): void => {
    if (deckFoldTimer === null) return;
    endDeckFold();
    emitStateChanged();
    // 제독이 그려지기 전에 창을 거두면 한 번 깜빡인다.
    setTimeout(() => {
      if (!chatOpen && deckFoldTimer === null) hideChatWindow();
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

  const stopChatClose = (): void => {
    if (chatCloseTimer !== null) clearTimeout(chatCloseTimer);
    chatCloseTimer = null;
    chatClosing = null;
  };

  /** 제독이 창에서 떠났거나 데려올 제독이 없다. 창을 거두고 쓰던 앱에 초점을 돌려준다. */
  const finishChatClose = (): void => {
    if (chatClosing === null) return;
    const { connectionId, releases } = chatClosing;
    stopChatClose();
    // 일반 창은 초점을 넘기는 순간 다른 앱에 가려진다. 제독이 떠난 뒤에 넘긴다.
    if (releases) passChatFocusBelow();
    hideChatWindow();
    const keepsCenter = deskKept.center;
    deskConnectionId = connectionId ?? deskConnectionId;
    notifyFlowClosed(connectionId);
    // 펼쳐 둔 칸이 돌아오면 그 모습을 한 번만 알린다. 빈 화면을 먼저 알리면 가운데에 이어 둔 것을 화면이 내려놓는다.
    if (!restoreDesk()) {
      // 숨는 창은 잠시 더 보인다. 다음에 열 때까지 빈자리를 그대로 둔다.
      emitStateChanged();
      emitChatTargetChanged();
    }
    if (releases && !keepsCenter) restoreCapturedFrontmostApp();
    lastEmittedPointer = null;
    pollOverlayPointer();
  };

  /** 창을 접는다. 답을 기다리는 말처럼 접힌 뒤에도 남는 것은 `next`에 있다. */
  const closeChatInternal = (
    emit = true,
    restoreFocus = true,
    // 창을 거두는 경로다. 포커스를 넘긴 뒤에는 콘솔로 돌아갈 때처럼 못 본 답을 남긴다.
    next = stepAdmiralTalk({ ...talk, ways: false }, { type: restoreFocus ? "close" : "console" }),
    afterFullScreen = false,
  ): void => {
    if (!afterFullScreen && talk.form === "chat" && !quitting && !disposed) {
      const generation = chatShowGeneration;
      if (screen?.console.deferFullScreenClose?.(() => {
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
    const prevConnectionId = chatConnectionId;
    const besideShown = talkCommodore === null ? admiralShown() : overlayVisible;
    const lowersDeck = emit && wasOpen && prevForm === "deck" && besideShown;
    const lowersChat = emit && wasOpen && prevForm === "chat";
    const wasQuickMeasured = quickMeasured;
    const keepsPanel = !lowersChat && panelStays() && !hiddenByFullScreen && screen !== null && chatWindow === screen.panel;
    const keepsPanelFocus = keepsPanel && (desk.center || hasLoose());
    const shouldRestoreFocus = restoreFocus && !keepsPanelFocus;
    if (chatWindow && !chatWindow.isDestroyed()) {
      const folds = !lowersDeck && !lowersChat && emit && wasOpen && next.words !== null && besideShown;
      const lowersQuick = !lowersDeck && !lowersChat && !folds && emit && wasOpen && prevForm === "quick" && wasQuickMeasured && (talkCommodore !== null || !snoozed);
      const releases = !deps.showChatInactive && shouldRestoreFocus && wasOpen && (lowersChat || !passChatFocusBelow());
      resetChatSelection(next);
      foldReleases = folds && releases && platform === "win32";
      quickCloseReleases = lowersQuick && releases && platform === "win32";
      // macOS에서 세 칸이 남아 있는 동안 panel.blur()를 부르면 창을 내렸다 올려 남은 칸이 깜빡인다(#4532).
      if (releases && !folds && !lowersChat && !lowersQuick && !(platform === "darwin" && keepsPanel)) releaseChatFocus();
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
        // 갑판이 내려가는 동안 창을 남긴다. 누르는 것은 이미 뒤 앱의 것이다.
        stopChatHits();
        deckFoldTimer = setTimeout(finishDeckFold, DECK_FOLD_LIMIT_MS);
        applyChatHits();
      } else if (lowersChat) {
        chatClosing = { connectionId: prevConnectionId, releases };
        finishChatClose();
      } else {
        quickBubbles = [];
        quickBubbleVisuals = [];
        endDeckFold();
        hideChatWindow();
      }
    } else {
      resetChatSelection(next);
      quickBubbles = [];
      quickBubbleVisuals = [];
    }
    // macOS에서는 app.hide()를 호출하면 app.isHidden()=true가 되어 overlayWindow까지 OS 레벨에서
    // 함께 숨겨지므로(showInactive로도 복구되지 않음) app.hide()를 쓰지 않고 chatWindow.blur()+hide() 후
    // 직전 전면 앱 PID를 활성화해 바탕화면 오버레이 가시를 유지하면서 OS 포커스만 복원한다.
    if (wasOpen && shouldRestoreFocus && !lowersChat) {
      restoreCapturedFrontmostApp();
    } else if (!shouldRestoreFocus) {
      previousFrontAppPid = null;
    }
    // 대화를 닫으면 오버레이도 기본 클릭 통과로 되돌리고 모든 플랫폼에서 호버 이름표 잔상을 정리한다.
    applyOverlayPassthrough(true, true);
    clearOverlayHover();
    if (emit && wasOpen) {
      emitChatTargetChanged();
      emitStateChanged();
      if (!lowersChat) notifyFlowClosed(prevConnectionId);
    } else {
      flowOpen = false;
      pendingFlowRequest = null;
    }
  };

  /** 켜져 있는 동안 여는 콘솔은 앱을 앞으로 가져오지 않는다. 사람은 하던 일을 계속한다. */
  let presentsQuietly = false;
  const presentChat = (capture: Promise<void> | null): void => {
    const quietly = deps.showChatInactive || presentsQuietly;
    // 앱을 활성화하는 동안에는 그리기가 밀린다. macOS의 숨은 퀵 입력은 투명한 채 먼저 그린 뒤에 활성화해야 일찍 보인다.
    const waitForFrontmostCapture = capture
      ?? (platform === "darwin" && !deps.showChatInactive && talk.form === "quick" && chatWindow && !chatWindow.isDestroyed() && !chatWindow.isVisible() ? whenQuickDrawn() : null);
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
      if (quietly) {
        chatWindow.showInactive();
      } else {
        // 한글 조합이 끊기지 않게 앱을 활성화한 뒤 입력 초점을 준다.
        deps.activateApp?.();
        const asked = platform === "win32" ? chatWindow.getBounds() : null;
        chatWindow.show();
        if (platform === "win32") {
          // Windows는 사람의 입력 없이 연 창에 초점을 주지 않고 뒤에 두기도 한다. 층을 한 번 올렸다 내려 보통 창들의 맨 앞에 둔다.
          if (talk.form === "chat") {
            chatWindow.setAlwaysOnTop(true, "floating");
            chatWindow.setAlwaysOnTop(false);
          } else if (asked && !sameBounds(chatWindow.getBounds(), asked)) {
            // 숨어 있는 동안 새로 붙은 모니터로 옮긴 창을 Windows가 주 모니터에 띄울 때가 있다.
            chatWindow.setBounds(asked);
          }
        }
        chatWindow.focus();
      }
      if (isAnyPanel(chatWindow)) liftOverlay();
      if (quickDrawnPendingShow && talk.form === "quick") showQuick();
    };
    if (waitForFrontmostCapture !== null) {
      // macOS는 숨은 패널에서도 drawn을 보낸다. 직전 앱의 초점은 그대로 두고,
      // 투명한 패널을 먼저 띄워 새 화면이 처음부터 그 패널에 그려지게 한다.
      if (talk.form === "quick" && chatWindow && !chatWindow.isDestroyed() && !chatWindow.isVisible()) {
        chatWindow.showInactive();
        if (isAnyPanel(chatWindow)) liftOverlay();
      }
      void waitForFrontmostCapture.finally(present);
    } else present();
  };

  const bindChat = (): void => {
    unbindScreenListeners?.();
    unbindScreenListeners = null;
    const bound = screen = deps.getScreen();
    const wantPanel = talk.form === "quick" || talk.form === "deck" || (talk.form === "away" && isDeskOpen());
    const initialHost: "console" | "panel" | "fullscreen-panel" = wantPanel
      ? (talk.form === "away" ? "panel" : preferredPanelHost())
      : "console";
    chatWindow = initialHost === "console"
      ? bound.console
      : initialHost === "fullscreen-panel" && bound.fullScreenPanel && !bound.fullScreenPanel.isDestroyed()
        ? bound.fullScreenPanel
        : bound.panel;
    bound.host(chatWindow === bound.console ? "console" : chatWindow === bound.fullScreenPanel ? "fullscreen-panel" : "panel");
    chatPassthrough = false;
    applyPanelLayer();
    let toldAt = 0;
    const onMouse = (mouse: unknown): void => {
      if (bound !== screen) return;
      const { type } = mouse as { readonly type?: string };
      // 이미 초점이 있는 창도 누를 때마다 맨 앞으로 올라온다. 그때는 초점 알림이 없다.
      if (type === "mouseDown" || type === "mouseUp") {
        if (isAnyPanel(chatWindow, bound) || overlayQuick !== null) liftOverlay();
        return;
      }
      // 커서가 같은 앱의 이 창으로 들어오면 제독 창은 떠난 줄 모른다. macOS는 커서를 직접 읽어 안다.
      if (platform !== "win32" || (type !== "mouseMove" && type !== "mouseEnter") || now() - toldAt < 100) return;
      toldAt = now();
      clearOverlayHover();
    };
    const onWebContentsMouse = (_event: unknown, mouse: unknown): void => onMouse(mouse);
    bound.webContents.on("before-mouse-event", onWebContentsMouse);
    stopQuickMouseWatch?.();
    stopQuickMouseWatch = bound.onQuickMouseEvent?.(onMouse) ?? null;
    const panels = allPanels(bound);
    const cleanups: Array<() => void> = [];
    for (const boundPanel of panels) {
      const onPanelFocus = (): void => {
        if (bound === screen && (isAnyPanel(chatWindow, bound) || overlayQuick !== null)) liftOverlay();
      };
      const onPanelMoved = (): void => {
        if (bound !== screen || chatWindow !== boundPanel || boundPanel.isDestroyed()) return;
        // 모니터 배치가 바뀌면 macOS가 창을 예전 자리로 되돌린다. 작업 영역은 그대로라 다른 알림이 오지 않는다.
        const { x, y } = boundPanel.getBounds();
        if (platform === "darwin" && talk.form === "deck" && (x !== workArea.x || y !== workArea.y)) placeDeck();
        else applyChatHits();
      };
      const onPanelClosed = (): void => {
        if (screen !== bound || quitting || disposed) return;
        if (quickPanelVeilTimer !== null) clearTimeout(quickPanelVeilTimer);
        quickPanelVeilTimer = null;
        stopChatHits();
        stopFold();
        stopQuickFold();
        clearDeskGone();
        endDeckFold();
        cancelQuickShow();
        if (activePanel() === boundPanel) overlayQuick = null;
        quickBubbles = [];
        quickBubbleVisuals = [];
        if (chatWindow === boundPanel) {
          if (chatVeilTimer !== null) clearTimeout(chatVeilTimer);
          chatVeilTimer = null;
          chatWindow = null;
          if (talk.form !== "chat" && talk.form !== "away") {
            resetChatSelection(stepAdmiralTalk({ ...talk, ways: false }, { type: "outside" }));
          }
          if (isDeskOpen()) dropDesk();
        }
        applyOverlayPassthrough(true, true);
        clearOverlayHover();
        emitChatTargetChanged();
        emitStateChanged();
      };
      boundPanel.on("focus", onPanelFocus);
      boundPanel.on("moved", onPanelMoved);
      boundPanel.once("closed", onPanelClosed);
      cleanups.push(() => {
        if (boundPanel.isDestroyed()) return;
        boundPanel.removeListener?.("focus", onPanelFocus);
        boundPanel.removeListener?.("moved", onPanelMoved);
        boundPanel.removeListener?.("closed", onPanelClosed);
      });
    }
    stopConsoleObstacleWatch?.();
    stopConsoleObstacleWatch = bindConsoleObstacleWatch(bound.console, () => {
      if (screen !== bound || quitting || disposed) return;
      syncConsoleObstacle();
    });
    for (const created of [bound.console, ...panels]) {
      // 파일 선택 등 창에 딸린 시트(macOS)나 부모를 비활성화하는 모달은 외부 전환이 아니다.
      let sheetOpen = false;
      const onSheetBegin = (): void => { sheetOpen = true; };
      const onSheetEnd = (): void => { sheetOpen = false; };
      const onBlur = (): void => {
        if (screen !== bound || quitting || disposed || created.isDestroyed()) return;
        if (nativeDialogGuardDepth > 0 || sheetOpen || created.isEnabled?.() === false) return;
        // 콘솔이 열린 채 투명 패널에 띄운 퀵 입력에서 바깥(콘솔이나 다른 앱)을 눌렀다.
        if (isAnyPanel(created, bound) && talk.form === "chat" && overlayQuick !== null) {
          closeOverlayQuick(false, stepAdmiralTalk({ ...overlayQuick.talk, ways: false }, { type: "outside" }));
          return;
        }
        // 문서를 다른 창으로 옮기며 초점이 넘어간 것은 바깥이 아니다.
        if (created !== chatWindow || (!chatOpen && !isDeskOpen())) return;
        foldLoose(false);
        if (!chatOpen) return;
        // 바깥을 눌렀다. 사용자가 선택한 창에 포커스를 남기고, 이전 앱을 다시 활성화하지 않는다.
        runTalk({ type: "outside" });
        chatLeft = talk.form === "chat";
      };
      created.on("sheet-begin", onSheetBegin);
      created.on("sheet-end", onSheetEnd);
      created.on("blur", onBlur);
      cleanups.push(() => {
        if (created.isDestroyed()) return;
        created.removeListener?.("sheet-begin", onSheetBegin);
        created.removeListener?.("sheet-end", onSheetEnd);
        created.removeListener?.("blur", onBlur);
      });
    }
    const onDidFinishLoad = (): void => {
      if (screen !== bound || !chatWindow || chatWindow.isDestroyed()) return;
      // 첫 선택·로드 중 재선택 경합 보완: 부트스트랩 이후 변경된 최신 선택 대상을 즉시 재전달한다.
      emitStateChanged();
      emitChatTargetChanged();
      if (!deps.showChatInactive && !chatPresentPending && chatOpen && !quitting && !disposed && chatWindow.isVisible()) {
        chatWindow.focus();
      }
    };
    const onRenderProcessGone = (): void => {
      if (screen !== bound || quitting || disposed) return;
      stopChat();
      resetChatSelection();
      flowOpen = false;
      pendingFlowRequest = null;
      emitChatTargetChanged();
      emitStateChanged();
    };
    const onConsoleClosed = (): void => {
      if (screen !== bound) return;
      unbindScreenListeners?.();
      unbindScreenListeners = null;
      screen = null;
      chatWindow = null;
      stopChat();
      resetChatSelection();
    };
    bound.webContents.on("did-finish-load", onDidFinishLoad);
    bound.webContents.on("render-process-gone", onRenderProcessGone);
    bound.console.once("closed", onConsoleClosed);
    unbindScreenListeners = () => {
      for (const cleanup of cleanups) cleanup();
      if (!bound.console.isDestroyed()) {
        bound.console.removeListener?.("closed", onConsoleClosed);
      }
      if (!bound.webContents.isDestroyed()) {
        bound.webContents.removeListener?.("before-mouse-event", onWebContentsMouse);
        bound.webContents.removeListener?.("did-finish-load", onDidFinishLoad);
        bound.webContents.removeListener?.("render-process-gone", onRenderProcessGone);
      }
    };
  };

  const ensureAndShowChatWindow = (
    waitForFrontmostCapture: Promise<void> | null = null,
    consoleSource: "last" | "admiral" = "admiral",
  ): void => {
    if (!sessionActive || quitting || disposed || !chatOpen) return;
    workArea = resolveActiveWorkArea(false);

    if (!ensureScreen()) return;
    if (!chatWindow || chatWindow.isDestroyed() || !screen) return;
    stopFold();
    stopQuickFold();
    const onConsole = talk.form === "chat";
    const hidden = !chatWindow.isVisible();
    // 숨은 창에는 지난번 그림이 남아 있다. 새로 그릴 때까지 비치게 두고, 그동안에도 글은 받는다.
    if (!deps.showChatInactive && hidden && chatVeilTimer === null) veilChat(chatWindow);
    else if (platform === "darwin" && hidden && chatVeilTimer === null && deckVeilTimer === null) chatWindow.setOpacity?.(1);
    if (talk.form === "deck") placeDeck();
    else if (talk.form === "quick") placeQuick();
    else if (hidden && !mainWindowMinimized) placeConsole(consoleSource);

    // 채팅창이 열리거나 이동할 때 오버레이 호버 이름표 잔상을 즉시 정리한다.
    clearOverlayHover();
    setChatBackgroundThrottling(false);
    presentChat(waitForFrontmostCapture);
    if (platform === "darwin" && !onConsole) pointerWasPressed = deps.isPointerPressed?.() === true;
    startChatHits();
    // 문서가 떠난 창은 비어 있다. 새 창이 초점을 받은 뒤에 거둔다.
    for (const candidate of [screen.console, ...allPanels(screen)]) {
      if (candidate === chatWindow || candidate.isDestroyed() || !candidate.isVisible()) continue;
      if (candidate === screen.console) rememberConsole();
      candidate.hide();
    }

    // 아직 불러오는 중인 대화 창은 bootstrap + did-finish-load로 최신 대상을 받는다.
    // 카드가 그려졌는지를 먼저 알려야 오버레이가 제독 곁의 말을 일찍 거두지 않는다.
    emitStateChanged();
    emitChatTargetChanged();
  };

  const stopSession = (): void => {
    for (const out of outCommodores.values()) if (out.timer !== null) clearTimeout(out.timer);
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
    { connectionId = chatConnectionId ?? resolveAllowedConnectionId(), anchor, holdsFocus = false, consoleSource = "admiral", fromDesktop = false }: {
      readonly connectionId?: string | null;
      readonly anchor?: CompanionAnchor;
      /** 초점이 아직 채팅 창에 있다. 닫으면서 쓰던 앱으로 돌려준다. */
      readonly holdsFocus?: boolean;
      /** 콘솔을 열 때 어느 모니터를 따를지. 제독을 거치면 제독 모니터, Dock·트레이면 마지막 콘솔 모니터다. */
      readonly consoleSource?: "last" | "admiral";
      /** 바탕화면의 제독을 눌러 온 일이다. 콘솔이 열려 있으면 사령관처럼 콘솔의 제독 대화로 간다. */
      readonly fromDesktop?: boolean;
    } = {},
  ): { readonly ok: true } => {
    if (!sessionActive || quitting || disposed) return { ok: true };
    if (event.type === "console") event = { type: "chat" };
    if (talk.form === "chat" && chatWindow && !chatWindow.isDestroyed()) {
      if (fromDesktop && (event.type === "press" || event.type === "words")) {
        return runOverlayQuickEvent(event, null, connectionId ?? serverConnectionId(), anchor, holdsFocus);
      }
      if (fromDesktop && event.type === "toggle-chat") {
        if (overlayQuick !== null) {
          closeOverlayQuick(false, stepAdmiralTalk({ ...overlayQuick.talk, ways: false }, { type: "console" }), false);
        }
        if (talk.words && talk.words.phase !== "sent") {
          talk = { ...talk, words: null };
          emitChatTargetChanged();
        }
        previousFrontAppPid = null;
        const targetConnectionId = connectionId ?? serverConnectionId();
        void Promise.resolve(
          deps.showMainWindow(undefined, undefined, targetConnectionId ?? undefined, { surface: "admiral" }),
        ).catch((error: unknown) => {
          deps.log?.(`companion admiral open failed: ${error instanceof Error ? error.message : String(error)}`);
        });
        return { ok: true };
      }
      if (BESIDE_ADMIRAL.has(event.type) && overlayQuick !== null && overlayQuick.commodore === null) {
        return runOverlayQuickEvent(event, null, connectionId ?? serverConnectionId(), anchor, holdsFocus);
      }
      const calls = event.type === "summon" || event.type === "press" || event.type === "toggle-chat";
      if (calls && (!chatWindow.isFocused() || mainWindowMinimized)) {
        // 채팅은 다른 창 뒤에 있거나 최소화돼 있을 수 있다. 닫지 않고 앞으로 꺼낸다.
        presentChat(captureFrontmostBeforeActivate());
        return { ok: true };
      }
    }
    const before = talk;
    const wasOpen = hasOpenChat();
    const movesServer = chatConnectionId !== null && connectionId !== chatConnectionId;
    const step = movesServer ? stepAdmiralTalkElsewhere : stepAdmiralTalk;
    // 콘솔이 최소화됐거나 다른 앱 뒤에 있을 때 온 답은 바탕화면 제독 곁에 보인다. 콘솔은 열린 채다.
    const next = BESIDE_ADMIRAL.has(event.type) && before.form === "chat" && !movesServer && admiralShown() && (mainWindowMinimized || chatLeft)
      ? besideAdmiral(before, event)
      : BESIDE_ADMIRAL.has(event.type) && deskTalking === (talkCommodore ?? "") && before.form === "away"
      ? { ...before, words: null }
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
    // 전체 화면을 먼저 풀지 않으면 문서가 떠난 빈 화면이 남는다.
    if (before.form === "chat" && next.form !== "chat" && screen?.console.deferFullScreenClose?.(() => {
      if (talk.form === "chat") runTalk(event, { connectionId, ...(anchor ? { anchor } : {}), holdsFocus, consoleSource, fromDesktop });
    })) return { ok: true };
    // 창 생성/로드 전에 권위 상태를 먼저 갱신해 첫 선택·재선택 부트스트랩 경합을 제거한다.
    const captureWait = !wasOpen && platform === "darwin" ? captureFrontmostBeforeActivate() : null;
    if (next.form === "deck" && before.form !== "deck") deckFrom = wasOpen && before.form === "quick" ? quickBoundsInWorkArea() : null;
    // 다시 펴는 갑판은 내려가던 것을 이어받는다.
    if (deckFoldTimer !== null) endDeckFold();
    const reopening = chatClosing && next.form === "chat";
    if (reopening) stopChatClose();
    else finishChatClose();
    // 갑판은 가운데 칸을 대신한다. 퀵 입력은 가운데 칸을 닫지 않고 그 곁에 함께 뜬다. 콘솔은 보던 것을 이어받으므로 그대로 둔다.
    if (next.form === "deck") closeCenter(false);
    setTalk(next);
    if (next.form !== "deck") chatPlanning = false;
    if (next.form !== "quick") {
      quickBubbles = [];
      quickBubbleVisuals = [];
    }
    chatConnectionId = connectionId;
    if (next.form === "chat") lastScreenConnectionId = connectionId;
    // 새로 고른 것이 없으면 창을 띄우지 않는다. 최소화한 동안 제독에 올리거나 답이 와도 창은 그대로다.
    if (before.form === next.form && before.selectionNonce === next.selectionNonce) {
      emitChatTargetChanged();
      // 바탕화면의 제독도 새 서버를 따라간다.
      if (movesServer) emitStateChanged();
      return { ok: true };
    }
    // 퀵 입력이 열린 채 채팅으로 넓어져도 연 순간의 제독 곁에 선다.
    if (anchor && !(wasOpen && before.form === "quick")) chatAnchor = { ...anchor };
    // 앞 앱을 알아보느라 아직 뜨지 않은 창도 연 것이다. 그사이 온 소식이 제독의 자리를 지우지 않게 한다.
    else if (!wasOpen && before.form === "away" && !reopening) chatAnchor = null;
    // 이미 초점을 가진 창이다. 다시 띄우지 않아야 짓던 글자가 끊기지 않는다.
    if (wasOpen && before.form === "quick" && next.form === "deck" && !movesServer) {
      placeDeck();
      emitChatTargetChanged();
      emitStateChanged();
      return { ok: true };
    }
    if (!wasOpen) {
      quickHeight = QUICK_DEFAULT_HEIGHT;
      chatOverflow = NO_CHAT_OVERFLOW;
      quickBubbles = [];
      quickBubbleVisuals = [];
    }
    ensureAndShowChatWindow(captureWait, consoleSource);
    return { ok: true };
  };

  /** 퀵 입력 하나를 제독과 꺼낸 사령관들이 번갈아 쓴다. 떠나는 쪽의 말은 제 곁에 남는다. */
  const handTalk = (next: string | null): void => {
    if (next === talkCommodore) return;
    const from = talkCommodore === null ? null : outCommodores.get(talkCommodore);
    if (talkCommodore === null) admiralWords = talk.words;
    else if (from) from.words = talk.words;
    talkCommodore = next;
    talk = { ...talk, words: next === null ? admiralWords : outCommodores.get(next)?.words ?? null };
  };

  /** 다른 이의 퀵 입력이나 갑판을 접고 자리를 넘긴다. 쓰던 앱은 나중에 닫을 때 되살린다. */
  const takeTalk = (next: string | null): void => {
    if (next === talkCommodore) return;
    if (chatOpen) {
      const pid = previousFrontAppPid;
      closeChatInternal(true, false, stepAdmiralTalk({ ...talk, ways: false }, { type: "outside" }));
      previousFrontAppPid = pid;
    }
    handTalk(next);
  };

  /** 제독에게서 일어난 일. 사령관의 퀵 입력이 떠 있으면 콘솔은 그대로 이어받고, 나머지는 접은 뒤에 연다. */
  const runAdmiralTalk: typeof runTalk = (event, options) => {
    if (talkCommodore !== null) {
      if (BESIDE_ADMIRAL.has(event.type)) {
        admiralWords = deskTalking === "" ? null : stepAdmiralTalk({ ...ADMIRAL_TALK_AWAY, words: admiralWords }, event).words;
        emitChatTargetChanged();
        return { ok: true };
      }
      if (event.type === "ways" || event.type === "outside" || event.type === "close") return { ok: true };
      if (event.type === "flow" || (event.type === "chat" && event.mode !== "plan")) handTalk(null);
      else takeTalk(null);
    }
    return runTalk(event, options);
  };

  /** 콘솔로 옮겨야 하는 사건인가. 콘솔이 열려 있어도 바탕화면 아바타 클릭(`press`/`words`/`pick`)은 퀵 입력을 연다. */
  const commodoreTalksInConsole = (event: AdmiralTalkEvent): boolean =>
    event.type === "chat" || event.type === "toggle-chat" || event.type === "console";

  /** 바탕화면에서 고른 말이면 콘솔 대신 가운데 칸이 받는다. 받았으면 `true`다. */
  const talksInCenter = (event: AdmiralTalkEvent, person: CompanionDeskPerson, fromScreen: boolean, anchor?: CompanionAnchor): boolean => {
    // 바탕화면 아바타를 두 번 누르거나 「모두 보기」를 눌렀을 때만 가운데 칸에서 대화를 연다. 한 번 누르면 가운데 칸이 열려 있어도 퀵 입력을 띄운다.
    if (event.type === "toggle-chat") askDesk("talk", person, {}, anchor);
    else if (event.type === "chat" && event.mode !== "plan" && (!fromScreen || talk.form !== "chat")) {
      askDesk("talk", person, {
        ...(event.notice ? { notice: event.notice } : {}),
        ...(event.openAsk || event.mode === "ask" ? { ask: true as const } : {}),
        // 말풍선의 「모두 보기」다. 화면이 연 것은 어디를 볼지 화면이 이미 정했다.
        ...(event.mode === "chat" && !fromScreen ? { latest: true as const } : {}),
      }, anchor);
    } else if (event.type === "pick" && deskTalking !== null && deskTalking === personKey(person) && !chatOpen) askDesk("talk", person, { notice: event.notice }, anchor);
    else return false;
    return true;
  };

  /** 꺼낸 사령관에게서 일어난 일. */
  const runCommodoreTalk = (out: OutCommodore, event: AdmiralTalkEvent, anchor?: CompanionAnchor, holdsFocus = false): { readonly ok: true } => {
    const key = commodoreKey(out);
    const speaking = talkCommodore === key;
    const speakingInOverlay = overlayQuick !== null && overlayQuick.commodore === key;
    if (event.type === "sent" || BESIDE_ADMIRAL.has(event.type)) {
      if (deskTalking === key && !chatOpen) return { ok: true };
      if (speakingInOverlay) return runOverlayQuickEvent(event, key, out.connectionId, anchor, holdsFocus);
      if (speaking) return runTalk(event, { connectionId: out.connectionId });
      const { words } = stepAdmiralTalk({ ...ADMIRAL_TALK_AWAY, words: out.words }, event);
      // 콘솔에서 읽고 있는 답은 바탕화면에 다시 띄우지 않는다.
      out.words = words?.phase === "reply" && isReadingCommodore(key) ? null : words;
      emitChatTargetChanged();
      return { ok: true };
    }
    if (event.type === "outside" || event.type === "close" || event.type === "ways" || event.type === "shown") {
      if (speakingInOverlay) return runOverlayQuickEvent(event, key, out.connectionId, anchor, holdsFocus);
      return speaking ? runTalk(event, { connectionId: out.connectionId, holdsFocus }) : { ok: true };
    }
    if (event.type !== "press" && event.type !== "words" && event.type !== "pick" && !commodoreTalksInConsole(event)) return { ok: true };
    const reachable = resolveAllowedConnectionId(out.connectionId) !== null;
    if (!reachable || commodoreTalksInConsole(event)) {
      if (speakingInOverlay) {
        closeOverlayQuick(false, stepAdmiralTalk({ ...overlayQuick!.talk, ways: false }, { type: "console" }), false);
      }
      if (speaking) talk = { ...talk, words: null };
      else out.words = null;
      emitChatTargetChanged();
      // 닿지 않는 서버의 사령관이면 콘솔만 꺼낸다. 다시 연결하는 길이 거기에 있다.
      previousFrontAppPid = null;
      void Promise.resolve(reachable ? deps.showMainWindow(out.commodoreId, undefined, out.connectionId) : deps.showMainWindow()).catch((error: unknown) => {
        deps.log?.(`companion commodore open failed: ${error instanceof Error ? error.message : String(error)}`);
      });
      return { ok: true };
    }
    if (talk.form === "chat") {
      if (event.type === "press" || event.type === "words") {
        return runOverlayQuickEvent(event, key, out.connectionId, anchor, holdsFocus);
      }
      if (speakingInOverlay) {
        closeOverlayQuick(false, stepAdmiralTalk({ ...overlayQuick!.talk, ways: false }, { type: "console" }), false);
      }
      out.words = null;
      emitChatTargetChanged();
      previousFrontAppPid = null;
      void Promise.resolve(deps.showMainWindow(out.commodoreId, undefined, out.connectionId)).catch((error: unknown) => {
        deps.log?.(`companion commodore open failed: ${error instanceof Error ? error.message : String(error)}`);
      });
      return { ok: true };
    }
    takeTalk(key);
    return runTalk(event, { connectionId: out.connectionId, ...(anchor ? { anchor } : {}) });
  };

  /** 꺼낸 단체방에서 일어난 일. 곁의 말과 퀵 입력이 없어, 누르면 바로 가운데 칸이나 콘솔의 그 방으로 간다. */
  const runRoomTalk = (out: OutCommodore, taskforceId: string, event: AdmiralTalkEvent, anchor?: CompanionAnchor): { readonly ok: true } => {
    if (event.type !== "press" && event.type !== "toggle-chat" && event.type !== "console") return { ok: true };
    const reachable = resolveAllowedConnectionId(out.connectionId) !== null;
    if (reachable && (event.type === "toggle-chat" || (event.type === "press" && talk.form !== "chat"))) {
      askDesk("talk", { commodore: { connectionId: out.connectionId, commodoreId: out.commodoreId } }, {}, anchor);
      return { ok: true };
    }
    previousFrontAppPid = null;
    void Promise.resolve(reachable ? deps.showMainWindow(undefined, undefined, out.connectionId, { surface: "taskforce", taskforceId }) : deps.showMainWindow()).catch((error: unknown) => {
      deps.log?.(`companion taskforce open failed: ${error instanceof Error ? error.message : String(error)}`);
    });
    return { ok: true };
  };

  const isReadingCommodore = (key: string): boolean =>
    deskTalking === key && !chatOpen || viewedCommodore === key && talk.form === "chat" && !chatLeft && !mainWindowMinimized;

  const clearCommodoreTimer = (out: OutCommodore): void => {
    if (out.timer !== null) clearTimeout(out.timer);
    out.timer = null;
  };

  const settleCommodore = (out: OutCommodore): void => {
    clearCommodoreTimer(out);
    out.flight = null;
    out.away = true;
    applyFlightShape();
    emitStateChanged();
  };

  const removeCommodore = (out: OutCommodore): void => {
    const key = commodoreKey(out);
    clearCommodoreTimer(out);
    if (outCommodores.get(key) !== out) return;
    if (overlayQuick !== null && overlayQuick.commodore === key) {
      closeOverlayQuick(false, stepAdmiralTalk({ ...overlayQuick.talk, ways: false }, { type: "outside" }));
    }
    if (talkCommodore === key) takeTalk(null);
    outCommodores.delete(key);
    savePrefs();
    applyFlightShape();
    if (!hasCompanionOut()) dismissDeskForEmptyDesktop();
    retireOverlay();
    emitStateChanged();
    emitChatTargetChanged();
  };

  const flyCommodore = (out: OutCommodore, way: "out" | "in", seat: CompanionAvatarFlight["seat"]): void => {
    clearCommodoreTimer(out);
    commodoreSeq += 1;
    out.flight = { seq: commodoreSeq, way, seat };
    out.timer = setTimeout(() => { if (way === "out") settleCommodore(out); else removeCommodore(out); },
      way === "out" ? COMMODORE_FLIGHT_LIMIT_MS : AVATAR_FLIGHT_LIMIT_MS);
    applyFlightShape();
    emitStateChanged();
  };

  /** 기본 크기(`auto` 이하)에서는 기존 `COMMODORE_SLOTS`를 유지하고, 키운 크기에서만 동적 간격을 쓴다. */
  const resolveSlotActorSizePx = (sizeSetting = behaviorPreferences.actorSize): number | undefined => {
    const shortEdge = Math.min(Math.max(120, workArea.width), Math.max(120, workArea.height));
    const defaultPx = Math.max(32, Math.min(45, Math.round(shortEdge * 0.044)));
    if (sizeSetting === "auto") return undefined;
    const maxPx = Math.max(32, Math.min(112, Math.floor(shortEdge * 0.16)));
    const resolved = Math.max(32, Math.min(maxPx, sizeSetting));
    return resolved > defaultPx ? resolved : undefined;
  };

  /** 아무도 처음 서지 않은 자리. 콘솔 창과 겹치지 않는 자리를 우선 고르고, 다 찼으면 첫 자리를 다시 쓴다. */
  const freeCommodorePosition = (
    extraTaken: readonly CompanionSavedPosition[] = [],
    actorSizePx = resolveSlotActorSizePx(),
  ): CompanionSavedPosition => {
    const taken = [...extraTaken];
    if (lastAdmiralAnchor) taken.push({ xRatio: lastAdmiralAnchor.x / workArea.width, yRatio: lastAdmiralAnchor.y / workArea.height });
    return pickFreeCommodorePosition(COMMODORE_SLOTS, taken, workArea, currentConsoleObstacle(), actorSizePx);
  };

  /** 사람이 직접 옮기지 않은 사령관·단체방의 기본 자리를 새 크기에 맞게 다시 벌린다. */
  const respaceAutoCommodores = (actorSizePx: number | undefined): void => {
    const autoList = [...outCommodores.values()].filter((out) => !out.placedByUser);
    if (autoList.length === 0) return;
    const taken: CompanionSavedPosition[] = [...outCommodores.values()]
      .filter((out) => out.placedByUser)
      .map(({ position }) => position);
    for (const out of autoList) {
      const nextPos = freeCommodorePosition(taken, actorSizePx);
      out.position = nextPos;
      taken.push(nextPos);
    }
  };

  /** 바탕화면에 설 이가 없으면 창을 거둔다. 꺼낸 사령관이 있으면 창은 남고 제독만 내려간다. */
  const retireOverlay = (): void => {
    if (wantsOverlay()) return;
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
  };

  const startSession = (): void => {
    if (disposed || quitting || sessionActive) return;
    sessionActive = true;
    ensureDisplaySubscription();
    if (wantsOverlay() && !powerPaused) {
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
    if (!openMode && !isOverThirdPartyFullScreen()) {
      // 두 번 누르면 퀵 입력이 가운데 칸으로 넓어지고, 거기서 한 번 더 누르면 접힌다.
      if (talk.form === "quick" && talkCommodore === null) { askDesk("talk", {}); return { ok: true }; }
      // 고정한 가운데 칸이 있으면 퀵 입력을 따로 띄우지 않고 거기서 말한다.
      if (desk.center && isPinned("center") && deskTalking !== "") { askDesk("talk", {}); return { ok: true }; }
      if (deskTalking === "" && !chatOpen) {
        if (chatWindow && !chatWindow.isDestroyed() && chatWindow.isFocused()) closeCenter();
        else askDesk("talk", {});
        return { ok: true };
      }
    }
    // 이미 떠 있으면 제독의 자리를 다시 물을 것이 없다. 최소화한 채팅도 여기서 꺼낸다.
    if (hasOpenChat() || talk.form === "chat") return runAdmiralTalk(openMode ? { type: "chat", mode: openMode } : { type: "summon" });
    if (platform === "darwin") {
      captureFrontmostAppNonBlocking();
    }
    if (!sessionActive) {
      startSession();
    }
    // 제독을 넣어 두어 오버레이가 없으면 아바타를 드러내지 않고 창만 띄운다.
    if (snoozed || !overlayVisible) {
      clearPendingSelection();
      return runAdmiralTalk(openMode ? { type: "chat", mode: openMode } : { type: "summon" });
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
      runAdmiralTalk(openMode ? { type: "chat", mode: openMode } : { type: "summon" }, anchor ? { anchor } : {});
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

      const actorSizeChanged = next.actorSize !== behaviorPreferences.actorSize;
      const hideOnFullScreenChanged = next.hideOnFullScreen !== behaviorPreferences.hideOnFullScreen;
      const overrideChanged = nextBatteryStillOverride !== batteryStillOverride;
      if (!changed && !overrideChanged) return currentState();

      behaviorPreferences = next;
      batteryStillOverride = nextBatteryStillOverride;
      if (actorSizeChanged) {
        respaceAutoCommodores(resolveSlotActorSizePx(next.actorSize));
      }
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

    getMotion(): ConsoleMotionLevel {
      return motion;
    },

    setMotion(next: ConsoleMotionLevel, options?: { readonly persist?: boolean }): CompanionStateSnapshot {
      if (!isConsoleMotionLevel(next)) return currentState();
      // 구버전 smoothMotion=true 이전이 끝나기 전에는 화면 초기 로드가 smooth를 되돌리지 않게 막는다.
      if (!options?.persist && legacySmoothMotion && next !== "smooth") return currentState();
      const changed = next !== motion;
      if (changed) {
        motion = next;
        deps.getBridge()?.emit("companion.motionChanged", { motion });
        emitStateChanged();
      }
      if (options?.persist) {
        if (legacySmoothMotion) {
          legacySmoothMotion = false;
          savePrefs();
        }
        deps.persistMotion?.(next);
      }
      return currentState();
    },

    hasLegacySmoothMotion(): boolean {
      return legacySmoothMotion;
    },

    clearLegacySmoothMotion(): void {
      if (!legacySmoothMotion) return;
      legacySmoothMotion = false;
      savePrefs();
    },

    getOverlayBootstrapData(): CompanionOverlayBootstrapData {
      const commodores = commodoreStates();
      const consoleObstacle = currentConsoleObstacle();
      const shownDesk = currentDesk();
      lastConsoleObstacle = consoleObstacle;
      const visible = enabled && (!snoozed || admiralReturning()) && !quitting && !disposed && (overlayVisible || (overlayWindow !== null && !overlayWindow.isDestroyed()));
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
        chatPlanning: standsOnDeck(),
        chatAvatarHeld: false,
        chatInFront: isChatInFront(),
        ...(avatarFlight ? { avatarFlight } : {}),
        talk,
        ...(position ? { position } : {}),
        preferences: effectivePreferences(),
        motion,
        batteryStillActive: isBatteryStillActive(),
        shortcut: currentShortcutState(),
        ...(commodores.length > 0 ? { commodores } : {}),
        ...(shownDesk ? { desk: shownDesk } : {}),
        ...(feedUnread ? { feedUnread } : {}),
        ...(consoleObstacle ? { consoleObstacle } : {}),
      };
    },

    getChatTarget: currentChatTarget,

    getInitialBounds: () => consoleBounds(resolveLastConsoleDisplay()),

    prepareScreen(): void {
      if (!ensureScreen()) return;
      if (chatOpen || !screen) return;
      handTalk(null);
      resetAvatar();
      setTalk(stepAdmiralTalk(talk, { type: "chat" }));
      chatConnectionId = resolveAllowedConnectionId(lastScreenConnectionId) ?? resolveAllowedConnectionId();
      lastScreenConnectionId = chatConnectionId;
      if (screen.console.isVisible()) consolePlaced = screen.console.getBounds();
      else placeConsole("last");
      emitChatTargetChanged();
      emitStateChanged();
    },

    revealScreen(): boolean {
      if (chatOpen && talk.form !== "quick") {
        // 트레이는 앱을 활성화하지 않는다. 다른 앱 뒤에 있거나 최소화한 창을 앞으로 꺼낸다.
        if (!chatWindow || chatWindow.isDestroyed() || !chatWindow.isFocused()) presentChat(captureFrontmostBeforeActivate());
        return true;
      }
      const connectionId = resolveAllowedConnectionId(lastScreenConnectionId) ?? resolveAllowedConnectionId();
      const anchor = !hasOpenChat() ? visibleOverlayAnchor() : undefined;
      clearPendingSelection();
      runAdmiralTalk({ type: "chat" }, { connectionId, consoleSource: "last", ...(anchor ? { anchor } : {}) });
      return chatOpen;
    },

    showScreenQuietly(): void {
      const shown = chatWindow !== null && !chatWindow.isDestroyed() && chatWindow.isVisible() && !isConsoleMinimized();
      if (talk.form === "chat" && shown) return;
      presentsQuietly = true;
      try {
        if (talk.form === "chat" && chatOpen) presentChat(null);
        else runAdmiralTalk({ type: "chat" }, { connectionId: resolveAllowedConnectionId(lastScreenConnectionId) ?? resolveAllowedConnectionId(), consoleSource: "last" });
      } finally { presentsQuietly = false; }
    },

    closeScreen(): boolean {
      if (!chatOpen || quitting || disposed) return false;
      closeChatInternal();
      return true;
    },

    closePanel(): boolean {
      if (quitting || disposed) return false;
      if (talk.form === "chat") {
        if (overlayQuick !== null) {
          closeOverlayQuick(true, stepAdmiralTalk({ ...overlayQuick.talk, ways: false }, { type: "close" }));
          return true;
        }
        if (foldTimer !== null || quickFoldTimer !== null) return true;
        return false;
      }
      if (chatOpen) {
        closeChatInternal(true, true);
        return true;
      }
      if (isDeskOpen()) {
        if (hasLoose()) foldLoose(true);
        else if (desk.center) closeCenter(true);
        else moveDesk(DESK_CLOSED, true);
        return true;
      }
      if (panelStays() || foldTimer !== null || quickFoldTimer !== null || deckFoldTimer !== null) return true;
      return false;
    },

    setEnabled(_nextEnabled: boolean): CompanionStateSnapshot {
      // 컴패니언은 상시 동작한다. 옛 설정의 켜기·끄기 호출은 상태를 바꾸지 않는다.
      return currentState();
    },

    toggleEnabled(): CompanionStateSnapshot {
      return currentState();
    },

    setSnoozed(
      nextSnoozed: boolean,
      options?: { readonly seat?: CompanionAvatarSpot; readonly fromDesktop?: boolean },
    ): CompanionStateSnapshot {
      const normalized = nextSnoozed === true;
      if (!enabled || quitting || disposed) {
        return currentState();
      }
      if (snoozed === normalized) return currentState();
      snoozed = normalized;
      savePrefs();
      const docRoom = currentDocRoom();
      const from = options?.seat ? seatInWorkArea(options.seat, docRoom) : null;
      if (snoozed) {
        clearLiveOverlayAnchor();
        if (overlayQuick !== null && overlayQuick.commodore === null) {
          closeOverlayQuick(true, stepAdmiralTalk({ ...overlayQuick.talk, ways: false }, { type: "close" }));
        }
        if (talk.form === "quick" && talkCommodore === null) closeChatInternal(true, true);
        // 다른 사령관·태스크포스가 남아 있으면 좌측·중앙 칸을 유지하고, 마지막 하나까지 넣었을 때만 접는다.
        if (!hasCompanionOut()) deskKept = DESK_CLOSED;
        if (avatarFlight?.way === "out") {
          avatarSeq += 1;
          admiralAway = true;
          setAvatarFlight({ seq: avatarSeq, way: "in", seat: from ?? avatarFlight.seat });
          limitAvatar(finishAdmiralIn, AVATAR_FLIGHT_LIMIT_MS);
          emitStateChanged();
        } else if (from && overlayVisible && !hiddenByFullScreen && !powerPaused) {
          avatarSeq += 1;
          admiralAway = true;
          setAvatarFlight({ seq: avatarSeq, way: "in", seat: from });
          limitAvatar(finishAdmiralIn, AVATAR_FLIGHT_LIMIT_MS);
          emitStateChanged();
        } else if (options?.fromDesktop && docRoom !== null && overlayVisible && !hiddenByFullScreen && !powerPaused) {
          admiralAway = true;
          askSeat(finishAdmiralIn, COMMODORE_SEAT_LIMIT_MS);
          emitStateChanged();
        } else {
          finishAdmiralIn();
        }
      } else {
        if (!sessionActive) startSession();
        else if (!powerPaused) ensureOverlayWindow();
        if (avatarFlight?.way === "in") {
          avatarSeq += 1;
          admiralAway = true;
          setAvatarFlight({ seq: avatarSeq, way: "out", seat: from ?? avatarFlight.seat });
          limitAvatar(finishAdmiralOut, COMMODORE_FLIGHT_LIMIT_MS);
          emitStateChanged();
        } else if (from && overlayVisible && !hiddenByFullScreen && !powerPaused) {
          avatarSeq += 1;
          admiralAway = false;
          setAvatarFlight({ seq: avatarSeq, way: "out", seat: from });
          limitAvatar(finishAdmiralOut, COMMODORE_FLIGHT_LIMIT_MS);
          emitStateChanged();
        } else {
          finishAdmiralOut();
        }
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
      runAdmiralTalk(event, { connectionId, ...(anchor ? { anchor } : {}) });
      return { ok: true };
    },

    openFlow(input: CompanionOpenFlowInput = {}): { readonly ok: boolean } {
      if (quitting || disposed) return { ok: false };
      if (!sessionActive) startSession();
      const allowed = input.connectionId !== undefined
        ? resolveAllowedConnectionId(input.connectionId)
        : resolveAllowedConnectionId();
      if (input.connectionId !== undefined && allowed === null) {
        deps.log?.(`companion openFlow rejected disallowed connectionId=${input.connectionId}`);
        return { ok: false };
      }
      const connectionId = fleetLeadConnectionId(allowed);
      clearPendingSelection();
      if (overlayQuick !== null) {
        closeOverlayQuick(false, stepAdmiralTalk({ ...overlayQuick.talk, ways: false }, { type: "console" }), false);
      }
      const wasChatOpen = talk.form === "chat" && (connectionId === null || chatConnectionId === connectionId);
      flowRequestNonce += 1;
      pendingFlowRequest = {
        nonce: flowRequestNonce,
        action: "open",
        ...(connectionId !== null ? { connectionId } : {}),
        ...(input.commodoreId !== undefined ? { commodoreId: input.commodoreId } : {}),
        ...(input.taskforceId !== undefined ? { taskforceId: input.taskforceId } : {}),
        ...(input.searchQuery !== undefined ? { searchQuery: input.searchQuery } : {}),
        ...(input.clearCommodoreFilter !== undefined ? { clearCommodoreFilter: input.clearCommodoreFilter } : {}),
        ...(input.whole !== undefined ? { whole: input.whole } : {}),
        direct: wasChatOpen ? false : (input.direct ?? true),
      };
      flowOpen = true;
      if (talk.form !== "chat") {
        askDesk("flow", {});
        return { ok: true };
      }
      const anchor = !hasOpenChat() ? visibleOverlayAnchor() : undefined;
      runAdmiralTalk({ type: "flow" }, { connectionId, ...(anchor ? { anchor } : {}) });
      return { ok: true };
    },

    closeFlow(): { readonly ok: true } {
      if (desk.center) {
        if (deskShape.view === "flow") closeCenter();
        return { ok: true };
      }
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

    setWorldVisible(_visible: boolean, _active?: boolean): { readonly ok: true } {
      // 사령관과 마찬가지로 더 월드를 볼 때도 꺼낸 제독은 바탕화면에 남는다.
      return { ok: true };
    },

    setCommodoreOut({ connectionId, commodoreId, out: wanted, seat }: CompanionSetCommodoreOutInput, fromDesktop = false): { readonly ok: true } {
      if (quitting || disposed) return { ok: true };
      const key = commodoreKey({ connectionId, commodoreId });
      const existing = outCommodores.get(key);
      const sideBar = sideBarRoom();
      const from = seat ? seatInWorkArea(seat, sideBar) : null;
      if (wanted) {
        if (existing) {
          if (existing.flight?.way === "in") flyCommodore(existing, "out", existing.flight.seat);
          return { ok: true };
        }
        const full = companionRoomId(commodoreId) === null && [...outCommodores.values()].filter((out) => companionRoomId(out.commodoreId) === null).length >= MAX_OUT_COMMODORES;
        if (full || resolveAllowedConnectionId(connectionId) === null) return { ok: true };
        const out: OutCommodore = {
          connectionId,
          commodoreId,
          position: freeCommodorePosition([...outCommodores.values()].map(({ position }) => position)),
          placedByUser: false,
          words: null,
          flight: null,
          away: from === null,
          reached: true,
          timer: null,
        };
        outCommodores.set(key, out);
        savePrefs();
        if (!sessionActive) startSession();
        else if (!overlayVisible && !powerPaused) ensureOverlayWindow();
        if (from && overlayVisible) flyCommodore(out, "out", from);
        else settleCommodore(out);
        return { ok: true };
      }
      if (!existing || existing.flight?.way === "in") return { ok: true };
      if (overlayQuick !== null && overlayQuick.commodore === key) {
        closeOverlayQuick(false, stepAdmiralTalk({ ...overlayQuick.talk, ways: false }, { type: "outside" }));
      }
      if (talkCommodore === key) takeTalk(null);
      if (from && overlayVisible) flyCommodore(existing, "in", from);
      else if (fromDesktop && sideBar) {
        // 사이드바의 자리는 화면만 안다.
        clearCommodoreTimer(existing);
        existing.timer = setTimeout(() => removeCommodore(existing), COMMODORE_SEAT_LIMIT_MS);
        deps.getBridge()?.emit("companion.commodoreRecalled", { connectionId, commodoreId });
      } else removeCommodore(existing);
      return { ok: true };
    },

    reportViewedCommodore(commodore: CompanionCommodoreRef | null): { readonly ok: true } {
      viewedCommodore = commodore && commodoreKey(commodore);
      const out = viewedCommodore === null ? undefined : outCommodores.get(viewedCommodore);
      if (out?.words && out.words.phase !== "sent" && isReadingCommodore(viewedCommodore!)) {
        out.words = null;
        emitChatTargetChanged();
      }
      return { ok: true };
    },

    reportUnread({ unread, ...ref }: CompanionUnreadInput): { readonly ok: true } {
      if (ref.commodoreId === FLEET_FEED_ROW_ID) {
        if (feedUnread !== unread) {
          feedUnread = unread;
          emitStateChanged();
        }
        return { ok: true };
      }
      const out = outCommodores.get(commodoreKey(ref));
      if (!out || (out.unread === true) === unread) return { ok: true };
      out.unread = unread;
      emitStateChanged();
      return { ok: true };
    },

    enter() {
      if (!disposed && !quitting) {
        if (!sessionActive) startSession();
        else if (wantsOverlay() && !overlayVisible) {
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
        if (avatarFlight || commodoreFlies()) {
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

    talk({ event, connectionId: requested, commodoreId, anchor: from, surface }: CompanionTalkInput, fromScreen = false): { readonly ok: true } {
      if (fromScreen && surface === "quick" && talk.form === "chat") {
        if (!overlayQuick || !sessionActive || quitting || disposed) return { ok: true };
        clearPendingSelection();
        return runOverlayQuickEvent(event, overlayQuick.commodore, overlayQuick.connectionId, from, event.type === "outside");
      }
      if (event.type === "flow") {
        if (commodoreId !== undefined && requested !== undefined) {
          const speaking = outCommodores.get(commodoreKey({ connectionId: requested, commodoreId }));
          if (!speaking || !sessionActive || quitting || disposed) return { ok: true };
          clearPendingSelection();
          if (resolveAllowedConnectionId(speaking.connectionId) === null) {
            previousFrontAppPid = null;
            void Promise.resolve(deps.showMainWindow()).catch((error: unknown) => {
              deps.log?.(`companion flow open failed: ${error instanceof Error ? error.message : String(error)}`);
            });
            return { ok: true };
          }
          const ownerRef = { connectionId: speaking.connectionId, commodoreId: speaking.commodoreId };
          const ownerKey = commodoreKey(speaking);
          if (talk.form !== "chat") {
            if (!fromScreen && desk.center && deskShape.view === "flow" && deskFlowOwner !== null && personKey(deskFlowOwner) === ownerKey) {
              closeCenter();
            } else {
              askDesk("flow", { commodore: ownerRef }, {}, from);
            }
            return { ok: true };
          }
          const room = companionRoomId(speaking.commodoreId);
          this.openFlow({
            connectionId: speaking.connectionId,
            ...(room !== null ? { taskforceId: room } : { commodoreId: speaking.commodoreId }),
          });
          return { ok: true };
        }
        if (requested !== undefined && resolveAllowedConnectionId(requested) === null) {
          deps.log?.(`companion talk rejected disallowed connectionId=${requested}`);
          return { ok: true };
        }
        if (talk.form !== "chat") {
          // 떠 있는 제독 플로우의 칩을 다시 누르면 접는다. 사령관·태스크포스 플로우가 열려 있었다면 전체 플로우로 바꾼다.
          if (!fromScreen && desk.center && deskShape.view === "flow" && (deskFlowOwner === null || deskFlowOwner.commodore === undefined)) {
            closeCenter();
          } else {
            askDesk("flow", {}, {}, from);
          }
          return { ok: true };
        }
        this.openFlow({ ...(requested !== undefined ? { connectionId: requested } : {}), whole: true });
        return { ok: true };
      }
      if (event.type === "server" && !chatOpen && isDeskOpen()) {
        // 왼쪽 칸에서 다른 함대를 골랐다. 콘솔을 열어도 거기서 잇는다.
        const moved = requested === undefined ? null : resolveAllowedConnectionId(requested);
        if (moved === null || moved === deskConnectionId) return { ok: true };
        deskConnectionId = lastScreenConnectionId = moved;
        emitChatTargetChanged();
        return { ok: true };
      }
      // 대화 옆 작전의 「결정」으로 여는 퀵 입력도 제독 곁에 선다. 화면은 제독이 선 자리를 모른다.
      const anchor = from ?? (fromScreen && !chatOpen && isDeskOpen() ? visibleOverlayAnchor() : undefined);
      const speaking = commodoreId !== undefined && requested !== undefined
        ? outCommodores.get(commodoreKey({ connectionId: requested, commodoreId }))
        // 화면은 지금 퀵 입력이 누구의 것인지 따로 알리지 않는다.
        : fromScreen && chatOpen && talkCommodore !== null ? outCommodores.get(talkCommodore) : undefined;
      if (commodoreId !== undefined || speaking) {
        if (!speaking || !sessionActive || quitting || disposed) return { ok: true };
        clearPendingSelection();
        const room = companionRoomId(speaking.commodoreId);
        if (room !== null) return runRoomTalk(speaking, room, event, anchor);
        if (talk.form !== "chat" && resolveAllowedConnectionId(speaking.connectionId) !== null
          && talksInCenter(event, { commodore: { connectionId: speaking.connectionId, commodoreId: speaking.commodoreId } }, fromScreen, anchor)) return { ok: true };
        // 세 칸이 열린 상태에서 패널 안의 다른 곳을 눌러 퀵 입력을 닫을 때는 직전 외부 앱으로 초점을 넘기지 않는다.
        return runCommodoreTalk(speaking, event, anchor, event.type === "outside" && !isDeskOpen());
      }
      const connectionId = requested === undefined ? undefined : resolveAllowedConnectionId(requested);
      if (connectionId === null) {
        deps.log?.(`companion talk rejected disallowed connectionId=${requested}`);
        return { ok: true };
      }
      clearPendingSelection();
      if (anchor && overlayVisible && !snoozed && !hiddenByFullScreen && !powerPaused) {
        liveOverlayAnchor = { ...anchor };
      }
      if (talk.form !== "chat" && talksInCenter(event, {}, fromScreen, anchor)) return { ok: true };
      return runAdmiralTalk(event, {
        ...(connectionId !== undefined ? { connectionId } : {}),
        ...(anchor ? { anchor } : {}),
        // 창이 스스로 바깥이라고 알렸다. 카드 둘레의 그림자를 눌러 초점이 옮겨 가지 않았다.
        // 단, 세 칸이 펼쳐져 있으면 패널 안을 누른 것이므로 직전 외부 앱으로 초점을 되돌리지 않는다.
        holdsFocus: event.type === "outside" && !isDeskOpen(),
        fromDesktop: !fromScreen,
      });
    },

    setQuickSize({ height, drawn, bubbles, bubbleVisuals, ...overflow }: CompanionQuickSizeInput): { readonly ok: true } {
      if (talk.form !== "quick" && overlayQuick === null) return { ok: true };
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
        placeQuick();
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

    chatSeat({ seq, spot, shown }: CompanionChatSeatInput): { readonly ok: true } {
      if (seq !== avatarSeq || shown) return { ok: true };
      if (avatarAsk !== "in") return { ok: true };
      avatarAsk = null;
      const seat = spot ? seatInWorkArea(spot, currentDocRoom()) : null;
      if (!seat || !overlayVisible) {
        finishAdmiralIn();
        return { ok: true };
      }
      setAvatarFlight({ seq, way: "in", seat });
      limitAvatar(finishAdmiralIn, AVATAR_FLIGHT_LIMIT_MS);
      emitChatTargetChanged();
      emitStateChanged();
      return { ok: true };
    },

    avatarFlight({ seq, phase, commodore }: CompanionAvatarFlightInput): { readonly ok: true } {
      if (commodore) {
        const out = outCommodores.get(commodoreKey(commodore));
        if (!out?.flight || out.flight.seq !== seq) return { ok: true };
        if (phase === "landed") {
          if (out.flight.way === "out") settleCommodore(out);
          else removeCommodore(out);
        } else if (!out.away) {
          out.away = true;
          emitStateChanged();
        }
        return { ok: true };
      }
      if (!avatarFlight || avatarFlight.seq !== seq) return { ok: true };
      if (phase === "drawn") {
        if (avatarFlight.way === "out" && !admiralAway) {
          admiralAway = true;
          emitStateChanged();
        }
        return { ok: true };
      }
      if (avatarFlight.way === "out") finishAdmiralOut();
      else finishAdmiralIn();
      return { ok: true };
    },

    setDeck({ rects, moving, anchor, dragging, drawn, gone }: CompanionDeckInput): { readonly ok: true } {
      if (gone) {
        finishDeckFold();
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

    toggleDesk(input: CompanionDeskToggleInput): { readonly ok: true } {
      if (!sessionActive || quitting || disposed) return { ok: true };
      if (input.part === "left") {
        // 콘솔에는 목록이 늘 있다. 접지 않고 앞으로 꺼낸다.
        if (talk.form === "chat") presentChat(captureFrontmostBeforeActivate());
        else {
          moveDesk({ ...desk, left: !desk.left });
          if (isLoose("left")) focusPanel();
        }
        return { ok: true };
      }
      const { commodore } = input;
      const out = commodore && outCommodores.get(commodoreKey(commodore));
      if (commodore && !out) return { ok: true };
      const person = commodore ? { commodore } : {};
      // 대화 옆에 펴 둔 제 일을 한 번 더 누르면 플로우의 칩처럼 가운데 칸을 접는다.
      if (talk.form !== "chat" && deskShape.working && deskTalking === personKey(person)) {
        closeCenter();
        return { ok: true };
      }
      // 그 주인의 대화를 세우고 거기서 옆 패널을 편다.
      if (!out || resolveAllowedConnectionId(out.connectionId) !== null) sidePanelAsk = { seq: (sidePanelAsk?.seq ?? 0) + 1, commodoreId: out?.commodoreId ?? null };
      if (talk.form === "chat") {
        if (out) {
          const room = companionRoomId(out.commodoreId);
          if (room !== null) {
            emitChatTargetChanged();
            return runRoomTalk(out, room, { type: "console" });
          }
          return runCommodoreTalk(out, { type: "chat" });
        }
        emitChatTargetChanged();
        previousFrontAppPid = null;
        void Promise.resolve(
          deps.showMainWindow(undefined, undefined, serverConnectionId() ?? undefined, { surface: "admiral" }),
        ).catch((error: unknown) => {
          deps.log?.(`companion admiral side panel open failed: ${error instanceof Error ? error.message : String(error)}`);
        });
        return { ok: true };
      }
      askDesk("talk", person);
      return { ok: true };
    },

    openDesk(patch: CompanionDeskPatch): { readonly ok: true } {
      if (!sessionActive || quitting || disposed || talk.form === "chat") return { ok: true };
      const connectionId = serverConnectionId();
      if (patch.feed) {
        if (connectionId) askDesk("talk", { commodore: { connectionId, commodoreId: FLEET_FEED_ROW_ID } });
        return { ok: true };
      }
      // 퀵 입력에서 다른 대화를 골랐다. 퀵 입력을 접고 가운데 칸이 받는다.
      if (patch.center && chatOpen) yieldQuickToDesk();
      const { pins, outside, ...sides } = patch;
      if (pins) {
        deskPins = { ...deskPins ?? DESK_PINS, ...pins };
        savePrefs();
      }
      if (outside) {
        foldLoose();
        return { ok: true };
      }
      const raises = sides.center === true && !desk.center;
      moveDesk({ ...desk, ...sides });
      if (raises) focusPanel();
      return { ok: true };
    },

    setDesk(shape: CompanionDeskShape): { readonly ok: true } {
      if (!panelStays() || talk.form === "chat") return { ok: true };
      const before = deskShape;
      const { view, talking, working } = shape.heard < deskAskSeq ? before : shape;
      const { working: _drawn, ...drawn } = shape;
      deskShape = { ...drawn, view, talking, ...(working ? { working } : {}) };
      if (view !== "flow") deskFlowOwner = null;
      if (!isDeskOpen() && shape.settled) {
        finishDeskGone();
        return { ok: true };
      }
      const nowTalking = desk.center && view === "talk" && talking ? personKey(talking) : null;
      const moved = before.left !== shape.left;
      if (nowTalking !== deskTalking) {
        deskTalking = nowTalking;
        clearReadWords();
        emitChatTargetChanged();
      }
      // 퀵 입력과 캐릭터가 덮이는 자리에서 비켜선다.
      if (moved && talk.form === "quick") {
        placeQuick();
        emitChatTargetChanged();
      }
      if (moved || before.view !== view || before.working !== working || personKey(before.talking ?? {}) !== personKey(talking ?? {}) || !sameOptionalBounds(before.center, shape.center)) emitStateChanged();
      startChatHits();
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
      if (!deps.pickImages || (!chatOpen && !isDeskOpen())) return { files: [] };
      const picked = await this.withNativeDialogFocusGuard(deps.pickImages);
      // 고르는 창이 가져간 초점을 쓰던 입력창에 돌려준다.
      const activeTarget = overlayQuick !== null ? activePanel() : chatWindow;
      if ((chatOpen || isDeskOpen()) && activeTarget && !activeTarget.isDestroyed()) {
        activeTarget.show();
        activeTarget.focus();
        if (isAnyPanel(activeTarget)) liftOverlay();
      }
      return picked;
    },

    chatReady({ drawn }: CompanionChatReadyInput): { readonly ok: true } {
      // 퀵 입력은 카드가 제자리에 선 뒤에 보인다.
      if (talk.form !== "quick" && drawn === chatVeilSeq && chatVeilTimer !== null && chatWindow && !chatWindow.isDestroyed() && chatWindow.isVisible()) unveilChat();
      return { ok: true };
    },

    savePosition({ anchor, commodore, ...next }: CompanionDropInput): { readonly ok: true } {
      if (commodore) {
        const out = outCommodores.get(commodoreKey(commodore));
        if (!out) return { ok: true };
        out.position = next;
        out.placedByUser = true;
        savePrefs();
        return { ok: true };
      }
      position = next;
      if (anchor && overlayVisible && !snoozed && !hiddenByFullScreen && !powerPaused) {
        liveOverlayAnchor = { ...anchor };
      }
      // 사람이 놓은 모니터가 메뉴에서 고른 것보다 나중이다. 다시 켜도 그 모니터에 선다.
      if (activeDisplayId !== undefined && (deps.displays.getAllDisplays?.().length ?? 0) > 1) {
        const active = deps.displays.getAllDisplays?.().find((d) => d.id === activeDisplayId);
        pinnedDisplayId = activeDisplayId;
        pinnedDisplayLabel = active?.label;
      }
      savePrefs();
      if (anchor && deckPlaced && talk.form === "deck") {
        // 갑판을 놓은 자리가 화면 끝이면 제독은 조금 안쪽에 선다. 갑판에서 돌아갈 자리도 거기다.
        deckPlaced = false;
        chatAnchor = anchor;
        emitChatTargetChanged();
      }
      if (!crossedDisplay) return { ok: true };
      crossedDisplay = false;
      if (anchor && (talk.form === "quick" || (overlayQuick !== null && overlayQuick.commodore === null))) {
        chatAnchor = anchor;
        placeQuick();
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

    displayDrawn(): { readonly ok: true } {
      unveilOverlay();
      return { ok: true };
    },

    reportAnchor(anchor: CompanionAnchor | null): { readonly ok: true } {
      if (!overlayVisible || snoozed || hiddenByFullScreen || powerPaused || quitting || disposed) {
        liveOverlayAnchor = null;
        return { ok: true };
      }
      liveOverlayAnchor = anchor ? { ...anchor } : null;
      if (anchor) lastAdmiralAnchor = anchor;
      return { ok: true };
    },

    listDisplays(): readonly CompanionDisplayDescriptor[] {
      return listDisplaysInternal();
    },

    selectDisplay(displayId: number): { readonly ok: true } {
      const allDisplays = deps.displays.getAllDisplays?.() ?? [];
      const matched = allDisplays.find((d) => d.id === displayId);
      if (!matched) return { ok: true };
      if (matched.id !== activeDisplayId) clearLiveOverlayAnchor();
      pinnedDisplayId = matched.id;
      pinnedDisplayLabel = matched.label;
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
      // macOS는 최소화한 직후에도 숨었다고 알린다. 최소화가 풀린 것은 아니다.
      if (!next && !isConsoleMinimized()) mainWindowMinimized = false;
      if (platform === "darwin") syncFullScreenMonitor();
      emitStateChanged();
    },

    setMainWindowMinimized(minimized: boolean): void {
      const next = minimized === true;
      if (mainWindowMinimized === next) return;
      mainWindowMinimized = next;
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
      // 최소화 복원 애니메이션 중 focus가 restore보다 먼저 올 수 있다. 포커스를 받았으면 최소화가 풀린 것이다.
      // Windows는 최소화한 직후에도 focus를 한 번 보낸다. 그때는 아직 최소화돼 있다.
      if (mainWindowMinimized && !isConsoleMinimized()) {
        mainWindowMinimized = false;
        emitStateChanged();
      }
    },

    notifyMainWindowFullScreenChanged(): void {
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

    setConnections(nextConnections: readonly CompanionConnectionDescriptor[]): void {
      const normalized = mergeConnections(nextConnections);
      if (sameCompanionConnections(connections, normalized)) return;
      connections = normalized;
      // 앱을 켠 뒤 늦게 연결된 서버의 사령관이 이제 나온다.
      if (outCommodores.size > 0 && sessionActive && !overlayVisible && !hiddenByFullScreen && !powerPaused && wantsOverlay()) ensureOverlayWindow();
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
      } else if (sessionActive && wantsOverlay() && !quitting && !disposed) {
        if (chatOpen || overlayQuick !== null) startChatHits();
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
      const panelsToLower = nativeDialogGuardDepth === 0 ? allPanels() : [];
      nativeDialogGuardDepth += 1;
      for (const panel of panelsToLower) {
        try {
          panel.setAlwaysOnTop(false);
        } catch {
          // 무시
        }
      }
      try {
        return await work();
      } finally {
        nativeDialogGuardDepth = Math.max(0, nativeDialogGuardDepth - 1);
        if (nativeDialogGuardDepth === 0 && !quitting && !disposed) {
          try {
            applyPanelLayer();
            liftOverlay();
          } catch {
            // 무시
          }
        }
      }
    },

    invalidateAppearance(kind: CompanionAppearanceInvalidationKind, connectionId?: string): void {
      if (disposed || quitting || !enabled) return;
      if (!overlayVisible || !overlayWindow || overlayWindow.isDestroyed()) return;
      deps.getBridge()?.emit(
        "companion.appearanceInvalidated",
        connectionId ? { kind, connectionId } : { kind },
      );
    },

    prepareForQuit(): void {
      if (talk.form === "chat") rememberConsole();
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
        if (wantsOverlay()) ensureOverlayWindow();
        if (chatOpen) startChatHits();
        emitStateChanged();
      }
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      quitting = true;
      unbindScreenListeners?.();
      unbindScreenListeners = null;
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
