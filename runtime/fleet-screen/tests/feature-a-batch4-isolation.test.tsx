// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  dismissRailPanel,
  notifyRailStoreActiveServerChanged,
  presentRailPanel,
} from "../core/client/src/chrome/rail/rail-store.js";
import {
  bindTestStorage,
  createFakeServerConnection,
  type BoundTestStorage,
} from "../core/client/src/runtime/fake-slots.js";
import { createServerStore, type ServerStore } from "../core/client/src/runtime/server-store.js";
import { resetUnmigratedStoresForConnectionSwitch } from "../core/client/src/runtime/store-classification.js";
import { bindTransitionalServer } from "../core/client/src/runtime/transitional/index.js";
import {
  getContextRailState,
  setContextFlyout,
  setContextRailEnabled,
  toggleContextCard,
  toggleContextDetail,
  useContextRailState,
} from "../features/workspace/client/conversation/context-rail/store.js";
import {
  conversationRailTab,
  mayAutoOpenConversationRail,
  useConversationRailMemory,
} from "../features/workspace/client/conversation/conversation-rail-memory.js";
import { ConversationShellHost } from "../features/workspace/client/conversation/conversation-shell.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("feature-a batch 4a/4b/4c multi-server isolation", () => {
  let testStorage: BoundTestStorage | null = null;
  const cleanups: Array<() => void> = [];

  beforeEach(() => {
    testStorage = bindTestStorage();
  });

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()!();
    }
    act(() => {
      bindTransitionalServer(null)();
      resetUnmigratedStoresForConnectionSwitch();
    });
    testStorage?.unbind();
    testStorage = null;
    document.body.replaceChildren();
  });

  function makeServer(
    id: string,
    onRequest: (path: string, init?: RequestInit) => Response | Promise<Response> = () => new Response(null, { status: 404 }),
  ): ServerStore {
    const conn = createFakeServerConnection({ id, kind: id === "srv-a" ? "home" : "remote", status: "open", onRequest });
    const store = createServerStore({ connection: conn, screenStorage: testStorage!.storage });
    cleanups.push(() => store.dispose());
    return store;
  }

  function mountProbe<T>(read: () => T): { readonly current: () => T; readonly unmount: () => void } {
    let latest!: T;
    function Probe(): null {
      latest = read();
      return null;
    }
    const host = document.createElement("div");
    document.body.append(host);
    const root: Root = createRoot(host);
    act(() => {
      root.render(createElement(Probe));
    });
    const unmount = () => {
      act(() => {
        root.unmount();
      });
      host.remove();
    };
    cleanups.push(unmount);
    return { current: () => latest, unmount };
  }

  function switchTo(store: ServerStore): void {
    bindTransitionalServer(store);
    resetUnmigratedStoresForConnectionSwitch();
    notifyRailStoreActiveServerChanged();
  }

  it("retains workspace:context-rail enabled/memory/details per server in server.storage while closing transient flyout on switch", () => {
    const storeA = makeServer("srv-a");
    const storeB = makeServer("srv-b");

    act(() => {
      bindTransitionalServer(storeA);
    });
    const probe = mountProbe(() => useContextRailState());

    act(() => {
      setContextRailEnabled(false);
      toggleContextCard("sess-a-focus", true);
      toggleContextCard("sess-a-other", false);
      toggleContextDetail("mcp:alpha");
      setContextFlyout("sess-a-flyout");
    });

    expect(probe.current().enabled).toBe(false);
    expect(probe.current().memory).toEqual({
      collapsedFocus: ["sess-a-focus"],
      expandedOthers: ["sess-a-other"],
    });
    expect(probe.current().details.has("mcp:alpha")).toBe(true);
    expect(probe.current().flyout).toBe("sess-a-flyout");
    expect(storeA.storage.get("fleet-console.contextRail.off")).toBe("1");
    expect(storeA.storage.get("fleet-console.contextRail.cards")).toContain("sess-a-focus");

    // Switch A -> B: B sees clean default state and zero A memory/details/flyout
    act(() => {
      switchTo(storeB);
    });
    expect(probe.current().enabled).toBe(true);
    expect(probe.current().memory).toEqual({ collapsedFocus: [], expandedOthers: [] });
    expect(probe.current().details.size).toBe(0);
    expect(probe.current().flyout).toBeNull();
    expect(storeB.storage.get("fleet-console.contextRail.off")).toBeNull();

    // Mutate distinct state on B
    act(() => {
      toggleContextCard("sess-b-other", false);
      toggleContextDetail("mcp:beta");
      setContextFlyout("sess-b-flyout");
    });
    expect(probe.current().memory.expandedOthers).toEqual(["sess-b-other"]);
    expect(probe.current().details.has("mcp:beta")).toBe(true);

    // Switch B -> A: A's enabled/memory/details are preserved while transient flyout was closed on switch
    act(() => {
      switchTo(storeA);
    });
    expect(probe.current().enabled).toBe(false);
    expect(probe.current().memory).toEqual({
      collapsedFocus: ["sess-a-focus"],
      expandedOthers: ["sess-a-other"],
    });
    expect(probe.current().details.has("mcp:alpha")).toBe(true);
    expect(probe.current().details.has("mcp:beta")).toBe(false);
    expect(probe.current().flyout).toBeNull();
    expect(getContextRailState(storeB).flyout).toBeNull();

    // Cold reload of Server A on the same ScreenStorage restores enabled & card memory from A's server.storage
    storeA.dispose();
    testStorage!.storage.flush();
    const storeAReloaded = makeServer("srv-a");
    act(() => {
      switchTo(storeAReloaded);
    });
    expect(probe.current().enabled).toBe(false);
    expect(probe.current().memory).toEqual({
      collapsedFocus: ["sess-a-focus"],
      expandedOthers: ["sess-a-other"],
    });
  });

  it("isolates conversation-rail-memory and conversation-shell lastPanel per server in server.storage across A -> B -> A", () => {
    const storeA = makeServer("srv-a");
    const storeB = makeServer("srv-b");

    act(() => {
      bindTransitionalServer(storeA);
    });

    function RailMemoryHarness({ panelId }: { readonly panelId: string | null }): null {
      useConversationRailMemory("commodore", true, panelId, ["tab-log", "tab-goals", "tab-info"]);
      return null;
    }

    const host = document.createElement("div");
    document.body.append(host);
    const root: Root = createRoot(host);
    cleanups.push(() => {
      act(() => root.unmount());
      host.remove();
    });

    // Server A: record lastTab = "tab-goals", dismiss rail (railClosed = true), and present a panel for ConversationShellHost lastPanel
    act(() => {
      root.render(
        createElement("div", null,
          createElement(ConversationShellHost),
          createElement(RailMemoryHarness, { panelId: "tab-goals" }),
        ),
      );
    });
    act(() => {
      presentRailPanel("panel-alpha");
    });
    act(() => {
      dismissRailPanel("panel-alpha");
    });

    expect(mayAutoOpenConversationRail("commodore")).toBe(false);
    expect(conversationRailTab("commodore", ["tab-log", "tab-goals", "tab-info"], "tab-log")).toBe("tab-goals");
    expect(storeA.storage.get("fleet-console.conversation.commodore.railClosed")).toBe("1");
    expect(storeA.storage.get("fleet-console.conversation.commodore.lastTab")).toBe("tab-goals");
    expect(storeA.storage.get("fleet-console.conversation.lastPanel")).toBe("panel-alpha");

    // Switch A -> B: B sees default railClosed=false, defaultTab="tab-log", and null lastPanel (zero A leak)
    act(() => {
      switchTo(storeB);
    });
    expect(mayAutoOpenConversationRail("commodore")).toBe(true);
    expect(conversationRailTab("commodore", ["tab-log", "tab-goals", "tab-info"], "tab-log")).toBe("tab-log");
    expect(storeB.storage.get("fleet-console.conversation.lastPanel")).toBeNull();

    // Server B writes its own lastTab and lastPanel without touching Server A
    act(() => {
      root.render(
        createElement("div", null,
          createElement(ConversationShellHost),
          createElement(RailMemoryHarness, { panelId: "tab-info" }),
        ),
      );
      presentRailPanel("panel-beta");
    });
    expect(conversationRailTab("commodore", ["tab-log", "tab-goals", "tab-info"], "tab-log")).toBe("tab-info");
    expect(storeB.storage.get("fleet-console.conversation.lastPanel")).toBe("panel-beta");

    // Switch B -> A: Server A's saved railClosed, lastTab, and lastPanel are preserved intact
    act(() => {
      switchTo(storeA);
    });
    expect(mayAutoOpenConversationRail("commodore")).toBe(false);
    expect(conversationRailTab("commodore", ["tab-log", "tab-goals", "tab-info"], "tab-log")).toBe("tab-goals");
    expect(storeA.storage.get("fleet-console.conversation.lastPanel")).toBe("panel-alpha");
  });
});
