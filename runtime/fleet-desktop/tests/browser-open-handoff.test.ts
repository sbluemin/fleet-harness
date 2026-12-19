import { describe, expect, it, vi } from "vitest";
import {
  DESKTOP_BROWSER_EVENT,
  DESKTOP_BROWSER_EVENTS_PATH,
  DESKTOP_BROWSER_OPEN_EVENT,
  DESKTOP_BROWSER_PATH,
  DESKTOP_BROWSER_RELAY_PATH,
  type DesktopBrowserSnapshot,
  type FleetBrowserOpenTarget,
} from "@fleet-console/protocol/desktop";
import { createBrowserOpenHandoffCoordinator, routeFleetProtocolLink } from "../src/browser-open-handoff.js";
import { createDesktopBrowserViews, type BrowserSurfaceHost } from "../src/browser-views.js";
import { createMemoryDesktopBridge } from "../screen/bridge-client.js";
import { createShellSlot } from "../screen/slots/shell.js";
import type { BridgeBrowserOpenHandoffEvent } from "../bridge/shell.js";

const COMMODORE_ID = "11111111-2222-3333-4444-555555555555";
const OBJECTIVE_ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

describe("desktop browser open handoff", () => {
  it("routes fleet://browser deep links to the browser handoff and keeps fleet://join on the access-link path", () => {
    const browserTargets: FleetBrowserOpenTarget[] = [];
    const otherLinks: string[] = [];

    expect(
      routeFleetProtocolLink(`fleet://browser?commodoreId=${COMMODORE_ID}&objectiveId=${OBJECTIVE_ID}`, {
        onBrowserDeepLink: (target) => browserTargets.push(target),
        onOtherLink: (raw) => otherLinks.push(raw),
      }),
    ).toBe("browser");
    expect(browserTargets).toEqual([{ commodoreId: COMMODORE_ID, objectiveId: OBJECTIVE_ID }]);
    expect(otherLinks).toEqual([]);

    const joinLink = "fleet://join?code=eyJ2IjoxfQ";
    expect(
      routeFleetProtocolLink(joinLink, {
        onBrowserDeepLink: (target) => browserTargets.push(target),
        onOtherLink: (raw) => otherLinks.push(raw),
      }),
    ).toBe("other");
    expect(otherLinks).toEqual([joinLink]);
  });

  it("buffers only the latest handoff before markDocumentReady and calls onBeforeDeliver before emitting", async () => {
    const order: string[] = [];
    const emitted: BridgeBrowserOpenHandoffEvent[] = [];
    const coordinator = createBrowserOpenHandoffCoordinator({
      onBeforeDeliver: async () => {
        order.push("show");
      },
      emit: (payload) => {
        order.push("emit");
        emitted.push(payload);
      },
    });

    coordinator.enqueue({ connectionId: null, commodoreId: "00000000-0000-0000-0000-000000000001" });
    coordinator.enqueue({ connectionId: "conn-wsl", commodoreId: COMMODORE_ID, objectiveId: OBJECTIVE_ID });
    expect(emitted).toEqual([]);

    coordinator.markDocumentReady();
    await vi.waitFor(() => expect(emitted).toHaveLength(1));
    expect(order).toEqual(["show", "emit"]);
    expect(emitted[0]).toEqual({ connectionId: "conn-wsl", commodoreId: COMMODORE_ID, objectiveId: OBJECTIVE_ID });

    // Once document is not ready again (closed window after initial boot), enqueue wakes the window via onBeforeDeliver
    // and emits once markDocumentReady() fires after the reopened window finishes loading.
    coordinator.markDocumentNotReady();
    const showsBeforeClose = order.filter((entry) => entry === "show").length;
    coordinator.enqueue({ connectionId: "conn-home", commodoreId: COMMODORE_ID });
    await vi.waitFor(() => expect(order.filter((entry) => entry === "show").length).toBeGreaterThan(showsBeforeClose));
    expect(emitted).toHaveLength(1);
    coordinator.markDocumentReady();
    await vi.waitFor(() => expect(emitted).toHaveLength(2));
    expect(emitted[1]).toEqual({ connectionId: "conn-home", commodoreId: COMMODORE_ID });
  });

  it("wakes a closed main window via onBeforeDeliver without doing so during initial pre-ready boot", async () => {
    const showCalls: string[] = [];
    const emitted: BridgeBrowserOpenHandoffEvent[] = [];
    const coordinator = createBrowserOpenHandoffCoordinator({
      onBeforeDeliver: async () => {
        showCalls.push("show");
      },
      emit: (payload) => emitted.push(payload),
    });

    // Before initial markDocumentReady(), enqueue only buffers and does not call onBeforeDeliver.
    coordinator.enqueue({ connectionId: null, commodoreId: COMMODORE_ID });
    await Promise.resolve();
    expect(showCalls).toEqual([]);
    expect(emitted).toEqual([]);

    // First ready delivers the initial queued handoff.
    coordinator.markDocumentReady();
    await vi.waitFor(() => expect(emitted).toHaveLength(1));
    expect(showCalls).toEqual(["show"]);

    // Main window closes -> markDocumentNotReady(). A new handoff wakes the window via onBeforeDeliver,
    // holds emission until the recreated window calls markDocumentReady(), and then delivers the latest payload.
    coordinator.markDocumentNotReady();
    coordinator.enqueue({ connectionId: "conn-home", commodoreId: COMMODORE_ID, objectiveId: OBJECTIVE_ID });
    await vi.waitFor(() => expect(showCalls).toHaveLength(2));
    expect(emitted).toHaveLength(1);

    coordinator.markDocumentReady();
    await vi.waitFor(() => expect(emitted).toHaveLength(2));
    expect(emitted[1]).toEqual({ connectionId: "conn-home", commodoreId: COMMODORE_ID, objectiveId: OBJECTIVE_ID });
  });

  it("forwards DESKTOP_BROWSER_OPEN_EVENT from the managing Desktop SSE stream and ignores invalid payloads", async () => {
    const received: FleetBrowserOpenTarget[] = [];
    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
    const encoder = new TextEncoder();
    const emptySnapshot: DesktopBrowserSnapshot = { generation: 1, views: [], commands: [] };

    const surface: BrowserSurfaceHost = {
      apply: () => {},
      target: () => null,
      lastPage: () => null,
      inputLocked: () => false,
      refresh: () => {},
      dispose: () => {},
    };

    const views = createDesktopBrowserViews({
      shell: () => null,
      consoleContents: () => null,
      surface,
      createView: () => { throw new Error("not expected"); },
      product: () => "Chrome/136.0.0.0",
      userAgent: () => "Mozilla/5.0",
      onBrowserOpenHandoff: (target) => received.push(target),
      fetch: async (input) => {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
        if (url.pathname === DESKTOP_BROWSER_RELAY_PATH) return new Response(null, { status: 204 });
        if (url.pathname === DESKTOP_BROWSER_PATH) {
          return new Response(JSON.stringify(emptySnapshot), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        if (url.pathname === DESKTOP_BROWSER_EVENTS_PATH) {
          return new Response(new ReadableStream<Uint8Array>({
            start(controller) {
              streamController = controller;
              controller.enqueue(encoder.encode(`event: ${DESKTOP_BROWSER_EVENT}\ndata: ${JSON.stringify(emptySnapshot)}\n\n`));
            },
          }), { status: 200, headers: { "Content-Type": "text/event-stream" } });
        }
        return new Response(null, { status: 404 });
      },
    });

    await views.start("http://127.0.0.1:4123");
    try {
      await vi.waitFor(() => expect(streamController).not.toBeNull());
      streamController!.enqueue(encoder.encode(
        `event: ${DESKTOP_BROWSER_OPEN_EVENT}\ndata: ${JSON.stringify({ commodoreId: "bad", origin: "http://evil" })}\n\n`,
      ));
      streamController!.enqueue(encoder.encode(
        `event: ${DESKTOP_BROWSER_OPEN_EVENT}\ndata: ${JSON.stringify({ commodoreId: COMMODORE_ID, objectiveId: OBJECTIVE_ID })}\n\n`,
      ));
      await vi.waitFor(() => expect(received).toHaveLength(1));
      expect(received[0]).toEqual({ commodoreId: COMMODORE_ID, objectiveId: OBJECTIVE_ID });
    } finally {
      views.stop();
    }
  });

  it("buffers the latest shell.openBrowserHandoff in ShellSlot until the screen subscribes", () => {
    const fake = createMemoryDesktopBridge();
    const { slot, dispose } = createShellSlot(fake.bridge);
    try {
      fake.emitBrowserOpenHandoff({ connectionId: "c1", commodoreId: "00000000-0000-0000-0000-000000000001" });
      fake.emitBrowserOpenHandoff({ connectionId: "c2", commodoreId: COMMODORE_ID, objectiveId: OBJECTIVE_ID });

      const delivered: BridgeBrowserOpenHandoffEvent[] = [];
      const unsub = slot.onBrowserOpenHandoff?.((payload) => delivered.push(payload));
      expect(delivered).toEqual([{ connectionId: "c2", commodoreId: COMMODORE_ID, objectiveId: OBJECTIVE_ID }]);

      fake.emitBrowserOpenHandoff({ connectionId: null, commodoreId: COMMODORE_ID });
      expect(delivered).toHaveLength(2);
      expect(delivered[1]).toEqual({ connectionId: null, commodoreId: COMMODORE_ID });
      unsub?.();
    } finally {
      dispose();
    }
  });
});
