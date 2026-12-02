import { describe, expect, it, vi } from "vitest";

import { CHROME_BRIDGE_ACTIONS } from "../bridge/chrome.js";
import {
  BRIDGE_BOOTSTRAP_CHANNEL,
  BRIDGE_CALL_CHANNEL,
  BRIDGE_EVENT_CHANNEL,
  CONNECTIONS_BRIDGE_ACTIONS,
  CONNECTIONS_BRIDGE_EVENTS,
  DESKTOP_BRIDGE_EVENTS,
  MAX_SOCKET_OUTGOING_FRAME_BYTES,
  SERVER_ADD_FAILURE_REASONS,
  SHELL_BRIDGE_ACTIONS,
  createBridgeActionRegistry,
  normalizeServerAddReason,
  sanitizeServerAddResult,
} from "../bridge/index.js";
import { DESKTOP_APP_ORIGIN } from "../src/app-scheme.js";
import {
  createScreenBridgeDispatcher,
  type BridgeIpcMainEvent,
  type BridgeIpcMainInvokeEvent,
  type BridgeIpcMainLike,
  type BridgeSenderFrame,
  type BridgeWebContents,
} from "../src/screen-bridge.js";

function createFakeIpcMain() {
  let bootstrapListener: ((event: BridgeIpcMainEvent) => void) | null = null;
  let callListener: ((event: BridgeIpcMainInvokeEvent, action: unknown, args: unknown) => Promise<unknown>) | null = null;

  const ipcMain: BridgeIpcMainLike = {
    on(channel, listener) {
      if (channel === BRIDGE_BOOTSTRAP_CHANNEL) bootstrapListener = listener;
    },
    removeListener(channel, listener) {
      if (channel === BRIDGE_BOOTSTRAP_CHANNEL && bootstrapListener === listener) bootstrapListener = null;
    },
    handle(channel, listener) {
      if (channel === BRIDGE_CALL_CHANNEL) callListener = listener;
    },
    removeHandler(channel) {
      if (channel === BRIDGE_CALL_CHANNEL) callListener = null;
    },
  };

  return {
    ipcMain,
    invokeCall(sender: BridgeWebContents, senderFrame: BridgeSenderFrame | null, action: unknown, args: unknown): Promise<unknown> {
      if (!callListener) throw new Error("no_call_handler");
      return callListener({ sender, senderFrame }, action, args);
    },
  };
}

function createFakeWebContents(url: string) {
  const sent: Array<{ channel: string; payload: unknown }> = [];
  const mainFrame: BridgeSenderFrame = {
    url,
    origin: DESKTOP_APP_ORIGIN,
    send(channel, ...args) {
      sent.push({ channel, payload: args[0] });
    },
  };
  const contents: BridgeWebContents = {
    mainFrame,
    isDestroyed: () => false,
  };
  return { contents, mainFrame, sent };
}

describe("bridge/connections contract, validators, and containment", () => {
  it("enforces the 12-code ServerAddResult allowlist and retryAfterMs policy", () => {
    expect(SERVER_ADD_FAILURE_REASONS).toHaveLength(12);
    for (const code of SERVER_ADD_FAILURE_REASONS) {
      expect(normalizeServerAddReason(code)).toBe(code);
      expect(sanitizeServerAddResult({ ok: false, reason: code })).toEqual({ ok: false, reason: code });
    }

    // Arbitrary server strings collapse to "unreachable".
    expect(normalizeServerAddReason("upstream_internal_error")).toBe("unreachable");
    expect(normalizeServerAddReason(null)).toBe("unreachable");
    expect(sanitizeServerAddResult({ ok: false, reason: "ECONNREFUSED 10.0.0.5:3124", retryAfterMs: 5000 })).toEqual({
      ok: false,
      reason: "unreachable",
    });

    // retryAfterMs is kept only for too_many_attempts and busy with finite non-negative numbers.
    expect(sanitizeServerAddResult({ ok: false, reason: "too_many_attempts", retryAfterMs: 3000 })).toEqual({
      ok: false,
      reason: "too_many_attempts",
      retryAfterMs: 3000,
    });
    expect(sanitizeServerAddResult({ ok: false, reason: "busy", retryAfterMs: 0 })).toEqual({
      ok: false,
      reason: "busy",
      retryAfterMs: 0,
    });
    expect(sanitizeServerAddResult({ ok: false, reason: "busy", retryAfterMs: -10 })).toEqual({
      ok: false,
      reason: "busy",
    });
    expect(sanitizeServerAddResult({ ok: false, reason: "remote_link_rejected", retryAfterMs: 1000 })).toEqual({
      ok: false,
      reason: "remote_link_rejected",
    });

    // Success strips internal `repaired` flag.
    expect(sanitizeServerAddResult({ ok: true, id: "remote-1", repaired: true })).toEqual({
      ok: true,
      id: "remote-1",
    });
  });

  it("validates every connections.* action strictly and blocks invalid args, setClosed(false), and socket field injection", () => {
    // All connections actions forbid detached browser windows.
    for (const spec of Object.values(CONNECTIONS_BRIDGE_ACTIONS)) {
      expect(spec.detachedAllowed).toBe(false);
    }

    // setClosed accepts only `closed: true` (Contract §7.1).
    expect(CONNECTIONS_BRIDGE_ACTIONS.setClosed.validate({ id: "remote-1", closed: true })).toEqual({
      id: "remote-1",
      closed: true,
    });
    expect(CONNECTIONS_BRIDGE_ACTIONS.setClosed.validate({ id: "remote-1", closed: false })).toBeNull();
    expect(CONNECTIONS_BRIDGE_ACTIONS.setClosed.validate({ id: "bad:id", closed: true })).toBeNull();

    // join validates id and exact JoinCause union.
    expect(CONNECTIONS_BRIDGE_ACTIONS.join.validate({ id: "remote-1", cause: "reopen" })).toEqual({
      id: "remote-1",
      cause: "reopen",
    });
    expect(CONNECTIONS_BRIDGE_ACTIONS.join.validate({ id: "remote-1", cause: "forced" })).toBeNull();
    expect(CONNECTIONS_BRIDGE_ACTIONS.join.validate({ id: "..", cause: "open" })).toBeNull();

    // rename trims label, rejects control chars and empty/overlong strings.
    expect(CONNECTIONS_BRIDGE_ACTIONS.rename.validate({ id: "remote-1", label: "  Studio Mac  " })).toEqual({
      id: "remote-1",
      label: "Studio Mac",
    });
    expect(CONNECTIONS_BRIDGE_ACTIONS.rename.validate({ id: "remote-1", label: "bad\nlabel" })).toBeNull();
    expect(CONNECTIONS_BRIDGE_ACTIONS.rename.validate({ id: "remote-1", label: "   " })).toBeNull();

    // socketOpen enforces Contract §7.2 field allowlist per kind (blocks injected channel/ticket).
    expect(
      CONNECTIONS_BRIDGE_ACTIONS.socketOpen.validate({
        id: "remote-1",
        kind: "terminal",
        fields: { cli: "claude", role: "viewer", colorScheme: "dark" },
      }),
    ).toEqual({
      id: "remote-1",
      kind: "terminal",
      fields: { cli: "claude", role: "viewer", colorScheme: "dark" },
    });
    expect(
      CONNECTIONS_BRIDGE_ACTIONS.socketOpen.validate({
        id: "remote-1",
        kind: "chat",
        fields: { objectiveId: "obj-1" },
      }),
    ).toEqual({
      id: "remote-1",
      kind: "chat",
      fields: { objectiveId: "obj-1" },
    });
    expect(
      CONNECTIONS_BRIDGE_ACTIONS.socketOpen.validate({
        id: "remote-1",
        kind: "chat",
        fields: { objectiveId: "obj-1", channel: "evil" },
      }),
    ).toBeNull();
    expect(
      CONNECTIONS_BRIDGE_ACTIONS.socketOpen.validate({
        id: "remote-1",
        kind: "terminal",
        fields: { ticket: "forged" },
      }),
    ).toBeNull();

    // socketSend enforces 256 KiB frame cap for both UTF-8 string and Uint8Array.
    expect(
      CONNECTIONS_BRIDGE_ACTIONS.socketSend.validate({
        socketId: "sock-1",
        data: new Uint8Array(MAX_SOCKET_OUTGOING_FRAME_BYTES),
      }),
    ).not.toBeNull();
    expect(
      CONNECTIONS_BRIDGE_ACTIONS.socketSend.validate({
        socketId: "sock-1",
        data: new Uint8Array(MAX_SOCKET_OUTGOING_FRAME_BYTES + 1),
      }),
    ).toBeNull();
    expect(
      CONNECTIONS_BRIDGE_ACTIONS.socketSend.validate({
        socketId: "sock-1",
        data: "a".repeat(MAX_SOCKET_OUTGOING_FRAME_BYTES + 1),
      }),
    ).toBeNull();

    // socketAck and socketClose enforce numeric/byte bounds.
    expect(CONNECTIONS_BRIDGE_ACTIONS.socketAck.validate({ socketId: "sock-1", bytes: 0 })).toBeNull();
    expect(CONNECTIONS_BRIDGE_ACTIONS.socketAck.validate({ socketId: "sock-1", bytes: 4096 })).toEqual({
      socketId: "sock-1",
      bytes: 4096,
    });
    expect(CONNECTIONS_BRIDGE_ACTIONS.socketClose.validate({ socketId: "sock-1", code: 999 })).toBeNull();
    expect(
      CONNECTIONS_BRIDGE_ACTIONS.socketClose.validate({
        socketId: "sock-1",
        code: 1000,
        reason: "x".repeat(124),
      }),
    ).toBeNull();
    expect(
      CONNECTIONS_BRIDGE_ACTIONS.socketClose.validate({
        socketId: "sock-1",
        code: 1000,
        reason: "normal_close",
      }),
    ).toEqual({ socketId: "sock-1", code: 1000, reason: "normal_close" });
  });

  it("integrates collision-free into ScreenBridgeDispatcher and isolates connections events from detached windows", async () => {
    const combined = createBridgeActionRegistry([
      SHELL_BRIDGE_ACTIONS,
      CONNECTIONS_BRIDGE_ACTIONS,
      CHROME_BRIDGE_ACTIONS,
    ]);
    const handlers: Record<string, (args: unknown) => unknown> = {};
    for (const actionName of combined.keys()) {
      handlers[actionName] = vi.fn(() => ({ ok: true }));
    }

    const ipc = createFakeIpcMain();
    const topicPolicies = new Map(
      Object.values(CONNECTIONS_BRIDGE_EVENTS).map((spec) => [spec.topic, { audience: spec.audience ?? "main" }]),
    );
    const dispatcher = createScreenBridgeDispatcher({
      ipcMain: ipc.ipcMain,
      actions: combined,
      handlers,
      allowedTopics: new Set(Object.keys(DESKTOP_BRIDGE_EVENTS)),
      topicPolicies,
      getBootstrap: () => ({ schemaVersion: 1 }),
    });

    const mainDoc = createFakeWebContents(`${DESKTOP_APP_ORIGIN}/index.html`);
    const detachedDoc = createFakeWebContents(`${DESKTOP_APP_ORIGIN}/browser-window.html`);
    dispatcher.attach(mainDoc.contents, { role: "main", windowId: "win-main" });
    dispatcher.attach(detachedDoc.contents, {
      role: "detached",
      windowId: "win-det",
      surface: { connectionId: "remote-1", surfaceId: "surf-1" },
    });

    // Main screen can call connections.join; detached window is refused.
    await expect(
      ipc.invokeCall(mainDoc.contents, mainDoc.mainFrame, "connections.join", { id: "remote-1", cause: "open" }),
    ).resolves.toEqual({ ok: true });
    await expect(
      ipc.invokeCall(detachedDoc.contents, detachedDoc.mainFrame, "connections.join", { id: "remote-1", cause: "open" }),
    ).rejects.toThrow("bridge_rejected:unauthorized_frame");

    // All 5 connections.* push topics are registered in DESKTOP_BRIDGE_EVENTS and stay main-only.
    for (const topic of Object.keys(CONNECTIONS_BRIDGE_EVENTS)) {
      expect(topic in DESKTOP_BRIDGE_EVENTS).toBe(true);
      dispatcher.emit(topic, { test: true });
    }
    expect(mainDoc.sent.map((m) => (m.payload as { topic: string }).topic)).toEqual(
      Object.keys(CONNECTIONS_BRIDGE_EVENTS),
    );
    expect(detachedDoc.sent).toEqual([]);
    expect(mainDoc.sent.every((m) => m.channel === BRIDGE_EVENT_CHANNEL)).toBe(true);

    dispatcher.dispose();
  });
});
