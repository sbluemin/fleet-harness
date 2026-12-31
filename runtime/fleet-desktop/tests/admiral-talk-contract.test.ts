import { describe, expect, it, vi } from "vitest";
import type { AdmiralTalkEvent } from "@fleet-console/protocol/features/admiral/shared/admiral-talk";
import { ADMIRAL_TALK_CONTRACT, admiralTalkContractView } from "@fleet-console/protocol/features/admiral/shared/admiral-talk-contract";
import type { CompanionBounds } from "@fleet-console/protocol/features/companion/shared/companion-chat-placement";

import { COMPANION_BRIDGE_ACTIONS } from "../bridge/companion.js";
import {
  createCompanionController,
  type CompanionScreenLike,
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
    isMaximized: () => false,
    isFullScreen: () => false,
    getBounds: () => bounds,
    getContentBounds: () => bounds,
    getNormalBounds: () => bounds,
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
  const consoleWindow = fakeWindow();
  const panel = fakeWindow();
  let chat = consoleWindow;
  const screen = {
    webContents: consoleWindow.window.webContents,
    console: consoleWindow.window,
    panel: panel.window,
    host: (where: "console" | "panel") => { chat = where === "panel" ? panel : consoleWindow; },
  };
  let press = (): void => undefined;
  const controller = createCompanionController({
    platform: "win32",
    store: { load: () => ({ enabled: true }), save() {} },
    initialLocale: "ko",
    initialTheme: "dark",
    initialHomeConnectionId: "home",
    initialMainWindowVisible: false,
    displays: { getPrimaryWorkArea: () => WORK_AREA, subscribe: () => () => undefined },
    createOverlayWindow: () => overlay.window as unknown as CompanionOverlayWindowLike,
    getScreen: () => screen as unknown as CompanionScreenLike,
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
  /** 바탕화면의 「채팅」과 두 번째 단축키는 콘솔 대신 두 칸을 편다. 콘솔에 선 채팅의 규칙은 「콘솔」로 연 채팅에서 본다. */
  const inConsole = (event: AdmiralTalkEvent): AdmiralTalkEvent => {
    const { form } = controller.getChatTarget().talk;
    if (event.type === "toggle-chat") return { type: form === "chat" ? "close" : "console" };
    return event.type === "summon" && form === "quick" ? { type: "console" } : event;
  };
  return {
    does(asked: AdmiralTalkEvent) {
      const event = inConsole(asked);
      if (event.type === "summon") press();
      // 떠 있는 창 밖을 누르면 창이 초점을 잃는다.
      else if (event.type === "outside") chat.emit("blur");
      else tell(event);
    },
    talk: () => controller.getChatTarget().talk,
    isShown: () => chat.isVisible(),
    /** 접히는 갑판은 다 내려간 뒤에 창을 돌려준다. 접히는 중이 아니면 아무 일도 없다. */
    deckGone: () => { if (!controller.getState().chatOpen) controller.setDeck({ rects: [], moving: false, gone: true }); },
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
        vi.advanceTimersByTime(400);
        return { does, view: admiralTalkContractView(host.talk()), window: host.isShown() };
      });
      // 데스크톱의 콘솔은 같은 채팅 카드에서 열린다.
      expect(seen).toEqual(steps.map(({ does, ...view }) => does.type === "console"
        ? { does, view: { shows: "chat" }, window: true }
        : { does, view, window: view.shows !== "away" }));
    } finally {
      host.dispose();
      vi.useRealTimers();
    }
  });
});
