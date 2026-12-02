// @vitest-environment jsdom
import { act, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  PopupLayerProvider,
  PopupPortal,
  createInlinePopupLayerSlot,
  createPopupLayerController,
  setPopupLayerFallbackWarning,
  usePopupDismiss,
  usePopupFocus,
  usePopupLayer,
  usePopupLayerId,
} from "@fleet-console/ui/popup-layer";
import { ConfirmDialog, useSelect } from "@fleet-console/ui/react";

import {
  getOverlayDocuments,
  hasForeignBlockingModal,
  hasOpenBlockingModal,
  installModalOpenMarker,
} from "../core/client/src/integration/modal-open-marker.js";
import { ScreenPopupLayerProvider } from "../core/client/src/integration/screen-popup-layer.js";
import { createFakeScreenSlots } from "../core/client/src/runtime/fake-slots.js";
import { createLayoutPolicyStore } from "../core/client/src/runtime/layout-policy.js";
import { ScreenRuntimeProvider, type ScreenRuntimeValue } from "../core/client/src/runtime/screen-context.js";
import { createScreenStorage } from "../core/client/src/runtime/screen-storage.js";
import { createServerStoreRegistry } from "../core/client/src/runtime/server-store.js";
import { bindTransitionalStorage } from "../core/client/src/runtime/transitional/index.js";
import { connectQuotaSummaryApi } from "../features/quota/client/summary-store.js";
import { connectQuotaToolbarSetting } from "../features/quota/client/toolbar-setting.js";
import { QuotaSignInHost } from "../features/quota/client/sign-in-host.js";
import { QUOTA_PANEL_OPEN_EVENT, QuotaToolbarSummary } from "../features/quota/client/toolbar-summary.js";
import { SortMenu } from "../features/workspace/client/commander-tab/commander-list.js";
import { CommodoreSectionMoveMenu, SectionMenu } from "../features/workspace/client/sidebar/commodore-sidebar-sections.js";
import { GroupContextMenu, ObjectiveScheduleMenu } from "../features/workspace/client/sidebar/group-context-menu.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface MountedHarness {
  readonly screenContainer: HTMLDivElement;
  readonly unmount: () => void;
  readonly render: (node: React.ReactNode) => void;
}

const cleanups: Array<() => void> = [];

function mountIntoBody(node: React.ReactNode): MountedHarness {
  const screenContainer = document.createElement("div");
  document.body.appendChild(screenContainer);
  const root: Root = createRoot(screenContainer);
  act(() => { root.render(node); });
  const unmount = () => {
    act(() => { root.unmount(); });
    screenContainer.remove();
  };
  cleanups.push(unmount);
  return {
    screenContainer,
    unmount,
    render: (next) => { act(() => { root.render(next); }); },
  };
}

function createCrossDocumentPopupRoot(): {
  readonly iframe: HTMLIFrameElement;
  readonly popupDoc: Document;
  readonly popupRoot: HTMLDivElement;
} {
  const iframe = document.createElement("iframe");
  document.body.appendChild(iframe);
  const popupDoc = iframe.contentDocument;
  if (!popupDoc) throw new Error("iframe.contentDocument unavailable in jsdom");
  const popupRoot = popupDoc.createElement("div");
  popupRoot.id = "fleet-popup-root";
  popupRoot.style.pointerEvents = "none";
  popupDoc.body.appendChild(popupRoot);
  cleanups.push(() => { iframe.remove(); });
  return { iframe, popupDoc, popupRoot };
}

function createScreenRuntime(initialPopupRoot: HTMLElement | null) {
  const fake = createFakeScreenSlots({ popupRoot: initialPopupRoot });
  const storage = createScreenStorage({ backend: fake.storage });
  const servers = createServerStoreRegistry({ connections: fake.slots.connections, screenStorage: storage });
  const layout = createLayoutPolicyStore(fake.slots.shell.layout);
  const runtime: ScreenRuntimeValue = { slots: fake.slots, storage, servers, layout };
  cleanups.push(() => {
    layout.dispose();
    servers.disposeAll();
    storage.dispose();
  });
  return { fake, runtime };
}

function fireKey(target: Document | HTMLElement, key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const win = ("defaultView" in target ? target.defaultView : target.ownerDocument?.defaultView) ?? window;
  const event = new win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  act(() => { target.dispatchEvent(event); });
  return event;
}

function firePointerDown(target: HTMLElement): void {
  const win = target.ownerDocument.defaultView ?? window;
  const EventCtor = win.PointerEvent ?? win.MouseEvent;
  const event = new EventCtor("pointerdown", { bubbles: true, cancelable: true });
  act(() => { target.dispatchEvent(event); });
}

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
  setPopupLayerFallbackWarning(false);
  vi.restoreAllMocks();
  document.documentElement.removeAttribute("data-modal-open");
  document.body.innerHTML = "";
});

describe("PopupLayer contract 6.3 (hold / show / cross-document)", () => {
  it("renders nothing and acquires neither hold nor show while root or slot is null", () => {
    const { fake, runtime } = createScreenRuntime(null);
    const popupRoot = document.createElement("div");
    document.body.appendChild(popupRoot);
    cleanups.push(() => popupRoot.remove());

    mountIntoBody(
      <ScreenRuntimeProvider value={runtime}>
        <ScreenPopupLayerProvider target="layer" screenRoot={document.body}>
          <PopupPortal open mode="modal">
            <div data-testid="modal-box">menu</div>
          </PopupPortal>
          <PopupPortal open mode="passive" interactive>
            <div data-testid="toast-box">toast</div>
          </PopupPortal>
        </ScreenPopupLayerProvider>
      </ScreenRuntimeProvider>,
    );

    expect(document.querySelector("[data-testid='modal-box']")).toBeNull();
    expect(document.querySelector("[data-testid='toast-box']")).toBeNull();
    expect(fake.popups.getHoldCount()).toBe(0);
    expect(fake.popups.getShowCount()).toBe(0);

    act(() => { fake.popups.root.set(popupRoot); });

    expect(popupRoot.querySelector("[data-testid='modal-box']")).not.toBeNull();
    expect(popupRoot.querySelector("[data-testid='toast-box']")).not.toBeNull();
    expect(fake.popups.getHoldCount()).toBe(1);
    expect(fake.popups.getShowCount()).toBe(1);

    act(() => { fake.popups.root.set(null); });
    expect(fake.popups.getHoldCount()).toBe(0);
    expect(fake.popups.getShowCount()).toBe(0);

    // Explicit slot={null} inside PopupLayerProvider also obeys strict null rule.
    mountIntoBody(
      <PopupLayerProvider slot={null}>
        <PopupPortal open mode="modal">
          <div data-testid="null-slot-box">hidden</div>
        </PopupPortal>
      </PopupLayerProvider>,
    );
    expect(document.querySelector("[data-testid='null-slot-box']")).toBeNull();
  });

  it("separates hold vs show, sets pointer-events boundaries, and never escalates hold on pointer click", () => {
    const { popupRoot } = createCrossDocumentPopupRoot();
    const { fake, runtime } = createScreenRuntime(popupRoot);
    const onUndo = vi.fn();

    mountIntoBody(
      <ScreenRuntimeProvider value={runtime}>
        <ScreenPopupLayerProvider target="layer" screenRoot={document.body}>
          <PopupPortal open mode="passive">
            <span data-testid="tooltip">tip</span>
          </PopupPortal>
          <PopupPortal open mode="passive" interactive>
            <div className="app-toast">
              <button type="button" data-testid="undo-btn" onClick={onUndo}>되돌리기</button>
            </div>
          </PopupPortal>
        </ScreenPopupLayerProvider>
      </ScreenRuntimeProvider>,
    );

    expect(fake.popups.getHoldCount()).toBe(0);
    expect(fake.popups.getShowCount()).toBe(2);

    const slots = popupRoot.querySelectorAll<HTMLElement>(".fc-popup-slot");
    expect(slots).toHaveLength(2);
    expect(slots[0]?.style.pointerEvents).toBe("none");
    expect(slots[1]?.style.pointerEvents).toBe("auto");

    // Pointer click on a `show()` button runs the action without escalating to `hold()`.
    const undoBtn = popupRoot.querySelector<HTMLButtonElement>("[data-testid='undo-btn']");
    expect(undoBtn).not.toBeNull();
    act(() => { undoBtn?.click(); });
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(fake.popups.getHoldCount()).toBe(0);
    expect(fake.popups.getShowCount()).toBe(2);
  });

  it("elevates show -> hold when keyboard enters a cross-document toast via Tab bridge, and drops back on Escape or execution", () => {
    const { popupDoc, popupRoot } = createCrossDocumentPopupRoot();
    const { fake, runtime } = createScreenRuntime(popupRoot);

    function UndoScenario() {
      const [toastOpen, setToastOpen] = useState(true);
      const [undone, setUndone] = useState(false);
      return (
        <ScreenRuntimeProvider value={runtime}>
          <ScreenPopupLayerProvider target="layer" screenRoot={document.body}>
            <button type="button" data-testid="screen-btn">목록 항목</button>
            {undone ? <span data-testid="undone-marker">복원됨</span> : null}
            <PopupPortal open={toastOpen} mode="passive" interactive>
              <div className="app-toast" role="status">
                <button
                  type="button"
                  data-testid="undo-btn"
                  onClick={() => {
                    setUndone(true);
                    setToastOpen(false);
                  }}
                >
                  되돌리기
                </button>
                <button type="button" data-testid="dismiss-btn" onClick={() => setToastOpen(false)}>닫기</button>
              </div>
            </PopupPortal>
          </ScreenPopupLayerProvider>
        </ScreenRuntimeProvider>
      );
    }

    const harness = mountIntoBody(<UndoScenario />);
    const screenBtn = harness.screenContainer.querySelector<HTMLButtonElement>("[data-testid='screen-btn']")!;
    const bridge = harness.screenContainer.querySelector<HTMLElement>("[data-popup-passive-bridge]");
    expect(bridge).not.toBeNull();

    // Before keyboard entry: show=1, hold=0.
    screenBtn.focus();
    expect(fake.popups.getShowCount()).toBe(1);
    expect(fake.popups.getHoldCount()).toBe(0);

    // Tab into bridge from screenBtn → elevates show→hold and focuses toast's first button in popupDoc.
    act(() => {
      bridge!.dispatchEvent(new window.FocusEvent("focusin", { bubbles: true, relatedTarget: screenBtn }));
      bridge!.dispatchEvent(new window.FocusEvent("focus", { bubbles: false, relatedTarget: screenBtn }));
    });
    const undoBtn = popupRoot.querySelector<HTMLButtonElement>("[data-testid='undo-btn']")!;
    expect(fake.popups.getShowCount()).toBe(1);
    expect(fake.popups.getHoldCount()).toBe(1);
    expect(popupDoc.activeElement).toBe(undoBtn);

    // Escape drops temporary hold back to 0 (toast remains shown) and restores focus to screenBtn.
    fireKey(popupDoc, "Escape");
    expect(fake.popups.getShowCount()).toBe(1);
    expect(fake.popups.getHoldCount()).toBe(0);
    expect(document.activeElement).toBe(screenBtn);

    // Re-enter via bridge and activate "되돌리기": toast closes, hold/show both drop to 0, focus returns.
    act(() => {
      bridge!.dispatchEvent(new window.FocusEvent("focusin", { bubbles: true, relatedTarget: screenBtn }));
      bridge!.dispatchEvent(new window.FocusEvent("focus", { bubbles: false, relatedTarget: screenBtn }));
    });
    expect(fake.popups.getHoldCount()).toBe(1);
    act(() => { undoBtn.click(); });
    expect(harness.screenContainer.querySelector("[data-testid='undone-marker']")).not.toBeNull();
    expect(fake.popups.getShowCount()).toBe(0);
    expect(fake.popups.getHoldCount()).toBe(0);
    expect(document.activeElement).toBe(screenBtn);
  });

  it("hands off approval peek (show) to approval list (hold) via keyboard without dropping hold", () => {
    const { popupDoc, popupRoot } = createCrossDocumentPopupRoot();
    const { fake, runtime } = createScreenRuntime(popupRoot);
    const holdHistory: number[] = [];

    const trackedSlot = {
      root: fake.slots.popups.root,
      show: () => fake.slots.popups.show(),
      hold: () => {
        const release = fake.slots.popups.hold();
        holdHistory.push(fake.popups.getHoldCount());
        return () => {
          release();
          holdHistory.push(fake.popups.getHoldCount());
        };
      },
    };

    function ApprovalDialog({ onClose, onApprove }: { readonly onClose: () => void; readonly onApprove: () => void }) {
      const layerId = usePopupLayerId();
      const panelRef = useRef<HTMLDivElement>(null);
      usePopupDismiss({ open: true, layerId, surfaceRef: panelRef, dismissOnOutsidePointer: false, onDismiss: onClose });
      usePopupFocus({ open: true, layerId, containerRef: panelRef, autoFocus: true, restoreFocus: true });
      return (
        <PopupPortal open layerId={layerId} mode="modal">
          <div ref={panelRef} role="dialog" tabIndex={-1}>
            <button type="button" data-testid="approve-btn" onClick={onApprove}>허용</button>
          </div>
        </PopupPortal>
      );
    }

    function ApprovalScenario() {
      const [peekOpen, setPeekOpen] = useState(true);
      const [listOpen, setListOpen] = useState(false);
      const [approved, setApproved] = useState(false);
      return (
        <PopupLayerProvider slot={trackedSlot} screenRoot={document.body}>
          <button type="button" data-testid="screen-anchor">화면 버튼</button>
          {approved ? <span data-testid="approved-ok">승인됨</span> : null}
          <PopupPortal open={peekOpen && !listOpen} mode="passive" interactive>
            <div className="approval-peek">
              <button type="button" data-testid="peek-open" onClick={() => { setPeekOpen(false); setListOpen(true); }}>열기</button>
            </div>
          </PopupPortal>
          {listOpen ? (
            <ApprovalDialog
              onClose={() => setListOpen(false)}
              onApprove={() => { setApproved(true); setListOpen(false); }}
            />
          ) : null}
        </PopupLayerProvider>
      );
    }

    const harness = mountIntoBody(<ApprovalScenario />);
    const anchor = harness.screenContainer.querySelector<HTMLButtonElement>("[data-testid='screen-anchor']")!;
    const bridge = harness.screenContainer.querySelector<HTMLElement>("[data-popup-passive-bridge]")!;
    anchor.focus();

    // Enter peek via Tab bridge → hold=1.
    act(() => {
      bridge.dispatchEvent(new window.FocusEvent("focusin", { bubbles: true, relatedTarget: anchor }));
      bridge.dispatchEvent(new window.FocusEvent("focus", { bubbles: false, relatedTarget: anchor }));
    });
    const peekOpenBtn = popupRoot.querySelector<HTMLButtonElement>("[data-testid='peek-open']")!;
    expect(popupDoc.activeElement).toBe(peekOpenBtn);
    expect(fake.popups.getHoldCount()).toBe(1);

    // Activate "열기" → opens ApprovalList (`mode="modal"`), focusing "허용".
    act(() => { peekOpenBtn.click(); });
    const approveBtn = popupRoot.querySelector<HTMLButtonElement>("[data-testid='approve-btn']")!;
    expect(popupDoc.activeElement).toBe(approveBtn);
    expect(fake.popups.getHoldCount()).toBe(1);

    // Approve with keyboard/click → closes dialog, hold drops to 0.
    act(() => { approveBtn.click(); });
    expect(harness.screenContainer.querySelector("[data-testid='approved-ok']")).not.toBeNull();
    expect(fake.popups.getHoldCount()).toBe(0);
    expect(fake.popups.getShowCount()).toBe(0);
    expect(holdHistory.some((n) => n >= 1)).toBe(true);
    void runtime;
  });

  it("omits PassivePopupTabBridge on same-document (web) slot to preserve native Tab order", () => {
    const sameDocRoot = document.createElement("div");
    document.body.appendChild(sameDocRoot);
    cleanups.push(() => sameDocRoot.remove());
    const slot = createInlinePopupLayerSlot(sameDocRoot);

    const harness = mountIntoBody(
      <PopupLayerProvider slot={slot} screenRoot={document.body}>
        <button type="button">본문</button>
        <PopupPortal open mode="passive" interactive>
          <button type="button">되돌리기</button>
        </PopupPortal>
      </PopupLayerProvider>,
    );

    expect(harness.screenContainer.querySelector("[data-popup-passive-bridge]")).toBeNull();
  });

  it("enforces descendant containment, LIFO Escape, topmost scrim dismiss, and nested focus restore across documents", () => {
    const { popupDoc, popupRoot } = createCrossDocumentPopupRoot();
    const { fake, runtime } = createScreenRuntime(popupRoot);

    function NestedDialogWithSelectInner() {
      const [dialogOpen, setDialogOpen] = useState(false);
      const [selectOpen, setSelectOpen] = useState(false);
      const openerRef = useRef<HTMLButtonElement>(null);
      const dialogRef = useRef<HTMLDivElement>(null);
      const selectTriggerRef = useRef<HTMLButtonElement>(null);
      const selectListRef = useRef<HTMLUListElement>(null);
      const dialogLayerId = usePopupLayerId();
      const selectLayerId = usePopupLayerId();

      usePopupDismiss({
        open: dialogOpen,
        layerId: dialogLayerId,
        surfaceRef: dialogRef,
        outsidePolicy: "topmost",
        onDismiss: () => setDialogOpen(false),
      });
      usePopupFocus({
        open: dialogOpen,
        layerId: dialogLayerId,
        containerRef: dialogRef,
        initialFocusRef: selectTriggerRef,
        trapTab: true,
        restoreFocus: true,
      });

      return (
        <>
          <button ref={openerRef} type="button" data-testid="opener" onClick={() => setDialogOpen(true)}>열기</button>
          <PopupPortal open={dialogOpen} layerId={dialogLayerId} mode="modal" blocking>
            <div className="dialog-scrim" data-testid="dialog-scrim">
              <div ref={dialogRef} role="dialog" aria-modal="true" tabIndex={-1}>
                <button ref={selectTriggerRef} type="button" data-testid="select-trigger" onClick={() => setSelectOpen(true)}>선택</button>
                <PopupPortal open={selectOpen} layerId={selectLayerId} mode="modal">
                  <SelectInner
                    layerId={selectLayerId}
                    listRef={selectListRef}
                    triggerRef={selectTriggerRef}
                    onClose={() => setSelectOpen(false)}
                  />
                </PopupPortal>
              </div>
            </div>
          </PopupPortal>
        </>
      );
    }

    function NestedDialogWithSelect() {
      return (
        <ScreenRuntimeProvider value={runtime}>
          <ScreenPopupLayerProvider target="layer" screenRoot={document.body}>
            <NestedDialogWithSelectInner />
          </ScreenPopupLayerProvider>
        </ScreenRuntimeProvider>
      );
    }

    function SelectInner({
      layerId,
      listRef,
      triggerRef,
      onClose,
    }: {
      readonly layerId: string;
      readonly listRef: React.RefObject<HTMLUListElement | null>;
      readonly triggerRef: React.RefObject<HTMLButtonElement | null>;
      readonly onClose: () => void;
    }) {
      usePopupDismiss({
        open: true,
        layerId,
        surfaceRef: listRef,
        anchorRefs: [triggerRef],
        outsidePolicy: "topmost",
        onDismiss: onClose,
      });
      usePopupFocus({
        open: true,
        layerId,
        containerRef: listRef,
        autoFocus: true,
        restoreFocus: true,
      });
      return (
        <ul ref={listRef} role="listbox" tabIndex={-1}>
          <li><button type="button" data-testid="option-1">옵션 1</button></li>
        </ul>
      );
    }

    const harness = mountIntoBody(<NestedDialogWithSelect />);
    const opener = harness.screenContainer.querySelector<HTMLButtonElement>("[data-testid='opener']")!;
    opener.focus();

    // Open dialog → hold=1, <html data-modal-open> set on screenDoc, focus on selectTrigger in popupDoc.
    act(() => { opener.click(); });
    expect(fake.popups.getHoldCount()).toBe(1);
    expect(document.documentElement.hasAttribute("data-modal-open")).toBe(true);
    const selectTrigger = popupRoot.querySelector<HTMLButtonElement>("[data-testid='select-trigger']")!;
    expect(popupDoc.activeElement).toBe(selectTrigger);

    // Open child select → hold=2, focus on option-1.
    act(() => { selectTrigger.click(); });
    expect(fake.popups.getHoldCount()).toBe(2);
    const option1 = popupRoot.querySelector<HTMLButtonElement>("[data-testid='option-1']")!;
    expect(popupDoc.activeElement).toBe(option1);

    // Clicking inside child select does NOT close parent dialog (PopupScopeContext descendant containment).
    firePointerDown(option1);
    expect(popupRoot.querySelector("[data-testid='dialog-scrim']")).not.toBeNull();
    expect(popupRoot.querySelector("[data-testid='option-1']")).not.toBeNull();

    // Clicking scrim outside select closes ONLY select (`outsidePolicy: "topmost"`), keeping dialog open.
    const scrim = popupRoot.querySelector<HTMLElement>("[data-testid='dialog-scrim']")!;
    firePointerDown(scrim);
    expect(popupRoot.querySelector("[data-testid='option-1']")).toBeNull();
    expect(popupRoot.querySelector("[data-testid='dialog-scrim']")).not.toBeNull();
    expect(fake.popups.getHoldCount()).toBe(1);

    // Re-open select and press Escape: 1st Escape closes select and restores focus to selectTrigger in popupDoc.
    selectTrigger.focus();
    act(() => { selectTrigger.click(); });
    expect(fake.popups.getHoldCount()).toBe(2);
    fireKey(popupDoc, "Escape");
    expect(popupRoot.querySelector("[data-testid='option-1']")).toBeNull();
    expect(popupRoot.querySelector("[data-testid='dialog-scrim']")).not.toBeNull();
    expect(popupDoc.activeElement).toBe(selectTrigger);

    // 2nd Escape closes dialog, clears <html data-modal-open>, restores focus to screenDoc opener.
    fireKey(popupDoc, "Escape");
    expect(popupRoot.querySelector("[data-testid='dialog-scrim']")).toBeNull();
    expect(fake.popups.getHoldCount()).toBe(0);
    expect(document.documentElement.hasAttribute("data-modal-open")).toBe(false);
    expect(document.activeElement).toBe(opener);
  });

  it("integrates ConfirmDialog with ScreenPopupLayerProvider and modal-open-marker across documents", () => {
    const { popupDoc, popupRoot } = createCrossDocumentPopupRoot();
    const { fake, runtime } = createScreenRuntime(popupRoot);
    const uninstallMarker = installModalOpenMarker(document);
    cleanups.push(uninstallMarker);

    const onCancel = vi.fn();
    const onConfirm = vi.fn();

    function ConfirmHarness({ open, busy }: { readonly open: boolean; readonly busy: boolean }) {
      return (
        <ScreenRuntimeProvider value={runtime}>
          <ScreenPopupLayerProvider target="layer" screenRoot={document.body}>
            <button type="button" data-testid="delete-trigger">삭제</button>
            {open ? (
              <ConfirmDialog
                question="정말 삭제할까요?"
                cancelLabel="취소"
                confirmLabel="삭제"
                danger
                busy={busy}
                onCancel={onCancel}
                onConfirm={onConfirm}
              />
            ) : null}
          </ScreenPopupLayerProvider>
        </ScreenRuntimeProvider>
      );
    }

    const harness = mountIntoBody(<ConfirmHarness open={false} busy={false} />);
    const trigger = harness.screenContainer.querySelector<HTMLButtonElement>("[data-testid='delete-trigger']")!;
    trigger.focus();

    harness.render(<ConfirmHarness open busy />);
    expect(fake.popups.getHoldCount()).toBe(1);
    expect(document.documentElement.hasAttribute("data-modal-open")).toBe(true);
    expect(hasOpenBlockingModal(document)).toBe(true);
    expect(hasForeignBlockingModal(document, ".other-modal")).toBe(true);
    expect(getOverlayDocuments(document)).toEqual([document, popupDoc]);

    // While busy=true, Escape is swallowed (preventDefault + stopPropagation) so neither ConfirmDialog nor lower listeners fire.
    const lowerDocEscape = vi.fn();
    popupDoc.addEventListener("keydown", lowerDocEscape);
    document.addEventListener("keydown", lowerDocEscape);
    cleanups.push(() => {
      popupDoc.removeEventListener("keydown", lowerDocEscape);
      document.removeEventListener("keydown", lowerDocEscape);
    });
    const busyEscape = fireKey(popupDoc, "Escape");
    expect(busyEscape.defaultPrevented).toBe(true);
    expect(lowerDocEscape).not.toHaveBeenCalled();
    firePointerDown(popupRoot.querySelector<HTMLElement>(".fc-confirm-scrim")!);
    expect(onCancel).not.toHaveBeenCalled();

    // When busy=false, scrim click and Escape both dismiss.
    harness.render(<ConfirmHarness open busy={false} />);
    fireKey(popupDoc, "Escape");
    expect(onCancel).toHaveBeenCalledTimes(1);

    harness.render(<ConfirmHarness open={false} busy={false} />);
    expect(fake.popups.getHoldCount()).toBe(0);
    expect(document.documentElement.hasAttribute("data-modal-open")).toBe(false);
    expect(hasOpenBlockingModal(document)).toBe(false);
    expect(document.activeElement).toBe(trigger);
  });

  it("swallows Escape during ConfirmDialog busy without closing a parent modal underneath", () => {
    const { popupDoc, popupRoot } = createCrossDocumentPopupRoot();
    const { runtime } = createScreenRuntime(popupRoot);
    const onParentClose = vi.fn();
    const onConfirmCancel = vi.fn();
    const lowerBubbleEscape = vi.fn();

    function ParentWithBusyConfirm() {
      const parentLayerId = usePopupLayerId();
      const parentRef = useRef<HTMLDivElement>(null);
      usePopupDismiss({ open: true, layerId: parentLayerId, surfaceRef: parentRef, onDismiss: onParentClose });
      return (
        <PopupPortal open layerId={parentLayerId} mode="modal">
          <div ref={parentRef} data-testid="parent-panel" tabIndex={-1}>
            <ConfirmDialog
              question="삭제 중..."
              cancelLabel="취소"
              confirmLabel="삭제"
              danger
              busy
              onCancel={onConfirmCancel}
              onConfirm={() => undefined}
            />
          </div>
        </PopupPortal>
      );
    }

    mountIntoBody(
      <ScreenRuntimeProvider value={runtime}>
        <ScreenPopupLayerProvider target="layer" screenRoot={document.body}>
          <ParentWithBusyConfirm />
        </ScreenPopupLayerProvider>
      </ScreenRuntimeProvider>,
    );

    popupDoc.addEventListener("keydown", lowerBubbleEscape);
    document.addEventListener("keydown", lowerBubbleEscape);
    cleanups.push(() => {
      popupDoc.removeEventListener("keydown", lowerBubbleEscape);
      document.removeEventListener("keydown", lowerBubbleEscape);
    });

    const event = fireKey(popupDoc, "Escape");
    expect(event.defaultPrevented).toBe(true);
    expect(onConfirmCancel).not.toHaveBeenCalled();
    expect(onParentClose).not.toHaveBeenCalled();
    expect(lowerBubbleEscape).not.toHaveBeenCalled();
    expect(popupRoot.querySelector("[data-testid='parent-panel']")).not.toBeNull();
    expect(popupRoot.querySelector(".fc-confirm")).not.toBeNull();
  });

  it("falls back to document.body when PopupLayerProvider is not mounted yet (pre-mountScreen boot)", () => {
    const onCancel = vi.fn();
    const harness = mountIntoBody(
      <>
        <button type="button" data-testid="legacy-trigger">열기</button>
        <ConfirmDialog
          question="확인"
          cancelLabel="취소"
          confirmLabel="확인"
          onCancel={onCancel}
          onConfirm={() => undefined}
        />
      </>,
    );

    expect(document.body.querySelector(".fc-confirm")).not.toBeNull();
    expect(document.documentElement.hasAttribute("data-modal-open")).toBe(true);
    firePointerDown(document.body.querySelector<HTMLElement>(".fc-confirm-scrim")!);
    expect(onCancel).toHaveBeenCalledTimes(1);
    harness.unmount();
    expect(document.documentElement.hasAttribute("data-modal-open")).toBe(false);
  });

  it("swallows Escape during ConfirmDialog busy without closing a parent modal even without PopupLayerProvider", () => {
    const onParentClose = vi.fn();
    const onConfirmCancel = vi.fn();
    const lowerBubbleEscape = vi.fn();

    function ParentWithBusyConfirm() {
      const parentLayerId = usePopupLayerId();
      const parentRef = useRef<HTMLDivElement>(null);
      usePopupDismiss({ open: true, layerId: parentLayerId, surfaceRef: parentRef, onDismiss: onParentClose });
      return (
        <PopupPortal open layerId={parentLayerId} mode="modal">
          <div ref={parentRef} data-testid="unprovided-parent-panel" tabIndex={-1}>
            <ConfirmDialog
              question="삭제 중..."
              cancelLabel="취소"
              confirmLabel="삭제"
              danger
              busy
              onCancel={onConfirmCancel}
              onConfirm={() => undefined}
            />
          </div>
        </PopupPortal>
      );
    }

    mountIntoBody(<ParentWithBusyConfirm />);
    document.addEventListener("keydown", lowerBubbleEscape);
    cleanups.push(() => { document.removeEventListener("keydown", lowerBubbleEscape); });

    const event = fireKey(document, "Escape");
    expect(event.defaultPrevented).toBe(true);
    expect(onConfirmCancel).not.toHaveBeenCalled();
    expect(onParentClose).not.toHaveBeenCalled();
    expect(lowerBubbleEscape).not.toHaveBeenCalled();
    expect(document.body.querySelector("[data-testid='unprovided-parent-panel']")).not.toBeNull();
    expect(document.body.querySelector(".fc-confirm")).not.toBeNull();
  });

  it("repairs topological ancestry order across all registerLayer and pushDismissLayer orderings", () => {
    const slot = createInlinePopupLayerSlot(document.body);

    // 1. child register -> child push -> parent register -> parent push (React bottom-up layout effect order)
    {
      const ctrl = createPopupLayerController(slot, document);
      ctrl.registerLayer({ id: "child", parentId: "parent", mode: "modal", blocking: false, interactive: false });
      const popChild = ctrl.pushDismissLayer("child");
      ctrl.registerLayer({ id: "parent", parentId: null, mode: "modal", blocking: false, interactive: false });
      const popParent = ctrl.pushDismissLayer("parent");

      expect(ctrl.isTopmostDismissLayer("child")).toBe(true);
      expect(ctrl.isTopmostDismissLayer("parent")).toBe(false);
      popChild();
      expect(ctrl.isTopmostDismissLayer("parent")).toBe(true);
      popParent();
    }

    // 2. child push -> parent push -> child register -> parent register (push before parent link exists)
    {
      const ctrl = createPopupLayerController(slot, document);
      const popChild = ctrl.pushDismissLayer("child");
      const popParent = ctrl.pushDismissLayer("parent");
      ctrl.registerLayer({ id: "child", parentId: "parent", mode: "modal", blocking: false, interactive: false });
      ctrl.registerLayer({ id: "parent", parentId: null, mode: "modal", blocking: false, interactive: false });

      expect(ctrl.isTopmostDismissLayer("child")).toBe(true);
      expect(ctrl.isTopmostDismissLayer("parent")).toBe(false);
      popChild();
      expect(ctrl.isTopmostDismissLayer("parent")).toBe(true);
      popParent();
    }

    // 3. 3-level chain where middle link registers last, plus unrelated sibling below
    {
      const ctrl = createPopupLayerController(slot, document);
      ctrl.registerLayer({ id: "sibling", parentId: null, mode: "modal", blocking: false, interactive: false });
      const popSibling = ctrl.pushDismissLayer("sibling");

      ctrl.registerLayer({ id: "grandchild", parentId: "middle", mode: "passive", blocking: false, interactive: false });
      const popGrandchild = ctrl.pushDismissLayer("grandchild");
      const popGrandparent = ctrl.pushDismissLayer("grandparent");
      ctrl.registerLayer({ id: "middle", parentId: "grandparent", mode: "modal", blocking: false, interactive: false });
      const popMiddle = ctrl.pushDismissLayer("middle");
      ctrl.registerLayer({ id: "grandparent", parentId: null, mode: "modal", blocking: false, interactive: false });

      expect(ctrl.isTopmostDismissLayer("grandchild")).toBe(true);
      popGrandchild();
      expect(ctrl.isTopmostDismissLayer("middle")).toBe(true);
      popMiddle();
      expect(ctrl.isTopmostDismissLayer("grandparent")).toBe(true);
      popGrandparent();
      expect(ctrl.isTopmostDismissLayer("sibling")).toBe(true);
      popSibling();
    }
  });

  it("controls fallback console.warn via setPopupLayerFallbackWarning without affecting provided trees", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    // Default: warning switch is off.
    const defaultHarness = mountIntoBody(
      <PopupPortal open mode="modal">
        <div data-testid="quiet-fallback">quiet</div>
      </PopupPortal>,
    );
    expect(warnSpy).not.toHaveBeenCalled();
    defaultHarness.unmount();

    // Switch on: closed popup does not warn; opening without Provider warns once per document.
    setPopupLayerFallbackWarning(true);
    const closedHarness = mountIntoBody(
      <PopupPortal open={false} mode="modal">
        <div>closed</div>
      </PopupPortal>,
    );
    expect(warnSpy).not.toHaveBeenCalled();
    closedHarness.unmount();

    const openHarness = mountIntoBody(
      <>
        <PopupPortal open mode="modal">
          <div data-testid="warn-one">one</div>
        </PopupPortal>
        <PopupPortal open mode="modal">
          <div data-testid="warn-two">two</div>
        </PopupPortal>
      </>,
    );
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(String(warnSpy.mock.calls[0]?.[0] ?? "")).toContain("PopupLayerProvider 없이 팝업이 열렸다");
    openHarness.unmount();

    // Provided trees (real slot or explicit slot={null}) never warn.
    warnSpy.mockClear();
    setPopupLayerFallbackWarning(true);
    const sameDocRoot = document.createElement("div");
    document.body.appendChild(sameDocRoot);
    cleanups.push(() => sameDocRoot.remove());
    const providedHarness = mountIntoBody(
      <>
        <PopupLayerProvider slot={createInlinePopupLayerSlot(sameDocRoot)} screenRoot={document.body}>
          <PopupPortal open mode="modal">
            <div data-testid="provided-ok">ok</div>
          </PopupPortal>
        </PopupLayerProvider>
        <PopupLayerProvider slot={null} screenRoot={document.body}>
          <PopupPortal open mode="modal">
            <div data-testid="null-slot-hidden">hidden</div>
          </PopupPortal>
        </PopupLayerProvider>
      </>,
    );
    expect(sameDocRoot.querySelector("[data-testid='provided-ok']")).not.toBeNull();
    expect(document.querySelector("[data-testid='null-slot-hidden']")).toBeNull();
    expect(warnSpy).not.toHaveBeenCalled();
    providedHarness.unmount();
  });
});

describe.each(["without-provider", "with-cross-doc-provider"] as const)(
  "PopupLayer nested LIFO & containment (%s)",
  (mode) => {
    function mountWithMode(renderChild: () => React.ReactNode): {
      readonly harness: MountedHarness;
      readonly popupDoc: Document;
      readonly popupRoot: HTMLElement;
    } {
      if (mode === "with-cross-doc-provider") {
        const { popupDoc, popupRoot } = createCrossDocumentPopupRoot();
        const { runtime } = createScreenRuntime(popupRoot);
        const harness = mountIntoBody(
          <ScreenRuntimeProvider value={runtime}>
            <ScreenPopupLayerProvider target="layer" screenRoot={document.body}>
              {renderChild()}
            </ScreenPopupLayerProvider>
          </ScreenRuntimeProvider>,
        );
        return { harness, popupDoc, popupRoot };
      }
      const harness = mountIntoBody(<>{renderChild()}</>);
      return { harness, popupDoc: document, popupRoot: document.body };
    }

    it("renders real QuotaToolbarSummary -> QuotaPopover + BarLegend and closes BarLegend before QuotaPopover on Escape and pointerdown", async () => {
      const disconnectSetting = connectQuotaToolbarSetting({
        read: async () => ({ toolbarProviders: ["claude"], providerOrder: ["claude"] }),
        write: async () => undefined,
      });
      const disconnectApi = connectQuotaSummaryApi({
        fetch: async () => ({
          ok: true,
          json: async () => ({ providers: {} }),
        }) as unknown as Response,
        subscribe: () => () => undefined,
        resync: () => undefined,
      });
      cleanups.push(() => {
        disconnectApi();
        disconnectSetting();
      });

      const anchorRef = { current: null as HTMLElement | null };
      const { harness, popupDoc, popupRoot } = mountWithMode(() => (
        <>
          <button type="button" data-testid="outside-surface">바깥</button>
          <QuotaToolbarSummary layout="desktop" popoverAnchorRef={anchorRef} />
        </>
      ));

      // Wait for toolbar-setting microtask (`loaded: true`) to settle.
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      const trigger = harness.screenContainer.querySelector<HTMLButtonElement>(".quota-toolbar-summary__ring");
      expect(trigger).not.toBeNull();
      trigger!.focus();

      // Open real QuotaPopover.
      act(() => { trigger!.click(); });
      const popover = popupRoot.querySelector<HTMLElement>(".quota-popover");
      expect(popover).not.toBeNull();
      expect(trigger!.getAttribute("aria-expanded")).toBe("true");

      // Open real BarLegend inside QuotaPopover.
      const legendToggle = popover!.querySelector<HTMLButtonElement>(".quota-legend__toggle");
      expect(legendToggle).not.toBeNull();
      act(() => { legendToggle!.click(); });
      expect(legendToggle!.getAttribute("aria-expanded")).toBe("true");
      expect(popover!.querySelector(".quota-legend--pinned")).not.toBeNull();

      // 1st Escape closes BarLegend only; QuotaPopover remains open.
      const esc1 = fireKey(popupDoc, "Escape");
      expect(esc1.defaultPrevented).toBe(true);
      expect(legendToggle!.getAttribute("aria-expanded")).toBe("false");
      expect(popover!.querySelector(".quota-legend--pinned")).toBeNull();
      expect(popupRoot.querySelector(".quota-popover")).not.toBeNull();
      expect(trigger!.getAttribute("aria-expanded")).toBe("true");

      // 2nd Escape closes QuotaPopover and restores focus to trigger.
      const esc2 = fireKey(popupDoc, "Escape");
      expect(esc2.defaultPrevented).toBe(true);
      expect(popupRoot.querySelector(".quota-popover")).toBeNull();
      expect(trigger!.getAttribute("aria-expanded")).toBe("false");
      expect(document.activeElement).toBe(trigger);

      // Re-open QuotaPopover and pin BarLegend to check pointerdown boundaries.
      act(() => { trigger!.click(); });
      const popover2 = popupRoot.querySelector<HTMLElement>(".quota-popover")!;
      const legendToggle2 = popover2.querySelector<HTMLButtonElement>(".quota-legend__toggle")!;
      act(() => { legendToggle2.click(); });
      expect(popover2.querySelector(".quota-legend--pinned")).not.toBeNull();

      // Pointerdown inside QuotaPopover, outside BarLegend -> closes BarLegend only.
      const title = popover2.querySelector<HTMLElement>(".quota-head__title")!;
      firePointerDown(title);
      expect(popover2.querySelector(".quota-legend--pinned")).toBeNull();
      expect(popupRoot.querySelector(".quota-popover")).not.toBeNull();

      // Re-pin BarLegend -> pointerdown outside QuotaPopover follows QuotaPopover's outsidePolicy ("topmost").
      act(() => { legendToggle2.click(); });
      expect(popover2.querySelector(".quota-legend--pinned")).not.toBeNull();
      const outside = harness.screenContainer.querySelector<HTMLElement>("[data-testid='outside-surface']")!;
      firePointerDown(outside);
      expect(popover2.querySelector(".quota-legend--pinned")).toBeNull();
      expect(popupRoot.querySelector(".quota-popover")).not.toBeNull();

      firePointerDown(outside);
      expect(popupRoot.querySelector(".quota-popover")).toBeNull();
    });

    it("opens real QuotaSignInHost without focusing its close button and closes BarLegend before the dialog on Escape", () => {
      const disconnectApi = connectQuotaSummaryApi({
        fetch: async () => ({
          ok: true,
          json: async () => ({ providers: {} }),
        }) as unknown as Response,
        subscribe: () => () => undefined,
        resync: () => undefined,
      });
      cleanups.push(disconnectApi);

      const { harness, popupDoc, popupRoot } = mountWithMode(() => (
        <>
          <button type="button" data-testid="signin-opener">열기</button>
          <QuotaSignInHost />
        </>
      ));

      const opener = harness.screenContainer.querySelector<HTMLButtonElement>("[data-testid='signin-opener']")!;
      opener.focus();
      act(() => { window.dispatchEvent(new Event(QUOTA_PANEL_OPEN_EVENT)); });

      const dialog = popupRoot.querySelector<HTMLElement>(".quota-signin-dialog");
      expect(dialog).not.toBeNull();
      const closeBtn = dialog!.querySelector<HTMLButtonElement>(".quota-signin-close")!;
      // Opening does not move focus to the close (✕) button (matches canary).
      expect(popupDoc.activeElement).not.toBe(closeBtn);
      expect(document.activeElement).toBe(opener);

      // Pin BarLegend inside QuotaSignInHost -> 1st Escape closes BarLegend only; 2nd closes QuotaSignInHost.
      const legendToggle = dialog!.querySelector<HTMLButtonElement>(".quota-legend__toggle")!;
      act(() => { legendToggle.click(); });
      expect(dialog!.querySelector(".quota-legend--pinned")).not.toBeNull();

      fireKey(popupDoc, "Escape");
      expect(dialog!.querySelector(".quota-legend--pinned")).toBeNull();
      expect(popupRoot.querySelector(".quota-signin-dialog")).not.toBeNull();

      fireKey(popupDoc, "Escape");
      expect(popupRoot.querySelector(".quota-signin-dialog")).toBeNull();
    });

    it("isolates a portal-less disclosure inside a cascade PopupPortal on Escape and outside clicks", () => {
      function InlineTip({
        tipOpen,
        onToggle,
        onClose,
      }: {
        readonly tipOpen: boolean;
        readonly onToggle: () => void;
        readonly onClose: () => void;
      }) {
        const tipRef = useRef<HTMLDivElement>(null);
        usePopupDismiss({
          open: tipOpen,
          surfaceRef: tipRef,
          outsidePolicy: "topmost",
          onDismiss: onClose,
        });
        return (
          <div ref={tipRef} data-testid="inline-tip" data-open={tipOpen ? "true" : "false"}>
            <button type="button" data-testid="tip-toggle" onClick={onToggle}>도움말</button>
            {tipOpen ? <span data-testid="tip-body">설명</span> : null}
          </div>
        );
      }

      function PortalWithInlineDisclosure() {
        const [parentOpen, setParentOpen] = useState(true);
        const [tipOpen, setTipOpen] = useState(false);
        const parentLayerId = usePopupLayerId();
        const parentRef = useRef<HTMLDivElement>(null);

        usePopupDismiss({
          open: parentOpen,
          layerId: parentLayerId,
          surfaceRef: parentRef,
          outsidePolicy: "cascade",
          onDismiss: () => setParentOpen(false),
        });

        return (
          <>
            <button type="button" data-testid="outside-btn" onClick={() => setParentOpen(true)}>밖</button>
            <PopupPortal open={parentOpen} layerId={parentLayerId} mode="modal">
              <div ref={parentRef} data-testid="cascade-parent" tabIndex={-1}>
                <div data-testid="parent-body">본문</div>
                <InlineTip
                  tipOpen={tipOpen}
                  onToggle={() => setTipOpen((v) => !v)}
                  onClose={() => setTipOpen(false)}
                />
              </div>
            </PopupPortal>
          </>
        );
      }

      const { harness, popupDoc, popupRoot } = mountWithMode(() => <PortalWithInlineDisclosure />);
      const tipToggle = popupRoot.querySelector<HTMLButtonElement>("[data-testid='tip-toggle']")!;
      act(() => { tipToggle.click(); });
      expect(popupRoot.querySelector("[data-testid='tip-body']")).not.toBeNull();

      // 1st Escape closes disclosure only.
      fireKey(popupDoc, "Escape");
      expect(popupRoot.querySelector("[data-testid='tip-body']")).toBeNull();
      expect(popupRoot.querySelector("[data-testid='cascade-parent']")).not.toBeNull();

      // Re-open disclosure -> click inside parent outside disclosure closes disclosure only.
      act(() => { tipToggle.click(); });
      firePointerDown(popupRoot.querySelector<HTMLElement>("[data-testid='parent-body']")!);
      expect(popupRoot.querySelector("[data-testid='tip-body']")).toBeNull();
      expect(popupRoot.querySelector("[data-testid='cascade-parent']")).not.toBeNull();

      // Re-open disclosure -> click outside parent cascades to close parent as well.
      act(() => { tipToggle.click(); });
      expect(popupRoot.querySelector("[data-testid='tip-body']")).not.toBeNull();
      firePointerDown(harness.screenContainer.querySelector<HTMLElement>("[data-testid='outside-btn']")!);
      expect(popupRoot.querySelector("[data-testid='cascade-parent']")).toBeNull();
    });

    it("closes only the child on 1st Escape when parent and child mount in the exact same initial render", () => {
      function ChildPortal({
        open,
        onClose,
      }: {
        readonly open: boolean;
        readonly onClose: () => void;
      }) {
        const childLayerId = usePopupLayerId();
        const childRef = useRef<HTMLDivElement>(null);
        usePopupDismiss({
          open,
          layerId: childLayerId,
          surfaceRef: childRef,
          onDismiss: onClose,
        });
        return (
          <PopupPortal open={open} layerId={childLayerId} mode="modal">
            <div ref={childRef} data-testid="same-render-child" tabIndex={-1}>자식 포털</div>
          </PopupPortal>
        );
      }

      function SameRenderPortalPair() {
        const [parentOpen, setParentOpen] = useState(true);
        const [childOpen, setChildOpen] = useState(true);
        const parentLayerId = usePopupLayerId();
        const parentRef = useRef<HTMLDivElement>(null);

        usePopupDismiss({
          open: parentOpen,
          layerId: parentLayerId,
          surfaceRef: parentRef,
          onDismiss: () => setParentOpen(false),
        });

        return (
          <PopupPortal open={parentOpen} layerId={parentLayerId} mode="modal">
            <div ref={parentRef} data-testid="same-render-parent" tabIndex={-1}>
              부모 포털
              <ChildPortal open={childOpen} onClose={() => setChildOpen(false)} />
            </div>
          </PopupPortal>
        );
      }

      const { popupDoc, popupRoot } = mountWithMode(() => <SameRenderPortalPair />);
      expect(popupRoot.querySelector("[data-testid='same-render-parent']")).not.toBeNull();
      expect(popupRoot.querySelector("[data-testid='same-render-child']")).not.toBeNull();

      fireKey(popupDoc, "Escape");
      expect(popupRoot.querySelector("[data-testid='same-render-child']")).toBeNull();
      expect(popupRoot.querySelector("[data-testid='same-render-parent']")).not.toBeNull();

      fireKey(popupDoc, "Escape");
      expect(popupRoot.querySelector("[data-testid='same-render-parent']")).toBeNull();
    });

    it("closes only a portal-less child on 1st Escape when mounted in the same initial render as its parent", () => {
      function InitialOpenTip({
        open,
        onClose,
      }: {
        readonly open: boolean;
        readonly onClose: () => void;
      }) {
        const tipRef = useRef<HTMLDivElement>(null);
        usePopupDismiss({
          open,
          surfaceRef: tipRef,
          onDismiss: onClose,
        });
        return <div ref={tipRef} data-testid="same-render-tip">{open ? "열림" : "닫힘"}</div>;
      }

      function SameRenderInlinePair() {
        const [parentOpen, setParentOpen] = useState(true);
        const [tipOpen, setTipOpen] = useState(true);
        const parentLayerId = usePopupLayerId();
        const parentRef = useRef<HTMLDivElement>(null);

        usePopupDismiss({
          open: parentOpen,
          layerId: parentLayerId,
          surfaceRef: parentRef,
          onDismiss: () => setParentOpen(false),
        });

        return (
          <PopupPortal open={parentOpen} layerId={parentLayerId} mode="modal">
            <div ref={parentRef} data-testid="same-render-inline-parent" tabIndex={-1}>
              <InitialOpenTip open={tipOpen} onClose={() => setTipOpen(false)} />
            </div>
          </PopupPortal>
        );
      }

      const { popupDoc, popupRoot } = mountWithMode(() => <SameRenderInlinePair />);
      expect(popupRoot.querySelector("[data-testid='same-render-tip']")?.textContent).toBe("열림");

      fireKey(popupDoc, "Escape");
      expect(popupRoot.querySelector("[data-testid='same-render-tip']")?.textContent).toBe("닫힘");
      expect(popupRoot.querySelector("[data-testid='same-render-inline-parent']")).not.toBeNull();

      fireKey(popupDoc, "Escape");
      expect(popupRoot.querySelector("[data-testid='same-render-inline-parent']")).toBeNull();
    });

    it("enforces LIFO Escape and containment for real useSelect inside a Dialog", () => {
      const OPTIONS = [
        { value: "alpha", label: "알파" },
        { value: "beta", label: "베타" },
      ] as const;

      function InnerSelect({
        value,
        onChange,
      }: {
        readonly value: string;
        readonly onChange: (next: string) => void;
      }) {
        const select = useSelect({ value, options: OPTIONS, onChange });
        return (
          <div {...select.rootProps}>
            <button {...select.triggerProps} data-testid="real-select-trigger">{value}</button>
            <PopupPortal open={select.isOpen} mode="modal">
              <ul {...select.listboxProps} data-testid="real-select-listbox">
                {OPTIONS.map((option, index) => (
                  <li key={option.value} {...select.getOptionProps(index)} data-testid={`opt-${option.value}`}>
                    {option.label}
                  </li>
                ))}
              </ul>
            </PopupPortal>
          </div>
        );
      }

      function DialogWithRealSelect() {
        const [dialogOpen, setDialogOpen] = useState(false);
        const [selected, setSelected] = useState("alpha");
        const dialogLayerId = usePopupLayerId();
        const dialogRef = useRef<HTMLDivElement>(null);

        usePopupDismiss({
          open: dialogOpen,
          layerId: dialogLayerId,
          surfaceRef: dialogRef,
          outsidePolicy: "topmost",
          onDismiss: () => setDialogOpen(false),
        });
        usePopupFocus({
          open: dialogOpen,
          layerId: dialogLayerId,
          containerRef: dialogRef,
          trapTab: true,
          restoreFocus: true,
        });

        return (
          <>
            <button type="button" data-testid="dialog-opener" onClick={() => setDialogOpen(true)}>대화상자 열기</button>
            <PopupPortal open={dialogOpen} layerId={dialogLayerId} mode="modal" blocking>
              <div data-testid="real-dialog-scrim">
                <div ref={dialogRef} role="dialog" aria-modal="true" tabIndex={-1}>
                  <InnerSelect value={selected} onChange={setSelected} />
                </div>
              </div>
            </PopupPortal>
          </>
        );
      }

      const { harness, popupDoc, popupRoot } = mountWithMode(() => <DialogWithRealSelect />);
      const opener = harness.screenContainer.querySelector<HTMLButtonElement>("[data-testid='dialog-opener']")!;
      opener.focus();
      act(() => { opener.click(); });

      const selectTrigger = popupRoot.querySelector<HTMLButtonElement>("[data-testid='real-select-trigger']")!;
      expect(popupDoc.activeElement).toBe(selectTrigger);

      // Open useSelect listbox.
      act(() => { selectTrigger.click(); });
      const betaOption = popupRoot.querySelector<HTMLElement>("[data-testid='opt-beta']")!;
      expect(betaOption).not.toBeNull();

      // Clicking an option inside listbox keeps Dialog open and commits selection.
      firePointerDown(betaOption);
      expect(popupRoot.querySelector("[data-testid='real-dialog-scrim']")).not.toBeNull();
      act(() => { betaOption.click(); });
      expect(selectTrigger.textContent).toBe("beta");
      expect(popupRoot.querySelector("[data-testid='real-select-listbox']")).toBeNull();
      expect(popupRoot.querySelector("[data-testid='real-dialog-scrim']")).not.toBeNull();

      // Re-open select -> clicking dialog scrim closes select only.
      act(() => { selectTrigger.click(); });
      expect(popupRoot.querySelector("[data-testid='real-select-listbox']")).not.toBeNull();
      firePointerDown(popupRoot.querySelector<HTMLElement>("[data-testid='real-dialog-scrim']")!);
      expect(popupRoot.querySelector("[data-testid='real-select-listbox']")).toBeNull();
      expect(popupRoot.querySelector("[data-testid='real-dialog-scrim']")).not.toBeNull();

      // Re-open select -> 1st Escape closes select and focuses trigger; 2nd Escape closes dialog and restores opener focus.
      act(() => { selectTrigger.click(); });
      expect(popupRoot.querySelector("[data-testid='real-select-listbox']")).not.toBeNull();
      fireKey(popupDoc, "Escape");
      expect(popupRoot.querySelector("[data-testid='real-select-listbox']")).toBeNull();
      expect(popupRoot.querySelector("[data-testid='real-dialog-scrim']")).not.toBeNull();
      expect(popupDoc.activeElement).toBe(selectTrigger);

      fireKey(popupDoc, "Escape");
      expect(popupRoot.querySelector("[data-testid='real-dialog-scrim']")).toBeNull();
      expect(document.activeElement).toBe(opener);
    });

    it("enforces LIFO Escape, descendant containment, and cascade outside click for Menu -> Submenu", () => {
      function Submenu({
        open,
        onClose,
      }: {
        readonly open: boolean;
        readonly onClose: () => void;
      }) {
        const subLayerId = usePopupLayerId();
        const subRef = useRef<HTMLDivElement>(null);
        usePopupDismiss({
          open,
          layerId: subLayerId,
          surfaceRef: subRef,
          outsidePolicy: "topmost",
          onDismiss: onClose,
        });
        return (
          <PopupPortal open={open} layerId={subLayerId} mode="modal">
            <div ref={subRef} role="menu" data-testid="submenu-panel" tabIndex={-1}>
              <button type="button" data-testid="submenu-item">하위 항목</button>
            </div>
          </PopupPortal>
        );
      }

      function MenuWithSubmenu() {
        const [menuOpen, setMenuOpen] = useState(true);
        const [subOpen, setSubOpen] = useState(false);
        const menuLayerId = usePopupLayerId();
        const menuRef = useRef<HTMLDivElement>(null);

        usePopupDismiss({
          open: menuOpen,
          layerId: menuLayerId,
          surfaceRef: menuRef,
          outsidePolicy: "cascade",
          onDismiss: () => setMenuOpen(false),
        });

        return (
          <>
            <button type="button" data-testid="menu-outside">바깥</button>
            <PopupPortal open={menuOpen} layerId={menuLayerId} mode="modal">
              <div ref={menuRef} role="menu" data-testid="menu-panel" tabIndex={-1}>
                <button type="button" data-testid="menu-plain">일반 항목</button>
                <button type="button" data-testid="menu-sub-trigger" onClick={() => setSubOpen(true)}>더 보기</button>
                <Submenu open={subOpen} onClose={() => setSubOpen(false)} />
              </div>
            </PopupPortal>
          </>
        );
      }

      const { harness, popupDoc, popupRoot } = mountWithMode(() => <MenuWithSubmenu />);
      const subTrigger = popupRoot.querySelector<HTMLButtonElement>("[data-testid='menu-sub-trigger']")!;
      act(() => { subTrigger.click(); });
      expect(popupRoot.querySelector("[data-testid='submenu-panel']")).not.toBeNull();

      // Pointerdown inside submenu keeps both open.
      firePointerDown(popupRoot.querySelector<HTMLElement>("[data-testid='submenu-item']")!);
      expect(popupRoot.querySelector("[data-testid='submenu-panel']")).not.toBeNull();
      expect(popupRoot.querySelector("[data-testid='menu-panel']")).not.toBeNull();

      // Pointerdown inside parent menu outside submenu closes submenu only.
      firePointerDown(popupRoot.querySelector<HTMLElement>("[data-testid='menu-plain']")!);
      expect(popupRoot.querySelector("[data-testid='submenu-panel']")).toBeNull();
      expect(popupRoot.querySelector("[data-testid='menu-panel']")).not.toBeNull();

      // Re-open submenu -> 1st Escape closes submenu only; 2nd Escape closes menu.
      act(() => { subTrigger.click(); });
      expect(popupRoot.querySelector("[data-testid='submenu-panel']")).not.toBeNull();
      fireKey(popupDoc, "Escape");
      expect(popupRoot.querySelector("[data-testid='submenu-panel']")).toBeNull();
      expect(popupRoot.querySelector("[data-testid='menu-panel']")).not.toBeNull();

      // Re-open submenu -> pointerdown completely outside menu cascades to close both.
      act(() => { subTrigger.click(); });
      expect(popupRoot.querySelector("[data-testid='submenu-panel']")).not.toBeNull();
      firePointerDown(harness.screenContainer.querySelector<HTMLElement>("[data-testid='menu-outside']")!);
      expect(popupRoot.querySelector("[data-testid='menu-panel']")).toBeNull();
      expect(popupRoot.querySelector("[data-testid='submenu-panel']")).toBeNull();
    });

    function ensureSidebarTestEnv(): void {
      if (typeof globalThis.DOMRect === "undefined") {
        (globalThis as { DOMRect?: typeof DOMRect }).DOMRect = class {
          readonly left: number; readonly top: number; readonly width: number; readonly height: number;
          readonly right: number; readonly bottom: number; readonly x: number; readonly y: number;
          constructor(x = 0, y = 0, width = 0, height = 0) {
            this.x = x; this.y = y; this.left = x; this.top = y;
            this.width = width; this.height = height; this.right = x + width; this.bottom = y + height;
          }
          toJSON() { return this; }
        } as unknown as typeof DOMRect;
      }
      if (typeof globalThis.CSS === "undefined" || typeof globalThis.CSS.escape !== "function") {
        (globalThis as { CSS?: { escape: (value: string) => string } }).CSS = {
          escape: (value: string) => value.replace(/([^\w-])/g, "\\$1"),
        };
      }
      const fake = createFakeScreenSlots();
      cleanups.push(bindTransitionalStorage(createScreenStorage({ backend: fake.storage })));
    }

    it("enforces LIFO Escape, containment, and focus restore for real SectionMenu -> CommodoreSectionMoveMenu & DatePicker", () => {
      ensureSidebarTestEnv();
      const anchor = new DOMRect(40, 40, 120, 28);
      const patched: Array<Record<string, unknown>> = [];

      function SidebarMenuHarness() {
        const [open, setOpen] = useState(false);
        const [activeSelection, setActiveSelection] = useState<string | null>("obj-1");
        const [, setRenderTick] = useState(0);
        const openerRef = useRef<HTMLButtonElement | null>(null);
        const popup = usePopupLayer();
        // Reproduces objective-records.tsx's earlier capture pointerdown listener clearing the active
        // objective and triggering synchronous parent re-renders while the pointerdown event is still
        // dispatching to later document capture listeners.
        useEffect(() => {
          const docs = new Set<Document>([document]);
          const popupDocForHarness = popup?.getPopupDocument();
          if (popupDocForHarness) docs.add(popupDocForHarness);
          const onDocPointerDown = (event: PointerEvent) => {
            const target = event.target as { closest?: (selector: string) => Element | null } | null;
            if (target?.closest?.(".workspace-commodore-section-menu")) return;
            flushSync(() => { setRenderTick((n) => n + 1); });
            flushSync(() => { setActiveSelection(null); });
          };
          for (const doc of docs) doc.addEventListener("pointerdown", onDocPointerDown, true);
          return () => {
            for (const doc of docs) doc.removeEventListener("pointerdown", onDocPointerDown, true);
          };
        }, [popup]);
        return (
          <div data-active-selection={activeSelection ?? ""}>
            <button ref={openerRef} type="button" data-testid="section-menu-opener" onClick={() => setOpen(true)}>열기</button>
            {open ? (
              <SectionMenu anchor={anchor} focusFirst={false} opener={openerRef.current} label="섹션" onClose={() => setOpen(false)}>
                <CommodoreSectionMoveMenu
                  rowId="row-1"
                  onClose={() => setOpen(false)}
                  controller={{
                    layout: { sections: [{ id: "sec-1", name: "일감" }], membership: {} },
                    busy: false,
                    run: () => undefined,
                    create: () => undefined,
                  }}
                />
                <ObjectiveScheduleMenu
                  objective={{ today: false, dueDate: null }}
                  locked={false}
                  language="ko"
                  patch={(next) => patched.push(next)}
                  onClose={() => setOpen(false)}
                />
              </SectionMenu>
            ) : null}
          </div>
        );
      }

      const { harness, popupDoc, popupRoot } = mountWithMode(() => <SidebarMenuHarness />);
      const opener = harness.screenContainer.querySelector<HTMLButtonElement>("[data-testid='section-menu-opener']")!;
      opener.focus();
      act(() => { opener.click(); });
      expect(popupRoot.querySelector(".workspace-commodore-section-menu")).not.toBeNull();

      // Open portal-less CommodoreSectionMoveMenu -> 1st Escape closes submenu only, returning focus to trigger.
      const moveTrigger = popupRoot.querySelector<HTMLButtonElement>(".workspace-commodore-section-move > button")!;
      act(() => { moveTrigger.click(); });
      expect(popupRoot.querySelector(".workspace-commodore-section-submenu")).not.toBeNull();

      // Clicking inside submenu keeps both submenu and parent SectionMenu open.
      const submenuItem = popupRoot.querySelector<HTMLElement>(".workspace-commodore-section-submenu button")!;
      firePointerDown(submenuItem);
      expect(popupRoot.querySelector(".workspace-commodore-section-submenu")).not.toBeNull();
      expect(popupRoot.querySelector(".workspace-commodore-section-menu")).not.toBeNull();

      fireKey(popupDoc, "Escape");
      expect(popupRoot.querySelector(".workspace-commodore-section-submenu")).toBeNull();
      expect(popupRoot.querySelector(".workspace-commodore-section-menu")).not.toBeNull();
      expect(popupDoc.activeElement).toBe(moveTrigger);

      // Reopen submenu and click outside (overlay backdrop) -> closes BOTH submenu and parent SectionMenu.
      act(() => { moveTrigger.click(); });
      expect(popupRoot.querySelector(".workspace-commodore-section-submenu")).not.toBeNull();
      const overlay = popupRoot.querySelector<HTMLElement>(".group-context-menu-overlay")!;
      firePointerDown(overlay);
      expect(popupRoot.querySelector(".workspace-commodore-section-submenu")).toBeNull();
      expect(popupRoot.querySelector(".workspace-commodore-section-menu")).toBeNull();

      // Reopen SectionMenu for nested DatePicker assertions.
      opener.focus();
      act(() => { opener.click(); });
      expect(popupRoot.querySelector(".workspace-commodore-section-menu")).not.toBeNull();

      // Open nested DatePicker portal inside SectionMenu -> no data-covers-native-view, focuses card container.
      const dueTrigger = popupRoot.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
      act(() => { dueTrigger.click(); });
      const calendar = popupRoot.querySelector<HTMLElement>(".objectives-cal");
      expect(calendar).not.toBeNull();
      expect(calendar?.hasAttribute("data-covers-native-view")).toBe(false);
      expect(popupDoc.activeElement).toBe(calendar);

      // Clicking inside DatePicker keeps both DatePicker and SectionMenu open.
      firePointerDown(calendar!.querySelector<HTMLElement>(".objectives-cal-month")!);
      expect(popupRoot.querySelector(".objectives-cal")).not.toBeNull();
      expect(popupRoot.querySelector(".workspace-commodore-section-menu")).not.toBeNull();

      // 1st Escape closes DatePicker only (restoring focus to dueTrigger); 2nd Escape closes SectionMenu (restoring opener).
      fireKey(popupDoc, "Escape");
      expect(popupRoot.querySelector(".objectives-cal")).toBeNull();
      expect(popupRoot.querySelector(".workspace-commodore-section-menu")).not.toBeNull();
      expect(popupDoc.activeElement).toBe(dueTrigger);

      fireKey(popupDoc, "Escape");
      expect(popupRoot.querySelector(".workspace-commodore-section-menu")).toBeNull();
      expect(document.activeElement).toBe(opener);
      expect(patched).toHaveLength(0);
    });

    it("cancels GroupContextMenu inline input on 1st Escape and routes SortMenu glyph keyboard across documents", () => {
      ensureSidebarTestEnv();
      const anchor = new DOMRect(40, 40, 120, 28);

      function GroupAndSortHarness() {
        const [menuOpen, setMenuOpen] = useState(true);
        return (
          <>
            {menuOpen ? (
              <GroupContextMenu
                kind="chip"
                anchor={anchor}
                objectiveRecord={{
                  id: "obj-1",
                  title: "목표",
                  theaterId: "th-1",
                  commodoreId: "cmd-1",
                  groupId: null,
                  createdAt: "",
                  updatedAt: "",
                  status: "open",
                  kind: "agent-chat",
                } as never}
                groups={[]}
                actions={{
                  onSetGroupId: () => undefined,
                  onCreateGroup: () => undefined,
                  onCloseObjective: () => undefined,
                }}
                onClose={() => setMenuOpen(false)}
              />
            ) : null}
            <SortMenu
              glyph
              preference={{ key: "activity", direction: "desc", answerFirst: false, grouped: false }}
              onChange={() => undefined}
            />
          </>
        );
      }

      const { harness, popupDoc, popupRoot } = mountWithMode(() => <GroupAndSortHarness />);
      expect(popupRoot.querySelector(".group-context-menu-card")).not.toBeNull();

      // Open inline "New group" input -> 1st Escape cancels input only, 2nd Escape closes menu.
      const newGroupBtn = popupRoot.querySelector<HTMLButtonElement>(".group-context-menu-item--new")!;
      act(() => { newGroupBtn.click(); });
      expect(popupRoot.querySelector(".group-context-menu-new-input")).not.toBeNull();

      fireKey(popupDoc, "Escape");
      expect(popupRoot.querySelector(".group-context-menu-new-input")).toBeNull();
      expect(popupRoot.querySelector(".group-context-menu-card")).not.toBeNull();

      fireKey(popupDoc, "Escape");
      expect(popupRoot.querySelector(".group-context-menu-card")).toBeNull();

      // Open SortMenu glyph -> mounts in popupRoot, focuses checked item, Escape closes & restores focus to sort button.
      const sortBtn = harness.screenContainer.querySelector<HTMLButtonElement>(".commodore-dock-button")!;
      sortBtn.focus();
      act(() => { sortBtn.click(); });
      const sortMenu = popupRoot.querySelector<HTMLElement>(".commander-tab-menu");
      expect(sortMenu).not.toBeNull();
      const firstChecked = sortMenu!.querySelector<HTMLElement>('[aria-checked="true"]');
      expect(firstChecked).not.toBeNull();
      expect(popupDoc.activeElement).toBe(firstChecked);

      // ArrowDown navigates rows using popupDoc.activeElement (cross-document safe).
      fireKey(firstChecked!, "ArrowDown");
      expect(popupDoc.activeElement).not.toBe(firstChecked);
      expect(sortMenu!.contains(popupDoc.activeElement)).toBe(true);

      fireKey(popupDoc, "Escape");
      expect(popupRoot.querySelector(".commander-tab-menu")).toBeNull();
      expect(document.activeElement).toBe(sortBtn);
    });
  },
);
