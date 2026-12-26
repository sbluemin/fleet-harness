import { isExecutionMode } from "@fleet-console/protocol/features/objectives/shared/types";
import type { ConsoleClientCapabilities } from "./client-capabilities.js";
import type { CommodoreClientHost } from "../../../../features/commodore/shared/contracts/client.js";
import { openTheaterInbox, setTheaterInboxContext } from "../../../../features/workspace/client/theater-inbox/store.js";
import { setMobileListTheater } from "../chrome/mobile/mobile-store.js";
import { commodoreSectionLabel, readCommodoreList, selectMobileCommodore, setZoneCommodore } from "../../../../features/commodore/client/commodore-list.js";
import { isKnownTheater, resolveTheaterOwner } from "../../../../features/commodore/client/theater-owner.js";
import { getViewedCommodoreId, getViewedTheaterId, subscribeViewedTheater } from "./viewed-theater.js";
import type { PaneTarget } from "../../../../features/workspace/shared/pane.js";
import type { ExpandedSurfaceOpenRequest } from "../../../../features/workspace/shared/expanded-surface.js";
import { conversationTabId, getMobileDestination, requestMobileConversationTab, setMobileDestination, setMobileTool } from "../chrome/mobile/mobile-store.js";
import { closeMobileObjective, readMobileObjectiveId } from "../chrome/mobile/mobile-objective-url.js";
import { openMobileChoice } from "../chrome/mobile/mobile-choice-store.js";
import { getT } from "../i18n/index.js";
import { resolveConsoleLanguage } from "../../../../features/updates/client/whatsnew-i18n.js";
import { landPaneTarget, type PaneTargetBinding, type PaneTargetPorts } from "../chrome/pane/pane-target.js";
import { openPane } from "../chrome/pane/pane-store.js";
import { getViewModeSnapshot, subscribeViewMode } from "./view-mode-store.js";
import { SETTINGS_PANE_ID } from "../../../../features/settings/client/settings-entry.js";
import { openSettingsSurface } from "../../../../features/settings/client/settings-door.js";
import { createClientCapabilities } from "./http-capabilities.js";
import { openChatFile } from "./chat-file.js";
import { getScreenSlots } from "../runtime/screen-runtime.js";
import { getBoundActiveServerAccess, type ActiveServerAccess } from "../runtime/server-bucket.js";

import { loadModelRoster, readModelRoster, refreshModelRoster, rosterModelOptions, subscribeModelRoster } from "../../../../features/models/client/model-roster-store.js";
import { getDisplaySettingsStoreState, getGlobalSettingsStoreState, isSavingGlobalSettingsField, setGlobalSettingsField, subscribe as subscribeGlobalSettings } from "../../../../features/settings/client/global-settings-store.js";
import { applySearchParams, navigateConsoleRoute, subscribeConsoleLocation } from "./console-location.js";
import { closeExpandedSurface, closeExpandedSurfacesOf, isExpandedSurfaceShown, openExpandedSurface } from "../chrome/expanded-surface/store.js";
import { resolveObjectiveRuntimeActivity } from "../../../../features/execution/client/objective-activity.js";
import { AgentConversation, AgentDecisionCard } from "../../../../features/execution/client/agent/index.js";
import { clearObjectiveStatusDetail, setObjectiveStatusDetail } from "../../../../features/execution/client/objective-marks.js";
import { subscribeConsoleChannel, subscribeConsoleReconnect } from "./objective-records-sse.js";
import { closeRailPanel, getRailStoreSnapshot, isRailPanelOpen, openRailPanel, subscribeRailStore } from "../chrome/rail/rail-store.js";
import { getArenaInsets, subscribeArenaInsets } from "../../../../features/workspace/client/conversation/arena-insets.js";
import { theaterInboxCapability } from "../../../../features/workspace/client/theater-inbox/store.js";
import { closeConversationSurface, getConversationSurface, openConversationSurface, subscribeConversationSurface, type ConversationSurfaceSelection } from "../../../../features/workspace/client/conversation/conversation-surface-store.js";
import { getConversationSubject, subscribeConversationSubject } from "../../../../features/workspace/client/conversation/conversation-slots.js";
import { clearObjectiveRuntime, dismissNotificationsForObjective, focusObjective, getState, ownObjectiveRuntime,
  raiseObjectiveNotification, setObjectiveRuntime, setObjectiveRuntimeHydration } from "./store.js";

/** 그 폴더를 지금 가진 사령관들 — 같은 폴더를 여러 사령관이 나눌 수 있다. */
function theaterOwners(theaterId: string) {
  return readCommodoreList().filter((row) => row.theaters.some((theater) => theater.status === "available" && theater.theaterId === theaterId));
}

/**
 * 착지의 주인 사령관. 요청이 실은 사령관이 그 폴더를 가지고 있으면 그 사령관이다. 아니면 보고 있는 사령관이 가졌을 때나 가진 사령관이
 * 하나뿐일 때만 정해진다(`resolveTheaterOwner`). 여럿이 나누는 폴더에서 첫 주인을 고르지 않는다 — 정해지지 않으면 null.
 */
function landingOwner(theaterId: string, commodoreId: string | null): string | null {
  if (commodoreId && theaterOwners(theaterId).some((row) => row.commodoreId === commodoreId)) return commodoreId;
  return resolveTheaterOwner(theaterId);
}

/**
 * Theater 의 Inbox 로 착지한다. 주인 사령관을 작전 구역 사령관으로 함께 세운다.
 * 그 사령관을 세우지 않으면 보이는 Theater 가 비어, 그 Theater 로 옮겨 달라는 쪽(위키 링크)이 같은 요청을 끝없이 되풀이한다.
 * 주인을 정하지 못하면 그대로 둔다(사이드바에서 고르면 이어진다). 처리했으면 true.
 */
function chooseLandingCommodore(theaterId: string, land: (commodoreId: string) => void): boolean {
  const owners = theaterOwners(theaterId);
  if (getViewModeSnapshot().effective !== "mobile" || owners.length < 2) return false;
  const t = getT(resolveConsoleLanguage(getDisplaySettingsStoreState().state?.language ?? "auto"), true);
  openMobileChoice({
    title: t("chrome.landing.chooseCommodore"),
    value: "",
    options: owners.map((row) => ({ value: row.commodoreId, label: commodoreSectionLabel(row, t("sidebar.commodore.fallback")) })),
    onSelect: land,
  });
  return true;
}

function viewTheaterInbox(theaterId: string, commodoreId: string | null = null): boolean {
  const owner = landingOwner(theaterId, commodoreId);
  if (!owner) return false;
  if (getViewModeSnapshot().effective === "mobile") {
    selectMobileCommodore(owner);
    setMobileListTheater({ commodoreId: owner, theaterId });
    closeMobileObjective();
    setMobileDestination({ kind: "home" });
    navigateConsoleRoute("/objectives");
    return true;
  }
  setZoneCommodore(owner);
  closeConversationSurface();
  openTheaterInbox({ theaterId, sectionId: "console:settings", pageId: "theaters" });
  navigateConsoleRoute("/objectives");
  return true;
}

export interface HostCapabilityDependencies {
  readonly commodore?: CommodoreClientHost;
  /** 정식 활성 서버 접근자(`mountScreen` 소유 `ActiveServerController`). 생략 시 바인딩된 기본 접근자 사용. */
  readonly servers?: ActiveServerAccess;
  /**
   * 레일 바인딩. 함수를 주면 부를 때마다 지금의 목록을 읽는다 — 설치한 능력이 레일 목록이 바뀔 때마다(대화 중심 화면의 탭이
   * 서고 걷힐 때마다) 다시 만들어지지 않게, 앱은 함수로 넘긴다. 배열을 주면 그 시점의 목록으로 고정된다.
   */
  readonly railBindings: readonly PaneTargetBinding[] | (() => readonly PaneTargetBinding[]);
}

function revealRailPanel(entryId: string): void {
  openRailPanel(entryId);
}

function revealMobileConversationTab(binding: PaneTargetBinding | undefined, objectiveId: string | null): boolean {
  const pane = binding?.entry.mobile?.conversationPane;
  if (!binding || !pane || binding.entry.conversationTab !== true || getViewModeSnapshot().effective !== "mobile") return false;
  const destination = getMobileDestination().kind;
  const requested = objectiveId ?? (destination === "home" || destination === "info" ? readMobileObjectiveId() : null);
  if (requested === null) return false;
  const state = getState();
  const owner = state.nestedObjectiveRecords.find((node) => node.id === requested)?.parentObjectiveId ?? requested;
  if (!state.objectiveRecords.some((objectiveRecord) => objectiveRecord.id === owner)) return false;
  if (pane.shown?.get(owner) === false) return false;
  const tab = conversationTabId(binding.entry.id);
  navigateConsoleRoute("/objectives");
  if (readMobileObjectiveId() === owner) {
    setMobileDestination({ kind: "info", tab });
    return true;
  }
  requestMobileConversationTab(owner, tab);
  focusObjective(owner);
  return true;
}

function revealExpandedSurface(request: ExpandedSurfaceOpenRequest): string {
  const instanceId = openExpandedSurface(request);
  if (getViewModeSnapshot().effective === "mobile") {
    setMobileTool({ kind: "surface", instanceId });
    navigateConsoleRoute("/objectives");
  }
  return instanceId;
}

export function createHostPaneTargetPorts(bindings: readonly PaneTargetBinding[]): PaneTargetPorts {
  return {
    bindings,
    activateTheater: (theaterId, commodoreId, retry) => {
      if (!isKnownTheater(theaterId)) return false;
      if (getViewModeSnapshot().effective === "mobile") {
        const owner = landingOwner(theaterId, commodoreId);
        if (!owner) return retry && chooseLandingCommodore(theaterId, retry) ? "choosing" : false;
        viewTheaterInbox(theaterId, owner);
      } else if (getViewedTheaterId() !== theaterId) {
        const owner = landingOwner(theaterId, commodoreId);
        if (owner) setZoneCommodore(owner);
        // 페인 착지는 Theater 설정을 여는 요청이 아니다. 같은 Theater면 대화를 그대로 두고,
        // 다른 Theater면 문맥만 바꿔 뒤따르는 Inbox 효과가 목표 페인을 덮지 않게 한다.
        closeConversationSurface();
        setTheaterInboxContext({ theaterId, address: { sectionId: "console:settings", pageId: "theaters" } });
      }
      return true;
    },
    openRail: revealRailPanel,
    openPane,
    openExpanded: revealExpandedSurface,
    requestId: () => crypto.randomUUID(),
    showTarget: (target) => {
      // 설정은 레일 페인이 아니라 설정의 문이다 — 팔레트 검색 결과·플러그인의 설정 목표도 같은 문으로 든다.
      if (target.paneId === SETTINGS_PANE_ID) {
        if (getViewModeSnapshot().effective !== "mobile") navigateConsoleRoute("/objectives");
        openSettingsSurface(target.params?.section);
        return true;
      }
      if (getViewModeSnapshot().effective === "mobile") {
        const owner = bindings.find((binding) => binding.panes.some((pane) => pane.id === target.paneId));
        if (owner?.panes.find((pane) => pane.id === target.paneId)?.mounts.includes("rail")) {
          if (owner.entry.mobile?.destination) {
            setMobileTool(null);
            openRailPanel(owner.entry.id);
            setMobileDestination({ kind: "plugin", entryId: owner.entry.id, ...(target.params ? { params: target.params } : {}) });
            navigateConsoleRoute("/objectives");
          } else revealRailPanel(owner.entry.id);
          openPane({ paneId: target.paneId, params: target.params, mount: "rail" });
          return true;
        }
      }
      navigateConsoleRoute("/objectives");
      return false;
    },
  };
}

// 능력의 current() 는 같은 대화면 같은 참조를 돌려준다(useSyncExternalStore) — 선택 객체마다 한 번만 만든다.
const publicSurfaces = new WeakMap<ConversationSurfaceSelection, { readonly surfaceId: string; readonly params: Readonly<Record<string, unknown>> }>();
function publicSurface(selection: ConversationSurfaceSelection | null) {
  if (selection === null) return null;
  let view = publicSurfaces.get(selection);
  if (!view) {
    view = { surfaceId: selection.surfaceId, params: selection.params };
    publicSurfaces.set(selection, view);
  }
  return view;
}

export function createHostCapabilities(
  resync: () => void = () => undefined,
  dependencies: HostCapabilityDependencies = { railBindings: [] },
): ConsoleClientCapabilities {
  const base = createClientCapabilities(resync, dependencies.servers);
  const source = dependencies.railBindings;
  const readBindings = (): readonly PaneTargetBinding[] => (typeof source === "function" ? source() : source);
  const land = (target: PaneTarget) => landPaneTarget(target, createHostPaneTargetPorts(readBindings()));
  const capabilities: ConsoleClientCapabilities = {
    ...base,
    objectiveRecords: {
      ...base.objectiveRecords,
      // 플러그인의 「이 Objective 으로」는 검색·알림과 같은 이동 요청이다 — 대화 화면이 그 Objective 을 가운데에 세운다.
      // 확대 도구는 focusObjective이 접어 대화를 드러낸다 — 도구 자체는 같은 자리에 남는다.
      focus: (objectiveId) => focusObjective(objectiveId),
    },
    notifications: {
      emit: (notification) => raiseObjectiveNotification(notification),
      dismiss: (objectiveId) => dismissNotificationsForObjective(objectiveId),
    },
    // 실험 설정은 코어 general 설정의 한 항목이다 — 플러그인은 스토어 스냅샷에서 읽고 같은 구독으로 깨어난다.
    experiments: {
      read: () => getGlobalSettingsStoreState().state?.experiments ?? null,
      subscribe: (listener) => subscribeGlobalSettings(listener),
      update: (next) => setGlobalSettingsField("experiments", next),
      saving: () => isSavingGlobalSettingsField("experiments"),
      modelOptions: async () => rosterModelOptions(await loadModelRoster("agent")),
    },
    // 모델 로스터 — Settings › Model catalog에서 켠 모델. 모든 모델 선택지가 이 캐시 하나를 읽는다.
    models: {
      read: (target) => readModelRoster(target),
      load: (target) => loadModelRoster(target),
      subscribe: (listener) => subscribeModelRoster(listener),
      refresh: () => refreshModelRoster(),
    },
    runtime: {
      set: (objectiveId, runtimeState) => setObjectiveRuntime(objectiveId, runtimeState),
      clear: (objectiveId) => clearObjectiveRuntime(objectiveId),
      setHydration: (hydration, error) => setObjectiveRuntimeHydration(hydration, error),
    },
    statusDetail: {
      set: (objectiveId, detail) => setObjectiveStatusDetail(objectiveId, detail),
      clear: (objectiveId) => clearObjectiveStatusDetail(objectiveId),
    },
    consoleState: {
      getTheaters: () => readCommodoreList().flatMap((owner) => owner.theaters.filter((theater) => theater.status === "available").map((theater) => ({ id: theater.theaterId, label: theater.label }))),
      // 기본은 사이드바와 같은 목록(구성원 제외)이다 — 목록을 읽는 플러그인이 따로 거르지 않아도 된다.
      // 구성원을 거느리는 플러그인(목표)만 nested 로 부모와 함께 읽는다.
      // nested 읽기의 부모 요약은 끌어올리기 전 자기 활동(ownActivity)도 싣는다 — 같은 규칙(resolveObjectiveRuntimeActivity)을 원 런타임에 쓴다.
      // 활동은 표시 어휘가 아니라 원시 값이다(background 를 접지 않는다) — 플러그인 계약이고, 접는 것은 각 표면의 표시 몫이다.
      getObjectiveRecords: (options) => {
        const snapshot = getState();
        const nested = options?.nested === true;
        const objectiveRecords = nested ? [...snapshot.objectiveRecords, ...snapshot.nestedObjectiveRecords] : snapshot.objectiveRecords;
        const parents = nested ? new Set(snapshot.nestedObjectiveRecords.map((objectiveRecord) => objectiveRecord.parentObjectiveId)) : null;
        const own = parents && parents.size > 0 ? ownObjectiveRuntime() : null;
        return objectiveRecords.map((objectiveRecord) => ({
          id: objectiveRecord.id,
          commodoreId: objectiveRecord.commodoreId,
          theaterId: objectiveRecord.theaterId,
          type: "agent",
          title: objectiveRecord.title,
          ...(isExecutionMode(objectiveRecord.executionMode) ? { executionMode: objectiveRecord.executionMode } : {}),
          activity: resolveObjectiveRuntimeActivity(objectiveRecord, snapshot.objectiveRecordRuntime),
          ...(nested && objectiveRecord.parentObjectiveId ? { parentObjectiveId: objectiveRecord.parentObjectiveId } : {}),
          ...(own && parents!.has(objectiveRecord.id) ? { ownActivity: resolveObjectiveRuntimeActivity(objectiveRecord, own) } : {}),
        }));
      },
      getActiveTheaterId: getViewedTheaterId,
      getViewedTheaterId,
      getViewedCommodoreId,
      viewTheater: viewTheaterInbox,
      getActiveObjectiveId: () => getState().activeObjectiveId,
      getConnection: () => getState().connection,
      getObjectiveRuntimeHydration: () => getState().objectiveRecordRuntimeHydration,
      getSelectedObjectiveId: () => getState().selectedObjectiveId,
      setActiveTheater: viewTheaterInbox,
      subscribe: subscribeViewedTheater,
      // 확정 인셋은 아레나 스토어에서, 레일을 끄는 동안의 차이는 레일 스토어에서 — 캔버스가 --arena-right 를 따라가는 것과 같은 셈.
      getMapInsets: () => {
        const settled = getArenaInsets();
        const { railOccupiedPx, railSettledPx } = getRailStoreSnapshot();
        return { left: settled.left, right: Math.max(0, settled.right + railOccupiedPx - railSettledPx) };
      },
      subscribeMapInsets: (listener) => {
        const offRail = subscribeRailStore(listener);
        const offArena = subscribeArenaInsets(listener);
        return () => { offRail(); offArena(); };
      },
    },
    navigate: {
      openFile: async (request, gesture) => {
        const binding = readBindings().find((item) => item.entry.handles?.openFile);
        const handler = binding?.entry.handles?.openFile;
        if (request.theaterId && !request.objectiveId && !isKnownTheater(request.theaterId)) return { ok: false, reason: "not_found" };
        if (!handler || !request.theaterId) {
          if (!request.theaterId && request.pathKind !== "absolute") return { ok: false, reason: "not_found" };
          return openChatFile(request, gesture, dependencies.servers ?? getBoundActiveServerAccess(), getScreenSlots()?.shell);
        }
        const target = await handler(request, capabilities);
        if ("ok" in target) {
          if (target.ok) capabilities.rail.open(binding!.entry.id);
          return target;
        }
        return land({ ...target, theaterId: request.theaterId, params: {
          theaterId: request.theaterId, ...(request.objectiveId ? { objectiveId: request.objectiveId } : {}), ...(request.objectiveId || !request.commodoreId ? {} : { commodoreId: request.commodoreId }), path: request.path, pathKind: request.pathKind,
          ...(request.line === undefined ? {} : { line: String(request.line) }),
          ...(request.column === undefined ? {} : { column: String(request.column) }),
          ...target.params,
        } });
      },
    },
    navigation: {
      getSearchParam: (key) => new URLSearchParams(window.location.search).get(key),
      setSearchParams: (next, options) => applySearchParams(next, options?.replace === true),
      // popstate만으로는 앱 내부 navigate를 못 듣는다 — 코어가 자기 이동도 알린다.
      subscribe: (listener) => subscribeConsoleLocation(listener),
    },
    surfaces: {
      open: (request) => (revealMobileConversationTab(readBindings().find((binding) => binding.entry.surfaceId === request.surfaceId), null) ? "" : revealExpandedSurface(request)),
      close: (instanceId) => closeExpandedSurface(instanceId),
      closeSurface: (surfaceId) => closeExpandedSurfacesOf(surfaceId),
      isOpen: (surfaceId) => isExpandedSurfaceShown(surfaceId),
    },
    rail: {
      open: (panelId, params) => {
        const binding = readBindings().find((item) => item.entry.id === panelId);
        if (params?.objectiveId && revealMobileConversationTab(binding, params.objectiveId)) return;
        const primary = binding?.panes.find((pane) => pane.role === "primary");
        if (params && primary) land({ paneId: primary.id, params });
        else revealRailPanel(panelId);
      },
      close: (panelId) => {
        const destination = getMobileDestination();
        if (getViewModeSnapshot().effective === "mobile" && destination.kind === "plugin" && destination.entryId === panelId) setMobileDestination({ kind: "home" });
        closeRailPanel(panelId);
      },
      isOpen: (panelId) => isRailPanelOpen(panelId),
    },
    consoleEvents: {
      subscribe: (channel, onEvent) => subscribeConsoleChannel(channel, onEvent),
      onReconnect: (listener) => subscribeConsoleReconnect(listener),
    },
    chat: { Conversation: AgentConversation, DecisionCard: AgentDecisionCard },
    theaterInbox: theaterInboxCapability,
    // 대화 중심 화면 — 가운데 칸의 플러그인 대화.
    conversation: {
      isActive: () => getViewModeSnapshot().effective === "desktop",
      subscribe: (listener) => {
        const disposeLayout = subscribeViewMode(listener);
        const disposeSurface = subscribeConversationSurface(listener);
        const disposeSubject = subscribeConversationSubject(listener);
        return () => { disposeLayout(); disposeSurface(); disposeSubject(); };
      },
      open: (surfaceId, params) => {
        const opened = openConversationSurface(surfaceId, params);
        if (opened) navigateConsoleRoute("/objectives");
        return opened;
      },
      close: (surfaceId) => closeConversationSurface(surfaceId),
      current: () => publicSurface(getConversationSurface()),
      // 대화 중심 화면의 셸이 conversation-slots에 지금 선 대화의 주인을 싣는다.
      subjectObjectiveId: () => getConversationSubject()?.id ?? null,
    },
    composer: {},
  };
  return capabilities;
}
