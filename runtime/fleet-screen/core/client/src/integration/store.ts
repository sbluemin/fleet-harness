import { isConversationStageEmpty, resumeConversationStage } from "../../../../features/workspace/client/conversation/conversation-surface-store.js";
import { remapReleaseNoteKey, firstReleaseNoteKey, releaseNoteKeyExists } from "../../../../features/updates/client/release-state.js";
import type { ServerStore } from "../runtime/server-store.js";
import { getTransitionalServer, getTransitionalStorage } from "../runtime/transitional/index.js";
import { rememberSeen } from "../../../../features/onboarding/client/seen-store.js";
import { liftNestedActivity } from "@fleet-console/protocol/features/objectives/shared/records/activity";
import type { ClientNotification } from "../../../../features/execution/shared/notifications.js";
import type { ObjectiveRuntimeHydration, ObjectiveRuntimeState } from "../../../../features/execution/shared/client-contract.js";

import { buildObjectiveSearchEntries } from "./objective-search.js";
import { fetchObjectiveRecords, putObjectiveOrder } from "./api.js";
import { clearLegacyObjectiveOrder, readLegacyObjectiveOrder } from "./legacy-objective-order.js";
import { getGlobalSettingsStoreState, setGlobalSettingsField } from "../../../../features/settings/client/global-settings-store.js";
import { readCommodoreList } from "../../../../features/commodore/client/commodore-list.js";
import { theaterFolderName, theaterLabelOf } from "../../../../features/commodore/client/theater-owner.js";
import { acknowledgeIdleArrival } from "../../../../features/execution/client/objective-marks.js";
import { noteObjectiveFocused } from "./palette-recent.js";
import { stowExpandedSurfaces } from "../chrome/expanded-surface/store.js";
import { observeConsoleVersion } from "./console-version.js";
import type {
  ConnectionState,
  ConsoleState,
  ControlHolder,
  NotificationKind,
  NotificationPreferences,
  ObjectiveGroup,
  ObjectiveNotification,
  ObjectiveRecord,
  ObserverStatus,
  ReleaseNotesLocale,
  ReleaseNotesResponse,
  ThemeId,
} from "./types.js";
import { createListenerSet } from "./listener-set.js";

export const CONSOLE_STATE_RETAIN_KEY = "core:console-state";

const THEME_HINT_STORAGE_KEY = "fleet-console.theme-hint";
// 다크 테마가 여럿이던 시절 모드 전환이 돌아갈 다크를 기억하던 키다. 다크가 하나뿐이라 지우기만 한다.
const RETIRED_LAST_DARK_THEME_STORAGE_KEY = "fleet-console.last-dark-theme";
// 서버 seenFeatureTours로 일방향 승격하기 위한 legacy migration 읽기·삭제 전용 키다. 새 값은 쓰지 않는다.
const COMMISSIONING_SEEN_STORAGE_KEY = "fleet-console.commissioningSeen";
// 최초 설정 가이드의 시청 키 — 닫힐 때 seenFeatureTours에 쌓여 다음 실행에 다시 서지 않는다.
export const COMMISSIONING_SEEN_KEY = "commissioning";

const NOTIFICATION_PREFERENCES_STORAGE_KEY = "fleet-console.notificationPreferences";
const NOTIFICATION_PREFERENCES_VERSION = 1;
const DEFAULT_THEME: ThemeId = "dark";
const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  globalMute: false,
  dnd: false,
  mutedTheaterIds: {},
};

type SharedChromeField =
  | "activeTheme"
  | "notificationPreferences"
  | "objectiveRecordsViewActive"
  | "objectiveRecordSearchOpen"
  | "objectiveRecordSearchSeed"
  | "objectiveRecordSearchSeedNonce"
  | "objectiveRecordSearchMode"
  | "whatsNewOpen"
  | "keyboardShortcutsOpen"
  | "fleetAtAGlanceOpen"
  | "featureCardsReplayOpen"
  | "keyboardFocusRequest"
  | "pendingSideBarAddTheater";

type SharedChromeState = Pick<ConsoleState, SharedChromeField>;
type ServerScopedConsoleState = Omit<ConsoleState, SharedChromeField>;

const SHARED_CHROME_KEYS: ReadonlySet<string> = new Set<SharedChromeField>([
  "activeTheme",
  "notificationPreferences",
  "objectiveRecordsViewActive",
  "objectiveRecordSearchOpen",
  "objectiveRecordSearchSeed",
  "objectiveRecordSearchSeedNonce",
  "objectiveRecordSearchMode",
  "whatsNewOpen",
  "keyboardShortcutsOpen",
  "fleetAtAGlanceOpen",
  "featureCardsReplayOpen",
  "keyboardFocusRequest",
  "pendingSideBarAddTheater",
]);

function createInitialServerScopedState(): ServerScopedConsoleState {
  return {
    connection: "connecting",
    connectionLostAt: null,
    controlHolder: null,
    controlCurtainDismissed: false,
    controlReclaimed: null,
    consoleName: "",
    channel: "unknown",
    version: "",
    updateAvailable: false,
    latestVersion: null,
    shellUpdateRequired: false,
    portMode: "dynamic",
    requestedPort: null,
    effectivePort: 0,
    portHonored: true,
    objectiveRecords: [],
    nestedObjectiveRecords: [],
    nestedBodySelection: {},
    objectiveRecordsHydrated: false,
    groups: [],
    activeObjectiveId: null,
    activeObjectiveAcknowledged: true,
    selectedObjectiveId: null,
    objectiveRecordRuntime: {},
    objectiveRecordRuntimeHydration: "ready",
    objectiveRecordRuntimeError: null,
    releaseNotes: [],
    releaseNotesLocale: null,
    releaseNotesLoading: false,
    releaseNotesError: null,
    releaseNotesSourceRef: null,
    releaseNotesFetchedAt: null,
    releaseNotesStale: false,
    selectedReleaseNoteKey: null,
    onboardingOpen: false,
    bootstrapped: false,
    pendingObjectiveFocus: null,
    objectiveRecordNotifications: {},
  };
}

interface ServerConsoleBucket {
  readonly server: ServerStore | null;
  serverState: ServerScopedConsoleState;
  rawObjectiveRuntime: Readonly<Record<string, ObjectiveRuntimeState>>;
  nestedMembersByParent: ReadonlyMap<string, readonly string[]>;
  pendingUseRequestIds: ReadonlySet<string>;
  commissioningMigrationAttempted: boolean;
  readonly migratingOrderTheaters: Set<string>;
  readonly pendingOrders: Map<string, Promise<void>>;
  readonly orderRevisions: Map<string, number>;
  readonly suppressedOrders: Set<string>;
  readonly listeners: ReturnType<typeof createListenerSet>;
  cachedSharedRef: SharedChromeState | null;
  cachedSnapshot: ConsoleState | null;
}

function createServerConsoleBucket(server: ServerStore | null): ServerConsoleBucket {
  return {
    server,
    serverState: createInitialServerScopedState(),
    rawObjectiveRuntime: {},
    nestedMembersByParent: new Map(),
    pendingUseRequestIds: new Set(),
    commissioningMigrationAttempted: false,
    migratingOrderTheaters: new Set(),
    pendingOrders: new Map(),
    orderRevisions: new Map(),
    suppressedOrders: new Set(),
    listeners: createListenerSet(),
    cachedSharedRef: null,
    cachedSnapshot: null,
  };
}

const activeListeners = createListenerSet();
let notificationSeq = 0;

let sharedState: SharedChromeState = {
  activeTheme: DEFAULT_THEME,
  objectiveRecordsViewActive: false,
  objectiveRecordSearchOpen: false,
  objectiveRecordSearchSeed: null,
  objectiveRecordSearchSeedNonce: 0,
  objectiveRecordSearchMode: null,
  whatsNewOpen: false,
  keyboardFocusRequest: null,
  pendingSideBarAddTheater: null,
  keyboardShortcutsOpen: false,
  fleetAtAGlanceOpen: false,
  featureCardsReplayOpen: false,
  notificationPreferences: DEFAULT_NOTIFICATION_PREFERENCES,
};

const unboundBucket = createServerConsoleBucket(null);

function getBucket(targetStore?: ServerStore | null): ServerConsoleBucket {
  const store = targetStore === undefined ? getTransitionalServer() : targetStore;
  if (!store) return unboundBucket;
  return store.retain<ServerConsoleBucket>(
    CONSOLE_STATE_RETAIN_KEY,
    () => createServerConsoleBucket(store),
    (bucket) => {
      resetBucketServerState(bucket);
      bucket.listeners.clear();
    },
  );
}

function readBucketSnapshot(bucket: ServerConsoleBucket): ConsoleState {
  if (bucket.cachedSnapshot !== null && bucket.cachedSharedRef === sharedState) {
    return bucket.cachedSnapshot;
  }
  const combined: ConsoleState = { ...bucket.serverState, ...sharedState };
  bucket.cachedSharedRef = sharedState;
  bucket.cachedSnapshot = combined;
  return combined;
}

function emitBucket(bucket: ServerConsoleBucket): void {
  bucket.listeners.emit();
  if (bucket.server === getTransitionalServer()) {
    activeListeners.emit();
  }
}

function applyPatchToBucket(bucket: ServerConsoleBucket, patch: Partial<ConsoleState>): void {
  const normalized = partitionObjectiveRecordsPatch(bucket, patch);
  let sharedChanged = false;
  let serverChanged = false;
  const nextShared: Record<string, unknown> = { ...sharedState };
  const nextServer: Record<string, unknown> = { ...bucket.serverState };

  for (const [key, value] of Object.entries(normalized)) {
    if (SHARED_CHROME_KEYS.has(key)) {
      if (nextShared[key] !== value) {
        nextShared[key] = value;
        sharedChanged = true;
      }
    } else {
      nextServer[key] = value;
      serverChanged = true;
    }
  }

  if (sharedChanged) {
    sharedState = nextShared as unknown as SharedChromeState;
  }
  if (serverChanged) {
    bucket.serverState = withLiveSelection(nextServer as unknown as ServerScopedConsoleState);
    bucket.cachedSnapshot = null;
  } else if (sharedChanged) {
    bucket.cachedSnapshot = null;
  }

  if (serverChanged) {
    emitBucket(bucket);
  } else if (sharedChanged) {
    activeListeners.emit();
    if (bucket.server !== getTransitionalServer()) bucket.listeners.emit();
  } else {
    // setState 호출 호환: 기존 구현과 동일하게 구독자에게 알린다.
    emitBucket(bucket);
  }
}

function resetBucketServerState(bucket: ServerConsoleBucket): void {
  bucket.rawObjectiveRuntime = {};
  bucket.nestedMembersByParent = new Map();
  bucket.pendingUseRequestIds = new Set();
  bucket.commissioningMigrationAttempted = false;
  bucket.migratingOrderTheaters.clear();
  bucket.pendingOrders.clear();
  bucket.orderRevisions.clear();
  bucket.suppressedOrders.clear();
  bucket.serverState = createInitialServerScopedState();
  bucket.cachedSnapshot = null;
}

/** `mountScreen`이 저장소 창구를 묶은 직후 호출해 기기 알림 설정을 수화한다(모듈 평가 시점 읽기 금지). */
export function hydrateStoreFromStorage(): void {
  const prefs = readStoredNotificationPreferences();
  if (
    prefs.globalMute === sharedState.notificationPreferences.globalMute
    && prefs.dnd === sharedState.notificationPreferences.dnd
    && JSON.stringify(prefs.mutedTheaterIds) === JSON.stringify(sharedState.notificationPreferences.mutedTheaterIds)
  ) {
    return;
  }
  setState({ notificationPreferences: prefs });
}

export function getState(): ConsoleState {
  return readBucketSnapshot(getBucket());
}

export function getServerConsoleState(store: ServerStore): ConsoleState {
  return readBucketSnapshot(getBucket(store));
}

export const subscribe = activeListeners.subscribe;

export function subscribeServerConsoleState(store: ServerStore, listener: () => void): () => void {
  return getBucket(store).listeners.subscribe(listener);
}

export function setState(patch: Partial<ConsoleState>): void {
  applyPatchToBucket(getBucket(), patch);
}

export function setServerConsoleState(store: ServerStore, patch: Partial<ConsoleState>): void {
  applyPatchToBucket(getBucket(store), patch);
}

/**
 * 활성 서버 전환 시 일시 크롬 모달을 닫고 구독자가 새 활성 서버의 `core:console-state`를 즉시 읽게 알린다.
 * 각 서버의 목표 목록·활성 목표·선택·부트스트랩·릴리스 노트는 `ServerStore.retain`에 그대로 보존된다.
 */
export function notifyConsoleStoreActiveServerChanged(): void {
  if (
    sharedState.objectiveRecordSearchOpen
    || sharedState.whatsNewOpen
    || sharedState.keyboardShortcutsOpen
    || sharedState.fleetAtAGlanceOpen
    || sharedState.featureCardsReplayOpen
    || sharedState.pendingSideBarAddTheater !== null
  ) {
    sharedState = {
      ...sharedState,
      objectiveRecordSearchOpen: false,
      objectiveRecordSearchSeed: null,
      objectiveRecordSearchMode: null,
      whatsNewOpen: false,
      keyboardShortcutsOpen: false,
      fleetAtAGlanceOpen: false,
      featureCardsReplayOpen: false,
      pendingSideBarAddTheater: null,
    };
  }
  activeListeners.emit();
}

/**
 * 선택은 살아 있는 Objective 을 가리킬 때만 남는다 — 제거·보관이 어느 경로로 오든 여기 한 곳에서 거둔다. 사라진
 * Objective 을 가리킨 채 남으면 목표가 없는 문맥을 따라간다. Theater 사이 이동은 선택의 수명과 무관하다.
 */
function withLiveSelection(next: ServerScopedConsoleState): ServerScopedConsoleState {
  const selectedId = next.selectedObjectiveId;
  if (selectedId === null) return next;
  const selected = next.objectiveRecords.find((objectiveRecord) => objectiveRecord.id === selectedId);
  if (selected && selectedId !== next.activeObjectiveId) return next;
  return { ...next, selectedObjectiveId: null };
}

function partitionObjectiveRecordsPatch(bucket: ServerConsoleBucket, patch: Partial<ConsoleState>): Partial<ConsoleState> {
  if (!patch.objectiveRecords) {
    if (!("nestedObjectiveRecords" in patch)) return patch;
    const { nestedObjectiveRecords: _derived, ...rest } = patch;
    return rest;
  }
  const nested = patch.objectiveRecords.flatMap((parent) => (parent.sessions ?? []).map((child): ObjectiveRecord => ({
    ...child,
    id: child.id,
    commodoreId: parent.commodoreId,
    theaterId: parent.theaterId,
    title: child.id.slice(0, 8),
    ts: child.ts,
    parentObjectiveId: parent.id,
  })));
  const members = membersByParent(nested);
  const membersChanged = !sameMembersByParent(members, bucket.nestedMembersByParent);
  bucket.nestedMembersByParent = members;
  const derived = membersChanged && !("objectiveRecordRuntime" in patch)
    ? deriveNestedRuntime(bucket.rawObjectiveRuntime, members, bucket.pendingUseRequestIds, bucket.serverState.objectiveRecordRuntime)
    : null;
  return {
    ...patch,
    nestedObjectiveRecords: nested,
    ...(derived && derived !== bucket.serverState.objectiveRecordRuntime ? { objectiveRecordRuntime: derived } : {}),
  };
}

function membersByParent(nested: readonly ObjectiveRecord[]): ReadonlyMap<string, readonly string[]> {
  const next = new Map<string, string[]>();
  for (const objectiveRecord of nested) {
    const parentId = objectiveRecord.parentObjectiveId!;
    const list = next.get(parentId);
    if (list) list.push(objectiveRecord.id); else next.set(parentId, [objectiveRecord.id]);
  }
  return next;
}

function sameMembersByParent(left: ReadonlyMap<string, readonly string[]>, right: ReadonlyMap<string, readonly string[]>): boolean {
  return left.size === right.size && [...left].every(([parentId, members]) => {
    const other = right.get(parentId);
    return other?.length === members.length && members.every((id, index) => id === other[index]);
  });
}

export function objectiveRecordsIncludingNested(current: ConsoleState = getState()): readonly ObjectiveRecord[] {
  return current.nestedObjectiveRecords.length === 0 ? current.objectiveRecords : [...current.objectiveRecords, ...current.nestedObjectiveRecords];
}
const allObjectiveRecords = objectiveRecordsIncludingNested;

export function findObjective(objectiveId: string, current: ConsoleState = getState()): ObjectiveRecord | null {
  return current.objectiveRecords.find((objectiveRecord) => objectiveRecord.id === objectiveId)
    ?? current.nestedObjectiveRecords.find((objectiveRecord) => objectiveRecord.id === objectiveId)
    ?? null;
}

export function nestedObjectiveRecordsOf(parentObjectiveId: string, current: ConsoleState = getState()): readonly ObjectiveRecord[] {
  return current.nestedObjectiveRecords.filter((objectiveRecord) => objectiveRecord.parentObjectiveId === parentObjectiveId);
}

export function selectNestedBody(parentObjectiveId: string, objectiveId: string | null): void {
  const bucket = getBucket();
  const body = withNestedBody(bucket.serverState, parentObjectiveId, objectiveId);
  if ("nestedBodySelection" in body) applyPatchToBucket(bucket, body);
}

function nestedTarget(current: ServerScopedConsoleState, objectiveId: string): ObjectiveRecord | null {
  return current.nestedObjectiveRecords.find((objectiveRecord) => objectiveRecord.id === objectiveId) ?? null;
}

function withNestedBody(
  current: ServerScopedConsoleState,
  parentObjectiveId: string,
  bodyObjectiveId: string | null,
): Pick<ConsoleState, "nestedBodySelection"> | Record<string, never> {
  const existing = current.nestedBodySelection[parentObjectiveId];
  const next = bodyObjectiveId && bodyObjectiveId !== parentObjectiveId ? bodyObjectiveId : undefined;
  if (existing === next) return {};
  const nestedBodySelection = { ...current.nestedBodySelection };
  if (next) nestedBodySelection[parentObjectiveId] = next; else delete nestedBodySelection[parentObjectiveId];
  return { nestedBodySelection };
}

function setConnectionStateInBucket(bucket: ServerConsoleBucket, next: ConnectionState): void {
  if (next === "offline") {
    applyPatchToBucket(bucket, {
      connection: next,
      connectionLostAt: bucket.serverState.connectionLostAt ?? Date.now(),
    });
    return;
  }
  if (next === "live") {
    applyPatchToBucket(bucket, { connection: next, connectionLostAt: null });
    return;
  }
  applyPatchToBucket(bucket, {
    connection: next,
    ...(bucket.serverState.connection === "live" ? { connectionLostAt: Date.now() } : {}),
  });
}

export function setConnectionState(next: ConnectionState): void {
  setConnectionStateInBucket(getBucket(), next);
}

export function setServerConnectionState(store: ServerStore, next: ConnectionState): void {
  setConnectionStateInBucket(getBucket(store), next);
}

function applyControlHolderInBucket(bucket: ServerConsoleBucket, holder: ControlHolder | null): void {
  const handleChanged = bucket.serverState.controlHolder?.handle !== holder?.handle;
  applyPatchToBucket(bucket, {
    controlHolder: holder,
    ...(handleChanged ? { controlCurtainDismissed: false } : {}),
  });
}

export function applyControlHolder(holder: ControlHolder | null): void {
  applyControlHolderInBucket(getBucket(), holder);
}

export function applyServerControlHolder(store: ServerStore, holder: ControlHolder | null): void {
  applyControlHolderInBucket(getBucket(store), holder);
}

/** 이 원격 세션이 회수·대체로 끝났다. 종착 상태로 굳어 그 뒤의 폴링·재합류가 멈춘다. */
export function applyControlReclaimed(reason: "reclaimed" | "superseded"): void {
  applyPatchToBucket(getBucket(), { controlReclaimed: reason });
}

export function applyServerControlReclaimed(store: ServerStore, reason: "reclaimed" | "superseded"): void {
  applyPatchToBucket(getBucket(store), { controlReclaimed: reason });
}

export function dismissControlCurtain(): void {
  setState({ controlCurtainDismissed: true });
}

export function setObjectiveRecordsViewActive(active: boolean): void {
  if (sharedState.objectiveRecordsViewActive === active) return;
  setState({ objectiveRecordsViewActive: active });
}

export function setActiveTheme(theme: ThemeId): void {
  applyThemeToDocument(theme);
  setState({ activeTheme: theme });
}

function applyObserverStatusInBucket(bucket: ServerConsoleBucket, status: ObserverStatus): void {
  // 서버가 이 문서와 다른 버전이 됐다면 화면은 옛 번들이다 — 상태를 옛 화면에 그리는 대신 새로 받는다.
  if (bucket.server === getTransitionalServer() && observeConsoleVersion(status.version, undefined, bucket.server)) return;
  applyPatchToBucket(bucket, {
    consoleName: status.name,
    channel: status.channel,
    version: status.version,
    updateAvailable: status.updateAvailable,
    latestVersion: status.latestVersion ?? null,
    shellUpdateRequired: status.shellUpdateRequired === true,
    portMode: status.portMode,
    requestedPort: status.requestedPort,
    effectivePort: status.effectivePort,
    portHonored: status.portHonored,
  });
}

export function applyObserverStatus(status: ObserverStatus): void {
  applyObserverStatusInBucket(getBucket(), status);
}

export function applyServerObserverStatus(store: ServerStore, status: ObserverStatus): void {
  applyObserverStatusInBucket(getBucket(store), status);
}

export function beginReleaseNotesFetch(): void {
  setState({ releaseNotesLoading: true, releaseNotesError: null });
}

export function applyReleaseNotes(response: ReleaseNotesResponse, locale: ReleaseNotesLocale): void {
  const bucket = getBucket();
  applyPatchToBucket(bucket, {
    releaseNotes: response.notes,
    releaseNotesLocale: locale,
    releaseNotesLoading: false,
    releaseNotesError: null,
    releaseNotesSourceRef: response.sourceRef,
    releaseNotesFetchedAt: response.fetchedAt,
    releaseNotesStale: response.stale,
    selectedReleaseNoteKey: remapReleaseNoteKey(bucket.serverState.releaseNotes, bucket.serverState.selectedReleaseNoteKey, response.notes),
  });
}

export function failReleaseNotesFetch(error: string): void {
  setState({ releaseNotesLoading: false, releaseNotesError: error });
}

function applyThemeToDocument(theme: ThemeId): void {
  if (typeof document !== "undefined") {
    document.documentElement.setAttribute("data-theme", theme);
  }
  const dev = getTransitionalStorage().device;
  dev.set(THEME_HINT_STORAGE_KEY, theme);
  dev.set(RETIRED_LAST_DARK_THEME_STORAGE_KEY, null);
}

function readThemeId(value: string | null | undefined): ThemeId | null {
  if (value === "dark" || value === "instrument" || value === "maritime" || value === "carbon") return "dark";
  if (value === "light" || value === "whites" || value === "daywatch" || value === "drydock") return "light";
  return null;
}

export function readStoredThemeHint(): ThemeId | null {
  return readThemeId(getTransitionalStorage().device.get(THEME_HINT_STORAGE_KEY));
}

export function readServerInjectedTheme(): ThemeId | null {
  if (typeof document === "undefined") return null;
  if (document.documentElement.getAttribute("data-theme-source") !== "server") return null;
  return readThemeId(document.documentElement.getAttribute("data-theme"));
}

/** 미전환 기능 코드(`objective-records-side-bar-store.ts`) 호환 스텁. 새 화면은 `titleBar.cutouts`를 쓴다. */
export function getDesktopZoomFactor(): number { return 1; }
export function subscribeDesktopZoomFactor(_listener: () => void): () => void { return () => undefined; }

/** 특정 서버의 DTO 캐시를 초기화한다(`incompatible` 재부팅·테스트용). 사람 초안 슬롯은 건드리지 않는다. */
export function resetServerConsoleDtoCache(store: ServerStore): void {
  const bucket = getBucket(store);
  resetBucketServerState(bucket);
  emitBucket(bucket);
}

/** 현재 활성 서버(또는 미바인딩 버킷)의 인메모리 콘솔 상태를 비운다. */
export function resetConsoleStoreForConnectionSwitch(): void {
  const bucket = getBucket();
  resetBucketServerState(bucket);
  emitBucket(bucket);
}

function hydrateObjectiveRecordsInBucket(bucket: ServerConsoleBucket, objectiveRecords: readonly ObjectiveRecord[]): void {
  applyPatchToBucket(bucket, { objectiveRecords, objectiveRecordsHydrated: true });
  if (bucket.server === getTransitionalServer()) {
    migrateLegacyObjectiveOrders(bucket, objectiveRecords);
  }
}

export function hydrateObjectiveRecords(objectiveRecords: readonly ObjectiveRecord[]): void {
  hydrateObjectiveRecordsInBucket(getBucket(), objectiveRecords);
}

export function hydrateServerObjectiveRecords(store: ServerStore, objectiveRecords: readonly ObjectiveRecord[]): void {
  hydrateObjectiveRecordsInBucket(getBucket(store), objectiveRecords);
}

// 초기 요청 응답이 늦는 동안 launch 수화가 먼저 도착할 수 있다. 그 패널을 초기 응답이 덮어쓰지 않게 합친다.
function hydrateInitialObjectiveRecordsInBucket(bucket: ServerConsoleBucket, objectiveRecords: readonly ObjectiveRecord[]): void {
  const initialIds = new Set(objectiveRecords.map((objectiveRecord) => objectiveRecord.id));
  const launchedBeforeInitialHydration = bucket.serverState.objectiveRecords.filter((objectiveRecord) => !initialIds.has(objectiveRecord.id));
  applyPatchToBucket(bucket, { objectiveRecords: [...objectiveRecords, ...launchedBeforeInitialHydration], objectiveRecordsHydrated: true });
  if (bucket.server === getTransitionalServer()) {
    migrateLegacyObjectiveOrders(bucket, objectiveRecords);
  }
}

export function hydrateInitialObjectiveRecords(objectiveRecords: readonly ObjectiveRecord[]): void {
  hydrateInitialObjectiveRecordsInBucket(getBucket(), objectiveRecords);
}

/** 특정 서버의 부팅 초기 Objective 목록을 그 서버 버킷에만 명시적으로 수화한다(늦은 응답 교차 오염 방지). */
export function hydrateInitialServerObjectiveRecords(store: ServerStore, objectiveRecords: readonly ObjectiveRecord[]): void {
  hydrateInitialObjectiveRecordsInBucket(getBucket(store), objectiveRecords);
}

function migrateLegacyObjectiveOrders(bucket: ServerConsoleBucket, objectiveRecords: readonly ObjectiveRecord[]): void {
  for (const theaterId of new Set(objectiveRecords.map((objectiveRecord) => objectiveRecord.theaterId))) {
    if (bucket.migratingOrderTheaters.has(theaterId)) continue;
    const legacyOrder = readLegacyObjectiveOrder(theaterId);
    if (legacyOrder.length === 0) continue;
    const theaterObjectiveRecords = objectiveRecords.filter((objectiveRecord) => objectiveRecord.theaterId === theaterId);
    if (theaterObjectiveRecords.some((objectiveRecord) => objectiveRecord.order !== undefined)) {
      clearLegacyObjectiveOrder(theaterId);
      continue;
    }
    const ids = new Set(theaterObjectiveRecords.map((objectiveRecord) => objectiveRecord.id));
    const retained = legacyOrder.filter((id) => ids.has(id));
    if (retained.length === 0) {
      clearLegacyObjectiveOrder(theaterId);
      continue;
    }
    bucket.migratingOrderTheaters.add(theaterId);
    void putObjectiveOrder(theaterId, retained, bucket.server).then((changed) => {
      for (const objectiveRecord of changed) applyObjectiveUpdateInBucket(bucket, objectiveRecord);
      if (bucket.server === getTransitionalServer()) clearLegacyObjectiveOrder(theaterId);
    }).catch(() => {
      // 이관 실패 시 로컬 원본을 보존하고 다음 수화에서 다시 시도한다.
    }).finally(() => bucket.migratingOrderTheaters.delete(theaterId));
  }
}

export function objectiveRecordOrderFromNodes(objectiveRecords: readonly ObjectiveRecord[]): readonly string[] {
  return [...objectiveRecords].sort((left, right) => {
    if (left.order !== undefined && right.order !== undefined) return left.order - right.order || compareObjectiveCreatedAt(left, right);
    if (left.order !== undefined) return -1;
    if (right.order !== undefined) return 1;
    return compareObjectiveCreatedAt(left, right);
  }).map((objectiveRecord) => objectiveRecord.id);
}

export function setObjectiveOrder(theaterId: string, ids: readonly string[]): void {
  const bucket = getBucket();
  const inSection = (objectiveRecord: ObjectiveRecord) => objectiveRecord.commodoreId === theaterId || objectiveRecord.theaterId === theaterId;
  const theaterObjectiveRecords = bucket.serverState.objectiveRecords.filter(inSection);
  const valid = new Set(theaterObjectiveRecords.map((objectiveRecord) => objectiveRecord.id));
  const orderedIds = [...new Set(ids.filter((id) => valid.has(id)))];
  const positions = new Map(orderedIds.map((id, index) => [id, index]));
  const revision = (bucket.orderRevisions.get(theaterId) ?? 0) + 1;
  bucket.orderRevisions.set(theaterId, revision);
  applyPatchToBucket(bucket, {
    objectiveRecords: bucket.serverState.objectiveRecords.map((objectiveRecord) => !inSection(objectiveRecord) ? objectiveRecord : {
      ...objectiveRecord,
      order: positions.get(objectiveRecord.id),
    }),
  });
  const previous = bucket.pendingOrders.get(theaterId) ?? Promise.resolve();
  // 같은 Theater의 두 드래그는 직렬 전송하되 화면은 즉시 최신 순서를 그린다.
  const commit = previous.then(async () => {
    try {
      const changed = await putObjectiveOrder(theaterId, orderedIds, bucket.server);
      if (bucket.orderRevisions.get(theaterId) === revision) {
        for (const objectiveRecord of changed) applyObjectiveUpdateInBucket(bucket, objectiveRecord, true);
      }
    } catch {
      if (bucket.orderRevisions.get(theaterId) !== revision) return;
      try {
        const serverObjectiveRecords = await fetchObjectiveRecords(null, undefined, bucket.server);
        if (bucket.orderRevisions.get(theaterId) === revision) hydrateObjectiveRecordsInBucket(bucket, serverObjectiveRecords);
      } catch { /* 연결 복구 후 SSE/다음 조회가 다시 동기화한다. */ }
    }
  });
  bucket.pendingOrders.set(theaterId, commit);
  void commit.finally(() => {
    if (bucket.pendingOrders.get(theaterId) !== commit) return;
    bucket.pendingOrders.delete(theaterId);
    if (!bucket.suppressedOrders.delete(theaterId)) return;
    void fetchObjectiveRecords(null, undefined, bucket.server).then((serverObjectiveRecords) => {
      if (!bucket.pendingOrders.has(theaterId)) hydrateObjectiveRecordsInBucket(bucket, serverObjectiveRecords);
    }).catch(() => { /* 연결 복구 후 SSE/다음 조회가 다시 동기화한다. */ });
  });
}

function applyObjectiveUpdateInBucket(bucket: ServerConsoleBucket, objectiveRecord: ObjectiveRecord, confirmedOrder = false): void {
  const orderKey = bucket.pendingOrders.has(objectiveRecord.commodoreId)
    ? objectiveRecord.commodoreId
    : bucket.pendingOrders.has(objectiveRecord.theaterId) ? objectiveRecord.theaterId : null;
  const existing = findObjective(objectiveRecord.id, readBucketSnapshot(bucket));
  if (!confirmedOrder && orderKey !== null && objectiveRecord.order !== existing?.order) {
    bucket.suppressedOrders.add(orderKey);
    objectiveRecord = { ...objectiveRecord, order: existing?.order };
  }
  const index = bucket.serverState.objectiveRecords.findIndex((op) => op.id === objectiveRecord.id);
  const objectiveRecords = [...bucket.serverState.objectiveRecords];
  if (index === -1) objectiveRecords.push(objectiveRecord);
  else objectiveRecords[index] = objectiveRecord;
  applyPatchToBucket(bucket, { objectiveRecords });
}

export function applyObjectiveUpdate(objectiveRecord: ObjectiveRecord, confirmedOrder = false): void {
  applyObjectiveUpdateInBucket(getBucket(), objectiveRecord, confirmedOrder);
}

export function applyServerObjectiveUpdate(store: ServerStore, objectiveRecord: ObjectiveRecord, confirmedOrder = false): void {
  applyObjectiveUpdateInBucket(getBucket(store), objectiveRecord, confirmedOrder);
}

function applyObjectiveRemovedInBucket(bucket: ServerConsoleBucket, objectiveId: string): void {
  if (!findObjective(objectiveId, readBucketSnapshot(bucket))) return;
  const objectiveRecords = bucket.serverState.objectiveRecords.filter((objectiveRecord) => objectiveRecord.id !== objectiveId);
  const objectiveRecordNotifications = removeNotificationForObjective(bucket.serverState.objectiveRecordNotifications, objectiveId);
  const activeObjectiveId = bucket.serverState.activeObjectiveId === objectiveId ? null : bucket.serverState.activeObjectiveId;
  const selection = Object.entries(bucket.serverState.nestedBodySelection).filter(([parentId, bodyId]) => parentId !== objectiveId && bodyId !== objectiveId);
  const nestedBodySelection = selection.length === Object.keys(bucket.serverState.nestedBodySelection).length
    ? bucket.serverState.nestedBodySelection
    : Object.fromEntries(selection);
  applyPatchToBucket(bucket, {
    objectiveRecords,
    objectiveRecordNotifications,
    activeObjectiveId,
    nestedBodySelection,
    ...(activeObjectiveId === null ? { activeObjectiveAcknowledged: true } : {}),
  });
}

export function applyObjectiveRemoved(objectiveId: string): void {
  applyObjectiveRemovedInBucket(getBucket(), objectiveId);
}

export function applyServerObjectiveRemoved(store: ServerStore, objectiveId: string): void {
  applyObjectiveRemovedInBucket(getBucket(store), objectiveId);
}

export function hydrateGroups(groups: readonly ObjectiveGroup[]): void {
  setState({ groups });
}

export function hydrateServerGroups(store: ServerStore, groups: readonly ObjectiveGroup[]): void {
  applyPatchToBucket(getBucket(store), { groups });
}

function applyGroupUpdateInBucket(bucket: ServerConsoleBucket, group: ObjectiveGroup): void {
  const index = bucket.serverState.groups.findIndex((item) => item.id === group.id);
  const groups = [...bucket.serverState.groups];
  if (index === -1) groups.push(group);
  else groups[index] = group;
  applyPatchToBucket(bucket, { groups });
}

export function applyGroupUpdate(group: ObjectiveGroup): void {
  applyGroupUpdateInBucket(getBucket(), group);
}

export function applyServerGroupUpdate(store: ServerStore, group: ObjectiveGroup): void {
  applyGroupUpdateInBucket(getBucket(store), group);
}

function applyGroupRemovedInBucket(bucket: ServerConsoleBucket, groupId: string): void {
  if (!bucket.serverState.groups.some((item) => item.id === groupId)) return;
  applyPatchToBucket(bucket, { groups: bucket.serverState.groups.filter((item) => item.id !== groupId) });
}

export function applyGroupRemoved(groupId: string): void {
  applyGroupRemovedInBucket(getBucket(), groupId);
}

export function applyServerGroupRemoved(store: ServerStore, groupId: string): void {
  applyGroupRemovedInBucket(getBucket(store), groupId);
}

export function setActiveObjective(
  requestedObjectiveId: string | null,
  options?: { readonly acknowledged?: boolean; readonly fromStage?: boolean },
): void {
  if (options?.fromStage && isConversationStageEmpty()) return;
  if (requestedObjectiveId !== null && !options?.fromStage) resumeConversationStage();
  const bucket = getBucket();
  const nested = requestedObjectiveId === null ? null : nestedTarget(bucket.serverState, requestedObjectiveId);
  const objectiveId = nested ? nested.parentObjectiveId! : requestedObjectiveId;
  const acknowledged = objectiveId === null
    ? true
    : options?.acknowledged === false
      ? false
      : acknowledgeIdleArrival(objectiveId);
  if (objectiveId !== null) noteObjectiveFocused(objectiveId, bucket.server);
  const body = nested ? withNestedBody(bucket.serverState, nested.parentObjectiveId!, nested.id) : {};
  const selection = objectiveId !== null && bucket.serverState.selectedObjectiveId !== null ? { selectedObjectiveId: null } : {};
  if (
    bucket.serverState.activeObjectiveId === objectiveId
    && bucket.serverState.activeObjectiveAcknowledged === acknowledged
    && !("nestedBodySelection" in body)
    && !("selectedObjectiveId" in selection)
  ) return;
  applyPatchToBucket(bucket, { activeObjectiveId: objectiveId, activeObjectiveAcknowledged: acknowledged, ...body, ...selection });
}

export function selectObjective(objectiveId: string | null): void {
  const bucket = getBucket();
  const next = objectiveId !== null && objectiveId === bucket.serverState.activeObjectiveId ? null : objectiveId;
  if (bucket.serverState.selectedObjectiveId === next) return;
  applyPatchToBucket(bucket, { selectedObjectiveId: next });
}

export function ownObjectiveRuntime(): Readonly<Record<string, ObjectiveRuntimeState>> {
  return getBucket().rawObjectiveRuntime;
}

export function setObjectiveRuntime(objectiveId: string, next: ObjectiveRuntimeState): void {
  const bucket = getBucket();
  if (sameRuntimeState(bucket.rawObjectiveRuntime[objectiveId], next)) return;
  bucket.rawObjectiveRuntime = { ...bucket.rawObjectiveRuntime, [objectiveId]: next };
  applyPatchToBucket(bucket, {
    objectiveRecordRuntime: deriveNestedRuntime(
      bucket.rawObjectiveRuntime,
      bucket.nestedMembersByParent,
      bucket.pendingUseRequestIds,
      bucket.serverState.objectiveRecordRuntime,
    ),
  });
}

function sameRuntimeState(current: ObjectiveRuntimeState | undefined, next: ObjectiveRuntimeState): boolean {
  if (!current || current.lifecycle !== next.lifecycle) return false;
  if (current.lifecycle === "dormant" || next.lifecycle === "dormant") return true;
  return current.activity === next.activity;
}

export function clearObjectiveRuntime(objectiveId: string): void {
  const bucket = getBucket();
  if (!(objectiveId in bucket.rawObjectiveRuntime)) return;
  const next = { ...bucket.rawObjectiveRuntime };
  delete next[objectiveId];
  bucket.rawObjectiveRuntime = next;
  applyPatchToBucket(bucket, {
    objectiveRecordRuntime: deriveNestedRuntime(
      bucket.rawObjectiveRuntime,
      bucket.nestedMembersByParent,
      bucket.pendingUseRequestIds,
      bucket.serverState.objectiveRecordRuntime,
    ),
  });
}

export function setObjectiveUseRequestIds(ids: readonly string[]): void {
  const bucket = getBucket();
  const next = new Set(ids);
  if (next.size === bucket.pendingUseRequestIds.size && [...next].every((id) => bucket.pendingUseRequestIds.has(id))) return;
  bucket.pendingUseRequestIds = next;
  applyPatchToBucket(bucket, {
    objectiveRecordRuntime: deriveNestedRuntime(
      bucket.rawObjectiveRuntime,
      bucket.nestedMembersByParent,
      bucket.pendingUseRequestIds,
      bucket.serverState.objectiveRecordRuntime,
    ),
  });
}

function deriveNestedRuntime(
  raw: Readonly<Record<string, ObjectiveRuntimeState>>,
  membersByRoot: ReadonlyMap<string, readonly string[]>,
  pendingUseRequestIds: ReadonlySet<string>,
  previous: Readonly<Record<string, ObjectiveRuntimeState>>,
): Readonly<Record<string, ObjectiveRuntimeState>> {
  const result: Record<string, ObjectiveRuntimeState> = { ...raw };
  for (const id of pendingUseRequestIds) if (raw[id]?.lifecycle === "live") result[id] = { lifecycle: "live", activity: "awaiting" };
  for (const [rootId, memberIds] of membersByRoot) {
    const root = result[rootId];
    if (!root || root.lifecycle !== "live") continue;
    const members = memberIds.map((id) => result[id]).filter((value): value is Extract<ObjectiveRuntimeState, { lifecycle: "live" }> => value?.lifecycle === "live");
    const activity = liftNestedActivity(root.activity, members.map((member) => member.activity));
    if (activity !== root.activity) result[rootId] = { lifecycle: "live", activity };
  }
  const rawIds = Object.keys(result);
  if (rawIds.length === Object.keys(previous).length && rawIds.every((id) => sameRuntimeState(previous[id], result[id]!))) return previous;
  for (const id of rawIds) if (previous[id] && sameRuntimeState(previous[id], result[id]!)) result[id] = previous[id];
  return result;
}

export function setObjectiveRuntimeHydration(next: ObjectiveRuntimeHydration, error?: string): void {
  const bucket = getBucket();
  const nextError = next === "degraded" ? error ?? null : null;
  if (bucket.serverState.objectiveRecordRuntimeHydration === next && bucket.serverState.objectiveRecordRuntimeError === nextError) return;
  applyPatchToBucket(bucket, { objectiveRecordRuntimeHydration: next, objectiveRecordRuntimeError: nextError });
}

export function raiseObjectiveNotification(input: ClientNotification): void {
  if (!input.objectiveId) return;
  const bucket = getBucket();
  const objectiveRecord = bucket.serverState.objectiveRecords.find((item) => item.id === input.objectiveId);
  if (!objectiveRecord) return;
  const theaterId = objectiveRecord.theaterId ?? null;
  const theaterLabel = theaterLabelOf(
    typeof objectiveRecord.commodoreId === "string" ? objectiveRecord.commodoreId : null,
    theaterId,
    theaterFolderName(typeof objectiveRecord.cwd === "string" ? objectiveRecord.cwd : null),
  );
  const objectiveRecordLabel = objectiveRecord.title;
  const kind = mapNotificationKind(input.kind);
  notificationSeq += 1;
  applyPatchToBucket(bucket, {
    objectiveRecordNotifications: {
      ...bucket.serverState.objectiveRecordNotifications,
      [input.objectiveId]: {
        kind,
        objectiveId: input.objectiveId,
        theaterId,
        theaterLabel,
        objectiveRecordLabel,
        lastRaisedSeq: notificationSeq,
      },
    },
  });
}

export function revealObjectiveStage(): void {
  stowExpandedSurfaces();
}

export function focusObjective(requestedObjectiveId: string, options?: { readonly keepBody?: boolean }): void {
  const bucket = getBucket();
  const nested = nestedTarget(bucket.serverState, requestedObjectiveId);
  const objectiveId = nested ? nested.parentObjectiveId! : requestedObjectiveId;
  const objectiveRecord = bucket.serverState.objectiveRecords.find((item) => item.id === objectiveId);
  if (!objectiveRecord) return;
  resumeConversationStage();
  revealObjectiveStage();
  noteObjectiveFocused(objectiveId, bucket.server);
  const activeObjectiveAcknowledged = acknowledgeIdleArrival(objectiveId);
  const body = options?.keepBody === true && !nested ? {} : withNestedBody(bucket.serverState, objectiveId, nested ? nested.id : null);
  applyPatchToBucket(bucket, {
    activeObjectiveId: objectiveId,
    activeObjectiveAcknowledged,
    pendingObjectiveFocus: objectiveId,
    objectiveRecordNotifications: removeNotificationForObjective(bucket.serverState.objectiveRecordNotifications, objectiveId),
    selectedObjectiveId: null,
    ...body,
  });
}

export function consumeObjectiveFocus(): void {
  const bucket = getBucket();
  if (bucket.serverState.pendingObjectiveFocus === null) return;
  applyPatchToBucket(bucket, { pendingObjectiveFocus: null });
}

export function requestSideBarAddTheater(commodoreId: string): void {
  setState({ pendingSideBarAddTheater: commodoreId });
}

export function consumeSideBarAddTheater(): string | null {
  const commodoreId = sharedState.pendingSideBarAddTheater;
  if (commodoreId === null) return null;
  setState({ pendingSideBarAddTheater: null });
  return commodoreId;
}

export function requestObjectiveKeyboardFocus(objectiveId: string): void {
  setState({
    keyboardFocusRequest: {
      objectiveId,
      requestId: (sharedState.keyboardFocusRequest?.requestId ?? 0) + 1,
    },
  });
}

export function clearPendingSideBarSignals(): void {
  setState({ pendingSideBarAddTheater: null });
}

export function openKeyboardShortcuts(): void {
  if (sharedState.keyboardShortcutsOpen) return;
  setState({ keyboardShortcutsOpen: true });
}

export function closeKeyboardShortcuts(): void {
  if (!sharedState.keyboardShortcutsOpen) return;
  setState({ keyboardShortcutsOpen: false });
}

export function openFleetAtAGlance(): void {
  if (sharedState.fleetAtAGlanceOpen) return;
  setState({ fleetAtAGlanceOpen: true });
}

export function closeFleetAtAGlance(): void {
  if (!sharedState.fleetAtAGlanceOpen) return;
  setState({ fleetAtAGlanceOpen: false });
}

export function openFeatureCardsReplay(): void {
  if (sharedState.featureCardsReplayOpen) return;
  setState({ featureCardsReplayOpen: true });
}

export function closeFeatureCardsReplay(): void {
  if (!sharedState.featureCardsReplayOpen) return;
  setState({ featureCardsReplayOpen: false });
}

export function nextObjectiveId(order: readonly string[], currentId: string | null, delta: number): string | null {
  if (order.length === 0) return null;
  const current = currentId ? order.indexOf(currentId) : -1;
  const nextIndex = current === -1
    ? (delta > 0 ? 0 : order.length - 1)
    : (current + delta + order.length) % order.length;
  return order[nextIndex] ?? null;
}

export function resolveObjectiveGroup(
  objectiveRecord: ObjectiveRecord,
  groupById: ReadonlyMap<string, ObjectiveGroup>,
): ObjectiveGroup | null {
  if (!objectiveRecord.groupId) return null;
  const group = groupById.get(objectiveRecord.groupId);
  if (!group || group.theaterId !== objectiveRecord.theaterId) return null;
  return group;
}

export function sortObjectiveRecordsByOrder(
  objectiveRecords: readonly ObjectiveRecord[],
  objectiveRecordOrder: readonly string[],
): readonly ObjectiveRecord[] {
  if (objectiveRecordOrder.length === 0) return [...objectiveRecords].sort(compareObjectiveCreatedAt);
  const explicitOrder = new Map(objectiveRecordOrder.map((id, index) => [id, index]));
  return [...objectiveRecords].sort((left, right) => {
    const leftIndex = explicitOrder.get(left.id);
    const rightIndex = explicitOrder.get(right.id);
    if (leftIndex !== undefined && rightIndex !== undefined) return leftIndex - rightIndex;
    if (leftIndex !== undefined) return -1;
    if (rightIndex !== undefined) return 1;
    return compareObjectiveCreatedAt(left, right);
  });
}

export function flattenGroupedOrder(
  objectiveRecords: readonly ObjectiveRecord[],
  groups: readonly ObjectiveGroup[],
  objectiveRecordOrder: readonly string[],
  collapsedGroups: readonly string[] = [],
): readonly ObjectiveRecord[] {
  const sorted = sortObjectiveRecordsByOrder(objectiveRecords, objectiveRecordOrder);
  const collapsedSet = new Set(collapsedGroups);
  const sortedGroups = [...groups].sort((a, b) => a.order - b.order || a.createdAt - b.createdAt);
  const buckets = new Map<string | null, ObjectiveRecord[]>();
  for (const group of sortedGroups) buckets.set(group.id, []);
  buckets.set(null, []);
  for (const op of sorted) {
    const gid = op.groupId ?? null;
    if (gid !== null && buckets.has(gid)) {
      buckets.get(gid)!.push(op);
    } else {
      buckets.get(null)!.push(op);
    }
  }
  return [
    ...sortedGroups
      .filter((g) => !collapsedSet.has(g.id))
      .flatMap((g) => buckets.get(g.id) ?? []),
    ...(buckets.get(null) ?? []),
  ];
}

export function focusCycleObjectiveIds(
  objectiveRecords: readonly ObjectiveRecord[],
  groups: readonly ObjectiveGroup[],
  objectiveRecordOrder: readonly string[],
  collapsedGroups: readonly string[],
): readonly string[] {
  return flattenGroupedOrder(objectiveRecords, groups, objectiveRecordOrder, collapsedGroups)
    .map((objectiveRecord) => objectiveRecord.id);
}

export function compareObjectiveCreatedAt(left: ObjectiveRecord, right: ObjectiveRecord): number {
  return left.ts.createdAt - right.ts.createdAt || left.id.localeCompare(right.id);
}

export function openObjectiveSearch(seed?: string): void {
  setState({ objectiveRecordSearchOpen: true, objectiveRecordSearchSeed: seed ?? null, objectiveRecordSearchSeedNonce: sharedState.objectiveRecordSearchSeedNonce + 1 });
}

export function closeObjectiveSearch(): void {
  setState({ objectiveRecordSearchOpen: false, objectiveRecordSearchSeed: null, objectiveRecordSearchMode: null });
}

export function toggleObjectiveSearch(): void {
  if (sharedState.objectiveRecordSearchOpen) closeObjectiveSearch();
  else openObjectiveSearch();
}

export function setObjectiveSearchMode(mode: ConsoleState["objectiveRecordSearchMode"]): void {
  if (sharedState.objectiveRecordSearchMode === mode) return;
  setState({ objectiveRecordSearchMode: mode });
}

export function openWhatsNew(): void {
  const bucket = getBucket();
  if (bucket.serverState.releaseNotes.length === 0 || sharedState.whatsNewOpen) return;
  applyPatchToBucket(bucket, {
    whatsNewOpen: true,
    selectedReleaseNoteKey: bucket.serverState.selectedReleaseNoteKey ?? firstReleaseNoteKey(bucket.serverState.releaseNotes),
  });
}

export function closeWhatsNew(): void {
  if (!sharedState.whatsNewOpen) return;
  setState({ whatsNewOpen: false });
}

export function selectReleaseNote(key: string): void {
  const bucket = getBucket();
  if (!releaseNoteKeyExists(bucket.serverState.releaseNotes, key)) return;
  applyPatchToBucket(bucket, { selectedReleaseNoteKey: key });
}

export function openOnboarding(): void {
  const bucket = getBucket();
  if (bucket.serverState.onboardingOpen) return;
  applyPatchToBucket(bucket, { onboardingOpen: true });
}

export function closeOnboarding(): void {
  const settings = getGlobalSettingsStoreState().state;
  if (settings && !settings.seenFeatureTours.includes(COMMISSIONING_SEEN_KEY)) {
    rememberSeen([COMMISSIONING_SEEN_KEY]);
  }
  const bucket = getBucket();
  if (!bucket.serverState.onboardingOpen) return;
  applyPatchToBucket(bucket, { onboardingOpen: false });
}

export function resolveOnboardingOnBootstrap(targetStore?: ServerStore | null): void {
  const bucket = getBucket(targetStore);
  if (bucket.serverState.bootstrapped) return;
  const settings = getGlobalSettingsStoreState();
  if (settings.loadStatus === "pending") return;
  if (settings.loadStatus === "failed" || !settings.state) {
    applyPatchToBucket(bucket, { bootstrapped: true, onboardingOpen: false });
    return;
  }
  const commissioningSeen = settings.state.seenFeatureTours.includes(COMMISSIONING_SEEN_KEY)
    || readStoredCommissioningSeen();
  const shouldOpen = readCommodoreList().length === 0 && !commissioningSeen;
  applyPatchToBucket(bucket, { bootstrapped: true, onboardingOpen: shouldOpen ? true : bucket.serverState.onboardingOpen });
}

export async function migrateStoredCommissioningSeen(): Promise<boolean> {
  const bucket = getBucket();
  if (bucket.commissioningMigrationAttempted) return false;
  bucket.commissioningMigrationAttempted = true;
  const settings = getGlobalSettingsStoreState();
  if (settings.loadStatus !== "ready" || !settings.state) return false;
  if (settings.state.seenFeatureTours.includes(COMMISSIONING_SEEN_KEY)) return false;
  if (!readStoredCommissioningSeen()) return false;
  const saved = await setGlobalSettingsField(
    "seenFeatureTours",
    [...settings.state.seenFeatureTours, COMMISSIONING_SEEN_KEY],
  );
  if (saved && (bucket.server === null || getTransitionalServer() === bucket.server)) removeStoredCommissioningSeen();
  return saved;
}

export function pruneRemovedCommodoreTheater(commodoreId: string, theaterId: string): void {
  const bucket = getBucket();
  const snapshot = readBucketSnapshot(bucket);
  const objectiveRecordNotifications = pruneNotificationsForTheater(bucket.serverState.objectiveRecordNotifications, theaterId);
  const removedObjectiveIds = new Set(allObjectiveRecords(snapshot).filter((objectiveRecord) => objectiveRecord.commodoreId === commodoreId && objectiveRecord.theaterId === theaterId).map((objectiveRecord) => objectiveRecord.id));
  const activeObjectiveId = bucket.serverState.activeObjectiveId && removedObjectiveIds.has(bucket.serverState.activeObjectiveId) ? null : bucket.serverState.activeObjectiveId;
  const activeObjectiveAcknowledged = activeObjectiveId === null ? true : bucket.serverState.activeObjectiveAcknowledged;
  applyPatchToBucket(bucket, { activeObjectiveId, activeObjectiveAcknowledged, objectiveRecordNotifications });
}

export function dismissNotificationsForObjective(objectiveId: string): void {
  const bucket = getBucket();
  const objectiveRecordNotifications = removeNotificationForObjective(bucket.serverState.objectiveRecordNotifications, objectiveId);
  if (objectiveRecordNotifications === bucket.serverState.objectiveRecordNotifications) return;
  applyPatchToBucket(bucket, { objectiveRecordNotifications });
}

export function objectiveRecordSearchEntries(current: ConsoleState) {
  return buildObjectiveSearchEntries(current);
}

function removeNotificationForObjective(
  notifications: Readonly<Record<string, ObjectiveNotification>>,
  objectiveId: string,
): Readonly<Record<string, ObjectiveNotification>> {
  if (!notifications[objectiveId]) return notifications;
  const next = { ...notifications };
  delete next[objectiveId];
  return next;
}

function pruneNotificationsForTheater(
  notifications: Readonly<Record<string, ObjectiveNotification>>,
  theaterId: string,
): Readonly<Record<string, ObjectiveNotification>> {
  let changed = false;
  const next: Record<string, ObjectiveNotification> = {};
  for (const [objectiveId, notification] of Object.entries(notifications)) {
    if (notification.theaterId === theaterId) {
      changed = true;
      continue;
    }
    next[objectiveId] = notification;
  }
  return changed ? next : notifications;
}

function mapNotificationKind(kind: string): NotificationKind {
  const normalized = kind.toLowerCase();
  if (normalized === "ended" || normalized.includes(".end") || normalized.includes("done")) return "ended";
  return "input-waiting";
}

function readStoredNotificationPreferences(): NotificationPreferences {
  try {
    const stored = getTransitionalStorage().device.get(NOTIFICATION_PREFERENCES_STORAGE_KEY);
    if (!stored) return DEFAULT_NOTIFICATION_PREFERENCES;
    const parsed: unknown = JSON.parse(stored);
    if (!isNotificationPreferencesBlob(parsed)) return DEFAULT_NOTIFICATION_PREFERENCES;
    return {
      globalMute: parsed.preferences.globalMute,
      dnd: parsed.preferences.dnd,
      mutedTheaterIds: parsed.preferences.mutedTheaterIds,
    };
  } catch {
    return DEFAULT_NOTIFICATION_PREFERENCES;
  }
}

export function readStoredCommissioningSeen(): boolean {
  return getTransitionalStorage().device.get(COMMISSIONING_SEEN_STORAGE_KEY) === "1";
}

function removeStoredCommissioningSeen(): void {
  getTransitionalStorage().device.set(COMMISSIONING_SEEN_STORAGE_KEY, null);
}

function isNotificationPreferencesBlob(value: unknown): value is {
  readonly version: number;
  readonly preferences: NotificationPreferences;
} {
  if (!value || typeof value !== "object") return false;
  const blob = value as { readonly version?: unknown; readonly preferences?: unknown };
  if (blob.version !== NOTIFICATION_PREFERENCES_VERSION || !blob.preferences || typeof blob.preferences !== "object") return false;
  const prefs = blob.preferences as Partial<NotificationPreferences>;
  return typeof prefs.globalMute === "boolean"
    && typeof prefs.dnd === "boolean"
    && Boolean(prefs.mutedTheaterIds)
    && typeof prefs.mutedTheaterIds === "object";
}
