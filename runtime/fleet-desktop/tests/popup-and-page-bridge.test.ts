import { describe, expect, it, vi } from "vitest";

import {
  BRIDGE_BOOTSTRAP_CHANNEL,
  BRIDGE_CALL_CHANNEL,
  PAGES_BRIDGE_ACTIONS,
  PAGES_BRIDGE_ACTIONS_BY_NAME,
  PAGES_BRIDGE_EVENTS,
  POPUPS_BRIDGE_ACTIONS,
  POPUPS_BRIDGE_ACTIONS_BY_NAME,
  POPUP_LAYER_SLOT_DEFAULT_Z,
  POPUP_LAYER_SLOT_IDS,
  buildPopupSlotUrl,
  clampCssRectToWindowBounds,
  createBridgeActionRegistry,
  parsePopupSlotUrl,
} from "../bridge/index.js";
import { SHELL_BRIDGE_ACTIONS } from "../bridge/shell.js";
import { DESKTOP_APP_ORIGIN } from "../src/app-scheme.js";
import {
  createScreenBridgeDispatcher,
  type BridgeIpcMainEvent,
  type BridgeIpcMainInvokeEvent,
  type BridgeIpcMainLike,
  type BridgeSenderFrame,
  type BridgeWebContents,
  type ScreenBridgeCaller,
  type ScreenBridgeRole,
} from "../src/screen-bridge.js";

function createTestDispatcher() {
  let callListener:
    | ((event: BridgeIpcMainInvokeEvent, action: unknown, args: unknown) => Promise<unknown>)
    | null = null;

  const ipcMain: BridgeIpcMainLike = {
    on(channel, _listener: (event: BridgeIpcMainEvent) => void) {
      void channel;
    },
    removeListener(channel, _listener: (event: BridgeIpcMainEvent) => void) {
      void channel;
    },
    handle(channel, listener) {
      if (channel === BRIDGE_CALL_CHANNEL) callListener = listener;
    },
    removeHandler(channel) {
      if (channel === BRIDGE_CALL_CHANNEL) callListener = null;
    },
  };

  const received: Array<{ action: string; args: unknown; role: ScreenBridgeRole }> = [];
  const actions = createBridgeActionRegistry([PAGES_BRIDGE_ACTIONS, POPUPS_BRIDGE_ACTIONS]);
  const handlers: Record<string, (args: unknown, caller: ScreenBridgeCaller) => { ok: true }> = {};
  for (const name of actions.keys()) {
    handlers[name] = (args, caller) => {
      received.push({ action: name, args, role: caller.role });
      return { ok: true };
    };
  }

  const dispatcher = createScreenBridgeDispatcher({
    ipcMain,
    actions,
    handlers,
    allowedTopics: new Set(Object.keys(PAGES_BRIDGE_EVENTS)),
    getBootstrap: () => ({}),
  });

  return {
    dispatcher,
    received,
    invoke(sender: BridgeWebContents, senderFrame: BridgeSenderFrame | null, action: string, args: unknown) {
      if (!callListener) throw new Error("missing_call_listener");
      return callListener({ sender, senderFrame }, action, args);
    },
  };
}

function makeFakeDoc(url: string, origin = DESKTOP_APP_ORIGIN): {
  readonly contents: BridgeWebContents;
  readonly mainFrame: BridgeSenderFrame;
} {
  const mainFrame: BridgeSenderFrame = { url, origin, send: vi.fn() };
  const contents: BridgeWebContents = { mainFrame, isDestroyed: () => false };
  return { contents, mainFrame };
}

describe("popups rect-list bridge contract (bridge/popups.ts)", () => {
  it("parses only exact fleet-desktop://app/popup.html?slot=<id> URLs for the 4 fixed pool slots", () => {
    expect(POPUP_LAYER_SLOT_IDS).toEqual(["primary", "guard", "toast", "rail"]);
    expect(POPUP_LAYER_SLOT_DEFAULT_Z.guard).toBeGreaterThan(POPUP_LAYER_SLOT_DEFAULT_Z.toast);
    expect(POPUP_LAYER_SLOT_DEFAULT_Z.guard).toBeGreaterThan(POPUP_LAYER_SLOT_DEFAULT_Z.rail);
    expect(POPUP_LAYER_SLOT_DEFAULT_Z.guard).toBeGreaterThan(POPUP_LAYER_SLOT_DEFAULT_Z.primary);

    for (const slot of POPUP_LAYER_SLOT_IDS) {
      const url = buildPopupSlotUrl("fleet-desktop://app", slot);
      expect(url).toBe(`fleet-desktop://app/popup.html?slot=${slot}`);
      expect(parsePopupSlotUrl(url)).toBe(slot);
    }

    expect(parsePopupSlotUrl("fleet-desktop://app/popup.html")).toBeNull();
    expect(parsePopupSlotUrl("fleet-desktop://app/popup.html?slot=unknown")).toBeNull();
    expect(parsePopupSlotUrl("fleet-desktop://app/popup.html?slot=primary&extra=1")).toBeNull();
    expect(parsePopupSlotUrl("fleet-desktop://app/popup.html?slot=primary&slot=guard")).toBeNull();
    expect(parsePopupSlotUrl("fleet-desktop://app/popup.html?slot=primary#frag")).toBeNull();
    expect(parsePopupSlotUrl("fleet-desktop://app/other.html?slot=primary")).toBeNull();
    expect(parsePopupSlotUrl("fleet-desktop://user@app/popup.html?slot=primary")).toBeNull();
    expect(parsePopupSlotUrl("fleet-desktop://app:8080/popup.html?slot=primary")).toBeNull();
    expect(parsePopupSlotUrl("https://evil.example/popup.html?slot=primary")).toBeNull();
    expect(parsePopupSlotUrl("file:///popup.html?slot=primary")).toBeNull();
  });

  it("rejects NaN, Infinity, -Infinity, non-fixed slot names, duplicates, and invalid shapes in popups.setSlots", () => {
    const spec = POPUPS_BRIDGE_ACTIONS.setSlots;
    expect(spec.name).toBe("popups.setSlots");
    expect(spec.detachedAllowed).toBe(true);

    expect(spec.validate({ slots: [] })).toEqual({ slots: [] });

    const valid = spec.validate({
      slots: [
        { slot: "primary", rect: { x: 640, y: 52, width: 560, height: 748 }, zIndex: 10, inputMode: "hold" },
        { slot: "guard", rect: { x: 760, y: 720, width: 320, height: 64 }, zIndex: 50, inputMode: "passive" },
        { slot: "toast", rect: null, zIndex: 30, inputMode: "passive" },
        { slot: "rail", rect: { x: 640, y: 52, width: 237, height: 748 }, zIndex: 20, inputMode: "passive" },
      ],
    });
    expect(valid?.slots).toHaveLength(4);

    // Non-finite numbers (NaN, Infinity, -Infinity) rejected on every coordinate field
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(
        spec.validate({
          slots: [{ slot: "primary", rect: { x: bad, y: 0, width: 100, height: 100 }, zIndex: 10, inputMode: "hold" }],
        }),
      ).toBeNull();
      expect(
        spec.validate({
          slots: [{ slot: "primary", rect: { x: 0, y: bad, width: 100, height: 100 }, zIndex: 10, inputMode: "hold" }],
        }),
      ).toBeNull();
      expect(
        spec.validate({
          slots: [{ slot: "primary", rect: { x: 0, y: 0, width: bad, height: 100 }, zIndex: 10, inputMode: "hold" }],
        }),
      ).toBeNull();
      expect(
        spec.validate({
          slots: [{ slot: "primary", rect: { x: 0, y: 0, width: 100, height: bad }, zIndex: 10, inputMode: "hold" }],
        }),
      ).toBeNull();
      expect(
        spec.validate({
          slots: [{ slot: "primary", rect: null, zIndex: bad, inputMode: "hold" }],
        }),
      ).toBeNull();
    }

    // Slot names outside the fixed 4 (primary, guard, toast, rail) rejected
    for (const badSlot of ["secondary", "PRIMARY", "primary ", "", "overlay", "__proto__", 123]) {
      expect(
        spec.validate({
          slots: [{ slot: badSlot, rect: { x: 0, y: 0, width: 100, height: 100 }, zIndex: 10, inputMode: "hold" }],
        }),
      ).toBeNull();
    }

    // Duplicate slot rejected
    expect(
      spec.validate({
        slots: [
          { slot: "primary", rect: null, zIndex: 10, inputMode: "hold" },
          { slot: "primary", rect: { x: 0, y: 0, width: 100, height: 100 }, zIndex: 10, inputMode: "hold" },
        ],
      }),
    ).toBeNull();

    // Negative origin, zero dimension, bad inputMode, fractional zIndex rejected
    expect(
      spec.validate({
        slots: [{ slot: "primary", rect: { x: -1, y: 0, width: 100, height: 100 }, zIndex: 10, inputMode: "hold" }],
      }),
    ).toBeNull();
    expect(
      spec.validate({
        slots: [{ slot: "primary", rect: { x: 0, y: 0, width: 0, height: 100 }, zIndex: 10, inputMode: "hold" }],
      }),
    ).toBeNull();
    expect(
      spec.validate({
        slots: [{ slot: "toast", rect: null, zIndex: 10, inputMode: "modal" }],
      }),
    ).toBeNull();
    expect(
      spec.validate({
        slots: [{ slot: "toast", rect: null, zIndex: 10.5, inputMode: "passive" }],
      }),
    ).toBeNull();

    // Optional hitRect: accepts null (full pass-through) or valid rect, rejects invalid shapes
    expect(
      spec.validate({
        slots: [
          {
            slot: "toast",
            rect: { x: 726, y: 52, width: 402, height: 86 },
            zIndex: 30,
            inputMode: "passive",
            hitRect: null,
          },
        ],
      }),
    ).toEqual({
      slots: [
        {
          slot: "toast",
          rect: { x: 726, y: 52, width: 402, height: 86 },
          zIndex: 30,
          inputMode: "passive",
          hitRect: null,
        },
      ],
    });
    expect(
      spec.validate({
        slots: [
          {
            slot: "toast",
            rect: { x: 726, y: 52, width: 402, height: 86 },
            zIndex: 30,
            inputMode: "passive",
            hitRect: { x: 768, y: 58, width: 318, height: 26 },
          },
        ],
      }),
    ).toEqual({
      slots: [
        {
          slot: "toast",
          rect: { x: 726, y: 52, width: 402, height: 86 },
          zIndex: 30,
          inputMode: "passive",
          hitRect: { x: 768, y: 58, width: 318, height: 26 },
        },
      ],
    });
    expect(
      spec.validate({
        slots: [
          {
            slot: "toast",
            rect: { x: 726, y: 52, width: 402, height: 86 },
            zIndex: 30,
            inputMode: "passive",
            hitRect: { x: -1, y: 58, width: 318, height: 26 },
          },
        ],
      }),
    ).toBeNull();
    expect(
      spec.validate({
        slots: [
          {
            slot: "toast",
            rect: { x: 726, y: 52, width: 402, height: 86 },
            zIndex: 30,
            inputMode: "passive",
            hitRect: "none",
          },
        ],
      }),
    ).toBeNull();
    // hitRect is restricted strictly to toast + passive (guard/primary/rail/hold reject it)
    for (const badEntry of [
      { slot: "toast", rect: { x: 726, y: 52, width: 402, height: 86 }, zIndex: 30, inputMode: "hold", hitRect: null },
      { slot: "guard", rect: { x: 760, y: 720, width: 320, height: 64 }, zIndex: 50, inputMode: "passive", hitRect: null },
      { slot: "primary", rect: { x: 640, y: 52, width: 560, height: 748 }, zIndex: 10, inputMode: "passive", hitRect: null },
      { slot: "rail", rect: { x: 640, y: 52, width: 237, height: 748 }, zIndex: 20, inputMode: "passive", hitRect: null },
    ]) {
      expect(spec.validate({ slots: [badEntry] })).toBeNull();
    }
  });

  it("clamps CSS rectangles strictly to window content bounds without adding or subtracting chrome offsets", () => {
    // Exact pass-through when inside window bounds
    expect(
      clampCssRectToWindowBounds({ x: 640, y: 52, width: 560, height: 748 }, 1, { width: 1200, height: 800 }),
    ).toEqual({ x: 640, y: 52, width: 560, height: 748 });

    // Clamps overflow past right and bottom edges of window
    expect(
      clampCssRectToWindowBounds({ x: 900, y: 700, width: 500, height: 300 }, 1, { width: 1200, height: 800 }),
    ).toEqual({ x: 900, y: 700, width: 300, height: 100 });

    // Scales by zoom and clamps overflow cleanly
    expect(
      clampCssRectToWindowBounds({ x: 500, y: 100, width: 600, height: 600 }, 1.5, { width: 1200, height: 800 }),
    ).toEqual({ x: 750, y: 150, width: 450, height: 650 });

    // Completely outside window bounds -> null
    expect(
      clampCssRectToWindowBounds({ x: 1300, y: 100, width: 200, height: 100 }, 1, { width: 1200, height: 800 }),
    ).toBeNull();
    expect(
      clampCssRectToWindowBounds({ x: 100, y: 900, width: 200, height: 100 }, 1, { width: 1200, height: 800 }),
    ).toBeNull();

    // Non-finite inputs -> null
    expect(
      clampCssRectToWindowBounds({ x: Number.NaN, y: 0, width: 100, height: 100 }, 1, { width: 1200, height: 800 }),
    ).toBeNull();
    expect(
      clampCssRectToWindowBounds({ x: 0, y: 0, width: 100, height: 100 }, Number.POSITIVE_INFINITY, { width: 1200, height: 800 }),
    ).toBeNull();
  });

  it("validates popups.setState integer counts", () => {
    const spec = POPUPS_BRIDGE_ACTIONS.setState;
    expect(spec.name).toBe("popups.setState");
    expect(spec.detachedAllowed).toBe(true);
    expect(spec.validate({ holdCount: 0, showCount: 2 })).toEqual({ holdCount: 0, showCount: 2 });
    expect(spec.validate({ holdCount: -1, showCount: 0 })).toBeNull();
    expect(spec.validate({ holdCount: Number.NaN, showCount: 0 })).toBeNull();
    expect(spec.validate({ holdCount: Number.POSITIVE_INFINITY, showCount: 0 })).toBeNull();
    expect(spec.validate({ holdCount: 2_000, showCount: 0 })).toBeNull();
  });
});

describe("pages bridge contract (bridge/pages.ts)", () => {
  it("exposes pages.setBounds as the only detached-allowed pages action and rejects NaN/Infinity/invalid args", () => {
    const detachedAllowed = Object.values(PAGES_BRIDGE_ACTIONS)
      .filter((spec) => spec.detachedAllowed)
      .map((spec) => spec.name);
    expect(detachedAllowed).toEqual(["pages.setBounds"]);

    expect(
      PAGES_BRIDGE_ACTIONS.setBounds.validate({
        connectionId: "home",
        surfaceId: "global",
        bounds: { x: 640, y: 52, width: 560, height: 748 },
      }),
    ).toEqual({
      connectionId: "home",
      surfaceId: "global",
      bounds: { x: 640, y: 52, width: 560, height: 748 },
    });

    // Rejects NaN, Infinity, -Infinity on every bounds field
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(
        PAGES_BRIDGE_ACTIONS.setBounds.validate({
          connectionId: "home",
          surfaceId: "global",
          bounds: { x: bad, y: 0, width: 100, height: 100 },
        }),
      ).toBeNull();
      expect(
        PAGES_BRIDGE_ACTIONS.setBounds.validate({
          connectionId: "home",
          surfaceId: "global",
          bounds: { x: 0, y: bad, width: 100, height: 100 },
        }),
      ).toBeNull();
      expect(
        PAGES_BRIDGE_ACTIONS.setBounds.validate({
          connectionId: "home",
          surfaceId: "global",
          bounds: { x: 0, y: 0, width: bad, height: 100 },
        }),
      ).toBeNull();
      expect(
        PAGES_BRIDGE_ACTIONS.setBounds.validate({
          connectionId: "home",
          surfaceId: "global",
          bounds: { x: 0, y: 0, width: 100, height: bad },
        }),
      ).toBeNull();
    }

    // Zero-size bounds allowed (collapsed host), negative rejected
    expect(
      PAGES_BRIDGE_ACTIONS.setBounds.validate({
        connectionId: "home",
        surfaceId: "global",
        bounds: { x: 0, y: 0, width: 0, height: 0 },
      }),
    ).toEqual({
      connectionId: "home",
      surfaceId: "global",
      bounds: { x: 0, y: 0, width: 0, height: 0 },
    });
    expect(
      PAGES_BRIDGE_ACTIONS.setBounds.validate({
        connectionId: "home:bad",
        surfaceId: "global",
        bounds: { x: 0, y: 0, width: 100, height: 100 },
      }),
    ).toBeNull();
    expect(
      PAGES_BRIDGE_ACTIONS.setBounds.validate({
        connectionId: "home",
        surfaceId: "global",
        bounds: { x: -5, y: 0, width: 100, height: 100 },
      }),
    ).toBeNull();

    // attach, selectSpace, setForwardedShortcuts, attachmentResult
    expect(
      PAGES_BRIDGE_ACTIONS.attach.validate({ connectionId: "home", surfaceId: "global", bounds: null }),
    ).toEqual({ connectionId: "home", surfaceId: "global", bounds: null });
    expect(
      PAGES_BRIDGE_ACTIONS.selectSpace.validate({ connectionId: "home", surfaceId: "global", spaceId: "default" }),
    ).toEqual({ connectionId: "home", surfaceId: "global", spaceId: "default" });
    expect(
      PAGES_BRIDGE_ACTIONS.setForwardedShortcuts.validate({ chords: ["Mod+KeyK", "Mod+Shift+KeyP"] }),
    ).toEqual({ chords: ["Mod+KeyK", "Mod+Shift+KeyP"] });
    expect(
      PAGES_BRIDGE_ACTIONS.setForwardedShortcuts.validate({ chords: ["bad\nchord"] }),
    ).toBeNull();
    expect(
      PAGES_BRIDGE_ACTIONS.attachmentResult.validate({ requestId: "req-1", accepted: true }),
    ).toEqual({ requestId: "req-1", accepted: true });
    expect(
      PAGES_BRIDGE_ACTIONS.attachmentResult.validate({ requestId: "req-1", accepted: "yes" }),
    ).toBeNull();
  });

  it("enforces app-scheme main-frame authorization on both pages.setBounds and popups.setSlots through the dispatcher", async () => {
    const { dispatcher, received, invoke } = createTestDispatcher();
    const mainDoc = makeFakeDoc(`${DESKTOP_APP_ORIGIN}/index.html`);
    const detachedDoc = makeFakeDoc(`${DESKTOP_APP_ORIGIN}/browser-window.html`);
    const unregisteredDoc = makeFakeDoc(`${DESKTOP_APP_ORIGIN}/index.html`);
    const wrongOriginDoc = makeFakeDoc("https://evil.example/index.html", "https://evil.example");
    const subframe: BridgeSenderFrame = {
      url: `${DESKTOP_APP_ORIGIN}/subframe.html`,
      origin: DESKTOP_APP_ORIGIN,
      send: vi.fn(),
    };

    dispatcher.attach(mainDoc.contents, { role: "main", windowId: "main-1" });
    dispatcher.attach(detachedDoc.contents, {
      role: "detached",
      windowId: "detached-1",
      surface: { connectionId: "home", surfaceId: "global" },
    });
    dispatcher.attach(wrongOriginDoc.contents, { role: "main", windowId: "bad-origin" });

    const validBoundsArgs = {
      connectionId: "home",
      surfaceId: "global",
      bounds: { x: 640, y: 52, width: 560, height: 748 },
    };
    const validSlotsArgs = {
      slots: [{ slot: "primary", rect: { x: 640, y: 52, width: 560, height: 748 }, zIndex: 10, inputMode: "hold" }],
    };

    // Main app-scheme document mainFrame succeeds on both channels
    await expect(invoke(mainDoc.contents, mainDoc.mainFrame, "pages.setBounds", validBoundsArgs)).resolves.toEqual({ ok: true });
    await expect(invoke(mainDoc.contents, mainDoc.mainFrame, "popups.setSlots", validSlotsArgs)).resolves.toEqual({ ok: true });

    // Detached app-scheme browser-window mainFrame succeeds on detachedAllowed channels, rejected on pages.attach
    await expect(invoke(detachedDoc.contents, detachedDoc.mainFrame, "pages.setBounds", validBoundsArgs)).resolves.toEqual({ ok: true });
    await expect(invoke(detachedDoc.contents, detachedDoc.mainFrame, "popups.setSlots", validSlotsArgs)).resolves.toEqual({ ok: true });
    await expect(
      invoke(detachedDoc.contents, detachedDoc.mainFrame, "pages.attach", { connectionId: "home", surfaceId: "global", bounds: null }),
    ).rejects.toThrow("bridge_rejected:unauthorized_frame");

    // Subframe, foreign origin, and unregistered webContents are ALL rejected on both coordinate channels
    for (const [action, args] of [
      ["pages.setBounds", validBoundsArgs],
      ["popups.setSlots", validSlotsArgs],
    ] as const) {
      await expect(invoke(mainDoc.contents, subframe, action, args)).rejects.toThrow("bridge_rejected:unauthorized_frame");
      await expect(invoke(wrongOriginDoc.contents, wrongOriginDoc.mainFrame, action, args)).rejects.toThrow("bridge_rejected:unauthorized_frame");
      await expect(invoke(unregisteredDoc.contents, unregisteredDoc.mainFrame, action, args)).rejects.toThrow("bridge_rejected:unauthorized_frame");
    }

    // Non-finite numbers and non-fixed slot names are rejected with invalid_args through the dispatcher
    await expect(
      invoke(mainDoc.contents, mainDoc.mainFrame, "pages.setBounds", {
        connectionId: "home",
        surfaceId: "global",
        bounds: { x: Number.NaN, y: 0, width: 100, height: 100 },
      }),
    ).rejects.toThrow("bridge_rejected:invalid_args");
    await expect(
      invoke(mainDoc.contents, mainDoc.mainFrame, "popups.setSlots", {
        slots: [{ slot: "extra", rect: { x: 0, y: 0, width: 100, height: 100 }, zIndex: 10, inputMode: "hold" }],
      }),
    ).rejects.toThrow("bridge_rejected:invalid_args");

    expect(received).toHaveLength(4);
    dispatcher.dispose();
  });

  it("registers cleanly alongside shell without duplicate action names and scopes all pages events to main", () => {
    const merged = createBridgeActionRegistry([
      SHELL_BRIDGE_ACTIONS,
      PAGES_BRIDGE_ACTIONS,
      POPUPS_BRIDGE_ACTIONS,
    ]);
    expect(merged.has("pages.setBounds")).toBe(true);
    expect(merged.has("pages.closeWindow")).toBe(true);
    expect(merged.has("popups.setSlots")).toBe(true);
    expect(PAGES_BRIDGE_ACTIONS_BY_NAME.size).toBe(8);
    expect(PAGES_BRIDGE_ACTIONS.closeWindow.detachedAllowed).toBe(false);
    expect(PAGES_BRIDGE_ACTIONS.closeWindow.validate({ connectionId: "home", surfaceId: "s-1" })).toEqual({
      connectionId: "home",
      surfaceId: "s-1",
    });
    expect(PAGES_BRIDGE_ACTIONS.closeWindow.validate({ connectionId: "bad:id", surfaceId: "s-1" })).toBeNull();
    expect(POPUPS_BRIDGE_ACTIONS_BY_NAME.size).toBe(2);

    for (const ev of Object.values(PAGES_BRIDGE_EVENTS)) {
      expect(ev.audience).toBe("main");
    }
    expect(BRIDGE_BOOTSTRAP_CHANNEL).toBe("fleet-desktop:bootstrap");
  });
});
