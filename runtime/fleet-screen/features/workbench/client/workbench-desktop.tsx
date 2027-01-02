import type { CommodoreAliasEditor } from "../shared/console-state.js";
import { useViewedTheaterId } from "../../../core/client/src/integration/viewed-theater.js";
import { useDesktopConversationAddress, useDesktopViewHistory } from "../../../core/client/src/integration/conversation-address.js";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, type ReactNode } from "react";

import { clearActiveObjective, shouldReleaseActiveObjective } from "../../../core/client/src/integration/active-objective-surface.js";
import { blocksObjectiveRecordsShortcutWhileEditing, isBlockingDialogOpen, resolveObjectiveRecordsArrowShortcutAction } from "../../../core/client/src/integration/shortcuts.js";
import { addCommodoreTheaterFromPath } from "../../commodore/client/theaters-api.js";
import { readFleetCommodores, refreshCommodoreList, serverOfCommodore } from "../../commodore/client/commodore-list.js";
import { useHostCapabilities } from "../../../core/client/src/integration/use-host-capabilities.js";
import { apiOfServer } from "../../../core/client/src/integration/http-capabilities.js";
import { useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import { useConsoleState } from "../../../core/client/src/hooks/use-store.js";
import { ConversationScope, getConversationMachine } from "../../../core/client/src/runtime/conversation-machine.js";
import { useFeatureRegistry } from "../../../core/client/src/integration/feature-registry.js";
import { useRailPanelContext } from "../../../core/client/src/chrome/rail/right-rail.js";
import { ConsoleDesk } from "../../../core/client/src/app/console-desk.js";
import { WindowChatContext } from "../../../core/client/src/app/window-chat-context.js";
import { ObjectiveRecordsSideBar } from "./sidebar/objective-records-side-bar.js";
import { useSideBarFollowedInset } from "./sidebar/side-bar-motion.js";
import { readSidebarPlacement } from "./sidebar/unified-sidebar.js";
import { setSideBarOnDesk, sideBarOccupiedWidth, useSideBarState } from "./sidebar/objective-records-side-bar-store.js";
import { useRailSettledPx } from "../../../core/client/src/chrome/rail/rail-store.js";
import { shouldHandleObjectiveRecordsKeyboardShortcut } from "../../../core/client/src/chrome/components/keyboard-shortcuts-dialog.js";
import { isShortcutRecording } from "../../../core/client/src/integration/shortcut-bindings.js";
import { getServerConsoleState, nextObjectiveId, objectiveRecordOrderFromNodes } from "../../../core/client/src/integration/store.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { CONVERSATION_RESERVED_ARENA_WIDTH, ConversationRightRail, ConversationPanelHeader, ConversationShellHost, ConversationSideBarActions, ConversationStage, SideBarRosterFailureBar, ConversationWorldLayer } from "./conversation/conversation-shell.js";
import { setArenaInsets, type ArenaInsets } from "./conversation/arena-insets.js";
import { focusConversationObjective } from "../../objectives/client/commanders/commander-navigation.js";
import { useT } from "../../../core/client/src/i18n/index.js";

// 부유 크롬 카드의 가장자리 인셋(12px) + 카드와 아레나 사이 숨(12px). 카드 자신의 폭에 더해
// 아레나 인셋이 된다 — CSS의 카드 인셋(var(--space-3))과 한 값이어야 한다.
const CHROME_FLOAT_GUTTER = 24;

export interface ObjectiveRecordsDesktopProps {
  readonly aliasEditor: CommodoreAliasEditor;
  readonly language: "en" | "ko";
  readonly deletionToast?: ReactNode;
  readonly mutationError: { readonly retry: () => void } | null;
  readonly onClose: (objectiveId: string) => void;
}

/** 지금 연 목표. 연 대화의 머신에서 읽는다. */
const openObjectiveId = (): string | null => getServerConsoleState(getConversationMachine()).activeObjectiveId;

/** 한 사령관의 목표를 사이드바에 보이는 순서로. 목표는 그 사령관이 사는 머신에 있다. */
function objectiveOrderOf(commodoreId: string): readonly string[] {
  const { objectiveRecords } = getServerConsoleState(serverOfCommodore(commodoreId));
  // 목표 폴더와 등록 작전 구역의 ID는 다를 수 있다. 사이드바처럼 사령관 소유권으로 묶는다.
  return objectiveRecordOrderFromNodes(objectiveRecords.filter((record) => record.commodoreId === commodoreId));
}

export function ObjectiveRecordsDesktop({ aliasEditor, language, deletionToast, mutationError, onClose }: ObjectiveRecordsDesktopProps) {
  useDesktopConversationAddress();
  useDesktopViewHistory();
  const t = useT();

  // ── 아레나 인셋 ─────────────────────────────────────────────────────────────
  // 사이드바·레일이 가운데 칸을 밀어낸 폭. 플러그인 지도(getMapInsets)와 대화 칸이 같은 스토어를 읽는다.
  // 스토어에는 부유 카드 여백을 포함한 점유를 심고, 대화 칸에는 그 여백을 뺀 실제 열 폭을 넘긴다.
  const sideBar = useSideBarState();
  const railOccupiedPx = useRailSettledPx();
  // 바탕화면에 두 칸으로 펼쳤으면 사이드바는 옆 칸이라 가운데를 밀지 않는다.
  const onDesk = useContext(WindowChatContext)?.desk != null;
  useLayoutEffect(() => {
    setSideBarOnDesk(onDesk);
    return () => setSideBarOnDesk(false);
  }, [onDesk]);
  const sideBarOccupiedPx = onDesk ? 0 : sideBarOccupiedWidth(sideBar);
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
      // 배치에 아직 없는 사령관은 목록에서처럼 뒤에 선다.
      const commodoreIds = [...new Set([...readSidebarPlacement().order, ...readFleetCommodores().map((row) => row.commodoreId)])];
      const nextId = nextObjectiveId(commodoreIds.flatMap(objectiveOrderOf), openObjectiveId(), arrowAction === "focus-next" ? 1 : -1);
      if (nextId) focusConversationObjective(nextId);
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, []);

  // 사이드바·레일·커맨드 밴드 밖을 누르면 패널 활성화를 푼다.
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      if (openObjectiveId() === null) return;
      if (!shouldReleaseActiveObjective(event.target)) return;
      clearActiveObjective();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, []);

  const handleAddTheater = useCallback(async (commodoreId: string, path: string, server: ServerStore | null) => {
    await addCommodoreTheaterFromPath(commodoreId, path, server);
    await refreshCommodoreList(server);
  }, []);

  // 두 칸을 여닫고 옮기는 동안 안쪽을 다시 그리지 않게 같은 요소를 넘긴다.
  const sideBarChrome = useMemo(() => (
    <ObjectiveRecordsSideBar
      clampAlias={aliasEditor.clamp}
      onAddTheater={handleAddTheater}
      topStripTrailing={<ConversationSideBarActions />}
      navTrailing={<SideBarRosterFailureBar />}
    />
  ), [aliasEditor.clamp, handleAddTheater]);
  const center = useMemo(() => (
    <>
      <ConversationScope>
        <ConversationArea insets={conversationInsets} language={language} onClose={onClose} />
      </ConversationScope>
      <ConversationWorldLayer insets={conversationInsets} />
      <ConversationScope>
        <ConversationPanel />
      </ConversationScope>
    </>
  ), [conversationInsets, language, onClose]);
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
  return (
    <div className="console-body is-conversation" data-desk={onDesk || undefined}>
      <ConversationShellHost />
      <ConsoleDesk left={sideBarChrome} center={center} notices={<>{mutationErrorBanner}{toastRegion}</>} />
    </div>
  );
}

/** 도구 목록이 바뀌어도 같은 객체다. 새 객체를 주면 열린 도구가 처음부터 다시 읽는다. */
function useMachineApi() {
  const machine = useMachine();
  const { api } = useHostCapabilities();
  return machine ? apiOfServer(machine) : api;
}

/** 가운데 대화 칸. 안쪽은 모두 그 대화의 머신을 읽는다. */
function ConversationArea({ insets, language, onClose }: {
  readonly insets: ArenaInsets;
  readonly language: "en" | "ko";
  readonly onClose: (objectiveId: string) => void;
}) {
  const state = useConsoleState();
  const registry = useFeatureRegistry();
  const toolContext = useRailPanelContext(useViewedTheaterId(), useMachineApi());
  return (
    <ConversationStage
      state={state}
      insets={insets}
      language={language}
      objectiveRecordKinds={registry.objectiveRecordKinds}
      onClose={onClose}
      toolContext={toolContext}
    />
  );
}

/** 오른쪽 패널. 틀과 열린 도구는 함대에 하나이고, 내용은 그 대화의 머신에서 읽는다. */
function ConversationPanel() {
  const theaterId = useViewedTheaterId();
  const api = useMachineApi();
  const toolContext = useRailPanelContext(theaterId, api);
  return <ConversationRightRail theaterId={theaterId} api={api} header={<ConversationPanelHeader context={toolContext} />} reservedArenaWidth={CONVERSATION_RESERVED_ARENA_WIDTH} />;
}
