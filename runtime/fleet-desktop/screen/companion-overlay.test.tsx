// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { ADMIRAL_TALK_AWAY, type AdmiralTalk } from "@fleet-console/protocol/features/workspace/shared/admiral-talk";
import { latestMove } from "./window-host.js";

const update = vi.hoisted(() => vi.fn());
vi.mock("@fleet-console/screen/companion", async (original) => ({
  ...await original<typeof import("@fleet-console/screen/companion")>(),
  mountCompanionOverlay: (_root: HTMLElement, props: { readonly talk: AdmiralTalk }) => {
    update(props);
    return { update, getSource: () => null, unmount: () => undefined };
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

it("keeps one window move in flight without losing the newest place, the drop or a display crossing", async () => {
  const sent: unknown[] = [];
  let settle: Array<(failed?: boolean) => void> = [];
  const move = latestMove((step) => {
    sent.push(step);
    return new Promise<void>((resolve, reject) => { settle.push((failed) => { if (failed) reject(new Error("rate_limited")); else resolve(); }); });
  });
  const answer = async (failed?: boolean) => {
    const [first, ...rest] = settle;
    settle = rest;
    first!(failed);
    await new Promise((resolve) => { setTimeout(resolve); });
  };
  move({ x: 0, y: 0, phase: "start" });
  move({ x: 1, y: 0, phase: "move" });
  move({ x: 2, y: 0, phase: "move", dragging: true });
  move({ x: 3, y: 0, phase: "move" });
  expect(sent).toEqual([{ x: 0, y: 0, phase: "start" }]);
  await answer();
  expect(sent.slice(1)).toEqual([{ x: 3, y: 0, phase: "move", dragging: true }]);
  // A rejected step must not hold back the drop, and the next drag starts after it.
  move({ x: 4, y: 0, phase: "move" });
  move({ x: 5, y: 0, phase: "end" });
  move({ x: 5, y: 0, phase: "start" });
  await answer(true);
  await answer();
  await answer();
  expect(sent.slice(2)).toEqual([{ x: 4, y: 0, phase: "move" }, { x: 5, y: 0, phase: "end" }, { x: 5, y: 0, phase: "start" }]);
});
