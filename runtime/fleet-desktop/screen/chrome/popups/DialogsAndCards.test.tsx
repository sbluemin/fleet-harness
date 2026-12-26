// @vitest-environment jsdom
import { act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createFakeScreenSlots } from "@fleet-console/screen/testing";
import { PopupLayerProvider } from "@fleet-console/ui/popup-layer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import type { ChromeBridgeClient, ChromeSnapshot } from "../../../bridge/chrome.js";
import { BrowserChrome } from "../BrowserChrome.js";
import { buildPreviewSnapshot, type PreviewOptions } from "../preview/fixtures.js";
import type { ChromeLocalModalRequest } from "../types.js";
import { ChromePopupPortal } from "./ChromePopupPortal.js";
import { DialogSheet } from "./DialogSheet.js";
import type { PageDialogView } from "./PageDialogCard.js";

const BASE_PREVIEW_OPTIONS: PreviewOptions = {
  mode: "managed",
  layout: "vertical-collapsed",
  scenario: "active",
  surfaceMode: "pane",
  lang: "en",
  platform: "darwin",
  spaceId: "default",
  activeTabId: "tab-1",
};

function makeSnapshot(overrides: Partial<PreviewOptions> = {}): ChromeSnapshot {
  return buildPreviewSnapshot({ ...BASE_PREVIEW_OPTIONS, ...overrides });
}

function createMockActions() {
  const make = () => vi.fn(async () => undefined);
  return {
    navigate: make(),
    newTab: make(),
    selectTab: make(),
    setTabAlias: make(),
    closeTab: make(),
    selectSpace: make(),
    setStripPrefs: make(),
    detach: make(),
    reattach: make(),
    requestHide: make(),
    openExternal: make(),
    setDraft: make(),
    suggest: vi.fn(async () => ({ suggestions: [], settings: null })),
    setSuggestEnabled: make(),
    captureScreenshot: make(),
    annotateInspect: make(),
    deliverAttachment: make(),
    setViewport: make(),
    setViewportPan: make(),
    sendViewportPanInput: make(),
    setViewerQuality: make(),
    setProfile: make(),
    setDefaultProfile: make(),
    listImportSources: vi.fn(async () => ({
      available: true,
      reason: null,
      profiles: [
        { id: "Default", name: "Default", account: "dev@fleet.test" },
        { id: "Profile 1", name: "Work", account: null },
      ],
    })),
    importChromeProfile: make(),
    clearProfile: make(),
    answerPageDialog: make(),
    setControl: make(),
    sendRemoteInput: make(),
    answerSelectPopup: make(),
    answerPermission: make(),
    openFileChooser: make(),
    cancelFileChooser: make(),
    pickPassword: make(),
    answerPasswordPrompt: make(),
    setPasswordRevealRect: make(),
    openRemoteFrames: make(),
  } as unknown as ChromeBridgeClient;
}

describe("Chrome dialogs, remote cards, and password cards", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()!();
    document.documentElement.removeAttribute("data-modal-open");
    document.body.innerHTML = "";
  });

  function mountChrome(
    snapshot: ChromeSnapshot,
    extra: {
      readonly initialModal?: ChromeLocalModalRequest | null;
      readonly previewPromptDialog?: PageDialogView | null;
      readonly actions?: ChromeBridgeClient;
    } = {},
  ) {
    const host = document.createElement("div");
    const popupRoot = document.createElement("div");
    popupRoot.style.pointerEvents = "none";
    document.body.append(host, popupRoot);

    const fake = createFakeScreenSlots({ popupRoot });
    const actions = extra.actions ?? createMockActions();
    const root: Root = createRoot(host);

    const renderWith = (next: ChromeSnapshot, nextExtra = extra) => {
      act(() => {
        root.render(
          <BrowserChrome
            state={next}
            actions={actions}
            popups={fake.slots.popups}
            onPageAreaElement={() => undefined}
            initialModal={nextExtra.initialModal}
            previewPromptDialog={nextExtra.previewPromptDialog}
          />,
        );
      });
    };

    renderWith(snapshot);
    cleanups.push(() => {
      act(() => root.unmount());
      host.remove();
      popupRoot.remove();
    });

    return { host, popupRoot, fake, actions, renderWith };
  }

  it("renders PageDialogCard for confirm/prompt with origin-spoof defense, agent lock, and modal-open marker", () => {
    const base = makeSnapshot();
    const withConfirm: ChromeSnapshot = {
      ...base,
      chrome: {
        ...base.chrome!,
        tabs: base.chrome!.tabs.map((tab) =>
          tab.id === "tab-1"
            ? {
                ...tab,
                dialog: {
                  id: "dlg-1",
                  type: "confirm",
                  message: "Delete draft?",
                  origin: "https://evil.example",
                },
              }
            : tab,
        ),
      },
    };

    const { host, popupRoot, fake, actions, renderWith } = mountChrome(withConfirm);
    expect(fake.popups.getHoldCount()).toBe(1);
    expect(document.documentElement.hasAttribute("data-modal-open")).toBe(true);

    // Cross-origin iframe dialog identifies the embedded origin, not the top-level tab host.
    const dialog = popupRoot.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.querySelector("h3")?.textContent).toBe("An embedded page at evil.example says");
    expect(dialog.querySelector(".fc-page-dialog-message")?.textContent).toBe("Delete draft?");

    // Opening MoreMenu temporarily yields page dialog; closing restores it.
    act(() => host.querySelector<HTMLButtonElement>(".fc-more-button")!.click());
    expect(popupRoot.querySelector('[data-fc-popup="page-dialog"]')).toBeNull();
    expect(popupRoot.querySelector('[role="menu"]')).not.toBeNull();
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(popupRoot.querySelector('[data-fc-popup="page-dialog"]')).not.toBeNull();

    // Agent control locks dialog buttons so user cannot answer while agent drives.
    renderWith({
      ...withConfirm,
      control: { holder: "agent", spaceId: "default", reason: null, pointer: null },
    });
    const okBtn = popupRoot.querySelector<HTMLButtonElement>(".fc-button.is-primary")!;
    expect(okBtn.disabled).toBe(true);
    expect(okBtn.title).toContain("Take over");

    // Prompt variant submits user text via answerPageDialog.promptText.
    renderWith(base, {
      previewPromptDialog: {
        id: "dlg-prompt",
        type: "prompt",
        message: "Enter tag name",
        defaultPrompt: "v1.0",
        origin: "null",
      },
    });
    const promptDialog = popupRoot.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(promptDialog.querySelector("h3")?.textContent).toBe("An embedded page on this page says");
    const input = promptDialog.querySelector<HTMLInputElement>(".fc-dialog-input")!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "v2.0");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => promptDialog.querySelector<HTMLButtonElement>(".fc-button.is-primary")!.click());
    expect(actions.answerPageDialog).toHaveBeenCalledWith({
      surface: base.surface,
      tabId: "tab-1",
      dialogId: "dlg-prompt",
      accept: true,
      promptText: "v2.0",
    });
  });

  it("enforces password save reveal-rect boundary without plaintext and supports multi-account picker", () => {
    const base = makeSnapshot();
    const withLocalPrompt: ChromeSnapshot = {
      ...base,
      passwordPrompt: {
        id: "pw-1",
        tabId: "tab-1",
        mode: "save",
        origin: "https://auth.example.test",
        username: "alice@example.test",
        maskedLength: 12,
        hasPassword: true,
        canReveal: true,
      },
    };

    const { popupRoot, actions, renderWith } = mountChrome(withLocalPrompt);
    const maskSlot = popupRoot.querySelector<HTMLElement>('[data-password-reveal-slot="true"]')!;
    expect(maskSlot.textContent).toBe("•".repeat(12));

    // Clicking Show sends ONLY a bounded CSS rect via setPasswordRevealRect and empties masked dots.
    const showBtn = Array.from(popupRoot.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent === "Show",
    )!;
    act(() => showBtn.click());
    expect(actions.setPasswordRevealRect).toHaveBeenCalledWith({
      surface: base.surface,
      promptId: "pw-1",
      rect: expect.objectContaining({ x: expect.any(Number), y: expect.any(Number), width: expect.any(Number), height: expect.any(Number) }),
    });
    expect(maskSlot.textContent).toBe("");

    // Clicking Hide clears the isolated reveal view with rect: null.
    act(() => showBtn.click());
    expect(actions.setPasswordRevealRect).toHaveBeenLastCalledWith({
      surface: base.surface,
      promptId: "pw-1",
      rect: null,
    });

    // Save button submits decision without plaintext.
    act(() => popupRoot.querySelector<HTMLButtonElement>(".fc-button.is-primary")!.click());
    expect(actions.answerPasswordPrompt).toHaveBeenCalledWith({
      surface: base.surface,
      decision: "save",
      promptId: "pw-1",
      tabId: "tab-1",
    });

    // Password picker lists PSL distinct origin and forwards pickPassword.
    renderWith({
      ...base,
      passwordPicker: {
        origin: "https://app.example.test",
        usernames: ["alice@example.test", "ops@example.test"],
        origins: ["https://app.example.test", "https://sso.example.test"],
      },
    });
    const options = popupRoot.querySelectorAll<HTMLButtonElement>('[role="option"]');
    expect(options).toHaveLength(2);
    expect(options[1]?.textContent).toContain("https://sso.example.test");
    act(() => options[1]!.click());
    expect(actions.pickPassword).toHaveBeenCalledWith({
      surface: base.surface,
      username: "ops@example.test",
      origin: "https://sso.example.test",
    });
  });

  it("renders remote select/permission/file-chooser/password cards and local profile/import confirmation dialogs", async () => {
    const remoteBase = makeSnapshot({ mode: "remote-control" });
    const withRemoteSelect: ChromeSnapshot = {
      ...remoteBase,
      viewOnly: {
        ...remoteBase.viewOnly!,
        selectPopup: {
          id: "sel-1",
          tabId: "tab-1",
          multiple: true,
          rect: { x: 10, y: 20, width: 180, height: 28 },
          options: [
            { index: 0, label: "Staging", value: "stg", disabled: false, selected: true, group: "Env" },
            { index: 1, label: "Production", value: "prod", disabled: false, selected: false },
          ],
        },
      },
    };

    const { popupRoot, actions, renderWith } = mountChrome(withRemoteSelect);
    const items = popupRoot.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]');
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toContain("Env — Staging");
    act(() => items[1]!.click());
    act(() => popupRoot.querySelector<HTMLButtonElement>(".fc-button.is-primary")!.click());
    expect(actions.answerSelectPopup).toHaveBeenCalledWith({
      surface: remoteBase.surface,
      popupId: "sel-1",
      tabId: "tab-1",
      choice: "choose",
      indices: [0, 1],
    });

    // Remote permission card
    renderWith({
      ...remoteBase,
      viewOnly: {
        ...remoteBase.viewOnly!,
        permissionPrompts: [{ id: "perm-1", tabId: "tab-1", origin: "https://meet.test", permission: "microphone" }],
      },
    });
    act(() => popupRoot.querySelector<HTMLButtonElement>(".fc-button.is-primary")!.click());
    expect(actions.answerPermission).toHaveBeenCalledWith({
      surface: remoteBase.surface,
      promptId: "perm-1",
      tabId: "tab-1",
      allow: true,
    });

    // Remote file chooser card
    renderWith({
      ...remoteBase,
      viewOnly: {
        ...remoteBase.viewOnly!,
        fileChooser: { id: "fc-1", tabId: "tab-1", multiple: true },
      },
    });
    act(() => popupRoot.querySelector<HTMLButtonElement>(".fc-button.is-primary")!.click());
    expect(actions.openFileChooser).toHaveBeenCalledWith({
      surface: remoteBase.surface,
      chooserId: "fc-1",
      tabId: "tab-1",
      multiple: true,
    });

    // Remote password save card hides reveal toggle (canReveal: false).
    renderWith({
      ...remoteBase,
      viewOnly: {
        ...remoteBase.viewOnly!,
        passwordPrompt: {
          kind: "save-prompt",
          id: "rpw-1",
          tabId: "tab-1",
          mode: "update",
          origin: "https://remote.test",
          username: "bob@remote.test",
        },
      },
    });
    expect(
      Array.from(popupRoot.querySelectorAll<HTMLButtonElement>("button")).some((btn) => btn.textContent === "Show"),
    ).toBe(false);

    // Local ChromeImportDialog picks selected profile and invokes importChromeProfile.
    const managedBase = makeSnapshot({ mode: "managed" });
    const { popupRoot: importRoot, actions: importActions } = mountChrome(managedBase, {
      initialModal: {
        kind: "import-chrome",
        sources: {
          available: true,
          reason: null,
          profiles: [
            { id: "Default", name: "Personal", account: "me@test" },
            { id: "Profile 2", name: "Work", account: "work@test" },
          ],
        },
      },
    });
    const select = importRoot.querySelector<HTMLSelectElement>("select.fc-dialog-select")!;
    act(() => {
      select.value = "Profile 2";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => {
      importRoot.querySelector<HTMLButtonElement>(".fc-button.is-primary")!.click();
      await Promise.resolve();
    });
    expect(importActions.importChromeProfile).toHaveBeenCalledWith({
      surface: managedBase.surface,
      profileId: "Profile 2",
    });
  });

  it("dismisses only the topmost stacked popup on Escape in cross-document roots (focus in popup doc and host doc)", () => {
    const createCrossDocHost = () => {
      const host = document.createElement("div");
      const iframe = document.createElement("iframe");
      document.body.append(host, iframe);
      const popupDoc = iframe.contentDocument!;
      const popupRoot = popupDoc.createElement("div");
      popupRoot.style.pointerEvents = "none";
      popupDoc.body.appendChild(popupRoot);
      const fake = createFakeScreenSlots({ popupRoot });
      const root = createRoot(host);
      cleanups.push(() => {
        act(() => root.unmount());
        host.remove();
        iframe.remove();
      });
      return { host, popupDoc, popupRoot, fake, root };
    };

    const fireEscape = (target: Document | HTMLElement) => {
      const win = ("defaultView" in target ? target.defaultView : target.ownerDocument?.defaultView) ?? window;
      act(() => {
        target.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      });
    };

    // Case 1: Chrome stacked popups (ClearProfileDialog + TabsContextMenu stacked above) — focus inside popup doc.
    {
      const { host, popupDoc, popupRoot, fake, root } = createCrossDocHost();
      const snapshot = makeSnapshot({ mode: "managed" });
      act(() => {
        root.render(
          <BrowserChrome
            state={snapshot}
            actions={createMockActions()}
            popups={fake.slots.popups}
            onPageAreaElement={() => undefined}
            initialModal={{ kind: "clear-profile" }}
          />,
        );
      });
      expect(popupRoot.querySelector('[data-fc-popup="clear-profile"]')).not.toBeNull();
      expect(fake.popups.getHoldCount()).toBe(1);

      // Open TabsContextMenu on top of the open ClearProfileDialog.
      act(() => {
        host.querySelector<HTMLElement>(".fc-rail")!.dispatchEvent(
          new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 80 }),
        );
      });
      expect(popupRoot.querySelector('[data-fc-popup="tabs-menu"]')).not.toBeNull();
      expect(popupRoot.querySelector('[data-fc-popup="clear-profile"]')).not.toBeNull();
      expect(fake.popups.getHoldCount()).toBe(2);

      // Focus is in popupDoc (menu item): 1st Escape closes ONLY TabsContextMenu; 2nd closes ClearProfileDialog.
      const menuItem = popupRoot.querySelector<HTMLElement>(".fc-tabs-menu .fc-menu-item")!;
      act(() => menuItem.focus());
      expect(popupDoc.activeElement).toBe(menuItem);

      fireEscape(menuItem);
      expect(popupRoot.querySelector('[data-fc-popup="tabs-menu"]')).toBeNull();
      expect(popupRoot.querySelector('[data-fc-popup="clear-profile"]')).not.toBeNull();
      expect(fake.popups.getHoldCount()).toBe(1);

      fireEscape(popupDoc);
      expect(popupRoot.querySelector('[data-fc-popup="clear-profile"]')).toBeNull();
      expect(fake.popups.getHoldCount()).toBe(0);
    }

    // Case 2: Nested child select popover opened AFTER DialogSheet — focus inside host document AND inside popup doc.
    for (const focusTargetKind of ["host", "popup"] as const) {
      const { host, popupDoc, popupRoot, fake, root } = createCrossDocHost();
      const hostFocusTarget = document.createElement("button");
      hostFocusTarget.textContent = "Host focus";
      document.body.appendChild(hostFocusTarget);
      cleanups.push(() => hostFocusTarget.remove());

      function NestedDialogWithSelect() {
        const [dialogOpen, setDialogOpen] = useState(true);
        const [selectOpen, setSelectOpen] = useState(false);
        const selectListRef = useRef<HTMLDivElement | null>(null);

        if (!dialogOpen) return null;
        return (
          <DialogSheet
            name="parent-dialog"
            title="Parent Dialog"
            pageRect={{ x: 0, y: 0, width: 500, height: 400 }}
            dismissOnEscape
            onDismiss={() => setDialogOpen(false)}
            actions={<button type="button">OK</button>}
          >
            <button type="button" data-open-select="true" onClick={() => setSelectOpen(true)}>
              Open select
            </button>
            {selectOpen && (
              <ChromePopupPortal
                name="nested-select"
                tier="dialog"
                mode="modal"
                backdrop="transparent"
                surfaceRef={selectListRef}
                dismissOnEscape
                onDismiss={() => setSelectOpen(false)}
              >
                <div ref={selectListRef} role="listbox" aria-label="Nested options">
                  <button type="button" role="option" aria-selected={false}>
                    Option A
                  </button>
                </div>
              </ChromePopupPortal>
            )}
          </DialogSheet>
        );
      }

      act(() => {
        root.render(
          <PopupLayerProvider slot={fake.slots.popups} screenRoot={host}>
            <NestedDialogWithSelect />
          </PopupLayerProvider>,
        );
      });

      expect(popupRoot.querySelector('[data-fc-popup="parent-dialog"]')).not.toBeNull();
      expect(fake.popups.getHoldCount()).toBe(1);

      // Open nested select after parent dialog is mounted.
      act(() => {
        popupRoot.querySelector<HTMLButtonElement>('[data-open-select="true"]')!.click();
      });

      expect(popupRoot.querySelector('[data-fc-popup="parent-dialog"]')).not.toBeNull();
      expect(popupRoot.querySelector('[data-fc-popup="nested-select"]')).not.toBeNull();
      expect(fake.popups.getHoldCount()).toBe(2);

      if (focusTargetKind === "host") {
        act(() => hostFocusTarget.focus());
        expect(document.activeElement).toBe(hostFocusTarget);
        fireEscape(hostFocusTarget);
      } else {
        const option = popupRoot.querySelector<HTMLButtonElement>('[role="option"]')!;
        act(() => option.focus());
        expect(popupDoc.activeElement).toBe(option);
        fireEscape(option);
      }

      expect(popupRoot.querySelector('[data-fc-popup="nested-select"]')).toBeNull();
      expect(popupRoot.querySelector('[data-fc-popup="parent-dialog"]')).not.toBeNull();
      expect(fake.popups.getHoldCount()).toBe(1);

      fireEscape(focusTargetKind === "host" ? hostFocusTarget : popupDoc);
      expect(popupRoot.querySelector('[data-fc-popup="parent-dialog"]')).toBeNull();
      expect(fake.popups.getHoldCount()).toBe(0);
    }

    // Case 3: Parent DialogSheet and nested child ChromePopupPortal mounted in the SAME render
    // (verifies popup-layer 65ccd52d4 fix where child useLayoutEffect runs before parent) —
    // tested with focus in BOTH host document and cross-document popup root.
    for (const focusTargetKind of ["host", "popup"] as const) {
      const { host, popupDoc, popupRoot, fake, root } = createCrossDocHost();
      const hostFocusTarget = document.createElement("button");
      hostFocusTarget.textContent = "Host focus simultaneous";
      document.body.appendChild(hostFocusTarget);
      cleanups.push(() => hostFocusTarget.remove());

      function SimultaneousNestedDialog() {
        const [dialogOpen, setDialogOpen] = useState(true);
        const [selectOpen, setSelectOpen] = useState(true);
        const selectListRef = useRef<HTMLDivElement | null>(null);

        if (!dialogOpen) return null;
        return (
          <DialogSheet
            name="parent-dialog-same-render"
            title="Parent Dialog Same Render"
            pageRect={{ x: 0, y: 0, width: 500, height: 400 }}
            dismissOnEscape
            onDismiss={() => setDialogOpen(false)}
            actions={<button type="button">OK</button>}
          >
            {selectOpen && (
              <ChromePopupPortal
                name="nested-select-same-render"
                tier="dialog"
                mode="modal"
                backdrop="transparent"
                surfaceRef={selectListRef}
                dismissOnEscape
                onDismiss={() => setSelectOpen(false)}
              >
                <div ref={selectListRef} role="listbox" aria-label="Nested options">
                  <button type="button" role="option" aria-selected={false}>
                    Option A
                  </button>
                </div>
              </ChromePopupPortal>
            )}
          </DialogSheet>
        );
      }

      act(() => {
        root.render(
          <PopupLayerProvider slot={fake.slots.popups} screenRoot={host}>
            <SimultaneousNestedDialog />
          </PopupLayerProvider>,
        );
      });

      expect(popupRoot.querySelector('[data-fc-popup="parent-dialog-same-render"]')).not.toBeNull();
      expect(popupRoot.querySelector('[data-fc-popup="nested-select-same-render"]')).not.toBeNull();
      expect(fake.popups.getHoldCount()).toBe(2);

      if (focusTargetKind === "host") {
        act(() => hostFocusTarget.focus());
        expect(document.activeElement).toBe(hostFocusTarget);
        fireEscape(hostFocusTarget);
      } else {
        const option = popupRoot.querySelector<HTMLButtonElement>('[role="option"]')!;
        act(() => option.focus());
        expect(popupDoc.activeElement).toBe(option);
        fireEscape(option);
      }

      expect(popupRoot.querySelector('[data-fc-popup="nested-select-same-render"]')).toBeNull();
      expect(popupRoot.querySelector('[data-fc-popup="parent-dialog-same-render"]')).not.toBeNull();
      expect(fake.popups.getHoldCount()).toBe(1);

      fireEscape(focusTargetKind === "host" ? hostFocusTarget : popupDoc);
      expect(popupRoot.querySelector('[data-fc-popup="parent-dialog-same-render"]')).toBeNull();
      expect(fake.popups.getHoldCount()).toBe(0);
    }
  });
});
