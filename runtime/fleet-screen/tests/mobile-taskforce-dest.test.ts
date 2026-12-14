// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { MobileShell } from "../core/client/src/chrome/mobile/mobile-shell.js";
import { getLiveMobileBar, getMobileDestination, readDestinationFromUrl, registerMobileDestinationEntries, requestMobileConversationTab, setMobileDestination, setMobileReturnDestination, takeMobileConversationDestination } from "../core/client/src/chrome/mobile/mobile-store.js";
import * as paneRegistry from "../core/client/src/chrome/pane/pane-registry.js";
import { createHostCapabilities } from "../core/client/src/integration/feature-capabilities.js";
import type { ObjectiveRecord } from "../core/client/src/integration/types.js";
import { bindViewModeLayoutPolicy } from "../core/client/src/integration/view-mode-store.js";
import { bindTestStorage } from "../core/client/src/runtime/fake-slots.js";
import * as commodoreList from "../features/commodore/client/commodore-list.js";
import { closeMobileConversationInfo, closeMobileObjective, readMobileObjectiveId, replaceMobileObjectiveId } from "../core/client/src/chrome/mobile/mobile-objective-url.js";

afterEach(() => {
  setMobileReturnDestination(null);
  setMobileDestination({ kind: "home" });
  replaceMobileObjectiveId(null);
});

vi.mock("../core/client/src/chrome/mobile/mobile-session-view.js", () => ({ MobileSessionView: () => null }));

it("keeps the taskforce destination when Back remounts the last Commodore behind the room", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const storage = bindTestStorage();
  const unbind = bindViewModeLayoutPolicy("compact");
  const root = createRoot(document.createElement("div"));
  const room = { kind: "taskforce", id: "tf-1" } as const;
  const goal = { id: "beta-goal", commodoreId: "beta", title: "Beta", ts: { createdAt: 0 } } as ObjectiveRecord;
  try {
    vi.spyOn(commodoreList, "useMobileCommodoreSelection").mockReturnValue("alpha");
    vi.spyOn(paneRegistry, "useRailEntries").mockReturnValue([{
      entry: { id: "commodore", title: "Commodore", icon: null, panes: ["commodore"] }, projected: false,
      panes: [{ id: "commodore", role: "primary", mounts: ["rail"], title: () => "Commodore", render: () => null }],
    }]);
    registerMobileDestinationEntries(new Set(["commodore"]));
    setMobileDestination(room);
    setMobileReturnDestination(room);
    requestMobileConversationTab(goal.id, "entry:objectives");
    setMobileDestination(takeMobileConversationDestination(goal.id));
    replaceMobileObjectiveId(goal.id);
    act(() => root.render(createElement(MobileShell, {
      objectiveRecords: [goal], activeObjectiveId: goal.id, objectiveRecordRuntime: {}, objectiveRecordRuntimeHydration: "ready",
      objectiveRecordNotifications: {}, objectiveRecordKinds: [], theme: "dark", language: "en", capabilities: createHostCapabilities(),
      onSelectObjective: () => {}, onCloseObjective: () => {},
    })));
    act(() => setMobileDestination({ kind: "info", tab: "entry:objectives:crew" }));
    act(() => getLiveMobileBar()!.onBack!());
    expect(getMobileDestination()).toEqual(room);
    expect(readDestinationFromUrl()).toEqual(room);
    expect(readMobileObjectiveId()).toBeNull();
  } finally {
    act(() => root.unmount());
    registerMobileDestinationEntries(new Set());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    unbind();
    storage.unbind();
  }
});

it("returns from a direct objective tab to its room, but closes session info back to the session first", () => {
  const commodore = { kind: "plugin", entryId: "commodore", params: { commodoreId: "alpha" } } as const;

  setMobileDestination(commodore);
  setMobileReturnDestination(commodore);
  setMobileDestination({ kind: "info", tab: "entry:objectives" });
  replaceMobileObjectiveId("alpha-goal");
  closeMobileConversationInfo();
  expect(getMobileDestination()).toEqual(commodore);
  expect(readMobileObjectiveId()).toBeNull();

  setMobileReturnDestination(commodore);
  setMobileDestination({ kind: "home" });
  replaceMobileObjectiveId("alpha-goal");
  setMobileDestination({ kind: "info" });
  closeMobileConversationInfo();
  expect(getMobileDestination()).toEqual({ kind: "home" });
  expect(readMobileObjectiveId()).toBe("alpha-goal");
  closeMobileObjective();
  expect(getMobileDestination()).toEqual(commodore);
});

it("does not carry a direct detail's return address into a session chosen from the crew tab", () => {
  const room = { kind: "taskforce", id: "tf-1" } as const;
  setMobileDestination(room);
  setMobileReturnDestination(room);
  setMobileDestination({ kind: "info", tab: "entry:objectives:crew" });
  replaceMobileObjectiveId("goal");
  setMobileDestination({ kind: "home" });
  setMobileDestination({ kind: "info" });
  closeMobileConversationInfo();
  expect(getMobileDestination()).toEqual({ kind: "home" });
  expect(readMobileObjectiveId()).toBe("goal");
  closeMobileObjective();
  expect(getMobileDestination()).toEqual({ kind: "home" });
});

it("gives a taskforce its own root address without pushing history", () => {
  const length = window.history.length;
  setMobileDestination({ kind: "taskforce", id: "tf-1" });
  expect(getMobileDestination()).toEqual({ kind: "taskforce", id: "tf-1" });
  expect(new URL(window.location.href).searchParams.get("dest")).toBe("taskforce:tf-1");
  setMobileDestination({ kind: "taskforce", id: "tf-2" });
  expect(new URL(window.location.href).searchParams.get("dest")).toBe("taskforce:tf-2");
  window.history.replaceState(window.history.state, "", `${window.location.pathname}?dest=taskforce:tf-9`);
  expect(readDestinationFromUrl()).toEqual({ kind: "taskforce", id: "tf-9" });
  setMobileDestination({ kind: "home" });
  expect(new URL(window.location.href).searchParams.get("dest")).toBeNull();
  expect(window.history.length).toBe(length);
});
