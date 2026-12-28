// @vitest-environment jsdom
import { PopupLayerProvider } from "@fleet-console/ui/popup-layer";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

import {
  createMemoryDesktopBridge,
  type BridgeManagedConsoleDetails,
} from "../bridge-client.js";
import { createFontSlot } from "../slots/fonts.js";
import { createDesktopScreenSlots } from "../slots/index.js";
import {
  createChildWindowPopupBackend,
  POPUP_LAYER_DOC_CLASS,
  POPUP_LAYER_ROOT_ID,
} from "../slots/popups.js";
import { ManagedDetailsDialog } from "./ManagedDetailsDialog.js";
import { RuntimeUiHost } from "./RuntimeUiHost.js";

function flushAsync(ms = 16): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createPopupIframeFixture(): {
  readonly popupDoc: Document;
  readonly popupWin: Window;
  readonly openWindow: () => Window;
  readonly cleanup: () => void;
} {
  const iframe = document.createElement("iframe");
  document.body.appendChild(iframe);
  const popupWin = iframe.contentWindow!;
  const popupDoc = iframe.contentDocument!;
  popupDoc.open();
  popupDoc.write(`<!doctype html>
<html lang="en" class="${POPUP_LAYER_DOC_CLASS}" data-theme="dark" data-view-mode="desktop">
  <head>
    <meta charset="UTF-8" />
    <meta name="fleet-popup-mirror-anchor" content="before" />
    <title>Fleet Popup Layer</title>
  </head>
  <body class="fleet-popup-body">
    <div id="${POPUP_LAYER_ROOT_ID}" class="fleet-popup-root" data-popup-layer-mode="child-window"></div>
  </body>
</html>`);
  popupDoc.close();
  return {
    popupDoc,
    popupWin,
    openWindow: () => popupWin,
    cleanup: () => {
      iframe.remove();
    },
  };
}

const FORBIDDEN_ADDRESS_PATTERNS = [
  /https?:\/\//iu,
  /\b127\.0\.0\.1\b/u,
  /\blocalhost\b/iu,
  /\b(?:[0-9]{1,3}\.){3}[0-9]{1,3}:[0-9]{2,5}\b/u,
  /sha256:/iu,
];

function assertNoAddressOrFingerprint(container: HTMLElement): void {
  const text = container.textContent ?? "";
  const html = container.innerHTML;
  for (const pattern of FORBIDDEN_ADDRESS_PATTERNS) {
    expect(text).not.toMatch(pattern);
    expect(html).not.toMatch(pattern);
  }
}

function makeDetails(overrides: Partial<BridgeManagedConsoleDetails> = {}): BridgeManagedConsoleDetails {
  return {
    target: "wsl-ubuntu",
    label: "Ubuntu WSL",
    home: false,
    version: "1.338.0",
    management: "this-desktop",
    path: "wsl",
    lifecycle: "running",
    phase: null,
    phaseStartedAt: null,
    revision: 1,
    unmanage: "stop-first",
    actions: ["restart", "stop"],
    installing: false,
    updating: false,
    takeover: false,
    removable: false,
    failure: null,
    unverified: false,
    maintenance: null,
    move: null,
    moveProgress: null,
    ...overrides,
  };
}

describe("Runtime-owned management UI (screen/runtime-ui/)", () => {
  it("renders ManagedDetailsDialog in a cross-document popup layer with inline confirmation (no ConfirmDialog/second scrim), OS permissions, logs folder placement, bilingual locale, and zero addresses", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

    const fake = createMemoryDesktopBridge({
      bootstrap: {
        platform: "darwin",
        locale: "en",
        managed: {
          targets: ["home", "wsl-ubuntu"],
          canRequestPermission: true,
          canCaptureWindow: true,
        },
        popupLayer: {
          mode: "child-window",
          layerUrl: "fleet-desktop://app/popup.html",
        },
      },
    });

    const initialDetails = makeDetails({
      version: "1.320.0",
      lifecycle: "running",
      revision: 1,
      unmanage: "stop-first",
      actions: ["restart", "stop"],
      maintenance: { kind: "node-only", installed: "22.14.0", target: "22.16.0" },
      permissions: {
        screenRecording: "denied",
        accessibility: "not-determined",
      },
    });
    fake.setManagedDetails("wsl-ubuntu", initialDetails);

    const popupFixture = createPopupIframeFixture();
    const { popupDoc, openWindow } = popupFixture;
    const childBackend = createChildWindowPopupBackend(fake.bridge, {
      screenDocument: document,
      openWindow,
    });
    const slotsHandle = createDesktopScreenSlots(fake.bridge, {
      connections: { fetch: vi.fn(async () => new Response(null, { status: 503 })) },
      popups: { backend: childBackend },
    });

    const hostEl = document.createElement("div");
    document.body.appendChild(hostEl);
    const root: Root = createRoot(hostEl);

    try {
      await act(async () => {
        root.render(
          <RuntimeUiHost
            bridge={fake.bridge}
            popups={slotsHandle.slots.popups}
            controller={slotsHandle.runtimeUi}
            screenRoot={hostEl}
          />,
        );
      });

      await act(async () => {
        slotsHandle.slots.shell.managed!.openDetails!("wsl-ubuntu");
        await flushAsync();
      });

      // Dialog is mounted inside the separate popup Document (child-window backend).
      const dialog = popupDoc.querySelector("[data-testid='rtui-managed-details-dialog']") as HTMLElement;
      expect(dialog).not.toBeNull();
      expect(document.querySelector("[data-testid='rtui-managed-details-dialog']")).toBeNull();
      expect(dialog.ownerDocument).toBe(popupDoc);
      expect(popupDoc.querySelector("[data-testid='rtui-managed-path-tag']")?.textContent).toBe("WSL");
      expect(popupDoc.querySelector("[data-testid='rtui-managed-update-section']")?.textContent).toContain("v22.14.0 → v22.16.0");
      // Running state disables unmanage with reason, and places logs button in footer.
      const unmanageBtn = popupDoc.querySelector("[data-testid='rtui-action-unmanage']") as HTMLButtonElement;
      expect(unmanageBtn.disabled).toBe(true);
      expect(popupDoc.querySelector("[data-testid='rtui-unmanage-why']")?.textContent).toBe("Stop first to stop managing");
      // The disabled danger button names its reason to assistive tech, not only by proximity.
      expect(unmanageBtn.getAttribute("aria-describedby")).toBe(popupDoc.querySelector("[data-testid='rtui-unmanage-why']")?.id);
      expect(popupDoc.querySelector("[data-testid='rtui-managed-footer'] [data-testid='rtui-action-open-logs']")).not.toBeNull();
      assertNoAddressOrFingerprint(dialog);

      // Bilingual locale switch via shell.setLocale("ko") updates open dialog immediately.
      await act(async () => {
        slotsHandle.slots.shell.setLocale("ko");
        await flushAsync();
      });
      expect(dialog.getAttribute("data-locale")).toBe("ko");
      expect(popupDoc.querySelector("[data-testid='rtui-action-open-logs']")?.textContent).toBe("로그 폴더 열기");
      expect(popupDoc.querySelector("[data-testid='rtui-action-update']")?.textContent).toBe("런타임 업데이트");
      expect(popupDoc.querySelector("[data-testid='rtui-unmanage-why']")?.textContent).toBe("중지한 뒤 해제할 수 있어요");

      // Switch back to English and test OS permissions + logs folder.
      await act(async () => {
        slotsHandle.slots.shell.setLocale("en");
        await flushAsync();
      });
      await act(async () => {
        (popupDoc.querySelector("[data-testid='rtui-perm-screen-recording-btn']") as HTMLButtonElement).click();
        (popupDoc.querySelector("[data-testid='rtui-perm-accessibility-btn']") as HTMLButtonElement).click();
        (popupDoc.querySelector("[data-testid='rtui-action-open-logs']") as HTMLButtonElement).click();
        await flushAsync();
      });
      expect(fake.calls.some(
        (c) => c.action === "shell.managedRequestPermission"
          && (c.args as { kind: string }).kind === "screen-recording",
      )).toBe(true);
      expect(fake.calls.some(
        (c) => c.action === "shell.managedRequestPermission"
          && (c.args as { kind: string }).kind === "accessibility",
      )).toBe(true);
      expect(fake.openedLogsTargets).toEqual(["wsl-ubuntu"]);

      // Open maintenance inline confirmation -> NO ConfirmDialog / NO second scrim, Escape closes ONLY inline confirmation.
      await act(async () => {
        (popupDoc.querySelector("[data-testid='rtui-action-update']") as HTMLButtonElement).click();
        await flushAsync();
      });
      expect(popupDoc.querySelector("[data-testid='rtui-inline-confirm']")).not.toBeNull();
      expect(popupDoc.querySelector(".fc-confirm")).toBeNull();
      expect(popupDoc.querySelector(".fc-confirm-scrim")).toBeNull();
      expect(popupDoc.querySelectorAll(".rtui-scrim")).toHaveLength(1);
      expect(popupDoc.activeElement).toBe(popupDoc.querySelector("[data-testid='rtui-confirm-cancel']"));

      await act(async () => {
        popupDoc.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        await flushAsync();
      });
      expect(popupDoc.querySelector("[data-testid='rtui-inline-confirm']")).toBeNull();
      expect(popupDoc.querySelector("[data-testid='rtui-managed-details-dialog']")).not.toBeNull();

      // Confirm Update -> calls shell.managedMaintenance and clears update card via live push.
      await act(async () => {
        (popupDoc.querySelector("[data-testid='rtui-action-update']") as HTMLButtonElement).click();
        await flushAsync();
      });
      await act(async () => {
        (popupDoc.querySelector("[data-testid='rtui-confirm-ok']") as HTMLButtonElement).click();
        await flushAsync();
      });
      expect(fake.calls.some((c) => c.action === "shell.managedMaintenance" && (c.args as { kind: string }).kind === "node-only")).toBe(true);
      expect(popupDoc.querySelector("[data-testid='rtui-managed-update-section']")).toBeNull();

      expect(fake.calls.some(c => c.action === "shell.managedRun")).toBe(false);

      // Push stopped state with unmanage allowed and confirm Stop managing -> shows inline done card instead of closing or showing gone.
      await act(async () => {
        fake.emitManagedDetails("wsl-ubuntu", makeDetails({
          lifecycle: "stopped",
          version: null,
          revision: 10,
          unmanage: "allowed",
          removable: true,
          actions: ["start"],
        }));
        await flushAsync();
      });
      expect((popupDoc.querySelector("[data-testid='rtui-action-unmanage']") as HTMLButtonElement).disabled).toBe(false);
      await act(async () => {
        (popupDoc.querySelector("[data-testid='rtui-action-unmanage']") as HTMLButtonElement).click();
        await flushAsync();
      });
      // While inline confirm is open, unmanage button in footer stays disabled.
      expect((popupDoc.querySelector("[data-testid='rtui-action-unmanage']") as HTMLButtonElement).disabled).toBe(true);
      await act(async () => {
        (popupDoc.querySelector("[data-testid='rtui-confirm-ok']") as HTMLButtonElement).click();
        await flushAsync();
      });
      expect(fake.calls.some((c) => c.action === "shell.managedRemove")).toBe(true);
      expect(popupDoc.querySelector("[data-testid='rtui-managed-unmanaged']")).not.toBeNull();
      expect(popupDoc.querySelector("[data-testid='rtui-managed-gone']")).toBeNull();

      // Even if a null details event arrives after unmanage, done card stays until user clicks Close.
      await act(async () => {
        fake.emitManagedDetails("wsl-ubuntu", null);
        await flushAsync();
      });
      expect(popupDoc.querySelector("[data-testid='rtui-managed-unmanaged']")).not.toBeNull();
      expect(popupDoc.querySelector("[data-testid='rtui-managed-gone']")).toBeNull();

      await act(async () => {
        (popupDoc.querySelector("[data-testid='rtui-action-close-done']") as HTMLButtonElement).click();
        await flushAsync();
      });
      expect(popupDoc.querySelector("[data-testid='rtui-managed-details-dialog']")).toBeNull();
      const lastPopupState = [...fake.calls].reverse().find((c) => c.action === "popups.setState");
      expect(lastPopupState?.args).toEqual({ holdCount: 0, showCount: 0 });
    } finally {
      await act(async () => {
        root.unmount();
      });
      slotsHandle.dispose();
      hostEl.remove();
      popupFixture.cleanup();
    }
  });

  it("keeps OS logs separate from lifecycle controls when ManagedDetailsDialog opens for the local home console", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

    const fake = createMemoryDesktopBridge({
      bootstrap: {
        platform: "win32",
        locale: "ko",
        managed: {
          targets: ["home"],
          canRequestPermission: false,
          canCaptureWindow: true,
        },
      },
    });

    fake.setManagedDetails("home", makeDetails({
      target: "home",
      label: "이 컴퓨터",
      home: true,
      version: "1.339.0",
      management: "this-desktop",
      path: "loopback",
      lifecycle: "running",
      revision: 1,
      unmanage: null,
      removable: false,
      actions: ["restart"],
    }));

    const slotsHandle = createDesktopScreenSlots(fake.bridge, {
      connections: { fetch: vi.fn(async () => new Response(null, { status: 503 })) },
    });
    const hostEl = document.createElement("div");
    document.body.appendChild(hostEl);
    const root: Root = createRoot(hostEl);

    try {
      await act(async () => {
        root.render(
          <RuntimeUiHost
            bridge={fake.bridge}
            popups={slotsHandle.slots.popups}
            controller={slotsHandle.runtimeUi}
            screenRoot={hostEl}
          />,
        );
      });

      await act(async () => {
        slotsHandle.slots.shell.managed!.openDetails!("home");
        await flushAsync();
      });

      const popupRoot = slotsHandle.slots.popups.root.get()!;
      const dialog = popupRoot.querySelector("[data-testid='rtui-managed-details-dialog']") as HTMLElement;
      expect(dialog).not.toBeNull();
      expect(dialog.querySelector("[data-testid='rtui-action-open-logs']")).not.toBeNull();
      expect(dialog.querySelector("[data-testid='rtui-action-takeover']")).toBeNull();
      expect(dialog.querySelector("[data-testid='rtui-action-update']")).toBeNull();
      expect(dialog.querySelector("[data-testid='rtui-action-unmanage']")).toBeNull();
      expect(dialog.querySelector("[data-testid='rtui-managed-permissions']")).toBeNull();
    } finally {
      await act(async () => {
        root.unmount();
      });
      slotsHandle.dispose();
      hostEl.remove();
    }
  });

  it("renders ManagedDetailsDialog states (failures, takeover, busy phases, home console), enforces single cause card, ignores stale revisions, and ticks elapsed time", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

    const fake = createMemoryDesktopBridge({
      bootstrap: {
        platform: "win32",
        locale: "ko",
        managed: {
          targets: ["home", "wsl-ubuntu"],
          canRequestPermission: false,
          canCaptureWindow: true,
        },
      },
    });
    const slotsHandle = createDesktopScreenSlots(fake.bridge, {
      connections: { fetch: vi.fn(async () => new Response(null, { status: 503 })) },
    });
    const hostEl = document.createElement("div");
    document.body.appendChild(hostEl);
    const root: Root = createRoot(hostEl);

    try {
      // 1) Stopped -> logs in the footer, no cause card.
      fake.setManagedDetails("wsl-ubuntu", makeDetails({
        lifecycle: "stopped",
        version: null,
        revision: 2,
        unmanage: "allowed",
        removable: true,
        actions: ["start"],
      }));

      await act(async () => {
        root.render(
          <RuntimeUiHost
            bridge={fake.bridge}
            popups={slotsHandle.slots.popups}
            controller={slotsHandle.runtimeUi}
            screenRoot={hostEl}
          />,
        );
      });
      await act(async () => {
        slotsHandle.slots.shell.managed!.openDetails!("wsl-ubuntu");
        await flushAsync();
      });

      const popupRoot = slotsHandle.slots.popups.root.get()!;
      expect(popupRoot.querySelectorAll("[role='alert']")).toHaveLength(0);
      expect(popupRoot.querySelector("[data-testid='rtui-managed-footer'] [data-testid='rtui-action-open-logs']")).not.toBeNull();

      // 2) Failed (install) -> fail card with logs inside card (NOT in footer), NO duplicate generic error.
      await act(async () => {
        fake.emitManagedDetails("wsl-ubuntu", makeDetails({
          lifecycle: "failed",
          version: null,
          revision: 5,
          failure: "install",
          unmanage: "allowed",
          removable: true,
          actions: ["start"],
        }));
        await flushAsync();
      });
      expect(popupRoot.querySelectorAll("[role='alert']")).toHaveLength(1);
      expect(popupRoot.querySelector("[data-testid='rtui-managed-failure'] [data-testid='rtui-action-open-logs']")).not.toBeNull();
      expect(popupRoot.querySelector("[data-testid='rtui-managed-footer'] [data-testid='rtui-action-open-logs']")).toBeNull();
      expect(popupRoot.querySelector("[data-testid='rtui-managed-action-error']")).toBeNull();

      // 3) Stale revision (<= 5) MUST be ignored!
      await act(async () => {
        fake.emitManagedDetails("wsl-ubuntu", makeDetails({
          lifecycle: "running",
          revision: 4,
          failure: null,
          actions: ["restart", "stop"],
        }));
        await flushAsync();
      });
      expect(popupRoot.querySelector("[data-testid='rtui-managed-lifecycle']")?.textContent).toBe("시작하지 못했어요");

      // 4) Failed (download) -> fail card with [다시 시작] and logs inside card; even if start returns ok:false, no duplicate generic error box.
      await act(async () => {
        fake.emitManagedDetails("wsl-ubuntu", makeDetails({
          lifecycle: "failed",
          version: null,
          revision: 6,
          failure: "download",
          unmanage: "allowed",
          removable: true,
          actions: ["start"],
        }));
        await flushAsync();
      });
      expect(popupRoot.querySelectorAll("[role='alert']")).toHaveLength(1);

      // 5) Takeover (cli) -> warn card + [Desktop 관리로 전환] primary button.
      await act(async () => {
        fake.emitManagedDetails("wsl-ubuntu", makeDetails({
          lifecycle: "running",
          management: "cli",
          takeover: true,
          revision: 7,
          failure: null,
          actions: [],
          unmanage: "stop-first",
        }));
        await flushAsync();
      });
      expect(popupRoot.querySelector("[data-testid='rtui-managed-takeover-callout']")?.textContent).toContain("터미널에서 켠 콘솔이에요");
      expect(popupRoot.querySelector("[data-testid='rtui-action-takeover']")?.textContent).toBe("Desktop 관리로 전환");

      // 6) Busy phases + elapsed timer ticking every second (fake timers).
      vi.useFakeTimers();
      const baseNow = new Date("2026-12-11T00:00:10.000Z").getTime();
      vi.setSystemTime(baseNow);

      await act(async () => {
        fake.emitManagedDetails("wsl-ubuntu", makeDetails({
          lifecycle: "stopped",
          phase: "installing",
          phaseStartedAt: baseNow - 5_000,
          revision: 8,
          failure: null,
          takeover: false,
          actions: [],
          unmanage: "stop-first",
        }));
      });
      expect(popupRoot.querySelector("[data-testid='rtui-managed-lifecycle']")?.textContent).toBe("설치 중");
      expect(popupRoot.querySelector("[data-testid='rtui-managed-actions']")).toBeNull();
      // During busy phase, unmanage is disabled WITHOUT stop-first explanation text.
      expect((popupRoot.querySelector("[data-testid='rtui-action-unmanage']") as HTMLButtonElement).disabled).toBe(true);
      expect(popupRoot.querySelector("[data-testid='rtui-unmanage-why']")).toBeNull();
      expect(popupRoot.querySelector("[data-testid='rtui-progress-elapsed']")?.textContent).toBe("경과 0:05");

      await act(async () => {
        vi.advanceTimersByTime(1_000);
      });
      expect(popupRoot.querySelector("[data-testid='rtui-progress-elapsed']")?.textContent).toBe("경과 0:06");

      // Restarting phase -> single progress row with '재시작 중'.
      await act(async () => {
        fake.emitManagedDetails("wsl-ubuntu", makeDetails({
          lifecycle: "running",
          phase: "restarting",
          phaseStartedAt: baseNow,
          revision: 9,
          actions: [],
          unmanage: "stop-first",
        }));
      });
      expect(popupRoot.querySelector("[data-testid='rtui-managed-lifecycle']")?.textContent).toBe("재시작 중");
      expect(popupRoot.querySelectorAll("[data-testid='rtui-managed-progress'] li")).toHaveLength(1);
      vi.useRealTimers();

      // 7) Home console (unmanage: null, loopback on win32 -> Windows tag, no unmanage button).
      fake.setManagedDetails("home", makeDetails({
        target: "home",
        label: "이 컴퓨터",
        home: true,
        path: "loopback",
        lifecycle: "running",
        revision: 1,
        unmanage: null,
        removable: false,
        actions: ["restart"],
      }));
      await act(async () => {
        slotsHandle.runtimeUi.close();
        root.render(
          <PopupLayerProvider slot={slotsHandle.slots.popups} screenRoot={hostEl}>
            <ManagedDetailsDialog
              bridge={fake.bridge}
              target="home"
              locale="ko"
              onClose={() => undefined}
            />
          </PopupLayerProvider>,
        );
        await flushAsync();
      });
      expect(popupRoot.querySelector("[data-testid='rtui-managed-path-tag']")?.textContent).toBe("Windows");
      expect(popupRoot.querySelector("[data-testid='rtui-action-unmanage']")).toBeNull();
    } finally {
      vi.useRealTimers();
      await act(async () => {
        root.unmount();
      });
      slotsHandle.dispose();
      hostEl.remove();
    }
  });

  it("shows once that an earlier Console can move, and moves it only when the person chooses to", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const fake = createMemoryDesktopBridge({ bootstrap: { platform: "win32", locale: "en", managed: { targets: ["home", "wsl-ubuntu"], canRequestPermission: false, canCaptureWindow: false } } });
    const slotsHandle = createDesktopScreenSlots(fake.bridge);
    const mount = document.createElement("div");
    document.body.appendChild(mount);
    const root: Root = createRoot(mount);
    const moves = () => fake.calls.filter((call) => call.action === "shell.managedMove").map((call) => (call.args as { start: boolean }).start);
    const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const show = (details: Partial<BridgeManagedConsoleDetails>) => act(async () => { fake.emitManagedDetails("wsl-ubuntu", makeDetails(details)); await flushAsync(); });
    try {
      await act(async () => { root.render(<RuntimeUiHost bridge={fake.bridge} popups={slotsHandle.slots.popups} controller={slotsHandle.runtimeUi} screenRoot={mount} />); await flushAsync(); });
      await show({ revision: 2 });
      expect(find("rtui-managed-details-dialog")).toBeNull();

      await show({ revision: 3, move: { asked: false } });
      expect(find("rtui-managed-move")).not.toBeNull();
      expect(moves()).toEqual([false]);
      await show({ revision: 4, move: { asked: true } });
      await act(async () => { find("rtui-action-move-later")!.click(); await flushAsync(); });
      expect(find("rtui-managed-details-dialog")).toBeNull();
      await show({ revision: 5, move: { asked: true }, version: "1.339.0" });
      expect(find("rtui-managed-details-dialog")).toBeNull();
      expect(moves()).toEqual([false]);

      await act(async () => { slotsHandle.runtimeUi.openDetails("wsl-ubuntu"); await flushAsync(); });
      await act(async () => { find("rtui-action-move")!.click(); await flushAsync(); });
      expect(moves()).toEqual([false, true]);
      await show({ revision: 6, phase: "moving", moveProgress: { done: 30, total: 120 } });
      expect(find("rtui-managed-move-progress")!.querySelector("progress")!.value).toBe(25);
    } finally {
      await act(async () => { root.unmount(); });
      mount.remove();
      slotsHandle.dispose();
    }
  });

  it("prepares Option A window-level deviceFonts permission ('granted' when available, 'unavailable' when queryLocalFonts is absent)", () => {
    const fake = createMemoryDesktopBridge();
    const withoutAny = createFontSlot(fake.bridge, { targetWindow: {} as Window });
    expect(withoutAny.deviceFonts.get()).toBe("unavailable");
    withoutAny.dispose();

    const withQueryApi = createFontSlot(fake.bridge, {
      targetWindow: { queryLocalFonts: async () => [] } as unknown as Window,
    });
    expect(withQueryApi.deviceFonts.get()).toBe("granted");
    withQueryApi.dispose();

    const withProvider = createFontSlot(fake.bridge, {
      targetWindow: {} as Window,
      deviceFontsProvider: { list: async () => [{ family: "Menlo", monospace: true }] },
    });
    expect(withProvider.deviceFonts.get()).toBe("granted");
    withProvider.dispose();
  });
});
