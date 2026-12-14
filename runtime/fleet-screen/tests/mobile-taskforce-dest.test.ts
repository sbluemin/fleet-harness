// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { closeMobileConversationInfo, closeMobileObjective, readMobileObjectiveId, replaceMobileObjectiveId } from "../core/client/src/chrome/mobile/mobile-objective-url.js";
import { getMobileDestination, readDestinationFromUrl, requestMobileConversationTab, setMobileDestination, setMobileReturnDestination, takeMobileConversationDestination } from "../core/client/src/chrome/mobile/mobile-store.js";

afterEach(() => {
  setMobileReturnDestination(null);
  setMobileDestination({ kind: "home" });
  replaceMobileObjectiveId(null);
});

it("returns from a direct objective tab to its room, but closes session info back to the session first", () => {
  const room = { kind: "taskforce", id: "tf-1" } as const;
  const commodore = { kind: "plugin", entryId: "commodore", params: { commodoreId: "alpha" } } as const;
  setMobileDestination(room);
  setMobileReturnDestination(room);
  requestMobileConversationTab("beta-goal", "entry:objectives");
  setMobileDestination(takeMobileConversationDestination("beta-goal"));
  replaceMobileObjectiveId("beta-goal");
  setMobileDestination({ kind: "info", tab: "entry:objectives:crew" });
  closeMobileConversationInfo();
  expect(readDestinationFromUrl()).toEqual(room);
  expect(readMobileObjectiveId()).toBeNull();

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
