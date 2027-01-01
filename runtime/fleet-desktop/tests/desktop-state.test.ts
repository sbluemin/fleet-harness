import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createDesktopState } from "../src/desktop-state.js";
import { attachBrowserWindowBoundsPersistence, fitBrowserWindowBounds } from "../src/window-state.js";


describe("desktop state", () => {
  const roots: string[] = [];
  const statePath = (): string => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-state-"));
    roots.push(root);
    return path.join(root, "desktop-state.json");
  };
  afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

  it("keeps zoom and browser strip together in one file and survives a corrupt part", () => {
    const file = statePath();
    const state = createDesktopState(file);
    state.zoom.save(1.5);
    state.browserStrip.save({ pinned: true, orientation: "horizontal", autoExpand: false });
    state.zoom.save(-1);
    expect(createDesktopState(file).zoom.load()).toBe(-1);
    expect(createDesktopState(file).browserStrip.load()).toEqual({ pinned: true, orientation: "horizontal", autoExpand: false });

    fs.writeFileSync(file, JSON.stringify({ zoomLevel: 2, browserStrip: { pinned: true, orientation: "diagonal", autoExpand: true } }));
    expect(state.zoom.load()).toBe(2);
    expect(state.browserStrip.load()).toBeNull();
    fs.writeFileSync(file, "{broken");
    expect(state.zoom.load()).toBe(0);
    expect(state.browserStrip.load()).toBeNull();
  });

  it("never throws when the state directory cannot be written", () => {
    const blocker = statePath();
    fs.writeFileSync(blocker, "file");
    const state = createDesktopState(path.join(blocker, "nested", "desktop-state.json"));
    expect(() => state.zoom.save(1)).not.toThrow();
    expect(state.zoom.load()).toBe(0);
  });

  it("defaults companion setting to always-on, persists snoozed state, and preserves sibling fields", () => {
    const file = statePath();
    const state = createDesktopState(file);
    expect(state.companion.load()).toEqual({ enabled: true });

    state.zoom.save(1);
    const prefs = {
      enabled: true,
      snoozed: true,
      chatSize: { width: 576, height: 480 },
      displayId: 7,
      displayLabel: "External",
      consoleDisplay: { displayId: 7, label: "External" },
      consolePlaces: [{ displayId: 7, label: "External", x: -20, y: 30, width: 700, height: 500 }],
    };
    state.companion.save(prefs);
    expect(createDesktopState(file).companion.load()).toEqual(prefs);
    expect(createDesktopState(file).zoom.load()).toBe(1);

    // An older file keeps only the Admiral's place. Commodore places, legacy "Hide Admiral" and removed settings are ignored.
    fs.writeFileSync(file, JSON.stringify({ companion: {
      enabled: false,
      actorPositions: {
        "comm-1": { xRatio: 0.1, yRatio: 0.1, snappedEdge: "left" },
        "__admiral__": { xRatio: 0.8, yRatio: 0.4, snappedEdge: "right" },
      },
      preferences: { motionMode: "lively", roamRange: "free", hideAdmiral: true, interactionsEnabled: false, stillOnBattery: true },
    } }));
    const migrated = {
      enabled: true,
      position: { xRatio: 0.8, yRatio: 0.4 },
      preferences: { actorSize: "auto", motionMode: "lively", hideOnFullScreen: true, stillOnBattery: true },
    };
    expect(state.companion.load()).toEqual(migrated);
    // The previous version still finds the place after any later save, including one for another field.
    state.zoom.save(1);
    expect(JSON.parse(fs.readFileSync(file, "utf8")).companion.actorPositions).toEqual({
      "__admiral__": { xRatio: 0.8, yRatio: 0.4, snappedEdge: null },
    });
    expect(state.companion.load()).toEqual(migrated);
    fs.writeFileSync(file, JSON.stringify({ companion: { enabled: true, preferences: { motionMode: "calm", roamRange: "pinned", smoothMotion: true } } }));
    expect(state.companion.load()).toMatchObject({
      preferences: { motionMode: "still" },
      legacySmoothMotion: true,
    });

    // Chosen settings survive a restart; one this version does not offer falls back to automatic.
    const sized = { actorSize: 78, motionMode: "calm", hideOnFullScreen: true, stillOnBattery: false } as const;
    state.companion.save({
      enabled: true,
      preferences: sized,
      commodores: [
        { connectionId: "home", commodoreId: "c-auto", position: { xRatio: 0.915, yRatio: 0.74 }, placedByUser: false },
        { connectionId: "home", commodoreId: "c-user", position: { xRatio: 0.42, yRatio: 0.55 }, placedByUser: true },
      ],
    });
    const reloaded = createDesktopState(file).companion.load();
    expect(reloaded.preferences).toEqual(sized);
    expect(reloaded.commodores).toEqual([
      { connectionId: "home", commodoreId: "c-auto", position: { xRatio: 0.915, yRatio: 0.74 }, placedByUser: false },
      { connectionId: "home", commodoreId: "c-user", position: { xRatio: 0.42, yRatio: 0.55 }, placedByUser: true },
    ]);
    expect(createDesktopState(file).companion.load().legacySmoothMotion).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(file, "utf8")).companion.preferences.smoothMotion).toBeUndefined();
    // Legacy commodore records without placedByUser stay undefined so controller treats them as user-placed.
    fs.writeFileSync(file, JSON.stringify({
      companion: {
        enabled: true,
        commodores: [{ connectionId: "home", commodoreId: "c-legacy", position: { xRatio: 0.33, yRatio: 0.44 } }],
      },
    }));
    expect(createDesktopState(file).companion.load().commodores).toEqual([
      { connectionId: "home", commodoreId: "c-legacy", position: { xRatio: 0.33, yRatio: 0.44 } },
    ]);
    fs.writeFileSync(file, JSON.stringify({ companion: { enabled: true, preferences: { ...sized, actorSize: 400 } } }));
    expect(state.companion.load().preferences?.actorSize).toBe("auto");

    // Corrupt companion entry falls back safely to default always-on while preserving zoom.
    fs.writeFileSync(file, JSON.stringify({ zoomLevel: 2, companion: { enabled: "yes", snoozed: "yes" } }));
    expect(state.companion.load()).toEqual({ enabled: true });
    expect(state.zoom.load()).toBe(2);
  });

  it("persists browser window bounds independently, clamps off-monitor bounds to a visible work area, and guards closed/destroyed windows", () => {
    const file = statePath();
    const state = createDesktopState(file);
    state.zoom.save(0.5);
    state.browserWindowBounds.save({ x: 982, y: 236, width: 1656, height: 808 });
    expect(createDesktopState(file).browserWindowBounds.load()).toEqual({ x: 982, y: 236, width: 1656, height: 808 });
    expect(createDesktopState(file).zoom.load()).toBe(0.5);

    // Corrupt browserWindowBounds does not break sibling fields.
    fs.writeFileSync(file, JSON.stringify({ zoomLevel: 1, browserWindowBounds: { x: 10, y: 10, width: -100, height: 500 } }));
    expect(state.browserWindowBounds.load()).toBeNull();
    expect(state.zoom.load()).toBe(1);

    // Visible display keeps saved position/size; disappeared display falls back into primary workArea.
    const primary = { workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
    const external = { workArea: { x: 1920, y: 0, width: 1440, height: 900 } };
    expect(fitBrowserWindowBounds({ x: 2000, y: 50, width: 1200, height: 760 }, [primary, external], primary))
      .toEqual({ x: 2000, y: 50, width: 1200, height: 760 });
    const recovered = fitBrowserWindowBounds({ x: 2000, y: 50, width: 2200, height: 1200, maximized: true }, [primary], primary);
    expect(recovered).toEqual({ x: 0, y: 0, width: 1920, height: 1040, maximized: true });

    // Tracker saves on move/close and never calls window getters after closed/destroyed (#4410 guard).
    const emitter = new EventEmitter();
    let destroyed = false;
    let bounds = { x: 100, y: 100, width: 1440, height: 900 };
    const getNormalBounds = vi.fn(() => {
      if (destroyed) throw new Error("window_already_destroyed");
      return bounds;
    });
    const fakeWin = {
      isDestroyed: () => destroyed,
      isMinimized: () => false,
      isMaximized: () => false,
      isFullScreen: () => false,
      getNormalBounds,
      on: (event: string, listener: () => void) => emitter.on(event, listener),
      once: (event: string, listener: () => void) => emitter.once(event, listener),
    };
    const tracker = attachBrowserWindowBoundsPersistence(fakeWin, state.browserWindowBounds, null, { debounceMs: 500 });
    bounds = { x: 240, y: 180, width: 1500, height: 820 };
    emitter.emit("move");
    emitter.emit("close");
    expect(state.browserWindowBounds.load()).toEqual({ x: 240, y: 180, width: 1500, height: 820 });

    destroyed = true;
    emitter.emit("closed");
    const callsAfterClose = getNormalBounds.mock.calls.length;
    expect(() => tracker.flush()).not.toThrow();
    expect(() => emitter.emit("move")).not.toThrow();
    expect(getNormalBounds.mock.calls.length).toBe(callsAfterClose);
  });
});
