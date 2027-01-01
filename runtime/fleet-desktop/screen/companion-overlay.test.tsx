// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { ADMIRAL_TALK_AWAY, type AdmiralTalk } from "@fleet-console/protocol/features/admiral/shared/admiral-talk";

const update = vi.hoisted(() => vi.fn());
vi.mock("@fleet-console/screen/companion", async (original) => ({
  ...await original<typeof import("@fleet-console/screen/companion")>(),
  mountCompanionOverlay: (_root: HTMLElement, props: { readonly talk: AdmiralTalk }) => {
    update(props);
    return { update, getSource: () => null, getStandingPoint: () => null, unmount: () => undefined };
  },
}));

const { mountCompanionOverlayDocument } = await import("./companion-overlay.js");

it("treats a chat left behind another app as closed, so the desktop Admiral keeps working", () => {
  let stateChanged!: (payload: unknown) => void;
  let targetChanged!: (payload: unknown) => void;
  const talk: AdmiralTalk = { ...ADMIRAL_TALK_AWAY, form: "chat" };
  const state = (chatInFront: boolean) => ({
    enabled: true, overlayVisible: true, mainWindowVisible: false, homeConnectionId: "home",
    workArea: { x: 0, y: 0, width: 1440, height: 900, scaleFactor: 2 }, chatOpen: true, chatPlanning: true, chatInFront,
  });
  mountCompanionOverlayDocument(document.createElement("div"), {
    bootstrap: { document: "companion-overlay", platform: "darwin", locale: "en", theme: "dark", talk, ...state(true) },
    companion: { setPointerPassthrough: async () => undefined },
    on: {
      companionStateChanged: (listener: typeof stateChanged) => { stateChanged = listener; return () => undefined; },
      companionChatTargetChanged: (listener: typeof targetChanged) => { targetChanged = listener; return () => undefined; },
    },
  } as never);
  const chatOpen = () => update.mock.lastCall![0].talk.form !== "away";
  expect(chatOpen()).toBe(true);
  stateChanged(state(false));
  expect(chatOpen()).toBe(false);
  // Hearing about the same target again while it is behind changes nothing.
  targetChanged({ talk, connectionId: "home" });
  expect(chatOpen()).toBe(false);
  stateChanged(state(true));
  expect(chatOpen()).toBe(true);
});
