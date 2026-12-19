import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import {
  CHROME_BRIDGE_ACTION_LIST,
  CHROME_BRIDGE_ACTIONS,
  CHROME_BRIDGE_ACTIONS_BY_NAME,
  DETACHED_WINDOW_CHROME_ACTIONS,
  validateChromeBridgeCall,
  validateSurfaceRef,
} from "../bridge/chrome.js";

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const surface = { connectionId: "conn-1", surfaceId: "surface-main" } as const;

describe("chrome bridge contract", () => {
  it("registers unique fixed actions with positive token-bucket budgets and detached allowlist", () => {
    expect(CHROME_BRIDGE_ACTION_LIST.length).toBe(Object.keys(CHROME_BRIDGE_ACTIONS).length);
    expect(CHROME_BRIDGE_ACTIONS_BY_NAME.size).toBe(CHROME_BRIDGE_ACTION_LIST.length);
    for (const spec of CHROME_BRIDGE_ACTION_LIST) {
      expect(spec.name).toMatch(/^chrome\.[a-z][A-Za-z0-9]+$/u);
      expect(spec.budget.capacity).toBeGreaterThan(0);
      expect(spec.budget.refillPerSecond).toBeGreaterThan(0);
    }
    expect(DETACHED_WINDOW_CHROME_ACTIONS.has("chrome.detach")).toBe(false);
    expect(DETACHED_WINDOW_CHROME_ACTIONS.has("chrome.reattach")).toBe(true);
    expect(DETACHED_WINDOW_CHROME_ACTIONS.has("chrome.requestHide")).toBe(true);
    expect(DETACHED_WINDOW_CHROME_ACTIONS.has("chrome.setPasswordRevealRect")).toBe(true);
    expect(DETACHED_WINDOW_CHROME_ACTIONS.has("chrome.openRemoteFrames")).toBe(true);
  });

  it("enforces surface ref boundaries (connectionId <= 64, safe id characters)", () => {
    expect(validateSurfaceRef(surface)).toEqual(surface);
    expect(validateSurfaceRef({ connectionId: "a".repeat(65), surfaceId: "surface-main" })).toBeNull();
    expect(validateSurfaceRef({ connectionId: "../evil", surfaceId: "surface-main" })).toBeNull();
    expect(validateSurfaceRef({ connectionId: "conn-1", surfaceId: "" })).toBeNull();
  });

  it("validates chrome actions and rejects unknown names, legacy aliases, and malformed payloads", () => {
    // Unknown & retired legacy aliases must be rejected.
    expect(validateChromeBridgeCall("chrome.unknown", { surface })).toBeNull();
    expect(validateChromeBridgeCall("remote-select", { surface })).toBeNull();
    expect(validateChromeBridgeCall("remote-permission", { surface })).toBeNull();
    expect(validateChromeBridgeCall("chrome.showTab", { surface })).toBeNull();

    // Navigation & URL length limit
    expect(validateChromeBridgeCall("chrome.navigate", { surface, url: "https://example.test" })?.args).toEqual({
      surface,
      url: "https://example.test",
    });
    expect(validateChromeBridgeCall("chrome.navigate", { surface, url: "x".repeat(4097) })).toBeNull();
    expect(validateChromeBridgeCall("chrome.navigate", { url: "https://example.test" })).toBeNull();

    // Strip preferences require at least one valid field
    expect(validateChromeBridgeCall("chrome.setStripPrefs", { surface })).toBeNull();
    expect(
      validateChromeBridgeCall("chrome.setStripPrefs", { surface, orientation: "horizontal", pinned: false })?.args,
    ).toEqual({ surface, orientation: "horizontal", pinned: false });
    expect(validateChromeBridgeCall("chrome.setStripPrefs", { surface, orientation: "diagonal" })).toBeNull();

    // Viewport requires both dimensions together within bounds
    expect(validateChromeBridgeCall("chrome.setViewport", { surface, preset: "mobile" })?.args).toEqual({
      surface,
      preset: "mobile",
    });
    expect(validateChromeBridgeCall("chrome.setViewport", { surface, preset: "responsive", width: 800 })).toBeNull();
    expect(
      validateChromeBridgeCall("chrome.setViewport", { surface, preset: "responsive", width: 800, height: 600 })?.args,
    ).toEqual({ surface, preset: "responsive", width: 800, height: 600 });
    expect(
      validateChromeBridgeCall("chrome.setViewport", { surface, preset: "responsive", width: 4000, height: 600 }),
    ).toBeNull();
    expect(validateChromeBridgeCall("chrome.setViewport", { surface, displayScale: "actual" })?.args).toEqual({
      surface,
      displayScale: "actual",
    });
    expect(validateChromeBridgeCall("chrome.setViewport", { surface, displayScale: "invalid" })).toBeNull();
    expect(validateChromeBridgeCall("chrome.setViewportPan", { surface, x: 12.4, y: 162.6 })?.args).toEqual({
      surface,
      x: 12,
      y: 163,
    });
    expect(validateChromeBridgeCall("chrome.setViewportPan", { surface, x: -1, y: 0 })).toBeNull();

    // Profile only accepts null or "default"
    expect(validateChromeBridgeCall("chrome.setProfile", { surface, profile: "default" })?.args).toEqual({
      surface,
      profile: "default",
    });
    expect(validateChromeBridgeCall("chrome.setProfile", { surface, profile: null })?.args).toEqual({
      surface,
      profile: null,
    });
    expect(validateChromeBridgeCall("chrome.setProfile", { surface, profile: "custom" })).toBeNull();

    // Password reveal rect accepts bounded rect or null, never plaintext
    expect(
      validateChromeBridgeCall("chrome.setPasswordRevealRect", {
        surface,
        promptId: "p-1",
        rect: { x: 100, y: 200, width: 180, height: 24 },
      })?.args,
    ).toEqual({ surface, promptId: "p-1", rect: { x: 100, y: 200, width: 180, height: 24 } });
    expect(
      validateChromeBridgeCall("chrome.setPasswordRevealRect", { surface, promptId: "p-1", rect: null })?.args,
    ).toEqual({ surface, promptId: "p-1", rect: null });
    expect(
      validateChromeBridgeCall("chrome.setPasswordRevealRect", {
        surface,
        promptId: "p-1",
        rect: { x: -1, y: 0, width: 100, height: 20 },
      }),
    ).toBeNull();

    // Remote frame stream ticket request requires valid surface + safe tabId
    expect(
      validateChromeBridgeCall("chrome.openRemoteFrames", { surface, tabId: "tab-1" })?.args,
    ).toEqual({ surface, tabId: "tab-1" });
    expect(validateChromeBridgeCall("chrome.openRemoteFrames", { surface, tabId: "" })).toBeNull();
    expect(validateChromeBridgeCall("chrome.openRemoteFrames", { surface, tabId: "../bad" })).toBeNull();

    // Password prompt decisions & picker
    expect(
      validateChromeBridgeCall("chrome.answerPasswordPrompt", { surface, decision: "save", promptId: "p-1", tabId: "t-1" })?.args,
    ).toEqual({ surface, decision: "save", promptId: "p-1", tabId: "t-1" });
    expect(validateChromeBridgeCall("chrome.answerPasswordPrompt", { surface, decision: "reveal" })).toBeNull();
    expect(validateChromeBridgeCall("chrome.pickPassword", { surface, username: "" })).toBeNull();
    expect(
      validateChromeBridgeCall("chrome.pickPassword", { surface, username: "alice@example.test", origin: "https://a.test" })?.args,
    ).toEqual({ surface, username: "alice@example.test", origin: "https://a.test" });

    // Remote input batch validation
    expect(
      validateChromeBridgeCall("chrome.sendRemoteInput", {
        surface,
        tabId: "tab-1",
        seq: 1,
        events: [{ kind: "mouse", type: "move", x: 10, y: 20 }],
      })?.args,
    ).toBeTruthy();
    expect(
      validateChromeBridgeCall("chrome.sendRemoteInput", {
        surface,
        tabId: "tab-1",
        seq: -1,
        events: [],
      }),
    ).toBeNull();

    // Page dialog answer supports optional promptText
    expect(
      validateChromeBridgeCall("chrome.answerPageDialog", {
        surface,
        tabId: "tab-1",
        dialogId: "dlg-1",
        accept: true,
        promptText: "hello",
      })?.args,
    ).toEqual({ surface, tabId: "tab-1", dialogId: "dlg-1", accept: true, promptText: "hello" });
    expect(
      validateChromeBridgeCall("chrome.answerPageDialog", {
        surface,
        tabId: "tab-1",
        dialogId: "dlg-1",
        accept: true,
        promptText: "x".repeat(4097),
      }),
    ).toBeNull();

    // Select popup & attachment size caps
    expect(
      validateChromeBridgeCall("chrome.answerSelectPopup", {
        surface,
        popupId: "sel-1",
        tabId: "tab-1",
        choice: "choose",
        indices: [0, 2],
      })?.args,
    ).toEqual({ surface, popupId: "sel-1", tabId: "tab-1", choice: "choose", indices: [0, 2] });
    expect(
      validateChromeBridgeCall("chrome.answerSelectPopup", {
        surface,
        popupId: "sel-1",
        tabId: "tab-1",
        choice: "choose",
        indices: [-1],
      }),
    ).toBeNull();
    expect(
      validateChromeBridgeCall("chrome.deliverAttachment", {
        surface,
        kind: "annotation",
        pngBase64: "iVBORw0KGgo=",
      })?.args,
    ).toEqual({ surface, kind: "annotation", pngBase64: "iVBORw0KGgo=" });
    expect(
      validateChromeBridgeCall("chrome.deliverAttachment", {
        surface,
        kind: "annotation",
        pngBase64: "",
      }),
    ).toBeNull();
    // C3: setControl accepts optional participantId (stop only) and spaceId.
    expect(
      validateChromeBridgeCall("chrome.setControl", {
        surface,
        control: "stop",
        participantId: "member:abc_1-2.3",
        spaceId: "commodore:cmd-1",
      })?.args,
    ).toEqual({
      surface,
      control: "stop",
      participantId: "member:abc_1-2.3",
      spaceId: "commodore:cmd-1",
    });
    expect(
      validateChromeBridgeCall("chrome.setControl", {
        surface,
        control: "take",
        participantId: "member:abc",
      }),
    ).toBeNull();
    expect(
      validateChromeBridgeCall("chrome.setControl", {
        surface,
        control: "stop",
        participantId: "bad id with spaces",
      }),
    ).toBeNull();
  });

const stripComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/^\s*\/\/.*$/gmu, "");

  it("keeps bridge/chrome.ts free of Node/DOM/Electron imports and password plaintext fields", () => {
    const source = stripComments(fs.readFileSync(path.join(desktopRoot, "bridge", "chrome.ts"), "utf8"));
    expect(source).not.toMatch(/from ["'](?:node:|electron|react|react-dom)/u);
    expect(source).not.toMatch(/\b(?:window\.|document\.|HTMLElement|ipcRenderer|ipcMain|contextBridge)\b/u);
    expect(source).not.toMatch(/\breadonly\s+password\s*:/u);
  });

  it("keeps screen/chrome/** free of unsafe HTML injection, direct fetch, and out-of-lane imports", () => {
    const chromeDir = path.join(desktopRoot, "screen", "chrome");
    const files = fs
      .readdirSync(chromeDir, { recursive: true })
      .filter((entry): entry is string => typeof entry === "string" && /\.(?:ts|tsx)$/u.test(entry))
      .filter((entry) => !entry.endsWith("vite.config.ts") && !/\.test\.(?:ts|tsx)$/u.test(entry));
    expect(files.length).toBeGreaterThan(0);

    for (const rel of files) {
      const content = stripComments(fs.readFileSync(path.join(chromeDir, rel), "utf8"));
      expect(content, rel).not.toMatch(/\b(?:dangerouslySetInnerHTML|innerHTML|outerHTML|insertAdjacentHTML)\b/u);
      expect(content, rel).not.toMatch(/\bdocument\.write\s*\(/u);
      expect(content, rel).not.toMatch(/\bfetch\s*\(/u);
      expect(content, rel).not.toMatch(/from\s+["'](?:\.\.\/)+src\//u);
      expect(content, rel).not.toMatch(/from\s+["']@dotobokuri\/fleet-console/u);
    }
  });
});
