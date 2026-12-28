// @vitest-environment jsdom
import { act, createElement } from "react";
import { beforeAll, expect, it, vi } from "vitest";
import { DEFAULT_EXPERIMENT_SETTINGS } from "@fleet-console/protocol/features/settings/shared/experiments";
import { ADMIRAL_TALK_AWAY, stepAdmiralTalk } from "@fleet-console/protocol/features/workspace/shared/admiral-talk";
import type { CompanionChatHandle, CompanionChatTarget } from "@fleet-console/screen/slots";
import type { CompanionAdmiralChatProps } from "../core/client/src/app/companion-admiral.js";
import { loadFeatureRegistry } from "../core/client/src/integration/feature-registry.js";
import { createFakeScreenSlots, createFakeServerConnection } from "../core/client/src/runtime/fake-slots.js";
import { mountScreen } from "../index.js";

const draws = vi.hoisted(() => ({ chat: 0 }));
vi.mock("../core/client/src/app/companion-admiral.js", async (original) => {
  const module = await original<typeof import("../core/client/src/app/companion-admiral.js")>();
  return {
    ...module,
    CompanionAdmiralChat: (props: CompanionAdmiralChatProps) => {
      draws.chat += 1;
      return createElement(module.CompanionAdmiralChat, props);
    },
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(async () => {
  await Promise.all([loadFeatureRegistry(), import("../core/client/src/app/screen-window-frame.js")]);
});

it("carries the first drag from the press to the drop without redrawing the conversation at each step", async () => {
  const answers: Record<string, unknown> = {
    "/api/v1/commodore/list": { commodores: [] },
    "/api/v1/settings/global": { experiments: { ...DEFAULT_EXPERIMENT_SETTINGS, admiral: true } },
    "/api/v1/admiral/transcript": { entries: [], clearedThrough: 0, hasMore: false },
  };
  const connection = createFakeServerConnection({
    id: "home", kind: "home", label: "Local Console", status: "open", access: "full",
    onRequest: async (path) => new Response(JSON.stringify(answers[path] ?? { error: "not_found" }), { status: answers[path] ? 200 : 404 }),
  });
  const { slots } = createFakeScreenSlots({ connections: [connection], home: connection, preferred: "home" });
  const root = document.createElement("div");
  document.body.append(root);
  let target: CompanionChatTarget = {
    talk: stepAdmiralTalk(ADMIRAL_TALK_AWAY, { type: "chat" }), connectionId: "home", card: { x: 28, y: 22, width: 460, height: 620 },
    hop: { phase: "idle", seq: 1, area: { x: 0, y: 0, width: 1200, height: 800 }, anchor: null },
  };
  const asked: Array<{ readonly x: number; readonly y: number; readonly phase: string }> = [];
  let handle: CompanionChatHandle;
  await act(async () => {
    handle = mountScreen(root, slots, { initialTarget: target, onTalk: () => {}, onMove: (move) => { asked.push(move); } });
  });
  // The conversation's code arrives after the first render.
  const grips = () => root.querySelector<HTMLElement>(".companion-chat-handle");
  await vi.waitFor(async () => {
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 50); }); });
    expect(grips()).toBeTruthy();
  }, { timeout: 5_000 });
  const card = root.querySelector<HTMLElement>("[data-companion-chat-root]")!;
  const grip = grips()!;
  const point = (type: string, x: number, buttons = 1) => act(() => {
    grip.dispatchEvent(Object.assign(
      new MouseEvent(type, { bubbles: true, cancelable: true, buttons, clientX: x, clientY: 40, screenX: x, screenY: 40 }),
      { pointerId: 1, pointerType: "mouse" },
    ));
  });
  // The window's owner answers later and sends a new object every time.
  const answer = () => act(() => {
    for (const { x, y, phase } of asked.splice(0)) {
      if (phase === "start") continue;
      target = { ...target, card: { ...target.card, x, y } };
      handle.setTarget(structuredClone(target));
    }
  });

  point("pointerdown", 100);
  point("pointermove", 110);
  // The pressed element holds the pointer. Rebuilding it would end the drag here.
  expect(grip.isConnected).toBe(true);
  draws.chat = 0;
  answer();
  for (const x of [120, 130, 140]) {
    point("pointermove", x);
    answer();
  }
  expect([card.style.left, card.dataset.gesture, draws.chat]).toEqual(["68px", "move", 0]);

  // The last step and the drop are answered after the pointer is up.
  point("pointermove", 150);
  point("pointerup", 150, 0);
  answer();
  expect([card.style.left, card.dataset.gesture]).toEqual(["78px", undefined]);
  await act(async () => { handle.unmount(); });
});
