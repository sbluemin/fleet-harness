// @vitest-environment jsdom

import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PopupLayerProvider } from "@fleet-console/ui/popup-layer";
import { bindTestStorage, createFakeScreenSlots } from "../../../core/client/src/runtime/fake-slots.js";
import { bindTransitionalSlots } from "../../../core/client/src/runtime/transitional/index.js";
import { applyReleaseNotes, closeWhatsNew, openWhatsNew } from "../../../core/client/src/integration/store.js";
import { useConsoleState } from "../../../core/client/src/hooks/use-store.js";
import { LinkOpenCard } from "../../browser/client/link-open-card.js";
import { FeatureCardsDialog, type FeatureCard } from "../../onboarding/client/feature-cards.js";
import { FleetAtAGlanceDialog, isFleetAtAGlanceModalOpen } from "../../onboarding/client/fleet-at-a-glance.js";
import { WhatsNewModal } from "./whatsnew-modal.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let mountNode: HTMLDivElement | null = null;
let popupHost: HTMLDivElement | null = null;
const cleanups: Array<() => void> = [];

afterEach(() => {
  act(() => root?.unmount());
  mountNode?.remove();
  popupHost?.remove();
  root = null;
  mountNode = null;
  popupHost = null;
  closeWhatsNew();
  while (cleanups.length > 0) cleanups.pop()?.();
  vi.restoreAllMocks();
});

function setupHost(withProvider: boolean) {
  const prevScrollIntoView = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    media: "",
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  cleanups.push(() => {
    HTMLElement.prototype.scrollIntoView = prevScrollIntoView;
    vi.unstubAllGlobals();
  });

  const testStorage = bindTestStorage();
  cleanups.push(() => testStorage.unbind());

  const fake = createFakeScreenSlots();
  cleanups.push(bindTransitionalSlots(fake.slots));

  popupHost = document.createElement("div");
  document.body.append(popupHost);
  fake.popups.root.set(popupHost);

  mountNode = document.createElement("div");
  document.body.append(mountNode);
  root = createRoot(mountNode);

  const wrap = (node: React.ReactNode) =>
    withProvider
      ? <PopupLayerProvider slot={fake.slots.popups} screenRoot={mountNode}>{node}</PopupLayerProvider>
      : node;

  const hostContainer = withProvider ? popupHost : document.body;
  return { fake, wrap, hostContainer };
}

function pointerDown(target: Element) {
  act(() => {
    target.dispatchEvent(new Event("pointerdown", { bubbles: true, cancelable: true }));
  });
}

function pressEscape() {
  act(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
}

describe("P3 popup-layer migration (whatsnew, link-open-card, feature-cards, fleet-at-a-glance)", () => {
  for (const withProvider of [false, true]) {
    const mode = withProvider ? "with PopupLayerProvider" : "unprovided fallback";

    it(`closes version Select before WhatsNewModal on scrim click and Escape (${mode})`, () => {
      const { fake, wrap, hostContainer } = setupHost(withProvider);

      applyReleaseNotes(
        {
          notes: [
            {
              version: "1.324.0",
              date: "2026-12-03",
              localizationFallback: false,
              sections: [{ heading: "Added", items: [{ packageTags: ["Console"], text: "Popup layer" }] }],
            },
            {
              version: "1.323.0",
              date: "2026-12-02",
              localizationFallback: false,
              sections: [{ heading: "Fixed", items: [{ packageTags: ["Console"], text: "Fixes" }] }],
            },
          ],
          stale: false,
          sourceRef: "main",
          fetchedAt: 0,
        },
        "en",
      );
      openWhatsNew();

      function Harness() {
        const state = useConsoleState();
        return <WhatsNewModal state={{ ...state, bootstrapped: true }} />;
      }

      act(() => { root!.render(wrap(<Harness />)); });

      const scrim = hostContainer.querySelector<HTMLElement>(".whatsnew-scrim");
      const card = hostContainer.querySelector<HTMLElement>(".whatsnew-card");
      expect(scrim).not.toBeNull();
      expect(card).not.toBeNull();
      if (withProvider) {
        expect(popupHost!.contains(card!)).toBe(true);
        expect(fake.popups.getHoldCount()).toBe(1);
      }

      // Open nested version Select inside WhatsNewModal.
      const selectTrigger = card!.querySelector<HTMLButtonElement>(".whatsnew-version-select .fc-select__trigger");
      expect(selectTrigger).not.toBeNull();
      act(() => { selectTrigger!.click(); });

      const listbox = hostContainer.querySelector<HTMLElement>(".fc-select__popup");
      expect(listbox).not.toBeNull();
      if (withProvider) {
        expect(popupHost!.contains(listbox!)).toBe(true);
        expect(fake.popups.getHoldCount()).toBe(2);
      }

      // Clicking the scrim closes ONLY the Select dropdown (fixes canary double-close bug).
      pointerDown(scrim!);
      expect(hostContainer.querySelector(".fc-select__popup")).toBeNull();
      expect(hostContainer.querySelector(".whatsnew-card")).not.toBeNull();
      if (withProvider) expect(fake.popups.getHoldCount()).toBe(1);

      // Reopen Select and verify LIFO Escape: first closes Select, second closes WhatsNewModal.
      act(() => { selectTrigger!.click(); });
      expect(hostContainer.querySelector(".fc-select__popup")).not.toBeNull();
      if (withProvider) expect(fake.popups.getHoldCount()).toBe(2);

      pressEscape();
      expect(hostContainer.querySelector(".fc-select__popup")).toBeNull();
      expect(hostContainer.querySelector(".whatsnew-card")).not.toBeNull();
      if (withProvider) expect(fake.popups.getHoldCount()).toBe(1);

      pressEscape();
      expect(hostContainer.querySelector(".whatsnew-card")).toBeNull();
      if (withProvider) expect(fake.popups.getHoldCount()).toBe(0);
    });

    it(`routes LinkOpenCard through popup-layer and closes on Escape and outside pointerdown (${mode})`, () => {
      const { fake, wrap, hostContainer } = setupHost(withProvider);
      const onClose = vi.fn();

      function Harness() {
        const [open, setOpen] = useState(true);
        if (!open) return null;
        return (
          <LinkOpenCard
            language="en"
            url="https://example.com/docs"
            at={{ x: 120, y: 140 }}
            onClose={() => {
              onClose();
              setOpen(false);
            }}
          />
        );
      }

      act(() => { root!.render(wrap(<Harness />)); });

      const card = hostContainer.querySelector<HTMLElement>(".link-open-card");
      expect(card).not.toBeNull();
      if (withProvider) {
        expect(popupHost!.contains(card!)).toBe(true);
        expect(fake.popups.getHoldCount()).toBe(1);
      }

      pressEscape();
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(hostContainer.querySelector(".link-open-card")).toBeNull();
      if (withProvider) expect(fake.popups.getHoldCount()).toBe(0);
    });

    it(`routes FeatureCardsDialog and FleetAtAGlanceDialog through popup-layer (${mode})`, () => {
      const { fake, wrap, hostContainer } = setupHost(withProvider);
      const closeCards = vi.fn();
      const cards: readonly FeatureCard[] = [
        {
          seenKey: "test-card-1",
          autoShow: () => true,
          Content: ({ titleId }) => <h2 id={titleId}>Card 1</h2>,
        },
        {
          seenKey: "test-card-2",
          autoShow: () => true,
          Content: ({ titleId }) => <h2 id={titleId}>Card 2</h2>,
        },
      ];

      function CardsHarness() {
        const [open, setOpen] = useState(true);
        if (!open) return null;
        return (
          <FeatureCardsDialog
            cards={cards}
            onClose={() => {
              closeCards();
              setOpen(false);
            }}
          />
        );
      }

      act(() => { root!.render(wrap(<CardsHarness />)); });
      const tfiScrim = hostContainer.querySelector<HTMLElement>(".tfi-scrim");
      const tfiCard = hostContainer.querySelector<HTMLElement>(".tfi-card");
      expect(tfiScrim).not.toBeNull();
      expect(tfiCard).not.toBeNull();
      if (withProvider) {
        expect(popupHost!.contains(tfiCard!)).toBe(true);
        expect(fake.popups.getHoldCount()).toBe(1);
      }

      pointerDown(tfiScrim!);
      expect(closeCards).toHaveBeenCalledTimes(1);
      expect(hostContainer.querySelector(".tfi-card")).toBeNull();
      if (withProvider) expect(fake.popups.getHoldCount()).toBe(0);

      // FleetAtAGlanceDialog: scrim click does NOT dismiss (canary contract), Escape closes cleanly.
      const closeGlance = vi.fn();
      function GlanceHarness() {
        const [open, setOpen] = useState(true);
        if (!open) return null;
        return (
          <FleetAtAGlanceDialog
            onClose={() => {
              closeGlance();
              setOpen(false);
            }}
          />
        );
      }

      act(() => { root!.render(wrap(<GlanceHarness />)); });
      const glanceScrim = hostContainer.querySelector<HTMLElement>(".glance-scrim");
      const glanceDialog = hostContainer.querySelector<HTMLElement>(".glance-dialog");
      expect(glanceScrim).not.toBeNull();
      expect(glanceDialog).not.toBeNull();
      expect(isFleetAtAGlanceModalOpen()).toBe(true);
      if (withProvider) {
        expect(popupHost!.contains(glanceDialog!)).toBe(true);
        expect(fake.popups.getHoldCount()).toBe(1);
      }

      pointerDown(glanceScrim!);
      expect(closeGlance).not.toHaveBeenCalled();
      expect(hostContainer.querySelector(".glance-dialog")).not.toBeNull();

      // A press on the scrim keeps focus in the dialog (canary read the arrows from the window, so a scrim click never lost them).
      const scrimPress = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
      act(() => { glanceScrim!.dispatchEvent(scrimPress); });
      expect(scrimPress.defaultPrevented).toBe(true);
      const headPress = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
      act(() => { glanceDialog!.querySelector(".glance-head")!.dispatchEvent(headPress); });
      expect(headPress.defaultPrevented).toBe(false);
      const countBefore = glanceDialog!.querySelector(".glance-count")!.textContent;
      act(() => { glanceDialog!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })); });
      expect(glanceDialog!.querySelector(".glance-count")!.textContent).not.toBe(countBefore);

      pressEscape();
      expect(closeGlance).toHaveBeenCalledTimes(1);
      expect(hostContainer.querySelector(".glance-dialog")).toBeNull();
      expect(isFleetAtAGlanceModalOpen()).toBe(false);
      if (withProvider) expect(fake.popups.getHoldCount()).toBe(0);
    });
  }
});
