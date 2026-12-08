// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

import type { ClientConversationCapability } from "../../workspace/shared/conversation-surfaces.js";
import { contextRailExtraFlyoutId, getContextRailState, setContextFlyout } from "../../workspace/client/conversation/context-rail/store.js";
import {
  COMMODORE_SETTINGS_EXTRA_ID,
  COMMODORE_SURFACE_ID,
  connectCommodoreConversation,
  consumeCommodoreSettingsRequest,
  OPEN_MODELS_PAGE_EVENT,
  openCommodoreSettings,
  openCommodoreTheaterSettings,
  readCommodoreSettingsRequest,
} from "./commodore-conversation-nav.js";

const COMMODORE = "0f1d2c3b-4a59-4687-9a1b-2c3d4e5f6a7b";

/** 가운데 칸 한 자리만 흉내 낸다 — 연 대화를 기억하고 `current()`로 돌려준다. */
function fakeConversationPort(active = true) {
  let current: { surfaceId: string; params: Record<string, unknown> } | null = null;
  const open = vi.fn((surfaceId: string, params: Readonly<Record<string, unknown>> = {}) => {
    if (!active) return false;
    current = { surfaceId, params: { ...params } };
    return true;
  });
  const port: ClientConversationCapability = {
    isActive: () => active,
    subscribe: () => () => {},
    open,
    close: () => { current = null; },
    current: () => current,
  };
  return { port, open };
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  const pending = readCommodoreSettingsRequest();
  if (pending) consumeCommodoreSettingsRequest(pending.nonce);
  setContextFlyout(null);
});

describe("Commodore settings card opening paths", () => {
  it("opens the Commodore conversation and reveals the Settings card at the requested section", () => {
    const { port, open } = fakeConversationPort();
    cleanups.push(connectCommodoreConversation(port));

    expect(openCommodoreSettings(COMMODORE, "advanced")).toBe(true);

    expect(open).toHaveBeenCalledWith(COMMODORE_SURFACE_ID, expect.objectContaining({ commodoreId: COMMODORE }));
    expect(getContextRailState().flyout).toBe(contextRailExtraFlyoutId(COMMODORE_SETTINGS_EXTRA_ID));
    expect(readCommodoreSettingsRequest()).toMatchObject({ commodoreId: COMMODORE, section: "advanced" });
  });

  it("opens the card folded when no section is given, without reopening an already open conversation", () => {
    const { port, open } = fakeConversationPort();
    cleanups.push(connectCommodoreConversation(port));
    port.open(COMMODORE_SURFACE_ID, { commodoreId: COMMODORE });
    open.mockClear();

    expect(openCommodoreSettings(COMMODORE)).toBe(true);

    expect(open).not.toHaveBeenCalled();
    expect(getContextRailState().flyout).toBe(contextRailExtraFlyoutId(COMMODORE_SETTINGS_EXTRA_ID));
    expect(readCommodoreSettingsRequest()).toMatchObject({ commodoreId: COMMODORE, section: null });
  });

  it("routes the old Theater-settings address to the Theaters section and the pool to the Models page", () => {
    const { port } = fakeConversationPort();
    cleanups.push(connectCommodoreConversation(port));
    const models: unknown[] = [];
    const onModels = (event: Event) => { models.push((event as CustomEvent).detail); };
    window.addEventListener(OPEN_MODELS_PAGE_EVENT, onModels);
    cleanups.push(() => window.removeEventListener(OPEN_MODELS_PAGE_EVENT, onModels));

    expect(openCommodoreTheaterSettings(COMMODORE)).toBe(true);
    expect(readCommodoreSettingsRequest()).toMatchObject({ commodoreId: COMMODORE, section: "theaters" });
    expect(models).toEqual([]);

    setContextFlyout(null);
    expect(openCommodoreTheaterSettings(COMMODORE, "pool")).toBe(true);
    expect(models).toEqual([{ section: "pool" }]);
    expect(getContextRailState().flyout).toBeNull();
  });

  it("does nothing outside the conversation layout", () => {
    const { port } = fakeConversationPort(false);
    cleanups.push(connectCommodoreConversation(port));

    expect(openCommodoreSettings(COMMODORE, "model")).toBe(false);
    expect(getContextRailState().flyout).toBeNull();
    expect(readCommodoreSettingsRequest()).toBeNull();
  });
});
