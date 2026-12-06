import crypto from "node:crypto";
import type http from "node:http";
import { createRequire } from "node:module";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";

import type { UpgradeHandler } from "@fleet-console/infra/http/routing";

import type { ConsoleRuntimeContext, RequestLifetime } from "../context.js";
import { resolveConsolePackageRequire } from "./console-require.js";

export type ChatSocketData = Buffer | ArrayBuffer | Buffer[];

export interface ChatSocket {
  readonly readyState: number;
  send(data: string | Buffer, options?: { readonly binary?: boolean }): void;
  close(code?: number, reason?: string): void;
  on(event: "message", listener: (data: ChatSocketData, isBinary: boolean) => void): void;
  on(event: "close", listener: () => void): void;
  on(event: "error", listener: (error: Error) => void): void;
  once(event: "close", listener: () => void): void;
}

export interface ChatTicket {
  readonly ticket: string;
  readonly ttlMs: number;
  readonly role: "control";
}

export interface ChatTicketContext {
  readonly cwd: string;
  readonly sessionId: string;
  readonly objectiveId?: string;
  readonly objectiveRecordType?: string;
  readonly pluginId?: string | null;
  readonly theaterId?: string;
}

export interface ChatTicketRegistryDeps {
  readonly ttlMs?: number;
  readonly now?: () => number;
  readonly randomTicket?: () => string;
}

export interface ChatTicketRegistry {
  readonly ttlMs: number;
  issue(context: ChatTicketContext): ChatTicket;
  consume(ticket: string | null): ChatTicketContext | null;
  /** Drop every outstanding (unconsumed) ticket for the given session identity. */
  invalidateForSession(sessionId: string): void;
  prune(): void;
}

interface StoredChatTicket {
  readonly expiresAt: number;
  readonly context: ChatTicketContext;
}

const DEFAULT_TICKET_TTL_MS = 10_000;

export function createChatTicketRegistry(deps: ChatTicketRegistryDeps = {}): ChatTicketRegistry {
  const ttlMs = deps.ttlMs ?? DEFAULT_TICKET_TTL_MS;
  const now = deps.now ?? Date.now;
  const randomTicket = deps.randomTicket ?? (() => crypto.randomBytes(32).toString("base64url"));
  const tickets = new Map<string, StoredChatTicket>();

  function issue(context: ChatTicketContext): ChatTicket {
    prune();
    const ticket = randomTicket();
    tickets.set(ticket, { context, expiresAt: now() + ttlMs });
    return { ticket, ttlMs, role: "control" };
  }

  function consume(ticket: string | null): ChatTicketContext | null {
    prune();
    if (!ticket) return null;
    const stored = tickets.get(ticket);
    if (!stored || stored.expiresAt <= now()) {
      tickets.delete(ticket);
      return null;
    }
    tickets.delete(ticket);
    return stored.context;
  }

  function invalidateForSession(sessionId: string): void {
    for (const [ticket, stored] of tickets) {
      if (stored.context.sessionId === sessionId) tickets.delete(ticket);
    }
  }

  function prune(): void {
    const current = now();
    for (const [ticket, stored] of tickets) {
      if (stored.expiresAt <= current) tickets.delete(ticket);
    }
  }

  return { ttlMs, issue, consume, invalidateForSession, prune };
}

export interface ChatUpgradeHandlerDeps {
  readonly tickets: {
    consume(ticket: string | null): ChatTicketContext | null;
  };
  readonly isAuthorized: (req: http.IncomingMessage) => boolean;
  /**
   * 업그레이드 요청이 입장한 접속의 수명. 채팅 소켓은 명령마다 이것을 다시 묻는다.
   * 없으면 채팅 소켓은 끝난 접속으로 열린다(명령 거절) — 수명을 모르는 채로 승인을 받아 주지 않는다.
   */
  readonly requestLifetime?: (req: http.IncomingMessage) => RequestLifetime;
  /** 채팅 티켓이 소켓을 연 뒤 저널을 붙인다. 없으면 업그레이드에서 거절된다. */
  readonly attachChat?: (socket: ChatSocket, context: ChatTicketContext, lifetime: RequestLifetime) => void;
}

export interface ChatUpgradeHandler {
  readonly handleUpgrade: UpgradeHandler;
  close(): void;
}

const ENDED_REQUEST_LIFETIME: RequestLifetime = { isLive: () => false, touch: () => false };

// esbuild가 이 모듈을 node_modules 밖으로 번들해도 ws가 해석되도록, @dotobokuri/fleet-console
// 패키지 기준의 require로 앵커링한다(자세한 배경은 console-require.ts 참고).
const require = resolveConsolePackageRequire(fileURLToPath(import.meta.url), createRequire(import.meta.url));

export function createChatUpgradeHandler(deps: ChatUpgradeHandlerDeps): ChatUpgradeHandler {
  let wsServer: WebSocketServerLike | null = null;

  const handleUpgrade: UpgradeHandler = ({ req, socket, head }) => {
    const url = readUpgradeUrl(req);
    if (!deps.isAuthorized(req)) {
      socket.destroy();
      return true;
    }
    const context = deps.tickets.consume(url.searchParams.get("ticket"));
    if (!context) {
      socket.destroy();
      return true;
    }
    const attachChat = deps.attachChat;
    if (!attachChat) {
      socket.destroy();
      return true;
    }
    // 소켓을 연 요청의 수명을 지금 붙잡는다. 티켓에는 세션이 없고, 소켓이 열린 뒤에는 요청을 다시 볼 수 없다.
    const lifetime = deps.requestLifetime?.(req) ?? ENDED_REQUEST_LIFETIME;
    const server = getWebSocketServer();
    server.handleUpgrade(req, socket, head, (ws) => {
      attachChat(ws, context, lifetime);
    });
    return true;
  };

  function close(): void {
    wsServer?.close();
    wsServer = null;
  }

  return { handleUpgrade, close };

  function getWebSocketServer(): WebSocketServerLike {
    if (wsServer) return wsServer;
    const { WebSocketServer } = require("ws") as {
      readonly WebSocketServer: new (options: { readonly noServer: true }) => WebSocketServerLike;
    };
    wsServer = new WebSocketServer({ noServer: true });
    return wsServer;
  }
}

interface WebSocketServerLike {
  handleUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer, cb: (ws: ChatSocket) => void): void;
  close(): void;
}

function readUpgradeUrl(req: http.IncomingMessage): URL {
  return new URL(req.url ?? "/", "http://127.0.0.1");
}

export interface AgentChatTransport {
  readonly handleUpgrade: UpgradeHandler;
  issueTicket(context: ChatTicketContext): ChatTicket;
  invalidateTicketsForSession(sessionId: string): void;
  bindChatAttach(attach: (socket: ChatSocket, context: ChatTicketContext, lifetime: RequestLifetime) => void): () => void;
  stop(): Promise<void>;
}

export function createAgentChatTransport(ctx: ConsoleRuntimeContext): AgentChatTransport {
  const tickets = createChatTicketRegistry();
  let chatAttach: ((socket: ChatSocket, context: ChatTicketContext, lifetime: RequestLifetime) => void) | null = null;
  const upgrade = createChatUpgradeHandler({
    tickets,
    isAuthorized: ctx.host.security.isTerminalAuthorized,
    ...(ctx.host.requestLifetime ? { requestLifetime: ctx.host.requestLifetime } : {}),
    attachChat: (socket, context, lifetime) => {
      if (!chatAttach) {
        socket.close(1013, "chat_unavailable");
        return;
      }
      chatAttach(socket, context, lifetime);
    },
  });

  return {
    handleUpgrade: upgrade.handleUpgrade,
    issueTicket: (context) => tickets.issue(context),
    invalidateTicketsForSession: (sessionId) => tickets.invalidateForSession(sessionId),
    bindChatAttach: (attach) => {
      chatAttach = attach;
      return () => {
        if (chatAttach === attach) chatAttach = null;
      };
    },
    stop: async () => {
      chatAttach = null;
      upgrade.close();
    },
  };
}
