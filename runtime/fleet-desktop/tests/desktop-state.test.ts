import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createDesktopState } from "../src/desktop-state.js";


describe("desktop state", () => {
  const roots: string[] = [];
  const statePath = (): string => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-state-"));
    roots.push(root);
    return path.join(root, "desktop-state.json");
  };
  afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

  it("keeps zoom, window, and browser strip together in one file and survives a corrupt part", () => {
    const file = statePath();
    const state = createDesktopState(file);
    state.zoom.save(1.5);
    state.window.save({ x: 10, y: 20, width: 1200, height: 800, maximized: true });
    state.browserStrip.save({ pinned: true, orientation: "horizontal", autoExpand: false });
    state.zoom.save(-1);
    expect(createDesktopState(file).zoom.load()).toBe(-1);
    expect(createDesktopState(file).window.load()).toEqual({ x: 10, y: 20, width: 1200, height: 800, maximized: true });
    expect(createDesktopState(file).browserStrip.load()).toEqual({ pinned: true, orientation: "horizontal", autoExpand: false });

    fs.writeFileSync(file, JSON.stringify({ zoomLevel: 2, window: { x: "left", width: 1 }, browserStrip: { pinned: true, orientation: "diagonal", autoExpand: true } }));
    expect(state.zoom.load()).toBe(2);
    expect(state.window.load()).toBeNull();
    expect(state.browserStrip.load()).toBeNull();
    fs.writeFileSync(file, "{broken");
    expect(state.zoom.load()).toBe(0);
    expect(state.window.load()).toBeNull();
    expect(state.browserStrip.load()).toBeNull();
  });

  it("never throws when the state directory cannot be written", () => {
    const blocker = statePath();
    fs.writeFileSync(blocker, "file");
    const state = createDesktopState(path.join(blocker, "nested", "desktop-state.json"));
    expect(() => state.window.save({ x: 0, y: 0, width: 1000, height: 700, maximized: false })).not.toThrow();
    expect(state.window.load()).toBeNull();
  });

  it("defaults companion setting to always-on, persists snoozed state, and preserves sibling fields", () => {
    const file = statePath();
    const state = createDesktopState(file);
    expect(state.companion.load()).toEqual({ enabled: true });

    state.zoom.save(1);
    const prefs = { enabled: true, snoozed: true };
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
    fs.writeFileSync(file, JSON.stringify({ companion: { enabled: true, preferences: { motionMode: "calm", roamRange: "pinned" } } }));
    expect(state.companion.load().preferences?.motionMode).toBe("still");

    // A chosen size survives a restart; one this version does not offer falls back to automatic.
    const sized = { actorSize: 78, motionMode: "calm", hideOnFullScreen: true, stillOnBattery: false } as const;
    state.companion.save({ enabled: true, preferences: sized });
    expect(createDesktopState(file).companion.load().preferences).toEqual(sized);
    fs.writeFileSync(file, JSON.stringify({ companion: { enabled: true, preferences: { ...sized, actorSize: 400 } } }));
    expect(state.companion.load().preferences?.actorSize).toBe("auto");

    // Corrupt companion entry falls back safely to default always-on while preserving zoom.
    fs.writeFileSync(file, JSON.stringify({ zoomLevel: 2, companion: { enabled: "yes", snoozed: "yes" } }));
    expect(state.companion.load()).toEqual({ enabled: true });
    expect(state.zoom.load()).toBe(2);
  });
});
