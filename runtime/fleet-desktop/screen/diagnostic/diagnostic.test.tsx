// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it } from "vitest";

import { createMemoryDesktopBridge } from "../bridge-client.js";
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
    const mount = createDiagnosticMountScreen({ mode: "memory-fake", bridge: fake.bridge });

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
});
