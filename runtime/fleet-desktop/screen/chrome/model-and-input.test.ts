import { describe, expect, it, vi } from "vitest";
import { createStableTabNumberRegistry } from "@fleet-console/protocol/desktop/browser-chrome";
import { commodoreAvatarKey, fallbackMongleBase } from "@fleet-console/protocol/features/workspace/shared/avatars";
import type { ChromeSnapshot } from "../../bridge/chrome.js";
import { createChromeTranslator } from "./messages.js";
import {
  ADDRESS_BAR_MIN_USABLE_WIDTH_PX,
  computeEmulatedFrameInPage,
  computeEmulatedPanLayout,
  deriveAddressBarModel,
  deriveAddressBarOverflowLayout,
  deriveControlHandoffModel,
  deriveCrossSpaceHandoff,
  deriveEmptyStageModel,
  deriveSpaceOperators,
  deriveTabStripModel,
  isSafeFaviconSrc,
  isSafeFrameSrc,
  orderSpaceTileTabs,
  RAIL_AUTO_COLLAPSE_WIDTH_PX,
  resolveSpaceAvatar,
  shouldAutoCollapseRail,
  splitDisplayUrl,
} from "./model.js";
import { buildPreviewSnapshot } from "./preview/fixtures.js";
import {
  contentRect,
  createRemoteInputSender,
  formatRemoteChord,
  isComposingKey,
  matchesConsoleShortcut,
  REMOTE_FRAME_ALIGN,
  toRemoteMouseEvent,
  toViewportPoint,
} from "./remote-input.js";

describe("chrome pure view-model projections", () => {
  const tEn = createChromeTranslator("en");
  const tKo = createChromeTranslator("ko");

  it("derives managed, agent-locked, remote-control, view-only, and detached address bar states", () => {
    const managed = buildPreviewSnapshot({
      mode: "managed",
      layout: "vertical-collapsed",
      scenario: "active",
      surfaceMode: "pane",
      lang: "en",
      platform: "darwin",
      spaceId: "default",
      activeTabId: "tab-1",
    });
    const m = deriveAddressBarModel(managed, tEn, false);
    expect(m.viewing).toBe(false);
    expect(m.viewLocked).toBe(false);
    expect(m.agentLocked).toBe(false);
    expect(m.backDisabled).toBe(false);
    expect(m.forwardDisabled).toBe(true);
    expect(m.detachGlyph).toBe("↗");
    expect(m.showClose).toBe(true);
    expect(m.elsewhere).toBe(true);
    expect(m.needsYou).toBe(true); // commodore:beta has control === "user"
    expect(m.working).toBe(false); // attention overrides working pulse

    const locked = buildPreviewSnapshot({
      mode: "managed",
      layout: "vertical-collapsed",
      scenario: "agent-locked",
      surfaceMode: "pane",
      lang: "ko",
      platform: "darwin",
      spaceId: "default",
      activeTabId: "tab-1",
    });
    const lm = deriveAddressBarModel(locked, tKo, false);
    expect(lm.agentLocked).toBe(true);
    expect(lm.backDisabled).toBe(true);
    expect(lm.reloadDisabled).toBe(true);
    expect(lm.inputDisabled).toBe(true);
    expect(lm.navLockTitle).toBe(tKo("control.locked"));

    const viewOnly = buildPreviewSnapshot({
      mode: "view-only",
      layout: "horizontal",
      scenario: "active",
      surfaceMode: "window",
      lang: "en",
      platform: "darwin",
      spaceId: "default",
      activeTabId: "tab-1",
    });
    const vm = deriveAddressBarModel(viewOnly, tEn, false);
    expect(vm.viewing).toBe(true);
    expect(vm.viewLocked).toBe(true);
    expect(vm.inputReadOnly).toBe(true);
    expect(vm.inputDisabled).toBe(false);
    expect(vm.detachGlyph).toBe("↙");
    expect(vm.leadingPx).toBe(0); // horizontal strip takes top cutouts instead of address bar
    expect(vm.viewBadge).toBe("View only");
    expect(vm.viewPlace).toBe("Managing Desktop");
  });

  it("filters tabs by space, keeps new-tab enabled while driving, and locks agent-tab close across tab switches", () => {
    const horizontalDetached = buildPreviewSnapshot({
      mode: "managed",
      layout: "horizontal",
      scenario: "agent-locked",
      surfaceMode: "window",
      lang: "en",
      platform: "darwin",
      spaceId: "default",
      activeTabId: "tab-1",
    });
    const strip = deriveTabStripModel(horizontalDetached, tEn);
    expect(strip.horizontal).toBe(true);
    expect(strip.leadingPx).toBe(76);
    expect(strip.newTabDisabled).toBe(false);
    expect(strip.newTabLabel).toBe(tEn("newTab"));
    expect(strip.tabs.map((tab) => tab.id)).toEqual(["tab-1", "tab-2", "tab-3"]);
    expect(strip.tabs[0]!.isAgent).toBe(true);
    expect(strip.tabs[0]!.closeLocked).toBe(true);
    expect(strip.tabs[0]!.closeTitle).toBe(tEn("control.locked"));
    expect(strip.tabs[1]!.closeLocked).toBe(false);

    // Switching to another tab in the same driving space unlocks the new tab while keeping the background agent tab close-locked.
    const viewingNonAgentTab: ChromeSnapshot = {
      ...horizontalDetached,
      chrome: {
        ...horizontalDetached.chrome!,
        activeTabId: "tab-2",
      },
      control: null,
    };
    const switched = deriveTabStripModel(viewingNonAgentTab, tEn);
    expect(switched.agentLocked).toBe(false);
    expect(switched.newTabDisabled).toBe(false);
    expect(switched.tabs[0]!.closeLocked).toBe(true);
    expect(switched.tabs[0]!.closeTitle).toBe(tEn("control.locked"));
    expect(switched.tabs[1]!.closeLocked).toBe(false);

    // Once the user takes control of the space, the agent tab close lock clears.
    const userControlled: ChromeSnapshot = {
      ...viewingNonAgentTab,
      chrome: {
        ...viewingNonAgentTab.chrome!,
        spaces: viewingNonAgentTab.chrome!.spaces.map((space) =>
          space.id === "default" ? { ...space, control: "user" } : space,
        ),
      },
      control: { holder: "user", spaceId: "default", reason: null, pointer: null },
    };
    const unlocked = deriveTabStripModel(userControlled, tEn);
    expect(unlocked.tabs[0]!.closeLocked).toBe(false);
    expect(unlocked.tabs[0]!.closeTitle).toBe(tEn("closeTab"));
  });

  it("derives empty, unavailable, and remote waiting/disconnected stage states", () => {
    const activeManaged = buildPreviewSnapshot({
      mode: "managed",
      layout: "vertical-collapsed",
      scenario: "active",
      surfaceMode: "pane",
      lang: "en",
      platform: "darwin",
      spaceId: "default",
      activeTabId: "tab-1",
    });
    expect(deriveEmptyStageModel(activeManaged, tEn, false).visible).toBe(false);

    const sharedUnavailable = buildPreviewSnapshot({
      mode: "managed",
      layout: "vertical-collapsed",
      scenario: "unavailable-shared",
      surfaceMode: "pane",
      lang: "en",
      platform: "darwin",
      spaceId: "default",
      activeTabId: null,
    });
    const unavail = deriveEmptyStageModel(sharedUnavailable, tEn, false);
    expect(unavail.visible).toBe(true);
    expect(unavail.title).toBe(tEn("unavailable.shared"));
    expect(unavail.body).toBe(tEn("unavailable.sharedBody"));

    const disconnected: ChromeSnapshot = buildPreviewSnapshot({
      mode: "remote-control",
      layout: "vertical-collapsed",
      scenario: "disconnected",
      surfaceMode: "pane",
      lang: "ko",
      platform: "darwin",
      spaceId: "default",
      activeTabId: "tab-1",
    });
    const disc = deriveEmptyStageModel(disconnected, tKo, false);
    expect(disc.visible).toBe(true);
    expect(disc.title).toBe(tKo("viewOnly.disconnected"));
  });

  it("splits display URLs and enforces safe favicon and remote frame URLs", () => {
    expect(splitDisplayUrl("https://docs.fleet.dev/")).toEqual({ host: "docs.fleet.dev", rest: "" });
    expect(splitDisplayUrl("https://docs.fleet.dev/guide?v=1#top")).toEqual({
      host: "docs.fleet.dev",
      rest: "/guide?v=1#top",
    });
    expect(isSafeFaviconSrc("data:image/png;base64,AAAA")).toBe(true);
    expect(isSafeFaviconSrc("/s/conn-1/api/v1/browser/objectives/global/favicon?tabId=1")).toBe(true);
    expect(isSafeFaviconSrc("https://evil.example/icon.png")).toBe(false);
    expect(isSafeFaviconSrc("javascript:alert(1)")).toBe(false);
    expect(isSafeFrameSrc("data:image/jpeg;base64,/9j/4AAQ")).toBe(true);
    expect(isSafeFrameSrc("blob:fleet-desktop://app/uuid")).toBe(true);
    expect(isSafeFrameSrc("/s/conn-1/api/v1/browser/viewer/frame?tabId=1")).toBe(true);
    expect(isSafeFrameSrc("https://remote.example/frame.jpg")).toBe(false);
    expect(isSafeFrameSrc("data:text/html;base64,PHNjcmlwdD4=")).toBe(false);
    expect(tEn("detachFailed")).not.toBe("detachFailed");
    expect(tKo("detachFailed")).not.toBe("detachFailed");
  });
});

describe("remote frame coordinate mapping, shortcut exclusion, and input coalescing", () => {
  it("maps client coordinates through top-center letterbox contentRect and clamps outside points", () => {
    const box = { x: 100, y: 50, width: 800, height: 600 };
    const css = { width: 400, height: 600 }; // scale = 1 -> drawn width 400 centered at x = 300..700, top y = 50..650
    expect(contentRect(box, css, REMOTE_FRAME_ALIGN)).toEqual({ x: 300, y: 50, width: 400, height: 600 });
    expect(toViewportPoint(500, 350, box, css, REMOTE_FRAME_ALIGN)).toEqual({ x: 200, y: 300 });
    // Left letterbox clamps to x = 0, right letterbox clamps to css.width
    expect(toViewportPoint(120, 100, box, css, REMOTE_FRAME_ALIGN)).toEqual({ x: 0, y: 50 });
    expect(toViewportPoint(880, 700, box, css, REMOTE_FRAME_ALIGN)).toEqual({ x: 400, y: 600 });
  });

  it("matches Console global shortcuts per platform while ignoring Windows/Linux AltGr", () => {
    const shortcuts = new Set(["Mod+KeyK", "Ctrl+Space", "Mod+Shift+KeyP"]);
    expect(
      matchesConsoleShortcut({ meta: true, ctrl: false, alt: false, shift: false, code: "KeyK" }, shortcuts, "darwin"),
    ).toBe(true);
    expect(
      matchesConsoleShortcut({ meta: false, ctrl: true, alt: false, shift: false, code: "KeyK" }, shortcuts, "win32"),
    ).toBe(true);
    // Non-mac explicit Ctrl+ fallback
    expect(
      matchesConsoleShortcut({ meta: false, ctrl: true, alt: false, shift: false, code: "Space" }, shortcuts, "win32"),
    ).toBe(true);
    // AltGr on Windows (Ctrl+Alt) must NOT match shortcuts
    expect(
      formatRemoteChord({ meta: false, ctrl: true, alt: true, shift: false, code: "KeyK" }, "win32"),
    ).toBeNull();
    expect(
      matchesConsoleShortcut({ meta: false, ctrl: true, alt: true, shift: false, code: "KeyK" }, shortcuts, "win32"),
    ).toBe(false);
    // IME composition keys are excluded from raw key forwarding
    expect(isComposingKey({ keyCode: 229, isComposing: false, key: "a" })).toBe(true);
    expect(isComposingKey({ keyCode: 65, isComposing: true, key: "a" })).toBe(true);
    expect(isComposingKey({ keyCode: 65, isComposing: false, key: "Process" })).toBe(true);
    expect(isComposingKey({ keyCode: 65, isComposing: false, key: "a" })).toBe(false);
  });

  it("swaps vertical wheel to horizontal on Shift and coalesces inflight moves/wheels without crossing discrete events", async () => {
    expect(
      toRemoteMouseEvent("wheel", { x: 10, y: 20 }, {
        alt: false,
        ctrl: false,
        meta: false,
        shift: true,
        deltaX: 0,
        deltaY: 120,
      }),
    ).toMatchObject({ kind: "mouse", type: "wheel", deltaX: 120, deltaY: 0 });

    const sent: unknown[] = [];
    let releaseFirst!: () => void;
    const send = vi.fn(async (batch: unknown) => {
      sent.push(batch);
      if (sent.length === 1) {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
    });
    const sender = createRemoteInputSender({ tabId: "tab-1", startSeq: 10, transport: { send } });
    sender.pushMouse({ kind: "mouse", type: "down", x: 1, y: 1, button: "left" });
    sender.pushMouse({ kind: "mouse", type: "move", x: 2, y: 2 });
    sender.pushMouse({ kind: "mouse", type: "move", x: 5, y: 6 }); // coalesces over previous move
    sender.pushMouse({ kind: "mouse", type: "wheel", x: 5, y: 6, deltaX: 0, deltaY: 30 });
    sender.pushMouse({ kind: "mouse", type: "wheel", x: 5, y: 6, deltaX: 0, deltaY: 45 }); // sums wheel deltas
    sender.pushMouse({ kind: "mouse", type: "up", x: 5, y: 6, button: "left" });

    releaseFirst();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));

    expect(sent[0]).toMatchObject({ seq: 11, events: [{ kind: "mouse", type: "down", x: 1, y: 1 }] });
    expect(sent[1]).toMatchObject({
      seq: 12,
      events: [
        { kind: "mouse", type: "move", x: 5, y: 6 },
        { kind: "mouse", type: "wheel", deltaX: 0, deltaY: 75 },
        { kind: "mouse", type: "up", x: 5, y: 6 },
      ],
    });
  });

  it("collapses secondary address-bar controls progressively before invading trailing/leading cutouts", () => {
    // 1. Wide Windows pane (506px, trailing 138px -> 368px usable) and narrow multi-server pane (356px, trailing 0px):
    //    everything fits at normal density with zero collapsed buttons.
    expect(
      deriveAddressBarOverflowLayout({
        stripWidthPx: 506,
        leadingPx: 0,
        trailingPx: 138,
        showNav: true,
        showClose: true,
        showViewMark: false,
      }),
    ).toMatchObject({
      availablePx: 368,
      density: "normal",
      collapseDetach: false,
      collapseSpaces: false,
      collapseBackForward: false,
      collapseReload: false,
      hasCollapsed: false,
    });

    expect(
      deriveAddressBarOverflowLayout({
        stripWidthPx: 356,
        leadingPx: 0,
        trailingPx: 0,
        showNav: true,
        showClose: true,
        showViewMark: false,
      }),
    ).toMatchObject({
      availablePx: 356,
      density: "compact",
      hasCollapsed: false,
      compactBgChip: false,
    });

    // V1: Narrow macOS docked pane (356px) with background action chip compresses the chip to `• →`
    // so URL host width stays readable instead of shrinking to ~56px.
    expect(
      deriveAddressBarOverflowLayout({
        stripWidthPx: 356,
        leadingPx: 0,
        trailingPx: 0,
        showNav: true,
        showClose: true,
        showViewMark: false,
        hasBgChip: true,
      }),
    ).toMatchObject({
      compactBgChip: true,
      density: "compact",
      collapseSpaces: false,
      collapseBackForward: false,
    });

    // 2. Narrow Windows single-server pane (960x720 -> 356px pane, 138px trailing cutout -> 218px usable):
    //    V1 collapses detach, spaces, and back/forward into MoreMenu so the URL field retains ~126px
    //    for domain/port readability instead of clipping to 6 characters.
    expect(
      deriveAddressBarOverflowLayout({
        stripWidthPx: 356,
        leadingPx: 0,
        trailingPx: 138,
        showNav: true,
        showClose: true,
        showViewMark: false,
      }),
    ).toMatchObject({
      availablePx: 218,
      density: "tight",
      collapseDetach: true,
      collapseSpaces: true,
      collapseBackForward: true,
      collapseReload: false,
      hasCollapsed: true,
    });

    // 3. Minimum pane widths (320px contract floor and 296px at MIN_WINDOW_WIDTH=900) with 138px Windows cutout:
    //    back/forward also collapse so reload + URL + ⋮ + × fit strictly before trailing cutout.
    expect(ADDRESS_BAR_MIN_USABLE_WIDTH_PX + 138).toBeLessThanOrEqual(296);
    for (const width of [320, 296]) {
      expect(
        deriveAddressBarOverflowLayout({
          stripWidthPx: width,
          leadingPx: 0,
          trailingPx: 138,
          showNav: true,
          showClose: true,
          showViewMark: false,
        }),
      ).toMatchObject({
        availablePx: width - 138,
        density: "tight",
        collapseDetach: true,
        collapseSpaces: true,
        collapseBackForward: true,
        collapseReload: false,
        hasCollapsed: true,
      });
    }

    // 4. Detached window (showClose: false) with Windows trailing 138px or macOS leading 76px at narrow width.
    expect(
      deriveAddressBarOverflowLayout({
        stripWidthPx: 356,
        leadingPx: 0,
        trailingPx: 138,
        showNav: true,
        showClose: false,
        showViewMark: false,
      }),
    ).toMatchObject({
      availablePx: 218,
      density: "tight",
      collapseDetach: true,
      collapseSpaces: true,
      collapseBackForward: true,
      collapseReload: false,
      hasCollapsed: true,
    });

    expect(
      deriveAddressBarOverflowLayout({
        stripWidthPx: 356,
        leadingPx: 76,
        trailingPx: 0,
        showNav: true,
        showClose: false,
        showViewMark: false,
      }),
    ).toMatchObject({
      availablePx: 280,
      density: "compact",
      collapseDetach: true,
      collapseSpaces: false,
      hasCollapsed: true,
    });
  });

  it("assigns stable duplicate-only tab disambiguators across tab list and handoff details without exposing query URLs", () => {
    const tKo = createChromeTranslator("ko");
    const base = buildPreviewSnapshot({
      mode: "managed",
      layout: "vertical-pinned",
      scenario: "active",
      surfaceMode: "pane",
      lang: "ko",
      platform: "darwin",
      spaceId: "default",
      activeTabId: "t-b",
    });
    const registry = createStableTabNumberRegistry();
    const withDups: ChromeSnapshot = {
      ...base,
      chrome: {
        ...base.chrome!,
        activeTabId: "t-b",
        tabs: [
          { ...base.chrome!.tabs[0]!, id: "t-a", spaceId: "default", title: "공유 상태", url: "https://app.example.com/a?secret=123", displayNumber: 1 },
          { ...base.chrome!.tabs[0]!, id: "t-b", spaceId: "default", title: "공유 상태", url: "https://app.example.com/b?secret=456", displayNumber: 2 },
          { ...base.chrome!.tabs[0]!, id: "t-c", spaceId: "default", title: "단독 탭", url: "https://other.example.com/c?token=xyz", displayNumber: 3 },
        ],
      },
    };
    const stripBefore = deriveTabStripModel(withDups, tKo, registry);
    expect(stripBefore.tabs.map((tab) => [tab.id, tab.disambiguator])).toEqual([
      ["t-a", "탭 1"],
      ["t-b", "탭 2"],
      ["t-c", null],
    ]);
    // Sensitive query params must not appear in tooltips.
    expect(stripBefore.tabs[0]!.tooltip).not.toContain("secret=123");
    expect(stripBefore.tabs[2]!.tooltip).not.toContain("token=xyz");

    // Auto-collapse must not promote private titles, URL fallbacks or ambiguous initials into the rail.
    const collapsed: ChromeSnapshot = {
      ...withDups,
      chrome: {
        ...withDups.chrome!,
        tabs: ["Alpha", "Beta", "Plan", "Plan", "비밀번호", "user@example.com", "https://example.com"].map((title, i) => ({
          ...withDups.chrome!.tabs[0]!, id: `tab-${i}`, title, favicon: null, url: `https://example.com/${i}`,
        })),
      },
    };
    expect(deriveTabStripModel(collapsed, tKo, registry, true).tabs.map((tab) => tab.collapsedMonogram))
      .toEqual(["A", "B", null, null, null, null, null]);

    // C1: cross-space handoff selection & attention-tab pinning, plus C3 space operator merging.
    const tEn = createChromeTranslator("en");
    const crossSpaceSnap: ChromeSnapshot = {
      ...withDups,
      spaceId: "default",
      chrome: {
        ...withDups.chrome!,
        spaces: [
          { ...withDups.chrome!.spaces[0]!, id: "default", kind: "default", label: "Default", control: "agent" },
          {
            ...withDups.chrome!.spaces[0]!,
            id: "commodore:ops",
            kind: "commodore",
            label: "Ops",
            control: "user",
            attention: { reason: "2FA needed", actor: "M3", tabId: "t-4", expiresAt: 10_000 },
            activeOperators: [{ participantId: "p-1", actor: "Worker A", tabId: "t-1", active: true }],
          },
        ],
        tabs: [
          { ...withDups.chrome!.tabs[0]!, id: "t-1", spaceId: "commodore:ops", title: "One", activeParticipantId: "p-1", activeActor: "Worker A" },
          { ...withDups.chrome!.tabs[0]!, id: "t-2", spaceId: "commodore:ops", title: "Two", activeParticipantId: "p-2", activeActor: "Worker B" },
          { ...withDups.chrome!.tabs[0]!, id: "t-3", spaceId: "commodore:ops", title: "Three" },
          { ...withDups.chrome!.tabs[0]!, id: "t-4", spaceId: "commodore:ops", title: "Login" },
        ],
      },
    };
    expect(deriveCrossSpaceHandoff(crossSpaceSnap, tEn)).toMatchObject({
      spaceId: "commodore:ops",
      spaceName: "Ops",
      actor: "M3",
      targetTabId: "t-4",
    });
    expect(orderSpaceTileTabs(crossSpaceSnap.chrome!.tabs, "t-4").map((tab) => tab.id)).toEqual([
      "t-4",
      "t-1",
      "t-2",
      "t-3",
    ]);
    expect(deriveSpaceOperators(crossSpaceSnap.chrome!.spaces[1]!, crossSpaceSnap.chrome!.tabs).map((op) => op.participantId)).toEqual([
      "p-1",
      "p-2",
    ]);

    // Handoff detail matches list disambiguator and flags mismatch + same-origin fallback for login requests.
    const handoff = deriveControlHandoffModel(
      withDups,
      {
        holder: "user",
        spaceId: "default",
        reason: "로그인을 완료해 주세요",
        attention: { reason: "로그인을 완료해 주세요", tabId: "t-a", tabTitle: "공유 상태" },
        pointer: null,
      },
      tKo,
      registry,
    );
    expect(handoff.requestedTabLabel).toBe("공유 상태 · 탭 1");
    expect(handoff.isDifferentTab).toBe(true);
    expect(handoff.sameSiteOtherTabCount).toBe(1);
    expect(handoff.sameSiteScopeText).toContain("같은 출처");

    // Closing t-a while opening t-d with the same title keeps t-b fixed at 탭 2 (never renumbered to 탭 1).
    const afterClose: ChromeSnapshot = {
      ...withDups,
      chrome: {
        ...withDups.chrome!,
        tabs: [
          withDups.chrome!.tabs[1]!,
          { ...base.chrome!.tabs[0]!, id: "t-d", spaceId: "default", title: "공유 상태", url: "https://app.example.com/d", displayNumber: 4 },
          withDups.chrome!.tabs[2]!,
        ],
      },
    };
    const stripAfter = deriveTabStripModel(afterClose, tKo, registry);
    expect(stripAfter.tabs.map((tab) => [tab.id, tab.disambiguator])).toEqual([
      ["t-b", "탭 2"],
      ["t-d", "탭 4"],
      ["t-c", null],
    ]);
  });

  it("resolves commodore space avatars by owner key, handles promoted/missing/malformed looks, and keeps non-commodore surfaces on default glyphs", () => {
    const tKo = createChromeTranslator("ko");
    // Default space always returns null (preserves home icon), even with a stray avatar field.
    expect(resolveSpaceAvatar({
      id: "default",
      kind: "default",
      label: "",
      avatar: { base: 5, tone: "amber" },
      viewportPreset: "responsive",
      driving: false,
      agentTabIds: [],
    })).toBeNull();

    // Plain stored commodore avatar.
    expect(resolveSpaceAvatar({
      id: "commodore:cmd-alpha",
      kind: "commodore",
      label: "보리",
      avatar: { base: 5, tone: "amber" },
      viewportPreset: "responsive",
      driving: false,
      agentTabIds: [],
    })).toEqual({
      commodoreId: "cmd-alpha",
      base: 5,
      tone: "amber",
      promoted: false,
      fallback: false,
    });

    // Promoted commodore avatar (16-18) locks tone to null.
    expect(resolveSpaceAvatar({
      id: "commodore:cmd-bori",
      kind: "commodore",
      label: "보리",
      avatar: { base: 17, tone: "rose" },
      viewportPreset: "responsive",
      driving: false,
      agentTabIds: [],
    })).toEqual({
      commodoreId: "cmd-bori",
      base: 17,
      tone: null,
      promoted: true,
      fallback: false,
    });

    // Missing or malformed avatar falls back deterministically from commodoreAvatarKey(commodoreId),
    // never guessed from display label.
    expect(resolveSpaceAvatar({
      id: "commodore:cmd-missing",
      kind: "commodore",
      label: "보리",
      viewportPreset: "responsive",
      driving: false,
      agentTabIds: [],
    })).toEqual({
      commodoreId: "cmd-missing",
      base: fallbackMongleBase(commodoreAvatarKey("cmd-missing")),
      tone: null,
      promoted: false,
      fallback: true,
    });

    expect(resolveSpaceAvatar({
      id: "commodore:cmd-bad",
      kind: "commodore",
      label: "보리",
      avatar: { base: 99, tone: "invalid" as unknown as null },
      viewportPreset: "responsive",
      driving: false,
      agentTabIds: [],
    })).toEqual({
      commodoreId: "cmd-bad",
      base: fallbackMongleBase(commodoreAvatarKey("cmd-bad")),
      tone: null,
      promoted: false,
      fallback: true,
    });

    // Empty stage: commodore-only empty states (local & remote) attach commodoreAvatar,
    // while default empty, unavailable, disconnected, unmanaged, and waiting keep null (globe).
    const base = buildPreviewSnapshot({
      mode: "managed",
      layout: "vertical-collapsed",
      scenario: "empty",
      surfaceMode: "pane",
      lang: "ko",
      platform: "darwin",
      spaceId: "commodore:cmd-bori",
      activeTabId: null,
    });
    const commodoreEmpty: ChromeSnapshot = {
      ...base,
      spaceId: "commodore:cmd-bori",
      chrome: {
        ...base.chrome!,
        available: true,
        activeTabId: null,
        tabs: [],
        spaces: [
          { id: "default", kind: "default", label: "", viewportPreset: "responsive", driving: false, agentTabIds: [] },
          {
            id: "commodore:cmd-bori",
            kind: "commodore",
            label: "보리",
            avatar: { base: 17, tone: null },
            viewportPreset: "responsive",
            driving: false,
            agentTabIds: [],
          },
        ],
      },
    };
    expect(deriveEmptyStageModel(commodoreEmpty, tKo).commodoreAvatar).toEqual({
      commodoreId: "cmd-bori",
      base: 17,
      tone: null,
      promoted: true,
      fallback: false,
    });
    expect(deriveEmptyStageModel({ ...commodoreEmpty, spaceId: "default" }, tKo).commodoreAvatar).toBeNull();
    expect(
      deriveEmptyStageModel(
        { ...commodoreEmpty, chrome: { ...commodoreEmpty.chrome!, available: false, reason: "shared" } },
        tKo,
      ).commodoreAvatar,
    ).toBeNull();

    // Remote view-only: connected commodore empty -> avatar; disconnected / unmanaged / waiting / default -> null.
    const remoteCommodoreEmpty: ChromeSnapshot = {
      ...commodoreEmpty,
      viewOnly: { place: "Mac", status: "connected" },
    };
    expect(deriveEmptyStageModel(remoteCommodoreEmpty, tKo).commodoreAvatar?.base).toBe(17);
    expect(
      deriveEmptyStageModel(
        { ...remoteCommodoreEmpty, viewOnly: { place: "Mac", status: "manager_disconnected" } },
        tKo,
      ).commodoreAvatar,
    ).toBeNull();
    expect(
      deriveEmptyStageModel(
        { ...remoteCommodoreEmpty, viewOnly: { place: "Mac", status: "unmanaged" } },
        tKo,
      ).commodoreAvatar,
    ).toBeNull();
    expect(
      deriveEmptyStageModel(
        { ...remoteCommodoreEmpty, spaceId: "default" },
        tKo,
      ).commodoreAvatar,
    ).toBeNull();
  });

  it("C2 + V1: tracks cross-space pendingCount/unexpired priority, compact viewport chip, auto-collapse rail, and scaled emulated frame", () => {
    const tKo = createChromeTranslator("ko");
    const now = 1_700_000_000_000;
    const base = buildPreviewSnapshot({
      mode: "managed",
      layout: "vertical-pinned",
      scenario: "active",
      surfaceMode: "pane",
      lang: "ko",
      platform: "win32",
      spaceId: "default",
      activeTabId: null,
    });

    // C2: Unexpired handoff sorts ahead of already-expired handoff and preserves total pendingCount.
    const multiState: ChromeSnapshot = {
      ...base,
      spaceId: "default",
      chrome: {
        ...base.chrome!,
        spaces: [
          { ...base.chrome!.spaces[0]!, id: "default", kind: "default", control: "agent", driving: false, agentTabIds: [] },
          {
            ...base.chrome!.spaces[0]!,
            id: "commodore:expired",
            kind: "commodore",
            label: "만료 스페이스",
            control: "user",
            driving: false,
            agentTabIds: [],
            attention: { reason: "오래된 요청", expiresAt: now - 5_000, tabId: "tab-e" },
          },
          {
            ...base.chrome!.spaces[0]!,
            id: "commodore:live",
            kind: "commodore",
            label: "진행 스페이스",
            control: "user",
            driving: false,
            agentTabIds: [],
            attention: { reason: "2FA 코드", expiresAt: now + 30_000, tabId: "tab-l" },
          },
        ],
        tabs: [
          { ...base.chrome!.tabs[0]!, id: "tab-e", spaceId: "commodore:expired" },
          { ...base.chrome!.tabs[0]!, id: "tab-l", spaceId: "commodore:live" },
        ],
      },
    };
    const cross = deriveCrossSpaceHandoff(multiState, tKo, now)!;
    expect(cross.spaceId).toBe("commodore:live");
    expect(cross.pendingCount).toBe(2);
    expect(cross.reason).toBe("2FA 코드");

    // V1-(1): Narrow Windows docked pane (356px, 138px caption) with viewport + bg chips compresses viewport chip
    // and collapses secondary bg chip so URL stays readable instead of collapsing to 16px.
    const narrowWin = deriveAddressBarOverflowLayout({
      stripWidthPx: 356,
      leadingPx: 0,
      trailingPx: 138,
      showNav: true,
      showClose: true,
      showViewMark: false,
      hasBgChip: true,
      hasViewportChip: true,
    });
    expect(narrowWin.compactViewportChip).toBe(true);
    expect(narrowWin.collapseBgChip).toBe(true);
    expect(narrowWin.availablePx).toBeGreaterThanOrEqual(136);

    // V1-(2): Narrow vertical panes auto-collapse pinned rail without mutating state.pinned.
    expect(shouldAutoCollapseRail(356, false)).toBe(true);
    expect(shouldAutoCollapseRail(RAIL_AUTO_COLLAPSE_WIDTH_PX, false)).toBe(false);
    expect(shouldAutoCollapseRail(356, true)).toBe(false);
    expect(deriveTabStripModel(base, tKo, undefined, true).pinned).toBe(false);
    expect(deriveTabStripModel(base, tKo, undefined, false).pinned).toBe(true);

    // V1-(3): Emulated viewport scales proportionally to fit narrow container and stays 1.0 when roomy.
    const narrowFrame = computeEmulatedFrameInPage(302, 650, { preset: "mobile", width: 375, height: 812, setBy: "agent" }, 1);
    expect(narrowFrame.emulated).toBe(true);
    expect(narrowFrame.scale).toBeCloseTo(650 / 812, 3);
    expect(narrowFrame.width).toBeLessThanOrEqual(302);
    expect(narrowFrame.height).toBeLessThanOrEqual(650);

    const roomyFrame = computeEmulatedFrameInPage(800, 900, { preset: "mobile", width: 375, height: 812, setBy: "agent" }, 1);
    expect(roomyFrame.scale).toBe(1);
    expect(roomyFrame.width).toBe(375);
    expect(roomyFrame.height).toBe(812);

    // V1 + V2: per-tab activeActions preservation after B finishes, non-locking other-tab scope, and bg chip fallback.
    const tEn = createChromeTranslator("en");
    const parallelSnap: ChromeSnapshot = {
      ...base,
      spaceId: "commodore:ops",
      control: {
        holder: "agent",
        spaceId: "commodore:ops",
        reason: null,
        targetScope: "other-tab",
        targetTabId: "t-1",
        activeActor: "Worker A",
        activeActors: ["Worker A"],
        activeAction: { tabId: "t-1", actor: "Worker A", tool: "wait_for", summary: "selector #done", startedAt: 1000, participantId: "p-a" },
        pointer: null,
      },
      chrome: {
        ...base.chrome!,
        activeTabId: "t-2",
        spaces: [
          {
            id: "commodore:ops",
            kind: "commodore",
            label: "Ops",
            viewportPreset: "responsive",
            driving: true,
            control: "agent",
            agentTabIds: ["t-1"],
            activeAction: { tabId: "t-1", actor: "Worker A", tool: "wait_for", summary: "selector #done", startedAt: 1000, participantId: "p-a" },
            activeActions: [
              { tabId: "t-1", actor: "Worker A", tool: "wait_for", summary: "selector #done", startedAt: 1000, participantId: "p-a" },
            ],
            activeOperators: [
              { participantId: "p-a", actor: "Worker A", tabId: "t-1", active: true },
              { participantId: "p-b", actor: "Worker B", tabId: "t-2", active: false },
            ],
          },
        ],
        tabs: [
          { ...base.chrome!.tabs[0]!, id: "t-1", spaceId: "commodore:ops", title: "Work Tab", activeActor: "Worker A", activeParticipantId: "p-a" },
          { ...base.chrome!.tabs[0]!, id: "t-2", spaceId: "commodore:ops", title: "User Tab", activeActor: undefined, activeParticipantId: undefined },
        ],
      },
    };
    const addr = deriveAddressBarModel(parallelSnap, tEn, false);
    expect(addr.agentLocked).toBe(false);
    expect(addr.inputDisabled).toBe(false);
    expect(addr.bgActiveAction).toMatchObject({ tabId: "t-1", actor: "Worker A", summary: "Waiting" });

    const strip = deriveTabStripModel(parallelSnap, tEn);
    const tab1 = strip.tabs.find((tab) => tab.id === "t-1")!;
    const tab2 = strip.tabs.find((tab) => tab.id === "t-2")!;
    expect(tab1.isWorking).toBe(true);
    expect(tab1.isAgent).toBe(true);
    expect(tab1.activeActor).toBe("Worker A");
    expect(tab1.closeLocked).toBe(true);
    // Worker B finished on t-2: no residual pulse, actor name, or close lock.
    expect(tab2.isWorking).toBe(false);
    expect(tab2.isAgent).toBe(false);
    expect(tab2.activeActor).toBeNull();
    expect(tab2.closeLocked).toBe(false);

    // 1:1 displayScale pan layout: two-pass deterministic gutter calculation (zero oscillation) + fit fallback.
    const mobileFit = computeEmulatedPanLayout(500, 600, { preset: "mobile", width: 375, height: 812, setBy: "user", displayScale: "fit" }, 1);
    expect(mobileFit.actualScale).toBe(false);
    expect(mobileFit.gutterRight).toBe(0);
    expect(mobileFit.gutterBottom).toBe(0);
    expect(mobileFit.maxPanY).toBe(0);

    const mobileActualYOnly = computeEmulatedPanLayout(500, 600, { preset: "mobile", width: 375, height: 812, setBy: "user", displayScale: "actual" }, 1);
    expect(mobileActualYOnly.actualScale).toBe(true);
    expect(mobileActualYOnly.needsPanY).toBe(true);
    expect(mobileActualYOnly.needsPanX).toBe(false);
    expect(mobileActualYOnly.gutterRight).toBe(14);
    expect(mobileActualYOnly.gutterBottom).toBe(0);
    expect(mobileActualYOnly.stageWidth).toBe(486);
    expect(mobileActualYOnly.maxPanY).toBe(212);

    // Two-pass: 380px outer width fits 375px until the 14px vertical gutter reduces stageWidth to 366px -> triggers X gutter cleanly.
    const mobileActualBoth = computeEmulatedPanLayout(380, 600, { preset: "mobile", width: 375, height: 812, setBy: "user", displayScale: "actual" }, 1);
    expect(mobileActualBoth.needsPanY).toBe(true);
    expect(mobileActualBoth.needsPanX).toBe(true);
    expect(mobileActualBoth.gutterRight).toBe(14);
    expect(mobileActualBoth.gutterBottom).toBe(14);
    expect(mobileActualBoth.stageWidth).toBe(366);
    expect(mobileActualBoth.stageHeight).toBe(586);
    expect(mobileActualBoth.maxPanX).toBe(9);
    expect(mobileActualBoth.maxPanY).toBe(226);

    // Unified activeViewport model & pendingNavKind disablement.
    const mobileSnap: ChromeSnapshot = {
      ...base,
      chrome: {
        ...base.chrome!,
        viewport: { preset: "mobile", width: 375, height: 812, setBy: "user", displayScale: "fit" },
      },
    };
    const mobileAddr = deriveAddressBarModel(mobileSnap, tEn, false, {
      pageAreaSize: { width: 500, height: 650 },
      pendingNavKind: "back",
    });
    expect(mobileAddr.backDisabled).toBe(true);
    expect(mobileAddr.forwardDisabled).toBe(true);
    expect(mobileAddr.reloadDisabled).toBe(true);
    expect(mobileAddr.activeViewport).toMatchObject({
      width: 375,
      height: 812,
      displayScale: "fit",
      scalePercent: 80,
      canToggleScale: true,
    });
  });
});
