import * as React from "react";
import { createConversationStream } from "../../../shared/conversation/stream.js";
import type { OpenedSocket, SocketLike } from "../../../../../slots/index.js";
import { useOptionalActiveServerStore } from "../../../../../core/client/src/runtime/screen-context.js";
import { getActiveServer } from "../../../../../core/client/src/runtime/server-bucket.js";
import {
  isConnectionSwitchedError,
  isNoActiveConnectionError,
  isSocketOpenError,
  NoActiveConnectionError,
  type ServerStore,
} from "../../../../../core/client/src/runtime/server-store.js";

import { INITIAL_RECONNECT_DELAY_MS, nextReconnectDelay, waitForReconnectDelay } from "../../reconnect-delay.js";
import { initialAgentChatLogState, readChatJournalEvent, reduceAgentChatLog, type AgentChatLogState } from "./chat-events.js";
import { noteSentBubbleEcho } from "../../composer-primitives/sent-bubble.js";

// HTTP 응답보다 먼저 도착한 접수증은 실제 행을 그리기 전에 연결한다. 기록 읽기에는 적용하지 않는다.
export function readLiveChatJournalEvent(raw: string) {
  const row = readChatJournalEvent(raw);
  if (row?.event.kind === "queue" && row.event.receipt) {
    const { clientSendId, entryId } = row.event.receipt;
    noteSentBubbleEcho(clientSendId, entryId);
  }
  return row;
}

export type AgentChatConnection = "connecting" | "open" | "lost" | "idle";

export interface AgentChatAnswerCommand {
  readonly askId: string;
  readonly answers?: readonly string[];
  readonly approve?: boolean;
  readonly message?: string;
}

export interface AgentChatViewState extends AgentChatLogState {
  readonly connection: AgentChatConnection;
  readonly stopTurn: () => Promise<void>;
  /** 아직 시작하지 않은 예약 지시 하나를 거둔다. 이미 시작했으면 서버가 거절한다. */
  readonly cancelQueued: (queueId: string) => Promise<void>;
  readonly answerAsk: (body: AgentChatAnswerCommand) => Promise<void>;
}

const OPEN_READY_STATE = 1;
const CLOSED_READY_STATE = 3;
const COMMAND_WAIT_MS = 8_000;
const TERMINAL_CHAT_ERROR_CODES = new Set(["chat_transcript_missing", "session_id_conflict"]);

/**
 * Objective 하나의 채팅 소켓.
 *
 * 연결 객체(`ServerStore.socket("chat", { objectiveId })`, 계약 7.2)로 소켓을 연다 — 화면은 티켓이나 주소를 만들지 않는다.
 * `live`가 false면 소켓을 열지 않는다. 본문 풀이 주차·숨김 본문을 살려 두므로,
 * 그때도 구독하면 화면 밖 패널마다 소켓을 하나씩 점유한다. 덱 타일은 본문이
 * 그려지므로 live로 남긴다.
 */
export function useAgentChatStream(objectiveId: string, live = true): AgentChatViewState {
  const activeServer = useOptionalActiveServerStore();
  const [connection, setConnection] = React.useState<AgentChatConnection>(live ? "connecting" : "idle");
  const [log, setLog] = React.useState<AgentChatLogState>(initialAgentChatLogState);
  const sessionRef = React.useRef<ChatSocketSession | null>(null);

  React.useEffect(() => {
    if (!live) {
      setConnection("idle");
      sessionRef.current = null;
      return;
    }
    setConnection("connecting");
    setLog(initialAgentChatLogState);
    const stream = createConversationStream<{ entry: NonNullable<ReturnType<typeof readChatJournalEvent>>; receivedAt: number }>({
      delta: ({ entry }) => entry.event.kind === "text-delta" ? { key: objectiveId, text: entry.event.text } : null,
      withText: (row, text) => ({ ...row, entry: { ...row.entry, event: { kind: "text-delta", text } } }),
      // 적용 프레임이 아닌 수신 시각이다. 옛 재생의 미확정 시각만 기존처럼 비워 둔다.
      apply: (events) => setLog((current) => events.reduce((state, { entry, receivedAt }) => reduceAgentChatLog(state, {
        ...entry.event,
        receivedAt: entry.at ?? (state.replaying ? undefined : receivedAt),
      }), current)),
    });
    const session = createChatSocketSession({
      objectiveId,
      serverStore: activeServer,
      onConnection: (next) => {
        // 서버는 접속마다 보유 저널을 처음부터 되쓴다. 채팅 출생은 replay-start를 남기지
        // 않고, JOURNAL_CAP에 걸린 세션은 그 마커가 앞에서 잘린다. 열릴 때 비우지 않으면
        // 재접속 리플레이가 남은 턴·잡·질문 카드 위에 겹친다(재연결 시 스트림 초기 스냅숏과 같은 자리).
        if (next === "open") {
          stream.flush();
          // 화면 로그는 snapshot으로 다시 쓰되, 서버가 준 누적 턴 좌표는 재접속 전 값을 보존한다.
          // 저널 상한으로 과거 행이 잘려도 이 좌표와 새 snapshot-end의 차이는 단조다.
          setLog((current) => ({ ...initialAgentChatLogState, observedTurns: current.observedTurns }));
        }
        setConnection(next);
      },
      onEvent: (raw) => {
        const entry = readLiveChatJournalEvent(raw);
        if (!entry) return;
        // 서버 원장 시각이 생각 공백의 권위다 — 재접속 snapshot이 한꺼번에 도착해도 원래
        // 간격을 복원한다. 옛 서버의 저널에는 at이 없으므로 그때만 수신 시각으로 보완한다.
        stream.push({ entry, receivedAt: Date.now() });
      },
    });
    sessionRef.current = session;
    session.start();
    return () => {
      stream.dispose();
      session.dispose();
      if (sessionRef.current === session) sessionRef.current = null;
    };
  }, [objectiveId, live, activeServer]);

  const stopTurn = React.useCallback(async () => {
    await sessionRef.current?.send({ type: "stop" });
  }, []);
  const cancelQueued = React.useCallback(async (queueId: string) => {
    await sessionRef.current?.send({ type: "cancel-queued", queueId });
  }, []);
  const answerAsk = React.useCallback(async (body: AgentChatAnswerCommand) => {
    await sessionRef.current?.send({ type: "answer", ...body });
  }, []);

  return React.useMemo(
    () => ({ ...log, connection, stopTurn, cancelQueued, answerAsk }),
    [log, connection, stopTurn, cancelQueued, answerAsk],
  );
}

interface ChatSocketSession {
  start(): void;
  send(command: ChatOutboundCommand): Promise<void>;
  dispose(): void;
}

type ChatOutboundCommand =
  | { readonly type: "stop" }
  | { readonly type: "cancel-queued"; readonly queueId: string }
  | { readonly type: "answer"; readonly askId: string; readonly answers?: readonly string[]; readonly approve?: boolean; readonly message?: string };

export type ChatSocketOpener = (
  kind: "chat",
  fields: Readonly<Record<string, string>>,
) => Promise<OpenedSocket>;

interface ChatSocketSessionOptions {
  readonly objectiveId: string;
  readonly onConnection: (connection: AgentChatConnection) => void;
  readonly onEvent: (raw: string) => void;
  /** 명시적 서버 스토어(지정 시 이 서버의 소켓과 재개방 대기를 직접 사용; 생략 시 생성 시점의 `getActiveServer()`로 고정). */
  readonly serverStore?: ServerStore | null;
  /** 선택적 소켓 열기 주입(기본: `serverStore.socket`). 단위 시험에서 연결 객체 가짜를 직접 건넬 때 쓴다. */
  readonly openSocket?: ChatSocketOpener;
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

export function createChatSocketSession(options: ChatSocketSessionOptions): ChatSocketSession {
  const abort = new AbortController();
  const serverStore = options.serverStore ?? getActiveServer();
  const openSocket: ChatSocketOpener = options.openSocket
    ?? ((kind, fields) => {
      if (!serverStore) return Promise.reject(new NoActiveConnectionError());
      return serverStore.socket(kind, fields);
    });
  let reconnectDelay = INITIAL_RECONNECT_DELAY_MS;
  let socket: SocketLike | null = null;
  let commandSeq = 0;
  const pending = new Map<string, { readonly resolve: () => void; readonly reject: (error: Error) => void; readonly timer: ReturnType<typeof setTimeout> }>();

  const rejectPending = (error: Error): void => {
    for (const wait of pending.values()) {
      clearTimeout(wait.timer);
      wait.reject(error);
    }
    pending.clear();
  };

  const attach = (opened: OpenedSocket): Promise<boolean> => {
    const ws = opened.socket;
    socket = ws;
    let terminalError = false;
    let closed = false;
    // 계약 6.1 / 7.2: 열린 소켓의 버퍼링 프레임은 `onmessage`를 꽂는 순간 동기 전달된다.
    // 먼저 `"open"`을 알려 저널 초기화를 끝낸 뒤 핸들러를 꽂아야 초기 리플레이가 지워지지 않는다.
    options.onConnection("open");
    return new Promise<boolean>((resolve) => {
      const finish = () => {
        if (closed) return;
        closed = true;
        if (socket === ws) socket = null;
        rejectPending(new Error("chat_socket_closed"));
        resolve(terminalError);
      };
      ws.onmessage = (event) => {
        if (typeof event.data !== "string") return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(event.data);
        } catch {
          return;
        }
        if (parsed && typeof parsed === "object" && "type" in parsed) {
          const frame = parsed as { readonly type?: unknown; readonly id?: unknown; readonly error?: unknown };
          if ((frame.type === "ok" || frame.type === "nack") && typeof frame.id === "string") {
            const wait = pending.get(frame.id);
            if (!wait) return;
            pending.delete(frame.id);
            clearTimeout(wait.timer);
            if (frame.type === "ok") wait.resolve();
            else wait.reject(new Error(typeof frame.error === "string" ? frame.error : "chat_command_failed"));
            return;
          }
        }
        if (parsed && typeof parsed === "object" && "event" in parsed) {
          const inner = (parsed as { readonly event?: unknown }).event;
          if (inner && typeof inner === "object" && (inner as { readonly kind?: unknown }).kind === "error") {
            const code = (inner as { readonly code?: unknown }).code;
            if (typeof code === "string" && TERMINAL_CHAT_ERROR_CODES.has(code)) {
              terminalError = true;
            }
          }
        }
        options.onEvent(event.data);
      };
      ws.onerror = () => {
        // 열린 소켓 오류는 뒤따르는 onclose에서 정리한다.
      };
      ws.onclose = () => {
        finish();
      };
      if (ws.readyState === CLOSED_READY_STATE) {
        finish();
      }
    });
  };

  const connectLoop = async (): Promise<void> => {
    while (!abort.signal.aborted) {
      options.onConnection("connecting");
      let terminalError = false;
      let waitedForReopen = false;
      try {
        const opened = await openSocket("chat", { objectiveId: options.objectiveId });
        if (abort.signal.aborted) {
          try { opened.socket.close(); } catch { /* ignore */ }
          return;
        }
        reconnectDelay = INITIAL_RECONNECT_DELAY_MS;
        terminalError = await attach(opened);
      } catch (error) {
        if (abort.signal.aborted) return;
        options.onConnection("lost");
        if (isConnectionSwitchedError(error) || isNoActiveConnectionError(error)) {
          return;
        }
        if (isSocketOpenError(error)) {
          if (error.kind === "refused" && error.code === "monitoring_read_only") {
            // `ServerStore.socket`이 이미 읽기 전용 안내를 알렸다. 반복 거절을 막기 위해 재연결을 멈춘다.
            return;
          }
          if (error.kind === "refused" && error.code !== null && TERMINAL_CHAT_ERROR_CODES.has(error.code)) {
            options.onEvent(JSON.stringify({ seq: 0, event: { kind: "error", code: error.code } }));
            return;
          }
          if (error.kind === "unavailable" && !options.openSocket && serverStore && !serverStore.isOpen()) {
            await waitForServerReopen(serverStore, abort.signal);
            waitedForReopen = true;
            reconnectDelay = INITIAL_RECONNECT_DELAY_MS;
          }
        }
      }
      if (terminalError || abort.signal.aborted) return;
      if (waitedForReopen) continue;
      await waitForReconnectDelay(reconnectDelay, abort.signal);
      reconnectDelay = nextReconnectDelay(reconnectDelay);
    }
  };

  return {
    start: () => {
      void connectLoop();
    },
    send: (command) => {
      const ws = socket;
      if (!ws || ws.readyState !== OPEN_READY_STATE) return Promise.reject(new Error("chat_not_connected"));
      const id = `c${++commandSeq}`;
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error("chat_command_timeout"));
        }, COMMAND_WAIT_MS);
        pending.set(id, { resolve, reject, timer });
        ws.send(JSON.stringify({ id, ...command }));
      });
    },
    dispose: () => {
      abort.abort();
      rejectPending(new Error("chat_socket_closed"));
      socket?.close();
      socket = null;
    },
  };
}
