// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { ApiError } from "../features/execution/client/objective-records.js";
import { type ObjectiveDescription, type ObjectivePurgeConfirmation } from "@fleet-console/protocol/features/objectives/shared/records/archive";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bindTestStorage, createFakeServerConnection, type BoundTestStorage } from "../core/client/src/runtime/fake-slots.js";
import { bindFleetForTest } from "../core/client/src/runtime/fleet.js";
import { createServerStore, type ServerStore } from "../core/client/src/runtime/server-store.js";

vi.mock("../core/client/src/integration/feature-registry.js", () => ({ useFeatureRegistry: () => ({ archiveSections: [] }) }));
const mocks = vi.hoisted(() => ({ fetchArchive: vi.fn(), preview: vi.fn(), purge: vi.fn(), undo: vi.fn(), restore: vi.fn(), saveSetting: vi.fn() }));
vi.mock("../features/execution/client/objective-records.js", async (original) => ({
  ...await original<object>(), fetchObjectiveArchive: mocks.fetchArchive, previewObjectivePurge: mocks.preview,
  purgeArchivedObjectiveRecords: mocks.purge, undoObjectivePurge: mocks.undo, restoreObjectiveCluster: mocks.restore,
}));
vi.mock("../core/client/src/integration/api.js", () => ({ fetchObjectiveRecords: async () => [] }));
vi.mock("../features/settings/client/global-settings-store.js", async (original) => {
  const actual = await original<typeof import("../features/settings/client/global-settings-store.js")>();
  return { ...actual, setGlobalSettingsField: mocks.saveSetting };
});
import { ArchiveContent, ArchivePurgeButton, ArchiveRetention } from "../features/objectives/client/archive/archive-sheet.js";
import { hydrateGlobalSettings } from "../features/settings/client/global-settings-store.js";
import { SettingsSectionEscape } from "../features/settings/client/settings-door.js";
import { refreshObjectiveArchive } from "../core/client/src/integration/objective-archive.js";

/** 기존 한 번 누르기 시험을 두 번 확정·반복 키·삭제 후 비파괴 초점 계약으로 대체한다. */
describe("archive destructive action safeguards", () => {
  const confirmation: ObjectivePurgeConfirmation = { targetId: "root", objectiveIds: ["root"], revision: 7 };
  let cleanup: (() => void) | null = null;
  let testStorage: BoundTestStorage | null = null;
  beforeEach(() => { testStorage = bindTestStorage(); });
  afterEach(() => { cleanup?.(); cleanup = null; testStorage?.unbind(); testStorage = null; vi.useRealTimers(); });

  async function mount(props: { readonly currentRevision: number; readonly purge: (value: ObjectivePurgeConfirmation) => Promise<unknown> }) {
    const container = document.createElement("div"); document.body.append(container);
    const root = createRoot(container);
    const onPurged = vi.fn(); const onRefused = vi.fn();
    await act(async () => { root.render(createElement(ArchivePurgeButton<ObjectivePurgeConfirmation, unknown>, {
      title: "root", currentRevision: props.currentRevision, preview: async () => confirmation,
      purge: props.purge, onStart: vi.fn(), onRefused, onPurged,
    })); });
    cleanup = () => { act(() => root.unmount()); container.remove(); };
    const press = async () => { await act(async () => { container.querySelector<HTMLButtonElement>("button.archive-sheet-purge")!.click(); }); };
    return { container, press, onPurged, onRefused };
  }

  it("requires a fresh second press, expires arming, and ignores held Enter and Space", async () => {
    vi.useFakeTimers();
    const purge = vi.fn(async () => ({}));
    const view = await mount({ currentRevision: 7, purge });
    await view.press(); expect(purge).not.toHaveBeenCalled();
    for (const key of ["Enter", " "]) {
      const repeated = new KeyboardEvent("keydown", { key, repeat: true, bubbles: true, cancelable: true });
      await act(async () => { view.container.querySelector("button")!.dispatchEvent(repeated); });
      expect(repeated.defaultPrevented).toBe(true); expect(purge).not.toHaveBeenCalled();
    }
    await act(async () => { vi.advanceTimersByTime(3001); });
    await view.press(); expect(purge).not.toHaveBeenCalled();
    await view.press(); expect(purge).toHaveBeenCalledExactlyOnceWith(confirmation);
    expect(view.onPurged).toHaveBeenCalledOnce();
  });

  it("refuses a changed revision locally or at the server", async () => {
    const purge = vi.fn(async () => ({}));
    const local = await mount({ currentRevision: 9, purge });
    await local.press(); await local.press();
    expect(purge).not.toHaveBeenCalled(); expect(local.onRefused).toHaveBeenCalledWith("archive.notice.purgeStale");
    cleanup?.();
    const conflicting = vi.fn(async () => { throw new ApiError(409, "archive_revision_conflict"); });
    const server = await mount({ currentRevision: 7, purge: conflicting });
    await server.press(); await server.press();
    expect(conflicting).toHaveBeenCalledOnce(); expect(server.onPurged).not.toHaveBeenCalled();
    expect(server.onRefused).toHaveBeenCalledWith("archive.notice.purgeStale");
  });

  it("keeps deletion reversible and never transfers focus to the next delete button", async () => {
    const entries: ObjectiveDescription[] = ["a", "b", "c"].map((id, index) => ({ location: "archived", rootObjectiveId: id, archivedAt: Date.now() - 31 * 86_400_000 - index,
      objectiveRecord: { id, commodoreId: id === "c" ? "c2" : "c1", theaterId: "theater", pluginId: null, type: "agent", title: id, ...({}), geometry: null, ts: { createdAt: 1, updatedAt: 1 } },
    }));
    let revision = 20;
    let pending = false;
    mocks.fetchArchive.mockImplementation(async () => ({ entries: [...entries], total: entries.length, revision,
      pendingPurges: pending ? [{ purgeId: "pending", objectiveIds: ["a"], purgeAt: Date.now() + 10_000 }] : [],
    }));
    mocks.preview.mockImplementation(async (id: string) => ({ targetId: id, objectiveIds: [id], revision }));
    mocks.purge.mockImplementation(async () => { pending = true; revision += 1; return { objectiveIds: ["a"], purgeId: "pending", purgeAt: Date.now() + 10_000, revision }; });
    mocks.undo.mockImplementation(async () => { pending = false; revision += 1; return { objectiveIds: ["a"], revision }; });
    const container = document.createElement("div"); document.body.append(container);
    const root = createRoot(container);
    cleanup = () => { act(() => root.unmount()); container.remove(); };
    const sectionEscape: { current: (() => boolean) | null } = { current: null };
    await act(async () => {
      root.render(createElement(SettingsSectionEscape.Provider, { value: sectionEscape }, createElement(ArchiveContent, { deps: { commodores: [
        { commodoreId: "c1", label: "Atlas", theaters: [{ theaterId: "theater", label: "Theater" }] },
        { commodoreId: "c2", label: "Borealis", theaters: [{ theaterId: "theater", label: "Theater" }] },
      ] } })));
    });
    const row = (id: string) => document.querySelector<HTMLElement>(`[data-objective-id="${id}"]`)!;
    // A row selection consumes one Settings Escape, then yields the next to the modal.
    const checkbox = row("a").querySelector<HTMLButtonElement>('[role="checkbox"]')!;
    await act(async () => { checkbox.click(); });
    expect(checkbox.getAttribute("aria-checked")).toBe("true");
    await act(async () => { expect(sectionEscape.current?.()).toBe(true); });
    expect(checkbox.getAttribute("aria-checked")).toBe("false");
    expect(sectionEscape.current?.()).toBe(false);
    // Keep Undo reachable under an age filter, even after the item becomes pending.
    await act(async () => { container.querySelectorAll<HTMLButtonElement>('[role="combobox"]')[1]!.click(); });
    await act(async () => { document.querySelector<HTMLElement>('[role="option"]:last-child')!.click(); });
    const more = () => row("a").querySelector<HTMLButtonElement>(".archive-sheet-more-trigger")!;
    const revealDelete = async () => {
      await act(async () => { more().focus(); more().click(); });
      const button = row("a").querySelector<HTMLButtonElement>(".archive-sheet-purge")!;
      expect(document.activeElement).toBe(button);
      return button;
    };
    const first = await revealDelete();
    await act(async () => { first.click(); });
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(document.activeElement).toBe(more());
    const deleteButton = await revealDelete();
    await act(async () => { deleteButton.click(); });
    const repeated = new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true });
    await act(async () => { deleteButton.dispatchEvent(repeated); });
    expect(repeated.defaultPrevented).toBe(true); expect(pending).toBe(false);
    await act(async () => { deleteButton.click(); await refreshObjectiveArchive(null); });
    expect(mocks.purge, document.querySelector(".archive-sheet")?.textContent ?? "").toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(row("a").querySelector(".archive-sheet-undo"));
    await act(async () => { (document.activeElement as HTMLButtonElement).click(); await refreshObjectiveArchive(null); });
    expect(document.activeElement).toBe(row("a").querySelector(".archive-sheet-restore"));
    const again = await revealDelete();
    await act(async () => { again.click(); });
    await act(async () => { row("a").querySelector<HTMLButtonElement>(".archive-sheet-purge")!.click(); await refreshObjectiveArchive(null); });
    // 서버 만료 사건으로 줄이 사라지는 경계. 만료 시간과 디스크 무결성은 host 대표 시험이 맡는다.
    await act(async () => { entries.shift(); pending = false; revision += 1; await refreshObjectiveArchive(null); });
    expect(document.activeElement).toBe(row("b").querySelector(".archive-sheet-restore"));
    const nextRepeat = new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true });
    await act(async () => { document.activeElement!.dispatchEvent(nextRepeat); });
    expect(nextRepeat.defaultPrevented).toBe(true);
    expect(entries.map((entry) => entry.objectiveRecord.id)).toEqual(["b", "c"]);
    expect(mocks.restore).not.toHaveBeenCalled();
    mocks.restore.mockImplementation(async (id: string) => {
      const entry = entries.find((item) => item.objectiveRecord.id === id)!;
      entries.splice(entries.indexOf(entry), 1); revision += 1;
      return { rootObjectiveId: id, objectiveRecords: [{ ...entry.objectiveRecord, ...({ restoredDormant: true }) }] };
    });
    await act(async () => { row("b").querySelector<HTMLButtonElement>(".archive-sheet-restore")!.click(); await refreshObjectiveArchive(null); });
    expect(document.querySelector(".archive-sheet")).not.toBeNull();
    expect(document.activeElement).toBe(row("c").querySelector(".archive-sheet-restore"));
    expect(row("b").querySelector(".archive-sheet-open")).not.toBeNull();
  });

  it("lists every machine's archive together and restores and deletes each objective only on the machine that keeps it", async () => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    const store = (id: string, kind: "home" | "remote") => createServerStore({
      connection: createFakeServerConnection({ id, kind, label: id, accessPath: kind === "home" ? "loopback" : "ssh", status: "open" }), screenStorage: testStorage!.storage,
    });
    const machines = [store("home", "home"), store("build-box", "remote")];
    const unbind = bindFleetForTest(machines);
    // One moment for all of them: the list is newest first, and reads can straddle a millisecond.
    const archivedAt = Date.now();
    const kept = new Map(machines.map((server) => [server.id, ["1", "2"].map((n) => `${server.id}-${n}`)]));
    mocks.fetchArchive.mockImplementation(async (_theater: undefined, _signal: undefined, server: ServerStore) => ({
      total: 2, revision: server.id === "home" ? 3 : 8,
      entries: kept.get(server.id)!.map((id) => ({ location: "archived", rootObjectiveId: id, archivedAt,
        objectiveRecord: { id, commodoreId: `c-${server.id}`, theaterId: "theater", title: id, ts: { createdAt: 1, updatedAt: 1 } } })),
    }));
    mocks.preview.mockImplementation(async (id: string, _signal: undefined, server: ServerStore) => ({ targetId: id, objectiveIds: [id], revision: server.id === "home" ? 3 : 8 }));
    mocks.purge.mockImplementation(async (confirmation: ObjectivePurgeConfirmation) => ({ objectiveIds: confirmation.objectiveIds, purgeId: confirmation.targetId, purgeAt: Date.now() + 10_000, revision: 9 }));
    mocks.restore.mockImplementation(async (id: string, _signal: undefined, server: ServerStore) => {
      kept.set(server.id, kept.get(server.id)!.filter((item) => item !== id));
      return { rootObjectiveId: id, objectiveRecords: [] };
    });
    const container = document.createElement("div"); document.body.append(container);
    const root = createRoot(container);
    cleanup = () => { act(() => root.unmount()); container.remove(); unbind(); for (const server of machines) server.dispose(); };
    await act(async () => { root.render(createElement(ArchiveContent, { deps: { commodores: [] } })); });
    const row = (id: string) => container.querySelector<HTMLElement>(`[data-objective-id="${id}"]`)!;
    const pick = async (...ids: string[]) => { for (const id of ids) await act(async () => { row(id).querySelector<HTMLButtonElement>('[role="checkbox"]')!.click(); }); };
    const footer = (name: string) => container.querySelector<HTMLButtonElement>(`.archive-sheet-selection ${name}`)!;
    const sentTo = (mock: typeof mocks.purge) => mock.mock.calls.map((call) => [typeof call[0] === "string" ? call[0] : (call[0] as ObjectivePurgeConfirmation).targetId, (call[2] as ServerStore).id]);
    expect(container.querySelectorAll(".archive-sheet-item")).toHaveLength(4);
    expect(row("build-box-1").textContent).toContain("build-box");
    // Each machine keeps its own retention.
    expect(container.querySelectorAll(".archive-retention")).toHaveLength(2);

    await pick("home-1", "build-box-1");
    await act(async () => { footer(".archive-sheet-purge").click(); });
    expect(mocks.purge).not.toHaveBeenCalled();
    await act(async () => { footer(".archive-sheet-purge").click(); });
    expect(sentTo(mocks.purge)).toEqual([["home-1", "home"], ["build-box-1", "build-box"]]);
    expect(container.querySelectorAll(".archive-sheet-undo")).toHaveLength(2);

    await pick("home-2", "build-box-2");
    await act(async () => { footer(".archive-sheet-restore").click(); });
    expect(sentTo(mocks.restore)).toEqual([["home-2", "home"], ["build-box-2", "build-box"]]);
    expect(container.querySelectorAll(".archive-sheet-open")).toHaveLength(2);
  });

  it("blocks invalid custom retention days and requires confirmation when items would be deleted immediately", async () => {
    mocks.saveSetting.mockReset().mockResolvedValue(true);
    const DAY = 86_400_000;
    const now = Date.now();
    hydrateGlobalSettings({ archiveRetentionDays: 30 } as never, null);
    const container = document.createElement("div"); document.body.append(container);
    const root = createRoot(container);
    const onOpenChange = vi.fn();
    cleanup = () => { act(() => root.unmount()); container.remove(); };
    await act(async () => {
      root.render(createElement(ArchiveRetention, {
        open: true,
        onOpenChange,
        archivedAts: [now - 2 * DAY, now - 16 * DAY],
      }));
    });
    const chips = () => [...container.querySelectorAll<HTMLButtonElement>(".archive-retention-chip")];
    const applyBtn = () => container.querySelector<HTMLButtonElement>(".archive-retention-apply")!;
    // Custom mode rejects out-of-range values without calling save.
    await act(async () => { chips().at(-1)!.click(); });
    const input = container.querySelector<HTMLInputElement>(".archive-retention-custom-input")!;
    const setInput = async (val: string) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      await act(async () => {
        setter.call(input, val);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    await setInput("0");
    await act(async () => { applyBtn().click(); });
    expect(mocks.saveSetting).not.toHaveBeenCalled();
    await setInput("366");
    await act(async () => { applyBtn().click(); });
    expect(mocks.saveSetting).not.toHaveBeenCalled();
    // Valid custom 14 days expires 1 archived item -> blocked until confirmation checkbox is checked.
    await setInput("14");
    expect(applyBtn().getAttribute("aria-disabled")).toBe("true");
    await act(async () => { applyBtn().click(); });
    expect(mocks.saveSetting).not.toHaveBeenCalled();
    const confirmBox = container.querySelector<HTMLInputElement>(".archive-retention-confirm input")!;
    await act(async () => { confirmBox.click(); });
    expect(applyBtn().getAttribute("aria-disabled")).toBeNull();
    await act(async () => { applyBtn().click(); });
    expect(mocks.saveSetting).toHaveBeenCalledExactlyOnceWith("archiveRetentionDays", 14, null);
  });

  it("blocks enabling or changing retention while archive snapshot is unloaded, but still allows turning it off", async () => {
    mocks.saveSetting.mockReset().mockResolvedValue(true);
    hydrateGlobalSettings({ archiveRetentionDays: 30 } as never, null);
    const container = document.createElement("div"); document.body.append(container);
    const root = createRoot(container);
    cleanup = () => { act(() => root.unmount()); container.remove(); };
    await act(async () => {
      root.render(createElement(ArchiveRetention, {
        open: true,
        onOpenChange: vi.fn(),
        archivedAts: [],
        archiveLoaded: false,
      }));
    });
    const chips = [...container.querySelectorAll<HTMLButtonElement>(".archive-retention-chip")];
    const applyBtn = () => container.querySelector<HTMLButtonElement>(".archive-retention-apply")!;
    // Shortening to 1 day is blocked when archive snapshot has not loaded.
    await act(async () => { chips[1]!.click(); });
    expect(applyBtn().getAttribute("aria-disabled")).toBe("true");
    await act(async () => { applyBtn().click(); });
    expect(mocks.saveSetting).not.toHaveBeenCalled();
    // Turning auto-delete off remains allowed.
    await act(async () => { chips[0]!.click(); });
    expect(applyBtn().getAttribute("aria-disabled")).toBeNull();
    await act(async () => { applyBtn().click(); });
    expect(mocks.saveSetting).toHaveBeenCalledExactlyOnceWith("archiveRetentionDays", null, null);
  });
});
