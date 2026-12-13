// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { GlobalSettingsState } from "../../../../core/client/src/integration/types.js";
import { bindViewModeLayoutPolicy } from "../../../../core/client/src/integration/view-mode-store.js";
import { bindActiveServerForTest, bindScreenSlotsForTest, bindTestStorage, createFakeScreenSlots, createFakeServerConnection } from "../../../../core/client/src/runtime/fake-slots.js";
import { createServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { hydrateGlobalSettings } from "../../../settings/client/global-settings-store.js";
import type { ConversationSurfaceContext } from "../../../workspace/shared/conversation-surfaces.js";
import type { CommodoreClientDeps } from "../deps.js";
import { installTaskforces } from "./state.js";
import { TaskforceBody, taskforceConversationSurface } from "./taskforce.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: Array<() => void> = [];
let root: Root | null = null;
let mountNode: HTMLDivElement | null = null;

function makeSettings(commodoreChatWidth: GlobalSettingsState["commodoreChatWidth"]): GlobalSettingsState {
  return {
    consolePortMode: "dynamic",
    consoleStaticPort: null,
    seenFeatureTours: [],
    theme: "dark",
    language: "ko",
    sideBarDoubleClickOpen: false,
    lightMotion: false,
    avatarFuzz: 0.5,
    commodoreChatWidth,
    lowerUnfocusedFrameRate: true,
    taskforceBubbleColor: false,
    uiFont: null,
  } as unknown as GlobalSettingsState;
}

function setupHarness(initialWidth: GlobalSettingsState["commodoreChatWidth"] = "full") {
  let settings = makeSettings(initialWidth);
  const testStorage = bindTestStorage();
  cleanups.push(() => testStorage.unbind());

  const conn = createFakeServerConnection({
    id: "srv-tf-width",
    kind: "home",
    status: "open",
    onRequest: (path, init) => {
      if (path === "/api/v1/settings/global" && init?.method === "PUT") {
        const patch = JSON.parse(String(init.body ?? "{}")) as Partial<GlobalSettingsState>;
        settings = { ...settings, ...patch };
        return Response.json({ state: settings });
      }
      if (path === "/api/v1/settings/global") return Response.json(settings);
      return Response.json({});
    },
  });
  const server = createServerStore({ connection: conn, screenStorage: testStorage.storage });
  cleanups.push(() => server.dispose());
  cleanups.push(bindActiveServerForTest(server));
  const fakeSlots = createFakeScreenSlots();
  cleanups.push(bindScreenSlotsForTest(fakeSlots.slots));
  const deps = {
    api: {
      fetch: async () => Response.json({
        taskforce: { id: "tf-1", name: "TF", topic: "", members: [], chain: { count: 0, limit: 5, paused: false } },
        entries: [],
        hasMore: false,
      }),
    },
    consoleEvents: { subscribe: () => () => {} },
  } as unknown as CommodoreClientDeps;
  cleanups.push(installTaskforces(deps));
  cleanups.push(bindViewModeLayoutPolicy("wide"));
  hydrateGlobalSettings(settings);

  mountNode = document.createElement("div");
  document.body.append(mountNode);
  root = createRoot(mountNode);
  return {
    getSettings: () => settings,
  };
}

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  mountNode?.remove();
  mountNode = null;
  while (cleanups.length > 0) cleanups.pop()?.();
});

describe("taskforce chat width", () => {
  it("controls shared commodoreChatWidth from the main Console TF composer only on desktop", async () => {
    const { getSettings } = setupHarness("full");
    const ctx: ConversationSurfaceContext = {
      params: { taskforceId: "tf-1" },
      language: "ko",
      theme: "dark",
      close: () => {},
    };

    await act(async () => {
      root!.render(
        createElement(
          "div",
          null,
          createElement("div", { className: "test-actions" }, taskforceConversationSurface.actions?.(ctx)),
          createElement("div", { className: "test-body" }, taskforceConversationSurface.render(ctx)),
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const conv = mountNode!.querySelector<HTMLElement>(".taskforce-conversation");
    expect(mountNode!.querySelector(".test-actions .commodore-chat-width")).toBeNull();
    const widthBtn = conv!.querySelector<HTMLButtonElement>(".objectives-commodore-composer-actions .commodore-chat-width");
    expect(conv).not.toBeNull();
    expect(conv!.getAttribute("data-chat-width")).toBe("full");
    expect(widthBtn).not.toBeNull();
    expect(widthBtn!.getAttribute("data-width")).toBe("full");
    expect(mountNode!.querySelector(".objectives-commodore-clear-wrap, .objectives-commodore-clear-composer")).toBeNull();

    // 글리프를 누르면 full -> narrow -> full 2단으로 순환하며 기기 설정과 TF 본문 data-chat-width가 함께 바뀐다(adaptive 제거).
    await act(async () => {
      widthBtn!.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(getSettings().commodoreChatWidth).toBe("narrow");
    expect(conv!.getAttribute("data-chat-width")).toBe("narrow");
    expect(widthBtn!.getAttribute("data-width")).toBe("narrow");

    await act(async () => {
      widthBtn!.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(getSettings().commodoreChatWidth).toBe("full");
    expect(conv!.getAttribute("data-chat-width")).toBe("full");
    expect(widthBtn!.getAttribute("data-width")).toBe("full");

    act(() => { cleanups.push(bindViewModeLayoutPolicy("compact")); });
    expect(mountNode!.querySelector(".fc-composer-capsule")).not.toBeNull();
    expect(mountNode!.querySelector(".commodore-chat-width")).toBeNull();
  });

  it("omits data-chat-width when TaskforceBody is rendered directly (e.g. The World drawer or mobile)", async () => {
    setupHarness("narrow");

    await act(async () => {
      root!.render(createElement(TaskforceBody, { id: "tf-1", language: "ko" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const conv = mountNode!.querySelector<HTMLElement>(".taskforce-conversation");
    expect(conv).not.toBeNull();
    expect(conv!.hasAttribute("data-chat-width")).toBe(false);
    expect(conv!.querySelector(".fc-composer-capsule")).not.toBeNull();
    expect(conv!.querySelector(".commodore-chat-width")).toBeNull();
  });
});
