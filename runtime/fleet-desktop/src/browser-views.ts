import { randomUUID } from "node:crypto";
import type { HandlerDetails, Rectangle, Session, WebContents, WebContentsView } from "electron";
import {
  DESKTOP_BROWSER_EVENT,
  DESKTOP_BROWSER_EVENTS_PATH,
  DESKTOP_BROWSER_FRAME_CSS_HEIGHT_HEADER,
  DESKTOP_BROWSER_FRAME_CSS_WIDTH_HEADER,
  DESKTOP_BROWSER_FRAME_HEIGHT_HEADER,
  DESKTOP_BROWSER_FRAME_MAX_BYTES,
  DESKTOP_BROWSER_FRAME_PATH,
  DESKTOP_BROWSER_FRAME_WIDTH_HEADER,
  DESKTOP_BROWSER_OWNER_HEADER,
  DESKTOP_BROWSER_PATH,
  DESKTOP_BROWSER_RELAY_PATH,
  DESKTOP_BROWSER_SHELL_VIEW,
  DESKTOP_BROWSER_VIEW_HEADER,
  isDesktopBrowserSnapshot,
  VIEWER_CAPTURE_PROFILES,
  type DesktopBrowserAccessPath,
  type DesktopBrowserPlatform,
  type DesktopBrowserRelay,
  type DesktopBrowserSnapshot,
  type DesktopBrowserChrome,
  type DesktopBrowserSurface,
  type DesktopBrowserPopup,
  type DesktopBrowserView,
  type DesktopBrowserSurfaceRelay,
  type ViewerCaptureProfile,
  type ViewerCaptureQuality,
} from "@fleet-console/protocol/desktop";

import { browserJsonHeaders } from "./browser-connection.js";
import { normalizeConsoleOrigin as normalizeAnyConsoleOrigin } from "./console-links.js";
import { createDesktopEventStream, type DesktopEventStream } from "./desktop-event-stream.js";
import { installRequestGuard, setRequestGuardExtra } from "./request-guard.js";
import { defaultParkViewport, parkedNativeBounds, type ParkViewport } from "./shell-window.js";
import type { ChromeViewOnly } from "../bridge/chrome.js";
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
  contentBounds(): Rectangle;
  park(view: WebContentsView): void;
  present(view: WebContentsView): void;
  remove(view: WebContentsView): void;
  /** 이 창이 놓인 화면의 배율 — 콘솔이 스크린샷 픽셀을 CSS px 로 되돌릴 때 쓴다. */
  scale(): number;
  /** 보이지 않게 된 페이지가 쥔 키보드 초점을 이 창의 눈에 보이는 곳으로 돌려준다. */
  reclaimFocus(): void;
}

/** 브라우저 표면(칸·독립 창)과 그 크롬을 그리는 쪽. 페이지가 놓일 자리는 이 표면이 정한다 — 서버나 Console 이 아니다. */
export interface BrowserSurfaceHost {
  /** `viewOnly` 는 보기 전용 셸이 자기 표면을 세울 때만 싣는다 — 관리 세션은 싣지 않는다. */
  apply(surface: DesktopBrowserSurface | null, chrome: DesktopBrowserChrome | null, origin: string | null, viewOnly?: ChromeViewOnly | null): void;
  /** 표시 탭의 페이지가 서야 할 창과 자리(그 창의 콘텐츠 좌표, DIP). 표면이 없으면 null. */
  target(): { readonly host: PageHost; readonly page: Rectangle } | null;
  /** 표면이 마지막으로 가졌던 페이지 크기 — 표면이 닫힌 동안 새로 만든 뷰도 한 브라우저의 한 크기를 따르게 한다. 한 번도 열리지 않았으면 null. */
  lastPage(): { readonly width: number; readonly height: number } | null;
  /** 에이전트가 표시 탭을 모는 중이라 사람의 입력이 그 페이지에 닿으면 안 되는가. 포인터는 표면의 가드 뷰가 막고, 키보드는 이 값으로 막는다. */
  inputLocked(): boolean;
  /** 사람이 초점을 둔 페이지가 alert·confirm 을 띄웠다 — 크롬 카드가 서면 그 단추로 초점을 옮긴다. */
  focusPageDialog?(): void;
  refresh(): void;
  dispose(): void;
}

export interface DesktopBrowserViewsDeps {
  readonly shell: () => PageHost | null;
  /** 메인 창의 Console 렌더러 — 등록 단축키를 눌렀을 때 입력을 돌려보낸다. */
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
   * 열람 중인 뷰의 JPEG 한 장. 없으면 프레임을 찍지 않는다. 테스트가 캡처 시각을 대신한다.
   * CDP 명령 큐와 분리된 경로에서만 부른다. `profile` 은 시청자가 고른 스트리밍 화질이다.
   */
  readonly captureViewerFrame?: (view: WebContentsView, options: { readonly profile: ViewerCaptureProfile }) => Promise<ViewerFrame | null>;
  /** 시청 중 저주파 변경 확인 간격. 250ms 보다 짧아지지 않는다. */
  readonly viewerPollMs?: number;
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
  /** 원격 시청(watch) 시작·종료를 main 에 알린다 — 시청 중일 때만 권한 요청을 원격으로 돌린다. */
  readonly onWatch?: (viewId: string, watching: boolean) => void;
  /** 통합 원격 스트림 송신기(`remote-stream-publisher`)가 시청 프레임을 맡을 때 true — 구 HTTP JPEG 업로드를 끈다. */
  readonly useUnifiedStreamPublisher?: boolean;
  /** 뷰가 닫히거나 떨어졌을 때 통합 송신기에 알린다. */
  readonly onViewClosed?: (viewId: string) => void;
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
/**
 * 시청 중 프레임 캡처 간격 — 활성 원격 조작 중 반응형 고빈도 캡처용.
 * 기존 250ms(4fps) 상한을 대체한다. 그 사이에 쌓인 변화는 한 장으로 합친다.
 */
const VIEWER_FRAME_ACTIVE_INTERVAL_MS = 33;
const VIEWER_FRAME_IDLE_INTERVAL_MS = 50;
/** 기존 이름 호환용 — 유휴 간격과 같다. */
const VIEWER_FRAME_INTERVAL_MS = VIEWER_FRAME_IDLE_INTERVAL_MS;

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
/** 표면이 뷰포트보다 클 수 있는 몫 — 스크롤바(CSS px). 계산한 배율과 실제 표면이 이 이상 어긋나면 잘못 자르지 않고 멈춘다. */
const CAPTURE_SCROLLBAR_ALLOWANCE_CSS = 32;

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
  /** C3: 에이전트 제어 중 가드 위에서 발생한 마우스 휠·트랙패드 스크롤을 표시 중인 페이지 뷰로 전달한다. */
}

/**
 * V1/고칠 것 2: 모바일·태블릿 등 고정 뷰포트 에뮬레이션 시 네이티브 페이지 뷰를 페이지 영역 중앙에 배치한다.
 * 반응형(`responsive`)이거나 유효 크기가 없으면 컨테이너 rect 그대로를 반환한다.
 */
export function computeEmulatedViewportRect(
  container: Rectangle,
  viewport: { readonly preset: string; readonly width: number; readonly height: number } | null | undefined,
): Rectangle {
  if (!viewport || viewport.preset === "responsive" || viewport.width <= 0 || viewport.height <= 0) {
    return container;
  }
  const width = Math.min(container.width, Math.max(1, Math.round(viewport.width)));
  const height = Math.min(container.height, Math.max(1, Math.round(viewport.height)));
  const x = container.x + Math.max(0, Math.floor((container.width - width) / 2));
  const y = container.y + Math.max(0, Math.floor((container.height - height) / 2));
  return { x, y, width, height };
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
 * 페이지의 alert·confirm 을 OS 메시지 상자 대신 브라우저 안에서 답하게 한다. Electron 의 기본 처리는 WebContents 마다 붙는
 * 비공개 `-run-dialog` 리스너가 `dialog.showMessageBox` 로 앱 밖 창을 띄우는 것이고(v43.1.0 `lib/browser/api/web-contents.ts`),
 * CDP 로 답해도 그 창은 남는다. 리스너를 바꿔 창을 띄우지 않고 콜백만 쥔다 — 대화상자는 `Page.javascriptDialogOpening` 으로
 * Console 에 올라가고, 사람(크롬 표시줄)과 에이전트(`computer`)가 `Page.handleJavaScriptDialog` 로 답한다. prompt 는 기본과
 * 같이 거절한다. 문서를 떠나는 항해가 시작되면 크롬처럼 취소로 닫는다 — 대화상자에 막힌 렌더러는 항해를 끝내지 못하고, 그때는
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
  emitter.on("-run-dialog", (info: { dialogType?: string }, callback: Answer) => {
    if (info.dialogType === "prompt") { callback(false, ""); return; }
    held = callback;
  });
  contents.on("did-start-navigation", (details) => { if (details.isMainFrame && !details.isSameDocument) release(false); });
  return release;
}

interface LiveView {
  readonly view: WebContentsView;
  readonly spec: DesktopBrowserView;
  attached: boolean;
  parent: PageHost | null;
  lastScale: number | null;
  /** 마지막 표시 크기 — 주차 중 창에 맞춘 일시적인 축소로 덮어쓰지 않는다. */
  parkViewport: ParkViewport;
  lastBounds: { x: number; y: number; width: number; height: number } | null;
  lastReportedSize: { width: number; height: number } | null;
  /**
   * 에이전트가 방금 이 뷰로 보낸 키(CDP `Input.dispatchKeyEvent`). 글자가 없는 키(rawKeyDown)와 keyUp 은 사람의 키와 똑같이 `before-input-event` 를
   * 지나므로, 잠긴 동안에는 여기 적힌 것만 통과시킨다. 오래된 것은 버린다.
   */
  agentKeys: { type: "keyDown" | "keyUp"; code: string; at: number }[];
  /** 열람 세션의 `beginFrameSubscription`. 최소화·가림과 무관하게 프레임 싱크를 붙들고, 열람이 끝나면 놓는다. */
  frameSubscribed: boolean;
}

/**
 * clip 을 Chromium 에 넘기면 캡처하는 동안 라이브 뷰에 디바이스 에뮬레이션(배율·viewport offset)이 걸린다 — 사람이 보고
 * 있는 뷰가 한두 프레임 축소된 페이지와 검은 바탕으로 깜빡이고, 스크롤한 페이지에서는 clip 이 문서 좌표로 읽혀 빈 프레임이
 * 나온다. 그래서 셸은 지금 그려진 표면을 clip 없이 받고, 콘솔이 뜻한 뷰포트 CSS 좌표의 clip 과 배율을 여기서 적용한다.
 * `alive` 가 거짓이 되면(만료·중지·뷰 소멸) 늦게 도착한 CDP 응답으로 native 처리를 이어 가지 않는다.
 */
async function captureWithoutEmulation(entry: LiveView, capture: ViewportCapture, compose: NonNullable<DesktopBrowserViewsDeps["composeCapture"]>, alive: () => boolean): Promise<{ data: string }> {
  const target = entry.view.webContents.debugger;
  const metrics = await target.sendCommand("Page.getLayoutMetrics", {});
  if (!alive()) throw new Error("browser_capture_expired");
  const scales = captureScales(metrics, capture.scale);
  if (!scales) throw new Error("browser_capture_geometry_unavailable");
  // 표면을 받기 전에 출력 한도부터 — 받을 필요도 없는 캡처로 큰 PNG 를 만들지 않는다.
  const output = { width: Math.round(capture.clip.width * scales.output), height: Math.round(capture.clip.height * scales.output) };
  if (!safeSize(output.width, output.height, CAPTURE_MAX_OUTPUT_PIXELS)) throw new Error("browser_capture_region_too_large");
  const surface = await target.sendCommand("Page.captureScreenshot", { format: "png" }) as { data?: unknown };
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
  const markedSessions = new Set<Session>();
  const executed = new Set<number>();
  let origin: string | null = null;
  /** start 마다 오른다 — 재시도 중인 배치가 옛 연결의 것인지 가리는 표. 같은 origin 으로 다시 붙어도 옛 배치는 버린다. */
  let session = 0;
  let generation = -1;
  /** 마지막 스냅샷의 크롬 투영 — 고정 뷰포트 에뮬레이션 시 중앙 배치 계산에 쓴다. */
  let lastChrome: DesktopBrowserChrome | null = null;
  /** 마지막 스냅샷을 낸 Console 프로세스의 수명 표. 싣지 않는 옛 Console 이면 null. */
  let epoch: string | null = null;
  let registeredShortcuts = new Set<string>();
  let outbox: DesktopBrowserRelay & { attached: string[]; detached: string[]; popups: DesktopBrowserPopup[]; sizes: { viewId: string; width: number; height: number; scale: number }[]; results: { id: number; result?: unknown; error?: string }[]; events: { viewId: string; method: string; params: Record<string, unknown> }[] } = emptyOutbox();
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let flushing: Promise<void> = Promise.resolve();
  /**
   * 이 셸의 native 캡처 줄 — 동시에 도는 디코드·합성을 한 건으로 줄인다. 만료된 캡처가 남긴 CDP 명령은 취소되지 않으므로
   * 메모리·처리가 늘 한 건이라는 보장은 아니다.
   */
  let captureChain: Promise<void> = Promise.resolve();
  let capturesWaiting = 0;
  const captureTasks = new Set<{ expire: () => void }>();
  const viewerPollMs = Math.max(VIEWER_FRAME_IDLE_INTERVAL_MS, deps.viewerPollMs ?? VIEWER_FRAME_IDLE_INTERVAL_MS);
  /** 시청자가 고른 스트리밍 화질 — 이 셸은 시청 프레임 캡처에만 쓴다. 옛 Console 은 값을 싣지 않는다. */
  let viewerCapture: ViewerCaptureQuality = "balanced";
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

  interface ViewerWatch {
    watching: boolean;
    dirty: boolean;
    inflight: boolean;
    immediate: boolean;
    lastStarted: number;
    lastJpeg: Buffer | null;
    sent: boolean;
    /** 업로드 한 건이 진행 중인가 — 폴백 캡처와 스크린캐스트가 같은 줄을 쓴다(순서 보존). */
    posting: boolean;
    timer: unknown;
    poll: unknown;
  }
  const watches = new Map<string, ViewerWatch>();
  const watchOf = (id: string): ViewerWatch => {
    let watch = watches.get(id);
    if (!watch) {
      watch = { watching: false, dirty: false, inflight: false, immediate: false, lastStarted: 0, lastJpeg: null, sent: false, posting: false, timer: null, poll: null };
      watches.set(id, watch);
    }
    return watch;
  };
  const clearHandle = (watch: ViewerWatch, key: "timer" | "poll"): void => {
    if (watch[key] === null) return;
    cancel(watch[key]);
    watch[key] = null;
  };
  const setFileChooserIntercept = (id: string, enabled: boolean): void => {
    const entry = live.get(id);
    if (!entry || !entry.attached || entry.view.webContents.isDestroyed()) return;
    if (typeof entry.view.webContents.debugger?.sendCommand !== "function") return;
    void entry.view.webContents.debugger.sendCommand("Page.setInterceptFileChooserDialog", { enabled }).catch(() => undefined);
  };
  const armFrameSubscription = (id: string): void => {
    if (deps.useUnifiedStreamPublisher === true) return;
    const entry = live.get(id);
    if (!entry || entry.frameSubscribed) return;
    const contents = entry.view.webContents as WebContents & { beginFrameSubscription?: (callback: () => void) => void };
    if (typeof contents.isDestroyed === "function" && contents.isDestroyed()) return;
    if (typeof contents.beginFrameSubscription !== "function") return;
    try {
      contents.beginFrameSubscription(() => markDirty(id));
      entry.frameSubscribed = true;
    } catch { /* 구독이 없어도 폴링 캡처는 계속한다. */ }
  };
  const disarmFrameSubscription = (entry: LiveView): void => {
    if (!entry.frameSubscribed) return;
    entry.frameSubscribed = false;
    // 페이지가 스스로 닫히면(window.close) 뷰가 webContents 를 먼저 잃는다 — 그 뒤의 drop 에서도 정리를 이어 간다.
    const contents = entry.view.webContents as (WebContents & { endFrameSubscription?: () => void }) | undefined;
    if (!contents || (typeof contents.isDestroyed === "function" && contents.isDestroyed())) return;
    if (typeof contents.endFrameSubscription !== "function") return;
    try { contents.endFrameSubscription(); } catch { /* 뷰가 먼저 끊겼다. */ }
  };
  const stopWatch = (id: string): void => {
    const watch = watches.get(id);
    if (!watch) return;
    const wasWatching = watch.watching;
    watch.watching = false;
    watch.dirty = false;
    watch.immediate = false;
    clearHandle(watch, "timer");
    clearHandle(watch, "poll");
    if (wasWatching) {
      const entry = live.get(id);
      if (entry) disarmFrameSubscription(entry);
      stopScreencast(id);
      stopStreamJpegFallback(id);
      setFileChooserIntercept(id, false);
      deps.onWatch?.(id, false);
    }
  };
  function armPoll(id: string): void {
    if (deps.useUnifiedStreamPublisher === true) return;
    const watch = watches.get(id);
    if (!watch || !watch.watching || watch.poll !== null || !deps.captureViewerFrame) return;
    watch.poll = schedule(() => {
      const current = watches.get(id);
      if (!current) return;
      current.poll = null;
      if (!current.watching) return;
      current.dirty = true;
      kick(id);
      armPoll(id);
    }, viewerPollMs);
  }
  function kick(id: string): void {
    if (deps.useUnifiedStreamPublisher === true) return;
    const watch = watches.get(id);
    if (!watch || !watch.watching || watch.inflight || watch.timer !== null) return;
    // 스크린캐스트가 프레임을 밀어 주는 동안에는 폴링·입력 캡처가 할 일이 없다.
    if (screencasts.get(id)?.seen) { watch.dirty = false; watch.immediate = false; return; }
    if (!watch.dirty && !watch.immediate) return;
    const elapsed = now() - watch.lastStarted;
    // 입력·항해 직후(immediate)는 대기 없이 쏘고, 유휴 폴링은 활성 최소 간격으로 묶는다. 화질이 낮으면 간격도 넓다.
    const activeInterval = Math.max(VIEWER_FRAME_ACTIVE_INTERVAL_MS, VIEWER_CAPTURE_PROFILES[viewerCapture].intervalMs);
    const wait = watch.immediate || watch.lastStarted === 0 ? 0 : Math.max(0, activeInterval - elapsed);
    watch.immediate = false;
    watch.timer = schedule(() => {
      const current = watches.get(id);
      if (current) current.timer = null;
      void captureFrame(id);
    }, wait);
  }
  function markDirty(id: string): void {
    if (deps.useUnifiedStreamPublisher === true) return;
    const watch = watches.get(id);
    if (!watch?.watching) return;
    // CDP 입력·네비게이션·스크롤 직후 즉시 트리거 — inflight 1건 제한과 dirty 합치기로 묶는다.
    watch.dirty = true;
    watch.immediate = true;
    kick(id);
  }
  /**
   * 시청 프레임 스크린캐스트 — Chromium 이 갱신 때마다 밀어 주는 JPEG 를 디코드·리사이즈 없이 그대로 올린다.
   * 프레임마다 `Page.getLayoutMetrics`·`Page.captureScreenshot` 를 왕복하던 경로를 대신한다.
   */
  interface ViewerScreencast {
    readonly quality: ViewerCaptureQuality;
    /** 이 세션의 프레임을 한 장이라도 **올렸는가** — 실패한 업로드는 세지 않는다(그때는 폴링 캡처가 다시 맡는다). */
    seen: boolean;
    pending: ViewerFrame | null;
    timer: unknown;
  }
  const screencasts = new Map<string, ViewerScreencast>();
  const stopScreencast = (id: string, options: { readonly notify?: boolean } = {}): void => {
    const state = screencasts.get(id);
    if (!state) return;
    if (state.timer !== null) cancel(state.timer);
    screencasts.delete(id);
    if (options.notify === false) return;
    const contents = live.get(id)?.view.webContents;
    if (!contents || (typeof contents.isDestroyed === "function" && contents.isDestroyed())) return;
    if (typeof contents.debugger?.sendCommand !== "function") return;
    void contents.debugger.sendCommand("Page.stopScreencast").catch(() => undefined);
  };
  /** 감시 중인 뷰에 스크린캐스트를 건다. 지원하지 않는 환경(테스트 목·옛 Chromium)이면 폴링 캡처가 그대로 돈다. */
  const startScreencast = (id: string): void => {
    if (deps.useUnifiedStreamPublisher === true) return;
    stopScreencast(id);
    const entry = live.get(id);
    const watch = watches.get(id);
    if (!entry?.attached || !watch?.watching) return;
    const contents = entry.view.webContents;
    if (typeof contents.debugger?.sendCommand !== "function") return;
    const profile = VIEWER_CAPTURE_PROFILES[viewerCapture];
    const state: ViewerScreencast = { quality: viewerCapture, seen: false, pending: null, timer: null };
    screencasts.set(id, state);
    void contents.debugger.sendCommand("Page.startScreencast", {
      format: "jpeg",
      quality: profile.quality,
      maxWidth: profile.maxWidth,
      maxHeight: profile.maxHeight,
      everyNthFrame: 1,
    }).catch(() => { if (screencasts.get(id) === state) screencasts.delete(id); });
  };
  /**
   * 프레임을 Console 로 올린다. 같은 JPEG 는 두 번 올리지 않는다 — 폴백 캡처와 스크린캐스트가 같은 줄을 쓴다.
   * 한 번에 한 건만 올린다: 업로드가 진행 중이면 `busy` 를 돌려주고 시작하지 않는다(늦게 온 옛 장이 새 장을 덮지 않게).
   */
  async function postViewerFrame(watch: ViewerWatch, entry: LiveView, frame: ViewerFrame): Promise<"sent" | "duplicate" | "busy" | "failed"> {
    if (watch.posting) return "busy";
    const target = origin;
    if (!target || frame.jpeg.length === 0 || frame.jpeg.length > DESKTOP_BROWSER_FRAME_MAX_BYTES) return "failed";
    // 동일 JPEG 중복 전송 억제 — 바뀐 장만 올린다. 이미 그 장이 화면에 있으므로 전달된 것으로 친다.
    if (watch.sent && watch.lastJpeg !== null && watch.lastJpeg.equals(frame.jpeg)) return "duplicate";
    // CSS 크기는 페이지의 실제 레이아웃 — 원격 맞춤·에뮬레이션이면 뷰 bounds 와 다르다. 스트림·long-poll·입력이 함께 쓴다.
    const cssWidth = Math.max(1, Math.round(frame.cssWidth ?? entry.lastBounds?.width ?? frame.width));
    const cssHeight = Math.max(1, Math.round(frame.cssHeight ?? entry.lastBounds?.height ?? frame.height));
    watch.posting = true;
    try {
      const response = await fetchFor(`${target}${DESKTOP_BROWSER_FRAME_PATH}`, {
        method: "POST",
        headers: {
          ...authHeaders(),
          [DESKTOP_BROWSER_VIEW_HEADER]: entry.spec.id,
          [DESKTOP_BROWSER_FRAME_WIDTH_HEADER]: String(frame.width),
          [DESKTOP_BROWSER_FRAME_HEIGHT_HEADER]: String(frame.height),
          [DESKTOP_BROWSER_FRAME_CSS_WIDTH_HEADER]: String(cssWidth),
          [DESKTOP_BROWSER_FRAME_CSS_HEIGHT_HEADER]: String(cssHeight),
          "Content-Type": "image/jpeg",
          Origin: target,
        },
        body: frame.jpeg,
      });
      if (!response.ok) return "failed";
      watch.lastJpeg = Buffer.from(frame.jpeg);
      watch.sent = true;
      return "sent";
    } catch (error) {
      log(`browser frame failed: ${error instanceof Error ? error.message : "unknown"}`);
      return "failed";
    } finally {
      watch.posting = false;
      // 이 업로드가 끝날 때까지 쌓인 스크린캐스트 장을 이어서 보낸다 — 순서는 도착 순서 그대로다.
      const state = screencasts.get(entry.spec.id);
      if (state?.pending) flushScreencast(entry.spec.id);
    }
  }
  /**
   * 화질별 최소 간격으로 한 장씩만 올린다 — 그 사이에 온 장은 최신 한 장으로 합치고, 앞 업로드가 끝날 때까지
   * 다음 업로드를 시작하지 않는다(느린 회선에서 업로드가 쌓여 순서가 뒤집히지 않게). 실패한 업로드는 `seen` 을
   * 내려 폴링 캡처가 다시 맡게 한다.
   */
  const flushScreencast = (id: string): void => {
    const state = screencasts.get(id);
    const watch = watches.get(id);
    if (!state || !state.pending || !watch?.watching || state.timer !== null || watch.posting) return;
    const interval = Math.max(VIEWER_FRAME_ACTIVE_INTERVAL_MS, VIEWER_CAPTURE_PROFILES[viewerCapture].intervalMs);
    const send = (): void => {
      state.timer = null;
      const current = screencasts.get(id);
      const pending = current?.pending ?? null;
      const entry = live.get(id);
      const currentWatch = watches.get(id);
      if (!current || !pending || !entry || !currentWatch?.watching || currentWatch.posting) return;
      current.pending = null;
      currentWatch.lastStarted = now();
      void postViewerFrame(currentWatch, entry, pending)
        .then((outcome) => {
          // 성공한 장만 "스크린캐스트가 맡았다"로 치고, 실패하면 폴링 캡처가 다시 맡게 한다.
          if (outcome === "sent" || outcome === "duplicate") current.seen = true;
          else if (outcome === "failed") current.seen = false;
          // busy 는 다른 업로드가 막 시작한 경우 — 그 업로드의 finally 가 이 장을 이어서 보낸다.
          else if (current.pending === null) current.pending = pending;
        })
        .catch((error: unknown) => { log(`browser frame failed: ${error instanceof Error ? error.message : "unknown"}`); current.seen = false; });
    };
    const wait = Math.max(0, interval - (now() - watch.lastStarted));
    if (wait === 0) { send(); return; }
    state.timer = schedule(send, wait);
  };
  /**
   * `Page.screencastFrame` — ack 를 곧바로 보내야 Chromium 이 다음 장을 보낸다. 프레임은 base64 그대로 쓰고,
   * CSS 크기는 메타데이터의 장치 크기다. 화면이 정지해 첫 장이 오지 않는 경우는 폴링 캡처가 맡는다.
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
  const stopStreamJpegFallback = (id: string, options: { readonly notify?: boolean } = {}): void => {
    const state = streamJpegFallbacks.get(id);
    if (!state) return;
    state.disposed = true;
    if (state.timer !== null) cancel(state.timer);
    state.timer = null;
    streamJpegFallbacks.delete(id);
    if (options.notify === false) return;
    const contents = live.get(id)?.view.webContents;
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
    const state = screencasts.get(id);
    const entry = live.get(id);
    if ((!state && !fallbackState) || !entry) return;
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
    if (fallbackState) {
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
      return;
    }
    if (!state) return;
    // Chromium 이 maxWidth/maxHeight 안에 비율을 유지해 줄인다 — 헤더용 픽셀 크기는 그 비율로 계산한다(디코드 없음).
    const profile = VIEWER_CAPTURE_PROFILES[state.quality];
    const scale = Math.min(1, profile.maxWidth / cssWidth, profile.maxHeight / cssHeight);
    state.pending = { jpeg, width: Math.max(1, Math.round(cssWidth * scale)), height: Math.max(1, Math.round(cssHeight * scale)), cssWidth, cssHeight };
    flushScreencast(id);
  };
  async function captureFrame(id: string): Promise<void> {
    if (deps.useUnifiedStreamPublisher === true) return;
    const capture = deps.captureViewerFrame;
    const watch = watches.get(id);
    const entry = live.get(id);
    const contents = entry?.view.webContents;
    if (!capture || !watch || !watch.watching || watch.inflight || !entry || !contents || (typeof contents.isDestroyed === "function" && contents.isDestroyed())) return;
    // 스크린캐스트가 이미 프레임을 밀어 주는 동안에는 폴링 캡처를 쉰다 — 프레임당 CDP 왕복 두 번을 없애는 지점이다.
    if (screencasts.get(id)?.seen) return;
    watch.inflight = true;
    watch.dirty = false;
    watch.lastStarted = now();
    const token = session;
    try {
      const frame = await capture(entry.view, { profile: VIEWER_CAPTURE_PROFILES[viewerCapture] });
      if (session !== token || !watch.watching || !frame) return;
      // 기다리는 사이 스크린캐스트가 더 새 장을 올렸으면 이 폴백 장은 버린다 — 오래된 그림이 최신을 덮지 않게.
      if (screencasts.get(id)?.seen) return;
      // 업로드가 이미 진행 중이면(스크린캐스트 장) 이 폴백 장은 버린다 — 그 업로드가 순서를 지킨다.
      if (watch.posting) return;
      await postViewerFrame(watch, entry, frame);
    } catch (error) {
      log(`browser frame failed: ${error instanceof Error ? error.message : "unknown"}`);
    } finally {
      watch.inflight = false;
      if (watch.watching && watch.dirty) kick(id);
    }
  }
  function reconcileWatched(ids: ReadonlySet<string>): void {
    const unified = deps.useUnifiedStreamPublisher === true;
    if (!unified && !deps.captureViewerFrame) return;
    for (const id of [...watches.keys()]) if (!ids.has(id) || !live.has(id)) stopWatch(id);
    for (const id of ids) {
      if (!live.has(id)) continue;
      const watch = watchOf(id);
      if (watch.watching) continue;
      watch.watching = true;
      watch.immediate = true;
      watch.dirty = true;
      watch.sent = false;
      watch.lastJpeg = null;
      if (!unified) {
        armFrameSubscription(id);
        // 화면 갱신은 스크린캐스트가 맡는다 — 첫 장이 오기 전까지는 폴링 캡처가 한 장을 만든다.
        startScreencast(id);
      }
      setFileChooserIntercept(id, true);
      deps.onWatch?.(id, true);
      if (!unified) {
        kick(id);
        armPoll(id);
      }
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

  const emulatedViewportFor = (viewId: string): { readonly preset: string; readonly width: number; readonly height: number } | null => {
    if (!lastChrome) return null;
    const tab = lastChrome.tabs.find((candidate) => candidate.id === viewId);
    if (tab?.viewport) return tab.viewport;
    return lastChrome.viewport ?? null;
  };

  const viewStreamMetrics = (entry: LiveView): { readonly emulated: boolean; readonly cssWidth: number; readonly cssHeight: number } => {
    const vp = emulatedViewportFor(entry.spec.id);
    const emulated = vp !== null && vp.preset !== "responsive" && vp.width > 0 && vp.height > 0;
    const cssWidth = Math.max(1, Math.round(emulated ? vp.width : (entry.lastBounds?.width ?? entry.parkViewport.width)));
    const cssHeight = Math.max(1, Math.round(emulated ? vp.height : (entry.lastBounds?.height ?? entry.parkViewport.height)));
    return { emulated, cssWidth, cssHeight };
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
      watching: watches.get(viewId)?.watching === true,
      emulated: metrics.emulated,
      cssWidth: metrics.cssWidth,
      cssHeight: metrics.cssHeight,
    };
  };

  /** 스냅샷의 크롬 뷰포트. 고정 뷰포트 에뮬레이션(모바일·태블릿)이면 페이지 영역 중앙에 배치한다. */
  const place = (entry: LiveView): void => {
    const target = deps.surface.target();
    // `visible` 은 사용자에게 보여 줄지(presentation)이지, 네이티브 setVisible 이 아니다. 자리가 있는 표면이 열려 있고 그 표시 탭일 때만 선다.
    const pageSize = target !== null && target.page.width > 0 && target.page.height > 0;
    const presented = entry.spec.visible && pageSize && !target!.host.isDestroyed();
    const host = presented ? target!.host : deps.shell();
    if (!host || host.isDestroyed()) return;
    if (entry.parent !== host) {
      try { entry.parent?.remove(entry.view); } catch { /* 이전 창이 먼저 끝났다. */ }
      entry.parent = host;
    }
    const contentBounds = host.contentBounds();
    // 띄우지 않은 뷰도 표면의 페이지 자리 크기로 parking 한다 — 한 브라우저의 뷰 자리는 하나다.
    if (pageSize) entry.parkViewport = { width: target!.page.width, height: target!.page.height };
    const nextBounds = presented
      ? computeEmulatedViewportRect(target!.page, emulatedViewportFor(entry.spec.id))
      : parkedNativeBounds(entry.parkViewport, contentBounds);
    const reportedTarget = presented ? target!.page : nextBounds;
    const boundsChanged = entry.lastBounds === null
      || entry.lastBounds.x !== nextBounds.x
      || entry.lastBounds.y !== nextBounds.y
      || entry.lastBounds.width !== nextBounds.width
      || entry.lastBounds.height !== nextBounds.height;
    const viewportChanged = entry.lastReportedSize === null
      || entry.lastReportedSize.width !== reportedTarget.width
      || entry.lastReportedSize.height !== reportedTarget.height;
    if (boundsChanged) {
      entry.view.setBounds(nextBounds);
      entry.lastBounds = { ...nextBounds };
    }
    // x/y-only parking moves or emulation centering must not bump Fleet.viewResized / geometry_version.
    if (viewportChanged || entry.lastScale !== host.scale()) {
      entry.lastReportedSize = { width: reportedTarget.width, height: reportedTarget.height };
      reportSize(entry.spec.id, reportedTarget);
    }
    if (boundsChanged || viewportChanged) {
      deps.onViewViewportChanged?.(entry.spec.id, viewStreamMetrics(entry));
    }
    // 이 통합에서는 hidden/0×0 대신 visible + z-order parking — macOS CDP 실험에서 더 안정적이었다.
    entry.view.setVisible(true);
    // 잠긴 페이지가 초점을 쥐고 있으면 사람의 키 입력이 에이전트가 모는 페이지로 간다 — 보이지 않게 된 페이지와 같이 초점을 거둔다.
    const reclaimFocus = (!presented || deps.surface.inputLocked()) && entry.view.webContents.isFocused();
    if (presented) host.present(entry.view);
    else host.park(entry.view);
    // Parked behind Console but still holding focus leaves keyboard input on an invisible page.
    if (reclaimFocus) {
      try { host.reclaimFocus(); } catch { /* window gone */ }
    }
  };

  /** 일반 Chrome UA는 유지한다. 현재 Console의 SSE에만 네이티브 뷰 출처를 붙이고 다른 사이트로는 보내지 않는다. */
  const markSession = (browserSession: Session): void => {
    if (!origin || markedSessions.has(browserSession)) return;
    markedSessions.add(browserSession);
    // 쿠키 필터는 세션을 받을 때 이미 달렸다. 여기서는 그 리스너 위에 출처 표시만 올린다.
    setRequestGuardExtra(browserSession, (details, headers) => {
      // 페이지가 직접 넣은 값은 신뢰하지 않는다 — 영속 프로필을 공유해도 실제 요청을 낸 뷰를 찾는다.
      for (const name of Object.keys(headers)) if (name.toLowerCase() === DESKTOP_BROWSER_VIEW_HEADER) delete headers[name];
      const entry = [...live.values()].find((candidate) => candidate.view.webContents.id === details.webContentsId);
      const url = new URL(details.url);
      if (entry && url.origin === origin && url.pathname === "/api/v1/objectives/events") headers[DESKTOP_BROWSER_VIEW_HEADER] = entry.spec.id;
    });
  };

  /** `pageId` 를 주면 그 페이지 뷰의 잠금도 함께 본다 — 크롬 문서처럼 페이지가 아닌 출처는 단축키만 돌려보낸다. */
  const attachShortcutSource = (contents: WebContents, pageId?: string): void => {
    contents.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown" || input.isAutoRepeat || !matchesRegisteredShortcut(input, registeredShortcuts)) {
        // 에이전트가 모는 표시 탭에는 사람의 키가 닿지 않는다. 에이전트의 키도 이 문을 지나므로(글자 없는 키와 keyUp) 방금 보낸 것만 통과시킨다.
        const entry = pageId === undefined ? undefined : live.get(pageId);
        if (!entry || !entry.spec.visible || !deps.surface.inputLocked()) return;
        const now = Date.now();
        entry.agentKeys = entry.agentKeys.filter((key) => now - key.at < AGENT_KEY_PASS_MS);
        const sent = entry.agentKeys.findIndex((key) => key.type === input.type && key.code === input.code);
        if (sent >= 0) entry.agentKeys.splice(sent, 1);
        else event.preventDefault();
        return;
      }
      event.preventDefault();
      const target = deps.consoleContents();
      if (!target || target.isDestroyed() || target === contents) return;
      target.focus();
      const keyCode = codeToKeyCode(input.code);
      const modifiers = beforeInputModifiers(input);
      target.sendInputEvent({ type: "keyDown", keyCode, modifiers });
      target.sendInputEvent({ type: "keyUp", keyCode, modifiers });
    });
  };

  const create = (spec: DesktopBrowserView, guest?: WebContents): WebContents | null => {
    const shell = deps.shell();
    if (!shell || shell.isDestroyed()) return null;
    const view = deps.createView(spec.partition, spec.profile ?? null, guest);
    deps.onView?.(view, spec.id);
    // 출처 표식보다 먼저 단다. origin이 없어 표식을 건너뛰어도 형제 쿠키는 나가지 않는다.
    installRequestGuard(view.webContents.session);
    // 에이전트가 정한 크기(setDeviceMetricsOverride)는 Chromium 이 페이지 위젯(RWHV) 자체를 그 크기로 키워 만든다 —
    // 표면 캡처와 먼 좌표 입력이 이 확대에 기댄다. 그런데 macOS 의 WebContentsViewCocoa 는 자식을 잘라내지 않아, 커진
    // 위젯이 이 뷰의 bounds(페이지 자리) 밖 Console 위까지 그려진다. 라운드 모서리가 뷰 레이어에 마스크를 걸어 보이는
    // 곳만 bounds 로 자른다. 1px 은 눈에 띄지 않는다. Electron 이 창에 붙을 때(OnViewAddedToWidget) 다시 적용하고,
    // 렌더러가 바뀌어도 뷰 쪽 설정이라 남는다. Windows·Linux 에서는 둥근 모서리가 렌더 표면 하나를 더 쓸 뿐 같은 자르기다.
    view.setBorderRadius(1);
    const contentBounds = shell.contentBounds();
    const target = deps.surface.target();
    const known = target && target.page.width > 0 && target.page.height > 0 ? target.page : deps.surface.lastPage();
    const parkViewport = known ? { width: known.width, height: known.height } : defaultParkViewport(contentBounds);
    const entry: LiveView = { view, spec, attached: false, parent: shell, lastScale: null, parkViewport, lastBounds: null, lastReportedSize: null, agentKeys: [], frameSubscribed: false };
    live.set(spec.id, entry);
    const contents = view.webContents;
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
    shell.park(view);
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
    // 새 문서가 자리잡을 때마다 다시 넣는다 — 삽입한 스타일은 그 문서에만 산다.
    contents.on("did-navigate", () => { void contents.insertCSS(PAGE_NO_DRAG_CSS, { cssOrigin: "user" }).catch(() => undefined); });
    attachShortcutSource(contents, spec.id);
    // 잠긴 페이지가 초점을 얻으면(뷰 사이 Tab 이동 등) 사람의 키가 에이전트가 모는 페이지로 향한다 — 곧바로 거둔다.
    contents.on("focus", () => {
      const current = live.get(spec.id);
      if (current?.spec.visible && deps.surface.inputLocked()) { try { current.parent?.reclaimFocus(); } catch { /* 창이 먼저 닫혔다. */ } }
    });
    // 대화상자에 답할 줄 아는 콘솔일 때만 OS 상자를 거둔다 — 옛 콘솔에서는 기본 동작이 유일한 답할 길이다.
    const releaseDialog = spec.pageDialogs === true ? holdPageDialogs(contents) : () => undefined;
    contents.on("render-process-gone", () => drop(spec.id, true));
    contents.on("destroyed", () => drop(spec.id, true));
    if (deps.captureViewerFrame && deps.useUnifiedStreamPublisher !== true) {
      const dirty = (): void => markDirty(spec.id);
      contents.on("did-stop-loading", dirty);
      contents.on("did-navigate", dirty);
      contents.on("did-navigate-in-page", dirty);
      contents.on("did-frame-navigate", dirty);
      contents.on("dom-ready", dirty);
    }
    try {
      contents.debugger.attach("1.3");
      contents.debugger.on("message", (_event, method, params, sessionId) => {
        // 하위 타깃(iframe·워커)의 세션 이벤트는 콘솔이 다루지 않는다 — 페이지 세션의 것만 올린다.
        if (sessionId) return;
        // 시청 스크린캐스트 프레임은 화면 스트림으로만 쓴다 — Console 이벤트 릴레이로 base64 를 보내지 않는다.
        if (method === "Page.screencastFrame") { onScreencastFrame(spec.id, (params ?? {}) as Record<string, unknown>); return; }
        if (method === "Runtime.consoleAPICalled" && isPasswordConsoleDebuggerParams(params, passwordPrefix)) return;
        // CDP 가 대화상자에 답했다 — 쥐고 있던 콜백은 이미 쓰인 것이라 버린다.
        if (method === "Page.javascriptDialogClosed") releaseDialog(null);
        // OS 창이 하던 대로 키보드를 대화상자로 옮긴다 — 사람이 이 페이지에 초점을 두고 있었을 때만. Console 입력은 빼앗지 않는다.
        if (method === "Page.javascriptDialogOpening" && spec.pageDialogs === true && contents.isFocused()) deps.surface.focusPageDialog?.();
        push({ events: [{ viewId: spec.id, method, params: (params ?? {}) as Record<string, unknown> }] });
      });
      // 디버거가 떨어지면 대화상자에 답할 길이 없다 — 취소로 풀어 렌더러가 멈춘 채 남지 않게 한다.
      contents.debugger.on("detach", (_event, reason) => { log(`browser view debugger detached: ${reason}`); releaseDialog(false); drop(spec.id, true); });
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
    place(entry);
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
    const announce = (target: string, loaded = false): void => {
      if (announced || !live.has(id)) return;
      announced = true;
      push({ popups: [{ viewId: id, openerViewId: openerId, url: target, ...(background ? { background: true } : {}), ...(loaded ? { loaded: true } : {}), ...(windowPopup ? { windowPopup: true } : {}) }] });
      const bounds = live.get(id)?.lastBounds;
      if (bounds) reportSize(id, bounds);
    };
    let holding = guest !== undefined && !blank && !loadedHere;
    guest?.on("will-frame-navigate", (event) => {
      if (!holding || !event.isMainFrame) return;
      holding = false;
      event.preventDefault();
      void guest.loadURL("about:blank").catch(() => undefined);
      announce(event.url);
    });
    const contents = create(spec, guest) ?? guest ?? null;
    pendingPopups.set(id, setTimeout(() => {
      pendingPopups.delete(id);
      if (live.has(id)) { log("browser window was not adopted; closing it"); drop(id, true); }
    }, POPUP_ADOPT_MS));
    if (!guest && contents && loadedHere) {
      const contentType = postBody ? (postBody.boundary && !/boundary=/iu.test(postBody.contentType) ? `${postBody.contentType}; boundary=${postBody.boundary}` : postBody.contentType) : null;
      void contents.loadURL(url, { httpReferrer: details.referrer, ...(postBody ? { postData: postBody.data, extraHeaders: `Content-Type: ${contentType}\n` } : {}) }).catch(() => undefined);
    }
    if (blank) announce("about:blank");
    else if (loadedHere) announce(url, true);
    // 셸이 만든 뷰는 about:blank 에 서 있다 — 바로 알리면 Console 이 준비한 뒤 그 주소로 보낸다.
    else if (!guest) announce(url);
    // 첫 이동이 오지 않으면(붙잡지 못하면) 그 주소대로 둔 채 알린다 — 준비 스크립트가 첫 문서에 늦을 뿐 창은 산다.
    else setTimeout(() => { if (holding) { holding = false; announce(url); } }, 2_000);
    return contents as WebContents;
  };

  const drop = (id: string, report: boolean): void => {
    const pending = pendingPopups.get(id);
    if (pending !== undefined) { clearTimeout(pending); pendingPopups.delete(id); }
    const entry = live.get(id);
    if (!entry) return;
    disarmFrameSubscription(entry);
    // 뷰가 사라지면 스크린캐스트 상태도 함께 걷는다 — 디버거는 이어서 떨어지므로 중지 명령은 보내지 않는다.
    stopScreencast(id, { notify: false });
    stopStreamJpegFallback(id, { notify: false });
    live.delete(id);
    stopWatch(id);
    deps.onViewClosed?.(id);
    deps.passwords?.detachView(id);
    const shell = entry.parent;
    try { if (shell && !shell.isDestroyed()) shell.remove(entry.view); } catch { /* 창이 먼저 닫혔다. */ }
    try { if (entry.view.webContents.debugger.isAttached()) entry.view.webContents.debugger.detach(); } catch { /* 이미 떨어졌다. */ }
    try { entry.view.webContents.close(); } catch { /* 이미 죽은 렌더러. */ }
    if (report) push({ detached: [id] });
  };

  /**
   * 캡처 한 건을 줄에 세운다. 결과는 한 번만 올라가고, 시간 초과·중지·뷰 소멸 뒤에는 늦게 온 결과를 버린다. 한 건이
   * 멎어도 만료 타이머가 줄을 풀어 다음 캡처가 진행된다.
   */
  const enqueueCapture = (id: number, entry: LiveView, capture: ViewportCapture, compose: NonNullable<DesktopBrowserViewsDeps["composeCapture"]>): void => {
    if (capturesWaiting >= CAPTURE_QUEUE_LIMIT) { push({ results: [{ id, error: "browser_capture_busy" }] }); return; }
    const token = session;
    let expired = false;
    let settled = false;
    let release: (() => void) | null = null;
    const settle = (outcome: { result?: unknown; error?: string }): void => {
      if (settled) return;
      settled = true;
      // 중지나 다른 콘솔로의 이동 뒤에는 새 연결의 outbox 로 옛 명령의 답을 흘리지 않는다.
      if (session === token) push({ results: [{ id, ...outcome }] });
      markDirty(entry.spec.id);
    };
    const task = {
      expire: (): void => {
        if (expired) return;
        expired = true;
        clearTimeout(timer);
        settle({ error: "desktop_command_timeout" });
        release?.();
      },
    };
    const timer = setTimeout(task.expire, CAPTURE_TIMEOUT_MS);
    const alive = (): boolean => !expired && session === token && live.get(entry.spec.id) === entry && entry.attached && !entry.view.webContents.isDestroyed();
    captureTasks.add(task);
    capturesWaiting += 1;
    captureChain = captureChain.then(() => new Promise<void>((resolve) => {
      capturesWaiting -= 1;
      let done = false;
      release = () => { if (done) return; done = true; clearTimeout(timer); captureTasks.delete(task); resolve(); };
      if (expired) { release(); return; }
      if (!alive()) { settle({ error: "desktop_view_missing" }); release(); return; }
      captureWithoutEmulation(entry, capture, compose, alive)
        .then((result) => { if (alive()) settle({ result }); else if (!expired) settle({ error: "desktop_view_missing" }); }, (error: unknown) => { if (!expired) settle({ error: error instanceof Error ? error.message : "desktop_command_failed" }); })
        .finally(() => release?.());
    })).catch(() => undefined);
  };

  const run = (command: DesktopBrowserSnapshot["commands"][number]): void => {
    if (executed.has(command.id)) return;
    executed.add(command.id);
    // 기억은 유한하다 — 오래된 id 는 잊는다(콘솔은 결과를 받은 명령을 스냅샷에서 뺀다).
    if (executed.size > 10_000) for (const id of [...executed].slice(0, 5_000)) executed.delete(id);
    if (command.viewId === DESKTOP_BROWSER_SHELL_VIEW) {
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
    const capture = command.method === "Page.captureScreenshot" && deps.composeCapture ? viewportCapture(command.params) : null;
    if (capture && deps.composeCapture) { enqueueCapture(command.id, entry, capture, deps.composeCapture); return; }
    // 걸려 있는 사이 수명이 바뀌면(뷰가 닫혀 거부되는 것 포함) 이 답은 옛 프로세스의 것이다 — 명령 id 는 새 프로세스에서
    // 다시 세므로, 올리면 새 프로세스의 엉뚱한 명령을 풀어 버린다.
    const token = session;
    if (command.method === "Input.dispatchKeyEvent" && (command.params.type === "rawKeyDown" || command.params.type === "keyUp") && typeof command.params.code === "string") {
      entry.agentKeys.push({ type: command.params.type === "keyUp" ? "keyUp" : "keyDown", code: command.params.code, at: Date.now() });
      if (entry.agentKeys.length > 64) entry.agentKeys.splice(0, entry.agentKeys.length - 64);
    }
    entry.view.webContents.debugger.sendCommand(command.method, command.params)
      .then((result) => { if (session === token) push({ results: [{ id: command.id, result }] }); })
      .catch((error: unknown) => { if (session === token) push({ results: [{ id: command.id, error: error instanceof Error ? error.message : "desktop_command_failed" }] }); })
      .finally(() => { if (session === token) markDirty(command.viewId); });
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
    // 시청자가 고른 화질 — 시청 프레임 캡처에만 쓰고, 바뀌면 감시 중인 스크린캐스트를 새 프로필로 다시 건다.
    const nextCapture = snapshot.viewerCapture ?? "balanced";
    if (nextCapture !== viewerCapture) {
      viewerCapture = nextCapture;
      for (const id of [...screencasts.keys()]) startScreencast(id);
    }
    if (snapshot.shortcuts !== undefined) {
      registeredShortcuts = new Set(snapshot.shortcuts);
    }
    lastChrome = snapshot.chrome ?? null;
    deps.surface.apply(snapshot.surface ?? null, snapshot.chrome ?? null, origin);
    popupsAccepted = snapshot.popups === true;
    tabOpens = snapshot.tabOpens ? { full: new Set(snapshot.tabOpens.full) } : null;
    const wanted = new Set(snapshot.views.map((view) => view.id));
    for (const id of [...pendingPopups.keys()]) {
      if (!wanted.has(id)) continue;
      clearTimeout(pendingPopups.get(id)!);
      pendingPopups.delete(id);
    }
    for (const id of [...live.keys()]) if (!wanted.has(id) && !pendingPopups.has(id)) drop(id, false);
    for (const spec of snapshot.views) {
      const entry = live.get(spec.id);
      if (!entry) { create(spec); continue; }
      (entry as { spec: DesktopBrowserView }).spec = spec;
      place(entry);
      deps.passwords?.setVisible(spec.id, spec.visible, viewIsAgentTab(spec));
    }
    for (const command of snapshot.commands) run(command);
    reconcileWatched(new Set(snapshot.watchedViewIds ?? []));
  };

  const stream: DesktopEventStream = createDesktopEventStream<DesktopBrowserSnapshot>({
    snapshotPath: DESKTOP_BROWSER_PATH,
    eventsPath: DESKTOP_BROWSER_EVENTS_PATH,
    eventName: DESKTOP_BROWSER_EVENT,
    parseSnapshot: (value) => (isDesktopBrowserSnapshot(value) ? value : null),
    apply,
    maxFrameChars: MAX_DESKTOP_BROWSER_SSE_BUFFER_CHARS,
    normalizeOrigin: (value) => normalizeAnyConsoleOrigin(value, "desktop_browser_origin_invalid"),
    headers: authHeaders,
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
  });

  deps.bindRelay?.(() => scheduleFlush());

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
    refresh(): void { deps.surface.refresh(); for (const entry of live.values()) place(entry); },
    places(): void { for (const entry of live.values()) place(entry); },
    relaySurface(surface): void { outbox = { ...outbox, surface }; flush(); },
    attachShortcutSource,
    getViewForStream,
    setStreamJpegFallback,
  };

  function stop(): void {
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
    session += 1;
    for (const task of [...captureTasks]) task.expire();
    for (const id of [...live.keys()]) drop(id, false);
    deps.surface.dispose();
    executed.clear();
    generation = -1;
    epoch = null;
    lastChrome = null;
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
