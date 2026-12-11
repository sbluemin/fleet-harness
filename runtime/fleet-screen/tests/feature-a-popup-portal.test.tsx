// @vitest-environment jsdom

import { act, useRef, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PopupLayerProvider,
  PopupPortal,
  usePopupDismiss,
  usePopupLayerId,
  type PopupLayerController,
} from "@fleet-console/ui/popup-layer";
import { bindConsoleAreaElement, bindConsoleAreaPopupRoot } from "@fleet-console/ui/console-area";
import {
  bindActiveServerForTest,
  bindScreenSlotsForTest,
  bindTestStorage,
  createFakeScreenSlots,
  createFakeServerConnection,
} from "../core/client/src/runtime/fake-slots.js";
import { createServerStore } from "../core/client/src/runtime/server-store.js";
import { FeatureRegistryProvider, useFeatureRegistry } from "../core/client/src/integration/feature-registry.js";
import { getState } from "../core/client/src/integration/store.js";
import { GraphPopup } from "../features/objectives/client/graph-popup.js";
import { ConversationStage } from "../features/workspace/client/conversation/conversation-shell.js";
import { closeConversationSurface, openConversationSurface } from "../features/workspace/client/conversation/conversation-surface-store.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let areaNode: HTMLDivElement | null = null;
let mountNode: HTMLDivElement | null = null;
let popupHost: HTMLDivElement | null = null;
let controller: PopupLayerController | null = null;
const cleanups: Array<() => void> = [];

class FakeResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

afterEach(() => {
  act(() => root?.unmount());
  areaNode?.remove();
  root = null;
  areaNode = null;
  mountNode = null;
  popupHost = null;
  controller = null;
  while (cleanups.length > 0) cleanups.pop()?.();
  vi.restoreAllMocks();
});

function setupHost() {
  const prevResizeObserver = globalThis.ResizeObserver;
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  if (typeof globalThis.CSS === "undefined") {
    vi.stubGlobal("CSS", { escape: (value: string) => value.replace(/["\\]/g, "\\$&") });
  }
  const prevScrollIntoView = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  const prevRangeRect = Range.prototype.getBoundingClientRect;
  Range.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, width: 80, height: 16, top: 0, left: 0, right: 80, bottom: 16, toJSON: () => ({}) }) as DOMRect;
  cleanups.push(() => {
    HTMLElement.prototype.scrollIntoView = prevScrollIntoView;
    Range.prototype.getBoundingClientRect = prevRangeRect;
    globalThis.ResizeObserver = prevResizeObserver;
    vi.unstubAllGlobals();
  });

  const testStorage = bindTestStorage();
  cleanups.push(() => testStorage.unbind());

  const fake = createFakeScreenSlots();
  cleanups.push(bindScreenSlotsForTest(fake.slots));

  areaNode = document.createElement("div");
  areaNode.className = "console-area";
  mountNode = document.createElement("div");
  mountNode.className = "console-shell";
  popupHost = document.createElement("div");
  popupHost.className = "console-area-popup-root";
  areaNode.append(mountNode, popupHost);
  document.body.append(areaNode);

  cleanups.push(bindConsoleAreaElement(areaNode));
  cleanups.push(bindConsoleAreaPopupRoot(popupHost));
  fake.popups.root.set(popupHost);

  root = createRoot(mountNode);

  const render = (node: ReactNode) => {
    act(() => {
      root!.render(
        <PopupLayerProvider
          slot={fake.slots.popups}
          screenRoot={mountNode}
          onController={(next) => { controller = next; }}
        >
          {node}
        </PopupLayerProvider>,
      );
    });
  };

  return {
    fake,
    testStorage,
    render,
    areaNode,
    mountNode,
    popupHost,
    getController: () => controller!,
  };
}

function pressEscape() {
  act(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
}

function pointerDown(target: Element) {
  act(() => {
    target.dispatchEvent(new Event("pointerdown", { bubbles: true, cancelable: true }));
  });
}

describe("feature-a PopupPortal migrations (GraphPopup, ConversationProfilePopover)", () => {
  it("GraphPopup portals into Console area popup root, obeys LIFO Escape when stacked over a modal, and closes on dismissAllLayers", () => {
    const host = setupHost();
    const boundary = document.createElement("div");
    const nodeButton = document.createElement("button");
    nodeButton.dataset.graphNode = "m1";
    boundary.append(nodeButton);
    host.mountNode.append(boundary);

    function Harness({ withParentModal }: { readonly withParentModal: boolean }) {
      const [modalOpen, setModalOpen] = useState(withParentModal);
      const [popupOpen, setPopupOpen] = useState(true);
      const modalLayerId = usePopupLayerId();
      const modalRef = useRef<HTMLDivElement | null>(null);
      usePopupDismiss({
        open: modalOpen,
        layerId: modalLayerId,
        surfaceRef: modalRef,
        outsidePolicy: "topmost",
        onDismiss: () => setModalOpen(false),
      });
      const graphPopup = popupOpen ? (
        <GraphPopup
          id="test-graph-popup"
          missionId="m1"
          layout={{}}
          boundary={boundary}
          pinned
          closing={false}
          focus={false}
          hidden={false}
          label="Mission 1"
          onKeep={() => {}}
          onMove={() => {}}
          onLeave={() => {}}
          onPin={() => {}}
          onEscape={() => setPopupOpen(false)}
          onDismiss={() => setPopupOpen(false)}
          onAnchorLeave={() => {}}
        >
          <button type="button">Detail action</button>
        </GraphPopup>
      ) : null;

      if (!withParentModal) return graphPopup;
      return (
        <PopupPortal open={modalOpen} layerId={modalLayerId} mode="modal" blocking>
          <div ref={modalRef} role="dialog" aria-modal="true" data-test-parent-modal="">
            {graphPopup}
          </div>
        </PopupPortal>
      );
    }

    // 1) Standalone: portals into popupHost (not direct document.body child), single Escape closes
    host.render(<Harness withParentModal={false} />);
    const standalone = host.popupHost.querySelector("#test-graph-popup");
    expect(standalone).not.toBeNull();
    expect(document.body.querySelector(":scope > #test-graph-popup")).toBeNull();
    pressEscape();
    expect(host.popupHost.querySelector("#test-graph-popup")).toBeNull();

    // 2) Stacked over modal: 1st Escape closes GraphPopup only, 2nd Escape closes parent modal
    host.render(<Harness key="stacked" withParentModal />);
    expect(host.popupHost.querySelector("[data-test-parent-modal]")).not.toBeNull();
    expect(host.popupHost.querySelector("#test-graph-popup")).not.toBeNull();
    pressEscape();
    expect(host.popupHost.querySelector("#test-graph-popup")).toBeNull();
    expect(host.popupHost.querySelector("[data-test-parent-modal]")).not.toBeNull();
    pressEscape();
    expect(host.popupHost.querySelector("[data-test-parent-modal]")).toBeNull();

    // 3) dismissAllLayers closes both layers together
    host.render(<Harness key="dismiss-all" withParentModal />);
    expect(host.popupHost.querySelector("#test-graph-popup")).not.toBeNull();
    act(() => { host.getController().dismissAllLayers(); });
    expect(host.popupHost.querySelector("#test-graph-popup")).toBeNull();
    expect(host.popupHost.querySelector("[data-test-parent-modal]")).toBeNull();
  });

  it("ConversationProfilePopover portals into Console area popup root, obeys LIFO Escape with AvatarEditor and inline rename, and closes on dismissAllLayers", () => {
    const host = setupHost();
    const fakeConn = createFakeServerConnection({ id: "s1" });
    const store = createServerStore({ connection: fakeConn, screenStorage: host.testStorage.storage });
    cleanups.push(() => store.dispose());
    cleanups.push(bindActiveServerForTest(store));
    cleanups.push(() => closeConversationSurface("test-profile-surface", store));

    const onMemberPress = vi.fn();
    function SurfaceStageHarness() {
      const baseRegistry = useFeatureRegistry();
      const customRegistry = {
        ...baseRegistry,
        conversationSurfaces: [
          ...baseRegistry.conversationSurfaces,
          {
            id: "test-profile-surface",
            title: () => "Test Commodore",
            avatar: () => ({ key: "commodore:test-1", role: "commodore" as const, label: "Test Commodore" }),
            avatarHeader: () => ({
              lead: { key: "commodore:test-1", role: "commodore" as const, label: "Test Commodore", tooltip: "Commander" },
              members: [
                { id: "m-1", name: "Scout", avatarKey: "objective:m-1", state: "idle" as const, onPress: onMemberPress },
              ],
            }),
            rename: () => () => {},
            render: () => <div data-test-surface-body="">body</div>,
          },
        ],
      };
      return (
        <FeatureRegistryProvider value={customRegistry}>
          <ConversationStage
            state={getState()}
            insets={{ top: 0, right: 0, bottom: 0, left: 0 }}
            language="en"
            objectiveRecordKinds={[]}
            onClose={() => {}}
            toolContext={{
              language: "en",
              theme: "dark",
              theaterId: null,
              theaterLabel: "",
              commodoreId: null,
              capabilities: { writable: true, desktop: false, mobile: false, browser: false },
              api: {
                fetch: async () => new Response("{}", { status: 200 }),
                url: (path: string) => path,
              },
            } as unknown as Parameters<typeof ConversationStage>[0]["toolContext"]}
          />
        </FeatureRegistryProvider>
      );
    }

    act(() => {
      openConversationSurface("test-profile-surface", {}, store);
    });
    host.render(<SurfaceStageHarness />);

    const pillButton = host.mountNode.querySelector<HTMLButtonElement>(".conversation-pill-details");
    expect(pillButton).not.toBeNull();

    // Open profile popover
    act(() => { pillButton!.click(); });
    const popover = host.popupHost.querySelector(".conversation-profile-popover");
    expect(popover).not.toBeNull();
    expect(host.mountNode.querySelector(".conversation-profile-popover")).toBeNull();

    // 1) Single Escape closes profile popover and returns focus to pill button
    pressEscape();
    expect(host.popupHost.querySelector(".conversation-profile-popover")).toBeNull();
    expect(document.activeElement).toBe(pillButton);

    // 2) Stacked with AvatarEditor: 1st Escape closes AvatarEditor only, 2nd Escape closes profile popover
    act(() => { pillButton!.click(); });
    const avatarTrigger = host.popupHost.querySelector<HTMLButtonElement>(".avatar-editor-trigger");
    expect(avatarTrigger).not.toBeNull();
    act(() => { avatarTrigger!.click(); });
    expect(host.popupHost.querySelector(".avatar-editor-popover")).not.toBeNull();

    pressEscape();
    expect(host.popupHost.querySelector(".avatar-editor-popover")).toBeNull();
    expect(host.popupHost.querySelector(".conversation-profile-popover")).not.toBeNull();

    pressEscape();
    expect(host.popupHost.querySelector(".conversation-profile-popover")).toBeNull();

    // 3) Stacked with inline rename: 1st Escape cancels rename only, 2nd Escape closes profile popover
    act(() => { pillButton!.click(); });
    const renameBtn = host.popupHost.querySelector<HTMLButtonElement>(".conversation-panel-identity-edit");
    expect(renameBtn).not.toBeNull();
    act(() => { renameBtn!.click(); });
    expect(host.popupHost.querySelector(".conversation-panel-identity-input")).not.toBeNull();

    pressEscape();
    expect(host.popupHost.querySelector(".conversation-panel-identity-input")).toBeNull();
    expect(host.popupHost.querySelector(".conversation-profile-popover")).not.toBeNull();

    pressEscape();
    expect(host.popupHost.querySelector(".conversation-profile-popover")).toBeNull();

    // 4) dismissAllLayers closes nested AvatarEditor + ConversationProfilePopover together
    act(() => { pillButton!.click(); });
    act(() => { host.popupHost.querySelector<HTMLButtonElement>(".avatar-editor-trigger")!.click(); });
    expect(host.popupHost.querySelector(".avatar-editor-popover")).not.toBeNull();
    act(() => { host.getController().dismissAllLayers(); });
    expect(host.popupHost.querySelector(".avatar-editor-popover")).toBeNull();
    expect(host.popupHost.querySelector(".conversation-profile-popover")).toBeNull();

    // 5) Clicking the lead avatar toggles profile popover, and clicking a member avatar dismisses it and runs member action
    const leadAvatarBtn = host.mountNode.querySelector<HTMLButtonElement>(".conversation-avatar-item.is-lead");
    const memberAvatarBtn = host.mountNode.querySelector<HTMLButtonElement>(".conversation-avatar-item.is-member");
    expect(leadAvatarBtn).not.toBeNull();
    expect(memberAvatarBtn).not.toBeNull();
    expect(memberAvatarBtn!.querySelector(".conversation-avatar-tip")?.textContent).toBe("Scout");
    act(() => { leadAvatarBtn!.click(); });
    expect(host.popupHost.querySelector(".conversation-profile-popover")).not.toBeNull();
    act(() => { memberAvatarBtn!.click(); });
    expect(host.popupHost.querySelector(".conversation-profile-popover")).toBeNull();
    expect(onMemberPress).toHaveBeenCalledTimes(1);
  });
});
