/**
 * Desktop renderer ↔ main bridge client interface, preload adapter, and in-memory fake.
 *
 * Matches `design/bridge-needs-screen.md` and `design/lane-design.md` §4 / §4.1:
 * - Domain 1-level grouping on `window.fleetDesktop` (`bootstrap`, `connections`, `shell`,
 *   `popups`, `pages`, `chrome`, `updates`, `on`).
 * - No `ipcRenderer`, no generic `invoke(name, ...)`, no generic `on(name, ...)`.
 * - Rejection errors use the unified `bridge_rejected:<reason>` convention.
 * - Zero Node or Electron imports (Contract R4).
 */
import { API_CONTRACT_MAJOR, API_CONTRACT_MINOR } from "@fleet-console/protocol/api/contract";
import type { JoinCause } from "@fleet-console/screen/connection";
import type { RemoteStreamCapabilities } from "@fleet-console/protocol/foundation/remote-stream/contract";
import type { ChromeBridgeClient, ChromeSnapshot } from "../bridge/chrome.js";
import {
  bridgeRejectionError,
  DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
  DEFAULT_COMPANION_SHORTCUT_ACCELERATOR,
  DEFAULT_DEVICE_STORAGE_MAX_BYTES,
  isValidCompanionShortcutAccelerator,
  isValidConnectionId,
  MAX_STORAGE_KEY_LENGTH,
  normalizeServerAddReason,
  sanitizeServerAddResult,
  POPUPS_BRIDGE_ACTIONS,
  SERVER_ADD_FAILURE_REASONS,
  STREAM_SENDER_BRIDGE_ACTIONS,
  utf8ByteLength,
  type BridgeAddConnectionResult,
  type BridgeApiContractInfo,
  type BridgeAppearanceInput,
  type BridgeAppearanceSurfaces,
  type BridgeAppUpdateState,
  type BridgeBrowserOpenHandoffEvent,
  type BridgeComputerStreamTargetMeta,
  type BridgeConnectionRecord,
  type BridgeConnectionStatus,
  type BridgeConnectionsWakeEvent,
  type BridgeExternalAddResult,
  type BridgeInsets,
  type BridgeJoinOutcome,
  type BridgeManagedCheckToolsResult,
  type BridgeManagedConsoleDetails,
  type BridgeManagedDetailsChangedEvent,
  type BridgeManagedFailure,
  type BridgeManagedLifecycle,
  type BridgeManagedPath,
  type BridgeManagedPhase,
  type BridgeManagedRelation,
  type BridgeManagedUnmanage,
  type BridgeOpenExternalResult,
  type BridgeOsPermissionStatus,
  type BridgePageBounds,
  type BridgePagePresentation,
  type BridgePagePresentationEntry,
  type BridgePageViewport,
  type BridgePopupCompleteToastMouseInput,
  type BridgePopupRect,
  type BridgePopupSetSlotsInput,
  type BridgePopupSlotInputMode,
  type BridgePopupSlotRect,
  type BridgeRejectionReason,
  type BridgeSocketClosedEvent,
  type BridgeSocketKind,
  type BridgeSocketMessageEvent,
  type BridgeSocketOpenFailure,
  type BridgeSocketOpenResult,
  type BridgeSocketOpenSuccess,
  type BridgeStorageEntry,
  type BridgeStorageSetInput,
  type BridgeStorageSetResult,
  type BridgeStreamSenderAckFrameInput,
  type BridgeStreamSenderCommand,
  type BridgeStreamSenderRawFrame,
  type BridgeStreamSenderSendPacketInput,
  type BridgeStreamSenderSyncComputerTargetsInput,
  type BridgeStreamSenderTargetEvent,
  type BridgeTitleBarCutouts,
  type BridgeWindowState,
  type BridgeWslDistro,
  type BridgeWslInspection,
  type BridgeManagedSshListResult,
  type BridgeSshJob,
  type CompanionAnchor,
  type CompanionChatBootstrapData,
  type CompanionChatTarget,
  type CompanionFocusTarget,
  type CompanionOpenMainWindowInput,
  type CompanionOverlayBootstrapData,
  type CompanionBehaviorPreferencesPatch,
  type CompanionSetShortcutInput,
  type CompanionShortcutState,
  type CompanionStateSnapshot,
  type CompanionWorkArea,
  type DesktopBootstrapData,
  type DesktopPreloadApi,
  type PopupLayerSlotId,
  type SanitizedServerAddResult,
  type ServerAddFailureReason,
} from "../bridge/index.js";

export {
  bridgeRejectionError,
  DEFAULT_COMPANION_SHORTCUT_ACCELERATOR,
  DEFAULT_DEVICE_STORAGE_MAX_BYTES,
  isValidCompanionShortcutAccelerator,
  isValidConnectionId,
  MAX_STORAGE_KEY_LENGTH,
  normalizeServerAddReason,
  sanitizeServerAddResult,
  SERVER_ADD_FAILURE_REASONS,
  utf8ByteLength,
  type BridgeAddConnectionResult,
  type BridgeApiContractInfo,
  type BridgeAppearanceInput,
  type BridgeAppearanceSurfaces,
  type BridgeAppUpdateState,
  type BridgeBrowserOpenHandoffEvent,
  type BridgeConnectionRecord,
  type BridgeConnectionStatus,
  type BridgeConnectionsWakeEvent,
  type BridgeExternalAddResult,
  type BridgeInsets,
  type BridgeJoinOutcome,
  type BridgeManagedCheckToolsResult,
  type BridgeManagedConsoleDetails,
  type BridgeManagedDetailsChangedEvent,
  type BridgeManagedFailure,
  type BridgeManagedLifecycle,
  type BridgeManagedPath,
  type BridgeManagedPhase,
  type BridgeManagedRelation,
  type BridgeManagedUnmanage,
  type BridgeOpenExternalResult,
  type BridgeOsPermissionStatus,
  type BridgePageBounds,
  type BridgePagePresentation,
  type BridgePagePresentationEntry,
  type BridgePageViewport,
  type BridgePopupCompleteToastMouseInput,
  type BridgePopupRect,
  type BridgePopupSetSlotsInput,
  type BridgePopupSlotInputMode,
  type BridgePopupSlotRect,
  type BridgeRejectionReason,
  type BridgeSocketClosedEvent,
  type BridgeSocketKind,
  type BridgeSocketMessageEvent,
  type BridgeSocketOpenFailure,
  type BridgeSocketOpenResult,
  type BridgeSocketOpenSuccess,
  type BridgeStorageEntry,
  type BridgeStorageSetInput,
  type BridgeStorageSetResult,
  type BridgeComputerStreamTargetMeta,
  type BridgeStreamSenderAckFrameInput,
  type BridgeStreamSenderCommand,
  type BridgeStreamSenderRawFrame,
  type BridgeStreamSenderSendPacketInput,
  type BridgeStreamSenderSyncComputerTargetsInput,
  type BridgeStreamSenderTargetEvent,
  type BridgeTitleBarCutouts,
  type BridgeWindowState,
  type BridgeWslDistro,
  type BridgeWslInspection,
  type BridgeManagedSshListResult,
  type BridgeSshJob,
  type CompanionAnchor,
  type CompanionChatBootstrapData,
  type CompanionChatTarget,
  type CompanionFocusTarget,
  type CompanionOpenMainWindowInput,
  type CompanionOverlayBootstrapData,
  type CompanionSetShortcutInput,
  type CompanionShortcutState,
  type CompanionStateSnapshot,
  type CompanionWorkArea,
  type DesktopBootstrapData,
  type DesktopPreloadApi,
  type PopupLayerSlotId,
  type SanitizedServerAddResult,
  type ServerAddFailureReason,
};

export type BridgePlatform = DesktopBootstrapData["platform"];
export type BridgeStorageMutation = BridgeStorageEntry;

export interface BridgeHostRequestEvent {
  readonly connectionId: string;
  readonly surfaceId: string;
  readonly action: "show" | "hide";
}

export type BridgeAttachmentEvent = import("../bridge/pages.js").BridgePageAttachmentEvent;

export interface BridgeDeviceFont {
  readonly family: string;
  readonly monospace: boolean;
}

export type BridgeUnsubscribe = () => void;

export interface DesktopBridgeClient {
  readonly bootstrap: DesktopBootstrapData;
  readonly connections: {
    add(input: { readonly accessLink: string }): Promise<BridgeAddConnectionResult>;
    forget(input: { readonly id: string }): Promise<{ readonly ok: true }>;
    rename(input: { readonly id: string; readonly label: string }): Promise<{ readonly ok: true }>;
    /** Shared-connection seam (`ConnectionTransport.join`): token-less `POST /api/v1/join` in main. */
    join(input: { readonly id: string; readonly cause: JoinCause }): Promise<BridgeJoinOutcome>;
    /** Shared-connection seam (`ClosedFlag.set`): persist and enforce `closed` in main. */
    setClosed(input: { readonly id: string; readonly closed: boolean }): Promise<{ readonly ok: true }>;
    cancelRelay(input: { readonly relayId: string }): Promise<{ readonly ok: true }>;
    socketOpen(input: {
      readonly id: string;
      readonly kind: BridgeSocketKind;
      readonly fields: Readonly<Record<string, string>>;
    }): Promise<BridgeSocketOpenResult>;
    socketSend(input: { readonly socketId: string; readonly data: string | Uint8Array }): Promise<{ readonly ok: boolean }>;
    socketAck(input: { readonly socketId: string; readonly bytes: number }): Promise<{ readonly ok: true }>;
    socketClose(input: { readonly socketId: string; readonly code?: number; readonly reason?: string }): Promise<{ readonly ok: true }>;
  };
  readonly shell: {
    signalReady(): Promise<{ readonly ok: true }>;
    setLocale(input: { readonly locale: string }): Promise<{ readonly ok: true }>;
    setAppearance(input: BridgeAppearanceInput): Promise<{ readonly ok: true }>;
    storageSet(input: BridgeStorageSetInput): Promise<BridgeStorageSetResult>;
    openLocalPath(input: { readonly path: string }): Promise<BridgeOpenExternalResult>;
    openExternal(input: { readonly url: string }): Promise<BridgeOpenExternalResult>;
    windowMinimize(): Promise<{ readonly ok: true }>;
    windowToggleMaximize(): Promise<{ readonly ok: true }>;
    windowClose(): Promise<{ readonly ok: true }>;
    titleBarSetBand(input: { readonly height: number }): Promise<{ readonly ok: true }>;
    titleBarSetBackdropTransparent(input: { readonly transparent: boolean }): Promise<{ readonly ok: true }>;
    managedRun(input: { readonly target: string; readonly action: "start" | "restart" | "stop" }): Promise<{ readonly ok: boolean; readonly reason?: string }>;
    managedRequestPermission(input: { readonly target: string; readonly kind: "screen-recording" | "accessibility" }): Promise<{ readonly ok: boolean }>;
    managedPrepareCapture(input: { readonly target: string; readonly windowId: string }): Promise<
      | { readonly ok: true; readonly expiresInMs: number }
      | { readonly ok: false; readonly reason: "screen-recording-permission" | "unavailable" }
    >;
    managedClearCapture(): Promise<{ readonly ok: true }>;
    chooseStartupConsole(): Promise<{ readonly target: string | null }>;
    managedWslList(): Promise<
      | { readonly ok: true; readonly distros: readonly BridgeWslDistro[]; readonly wsl2Unavailable?: boolean }
      | { readonly ok: false; readonly error: "failed" }
    >;
    managedWslInspect(input: { readonly distro: string }): Promise<
      | { readonly ok: true; readonly inspection: BridgeWslInspection }
      | { readonly ok: false; readonly error: "unusable" | "failed" }
    >;
    managedWslAdd(input: { readonly distro: string }): Promise<
      | { readonly ok: true; readonly target: string }
      | { readonly ok: false; readonly error: "unusable" | "failed" }
    >;
    managedGetDetails(input: { readonly target: string }): Promise<{ readonly details: BridgeManagedConsoleDetails | null }>;
    managedCheckTools(input: { readonly target: string }): Promise<BridgeManagedCheckToolsResult>;
    managedTakeOver(input: { readonly target: string }): Promise<{ readonly ok: boolean; readonly reason?: string }>;
    managedMaintenance(input: { readonly target: string; readonly kind: "node-only" | "migrate-legacy" }): Promise<{ readonly ok: boolean; readonly reason?: string }>;
    managedRemove(input: { readonly target: string }): Promise<{ readonly ok: boolean; readonly reason?: string }>;
    managedSshList(): Promise<BridgeManagedSshListResult>;
    managedSshConnect(input: { readonly address: string }): Promise<{ readonly job: BridgeSshJob | null }>;
    managedSshTrust(input: { readonly address: string; readonly fingerprint: string }): Promise<{ readonly ok: boolean; readonly reason?: string }>;
    managedSshDismiss(input: { readonly address: string }): Promise<{ readonly ok: true }>;
    managedSetAutostart(input: { readonly target: string; readonly on: boolean }): Promise<{ readonly ok: boolean; readonly reason?: string }>;
    managedUninstall(input: { readonly target: string }): Promise<{ readonly ok: boolean; readonly reason?: string }>;
    managedOpenLogsFolder(input?: { readonly target?: string }): Promise<{ readonly ok: true }>;
  };
  readonly popups: {
    setState(input: { readonly holdCount: number; readonly showCount: number }): Promise<{ readonly ok: true }>;
    setSlots(input: BridgePopupSetSlotsInput): Promise<{ readonly ok: true }>;
    completeToastMouse(input: BridgePopupCompleteToastMouseInput): Promise<{ readonly ok: true }>;
  };
  readonly pages: {
    attach(input: { readonly connectionId: string; readonly surfaceId: string; readonly bounds: BridgePageBounds | null }): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }>;
    setBounds(input: { readonly connectionId: string; readonly surfaceId: string; readonly bounds: BridgePageBounds }): Promise<{ readonly ok: true }>;
    detach(input: { readonly connectionId: string; readonly surfaceId: string }): Promise<{ readonly ok: true }>;
    selectSpace(input: { readonly connectionId: string; readonly surfaceId: string; readonly spaceId: string }): Promise<{ readonly ok: true }>;
    focusWindow(input: { readonly connectionId: string; readonly surfaceId: string }): Promise<{ readonly ok: true }>;
    closeWindow(input: { readonly connectionId: string; readonly surfaceId: string }): Promise<{ readonly ok: true }>;
    setForwardedShortcuts(input: { readonly chords: readonly string[] }): Promise<{ readonly ok: true }>;
    attachmentResult(input: { readonly requestId: string; readonly accepted: boolean }): Promise<{ readonly ok: true }>;
  };
  /** Fleet Browser React chrome bridge domain (`bridge/chrome.ts`). */
  readonly chrome: ChromeBridgeClient;
  readonly updates: {
    check(): Promise<{ readonly ok: true }>;
    download(): Promise<{ readonly ok: true }>;
    install(): Promise<{ readonly ok: true }>;
  };
  readonly companion: {
    getState(): Promise<CompanionStateSnapshot>;
    enter(): Promise<{ readonly ok: true }>;
    setEnabled(input: { readonly enabled: boolean }): Promise<CompanionStateSnapshot>;
    setShortcut(input: CompanionSetShortcutInput): Promise<CompanionStateSnapshot>;
    summonChat(): Promise<{ readonly ok: true }>;
    setPreferences(input: CompanionBehaviorPreferencesPatch): Promise<CompanionStateSnapshot>;
    closeChat(): Promise<{ readonly ok: true }>;
    openMainWindow(input?: CompanionOpenMainWindowInput): Promise<{ readonly ok: true }>;
  };
  readonly streamSender: {
    reportCapabilities(input: { readonly capabilities: RemoteStreamCapabilities }): Promise<{ readonly ok: true }>;
    syncComputerTargets(input: BridgeStreamSenderSyncComputerTargetsInput): Promise<{ readonly ok: true }>;
    sendPacket(input: BridgeStreamSenderSendPacketInput): Promise<{ readonly ok: boolean }>;
    reportTargetEvent(input: BridgeStreamSenderTargetEvent): Promise<{ readonly ok: true }>;
    ackFrame(input: BridgeStreamSenderAckFrameInput): Promise<{ readonly ok: true }>;
  };
  readonly on: {
    connectionsChanged(listener: (payload: { readonly all: readonly BridgeConnectionRecord[]; readonly homeId: string | null }) => void): BridgeUnsubscribe;
    connectionsWake(listener: (payload: BridgeConnectionsWakeEvent) => void): BridgeUnsubscribe;
    connectionsExternalAdd(listener: (payload: BridgeExternalAddResult) => void): BridgeUnsubscribe;
    socketMessage(listener: (payload: BridgeSocketMessageEvent) => void): BridgeUnsubscribe;
    socketClosed(listener: (payload: BridgeSocketClosedEvent) => void): BridgeUnsubscribe;
    insetsChanged(listener: (payload: BridgeInsets) => void): BridgeUnsubscribe;
    windowStateChanged(listener: (payload: BridgeWindowState) => void): BridgeUnsubscribe;
    titleBarCutoutsChanged(listener: (payload: BridgeTitleBarCutouts) => void): BridgeUnsubscribe;
    managedTargetsChanged(listener: (payload: { readonly targets: readonly string[] }) => void): BridgeUnsubscribe;
    managedSshJobsChanged(listener: (payload: { readonly jobs: readonly BridgeSshJob[] }) => void): BridgeUnsubscribe;
    managedDetailsChanged(listener: (payload: BridgeManagedDetailsChangedEvent) => void): BridgeUnsubscribe;
    openBrowserHandoff(listener: (payload: BridgeBrowserOpenHandoffEvent) => void): BridgeUnsubscribe;
    storagePrefixRemoved(listener: (payload: { readonly prefix: string }) => void): BridgeUnsubscribe;
    viewportChanged(listener: (payload: BridgePageViewport | null) => void): BridgeUnsubscribe;
    presentationChanged(listener: (payload: BridgePagePresentationEntry) => void): BridgeUnsubscribe;
    hostRequest(listener: (payload: BridgeHostRequestEvent) => void): BridgeUnsubscribe;
    attachment(listener: (payload: BridgeAttachmentEvent) => void): BridgeUnsubscribe;
    chromeSnapshot(listener: (snapshot: ChromeSnapshot) => void): BridgeUnsubscribe;
    updatesStateChanged(listener: (payload: BridgeAppUpdateState) => void): BridgeUnsubscribe;
    companionStateChanged(listener: (payload: CompanionStateSnapshot) => void): BridgeUnsubscribe;
    companionFocusCommodore(listener: (payload: CompanionFocusTarget) => void): BridgeUnsubscribe;
    streamSenderCommand(listener: (payload: BridgeStreamSenderCommand) => void): BridgeUnsubscribe;
    streamSenderFrame(listener: (payload: BridgeStreamSenderRawFrame) => void): BridgeUnsubscribe;
  };
}

declare global {
  interface Window {
    fleetDesktop?: DesktopPreloadApi | DesktopBridgeClient;
  }
}

export const DEFAULT_STORAGE_MAX_BYTES = DEFAULT_DEVICE_STORAGE_MAX_BYTES;
export const MAX_CONNECTION_ID_LENGTH = 64;

export function computeStorageBytes(entries: Iterable<readonly [string, string]>): number {
  let total = 0;
  for (const [key, value] of entries) {
    total += utf8ByteLength(key) + utf8ByteLength(value);
  }
  return total;
}

export function createBridgeRejectionError(reason: BridgeRejectionReason): Error {
  return bridgeRejectionError(reason);
}

export function createBridgeUnavailableError(action: string): Error {
  return new Error(`bridge_unavailable:${action}`);
}

export type BridgePreloadDomainName = "shell" | "connections" | "pages" | "popups" | "chrome" | "updates" | "companion" | "streamSender";

export type BridgeDomainKey =
  | "bootstrap"
  | BridgePreloadDomainName
  | "on";

export type BridgeDomainSource = "preload" | "preload-partial" | "unavailable" | "memory-fake";

export type BridgeDomainSources = Readonly<Record<BridgeDomainKey, BridgeDomainSource>>;

export interface ResolvedDesktopBridge {
  readonly mode: "preload" | "memory-fake";
  readonly bridge: DesktopBridgeClient;
  /** Per-domain provenance showing whether each domain comes from real preload, is unavailable, or runs in preview memory-fake mode. */
  readonly domainSources: BridgeDomainSources;
  /** Domains backed by real preload (fully or partially). Empty in `"memory-fake"` mode. */
  readonly preloadDomains: readonly BridgeDomainKey[];
  /** Domains unavailable in `"preload"` mode (never filled in with fake data). Empty in `"memory-fake"` mode. */
  readonly unavailableDomains: readonly BridgeDomainKey[];
  /** Expected preload methods (`"<domain>.<method>"`) missing from `window.fleetDesktop` in `"preload"` mode. Each rejects with `bridge_unavailable:<domain>.<method>`. */
  readonly missingMethods: readonly string[];
  /** Expected preload event topics (`on.<preloadMethod>`) missing from `window.fleetDesktop.on` in `"preload"` mode. Each subscribes as a silent no-op. */
  readonly missingTopics: readonly string[];
  /** Event topics wired to real preload `on.*`. */
  readonly onPreloadTopics: readonly string[];
  /** In-memory fake controller. Present ONLY in `"memory-fake"` mode (unit tests / standalone preview); always `undefined` in `"preload"` mode. */
  readonly fake?: MemoryDesktopBridgeController;
}

const ALL_BRIDGE_DOMAINS: readonly BridgeDomainKey[] = Object.freeze([
  "bootstrap",
  "shell",
  "connections",
  "popups",
  "pages",
  "chrome",
  "updates",
  "companion",
  "streamSender",
  "on",
]);

/** Required main-window preload domains exposed by `preload/api.ts` (`DESKTOP_BRIDGE_DOMAINS`). */
export const PRELOAD_BRIDGE_DOMAINS: readonly BridgePreloadDomainName[] = Object.freeze([
  "shell",
  "connections",
  "pages",
  "popups",
  "chrome",
  "updates",
  "companion",
  "streamSender",
]);

/**
 * Exact 1:1 catalog of methods consumed from main-window preload (`preload/api.ts`).
 * Any drift against `createScreenPreloadApi` breaks the preload-parity contract test.
 */
export const PRELOAD_BRIDGE_METHODS = Object.freeze({
  shell: Object.freeze([
    "signalReady",
    "setLocale",
    "setAppearance",
    "storageSet",
    "openLocalPath",
    "openExternal",
    "windowMinimize",
    "windowToggleMaximize",
    "windowClose",
    "titleBarSetBand",
    "titleBarSetBackdropTransparent",
    "managedRun",
    "managedRequestPermission",
    "managedPrepareCapture",
    "managedClearCapture",
    "chooseStartupConsole",
    "managedWslList",
    "managedWslInspect",
    "managedWslAdd",
    "managedGetDetails",
    "managedCheckTools",
    "managedTakeOver",
    "managedMaintenance",
    "managedRemove",
    "managedSshList",
    "managedSshConnect",
    "managedSshTrust",
    "managedSshDismiss",
    "managedSetAutostart",
    "managedUninstall",
    "managedOpenLogsFolder",
  ] as const satisfies readonly (keyof DesktopBridgeClient["shell"])[]),
  connections: Object.freeze([
    "add",
    "forget",
    "rename",
    "join",
    "setClosed",
    "cancelRelay",
    "socketOpen",
    "socketSend",
    "socketAck",
    "socketClose",
  ] as const satisfies readonly (keyof DesktopBridgeClient["connections"])[]),
  pages: Object.freeze([
    "attach",
    "setBounds",
    "detach",
    "selectSpace",
    "focusWindow",
    "closeWindow",
    "setForwardedShortcuts",
    "attachmentResult",
  ] as const satisfies readonly (keyof DesktopBridgeClient["pages"])[]),
  popups: Object.freeze([
    "setState",
    "setSlots",
    "completeToastMouse",
  ] as const satisfies readonly (keyof DesktopBridgeClient["popups"])[]),
  chrome: Object.freeze([
    "navigate",
    "newTab",
    "selectTab",
    "closeTab",
    "selectSpace",
    "setStripPrefs",
    "detach",
    "reattach",
    "requestHide",
    "openExternal",
    "setDraft",
    "suggest",
    "setSuggestEnabled",
    "captureScreenshot",
    "annotateInspect",
    "deliverAttachment",
    "setViewport",
    "setViewportPan",
    "sendViewportPanInput",
    "setViewerQuality",
    "setProfile",
    "setDefaultProfile",
    "listImportSources",
    "importChromeProfile",
    "clearProfile",
    "answerPageDialog",
    "setControl",
    "sendRemoteInput",
    "answerSelectPopup",
    "answerPermission",
    "openFileChooser",
    "cancelFileChooser",
    "pickPassword",
    "answerPasswordPrompt",
    "setPasswordRevealRect",
    "openRemoteFrames",
    "remoteStreamControl",
    "setPresenceActive",
    "sendPresence",
  ] as const satisfies readonly (keyof ChromeBridgeClient)[]),
  updates: Object.freeze([
    "check",
    "download",
    "install",
  ] as const satisfies readonly (keyof DesktopBridgeClient["updates"])[]),
  companion: Object.freeze([
    "getState",
    "setEnabled",
    "setShortcut",
    "summonChat",
    "setPreferences",
    "enter",
    "closeChat",
    "openMainWindow",
  ] as const satisfies readonly (keyof DesktopBridgeClient["companion"])[]),
  streamSender: Object.freeze([
    "reportCapabilities",
    "syncComputerTargets",
    "sendPacket",
    "reportTargetEvent",
    "ackFrame",
  ] as const satisfies readonly (keyof DesktopBridgeClient["streamSender"])[]),
} as const);

export interface PreloadOnTopicMapping {
  readonly clientMethod: keyof DesktopBridgeClient["on"];
  readonly preloadMethod: string;
}

/**
 * Exact 1:1 catalog of event subscriptions consumed from main-window preload (`preload/api.ts`).
 * Any drift against `createScreenPreloadApi` breaks the preload-parity contract test.
 */
export const PRELOAD_ON_TOPIC_MAPPINGS: readonly PreloadOnTopicMapping[] = Object.freeze([
  { clientMethod: "insetsChanged", preloadMethod: "shellInsetsChanged" },
  { clientMethod: "windowStateChanged", preloadMethod: "shellWindowStateChanged" },
  { clientMethod: "titleBarCutoutsChanged", preloadMethod: "shellTitleBarCutoutsChanged" },
  { clientMethod: "storagePrefixRemoved", preloadMethod: "shellStoragePrefixRemoved" },
  { clientMethod: "managedTargetsChanged", preloadMethod: "shellManagedTargetsChanged" },
  { clientMethod: "managedSshJobsChanged", preloadMethod: "shellManagedSshJobsChanged" },
  { clientMethod: "managedDetailsChanged", preloadMethod: "shellManagedDetailsChanged" },
  { clientMethod: "openBrowserHandoff", preloadMethod: "shellOpenBrowserHandoff" },
  { clientMethod: "connectionsChanged", preloadMethod: "connectionsChanged" },
  { clientMethod: "connectionsExternalAdd", preloadMethod: "connectionsExternalAdd" },
  { clientMethod: "connectionsWake", preloadMethod: "connectionsWake" },
  { clientMethod: "socketMessage", preloadMethod: "connectionsSocketMessage" },
  { clientMethod: "socketClosed", preloadMethod: "connectionsSocketClosed" },
  { clientMethod: "viewportChanged", preloadMethod: "pagesViewportChanged" },
  { clientMethod: "presentationChanged", preloadMethod: "pagesPresentationChanged" },
  { clientMethod: "hostRequest", preloadMethod: "pagesHostRequest" },
  { clientMethod: "attachment", preloadMethod: "pagesAttachment" },
  { clientMethod: "chromeSnapshot", preloadMethod: "chromeSnapshot" },
  { clientMethod: "updatesStateChanged", preloadMethod: "updatesStateChanged" },
  { clientMethod: "companionStateChanged", preloadMethod: "companionStateChanged" },
  { clientMethod: "companionFocusCommodore", preloadMethod: "companionFocusCommodore" },
  { clientMethod: "streamSenderCommand", preloadMethod: "streamSenderCommand" },
  { clientMethod: "streamSenderFrame", preloadMethod: "streamSenderFrame" },
]);

const NOOP_UNSUBSCRIBE: BridgeUnsubscribe = () => {};
const noopTopicSubscribe = (): BridgeUnsubscribe => NOOP_UNSUBSCRIBE;

export function createAllMemoryFakeDomainSources(): BridgeDomainSources {
  return {
    bootstrap: "memory-fake",
    shell: "memory-fake",
    connections: "memory-fake",
    popups: "memory-fake",
    pages: "memory-fake",
    chrome: "memory-fake",
    updates: "memory-fake",
    companion: "memory-fake",
    streamSender: "memory-fake",
    on: "memory-fake",
  };
}

function adaptPreloadDomain(
  domain: BridgePreloadDomainName,
  rawDomain: Record<string, unknown> | null,
  requiredMethods: readonly string[],
  missingMethods: string[],
): { readonly adapted: Record<string, unknown>; readonly source: BridgeDomainSource } {
  const adapted: Record<string, unknown> = {};
  let realCount = 0;
  for (const method of requiredMethods) {
    if (rawDomain && typeof rawDomain[method] === "function") {
      adapted[method] = (rawDomain[method] as (...a: unknown[]) => unknown).bind(rawDomain);
      realCount += 1;
    } else {
      const qualified = `${domain}.${method}`;
      missingMethods.push(qualified);
      adapted[method] = async () => {
        throw createBridgeUnavailableError(qualified);
      };
    }
  }
  const source: BridgeDomainSource =
    realCount === requiredMethods.length
      ? "preload"
      : realCount > 0
        ? "preload-partial"
        : "unavailable";
  return { adapted, source };
}

/**
 * Resolves `window.fleetDesktop` exposed by `preload/screen.ts` (`DesktopPreloadApi`) into a
 * `DesktopBridgeClient`.
 *
 * Strict separation invariant:
 * - The in-memory fake (`createMemoryDesktopBridge`) is used ONLY when `window.fleetDesktop`
 *   is completely absent (`undefined` / `null` — unit tests and standalone `?diagnostic=1`
 *   browser preview).
 * - Whenever `window.fleetDesktop` is present, ZERO fake methods, domains, or topics are ever
 *   mixed in. A malformed preload without `bootstrap` throws `bridge_unavailable:bootstrap`;
 *   any missing required method rejects with `bridge_unavailable:<domain>.<method>`, and any
 *   missing event topic subscribes as a silent no-op so real UI never displays fabricated data.
 */
export function resolveDesktopBridge(
  targetWindow: { readonly fleetDesktop?: unknown } | undefined = typeof window !== "undefined" ? window : undefined,
): ResolvedDesktopBridge {
  const raw = targetWindow?.fleetDesktop as Record<string, unknown> | undefined | null;
  if (raw === undefined || raw === null) {
    const fake = createMemoryDesktopBridge();
    return {
      mode: "memory-fake",
      bridge: fake.bridge,
      domainSources: createAllMemoryFakeDomainSources(),
      preloadDomains: [],
      unavailableDomains: [],
      missingMethods: [],
      missingTopics: [],
      onPreloadTopics: [],
      fake,
    };
  }
  if (
    typeof raw !== "object"
    || Array.isArray(raw)
    || !raw.bootstrap
    || typeof raw.bootstrap !== "object"
    || Array.isArray(raw.bootstrap)
  ) {
    throw createBridgeUnavailableError("bootstrap");
  }

  const realBootstrap = raw.bootstrap as DesktopBootstrapData;
  const missingMethods: string[] = [];
  const missingTopics: string[] = [];
  const onPreloadTopics: string[] = [];

  const getRawObject = (key: string): Record<string, unknown> | null =>
    raw[key] && typeof raw[key] === "object" ? (raw[key] as Record<string, unknown>) : null;

  const shellResult = adaptPreloadDomain(
    "shell",
    getRawObject("shell"),
    PRELOAD_BRIDGE_METHODS.shell,
    missingMethods,
  );
  const connectionsResult = adaptPreloadDomain(
    "connections",
    getRawObject("connections"),
    PRELOAD_BRIDGE_METHODS.connections,
    missingMethods,
  );
  const pagesResult = adaptPreloadDomain(
    "pages",
    getRawObject("pages"),
    PRELOAD_BRIDGE_METHODS.pages,
    missingMethods,
  );
  const popupsResult = adaptPreloadDomain(
    "popups",
    getRawObject("popups"),
    PRELOAD_BRIDGE_METHODS.popups,
    missingMethods,
  );
  const chromeResult = adaptPreloadDomain(
    "chrome",
    getRawObject("chrome"),
    PRELOAD_BRIDGE_METHODS.chrome,
    missingMethods,
  );
  const updatesResult = adaptPreloadDomain(
    "updates",
    getRawObject("updates"),
    PRELOAD_BRIDGE_METHODS.updates,
    missingMethods,
  );
  const companionResult = adaptPreloadDomain(
    "companion",
    getRawObject("companion"),
    PRELOAD_BRIDGE_METHODS.companion,
    missingMethods,
  );
  const streamSenderResult = adaptPreloadDomain(
    "streamSender",
    getRawObject("streamSender"),
    PRELOAD_BRIDGE_METHODS.streamSender,
    missingMethods,
  );

  // Adapt `on`: bind real preload subscriptions; missing topics become silent no-ops (never fake).
  const rawOn = getRawObject("on");
  const adaptedOn: Record<string, unknown> = {};
  let requiredOnRealCount = 0;
  for (const mapping of PRELOAD_ON_TOPIC_MAPPINGS) {
    if (rawOn && typeof rawOn[mapping.preloadMethod] === "function") {
      adaptedOn[mapping.clientMethod] = (rawOn[mapping.preloadMethod] as (...a: unknown[]) => unknown).bind(rawOn);
      onPreloadTopics.push(mapping.preloadMethod);
      requiredOnRealCount += 1;
    } else {
      adaptedOn[mapping.clientMethod] = noopTopicSubscribe;
      missingTopics.push(mapping.preloadMethod);
    }
  }
  const onSource: BridgeDomainSource =
    requiredOnRealCount === PRELOAD_ON_TOPIC_MAPPINGS.length
      ? "preload"
      : requiredOnRealCount > 0
        ? "preload-partial"
        : "unavailable";

  const domainSources: BridgeDomainSources = {
    bootstrap: "preload",
    shell: shellResult.source,
    connections: connectionsResult.source,
    popups: popupsResult.source,
    pages: pagesResult.source,
    chrome: chromeResult.source,
    updates: updatesResult.source,
    companion: companionResult.source,
    streamSender: streamSenderResult.source,
    on: onSource,
  };

  const preloadDomains = ALL_BRIDGE_DOMAINS.filter(
    (d) => domainSources[d] === "preload" || domainSources[d] === "preload-partial",
  );
  const unavailableDomains = ALL_BRIDGE_DOMAINS.filter((d) => domainSources[d] === "unavailable");

  const bridge: DesktopBridgeClient = {
    bootstrap: realBootstrap,
    connections: connectionsResult.adapted as unknown as DesktopBridgeClient["connections"],
    shell: shellResult.adapted as unknown as DesktopBridgeClient["shell"],
    popups: popupsResult.adapted as unknown as DesktopBridgeClient["popups"],
    pages: pagesResult.adapted as unknown as DesktopBridgeClient["pages"],
    chrome: chromeResult.adapted as unknown as ChromeBridgeClient,
    updates: updatesResult.adapted as unknown as DesktopBridgeClient["updates"],
    companion: companionResult.adapted as unknown as DesktopBridgeClient["companion"],
    streamSender: streamSenderResult.adapted as unknown as DesktopBridgeClient["streamSender"],
    on: adaptedOn as unknown as DesktopBridgeClient["on"],
  };

  return {
    mode: "preload",
    bridge,
    domainSources,
    preloadDomains,
    unavailableDomains,
    missingMethods,
    missingTopics,
    onPreloadTopics,
  };
}

// ---------------------------------------------------------------------------
// In-memory fake bridge (unit tests + standalone diagnostic preview)
// ---------------------------------------------------------------------------

export interface MemoryDesktopBridgeOptions {
  readonly bootstrap?: Partial<DesktopBootstrapData>;
  /** Optional simulated rate-limit ceiling per action key for refusal testing. */
  readonly rateLimitBurst?: number;
}

export interface MemoryBridgeCallRecord {
  readonly action: string;
  readonly args: unknown;
  readonly at: number;
}

export interface MemoryDesktopBridgeController {
  readonly bridge: DesktopBridgeClient;
  readonly calls: readonly MemoryBridgeCallRecord[];
  readonly storageMap: Map<string, string>;
  readonly canceledRelayIds: string[];
  readonly sentSocketFrames: Array<{ readonly socketId: string; readonly data: string | Uint8Array }>;
  readonly sentStreamPackets: Array<{ readonly streamKey: string; readonly packet: Uint8Array }>;
  readonly ackedSocketBytes: Array<{ readonly socketId: string; readonly bytes: number }>;
  readonly closedSockets: Array<{ readonly socketId: string; readonly code?: number; readonly reason?: string }>;
  readonly forwardedShortcuts: string[][];
  readonly attachmentReplies: Array<{ readonly requestId: string; readonly accepted: boolean }>;
  readonly persistedClosed: Map<string, boolean>;
  readonly capturePrepared: { target: string; windowId: string } | null;
  setConnections(all: readonly BridgeConnectionRecord[], homeId?: string | null): void;
  setConnectionStatus(id: string, status: BridgeConnectionStatus): void;
  setPersistedClosed(id: string, closed: boolean): void;
  emitConnectionsWake(event: BridgeConnectionsWakeEvent): void;
  emitExternalAdd(result: BridgeExternalAddResult): void;
  setNextAddResult(
    result:
      | { readonly ok: true; readonly id: string; readonly repaired?: boolean }
      | { readonly ok: false; readonly reason: string; readonly retryAfterMs?: number }
      | null,
  ): void;
  setNextJoinOutcome(outcome: BridgeJoinOutcome | null): void;
  emitSocketMessage(socketId: string, data: string | Uint8Array): void;
  emitSocketClosed(socketId: string, code: number, reason: string, hadError?: boolean): void;
  emitWindowState(state: BridgeWindowState): void;
  emitInsets(insets: BridgeInsets): void;
  emitCutouts(cutouts: BridgeTitleBarCutouts): void;
  emitManagedTargets(targets: readonly string[]): void;
  emitManagedDetails(target: string, details: BridgeManagedConsoleDetails | null): void;
  emitBrowserOpenHandoff(payload: BridgeBrowserOpenHandoffEvent): void;
  setManagedDetails(target: string, details: BridgeManagedConsoleDetails | null): void;
  setWslDistros(distros: readonly BridgeWslDistro[]): void;
  setWsl2Unavailable(unavailable: boolean): void;
  setNextWslListError(error: "failed" | null): void;
  setWslInspection(distro: string, result: { readonly ok: true; readonly inspection: BridgeWslInspection } | { readonly ok: false; readonly error: "unusable" | "failed" }): void;
  setNextWslAddError(error: "unusable" | "failed" | null): void;
  readonly openedLogsTargets: Array<string | null>;
  emitViewport(viewport: BridgePageViewport | null): void;
  emitPresentation(entry: BridgePagePresentationEntry): void;
  emitHostRequest(request: BridgeHostRequestEvent): void;
  emitAttachment(event: BridgeAttachmentEvent): void;
  emitChromeSnapshot(snapshot: ChromeSnapshot): void;
  emitUpdateState(state: BridgeAppUpdateState): void;
  emitStreamSenderCommand(command: BridgeStreamSenderCommand): void;
  emitStreamSenderFrame(frame: BridgeStreamSenderRawFrame): void;
  setNextCapturePrepareResult(
    result:
      | { readonly ok: true; readonly expiresInMs: number }
      | { readonly ok: false; readonly reason: "screen-recording-permission" | "unavailable" }
      | null,
  ): void;
  setNextSocketOpenResult(result: BridgeSocketOpenResult | null): void;
}

function createTopicEmitter<T>() {
  const listeners = new Set<(payload: T) => void>();
  return {
    subscribe(listener: (payload: T) => void): BridgeUnsubscribe {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    emit(payload: T): void {
      for (const listener of [...listeners]) {
        listener(payload);
      }
    },
  };
}

export function createMemoryChromeBridgeClient(
  onCall?: (action: string, args: unknown) => void,
): ChromeBridgeClient {
  const noop = (name: string) => async (args: unknown): Promise<void> => {
    onCall?.(name, args);
  };
  return {
    navigate: noop("chrome.navigate"),
    newTab: noop("chrome.newTab"),
    selectTab: noop("chrome.selectTab"),
    closeTab: noop("chrome.closeTab"),
    selectSpace: noop("chrome.selectSpace"),
    setStripPrefs: noop("chrome.setStripPrefs"),
    detach: noop("chrome.detach"),
    reattach: noop("chrome.reattach"),
    requestHide: noop("chrome.requestHide"),
    openExternal: noop("chrome.openExternal"),
    setDraft: noop("chrome.setDraft"),
    async suggest(args) {
      onCall?.("chrome.suggest", args);
      return { suggestions: [], settings: null };
    },
    async setSuggestEnabled(args) {
      onCall?.("chrome.setSuggestEnabled", args);
      return null;
    },
    async captureScreenshot(args) {
      onCall?.("chrome.captureScreenshot", args);
      return null;
    },
    async annotateInspect(args) {
      onCall?.("chrome.annotateInspect", args);
      return null;
    },
    async deliverAttachment(args) {
      onCall?.("chrome.deliverAttachment", args);
      return { delivered: false };
    },
    setViewport: noop("chrome.setViewport"),
    setViewportPan: noop("chrome.setViewportPan"),
    sendViewportPanInput: noop("chrome.sendViewportPanInput"),
    setViewerQuality: noop("chrome.setViewerQuality"),
    setProfile: noop("chrome.setProfile"),
    setDefaultProfile: noop("chrome.setDefaultProfile"),
    async listImportSources(args) {
      onCall?.("chrome.listImportSources", args);
      return { available: false, reason: "chrome_required", profiles: [] };
    },
    async importChromeProfile(args) {
      onCall?.("chrome.importChromeProfile", args);
      return null;
    },
    clearProfile: noop("chrome.clearProfile"),
    answerPageDialog: noop("chrome.answerPageDialog"),
    setControl: noop("chrome.setControl"),
    sendRemoteInput: noop("chrome.sendRemoteInput"),
    answerSelectPopup: noop("chrome.answerSelectPopup"),
    answerPermission: noop("chrome.answerPermission"),
    openFileChooser: noop("chrome.openFileChooser"),
    cancelFileChooser: noop("chrome.cancelFileChooser"),
    pickPassword: noop("chrome.pickPassword"),
    answerPasswordPrompt: noop("chrome.answerPasswordPrompt"),
    setPasswordRevealRect: noop("chrome.setPasswordRevealRect"),
    async openRemoteFrames(args) {
      onCall?.("chrome.openRemoteFrames", args);
      return null;
    },
    remoteStreamControl: noop("chrome.remoteStreamControl"),
    async setPresenceActive(args) {
      onCall?.("chrome.setPresenceActive", args);
      return { ok: true as const };
    },
    async sendPresence(args) {
      onCall?.("chrome.sendPresence", args);
      return { ok: false };
    },
  };
}

const DEFAULT_HOME_CONNECTION: BridgeConnectionRecord = {
  id: "home",
  kind: "home",
  label: "This computer",
  status: "open",
  contract: {
    contract: { major: API_CONTRACT_MAJOR, minor: API_CONTRACT_MINOR },
    server: { id: "fake-home-server", version: "1.325.0-dev" },
    capabilities: [],
  },
  access: "full",
};

export function createMemoryDesktopBridge(options: MemoryDesktopBridgeOptions = {}): MemoryDesktopBridgeController {
  const baseBootstrap: DesktopBootstrapData = {
    schemaVersion: 1,
    platform: "darwin",
    appVersion: "0.50.0-dev",
    locale: "en",
    storage: {
      entries: {
        "fleet-console.theme-hint": "dark",
      },
      maxBytes: DEFAULT_STORAGE_MAX_BYTES,
    },
    connections: {
      all: [DEFAULT_HOME_CONNECTION],
      homeId: "home",
      preferredId: "home",
    },
    window: {
      state: { fullscreen: false, maximized: false, focused: true },
      insets: { top: 0, right: 0, bottom: 0, left: 0 },
      titleBar: {
        supported: true,
        supportsBackdropTransparent: false,
        cutouts: {
          bandHeight: 52,
          leading: { width: 76, height: 28 },
          trailing: null,
        },
      },
    },
    managed: {
      targets: ["home"],
      canAddManaged: false,
      canRequestPermission: true,
      canCaptureWindow: true,
    },
    pages: {
      viewport: null,
      presentations: [],
    },
    fonts: {
      scale: 1,
    },
    updates: {
      enabled: true,
      state: { phase: "idle" },
    },
    companion: {
      enabled: false,
    },
    popupLayer: {
      mode: "same-document",
    },
  };

  const bootstrap: DesktopBootstrapData = {
    ...baseBootstrap,
    ...options.bootstrap,
    storage: { ...baseBootstrap.storage, ...options.bootstrap?.storage },
    connections: { ...baseBootstrap.connections, ...options.bootstrap?.connections },
    window: {
      ...baseBootstrap.window,
      ...options.bootstrap?.window,
      titleBar: {
        ...baseBootstrap.window.titleBar,
        ...options.bootstrap?.window?.titleBar,
      },
    },
    managed: { ...baseBootstrap.managed, ...options.bootstrap?.managed },
    pages: { ...baseBootstrap.pages, ...options.bootstrap?.pages },
    fonts: { ...baseBootstrap.fonts, ...options.bootstrap?.fonts },
    updates: { ...baseBootstrap.updates, ...options.bootstrap?.updates },
    companion: { ...baseBootstrap.companion, ...options.bootstrap?.companion },
    popupLayer: { ...baseBootstrap.popupLayer, ...options.bootstrap?.popupLayer },
  };

  const calls: MemoryBridgeCallRecord[] = [];
  const storageMap = new Map<string, string>(Object.entries(bootstrap.storage.entries));
  let connectionsList: BridgeConnectionRecord[] = [...bootstrap.connections.all];
  let currentHomeId: string | null = bootstrap.connections.homeId;
  let windowState: BridgeWindowState = { ...bootstrap.window.state };
  let currentCutouts: BridgeTitleBarCutouts = { ...bootstrap.window.titleBar.cutouts };
  let updateState: BridgeAppUpdateState = bootstrap.updates.state;
  let nextSocketSeq = 1;
  let nextRemoteSeq = 1;
  let capturePrepared: { target: string; windowId: string } | null = null;
  let nextCapturePrepareResult:
    | { readonly ok: true; readonly expiresInMs: number }
    | { readonly ok: false; readonly reason: "screen-recording-permission" | "unavailable" }
    | null = null;
  let nextSocketOpenResult: BridgeSocketOpenResult | null = null;
  let nextAddResult:
    | { readonly ok: true; readonly id: string; readonly repaired?: boolean }
    | { readonly ok: false; readonly reason: string; readonly retryAfterMs?: number }
    | null = null;
  let nextJoinOutcome: BridgeJoinOutcome | null = null;
  const persistedClosed = new Map<string, boolean>();
  for (const c of connectionsList) {
    persistedClosed.set(c.id, c.closed ?? c.status === "closed");
  }

  const canceledRelayIds: string[] = [];
  const sentSocketFrames: Array<{ readonly socketId: string; readonly data: string | Uint8Array }> = [];
  const sentStreamPackets: Array<{ readonly streamKey: string; readonly packet: Uint8Array }> = [];
  const ackedSocketBytes: Array<{ readonly socketId: string; readonly bytes: number }> = [];
  const closedSockets: Array<{ readonly socketId: string; readonly code?: number; readonly reason?: string }> = [];
  const forwardedShortcuts: string[][] = [];
  const attachmentReplies: Array<{ readonly requestId: string; readonly accepted: boolean }> = [];
  const openedLogsTargets: Array<string | null> = [];
  let managedTargetsList: string[] = [...bootstrap.managed.targets];
  let wslDistros: BridgeWslDistro[] = bootstrap.managed.canAddManaged
    ? [
        { name: "Ubuntu-24.04", version: 2, running: true, managed: false },
        { name: "Debian", version: 2, running: false, managed: false },
      ]
    : [];
  let wsl2Unavailable = false;
  const wslInspections = new Map<
    string,
    { readonly ok: true; readonly inspection: BridgeWslInspection } | { readonly ok: false; readonly error: "unusable" | "failed" }
  >();
  let nextWslListError: "failed" | null = null;
  let nextWslAddError: "unusable" | "failed" | null = null;
  const managedDetailsMap = new Map<string, BridgeManagedConsoleDetails>();
  if (managedTargetsList.includes("home")) {
    const homeConn = connectionsList.find((c) => c.id === "home");
    managedDetailsMap.set("home", {
      target: "home",
      label: homeConn?.label ?? "This computer",
      home: true,
      version: homeConn?.contract?.server.version ?? bootstrap.appVersion,
      management: "this-desktop",
      path: "loopback",
      lifecycle: "running",
      phase: null,
      phaseStartedAt: null,
      revision: 1,
      missingTools: null,
      unmanage: null,
      actions: ["restart"],
      installing: false,
      updating: false,
      takeover: false,
      removable: false,
      failure: null,
      unverified: false,
      maintenance: null,
      ...(bootstrap.managed.canRequestPermission
        ? { permissions: { screenRecording: "not-determined", accessibility: "not-determined" } }
        : {}),
    });
  }

  const rateLimitBurst = options.rateLimitBurst ?? 200;
  const burstCounts = new Map<string, number>();

  const record = (action: string, args: unknown): void => {
    calls.push({ action, args, at: Date.now() });
    const count = (burstCounts.get(action) ?? 0) + 1;
    burstCounts.set(action, count);
    if (count > rateLimitBurst) {
      throw createBridgeRejectionError("rate_limited");
    }
  };

  const connectionsChanged = createTopicEmitter<{ readonly all: readonly BridgeConnectionRecord[]; readonly homeId: string | null }>();
  const connectionsWake = createTopicEmitter<BridgeConnectionsWakeEvent>();
  const connectionsExternalAdd = createTopicEmitter<BridgeExternalAddResult>();
  const socketMessage = createTopicEmitter<BridgeSocketMessageEvent>();
  const socketClosed = createTopicEmitter<BridgeSocketClosedEvent>();
  const insetsChanged = createTopicEmitter<BridgeInsets>();
  const windowStateChanged = createTopicEmitter<BridgeWindowState>();
  const titleBarCutoutsChanged = createTopicEmitter<BridgeTitleBarCutouts>();
  const managedTargetsChanged = createTopicEmitter<{ readonly targets: readonly string[] }>();
  const managedSshJobsChanged = createTopicEmitter<{ readonly jobs: readonly BridgeSshJob[] }>();
  const managedDetailsChanged = createTopicEmitter<BridgeManagedDetailsChangedEvent>();
  const openBrowserHandoff = createTopicEmitter<BridgeBrowserOpenHandoffEvent>();
  const storagePrefixRemoved = createTopicEmitter<{ readonly prefix: string }>();
  const viewportChanged = createTopicEmitter<BridgePageViewport | null>();
  const presentationChanged = createTopicEmitter<BridgePagePresentationEntry>();
  const hostRequest = createTopicEmitter<BridgeHostRequestEvent>();
  const attachment = createTopicEmitter<BridgeAttachmentEvent>();
  const chromeSnapshot = createTopicEmitter<ChromeSnapshot>();
  const updatesStateChanged = createTopicEmitter<BridgeAppUpdateState>();
  const companionStateChanged = createTopicEmitter<CompanionStateSnapshot>();
  const companionFocusCommodore = createTopicEmitter<CompanionFocusTarget>();
  let companionShortcut: CompanionShortcutState = bootstrap.companion.shortcut ?? {
    enabled: true,
    accelerator: DEFAULT_COMPANION_SHORTCUT_ACCELERATOR,
    status: bootstrap.companion.enabled ? "registered" : "disabled",
  };
  const streamSenderCommand = createTopicEmitter<BridgeStreamSenderCommand>();
  const streamSenderFrame = createTopicEmitter<BridgeStreamSenderRawFrame>();
  let companionState: CompanionStateSnapshot = {
    enabled: bootstrap.companion.enabled,
    overlayVisible: false,
    mainWindowVisible: true,
    homeConnectionId: currentHomeId,
    chatOpen: false,
    chatConnectionId: null,
    chatPlanning: false,
    chatInFront: false,
    shortcut: companionShortcut,
  };

  const bridge: DesktopBridgeClient = {
    bootstrap,
    connections: {
      async add(input) {
        record("connections.add", input);
        if (typeof input?.accessLink !== "string" || input.accessLink.trim().length === 0 || input.accessLink.length > 4096) {
          throw createBridgeRejectionError("invalid_args");
        }
        if (nextAddResult) {
          const forced = nextAddResult;
          nextAddResult = null;
          if (forced.ok) {
            persistedClosed.set(forced.id, false);
          }
          return forced;
        }
        if (!/^fleet:\/\/join\?/u.test(input.accessLink.trim())) {
          return { ok: false, reason: "pairing_target_invalid" };
        }
        const id = `remote-${nextRemoteSeq++}`;
        const created: BridgeConnectionRecord = {
          id,
          kind: "remote",
          label: `Remote ${nextRemoteSeq - 1}`,
          status: "open",
          contract: {
            contract: { major: API_CONTRACT_MAJOR, minor: API_CONTRACT_MINOR },
            server: { id: `srv-${id}`, version: "1.325.0-dev" },
            capabilities: [],
          },
          access: "full",
        };
        connectionsList = [...connectionsList, created];
        persistedClosed.set(id, false);
        connectionsChanged.emit({ all: connectionsList, homeId: currentHomeId });
        return { ok: true, id };
      },
      async forget(input) {
        record("connections.forget", input);
        if (!isValidConnectionId(input?.id)) {
          throw createBridgeRejectionError("invalid_args");
        }
        if (input.id === currentHomeId) {
          throw createBridgeRejectionError("invalid_args");
        }
        const exists = connectionsList.some((c) => c.id === input.id);
        if (!exists) {
          throw createBridgeRejectionError("invalid_args");
        }
        connectionsList = connectionsList.filter((c) => c.id !== input.id);
        const prefix = `c:${input.id}:`;
        let removedAny = false;
        for (const key of [...storageMap.keys()]) {
          if (key.startsWith(prefix)) {
            storageMap.delete(key);
            removedAny = true;
          }
        }
        if (removedAny) {
          storagePrefixRemoved.emit({ prefix });
        }
        connectionsChanged.emit({ all: connectionsList, homeId: currentHomeId });
        return { ok: true };
      },
      async rename(input) {
        record("connections.rename", input);
        const label = typeof input?.label === "string" ? input.label.trim() : "";
        if (!isValidConnectionId(input?.id) || label.length === 0 || label.length > 120) {
          throw createBridgeRejectionError("invalid_args");
        }
        const idx = connectionsList.findIndex((c) => c.id === input.id);
        if (idx === -1) throw createBridgeRejectionError("invalid_args");
        const prev = connectionsList[idx]!;
        connectionsList = connectionsList.map((c, i) => (i === idx ? { ...prev, label } : c));
        connectionsChanged.emit({ all: connectionsList, homeId: currentHomeId });
        return { ok: true };
      },
      async join(input) {
        record("connections.join", input);
        if (
          !isValidConnectionId(input?.id)
          || (input.cause !== "open" && input.cause !== "session-lost" && input.cause !== "reopen")
        ) {
          throw createBridgeRejectionError("invalid_args");
        }
        const outcome: BridgeJoinOutcome = nextJoinOutcome ?? (() => {
          // Main enforces `closed`: while closed, any join except `cause: "reopen"` is refused with `ended(closed)`.
          if (persistedClosed.get(input.id) === true && input.cause !== "reopen") {
            return { kind: "ended", reason: "closed" };
          }
          const conn = connectionsList.find((c) => c.id === input.id);
          if (!conn) return { kind: "pairing-needed" };
          return { kind: "joined", access: conn.access ?? "full" };
        })();
        nextJoinOutcome = null;
        if (outcome.kind === "joined") {
          persistedClosed.set(input.id, false);
        } else if (outcome.kind === "ended") {
          persistedClosed.set(input.id, true);
        }
        return outcome;
      },
      async setClosed(input) {
        record("connections.setClosed", input);
        if (!isValidConnectionId(input?.id) || input.closed !== true) {
          throw createBridgeRejectionError("invalid_args");
        }
        // Main persists `closed = true` and rejects renderer `set(false)` (only `"reopen"` join clears `closed`).
        persistedClosed.set(input.id, true);
        return { ok: true };
      },
      async cancelRelay(input) {
        record("connections.cancelRelay", input);
        if (typeof input?.relayId !== "string" || input.relayId.length === 0 || input.relayId.length > 128) {
          throw createBridgeRejectionError("invalid_args");
        }
        canceledRelayIds.push(input.relayId);
        return { ok: true };
      },
      async socketOpen(input) {
        record("connections.socketOpen", input);
        if (
          typeof input?.id !== "string"
          || input.id.length === 0
          || (input.kind !== "chat" && input.kind !== "remote-stream" && input.kind !== "events")
          || !input.fields
          || typeof input.fields !== "object"
          || ((input.kind === "remote-stream" || input.kind === "events") && Object.keys(input.fields).length > 0)
        ) {
          throw createBridgeRejectionError("invalid_args");
        }
        if (nextSocketOpenResult) {
          const forced = nextSocketOpenResult;
          nextSocketOpenResult = null;
          return forced;
        }
        const conn = connectionsList.find((c) => c.id === input.id);
        if (!conn) {
          return { ok: false, kind: "unavailable", code: "unknown_connection" };
        }
        if (conn.status === "closed" || conn.status === "unauthorized" || conn.status === "incompatible") {
          return { ok: false, kind: "unavailable", code: conn.status };
        }
        if (input.kind === "chat" && conn.access === "monitoring") {
          return { ok: false, kind: "refused", code: "monitoring_read_only" };
        }
        const socketId = `sock-${nextSocketSeq++}`;
        const grant: Record<string, string | number> = input.kind === "remote-stream"
          ? { role: "viewer" }
          : input.kind === "events"
            ? {}
            : { role: "control" };
        return { ok: true, socketId, grant };
      },
      async socketSend(input) {
        record("connections.socketSend", input);
        if (typeof input?.socketId !== "string" || input.socketId.length === 0) {
          throw createBridgeRejectionError("invalid_args");
        }
        sentSocketFrames.push({ socketId: input.socketId, data: input.data });
        return { ok: true };
      },
      async socketAck(input) {
        record("connections.socketAck", input);
        if (typeof input?.socketId !== "string" || !Number.isSafeInteger(input.bytes) || input.bytes <= 0) {
          throw createBridgeRejectionError("invalid_args");
        }
        ackedSocketBytes.push({ socketId: input.socketId, bytes: input.bytes });
        return { ok: true };
      },
      async socketClose(input) {
        record("connections.socketClose", input);
        if (typeof input?.socketId !== "string" || input.socketId.length === 0) {
          throw createBridgeRejectionError("invalid_args");
        }
        closedSockets.push({ socketId: input.socketId, code: input.code, reason: input.reason });
        return { ok: true };
      },
    },
    shell: {
      async signalReady() {
        record("shell.signalReady", {});
        return { ok: true };
      },
      async setLocale(input) {
        record("shell.setLocale", input);
        if (typeof input?.locale !== "string" || !/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/u.test(input.locale)) {
          throw createBridgeRejectionError("invalid_args");
        }
        return { ok: true };
      },
      async setAppearance(input) {
        record("shell.setAppearance", input);
        if (input?.scheme !== "light" && input?.scheme !== "dark") {
          throw createBridgeRejectionError("invalid_args");
        }
        return { ok: true };
      },
      async storageSet(input) {
        record("shell.storageSet", input);
        if (!Array.isArray(input?.entries) || input.entries.length === 0 || input.entries.length > 64) {
          throw createBridgeRejectionError("invalid_args");
        }
        const candidate = new Map(storageMap);
        for (const entry of input.entries) {
          if (typeof entry.key !== "string" || entry.key.length === 0 || entry.key.length > MAX_STORAGE_KEY_LENGTH) {
            throw createBridgeRejectionError("invalid_args");
          }
          if (entry.value === null) candidate.delete(entry.key);
          else if (typeof entry.value === "string") candidate.set(entry.key, entry.value);
          else throw createBridgeRejectionError("invalid_args");
        }
        if (computeStorageBytes(candidate) > bootstrap.storage.maxBytes) {
          return { ok: false, reason: "quota_exceeded" };
        }
        storageMap.clear();
        for (const [k, v] of candidate) storageMap.set(k, v);
        return { ok: true };
      },
      async openLocalPath(input) {
        record("shell.openLocalPath", input);
        return { ok: false, reason: "unsupported" };
      },
      async openExternal(input) {
        record("shell.openExternal", input);
        if (typeof input?.url !== "string" || input.url.length === 0 || input.url.length > 4096) {
          throw createBridgeRejectionError("invalid_args");
        }
        let parsed: URL;
        try {
          parsed = new URL(input.url);
        } catch {
          throw createBridgeRejectionError("invalid_args");
        }
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          throw createBridgeRejectionError("invalid_args");
        }
        return { ok: true };
      },
      async windowMinimize() {
        record("shell.windowMinimize", {});
        return { ok: true };
      },
      async windowToggleMaximize() {
        record("shell.windowToggleMaximize", {});
        windowState = { ...windowState, maximized: !windowState.maximized };
        windowStateChanged.emit(windowState);
        return { ok: true };
      },
      async windowClose() {
        record("shell.windowClose", {});
        return { ok: true };
      },
      async titleBarSetBand(input) {
        record("shell.titleBarSetBand", input);
        if (typeof input?.height !== "number" || !Number.isFinite(input.height) || input.height < 24 || input.height > 128) {
          throw createBridgeRejectionError("invalid_args");
        }
        currentCutouts = { ...currentCutouts, bandHeight: input.height };
        titleBarCutoutsChanged.emit(currentCutouts);
        return { ok: true };
      },
      async titleBarSetBackdropTransparent(input) {
        record("shell.titleBarSetBackdropTransparent", input);
        if (typeof input?.transparent !== "boolean") {
          throw createBridgeRejectionError("invalid_args");
        }
        return { ok: true };
      },
      async managedRun(input) {
        record("shell.managedRun", input);
        if (
          typeof input?.target !== "string"
          || (input.action !== "start" && input.action !== "restart" && input.action !== "stop")
        ) {
          throw createBridgeRejectionError("invalid_args");
        }
        if (!managedTargetsList.includes(input.target)) {
          return { ok: false, reason: "unmanaged_target" };
        }
        const existing = managedDetailsMap.get(input.target);
        if (existing) {
          const next: BridgeManagedConsoleDetails = input.action === "stop"
            ? {
                ...existing,
                lifecycle: "stopped",
                phase: null,
                phaseStartedAt: null,
                revision: existing.revision + 1,
                unmanage: existing.home ? null : "allowed",
                actions: ["start"],
                removable: !existing.home,
              }
            : {
                ...existing,
                lifecycle: "running",
                phase: null,
                phaseStartedAt: null,
                revision: existing.revision + 1,
                unmanage: existing.home ? null : "stop-first",
                actions: existing.home ? ["restart"] : ["restart", "stop"],
                removable: false,
                failure: null,
              };
          managedDetailsMap.set(input.target, next);
          managedDetailsChanged.emit({ target: input.target, details: next });
        }
        return { ok: true };
      },
      async managedRequestPermission(input) {
        record("shell.managedRequestPermission", input);
        if (
          typeof input?.target !== "string"
          || (input.kind !== "screen-recording" && input.kind !== "accessibility")
        ) {
          throw createBridgeRejectionError("invalid_args");
        }
        return { ok: managedTargetsList.includes(input.target) };
      },
      async managedPrepareCapture(input) {
        record("shell.managedPrepareCapture", input);
        if (typeof input?.target !== "string" || typeof input?.windowId !== "string" || input.windowId.length === 0) {
          throw createBridgeRejectionError("invalid_args");
        }
        if (nextCapturePrepareResult) {
          const res = nextCapturePrepareResult;
          nextCapturePrepareResult = null;
          if (res.ok) capturePrepared = { target: input.target, windowId: input.windowId };
          return res;
        }
        if (!bootstrap.managed.targets.includes(input.target)) {
          return { ok: false, reason: "unavailable" };
        }
        capturePrepared = { target: input.target, windowId: input.windowId };
        return { ok: true, expiresInMs: 5_000 };
      },
      async managedClearCapture() {
        record("shell.managedClearCapture", {});
        capturePrepared = null;
        return { ok: true };
      },
      async chooseStartupConsole() {
        record("shell.chooseStartupConsole", {});
        return { target: null };
      },
      async managedWslList() {
        record("shell.managedWslList", {});
        if (nextWslListError) {
          const error = nextWslListError;
          nextWslListError = null;
          return { ok: false, error };
        }
        return wsl2Unavailable
          ? { ok: true, distros: [...wslDistros], wsl2Unavailable: true }
          : { ok: true, distros: [...wslDistros] };
      },
      async managedWslInspect(input) {
        record("shell.managedWslInspect", input);
        if (typeof input?.distro !== "string" || input.distro.length === 0 || input.distro.length > 128) {
          throw createBridgeRejectionError("invalid_args");
        }
        const preset = wslInspections.get(input.distro);
        if (preset) return preset;
        const found = wslDistros.find((d) => d.name === input.distro);
        if (!found) return { ok: false, error: "failed" };
        return {
          ok: true,
          inspection: {
            distro: found.name,
            user: "fleet",
            runtime: "ready",
            missingTools: [],
            existing: "none",
            ownFleet: false,
          },
        };
      },
      async managedWslAdd(input) {
        record("shell.managedWslAdd", input);
        if (typeof input?.distro !== "string" || input.distro.length === 0 || input.distro.length > 128) {
          throw createBridgeRejectionError("invalid_args");
        }
        if (nextWslAddError) {
          const error = nextWslAddError;
          nextWslAddError = null;
          return { ok: false, error };
        }
        const slug = input.distro.toLowerCase().replace(/[^a-z0-9._-]+/gu, "-").replace(/^-+|-+$/gu, "") || "wsl";
        const target = `wsl-${slug}`.slice(0, MAX_CONNECTION_ID_LENGTH);
        wslDistros = wslDistros.map((d) => (d.name === input.distro ? { ...d, managed: true } : d));
        if (!managedTargetsList.includes(target)) {
          managedTargetsList = [...managedTargetsList, target];
          managedTargetsChanged.emit({ targets: [...managedTargetsList] });
        }
        const details: BridgeManagedConsoleDetails = {
          target,
          label: input.distro,
          home: false,
          version: null,
          management: "this-desktop",
          path: "wsl",
          lifecycle: "stopped",
          phase: null,
          phaseStartedAt: null,
          revision: 1,
          missingTools: null,
          unmanage: "allowed",
          actions: ["start"],
          installing: false,
          updating: false,
          takeover: false,
          removable: true,
          failure: null,
          unverified: false,
          maintenance: null,
        };
        managedDetailsMap.set(target, details);
        managedDetailsChanged.emit({ target, details });
        return { ok: true, target };
      },
      async managedGetDetails(input) {
        record("shell.managedGetDetails", input);
        if (typeof input?.target !== "string" || input.target.length === 0 || input.target.length > MAX_CONNECTION_ID_LENGTH) {
          throw createBridgeRejectionError("invalid_args");
        }
        return { details: managedDetailsMap.get(input.target) ?? null };
      },
      async managedCheckTools(input) {
        record("shell.managedCheckTools", input);
        if (typeof input?.target !== "string" || input.target.length === 0 || input.target.length > MAX_CONNECTION_ID_LENGTH) {
          throw createBridgeRejectionError("invalid_args");
        }
        const existing = managedDetailsMap.get(input.target);
        if (!existing || existing.home) return { ok: false };
        const missingTools: readonly string[] = [];
        const clearBuildToolsFailure = existing.failure === "build-tools";
        const next: BridgeManagedConsoleDetails = {
          ...existing,
          lifecycle: clearBuildToolsFailure && existing.lifecycle === "failed" ? "stopped" : existing.lifecycle,
          failure: clearBuildToolsFailure ? null : existing.failure,
          missingTools,
          revision: existing.revision + 1,
        };
        managedDetailsMap.set(input.target, next);
        managedDetailsChanged.emit({ target: input.target, details: next });
        return { ok: true, missingTools };
      },
      async managedTakeOver(input) {
        record("shell.managedTakeOver", input);
        if (typeof input?.target !== "string" || input.target.length === 0 || input.target.length > MAX_CONNECTION_ID_LENGTH) {
          throw createBridgeRejectionError("invalid_args");
        }
        const existing = managedDetailsMap.get(input.target);
        if (!existing || !existing.takeover) return { ok: false, reason: "not_allowed" };
        const next: BridgeManagedConsoleDetails = {
          ...existing,
          management: "this-desktop",
          lifecycle: "running",
          phase: null,
          phaseStartedAt: null,
          revision: existing.revision + 1,
          unmanage: existing.home ? null : "stop-first",
          actions: ["restart", "stop"],
          takeover: false,
          removable: false,
        };
        managedDetailsMap.set(input.target, next);
        managedDetailsChanged.emit({ target: input.target, details: next });
        return { ok: true };
      },
      async managedMaintenance(input) {
        record("shell.managedMaintenance", input);
        if (typeof input?.target !== "string" || input.target.length === 0 || input.target.length > MAX_CONNECTION_ID_LENGTH) {
          throw createBridgeRejectionError("invalid_args");
        }
        const existing = managedDetailsMap.get(input.target);
        if (!existing || existing.maintenance?.kind !== input.kind) return { ok: false, reason: "no_update" };
        const next: BridgeManagedConsoleDetails = {
          ...existing,
          version: input.kind === "node-only" ? existing.version : existing.maintenance.target,
          lifecycle: "running",
          phase: null,
          phaseStartedAt: null,
          revision: existing.revision + 1,
          updating: false,
          maintenance: null,
        };
        managedDetailsMap.set(input.target, next);
        managedDetailsChanged.emit({ target: input.target, details: next });
        return { ok: true };
      },
      async managedRemove(input) {
        record("shell.managedRemove", input);
        if (typeof input?.target !== "string" || input.target.length === 0 || input.target.length > MAX_CONNECTION_ID_LENGTH) {
          throw createBridgeRejectionError("invalid_args");
        }
        const existing = managedDetailsMap.get(input.target);
        if (!existing || !existing.removable) return { ok: false, reason: "not_removable" };
        managedDetailsMap.delete(input.target);
        managedTargetsList = managedTargetsList.filter((t) => t !== input.target);
        managedTargetsChanged.emit({ targets: [...managedTargetsList] });
        managedDetailsChanged.emit({ target: input.target, details: null });
        return { ok: true };
      },
      async managedSshList() {
        record("shell.managedSshList", {});
        return { candidates: [], jobs: [] };
      },
      async managedSshConnect(input) {
        record("shell.managedSshConnect", input);
        return { job: { address: input.address, step: "check", stepStartedAt: Date.now(), result: null } };
      },
      async managedSshTrust(input) {
        record("shell.managedSshTrust", input);
        return { ok: true };
      },
      async managedSshDismiss(input) {
        record("shell.managedSshDismiss", input);
        return { ok: true };
      },
      async managedSetAutostart(input) {
        record("shell.managedSetAutostart", input);
        return { ok: true };
      },
      async managedUninstall(input) {
        record("shell.managedUninstall", input);
        return { ok: true };
      },
      async managedOpenLogsFolder(input) {
        record("shell.managedOpenLogsFolder", input ?? {});
        openedLogsTargets.push(input?.target ?? null);
        return { ok: true };
      },
    },
    popups: {
      async setState(input) {
        record("popups.setState", input);
        if (
          !Number.isSafeInteger(input?.holdCount)
          || input.holdCount < 0
          || input.holdCount > 1024
          || !Number.isSafeInteger(input?.showCount)
          || input.showCount < 0
          || input.showCount > 1024
        ) {
          throw createBridgeRejectionError("invalid_args");
        }
        return { ok: true };
      },
      async setSlots(input) {
        record("popups.setSlots", input);
        if (POPUPS_BRIDGE_ACTIONS.setSlots.validate(input) === null) {
          throw createBridgeRejectionError("invalid_args");
        }
        return { ok: true };
      },
      async completeToastMouse(input) {
        record("popups.completeToastMouse", input);
        if (POPUPS_BRIDGE_ACTIONS.completeToastMouse.validate(input) === null) {
          throw createBridgeRejectionError("invalid_args");
        }
        return { ok: true };
      },
    },
    pages: {
      async attach(input) {
        record("pages.attach", input);
        if (typeof input?.connectionId !== "string" || typeof input?.surfaceId !== "string" || !input.connectionId || !input.surfaceId) {
          throw createBridgeRejectionError("invalid_args");
        }
        presentationChanged.emit({ connectionId: input.connectionId, surfaceId: input.surfaceId, presentation: "attached" });
        if (input.bounds) {
          viewportChanged.emit({ width: input.bounds.width, height: input.bounds.height });
        }
        return { ok: true };
      },
      async setBounds(input) {
        record("pages.setBounds", input);
        const b = input?.bounds;
        if (
          typeof input?.connectionId !== "string"
          || typeof input?.surfaceId !== "string"
          || !b
          || !Number.isFinite(b.x)
          || !Number.isFinite(b.y)
          || !Number.isFinite(b.width)
          || !Number.isFinite(b.height)
          || b.width < 0
          || b.height < 0
        ) {
          throw createBridgeRejectionError("invalid_args");
        }
        viewportChanged.emit({ width: b.width, height: b.height });
        return { ok: true };
      },
      async detach(input) {
        record("pages.detach", input);
        if (typeof input?.connectionId !== "string" || typeof input?.surfaceId !== "string") {
          throw createBridgeRejectionError("invalid_args");
        }
        presentationChanged.emit({ connectionId: input.connectionId, surfaceId: input.surfaceId, presentation: "none" });
        viewportChanged.emit(null);
        return { ok: true };
      },
      async selectSpace(input) {
        record("pages.selectSpace", input);
        if (typeof input?.connectionId !== "string" || typeof input?.surfaceId !== "string" || typeof input?.spaceId !== "string") {
          throw createBridgeRejectionError("invalid_args");
        }
        return { ok: true };
      },
      async focusWindow(input) {
        record("pages.focusWindow", input);
        if (typeof input?.connectionId !== "string" || typeof input?.surfaceId !== "string") {
          throw createBridgeRejectionError("invalid_args");
        }
        return { ok: true };
      },
      async closeWindow(input) {
        record("pages.closeWindow", input);
        if (typeof input?.connectionId !== "string" || typeof input?.surfaceId !== "string") {
          throw createBridgeRejectionError("invalid_args");
        }
        return { ok: true };
      },
      async setForwardedShortcuts(input) {
        record("pages.setForwardedShortcuts", input);
        if (!Array.isArray(input?.chords) || input.chords.length > 128) {
          throw createBridgeRejectionError("invalid_args");
        }
        forwardedShortcuts.push([...input.chords]);
        return { ok: true };
      },
      async attachmentResult(input) {
        record("pages.attachmentResult", input);
        if (typeof input?.requestId !== "string" || typeof input?.accepted !== "boolean") {
          throw createBridgeRejectionError("invalid_args");
        }
        attachmentReplies.push({ requestId: input.requestId, accepted: input.accepted });
        return { ok: true };
      },
    },
    chrome: createMemoryChromeBridgeClient(record),
    updates: {
      async check() {
        record("updates.check", {});
        updatesStateChanged.emit(updateState);
        return { ok: true };
      },
      async download() {
        record("updates.download", {});
        if (updateState.phase === "available") {
          updateState = { phase: "downloading", version: updateState.version, progress: 50 };
          updatesStateChanged.emit(updateState);
          updateState = { phase: "ready", version: updateState.version };
          updatesStateChanged.emit(updateState);
        }
        return { ok: true };
      },
      async install() {
        record("updates.install", {});
        return { ok: true };
      },
    },
    companion: {
      async getState() {
        record("companion.getState", {});
        return companionState;
      },
      async enter() {
        record("companion.enter", {});
        if (companionState.enabled) {
          companionState = { ...companionState, overlayVisible: true, mainWindowVisible: false };
          companionStateChanged.emit(companionState);
        }
        return { ok: true };
      },
      async setEnabled(input) {
        record("companion.setEnabled", input);
        if (typeof input?.enabled !== "boolean") {
          throw createBridgeRejectionError("invalid_args");
        }
        companionState = {
          ...companionState,
          enabled: input.enabled,
          overlayVisible: input.enabled && companionState.overlayVisible,
          chatOpen: input.enabled ? companionState.chatOpen : false,
          chatConnectionId: input.enabled ? companionState.chatConnectionId : null,
          chatPlanning: input.enabled && companionState.chatPlanning,
          chatInFront: input.enabled && companionState.chatInFront,
        };
        companionStateChanged.emit(companionState);
        return companionState;
      },
      async closeChat() {
        record("companion.closeChat", {});
        companionState = {
          ...companionState,
          chatOpen: false,
          chatConnectionId: null,
          chatPlanning: false,
          chatInFront: false,
        };
        companionStateChanged.emit(companionState);
        return { ok: true };
      },
      async setShortcut(input) {
        record("companion.setShortcut", input);
        const nextEnabled = typeof input.enabled === "boolean" ? input.enabled : companionShortcut.enabled;
        const nextAccel = typeof input.accelerator === "string" && isValidCompanionShortcutAccelerator(input.accelerator)
          ? input.accelerator.trim()
          : companionShortcut.accelerator;
        companionShortcut = {
          enabled: nextEnabled,
          accelerator: nextAccel,
          status: companionState.enabled && nextEnabled ? "registered" : "disabled",
        };
        companionState = { ...companionState, shortcut: companionShortcut };
        companionStateChanged.emit(companionState);
        return companionState;
      },
      async summonChat() {
        record("companion.summonChat", {});
        return { ok: true };
      },
      async setPreferences(input) {
        record("companion.setPreferences", input);
        companionState = {
          ...companionState,
          preferences: { ...(companionState.preferences ?? DEFAULT_COMPANION_BEHAVIOR_PREFERENCES), ...input },
        };
        companionStateChanged.emit(companionState);
        return companionState;
      },
      async openMainWindow(input) {
        record("companion.openMainWindow", input ?? {});
        companionState = {
          ...companionState,
          mainWindowVisible: true,
          overlayVisible: false, chatOpen: false, chatConnectionId: null, chatPlanning: false, chatInFront: false,
        };
        companionStateChanged.emit(companionState);
        if (input?.connectionId || input?.commodoreId || input?.objectiveId || input?.surface) {
          companionFocusCommodore.emit({
            ...(input.connectionId ? { connectionId: input.connectionId } : {}),
            ...(input.commodoreId ? { commodoreId: input.commodoreId } : {}),
            ...(input.objectiveId ? { objectiveId: input.objectiveId } : {}),
            ...(input.askId ? { askId: input.askId } : {}),
            ...(input.surface ? { surface: input.surface, ...(input.section ? { section: input.section } : {}), ...(input.taskforceId ? { taskforceId: input.taskforceId } : {}) } : {}),
          });
        }
        return { ok: true };
      },
    },
    streamSender: {
      async reportCapabilities(input) {
        record("streamSender.reportCapabilities", input);
        if (STREAM_SENDER_BRIDGE_ACTIONS.reportCapabilities.validate(input) === null) {
          throw createBridgeRejectionError("invalid_args");
        }
        return { ok: true };
      },
      async syncComputerTargets(input) {
        record("streamSender.syncComputerTargets", input);
        if (STREAM_SENDER_BRIDGE_ACTIONS.syncComputerTargets.validate(input) === null) {
          throw createBridgeRejectionError("invalid_args");
        }
        return { ok: true };
      },
      async sendPacket(input) {
        record("streamSender.sendPacket", input);
        if (STREAM_SENDER_BRIDGE_ACTIONS.sendPacket.validate(input) === null) {
          throw createBridgeRejectionError("invalid_args");
        }
        sentStreamPackets.push({ streamKey: input.streamKey, packet: new Uint8Array(input.packet) });
        return { ok: true };
      },
      async reportTargetEvent(input) {
        record("streamSender.reportTargetEvent", input);
        if (STREAM_SENDER_BRIDGE_ACTIONS.reportTargetEvent.validate(input) === null) {
          throw createBridgeRejectionError("invalid_args");
        }
        return { ok: true };
      },
      async ackFrame(input) {
        record("streamSender.ackFrame", input);
        if (STREAM_SENDER_BRIDGE_ACTIONS.ackFrame.validate(input) === null) {
          throw createBridgeRejectionError("invalid_args");
        }
        return { ok: true };
      },
    },
    on: {
      connectionsChanged: connectionsChanged.subscribe,
      connectionsWake: connectionsWake.subscribe,
      connectionsExternalAdd: connectionsExternalAdd.subscribe,
      socketMessage: socketMessage.subscribe,
      socketClosed: socketClosed.subscribe,
      insetsChanged: insetsChanged.subscribe,
      windowStateChanged: windowStateChanged.subscribe,
      titleBarCutoutsChanged: titleBarCutoutsChanged.subscribe,
      managedTargetsChanged: managedTargetsChanged.subscribe,
      managedSshJobsChanged: managedSshJobsChanged.subscribe,
      managedDetailsChanged: managedDetailsChanged.subscribe,
      openBrowserHandoff: openBrowserHandoff.subscribe,
      storagePrefixRemoved: storagePrefixRemoved.subscribe,
      viewportChanged: viewportChanged.subscribe,
      presentationChanged: presentationChanged.subscribe,
      hostRequest: hostRequest.subscribe,
      attachment: attachment.subscribe,
      chromeSnapshot: chromeSnapshot.subscribe,
      updatesStateChanged: updatesStateChanged.subscribe,
      companionStateChanged: companionStateChanged.subscribe,
      companionFocusCommodore: companionFocusCommodore.subscribe,
      streamSenderCommand: streamSenderCommand.subscribe,
      streamSenderFrame: streamSenderFrame.subscribe,
    },
  };

  return {
    bridge,
    calls,
    storageMap,
    canceledRelayIds,
    sentSocketFrames,
    sentStreamPackets,
    ackedSocketBytes,
    closedSockets,
    forwardedShortcuts,
    attachmentReplies,
    openedLogsTargets,
    persistedClosed,
    get capturePrepared() {
      return capturePrepared;
    },
    setConnections(all, homeId = currentHomeId) {
      connectionsList = [...all];
      currentHomeId = homeId;
      connectionsChanged.emit({ all: connectionsList, homeId: currentHomeId });
    },
    setConnectionStatus(id, status) {
      connectionsList = connectionsList.map((c) => (c.id === id ? { ...c, status } : c));
      connectionsChanged.emit({ all: connectionsList, homeId: currentHomeId });
    },
    setPersistedClosed(id, closed) {
      persistedClosed.set(id, closed);
    },
    emitConnectionsWake(event) {
      connectionsWake.emit(event);
    },
    emitExternalAdd(result) {
      connectionsExternalAdd.emit(result);
    },
    setNextAddResult(result) {
      nextAddResult = result;
    },
    setNextJoinOutcome(outcome) {
      nextJoinOutcome = outcome;
    },
    emitSocketMessage(socketId, data) {
      const byteLength = typeof data === "string" ? utf8ByteLength(data) : data.byteLength;
      socketMessage.emit({ socketId, data, byteLength });
    },
    emitSocketClosed(socketId, code, reason, hadError) {
      socketClosed.emit({ socketId, code, reason, ...(hadError ? { hadError } : {}) });
    },
    emitWindowState(state) {
      windowState = state;
      windowStateChanged.emit(state);
    },
    emitInsets(insets) {
      insetsChanged.emit(insets);
    },
    emitCutouts(cutouts) {
      currentCutouts = cutouts;
      titleBarCutoutsChanged.emit(cutouts);
    },
    emitManagedTargets(targets) {
      managedTargetsList = [...targets];
      managedTargetsChanged.emit({ targets });
    },
    emitManagedDetails(target, details) {
      if (details) managedDetailsMap.set(target, details);
      else managedDetailsMap.delete(target);
      managedDetailsChanged.emit({ target, details });
    },
    emitBrowserOpenHandoff(payload) {
      openBrowserHandoff.emit(payload);
    },
    setManagedDetails(target, details) {
      if (details) managedDetailsMap.set(target, details);
      else managedDetailsMap.delete(target);
    },
    setWslDistros(distros) {
      wslDistros = [...distros];
    },
    setWsl2Unavailable(unavailable) {
      wsl2Unavailable = unavailable;
    },
    setNextWslListError(error) {
      nextWslListError = error;
    },
    setWslInspection(distro, result) {
      wslInspections.set(distro, result);
    },
    setNextWslAddError(error) {
      nextWslAddError = error;
    },
    emitViewport(viewport) {
      viewportChanged.emit(viewport);
    },
    emitPresentation(entry) {
      presentationChanged.emit(entry);
    },
    emitHostRequest(request) {
      hostRequest.emit(request);
    },
    emitAttachment(event) {
      attachment.emit(event);
    },
    emitChromeSnapshot(snapshot) {
      chromeSnapshot.emit(snapshot);
    },
    emitUpdateState(state) {
      updateState = state;
      updatesStateChanged.emit(state);
    },
    emitStreamSenderCommand(command) {
      streamSenderCommand.emit(command);
    },
    emitStreamSenderFrame(frame) {
      streamSenderFrame.emit(frame);
    },
    setNextCapturePrepareResult(result) {
      nextCapturePrepareResult = result;
    },
    setNextSocketOpenResult(result) {
      nextSocketOpenResult = result;
    },
  };
}
