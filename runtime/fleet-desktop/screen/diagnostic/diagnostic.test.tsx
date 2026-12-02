// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it } from "vitest";

import {
  createMemoryDesktopBridge,
  resolveDesktopBridge,
  type BridgeTitleBarCutouts,
  type DesktopPreloadApi,
} from "../bridge-client.js";
import { createDesktopScreenSlots } from "../slots/index.js";
import { createDiagnosticMountScreen } from "./diagnostic-app.js";

function flushTimers(ms = 32): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("Diagnostic screen", () => {
  it("mounts via MountScreen, signals ready, and records machine-readable DOM data attributes for credential and refusal checks", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const fake = createMemoryDesktopBridge({ rateLimitBurst: 5 });
    const slotsHandle = createDesktopScreenSlots(fake.bridge);
    const mount = createDiagnosticMountScreen({ mode: "memory-fake", bridge: fake.bridge, fake });

    const rootEl = document.createElement("div");
    document.body.appendChild(rootEl);

    let handle: { unmount(): void } | null = null;
    try {
      await act(async () => {
        handle = mount(rootEl, slotsHandle.slots);
      });
      await act(async () => {
        await flushTimers(50);
      });

      const diagRoot = rootEl.querySelector("[data-fleet-diagnostic='ready']");
      expect(diagRoot).not.toBeNull();
      expect(diagRoot?.getAttribute("data-bridge-mode")).toBe("memory-fake");
      expect(diagRoot?.getAttribute("data-home-connection-id")).toBe("home");
      expect(diagRoot?.getAttribute("data-ready-signaled")).toBe("true");
      expect(fake.calls.some((c) => c.action === "shell.signalReady")).toBe(true);

      // Credential & address non-leakage check passes cleanly.
      const credBtn = rootEl.querySelector("[data-testid='btn-check-credentials']") as HTMLButtonElement;
      await act(async () => {
        credBtn.click();
      });
      const credResult = rootEl.querySelector("[data-result-for='check-credentials']");
      expect(credResult?.getAttribute("data-status")).toBe("ok");

      // Device font list non-leakage check passes cleanly.
      const fontLeakBtn = rootEl.querySelector("[data-testid='btn-check-font-non-leak']") as HTMLButtonElement;
      await act(async () => {
        fontLeakBtn.click();
        await flushTimers();
      });
      const fontLeakResult = rootEl.querySelector("[data-result-for='check-font-non-leak']");
      expect(fontLeakResult?.getAttribute("data-status")).toBe("ok");

      // Unlisted action, invalid args, and rate limit refusal buttons record rejected status.
      for (const [btnId, resultId] of [
        ["btn-refusal-unlisted", "refusal-unlisted"],
        ["btn-refusal-invalid-args", "refusal-invalid-args"],
        ["btn-refusal-rate-limit", "refusal-rate-limit"],
      ] as const) {
        const btn = rootEl.querySelector(`[data-testid='${btnId}']`) as HTMLButtonElement;
        await act(async () => {
          btn.click();
          await flushTimers();
        });
        const entry = rootEl.querySelector(`[data-result-for='${resultId}']`);
        expect(entry?.getAttribute("data-status")).toBe("rejected");
      }
    } finally {
      await act(async () => {
        handle?.unmount();
      });
      slotsHandle.dispose();
      rootEl.remove();
    }
  });

  it("adapts partial DesktopPreloadApi (bootstrap + shell + on.shell*), fills missing domains with fake, and renders domain sources", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const realCalls: Array<{ readonly method: string; readonly args: unknown }> = [];
    const cutoutsListeners = new Set<(cutouts: BridgeTitleBarCutouts) => void>();

    const preloadApi: DesktopPreloadApi = {
      bootstrap: {
        schemaVersion: 1,
        platform: "darwin",
        appVersion: "0.49.2",
        locale: "ko",
        storage: { entries: { "fleet-console.theme-hint": "dark" }, maxBytes: 5 * 1024 * 1024 },
        connections: { all: [], homeId: null, preferredId: null },
        window: {
          state: { fullscreen: false, maximized: false, focused: true },
          insets: { top: 0, right: 0, bottom: 0, left: 0 },
          titleBar: {
            supported: true,
            supportsBackdropTransparent: false,
            cutouts: { bandHeight: 52, leading: { width: 92, height: 52 }, trailing: null },
          },
        },
        managed: { targets: [], canAddManaged: false, canRequestPermission: true, canCaptureWindow: true },
        pages: { viewport: null, presentations: [] },
        fonts: { scale: 1 },
        updates: { enabled: false, state: { phase: "idle" } },
        popupLayer: { mode: "same-document" },
      },
      shell: {
        async signalReady() {
          realCalls.push({ method: "signalReady", args: {} });
          return { ok: true };
        },
        async setLocale(args) {
          realCalls.push({ method: "setLocale", args });
          if (args.locale.includes(" ")) {
            throw new Error("Error invoking remote method 'fleet-desktop:call': Error: bridge_rejected:invalid_args");
          }
          return { ok: true };
        },
        async setAppearance(args) {
          realCalls.push({ method: "setAppearance", args });
          return { ok: true };
        },
        async storageSet(args) {
          realCalls.push({ method: "storageSet", args });
          return { ok: true };
        },
        async openExternal(args) {
          realCalls.push({ method: "openExternal", args });
          if (!args.url.startsWith("https://")) {
            throw new Error("Error invoking remote method 'fleet-desktop:call': Error: bridge_rejected:invalid_args");
          }
          return { ok: true };
        },
        async windowMinimize() {
          realCalls.push({ method: "windowMinimize", args: {} });
          return { ok: true };
        },
        async windowToggleMaximize() {
          realCalls.push({ method: "windowToggleMaximize", args: {} });
          return { ok: true };
        },
        async windowClose() {
          realCalls.push({ method: "windowClose", args: {} });
          return { ok: true };
        },
        async titleBarSetBand(args) {
          realCalls.push({ method: "titleBarSetBand", args });
          if (args.height < 24) {
            throw new Error("Error invoking remote method 'fleet-desktop:call': Error: bridge_rejected:invalid_args");
          }
          const next: BridgeTitleBarCutouts = {
            bandHeight: args.height,
            leading: { width: 92, height: args.height },
            trailing: null,
          };
          for (const listener of cutoutsListeners) listener(next);
          return { ok: true };
        },
        async titleBarSetBackdropTransparent(args) {
          realCalls.push({ method: "titleBarSetBackdropTransparent", args });
          return { ok: true };
        },
        async managedRun(args) {
          realCalls.push({ method: "managedRun", args });
          return { ok: false, reason: "not_managed" };
        },
        async managedRequestPermission(args) {
          realCalls.push({ method: "managedRequestPermission", args });
          return { ok: false };
        },
        async managedWslList() {
          realCalls.push({ method: "managedWslList", args: {} });
          return { distros: [] };
        },
        async managedWslInspect(args) {
          realCalls.push({ method: "managedWslInspect", args });
          return { ok: false, error: "failed" };
        },
        async managedWslAdd(args) {
          realCalls.push({ method: "managedWslAdd", args });
          return { ok: false, error: "failed" };
        },
        async managedGetDetails(args) {
          realCalls.push({ method: "managedGetDetails", args });
          return { details: null };
        },
        async managedTakeOver(args) {
          realCalls.push({ method: "managedTakeOver", args });
          return { ok: false, reason: "not_managed" };
        },
        async managedUpdate(args) {
          realCalls.push({ method: "managedUpdate", args });
          return { ok: false, reason: "not_managed" };
        },
        async managedRemove(args) {
          realCalls.push({ method: "managedRemove", args });
          return { ok: false, reason: "not_managed" };
        },
        async managedOpenLogsFolder(args) {
          realCalls.push({ method: "managedOpenLogsFolder", args });
          return { ok: true };
        },
      },
      updates: {
        async check() {
          realCalls.push({ method: "updates.check", args: {} });
          return { ok: true };
        },
        async download() {
          realCalls.push({ method: "updates.download", args: {} });
          return { ok: true };
        },
        async install() {
          realCalls.push({ method: "updates.install", args: {} });
          return { ok: true };
        },
      },
      connections: {
        async add(args) {
          realCalls.push({ method: "connections.add", args });
          if (args.accessLink.trim().length === 0) {
            throw new Error("Error invoking remote method 'fleet-desktop:call': Error: bridge_rejected:invalid_args");
          }
          return { ok: false, reason: "unreachable" };
        },
        async forget(args) {
          realCalls.push({ method: "connections.forget", args });
          return { ok: true };
        },
        async rename(args) {
          realCalls.push({ method: "connections.rename", args });
          return { ok: true };
        },
        async join(args) {
          realCalls.push({ method: "connections.join", args });
          return { kind: "unreachable", retryAfterMs: null };
        },
        async setClosed(args) {
          realCalls.push({ method: "connections.setClosed", args });
          return { ok: true };
        },
        async cancelRelay(args) {
          realCalls.push({ method: "connections.cancelRelay", args });
          return { ok: true };
        },
        async socketOpen(args) {
          realCalls.push({ method: "connections.socketOpen", args });
          return { ok: false, kind: "unreachable", code: "unavailable" };
        },
        async socketSend(args) {
          realCalls.push({ method: "connections.socketSend", args });
          return { ok: false };
        },
        async socketAck(args) {
          realCalls.push({ method: "connections.socketAck", args });
          return { ok: true };
        },
        async socketClose(args) {
          realCalls.push({ method: "connections.socketClose", args });
          return { ok: true };
        },
      },
      pages: {
        async attach(args) {
          realCalls.push({ method: "pages.attach", args });
          return { ok: true };
        },
        async setBounds(args) {
          realCalls.push({ method: "pages.setBounds", args });
          return { ok: true };
        },
        async detach(args) {
          realCalls.push({ method: "pages.detach", args });
          return { ok: true };
        },
        async selectSpace(args) {
          realCalls.push({ method: "pages.selectSpace", args });
          return { ok: true };
        },
        async focusWindow(args) {
          realCalls.push({ method: "pages.focusWindow", args });
          return { ok: true };
        },
        async closeWindow(args) {
          realCalls.push({ method: "pages.closeWindow", args });
          return { ok: true };
        },
        async setForwardedShortcuts(args) {
          realCalls.push({ method: "pages.setForwardedShortcuts", args });
          return { ok: true };
        },
        async attachmentResult(args) {
          realCalls.push({ method: "pages.attachmentResult", args });
          return { ok: true };
        },
      },
      popups: {
        async setState(args) {
          realCalls.push({ method: "popups.setState", args });
          return { ok: true };
        },
        async setSlots(args) {
          realCalls.push({ method: "popups.setSlots", args });
          return { ok: true };
        },
      },
      on: {
        shellInsetsChanged: () => () => {},
        shellWindowStateChanged: () => () => {},
        shellTitleBarCutoutsChanged: (listener) => {
          cutoutsListeners.add(listener);
          return () => cutoutsListeners.delete(listener);
        },
        shellStoragePrefixRemoved: () => () => {},
        shellManagedTargetsChanged: () => () => {},
        shellManagedDetailsChanged: () => () => {},
        connectionsChanged: () => () => {},
        connectionsExternalAdd: () => () => {},
        connectionsWake: () => () => {},
        connectionsSocketMessage: () => () => {},
        connectionsSocketClosed: () => () => {},
        pagesViewportChanged: () => () => {},
        pagesPresentationChanged: () => () => {},
        pagesHostRequest: () => () => {},
        pagesAttachment: () => () => {},
        updatesStateChanged: () => () => {},
      },
    };

    const resolved = resolveDesktopBridge({ fleetDesktop: preloadApi });
    expect(resolved.mode).toBe("preload");
    expect(resolved.domainSources).toEqual({
      bootstrap: "preload",
      shell: "preload-partial",
      connections: "preload",
      popups: "preload",
      pages: "preload",
      chrome: "fake-fallback",
      fonts: "fake-fallback",
      updates: "preload",
      on: "preload-partial",
    });
    expect(resolved.preloadDomains).toEqual(["bootstrap", "shell", "connections", "popups", "pages", "updates", "on"]);
    expect(resolved.fakeFallbackDomains).toEqual(["chrome", "fonts"]);

    const slotsHandle = createDesktopScreenSlots(resolved.bridge);
    const mount = createDiagnosticMountScreen(resolved);
    const rootEl = document.createElement("div");
    document.body.appendChild(rootEl);

    let handle: { unmount(): void } | null = null;
    try {
      await act(async () => {
        handle = mount(rootEl, slotsHandle.slots);
      });
      await act(async () => {
        await flushTimers(50);
      });

      const diagRoot = rootEl.querySelector("[data-fleet-diagnostic='ready']");
      expect(diagRoot?.getAttribute("data-bridge-mode")).toBe("preload");
      expect(diagRoot?.getAttribute("data-preload-domains")).toBe("bootstrap,shell,connections,popups,pages,updates,on");
      expect(diagRoot?.getAttribute("data-fake-domains")).toBe("chrome,fonts");
      expect(rootEl.querySelector("[data-testid='domain-source-shell']")?.getAttribute("data-source")).toBe("preload-partial");
      expect(rootEl.querySelector("[data-testid='domain-source-connections']")?.getAttribute("data-source")).toBe("preload");

      // Click real shell buttons and confirm they call the real preload API and receive shellTitleBarCutoutsChanged.
      const bandBtn = rootEl.querySelector("[data-testid='btn-titlebar-band']") as HTMLButtonElement;
      await act(async () => {
        bandBtn.click();
        await flushTimers();
      });
      expect(realCalls.some((c) => c.method === "signalReady")).toBe(true);
      expect(realCalls.some((c) => c.method === "titleBarSetBand" && (c.args as { height: number }).height === 44)).toBe(true);
      const shellStateText = rootEl.querySelector("[data-testid='shell-state-json']")?.textContent ?? "";
      expect(shellStateText).toContain('"bandHeight": 44');

      // Invalid-args refusal parses Electron-prefixed `bridge_rejected:invalid_args`.
      const invalidBtn = rootEl.querySelector("[data-testid='btn-refusal-invalid-args']") as HTMLButtonElement;
      await act(async () => {
        invalidBtn.click();
        await flushTimers();
      });
      expect(rootEl.querySelector("[data-result-for='refusal-invalid-args']")?.getAttribute("data-status")).toBe("rejected");
    } finally {
      await act(async () => {
        handle?.unmount();
      });
      slotsHandle.dispose();
      rootEl.remove();
    }
  });
});
