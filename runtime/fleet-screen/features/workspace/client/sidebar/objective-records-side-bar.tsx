import { useManagedServer } from "../../../../core/client/src/runtime/managed-server.js";
import { FolderIcon, PencilIcon, PlusIcon, TaskforceIcon, TrashIcon } from "./sidebar-menu-icons.js";
import { ConsoleSectionHead, useConsoleSections, type ConsoleSections } from "../../../remote-access/client/console-sections.js";

/**
 * 사이드바 머리 한 줄 — 사령관 section 이 `TheaterInfo` 모양으로 선다. `id` 와 `commodore.id` 는 그 사령관 UUID 이고,
 * 별칭은 사령관 목록의 값이다. Theater 목록에서 주인을 찾지 않는다. 사령관이 없는 Theater 행이면 `commodore` 가 없다.
 */
type SideBarHead = TheaterInfo & { readonly commodore?: { readonly id: string; readonly alias?: string } };
/** 사령관·TF 한 줄 — 서버가 내린 전체 순서(order)로 섞어 세운다. 행 id는 두 종류의 UUID를 함께 든다. */
type SideBarFace =
  | { readonly kind: "commodore"; readonly id: string; readonly section: SidebarCommodore }
  | { readonly kind: "taskforce"; readonly id: string; readonly row: TaskforceSummary };
const EMPTY_TASKFORCE_SUMMARIES: readonly TaskforceSummary[] = [];
export { theaterInitials } from "./theater-initials.js";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { getConsoleAreaRect, getFixedOrigin } from "@fleet-console/ui/console-area";
import { FeatureErrorBoundary } from "@fleet-console/ui/react";
import {
  PopupPortal,
  getOwnerWindow,
  usePopupDismiss,
  usePopupLayer,
  usePopupLayerId,
} from "@fleet-console/ui/popup-layer";

import type { ObjectiveRuntimeState } from "../../../execution/shared/client-contract.js";

import { useT, useConsoleLocale } from "../../../../core/client/src/i18n/index.js";
import { requestTaskforceCreate, requestTaskforceDelete, TASKFORCE_SURFACE_ID, TaskforceRowMenu, TaskforceStack, openTaskforce } from "../../../commodore/client/taskforce/taskforce.js";
import { loadTaskforce, readTaskforce, useTaskforceExperiment, useTaskforces } from "../../../commodore/client/taskforce/state.js";
import type { TaskforceSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import { taskforceT } from "../../../commodore/client/taskforce/i18n.js";
import type { ObjectiveRecord, TheaterInfo } from "../../../../core/client/src/integration/types.js";
import { useSearchShortcutLabel } from "../../../../core/client/src/integration/shortcuts.js";
import { DirectoryBrowserModal } from "../../../../core/client/src/chrome/components/directory-browser-modal.js";
import { useConsoleState } from "../../../../core/client/src/hooks/use-store.js";
import { captureElementScrollSnapshot, getServerScrollMemory, restoreElementScrollSnapshot, type ScrollSnapshot } from "../../../../core/client/src/runtime/scroll-memory.js";
import { commodoreRailTab, isCommodoreConversationActive, isCommodoreConversationOpen, openCommodoreConversation } from "../../../commodore/client/commodore-conversation.js";
import { requestCommodoreDelete } from "../../../commodore/client/commodore-delete-modal.js";
import { requestCommodoreCreate } from "../../../commodore/client/commodore-create-modal.js";
import { refreshCommodoreList, replaceCommodoreList, replaceSidebarOrder, setZoneCommodore, useCommodoreListLoaded, useSidebarCommodores, useSidebarOrder, type SidebarCommodore } from "../../../commodore/client/commodore-list.js";
import { saveCommodoreOrder } from "../../../commodore/client/theaters-api.js";
import { commodoreSidebarBuckets } from "../../../commodore/client/sidebar-sections.js";
import { setCommodoreAlias } from "../../../../core/client/src/integration/api.js";
import { commodoreAvatarKey } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { AnchoredAvatarEditor, KeyedAvatar } from "../avatars.js";
import { consumeSideBarAddTheater, openOnboarding } from "../../../../core/client/src/integration/store.js";
import { useFeatureRegistry } from "../../../../core/client/src/integration/feature-registry.js";
import { resolveTheaterInboxLanding, TheaterContributionMenuItems, useTheaterContributionMark, useTheaterHeaderLive, useTheaterHeaderSelected } from "../theater-contributions.js";
import { openTheaterInbox } from "../theater-inbox/store.js";
import { resolveObjectiveActivity } from "../../../execution/client/objective-activity.js";
import { ApprovalSidebarEntry } from "../../../execution/client/approval/panel.js";
import { commodoreSectionDropFromPoint, type CommodoreSectionDrop, reorderTheaterIds, theaterDropIndexFromPoint } from "./objective-records-side-bar-hit-test.js";
import { CommodoreSidebarSection, CommodoreSectionMoveMenu, useCommodoreSidebarSections, type SidebarSectionsController } from "./commodore-sidebar-sections.js";
import { UnifiedSidebarList, type UnifiedStandingMenu } from "./unified-sidebar-sections.js";
import type { UnifiedSidebarRow } from "@fleet-console/protocol/desktop/console-section";
import { useUnifiedSidebar } from "./unified-sidebar.js";
import { closeRailPanel, getRailStoreSnapshot, openRailPanel } from "../../../../core/client/src/chrome/rail/rail-store.js";
import { ConsoleRosterSection } from "./console-roster.js";
import {
  ActiveServerSidebarSection,
  InactiveServerSidebarSection,
  SidebarAddServerRow,
  useFoldedServerSections,
} from "./server-sidebar-sections.js";
import {
  useOptionalActiveServerStore,
  useOptionalServerStores,
} from "../../../../core/client/src/runtime/screen-context.js";
import { consumePendingServerJump, usePendingServerJump } from "../../../../core/client/src/runtime/server-navigation.js";
import { focusObjective } from "../../../../core/client/src/integration/store.js";
import { restoreContextMenuFocus, useContextMenuKeyboard } from "./context-menu-keyboard.js";
import { useAvatarClaims } from "../avatars.js";
import { useLongPress } from "../long-press.js";
import { anchorElementAt, scrollMovesAnchor } from "../anchored-scroll-dismissal.js";
import { useConversationSubject } from "../conversation/conversation-slots.js";
import { useConversationSurface } from "../conversation/conversation-surface-store.js";
import { SidebarCommanderList } from "../commander-tab/commander-sidebar-list.js";
import { openCommanderConversation } from "../commander-tab/commander-navigation.js";
import { clusterHasPersonDecision } from "../../../objectives/shared/objective-clusters.js";
import { useClusterIndex } from "../objective-clusters.js";
import { ensureCommanderExpanded, noteCommanderNavigated, readCommanderKeepExpanded, reselectCommander, useCommanderExpanded } from "./commander-expansion.js";
import { CommandBoardGlyph } from "../command-board/command-board.js";
import { useCommandBoardCounts } from "../command-board/command-board-data.js";
import { closeCommandBoard, openCommandBoard, toggleCommandBoard, useCommandBoardOpen } from "../command-board/command-board-store.js";
import { useCommandBoardEnabled } from "../command-board/command-board-experiment.js";
import { shortcutCommandLabel, useShortcutOverrides } from "../../../../core/client/src/integration/shortcut-bindings.js";
import { CommodoreHoverDock } from "./commodore-hover-dock.js";
import { RowToolUse } from "./side-bar-cluster-row.js";
import { useCommodoreBrowserUse, useCommodoreComputerUse } from "../../../computer-use/client/computer-screen-share.js";
import { selectBrowserSpaceForCommodore } from "../../../browser/client/browser-surface.js";
import { useSideBarState } from "./objective-records-side-bar-store.js";
import { SideBarResizeHandle, useSideBarResize } from "./side-bar-resize.js";

/*
 * 왼쪽 사이드바 — 사령관 목록이다. 사령관마다 머리(아바타·이름·마지막 응답) 하나가 선다.
 * 왼쪽 배치일 때만 펼친 사령관 밑에 지휘관 목록이 선다. 펼침은 사령관을 옮길 때 정해지고(commander-expansion.ts),
 * 정렬·목록 위치는 머리의 호버 독이 맡는다. 오른쪽 배치이면 머리만 남고 목록은 오른쪽 사이드바(작업 탭)가 맡는다.
 */

interface ObjectiveRecordsSideBarProps {
  /** 대화 화면이 그리는 폭 상한(px). 저장된 폭 선호는 그대로 두고 그리는 폭만 깎는다. */
  readonly widthCap?: number;
  /** 맨 위 줄 오른쪽에 끼우는 단추들(대화 중심 화면의 검색·새로 만들기). */
  readonly topStripTrailing?: ReactNode;
  /** 사이드바 맨 아래에 서는 셸의 기여(호스트 아바타·플러그인 요약 줄). */
  readonly bottomAccessory?: ReactNode;
  readonly objectiveRecords: readonly ObjectiveRecord[];
  /** 사령관 별칭 지정 — null 은 해제다. */
  readonly clampAlias: (value: string) => string;
  readonly onAddTheater: (commodoreId: string, path: string) => Promise<void>;
}

/** atCursor — 우클릭으로 열었으면 앵커는 커서 한 점이고 메뉴는 그 자리에 선다. 아니면(키·길게 누르기) 앵커 아래에 선다. */
interface ActiveContextMenu {
  readonly theaterId: string;
  readonly anchor: DOMRect;
  readonly returnFocus?: HTMLElement | null;
  readonly atCursor?: boolean;
  readonly focusFirst?: boolean;
}

interface TheaterDragState {
  readonly sourceTheaterId: string;
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly currentY: number;
  readonly dragging: boolean;
  readonly dropIndex: number;
  readonly sectionDrop?: CommodoreSectionDrop | null;
}

/** 머리의 별칭 편집 — 한 번에 한 머리만 그 자리에서 편집한다. 끝낼 때 undefined 는 취소, null 은 해제다. */
interface TheaterAliasEditing {
  readonly clampAlias: (value: string) => string;
  readonly editingAlias: boolean;
  readonly onStartAliasEdit: (theaterId: string) => void;
  readonly onFinishAliasEdit: (theaterId: string, alias: string | null | undefined) => void;
}

/** 「사령관 설정」 — 머리의 아바타 자리에 우측 패널 머리와 같은 아바타 편집기를 띄운다. 사령관 행만 받는다. */
interface TheaterAvatarEditing {
  readonly editingAvatar?: boolean;
  /** 「사령관 설정」을 누를 때마다 바뀐다 — 「되돌리기」 줄이 떠 있는 동안 다시 눌러도 편집기가 새로 열린다. */
  readonly avatarEditRequest?: number;
  readonly onFinishAvatarEdit?: (theaterId: string) => void;
}

interface TheaterSectionHeaderProps extends TheaterAliasEditing, TheaterAvatarEditing {
  readonly accessory?: ReactNode;
  /** 원격 사실은 지역 기여/도구 스토어를 사용하지 않는다. 행 문법과 입력 처리는 공유한다. */
  readonly presentation?: { readonly live: boolean; readonly mark: ReactNode; readonly browsing: boolean; readonly dock: ReactNode };
  readonly theater: SideBarHead;
  readonly active: boolean;
  readonly lastResponse: string | undefined;
  /** 사령관 머리에 호버 독(⋯ → 정렬·목록 위치·펼침 유지)이 선다. TaskForce 행에는 서지 않는다. */
  readonly dock: boolean;
  /** 표식(아바타) 단추가 직접 대화를 열 때도 「활성 사령관을 다시 골랐다」를 알린다 — 이름 쪽 활성화는 `onOpenInbox` 가 알린다. */
  readonly onReselect?: () => void;
  /** 표식(아바타) 단추로 사령관 대화를 열 때(첫 선택·전환 포함) 부른다. */
  readonly onMarkSelect?: () => void;
  readonly showStatusLiveTick: boolean;
  /**
   * 사람에게 넘긴 기준·검토·후속이 이 사령관에 있다 — 접힌 머리라도 아바타에 결정 상태를 남긴다.
   * 펼친 목록의 줄과 같은 묶음 판정이라, 답하기 전까지 열람으로 지워지지 않는다. TF 행에는 쓰지 않는다.
   */
  readonly hasPersonDecision?: boolean;
  readonly liveOverride?: boolean;
  /** TF 행은 TF 화면 열림으로 `is-current` 를 안다 — 사령관 기여(사령관 대화만 응답)는 TF id 에 늘 false 다. */
  readonly selectedOverride?: boolean;
  readonly dragging: boolean;
  readonly dropTarget: boolean;
  readonly dragOffsetY: number;
  /** 머리를 눌렀을 때 — 그 사령관의 대화를 연다. */
  readonly onOpenInbox: (theater: SideBarHead, returnFocus: HTMLElement | null) => void;
  /** 이 머리의 사령관 메뉴를 연다 — 우클릭은 커서 자리(atCursor), 키·길게 누르기는 앵커 아래. */
  readonly onContextMenu: (anchor: DOMRect, returnFocus: HTMLElement | null, atCursor: boolean, focusFirst?: boolean) => void;
  /** 열린 사령관 메뉴가 이 머리를 대상으로 한다 — 활성이 아닌 사령관에서도 열리므로 머리가 대상을 말한다. */
  readonly menuTarget: boolean;
  readonly onPointerDragStart: (event: ReactPointerEvent<HTMLDivElement>, theaterId: string) => void;
  /** 사령관 아바타 자리 대체 — TF 행은 멤버 아바타 묶음을 세운다. 없으면 사령관 아바타다. */
  readonly avatarOverride?: ReactNode;
}

interface TheaterActionsMenuProps {
  readonly sections: SidebarSectionsController;
  readonly theater: SideBarHead;
  readonly anchor: DOMRect;
  /** 앵커가 커서 한 점이다 — 메뉴 윗변을 커서에 두고, 아래가 모자라면 커서 위로 뒤집는다. */
  readonly atCursor?: boolean;
  readonly focusFirst?: boolean;
  readonly onDeleteCommodore?: (() => void) | undefined;
  readonly onAddTheater: () => void;
  readonly onEditSettings: () => void;
  readonly onClose: () => void;
}

/**
 * 지금 떠 있는 콘솔의 목록.
 * 콘솔이 하나뿐이면 예전과 같다 — 꺼져 있거나 시작·종료 중일 때만 캡슐 머리글이 서고, 아니면 목록을 그대로 돌려준다.
 * 콘솔이 둘 이상이면 머리글 없이 목록만 맨 위에 둔다. 그때의 상자는 호버 독을 가둬, 아래 붙은 콘솔 행 위로 올라오지 않게 한다.
 */
function ActiveConsoleSection({ entry, folded, count, sections, compact, headed = false, children }: {
  readonly entry: ConsoleSections["active"];
  readonly folded: boolean;
  readonly count: number;
  readonly sections: ConsoleSections;
  readonly compact: boolean;
  /** 심리스일 때 집이 아닌 활성 콘솔도 제자리에 머리글을 세운다. */
  readonly headed?: boolean;
  readonly children: ReactNode;
}) {
  if (!entry) return <>{children}</>;
  if (sections.ownHead || headed) {
    return <li className="side-console is-active" data-console-id={entry.id}>
      <ConsoleSectionHead entry={entry} folded={folded} count={count} sections={sections} compact={compact} appearance={headed ? "row" : "plate"} />
      {folded ? null : <ol className="side-console-own" aria-label={entry.label}>{children}</ol>}
    </li>;
  }
  return <li className="side-console-own"><ol>{children}</ol></li>;
}

const DRAG_THRESHOLD_PX = 6;
const AUTO_SCROLL_EDGE_PX = 34;
const AUTO_SCROLL_STEP_PX = 18;

export function ObjectiveRecordsSideBar({
  objectiveRecords,
  clampAlias,
  onAddTheater,
  widthCap,
  topStripTrailing,
  bottomAccessory,
}: ObjectiveRecordsSideBarProps) {
  const t = useT();
  useShortcutOverrides();
  const commandBoardOpen = useCommandBoardOpen();
  const commandBoardEnabled = useCommandBoardEnabled();
  const commandBoardCounts = useCommandBoardCounts();
  const commandBoardShortcut = shortcutCommandLabel("console.command-board");
  const rootRef = useRef<HTMLElement | null>(null);
  const listRef = useRef<HTMLOListElement | null>(null);
  const sideBar = useSideBarState();
  // 좁은 창(대화 화면)에서는 아바타만 남은 열로 물러난다 — 사람이 정한 폭은 그대로 기억된다.
  const compact = sideBar.compact;
  const width = compact ? sideBar.compactWidth : widthCap === undefined ? sideBar.width : Math.min(sideBar.width, widthCap);
  const surface = useConversationSurface();
  const expandedCommanders = useCommanderExpanded();
  const sidebarSections = useCommodoreSidebarSections();
  const consoles = useConsoleSections();
  const unified = useUnifiedSidebar();
  const serverStores = useOptionalServerStores();
  const activeServerStore = useOptionalActiveServerStore();
  const [foldedServers, toggleServerFold] = useFoldedServerSections();
  const hasMultiServer = serverStores.length > 1 && activeServerStore !== null;
  const pendingJump = usePendingServerJump(activeServerStore?.id ?? null);
  // 셸이 통합 배치를 건네면 머신 머리글·머신별 섹션 반복 없이 한 벌로 그린다. 브라우저·모바일·옛 셸은 아래 옛 경로 그대로다.
  const unifiedReady = !hasMultiServer && unified.active && unified.layout !== null;
  const sidebarSectionsRef = useRef(sidebarSections);
  const { objectiveRecordRuntime, objectiveRecordsHydrated, pendingSideBarAddTheater, groups, activeObjectiveId } = useConsoleState();
  const [drag, setDrag] = useState<TheaterDragState | null>(null);
  const dragRef = useRef<TheaterDragState | null>(null);
  const orderedTheaterIdsRef = useRef<string[]>([]);
  const contextMenuReturnFocusRef = useRef<HTMLElement | null>(null);
  const [activeContextMenu, setActiveContextMenu] = useState<ActiveContextMenu | null>(null);
  const [browserOpen, setBrowserOpen] = useState(false);
  const [browserCommodoreId, setBrowserCommodoreId] = useState<string | null>(null);
  const [addFailure, setAddFailure] = useState<string | null>(null);
  const [aliasEditingTheaterId, setAliasEditingTheaterId] = useState<string | null>(null);
  const [avatarEditing, setAvatarEditing] = useState<{ readonly theaterId: string; readonly request: number } | null>(null);
  const [aliasError, setAliasError] = useState<string | null>(null);
  const [orderError, setOrderError] = useState<string | null>(null);
  const [pendingOrder, setPendingOrder] = useState<readonly string[] | null>(null);
  const { resizing, snapping, onPointerDown: onResizePointerDown } = useSideBarResize();
  const surfaceOwner = typeof surface?.params.commodoreId === "string" ? surface.params.commodoreId : null;
  const selectedTaskforceId = surface?.surfaceId === TASKFORCE_SURFACE_ID && typeof surface.params.taskforceId === "string" ? surface.params.taskforceId : null;
  const subjectOwner = useConversationSubject()?.commodoreId ?? null;
  const objectiveOwner = objectiveRecords.find((record) => record.id === activeObjectiveId)?.commodoreId ?? null;
  // 활성 Objective 만으로 목록을 매달면, 목록을 누르는 pointerdown 이 그 활성을 푸는 순간 목록이 사라졌다가 되살아난다.
  const owningCommodoreId = surface ? surfaceOwner ?? subjectOwner : subjectOwner ?? objectiveOwner;
  // 사령관을 옮길 때마다(활성 소유자가 바뀔 때마다) 펼침 묶음이 정해진다 — 헤더를 누른 이동뿐 아니라 팔레트·링크 이동도 같다.
  // 그리기 전에 반영해 옮긴 사령관의 목록이 접힌 채 한 프레임 비치지 않게 한다.
  useLayoutEffect(() => {
    if (owningCommodoreId !== null) noteCommanderNavigated(owningCommodoreId, readCommanderKeepExpanded());
  }, [owningCommodoreId]);
  // 몽글 아바타 처음 배정 — 사이드바 한 곳이 사령관·Objective 이 처음 보일 때 묶음째 뽑아 저장한다.
  useAvatarClaims();
  const registry = useFeatureRegistry();

  // 사이드바 행은 사령관과 TF 한 목록이다 — 서버가 내린 전체 순서(order)로 섞어 세운다.
  // 순위에 없는 행(저장 전 새 행)은 뒤에 붙는다. TF 미리보기가 비었으면 원장을 읽어 채운다.
  const commodoreSections = useSidebarCommodores(objectiveRecords, groups, t("sidebar.commodore.fallback"));
  const commodoresLoaded = useCommodoreListLoaded();
  // 다른 콘솔에서 사령관을 눌러 넘어온 화면 — 눌렀던 높이에 그 행을 맞추고 그 사령관의 대화를 연다.
  // 대화 화면은 첫 목록을 칠한 뒤에야 열 수 있으므로, 열릴 때까지 프레임마다 다시 시도한다. 그 사령관이 더는 없으면 도착만 알린다.
  const arrival = consoles.arrival;
  const consoleArrived = useRef(consoles.arrived);
  consoleArrived.current = consoles.arrived;
  // 대화를 열면 목록이 다시 그려진다. 목록을 의존성에 두면 그 갱신이 이 효과를 다시 불러 끝없이 돈다 — 최신 목록은 ref로 읽는다.
  const arrivalSections = useRef(commodoreSections);
  arrivalSections.current = commodoreSections;
  const arrivalRecords = useRef(objectiveRecords);
  arrivalRecords.current = objectiveRecords;
  // 스크롤 목표는 arrival이 지워진 뒤에도 유지한다. 사람 입력이나 3초, 또는 로드 후 300ms 정지가 끝낸다.
  const scrollJob = useRef<{ key: string; top: number; deadline: number; stableSince: number | null; lastHeight: number; stop: boolean } | null>(null);
  const [scrollHoldOn, setScrollHoldOn] = useState(false);
  const arrivalOpened = useRef<string | null>(null);
  const arrivalPanelApplied = useRef<string | null>(null);
  useEffect(() => {
    if (!arrival || !commodoresLoaded) return;
    const known = arrivalSections.current.some((section) => section.commodoreId === arrival.commodore);
    const openKey = `${arrival.commodore}\0${arrival.commander ?? ""}`;
    let frame = 0;
    const deadline = performance.now() + 3_000;
    // open → 펼침 레이아웃이 반영될 프레임 → 그 다음에야 스크롤을 잠근다.
    let phase: "open" | "settle" | "done" = arrivalOpened.current === openKey ? "settle" : "open";
    const place = () => {
      if (arrival.scrollTop !== null) return;
      const list = listRef.current;
      // 통합 배치에서는 행 id가 「콘솔\사령관」 합성키라 사령관 id로는 data-commodore-id로 찾는다.
      const row = known && list ? list.querySelector<HTMLElement>(`.side-bar-theater-section[data-theater-id="${CSS.escape(arrival.commodore)}"], .side-bar-theater-section[data-commodore-id="${CSS.escape(arrival.commodore)}"]`) : null;
      if (!list || !row) return;
      // 옛 셸은 scrollTop 없이 anchorY만 보낸다. 도착한 목록은 맨 위에서 시작하므로, 고른 행이 보이게만 한다.
      (row.querySelector<HTMLElement>(".side-bar-theater-header") ?? row).scrollIntoView({ block: "nearest" });
      const overflow = row.getBoundingClientRect().bottom - list.getBoundingClientRect().bottom;
      if (overflow > 0 && overflow <= 8) list.scrollTop += overflow;
    };
    const attempt = () => {
      const past = performance.now() > deadline;
      // 효과 시작 시점의 known은 목록이 아직 비어 있으면 그대로 굳는다. 매 프레임 다시 읽는다.
      if (arrival.commodore.startsWith("taskforce:")) {
        openTaskforce(arrival.commodore.slice("taskforce:".length));
        place(); consoleArrived.current(); return;
      }
      const knownNow = arrivalSections.current.some((section) => section.commodoreId === arrival.commodore);
      const commanderId = arrival.commander;
      const commanderKnown = commanderId !== null && arrivalRecords.current.some((record) => record.id === commanderId && record.commodoreId === arrival.commodore);
      const commodoreOpen = isCommodoreConversationOpen(arrival.commodore);
      if (phase === "open") {
        // 지휘관이 없으면 그 사령관 대화가 실제로 열릴 때까지 다시 연다. 포트가 아직 없거나 마지막 선택 복원이 덮어써도 한 번에 포기하지 않는다.
        // 3초는 목록에 끝내 없을 때의 탈출구다.
        if (commanderId !== null) {
          if (!(knownNow && commanderKnown) && !past) {
            frame = requestAnimationFrame(attempt);
            return;
          }
          place();
          if (knownNow && commanderKnown && arrivalOpened.current !== openKey) openCommanderConversation(arrival.commodore, commanderId);
          else if (past && knownNow && !commodoreOpen && arrivalOpened.current !== openKey) openCommodoreConversation(arrival.commodore);
        } else if (!knownNow && !past) {
          frame = requestAnimationFrame(attempt);
          return;
        } else if (knownNow && !commodoreOpen) {
          const opened = openCommodoreConversation(arrival.commodore);
          if (!opened && !past) {
            frame = requestAnimationFrame(attempt);
            return;
          }
        }
        if (arrivalOpened.current !== openKey && knownNow && (commanderId === null || commanderKnown || past)) {
          selectBrowserSpaceForCommodore(arrival.commodore);
        }
        arrivalOpened.current = openKey;
        phase = "settle";
        if (!past) {
          frame = requestAnimationFrame(attempt);
          return;
        }
      }
      // 잠그기 전에 마지막 선택 복원이 사령관 행 도착을 덮어썼으면 다시 연다. 지휘관 도착은 이미 그 화면을 연 경로라 여기서 건드리지 않는다.
      if (commanderId === null && knownNow && !isCommodoreConversationOpen(arrival.commodore) && !past) {
        openCommodoreConversation(arrival.commodore);
        frame = requestAnimationFrame(attempt);
        return;
      }
      if (phase === "settle" && !past) {
        phase = "done";
        frame = requestAnimationFrame(attempt);
        return;
      }
      // 스크롤 복원은 아래 효과가 arrival이 지워진 뒤에도 이어 간다. 여기서는 대화와 우측 사이드바만 마무리한다.
      if (arrival.rightPanel && arrivalPanelApplied.current !== openKey) {
        arrivalPanelApplied.current = openKey;
        const current = getRailStoreSnapshot().activePanelId;
        if (!arrival.rightPanel.open) { if (current !== null) closeRailPanel(current); }
        // 옛 Console 이 넘긴 퇴역 사령관 사이드바 탭은 무시한다.
        else if (arrival.rightPanel.tab) {
          const nextTab = commodoreRailTab(arrival.rightPanel.tab);
          if (nextTab !== null) openRailPanel(nextTab);
        }
      }
      consoleArrived.current();
    };
    frame = requestAnimationFrame(() => { attempt(); });
    return () => cancelAnimationFrame(frame);
  }, [arrival, commodoresLoaded]);
  const taskforceExperiment = useTaskforceExperiment();
  const tfStanding = taskforceT(useConsoleLocale());
  const allTaskforces = useTaskforces();
  // 실험이 꺼져 있으면 TF 행을 그리지 않는다 — 순서·소속 저장은 그대로 두어 다시 켜면 돌아온다.
  const tfSummaries = taskforceExperiment.enabled ? allTaskforces : EMPTY_TASKFORCE_SUMMARIES;
  const sidebarOrder = useSidebarOrder();
  useEffect(() => {
    for (const row of tfSummaries) {
      const snapshot = readTaskforce(row.id);
      if (!snapshot.loaded && !snapshot.error && row.preview && (!row.preview.text.trim() || row.preview.speaker.kind === "system" && row.preview.speaker.code !== "created")) void loadTaskforce(row.id);
    }
  }, [tfSummaries]);
  const arrivalScrollKey = arrival && arrival.scrollTop !== null ? `${arrival.commodore}\0${arrival.commander ?? ""}\0${arrival.scrollTop}` : null;
  const rosterStamp = consoles.entries.map((entry) => {
    const roster = consoles.roster(entry.id);
    const nested = roster?.commodores.reduce((sum, commodore) => sum + (commodore.commanders?.length ?? 0), 0) ?? 0;
    return `${entry.id}:${roster?.commodores.length ?? -1}:${nested}`;
  }).join("|");
  const rosterReady = !consoles.entries.some((entry) => !entry.active) || consoles.rosterFrame;
  const applyHeldScroll = () => {
    const job = scrollJob.current;
    const list = listRef.current;
    if (!job || job.stop || !list) return;
    const max = Math.max(0, list.scrollHeight - list.clientHeight);
    const next = Math.min(job.top, max);
    if (list.scrollTop !== next) list.scrollTop = next;
  };
  useLayoutEffect(() => {
    if (arrivalScrollKey !== null && arrival?.scrollTop != null && scrollJob.current?.key !== arrivalScrollKey) {
      scrollJob.current = { key: arrivalScrollKey, top: arrival.scrollTop, deadline: performance.now() + 3_000, stableSince: null, lastHeight: -1, stop: false };
      setScrollHoldOn(true);
    }
    applyHeldScroll();
  }, [arrival, arrivalScrollKey, rosterStamp, commodoreSections, tfSummaries, expandedCommanders]);
  useEffect(() => {
    if (!scrollHoldOn) return;
    let frame = 0;
    const tick = () => {
      const job = scrollJob.current;
      if (!job || job.stop) return;
      const list = listRef.current;
      const now = performance.now();
      if (list) {
        const height = list.scrollHeight;
        const max = Math.max(0, height - list.clientHeight);
        const next = Math.min(job.top, max);
        if (list.scrollTop !== next) list.scrollTop = next;
        const ready = commodoresLoaded && objectiveRecordsHydrated && rosterReady;
        if (!ready) job.stableSince = null;
        else if (job.stableSince === null || height !== job.lastHeight) {
          job.lastHeight = height;
          job.stableSince = now;
        }
        if (now > job.deadline || (ready && job.stableSince !== null && now - job.stableSince >= 300 && height === job.lastHeight)) {
          job.stop = true;
          setScrollHoldOn(false);
          return;
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [scrollHoldOn, commodoresLoaded, objectiveRecordsHydrated, rosterReady]);
  useEffect(() => {
    const list = listRef.current;
    if (!list || !scrollHoldOn) return;
    const stop = () => {
      const job = scrollJob.current;
      if (!job || job.stop) return;
      job.stop = true;
      setScrollHoldOn(false);
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (!["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End", " "].includes(event.key)) return;
      if (event.target instanceof Element && event.target.closest("input, textarea, [contenteditable='true']")) return;
      stop();
    };
    list.addEventListener("wheel", stop, { passive: true });
    list.addEventListener("touchmove", stop, { passive: true });
    window.addEventListener("keydown", onKey);
    return () => {
      list.removeEventListener("wheel", stop);
      list.removeEventListener("touchmove", stop);
      window.removeEventListener("keydown", onKey);
    };
  }, [scrollHoldOn]);
  // 서버별 사이드바 스크롤 기억(`core:scroll-memory`, 메모리 전용) — 서버 전환 뒤에도 보던 자리를 복원한다.
  const activeServer = useOptionalActiveServerStore();
  const sidebarScrollBindingRef = useRef<string | null>(null);
  const pendingSidebarScrollRef = useRef<ScrollSnapshot | null>(null);
  const sidebarReady = commodoresLoaded && objectiveRecordsHydrated && rosterReady && !scrollHoldOn;
  useLayoutEffect(() => {
    const list = listRef.current;
    const bindingId = activeServer ? `${activeServer.id}\0sidebar:wide` : null;
    if (sidebarScrollBindingRef.current !== bindingId) {
      sidebarScrollBindingRef.current = bindingId;
      const saved = activeServer ? getServerScrollMemory(activeServer).read("sidebar:wide") : null;
      pendingSidebarScrollRef.current = saved;
      if (!saved && list && !scrollHoldOn) {
        list.scrollTop = 0;
      }
    }
    const pending = pendingSidebarScrollRef.current;
    if (!pending || !list || !sidebarReady || list.clientHeight === 0) return;
    restoreElementScrollSnapshot(list, pending);
    const maxScroll = Math.max(0, list.scrollHeight - list.clientHeight);
    if (maxScroll >= pending.scrollTop || pending.scrollTop === 0) {
      pendingSidebarScrollRef.current = null;
    }
  }, [activeServer, sidebarReady, scrollHoldOn, commodoreSections.length, tfSummaries.length, expandedCommanders]);
  useEffect(() => {
    const list = listRef.current;
    if (!list || !activeServer || scrollHoldOn) return;
    const memory = getServerScrollMemory(activeServer);
    const cancelPending = () => { pendingSidebarScrollRef.current = null; };
    const onScroll = () => {
      if (pendingSidebarScrollRef.current !== null || list.clientHeight === 0) return;
      if (list.scrollHeight <= list.clientHeight && list.scrollTop === 0) return;
      const captured = captureElementScrollSnapshot(list, 0);
      memory.save("sidebar:wide", { ...captured, following: false });
    };
    list.addEventListener("wheel", cancelPending, { passive: true });
    list.addEventListener("touchmove", cancelPending, { passive: true });
    list.addEventListener("pointerdown", cancelPending, { passive: true });
    list.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      list.removeEventListener("wheel", cancelPending);
      list.removeEventListener("touchmove", cancelPending);
      list.removeEventListener("pointerdown", cancelPending);
      list.removeEventListener("scroll", onScroll);
    };
  }, [activeServer, scrollHoldOn]);
  const faces = useMemo((): readonly SideBarFace[] => {
    const order = pendingOrder ?? sidebarOrder;
    const rank = (id: string) => { const index = order.indexOf(id); return index === -1 ? order.length : index; };
    return [
      ...commodoreSections.map((section): SideBarFace => ({ kind: "commodore", id: section.commodoreId, section })),
      ...tfSummaries.map((row): SideBarFace => ({ kind: "taskforce", id: row.id, row })),
    ].sort((left, right) => rank(left.id) - rank(right.id));
  }, [commodoreSections, tfSummaries, pendingOrder, sidebarOrder]);
  const hasSections = sidebarSections.layout.sections.length > 0;
  const sidebarBuckets = commodoreSidebarBuckets(sidebarSections.layout, faces, (face) => face.id);
  // 접힌 머리에도 남는 결정 대기 — 사람에게 넘긴 기준·검토·후속이 있는 사령관 UUID. 펼친 목록의 줄과 같은
  // 묶음 판정(`clusterHasPersonDecision`)이라, 채팅을 열어 보고 답 없이 떠나도 머리의 아바타 상태가 유지된다.
  const clusterIndex = useClusterIndex();
  const personDecisionOwners = useMemo(() => {
    const owners = new Set<string>();
    for (const cluster of clusterIndex.clusters) {
      if (cluster.commodoreId !== undefined && clusterHasPersonDecision(cluster)) owners.add(cluster.commodoreId);
    }
    return owners;
  }, [clusterIndex]);
  const contextMenuFace: SideBarFace | null = activeContextMenu
    ? faces.find((face) => face.id === activeContextMenu.theaterId) ?? null
    : null;

  // window 이벤트 핸들러에서 commit 시점 최신값을 읽기 위해 매 렌더 ref를 동기화한다.
  useEffect(() => {
    orderedTheaterIdsRef.current = faces.map((face) => face.id);
    sidebarSectionsRef.current = sidebarSections;
  });

  const updateDrag = (next: TheaterDragState | null) => {
    dragRef.current = next;
    setDrag(next);
  };

  // drag 시작(pointerId가 생김)에만 window 리스너 3개를 등록하고, drag 종료 시 정확히 3개 해제한다.
  const dragPointerId = drag?.pointerId ?? null;
  useEffect(() => {
    if (dragPointerId === null) return;

    const onMove = (event: PointerEvent) => {
      if (event.pointerId !== dragPointerId) return;
      const current = dragRef.current;
      if (!current) return;
      if (event.buttons === 0) {
        updateDrag(null);
        return;
      }
      const distance = Math.hypot(event.clientX - current.startX, event.clientY - current.startY);
      if (!current.dragging && distance < DRAG_THRESHOLD_PX) return;
      if (current.dragging) event.preventDefault();
      autoScrollSideBar(event.clientY, listRef.current);
      const dropIndex = theaterDropIndexFromPoint(event.clientY, orderedTheaterIdsRef.current, listRef.current, current.sourceTheaterId);
      const sectionDrop = sidebarSectionsRef.current.layout.sections.length
        ? commodoreSectionDropFromPoint(event.clientX, event.clientY, listRef.current, current.sourceTheaterId) : undefined;
      updateDrag({ ...current, currentY: event.clientY, dragging: true, dropIndex, sectionDrop });
    };

    const onUp = (event: PointerEvent) => {
      if (event.pointerId !== dragPointerId) return;
      const snap = dragRef.current;
      updateDrag(null);
      if (!snap?.dragging) return;
      if (sidebarSectionsRef.current.layout.sections.length) {
        if (snap.sectionDrop) void sidebarSectionsRef.current.run({ op: "move", rowId: snap.sourceTheaterId, ...snap.sectionDrop });
        return;
      }
      const nextTheaterIds = reorderTheaterIds(orderedTheaterIdsRef.current, snap.sourceTheaterId, snap.dropIndex);
      if (nextTheaterIds.join("\0") === orderedTheaterIdsRef.current.join("\0")) return;
      setOrderError(null);
      setPendingOrder(nextTheaterIds);
      void saveCommodoreOrder({ commodoreIds: nextTheaterIds }).then((result) => {
        replaceCommodoreList(result.commodores);
        replaceSidebarOrder(result.order);
        setPendingOrder(null);
      }).catch(() => {
        setPendingOrder(null);
        setOrderError(t("sidebar.commodore.orderFailed"));
      });
    };

    const onCancel = (event: PointerEvent) => {
      if (event.pointerId !== dragPointerId) return;
      updateDrag(null);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);

    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
    };
  }, [dragPointerId]); // eslint-disable-line react-hooks/exhaustive-deps

  const beginTheaterPointerDrag = (event: ReactPointerEvent<HTMLDivElement>, theaterId: string) => {
    if (event.button !== 0) return;
    const orderedTheaterIds = orderedTheaterIdsRef.current;
    if (!orderedTheaterIds.includes(theaterId)) return;
    setActiveContextMenu(null);
    updateDrag({
      sourceTheaterId: theaterId,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      currentY: event.clientY,
      dragging: false,
      dropIndex: orderedTheaterIds.indexOf(theaterId),
    });
  };

  // 사령관 메뉴는 누른 그 사령관을 대상으로 한다(전환하지 않는다). 길게 누르기는 손가락이 아직 머리 위에 있을 때 열리므로,
  // 그 누름이 세워 둔 끌기 대기를 거둔다 — 메뉴가 열린 뒤 손가락이 미끄러져도 사령관이 옮겨지지 않는다.
  const openTheaterMenu = (theaterId: string, anchor: DOMRect, returnFocus: HTMLElement | null, atCursor: boolean, focusFirst = false) => {
    if (dragRef.current && !dragRef.current.dragging) updateDrag(null);
    setActiveContextMenu({ theaterId, anchor, returnFocus, atCursor, focusFirst });
  };

  const openTheaterBrowser = (commodoreId: string) => {
    setActiveContextMenu(null);
    setBrowserCommodoreId(commodoreId);
    setAddFailure(null);
    setBrowserOpen(true);
  };

  const cancelTheaterBrowser = () => {
    setBrowserOpen(false);
    setBrowserCommodoreId(null);
  };

  const confirmTheaterBrowser = (path: string) => {
    const commodoreId = browserCommodoreId;
    setBrowserOpen(false);
    setBrowserCommodoreId(null);
    if (!commodoreId) return;
    void onAddTheater(commodoreId, path).catch((error: unknown) => {
      setAddFailure(error instanceof Error ? error.message : String(error));
    });
  };

  const popup = usePopupLayer();
  const closeActiveContextMenu = useCallback(() => {
    const returnFocus = activeContextMenu?.returnFocus ?? null;
    setActiveContextMenu(null);
    restoreContextMenuFocus(returnFocus, popup?.getPopupDocument() ?? null, popup?.screenDocument ?? document);
  }, [activeContextMenu, popup]);
  contextMenuReturnFocusRef.current = activeContextMenu?.returnFocus ?? null;
  useContextMenuKeyboard({
    open: activeContextMenu !== null,
    menuSelector: '.side-bar-theater-menu[role="menu"]',
    returnFocusRef: contextMenuReturnFocusRef,
    focusFirst: activeContextMenu?.focusFirst,
    onEscape: closeActiveContextMenu,
  });

  // 활성 사령관을 한 번 더 골랐다 — 머리의 이름 쪽이든 아바타(표식) 쪽이든 같은 규칙이다. 펼침 유지가 켜진 대화 중심
  // 화면에서는 그 사령관 대화가 이미 서 있을 때만 목록을 접는다 — 지휘관 대화를 보다가 머리를 누른 것은 사령관 대화로
  // 돌아가는 이동이므로 펼침을 유지한다(접혀 있으면 펼친다). 꺼져 있으면 바뀌지 않는다. 대화 중심 화면이 아니면(모바일)
  // 예전 토글을 둔다.
  const reselectActiveCommodore = (commodoreId: string) => {
    if (registry.theWorld.isActive()) {
      registry.theWorld.focusCommodore(commodoreId);
      return;
    }
    if (commodoreId !== owningCommodoreId) return;
    const keepExpanded = readCommanderKeepExpanded();
    if (keepExpanded && isCommodoreConversationActive() && !isCommodoreConversationOpen(commodoreId)) {
      ensureCommanderExpanded(commodoreId);
      return;
    }
    reselectCommander(commodoreId, keepExpanded);
  };

  // 사령관 머리 — 그 사령관의 대화. 대화를 세울 수 없으면 첫 칸은 기여가 정한다(예: 자율 운영이 켜졌으면 사령관 기록). 아무도
  // 정하지 않으면 사령관 기록 칸이다.
  const openTheaterHeaderInbox = (theater: SideBarHead, returnFocus: HTMLElement | null) => {
    setActiveContextMenu(null);
    closeCommandBoard();
    if (registry.theWorld.isActive()) {
      setZoneCommodore(theater.id);
      selectBrowserSpaceForCommodore(theater.id);
      openCommodoreConversation(theater.id);
      registry.theWorld.focusCommodore(theater.id);
      return;
    }
    reselectActiveCommodore(theater.id);
    setZoneCommodore(theater.id);
    selectBrowserSpaceForCommodore(theater.id);
    if (openCommodoreConversation(theater.id)) return;
    const landing = resolveTheaterInboxLanding(registry.theaterContributions, theater.id);
    if (landing) openTheaterInbox({ theaterId: theater.id, ...landing, returnFocus });
    else openTheaterInbox({ theaterId: theater.id, sectionId: "commodore:commodore", pageId: "log", returnFocus });
  };

  // 통합 배치에서 집 행을 지금 문서(집)에서 여는 일 — 로컬 사령관 머리 열기와 같다.
  const openUnifiedHomeCommodore = (row: { readonly commodoreId: string; readonly name: string }) => {
    openTheaterHeaderInbox({
      id: row.commodoreId,
      label: row.name,
      createdAt: "",
      lastOpenedAt: "",
      activeAdmiralCount: 0,
      commodore: { id: row.commodoreId },
    }, null);
  };

  // "Theater 추가" 요청 소비(팔레트) — 그 사령관의 폴더 브라우저를 연다.
  useEffect(() => {
    const commodoreId = pendingSideBarAddTheater;
    if (!commodoreId) return;
    consumeSideBarAddTheater();
    openTheaterBrowser(commodoreId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingSideBarAddTheater]);

  const startAliasEdit = (theaterId: string) => {
    setActiveContextMenu(null);
    setAvatarEditing(null);
    setAliasEditingTheaterId(theaterId);
  };
  // 「사령관 설정」 — 이름은 F2·이름 더블클릭이 맡고, 메뉴는 우측 패널 머리와 같은 아바타 편집기를 행의 아바타 자리에 연다.
  const startAvatarEdit = (theaterId: string) => {
    setActiveContextMenu(null);
    setAliasEditingTheaterId(null);
    setAvatarEditing((current) => ({ theaterId, request: (current?.request ?? 0) + 1 }));
  };
  const finishAvatarEdit = (theaterId: string) => {
    setAvatarEditing((current) => (current?.theaterId === theaterId ? null : current));
  };
  const finishAliasEdit = (theaterId: string, alias: string | null | undefined) => {
    setAliasEditingTheaterId((current) => (current === theaterId ? null : current));
    if (alias !== undefined) {
      setAliasError(null);
      void setCommodoreAlias(theaterId, alias).then(() => refreshCommodoreList()).catch(() => setAliasError(t("sidebar.commodore.aliasFailed")));
    }
  };
  const aliasEditingFor = (theaterId: string): TheaterAliasEditing & TheaterAvatarEditing => ({
    clampAlias,
    editingAlias: aliasEditingTheaterId === theaterId,
    onStartAliasEdit: startAliasEdit,
    onFinishAliasEdit: finishAliasEdit,
    editingAvatar: avatarEditing?.theaterId === theaterId,
    avatarEditRequest: avatarEditing?.request ?? 0,
    onFinishAvatarEdit: finishAvatarEdit,
  });

  // 통합 행의 서 있는 콘솔 동작 — 항목과 조건은 비통합 분기의 TheaterActionsMenu와 같고, 로컬 섹션 옮기기만
  // 통합 이동·새 섹션(행 ⋯ 메뉴 앞부분)으로 갈음한다. 다른 머신 행에는 주지 않는다.
  const standingTheaterFor = (row: UnifiedSidebarRow): SideBarHead => {
    const face = faces.find((item) => item.kind === "commodore" && item.section.commodoreId === row.commodoreId);
    const section = face?.kind === "commodore" ? face.section : null;
    return {
      id: row.commodoreId,
      label: section?.alias ?? section?.label ?? row.name,
      createdAt: "",
      lastOpenedAt: "",
      activeAdmiralCount: 0,
      commodore: { id: row.commodoreId, ...(section?.alias ? { alias: section.alias } : {}) },
    };
  };
  const standingMenu: UnifiedStandingMenu = {
    renderHeader: (row, frame) => {
      const taskforce = row.commodoreId.startsWith("taskforce:") ? tfSummaries.find((item) => `taskforce:${item.id}` === row.commodoreId) : null;
      if (taskforce) return <TheaterSectionHeader theater={{ id: taskforce.id, label: taskforce.name, createdAt: "", lastOpenedAt: "", activeAdmiralCount: 0 }}
        active={!commandBoardOpen && taskforce.id === selectedTaskforceId} lastResponse={taskforce.preview?.text || taskforce.topic} dock={false}
        editingAlias={false} clampAlias={clampAlias} onStartAliasEdit={() => {}} onFinishAliasEdit={() => {}}
        showStatusLiveTick={false} liveOverride={taskforce.judging.length > 0} selectedOverride={!commandBoardOpen && taskforce.id === selectedTaskforceId}
        dragging={frame.dragging} dropTarget={frame.dropTarget} dragOffsetY={frame.dragOffsetY}
        accessory={frame.accessory} onOpenInbox={() => { if (registry.theWorld.isActive()) registry.theWorld.close(); openTaskforce(taskforce.id); }} onContextMenu={frame.onMenu} menuTarget={frame.menuTarget} onPointerDragStart={frame.onPointerDragStart}
        avatarOverride={<span className="side-bar-theater-anchor is-avatar" aria-hidden="true"><TaskforceStack members={taskforce.members} judging={taskforce.judging} /></span>} />;
      const theater = standingTheaterFor(row);
      return <TheaterSectionHeader theater={theater} active={!commandBoardOpen && theater.id === owningCommodoreId} selectedOverride={!commandBoardOpen && theater.id === owningCommodoreId}
        lastResponse={commodoreSections.find((section) => section.commodoreId === theater.id)?.lastResponse?.text}
        dock={!compact} onReselect={() => reselectActiveCommodore(theater.id)} onMarkSelect={() => selectBrowserSpaceForCommodore(theater.id)} {...aliasEditingFor(theater.id)}
        showStatusLiveTick={countAwaitingObjectiveRecords(objectiveRecords.filter((record) => record.commodoreId === theater.id), objectiveRecordRuntime) > 0}
        hasPersonDecision={personDecisionOwners.has(theater.id)} dragging={frame.dragging} dropTarget={frame.dropTarget}
        accessory={frame.accessory} dragOffsetY={frame.dragOffsetY} onOpenInbox={openTheaterHeaderInbox} onContextMenu={frame.onMenu}
        menuTarget={frame.menuTarget} onPointerDragStart={frame.onPointerDragStart} />;
    },
    renderCommanders: (row) => {
      if (row.commodoreId.startsWith("taskforce:")) return null;
      const expanded = expandedCommanders.has(row.commodoreId);
      const selected = commandBoardOpen ? null : typeof surface?.params.objectiveId === "string" && surface.params.commodoreId === row.commodoreId
        ? surface.params.objectiveId : objectiveOwner === row.commodoreId ? activeObjectiveId : null;
      return expanded ? <div className="side-bar-commander-list" data-keep-objective-active="">
        <SidebarCommanderList commodoreId={row.commodoreId} selectedId={selected} />
      </div> : null;
    },
    renderItems: (row, onClose, opener) => {
      if (row.commodoreId.startsWith("taskforce:")) return <button type="button" role="menuitem" className="theater-menu-item theater-menu-forget" onClick={() => { onClose(); requestTaskforceDelete(row.commodoreId.slice("taskforce:".length)); }}>
        <span className="theater-menu-check" aria-hidden="true"><TrashIcon /></span><span className="theater-menu-label">{tfStanding("taskforce.delete")}</span>
      </button>;
      const theater = standingTheaterFor(row);
      return <>
        <div className="theater-menu-divider" aria-hidden="true" />
        <button type="button" role="menuitem" className="theater-menu-item theater-menu-settings" onClick={() => { onClose(); startAvatarEdit(row.commodoreId); }}>
          <span className="theater-menu-check" aria-hidden="true"><PencilIcon /></span>
          <span className="theater-menu-label">{t("sidebar.commodore.settings")}</span>
        </button>
        <div className="theater-menu-divider" aria-hidden="true" />
        {taskforceExperiment.enabled ? <button type="button" role="menuitem" className="theater-menu-item" onClick={() => { onClose(); requestTaskforceCreate(row.commodoreId); }}>
          <span className="theater-menu-check" aria-hidden="true"><TaskforceIcon /></span>
          <span className="theater-menu-label">{tfStanding("taskforce.fromCommodore")}</span>
        </button> : null}
        <button type="button" role="menuitem" className="theater-menu-item" onClick={() => { onClose(); openTheaterBrowser(row.commodoreId); }}>
          <span className="theater-menu-check" aria-hidden="true"><FolderIcon /></span>
          <span className="theater-menu-label">{t("sidebar.commodore.addTheater")}</span>
        </button>
        <TheaterContributionMenuItems theater={theater} onClose={onClose} />
        <div className="theater-menu-divider" aria-hidden="true" />
        <button type="button" role="menuitem" className="theater-menu-item theater-menu-forget" onClick={() => { onClose(); requestCommodoreDelete(row.commodoreId, opener); }}>
          <span className="theater-menu-check" aria-hidden="true"><TrashIcon /></span>
          <span className="theater-menu-label">{t("sidebar.commodore.delete")}</span>
        </button>
      </>;
    },
  };

  // 비활성 서버의 사령관·지휘관 클릭으로 전환 도착한 경우, 대상 서버 목록이 수화되는 즉시 그 대화로 이동한다.
  useEffect(() => {
    if (!pendingJump || !activeServerStore || pendingJump.serverId !== activeServerStore.id) return;
    if (!commodoresLoaded) return;
    if (pendingJump.commanderId !== null && !objectiveRecordsHydrated) return;
    const consumed = consumePendingServerJump(activeServerStore.id);
    if (!consumed) return;
    if (registry.theWorld.isActive()) registry.theWorld.close();
    if (commandBoardOpen) closeCommandBoard();
    if (consumed.commanderId !== null) {
      const targetRecord = objectiveRecords.find((record) => record.id === consumed.commanderId);
      if (targetRecord) {
        focusObjective(targetRecord.id);
        return;
      }
    }
    const targetCommodore = commodoreSections.find((item) => item.commodoreId === consumed.commodoreId);
    if (targetCommodore) {
      openCommodoreConversation(targetCommodore.commodoreId);
    }
  }, [activeServerStore, commandBoardOpen, commodoreSections, commodoresLoaded, objectiveRecords, objectiveRecordsHydrated, pendingJump, registry.theWorld]);

  // 심리스 셸은 entries 순서 그대로 그리고, 지금 콘솔의 목록만 그 자리에 둔다. 옛 셸은 지금 콘솔을 맨 위에 둔다.
  // 집 콘솔의 머리글은 사령관 묶음이 대신한다. 집이 아닌 활성 콘솔만 자기 이름 머리글을 제자리에 세운다.
  const seamOrder = consoles.seamless && consoles.sectioned && consoles.active !== null;
  const activeIndex = consoles.entries.findIndex((entry) => entry.active);
  const ownHeaded = seamOrder && consoles.active !== null && !consoles.active.home;
  const ownFoldable = !compact && consoles.active !== null && ((consoles.ownHead && !ownHeaded) || ownHeaded);
  const ownConsoleFolded = consoles.active !== null && ownFoldable && consoles.folded(consoles.active.id);
  const rosterSection = (entry: (typeof consoles.entries)[number]) => <ConsoleRosterSection key={entry.id} entry={entry} sections={consoles} list={() => listRef.current} compact={compact} />;
  const otherConsoles = consoles.sectioned ? consoles.entries.filter((entry) => !entry.active).map(rosterSection) : null;
  const beforeConsoles = seamOrder ? consoles.entries.slice(0, Math.max(0, activeIndex)).map(rosterSection) : null;
  const afterConsoles = seamOrder ? consoles.entries.slice(activeIndex + 1).map(rosterSection) : otherConsoles;

  return (
    <aside
      className={`objective-records-side-bar${compact ? " is-compact" : ""}${consoles.sectioned || hasMultiServer ? " has-consoles" : ""}`}
      ref={rootRef}
      data-resizing={resizing ? "true" : undefined}
      data-snapping={snapping ? "true" : undefined}
      style={{ "--side-bar-width": `${width}px` } as CSSProperties}
    >
      <div className="side-bar-top-strip is-compact">
        <span className="side-bar-top-strip-spacer" aria-hidden="true" />
        {topStripTrailing}
      </div>

      <div className={`side-bar-nav-wrap${compact ? " is-compact" : ""}`}>
        <ApprovalSidebarEntry compact={compact} />
        {commandBoardEnabled ? (compact ? (
          <button
            type="button"
            className={`side-bar-command-board-compact${commandBoardOpen ? " is-active" : ""}`}
            aria-pressed={commandBoardOpen}
            aria-label={t("commandBoard.sidebarTooltip", { fresh: commandBoardCounts.fresh, review: commandBoardCounts.review, shortcut: commandBoardShortcut })}
            title={t("commandBoard.sidebarTooltip", { fresh: commandBoardCounts.fresh, review: commandBoardCounts.review, shortcut: commandBoardShortcut })}
            onClick={() => {
              if (registry.theWorld.isActive()) {
                registry.theWorld.close();
                openCommandBoard();
                return;
              }
              toggleCommandBoard();
            }}
          >
            <CommandBoardGlyph size={16} />
            {commandBoardCounts.review > 0 || commandBoardCounts.overdue > 0 ? <span className="side-bar-command-board-dot" aria-hidden="true" /> : null}
          </button>
        ) : (
          <button
            type="button"
            className={`side-bar-command-board-row${commandBoardOpen ? " is-active" : ""}`}
            aria-pressed={commandBoardOpen}
            title={t("commandBoard.sidebarTooltip", { fresh: commandBoardCounts.fresh, review: commandBoardCounts.review, shortcut: commandBoardShortcut })}
            onClick={() => {
              if (registry.theWorld.isActive()) {
                registry.theWorld.close();
                openCommandBoard();
                return;
              }
              toggleCommandBoard();
            }}
          >
            <span className="side-bar-command-board-icon" aria-hidden="true"><CommandBoardGlyph size={14} /></span>
            <span className="side-bar-command-board-label">{t("commandBoard.title")}</span>
            {commandBoardCounts.overdue > 0 ? <span className="side-bar-command-board-overdue" aria-hidden="true" /> : null}
          </button>
        )) : null}
        {registry.sidebarTopEntries.map((entry) => {
          const Render = entry.render;
          return (
            <FeatureErrorBoundary key={entry.id} fallback={null}>
              <Render compact={compact} />
            </FeatureErrorBoundary>
          );
        })}
      </div>

      <div className="side-bar-wide">
      {addFailure ? <p className="side-bar-theater-error" role="alert">{addFailure}</p> : null}
      {aliasError ? <p className="side-bar-theater-error" role="alert">{aliasError}</p> : null}
      {orderError ? <p className="side-bar-theater-error" role="alert">{orderError}</p> : null}
      {sidebarSections.error ? <p className="side-bar-theater-error" role="alert">{t("sidebar.commodoreSection.error")}</p> : null}
      <ol className="objective-records-side-bar-chips" ref={listRef} aria-label={t("sidebar.list.aria")} data-scroll-hold={scrollHoldOn ? "1" : undefined}>
        {hasMultiServer && activeServerStore ? (
          <>
            {serverStores.map((serverStore) => {
              if (serverStore.id !== activeServerStore.id) {
                return (
                  <InactiveServerSidebarSection
                    key={serverStore.id}
                    store={serverStore}
                    folded={foldedServers.has(serverStore.id)}
                    onToggleFold={() => toggleServerFold(serverStore.id)}
                    compact={compact}
                  />
                );
              }
              return (
                <ActiveServerSidebarSection
                  key={serverStore.id}
                  store={serverStore}
                  folded={foldedServers.has(serverStore.id)}
                  onToggleFold={() => toggleServerFold(serverStore.id)}
                  count={faces.length}
                  compact={compact}
                >
                  {sidebarBuckets.map((bucket) => {
                    const rows = bucket.rows.map((face) => {
                      const theaterIndex = faces.indexOf(face);
                      const isTheaterDragging = drag?.sourceTheaterId === face.id && drag.dragging;
                      const theaterDragOffsetY = isTheaterDragging ? drag.currentY - drag.startY : 0;
                      const theaterDropBefore = hasSections ? drag?.sectionDrop?.targetId === face.id && !drag.sectionDrop.after
                        : drag !== null && drag.dragging && drag.sourceTheaterId !== face.id && drag.dropIndex === theaterIndex;
                      const theaterDropAfter = hasSections ? drag?.sectionDrop?.targetId === face.id && drag.sectionDrop.after === true
                        : drag !== null && drag.dragging && drag.sourceTheaterId !== face.id && theaterIndex === faces.length - 1 && drag.dropIndex === faces.length;
                      if (face.kind === "taskforce") {
                        const selected = !commandBoardOpen && face.id === selectedTaskforceId;
                        return (
                          <TaskforceFaceRow
                            key={face.id}
                            face={face}
                            selected={selected}
                            dragging={isTheaterDragging}
                            dragOffsetY={theaterDragOffsetY}
                            dropBefore={theaterDropBefore}
                            dropAfter={theaterDropAfter}
                            menuTarget={activeContextMenu?.theaterId === face.id}
                            clampAlias={clampAlias}
                            onOpen={() => { if (registry.theWorld.isActive()) registry.theWorld.close(); openTaskforce(face.id); }}
                            onMenu={(anchor, returnFocus, atCursor, focusFirst) => openTheaterMenu(face.id, anchor, returnFocus, atCursor, focusFirst)}
                            onPointerDragStart={beginTheaterPointerDrag}
                          />
                        );
                      }
                      const theater: SideBarHead = {
                        id: face.section.commodoreId,
                        label: face.section.alias ?? face.section.label,
                        createdAt: "",
                        lastOpenedAt: "",
                        activeAdmiralCount: 0,
                        commodore: { id: face.section.commodoreId, ...(face.section.alias ? { alias: face.section.alias } : {}) },
                      };
                      const commanderRecords = objectiveRecords.filter((objectiveRecord) => objectiveRecord.commodoreId === theater.id);
                      const waitingCount = countAwaitingObjectiveRecords(commanderRecords, objectiveRecordRuntime);
                      const sectionExpanded = !compact && expandedCommanders.has(theater.id);
                      const selectedCommanderId = commandBoardOpen ? null : (
                        typeof surface?.params.objectiveId === "string" && surface.params.commodoreId === theater.id
                          ? surface.params.objectiveId
                          : objectiveOwner === theater.id ? activeObjectiveId : null);
                      return (
                        <li
                          key={theater.id}
                          className={[
                            "side-bar-theater-section",
                            !commandBoardOpen && theater.id === owningCommodoreId ? "side-bar-theater-section--active" : "",
                            theaterDropBefore ? "side-bar-theater-section--drop-before" : "",
                            theaterDropAfter ? "side-bar-theater-section--drop-after" : "",
                          ].filter(Boolean).join(" ")}
                          data-theater-id={theater.id}
                        >
                          <TheaterSectionHeader
                            theater={theater}
                            active={!commandBoardOpen && theater.id === owningCommodoreId}
                            selectedOverride={commandBoardOpen ? false : undefined}
                            lastResponse={commodoreSections.find((section) => section.commodoreId === theater.id)?.lastResponse?.text}
                            dock={!compact}
                            onReselect={() => reselectActiveCommodore(theater.id)}
                            onMarkSelect={() => selectBrowserSpaceForCommodore(theater.id)}
                            {...aliasEditingFor(theater.id)}
                            showStatusLiveTick={waitingCount > 0}
                            hasPersonDecision={personDecisionOwners.has(theater.id)}
                            dragging={isTheaterDragging}
                            dropTarget={theaterDropBefore}
                            dragOffsetY={theaterDragOffsetY}
                            onOpenInbox={openTheaterHeaderInbox}
                            onContextMenu={(anchor, returnFocus, atCursor, focusFirst) => openTheaterMenu(theater.id, anchor, returnFocus, atCursor, focusFirst)}
                            menuTarget={activeContextMenu?.theaterId === theater.id}
                            onPointerDragStart={beginTheaterPointerDrag}
                          />
                          {(!compact && sectionExpanded) ? (
                            <div className="side-bar-commander-list" data-keep-objective-active="">
                              <SidebarCommanderList
                                commodoreId={theater.id}
                                selectedId={selectedCommanderId}
                              />
                            </div>
                          ) : null}
                        </li>
                      );
                    });
                    return bucket.id === undefined ? rows : (
                      <CommodoreSidebarSection
                        key={bucket.id ?? "none"}
                        id={bucket.id}
                        controller={sidebarSections}
                        count={bucket.rows.length}
                        dropTarget={!!drag?.dragging && !!drag.sectionDrop && !drag.sectionDrop.targetId && drag.sectionDrop.sectionId === bucket.id}
                      >
                        {rows}
                      </CommodoreSidebarSection>
                    );
                  })}
                  {faces.length === 0 && commodoresLoaded ? <SideBarStarter compact={compact} /> : null}
                </ActiveServerSidebarSection>
              );
            })}
            <SidebarAddServerRow compact={compact} />
          </>
        ) : unifiedReady ? <>
          <UnifiedSidebarList consoles={consoles} list={() => listRef.current} unified={unified}
            standingCommodores={faces.map((face): SidebarCommodore => face.kind === "commodore" ? face.section : { commodoreId: `taskforce:${face.id}`, label: face.row.name, theaters: [] })}
            owningCommodoreId={selectedTaskforceId ? `taskforce:${selectedTaskforceId}` : owningCommodoreId} onOpenHomeCommodore={openUnifiedHomeCommodore} standingMenu={standingMenu} />
          {unified.rows.length === 0 && commodoresLoaded ? <SideBarStarter compact={compact} /> : null}
        </> : <>
        {beforeConsoles}
        <ActiveConsoleSection entry={consoles.sectioned ? consoles.active : null} folded={ownConsoleFolded} count={faces.length} sections={consoles} compact={compact} headed={ownHeaded}>
        {ownConsoleFolded ? null : <>
        {sidebarBuckets.map((bucket) => {
          const rows = bucket.rows.map((face) => {
          const theaterIndex = faces.indexOf(face);
          const isTheaterDragging = drag?.sourceTheaterId === face.id && drag.dragging;
          const theaterDragOffsetY = isTheaterDragging ? drag.currentY - drag.startY : 0;
          const theaterDropBefore = hasSections ? drag?.sectionDrop?.targetId === face.id && !drag.sectionDrop.after
            : drag !== null && drag.dragging && drag.sourceTheaterId !== face.id && drag.dropIndex === theaterIndex;
          const theaterDropAfter = hasSections ? drag?.sectionDrop?.targetId === face.id && drag.sectionDrop.after === true
            : drag !== null && drag.dragging && drag.sourceTheaterId !== face.id && theaterIndex === faces.length - 1 && drag.dropIndex === faces.length;
          // TF 행은 사령관 행과 같은 카드·드래그·섹션 소속을 쓰고, 내용만 TF 것(멤버 묶음·이름·미리보기·판단 중)을 세운다.
          if (face.kind === "taskforce") {
            const selected = !commandBoardOpen && face.id === selectedTaskforceId;
            return (
              <TaskforceFaceRow
                key={face.id}
                face={face}
                selected={selected}
                dragging={isTheaterDragging}
                dragOffsetY={theaterDragOffsetY}
                dropBefore={theaterDropBefore}
                dropAfter={theaterDropAfter}
                menuTarget={activeContextMenu?.theaterId === face.id}
                clampAlias={clampAlias}
                onOpen={() => { if (registry.theWorld.isActive()) registry.theWorld.close(); openTaskforce(face.id); }}
                onMenu={(anchor, returnFocus, atCursor, focusFirst) => openTheaterMenu(face.id, anchor, returnFocus, atCursor, focusFirst)}
                onPointerDragStart={beginTheaterPointerDrag}
              />
            );
          }
          const theater: SideBarHead = {
            id: face.section.commodoreId,
            label: face.section.alias ?? face.section.label,
            createdAt: "",
            lastOpenedAt: "",
            activeAdmiralCount: 0,
            commodore: { id: face.section.commodoreId, ...(face.section.alias ? { alias: face.section.alias } : {}) },
          };
          const commanderRecords = objectiveRecords.filter((objectiveRecord) => objectiveRecord.commodoreId === theater.id);
          const waitingCount = countAwaitingObjectiveRecords(commanderRecords, objectiveRecordRuntime);
          // 사령관 섹션의 지휘관 목록 펼침 — 펼침 묶음은 사령관을 옮길 때 정해진다. 접힌 섹션은 마운트하지 않는다.
          // 아바타만 서는 좁은 열에는 목록을 두지 않는다 — 창을 넓히면 저장된 펼침대로 돌아온다.
          const sectionExpanded = !compact && expandedCommanders.has(theater.id);
          // 가운데 채팅이 가리키는 지휘관 — 왼쪽 목록이 이 선택을 말한다.
          const selectedCommanderId = commandBoardOpen ? null : (
            typeof surface?.params.objectiveId === "string" && surface.params.commodoreId === theater.id
              ? surface.params.objectiveId
              : objectiveOwner === theater.id ? activeObjectiveId : null);
          return (
            <li
              key={theater.id}
              className={[
                "side-bar-theater-section",
                !commandBoardOpen && theater.id === owningCommodoreId ? "side-bar-theater-section--active" : "",
                theaterDropBefore ? "side-bar-theater-section--drop-before" : "",
                theaterDropAfter ? "side-bar-theater-section--drop-after" : "",
              ].filter(Boolean).join(" ")}
              data-theater-id={theater.id}
            >
              <TheaterSectionHeader
                theater={theater}
                active={!commandBoardOpen && theater.id === owningCommodoreId}
                selectedOverride={commandBoardOpen ? false : undefined}
                lastResponse={commodoreSections.find((section) => section.commodoreId === theater.id)?.lastResponse?.text}
                // ⋯ 호버 독은 사령관 행에 달되, 아바타만 서는 좁은 열에는 두지 않는다.
                dock={!compact}
                onReselect={() => reselectActiveCommodore(theater.id)}
                onMarkSelect={() => selectBrowserSpaceForCommodore(theater.id)}
                {...aliasEditingFor(theater.id)}
                showStatusLiveTick={waitingCount > 0}
                hasPersonDecision={personDecisionOwners.has(theater.id)}
                dragging={isTheaterDragging}
                dropTarget={theaterDropBefore}
                dragOffsetY={theaterDragOffsetY}
                onOpenInbox={openTheaterHeaderInbox}
                onContextMenu={(anchor, returnFocus, atCursor, focusFirst) => openTheaterMenu(theater.id, anchor, returnFocus, atCursor, focusFirst)}
                menuTarget={activeContextMenu?.theaterId === theater.id}
                onPointerDragStart={beginTheaterPointerDrag}
              />
              {(!compact && (sectionExpanded || (consoles.seamless && consoles.sectioned))) ? (
                <div className="side-bar-commander-list" data-keep-objective-active="">
                  <SidebarCommanderList
                    commodoreId={theater.id}
                    selectedId={selectedCommanderId}
                  />
                </div>
              ) : null}
            </li>
          );
          });
          // 지금 콘솔이 집이든 원격이든 사용자 섹션 머리글을 그 자리에 둔다. 섹션이 없으면 평평한 행이다.
          return bucket.id === undefined ? rows : <CommodoreSidebarSection key={bucket.id ?? "none"} id={bucket.id} controller={sidebarSections} count={bucket.rows.length}
            dropTarget={!!drag?.dragging && !!drag.sectionDrop && !drag.sectionDrop.targetId && drag.sectionDrop.sectionId === bucket.id}>{rows}</CommodoreSidebarSection>;
        })}
        {faces.length === 0 && commodoresLoaded ? <SideBarStarter compact={compact} /> : null}
        </>}
        </ActiveConsoleSection>
        {afterConsoles}
        </>}
      </ol>
      </div>

      {bottomAccessory}
      <SideBarResizeHandle onPointerDown={onResizePointerDown} />

      {activeContextMenu && contextMenuFace?.kind === "commodore" ? (
        <TheaterActionsMenu
          sections={sidebarSections}
          theater={{
            id: contextMenuFace.section.commodoreId,
            label: contextMenuFace.section.alias ?? contextMenuFace.section.label,
            createdAt: "",
            lastOpenedAt: "",
            activeAdmiralCount: 0,
            commodore: { id: contextMenuFace.section.commodoreId, ...(contextMenuFace.section.alias ? { alias: contextMenuFace.section.alias } : {}) },
          }}
          anchor={activeContextMenu.anchor}
          atCursor={activeContextMenu.atCursor === true}
          onDeleteCommodore={() => {
            const id = contextMenuFace.section.commodoreId;
            const opener = document.querySelector<HTMLElement>(`[data-theater-id="${CSS.escape(id)}"] .side-bar-theater-activate`);
            setActiveContextMenu(null);
            requestCommodoreDelete(id, opener);
          }}
          onAddTheater={() => openTheaterBrowser(contextMenuFace.section.commodoreId)}
          onEditSettings={() => startAvatarEdit(contextMenuFace.section.commodoreId)}
          onClose={closeActiveContextMenu}
        />
      ) : null}
      {activeContextMenu && contextMenuFace?.kind === "taskforce" ? (
        <TaskforceRowMenu
          id={contextMenuFace.id}
          anchor={activeContextMenu.anchor}
          focusFirst={activeContextMenu.focusFirst}
          returnFocus={activeContextMenu.returnFocus ?? null}
          onClose={closeActiveContextMenu}
        />
      ) : null}
      <DirectoryBrowserModal open={browserOpen} onCancel={cancelTheaterBrowser} onConfirm={confirmTheaterBrowser} />
    </aside>
  );
}

/** 그 사령관에서 사람의 답을 기다리는 Objective 수 — 사령관 카드 요약과 대기 틱은 미확인 도착을 세지 않는다. */
function countAwaitingObjectiveRecords(
  objectiveRecords: readonly ObjectiveRecord[],
  objectiveRecordRuntime: Readonly<Record<string, ObjectiveRuntimeState>>,
): number {
  return objectiveRecords.filter((objectiveRecord) =>
    resolveObjectiveActivity(objectiveRecord, objectiveRecordRuntime) === "awaiting").length;
}

/** TF 행 — 사령관 행과 같은 카드·드래그·섹션 소속을 쓰고, 내용만 TF 것(멤버 묶음·이름·미리보기·판단 중)을 세운다. 통합 배치에서도 지금 문서의 TF는 이 자리 그대로 둔다. */
function TaskforceFaceRow({ face, selected, dragging, dragOffsetY, dropBefore, dropAfter, menuTarget, clampAlias, onOpen, onMenu, onPointerDragStart }: {
  readonly face: Extract<SideBarFace, { kind: "taskforce" }>;
  readonly selected: boolean;
  readonly dragging: boolean;
  readonly dragOffsetY: number;
  readonly dropBefore: boolean;
  readonly dropAfter: boolean;
  readonly menuTarget: boolean;
  readonly clampAlias: ObjectiveRecordsSideBarProps["clampAlias"];
  readonly onOpen: () => void;
  readonly onMenu: (anchor: DOMRect, returnFocus: HTMLElement | null, atCursor: boolean, focusFirst?: boolean) => void;
  readonly onPointerDragStart: (event: ReactPointerEvent<HTMLDivElement>, theaterId: string) => void;
}) {
  return (
    <li
      key={face.id}
      className={[
        "side-bar-theater-section",
        selected ? "side-bar-theater-section--active" : "",
        dropBefore ? "side-bar-theater-section--drop-before" : "",
        dropAfter ? "side-bar-theater-section--drop-after" : "",
      ].filter(Boolean).join(" ")}
      data-theater-id={face.id}
    >
      <TheaterSectionHeader
        theater={{ id: face.id, label: face.row.name, createdAt: "", lastOpenedAt: "", activeAdmiralCount: 0 }}
        active={selected}
        lastResponse={face.row.preview?.text || face.row.topic}
        dock={false}
        editingAlias={false}
        clampAlias={clampAlias}
        onStartAliasEdit={() => {}}
        onFinishAliasEdit={() => {}}
        showStatusLiveTick={false}
        liveOverride={face.row.judging.length > 0}
        selectedOverride={selected}
        dragging={dragging}
        dropTarget={dropBefore}
        dragOffsetY={dragOffsetY}
        onOpenInbox={onOpen}
        onContextMenu={onMenu}
        menuTarget={menuTarget}
        onPointerDragStart={onPointerDragStart}
        avatarOverride={
          <span className="side-bar-theater-anchor is-avatar" aria-hidden="true">
            <TaskforceStack members={face.row.members} judging={face.row.judging} />
          </span>
        }
      />
    </li>
  );
}

/** 사령관이 없는 사이드바는 목록이 아니라 시작 화면이다 — 유령 행 하나로 빈 높이를 남기지 않고,
    첫 행동(사령관 만들기)을 이 자리에서 바로 연다. 취역 가이드는 한 번 닫히면 사라지므로 되돌아가는 길도 여기 둔다. */
function SideBarStarter({ compact }: { readonly compact: boolean }) {
  const t = useT();
  const searchShortcut = useSearchShortcutLabel();
  const server = useManagedServer(useOptionalActiveServerStore());
  if (!server.canCreate) return <li className="side-console-note">{t(server.statusLabel)}</li>;
  return (
    <li className="side-bar-starter" data-testid="side-bar-starter">
      {!compact ? <>
        <span className="side-bar-starter-eyebrow">{t("sidebar.starter.eyebrow")}</span>
        <h2 className="side-bar-starter-title">{t("sidebar.starter.title")}</h2>
        <p className="side-bar-starter-body">{t("sidebar.starter.body")}</p>
      </> : null}
      <button
        type="button"
        className={`side-bar-starter-primary${compact ? " conversation-round" : ""}`}
        aria-label={compact ? t("sidebar.commodore.createTitle") : undefined}
        title={compact ? t("sidebar.commodore.createTitle") : undefined}
        onClick={requestCommodoreCreate}
      >
        {compact ? <PlusIcon /> : t("sidebar.commodore.createTitle")}
      </button>
      {!compact ? <>
        <button type="button" className="side-bar-starter-secondary" onClick={openOnboarding}>
          {t("sidebar.starter.reopenGuide")}
        </button>
        <p className="side-bar-starter-hints">
          <kbd>{searchShortcut}</kbd> {t("sidebar.starter.hintSearch")}
        </p>
      </> : null}
    </li>
  );
}

export function TheaterSectionHeader({
  accessory,
  presentation,
  theater,
  active,
  lastResponse,
  dock,
  onReselect,
  onMarkSelect,
  editingAlias,
  clampAlias,
  showStatusLiveTick,
  hasPersonDecision = false,
  liveOverride,
  selectedOverride,
  dragging,
  dropTarget,
  dragOffsetY,
  onOpenInbox,
  onContextMenu,
  menuTarget,
  onStartAliasEdit,
  onFinishAliasEdit,
  onPointerDragStart,
  avatarOverride,
  editingAvatar = false,
  avatarEditRequest = 0,
  onFinishAvatarEdit,
}: TheaterSectionHeaderProps) {
  const t = useT();
  // 사령관 카드 — 아바타와 이름 아래에 사령관의 마지막 응답만 싣는다.
  const suppressClickRef = useRef(false);
  const activateRef = useRef<HTMLButtonElement | null>(null);
  // 플러그인 표식(자율 운영의 사령관 글리프)이 있으면 이니셜 칩 자리에 선다. 운영자가 일하는 동안 이름에 라이브 물결이 흐른다.
  const contributionId = presentation ? `remote:${theater.id}` : theater.id;
  const contributionSummary = useMemo(() => ({ id: contributionId, label: theater.label }), [contributionId, theater.label]);
  const contributedMark = useTheaterContributionMark(contributionSummary);
  // 자기 아바타를 가진 행(TaskForce)은 사령관 표식을 받지 않는다 — 표식이 TF id를 사령관으로 그리지 않게 한다.
  // 「사령관 설정」 중에는 표식 자리에도 고치는 아바타가 선다 — 미리보기가 보일 자리가 있어야 한다. 표식(사령관 글리프)을
  // 대신할 때는 그 글리프와 같은 크기·진급 모양으로 그려, 고르기 전의 얼굴이 행에서 달라 보이지 않게 한다.
  const mark = presentation ? presentation.mark : avatarOverride || editingAvatar ? null : contributedMark;
  const editingInMarkSlot = editingAvatar && !presentation && !avatarOverride && contributedMark !== null;
  const contributedLive = useTheaterHeaderLive(contributionId);
  const live = presentation?.live ?? liveOverride ?? contributedLive;
  const contributedSelected = useTheaterHeaderSelected(contributionId);
  const selected = selectedOverride ?? contributedSelected;
  // 별칭 편집을 키(Enter·Esc)로 마치면 포커스가 머리로 돌아온다. 다른 곳을 눌러 끝냈으면(blur) 그 자리의 포커스를 빼앗지 않는다.
  const wasEditingRef = useRef(editingAlias);
  const keyFinishRef = useRef(false);
  useEffect(() => {
    if (wasEditingRef.current && !editingAlias && keyFinishRef.current) activateRef.current?.focus({ preventScroll: true });
    if (!editingAlias) keyFinishRef.current = false;
    wasEditingRef.current = editingAlias;
  }, [editingAlias]);
  const displayName = theater.commodore?.alias ?? theater.label;
  const summaryText = lastResponse ?? t("sidebar.commodore.noConversation");
  // 사령관이 자기 세션으로 플릿 브라우저를 쓰는 동안 둘째 줄이 그 도구를 말한다 — 목표 줄이 지휘관의 사용을 말하는 것과 같은 문구·물결이다.
  // 그 사령관의 목표가 쓰는 것은 목표 줄의 몫이고, 자기 아바타를 가진 행(TaskForce)은 사령관이 아니다.
  const localBrowsing = useCommodoreBrowserUse(avatarOverride || presentation ? null : theater.commodore?.id ?? null);
  const browsing = presentation?.browsing ?? localBrowsing;
  // 컴퓨터 조작이 브라우저보다 우선해 말한다 — 목표 줄이 한 줄에 하나만 말하는 것(컴퓨터 → 브라우저)과 같다. 원격 행은 로컬 기계가 아니라 말하지 않는다.
  const computing = useCommodoreComputerUse(avatarOverride || presentation ? null : theater.commodore?.id ?? null);
  const rowTool = computing ? "computer" : browsing ? "browser" : null;
  const headerClassName = [
    "side-bar-theater-header",
    "side-bar-theater-header--split",
    active ? "is-active" : "",
    selected ? "is-current" : "",
    "is-card",
    menuTarget ? "is-menu-target" : "",
    dragging ? "side-bar-theater-header--dragging" : "",
    dropTarget ? "side-bar-theater-header--drop-target" : "",
  ].filter(Boolean).join(" ");
  const headerStyle = dragging ? ({ "--drag-dy": `${Math.round(dragOffsetY)}px` } as CSSProperties) : undefined;

  // Theater 동작(별칭·시스템 프롬프트·플러그인 항목·새 그룹·Theater 잊기)은 머리에서 연다 — 우클릭은 커서 자리에, 키(ContextMenu·
  // Shift+F10)와 터치·펜 길게 누르기는 머리 아래에. 두 배치(기존·대화 중심) 모두 같다. 머리 오른쪽 끝의 ⋯ 호버 독은 이 메뉴가 아니라 정렬·목록 위치·펼침 유지만 연다.
  const longPress = useLongPress<HTMLDivElement>((header) => {
    onContextMenu(header.getBoundingClientRect(), activateRef.current, false);
  });

  const handleContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    // 별칭 입력 안의 우클릭은 입력의 것(붙여넣기 등)이다 — 브라우저 메뉴를 남기고, 사이드바 빈 자리 메뉴로도 번지지 않게 한다.
    if (event.target instanceof Element && event.target.closest(".side-bar-theater-alias-input")) {
      event.stopPropagation();
      return;
    }
    event.preventDefault();
    if (longPress.claimContextMenu(event)) return;
    onContextMenu(new DOMRect(event.clientX, event.clientY, 0, 0), activateRef.current, true);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    // Enter/Space는 버튼의 기본 동작이 onClick으로 흘려보낸다 — 여기서 다시 처리하면 두 번 발화한다.
    if (event.key === "F2" && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      event.preventDefault();
      onStartAliasEdit(theater.id);
      return;
    }
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
    event.preventDefault();
    onContextMenu(event.currentTarget.getBoundingClientRect(), event.currentTarget, false, true);
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    // 표식 안의 단추(자율 운영 끄기)와 별칭 입력·호버 독에서 시작한 포인터는 드래그가 아니다. 활성화 버튼은
    // 행의 본문이므로 배제하지 않는다 — 배제하면 행을 잡아 옮길 수 없다.
    // 길게 누르기도 같은 자리만 받는다 — 단추 위 길게 누르기는 그 단추의 것이다.
    if (event.target instanceof Element && (event.target.closest(".side-bar-theater-mark button") || event.target.closest(".side-bar-theater-alias-input") || event.target.closest(".commodore-dock") || event.target.closest(".unified-machine-chip"))) return;
    longPress.onPointerDown(event);
    onPointerDragStart(event, theater.id);
  };

  const handlePointerUp = () => {
    longPress.onPointerUp();
    if (dragging) suppressClickRef.current = true;
  };

  // 표식 단추는 자기 클릭을 끝까지 처리하고 버블을 멈춘다 — 활성 사령관 재선택은 캡처 단계에서 먼저 알린다.
  const markClickCapture = (event: MouseEvent<HTMLSpanElement>) => {
    if (event.target instanceof Element && event.target.closest("button")) {
      onReselect?.();
      onMarkSelect?.();
    }
  };

  // 이름은 사령관의 대화를 연다.
  const select = () => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    activateRef.current?.focus({ preventScroll: true });
    onOpenInbox(theater, activateRef.current);
  };
  const avatarAnchor = (tick: boolean) => (
    <span className="side-bar-theater-anchor is-avatar" aria-hidden="true">
      {/* 표식이 없을 때의 사령관 머리 — 사람에게 넘긴 항목이 남아 있으면 답하기 전까지 결정 얼굴로 선다(열람으로 지워지지 않는다). */}
      {editingAvatar && onFinishAvatarEdit ? (
        <AnchoredAvatarEditor key={avatarEditRequest} avatarKey={commodoreAvatarKey(theater.id)} role="commodore" state={hasPersonDecision ? "decision" : "idle"}
          size={editingInMarkSlot ? 18 : 32} figure={editingInMarkSlot}
          onReturnFocus={() => activateRef.current?.focus({ preventScroll: true })} onDone={() => onFinishAvatarEdit(theater.id)} />
      ) : <KeyedAvatar avatarKey={commodoreAvatarKey(theater.id)} role="commodore" state={hasPersonDecision ? "decision" : "idle"} size={32} label="" decorative />}
      {/* "여기 대기 중"은 Theater 하나의 사실이므로 정체성 표식이 진다. 전역 축 스위치에
          얹으면 어느 Theater인지가 지워진다. */}
      {tick && showStatusLiveTick ? <span className="side-bar-status-axis-live-tick" aria-hidden="true" /> : null}
    </span>
  );

  return (
    // 행 자체가 role="button"이면서 상태 정렬·새 Objective·액션 버튼을 품고 있어, 활성화
    // 대상이 둘로 갈리는 중첩 인터랙션이었다(버블된 Enter/Space를 손으로 걸러내던 자리가 그
    // 증거다). 활성화를 형제 버튼으로 꺼내면 행은 컨테이너가 되고 키보드 처리는 버튼이 맡는다.
    <div
      className={headerClassName}
      style={headerStyle}
      onContextMenu={handleContextMenu}
      onPointerDown={handlePointerDown}
      onPointerMove={longPress.onPointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={longPress.onPointerCancel}
    >
      {mark !== null ? (
        // 플러그인 표식은 활성화 버튼 밖에 선다 — 표식이 자기 단추(자율 운영 끄기)를 품을 수 있게. 단추가 아닌 자리를 누르면
        // 머리를 누른 것과 같다.
        <span
          className="side-bar-theater-anchor side-bar-theater-mark"
          onClickCapture={markClickCapture}
          onClick={(event) => { if (!(event.target instanceof Element && event.target.closest("button"))) select(); }}
        >
          {mark}
          {showStatusLiveTick ? <span className="side-bar-status-axis-live-tick" aria-hidden="true" /> : null}
        </span>
      ) : null}
      {editingAlias ? (
        <>
          {mark === null ? avatarAnchor(false) : null}
          <span className="side-bar-theater-text">
            <TheaterAliasInput clampAlias={clampAlias} theater={theater} onDone={(alias, viaKey) => { keyFinishRef.current = viaKey; onFinishAliasEdit(theater.id, alias); }} />
            <span className="side-bar-theater-sub">{[theater.label, summaryText].join(" · ")}</span>
          </span>
        </>
      ) : (
        <>
          {/* 전체 hit 단추와 이름·칩은 형제다. 이름 바로 옆의 머신 단추를 중첩 button으로 만들지 않는다. */}
          <button
            ref={activateRef}
            type="button"
            className="side-bar-theater-activate"
            aria-label={displayName}
            aria-haspopup="dialog"
            onClick={select}
            onKeyDown={handleKeyDown}
            aria-current={selected ? "true" : undefined}
            title={`${active ? t("sidebar.theater.openInbox", { theater: displayName }) : t("sidebar.theater.switchTo", { theater: displayName })} · ${t("sidebar.theater.actionsHint")}`}
          />
          {mark === null ? avatarOverride ?? avatarAnchor(true) : null}
          <span className="side-bar-theater-text">
            <span className="unified-row-line">
              <span className={`side-bar-theater-name${live ? " is-live" : ""}`} onClick={select} onDoubleClick={(event) => { event.stopPropagation(); onStartAliasEdit(theater.id); }}>{displayName}</span>
              {accessory}
            </span>
            <span className={`side-bar-theater-swap${rowTool ? " is-tool-using" : ""}`}>
              <span className="side-bar-theater-sub">{summaryText}</span>
              <RowToolUse tool={rowTool} label={rowTool ? t(rowTool === "computer" ? "sidebar.row.use.computer" : "sidebar.row.use.browser") : null} />
            </span>
          </span>
        </>
      )}
      {/* 호버 독 — 머리에 호버하거나 초점이 오면 ⋯ 글리프가 나오고, 거기서 정렬·목록 위치·펼침 유지가 펼쳐진다. 머리를 누르는 활성화와는 따로 논다. */}
      {dock ? presentation?.dock ?? <CommodoreHoverDock name={displayName} /> : null}
    </div>
  );
}

/**
 * 머리 자리의 별칭 입력 — Enter 는 저장, Esc 나 다른 곳을 누르면 취소, 비우고 저장하면 해제다. 바뀐 것이 없으면 저장하지 않는다.
 * IME 조합 중의 Enter·Esc 는 조합의 것이라 편집을 끝내지 않는다.
 */
function TheaterAliasInput({ theater, clampAlias, onDone }: { readonly clampAlias: (value: string) => string; readonly theater: SideBarHead; readonly onDone: (alias: string | null | undefined, viaKey: boolean) => void }) {
  const t = useT();
  const [value, setValue] = useState(theater.commodore?.alias ?? "");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const composingRef = useRef(false);
  const doneRef = useRef(false);
  useLayoutEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
    inputRef.current?.select();
  }, []);
  const finish = (alias: string | null | undefined, viaKey: boolean) => {
    if (doneRef.current) return;
    doneRef.current = true;
    onDone(alias, viaKey);
  };
  const commit = () => {
    const next = clampAlias(value).trim();
    finish(next === (theater.commodore?.alias ?? "") ? undefined : next.length > 0 ? next : null, true);
  };
  return (
    <input
      ref={inputRef}
      className="side-bar-theater-alias-input"
      type="text"
      value={value}
      placeholder={theater.label}
      aria-label={t("sidebar.theater.alias.inputAria", { theater: theater.label })}
      onChange={(event) => setValue(composingRef.current ? event.target.value : clampAlias(event.target.value))}
      onCompositionStart={() => { composingRef.current = true; }}
      onCompositionEnd={(event) => { composingRef.current = false; setValue(clampAlias(event.currentTarget.value)); }}
      onKeyDown={(event) => {
        if (composingRef.current || event.nativeEvent.isComposing) return;
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          finish(undefined, true);
        }
      }}
      onBlur={() => finish(undefined, false)}
    />
  );
}

function TheaterActionsMenu({ sections, theater, anchor, atCursor = false, onDeleteCommodore, onAddTheater, onEditSettings, onClose }: TheaterActionsMenuProps) {
  const t = useT();
  const tf = taskforceT(useConsoleLocale());
  const { enabled: taskforceEnabled } = useTaskforceExperiment();
  const layerId = usePopupLayerId();
  const popup = usePopupLayer();
  const menuRef = useRef<HTMLDivElement | null>(null);
  const anchorElementRef = useRef<Element | null>(null);
  // 사이드바 하단 행에서 anchor.bottom+6 고정 배치가 뷰포트 아래로 밀리면 스크롤로 닫혀
  // Forget/New group에 도달할 수 없다(Codex P2) — 실측 크기로 상단을 클램프한다. 커서 자리 메뉴는 아래가 모자라면
  // 커서 위로 뒤집고, 좁은 창의 오른쪽 끝 우클릭이 메뉴를 창 밖으로 밀지 않게 왼쪽도 클램프한다.
  const [menuPosition, setMenuPosition] = useState(() => ({ left: anchor.left, top: atCursor ? anchor.top : anchor.bottom + 6 }));

  useLayoutEffect(() => {
    const menu = menuRef.current;
    const win = getOwnerWindow(menu) ?? window;
    const area = getConsoleAreaRect(win);
    const origin = getFixedOrigin(menu);
    const rect = menu?.getBoundingClientRect();
    const height = rect?.height ?? 0;
    const width = rect?.width ?? 0;
    const maxTop = area.bottom - height - 8;
    const below = atCursor ? anchor.top : anchor.bottom + 6;
    const winTop = atCursor && below > maxTop ? anchor.top - height : below;
    setMenuPosition({
      left: Math.max(area.left + 8, Math.min(anchor.left, area.right - width - 8)) - origin.x,
      top: Math.max(area.top + 8, Math.min(winTop, maxTop)) - origin.y,
    });
  }, [anchor, atCursor]);

  useEffect(() => {
    // 앵커 자리의 주인은 열린 뒤 한 번만 짚는다 — 오버레이가 덮은 뒤라 오버레이는 건너뛴다.
    anchorElementRef.current = anchorElementAt(anchor, menuRef.current?.parentElement, popup?.screenDocument ?? document);
  }, [anchor, popup]);

  usePopupDismiss({
    open: true,
    layerId,
    surfaceRef: menuRef,
    dismissOnOutsidePointer: true,
    dismissOnEscape: true,
    dismissOnBlur: true,
    dismissOnResize: true,
    dismissOnScroll: (event) => scrollMovesAnchor(event, anchor, anchorElementRef.current, menuRef.current),
    outsidePolicy: "cascade",
    onDismiss: () => onClose(),
  });

  return (
    <PopupPortal open layerId={layerId} mode="modal">
      <div className="group-context-menu-overlay" role="presentation" onPointerDown={(event) => event.stopPropagation()}>
        <div
          ref={menuRef}
          className="theater-menu side-bar-theater-menu"
          role="menu"
          aria-label={t("sidebar.theater.actionsMenuAria", { theater: theater.commodore?.alias ?? theater.label })}
          style={{
            position: "fixed",
            left: menuPosition.left,
            top: menuPosition.top,
          }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <CommodoreSectionMoveMenu rowId={theater.id} controller={sections} onClose={onClose} />
          <div className="theater-menu-divider" aria-hidden="true" />
          {/* 사령관 설정 — 행의 아바타 자리에 아바타 편집기를 연다. 이름은 F2·이름 더블클릭으로 바꾼다. */}
          <button type="button" role="menuitem" className="theater-menu-item theater-menu-settings" onClick={onEditSettings}>
            <span className="theater-menu-check" aria-hidden="true"><PencilIcon /></span>
            <span className="theater-menu-label">{t("sidebar.commodore.settings")}</span>
          </button>
          <div className="theater-menu-divider" aria-hidden="true" />
          {taskforceEnabled ? <button type="button" role="menuitem" className="theater-menu-item" onClick={() => { onClose(); requestTaskforceCreate(theater.id); }}>
            <span className="theater-menu-check" aria-hidden="true"><TaskforceIcon /></span>
            <span className="theater-menu-label">{tf("taskforce.fromCommodore")}</span>
          </button> : null}
          <button type="button" role="menuitem" className="theater-menu-item" onClick={onAddTheater}>
            <span className="theater-menu-check" aria-hidden="true"><FolderIcon /></span>
            <span className="theater-menu-label">{t("sidebar.commodore.addTheater")}</span>
          </button>
          <TheaterContributionMenuItems theater={theater} onClose={onClose} />
          {onDeleteCommodore ? (
            <>
              <div className="theater-menu-divider" aria-hidden="true" />
              <button
                type="button"
                role="menuitem"
                className="theater-menu-item theater-menu-forget"
                onClick={onDeleteCommodore}
              >
                <span className="theater-menu-check" aria-hidden="true"><TrashIcon /></span>
                <span className="theater-menu-label">{t("sidebar.commodore.delete")}</span>
              </button>
            </>
          ) : null}
        </div>
      </div>
    </PopupPortal>
  );
}

function autoScrollSideBar(clientY: number, chipsElement: HTMLOListElement | null): void {
  if (!chipsElement) return;
  const rect = chipsElement.getBoundingClientRect();
  if (clientY < rect.top + AUTO_SCROLL_EDGE_PX) {
    chipsElement.scrollTop -= AUTO_SCROLL_STEP_PX;
  } else if (clientY > rect.bottom - AUTO_SCROLL_EDGE_PX) {
    chipsElement.scrollTop += AUTO_SCROLL_STEP_PX;
  }
}

