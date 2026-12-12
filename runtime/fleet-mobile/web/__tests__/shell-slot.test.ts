import { SCREEN_BUNDLED_FONTS } from "@fleet-console/screen/fonts";
import { describe, expect, it } from "vitest";
import {
  type MobileBridgeWindow,
  type NativeAppearanceOutMessage,
} from "../bridge.js";
import {
  DEVICE_STORAGE_MAX_KEY_LENGTH,
  DEVICE_STORAGE_MAX_STORE_MESSAGE_BYTES,
  DEVICE_STORAGE_MAX_TOTAL_BYTES,
  DEVICE_STORAGE_MAX_VALUE_BYTES,
  createMobileDeviceStorage,
} from "../device-storage.js";
import { createMobileShellSlots } from "../shell-slot.js";

function createFakeWindow(opts: {
  platform?: "android" | "ios";
  appearance?: unknown;
  storage?: unknown;
  servers?: unknown;
} = {}): {
  win: MobileBridgeWindow;
  posted: NativeAppearanceOutMessage[];
  dispatch(type: string, detail?: unknown): void;
} {
  const listeners = new Map<string, Set<(event: Event) => void>>();
  const posted: NativeAppearanceOutMessage[] = [];
  const recordPost = (raw: string) => {
    posted.push(JSON.parse(raw) as NativeAppearanceOutMessage);
  };

  const win: MobileBridgeWindow = {
    ...(opts.platform === "ios"
      ? { webkit: { messageHandlers: { fleetAppearance: { postMessage: recordPost } } } }
      : { fleetAppearance: { postMessage: recordPost } }),
    __fleetMobileAppearance: opts.appearance,
    __fleetMobileStorage: opts.storage,
    __fleetMobileServers: opts.servers,
    location: { host: "127.10.20.30:41234", protocol: "https:", origin: "https://127.10.20.30:41234" },
    addEventListener(type, listener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
  };

  return {
    win,
    posted,
    dispatch(type: string, detail?: unknown) {
      const ev = { type, detail } as unknown as Event;
      for (const listener of [...(listeners.get(type) ?? [])]) {
        listener(ev);
      }
    },
  };
}

describe("createMobileShellSlots", () => {
  it("exposes mobile shell constants, appearance/systemBars/preferences/locale/openExternal, and one-shot ready across Android and iOS bridges", () => {
    const { win, posted, dispatch } = createFakeWindow({
      platform: "ios",
      appearance: {
        v: 1,
        colorMode: "dark",
        systemScheme: "light",
        fontScale: "large",
        systemFontScale: 1.25,
        app: { version: "1.324.0" },
        insets: { top: 44, right: 0, bottom: 34, left: 0 },
      },
      storage: { v: 1, values: { "fleet-console.theme-hint": "dark" } },
    });

    const warnings: string[] = [];
    const bundle = createMobileShellSlots({ win, doc: null, warn: (msg) => warnings.push(msg) });
    const { shell, popups, fonts, pages, updates } = bundle;

    expect(shell.appVersion).toBe("1.324.0");
    expect(shell.layout).toBe("compact");
    expect(shell.foldWindow?.get()).toBeNull();
    expect(shell.routeBase).toBe("/console");
    expect(shell.window).toBeNull();
    expect(shell.managed).toBeNull();
    expect(pages).toBeNull();
    expect(updates).toBeNull();
    expect(shell.insets.get()).toEqual({ top: 44, right: 0, bottom: 34, left: 0 });
    expect(shell.preferences?.colorMode.get()).toBe("dark");
    expect(shell.preferences?.textSize.get()).toBe("large");
    expect(shell.preferences?.systemScheme.get()).toBe("light");
    expect(fonts.deviceFonts.get()).toBe("unavailable");
    expect(fonts.bundled).toEqual(SCREEN_BUNDLED_FONTS);
    expect(fonts.scale.get()).toBe(1.25);
    expect(shell.storage?.get("fleet-console.theme-hint")).toBe("dark");

    // signalReady fires at most once
    shell.signalReady?.();
    shell.signalReady?.();
    expect(posted.filter((m) => m.type === "ready")).toEqual([{ v: 1, type: "ready" }]);

    // setAppearance & systemBars
    shell.setAppearance({
      scheme: "dark",
      background: "#111111",
      foreground: "#eeeeee",
      surfaces: { bg: "#111111", bgDeep: "#080808", surface: "#1c1c1c", scrim: "#00000080" },
    });
    // Partial invalid color (rgb/named) MUST NOT drop the whole call: apply valid colors,
    // keep the last valid value for invalid fields, and emit one warning line.
    shell.setAppearance({
      scheme: "dark",
      background: "rgb(10, 20, 30)",
      foreground: "#fafafa",
      surfaces: { bg: "#121212", bgDeep: "red", surface: "#202020", scrim: "not-a-color" },
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("background");
    expect(warnings[0]).toContain("bgDeep");
    expect(warnings[0]).toContain("scrim");
    // Omitted `surfaces` (e.g., handoff 8 when scrim cannot be resolved) keeps last valid surfaces with no warning.
    shell.setAppearance({
      scheme: "dark",
      background: "#131313",
      foreground: "#fefefe",
    });
    expect(warnings).toHaveLength(1);
    shell.systemBars?.setSurfaces({ top: "bg-deep", bottom: "surface" });
    shell.systemBars?.setEdgeToEdge(true);
    shell.systemBars?.setEdgeToEdge(false);

    // preferences setters update slot values immediately and post `set`
    shell.preferences?.setColorMode("light");
    expect(shell.preferences?.colorMode.get()).toBe("light");
    shell.preferences?.setTextSize("small");
    expect(shell.preferences?.textSize.get()).toBe("small");

    // locale validates BCP 47 tag
    shell.setLocale("ko-KR");
    shell.setLocale("bad locale/tag!");
    shell.setLocale("a".repeat(36));

    // openExternal allows http(s) only
    shell.openExternal("https://example.com/docs?q=1");
    shell.openExternal("javascript:alert(1)");
    shell.openExternal("file:///etc/passwd");

    expect(posted).toEqual([
      { v: 1, type: "ready" },
      {
        v: 1,
        type: "colors",
        scheme: "dark",
        background: "#111111",
        foreground: "#eeeeee",
        bg: "#111111",
        bgDeep: "#080808",
        surface: "#1c1c1c",
        scrim: "#00000080",
      },
      {
        v: 1,
        type: "colors",
        scheme: "dark",
        background: "#111111",
        foreground: "#fafafa",
        bg: "#121212",
        bgDeep: "#080808",
        surface: "#202020",
        scrim: "#00000080",
      },
      {
        v: 1,
        type: "colors",
        scheme: "dark",
        background: "#131313",
        foreground: "#fefefe",
        bg: "#121212",
        bgDeep: "#080808",
        surface: "#202020",
        scrim: "#00000080",
      },
      { v: 1, type: "chrome", top: "bg-deep", bottom: "surface" },
      { v: 1, type: "edge", on: true },
      { v: 1, type: "edge", on: false },
      { v: 1, type: "set", colorMode: "light", fontScale: "large" },
      { v: 1, type: "set", colorMode: "light", fontScale: "small" },
      { v: 1, type: "locale", locale: "ko-KR" },
      { v: 1, type: "open", url: "https://example.com/docs?q=1" },
    ]);

    // Native appearance push updates insets, preferences, and fonts.scale
    let insetChanges = 0;
    let fontChanges = 0;
    shell.insets.subscribe(() => { insetChanges += 1; });
    fonts.scale.subscribe(() => { fontChanges += 1; });
    dispatch("fleet-mobile-appearance", {
      v: 1,
      colorMode: "system",
      systemScheme: "dark",
      fontScale: "default",
      systemFontScale: 1.5,
      insets: { top: 48, right: 0, bottom: 0, left: 0 },
    });
    expect(insetChanges).toBe(1);
    expect(fontChanges).toBe(1);
    expect(shell.insets.get()).toEqual({ top: 48, right: 0, bottom: 0, left: 0 });
    expect(shell.preferences?.colorMode.get()).toBe("system");
    expect(shell.preferences?.systemScheme.get()).toBe("dark");
    expect(fonts.scale.get()).toBe(1.5);

    // Same-document popup counting and idempotent release
    const releaseHold = popups.hold();
    const releaseShow = popups.show();
    expect(bundle.getPopupHoldCount()).toBe(1);
    expect(bundle.getPopupShowCount()).toBe(1);
    releaseHold();
    releaseHold();
    releaseShow();
    releaseShow();
    expect(bundle.getPopupHoldCount()).toBe(0);
    expect(bundle.getPopupShowCount()).toBe(0);

    bundle.dispose();
  });

  it("keeps the compact shell mounted across inner display, keyboard and cover transitions", () => {
    const foldWindow = { width: 841, height: 641 };
    const { win, dispatch } = createFakeWindow({ platform: "android", appearance: { foldWindow } });
    const { shell, dispose } = createMobileShellSlots({ win, doc: null });
    const inner = shell.foldWindow!.get();
    expect(inner).toEqual(foldWindow);
    dispatch("fleet-mobile-appearance", { foldWindow: { ...foldWindow }, insets: { bottom: 0 } });
    expect(shell.foldWindow!.get()).toBe(inner);
    dispatch("fleet-mobile-appearance", { insets: { bottom: 24 } });
    expect(shell.foldWindow!.get()).toBeNull();
    expect(shell.layout).toBe("compact");
    dispose();
  });

  it("lists device fonts as null and runs back handlers in LIFO order via window.__fleetMobileBack", async () => {
    const { win } = createFakeWindow({ platform: "android" });
    const bundle = createMobileShellSlots({ win, doc: null });
    expect(await bundle.fonts.listDeviceFonts()).toBeNull();

    const order: string[] = [];
    const unsub1 = bundle.shell.back!.register(() => {
      order.push("first");
      return true;
    });
    const unsub2 = bundle.shell.back!.register(() => {
      order.push("second-pass");
      return false;
    });
    const unsub3 = bundle.shell.back!.register(() => {
      order.push("third-throw");
      throw new Error("boom");
    });

    expect(win.__fleetMobileBack?.()).toBe(true);
    expect(order).toEqual(["third-throw", "second-pass", "first"]);

    unsub3();
    unsub2();
    unsub1();
    expect(win.__fleetMobileBack?.()).toBe(false);

    bundle.dispose();
    expect(win.__fleetMobileBack).toBeUndefined();
  });
});

describe("createMobileDeviceStorage", () => {
  it("mirrors reads/writes synchronously and throws QuotaExceededError without mutating or posting on cap violation", () => {
    const posted: NativeAppearanceOutMessage[] = [];
    const storage = createMobileDeviceStorage({
      initialValues: { existing: "hello" },
      postMessage: (m) => posted.push(m),
    });

    expect(storage.get("existing")).toBe("hello");
    expect(storage.get("missing")).toBeNull();

    storage.set("k1", "v1");
    expect(storage.get("k1")).toBe("v1");
    expect(posted).toEqual([{ v: 1, type: "store", key: "k1", value: "v1" }]);

    // Invalid keys: empty, control char, > 256 chars -> throw QuotaExceededError without posting
    const expectQuotaThrow = (fn: () => void) => {
      let caught: unknown = null;
      try {
        fn();
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).name).toBe("QuotaExceededError");
    };

    expectQuotaThrow(() => storage.set("", "x"));
    expectQuotaThrow(() => storage.set("bad\nkey", "x"));
    expectQuotaThrow(() => storage.set("k".repeat(DEVICE_STORAGE_MAX_KEY_LENGTH + 1), "x"));

    // Value cap: > 512 KiB UTF-8 (including multi-byte UTF-8)
    expectQuotaThrow(() => storage.set("k1", "a".repeat(DEVICE_STORAGE_MAX_VALUE_BYTES + 1)));
    expect(storage.get("k1")).toBe("v1"); // unchanged!

    // Serialized store message cap (2 MiB): 400 KiB of NUL bytes fits 512 KiB raw UTF-8,
    // but JSON escapes each `\u0000` into 6 bytes (~2.4 MB > 2 MiB) -> MUST throw QuotaExceededError!
    expect(DEVICE_STORAGE_MAX_STORE_MESSAGE_BYTES).toBe(2 * 1024 * 1024);
    const postedBeforeEscaped = posted.length;
    expectQuotaThrow(() => storage.set("k1", "\u0000".repeat(400_000)));
    expect(storage.get("k1")).toBe("v1");
    expect(posted.length).toBe(postedBeforeEscaped);

    // Total cap: > 4 MiB UTF-8
    const smallCapStorage = createMobileDeviceStorage({
      initialValues: { a: "12345" }, // 6 bytes
      postMessage: (m) => posted.push(m),
      maxTotalBytes: 20,
    });
    expectQuotaThrow(() => smallCapStorage.set("b", "123456789012345")); // 6 + 16 = 22 > 20
    expect(smallCapStorage.get("b")).toBeNull();
    // Overwriting existing key within cap succeeds
    smallCapStorage.set("a", "1234567890123456789"); // 1 + 19 = 20 <= 20
    expect(smallCapStorage.get("a")).toBe("1234567890123456789");
    expect(DEVICE_STORAGE_MAX_TOTAL_BYTES).toBe(4 * 1024 * 1024);

    // Deleting with null removes locally and posts null
    storage.set("k1", null);
    expect(storage.get("k1")).toBeNull();
    expect(posted.at(-1)).toEqual({ v: 1, type: "store", key: "k1", value: null });

    // Local prefix purge does not post extra store messages
    const beforePrefixCount = posted.length;
    storage.set("c:srv-1:ui", "1");
    storage.set("c:srv-2:ui", "2");
    const countAfterSets = posted.length;
    storage.removeByPrefixLocal("c:srv-1:");
    expect(storage.get("c:srv-1:ui")).toBeNull();
    expect(storage.get("c:srv-2:ui")).toBe("2");
    expect(posted.length).toBe(countAfterSets);
    expect(countAfterSets).toBe(beforePrefixCount + 2);
  });
});
