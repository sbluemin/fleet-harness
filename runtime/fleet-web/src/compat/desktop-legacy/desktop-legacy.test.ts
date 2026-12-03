import { SCREEN_BUNDLED_FONTS } from "@fleet-console/screen/fonts";
import type { ScreenSlots } from "@fleet-console/screen/slots";
import { describe, expect, it } from "vitest";

import type { EventSourceLike } from "../../web-connection.js";
import { createDesktopLegacySlots, type DesktopLegacyWindow } from "./index.js";

const API_CONTRACT_PATH = "/api/v1/contract";

class FakeEventSource implements EventSourceLike {
  readonly url: string;
  onopen: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  readyState = 0;
  closed = false;
  private readonly listeners = new Map<string, Set<(event: { readonly data?: unknown }) => void>>();

  constructor(url: string) {
    this.url = url;
  }

  addEventListener(type: string, listener: (event: { readonly data?: unknown }) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  close(): void {
    this.closed = true;
    this.readyState = 2;
  }

  emitOpen(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  emitError(): void {
    this.onerror?.({});
  }

  emit(type: string, payload: unknown): void {
    const data = typeof payload === "string" ? payload : JSON.stringify(payload);
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener({ data });
    }
  }
}

interface FakeEl {
  readonly tagName: string;
  readonly attrs: Map<string, string>;
  readonly style: Record<string, string> & {
    setProperty(name: string, value: string): void;
    removeProperty(name: string): void;
  };
  readonly children: FakeEl[];
  hidden: boolean;
  removed: boolean;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  appendChild(child: FakeEl): FakeEl;
  remove(): void;
}

function createFakeEl(tagName: string): FakeEl {
  const attrs = new Map<string, string>();
  const styleMap = new Map<string, string>();
  const children: FakeEl[] = [];
  const style = new Proxy(
    {
      setProperty(name: string, value: string) {
        styleMap.set(name, value);
      },
      removeProperty(name: string) {
        styleMap.delete(name);
      },
    } as Record<string, unknown>,
    {
      get(target, prop) {
        if (prop in target) return target[prop as string];
        return styleMap.get(String(prop)) ?? "";
      },
      set(_target, prop, value) {
        styleMap.set(String(prop), String(value));
        return true;
      },
    },
  ) as FakeEl["style"];

  const el: FakeEl = {
    tagName: tagName.toUpperCase(),
    attrs,
    style,
    children,
    hidden: false,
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
    appendChild(child: FakeEl) {
      children.push(child);
      return child;
    },
    remove() {
      el.removed = true;
    },
  };
  return el;
}

function createFakeDesktopDom(options: {
  readonly outerHeight?: number;
  readonly innerHeight?: number;
  readonly brandMarkPresent?: boolean;
  readonly brandMarkHidden?: boolean;
  readonly protocol?: string;
  readonly host?: string;
  readonly hostname?: string;
} = {}) {
  const docElement = Object.assign(createFakeEl("html"), { lang: "en" });
  const body = createFakeEl("body");
  const docListeners = new Map<string, Set<(event: unknown) => void>>();
  const winListeners = new Map<string, Set<(event: unknown) => void>>();
  let brandMark: FakeEl | null = null;
  if (options.brandMarkPresent) {
    brandMark = createFakeEl("button");
    brandMark.setAttribute("data-fleet-brand-mark", "");
    if (options.brandMarkHidden) brandMark.hidden = true;
    body.appendChild(brandMark);
  }

  const doc = {
    documentElement: docElement,
    body,
    visibilityState: "visible",
    hasFocus: () => true,
    createElement: (tag: string) => createFakeEl(tag),
    querySelector(selector: string) {
      if (selector === "[data-fleet-brand-mark]") {
        return brandMark ?? body.children.find((child) => child.getAttribute("data-fleet-brand-mark") !== null) ?? null;
      }
      return null;
    },
    addEventListener(type: string, listener: (event: unknown) => void) {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: (event: unknown) => void) {
      docListeners.get(type)?.delete(listener);
    },
  };

  const protocol = options.protocol ?? "http:";
  const hostname = options.hostname ?? "127.0.0.1";
  const host = options.host ?? `${hostname}:4310`;
  const win: DesktopLegacyWindow & { dispatch(type: string, event?: unknown): void } = {
    outerHeight: options.outerHeight ?? 1000,
    innerHeight: options.innerHeight ?? 800, // zoomFactor = 1.25
    devicePixelRatio: 2,
    location: {
      protocol,
      host,
      hostname,
      origin: `${protocol}//${host}`,
    },
    requestAnimationFrame(cb) {
      cb(0);
      return 1;
    },
    cancelAnimationFrame() {},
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
    dispatch(type: string, event: unknown = {}) {
      for (const listener of [...(winListeners.get(type) ?? [])]) listener(event);
    },
  };

  return { doc, docElement, body, win };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function flushMicrotasks(turns = 32): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

describe("compat/desktop-legacy", () => {
  it("taps shared /api/v1/objectives/events with 0 extra EventSources, bridges shell/updates/managed/ready signals and macOS cutouts", async () => {
    const dom = createFakeDesktopDom({ outerHeight: 1000, innerHeight: 800, brandMarkPresent: false });
    const sources: FakeEventSource[] = [];
    const requests: Array<{ readonly url: string; readonly method: string; readonly body: unknown }> = [];
    const navigated: string[] = [];

    const handle = createDesktopLegacySlots({
      platform: "darwin",
      document: dom.doc as unknown as Document,
      window: dom.win,
      autoFetch: false,
      navigate: (url) => navigated.push(url),
      mediaDevices: {
        async getDisplayMedia() {
          throw new Error("Permission denied");
        },
      },
      connection: {
        isLoopback: true,
        location: { protocol: "http:", host: "127.0.0.1:4310", hostname: "127.0.0.1" },
        createEventSource(url) {
          const es = new FakeEventSource(url);
          sources.push(es);
          return es;
        },
        async fetch(input, init) {
          const url = String(input);
          const method = init?.method ?? "GET";
          const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
          requests.push({ url, method, body });
          if (url === API_CONTRACT_PATH) {
            return jsonResponse({
              contract: { major: 1, minor: 0 },
              server: { id: "srv-home", version: "1.324.0" },
              capabilities: ["browser"],
            });
          }
          if (url === "/api/v1/desktop/screen-permission") {
            return jsonResponse({ reason: "screen_recording_permission_required" });
          }
          return jsonResponse({ ok: true });
        },
      },
    });

    await flushMicrotasks();
    const slots: ScreenSlots = handle.slots;
    expect(slots.connections.home).toBe(handle.connection);
    expect(handle.connection.status.get()).toBe("open");
    expect(slots.shell.layout).toBe("wide");
    expect(slots.shell.routeBase).toBe("/console");
    expect(slots.fonts.bundled).toEqual(SCREEN_BUNDLED_FONTS);
    expect(slots.fonts.deviceFonts.get()).toBe("unavailable");

    // macOS cutouts divided by zoomFactor (1000 / 800 = 1.25 → 92 / 1.25 = 73.6), no backdrop overlay toggle.
    expect(slots.shell.window?.titleBar?.cutouts.get()).toEqual({
      bandHeight: 52,
      leading: { width: 92 / 1.25, height: 52 },
      trailing: null,
    });
    expect(slots.shell.window?.titleBar?.setBackdropTransparent).toBeNull();
    expect(dom.docElement.style["--desktop-zoom"]).toBe("");
    expect(dom.docElement.style["--desktop-traffic-bottom"]).toBe("");

    // managed.targets stays [] until desktop:shell confirms homeOrigin === origin.
    expect(slots.shell.managed?.targets.get()).toEqual([]);

    // Opening /api/v1/objectives/events creates ONLY 1 EventSource, shared between screen and compat tap.
    const stream = handle.connection.events("/api/v1/objectives/events");
    expect(sources).toHaveLength(1);
    sources[0]?.emitOpen();
    expect(stream.state.get()).toBe("open");

    sources[0]?.emit("desktop:shell", {
      homeOrigin: "http://127.0.0.1:4310",
      version: "0.49.2",
      capabilities: ["browser-surface-spaces"],
    });
    expect(slots.shell.appVersion).toBe("0.49.2");
    expect(slots.shell.managed?.targets.get()).toEqual(["home"]);

    // Sidebar section CustomEvent adds managed targets.
    dom.win.dispatch("fleet:console-section-state", {
      detail: {
        v: 1,
        entries: [
          { id: "home-entry", home: true, lifecycle: "running", actions: ["restart"] },
          { id: "wsl-ubuntu", management: "this-desktop", lifecycle: "stopped", actions: ["start"] },
          { id: "remote", kind: "remote" },
        ],
      },
    });
    expect(slots.shell.managed?.targets.get()).toEqual(["home", "wsl-ubuntu"]);
    const controls = slots.shell.managed!;
    expect([...controls.states.get()]).toEqual([
      ["home", { lifecycle: "running", actions: ["restart"] }],
      ["wsl-ubuntu", { lifecycle: "stopped", actions: ["start"] }],
    ]);
    await slots.shell.managed?.run("home", "restart");
    expect(navigated[0]).toContain("desktop-surface=console-section-command");
    expect(decodeURIComponent(navigated[0] ?? "")).toContain("\"home-entry\"");

    await controls.run("wsl-ubuntu", "start");
    expect(decodeURIComponent(navigated[1] ?? "")).toContain(JSON.stringify({ lifecycle: { id: "wsl-ubuntu", action: "start" } }));
    dom.win.dispatch("fleet:console-section-state", { detail: { v: 1, entries: [
      { id: "home-entry", home: true, lifecycle: "starting", actions: [] },
    ] } });
    expect([...controls.states.get()]).toEqual([["home", { lifecycle: "starting", actions: [] }]]);

    // captureWindow translates screen_recording_permission_required → "screen-recording-permission".
    const capture = await slots.shell.managed?.captureWindow?.("home", "win-1");
    expect(capture).toEqual({ ok: false, reason: "screen-recording-permission" });

    // requestPermission forwards screen-recording and accessibility commands to /api/v1/desktop/window/command.
    await slots.shell.managed?.requestPermission?.("home", "screen-recording");
    await slots.shell.managed?.requestPermission?.("home", "accessibility");
    expect(
      requests
        .filter((r) => r.url === "/api/v1/desktop/window/command")
        .map((r) => (r.body as { command?: string })?.command),
    ).toEqual(["open-screen-recording-settings", "request-accessibility-permission"]);

    // desktop:shell-update SSE drives UpdateSlot state and commands post check/download/restart.
    sources[0]?.emit("desktop:shell-update", { stage: "downloading", version: "0.50.0", percent: 42.4 });
    expect(slots.updates?.state.get()).toEqual({ phase: "downloading", version: "0.50.0", progress: 42 });
    sources[0]?.emit("desktop:shell-update", { stage: "ready", version: "0.50.0" });
    expect(slots.updates?.state.get()).toEqual({ phase: "ready", version: "0.50.0" });
    await slots.updates?.check();
    await slots.updates?.download?.();
    await slots.updates?.install();
    expect(
      requests
        .filter((r) => r.url === "/api/v1/desktop/shell-update/command")
        .map((r) => (r.body as { command: string }).command),
    ).toEqual(["check", "download", "restart"]);

    // Ready signals: data-fleet-console-ready, fallback [data-fleet-brand-mark] when absent, console-ready POST.
    slots.shell.signalReady?.();
    expect(dom.docElement.getAttribute("data-fleet-console-ready")).toBe("");
    expect(dom.body.children.some((c) => c.getAttribute("data-fleet-brand-mark-fallback") === "")).toBe(true);
    expect(
      requests.some(
        (r) => r.url === "/api/v1/desktop/window/command" && (r.body as { command?: string })?.command === "console-ready",
      ),
    ).toBe(true);

    const releaseHold = slots.popups.hold();
    expect(handle.getPopupCounts()).toEqual({ hold: 1, show: 0 });
    releaseHold();
    expect(handle.getPopupCounts()).toEqual({ hold: 0, show: 0 });

    handle.dispose();
    expect(sources[0]?.closed).toBe(true);
  });

  it("translates legacy home PageSlot (pane -> detached, no-op detach, focusWindow, attach PNG, shortcuts) and Windows overlay", async () => {
    const dom = createFakeDesktopDom({ outerHeight: 1000, innerHeight: 1000, brandMarkPresent: true });
    const sources: FakeEventSource[] = [];
    const requests: Array<{ readonly url: string; readonly method: string; readonly body: unknown }> = [];

    const handle = createDesktopLegacySlots({
      platform: "win32",
      document: dom.doc as unknown as Document,
      window: dom.win,
      autoFetch: false,
      shortcutsDebounceMs: 0,
      initialCapabilities: ["browser-surface-spaces"],
      connection: {
        isLoopback: true,
        location: { protocol: "http:", host: "127.0.0.1:4310", hostname: "127.0.0.1" },
        createEventSource(url) {
          const es = new FakeEventSource(url);
          sources.push(es);
          return es;
        },
        async fetch(input, init) {
          const url = String(input);
          const method = init?.method ?? "GET";
          const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
          requests.push({ url, method, body });
          if (url === API_CONTRACT_PATH) {
            return jsonResponse({
              contract: { major: 1, minor: 0 },
              server: { id: "srv-home", version: "1.324.0" },
              capabilities: ["browser"],
            });
          }
          if (url === "/api/v1/browser/objectives/global/surface") {
            const action = (body as { action?: string })?.action;
            if (action === "open") return jsonResponse({ surface: { id: "surf-1", mode: "pane" } });
            if (action === "close") return jsonResponse({ surface: null });
          }
          return jsonResponse({ ok: true });
        },
      },
    });

    await flushMicrotasks();
    const { slots } = handle;
    const surface = { connectionId: "home", surfaceId: "global" } as const;

    // Visible [data-fleet-brand-mark] already exists → signalReady does NOT create a fallback element.
    slots.shell.signalReady?.();
    expect(dom.body.children.some((c) => c.getAttribute("data-fleet-brand-mark-fallback") === "")).toBe(false);

    // Windows trailing cutout starts at 138 and setBackdropTransparent sends PUT /api/v1/desktop/theme/overlay.
    expect(slots.shell.window?.titleBar?.cutouts.get().trailing).toEqual({ width: 138, height: 52 });
    slots.shell.window?.titleBar?.setBackdropTransparent?.(true);
    await flushMicrotasks();
    expect(requests.filter((r) => r.url === "/api/v1/desktop/theme/overlay")).toEqual([
      { url: "/api/v1/desktop/theme/overlay", method: "PUT", body: { transparent: true } },
    ]);

    const stream = handle.connection.events("/api/v1/objectives/events");
    sources[0]?.emitOpen();

    // attach() opens legacy pane, projects to "detached" (NOT "attached"), hides Windows trailing cutout,
    // and returned detach() is a strict no-op (never closes the pane).
    const hostRequests: Array<{ readonly action: "show" | "hide" }> = [];
    slots.pages!.onHostRequest((req) => hostRequests.push({ action: req.action }));

    const detach = slots.pages!.attach(surface, createFakeEl("div") as unknown as HTMLElement);
    await flushMicrotasks();
    expect(slots.pages!.presentation(surface).get()).toBe("detached");
    expect(dom.docElement.getAttribute("data-browser-pane")).toBeNull();
    expect(slots.shell.window?.titleBar?.cutouts.get().trailing).toBeNull();

    const surfacePostsBeforeDetach = requests.filter((r) => r.url === "/api/v1/browser/objectives/global/surface").length;
    detach();
    await flushMicrotasks();
    expect(requests.filter((r) => r.url === "/api/v1/browser/objectives/global/surface").length).toBe(surfacePostsBeforeDetach);
    expect(slots.pages!.presentation(surface).get()).toBe("detached");

    // focusWindow() on legacy pane is a no-op (never closes an open pane); closeWindow() closes pane -> presentation "none".
    const surfacePostsBeforePaneFocus = requests.filter((r) => r.url === "/api/v1/browser/objectives/global/surface").length;
    slots.pages!.focusWindow(surface);
    await flushMicrotasks();
    expect(requests.filter((r) => r.url === "/api/v1/browser/objectives/global/surface").length).toBe(surfacePostsBeforePaneFocus);
    expect(slots.pages!.presentation(surface).get()).toBe("detached");

    slots.pages!.closeWindow(surface);
    await flushMicrotasks();
    expect(requests.filter((r) => r.url === "/api/v1/browser/objectives/global/surface").at(-1)?.body).toEqual({
      action: "close",
      id: "surf-1",
    });
    expect(slots.pages!.presentation(surface).get()).toBe("none");
    expect(dom.docElement.getAttribute("data-browser-pane")).toBeNull();
    expect(slots.shell.window?.titleBar?.cutouts.get().trailing).toEqual({ width: 138, height: 52 });

    // closeWindow() while presentation is "none" is a no-op.
    const surfacePostsWhileClosed = requests.filter((r) => r.url === "/api/v1/browser/objectives/global/surface").length;
    slots.pages!.closeWindow(surface);
    await flushMicrotasks();
    expect(requests.filter((r) => r.url === "/api/v1/browser/objectives/global/surface").length).toBe(surfacePostsWhileClosed);

    sources[0]?.emit("browser:state", { browserId: "global", surface: { id: "surf-2", mode: "window" } });
    expect(slots.pages!.presentation(surface).get()).toBe("detached");
    expect(dom.docElement.getAttribute("data-browser-pane")).toBeNull();
    expect(slots.shell.window?.titleBar?.cutouts.get().trailing).toEqual({ width: 138, height: 52 });

    slots.pages!.focusWindow(surface);
    await flushMicrotasks();
    expect(requests.filter((r) => r.url === "/api/v1/browser/objectives/global/surface").at(-1)?.body).toEqual({
      action: "focus",
      id: "surf-2",
    });

    // closeWindow() on detached window sends action: "close" and transitions presentation to "none".
    slots.pages!.closeWindow(surface);
    await flushMicrotasks();
    expect(requests.filter((r) => r.url === "/api/v1/browser/objectives/global/surface").at(-1)?.body).toEqual({
      action: "close",
      id: "surf-2",
    });
    expect(slots.pages!.presentation(surface).get()).toBe("none");

    // External close via browser:state emits onHostRequest("hide").
    sources[0]?.emit("browser:state", { browserId: "global", surface: { id: "surf-3", mode: "window" } });
    expect(slots.pages!.presentation(surface).get()).toBe("detached");
    sources[0]?.emit("browser:state", { browserId: "global", surface: null });
    expect(slots.pages!.presentation(surface).get()).toBe("none");
    expect(hostRequests).toEqual([{ action: "hide" }]);

    // Failed attach (unsupported capability or failed open POST) emits onHostRequest("hide") so BrowserColumn collapses.
    const failedDom = createFakeDesktopDom();
    const failedHideRequests: Array<{ readonly action: "show" | "hide" }> = [];
    const failedHandle = createDesktopLegacySlots({
      platform: "darwin",
      document: failedDom.doc as unknown as Document,
      window: failedDom.win,
      autoFetch: false,
      initialCapabilities: ["browser-surface-spaces"],
      connection: {
        isLoopback: true,
        fetch: async (input) => {
          if (String(input) === "/api/v1/browser/objectives/global/surface") {
            return jsonResponse({ error: "browser_unavailable" }, 409);
          }
          return jsonResponse({}, 404);
        },
      },
    });
    failedHandle.slots.pages!.onHostRequest((req) => failedHideRequests.push({ action: req.action }));
    failedHandle.slots.pages!.attach(surface, createFakeEl("div") as unknown as HTMLElement);
    await flushMicrotasks();
    expect(failedHideRequests).toEqual([{ action: "hide" }]);
    failedHandle.dispose();

    const incapableDom = createFakeDesktopDom();
    const incapableHideRequests: Array<{ readonly action: "show" | "hide" }> = [];
    const incapableHandle = createDesktopLegacySlots({
      platform: "darwin",
      document: incapableDom.doc as unknown as Document,
      window: incapableDom.win,
      autoFetch: false,
      initialCapabilities: [],
      connection: { isLoopback: true, fetch: async () => jsonResponse({}, 404) },
    });
    incapableHandle.slots.pages!.onHostRequest((req) => incapableHideRequests.push({ action: req.action }));
    incapableHandle.slots.pages!.attach(surface, createFakeEl("div") as unknown as HTMLElement);
    await flushMicrotasks();
    expect(incapableHideRequests).toEqual([{ action: "hide" }]);
    incapableHandle.dispose();

    // browser:attach decodes base64 PNG to Blob and stops at the first listener returning true.
    const attachments: Array<{ readonly kind: string; readonly mime: string; readonly size: number }> = [];
    slots.pages!.onAttachment((att) => {
      attachments.push({ kind: att.kind, mime: att.image.type, size: att.image.size });
      return true;
    });
    sources[0]?.emit("browser:attach", {
      kind: "annotation",
      mime: "image/png",
      data: Buffer.from([137, 80, 78, 71]).toString("base64"),
    });
    expect(attachments).toEqual([{ kind: "annotation", mime: "image/png", size: 4 }]);

    // selectSpace + setForwardedShortcuts.
    slots.pages!.selectSpace(surface, "space-42");
    slots.pages!.setForwardedShortcuts(["Meta+K", "Meta+K", "Meta+B"]);
    await flushMicrotasks();
    expect(requests.find((r) => r.url === "/api/v1/desktop/window/command" && (r.body as { command?: string })?.command === "select-browser-space")?.body).toEqual({
      command: "select-browser-space",
      spaceId: "space-42",
    });
    expect(requests.find((r) => r.url === "/api/v1/browser/shortcuts")?.body).toEqual({
      shortcuts: ["Meta+K", "Meta+B"],
    });

    // SSE reconnect reconciles Windows transparent overlay automatically.
    const overlayBeforeReconnect = requests.filter((r) => r.url === "/api/v1/desktop/theme/overlay").length;
    handle.connection.wake("online");
    await flushMicrotasks();
    sources[1]?.emitOpen();
    await flushMicrotasks();
    expect(requests.filter((r) => r.url === "/api/v1/desktop/theme/overlay").length).toBe(overlayBeforeReconnect + 1);

    // pagehide resets Windows overlay to transparent: false.
    dom.win.dispatch("pagehide");
    expect(requests.filter((r) => r.url === "/api/v1/desktop/theme/overlay").at(-1)?.body).toEqual({
      transparent: false,
    });

    stream.close();
    handle.dispose();
  });

  it("guards non-idempotent remote toggle-browser-viewer by checking GET /api/v1/browser viewerOpen === false first", async () => {
    const dom = createFakeDesktopDom({ protocol: "https:", host: "remote.example:7443", hostname: "remote.example" });
    let viewerOpen = true;
    const windowCommands: Array<Record<string, unknown>> = [];

    const handle = createDesktopLegacySlots({
      platform: "darwin",
      isLoopback: false,
      document: dom.doc as unknown as Document,
      window: dom.win,
      autoFetch: false,
      initialCapabilities: ["browser-viewer-shell"],
      connection: {
        isLoopback: false,
        closedStorage: null,
        location: { protocol: "https:", host: "remote.example:7443", hostname: "remote.example" },
        async fetch(input, init) {
          const url = String(input);
          if (url === "/api/v1/join") return jsonResponse({ access: "full" });
          if (url === API_CONTRACT_PATH) {
            return jsonResponse({
              contract: { major: 1, minor: 0 },
              server: { id: "srv-remote", version: "1.324.0" },
              capabilities: ["browser"],
            });
          }
          if (url === "/api/v1/browser") return jsonResponse({ viewerOpen });
          if (url === "/api/v1/desktop/window/command" && typeof init?.body === "string") {
            windowCommands.push(JSON.parse(init.body) as Record<string, unknown>);
          }
          return jsonResponse({ ok: true });
        },
      },
    });

    await flushMicrotasks();
    const surface = { connectionId: "remote", surfaceId: "global" } as const;
    expect(handle.slots.connections.home).toBeNull();
    expect(handle.slots.shell.managed).toBeNull();

    // When viewerOpen is already true, attach() MUST NOT send toggle-browser-viewer (would close it!).
    handle.slots.pages!.attach(surface, createFakeEl("div") as unknown as HTMLElement);
    await flushMicrotasks();
    expect(windowCommands).toEqual([]);
    expect(handle.slots.pages!.presentation(surface).get()).toBe("detached");

    // When viewerOpen is false, attach() DOES send toggle-browser-viewer once.
    viewerOpen = false;
    handle.slots.pages!.attach(surface, createFakeEl("div") as unknown as HTMLElement);
    await flushMicrotasks();
    expect(windowCommands).toEqual([{ command: "toggle-browser-viewer" }]);
    expect(handle.slots.pages!.presentation(surface).get()).toBe("detached");

    // focusWindow() on remote viewer is a no-op (never sends toggle-browser-viewer to close an open viewer).
    handle.slots.pages!.focusWindow(surface);
    await flushMicrotasks();
    expect(windowCommands).toEqual([{ command: "toggle-browser-viewer" }]);
    expect(handle.slots.pages!.presentation(surface).get()).toBe("detached");

    // closeWindow() checks GET /api/v1/browser first: when already closed (viewerOpen === false), sends NO toggle and flips to "none".
    viewerOpen = false;
    handle.slots.pages!.closeWindow(surface);
    await flushMicrotasks();
    expect(windowCommands).toEqual([{ command: "toggle-browser-viewer" }]);
    expect(handle.slots.pages!.presentation(surface).get()).toBe("none");

    // closeWindow() while presentation is "none" is a no-op.
    handle.slots.pages!.closeWindow(surface);
    await flushMicrotasks();
    expect(windowCommands).toEqual([{ command: "toggle-browser-viewer" }]);

    // Re-open, then closeWindow() while viewerOpen === true sends toggle-browser-viewer once and transitions to "none".
    handle.slots.pages!.attach(surface, createFakeEl("div") as unknown as HTMLElement);
    await flushMicrotasks();
    expect(windowCommands).toEqual([
      { command: "toggle-browser-viewer" },
      { command: "toggle-browser-viewer" },
    ]);
    expect(handle.slots.pages!.presentation(surface).get()).toBe("detached");

    viewerOpen = true;
    handle.slots.pages!.closeWindow(surface);
    await flushMicrotasks();
    expect(windowCommands).toEqual([
      { command: "toggle-browser-viewer" },
      { command: "toggle-browser-viewer" },
      { command: "toggle-browser-viewer" },
    ]);
    expect(handle.slots.pages!.presentation(surface).get()).toBe("none");

    handle.dispose();
  });

  it("computes FontSlot.deviceFonts across home, capable remote, in-run denial, and legacy shell without local-fonts capability", async () => {
    // 1. Home loopback Console with queryLocalFonts → pre-granted ("granted").
    const homeDom = createFakeDesktopDom();
    const homeWin: DesktopLegacyWindow = {
      ...homeDom.win,
      async queryLocalFonts() {
        return [{ family: "Inter" }];
      },
    };
    const homeHandle = createDesktopLegacySlots({
      platform: "darwin",
      document: homeDom.doc as unknown as Document,
      window: homeWin,
      autoFetch: false,
      permissions: null,
      connection: { isLoopback: true, fetch: async () => jsonResponse({}, 404) },
    });
    expect(homeHandle.slots.fonts.deviceFonts.get()).toBe("granted");
    expect(await homeHandle.slots.fonts.listDeviceFonts()).toEqual([{ family: "Inter", monospace: false }]);
    homeHandle.slots.shell.setLocale("ko");
    expect(homeDom.doc.documentElement.lang).toBe("en");
    homeHandle.dispose();

    // 2. Remote Console where shell announces `local-fonts`: stays "unavailable" until BOTH initial
    //    permissions.query and /api/v1/desktop/shell settle (preventing button/denial flicker), then
    //    becomes "prompt", navigates to ?desktop-surface=local-fonts, flips to "denied" on refusal, and recovers to "granted".
    const remoteDom = createFakeDesktopDom({ protocol: "https:", host: "remote.example:7443", hostname: "remote.example" });
    let focused = true;
    (remoteDom.doc as { hasFocus: () => boolean }).hasFocus = () => focused;
    let remotePermState: "denied" | "granted" = "denied";
    const navigated: string[] = [];
    const remotePermDeferred: { resolve: ((status: { state: "denied" | "granted" }) => void) | null } = { resolve: null };
    const shellFetchDeferred: { resolve: ((res: Response) => void) | null } = { resolve: null };
    let permCalls = 0;

    const remoteWin: DesktopLegacyWindow & { dispatch(type: string, event?: unknown): void } = {
      ...remoteDom.win,
      async queryLocalFonts() {
        return [{ family: "JetBrains Mono" }];
      },
    };

    const remoteHandle = createDesktopLegacySlots({
      platform: "darwin",
      isLoopback: false,
      document: remoteDom.doc as unknown as Document,
      window: remoteWin,
      autoFetch: true,
      remoteFontsDialogTimeoutMs: 20,
      remoteFontsPollMs: 5,
      remoteFontsPollAttempts: 2,
      remoteFontsUnseenPollMs: 10,
      remoteFontsUnseenLimitMs: 30,
      navigate(url) {
        navigated.push(url);
        // Simulate modal dialog taking focus and returning focus without granting.
        focused = false;
        remoteWin.dispatch("blur");
        setTimeout(() => {
          focused = true;
          remoteWin.dispatch("focus");
        }, 5);
      },
      permissions: {
        query() {
          permCalls += 1;
          if (permCalls === 1) {
            return new Promise((resolve) => {
              remotePermDeferred.resolve = resolve;
            });
          }
          return Promise.resolve({ state: remotePermState });
        },
      },
      connection: {
        isLoopback: false,
        closedStorage: null,
        fetch: async (input) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          if (url.endsWith("/api/v1/desktop/shell")) {
            return await new Promise<Response>((resolve) => {
              shellFetchDeferred.resolve = resolve;
            });
          }
          return jsonResponse({}, 404);
        },
      },
    });

    // Neither initial permission nor shell capability snapshot has resolved yet -> "unavailable".
    expect(remoteHandle.slots.fonts.deviceFonts.get()).toBe("unavailable");
    // Even after Electron reports raw "denied", wait for the initial /api/v1/desktop/shell snapshot before surfacing "denied".
    remotePermDeferred.resolve?.({ state: remotePermState });
    await flushMicrotasks();
    expect(remoteHandle.slots.fonts.deviceFonts.get()).toBe("unavailable");
    // Shell snapshot arrives with `local-fonts` capability -> transitions directly to "prompt".
    shellFetchDeferred.resolve?.(jsonResponse({
      homeOrigin: "http://127.0.0.1:4100",
      version: "0.49.2",
      capabilities: ["local-fonts"],
    }));
    await flushMicrotasks();
    expect(remoteHandle.slots.fonts.deviceFonts.get()).toBe("prompt");

    // Refused confirmation → listDeviceFonts returns null and deviceFonts flips to "denied" for this run.
    const deniedResult = await remoteHandle.slots.fonts.listDeviceFonts();
    expect(deniedResult).toBeNull();
    expect(navigated[0]).toContain("desktop-surface=local-fonts");
    expect(remoteHandle.slots.fonts.deviceFonts.get()).toBe("denied");

    // Late shell grant picked up on focus → recovers to "granted" and lists fonts without navigating again.
    remotePermState = "granted";
    remoteWin.dispatch("focus");
    await flushMicrotasks();
    expect(remoteHandle.slots.fonts.deviceFonts.get()).toBe("granted");
    expect(await remoteHandle.slots.fonts.listDeviceFonts()).toEqual([{ family: "JetBrains Mono", monospace: false }]);
    expect(navigated).toHaveLength(1);
    remoteHandle.dispose();

    // 3. Older remote shell without `local-fonts` capability → exposes raw permission query result ("denied").
    const oldDom = createFakeDesktopDom({ protocol: "https:", host: "remote.example:7443", hostname: "remote.example" });
    const oldHandle = createDesktopLegacySlots({
      platform: "darwin",
      isLoopback: false,
      document: oldDom.doc as unknown as Document,
      window: {
        ...oldDom.win,
        async queryLocalFonts() {
          return [{ family: "Inter" }];
        },
      },
      autoFetch: false,
      initialCapabilities: [],
      permissions: {
        async query() {
          return { state: "denied" };
        },
      },
      connection: { isLoopback: false, closedStorage: null, fetch: async () => jsonResponse({}, 404) },
    });
    await flushMicrotasks();
    expect(oldHandle.slots.fonts.deviceFonts.get()).toBe("denied");
    expect(await oldHandle.slots.fonts.listDeviceFonts()).toBeNull();
    oldHandle.dispose();
  });
});
