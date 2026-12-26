import type { BrowserScreenshotSource } from "@fleet-console/protocol/desktop/browser-chrome";
import {
  CHROME_BRIDGE_ACTIONS,
  CHROME_BRIDGE_ACTION_LIST,
  validateChromeBridgeCall,
  type ChromeBridgeActionKey,
  type ChromeBridgeActionName,
  type ChromeBridgeClient,
  type ChromeBridgeHandlers,
  type ChromeCaptureResult,
  type ChromeImportResult,
  type ChromeImportSources,
  type ChromeLang,
  type ChromePresenceSendInput,
  type ChromeRemoteFrameTicket,
  type ChromeSuggestResult,
  type ChromeSuggestion,
  type ChromeSurfaceRef,
} from "../../bridge/chrome.js";
import { createChromeAttachmentBroker } from "./attachment-broker.js";
import { createChromeBridgeTranslator, navigationFailureMessageKey, type ChromeBridgeTranslator } from "./messages.js";
import { authorizeChromeSurfaceCall, surfaceRefKey } from "./surface-resolver.js";
import {
  createChromeBridgeRejection,
  type ChromeAttachmentBroker,
  type ChromeBridgeCaller,
  type ChromeBridgeHandlerTable,
  type ChromeBridgePageEvents,
  type ChromeBridgeWireHandlerMap,
  type ResolvedChromeSurface,
  type ChromeSurfaceResolver,
} from "./types.js";

/** Inputs that look like URLs, hostnames, or local addresses are never sent to external suggest endpoints. */
function addressLike(input: string): boolean {
  const query = input.trim();
  if (query.length < 2 || query.length > 256 || /[\u0000-\u001f\u007f]/u.test(query)) return true;
  const normalized = query.normalize("NFKC");
  return /[.:/\\@%。｡]/u.test(normalized) || /\blocalhost\b/iu.test(normalized) || /^(?:\d+|0x[\da-f]+)$/iu.test(normalized);
}

const PERSISTENT_PROFILE = "default";
const SUGGEST_LIMIT = 5;
const SUGGEST_TIMEOUT_MS = 3_000;
const FAVICON_MAX_BYTES = 64 * 1024;
const HISTORY_ID_RE = /^[a-f0-9]{64}$/u;
const HTTP_URL_RE = /^https?:\/\//iu;
const FAVICON_MIME_RE = /^image\/(?:png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon|svg\+xml)$/u;

export interface ChromeBridgeHandlersDeps {
  readonly resolver: ChromeSurfaceResolver;
  readonly pageEvents: ChromeBridgePageEvents;
  readonly lang: () => ChromeLang;
  readonly attachmentBroker?: ChromeAttachmentBroker;
  /** Optional hub ticket issuer used by `chrome.openRemoteFrames` when not overridden on the surface. */
  readonly issueRemoteFrameTicket?: (input: {
    readonly surface: ChromeSurfaceRef;
    readonly tabId: string;
    readonly windowId: string;
  }) => ChromeRemoteFrameTicket | null;
  /** Optional detached-window presence relay hooks (`chrome.setPresenceActive` / `chrome.sendPresence`). */
  readonly setPresenceActive?: (input: {
    readonly surface: ChromeSurfaceRef;
    readonly active: boolean;
    readonly windowId: string;
  }) => Promise<{ readonly ok: true }> | { readonly ok: true };
  readonly sendPresence?: (input: {
    readonly windowId: string;
    readonly payload: ChromePresenceSendInput;
  }) => Promise<{ readonly ok: boolean }> | { readonly ok: boolean };
  readonly translate?: (lang: ChromeLang) => ChromeBridgeTranslator;
  /** Optional sanitizer applied to error strings before notifying the chrome document. */
  readonly sanitizeNotice?: (text: string) => string;
  readonly log?: (message: string) => void;
}

export interface ChromeBridgeDispatcherBundle {
  /** Keyed by action key (`navigate`, `newTab`, ...), matching `CHROME_BRIDGE_ACTIONS` 1:1. */
  readonly handlers: ChromeBridgeHandlerTable;
  /** Keyed by wire action name (`chrome.navigate`, ...), matching `CHROME_BRIDGE_ACTIONS_BY_NAME` 1:1. */
  readonly byActionName: ChromeBridgeWireHandlerMap;
  /** Attachment broker resolving `pages.attachmentResult` from the screen document. */
  readonly attachments: ChromeAttachmentBroker;
  /** Bind a verified caller to produce a `ChromeBridgeHandlers` object matching `bridge/chrome.ts` 1:1. */
  bindCaller(caller: ChromeBridgeCaller): ChromeBridgeHandlers;
  /**
   * Bind a verified caller keyed by wire action name (`chrome.navigate`, ...) so the table plugs
   * directly into `createScreenBridgeDispatcher`'s `handlers` map with zero adapter.
   */
  bindCallerByActionName(
    caller: ChromeBridgeCaller,
  ): Readonly<Record<ChromeBridgeActionName, (args: unknown) => Promise<unknown> | unknown>>;
  /** Validate wire action name + args via `validateChromeBridgeCall`, authorize surface, and invoke handler. */
  dispatch(actionName: string, rawArgs: unknown, caller: ChromeBridgeCaller): Promise<unknown>;
  /** Abort in-flight suggest requests and drop per-surface queue state when a surface closes. */
  clearSurface(surface: ChromeSurfaceRef): void;
  /** Abort in-flight suggest requests and drop per-surface queue state for a torn-down connection. */
  closeConnection(connectionId: string): void;
  /** Abort in-flight suggest timers and reject pending local attachment promises cleanly. */
  dispose(): void;
}

/**
 * Emit the Contract 6.4 sequence when a detached browser window closes (either via `chrome.reattach`,
 * `chrome.requestHide` in window mode, or the OS window close button).
 */
export function notifyDetachedWindowClosed(
  surface: ChromeSurfaceRef,
  pageEvents: Pick<ChromeBridgePageEvents, "emitPresentationChanged" | "emitHostRequest">,
): void {
  pageEvents.emitPresentationChanged({
    connectionId: surface.connectionId,
    surfaceId: surface.surfaceId,
    presentation: "none",
  });
  pageEvents.emitHostRequest({
    connectionId: surface.connectionId,
    surfaceId: surface.surfaceId,
    action: "show",
  });
}

function objectiveBasePath(surface: ResolvedChromeSurface): string | null {
  const id = surface.browserId || surface.chrome?.browserId || null;
  return id ? `/api/v1/browser/objectives/${encodeURIComponent(id)}` : null;
}

function parseImportSources(raw: unknown): ChromeImportSources {
  if (typeof raw !== "object" || raw === null) {
    return { available: false, reason: "read_failed", profiles: [] };
  }
  const record = raw as Record<string, unknown>;
  const available = record.available === true;
  const reason =
    record.reason === "chrome_required"
    || record.reason === "no_profiles"
    || record.reason === "access_denied"
    || record.reason === "read_failed"
      ? record.reason
      : null;
  const profiles: Array<{ readonly id: string; readonly name: string; readonly account: string | null }> = [];
  if (Array.isArray(record.profiles)) {
    for (const item of record.profiles) {
      if (typeof item !== "object" || item === null) continue;
      const entry = item as Record<string, unknown>;
      if (typeof entry.id !== "string" || typeof entry.name !== "string") continue;
      profiles.push({
        id: entry.id,
        name: entry.name,
        account: typeof entry.account === "string" ? entry.account : null,
      });
    }
  }
  return { available, reason, profiles };
}

/**
 * Main-process handler table implementing all 33 actions declared in `bridge/chrome.ts`.
 *
 * Pure dependency injection — runs completely without Electron for unit tests while delegating
 * REST, space tracking, password vault/autofill, reveal overlay, and host requests to injected ports.
 */
export function createChromeBridgeHandlers(deps: ChromeBridgeHandlersDeps): ChromeBridgeDispatcherBundle {
  const attachments = deps.attachmentBroker ?? createChromeAttachmentBroker({
    emitAttachment: (payload) => deps.pageEvents.emitAttachment(payload),
  });
  const getTranslator = (): ChromeBridgeTranslator =>
    deps.translate ? deps.translate(deps.lang()) : createChromeBridgeTranslator(deps.lang());
  const sanitize = (text: string): string => (deps.sanitizeNotice ? deps.sanitizeNotice(text) : text);

  const suggestState = new Map<string, { seq: number; abort: AbortController | null }>();
  const remoteInputQueues = new Map<string, Promise<void>>();
  const historyNavInFlight = new Set<string>();
  const navSeqBySurface = new Map<string, number>();

  const failureText = async (response: Response): Promise<string> => {
    const t = getTranslator();
    try {
      const body = await response.json() as {
        error?: unknown;
        message?: unknown;
        reason?: unknown;
        spaceId?: unknown;
        limit?: unknown;
        url?: unknown;
      };
      // Assemble user-facing notices strictly from known server error codes so raw upstream error
      // strings (which may carry internal host/port/path details) never pass through verbatim.
      switch (body.error) {
        case "browser_unavailable":
          return sanitize(t(body.reason === "shared" ? "unavailable.shared" : "unavailable.desktop_required"));
        case "browser_tab_limit":
          if (typeof body.limit === "number") {
            return sanitize(
              t(typeof body.spaceId === "string" ? "tabLimit.space" : "tabLimit.total", {
                limit: String(body.limit),
              }),
            );
          }
          return sanitize(t("error.tabLimit"));
        case "browser_url_invalid": {
          const isFileUrl =
            (typeof body.url === "string" && /^\s*file:/iu.test(body.url))
            || (typeof body.message === "string" && /\bfile:/iu.test(body.message));
          return sanitize(t(isFileUrl ? "error.fileUrlBlocked" : "error.urlInvalid"));
        }
        case "browser_agent_in_control":
          return sanitize(t("error.agentInControl"));
        case "browser_engine_busy":
          return sanitize(t("error.engineBusy"));
        case "browser_surface_busy":
          return sanitize(t("error.surfaceBusy"));
        case "browser_file_stage_failed":
          return sanitize(t("error.fileStageFailed"));
        case "browser_viewer_read_only":
          return sanitize(t("error.viewerReadOnly"));
        case "browser_tab_not_found":
          return sanitize(t("error.tabNotFound"));
        case "browser_space_not_found":
          return sanitize(t("error.spaceNotFound"));
        case "browser_call_interrupted":
          return sanitize(t("error.callInterrupted"));
        case "browser_profile_unknown":
          return sanitize(t("error.profileUnknown"));
        case "browser_capture_not_ready":
          return sanitize(t("error.captureNotReady"));
        case "browser_capture_changed":
          return sanitize(t("error.captureChanged"));
        case "browser_capture_invalid_image":
          return sanitize(t("error.captureFailed"));
        case "browser_remote_input_unavailable":
          return sanitize(t("error.remoteInputUnavailable"));
        case "browser_history_invalid":
          return sanitize(t("error.historyInvalid"));
        case "browser_id_invalid":
        case "objectiveRecord_not_found":
          return sanitize(t("error.sessionNotFound"));
        case "unauthorized":
          return sanitize(t("error.unauthorized"));
        case "chrome_required":
          return sanitize(t("import.chromeRequired"));
        case "chrome_profile_not_found":
          return sanitize(t("import.profileNotFound"));
        case "chrome_cookies_missing":
          return sanitize(t("import.cookiesMissing"));
        case "chrome_cookies_locked":
          return sanitize(t("import.cookiesLocked"));
        case "chrome_import_invalid":
        case "chrome_import_failed":
          return sanitize(t("import.failed"));
        case "invalid_request":
        case "method_not_allowed":
        case "not_found":
        case "browser_request_failed":
          return sanitize(t("requestFailed"));
        default:
          break;
      }
    } catch {
      /* Empty or non-JSON error body. */
    }
    return sanitize(t("requestFailed"));
  };

  const runObjectivePost = async <R>(
    surface: ResolvedChromeSurface,
    pathSuffix: string,
    body: Record<string, unknown>,
    options: { readonly quiet?: boolean; readonly busy?: boolean; readonly shouldNotify?: () => boolean } = {},
  ): Promise<R | null> => {
    const base = objectiveBasePath(surface);
    if (!base || !surface.fetchConsole) return null;
    const t = getTranslator();
    const markBusy = options.busy !== false;
    const canNotify = (): boolean => (options.shouldNotify ? options.shouldNotify() : true);
    if (markBusy) surface.patchUi({ busy: true });
    if (!options.quiet) surface.notify(null);
    try {
      const response = await surface.fetchConsole(`${base}/${pathSuffix}`, { method: "POST", body });
      if (!response.ok) {
        if (canNotify()) surface.notify(await failureText(response), "error");
        return null;
      }
      try {
        return (await response.json()) as R;
      } catch {
        return {} as R;
      }
    } catch {
      if (canNotify()) surface.notify(t("requestFailed"), "error");
      return null;
    } finally {
      if (markBusy) surface.patchUi({ busy: false });
    }
  };

  const postFileChoice = async (
    surface: ResolvedChromeSurface,
    chooserId: string,
    tabId: string,
    files?: readonly { readonly name: string; readonly contentBase64: string }[],
  ): Promise<Response | null> => {
    const base = objectiveBasePath(surface);
    if (!base || !surface.fetchConsole) return null;
    return surface.fetchConsole(`${base}/file-chooser`, {
      method: "POST",
      body: {
        chooserId,
        tabId,
        action: files ? "choose" : "cancel",
        ...(files ? { files } : {}),
      },
    });
  };

  const authorize = <K extends ChromeBridgeActionKey>(
    key: K,
    surfaceRef: ChromeSurfaceRef,
    caller: ChromeBridgeCaller,
  ): ResolvedChromeSurface =>
    authorizeChromeSurfaceCall(CHROME_BRIDGE_ACTIONS[key].name, surfaceRef, caller, deps.resolver);

  const capture = async (surface: ResolvedChromeSurface): Promise<(ChromeCaptureResult & { source?: BrowserScreenshotSource }) | null> => {
    if (surface.kind === "view-only" || !surface.fetchConsole) return null;
    const base = objectiveBasePath(surface);
    if (!base) return null;
    const t = getTranslator();
    surface.patchUi({ busy: true });
    try {
      const response = await surface.fetchConsole(`${base}/screenshot`, { method: "GET" });
      if (!response.ok) {
        surface.notify(await failureText(response), "error");
        return null;
      }
      const shot = (await response.json()) as {
        data?: unknown;
        mimeType?: unknown;
        source?: Partial<BrowserScreenshotSource>;
        width?: unknown;
        height?: unknown;
      };
      if (typeof shot.data !== "string" || typeof shot.width !== "number" || typeof shot.height !== "number") {
        surface.notify(t("requestFailed"), "error");
        return null;
      }
      // Only project the three opaque identifiers from the same response as the pixels.
      const { tabId, spaceId, documentId } = shot.source ?? {};
      const validId = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9._:-]{1,128}$/u.test(value);
      return {
        ...(validId(tabId) && validId(spaceId) && validId(documentId) ? { source: { tabId, spaceId, documentId } } : {}),
        data: shot.data,
        mime: shot.mimeType === "image/jpeg" ? "image/jpeg" : "image/png",
        width: shot.width,
        height: shot.height,
      };
    } catch {
      surface.notify(t("requestFailed"), "error");
      return null;
    } finally {
      surface.patchUi({ busy: false });
    }
  };

  const handlers: ChromeBridgeHandlerTable = {
    async navigate(args, caller) {
      const surface = authorize("navigate", args.surface, caller);
      if (surface.kind === "view-only") return;
      if (surface.control?.holder === "agent") return;
      const isHistoryStep = args.url === "back" || args.url === "forward";
      const key = surfaceRefKey(surface.ref);
      if (isHistoryStep) {
        if (historyNavInFlight.has(key)) return;
        historyNavInFlight.add(key);
      }
      const navSeq = (navSeqBySurface.get(key) ?? 0) + 1;
      navSeqBySurface.set(key, navSeq);
      const isLatest = (): boolean => navSeqBySurface.get(key) === navSeq;
      try {
        const result = await runObjectivePost<{ readonly ok?: unknown; readonly error?: unknown }>(
          surface,
          "navigate",
          { url: args.url, spaceId: surface.spaceId },
          { busy: false, shouldNotify: isLatest },
        );
        if (isLatest() && result && result.ok === false && typeof result.error === "string") {
          const messageKey = navigationFailureMessageKey(result.error);
          if (messageKey !== null) {
            surface.notify(sanitize(getTranslator()(messageKey)), "error");
          }
        }
      } finally {
        if (isHistoryStep) historyNavInFlight.delete(key);
      }
    },

    async newTab(args, caller) {
      const surface = authorize("newTab", args.surface, caller);
      if (surface.kind === "view-only") return;
      const result = await runObjectivePost<{ tab?: { id?: unknown } }>(
        surface, "tabs", { action: "create", spaceId: surface.spaceId },
      );
      if (typeof result?.tab?.id === "string" && /^[A-Za-z0-9._:-]{1,120}$/u.test(result.tab.id)) return result.tab.id;
    },

    async selectTab(args, caller) {
      const surface = authorize("selectTab", args.surface, caller);
      if (surface.kind === "view-only") {
        surface.selectViewOnlyTab?.(args.tabId);
        return;
      }
      await runObjectivePost(surface, "tabs", { action: "select", tabId: args.tabId });
    },

    async setTabAlias(args, caller) {
      const surface = authorize("setTabAlias", args.surface, caller);
      if (surface.kind === "view-only") return;
      await runObjectivePost(surface, "tabs", { action: "alias", tabId: args.tabId, alias: args.alias });
    },

    async closeTab(args, caller) {
      const surface = authorize("closeTab", args.surface, caller);
      if (surface.kind === "view-only") return;
      await runObjectivePost(surface, "tabs", { action: "close", tabId: args.tabId });
    },

    async selectSpace(args, caller) {
      const surface = authorize("selectSpace", args.surface, caller);
      const request = surface.chooseSpace(args.spaceId);
      if (!request) return;
      if (surface.kind === "view-only") {
        surface.selectViewOnlyTab?.(request.kind === "select" ? request.tabId : null);
        return;
      }
      await runObjectivePost(
        surface,
        "tabs",
        request.kind === "select" ? { action: "select", tabId: request.tabId } : { action: "deselect" },
        { quiet: true },
      );
    },

    setStripPrefs(args, caller) {
      const surface = authorize("setStripPrefs", args.surface, caller);
      surface.patchUi({
        ...(args.pinned !== undefined ? { pinned: args.pinned } : {}),
        ...(args.orientation !== undefined ? { orientation: args.orientation } : {}),
        ...(args.autoExpand !== undefined ? { autoExpand: args.autoExpand } : {}),
      });
    },

    detach(args, caller) {
      const surface = authorize("detach", args.surface, caller);
      surface.detachToWindow();
      deps.pageEvents.emitPresentationChanged({
        connectionId: surface.ref.connectionId,
        surfaceId: surface.ref.surfaceId,
        presentation: "detached",
      });
    },

    reattach(args, caller) {
      const surface = authorize("reattach", args.surface, caller);
      surface.reattachToPane();
      notifyDetachedWindowClosed(surface.ref, deps.pageEvents);
    },

    requestHide(args, caller) {
      const surface = authorize("requestHide", args.surface, caller);
      if (surface.mode === "window") {
        surface.reattachToPane();
        notifyDetachedWindowClosed(surface.ref, deps.pageEvents);
        return;
      }
      deps.pageEvents.emitHostRequest({
        connectionId: surface.ref.connectionId,
        surfaceId: surface.ref.surfaceId,
        action: "hide",
      });
    },

    openExternal(args, caller) {
      const surface = authorize("openExternal", args.surface, caller);
      if (surface.kind === "view-only") return;
      const activeUrl =
        surface.activeTabUrl
        ?? surface.chrome?.tabs.find((candidate) => candidate.id === surface.chrome?.activeTabId)?.url
        ?? null;
      if (activeUrl && HTTP_URL_RE.test(activeUrl)) {
        surface.openExternal(activeUrl);
      }
    },

    setDraft(args, caller) {
      const surface = authorize("setDraft", args.surface, caller);
      if (surface.kind === "view-only") return;
      surface.patchUi({ draft: args.value });
    },

    async suggest(args, caller): Promise<ChromeSuggestResult> {
      const surface = authorize("suggest", args.surface, caller);
      if (surface.kind === "view-only" || !surface.fetchConsole) {
        return { suggestions: [], settings: null };
      }
      const key = surfaceRefKey(surface.ref);
      const tracker = suggestState.get(key) ?? { seq: 0, abort: null };
      tracker.abort?.abort();
      tracker.seq += 1;
      const currentSeq = tracker.seq;
      const query = args.query.trim();
      const base = objectiveBasePath(surface);
      if (!query || !base) {
        tracker.abort = null;
        suggestState.delete(key);
        return { suggestions: [], settings: surface.getSuggestSettings() };
      }

      const controller = new AbortController();
      tracker.abort = controller;
      suggestState.set(key, tracker);
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(SUGGEST_TIMEOUT_MS)]);

      let settings = surface.getSuggestSettings();
      try {
        if (settings === null) {
          try {
            const settingsResponse = await surface.fetchConsole("/api/v1/browser/suggestion-settings", {
              method: "GET",
              signal,
            });
            const body = settingsResponse.ok
              ? (await settingsResponse.json()) as { enabled?: unknown; prompted?: unknown }
              : null;
            if (body && typeof body.enabled === "boolean" && typeof body.prompted === "boolean") {
              settings = { enabled: body.enabled, prompted: body.prompted, saving: false, failed: false };
              surface.patchUi({ suggest: settings });
            } else {
              surface.patchUi({ suggest: null });
            }
          } catch {
            surface.patchUi({ suggest: null });
          }
        }

        const history: ChromeSuggestion[] = [];
        try {
          const response = await surface.fetchConsole(`${base}/history`, {
            method: "POST",
            body: { query },
            signal,
          });
          if (response.ok) {
            const data = (await response.json()) as { history?: { id?: unknown; url?: unknown; title?: unknown }[] };
            const items = (Array.isArray(data.history) ? data.history : [])
              .filter(
                (item): item is { id: string; url: string; title: string } =>
                  typeof item.id === "string"
                  && HISTORY_ID_RE.test(item.id)
                  && typeof item.url === "string"
                  && HTTP_URL_RE.test(item.url)
                  && typeof item.title === "string",
              )
              .slice(0, SUGGEST_LIMIT);
            const icons = await Promise.all(
              items.map(async (item) => {
                try {
                  const icon = await surface.fetchConsole!(`${base}/favicon?historyId=${item.id}`, {
                    method: "GET",
                    signal,
                  });
                  if (!icon.ok) return null;
                  const mime = icon.headers.get("content-type") ?? "";
                  if (!FAVICON_MIME_RE.test(mime)) return null;
                  const bytes = Buffer.from(await icon.arrayBuffer());
                  return bytes.length > 0 && bytes.length <= FAVICON_MAX_BYTES
                    ? `data:${mime};base64,${bytes.toString("base64")}`
                    : null;
                } catch {
                  return null;
                }
              }),
            );
            items.forEach((item, index) => {
              history.push({
                value: item.url,
                title: item.title || item.url,
                favicon: icons[index] ?? null,
                history: true,
              });
            });
          }
        } catch {
          /* History suggestions are best-effort. */
        }

        const search: ChromeSuggestion[] = [];
        if (settings?.enabled === true && !addressLike(query)) {
          try {
            const response = await surface.fetchConsole("/api/v1/browser/suggest", {
              method: "POST",
              body: { query },
              signal,
            });
            if (response.ok) {
              const data = (await response.json()) as { suggestions?: unknown };
              if (Array.isArray(data.suggestions)) {
                for (const value of new Set(
                  data.suggestions.filter(
                    (item): item is string => typeof item === "string" && item.trim().length > 0 && item.length <= 256,
                  ),
                )) {
                  if (search.length < SUGGEST_LIMIT) {
                    search.push({ value, title: value, favicon: null, history: false });
                  }
                }
              }
            }
          } catch {
            /* External search suggestions are best-effort. */
          }
        }

        if (tracker.seq !== currentSeq || signal.aborted) {
          return { suggestions: [], settings };
        }
        return { suggestions: [...history, ...search], settings };
      } finally {
        if (tracker.abort === controller) {
          tracker.abort = null;
          if (suggestState.get(key) === tracker) {
            suggestState.delete(key);
          }
        }
      }
    },

    async setSuggestEnabled(args, caller) {
      const surface = authorize("setSuggestEnabled", args.surface, caller);
      if (surface.kind === "view-only" || !surface.fetchConsole) return null;
      const prev = surface.getSuggestSettings();
      surface.patchUi({
        suggest: {
          enabled: prev?.enabled ?? false,
          prompted: prev?.prompted ?? false,
          saving: true,
          failed: false,
        },
      });
      try {
        const response = await surface.fetchConsole("/api/v1/browser/suggestion-settings", {
          method: "POST",
          body: { enabled: args.enabled },
        });
        const body = response.ok
          ? (await response.json()) as { enabled?: unknown; prompted?: unknown }
          : null;
        if (body && typeof body.enabled === "boolean" && typeof body.prompted === "boolean") {
          surface.patchUi({
            suggest: { enabled: body.enabled, prompted: body.prompted, saving: false, failed: false },
          });
          return { enabled: body.enabled, prompted: body.prompted };
        }
      } catch {
        /* Fall through to failed settings state. */
      }
      surface.patchUi({
        suggest: {
          enabled: prev?.enabled ?? false,
          prompted: prev?.prompted ?? false,
          saving: false,
          failed: true,
        },
      });
      return null;
    },

    async captureScreenshot(args, caller) {
      const shot = await capture(authorize("captureScreenshot", args.surface, caller));
      return shot && { data: shot.data, mime: shot.mime, width: shot.width, height: shot.height };
    },

    async annotateInspect(args, caller): Promise<unknown> {
      const surface = authorize("annotateInspect", args.surface, caller);
      if (surface.kind === "view-only" || !surface.fetchConsole) return null;
      const base = objectiveBasePath(surface);
      if (!base) return null;
      const tabId = surface.chrome?.activeTabId ?? null;
      try {
        const response = await surface.fetchConsole(`${base}/inspect`, {
          method: "POST",
          body: { x: args.x, y: args.y, tabId },
        });
        if (!response.ok) return null;
        return ((await response.json()) as { element?: unknown }).element ?? null;
      } catch {
        return null;
      }
    },

    async deliverAttachment(args, caller): Promise<{ readonly delivered: boolean }> {
      const surface = authorize("deliverAttachment", args.surface, caller);
      if (surface.kind === "view-only") return { delivered: false };
      // Attach straight from main. A renderer-supplied PNG cannot claim a source tab.
      if ("capture" in args) {
        const shot = await capture(surface);
        if (!shot) return { delivered: false };
        return attachments.deliver({
          surface: surface.ref, kind: "screenshot", pngBase64: shot.data,
          ...(shot.source ? { source: shot.source } : {}),
        });
      }
      surface.patchUi({ busy: true });
      try {
        return await attachments.deliver({
          surface: surface.ref,
          kind: args.kind,
          pngBase64: args.pngBase64,
        });
      } finally {
        surface.patchUi({ busy: false });
      }
    },

    async setViewport(args, caller) {
      const surface = authorize("setViewport", args.surface, caller);
      if (surface.kind === "view-only" || !surface.fetchConsole) return;
      const base = objectiveBasePath(surface);
      if (!base) return;
      if (args.preset === "responsive" || args.displayScale === "fit") {
        surface.setViewportPan?.(0, 0);
      }
      if (args.width !== undefined && args.height !== undefined) {
        try {
          await surface.fetchConsole(`${base}/viewport`, {
            method: "POST",
            body: {
              ...(args.preset !== undefined ? { preset: args.preset } : {}),
              width: args.width,
              height: args.height,
              ...(args.displayScale !== undefined ? { displayScale: args.displayScale } : {}),
              spaceId: surface.spaceId,
            },
          });
        } catch {
          /* Continuous resize / 5s fit lease failures stay quiet. */
        }
        return;
      }
      await runObjectivePost(surface, "viewport", {
        ...(args.preset !== undefined ? { preset: args.preset } : {}),
        ...(args.displayScale !== undefined ? { displayScale: args.displayScale } : {}),
        spaceId: surface.spaceId,
      });
    },

    setViewportPan(args, caller) {
      const surface = authorize("setViewportPan", args.surface, caller);
      if (surface.kind !== "managed") return;
      surface.setViewportPan?.(args.x, args.y);
    },

    sendViewportPanInput(args, caller) {
      const surface = authorize("sendViewportPanInput", args.surface, caller);
      if (surface.kind !== "managed") return;
      if (surface.control?.holder === "agent") return;
      const { surface: _ignored, ...rest } = args;
      surface.sendViewportPanInput?.(rest);
    },

    setViewerQuality(args, caller) {
      const surface = authorize("setViewerQuality", args.surface, caller);
      if (surface.kind === "managed") return;
      surface.setViewerQuality?.(args.quality);
    },

    async setProfile(args, caller) {
      const surface = authorize("setProfile", args.surface, caller);
      if (surface.kind === "view-only") return;
      const result = await runObjectivePost<{ defaultProfile?: string | null }>(surface, "profile", {
        profile: args.profile,
      });
      if (!result) return;
      const t = getTranslator();
      const text = t(args.profile ? "profile.switchedPersistent" : "profile.switchedEphemeral");
      const offerDefault = (result.defaultProfile ?? null) !== args.profile;
      surface.notify(
        text,
        "info",
        offerDefault ? { label: t("profile.alsoDefault"), defaultProfile: args.profile } : undefined,
      );
    },

    async setDefaultProfile(args, caller) {
      const surface = authorize("setDefaultProfile", args.surface, caller);
      if (surface.kind === "view-only" || !surface.fetchConsole) return;
      const t = getTranslator();
      try {
        const response = await surface.fetchConsole("/api/v1/browser/default-profile", {
          method: "POST",
          body: { profile: args.profile },
        });
        if (!response.ok) {
          surface.notify(await failureText(response), "error");
          return;
        }
        surface.notify(t(args.profile ? "profile.defaultPersistent" : "profile.defaultEphemeral"), "info");
      } catch {
        surface.notify(t("requestFailed"), "error");
      }
    },

    async listImportSources(args, caller): Promise<ChromeImportSources> {
      const surface = authorize("listImportSources", args.surface, caller);
      // Local Chrome profile import is strictly local managed mode only.
      if (surface.kind !== "managed" || !surface.fetchConsole) {
        return { available: false, reason: "chrome_required", profiles: [] };
      }
      try {
        const response = await surface.fetchConsole("/api/v1/browser/import-sources", { method: "GET" });
        if (!response.ok) {
          return { available: false, reason: "read_failed", profiles: [] };
        }
        return parseImportSources(await response.json());
      } catch {
        return { available: false, reason: "read_failed", profiles: [] };
      }
    },

    async importChromeProfile(args, caller): Promise<ChromeImportResult | null> {
      const surface = authorize("importChromeProfile", args.surface, caller);
      if (surface.kind !== "managed") return null;
      const result = await runObjectivePost<ChromeImportResult>(surface, "import", {
        profileId: args.profileId,
      });
      if (!result) return null;
      const t = getTranslator();
      const key = result.cookiesFailed
        ? "import.historyOnly"
        : result.historyFailed
          ? "import.cookiesOnly"
          : "import.done";
      surface.notify(t(key, { count: String(result.cookies), history: String(result.history) }), "info");
      return result;
    },

    async clearProfile(args, caller) {
      const surface = authorize("clearProfile", args.surface, caller);
      if (surface.kind === "view-only") return;
      const result = await runObjectivePost<{ cleared?: string }>(surface, "clear-profile", {
        profile: PERSISTENT_PROFILE,
      });
      if (result) {
        surface.notify(getTranslator()("profile.cleared"), "info");
      }
    },

    async answerPageDialog(args, caller) {
      const surface = authorize("answerPageDialog", args.surface, caller);
      if (surface.kind === "view-only") return;
      await runObjectivePost(surface, "tabs", {
        action: "dialog",
        tabId: args.tabId,
        dialogId: args.dialogId,
        accept: args.accept,
        ...(args.promptText !== undefined ? { promptText: args.promptText } : {}),
      });
    },

    async setControl(args, caller) {
      const surface = authorize("setControl", args.surface, caller);
      if (surface.kind === "view-only") return;
      const held = surface.control;
      if (args.control === "stop" && (args.participantId !== undefined || args.spaceId !== undefined)) {
        const spaceId = args.spaceId ?? held?.spaceId ?? surface.spaceId;
        if (!spaceId) return;
        await runObjectivePost(
          surface,
          "control",
          {
            spaceId,
            action: "stop",
            ...(args.participantId !== undefined ? { participantId: args.participantId } : {}),
          },
          { quiet: true },
        );
        return;
      }
      if (
        !held
        || (args.control === "take" && held.holder !== "agent")
        || ((args.control === "return" || args.control === "extend") && held.holder !== "user")
      ) {
        return;
      }
      const spaceId = args.spaceId ?? held.spaceId;
      const space = surface.chrome?.spaces.find((candidate) => candidate.id === spaceId);
      const result = await runObjectivePost<{ control?: unknown; spaceId?: unknown }>(
        surface,
        "control",
        {
          spaceId,
          action: args.control,
          ...(args.control === "extend" && args.extendMs !== undefined ? { extendMs: args.extendMs } : {}),
          ...(args.control === "return" && args.outcome !== undefined ? { outcome: args.outcome } : {}),
        },
        { quiet: args.control !== "return" },
      );
      if (args.control === "return" && space && result?.spaceId === held.spaceId && result.control === "agent") {
        return space.controlScope ?? "space";
      }
    },

    async sendRemoteInput(args, caller) {
      const surface = authorize("sendRemoteInput", args.surface, caller);
      if (surface.kind !== "remote-control" || !surface.fetchConsole) return;
      if (surface.control?.holder === "agent") return;
      const base = objectiveBasePath(surface);
      if (!base) return;
      const key = surfaceRefKey(surface.ref);
      const prev = remoteInputQueues.get(key) ?? Promise.resolve();
      const next = prev
        .then(async () => {
          // Re-check surface & agent control lock when this queued batch reaches the head.
          const current = deps.resolver.find(args.surface);
          if (!current || current.kind !== "remote-control" || !current.fetchConsole) return;
          if (current.control?.holder === "agent") return;
          await current.fetchConsole(`${base}/input`, {
            method: "POST",
            body: { tabId: args.tabId, seq: args.seq, events: args.events },
          });
        })
        .catch(() => undefined);
      remoteInputQueues.set(key, next);
      try {
        await next;
      } finally {
        if (remoteInputQueues.get(key) === next) {
          remoteInputQueues.delete(key);
        }
      }
    },

    async answerSelectPopup(args, caller) {
      const surface = authorize("answerSelectPopup", args.surface, caller);
      if (surface.kind !== "remote-control") return;
      await runObjectivePost(surface, "select-popup", {
        popupId: args.popupId,
        tabId: args.tabId,
        action: args.choice,
        ...(args.indices ? { indices: [...args.indices] } : {}),
      });
    },

    async answerPermission(args, caller) {
      const surface = authorize("answerPermission", args.surface, caller);
      if (surface.kind !== "remote-control") return;
      await runObjectivePost(surface, "permission", {
        promptId: args.promptId,
        tabId: args.tabId,
        allow: args.allow,
      });
    },

    async openFileChooser(args, caller) {
      const surface = authorize("openFileChooser", args.surface, caller);
      if (surface.kind !== "remote-control" || !surface.pickRemoteFiles) return;
      const t = getTranslator();
      surface.patchUi({ busy: true });
      try {
        const picked = await surface.pickRemoteFiles({ multiple: args.multiple });
        if (picked.error) {
          surface.notify(t(picked.error), "error");
          await postFileChoice(surface, args.chooserId, args.tabId).catch(() => undefined);
          return;
        }
        const files = picked.cancelled || !picked.files || picked.files.length === 0 ? undefined : picked.files;
        const response = await postFileChoice(surface, args.chooserId, args.tabId, files);
        if (response && !response.ok) {
          surface.notify(await failureText(response), "error");
        }
      } catch {
        surface.notify(t("requestFailed"), "error");
      } finally {
        surface.patchUi({ busy: false });
      }
    },

    async cancelFileChooser(args, caller) {
      const surface = authorize("cancelFileChooser", args.surface, caller);
      if (surface.kind !== "remote-control") return;
      await postFileChoice(surface, args.chooserId, args.tabId).catch(() => undefined);
    },

    async pickPassword(args, caller) {
      const surface = authorize("pickPassword", args.surface, caller);
      if (surface.kind === "view-only") return;
      if (surface.kind === "managed") {
        // Local vault & isolated page world autofill — never sent to Console REST.
        await surface.runLocalPasswordAction?.("password-pick", args.username, args.origin);
        return;
      }
      if (!args.promptId || !args.tabId) return;
      await runObjectivePost(surface, "password-action", {
        promptId: args.promptId,
        tabId: args.tabId,
        action: "pick",
        username: args.username,
        ...(args.origin !== undefined ? { origin: args.origin } : {}),
      });
    },

    async answerPasswordPrompt(args, caller) {
      const surface = authorize("answerPasswordPrompt", args.surface, caller);
      if (surface.kind === "view-only") return;
      if (surface.kind === "managed") {
        // Always tear down any isolated reveal view before handling the local vault decision.
        surface.setPasswordReveal?.(args.promptId ?? "", null);
        const verb =
          args.decision === "save"
            ? "password-save"
            : args.decision === "never"
              ? "password-never"
              : "password-dismiss";
        await surface.runLocalPasswordAction?.(verb);
        return;
      }
      if (!args.promptId || !args.tabId) return;
      await runObjectivePost(surface, "password-action", {
        promptId: args.promptId,
        tabId: args.tabId,
        action: args.decision,
      });
    },

    setPasswordRevealRect(args, caller) {
      const surface = authorize("setPasswordRevealRect", args.surface, caller);
      // Plaintext password reveal exists ONLY for local managed surfaces on the managing machine.
      if (surface.kind !== "managed") return;
      surface.setPasswordReveal?.(args.promptId, args.rect);
    },

    openRemoteFrames(args, caller): ChromeRemoteFrameTicket | null {
      const surface = authorize("openRemoteFrames", args.surface, caller);
      // Managed local surfaces use native page views, not remote frame streaming.
      if (surface.kind === "managed") return null;
      if (surface.chrome && surface.chrome.activeTabId !== args.tabId) {
        return null;
      }
      if (surface.issueRemoteFrameTicket) {
        return surface.issueRemoteFrameTicket({ tabId: args.tabId, windowId: caller.windowId });
      }
      return deps.issueRemoteFrameTicket?.({
        surface: surface.ref,
        tabId: args.tabId,
        windowId: caller.windowId,
      }) ?? null;
    },

    remoteStreamControl(args, caller): void {
      const surface = authorize("remoteStreamControl", args.surface, caller);
      if (surface.kind === "managed") {
        return;
      }
      if (surface.chrome && surface.chrome.activeTabId !== args.tabId) {
        return;
      }
      surface.sendRemoteStreamControl?.(args);
    },

    async setPresenceActive(args, caller): Promise<{ readonly ok: true }> {
      const surface = authorize("setPresenceActive", args.surface, caller);
      if (caller.kind !== "detached-window" || surface.kind === "managed") {
        return { ok: true };
      }
      if (!deps.setPresenceActive) return { ok: true };
      return await deps.setPresenceActive({
        surface: surface.ref,
        active: args.active,
        windowId: caller.windowId,
      });
    },

    async sendPresence(args, caller): Promise<{ readonly ok: boolean }> {
      const surface = authorize("sendPresence", args.surface, caller);
      if (caller.kind !== "detached-window" || surface.kind === "managed") {
        return { ok: false };
      }
      if (!deps.sendPresence) return { ok: false };
      return await deps.sendPresence({
        windowId: caller.windowId,
        payload: { ...args, surface: surface.ref },
      });
    },
  };

  const wireEntries = {} as Record<
    ChromeBridgeActionName,
    (args: unknown, caller: ChromeBridgeCaller) => Promise<unknown> | unknown
  >;
  const keyByName = new Map<ChromeBridgeActionName, ChromeBridgeActionKey>();
  for (const key of Object.keys(CHROME_BRIDGE_ACTIONS) as ChromeBridgeActionKey[]) {
    const spec = CHROME_BRIDGE_ACTIONS[key];
    keyByName.set(spec.name, key);
    const fn = handlers[key] as (args: unknown, caller: ChromeBridgeCaller) => Promise<unknown> | unknown;
    wireEntries[spec.name] = fn;
  }

  // Runtime guard verifying the wire map covers CHROME_BRIDGE_ACTION_LIST 1:1.
  if (keyByName.size !== CHROME_BRIDGE_ACTION_LIST.length) {
    throw new Error("chrome_bridge_handler_table_mismatch");
  }

  const byActionName: ChromeBridgeWireHandlerMap = Object.freeze(wireEntries);

  const bindCaller = (caller: ChromeBridgeCaller): ChromeBridgeHandlers => {
    const bound = {} as Record<
      ChromeBridgeActionKey,
      (args: unknown) => Promise<unknown> | unknown
    >;
    for (const key of Object.keys(CHROME_BRIDGE_ACTIONS) as ChromeBridgeActionKey[]) {
      const fn = handlers[key] as (args: unknown, caller: ChromeBridgeCaller) => Promise<unknown> | unknown;
      bound[key] = (args: unknown) => fn(args, caller);
    }
    return bound as unknown as ChromeBridgeHandlers;
  };

  const bindCallerByActionName = (
    caller: ChromeBridgeCaller,
  ): Readonly<Record<ChromeBridgeActionName, (args: unknown) => Promise<unknown> | unknown>> => {
    const bound = {} as Record<ChromeBridgeActionName, (args: unknown) => Promise<unknown> | unknown>;
    for (const key of Object.keys(CHROME_BRIDGE_ACTIONS) as ChromeBridgeActionKey[]) {
      const spec = CHROME_BRIDGE_ACTIONS[key];
      const fn = handlers[key] as (args: unknown, caller: ChromeBridgeCaller) => Promise<unknown> | unknown;
      bound[spec.name] = (args: unknown) => fn(args, caller);
    }
    return Object.freeze(bound);
  };

  const dispatch = async (actionName: string, rawArgs: unknown, caller: ChromeBridgeCaller): Promise<unknown> => {
    const key = keyByName.get(actionName as ChromeBridgeActionName);
    if (!key) {
      throw createChromeBridgeRejection("unknown_action");
    }
    const validated = validateChromeBridgeCall(actionName, rawArgs);
    if (!validated) {
      throw createChromeBridgeRejection("invalid_args");
    }
    const fn = handlers[key] as (args: unknown, caller: ChromeBridgeCaller) => Promise<unknown> | unknown;
    return await fn(validated.args, caller);
  };

  const clearSurface = (surface: ChromeSurfaceRef): void => {
    const key = surfaceRefKey(surface);
    const entry = suggestState.get(key);
    if (entry) {
      entry.abort?.abort();
      entry.abort = null;
      suggestState.delete(key);
    }
    remoteInputQueues.delete(key);
    historyNavInFlight.delete(key);
    navSeqBySurface.delete(key);
  };

  const closeConnection = (connectionId: string): void => {
    const prefix = `${connectionId}\0`;
    for (const [key, entry] of [...suggestState.entries()]) {
      if (!key.startsWith(prefix)) continue;
      entry.abort?.abort();
      entry.abort = null;
      suggestState.delete(key);
    }
    for (const key of [...remoteInputQueues.keys()]) {
      if (key.startsWith(prefix)) remoteInputQueues.delete(key);
    }
    for (const key of [...historyNavInFlight]) {
      if (key.startsWith(prefix)) historyNavInFlight.delete(key);
    }
    for (const key of [...navSeqBySurface.keys()]) {
      if (key.startsWith(prefix)) navSeqBySurface.delete(key);
    }
  };

  const dispose = (): void => {
    for (const entry of suggestState.values()) {
      entry.abort?.abort();
    }
    suggestState.clear();
    remoteInputQueues.clear();
    historyNavInFlight.clear();
    navSeqBySurface.clear();
    attachments.cancelAll();
  };

  return {
    handlers,
    byActionName,
    attachments,
    bindCaller,
    bindCallerByActionName,
    dispatch,
    clearSurface,
    closeConnection,
    dispose,
  };
}

/** Static compile-time check ensuring every action key in `ChromeBridgeClient` matches `ChromeBridgeHandlers`. */
export type _ChromeBridgeHandlerKeysParity =
  keyof ChromeBridgeClient extends keyof ChromeBridgeHandlers
    ? keyof ChromeBridgeHandlers extends keyof ChromeBridgeClient
      ? true
      : never
    : never;
