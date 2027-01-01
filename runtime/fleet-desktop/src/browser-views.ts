import { BrowserFrameTargets } from "./browser-frame-targets.js";
import { randomUUID } from "node:crypto";
import type { HandlerDetails, Rectangle, Session, WebContents, WebContentsView } from "electron";
import {
  DESKTOP_BROWSER_CAPABILITIES_HEADER,
  DESKTOP_BROWSER_COMMAND_DELTA_CAPABILITY,
  DESKTOP_BROWSER_COMMANDS_EVENT,
  DESKTOP_BROWSER_EVENT,
  DESKTOP_BROWSER_EVENTS_PATH,
  DESKTOP_BROWSER_OPEN_EVENT,
  DESKTOP_BROWSER_OWNER_HEADER,
  DESKTOP_BROWSER_PATH,
  DESKTOP_BROWSER_RECORD,
  DESKTOP_BROWSER_RECORD_CAPABILITY,
  DESKTOP_RECORD_MAX_EDGE,
  DESKTOP_BROWSER_RELAY_PATH,
  DESKTOP_BROWSER_SHELL_VIEW,
  DESKTOP_BROWSER_VIEW_HEADER,
  isDesktopBrowserCommandsDelta,
  isDesktopBrowserRecordParams,
  isDesktopBrowserSnapshot,
  isFleetBrowserOpenTarget,
  VIEWER_CAPTURE_PROFILES,
  type DesktopBrowserAccessPath,
  type DesktopBrowserCommandsDelta,
  type DesktopBrowserPlatform,
  type DesktopBrowserRecordParams,
  type DesktopBrowserRelay,
  type DesktopBrowserSnapshot,
  type DesktopBrowserChrome,
  type DesktopBrowserSurface,
  type DesktopBrowserPopup,
  type DesktopBrowserView,
  type DesktopBrowserSurfaceRelay,
  type DesktopRecordCommand,
  type DesktopRecordRegion,
  type FleetBrowserOpenTarget,
  type ViewerCaptureProfile,
  type ViewerCaptureQuality,
} from "@fleet-console/protocol/desktop";
import { EVENTS_TICKET_PATH } from "@fleet-console/protocol/foundation/events/contract";

import { browserJsonHeaders } from "./browser-connection.js";
import {
  isRepeatableBrowserShortcut,
  matchBrowserShortcut,
  nextBrowserZoomFactor,
  type BrowserShortcutCommand,
} from "./browser-shortcuts.js";
import type { DesktopRecorder } from "./recorder.js";
import { normalizeConsoleOrigin as normalizeAnyConsoleOrigin } from "./console-links.js";
import { createDesktopEventStream, type DesktopEventStream } from "./desktop-event-stream.js";
import { installRequestGuard, setRequestGuardExtra } from "./request-guard.js";
import { defaultParkViewport, parkedNativeBounds, type ParkViewport } from "./shell-window.js";
import type { ChromeViewOnly, ChromeViewportPanInput } from "../bridge/chrome.js";
import { isPasswordConsoleDebuggerParams, PASSWORD_CONSOLE_PREFIX, PASSWORD_PAGE_WORLD_ID, type BrowserPasswordPageHooks } from "./browser-password-page.js";

/**
 * Objective 브라우저를 창 안의 실제 Chromium 뷰로 그린다.
 *
 * 콘솔은 탭·정책·도구를 소유하고, 이 셸은 "어디에 어떤 뷰를 놓을지"와 "그 뷰의 디버거로 이 명령을 보내라"를
 * 스냅샷으로 받아 수행할 뿐이다. 사람은 뷰를 직접 보고 만진다. 원격 보기 전용 화면이 그 뷰를 열람 중일 때만
 * 최신 프레임 한 장을 올린다. 에이전트의 눈과 손은 콘솔이 보낸 CDP 명령이고, 그 응답과 페이지 이벤트는 relay 로
 * 되돌아간다. 방향은 테마·업데이트 동기화와 같다: 셸이 구독하고, 셸이 되돌려 보낸다. 렌더러는 이 배관을 모른다.
 */

export const MAX_DESKTOP_BROWSER_SSE_BUFFER_CHARS = 16 * 1024 * 1024;
const RELAY_FLUSH_MS = 8;
/** relay 가 닿지 않으면 같은 배치를 이만큼 뒤에 다시 보낸다 — 순서는 지킨다. */
const RELAY_RETRY_MS = 500;
/** Chromium 이 순서를 지켜 주는 이벤트지만, 한 번에 너무 많이 쌓이면 relay 하나가 콘솔의 한도를 넘는다. */
const RELAY_MAX_EVENTS = 400;
/** 셸이 만든 팝업 뷰를 Console 이 탭으로 받기까지 기다리는 시간. 받지 않으면 팝업을 닫는다. */
const POPUP_ADOPT_MS = 15_000;

/**
 * 페이지 뷰가 서는 창. 메인 창(Console 뒤에 주차)이거나 독립 창이다. 두 창 모두 같은 뜻의 조작만 받는다 — 어느 창에 서는지는 표면이 정한다.
 */
export interface PageHost {
  isDestroyed(): boolean;
  /** 이 창의 네이티브 컴포지터가 활성 상태인가(숨겨진 본창은 false). 생략 시 true 로 본다. */
  isVisible?(): boolean;
  contentBounds(): Rectangle;
  park(view: WebContentsView): void;
  present(view: WebContentsView): void;
  remove(view: WebContentsView): void;
  /** 이 창이 놓인 화면의 배율 — 콘솔이 스크린샷 픽셀을 CSS px 로 되돌릴 때 쓴다. */
  scale(): number;
  /** 보이지 않게 된 페이지가 쥔 키보드 초점을 이 창의 눈에 보이는 곳으로 돌려준다. */
  reclaimFocus(): void;
}

export interface BrowserNavigationFailureInfo {
  readonly errorCode: number;
  readonly errorDescription: string;
  readonly url: string;
}

/** Console의 탭 id와 네이티브 뷰 id는 다르다. 표시 중인 뷰의 수신 상태만 크롬에 얹는다. */
export interface ManagedBrowserChrome extends DesktopBrowserChrome {
  readonly incomplete?: boolean;
}

/** 브라우저 독립 창과 그 크롬을 그리는 쪽. 페이지가 놓일 자리는 이 표면이 정한다 — 서버나 Console 이 아니다. */
export interface BrowserSurfaceHost {
  /** `viewOnly` 는 보기 전용 셸이 자기 표면을 세울 때만 싣는다 — 관리 세션은 싣지 않는다. */
  apply(surface: DesktopBrowserSurface | null, chrome: ManagedBrowserChrome | null, origin: string | null, viewOnly?: ChromeViewOnly | null): void;
  /** 표시 탭의 페이지가 서야 할 창과 자리(그 창의 콘텐츠 좌표, DIP), 그리고 1:1 확대 팬 오프셋(DIP). 표면이 없으면 null. */
  target(): { readonly host: PageHost; readonly page: Rectangle; readonly pan?: { readonly x: number; readonly y: number } } | null;
  /** 표면이 마지막으로 가졌던 페이지 크기 — 표면이 닫힌 동안 새로 만든 뷰도 한 브라우저의 한 크기를 따르게 한다. 한 번도 열리지 않았으면 null. */
  lastPage(): { readonly width: number; readonly height: number } | null;
  /** 에이전트가 표시 탭을 모는 중이라 사람의 입력이 그 페이지에 닿으면 안 되는가. 포인터는 표면의 가드 뷰가 막고, 키보드는 이 값으로 막는다. */
  inputLocked(): boolean;
  /** 사람이 초점을 둔 페이지가 alert·confirm 을 띄웠다 — 크롬 카드가 서면 그 단추로 초점을 옮긴다. */
  focusPageDialog?(): void;
  /** 표시 중인 메인 프레임의 페이지 로드가 실패했다(사용자 취소 -3 제외). */
  navigationFailed?(info: BrowserNavigationFailureInfo): void;
  /** 표시 중인 메인 프레임이 정상 문서로 이동했다 — 이전 로드 실패 알림을 지울 때 쓴다. */
  navigationSucceeded?(): void;
  refresh(): void;
  dispose(): void;
}

export interface DesktopBrowserViewsDeps {
  readonly shell: () => PageHost | null;
  /** 전역 단축키를 받는 화면 렌더러 — 등록 단축키를 눌렀을 때 입력을 돌려보낸다. */
  readonly consoleContents: () => WebContents | null;
  readonly surface: BrowserSurfaceHost;
  /**
   * `profile` 이 있으면 그 영속 프로필의 디스크 세션에, `null` 이면 `partition` 의 메모리 세션에 뷰를 연다. `guest` 가 있으면
   * 페이지 팝업으로 Chromium 이 이미 만든(opener 와 같은 세션의) webContents 를 그 뷰에 담는다.
   */
  readonly createView: (partition: string, profile: string | null, guest?: WebContents) => WebContentsView;
  readonly product: () => string;
  readonly userAgent: () => string;
  /** 이 세션이 붙는 매니지드 콘솔의 락 토큰. 없으면 자격 헤더를 보내지 않는다. */
  readonly auth?: () => { readonly token: string; readonly ownerId: string } | null;
  /** 정제된 머신 표시 이름. 경로와 자격은 넣지 않는다. */
  readonly hostLabel?: () => string;
  readonly platform?: DesktopBrowserPlatform;
  readonly accessPath?: DesktopBrowserAccessPath;
  /**
   * JPEG 폴백(`setStreamJpegFallback`) 시작 직후 정적 페이지의 첫 프레임 1장을 채우는 단발 캡처.
   * CDP 명령 큐와 분리된 경로에서만 부른다.
   */
  readonly captureViewerFrame?: (view: WebContentsView, options: { readonly profile: ViewerCaptureProfile }) => Promise<ViewerFrame | null>;
  readonly now?: () => number;
  readonly schedule?: (callback: () => void, delayMs: number) => unknown;
  readonly cancel?: (handle: unknown) => void;
  readonly fetch?: typeof fetch;
  readonly log?: (message: string) => void;
  /**
   * 뷰가 아니라 셸에게 묻는 명령(`Fleet.*`) — 이 기계의 Chrome 프로필을 세고 그 쿠키를 세션 파티션에 넣는 일처럼
   * 창을 든 기계에서만 답할 수 있는 것. 없으면 그런 명령은 `desktop_shell_unsupported` 로 거절된다.
   */
  readonly shellCommand?: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  /**
   * 비밀번호 자동완성·저장 판정 — 영속·임시 세션을 가리지 않고 모든 뷰에 붙는다.
   * 뷰의 URL 과 격리 월드 실행만 받아 main 의 금고와 크롬 카드로 잇는다.
   */
  readonly passwords?: BrowserPasswordPageHooks;
  /**
   * 뷰가 생긴 직후. 권한 요청을 탭 id 에 묶는 훅을 main 이 단다. 캡처 경로와 무관하고, 없으면 아무 일도 하지 않는다.
   */
  readonly onView?: (view: WebContentsView, viewId: string) => void;
  /** 스트림 시청(로컬 채팅 공유 카드·원격 시청 모두 포함) 시작·종료를 main 의 송신기에 알린다. */
  readonly onWatch?: (viewId: string, watching: boolean) => void;
  /** 원격(비로컬) 시청 시작·종료를 main 에 알린다 — 원격 시청 중일 때만 권한 요청을 원격으로 돌린다. */
  readonly onRemoteWatch?: (viewId: string, watching: boolean) => void;
  /** 뷰가 닫히거나 떨어졌을 때 통합 송신기에 알린다. */
  readonly onViewClosed?: (viewId: string) => void;
  /** 관리 Console이 웹→앱 플릿 브라우저 열기 핸드오프를 SSE로 전달했을 때 호출한다. */
  readonly onBrowserOpenHandoff?: (target: FleetBrowserOpenTarget) => void;
  /** 뷰의 표시 크기·에뮬레이션 상태가 바뀌었을 때 통합 송신기에 알린다. */
  readonly onViewViewportChanged?: (viewId: string, info: {
    readonly cssWidth: number;
    readonly cssHeight: number;
    readonly emulated: boolean;
  }) => void;
  /**
   * 다음 relay 에 실을 select·권한·비밀번호 프롬프트. 비밀번호 평문은 넣지 않는다.
   * 값이 바뀐 뒤에만 나간다. 없는 필드로 이벤트·부착을 지우지 않는다.
   */
  readonly relayExtras?: () => Pick<DesktopBrowserRelay, "selectPopup" | "permissionPrompts" | "passwordPrompt">;
  /** 프롬프트가 바뀌면 main 이 빈 배치도 흘리게 flush 를 받는다. */
  readonly bindRelay?: (flush: () => void) => void;
  /**
   * 뷰 표면 PNG 에서 `crop`(원본 픽셀)을 잘라 `place` 크기로 맞추고, `size` 캔버스의 `place` 자리에 놓아 요청 형식의
   * base64 로 돌려준다. 캔버스의 나머지(표면 밖)는 비어 있다. 있으면 clip 이 붙은 `Page.captureScreenshot` 을
   * Chromium 의 캡처 에뮬레이션 없이 수행한다 — 없으면 명령을 그대로 보낸다.
   */
  readonly composeCapture?: (png: Buffer, plan: CapturePlan) => string;
  /** 채널 수명별 브라우저 탭 녹화기 생성기(관리 Desktop 전용). 없으면 `browser-record` 능력을 알리지 않고 거절한다. */
  readonly createRecorder?: () => DesktopRecorder;
  /**
   * 표시 중인 페이지 뷰에서 사람이 플릿 브라우저 단축키(⌘R·⌘W·⌘T·⌘L·⌘F·⌘+ 등)를 눌렀을 때 호출한다.
   * 에이전트가 보낸 키(`agentKeys`)는 이 콜백을 절대 부르지 않는다.
   * `true`를 돌려주면 `before-input-event`에서 `preventDefault()`로 이벤트를 소비한다.
   */
  readonly onBrowserShortcut?: (command: BrowserShortcutCommand) => boolean;
}

export interface CaptureRect { x: number; y: number; width: number; height: number }

/** 원본 표면에서 자를 자리(`crop`), 그 조각을 놓을 캔버스 자리(`place`), 캔버스 크기(`size`) — 모두 정수 픽셀. */
export interface CapturePlan {
  readonly crop: CaptureRect;
  readonly place: CaptureRect;
  readonly size: { readonly width: number; readonly height: number };
  readonly format: "png" | "jpeg";
  readonly quality: number;
}

/** CDP 가 jpeg quality 를 받지 않았을 때 Chromium 이 쓰는 값. */
const DEFAULT_JPEG_QUALITY = 80;
/** 통합 송신기 JPEG 폴백 프레임 최소 송출 간격(ms). */
const VIEWER_FRAME_ACTIVE_INTERVAL_MS = 33;

export interface ViewerFrame {
  readonly jpeg: Buffer;
  readonly width: number;
  readonly height: number;
  /** 원격 입력 좌표가 기준하는 레이아웃 CSS 크기. 없으면 뷰 bounds(이 뷰의 DIP 자리)를 쓴다. */
  readonly cssWidth?: number;
  readonly cssHeight?: number;
}

/**
 * 이번 native 캡처의 명시적 안전 한도. 넘으면 오류로 끝내고 옛 clip 경로로 돌아가지 않는다 — 그 길은 사람이 보는 뷰를
 * 깜빡이게 한다. 근거는 제품의 최대 임의 뷰포트(3840×2400 CSS, service.ts resolveBrowserViewportSize)다: 출력은 그 전체
 * 캡처의 두 배까지, 원본 표면은 그 뷰포트를 배율 2 로 그린 크기까지. 모든 고DPI·대형 뷰포트 구성을 받는다는 보장은 아니고,
 * 압축 크기에 걸리는 relay 한도와 같은 제한도 아니다. 한 건의 메모리는 대략 디코드한 표면 두 벌(원본·crop)과 출력 서너 벌
 * (resize·캔버스·인코딩·base64)이며, 디코더·인코더 내부 버퍼는 이 추산에 들어 있지 않다.
 */
const CAPTURE_MAX_SIDE = 16_384;
const CAPTURE_MAX_OUTPUT_PIXELS = 3840 * 2400 * 2;
const CAPTURE_MAX_SURFACE_PIXELS = 7680 * 4800;
/** 캡처는 한 번에 하나씩 돈다. 기다리는 줄이 이만큼 차면 새 캡처는 바로 거절한다 — 과부하 방지용 안전 제한. */
const CAPTURE_QUEUE_LIMIT = 8;
/** 한 캡처가 이보다 오래 줄에 있거나 돌면 만료한다(콘솔의 명령 시간 초과와 같은 값). 이미 보낸 CDP 명령은 취소되지 않는다. */
const CAPTURE_TIMEOUT_MS = 60_000;
/** 녹화 1프레임 캡처·메트릭 조회 상한 — 대화상자·멈춘 렌더러가 녹화 루프를 붙잡지 않게 한다. */
const RECORD_FRAME_TIMEOUT_MS = 2_500;
/** 표면이 뷰포트보다 클 수 있는 몫 — 스크롤바(CSS px). 계산한 배율과 실제 표면이 이 이상 어긋나면 잘못 자르지 않고 멈춘다. */
const CAPTURE_SCROLLBAR_ALLOWANCE_CSS = 32;

function withTimeout<T>(work: Promise<T>, ms: number, errorCode: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(errorCode)), ms);
    work.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error: unknown) => { clearTimeout(timer); reject(error); },
    );
  });
}

function scaleRecordRegion(region: DesktopRecordRegion, scale: number): DesktopRecordRegion {
  if (!Number.isFinite(scale) || scale <= 0) throw new Error("record_invalid_region");
  const x = Math.floor(region.x * scale);
  const y = Math.floor(region.y * scale);
  const right = Math.floor((region.x + region.width) * scale);
  const bottom = Math.floor((region.y + region.height) * scale);
  const width = Math.max(1, right - x);
  const height = Math.max(1, bottom - y);
  if (![x, y, width, height].every(Number.isSafeInteger) || x < 0 || y < 0 || x > 65535 || y > 65535 || width < 1 || width > 65535 || height < 1 || height > 65535) {
    throw new Error("record_invalid_region");
  }
  return { x, y, width, height };
}

/**
 * 페이지가 선언한 창 드래그 영역(`-webkit-app-region: drag`)을 끄는 사용자 원본 스타일.
 *
 * 드래그 영역은 뷰가 아니라 창 수준에서 마우스 버튼을 가로챈다. 그래서 페이지 뷰 위에 주소 표시줄의 메뉴나
 * 펼친 탭 목록이 그려져 있어도 그 자리의 OS 클릭이 사라지고, 영역은 문서가 바뀌어도 뷰에 남아 탭을 닫아야 풀린다.
 * teams.microsoft.com 의 로딩 화면은 전체 높이를 drag 로 선언한다 — 자체 데스크톱 앱용 선언이 웹에도 실려 온다.
 * 사용자 사이트는 이 창의 타이틀바가 아니므로 페이지 뷰의 선언은 모두 무효로 한다. 사용자 원본의 !important 는
 * 작성자 스타일(인라인 포함)을 이긴다. Fleet 의 chrome 문서와 Console 창의 드래그 영역은 다른 webContents 라 닿지 않는다.
 */
const PAGE_NO_DRAG_CSS = "*, *::before, *::after { -webkit-app-region: no-drag !important; app-region: no-drag !important; }";

interface ViewportCapture { readonly clip: CaptureRect; readonly scale: number; readonly format: "png" | "jpeg"; readonly quality: number }

/**
 * clip 이 붙은 캡처를 셸이 대신 풀 수 있는 모양인지. 전체 페이지(captureBeyondViewport)나 nativeImage 가 쓰지 못하는
 * 형식은 Chromium 에 그대로 맡긴다.
 */
function viewportCapture(params: Record<string, unknown>): ViewportCapture | null {
  if (params.captureBeyondViewport === true || params.fromSurface === false) return null;
  const format = params.format === undefined || params.format === "png" ? "png" : params.format === "jpeg" ? "jpeg" : null;
  if (!format) return null;
  const clip = params.clip as Record<string, unknown> | undefined;
  if (!clip || typeof clip !== "object") return null;
  const x = Number(clip.x), y = Number(clip.y), width = Number(clip.width), height = Number(clip.height);
  const scale = clip.scale === undefined ? 1 : Number(clip.scale);
  if (![x, y, width, height, scale].every(Number.isFinite) || width <= 0 || height <= 0 || scale <= 0) return null;
  const quality = typeof params.quality === "number" && Number.isFinite(params.quality) ? Math.min(100, Math.max(0, Math.round(params.quality))) : DEFAULT_JPEG_QUALITY;
  return { clip: { x, y, width, height }, scale, format, quality };
}

interface CaptureScales {
  /** 출력 px ÷ CSS px — Chromium 의 clip 계약(CSS × clip.scale × 기기 배율). 페이지 스케일은 들어가지 않는다. */
  readonly output: number;
  /** 원본 표면 px ÷ CSS px — 기기 배율 × 페이지 스케일. 뷰포트 meta 가 없는 모바일 페이지는 1보다 작아진다. */
  readonly source: number;
  /** 스크롤바를 뺀 뷰포트(CSS px). */
  readonly viewport: { readonly width: number; readonly height: number };
}

function captureScales(metrics: unknown, clipScale: number): CaptureScales | null {
  const box = (value: unknown) => (value && typeof value === "object" ? value as Record<string, unknown> : {});
  const visual = box((metrics as Record<string, unknown> | null)?.visualViewport);
  const css = box((metrics as Record<string, unknown> | null)?.cssVisualViewport);
  const device = Number(visual.clientWidth) / Number(css.clientWidth);
  const pageScale = visual.scale === undefined ? 1 : Number(visual.scale);
  const width = Number(css.clientWidth), height = Number(css.clientHeight);
  if (![device, pageScale, width, height].every(Number.isFinite) || device <= 0 || pageScale <= 0 || width <= 0 || height <= 0) return null;
  return { output: clipScale * device, source: device * pageScale, viewport: { width, height } };
}

const safeSize = (width: number, height: number, maxPixels: number): boolean =>
  Number.isSafeInteger(width) && Number.isSafeInteger(height) && width >= 1 && height >= 1
  && width <= CAPTURE_MAX_SIDE && height <= CAPTURE_MAX_SIDE && width * height <= maxPixels;

/**
 * 요청 clip(뷰포트 CSS 좌표)을 원본 표면 위의 자르기와 요청 크기 캔버스 위의 자리로 옮긴다. 표면 밖으로 나간 부분은
 * 늘리지 않고 비워 둔다 — 출력 1px 이 늘 같은 CSS 거리여야 콘솔이 알린 offset·배율로 되짚은 좌표가 맞는다.
 */
function capturePlan(capture: ViewportCapture, scales: CaptureScales, surface: { width: number; height: number }): CapturePlan {
  const { clip } = capture;
  const size = { width: Math.round(clip.width * scales.output), height: Math.round(clip.height * scales.output) };
  if (!safeSize(size.width, size.height, CAPTURE_MAX_OUTPUT_PIXELS)) throw new Error("browser_capture_region_too_large");
  // 계산한 원본 배율이 실제 표면과 맞는지 — 어긋나면 엉뚱한 곳을 자르게 되므로 조용히 진행하지 않는다.
  const slack = CAPTURE_SCROLLBAR_ALLOWANCE_CSS * scales.source + 2;
  const expected = { width: scales.viewport.width * scales.source, height: scales.viewport.height * scales.source };
  if (surface.width + 2 < expected.width || surface.width > expected.width + slack || surface.height + 2 < expected.height || surface.height > expected.height + slack) {
    throw new Error("browser_capture_geometry_mismatch");
  }
  // 표면이 담은 CSS 범위(스크롤바 포함)와 clip 의 교집합.
  const x0 = Math.max(clip.x, 0), y0 = Math.max(clip.y, 0);
  const x1 = Math.min(clip.x + clip.width, surface.width / scales.source), y1 = Math.min(clip.y + clip.height, surface.height / scales.source);
  const crop = { x: Math.round(x0 * scales.source), y: Math.round(y0 * scales.source), width: 0, height: 0 };
  crop.width = Math.min(surface.width, Math.round(x1 * scales.source)) - crop.x;
  crop.height = Math.min(surface.height, Math.round(y1 * scales.source)) - crop.y;
  if (!(x1 > x0 && y1 > y0) || crop.width < 1 || crop.height < 1) throw new Error("browser_capture_outside_viewport");
  const whole = x0 === clip.x && y0 === clip.y && x1 === clip.x + clip.width && y1 === clip.y + clip.height;
  let place: CaptureRect = { x: 0, y: 0, width: size.width, height: size.height };
  if (!whole) {
    const x = Math.min(size.width - 1, Math.round((x0 - clip.x) * scales.output));
    const y = Math.min(size.height - 1, Math.round((y0 - clip.y) * scales.output));
    place = { x, y, width: Math.max(1, Math.min(size.width - x, Math.round((x1 - x0) * scales.output))), height: Math.max(1, Math.min(size.height - y, Math.round((y1 - y0) * scales.output))) };
  }
  return { crop, place, size, format: capture.format, quality: capture.quality };
}

export interface BrowserViewStreamInfo {
  readonly view: WebContentsView;
  readonly attached: boolean;
  readonly watching: boolean;
  readonly emulated: boolean;
  readonly cssWidth: number;
  readonly cssHeight: number;
}

export interface BrowserStreamJpegFallbackOptions {
  readonly quality: ViewerCaptureQuality;
  readonly onFrame: (frame: ViewerFrame) => void;
}

export interface DesktopBrowserViews {
  start(origin: string): Promise<void>;
  stop(): void;
  /** 창 크기가 바뀌었다 — 표면과 놓인 자리를 다시 계산한다. */
  refresh(): void;
  /** 표면이 페이지 자리를 바꿨다 — 놓인 뷰만 다시 놓는다(표면은 건드리지 않는다). */
  places(): void;
  relaySurface(surface: DesktopBrowserSurfaceRelay): void;
  /** 전역 Console 단축키는 수동 문서가 아니라 앱 controller 한 곳으로 보낸다. */
  attachShortcutSource(contents: WebContents): void;
  /** 통합 송신기용 뷰 조회(관리 세션 전용). */
  getViewForStream?(viewId: string): BrowserViewStreamInfo | null;
  /** 통합 송신기 JPEG 폴백 제어(`null` 전달 시 즉시 중지). GPU 캡처 경로와 동시에 돌리지 않는다. */
  setStreamJpegFallback?(viewId: string, options: BrowserStreamJpegFallbackOptions | null): void;
  /** 1:1 확대 팬 중 투명 오버레이가 받은 포인터·휠 입력을 보정된 CSS 좌표로 표시 중인 뷰에 전달한다. */
  dispatchPanInput?(input: Omit<ChromeViewportPanInput, "surface">): void;
  /** 표시 중인 네이티브 페이지 뷰의 배율을 한 칸 조정하거나 100%로 되돌린다. 잠긴 탭·에이전트 키 송신 중에는 건드리지 않는다. */
  zoomVisiblePage?(direction: "in" | "out" | "reset"): boolean;
  /** 표시 중인 네이티브 페이지 뷰를 새로고침한다(캐시 무시 포함). 잠긴 탭·에이전트 키 송신 중에는 건드리지 않는다. */
  reloadVisiblePage?(ignoreCache?: boolean): boolean;
  /** 표시 중인 네이티브 페이지 뷰에서 Chromium 페이지 내 찾기를 실행한다. */
  findInVisiblePage?(
    text: string,
    options?: { readonly forward?: boolean; readonly findNext?: boolean },
  ): Promise<{ readonly activeMatchOrdinal: number; readonly matches: number } | null>;
  /** 진행 중이던 페이지 내 찾기 강조 표시를 모두 지운다. */
  stopFindInVisiblePage?(): void;
  /** 표시 중인 네이티브 페이지 뷰에 에이전트가 방금 키 이벤트를 주입 중인지(메뉴 단축키 오발 방지용). */
  isVisiblePageAgentKeyActive?(): boolean;
}

export interface EmulatedViewportFit {
  readonly rect: Rectangle;
  /**
   * 1:1(`displayScale === "actual"`)에서 고정 뷰포트가 패널을 넘길 때 Chromium `Emulation.setDeviceMetricsOverride({ viewport })`로
   * 적용할 팬 오프셋·표시 영역(DIP). `rect` 자체는 항상 `container` 안에 머물러 macOS에서 주소창 위로 번지지 않는다.
   */
  readonly viewportOffset: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null;
  /** V1: Proportional fit scale (`0.25..1`) matched with `Emulation.setDeviceMetricsOverride({ scale })` when the emulated viewport exceeds the container. */
  readonly scale: number;
  readonly emulated: boolean;
}

/**
 * V1/고칠 것 2·4: 모바일·태블릿 등 고정 뷰포트 에뮬레이션 시 네이티브 페이지 뷰의 배치 rect 와 표시 배율을 계산한다.
 * - `displayScale === "actual"`(1:1): 페이지 논리 크기를 그대로 유지(`scale: 1`)하고, `rect`는 항상 패널 안에 둔 채
 *   넘치는 부분은 `viewportOffset`(`Emulation.setDeviceMetricsOverride.viewport`)으로 팬한다.
 * - 기본(`"fit"`): 컨테이너 폭·높이가 에뮬레이션 뷰포트보다 작으면 비례 축소(`0.25..1`)해 우측·하단 잘림을 방지한다.
 * - 반응형(`responsive`)이거나 유효 크기가 없으면 컨테이너 rect 그대로와 `scale: 1`, `viewportOffset: null`을 반환한다.
 */
export function computeEmulatedViewportFit(
  container: Rectangle,
  viewport: { readonly preset: string; readonly width: number; readonly height: number; readonly displayScale?: "fit" | "actual" } | null | undefined,
  pan?: { readonly x: number; readonly y: number } | null,
): EmulatedViewportFit {
  if (!viewport || viewport.preset === "responsive" || viewport.width <= 0 || viewport.height <= 0 || container.width <= 0 || container.height <= 0) {
    return { rect: container, viewportOffset: null, scale: 1, emulated: false };
  }
  if (viewport.displayScale === "actual") {
    const vw = Math.max(1, Math.round(viewport.width));
    const vh = Math.max(1, Math.round(viewport.height));
    const visibleW = Math.min(container.width, vw);
    const visibleH = Math.min(container.height, vh);
    const x = container.x + Math.max(0, Math.floor((container.width - visibleW) / 2));
    const y = container.y + Math.max(0, Math.floor((container.height - visibleH) / 2));
    const maxPanX = Math.max(0, vw - visibleW);
    const maxPanY = Math.max(0, vh - visibleH);
    const panX = Math.max(0, Math.min(maxPanX, Math.round(pan?.x ?? 0)));
    const panY = Math.max(0, Math.min(maxPanY, Math.round(pan?.y ?? 0)));
    return {
      rect: { x, y, width: visibleW, height: visibleH },
      viewportOffset: panX > 0 || panY > 0 ? { x: panX, y: panY, width: visibleW, height: visibleH } : null,
      scale: 1,
      emulated: true,
    };
  }
  const scale = Math.max(0.25, Math.min(1, container.width / viewport.width, container.height / viewport.height));
  const width = Math.min(container.width, Math.max(1, Math.round(viewport.width * scale)));
  const height = Math.min(container.height, Math.max(1, Math.round(viewport.height * scale)));
  const x = container.x + Math.max(0, Math.floor((container.width - width) / 2));
  const y = container.y + Math.max(0, Math.floor((container.height - height) / 2));
  return { rect: { x, y, width, height }, viewportOffset: null, scale, emulated: true };
}

/**
 * `window.open` 의 기능 문자열이 창(팝업)을 요구하는가. HTML 명세처럼 `noopener`·`noreferrer` 는 창 기능이 아니라서, 그것뿐이면
 * 탭이다. Shift 클릭도 disposition 은 `new-window` 이지만 기능이 비어 있어 창이 아니다.
 */
export function featuresRequestPopup(features: string): boolean {
  return features.split(",").some((token) => {
    const key = token.split("=")[0]!.trim().toLowerCase();
    return key !== "" && key !== "noopener" && key !== "noreferrer";
  });
}

/**
 * 페이지가 연 창이 받을 만한 주소인가 — Console 의 `admit` 과 같은 스킴(http·https·about)에, opener 와 같은 출처의 `blob:` 을 더한다.
 * 그 밖(`data:` 등)은 새 탭으로도 같은 뷰로도 열지 않는다. (`javascript:`·빈 주소는 Chromium 이 `about:blank` 로 넘긴다.)
 */
export function pageOpenUrlAllowed(url: string, openerUrl: string): boolean {
  let target: URL;
  try { target = new URL(url); } catch { return false; }
  if (target.protocol === "http:" || target.protocol === "https:" || target.protocol === "about:") return true;
  if (target.protocol !== "blob:") return false;
  try {
    const opener = new URL(openerUrl);
    return (opener.protocol === "http:" || opener.protocol === "https:") && target.origin === opener.origin;
  } catch { return false; }
}

/**
 * 페이지의 alert·confirm·prompt 를 OS 메시지 상자 대신 브라우저 안에서 답하게 한다. Electron 의 기본 처리는 WebContents 마다 붙는
 * 비공개 `-run-dialog` 리스너가 `dialog.showMessageBox` 로 앱 밖 창을 띄우거나 prompt 를 즉시 거절하는 것이고(v43.1.0 `lib/browser/api/web-contents.ts`),
 * CDP 로 답해도 그 창은 남는다. 리스너를 바꿔 창을 띄우지 않고 콜백만 쥔다 — 대화상자는 `Page.javascriptDialogOpening` 으로
 * Console 에 올라가고, 사람(크롬 표시줄)과 에이전트(`computer`)가 `Page.handleJavaScriptDialog`(prompt 텍스트 포함)로 답한다.
 * 문서를 떠나는 항해가 시작되면 크롬처럼 취소로 닫는다 — 대화상자에 막힌 렌더러는 항해를 끝내지 못하고, 그때는
 * CDP 로도 답할 수 없다. 비공개 이벤트이므로 Electron 을 올릴 때 다시 확인한다.
 */
function holdPageDialogs(contents: WebContents): (accept: boolean | null) => void {
  type Answer = (success: boolean, input: string) => void;
  const emitter = contents as unknown as NodeJS.EventEmitter;
  // WebContents 에는 한 번에 대화상자 하나만 뜬다.
  let held: Answer | null = null;
  const release = (accept: boolean | null): void => {
    const answer = held;
    held = null;
    if (answer && accept !== null) { try { answer(accept, ""); } catch { /* 이미 닫힌 페이지 */ } }
  };
  emitter.removeAllListeners("-run-dialog");
  emitter.on("-run-dialog", (_info: { dialogType?: string }, callback: Answer) => {
    held = callback;
  });
  contents.on("did-start-navigation", (details) => { if (details.isMainFrame && !details.isSameDocument) release(false); });
  return release;
}

const BROWSER_PROMPT_IPC_CHANNEL = "fleet-browser:prompt";
const BROWSER_PROMPT_TEXT_MAX = 2_000;
const BROWSER_PROMPT_INSTALL_SCRIPT = `(() => {
  const bridge = window.__fleetPromptBridge;
  if (typeof bridge !== "function") return;
  try { delete window.__fleetPromptBridge; } catch {}
  Object.defineProperty(window, "prompt", {
    value: function prompt(message = "", defaultValue = "") {
      return bridge(message, defaultValue);
    },
    writable: true,
    configurable: true,
    enumerable: true,
  });
})();`;

/**
 * B1: macOS에서 탭 전환·숨김 시 내려가는 뷰에 열린 네이티브 `<select>` 팝업(NSMenu)을 닫기 위해
 * shadowRoot 및 동일 출처 iframe까지 활성 요소를 추적해 blur하고, 실제 요소를 blur했는지 돌려준다.
 */
const BLUR_ACTIVE_ELEMENT_SCRIPT = `(() => {
  let doc = document;
  let active = doc.activeElement;
  for (let depth = 0; depth < 16 && active; depth++) {
    if (active.shadowRoot && active.shadowRoot.activeElement) {
      active = active.shadowRoot.activeElement;
      continue;
    }
    if (active.tagName === "IFRAME") {
      try {
        const innerDoc = active.contentDocument;
        if (innerDoc && innerDoc.activeElement) {
          doc = innerDoc;
          active = innerDoc.activeElement;
          continue;
        }
      } catch {
        break;
      }
    }
    break;
  }
  const owner = active?.ownerDocument ?? doc;
  if (!active || active === owner.body || active === owner.documentElement || typeof active.blur !== "function") {
    return false;
  }
  active.blur();
  return true;
})()`;

interface HeldPromptDialog {
  readonly reply: (accept: boolean, promptText: string) => void;
}

interface LiveView {
  incompleteUrl: string | null;
  readonly frames: BrowserFrameTargets;
  agentChooser?: boolean;
  readonly view: WebContentsView;
  readonly spec: DesktopBrowserView;
  readonly session: Session | undefined;
  readonly contentsId: number | undefined;
  attached: boolean;
  parent: PageHost | null;
  sleeping: boolean;
  /** 화면에 올리기 전에 깨웠다. 올릴 때 한 번 다시 재웠다 깨운다. */
  wokenHidden: boolean;
  focusEmulated: boolean;
  idleTimer: unknown;
  repaint: { ready: Promise<void>; finish: () => void } | null;
  busy: number;
  casting: boolean;
  dialogOpen: boolean;
  presented: boolean | null;
  lastScale: number | null;
  heldPrompt: HeldPromptDialog | null;
  /** 마지막 표시 크기 — 주차 중 창에 맞춘 일시적인 축소로 덮어쓰지 않는다. */
  parkViewport: ParkViewport;
  lastBounds: { x: number; y: number; width: number; height: number } | null;
  lastReportedSize: { width: number; height: number } | null;
  /** Console이 마지막으로 적용한 `Emulation.setDeviceMetricsOverride` 원본 인자(`viewport` 제외). */
  lastEmulationParams: Record<string, unknown> | null;
  /** 현재 Chromium 에뮬레이션에 적용된 1:1 팬 `viewport` 오프셋. */
  appliedViewportOffset: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null;
  /** CDP `Emulation.setDeviceMetricsOverride` 로 적용된 논리 뷰포트 CSS 크기(원격 맞춤·프리셋 포함). */
  deviceMetrics: { readonly width: number; readonly height: number } | null;
  lastStreamMetrics: { readonly emulated: boolean; readonly cssWidth: number; readonly cssHeight: number } | null;
  /**
   * 에이전트가 방금 이 뷰로 보낸 키(CDP `Input.dispatchKeyEvent`). 잠긴 탭뿐 아니라 잠기지 않은 탭에서도
   * 브라우저 단축키·콘솔 단축키가 에이전트 키를 가로채지 않도록 먼저 확인한다. 오래된 것은 버린다.
   */
  agentKeys: { type: "keyDown" | "keyUp"; code?: string; key?: string; at: number }[];
  /** 이 뷰에 에이전트가 마지막으로 키를 보낸 시각(ms). 미처리 키가 메뉴 단축키로 번지는 것을 막는 짧은 가드에 쓴다. */
  lastAgentKeyAt: number;
  /** 대기·실행 중인 `Input.*` 명령 수 — 녹화 `Page.captureScreenshot` 이 입력 배치 중간에 끼어들지 않게 한다. */
  inputPending: number;
  inputIdleWaiters: (() => void)[];
  /** 진행 중인 `Page.captureScreenshot` — Chromium 이 캡처 중 에뮬레이션 배율을 일시 해제하므로 `Input.*` 은 완료 뒤 보낸다. */
  screenshotInFlight: Promise<void> | null;
}

function flushInputIdleWaiters(entry: LiveView): void {
  if (entry.inputIdleWaiters.length === 0) return;
  const waiters = entry.inputIdleWaiters.splice(0);
  for (const wakeWaiter of waiters) wakeWaiter();
}

function waitForInputIdle(entry: LiveView): Promise<void> {
  if (entry.inputPending <= 0) return Promise.resolve();
  return new Promise<void>((resolve) => {
    entry.inputIdleWaiters.push(resolve);
  });
}

async function trackScreenshot<T>(entry: LiveView, work: () => Promise<T>): Promise<T> {
  while (entry.screenshotInFlight) await entry.screenshotInFlight;
  let done!: () => void;
  const token = new Promise<void>((resolve) => { done = resolve; });
  entry.screenshotInFlight = token;
  try {
    return await work();
  } finally {
    if (entry.screenshotInFlight === token) entry.screenshotInFlight = null;
    done();
  }
}

/**
 * clip 을 Chromium 에 넘기면 캡처하는 동안 라이브 뷰에 디바이스 에뮬레이션(배율·viewport offset)이 걸린다 — 사람이 보고
 * 있는 뷰가 한두 프레임 축소된 페이지와 검은 바탕으로 깜빡이고, 스크롤한 페이지에서는 clip 이 문서 좌표로 읽혀 빈 프레임이
 * 나온다. 그래서 셸은 지금 그려진 표면을 clip 없이 받고, 콘솔이 뜻한 뷰포트 CSS 좌표의 clip 과 배율을 여기서 적용한다.
 * `alive` 가 거짓이 되면(만료·중지·뷰 소멸) 늦게 도착한 CDP 응답으로 native 처리를 이어 가지 않는다.
 */
async function captureWithoutEmulation(entry: LiveView, capture: ViewportCapture, compose: NonNullable<DesktopBrowserViewsDeps["composeCapture"]>, alive: () => boolean): Promise<{ data: string }> {
  if (entry.repaint) await entry.repaint.ready;
  if (!alive()) throw new Error("browser_capture_expired");
  const target = entry.view.webContents.debugger;
  let metrics = await target.sendCommand("Page.getLayoutMetrics", {});
  if (!alive()) throw new Error("browser_capture_expired");
  let scales = captureScales(metrics, capture.scale);
  if (!scales) {
    // 방금 생성·재부착된 뷰의 첫 레이아웃 커밋이 아직 도착하지 않았을 수 있어 1회 리페인트 뒤 재조회한다.
    const contents = entry.view.webContents;
    if (!contents.isDestroyed()) {
      contents.invalidate?.();
      if (typeof contents.executeJavaScriptInIsolatedWorld === "function") {
        await withTimeout(
          contents.executeJavaScriptInIsolatedWorld(8, [{
            code: "new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))",
          }]),
          500,
          "browser_capture_repaint_timeout",
        ).catch(() => undefined);
      }
    }
    if (!alive()) throw new Error("browser_capture_expired");
    metrics = await target.sendCommand("Page.getLayoutMetrics", {});
    if (!alive()) throw new Error("browser_capture_expired");
    scales = captureScales(metrics, capture.scale);
  }
  if (!scales) throw new Error("browser_capture_geometry_unavailable");
  // 표면을 받기 전에 출력 한도부터 — 받을 필요도 없는 캡처로 큰 PNG 를 만들지 않는다.
  const output = { width: Math.round(capture.clip.width * scales.output), height: Math.round(capture.clip.height * scales.output) };
  if (!safeSize(output.width, output.height, CAPTURE_MAX_OUTPUT_PIXELS)) throw new Error("browser_capture_region_too_large");
  const surface = await trackScreenshot(
    entry,
    () => withTimeout(
      target.sendCommand("Page.captureScreenshot", { format: "png" }) as Promise<{ data?: unknown }>,
      CAPTURE_TIMEOUT_MS,
      "desktop_command_timeout",
    ),
  );
  if (!alive()) throw new Error("browser_capture_expired");
  if (typeof surface.data !== "string") throw new Error("browser_capture_invalid_image");
  const png = Buffer.from(surface.data, "base64");
  if (png.length < 24 || png.readUInt32BE(0) !== 0x89504e47) throw new Error("browser_capture_invalid_image");
  // 디코드 전에 헤더로 표면 크기부터 본다.
  const dimensions = { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
  if (!safeSize(dimensions.width, dimensions.height, CAPTURE_MAX_SURFACE_PIXELS)) throw new Error("browser_capture_surface_too_large");
  const plan = capturePlan(capture, scales, dimensions);
  if (!alive()) throw new Error("browser_capture_expired");
  // 표면 그대로가 답이면(자르지도 늘이지도 않는 PNG — 화면 배율 그대로 찍은 시트 정지 화면) 디코드·재인코딩 없이 돌려준다.
  const { crop, place, size } = plan;
  if (plan.format === "png" && crop.x === 0 && crop.y === 0 && crop.width === dimensions.width && crop.height === dimensions.height
    && place.x === 0 && place.y === 0 && place.width === crop.width && place.height === crop.height && size.width === crop.width && size.height === crop.height) {
    return { data: surface.data };
  }
  return { data: compose(png, plan) };
}

function formatBeforeInputChord(input: {
  readonly meta: boolean;
  readonly control: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  readonly code: string;
}): string | null {
  // AltGr 는 Windows·Linux 에서만 Alt+Ctrl 동시 활성으로 나타난다. macOS 의 Ctrl+Alt 는 정상 단축키다.
  if (process.platform !== "darwin" && input.alt && input.control) return null;
  if (!input.code) return null;

  const isMac = process.platform === "darwin";
  const parts: string[] = [];
  if (isMac) {
    if (input.meta) parts.push("Mod");
    if (input.control) parts.push("Ctrl");
  } else {
    if (input.control) parts.push("Mod");
  }
  if (input.alt) parts.push("Alt");
  if (input.shift) parts.push("Shift");
  parts.push(input.code);
  return parts.join("+");
}

/** 에이전트가 보낸 키를 기다려 주는 시간 — 명령을 보낸 뒤 이 안에 같은 키가 지나가면 에이전트의 것으로 본다. */
const AGENT_KEY_PASS_MS = 2_000;
/** 에이전트 키 이벤트가 미처리로 메뉴 가속기에 닿는 짧은 구간을 막는 보호 시간. */
const AGENT_KEY_MENU_GUARD_MS = 300;
const FIND_IN_PAGE_TIMEOUT_MS = 500;

/** 물리 코드(event.code)를 Electron sendInputEvent 가 인식하는 keyCode 로 변환한다. */
function codeToKeyCode(code: string): string {
  if (code.startsWith("Key") && code.length === 4) return code.slice(3).toUpperCase();
  if (code.startsWith("Digit") && code.length === 6) return code.slice(5);
  if (code === "Space") return "Space";
  if (code === "Backquote") return "`";
  if (code === "Slash") return "/";
  if (code === "ArrowLeft") return "ArrowLeft";
  if (code === "ArrowRight") return "ArrowRight";
  if (code === "ArrowUp") return "ArrowUp";
  if (code === "ArrowDown") return "ArrowDown";
  return code;
}

function matchesRegisteredShortcut(input: {
  readonly meta: boolean;
  readonly control: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  readonly code: string;
}, registered: ReadonlySet<string>): boolean {
  if (registered.size === 0) return false;
  const chord = formatBeforeInputChord(input);
  if (chord && registered.has(chord)) return true;
  // Non-mac 환경에서 "Ctrl+..." 명시적 등록 호환 (예: Ctrl+Space, Ctrl+KeyK)
  if (process.platform !== "darwin" && input.control && !input.alt) {
    const fallbackParts: string[] = ["Ctrl"];
    if (input.shift) fallbackParts.push("Shift");
    fallbackParts.push(input.code);
    if (registered.has(fallbackParts.join("+"))) return true;
  }
  return false;
}

function beforeInputModifiers(input: {
  readonly meta: boolean;
  readonly control: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
}): ("alt" | "control" | "meta" | "shift")[] {
  const mods: ("alt" | "control" | "meta" | "shift")[] = [];
  if (input.alt) mods.push("alt");
  if (input.control) mods.push("control");
  if (input.meta) mods.push("meta");
  if (input.shift) mods.push("shift");
  return mods;
}

/**
 * 원격 조작 맞춤은 Console 이 실행 측 뷰포트를 에뮬레이션하는 일이다 — 셸은 논리 크기로 뷰 bounds 를 바꾸지 않는다.
 * 뷰 bounds 는 언제나 표면의 페이지 자리(표면이 없으면 주차 기본값)이고, 에뮬레이션된 위젯은 그 자리에서 잘린다.
 */

export function createDesktopBrowserViews(deps: DesktopBrowserViewsDeps): DesktopBrowserViews {
  const fetchFor = deps.fetch ?? globalThis.fetch;
  const log = deps.log ?? (() => {});
  const live = new Map<string, LiveView>();
  const liveByContentsId = new Map<number, LiveView>();
  const markedSessions = new Set<Session>();
  const executed = new Set<number>();
  let origin: string | null = null;
  /** start 마다 오른다 — 재시도 중인 배치가 옛 연결의 것인지 가리는 표. 같은 origin 으로 다시 붙어도 옛 배치는 버린다. */
  let session = 0;
  let generation = -1;
  /** 마지막 스냅샷의 크롬 투영 — 고정 뷰포트 에뮬레이션 시 중앙 배치 계산에 쓴다. */
  let lastChrome: DesktopBrowserChrome | null = null;
  let lastSurface: DesktopBrowserSurface | null = null;
  let visibleViewId: string | null = null;
  const publishSurface = (): void => {
    const incomplete = visibleViewId !== null && live.get(visibleViewId)?.incompleteUrl != null;
    deps.surface.apply(lastSurface, lastChrome && { ...lastChrome, incomplete }, origin);
  };
  /** 마지막 스냅샷을 낸 Console 프로세스의 수명 표. 싣지 않는 옛 Console 이면 null. */
  let epoch: string | null = null;
  let registeredShortcuts = new Set<string>();
  let outbox: DesktopBrowserRelay & { attached: string[]; detached: string[]; popups: DesktopBrowserPopup[]; sizes: { viewId: string; width: number; height: number; scale: number }[]; results: { id: number; result?: unknown; error?: string }[]; events: { viewId: string; method: string; params: Record<string, unknown> }[] } = emptyOutbox();
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let flushing: Promise<void> = Promise.resolve();
  /**
   * 뷰별 native 캡처 줄 — 같은 뷰의 캡처는 순서대로 직렬화하되, 한 뷰·공간의 지연이
   * 다른 뷰·공간의 캡처를 막지 않게 한다. 총 대기·실행 상한(`CAPTURE_QUEUE_LIMIT`)은 전역으로 지킨다.
   */
  const captureChains = new Map<string, Promise<void>>();
  let capturesPending = 0;
  const captureTasks = new Set<{ expire: () => void }>();
  /** 이 채널 수명에 묶인 브라우저 탭 녹화기와 활성 녹화 id → viewId 표. */
  let recorder: DesktopRecorder | null = null;
  const activeRecordings = new Map<string, string>();
  const ensureRecorder = (): DesktopRecorder | null => {
    if (!deps.createRecorder) return null;
    if (!recorder) recorder = deps.createRecorder();
    return recorder;
  };
  /** 지금 Console 이 페이지 팝업을 새 탭으로 받는가(스냅샷의 `popups`). 아니면 팝업을 지금처럼 같은 뷰에서 연다. */
  let popupsAccepted = false;
  /** 지금 Console 이 탭형 열기도 새 탭으로 받는가(스냅샷의 `tabOpens`)와, 더 받지 못하는 뷰. null 이면 옛 Console — 탭형 열기는 같은 뷰에서 연다. */
  let tabOpens: { readonly full: ReadonlySet<string> } | null = null;
  /** Console 의 스냅샷에 아직 오르지 않은 팝업 뷰 — 그동안은 스냅샷에 없다고 거두지 않는다. 값은 받기를 기다리는 만료 타이머. */
  const pendingPopups = new Map<string, ReturnType<typeof setTimeout>>();
  const now = deps.now ?? (() => Date.now());
  const schedule = deps.schedule ?? ((callback: () => void, delayMs: number) => setTimeout(callback, delayMs));
  const cancel = deps.cancel ?? ((handle: unknown) => { clearTimeout(handle as ReturnType<typeof setTimeout>); });
  /**
   * 그 뷰가 에이전트 탭인가 — 통합 스냅샷의 `agent` 표식이 먼저고, 없으면 표시 탭 잠금으로 본다.
   * 잠금은 에이전트가 모는 찰나에만 참이므로 백그라운드 에이전트 탭은 표식으로만 잡힌다.
   */
  const viewIsAgentTab = (spec: DesktopBrowserView): boolean =>
    spec.agent === true || (spec.visible && deps.surface.inputLocked());

  const authHeaders = (): Record<string, string> => {
    const auth = deps.auth?.() ?? null;
    if (!auth?.token || !auth.ownerId) return {};
    return { Authorization: `Bearer ${auth.token}`, [DESKTOP_BROWSER_OWNER_HEADER]: auth.ownerId };
  };
  const helloRelay = (): DesktopBrowserRelay => ({
    hello: {
      product: deps.product(),
      userAgent: deps.userAgent(),
      ...(deps.hostLabel ? { hostLabel: deps.hostLabel() } : {}),
      ...(deps.platform ? { platform: deps.platform } : {}),
      ...(deps.accessPath ? { accessPath: deps.accessPath } : {}),
    },
  });

  const watched = new Set<string>();
  const remoteWatched = new Set<string>();
  const setFileChooserIntercept = (id: string, enabled: boolean): void => {
    const entry = live.get(id);
    if (!entry || !entry.attached || entry.view.webContents.isDestroyed()) return;
    if (typeof entry.view.webContents.debugger?.sendCommand !== "function") return;
    void entry.view.webContents.debugger.sendCommand("Page.setInterceptFileChooserDialog", { enabled: enabled || !!entry.agentChooser }).catch(() => undefined);
  };
  const stopRemoteWatch = (id: string): void => {
    if (!remoteWatched.delete(id)) return;
    setFileChooserIntercept(id, false);
    deps.onRemoteWatch?.(id, false);
    const entry = live.get(id);
    if (entry) reconcileRendering(entry);
  };
  const stopWatch = (id: string): void => {
    stopRemoteWatch(id);
    if (!watched.delete(id)) return;
    stopStreamJpegFallback(id);
    deps.onWatch?.(id, false);
    const entry = live.get(id);
    if (entry) reconcileRendering(entry);
  };
  /**
   * 통합 원격 스트림 송신기의 JPEG 폴백 — GPU 캡처 불가 또는 에뮬레이션 뷰포트일 때만 활성화된다.
   * `Page.screencastFrame` 은 즉시 ack 하고 `onFrame` 으로 전달하며, 정적 페이지의 첫 1장은 `captureViewerFrame` 단발 캡처로 보장한다.
   */
  interface StreamJpegFallbackState {
    readonly quality: ViewerCaptureQuality;
    readonly onFrame: (frame: ViewerFrame) => void;
    seen: boolean;
    pending: ViewerFrame | null;
    lastDelivered: number;
    timer: unknown;
    disposed: boolean;
  }
  const streamJpegFallbacks = new Map<string, StreamJpegFallbackState>();
  // 주차는 입력·배치 정책이다. 렌더링은 실제 소비자가 없는 사람 탭만 잠시 뒤에 쉰다.
  const cancelIdle = (entry: LiveView): void => {
    if (entry.idleTimer !== null) cancel(entry.idleTimer);
    entry.idleTimer = null;
  };
  const focusMethod = "Emulation.setFocusEmulationEnabled";
  const setFocusEmulation = async (entry: LiveView, enabled: boolean): Promise<void> => {
    const target = entry.view.webContents.debugger;
    try {
      if (!target.isAttached()) return;
      entry.focusEmulated = enabled;
      await target.sendCommand(focusMethod, { enabled });
    } catch {
      if (entry.focusEmulated === enabled) entry.focusEmulated = !enabled;
    }
  };
  // Windows 에서는 불투명한 Console 뒤의 뷰를 그리려면 포커스 에뮬레이션이 필요하다.
  // 사람 탭은 한 번만 켜도 이후 타이머 제한이 약해지므로 단순 로딩·표시에는 켜지 않는다.
  const needsFocus = (entry: LiveView): boolean => {
    const { id } = entry.spec;
    return viewIsAgentTab(entry.spec) || entry.casting || watched.has(id) || remoteWatched.has(id) || streamJpegFallbacks.has(id);
  };
  const sleep = (entry: LiveView): void => {
    entry.view.webContents.setBackgroundThrottling(true);
    entry.view.setVisible(false);
    entry.sleeping = true;
    entry.wokenHidden = false;
  };
  // setBackgroundThrottling(false) 는 가려진 뷰의 위젯도 보임으로 바꾼다. Windows 에서는 그 뒤 화면에 올려도 페이지 자리가
  // 어둡게 남으므로, 표시할 뷰는 화면에 올린 다음 깨우고 가려진 채 깨운 뷰는 올릴 때 다시 재웠다 깨운다.
  const wake = (entry: LiveView, visual = false): void => {
    cancelIdle(entry);
    const contents = entry.view.webContents;
    const focus = visual || needsFocus(entry);
    if (entry.sleeping) {
      entry.sleeping = false;
      entry.wokenHidden = entry.presented !== true;
      entry.view.setVisible(true);
      contents.setBackgroundThrottling(false);
      if (!focus || entry.focusEmulated) contents.invalidate();
    }
    if (!focus || entry.focusEmulated || entry.repaint) return;
    const focused = setFocusEmulation(entry, true);
    // macOS 에서는 hidden/0×0 캡처가 불안정하다. 주차 크기를 유지하고, 이전 표면 대신
    // 깨어난 문서의 첫 paint 뒤에 캡처한다. 이동·모달로 RAF 가 막혀도 CDP 를 가두지 않는다.
    let resolve!: () => void;
    const ready = new Promise<void>((done) => { resolve = done; });
    const finish = (): void => {
      if (entry.repaint?.ready !== ready) return;
      cancel(timer);
      entry.repaint = null;
      resolve();
      const { id } = entry.spec;
      if (live.get(id) === entry && watched.has(id)) deps.onWatch?.(id, true);
    };
    const timer = schedule(finish, 1_000);
    entry.repaint = { ready, finish };
    void focused.then(async () => {
      if (entry.repaint?.ready !== ready || contents.isDestroyed()) return;
      contents.invalidate();
      await contents.executeJavaScriptInIsolatedWorld(8, [{
        code: "new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))",
      }]);
    }).then(finish, finish);
  };
  const reconcileRendering = (entry: LiveView, idle = false): void => {
    const { id } = entry.spec;
    const contents = entry.view.webContents;
    if (live.get(id) !== entry || contents.isDestroyed()) return;
    if (entry.presented || needsFocus(entry) || entry.busy || entry.dialogOpen || entry.heldPrompt || pendingPopups.has(id)
      || contents.isLoading?.() || contents.isCurrentlyAudible?.()) {
      wake(entry);
    } else if (!entry.sleeping && entry.idleTimer === null) {
      if (idle) {
        sleep(entry);
        if (entry.focusEmulated) void setFocusEmulation(entry, false);
      } else {
        entry.idleTimer = schedule(() => {
          entry.idleTimer = null;
          reconcileRendering(entry, true);
        }, 2_000);
      }
    }
  };
  // 겹치는 명령은 마지막 응답(캡처는 큐 만료 포함)까지 함께 유지한다.
  const hold = (entry: LiveView, visual: boolean): (() => void) => {
    if (entry.parent && entry.parent.isVisible?.() === false) {
      place(entry);
    }
    entry.busy++;
    wake(entry, visual && !entry.presented);
    return () => {
      entry.busy--;
      reconcileRendering(entry);
    };
  };

  const stopStreamJpegFallback = (id: string, options: { readonly notify?: boolean } = {}): void => {
    const state = streamJpegFallbacks.get(id);
    if (!state) return;
    state.disposed = true;
    if (state.timer !== null) cancel(state.timer);
    state.timer = null;
    streamJpegFallbacks.delete(id);
    if (options.notify === false) return;
    const entry = live.get(id);
    if (entry) reconcileRendering(entry);
    const contents = entry?.view.webContents;
    if (!contents || (typeof contents.isDestroyed === "function" && contents.isDestroyed())) return;
    if (typeof contents.debugger?.sendCommand !== "function") return;
    void contents.debugger.sendCommand("Page.stopScreencast").catch(() => undefined);
  };
  const flushStreamJpegFallback = (id: string): void => {
    const state = streamJpegFallbacks.get(id);
    if (!state || state.disposed || !state.pending || state.timer !== null) return;
    const interval = Math.max(VIEWER_FRAME_ACTIVE_INTERVAL_MS, VIEWER_CAPTURE_PROFILES[state.quality].intervalMs);
    const deliver = (): void => {
      state.timer = null;
      const current = streamJpegFallbacks.get(id);
      if (!current || current.disposed || !current.pending) return;
      const frame = current.pending;
      current.pending = null;
      current.lastDelivered = now();
      current.seen = true;
      current.onFrame(frame);
    };
    const wait = state.lastDelivered === 0 ? 0 : Math.max(0, interval - (now() - state.lastDelivered));
    if (wait === 0) {
      deliver();
      return;
    }
    state.timer = schedule(deliver, wait);
  };
  const setStreamJpegFallback = (id: string, options: BrowserStreamJpegFallbackOptions | null): void => {
    stopStreamJpegFallback(id);
    if (!options) return;
    const entry = live.get(id);
    if (!entry || !entry.attached) return;
    const contents = entry.view.webContents;
    if (typeof contents.isDestroyed === "function" && contents.isDestroyed()) return;
    const profile = VIEWER_CAPTURE_PROFILES[options.quality];
    const state: StreamJpegFallbackState = {
      quality: options.quality,
      onFrame: options.onFrame,
      seen: false,
      pending: null,
      lastDelivered: 0,
      timer: null,
      disposed: false,
    };
    streamJpegFallbacks.set(id, state);
    wake(entry);
    void startFallback(entry, state, profile);
  };
  const startFallback = async (entry: LiveView, state: StreamJpegFallbackState, profile: ViewerCaptureProfile): Promise<void> => {
    const id = entry.spec.id;
    const contents = entry.view.webContents;
    if (entry.repaint) await entry.repaint.ready;
    if (state.disposed || contents.isDestroyed()) return;
    if (typeof contents.debugger?.sendCommand === "function") {
      void contents.debugger.sendCommand("Page.startScreencast", {
        format: "jpeg",
        quality: profile.quality,
        maxWidth: profile.maxWidth,
        maxHeight: profile.maxHeight,
        everyNthFrame: 1,
      }).catch(() => {
        if (streamJpegFallbacks.get(id) === state) {
          // startScreencast 실패 시 초기 captureViewerFrame 폴백에 맡긴다.
        }
      });
    }
    if (deps.captureViewerFrame) {
      const token = session;
      void deps.captureViewerFrame(entry.view, { profile }).then((frame) => {
        if (session !== token || state.disposed || streamJpegFallbacks.get(id) !== state || state.seen || !frame) return;
        state.pending = frame;
        flushStreamJpegFallback(id);
      }).catch(() => undefined);
    }
  };
  const onScreencastFrame = (id: string, params: Record<string, unknown>): void => {
    const fallbackState = streamJpegFallbacks.get(id);
    const entry = live.get(id);
    if (!fallbackState || !entry) return;
    const contents = entry.view.webContents;
    if (typeof contents.debugger?.sendCommand === "function") {
      void contents.debugger.sendCommand("Page.screencastFrameAck", { sessionId: params.sessionId }).catch(() => undefined);
    }
    const data = params.data;
    if (typeof data !== "string" || data.length === 0) return;
    const jpeg = Buffer.from(data, "base64");
    // JPEG 매직 — 손상된 장을 스트림에 올리지 않는다.
    if (jpeg.length < 3 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8 || jpeg[2] !== 0xff) return;
    const metadata = (params.metadata && typeof params.metadata === "object" ? params.metadata : {}) as { deviceWidth?: unknown; deviceHeight?: unknown };
    const cssOf = (value: unknown, fallback: number): number => {
      const size = Number(value);
      return Number.isFinite(size) && size >= 1 && size <= 10_000 ? Math.round(size) : fallback;
    };
    const cssWidth = cssOf(metadata.deviceWidth, Math.max(1, Math.round(entry.lastBounds?.width ?? 1)));
    const cssHeight = cssOf(metadata.deviceHeight, Math.max(1, Math.round(entry.lastBounds?.height ?? 1)));
    const profile = VIEWER_CAPTURE_PROFILES[fallbackState.quality];
    const scale = Math.min(1, profile.maxWidth / cssWidth, profile.maxHeight / cssHeight);
    fallbackState.pending = {
      jpeg,
      width: Math.max(1, Math.round(cssWidth * scale)),
      height: Math.max(1, Math.round(cssHeight * scale)),
      cssWidth,
      cssHeight,
    };
    flushStreamJpegFallback(id);
  };
  function reconcileWatched(ids: ReadonlySet<string>, remoteIds: ReadonlySet<string>): void {
    for (const id of [...watched]) if (!ids.has(id) || !live.has(id)) stopWatch(id);
    for (const id of ids) {
      const entry = live.get(id);
      if (!entry || watched.has(id)) continue;
      watched.add(id);
      wake(entry);
      if (!entry.repaint) deps.onWatch?.(id, true);
    }
    for (const id of [...remoteWatched]) if (!remoteIds.has(id) || !live.has(id)) stopRemoteWatch(id);
    for (const id of remoteIds) {
      const entry = live.get(id);
      if (!entry || remoteWatched.has(id)) continue;
      remoteWatched.add(id);
      wake(entry);
      setFileChooserIntercept(id, true);
      deps.onRemoteWatch?.(id, true);
    }
  }

  function emptyOutbox() { return { attached: [] as string[], detached: [] as string[], popups: [] as DesktopBrowserPopup[], sizes: [] as { viewId: string; width: number; height: number; scale: number }[], results: [] as { id: number; result?: unknown; error?: string }[], events: [] as { viewId: string; method: string; params: Record<string, unknown> }[] }; }
  let relayExtrasJson = "";
  const changedRelayExtras = (): Pick<DesktopBrowserRelay, "selectPopup" | "permissionPrompts" | "passwordPrompt"> | null => {
    if (!deps.relayExtras) return null;
    const extras = deps.relayExtras();
    const json = JSON.stringify(extras);
    if (json === relayExtrasJson) return null;
    relayExtrasJson = json;
    return extras;
  };

  const scheduleFlush = (): void => {
    if (flushTimer !== null) return;
    flushTimer = setTimeout(() => { flushTimer = null; flush(); }, RELAY_FLUSH_MS);
  };

  const flush = (): void => {
    const target = origin;
    const token = session;
    if (!target) { outbox = emptyOutbox(); return; }
    const extras = changedRelayExtras();
    if (!outbox.surface && outbox.attached.length + outbox.detached.length + outbox.popups.length + outbox.sizes.length + outbox.results.length + outbox.events.length === 0 && extras === null) return;
    const batch = outbox;
    outbox = emptyOutbox();
    const body: DesktopBrowserRelay = {
      ...(batch.surface ? { surface: batch.surface } : {}),
      ...(batch.attached.length ? { attached: batch.attached } : {}),
      ...(batch.detached.length ? { detached: batch.detached } : {}),
      // 크기 보고보다 앞에 — Console 은 팝업을 등록한 뒤에야 그 뷰의 크기를 받는다.
      ...(batch.popups.length ? { popups: batch.popups } : {}),
      ...(batch.sizes.length ? { sizes: batch.sizes } : {}),
      ...(batch.results.length ? { results: batch.results } : {}),
      ...(batch.events.length ? { events: batch.events } : {}),
      ...(extras ?? {}),
    };
    // 순서가 곧 의미다(이벤트·응답) — 한 번에 하나씩, 앞 것이 닿은 뒤에 보낸다. 닿지 않으면 같은 자리에서 잠시 뒤 다시
    // 보낸다: 뒤에 줄 선 배치는 이 배치가 닿을 때까지 기다린다. 부착 통지나 명령 응답 하나가 사라지거나 순서가 뒤집히면
    // 콘솔은 시간 초과까지 기다리거나 페이지 상태를 거꾸로 읽는다.
    flushing = flushing.then(async () => {
      while (session === token) {
        if (await send(target, body)) return;
        await new Promise((resolve) => setTimeout(resolve, RELAY_RETRY_MS));
      }
    }).catch(() => undefined);
  };

  const send = async (target: string, body: DesktopBrowserRelay): Promise<boolean> => {
    try {
      const response = await fetchFor(`${target}${DESKTOP_BROWSER_RELAY_PATH}`, { method: "POST", headers: { ...browserJsonHeaders(target), ...authHeaders() }, body: JSON.stringify(body) });
      if (response.ok) return true;
      log(`browser relay rejected status=${response.status}`);
      // 콘솔이 몸을 거절한 것(400)은 다시 보내도 같다 — 버린다. 나머지는 잠시 뒤 다시.
      return response.status === 400;
    } catch (error) {
      log(`browser relay failed: ${error instanceof Error ? error.message : "unknown"}`);
      return false;
    }
  };

  const push = (partial: Partial<typeof outbox>): void => {
    if (partial.attached) outbox.attached.push(...partial.attached);
    if (partial.detached) outbox.detached.push(...partial.detached);
    if (partial.popups) outbox.popups.push(...partial.popups);
    if (partial.sizes) outbox.sizes.push(...partial.sizes);
    if (partial.results) outbox.results.push(...partial.results);
    if (partial.events) { outbox.events.push(...partial.events); if (outbox.events.length >= RELAY_MAX_EVENTS) { flush(); return; } }
    scheduleFlush();
  };

  /** 콘솔 엔진은 attach 직후 viewSize 가 필요하다 — viewId 별 실제 DIP 만 올린다. */
  const reportSize = (viewId: string, bounds: { width: number; height: number }): void => {
    const entry = live.get(viewId);
    const scale = (entry?.parent ?? deps.shell())?.scale() ?? 1;
    if (entry) entry.lastScale = scale;
    push({ sizes: [{ viewId, width: bounds.width, height: bounds.height, scale }] });
  };

  const emulatedViewportFor = (viewId: string): { readonly preset: string; readonly width: number; readonly height: number; readonly displayScale?: "fit" | "actual" } | null => {
    if (!lastChrome) return null;
    const tab = lastChrome.tabs.find((candidate) => candidate.id === viewId);
    if (tab?.viewport) return tab.viewport;
    return lastChrome.viewport ?? null;
  };

  const parseDeviceMetricsSize = (
    params: Record<string, unknown>,
  ): { readonly width: number; readonly height: number } | null => {
    const width = Number(params.width);
    const height = Number(params.height);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1 || width > 10_000 || height > 10_000) {
      return null;
    }
    return { width: Math.round(width), height: Math.round(height) };
  };

  const viewStreamMetrics = (entry: LiveView): { readonly emulated: boolean; readonly cssWidth: number; readonly cssHeight: number } => {
    const vp = emulatedViewportFor(entry.spec.id);
    const emulated = vp !== null && vp.preset !== "responsive" && vp.width > 0 && vp.height > 0;
    const cssWidth = Math.max(
      1,
      Math.round(entry.deviceMetrics?.width ?? (emulated ? vp.width : (entry.lastBounds?.width ?? entry.parkViewport.width))),
    );
    const cssHeight = Math.max(
      1,
      Math.round(entry.deviceMetrics?.height ?? (emulated ? vp.height : (entry.lastBounds?.height ?? entry.parkViewport.height))),
    );
    return { emulated, cssWidth, cssHeight };
  };

  const notifyViewViewportIfChanged = (entry: LiveView): void => {
    const next = viewStreamMetrics(entry);
    const prev = entry.lastStreamMetrics;
    if (
      prev !== null
      && prev.emulated === next.emulated
      && prev.cssWidth === next.cssWidth
      && prev.cssHeight === next.cssHeight
    ) {
      return;
    }
    entry.lastStreamMetrics = next;
    deps.onViewViewportChanged?.(entry.spec.id, next);
  };

  const getViewForStream = (viewId: string): BrowserViewStreamInfo | null => {
    const entry = live.get(viewId);
    if (!entry) return null;
    if (typeof entry.view.webContents.isDestroyed === "function" && entry.view.webContents.isDestroyed()) {
      return null;
    }
    const metrics = viewStreamMetrics(entry);
    return {
      view: entry.view,
      attached: entry.attached,
      watching: watched.has(viewId) && !entry.repaint,
      emulated: metrics.emulated,
      cssWidth: metrics.cssWidth,
      cssHeight: metrics.cssHeight,
    };
  };

  const sameViewportOffset = (
    a: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null,
    b: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null,
  ): boolean => {
    if (a === b) return true;
    if (!a || !b) return false;
    return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
  };

  const syncViewportOffset = (
    entry: LiveView,
    desired: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null,
  ): void => {
    if (sameViewportOffset(entry.appliedViewportOffset, desired)) return;
    entry.appliedViewportOffset = desired ? { ...desired } : null;
    if (!entry.attached || !entry.lastEmulationParams || entry.view.webContents.isDestroyed()) return;
    if (typeof entry.view.webContents.debugger?.sendCommand !== "function") return;
    const nextParams: Record<string, unknown> = {
      ...entry.lastEmulationParams,
      ...(desired ? { viewport: { x: desired.x, y: desired.y, width: desired.width, height: desired.height, scale: 1 } } : {}),
    };
    void entry.view.webContents.debugger.sendCommand("Emulation.setDeviceMetricsOverride", nextParams).catch(() => undefined);
  };

  /** 스냅샷의 크롬 뷰포트. 고정 뷰포트 에뮬레이션(모바일·태블릿)이면 페이지 영역 중앙에 배치한다. */
  const place = (entry: LiveView, target = deps.surface.target()): void => {
    // `visible` 은 사용자에게 보여 줄지(presentation)이지, 네이티브 setVisible 이 아니다. 자리가 있는 표면이 열려 있고 그 표시 탭일 때만 선다.
    const pageSize = target !== null && target.page.width > 0 && target.page.height > 0;
    const presented = entry.spec.visible && pageSize && !target.host.isDestroyed() && (target.host.isVisible?.() ?? true);
    const host = presented ? target.host : deps.shell();
    if (!host || host.isDestroyed()) return;
    const parentChanged = entry.parent !== host;
    if (parentChanged) {
      try { entry.parent?.remove(entry.view); } catch { /* 이전 창이 먼저 끝났다. */ }
      entry.parent = host;
    }
    // 띄우지 않은 뷰도 표면의 페이지 자리 크기로 parking 한다 — 한 브라우저의 뷰 자리는 하나다.
    if (pageSize) entry.parkViewport = { width: target.page.width, height: target.page.height };
    const fit = presented
      ? computeEmulatedViewportFit(target.page, emulatedViewportFor(entry.spec.id), target.pan)
      : { rect: parkedNativeBounds(entry.parkViewport, host.contentBounds()), viewportOffset: null, scale: 1, emulated: false };
    const nextBounds = fit.rect;
    const reportedTarget = presented ? target.page : nextBounds;
    const boundsChanged = entry.lastBounds === null
      || entry.lastBounds.x !== nextBounds.x
      || entry.lastBounds.y !== nextBounds.y
      || entry.lastBounds.width !== nextBounds.width
      || entry.lastBounds.height !== nextBounds.height;
    const sizeChanged = entry.lastBounds === null
      || entry.lastBounds.width !== nextBounds.width
      || entry.lastBounds.height !== nextBounds.height;
    const viewportChanged = entry.lastReportedSize === null
      || entry.lastReportedSize.width !== reportedTarget.width
      || entry.lastReportedSize.height !== reportedTarget.height;
    if (boundsChanged) {
      entry.view.setBounds(nextBounds);
      entry.lastBounds = { ...nextBounds };
    }
    syncViewportOffset(entry, presented ? fit.viewportOffset : null);
    // x/y-only parking moves, horizontal dock slides, or emulation centering must not bump Fleet.viewResized / geometry_version.
    if (viewportChanged || entry.lastScale !== host.scale()) {
      entry.lastReportedSize = { width: reportedTarget.width, height: reportedTarget.height };
      reportSize(entry.spec.id, reportedTarget);
    }
    if (sizeChanged || viewportChanged) {
      const next = viewStreamMetrics(entry);
      entry.lastStreamMetrics = next;
      deps.onViewViewportChanged?.(entry.spec.id, next);
    } else {
      notifyViewViewportIfChanged(entry);
    }
    const wasPresented = entry.presented === true;
    const presentationChanged = parentChanged || entry.presented !== presented;
    const inputLocked = presented && deps.surface.inputLocked();
    // 잠긴 페이지가 초점을 쥐고 있으면 사람의 키 입력이 에이전트가 모는 페이지로 간다 — 보이지 않게 된 페이지와 같이 초점을 거둔다.
    const checkFocus = (!presented && (entry.presented !== false || parentChanged)) || inputLocked;
    const reclaimFocus = checkFocus && entry.view.webContents.isFocused();
    if (presentationChanged) {
      entry.presented = presented;
      if (presented) host.present(entry.view);
      else host.park(entry.view);
    }
    if (parentChanged) {
      entry.view.setBounds(nextBounds);
      entry.lastBounds = { ...nextBounds };
      if (!entry.sleeping && !entry.view.webContents.isDestroyed()) {
        entry.view.webContents.invalidate?.();
      }
    }
    if (presented) {
      if (entry.wokenHidden) sleep(entry);
      wake(entry);
    }
    if (!presented && (presentationChanged || viewIsAgentTab(entry.spec) || (!entry.sleeping && entry.idleTimer === null))) {
      reconcileRendering(entry);
    }
    // A parked view holding focus leaves keyboard input on an invisible page.
    if (reclaimFocus) {
      try { host.reclaimFocus(); } catch { /* window gone */ }
    }
    // B1: macOS AppKit 네이티브 <select> 팝업은 park/reclaimFocus만으로 닫히지 않으므로
    // 내려가는 뷰의 활성 요소를 blur한 뒤 새 표시 뷰로 포커스를 넘기거나(잠금/부재 시 reclaimFocus) 메뉴 추적을 끝낸다.
    if (wasPresented && !presented && !entry.view.webContents.isDestroyed() && typeof entry.view.webContents.executeJavaScriptInIsolatedWorld === "function") {
      void entry.view.webContents.executeJavaScriptInIsolatedWorld(8, [{ code: BLUR_ACTIVE_ELEMENT_SCRIPT }])
        .catch(() => false)
        .then((blurred) => {
          if (blurred !== true || entry.presented || live.get(entry.spec.id) !== entry) return;
          let shown: LiveView | null = null;
          for (const candidate of live.values()) {
            if (candidate !== entry && candidate.presented === true && !candidate.view.webContents.isDestroyed()) {
              shown = candidate;
              break;
            }
          }
          if (shown && !deps.surface.inputLocked()) {
            try { shown.view.webContents.focus?.(); } catch { /* window gone */ }
          } else {
            const fallbackHost = entry.parent ?? deps.shell();
            if (fallbackHost && !fallbackHost.isDestroyed()) {
              try { fallbackHost.reclaimFocus(); } catch { /* window gone */ }
            }
          }
        });
    }
  };

  // 한 번의 동기 배치에서만 창의 배율과 콘텐츠 영역 조회를 공유한다.
  const placeAll = (): void => {
    if (live.size === 0) return;
    const target = deps.surface.target();
    for (const entry of live.values()) place(entry, target);
  };

  /** 일반 Chrome UA는 유지한다. 현재 Console의 이벤트 WS 티켓 요청에만 네이티브 뷰 출처를 붙이고 다른 사이트로는 보내지 않는다. */
  const markSession = (browserSession: Session): void => {
    if (!origin || markedSessions.has(browserSession)) return;
    markedSessions.add(browserSession);
    // 쿠키 필터는 세션을 받을 때 이미 달렸다. 여기서는 그 리스너 위에 출처 표시만 올린다.
    setRequestGuardExtra(browserSession, (details, headers) => {
      // 페이지가 직접 넣은 값은 신뢰하지 않는다 — 영속 프로필을 공유해도 실제 요청을 낸 뷰를 찾는다.
      for (const name of Object.keys(headers)) if (name.toLowerCase() === DESKTOP_BROWSER_VIEW_HEADER) delete headers[name];
      if (!origin || details.webContentsId === undefined || !details.url.startsWith(origin)) return;
      const entry = liveByContentsId.get(details.webContentsId);
      if (!entry) return;
      let url: URL;
      try { url = new URL(details.url); } catch { return; }
      if (url.origin === origin && url.pathname === EVENTS_TICKET_PATH) headers[DESKTOP_BROWSER_VIEW_HEADER] = entry.spec.id;
    });
  };

  /** `pageId` 를 주면 그 페이지 뷰의 에이전트 키 통과·단축키·잠금을 함께 본다 — 크롬 문서처럼 페이지가 아닌 출처는 단축키만 돌려보낸다. */
  const attachShortcutSource = (contents: WebContents, pageId?: string): void => {
    contents.on("before-input-event", (event, input) => {
      const entry = pageId === undefined ? undefined : live.get(pageId);
      // 1) 에이전트가 CDP로 보낸 키는 잠금 여부와 무관하게 무조건 먼저 확인해 페이지로 그대로 통과시킨다.
      //    브라우저 단축키(Ctrl+F·Ctrl+T·Ctrl+W·Ctrl+R 등)나 콘솔 단축키가 에이전트 입력을 가로채면 안 된다.
      if (entry && entry.agentKeys.length > 0) {
        const now = (deps.now ?? Date.now)();
        entry.agentKeys = entry.agentKeys.filter((key) => now - key.at < AGENT_KEY_PASS_MS);
        const sent = entry.agentKeys.findIndex(
          (key) => key.type === input.type && (
            (key.code !== undefined && key.code === input.code)
            || (key.code === undefined && key.key !== undefined && key.key === input.key)
          ),
        );
        if (sent >= 0) {
          entry.agentKeys.splice(sent, 1);
          entry.lastAgentKeyAt = now;
          return;
        }
      }

      // 2) 콘솔에 등록된 전역 단축키는 브라우저 초점 중에도 콘솔로 돌려보낸다.
      if (input.type === "keyDown" && !input.isAutoRepeat && matchesRegisteredShortcut(input, registeredShortcuts)) {
        const target = deps.consoleContents();
        if (!target || target.isDestroyed() || target === contents) return;
        event.preventDefault();
        target.focus();
        const keyCode = codeToKeyCode(input.code);
        const modifiers = beforeInputModifiers(input);
        target.sendInputEvent({ type: "keyDown", keyCode, modifiers });
        target.sendInputEvent({ type: "keyUp", keyCode, modifiers });
        return;
      }

      // 3) 플릿 브라우저 단축키(새로고침·확대/축소·탭 닫기·새 탭·주소창·찾기 등).
      if (input.type === "keyDown" && deps.onBrowserShortcut) {
        const command = matchBrowserShortcut(input, process.platform);
        if (command && (!input.isAutoRepeat || isRepeatableBrowserShortcut(command))) {
          if (deps.onBrowserShortcut(command)) {
            event.preventDefault();
            return;
          }
        }
      }

      // 4) 에이전트가 모는 표시 탭에는 사람의 나머지 키가 닿지 않는다.
      if (entry && entry.spec.visible && deps.surface.inputLocked()) {
        event.preventDefault();
      }
    });
  };

  const create = (spec: DesktopBrowserView, target: ReturnType<BrowserSurfaceHost["target"]>, guest?: WebContents): WebContents | null => {
    const shell = deps.shell();
    if (!shell || shell.isDestroyed()) return null;
    let view: WebContentsView;
    // 거절된 프로필을 달라는 뷰 하나가 같은 스냅샷의 다른 탭과 명령을 막지 않는다.
    try { view = deps.createView(spec.partition, spec.profile ?? null, guest); }
    catch (error) { log(`browser view refused: ${error instanceof Error ? error.message : "unknown"}`); return null; }
    deps.onView?.(view, spec.id);
    // 출처 표식보다 먼저 단다. origin이 없어 표식을 건너뛰어도 형제 쿠키는 나가지 않는다.
    installRequestGuard(view.webContents.session);
    // 에이전트가 정한 크기(setDeviceMetricsOverride)는 Chromium 이 페이지 위젯(RWHV) 자체를 그 크기로 키워 만든다 —
    // 표면 캡처와 먼 좌표 입력이 이 확대에 기댄다. 그런데 macOS 의 WebContentsViewCocoa 는 자식을 잘라내지 않아, 커진
    // 위젯이 이 뷰의 bounds(페이지 자리) 밖 Console 위까지 그려진다. 라운드 모서리가 뷰 레이어에 마스크를 걸어 보이는
    // 곳만 bounds 로 자른다. 1px 은 눈에 띄지 않는다.
    view.setBorderRadius(1);
    const contentBounds = shell.contentBounds();
    const known = target && target.page.width > 0 && target.page.height > 0 ? target.page : deps.surface.lastPage();
    const parkViewport = known ? { width: known.width, height: known.height } : defaultParkViewport(contentBounds);
    const contents = view.webContents;
    const contentsId = typeof contents?.id === "number" ? contents.id : undefined;
    const entry: LiveView = {
      incompleteUrl: null,
      frames: new BrowserFrameTargets(view.webContents.debugger),
      view,
      spec,
      session: contents?.session,
      contentsId,
      attached: false,
      parent: shell,
      sleeping: false,
      wokenHidden: false,
      focusEmulated: false,
      idleTimer: null,
      repaint: null,
      busy: 0,
      casting: false,
      dialogOpen: false,
      presented: null,
      lastScale: null,
      heldPrompt: null,
      parkViewport,
      lastBounds: null,
      lastReportedSize: null,
      lastEmulationParams: null,
      appliedViewportOffset: null,
      deviceMetrics: null,
      lastStreamMetrics: null,
      agentKeys: [],
      lastAgentKeyAt: 0,
      inputPending: 0,
      inputIdleWaiters: [],
      screenshotInFlight: null,
    };
    live.set(spec.id, entry);
    if (contentsId !== undefined) liveByContentsId.set(contentsId, entry);
    markSession(contents.session);
    // 비밀번호 격리 월드 — 페이지 JS 와 같은 DOM 을 보되 실행·리스너는 분리된다.
    // 제출·포커스 보고는 뷰별 비공개 접두 콘솔 줄로 오고, 디버거 릴레이는 이를 걸러 Console 에 넘기지 않는다.
    let passwordPrefix: string | undefined;
    if (deps.passwords) {
      const passwords = deps.passwords;
      const channelPrefix = `${PASSWORD_CONSOLE_PREFIX}${randomUUID()}:`;
      passwordPrefix = channelPrefix;
      passwords.attachView(spec.id, {
        consolePrefix: channelPrefix,
        url: () => {
          try {
            return contents.isDestroyed() ? null : contents.getURL();
          } catch {
            return null;
          }
        },
        executeIsolated: (code) => contents.executeJavaScriptInIsolatedWorld(PASSWORD_PAGE_WORLD_ID, [{ code }]),
      });
      passwords.setVisible(spec.id, spec.visible, viewIsAgentTab(spec));
      const passwordReady = (): void => passwords.pageReady(spec.id);
      contents.on("dom-ready", passwordReady);
      contents.on("did-finish-load", passwordReady);
      // will-navigate 는 렌더러(페이지 JS·form.submit())가 시작한 항해에서만 뜬다 — 주소줄·뒤로가기(loadURL)는 제외된다.
      contents.on("will-navigate", (details: { url?: unknown; isMainFrame?: unknown; isSameDocument?: unknown }) => {
        if (details?.isMainFrame === true && details?.isSameDocument !== true) passwords.navigationStarted(spec.id);
      });
      contents.on("did-navigate", (_event: unknown, url: unknown, httpResponseCode: unknown) => {
        passwords.navigationCommitted(spec.id, {
          url: typeof url === "string" ? url : null,
          httpStatus: typeof httpResponseCode === "number" ? httpResponseCode : null,
        });
      });
      contents.on("did-navigate-in-page", (_event: unknown, _url: unknown, isMainFrame: unknown) => {
        // pageReady 를 먼저 부르면 URL 변경 시 provisional 이 지워지므로 sameDocumentNavigated 단독 경로로 처리한다.
        if (isMainFrame === true) passwords.sameDocumentNavigated(spec.id);
      });
      contents.on("did-fail-load", (_event: unknown, _code: unknown, _description: unknown, _url: unknown, isMainFrame: unknown) => {
        if (isMainFrame === true) passwords.navigationFailed(spec.id);
      });
      contents.on("console-message", (details: { message?: unknown; frame?: unknown }) => {
        if (typeof details?.message !== "string" || !details.message.startsWith(channelPrefix)) return;
        if (details.frame !== contents.mainFrame) return;
        passwords.binding(spec.id, details.message.slice(channelPrefix.length));
      });
    }
    const initialBounds = parkedNativeBounds(parkViewport, contentBounds);
    view.setBounds(initialBounds);
    entry.lastBounds = initialBounds;
    view.setVisible(true);
    // Chromium 이 만든 guest 도 일반 탭과 똑같이 시작한다.
    contents.setBackgroundThrottling?.(false);
    shell.park(view);
    view.setBounds(initialBounds);
    entry.presented = false;
    const activityChanged = () => reconcileRendering(entry);
    contents.on("did-start-loading", () => wake(entry));
    contents.on("did-stop-loading", activityChanged);
    contents.on("audio-state-changed", activityChanged);
    // 페이지가 연 창은 Console 이 받을 때 opener 와 같은 스페이스의 새 탭으로 연다. 창 기능을 단 window.open(팝업)은 Chrome 의 팝업처럼
    // opener 가 결과를 돌려받고 스스로 닫을 수 있고, 탭형 열기(target=_blank·기능 없는 window.open·수정키 클릭·form POST)는 opener 를
    // 그대로 두고(noopener 면 Chromium 이 끊는다) 새 탭에 열린다. 받을 수 없으면(옛 Console, 탭 상한) 지금처럼 같은 뷰에서 연다.
    // 받을 만한 주소가 아니면 어느 쪽도 열지 않는다.
    contents.setWindowOpenHandler((details) => {
      let openerUrl = "";
      try { openerUrl = contents.getURL(); } catch { /* 뷰가 사라지는 중 */ }
      if (!pageOpenUrlAllowed(details.url, openerUrl)) return { action: "deny" };
      const host = deps.shell();
      const popup = details.disposition === "new-window" && featuresRequestPopup(details.features);
      // 탭 상한 판정은 createWindow 를 돌려주기 전에 동기로 해야 한다 — 값은 스냅샷 시점의 것이라 낡을 수 있고, 그때는 Console 의 adoptPopup 이 닫는다.
      const accepted = live.has(spec.id) && host && !host.isDestroyed() && (popup ? popupsAccepted : tabOpens !== null && !tabOpens.full.has(spec.id));
      if (accepted) {
        return { action: "allow", outlivesOpener: true, createWindow: (options) => openWindow(spec.id, spec, (options as { webContents?: WebContents }).webContents, details) };
      }
      void contents.loadURL(details.url).catch(() => undefined);
      return { action: "deny" };
    });
    // 응답을 받은 뒤 끊긴 문서는 뷰와 함께 보관한다. 같은 주소의 재시도는 끝까지 받아야 해제한다.
    let receivingUrl: string | null = null;
    const setIncomplete = (url: string | null): void => {
      if (live.get(spec.id) !== entry || entry.incompleteUrl === url) return;
      entry.incompleteUrl = url;
      if (visibleViewId === spec.id) publishSurface();
    };
    contents.on("did-finish-load", () => {
      if (receivingUrl !== null) setIncomplete(null);
      receivingUrl = null;
    });
    // 새 문서가 자리잡을 때마다 다시 넣는다 — 삽입한 스타일은 그 문서에만 산다.
    contents.on("did-navigate", (_event: unknown, url: unknown, status: unknown) => {
      receivingUrl = typeof url === "string" && typeof status === "number" && status > 0 ? url : null;
      if (url !== entry.incompleteUrl) setIncomplete(null);
      void contents.insertCSS(PAGE_NO_DRAG_CSS, { cssOrigin: "user" }).catch(() => undefined);
      const current = live.get(spec.id);
      if (current?.presented && typeof url === "string" && !url.startsWith("chrome-error://") && !url.startsWith("about:blank")) {
        deps.surface.navigationSucceeded?.();
      }
    });
    // 메인 프레임 로드 실패(차단 포트·연결 거부·없는 도메인 등)는 크롬 알림으로 전한다 — 사용자 취소(-3 / ERR_ABORTED)는 알리지 않는다.
    contents.on("did-fail-load", (_event: unknown, errorCode: unknown, errorDescription: unknown, validatedURL: unknown, isMainFrame: unknown) => {
      if (isMainFrame !== true) return;
      const code = typeof errorCode === "number" ? errorCode : 0;
      const description = typeof errorDescription === "string" ? errorDescription : "";
      if (code === -3 || description.toUpperCase().includes("ERR_ABORTED")) return;
      const url = typeof validatedURL === "string" ? validatedURL : "";
      if (url.startsWith("chrome-error://")) return;
      const current = live.get(spec.id);
      if (receivingUrl !== null && receivingUrl === url) {
        receivingUrl = null;
        setIncomplete(url);
        return;
      }
      if (!current?.presented || deps.surface.inputLocked()) return;
      deps.surface.navigationFailed?.({ errorCode: code, errorDescription: description, url });
    });
    attachShortcutSource(contents, spec.id);
    contents.on("zoom-changed", (_event, zoomDirection) => {
      const current = live.get(spec.id);
      if (!current || !current.presented || deps.surface.inputLocked()) return;
      if (typeof contents.getZoomFactor !== "function" || typeof contents.setZoomFactor !== "function") return;
      contents.setZoomFactor(nextBrowserZoomFactor(contents.getZoomFactor(), zoomDirection === "in" ? "in" : "out"));
    });
    // 잠긴 페이지가 초점을 얻으면(뷰 사이 Tab 이동 등) 사람의 키가 에이전트가 모는 페이지로 향한다 — 곧바로 거둔다.
    contents.on("focus", () => {
      const current = live.get(spec.id);
      if (current && (!current.presented || deps.surface.inputLocked())) { try { current.parent?.reclaimFocus(); } catch { /* 창이 먼저 닫혔다. */ } }
    });
    // 대화상자에 답할 줄 아는 콘솔일 때만 OS 상자를 거둔다 — 옛 콘솔에서는 기본 동작이 유일한 답할 길이다.
    const releaseDialog = spec.pageDialogs === true ? holdPageDialogs(contents) : () => undefined;
    const releaseHeldPrompt = (accept: boolean, promptText = "", emitClosed = true): void => {
      const current = entry.heldPrompt;
      if (!current) return;
      entry.heldPrompt = null;
      current.reply(accept, promptText);
      activityChanged();
      if (emitClosed && entry.attached) {
        push({ events: [{ viewId: spec.id, method: "Page.javascriptDialogClosed", params: { result: accept, userInput: accept ? promptText : "" } }] });
      }
    };
    const ipc = (contents as unknown as { ipc?: { on?: (channel: string, listener: (event: { returnValue?: unknown; senderFrame?: { url?: string } }, payload?: unknown) => void) => void } }).ipc;
    if (spec.pageDialogs === true && typeof ipc?.on === "function") {
      ipc.on(BROWSER_PROMPT_IPC_CHANNEL, (event, payload) => {
        if (!entry.attached || entry.heldPrompt !== null) {
          event.returnValue = null;
          return;
        }
        const record = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
        const clamp = (raw: unknown): string => {
          const text = typeof raw === "string" ? raw : "";
          return text.length > BROWSER_PROMPT_TEXT_MAX ? text.slice(0, BROWSER_PROMPT_TEXT_MAX) : text;
        };
        const message = clamp(record.message);
        const defaultPrompt = clamp(record.defaultPrompt);
        let frameUrl = "";
        try { frameUrl = event.senderFrame?.url || contents.getURL() || ""; } catch { frameUrl = ""; }
        let settled = false;
        wake(entry);
        entry.heldPrompt = {
          reply: (accept, promptText) => {
            if (settled) return;
            settled = true;
            try { event.returnValue = accept ? promptText : null; } catch { /* view gone */ }
          },
        };
        if (contents.isFocused()) deps.surface.focusPageDialog?.();
        push({
          events: [{
            viewId: spec.id,
            method: "Page.javascriptDialogOpening",
            params: { type: "prompt", message, defaultPrompt, url: frameUrl, hasBrowserHandler: true },
          }],
        });
      });
      contents.on("did-start-navigation", (details) => { if (details.isMainFrame && !details.isSameDocument) releaseHeldPrompt(false); });
    }
    contents.on("render-process-gone", () => { releaseHeldPrompt(false, "", false); drop(spec.id, true); });
    contents.on("destroyed", () => { releaseHeldPrompt(false, "", false); drop(spec.id, true); });
    try {
      contents.debugger.attach("1.3");
      if (spec.pageDialogs === true && typeof contents.debugger.sendCommand === "function") {
        void contents.debugger.sendCommand("Page.addScriptToEvaluateOnNewDocument", { source: BROWSER_PROMPT_INSTALL_SCRIPT }).catch(() => undefined);
      }
      contents.debugger.on("message", (_event, method, params, sessionId) => {
        if (entry.frames.event(method, params ?? {})) return;
        // 하위 타깃(iframe·워커)의 세션 이벤트는 콘솔이 다루지 않는다 — 페이지 세션의 것만 올린다.
        if (sessionId) return;
        // 시청 스크린캐스트 프레임은 화면 스트림으로만 쓴다 — Console 이벤트 릴레이로 base64 를 보내지 않는다.
        if (method === "Page.screencastFrame") { onScreencastFrame(spec.id, (params ?? {}) as Record<string, unknown>); return; }
        if (method === "Runtime.consoleAPICalled" && isPasswordConsoleDebuggerParams(params, passwordPrefix)) return;
        // CDP 가 대화상자에 답했다 — 쥐고 있던 콜백은 이미 쓰인 것이라 버린다.
        if (method === "Page.javascriptDialogClosed") releaseDialog(null);
        if (method === "Page.javascriptDialogOpening" || method === "Page.javascriptDialogClosed") {
          entry.dialogOpen = method === "Page.javascriptDialogOpening";
          activityChanged();
        }
        // OS 창이 하던 대로 키보드를 대화상자로 옮긴다 — 사람이 이 페이지에 초점을 두고 있었을 때만. Console 입력은 빼앗지 않는다.
        if (method === "Page.javascriptDialogOpening" && spec.pageDialogs === true && contents.isFocused()) deps.surface.focusPageDialog?.();
        push({ events: [{ viewId: spec.id, method, params: (params ?? {}) as Record<string, unknown> }] });
      });
      // 디버거가 떨어지면 대화상자에 답할 길이 없다 — 취소로 풀어 렌더러가 멈춘 채 남지 않게 한다.
      contents.debugger.on("detach", (_event, reason) => { log(`browser view debugger detached: ${reason}`); releaseDialog(false); releaseHeldPrompt(false, "", false); drop(spec.id, true); });
      entry.attached = true;
      push({ attached: [spec.id] });
      reportSize(spec.id, initialBounds);
    } catch (error) {
      log(`browser view debugger attach failed: ${error instanceof Error ? error.message : "unknown"}`);
      drop(spec.id, true);
      return contents;
    }
    // 페이지가 연 창은 Chromium 이 연 주소로 이미 떠난다 — openWindow 가 그 첫 이동을 붙잡는다.
    if (!guest) void contents.loadURL(spec.url).catch(() => undefined);
    place(entry, target);
    return contents;
  };

  /**
   * 페이지가 연 창(팝업·탭형 열기)을 새 뷰로 만든다. `guest` 가 있으면 Chromium 이 opener 관계를 이어(noopener 면 끊어) 이미 만든
   * webContents 이고, 없으면(Cmd·중간·Shift 클릭 — Chromium 이 문서를 만들지 않는다) 셸이 직접 뷰를 만든다(opener 없음).
   * 첫 이동은 붙잡아 `about:blank` 에 세워 두고 그 주소를 Console 에 알린다 — Console 이 탭으로 받아 Chrome 표면 등 준비를 마친
   * 뒤 그 주소로 보낸다(준비 전 문서는 그 스크립트를 받지 못한다). 빈 열기(`window.open("")`)는 붙잡지 않고 바로 알린다 — 여는
   * 쪽이 곧바로 문서를 써 넣을 수 있다. POST 열기와 blob: 열기도 붙잡지 않는다 — Console 의 `Page.navigate` 는 GET 이라 POST 본문이
   * 사라지고, blob 은 Console 의 `admit` 이 받지 않는다. 그 열기는 Chromium·셸이 직접 적재하고 Console 은 이동 없이 등록만 하므로
   * 그 문서는 준비 스크립트를 첫 문서에 받지 못할 수 있다.
   */
  const openWindow = (openerId: string, openerSpec: DesktopBrowserView, guest: WebContents | undefined, details: HandlerDetails): WebContents => {
    // opener 가 그 사이 사라졌어도 창은 만들어 돌려준다 — Console 이 모르는 opener 의 팝업은 등록되지 않아 아래 만료 타이머가 거둔다.
    const opener = live.get(openerId)?.spec ?? openerSpec;
    const url = details.url;
    const id = `popup-${randomUUID().slice(0, 8)}`;
    const spec: DesktopBrowserView = { id, objectiveId: opener.objectiveId, partition: opener.partition, profile: opener.profile ?? null, visible: false, url: "about:blank", ...(opener.pageDialogs !== undefined ? { pageDialogs: opener.pageDialogs } : {}), ...(opener.agent ? { agent: true } : {}) };
    const background = details.disposition === "background-tab";
    // 창 기능 팝업(Chromium disposition `new-window` + 기능)은 크롬에서 별도 창이다 — Console 이 닫은 뒤 선택에서
    // 탭형 열기와 구별하도록 싣는다. Shift 클릭은 disposition 이 `new-window` 여도 기능이 비어 탭형이다.
    const windowPopup = details.disposition === "new-window" && featuresRequestPopup(details.features);
    const postBody = details.postBody ?? null;
    const blank = url === "" || url === "about:blank";
    const loadedHere = postBody !== null || url.startsWith("blob:");
    let announced = false;
    let holdTimer: ReturnType<typeof setTimeout> | null = null;
    const clearHoldTimer = (): void => {
      if (holdTimer !== null) {
        clearTimeout(holdTimer);
        holdTimer = null;
      }
    };
    const announce = (target: string, loaded = false): void => {
      clearHoldTimer();
      if (announced || !live.has(id)) return;
      announced = true;
      push({ popups: [{ viewId: id, openerViewId: openerId, url: target, ...(background ? { background: true } : {}), ...(loaded ? { loaded: true } : {}), ...(windowPopup ? { windowPopup: true } : {}) }] });
      const bounds = live.get(id)?.lastBounds;
      if (bounds) reportSize(id, bounds);
    };
    let holding = guest !== undefined && !blank && !loadedHere;
    const onWillFrameNavigate = (event: { isMainFrame: boolean; preventDefault: () => void; url: string }): void => {
      if (!holding || !event.isMainFrame) return;
      holding = false;
      clearHoldTimer();
      event.preventDefault();
      void guest?.loadURL("about:blank").catch(() => undefined);
      announce(event.url);
    };
    guest?.on("will-frame-navigate", onWillFrameNavigate);
    const contents = create(spec, deps.surface.target(), guest) ?? guest ?? null;
    if (live.has(id)) {
      pendingPopups.set(id, setTimeout(() => {
        clearHoldTimer();
        pendingPopups.delete(id);
        if (live.has(id)) { log("browser window was not adopted; closing it"); drop(id, true); }
      }, POPUP_ADOPT_MS));
    }
    if (!guest && contents && loadedHere) {
      const contentType = postBody ? (postBody.boundary && !/boundary=/iu.test(postBody.contentType) ? `${postBody.contentType}; boundary=${postBody.boundary}` : postBody.contentType) : null;
      void contents.loadURL(url, { httpReferrer: details.referrer, ...(postBody ? { postData: postBody.data, extraHeaders: `Content-Type: ${contentType}\n` } : {}) }).catch(() => undefined);
    }
    if (blank) announce("about:blank");
    else if (loadedHere) announce(url, true);
    // 셸이 만든 뷰는 about:blank 에 서 있다 — 바로 알리면 Console 이 준비한 뒤 그 주소로 보낸다.
    else if (!guest) announce(url);
    // 첫 이동이 오지 않으면(붙잡지 못하면) 그 주소대로 둔 채 알린다 — 준비 스크립트가 첫 문서에 늦을 뿐 창은 산다.
    else if (live.has(id)) {
      holdTimer = setTimeout(() => {
        holdTimer = null;
        if (holding) { holding = false; announce(url); }
      }, 2_000);
    } else {
      holding = false;
      guest?.off?.("will-frame-navigate", onWillFrameNavigate);
    }
    return contents as WebContents;
  };

  const drop = (id: string, report: boolean): void => {
    for (const [recId, recViewId] of [...activeRecordings]) {
      if (recViewId !== id) continue;
      activeRecordings.delete(recId);
      if (recorder) void recorder.run({ action: "cancel", id: recId }).catch(() => undefined);
    }
    const pending = pendingPopups.get(id);
    if (pending !== undefined) { clearTimeout(pending); pendingPopups.delete(id); }
    const entry = live.get(id);
    if (!entry) return;
    const entrySession = entry.session;
    // 뷰가 사라지면 JPEG 폴백 스크린캐스트 상태도 함께 걷는다 — 디버거는 이어서 떨어지므로 중지 명령은 보내지 않는다.
    stopStreamJpegFallback(id, { notify: false });
    if (entry.heldPrompt) {
      const held = entry.heldPrompt;
      entry.heldPrompt = null;
      held.reply(false, "");
    }
    live.delete(id);
    cancelIdle(entry);
    entry.repaint?.finish();
    entry.inputPending = 0;
    flushInputIdleWaiters(entry);
    if (entry.contentsId !== undefined && liveByContentsId.get(entry.contentsId) === entry) {
      liveByContentsId.delete(entry.contentsId);
    }
    stopWatch(id);
    deps.onViewClosed?.(id);
    deps.passwords?.detachView(id);
    const shell = entry.parent;
    try { if (shell && !shell.isDestroyed()) shell.remove(entry.view); } catch { /* 창이 먼저 닫혔다. */ }
    try { if (entry.view.webContents.debugger.isAttached()) entry.view.webContents.debugger.detach(); } catch { /* 이미 떨어졌다. */ }
    try { entry.view.webContents.close(); } catch { /* 이미 죽은 렌더러. */ }
    // 임시 세션(`fleet-browser-<uuid>`)이나 마지막 탭이 닫힌 세션이 `markedSessions`에 영구 고정되지 않도록 해제한다.
    if (entrySession && markedSessions.has(entrySession)) {
      let stillUsed = false;
      for (const remaining of live.values()) {
        if (remaining.session === entrySession) {
          stillUsed = true;
          break;
        }
      }
      if (!stillUsed) {
        setRequestGuardExtra(entrySession, null);
        markedSessions.delete(entrySession);
      }
    }
    if (report) push({ detached: [id] });
  };

  /**
   * 캡처 한 건을 뷰별 줄에 세운다. 결과는 한 번만 올라가고, 시간 초과·중지·뷰 소멸 뒤에는 늦게 온 결과를 버린다.
   * 다른 뷰·공간의 캡처는 서로 직렬 대기하지 않고, 한 건이 멎어도 만료 타이머가 같은 뷰의 다음 캡처를 풀어 준다.
   */
  const enqueueCapture = (id: number, entry: LiveView, capture: ViewportCapture, compose: NonNullable<DesktopBrowserViewsDeps["composeCapture"]>): void => {
    if (capturesPending >= CAPTURE_QUEUE_LIMIT) { push({ results: [{ id, error: "browser_capture_busy" }] }); return; }
    const token = session;
    const viewId = entry.spec.id;
    const releaseHold = hold(entry, true);
    let expired = false;
    let settled = false;
    let counted = true;
    let release: (() => void) | null = null;
    const uncount = (): void => {
      if (!counted) return;
      counted = false;
      if (session === token) capturesPending = Math.max(0, capturesPending - 1);
    };
    const settle = (outcome: { result?: unknown; error?: string }): void => {
      if (settled) return;
      settled = true;
      releaseHold();
      // 중지나 다른 콘솔로의 이동 뒤에는 새 연결의 outbox 로 옛 명령의 답을 흘리지 않는다.
      if (session === token) push({ results: [{ id, ...outcome }] });
    };
    const task = {
      expire: (): void => {
        if (expired) return;
        expired = true;
        clearTimeout(timer);
        uncount();
        settle({ error: "desktop_command_timeout" });
        release?.();
      },
    };
    const timer = setTimeout(task.expire, CAPTURE_TIMEOUT_MS);
    const alive = (): boolean => !expired && session === token && live.get(viewId) === entry && entry.attached && !entry.view.webContents.isDestroyed();
    captureTasks.add(task);
    capturesPending += 1;
    const previous = captureChains.get(viewId) ?? Promise.resolve();
    let nextChain!: Promise<void>;
    nextChain = previous.then(() => new Promise<void>((resolve) => {
      let done = false;
      release = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        captureTasks.delete(task);
        uncount();
        resolve();
      };
      if (expired) { release(); return; }
      if (!alive()) { settle({ error: "desktop_view_missing" }); release(); return; }
      captureWithoutEmulation(entry, capture, compose, alive)
        .then((result) => { if (alive()) settle({ result }); else if (!expired) settle({ error: "desktop_view_missing" }); }, (error: unknown) => { if (!expired) settle({ error: error instanceof Error ? error.message : "desktop_command_failed" }); })
        .finally(() => release?.());
    })).catch(() => undefined).finally(() => {
      if (captureChains.get(viewId) === nextChain) captureChains.delete(viewId);
    });
    captureChains.set(viewId, nextChain);
  };

  const handleRecordCommand = async (commandId: number, params: DesktopBrowserRecordParams, token: number): Promise<void> => {
    const reply = (outcome: { result?: unknown; error?: string }, isolate = false): void => {
      if (session !== token) return;
      if (isolate) flush();
      push({ results: [{ id: commandId, ...outcome }] });
      if (isolate) flush();
    };
    const rec = ensureRecorder();
    if (!rec) { reply({ error: "desktop_shell_unsupported" }); return; }
    const { command } = params;
    try {
      if (command.action === "cancel") {
        activeRecordings.delete(command.id);
        const result = await rec.run(command);
        reply({ result });
        return;
      }
      if (command.action === "stop") {
        try {
          const result = await rec.run(command);
          reply({ result }, result.status === "stopped");
        } finally {
          activeRecordings.delete(command.id);
        }
        return;
      }
      if (command.action !== "start") { reply({ error: "record_invalid_arguments" }); return; }
      const viewId = params.viewId;
      if (typeof viewId !== "string") { reply({ error: "record_invalid_arguments" }); return; }
      const entry = live.get(viewId);
      const isLiveView = (): boolean => session === token
        && live.get(viewId) === entry
        && Boolean(entry?.attached)
        && !(typeof entry?.view.webContents.isDestroyed === "function" && entry.view.webContents.isDestroyed());
      if (!entry || !isLiveView()) { reply({ error: "record_target_closed" }); return; }
      const busy = rec.busyError?.(command.id);
      if (busy) { reply({ error: busy }); return; }
      activeRecordings.set(command.id, viewId);
      let scaledCommand: DesktopRecordCommand = command;
      let regionScale: number | null = null;
      if (command.region) {
        let scale = entry.lastScale && entry.lastScale > 0 ? entry.lastScale : 1;
        try {
          const metrics = await withTimeout(
            entry.view.webContents.debugger.sendCommand("Page.getLayoutMetrics", {}),
            RECORD_FRAME_TIMEOUT_MS,
            "record_capture_timeout",
          );
          const scales = captureScales(metrics, 1);
          if (scales) scale = scales.source;
        } catch {
          // 일부 테스트·초기 뷰는 레이아웃 메트릭이 없을 수 있어 직전 화면 배율로 폴백한다.
        }
        if (!activeRecordings.has(command.id)) { reply({ error: "record_cancelled" }); return; }
        if (!isLiveView()) { activeRecordings.delete(command.id); reply({ error: "record_target_closed" }); return; }
        regionScale = scale;
        scaledCommand = { ...command, region: scaleRecordRegion(command.region, scale) };
      }
      // 녹화가 수락된 동안에만 주차된 탭의 렌더링을 유지한다.
      let release: (() => void) | undefined;
      // 네이티브 합성 표면을 직접 읽는 `webContents.capturePage()`는 3D WebGL 장면에서 CDP
      // `Page.captureScreenshot`의 렌더러 프레임 커밋 대기(300~1400ms+)와 에뮬레이션 배율 깜빡임을
      // 피한다. 단 `capturePage()`는 뷰 bounds 안만 그리므로(bounds보다 큰 에뮬레이션 뷰포트에서는
      // 바깥이 검게 잘린다), 레이아웃 뷰포트와 뷰 bounds가 일치하고 1:1 팬이 없을 때만 쓴다.
      const matchesNativeBounds = (): boolean => {
        if (entry.appliedViewportOffset !== null) return false;
        if (!entry.deviceMetrics) return true;
        const bounds = typeof entry.view.getBounds === "function" ? entry.view.getBounds() : entry.lastBounds;
        if (!bounds) return false;
        return Math.abs(bounds.width - entry.deviceMetrics.width) <= 1
          && Math.abs(bounds.height - entry.deviceMetrics.height) <= 1;
      };
      let captureMode: "auto" | "capturePage" | "cdp" =
        typeof entry.view.webContents.capturePage === "function" ? "auto" : "cdp";
      let nativePreResized = false;
      const captureViaNativePage = async (): Promise<Buffer | null> => {
        if (!matchesNativeBounds() || typeof entry.view.webContents.capturePage !== "function") {
          return null;
        }
        // 진행 중인 다른 CDP `Page.captureScreenshot`이 에뮬레이션 배율을 일시 해제한 순간은 피한다.
        while (entry.screenshotInFlight && isLiveView() && activeRecordings.has(command.id)) {
          await withTimeout(entry.screenshotInFlight, RECORD_FRAME_TIMEOUT_MS, "record_capture_timeout");
        }
        if (!isLiveView() || !activeRecordings.has(command.id)) throw new Error("record_cancelled");
        if (entry.heldPrompt !== null) throw new Error("record_capture_blocked");
        const image = await withTimeout(
          entry.view.webContents.capturePage({ x: 0, y: 0, width: 0, height: 0 }, { stayHidden: false, stayAwake: true }),
          RECORD_FRAME_TIMEOUT_MS,
          "record_capture_timeout",
        );
        if (session !== token) throw new Error("record_disconnected");
        if (!isLiveView()) throw new Error("record_target_closed");
        if (!image || image.isEmpty()) return null;
        const size = image.getSize();
        if (size.width < 1 || size.height < 1) return null;
        if (captureMode === "auto" && entry.deviceMetrics) {
          const expected = entry.deviceMetrics;
          const aspectDelta = Math.abs(size.width * expected.height - size.height * expected.width);
          if (size.width < expected.width || size.height < expected.height
            || aspectDelta > Math.max(size.width, size.height) * 2) {
            return null;
          }
          if (regionScale !== null) {
            const expectedW = Math.round(expected.width * regionScale);
            const expectedH = Math.round(expected.height * regionScale);
            if (Math.abs(size.width - expectedW) > 4 || Math.abs(size.height - expectedH) > 4) {
              return null;
            }
          }
        }
        // region 크롭이 없으면 코덱 상한(DESKTOP_RECORD_MAX_EDGE)에 맞춰 네이티브에서 먼저 축소해
        // 고DPI(2560×1600 등) JPEG·base64·WebP 디코드 부하를 줄인다.
        const longest = Math.max(size.width, size.height);
        const shouldResize = !command.region && longest > DESKTOP_RECORD_MAX_EDGE;
        const output = shouldResize
          ? image.resize({
              width: Math.max(1, Math.round(size.width * (DESKTOP_RECORD_MAX_EDGE / longest))),
              height: Math.max(1, Math.round(size.height * (DESKTOP_RECORD_MAX_EDGE / longest))),
              quality: "good",
            })
          : image;
        const jpeg = output.toJPEG(80);
        if (jpeg.length === 0) return null;
        if (shouldResize) nativePreResized = true;
        return jpeg;
      };
      const capture = async (): Promise<Buffer> => {
        if (!isLiveView()) throw new Error("record_target_closed");
        release ??= hold(entry, true);
        if (entry.repaint) await entry.repaint.ready;
        if (!isLiveView() || !activeRecordings.has(command.id)) throw new Error("record_cancelled");
        if (entry.heldPrompt !== null) throw new Error("record_capture_blocked");
        if (captureMode !== "cdp") {
          const nativeJpeg = await captureViaNativePage();
          if (nativeJpeg) {
            captureMode = "capturePage";
            return nativeJpeg;
          }
          if (captureMode === "auto") {
            captureMode = "cdp";
          } else if (nativePreResized) {
            throw new Error(!matchesNativeBounds() ? "record_target_resized" : "record_capture_failed");
          }
        }
        // 에뮬레이션 배율이 걸린 탭에서 `Page.captureScreenshot` 과 `Input.*` 이 겹치면 Chromium 이
        // 캡처 중 디바이스 에뮬레이션 스케일을 일시 해제해 포인터 좌표가 어긋난다. 대기 중인 입력이 끝난 뒤 캡처한다.
        while (entry.inputPending > 0 && isLiveView() && activeRecordings.has(command.id)) {
          await withTimeout(waitForInputIdle(entry), RECORD_FRAME_TIMEOUT_MS, "record_capture_timeout");
        }
        if (!isLiveView() || !activeRecordings.has(command.id)) throw new Error("record_cancelled");
        if (entry.heldPrompt !== null) throw new Error("record_capture_blocked");
        const shot = await trackScreenshot(
          entry,
          () => withTimeout(
            entry.view.webContents.debugger.sendCommand("Page.captureScreenshot", {
              format: "jpeg",
              quality: 80,
              optimizeForSpeed: true,
            }) as Promise<{ data?: unknown }>,
            RECORD_FRAME_TIMEOUT_MS,
            "record_capture_timeout",
          ),
        );
        if (session !== token) throw new Error("record_disconnected");
        if (!isLiveView()) throw new Error("record_target_closed");
        if (typeof shot?.data !== "string" || shot.data.length === 0) throw new Error("record_capture_failed");
        return Buffer.from(shot.data, "base64");
      };
      if (!activeRecordings.has(command.id)) { reply({ error: "record_cancelled" }); return; }
      const result = await rec.run(scaledCommand, capture, () => release?.());
      if (session !== token || !activeRecordings.has(command.id)) {
        activeRecordings.delete(command.id);
        void rec.run({ action: "cancel", id: command.id }).catch(() => undefined);
        reply({ error: "record_cancelled" });
        return;
      }
      reply({ result });
    } catch (error: unknown) {
      if (command.action === "start") activeRecordings.delete(command.id);
      reply({ error: error instanceof Error ? error.message : "record_capture_failed" });
    }
  };

  const run = (command: DesktopBrowserSnapshot["commands"][number]): void => {
    if (executed.has(command.id)) return;
    executed.add(command.id);
    // 기억은 유한하다 — 오래된 id 는 잊는다(콘솔은 결과를 받은 명령을 스냅샷에서 뺀다).
    if (executed.size > 10_000) for (const id of [...executed].slice(0, 5_000)) executed.delete(id);
    if (command.viewId === DESKTOP_BROWSER_SHELL_VIEW) {
      if (command.method === DESKTOP_BROWSER_RECORD) {
        if (!deps.createRecorder) { push({ results: [{ id: command.id, error: "desktop_shell_unsupported" }] }); return; }
        if (!isDesktopBrowserRecordParams(command.params)) { push({ results: [{ id: command.id, error: "record_invalid_arguments" }] }); return; }
        void handleRecordCommand(command.id, command.params, session);
        return;
      }
      const handler = deps.shellCommand;
      if (!handler) { push({ results: [{ id: command.id, error: "desktop_shell_unsupported" }] }); return; }
      // 셸 명령은 몇 초가 걸린다(헤드리스 Chrome). 그 사이 창이 다른 콘솔로 건너가면 이 답은 옛 콘솔의 것이라 버린다 —
      // 명령 id 는 콘솔마다 따로 매기므로 새 콘솔의 다른 명령을 엉뚱한 답으로 풀어 버릴 수 있다.
      const token = session;
      handler(command.method, command.params)
        .then((result) => { if (session === token) push({ results: [{ id: command.id, result }] }); })
        .catch((error: unknown) => { if (session === token) push({ results: [{ id: command.id, error: error instanceof Error ? error.message : "desktop_command_failed" }] }); });
      return;
    }
    const entry = live.get(command.viewId);
    if (!entry || !entry.attached) { push({ results: [{ id: command.id, error: "desktop_view_missing" }] }); return; }
    if (command.method === "Page.handleJavaScriptDialog" && entry.heldPrompt) {
      const held = entry.heldPrompt;
      entry.heldPrompt = null;
      const accept = command.params.accept === true;
      const promptText = typeof command.params.promptText === "string" ? command.params.promptText : "";
      held.reply(accept, promptText);
      reconcileRendering(entry);
      push({
        events: [{ viewId: entry.spec.id, method: "Page.javascriptDialogClosed", params: { result: accept, userInput: accept ? promptText : "" } }],
        results: [{ id: command.id, result: {} }],
      });
      return;
    }
    const capture = command.method === "Page.captureScreenshot" && deps.composeCapture ? viewportCapture(command.params) : null;
    if (capture && deps.composeCapture) { enqueueCapture(command.id, entry, capture, deps.composeCapture); return; }
    // 걸려 있는 사이 수명이 바뀌면(뷰가 닫혀 거부되는 것 포함) 이 답은 옛 프로세스의 것이다 — 명령 id 는 새 프로세스에서
    // 다시 세므로, 올리면 새 프로세스의 엉뚱한 명령을 풀어 버린다.
    const token = session;
    if (
      command.method === "Input.dispatchKeyEvent"
      && (command.params.type === "rawKeyDown" || command.params.type === "keyDown" || command.params.type === "keyUp")
    ) {
      const code = typeof command.params.code === "string" ? command.params.code : undefined;
      const key = typeof command.params.key === "string" ? command.params.key : undefined;
      if (code !== undefined || key !== undefined) {
        const now = (deps.now ?? Date.now)();
        entry.lastAgentKeyAt = now;
        entry.agentKeys.push({
          type: command.params.type === "keyUp" ? "keyUp" : "keyDown",
          ...(code !== undefined ? { code } : {}),
          ...(key !== undefined ? { key } : {}),
          at: now,
        });
        if (entry.agentKeys.length > 64) entry.agentKeys.splice(0, entry.agentKeys.length - 64);
      }
    }
    const { method, params } = command;
    const isInput = method.startsWith("Input.");
    const visual = method === "Page.captureScreenshot" || method === "Page.startScreencast" || isInput;
    const release = hold(entry, visual);
    if (isInput) entry.inputPending += 1;
    const releaseAll = (): void => {
      if (isInput) {
        entry.inputPending = Math.max(0, entry.inputPending - 1);
        if (entry.inputPending === 0) flushInputIdleWaiters(entry);
      }
      release();
    };
    const dispatch = async () => {
      if (entry.repaint && (visual || method === "Page.stopScreencast")) {
        await entry.repaint.ready;
        if (live.get(command.viewId) !== entry) throw new Error("desktop_view_missing");
      }
      if (isInput) {
        while (entry.screenshotInFlight) {
          await entry.screenshotInFlight;
          if (live.get(command.viewId) !== entry) throw new Error("desktop_view_missing");
        }
      }
      let effectiveParams = params;
      if (method === "Page.setInterceptFileChooserDialog") {
        // 원격 보기와 에이전트 업로드 중 한쪽이 끝나도 다른 쪽의 가로채기는 유지한다.
        entry.agentChooser = params.enabled === true;
        effectiveParams = { enabled: entry.agentChooser || remoteWatched.has(command.viewId) };
      }
      if (method === "Emulation.setDeviceMetricsOverride") {
        const baseParams: Record<string, unknown> = { ...params };
        delete baseParams.viewport;
        entry.lastEmulationParams = baseParams;
        const target = deps.surface.target();
        const desired = entry.presented && target && target.page.width > 0 && target.page.height > 0
          ? computeEmulatedViewportFit(target.page, emulatedViewportFor(entry.spec.id), target.pan).viewportOffset
          : null;
        entry.appliedViewportOffset = desired ? { ...desired } : null;
        if (desired) {
          effectiveParams = {
            ...baseParams,
            viewport: { x: desired.x, y: desired.y, width: desired.width, height: desired.height, scale: 1 },
          };
        }
      } else if (method === "Emulation.clearDeviceMetricsOverride") {
        entry.lastEmulationParams = null;
        entry.appliedViewportOffset = null;
      }
      const result = method === "Page.captureScreenshot"
        ? await trackScreenshot(
          entry,
          () => withTimeout(
            entry.view.webContents.debugger.sendCommand(method, effectiveParams),
            CAPTURE_TIMEOUT_MS,
            "desktop_command_timeout",
          ),
        )
        : await entry.frames.send(method, effectiveParams);
      if (method === focusMethod) entry.focusEmulated = params.enabled === true;
      if (method === "Page.startScreencast" || method === "Page.stopScreencast") entry.casting = method === "Page.startScreencast";
      if (live.get(command.viewId) === entry) {
        if (method === "Emulation.setDeviceMetricsOverride") {
          entry.deviceMetrics = parseDeviceMetricsSize(params);
          notifyViewViewportIfChanged(entry);
        } else if (method === "Emulation.clearDeviceMetricsOverride") {
          entry.deviceMetrics = null;
          notifyViewViewportIfChanged(entry);
        }
      }
      return result;
    };
    dispatch().finally(releaseAll)
      .then((result) => { if (session === token) push({ results: [{ id: command.id, result }] }); })
      .catch((error: unknown) => { if (session === token) push({ results: [{ id: command.id, error: error instanceof Error ? error.message : "desktop_command_failed" }] }); });
  };

  const apply = (snapshot: DesktopBrowserSnapshot): void => {
    const next = snapshot.epoch ?? null;
    /**
     * 원격 Console 이 재기동하면 이 셸에는 같은 origin 의 스트림이 다시 붙는 것으로만 보이는데, 새 프로세스는 generation 과
     * 명령 id 를 처음부터 다시 센다. 옛 수명의 표를 들고 있으면 새 스냅샷을 모두 낡은 것으로 버려 뷰를 만들지 못하고,
     * 겹친 명령 id 는 실행한 것으로 건너뛴다. 수명 표가 바뀌었거나, 표가 없는 옛 Console 에서 generation 이 뒤로 갔으면
     * 새 수명으로 보고 처음 붙은 것처럼 다시 시작한다.
     */
    if (generation >= 0 && (next !== epoch || (next === null && snapshot.generation < generation))) restartLifetime();
    else if (snapshot.generation < generation) return;
    epoch = next;
    generation = snapshot.generation;
    if (snapshot.shortcuts !== undefined) {
      registeredShortcuts = new Set(snapshot.shortcuts);
    }
    lastChrome = snapshot.chrome ?? null;
    lastSurface = snapshot.surface ?? null;
    visibleViewId = snapshot.views.find((view) => view.visible)?.id ?? null;
    publishSurface();
    popupsAccepted = snapshot.popups === true;
    tabOpens = snapshot.tabOpens ? { full: new Set(snapshot.tabOpens.full) } : null;
    const wanted = new Set(snapshot.views.map((view) => view.id));
    for (const id of [...pendingPopups.keys()]) {
      if (!wanted.has(id)) continue;
      clearTimeout(pendingPopups.get(id)!);
      pendingPopups.delete(id);
    }
    for (const id of [...live.keys()]) if (!wanted.has(id) && !pendingPopups.has(id)) drop(id, false);
    const target = snapshot.views.length > 0 ? deps.surface.target() : null;
    for (const spec of snapshot.views) {
      const entry = live.get(spec.id);
      if (!entry) { create(spec, target); continue; }
      (entry as { spec: DesktopBrowserView }).spec = spec;
      place(entry, target);
      deps.passwords?.setVisible(spec.id, spec.visible, viewIsAgentTab(spec));
    }
    for (const command of snapshot.commands) run(command);
    const watchedIds = new Set(snapshot.watchedViewIds ?? []);
    const remoteWatchedIds = snapshot.remoteWatchedViewIds !== undefined
      ? new Set(snapshot.remoteWatchedViewIds)
      : watchedIds;
    reconcileWatched(watchedIds, remoteWatchedIds);
  };

  const applyCommandDelta = (delta: DesktopBrowserCommandsDelta): void => {
    // 첫 전체 스냅샷 전이거나 콘솔 프로세스 수명(epoch)이 다르면 전체 스냅샷 동기화 전까지 델타를 실행하지 않는다.
    if (generation < 0) return;
    if ((delta.epoch ?? null) !== epoch) return;
    if (delta.generation < generation) return;
    generation = delta.generation;
    for (const command of delta.commands) run(command);
  };

  const stream: DesktopEventStream = createDesktopEventStream<DesktopBrowserSnapshot>({
    snapshotPath: DESKTOP_BROWSER_PATH,
    eventsPath: DESKTOP_BROWSER_EVENTS_PATH,
    eventName: DESKTOP_BROWSER_EVENT,
    parseSnapshot: (value) => (isDesktopBrowserSnapshot(value) ? value : null),
    apply,
    extraEvents: {
      [DESKTOP_BROWSER_COMMANDS_EVENT]: (payload) => {
        if (isDesktopBrowserCommandsDelta(payload)) applyCommandDelta(payload);
      },
      [DESKTOP_BROWSER_OPEN_EVENT]: (payload) => {
        if (isFleetBrowserOpenTarget(payload)) deps.onBrowserOpenHandoff?.(payload);
      },
    },
    maxFrameChars: MAX_DESKTOP_BROWSER_SSE_BUFFER_CHARS,
    normalizeOrigin: (value) => normalizeAnyConsoleOrigin(value, "desktop_browser_origin_invalid"),
    headers: () => ({
      ...authHeaders(),
      [DESKTOP_BROWSER_CAPABILITIES_HEADER]: deps.createRecorder
        ? `${DESKTOP_BROWSER_COMMAND_DELTA_CAPABILITY},${DESKTOP_BROWSER_RECORD_CAPABILITY}`
        : DESKTOP_BROWSER_COMMAND_DELTA_CAPABILITY,
    }),
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
  });

  deps.bindRelay?.(() => scheduleFlush());

  const dispatchPanInput = (input: Omit<ChromeViewportPanInput, "surface">): void => {
    if (deps.surface.inputLocked()) return;
    let targetEntry: LiveView | null = null;
    for (const candidate of live.values()) {
      if (candidate.presented && candidate.spec.visible && candidate.attached && !candidate.view.webContents.isDestroyed()) {
        targetEntry = candidate;
        break;
      }
    }
    if (!targetEntry || typeof targetEntry.view.webContents.debugger?.sendCommand !== "function") return;
    if (input.type === "down") {
      try { targetEntry.view.webContents.focus?.(); } catch { /* window gone */ }
    }
    const buttonName = input.button === 1 ? "middle" : input.button === 2 ? "right" : input.button === 0 ? "left" : "none";
    const cdpType =
      input.type === "down" ? "mousePressed"
      : input.type === "up" ? "mouseReleased"
      : input.type === "wheel" ? "mouseWheel"
      : "mouseMoved";
    const payload: Record<string, unknown> = {
      type: cdpType,
      x: input.x,
      y: input.y,
      modifiers: input.modifiers ?? 0,
      ...(input.buttons !== undefined ? { buttons: input.buttons } : {}),
    };
    if (input.type === "down" || input.type === "up") {
      payload.button = buttonName === "none" ? "left" : buttonName;
      payload.clickCount = input.clickCount ?? 1;
    } else if (input.type === "wheel") {
      payload.deltaX = input.deltaX ?? 0;
      payload.deltaY = input.deltaY ?? 0;
    }
    void targetEntry.view.webContents.debugger.sendCommand("Input.dispatchMouseEvent", payload).catch(() => undefined);
  };

  const visibleEntry = (): LiveView | null => {
    if (visibleViewId) {
      const byId = live.get(visibleViewId);
      if (byId && byId.presented && !byId.view.webContents.isDestroyed()) return byId;
    }
    for (const candidate of live.values()) {
      if (candidate.presented && candidate.spec.visible && !candidate.view.webContents.isDestroyed()) {
        return candidate;
      }
    }
    return null;
  };

  const isEntryAgentKeyActive = (entry: LiveView): boolean => {
    const now = (deps.now ?? Date.now)();
    return entry.inputPending > 0 || (now - entry.lastAgentKeyAt) < AGENT_KEY_MENU_GUARD_MS;
  };

  let findingViewId: string | null = null;
  let cancelPendingFind: (() => void) | null = null;

  const stopFindInVisiblePage = (): void => {
    cancelPendingFind?.();
    cancelPendingFind = null;
    const targets = new Set<LiveView>();
    if (findingViewId) {
      const prev = live.get(findingViewId);
      if (prev) targets.add(prev);
      findingViewId = null;
    }
    const current = visibleEntry();
    if (current) targets.add(current);
    for (const target of targets) {
      const wc = target.view.webContents;
      if (!wc.isDestroyed() && typeof wc.stopFindInPage === "function") {
        try { wc.stopFindInPage("clearSelection"); } catch { /* view closing */ }
      }
    }
  };

  const findInVisiblePage = async (
    text: string,
    options?: { readonly forward?: boolean; readonly findNext?: boolean },
  ): Promise<{ readonly activeMatchOrdinal: number; readonly matches: number } | null> => {
    const entry = visibleEntry();
    if (!entry || deps.surface.inputLocked() || isEntryAgentKeyActive(entry)) return null;
    const wc = entry.view.webContents;
    if (wc.isDestroyed() || typeof wc.findInPage !== "function") return null;

    if (findingViewId && findingViewId !== entry.spec.id) {
      stopFindInVisiblePage();
    } else {
      cancelPendingFind?.();
      cancelPendingFind = null;
    }
    findingViewId = entry.spec.id;

    return new Promise((resolve) => {
      let settled = false;
      let requestId = -1;
      const finish = (result: { readonly activeMatchOrdinal: number; readonly matches: number } | null): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        wc.off?.("found-in-page", onFound);
        if (cancelPendingFind === cancel) cancelPendingFind = null;
        resolve(result);
      };
      const cancel = (): void => finish(null);
      const onFound = (_event: unknown, result: { readonly requestId?: number; readonly activeMatchOrdinal?: number; readonly matches?: number; readonly finalUpdate?: boolean }): void => {
        if (requestId >= 0 && result.requestId !== requestId) return;
        if (result.finalUpdate === false) return;
        finish({
          activeMatchOrdinal: typeof result.activeMatchOrdinal === "number" ? result.activeMatchOrdinal : 0,
          matches: typeof result.matches === "number" ? result.matches : 0,
        });
      };
      const timer = setTimeout(() => finish(null), FIND_IN_PAGE_TIMEOUT_MS);
      cancelPendingFind = cancel;
      wc.on("found-in-page", onFound);
      try {
        requestId = wc.findInPage(text, {
          forward: options?.forward !== false,
          findNext: options?.findNext === true,
        });
      } catch {
        finish(null);
      }
    });
  };

  const zoomVisiblePage = (direction: "in" | "out" | "reset"): boolean => {
    const entry = visibleEntry();
    if (!entry || deps.surface.inputLocked() || isEntryAgentKeyActive(entry)) return false;
    const wc = entry.view.webContents;
    if (typeof wc.getZoomFactor !== "function" || typeof wc.setZoomFactor !== "function") return false;
    wc.setZoomFactor(nextBrowserZoomFactor(wc.getZoomFactor(), direction));
    return true;
  };

  const reloadVisiblePage = (ignoreCache = false): boolean => {
    const entry = visibleEntry();
    if (!entry || deps.surface.inputLocked() || isEntryAgentKeyActive(entry)) return false;
    const wc = entry.view.webContents;
    if (ignoreCache && typeof wc.reloadIgnoringCache === "function") {
      wc.reloadIgnoringCache();
      return true;
    }
    if (typeof wc.reload === "function") {
      wc.reload();
      return true;
    }
    return false;
  };

  const isVisiblePageAgentKeyActive = (): boolean => {
    const entry = visibleEntry();
    return entry ? isEntryAgentKeyActive(entry) : false;
  };

  return {
    async start(target: string): Promise<void> {
      stop();
      session += 1;
      origin = normalizeAnyConsoleOrigin(target, "desktop_browser_origin_invalid");
      scheduleFlush();
      // 누구인지 먼저 알린다 — 콘솔이 UA 와 실행 위치를 이 셸의 것으로 맞춘다.
      await send(origin, helloRelay());
      await stream.start(origin);
    },
    stop,
    refresh(): void { deps.surface.refresh(); placeAll(); },
    places: placeAll,
    relaySurface(surface): void { outbox = { ...outbox, surface }; flush(); },
    attachShortcutSource,
    getViewForStream,
    setStreamJpegFallback,
    dispatchPanInput,
    zoomVisiblePage,
    reloadVisiblePage,
    findInVisiblePage,
    stopFindInVisiblePage,
    isVisiblePageAgentKeyActive,
  };

  function stop(): void {
    stopFindInVisiblePage();
    stream.stop();
    resetLifetime();
    // null로 지우면 같은 세션의 쿠키 필터까지 사라진다. 뷰 출처 표시만 내린다.
    for (const browserSession of markedSessions) setRequestGuardExtra(browserSession, null);
    markedSessions.clear();
    registeredShortcuts.clear();
    origin = null;
  }

  /** 한 Console 프로세스에 묶인 것 — 그 프로세스의 뷰, 실행한 명령 id, generation, 보내지 못한 relay. */
  function resetLifetime(): void {
    cancelPendingFind?.();
    cancelPendingFind = null;
    findingViewId = null;
    session += 1;
    activeRecordings.clear();
    if (recorder) {
      try { recorder.dispose(); } catch { /* 이미 정리됨 */ }
      recorder = null;
    }
    for (const task of [...captureTasks]) task.expire();
    captureChains.clear();
    capturesPending = 0;
    for (const timer of pendingPopups.values()) clearTimeout(timer);
    pendingPopups.clear();
    for (const id of [...live.keys()]) drop(id, false);
    deps.surface.dispose();
    executed.clear();
    generation = -1;
    epoch = null;
    lastChrome = null;
    lastSurface = null;
    visibleViewId = null;
    outbox = emptyOutbox();
    if (flushTimer !== null) { clearTimeout(flushTimer); flushTimer = null; }
  }

  /** 같은 origin 의 새 Console 프로세스. 스트림과 origin 은 그대로 두고, 새 프로세스가 모르는 이 셸을 다시 알린다. */
  function restartLifetime(): void {
    log("browser views: console process changed; resetting native views");
    resetLifetime();
    if (origin) void send(origin, helloRelay());
  }
}
