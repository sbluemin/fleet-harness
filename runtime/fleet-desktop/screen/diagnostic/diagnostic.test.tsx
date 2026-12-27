// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

import {
  BRIDGE_BOOTSTRAP_CHANNEL,
  BRIDGE_CALL_CHANNEL,
  BRIDGE_EVENT_CHANNEL,
  DESKTOP_BRIDGE_EVENTS,
  type DesktopBootstrapData as RawDesktopBootstrapData,
  type DesktopBridgeEventTopic,
} from "../../bridge/index.js";
import { createScreenPreloadApi, type PreloadIpcClient } from "../../preload/api.js";
import {
  createMemoryDesktopBridge,
  PRELOAD_BRIDGE_DOMAINS,
  PRELOAD_BRIDGE_METHODS,
  PRELOAD_ON_TOPIC_MAPPINGS,
  resolveDesktopBridge,
  type BridgeTitleBarCutouts,
  type DesktopPreloadApi,
} from "../bridge-client.js";
import { RuntimeUiHost } from "../runtime-ui/RuntimeUiHost.js";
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
      // Preview memory-fake mode shows the preview fake badge and fake-method summary.
      expect(rootEl.querySelector("[data-testid='badge-fake-count']")).not.toBeNull();
      expect(rootEl.querySelector("[data-testid='bridge-domain-details-json']")?.textContent).toContain("previewFakeMethods");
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

  it("never mixes fake methods or fake data into preload mode, hides fake UI in preload diagnostic, and surfaces missing methods as failures", async () => {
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
        companionChat: createMemoryDesktopBridge().bridge.bootstrap.companionChat,
        companion: { enabled: false },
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
        async openLocalPath() { return { ok: false, reason: "unsupported" }; },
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
        async chooseStartupConsole() { return { target: null }; },
        async managedWslList() {
          realCalls.push({ method: "managedWslList", args: {} });
          return { ok: true, distros: [] };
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
        async managedCheckTools(args) {
          realCalls.push({ method: "managedCheckTools", args });
          return { ok: false };
        },
        async managedTakeOver(args) {
          realCalls.push({ method: "managedTakeOver", args });
          return { ok: false, reason: "not_managed" };
        },
        async managedMaintenance(args) {
          realCalls.push({ method: "managedMaintenance", args });
          return { ok: false, reason: "not_managed" };
        },
        async managedRemove(args) {
          realCalls.push({ method: "managedRemove", args });
          return { ok: false, reason: "not_managed" };
        },
        async managedSshList() { return { candidates: [], jobs: [] }; },
        async managedSshConnect() { return { job: null }; },
        async managedSshTrust() { return { ok: true }; },
        async managedSshDismiss() { return { ok: true }; },
        async managedSetAutostart() { return { ok: true }; },
        async managedUninstall() { return { ok: true }; },
        async managedOpenLogsFolder(args) {
          realCalls.push({ method: "managedOpenLogsFolder", args });
          return { ok: true };
        },
        async managedPrepareCapture(args) {
          realCalls.push({ method: "managedPrepareCapture", args });
          return { ok: false, reason: "unavailable" };
        },
        async managedClearCapture() {
          realCalls.push({ method: "managedClearCapture", args: {} });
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
      companion: {
        ...createMemoryDesktopBridge().bridge.companion,
        async enter() { return { ok: true }; },
        async getState() {
          realCalls.push({ method: "companion.getState", args: {} });
          return {
            enabled: false,
            overlayVisible: false,
            mainWindowVisible: true,
            homeConnectionId: null,
            chatOpen: false,
            chatConnectionId: null, chatPlanning: false, chatInFront: false,
          };
        },
        async setEnabled(args) {
          realCalls.push({ method: "companion.setEnabled", args });
          return {
            enabled: args.enabled,
            overlayVisible: args.enabled,
            mainWindowVisible: true,
            homeConnectionId: null,
            chatOpen: false,
            chatConnectionId: null, chatPlanning: false, chatInFront: false,
          };
        },
        async setShortcut(args) {
          realCalls.push({ method: "companion.setShortcut", args });
          return {
            enabled: false,
            overlayVisible: false,
            mainWindowVisible: true,
            homeConnectionId: null,
            chatOpen: false,
            chatConnectionId: null, chatPlanning: false, chatInFront: false,
          };
        },
        async setPreferences(args) {
          realCalls.push({ method: "companion.setPreferences", args });
          return this.getState();
        },
        async summonChat() {
          realCalls.push({ method: "companion.summonChat", args: {} });
          return { ok: true };
        },
        async openChat(args) {
          realCalls.push({ method: "companion.openChat", args: args ?? {} });
          return { ok: true };
        },
        async openFlow(args) {
          realCalls.push({ method: "companion.openFlow", args: args ?? {} });
          return { ok: true };
        },
        async closeFlow() {
          realCalls.push({ method: "companion.closeFlow", args: {} });
          return { ok: true };
        },
        async setWorldVisible(args) {
          realCalls.push({ method: "companion.setWorldVisible", args });
          return { ok: true };
        },
        async openMainWindow(args) {
          realCalls.push({ method: "companion.openMainWindow", args: args ?? {} });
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
        async setBounds(args) {
          realCalls.push({ method: "pages.setBounds", args });
          return { ok: true };
        },
        async selectSpace(args) {
          realCalls.push({ method: "pages.selectSpace", args });
          return { ok: true };
        },
        async openWindow(args) {
          realCalls.push({ method: "pages.openWindow", args });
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
        async completeToastMouse(args) {
          realCalls.push({ method: "popups.completeToastMouse", args });
          return { ok: true };
        },
      },
      chrome: Object.fromEntries(
        PRELOAD_BRIDGE_METHODS.chrome.map((method) => [
          method,
          async (args: unknown) => {
            realCalls.push({ method: `chrome.${method}`, args });
            return { ok: true };
          },
        ]),
      ) as unknown as DesktopPreloadApi["chrome"],
      streamSender: {
        async reportCapabilities(args) {
          realCalls.push({ method: "streamSender.reportCapabilities", args });
          return { ok: true };
        },
        async syncComputerTargets(args) {
          realCalls.push({ method: "streamSender.syncComputerTargets", args });
          return { ok: true };
        },
        async sendPacket(args) {
          realCalls.push({ method: "streamSender.sendPacket", args });
          return { ok: true };
        },
        async reportTargetEvent(args) {
          realCalls.push({ method: "streamSender.reportTargetEvent", args });
          return { ok: true };
        },
        async ackFrame(args) {
          realCalls.push({ method: "streamSender.ackFrame", args });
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
        shellManagedSshJobsChanged: () => () => {},
        shellManagedDetailsChanged: () => () => {},
        shellOpenBrowserHandoff: () => () => {},
        connectionsChanged: () => () => {},
        connectionsExternalAdd: () => () => {},
        connectionsWake: () => () => {},
        connectionsSocketMessage: () => () => {},
        connectionsSocketClosed: () => () => {},
        pagesViewportChanged: () => () => {},
        pagesPresentationChanged: () => () => {},
        pagesAttachment: () => () => {},
        chromeSnapshot: () => () => {},
        updatesStateChanged: () => () => {},
        companionChatTargetChanged: () => () => {},
        companionThemeChanged: () => () => {},
        companionLocaleChanged: () => () => {},
        companionStateChanged: () => () => {},
        companionFocusCommodore: () => () => {},
        companionFlowClosed: () => () => {},
        streamSenderCommand: () => () => {},
        streamSenderFrame: () => () => {},
      },
    };

    const resolved = resolveDesktopBridge({ fleetDesktop: preloadApi });
    expect(resolved.mode).toBe("preload");
    expect(resolved.fake).toBeUndefined();
    expect("fake" in resolved).toBe(false);
    expect(resolved.missingMethods).toEqual([]);
    expect(resolved.missingTopics).toEqual([]);
    expect(resolved.domainSources).toEqual({
      bootstrap: "preload",
      shell: "preload",
      connections: "preload",
      popups: "preload",
      pages: "preload",
      chrome: "preload",
      updates: "preload",
      companion: "preload",
      streamSender: "preload",
      on: "preload",
    });
    expect(resolved.preloadDomains).toEqual(["bootstrap", "shell", "connections", "popups", "pages", "chrome", "updates", "companion", "streamSender", "on"]);
    expect(resolved.unavailableDomains).toEqual([]);
    expect(resolved.bridge.chrome).toBeDefined();
    expect("fonts" in resolved.bridge).toBe(false);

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
      expect(diagRoot?.getAttribute("data-preload-domains")).toBe("bootstrap,shell,connections,popups,pages,chrome,updates,companion,streamSender,on");
      expect(diagRoot?.getAttribute("data-unavailable-domains")).toBe("");
      expect(diagRoot?.getAttribute("data-missing-methods")).toBe("");
      // Preload mode NEVER renders fake-preview badge or fake-method summary.
      expect(rootEl.querySelector("[data-testid='badge-fake-count']")).toBeNull();
      expect(rootEl.querySelector("[data-testid='bridge-domain-details-json']")).toBeNull();
      expect(rootEl.querySelector("[data-testid='domain-source-shell']")?.getAttribute("data-source")).toBe("preload");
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

    // Missing methods/topics in preload mode NEVER fall back to fake data:
    // methods reject with `bridge_unavailable:*`, topics subscribe as silent no-ops,
    // and AddManagedDialog surfaces the failure instead of fake WSL distros.
    const partialShell = { ...preloadApi.shell } as Record<string, unknown>;
    delete partialShell.managedWslList;
    const partialChrome = { ...preloadApi.chrome } as Record<string, unknown>;
    delete partialChrome.navigate;
    const partialOn = { ...preloadApi.on } as Record<string, unknown>;
    delete partialOn.shellManagedDetailsChanged;
    delete partialOn.chromeSnapshot;

    const partialResolved = resolveDesktopBridge({
      fleetDesktop: {
        ...preloadApi,
        bootstrap: {
          ...preloadApi.bootstrap,
          platform: "win32",
          managed: { ...preloadApi.bootstrap.managed, canAddManaged: true },
        },
        shell: partialShell,
        chrome: partialChrome,
        updates: undefined,
        on: partialOn,
      },
    });
    expect(partialResolved.mode).toBe("preload");
    expect(partialResolved.fake).toBeUndefined();
    expect("fake" in partialResolved).toBe(false);
    expect(partialResolved.domainSources.shell).toBe("preload-partial");
    expect(partialResolved.domainSources.chrome).toBe("preload-partial");
    expect(partialResolved.domainSources.updates).toBe("unavailable");
    expect(partialResolved.domainSources.on).toBe("preload-partial");
    expect(partialResolved.missingMethods).toEqual([
      "shell.managedWslList",
      "chrome.navigate",
      "updates.check",
      "updates.download",
      "updates.install",
    ]);
    expect(partialResolved.missingTopics).toEqual(["shellManagedDetailsChanged", "chromeSnapshot"]);
    await expect(partialResolved.bridge.shell.managedWslList()).rejects.toThrow(
      /bridge_unavailable:shell\.managedWslList/u,
    );
    await expect(
      partialResolved.bridge.chrome.navigate({
        surface: { connectionId: "home", surfaceId: "global" },
        url: "https://example.com",
      }),
    ).rejects.toThrow(/bridge_unavailable:chrome\.navigate/u);
    await expect(partialResolved.bridge.updates.check()).rejects.toThrow(
      /bridge_unavailable:updates\.check/u,
    );
    const noopListener = vi.fn();
    const unsubMissingTopic = partialResolved.bridge.on.managedDetailsChanged(noopListener);
    expect(typeof unsubMissingTopic).toBe("function");
    unsubMissingTopic();
    expect(noopListener).not.toHaveBeenCalled();

    // Render AddManagedDialog against the partial preload and prove it displays failure UI with zero fake distros.
    const partialSlots = createDesktopScreenSlots(partialResolved.bridge);
    const screenRoot = document.createElement("div");
    const hostMount = document.createElement("div");
    document.body.appendChild(screenRoot);
    document.body.appendChild(hostMount);
    const rtuiRoot = createRoot(hostMount);
    try {
      await act(async () => {
        rtuiRoot.render(
          <RuntimeUiHost
            bridge={partialResolved.bridge}
            popups={partialSlots.slots.popups}
            controller={partialSlots.runtimeUi}
            screenRoot={screenRoot}
          />,
        );
      });
      await act(async () => {
        partialSlots.runtimeUi.openAddManaged();
        await flushTimers(50);
      });
      const dialog = document.querySelector("[data-testid='rtui-add-managed-dialog']");
      expect(dialog).not.toBeNull();
      expect(dialog?.querySelector("[data-testid='rtui-wsl-error']")).not.toBeNull();
      expect(dialog?.querySelector("[data-testid='rtui-wsl-list']")).toBeNull();
      expect(dialog?.textContent ?? "").not.toContain("Ubuntu-24.04");
      expect(dialog?.textContent ?? "").not.toContain("Debian");
    } finally {
      await act(async () => {
        rtuiRoot.unmount();
      });
      partialSlots.dispose();
      hostMount.remove();
      screenRoot.remove();
    }
  });

  it("maintains exact 1:1 parity between real preload/api.ts exposure and screen/bridge-client.ts consumption", async () => {
    const bootstrap: RawDesktopBootstrapData = {
      schemaVersion: 1,
      platform: "win32",
      appVersion: "0.50.0",
      locale: "en",
      storage: { entries: {}, maxBytes: 5 * 1024 * 1024 },
      connections: { all: [], homeId: null, preferredId: null },
      window: {
        state: { fullscreen: false, maximized: false, focused: true },
        insets: { top: 0, right: 0, bottom: 0, left: 0 },
        titleBar: {
          supported: true,
          supportsBackdropTransparent: false,
          cutouts: { bandHeight: 52, leading: null, trailing: null },
        },
      },
      managed: { targets: [], canAddManaged: true, canRequestPermission: false, canCaptureWindow: true },
      pages: { viewport: null, presentations: [] },
      fonts: { scale: 1 },
      updates: { enabled: true, state: { phase: "idle" } },
      companionChat: createMemoryDesktopBridge().bridge.bootstrap.companionChat,
      companion: { enabled: false },
      popupLayer: { mode: "same-document" },
    };

    const invoked: Array<{ readonly channel: string; readonly action: string; readonly args: unknown }> = [];
    let eventHandler: ((_event: unknown, envelope: unknown) => void) | null = null;
    const ipc: PreloadIpcClient = {
      sendSync(channel) {
        expect(channel).toBe(BRIDGE_BOOTSTRAP_CHANNEL);
        return bootstrap;
      },
      async invoke(channel, action, args) {
        invoked.push({ channel, action, args });
        return { ok: true };
      },
      on(channel, listener) {
        expect(channel).toBe(BRIDGE_EVENT_CHANNEL);
        eventHandler = listener;
      },
    };

    const preloadApi = createScreenPreloadApi(ipc) as unknown as Record<string, Record<string, unknown>>;

    // 1. Exact 1:1 domain parity
    const exposedDomains = Object.keys(preloadApi)
      .filter((key) => key !== "bootstrap" && key !== "on")
      .sort();
    expect(exposedDomains).toEqual([...PRELOAD_BRIDGE_DOMAINS].sort());
    expect(Object.keys(PRELOAD_BRIDGE_METHODS).sort()).toEqual(exposedDomains);

    // 2. Exact 1:1 method parity per domain
    for (const domain of PRELOAD_BRIDGE_DOMAINS) {
      const exposedMethods = Object.keys(preloadApi[domain] ?? {}).sort();
      const consumedMethods = [...PRELOAD_BRIDGE_METHODS[domain]].sort();
      expect(exposedMethods, `preload domain ${domain} method mismatch`).toEqual(consumedMethods);
    }

    // 3. Exact 1:1 event subscribe topic parity
    const exposedOnMethods = Object.keys(preloadApi.on ?? {}).sort();
    const consumedOnMethods = PRELOAD_ON_TOPIC_MAPPINGS.map((m) => m.preloadMethod).sort();
    expect(exposedOnMethods).toEqual(consumedOnMethods);

    // 4. resolveDesktopBridge binds every single preload action & event with zero missing, zero unavailable, and zero fake
    const resolved = resolveDesktopBridge({ fleetDesktop: preloadApi });
    expect(resolved.mode).toBe("preload");
    expect(resolved.fake).toBeUndefined();
    expect("fake" in resolved).toBe(false);
    expect(resolved.missingMethods).toEqual([]);
    expect(resolved.missingTopics).toEqual([]);
    expect(resolved.unavailableDomains).toEqual([]);
    for (const domain of PRELOAD_BRIDGE_DOMAINS) {
      expect(resolved.domainSources[domain]).toBe("preload");
    }
    expect(resolved.domainSources.bootstrap).toBe("preload");
    expect(resolved.domainSources.on).toBe("preload");

    // Exact 1:1 shape: zero extra/optional domains, methods, or topics on both preload and memory-fake bridges.
    const fakeBridgeRecord = createMemoryDesktopBridge().bridge as unknown as Record<string, Record<string, unknown>>;
    expect(Object.keys(fakeBridgeRecord).sort()).toEqual(["bootstrap", "on", ...PRELOAD_BRIDGE_DOMAINS].sort());
    for (const domain of PRELOAD_BRIDGE_DOMAINS) {
      expect(Object.keys(fakeBridgeRecord[domain] ?? {}).sort()).toEqual([...PRELOAD_BRIDGE_METHODS[domain]].sort());
    }
    expect(Object.keys(fakeBridgeRecord.on ?? {}).sort()).toEqual(
      PRELOAD_ON_TOPIC_MAPPINGS.map((m) => m.clientMethod).sort(),
    );

    const bridgeRecord = resolved.bridge as unknown as Record<string, Record<string, (args?: unknown) => Promise<unknown>>>;
    expect(Object.keys(resolved.bridge).sort()).toEqual(["bootstrap", "on", ...PRELOAD_BRIDGE_DOMAINS].sort());
    for (const domain of PRELOAD_BRIDGE_DOMAINS) {
      expect(Object.keys(bridgeRecord[domain] ?? {}).sort()).toEqual([...PRELOAD_BRIDGE_METHODS[domain]].sort());
    }
    expect(Object.keys(resolved.bridge.on).sort()).toEqual(
      PRELOAD_ON_TOPIC_MAPPINGS.map((m) => m.clientMethod).sort(),
    );

    // Every single method on every preload domain forwards to real ipc.invoke with exact wire action name.
    for (const domain of PRELOAD_BRIDGE_DOMAINS) {
      for (const method of PRELOAD_BRIDGE_METHODS[domain]) {
        const probe = { probe: `${domain}.${method}` };
        await bridgeRecord[domain]![method]!(probe);
        expect(invoked.at(-1)).toEqual({
          channel: BRIDGE_CALL_CHANNEL,
          action: `${domain}.${method}`,
          args: probe,
        });
      }
    }

    // Every single event topic in DESKTOP_BRIDGE_EVENTS delivers payloads through resolved.bridge.on and unsubscribes cleanly.
    const topicBySubscribeMethod = new Map<string, string>(
      (Object.keys(DESKTOP_BRIDGE_EVENTS) as DesktopBridgeEventTopic[]).map((topic) => [
        DESKTOP_BRIDGE_EVENTS[topic].subscribeMethod,
        DESKTOP_BRIDGE_EVENTS[topic].topic,
      ]),
    );
    expect(eventHandler).not.toBeNull();
    const onRecord = resolved.bridge.on as unknown as Record<string, (listener: (payload: unknown) => void) => () => void>;
    for (const mapping of PRELOAD_ON_TOPIC_MAPPINGS) {
      const wireTopic = topicBySubscribeMethod.get(mapping.preloadMethod);
      expect(wireTopic, `missing wire topic for ${mapping.preloadMethod}`).toBeDefined();
      const received: unknown[] = [];
      const unsub = onRecord[mapping.clientMethod]!((payload) => received.push(payload));
      const sample = { marker: mapping.preloadMethod };
      eventHandler!({}, { topic: wireTopic, payload: sample });
      expect(received).toEqual([sample]);
      unsub();
      eventHandler!({}, { topic: wireTopic, payload: { marker: "after-unsub" } });
      expect(received).toEqual([sample]);
    }

    // 5. Strict no-fake-mixing guarantee whenever window.fleetDesktop exists:
    //    (a) Even if every domain & event topic is missing from preload, ZERO fake methods/topics are mixed in;
    //        every single action rejects with `bridge_unavailable:<domain>.<method>` and every topic is a silent no-op.
    const emptyPreload = resolveDesktopBridge({ fleetDesktop: { bootstrap } });
    expect(emptyPreload.mode).toBe("preload");
    expect(emptyPreload.fake).toBeUndefined();
    expect("fake" in emptyPreload).toBe(false);
    expect([...emptyPreload.unavailableDomains].sort()).toEqual([...PRELOAD_BRIDGE_DOMAINS, "on"].sort());
    const emptyBridgeRecord = emptyPreload.bridge as unknown as Record<string, Record<string, (args?: unknown) => Promise<unknown>>>;
    for (const domain of PRELOAD_BRIDGE_DOMAINS) {
      for (const method of PRELOAD_BRIDGE_METHODS[domain]) {
        expect(emptyPreload.missingMethods).toContain(`${domain}.${method}`);
        await expect(emptyBridgeRecord[domain]![method]!({})).rejects.toThrow(
          new RegExp(`bridge_unavailable:${domain}\\.${method}`, "u"),
        );
      }
    }
    const emptyOnRecord = emptyPreload.bridge.on as unknown as Record<string, (listener: (payload: unknown) => void) => () => void>;
    for (const mapping of PRELOAD_ON_TOPIC_MAPPINGS) {
      expect(emptyPreload.missingTopics).toContain(mapping.preloadMethod);
      const unsub = emptyOnRecord[mapping.clientMethod]!(() => {
        throw new Error("missing preload topic must stay a silent no-op");
      });
      expect(typeof unsub).toBe("function");
      unsub();
    }

    //    (b) A malformed preload object without `bootstrap` fails closed (`bridge_unavailable:bootstrap`)
    //        instead of silently falling back to `createMemoryDesktopBridge()`.
    expect(() => resolveDesktopBridge({ fleetDesktop: {} })).toThrow(/bridge_unavailable:bootstrap/u);
    expect(() => resolveDesktopBridge({ fleetDesktop: "corrupt" })).toThrow(/bridge_unavailable:bootstrap/u);
  });
});
