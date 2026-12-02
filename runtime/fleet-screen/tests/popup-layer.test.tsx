// @vitest-environment jsdom
import { act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  PopupLayerProvider,
  PopupPortal,
  createInlinePopupLayerSlot,
  usePopupDismiss,
  usePopupFocus,
  usePopupLayerId,
} from "@fleet-console/ui/popup-layer";
import { ConfirmDialog } from "@fleet-console/ui/react";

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
        <ScreenPopupLayerProvider screenRoot={document.body}>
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
        <ScreenPopupLayerProvider screenRoot={document.body}>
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
          <ScreenPopupLayerProvider screenRoot={document.body}>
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
          <ScreenPopupLayerProvider screenRoot={document.body}>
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
          <ScreenPopupLayerProvider screenRoot={document.body}>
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
        <ScreenPopupLayerProvider screenRoot={document.body}>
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
    firePointerDown(document.body.querySelector<HTMLElement>(".fc-confirm-scrim")!);
    expect(onCancel).toHaveBeenCalledTimes(1);
    void harness;
  });
});
