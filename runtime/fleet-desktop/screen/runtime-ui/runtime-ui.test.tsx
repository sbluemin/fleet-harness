// @vitest-environment jsdom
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

describe("Runtime-owned management UI (screen/runtime-ui/)", () => {
  it("exposes openAddManaged as null on macOS and runs the full WSL add flow in the popup layer on Windows", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

    // 1) macOS (canAddManaged: false) -> openAddManaged MUST be null.
    const macFake = createMemoryDesktopBridge({
      bootstrap: {
        platform: "darwin",
        managed: {
          targets: ["home"],
          canAddManaged: false,
          canRequestPermission: true,
          canCaptureWindow: true,
        },
      },
    });
    const macSlots = createDesktopScreenSlots(macFake.bridge, {
      connections: { fetch: vi.fn(async () => new Response(null, { status: 503 })) },
    });
    expect(macSlots.slots.shell.managed?.openAddManaged).toBeNull();
    macSlots.dispose();

    // 2) Windows (canAddManaged: true) -> openAddManaged opens AddManagedDialog inside popup layer (hold).
    const winFake = createMemoryDesktopBridge({
      bootstrap: {
        platform: "win32",
        locale: "en",
        managed: {
          targets: ["home"],
          canAddManaged: true,
          canRequestPermission: false,
          canCaptureWindow: true,
        },
      },
    });
    winFake.setWslDistros([
      { name: "Ubuntu-24.04", version: 2, running: false, managed: false },
      { name: "Debian", version: 2, running: true, managed: true },
    ]);
    winFake.setWslInspection("Ubuntu-24.04", {
      ok: true,
      inspection: {
        distro: "Ubuntu-24.04",
        user: "devuser",
        runtime: "missing",
        missingTools: ["make", "g++"],
        existing: "cli",
        ownFleet: true,
      },
    });

    const slotsHandle = createDesktopScreenSlots(winFake.bridge, {
      connections: { fetch: vi.fn(async () => new Response(null, { status: 503 })) },
    });
    const hostEl = document.createElement("div");
    document.body.appendChild(hostEl);
    const root: Root = createRoot(hostEl);
    const addedTargets: string[] = [];

    try {
      await act(async () => {
        root.render(
          <RuntimeUiHost
            bridge={winFake.bridge}
            popups={slotsHandle.slots.popups}
            controller={slotsHandle.runtimeUi}
            screenRoot={hostEl}
            onManagedAdded={(target) => addedTargets.push(target)}
          />,
        );
      });

      expect(slotsHandle.slots.shell.managed?.openAddManaged).not.toBeNull();

      // Genuine empty list shows empty state without error or retry.
      winFake.setWslDistros([]);
      await act(async () => {
        slotsHandle.slots.shell.managed!.openAddManaged!();
        await flushAsync();
      });
      const popupRoot = slotsHandle.slots.popups.root.get()!;
      expect(popupRoot.querySelector("[data-testid='rtui-wsl-empty']")).not.toBeNull();
      expect(popupRoot.querySelector("[data-testid='rtui-wsl-error']")).toBeNull();
      expect(popupRoot.querySelector("[data-testid='rtui-wsl-retry-btn']")).toBeNull();
      await act(async () => {
        (popupRoot.querySelector("[data-testid='rtui-close-btn']") as HTMLButtonElement).click();
        await flushAsync();
      });

      // Failed list shows error + retry without empty state, and retry recovers into the distro list.
      winFake.setWslDistros([
        { name: "Ubuntu-24.04", version: 2, running: false, managed: false },
        { name: "Debian", version: 2, running: true, managed: true },
      ]);
      winFake.setNextWslListError("failed");
      await act(async () => {
        slotsHandle.slots.shell.managed!.openAddManaged!();
        await flushAsync();
      });

      const dialog = popupRoot.querySelector("[data-testid='rtui-add-managed-dialog']") as HTMLElement;
      expect(dialog).not.toBeNull();
      expect(popupRoot.querySelector("[data-testid='rtui-wsl-error']")).not.toBeNull();
      expect(popupRoot.querySelector("[data-testid='rtui-wsl-empty']")).toBeNull();
      expect(popupRoot.querySelector("[data-testid='rtui-wsl-list']")).toBeNull();
      const retryBtn = popupRoot.querySelector("[data-testid='rtui-wsl-retry-btn']") as HTMLButtonElement;
      expect(retryBtn).not.toBeNull();

      await act(async () => {
        retryBtn.click();
        await flushAsync();
      });
      expect(popupRoot.querySelector("[data-testid='rtui-wsl-error']")).toBeNull();
      expect(popupRoot.querySelector("[data-testid='rtui-wsl-retry-btn']")).toBeNull();
      expect(popupRoot.querySelector("[data-testid='rtui-wsl-list']")).not.toBeNull();

      // Modal dialog holds the popup layer.
      expect(winFake.calls.some(
        (c) => c.action === "popups.setState" && (c.args as { holdCount: number }).holdCount === 1,
      )).toBe(true);

      // Managed distro is disabled; stopped distro is selectable without waking it on list.
      const debianBtn = popupRoot.querySelector("[data-testid='rtui-wsl-distro-Debian']") as HTMLButtonElement;
      const ubuntuBtn = popupRoot.querySelector("[data-testid='rtui-wsl-distro-Ubuntu-24.04']") as HTMLButtonElement;
      expect(debianBtn.disabled).toBe(true);
      expect(ubuntuBtn.disabled).toBe(false);
      expect(winFake.calls.filter((c) => c.action === "shell.managedWslInspect")).toHaveLength(0);

      // Select stopped distro -> wake warning + "Start and check".
      await act(async () => {
        ubuntuBtn.click();
      });
      expect(popupRoot.querySelector("[data-testid='rtui-wsl-wake-note']")?.textContent).toContain("Checking starts this distribution");

      // Inspect -> shows user, missing runtime/tools, existing cli note, and ownFleet note.
      const inspectBtn = popupRoot.querySelector("[data-testid='rtui-wsl-inspect-btn']") as HTMLButtonElement;
      await act(async () => {
        inspectBtn.click();
        await flushAsync();
      });
      expect(popupRoot.querySelector("[data-testid='rtui-wsl-user']")?.textContent).toBe("devuser");
      expect(popupRoot.querySelector("[data-testid='rtui-wsl-missing-tools']")?.textContent).toContain("make, g++");
      expect(dialog.textContent).toContain("terminal");
      expect(dialog.textContent).toContain("fleet");
      assertNoAddressOrFingerprint(dialog);

      // Failed add shows alert and keeps dialog open; subsequent add succeeds and keeps card open with missing-tools warning (no Start button).
      winFake.setNextWslAddError("unusable");
      const addBtn = popupRoot.querySelector("[data-testid='rtui-wsl-add-btn']") as HTMLButtonElement;
      await act(async () => {
        addBtn.click();
        await flushAsync();
      });
      expect(popupRoot.querySelector("[data-testid='rtui-wsl-error']")?.textContent).toContain("cannot be used");

      await act(async () => {
        (popupRoot.querySelector("[data-testid='rtui-wsl-add-btn']") as HTMLButtonElement).click();
        await flushAsync();
      });
      expect(addedTargets).toEqual(["wsl-ubuntu-24.04"]);
      expect(popupRoot.querySelector("[data-testid='rtui-add-managed-dialog']")).not.toBeNull();
      expect(popupRoot.querySelector("[data-testid='rtui-wsl-added-missing-tools']")).not.toBeNull();
      expect(popupRoot.querySelector("[data-testid='rtui-wsl-start-btn']")).toBeNull();

      await act(async () => {
        (popupRoot.querySelector("[data-testid='rtui-wsl-done-close-btn']") as HTMLButtonElement).click();
        await flushAsync();
      });
      expect(popupRoot.querySelector("[data-testid='rtui-add-managed-dialog']")).toBeNull();
      // Hold released back to 0 on close.
      const lastPopupState = [...winFake.calls].reverse().find((c) => c.action === "popups.setState");
      expect(lastPopupState?.args).toEqual({ holdCount: 0, showCount: 0 });
    } finally {
      await act(async () => {
        root.unmount();
      });
      slotsHandle.dispose();
      hostEl.remove();
    }
  });

  it("supports onBack on pick step only, read-only refresh keeping selection, ko labels/root/WSL2-unavailable notice, and Option A in-card Start", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

    const winFake = createMemoryDesktopBridge({
      bootstrap: {
        platform: "win32",
        locale: "ko",
        managed: {
          targets: ["home"],
          canAddManaged: true,
          canRequestPermission: false,
          canCaptureWindow: true,
        },
      },
    });
    winFake.setWslDistros([
      { name: "Ubuntu-26.04", version: 1, running: false, managed: false },
    ]);
    winFake.setWsl2Unavailable(false);
    winFake.setWslInspection("Ubuntu-26.04", {
      ok: true,
      inspection: {
        distro: "Ubuntu-26.04",
        user: "root",
        runtime: "missing",
        runtimeDirectory: "/root/.fleet/desktop/runtime",
        missingTools: [],
        existing: "none",
        ownFleet: false,
      },
    });

    const slotsHandle = createDesktopScreenSlots(winFake.bridge, {
      connections: { fetch: vi.fn(async () => new Response(null, { status: 503 })) },
    });
    const hostEl = document.createElement("div");
    document.body.appendChild(hostEl);
    const root: Root = createRoot(hostEl);

    try {
      await act(async () => {
        root.render(
          <RuntimeUiHost
            bridge={winFake.bridge}
            popups={slotsHandle.slots.popups}
            controller={slotsHandle.runtimeUi}
            screenRoot={hostEl}
          />,
        );
      });
      const popupRoot = slotsHandle.slots.popups.root.get()!;

      // 1) Direct open (no onBack) -> no back button.
      await act(async () => {
        slotsHandle.slots.shell.managed!.openAddManaged!();
        await flushAsync();
      });
      expect(popupRoot.querySelector("[data-testid='rtui-back-btn']")).toBeNull();
      expect(popupRoot.querySelector("[data-testid='rtui-wsl-distro-Ubuntu-26.04']")).not.toBeNull();
      expect(popupRoot.querySelector("[data-testid='rtui-wsl-wsl2-unavailable']")).toBeNull();

      await act(async () => {
        (popupRoot.querySelector("[data-testid='rtui-close-btn']") as HTMLButtonElement).click();
        await flushAsync();
      });

      // 2) Open with onBack -> back button appears on pick step, closes card and calls onBack.
      const onBack = vi.fn();
      await act(async () => {
        slotsHandle.slots.shell.managed!.openAddManaged!({ onBack });
        await flushAsync();
      });
      const backBtn = popupRoot.querySelector("[data-testid='rtui-back-btn']") as HTMLButtonElement;
      expect(backBtn).not.toBeNull();
      await act(async () => {
        backBtn.click();
        await flushAsync();
      });
      expect(popupRoot.querySelector("[data-testid='rtui-add-managed-dialog']")).toBeNull();
      expect(onBack).toHaveBeenCalledTimes(1);

      // 3) Reopen with onBack, select distro, refresh keeps selection without waking, and WSL2-unavailable appears when detected.
      await act(async () => {
        slotsHandle.slots.shell.managed!.openAddManaged!({ onBack });
        await flushAsync();
      });
      await act(async () => {
        (popupRoot.querySelector("[data-testid='rtui-wsl-distro-Ubuntu-26.04']") as HTMLButtonElement).click();
      });
      expect(popupRoot.querySelector("[data-testid='rtui-wsl-distro-Ubuntu-26.04']")?.getAttribute("aria-checked")).toBe("true");

      winFake.setWslDistros([
        { name: "Ubuntu-26.04", version: 1, running: false, managed: false },
        { name: "fleet-ux-probe", version: 1, running: false, managed: false },
      ]);
      winFake.setWsl2Unavailable(true);
      const listCallsBefore = winFake.calls.filter((c) => c.action === "shell.managedWslList").length;
      await act(async () => {
        (popupRoot.querySelector("[data-testid='rtui-wsl-refresh-btn']") as HTMLButtonElement).click();
        await flushAsync();
      });
      expect(winFake.calls.filter((c) => c.action === "shell.managedWslList").length).toBe(listCallsBefore + 1);
      expect(winFake.calls.filter((c) => c.action === "shell.managedWslInspect")).toHaveLength(0);
      expect(popupRoot.querySelector("[data-testid='rtui-wsl-distro-Ubuntu-26.04']")?.getAttribute("aria-checked")).toBe("true");
      expect(popupRoot.querySelector("[data-testid='rtui-wsl-distro-fleet-ux-probe']")).not.toBeNull();
      expect(popupRoot.querySelector("[data-testid='rtui-wsl-wsl2-unavailable']")).not.toBeNull();

      // 4) Inspect -> moves to plan step, back button hidden, root warning shown.
      await act(async () => {
        (popupRoot.querySelector("[data-testid='rtui-wsl-inspect-btn']") as HTMLButtonElement).click();
        await flushAsync();
      });
      expect(popupRoot.querySelector("[data-testid='rtui-back-btn']")).toBeNull();
      expect(popupRoot.querySelector("[data-testid='rtui-wsl-root-warning']")).not.toBeNull();

      // 5) Add succeeds -> same card offers primary Start -> clicking Start calls managedRun(start) -> transitions to running.
      await act(async () => {
        (popupRoot.querySelector("[data-testid='rtui-wsl-add-btn']") as HTMLButtonElement).click();
        await flushAsync();
      });
      expect(popupRoot.querySelector("[data-testid='rtui-wsl-added-ready']")).not.toBeNull();
      const startBtn = popupRoot.querySelector("[data-testid='rtui-wsl-start-btn']") as HTMLButtonElement;
      expect(startBtn).not.toBeNull();

      await act(async () => {
        startBtn.click();
        await flushAsync();
      });
      expect(winFake.calls.some(
        (c) => c.action === "shell.managedRun"
          && (c.args as { target: string; action: string }).target === "wsl-ubuntu-26.04"
          && (c.args as { action: string }).action === "start",
      )).toBe(true);
      expect(popupRoot.querySelector("[data-testid='rtui-wsl-running']")).not.toBeNull();
    } finally {
      await act(async () => {
        root.unmount();
      });
      slotsHandle.dispose();
      hostEl.remove();
    }
  });

  it("reconciles Option A start via managedGetDetails when managedDetailsChanged does not fire (running and failure)", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

    const runCase = async (scenario: "running" | "failure") => {
      const winFake = createMemoryDesktopBridge({
        bootstrap: {
          platform: "win32",
          locale: "ko",
          managed: {
            targets: ["home"],
            canAddManaged: true,
            canRequestPermission: false,
            canCaptureWindow: true,
          },
        },
      });
      winFake.setWslDistros([
        { name: "Ubuntu-24.04", version: 1, running: true, managed: false },
      ]);
      winFake.setWslInspection("Ubuntu-24.04", {
        ok: true,
        inspection: {
          distro: "Ubuntu-24.04",
          user: "devuser",
          runtime: "ready",
          missingTools: ["make", "g++"],
          existing: "none",
          ownFleet: false,
        },
      });

      const detailsResult: BridgeManagedConsoleDetails = scenario === "running"
        ? {
            target: "wsl-ubuntu-24.04",
            label: "Ubuntu-24.04",
            home: false,
            version: "1.339.0",
            management: "this-desktop",
            path: "wsl",
            lifecycle: "running",
            actions: ["restart", "stop"],
            installing: false,
            updating: false,
            takeover: false,
            removable: false,
            failure: null,
            unverified: false,
            update: null,
          }
        : {
            target: "wsl-ubuntu-24.04",
            label: "Ubuntu-24.04",
            home: false,
            version: null,
            management: "this-desktop",
            path: "wsl",
            lifecycle: "failed",
            actions: ["start"],
            installing: false,
            updating: false,
            takeover: false,
            removable: true,
            failure: "download",
            unverified: false,
            update: null,
          };

      const managedRunMock = vi.fn(async () => (scenario === "running" ? { ok: true } : { ok: false, reason: "managed_run_failed" }));
      const managedGetDetailsMock = vi.fn(async () => ({ details: detailsResult }));
      const bridgeWithNoEventStart = {
        ...winFake.bridge,
        shell: {
          ...winFake.bridge.shell,
          managedRun: managedRunMock,
          managedGetDetails: managedGetDetailsMock,
        },
      };

      const slotsHandle = createDesktopScreenSlots(bridgeWithNoEventStart, {
        connections: { fetch: vi.fn(async () => new Response(null, { status: 503 })) },
      });
      const hostEl = document.createElement("div");
      document.body.appendChild(hostEl);
      const root: Root = createRoot(hostEl);

      try {
        await act(async () => {
          root.render(
            <RuntimeUiHost
              bridge={bridgeWithNoEventStart}
              popups={slotsHandle.slots.popups}
              controller={slotsHandle.runtimeUi}
              screenRoot={hostEl}
            />,
          );
        });
        const popupRoot = slotsHandle.slots.popups.root.get()!;
        await act(async () => {
          slotsHandle.slots.shell.managed!.openAddManaged!();
          await flushAsync();
        });
        await act(async () => {
          (popupRoot.querySelector("[data-testid='rtui-wsl-distro-Ubuntu-24.04']") as HTMLButtonElement).click();
        });
        await act(async () => {
          (popupRoot.querySelector("[data-testid='rtui-wsl-inspect-btn']") as HTMLButtonElement).click();
          await flushAsync();
        });
        await act(async () => {
          (popupRoot.querySelector("[data-testid='rtui-wsl-add-btn']") as HTMLButtonElement).click();
          await flushAsync();
        });
        await act(async () => {
          (popupRoot.querySelector("[data-testid='rtui-wsl-start-btn']") as HTMLButtonElement).click();
          await flushAsync();
        });

        expect(managedRunMock).toHaveBeenCalledWith({ target: "wsl-ubuntu-24.04", action: "start" });
        expect(managedGetDetailsMock).toHaveBeenCalledWith({ target: "wsl-ubuntu-24.04" });
        if (scenario === "running") {
          expect(popupRoot.querySelector("[data-testid='rtui-wsl-running']")?.textContent).toContain("콘솔이 실행 중이에요");
          expect(popupRoot.querySelector("[data-testid='rtui-wsl-start-error']")).toBeNull();
        } else {
          expect(popupRoot.querySelector("[data-testid='rtui-wsl-start-error']")?.textContent)
            .toBe("런타임을 내려받지 못했어요. 연결을 확인하고 다시 시작해 주세요.");
          expect(popupRoot.querySelector("[data-testid='rtui-wsl-running']")).toBeNull();
        }
      } finally {
        await act(async () => {
          root.unmount();
        });
        slotsHandle.dispose();
        hostEl.remove();
      }
    };

    await runCase("running");
    await runCase("failure");
  });

  it("renders ManagedDetailsDialog in a cross-document popup layer with live updates, nested ConfirmDialog Escape isolation, OS permissions, logs folder, bilingual locale, and zero addresses", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

    const fake = createMemoryDesktopBridge({
      bootstrap: {
        platform: "darwin",
        locale: "en",
        managed: {
          targets: ["home", "wsl-ubuntu"],
          canAddManaged: true,
          canRequestPermission: true,
          canCaptureWindow: true,
        },
        popupLayer: {
          mode: "child-window",
          layerUrl: "fleet-desktop://app/popup.html",
        },
      },
    });

    const initialDetails: BridgeManagedConsoleDetails = {
      target: "wsl-ubuntu",
      label: "Ubuntu WSL",
      home: false,
      version: "1.320.0",
      management: "cli",
      path: "wsl",
      lifecycle: "stopped",
      phase: null,
      phaseStartedAt: null,
      revision: 1,
      missingTools: null,
      unmanage: "allowed",
      actions: ["start", "restart", "stop"],
      installing: false,
      updating: false,
      takeover: true,
      removable: true,
      failure: "build-tools",
      unverified: false,
      update: {
        node: { installed: "22.14.0", target: "22.16.0" },
        console: { installed: "1.320.0", target: "1.325.0" },
      },
      permissions: {
        screenRecording: "denied",
        accessibility: "not-determined",
      },
    };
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
      expect(popupDoc.querySelector("[data-testid='rtui-managed-version']")?.textContent).toBe("v1.320.0");
      expect(popupDoc.querySelector("[data-testid='rtui-managed-failure']")?.textContent).toContain("build tools");
      expect(popupDoc.querySelector("[data-testid='rtui-managed-update-section']")?.textContent).toContain("22.16.0");
      assertNoAddressOrFingerprint(dialog);

      // Bilingual locale switch via shell.setLocale("ko") updates open dialog immediately.
      await act(async () => {
        slotsHandle.slots.shell.setLocale("ko");
        await flushAsync();
      });
      expect(dialog.getAttribute("data-locale")).toBe("ko");
      expect(popupDoc.querySelector("[data-testid='rtui-action-open-logs']")?.textContent).toBe("로그 폴더 열기");
      expect(popupDoc.querySelector("[data-testid='rtui-action-update']")?.textContent).toBe("런타임 업데이트");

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

      // Direct Start calls shell.managedRun without confirmation.
      await act(async () => {
        (popupDoc.querySelector("[data-testid='rtui-action-start']") as HTMLButtonElement).click();
        await flushAsync();
      });
      expect(fake.calls.some(
        (c) => c.action === "shell.managedRun"
          && (c.args as { target: string; action: string }).target === "wsl-ubuntu"
          && (c.args as { action: string }).action === "start",
      )).toBe(true);

      // Restore full action set via live managedDetailsChanged push and open nested ConfirmDialog.
      await act(async () => {
        fake.emitManagedDetails("wsl-ubuntu", {
          ...initialDetails,
          lifecycle: "running",
          actions: ["restart", "stop"],
          failure: null,
        });
        await flushAsync();
      });
      expect(popupDoc.querySelector("[data-testid='rtui-managed-lifecycle']")?.textContent).toBe("running");

      // Open Restart ConfirmDialog -> Escape closes ONLY ConfirmDialog, keeping ManagedDetailsDialog open!
      await act(async () => {
        (popupDoc.querySelector("[data-testid='rtui-action-restart']") as HTMLButtonElement).click();
        await flushAsync();
      });
      expect(popupDoc.querySelector(".fc-confirm")).not.toBeNull();
      await act(async () => {
        popupDoc.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        await flushAsync();
      });
      expect(popupDoc.querySelector(".fc-confirm")).toBeNull();
      expect(popupDoc.querySelector("[data-testid='rtui-managed-details-dialog']")).not.toBeNull();

      // Confirm Update -> calls shell.managedUpdate and clears update card via live push.
      await act(async () => {
        (popupDoc.querySelector("[data-testid='rtui-action-update']") as HTMLButtonElement).click();
        await flushAsync();
      });
      const confirmBtn = popupDoc.querySelector(".fc-confirm__button--action") as HTMLButtonElement;
      await act(async () => {
        confirmBtn.click();
        await flushAsync();
      });
      expect(fake.calls.some((c) => c.action === "shell.managedUpdate")).toBe(true);
      expect(popupDoc.querySelector("[data-testid='rtui-managed-update-section']")).toBeNull();

      // Confirm Takeover -> calls shell.managedTakeOver.
      await act(async () => {
        (popupDoc.querySelector("[data-testid='rtui-action-takeover']") as HTMLButtonElement).click();
        await flushAsync();
      });
      await act(async () => {
        (popupDoc.querySelector(".fc-confirm__button--action") as HTMLButtonElement).click();
        await flushAsync();
      });
      expect(fake.calls.some((c) => c.action === "shell.managedTakeOver")).toBe(true);

      // Confirm Stop -> calls shell.managedRun(stop) and enables Stop managing (unmanage).
      await act(async () => {
        (popupDoc.querySelector("[data-testid='rtui-action-stop']") as HTMLButtonElement).click();
        await flushAsync();
      });
      await act(async () => {
        (popupDoc.querySelector(".fc-confirm__button--danger") as HTMLButtonElement).click();
        await flushAsync();
      });
      expect(fake.calls.some(
        (c) => c.action === "shell.managedRun" && (c.args as { action: string }).action === "stop",
      )).toBe(true);

      // Confirm Stop managing -> calls shell.managedRemove and closes dialog cleanly.
      await act(async () => {
        (popupDoc.querySelector("[data-testid='rtui-action-unmanage']") as HTMLButtonElement).click();
        await flushAsync();
      });
      await act(async () => {
        (popupDoc.querySelector(".fc-confirm__button--danger") as HTMLButtonElement).click();
        await flushAsync();
      });
      expect(fake.calls.some((c) => c.action === "shell.managedRemove")).toBe(true);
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

  it("shows only Restart and Open logs folder when ManagedDetailsDialog opens for the local home console", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

    const fake = createMemoryDesktopBridge({
      bootstrap: {
        platform: "win32",
        locale: "ko",
        managed: {
          targets: ["home"],
          canAddManaged: true,
          canRequestPermission: false,
          canCaptureWindow: true,
        },
      },
    });

    fake.setManagedDetails("home", {
      target: "home",
      label: "이 컴퓨터",
      home: true,
      version: "1.339.0",
      management: "this-desktop",
      path: "loopback",
      lifecycle: "running",
      actions: ["restart"],
      installing: false,
      updating: false,
      takeover: false,
      removable: false,
      failure: null,
      unverified: false,
      update: null,
    });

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
      expect(dialog.querySelector("[data-testid='rtui-action-restart']")).not.toBeNull();
      expect(dialog.querySelector("[data-testid='rtui-action-open-logs']")).not.toBeNull();
      expect(dialog.querySelector("[data-testid='rtui-action-start']")).toBeNull();
      expect(dialog.querySelector("[data-testid='rtui-action-stop']")).toBeNull();
      expect(dialog.querySelector("[data-testid='rtui-action-takeover']")).toBeNull();
      expect(dialog.querySelector("[data-testid='rtui-action-update']")).toBeNull();
      expect(dialog.querySelector("[data-testid='rtui-action-unmanage']")).toBeNull();
      expect(dialog.querySelector("[data-testid='rtui-managed-permissions']")).toBeNull();
      expect([...dialog.querySelectorAll("[data-testid='rtui-managed-actions'] button")].map((el) => el.getAttribute("data-testid"))).toEqual(["rtui-action-restart"]);
    } finally {
      await act(async () => {
        root.unmount();
      });
      slotsHandle.dispose();
      hostEl.remove();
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
