// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AppUpdateState, UpdateSlot } from "../../../slots/index.js";
import { createFakeDeviceStorage, createFakeSlotValue } from "../../../core/client/src/runtime/fake-slots.js";
import { createScreenStorage, serverStorageKey } from "../../../core/client/src/runtime/screen-storage.js";
import {
  acknowledgeUpdateOutcome,
  configureServerUpdateStorage,
  reportUpdateApplyFailure,
  setAppUpdateSlotActive,
  shouldReloadOnServerVersionDrift,
  useAppUpdateState,
} from "./update-progress-store.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  setAppUpdateSlotActive(false);
  configureServerUpdateStorage(null, null);
  vi.restoreAllMocks();
});

describe("update slot separation and server-scoped storage (B1)", () => {
  it("tracks UpdateSlot app update state separately and restricts document reload to web (updates === null)", () => {
    const snapshots: Array<AppUpdateState | null> = [];
    function Probe({ updates }: { readonly updates: UpdateSlot | null }) {
      snapshots.push(useAppUpdateState(updates));
      return null;
    }

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    // Web: updates slot is null -> reload on server version drift is allowed.
    act(() => { root!.render(<Probe updates={null} />); });
    expect(snapshots.at(-1)).toBeNull();
    expect(shouldReloadOnServerVersionDrift(false)).toBe(true);

    // Desktop/bundled shell: UpdateSlot is present -> server drift must NOT reload the document.
    const state = createFakeSlotValue<AppUpdateState>({ phase: "idle" });
    const updates: UpdateSlot = {
      state,
      check: async () => undefined,
      download: async () => undefined,
      install: async () => undefined,
    };
    act(() => { root!.render(<Probe updates={updates} />); });
    expect(snapshots.at(-1)).toEqual({ phase: "idle" });
    expect(shouldReloadOnServerVersionDrift(true)).toBe(false);

    act(() => { state.set({ phase: "available", version: "2.0.0" }); });
    expect(snapshots.at(-1)).toEqual({ phase: "available", version: "2.0.0" });

    act(() => { state.set({ phase: "downloading", version: "2.0.0", progress: 0.5 }); });
    expect(snapshots.at(-1)).toEqual({ phase: "downloading", version: "2.0.0", progress: 0.5 });

    act(() => { state.set({ phase: "ready", version: "2.0.0" }); });
    expect(snapshots.at(-1)).toEqual({ phase: "ready", version: "2.0.0" });
  });

  it("writes seen update outcomes into server-scoped storage keys (c:<connectionId>:fleet-console.update.seen)", () => {
    const backend = createFakeDeviceStorage();
    const sessionBackend = createFakeDeviceStorage();
    const storage = createScreenStorage({ backend, sessionBackend, coalesceMs: 0 });
    const serverA = storage.forServer("srv-alpha", false);
    const serverASession = storage.forServerSession("srv-alpha");

    configureServerUpdateStorage(serverA, serverASession);
    reportUpdateApplyFailure({
      state: "failed",
      phase: "failed",
      startedAt: "2026-12-03T00:00:00Z",
      fromVersion: "1.8.0",
      targetVersion: "1.9.0",
      reason: "preflight-failed",
      failureStage: "preflight",
      description: "Update rejected",
    });
    acknowledgeUpdateOutcome();
    storage.flush();

    expect(backend.map.get(serverStorageKey("srv-alpha", "fleet-console.update.seen"))).toBe("2026-12-03T00:00:00Z");
    expect(backend.map.has("fleet-console.update.seen")).toBe(false);
    storage.dispose();
  });
});
