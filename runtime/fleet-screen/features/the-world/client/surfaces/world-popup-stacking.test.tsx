// @vitest-environment jsdom

import { act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PopupLayerProvider,
  PopupPortal,
  usePopupDismiss,
  usePopupLayer,
  usePopupLayerId,
  type PopupLayerController,
} from "@fleet-console/ui/popup-layer";
import { bindScreenSlotsForTest, bindTestStorage, createFakeScreenSlots } from "../../../../core/client/src/runtime/fake-slots.js";
import type {
  TheWorldClientDeps,
  WorldSurfaceCommodoreInboxRequest,
  WorldSurfaceObjectiveDetailRequest,
} from "../deps.js";
import type { WorldUniqueTheaterEntry } from "../../shared/world-theater-aggregation.js";
import type {
  WorldActorSpec,
  WorldChatFeedEntry,
  WorldDistrictSpec,
  WorldQuestBoardData,
  WorldSnapshot,
  WorldVillageSpec,
} from "../../shared/world-types.js";
import {
  activateChat,
  closeActorInteraction,
  closeAllHudPopovers,
  deactivateChat,
  enterTheWorld,
  exitTheWorld,
  getWorldStoreSnapshot,
  openActorPanel,
  openActorPanelFromAdmiral,
  openActorRadialMenu,
  openAdmiralCommandRoom,
  openRoundtableMeeting,
  openRoundtableMeetingFromAdmiral,
  openStandup,
  openWarRoom,
  closeWarRoom,
  returnFromDrawerOrigin,
  selectDistrict,
  setAdmiralActivityOpen,
  setFocusTimerOpen,
  setInspectedObjectiveId,
  setOverviewMode,
  setToolsMenuOpen,
  suspendTheWorld,
  unloadTheWorld,
  useWorldStore,
} from "../world-store.js";
import { createTheWorldClient } from "../index.js";
import { PortalDockEntry } from "./portal-dock-entry.js";
import { useWorldShortcuts } from "./use-world-shortcuts.js";
import { WorldAdmiralCustomizer } from "./world-admiral-customizer.js";
import { WorldChatLog } from "./world-chat-log.js";
import { WorldControlsGuide } from "./world-controls-guide.js";
import { WorldDistrictInspector } from "./world-district-inspector.js";
import { WorldDistrictQuickMenu } from "./world-district-quick-menu.js";
import { WorldEmoteWheel } from "./world-emote-wheel.js";
import { WorldHud } from "./world-hud.js";
import { WorldPanelModal } from "./world-panel-modal.js";
import { WorldQuestBoardModal } from "./world-quest-board.js";
import { WorldMailPage, type WorldMailPageProps } from "./fleet/mail-page.js";
import { WorldRoutinePage, type WorldRoutinePageProps } from "./fleet/routine-page.js";
import { KitWindow } from "./kit/world-kit.js";
import { WorldRadialMenu } from "./world-radial-menu.js";
import { WorldRoundtableDrawer } from "./world-roundtable-drawer.js";
import { WorldRoundtablePopover } from "./world-roundtable-popover.js";
import { WorldSkyCommand } from "./world-sky-command.js";
import { WorldPondCard } from "./world-stage.js";
import { WorldWarRoom } from "./world-war-room.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function MailWindow({ open = true, ...props }: WorldMailPageProps & { readonly open?: boolean }) {
  return open ? (
    <KitWindow title="Fleet" sections={[{ id: "mail", icon: "mail", label: "Mailbox", hue: 235 }]} current="mail" onSelect={() => {}} onClose={props.onClose} closeLabel="Close" escape="blur-editable">
      <WorldMailPage {...props} />
    </KitWindow>
  ) : null;
}

function RoutineWindow(props: Omit<WorldRoutinePageProps, "onClose">) {
  return (
    <KitWindow title="Fleet" sections={[{ id: "routine", icon: "routine", label: "Routines", hue: 145 }]} current="routine" onSelect={() => {}} onClose={() => {}} closeLabel="Close">
      <WorldRoutinePage {...props} onClose={() => {}} />
    </KitWindow>
  );
}

let root: Root | null = null;
let mountNode: HTMLDivElement | null = null;
let popupHost: HTMLDivElement | null = null;
const cleanups: Array<() => void> = [];

afterEach(() => {
  act(() => { root?.unmount(); });
  mountNode?.remove();
  popupHost?.remove();
  root = null;
  mountNode = null;
  popupHost = null;
  deactivateChat();
  closeAllHudPopovers();
  closeActorInteraction();
  setFocusTimerOpen(false);
  setOverviewMode(false);
  exitTheWorld({ immediate: true });
  document.documentElement.removeAttribute("data-modal-open");
  while (cleanups.length > 0) cleanups.pop()?.();
  vi.restoreAllMocks();
});

function setupHost(withProvider: boolean) {
  const prevScrollIntoView = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  const prevRaf = window.requestAnimationFrame;
  const prevCancelRaf = window.cancelAnimationFrame;
  let rafId = 0;
  const rafQueue = new Map<number, FrameRequestCallback>();
  window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    const id = ++rafId;
    rafQueue.set(id, cb);
    return id;
  }) as typeof window.requestAnimationFrame;
  window.cancelAnimationFrame = ((id: number) => {
    rafQueue.delete(id);
  }) as typeof window.cancelAnimationFrame;
  const flushRaf = () => {
    act(() => {
      const pending = [...rafQueue.values()];
      rafQueue.clear();
      for (const cb of pending) cb(0);
    });
  };
  cleanups.push(() => {
    rafQueue.clear();
    HTMLElement.prototype.scrollIntoView = prevScrollIntoView;
    window.requestAnimationFrame = prevRaf;
    window.cancelAnimationFrame = prevCancelRaf;
  });

  const testStorage = bindTestStorage();
  cleanups.push(() => testStorage.unbind());

  const fake = createFakeScreenSlots();
  cleanups.push(bindScreenSlotsForTest(fake.slots));

  popupHost = document.createElement("div");
  document.body.append(popupHost);
  fake.popups.root.set(popupHost);

  mountNode = document.createElement("div");
  document.body.append(mountNode);
  root = createRoot(mountNode);

  let currentController: PopupLayerController | null = null;
  const handleController = (ctrl: PopupLayerController | null) => {
    currentController = ctrl;
  };
  function ControllerCapture({ children }: { readonly children: React.ReactNode }) {
    currentController = usePopupLayer();
    return <>{children}</>;
  }

  const wrap = (node: React.ReactNode) =>
    withProvider
      ? (
        <PopupLayerProvider
          slot={fake.slots.popups}
          screenRoot={mountNode}
          onController={handleController}
        >
          {node}
        </PopupLayerProvider>
      )
      : <ControllerCapture>{node}</ControllerCapture>;

  const hostContainer = withProvider ? popupHost : document.body;
  return { fake, wrap, hostContainer, flushRaf, getController: () => currentController };
}

function pointerDown(target: Element) {
  act(() => {
    target.dispatchEvent(new Event("pointerdown", { bubbles: true, cancelable: true }));
  });
}

function pressKey(target: EventTarget, key: string, init: KeyboardEventInit = {}) {
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
  });
}

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  act(() => {
    const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function ExternalBlockingModal({ open, onClose }: { readonly open: boolean; readonly onClose: () => void }) {
  const layerId = usePopupLayerId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  usePopupDismiss({
    open,
    layerId,
    surfaceRef: dialogRef,
    outsidePolicy: "topmost",
    onDismiss: onClose,
  });
  return (
    <PopupPortal open={open} layerId={layerId} mode="modal" blocking>
      <div className="external-modal-scrim">
        <div ref={dialogRef} className="external-modal-dialog" role="dialog" aria-modal="true">
          <button type="button" onClick={onClose}>Close external</button>
        </div>
      </div>
    </PopupPortal>
  );
}

const SAMPLE_DISTRICT: WorldDistrictSpec = {
  id: "dist-1",
  villageId: "village:cmd-1",
  commodoreId: "cmd-1",
  commodoreName: "Admiral Alpha",
  theaterId: "theater-alpha",
  label: "Harbor District",
  status: "available",
  x: 10,
  z: 10,
  radius: 4,
  rotationY: 0,
  tone: "amber",
  fileCount: 12,
  dirCount: 3,
  totalEntries: 15,
  truncated: false,
  metricsLoaded: true,
  tier: 1,
  tierCode: "camp",
  progress01: 0.5,
  remainingToNext: 10,
  nextTierThreshold: 25,
  linkedObjectiveIds: [],
  activeWorkStep: null,
  needsAttention: false,
  hasError: false,
};

const SAMPLE_VILLAGE: WorldVillageSpec = {
  id: "village:cmd-1",
  commodoreId: "cmd-1",
  label: "Alpha Village",
  tone: "amber",
  biome: "meadow",
  x: 10,
  z: 10,
  radius: 8,
  gateAngle: 0,
  overallTier: 1,
  overallTierCode: "camp",
  maxDistrictTier: 1,
  totalFiles: 12,
  totalDirs: 3,
  totalEntries: 15,
  routineCount: 0,
  completedObjectiveCount: 1,
  activeObjectiveCount: 1,
  workStep: null,
  needsAttention: false,
  hasError: false,
  openAsksCount: 1,
  districts: [SAMPLE_DISTRICT],
};

const SAMPLE_ACTOR: WorldActorSpec = {
  id: "commodore:cmd-1",
  role: "commodore",
  name: "Admiral Alpha",
  subtitle: "Harbor",
  zoneId: "village:cmd-1",
  homeX: 10,
  homeZ: 10,
  baseId: 1,
  shape: "bang",
  tone: "amber",
  quaker: null,
  hat: null,
  state: "idle",
  activity: null,
  needsAttention: false,
  commodoreId: "cmd-1",
  summaryLines: [],
};

const SAMPLE_SNAPSHOT: WorldSnapshot = {
  zones: [],
  villages: [SAMPLE_VILLAGE],
  actors: [SAMPLE_ACTOR],
  activeCount: 1,
  totalPopulation: 1,
  attentionCount: 1,
};

const SAMPLE_QUEST_DATA: WorldQuestBoardData = {
  asks: [
    {
      id: "ask-1",
      askId: "ask-1",
      commodoreId: "cmd-1",
      commodoreActorId: "commodore:cmd-1",
      commodoreName: "Admiral Alpha",
      commodoreTone: "amber",
      reason: "Need direction",
      firstQuestion: "Proceed with harbor build?",
      questionCount: 1,
      at: 1_700_000_000_000,
      objectiveId: null,
    },
  ],
  pendingApprovalsCount: 0,
  pendingApprovals: [],
  reviewMissions: [],
  activeMissions: [],
  completedMissions: [],
  totalUrgentCount: 1,
};

function createStubDeps(): TheWorldClientDeps {
  return {
    commodore: { language: () => "en" },
    isReducedMotion: () => true,
    openApprovals: vi.fn(),
    openCommodoreInConsole: vi.fn(),
    openObjectiveInConsole: vi.fn(),
    renderActorConversation: () => (
      <div className="stub-drawer-chat">
        <input type="text" className="stub-drawer-input" aria-label="Drawer message" />
      </div>
    ),
    renderCommodoreAsks: () => (
      <div className="stub-quest-asks">
        <input type="text" className="stub-quest-input" aria-label="Quest reply" />
      </div>
    ),
    sendMessageToCommodore: vi.fn(async () => ({ ok: true })),
    sendMessageToObjective: vi.fn(async () => ({ ok: true })),
    renderChatMarkdown: (entry: WorldChatFeedEntry) => entry.text,
    useWorldChatFeed: () => [],
  } as unknown as TheWorldClientDeps;
}

describe("P4 the-world inline overlays popup-layer migration", () => {
  for (const withProvider of [false, true]) {
    const mode = withProvider ? "with PopupLayerProvider" : "unprovided fallback";

    it(`preserves WorldControlsGuide 2-stage Escape, backdrop-only click, and external modal LIFO (${mode})`, () => {
      const { wrap } = setupHost(withProvider);
      const onGuideClose = vi.fn();

      function Harness() {
        const [guideOpen, setGuideOpen] = useState(true);
        const [externalOpen, setExternalOpen] = useState(false);
        return (
          <>
            <button type="button" className="console-sidebar-btn" onClick={() => setExternalOpen(true)}>
              Open External
            </button>
            <div className="the-world-root">
              <WorldControlsGuide
                open={guideOpen}
                locale="en"
                onClose={() => {
                  onGuideClose();
                  setGuideOpen(false);
                }}
              />
            </div>
            <ExternalBlockingModal open={externalOpen} onClose={() => setExternalOpen(false)} />
          </>
        );
      }

      act(() => { root!.render(wrap(<Harness />)); });

      const input = mountNode!.querySelector<HTMLInputElement>(".the-world-guide-search-input")!;
      expect(input).not.toBeNull();
      setInputValue(input, "walk");
      expect(input.value).toBe("walk");

      // Clicking a console sidebar button outside `.the-world-panel-backdrop` must NOT close WorldControlsGuide.
      const sidebarBtn = mountNode!.querySelector<HTMLButtonElement>(".console-sidebar-btn")!;
      pointerDown(sidebarBtn);
      act(() => { sidebarBtn.click(); });
      expect(onGuideClose).toHaveBeenCalledTimes(0);
      expect(document.querySelector(".external-modal-dialog")).not.toBeNull();

      // With external modal on top, Escape closes ONLY the external modal (guide query & dialog stay intact).
      pressKey(document, "Escape");
      expect(document.querySelector(".external-modal-dialog")).toBeNull();
      expect(onGuideClose).toHaveBeenCalledTimes(0);
      expect(mountNode!.querySelector<HTMLInputElement>(".the-world-guide-search-input")!.value).toBe("walk");

      // Re-open external modal and click the world backdrop -> closes ONLY the external modal (no double close).
      act(() => { sidebarBtn.click(); });
      expect(document.querySelector(".external-modal-dialog")).not.toBeNull();
      const backdrop = mountNode!.querySelector(".the-world-panel-backdrop")!;
      pointerDown(backdrop);
      expect(document.querySelector(".external-modal-dialog")).toBeNull();
      expect(onGuideClose).toHaveBeenCalledTimes(0);

      // Now guide is topmost: 1st Escape clears query, 2nd Escape closes guide.
      pressKey(document, "Escape");
      expect(mountNode!.querySelector<HTMLInputElement>(".the-world-guide-search-input")!.value).toBe("");
      expect(onGuideClose).toHaveBeenCalledTimes(0);

      pressKey(document, "Escape");
      expect(onGuideClose).toHaveBeenCalledTimes(1);
    });

    it(`preserves WorldMailPage input-blur Escape and WorldWarRoom draft-clear Escape (${mode})`, () => {
      const { wrap } = setupHost(withProvider);
      const onMailboxClose = vi.fn();
      const onWarRoomClose = vi.fn();

      function MailboxHarness() {
        const [open, setOpen] = useState(true);
        return (
          <MailWindow
            open={open}
            locale="en"
            questData={SAMPLE_QUEST_DATA}
            snapshot={SAMPLE_SNAPSHOT}
            onClose={() => {
              onMailboxClose();
              setOpen(false);
            }}
          />
        );
      }

      act(() => { root!.render(wrap(<MailboxHarness />)); });
      expect(mountNode!.querySelector('[data-testid="world-mail-list"]')).not.toBeNull();

      // Single Escape closes news-focused mailbox cleanly.
      pressKey(document, "Escape");
      expect(onMailboxClose).toHaveBeenCalledTimes(1);

      // WorldWarRoom: 1st Escape clears focused search query, 2nd Escape closes modal.
      function WarRoomHarness() {
        const [open, setOpen] = useState(true);
        if (!open) return null;
        return (
          <WorldWarRoom
            snapshot={SAMPLE_SNAPSHOT}
            locale="en"
            onClose={() => {
              onWarRoomClose();
              setOpen(false);
            }}
            onRallyAll={vi.fn()}
            onVisitVillage={vi.fn()}
          />
        );
      }

      act(() => { root!.render(wrap(<WarRoomHarness />)); });
      const searchInput = mountNode!.querySelector<HTMLInputElement>(
        '.the-world-war-room [data-testid="world-war-room-commodore-search"]',
      )!;
      expect(searchInput).not.toBeNull();
      setInputValue(searchInput, "Alpha");
      act(() => { searchInput.focus(); });
      pressKey(searchInput, "Escape");
      expect(searchInput.value).toBe("");
      expect(onWarRoomClose).toHaveBeenCalledTimes(0);

      pressKey(searchInput, "Escape");
      expect(onWarRoomClose).toHaveBeenCalledTimes(1);
    });

    it(`preserves non-scrim sheets (AdmiralCustomizer, DistrictInspector) and popovers (QuickMenu, SkyCommand) (${mode})`, () => {
      const { wrap, flushRaf } = setupHost(withProvider);
      const onCustomizerClose = vi.fn();
      const onInspectorClose = vi.fn();
      const onQuickClose = vi.fn();
      const onSkyClose = vi.fn();

      // 1. WorldAdmiralCustomizer: outside click stays open; Escape yields to external modal then closes.
      function CustomizerHarness() {
        const [externalOpen, setExternalOpen] = useState(true);
        return (
          <div className="the-world-root">
            <div className="world-meadow-canvas" />
            <WorldAdmiralCustomizer
              outfit={{ actors: [], target: "admiral", onTarget: vi.fn(), onPreview: vi.fn(), onBook: vi.fn() }}
              onOpenStampBook={vi.fn()}
              style={{ tone: "amber", hat: "none", cape: "none", trail: "none" }}
              locale="en"
              onChangeStyle={vi.fn()}
              onClose={onCustomizerClose}
            />
            <ExternalBlockingModal open={externalOpen} onClose={() => setExternalOpen(false)} />
          </div>
        );
      }
      act(() => { root!.render(wrap(<CustomizerHarness />)); });
      pressKey(document, "Escape");
      expect(document.querySelector(".external-modal-dialog")).toBeNull();
      expect(onCustomizerClose).toHaveBeenCalledTimes(0);

      pointerDown(mountNode!.querySelector(".world-meadow-canvas")!);
      expect(onCustomizerClose).toHaveBeenCalledTimes(0);

      pressKey(document, "Escape");
      expect(onCustomizerClose).toHaveBeenCalledTimes(1);

      // 2. WorldDistrictInspector: outside click stays open; note input Escape blurs; next Escape closes.
      act(() => {
        root!.render(wrap(
          <div className="the-world-root">
            <div className="world-meadow-canvas" />
            <WorldDistrictInspector
              district={SAMPLE_DISTRICT}
              village={SAMPLE_VILLAGE}
              commodoreActor={SAMPLE_ACTOR}
              linkedObjectives={[]}
              locale="en"
              onClose={onInspectorClose}
              onRefreshMetrics={vi.fn()}
              onMentionCommodore={vi.fn()}
              onTeleportToDistrict={vi.fn()}
              onOpenDialogue={vi.fn()}
              onFocusCommodore={vi.fn()}
              onOpenObjective={vi.fn()}
            />
          </div>,
        ));
      });
      pointerDown(mountNode!.querySelector(".world-meadow-canvas")!);
      expect(onInspectorClose).toHaveBeenCalledTimes(0);

      const noteInput = mountNode!.querySelector<HTMLInputElement>(".the-world-district-note-input")!;
      act(() => { noteInput.focus(); });
      pressKey(noteInput, "Escape");
      expect(document.activeElement).not.toBe(noteInput);
      expect(onInspectorClose).toHaveBeenCalledTimes(0);

      pressKey(document, "Escape");
      expect(onInspectorClose).toHaveBeenCalledTimes(1);

      // 3. WorldDistrictQuickMenu: outside pointerdown closes.
      act(() => {
        root!.render(wrap(
          <div className="the-world-root">
            <div className="world-meadow-canvas" />
            <WorldDistrictQuickMenu
              district={SAMPLE_DISTRICT}
              clientX={100}
              clientY={100}
              locale="en"
              onClose={onQuickClose}
              onPlantFlagAndOrder={vi.fn()}
              onInspectDistrict={vi.fn()}
              onOpenDialogue={vi.fn()}
              onOpenGoals={vi.fn()}
            />
          </div>,
        ));
      });
      pointerDown(mountNode!.querySelector(".world-meadow-canvas")!);
      expect(onQuickClose).toHaveBeenCalledTimes(1);

      // 4. WorldSkyCommand: focuses order input on open; flag form opens & 1st Escape closes flag form only, 2nd closes popover.
      const deps = createStubDeps();
      act(() => {
        root!.render(wrap(
          <div className="the-world-root">
            <WorldSkyCommand
              overviewMode
              hoverTarget={null}
              quickMenu={{
                commodoreId: "cmd-1",
                districtId: "dist-1",
                actorId: "commodore:cmd-1",
                x: 80,
                y: 80,
              }}
              villages={[SAMPLE_VILLAGE]}
              actors={[SAMPLE_ACTOR]}
              deps={deps}
              locale="en"
              onCloseQuickMenu={onSkyClose}
              onAnswerAsk={vi.fn()}
              onDiveToTarget={vi.fn()}
              onOpenNotebook={vi.fn()}
              onStatusBanner={vi.fn()}
            />
          </div>,
        ));
      });
      flushRaf();
      const orderInput = mountNode!.querySelector<HTMLInputElement>(".the-world-sky-cmd-input")!;
      expect(document.activeElement).toBe(orderInput);

      const flagToggle = mountNode!.querySelector<HTMLButtonElement>(".the-world-sky-cmd-btn.is-opflag")!;
      act(() => { flagToggle.click(); });
      flushRaf();
      const flagInput = mountNode!.querySelector<HTMLInputElement>(".the-world-opflag-form input")!;
      expect(flagInput).not.toBeNull();
      expect(document.activeElement).toBe(flagInput);

      pressKey(flagInput, "Escape");
      expect(mountNode!.querySelector(".the-world-opflag-form")).toBeNull();
      expect(onSkyClose).toHaveBeenCalledTimes(0);

      pressKey(document, "Escape");
      expect(onSkyClose).toHaveBeenCalledTimes(1);
    });

    it(`preserves WorldChatLog settings/search LIFO, EmoteWheel modal yield, and useWorldShortcuts cross-document guard (${mode})`, () => {
      const { wrap, flushRaf } = setupHost(withProvider);
      const deps = createStubDeps();
      const onEmoteSelect = vi.fn();
      const onEmoteClose = vi.fn();
      const onToggleMinimap = vi.fn();

      // 1. WorldChatLog active chat: search 2-stage Escape + settings popover Escape & focus return + external modal LIFO.
      activateChat();
      function ChatHarness() {
        const [externalOpen, setExternalOpen] = useState(false);
        return (
          <div className="the-world-root">
            <button type="button" className="open-ext" onClick={() => setExternalOpen(true)}>Ext</button>
            <WorldChatLog
              actors={[SAMPLE_ACTOR]}
              feed={[]}
              deps={deps}
              onStatusBanner={vi.fn()}
            />
            <ExternalBlockingModal open={externalOpen} onClose={() => setExternalOpen(false)} />
          </div>
        );
      }

      act(() => { root!.render(wrap(<ChatHarness />)); });
      flushRaf();
      // Open search via Ctrl+F
      pressKey(document, "f", { code: "KeyF", ctrlKey: true });
      flushRaf();
      const searchInput = mountNode!.querySelector<HTMLInputElement>(".the-world-chat-search-input")!;
      expect(searchInput).not.toBeNull();
      expect(document.activeElement).toBe(searchInput);
      setInputValue(searchInput, "hello");

      // Open external modal over search bar -> Escape closes ONLY external modal.
      act(() => { mountNode!.querySelector<HTMLButtonElement>(".open-ext")!.click(); });
      expect(document.querySelector(".external-modal-dialog")).not.toBeNull();
      pressKey(document, "Escape");
      expect(document.querySelector(".external-modal-dialog")).toBeNull();
      expect(mountNode!.querySelector<HTMLInputElement>(".the-world-chat-search-input")!.value).toBe("hello");

      // Back in search bar: 1st Escape clears query, 2nd Escape closes search bar and focuses composer.
      act(() => { searchInput.focus(); });
      pressKey(searchInput, "Escape");
      expect(searchInput.value).toBe("");
      expect(mountNode!.querySelector(".the-world-chat-search-bar")).not.toBeNull();

      pressKey(searchInput, "Escape");
      flushRaf();
      expect(mountNode!.querySelector(".the-world-chat-search-bar")).toBeNull();
      const composerInput = mountNode!.querySelector<HTMLTextAreaElement>(".the-world-chat-input")!;
      expect(document.activeElement).toBe(composerInput);

      // Open chat settings popover -> Escape closes settings popover and restores composer focus; outside click also closes.
      const settingsBtn = mountNode!.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
      expect(settingsBtn).not.toBeNull();
      act(() => { settingsBtn.click(); });
      expect(mountNode!.querySelector(".the-world-chat-settings")).not.toBeNull();
      pressKey(document, "Escape");
      flushRaf();
      expect(mountNode!.querySelector(".the-world-chat-settings")).toBeNull();
      expect(document.activeElement).toBe(composerInput);

      act(() => { settingsBtn.click(); });
      expect(mountNode!.querySelector(".the-world-chat-settings")).not.toBeNull();
      pointerDown(mountNode!.querySelector(".open-ext")!);
      expect(mountNode!.querySelector(".the-world-chat-settings")).toBeNull();

      // Stepped Escape on floating chat: external modal topmost closes first, then @mention popover, then chat panel itself.
      setInputValue(composerInput, "@");
      act(() => { composerInput.focus(); });
      expect(mountNode!.querySelector(".the-world-chat-mention-popover")).not.toBeNull();
      act(() => { mountNode!.querySelector<HTMLButtonElement>(".open-ext")!.click(); });
      expect(document.querySelector(".external-modal-dialog")).not.toBeNull();
      pressKey(document, "Escape");
      expect(document.querySelector(".external-modal-dialog")).toBeNull();
      expect(mountNode!.querySelector(".the-world-chat-mention-popover")).not.toBeNull();
      expect(getWorldStoreSnapshot().chatActive).toBe(true);

      pressKey(composerInput, "Escape");
      expect(mountNode!.querySelector(".the-world-chat-mention-popover")).toBeNull();
      expect(getWorldStoreSnapshot().chatActive).toBe(true);

      act(() => { composerInput.blur(); });
      pressKey(document, "Escape");
      expect(getWorldStoreSnapshot().chatActive).toBe(false);
      expect(mountNode!.querySelector(".the-world-chat-shell.is-active")).toBeNull();

      // 2. WorldEmoteWheel + useWorldShortcuts yield when external blocking modal is open.
      function WheelAndShortcutHarness() {
        const rootRef = useRef<HTMLDivElement | null>(null);
        const falseRef = useRef(false);
        const nullTargetRef = useRef<null>(null);
        const [externalOpen, setExternalOpen] = useState(true);
        useWorldShortcuts({
          rootRef,
          controlsGuideOpenRef: falseRef,
          pondViewOpenRef: falseRef,
          activeInteractTargetRef: nullTargetRef,
          onToggleControlsGuide: vi.fn(),
          onCloseControlsGuide: vi.fn(),
          onToggleMinimap,
          onTogglePondView: vi.fn(),
          onClosePondView: vi.fn(),
          onToggleDebugPanel: vi.fn(),
          onFocusNextUrgentActor: vi.fn(),
          onOpenMailbox: vi.fn(),
          onRingParadeBell: vi.fn(),
          onStartFishing: vi.fn(),
          onReelFishing: vi.fn(),
          onCancelFishing: vi.fn(),
        });
        return (
          <div ref={rootRef} className="the-world-root">
            <WorldEmoteWheel open locale="en" onSelectEmote={onEmoteSelect} onClose={onEmoteClose} />
            <ExternalBlockingModal open={externalOpen} onClose={() => setExternalOpen(false)} />
          </div>
        );
      }

      act(() => { root!.render(wrap(<WheelAndShortcutHarness />)); });
      // Digit1 & m must be blocked while external modal is open.
      pressKey(document, "1", { code: "Digit1" });
      pressKey(window, "m", { code: "KeyM" });
      expect(onEmoteSelect).toHaveBeenCalledTimes(0);
      expect(onToggleMinimap).toHaveBeenCalledTimes(0);

      // Escape closes external modal first, leaving EmoteWheel open.
      pressKey(document, "Escape");
      expect(document.querySelector(".external-modal-dialog")).toBeNull();
      expect(onEmoteClose).toHaveBeenCalledTimes(0);

      // Now Digit1 triggers emote and closes wheel.
      pressKey(document, "1", { code: "Digit1" });
      expect(onEmoteSelect).toHaveBeenCalledTimes(1);
      expect(onEmoteClose).toHaveBeenCalledTimes(1);
    });

    it(`preserves WorldHud tools popover Escape and WorldRadialMenu LIFO + hotkey yield (${mode})`, () => {
      const { wrap } = setupHost(withProvider);
      const deps = createStubDeps();

      // 1. WorldHud tools popover: yields to external modal, then closes on Escape when topmost.
      function HudHarness() {
        const [externalOpen, setExternalOpen] = useState(false);
        return (
          <div className="the-world-root">
            <button type="button" className="open-ext" onClick={() => setExternalOpen(true)}>Ext</button>
            <WorldHud
              snapshot={SAMPLE_SNAPSHOT}
              locale="en"
              reducedMotion={false}
              toastMessage={null}
              hideBottom
              onCreateCommodore={vi.fn()}
              onStatusBanner={vi.fn()}
            />
            <ExternalBlockingModal open={externalOpen} onClose={() => setExternalOpen(false)} />
          </div>
        );
      }

      act(() => { setToolsMenuOpen(true); });
      act(() => { root!.render(wrap(<HudHarness />)); });
      expect(mountNode!.querySelector(".the-world-tools-popover")).not.toBeNull();

      // Open external modal -> Escape closes ONLY external modal.
      act(() => { mountNode!.querySelector<HTMLButtonElement>(".open-ext")!.click(); });
      expect(document.querySelector(".external-modal-dialog")).not.toBeNull();
      pressKey(document, "Escape");
      expect(document.querySelector(".external-modal-dialog")).toBeNull();
      expect(mountNode!.querySelector(".the-world-tools-popover")).not.toBeNull();

      // Topmost: Escape closes tools popover.
      pressKey(document, "Escape");
      expect(mountNode!.querySelector(".the-world-tools-popover")).toBeNull();

      // 2. WorldRadialMenu: yields number keys and Escape to external modal, then closes on Escape when topmost.
      act(() => { openActorRadialMenu(SAMPLE_ACTOR.id); });
      const onStatusBanner = vi.fn();
      function RadialHarness() {
        const [externalOpen, setExternalOpen] = useState(true);
        return (
          <div className="the-world-root">
            <WorldRadialMenu
              actor={SAMPLE_ACTOR}
              anchorLabel={null}
              isNear
              deps={deps}
              onStatusBanner={onStatusBanner}
            />
            <ExternalBlockingModal open={externalOpen} onClose={() => setExternalOpen(false)} />
          </div>
        );
      }
      act(() => { root!.render(wrap(<RadialHarness />)); });
      expect(getWorldStoreSnapshot().interactionMode).toBe("radial");

      // While external modal is open, pressing '1' or Escape must NOT act on or close the radial menu.
      pressKey(document, "1");
      expect(getWorldStoreSnapshot().interactionMode).toBe("radial");
      pressKey(document, "Escape");
      expect(document.querySelector(".external-modal-dialog")).toBeNull();
      expect(getWorldStoreSnapshot().interactionMode).toBe("radial");

      // Now radial menu is topmost: Escape closes it.
      pressKey(document, "Escape");
      expect(getWorldStoreSnapshot().interactionMode).toBe("closed");
    });

    it(`registers WorldPanelModal and WorldPondCard for 1-layer Escape LIFO, camera Escape order, and dismissAllLayers (${mode})`, () => {
      const { wrap, getController } = setupHost(withProvider);
      const deps = createStubDeps();
      const onHudStatusBanner = vi.fn();

      // 1. WorldPanelModal: single Escape closes, input Escape blurs first, stacked external/HUD layers close top-down,
      //    overview camera stays open until drawer closes, and dismissAllLayers closes even when input is focused.
      function PanelModalHarness() {
        const store = useWorldStore();
        const rootRef = useRef<HTMLDivElement | null>(null);
        const falseRef = useRef(false);
        const nullTargetRef = useRef<null>(null);
        const [externalOpen, setExternalOpen] = useState(false);
        useWorldShortcuts({
          rootRef,
          controlsGuideOpenRef: falseRef,
          pondViewOpenRef: falseRef,
          activeInteractTargetRef: nullTargetRef,
          onToggleControlsGuide: vi.fn(),
          onCloseControlsGuide: vi.fn(),
          onTogglePondView: vi.fn(),
          onClosePondView: vi.fn(),
          onToggleDebugPanel: vi.fn(),
          onFocusNextUrgentActor: vi.fn(),
          onOpenMailbox: vi.fn(),
          onRingParadeBell: vi.fn(),
          onStartFishing: vi.fn(),
          onReelFishing: vi.fn(),
          onCancelFishing: vi.fn(),
        });
        return (
          <div ref={rootRef} className="the-world-root">
            <div className="world-meadow-canvas" />
            <button type="button" className="open-ext" onClick={() => setExternalOpen(true)}>Ext</button>
            <WorldHud
              snapshot={SAMPLE_SNAPSHOT}
              locale="en"
              reducedMotion
              toastMessage={null}
              hideBottom
              onCreateCommodore={vi.fn()}
              onStatusBanner={onHudStatusBanner}
            />
            {store.interactionMode === "chat" ? (
              <WorldPanelModal
                actor={SAMPLE_ACTOR}
                actors={[SAMPLE_ACTOR]}
                mode="chat"
                inspectedObjectiveId={null}
                deps={deps}
              />
            ) : null}
            <ExternalBlockingModal open={externalOpen} onClose={() => setExternalOpen(false)} />
          </div>
        );
      }

      // Open single panel modal -> outside canvas click keeps it open; 1x Escape closes it.
      act(() => { openActorPanel(SAMPLE_ACTOR.id, "chat", null); });
      act(() => { root!.render(wrap(<PanelModalHarness />)); });
      expect(mountNode!.querySelector(".the-world-drawer")).not.toBeNull();
      pointerDown(mountNode!.querySelector(".world-meadow-canvas")!);
      expect(mountNode!.querySelector(".the-world-drawer")).not.toBeNull();
      pressKey(document, "Escape");
      expect(getWorldStoreSnapshot().interactionMode).toBe("closed");
      expect(mountNode!.querySelector(".the-world-drawer")).toBeNull();

      // Editable input inside drawer: 1st Escape blurs only, 2nd Escape closes drawer (canary parity).
      act(() => { openActorPanel(SAMPLE_ACTOR.id, "chat", null); });
      const drawerInput = mountNode!.querySelector<HTMLInputElement>(".stub-drawer-input")!;
      expect(drawerInput).not.toBeNull();
      act(() => { drawerInput.focus(); });
      expect(document.activeElement).toBe(drawerInput);
      pressKey(drawerInput, "Escape");
      expect(document.activeElement).not.toBe(drawerInput);
      expect(mountNode!.querySelector(".the-world-drawer")).not.toBeNull();
      pressKey(document, "Escape");
      expect(mountNode!.querySelector(".the-world-drawer")).toBeNull();

      // Stacked with external blocking modal (Settings) -> 1st Escape closes external modal only, 2nd closes drawer.
      act(() => { openActorPanel(SAMPLE_ACTOR.id, "chat", null); });
      act(() => { mountNode!.querySelector<HTMLButtonElement>(".open-ext")!.click(); });
      expect(document.querySelector(".external-modal-dialog")).not.toBeNull();
      expect(mountNode!.querySelector(".the-world-drawer")).not.toBeNull();
      pressKey(document, "Escape");
      expect(document.querySelector(".external-modal-dialog")).toBeNull();
      expect(mountNode!.querySelector(".the-world-drawer")).not.toBeNull();
      pressKey(document, "Escape");
      expect(mountNode!.querySelector(".the-world-drawer")).toBeNull();

      // Stacked with WorldHud tools popover on top of drawer -> 1st Escape closes tools popover only, 2nd closes drawer.
      act(() => { openActorPanel(SAMPLE_ACTOR.id, "chat", null); });
      act(() => { setToolsMenuOpen(true); });
      expect(mountNode!.querySelector(".the-world-tools-popover")).not.toBeNull();
      expect(mountNode!.querySelector(".the-world-drawer")).not.toBeNull();
      pressKey(document, "Escape");
      expect(mountNode!.querySelector(".the-world-tools-popover")).toBeNull();
      expect(mountNode!.querySelector(".the-world-drawer")).not.toBeNull();

      // Unsaved drawer draft blocks surface-switching HUD actions.
      const draftInput = mountNode!.querySelector<HTMLInputElement>(".stub-drawer-input")!;
      setInputValue(draftInput, "Draft order");

      const overviewBtn = mountNode!.querySelector<HTMLButtonElement>('button[data-hud-entry="flight"]')!;
      onHudStatusBanner.mockClear();
      act(() => { overviewBtn.click(); });
      expect(getWorldStoreSnapshot().overviewMode).toBe(false);
      expect(getWorldStoreSnapshot().interactionMode).toBe("chat");
      expect(onHudStatusBanner).toHaveBeenCalledTimes(1);

      setInputValue(draftInput, "");
      act(() => { overviewBtn.click(); });
      expect(getWorldStoreSnapshot().overviewMode).toBe(true);
      expect(getWorldStoreSnapshot().interactionMode).toBe("closed");
      act(() => { setOverviewMode(false); });

      // Escape precedence against underlying TheWorld shortcut state: while focusTimerOpen + WorldPanelModal
      // are both open, 1st Escape closes ONLY WorldPanelModal, 2nd Escape closes focusTimerOpen (canary parity).
      vi.useFakeTimers();
      try {
        act(() => { enterTheWorld({ reducedMotion: true }); });
        act(() => { vi.advanceTimersByTime(200); });
        expect(getWorldStoreSnapshot().lifecycle).toBe("open");
        act(() => {
          setFocusTimerOpen(true);
          openActorPanel(SAMPLE_ACTOR.id, "chat", null);
        });
        expect(getWorldStoreSnapshot().focusTimerOpen).toBe(true);
        expect(mountNode!.querySelector(".the-world-drawer")).not.toBeNull();

        pressKey(document, "Escape");
        expect(mountNode!.querySelector(".the-world-drawer")).toBeNull();
        expect(getWorldStoreSnapshot().focusTimerOpen).toBe(true);

        pressKey(document, "Escape");
        expect(getWorldStoreSnapshot().focusTimerOpen).toBe(false);
      } finally {
        vi.useRealTimers();
      }

      // dismissAllLayers() closes WorldPanelModal immediately even while drawer input is focused.
      act(() => { openActorPanel(SAMPLE_ACTOR.id, "chat", null); });
      const focusedInput = mountNode!.querySelector<HTMLInputElement>(".stub-drawer-input")!;
      act(() => { focusedInput.focus(); });
      expect(getController()).not.toBeNull();
      act(() => { getController()!.dismissAllLayers(); });
      expect(getWorldStoreSnapshot().interactionMode).toBe("closed");
      expect(mountNode!.querySelector(".the-world-drawer")).toBeNull();

      // 2. WorldPondCard: single Escape closes, outside click stays open, stacked external modal LIFO, dismissAllLayers closes.
      const onPondClose = vi.fn();
      function PondHarness() {
        const [pondOpen, setPondOpen] = useState(true);
        const [externalOpen, setExternalOpen] = useState(false);
        return (
          <div className="the-world-root">
            <div className="world-meadow-canvas" />
            <button type="button" className="open-pond" onClick={() => setPondOpen(true)}>Open Pond</button>
            <button type="button" className="open-ext" onClick={() => setExternalOpen(true)}>Ext</button>
            <WorldPondCard
              open={pondOpen}
              releasedFishIds={["golden_koi"]}
              locale="en"
              onOpenCodex={vi.fn()}
              onClose={() => {
                onPondClose();
                setPondOpen(false);
              }}
            />
            <ExternalBlockingModal open={externalOpen} onClose={() => setExternalOpen(false)} />
          </div>
        );
      }

      act(() => { root!.render(wrap(<PondHarness />)); });
      expect(mountNode!.querySelector(".the-world-pond-card")).not.toBeNull();
      expect(mountNode!.querySelector(".the-world-pond-banner")).toBeNull();
      pointerDown(mountNode!.querySelector(".world-meadow-canvas")!);
      expect(mountNode!.querySelector(".the-world-pond-card")).not.toBeNull();
      pressKey(document, "Escape");
      expect(mountNode!.querySelector(".the-world-pond-card")).toBeNull();
      expect(onPondClose).toHaveBeenCalledTimes(1);

      // Clicking the pond card leave button closes pond view.
      act(() => { mountNode!.querySelector<HTMLButtonElement>(".open-pond")!.click(); });
      const leaveBtn = mountNode!.querySelectorAll<HTMLButtonElement>(".the-world-pond-card-actions button")[1]!;
      act(() => { leaveBtn.click(); });
      expect(mountNode!.querySelector(".the-world-pond-card")).toBeNull();
      expect(onPondClose).toHaveBeenCalledTimes(2);

      // Reopen + external modal stacked -> 2x Escape closes top-down.
      act(() => { mountNode!.querySelector<HTMLButtonElement>(".open-pond")!.click(); });
      act(() => { mountNode!.querySelector<HTMLButtonElement>(".open-ext")!.click(); });
      expect(document.querySelector(".external-modal-dialog")).not.toBeNull();
      expect(mountNode!.querySelector(".the-world-pond-card")).not.toBeNull();
      pressKey(document, "Escape");
      expect(document.querySelector(".external-modal-dialog")).toBeNull();
      expect(mountNode!.querySelector(".the-world-pond-card")).not.toBeNull();
      pressKey(document, "Escape");
      expect(mountNode!.querySelector(".the-world-pond-card")).toBeNull();

      // Reopen + dismissAllLayers() closes pond card.
      act(() => { mountNode!.querySelector<HTMLButtonElement>(".open-pond")!.click(); });
      expect(mountNode!.querySelector(".the-world-pond-card")).not.toBeNull();
      act(() => { getController()!.dismissAllLayers(); });
      expect(mountNode!.querySelector(".the-world-pond-card")).toBeNull();
    });

    it(`closes representative TheWorld surfaces on dismissAllLayers and preserves 1-layer/2-layer Escape LIFO (${mode})`, () => {
      const { wrap, flushRaf, getController } = setupHost(withProvider);
      const deps = createStubDeps();

      // 1. WorldControlsGuide: single Escape (empty query), dismissAllLayers even with non-empty query.
      function GuideDismissHarness() {
        const [open, setOpen] = useState(true);
        return (
          <div className="the-world-root">
            <button type="button" className="reopen" onClick={() => setOpen(true)}>Reopen</button>
            <WorldControlsGuide open={open} locale="en" onClose={() => setOpen(false)} />
          </div>
        );
      }
      act(() => { root!.render(wrap(<GuideDismissHarness />)); });
      expect(mountNode!.querySelector(".the-world-guide-modal")).not.toBeNull();
      pressKey(document, "Escape");
      expect(mountNode!.querySelector(".the-world-guide-modal")).toBeNull();

      act(() => { mountNode!.querySelector<HTMLButtonElement>(".reopen")!.click(); });
      const guideSearch = mountNode!.querySelector<HTMLInputElement>(".the-world-guide-search-input")!;
      setInputValue(guideSearch, "walk");
      act(() => { getController()!.dismissAllLayers(); });
      expect(mountNode!.querySelector(".the-world-guide-modal")).toBeNull();

      // 2. WorldQuestBoardModal: single Escape, 2-layer LIFO with external modal, dismissAllLayers with focused input.
      function QuestBoardHarness() {
        const [open, setOpen] = useState(true);
        const [externalOpen, setExternalOpen] = useState(false);
        return (
          <div className="the-world-root">
            <button type="button" className="reopen" onClick={() => setOpen(true)}>Reopen</button>
            <button type="button" className="open-ext" onClick={() => setExternalOpen(true)}>Ext</button>
            {open ? (
              <WorldQuestBoardModal
                data={SAMPLE_QUEST_DATA}
                actors={[SAMPLE_ACTOR]}
                villages={[SAMPLE_VILLAGE]}
                deps={deps}
                onClose={() => setOpen(false)}
                onVisitCommodore={vi.fn()}
                onOpenDialogue={vi.fn()}
                onInspectObjective={vi.fn()}
              />
            ) : null}
            <ExternalBlockingModal open={externalOpen} onClose={() => setExternalOpen(false)} />
          </div>
        );
      }
      act(() => { root!.render(wrap(<QuestBoardHarness />)); });
      expect(mountNode!.querySelector(".the-world-quest-board")).not.toBeNull();
      pressKey(document, "Escape");
      expect(mountNode!.querySelector(".the-world-quest-board")).toBeNull();

      act(() => { mountNode!.querySelector<HTMLButtonElement>(".reopen")!.click(); });
      act(() => { mountNode!.querySelector<HTMLButtonElement>(".open-ext")!.click(); });
      expect(document.querySelector(".external-modal-dialog")).not.toBeNull();
      pressKey(document, "Escape");
      expect(document.querySelector(".external-modal-dialog")).toBeNull();
      expect(mountNode!.querySelector(".the-world-quest-board")).not.toBeNull();
      pressKey(document, "Escape");
      expect(mountNode!.querySelector(".the-world-quest-board")).toBeNull();

      act(() => { mountNode!.querySelector<HTMLButtonElement>(".reopen")!.click(); });
      const questInput = mountNode!.querySelector<HTMLInputElement>(".stub-quest-input");
      if (questInput) {
        act(() => { questInput.focus(); });
      }
      act(() => { getController()!.dismissAllLayers(); });
      expect(mountNode!.querySelector(".the-world-quest-board")).toBeNull();

      // 3. WorldMailPage: single Escape, 2-layer LIFO with external modal, dismissAllLayers with focused input.
      function MailboxDismissHarness() {
        const [open, setOpen] = useState(true);
        const [externalOpen, setExternalOpen] = useState(false);
        return (
          <div className="the-world-root">
            <button type="button" className="reopen" onClick={() => setOpen(true)}>Reopen</button>
            <button type="button" className="open-ext" onClick={() => setExternalOpen(true)}>Ext</button>
            <MailWindow
              open={open}
              locale="en"
              questData={SAMPLE_QUEST_DATA}
              snapshot={SAMPLE_SNAPSHOT}
              onClose={() => setOpen(false)}
            />
            <ExternalBlockingModal open={externalOpen} onClose={() => setExternalOpen(false)} />
          </div>
        );
      }
      act(() => { root!.render(wrap(<MailboxDismissHarness />)); });
      expect(mountNode!.querySelector('[data-testid="world-mail-list"]')).not.toBeNull();
      pressKey(document, "Escape");
      expect(mountNode!.querySelector('[data-testid="world-mail-list"]')).toBeNull();

      act(() => { mountNode!.querySelector<HTMLButtonElement>(".reopen")!.click(); });
      act(() => { mountNode!.querySelector<HTMLButtonElement>(".open-ext")!.click(); });
      pressKey(document, "Escape");
      expect(document.querySelector(".external-modal-dialog")).toBeNull();
      expect(mountNode!.querySelector('[data-testid="world-mail-list"]')).not.toBeNull();
      pressKey(document, "Escape");
      expect(mountNode!.querySelector('[data-testid="world-mail-list"]')).toBeNull();

      act(() => { mountNode!.querySelector<HTMLButtonElement>(".reopen")!.click(); });
      expect(mountNode!.querySelector('[data-testid="world-mail-list"]')).not.toBeNull();
      act(() => { getController()!.dismissAllLayers(); });
      expect(mountNode!.querySelector('[data-testid="world-mail-list"]')).toBeNull();

      // 4. WorldHud Tools popover: single Escape, 2-layer LIFO, overviewMode camera Escape order, dismissAllLayers.
      function HudPopoversHarness() {
        const rootRef = useRef<HTMLDivElement | null>(null);
        const falseRef = useRef(false);
        const nullTargetRef = useRef<null>(null);
        const [externalOpen, setExternalOpen] = useState(false);
        useWorldShortcuts({
          rootRef,
          controlsGuideOpenRef: falseRef,
          pondViewOpenRef: falseRef,
          activeInteractTargetRef: nullTargetRef,
          onToggleControlsGuide: vi.fn(),
          onCloseControlsGuide: vi.fn(),
          onTogglePondView: vi.fn(),
          onClosePondView: vi.fn(),
          onToggleDebugPanel: vi.fn(),
          onFocusNextUrgentActor: vi.fn(),
          onOpenMailbox: vi.fn(),
          onRingParadeBell: vi.fn(),
          onStartFishing: vi.fn(),
          onReelFishing: vi.fn(),
          onCancelFishing: vi.fn(),
        });
        return (
          <div ref={rootRef} className="the-world-root">
            <button type="button" className="open-ext" onClick={() => setExternalOpen(true)}>Ext</button>
            <WorldHud
              snapshot={SAMPLE_SNAPSHOT}
              locale="en"
              reducedMotion
              toastMessage={null}
              hideBottom
              onCreateCommodore={vi.fn()}
              onStatusBanner={vi.fn()}
            />
            <ExternalBlockingModal open={externalOpen} onClose={() => setExternalOpen(false)} />
          </div>
        );
      }

      act(() => { setToolsMenuOpen(true); });
      act(() => { root!.render(wrap(<HudPopoversHarness />)); });
      expect(mountNode!.querySelector(".the-world-tools-popover")).not.toBeNull();
      act(() => { getController()!.dismissAllLayers(); });
      expect(mountNode!.querySelector(".the-world-tools-popover")).toBeNull();

      // Tools popover while overviewMode is active: 1st Escape closes tools only, 2nd exits overviewMode.
      vi.useFakeTimers();
      try {
        act(() => { enterTheWorld({ reducedMotion: true }); });
        act(() => { vi.advanceTimersByTime(200); });
        act(() => { setOverviewMode(true); });
        act(() => { setToolsMenuOpen(true); });
        expect(mountNode!.querySelector(".the-world-tools-popover")).not.toBeNull();
        expect(getWorldStoreSnapshot().overviewMode).toBe(true);

        pressKey(document, "Escape");
        expect(mountNode!.querySelector(".the-world-tools-popover")).toBeNull();
        expect(getWorldStoreSnapshot().overviewMode).toBe(true);

        pressKey(document, "Escape");
        expect(getWorldStoreSnapshot().overviewMode).toBe(false);

        // Starlight flight Escape lands even when focusTimerOpen is docked, and open modals block HUD popovers (#7).
        act(() => {
          setFocusTimerOpen(true);
          setOverviewMode(true);
        });
        pressKey(document, "Escape");
        expect(getWorldStoreSnapshot().overviewMode).toBe(false);
        expect(getWorldStoreSnapshot().focusTimerOpen).toBe(true);
        act(() => { setFocusTimerOpen(false); });

        act(() => { openStandup("cmd-1"); });
        expect(getWorldStoreSnapshot().standupOpen).toBe(true);
        // Preserving standup during chat pops chat first on Escape, then standup on the next Escape.
        act(() => { openActorPanel("commodore:cmd-1", "chat", null, { preserveStandup: true }); });
        expect(getWorldStoreSnapshot().standupOpen).toBe(true);
        expect(getWorldStoreSnapshot().standupFocusedCommodoreId).toBe("cmd-1");
        expect(getWorldStoreSnapshot().interactionMode).toBe("chat");
        pressKey(document, "Escape");
        expect(getWorldStoreSnapshot().interactionMode).toBe("closed");
        expect(getWorldStoreSnapshot().standupOpen).toBe(true);
        expect(getWorldStoreSnapshot().standupFocusedCommodoreId).toBe("cmd-1");
        pressKey(document, "Escape");
        expect(getWorldStoreSnapshot().standupOpen).toBe(false);
        expect(getWorldStoreSnapshot().standupFocusedCommodoreId).toBeNull();

        act(() => { openStandup("cmd-1"); });
        act(() => { openActorPanel("commodore:cmd-1", "chat", null); });
        expect(getWorldStoreSnapshot().standupOpen).toBe(false);
        act(() => { closeActorInteraction(); });

        act(() => { openStandup("cmd-1"); });
        expect(getWorldStoreSnapshot().standupOpen).toBe(true);
        act(() => { openWarRoom(); });
        expect(getWorldStoreSnapshot().standupOpen).toBe(false);
        expect(getWorldStoreSnapshot().standupFocusedCommodoreId).toBeNull();
        act(() => {
          setToolsMenuOpen(true);
        });
        expect(getWorldStoreSnapshot().toolsMenuOpen).toBe(false);
        act(() => { closeWarRoom(); });
      } finally {
        vi.useRealTimers();
      }

      // Opening District Inspector clears an active standup session, and opening tools popover closes District Inspector.
      act(() => { openStandup("cmd-1"); });
      expect(getWorldStoreSnapshot().standupOpen).toBe(true);
      act(() => { selectDistrict(SAMPLE_DISTRICT.id); });
      expect(getWorldStoreSnapshot().standupOpen).toBe(false);
      expect(getWorldStoreSnapshot().selectedDistrictId).toBe(SAMPLE_DISTRICT.id);
      act(() => { setToolsMenuOpen(true); });
      expect(getWorldStoreSnapshot().selectedDistrictId).toBeNull();
      expect(mountNode!.querySelector(".the-world-tools-popover")).not.toBeNull();
      pressKey(document, "Escape");
      expect(mountNode!.querySelector(".the-world-tools-popover")).toBeNull();
      expect(getWorldStoreSnapshot().toolsMenuOpen).toBe(false);

      act(() => { setToolsMenuOpen(true); });
      act(() => { mountNode!.querySelector<HTMLButtonElement>(".open-ext")!.click(); });
      expect(document.querySelector(".external-modal-dialog")).not.toBeNull();
      expect(mountNode!.querySelector(".the-world-tools-popover")).not.toBeNull();
      pressKey(document, "Escape");
      expect(document.querySelector(".external-modal-dialog")).toBeNull();
      expect(mountNode!.querySelector(".the-world-tools-popover")).not.toBeNull();
      pressKey(document, "Escape");
      expect(mountNode!.querySelector(".the-world-tools-popover")).toBeNull();

      act(() => { setToolsMenuOpen(true); });
      expect(mountNode!.querySelector(".the-world-tools-popover")).not.toBeNull();
      act(() => { getController()!.dismissAllLayers(); });
      expect(mountNode!.querySelector(".the-world-tools-popover")).toBeNull();
      expect(getWorldStoreSnapshot().toolsMenuOpen).toBe(false);

      // 5. WorldWarRoom with focused non-empty search query closes immediately on dismissAllLayers().
      function WarRoomDismissHarness() {
        const [open, setOpen] = useState(true);
        if (!open) return null;
        return (
          <WorldWarRoom
            snapshot={SAMPLE_SNAPSHOT}
            locale="en"
            onClose={() => setOpen(false)}
            onRallyAll={vi.fn()}
            onVisitVillage={vi.fn()}
          />
        );
      }
      act(() => { root!.render(wrap(<WarRoomDismissHarness />)); });
      const wrInput = mountNode!.querySelector<HTMLInputElement>(
        '.the-world-war-room [data-testid="world-war-room-commodore-search"]',
      )!;
      setInputValue(wrInput, "Alpha");
      act(() => { wrInput.focus(); });
      act(() => { getController()!.dismissAllLayers(); });
      expect(mountNode!.querySelector(".the-world-war-room")).toBeNull();

      // 6. WorldChatLog search bar with focused non-empty query closes immediately on dismissAllLayers() without refocusing composer.
      act(() => { activateChat(); });
      act(() => {
        root!.render(wrap(
          <div className="the-world-root">
            <WorldChatLog actors={[SAMPLE_ACTOR]} feed={[]} deps={deps} onStatusBanner={vi.fn()} />
          </div>,
        ));
      });
      flushRaf();
      pressKey(document, "f", { code: "KeyF", ctrlKey: true });
      flushRaf();
      const chatSearch = mountNode!.querySelector<HTMLInputElement>(".the-world-chat-search-input")!;
      setInputValue(chatSearch, "hello");
      act(() => { chatSearch.focus(); });
      act(() => { getController()!.dismissAllLayers(); });
      flushRaf();
      expect(mountNode!.querySelector(".the-world-chat-search-bar")).toBeNull();
      const chatComposer = mountNode!.querySelector<HTMLTextAreaElement>(".the-world-chat-input")!;
      expect(document.activeElement).not.toBe(chatComposer);
    });

    it(`handles WorldPanelModal tabless console drawer, jump picker mutual exclusion, Escape LIFO, status filtering, and draft guard (${mode})`, () => {
      const { wrap, flushRaf } = setupHost(withProvider);
      const renderedConvCalls: Array<{ readonly actorId: string; readonly initialIntent?: string | null | undefined; readonly inspectedObjectiveId?: string | null | undefined }> = [];
      let hiddenDraftCommodoreId: string | null = null;
      const draftListeners = new Set<() => void>();
      const baseDeps = createStubDeps();
      let ephemeralSettingValue = "";
      const deps: TheWorldClientDeps = {
        ...baseDeps,
        hasCommodoreChatDraft: (commodoreId) => commodoreId === hiddenDraftCommodoreId,
        subscribeCommodoreChatDraft: (_commodoreId, listener) => {
          draftListeners.add(listener);
          return () => { draftListeners.delete(listener); };
        },
        renderActorConversation: (props) => {
          renderedConvCalls.push({
            actorId: props.actor.id,
            initialIntent: props.initialIntent,
            inspectedObjectiveId: props.inspectedObjectiveId,
          });
          return (
            <div className="stub-console-drawer-body">
              <div className="objectives-commodore-composer">
                <div
                  className="objectives-commodore-composer-input"
                  contentEditable
                  suppressContentEditableWarning
                >
                  Quoted draft text
                </div>
              </div>
              {ephemeralSettingValue ? <input type="text" defaultValue={ephemeralSettingValue} /> : null}
            </div>
          );
        },
      };
      const actors: WorldActorSpec[] = [
        { ...SAMPLE_ACTOR, id: "commodore:cmd-1", commodoreId: "cmd-1", name: "Tori", state: "decision", workStep: "edit", needsAttention: true, askCount: 1, theaterLabels: ["nebula-kit"] },
        { ...SAMPLE_ACTOR, id: "commodore:cmd-2", commodoreId: "cmd-2", name: "Mongi", state: "running", needsAttention: false, askCount: 0, theaterLabels: ["meadow-arcade"] },
        { ...SAMPLE_ACTOR, id: "commodore:cmd-3", commodoreId: "cmd-3", name: "Gureumi", state: "idle", needsAttention: false, askCount: 0, theaterLabels: ["cloud-docs"] },
      ];
      const switched: Array<{ readonly id: string; readonly mode: string }> = [];

      function JumpPickerHarness() {
        const store = useWorldStore();
        const [activeId, setActiveId] = useState("commodore:cmd-2");
        const activeActor = actors.find((a) => a.id === activeId) ?? actors[0]!;
        const panelMode =
          store.interactionMode === "chat"
          || store.interactionMode === "goals"
          || store.interactionMode === "info"
          || store.interactionMode === "settings"
            ? store.interactionMode
            : null;
        return (
          <div className="the-world-root">
            {panelMode ? (
              <WorldPanelModal
                actor={activeActor}
                actors={actors}
                mode={panelMode}
                inspectedObjectiveId={store.inspectedObjectiveId}
                deps={deps}
                onSwitchActor={(next, nextMode) => {
                  switched.push({ id: next.id, mode: nextMode });
                  setActiveId(next.id);
                }}
              />
            ) : null}
          </div>
        );
      }

      act(() => { openActorPanel("commodore:cmd-2", "info", null); });
      act(() => { root!.render(wrap(<JumpPickerHarness />)); });

      // Tab bar is completely removed; "info" maps to neural-map intent on the unified Console conversation host.
      expect(mountNode!.querySelectorAll('.the-world-drawer [role="tab"]').length).toBe(0);
      expect(renderedConvCalls[renderedConvCalls.length - 1]).toEqual({
        actorId: "commodore:cmd-2",
        initialIntent: "map",
        inspectedObjectiveId: null,
      });

      // Opening jump picker closes open HUD tools menu (mutual exclusion).
      const trigger = mountNode!.querySelector<HTMLButtonElement>('[data-testid="world-drawer-name-jump-trigger"]')!;
      act(() => { setToolsMenuOpen(true); });
      expect(getWorldStoreSnapshot().toolsMenuOpen).toBe(true);
      act(() => { trigger.click(); });
      flushRaf();
      expect(getWorldStoreSnapshot().toolsMenuOpen).toBe(false);
      expect(mountNode!.querySelector('[data-testid="world-drawer-jump-popover"]')).not.toBeNull();

      // Opening HUD tools menu while jump picker is open auto-closes jump picker (no overlap).
      act(() => { setToolsMenuOpen(true); });
      expect(mountNode!.querySelector('[data-testid="world-drawer-jump-popover"]')).toBeNull();

      // Re-open via header name trigger, verify dual attention+working filter inclusion, search, and Escape LIFO.
      act(() => {
        mountNode!.querySelector<HTMLButtonElement>('[data-testid="world-drawer-name-jump-trigger"]')!.click();
      });
      flushRaf();
      expect(getWorldStoreSnapshot().toolsMenuOpen).toBe(false);
      expect(mountNode!.querySelectorAll('[data-testid^="world-drawer-jump-item-"]').length).toBe(3);

      act(() => {
        mountNode!.querySelector<HTMLButtonElement>('[data-testid="world-drawer-jump-filter-attention"]')!.click();
      });
      expect(mountNode!.querySelectorAll('[data-testid^="world-drawer-jump-item-"]').length).toBe(1);
      expect(mountNode!.querySelector('[data-testid="world-drawer-jump-item-cmd-1"]')).not.toBeNull();

      act(() => {
        mountNode!.querySelector<HTMLButtonElement>('[data-testid="world-drawer-jump-filter-working"]')!.click();
      });
      expect(mountNode!.querySelectorAll('[data-testid^="world-drawer-jump-item-"]').length).toBe(2);
      expect(mountNode!.querySelector('[data-testid="world-drawer-jump-item-cmd-1"]')).not.toBeNull();
      expect(mountNode!.querySelector('[data-testid="world-drawer-jump-item-cmd-2"]')).not.toBeNull();

      act(() => {
        mountNode!.querySelector<HTMLButtonElement>('[data-testid="world-drawer-jump-filter-all"]')!.click();
      });
      const searchInput = mountNode!.querySelector<HTMLInputElement>('[data-testid="world-drawer-jump-search"]')!;
      setInputValue(searchInput, "cloud");
      expect(mountNode!.querySelectorAll('[data-testid^="world-drawer-jump-item-"]').length).toBe(1);
      expect(mountNode!.querySelector('[data-testid="world-drawer-jump-item-cmd-3"]')).not.toBeNull();

      // 1st Escape clears query; 2nd Escape closes jump popover only (drawer stays open).
      pressKey(searchInput, "Escape");
      expect(searchInput.value).toBe("");
      expect(mountNode!.querySelector('[data-testid="world-drawer-jump-popover"]')).not.toBeNull();
      pressKey(searchInput, "Escape");
      expect(mountNode!.querySelector('[data-testid="world-drawer-jump-popover"]')).toBeNull();
      expect(mountNode!.querySelector(".the-world-drawer")).not.toBeNull();

      // Re-open and 1-click jump to cmd-3 switches in unified "chat" mode.
      act(() => { trigger.click(); });
      flushRaf();
      act(() => {
        mountNode!.querySelector<HTMLButtonElement>('[data-testid="world-drawer-jump-item-cmd-3"]')!.click();
      });
      expect(switched[switched.length - 1]).toEqual({ id: "commodore:cmd-3", mode: "chat" });

      // Persisted Commodore chat draft does NOT block commodore switching or drawer close.
      act(() => {
        hiddenDraftCommodoreId = "cmd-3";
        for (const listener of draftListeners) listener();
      });
      expect(mountNode!.querySelector<HTMLElement>(".the-world-drawer")?.dataset.visibleChatDraft).toBe("true");
      const switchedCountBefore = switched.length;
      act(() => {
        mountNode!.querySelector<HTMLButtonElement>('[data-testid="world-drawer-name-jump-trigger"]')!.click();
      });
      flushRaf();
      act(() => {
        mountNode!.querySelector<HTMLButtonElement>('[data-testid="world-drawer-jump-item-cmd-1"]')!.click();
      });
      expect(switched.length).toBe(switchedCountBefore + 1);
      expect(switched[switched.length - 1]).toEqual({ id: "commodore:cmd-1", mode: "chat" });

      // Ephemeral unsaved non-composer field still blocks closing.
      act(() => {
        ephemeralSettingValue = "Unsaved description edit";
        hiddenDraftCommodoreId = null;
        openActorPanel("commodore:cmd-1", "info", null);
      });
      const closeBtn = mountNode!.querySelector<HTMLButtonElement>('.the-world-drawer button[aria-label="Close panel"]')
        ?? mountNode!.querySelector<HTMLButtonElement>(".the-world-drawer .the-world-drawer-controls > .the-world-btn.is-icon-only:last-child");
      expect(closeBtn).not.toBeNull();
      act(() => {
        closeBtn!.click();
      });
      expect(mountNode!.querySelector(".the-world-drawer")).not.toBeNull();

      // Clearing the ephemeral field allows closing cleanly even with a persisted Commodore composer draft.
      act(() => {
        ephemeralSettingValue = "";
        hiddenDraftCommodoreId = "cmd-1";
        for (const listener of draftListeners) listener();
        openActorPanel("commodore:cmd-1", "chat", null);
      });
      const closeBtnInChat = mountNode!.querySelector<HTMLButtonElement>(".the-world-drawer .the-world-drawer-controls > .the-world-btn.is-icon-only:last-child")!;
      act(() => {
        closeBtnInChat.click();
      });
      expect(mountNode!.querySelector(".the-world-drawer")).toBeNull();
    });
  }
});

describe("WorldChatLog @mention picker contract", () => {
  it("shows live status dots and shared theater groups, inserts shared chip without auto-send, dedupes delivery, and preserves @all", async () => {
    const { wrap, flushRaf } = setupHost(true);
    const deps = createStubDeps();
    const sendToCommodore = deps.sendMessageToCommodore as ReturnType<typeof vi.fn>;

    const actors: WorldActorSpec[] = [
      { ...SAMPLE_ACTOR, id: "commodore:cmd-1", commodoreId: "cmd-1", name: "토리", state: "awaiting", needsAttention: true },
      { ...SAMPLE_ACTOR, id: "commodore:cmd-2", commodoreId: "cmd-2", name: "보리", state: "running", workStep: "edit", tone: "teal" },
      { ...SAMPLE_ACTOR, id: "commodore:cmd-3", commodoreId: "cmd-3", name: "꽃이", state: "idle", tone: "rose" },
      { ...SAMPLE_ACTOR, id: "commodore:cmd-4", commodoreId: "cmd-4", name: "몽이", state: "idle", tone: "cerulean" },
    ];
    const sharedTheaters: WorldUniqueTheaterEntry[] = [
      {
        theaterId: "th-nebula",
        label: "nebula-design-kit",
        status: "available",
        tone: "plum",
        tier: 4,
        fileCount: 80,
        dirCount: 12,
        totalEntries: 92,
        truncated: false,
        metricsLoaded: true,
        isShared: true,
        linkedObjectives: [],
        needsAttention: true,
        activeWorkStep: "edit",
        hasError: false,
        owners: [
          { commodoreId: "cmd-1", commodoreName: "토리", villageId: "v-1", villageTone: "amber", villageX: 0, villageZ: 0, districtId: "d-1", district: SAMPLE_DISTRICT, village: SAMPLE_VILLAGE },
          { commodoreId: "cmd-2", commodoreName: "보리", villageId: "v-2", villageTone: "teal", villageX: 0, villageZ: 0, districtId: "d-2", district: SAMPLE_DISTRICT, village: SAMPLE_VILLAGE },
          { commodoreId: "cmd-3", commodoreName: "꽃이", villageId: "v-3", villageTone: "rose", villageX: 0, villageZ: 0, districtId: "d-3", district: SAMPLE_DISTRICT, village: SAMPLE_VILLAGE },
        ],
      },
    ];

    act(() => { activateChat(); });
    act(() => {
      root!.render(wrap(
        <div className="the-world-root">
          <WorldChatLog actors={actors} sharedTheaters={sharedTheaters} feed={[]} deps={deps} onStatusBanner={vi.fn()} />
        </div>,
      ));
    });
    flushRaf();

    const atBtn = mountNode!.querySelector<HTMLButtonElement>(".the-world-chat-at-btn")!;
    act(() => { atBtn.click(); });
    flushRaf();

    // 1. Live actor status dots + shared theater group appear in @ popover.
    expect(mountNode!.querySelector('[data-mention-kind="actor"][data-actor-id="commodore:cmd-1"][data-status="attention"]')).not.toBeNull();
    expect(mountNode!.querySelector('[data-mention-kind="actor"][data-actor-id="commodore:cmd-2"][data-status="working"]')).not.toBeNull();
    expect(mountNode!.querySelector('[data-mention-kind="actor"][data-actor-id="commodore:cmd-3"][data-status="idle"]')).not.toBeNull();

    const sharedOpt = mountNode!.querySelector<HTMLButtonElement>('[data-mention-kind="shared"][data-shared-theater-id="th-nebula"]')!;
    expect(sharedOpt).not.toBeNull();

    // 2. Selecting shared theater inserts one shared chip with ZERO auto-send.
    act(() => { sharedOpt.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true })); });
    flushRaf();
    expect(sendToCommodore).not.toHaveBeenCalled();
    expect(mountNode!.querySelectorAll(".the-world-chat-mention-chip.is-shared")).toHaveLength(1);
    expect(mountNode!.querySelector('.the-world-chat-mention-chip.is-shared[data-shared-theater-id="th-nebula"]')).not.toBeNull();

    // 3. Combining shared chip + overlapping individual actor chip and sending dedupes to the 3 owners only.
    const input = mountNode!.querySelector<HTMLTextAreaElement>(".the-world-chat-input")!;
    setInputValue(input, "@토리");
    const toriOpt = mountNode!.querySelector<HTMLButtonElement>('[data-mention-kind="actor"][data-actor-id="commodore:cmd-1"]')!;
    act(() => { toriOpt.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true })); });
    flushRaf();
    expect(sendToCommodore).not.toHaveBeenCalled();

    setInputValue(input, "디자인 토큰 점검 부탁");
    const sendBtn = mountNode!.querySelector<HTMLButtonElement>(".the-world-chat-send")!;
    await act(async () => { sendBtn.click(); });
    expect(sendToCommodore.mock.calls.map((c) => c[0])).toEqual(["cmd-1", "cmd-2", "cmd-3"]);
    expect(sendToCommodore.mock.calls.every((c) => c[1] === "디자인 토큰 점검 부탁")).toBe(true);

    // 4. Existing @all broadcast still sends to all 4 commodores.
    sendToCommodore.mockClear();
    setInputValue(input, "@all");
    const allOpt = mountNode!.querySelector<HTMLButtonElement>('[data-mention-kind="broadcast"]')!;
    act(() => { allOpt.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true })); });
    flushRaf();
    expect(sendToCommodore).not.toHaveBeenCalled();
    setInputValue(input, "전체 브리핑");
    await act(async () => { sendBtn.click(); });
    expect(sendToCommodore.mock.calls.map((c) => c[0])).toEqual(["cmd-1", "cmd-2", "cmd-3", "cmd-4"]);
  });

  it("treats Shift+Enter as newline, Enter as send, preserves IME composition, and gates ArrowUp history to the first line", async () => {
    const { wrap, flushRaf } = setupHost(true);
    const sendToCommodore = vi.fn(async () => ({ ok: true as const }));
    const deps: TheWorldClientDeps = {
      ...createStubDeps(),
      sendMessageToCommodore: sendToCommodore,
    };
    const actors: WorldActorSpec[] = [
      { ...SAMPLE_ACTOR, id: "commodore:cmd-1", commodoreId: "cmd-1", name: "보리" },
    ];
    act(() => {
      activateChat();
      root!.render(wrap(
        <WorldChatLog
          actors={actors}
          deps={deps}
          onStatusBanner={() => {}}
          onExecuteSlashCommand={() => true}
        />,
      ));
    });
    flushRaf();

    const input = mountNode!.querySelector<HTMLTextAreaElement>(".the-world-chat-input")!;
    expect(input.tagName).toBe("TEXTAREA");
    act(() => { input.focus(); });

    // 1. Shift+Enter does not preventDefault or send, while plain Enter sends multiline text.
    setInputValue(input, "@보리 첫째 줄");
    const shiftEnter = new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true });
    act(() => { input.dispatchEvent(shiftEnter); });
    expect(shiftEnter.defaultPrevented).toBe(false);
    expect(sendToCommodore).not.toHaveBeenCalled();

    // Composing Enter does not send either.
    const composingEnter = new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true });
    act(() => { input.dispatchEvent(composingEnter); });
    expect(composingEnter.defaultPrevented).toBe(false);
    expect(sendToCommodore).not.toHaveBeenCalled();

    setInputValue(input, "@보리 첫째 줄\n둘째 줄");
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(sendToCommodore).toHaveBeenCalledTimes(1);
    expect(sendToCommodore).toHaveBeenCalledWith("cmd-1", "첫째 줄\n둘째 줄");
    expect(input.value).toBe("");

    // Send a second single-line message so sent history has 2 entries.
    sendToCommodore.mockClear();
    setInputValue(input, "@보리 이전 질문");
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(sendToCommodore).toHaveBeenCalledWith("cmd-1", "이전 질문");
    expect(input.value).toBe("");

    // 2. ArrowUp recalls latest history on empty draft (first line), and next ArrowUp on single line recalls older multiline message.
    pressKey(input, "ArrowUp");
    expect(input.value).toBe("이전 질문");
    input.setSelectionRange(input.value.length, input.value.length);
    pressKey(input, "ArrowUp");
    expect(input.value).toBe("첫째 줄\n둘째 줄");

    // 3. When caret is on line 2 of the multiline message, ArrowUp does NOT overwrite draft with history.
    input.setSelectionRange(input.value.length, input.value.length);
    const arrowUpLine2 = new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true });
    act(() => { input.dispatchEvent(arrowUpLine2); });
    expect(arrowUpLine2.defaultPrevented).toBe(false);
    expect(input.value).toBe("첫째 줄\n둘째 줄");

    // When caret moves to line 1, ArrowUp is intercepted for history navigation (stays clamped at oldest entry).
    input.setSelectionRange(2, 2);
    const arrowUpLine1 = new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true });
    act(() => { input.dispatchEvent(arrowUpLine1); });
    expect(arrowUpLine1.defaultPrevented).toBe(true);
  });
});

describe("World drawer composer auto-focus contract", () => {
  it("focuses embedded composer on commodore/commander/taskforce open, switch, and re-select, while leaving non-input surfaces untouched", async () => {
    const { wrap, flushRaf } = setupHost(true);
    const actors: WorldActorSpec[] = [
      { ...SAMPLE_ACTOR, id: "commodore:cmd-1", commodoreId: "cmd-1", name: "Tori" },
      { ...SAMPLE_ACTOR, id: "commodore:cmd-2", commodoreId: "cmd-2", name: "Mongi" },
    ];
    let taskforceLoaded = false;

    const deps: TheWorldClientDeps = {
      ...createStubDeps(),
      renderActorConversation: ({ actor, inspectedObjectiveId, initialIntent }) => {
        if (initialIntent === "map") {
          return (
            <div className="the-world-real-chat-host" data-role={actor.role}>
              <button type="button" className="stub-non-input-btn">View</button>
            </div>
          );
        }
        if (inspectedObjectiveId) {
          return (
            <div className="the-world-real-chat-host" data-role="commander">
              <textarea
                key={inspectedObjectiveId}
                className="fc-composer-input group-composer-input"
                data-testid={`commander-input-${inspectedObjectiveId}`}
                defaultValue=""
              />
            </div>
          );
        }
        return (
          <div className="the-world-real-chat-host" data-role="commodore">
            <div
              key={actor.id}
              className="fc-composer-input objectives-commodore-composer-input"
              data-testid={`commodore-input-${actor.id}`}
              contentEditable="true"
              suppressContentEditableWarning
              tabIndex={0}
            />
          </div>
        );
      },
      renderTaskforceConversation: ({ taskforceId }) => (
        <div className="the-world-real-chat-host" data-role="taskforce">
          {taskforceLoaded ? (
            <div
              key={taskforceId}
              className="fc-composer-input objectives-commodore-composer-input"
              data-testid={`taskforce-input-${taskforceId}`}
              contentEditable="true"
              suppressContentEditableWarning
              tabIndex={0}
            />
          ) : (
            <span className="stub-tf-loading">Loading…</span>
          )}
        </div>
      ),
    };

    const deletedTaskforces: string[] = [];

    function DrawerFocusHarness({
      externalModalOpen = false,
      tfLoaded = false,
      tfRemoved = false,
      tfPaused = false,
    }: {
      readonly externalModalOpen?: boolean;
      readonly tfLoaded?: boolean;
      readonly tfRemoved?: boolean;
      readonly tfPaused?: boolean;
    }) {
      taskforceLoaded = tfLoaded;
      const store = useWorldStore();
      const activeActor = actors.find((a) => a.id === store.selectedActorId) ?? null;
      const panelMode =
        store.interactionMode === "chat"
        || store.interactionMode === "goals"
        || store.interactionMode === "info"
        || store.interactionMode === "settings"
          ? store.interactionMode
          : null;
      return (
        <>
          <div className="the-world-root">
            {panelMode && activeActor ? (
              <WorldPanelModal
                actor={activeActor}
                actors={actors}
                mode={panelMode}
                inspectedObjectiveId={store.inspectedObjectiveId}
                deps={deps}
                onSwitchActor={(next, nextMode) => openActorPanel(next.id, nextMode, null)}
              />
            ) : null}
            {store.activeRoundtableTaskforceId ? (
              <WorldRoundtableDrawer
                taskforceId={store.activeRoundtableTaskforceId}
                live={{
                  id: store.activeRoundtableTaskforceId,
                  name: `TF ${store.activeRoundtableTaskforceId}`,
                  topic: "",
                  memberCommodoreIds: ["cmd-1", "cmd-2"],
                  judgingCommodoreIds: tfPaused ? ["cmd-1"] : [],
                  chainPaused: tfPaused,
                  chainCount: tfPaused ? 15 : 0,
                  loaded: tfLoaded,
                  error: false,
                  removed: tfRemoved,
                  latestEntry: null,
                  recentEntries: [],
                }}
                deps={deps}
                onSelectCommodore={() => undefined}
                onOpenObjective={() => undefined}
                onDeleteTaskforce={() => deletedTaskforces.push(store.activeRoundtableTaskforceId!)}
                onClose={() => closeActorInteraction()}
              />
            ) : null}
          </div>
          {externalModalOpen ? (
            <div role="dialog" aria-modal="true" className="external-modal-stub">
              <button type="button" className="external-modal-btn">OK</button>
            </div>
          ) : null}
        </>
      );
    }

    // 1. Commodore open focuses its composer; switching while open transfers focus to target composer.
    act(() => { openActorPanel("commodore:cmd-1", "chat", null); });
    act(() => { root!.render(wrap(<DrawerFocusHarness />)); });
    flushRaf();
    const cmd1Input = mountNode!.querySelector<HTMLElement>('[data-testid="commodore-input-commodore:cmd-1"]')!;
    expect(document.activeElement).toBe(cmd1Input);

    // 1st Escape blurs without closing; re-selecting same commodore re-focuses via drawerFocusSeq
    // and collapses caret to the end of a saved draft even if focus() places a start selection.
    // jsdom does not implement HTMLElement.prototype.isContentEditable for contenteditable="true".
    Object.defineProperty(cmd1Input, "isContentEditable", { value: true, configurable: true });
    cmd1Input.textContent = "saved draft";
    const onCmd1Focus = () => {
      const sel = window.getSelection();
      if (!sel || !cmd1Input.firstChild) return;
      const startRange = document.createRange();
      startRange.setStart(cmd1Input.firstChild, 0);
      startRange.collapse(true);
      sel.removeAllRanges();
      sel.addRange(startRange);
    };
    cmd1Input.addEventListener("focus", onCmd1Focus);
    pressKey(cmd1Input, "Escape");
    expect(document.activeElement).not.toBe(cmd1Input);
    expect(mountNode!.querySelector(".the-world-drawer")).not.toBeNull();

    act(() => { openActorPanel("commodore:cmd-1", "chat", null); });
    flushRaf();
    cmd1Input.removeEventListener("focus", onCmd1Focus);
    expect(document.activeElement).toBe(cmd1Input);
    const caretSel = window.getSelection();
    expect(caretSel?.rangeCount).toBe(1);
    const caretRange = caretSel!.getRangeAt(0);
    expect(caretRange.collapsed).toBe(true);
    expect(caretRange.startContainer).toBe(cmd1Input);
    expect(caretRange.startOffset).toBe(cmd1Input.childNodes.length);

    // Switching to cmd-2 while drawer stays mounted moves focus to cmd-2 composer.
    act(() => { openActorPanel("commodore:cmd-2", "chat", null); });
    flushRaf();
    const cmd2Input = mountNode!.querySelector<HTMLElement>('[data-testid="commodore-input-commodore:cmd-2"]')!;
    expect(document.activeElement).toBe(cmd2Input);

    // Drilling down to an objective focuses commander textarea; returning focuses commodore composer.
    act(() => { setInspectedObjectiveId("obj-42"); });
    flushRaf();
    const objInput = mountNode!.querySelector<HTMLTextAreaElement>('[data-testid="commander-input-obj-42"]')!;
    expect(document.activeElement).toBe(objInput);

    act(() => { setInspectedObjectiveId(null); });
    flushRaf();
    expect(document.activeElement).toBe(
      mountNode!.querySelector<HTMLElement>('[data-testid="commodore-input-commodore:cmd-2"]'),
    );

    // 2. Non-input mode ("info") and external blocking modal do NOT steal focus.
    const sentinel = document.createElement("button");
    document.body.appendChild(sentinel);
    try {
      sentinel.focus();
      act(() => { openActorPanel("commodore:cmd-1", "info", null); });
      flushRaf();
      expect(document.activeElement).toBe(sentinel);

      act(() => { root!.render(wrap(<DrawerFocusHarness externalModalOpen />)); });
      act(() => { openActorPanel("commodore:cmd-1", "chat", null); });
      flushRaf();
      expect(document.activeElement).toBe(sentinel);
    } finally {
      sentinel.remove();
    }

    // 3. Taskforce drawer waits for async composer mount, switches taskforce while open, and skips removed state.
    act(() => { root!.render(wrap(<DrawerFocusHarness tfLoaded={false} />)); });
    act(() => { openRoundtableMeeting("tf-1"); });
    flushRaf();
    expect(mountNode!.querySelector('[data-testid="taskforce-input-tf-1"]')).toBeNull();

    await act(async () => {
      root!.render(wrap(<DrawerFocusHarness tfLoaded={true} />));
      await Promise.resolve();
    });
    flushRaf();
    const tf1Input = mountNode!.querySelector<HTMLElement>('[data-testid="taskforce-input-tf-1"]')!;
    expect(document.activeElement).toBe(tf1Input);

    act(() => { openRoundtableMeeting("tf-2"); });
    flushRaf();
    const tf2Input = mountNode!.querySelector<HTMLElement>('[data-testid="taskforce-input-tf-2"]')!;
    expect(document.activeElement).toBe(tf2Input);

    // U2: chain-paused roundtable drawer shows paused status (never decision/working even with stale judging).
    act(() => { root!.render(wrap(<DrawerFocusHarness tfLoaded={true} tfPaused={true} />)); });
    const pausedStatus = mountNode!.querySelector<HTMLElement>('[data-testid="world-roundtable-drawer-status"]');
    expect(pausedStatus?.getAttribute("data-status")).toBe("paused");
    expect(pausedStatus?.textContent?.trim()).toBe("Discussion paused");
    act(() => { root!.render(wrap(<DrawerFocusHarness tfLoaded={true} tfPaused={false} />)); });

    // U1: roundtable drawer isolates destructive delete inside the overflow menu with Escape LIFO.
    expect(mountNode!.querySelector('[data-testid="world-roundtable-delete-item"]')).toBeNull();
    act(() => {
      mountNode!.querySelector<HTMLButtonElement>('[data-testid="world-roundtable-more-btn"]')!.click();
    });
    expect(mountNode!.querySelector('[data-testid="world-roundtable-more-menu"]')).not.toBeNull();
    // Escape closes the overflow menu first while keeping the drawer open.
    pressKey(mountNode!.querySelector<HTMLElement>('[data-testid="world-roundtable-more-menu"]')!, "Escape");
    expect(mountNode!.querySelector('[data-testid="world-roundtable-more-menu"]')).toBeNull();
    expect(mountNode!.querySelector(".the-world-roundtable-drawer")).not.toBeNull();
    act(() => {
      mountNode!.querySelector<HTMLButtonElement>('[data-testid="world-roundtable-more-btn"]')!.click();
    });
    act(() => {
      mountNode!.querySelector<HTMLButtonElement>('[data-testid="world-roundtable-delete-item"]')!.click();
    });
    expect(deletedTaskforces).toEqual(["tf-2"]);

    act(() => { root!.render(wrap(<DrawerFocusHarness tfLoaded={true} tfRemoved={true} />)); });
    act(() => { openRoundtableMeeting("tf-removed"); });
    flushRaf();
    expect(mountNode!.querySelector('[data-testid^="taskforce-input-"]')).toBeNull();

    // During standup, 1st Escape from the auto-focused persisted commodore composer closes chat and keeps standup open.
    act(() => { openStandup("cmd-1"); });
    act(() => { openActorPanel("commodore:cmd-1", "chat", null, { preserveStandup: true }); });
    flushRaf();
    const standupCmd1Input = mountNode!.querySelector<HTMLElement>('[data-testid="commodore-input-commodore:cmd-1"]')!;
    Object.defineProperty(standupCmd1Input, "isContentEditable", { value: true, configurable: true });
    expect(document.activeElement).toBe(standupCmd1Input);
    pressKey(standupCmd1Input, "Escape");
    expect(getWorldStoreSnapshot().interactionMode).toBe("closed");
    expect(getWorldStoreSnapshot().standupOpen).toBe(true);
    expect(getWorldStoreSnapshot().standupFocusedCommodoreId).toBe("cmd-1");
    expect(mountNode!.querySelector(".the-world-drawer")).toBeNull();

    // U2: roundtable popover renders paused badge consistently and suppresses deliberating badge when chainPaused.
    act(() => {
      root!.render(wrap(
        <WorldRoundtablePopover
          open
          taskforces={[
            {
              id: "tf-paused",
              name: "일시정지 원탁",
              topic: "연쇄 일시정지",
              memberCommodoreIds: ["cmd-1", "cmd-2"],
              judgingCount: 2,
              chainPaused: true,
              previewText: null,
            },
          ]}
          actors={actors}
          activeTaskforceId={null}
          locale="ko"
          onOpenTaskforce={() => undefined}
          onOpenWarRoom={() => undefined}
          onClose={() => undefined}
        />,
      ));
    });
    const popoverPaused = mountNode!.querySelector('[data-testid="world-roundtable-paused-badge"]');
    expect(popoverPaused?.textContent?.trim()).toBe("토론 일시정지");
    expect(mountNode!.querySelector(".the-world-roundtable-badge.is-judging")).toBeNull();
  });

  it("routes Quest Board, Trophy Hall, and completed Mailbox detail actions to Console sections while keeping dialogue actions intact", () => {
    const { wrap } = setupHost(true);
    const mount = mountNode!;
    const detailCalls: WorldSurfaceObjectiveDetailRequest[] = [];
    const dialogueCalls: string[] = [];
    const closeMailbox = vi.fn();
    const deps = createStubDeps();
    const actor: WorldActorSpec = {
      ...SAMPLE_ACTOR,
      id: "commodore:cmd-1",
      commodoreId: "cmd-1",
      name: "Tori",
    };
    const questData: WorldQuestBoardData = {
      asks: [
        {
          id: "cmd-1:ask-1",
          askId: "ask-1",
          objectiveId: "obj-active",
          commodoreId: "cmd-1",
          commodoreActorId: "commodore:cmd-1",
          commodoreName: "Tori",
          commodoreTone: "amber",
          reason: "Need scope decision",
          firstQuestion: "Keep cache 7 days?",
          questionCount: 1,
          at: 1000,
        },
      ],
      pendingApprovalsCount: 0,
      pendingApprovals: [],
      reviewMissions: [
        {
          id: "objective:obj-review",
          objectiveId: "obj-review",
          title: "Review Retry Policy",
          commodoreId: "cmd-1",
          commodoreActorId: "commodore:cmd-1",
          commodoreName: "Tori",
          commodoreTone: "amber",
          status: "review",
          progressDone: 1,
          progressTotal: 1,
          personWaiting: true,
          activityAt: 2000,
          doneAt: null,
        },
      ],
      activeMissions: [
        {
          id: "objective:obj-active",
          objectiveId: "obj-active",
          title: "Active Indexer",
          commodoreId: "cmd-1",
          commodoreActorId: "commodore:cmd-1",
          commodoreName: "Tori",
          commodoreTone: "amber",
          status: "active",
          progressDone: 1,
          progressTotal: 2,
          personWaiting: false,
          activityAt: 1900,
          doneAt: null,
        },
      ],
      dormantMissions: [
        {
          id: "objective:obj-dormant",
          objectiveId: "obj-dormant",
          title: "Dormant Contrast Audit",
          commodoreId: "cmd-1",
          commodoreActorId: "commodore:cmd-1",
          commodoreName: "Tori",
          commodoreTone: "amber",
          status: "dormant",
          progressDone: 0,
          progressTotal: 0,
          personWaiting: false,
          activityAt: 1800,
          doneAt: null,
        },
      ],
      completedMissions: [
        {
          id: "objective:obj-done-ev",
          objectiveId: "obj-done-ev",
          title: "Completed DAG",
          commodoreId: "cmd-1",
          commodoreActorId: "commodore:cmd-1",
          commodoreName: "Tori",
          commodoreTone: "amber",
          status: "completed",
          progressDone: 1,
          progressTotal: 1,
          personWaiting: false,
          activityAt: 3000,
          doneAt: 3000,
          mergedPrCount: 1,
          evidenceCount: 1,
          openFollowupCount: 1,
        },
        {
          id: "objective:obj-done-fu",
          objectiveId: "obj-done-fu",
          title: "Completed I18n Audit",
          commodoreId: "cmd-1",
          commodoreActorId: "commodore:cmd-1",
          commodoreName: "Tori",
          commodoreTone: "amber",
          status: "completed",
          progressDone: 1,
          progressTotal: 1,
          personWaiting: false,
          activityAt: 2900,
          doneAt: 2900,
          mergedPrCount: 0,
          openPrCount: 0,
          evidenceCount: 0,
          openFollowupCount: 1,
        },
      ],
      totalUrgentCount: 2,
      trophyHall: {
        loading: false,
        objectives: [
          {
            objectiveId: "obj-done-ev",
            title: "Completed DAG",
            commodoreId: "cmd-1",
            commodoreActorId: "commodore:cmd-1",
            commodoreName: "Tori",
            commodoreTone: "amber",
            theaterId: "th-1",
            theaterLabel: "prism-workflow",
            doneAt: 3000,
            activityAt: 3000,
            archived: false,
            done: true,
            awaitingReview: false,
            progressDone: 1,
            progressTotal: 1,
            prs: [],
            evidences: [],
            artifacts: [],
            openFollowups: [],
          },
        ],
        prs: [
          {
            id: "pr-1",
            objectiveId: "obj-done-ev",
            objectiveTitle: "Completed DAG",
            commodoreId: "cmd-1",
            commodoreActorId: "commodore:cmd-1",
            commodoreName: "Tori",
            commodoreTone: "amber",
            theaterId: "th-1",
            theaterLabel: "prism-workflow",
            url: "https://github.com/sbluemin/fleet-harness/pull/3437",
            owner: "sbluemin",
            repo: "fleet-harness",
            number: 3437,
            label: null,
            note: null,
            state: "merged",
            title: "Merge DAG check",
            stale: false,
            checkedAt: 3000,
            addedAt: 3000,
          },
        ],
        evidences: [
          {
            id: "ev-1",
            evidenceId: "ev-1",
            objectiveId: "obj-done-ev",
            objectiveTitle: "Completed DAG",
            commodoreId: "cmd-1",
            commodoreActorId: "commodore:cmd-1",
            commodoreName: "Tori",
            commodoreTone: "amber",
            theaterId: "th-1",
            theaterLabel: "prism-workflow",
            name: "dag-report.md",
            label: "DAG Report",
            note: null,
            mediaType: "text/markdown",
            bytes: 120,
            capturedAt: 3000,
            addedAt: 3000,
            mediaUrl: "/media/ev-1",
            isImage: false,
            isMarkdown: true,
          },
        ],
        artifacts: [],
        openFollowups: [
          {
            id: "fu-1",
            rev: 1,
            objectiveId: "obj-done-ev",
            objectiveTitle: "Completed DAG",
            commodoreId: "cmd-1",
            commodoreActorId: "commodore:cmd-1",
            commodoreName: "Tori",
            commodoreTone: "amber",
            theaterId: "th-1",
            theaterLabel: "prism-workflow",
            objectiveDone: true,
            objectiveAwaitingReview: false,
            canAdopt: false,
            title: "Add exponential backoff",
            summary: "Backoff on retries",
            userImpact: "Higher reliability",
            brief: "Add jittered backoff",
            evidenceCount: 0,
            evidence: [],
            at: 3000,
            updatedAt: 3000,
          },
        ],
        byCommodoreId: {},
        totalCompletedCount: 1,
        totalPrCount: 1,
        totalMergedPrCount: 1,
        totalEvidenceCount: 1,
        totalOpenFollowupCount: 1,
      },
    };

    // 1. Quest Board: urgent review + active + dormant + Trophy Hall (PR, Evidence, Followup) + dialogue preserved
    act(() => {
      root!.render(
        wrap(
          <WorldQuestBoardModal
            data={questData}
            actors={[actor]}
            deps={deps}
            initialTab="urgent"
            onClose={vi.fn()}
            onVisitCommodore={vi.fn()}
            onOpenDialogue={(id) => dialogueCalls.push(`qb:${id}`)}
            onInspectObjective={vi.fn()}
            onOpenObjectiveDetail={(req) => detailCalls.push(req)}
          />,
        ),
      );
    });

    act(() => {
      mount.querySelector<HTMLButtonElement>('[data-world-detail-opener="qb:review:obj-review"]')!.click();
    });
    expect(detailCalls.at(-1)).toMatchObject({
      objectiveId: "obj-review",
      commodoreId: "cmd-1",
      intent: "review",
      returnToWorld: true,
      questBoardContext: { tab: "urgent" },
    });
    act(() => {
      mount.querySelector<HTMLButtonElement>('[data-world-detail-stay-console="qb:review:obj-review"]')!.click();
    });
    expect(detailCalls.at(-1)).toMatchObject({
      objectiveId: "obj-review",
      commodoreId: "cmd-1",
      intent: "review",
      returnToWorld: false,
      questBoardContext: { tab: "urgent" },
    });

    // Switch to Active Ops tab: verify running & dormant sub-tabs separate the two lists and open missions vs brief
    act(() => {
      mount.querySelector<HTMLButtonElement>('[data-testid="world-quest-tab-active"]')!.click();
    });
    expect(mount.querySelector('[data-testid="world-quest-active-subtab-running"]')?.getAttribute("aria-selected")).toBe("true");
    expect(mount.querySelector('[data-testid="world-quest-active-subtab-dormant"]')?.getAttribute("aria-selected")).toBe("false");
    expect(mount.querySelector('[data-world-detail-opener="qb:dormant:obj-dormant"]')).toBeNull();
    act(() => {
      mount.querySelector<HTMLButtonElement>('[data-world-detail-opener="qb:active:obj-active"]')!.click();
    });
    act(() => {
      mount.querySelector<HTMLButtonElement>('[data-testid="world-quest-active-subtab-dormant"]')!.click();
    });
    expect(mount.querySelector('[data-testid="world-quest-active-subtab-dormant"]')?.getAttribute("aria-selected")).toBe("true");
    expect(mount.querySelector('[data-world-detail-opener="qb:active:obj-active"]')).toBeNull();
    act(() => {
      mount.querySelector<HTMLButtonElement>('[data-world-detail-opener="qb:dormant:obj-dormant"]')!.click();
    });
    expect(detailCalls.at(-2)).toMatchObject({ objectiveId: "obj-active", section: "missions", returnToWorld: true });
    expect(detailCalls.at(-1)).toMatchObject({ objectiveId: "obj-dormant", section: "brief", returnToWorld: true });

    // Switch to Completed (Trophy Hall) and verify PR/Evidence -> evidence, Follow-up -> followup, Dialogue preserved
    act(() => {
      mount.querySelector<HTMLButtonElement>('[data-testid="world-quest-tab-completed"]')!.click();
    });
    act(() => {
      mount.querySelector<HTMLButtonElement>('[data-world-detail-opener="th:pr:pr-1"]')!.click();
      mount.querySelector<HTMLButtonElement>('[data-world-detail-opener="th:ev:ev-1"]')!.click();
      mount.querySelector<HTMLButtonElement>('[data-world-detail-opener="th:fu-review:obj-done-ev:fu-1"]')!.click();
      mount.querySelector<HTMLButtonElement>('[aria-label="Open dialogue with Tori"]')!.click();
    });
    expect(detailCalls.at(-3)).toMatchObject({ objectiveId: "obj-done-ev", section: "evidence", intent: "results" });
    expect(detailCalls.at(-2)).toMatchObject({ objectiveId: "obj-done-ev", section: "evidence", intent: "results" });
    expect(detailCalls.at(-1)).toMatchObject({ objectiveId: "obj-done-ev", section: "followup", intent: "followup" });
    expect(dialogueCalls).toContain("qb:commodore:cmd-1");

    // 2. Mailbox: completed items route to evidence vs followup without closing mailbox; dialogue still closes & talks
    const snapshot: WorldSnapshot = {
      zones: [],
      villages: [],
      actors: [actor],
      activeCount: 1,
      totalPopulation: 1,
      attentionCount: 0,
    };
    act(() => {
      root!.render(
        wrap(
          <MailWindow
            open
            locale="en"
            questData={questData}
            snapshot={snapshot}
            deps={deps}
            onOpenDialogue={(id) => dialogueCalls.push(`mb:${id}`)}
            onOpenObjectiveDetail={(req) => detailCalls.push(req)}
            onClose={closeMailbox}
          />,
        ),
      );
    });
    act(() => {
      mount.querySelector<HTMLButtonElement>('[data-mailbox-item-detail="obj-done-ev"]')!.click();
      mount.querySelector<HTMLButtonElement>('[data-mailbox-item-detail="obj-done-fu"]')!.click();
    });
    expect(detailCalls.at(-2)).toMatchObject({ objectiveId: "obj-done-ev", section: "evidence", intent: "results", returnToWorld: true });
    expect(detailCalls.at(-1)).toMatchObject({ objectiveId: "obj-done-fu", section: "followup", intent: "followup", returnToWorld: true });
    expect(closeMailbox).not.toHaveBeenCalled();

    act(() => { mount.querySelector<HTMLButtonElement>('[data-mailbox-item-talk="commodore:cmd-1"]')!.click(); });
    expect(closeMailbox).toHaveBeenCalledTimes(1);
    expect(dialogueCalls).toContain("mb:commodore:cmd-1");
  });

  it("enforces U3 district inbox routing, ask filter/focus parity, and B6 paused/offline routine run-now guards", async () => {
    const { wrap } = setupHost(true);
    const mount = mountNode!;
    const inboxCalls: WorldSurfaceCommodoreInboxRequest[] = [];
    const dialogueCalls: Array<{ actorId: string; askId?: string | null }> = [];
    const renderedAskCalls: Array<{ commodoreId: string; askId?: string }> = [];
    const sentMessages: Array<{ commodoreId: string; text: string }> = [];
    let resolveToggle: (() => void) | null = null;
    let online = true;

    const actorA: WorldActorSpec = { ...SAMPLE_ACTOR, id: "commodore:cmd-a", commodoreId: "cmd-a", name: "Tori" };
    const actorB: WorldActorSpec = { ...SAMPLE_ACTOR, id: "commodore:cmd-b", commodoreId: "cmd-b", name: "Bori" };
    const singleDistrict: WorldDistrictSpec = { ...SAMPLE_DISTRICT, id: "dist-single", theaterId: "th-single", commodoreId: "cmd-a", commodoreName: "Tori", label: "starlight-atlas" };
    const sharedDistrictA: WorldDistrictSpec = { ...SAMPLE_DISTRICT, id: "dist-shared-a", theaterId: "th-shared", commodoreId: "cmd-a", commodoreName: "Tori", label: "nebula-kit" };
    const sharedDistrictB: WorldDistrictSpec = { ...SAMPLE_DISTRICT, id: "dist-shared-b", theaterId: "th-shared", commodoreId: "cmd-b", commodoreName: "Bori", label: "nebula-kit" };
    const villageA: WorldVillageSpec = { ...SAMPLE_VILLAGE, id: "village:cmd-a", commodoreId: "cmd-a", label: "Tori", districts: [singleDistrict, sharedDistrictA] };
    const villageB: WorldVillageSpec = { ...SAMPLE_VILLAGE, id: "village:cmd-b", commodoreId: "cmd-b", label: "Bori", districts: [sharedDistrictB] };
    const sharedTheater: WorldUniqueTheaterEntry = {
      theaterId: "th-shared",
      label: "nebula-kit",
      status: "available",
      tone: "amber",
      fileCount: 10,
      dirCount: 2,
      totalEntries: 12,
      truncated: false,
      metricsLoaded: true,
      tier: 2,
      isShared: true,
      linkedObjectives: [],
      hasError: false,
      needsAttention: false,
      activeWorkStep: null,
      owners: [
        { commodoreId: "cmd-a", commodoreName: "Tori", villageId: villageA.id, villageTone: villageA.tone, villageX: villageA.x, villageZ: villageA.z, districtId: sharedDistrictA.id, district: sharedDistrictA, village: villageA },
        { commodoreId: "cmd-b", commodoreName: "Bori", villageId: villageB.id, villageTone: villageB.tone, villageX: villageB.x, villageZ: villageB.z, districtId: sharedDistrictB.id, district: sharedDistrictB, village: villageB },
      ],
    };

    const closeInspector = vi.fn();

    // 1. Single-owner district opens Console routines/settings directly with openerKey
    act(() => {
      root!.render(
        wrap(
          <WorldDistrictInspector
            district={singleDistrict}
            village={villageA}
            commodoreActor={actorA}
            actors={[actorA, actorB]}
            linkedObjectives={[]}
            locale="en"
            onClose={closeInspector}
            onRefreshMetrics={() => {}}
            onMentionCommodore={() => {}}
            onTeleportToDistrict={() => {}}
            onOpenDialogue={() => {}}
            onFocusCommodore={() => {}}
            onOpenOwnerInbox={(req) => inboxCalls.push(req)}
            onOpenObjective={() => {}}
          />,
        ),
      );
    });
    act(() => {
      mount.querySelector<HTMLButtonElement>('[data-testid="world-district-open-routines"]')!.click();
      mount.querySelector<HTMLButtonElement>('[data-testid="world-district-open-settings"]')!.click();
    });
    expect(inboxCalls).toEqual([
      expect.objectContaining({ commodoreId: "cmd-a", pageId: "routines", openerKey: "district:dist-single:inbox:routines" }),
      expect.objectContaining({ commodoreId: "cmd-a", pageId: "settings", openerKey: "district:dist-single:inbox:settings" }),
    ]);

    // 2. Shared district requires explicit owner confirmation; Escape cancels picker without closing inspector
    act(() => {
      root!.render(
        wrap(
          <WorldDistrictInspector
            district={sharedDistrictA}
            village={villageA}
            commodoreActor={actorA}
            actors={[actorA, actorB]}
            linkedObjectives={[]}
            sharedTheater={sharedTheater}
            locale="en"
            onClose={closeInspector}
            onRefreshMetrics={() => {}}
            onMentionCommodore={() => {}}
            onTeleportToDistrict={() => {}}
            onOpenDialogue={() => {}}
            onFocusCommodore={() => {}}
            onOpenOwnerInbox={(req) => inboxCalls.push(req)}
            onOpenObjective={() => {}}
          />,
        ),
      );
    });
    act(() => {
      mount.querySelector<HTMLButtonElement>('[data-testid="world-district-open-routines"]')!.click();
    });
    expect(inboxCalls).toHaveLength(2);
    expect(mount.querySelector('[data-testid="world-district-inbox-owner-picker"]')).not.toBeNull();
    pressKey(document, "Escape");
    expect(mount.querySelector('[data-testid="world-district-inbox-owner-picker"]')).toBeNull();
    expect(closeInspector).not.toHaveBeenCalled();

    act(() => {
      mount.querySelector<HTMLButtonElement>('[data-testid="world-district-open-settings"]')!.click();
    });
    act(() => {
      mount.querySelector<HTMLButtonElement>('[data-testid="world-district-inbox-owner-cmd-b"]')!.click();
    });
    expect(inboxCalls.at(-1)).toMatchObject({
      commodoreId: "cmd-b",
      pageId: "settings",
      openerKey: "district:dist-shared-a:inbox:settings",
    });

    // 3. Quest Board urgent tab ask filter renders only matching askId and per-ask dialogue forwards askId
    const deps: TheWorldClientDeps = {
      ...createStubDeps(),
      useCommodoreOnline: () => online,
      sendMessageToCommodore: async (commodoreId, text) => {
        sentMessages.push({ commodoreId, text });
        return { ok: true };
      },
      toggleCommodoreRoutine: () => new Promise<void>((resolve) => {
        resolveToggle = resolve;
      }),
      renderCommodoreAsks: (commodoreId, askId) => {
        renderedAskCalls.push({ commodoreId, askId });
        return <div data-testid={`rendered-ask-${askId ?? "all"}`}>{askId ?? "all"}</div>;
      },
    };
    const questData: WorldQuestBoardData = {
      asks: [
        {
          id: "cmd-a:ask-sunflower",
          askId: "ask-sunflower",
          commodoreId: "cmd-a",
          commodoreActorId: "commodore:cmd-a",
          commodoreName: "Tori",
          commodoreTone: "amber",
          reason: "Sunflower review",
          firstQuestion: "Pick sunflower color?",
          questionCount: 1,
          at: 1000,
          objectiveId: null,
        },
        {
          id: "cmd-a:ask-dandelion",
          askId: "ask-dandelion",
          commodoreId: "cmd-a",
          commodoreActorId: "commodore:cmd-a",
          commodoreName: "Tori",
          commodoreTone: "amber",
          reason: "Dandelion review",
          firstQuestion: "Pick dandelion seed?",
          questionCount: 1,
          at: 2000,
          objectiveId: null,
        },
      ],
      pendingApprovals: [],
      pendingApprovalsCount: 0,
      reviewMissions: [],
      activeMissions: [],
      dormantMissions: [],
      completedMissions: [],
      totalUrgentCount: 2,
    };
    act(() => {
      root!.render(
        wrap(
          <WorldQuestBoardModal
            data={questData}
            actors={[actorA]}
            deps={deps}
            initialTab="urgent"
            onClose={() => {}}
            onVisitCommodore={() => {}}
            onOpenDialogue={(actorId, askId) => dialogueCalls.push({ actorId, askId })}
            onInspectObjective={() => {}}
          />,
        ),
      );
    });
    const searchInput = mount.querySelector<HTMLInputElement>('[data-testid="world-quest-urgent-search"]')!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(searchInput, "dandelion");
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(mount.querySelectorAll('[data-testid^="world-quest-ask-item-"]')).toHaveLength(1);
    expect(mount.querySelector('[data-testid="rendered-ask-ask-dandelion"]')).not.toBeNull();
    expect(mount.querySelector('[data-testid="rendered-ask-ask-sunflower"]')).toBeNull();
    act(() => {
      mount.querySelector<HTMLButtonElement>('[data-testid="world-quest-ask-dialogue-ask-dandelion"]')!.click();
    });
    expect(dialogueCalls.at(-1)).toEqual({ actorId: "commodore:cmd-a", askId: "ask-dandelion" });
    expect(renderedAskCalls.at(-1)).toEqual({ commodoreId: "cmd-a", askId: "ask-dandelion" });

    // 4. Routine Hub disables run-now on paused routine, reflects global busy across rows, and guards offline
    const routineSnapshot: WorldSnapshot = {
      zones: [],
      villages: [villageA],
      actors: [actorA],
      activeCount: 1,
      totalPopulation: 1,
      attentionCount: 0,
      routines: [
        {
          id: "rt-paused",
          commodoreId: "cmd-a",
          commodoreActorId: "commodore:cmd-a",
          commodoreName: "Tori",
          commodoreTone: "amber",
          villageId: villageA.id,
          name: "Paused Check",
          task: "Check paused state",
          enabled: false,
          schedule: { kind: "every", minutes: 60 },
          createdAt: 1000,
          updatedAt: 1000,
          nextRunAt: null,
          lastRunAt: null,
          lastOutcome: null,
          runtimeState: "paused",
          isRunning: false,
          needsAttention: false,
          isScheduledWithin24h: false,
        },
        {
          id: "rt-active",
          commodoreId: "cmd-a",
          commodoreActorId: "commodore:cmd-a",
          commodoreName: "Tori",
          commodoreTone: "amber",
          villageId: villageA.id,
          name: "Active Check",
          task: "Check active state",
          enabled: true,
          schedule: { kind: "every", minutes: 60 },
          createdAt: 1000,
          updatedAt: 1000,
          nextRunAt: Date.now() + 60_000,
          lastRunAt: null,
          lastOutcome: null,
          runtimeState: "scheduled",
          isRunning: false,
          needsAttention: false,
          isScheduledWithin24h: true,
        },
      ],
    };
    const renderRoutines = () => {
      act(() => {
        root!.render(wrap(<RoutineWindow snapshot={routineSnapshot} deps={deps} locale="en" />));
      });
    };
    renderRoutines();
    const pausedRunBtn = mount.querySelector<HTMLButtonElement>('[data-testid="world-routine-run-rt-paused"]')!;
    const activeRunBtn = mount.querySelector<HTMLButtonElement>('[data-testid="world-routine-run-rt-active"]')!;
    expect(pausedRunBtn.disabled).toBe(true);
    expect(activeRunBtn.disabled).toBe(false);
    act(() => { pausedRunBtn.click(); });
    expect(sentMessages).toHaveLength(0);

    // While toggling paused routine, global busy disables active row's run-now too
    act(() => {
      mount.querySelector<HTMLButtonElement>('[data-testid="world-routine-toggle-rt-paused"]')!.click();
    });
    expect(mount.querySelector<HTMLButtonElement>('[data-testid="world-routine-run-rt-active"]')!.disabled).toBe(true);
    await act(async () => {
      resolveToggle?.();
      await Promise.resolve();
    });
    expect(mount.querySelector<HTMLButtonElement>('[data-testid="world-routine-run-rt-active"]')!.disabled).toBe(false);

    // Offline disables active routine run-now and toggle
    online = false;
    act(() => {
      root!.render(wrap(<RoutineWindow snapshot={routineSnapshot} deps={{ ...deps }} locale="en" />));
    });
    expect(mount.querySelector<HTMLButtonElement>('[data-testid="world-routine-run-rt-active"]')!.disabled).toBe(true);
    expect(mount.querySelector<HTMLButtonElement>('[data-testid="world-routine-toggle-rt-active"]')!.disabled).toBe(true);
  });

  it("round-trips distinct objectives between World quest detail and open-in-console without losing the selected objective", () => {
    vi.useFakeTimers();
    try {
      const commodoreActor: WorldActorSpec = {
        ...SAMPLE_ACTOR,
        id: "commodore:cmd-obs",
        role: "commodore",
        commodoreId: "cmd-obs",
        name: "관측대 A",
      };
      const titles: Readonly<Record<string, string>> = {
        "obj-alpha": "별빛 관측 기록 정리",
        "obj-gap": "방울이 관측 공백 표시",
      };
      const openObjectiveInConsole = vi.fn();
      const seenCalls: Array<{ readonly inspectedObjectiveId?: string | null; readonly initialIntent?: string | null }> = [];
      const deps: TheWorldClientDeps = {
        ...createStubDeps(),
        openObjectiveInConsole,
        useObjectiveTitle: (objectiveId) => (objectiveId ? titles[objectiveId] ?? null : null),
        resolveObjectiveCommodoreId: () => "cmd-obs",
        renderActorConversation: ({ inspectedObjectiveId, initialIntent }) => {
          seenCalls.push({ inspectedObjectiveId, initialIntent });
          return (
            <div data-testid="stub-quest-detail" data-objective-id={inspectedObjectiveId ?? ""}>
              {inspectedObjectiveId ? titles[inspectedObjectiveId] : "commodore"}
            </div>
          );
        },
      };

      const mount = document.createElement("div");
      document.body.appendChild(mount);
      root = createRoot(mount);

      const renderFor = (objectiveId: string) => {
        act(() => {
          enterTheWorld({ reducedMotion: true });
          vi.advanceTimersByTime(250);
          openActorPanel(commodoreActor.id, "goals", objectiveId);
          root!.render(
            <PopupLayerProvider slot={null}>
              <div className="the-world-root">
                <WorldPanelModal
                  actor={commodoreActor}
                  actors={[commodoreActor]}
                  mode="goals"
                  inspectedObjectiveId={objectiveId}
                  deps={deps}
                />
              </div>
            </PopupLayerProvider>,
          );
        });
      };

      // 1. First objective round-trip
      renderFor("obj-alpha");
      expect(mount.querySelector('[data-testid="world-drawer-objective-title"]')?.textContent).toBe("별빛 관측 기록 정리");
      expect(seenCalls.at(-1)).toEqual({ inspectedObjectiveId: "obj-alpha", initialIntent: "goals" });
      const openAlphaBtn = mount.querySelector<HTMLButtonElement>('[data-testid="world-drawer-open-in-console"]')!;
      expect(openAlphaBtn.getAttribute("aria-label")).toContain("별빛 관측 기록 정리");
      act(() => { openAlphaBtn.click(); });
      expect(openObjectiveInConsole).toHaveBeenLastCalledWith("cmd-obs", "obj-alpha");
      expect(getWorldStoreSnapshot().lifecycle).toBe("suspended");

      // 2. Second distinct objective ("방울이 관측 공백 표시") round-trip under the same commodore
      renderFor("obj-gap");
      expect(mount.querySelector('[data-testid="world-drawer-objective-title"]')?.textContent).toBe("방울이 관측 공백 표시");
      expect(seenCalls.at(-1)).toEqual({ inspectedObjectiveId: "obj-gap", initialIntent: "goals" });
      const openGapBtn = mount.querySelector<HTMLButtonElement>('[data-testid="world-drawer-open-in-console"]')!;
      expect(openGapBtn.getAttribute("aria-label")).toContain("방울이 관측 공백 표시");
      act(() => { openGapBtn.click(); });
      expect(openObjectiveInConsole).toHaveBeenLastCalledWith("cmd-obs", "obj-gap");
      expect(getWorldStoreSnapshot().lifecycle).toBe("suspended");
    } finally {
      vi.useRealTimers();
    }
  });

  it("jumps from the commodore sidebar menu directly to that village and chat drawer while preserving suspended return", () => {
    vi.useFakeTimers();
    try {
      const closeCommandBoard = vi.fn();
      const baseDeps = createStubDeps();
      const bootstrapDeps = {
        ...baseDeps,
        commodore: {
          ...baseDeps.commodore,
          subscribe: () => () => undefined,
          read: () => ({ asks: [] }),
        },
        readCommodores: () => [],
        subscribeCommodores: () => () => undefined,
        clusters: { get: () => [], subscribe: () => () => undefined },
        getActiveObjectiveId: () => null,
        getViewedCommodoreId: () => null,
        closeCommandBoard,
        loadBridge: async () => baseDeps,
      } as unknown as Parameters<typeof createTheWorldClient>[0];
      const client = createTheWorldClient(bootstrapDeps);
      const villageMenu = client.descriptor.theaterContributions?.find((c) => c.id === "village-chat")?.menu;
      expect(villageMenu).toBeTypeOf("function");

      const mount = document.createElement("div");
      document.body.appendChild(mount);
      root = createRoot(mount);

      const onClose = vi.fn();
      const renderMenu = (commodoreId: string) => {
        act(() => {
          root!.render(
            <div role="menu">
              {villageMenu?.({
                theater: { id: commodoreId, label: commodoreId },
                language: "ko",
                onClose,
              })}
            </div>,
          );
        });
      };

      // Suspend the World with Tori's drawer open.
      act(() => {
        enterTheWorld({ reducedMotion: true });
        vi.advanceTimersByTime(250);
        openActorPanel("commodore:cmd-tori", "chat", null);
        suspendTheWorld();
      });
      expect(getWorldStoreSnapshot().lifecycle).toBe("suspended");
      expect(getWorldStoreSnapshot().selectedActorId).toBe("commodore:cmd-tori");
      expect(getWorldStoreSnapshot().interactionMode).toBe("chat");

      // Existing "Return to The World" preserves the previous suspended drawer and queues no sidebar focus override.
      act(() => {
        root!.render(<PortalDockEntry deps={bootstrapDeps} locale="ko" />);
      });
      const portalBtn = mount.querySelector<HTMLButtonElement>(".the-world-portal-btn")!;
      act(() => { portalBtn.click(); });
      expect(getWorldStoreSnapshot().lifecycle).toBe("diving");
      expect(getWorldStoreSnapshot().selectedActorId).toBe("commodore:cmd-tori");
      expect(getWorldStoreSnapshot().interactionMode).toBe("chat");
      expect(getWorldStoreSnapshot().sidebarFocusRequest).toBeNull();

      // Suspend again (with Tori's drawer still open and standup active), then invoke Dori's village menu item.
      act(() => {
        vi.advanceTimersByTime(250);
        openStandup();
        openActorPanel("commodore:cmd-tori", "chat", null, { preserveStandup: true });
        suspendTheWorld();
      });
      renderMenu("cmd-dori");
      const item = mount.querySelector<HTMLButtonElement>('[data-testid="commodore-world-village-shortcut"]');
      expect(item).not.toBeNull();
      expect(item?.textContent).toBe("이 마을에서 대화 이어가기");

      act(() => { item!.click(); });
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(closeCommandBoard).toHaveBeenCalled();
      const snap = getWorldStoreSnapshot();
      expect(snap.lifecycle).toBe("diving");
      expect(snap.standupOpen).toBe(false);
      expect(snap.interactionMode).toBe("closed");
      expect(snap.selectedActorId).toBeNull();
      expect(snap.sidebarFocusRequest).toMatchObject({
        kind: "commodore",
        commodoreId: "cmd-dori",
      });

      // Invoking while The World is already active does not call closeCommandBoard (preserves Flow return snapshot).
      act(() => { vi.advanceTimersByTime(250); });
      closeCommandBoard.mockClear();
      renderMenu("cmd-tori");
      act(() => { mount.querySelector<HTMLButtonElement>('[data-testid="commodore-world-village-shortcut"]')!.click(); });
      expect(closeCommandBoard).not.toHaveBeenCalled();
      expect(getWorldStoreSnapshot().sidebarFocusRequest).toMatchObject({
        kind: "commodore",
        commodoreId: "cmd-tori",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("restores War Room filter, query, sort, and viewed row across reopens within The World, omits resolved rows, and resets on leave", () => {
    vi.useFakeTimers();
    try {
      const makeEntry = (idx: number, label: string, needsAttention: boolean) => {
        const commodoreId = `cmd-${idx}`;
        const villageId = `village:${commodoreId}`;
        const district: WorldDistrictSpec = {
          ...SAMPLE_DISTRICT,
          id: `district:${commodoreId}:th-${idx}`,
          villageId,
          commodoreId,
          commodoreName: label,
          theaterId: `th-${idx}`,
          label: `District ${idx}`,
          needsAttention,
        };
        const village: WorldVillageSpec = {
          ...SAMPLE_VILLAGE,
          id: villageId,
          commodoreId,
          label,
          needsAttention,
          openAsksCount: needsAttention ? 1 : 0,
          districts: [district],
        };
        const actor: WorldActorSpec = {
          ...SAMPLE_ACTOR,
          id: `commodore:${commodoreId}`,
          commodoreId,
          name: label,
          state: needsAttention ? "decision" : "idle",
          needsAttention,
          askCount: needsAttention ? 1 : 0,
        };
        return { village, actor };
      };

      const buildSnapshot = (resolvedIds: ReadonlySet<string>): WorldSnapshot => {
        const entries = [
          makeEntry(1, "방울이", !resolvedIds.has("cmd-1")),
          makeEntry(2, "떡이", !resolvedIds.has("cmd-2")),
          makeEntry(3, "콩이", !resolvedIds.has("cmd-3")),
          makeEntry(4, "토리", false),
        ];
        return {
          ...SAMPLE_SNAPSHOT,
          villages: entries.map((e) => e.village),
          actors: entries.map((e) => e.actor),
        };
      };

      const mount = document.createElement("div");
      document.body.appendChild(mount);
      root = createRoot(mount);

      const renderWarRoom = (open: boolean, snapshot: WorldSnapshot, onClose = vi.fn(), onChatVillage = vi.fn()) => {
        act(() => {
          root!.render(
            <PopupLayerProvider slot={null}>
              <div className="the-world-root">
                {open ? (
                  <WorldWarRoom
                    snapshot={snapshot}
                    locale="ko"
                    onClose={onClose}
                    onRallyAll={vi.fn()}
                    onVisitVillage={vi.fn()}
                    onChatVillage={onChatVillage}
                  />
                ) : null}
              </div>
            </PopupLayerProvider>,
          );
        });
      };

      const origOffsetTop = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetTop");
      const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
      const origScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
      Object.defineProperty(HTMLElement.prototype, "offsetTop", {
        configurable: true,
        get(this: HTMLElement) {
          if (this.hasAttribute("data-commodore-id") && this.parentElement) {
            const siblings = [...this.parentElement.querySelectorAll<HTMLElement>("[data-commodore-id]")];
            return siblings.indexOf(this) * 100;
          }
          return origOffsetTop?.get ? origOffsetTop.get.call(this) : 0;
        },
      });
      Object.defineProperty(HTMLElement.prototype, "clientHeight", {
        configurable: true,
        get(this: HTMLElement) {
          if (this.classList.contains("the-world-wr-ranking")) return 120;
          return origClientHeight?.get ? origClientHeight.get.call(this) : 0;
        },
      });
      Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
        configurable: true,
        get(this: HTMLElement) {
          if (this.classList.contains("the-world-wr-ranking")) {
            return this.querySelectorAll("[data-commodore-id]").length * 100;
          }
          return origScrollHeight?.get ? origScrollHeight.get.call(this) : 0;
        },
      });
      cleanups.push(() => {
        if (origOffsetTop) Object.defineProperty(HTMLElement.prototype, "offsetTop", origOffsetTop);
        else delete (HTMLElement.prototype as { offsetTop?: number }).offsetTop;
        if (origClientHeight) Object.defineProperty(HTMLElement.prototype, "clientHeight", origClientHeight);
        else delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
        if (origScrollHeight) Object.defineProperty(HTMLElement.prototype, "scrollHeight", origScrollHeight);
        else delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight;
      });

      act(() => {
        enterTheWorld({ reducedMotion: true });
        vi.advanceTimersByTime(250);
      });

      // 1. Open War Room, select "확인 필요", scroll to row 3 ("콩이", offsetTop=200 -> visual offset 60px at scrollTop=140), click chat.
      const onChat = vi.fn();
      const onClose = vi.fn();
      renderWarRoom(true, buildSnapshot(new Set()), onClose, onChat);

      const attentionBtn = mount.querySelector<HTMLButtonElement>('[data-testid="world-war-room-commodore-filter-attention"]')!;
      act(() => { attentionBtn.click(); });
      expect(attentionBtn.getAttribute("aria-pressed")).toBe("true");
      expect([...mount.querySelectorAll("[data-commodore-id]")].map((n) => n.getAttribute("data-commodore-id")))
        .toEqual(["cmd-1", "cmd-2", "cmd-3"]);

      const listBefore = mount.querySelector<HTMLDivElement>(".the-world-wr-ranking.is-ranking-mode")!;
      listBefore.scrollTop = 140;
      const thirdRowChatBtn = mount.querySelector<HTMLButtonElement>('[data-commodore-id="cmd-3"] .the-world-wr-rank-chat-btn')!;
      act(() => { thirdRowChatBtn.click(); });
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(onChat).toHaveBeenCalledTimes(1);

      // Unmount (War Room closed while inspecting actor in The World).
      renderWarRoom(false, buildSnapshot(new Set()));

      // 2. Reopen War Room after top row ("cmd-1") was resolved — filter stays "attention",
      //    "cmd-1" is removed, and scroll adjusts from 140 -> 40 so "cmd-3" (now at offsetTop=100) keeps its 60px visual offset.
      renderWarRoom(true, buildSnapshot(new Set(["cmd-1"])));
      const attentionReopen = mount.querySelector<HTMLButtonElement>('[data-testid="world-war-room-commodore-filter-attention"]')!;
      expect(attentionReopen.getAttribute("aria-pressed")).toBe("true");
      expect([...mount.querySelectorAll("[data-commodore-id]")].map((n) => n.getAttribute("data-commodore-id")))
        .toEqual(["cmd-2", "cmd-3"]);
      expect(mount.querySelector<HTMLDivElement>(".the-world-wr-ranking.is-ranking-mode")!.scrollTop).toBe(40);

      // Reopen after "cmd-3" itself is resolved: "cmd-3" disappears and only "cmd-2" remains under "attention" with clamped scroll.
      renderWarRoom(false, buildSnapshot(new Set(["cmd-1"])));
      renderWarRoom(true, buildSnapshot(new Set(["cmd-1", "cmd-3"])));
      expect(mount.querySelector<HTMLButtonElement>('[data-testid="world-war-room-commodore-filter-attention"]')!.getAttribute("aria-pressed")).toBe("true");
      expect([...mount.querySelectorAll("[data-commodore-id]")].map((n) => n.getAttribute("data-commodore-id")))
        .toEqual(["cmd-2"]);
      expect(mount.querySelector<HTMLDivElement>(".the-world-wr-ranking.is-ranking-mode")!.scrollTop).toBe(0);

      // 3. Suspending The World (Console round-trip) preserves War Room open state & filter like Quest Board / Standup.
      act(() => { openWarRoom(); });
      act(() => { suspendTheWorld(); });
      expect(getWorldStoreSnapshot().warRoomOpen).toBe(true);
      act(() => {
        enterTheWorld({ reducedMotion: true });
        vi.advanceTimersByTime(250);
      });
      renderWarRoom(true, buildSnapshot(new Set(["cmd-1", "cmd-3"])));
      expect(mount.querySelector<HTMLButtonElement>('[data-testid="world-war-room-commodore-filter-attention"]')!.getAttribute("aria-pressed")).toBe("true");
      expect([...mount.querySelectorAll("[data-commodore-id]")].map((n) => n.getAttribute("data-commodore-id")))
        .toEqual(["cmd-2"]);

      // 4. Fully unloading The World (exit/sleep) resets War Room view state back to "all".
      renderWarRoom(false, buildSnapshot(new Set(["cmd-1", "cmd-3"])));
      act(() => { unloadTheWorld(); });
      act(() => {
        enterTheWorld({ reducedMotion: true });
        vi.advanceTimersByTime(250);
      });
      renderWarRoom(true, buildSnapshot(new Set()));
      expect(mount.querySelector<HTMLButtonElement>('[data-testid="world-war-room-commodore-filter-all"]')!.getAttribute("aria-pressed")).toBe("true");
      expect([...mount.querySelectorAll("[data-commodore-id]")].map((n) => n.getAttribute("data-commodore-id")))
        .toEqual(["cmd-1", "cmd-2", "cmd-3", "cmd-4"]);
      expect(mount.querySelector<HTMLDivElement>(".the-world-wr-ranking.is-ranking-mode")!.scrollTop).toBe(0);

      // 5. Multi-step drawer return stack: Admiral(activity open) -> Roundtable -> Objective pops back step-by-step and restores activity panel.
      act(() => {
        openAdmiralCommandRoom({ openActivity: true });
        openRoundtableMeetingFromAdmiral("tf-1");
      });
      expect(getWorldStoreSnapshot().drawerReturnStack).toEqual([{ kind: "admiral", activityOpen: true }]);
      act(() => {
        const prev = getWorldStoreSnapshot().drawerReturnStack;
        openActorPanel("commodore:cmd-1", "goals", "obj-1", {
          returnStack: [...prev, { kind: "roundtable", taskforceId: "tf-1" }],
        });
      });
      expect(getWorldStoreSnapshot().drawerReturnStack.at(-1)).toEqual({ kind: "roundtable", taskforceId: "tf-1" });
      expect(getWorldStoreSnapshot().admiralReturnAvailable).toBe(false);
      act(() => { returnFromDrawerOrigin(); });
      expect(getWorldStoreSnapshot().activeRoundtableTaskforceId).toBe("tf-1");
      expect(getWorldStoreSnapshot().drawerReturnStack).toEqual([{ kind: "admiral", activityOpen: true }]);
      act(() => { returnFromDrawerOrigin(); });
      expect(getWorldStoreSnapshot().selectedActorId).toBe("admiral:player");
      expect(getWorldStoreSnapshot().admiralActivityOpen).toBe(true);
      expect(getWorldStoreSnapshot().drawerReturnStack).toEqual([]);

      // Direct Admiral(activity open) -> Commodore -> return restores activity open state.
      act(() => {
        setAdmiralActivityOpen(true);
        openActorPanelFromAdmiral("commodore:cmd-1", "chat", null);
      });
      expect(getWorldStoreSnapshot().admiralActivityOpen).toBe(false);
      act(() => { returnFromDrawerOrigin(); });
      expect(getWorldStoreSnapshot().selectedActorId).toBe("admiral:player");
      expect(getWorldStoreSnapshot().admiralActivityOpen).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
