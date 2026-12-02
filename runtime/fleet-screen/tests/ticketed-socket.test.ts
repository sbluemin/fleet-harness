import { describe, expect, it } from "vitest";

import {
  createSocketOpenError,
  openTicketedSocket,
  type RawSocket,
} from "../connection/index.js";
import { createJsonResponse, flushMicrotasks } from "../connection/testing.js";

class FakeRawSocket implements RawSocket {
  binaryType = "blob";
  readyState: 0 | 1 | 2 | 3;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { readonly data: unknown }) => void) | null = null;
  onclose: ((event: { readonly code?: number; readonly reason?: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  readonly sent: Array<string | ArrayBufferLike | ArrayBufferView> = [];
  readonly closeCalls: Array<{ readonly code?: number; readonly reason?: string }> = [];

  constructor(initialState: 0 | 1 = 0) {
    this.readyState = initialState;
  }

  send(data: string | ArrayBufferLike | ArrayBufferView): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closeCalls.push({ ...(code !== undefined ? { code } : {}), ...(reason !== undefined ? { reason } : {}) });
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({ code: code ?? 1000, reason: reason ?? "" });
  }

  emitOpen(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  emitMessage(data: unknown): void {
    this.onmessage?.({ data });
  }

  emitClose(code: number, reason = ""): void {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }

  emitError(): void {
    this.onerror?.({});
  }
}

describe("openTicketedSocket (contract section 7.2)", () => {
  it("routes terminal and chat ticket paths, adds channel='chat' only for chat, and strips ticket and ttlMs from grant", async () => {
    const requests: Array<{ readonly path: string; readonly body: Readonly<Record<string, string>> }> = [];
    const tickets: string[] = [];

    const termRaw = new FakeRawSocket(0);
    const termPromise = openTicketedSocket(
      {
        async requestTicket(path, body) {
          requests.push({ path, body });
          return createJsonResponse({
            ticket: "tk-term-99",
            ttlMs: 10_000,
            role: "control",
            generation: 1700000000042,
            cli: "claude",
            commodoreId: "cmd-1",
            theaterId: "th-1",
          });
        },
        openWithTicket(ticket) {
          tickets.push(ticket);
          return termRaw;
        },
      },
      "terminal",
      { cli: "claude", commodoreId: "cmd-1", theaterId: "th-1", colorScheme: "dark" },
    );

    await flushMicrotasks();
    expect(tickets).toEqual(["tk-term-99"]);
    expect(termRaw.binaryType).toBe("arraybuffer");
    termRaw.emitOpen();

    const termOpened = await termPromise;
    expect(requests[0]).toEqual({
      path: "/api/v1/standalone-cli/ticket",
      body: { cli: "claude", commodoreId: "cmd-1", theaterId: "th-1", colorScheme: "dark" },
    });
    expect(termOpened.grant).toEqual({
      role: "control",
      generation: 1700000000042,
      cli: "claude",
      commodoreId: "cmd-1",
      theaterId: "th-1",
    });
    expect("ticket" in termOpened.grant).toBe(false);
    expect("ttlMs" in termOpened.grant).toBe(false);

    // Async openWithTicket resolving an already-opened socket (readyState === 1).
    const chatRaw = new FakeRawSocket(1);
    const chatOpened = await openTicketedSocket(
      {
        async requestTicket(path, body) {
          requests.push({ path, body });
          return createJsonResponse({ ticket: "tk-chat-7", ttlMs: 10_000, role: "control" });
        },
        async openWithTicket(ticket) {
          tickets.push(ticket);
          return chatRaw;
        },
      },
      "chat",
      { objectiveId: "obj-7" },
    );
    expect(requests[1]).toEqual({
      path: "/api/v1/agent/ticket",
      body: { objectiveId: "obj-7", channel: "chat" },
    });
    expect(tickets).toEqual(["tk-term-99", "tk-chat-7"]);
    expect(chatOpened.grant).toEqual({ role: "control" });
    expect("ticket" in chatOpened.grant).toBe(false);
    expect("ttlMs" in chatOpened.grant).toBe(false);
  });

  it("maps every row of the contract section 7.2 refusal table to SocketOpenError kind and code", async () => {
    const cases: ReadonlyArray<{
      readonly kind: "terminal" | "chat";
      readonly status: number;
      readonly error: string;
      readonly expectedKind: "refused" | "unreachable";
      readonly expectedCode: string;
    }> = [
      { kind: "terminal", status: 400, error: "invalid_cli", expectedKind: "refused", expectedCode: "invalid_cli" },
      { kind: "terminal", status: 409, error: "theater_required", expectedKind: "refused", expectedCode: "theater_required" },
      { kind: "terminal", status: 404, error: "theater_not_found", expectedKind: "refused", expectedCode: "theater_not_found" },
      { kind: "chat", status: 400, error: "terminal_session_not_found", expectedKind: "refused", expectedCode: "terminal_session_not_found" },
      { kind: "chat", status: 404, error: "terminal_session_not_found", expectedKind: "refused", expectedCode: "terminal_session_not_found" },
      { kind: "chat", status: 409, error: "objectiveRecord_busy", expectedKind: "refused", expectedCode: "objectiveRecord_busy" },
      { kind: "chat", status: 409, error: "chat_not_active", expectedKind: "refused", expectedCode: "chat_not_active" },
      { kind: "chat", status: 404, error: "unavailable", expectedKind: "refused", expectedCode: "unavailable" },
      { kind: "terminal", status: 403, error: "monitoring_read_only", expectedKind: "refused", expectedCode: "monitoring_read_only" },
      { kind: "chat", status: 403, error: "monitoring_read_only", expectedKind: "refused", expectedCode: "monitoring_read_only" },
      { kind: "terminal", status: 401, error: "unauthorized", expectedKind: "unreachable", expectedCode: "unauthorized" },
      { kind: "chat", status: 401, error: "unauthorized", expectedKind: "unreachable", expectedCode: "unauthorized" },
      { kind: "terminal", status: 503, error: "console_starting", expectedKind: "unreachable", expectedCode: "console_starting" },
      { kind: "chat", status: 503, error: "console_starting", expectedKind: "unreachable", expectedCode: "console_starting" },
      { kind: "terminal", status: 503, error: "archive_recovery_required", expectedKind: "unreachable", expectedCode: "archive_recovery_required" },
      { kind: "chat", status: 503, error: "archive_recovery_required", expectedKind: "unreachable", expectedCode: "archive_recovery_required" },
    ];

    for (const row of cases) {
      let openCalled = false;
      await expect(
        openTicketedSocket(
          {
            async requestTicket() {
              return createJsonResponse({ error: row.error }, row.status);
            },
            openWithTicket() {
              openCalled = true;
              return new FakeRawSocket(1);
            },
          },
          row.kind,
          row.kind === "chat" ? { objectiveId: "obj-1" } : { cli: "claude" },
        ),
      ).rejects.toMatchObject({
        name: "SocketOpenError",
        kind: row.expectedKind,
        code: row.expectedCode,
      });
      expect(openCalled).toBe(false);
    }

    // Network error, invalid ticket payload, upgrade drop, and relay-busy rejection.
    await expect(
      openTicketedSocket(
        {
          async requestTicket() {
            throw new TypeError("Failed to fetch");
          },
          openWithTicket: () => new FakeRawSocket(1),
        },
        "terminal",
        {},
      ),
    ).rejects.toMatchObject({ name: "SocketOpenError", kind: "unreachable", code: null });

    await expect(
      openTicketedSocket(
        {
          async requestTicket() {
            return createJsonResponse({ role: "control" }, 200);
          },
          openWithTicket: () => new FakeRawSocket(1),
        },
        "chat",
        { objectiveId: "obj-1" },
      ),
    ).rejects.toMatchObject({ name: "SocketOpenError", kind: "unreachable", code: "invalid_ticket" });

    const droppedRaw = new FakeRawSocket(0);
    const dropPromise = openTicketedSocket(
      {
        async requestTicket() {
          return createJsonResponse({ ticket: "tk-drop", ttlMs: 10_000, role: "control" }, 200);
        },
        openWithTicket: () => droppedRaw,
      },
      "chat",
      { objectiveId: "obj-1" },
    );
    await flushMicrotasks();
    droppedRaw.emitClose(1006, "");
    await expect(dropPromise).rejects.toMatchObject({ name: "SocketOpenError", kind: "unreachable", code: null });

    await expect(
      openTicketedSocket(
        {
          async requestTicket() {
            return createJsonResponse({ ticket: "tk-busy", ttlMs: 10_000, role: "control" }, 200);
          },
          async openWithTicket() {
            throw createSocketOpenError("unreachable", "busy");
          },
        },
        "terminal",
        {},
      ),
    ).rejects.toMatchObject({ name: "SocketOpenError", kind: "unreachable", code: "busy" });
  });

  it("preserves exact order of pre-handler frames and close regardless of handler assignment order", async () => {
    // 1. onclose set BEFORE onmessage: buffered binary/text frames still deliver before close.
    const raw1 = new FakeRawSocket(0);
    const p1 = openTicketedSocket(
      {
        async requestTicket() {
          return createJsonResponse({ ticket: "tk-buf-1", ttlMs: 10_000, role: "control" });
        },
        openWithTicket: () => raw1,
      },
      "terminal",
      { cli: "claude" },
    );
    await flushMicrotasks();
    raw1.emitOpen();
    // Emit synchronously right after onopen, before the awaiting caller resumes.
    raw1.emitMessage(new Uint8Array([1, 2, 3, 4]));
    raw1.emitMessage("{\"type\":\"replay_end\"}");
    raw1.emitError();
    raw1.emitClose(4001, "terminal_closed");

    const opened1 = await p1;
    const order1: string[] = [];
    opened1.socket.onclose = (ev) => order1.push(`close:${ev.code}:${ev.reason}`);
    opened1.socket.onmessage = (ev) => {
      if (typeof ev.data === "string") {
        order1.push(`text:${ev.data}`);
      } else {
        expect(ev.data).toBeInstanceOf(ArrayBuffer);
        order1.push(`bin:${ev.data.byteLength}`);
      }
    };
    opened1.socket.onerror = () => order1.push("error");
    expect(order1).toEqual([
      "bin:4",
      "text:{\"type\":\"replay_end\"}",
      "close:4001:terminal_closed",
      "error",
    ]);

    // 2. onclose set without ever setting onmessage: microtask fallback still delivers close.
    const raw2 = new FakeRawSocket(0);
    const p2 = openTicketedSocket(
      {
        async requestTicket() {
          return createJsonResponse({ ticket: "tk-buf-2", ttlMs: 10_000, role: "control" });
        },
        openWithTicket: () => raw2,
      },
      "chat",
      { objectiveId: "obj-1" },
    );
    await flushMicrotasks();
    raw2.emitOpen();
    raw2.emitMessage("early");
    raw2.emitClose(4003, "session_ended");

    const opened2 = await p2;
    const closes: Array<{ readonly code: number; readonly reason: string }> = [];
    opened2.socket.onclose = (ev) => closes.push(ev);
    await flushMicrotasks();
    expect(closes).toEqual([{ code: 4003, reason: "session_ended" }]);
  });
});
