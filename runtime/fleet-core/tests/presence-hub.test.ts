import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";

import {
  EVENTS_TICKET_PATH,
  EVENTS_WS_PATH,
  parseConsoleEventFrame,
} from "@fleet-console/protocol/foundation/events/contract";
import {
  PRESENCE_EVENTS,
  PRESENCE_NEGOTIATION_HEADER,
  PRESENCE_PROTOCOL_VERSION,
  parsePresenceDevicesPayload,
} from "@fleet-console/protocol/foundation/presence/contract";
import { createConsoleServer, type ConsoleServer } from "../core/host/bootstrap/server.js";
import { createPresenceHub, type PresenceConnectionContext } from "../core/host/transport/presence-hub.js";

interface RecordedFrame {
  readonly event: string;
  readonly payload: unknown;
}

class FakeClock {
  nowMs = 1_000;
  private nextTimerId = 1;
  private readonly timers = new Map<number, { readonly at: number; readonly cb: () => void }>();

  now = (): number => this.nowMs;

  setTimer = (cb: () => void, delayMs: number): number => {
    const id = this.nextTimerId++;
    this.timers.set(id, { at: this.nowMs + delayMs, cb });
    return id;
  };

  clearTimer = (id: unknown): void => {
    if (typeof id === "number") this.timers.delete(id);
  };

  advance(ms: number): void {
    this.nowMs += ms;
    while (true) {
      let earliestId: number | null = null;
      let earliestAt = Infinity;
      for (const [id, timer] of this.timers) {
        if (timer.at <= this.nowMs && timer.at < earliestAt) {
          earliestId = id;
          earliestAt = timer.at;
        }
      }
      if (earliestId === null) break;
      const entry = this.timers.get(earliestId)!;
      this.timers.delete(earliestId);
      entry.cb();
    }
  }
}

function createFakeClient(
  hub: ReturnType<typeof createPresenceHub>,
  overrides: Partial<PresenceConnectionContext> = {},
) {
  const frames: RecordedFrame[] = [];
  let live = true;
  let congested = false;
  const socketId = hub.register({
    audience: "local",
    sessionHandle: null,
    pairingId: null,
    access: null,
    kind: "browser",
    profileKey: "prof_12345678",
    deviceName: "Workstation",
    send: (event, payload) => { frames.push({ event, payload }); },
    isLive: () => live,
    isCongested: () => congested,
    ...overrides,
  });
  return {
    socketId,
    frames,
    send(event: string, data: unknown) {
      hub.handleMessage(socketId, JSON.stringify({ event, data }));
    },
    setLive(next: boolean) {
      live = next;
    },
    setCongested(next: boolean) {
      congested = next;
    },
    lastDevices() {
      for (let i = frames.length - 1; i >= 0; i -= 1) {
        if (frames[i]!.event === PRESENCE_EVENTS.devices) {
          return frames[i]!.payload as { rev: number; selfId: string; devices: Array<{ id: string; name: string; kind: string; state: string }> };
        }
      }
      return null;
    },
    ofEvent(event: string) {
      return frames.filter((f) => f.event === event);
    },
    clearFrames() {
      frames.length = 0;
    },
  };
}

describe("presence-hub server boundaries", () => {
  it("groups multi-tab windows, switches representative cleanly, and applies 30s grace only on normal disconnect", () => {
    const clock = new FakeClock();
    const hub = createPresenceHub({
      canViewTarget: (_ctx, target) => target === "objective:obj-1",
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });

    // Two remote tabs with the same pairingId but different profileKeys must merge into one device.
    const tab1 = createFakeClient(hub, {
      audience: "remote",
      sessionHandle: "sess-a",
      pairingId: "pair-a",
      access: "full",
      kind: "browser",
      profileKey: "profile_one_1234",
      deviceName: "Remote Browser",
    });
    const tab2 = createFakeClient(hub, {
      audience: "remote",
      sessionHandle: "sess-a",
      pairingId: "pair-a",
      access: "full",
      kind: "browser",
      profileKey: "profile_two_5678",
      deviceName: "Remote Browser",
    });
    const local = createFakeClient(hub, {
      audience: "local",
      kind: "desktop",
      deviceName: "Host Desktop",
    });

    expect(parsePresenceDevicesPayload(tab1.lastDevices()).status).toBe("apply");
    expect(tab1.lastDevices()!.selfId).toBe(tab2.lastDevices()!.selfId);
    expect(local.lastDevices()!.devices).toHaveLength(2);

    // tab1 becomes representative and joins objective:obj-1 with local.
    tab1.send(PRESENCE_EVENTS.activity, { v: 1, seq: 1, surface: "flow", target: "objective:obj-1", mode: "viewing" });
    local.send(PRESENCE_EVENTS.activity, { v: 1, seq: 1, surface: "browser", target: "objective:obj-1", mode: "viewing" });

    // Same target across different surfaces enables audience on each representative socket.
    expect(tab1.ofEvent(PRESENCE_EVENTS.audience).at(-1)?.payload).toEqual({
      v: 1,
      surface: "flow",
      target: "objective:obj-1",
      enabled: true,
    });
    expect(tab2.ofEvent(PRESENCE_EVENTS.audience)).toHaveLength(0);

    // Closing non-representative tab2 keeps device online without clearing activity.
    local.clearFrames();
    hub.disconnect(tab2.socketId);
    expect(local.ofEvent(PRESENCE_EVENTS.devices)).toHaveLength(0);

    // Closing last tab1 marks device away immediately, clears activity/cursor, and disables audience.
    hub.disconnect(tab1.socketId);
    const awayRow = local.lastDevices()!.devices.find((d) => d.id === tab1.lastDevices()!.selfId);
    expect(awayRow?.state).toBe("away");
    expect(local.ofEvent(PRESENCE_EVENTS.audience).at(-1)?.payload).toMatchObject({ target: "objective:obj-1", enabled: false });

    // Reconnect before 30s reuses the same device id and returns to online.
    clock.advance(29_000);
    const returned = createFakeClient(hub, {
      audience: "remote",
      sessionHandle: "sess-a2",
      pairingId: "pair-a",
      access: "full",
      kind: "browser",
      deviceName: "Remote Browser",
    });
    expect(returned.lastDevices()!.selfId).toBe(tab1.lastDevices()!.selfId);
    clock.advance(5_000);
    expect(local.lastDevices()!.devices.find((d) => d.id === returned.lastDevices()!.selfId)?.state).toBe("online");

    // Revoking session removes device immediately (no 30s grace).
    returned.send(PRESENCE_EVENTS.activity, { v: 1, seq: 1, surface: "flow", target: "objective:obj-1", mode: "viewing" });
    expect(local.ofEvent(PRESENCE_EVENTS.audience).at(-1)?.payload).toMatchObject({ enabled: true });
    hub.revokeSession("sess-a2");
    expect(local.ofEvent(PRESENCE_EVENTS.audience).at(-1)?.payload).toMatchObject({ enabled: false });
    expect(local.lastDevices()!.devices).toHaveLength(1);

    // Pairing revocation during away grace period also removes device immediately.
    const pairB = createFakeClient(hub, {
      audience: "remote",
      sessionHandle: "sess-b",
      pairingId: "pair-b",
      access: "full",
      kind: "browser",
      deviceName: "Pair B",
    });
    const pairBId = pairB.lastDevices()!.selfId;
    hub.disconnect(pairB.socketId);
    expect(local.lastDevices()!.devices.find((d) => d.id === pairBId)?.state).toBe("away");
    hub.revokePairing("pair-b");
    expect(local.lastDevices()!.devices.find((d) => d.id === pairBId)).toBeUndefined();
    hub.dispose();
  });

  it("isolates mobile and monitoring connections to device lists only", () => {
    const hub = createPresenceHub({
      canViewTarget: () => true,
    });

    const host = createFakeClient(hub, { audience: "local", kind: "desktop", deviceName: "Host" });
    const peer = createFakeClient(hub, { audience: "local", kind: "browser", profileKey: "peer_browser_1", deviceName: "Browser" });
    const ios = createFakeClient(hub, {
      audience: "remote",
      sessionHandle: "sess-ios",
      pairingId: "pair-ios",
      access: "full",
      kind: "ios",
      deviceName: "iPhone",
    });
    const monitoring = createFakeClient(hub, {
      audience: "remote",
      sessionHandle: "sess-mon",
      pairingId: "pair-mon",
      access: "monitoring",
      kind: "browser",
      deviceName: "Monitor",
    });

    // Clear initial device frames to inspect subsequent broadcasts cleanly.
    ios.clearFrames();
    monitoring.clearFrames();

    host.send(PRESENCE_EVENTS.activity, { v: 1, seq: 1, surface: "flow", target: "objective:obj-1", mode: "viewing" });
    peer.send(PRESENCE_EVENTS.activity, { v: 1, seq: 1, surface: "flow", target: "objective:obj-1", mode: "viewing" });
    host.send(PRESENCE_EVENTS.cursor, { v: 1, seq: 2, surface: "flow", target: "objective:obj-1", anchor: "section:brief", point: { u: 0.2, v: 0.3 }, visible: true });
    host.send(PRESENCE_EVENTS.click, { v: 1, seq: 3, surface: "flow", target: "objective:obj-1", anchor: "section:brief", point: { u: 0.2, v: 0.3 } });

    expect(peer.ofEvent(PRESENCE_EVENTS.cursor)).toHaveLength(1);
    expect(peer.ofEvent(PRESENCE_EVENTS.click)).toHaveLength(1);
    expect(ios.frames).toHaveLength(0);
    expect(monitoring.frames).toHaveLength(0);

    // Inbound detailed messages from mobile/monitoring are dropped.
    ios.send(PRESENCE_EVENTS.activity, { v: 1, seq: 1, surface: "flow", target: "objective:obj-1", mode: "viewing" });
    monitoring.send(PRESENCE_EVENTS.cursor, { v: 1, seq: 1, surface: "flow", target: "objective:obj-1", anchor: "section:brief", point: { u: 0.5, v: 0.5 }, visible: true });
    expect(hub.diagnostics().dropped.forbidden_kind).toBe(2);
    hub.dispose();
  });

  it("enforces target/anchor authorization, board card membership, invalidation, and rate limits", () => {
    const clock = new FakeClock();
    const hub = createPresenceHub({
      canViewTarget: (_ctx, target) => target === "board:cmd-a" || target === "review:all",
      canUseAnchor: (_ctx, target, anchor) => target === "board:cmd-a" && anchor === "card:card-in-a",
      now: clock.now,
    });

    const a = createFakeClient(hub, { audience: "local", kind: "desktop", deviceName: "A" });
    const b = createFakeClient(hub, { audience: "local", kind: "browser", profileKey: "browser_b_1234", deviceName: "B" });

    // Unauthorized target is dropped.
    a.send(PRESENCE_EVENTS.activity, { v: 1, seq: 1, surface: "flow", target: "tab:t1:1", mode: "viewing" });
    expect(hub.diagnostics().dropped.unauthorized_target).toBe(1);

    // Valid board target with client-supplied deviceId is rejected.
    a.send(PRESENCE_EVENTS.activity, { v: 1, seq: 2, deviceId: "spoof", surface: "flow", target: "board:cmd-a", mode: "viewing" });
    expect(hub.diagnostics().dropped.invalid_payload).toBe(1);

    // Outer envelope with extra field is rejected.
    hub.handleMessage(a.socketId, JSON.stringify({ event: PRESENCE_EVENTS.activity, data: { v: 1, seq: 3, surface: "flow", target: "board:cmd-a", mode: "viewing" }, extra: true }));
    expect(hub.diagnostics().dropped.invalid_payload).toBe(2);

    a.send(PRESENCE_EVENTS.activity, { v: 1, seq: 3, surface: "flow", target: "board:cmd-a", mode: "viewing" });
    b.send(PRESENCE_EVENTS.activity, { v: 1, seq: 1, surface: "flow", target: "board:cmd-a", mode: "viewing" });
    b.clearFrames();

    // Card belonging to another board is rejected.
    a.send(PRESENCE_EVENTS.cursor, { v: 1, seq: 4, surface: "flow", target: "board:cmd-a", anchor: "card:card-in-b", point: { u: 0.1, v: 0.2 }, visible: true });
    expect(hub.diagnostics().dropped.unauthorized_anchor).toBe(1);
    expect(b.ofEvent(PRESENCE_EVENTS.cursor)).toHaveLength(0);

    // Stale seq is dropped.
    a.send(PRESENCE_EVENTS.cursor, { v: 1, seq: 4, surface: "flow", target: "board:cmd-a", anchor: "card:card-in-a", point: { u: 0.1, v: 0.2 }, visible: true });
    expect(hub.diagnostics().dropped.stale_seq).toBe(1);

    // Valid card cursor succeeds; rate limit caps at 12/s.
    let seq = 5;
    for (let i = 0; i < 15; i += 1) {
      a.send(PRESENCE_EVENTS.cursor, { v: 1, seq: seq++, surface: "flow", target: "board:cmd-a", anchor: "card:card-in-a", point: { u: 0.5, v: 0.5 }, visible: true });
    }
    expect(b.ofEvent(PRESENCE_EVENTS.cursor)).toHaveLength(12);
    expect(hub.diagnostics().dropped.rate_limited).toBe(3);

    a.send(PRESENCE_EVENTS.cursor, { v: 1, seq: seq++, surface: "flow", target: "board:cmd-a", visible: false });
    expect(b.ofEvent(PRESENCE_EVENTS.cursor)).toHaveLength(12);

    // Moving representative to unauthorized target clears old activity and audience.
    clock.advance(1_050);
    a.send(PRESENCE_EVENTS.activity, { v: 1, seq: seq++, surface: "flow", target: "tab:forbidden:1", mode: "viewing" });
    expect(b.ofEvent(PRESENCE_EVENTS.audience).at(-1)?.payload).toMatchObject({ target: "board:cmd-a", enabled: false });

    // Target invalidation clears remaining audience and emits hidden cursor.
    hub.invalidateTarget("board:cmd-a");
    expect(hub.diagnostics()).not.toHaveProperty("names");
    hub.dispose();
  });

  it("ignores late idle from non-representative tab, coalesces rate-limited activity, and filters activity by receiver permission", () => {
    const clock = new FakeClock();
    const hub = createPresenceHub({
      canViewTarget: (ctx, target) => target === "objective:shared" || (target === "objective:restricted" && ctx.deviceName !== "Limited"),
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });

    const tab1 = createFakeClient(hub, { audience: "local", kind: "browser", profileKey: "same_prof_1234", deviceName: "Owner" });
    const tab2 = createFakeClient(hub, { audience: "local", kind: "browser", profileKey: "same_prof_1234", deviceName: "Owner" });
    const limited = createFakeClient(hub, { audience: "local", kind: "browser", profileKey: "lim_prof_5678", deviceName: "Limited" });
    limited.clearFrames();

    // Active tab1 enters restricted target; limited receiver must not receive it.
    tab1.send(PRESENCE_EVENTS.activity, { v: 1, seq: 1, surface: "flow", target: "objective:restricted", mode: "viewing" });
    expect(limited.ofEvent(PRESENCE_EVENTS.activity)).toHaveLength(0);

    // Late idle from non-representative tab2 must not steal focus or clear tab1.
    tab2.send(PRESENCE_EVENTS.activity, { v: 1, seq: 1, surface: "flow", target: null, mode: "idle" });
    expect(limited.ofEvent(PRESENCE_EVENTS.activity)).toHaveLength(0);

    // Newly joined limited client must not receive restricted latestActivity either.
    const lateLimited = createFakeClient(hub, { audience: "local", kind: "browser", profileKey: "lim2_prof_9999", deviceName: "Limited" });
    expect(lateLimited.ofEvent(PRESENCE_EVENTS.activity)).toHaveLength(0);

    // Rapid valid activity transitions hit 2/s limit; latest transition coalesces and flushes after cooldown.
    tab1.send(PRESENCE_EVENTS.activity, { v: 1, seq: 2, surface: "flow", target: "objective:shared", mode: "viewing" });
    tab1.send(PRESENCE_EVENTS.activity, { v: 1, seq: 3, surface: "flow", target: "objective:shared", mode: "editing" });
    expect(limited.ofEvent(PRESENCE_EVENTS.activity)).toHaveLength(1);
    clock.advance(1_050);
    expect(limited.ofEvent(PRESENCE_EVENTS.activity).at(-1)?.payload).toMatchObject({ target: "objective:shared", mode: "editing" });

    // The panel releases after the separate window has claimed the same target.
    // The claim is still queued behind the two updates in this time window.
    tab1.send(PRESENCE_EVENTS.activity, { v: 1, seq: 4, surface: "flow", target: "objective:shared", mode: "viewing" });
    tab2.send(PRESENCE_EVENTS.activity, { v: 1, seq: 2, surface: "flow", target: "objective:shared", mode: "editing" });
    tab1.send(PRESENCE_EVENTS.activity, { v: 1, seq: 5, surface: "flow", target: null, mode: "idle" });
    expect(limited.ofEvent(PRESENCE_EVENTS.activity).at(-1)?.payload).toMatchObject({ mode: "viewing" });
    clock.advance(1_050);
    expect(limited.ofEvent(PRESENCE_EVENTS.activity).at(-1)?.payload).toMatchObject({ target: "objective:shared", mode: "editing" });

    // In reverse, a window that releases its own pending claim must not take over later.
    tab2.send(PRESENCE_EVENTS.activity, { v: 1, seq: 3, surface: "flow", target: "objective:shared", mode: "viewing" });
    tab1.send(PRESENCE_EVENTS.activity, { v: 1, seq: 6, surface: "flow", target: "objective:shared", mode: "editing" });
    tab1.send(PRESENCE_EVENTS.activity, { v: 1, seq: 7, surface: "flow", target: null, mode: "idle" });
    clock.advance(1_050);
    expect(limited.ofEvent(PRESENCE_EVENTS.activity).at(-1)?.payload).toMatchObject({ target: "objective:shared", mode: "viewing" });

    // If both release during a handoff, the old activity must not stick.
    tab2.send(PRESENCE_EVENTS.activity, { v: 1, seq: 4, surface: "flow", target: "objective:shared", mode: "editing" });
    tab2.send(PRESENCE_EVENTS.activity, { v: 1, seq: 5, surface: "flow", target: "objective:shared", mode: "viewing" });
    tab1.send(PRESENCE_EVENTS.activity, { v: 1, seq: 8, surface: "flow", target: "objective:shared", mode: "editing" });
    tab2.send(PRESENCE_EVENTS.activity, { v: 1, seq: 6, surface: "flow", target: null, mode: "idle" });
    hub.disconnect(tab1.socketId);
    clock.advance(1_050);
    expect(limited.ofEvent(PRESENCE_EVENTS.activity).at(-1)?.payload).toMatchObject({ target: null, mode: "idle" });
    hub.dispose();
  });

  it("coalesces cursors to latest-wins and drops clicks under congestion without replay", () => {
    const hub = createPresenceHub({
      canViewTarget: () => true,
    });

    const a = createFakeClient(hub, { audience: "local", kind: "desktop", deviceName: "A" });
    const b = createFakeClient(hub, { audience: "local", kind: "browser", profileKey: "browser_b_1234", deviceName: "B" });

    a.send(PRESENCE_EVENTS.activity, { v: 1, seq: 1, surface: "flow", target: "objective:obj-1", mode: "viewing" });
    b.send(PRESENCE_EVENTS.activity, { v: 1, seq: 1, surface: "flow", target: "objective:obj-1", mode: "viewing" });
    b.clearFrames();

    b.setCongested(true);
    a.send(PRESENCE_EVENTS.cursor, { v: 1, seq: 2, surface: "flow", target: "objective:obj-1", anchor: "section:brief", point: { u: 0.1, v: 0.1 }, visible: true });
    a.send(PRESENCE_EVENTS.cursor, { v: 1, seq: 3, surface: "flow", target: "objective:obj-1", anchor: "section:brief", point: { u: 0.9, v: 0.8 }, visible: true });
    a.send(PRESENCE_EVENTS.click, { v: 1, seq: 4, surface: "flow", target: "objective:obj-1", anchor: "section:brief", point: { u: 0.9, v: 0.8 } });
    expect(b.ofEvent(PRESENCE_EVENTS.cursor)).toHaveLength(0);
    expect(b.ofEvent(PRESENCE_EVENTS.click)).toHaveLength(0);

    b.setCongested(false);
    hub.flushPendingCursors();
    expect(b.ofEvent(PRESENCE_EVENTS.cursor)).toHaveLength(1);
    expect(b.ofEvent(PRESENCE_EVENTS.cursor)[0]!.payload).toMatchObject({ point: { u: 0.9, v: 0.8 }, visible: true });
    expect(b.ofEvent(PRESENCE_EVENTS.click)).toHaveLength(0);

    // Newly joined client receives latest activity only — no replayed cursor or click.
    const c = createFakeClient(hub, { audience: "local", kind: "browser", profileKey: "browser_c_1234", deviceName: "C" });
    expect(c.ofEvent(PRESENCE_EVENTS.devices)).toHaveLength(1);
    expect(c.ofEvent(PRESENCE_EVENTS.activity)).toHaveLength(2);
    expect(c.ofEvent(PRESENCE_EVENTS.cursor)).toHaveLength(0);
    expect(c.ofEvent(PRESENCE_EVENTS.click)).toHaveLength(0);
    expect(PRESENCE_PROTOCOL_VERSION).toBe(1);
    hub.dispose();
  });
});

const liveServers: ConsoleServer[] = [];
const liveTempDirs: string[] = [];

afterEach(async () => {
  while (liveServers.length > 0) await liveServers.pop()!.stop();
  while (liveTempDirs.length > 0) fs.rmSync(liveTempDirs.pop()!, { recursive: true, force: true });
});

async function postTicket(origin: string, headers: Record<string, string> = {}): Promise<string> {
  const url = new URL(`${origin}${EVENTS_TICKET_PATH}`);
  return await new Promise((resolve, reject) => {
    const req = http.request(
      url,
      {
        method: "POST",
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
          ...headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          if (res.statusCode !== 200) {
            reject(new Error(`ticket failed: ${res.statusCode}`));
            return;
          }
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { ticket: string };
          resolve(body.ticket);
        });
      },
    );
    req.once("error", reject);
    req.end("{}");
  });
}

async function openEventSocket(origin: string, headers: Record<string, string> = {}) {
  const ticket = await postTicket(origin, headers);
  const wsUrl = `${origin.replace(/^http:/, "ws:")}${EVENTS_WS_PATH}?ticket=${encodeURIComponent(ticket)}`;
  const frames: Array<{ event: string; data: unknown }> = [];
  const ws = new WebSocket(wsUrl, { headers: { Origin: origin } });
  ws.on("message", (raw) => {
    const parsed = parseConsoleEventFrame(typeof raw === "string" ? raw : raw.toString("utf8"));
    if (parsed) frames.push({ event: parsed.event, data: JSON.parse(parsed.data) });
  });
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  return { ws, frames };
}

async function waitFor<T>(fn: () => T | undefined, timeoutMs = 3_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = fn();
    if (value !== undefined) return value;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error("timed out waiting for condition");
}

describe("presence real WebSocket boundary", () => {
  it("isolates unnegotiated sockets, negotiates desktop/browser devices, and enforces target allowlist over live WS", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-presence-ws-"));
    liveTempDirs.push(dir);
    const server = createConsoleServer({
      port: 0,
      dataDir: path.join(dir, "fleet-data"),
      version: "test",
    });
    liveServers.push(server);
    const endpoint = await server.start({ dir, lockFile: path.join(dir, "console.lock") });
    const origin = new URL(endpoint).origin;

    const unnegotiated = await openEventSocket(origin);
    const desktop = await openEventSocket(origin, { [PRESENCE_NEGOTIATION_HEADER]: "1/desktop" });
    const browser = await openEventSocket(origin, { [PRESENCE_NEGOTIATION_HEADER]: "1/browser;key=real_prof_1234" });

    try {
      const desktopDevices = await waitFor(() =>
        desktop.frames
          .filter((f) => f.event === PRESENCE_EVENTS.devices)
          .map((f) => f.data as { rev: number; selfId: string; devices: Array<{ id: string; kind: string; state: string }> })
          .find((d) => d.devices.length === 2),
      );
      expect(parsePresenceDevicesPayload(desktopDevices).status).toBe("apply");
      expect(unnegotiated.frames.filter((f) => f.event.startsWith("presence:"))).toHaveLength(0);

      // Unauthorized target is dropped server-side.
      desktop.ws.send(JSON.stringify({
        event: PRESENCE_EVENTS.activity,
        data: { v: 1, seq: 1, surface: "browser", target: "tab:t1:1", mode: "viewing" },
      }));

      // Verifiable target `board:unified` is relayed and enables audience when both join.
      desktop.ws.send(JSON.stringify({
        event: PRESENCE_EVENTS.activity,
        data: { v: 1, seq: 2, surface: "flow", target: "board:unified", mode: "viewing" },
      }));
      browser.ws.send(JSON.stringify({
        event: PRESENCE_EVENTS.activity,
        data: { v: 1, seq: 1, surface: "flow", target: "board:unified", mode: "viewing" },
      }));

      const enabledAudience = await waitFor(() =>
        desktop.frames.find((f) => f.event === PRESENCE_EVENTS.audience && (f.data as { enabled?: boolean }).enabled === true),
      );
      expect(enabledAudience.data).toEqual({
        v: 1,
        surface: "flow",
        target: "board:unified",
        enabled: true,
      });
      expect(browser.frames.some((f) => f.event === PRESENCE_EVENTS.activity && (f.data as { target?: string }).target === "tab:t1:1")).toBe(false);
      expect(unnegotiated.frames.filter((f) => f.event.startsWith("presence:"))).toHaveLength(0);
    } finally {
      unnegotiated.ws.close();
      desktop.ws.close();
      browser.ws.close();
    }
  });

  it("limits World presence to known rooms, mailboxes and live signposts", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-presence-world-ws-"));
    liveTempDirs.push(dir);
    const server = createConsoleServer({
      port: 0,
      dataDir: path.join(dir, "fleet-data"),
      version: "test",
    });
    liveServers.push(server);
    const endpoint = await server.start({ dir, lockFile: path.join(dir, "console.lock") });
    const origin = new URL(endpoint).origin;

    const createCommodore = async (alias: string) => {
      const res = await fetch(`${origin}/api/v1/commodore/create`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ alias }),
      });
      expect(res.status).toBe(200);
      return (await res.json() as { commodoreId: string }).commodoreId;
    };

    const commodoreId = await createCommodore("World Anchor Commodore");
    const desktop = await openEventSocket(origin, { [PRESENCE_NEGOTIATION_HEADER]: "1/desktop" });
    const browser = await openEventSocket(origin, { [PRESENCE_NEGOTIATION_HEADER]: "1/browser;key=world_prof_1234" });

    try {
      await waitFor(() =>
        desktop.frames
          .filter((f) => f.event === PRESENCE_EVENTS.devices)
          .map((f) => f.data as { devices: unknown[] })
          .find((d) => d.devices.length === 2),
      );

      // Unknown room and mailbox IDs remain denied.
      desktop.ws.send(JSON.stringify({
        event: PRESENCE_EVENTS.activity,
        data: { v: 1, seq: 3, surface: "world", target: "world:other", mode: "viewing" },
      }));
      browser.ws.send(JSON.stringify({
        event: PRESENCE_EVENTS.activity,
        data: { v: 1, seq: 2, surface: "world", target: "mailbox:other", mode: "viewing" },
      }));

      // Both peers enter `world:main`.
      desktop.ws.send(JSON.stringify({
        event: PRESENCE_EVENTS.activity,
        data: { v: 1, seq: 4, surface: "world", target: "world:main", mode: "viewing" },
      }));
      browser.ws.send(JSON.stringify({
        event: PRESENCE_EVENTS.activity,
        data: { v: 1, seq: 3, surface: "world", target: "world:main", mode: "viewing" },
      }));
      const worldAudience = await waitFor(() =>
        desktop.frames.find((f) => f.event === PRESENCE_EVENTS.audience && (f.data as { target?: string; enabled?: boolean }).target === "world:main" && (f.data as { enabled?: boolean }).enabled === true),
      );
      expect(worldAudience.data).toEqual({
        v: 1,
        surface: "world",
        target: "world:main",
        enabled: true,
      });
      expect(browser.frames.some((f) => f.event === PRESENCE_EVENTS.activity && (f.data as { target?: string }).target === "world:other")).toBe(false);
      expect(desktop.frames.some((f) => f.event === PRESENCE_EVENTS.activity && (f.data as { target?: string }).target === "mailbox:other")).toBe(false);

      // Invalid/missing signposts are dropped; static and live commodore signposts relay.
      desktop.ws.send(JSON.stringify({
        event: PRESENCE_EVENTS.cursor,
        data: { v: 1, seq: 5, surface: "world", target: "world:main", anchor: "signpost:nonexistent", point: { u: 0.5, v: 0.5 }, visible: true },
      }));
      desktop.ws.send(JSON.stringify({
        event: PRESENCE_EVENTS.cursor,
        data: { v: 1, seq: 6, surface: "world", target: "world:main", anchor: "signpost:village.missing-id", point: { u: 0.5, v: 0.5 }, visible: true },
      }));
      desktop.ws.send(JSON.stringify({
        event: PRESENCE_EVENTS.cursor,
        data: { v: 1, seq: 7, surface: "world", target: "world:main", anchor: "signpost:commander.missing-id", point: { u: 0.5, v: 0.5 }, visible: true },
      }));
      desktop.ws.send(JSON.stringify({
        event: PRESENCE_EVENTS.cursor,
        data: { v: 1, seq: 8, surface: "world", target: "world:main", anchor: `signpost:village.${commodoreId}`, point: { u: 0.4, v: 0.6 }, visible: true },
      }));
      desktop.ws.send(JSON.stringify({
        event: PRESENCE_EVENTS.click,
        data: { v: 1, seq: 9, surface: "world", target: "world:main", anchor: "signpost:guild-hall", point: { u: 0.5, v: 0.5 } },
      }));

      const relayedCursor = await waitFor(() =>
        browser.frames.find((f) => f.event === PRESENCE_EVENTS.cursor && (f.data as { anchor?: string }).anchor === `signpost:village.${commodoreId}`),
      );
      expect(relayedCursor.data).toMatchObject({ target: "world:main", anchor: `signpost:village.${commodoreId}`, visible: true });
      const relayedClick = await waitFor(() =>
        browser.frames.find((f) => f.event === PRESENCE_EVENTS.click && (f.data as { anchor?: string }).anchor === "signpost:guild-hall"),
      );
      expect(relayedClick.data).toMatchObject({ target: "world:main", anchor: "signpost:guild-hall" });
      expect(browser.frames.some((f) => f.event === PRESENCE_EVENTS.cursor && ["signpost:nonexistent", "signpost:village.missing-id", "signpost:commander.missing-id"].includes(String((f.data as { anchor?: string }).anchor)))).toBe(false);

      // `mailbox:main` allows activity only and drops pointers.
      browser.ws.send(JSON.stringify({
        event: PRESENCE_EVENTS.activity,
        data: { v: 1, seq: 4, surface: "world", target: "mailbox:main", mode: "viewing" },
      }));
      await waitFor(() =>
        desktop.frames.find((f) => f.event === PRESENCE_EVENTS.activity && (f.data as { target?: string }).target === "mailbox:main"),
      );
      browser.ws.send(JSON.stringify({
        event: PRESENCE_EVENTS.click,
        data: { v: 1, seq: 5, surface: "world", target: "mailbox:main", anchor: "signpost:guild-hall", point: { u: 0.5, v: 0.5 } },
      }));

      // A following activity on the same connection confirms delivery order.
      browser.ws.send(JSON.stringify({
        event: PRESENCE_EVENTS.activity,
        data: { v: 1, seq: 6, surface: "flow", target: "board:unified", mode: "viewing" },
      }));
      await waitFor(() =>
        desktop.frames.find((f) => f.event === PRESENCE_EVENTS.activity && (f.data as { target?: string }).target === "board:unified"),
      );
      expect(desktop.frames.some((f) => f.event === PRESENCE_EVENTS.click && (f.data as { target?: string }).target === "mailbox:main")).toBe(false);
    } finally {
      desktop.ws.close();
      browser.ws.close();
    }
  });

  it("gives paired phones strict presence rows and answers the retired phone handoff paths without a target", async () => {
    let remoteHost: string | null = null;
    for (const entries of Object.values(os.networkInterfaces())) {
      for (const entry of entries ?? []) {
        if (entry.family === "IPv4" && !entry.internal) {
          remoteHost = entry.address;
          break;
        }
      }
      if (remoteHost) break;
    }
    if (!remoteHost) return;

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-phone-presence-ws-"));
    liveTempDirs.push(dir);
    const dataRoot = path.join(dir, "fleet-data");
    const consoleDataDir = path.join(dataRoot, "console");
    fs.mkdirSync(consoleDataDir, { recursive: true });

    const server = createConsoleServer({
      port: 0,
      dataDir: dataRoot,
      version: "test",
    });
    liveServers.push(server);
    const endpoint = await server.start({ dir, lockFile: path.join(dir, "console.lock") });
    const origin = new URL(endpoint).origin;

    // Enable remote HTTPS listener on LAN interface for isolated remote pairing.
    const currentSettings = await (await fetch(`${origin}/api/v1/settings/global`)).json() as { remoteAccess?: Record<string, unknown> };
    const settingsRes = await fetch(`${origin}/api/v1/settings/global`, {
      method: "PUT",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({
        remoteAccess: { ...(currentSettings.remoteAccess ?? {}), enabled: true, listenAddress: remoteHost, publicEndpointEnabled: false, acknowledgment: null },
      }),
    });
    expect(settingsRes.status).toBe(200);
    const statusRes = await fetch(`${origin}/api/v1/access-links`);
    const statusJson = await statusRes.json() as { listener: { listening: boolean; origin: string | null } };
    expect(statusJson.listener.listening).toBe(true);
    const remoteOrigin = statusJson.listener.origin!;

    const httpsAgent = new https.Agent({ rejectUnauthorized: false });
    const httpsRequest = (reqPath: string, options: { method: string; headers?: Record<string, string>; body?: string }) =>
      new Promise<{ status: number; body: string; setCookies: string[] }>((resolve, reject) => {
        const target = new URL(reqPath, remoteOrigin);
        const req = https.request(
          target,
          {
            method: options.method,
            agent: httpsAgent,
            headers: {
              Origin: remoteOrigin,
              ...(options.body ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(options.body) } : {}),
              ...(options.headers ?? {}),
            },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (chunk: Buffer) => chunks.push(chunk));
            res.on("end", () => resolve({
              status: res.statusCode ?? 0,
              body: Buffer.concat(chunks).toString("utf8"),
              setCookies: res.headers["set-cookie"] ?? [],
            }));
          },
        );
        req.once("error", reject);
        req.end(options.body ?? "");
      });

    const pairAndOpenPhone = async (
      access: "full" | "monitoring",
      kind: "ios" | "android",
      deviceLabel: string,
    ) => {
      const linkRes = await fetch(`${origin}/api/v1/access-links?access=${access}`, {
        method: "POST",
        headers: { Origin: origin },
      });
      expect(linkRes.status).toBe(201);
      const { link } = await linkRes.json() as { link: string };
      const code = new URL(link).searchParams.get("code")!;
      const decoded = JSON.parse(Buffer.from(code, "base64url").toString("utf8")) as { token: string };
      const join = await httpsRequest("/api/v1/join", {
        method: "POST",
        body: JSON.stringify({ token: decoded.token, device: deviceLabel }),
      });
      expect([200, 204]).toContain(join.status);
      const cookie = join.setCookies.map((header) => header.split(";")[0]).join("; ");

      const ticketHeaders = {
        Cookie: cookie,
        [PRESENCE_NEGOTIATION_HEADER]: `1/${kind}`,
        // 이 기능이 있던 앱이 보내던 표시. 서버는 이제 읽지 않는다.
        "X-Fleet-Objective-Handoff": "1",
      };
      const ticketRes = await httpsRequest(EVENTS_TICKET_PATH, { method: "POST", headers: ticketHeaders, body: "{}" });
      expect(ticketRes.status).toBe(200);
      const { ticket } = JSON.parse(ticketRes.body) as { ticket: string };
      const wsUrl = `${remoteOrigin.replace(/^https:/, "wss:")}${EVENTS_WS_PATH}?ticket=${encodeURIComponent(ticket)}`;
      const frames: Array<{ event: string; data: unknown }> = [];
      const ws = new WebSocket(wsUrl, {
        headers: { Origin: remoteOrigin, Cookie: cookie },
        rejectUnauthorized: false,
      });
      ws.on("message", (raw) => {
        const parsed = parseConsoleEventFrame(typeof raw === "string" ? raw : raw.toString("utf8"));
        if (parsed) frames.push({ event: parsed.event, data: JSON.parse(parsed.data) });
      });
      await new Promise<void>((resolve, reject) => {
        ws.once("open", () => resolve());
        ws.once("error", reject);
      });
      const initialDevices = await waitFor(() =>
        frames.find((f) => f.event === PRESENCE_EVENTS.devices)?.data as { selfId: string; devices: unknown[] } | undefined,
      );
      expect(parsePresenceDevicesPayload(initialDevices).status).toBe("apply");
      return { ws, frames, cookie, deviceId: initialDevices.selfId };
    };

    const iosFull = await pairAndOpenPhone("full", "ios", "iOS-Full");
    const androidMonitoring = await pairAndOpenPhone("monitoring", "android", "Android-Mon");

    try {
      // Shipped screens still call both paths. They must read as "no phone to send to".
      const post = (reqPath: string, body: unknown) => fetch(`${origin}/api/v1/objectives/phone-handoff/${reqPath}`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const targets = await post("targets", {});
      expect(targets.status).toBe(200);
      expect(await targets.json()).toEqual({ targets: [] });
      const sent = await post("send", { objectiveId: "obj", commodoreId: "cmd", deviceId: iosFull.deviceId });
      expect(sent.ok).toBe(false);
      expect(await sent.json()).toMatchObject({ error: "target_not_found" });
      const monitoring = await httpsRequest("/api/v1/objectives/phone-handoff/targets", {
        method: "POST",
        headers: { Cookie: androidMonitoring.cookie },
        body: "{}",
      });
      expect(monitoring.status).toBe(403);
    } finally {
      iosFull.ws.close();
      androidMonitoring.ws.close();
      httpsAgent.destroy();
    }
  });
});
