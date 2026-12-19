import type { DesktopBrowserChrome } from "@fleet-console/protocol/desktop/browser-chrome";
import type { RemoteBrowserUploadFile, ViewerCaptureQuality } from "@fleet-console/protocol/desktop/browser-remote";

import type {
  ChromeActionArgs,
  ChromeActionResult,
  ChromeBridgeActionKey,
  ChromeBridgeActionName,
  ChromeControl,
  ChromeCssRect,
  ChromeInfoNotice,
  ChromeRemoteFrameTicket,
  ChromeRemoteStreamControlInput,
  ChromeSuggestSettings,
  ChromeSurfaceMode,
  ChromeSurfaceRef,
  ChromeTabsOrientation,
  ChromeViewportPanInput,
} from "../../bridge/chrome.js";
import type { PasswordPrompt } from "../browser-password-page.js";
import type { BrowserSpaceRequest } from "../browser-spaces.js";

/**
 * Caller identity verified by the main bridge dispatcher before delegating to chrome handlers.
 *
 * - `screen`: the main Desktop screen document (`fleet-desktop://app/index.html`) for `windowId`.
 * - `detached-window`: a detached browser window document (`fleet-desktop://app/browser-window.html`)
 *   permanently bound to one `surface` and restricted to `DETACHED_WINDOW_CHROME_ACTIONS`.
 */
export type ChromeBridgeCaller =
  | { readonly kind: "screen"; readonly windowId: string }
  | { readonly kind: "detached-window"; readonly windowId: string; readonly surface: ChromeSurfaceRef };

export type ChromeBridgeRejectionReason =
  | "unknown_action"
  | "invalid_args"
  | "rate_limited"
  | "unauthorized_frame";

export function createChromeBridgeRejection(reason: ChromeBridgeRejectionReason): Error {
  return new Error(`bridge_rejected:${reason}`);
}

/** Operating mode of a resolved Fleet Browser surface. */
export type ChromeSurfaceKind = "managed" | "remote-control" | "view-only";

export type ChromePagePresentation = "attached" | "detached" | "none";

/** Matches `bridge-needs-screen.md` §2-4 B (`pages.presentationChanged`). */
export interface ChromePresentationChangedPayload {
  readonly connectionId: string;
  readonly surfaceId: string;
  readonly presentation: ChromePagePresentation;
}

/** Matches `bridge-needs-screen.md` §2-4 B (`pages.hostRequest`). */
export interface ChromeHostRequestPayload {
  readonly connectionId: string;
  readonly surfaceId: string;
  readonly action: "show" | "hide";
}

/** Matches `bridge-needs-screen.md` §2-4 B (`pages.attachment`). */
export interface ChromeAttachmentEventPayload {
  readonly requestId: string;
  readonly connectionId: string;
  readonly surfaceId: string;
  readonly kind: "screenshot" | "annotation";
  readonly pngBytes: Uint8Array;
}

/** Matches `bridge-needs-screen.md` §2-4 A (`pages.attachmentResult`). */
export interface ChromeAttachmentResultInput {
  readonly requestId: string;
  readonly accepted: boolean;
}

/** Event sink pushing page-slot topics (`fleet-desktop:event`) to the main screen document. */
export interface ChromeBridgePageEvents {
  emitPresentationChanged(payload: ChromePresentationChangedPayload): void;
  emitHostRequest(payload: ChromeHostRequestPayload): void;
  emitAttachment(payload: ChromeAttachmentEventPayload): void;
}

export interface ChromeAttachmentBroker {
  deliver(input: {
    readonly surface: ChromeSurfaceRef;
    readonly kind: "screenshot" | "annotation";
    readonly pngBase64: string;
  }): Promise<{ readonly delivered: boolean }>;
  resolveResult(input: ChromeAttachmentResultInput): boolean;
  cancelAll(): void;
  pendingCount(): number;
}

export interface ChromeSurfaceUiPatch {
  readonly pinned?: boolean;
  readonly orientation?: ChromeTabsOrientation;
  readonly autoExpand?: boolean;
  readonly busy?: boolean;
  readonly draft?: string | null;
  readonly suggest?: ChromeSuggestSettings | null;
}

export interface ChromeRemoteFilePickResult {
  readonly cancelled: boolean;
  readonly files?: readonly RemoteBrowserUploadFile[];
  readonly error?: string;
}

export interface ChromeConsoleRequestInit {
  readonly method?: "GET" | "POST";
  readonly body?: unknown;
  readonly signal?: AbortSignal;
}

/**
 * Main-process surface handle returned by `ChromeSurfaceResolver`.
 * Encapsulates Console REST authentication (managed lock headers vs remote cookie session)
 * so chrome handlers never observe server origins, hosts, ports, or tokens.
 */
export interface ResolvedChromeSurface {
  readonly ref: ChromeSurfaceRef;
  readonly windowId: string;
  readonly kind: ChromeSurfaceKind;
  readonly mode: ChromeSurfaceMode;
  readonly browserId: string;
  readonly chrome: DesktopBrowserChrome | null;
  readonly spaceId: string;
  readonly control: ChromeControl | null;
  readonly activeTabUrl: string | null;
  chooseSpace(spaceId: string): BrowserSpaceRequest | null;
  selectViewOnlyTab?(tabId: string | null): void;
  patchUi(change: ChromeSurfaceUiPatch): void;
  notify(text: string | null, kind?: "info" | "error", action?: ChromeInfoNotice["action"]): void;
  getSuggestSettings(): ChromeSuggestSettings | null;
  setViewerQuality?(quality: ViewerCaptureQuality): void;
  setViewportPan?(x: number, y: number): void;
  sendViewportPanInput?(input: Omit<ChromeViewportPanInput, "surface">): void;
  detachToWindow(): void;
  reattachToPane(): void;
  getLocalPasswordPrompt?(): PasswordPrompt | null;
  runLocalPasswordAction?(
    action: "password-pick" | "password-save" | "password-dismiss" | "password-never",
    username?: string,
    origin?: string,
  ): Promise<void>;
  setPasswordReveal?(promptId: string, rect: ChromeCssRect | null): void;
  /** Issue a single-use local stream ticket bound to (caller window, surface, tabId) for remote frame streaming. */
  issueRemoteFrameTicket?(input: { readonly tabId: string; readonly windowId: string }): ChromeRemoteFrameTicket | null;
  /** Forward an allowlisted remote-stream viewer control (capabilities / request-keyframe / fallback-request) for this surface's active tab. */
  sendRemoteStreamControl?(input: ChromeRemoteStreamControlInput): void;
  fetchConsole?(path: string, init?: ChromeConsoleRequestInit): Promise<Response>;
  pickRemoteFiles?(options: { readonly multiple: boolean }): Promise<ChromeRemoteFilePickResult>;
  openExternal(url: string): void;
}

/** Lookup interface decoupled from the future multi-connection roster. */
export interface ChromeSurfaceResolver {
  find(ref: ChromeSurfaceRef): ResolvedChromeSurface | null;
}

/** Caller-aware handler table matching `CHROME_BRIDGE_ACTIONS` 1:1 by action key. */
export type ChromeBridgeHandlerTable = {
  readonly [K in ChromeBridgeActionKey]: (
    args: ChromeActionArgs<K>,
    caller: ChromeBridgeCaller,
  ) => Promise<ChromeActionResult<K>> | ChromeActionResult<K>;
};

/** Wire-name handler map matching `CHROME_BRIDGE_ACTIONS_BY_NAME` 1:1 (for dispatcher registration). */
export type ChromeBridgeWireHandlerMap = Readonly<
  Record<ChromeBridgeActionName, (args: unknown, caller: ChromeBridgeCaller) => Promise<unknown> | unknown>
>;
