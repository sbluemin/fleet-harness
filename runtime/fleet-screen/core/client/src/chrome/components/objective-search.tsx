import { SectionMenu } from "../../../../../features/workbench/client/sidebar/commodore-sidebar-sections.js";
import { openFleetFeed } from "../../../../../features/fleet-feed/client/nav.js";
import { FleetFeedGlyph, fleetFeedName } from "../../../../../features/fleet-feed/client/identity.js";
import { feedText } from "../../../../../features/fleet-feed/client/i18n.js";
import { activateChat } from "../../../../../features/the-world/client/world-store.js";
import { useSidebarPlacement } from "../../../../../features/workbench/client/sidebar/unified-sidebar.js";
import { commodoreSectionName } from "../../../../../features/workbench/client/sidebar/sidebar-commands.js";
import { usePaletteResults } from "../../integration/use-palette-results.js";
import "./palette-search.css";
import { getConsoleAreaPopupRoot } from "@fleet-console/ui/console-area";
import {
  isDomHTMLElement,
  PopupPortal,
  usePopupDismiss,
  usePopupFocus,
  usePopupLayerId,
  type PopupDismissReason,
} from "@fleet-console/ui/popup-layer";
import { closeConversationSurface } from "../../../../../features/workbench/client/conversation/conversation-surface-store.js";
import { openTheaterInbox } from "../../../../../features/commodore/client/theaters/theater-inbox/store.js";
import { resolveTheaterInboxLanding } from "../../../../../features/commodore/client/theaters/theater-contributions.js";
import { useFeatureRegistry } from "../../integration/feature-registry.js";
import { getViewedTheaterId, useViewedCommodoreId } from "../../integration/viewed-theater.js";
import { requestCommodoreCreate } from "../../../../../features/commodore/client/commodore-create-modal.js";
import { openTaskforce, requestTaskforceCreate, TaskforceStack } from "../../../../../features/commodore/client/taskforce/taskforce.js";
import type { TaskforceSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import { taskforceT } from "../../../../../features/commodore/client/taskforce/i18n.js";
import { openCommodoreConversation } from "../../../../../features/commodore/client/commodore-conversation.js";
import { selectBrowserSpaceForCommodore } from "../../../../../features/browser/client/browser-surface.js";
import { highlightIndices } from "../../integration/highlight-indices.js";
import { bestPaletteMatch, fuzzyMatchPaletteLabel } from "../../integration/palette-match.js";
import { setZoneCommodore, useZoneCommodore } from "../../../../../features/commodore/client/commodore-list.js";
import { landPaneTarget } from "../pane/pane-target.js";
import { createHostPaneTargetPorts } from "../../integration/feature-capabilities.js";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type FocusEvent as ReactFocusEvent, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import type { PaneTarget } from "../../../../../features/workbench/shared/pane.js";
import { useDesktopRailEntries } from "../pane/pane-registry.js";
import type { TheaterInboxSectionDescriptor } from "../../../../../features/commodore/shared/theater-inbox.js";

import { CommodoreAvatar } from "../../../../../features/commodore/client/commodore-avatar.js";
import { setGlobalSettingsField } from "../../../../../features/settings/client/global-settings-store.js";
import {
  buildCommodorePaletteRows,
  buildTheaterSectionSearchEntries,
  parsePaletteSeed,
  RAIL_SEARCH_DEBOUNCE_MS,
  searchRailPanels,
  searchTokens,
  type CommodorePaletteRow,
  type PaletteResult,
  type PaletteSearchPanel,
  type RailSearchGroup,
} from "../../integration/objective-search.js";
import { noteCommandRun, readRecentCommandIds } from "../../integration/palette-recent.js";
import { PaletteCommandGlyph, PaletteRailIcon } from "./palette-glyphs.js";
import { resolveObjectiveActivity, resolveObjectiveDisplayActivity } from "../../../../../features/execution/client/objective-activity.js";
import { indexClusters } from "../../../../../features/objectives/client/objective-clusters.js";
import { archiveObjectiveFromUi, type ArchiveOutcome } from "../../integration/objective-actions.js";
import { openCommandBoard } from "../../../../../features/flow/client/command-board-store.js";
import { AdmiralAvatar, openAdmiralConversation } from "../../../../../features/admiral/client/index.js";
import { useAdmiralSettled } from "../../../../../features/admiral/client/admiral-state.js";
import { getAdmiralT } from "../../../../../features/admiral/client/i18n.js";
import { noteStageComposerReturnFromElement } from "../../../../../features/workbench/client/conversation/conversation-composer-focus.js";
import { getIdleArrivalIds, subscribeIdleArrival } from "../../../../../features/execution/client/objective-marks.js";
import {
  buildPaletteCommands,
  commandModeQuery,
  groupPaletteCommands,
  isCommandModeInput,
  matchPaletteCommands,
  type PaletteCommandAction,
  type PaletteCommandEntry,
  type PaletteCommandGroup,
  type ScoredPaletteCommand,
} from "../../integration/palette-commands.js";
import { stashCommissioningReturnFocus, stashKeyboardShortcutsReturnFocus } from "../../integration/shortcuts.js";
import { chordKeyLabels, resolveShortcutChords, shortcutCommandLabel, useShortcutOverrides } from "../../integration/shortcut-bindings.js";
import { MAX_TITLE } from "@fleet-console/protocol/features/objectives/shared/types";
import { openRailPanel } from "../rail/rail-store.js";
import { openConsoleArchive, openSettingsSurface } from "../../../../../features/settings/client/settings-door.js";
import { createSidebarContextNavigator } from "../../../../../features/workbench/client/sidebar/sidebar-context-navigator.js";
import { fetchObjectiveRecords, renameObjective } from "../../integration/api.js";
import { useInlineRename } from "../../integration/use-inline-rename.js";
import {
  closeObjectiveSearch,
  focusObjective,
  hydrateServerObjectiveRecords,
  openKeyboardShortcuts,
  openOnboarding,
  openWhatsNew,
  requestSideBarAddTheater,
  setActiveTheme,
  setObjectiveSearchMode,
} from "../../integration/store.js";
import { useConsoleLocale, useT } from "../../i18n/index.js";
import type { ConsoleState } from "../../integration/types.js";
import { answerableMachines, createFleetRows, fleetCommodores, FleetScope, fleetStates, fleetTaskforces, subscribeMachineReach, type FleetRow } from "../../integration/fleet-read.js";
import { useFleetMachines } from "../../runtime/fleet.js";
import { machineLabelOf } from "../../runtime/machine-label.js";
import { MachineScope } from "../../runtime/machine-scope.js";
import type { ServerStore } from "../../runtime/server-store.js";
import { useChromeState } from "../../hooks/use-store.js";
import { ConsoleManagementSurface } from "./console-management-surface.js";
import { MachineChip } from "./machine-chip.js";
import { resolveMongleLook, useAvatarBook } from "../../../../../features/commodore/client/avatars/avatar-events.js";
import { commodoreAvatarKey, mongleBase, type MongleState } from "@fleet-console/protocol/features/commodore/shared/avatars";

interface ObjectiveSearchProps {
  readonly state: ConsoleState;
  readonly railPanels: readonly PaletteSearchPanel[];
  // feature-registry 의존을 테스트 경계 밖으로 밀기 위해 registry 직접 import 대신 prop으로 받는다.
  // 같은 이유로 Theater Inbox 섹션(사령관 등)도 prop으로 받는다 — 팔레트가 그 Theater 의 섹션 행을 범용으로 세운다.
  readonly theaterSections: readonly TheaterInboxSectionDescriptor[];
  // 팔레트 보관도 대화 화면·사이드바와 같은 되돌리기 큐에 receipt를 넣어야 ⌘Z가 경로에 상관없이 동작한다.
  readonly onArchived?: (outcome: ArchiveOutcome) => void;
  readonly canUndoLastClose?: () => boolean;
  /** 되돌릴 마지막 일의 종류 — 「보관 되돌리기」와 Theater 잊기의 「실행 취소」를 가른다. */
  readonly lastUndoKind?: () => "archive" | "deletion" | null;
  readonly onUndoLastClose?: () => void;
}

const EMPTY_RESULTS = [] as const;
const idleRows = new WeakMap<ReadonlySet<string>, readonly string[]>();
/** 모든 머신에서 아직 보지 않은 끝난 목표. */
const fleetIdleArrivals = createFleetRows<string>(subscribeIdleArrival, (server) => {
  const ids = getIdleArrivalIds(server);
  let row = idleRows.get(ids);
  if (!row) idleRows.set(ids, row = [...ids]);
  return row;
});

const readReachable = (): string => answerableMachines().map(({ id }) => id).join();

/** 함대의 사이드바 차례를 읽었으면 그대로 세운다. 모르는 사령관은 뒤에 남는다. */
function inSidebarOrder(rows: readonly FleetRow<ConsoleCommodoreSummary>[], order: readonly string[] | undefined): readonly FleetRow<ConsoleCommodoreSummary>[] {
  if (!order) return rows;
  const rank = new Map(order.map((id, index) => [id, index]));
  return [...rows].sort((a, b) => (rank.get(a.item.commodoreId) ?? order.length) - (rank.get(b.item.commodoreId) ?? order.length));
}
const LISTBOX_ID = "objective-search-listbox";
const SCRIM_SETTLED_ATTRIBUTE = "data-objective-search-scrim-settled";
const SCRIM_SETTLE_ANIMATION_NAME = "whatsnew-fade-in";
// `.objective-search-overlay`의 `whatsnew-fade-in`(`--duration-fast`, 140ms)이 발화하지 않는 환경을 위한 안전 폴백.
const SCRIM_SETTLE_FALLBACK_MS = 180;

/** 함대 전체에서 찾는다. 결과는 저마다 자기 머신을 들고, 여는 일은 그 머신으로 간다. */
export function ObjectiveSearch(props: ObjectiveSearchProps) {
  return <FleetScope><Palette {...props} /></FleetScope>;
}

function Palette({
  state,
  railPanels,
  theaterSections,
  onArchived,
  canUndoLastClose,
  lastUndoKind,
  onUndoLastClose,
}: ObjectiveSearchProps) {
  const t = useT();
  const layerId = usePopupLayerId();
  const registry = useFeatureRegistry();
  const language = useConsoleLocale();
  const railBindings = useDesktopRailEntries();
  const navigate = useNavigate();
  const location = useLocation();
  const [text, setText] = useState("");
  // 고른 행은 차례가 아니라 행의 키로 기억한다 — 늦게 온 결과가 앞에 끼어들어도 같은 행이 남는다.
  const [selection, setSelection] = useState<PaletteSelection | null>(null);
  // 활성 행을 마지막으로 옮긴 입력 — 키보드일 때만 활성 행이 포커스 링을 그리고, 마우스가 옮긴 행은 hover 워시뿐이다.
  const [navigation, setNavigation] = useState<"keyboard" | "pointer">("keyboard");
  const [providerSearchGroups, setRailSearchGroups] = useState<readonly RailSearchGroup[]>([]);
  // 팔레트 안에서 바로 이름을 고치는 행 — 사이드바·목표 패널의 마운트 여부에 기대지 않는다.
  const [renameTarget, setRenameTarget] = useState<PaletteRenameTarget | null>(null);
  const cancelRenameRef = useRef(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const cardRef = useRef<HTMLElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const appliedSeedNonceRef = useRef(0);
  const resultRefs = useRef(new Map<string, HTMLButtonElement>());
  const searchGenerationRef = useRef(0);
  const idleArrivals = fleetIdleArrivals.use();
  const idleArrivalIds = useMemo(() => new Set(idleArrivals.map(({ item }) => item)), [idleArrivals]);
  const chrome = useChromeState();
  const open = chrome.objectiveRecordSearchOpen;
  const machines = useFleetMachines();
  const many = machines.length > 1;
  const states = fleetStates.use();
  const reachableKey = useSyncExternalStore(subscribeMachineReach, readReachable, readReachable);
  const reachable = useMemo(() => new Set(answerableMachines()), [reachableKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const commodores = fleetCommodores.use();
  // 팔레트가 포인터 아래에 그려지거나 스크롤돼도, 포인터가 실제로 움직이기 전의 좌표는 선택을 옮기지 않는다.
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  // 섹션 상태(실험 기능이 뒤늦게 알려지거나 scope가 바뀌는 일)를 팔레트가 열려 있는 동안 다시 읽는다.
  const [sectionVersion, setSectionVersion] = useState(0);
  const [managing, setManaging] = useState<ServerStore | null>(null);
  const extra = usePaletteResults(open ? text : "", getAdmiralT(language)("admiral.name"), setManaging);
  const preview = extra.preview;
  const back = () => {
    extra.back();
    requestAnimationFrame(() => inputRef.current?.focus());
  };
  const railSearchGroups = useMemo<readonly RailSearchGroup[]>(
    () => open ? [...extra.groups, ...providerSearchGroups] : providerSearchGroups,
    [open, providerSearchGroups, extra.groups],
  );
  const admiralSnapshot = useAdmiralSettled();
  const admiralT = useMemo(() => getAdmiralT(language), [language]);
  const admiralLabel = admiralT("admiral.name");
  const admiralOtherLabel = useMemo(() => getAdmiralT(language === "ko" ? "en" : "ko")("admiral.name"), [language]);
  const admiralRow = useMemo<{ readonly kind: "admiral"; readonly label: string; readonly key: string } | null>(() => {
    if (searchTokens(text).length > 0) {
      const match = bestPaletteMatch({
        label: admiralLabel,
        aliases: admiralOtherLabel === admiralLabel ? [] : [admiralOtherLabel],
      }, text);
      if (!match) return null;
    }
    return { kind: "admiral", label: admiralLabel, key: "admiral" };
  }, [admiralLabel, admiralOtherLabel, text]);
  // 이름이 바뀌어도 예전 이름과 뜻으로 찾을 수 있다.
  const feedRow = useMemo<{ readonly kind: "feed"; readonly label: string; readonly key: string } | null>(() => {
    const label = fleetFeedName(language);
    if (commodores.length === 0) return null;
    if (searchTokens(text).length > 0 && !bestPaletteMatch({ label, aliases: [fleetFeedName("ko"), fleetFeedName("en"), "전체 채팅", "모두", "all chat", "everyone"] }, text)) return null;
    return { kind: "feed", label, key: "fleet-feed" };
  }, [commodores.length, language, text]);
  // 사이드바와 같은 차례와 섹션이다.
  const sidebar = useSidebarPlacement();
  const avatarBook = useAvatarBook();
  const viewedCommodoreId = useViewedCommodoreId();
  const zoneCommodoreId = useZoneCommodore();
  const commodore = commodores.find(({ item }) => item.commodoreId === (viewedCommodoreId ?? zoneCommodoreId))?.item ?? null;
  const commodoreRunPhase = useMemo(() => new Map(commodores.map(({ item: row }) => [row.commodoreId, row.run.phase] as const)), [commodores]);
  // 이름을 바꿀 수 있는 목표인지는 클러스터 줄이 안다.
  const { objectiveRecordClusters } = registry;
  const [clusterRows] = useState(() => createFleetRows(objectiveRecordClusters.subscribe, objectiveRecordClusters.get));
  const fleetClusters = clusterRows.use();
  const clusterIndex = useMemo(() => indexClusters(fleetClusters.map(({ item }) => item)), [fleetClusters]);
  const clusterRowById = useMemo(() => {
    const map = new Map<string, NonNullable<(typeof clusterIndex.rows)[number]["cluster"]["row"]>>();
    for (const [id, layout] of clusterIndex.rowOf) {
      if (layout.cluster.row) map.set(id, layout.cluster.row);
    }
    for (const layout of clusterIndex.rows) {
      const row = layout.cluster.row;
      if (!row) continue;
      if (layout.cluster.avatarObjectiveId && !map.has(layout.cluster.avatarObjectiveId)) map.set(layout.cluster.avatarObjectiveId, row);
      if (!map.has(layout.cluster.id)) map.set(layout.cluster.id, row);
    }
    return map;
  }, [clusterIndex]);
  const commodoreRows = useMemo<readonly CommodorePaletteRow[]>(
    () => open ? buildCommodorePaletteRows(
      inSidebarOrder(commodores, sidebar.order).map(({ server, item: row }) => ({
        server,
        commodoreId: row.commodoreId,
        ...(row.alias ? { alias: row.alias } : {}),
        label: row.label,
        keyword: many ? machineLabelOf(server) : null,
      })),
      text,
      viewedCommodoreId ?? zoneCommodoreId,
    ) : EMPTY_RESULTS,
    [open, text, commodores, sidebar, machines, many, viewedCommodoreId, zoneCommodoreId], // eslint-disable-line react-hooks/exhaustive-deps -- 머신 이름은 함대가 바뀔 때 함께 바뀐다.
  );
  const commodoreMarks = useMemo(() => open ? readCommodoreMarks(states, idleArrivalIds) : NO_MARKS, [open, states, idleArrivalIds]);
  const ownedTheaters = useMemo(() => (commodore?.theaters ?? []).filter((row) => row.status === "available").map((row) => ({ id: row.theaterId, label: row.label })), [commodore]);
  useEffect(() => {
    if (!open) return;
    const bump = () => setSectionVersion((version) => version + 1);
    const stops = theaterSections.map((section) => {
      try { return section.subscribe(bump); } catch { return () => {}; }
    });
    return () => { for (const stop of stops) stop(); };
  }, [theaterSections, open]);
  const sectionEntries = useMemo(
    () => open ? buildTheaterSectionSearchEntries(ownedTheaters, theaterSections, language) : EMPTY_RESULTS,
    [open, ownedTheaters, theaterSections, language, sectionVersion], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const taskforces = fleetTaskforces.use();
  const taskforceRows = useMemo(() => taskforces
    .flatMap(({ item: taskforce }) => {
      const match = text.trim() ? fuzzyMatchPaletteLabel(taskforce.name, text) : { exactTokens: 0, score: 0 };
      return match ? [{ taskforce, match, key: `taskforce:${taskforce.id}` }] : [];
    })
    .sort((left, right) => right.match.exactTokens - left.match.exactTokens || right.match.score - left.match.score),
  [taskforces, text]);
  // 이동 모드 주 목록의 렌더 순서 — 선택·키보드·스크롤이 모두 이 배열의 index를 쓴다.
  const primaryRows = useMemo<readonly PrimaryRow[]>(
    () => [
      ...(admiralRow ? [admiralRow] : []),
      ...(feedRow ? [feedRow] : []),
      ...commodoreRows.map((row): PrimaryRow => ({ kind: "commodore", commodoreId: row.commodoreId, key: `commodore:${row.commodoreId}` })),
      ...taskforceRows.map(({ taskforce, key }): PrimaryRow => ({ kind: "taskforce", taskforce, key })),
    ],
    [admiralRow, commodoreRows, feedRow, taskforceRows],
  );
  const primaryIndexByKey = useMemo(() => new Map(primaryRows.map((row, index) => [row.key, index])), [primaryRows]);
  const undoAvailable = useMemo(() => canUndoLastClose?.() === true, [open, canUndoLastClose]);
  const undoKind = useMemo(() => lastUndoKind?.() ?? null, [open, lastUndoKind]);
  const canRenameObjective = (objectiveId: string): boolean => {
    const clusterRow = clusterRowById.get(objectiveId);
    return clusterRow === undefined || typeof clusterRow.rename === "function";
  };
  /** 그 목표의 기록과, 그것이 사는 머신의 상태. */
  const findRecord = (objectiveId: string) => {
    for (const { server, item } of states) {
      const record = item.objectiveRecords.find(({ id }) => id === objectiveId) ?? item.nestedObjectiveRecords.find(({ id }) => id === objectiveId);
      if (record) return { server, state: item, record };
    }
    return null;
  };
  // 열린 대화는 함대에 하나라 고른 목표도 한 머신에만 있다.
  const activeId = states.find(({ item }) => item.activeObjectiveId !== null)?.item.activeObjectiveId ?? null;
  const activeObjective = activeId === null ? null : findRecord(activeId)?.record ?? null;
  const canRenameActiveObjective = activeId === null || canRenameObjective(activeId);
  const commands = useMemo(
    () => open ? buildPaletteCommands(state, railPanels, t, {
      canUndoLastClose: undoAvailable,
      commodore,
      undoKind,
      canRenameActiveObjective,
      activeObjective,
      theaterSections: sectionEntries.map((section) => ({ theaterId: section.theaterId, sectionId: section.sectionId, pageId: section.pageId, titles: section.titles, icon: section.icon })),
    }) : EMPTY_RESULTS,
    [open, state, railPanels, t, undoAvailable, undoKind, sectionEntries, commodore, canRenameActiveObjective, activeObjective],
  );
  const recentCommandIds = useMemo(() => open ? readRecentCommandIds() : EMPTY_RESULTS, [open]);
  const commandSections = useMemo<readonly { readonly id: "recent" | PaletteCommandGroup | "matches"; readonly commands: readonly ScoredPaletteCommand[] }[]>(() => {
    if (!open) return EMPTY_RESULTS;
    if (searchTokens(text).length === 0) {
      return groupPaletteCommands(commands, recentCommandIds).map((section) => ({
        id: section.id,
        commands: section.commands.map((command) => ({ command, score: 0, exactTokens: 0, matchedIndices: [] })),
      }));
    }
    return [{ id: "matches", commands: matchPaletteCommands(commands, text) }];
  }, [open, commands, recentCommandIds, text]);
  // 같은 명령이 최근 구역과 자기 구역에 함께 설 수 있다 — 선택·스크롤 키는 구역까지 담아 둘을 가른다.
  const commandRows = useMemo(
    () => commandSections.flatMap((section) => section.commands.map((scored) => ({ scored, key: commandResultKey(scored.command.commandId) + (section.id === "recent" ? ":recent" : "") }))),
    [commandSections],
  );
  const tokens = useMemo(() => searchTokens(text), [text]);
  const railSearchEntries = useMemo(
    // info 행(상한 표식 등)은 표시만 하고 키보드 이동·활성화 대상에서는 뺀다.
    () => railSearchGroups.flatMap((group) => group.results.filter((result) => result.kind !== "info").map((result) => ({ group, result }))).sort((a, b) => Number(b.result.exact === true) - Number(a.result.exact === true)),
    [railSearchGroups],
  );
  const exactCount = railSearchEntries.filter((entry) => entry.result.exact === true).length;
  // 한 목록의 순서 — 정확히 맞은 패널 결과, 사령관·파일 결과, 명령 순이다. 각 묶음 안에서는
  // 지금의 점수 순서를 그대로 쓰고, 묶음 사이에는 섹션 제목을 두지 않는다.
  const primaryCount = primaryRows.length;
  const railRestCount = railSearchEntries.length - exactCount;
  const commandCount = commandRows.length;
  const resultCount = exactCount + primaryCount + railRestCount + commandCount;
  const resultKeys = [
    ...railSearchEntries.slice(0, exactCount).map(({ group, result }) => railResultKey(group.panelId, result.id)),
    ...primaryRows.map((row) => row.key),
    ...railSearchEntries.slice(exactCount).map(({ group, result }) => railResultKey(group.panelId, result.id)),
    ...commandRows.map((row) => row.key),
  ];
  const held = selection?.query === text ? selection : null;
  // 사람이 고르기 전에는 정확히 맞은 결과가 앞에 붙으면 그리로 옮긴다. 고른 행이 사라지면 맨 앞 행이다.
  const clampedSelectedIndex = held !== null && (held.moved || exactCount === 0) ? Math.max(0, resultKeys.indexOf(held.key)) : 0;
  const selectIndex = (index: number) => {
    const key = resultKeys[clampIndex(index, resultCount)];
    if (key !== undefined) setSelection({ query: text, key, moved: true });
  };
  const selectedExactRail = clampedSelectedIndex < exactCount ? railSearchEntries[clampedSelectedIndex] ?? null : null;
  const primaryPos = clampedSelectedIndex - exactCount;
  const selectedPrimaryRow = selectedExactRail === null && primaryPos >= 0 && primaryPos < primaryCount ? primaryRows[primaryPos] ?? null : null;
  const restPos = primaryPos - primaryCount;
  const selectedRestRail = selectedExactRail === null && selectedPrimaryRow === null && restPos >= 0 && restPos < railRestCount ? railSearchEntries[exactCount + restPos] ?? null : null;
  const commandPos = restPos - railRestCount;
  const selectedCommand = selectedExactRail === null && selectedPrimaryRow === null && selectedRestRail === null && commandPos >= 0 && commandPos < commandCount ? commandRows[commandPos]?.scored ?? null : null;
  const selectedResultKey = (() => {
    if (selectedExactRail) return railResultKey(selectedExactRail.group.panelId, selectedExactRail.result.id);
    if (selectedPrimaryRow) return selectedPrimaryRow.key;
    if (selectedRestRail) return railResultKey(selectedRestRail.group.panelId, selectedRestRail.result.id);
    if (selectedCommand) return commandRows[commandPos]?.key;
    return undefined;
  })();
  const activeOptionId = selectedResultKey === undefined ? undefined : resultOptionId(selectedResultKey);
  // 힌트의 조합 표기는 등록부의 현재 값이다 — 재배정이 바뀌면 함께 바뀐다.
  useShortcutOverrides();

  // 패널 내용 검색은 팔레트가 열려 있고 질의가 있을 때만 — 빈 입력에는 명령 홈만 보인다.
  useEffect(() => {
    const generation = ++searchGenerationRef.current;
    setRailSearchGroups([]);
    const theaterId = getViewedTheaterId();
    if (!open || text.trim() === "" || !theaterId) return;

    const abort = new AbortController();
    const timer = window.setTimeout(() => {
      void searchRailPanels(railPanels, text, theaterId, abort.signal, viewedCommodoreId).then((nextGroups) => {
        // provider가 abort를 무시해도 이전 세대 결과는 현재 팔레트에 반영하지 않는다.
        if (abort.signal.aborted || generation !== searchGenerationRef.current) return;
        setRailSearchGroups(nextGroups);
      });
    }, RAIL_SEARCH_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      abort.abort();
    };
  }, [text, railPanels, getViewedTheaterId(), open, t]);

  // `usePopupFocus`보다 먼저 실행해 초점이 입력칸으로 가기 전의 opener를 포착한다.
  useLayoutEffect(() => {
    if (!open) {
      lastPointerRef.current = null;
      return;
    }
    lastPointerRef.current = null;
    const activeDoc = getConsoleAreaPopupRoot()?.ownerDocument ?? document;
    const rawOpener = activeDoc.activeElement ?? document.activeElement;
    const opener = isDomHTMLElement(rawOpener) ? rawOpener : null;
    // 검색과 함께 사라지는 메뉴 항목 대신 남아 있는 앰블럼으로 돌아간다.
    previousFocusRef.current = opener?.closest("#sidebar-emblem-menu")
      ? document.querySelector<HTMLElement>('[aria-controls="sidebar-emblem-menu"]')
      : opener;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
      const target = previousFocusRef.current;
      previousFocusRef.current = null;
      if (target?.isConnected) target.focus();
    };
  }, [open]);

  // 풀스크린 스크림(`whatsnew-fade-in`, 140ms)이 완전히 안착한 뒤에만 루트에 표식을 달아
  // 스크림 아래 가려진 월드·사이드바의 중복 `backdrop-filter`를 해제한다.
  // 닫힘·언마운트·강제 닫기 시 cleanup이 다음 페인트 전 동기로 제거해 열기/닫기 깜빡임이 없다.
  useLayoutEffect(() => {
    const docEl = document.documentElement;
    if (!open) {
      docEl.removeAttribute(SCRIM_SETTLED_ATTRIBUTE);
      return;
    }
    const reducedMotion = typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion) {
      docEl.setAttribute(SCRIM_SETTLED_ATTRIBUTE, "true");
      return () => {
        docEl.removeAttribute(SCRIM_SETTLED_ATTRIBUTE);
      };
    }
    let settled = false;
    const overlayEl = overlayRef.current;
    const onAnimationEnd = (event: Event) => {
      const animationName = (event as AnimationEvent).animationName;
      if (event.target !== overlayEl || animationName !== SCRIM_SETTLE_ANIMATION_NAME) return;
      settle();
    };
    const settle = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(fallbackTimer);
      overlayEl?.removeEventListener("animationend", onAnimationEnd);
      docEl.setAttribute(SCRIM_SETTLED_ATTRIBUTE, "true");
    };
    overlayEl?.addEventListener("animationend", onAnimationEnd);
    const fallbackTimer = window.setTimeout(settle, SCRIM_SETTLE_FALLBACK_MS);
    return () => {
      settled = true;
      window.clearTimeout(fallbackTimer);
      overlayEl?.removeEventListener("animationend", onAnimationEnd);
      docEl.removeAttribute(SCRIM_SETTLED_ATTRIBUTE);
    };
  }, [open]);

  const cancelPaletteRename = () => {
    cancelRenameRef.current = true;
    setRenameTarget(null);
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  usePopupDismiss({
    open,
    layerId,
    surfaceRef: cardRef,
    outsidePolicy: "topmost",
    onDismiss: (reason: PopupDismissReason) => {
      if (reason === "escape" && preview) { back(); return; }
      // 이름 편집 중 첫 Esc는 편집만 취소하고 팔레트 검색칸으로 돌아간다(LIFO).
      if (reason === "escape" && renameTarget !== null) {
        cancelPaletteRename();
        return;
      }
      closeObjectiveSearch();
    },
  });

  usePopupFocus({
    open,
    layerId,
    containerRef: cardRef,
    initialFocusRef: inputRef,
    trapTab: true,
    restoreFocus: false,
  });

  // seed는 번호가 바뀔 때마다 반영한다 — 초기 질의만 싣고, 모드는 이제 하나뿐이다.
  useEffect(() => {
    if (!open) {
      appliedSeedNonceRef.current = 0;
      setText("");
      setSelection(null);
      setRenameTarget(null);
      return;
    }
    if (appliedSeedNonceRef.current === chrome.objectiveRecordSearchSeedNonce) return;
    appliedSeedNonceRef.current = chrome.objectiveRecordSearchSeedNonce;
    const seed = parsePaletteSeed(chrome.objectiveRecordSearchSeed);
    setText(seed.text);
    setSelection(null);
    setRenameTarget(null);
    inputRef.current?.focus();
  }, [open, chrome.objectiveRecordSearchSeed, chrome.objectiveRecordSearchSeedNonce]);

  // 모드는 전역 단축키의 열림 표시로만 남는다 — ⌘K·⌘P가 같은 한 목록을 여닫는다.
  useEffect(() => {
    setObjectiveSearchMode(open ? "objectiveRecords" : null);
  }, [open]);

  // 첫 선택은 늘 맨 앞 행이다. 한 번 보인 선택은 질의가 바뀌기 전까지 그 행에 붙들어 둔다 —
  // 늦게 도착한 나머지 결과가 보고 있던 선택을 밀어내지 않게.
  useLayoutEffect(() => {
    if (!open || selectedResultKey === undefined || selectedResultKey === held?.key) return;
    setSelection({ query: text, key: selectedResultKey, moved: false });
  }, [open, text, selectedResultKey, held?.key]);

  useEffect(() => {
    if (!open || selectedResultKey === undefined) return;
    resultRefs.current.get(selectedResultKey)?.scrollIntoView({ block: "nearest" });
  }, [selectedResultKey, open]);

  if (!open) {
    const opener = managing && document.querySelector<HTMLElement>('[aria-controls="sidebar-emblem-menu"]');
    return managing ? (
      <SectionMenu anchor={opener?.getBoundingClientRect() ?? new DOMRect(16, 16, 0, 0)} opener={opener} label={t("fleet.machines")} focusFirst={false} onClose={() => setManaging(null)} dialog>
        <ConsoleManagementSurface store={managing} onClose={() => setManaging(null)} />
      </SectionMenu>
    ) : null;
  }

  // 사령관·TF 이동과 대화 내용에서 지휘관·구성원을 여는 일은 좌측 사이드바와 같은 화면 문맥 디스패처("console" | "world")를 거친다.
  const contextNav = createSidebarContextNavigator({
    theWorld: registry.theWorld,
    openCommodoreInConsole: (commodoreId) => {
      setZoneCommodore(commodoreId);
      selectBrowserSpaceForCommodore(commodoreId);
      // 입력 가능한 대화로 바로 간다. Inbox 상세 패널이 아니라 컴포저가 포커스를 받는다.
      openCommodoreConversation(commodoreId, { focusComposer: true });
      if (!location.pathname.startsWith("/objectives")) navigate("/objectives");
    },
    reselectCommodoreInConsole: () => {},
    syncCommodoreInWorld: (commodoreId) => {
      setZoneCommodore(commodoreId);
      selectBrowserSpaceForCommodore(commodoreId);
      openCommodoreConversation(commodoreId);
    },
    openObjectiveInConsole: (commodoreId, objectiveId) => {
      // 구성원의 본문 지정은 부모 목표를 여는 기존 경로에서 처리한다.
      focusObjective(objectiveId);
      selectBrowserSpaceForCommodore(commodoreId);
      navigate("/objectives");
    },
    openTaskforceInConsole: (taskforceId) => {
      openTaskforce(taskforceId, { focusComposer: true });
      if (!location.pathname.startsWith("/objectives")) navigate("/objectives");
    },
    syncTaskforceInWorld: (taskforceId) => {
      openTaskforce(taskforceId, { focusComposer: false });
      if (!location.pathname.startsWith("/objectives")) navigate("/objectives");
    },
    openFleetFeedInConsole: () => {
      openFleetFeed();
      if (!location.pathname.startsWith("/objectives")) navigate("/objectives");
    },
    openFleetFeedInWorld: activateChat,
    closeStageView: () => {},
  });

  const selectEntry = (commodoreId: string, objectiveId: string, worldObjectiveId?: string) => {
    // 선택은 대상 Objective으로 키보드 포커스를 넘기므로 닫힘 cleanup이 이전 UI 포커스를 되찾지 않게 한다.
    // 컴포저(또는 터미널) 포커스는 pendingObjectiveFocus → requestObjectiveKeyboardFocus 계약이 맡는다.
    previousFocusRef.current = null;
    contextNav.openObjective(commodoreId, objectiveId, worldObjectiveId);
    closeObjectiveSearch();
  };

  const selectRailResult = async (panelId: string, result: PaletteResult) => {
    if (panelId === "palette-history") {
      void result.activate();
      return;
    }
    // activate가 plugin-local 논리 타깃을 먼저 기록한 뒤에만 host route/rail을 연다.
    let target: PaneTarget | void;
    try {
      target = await result.activate();
    } catch {
      return;
    }
    previousFocusRef.current = null;
    if (target) {
      landPaneTarget(target, createHostPaneTargetPorts(railBindings), panelId);
    } else {
      navigate({ pathname: "/objectives", search: window.location.search });
    }
    closeObjectiveSearch();
  };

  const beginPaletteRename = (target: PaletteRenameTarget) => {
    cancelRenameRef.current = false;
    setRenameTarget(target);
  };

  const commitPaletteRename = (nextTitle: string, via: "enter" | "blur") => {
    if (cancelRenameRef.current) return;
    const target = renameTarget;
    setRenameTarget(null);
    if (!target) return;
    const trimmed = nextTitle.trim();
    if (trimmed && trimmed !== target.currentTitle) {
      const clusterRow = clusterRowById.get(target.objectiveId);
      if (clusterRow?.rename) {
        clusterRow.rename(trimmed);
      } else if (clusterRow === undefined) {
        const { server } = target;
        void renameObjective(target.objectiveId, trimmed, undefined, server)
          .then(() => fetchObjectiveRecords(null, undefined, server))
          .then((records) => { if (server) hydrateServerObjectiveRecords(server, records); })
          .catch(() => undefined);
      }
    }
    if (via === "enter") closeObjectiveSearch();
  };

  const runAction = (action: PaletteCommandAction, current: boolean, commandRowKey?: string) => {
    switch (action.kind) {
      case "undo-close": {
        previousFocusRef.current = null;
        if (canUndoLastClose?.()) onUndoLastClose?.();
        break;
      }
      case "switch-theater": {
        if (current) break;
        setZoneCommodore(action.commodoreId);
        selectBrowserSpaceForCommodore(action.commodoreId);
        // Theater 전환은 대화 화면으로 포커스 문맥을 넘기므로 selectEntry처럼 이전 포커스 복원을 억제한다.
        previousFocusRef.current = null;
        closeConversationSurface();
        // 사이드바 Theater 머리처럼 누르는 순간 기여의 첫 칸을 읽고, 없으면 시스템 프롬프트로 간다.
        const landing = resolveTheaterInboxLanding(registry.theaterContributions, action.theaterId);
        openTheaterInbox({ theaterId: action.theaterId, ...(landing ?? { sectionId: "console:settings", pageId: "theaters" }) });
        navigate("/objectives");
        break;
      }
      case "switch-commodore": {
        // 사령관 전환도 대화 화면으로 포커스 문맥을 넘기므로 이전 포커스 복원을 억제한다.
        previousFocusRef.current = null;
        contextNav.openCommodore(action.commodoreId, null, false);
        break;
      }
      case "open-theater-section": {
        // 사이드바 Theater 머리와 같은 길 — 가운데 대화는 섹션의 openConversation이 갈아 끼우므로 대화 화면을 닫지 않는다.
        // 다른 Theater면 이 요청이 Theater 전환도 겸한다(보고 있는 Theater가 Inbox를 따른다).
        previousFocusRef.current = null;
        openTheaterInbox({ theaterId: action.theaterId, sectionId: action.sectionId, pageId: action.pageId, returnFocus: null });
        if (!location.pathname.startsWith("/objectives")) navigate("/objectives");
        break;
      }
      case "new-taskforce": {
        previousFocusRef.current = null;
        if (!location.pathname.startsWith("/objectives")) navigate("/objectives");
        requestTaskforceCreate();
        break;
      }
      case "new-theater": {
        previousFocusRef.current = null;
        if (!location.pathname.startsWith("/objectives")) navigate("/objectives");
        // 보는 사령관이 있으면 그 목록에 더하고, 없으면 새 사령관 만들기 흐름으로 이어진다.
        if (viewedCommodoreId) requestSideBarAddTheater(viewedCommodoreId);
        else requestCommodoreCreate();
        break;
      }
      case "archive-objectiveRecord": {
        previousFocusRef.current = null;
        if (!location.pathname.startsWith("/objectives")) navigate("/objectives");
        void archiveObjectiveFromUi(action.objectiveId, findRecord(action.objectiveId)?.server ?? null).then((outcome) => { if (outcome) onArchived?.(outcome); });
        break;
      }
      case "open-archive": {
        noteStageComposerReturnFromElement(previousFocusRef.current);
        previousFocusRef.current = null;
        openConsoleArchive();
        break;
      }
      case "open-command-board": {
        noteStageComposerReturnFromElement(previousFocusRef.current);
        previousFocusRef.current = null;
        if (!location.pathname.startsWith("/objectives")) navigate("/objectives");
        openCommandBoard();
        break;
      }
      case "toggle-the-world": {
        noteStageComposerReturnFromElement(previousFocusRef.current);
        previousFocusRef.current = null;
        registry.theWorld.toggleShortcut();
        break;
      }
      case "open-rail-panel": {
        // rail·사이드바는 objectiveRecords 페이지에만 마운트되므로 다른 경로에서는 먼저 이동한다.
        if (!location.pathname.startsWith("/objectives")) navigate("/objectives");
        openRailPanel(action.panelId);
        break;
      }
      case "switch-theme": {
        if (current) break;
        const previousTheme = chrome.activeTheme;
        setActiveTheme(action.theme);
        void setGlobalSettingsField("theme", action.theme).then((saved) => {
          if (!saved) setActiveTheme(previousTheme);
        });
        break;
      }
      case "open-settings": {
        // 설정은 라우트가 아니라 가운데 모달이다 — 모달이 마운트하며 포커스를 가져가므로 복원을 억제한다.
        noteStageComposerReturnFromElement(previousFocusRef.current);
        previousFocusRef.current = null;
        // 모달은 /objectives에만 선다. 주소 쿼리는 selectRailResult와 같은 이유로 지킨다.
        if (!location.pathname.startsWith("/objectives")) navigate({ pathname: "/objectives", search: window.location.search });
        openSettingsSurface();
        break;
      }
      case "open-keyboard-shortcuts": {
        // 팔레트가 닫히면서 다이얼로그가 열리므로, App 캡처 시점의 activeElement는 제거 중인 팔레트 내부다.
        // 팔레트를 연 시점의 요소를 채널로 넘겨 다이얼로그 닫힘 시 그 요소로 복원되게 한다.
        stashKeyboardShortcutsReturnFocus(previousFocusRef.current);
        previousFocusRef.current = null;
        openKeyboardShortcuts();
        break;
      }
      case "rename-objectiveRecord": {
        const found = findRecord(action.objectiveId);
        if (!found || commandRowKey === undefined || !canRenameObjective(action.objectiveId)) break;
        beginPaletteRename({
          objectiveId: action.objectiveId,
          server: found.server,
          currentTitle: found.record.title,
          rowKey: commandRowKey,
        });
        return;
      }
      case "whats-new": {
        openWhatsNew();
        break;
      }
      case "open-commissioning": {
        // 팔레트가 닫히면서 오버레이가 열리므로 오버레이가 보는 activeElement는 제거 중인 팔레트 내부다.
        // 팔레트를 연 시점의 요소를 채널로 넘겨 가이드가 닫힐 때 그 요소로 복원되게 한다.
        stashCommissioningReturnFocus(previousFocusRef.current);
        previousFocusRef.current = null;
        openOnboarding();
        break;
      }
    }
    closeObjectiveSearch();
  };

  const selectAdmiral = () => {
    previousFocusRef.current = null;
    closeObjectiveSearch();
    openAdmiralConversation();
  };

  const selectFleetFeed = () => {
    previousFocusRef.current = null;
    contextNav.openFleetFeed();
    closeObjectiveSearch();
  };

  const selectTaskforce = (taskforceId: string) => {
    previousFocusRef.current = null;
    contextNav.openTaskforce(taskforceId);
    closeObjectiveSearch();
  };

  const selectCommodore = (commodoreId: string) => {
    runAction({ kind: "switch-commodore", commodoreId }, false);
  };

  const runCommand = (command: PaletteCommandEntry, rowKey: string) => {
    noteCommandRun(command.commandId);
    runAction(command.action, command.current, rowKey);
  };

  const activateSelected = () => {
    if (selectedPrimaryRow) {
      const row = selectedPrimaryRow;
      if (row.kind === "admiral") {
        selectAdmiral();
        return;
      }
      if (row.kind === "feed") {
        selectFleetFeed();
        return;
      }
      if (row.kind === "taskforce") {
        selectTaskforce(row.taskforce.id);
        return;
      }
      selectCommodore(row.commodoreId);
      return;
    }
    if (selectedCommand) {
      const commandKey = commandRows[commandPos]?.key ?? commandResultKey(selectedCommand.command.commandId);
      runCommand(selectedCommand.command, commandKey);
      return;
    }
    const panelEntry = selectedExactRail ?? selectedRestRail;
    if (panelEntry) void selectRailResult(panelEntry.group.panelId, panelEntry.result);
  };

  const handleInputChange = (value: string) => {
    // 접두 문법은 그대로 둔다 — 빈 입력에 `>`로 시작하는 값이 들어오면(타자든
    // `>sidebar` 붙여넣기든) 접두 뒤를 질의로 남기고 한 목록에서 찾는다.
    if (text === "" && isCommandModeInput(value)) {
      setText(commandModeQuery(value));
      return;
    }
    setText(value);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (renameTarget !== null || preview || event.nativeEvent.isComposing || event.target instanceof HTMLButtonElement && event.target.classList.contains("palette-switch")) return;
    setNavigation("keyboard");
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      // Tab으로 행에 가 있었으면 초점을 검색칸으로 되돌린다 — 초점과 선택이 서로 다른 행에 서지 않게.
      if (event.target !== inputRef.current) inputRef.current?.focus({ preventScroll: true });
      selectIndex(clampedSelectedIndex + (event.key === "ArrowDown" ? 1 : -1));
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      activateSelected();
      return;
    }
  };

  // mouseenter는 행이 포인터 밑으로 그려져도 난다. 좌표가 바뀐 pointermove만 선택을 옮긴다.
  const onPalettePointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    if (renameTarget !== null) return;
    const point = { x: event.clientX, y: event.clientY };
    const last = lastPointerRef.current;
    lastPointerRef.current = point;
    // 행이 포인터 밑으로 그려질 때 나는 이벤트는 movement가 0이고 좌표도 같다. 그건 선택이 아니다.
    const moved = event.movementX !== 0 || event.movementY !== 0 || (last !== null && (last.x !== point.x || last.y !== point.y));
    if (!moved) return;
    const hit = event.target instanceof Element ? event.target : null;
    if (!hit) return;
    const option = hit.closest<HTMLElement>("[data-palette-index]");
    if (option?.dataset.paletteIndex === undefined) return;
    const next = Number(option.dataset.paletteIndex);
    if (!Number.isInteger(next)) return;
    setNavigation("pointer");
    selectIndex(next);
  };

  // Tab으로 닿은 행이 곧 고른 행이다. Enter는 고른 행을 연다.
  const onResultFocus = (event: ReactFocusEvent<HTMLElement>) => {
    const option = event.target.closest<HTMLElement>("button[data-palette-index]");
    if (option) selectIndex(Number(option.dataset.paletteIndex));
  };

  const placeholder = t("chrome.objectiveRecordSearch.placeholder");
  const emptyMessage = t("chrome.objectiveRecordSearch.noMatching");

  const renderRailGroups = (exact: boolean) => railSearchGroups.map((group) => {
    const results = group.results.filter((result) => (result.exact === true) === exact);
    if (results.length === 0) return null;
    const headingId = railGroupHeadingId(group.panelId) + (exact ? "-exact" : "");
    const panelIcon = railPanels.find((panel) => panel.id === group.panelId)?.icon;
    return (
      <section className="objective-search-section objective-search-panel-section" key={headingId} role="group" aria-labelledby={headingId}>
        <h2 id={headingId} className="objective-search-section-heading">{group.panelTitle}</h2>
        {results.map((result) => {
          const railIndex = railSearchEntries.findIndex((entry) => entry.group.panelId === group.panelId && entry.result === result);
          const index = railIndex < exactCount ? railIndex : exactCount + primaryCount + (railIndex - exactCount);
          const active = index === clampedSelectedIndex;
          const resultKey = railResultKey(group.panelId, result.id);
          if (result.kind === "info") {
            // 읽기 전용 표식 행 — option 역할·활성화·"열기" 어포던스를 모두 붙이지 않는다.
            return (
              <div key={result.id} className="objective-search-result objective-search-panel-info">
                <span className="objective-search-result-text objective-search-result-text-inline">
                  <strong>{highlightText(result.title, tokens)}</strong>
                  {panelSubtitle(result) ? <small>{highlightText(panelSubtitle(result)!, tokens)}</small> : null}
                </span>
              </div>
            );
          }
          return (
            <button
              id={resultOptionId(resultKey)}
              key={result.id}
              ref={(node) => {
                if (node) resultRefs.current.set(resultKey, node);
                else resultRefs.current.delete(resultKey);
              }}
              type="button"
              className={`objective-search-result objective-search-panel-result ${active ? "is-active" : ""}`}
              role="option"
              aria-selected={active}
              data-palette-index={index}
              onClick={() => { void selectRailResult(group.panelId, result); }}
            >
              <PaletteRailIcon icon={result.icon ?? panelIcon} />
              {/* 패널 결과는 두 줄이다 — 제목 아래에 부제(경로·태그)가 조용한 보조로 서고,
                  제목과 같은 부제(파일명 = 상대 경로)는 반복하지 않는다. */}
              <span className="objective-search-result-text">
                <strong>{highlightText(result.title, tokens)}</strong>
                {panelSubtitle(result) ? <small>{highlightText(panelSubtitle(result)!, tokens)}</small> : null}
              </span>
              {result.machine ? <MachineChip server={result.machine.server} lead={result.machine.lead === true} /> : null}
              <span className="objective-search-panel-open">{t("chrome.objectiveRecordSearch.open")}</span>
            </button>
          );
        })}
      </section>
    );
  });

  // info 행만 돌아온 패널 결과(상한 표식 등)는 선택 대상은 아니어도 보여야 한다 — 감추면 「검색이
  // 끝까지 가지 못했다」는 표식이 「일치 없음」으로 둔갑한다.
  const hasResults = resultCount > 0 || railSearchGroups.length > 0;

  return (
    <PopupPortal open layerId={layerId} mode="modal" blocking>
      <div ref={overlayRef} className="objective-search-overlay">
        <section
        ref={cardRef}
        className="objective-search-card"
        role="dialog"
        aria-modal="true"
        aria-label={t("chrome.objectiveRecordSearch.quickSearchDialog")}
        tabIndex={-1}
        onKeyDown={handleKeyDown}
        onPointerMove={onPalettePointerMove}
      >
        {preview ? <div className="palette-preview">
          <button type="button" autoFocus onClick={back}>‹ {language === "ko" ? "찾기" : "Find"} {shortcutCommandLabel("console.search-objectiveRecords")}</button>
          <h3>{preview.label} <MachineChip server={preview.server} /></h3>
          {preview.at ? <small>{new Date(preview.at).toLocaleString(language)}</small> : null}
          {preview.previous ? <p>{preview.previous}</p> : null}
          <p className={preview.person ? "is-person" : "is-reply"}>{highlightText(preview.text, tokens)}</p>
          {preview.next ? <p>{preview.next}</p> : null}
          <button type="button" onClick={() => {
            if (preview.kind === "admiral") selectAdmiral();
            else if (preview.kind === "commodore") selectCommodore(preview.id);
            else if (preview.kind === "taskforce") selectTaskforce(preview.id);
            else {
              const row = findRecord(preview.id)?.record;
              if (row) selectEntry(row.commodoreId, row.id, row.parentObjectiveId ?? row.id);
            }
          }}>{language === "ko" ? "대화 열기" : "Open conversation"} ›</button>
        </div> : <>
        <div className="objective-search-field">
          <SearchIcon />
          <input
            ref={inputRef}
            id="objective-search-input"
            type="search"
            value={text}
            onChange={(event) => handleInputChange(event.target.value)}
            placeholder={placeholder}
            autoComplete="off"
            role="combobox"
            aria-expanded={true}
            aria-controls={LISTBOX_ID}
            aria-activedescendant={activeOptionId}
            aria-autocomplete="list"
            spellCheck={false}
          />
        </div>
        <div className="palette-scope">
          {many ? <span>{language === "ko" ? "함대 전체" : "All machines"}</span> : <span />}
          <button type="button" className="palette-switch" onClick={() => {
            previousFocusRef.current = null;
            closeObjectiveSearch();
            navigate({ pathname: "/objectives", search: window.location.search });
            openSettingsSurface(undefined, { searchQuery: text });
          }}>{language === "ko" ? "설정 검색" : "Search settings"}</button>
        </div>
        <div id={LISTBOX_ID} className="objective-search-results" data-nav={navigation} role="listbox" aria-label={t("chrome.objectiveRecordSearch.objectiveRecordResults")} onFocus={onResultFocus}>
          {!hasResults ? (
            <p className="objective-search-empty">
              {emptyMessage}
            </p>
          ) : (
            <>
              {renderRailGroups(true)}
              {admiralRow ? (() => {
                const index = exactCount + (primaryIndexByKey.get(admiralRow.key) ?? 0);
                const active = index === clampedSelectedIndex;
                const starState = admiralSnapshot.state?.star.state ?? "idle";
                const activity = admiralSnapshot.state?.run.step ?? null;
                const attentionTone = admiralSnapshot.state?.run.phase === "error" || admiralSnapshot.state?.star.reason === "admiral_turn_error" ? "coral" : "warn";
                return (
                  <div key={admiralRow.key}>
                    <button
                      id={resultOptionId(admiralRow.key)}
                      ref={(node) => {
                        if (node) resultRefs.current.set(admiralRow.key, node);
                        else resultRefs.current.delete(admiralRow.key);
                      }}
                      type="button"
                      className={`objective-search-result objective-search-commodore-row${active ? " is-active" : ""}`}
                      role="option"
                      aria-selected={active}
                      data-palette-index={index}
                      onClick={selectAdmiral}
                    >
                      <span className="objective-search-commodore-mark">
                        <AdmiralAvatar
                          state={starState}
                          activity={activity}
                          attentionTone={attentionTone}
                          size={20}
                          decorative
                        />
                      </span>
                      <span className="objective-search-result-text">
                        <strong>{highlightText(admiralRow.label, tokens)}</strong>
                      </span>
                      {starState === "working" ? (
                        <span className="objective-search-status is-running">
                          {admiralT("admiral.statusLine.working")}
                        </span>
                      ) : starState === "attention" ? (
                        <span className="objective-search-status is-awaiting">
                          {admiralT("admiral.statusLine.attention")}
                        </span>
                      ) : starState === "complete" ? (
                        <span className="objective-search-status">
                          {admiralT("admiral.statusLine.complete")}
                        </span>
                      ) : null}
                    </button>
                    {commodoreRows.length > 0 && !feedRow ? <div className="objective-search-group-sep" aria-hidden="true" /> : null}
                  </div>
                );
              })() : null}
              {feedRow ? (() => {
                const index = exactCount + (primaryIndexByKey.get(feedRow.key) ?? 0);
                const active = index === clampedSelectedIndex;
                return (
                  <div key={feedRow.key}>
                    <button
                      id={resultOptionId(feedRow.key)}
                      ref={(node) => {
                        if (node) resultRefs.current.set(feedRow.key, node);
                        else resultRefs.current.delete(feedRow.key);
                      }}
                      type="button"
                      className={`objective-search-result objective-search-commodore-row${active ? " is-active" : ""}`}
                      role="option"
                      aria-selected={active}
                      data-palette-index={index}
                      onClick={selectFleetFeed}
                    >
                      <span className="objective-search-commodore-mark"><FleetFeedGlyph size={18} /></span>
                      <span className="objective-search-result-text">
                        <strong>{highlightText(feedRow.label, tokens)}</strong>
                      </span>
                      <span className="objective-search-status">{feedText(language)("hint")}</span>
                    </button>
                    {commodoreRows.length > 0 ? <div className="objective-search-group-sep" aria-hidden="true" /> : null}
                  </div>
                );
              })() : null}
              {commodoreRows.map((row) => {
                const resultKey = `commodore:${row.commodoreId}`;
                const index = exactCount + (primaryIndexByKey.get(resultKey) ?? 0);
                const active = index === clampedSelectedIndex;
                // 아바타와 문구는 같은 마크를 함께 읽는다. 문구는 그 마크가 실행 중이거나
                // 사령관 자신이 턴 중(목록의 run.phase)일 때만 '작업 중'이고, 그 밖에는 비운다.
                const groupMark = commodoreMarks.get(row.commodoreId) ?? "idle";
                const working = commodorePaletteWorking(groupMark, commodoreRunPhase.get(row.commodoreId) ?? null);
                // 소속 섹션 칩 — 대화창(SpeakerName)과 같은 출처(사이드바 배치 스토어 + 사령관 아바타 톤)를 읽는다.
                const section = commodoreSectionName(sidebar, row.commodoreId);
                const look = section ? resolveMongleLook(avatarBook, commodoreAvatarKey(row.commodoreId)) : null;
                const sectionTone = look ? look.tone ?? mongleBase(look.base).tone : null;
                return (
                  <MachineScope key={resultKey} machine={row.server}>
                    <button
                      id={resultOptionId(resultKey)}
                      ref={(node) => {
                        if (node) resultRefs.current.set(resultKey, node);
                        else resultRefs.current.delete(resultKey);
                      }}
                      type="button"
                      className={`objective-search-result objective-search-commodore-row${active ? " is-active" : ""}`}
                      role="option"
                      aria-selected={active}
                      data-palette-index={index}
                      onClick={() => selectCommodore(row.commodoreId)}
                    >
                      <span className="objective-search-commodore-mark">
                        <CommodoreAvatar commodoreId={row.commodoreId} state={groupMark} size={18} label={row.label} decorative />
                      </span>
                      <span className="objective-search-result-text">
                        {section ? (
                          <span className={`objective-search-section-tag${sectionTone ? ` is-tone-${sectionTone}` : ""}`} title={section}>
                            {section}
                          </span>
                        ) : null}
                        <strong>{highlightText(row.label, tokens)}</strong>
                        <MachineChip server={row.server} />
                        <span className="objective-search-sr-only">{t("chrome.objectiveRecordSearch.roleCommodore")}</span>
                      </span>
                      {/* 유휴 행은 문구를 두지 않는다. */}
                      {many && !reachable.has(row.server) ? (
                        <span className="objective-search-status">{t("fleet.disconnected")}</span>
                      ) : working ? (
                        <span className="objective-search-status is-running">
                          {t("chrome.objectiveRecordSearch.commodoreWorking")}
                        </span>
                      ) : null}
                    </button>
                  </MachineScope>
                );
              })}
              {taskforceRows.map(({ taskforce, key }) => {
                const index = exactCount + (primaryIndexByKey.get(key) ?? 0);
                const active = index === clampedSelectedIndex;
                return <button
                  id={resultOptionId(key)}
                  key={key}
                  ref={(node) => {
                    if (node) resultRefs.current.set(key, node);
                    else resultRefs.current.delete(key);
                  }}
                  type="button"
                  className={`objective-search-result${active ? " is-active" : ""}`}
                  role="option"
                  aria-selected={active}
                  data-palette-index={index}
                  onClick={() => selectTaskforce(taskforce.id)}
                >
                  <TaskforceStack members={taskforce.members} />
                  <span className="objective-search-result-text"><strong>{highlightText(taskforce.name, tokens)}</strong></span>
                  <span className="objective-search-status">{taskforceT(language)("taskforce.title")}</span>
                </button>;
              })}
              {renderRailGroups(false)}
              {/* 명령은 결과 뒤에 한 목록으로 잇는다 — 섹션 제목 없이, 각 묶음 안의 점수 순서 그대로. */}
              {commandRows.map((row, position) => {
                const { command } = row.scored;
                const index = exactCount + primaryCount + railRestCount + position;
                const active = index === clampedSelectedIndex;
                const isRenaming = renameTarget?.rowKey === row.key;
                if (isRenaming) {
                  return (
                    <div
                      id={resultOptionId(row.key)}
                      key={row.key}
                      className="objective-search-result is-active is-renaming"
                      role="option"
                      aria-selected={true}
                      data-palette-index={index}
                    >
                      <PaletteCommandGlyph command={command} />
                      <span className="objective-search-result-text">
                        <PaletteInlineRenameInput
                          currentTitle={renameTarget.currentTitle}
                          ariaLabel={t("sidebar.chip.renameAria", { title: renameTarget.currentTitle })}
                          cancelRef={cancelRenameRef}
                          onCommit={commitPaletteRename}
                          onCancel={cancelPaletteRename}
                        />
                      </span>
                    </div>
                  );
                }
                return (
                  <button
                    id={resultOptionId(row.key)}
                    key={row.key}
                    ref={(node) => {
                      if (node) resultRefs.current.set(row.key, node);
                      else resultRefs.current.delete(row.key);
                    }}
                    type="button"
                    className={`objective-search-result${active ? " is-active" : ""}${command.danger ? " is-danger" : ""}`}
                    role="option"
                    aria-selected={active}
                    data-palette-index={index}
                    onClick={() => runCommand(command, row.key)}
                  >
                    <PaletteCommandGlyph command={command} />
                    <span className="objective-search-result-text">
                      <strong>{highlightIndices(command.label, row.scored.matchedIndices)}</strong>
                    </span>
                    {command.current ? <span className="objective-search-theater">{t("chrome.objectiveRecordSearch.current")}</span> : null}
                    {command.shortcut ? <span className="objective-search-shortcut">{chordKeyLabels(resolveShortcutChords(command.shortcut)[0] ?? "").map((key, keyIndex) => <kbd key={`${keyIndex}:${key}`}>{key}</kbd>)}</span> : null}
                  </button>
                );
              })}
            </>
          )}
        </div>
        </>}
        {/* 단축키 안내 줄은 그리지 않는다 — 키보드 조작 문구는 보조기기에만 남긴다. */}
        <p className="objective-search-sr-only">{t("chrome.objectiveRecordSearch.legendMove")} ↑↓ · {t("chrome.objectiveRecordSearch.legendOpen")} Enter · {t("chrome.objectiveRecordSearch.legendClose")} Esc</p>
        </section>
      </div>
    </PopupPortal>
  );
}

interface PaletteSelection {
  /** 이 선택을 한 질의. 질의가 바뀌면 선택은 맨 앞 행으로 돌아간다. */
  readonly query: string;
  readonly key: string;
  /** 사람이 직접 옮겼다. */
  readonly moved: boolean;
}

type PrimaryRow =
  | { readonly kind: "feed"; readonly label: string; readonly key: string }
  | { readonly kind: "admiral"; readonly label: string; readonly key: string }
  | { readonly kind: "taskforce"; readonly taskforce: TaskforceSummary; readonly key: string }
  | { readonly kind: "commodore"; readonly commodoreId: string; readonly key: string };

interface PaletteRenameTarget {
  readonly objectiveId: string;
  readonly server: ServerStore | null;
  readonly currentTitle: string;
  readonly rowKey: string;
}

/**
 * 팔레트 행 인라인 이름 편집 — 사이드바·목표 패널과 같은 `useInlineRename`과 입력 스타일을 재사용한다.
 * Enter 확정·Esc 취소(팔레트 유지)·blur 확정을 따르며, 조합 중(IME) Enter는 확정으로 삼키지 않는다.
 */
function PaletteInlineRenameInput({
  currentTitle,
  ariaLabel,
  cancelRef,
  onCommit,
  onCancel,
}: {
  readonly currentTitle: string;
  readonly ariaLabel: string;
  readonly cancelRef: { current: boolean };
  readonly onCommit: (nextTitle: string, via: "enter" | "blur") => void;
  readonly onCancel: () => void;
}) {
  const commitViaRef = useRef<"enter" | "blur">("blur");
  const rename = useInlineRename({
    currentTitle,
    onCommit: (next) => {
      if (cancelRef.current) return;
      onCommit(next, commitViaRef.current);
    },
  });
  useEffect(() => {
    rename.begin();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      cancelRef.current = true;
      rename.cancel();
      onCancel();
      return;
    }
    if (event.key === "Enter") {
      commitViaRef.current = "enter";
    }
    rename.handleKeyDown(event);
  };
  return (
    <input
      className="side-bar-chip-rename-input"
      ref={rename.inputRef}
      value={rename.draftTitle}
      maxLength={MAX_TITLE}
      aria-label={ariaLabel}
      onChange={(event) => rename.setDraftTitle(event.target.value)}
      onKeyDown={handleKeyDown}
      onKeyUp={(event) => event.stopPropagation()}
      onBlur={() => {
        if (cancelRef.current) return;
        commitViaRef.current = "blur";
        rename.handleBlur();
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    />
  );
}

function clampIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  return Math.max(0, Math.min(index, length - 1));
}

function panelSubtitle(result: { readonly title: string; readonly subtitle?: string | null }): string | null {
  const subtitle = result.subtitle?.trim();
  return subtitle && subtitle !== result.title.trim() ? subtitle : null;
}

function resultOptionId(resultKey: string): string {
  return `objective-search-option-${domIdPart(resultKey)}`;
}

function commandResultKey(commandId: string): string {
  return `command:${commandId}`;
}

function railResultKey(panelId: string, resultId: string): string {
  return `panel:${panelId}:${resultId}`;
}

/**
 * 사령관 행 문구의 '작업 중' — 같은 행 아바타의 묶음 마크가 실행 중이거나 사령관 자신이 턴 중일 때만 참이다.
 * 대기(awaiting) 등 다른 신호는 넣지 않는다. 거짓이면 행은 상태 문구를 두지 않는다.
 */
function commodorePaletteWorking(groupMark: MongleState, commodoreRunPhase: string | null): boolean {
  return groupMark === "running" || commodoreRunPhase === "turn";
}

const NO_MARKS: ReadonlyMap<string, MongleState> = new Map();

/** 사령관 행 아바타의 얼굴 — 그 사령관의 지휘관 중 가장 급한 활동 하나만 말한다(실행 중 > 대기, 그 밖은 쉼이라 싣지 않는다). */
function readCommodoreMarks(states: readonly FleetRow<ConsoleState>[], idleArrivalIds: ReadonlySet<string>): ReadonlyMap<string, MongleState> {
  const marks = new Map<string, MongleState>();
  for (const { item } of states) {
    for (const record of item.objectiveRecords) {
      if (!record.theaterId || marks.get(record.commodoreId) === "running") continue;
      const display = resolveObjectiveDisplayActivity({ activity: resolveObjectiveActivity(record, item.objectiveRecordRuntime), objectiveId: record.id, idleArrivalIds });
      if (display === "running" || display === "awaiting") marks.set(record.commodoreId, display);
    }
  }
  return marks;
}

function railGroupHeadingId(panelId: string): string {
  return `objective-search-heading-panel-${domIdPart(panelId)}`;
}

function domIdPart(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, "-");
}

function highlightText(text: string, tokens: readonly string[]): ReactNode {
  if (tokens.length === 0) return text;
  const segments: ReactNode[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    const match = findNextToken(text, tokens, cursor);
    if (!match) {
      segments.push(text.slice(cursor));
      break;
    }
    if (match.start > cursor) segments.push(text.slice(cursor, match.start));
    segments.push(<mark key={`${match.start}-${match.end}`}>{text.slice(match.start, match.end)}</mark>);
    cursor = match.end;
  }
  return segments;
}

function findNextToken(text: string, tokens: readonly string[], startAt: number): { readonly start: number; readonly end: number } | null {
  const lowerText = text.toLocaleLowerCase();
  let best: { readonly start: number; readonly end: number } | null = null;
  for (const token of tokens) {
    const start = lowerText.indexOf(token, startAt);
    if (start === -1) continue;
    if (!best || start < best.start) best = { start, end: start + token.length };
  }
  return best;
}

function SearchIcon() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="m14.2 14.2 3 3M8.9 15.2a6.3 6.3 0 1 1 0-12.6 6.3 6.3 0 0 1 0 12.6Z" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}
