import type { OpenedSocket, SocketLike } from "../../../../../slots/index.js";
import {
  isConnectionSwitchedError,
  isSocketOpenError,
  type ServerStore,
} from "../../../../../core/client/src/runtime/server-store.js";
import {
  isNoActiveConnectionError,
  serverSocket,
} from "../../../../../core/client/src/runtime/transitional/index.js";

import { INITIAL_RECONNECT_DELAY_MS, nextReconnectDelay, waitForReconnectDelay } from "../../reconnect-delay.js";

/**
 * 소켓 역할. 서버의 같은 이름 타입과 값이 일치해야 하지만 타입을 건너 들여오지는 않는다 —
 * 브라우저 코드가 서버 모듈을 참조하기 시작하면 그 경계는 조용히 사라진다. 서버는
 * `readSocketRole`에서 "viewer" 외의 값을 전부 control로 떨어뜨리므로 오타는 여기서 끝난다.
 */
export type TerminalSocketRole = "control" | "viewer";

export type TerminalSocketOpener = (
  kind: "terminal",
  fields: Readonly<Record<string, string>>,
) => Promise<OpenedSocket>;

export interface TerminalLike {
  readonly onData: (listener: (data: string) => void) => { readonly dispose: () => void };
  readonly onBinary?: (listener: (data: string) => void) => { readonly dispose: () => void };
  readonly write: (data: Uint8Array) => void;
  readonly drain: (callback: () => void) => void;
}

export interface TerminalConnectionOptions {
  readonly terminal: TerminalLike;
  /**
   * 계약 7.2 터미널 소켓 열기 필드(`cli?`, `commodoreId?`, `theaterId?`).
   * 티켓 발급·자격·소켓 주소는 연결 객체(`serverSocket`)가 소유한다.
   */
  readonly ticketFields?: Readonly<Record<string, string>>;
  /** 콘솔 테마 극성 — ticket 요청에 실려 spawn env COLORFGBG 힌트가 된다(최초 spawn 시점 고정). */
  readonly colorScheme?: "light" | "dark";
  readonly onStatus?: (status: TerminalConnectionStatus, message?: string) => void;
  /**
   * 제어를 되찾을 수 있는 상태인지 알린다. 원격이 제어를 쥐고 있어 서버가 관전으로 내려보낸
   * 경우에는 되찾기가 성립하지 않는다 — 그 자리는 Console의 회수 버튼이 맡는다.
   */
  readonly onControlLockChange?: (lock: TerminalControlLock) => void;
  /**
   * `held === false`인 동안 `onData` / `onBinary`가 사람의 입력 출처인지 판정한다(계약 8절).
   * `{"type":"input","held":boolean}` 프레임을 한 번도 받지 않은 옛 서버 소켓에서는 호출하지 않고
   * 옛 동작 그대로 모든 입력과 응답을 보낸다.
   */
  readonly isHumanInput?: () => boolean;
  /**
   * 서버의 `{"type":"input","held":boolean}` 프레임 변화를 알린다.
   * `null`은 아직 `input` 프레임을 받지 못한 상태(연결 초기 또는 옛 서버)를 뜻한다.
   */
  readonly onInputHeldChange?: (held: boolean | null) => void;
  /**
   * 서버의 `{"type":"grid","cols":number,"rows":number}` 프레임 변화를 알린다.
   * `null`은 아직 `grid` 프레임을 받지 못한 상태(연결 초기 또는 옛 서버)를 뜻한다.
   */
  readonly onGridChange?: (grid: TerminalGridSize | null) => void;
  /**
   * 서버 보유 scrollback을 재생하는 구간의 시작(true)과 끝(false)을 알린다. 재생 청크는 과거에 이미
   * 흘러간 바이트라, 그 안의 부수효과 시퀀스를 지금 다시 실행하면 안 되는 소비자를 위한 신호다.
   */
  readonly onReplayStateChange?: (replaying: boolean, state?: TerminalReplayState) => void;
  /** Called before retained output is parsed so a remount can select the PTY's current buffer first. */
  readonly onReplayState?: (state: TerminalReplayState) => void;
  readonly onExit?: () => void;
  /**
   * 소켓을 붙이기 직전마다 불린다(첫 연결 포함). 표면은 여기서 앞 연결이 남긴 화면을 정리한다 — 같은 PTY의
   * 재생은 그 화면을 다시 그리고, 다른 PTY(세대가 바뀜)는 앞 화면 뒤에 이어진다. 돌려준 Promise가 끝나야
   * 소켓 핸들러를 꽂는다 — `OpenedSocket`이 핸들러 등록 전 프레임을 버퍼링하므로 재생 바이트가 정리보다 먼저 쓰이지 않는다.
   */
  readonly onAttach?: (info: TerminalAttachInfo) => void | Promise<void>;
  /** 명시적 서버 스토어(지정 시 과도기 창구 대신 이 서버의 소켓과 재개방 대기를 직접 사용). */
  readonly serverStore?: ServerStore | null;
  /** 선택적 소켓 열기 주입(기본: `serverStore.socket` 또는 과도기 `serverSocket`). 단위 시험에서 연결 객체 가짜를 직접 건넬 때 쓴다. */
  readonly openSocket?: TerminalSocketOpener;
}

export interface TerminalReplayState {
  /** Fields are undefined only when reconnecting to an older Console server that predates mode sideband. */
  readonly alternateScreenActive?: boolean;
  readonly mouseProtocol?: "none" | "x10" | "vt200" | "drag" | "any";
  readonly mouseEncoding?: "default" | "sgr" | "sgr-pixels";
}

export interface TerminalAttachInfo {
  /** 이 연결 객체에서 몇 번째 부착인가(0부터). */
  readonly attempt: number;
  /** 티켓이 알려 준 PTY 세대. 세대를 말하지 않는 티켓(Agent)이면 없다. */
  readonly generation?: number;
}

export interface TerminalCloseInfo {
  readonly code?: number;
  readonly reason?: string;
}

export interface TerminalGridSize {
  readonly cols: number;
  readonly rows: number;
}

export interface TerminalConnection {
  readonly start: () => void;
  readonly resize: (cols: number, rows: number) => void;
  /** 관전 중인 소켓을 끊고 제어로 다시 붙는다. 지금 몰고 있는 소켓은 밀려난다(옛 서버 4000/viewer 호환). */
  readonly takeBackControl: () => void;
  /**
   * 소켓을 닫지 않고 `{"type":"take_input"}` 프레임으로 입력권을 가져온다(계약 8절).
   * 이미 입력권을 쥐고 있거나(`held === true`) `viewer` 소켓이면 아무것도 보내지 않는다.
   */
  readonly takeInput: () => void;
  /**
   * 현재 소켓의 입력권 보유 상태(`null` = `input` 프레임 미수신/옛 서버, `true` = 보유, `false` = 미보유).
   */
  readonly getInputHeld: () => boolean | null;
  /** `take_input`을 보낸 뒤 서버의 `input` 응답을 기다리는 중인지. */
  readonly isTakeInputPending: () => boolean;
  /**
   * 출력 흐름 제어를 켜고 끈다. 켜 두면 표면은 파싱을 마친 바이트를 `acknowledge`로 알려야 한다 —
   * 서버는 알리지 않은 양이 쌓이면 PTY 읽기를 멈춘다. 연결이 바뀌어도 이 선택은 새 소켓에 다시 실린다.
   */
  readonly setFlowControl: (enabled: boolean) => void;
  readonly acknowledge: (bytes: number) => void;
  readonly dispose: () => void;
}

/** 관전 중인 화면이 되찾기를 제안해도 되는지. 서버가 등급을 잠갔으면 제안할 수 없다. */
export type TerminalControlLock = "open" | "locked";

/**
 * `viewer`는 붙어 있고 출력도 흐르지만 입력이 가지 않는 상태다. `live`와 갈라 두는 이유는
 * 화면이 그 차이를 말해야 하기 때문이다 — 반응 없는 키보드를 연결 문제로 읽게 두면 안 된다.
 *
 * `failed`도 같은 이유로 `connecting`과 갈라져 있다. 재연결 루프는 성공할 때까지 멈추지 않으므로
 * 영원히 거절당하는 연결도 기술적으로는 "연결 중"이지만, 화면이 그렇게 말하면 사용자는 곧 될 일을
 * 기다리게 된다 — 스스로 풀어야 하는 상황일 때가 있다.
 */
export type TerminalConnectionStatus = "connecting" | "live" | "viewer" | "closed" | "failed";

const TERMINAL_SOCKET_ERROR = "Terminal WebSocket error";
/** 연결 객체가 서버에 닿지 못했다. 서버가 거절한 코드와 섞이지 않게 따로 이름을 붙인다. */
const CONSOLE_UNREACHABLE = "console_unreachable";
/** 이 횟수만큼 연달아 실패해야 화면이 실패를 말한다 — 한 번의 끊김은 재연결이 조용히 삼킨다. */
const FAILURE_REPORT_THRESHOLD = 2;
const OPEN_READY_STATE = 1;
const CLOSED_READY_STATE = 3;
const TERMINAL_BUFFER_OVERFLOW_CLOSE_CODE = 1008;
const TERMINAL_UNAVAILABLE_CLOSE_CODE = 1013;
const TERMINAL_REPLACED_CLOSE_CODE = 4000;
const TERMINAL_CLOSED_CLOSE_CODE = 4001;
/** 제어 보유자가 바뀌어 서버가 재협상을 요구한 닫힘. 등급을 비우고 다시 물어본다. */
const TERMINAL_CONTROL_CHANGED_CLOSE_CODE = 4002;

class TerminalPreAttachCloseError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "TerminalPreAttachCloseError";
  }
}

function waitForServerReopen(server: ServerStore, signal: AbortSignal): Promise<void> {
  if (signal.aborted || server.isOpen()) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      unsub();
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const unsub = server.subscribeStatus((status) => {
      if (status === "open") finish();
    });
    signal.addEventListener("abort", finish, { once: true });
    if (server.isOpen()) finish();
  });
}

export function createTerminalConnection(options: TerminalConnectionOptions): TerminalConnection {
  const abort = new AbortController();
  const encoder = new TextEncoder();
  const serverStore = options.serverStore ?? null;
  const openSocket: TerminalSocketOpener = options.openSocket
    ?? (serverStore ? (kind, fields) => serverStore.socket(kind, fields) : serverSocket);
  let reconnectDelay = INITIAL_RECONNECT_DELAY_MS;
  let socket: SocketLike | null = null;
  let inputSubscriptions: Array<{ readonly dispose: () => void }> = [];
  let pendingSize: { readonly cols: number; readonly rows: number } | null = null;
  // 실제로 이 소켓으로 나간 마지막 격자·흐름 제어. 연결마다 비워 (재)연결이 항상 한 번은 협상하게 한다 —
  // 새 소켓 너머의 세션이 어떤 크기를 알고 있는지는 클라이언트가 가정할 수 없다.
  let lastSentSize: { readonly cols: number; readonly rows: number } | null = null;
  let lastSentFlowControl = false;
  /** 이 소켓이 `replay_end`를 받아 서버 attach가 완료됐는지. 그 전의 추가 resize·flow는 합쳐 두고 닫힘은 실패로 센다. */
  let attached = false;
  /** `takeBackControl()`처럼 클라이언트가 의도적으로 닫은 소켓인지(실패 카운트 제외). */
  let localCloseRequested = false;
  let started = false;
  /**
   * dispose 뒤에 도착한 닫힘은 이 연결의 소비자에게 알리지 않는다. 표면이 내려간 뒤에도 서버의 종료(4001)가
   * 늦게 오면 onclose가 불리는데, 그때 onExit를 부르면 이미 다음 연결이 붙은 세션을 소비자가 지운다.
   */
  let disposed = false;
  /**
   * 이 연결이 지금 요구하는 역할. 밀려나면(4000) control에서 viewer로 내려가고, 사용자가
   * 되찾겠다고 하면 control로 되돌린다 — 재접속 루프가 매 회 이 값으로 티켓을 받는다.
   */
  let role: TerminalSocketRole = "control";
  /** 연속 실패 횟수. 성공한 연결마다 0으로 돌아간다. */
  let consecutiveFailures = 0;
  let attachAttempts = 0;
  let flowControl = false;
  /**
   * 서버 `{"type":"input","held":boolean}` 프레임으로 확정된 입력권 상태(계약 8절).
   * - `null`: 이 소켓에서 아직 `input` 프레임을 한 번도 받지 못함(옛 서버 공존 — 기존 동작 그대로).
   * - `true`: 입력권 보유(모든 `onData`/`onBinary`·`resize`·`flow`·`ack` 송신, `take_input` 미송신).
   * - `false`: 입력권 없음(사람 입력 출처일 때만 `take_input` 선행 후 입력 바이트 송신; 자동 응답과 `resize`·`flow`·`ack` 차단).
   */
  let inputHeld: boolean | null = null;
  /** `held === false`에서 `take_input`을 이미 보낸 뒤 서버 `input` 프레임을 기다리는 중(중복 송신 방지). */
  let takeInputPending = false;

  const setInputHeld = (next: boolean | null) => {
    if (inputHeld === next) return;
    inputHeld = next;
    options.onInputHeldChange?.(next);
  };

  const sendTakeInput = (ws: SocketLike) => {
    if (role === "viewer" || ws.readyState !== OPEN_READY_STATE) return;
    if (inputHeld === true || takeInputPending) return;
    takeInputPending = true;
    ws.send(JSON.stringify({ type: "take_input" }));
  };

  const forwardInputBytes = (ws: SocketLike, bytes: Uint8Array) => {
    if (ws.readyState !== OPEN_READY_STATE) return;
    if (inputHeld === false) {
      // 계약 8절: ① 이미 `take_input`이 나간(pending) 상태면 후속 바이트(느린 RTT 중 연속 타이핑·
      // 분할 붙여넣기·TUI 드래그)를 출처 재판정 없이 순서대로 보낸다.
      // ② pending이 아니면 사람 입력 출처일 때만 `take_input` 선행 후 송신, ③ 아니면 버린다.
      if (takeInputPending) {
        options.isHumanInput?.();
        ws.send(bytes);
        return;
      }
      if (options.isHumanInput?.() !== true) return;
      sendTakeInput(ws);
      ws.send(bytes);
      return;
    }
    // `held === true` 또는 구 서버(`null`): 일회성 표식이 남아 있으면 소모만 하고 바이트는 그대로 보낸다.
    options.isHumanInput?.();
    ws.send(bytes);
  };

  const sendControl = (frame: Record<string, unknown>) => {
    if (role === "viewer" || inputHeld === false || socket?.readyState !== OPEN_READY_STATE) return;
    socket.send(JSON.stringify(frame));
  };

  const flushPendingResize = (ws: SocketLike) => {
    if (!pendingSize || role === "viewer" || inputHeld === false) return;
    if (ws.readyState !== OPEN_READY_STATE) return;
    // 같은 격자를 다시 보내지 않는다. 서버는 프레임을 그대로 pty.resize로 넘기고, 그 SIGWINCH는
    // 전체 화면 TUI의 프레임 전체 재렌더를 부른다 — 격자가 그대로면 그 재도색은 순수 낭비이자
    // 눈에 보이는 깜빡임이다. 상자가 한 셀보다 작게 움직이는 미세 드래그·창 크기 조정이 이 경로다.
    if (lastSentSize && lastSentSize.cols === pendingSize.cols && lastSentSize.rows === pendingSize.rows) return;
    lastSentSize = pendingSize;
    ws.send(JSON.stringify({ type: "resize", cols: pendingSize.cols, rows: pendingSize.rows }));
  };

  const flushPendingFlow = (ws: SocketLike) => {
    if (role === "viewer" || inputHeld === false) return;
    if (ws.readyState !== OPEN_READY_STATE) return;
    if (lastSentFlowControl === flowControl) return;
    lastSentFlowControl = flowControl;
    ws.send(JSON.stringify({ type: "flow", enabled: flowControl }));
  };

  const disposeInput = () => {
    for (const subscription of inputSubscriptions) subscription.dispose();
    inputSubscriptions = [];
  };

  const sendResize = (cols: number, rows: number) => {
    pendingSize = { cols, rows };
    // `onopen` 첫 협상 뒤 `replay_end` 전까지 오는 resize는 마지막 하나로 합쳐 두었다가 `replay_end`에서 보낸다 —
    // 느린 콜드 스타트 중 창을 끌어 서버 pre-attach 버퍼 상한(64프레임 → 1008)에 닿지 않게 한다.
    if (!attached || !socket) return;
    flushPendingResize(socket);
  };

  const connectLoop = async (): Promise<void> => {
    while (!abort.signal.aborted) {
      if (consecutiveFailures === 0) options.onStatus?.("connecting");
      let waitedForReopen = false;
      try {
        const requested = role;
        const fields: Record<string, string> = {
          ...(options.ticketFields ?? {}),
          ...(options.colorScheme ? { colorScheme: options.colorScheme } : {}),
          // control은 서버 기본값이라 싣지 않는다 — 옛 서버에 붙어도 같은 요청이 된다.
          ...(requested === "viewer" ? { role: requested } : {}),
        };
        const opened = await openSocket("terminal", fields);
        if (abort.signal.aborted) {
          try { opened.socket.close(); } catch { /* ignore */ }
          return;
        }
        // 옛 서버는 등급을 싣지 않는다. 그때는 요청한 대로 받은 것으로 본다.
        const granted: TerminalSocketRole = opened.grant.role === "viewer" ? "viewer" : requested;
        const rawGeneration = opened.grant.generation;
        const generation = typeof rawGeneration === "number" && Number.isFinite(rawGeneration) ? rawGeneration : undefined;
        try {
          await options.onAttach?.({ attempt: attachAttempts, ...(generation === undefined ? {} : { generation }) });
        } catch (attachErr) {
          try { opened.socket.close(); } catch { /* ignore */ }
          throw attachErr;
        }
        attachAttempts += 1;
        if (abort.signal.aborted) {
          try { opened.socket.close(); } catch { /* ignore */ }
          return;
        }
        // 요청한 등급과 받은 등급이 갈리면 서버가 내려보낸 것이다 — 그 상태에서는 되찾기를 제안하지 않는다.
        role = granted;
        options.onControlLockChange?.(requested === "control" && granted === "viewer" ? "locked" : "open");
        await attachSocket(opened.socket, options);
        reconnectDelay = INITIAL_RECONNECT_DELAY_MS;
      } catch (err) {
        if (abort.signal.aborted) return;
        if (isConnectionSwitchedError(err) || isNoActiveConnectionError(err)) {
          return;
        }
        if (isSocketOpenError(err)) {
          if (err.kind === "refused" && err.code === "monitoring_read_only") {
            // `ServerStore.socket`이 이미 읽기 전용 안내를 알렸다. 반복 거절을 막기 위해 재연결을 멈춘다.
            options.onStatus?.("failed", err.code);
            return;
          }
          if (err.kind === "unavailable") {
            const code = err.code === "unauthorized" ? "unauthorized" : CONSOLE_UNREACHABLE;
            const bound = options.openSocket ? null : serverStore;
            if (bound && !bound.isOpen()) {
              options.onStatus?.("failed", code);
              await waitForServerReopen(bound, abort.signal);
              if (abort.signal.aborted) return;
              consecutiveFailures = 0;
              reconnectDelay = INITIAL_RECONNECT_DELAY_MS;
              waitedForReopen = true;
            } else {
              consecutiveFailures += 1;
              if (consecutiveFailures >= FAILURE_REPORT_THRESHOLD) options.onStatus?.("failed", code);
            }
          } else {
            consecutiveFailures += 1;
            // 서버가 거절한 코드(`refused`)나 구체적 도달 실패 코드(`unauthorized`, `console_starting` 등)는
            // 그대로 `describeTerminalFailure`로 보내고, 코드가 없는 도달 실패는 `console_unreachable`로 묶는다(S-04).
            const code = err.code ?? CONSOLE_UNREACHABLE;
            if (consecutiveFailures >= FAILURE_REPORT_THRESHOLD) options.onStatus?.("failed", code);
          }
        } else {
          consecutiveFailures += 1;
          const code = err instanceof TerminalPreAttachCloseError
            ? (err.code === TERMINAL_SOCKET_ERROR ? CONSOLE_UNREACHABLE : err.code)
            : err instanceof TypeError || (err instanceof Error && err.message === TERMINAL_SOCKET_ERROR)
              ? CONSOLE_UNREACHABLE
              : err instanceof Error ? err.message : String(err);
          if (consecutiveFailures >= FAILURE_REPORT_THRESHOLD) options.onStatus?.("failed", code);
        }
      }
      if (abort.signal.aborted) return;
      if (waitedForReopen) continue;
      await waitForReconnectDelay(reconnectDelay, abort.signal);
      reconnectDelay = nextReconnectDelay(reconnectDelay);
    }
  };

  const attachSocket = async (ws: SocketLike, connectionOptions: TerminalConnectionOptions): Promise<void> => {
    // 새 소켓은 직전 소켓의 부착·입력권·격자·협상 이력을 물려받지 않는다.
    attached = false;
    localCloseRequested = false;
    takeInputPending = false;
    lastSentSize = null;
    lastSentFlowControl = false;
    setInputHeld(null);
    connectionOptions.onGridChange?.(null);
    // 모든 (재)연결은 서버 attach에서 scrollback 재생으로 시작한다 — 재생 종료는 replay_end가 알린다.
    connectionOptions.onReplayStateChange?.(true);
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const settleResolve = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const settleReject = (err: Error) => {
        if (settled) return;
        settled = true;
        reject(err);
      };
      const handleClose = (event?: TerminalCloseInfo) => {
        const wasAttached = attached;
        const wasLocalClose = localCloseRequested;
        attached = false;
        localCloseRequested = false;
        lastSentSize = null;
        lastSentFlowControl = false;
        disposeInput();
        takeInputPending = false;
        setInputHeld(null);
        connectionOptions.onGridChange?.(null);
        if (socket === ws) socket = null;
        if (disposed) {
          settleResolve();
          return;
        }
        const code = event?.code;
        if (code === TERMINAL_REPLACED_CLOSE_CODE) {
          /**
           * 밀려났다고 해서 볼 자격까지 잃는 것은 아니다. 예전에는 여기서 재접속을 영구 포기해
           * 화면에 `closed: terminal_replaced`만 남았는데, 그것은 터미널이 죽은 것인지 사람이
           * 가져간 것인지 구분해 주지 않는 문자열이었다.
           *
           * 역할만 내려놓고 루프는 계속 돈다 — 곧바로 관전자로 다시 붙어 같은 출력을 본다.
           */
          role = "viewer";
          connectionOptions.onStatus?.("connecting");
        } else if (code === TERMINAL_CONTROL_CHANGED_CLOSE_CODE) {
          /**
           * 보유자가 바뀌었다. 지금 들고 있던 등급은 옛 사실에 대한 답이므로 버리고 control로
           * 되물어본다 — 승격이든 강등이든 판정은 서버가 하고, 이 자리에서 방향을 알 필요가 없다.
           */
          role = "control";
          connectionOptions.onStatus?.("connecting");
        } else if (code === TERMINAL_CLOSED_CLOSE_CODE) {
          abort.abort();
          connectionOptions.onStatus?.("closed", "terminal_closed");
          connectionOptions.onExit?.();
        } else if (code === TERMINAL_UNAVAILABLE_CLOSE_CODE) {
          abort.abort();
          connectionOptions.onStatus?.("closed", "terminal_unavailable");
        } else if (code === TERMINAL_BUFFER_OVERFLOW_CLOSE_CODE || (!wasAttached && !wasLocalClose)) {
          // `replay_end` 전에 닫힌 소켓(예: 1008 terminal_buffer_overflow)은 성공으로 세지 않고
          // 실패로 넘겨 지수 백오프와 `FAILURE_REPORT_THRESHOLD` 실패 안내 경로를 탄다.
          const reason = typeof event?.reason === "string" && event.reason.length > 0 ? event.reason : undefined;
          const failureCode = code === TERMINAL_BUFFER_OVERFLOW_CLOSE_CODE
            ? (reason ?? "terminal_buffer_overflow")
            : (reason ?? TERMINAL_SOCKET_ERROR);
          settleReject(new TerminalPreAttachCloseError(failureCode));
          return;
        }
        settleResolve();
      };

      socket = ws;
      // 계약 6.1 / 7.2: 연결 객체가 돌려준 소켓은 이미 열려 있고(readyState === 1), 핸들러를 꽂기 전까지
      // 도착한 프레임·닫힘을 버퍼링한다. 관전자는 PTY 크기를 협상하지 않으며, 첫 크기·흐름 제어는 서버가
      // attach 직후 반영할 수 있게 여기서 최대 1회씩만 보내고 `replay_end` 전의 후속 변경은 합쳐 두었다가
      // `replay_end` 수신 시 한 번만 보낸다.
      flushPendingResize(ws);
      flushPendingFlow(ws);

      ws.onerror = () => {
        settleReject(new Error(TERMINAL_SOCKET_ERROR));
      };
      ws.onmessage = (event) => {
        if (socket !== ws) return;
        if (event.data instanceof ArrayBuffer) {
          connectionOptions.terminal.write(new Uint8Array(event.data));
          return;
        }
        let frame: unknown;
        try {
          frame = JSON.parse(event.data);
        } catch {
          return;
        }
        if (isInputHeldFrame(frame)) {
          const nextHeld = role === "viewer" ? false : frame.held;
          const wasHeld = inputHeld === true;
          takeInputPending = false;
          setInputHeld(nextHeld);
          if (nextHeld && !wasHeld) {
            // 계약 8절: `{"type":"input","held":true}`를 받으면 자기 크기(`resize`)와 흐름 제어를 보낸다.
            lastSentSize = null;
            lastSentFlowControl = false;
            flushPendingResize(ws);
            flushPendingFlow(ws);
          }
          return;
        }
        if (isGridFrame(frame)) {
          connectionOptions.onGridChange?.({ cols: frame.cols, rows: frame.rows });
          return;
        }
        if (isReplayStateFrame(frame)) {
          connectionOptions.onReplayState?.(replayStateFromFrame(frame));
          return;
        }
        if (!isReplayEndFrame(frame)) return;
        // `replay_end` 도착이 실제 연결 성공(서버 attach 완료)이다. 그 전에 닫힌 소켓(1008 등)은
        // 성공으로 세지 않아 백오프·실패 임계를 유지하고 `live`↔`connecting` 깜박임을 막는다.
        const firstAttachComplete = !attached;
        attached = true;
        if (firstAttachComplete) {
          consecutiveFailures = 0;
          reconnectDelay = INITIAL_RECONNECT_DELAY_MS;
          connectionOptions.onStatus?.(role === "viewer" ? "viewer" : "live");
          flushPendingResize(ws);
          flushPendingFlow(ws);
        }
        connectionOptions.terminal.drain(() => {
          // 이 소켓이 아직 활성일 때만 재생 구간을 닫는다. drain은 출력 파싱을 기다리므로 소켓이 먼저
          // 닫히고 재접속이 새 재생을 시작한 뒤에 이 콜백이 도착할 수 있는데, 그때 창을 닫아버리면
          // 새 연결의 재생분이 클립보드를 덮는다. 다른 소켓이 주인이면 그 소켓이 자기 창을 닫는다.
          if (socket !== ws) return;
          // 재생 바이트가 모두 파싱된 뒤다. 서버의 sideband는 scrollback 첫 진입 시퀀스가 잘려도
          // 살아 있는 PTY의 mode를 전한다. 화면은 xterm의 공개 buffer 상태를 권위로 삼되 이 값으로
          // 복원 누락을 검증하고, geometry 변경은 이 한 지점에서 합친다.
          connectionOptions.onReplayStateChange?.(false, replayStateFromFrame(frame));
          // 입력 구독 자체를 만들지 않는 것이 관전의 실제 경계다. 서버도 viewer 소켓의 메시지를
          // 듣지 않지만, 보내지 않는 편이 화면과 전송을 같은 이야기로 만든다.
          if (role === "viewer") return;
          if (ws.readyState !== OPEN_READY_STATE || inputSubscriptions.length > 0) return;
          disposeInput();
          inputSubscriptions.push(connectionOptions.terminal.onData((data) => {
            forwardInputBytes(ws, encoder.encode(data));
          }));
          if (connectionOptions.terminal.onBinary) {
            inputSubscriptions.push(connectionOptions.terminal.onBinary((data) => {
              forwardInputBytes(ws, binaryStringToBytes(data));
            }));
          }
        });
      };
      ws.onclose = (event) => {
        handleClose(event);
      };
      if (!settled && ws.readyState === CLOSED_READY_STATE) {
        handleClose();
      }
    });
  };

  return {
    start: () => {
      if (started) return;
      started = true;
      void connectLoop();
    },
    resize: sendResize,
    setFlowControl: (enabled) => {
      if (flowControl === enabled) return;
      flowControl = enabled;
      if (!attached || !socket) return;
      flushPendingFlow(socket);
    },
    acknowledge: (bytes) => {
      if (!flowControl || bytes <= 0 || !attached) return;
      sendControl({ type: "ack", bytes });
    },
    takeBackControl: () => {
      if (role === "control") return;
      role = "control";
      localCloseRequested = true;
      // 소켓을 닫으면 연결 루프가 다음 회차를 control 티켓으로 받는다.
      socket?.close();
    },
    takeInput: () => {
      if (!socket || socket.readyState !== OPEN_READY_STATE) return;
      if (role === "viewer" || inputHeld !== false) return;
      sendTakeInput(socket);
    },
    getInputHeld: () => inputHeld,
    isTakeInputPending: () => takeInputPending,
    dispose: () => {
      disposed = true;
      abort.abort();
      disposeInput();
      takeInputPending = false;
      setInputHeld(null);
      options.onGridChange?.(null);
      options.onStatus?.("closed");
      socket?.close();
      socket = null;
    },
  };
}

interface InputHeldFrame {
  readonly type: "input";
  readonly held: boolean;
}

interface GridFrame {
  readonly type: "grid";
  readonly cols: number;
  readonly rows: number;
}

function isInputHeldFrame(value: unknown): value is InputHeldFrame {
  if (!value || typeof value !== "object") return false;
  const frame = value as { readonly type?: unknown; readonly held?: unknown };
  return frame.type === "input" && typeof frame.held === "boolean";
}

function isGridFrame(value: unknown): value is GridFrame {
  if (!value || typeof value !== "object") return false;
  const frame = value as { readonly type?: unknown; readonly cols?: unknown; readonly rows?: unknown };
  return frame.type === "grid"
    && typeof frame.cols === "number"
    && Number.isInteger(frame.cols)
    && frame.cols > 0
    && typeof frame.rows === "number"
    && Number.isInteger(frame.rows)
    && frame.rows > 0;
}

interface ReplayStateFrame {
  readonly type: "replay_state" | "replay_end";
  readonly alternateScreenActive?: boolean;
  readonly mouseProtocol?: TerminalReplayState["mouseProtocol"];
  readonly mouseEncoding?: TerminalReplayState["mouseEncoding"];
}

function isReplayStateFrame(value: unknown): value is ReplayStateFrame {
  if (!value || typeof value !== "object") return false;
  const frame = value as { readonly type?: unknown };
  return frame.type === "replay_state";
}

function isReplayEndFrame(value: unknown): value is ReplayStateFrame {
  if (!value || typeof value !== "object") return false;
  const frame = value as { readonly type?: unknown };
  return frame.type === "replay_end";
}

function replayStateFromFrame(frame: ReplayStateFrame): TerminalReplayState {
  return {
    ...(typeof frame.alternateScreenActive === "boolean" ? { alternateScreenActive: frame.alternateScreenActive } : {}),
    ...(isMouseProtocol(frame.mouseProtocol) ? { mouseProtocol: frame.mouseProtocol } : {}),
    ...(isMouseEncoding(frame.mouseEncoding) ? { mouseEncoding: frame.mouseEncoding } : {}),
  };
}

function isMouseProtocol(value: unknown): value is NonNullable<TerminalReplayState["mouseProtocol"]> {
  return value === "none" || value === "x10" || value === "vt200" || value === "drag" || value === "any";
}

function isMouseEncoding(value: unknown): value is NonNullable<TerminalReplayState["mouseEncoding"]> {
  return value === "default" || value === "sgr" || value === "sgr-pixels";
}

function binaryStringToBytes(data: string): Uint8Array {
  const bytes = new Uint8Array(data.length);
  for (let index = 0; index < data.length; index += 1) bytes[index] = data.charCodeAt(index) & 0xff;
  return bytes;
}
