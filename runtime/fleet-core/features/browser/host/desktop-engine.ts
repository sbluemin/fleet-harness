import crypto from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { DESKTOP_BROWSER_SHELL_VIEW, type DesktopBrowserChrome, type DesktopBrowserCommandsDelta, type DesktopBrowserHello, type DesktopBrowserPageDialog, type DesktopBrowserCommand, type DesktopBrowserRelay, type DesktopBrowserSnapshot, type DesktopBrowserSurface, type DesktopBrowserView, type ViewerCaptureQuality } from "@fleet-console/protocol/desktop";
import { CdpError, type CdpClient, type CdpEvent, type CdpListener } from "./cdp.js";

/**
 * Objective Browser 의 엔진 — 창을 든 Fleet Desktop 안의 실제 Chromium 뷰.
 *
 * `CdpClient` 얼굴을 하고 있어 BrowserService 는 전송을 모른다. 명령은 스냅샷(SSE)에 실려 셸로 내려가고, 응답과
 * 이벤트는 relay(POST)로 올라온다. 브라우저 수준의 명령(`Target.*`, `Browser.*`)은 셸에 CDP 브라우저 세션이 없으므로
 * 여기서 뷰 목록으로 풀어 낸다 — 탭 하나가 뷰 하나, 세션 id 가 곧 뷰 id 다.
 *
 * 뷰를 그리는 호스트는 이 Console 을 관리하는 Desktop 하나(`"manager"`)뿐이다. 원격 세션이나 다른 셸로 호스트를
 * 바꾸지 않으며, 이미 정해진 호스트를 다른 이름으로 갈아 끼우면 뷰를 닫지 않고 거절한다. 호스트가 아닌 셸의 relay 는
 * 무시된다.
 *
 * 호스트의 구독이 끊기면(창 종료·재시작) 유예 뒤 `closed` 가 풀리고 서비스는 탭을 정리한다. 그 사이 보기 전용 뷰어가
 * 보고 있는 뷰만 최신 JPEG 한 장을 보관한다.
 */

/** 뷰어 long-poll 이 끝난 뒤 다음 폴링이 이어질 때까지 캡처를 유지하는 시간. */
export const VIEWER_WATCH_LEASE_MS = 2_500;
/** 셸이 페이지 팝업을 새 뷰로 열었다 — opener 세션으로 오고, params 는 `{ targetId, url }` 이다. */
export const DESKTOP_BROWSER_POPUP_EVENT = "Fleet.popupOpened";

const ATTACH_TIMEOUT_MS = 10_000;
/** 셸의 구독이 끊긴 뒤 이만큼 안에 다시 붙으면 뷰와 탭을 그대로 잇는다 — 절전·루프백 순단은 창이 닫힌 것이 아니다. */
const RECONNECT_GRACE_MS = 5_000;
const COMMAND_TIMEOUT_MS = 60_000;
const COMMAND_TIMEOUT_SECONDS = COMMAND_TIMEOUT_MS / 1_000;
export const DESKTOP_COMMAND_TIMEOUT_MESSAGE =
  `desktop_command_timeout (${COMMAND_TIMEOUT_SECONDS}s limit). Split long waits or scripts into shorter steps under ${COMMAND_TIMEOUT_SECONDS}s.`;

interface Pending { readonly command: DesktopBrowserCommand; readonly resolve: (value: unknown) => void; readonly reject: (error: Error) => void; readonly timer: ReturnType<typeof setTimeout> }
interface ViewRecord { id: string; objectiveId: string; partition: string; profile: string | null; url: string; attached: boolean; active: boolean; agent: boolean; size: { width: number; height: number; scale: number } | null; frameSeq: number; dialog?: BrowserPageDialog | null; answering?: string | null }
export type BrowserSurfaceState = DesktopBrowserSurface;
/** 페이지가 띄운 alert·confirm. 답할 때까지 렌더러가 멈춰 있다. */
export type BrowserPageDialog = DesktopBrowserPageDialog;
const DIALOG_MESSAGE_MAX = 2000;

/**
 * 대화상자가 떠 있는 동안 페이지에 닿는 명령은 답이 오지 않는다 — 60초를 기다리는 대신 이 오류로 곧바로 끝낸다.
 * 에이전트에게 줄 안내 문장은 여기서 만들지 않는다. 다음 행동은 제어권이 정하고, 그것을 아는 쪽은 서비스다(`pageDialogNotice`).
 */
export class PageDialogOpenError extends CdpError {
  constructor(method: string, readonly dialog: BrowserPageDialog) { super(method, -32000, "page_dialog_open"); this.name = "PageDialogOpenError"; }
}

/** 보기 전용 뷰어가 받는 최신 JPEG 한 장. 이전 바이트는 슬롯을 덮을 때 버린다. */
export interface BrowserViewerFrame {
  readonly seq: number;
  readonly bytes: Buffer;
  readonly width: number;
  readonly height: number;
  /** CSS px 크기 — 원격 스트림·입력 좌표가 공유한다. 없으면 픽셀 크기와 같다. */
  readonly cssWidth: number;
  readonly cssHeight: number;
  readonly at: number;
}

export class ViewerFrameClosedError extends Error {
  readonly code = "tab_not_found";
  constructor() { super("tab_not_found"); this.name = "ViewerFrameClosedError"; }
}
export class ViewerFrameDisconnectedError extends Error {
  readonly code = "browser_unavailable";
  constructor() { super("browser_unavailable"); this.name = "ViewerFrameDisconnectedError"; }
}
export class ViewerFrameTimeoutError extends Error {
  readonly code = "frame_timeout";
  constructor() { super("frame_timeout"); this.name = "ViewerFrameTimeoutError"; }
}

interface FrameWaiter { readonly afterSeq: number; readonly resolve: (frame: BrowserViewerFrame) => void; readonly reject: (error: Error) => void; readonly timer: ReturnType<typeof setTimeout>; readonly detachAbort?: () => void }
interface WatchTicket { live: boolean; readonly remote: boolean }

/** 답이 가리킨 대화상자가 지금 열린 것이 아니거나 이미 답이 가는 중이다 — 다음 대화상자에 잘못 적용하지 않고 아무것도 보내지 않는다. */
function dialogAnswered(dialogId: string): string {
  return `The dialog ${JSON.stringify(dialogId)} is not the current open dialog or is already being answered, so nothing was sent. Check tabs_context for any open dialog and answer it only if you still mean to.`;
}

export interface DesktopEngineDeps {
  /** 스냅샷이 바뀌었다 — 호스트 셸에는 전체를, 다른 셸에는 빈 스냅샷을 보낸다. */
  readonly publish: (snapshot: DesktopBrowserSnapshot, host: string | null) => void;
  /**
   * 명령만 새로 걸렸거나(`commands.length > 0`) 결과·시간 초과·대화상자로 완료·취소(`commands.length === 0`)됐을 때.
   * 없으면 `publish` 로 전체 스냅샷을 보낸다.
   */
  readonly publishCommands?: (delta: DesktopBrowserCommandsDelta, host: string | null) => void;
  readonly log: (message: string) => void;
}

export class DesktopEngine implements CdpClient {
  private readonly views = new Map<string, ViewRecord>();
  /** 컨텍스트마다의 영속 프로필. Objective 은 컨텍스트를 하나씩 가지므로 파티션은 늘 Objective 마다 다르고,
   *  같은 프로필을 고른 Objective 들만 셸에서 같은 디스크 세션을 나눠 쓴다. */
  private readonly contextProfiles = new Map<string, string | null>();
  private readonly pending = new Map<number, Pending>();
  private readonly attachWaiters = new Map<string, { resolve: () => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private readonly listeners = new Set<CdpListener>();
  private readonly subscribers = new Map<string, number>();
  private readonly recordSubscribers = new Map<string, number>();
  private hostRecordCapDuringGrace = false;
  private readonly identities = new Map<string, DesktopBrowserHello>();
  private readonly frames = new Map<string, BrowserViewerFrame>();
  private readonly frameWaiters = new Map<string, Set<FrameWaiter>>();
  private readonly streamListeners = new Map<string, Set<{ readonly onFrame: (frame: BrowserViewerFrame) => void; readonly onClosed?: () => void }>>();
  private readonly watchTickets = new Map<string, Set<WatchTicket>>();
  private readonly watchLeases = new Map<string, { readonly timer: ReturnType<typeof setTimeout>; readonly remote: boolean }>();
  private readonly watched = new Set<string>();
  private readonly remoteWatched = new Set<string>();
  /** 시청자가 고른 스트리밍 화질 — 시청 프레임 캡처에만 쓰인다(로컬 표시·에이전트 스크린샷과 무관). */
  private viewerCapture: ViewerCaptureQuality = "balanced";
  private surface: BrowserSurfaceState | null = null;
  private chrome: DesktopBrowserChrome | null = null;
  private readonly surfaceListeners = new Set<() => void>();

  surfaceState(): BrowserSurfaceState | null { return this.surface; }
  onSurface(listener: () => void): () => void { this.surfaceListeners.add(listener); return () => { this.surfaceListeners.delete(listener); }; }

  /** 표면(칸 또는 독립 창)은 브라우저당 하나다. 셸이 이 스냅샷의 표면을 그리고, 닫히면(사람이 창을 닫으면) `closed` 로 알려 온다. */
  openSurface(browserId: string, mode: "pane" | "window"): BrowserSurfaceState {
    if (!this.connected) throw new Error("desktop_browser_disconnected");
    if (this.surface) {
      if (this.surface.browserId !== browserId) throw new Error("browser_surface_busy");
      return this.surface;
    }
    this.surface = { id: `surface-${crypto.randomUUID()}`, browserId, mode };
    this.surfaceChanged();
    return this.surface;
  }

  /** 열린 표면을 다시 부른다(독립 창을 앞으로). */
  focusSurface(id: string): void {
    if (!this.surface || this.surface.id !== id) return;
    this.surface = { ...this.surface, focusRequest: (this.surface.focusRequest ?? 0) + 1 };
    this.surfaceChanged();
  }

  setSurfaceMode(id: string, mode: "pane" | "window"): void {
    if (!this.surface || this.surface.id !== id || this.surface.mode === mode) return;
    this.surface = { ...this.surface, mode };
    this.surfaceChanged();
  }

  closeSurface(id: string): void {
    if (this.surface?.id !== id) return;
    this.surface = null;
    this.surfaceChanged();
  }

  private surfaceChanged(): void {
    this.publish();
    for (const listener of this.surfaceListeners) listener();
  }
  private tabOpenFull: readonly string[] = [];
  private nextCommandId = 1;
  private dialogSerial = 0;
  private generation = 0;
  /** 이 프로세스의 수명 표 — generation·명령 id 가 0 부터 다시 시작했음을 셸이 알아보게 한다. */
  private readonly epoch = crypto.randomUUID();
  private host: string | null = null;
  private graceTimer: ReturnType<typeof setTimeout> | null = null;
  private closedResolve: (() => void) | null = null;
  private closedPromise: Promise<void>;

  constructor(private readonly deps: DesktopEngineDeps) {
    this.closedPromise = new Promise((resolve) => { this.closedResolve = resolve; });
  }

  /** 지금 열려 있는 수명이 끝날 때 풀린다. 호스트 셸이 다시 붙으면 새 수명이 시작된다. */
  get closed(): Promise<void> { return this.closedPromise; }

  /** 호스트 셸이 스냅샷을 구독 중인가 — 그래야 뷰를 띄울 창이 있다. */
  get connected(): boolean { return this.host !== null && ((this.subscribers.get(this.host) ?? 0) > 0 || this.graceTimer !== null); }

  /** 현재 호스트 셸이 `Fleet.browserRecord` 를 지원하는가. 재연결 유예 동안은 직전 호스트의 능력을 유지한다. */
  get supportsRecord(): boolean {
    if (this.host === null) return false;
    return (this.recordSubscribers.get(this.host) ?? 0) > 0 || (this.graceTimer !== null && this.hostRecordCapDuringGrace);
  }

  /** 지금 뷰를 그리는 셸. 서버는 관리 Desktop 하나만 `"manager"` 로 넣는다. */
  get currentHost(): string | null { return this.host; }

  /** 호스트가 알려 준 실행 위치. 끊긴 뒤에도 마지막 hello 를 남긴다. */
  executionHello(): { readonly hostLabel?: string; readonly platform?: DesktopBrowserHello["platform"]; readonly accessPath?: DesktopBrowserHello["accessPath"] } | null {
    const hello = this.host ? this.identities.get(this.host) : undefined;
    if (!hello) return null;
    return { hostLabel: hello.hostLabel, platform: hello.platform, accessPath: hello.accessPath };
  }

  hasSubscriber(owner: string): boolean { return (this.subscribers.get(owner) ?? 0) > 0; }

  /**
   * 뷰를 그릴 셸을 정한다. 바뀌면 옛 창에 살던 뷰는 모두 닫힌다 — 다른 기계의 창으로 옮길 수 없기 때문이다.
   * 서비스는 `closed` 로 그 사실을 듣고 탭을 정리한다.
   */
  setHost(next: string | null): boolean {
    if (next === this.host) return false;
    // 제어권·원격 세션은 이미 붙은 호스트를 갈아 끼우지 못한다. 뷰는 그 창에 남는다.
    if (this.host !== null && next !== null) return false;
    const previous = this.host;
    if (this.graceTimer) { clearTimeout(this.graceTimer); this.graceTimer = null; }
    this.hostRecordCapDuringGrace = false;
    this.host = next;
    this.deps.log(`browser view host ${previous ?? "none"} → ${next ?? "none"}`);
    // 옛 호스트의 세션은 끝난다 — 뷰·명령이 없어도 서비스의 엔진 바인딩은 옛 셸을 가리키고 있으므로 닫아 다시 집게 한다.
    if (previous !== null) { void this.close(); return true; }
    if (next !== null && this.hasSubscriber(next) && this.closedResolve === null) this.closedPromise = new Promise((resolve) => { this.closedResolve = resolve; });
    this.publish();
    return true;
  }

  /** 셸의 SSE 구독 하나가 열리고 닫힐 때. 호스트의 마지막 구독이 닫히면 유예 뒤 엔진도 닫힌다. */
  subscriberOpened(owner: string, capabilities?: { readonly record?: boolean }): void {
    this.subscribers.set(owner, (this.subscribers.get(owner) ?? 0) + 1);
    if (capabilities?.record) this.recordSubscribers.set(owner, (this.recordSubscribers.get(owner) ?? 0) + 1);
    if (owner !== this.host) return;
    if (this.graceTimer) { clearTimeout(this.graceTimer); this.graceTimer = null; this.hostRecordCapDuringGrace = false; }
    if (this.closedResolve === null) this.closedPromise = new Promise((resolve) => { this.closedResolve = resolve; });
  }
  subscriberClosed(owner: string, capabilities?: { readonly record?: boolean }): void {
    const hadRecord = (this.recordSubscribers.get(owner) ?? 0) > 0;
    const remaining = Math.max(0, (this.subscribers.get(owner) ?? 0) - 1);
    if (remaining === 0) this.subscribers.delete(owner); else this.subscribers.set(owner, remaining);
    if (capabilities?.record) {
      const remainingRecord = Math.max(0, (this.recordSubscribers.get(owner) ?? 0) - 1);
      if (remainingRecord === 0) this.recordSubscribers.delete(owner); else this.recordSubscribers.set(owner, remainingRecord);
    }
    if (owner !== this.host || remaining > 0 || this.graceTimer) return;
    // 셸의 스트림은 끊기면 1초 뒤 다시 붙는다 — 그 사이를 닫힘으로 읽으면 열린 페이지가 전부 사라진다.
    this.hostRecordCapDuringGrace = hadRecord;
    this.graceTimer = setTimeout(() => { this.graceTimer = null; this.hostRecordCapDuringGrace = false; if (!this.hasSubscriber(owner) && this.host === owner) void this.close(); }, RECONNECT_GRACE_MS);
    // 종료하며 끊긴 스트림은 다시 붙지 않는다. 이 유예가 프로세스를 붙들면 Desktop 종료가 그만큼 늦어진다.
    this.graceTimer.unref();
  }

  snapshot(): DesktopBrowserSnapshot {
    const views: DesktopBrowserView[] = [...this.views.values()].map((view) => {
      // `visible` 은 표면 presentation — 표시 탭이고 그 브라우저의 표면이 열려 있을 때. 자리와 크기는 셸이 정한다.
      const visible = view.active && this.surface?.browserId === view.objectiveId;
      return { id: view.id, objectiveId: view.objectiveId, partition: view.partition, profile: view.profile, visible, url: view.url, pageDialogs: true, ...(view.agent ? { agent: true } : {}) };
    });
    return {
      generation: this.generation,
      epoch: this.epoch,
      views,
      commands: [...this.pending.values()].map((entry) => entry.command),
      surface: this.surface,
      chrome: this.surface ? this.chrome : null,
      watchedViewIds: [...this.watched],
      remoteWatchedViewIds: [...this.remoteWatched],
      ...(this.watched.size > 0 ? { viewerCapture: this.viewerCapture } : {}),
      // 페이지 팝업을 opener 와 이어진 새 탭으로 받는다 — 이 표시가 없는 옛 Console 에서는 셸이 팝업을 같은 뷰에서 연다.
      popups: true,
      // 탭형 열기(_blank·기능 없는 window.open·수정키 클릭·form POST)도 새 탭으로 받는다. full 은 더 받지 못하는 뷰.
      tabOpens: { full: this.tabOpenFull },
    };
  }

  /**
   * 새 탭을 더 받지 못하는 뷰(스페이스·전체 상한)를 셸에 알린다 — 셸이 탭형 열기를 받을지 같은 뷰에서 열지 동기로 정하는 근거다.
   * 달라졌을 때만 스냅샷을 다시 낸다.
   */
  setTabOpenFull(viewIds: readonly string[]): void {
    const next = [...viewIds].sort();
    if (next.length === this.tabOpenFull.length && next.every((id, index) => id === this.tabOpenFull[index])) return;
    this.tabOpenFull = next;
    this.publish();
  }

  /** 크롬이 그릴 브라우저 상태. 표면이 닫혀 있으면 스냅샷에 싣지 않는다. */
  setChrome(chrome: DesktopBrowserChrome | null): void {
    // 콘솔 오류 수처럼 셸에 싣지 않는 값만 바뀌기도 한다. 포인터의 seq 등 투영 전체가 같을 때만 건너뛴다.
    if (this.surface && isDeepStrictEqual(this.chrome, chrome)) return;
    this.chrome = chrome;
    if (this.surface) this.publish();
  }

  /** 호스트가 아닌 셸이 받는 스냅샷 — 그 창에는 아무 뷰도 없다. */
  emptySnapshot(): DesktopBrowserSnapshot { return { generation: this.generation, epoch: this.epoch, views: [], commands: [] }; }

  /** 그 브라우저의 어느 탭도 띄우지 않는다 — 사람이 탭이 없는 스페이스를 화면에 띄웠을 때. */
  deactivate(objectiveId: string): void {
    let changed = false;
    for (const view of this.views.values()) if (view.objectiveId === objectiveId && view.active) { view.active = false; changed = true; }
    if (changed) this.publish();
  }

  /** 셸이 알려 준 **그 뷰**의 실제 크기 — 다른 탭 pane 과 섞지 않는다. */
  viewSize(viewId: string): { width: number; height: number; scale: number } | null { return this.views.get(viewId)?.size ?? null; }
  viewOwner(viewId: string): string | null { return this.views.get(viewId)?.objectiveId ?? null; }
  /** 그 뷰에 떠서 답을 기다리는 대화상자. */
  viewDialog(viewId: string): BrowserPageDialog | null { return this.views.get(viewId)?.dialog ?? null; }
  /** 그 뷰를 원격·로컬 뷰어가 현재 시청 중인지 확인한다. */
  isWatched(viewId: string): boolean { return this.watched.has(viewId); }
  viewObjective(viewId: string): string | null { return this.viewOwner(viewId); }

  /** 셸이 되돌려 보낸 것들. 호스트가 아닌 셸의 것은 자기소개만 받고 나머지는 무시한다 — 그 창에는 뷰가 없다. */
  relay(owner: string, body: DesktopBrowserRelay): void {
    if (body.hello) this.identities.set(owner, body.hello);
    if (owner !== this.host) return;
    if (body.surface && body.surface.id === this.surface?.id && body.surface.status === "closed") this.closeSurface(body.surface.id);
    let viewsChanged = false;
    // 팝업은 셸이 이미 만든 뷰다(opener 관계는 셸 쪽 Chromium 에만 있다). opener 의 자리를 이어받아 등록하고, 탭으로 받는 일은
    // opener 세션의 이벤트로 서비스에 넘긴다. opener 를 모르면 등록하지 않는다 — 셸은 받아 주지 않은 팝업을 스스로 닫는다.
    for (const popup of body.popups ?? []) {
      const opener = this.views.get(popup.openerViewId);
      if (!opener || this.views.has(popup.viewId)) continue;
      viewsChanged = true;
      this.views.set(popup.viewId, { id: popup.viewId, objectiveId: opener.objectiveId, partition: opener.partition, profile: opener.profile, url: "about:blank", attached: true, active: false, agent: opener.agent, size: null, frameSeq: 0 });
      this.emit({ method: DESKTOP_BROWSER_POPUP_EVENT, params: { targetId: popup.viewId, url: popup.url, ...(popup.background ? { background: true } : {}), ...(popup.loaded ? { loaded: true } : {}), ...(popup.windowPopup ? { windowPopup: true } : {}) }, sessionId: opener.id });
    }
    for (const id of body.attached ?? []) {
      const view = this.views.get(id);
      if (!view) continue;
      view.attached = true;
      const waiter = this.attachWaiters.get(id);
      if (waiter) { clearTimeout(waiter.timer); this.attachWaiters.delete(id); waiter.resolve(); }
    }
    for (const id of body.detached ?? []) {
      if (!this.views.has(id)) continue;
      viewsChanged = true;
      // 셸이 뷰를 잃었다(디버거 부착 실패·렌더러 사망) — 부착을 기다리던 탭 생성도 지금 실패한다.
      this.dropView(id);
      this.emit({ method: "Target.detachedFromTarget", params: { sessionId: id, targetId: id }, sessionId: id });
    }
    for (const size of body.sizes ?? []) {
      const view = this.views.get(size.viewId);
      if (!view || size.width < 1 || size.height < 1) continue;
      view.size = { width: size.width, height: size.height, scale: size.scale > 0 ? size.scale : 1 };
      this.emit({ method: "Fleet.viewResized", params: { width: view.size.width, height: view.size.height, scale: view.size.scale }, sessionId: size.viewId });
    }
    let removedResults = 0;
    for (const entry of body.results ?? []) {
      const waiting = this.pending.get(entry.id);
      if (!waiting) continue;
      this.pending.delete(entry.id);
      removedResults += 1;
      clearTimeout(waiting.timer);
      if (entry.error !== undefined) {
        const message = entry.error === "desktop_command_timeout" ? DESKTOP_COMMAND_TIMEOUT_MESSAGE : entry.error;
        waiting.reject(new CdpError(waiting.command.method, -32000, message));
      } else waiting.resolve(entry.result ?? {});
    }
    for (const event of body.events ?? []) {
      const view = this.views.get(event.viewId);
      if (!view) continue;
      // beforeunload 는 셸이 곧바로 결정하므로, 답을 기다리는 대화상자는 alert·confirm·prompt 다.
      if (event.method === "Page.javascriptDialogOpening" && (event.params.type === "alert" || event.params.type === "confirm" || event.params.type === "prompt")) {
        const message = String(event.params.message ?? "");
        const rawDefaultPrompt = event.params.type === "prompt" && typeof event.params.defaultPrompt === "string"
          ? event.params.defaultPrompt
          : undefined;
        const defaultPrompt = rawDefaultPrompt !== undefined
          ? (rawDefaultPrompt.length > DIALOG_MESSAGE_MAX ? `${rawDefaultPrompt.slice(0, DIALOG_MESSAGE_MAX - 1)}…` : rawDefaultPrompt)
          : undefined;
        // 띄운 프레임을 알 수 없으면 탭으로 돌아가지 않고 불투명 출처로 둔다 — 탭의 이름을 빌려 줄 수는 없다.
        const origin = ((): string => { try { const value = new URL(String(event.params.url ?? "")).origin; return value.length <= 512 ? value : "null"; } catch { return "null"; } })();
        view.dialog = {
          id: `dialog-${++this.dialogSerial}`,
          type: event.params.type,
          message: message.length > DIALOG_MESSAGE_MAX ? `${message.slice(0, DIALOG_MESSAGE_MAX - 1)}…` : message,
          ...(defaultPrompt !== undefined ? { defaultPrompt } : {}),
          origin,
        };
        view.answering = null;
        const opened = view.dialog;
        if (this.failPendingFor(view.id, (method) => new PageDialogOpenError(method, opened)) > 0) this.publishCommandDelta([]);
      } else if (event.method === "Page.javascriptDialogClosed" || (event.method === "Page.frameNavigated" && !(event.params.frame as { parentId?: unknown } | undefined)?.parentId)) { view.dialog = null; view.answering = null; }
      this.emit({ method: event.method, params: event.params, sessionId: event.viewId });
    }
    if ((body.attached?.length ?? 0) > 0 || viewsChanged) this.publish();
    else if (removedResults > 0) this.publishCommandDelta([]);
  }

  // ---------- CdpClient ----------

  async send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
    if (!this.connected) throw new CdpError("desktop", -32000, "desktop_browser_disconnected");
    switch (method) {
      case "Browser.getVersion": {
        const identity = (this.host ? this.identities.get(this.host) : undefined) ?? { product: "Chrome/0", userAgent: "" };
        return { product: identity.product, userAgent: identity.userAgent, protocolVersion: "1.3" } as T;
      }
      case "Target.createBrowserContext": {
        // `fleetProfile` 은 Fleet 의 확장 인자다 — 이 컨텍스트의 뷰가 어느 영속 프로필에 살지.
        const contextId = `fleet-browser-${crypto.randomUUID().slice(0, 8)}`;
        this.contextProfiles.set(contextId, typeof params.fleetProfile === "string" ? params.fleetProfile : null);
        return { browserContextId: contextId } as T;
      }
      case "Target.disposeBrowserContext": {
        const partition = String(params.browserContextId ?? "");
        // 전역 브라우저 컨텍스트를 거두면 모든 스페이스의 뷰가 함께 닫힌다.
        // 스페이스 하나를 닫을 때는 Target.closeTarget 만 쓰며, 디스크의 프로필도 지워지지 않는다.
        for (const view of [...this.views.values()]) if (view.partition === partition) this.dropView(view.id);
        this.contextProfiles.delete(partition);
        this.publish();
        return {} as T;
      }
      case "Target.createTarget": return { targetId: await this.createView(String(params.browserContextId ?? "default"), String(params.url ?? "about:blank")) } as T;
      case "Target.attachToTarget": {
        const targetId = String(params.targetId ?? "");
        if (!this.views.has(targetId)) throw new CdpError(method, -32000, "desktop_view_missing");
        return { sessionId: targetId } as T;
      }
      case "Target.closeTarget": { this.dropView(String(params.targetId ?? "")); this.publish(); return { success: true } as T; }
      case "Target.activateTarget": {
        const target = this.views.get(String(params.targetId ?? ""));
        if (!target) return {} as T;
        let changed = false;
        for (const view of this.views.values()) {
          if (view.objectiveId !== target.objectiveId) continue;
          const active = view === target;
          if (view.active === active) continue;
          view.active = active;
          changed = true;
        }
        if (changed) this.publish();
        return {} as T;
      }
      case "Browser.getWindowForTarget": {
        const view = this.views.get(String(params.targetId ?? ""));
        const size = view?.size && view.size.width >= 1 && view.size.height >= 1 ? view.size : { width: 0, height: 0 };
        return { windowId: 1, bounds: { left: 0, top: 0, width: size.width, height: size.height, windowState: "normal" } } as T;
      }
      case "Browser.setWindowBounds": return {} as T;
      default: break;
    }
    // 셸 자신에게 묻는 명령 — 뷰가 없어도 창을 든 기계가 답한다(이 기계의 Chrome 프로필·쿠키 가져오기).
    if (method.startsWith("Fleet.")) return this.dispatch<T>(DESKTOP_BROWSER_SHELL_VIEW, method, params);
    if (!sessionId || !this.views.has(sessionId)) throw new CdpError(method, -32601, "desktop_engine_unsupported");
    const view = this.views.get(sessionId)!;
    if (method === "Page.handleJavaScriptDialog") {
      // 답은 지금 열린 그 대화상자에 한 번만 간다 — 먼저 간 답으로 닫힌 뒤 열린 다음 대화상자를 늦은 답이 건드리지 않게.
      const { dialogId, ...answer } = params;
      if (!view.dialog || view.dialog.id !== dialogId || view.answering === view.dialog.id) throw new CdpError(method, -32000, dialogAnswered(String(dialogId ?? "")));
      const answering = view.dialog.id;
      view.answering = answering;
      // 답이 실패하면 그 대화상자에 다시 답할 수 있게 표시를 푼다.
      return this.dispatch<T>(sessionId, method, answer).catch((error: unknown) => { if (view.answering === answering) view.answering = null; throw error; });
    }
    if (view.dialog) throw new PageDialogOpenError(method, view.dialog);
    // 뷰 세션에는 브라우저 컨텍스트가 없다 — 컨텍스트를 짚는 인자는 뷰 자신을 뜻하므로 뗀다.
    const { browserContextId: _context, ...rest } = params;
    return this.dispatch<T>(sessionId, method, rest);
  }

  on(listener: CdpListener): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }

  /**
   * 브라우저 세션을 닫는다 — 뷰·자리·기다리던 명령을 전부 거둔다. 셸의 구독(전송)은 건드리지 않는다: 서비스가 유휴로
   * 엔진을 내렸다가 다시 올릴 때 그 스트림은 그대로 열려 있으므로, 여기서 끊긴 것으로 세면 다시는 붙지 못한다.
   */
  async close(): Promise<void> {
    if (this.surface) this.closeSurface(this.surface.id);
    if (this.graceTimer) { clearTimeout(this.graceTimer); this.graceTimer = null; }
    this.hostRecordCapDuringGrace = false;
    for (const viewId of [...this.frameWaiters.keys()]) this.failFrameWaiters(viewId, new ViewerFrameDisconnectedError());
    for (const viewId of [...this.streamListeners.keys()]) this.closeStream(viewId);
    this.frames.clear();
    for (const viewId of [...this.watchTickets.keys()]) this.clearWatch(viewId);
    for (const view of [...this.views.keys()]) this.dropView(view);
    this.contextProfiles.clear();
    for (const entry of this.pending.values()) { clearTimeout(entry.timer); entry.reject(new CdpError("desktop", -32000, "desktop_browser_disconnected")); }
    this.pending.clear();
    this.publish();
    const resolve = this.closedResolve;
    this.closedResolve = null;
    // 호스트의 구독이 살아 있으면 다음 세션을 위해 새 수명을 건다 — 서비스는 엔진을 다시 집을 때 이 약속을 새로 기다린다.
    if (this.host !== null && this.hasSubscriber(this.host)) this.closedPromise = new Promise((next) => { this.closedResolve = next; });
    resolve?.();
  }

  // ---------- 보기 전용 프레임 ----------

  /** 이 뷰를 보는 시청 티켓 하나. 돌려준 함수는 그 시청이 끝날 때 한 번 부른다. */
  acquireWatch(viewId: string, options: { readonly quality?: ViewerCaptureQuality | null; readonly remote?: boolean } = {}): (lease: boolean) => void {
    const ticket: WatchTicket = { live: true, remote: options.remote !== false };
    let tickets = this.watchTickets.get(viewId);
    if (!tickets) { tickets = new Set(); this.watchTickets.set(viewId, tickets); }
    tickets.add(ticket);
    this.cancelLease(viewId);
    this.syncWatched(viewId, options.quality);
    return (lease) => {
      if (!ticket.live) return;
      ticket.live = false;
      tickets!.delete(ticket);
      if ([...tickets!].some((entry) => entry.live)) {
        this.syncWatched(viewId);
        return;
      }
      if (lease) this.startLease(viewId, ticket.remote);
      else this.clearWatch(viewId);
    };
  }

  /** 그 뷰의 시청을 모두 즉시 끊고 쌓인 프레임을 비운다(뷰·엔진 종료 및 마지막 티켓 중단용). */
  clearWatch(viewId: string): void {
    const tickets = this.watchTickets.get(viewId);
    if (tickets) for (const ticket of tickets) ticket.live = false;
    this.watchTickets.delete(viewId);
    this.cancelLease(viewId);
    this.frames.delete(viewId);
    this.syncWatched(viewId);
  }

  /** 떠나는 뷰어가 남긴 유예 리스만 거둔다. 다른 뷰어의 열린 long-poll 티켓은 건드리지 않는다. */
  releaseWatchLease(viewId: string): void {
    this.cancelLease(viewId);
    if ((this.watchTickets.get(viewId)?.size ?? 0) === 0) {
      this.watchTickets.delete(viewId);
      this.frames.delete(viewId);
    }
    this.syncWatched(viewId);
  }

  /** 최신 한 장으로 덮고, 더 새 장을 기다리던 폴링·스트림 구독자를 깨운다. 없는 뷰면 null. */
  ingestFrame(viewId: string, bytes: Buffer, width: number, height: number, cssWidth?: number, cssHeight?: number): BrowserViewerFrame | null {
    const view = this.views.get(viewId);
    if (!view) return null;
    const safeInt = (value: number | undefined, fallback: number): number => {
      if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
      const rounded = Math.round(value);
      return rounded >= 1 && rounded <= 10000 ? rounded : fallback;
    };
    const frame: BrowserViewerFrame = {
      seq: ++view.frameSeq,
      bytes,
      width,
      height,
      cssWidth: safeInt(cssWidth, width),
      cssHeight: safeInt(cssHeight, height),
      at: Date.now(),
    };
    this.frames.set(viewId, frame);
    const waiters = this.frameWaiters.get(viewId);
    if (waiters) {
      for (const waiter of [...waiters]) {
        if (frame.seq <= waiter.afterSeq) continue;
        waiters.delete(waiter);
        clearTimeout(waiter.timer);
        waiter.detachAbort?.();
        waiter.resolve(frame);
      }
      if (waiters.size === 0) this.frameWaiters.delete(viewId);
    }
    const streams = this.streamListeners.get(viewId);
    if (streams) {
      for (const entry of [...streams]) {
        try { entry.onFrame(frame); } catch { /* 구독자 오류는 엔진에 번지지 않는다 */ }
      }
    }
    return frame;
  }

  frameIfNewer(viewId: string, afterSeq: number): BrowserViewerFrame | null {
    const frame = this.frames.get(viewId);
    return frame && frame.seq > afterSeq ? frame : null;
  }

  waitForFrame(viewId: string, afterSeq: number, waitMs: number, signal?: AbortSignal): Promise<BrowserViewerFrame> {
    if (!this.connected) return Promise.reject(new ViewerFrameDisconnectedError());
    if (!this.views.has(viewId)) return Promise.reject(new ViewerFrameClosedError());
    const ready = this.frameIfNewer(viewId, afterSeq);
    if (ready) return Promise.resolve(ready);
    if (signal?.aborted) return Promise.reject(new ViewerFrameTimeoutError());
    return new Promise((resolve, reject) => {
      let waiter: FrameWaiter;
      const onAbort = () => { this.forgetWaiter(viewId, waiter); reject(new ViewerFrameTimeoutError()); };
      const detachAbort = signal ? () => signal.removeEventListener("abort", onAbort) : undefined;
      waiter = { afterSeq, resolve, reject, timer: setTimeout(() => {
        this.forgetWaiter(viewId, waiter);
        reject(new ViewerFrameTimeoutError());
      }, Math.max(0, waitMs)), detachAbort };
      let waiters = this.frameWaiters.get(viewId);
      if (!waiters) { waiters = new Set(); this.frameWaiters.set(viewId, waiters); }
      waiters.add(waiter);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  /**
   * 저지연 바이너리 스트림 구독 — 새 프레임마다 `onFrame` 을 끊김 없이 부른다.
   * watch ticket 유지는 호출자가 `acquireWatch` 로 맡는다. 뷰가 닫히면 `onClosed` 를 한 번 부른다.
   */
  subscribeStream(viewId: string, onFrame: (frame: BrowserViewerFrame) => void, onClosed?: () => void): () => void {
    let set = this.streamListeners.get(viewId);
    if (!set) { set = new Set(); this.streamListeners.set(viewId, set); }
    const entry = { onFrame, onClosed };
    set.add(entry);
    return () => {
      const current = this.streamListeners.get(viewId);
      current?.delete(entry);
      if (current && current.size === 0) this.streamListeners.delete(viewId);
    };
  }

  private closeStream(viewId: string): void {
    const set = this.streamListeners.get(viewId);
    if (!set) return;
    this.streamListeners.delete(viewId);
    for (const entry of set) {
      try { entry.onClosed?.(); } catch { /* 구독자 오류는 엔진에 번지지 않는다 */ }
    }
  }

  // ---------- 내부 ----------

  private syncWatched(viewId: string, quality?: ViewerCaptureQuality | null): void {
    // 화질과 시청 대상을 한 스냅샷에 싣는다. 이미 시청 중인 뷰의 화질만 바뀐 경우도 알린다.
    const qualityChanged = quality != null && quality !== this.viewerCapture;
    if (qualityChanged) this.viewerCapture = quality;
    const tickets = this.watchTickets.get(viewId);
    const lease = this.watchLeases.get(viewId);
    const active = (tickets?.size ?? 0) > 0 || lease !== undefined;
    const remoteActive = (tickets ? [...tickets].some((entry) => entry.live && entry.remote) : false) || lease?.remote === true;
    const had = this.watched.has(viewId);
    const hadRemote = this.remoteWatched.has(viewId);
    if (active) this.watched.add(viewId);
    else {
      this.watched.delete(viewId);
      if (!tickets?.size) this.frames.delete(viewId);
    }
    if (remoteActive) this.remoteWatched.add(viewId);
    else this.remoteWatched.delete(viewId);
    if (qualityChanged || active !== had || remoteActive !== hadRemote) this.publish();
  }

  private startLease(viewId: string, remote: boolean): void {
    this.cancelLease(viewId);
    const timer = setTimeout(() => {
      this.watchLeases.delete(viewId);
      if ((this.watchTickets.get(viewId)?.size ?? 0) === 0) {
        this.watchTickets.delete(viewId);
        this.syncWatched(viewId);
      }
    }, VIEWER_WATCH_LEASE_MS);
    this.watchLeases.set(viewId, { timer, remote });
    this.syncWatched(viewId);
  }

  private cancelLease(viewId: string): void {
    const lease = this.watchLeases.get(viewId);
    if (!lease) return;
    clearTimeout(lease.timer);
    this.watchLeases.delete(viewId);
  }

  private forgetWaiter(viewId: string, waiter: FrameWaiter): void {
    clearTimeout(waiter.timer);
    waiter.detachAbort?.();
    const waiters = this.frameWaiters.get(viewId);
    waiters?.delete(waiter);
    if (waiters?.size === 0) this.frameWaiters.delete(viewId);
  }

  private failFrameWaiters(viewId: string, error: Error): void {
    const waiters = this.frameWaiters.get(viewId);
    if (!waiters) return;
    this.frameWaiters.delete(viewId);
    for (const waiter of waiters) { clearTimeout(waiter.timer); waiter.detachAbort?.(); waiter.reject(error); }
  }

  private async createView(partition: string, url: string): Promise<string> {
    const id = `view-${crypto.randomUUID().slice(0, 8)}`;
    this.views.set(id, { id, objectiveId: "", partition, profile: this.contextProfiles.get(partition) ?? null, url, attached: false, active: false, agent: false, size: null, frameSeq: 0 });
    // 서비스가 전역 브라우저 id 를 bindView 로 붙인다. 모든 스페이스는 같은 컨텍스트를 쓴다.
    const attached = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { this.attachWaiters.delete(id); reject(new CdpError("Target.createTarget", -32000, "desktop_view_attach_timeout")); this.dropView(id); this.publish(); }, ATTACH_TIMEOUT_MS);
      this.attachWaiters.set(id, { resolve, reject, timer });
    });
    this.publish();
    await attached;
    return id;
  }

  /** 서비스가 뷰를 어느 Objective 에 묶는지 알려 준다 — 자리(placement)는 Objective 단위로 오기 때문이다. */
  bindView(viewId: string, objectiveId: string, agent = false): void {
    const view = this.views.get(viewId);
    if (!view) return;
    view.objectiveId = objectiveId;
    view.agent = agent;
    this.publish();
  }

  private dropView(id: string): void {
    if (!this.views.delete(id)) return;
    this.failFrameWaiters(id, new ViewerFrameClosedError());
    this.closeStream(id);
    this.frames.delete(id);
    this.clearWatch(id);
    // 부착을 기다리던 탭 생성도 여기서 끝난다 — 답 없이 남겨 두면 그 HTTP 요청이 영영 매달린다.
    const waiter = this.attachWaiters.get(id);
    if (waiter) { clearTimeout(waiter.timer); this.attachWaiters.delete(id); waiter.reject(new CdpError("Target.createTarget", -32000, "desktop_view_closed")); }
    this.failPendingFor(id, "desktop_view_closed");
  }

  private failPendingFor(viewId: string, reason: string | ((method: string) => Error)): number {
    let failed = 0;
    for (const [commandId, entry] of this.pending) {
      if (entry.command.viewId !== viewId) continue;
      this.pending.delete(commandId);
      failed += 1;
      clearTimeout(entry.timer);
      entry.reject(typeof reason === "string" ? new CdpError(entry.command.method, -32000, reason) : reason(entry.command.method));
    }
    return failed;
  }

  private dispatch<T>(viewId: string, method: string, params: Record<string, unknown>): Promise<T> {
    const { command, waiting } = this.enqueueCommand<T>(viewId, method, params);
    this.publishCommandDelta([command]);
    return waiting;
  }

  /**
   * 여러 CDP 명령을 **한 델타에 실어** 보낸다 — 원격 입력 배치가 이벤트 수만큼 왕복하지 않게 한다.
   * 셸은 명령을 배열 순서대로 실행하고, 결과는 한 relay flush 로 돌아온다. 뷰 세션의 명령만 받는다
   * (`Target.*`·`Fleet.*` 같은 엔진 라우팅은 배치 경로에서 쓰지 않는다).
   */
  async dispatchMany(commands: readonly { readonly method: string; readonly params: Record<string, unknown>; readonly sessionId: string }[]): Promise<unknown[]> {
    if (commands.length === 0) return [];
    if (!this.connected) throw new CdpError("desktop", -32000, "desktop_browser_disconnected");
    const dispatched: DesktopBrowserCommand[] = [];
    const waits = commands.map((command) => {
      const view = this.views.get(command.sessionId);
      if (!view) return Promise.reject(new CdpError(command.method, -32601, "desktop_engine_unsupported"));
      if (view.dialog) return Promise.reject(new PageDialogOpenError(command.method, view.dialog));
      const { browserContextId: _context, ...rest } = command.params;
      const entry = this.enqueueCommand<unknown>(command.sessionId, command.method, rest);
      dispatched.push(entry.command);
      return entry.waiting;
    });
    if (dispatched.length > 0) this.publishCommandDelta(dispatched);
    return Promise.all(waits);
  }

  private enqueueCommand<T>(viewId: string, method: string, params: Record<string, unknown>): { readonly command: DesktopBrowserCommand; readonly waiting: Promise<T> } {
    const id = this.nextCommandId++;
    const command: DesktopBrowserCommand = { id, viewId, method, params };
    const waiting = new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new CdpError(method, -32000, DESKTOP_COMMAND_TIMEOUT_MESSAGE)); this.publishCommandDelta([]); }, COMMAND_TIMEOUT_MS);
      this.pending.set(id, { command, resolve: resolve as (value: unknown) => void, reject, timer });
    });
    return { command, waiting };
  }

  private emit(event: CdpEvent): void { for (const listener of this.listeners) listener(event); }

  /**
   * 명령 변경(dispatch·결과 완료·시간 초과·대화상자 취소)만 알린다.
   * `publishCommands` 가 있으면 views·chrome 직렬화를 건너뛰고 델타 구독자에게 새 명령만 내리며, 구형 구독자는
   * 전송 계층이 전체 스냅샷으로 폴백한다.
   */
  private publishCommandDelta(commands: readonly DesktopBrowserCommand[]): void {
    this.generation += 1;
    if (this.deps.publishCommands) {
      this.deps.publishCommands({ generation: this.generation, epoch: this.epoch, commands }, this.host);
      return;
    }
    this.deps.publish(this.snapshot(), this.host);
  }

  /**
   * 셸에 스냅샷을 알린다. 상태(views·surface·chrome·watch·tabOpens)가 바뀔 때 전체 스냅샷을 내린다.
   */
  private publish(): void {
    this.generation += 1;
    this.deps.publish(this.snapshot(), this.host);
  }
}
