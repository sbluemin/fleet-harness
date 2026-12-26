import { describe, expect, it, vi } from "vitest";
import type { AdmiralTalkEvent } from "@fleet-console/protocol/features/workspace/shared/admiral-talk";
import { ADMIRAL_TALK_CONTRACT, admiralTalkContractView } from "@fleet-console/protocol/features/workspace/shared/admiral-talk-contract";
import type { CompanionBounds } from "@fleet-console/protocol/features/workspace/shared/companion-chat-placement";

import { COMPANION_BRIDGE_ACTIONS } from "../bridge/companion.js";
import {
  createCompanionController,
  type CompanionChatWindowLike,
  type CompanionOverlayWindowLike,
} from "../src/companion-controller.js";
import type { ScreenBridge } from "../src/screen-bridge.js";

const WORK_AREA = { x: 0, y: 0, width: 1440, height: 900, scaleFactor: 1 };
const PLACE = { connectionId: "home", anchor: { x: 1300, y: 760, actorSize: 45 } };

function fakeWindow() {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const on = (event: string, listener: (...args: unknown[]) => void): void => {
    listeners.set(event, (listeners.get(event) ?? new Set()).add(listener));
  };
  const emit = (event: string): void => { for (const listener of [...(listeners.get(event) ?? [])]) listener({ preventDefault() {} }); };
  let visible = false;
  let bounds: CompanionBounds = WORK_AREA;
  const contents = { mainFrame: null, isDestroyed: () => false, on: (event: string, listener: () => void) => on(`contents:${event}`, listener), removeListener() {}, setBackgroundThrottling() {} };
  const window = {
    webContents: contents,
    isDestroyed: () => false,
    isVisible: () => visible,
    isFocused: () => visible,
    getBounds: () => bounds,
    setBounds: (next: CompanionBounds) => { bounds = next; },
    setShape() {}, setOpacity() {}, setAlwaysOnTop() {}, setVisibleOnAllWorkspaces() {}, setIgnoreMouseEvents() {},
    show: () => { visible = true; },
    showInactive: () => { visible = true; },
    focus() {}, blur() {},
    hide: () => { visible = false; },
    destroy() {},
    loadURL: async () => undefined,
    on, once: on,
  };
  return { window, emit, isVisible: () => visible };
}

/** 바탕화면의 진짜 제어기를, 오버레이와 채팅 창이 하는 대로 부른다. */
function desktopHost() {
  const overlay = fakeWindow();
  const chat = fakeWindow();
  let press = (): void => undefined;
  const controller = createCompanionController({
    platform: "win32",
    store: { load: () => ({ enabled: true }), save() {} },
    initialLocale: "ko",
    initialTheme: "dark",
    initialHomeConnectionId: "home",
    displays: { getPrimaryWorkArea: () => WORK_AREA, subscribe: () => () => undefined },
    createOverlayWindow: () => overlay.window as unknown as CompanionOverlayWindowLike,
    createChatWindow: () => chat.window as unknown as CompanionChatWindowLike,
    hideMainWindow() {},
    showMainWindow() {},
    globalShortcut: { register: (_accelerator, run) => { press = run; return true; }, unregister() {} },
    getBridge: () => ({
      attach: () => () => undefined,
      emit(topic: string) {
        // 오버레이는 단축키를 듣고 제독의 자리를 붙여 돌려준다.
        if (topic === "companion.summonRequested") controller.talk({ event: { type: "summon" }, ...PLACE });
      },
    }) as unknown as ScreenBridge,
  });
  controller.enter();
  overlay.emit("contents:did-finish-load");
  const tell = (event: AdmiralTalkEvent): void => {
    const args = COMPANION_BRIDGE_ACTIONS.talk.validate({ event, ...PLACE });
    if (args === null) throw new Error(`the bridge refused ${event.type}`);
    controller.talk(args);
  };
  return {
    does(event: AdmiralTalkEvent) {
      if (event.type === "summon") press();
      // 떠 있는 창 밖을 누르면 창이 초점을 잃는다.
      else if (event.type === "outside") chat.emit("blur");
      else tell(event);
    },
    talk: () => controller.getChatBootstrapData().talk,
    isShown: chat.isVisible,
    /** 접히는 갑판은 다 내려간 뒤에 창을 돌려준다. 접히는 중이 아니면 아무 일도 없다. */
    deckGone: () => { if (controller.getState().chatPlanning && !controller.getState().chatOpen) controller.setDeck({ rects: [], moving: false, gone: true }); },
    consoleShown: () => controller.setMainWindowVisible(true),
    dispose: () => controller.dispose(),
  };
}

describe("Admiral talk contract on the desktop", () => {
  it.each(ADMIRAL_TALK_CONTRACT)("$name", ({ steps }) => {
    vi.useFakeTimers();
    const host = desktopHost();
    try {
      const seen = steps.map(({ does }) => {
        host.does(does);
        host.deckGone();
        // 제독 곁의 말이 이어받는 동안 비운 창이 잠깐 남는다.
        vi.advanceTimersByTime(300);
        return { does, view: admiralTalkContractView(host.talk()), window: host.isShown() };
      });
      // 콘솔을 열 때는 카드만 비운다. 창까지 숨기면 콘솔 창이 늦게 떠서, 투명한 창은 콘솔이 보일 때까지 남는다.
      expect(seen).toEqual(steps.map(({ does, ...view }) => ({ does, view, window: view.shows !== "away" || does.type === "console" })));
      if (steps.at(-1)?.does.type === "console") {
        host.consoleShown();
        expect(host.isShown()).toBe(false);
      }
    } finally {
      host.dispose();
      vi.useRealTimers();
    }
  });
});
