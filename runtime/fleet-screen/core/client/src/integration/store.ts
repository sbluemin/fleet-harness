import { getConversationMachine, moveConversation, onConversationMoved } from "../runtime/conversation-machine.js";
import { getFleetLead, getFleetMachines } from "../runtime/fleet.js";
import { isConversationStageEmpty, resumeConversationStage } from "../../../../features/workbench/client/conversation/conversation-surface-store.js";
import { remapReleaseNoteKey, firstReleaseNoteKey, releaseNoteKeyExists } from "../../../../features/updates/client/release-state.js";
import { createServerBucket } from "../runtime/server-bucket.js";
import type { ServerStore } from "../runtime/server-store.js";
import { getScreenStorage, hasScreenStorage } from "../runtime/screen-runtime.js";
import { COMMISSIONING_SEEN_KEY, rememberSeen } from "../../../../features/onboarding/client/seen-store.js";
import { startAwaitsFirstRequest } from "../../../../features/onboarding/client/start/start-progress.js";
import { liftNestedActivity } from "@fleet-console/protocol/features/objectives/shared/records/activity";
import type { ClientNotification } from "../../../../features/execution/shared/notifications.js";
import type { ObjectiveRuntimeHydration, ObjectiveRuntimeState } from "../../../../features/execution/shared/client-contract.js";

import { buildObjectiveSearchEntries } from "./objective-search.js";
import {
  getDisplaySettingsOwnerServer,
  getDisplaySettingsStoreState,
  getGlobalSettingsStoreState,
  setGlobalSettingsField,
  subscribeDisplaySettings,
} from "../../../../features/settings/client/global-settings-store.js";
import { readCommodoreList } from "../../../../features/commodore/client/commodore-list.js";
import { theaterFolderName, theaterLabelOf } from "../../../../features/commodore/client/theater-labels.js";
import { acknowledgeIdleArrival } from "../../../../features/execution/client/objective-marks.js";
import { noteObjectiveFocused } from "./palette-recent.js";
import { stowExpandedSurfaces } from "../chrome/expanded-surface/store.js";
import { observeConsoleVersion } from "./console-version.js";
import type {
  ConnectionState,
  ConsoleState,
  GlobalSettingsState,
  NotificationKind,
  NotificationPreferences,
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
export { COMMISSIONING_SEEN_KEY };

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
    consoleName: "",
    channel: "unknown",
    version: "",
    updateAvailable: false,
    latestVersion: null,
    shellUpdateRequired: false,
    updatePolicy: null,
    updateServerId: null,
    portMode: "dynamic",
    requestedPort: null,
    effectivePort: 0,
    portHonored: true,
    objectiveRecords: [],
    nestedObjectiveRecords: [],
    nestedBodySelection: {},
    objectiveRecordsHydrated: false,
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
    listeners: createListenerSet(),
    cachedSharedRef: null,
    cachedSnapshot: null,
  };
}

const chromeListeners = createListenerSet();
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

const buckets = createServerBucket<ServerConsoleBucket>({
  key: CONSOLE_STATE_RETAIN_KEY,
  create: (store) => createServerConsoleBucket(store),
  dispose: (bucket) => {
    resetBucketServerState(bucket);
    bucket.listeners.clear();
  },
});

const getBucket = buckets.of;

/** 그 목표(지휘관·구성원 포함)를 가진 머신. id는 함대에서 하나뿐이다. */
export function machineOfObjective(objectiveId: string): ServerStore | null {
  return getFleetMachines().find((server) => {
    const state = buckets.peek(server)?.serverState;
    return state !== undefined && (state.objectiveRecords.some((record) => record.id === objectiveId)
      || state.nestedObjectiveRecords.some((record) => record.id === objectiveId));
  }) ?? null;
}

/** 명시한 서버, 그 목표가 사는 머신, 대표의 순서로 고른다. 모르는 목표의 사건은 받은 서버가 함께 온다. */
const bucketOfObjective = (objectiveId: string, server?: ServerStore | null): ServerConsoleBucket =>
  getBucket(server ?? machineOfObjective(objectiveId) ?? getFleetLead());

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

  if (sharedChanged) chromeListeners.emit();
  if (serverChanged) emitBucket(bucket);
}

function resetBucketServerState(bucket: ServerConsoleBucket): void {
  bucket.rawObjectiveRuntime = {};
  bucket.nestedMembersByParent = new Map();
  bucket.pendingUseRequestIds = new Set();
  bucket.commissioningMigrationAttempted = false;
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
  setChromeState({ notificationPreferences: prefs });
}

export function getServerConsoleState(store: ServerStore | null): ConsoleState {
  return readBucketSnapshot(getBucket(store));
}

/** 그 서버의 상태나 화면 공통 상태(테마, 열린 창)가 바뀔 때 부른다. */
export function subscribeServerConsoleState(store: ServerStore | null, listener: () => void): () => void {
  const offs = [getBucket(store).listeners.subscribe(listener), chromeListeners.subscribe(listener)];
  return () => { for (const off of offs) off(); };
}

export function setServerConsoleState(store: ServerStore | null, patch: Partial<ConsoleState>): void {
  applyPatchToBucket(getBucket(store), patch);
}

/** 어느 머신의 것도 아닌 화면 공통 상태. */
export type ChromeState = SharedChromeState;
export const getChromeState = (): ChromeState => sharedState;
export const subscribeChromeState = chromeListeners.subscribe;

export function setChromeState(patch: Partial<ChromeState>): void {
  const changed = (Object.keys(patch) as (keyof ChromeState)[]).some((key) => sharedState[key] !== patch[key]);
  if (!changed) return;
  sharedState = { ...sharedState, ...patch };
  chromeListeners.emit();
}

/** 다른 함대로 갈 때 열어 둔 창을 닫는다. */
export function closeChromeWindows(): void {
  setChromeState({
    objectiveRecordSearchOpen: false,
    objectiveRecordSearchSeed: null,
    objectiveRecordSearchMode: null,
    whatsNewOpen: false,
    keyboardShortcutsOpen: false,
    fleetAtAGlanceOpen: false,
    featureCardsReplayOpen: false,
    pendingSideBarAddTheater: null,
  });
}

// 열린 대화는 하나다. 대화가 다른 머신으로 옮겨 가면 앞 머신의 선택을 거둔다.
onConversationMoved((_machine, previous) => clearObjectiveSelection(previous));

// MIGRATION: 아래 셋은 묶음 이관이 끝나면 지운다. 새로 부르지 않는다.
export const getState = (): ConsoleState => getServerConsoleState(getFleetLead());
export const setState = (patch: Partial<ConsoleState>): void => setServerConsoleState(getFleetLead(), patch);
export const subscribe = (listener: () => void): (() => void) => subscribeServerConsoleState(getFleetLead(), listener);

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
  bucket.nestedMembersByParent = members;
  const derived = !("objectiveRecordRuntime" in patch)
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

export function objectiveRecordsIncludingNested(current: ConsoleState): readonly ObjectiveRecord[] {
  return current.nestedObjectiveRecords.length === 0 ? current.objectiveRecords : [...current.objectiveRecords, ...current.nestedObjectiveRecords];
}
const allObjectiveRecords = objectiveRecordsIncludingNested;

export function findObjective(objectiveId: string, current: ConsoleState): ObjectiveRecord | null {
  return current.objectiveRecords.find((objectiveRecord) => objectiveRecord.id === objectiveId)
    ?? current.nestedObjectiveRecords.find((objectiveRecord) => objectiveRecord.id === objectiveId)
    ?? null;
}

export function nestedObjectiveRecordsOf(parentObjectiveId: string, current: ConsoleState): readonly ObjectiveRecord[] {
  return current.nestedObjectiveRecords.filter((objectiveRecord) => objectiveRecord.parentObjectiveId === parentObjectiveId);
}

export function selectNestedBody(parentObjectiveId: string, objectiveId: string | null, server?: ServerStore | null): void {
  const bucket = bucketOfObjective(parentObjectiveId, server);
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

export function setServerConnectionState(store: ServerStore, next: ConnectionState): void {
  setConnectionStateInBucket(getBucket(store), next);
}

export function setObjectiveRecordsViewActive(active: boolean): void {
  if (sharedState.objectiveRecordsViewActive === active) return;
  setChromeState({ objectiveRecordsViewActive: active });
}

export function setActiveTheme(theme: ThemeId): void {
  applyThemeToDocument(theme);
  setChromeState({ activeTheme: theme });
}

let lastSyncedThemeOwner: ServerStore | null | undefined = undefined;
let lastSyncedThemeSettings: GlobalSettingsState | null = null;

function syncActiveThemeFromGlobalSettings(): void {
  const displayOwner = getDisplaySettingsOwnerServer();
  const settingsState = getDisplaySettingsStoreState().state;
  if (displayOwner === lastSyncedThemeOwner && settingsState === lastSyncedThemeSettings) return;
  if (!settingsState?.theme) {
    lastSyncedThemeOwner = displayOwner;
    lastSyncedThemeSettings = settingsState;
    return;
  }
  if (!hasScreenStorage()) return;
  lastSyncedThemeOwner = displayOwner;
  lastSyncedThemeSettings = settingsState;
  const docTheme = typeof document !== "undefined" ? document.documentElement.getAttribute("data-theme") : settingsState.theme;
  if (sharedState.activeTheme !== settingsState.theme || docTheme !== settingsState.theme) {
    setActiveTheme(settingsState.theme);
  }
}

subscribeDisplaySettings(syncActiveThemeFromGlobalSettings);

function applyObserverStatusInBucket(bucket: ServerConsoleBucket, status: ObserverStatus): void {
  if (bucket.server) observeConsoleVersion(status.version, undefined, bucket.server);
  applyPatchToBucket(bucket, {
    consoleName: status.name,
    channel: status.channel,
    version: status.version,
    updateAvailable: status.updateAvailable,
    latestVersion: status.latestVersion ?? null,
    shellUpdateRequired: status.shellUpdateRequired === true,
    updatePolicy: status.updatePolicy ?? null,
    updateServerId: bucket.server?.connection.contract.get()?.server.id ?? null,
    portMode: status.portMode,
    requestedPort: status.requestedPort,
    effectivePort: status.effectivePort,
    portHonored: status.portHonored,
  });
}

export function applyServerObserverStatus(store: ServerStore, status: ObserverStatus): void {
  applyObserverStatusInBucket(getBucket(store), status);
}

// 릴리스 노트와 첫 안내는 함대의 대표 것 하나다.
export function beginReleaseNotesFetch(): void {
  setServerConsoleState(getFleetLead(), { releaseNotesLoading: true, releaseNotesError: null });
}

export function applyReleaseNotes(response: ReleaseNotesResponse, locale: ReleaseNotesLocale): void {
  const bucket = getBucket(getFleetLead());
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
  setServerConsoleState(getFleetLead(), { releaseNotesLoading: false, releaseNotesError: error });
}

function applyThemeToDocument(theme: ThemeId): void {
  if (typeof document !== "undefined") {
    document.documentElement.setAttribute("data-theme", theme);
  }
  const dev = getScreenStorage().device;
  dev.set(THEME_HINT_STORAGE_KEY, theme);
  dev.set(RETIRED_LAST_DARK_THEME_STORAGE_KEY, null);
}

function readThemeId(value: string | null | undefined): ThemeId | null {
  if (value === "dark" || value === "instrument" || value === "maritime" || value === "carbon") return "dark";
  if (value === "light" || value === "whites" || value === "daywatch" || value === "drydock") return "light";
  return null;
}

export function readStoredThemeHint(): ThemeId | null {
  return readThemeId(getScreenStorage().device.get(THEME_HINT_STORAGE_KEY));
}

export function readServerInjectedTheme(): ThemeId | null {
  if (typeof document === "undefined") return null;
  if (document.documentElement.getAttribute("data-theme-source") !== "server") return null;
  return readThemeId(document.documentElement.getAttribute("data-theme"));
}

/** 특정 서버의 DTO 캐시를 초기화한다(`incompatible` 재부팅·테스트용). 사람 초안 슬롯은 건드리지 않는다. */
export function resetServerConsoleDtoCache(store: ServerStore): void {
  const bucket = getBucket(store);
  resetBucketServerState(bucket);
  emitBucket(bucket);
}

function pruneRawRuntimeInBucket(bucket: ServerConsoleBucket, removedIds: Iterable<string>): boolean {
  let next: Record<string, ObjectiveRuntimeState> | null = null;
  for (const id of removedIds) {
    if (id in bucket.rawObjectiveRuntime) {
      if (next === null) next = { ...bucket.rawObjectiveRuntime };
      delete next[id];
    }
  }
  if (next === null) return false;
  bucket.rawObjectiveRuntime = next;
  return true;
}

function pruneNestedBodySelection(
  selection: Readonly<Record<string, string>>,
  removedIds: ReadonlySet<string>,
): Readonly<Record<string, string>> {
  const entries = Object.entries(selection).filter(([parentId, bodyId]) => !removedIds.has(parentId) && !removedIds.has(bodyId));
  return entries.length === Object.keys(selection).length ? selection : Object.fromEntries(entries);
}

function hydrateObjectiveRecordsInBucket(bucket: ServerConsoleBucket, objectiveRecords: readonly ObjectiveRecord[]): void {
  let extraPatch: Partial<ConsoleState> = {};
  if (bucket.serverState.objectiveRecordsHydrated) {
    const nextIds = new Set<string>();
    for (const record of objectiveRecords) {
      nextIds.add(record.id);
      for (const child of record.sessions ?? []) nextIds.add(child.id);
    }
    const disappeared = new Set<string>();
    for (const prev of bucket.serverState.objectiveRecords) {
      if (!nextIds.has(prev.id)) disappeared.add(prev.id);
    }
    for (const prev of bucket.serverState.nestedObjectiveRecords) {
      if (!nextIds.has(prev.id)) disappeared.add(prev.id);
    }
    if (disappeared.size > 0) {
      pruneRawRuntimeInBucket(bucket, disappeared);
      const nestedBodySelection = pruneNestedBodySelection(bucket.serverState.nestedBodySelection, disappeared);
      let objectiveRecordNotifications = bucket.serverState.objectiveRecordNotifications;
      for (const id of disappeared) {
        objectiveRecordNotifications = removeNotificationForObjective(objectiveRecordNotifications, id);
      }
      extraPatch = {
        ...(nestedBodySelection !== bucket.serverState.nestedBodySelection ? { nestedBodySelection } : {}),
        ...(objectiveRecordNotifications !== bucket.serverState.objectiveRecordNotifications ? { objectiveRecordNotifications } : {}),
      };
    }
  }
  applyPatchToBucket(bucket, { objectiveRecords, objectiveRecordsHydrated: true, ...extraPatch });
}

export function hydrateServerObjectiveRecords(store: ServerStore, objectiveRecords: readonly ObjectiveRecord[]): void {
  hydrateObjectiveRecordsInBucket(getBucket(store), objectiveRecords);
}

// 초기 요청 응답이 늦는 동안 launch 수화가 먼저 도착할 수 있다. 그 패널을 초기 응답이 덮어쓰지 않게 합친다.
function hydrateInitialObjectiveRecordsInBucket(bucket: ServerConsoleBucket, objectiveRecords: readonly ObjectiveRecord[]): void {
  const initialIds = new Set(objectiveRecords.map((objectiveRecord) => objectiveRecord.id));
  const launchedBeforeInitialHydration = bucket.serverState.objectiveRecords.filter((objectiveRecord) => !initialIds.has(objectiveRecord.id));
  applyPatchToBucket(bucket, { objectiveRecords: [...objectiveRecords, ...launchedBeforeInitialHydration], objectiveRecordsHydrated: true });
}

/** 특정 서버의 부팅 초기 Objective 목록을 그 서버 버킷에만 명시적으로 수화한다(늦은 응답 교차 오염 방지). */
export function hydrateInitialServerObjectiveRecords(store: ServerStore, objectiveRecords: readonly ObjectiveRecord[]): void {
  hydrateInitialObjectiveRecordsInBucket(getBucket(store), objectiveRecords);
}

export function objectiveRecordOrderFromNodes(objectiveRecords: readonly ObjectiveRecord[]): readonly string[] {
  return [...objectiveRecords].sort((left, right) => {
    if (left.order !== undefined && right.order !== undefined) return left.order - right.order || compareObjectiveCreatedAt(left, right);
    if (left.order !== undefined) return -1;
    if (right.order !== undefined) return 1;
    return compareObjectiveCreatedAt(left, right);
  }).map((objectiveRecord) => objectiveRecord.id);
}

function applyObjectiveUpdateInBucket(bucket: ServerConsoleBucket, objectiveRecord: ObjectiveRecord): void {
  const index = bucket.serverState.objectiveRecords.findIndex((op) => op.id === objectiveRecord.id);
  const objectiveRecords = [...bucket.serverState.objectiveRecords];
  if (index === -1) objectiveRecords.push(objectiveRecord);
  else objectiveRecords[index] = objectiveRecord;
  applyPatchToBucket(bucket, { objectiveRecords });
}

export function applyServerObjectiveUpdate(store: ServerStore, objectiveRecord: ObjectiveRecord): void {
  applyObjectiveUpdateInBucket(getBucket(store), objectiveRecord);
}

function applyObjectiveRemovedInBucket(bucket: ServerConsoleBucket, objectiveId: string): void {
  if (!findObjective(objectiveId, readBucketSnapshot(bucket))) return;
  const removedIds = new Set<string>([objectiveId, ...(bucket.nestedMembersByParent.get(objectiveId) ?? [])]);
  pruneRawRuntimeInBucket(bucket, removedIds);
  const objectiveRecords = bucket.serverState.objectiveRecords.filter((objectiveRecord) => objectiveRecord.id !== objectiveId);
  let objectiveRecordNotifications = bucket.serverState.objectiveRecordNotifications;
  for (const id of removedIds) {
    objectiveRecordNotifications = removeNotificationForObjective(objectiveRecordNotifications, id);
  }
  const activeObjectiveId = bucket.serverState.activeObjectiveId === objectiveId ? null : bucket.serverState.activeObjectiveId;
  const nestedBodySelection = pruneNestedBodySelection(bucket.serverState.nestedBodySelection, removedIds);
  applyPatchToBucket(bucket, {
    objectiveRecords,
    objectiveRecordNotifications,
    activeObjectiveId,
    nestedBodySelection,
    ...(activeObjectiveId === null ? { activeObjectiveAcknowledged: true } : {}),
  });
}

export function applyServerObjectiveRemoved(store: ServerStore, objectiveId: string): void {
  applyObjectiveRemovedInBucket(getBucket(store), objectiveId);
}

/** 목표의 대화를 연다. 대화는 그 목표가 사는 머신에 이어진다. `null`은 지금 연 대화의 선택을 푼다. */
export function setActiveObjective(
  requestedObjectiveId: string | null,
  options?: { readonly acknowledged?: boolean; readonly fromStage?: boolean; readonly server?: ServerStore | null },
): void {
  if (options?.fromStage && isConversationStageEmpty()) return;
  const bucket = requestedObjectiveId === null
    ? getBucket(options?.server ?? getConversationMachine())
    : bucketOfObjective(requestedObjectiveId, options?.server);
  if (requestedObjectiveId !== null) moveConversation(bucket.server);
  if (requestedObjectiveId !== null && !options?.fromStage) resumeConversationStage();
  const nested = requestedObjectiveId === null ? null : nestedTarget(bucket.serverState, requestedObjectiveId);
  const objectiveId = nested ? nested.parentObjectiveId! : requestedObjectiveId;
  const acknowledged = objectiveId === null
    ? true
    : options?.acknowledged === false
      ? false
      : acknowledgeIdleArrival(objectiveId, bucket.server);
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

/** 생략하면 지금 연 대화의 머신이다. */
export function clearObjectiveSelection(server: ServerStore | null = getConversationMachine()): void {
  const bucket = buckets.peek(server);
  if (!bucket) return;
  const { activeObjectiveId, activeObjectiveAcknowledged, selectedObjectiveId } = bucket.serverState;
  if (activeObjectiveId === null && activeObjectiveAcknowledged && selectedObjectiveId === null) return;
  applyPatchToBucket(bucket, { activeObjectiveId: null, activeObjectiveAcknowledged: true, selectedObjectiveId: null });
}

export function selectObjective(objectiveId: string | null, server?: ServerStore | null): void {
  const bucket = objectiveId === null ? getBucket(server ?? getConversationMachine()) : bucketOfObjective(objectiveId, server);
  const next = objectiveId !== null && objectiveId === bucket.serverState.activeObjectiveId ? null : objectiveId;
  if (bucket.serverState.selectedObjectiveId === next) return;
  applyPatchToBucket(bucket, { selectedObjectiveId: next });
}

export function ownObjectiveRuntime(targetStore: ServerStore | null): Readonly<Record<string, ObjectiveRuntimeState>> {
  return getBucket(targetStore).rawObjectiveRuntime;
}

export function setObjectiveRuntime(objectiveId: string, next: ObjectiveRuntimeState, targetStore?: ServerStore | null): void {
  const bucket = bucketOfObjective(objectiveId, targetStore);
  if (sameRuntimeState(bucket.rawObjectiveRuntime[objectiveId], next)) return;
  bucket.rawObjectiveRuntime = { ...bucket.rawObjectiveRuntime, [objectiveId]: next };
  applyPatchToBucket(bucket, runtimePatch(bucket));
}

function sameRuntimeState(current: ObjectiveRuntimeState | undefined, next: ObjectiveRuntimeState): boolean {
  if (!current || current.lifecycle !== next.lifecycle) return false;
  if (current.lifecycle === "dormant" || next.lifecycle === "dormant") return true;
  return current.activity === next.activity;
}

export function clearObjectiveRuntime(objectiveId: string, server?: ServerStore | null): void {
  const bucket = bucketOfObjective(objectiveId, server);
  if (!(objectiveId in bucket.rawObjectiveRuntime)) return;
  const next = { ...bucket.rawObjectiveRuntime };
  delete next[objectiveId];
  bucket.rawObjectiveRuntime = next;
  applyPatchToBucket(bucket, runtimePatch(bucket));
}

export function setObjectiveUseRequestIds(ids: readonly string[], targetStore: ServerStore | null): void {
  const bucket = getBucket(targetStore);
  const next = new Set(ids);
  if (next.size === bucket.pendingUseRequestIds.size && [...next].every((id) => bucket.pendingUseRequestIds.has(id))) return;
  bucket.pendingUseRequestIds = next;
  applyPatchToBucket(bucket, runtimePatch(bucket));
}

function runtimePatch(bucket: ServerConsoleBucket) {
  return {
    objectiveRecordRuntime: deriveNestedRuntime(
      bucket.rawObjectiveRuntime,
      bucket.nestedMembersByParent,
      bucket.pendingUseRequestIds,
      bucket.serverState.objectiveRecordRuntime,
    ),
  };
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

export function setObjectiveRuntimeHydration(next: ObjectiveRuntimeHydration, error: string | undefined, targetStore: ServerStore | null): void {
  const bucket = getBucket(targetStore);
  const nextError = next === "degraded" ? error ?? null : null;
  if (bucket.serverState.objectiveRecordRuntimeHydration === next && bucket.serverState.objectiveRecordRuntimeError === nextError) return;
  applyPatchToBucket(bucket, { objectiveRecordRuntimeHydration: next, objectiveRecordRuntimeError: nextError });
}

export function raiseObjectiveNotification(input: ClientNotification, server?: ServerStore | null): void {
  if (!input.objectiveId) return;
  const bucket = bucketOfObjective(input.objectiveId, server);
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

export function focusObjective(requestedObjectiveId: string, options?: { readonly keepBody?: boolean; readonly server?: ServerStore | null }): void {
  const bucket = bucketOfObjective(requestedObjectiveId, options?.server);
  const nested = nestedTarget(bucket.serverState, requestedObjectiveId);
  const objectiveId = nested ? nested.parentObjectiveId! : requestedObjectiveId;
  const objectiveRecord = bucket.serverState.objectiveRecords.find((item) => item.id === objectiveId);
  if (!objectiveRecord) return;
  moveConversation(bucket.server);
  resumeConversationStage();
  revealObjectiveStage();
  noteObjectiveFocused(objectiveId, bucket.server);
  const activeObjectiveAcknowledged = acknowledgeIdleArrival(objectiveId, bucket.server);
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
  const bucket = getBucket(getConversationMachine());
  if (bucket.serverState.pendingObjectiveFocus === null) return;
  applyPatchToBucket(bucket, { pendingObjectiveFocus: null });
}

export function requestSideBarAddTheater(commodoreId: string): void {
  setChromeState({ pendingSideBarAddTheater: commodoreId });
}

export function consumeSideBarAddTheater(): string | null {
  const commodoreId = sharedState.pendingSideBarAddTheater;
  if (commodoreId === null) return null;
  setChromeState({ pendingSideBarAddTheater: null });
  return commodoreId;
}

export function requestObjectiveKeyboardFocus(objectiveId: string): void {
  setChromeState({
    keyboardFocusRequest: {
      objectiveId,
      requestId: (sharedState.keyboardFocusRequest?.requestId ?? 0) + 1,
    },
  });
}

export function openKeyboardShortcuts(): void {
  if (sharedState.keyboardShortcutsOpen) return;
  setChromeState({ keyboardShortcutsOpen: true });
}

export function closeKeyboardShortcuts(): void {
  if (!sharedState.keyboardShortcutsOpen) return;
  setChromeState({ keyboardShortcutsOpen: false });
}

export function openFleetAtAGlance(): void {
  if (sharedState.fleetAtAGlanceOpen) return;
  setChromeState({ fleetAtAGlanceOpen: true });
}

export function closeFleetAtAGlance(): void {
  if (!sharedState.fleetAtAGlanceOpen) return;
  setChromeState({ fleetAtAGlanceOpen: false });
}

export function openFeatureCardsReplay(): void {
  if (sharedState.featureCardsReplayOpen) return;
  setChromeState({ featureCardsReplayOpen: true });
}

export function closeFeatureCardsReplay(): void {
  if (!sharedState.featureCardsReplayOpen) return;
  setChromeState({ featureCardsReplayOpen: false });
}

export function nextObjectiveId(order: readonly string[], currentId: string | null, delta: number): string | null {
  if (order.length === 0) return null;
  const current = currentId ? order.indexOf(currentId) : -1;
  const nextIndex = current === -1
    ? (delta > 0 ? 0 : order.length - 1)
    : (current + delta + order.length) % order.length;
  return order[nextIndex] ?? null;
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

export function compareObjectiveCreatedAt(left: ObjectiveRecord, right: ObjectiveRecord): number {
  return left.ts.createdAt - right.ts.createdAt || left.id.localeCompare(right.id);
}

export function openObjectiveSearch(seed?: string): void {
  setChromeState({ objectiveRecordSearchOpen: true, objectiveRecordSearchSeed: seed ?? null, objectiveRecordSearchSeedNonce: sharedState.objectiveRecordSearchSeedNonce + 1 });
}

export function closeObjectiveSearch(): void {
  setChromeState({ objectiveRecordSearchOpen: false, objectiveRecordSearchSeed: null, objectiveRecordSearchMode: null });
}

export function toggleObjectiveSearch(): void {
  if (sharedState.objectiveRecordSearchOpen) closeObjectiveSearch();
  else openObjectiveSearch();
}

export function setObjectiveSearchMode(mode: ConsoleState["objectiveRecordSearchMode"]): void {
  if (sharedState.objectiveRecordSearchMode === mode) return;
  setChromeState({ objectiveRecordSearchMode: mode });
}

export function openWhatsNew(): void {
  const bucket = getBucket(getFleetLead());
  if (bucket.serverState.releaseNotes.length === 0 || sharedState.whatsNewOpen) return;
  applyPatchToBucket(bucket, {
    whatsNewOpen: true,
    selectedReleaseNoteKey: bucket.serverState.selectedReleaseNoteKey ?? firstReleaseNoteKey(bucket.serverState.releaseNotes),
  });
}

export function closeWhatsNew(): void {
  if (!sharedState.whatsNewOpen) return;
  setChromeState({ whatsNewOpen: false });
}

export function selectReleaseNote(key: string): void {
  const bucket = getBucket(getFleetLead());
  if (!releaseNoteKeyExists(bucket.serverState.releaseNotes, key)) return;
  applyPatchToBucket(bucket, { selectedReleaseNoteKey: key });
}

export function openOnboarding(): void {
  const bucket = getBucket(getFleetLead());
  if (bucket.serverState.onboardingOpen) return;
  applyPatchToBucket(bucket, { onboardingOpen: true });
}

export function closeOnboarding(): void {
  const settings = getGlobalSettingsStoreState(getFleetLead()).state;
  if (settings && !settings.seenFeatureTours.includes(COMMISSIONING_SEEN_KEY)) {
    rememberSeen([COMMISSIONING_SEEN_KEY]);
  }
  const bucket = getBucket(getFleetLead());
  if (!bucket.serverState.onboardingOpen) return;
  applyPatchToBucket(bucket, { onboardingOpen: false });
}

export function resolveOnboardingOnBootstrap(server: ServerStore | null): void {
  const bucket = getBucket(server);
  if (bucket.serverState.bootstrapped) return;
  const settings = getGlobalSettingsStoreState(getFleetLead());
  if (settings.loadStatus === "pending") return;
  if (settings.loadStatus === "failed" || !settings.state) {
    applyPatchToBucket(bucket, { bootstrapped: true, onboardingOpen: false });
    return;
  }
  const commissioningSeen = settings.state.seenFeatureTours.includes(COMMISSIONING_SEEN_KEY)
    || readStoredCommissioningSeen();
  const commodores = readCommodoreList(getFleetLead());
  // 첫 사령관을 만들고 첫 부탁을 보내기 전에 앱을 껐으면 하던 데서 잇는다. 「나중에」로 나갔으면 그 기록이 없다.
  const shouldOpen = commodores.length === 0
    ? !commissioningSeen
    : startAwaitsFirstRequest(commodores.map((row) => row.commodoreId));
  applyPatchToBucket(bucket, { bootstrapped: true, onboardingOpen: shouldOpen ? true : bucket.serverState.onboardingOpen });
}

export async function migrateStoredCommissioningSeen(): Promise<boolean> {
  const bucket = getBucket(getFleetLead());
  if (bucket.commissioningMigrationAttempted) return false;
  bucket.commissioningMigrationAttempted = true;
  const settings = getGlobalSettingsStoreState(getFleetLead());
  if (settings.loadStatus !== "ready" || !settings.state) return false;
  if (settings.state.seenFeatureTours.includes(COMMISSIONING_SEEN_KEY)) return false;
  if (!readStoredCommissioningSeen()) return false;
  const saved = await setGlobalSettingsField(
    "seenFeatureTours",
    [...settings.state.seenFeatureTours, COMMISSIONING_SEEN_KEY],
    bucket.server,
  );
  if (saved) removeStoredCommissioningSeen();
  return saved;
}

export function pruneRemovedCommodoreTheater(commodoreId: string, theaterId: string, server: ServerStore | null): void {
  const bucket = getBucket(server);
  const snapshot = readBucketSnapshot(bucket);
  const objectiveRecordNotifications = pruneNotificationsForTheater(bucket.serverState.objectiveRecordNotifications, theaterId);
  const removedObjectiveIds = new Set(allObjectiveRecords(snapshot).filter((objectiveRecord) => objectiveRecord.commodoreId === commodoreId && objectiveRecord.theaterId === theaterId).map((objectiveRecord) => objectiveRecord.id));
  const runtimePruned = pruneRawRuntimeInBucket(bucket, removedObjectiveIds);
  const nestedBodySelection = pruneNestedBodySelection(bucket.serverState.nestedBodySelection, removedObjectiveIds);
  const activeObjectiveId = bucket.serverState.activeObjectiveId && removedObjectiveIds.has(bucket.serverState.activeObjectiveId) ? null : bucket.serverState.activeObjectiveId;
  const activeObjectiveAcknowledged = activeObjectiveId === null ? true : bucket.serverState.activeObjectiveAcknowledged;
  applyPatchToBucket(bucket, {
    activeObjectiveId,
    activeObjectiveAcknowledged,
    objectiveRecordNotifications,
    ...(nestedBodySelection !== bucket.serverState.nestedBodySelection ? { nestedBodySelection } : {}),
    ...(runtimePruned ? runtimePatch(bucket) : {}),
  });
}

export function dismissNotificationsForObjective(objectiveId: string, server?: ServerStore | null): void {
  const bucket = bucketOfObjective(objectiveId, server);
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
    const stored = getScreenStorage().device.get(NOTIFICATION_PREFERENCES_STORAGE_KEY);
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
  return getScreenStorage().device.get(COMMISSIONING_SEEN_STORAGE_KEY) === "1";
}

function removeStoredCommissioningSeen(): void {
  getScreenStorage().device.set(COMMISSIONING_SEEN_STORAGE_KEY, null);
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
