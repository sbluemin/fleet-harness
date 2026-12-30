import type { CommodoreAliasEditor } from "../shared/console-state.js";
import { useViewedTheaterId } from "../../../core/client/src/integration/viewed-theater.js";
import { useDesktopConversationAddress } from "../../../core/client/src/integration/conversation-address.js";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { ClientApiCapability } from "@fleet-console/protocol/foundation/infra/src/http/client-ports";
import { usePopupLayer } from "@fleet-console/ui/popup-layer";

import { clearActiveObjective, shouldReleaseActiveObjective } from "../../../core/client/src/integration/active-objective-surface.js";
import { blocksObjectiveRecordsShortcutWhileEditing, isBlockingDialogOpen, resolveObjectiveRecordsArrowShortcutAction } from "../../../core/client/src/integration/shortcuts.js";
import { addCommodoreTheaterFromPath } from "../../commodore/client/theaters-api.js";
import { refreshCommodoreList, readCommodoreList } from "../../commodore/client/commodore-list.js";
import { GroupContextMenu, type GroupContextMenuAlign } from "./sidebar/group-context-menu.js";
import { CommanderRowMenuLayer } from "../../objectives/client/commanders/commander-row-menu.js";
import { createHostCapabilities } from "../../../core/client/src/integration/feature-capabilities.js";
import { useFeatureRegistry } from "../../../core/client/src/integration/feature-registry.js";
import { useRailPanelContext } from "../../../core/client/src/chrome/rail/right-rail.js";
import { ObjectiveRecordsSideBar } from "./sidebar/objective-records-side-bar.js";
import { useSideBarFollowedInset } from "./sidebar/side-bar-motion.js";
import { restoreContextMenuFocus, useContextMenuKeyboard } from "@fleet-console/ui/context-menu-keyboard";
import { sideBarOccupiedWidth, useSideBarState } from "./sidebar/objective-records-side-bar-store.js";
import { useRailSettledPx } from "../../../core/client/src/chrome/rail/rail-store.js";
import { shouldHandleObjectiveRecordsKeyboardShortcut } from "../../../core/client/src/chrome/components/keyboard-shortcuts-dialog.js";
import { isShortcutRecording } from "../../../core/client/src/integration/shortcut-bindings.js";
import { nextObjectiveId, objectiveRecordOrderFromNodes } from "../../../core/client/src/integration/store.js";
import type { ConsoleState } from "../../../core/client/src/integration/types.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { CONVERSATION_RESERVED_ARENA_WIDTH, ConversationRightRail, ConversationPanelHeader, ConversationShellHost, ConversationSideBarActions, ConversationStage, SideBarRosterFailureBar, ConversationWorldLayer } from "./conversation/conversation-shell.js";
import { setArenaInsets, type ArenaInsets } from "./conversation/arena-insets.js";
import { focusConversationObjective } from "../../objectives/client/commanders/commander-navigation.js";
import { useT } from "../../../core/client/src/i18n/index.js";

const STABLE_RAIL_API: ClientApiCapability = createHostCapabilities().api;
// 부유 크롬 카드의 가장자리 인셋(12px) + 카드와 아레나 사이 숨(12px). 카드 자신의 폭에 더해
// 아레나 인셋이 된다 — CSS의 카드 인셋(var(--space-3))과 한 값이어야 한다.
const CHROME_FLOAT_GUTTER = 24;

export interface ObjectiveRecordsDesktopProps {
  readonly aliasEditor: CommodoreAliasEditor;
  readonly state: ConsoleState;
  readonly language: "en" | "ko";
  readonly deletionToast?: ReactNode;
  readonly mutationError: { readonly retry: () => void } | null;
  readonly runMutation: (task: () => Promise<void>, rollback: () => Promise<void>) => void;
  readonly refreshObjectiveRecords: () => Promise<void>;
  readonly onClose: (objectiveId: string) => void;
}

export function ObjectiveRecordsDesktop({
  aliasEditor,
  state,
  language,
  deletionToast,
  mutationError,
  runMutation,
  refreshObjectiveRecords,
  onClose,
}: ObjectiveRecordsDesktopProps) {
  useDesktopConversationAddress(state);
  const viewedTheaterId = useViewedTheaterId();
  const registry = useFeatureRegistry();
  const t = useT();
  const [objectiveRecordMenu, setObjectiveMenu] = useState<{
    readonly objectiveId: string;
    readonly anchor: DOMRect;
    readonly returnFocus?: HTMLElement | null;
    readonly align?: GroupContextMenuAlign;
  } | null>(null);

  // ── 아레나 인셋 ─────────────────────────────────────────────────────────────
  // 사이드바·레일이 가운데 칸을 밀어낸 폭. 플러그인 지도(getMapInsets)와 대화 칸이 같은 스토어를 읽는다.
  // 스토어에는 부유 카드 여백을 포함한 점유를 심고, 대화 칸에는 그 여백을 뺀 실제 열 폭을 넘긴다.
  const sideBar = useSideBarState();
  const railOccupiedPx = useRailSettledPx();
  const sideBarOccupiedPx = sideBarOccupiedWidth(sideBar);
  const sideBarInset = sideBarOccupiedPx > 0 ? sideBarOccupiedPx + CHROME_FLOAT_GUTTER : 0;
  const arenaInsets: ArenaInsets = useMemo(() => ({
    left: sideBarInset,
    top: 0,
    right: railOccupiedPx > 0 ? railOccupiedPx + CHROME_FLOAT_GUTTER : 0,
    bottom: 0,
  }), [railOccupiedPx, sideBarInset]);
  useEffect(() => {
    setArenaInsets(arenaInsets);
  }, [arenaInsets]);
  const followedSideBarInset = useSideBarFollowedInset(sideBarInset);
  const conversationInsets: ArenaInsets = useMemo(() => ({
    left: Math.max(0, followedSideBarInset - CHROME_FLOAT_GUTTER),
    top: 0,
    right: railOccupiedPx,
    bottom: 0,
  }), [followedSideBarInset, railOccupiedPx]);

  const stateRef = useRef(state);
  const objectiveRecordMenuReturnFocusRef = useRef<HTMLElement | null>(null);
  stateRef.current = state;

  // Alt+좌우는 사이드바 표시 순서로 대화를 옮긴다.
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (!shouldHandleObjectiveRecordsKeyboardShortcut()) return;
      if (isShortcutRecording()) return;
      if (isBlockingDialogOpen()) return;
      // 더 월드 드로어·구역 인스펙터가 열려 있을 때는 자체 Alt+좌우 전환에 양보한다.
      if (
        document.documentElement.getAttribute("data-the-world-open") === "true"
        && document.querySelector(".the-world-drawer, .the-world-district-card") !== null
      ) {
        return;
      }
      const active = document.activeElement;
      const editing = active instanceof HTMLElement
        && active.matches("input, textarea, [contenteditable='true']");
      if (blocksObjectiveRecordsShortcutWhileEditing(editing, event)) return;
      if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
      const arrowAction = resolveObjectiveRecordsArrowShortcutAction(event.code);
      if (arrowAction === null) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const snapshot = stateRef.current;
      // 목표 폴더와 등록 작전 구역의 ID는 다를 수 있다. 사이드바처럼 사령관 소유권으로 묶는다.
      const order = readCommodoreList().flatMap(({ commodoreId }) =>
        objectiveRecordOrderFromNodes(snapshot.objectiveRecords.filter((record) => record.commodoreId === commodoreId)),
      );
      const nextId = nextObjectiveId(order, snapshot.activeObjectiveId, arrowAction === "focus-next" ? 1 : -1);
      if (nextId) focusConversationObjective(nextId);
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, []);

  // 사이드바·레일·커맨드 밴드 밖을 누르면 패널 활성화를 푼다.
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      if (stateRef.current.activeObjectiveId === null) return;
      if (!shouldReleaseActiveObjective(event.target)) return;
      clearActiveObjective();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, []);

  const toolsContext = useRailPanelContext(viewedTheaterId, STABLE_RAIL_API);

  const popup = usePopupLayer();
  const closeObjectiveMenu = useCallback(() => {
    restoreContextMenuFocus(objectiveRecordMenuReturnFocusRef.current, popup?.getPopupDocument() ?? null, popup?.screenDocument ?? document);
    setObjectiveMenu(null);
  }, [popup]);
  useEffect(() => {
    setObjectiveMenu(null);
  }, [viewedTheaterId]);
  const menuObjective = objectiveRecordMenu
    ? state.objectiveRecords.find((objectiveRecord) => objectiveRecord.id === objectiveRecordMenu.objectiveId) ?? null
    : null;
  objectiveRecordMenuReturnFocusRef.current = objectiveRecordMenu?.returnFocus ?? null;
  useContextMenuKeyboard({
    open: menuObjective !== null,
    menuSelector: '.group-context-menu-card[role="menu"]',
    returnFocusRef: objectiveRecordMenuReturnFocusRef,
    onEscape: closeObjectiveMenu,
  });

  const handleAddTheater = useCallback(async (commodoreId: string, path: string, server: ServerStore | null) => {
    await addCommodoreTheaterFromPath(commodoreId, path, server);
    await refreshCommodoreList(server);
  }, []);

  const sideBarChrome = (
    <ObjectiveRecordsSideBar
      objectiveRecords={state.objectiveRecords}
      clampAlias={aliasEditor.clamp}
      onAddTheater={handleAddTheater}
      topStripTrailing={<ConversationSideBarActions />}
      navTrailing={<SideBarRosterFailureBar />}
    />
  );
  const mutationErrorBanner = mutationError ? (
    <p className="objective-records-mutation-error" role="alert">
      {t("objectiveRecords.mutation.failed")}
      <button type="button" className="objective-records-mutation-retry" onClick={mutationError.retry}>
        {t("objectiveRecords.mutation.retry")}
      </button>
    </p>
  ) : null;
  const toastRegion = (
    <div className="objective-records-toast-region" style={{ left: `var(--objective-panel-sidebar-width, ${conversationInsets.left}px)`, right: conversationInsets.right, bottom: conversationInsets.bottom }}>
      <div className="app-toast-host">
        {deletionToast}
      </div>
    </div>
  );
  const objectiveRecordMenuLayer = objectiveRecordMenu && menuObjective ? (
    <GroupContextMenu
      kind="chip"
      objectiveRecord={menuObjective}
      anchor={objectiveRecordMenu.anchor}
      align={objectiveRecordMenu.align}
      actions={{
        onCloseObjective: () => onClose(menuObjective.id),
      }}
      onClose={closeObjectiveMenu}
    />
  ) : null;

  return (
    <div className="console-body is-conversation">
      <ConversationShellHost />
      {mutationErrorBanner}
      {sideBarChrome}
      <ConversationStage
        state={state}
        insets={conversationInsets}
        language={language}
        objectiveRecordKinds={registry.objectiveRecordKinds}
        onClose={onClose}
        toolContext={toolsContext}
      />
      <ConversationWorldLayer insets={conversationInsets} />
      {toastRegion}
      <ConversationRightRail theaterId={viewedTheaterId} api={STABLE_RAIL_API} header={<ConversationPanelHeader context={toolsContext} />} reservedArenaWidth={CONVERSATION_RESERVED_ARENA_WIDTH} />
      {objectiveRecordMenuLayer}
      <CommanderRowMenuLayer
        onArchiveObjective={onClose}
      />
    </div>
  );
}
