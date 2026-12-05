import { SCREEN_BUNDLED_FONTS } from "@fleet-console/screen/fonts";
import type { ScreenSlots } from "@fleet-console/screen/slots";
import {
  createScreenStorage,
  LEGACY_SERVER_STORAGE_MIGRATED_KEY,
  serverStorageKey,
} from "@fleet-console/screen/storage";
import { describe, expect, it } from "vitest";

import {
  classifyMobileLegacyVersion,
  createMobileLegacySlots,
  MOBILE_LEGACY_MIN_SUPPORTED_VERSION,
  type MobileLegacyWindow,
} from "./index.js";

interface FakeElement {
  readonly tagName: string;
  readonly attrs: Map<string, string>;
  readonly style: Record<string, string> & {
    setProperty(name: string, value: string): void;
    removeProperty(name: string): void;
  };
  readonly children: FakeElement[];
  textContent: string;
  type: string;
  removed: boolean;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  appendChild(child: FakeElement): FakeElement;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
  click(): void;
  remove(): void;
}

function createFakeElement(tagName: string): FakeElement {
  const attrs = new Map<string, string>();
  const styleValues = new Map<string, string>();
  const listeners = new Map<string, Set<() => void>>();
  const children: FakeElement[] = [];

  const style = new Proxy(
    {
      setProperty(name: string, value: string) {
        styleValues.set(name, value);
      },
      removeProperty(name: string) {
        styleValues.delete(name);
      },
    } as Record<string, unknown>,
    {
      get(target, prop) {
        if (prop in target) return target[prop as string];
        return styleValues.get(String(prop)) ?? "";
      },
      set(_target, prop, value) {
        styleValues.set(String(prop), String(value));
        return true;
      },
    },
  ) as FakeElement["style"];

  const el: FakeElement = {
    tagName: tagName.toUpperCase(),
    attrs,
    style,
    children,
    textContent: "",
    type: "",
    removed: false,
    setAttribute(name: string, value: string) {
      attrs.set(name, value);
    },
    getAttribute(name: string) {
      return attrs.get(name) ?? null;
    },
    removeAttribute(name: string) {
      attrs.delete(name);
    },
    appendChild(child: FakeElement) {
      children.push(child);
      return child;
    },
    addEventListener(type: string, listener: () => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: () => void) {
      listeners.get(type)?.delete(listener);
    },
    click() {
      for (const listener of [...(listeners.get("click") ?? [])]) listener();
    },
    remove() {
      el.removed = true;
    },
  };
  return el;
}

function createFakeDom() {
  const docElement = createFakeElement("html");
  const body = createFakeElement("body");
  const docListeners = new Map<string, Set<{ readonly listener: (event: unknown) => void; readonly capture: boolean }>>();
  const winListeners = new Map<string, Set<(event: unknown) => void>>();
  const dispatchedWinEvents: string[] = [];
  let visibilityState = "visible";

  const doc = {
    documentElement: Object.assign(docElement, { lang: "en" }),
    body,
    get visibilityState() {
      return visibilityState;
    },
    setVisibilityState(next: string) {
      visibilityState = next;
    },
    createElement(tagName: string) {
      return createFakeElement(tagName);
    },
    addEventListener(type: string, listener: (event: unknown) => void, options?: boolean | { capture?: boolean }) {
      const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      for (const entry of set) {
        if (entry.listener === listener && entry.capture === capture) return;
      }
      set.add({ listener, capture });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, options?: boolean | { capture?: boolean }) {
      const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
      const set = docListeners.get(type);
      if (!set) return;
      for (const entry of set) {
        if (entry.listener === listener && entry.capture === capture) {
          set.delete(entry);
          return;
        }
      }
    },
    dispatch(type: string, event: unknown = {}) {
      const entries = [...(docListeners.get(type) ?? [])];
      // Run capture listeners before bubble listeners (matching DOM EventTarget order).
      for (const entry of entries.filter((item) => item.capture)) entry.listener(event);
      for (const entry of entries.filter((item) => !item.capture)) entry.listener(event);
    },
    listenerCount(type: string, capture?: boolean) {
      const entries = [...(docListeners.get(type) ?? [])];
      return capture === undefined ? entries.length : entries.filter((item) => item.capture === capture).length;
    },
  };

  const win: MobileLegacyWindow & {
    dispatch(type: string, event?: unknown): void;
    readonly dispatchedEvents: readonly string[];
  } = {
    dispatchedEvents: dispatchedWinEvents,
    addEventListener(type: string, listener: (event: unknown) => void) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: (event: unknown) => void) {
      winListeners.get(type)?.delete(listener);
    },
    dispatchEvent(event: Event) {
      dispatchedWinEvents.push(event.type);
      for (const listener of [...(winListeners.get(event.type) ?? [])]) listener(event);
      return true;
    },
    dispatch(type: string, event: unknown = {}) {
      for (const listener of [...(winListeners.get(type) ?? [])]) listener(event);
    },
    requestAnimationFrame(cb) {
      cb(0);
      return 1;
    },
    cancelAnimationFrame() {},
  };

  return { doc, docElement, body, win };
}

function noopFetch(): Promise<Response> {
  return Promise.resolve(new Response(null, { status: 404 }));
}

describe("compat/mobile-legacy", () => {
  it("classifies the three legacy mobile version branches and mounts/updates/dismisses the static banner", () => {
    const mobileUa = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 FleetMobile/0.1.0";

    // Branch 1: FleetMobile UA without version global → pre-0.4.0 (banner shown)
    expect(classifyMobileLegacyVersion({ userAgent: mobileUa, appVersion: null })).toBe("pre-0.4.0");
    // Branch 2: Version global present and below floor (0.9.0) → below-floor (banner shown)
    expect(classifyMobileLegacyVersion({ userAgent: mobileUa, appVersion: "0.8.0" })).toBe("below-floor");
    expect(classifyMobileLegacyVersion({ userAgent: mobileUa, appVersion: "0.9.0-rc.1" })).toBe("below-floor");
    // Branch 3: Version global at or above floor (0.9.0) → supported (banner hidden)
    expect(classifyMobileLegacyVersion({ userAgent: mobileUa, appVersion: MOBILE_LEGACY_MIN_SUPPORTED_VERSION })).toBe("supported");
    expect(classifyMobileLegacyVersion({ userAgent: mobileUa, appVersion: "0.10.0" })).toBe("supported");

    // Mount pre-0.4.0: banner renders in DOM, updates locale, then auto-hides when delayed global reports 0.10.0.
    const preDom = createFakeDom();
    const preHandle = createMobileLegacySlots({
      userAgent: mobileUa,
      document: preDom.doc as unknown as Document,
      window: preDom.win,
      connection: { fetch: noopFetch, closedStorage: null },
    });
    expect(preHandle.getVersionStatus()).toBe("pre-0.4.0");
    expect(preHandle.updateBanner.isVisible()).toBe(true);
    const bannerEl = preHandle.updateBanner.getElement() as unknown as FakeElement;
    expect(bannerEl.getAttribute("data-fleet-mobile-legacy-banner")).toBe("");
    expect(bannerEl.getAttribute("data-mobile-legacy-status")).toBe("pre-0.4.0");
    expect(bannerEl.children[0]?.textContent).toContain("TestFlight");

    preHandle.slots.shell.setLocale("ko");
    expect(bannerEl.children[0]?.textContent).toContain("이전 버전의 Fleet Mobile");
    // Screen owns <html lang>; compat/mobile-legacy only applies locale to its own banner UI.
    expect(preDom.doc.documentElement.lang).toBe("en");

    // Delayed Android injection announces 0.10.0 → banner unmounts automatically.
    preDom.win.__fleetMobileAppearance = {
      v: 1,
      colorMode: "dark",
      systemScheme: "dark",
      fontScale: "default",
      app: { version: "0.10.0" },
    };
    preDom.win.dispatch("fleet-mobile-appearance");
    expect(preHandle.getVersionStatus()).toBe("supported");
    expect(preHandle.updateBanner.isVisible()).toBe(false);
    expect(bannerEl.removed).toBe(true);
    preHandle.dispose();

    // Below-floor (0.8.0) shows versioned banner and dismisses when user clicks close.
    const floorDom = createFakeDom();
    floorDom.win.__fleetMobileAppearance = {
      v: 1,
      colorMode: "system",
      systemScheme: "light",
      fontScale: "default",
      app: { version: "0.8.0" },
    };
    const floorHandle = createMobileLegacySlots({
      userAgent: mobileUa,
      document: floorDom.doc as unknown as Document,
      window: floorDom.win,
      connection: { fetch: noopFetch, closedStorage: null },
    });
    expect(floorHandle.getVersionStatus()).toBe("below-floor");
    expect(floorHandle.updateBanner.isVisible()).toBe(true);
    const floorBanner = floorHandle.updateBanner.getElement() as unknown as FakeElement;
    expect(floorBanner.children[0]?.textContent).toContain("v0.8.0");
    floorBanner.children[1]?.click();
    expect(floorHandle.updateBanner.isVisible()).toBe(false);
    floorHandle.dispose();
  });

  it("bridges appearance, insets, systemBars, back LIFO, signalReady, and drops console.address (detail === null)", () => {
    const dom = createFakeDom();
    const posted: Array<Record<string, unknown>> = [];
    dom.win.__fleetMobileAppearance = {
      v: 1,
      colorMode: "system",
      systemScheme: "light",
      fontScale: "large",
      console: {
        label: "Studio Mac",
        monogram: "SM",
        tone: "teal",
        address: "https://192.168.1.40:7443",
      },
      app: { version: "0.10.0" },
      chrome: { scrim: false, edge: true },
      insets: { top: 44, right: 0, bottom: 34, left: 0 },
    };
    (dom.win as { webkit?: unknown }).webkit = {
      messageHandlers: {
        fleetAppearance: {
          postMessage(body: string) {
            posted.push(JSON.parse(body) as Record<string, unknown>);
          },
        },
      },
    };

    const handle = createMobileLegacySlots({
      userAgent: "Mozilla/5.0 FleetMobile/0.1.0",
      document: dom.doc as unknown as Document,
      window: dom.win,
      connection: { fetch: noopFetch, closedStorage: null },
    });

    const slots: ScreenSlots = handle.slots;
    expect(slots.connections.home).toBeNull();
    expect(slots.connections.all.get()).toEqual([handle.connection]);
    expect(handle.connection.id).toBe("remote");
    expect(handle.connection.kind).toBe("remote");
    expect(handle.connection.label.get()).toBe("Studio Mac");
    expect(handle.connection.mark.get()).toEqual({ letters: "SM", tone: "teal" });
    // Contract v0.11: console.address is never exposed in detail.
    expect(handle.connection.detail.get()).toBeNull();

    expect(slots.shell.layout).toBe("compact");
    expect(slots.shell.routeBase).toBe("/console");
    expect(slots.shell.appVersion).toBe("0.10.0");
    expect(slots.shell.insets.get()).toEqual({ top: 44, right: 0, bottom: 34, left: 0 });
    expect(slots.pages).toBeNull();
    expect(slots.updates).toBeNull();
    expect(slots.fonts.bundled).toEqual(SCREEN_BUNDLED_FONTS);
    expect(slots.fonts.deviceFonts.get()).toBe("unavailable");
    expect(handle.updateBanner.isVisible()).toBe(false);

    // Preferences + systemBars bridging (scrim falls back to bg-deep when chrome.scrim === false).
    // The screen owns DOM attributes (`data-mobile-scheme`, `data-mobile-font-scale`, `--fleet-shell-inset-*`);
    // mobile-legacy exposes only slot values and never stamps or wipes screen DOM attributes.
    expect(dom.docElement.getAttribute("data-mobile-scheme")).toBeNull();
    expect(dom.docElement.getAttribute("data-mobile-font-scale")).toBeNull();
    expect(dom.docElement.style["--fleet-shell-inset-top"]).toBe("");

    expect(slots.shell.preferences?.colorMode.get()).toBe("system");
    expect(slots.shell.preferences?.systemScheme.get()).toBe("light");
    expect(slots.shell.preferences?.textSize.get()).toBe("large");
    slots.shell.preferences?.setColorMode("dark");
    expect(slots.shell.preferences?.colorMode.get()).toBe("dark");
    expect(dom.docElement.getAttribute("data-mobile-scheme")).toBeNull();
    slots.shell.systemBars?.setEdgeToEdge(true);
    slots.shell.systemBars?.setSurfaces({ top: "scrim", bottom: "surface" });
    slots.shell.systemBars?.setSurfaces({ top: "scrim", bottom: "surface" }); // deduped

    expect(posted).toEqual([
      { v: 1, type: "set", colorMode: "dark", fontScale: "large" },
      { v: 1, type: "edge", on: true },
      { v: 1, type: "chrome", top: "bg-deep", bottom: "surface" },
    ]);

    // Resync edge + chrome on `fleet-mobile-appearance` commit event.
    posted.length = 0;
    dom.win.dispatch("fleet-mobile-appearance");
    expect(posted).toEqual([
      { v: 1, type: "edge", on: true },
      { v: 1, type: "chrome", top: "bg-deep", bottom: "surface" },
    ]);

    // Hardware back LIFO stack via window.__fleetMobileBack.
    const calls: string[] = [];
    const unsub1 = slots.shell.back!.register(() => {
      calls.push("bottom");
      return true;
    });
    const unsub2 = slots.shell.back!.register(() => {
      calls.push("top-pass");
      return false;
    });
    expect(dom.win.__fleetMobileBack?.()).toBe(true);
    expect(calls).toEqual(["top-pass", "bottom"]);
    unsub2();
    unsub1();
    expect(dom.win.__fleetMobileBack?.()).toBe(false);

    // Paint readiness signal fires once.
    expect(dom.win.__fleetMobilePaintSignal).toBe(true);
    slots.shell.signalReady?.();
    slots.shell.signalReady?.();
    expect(dom.win.__fleetMobilePainted).toBe(true);
    expect(dom.win.dispatchedEvents).toEqual(["fleet-mobile-painted"]);

    const releaseHold = slots.popups.hold();
    const releaseShow = slots.popups.show();
    expect(handle.getPopupCounts()).toEqual({ hold: 1, show: 1 });
    releaseHold();
    releaseShow();
    expect(handle.getPopupCounts()).toEqual({ hold: 0, show: 0 });

    handle.dispose();
    expect(dom.win.__fleetMobileBack).toBeUndefined();
  });

  it("falls back safely to null preferences and systemBars on pre-0.4.0 mobile shells without appearance global", () => {
    const dom = createFakeDom();
    const handle = createMobileLegacySlots({
      userAgent: "Mozilla/5.0 FleetMobile/0.1.0",
      document: dom.doc as unknown as Document,
      window: dom.win,
      connection: { fetch: noopFetch, closedStorage: null },
    });

    expect(handle.slots.shell.preferences).toBeNull();
    expect(handle.slots.shell.systemBars).toBeNull();
    expect(handle.slots.shell.insets.get()).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
    expect(handle.slots.shell.appVersion).toBeNull();
    handle.dispose();
  });

  it("migrates legacy unprefixed server keys once before mountScreen so remote storage preserves pinned panels and active panel", () => {
    const map = new Map<string, string>([
      ["fleet-console.rail.pinnedPanels", '["objectives","wiki"]'],
      ["fleet-console.rail.activePanelId", "wiki"],
      ["fleet-console.canvas.theater-1", "notes"],
      ["fleet-console.conversation.lastPanel", "taskforce-overview"],
      ["fleet-console.conversation.taskforce.lastTab", "taskforce-overview"],
      ["fleet-console.locale", "ko"],
    ]);
    const webStorage: Storage = {
      get length() { return map.size; },
      clear() { map.clear(); },
      getItem(key) { return map.get(key) ?? null; },
      key(index) { return [...map.keys()][index] ?? null; },
      removeItem(key) { map.delete(key); },
      setItem(key, value) { map.set(key, String(value)); },
    };

    const dom = createFakeDom();
    const handle = createMobileLegacySlots({
      userAgent: "Mozilla/5.0 (Linux; Android 15) FleetMobile/0.1.0",
      document: dom.doc as unknown as Document,
      window: dom.win,
      connection: { fetch: noopFetch, closedStorage: null },
      legacyStorage: webStorage,
    });

    // `mountScreen`과 동일하게 `forServer(conn.id, false)`(remote, home === null)로 읽어도 옛 값이 이어진다.
    const screenStorage = createScreenStorage({
      backend: {
        get: (key) => webStorage.getItem(key),
        set: (key, value) => {
          if (value === null) webStorage.removeItem(key);
          else webStorage.setItem(key, value);
        },
      },
      windowTarget: null,
      documentTarget: null,
    });
    const remoteServer = screenStorage.forServer(handle.connection.id, false);
    expect(handle.connection.id).toBe("remote");
    expect(remoteServer.get("fleet-console.rail.pinnedPanels")).toBe('["objectives","wiki"]');
    expect(remoteServer.get("fleet-console.rail.activePanelId")).toBe("wiki");
    expect(remoteServer.get("fleet-console.canvas.theater-1")).toBe("notes");
    expect(remoteServer.get("fleet-console.conversation.lastPanel")).toBeNull();
    expect(remoteServer.get("fleet-console.conversation.taskforce.lastTab")).toBeNull();
    // 기기 키와 퇴역 대화 사이드바 키는 서버 접두 아래로 복사하지 않고, 옛 키 자체도 롤백 호환을 위해 남긴다.
    expect(webStorage.getItem(serverStorageKey("remote", "fleet-console.locale"))).toBeNull();
    expect(webStorage.getItem(serverStorageKey("remote", "fleet-console.conversation.lastPanel"))).toBeNull();
    expect(webStorage.getItem(serverStorageKey("remote", "fleet-console.conversation.taskforce.lastTab"))).toBeNull();
    expect(webStorage.getItem("fleet-console.rail.pinnedPanels")).toBe('["objectives","wiki"]');
    expect(webStorage.getItem(serverStorageKey("remote", LEGACY_SERVER_STORAGE_MIGRATED_KEY))).toBe("1");

    // 1회 완료 표식 이후에는 사용자가 바꾼 값을 옛 키로 덮어쓰지 않는다.
    remoteServer.set("fleet-console.rail.activePanelId", "objectives");
    screenStorage.flush();
    handle.dispose();

    const handle2 = createMobileLegacySlots({
      userAgent: "Mozilla/5.0 (Linux; Android 15) FleetMobile/0.1.0",
      document: dom.doc as unknown as Document,
      window: dom.win,
      connection: { fetch: noopFetch, closedStorage: null },
      legacyStorage: webStorage,
    });
    expect(remoteServer.get("fleet-console.rail.activePanelId")).toBe("objectives");
    handle2.dispose();
    screenStorage.dispose();
  });

  it("posts { v: 1, type: 'consoles' } to legacy iOS/Android fleetAppearance bridges on switcher clicks and suppresses fallback sheet", () => {
    const createClickEvent = (target: unknown) => {
      let defaultPrevented = false;
      let stopped = false;
      let immediateStopped = false;
      return {
        target,
        get defaultPrevented() { return defaultPrevented; },
        get stopped() { return stopped; },
        get immediateStopped() { return immediateStopped; },
        preventDefault() { defaultPrevented = true; },
        stopPropagation() { stopped = true; },
        stopImmediatePropagation() { immediateStopped = true; },
      };
    };

    const makeSwitcherTarget = (matchedSelector: string | null, opts?: { disabled?: boolean; ariaDisabled?: boolean }) => {
      const button = {
        disabled: opts?.disabled ?? false,
        getAttribute(name: string) {
          return name === "aria-disabled" && opts?.ariaDisabled ? "true" : null;
        },
        closest(selector: string) {
          if (matchedSelector === null) return null;
          return selector.split(",").map((part) => part.trim()).includes(matchedSelector) ? button : null;
        },
      };
      // Nested child (e.g. <span class="mobile-home-console-name"> inside <button>)
      const child = {
        closest(selector: string) {
          return button.closest(selector);
        },
      };
      return { button, child };
    };

    // 1. iOS legacy bridge (webkit.messageHandlers.fleetAppearance)
    const iosDom = createFakeDom();
    const iosPosted: Array<Record<string, unknown>> = [];
    (iosDom.win as { webkit?: unknown }).webkit = {
      messageHandlers: {
        fleetAppearance: {
          postMessage(body: string) {
            iosPosted.push(JSON.parse(body) as Record<string, unknown>);
          },
        },
      },
    };
    const iosHandle = createMobileLegacySlots({
      userAgent: "Mozilla/5.0 (iPhone) FleetMobile/0.1.0",
      document: iosDom.doc as unknown as Document,
      window: iosDom.win,
      connection: { fetch: noopFetch, closedStorage: null },
    });
    expect(iosDom.doc.listenerCount("click", true)).toBe(1);

    const homePill = makeSwitcherTarget(".mobile-home-console");
    const homeEvent = createClickEvent(homePill.child);
    iosDom.doc.dispatch("click", homeEvent);
    expect(homeEvent.defaultPrevented).toBe(true);
    expect(homeEvent.stopped).toBe(true);
    expect(homeEvent.immediateStopped).toBe(true);

    const settingsCard = makeSwitcherTarget(".mobile-console-card");
    const settingsEvent = createClickEvent(settingsCard.button);
    iosDom.doc.dispatch("click", settingsEvent);
    expect(settingsEvent.defaultPrevented).toBe(true);
    expect(settingsEvent.stopped).toBe(true);

    const explicitAttr = makeSwitcherTarget("[data-mobile-console-switcher]");
    const attrEvent = createClickEvent(explicitAttr.button);
    iosDom.doc.dispatch("click", attrEvent);
    expect(attrEvent.defaultPrevented).toBe(true);

    // Disabled switcher and unrelated buttons must not post or suppress click propagation.
    const disabledPill = makeSwitcherTarget(".mobile-home-console", { disabled: true });
    const disabledEvent = createClickEvent(disabledPill.button);
    iosDom.doc.dispatch("click", disabledEvent);
    expect(disabledEvent.defaultPrevented).toBe(false);
    expect(disabledEvent.stopped).toBe(false);

    const unrelated = makeSwitcherTarget(null);
    const unrelatedEvent = createClickEvent(unrelated.button);
    iosDom.doc.dispatch("click", unrelatedEvent);
    expect(unrelatedEvent.defaultPrevented).toBe(false);
    expect(unrelatedEvent.stopped).toBe(false);

    expect(iosPosted).toEqual([
      { v: 1, type: "consoles" },
      { v: 1, type: "consoles" },
      { v: 1, type: "consoles" },
    ]);

    // Dispose detaches capture listener cleanly.
    iosHandle.dispose();
    expect(iosDom.doc.listenerCount("click", true)).toBe(0);
    const afterDisposeEvent = createClickEvent(homePill.button);
    iosDom.doc.dispatch("click", afterDisposeEvent);
    expect(afterDisposeEvent.defaultPrevented).toBe(false);
    expect(iosPosted).toHaveLength(3);

    // 2. Android legacy bridge (window.fleetAppearance)
    const androidDom = createFakeDom();
    const androidPosted: Array<Record<string, unknown>> = [];
    (androidDom.win as { fleetAppearance?: unknown }).fleetAppearance = {
      postMessage(body: string) {
        androidPosted.push(JSON.parse(body) as Record<string, unknown>);
      },
    };
    const androidHandle = createMobileLegacySlots({
      userAgent: "Mozilla/5.0 (Linux; Android 15) FleetMobile/0.1.0",
      document: androidDom.doc as unknown as Document,
      window: androidDom.win,
      connection: { fetch: noopFetch, closedStorage: null },
    });
    const androidEvent = createClickEvent(homePill.child);
    androidDom.doc.dispatch("click", androidEvent);
    expect(androidPosted).toEqual([{ v: 1, type: "consoles" }]);
    expect(androidEvent.defaultPrevented).toBe(true);
    expect(androidEvent.stopped).toBe(true);
    androidHandle.dispose();

    // 3. Pre-0.4.0 mobile shell (no fleetAppearance bridge) falls through so the screen's ConsoleSheet still opens.
    const preDom = createFakeDom();
    const preHandle = createMobileLegacySlots({
      userAgent: "Mozilla/5.0 (iPhone) FleetMobile/0.1.0",
      document: preDom.doc as unknown as Document,
      window: preDom.win,
      connection: { fetch: noopFetch, closedStorage: null },
    });
    const preEvent = createClickEvent(homePill.button);
    preDom.doc.dispatch("click", preEvent);
    expect(preEvent.defaultPrevented).toBe(false);
    expect(preEvent.stopped).toBe(false);
    preHandle.dispose();
  });
});
