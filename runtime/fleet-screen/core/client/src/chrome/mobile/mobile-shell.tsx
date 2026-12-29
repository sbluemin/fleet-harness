import { pluginRuntimeState } from "../../../../../features/execution/client/objective-activity.js";
import { publishConversationClusters, publishConversationSubject } from "../../../../../features/workspace/client/conversation/conversation-slots.js";
import { useObjectiveClusters } from "../../../../../features/workspace/client/objective-clusters.js";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";

import type { ConsoleTheme } from "@fleet-console/protocol/features/settings/shared/theme";
import type { ObjectiveKindDescriptor, ObjectiveRuntimeHydration, ObjectiveRuntimeState } from "../../../../../features/execution/shared/client-contract.js";

import type { createHostCapabilities } from "../../integration/feature-capabilities.js";

import { useT } from "../../i18n/index.js";
import { standOn } from "../../integration/fleet-machines.js";
import { selectNestedBody, focusObjective, getState } from "../../integration/store.js";
import type { ObjectiveRecord, ObjectiveNotification } from "../../integration/types.js";
import { useOptionalActiveServerStore, useOptionalSlotValue } from "../../runtime/screen-context.js";
import { MobileCommandBoard } from "../../../../../features/workspace/client/command-board/command-board.js";
import { openCommanderOnPhone } from "../../../../../features/commodore/client/board.js";
import { useClaimMobileBar } from "./mobile-bar-context.js";
import { MobileIcon } from "./mobile-icons.js";
import { MOBILE_MOTION_MS, isMobileReducedMotion, spawnFrozenExitGhost } from "./mobile-motion.js";
import { MobilePluginScreen } from "./mobile-plugin-screen.js";
import { MobileSessionView } from "./mobile-session-view.js";
import { MobileTabPager, type PrimaryTabIndex } from "./mobile-tab-pager.js";
import { MobileMoreSplitRail, MobileTools } from "./mobile-tools.js";
import { getMobileDestination, setMobileDestination, setMobileMoreSelection, setMobileReturnDestination, setMobileTool, useMobileDestination, useMobileTool, type MobileDestination } from "./mobile-store.js";
import { openMobileConversation, openMobileDrawer, openMobileHome } from "./mobile-shortcut-sheet.js";
import { useConsoleState } from "../../hooks/use-store.js";
import { useRailEntries } from "../pane/pane-registry.js";
import { featuredDestinationBinding, isChipDestination, mobileHomeCommodoreId, useMobileDestinationBindings } from "./mobile-destinations.js";
import { MobileArchiveScreen } from "./mobile-archive-screen.js";
import { MobileAdmiralScreen, openMobileAdmiral } from "./mobile-admiral-screen.js";
import { MobileSearchScreen } from "./mobile-search-screen.js";
import { MobileAttentionScreen } from "./mobile-attention-screen.js";
import { MobileConversationInfo } from "./mobile-conversation-info.js";
import { MobileHome } from "./mobile-home.js";
import { MobileFoldList, MobileFoldWidth } from "./mobile-fold-list.js";
import { openMobileHomeCommodore, useMobileConsoleArrival, useMobileConsolesSeamless, useMobileFirstPaintSignal } from "./mobile-consoles.js";
import { readMobileCommodoreId, useCommodoreList, useMobileCommodoreSelection } from "../../../../../features/commodore/client/commodore-list.js";
import { openTaskforce } from "../../../../../features/commodore/client/taskforce/taskforce.js";
import { requestCommodoreCreate } from "../../../../../features/commodore/client/commodore-create-modal.js";
import { rememberArchivedTitle } from "./mobile-toast.js";
import { closeMobileObjective, readMobileObjectiveId, replaceMobileObjectiveId } from "./mobile-objective-url.js";
import "../../styles/mobile.css";
import "./mobile-transition.css";

function detailDepth(dest: MobileDestination): number {
  if (dest.kind === "search" && dest.scope === "archive") return 2;
  if (dest.kind === "plugin" && dest.entryId !== "commodore") return 2;
  if (dest.kind === "attention" || dest.kind === "command-board" || dest.kind === "archive" || dest.kind === "search") return 1;
  return 0;
}

function detailIdentity(dest: MobileDestination, serverKey: string): string | null {
  if (dest.kind === "attention") return `${serverKey}:attention`;
  if (dest.kind === "command-board") return `${serverKey}:command-board:${dest.commodoreId ?? ""}`;
  if (dest.kind === "archive") return `${serverKey}:archive`;
  if (dest.kind === "search") return `${serverKey}:search:${dest.scope ?? "all"}`;
  if (dest.kind === "plugin" && dest.entryId !== "commodore") return `${serverKey}:plugin:${dest.entryId}`;
  return null;
}

/**
 * `/objectives` 안의 화면. 홈은 대화 목록이고 — 열린 Objective이 `?op=` 한 곳에 있으면 그 Objective 화면이 홈 자리에 선다.
 * 그 밖의 화면(확인 필요, 검색, 플러그인 목록, 플러그인이 올린 목적지)은 고른 목적지가 정한다. 다른 목적지로 갔다 돌아와도
 * 열린 Objective은 그 자리에 그대로 있다.
 */
export function MobileShell({ objectiveRecords, activeObjectiveId, objectiveRecordRuntime, objectiveRecordRuntimeHydration, objectiveRecordNotifications: _objectiveRecordNotifications, theme, language, objectiveRecordKinds, capabilities, onSelectObjective, onCloseObjective }: {
  readonly objectiveRecords: readonly ObjectiveRecord[];
  readonly activeObjectiveId: string | null;
  readonly objectiveRecordRuntime: Readonly<Record<string, ObjectiveRuntimeState>>;
  readonly objectiveRecordRuntimeHydration: ObjectiveRuntimeHydration;
  readonly objectiveRecordNotifications: Readonly<Record<string, ObjectiveNotification>>;
  readonly theme: ConsoleTheme;
  readonly language: "en" | "ko";
  readonly objectiveRecordKinds: readonly ObjectiveKindDescriptor[];
  readonly capabilities: ReturnType<typeof createHostCapabilities>;
  readonly onSelectObjective: (objectiveId: string | null) => void;
  readonly onCloseObjective: (objectiveId: string) => void;
}) {
  const t = useT();
  const activeTool = useMobileTool();
  const destination = useMobileDestination();
  const consoleState = useConsoleState();
  const commodores = useCommodoreList();
  // 심리스 콘솔 도착(계약 6절·r1) — 문서 적재 때 실려 온 사령관(·목표)을 한 번 연다.
  useMobileConsoleArrival();
  const seamless = useMobileConsolesSeamless();
  const activeServerStore = useOptionalActiveServerStore();
  const activeServerStatus = useOptionalSlotValue(activeServerStore?.connection.status ?? null, null);
  const activeServerOffline = activeServerStatus === "reconnecting" || activeServerStatus === "closed";
  const activeServerKey = activeServerStore?.id ?? "__standalone__";
  const showHome = commodores.length > 0 || seamless || activeServerOffline;
  const [trackedServerKey, setTrackedServerKey] = useState(activeServerKey);
  const [selectedObjectiveId, setSelectedObjectiveId] = useState(() => readMobileObjectiveId());
  const effectiveSelectedObjectiveId = trackedServerKey === activeServerKey ? selectedObjectiveId : readMobileObjectiveId();
  if (trackedServerKey !== activeServerKey) {
    setTrackedServerKey(activeServerKey);
    if (selectedObjectiveId !== effectiveSelectedObjectiveId) {
      setSelectedObjectiveId(effectiveSelectedObjectiveId);
    }
  }
  const selectedObjective = objectiveRecords.find((objectiveRecord) => objectiveRecord.id === effectiveSelectedObjectiveId) ?? null;
  // 지휘관 화면은 고른 구성원의 본문을 보인다 — 데스크톱 지휘관 패널과 같은 원천(코어의 부모 관계 + 본문 선택)이다.
  const chosenBody = selectedObjective ? consoleState.nestedBodySelection[selectedObjective.id] : undefined;
  const bodyNode = chosenBody && selectedObjective
    ? consoleState.nestedObjectiveRecords.find((candidate) => candidate.id === chosenBody && candidate.parentObjectiveId === selectedObjective.id) ?? null
    : null;

  useEffect(() => {
    const onPopState = () => {
      const objectiveId = readMobileObjectiveId();
      setSelectedObjectiveId(objectiveId);
      onSelectObjective(objectiveId);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [onSelectObjective]);

  // 주소의 `?op=`가 없는 Objective을 가리키면 목록으로 돌린다 — 단 Objective 목록이 아직 오기 전이면 새로고침이 보던 대화를 잃지 않게 기다린다.
  const objectiveRecordsHydrated = consoleState.objectiveRecordsHydrated;
  useEffect(() => {
    if (effectiveSelectedObjectiveId === null || selectedObjective || !objectiveRecordsHydrated) return;
    // 그 대화의 정보 화면이 서 있었으면(완료로 지휘관이 보관됨 등) 함께 접는다 — 주소에 `?dest=info`가 남으면 다음 뒤로가 아무 일 없이 소모된다.
    if (getMobileDestination().kind === "info") setMobileDestination({ kind: "home" });
    replaceMobileObjectiveId(null);
    setSelectedObjectiveId(null);
    onSelectObjective(null);
  }, [onSelectObjective, objectiveRecordsHydrated, selectedObjective, effectiveSelectedObjectiveId]);

  useEffect(() => {
    if (!selectedObjective) return;
    onSelectObjective(selectedObjective.id);
  }, [onSelectObjective, selectedObjective]);

  // 열린 Objective은 데스크톱 대화 칸의 주인과 같은 자리(`conversation-slots`)에 선다 — 구성원 탭 같은 대화 탭(대화 정보 화면이 읽는다)이
  // 이 주인과 묶음을 읽는다.
  const clusters = useObjectiveClusters();
  useEffect(() => { publishConversationClusters(clusters); }, [clusters]);
  useEffect(() => { publishConversationSubject(selectedObjective); }, [selectedObjective]);
  useEffect(() => () => publishConversationSubject(null), []);

  const closeObjectiveRef = useRef<(objectiveId: string) => void>(() => undefined);
  const closeObjective = (objectiveId: string) => {
    // Leave the session immediately so Close is not stuck on a disposing terminal, then
    // dispose through the same host path the canvas and palette already use.
    // 보관 뒤에는 대화 목록으로 돌아간다 — 홈이 목록이라 다음 Objective을 대신 열지 않는다.
    // 정보 화면에서 보관해도 대화 목록(홈)으로 돌아간다.
    if (destination.kind === "info") setMobileDestination({ kind: "home" });
    replaceMobileObjectiveId(null);
    setSelectedObjectiveId(null);
    onSelectObjective(null);
    onCloseObjective(objectiveId);
  };
  closeObjectiveRef.current = closeObjective;
  const selectedIdForCallbacks = selectedObjective?.id ?? null;
  const handleActivateSelected = useCallback(() => {
    if (selectedIdForCallbacks) onSelectObjective(selectedIdForCallbacks);
  }, [onSelectObjective, selectedIdForCallbacks]);
  const handleCloseSelected = useCallback(() => {
    if (selectedIdForCallbacks) closeObjectiveRef.current(selectedIdForCallbacks);
  }, [selectedIdForCallbacks]);

  // r7 — 실제 compact 화면이 커밋된 뒤 셸에 한 번 알린다(빈 MobileEmptyHome 상태에서는 보내지 않는다).
  const paintedKind = destination.kind === "plugin"
    ? destination.entryId === "commodore" ? "commodore" as const : "other" as const
    : destination.kind === "home" || destination.kind === "info"
      ? selectedObjective ? "objective" as const : "home" as const
      : "other" as const;
  const hasGenuineContent = destination.kind !== "home"
    || selectedObjective !== null
    || showHome
    || consoleState.bootstrapped;
  useMobileFirstPaintSignal({ ready: hasGenuineContent, kind: paintedKind });

  const commodorePage = destination.kind === "plugin" && destination.entryId === "commodore";
  const admiralPage = destination.kind === "admiral";
  const taskforcePage = destination.kind === "taskforce";
  const selectedCommodoreId = useMobileCommodoreSelection();
  const bindings = useRailEntries();
  const shownDestinations = useMobileDestinationBindings(bindings, mobileHomeCommodoreId());
  const featuredDestination = featuredDestinationBinding(shownDestinations);
  const moreDestinationIds = useMemo(
    () => new Set(
      shownDestinations
        .filter((binding) => binding !== featuredDestination && isChipDestination(binding))
        .map((binding) => binding.entry.id),
    ),
    [featuredDestination, shownDestinations],
  );
  const isSplit = useContext(MobileFoldWidth) !== null;
  const showNav = isSplit ? true : (!activeTool && (destination.kind === "home" || destination.kind === "plugins" || commodorePage || admiralPage));
  const conversation = commodorePage || admiralPage || (destination.kind === "home" && selectedObjective !== null) || (isSplit && taskforcePage);
  const split = isSplit;
  const owner = destination.kind === "plugin" ? destination.params?.commodoreId : selectedObjective?.commodoreId;
  const isNonMenuPluginDetail = destination.kind === "plugin"
    && destination.entryId !== "commodore"
    && !moreDestinationIds.has(destination.entryId);

  // 2분할에서는 확인 필요·보관함·지휘판·검색·더보기 메뉴에 노출되는 플러그인 목적지만 더보기 탭 우측 임베드 화면으로 승격해
  // 좌측 메뉴 강조와 하단 3탭 고정을 일관되게 유지한다. 미시작 목표 등 비메뉴 목적지는 params와 함께 우측 상세 층에 보존한다.
  useEffect(() => {
    if (!isSplit) return;
    if (activeTool?.kind === "rail") {
      setMobileMoreSelection(`rail:${activeTool.id}`);
      setMobileTool(null);
      setMobileDestination({ kind: "plugins" });
      return;
    }
    if (destination.kind === "attention") {
      setMobileMoreSelection("core:attention");
      setMobileDestination({ kind: "plugins" });
    } else if (destination.kind === "archive") {
      setMobileMoreSelection("core:archive");
      setMobileDestination({ kind: "plugins" });
    } else if (destination.kind === "command-board") {
      setMobileMoreSelection("core:command-board");
      setMobileDestination({ kind: "plugins" });
    } else if (destination.kind === "search") {
      setMobileMoreSelection(destination.scope === "archive" ? "core:search:archive" : "core:search");
      setMobileDestination({ kind: "plugins" });
    } else if (destination.kind === "plugin" && destination.entryId !== "commodore" && moreDestinationIds.has(destination.entryId)) {
      setMobileMoreSelection(`dest:${destination.entryId}`);
      setMobileDestination({ kind: "plugins" });
    }
  }, [activeTool, destination, isSplit, moreDestinationIds]);

  // ── Primary 3-tab index & keep-mounted neighbor state ───────────────────
  const infoOpen = destination.kind === "info" && selectedObjective !== null;
  const currentDetailKey = isSplit && !isNonMenuPluginDetail ? null : detailIdentity(destination, activeServerKey);
  const currentDetailDepth = isSplit && !isNonMenuPluginDetail ? 0 : detailDepth(destination);

  const livePrimaryTab: PrimaryTabIndex | null = showNav
    ? (destination.kind === "plugins" ? 2 : conversation || infoOpen || (isSplit && isNonMenuPluginDetail) ? 1 : 0)
    : infoOpen
      ? 1
      : activeTool !== null && destination.kind === "plugins"
        ? 2
        : null;

  const lastPrimaryTabRef = useRef<PrimaryTabIndex>(livePrimaryTab ?? 0);
  if (livePrimaryTab !== null) lastPrimaryTabRef.current = livePrimaryTab;
  const activeTab: PrimaryTabIndex = livePrimaryTab ?? lastPrimaryTabRef.current;

  const [dragNeighborTab, setDragNeighborTab] = useState<PrimaryTabIndex | null>(null);
  const [visitedTabs, setVisitedTabs] = useState<ReadonlySet<PrimaryTabIndex>>(() => new Set([activeTab]));
  useEffect(() => {
    setVisitedTabs((prev) => (prev.has(activeTab) ? prev : new Set(prev).add(activeTab)));
  }, [activeTab]);
  useEffect(() => {
    setVisitedTabs(new Set([activeTab]));
    setDragNeighborTab(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset keep-mounted tabs cleanly on server change
  }, [activeServerKey]);

  // ── Bottom nav live indicator sync (zero React re-renders during drag) ──
  const navRef = useRef<HTMLElement>(null);
  const handleDragProgress = useCallback((progress: number | null) => {
    const nav = navRef.current;
    if (!nav) return;
    if (progress === null) {
      nav.classList.remove("is-scrubbing");
      nav.style.setProperty("--m-nav-index", String(lastPrimaryTabRef.current));
      return;
    }
    nav.classList.add("is-scrubbing");
    nav.style.setProperty("--m-nav-index", progress.toFixed(4));
  }, []);

  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    nav.classList.remove("is-scrubbing");
    nav.style.setProperty("--m-nav-index", String(activeTab));
  }, [activeTab, showNav]);

  const handleSelectPrimaryTab = useCallback((tab: PrimaryTabIndex): boolean => {
    if (tab === 0) {
      openMobileHome();
      return true;
    }
    if (tab === 2) {
      setMobileDestination({ kind: "plugins" });
      return true;
    }
    // Tab 1 (Conversation): only commit when an objective or commodore is already selected;
    // otherwise preserve existing behavior (open drawer without silently inventing a recipient).
    if (readMobileObjectiveId() !== null || readMobileCommodoreId() !== null) {
      openMobileConversation();
      return true;
    }
    openMobileDrawer();
    return false;
  }, []);

  // ── Detail push/pop transition tracking (frozen-clone exit avoids ghost back-layers) ─
  const detailNode: ReactNode = currentDetailKey === null ? null
    : destination.kind === "attention" ? <MobileAttentionScreen key={activeServerKey} />
    : destination.kind === "command-board" ? <MobileCommandBoardScreen key={activeServerKey} commodoreId={destination.commodoreId ?? null} />
    : destination.kind === "archive" ? <MobileArchiveScreen key={activeServerKey} state={consoleState} />
    : destination.kind === "search" ? <MobileSearchScreen key={`${activeServerKey}:${destination.scope ?? "all"}`} state={consoleState} scope={destination.scope} onBack={() => setMobileDestination(destination.scope === "archive" ? { kind: "archive" } : { kind: "home" })} />
    : destination.kind === "plugin" ? <MobilePluginScreen key={`${activeServerKey}:${destination.entryId}`} entryId={destination.entryId} theme={theme} language={language} />
    : null;

  const stageRef = useRef<HTMLDivElement>(null);
  const detailLayerRef = useRef<HTMLDivElement>(null);
  const detailGhostCancelRef = useRef<(() => void) | null>(null);
  const committedDetailRef = useRef<{ readonly key: string | null; readonly depth: number; readonly serverKey: string }>({
    key: currentDetailKey,
    depth: currentDetailDepth,
    serverKey: activeServerKey,
  });
  const latestDetailRef = useRef<{ readonly key: string | null; readonly depth: number; readonly serverKey: string }>({
    key: currentDetailKey,
    depth: currentDetailDepth,
    serverKey: activeServerKey,
  });
  latestDetailRef.current = { key: currentDetailKey, depth: currentDetailDepth, serverKey: activeServerKey };

  // Purely derived from committed state (never mutating refs or calling setState during render).
  const committedDetail = committedDetailRef.current;
  const sameDetailServer = committedDetail.serverKey === activeServerKey;
  const detailEnterMode: "push" | "pop" | "none" = !sameDetailServer || currentDetailKey === null || committedDetail.key === currentDetailKey
    ? "none"
    : committedDetail.key !== null && currentDetailDepth < committedDetail.depth
      ? "pop"
      : "push";
  const [baseReturning, setBaseReturning] = useState(false);

  // Spawn frozen exit ghost cleanly in layout cleanup right before detail layer unmounts on pop.
  useLayoutEffect(() => {
    const layer = detailLayerRef.current;
    const stage = stageRef.current;
    const prev = committedDetailRef.current;
    committedDetailRef.current = { key: currentDetailKey, depth: currentDetailDepth, serverKey: activeServerKey };

    if (prev.serverKey !== activeServerKey) {
      detailGhostCancelRef.current?.();
      detailGhostCancelRef.current = null;
      setBaseReturning(false);
    } else if (prev.key !== currentDetailKey) {
      const poppedToBase = prev.key !== null && currentDetailKey === null;
      const pushed = currentDetailKey !== null && (prev.key === null || currentDetailDepth >= prev.depth);
      if (pushed) {
        detailGhostCancelRef.current?.();
        detailGhostCancelRef.current = null;
        setBaseReturning(false);
      } else if (poppedToBase) {
        setBaseReturning(true);
      }
    }

    if (!currentDetailKey || !layer || !stage) return;
    const mountedKey = currentDetailKey;
    const mountedDepth = currentDetailDepth;
    const mountedServerKey = activeServerKey;
    return () => {
      const next = latestDetailRef.current;
      if (next.serverKey !== mountedServerKey) return;
      if (next.key === mountedKey) return;
      const isPop = next.key === null || next.depth < mountedDepth;
      if (!isPop) return;
      detailGhostCancelRef.current?.();
      detailGhostCancelRef.current = spawnFrozenExitGhost(
        stage,
        layer,
        "mobile-detail-layer is-pop-exit",
        MOBILE_MOTION_MS.pop,
      );
    };
  }, [currentDetailKey, currentDetailDepth, activeServerKey]);

  useEffect(() => () => {
    detailGhostCancelRef.current?.();
    detailGhostCancelRef.current = null;
  }, [activeServerKey]);

  useEffect(() => {
    if (!baseReturning) return;
    const duration = isMobileReducedMotion() ? MOBILE_MOTION_MS.reducedFade : MOBILE_MOTION_MS.pop;
    const timer = window.setTimeout(() => setBaseReturning(false), duration + 30);
    return () => window.clearTimeout(timer);
  }, [baseReturning]);

  // ── Conversation info push/pop overlay over MobileSessionView ───────────
  const infoNode: ReactNode = infoOpen && selectedObjective ? (
    <MobileConversationInfo
      key={`${activeServerKey}:${selectedObjective.id}`}
      objectiveRecord={selectedObjective}
      bodyOwner={bodyNode ?? selectedObjective}
      onArchive={() => { rememberArchivedTitle(selectedObjective.id, selectedObjective.title); closeObjective(selectedObjective.id); }}
    />
  ) : null;
  const infoLayerRef = useRef<HTMLDivElement>(null);
  const infoGhostCancelRef = useRef<(() => void) | null>(null);
  const latestInfoRef = useRef<{ readonly open: boolean; readonly hasObjective: boolean; readonly serverKey: string }>({
    open: infoOpen,
    hasObjective: selectedObjective !== null,
    serverKey: activeServerKey,
  });
  latestInfoRef.current = { open: infoOpen, hasObjective: selectedObjective !== null, serverKey: activeServerKey };

  useLayoutEffect(() => {
    const layer = infoLayerRef.current;
    const container = convWrapRef.current;
    if (infoOpen) {
      infoGhostCancelRef.current?.();
      infoGhostCancelRef.current = null;
    }
    if (!infoOpen || !layer || !container) return;
    const mountedServerKey = activeServerKey;
    return () => {
      const next = latestInfoRef.current;
      if (next.serverKey !== mountedServerKey) return;
      if (next.open || !next.hasObjective) return;
      infoGhostCancelRef.current?.();
      infoGhostCancelRef.current = spawnFrozenExitGhost(
        container,
        layer,
        "mobile-info-layer is-exit",
        MOBILE_MOTION_MS.pop,
      );
    };
  }, [infoOpen, activeServerKey]);

  useEffect(() => () => {
    infoGhostCancelRef.current?.();
    infoGhostCancelRef.current = null;
  }, [activeServerKey]);

  // ── Tab 1 sub-transition (Commodore <-> Objective) & Fold right-pane swap ─
  const convIdentity = admiralPage
    ? "admiral"
    : selectedObjective
      ? `obj:${selectedObjective.id}`
      : (owner ?? selectedCommodoreId) ? `cm:${owner ?? selectedCommodoreId}` : "empty";
  const convWrapRef = useRef<HTMLDivElement>(null);
  const prevConvRef = useRef<{ readonly id: string; readonly isObj: boolean; readonly serverKey: string }>({
    id: convIdentity,
    isObj: selectedObjective !== null,
    serverKey: activeServerKey,
  });
  useEffect(() => {
    const prev = prevConvRef.current;
    const isObj = selectedObjective !== null;
    prevConvRef.current = { id: convIdentity, isObj, serverKey: activeServerKey };
    if (prev.serverKey !== activeServerKey || prev.id === convIdentity || prev.id === "empty" || convIdentity === "empty") return;
    const node = convWrapRef.current;
    if (!node || typeof node.animate !== "function") return;
    const reduced = isMobileReducedMotion();
    if (reduced) {
      node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: MOBILE_MOTION_MS.reducedFade, easing: "linear" });
      return;
    }
    if (split) {
      node.animate(
        [{ transform: "translate3d(14px, 0, 0)", opacity: 0.72 }, { transform: "translate3d(0, 0, 0)", opacity: 1 }],
        { duration: 210, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
    } else if (!prev.isObj && isObj && activeTab === 1) {
      node.animate(
        [{ transform: "translate3d(100%, 0, 0)" }, { transform: "translate3d(0, 0, 0)" }],
        { duration: MOBILE_MOTION_MS.push, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
    } else if (prev.isObj && !isObj && activeTab === 1) {
      node.animate(
        [{ transform: "translate3d(-24%, 0, 0)", opacity: 0.78 }, { transform: "translate3d(0, 0, 0)", opacity: 1 }],
        { duration: MOBILE_MOTION_MS.pop, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
    }
  }, [activeServerKey, activeTab, convIdentity, selectedObjective, split]);

  const selectConversation = (id: string) => {
    const target = commodores.find((item) => item.commodoreId === id);
    if (!target) return;
    if (readMobileObjectiveId() !== null) closeMobileObjective(false);
    openMobileHomeCommodore(target);
    // 같은 목적지 안에서는 페인을 다시 마운트하지 않으므로 현재 페인의 수신자도 바꾼다.
    if (commodorePage) capabilities.rail.open("commodore", { commodoreId: id });
  };

  // ── Build the 3 primary tab panes ───────────────────────────────────────
  const homePane = showHome ? <MobileHome key={`home:${activeServerKey}`} state={consoleState} /> : <MobileEmptyHome />;

  const otherPluginMounted = (destination.kind === "plugin" && destination.entryId !== "commodore") || activeTool !== null;
  const hasCommodoreTarget = (owner ?? selectedCommodoreId) !== null;
  const mountCommodoreTab = !otherPluginMounted && hasCommodoreTarget && (
    activeTab === 1 || visitedTabs.has(1) || dragNeighborTab === 1
  );

  const conversationBody: ReactNode = admiralPage ? (
    <MobileAdmiralScreen key={`${activeServerKey}:admiral`} active={admiralPage && activeTab === 1 && currentDetailKey === null} />
  ) : selectedObjective ? (
    <>
      <div className={`mobile-session-under${infoOpen ? " is-under-info" : ""}`}>
        <MobileSessionView
          key={`${activeServerKey}:${selectedObjective.id}`}
          objectiveRecord={selectedObjective}
          theme={theme}
          language={language}
          objectiveRecordKinds={objectiveRecordKinds}
          capabilities={capabilities}
          active={activeObjectiveId === selectedObjective.id && activeTab === 1 && currentDetailKey === null}
          runtimeState={pluginRuntimeState(objectiveRecordRuntime, objectiveRecordRuntimeHydration, selectedObjective.id)}
          objectiveRecordRuntime={objectiveRecordRuntime}
          onActivate={handleActivateSelected}
          onClose={handleCloseSelected}
          bodyObjective={bodyNode ? { objectiveRecord: bodyNode, runtimeState: pluginRuntimeState(objectiveRecordRuntime, objectiveRecordRuntimeHydration, bodyNode.id), onClose: () => selectNestedBody(selectedObjective.id, null) } : null}
          covered={infoOpen}
        />
      </div>
      {/* 대화 정보는 대화 화면 위에 선다 — 아래 본문은 내려가지 않아 PTY 크기와 ⋮ 항목이 그대로다. */}
      {infoOpen ? (
        <div ref={infoLayerRef} className="mobile-info-layer is-enter">
          {infoNode}
        </div>
      ) : null}
    </>
  ) : mountCommodoreTab ? (
    // 태스크포스 뒤에 남은 대화 탭은 레일을 열어 현재 목적지를 덮어쓰면 안 된다.
    <MobilePluginScreen
      key={`${activeServerKey}:commodore`}
      entryId="commodore"
      theme={theme}
      language={language}
      active={commodorePage}
      passive
    />
  ) : (activeTab === 1 || dragNeighborTab === 1) ? (
    <div className="mobile-tab-empty-conv">
      <p>{t(isSplit ? "mobile.split.selectConversation" : "mobile.home.noCommodore")}</p>
      {!isSplit ? <button type="button" className="mobile-pill-secondary" onClick={openMobileDrawer}>{t("mobile.list.shortcutsAria")}</button> : null}
    </div>
  ) : null;

  const conversationPane = (
    <div ref={convWrapRef} className="mobile-conv-pane-wrap">
      {conversationBody}
    </div>
  );

  const mountMoreTab = activeTab === 2 || visitedTabs.has(2) || dragNeighborTab === 2 || activeTool !== null;
  const detailActive = currentDetailKey !== null;
  const morePane = mountMoreTab ? (
    <MobileTools
      key={`tools:${activeServerKey}`}
      theme={theme}
      language={language}
      active={activeTab === 2 && !detailActive}
    />
  ) : null;

  const swipeBlocked = detailActive || infoOpen || activeTool !== null || isSplit;
  const hideNavFade = showNav && (isSplit || (activeTab === 1 && (admiralPage || selectedObjective !== null || mountCommodoreTab)) || activeTab === 2);

  return (
    <main
      className="mobile-shell"
      data-active-tab={showNav ? activeTab : undefined}
      data-has-nav={showNav ? "" : undefined}
      data-nav-fade={hideNavFade ? "none" : undefined}
      data-fold-split={split ? "" : undefined}
    >
      {split ? (
        <div key="split-rail" className="mobile-split-rail-slot">
          <MobileFoldList
            key={`roster:${activeServerKey}`}
            selectedId={admiralPage ? null : (owner ?? selectedCommodoreId)}
            selectedTaskforceId={taskforcePage ? destination.id : null}
            selectedAdmiral={admiralPage}
            onSelect={selectConversation}
            onSelectTaskforce={(id) => openTaskforce(id)}
            onSelectAdmiral={openMobileAdmiral}
            hidden={activeTab === 2}
          />
          {activeTab === 2 ? <MobileMoreSplitRail key={`more:${activeServerKey}`} language={language} /> : null}
        </div>
      ) : null}
      <div key="shell-content" className="mobile-shell-content">
        <div ref={stageRef} className="mobile-shell-stage">
          <div className={`mobile-shell-base${detailActive ? " is-pushed-under" : ""}${baseReturning ? " is-pop-returning" : ""}`}>
            <MobileTabPager
              activeTab={activeTab}
              covered={detailActive}
              swipeEnabled={showNav && !swipeBlocked}
              onSelectTab={handleSelectPrimaryTab}
              onDragProgress={handleDragProgress}
              onDragTargetChange={setDragNeighborTab}
              panes={[homePane, conversationPane, morePane]}
            />
          </div>
          {detailActive ? (
            <div
              ref={detailLayerRef}
              key={currentDetailKey}
              className={`mobile-detail-layer${detailEnterMode === "push" ? " is-push-enter" : detailEnterMode === "pop" ? " is-pop-enter" : ""}`}
            >
              {detailNode}
            </div>
          ) : null}
        </div>
      </div>
      {showNav ? (
        <nav
          key="shell-nav"
          ref={navRef}
          className="mobile-primary-nav has-indicator"
          style={{ "--m-nav-index": String(activeTab) } as CSSProperties}
          aria-label={t("mobile.list.shortcutsAria")}
        >
          <span className="mobile-primary-nav-rail" aria-hidden="true">
            <span className="mobile-primary-nav-indicator" />
          </span>
          <button type="button" aria-label={t("conversation.rail.origin.home")} aria-current={activeTab === 0 ? "page" : undefined} onClick={openMobileHome}><MobileIcon name="home" /></button>
          <button type="button" aria-label={t("mobile.nav.conversation")} aria-current={activeTab === 1 ? "page" : undefined} onClick={openMobileConversation}><MobileIcon name="chat" /></button>
          <button type="button" aria-label={t("mobile.list.more")} aria-current={activeTab === 2 ? "page" : undefined} onClick={() => setMobileDestination({ kind: "plugins" })}><MobileIcon name="grid" /></button>
        </nav>
      ) : null}
    </main>
  );
}

/**
 * 모바일 지휘판 — 전체 사령관 목표를 4열 탭(시작 전 · 진행 중 · 검토 대기 · 완료)으로 보고 카드에서 바로 사령관에게 지시한다.
 */
function MobileCommandBoardScreen({ commodoreId }: { readonly commodoreId: string | null }) {
  const t = useT();
  useClaimMobileBar({
    variant: "centered",
    title: t("commandBoard.title"),
    leading: "back",
    onBack: () => setMobileDestination({ kind: "home" }),
  });
  return (
    <MobileCommandBoard
      initialCommodoreId={commodoreId}
      onOpenObjective={(item) => {
        // 돌아올 자리도 옮겨 간 머신의 화면에 적는다.
        standOn(item.server);
        setMobileReturnDestination(commodoreId ? { kind: "command-board", commodoreId } : { kind: "command-board" });
        const record = getState().objectiveRecords.find((entry) => entry.id === item.id && entry.commodoreId === item.commodoreId);
        if (record) {
          setMobileDestination({ kind: "home" });
          focusObjective(record.id);
        } else {
          setMobileDestination({ kind: "home" });
          openCommanderOnPhone(item.commodoreId, item.id);
        }
      }}
    />
  );
}

/**
 * 사령관이 하나도 없을 때의 홈 — 첫 실행 화면(S-49, 상단 막대 없음). 아직 부트스트랩 전이면 빈 화면이다.
 * 사령관이 있으면 홈은 사령관 목록이다(`MobileHome`).
 */
function MobileEmptyHome() {
  const t = useT();
  const state = useConsoleState();
  const commodores = useCommodoreList();
  const firstRun = state.bootstrapped && commodores.length === 0;
  useClaimMobileBar({ variant: "centered", title: "", leading: "back", hidden: true });
  if (!firstRun) return null;
  return (
    <section className="mobile-first-run">
      <span className="mobile-wordmark">Fleet</span>
      <p className="mobile-first-run-lead">{t("mobile.home.noCommodore")}</p>
      <button type="button" className="mobile-pill" onClick={() => requestCommodoreCreate()}><MobileIcon name="plus" size={18} />{t("sidebar.commodore.createTitle")}</button>
    </section>
  );
}
