import { closeSync, fstatSync, readdirSync } from "node:fs";

import type { CliMessagePolicy } from "@fleet-console/agent-runtime/fleet";
import type { SessionIdentityResolver } from "../agent/session-identity.js";

import { createOscCwdParser, createOscPromptParser, createOscTitleParser, type OscTitleParser } from "./osc-title-parser.js";
import { startTerminalShell, type TerminalLaunchResolver } from "./pty.js";
import { createTerminalModeTracker, type TerminalModeTracker } from "./terminal-mode-tracker.js";
import type { TerminalCwdListener, TerminalPtyHandle, TerminalSessionManager, TerminalSocket, TerminalSocketData, TerminalTicketContext, TerminalTitleListener } from "./terminal-types.js";

export interface TerminalSessionManagerDeps {
  readonly launch: TerminalLaunchResolver;
  readonly startShell?: typeof startTerminalShell;
  // DI 계약 유지용으로 받지만 더 이상 동시 세션 상한을 강제하지 않는다(상한 해제됨).
  readonly maxSessions?: number;
  readonly scrollbackLimit?: number;
  readonly resolveTitleListener?: (context: TerminalTicketContext) => TerminalTitleListener | undefined;
  /** OSC 7(cwd 보고)을 읽을 세션이면 받을 곳을 준다. 경로는 이 기계의 절대 경로다 — 브라우저로 내보내지 않는다. */
  readonly resolveCwdListener?: (context: TerminalTicketContext) => TerminalCwdListener | undefined;
  /** OSC 7의 호스트 부분이 이 기계를 가리키는지 판단할 이름들. */
  readonly localHostnames?: readonly string[];
  // PTY가 종료되거나 세션이 정리될 때(멱등) 정확히 한 번 호출 — 콘솔 세션 목록 정리에 쓰인다.
  readonly onSessionExit?: (sessionId: string) => unknown;
  readonly onFailure?: (kind: string, error: unknown) => void;
  /** Monotonic clock for idle tracking. Defaults to `performance.now`. */
  readonly now?: () => number;
  /** 같은 세션 id 를 다시 띄우기 전, 접은 옛 프로세스가 끝나기를 기다리는 상한. 기본 PRIOR_WRITER_EXIT_WAIT_MS. */
  readonly priorWriterExitWaitMs?: number;
  /** 시작 세대 번호. 기본값은 기동 시각(`Math.floor(Date.now())`)이며 PTY를 새로 띄울 때마다 1씩 단조 증가한다. */
  readonly initialGeneration?: number;
}

interface TerminalSession {
  readonly id: string;
  readonly generation: number;
  readonly pty: TerminalPtyHandle;
  readonly ptyFds: readonly number[];
  readonly disposables: { dispose(): void }[];
  readonly scrollback: Buffer[];
  readonly cleanup?: () => void | Promise<void>;
  readonly messagePolicy?: CliMessagePolicy;
  readonly renameCommand?: string;
  readonly sessionIdentityResolver?: SessionIdentityResolver;
  readonly titleListener?: TerminalTitleListener;
  readonly titleParser?: OscTitleParser;
  readonly cwdListener?: TerminalCwdListener;
  readonly cwdParser?: OscTitleParser;
  /**
   * 셸의 줄 버퍼에 아직 실행되지 않은 입력이 남아 있을 수 있는가. 쳤다가 다 지운 줄도 참이다 —
   * 줄이 비었는지 서버는 알 수 없으므로 보수적으로 "입력 중"이라 본다.
   */
  lineDirty: boolean;
  /**
   * 남은 입력 뒤에 줄을 끝내는 키(CR·LF·^C)가 들어왔는가. 이것이 참일 때만 다음 프롬프트 표식이
   * lineDirty를 지운다. 명령이 도는 동안 미리 친 글자(typeahead)는 줄 끝 없이 다음 프롬프트로
   * 넘어가 그 줄에 다시 올라오므로, 그 프롬프트는 "입력 중"으로 시작한다.
   */
  lineClosed: boolean;
  /**
   * 붙여넣기 구간(bracketed paste `ESC[200~` … `ESC[201~`) 안인가. 그 구간의 줄 끝은 셸이 실행하지 않고 줄 버퍼에 그대로
   * 넣는다(zsh·bash 의 bracketed paste) — 실행된 줄로 세면 아무것도 돌지 않는데 「프롬프트 아님」으로 남는다.
   */
  inPaste: boolean;
  /**
   * 프롬프트 표식(OSC 133;A)을 처리하는 파서. cwd 보고(OSC 7)와 따로 둔다 — zsh `chpwd`처럼 명령
   * 도중에도 cwd는 보고되므로, cwd 보고를 "프롬프트에 돌아왔다"로 읽으면 `cd /tmp; read x`의
   * `read`가 기다리는 줄을 프롬프트로 착각한다.
   */
  readonly promptParser?: OscTitleParser;
  /** 첫 프롬프트 표식을 받았는가. 그 전(rc 실행 중)의 셸은 프롬프트가 아니다. */
  promptSeen: boolean;
  /** 마지막 프롬프트 표식 뒤로 줄이 실행(Enter)되지 않았는가 — 셸이 지금 그 프롬프트에서 입력을 기다린다. */
  promptOpen: boolean;
  /** 지금 입력권을 쥔 control 소켓(최대 1개). 없으면 null. 항상 `controls`의 부분집합이다. */
  activeSocket: TerminalSocket | null;
  /** 입력권을 요청(`take_input`)할 수 있는 control 소켓 집합. 모두 같은 PTY 출력을 받는다. */
  readonly controls: Set<TerminalSocket>;
  /**
   * 출력만 받는 소켓들. 입력권을 가질 수 없고 `message` 리스너도 달지 않는다.
   */
  readonly viewers: Set<TerminalSocket>;
  cols: number;
  rows: number;
  terminalQueryResidual: string;
  readonly modeTracker: TerminalModeTracker;
  // 인메모리 유후 추적(서버 monotonic). 생성 시 시드되고 attach / PTY 출력 / binary 입력 / 서버 주입 write에서 갱신.
  lastActivityAt: number | undefined;
  /**
   * 출력 흐름 제어. 제어 소켓이 켜 둔 동안에만 동작한다 — 보낸 바이트 중 화면이 아직 파싱했다고
   * 알리지(ack) 않은 양이 상한을 넘으면 PTY 읽기를 멈춘다. 멈춘 PTY의 자식은 커널 버퍼가 차면 쓰기에서
   * 막히므로, Ctrl+C 뒤에 화면으로 쏟아질 이미 만들어진 출력이 그만큼으로 줄어든다(S-11).
   */
  flow: { enabled: boolean; unacked: number; paused: boolean };
}

interface KillSessionOptions {
  readonly killPty?: boolean;
}

const DEFAULT_TERMINAL_SESSION_ID = "default";
const DEFAULT_COLS = 80;
const DEFAULT_ROWS = 24;
const DEFAULT_SCROLLBACK_LIMIT = 512;
const WS_OPEN_STATE = 1;
const FILE_TYPE_MASK = 0o170000;
const CHARACTER_DEVICE_TYPE = 0o020000;
const TERMINAL_QUERY_RESIDUAL_LIMIT = 64;
/** 화면이 파싱했다고 알리지 않은 출력이 이만큼을 넘으면 PTY 읽기를 멈추고, 이 아래로 내려오면 다시 연다. */
const FLOW_HIGH_WATERMARK_BYTES = 128 * 1024;
const FLOW_LOW_WATERMARK_BYTES = 32 * 1024;
/** `attach`가 세션 기동을 기다리는 동안 수신한 제어 소켓 프레임의 유계 FIFO 버퍼 상한. */
const PRE_ATTACH_MAX_FRAMES = 64;
const PRE_ATTACH_MAX_BYTES = 64 * 1024;
// 재우기의 대기(5초)를 넘긴 옛 프로세스에도 여유를 준다. 플러그인 요청 시한(20초) 안에 기동까지 끝나야 한다.
export const PRIOR_WRITER_EXIT_WAIT_MS = 10_000;
const PRIOR_WRITER_EXIT_POLL_MS = 250;
/** 상한 안에 옛 프로세스가 사라지지 않아 같은 세션 id 의 기동을 거절했다. */
export const TERMINAL_PRIOR_WRITER_ALIVE = "terminal_prior_writer_alive";
const ANSI_ESCAPE = "\x1b";
const LINE_FEED = 0x0a;
const CARRIAGE_RETURN = 0x0d;
const END_OF_TEXT = 0x03;
/** bracketed paste 표식 `ESC [ 2 0 0 ~`(시작)·`ESC [ 2 0 1 ~`(끝)의 바이트. */
const ESCAPE = 0x1b;
const LEFT_BRACKET = 0x5b;
const DIGIT_ZERO = 0x30;
const DIGIT_ONE = 0x31;
const DIGIT_TWO = 0x32;
const TILDE = 0x7e;
const ANSI_CSI_PREFIX = `${ANSI_ESCAPE}[`;
const DSR_STATUS_QUERY = `${ANSI_CSI_PREFIX}5n`;
const DSR_CURSOR_POSITION_QUERY = `${ANSI_CSI_PREFIX}6n`;
const PRIMARY_DEVICE_ATTRIBUTES_QUERY = `${ANSI_CSI_PREFIX}c`;
const PRIMARY_DEVICE_ATTRIBUTES_ZERO_QUERY = `${ANSI_CSI_PREFIX}0c`;
const SECONDARY_DEVICE_ATTRIBUTES_QUERY = `${ANSI_CSI_PREFIX}>c`;
const DSR_STATUS_RESPONSE = `${ANSI_CSI_PREFIX}0n`;
const PRIMARY_DEVICE_ATTRIBUTES_RESPONSE = `${ANSI_CSI_PREFIX}?1;2c`;
const SECONDARY_DEVICE_ATTRIBUTES_RESPONSE = `${ANSI_CSI_PREFIX}>0;0;0c`;

export function createTerminalSessionManager(deps: TerminalSessionManagerDeps): TerminalSessionManager {
  const startShell = deps.startShell ?? startTerminalShell;
  const scrollbackLimit = deps.scrollbackLimit ?? DEFAULT_SCROLLBACK_LIMIT;
  const now = deps.now ?? (() => performance.now());
  let nextGeneration = deps.initialGeneration ?? Math.floor(Date.now());
  const sessions = new Map<string, TerminalSession>();
  const pendingSessions = new Map<string, Promise<TerminalSession>>();
  const pendingLaunchGuards = new Map<string, { cancelled: boolean }>();
  const priorWriterExitWaitMs = deps.priorWriterExitWaitMs ?? PRIOR_WRITER_EXIT_WAIT_MS;
  // 접었지만 아직 사라지지 않은 PTY 자식의 pid. 세션은 kill 신호와 함께 맵에서 빠지고 종료 통지(휴면 전이)도 곧바로
  // 나가므로, 이 기록이 없으면 다음 기동이 같은 Claude 세션의 두 번째 필자를 세운다. 사라진 것을 보면 스스로 지운다.
  const exitingWriters = new Map<string, number>();

  function canAttach(): boolean {
    // 동시 세션 상한이 제거되어 항상 새 세션 부착을 허용한다.
    return true;
  }

  async function attach(socket: TerminalSocket, context: TerminalTicketContext): Promise<void> {
    let attachedSession: TerminalSession | null = null;
    let attaching = true;
    let closed = socket.readyState !== WS_OPEN_STATE;
    let overflowed = false;
    const preAttachFrames: Array<{ readonly data: Buffer; readonly isBinary: boolean }> = [];
    let preAttachBytes = 0;

    // 비동기 기동 중(`await getOrCreateSession`) 도착한 `take_input`·첫 입력을 놓치지 않도록
    // `await` 전에 동기적으로 리스너를 등록해 상한 내에서 FIFO 보관한다.
    socket.on("message", (data, isBinary) => {
      if (closed || overflowed) return;
      if (attaching) {
        const buffer = Buffer.from(toBuffer(data));
        const nextBytes = preAttachBytes + buffer.length;
        if (preAttachFrames.length >= PRE_ATTACH_MAX_FRAMES || nextBytes > PRE_ATTACH_MAX_BYTES) {
          overflowed = true;
          preAttachFrames.length = 0;
          preAttachBytes = 0;
          try { socket.close(1008, "terminal_buffer_overflow"); } catch { /* ignore */ }
          return;
        }
        preAttachFrames.push({ data: buffer, isBinary });
        preAttachBytes = nextBytes;
        return;
      }
      if (attachedSession) handleSocketMessage(attachedSession, socket, data, isBinary);
    });

    socket.once("close", () => {
      closed = true;
      preAttachFrames.length = 0;
      preAttachBytes = 0;
      if (attachedSession) detachSocket(attachedSession, socket);
    });

    if (closed) return;

    let session: TerminalSession;
    try {
      session = await getOrCreateSession(context);
    } catch (error) {
      closed = true;
      attaching = false;
      preAttachFrames.length = 0;
      preAttachBytes = 0;
      throw error;
    }

    const abortOrphanedAttach = () => {
      attaching = false;
      preAttachFrames.length = 0;
      preAttachBytes = 0;
      // 이미 닫혔거나 넘침(1008)으로 닫는 중이면 건드리지 않는다.
      // 세션이 사라졌는데 소켓만 열려 있으면 controls에 들어가지 못해 영영 열려 남으므로 4001로 닫는다.
      if (!closed && !overflowed && socket.readyState === WS_OPEN_STATE) {
        closed = true;
        closeTerminalSocket(socket);
      }
    };

    if (closed || overflowed || socket.readyState !== WS_OPEN_STATE || sessions.get(session.id) !== session) {
      abortOrphanedAttach();
      return;
    }

    const acquiredInput = session.activeSocket === null;
    touchActivity(session);
    sendReplayState(session, socket);
    replayScrollback(session, socket);
    sendReplayEnd(session, socket);
    sendInputFrame(socket, acquiredInput);
    sendGridFrame(session, socket);

    if (closed || overflowed || socket.readyState !== WS_OPEN_STATE || sessions.get(session.id) !== session) {
      abortOrphanedAttach();
      return;
    }

    attachedSession = session;
    session.controls.add(socket);
    if (acquiredInput) {
      // 첫 홀더는 흐름 제어를 스스로 켜야 한다 — 이전 홀더의 미확인 바이트를 물려받지 않는다.
      resetFlow(session);
      session.activeSocket = socket;
      session.pty.resize(session.cols, session.rows);
    }

    while (preAttachFrames.length > 0) {
      if (closed || overflowed || socket.readyState !== WS_OPEN_STATE || !session.controls.has(socket) || sessions.get(session.id) !== session) {
        preAttachFrames.length = 0;
        preAttachBytes = 0;
        break;
      }
      const frame = preAttachFrames.shift()!;
      preAttachBytes -= frame.data.length;
      handleSocketMessage(session, socket, frame.data, frame.isBinary);
    }
    attaching = false;
  }

  /**
   * 읽기 전용 부착. 제어 소켓을 건드리지 않는 것이 이 함수의 전부다 — 밀어내지 않고,
   * activeSocket이 되지 않고, PTY를 리사이즈하지 않고, message 리스너를 달지 않는다.
   * 마지막 항목이 입력 차단의 실제 수단이다: 핸들러가 없으면 보낸 바이트는 갈 곳이 없다.
   *
   * 세션을 만들지도 않는다. 볼 대상이 없는 관전은 성립하지 않고, 여기서 PTY를 띄우면
   * 관전자가 프로세스를 시작시키는 셈이 된다.
   */
  function attachViewer(socket: TerminalSocket, sessionId: string): boolean {
    const session = sessions.get(sessionId);
    if (!session) return false;
    let closed = socket.readyState !== WS_OPEN_STATE;
    socket.once("close", () => {
      closed = true;
      session.viewers.delete(socket);
    });
    if (closed) return true;
    sendReplayState(session, socket);
    replayScrollback(session, socket);
    sendReplayEnd(session, socket);
    sendInputFrame(socket, false);
    sendGridFrame(session, socket);
    if (closed || socket.readyState !== WS_OPEN_STATE) return true;
    if (sessions.get(session.id) !== session) {
      closed = true;
      closeTerminalSocket(socket);
      return true;
    }
    session.viewers.add(socket);
    return true;
  }

  async function createSession(context: TerminalTicketContext): Promise<void> {
    await getOrCreateSession(context);
  }

  function terminate(sessionId: string): boolean {
    const guard = pendingLaunchGuards.get(sessionId);
    if (guard) guard.cancelled = true;
    const session = sessions.get(sessionId);
    if (!session) return false;
    // PTY 자식까지 죽이고(removeSession 기본 killPty: true) onSessionExit로 콘솔 세션 목록을 정리한다.
    removeSession(session);
    return true;
  }

  async function terminateAndWait(sessionId: string, timeoutMs: number): Promise<boolean> {
    const guard = pendingLaunchGuards.get(sessionId);
    if (guard) guard.cancelled = true;
    const session = sessions.get(sessionId);
    if (!session) {
      const pending = pendingSessions.get(sessionId);
      if (!pending) return true;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([pending.then(() => true, () => true), new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); })]);
      } finally { if (timer) clearTimeout(timer); }
    }
    // 종료 통지는 kill 신호를 보낸 직후 나간다 — 같은 Claude 세션을 이어 쓸 다음 필자는 프로세스가
    // 실제로 사라진 것을 확인한 뒤에야 설 수 있다(launchSession 의 관문). pid를 모르면 확인할 수 없으므로 false다.
    const pid = session.pty.pid;
    removeSession(session);
    return typeof pid === "number" ? awaitWriterExit(sessionId, timeoutMs) : false;
  }

  /** 이 세션 id 로 접은 옛 PTY 자식이 사라질 때까지 기다린다. 기록이 없으면 곧바로 true, 상한 안에 못 보면 false. */
  async function awaitWriterExit(sessionId: string, timeoutMs: number): Promise<boolean> {
    const pid = exitingWriters.get(sessionId);
    if (pid === undefined) return true;
    const exited = await waitForProcessExit(pid, timeoutMs);
    if (exited && exitingWriters.get(sessionId) === pid) exitingWriters.delete(sessionId);
    return exited;
  }

  /** 접은 PTY 자식을 사라질 때까지 기억한다. 기다리는 쪽이 없어도 지워야 늦게 온 기동이 재사용된 pid 를 기다리지 않는다. */
  function trackWriterExit(session: TerminalSession): void {
    const pid = session.pty.pid;
    if (typeof pid !== "number") return;
    exitingWriters.set(session.id, pid);
    const poll = () => {
      if (exitingWriters.get(session.id) !== pid) return;
      if (!isProcessAlive(pid)) { exitingWriters.delete(session.id); return; }
      setTimeout(poll, PRIOR_WRITER_EXIT_POLL_MS).unref?.();
    };
    poll();
  }

  function getSessionMessagePolicy(sessionId: string): CliMessagePolicy | undefined {
    return sessions.get(sessionId)?.messagePolicy;
  }

  function getSessionRenameCommand(sessionId: string): string | undefined {
    return sessions.get(sessionId)?.renameCommand;
  }

  function getSessionLastActivityAt(sessionId: string): number | null {
    const session = sessions.get(sessionId);
    return session?.lastActivityAt === undefined ? null : session.lastActivityAt;
  }

  async function resolveSessionIdentity(sessionId: string, providerSessionId: string): Promise<string | null> {
    const session = sessions.get(sessionId);
    const resolver = session?.sessionIdentityResolver;
    if (!resolver) return null;
    try {
      const title = await resolver.resolve(providerSessionId);
      // A detached reader may complete after PTY teardown. Do not let it revive
      // or mutate a removed/replaced Terminal session.
      return sessions.get(sessionId) === session ? title : null;
    } catch {
      return null;
    }
  }

  function writeToSession(sessionId: string, data: string): boolean {
    const session = sessions.get(sessionId);
    if (!session || typeof session.pty.write !== "function") return false;
    try {
      // 서버 주입 입력(reminder·rename)도 활동이다 — 직렬화된 주입 큐가 길어져도
      // 각 write가 다음 write(250ms)까지 유후 타이머를 밀어내 세션이 살아있는다.
      touchActivity(session);
      session.pty.write(data);
      // 서버가 대신 실행한 줄(Shell의 `cd`)도 프롬프트를 닫는다 — 다음 표식 전에 또 쓰지 않게 한다.
      if (session.promptParser && /[\r\n]/.test(data)) session.promptOpen = false;
      return true;
    } catch {
      return false;
    }
  }

  async function stop(): Promise<void> {
    const pending = [...pendingSessions.values()];
    pendingSessions.clear();
    const launched = await Promise.allSettled(pending);
    const sessionsToKill = new Set(sessions.values());
    for (const result of launched) {
      if (result.status === "fulfilled") sessionsToKill.add(result.value);
    }
    await Promise.all([...sessionsToKill].map((session) => killSession(session)));
    await Promise.all([...sessionsToKill].map((session) => notifySessionExit(session.id)));
    sessions.clear();
  }

  async function getOrCreateSession(context: TerminalTicketContext): Promise<TerminalSession> {
    const current = sessions.get(context.sessionId);
    if (current) return current;
    const pending = pendingSessions.get(context.sessionId);
    if (pending) return pending;
    const pendingLaunch = launchSession(context);
    pendingSessions.set(context.sessionId, pendingLaunch);
    try {
      return await pendingLaunch;
    } finally {
      if (pendingSessions.get(context.sessionId) === pendingLaunch) {
        pendingSessions.delete(context.sessionId);
        pendingLaunchGuards.delete(context.sessionId);
      }
    }
  }

  async function launchSession(context: TerminalTicketContext): Promise<TerminalSession> {
    const guard = { cancelled: false };
    pendingLaunchGuards.set(context.sessionId, guard);
    // 같은 세션 id 의 옛 필자가 아직 살아 있으면 서지 않는다 — 재개·휴면 중 전달·소켓 부착이 모두 이 자리를 지난다.
    // 기록이 없으면 기다리지 않는다 — 여느 기동에 한 틱도 보태지 않는다.
    if (exitingWriters.has(context.sessionId)) {
      if (!await awaitWriterExit(context.sessionId, priorWriterExitWaitMs)) throw new Error(TERMINAL_PRIOR_WRITER_ALIVE);
      if (guard.cancelled) throw new Error("terminal_launch_cancelled");
    }
    const launch = await deps.launch(context.cwd, {
      ...(context.commodoreId ? { commodoreId: context.commodoreId } : {}),
      ...(context.additionalDirectories?.length ? { additionalDirectories: context.additionalDirectories } : {}),
      sessionId: context.sessionId,
      ...(context.objectiveId ? { objectiveId: context.objectiveId } : {}),
      ...(context.objectiveRecordType ? { objectiveRecordType: context.objectiveRecordType } : {}),
      ...(context.pluginId ? { pluginId: context.pluginId } : {}),
      ...(context.theaterId ? { theaterId: context.theaterId } : {}),
      ...(context.kind ? { kind: context.kind } : {}),
      ...(context.cliId ? { cliId: context.cliId } : {}),
      ...(context.model ? { model: context.model } : {}),
      ...(context.effort ? { effort: context.effort } : {}),
      ...(context.prompt ? { prompt: context.prompt } : {}),
      ...(context.resumeSessionId ? { resumeSessionId: context.resumeSessionId } : {}),
      ...(context.sessionName ? { sessionName: context.sessionName } : {}),
      ...(context.disableAutoMemory !== undefined ? { disableAutoMemory: context.disableAutoMemory } : {}),
      ...(context.objectiveMessaging ? { objectiveMessaging: true } : {}),
      ...(context.colorScheme ? { colorScheme: context.colorScheme } : {}),
    });
    if (guard.cancelled) {
      await runLaunchCleanup(launch.cleanup);
      throw new Error("terminal_launch_cancelled");
    }
    let pty: TerminalPtyHandle;
    let ptyFds: readonly number[] = [];
    try {
      const beforePtyFds = readOpenCharacterDeviceFds();
      pty = startShell(launch, { cols: DEFAULT_COLS, rows: DEFAULT_ROWS });
      ptyFds = readSpawnedPtyFds(beforePtyFds, pty);
    } catch (error) {
      await runLaunchCleanup(launch.cleanup);
      throw error;
    }
    const titleListener = deps.resolveTitleListener?.(context);
    const cwdListener = deps.resolveCwdListener?.(context);
    const session: TerminalSession = {
      id: context.sessionId,
      generation: nextGeneration++,
      pty,
      ptyFds,
      disposables: [],
      scrollback: [],
      cleanup: launch.cleanup,
      messagePolicy: launch.messagePolicy,
      renameCommand: launch.renameCommand,
      sessionIdentityResolver: launch.sessionIdentityResolver,
      titleListener,
      ...(titleListener ? { titleParser: createOscTitleParser() } : {}),
      ...(cwdListener ? { cwdListener, cwdParser: createOscCwdParser(deps.localHostnames ?? []) } : {}),
      lineDirty: false,
      lineClosed: false,
      inPaste: false,
      ...(cwdListener ? { promptParser: createOscPromptParser() } : {}),
      promptSeen: false,
      promptOpen: false,
      activeSocket: null,
      controls: new Set<TerminalSocket>(),
      viewers: new Set<TerminalSocket>(),
      cols: DEFAULT_COLS,
      rows: DEFAULT_ROWS,
      terminalQueryResidual: "",
      modeTracker: createTerminalModeTracker(),
      // 생성 시각으로 시드한다 — 조용한 PTY가 attach 전에 고아가 되어도 sweeper가 유후 판정할 수 있게 한다.
      lastActivityAt: now(),
      flow: { enabled: false, unacked: 0, paused: false },
    };
    try {
      const dataDisposable = pty.onData((data) => handlePtyData(session, data));
      session.disposables.push(dataDisposable);
      // 자연종료 후에도 node-pty agent.kill() 경로를 한 번 지나 conout/inSocket 정리를 시도한다.
      const exitDisposable = pty.onExit(() => removeSession(session));
      session.disposables.push(exitDisposable);
      sessions.set(session.id, session);
      return session;
    } catch (error) {
      for (const disposable of session.disposables) disposable.dispose();
      try {
        killPtyBestEffort(pty, ptyFds);
      } finally {
        await runLaunchCleanup(launch.cleanup);
      }
      throw error;
    }
  }

  function handlePtyData(session: TerminalSession, data: string): void {
    touchActivity(session);
    const buffer = Buffer.from(data, "utf8");
    const liveHolder = session.activeSocket?.readyState === WS_OPEN_STATE ? session.activeSocket : null;
    const queryResponses = scanTerminalQueries(session, buffer);
    // 라이브 중에도 파싱을 계속해 분절 질의의 prefix를 residual로 이월하고, 응답만 현재 입력권 홀더에 위임한다.
    // 홀더가 비어 있거나 닫혀 있으면 비홀더 control·viewer 소켓이 붙어 있더라도 서버가 대신 답한다
    // (비홀더 소켓이 보내는 자동 응답 바이트는 서버가 폐기하므로 PTY가 질의에서 멈추지 않는다).
    if (!liveHolder) {
      for (const response of queryResponses) writeTerminalQueryResponse(session, response);
    }
    observeOscTitles(session, buffer);
    // 프롬프트 표식을 cwd 보고보다 먼저 읽는다 — cwd 보고가 상태를 내보낼 때 그 프롬프트가 이미 반영돼 있어야 한다.
    observeOscPrompt(session, buffer);
    observeOscCwd(session, buffer);
    session.modeTracker.push(buffer);
    session.scrollback.push(buffer);
    while (session.scrollback.length > scrollbackLimit) session.scrollback.shift();
    for (const control of session.controls) {
      if (control.readyState !== WS_OPEN_STATE) continue;
      control.send(buffer, { binary: true });
    }
    if (liveHolder && session.flow.enabled) {
      session.flow.unacked += buffer.length;
      if (!session.flow.paused && session.flow.unacked > FLOW_HIGH_WATERMARK_BYTES) setPtyPaused(session, true);
    }
    // 관전자는 같은 바이트를 받되 질의에는 답하지 않는다 — 응답 권한은 현재 입력권 홀더 하나에만 있다.
    for (const viewer of session.viewers) {
      if (viewer.readyState !== WS_OPEN_STATE) continue;
      viewer.send(buffer, { binary: true });
    }
  }

  function observeOscTitles(session: TerminalSession, buffer: Buffer): void {
    if (!session.titleParser || !session.titleListener) return;
    try {
      for (const title of session.titleParser.push(buffer)) {
        try {
          session.titleListener(session.id, title);
        } catch {
          continue;
        }
      }
    } catch {
      session.titleParser.reset();
    }
  }

  function observeOscCwd(session: TerminalSession, buffer: Buffer): void {
    if (!session.cwdParser || !session.cwdListener) return;
    try {
      const reported = session.cwdParser.push(buffer);
      const latest = reported.at(-1);
      if (latest === undefined) return;
      try {
        session.cwdListener(session.id, latest);
      } catch {
        return;
      }
    } catch {
      session.cwdParser.reset();
    }
  }

  function observeOscPrompt(session: TerminalSession, buffer: Buffer): void {
    if (!session.promptParser) return;
    try {
      if (session.promptParser.push(buffer).length === 0) return;
      session.promptSeen = true;
      session.promptOpen = true;
      if (session.lineClosed) session.lineDirty = false;
    } catch {
      session.promptParser.reset();
    }
  }

  function trackLineInput(session: TerminalSession, input: Buffer): void {
    // 전체 화면 프로그램(less·top·vim)이 대체 화면을 쥔 동안의 키는 그 프로그램이 읽는다 — 셸의 줄
    // 버퍼에 남지 않는다. `q`로 끝낸 less가 다음 프롬프트를 "입력 중"으로 묶지 않게 여기서 뺀다.
    // 일반 화면에서 도는 자식(sleep 등) 중의 typeahead는 그대로 남는다 — 셸이 다음 줄에 다시 올린다.
    if (session.modeTracker.snapshot().alternateScreenActive) return;
    let lastTerminator = -1;
    let lastContent = -1;
    for (let index = 0; index < input.length; index += 1) {
      // 붙여넣기 구간의 시작·끝 표식은 줄의 내용이 아니다. 구간 안의 줄 끝은 셸이 실행하지 않는다.
      if (input[index] === ESCAPE && input[index + 1] === LEFT_BRACKET && input[index + 2] === DIGIT_TWO && input[index + 3] === DIGIT_ZERO
        && (input[index + 4] === DIGIT_ZERO || input[index + 4] === DIGIT_ONE) && input[index + 5] === TILDE) {
        session.inPaste = input[index + 4] === DIGIT_ZERO;
        index += 5;
        continue;
      }
      lastContent = index;
      const byte = input[index];
      if (session.inPaste) continue;
      if (byte === LINE_FEED || byte === CARRIAGE_RETURN || byte === END_OF_TEXT) lastTerminator = index;
    }
    session.lineDirty = true;
    // 줄 끝 뒤에 바이트가 더 있으면 그것은 새로 열린, 아직 끝나지 않은 줄이다(붙여넣은 글자도 그런 바이트다).
    session.lineClosed = lastTerminator >= 0 && lastTerminator === lastContent;
    // 줄이 실행됐다 — 다음 프롬프트 표식까지 셸은 그 명령(또는 그 안의 `read`)에 있다.
    if (lastTerminator >= 0) session.promptOpen = false;
  }

  function getShellLineState(sessionId: string): { readonly promptSeen: boolean; readonly promptOpen: boolean; readonly inputPending: boolean } | null {
    const session = sessions.get(sessionId);
    if (!session?.promptParser) return null;
    return { promptSeen: session.promptSeen, promptOpen: session.promptOpen, inputPending: session.lineDirty };
  }

  function hasSession(sessionId: string): boolean {
    return sessions.has(sessionId);
  }

  function getSessionGeneration(sessionId: string): number | null {
    return sessions.get(sessionId)?.generation ?? null;
  }

  /**
   * PTY 전경 프로세스 이름(node-pty `process`). 셸이 프롬프트에 있으면 셸 자신이고, 프로그램이
   * 돌고 있으면 그 프로그램이다. 플랫폼이 알려 주지 않으면 null — 호출자는 "모름"을 "프롬프트"로
   * 읽으면 안 된다.
   */
  function getForegroundProcess(sessionId: string): string | null {
    const session = sessions.get(sessionId);
    if (!session) return null;
    try {
      const name = session.pty.process;
      return typeof name === "string" && name.length > 0 ? name : null;
    } catch {
      return null;
    }
  }

  /**
   * 입력권의 유일한 이동 경로(`take_input` 프레임 전용). await·타이머·마이크로태스크 없이
   * 동기적으로 activeSocket을 먼저 교체하므로, 같은 소켓이 `take_input` 직후 보낸 바이너리 입력·resize가
   * 유실 없이 순서대로 반영되고, 직전 홀더의 지연 프레임은 즉시 폐기된다.
   */
  function transferInputRight(session: TerminalSession, next: TerminalSocket): void {
    if (session.activeSocket === next) return;
    const previous = session.activeSocket;
    resetFlow(session);
    session.activeSocket = next;
    if (previous) sendInputFrame(previous, false);
    sendInputFrame(next, true);
  }

  function handleSocketMessage(session: TerminalSession, socket: TerminalSocket, data: TerminalSocketData, isBinary: boolean): void {
    if (!session.controls.has(socket)) return;
    if (isBinary) {
      // 비홀더 소켓이 보낸 바이너리 입력(xterm.js 자동 응답 포함)은 입력권을 옮기지 않고 즉시 폐기한다.
      if (session.activeSocket !== socket) return;
      const buffer = toBuffer(data);
      touchActivity(session);
      if (session.cwdParser) trackLineInput(session, buffer);
      // xterm onBinary carries legacy mouse reports as a binary string. The WebSocket preserves those
      // octets, so do not decode and re-encode them as UTF-8 before node-pty receives them.
      session.pty.write(buffer);
      return;
    }
    handleControlFrame(session, socket, toBuffer(data).toString("utf8"));
  }

  function touchActivity(session: TerminalSession): void {
    session.lastActivityAt = now();
  }

  function handleControlFrame(session: TerminalSession, socket: TerminalSocket, text: string): void {
    let frame: unknown;
    try {
      frame = JSON.parse(text);
    } catch {
      return;
    }
    if (isTakeInputFrame(frame)) {
      transferInputRight(session, socket);
      return;
    }
    // 입력권 홀더가 아닌 control 소켓의 flow·ack·resize는 모두 폐기한다.
    if (session.activeSocket !== socket) return;
    if (isFlowFrame(frame)) {
      // 켤 때부터 센다 — 그 전에 보낸 재생·출력은 화면이 이미 받았거나 받는 중이다.
      session.flow.enabled = frame.enabled;
      session.flow.unacked = 0;
      if (!frame.enabled) setPtyPaused(session, false);
      return;
    }
    if (isAckFrame(frame)) {
      if (!session.flow.enabled) return;
      session.flow.unacked = Math.max(0, session.flow.unacked - frame.bytes);
      if (session.flow.paused && session.flow.unacked < FLOW_LOW_WATERMARK_BYTES) setPtyPaused(session, false);
      return;
    }
    if (!isResizeFrame(frame)) return;
    // 격자가 그대로면 PTY를 건드리지 않는다. pty.resize는 크기가 같아도 SIGWINCH를 보내고,
    // 전체 화면 TUI는 그 신호마다 프레임 전체를 다시 그린다 — 바뀐 것이 없을 때 그 재도색은
    // 사용자 눈에 깜빡임으로만 남는다. 클라이언트도 같은 판정을 하지만 서버가 마지막 방어선이다.
    if (session.cols === frame.cols && session.rows === frame.rows) return;
    session.cols = frame.cols;
    session.rows = frame.rows;
    session.pty.resize(frame.cols, frame.rows);
    broadcastGrid(session);
  }

  /** 흐름 제어 상태를 처음으로 돌린다. 멈춘 채 두면 화면이 없는 동안 자식 프로세스가 영영 막힌다. */
  function resetFlow(session: TerminalSession): void {
    session.flow.enabled = false;
    session.flow.unacked = 0;
    setPtyPaused(session, false);
  }

  function setPtyPaused(session: TerminalSession, paused: boolean): void {
    if (session.flow.paused === paused) return;
    session.flow.paused = paused;
    try {
      if (paused) session.pty.pause?.();
      else session.pty.resume?.();
    } catch {
      session.flow.paused = false;
    }
  }

  function detachSocket(session: TerminalSession, socket: TerminalSocket): void {
    session.controls.delete(socket);
    if (session.activeSocket !== socket) return;
    resetFlow(session);
    // 소켓이 끊겨도(콘솔 웹 종료·세션 전환 언마운트) PTY 세션은 유지한다. activeSocket만 비워
    // 죽은 소켓으로의 전송을 막고, 남은 control 소켓은 자동 승격하지 않는다(백그라운드 탭 크기로
    // 리사이즈되는 일을 막기 위해 다음 `take_input`까지 비워 둔다).
    // PTY는 오직 PTY 자가종료·운영자 terminate·서버 stop에서만 죽는다(자동 종료 grace 타이머는 제거됨).
    session.activeSocket = null;
  }

  function replayScrollback(session: TerminalSession, socket: TerminalSocket): void {
    for (const chunk of session.scrollback) {
      if (socket.readyState !== WS_OPEN_STATE) return;
      socket.send(chunk, { binary: true });
    }
  }

  function sendTextFrame(socket: TerminalSocket, payload: Buffer): void {
    if (socket.readyState !== WS_OPEN_STATE) return;
    try {
      socket.send(payload, { binary: false });
    } catch (error) {
      reportFailure("terminal_socket_send_failed", error);
    }
  }

  function sendReplayState(session: TerminalSession, socket: TerminalSocket): void {
    sendTextFrame(socket, Buffer.from(JSON.stringify({
      type: "replay_state",
      ...session.modeTracker.snapshot(),
    }), "utf8"));
  }

  function sendReplayEnd(session: TerminalSession, socket: TerminalSocket): void {
    sendTextFrame(socket, Buffer.from(JSON.stringify({
      type: "replay_end",
      ...session.modeTracker.snapshot(),
    }), "utf8"));
  }

  function sendInputFrame(socket: TerminalSocket, held: boolean): void {
    sendTextFrame(socket, Buffer.from(JSON.stringify({ type: "input", held }), "utf8"));
  }

  function sendGridFrame(session: TerminalSession, socket: TerminalSocket): void {
    sendTextFrame(socket, Buffer.from(JSON.stringify({ type: "grid", cols: session.cols, rows: session.rows }), "utf8"));
  }

  function broadcastGrid(session: TerminalSession): void {
    const payload = Buffer.from(JSON.stringify({ type: "grid", cols: session.cols, rows: session.rows }), "utf8");
    for (const control of session.controls) sendTextFrame(control, payload);
    for (const viewer of session.viewers) sendTextFrame(viewer, payload);
  }

  function reportFailure(kind: string, error: unknown): void {
    try { deps.onFailure?.(kind, error); } catch { /* Do not create another detached rejection. */ }
  }

  function removeSession(session: TerminalSession, options: KillSessionOptions = {}): void {
    if (sessions.get(session.id) !== session) return;
    void killSession(session, options).catch((error) => reportFailure("terminal_cleanup_failed", error));
    sessions.delete(session.id);
    trackWriterExit(session);
    // 인스턴스 일치 가드 덕분에 PTY 자가종료(onExit)와 운영자 terminate가 겹쳐도 세션당 한 번만 통지된다.
    void notifySessionExit(session.id).catch((error) => reportFailure("terminal_exit_failed", error));
  }

  async function notifySessionExit(sessionId: string): Promise<void> {
    await deps.onSessionExit?.(sessionId);
  }

  function closeTerminalSocket(socket: TerminalSocket): void {
    try { socket.close(4001, "terminal_closed"); }
    catch (error) { reportFailure("terminal_socket_cleanup_failed", error); }
  }

  async function killSession(session: TerminalSession, options: KillSessionOptions = {}): Promise<void> {
    const killPty = options.killPty ?? true;
    const controls = [...session.controls];
    if (session.activeSocket && !session.controls.has(session.activeSocket)) controls.push(session.activeSocket);
    session.controls.clear();
    session.activeSocket = null;
    for (const control of controls) closeTerminalSocket(control);
    // 관전자도 같은 이유로 끝난다 — 남겨 두면 죽은 PTY를 보며 살아 있는 화면인 척한다.
    const viewers = [...session.viewers];
    session.viewers.clear();
    for (const viewer of viewers) closeTerminalSocket(viewer);
    for (const disposable of session.disposables) {
      try { disposable.dispose(); }
      catch (error) { reportFailure("terminal_disposable_cleanup_failed", error); }
    }
    try {
      if (killPty) killPtyBestEffort(session.pty, session.ptyFds);
    } finally {
      await runLaunchCleanup(session.cleanup);
    }
  }

  return { canAttach, createSession, attach, attachViewer, getSessionMessagePolicy, getSessionRenameCommand, getSessionLastActivityAt, hasSession, getSessionGeneration, getShellLineState, getForegroundProcess, resolveSessionIdentity, terminate, terminateAndWait, awaitWriterExit, stop, writeToSession };
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

async function waitForProcessExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      // ESRCH만 "없다"이다. 권한 거부(EPERM)는 다른 소유자의 프로세스가 그 pid를 쓰고 있다는 뜻이라 끝났다고 볼 수 없다.
      return (error as NodeJS.ErrnoException).code === "ESRCH";
    }
    if (Date.now() >= deadline) return false;
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
  }
}

async function runLaunchCleanup(cleanup: (() => void | Promise<void>) | undefined): Promise<void> {
  try {
    await cleanup?.();
  } catch {
    // 서버 종료/PTY 종료 경로에서는 cleanup 실패를 브라우저로 노출하지 않는다.
  }
}

function killPtyBestEffort(pty: TerminalPtyHandle, ptyFds: readonly number[] = []): void {
  const fds = new Set(ptyFds);
  if (typeof pty.fd === "number") fds.add(pty.fd);
  if (typeof pty.destroy === "function") {
    try {
      pty.destroy();
      closePtyFdsBestEffort(fds);
      return;
    } catch {
      // 네이티브 stream close 경로가 실패하면 signal-only 종료로 한 번 더 시도한다.
    }
  }
  try {
    pty.kill();
  } catch {
    // 정리 전용 경로이므로 kill 실패가 세션 종료나 launch cleanup을 막으면 안 된다.
  } finally {
    closePtyFdsBestEffort(fds);
  }
}

function closePtyFdsBestEffort(fds: Iterable<number>): void {
  for (const fd of fds) {
    try {
      closeSync(fd);
    } catch {
      // 이미 닫힌 fd이거나 네이티브 정리와 경합한 경우에는 종료 흐름을 막지 않는다.
    }
  }
}

function readSpawnedPtyFds(before: ReadonlySet<number>, pty: TerminalPtyHandle): readonly number[] {
  const spawned = new Set<number>();
  for (const fd of readOpenCharacterDeviceFds()) {
    if (!before.has(fd)) spawned.add(fd);
  }
  if (typeof pty.fd === "number") spawned.add(pty.fd);
  return [...spawned];
}

function readOpenCharacterDeviceFds(): ReadonlySet<number> {
  const fds = new Set<number>();
  let names: string[];
  try {
    names = readdirSync("/dev/fd");
  } catch {
    return fds;
  }
  for (const name of names) {
    const fd = Number(name);
    if (!Number.isInteger(fd) || fd < 0) continue;
    try {
      if ((fstatSync(fd).mode & FILE_TYPE_MASK) === CHARACTER_DEVICE_TYPE) fds.add(fd);
    } catch {
      continue;
    }
  }
  return fds;
}

function scanTerminalQueries(session: TerminalSession, buffer: Buffer): string[] {
  const text = `${session.terminalQueryResidual}${buffer.toString("utf8")}`;
  const responses: string[] = [];
  session.terminalQueryResidual = "";
  let cursor = 0;
  while (cursor < text.length) {
    const start = text.indexOf(ANSI_CSI_PREFIX, cursor);
    if (start === -1) {
      session.terminalQueryResidual = readTrailingEscape(text);
      break;
    }
    const end = findCsiSequenceEnd(text, start + ANSI_CSI_PREFIX.length);
    if (end === -1) {
      session.terminalQueryResidual = trimTerminalQueryResidual(text.slice(start));
      break;
    }
    const response = resolveTerminalQueryResponse(session, text.slice(start, end + 1));
    if (response) responses.push(response);
    cursor = end + 1;
  }
  return responses;
}

function readTrailingEscape(text: string): string {
  return text.endsWith(ANSI_ESCAPE) ? ANSI_ESCAPE : "";
}

function findCsiSequenceEnd(text: string, start: number): number {
  for (let index = start; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code >= 0x40 && code <= 0x7e) return index;
  }
  return -1;
}

function resolveTerminalQueryResponse(session: TerminalSession, sequence: string): string | undefined {
  if (sequence === DSR_CURSOR_POSITION_QUERY) return `${ANSI_CSI_PREFIX}${Math.max(1, session.rows)};${Math.max(1, session.cols)}R`;
  if (sequence === DSR_STATUS_QUERY) return DSR_STATUS_RESPONSE;
  if (sequence === PRIMARY_DEVICE_ATTRIBUTES_QUERY || sequence === PRIMARY_DEVICE_ATTRIBUTES_ZERO_QUERY) return PRIMARY_DEVICE_ATTRIBUTES_RESPONSE;
  if (sequence === SECONDARY_DEVICE_ATTRIBUTES_QUERY) return SECONDARY_DEVICE_ATTRIBUTES_RESPONSE;
  return undefined;
}

function writeTerminalQueryResponse(session: TerminalSession, response: string | undefined): void {
  if (!response) return;
  try {
    session.pty.write(response);
  } catch {
    return;
  }
}

function trimTerminalQueryResidual(residual: string): string {
  return residual.slice(-TERMINAL_QUERY_RESIDUAL_LIMIT);
}

function toBuffer(data: TerminalSocketData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

function isTakeInputFrame(value: unknown): value is { readonly type: "take_input" } {
  return Boolean(value) && typeof value === "object" && (value as { readonly type?: unknown }).type === "take_input";
}

function isFlowFrame(value: unknown): value is { readonly type: "flow"; readonly enabled: boolean } {
  if (!value || typeof value !== "object") return false;
  const frame = value as { readonly type?: unknown; readonly enabled?: unknown };
  return frame.type === "flow" && typeof frame.enabled === "boolean";
}

function isAckFrame(value: unknown): value is { readonly type: "ack"; readonly bytes: number } {
  if (!value || typeof value !== "object") return false;
  const frame = value as { readonly type?: unknown; readonly bytes?: unknown };
  return frame.type === "ack" && typeof frame.bytes === "number" && Number.isFinite(frame.bytes) && frame.bytes > 0;
}

function isResizeFrame(value: unknown): value is { readonly type: "resize"; readonly cols: number; readonly rows: number } {
  if (!value || typeof value !== "object") return false;
  const frame = value as { readonly type?: unknown; readonly cols?: unknown; readonly rows?: unknown };
  const cols = frame.cols;
  const rows = frame.rows;
  return frame.type === "resize" && typeof cols === "number" && typeof rows === "number" && Number.isInteger(cols) && Number.isInteger(rows) && cols > 0 && rows > 0;
}
