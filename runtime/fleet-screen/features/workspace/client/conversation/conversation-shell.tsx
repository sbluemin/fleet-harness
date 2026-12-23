import { SwarmGlyph } from "../../../objectives/client/swarm-glyph.js";
import { useManagedServer } from "../../../../core/client/src/runtime/managed-server.js";
import { createPortal } from "react-dom";
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type ComponentProps, type CSSProperties, type ReactNode, type RefObject } from "react";

import { getConsoleAreaRect, getFixedOrigin, subscribeConsoleAreaResize, useConsoleAreaRect } from "@fleet-console/ui/console-area";
import { PopupPortal, usePopupDismiss, usePopupLayerId } from "@fleet-console/ui/popup-layer";
import { FeatureErrorBoundary, useViewportFit } from "@fleet-console/ui/react";
import { resolveLocalizedText } from "@fleet-console/i18n/translate";
import type { ConversationSurfaceContext, ConversationSurfaceDescriptor } from "../../shared/conversation-surfaces.js";
import type { ObjectiveKindDescriptor } from "../../../execution/shared/client-contract.js";
import { findAgentObjectiveKind } from "../../../execution/shared/objective-kind.js";
import type { RailEntryDescriptor } from "../../shared/rail.js";

import { useConsoleLocale, useT } from "../../../../core/client/src/i18n/index.js";
import { useConsoleState } from "../../../../core/client/src/hooks/use-store.js";
import type { ArenaInsets } from "./arena-insets.js";
import type { ConsoleState, ObjectiveGeometry, ObjectiveRecord } from "../../../../core/client/src/integration/types.js";
import { selectNestedBody, setActiveObjective, toggleObjectiveSearch } from "../../../../core/client/src/integration/store.js";
import { useFeatureRegistry, type ResolvedConversationSurface } from "../../../../core/client/src/integration/feature-registry.js";
import { useHostCapabilities } from "../../../../core/client/src/integration/use-host-capabilities.js";
import { ObjectiveBodySlot, type ObjectiveBodyConfig } from "../../../../core/client/src/chrome/pane/objective-body-pool.js";
import { SidebarEmblemMenu } from "./conversation-dock.js";
export { SideBarRosterFailureBar } from "./conversation-dock.js";
import { MIN_PANEL_WIDTH, RightRail, RailToolIcons, type RailToolContext } from "../../../../core/client/src/chrome/rail/right-rail.js";
import { ToolbarTipLayer } from "../../../../core/client/src/chrome/toolbar/toolbar-tip.js";
import { dismissRailPanel, getRailStoreSnapshot, openRailPanel, useRailActivePanelId } from "../../../../core/client/src/chrome/rail/rail-store.js";
import { useOptionalActiveServerStore, useOptionalScreenSlots, useOptionalSlotValue } from "../../../../core/client/src/runtime/screen-context.js";
import { useServerBootState } from "../../../../core/client/src/runtime/server-boot.js";
import { StoppedConnectionCard } from "../../../../core/client/src/app/connection-status-card.js";
import { mountConversationObjectiveTabsHost, useConversationObjectiveTabPanels, type ConversationTabSection } from "../../../../core/client/src/chrome/rail/objective-tabs.js";
import { useTheaterLabel } from "../../../../core/client/src/hooks/use-store.js";
import { useTheaterInboxState } from "../theater-inbox/store.js";
import { useDesktopRailEntries, type RailEntryBinding } from "../../../../core/client/src/chrome/pane/pane-registry.js";
import { SETTINGS_RAIL_ENTRY_ID } from "../../../settings/client/settings-entry.js";
import { objectiveRecordAvatarKey, type MongleState } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { CaptionTipHost, CaptionWorldGlyph } from "../components/caption-actions.js";
import { TheaterGlyph } from "../components/theater-glyph.js";
import { AvatarEditor, KeyedAvatar, ObjectiveAvatar, objectiveRecordAvatarRole, objectiveRecordMongleState } from "../avatars.js";
import { useAvatarAccent } from "../avatar-accent.js";
import { pluginRuntimeState } from "../../../execution/client/objective-activity.js";
import { BROWSER_COMPANION_ID } from "../../../execution/client/agent/browser-companion.js";
import { openBrowserPane, closeBrowserSurface, useBrowserSurface } from "../../../browser/client/browser-surface.js";
import { publishBrowserPluginAttach } from "../../../browser/client/browser-engine.js";
import { useDesktopTransparentTitleBarOverlay } from "../../../../core/client/src/integration/desktop-shell.js";
import {
  isNonHomeScopedRecoveryMode,
  isServerConnectionStoppedForStage,
  openAddServerModal,
  usePendingServerJump,
  type PendingServerJump,
} from "../../../../core/client/src/runtime/server-navigation.js";
import { ObjectiveCaptionContributions } from "../objective-contributions.js";
import { useClusterIndex, useObjectiveClusters } from "../objective-clusters.js";
import { commanderOwnerOf } from "../commander-tab/commander-rows.js";
import { ObjectiveChipCommodore } from "./objective-chip-commodore.js";
import { openCommodoreConversation } from "../../../commodore/client/commodore-conversation.js";
import { COMMODORE_SURFACE_ID } from "../../../commodore/client/commodore-conversation-nav.js";
import { TASKFORCE_SURFACE_ID } from "../../../commodore/client/taskforce/nav.js";
import { ADMIRAL_SURFACE_ID, openAdmiralConversation } from "../../../admiral/client/index.js";
import { getAdmiralT } from "../../../admiral/client/i18n.js";
import { CommanderObjectivePanel } from "../../../commodore/client/commodore-objective-panel.js";
import {
  setActiveCommanderPanelHost,
  useCommanderObjectivePanelState,
} from "../../../commodore/client/commodore-objective-panel-store.js";
import { findAnyObjective, subscribeObjectiveOrFinished } from "../../../objectives/client/objectives-state.js";
import { openObjectiveDetail } from "../../../objectives/client/unified-detail-nav.js";
import { PluginObjectiveRenderer } from "../objective-renderer.js";
import { buildObjectiveHeaderMembers, ConversationAvatarHeader } from "./conversation-avatar-header.js";
import { publishConversationClusters, publishConversationStandIn, publishConversationSubject, useConversationBodyRenderer, useConversationObjectiveRename, useConversationStandIn, useConversationStandInComposer } from "./conversation-slots.js";
import { ConversationPill, ConversationPillContext, PILL_MORPHING_CLASS, useConversationPillHost } from "./pill-takeover.js";
import { useInlineRename } from "../../../../core/client/src/integration/use-inline-rename.js";
import { closeConversationSurface, useConversationSurface, useConversationStageEmpty, type ConversationSurfaceSelection } from "./conversation-surface-store.js";
import { TaskforceCreateMenu } from "../../../commodore/client/taskforce/create-menu.js";
import { requestCommodoreCreate } from "../../../commodore/client/commodore-create-modal.js";
import { useCommodoreList } from "../../../commodore/client/commodore-list.js";
import { ConsoleGlyph } from "../sidebar/sidebar-menu-icons.js";
import { theaterLabelOf as theaterLabelFromOwner } from "../../../commodore/client/theater-owner.js";
import { ConversationWorkbench } from "./workbench/conversation-workbench.js";
import { computeWorkbenchGeometry } from "./workbench/workbench-geometry.js";
import { useConversationWorkbenchHost, useConversationWorkLocation } from "./workbench/workbench-host.js";
import { getWorkbenchKey, isWorkbenchEntryShown, subscribeWorkbench, isWorkbenchSurfaceShown, useWorkbenchFocusedTileId, useWorkbenchLayout, workbenchLayoutKeeping } from "./workbench/workbench-store.js";
import { ContextRailHost } from "./context-rail/rail.js";
import { setContextFlyout, useContextRailState } from "./context-rail/store.js";
import type { ContextRailScope } from "../../shared/context-rail.js";
import { setSideBarConversationCompact, useSideBarState } from "../sidebar/objective-records-side-bar-store.js";
import { CommandBoardStage } from "../command-board/command-board.js";
import {
  clearCommandBoardReturnOrigin,
  openCommandBoard,
  useCommandBoardOpen,
  useCommandBoardReturnTarget,
} from "../command-board/command-board-store.js";
import { onStageViewOpen, useActiveStageViewId } from "./stage-view-store.js";
import {
  armStageComposerReturn,
  clearStageComposerReturn,
  consumeStageComposerReturn,
  ConversationStageComposerContext,
  getEngagedStageComposerConversationId,
  setStageComposerCovered,
} from "./conversation-composer-focus.js";
import { ConversationDockHost } from "./conversation-dock-height.js";
import {
  CONVERSATION_MIN_WIDTH,
  CONVERSATION_RESERVED_ARENA_WIDTH,
  CONVERSATION_SIDE_PANEL_DRAWER_PX,
  CONVERSATION_SIDE_PANEL_MIN_WIDTH_PX,
  CONVERSATION_SIDE_PANEL_SIDEBAR_COMPACT_PX,
  conversationSidePanelDockMinStagePx,
} from "./conversation-layout.js";
import "./conversation.css";

/**
 * 데스크톱 ObjectiveRecords 셸 — 왼쪽 사이드바, 가운데 대화(채팅 본문 + 카드 레일), 오른쪽 인-패널·세부 정보 패널 구조다.
 * 본문 geometry는 칸의 실측이고, 이전 패널 좌표 저장은 변경하지 않는다.
 */

export { CONVERSATION_MIN_WIDTH, CONVERSATION_RESERVED_ARENA_WIDTH };

/** 셸이 서 있는 동안 오른쪽 패널 앞 묶음(Theater Inbox 탭)을 레일 목록에 싣는다. 그리는 것은 없다. */
export function ConversationShellHost(): null {
  useEffect(() => mountConversationObjectiveTabsHost(), []);
  return null;
}

/**
 * 대화 옆 도구 칸으로 여는 엔트리 — 코어 탭(Theater 칸)·설정이 아닌 페인 엔트리.
 * 이 엔트리들은 대화별 작업대가 연다(시안 v2 「정해진 것」).
 */
export function isWorkbenchToolBinding(binding: RailEntryBinding): boolean {
  return !binding.core && binding.panes.length > 0 && binding.entry.conversationTab !== true && binding.entry.id !== SETTINGS_RAIL_ENTRY_ID;
}

// ── 사이드바 위·아래 줄 ────────────────────────────────────────────────────

const SearchGlyph = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.2" fill="none" stroke="currentColor" strokeWidth="1.3" /><path d="M10.4 10.4 13.5 13.5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" /></svg>
);
const PlusGlyph = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.2v9.6M3.2 8h9.6" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
);

/**
 * 사이드바 맨 위 줄 오른쪽 — 플릿 앰블럼 메뉴(도움말·설정), 찾기(⌘K)와 만들기 메뉴. 「+」에서 새 사령관과 새 TaskForce를 고른다.
 * Desktop 셸이 콘솔 추가를 받을 때는 맨 아래에 구분선과 콘솔 추가를 둔다. 좁은 열에는 앰블럼만 남는다.
 * 새 Theater는 새 세션 화면의 「Theater 추가…」와 팔레트(⌘K)에 있다.
 */
export function ConversationSideBarActions() {
  const t = useT();
  const compact = useSideBarState().compact;
  const slots = useOptionalScreenSlots();
  const canAddServer = slots?.connections.manage !== null && slots !== null;
  // 좁은 열은 앰블럼만 남긴다. 찾기(⌘K)와 만들기는 팔레트·단축키로 닿고, 플릿 브라우저는 대화 우측 레일 맨 아래 칩이 연다.
  if (compact) return <span className="conversation-side-actions"><SidebarEmblemMenu /></span>;
  return (
    <span className="conversation-side-actions">
      <SidebarEmblemMenu />
      <button type="button" className="conversation-round" onClick={toggleObjectiveSearch} aria-label={t("conversation.side.search")} title={t("conversation.side.search")}>
        <SearchGlyph />
      </button>
      <TaskforceCreateMenu extraCount={canAddServer ? 1 : 0} extra={canAddServer ? (close) => (
        <button type="button" role="menuitem" className="theater-menu-item" onClick={() => { close(); openAddServerModal(); }}>
          <span className="theater-menu-check" aria-hidden="true"><ConsoleGlyph remote /></span>
          <span className="theater-menu-label">{t("chrome.hosts.add")}</span>
        </button>
      ) : undefined}><PlusGlyph /></TaskforceCreateMenu>
    </span>
  );
}

/**
 * 오른쪽 패널 머리 — 탭을 선언한 표면(TaskForce 등)이나 Theater 설정만 선다. 작전구역 도구 글리프는 이 머리가 아니라
 * 가운데 대화 머리 줄의 공통 도구모음(ConversationToolbar)에 선다.
 */
export function ConversationRightRail(props: ComponentProps<typeof RightRail>) {
  const slots = useOptionalScreenSlots();
  const activeServer = useOptionalActiveServerStore();
  const activeServerStatus = useOptionalSlotValue(activeServer?.connection.status ?? null, "open");
  const activeServerBoot = useServerBootState(activeServer);
  const activeServerManaged = useManagedServer(activeServer);
  const stageConnectionStopped = isNonHomeScopedRecoveryMode(slots, activeServer)
    && isServerConnectionStoppedForStage(activeServerStatus, activeServerBoot, activeServerManaged.lifecycle);
  const surface = useConversationSurface();
  const { conversationSurfaces, stageViews } = useFeatureRegistry();
  const activeStageViewId = useActiveStageViewId();
  const stageViewOpen = activeStageViewId !== null && stageViews.some((view) => view.id === activeStageViewId);
  const state = useConsoleState();
  const language = useConsoleLocale() === "ko" ? "ko" : "en";
  const descriptor = surface === null ? null : conversationSurfaces.find((entry) => entry.id === surface.surfaceId) ?? null;
  useConversationSurfaceHead(descriptor);
  const context = surface && descriptor ? { params: surface.params, language, theme: state.activeTheme, close: () => closeConversationSurface(descriptor.id) } as const : null;
  const avatarKey = context ? descriptor?.avatar?.(context)?.key ?? null : null;
  const accent = useAvatarAccent(avatarKey);
  const activeId = useRailActivePanelId();
  const entries = useDesktopRailEntries();
  // 설정·파일 같은 전역/작전구역 도구는 중립으로 남고, 대화에 딸린 탭만 주인의 색을 받는다.
  const tabs = useConversationObjectiveTabPanels();
  const ownedPanel = tabs.some((tab) => tab.id === activeId) || entries.some(({ entry }) => entry.id === activeId && isConversationTab(entry));
  return <RightRail {...props} hidden={props.hidden === true || stageViewOpen || stageConnectionStopped} {...(ownedPanel && accent ? { panelClassName: "workspace-avatar-panel", panelStyle: accent } : {})} />;
}

export function ConversationPanelHeader({ context }: { readonly context: RailToolContext }) {
  const t = useT();
  const sections = usePanelSections();
  const rowRef = useRef<HTMLDivElement | null>(null);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const [overflow, setOverflow] = useState<readonly OverflowTab[]>([]);
  const [menuOpen, setMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const moreLayerId = usePopupLayerId();
  const moreOpen = menuOpen && overflow.length > 0;
  const moreAnchorRefs = useMemo(() => [moreRef] as const, []);
  // 레일 칸(.right-rail-panel-slot)은 overflow: hidden 이라 단추 아래 absolute 로 열면 레일 왼쪽 경계 밖이 잘린다.
  // 정식 팝업 층(PopupPortal)에 단추 맞춘 fixed 로 띄우고, Console 영역 밖으로 나가는 몫은 뒤이은 useViewportFit 이 밀어 넣는다.
  useLayoutEffect(() => {
    const menu = moreMenuRef.current;
    const anchor = moreRef.current;
    if (!moreOpen || !menu || !anchor) return;
    const place = () => {
      const area = getConsoleAreaRect();
      const origin = getFixedOrigin(menu);
      const rect = anchor.getBoundingClientRect();
      menu.style.top = `${Math.round(rect.bottom - origin.y)}px`;
      menu.style.right = `${Math.round(area.right - rect.right)}px`;
    };
    place();
    return subscribeConsoleAreaResize(place);
  }, [moreOpen]);
  useViewportFit(moreMenuRef, moreOpen);
  usePopupDismiss({
    open: moreOpen,
    layerId: moreLayerId,
    surfaceRef: moreMenuRef,
    anchorRefs: moreAnchorRefs,
    outsidePolicy: "topmost",
    onDismiss: (reason) => {
      setMenuOpen(false);
      if (reason === "escape") moreRef.current?.focus();
    },
  });
  // 탭은 한 줄이다 — 넘치는 탭은 줄에서 걷고 「더보기」 메뉴에 모은다. 탭 단추는 RailToolIcons 의 것 그대로이고(켜짐·순서·배지),
  // 이 머리는 어느 단추가 줄에 들어가는지만 잰다. 메뉴의 항목은 걷힌 단추를 대신 누른다.
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      for (const item of row.querySelectorAll<HTMLElement>("[data-overflow]")) item.removeAttribute("data-overflow");
      // 「⋯」는 줄 바깥(오른쪽 형제)에 서므로 줄이 그만큼 좁아지면 다시 잰다 — 따로 자리를 남기지 않는다.
      const rowLeft = row.getBoundingClientRect().left;
      const hidden: OverflowTab[] = [];
      for (const group of row.children) {
        if (!(group instanceof HTMLElement)) continue;
        const items = [...group.querySelectorAll<HTMLElement>(".right-rail-ico")];
        if (items.every((item) => item.getBoundingClientRect().right - rowLeft <= row.clientWidth)) continue;
        const limit = row.clientWidth;
        let cut = false;
        for (const item of items) {
          if (!cut && item.getBoundingClientRect().right - rowLeft > limit) cut = true;
          if (!cut) continue;
          item.setAttribute("data-overflow", "true");
          if (item.classList.contains("right-rail-ico")) {
            hidden.push({ label: item.innerText.trim() || item.getAttribute("aria-label") || "", active: item.classList.contains("is-active"), element: item });
          }
        }
      }
      setOverflow((current) => sameOverflow(current, hidden) ? current : hidden);
    };
    const schedule = () => { if (frame === 0) frame = requestAnimationFrame(measure); };
    measure();
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    resize?.observe(row);
    // 탭이 서고 걷히거나(Objective 탭) 켜짐이 바뀌면 다시 잰다. 이 머리가 다는 data-overflow 는 관찰하지 않는다.
    const mutation = typeof MutationObserver === "undefined" ? null : new MutationObserver(schedule);
    mutation?.observe(row, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["class"] });
    return () => { resize?.disconnect(); mutation?.disconnect(); if (frame !== 0) cancelAnimationFrame(frame); };
  }, []);
  useEffect(() => { if (overflow.length === 0) setMenuOpen(false); }, [overflow.length]);
  const hiddenActive = overflow.find((tab) => tab.active) ?? null;
  return (
    <div className="conversation-panel-head">
      {/* 맨 위 줄 — 원형 단추(닫기)만 선다. Desktop 에서는 이 줄의 빈 자리가 창을 끄는 자리다. */}
      <div className="conversation-panel-toolbar">
        <span className="conversation-panel-toolbar-spacer" aria-hidden="true" />
        <button type="button" className="conversation-round conversation-panel-close" onClick={() => { const active = getRailStoreSnapshot().activePanelId; if (active !== null) dismissRailPanel(active); }} aria-label={t("conversation.panel.close")} title={t("conversation.panel.close")}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
        </button>
      </div>
      <ConversationPanelIdentity />
      {/* Theater 를 연 동안(Theater Inbox 를 패널로 옮긴 자리) 섹션이 둘 이상이면 — 사령관 | Theater 설정 — 섹션 줄이 탭 줄 위에 선다.
          고른 섹션의 칸만 탭 줄에 선다. */}
      {sections.list.length >= 2 ? (
        <div className="conversation-panel-sections" role="group" aria-label={t("theaterInbox.panelSections")}>
          {sections.list.map((section) => (
            <button
              key={section.id}
              type="button"
              className={`conversation-panel-section${section.id === sections.activeId ? " is-active" : ""}`}
              aria-pressed={section.id === sections.activeId}
              onClick={() => sections.open(section.id)}
            >
              {section.title}
            </button>
          ))}
        </div>
      ) : null}
      {/* 이름 아래 한 줄 — Theater Inbox 글자 탭이 한 줄에 선다.
          켜진 것은 둥근 면 하나로 말한다. 넘치는 탭은 줄 끝 「⋯」 메뉴에 모인다. */}
      <div className="conversation-panel-segments">
        <div className="conversation-panel-segment-row" ref={rowRef}>
          <span className="conversation-panel-tabs">
            <RailToolIcons context={context} variant="text" scope="core" {...(sections.filter ? { coreFilter: sections.filter } : {})} />
          </span>
        </div>
        <span className={`conversation-panel-more-wrap${overflow.length > 0 ? "" : " is-idle"}`}>
          <button
            type="button"
            ref={moreRef}
            className={`conversation-panel-more${hiddenActive ? " is-active" : ""}`}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label={hiddenActive ? hiddenActive.label : t("conversation.panel.more")}
            title={hiddenActive ? hiddenActive.label : t("conversation.panel.more")}
            tabIndex={overflow.length > 0 ? 0 : -1}
            aria-hidden={overflow.length > 0 ? undefined : true}
            onClick={() => setMenuOpen((open) => !open)}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="3.5" cy="8" r="1.2" fill="currentColor" /><circle cx="8" cy="8" r="1.2" fill="currentColor" /><circle cx="12.5" cy="8" r="1.2" fill="currentColor" /></svg>
          </button>
          <PopupPortal open={moreOpen} layerId={moreLayerId} mode="modal">
            <div ref={moreMenuRef} className="conversation-panel-more-menu" role="menu">
              {overflow.map((tab) => (
                <button
                  key={tab.label}
                  type="button"
                  role="menuitemradio"
                  aria-checked={tab.active}
                  className={`conversation-panel-more-item${tab.active ? " is-active" : ""}`}
                  onClick={() => { setMenuOpen(false); tab.element.click(); }}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </PopupPortal>
        </span>
      </div>
    </div>
  );
}

function isConversationTab(entry: RailEntryDescriptor): boolean {
  return entry.conversationTab === true;
}

/** 플러그인 대화의 머리 값(아바타 얼굴 등)은 플러그인 저장소에 산다 — 그 대화가 알리면 머리·오른쪽 패널 머리를 다시 그린다. */
export function useConversationSurfaceHead(descriptor: Pick<ConversationSurfaceDescriptor, "subscribe"> | null): void {
  const [, refresh] = useReducer((count: number) => count + 1, 0);
  const subscribe = descriptor?.subscribe;
  useEffect(() => (subscribe ? subscribe(refresh) : undefined), [subscribe]);
}

/**
 * 패널 머리의 이름 — 고칠 수 있으면 쉴 때 hover 에 은은한 둥근 배경이 서고, 누르면 같은 자리·같은 글꼴로 캐럿 편집이 열린다.
 * Enter 확정·Esc 취소·blur 확정은 사이드바 칩과 같은 `useInlineRename` 관례다. 비었거나 그대로인 이름은 보내지 않는다.
 */
function PanelIdentityName({ title, onRename, subject = "objective" }: { readonly title: string; readonly onRename?: ((title: string) => void) | undefined; readonly subject?: "objective" | "surface" }) {
  const t = useT();
  const editButtonRef = useRef<HTMLButtonElement | null>(null);
  const label = subject === "objective" ? t("sidebar.chip.renameAria", { title }) : t("conversation.panel.renameAria", { title });
  const rename = useInlineRename({
    currentTitle: title,
    onCommit: (next) => {
      const trimmed = next.trim();
      if (onRename && trimmed && trimmed !== title) onRename(trimmed);
    },
  });
  // 이름 편집 중 Esc는 팝오버를 닫기 전에 인라인 편집만 먼저 취소한다(LIFO).
  usePopupDismiss({
    open: rename.renaming,
    surfaceRef: rename.inputRef,
    dismissOnOutsidePointer: false,
    dismissOnEscape: true,
    onDismiss: (reason) => {
      rename.cancel();
      if (reason === "escape") requestAnimationFrame(() => editButtonRef.current?.focus());
    },
  });
  if (!onRename) return <strong className="conversation-panel-identity-name">{title}</strong>;
  if (rename.renaming) {
    return (
      <input
        className="conversation-panel-identity-name conversation-panel-identity-input"
        ref={rename.inputRef}
        value={rename.draftTitle}
        aria-label={label}
        onChange={(e) => rename.setDraftTitle(e.target.value)}
        onKeyDown={rename.handleKeyDown}
        onBlur={rename.handleBlur}
      />
    );
  }
  return (
    <strong className="conversation-panel-identity-name">
      <button ref={editButtonRef} type="button" className="conversation-panel-identity-edit" title={label} onClick={rename.begin}>{title}</button>
    </strong>
  );
}

/** 오른쪽 패널 머리 가운데 — Theater 설정 또는 오른쪽 패널 탭을 선언한 표면의 표식과 이름. 대상이 없으면 서지 않는다. */
function ConversationPanelIdentity() {
  const inbox = useTheaterInboxState();
  const theaterLabel = useTheaterLabel(inbox?.theaterId);
  const surface = useConversationSurface();
  const { conversationSurfaces } = useFeatureRegistry();
  const state = useConsoleState();
  const language = useConsoleLocale() === "ko" ? "ko" : "en";
  const centerSurface = surface === null ? null : conversationSurfaces.find((candidate) => candidate.id === surface.surfaceId) ?? null;
  useConversationSurfaceHead(centerSurface);
  // Theater 를 연 동안 패널은 그 Theater 의 것이다 — Theater 는 정체성이 아니므로 표식은 Theater 표식이다.
  // 가운데 칸에 그 Theater 를 대신하는 대화가 서 있으면 표식과 이름은 그 대화의 것이다 — 패널을 어느 길로 열든 머리가 같다.
  if (inbox !== null && theaterLabel !== null) {
    const context = centerSurface !== null && surface !== null
      ? { params: surface.params, language, theme: state.activeTheme, close: () => closeConversationSurface(centerSurface.id) } as const
      : null;
    let owner: { readonly title: string; readonly label: string; readonly state: MongleState; readonly rename: ((title: string) => void) | null } | null = null;
    let faceKey: string | null = null;
    try {
      if (centerSurface !== null && context !== null && centerSurface.theater?.(context)?.theaterId === inbox.theaterId) {
        const avatar = centerSurface.avatar?.(context) ?? null;
        if (avatar?.key) faceKey = avatar.key;
        owner = { title: centerSurface.title(context), label: avatar?.label ?? centerSurface.title(context), state: avatar?.state ?? "idle", rename: centerSurface.rename?.(context) ?? null };
      }
    } catch { owner = null; }
    return (
      <div className="conversation-panel-identity">
        {faceKey
          ? <AvatarEditor avatarKey={faceKey} role="commodore" state={owner?.state ?? "idle"} size={64} label={owner?.label ?? theaterLabel} figure />
          : <span className="conversation-panel-identity-mark" aria-hidden="true"><TheaterGlyph size={18} /></span>}
        <PanelIdentityName title={owner?.title ?? theaterLabel} onRename={owner?.rename ?? undefined} subject="surface" />
      </div>
    );
  }
  return null;
}

/**
 * 패널 머리의 Theater 섹션 — 앞 묶음 탭에 붙은 섹션 꼬리표(ConversationTabSection)로 줄을 세운다. Theater 를 연 동안에는 그
 * Theater 의 섹션 탭만 서고(대상 Objective 의 탭은 걷힌다), 섹션이 둘 이상이면 고른 섹션의 칸만 탭 줄에 선다. 고른 섹션은 켜진
 * 탭의 섹션이고, 도구를 켠 동안은 마지막으로 고른 섹션을 그대로 보인다.
 */
function usePanelSections(): {
  readonly list: readonly ConversationTabSection[];
  readonly activeId: string | null;
  readonly filter: ((entryId: string) => boolean) | null;
  readonly open: (sectionId: string) => void;
} {
  const tabs = useConversationObjectiveTabPanels();
  const inbox = useTheaterInboxState();
  const activePanelId = useRailActivePanelId();
  const theaterId = inbox?.theaterId ?? null;
  const last = useRef<string | null>(null);
  const visible = theaterId === null ? tabs : tabs.filter((tab) => tab.section?.theaterId === theaterId);
  const list: ConversationTabSection[] = [];
  for (const tab of visible) if (tab.section && !list.some((section) => section.id === tab.section?.id)) list.push(tab.section);
  const activeTab = visible.find((tab) => tab.id === activePanelId);
  if (activeTab?.section) last.current = activeTab.section.id;
  const activeId = list.some((section) => section.id === last.current) ? last.current : list[0]?.id ?? null;
  const sectioned = list.length >= 2;
  const filter = theaterId === null && !sectioned ? null : (entryId: string) => {
    const tab = tabs.find((candidate) => candidate.id === entryId);
    if (!tab) return true;
    if (theaterId !== null && tab.section?.theaterId !== theaterId) return false;
    return !sectioned || tab.section?.id === activeId;
  };
  const open = (sectionId: string) => {
    const first = visible.find((tab) => tab.section?.id === sectionId);
    last.current = sectionId;
    if (first) openRailPanel(first.id);
  };
  return { list, activeId, filter, open };
}

/** 머리 pill 이름의 우선 하한 — 도구를 모두 「⋯」로 걷은 뒤 이 폭까지 줄이고, 그래도 모자라면 하한을 풀어 말줄임한다(짧은 이름은 그 폭). */
const TITLE_FLOOR = 96;
/** 말줄임한 이름을 남길 최소 폭 — 한글 서너 글자 자리도 없을 때만 표식으로 접는다(이름이 더 짧으면 그 폭). */
const TITLE_COMPACT_MIN = 48;
/** 머리 pill 부제(「· 구성원 n」 등)의 하한 — 줄이 모자라면 부제가 가장 먼저 이 폭까지 말줄임으로 줄어든다. */
const SUB_FLOOR = 28;
/** 머리 pill 의 폭 상한(conversation.css `.conversation-pill` max-width) — 이 상한 때문에 잘린 이름은 자리 부족이 아니다. */
const PILL_TITLE_CAP = 620;
/** 칩과 그 오른쪽 도구 묶음 사이의 틈 — conversation.css `.conversation-pill-tools-chip` 의 left(--space-2)와 같다. */
const TOOLS_CHIP_GAP = 8;
/** 칩 묶음 오른쪽 끝과 맨 위 줄 주소줄 왼쪽 끝 사이의 틈 — `--space-3`(12px). */

interface OverflowTab {
  readonly label: string;
  readonly active: boolean;
  readonly element: HTMLElement;
}

function sameOverflow(a: readonly OverflowTab[], b: readonly OverflowTab[]): boolean {
  return a.length === b.length && a.every((tab, index) => tab.element === b[index]!.element && tab.active === b[index]!.active && tab.label === b[index]!.label);
}

// ── 가운데 대화 칸 ─────────────────────────────────────────────────────────

interface ConversationStageProps {
  readonly state: ConsoleState;
  readonly insets: ArenaInsets;
  readonly language: "en" | "ko";
  readonly objectiveRecordKinds: readonly ObjectiveKindDescriptor[];
  readonly onClose: (objectiveId: string) => void;
  /** 머리 줄 공통 도구모음의 문맥 — 보이는 대화의 Theater(useViewedTheaterId)로 만든다. 오른쪽 패널 본문과 같은 Theater 다. */
  readonly toolContext: RailToolContext;
}

/**
 * 가운데 칸의 대상 — 활성 Objective. 활성이 풀려도(크롬을 눌러도) 방금 보던 대화는 남긴다. 처음 열었을 때처럼 본 것이 없으면
 * 그 작전구역에서 가장 최근에 움직인 대화를 보인다 — 빈 칸보다 이어서 볼 대화가 먼저다.
 */
function useStageSubject(state: ConsoleState, pendingJump: PendingServerJump | null): ObjectiveRecord | null {
  const activeServerId = useOptionalActiveServerStore()?.id ?? null;
  const prevServerIdRef = useRef<string | null>(activeServerId);
  const lastRef = useRef<string | null>(null);
  if (prevServerIdRef.current !== activeServerId) {
    prevServerIdRef.current = activeServerId;
    lastRef.current = null;
  }
  const empty = useConversationStageEmpty();
  if (empty) { lastRef.current = null; return null; }
  const objectiveRecordOf = (id: string | null) => id === null ? null : state.objectiveRecords.find((objectiveRecord) => objectiveRecord.id === id) ?? null;
  if (pendingJump !== null) {
    // 서버 간 점프 대상이 정해져 있으면 기본 선택(active·lastRef·latest) 마운트를 건너뛰어 다른 Objective 소켓이 먼저 열리지 않게 한다.
    // 좌측 목표 행 점프 역시 사령관 1:1 + 우측 공용 상세로 직행하므로 목표 세션 소켓을 미리 열지 않는다.
    lastRef.current = null;
    return null;
  }
  const active = objectiveRecordOf(state.activeObjectiveId);
  const latest = () => state.objectiveRecords
    .reduce<ObjectiveRecord | null>((best, objectiveRecord) => (best === null || objectiveRecord.ts.updatedAt > best.ts.updatedAt ? objectiveRecord : best), null);
  const subject = active ?? objectiveRecordOf(lastRef.current) ?? latest();
  lastRef.current = subject?.id ?? null;
  return subject;
}

export function ConversationStage({ state, insets, language, objectiveRecordKinds, onClose, toolContext }: ConversationStageProps) {
  const t = useT();
  const slots = useOptionalScreenSlots();
  const activeServer = useOptionalActiveServerStore();
  const activeServerStatus = useOptionalSlotValue(activeServer?.connection.status ?? null, "open");
  const activeServerLabel = useOptionalSlotValue(activeServer?.connection.label ?? null, "");
  const activeServerBoot = useServerBootState(activeServer);
  const pendingJump = usePendingServerJump(activeServer?.id ?? null);
  const subject = useStageSubject(state, pendingJump);
  // 플러그인 대화(사령관 등)가 가운데 칸을 가지면 Objective 대신 선다.
  const surface = useConversationSurface();
  const { conversationSurfaces } = useFeatureRegistry();
  const surfaceDescriptor = surface === null ? null : conversationSurfaces.find((descriptor) => descriptor.id === surface.surfaceId) ?? null;
  const stageSubject = subject;
  const server = useManagedServer(activeServer);
  const stageConnectionStopped = activeServer !== null
    && isNonHomeScopedRecoveryMode(slots, activeServer)
    && isServerConnectionStoppedForStage(activeServerStatus, activeServerBoot, server.lifecycle);
  useEffect(() => { publishConversationSubject(stageConnectionStopped || surfaceDescriptor ? null : stageSubject); }, [stageConnectionStopped, stageSubject, surfaceDescriptor]);
  // 플러그인 대화가 아직 서지 않은 Objective 을 대신하면(시작 전 목표) 가운데 목표 대화를 세운다 — 우측 패널은 같은 사령관을 유지한다.
  let standInId: string | null = null;
  if (surfaceDescriptor?.standInObjectiveId && surface) {
    try {
      standInId = surfaceDescriptor.standInObjectiveId({ params: surface.params, language, theme: state.activeTheme, close: () => closeConversationSurface(surfaceDescriptor.id) });
    } catch {
      standInId = null;
    }
  }
  useEffect(() => { publishConversationStandIn(standInId); }, [standInId]);
  // 플러그인 대화의 에이전트 세션이 Session 브라우저를 쓰면(사령관) 머리 지구본과 분할 칸이 그 세션의 scope 로 브라우저를 찾는다.
  // 플러그인 id 는 호스트가 붙인 등록 id 다 — 대화가 다른 플러그인의 scope 를 가리킬 수 없다.
  let sessionScopeId: string | null = null;
  let sessionAttach: ((files: readonly File[]) => void) | null = null;
  if (surfaceDescriptor?.sessionBrowser && surfaceDescriptor.pluginId && surface) {
    try {
      const scope = surfaceDescriptor.sessionBrowser({ params: surface.params, language, theme: state.activeTheme, close: () => closeConversationSurface(surfaceDescriptor.id) });
      sessionScopeId = scope !== null && typeof scope.scopeId === "string" && scope.scopeId !== "" ? scope.scopeId : null;
      // 칸 브라우저의 주석·스크린샷이 붙을 이 대화의 입력창 — 플러그인이 준 손잡이 그대로다(옛 원장 채팅이 아니다).
      sessionAttach = sessionScopeId !== null && typeof scope?.attach === "function" ? scope.attach : null;
    } catch {
      sessionScopeId = null;
    }
  }
  // 이 대화의 입력창 손잡이를 분리 창에도 건넨다 — 이 대화는 활성 Objective 가 아니라 창이 Objective 로는 첨부 대상을 못 찾는다.
  // 손잡이가 있는 동안 올리는 값은 하나(최신 손잡이를 읽는 고정 함수)라 대화를 바꿔도 깜빡이지 않고, 대화를 떠나면 거둔다.
  const sessionAttachRef = useRef(sessionAttach);
  sessionAttachRef.current = sessionAttach;
  const hasSessionAttach = sessionAttach !== null;
  useEffect(() => {
    if (!hasSessionAttach) return undefined;
    return publishBrowserPluginAttach((files) => { sessionAttachRef.current?.(files); });
  }, [hasSessionAttach]);
  const sessionPluginId = sessionScopeId === null ? null : surfaceDescriptor?.pluginId ?? null;
  const sessionSubjectKey = sessionPluginId === null || sessionScopeId === null ? null : `${sessionPluginId}:${sessionScopeId}`;
  // 사령관 대화면 그 사령관 — 대화의 세션 scope 가 그 사령관의 것일 때만이다(TaskForce 대화의 세션은 어느 한 사령관의 것이 아니다).
  // 가운데 칸에 선 대화가 곧 활성 Objective 이다 — 사이드바 줄이 칩과 같은 선택 표시(테두리 + 면)를 받고, 도착 표식도
  // 보고 있는 대화만큼 정리된다. 크롬을 눌러 활성이 풀려도 칸의 대화는 그대로이므로 다시 활성으로 세운다.
  const activeObjectiveId = state.activeObjectiveId;
  useEffect(() => {
    // 플러그인 대화가 선 동안에는 어느 Objective 도 칸에 없다 — 사이드바의 Objective 줄 선택을 걷는다(대화를 걷으면 되돌아온다).
    if (surfaceDescriptor !== null) {
      if (activeObjectiveId !== null) setActiveObjective(null);
      return;
    }
    if (subject === null || activeObjectiveId === subject.id) return;
    setActiveObjective(subject.id, { fromStage: true });
  }, [activeObjectiveId, subject, surfaceDescriptor]);
  useEffect(() => () => { publishConversationSubject(null); publishConversationStandIn(null); }, []);
  // 구성원 탭의 아바타가 같은 묶음 사실(검토 대기·사람 차례·임무 완료)로 얼굴을 고르게 묶음을 내건다.
  const objectiveRecordClusters = useObjectiveClusters();
  useEffect(() => { publishConversationClusters(objectiveRecordClusters); }, [objectiveRecordClusters]);

  // ── 도구 분할 — 목표·구성원도 소유 사령관의 배치·문서·Shell을 그대로 쓴다 ──
  // 브라우저만 지금 대화의 세션을 따른다. 기존 사령관 키를 유지하므로 배치를 옮길 필요는 없다.
  useConversationSurfaceHead(standInId === null && surfaceDescriptor?.sidePanelOpen === undefined ? null : surfaceDescriptor);
  let toolCommodoreId: string | null = surfaceDescriptor ? null : stageSubject?.commodoreId ?? null;
  if (surfaceDescriptor?.commodoreId && surface) {
    try {
      toolCommodoreId = surfaceDescriptor.commodoreId({ params: surface.params, language, theme: state.activeTheme, close: () => closeConversationSurface(surfaceDescriptor.id) });
    } catch {
      toolCommodoreId = null;
    }
  }
  let surfaceTheaterId: string | null = null;
  if (surfaceDescriptor?.theater && surface) {
    try {
      surfaceTheaterId = surfaceDescriptor.theater({ params: surface.params, language, theme: state.activeTheme, close: () => closeConversationSurface(surfaceDescriptor.id) })?.theaterId ?? null;
    } catch {
      surfaceTheaterId = null;
    }
  }
  const conversationKey = toolCommodoreId !== null ? `session:commodore:commodore:${toolCommodoreId}`
      : surfaceDescriptor && surface && standInId === null
        ? sessionSubjectKey !== null ? `session:${sessionSubjectKey}`
          : surfaceTheaterId !== null ? `surface:${surface.surfaceId}:theater:${surfaceTheaterId}`
            : `surface:${surface.surfaceId}:${stableParamsKey(surface.params)}`
        : null;
  const railBindings = useDesktopRailEntries();
  const toolEntryIds = useMemo(
    () => railBindings.filter((binding) => isWorkbenchToolBinding(binding) && binding.entry.visible?.() !== false).map((binding) => binding.entry.id),
    [railBindings],
  );
  useConversationWorkbenchHost(conversationKey, toolEntryIds);
  const layout = useWorkbenchLayout();
  const focusedTileId = useWorkbenchFocusedTileId();
  const browserSurface = useBrowserSurface();
  const browserOpen = browserSurface !== null;
  const viewport = useViewportSize();
  const [regionSize, setRegionSize] = useState<{ readonly width: number; readonly height: number } | null>(null);
  const regionObserverRef = useRef<ResizeObserver | null>(null);
  const workbenchLayerRef = useCallback((element: HTMLDivElement | null) => {
    regionObserverRef.current?.disconnect();
    regionObserverRef.current = null;
    if (element === null) return;
    const measure = () => {
      const width = Math.round(element.clientWidth);
      const height = Math.round(element.clientHeight);
      setRegionSize((current) => (current?.width === width && current.height === height ? current : { width, height }));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    regionObserverRef.current = new ResizeObserver(measure);
    regionObserverRef.current.observe(element);
  }, []);
  useEffect(() => () => regionObserverRef.current?.disconnect(), []);
  const regionWidth = regionSize?.width ?? Math.max(0, viewport.width - insets.left - insets.right);
  const regionHeight = regionSize?.height ?? viewport.height;
  // 도구 캡슐은 지금 대화가 고른 Theater만 쓴다. 사령관의 등록 Theater가 둘 이상인데 목표가 하나를 저장하지 않았으면
  // 전역 현재 Theater나 단일 소유 조회로 아무 Theater에나 묶지 않는다.
  const theaterLabelOf = (id: string | null) => (id === null ? "" : theaterLabelFromOwner(toolCommodoreId, id, ""));
  const scopeTheaterId = toolCommodoreId !== null
    ? toolContext.theaterId
    : standInId !== null ? null : surfaceTheaterId ?? toolContext.theaterId;
  const workLocation = useConversationWorkLocation(
    conversationKey === null || scopeTheaterId === null ? { kind: "none" }
      : { kind: "theater", theaterId: scopeTheaterId, theaterLabel: theaterLabelOf(scopeTheaterId) },
  );
  // 대화가 서 있지 않으면(Theater Inbox 문맥만 선 화면) 도구의 Theater 는 호스트가 보는 Theater 이므로, 사령관도 호스트가 보는 사령관을
  // 함께 쓴다 — Theater 만 넘기면 사령관 단위 도구(위키)가 사령관 없음으로 풀려 링크로 온 문서를 버린다.
  const scopeCommodoreId = toolCommodoreId ?? (surfaceDescriptor === null && stageSubject === null ? toolContext.commodoreId : null);
  const scopedToolContext = useMemo<RailToolContext>(
    () => ({ ...toolContext, theaterId: scopeTheaterId, commodoreId: scopeCommodoreId, conversation: conversationKey !== null && workLocation !== null ? { key: conversationKey, location: workLocation } : undefined }),
    [conversationKey, toolContext, scopeCommodoreId, workLocation, scopeTheaterId],
  );
  // 대화의 작업 위치를 모르면 Theater 에 묶인 칸을 세우지 않는다. Theater 없이 여는 엔트리는 남긴다. 판정은 여기 하나다 — 칸을
  // 숨기는 것과 대화 칸이 오른쪽·아래로 비키는 것이 같은 배치의 geometry 에서 함께 나온다. 저장된 배치는 건드리지 않으므로 작업
  // 위치가 다시 서면 그대로 돌아온다.
  const workbenchSuspended = (conversationKey !== null || standInId !== null) && workLocation === null;
  const shownLayout = useMemo(
    () => {
      if (!workbenchSuspended) return layout;
      return workbenchLayoutKeeping(layout, (tile) => tile.kind === "entry" && railBindings.some(({ entry }) => entry.id === tile.entryId && (entry.scope === "fleet" || entry.opensWithoutTheater === true)));
    },
    [layout, railBindings, workbenchSuspended],
  );
  const geometry = useMemo(() => computeWorkbenchGeometry(shownLayout, regionWidth, regionHeight), [shownLayout, regionWidth, regionHeight]);
  // 칸들은 자기 대화의 범위만 받는다 — 대화가 바뀌는 렌더에서는 작업대가 아직 앞 대화의 칸을 들고 있으므로(배치는 layout effect
  // 에서 바뀐다), 그 사이에는 앞 대화의 범위를 그대로 준다. 그러지 않으면 떠나는 칸이 새 대화의 칸으로 착각한다.
  const workbenchKey = useSyncExternalStore(subscribeWorkbench, getWorkbenchKey, getWorkbenchKey);
  const workbenchScopeRef = useRef(scopedToolContext);
  if (workbenchKey === (conversationKey ?? "console")) workbenchScopeRef.current = scopedToolContext;
  const workbenchToolContext = workbenchScopeRef.current;

  // 가운데 칸 어느 대화(사령관·지휘관·일반 Objective·빈 칸)든 머리 줄 도구모음은 같다. 지구본은 칩 옆 도구와 따로 맨 위 줄 오른쪽 끝에 선다.
  const [band, setBand] = useState<HTMLDivElement | null>(null);
  const [stageElement, setStageElement] = useState<HTMLElement | null>(null);
  const { theWorld, stageViews } = useFeatureRegistry();
  const worldActive = useSyncExternalStore(theWorld.subscribeActive, theWorld.isActive, theWorld.isActive);
  const activeStageViewId = useActiveStageViewId();
  const activeStageView = activeStageViewId === null ? null : stageViews.find((view) => view.id === activeStageViewId) ?? null;
  const stageViewOpen = activeStageView !== null;
  useEffect(() => onStageViewOpen(() => { theWorld.suspend(); }), [theWorld]);
  useDesktopTransparentTitleBarOverlay(worldActive && insets.right === 0 && browserSurface?.mode !== "pane");
  const commandBoardOpen = useCommandBoardOpen();
  const commandBoardReturnTarget = useCommandBoardReturnTarget();
  const stageCovered = stageConnectionStopped || commandBoardOpen || worldActive || stageViewOpen;
  const activeStageConversationId = useMemo<string | null>(() => {
    if (surfaceDescriptor && surface) {
      if (surface.surfaceId === "commodore" && typeof surface.params.commodoreId === "string" && surface.params.readOnly !== true) {
        return `commodore:${surface.params.commodoreId}`;
      }
      if (surface.surfaceId === "taskforce" && typeof surface.params.taskforceId === "string") {
        return `taskforce:${surface.params.taskforceId}`;
      }
      return null;
    }
    if (subject) return `objective:${subject.id}`;
    return null;
  }, [surfaceDescriptor, surface, subject]);
  const prevStageCoveredRef = useRef(stageCovered);
  const prevStageConversationIdRef = useRef(activeStageConversationId);
  const prevStageServerRef = useRef(activeServer);
  const pendingStageReturnRef = useRef(false);
  useLayoutEffect(() => {
    const serverChanged = prevStageServerRef.current !== activeServer;
    const wasCovered = prevStageCoveredRef.current;
    const prevConversationId = prevStageConversationIdRef.current;
    prevStageServerRef.current = activeServer;
    prevStageCoveredRef.current = stageCovered;
    prevStageConversationIdRef.current = activeStageConversationId;
    setStageComposerCovered(stageCovered, activeServer);
    if (serverChanged) {
      pendingStageReturnRef.current = false;
      return;
    }
    if (!wasCovered && stageCovered) {
      const engagedId = getEngagedStageComposerConversationId(activeServer);
      if (engagedId !== null && engagedId === prevConversationId) {
        armStageComposerReturn(engagedId, activeServer);
      } else {
        clearStageComposerReturn(activeServer);
      }
      pendingStageReturnRef.current = false;
      return;
    }
    if (wasCovered && !stageCovered) {
      pendingStageReturnRef.current = true;
      return;
    }
    if (!stageCovered && prevConversationId !== activeStageConversationId) {
      pendingStageReturnRef.current = false;
      clearStageComposerReturn(activeServer);
    }
  }, [stageCovered, activeStageConversationId, activeServer]);
  // 더 월드의 inert 해제는 passive cleanup에서 돌므로 복원 포커스는 passive effect에서 실행한다.
  useEffect(() => {
    if (stageCovered || !pendingStageReturnRef.current) return;
    pendingStageReturnRef.current = false;
    consumeStageComposerReturn(activeStageConversationId, activeServer);
  }, [stageCovered, activeStageConversationId, activeServer]);
  const hasCommodores = useCommodoreList().length > 0;
  const commanderPanelState = useCommanderObjectivePanelState();
  const stageObjective = useSyncExternalStore(
    subscribeObjectiveOrFinished,
    () => (subject ? findAnyObjective(subject.id) : null),
    () => null,
  );
  const subjectCluster = subject
    ? objectiveRecordClusters.find((candidate) => candidate.conversation?.objectiveId === subject.id || candidate.root === subject.id) ?? null
    : null;
  const isCommanderObjectiveStage = !stageConnectionStopped
    && !commandBoardOpen
    && !worldActive
    && !stageViewOpen
    && surfaceDescriptor === null
    && subject !== null
    && (subjectCluster !== null || stageObjective !== null);
  const commanderPanelObjectiveId = isCommanderObjectiveStage ? subject.id : null;
  const commanderPanelCommodoreId = isCommanderObjectiveStage
    ? (stageObjective?.commodoreId ?? subjectCluster?.commodoreId ?? subject.commodoreId ?? null)
    : null;
  useLayoutEffect(() => {
    setActiveCommanderPanelHost(commanderPanelObjectiveId);
    return () => { setActiveCommanderPanelHost(null); };
  }, [commanderPanelObjectiveId]);
  let surfaceSidePanelOpen = false;
  if (!commandBoardOpen && !worldActive && !stageViewOpen && surfaceDescriptor?.sidePanelOpen && surface) {
    try {
      surfaceSidePanelOpen = surfaceDescriptor.sidePanelOpen({
        params: surface.params,
        language,
        theme: state.activeTheme,
        close: () => closeConversationSurface(surfaceDescriptor.id),
      }) === true;
    } catch {
      surfaceSidePanelOpen = false;
    }
  }
  const commanderSidePanelOpen = isCommanderObjectiveStage && (commanderPanelState.dockedOpen ?? true);
  const splitRight = stageConnectionStopped || commandBoardOpen || worldActive || stageViewOpen ? 0 : geometry.conversationRight;
  const splitBottom = stageConnectionStopped || commandBoardOpen || worldActive || stageViewOpen ? 0 : geometry.conversationBottom;
  const hasSurfaceSidePanel = !commandBoardOpen && !worldActive && !stageViewOpen && surfaceDescriptor?.sidePanel !== undefined && surface !== null;
  const hasSidePanel = hasSurfaceSidePanel || isCommanderObjectiveStage;
  useConversationSidebarCompact(stageElement, viewport, insets.right, splitRight, surfaceSidePanelOpen || commanderSidePanelOpen);
  // 보드에서 지휘관 대화로 들어온 뒤 사이드바 등 다른 경로로 다른 목표로 전환하면 복귀 표식을 즉시 걷는다.
  useEffect(() => {
    if (commandBoardReturnTarget?.kind !== "objective") return;
    if (surfaceDescriptor !== null) return;
    if (stageSubject !== null && stageSubject.id !== commandBoardReturnTarget.objectiveId) {
      clearCommandBoardReturnOrigin();
    }
  }, [commandBoardReturnTarget, stageSubject, surfaceDescriptor]);
  const tools = (lead: ReactNode = null, tail: ReactNode = null) => <ConversationToolbar context={scopedToolContext} lead={lead} tail={tail} band={band} />;

  if (stageConnectionStopped && activeServer !== null) {
    const opaque = activeServerStatus === "unauthorized" || !activeServerBoot.everOpened;
    return (
      <section
        ref={setStageElement}
        className="conversation-stage"
        style={{ left: `var(--objective-panel-sidebar-width, ${insets.left}px)`, right: insets.right, bottom: 0, "--conversation-split-right": "0px" } as CSSProperties}
        aria-label={t("conversation.stage.aria")}
      >
        <section
          className="conversation-stage-connection-state"
          role="region"
          aria-label={activeServerLabel || t("conversation.stage.aria")}
          data-screen-state={activeServerStatus}
          data-opaque={opaque ? "true" : undefined}
        >
          <StoppedConnectionCard store={activeServer} scoped />
        </section>
      </section>
    );
  }

  return (
    <>
    {/* 맨 위 줄은 작업 영역 전체 폭이다. 오른쪽 끝 묶음(지구본)은 이 줄 오른쪽 끝(Windows 캡션 바로 왼쪽)으로 portal 되며,
        도구 분할은 그 아래만 쓴다. pill 줄은 실제 그 폭 앞에서 drag 상자를 끝낸다. 칩 옆 도구는 pill 줄 안에 선다. */}
    <div
      ref={setBand}
      className="conversation-band"
      style={{
        left: `var(--objective-panel-sidebar-width, ${insets.left}px)`,
        right: insets.right,
        ...(worldActive ? { visibility: "hidden", pointerEvents: "none" } : {}),
      }}
    />
    <section
      ref={setStageElement}
      className={`conversation-stage${worldActive ? " is-the-world-open" : ""}${hasSidePanel ? " has-side-panel" : ""}`}
      // 세 열은 창 높이 전체를 쓰고 서로 붙는다 — 사이드바의 실제 폭이 곧 이 칸의 좌우다. 도구 분할이 서면 그 폭(오른쪽)과
      // 대화 아래 줄 높이(아래)만큼 더 비킨다. 비킨 폭은 머리 pill 줄이 그만큼 오른쪽으로 더 뻗어 맨 위 줄 전체에 걸칠 때 쓴다.
      style={{ left: `var(--objective-panel-sidebar-width, ${insets.left}px)`, right: insets.right + splitRight, bottom: splitBottom, "--conversation-split-right": `${splitRight}px` } as CSSProperties}
      aria-label={t("conversation.stage.aria")}
    >
      <ConversationDockHost.Provider value={stageElement}>
      <ConversationStageComposerContext.Provider value={activeStageConversationId}>
      {activeStageView ? (
        <div className="conversation-stage-view" data-stage-view-id={activeStageView.id}>
          <FeatureErrorBoundary fallback={null}>{activeStageView.render()}</FeatureErrorBoundary>
        </div>
      ) : commandBoardOpen ? (
        <CommandBoardStage />
      ) : surfaceDescriptor && surface ? (
        <ConversationSurfaceColumn
          descriptor={surfaceDescriptor}
          selection={surface}
          language={language}
          theme={state.activeTheme}
          suppressContextRail={worldActive}
          showBoardReturn={commandBoardReturnTarget?.kind === "surface"
            && commandBoardReturnTarget.surfaceId === surface.surfaceId
            && commandBoardReturnTarget.nonce === surface.nonce}
          tools={tools}
        />
      ) : subject ? (
        <>
          <ConversationColumn
            key={subject.id}
            state={state}
            objectiveRecord={subject}
            language={language}
            objectiveRecordKinds={objectiveRecordKinds}
            onClose={onClose}
            browserSurfaceOpen={browserOpen}
            suppressContextRail={worldActive}
            showBoardReturn={commandBoardReturnTarget?.kind === "objective"
              && commandBoardReturnTarget.objectiveId === subject.id}
            tools={tools}
          />
          {commanderPanelObjectiveId ? (
            <FeatureErrorBoundary fallback={null}>
              <CommanderObjectivePanel
                objectiveId={commanderPanelObjectiveId}
                commodoreId={commanderPanelCommodoreId}
                language={language}
              />
            </FeatureErrorBoundary>
          ) : null}
        </>
      ) : pendingJump !== null ? (
        <div className="conversation-column">
          <div className="conversation-pill-row">{tools(null)}</div>
        </div>
      ) : (
        // 빈 칸에도 같은 머리 줄 도구모음이 선다 — Theater 가 없으면 Theater 도구는 비활성이고 Console 도구(Shell·스킬)만 눌린다.
        <div className="conversation-column">
          <div className="conversation-pill-row">{tools(null)}</div>
          {!server.canCreate ? <div className="conversation-empty">{t(server.statusLabel)}</div> : <div className="conversation-empty">
            <strong>{t(hasCommodores ? "conversation.empty.title" : "conversation.empty.noCommodoreTitle")}</strong>
            <span>{t(hasCommodores ? "conversation.empty.body" : "conversation.empty.noCommodoreBody")}</span>
            {!hasCommodores ? (
              <button type="button" className="conversation-empty-action" onClick={() => requestCommodoreCreate()}>
                {t("sidebar.commodore.createTitle")}
              </button>
            ) : null}
          </div>}
        </div>
      )}
      </ConversationStageComposerContext.Provider>
      </ConversationDockHost.Provider>
    </section>
    {!commandBoardOpen && !worldActive && !stageViewOpen ? (
      <ConversationWorkbench
        layerRef={workbenchLayerRef}
        insets={insets}
        geometry={geometry}
        layout={shownLayout}
        focusedTileId={focusedTileId}
        bindings={railBindings}
        toolContext={workbenchToolContext}
        state={state}
        language={language}
      />
    ) : null}

    </>
  );
}

/**
 * 더 월드 3D 초원 호스트 — 좌측 사이드바 아래까지 전체 폭으로 깔리고, 사이드바는 그 위에 왼쪽 끝에 붙은 리퀴드 글래스 오버레이로 선다.
 * 좌측 HUD·모달·좌측 드로어 시작선 기준 인셋은 기존 사이드바 폭 상태(`insets.left`)를 `--world-sidebar-inset`으로 공유한다.
 */
export function ConversationWorldLayer({ insets }: { readonly insets: ArenaInsets }) {
  const { theWorld } = useFeatureRegistry();
  const slots = useOptionalScreenSlots();
  const activeServer = useOptionalActiveServerStore();
  const activeServerStatus = useOptionalSlotValue(activeServer?.connection.status ?? null, "open");
  const activeServerBoot = useServerBootState(activeServer);
  const server = useManagedServer(activeServer);
  const stageConnectionStopped = activeServer !== null
    && isNonHomeScopedRecoveryMode(slots, activeServer)
    && isServerConnectionStoppedForStage(activeServerStatus, activeServerBoot, server.lifecycle);
  if (stageConnectionStopped) return null;
  const worldSidebarInset = insets.left > 0 ? insets.left : 0;
  return (
    <div
      className="the-world-stage-host"
      style={{ right: insets.right, "--world-sidebar-inset": `${worldSidebarInset}px` } as CSSProperties}
    >
      <theWorld.Layer />
    </div>
  );
}

/** 오른쪽 패널이나 표면 보조 패널(목표 패널)이 열려 대화가 좁아지면 사이드바가 잠깐 물러난다. 저장된 사이드바 폭은 그대로 둔다. */
function useConversationSidebarCompact(
  stage: HTMLElement | null,
  viewport: { readonly width: number; readonly height: number },
  railWidth: number,
  splitRight: number,
  surfaceSidePanelOpen: boolean,
): void {
  const panelId = useRailActivePanelId();
  const sideBar = useSideBarState();
  useLayoutEffect(() => {
    const panelOpen = panelId !== null;
    const dockStageAfterCompact = viewport.width - sideBar.compactWidth - railWidth - splitRight;
    const sidePanelNeedsCompact = surfaceSidePanelOpen
      && !sideBar.viewportCompact
      && !sideBar.manualCompact
      && viewport.width >= CONVERSATION_SIDE_PANEL_DRAWER_PX
      && viewport.width < CONVERSATION_SIDE_PANEL_SIDEBAR_COMPACT_PX
      && dockStageAfterCompact >= conversationSidePanelDockMinStagePx(CONVERSATION_SIDE_PANEL_MIN_WIDTH_PX);
    if (!stage || (!panelOpen && !sidePanelNeedsCompact)) {
      setSideBarConversationCompact(false, { rail: false, sidePanel: false });
      return;
    }
    // RightRail은 대화 최소 폭을 예약하되 패널 하한(240px) 아래로는 줄지 않는다. 그 하한이 예약을 침범할 때만 물러난다.
    // compact 뒤 넓어진 패널 실측을 복귀 판정에 쓰지 않는다. 저장 사이드바 폭과 같은 패널 하한으로 왕복을 막는다.
    const railNeedsCompact = panelOpen
      && !sideBar.viewportCompact
      && !sideBar.manualCompact
      && railWidth > 0
      && viewport.width - sideBar.width - MIN_PANEL_WIDTH < CONVERSATION_MIN_WIDTH;
    setSideBarConversationCompact(sidePanelNeedsCompact || railNeedsCompact, {
      rail: railNeedsCompact,
      sidePanel: sidePanelNeedsCompact,
    });
  }, [stage, panelId, sideBar, viewport.width, viewport.height, railWidth, splitRight, surfaceSidePanelOpen]);
  useLayoutEffect(() => () => setSideBarConversationCompact(false, { rail: false, sidePanel: false }), []);
}

/** 플러그인 대화의 params 를 대화 키로 — 키 순서와 무관하게 같은 값이면 같은 키다. 너무 길면 해시로 줄인다. */
function stableParamsKey(params: Readonly<Record<string, unknown>>): string {
  let text: string;
  try {
    text = JSON.stringify(Object.keys(params).sort().map((key) => [key, params[key]]));
  } catch {
    text = "";
  }
  if (text.length <= 160) return text;
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `#${(hash >>> 0).toString(36)}:${text.length}`;
}

/**
 * 공통 도구모음에는 독립 도구만 둔다 — 대화에 딸린 탭(conversationTab)은 제외한다. 그래서 사령관·지휘관·일반 Objective 대화·빈 칸의 도구 집합이 같다.
 */
function isCommonTool(entry: RailEntryDescriptor): boolean {
  return entry.conversationTab !== true;
}

/** 도구 캡슐의 켜짐 — 지금 대화의 도구 칸에 그 도구가 보이는가(다른 칸이 펼쳐 가리면 꺼짐). 표면을 여는 도구는 그 표면 칸을 본다. */
function workbenchToolActive(entry: RailEntryDescriptor): boolean | undefined {
  if (entry.activate !== undefined) return entry.surfaceId === undefined ? undefined : isWorkbenchSurfaceShown(entry.surfaceId);
  return isWorkbenchEntryShown(entry.id);
}

interface HiddenTool {
  readonly entryId: string;
  readonly active: boolean;
  readonly disabled: boolean;
  readonly element: HTMLButtonElement;
}

function sameHiddenTools(a: readonly HiddenTool[], b: readonly HiddenTool[]): boolean {
  return a.length === b.length && a.every((tool, index) => tool.element === b[index]!.element && tool.active === b[index]!.active && tool.disabled === b[index]!.disabled);
}

/**
 * 가운데 대화 머리 줄의 공통 도구모음. 두 묶음으로 나뉜다.
 * - 칩 옆 묶음: pill(칩) 오른쪽에 바로 이어 선다 — 도구(Theater 도구 → 구분선 → Console 도구), 「⋯」, 승인 종 순서. 칩은 줄의
 *   가운데에 그대로 남는다(묶음은 폭 0 의 자리 표식에서 오른쪽으로 뻗고, 그 폭만큼 줄의 양쪽 여백이 같이 예약된다). 순서·켜짐·배지·말풍선·
 *   단축키 표기는 레일 도구(RailToolIcons · RailIcon) 그대로이고, 문맥은 보이는 대화의 Theater 라 도구를 누르면 그 Theater 로 열린다.
 * - 오른쪽 끝 묶음: 지구본(브라우저 문)과 그 앞의 브라우저 칸 자리. 작업 영역 맨 위 줄(.conversation-band)의 오른쪽 끝(Windows 캡션
 *   바로 왼쪽)에 선다 — 도구 분할이 열리고 닫혀도 같은 자리다.
 * 줄은 한 줄이다: 자리가 모자라면 칩 옆 묶음의 도구를 오른쪽 끝부터 걷어 「⋯」 메뉴에 모은다. 이름 pill 은 도구가 모두 걷힌 다음에야
 * 말줄임이 시작되고, 승인 종·지구본은 걷히지 않는다(승인 종이 가장 나중까지 남는다).
 */
function ConversationToolbar({ context, lead = null, tail = null, band }: { readonly context: RailToolContext; readonly lead?: ReactNode; readonly tail?: ReactNode; readonly band: HTMLDivElement | null }) {
  const t = useT();
  const toolsRef = useRef<HTMLSpanElement | null>(null);
  // 오른쪽 끝 묶음(지구본 + 브라우저 칸 자리)과 그 안의 지구본 자리 — 줄의 오른쪽 예약을 이 폭으로 센다.
  const endRef = useRef<HTMLSpanElement | null>(null);
  const leadRef = useRef<HTMLSpanElement | null>(null);
  const itemsRef = useRef<HTMLSpanElement | null>(null);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const [hidden, setHidden] = useState<readonly HiddenTool[]>([]);
  const [menuOpen, setMenuOpen] = useState(false);
  const toolsMenuRef = useRef<HTMLDivElement | null>(null);
  const toolsLayerId = usePopupLayerId();
  const toolsMenuOpen = menuOpen && hidden.length > 0;
  const toolsAnchorRefs = useMemo(() => [moreRef] as const, []);
  useLayoutEffect(() => {
    const menu = toolsMenuRef.current;
    const anchor = moreRef.current;
    if (!toolsMenuOpen || !menu || !anchor) return;
    const place = () => {
      const area = getConsoleAreaRect();
      const origin = getFixedOrigin(menu);
      const rect = anchor.getBoundingClientRect();
      menu.style.top = `${Math.round(rect.bottom - origin.y)}px`;
      menu.style.right = `${Math.round(area.right - rect.right - 4)}px`;
    };
    place();
    return subscribeConsoleAreaResize(place);
  }, [toolsMenuOpen]);
  useViewportFit(toolsMenuRef, toolsMenuOpen);
  usePopupDismiss({
    open: toolsMenuOpen,
    layerId: toolsLayerId,
    surfaceRef: toolsMenuRef,
    anchorRefs: toolsAnchorRefs,
    outsidePolicy: "topmost",
    onDismiss: (reason) => {
      setMenuOpen(false);
      if (reason === "escape") moreRef.current?.focus();
    },
  });
  const bindings = useDesktopRailEntries();
  // 켜짐은 이 대화의 도구 칸이 말한다 — 배치가 바뀌면 다시 그린다.
  useWorkbenchLayout();
  useLayoutEffect(() => {
    const tools = toolsRef.current;
    const itemsBox = itemsRef.current;
    const end = endRef.current;
    const stage = tools?.closest<HTMLElement>(".conversation-stage") ?? null;
    if (!tools || !itemsBox || !end || stage === null) return;
    let frame = 0;
    let observedRow: HTMLElement | null = null;
    // 예약은 도구모음이 선 줄만 갖는다. 앞 대화가 stage 에 남긴 값은 다른 칸으로 물려주지 않는다.
    stage.style.removeProperty("--conversation-quota-space");
    const releaseRow = () => {
      observedRow?.style.removeProperty("--conversation-quota-space");
      observedRow?.style.removeProperty("--conversation-tools-space");
      observedRow?.removeAttribute("data-clip");
      observedRow?.removeAttribute("data-left-relax");
      const pill = observedRow?.querySelector<HTMLElement>(":scope > .conversation-pill, :scope > .conversation-avatar-header > .conversation-pill");
      pill?.removeAttribute("data-compact");
      for (const text of pill?.querySelectorAll<HTMLElement>(".conversation-pill-title, .conversation-pill-sub") ?? []) text.style.minWidth = "";
    };
    // 줄이 넘치지 않고, 이름이 자리 때문에(620px 상한 때문이 아니라) 잘리지 않으면 들어간 것이다. 실제 배치를 읽는다 — 원래 폭을
    // 셈으로만 맞추면 글꼴이 늦게 와 이름이 길어지는 것처럼 셈 밖의 변화에 이름이 먼저 잘린다.
    // 도구를 다 걷은 뒤에는 이름의 말줄임을 허용하고 실제 배치만 검사한다.
    // 정수로 반올림한 clientWidth·scrollWidth 는 1px 밑의 말줄임을 놓친다 — 이름은 글자 범위의 실제 폭과, 줄은 상자의 실제 폭과 견준다.
    const range = typeof document === "undefined" ? null : document.createRange();
    // 컨텍스트 이름표는 열린 면 양쪽에 닫기 단추 여백을 남긴다. 긴 이름 탓에 옆 도구를 불필요하게 걷지 않는다.
    let titleCap = PILL_TITLE_CAP;
    const fits = (row: HTMLElement, pill: HTMLElement | null, title: HTMLElement | null, allowTitleEllipsis = false) => {
      if (!allowTitleEllipsis && title !== null && pill !== null && range !== null && pill.getBoundingClientRect().width < titleCap - 0.5) {
        range.selectNodeContents(title);
        if (range.getBoundingClientRect().width > title.getBoundingClientRect().width + 0.01) return false;
      }
      // pill 안 내용이 pill 상자 밖으로 흐르면 들어가지 않은 것이다(마지막 내용의 오른쪽 끝 ≤ 상자 안쪽 오른쪽 끝).
      if (pill !== null) {
        // 제목 문이 안쪽 동작을 밀거나 그 아래로 흐르면 아직 들어가지 않은 것이다.
        const details = pill.querySelector<HTMLElement>(".conversation-pill-details");
        if (details !== null && details.scrollWidth > details.clientWidth + 1) return false;
        const inner = [...pill.children].filter((child): child is HTMLElement => child instanceof HTMLElement && child.getClientRects().length > 0);
        const last = inner[inner.length - 1];
        const pillRect = pill.getBoundingClientRect();
        const padRight = Number.parseFloat(getComputedStyle(pill).paddingRight) || 0;
        if (last !== undefined && last.getBoundingClientRect().right > pillRect.right - padRight + 0.01) return false;
      }
      const children = [...row.children].filter((child): child is HTMLElement => child instanceof HTMLElement && child.offsetWidth > 0);
      if (children.length === 0) return true;
      const style = getComputedStyle(row);
      const content = row.getBoundingClientRect().width - (Number.parseFloat(style.paddingLeft) || 0) - (Number.parseFloat(style.paddingRight) || 0);
      const extent = children[children.length - 1]!.getBoundingClientRect().right - children[0]!.getBoundingClientRect().left;
      return extent <= content + 0.01;
    };
    const schedule = () => { if (frame === 0) frame = requestAnimationFrame(measure); };
    // 줄 폭(칸 폭·도구모음 예약)뿐 아니라 줄 안 요소의 폭도 본다 — 글꼴·컨테이너 질의·인라인 스타일처럼 줄 크기나 관찰하는 속성을
    // 바꾸지 않고 이름·대화 동작의 폭만 바꾸는 변화에도 이름이 먼저 잘리지 않게. 같은 대상을 다시 observe 해도 하나로 친다.
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    const mutation = typeof MutationObserver === "undefined" ? null : new MutationObserver(schedule);
    const contentChanges = { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["class", "disabled"] };
    const measure = () => {
      frame = 0;
      // 캡슐은 대화 머리 위에 선다. 사령관·지휘관 전환과 세션 교체 때마다 실제 줄을 다시 찾는다.
      // 칸은 하나뿐이고 그 뒤에 고스트 레일이 형제로 붙으므로 마지막 자식인지는 묻지 않는다.
      const row = stage.querySelector<HTMLElement>(":scope > .conversation-column > .conversation-pill-row");
      if (row !== observedRow) {
        releaseRow();
        resize?.disconnect();
        observedRow = row;
      }
      // 대화 본문의 스트리밍은 관찰하지 않는다. 칸의 교체와 머리 줄 내용만 다시 측정하게 한다.
      mutation?.disconnect();
      mutation?.observe(stage, { childList: true });
      mutation?.observe(tools, contentChanges);
      mutation?.observe(end, contentChanges);
      if (row === null || !row.contains(tools)) return;
      mutation?.observe(row, contentChanges);
      // pill 폭을 옮기는 중(pill-takeover)에는 붙든 일시 폭 때문에 안이 넘쳐 보인다 — 재판정을 멈추고, 끝나면(클래스 변화) 한 번 잰다.
      if (row.querySelector(`:scope > .conversation-pill.${PILL_MORPHING_CLASS}, :scope > .conversation-avatar-header > .conversation-pill.${PILL_MORPHING_CLASS}`) !== null) return;
      // 이 줄에 세 몫을 예약하고, 머리 줄의 여백은 CSS 를 따른다. 값에 CSS 변수(--conversation-caption-reserve 등)를 그대로 실어 두어, 변수만 바뀌어도
      // 여백이 다시 계산되고 줄의 내용 상자가 바뀌어 이 측정도 다시 돈다(ResizeObserver).
      // - quota-space: 오른쪽 끝 지구본 몫(지구본 폭 + 틈 + 오른쪽 여백 + Windows 캡션 몫). 분할이 닫혀 줄이 맨 위 줄 끝까지 뻗을 때만 비운다.
      // - nav-space: 맨 위 줄에 주소줄이 서 있을 때 그 최소 폭 몫. 주소줄은 칩 묶음 오른쪽에서 지구본 왼쪽까지라 이 몫 안에서 칩 묶음이 끝나야 겹치지 않는다.
      // - tools-space: 칩 옆 묶음의 폭 + 칩과의 틈. 양쪽에 같이 비워 칩이 줄의 가운데에 남게 한다.
      const reserve = () => {
        const leadWidth = leadRef.current?.getBoundingClientRect().width ?? 0;
        row.style.setProperty("--conversation-quota-space", leadWidth > 0 ? `calc(${Math.ceil(leadWidth) + 12}px + var(--space-3) + var(--conversation-caption-reserve))` : "0px");
        row.style.setProperty("--conversation-tools-space", `${Math.ceil(tools.getBoundingClientRect().width + TOOLS_CHIP_GAP)}px`);
      };
      const items = [...itemsBox.querySelectorAll<HTMLElement>(".right-rail-ico")];
      for (const item of items) item.removeAttribute("data-overflow");
      row.removeAttribute("data-clip");
      row.removeAttribute("data-left-relax");
      tools.dataset.more = "hidden";
      reserve();
      if (resize !== null) {
        resize.observe(tools);
        resize.observe(end);
        // 줄의 내용 상자 — 도구모음 예약은 테두리 폭이 아니라 안쪽 여백을 바꾼다. 여백이 줄면 걷힌 도구를 다시 세운다.
        resize.observe(row, { box: "content-box" });
        // 테두리 상자로 본다 — 내용 상자만 보면 안쪽 여백·테두리만 바뀐 요소의 폭 변화를 놓친다.
        for (const child of row.children) resize.observe(child, { box: "border-box" });
        const titleElement = row.querySelector(":scope > .conversation-pill .conversation-pill-title, :scope > .conversation-avatar-header .conversation-pill-title");
        if (titleElement !== null) resize.observe(titleElement);
        const avatarStage = row.querySelector(":scope > .conversation-avatar-header > .conversation-avatar-stage");
        if (avatarStage !== null) resize.observe(avatarStage, { box: "border-box" });
      }
      // 줄이 모자랄 때 줄어드는 순서 — 부제는 SUB_FLOOR 까지, 도구는 「⋯」로, 이름은 TITLE_FLOOR 까지 줄인다.
      // (주소줄이 서 있으면 그 앞에서 주소창 120px → 캡처·주석·세션·뷰포트 「⋯」 순으로 먼저 줄어든다 — 주소줄 쪽 규칙.)
      // 그래도 모자라면 이름의 하한을 풀어 남은 자리에 말줄임하고, TITLE_COMPACT_MIN 조차 남지 않을 때만 표식으로 접는다.
      // 도구가 남아 있는 동안 이름은 원래 폭에 묶고, pill 내용이 상자 밖으로 흐르면 도구를 더 걷는다(fits).
      const headerHost = row.querySelector<HTMLElement>(":scope > .conversation-avatar-header, :scope > .conversation-pill");
      const isAvatarHeader = headerHost?.classList.contains("conversation-avatar-header") === true;
      const pill = headerHost === null ? null : isAvatarHeader ? headerHost.querySelector<HTMLElement>(":scope > .conversation-pill") : headerHost;
      pill?.removeAttribute("data-compact");
      const title = pill?.querySelector<HTMLElement>(".conversation-pill-title") ?? null;
      titleCap = pill?.hasAttribute("data-context-header-trigger")
        ? Number.parseFloat(getComputedStyle(pill).getPropertyValue("--context-pill-cap")) || PILL_TITLE_CAP
        : PILL_TITLE_CAP;
      const textWidth = (element: HTMLElement) => {
        element.style.minWidth = "";
        if (range === null) return element.scrollWidth;
        range.selectNodeContents(element);
        return range.getBoundingClientRect().width;
      };
      for (const sub of pill?.querySelectorAll<HTMLElement>(".conversation-pill-sub") ?? []) {
        sub.style.minWidth = `${Math.min(SUB_FLOOR, Math.ceil(textWidth(sub)))}px`;
      }
      // 묶는 폭은 pill 상한(620px) 안이다 — 상한보다 긴 이름은 상한 때문에 말줄임되는 것이 맞다.
      const titleNatural = title === null || pill === null ? 0
        : Math.min(Math.ceil(textWidth(title)), Math.max(TITLE_FLOOR, Math.floor(titleCap - (pill.getBoundingClientRect().width - title.getBoundingClientRect().width))));
      if (title !== null) title.style.minWidth = `${titleNatural}px`;
      // 모든 도구를 세운 뒤, 이름이 제 폭을 지킬 때까지 오른쪽 끝부터 걷는다.
      const next: HiddenTool[] = [];
      // 가운데를 지키려고 왼쪽에 비운 대칭 여백(오른쪽 도구 몫 + min(예약, 64px))은 가운데가 "선호"일 뿐이라, 부제·도구·이름을 줄이기 전에 이 여백부터
      // space-4 까지 접어 칩이 왼쪽으로 쏠리며 폭을 얻게 한다(conversation.css `data-left-relax`). 정상 폭에서는 들어가므로 가운데가 유지된다.
      if (!fits(row, pill, title)) row.setAttribute("data-left-relax", "");
      if (!fits(row, pill, title)) {
        // 오른쪽 끝(Console 도구)부터 하나씩 걷는다 — 「⋯」가 선 채로 들어갈 때까지.
        // 다 걷어도 모자라면 그때부터 이름이 하한까지 줄어든다.
        tools.dataset.more = "shown";
        for (let index = items.length - 1; index >= 0; index -= 1) {
          const item = items[index]!;
          item.setAttribute("data-overflow", "true");
          if (item instanceof HTMLButtonElement && item.id.startsWith("rail-tab-")) {
            next.unshift({ entryId: item.id.slice("rail-tab-".length), active: item.classList.contains("is-active"), disabled: item.disabled || item.getAttribute("aria-disabled") === "true", element: item });
          }
          reserve();
          if (fits(row, pill, title)) break;
        }
        // 도구를 다 걷어도 모자라면 이름을 우선 하한까지 풀어 준다. 이 단계부터는 글자 전체가 아니라 실제 배치가 들어가는지 본다.
        if (title !== null && !fits(row, pill, title)) {
          title.style.minWidth = `${Math.min(TITLE_FLOOR, titleNatural)}px`;
          // 하한을 지킬 수 없으면 남은 폭을 모두 써서 말줄임한다 — 몇 px 부족하다고 읽을 수 있는 이름까지 걷지 않는다.
          if (!fits(row, pill, title, true)) title.style.minWidth = "0px";
        }
        // 말줄임한 이름이 읽을 수 없을 만큼 좁아질 때만 표식(아바타)으로 접는다. 표식이 없으면 유일한 단서인 이름은 남긴다.
        if (!isAvatarHeader && pill !== null && title !== null && title.getBoundingClientRect().width + 0.01 < Math.min(TITLE_COMPACT_MIN, titleNatural)
          && pill.querySelector(".conversation-pill-details > .conversation-pill-mark, .conversation-pill-details > .conversation-pill-surface-mark") !== null) pill.dataset.compact = "true";
        // 극단(예약 폭이 큰 좁은 줄) — 아바타만 남고도 들어가지 않으면 「⋯」(걷은 도구·컨텍스트의 메뉴)까지 접는다. 그래도 안 되면 칩 묶음을
        // 지구본·주소줄 몫 앞에서 자른다(겹침보다 잘림이 낫다).
        if (!fits(row, pill, title, true)) {
          tools.dataset.more = "hidden";
          reserve();
          if (!fits(row, pill, title, true)) row.dataset.clip = "true";
        }
      }
      setHidden((current) => sameHiddenTools(current, next) ? current : next);
    };
    measure();
    // 이 묶음이 다는 data-overflow·data-more 와 이름의 하한(style)은 관찰하지 않는다.
    // 웹 글꼴이 늦게 오면 이름·단추의 폭이 줄 크기 변화 없이 바뀐다 — 그때도 다시 잰다.
    const fonts = typeof document !== "undefined" ? document.fonts : undefined;
    fonts?.addEventListener?.("loadingdone", schedule);
    return () => { resize?.disconnect(); mutation?.disconnect(); releaseRow(); fonts?.removeEventListener?.("loadingdone", schedule); if (frame !== 0) cancelAnimationFrame(frame); };
  }, [band]);
  useEffect(() => { if (hidden.length === 0) setMenuOpen(false); }, [hidden.length]);
  const hiddenActive = hidden.some((tool) => tool.active);
  const moreLabel = t("conversation.tools.more");
  // 지구본(lead)은 대화 동작이라 이 측정이 걷는 목록(.right-rail-ico) 밖에 선다 — 「⋯」로 걷히지 않는다.
  const showLead = lead !== null && lead !== false;
  return band === null ? null : (
    <>
    <span className="conversation-pill-tools-anchor">
    <span className="conversation-pill-tools conversation-pill-tools-chip" ref={toolsRef} role="toolbar" aria-label={t("conversation.tools.aria")}>
      <span className="conversation-pill-tools-items" ref={itemsRef}>
        <RailToolIcons context={context} variant="icons" scope="tools" toolFilter={(entry) => isCommonTool(entry)} toolActive={workbenchToolActive} />
      </span>
      <span className="conversation-pill-tools-more-wrap">
        <button
          type="button"
          ref={moreRef}
          className={`right-rail-ico conversation-pill-tools-more${hiddenActive ? " is-active" : ""}`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-label={moreLabel}
          data-tip={moreLabel}
          tabIndex={hidden.length > 0 ? 0 : -1}
          aria-hidden={hidden.length > 0 ? undefined : true}
          onClick={() => setMenuOpen((open) => !open)}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="3.5" cy="8" r="1.2" fill="currentColor" /><circle cx="8" cy="8" r="1.2" fill="currentColor" /><circle cx="12.5" cy="8" r="1.2" fill="currentColor" /></svg>
        </button>
        <PopupPortal open={toolsMenuOpen} layerId={toolsLayerId} mode="modal">
          <div ref={toolsMenuRef} className="conversation-pill-tools-menu" role="menu" aria-label={moreLabel}>
            {hidden.map((tool) => {
              const entry = bindings.find((binding) => binding.entry.id === tool.entryId)?.entry ?? null;
              const icon = entry === null ? null : typeof entry.icon === "function" ? entry.icon() : entry.icon;
              const label = entry === null ? tool.element.getAttribute("aria-label") ?? "" : resolveLocalizedText(entry.title, context.language);
              return (
                <button
                  key={tool.entryId}
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={tool.active}
                  disabled={tool.disabled}
                  className={`conversation-pill-tools-menu-item${tool.active ? " is-active" : ""}`}
                  onClick={() => { setMenuOpen(false); tool.element.click(); }}
                >
                  <span className="conversation-pill-tools-menu-icon" aria-hidden="true">{icon}</span>
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        </PopupPortal>
      </span>
      {tail !== null && tail !== false ? tail : null}
      <ToolbarTipLayer rootRef={toolsRef} />
    </span>
    </span>
    {createPortal(
      <span className="conversation-pill-tools conversation-pill-tools-end" ref={endRef}>
        {showLead ? <span className="conversation-pill-tools-lead" ref={leadRef}>{lead}</span> : null}
        <ToolbarTipLayer rootRef={endRef} />
      </span>, band)}
    </>
  );
}

const EditProfileGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M11.4 2.6a1.4 1.4 0 0 1 2 2L5.6 12.4 2.5 13.5l1.1-3.1 7.8-7.8Z" />
  </svg>
);

/**
 * 대화(사령관·TaskForce·지휘관·목표)에서 상단 이름 pill 을 눌렀을 때 열리는 초경량 정체성 프로필 팝오버.
 * 아바타 편집(`AvatarEditor`)과 인라인 이름 수정(`PanelIdentityName`), 표면별 보조 꼬리(`footer`)를 채팅창 안에 통합한다.
 */
function ConversationProfilePopover({ title, avatar, mark, onRename, subject = "surface", footer, anchorRef, onClose }: {
  readonly title: string;
  readonly avatar: { readonly key: string; readonly role: import("@fleet-console/protocol/features/workspace/shared/avatars").MongleRole; readonly label: string; readonly state?: MongleState; readonly activityObjectiveId?: string | null } | null;
  readonly mark?: ReactNode;
  readonly onRename: ((title: string) => void) | null;
  readonly subject?: "objective" | "surface";
  readonly footer: ReactNode;
  readonly anchorRef: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
}) {
  const layerId = usePopupLayerId();
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const pillHostRef = useRef<HTMLElement | null>(null);
  const anchorRefs = useMemo(() => [pillHostRef] as const, []);
  const accent = useAvatarAccent(avatar?.key ?? null);
  useLayoutEffect(() => {
    const popover = popoverRef.current;
    const anchor = anchorRef.current;
    if (!popover || !anchor) return;
    const place = () => {
      const hostEl = anchor.querySelector<HTMLElement>(".conversation-pill-host");
      pillHostRef.current = hostEl;
      const area = getConsoleAreaRect();
      const origin = getFixedOrigin(popover);
      const rowRect = anchor.getBoundingClientRect();
      const hostRect = hostEl?.getBoundingClientRect();
      const anchorBottom = hostRect && hostRect.bottom > 0 ? Math.max(rowRect.bottom, hostRect.bottom) : rowRect.bottom;
      const maxWidth = Math.max(160, Math.min(320, rowRect.width > 0 ? rowRect.width - 32 : 320, area.width - 16));
      popover.style.width = `${Math.round(maxWidth)}px`;
      const width = popover.getBoundingClientRect().width || maxWidth;
      const anchorCenter = hostRect && hostRect.width > 0 ? hostRect.left + hostRect.width / 2 : rowRect.left + rowRect.width / 2;
      const left = Math.max(area.left + 8, Math.min(anchorCenter - width / 2, area.right - 8 - width));
      popover.style.left = `${Math.round(left - origin.x)}px`;
      popover.style.top = `${Math.round(anchorBottom + 6 - origin.y)}px`;
    };
    place();
    const unsubResize = subscribeConsoleAreaResize(place);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    observer?.observe(anchor);
    return () => {
      unsubResize();
      observer?.disconnect();
    };
  }, [anchorRef]);
  useViewportFit(popoverRef, true);
  usePopupDismiss({
    open: true,
    layerId,
    surfaceRef: popoverRef,
    anchorRefs,
    outsidePolicy: "cascade",
    onDismiss: (reason, event) => {
      if (reason === "outside") {
        const target = event?.target instanceof Element ? event.target : null;
        if (target?.closest(".conversation-pill-host, .avatar-editor-popover, [data-conversation-profile-keep]")) return;
      }
      onClose();
      if (reason === "escape") {
        (anchorRef.current?.querySelector<HTMLElement>(".conversation-avatar-profile-btn")
          ?? anchorRef.current?.querySelector<HTMLElement>(".conversation-pill-details"))?.focus();
      }
    },
  });
  return (
    <PopupPortal open layerId={layerId} mode="modal">
      <div
        ref={popoverRef}
        data-conversation-profile-keep=""
        className={`conversation-profile-popover${accent ? " workspace-avatar-panel" : ""}`}
        style={accent ?? undefined}
        role="dialog"
        aria-label={title}
      >
        <div className="conversation-panel-identity conversation-profile-identity">
          {avatar
            ? <AvatarEditor avatarKey={avatar.key} role={avatar.role} state={avatar.state ?? "idle"} activityObjectiveId={avatar.activityObjectiveId} size={56} label={avatar.label} figure={avatar.role === "commodore"} />
            : mark ? <span className="conversation-panel-identity-mark" aria-hidden="true">{mark}</span> : null}
          <PanelIdentityName title={title} onRename={onRename ?? undefined} subject={subject} />
        </div>
        {footer ? <div className="conversation-profile-extra">{footer}</div> : null}
      </div>
    </PopupPortal>
  );
}

/** 보드에서 진입한 대화의 머리 줄에 세우는 '← 목표 보드' 1클릭 복귀 칩. */
function ConversationBoardReturnChip() {
  const t = useT();
  const aria = t("commandBoard.returnToBoardAria");
  return (
    <button
      type="button"
      className="conversation-board-return-chip"
      aria-label={aria}
      title={aria}
      onClick={() => { openCommandBoard(); }}
    >
      <span aria-hidden="true">←</span>
      <span>{t("commandBoard.returnToBoard")}</span>
    </button>
  );
}

/** Admiral 실험 켜짐 시 Objective/Flow 드릴다운 화면에서 1클릭으로 Admiral로 복귀하는 칩. */
function ConversationAdmiralReturnChip({ language }: { readonly language: "en" | "ko" }) {
  const t = getAdmiralT(language);
  const aria = t("admiral.returnChipAria");
  return (
    <button
      type="button"
      className="conversation-board-return-chip"
      data-testid="admiral-return-button"
      aria-label={aria}
      title={aria}
      onClick={() => { openAdmiralConversation(); }}
    >
      <span aria-hidden="true">←</span>
      <span>{t("admiral.returnChip")}</span>
    </button>
  );
}

/**
 * 가운데 칸의 플러그인 대화 — 머리 pill 은 호스트가, 본문은 플러그인이 그린다.
 * 머리 pill 클릭은 아바타·이름 편집이 가능한 표면에서 정체성 프로필 팝오버를 연다.
 */
function ConversationSurfaceColumn({ descriptor, selection, language, theme, suppressContextRail = false, showBoardReturn = false, tools }: {
  readonly descriptor: ResolvedConversationSurface;
  readonly selection: ConversationSurfaceSelection;
  readonly language: "en" | "ko";
  readonly theme: ConversationSurfaceContext["theme"];
  /** 더 월드 등 상위 전면 오버레이가 자체 컨텍스트 레일을 띄우는 동안 배경 레일을 숨긴다. */
  readonly suppressContextRail?: boolean;
  /** 보드에서 이 대화로 진입했을 때만 상단 '← 목표 보드' 복귀 칩을 표시한다. */
  readonly showBoardReturn?: boolean;
  /** 머리 줄 도구모음. 지구본(lead)을 넘기면 맨 위 줄 오른쪽 끝에 서고, tail 은 알림 종 바로 오른쪽에 선다. */
  readonly tools: (lead?: ReactNode, tail?: ReactNode) => ReactNode;
}) {
  const t = useT();
  useConversationSurfaceHead(descriptor);
  // 대신하는 Objective 이 있으면 그 입력창을 문맥에 싣는다 — 플러그인은 자리만 고르고, 입력창은 호스트의 그룹 입력창이다.
  const standInId = useConversationStandIn();
  const standInComposer = useConversationStandInComposer();
  const context = useMemo<ConversationSurfaceContext>(() => ({
    params: selection.params,
    language,
    theme,
    close: () => closeConversationSurface(descriptor.id),
    ...(standInId !== null && standInComposer !== null ? { composer: () => standInComposer(standInId, language) } : {}),
  }), [descriptor.id, language, selection.params, theme, standInId, standInComposer]);
  // 본문을 통째로 쓰는 표면(사령관 지도)은 컨텍스트 창 칩을 걷는다. 채팅 복귀 시 그대로 다시 선다.
  const hideContextRail = (() => {
    try {
      return descriptor.hideContextRail?.(context) === true;
    } catch {
      return false;
    }
  })();
  const title = descriptor.title(context);
  const subtitle = descriptor.subtitle?.(context) ?? null;
  const actions = descriptor.actions?.(context) ?? null;
  const hasActions = actions !== null && actions !== false;
  const toolbarTail = descriptor.toolbarTail?.(context) ?? null;
  const avatar = descriptor.avatar?.(context) ?? null;
  const avatarHeader = descriptor.avatarHeader?.(context) ?? null;
  const hasAvatarHeader = avatarHeader !== null;
  const rename = descriptor.rename?.(context) ?? null;
  const hasStageHeaderProfile = hasAvatarHeader && !avatarHeader.context && avatarHeader.stage !== undefined && rename !== null;
  const profileAvailable = (!hasAvatarHeader && (avatar !== null || rename !== null)) || hasStageHeaderProfile;
  const [profileOpen, setProfileOpen] = useState(false);
  const closeProfile = useCallback(() => setProfileOpen(false), []);
  const contextRailFlyout = useContextRailState().flyout;
  useEffect(() => { setProfileOpen(false); }, [descriptor.id, selection.nonce, hideContextRail, hasAvatarHeader]);
  useEffect(() => { if (contextRailFlyout !== null) setProfileOpen(false); }, [contextRailFlyout]);
  const handlePillPress = useCallback(() => {
    if (!profileAvailable) return;
    setContextFlyout(null);
    setProfileOpen((open) => !open);
  }, [profileAvailable]);
  const profileFooter = profileOpen && descriptor.profileFooter ? descriptor.profileFooter(context, closeProfile) : null;
  const pill = useConversationPillHost(descriptor.pillOwner?.(context) ?? { kind: "surface", id: descriptor.id });
  // 시작 전 목표처럼 Objective 를 대신하는 표면도 진행 중 지휘관 대화와 동일하게 상단 pill 에 「사령관 ⇄」 전환 칩을 세운다.
  const surfaceStandInId = (() => {
    if (!descriptor.standInObjectiveId) return null;
    try {
      return descriptor.standInObjectiveId(context);
    } catch {
      return null;
    }
  })();
  const standInMode = useSyncExternalStore(subscribeObjectiveOrFinished,
    () => surfaceStandInId ? findAnyObjective(surfaceStandInId)?.executionMode : undefined, () => undefined);
  const surfaceTitle = <><SwarmGlyph mode={standInMode} />{title}</>;

  const chipCommodoreId = (() => {
    if (surfaceStandInId === null || !descriptor.commodoreId) return null;
    try {
      return descriptor.commodoreId(context);
    } catch {
      return null;
    }
  })();
  const pillRowRef = useRef<HTMLDivElement | null>(null);
  const railScope = useMemo<ContextRailScope>(() => ({ kind: "surface", surfaceId: descriptor.id, params: selection.params }), [descriptor.id, selection.params]);
  const sidePanel = !suppressContextRail && descriptor.sidePanel ? descriptor.sidePanel(context) : null;
  const surfaceHeaderConfig = avatarHeader === null ? null : {
    ...avatarHeader,
    // 전언처럼 이름표를 빌려 쓰는 동안에는 레일에 기존 진입점을 그대로 둔다.
    context: suppressContextRail || hideContextRail || pill.takeover ? undefined : avatarHeader.context,
    members: avatarHeader.members?.map((member) => ({
      ...member,
      ariaLabel: member.ariaLabel ?? t("conversation.pill.memberCrewAria", { name: member.name }),
      onPress: member.onPress,
    })),
  };
  const headerLeadChip = chipCommodoreId === null ? undefined : <ObjectiveChipCommodore commodoreId={chipCommodoreId} onPress={() => { openCommodoreConversation(chipCommodoreId); }} />;
  // 첫 화면처럼 본문이 주인을 소개하는 동안 알약만 걷는다 — 알약에 실을 것(전언 takeover·동작·전환 칩)이 생기면 다시 선다.
  const headerHidden = surfaceHeaderConfig === null && pill.takeover === null && !hasActions && headerLeadChip === undefined && (() => {
    try {
      return descriptor.headerHidden?.(context) === true;
    } catch {
      return false;
    }
  })();
  const pillLabel = profileAvailable ? t("conversation.pill.profileAria", { title }) : title;
  const avatarHeaderControls = (hasStageHeaderProfile || hasActions) ? (
    <>
      {hasStageHeaderProfile ? (
        <CaptionTipHost label={pillLabel}>
          <button
            type="button"
            className="fleet-caption-action conversation-avatar-profile-btn"
            aria-label={pillLabel}
            aria-expanded={profileOpen}
            onPointerDown={(event) => { event.stopPropagation(); }}
            onClick={handlePillPress}
          >
            <EditProfileGlyph />
          </button>
        </CaptionTipHost>
      ) : null}
      {hasActions ? <FeatureErrorBoundary fallback={null}>{actions}</FeatureErrorBoundary> : null}
    </>
  ) : null;
  return (
    <>
    <div className={`conversation-column${surfaceHeaderConfig ? " has-avatar-header" : ""}`}>
      <div className="conversation-pill-row" ref={pillRowRef}>
        {descriptor.id !== ADMIRAL_SURFACE_ID && descriptor.id !== COMMODORE_SURFACE_ID && descriptor.id !== TASKFORCE_SURFACE_ID ? (
          <ConversationAdmiralReturnChip language={language} />
        ) : null}
        {showBoardReturn ? <ConversationBoardReturnChip /> : null}
        {surfaceHeaderConfig ? (
          <ConversationAvatarHeader
            config={surfaceHeaderConfig}
            title={surfaceTitle}
            controls={avatarHeaderControls}
            groupAriaLabel={t("conversation.pill.avatarGroupAria", { title })}
            takeover={pill.takeover}
            externalOverlayOpen={profileOpen}
            onRosterOpen={closeProfile}
          />
        ) : headerHidden ? null : (
          <ConversationPill
            takeover={pill.takeover}
            onPress={handlePillPress}
            label={pillLabel}
            lead={headerLeadChip}
            controls={hasActions ? <FeatureErrorBoundary fallback={null}>{actions}</FeatureErrorBoundary> : null}
          >
              {avatar
                ? <KeyedAvatar avatarKey={avatar.key} role={avatar.role} state={avatar.state ?? "idle"} size={20} label={avatar.label} decorative className="conversation-pill-mark" />
                : descriptor.mark ? <span className="conversation-pill-surface-mark" aria-hidden="true">{descriptor.mark()}</span> : null}
              <span className="conversation-pill-title">{surfaceTitle}</span>
              {subtitle ? <span className="conversation-pill-sub">· {subtitle}</span> : null}
          </ConversationPill>
        )}
        {tools(null, toolbarTail)}
      </div>
      {profileOpen && profileAvailable ? (
        <ConversationProfilePopover
          title={title}
          avatar={avatar}
          mark={!avatar && descriptor.mark ? descriptor.mark() : undefined}
          onRename={rename}
          footer={profileFooter}
          anchorRef={pillRowRef}
          onClose={closeProfile}
        />
      ) : null}
      <ContextRailHost scope={railScope} hidden={hideContextRail || suppressContextRail} headerSessionId={surfaceHeaderConfig?.context?.id}>
        <div className="conversation-body is-surface">
          <ConversationPillContext.Provider value={pill.port}><FeatureErrorBoundary fallback={null}>{descriptor.render(context)}</FeatureErrorBoundary></ConversationPillContext.Provider>
        </div>
      </ContextRailHost>
    </div>
    {sidePanel ? <FeatureErrorBoundary fallback={null}>{sidePanel}</FeatureErrorBoundary> : null}
    </>
  );
}

function ConversationColumn({ state, objectiveRecord, language, objectiveRecordKinds, onClose, browserSurfaceOpen, suppressContextRail = false, showBoardReturn = false, tools }: {
  readonly state: ConsoleState;
  readonly objectiveRecord: ObjectiveRecord;
  readonly language: "en" | "ko";
  readonly objectiveRecordKinds: readonly ObjectiveKindDescriptor[];
  readonly onClose: (objectiveId: string) => void;
  /** 오른쪽 분할 칸에 브라우저(Fleet·Objective 어느 쪽이든)가 서 있는가 — pill 의 지구본이 켜짐으로 말한다. */
  readonly browserSurfaceOpen: boolean;
  /** 더 월드 등 상위 전면 오버레이가 자체 컨텍스트 레일을 띄우는 동안 배경 레일을 숨긴다. */
  readonly suppressContextRail?: boolean;
  /** 보드에서 이 대화로 진입했을 때만 상단 '← 목표 보드' 복귀 칩을 표시한다. */
  readonly showBoardReturn?: boolean;
  /** 머리 줄 도구모음. 지구본(lead)을 넘기면 맨 위 줄 오른쪽 끝에 선다. */
  readonly tools: (lead?: ReactNode, tail?: ReactNode) => ReactNode;
}) {
  const t = useT();
  const capabilities = useHostCapabilities();
  const clusterIndex = useClusterIndex();
  const bodyRenderer = useConversationBodyRenderer();
  const renameObjective = useConversationObjectiveRename();
  const [profileOpen, setProfileOpen] = useState(false);
  const closeProfile = useCallback(() => setProfileOpen(false), []);
  const contextRailFlyout = useContextRailState().flyout;
  useEffect(() => { setProfileOpen(false); }, [objectiveRecord.id]);
  useEffect(() => { if (contextRailFlyout !== null) setProfileOpen(false); }, [contextRailFlyout]);
  const handlePillPress = useCallback(() => {
    setContextFlyout(null);
    setProfileOpen((open) => !open);
  }, []);
  const pill = useConversationPillHost({ kind: "objective", id: objectiveRecord.id });
  const clusterRoot = clusterIndex.rootOf.get(objectiveRecord.id) ?? null;
  const nested = state.nestedObjectiveRecords.filter((candidate) => candidate.parentObjectiveId === objectiveRecord.id);
  const chosen = state.nestedBodySelection[objectiveRecord.id];
  const bodyOwner = (chosen ? nested.find((candidate) => candidate.id === chosen) : undefined) ?? objectiveRecord;
  const railScope = useMemo<ContextRailScope>(() => ({ kind: "objective", objectiveId: objectiveRecord.id, bodyObjectiveId: bodyOwner.id }), [objectiveRecord.id, bodyOwner.id]);
  const runtimeState = pluginRuntimeState(state.objectiveRecordRuntime, state.objectiveRecordRuntimeHydration, bodyOwner.id);
  const descriptor = findAgentObjectiveKind(objectiveRecordKinds);

  // 본문 크기 — 플러그인이 읽는 geometry 는 이 칸의 실측이다. 이 값은 어디에도 저장하지 않는다.
  const [geometry, setGeometry] = useState<ObjectiveGeometry>({ x: 0, y: 0, width: 720, height: 640, zIndex: 0 });
  const bodyRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const element = bodyRef.current;
    if (!element) return;
    const update = () => setGeometry((current) => {
      const width = Math.max(1, element.clientWidth);
      const height = Math.max(1, element.clientHeight);
      return current.width === width && current.height === height ? current : { ...current, width, height };
    });
    update();
    if (typeof ResizeObserver === "undefined") return;
    // 관찰 콜백 안에서 곧장 크기를 바꾸면 같은 프레임에 다시 관찰이 쌓인다 — 다음 프레임에 한 번만 반영한다.
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (frame !== 0) return;
      frame = requestAnimationFrame(() => { frame = 0; update(); });
    });
    observer.observe(element);
    return () => { observer.disconnect(); if (frame !== 0) cancelAnimationFrame(frame); };
  }, []);

  const activate = useCallback(() => setActiveObjective(objectiveRecord.id), [objectiveRecord.id]);

  // ── 브라우저 — 메인 창 오른쪽 셸 칸 또는 독립 창에 선다 ──
  const offersBrowser = descriptor?.companions?.some((panel) => panel.id === BROWSER_COMPANION_ID) === true;
  // 칸이 여는 브라우저의 주인은 늘 이 대화의 루트다 — 구성원(자식 세션)은 Objective 이 아니라 루트의 브라우저를 함께 쓰므로,
  // 구성원에 초점이 있을 때 링크로 열어도 그룹채팅과 같은 탭 집합이 열린다.
  // 브라우저 표면은 Console 전역 수명이므로 대화를 바꿔도 유지한다.
  const openObjectiveBrowser = useCallback(() => { openBrowserPane(); }, []);
  const closeBrowser = useCallback(() => { closeBrowserSurface(); }, []);
  const onCaptionCompanion = useCallback((companionPanelId: string, visible: boolean) => {
    if (companionPanelId !== BROWSER_COMPANION_ID) return;
    if (!visible) { closeBrowser(); return; }
    openObjectiveBrowser();
  }, [closeBrowser, openObjectiveBrowser]);
  // 본문(채팅·CLI 링크 카드)의 「Objective 브라우저」 행은 묻지 않고 바로 칸에 연다 — 이미 고른 답이다.
  const onBodyCompanion = useCallback((companionPanelId: string, visible: boolean) => {
    if (companionPanelId !== BROWSER_COMPANION_ID) return;
    if (visible) openObjectiveBrowser();
    else closeBrowser();
  }, [closeBrowser, openObjectiveBrowser]);
  const hiddenCompanions = browserSurfaceOpen ? NO_HIDDEN_COMPANIONS : CONVERSATION_COMPANION_PANEL_IDS;
  const config: ObjectiveBodyConfig = {
    active: state.activeObjectiveId === objectiveRecord.id,
    keyboardFocusRequestId: state.keyboardFocusRequest?.objectiveId === objectiveRecord.id ? state.keyboardFocusRequest.requestId : 0,
    geometry,
    objectiveRecord: bodyOwner,
    runtimeState,
    bodyLive: true,
    theme: state.activeTheme,
    language,
    zoom: 1,
    onActivate: activate,
    onClose: bodyOwner === objectiveRecord ? () => onClose(objectiveRecord.id) : () => selectNestedBody(objectiveRecord.id, null),
    onGeometryChange: setGeometry,
    // companion 은 브라우저만 — 오른쪽 분할 칸에 선다. 다른 companion 은 이 화면에서 열지 않는다(onBodyCompanion 이 거른다).
    ...(offersBrowser ? {
      onRequestCompanions: noop,
      companionsOpen: browserSurfaceOpen,
      hiddenCompanionPanelIds: hiddenCompanions,
      onSetCompanionPanelVisible: onBodyCompanion,
    } : {}),
  };
  const defaultBody = <ObjectiveBodySlot key={bodyOwner.id} objectiveId={bodyOwner.id} config={config} className="conversation-body-slot" />;
  const custom = bodyRenderer?.({
    objectiveRecord, bodyObjective: bodyOwner, nestedObjectiveRecords: nested, language, defaultBody,
    navigate: capabilities.navigate,
    ...(offersBrowser ? { openObjectiveBrowser } : {}),
  }) ?? null;
  const captionRender = {
    active: config.active,
    capabilities,
    geometry,
    objectiveRecord: bodyOwner,
    theme: state.activeTheme,
    language,
    viewportZoom: 1,
    runtimeState,
    onActivate: activate,
    onClose: config.onClose,
    onGeometryChange: setGeometry,
    onRequestCompanions: noop,
    companionsOpen: browserSurfaceOpen,
    hiddenCompanionPanelIds: hiddenCompanions,
    onSetCompanionPanelVisible: onCaptionCompanion,
    companionPanelIds: CONVERSATION_COMPANION_PANEL_IDS,
    bodyLive: true as const,
  };
  // 머리 줄 앞쪽(lead)은 플러그인이 넘긴 동작 자리다 — 아직 플릿 브라우저 문을 넘기는 플러그인은 없다(사이드바 버튼이 그 문이다).
  const toolsLead = descriptor?.captionToolsLead === undefined ? null : (
    <FeatureErrorBoundary fallback={<></>}>
      <PluginObjectiveRenderer {...captionRender} render={descriptor.captionToolsLead} />
    </FeatureErrorBoundary>
  );
  const shelf = descriptor?.captionActions === undefined ? null : (
    <FeatureErrorBoundary fallback={<></>}>
      <PluginObjectiveRenderer {...captionRender} render={descriptor.captionActions} />
    </FeatureErrorBoundary>
  );
  // 구성원 수는 묶음 대화 명부(세션 없는 구성원 포함)와 이 대화의 하위 Objective 의 합집합, 지휘관 제외.
  // 명부는 구조 없는 묶음(임무·떠 있는 구성원 없이 세션 없는 구성원만 있는 목표)에도 서므로 rootOf 가 아니라 묶음 전체에서 찾는다.
  const cluster = clusterIndex.clusters.find((candidate) => candidate.conversation?.objectiveId === objectiveRecord.id || candidate.root === objectiveRecord.id) ?? null;
  const roster = cluster?.conversation?.members ?? [];
  const memberIds = new Set([...roster.flatMap((member) => (member.objectiveId ? [member.objectiveId] : [])), ...nested.map((candidate) => candidate.id)]);
  memberIds.delete(objectiveRecord.id);
  const memberCount = memberIds.size;
  const isObjectiveCluster = cluster !== null || clusterRoot !== null;
  useEffect(() => { if (isObjectiveCluster) setProfileOpen(false); }, [isObjectiveCluster]);
  const objectiveMongleState = objectiveRecordMongleState(objectiveRecord.id, state, clusterIndex.clusters);
  // 아바타 헤더를 쓰지 않는 일반 `<ConversationPill>` 폴백에서만 사령관 소유 칩(「사령관 ⇄ 목표」)을 붙인다.
  const chipCommodoreId = commanderOwnerOf(clusterIndex.clusters, objectiveRecord.id);
  const pillRowRef = useRef<HTMLDivElement | null>(null);
  const bodyOwnerLabel = bodyOwner !== objectiveRecord
    ? (clusterRoot?.cluster.conversation?.members.find((member) => member.objectiveId === bodyOwner.id)?.name
      ?? clusterRoot?.formation.byObjectiveId.get(bodyOwner.id)?.member.name
      ?? bodyOwner.title)
    : null;
  const headerLeadChip = chipCommodoreId === null
    ? undefined
    : <ObjectiveChipCommodore commodoreId={chipCommodoreId} onPress={() => { openCommodoreConversation(chipCommodoreId); }} />;
  const objectiveHeaderMembers = isObjectiveCluster ? buildObjectiveHeaderMembers({
    rootId: objectiveRecord.id,
    cluster: cluster ?? clusterRoot?.cluster ?? null,
    nested,
    state,
    clusters: clusterIndex.clusters,
    activeMemberId: bodyOwner !== objectiveRecord ? bodyOwner.id : null,
    formatCrewAria: (name) => t("conversation.pill.memberCrewAria", { name }),
    onSelectMember: () => {
        openObjectiveDetail({ objectiveId: objectiveRecord.id, section: "members" });
    },
  }) : [];
  const clusterHeaderConfig = isObjectiveCluster ? {
    lead: {
      key: objectiveRecordAvatarKey(objectiveRecord.id),
      role: objectiveRecordAvatarRole(objectiveRecord),
      label: objectiveRecord.title,
      state: objectiveMongleState,
      activityObjectiveId: objectiveRecord.id,
      tooltip: t("chrome.objectiveRecordSearch.roleCommander"),
    },
    members: objectiveHeaderMembers,
    ...(objectiveHeaderMembers.length > 0 ? {
      roster: {
        count: 1 + objectiveHeaderMembers.length,
        triggerMode: "chip" as const,
        leadEntry: {
          id: objectiveRecord.id,
          name: t("conversation.pill.roleCommander"),
          avatarKey: objectiveRecordAvatarKey(objectiveRecord.id),
          role: objectiveRecordAvatarRole(objectiveRecord),
          state: objectiveMongleState,
          activityObjectiveId: objectiveRecord.id,
          active: bodyOwner === objectiveRecord,
          ariaLabel: t("conversation.pill.memberCrewAria", { name: t("conversation.pill.roleCommander") }),
          onPress: () => { openObjectiveDetail({ objectiveId: objectiveRecord.id, section: "members" }); },
        },
      },
    } : {}),
  } : null;

  const { theWorld } = useFeatureRegistry();
  const subscribeWorldEnabled = useCallback(
    (listener: () => void) => (theWorld?.subscribeEnabled ? theWorld.subscribeEnabled(listener) : () => {}),
    [theWorld],
  );
  const readWorldEnabled = useCallback(
    () => (theWorld?.isEnabled ? theWorld.isEnabled() : false),
    [theWorld],
  );
  const theWorldEnabled = useSyncExternalStore(subscribeWorldEnabled, readWorldEnabled, () => false);
  const worldCommodoreId = chipCommodoreId ?? objectiveRecord.commodoreId ?? findAnyObjective(objectiveRecord.id)?.commodoreId ?? "";
  const canOpenWorldQuest = theWorldEnabled
    && typeof theWorld?.enterObjectiveQuest === "function"
    && (isObjectiveCluster || Boolean(worldCommodoreId));
  const worldQuestLabel = t("conversation.pill.openInWorld");
  const worldQuestAria = t("conversation.pill.openInWorldAria", { title: objectiveRecord.title });
  const worldQuestControl = canOpenWorldQuest ? (
    <CaptionTipHost label={worldQuestLabel}>
      <button
        type="button"
        className="fleet-caption-action conversation-world-quest-btn"
        data-testid="objective-world-quest-shortcut"
        data-objective-id={objectiveRecord.id}
        aria-label={worldQuestAria}
        onPointerDown={(event) => { event.stopPropagation(); }}
        onClick={() => { theWorld.enterObjectiveQuest(worldCommodoreId, objectiveRecord.id); }}
      >
        <CaptionWorldGlyph />
      </button>
    </CaptionTipHost>
  ) : null;

  return (
    <div className={`conversation-column${isObjectiveCluster ? " has-avatar-header" : ""}`}>
      <div className="conversation-pill-row" ref={pillRowRef}>
        <ConversationAdmiralReturnChip language={language} />
        {showBoardReturn ? <ConversationBoardReturnChip /> : null}
        {clusterHeaderConfig ? (
          <ConversationAvatarHeader
            config={clusterHeaderConfig}
            title={<><SwarmGlyph mode={objectiveRecord.executionMode} />{objectiveRecord.title}</>}
            subtitle={bodyOwnerLabel ? <span className="conversation-pill-sub">› {bodyOwnerLabel}</span> : null}
            controls={worldQuestControl}
            groupAriaLabel={t("conversation.pill.avatarGroupAria", { title: objectiveRecord.title })}
            takeover={pill.takeover}
          />
        ) : (
          <ConversationPill takeover={pill.takeover} onPress={handlePillPress} label={t("conversation.pill.profileAria", { title: objectiveRecord.title })}
            lead={headerLeadChip}
            controls={worldQuestControl}>
              <ObjectiveAvatar objectiveRecord={objectiveRecord} state={objectiveMongleState} size={20} label={objectiveRecord.title} decorative className="conversation-pill-mark" />
              <span className="conversation-pill-title"><SwarmGlyph mode={objectiveRecord.executionMode} />{objectiveRecord.title}</span>
              {bodyOwnerLabel ? <span className="conversation-pill-sub">› {bodyOwnerLabel}</span> : null}
              {memberCount > 0 ? (
                <span className="conversation-pill-sub">· {t(memberCount === 1 ? "conversation.pill.members_one" : "conversation.pill.members_other", { count: memberCount })}</span>
              ) : null}
          </ConversationPill>
        )}
        {/* 사용 표식·시선 말풍선은 pill 바로 뒤의 면 없는 선반에 남긴다. Objective 메뉴는 사이드바 우클릭이 맡는다. */}
        <span className="conversation-caption-shelf"><ObjectiveCaptionContributions objectiveRecord={bodyOwner} language={language} surface="caption" />{shelf}</span>
        {tools(toolsLead)}
      </div>
      {profileOpen && !isObjectiveCluster ? (
        <ConversationProfilePopover
          title={objectiveRecord.title}
          avatar={{
            key: objectiveRecordAvatarKey(objectiveRecord.id),
            role: objectiveRecordAvatarRole(objectiveRecord),
            label: objectiveRecord.title,
            state: objectiveMongleState,
            activityObjectiveId: objectiveRecord.id,
          }}
          onRename={renameObjective ? (next) => renameObjective(objectiveRecord.id, next) : null}
          subject="objective"
          footer={null}
          anchorRef={pillRowRef}
          onClose={closeProfile}
        />
      ) : null}
      {/* 구성원은 pill 의 「구성원 n」과 목표 팝업이 말한다. 본문(그룹 대화든 터미널이든) 위에 노드 줄을 따로 세우지 않는다. */}
      <ContextRailHost scope={railScope} hidden={suppressContextRail}>
        <div className="conversation-body" ref={bodyRef} onPointerDownCapture={activate}>
          <ConversationPillContext.Provider value={pill.port}>{custom ?? defaultBody}</ConversationPillContext.Provider>
        </div>
      </ContextRailHost>
    </div>
  );
}

const NO_HIDDEN_COMPANIONS: readonly string[] = [];
/** 대화 중심 화면이 캡션 단추로 내주는 companion — 브라우저뿐이다. */
const CONVERSATION_COMPANION_PANEL_IDS: readonly string[] = [BROWSER_COMPANION_ID];

function noop(): void {}

// ── Desktop 셸의 브라우저 ─────────────────────────────────────────────────────

function useViewportSize(): { readonly width: number; readonly height: number } {
  const rect = useConsoleAreaRect();
  return useMemo(
    () => (rect.width > 0 && rect.height > 0 ? { width: rect.width, height: rect.height } : { width: 1440, height: 900 }),
    [rect.width, rect.height],
  );
}
