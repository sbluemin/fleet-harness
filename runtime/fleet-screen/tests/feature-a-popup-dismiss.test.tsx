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
import { createComposerQuotes } from "@fleet-console/protocol/features/execution/client/composer-primitives/quotes";
import {
  bindActiveServerForTest,
  bindScreenSlotsForTest,
  bindTestStorage,
  createFakePageSlot,
  createFakeScreenSlots,
  createFakeServerConnection,
} from "../core/client/src/runtime/fake-slots.js";
import { createServerStore, createServerStoreRegistry } from "../core/client/src/runtime/server-store.js";
import { getServerStorePresence } from "../core/client/src/runtime/server-presence.js";
import { ScreenRuntimeProvider } from "../core/client/src/runtime/screen-context.js";
import { createBrowserPageSurface, usePageAttachmentReceiver } from "../features/browser/client/browser-page-slot.js";
import { attachToCommodoreComposer, CommodoreComposer } from "../features/commodore/client/commodore-inbox-section.js";
import { getT as getCommodoreT } from "../features/commodore/client/i18n/index.js";
import { replaceCommodoreList } from "../features/commodore/client/commodore-list.js";
import { composerT } from "../features/execution/client/composer-primitives/messages.js";
import { ComposerQuoteTray } from "../features/execution/client/composer-primitives/quote-tray.js";
import { ComposerAttachmentTray } from "../features/execution/client/composer-primitives/attachment-surface.js";
import { createComposerAttachments } from "../features/execution/client/composer-primitives/attachment-store.js";
import { GroupComposer } from "../features/execution/client/agent/chat/group/group-composer.js";
import { UnifiedMediaViewerHost } from "../core/client/src/chrome/media-viewer/unified-media-viewer.js";
import { resetUnifiedViewer } from "../core/client/src/chrome/media-viewer/unified-media-viewer-store.js";
import { ChatFileDialog } from "../features/execution/client/agent/chat-file-dialog.js";
import { openResultViewer, resetEvidenceViewer } from "../features/objectives/client/evidence-viewer.js";
import { SidebarEmblemMenu } from "../features/workspace/client/conversation/conversation-dock.js";
import type { GroupTimelineSnapshot } from "../features/execution/shared/conversation/types.js";

vi.mock("../features/workspace/client/command-board/command-board-data.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../features/workspace/client/command-board/command-board-data.js")>();
  return {
    ...actual,
    useCommandBoardData: () => ({
      commodores: [
        {
          id: "comm-1",
          name: "Alpha Commodore",
          running: false,
          theaters: [{ theaterId: "th-1", label: "Main", status: "available" }],
        },
      ],
      sectionBuckets: [{ id: null, name: null, commodores: [{ id: "comm-1", name: "Alpha Commodore", running: false, theaters: [] }] }],
      items: [
        {
          id: "obj-1",
          commodoreId: "comm-1",
          title: "Ship popup layering",
          note: "",
          column: "fresh",
          due: null,
          progress: { done: 0, total: 1 },
          doneAt: null,
          updatedAt: Date.now(),
          hasSession: false,
          needsAttention: false,
          reviewNote: null,
          activityLine: null,
          mongleState: "idle",
          objective: {
            id: "obj-1",
            title: "Ship popup layering",
            brief: "Ensure LIFO Escape and dismissAllLayers",
            missions: [],
            criteria: [],
            members: [],
            decisions: [],
            results: [],
            followups: [],
            done: null,
            awaitingReview: false,
            updatedAt: new Date().toISOString(),
          },
          cluster: null,
        },
      ],
      counts: { fresh: 1, active: 0, review: 0, done: 0, overdue: 0, totalOpen: 1 },
      offMachines: [],
    }),
    useCommandBoardBadgeCounts: () => ({ fresh: 1, active: 0, review: 0, done: 0, overdue: 0, totalOpen: 1 }),
  };
});

import { CommandBoardStage } from "../features/workspace/client/command-board/command-board.js";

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
  resetEvidenceViewer();
  resetUnifiedViewer();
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
  cleanups.push(() => {
    HTMLElement.prototype.scrollIntoView = prevScrollIntoView;
    globalThis.ResizeObserver = prevResizeObserver;
    vi.unstubAllGlobals();
  });

  const testStorage = bindTestStorage();
  cleanups.push(() => testStorage.unbind());

  const fake = createFakeScreenSlots();
  cleanups.push(bindScreenSlotsForTest(fake.slots));

  const fakeConn = createFakeServerConnection({ id: "s1" });
  const store = createServerStore({ connection: fakeConn, screenStorage: testStorage.storage });
  cleanups.push(() => store.dispose());
  cleanups.push(bindActiveServerForTest(store));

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
    store,
    storage: testStorage.storage,
    render,
    mountNode,
    popupHost,
    getController: () => controller!,
  };
}

function pressEscape(target: EventTarget = document) {
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
}

function firePointerDown(target: HTMLElement): Event {
  const win = target.ownerDocument.defaultView ?? window;
  const EventCtor = win.PointerEvent ?? win.MouseEvent;
  const event = new EventCtor("pointerdown", { bubbles: true, cancelable: true });
  act(() => { target.dispatchEvent(event); });
  return event;
}

function ExternalModal({ open, onClose }: { readonly open: boolean; readonly onClose: () => void }) {
  const layerId = usePopupLayerId();
  const ref = useRef<HTMLDivElement | null>(null);
  usePopupDismiss({
    open,
    layerId,
    surfaceRef: ref,
    outsidePolicy: "topmost",
    onDismiss: () => onClose(),
  });
  return (
    <PopupPortal open={open} layerId={layerId} mode="modal" blocking>
      <div ref={ref} role="dialog" aria-modal="true" data-test-ext-modal="" tabIndex={-1}>
        <button type="button">Ext</button>
      </div>
    </PopupPortal>
  );
}

describe("feature-a usePopupDismiss layer registration (LIFO Escape + dismissAllLayers)", () => {
  it("opens chat files above the calling modal, returns focus on Escape and releases evidence on dismissAllLayers", () => {
    const host = setupHost();
    const dismiss = vi.fn();
    function Harness({ preview }: { preview: boolean }) {
      const [open, setOpen] = useState(true);
      return <>
        <ExternalModal open={open} onClose={() => setOpen(false)} />
        <UnifiedMediaViewerHost />
        {preview && <ChatFileDialog feedback={{ path: "source.ts", line: 2, column: 2, content: { kind: "text", text: "first\n<script>" } }} language="en" dismiss={dismiss} />}
      </>;
    }
    host.render(<Harness preview={false} />);
    const opener = host.popupHost.querySelector<HTMLButtonElement>("[data-test-ext-modal] button")!;
    opener.focus();
    host.render(<Harness preview />);
    const viewer = host.popupHost.querySelector<HTMLElement>(".media-viewer")!;
    expect(document.activeElement).toBe(viewer);
    expect(viewer.querySelector("pre mark")?.textContent).toBe("<script>");
    expect(viewer.querySelector("script, nav")).toBeNull();
    pressEscape(viewer);
    expect(host.popupHost.querySelector(".media-viewer")).toBeNull();
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(opener);
    host.render(<Harness preview={false} />);
    pressEscape();
    expect(host.popupHost.querySelector("[data-test-ext-modal]")).toBeNull();
    act(() => { openResultViewer("obj-1", "res-1"); });
    expect(host.popupHost.querySelector(".media-viewer")).not.toBeNull();
    act(() => { host.getController().dismissAllLayers(); });
    expect(host.popupHost.querySelector(".media-viewer")).toBeNull();
  });

  it("QuoteEditor and AttachmentViewer InkMenu obey LIFO Escape without leaking to composer turn-stop, and close on dismissAllLayers", async () => {
    const host = setupHost();
    const quotes = createComposerQuotes();
    quotes.add({
      kind: "comment",
      excerpt: "Sample excerpt",
      note: "",
      source: { label: "a.ts", ref: "a.ts:1" },
    });

    const composerEscapes: number[] = [];

    let setModalOpenRef: ((open: boolean) => void) | null = null;
    function QuoteHarness() {
      const [modalOpen, setModalOpen] = useState(false);
      setModalOpenRef = setModalOpen;
      return (
        <div onKeyDown={(e) => { if (e.key === "Escape") composerEscapes.push(1); }}>
          <ComposerQuoteTray store={quotes} t={composerT("en")} />
          <ExternalModal open={modalOpen} onClose={() => setModalOpen(false)} />
        </div>
      );
    }

    // 1) Single QuoteEditor + 1 Escape closes QuoteEditor only (does NOT trigger composer turn-stop Escape)
    host.render(<QuoteHarness />);
    const openBtn = host.mountNode.querySelector<HTMLButtonElement>(".fc-composer-quote__open")!;
    act(() => { openBtn.click(); });
    expect(host.mountNode.querySelector(".fc-composer-quote-editor")).not.toBeNull();
    pressEscape(host.mountNode.querySelector(".fc-composer-quote-editor__field")!);
    expect(host.mountNode.querySelector(".fc-composer-quote-editor")).toBeNull();
    expect(composerEscapes).toHaveLength(0);

    // 2) Stacked ExternalModal over QuoteEditor -> 1st Escape closes ExternalModal, 2nd closes QuoteEditor
    act(() => { openBtn.click(); });
    expect(host.mountNode.querySelector(".fc-composer-quote-editor")).not.toBeNull();
    act(() => { setModalOpenRef?.(true); });
    expect(host.popupHost.querySelector("[data-test-ext-modal]")).not.toBeNull();
    pressEscape();
    expect(host.popupHost.querySelector("[data-test-ext-modal]")).toBeNull();
    expect(host.mountNode.querySelector(".fc-composer-quote-editor")).not.toBeNull();
    pressEscape();
    expect(host.mountNode.querySelector(".fc-composer-quote-editor")).toBeNull();

    // 3) dismissAllLayers closes QuoteEditor
    act(() => { openBtn.click(); });
    expect(host.mountNode.querySelector(".fc-composer-quote-editor")).not.toBeNull();
    act(() => { host.getController().dismissAllLayers(); });
    expect(host.mountNode.querySelector(".fc-composer-quote-editor")).toBeNull();

    // 4) UnifiedMediaViewer (ComposerAttachmentTray) + InkMenu + edit sync:
    //    LIFO Escape (InkMenu -> edit exit -> viewer close with focus return), unsaved confirm, commit/revert sync,
    //    resetEvidenceViewer isolation, and dismissAllLayers immediate close.
    const prevImage = globalThis.Image;
    class FakeImage {
      naturalWidth = 100;
      naturalHeight = 80;
      width = 100;
      height = 80;
      onload: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => { this.onload?.(); });
      }
    }
    vi.stubGlobal("Image", FakeImage);
    const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ({
      drawImage: vi.fn(),
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      arc: vi.fn(),
      ellipse: vi.fn(),
      fill: vi.fn(),
      fillText: vi.fn(),
      strokeText: vi.fn(),
      measureText: () => ({ width: 20 }),
    } as unknown as CanvasRenderingContext2D));
    const toBlobSpy = vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) => {
      cb(new Blob([new Uint8Array([9, 8, 7])], { type: "image/png" }));
    });
    let blobSeq = 0;
    const createObjectURLSpy = vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:test-att-${++blobSeq}`);
    const revokeObjectURLSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    cleanups.push(() => {
      globalThis.Image = prevImage;
      getContextSpy.mockRestore();
      toBlobSpy.mockRestore();
      createObjectURLSpy.mockRestore();
      revokeObjectURLSpy.mockRestore();
    });

    let uploadSeq = 0;
    const attachments = createComposerAttachments({
      upload: async () => ({ id: `att-${++uploadSeq}` }),
      discard: async () => {},
    });
    cleanups.push(() => attachments.dispose({ remoteDiscard: false }));

    await act(async () => {
      attachments.add([
        new File([new Uint8Array([1, 2, 3])], "shot.png", { type: "image/png" }),
        new File([new Uint8Array([4, 5, 6])], "second.png", { type: "image/png" }),
      ]);
      await Promise.resolve();
      await Promise.resolve();
    });

    host.render(
      <>
        <ComposerAttachmentTray store={attachments} t={composerT("en")} />
        <UnifiedMediaViewerHost language="en" />
      </>,
    );

    const openThumb = host.mountNode.querySelector<HTMLButtonElement>(".fc-composer-attachment__open")!;
    act(() => { openThumb.click(); });
    expect(host.popupHost.querySelector('.media-viewer[data-context="composer-attachment"]')).not.toBeNull();
    // resetEvidenceViewer must not close composer-attachment viewer.
    act(() => { resetEvidenceViewer(); });
    expect(host.popupHost.querySelector('.media-viewer[data-context="composer-attachment"]')).not.toBeNull();

    const editBtn = host.popupHost.querySelector<HTMLButtonElement>(".media-viewer-edit")!;
    expect(editBtn).not.toBeNull();
    await act(async () => {
      editBtn.click();
      await Promise.resolve();
    });
    expect(host.popupHost.querySelector('.media-viewer[data-editing="true"]')).not.toBeNull();
    // Multi-attachment nav and footer are hidden while editing.
    expect(host.popupHost.querySelector(".media-viewer-step")).toBeNull();
    expect(host.popupHost.querySelector(".media-viewer-footer")).toBeNull();

    const colorBtn = host.popupHost.querySelector<HTMLButtonElement>('[aria-label="Color"]')!;
    act(() => { colorBtn.click(); });
    expect(host.popupHost.querySelector(".fc-composer-editor__menu")).not.toBeNull();

    // 1st Escape closes InkMenu only (LIFO)
    pressEscape();
    expect(host.popupHost.querySelector(".fc-composer-editor__menu")).toBeNull();
    expect(host.popupHost.querySelector('.media-viewer[data-editing="true"]')).not.toBeNull();

    // 2nd Escape exits edit mode (clean) while keeping viewer open
    pressEscape();
    expect(host.popupHost.querySelector('.media-viewer[data-editing="true"]')).toBeNull();
    expect(host.popupHost.querySelector(".media-viewer")).not.toBeNull();
    expect(host.popupHost.querySelector(".media-viewer-footer")).not.toBeNull();

    // Re-enter edit, create a dirty text draft, verify Escape cancels text draft first, then commit & revert sync
    await act(async () => {
      host.popupHost.querySelector<HTMLButtonElement>(".media-viewer-edit")!.click();
      await Promise.resolve();
    });
    act(() => {
      host.popupHost.querySelector<HTMLButtonElement>('[aria-label="Text"]')!.click();
    });
    const canvas = host.popupHost.querySelector<HTMLCanvasElement>(".fc-composer-editor__canvas")!;
    act(() => {
      canvas.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }));
    });
    expect(host.popupHost.querySelector(".fc-composer-editor__text")).not.toBeNull();
    // Escape cancels text input without exiting edit mode
    pressEscape();
    expect(host.popupHost.querySelector(".fc-composer-editor__text")).toBeNull();
    expect(host.popupHost.querySelector('.media-viewer[data-editing="true"]')).not.toBeNull();

    // Place a step mark so the edit is dirty, then verify unsaved confirmation + save sync + revert sync
    act(() => {
      host.popupHost.querySelector<HTMLButtonElement>('[aria-label="Shape"]')!.click();
    });
    act(() => {
      const stepOption = [...host.popupHost.querySelectorAll<HTMLButtonElement>(".fc-composer-editor__menu button")]
        .find((button) => button.textContent?.includes("Step"))!;
      stepOption.click();
    });
    act(() => {
      canvas.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, clientX: 25, clientY: 25 }));
    });
    // Escape while dirty opens unsaved confirmation bar
    pressEscape();
    expect(host.popupHost.querySelector(".media-viewer-confirm")).not.toBeNull();
    // Escape again dismisses confirmation bar and keeps editing
    pressEscape();
    expect(host.popupHost.querySelector(".media-viewer-confirm")).toBeNull();
    expect(host.popupHost.querySelector('.media-viewer[data-editing="true"]')).not.toBeNull();

    // Save -> updates viewer image src immediately and exits edit mode
    const beforeSaveSrc = attachments.read().items[0]!.previewUrl;
    await act(async () => {
      host.popupHost.querySelector<HTMLButtonElement>(".fc-composer-editor__tool.is-save")!.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.popupHost.querySelector('.media-viewer[data-editing="true"]')).toBeNull();
    const afterSaveSrc = attachments.read().items[0]!.previewUrl;
    expect(afterSaveSrc).not.toBe(beforeSaveSrc);
    expect(host.popupHost.querySelector<HTMLImageElement>(".media-viewer-image")?.getAttribute("src")).toBe(afterSaveSrc);

    // Re-enter edit and click "Use original" -> reverts immediately and updates viewer
    await act(async () => {
      host.popupHost.querySelector<HTMLButtonElement>(".media-viewer-edit")!.click();
      await Promise.resolve();
    });
    const revertBtn = [...host.popupHost.querySelectorAll<HTMLButtonElement>(".fc-composer-editor__tool.is-text")]
      .find((button) => button.textContent?.includes("Use original"))!;
    expect(revertBtn).not.toBeNull();
    await act(async () => {
      revertBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.popupHost.querySelector('.media-viewer[data-editing="true"]')).toBeNull();
    const afterRevertSrc = attachments.read().items[0]!.previewUrl;
    expect(afterRevertSrc).not.toBe(afterSaveSrc);
    expect(host.popupHost.querySelector<HTMLImageElement>(".media-viewer-image")?.getAttribute("src")).toBe(afterRevertSrc);

    // Re-enter edit + open menu -> dismissAllLayers closes both immediately
    await act(async () => {
      host.popupHost.querySelector<HTMLButtonElement>(".media-viewer-edit")!.click();
      await Promise.resolve();
    });
    act(() => { host.popupHost.querySelector<HTMLButtonElement>('[aria-label="Color"]')!.click(); });
    expect(host.popupHost.querySelector(".fc-composer-editor__menu")).not.toBeNull();
    act(() => { host.getController().dismissAllLayers(); });
    expect(host.popupHost.querySelector(".media-viewer")).toBeNull();

    // Reopen from the composer and verify both choices of the unsaved-edit guard.
    act(() => { openThumb.click(); });
    await act(async () => {
      host.popupHost.querySelector<HTMLButtonElement>(".media-viewer-edit")!.click();
      await Promise.resolve();
    });
    const discardCanvas = host.popupHost.querySelector<HTMLCanvasElement>(".fc-composer-editor__canvas")!;
    act(() => {
      discardCanvas.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, clientX: 30, clientY: 30 }));
    });
    // Escape while dirty opens unsaved confirm bar without unmounting viewer
    pressEscape();
    expect(host.popupHost.querySelector(".media-viewer-confirm")).not.toBeNull();
    expect(host.popupHost.querySelector('.media-viewer[data-editing="true"]')).not.toBeNull();
    // Clicking Keep editing dismisses confirm and preserves edit mode
    act(() => { host.popupHost.querySelector<HTMLButtonElement>(".media-viewer-confirm button.is-primary")!.click(); });
    expect(host.popupHost.querySelector(".media-viewer-confirm")).toBeNull();
    expect(host.popupHost.querySelector('.media-viewer[data-editing="true"]')).not.toBeNull();
    // A second attempt to leave still guards the dirty draft.
    pressEscape();
    expect(host.popupHost.querySelector(".media-viewer-confirm")).not.toBeNull();
    expect(host.popupHost.querySelector('.media-viewer[data-editing="true"]')).not.toBeNull();
    // Discard exits edit mode, then the next Escape closes the viewer
    act(() => { host.popupHost.querySelector<HTMLButtonElement>(".media-viewer-confirm button:not(.is-primary)")!.click(); });
    expect(host.popupHost.querySelector('.media-viewer[data-editing="true"]')).toBeNull();
    expect(host.popupHost.querySelector(".media-viewer")).not.toBeNull();
    pressEscape();
    expect(host.popupHost.querySelector(".media-viewer")).toBeNull();
    expect(document.activeElement).toBe(openThumb);
  });

  it("adds only the captured tab from a draft preview and rechecks the document before inserting", async () => {
    const host = setupHost();
    const pages = createFakePageSlot();
    const surface = createBrowserPageSurface(host.store.id);
    const source = { tabId: "original", spaceId: "commodore:alpha", documentId: "doc-1" };
    const original = { id: source.tabId, spaceId: source.spaceId, documentId: source.documentId, title: "Original", loading: false };
    const other = { ...original, id: "other", title: "Other" };
    const state = { browserId: "global", available: true, tabs: [other, original], activeTabId: other.id };
    vi.spyOn(host.store, "request").mockImplementation(async (path) =>
      path.endsWith("/global/state") ? Response.json(state) : new Response(null, { status: 404 }));
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview");
    const send = vi.fn(async () => undefined);
    function Draft() {
      usePageAttachmentReceiver(pages, surface, (file) => {
        attachToCommodoreComposer("alpha", [file]);
        return true;
      });
      return <CommodoreComposer theaterId="alpha" active t={getCommodoreT("en")}
        onClear={vi.fn()} onFail={vi.fn()} sender={send}
        attachmentPort={{ upload: async () => ({ id: "shot" }), discard: async () => {} }} />;
    }
    host.render(<><Draft /><UnifiedMediaViewerHost language="en" /></>);
    await act(async () => {
      pages.emitAttachment({ surface, kind: "screenshot", source, image: new Blob(["image"], { type: "image/png" }) });
    });
    const preview = () => host.mountNode.querySelector<HTMLButtonElement>(".fc-composer-attachment__open")!.click();
    const add = () => host.popupHost.querySelector<HTMLButtonElement>('.media-viewer-actions button[title="Original"]');
    await act(async () => { preview(); });
    expect(add()).not.toBeNull();
    // A reload has already committed on the server, but the live event has not arrived yet.
    original.documentId = "doc-2";
    await act(async () => { add()!.click(); });
    expect(host.mountNode.querySelector(".fc-inline-ref")).toBeNull();
    expect(add()).toBeNull();
    act(() => { resetUnifiedViewer(); });
    original.documentId = source.documentId;
    await act(async () => { preview(); });
    await act(async () => { add()!.click(); });
    expect(host.mountNode.querySelector(".fc-inline-ref")?.textContent).toBe("Original");
    expect(send).not.toHaveBeenCalled();
    const editor = host.mountNode.querySelector<HTMLElement>('[role="textbox"]')!;
    act(() => {
      editor.append("Please review");
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { preview(); });
    expect(add()).toBeNull();
    act(() => { resetUnifiedViewer(); });
    await act(async () => { host.mountNode.querySelector<HTMLButtonElement>(".fc-composer-send")!.click(); });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      text: expect.stringContaining("Please review"), attachmentIds: ["shot"], references: [{ kind: "tab", id: "original", sourceDocumentId: "doc-1" }],
    }));
  });

  it("GroupComposer plus menu, stop menu, and mention deck obey LIFO Escape and close on dismissAllLayers", () => {
    const host = setupHost();
    const snapshot: GroupTimelineSnapshot = {
      rootObjectiveId: "root-1",
      entries: [],
      participants: [
        { speaker: { kind: "commander", name: "Commander", objectiveId: "root-1" }, activity: "idle" },
        { speaker: { kind: "member", name: "Alice", objectiveId: "m-1" }, activity: "running" },
      ],
      working: [{ kind: "member", name: "Alice", objectiveId: "m-1" }],
      decision: null,
      holds: [],
      preview: null,
      loading: false,
      truncated: false,
      unavailableObjectiveIds: [],
    };
    const actions = {
      send: async () => ({ targets: [] }),
      stopAll: async () => ({ targets: [] }),
      uploadAttachment: async () => ({ id: "a1", name: "a.png", bytes: 1, mediaType: "image/png" }),
      discardAttachment: async () => {},
      attachmentUrl: (id: string) => `/att/${id}`,
    };

    let setModalOpenRef: ((open: boolean) => void) | null = null;
    function ComposerHarness() {
      const [modalOpen, setModalOpen] = useState(false);
      setModalOpenRef = setModalOpen;
      return (
        <>
          <GroupComposer
            rootObjectiveId="root-1"
            snapshot={snapshot}
            actions={actions}
            language="en"
            onStopOne={async () => {}}
          />
          <ExternalModal open={modalOpen} onClose={() => setModalOpen(false)} />
        </>
      );
    }

    host.render(<ComposerHarness />);

    // 1) Plus menu: single Escape closes & restores focus; stacked modal closes modal first then plus menu
    const plusBtn = host.mountNode.querySelector<HTMLButtonElement>(".fc-composer-plus")!;
    act(() => { plusBtn.click(); });
    expect(host.mountNode.querySelector(".group-composer-plus-menu")).not.toBeNull();
    pressEscape();
    expect(host.mountNode.querySelector(".group-composer-plus-menu")).toBeNull();
    expect(document.activeElement).toBe(plusBtn);

    act(() => { plusBtn.click(); });
    act(() => { setModalOpenRef?.(true); });
    expect(host.popupHost.querySelector("[data-test-ext-modal]")).not.toBeNull();
    pressEscape();
    expect(host.popupHost.querySelector("[data-test-ext-modal]")).toBeNull();
    expect(host.mountNode.querySelector(".group-composer-plus-menu")).not.toBeNull();
    pressEscape();
    expect(host.mountNode.querySelector(".group-composer-plus-menu")).toBeNull();

    // 2) Stop menu: single Escape closes; dismissAllLayers closes
    const stopBtn = host.mountNode.querySelector<HTMLButtonElement>(".fc-composer-send.is-stop")!;
    act(() => { stopBtn.click(); });
    expect(host.mountNode.querySelector(".group-composer-pop.is-stop")).not.toBeNull();
    pressEscape();
    expect(host.mountNode.querySelector(".group-composer-pop.is-stop")).toBeNull();
    expect(document.activeElement).toBe(stopBtn);

    act(() => { stopBtn.click(); });
    expect(host.mountNode.querySelector(".group-composer-pop.is-stop")).not.toBeNull();
    act(() => { host.getController().dismissAllLayers(); });
    expect(host.mountNode.querySelector(".group-composer-pop.is-stop")).toBeNull();
  });

  it("resolves peer activity only from the device list's server when the previous console has the same conversation ID", () => {
    const host = setupHost();
    const remote = createFakeServerConnection({ id: "remote", kind: "remote", status: "open" });
    const { slots } = createFakeScreenSlots({ connections: [remote] });
    const servers = createServerStoreRegistry({ connections: slots.connections, screenStorage: host.storage });
    cleanups.push(() => servers.disposeAll());
    const store = servers.get(remote.id)!;
    const peer = {
      commodoreId: "shared", label: "", theaters: [], active: true,
      run: { phase: "idle" as const, totals: { session: 0, costUsd: 0, actions: 0 } },
    };
    // The global active store still points to the previous console during a switch.
    replaceCommodoreList([{ ...peer, alias: "Previous private alias" }], host.store);
    replaceCommodoreList([{ ...peer, alias: "Remote alias" }], store);
    getServerStorePresence(store).attach(remote.events());
    remote.emitEvent("presence:devices", JSON.stringify({
      v: 1, rev: 1, selfId: "d1", devices: [
        { id: "d1", kind: "desktop", name: "Desktop 1", state: "online" },
        { id: "d2", kind: "browser", name: "Browser 1", state: "online" },
      ],
    }));
    const activity = (target: string, seq: number) => remote.emitEvent("presence:activity", JSON.stringify({
      v: 1, deviceId: "d2", seq, target, surface: "flow", mode: "viewing",
    }));
    activity("conv:commander:shared", 1);
    host.render(
      <ScreenRuntimeProvider value={{ slots, servers, storage: host.storage }}>
        <SidebarEmblemMenu />
      </ScreenRuntimeProvider>,
    );
    act(() => host.mountNode.querySelector<HTMLButtonElement>(".sidebar-presence-avatars button")!.click());
    const row = document.querySelector('.sidebar-emblem-presence-row[data-presence-kind="browser"]')!;
    expect(row.textContent).toContain("Remote alias");
    expect(row.textContent).not.toContain("Previous private alias");
    act(() => activity("conv:commander:unknown-id", 2));
    expect(row.textContent).not.toContain("Remote alias");
    expect(row.textContent).not.toContain("unknown-id");
  });

  it("SidebarEmblemMenu menu obeys LIFO Escape with stacked modal and closes on dismissAllLayers", () => {
    const host = setupHost();

    let setModalOpenRef: ((open: boolean) => void) | null = null;
    function DockHarness() {
      const [modalOpen, setModalOpen] = useState(false);
      setModalOpenRef = setModalOpen;
      return (
        <>
          <SidebarEmblemMenu />
          <ExternalModal open={modalOpen} onClose={() => setModalOpen(false)} />
        </>
      );
    }

    host.render(<DockHarness />);
    const avatarBtn = host.mountNode.querySelector<HTMLButtonElement>(".sidebar-emblem")!;
    act(() => { avatarBtn.click(); });
    expect(host.mountNode.querySelector('#sidebar-emblem-menu[role="menu"]')).not.toBeNull();

    // 1) Single Escape closes dock menu & restores focus
    pressEscape();
    expect(host.mountNode.querySelector('#sidebar-emblem-menu[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(avatarBtn);

    // 2) Stacked modal over dock menu: 1st Escape closes modal only, 2nd closes dock menu
    act(() => { avatarBtn.click(); });
    act(() => { setModalOpenRef?.(true); });
    expect(host.popupHost.querySelector("[data-test-ext-modal]")).not.toBeNull();
    pressEscape();
    expect(host.popupHost.querySelector("[data-test-ext-modal]")).toBeNull();
    expect(host.mountNode.querySelector('#sidebar-emblem-menu[role="menu"]')).not.toBeNull();
    pressEscape();
    expect(host.mountNode.querySelector('#sidebar-emblem-menu[role="menu"]')).toBeNull();

    // 3) dismissAllLayers closes dock menu
    act(() => { avatarBtn.click(); });
    expect(host.mountNode.querySelector('#sidebar-emblem-menu[role="menu"]')).not.toBeNull();
    act(() => { host.getController().dismissAllLayers(); });
    expect(host.mountNode.querySelector('#sidebar-emblem-menu[role="menu"]')).toBeNull();
  });

  it("CommandBoardStage registers card inspector and popovers for LIFO Escape and dismissAllLayers", () => {
    const host = setupHost();

    let setModalOpenRef: ((open: boolean) => void) | null = null;
    function BoardHarness() {
      const [modalOpen, setModalOpen] = useState(false);
      setModalOpenRef = setModalOpen;
      return (
        <>
          <CommandBoardStage navigation={{ openCommodore: () => undefined, openObjective: () => undefined, openArchive: () => undefined }} />
          <ExternalModal open={modalOpen} onClose={() => setModalOpen(false)} />
        </>
      );
    }

    host.render(<BoardHarness />);

    // 1) Filter popover: single Escape closes; dismissAllLayers closes
    const filterBtn = host.mountNode.querySelector<HTMLButtonElement>(".command-board-filter-trigger")!;
    act(() => { filterBtn.click(); });
    expect(host.mountNode.querySelector(".command-board-popover")).not.toBeNull();
    pressEscape();
    expect(host.mountNode.querySelector(".command-board-popover")).toBeNull();

    // 2) Card inspector modal (selectedCardId): drawer collapses on outside pointerdown without intercepting clicks or losing drafts, single Escape closes; stacked modal obeys 2-Escape LIFO; dismissAllLayers closes
    const cardBtn = host.mountNode.querySelector<HTMLElement>(".command-board-card")!;
    act(() => { cardBtn.click(); });
    const composer = host.mountNode.querySelector<HTMLElement>('[data-command-board-sheet] [role="textbox"][contenteditable="true"]')!;
    const drawerToggle = host.mountNode.querySelector<HTMLButtonElement>(".command-board-sheet-footer .command-board-chat-toggle")!;
    act(() => { composer.focus(); });
    expect(drawerToggle.getAttribute("aria-expanded")).toBe("true");
    act(() => {
      composer.textContent = "keep this draft";
      composer.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(composer.textContent).toBe("keep this draft");

    // Clicking inside the sheet (drawer controls, topbar, or composer footer) keeps the drawer open.
    const filterSwitch = host.mountNode.querySelector<HTMLButtonElement>(".command-board-chat-filter")!;
    firePointerDown(filterSwitch);
    act(() => { filterSwitch.click(); });
    expect(drawerToggle.getAttribute("aria-expanded")).toBe("true");
    expect(filterSwitch.getAttribute("aria-checked")).toBe("true");
    firePointerDown(composer);
    expect(drawerToggle.getAttribute("aria-expanded")).toBe("true");
    const sheetTopbar = host.mountNode.querySelector<HTMLElement>(".command-board-sheet-topbar")!;
    firePointerDown(sheetTopbar);
    expect(drawerToggle.getAttribute("aria-expanded")).toBe("true");

    // Clicking outside the objective detail sheet collapses the drawer, lets the outside action run without stealing focus, and preserves the draft.
    const outsideEvent = firePointerDown(filterBtn);
    act(() => { filterBtn.focus(); filterBtn.click(); });
    expect(outsideEvent.defaultPrevented).toBe(false);
    expect(drawerToggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(filterBtn);
    expect(host.mountNode.querySelector(".command-board-popover")).not.toBeNull();
    expect(host.mountNode.querySelector("[data-command-board-sheet]")).not.toBeNull();
    expect(composer.textContent).toBe("keep this draft");
    pressEscape();
    expect(host.mountNode.querySelector(".command-board-popover")).toBeNull();

    // Reopening restores the draft, modal popups opened above keep the drawer open on inner clicks, and Escape still collapses the drawer before the detail sheet.
    act(() => { composer.focus(); });
    expect(drawerToggle.getAttribute("aria-expanded")).toBe("true");
    expect(composer.textContent).toBe("keep this draft");
    act(() => { setModalOpenRef?.(true); });
    const extModal = host.popupHost.querySelector<HTMLElement>("[data-test-ext-modal]")!;
    firePointerDown(extModal);
    expect(drawerToggle.getAttribute("aria-expanded")).toBe("true");
    pressEscape();
    expect(host.popupHost.querySelector("[data-test-ext-modal]")).toBeNull();
    expect(drawerToggle.getAttribute("aria-expanded")).toBe("true");
    pressEscape(composer);
    expect(drawerToggle.getAttribute("aria-expanded")).toBe("false");
    expect(composer.textContent).toBe("keep this draft");
    expect(host.mountNode.querySelector("[data-command-board-sheet]")).not.toBeNull();
    pressEscape();
    expect(host.mountNode.querySelector("[data-command-board-sheet]")).toBeNull();

    act(() => { cardBtn.click(); });
    act(() => { setModalOpenRef?.(true); });
    expect(host.popupHost.querySelector("[data-test-ext-modal]")).not.toBeNull();
    pressEscape();
    expect(host.popupHost.querySelector("[data-test-ext-modal]")).toBeNull();
    expect(host.mountNode.querySelector("[data-command-board-sheet]")).not.toBeNull();
    pressEscape();
    expect(host.mountNode.querySelector("[data-command-board-sheet]")).toBeNull();

    act(() => { cardBtn.click(); });
    expect(host.mountNode.querySelector("[data-command-board-sheet]")).not.toBeNull();
    act(() => { host.getController().dismissAllLayers(); });
    expect(host.mountNode.querySelector("[data-command-board-sheet]")).toBeNull();

    // 3) QuickAdd + commodore picker: 1st Escape closes picker only, 2nd closes QuickAdd
    const quickAddTrigger = host.mountNode.querySelector<HTMLButtonElement>(".command-board-quick-add-btn")!;
    act(() => { quickAddTrigger.click(); });
    expect(host.mountNode.querySelector(".command-board-quick-add-box")).not.toBeNull();
    const pickerTrigger = host.mountNode.querySelector<HTMLButtonElement>(".command-board-quick-add-comm")!;
    act(() => { pickerTrigger.click(); });
    expect(host.mountNode.querySelector(".command-board-menu-popover.is-up")).not.toBeNull();

    const quickAddTextarea = host.mountNode.querySelector<HTMLTextAreaElement>(".command-board-textarea")!;
    pressEscape(quickAddTextarea);
    expect(host.mountNode.querySelector(".command-board-menu-popover.is-up")).toBeNull();
    expect(host.mountNode.querySelector(".command-board-quick-add-box")).not.toBeNull();

    pressEscape(quickAddTextarea);
    expect(host.mountNode.querySelector(".command-board-quick-add-box")).toBeNull();
  });
});
