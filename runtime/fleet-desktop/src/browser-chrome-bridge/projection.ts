import type { DesktopBrowserViewerSnapshot } from "@fleet-console/protocol/desktop";
import {
  DESKTOP_BROWSER_PRESENCE_MASK_MAX_REGIONS,
  sanitizeDesktopBrowserSpaceAvatar,
  type DesktopBrowserActiveAction,
  type DesktopBrowserChrome,
} from "@fleet-console/protocol/desktop/browser-chrome";
import type {
  RemoteBrowserFileChooserPrompt,
  RemoteBrowserPasswordPrompt,
  RemoteBrowserPermissionPrompt,
  RemoteBrowserSelectPopup,
  ViewerCaptureQuality,
} from "@fleet-console/protocol/desktop/browser-remote";

import type {
  ChromeInfoNotice,
  ChromeLang,
  ChromePasswordPickerSummary,
  ChromePasswordPromptSummary,
  ChromeSnapshot,
  ChromeSuggestSettings,
  ChromeSurfaceMode,
  ChromeSurfaceRef,
  ChromeTabsOrientation,
  ChromeViewOnly,
} from "../../bridge/chrome.js";
import type { PasswordPrompt } from "../browser-password-page.js";
import { chromeControlFor } from "./control.js";
import { createChromeBridgeTranslator, type ChromeBridgeTranslator } from "./messages.js";

const MAC_TRAFFIC_LIGHTS_PX = 76;
const WINDOWS_CAPTION_PX = 138;
const MAX_HOST_LABEL_CHARS = 64;
const MAX_MASKED_LENGTH = 64;

const URL_SCHEME_RE = /[a-z][a-z0-9+.-]*:\/\//iu;
const HOST_PORT_RE = /:[0-9]{2,5}(?:\b|\/|$)/u;
const IPV4_RE = /(?:^|[^\d.])(?:\d{1,3}\.){3}\d{1,3}(?:[^\d.]|$)/u;
const IPV6_RE = /\[[0-9a-f:]+\]|(?:[0-9a-f]{0,4}:){2,}[0-9a-f]{0,4}/iu;
const FINGERPRINT_PREFIX_RE = /\bsha(?:1|256|384|512)\s*:/iu;
const COLON_HEX_FINGERPRINT_RE = /(?:[0-9a-f]{2}:){6,}[0-9a-f]{2}/iu;
const LONG_HEX_TOKEN_RE = /\b[0-9a-f]{32,}\b/iu;
const LOCALHOST_RE = /\blocalhost\b/iu;
const DOTTED_HOSTNAME_RE = /\b[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+\b/iu;

/**
 * Known network coordinates / fingerprint of the Console server backing a connection.
 * Supplied by main so snapshot projection can guarantee none of these values ever cross
 * into the renderer document (`viewOnly.place`, `notice`, `info`).
 */
export interface ChromeServerIdentityRedaction {
  readonly origin?: string | null;
  readonly host?: string | null;
  readonly port?: number | string | null;
  readonly address?: string | null;
  readonly fingerprint?: string | null;
  /** Optional safe display label substituted for server origin/host/address tokens in notices. */
  readonly displayLabel?: string | null;
}

export interface ChromeSnapshotCutouts {
  readonly leading?: number;
  readonly trailing?: number;
}

export interface ChromeSnapshotProjectionInput {
  readonly surface: ChromeSurfaceRef;
  readonly lang: ChromeLang;
  readonly platform: string;
  readonly mode: ChromeSurfaceMode;
  readonly chrome: DesktopBrowserChrome | null;
  readonly spaceId: string;
  readonly pinned: boolean;
  readonly orientation: ChromeTabsOrientation;
  readonly autoExpand: boolean;
  readonly zoom: number;
  readonly cutouts?: ChromeSnapshotCutouts | null;
  readonly busy: boolean;
  readonly notice: string | null;
  readonly info: ChromeInfoNotice | null;
  readonly suggest: ChromeSuggestSettings | null;
  readonly captureAvailable?: boolean;
  readonly importUnavailable?: boolean;
  readonly profileFollowsHome?: boolean;
  readonly draft: string | null;
  readonly pageDialogFocus?: number;
  /** Local managed Desktop password prompt (`PasswordSavePrompt | PasswordPickPrompt`). Never forwarded verbatim. */
  readonly localPasswordPrompt?: PasswordPrompt | null;
  /** Remote/unmanaged viewer snapshot (null when viewing a locally managed Console). */
  readonly viewerSnapshot?: DesktopBrowserViewerSnapshot | null;
  /** Active streaming quality preference when `viewerSnapshot` is present. */
  readonly viewerQuality?: ViewerCaptureQuality;
  /** Server identity metadata used exclusively for redaction checks. */
  readonly serverIdentity?: ChromeServerIdentityRedaction | null;
  /** Machine name for the window title and the address bar (null while there is only one machine). */
  readonly machineName?: string | null;
  readonly translate?: (lang: ChromeLang) => ChromeBridgeTranslator;
}

function normalizeZoom(zoom: number): number {
  return Number.isFinite(zoom) && zoom >= 0.25 && zoom <= 5 ? zoom : 1;
}

interface ForbiddenTokenSpec {
  readonly token: string;
  readonly kind: "endpoint" | "secret";
  readonly trailingNonDigit?: boolean;
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function collectForbiddenTokenSpecs(
  identity: ChromeServerIdentityRedaction | null | undefined,
): ForbiddenTokenSpec[] {
  if (!identity) return [];
  const byLower = new Map<string, ForbiddenTokenSpec>();
  const add = (
    value: string | number | null | undefined,
    kind: "endpoint" | "secret",
    trailingNonDigit = false,
  ): void => {
    if (value === null || value === undefined) return;
    const text = String(value).trim();
    if (text.length < 3) return;
    const key = text.toLowerCase();
    const existing = byLower.get(key);
    // Prefer "secret" (strip to empty) over "endpoint" if the same literal appears in both roles.
    if (!existing || (existing.kind === "endpoint" && kind === "secret")) {
      byLower.set(key, { token: text, kind, trailingNonDigit });
    }
  };

  const portStr =
    identity.port !== null && identity.port !== undefined && /^\d{2,5}$/u.test(String(identity.port).trim())
      ? String(identity.port).trim()
      : null;

  const pushEndpoint = (raw: string | null | undefined): void => {
    if (!raw) return;
    const trimmed = raw.trim().replace(/\/+$/u, "");
    if (!trimmed) return;
    add(trimmed, "endpoint");
    const unbracketed = trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed;
    if (unbracketed !== trimmed) add(unbracketed, "endpoint");
    if (portStr && !trimmed.includes("://")) {
      const hostWithPort = unbracketed.includes(":") ? `[${unbracketed}]:${portStr}` : `${unbracketed}:${portStr}`;
      add(hostWithPort, "endpoint", true);
    }
  };

  pushEndpoint(identity.origin);
  pushEndpoint(identity.host);
  pushEndpoint(identity.address);

  if (identity.origin) {
    try {
      const parsed = new URL(identity.origin);
      add(parsed.origin, "endpoint");
      if (parsed.host) add(parsed.host, "endpoint", parsed.port.length > 0);
      if (parsed.hostname) add(parsed.hostname, "endpoint");
      if (parsed.port && /^\d{2,5}$/u.test(parsed.port)) {
        add(`:${parsed.port}`, "secret", true);
      }
    } catch {
      /* Non-URL origin string already added verbatim above. */
    }
  }

  if (portStr) {
    add(`:${portStr}`, "secret", true);
  }

  if (identity.fingerprint) {
    const fp = identity.fingerprint.trim();
    add(fp, "secret");
    const withoutPrefix = fp.replace(/^sha(?:1|256|384|512)\s*:/iu, "").trim();
    if (withoutPrefix.length >= 8) add(withoutPrefix, "secret");
    const bare = withoutPrefix.replace(/:/gu, "").trim();
    if (bare.length >= 8) add(bare, "secret");
  }

  return [...byLower.values()].sort((a, b) => b.token.length - a.token.length);
}

function collectForbiddenTokens(identity: ChromeServerIdentityRedaction | null | undefined): string[] {
  return collectForbiddenTokenSpecs(identity).map((spec) => spec.token.toLowerCase());
}

function containsServerIdentityOrNetworkCoord(
  value: string,
  redaction?: ChromeServerIdentityRedaction | null,
): boolean {
  if (
    URL_SCHEME_RE.test(value)
    || HOST_PORT_RE.test(value)
    || IPV4_RE.test(value)
    || IPV6_RE.test(value)
    || FINGERPRINT_PREFIX_RE.test(value)
    || COLON_HEX_FINGERPRINT_RE.test(value)
    || LONG_HEX_TOKEN_RE.test(value)
    || LOCALHOST_RE.test(value)
  ) {
    return true;
  }
  const lower = value.toLowerCase();
  for (const token of collectForbiddenTokens(redaction)) {
    if (lower.includes(token)) return true;
  }
  return false;
}

/**
 * Sanitize an execution host display label before placing it into `viewOnly.place`.
 * Returns `null` (falling back to a generic localized place label) if the label looks like
 * an origin, hostname, IP address, port, or certificate fingerprint.
 */
export function sanitizeExecutionHostLabel(
  raw: string | null | undefined,
  redaction?: ChromeServerIdentityRedaction | null,
): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/gu, " ").replace(/\s+/gu, " ").trim().slice(0, MAX_HOST_LABEL_CHARS);
  if (!cleaned) return null;
  if (containsServerIdentityOrNetworkCoord(cleaned, redaction) || DOTTED_HOSTNAME_RE.test(cleaned)) {
    return null;
  }
  return cleaned;
}

/**
 * Narrowly redact only exact connected Console server identity values (origin, host, port,
 * address, fingerprint) from user-facing chrome notice / info text.
 *
 * Unlike `sanitizeExecutionHostLabel`, this does NOT apply heuristic URL/port/IP/hex matching:
 * browsed web page URLs and clock times (e.g. "12:30") pass through verbatim.
 *
 * When a server token appears, ONLY that token is stripped (or replaced with a validated
 * `redaction.displayLabel`). `emptyFallback` is used ONLY if stripping removes the entire string
 * (pass `null` for `info` toasts so an informational message is never replaced with an error).
 */
export function sanitizeChromeNotice(
  text: string | null | undefined,
  emptyFallback: string | null,
  redaction?: ChromeServerIdentityRedaction | null,
): string | null {
  if (text === null || text === undefined || text.length === 0) return null;
  const specs = collectForbiddenTokenSpecs(redaction);
  if (specs.length === 0) return text;

  const safeDisplayLabel = redaction?.displayLabel
    ? sanitizeExecutionHostLabel(redaction.displayLabel, { ...redaction, displayLabel: null })
    : null;

  let out = text;
  let changed = false;

  for (const spec of specs) {
    const suffix = spec.trailingNonDigit ? "(?!\\d)" : "";
    const pattern = new RegExp(`${escapeRegExp(spec.token)}${suffix}`, "giu");
    const replacement = spec.kind === "endpoint" && safeDisplayLabel ? safeDisplayLabel : "";
    const next = out.replace(pattern, replacement);
    if (next !== out) {
      out = next;
      changed = true;
    }
  }

  // Also strip explicit "port <serverPort>" phrases for the connected server's port.
  const portCandidates = new Set<string>();
  if (redaction?.port !== null && redaction?.port !== undefined && /^\d{2,5}$/u.test(String(redaction.port).trim())) {
    portCandidates.add(String(redaction.port).trim());
  }
  if (redaction?.origin) {
    try {
      const parsedPort = new URL(redaction.origin).port;
      if (/^\d{2,5}$/u.test(parsedPort)) portCandidates.add(parsedPort);
    } catch {
      /* Ignore non-URL origin. */
    }
  }
  for (const portStr of portCandidates) {
    const portPhrase = new RegExp(`\\bport\\s+${escapeRegExp(portStr)}\\b`, "giu");
    const next = out.replace(portPhrase, "");
    if (next !== out) {
      out = next;
      changed = true;
    }
  }

  if (!changed) return text;

  const cleaned = out
    .replace(/\(\s*\)|\[\s*\]/gu, "")
    .replace(/[ \t]{2,}/gu, " ")
    .replace(/\s+([,.;!?])/gu, "$1")
    .trim();

  if (cleaned.length === 0) return emptyFallback;
  return cleaned;
}

const MAX_ACTIVE_ACTIONS = 32;

function projectActiveAction(action: DesktopBrowserActiveAction): DesktopBrowserActiveAction {
  return {
    tabId: action.tabId,
    actor: action.actor,
    tool: action.tool,
    summary: action.summary,
    startedAt: action.startedAt,
    ...(action.participantId !== undefined ? { participantId: action.participantId } : {}),
  };
}

/** Explicitly whitelist fields on `DesktopBrowserChrome` so no extra server fields pass through. */
function projectBrowserChrome(raw: DesktopBrowserChrome | null): DesktopBrowserChrome | null {
  if (!raw) return null;
  return {
    browserId: raw.browserId,
    available: raw.available,
    reason: raw.reason,
    profile: raw.profile,
    defaultProfile: raw.defaultProfile,
    driving: raw.driving,
    viewport: {
      preset: raw.viewport.preset,
      width: raw.viewport.width,
      height: raw.viewport.height,
      setBy: raw.viewport.setBy,
      ...(raw.viewport.displayScale !== undefined ? { displayScale: raw.viewport.displayScale } : {}),
    },
    activeTabId: raw.activeTabId,
    tabs: raw.tabs.map((tab) => ({
      id: tab.id,
      spaceId: tab.spaceId,
      url: tab.url,
      title: tab.title,
      favicon: tab.favicon,
      loading: tab.loading,
      canGoBack: tab.canGoBack,
      canGoForward: tab.canGoForward,
      ...(tab.dialog
        ? {
            dialog: {
              id: tab.dialog.id,
              type: tab.dialog.type,
              message: tab.dialog.message,
              ...(tab.dialog.defaultPrompt !== undefined ? { defaultPrompt: tab.dialog.defaultPrompt } : {}),
              origin: tab.dialog.origin,
            },
          }
        : {}),
      ...(tab.viewport
        ? {
            viewport: {
              preset: tab.viewport.preset,
              width: tab.viewport.width,
              height: tab.viewport.height,
              setBy: tab.viewport.setBy,
              ...(tab.viewport.displayScale !== undefined ? { displayScale: tab.viewport.displayScale } : {}),
            },
          }
        : {}),
      ...(tab.activeActor !== undefined ? { activeActor: tab.activeActor } : {}),
      ...(tab.activeParticipantId !== undefined ? { activeParticipantId: tab.activeParticipantId } : {}),
      ...(tab.alias !== undefined ? { alias: tab.alias } : {}),
      ...(tab.displayNumber !== undefined ? { displayNumber: tab.displayNumber } : {}),
      ...(tab.pageEpoch !== undefined ? { pageEpoch: tab.pageEpoch } : {}),
      ...(tab.presenceMask !== undefined
        ? {
            presenceMask: {
              pageEpoch: tab.presenceMask.pageEpoch,
              state: tab.presenceMask.state,
              regions: tab.presenceMask.regions
                .slice(0, DESKTOP_BROWSER_PRESENCE_MASK_MAX_REGIONS)
                .map((region) => ({
                  x: region.x,
                  y: region.y,
                  width: region.width,
                  height: region.height,
                })),
            },
          }
        : {}),
    })),
    spaces: raw.spaces.map((space) => {
      const avatar = sanitizeDesktopBrowserSpaceAvatar(space.avatar, space.id);
      return {
        id: space.id,
        kind: space.kind,
        label: space.label,
        ...(avatar ? { avatar } : {}),
        viewportPreset: space.viewportPreset,
        driving: space.driving,
        agentTabIds: [...space.agentTabIds],
        ...(space.control !== undefined ? { control: space.control } : {}),
        ...(space.controlScope !== undefined ? { controlScope: space.controlScope } : {}),
        ...(space.controlTabId !== undefined ? { controlTabId: space.controlTabId } : {}),
        ...(space.attention !== undefined
          ? {
              attention: space.attention
                ? {
                    reason: space.attention.reason,
                    ...(space.attention.expiresAt !== undefined ? { expiresAt: space.attention.expiresAt } : {}),
                    ...(space.attention.requestedAt !== undefined ? { requestedAt: space.attention.requestedAt } : {}),
                    ...(space.attention.tabId !== undefined ? { tabId: space.attention.tabId } : {}),
                    ...(space.attention.tabTitle !== undefined ? { tabTitle: space.attention.tabTitle } : {}),
                    ...(space.attention.actor !== undefined ? { actor: space.attention.actor } : {}),
                    ...(space.attention.kind !== undefined ? { kind: space.attention.kind } : {}),
                    ...(space.attention.sameSiteOtherTabCount !== undefined
                      ? { sameSiteOtherTabCount: space.attention.sameSiteOtherTabCount }
                      : {}),
                  }
                : null,
            }
          : {}),
        ...(space.pointer !== undefined
          ? {
              pointer: space.pointer
                ? {
                    tabId: space.pointer.tabId,
                    x: space.pointer.x,
                    y: space.pointer.y,
                    kind: space.pointer.kind,
                    seq: space.pointer.seq,
                    ...(space.pointer.actor !== undefined ? { actor: space.pointer.actor } : {}),
                  }
                : null,
            }
          : {}),
        ...(space.activeAction !== undefined
          ? {
              activeAction: space.activeAction ? projectActiveAction(space.activeAction) : null,
            }
          : {}),
        ...(space.activeActions !== undefined
          ? {
              activeActions: space.activeActions.slice(0, MAX_ACTIVE_ACTIONS).map(projectActiveAction),
            }
          : {}),
        ...(space.activeOperators !== undefined
          ? {
              activeOperators: space.activeOperators.map((op) => ({
                participantId: op.participantId,
                actor: op.actor,
                tabId: op.tabId,
                active: op.active,
              })),
            }
          : {}),
      };
    }),
  };
}

function projectRemoteSelectPopup(raw: RemoteBrowserSelectPopup | null | undefined): RemoteBrowserSelectPopup | null {
  if (!raw) return null;
  return {
    id: raw.id,
    tabId: raw.tabId,
    rect: { x: raw.rect.x, y: raw.rect.y, width: raw.rect.width, height: raw.rect.height },
    multiple: raw.multiple,
    options: raw.options.map((opt) => ({
      index: opt.index,
      label: opt.label,
      value: opt.value,
      disabled: opt.disabled,
      selected: opt.selected,
      ...(opt.group !== undefined ? { group: opt.group } : {}),
    })),
  };
}

function projectRemotePermissionPrompts(
  raw: readonly RemoteBrowserPermissionPrompt[] | undefined,
): readonly RemoteBrowserPermissionPrompt[] {
  if (!raw || raw.length === 0) return [];
  return raw.map((item) => ({
    id: item.id,
    tabId: item.tabId,
    origin: item.origin,
    permission: item.permission,
    ...(item.mediaTypes ? { mediaTypes: [...item.mediaTypes] } : {}),
  }));
}

function projectRemoteFileChooser(
  raw: RemoteBrowserFileChooserPrompt | null | undefined,
): RemoteBrowserFileChooserPrompt | null {
  if (!raw) return null;
  return { id: raw.id, tabId: raw.tabId, multiple: raw.multiple };
}

/** Whitelist remote password prompt fields — strips any unexpected `password` property unconditionally. */
function projectRemotePasswordPrompt(
  raw: RemoteBrowserPasswordPrompt | null | undefined,
): RemoteBrowserPasswordPrompt | null {
  if (!raw) return null;
  if (raw.kind === "pick") {
    return {
      kind: "pick",
      id: raw.id,
      tabId: raw.tabId,
      origin: raw.origin,
      usernames: [...raw.usernames],
      ...(raw.origins ? { origins: [...raw.origins] } : {}),
    };
  }
  return {
    kind: "save-prompt",
    id: raw.id,
    tabId: raw.tabId,
    origin: raw.origin,
    username: raw.username,
    mode: raw.mode,
  };
}

/**
 * Project a remote viewer snapshot into `ChromeViewOnly`.
 * Guarantees `place` is a display-only label free of addresses, ports, or fingerprints.
 */
export function projectChromeViewOnly(
  viewerSnapshot: DesktopBrowserViewerSnapshot,
  viewerQuality: ViewerCaptureQuality,
  lang: ChromeLang,
  redaction?: ChromeServerIdentityRedaction | null,
  translate?: (lang: ChromeLang) => ChromeBridgeTranslator,
): ChromeViewOnly {
  const t = translate ? translate(lang) : createChromeBridgeTranslator(lang);
  const host = viewerSnapshot.executionHost;
  const safeHostLabel = sanitizeExecutionHostLabel(host?.hostLabel, redaction);

  const placeText = !host
    ? ""
    : host.status === "unmanaged"
      ? t("viewOnly.unmanagedPlace")
      : host.status === "manager_disconnected"
        ? safeHostLabel
          ? t("viewOnly.disconnectedHost", { host: safeHostLabel })
          : t("viewOnly.disconnectedPlace")
        : host.accessPath === "wsl"
          ? safeHostLabel
            ? `${t("viewOnly.wsl")} · ${safeHostLabel}`
            : t("viewOnly.wsl")
          : safeHostLabel
            ? t("viewOnly.host", { host: safeHostLabel })
            : t("viewOnly.desktop");

  const status = host?.status ?? "connected";
  const base: ChromeViewOnly = {
    place: placeText,
    status,
    viewerQuality,
  };
  const controllable = viewerSnapshot.remoteControl === true && status === "connected";
  if (!controllable) return base;

  return {
    ...base,
    control: true,
    ...(viewerSnapshot.shortcuts ? { shortcuts: [...viewerSnapshot.shortcuts] } : {}),
    selectPopup: projectRemoteSelectPopup(viewerSnapshot.selectPopup),
    permissionPrompts: projectRemotePermissionPrompts(viewerSnapshot.permissionPrompts),
    passwordPrompt: projectRemotePasswordPrompt(viewerSnapshot.passwordPrompt),
    fileChooser: projectRemoteFileChooser(viewerSnapshot.fileChooser),
  };
}

/**
 * Project a local `PasswordPrompt` into masked renderer summaries.
 * Security invariant: plaintext `password` and `entryId` NEVER appear in the output.
 */
export function projectLocalPasswordState(prompt: PasswordPrompt | null | undefined): {
  readonly passwordPrompt: ChromePasswordPromptSummary | null;
  readonly passwordPicker: ChromePasswordPickerSummary | null;
} {
  if (!prompt) {
    return { passwordPrompt: null, passwordPicker: null };
  }
  if (prompt.kind === "save-prompt") {
    return {
      passwordPrompt: {
        id: `password-${prompt.viewId}`,
        tabId: prompt.viewId,
        mode: prompt.mode,
        origin: prompt.origin,
        username: prompt.username,
        maskedLength: Math.min(MAX_MASKED_LENGTH, Math.max(0, prompt.password.length)),
        hasPassword: prompt.password.length > 0,
        canReveal: true,
      },
      passwordPicker: null,
    };
  }
  return {
    passwordPrompt: null,
    passwordPicker: {
      id: `password-${prompt.viewId}`,
      tabId: prompt.viewId,
      origin: prompt.origin,
      usernames: [...prompt.usernames],
      origins: [...prompt.origins],
    },
  };
}

/**
 * Project all main-process Fleet Browser state into one renderer-safe `ChromeSnapshot`.
 *
 * Security invariants enforced here:
 * - Zero password plaintext anywhere in the projected object.
 * - `viewOnly.place` contains display copy only (no raw origins, hosts, IPs, ports, or fingerprints).
 * - Server origin, host, port, address, and certificate fingerprint never leak into notices or labels.
 */
export function projectChromeSnapshot(input: ChromeSnapshotProjectionInput): ChromeSnapshot {
  const t = input.translate ? input.translate(input.lang) : createChromeBridgeTranslator(input.lang);
  const z = normalizeZoom(input.zoom);
  const leading = input.cutouts?.leading !== undefined
    ? Math.max(0, input.cutouts.leading)
    : input.mode === "window" && input.platform === "darwin"
      ? MAC_TRAFFIC_LIGHTS_PX / z
      : 0;
  const trailing = input.cutouts?.trailing !== undefined
    ? Math.max(0, input.cutouts.trailing)
    : input.platform === "win32"
      ? WINDOWS_CAPTION_PX / z
      : 0;

  const chrome = projectBrowserChrome(input.chrome);
  const viewOnly = input.viewerSnapshot
    ? projectChromeViewOnly(
        input.viewerSnapshot,
        input.viewerQuality ?? "balanced",
        input.lang,
        input.serverIdentity,
        input.translate,
      )
    : null;

  // Local password cards belong exclusively to locally managed surfaces, never remote/viewer surfaces.
  const localPasswords = viewOnly === null
    ? projectLocalPasswordState(input.localPasswordPrompt)
    : { passwordPrompt: null, passwordPicker: null };

  const safeNotice = sanitizeChromeNotice(input.notice, t("requestFailed"), input.serverIdentity);
  // Informational toasts NEVER fall back to an error message ("requestFailed"); if stripping server
  // tokens removes the entire message, omit the info toast cleanly (`null`).
  const safeInfoText = input.info
    ? sanitizeChromeNotice(input.info.text, null, input.serverIdentity)
    : null;
  const safeInfo: ChromeInfoNotice | null =
    input.info && safeInfoText !== null
      ? {
          text: safeInfoText,
          ...(input.info.action
            ? {
                action: {
                  label: input.info.action.label,
                  defaultProfile: input.info.action.defaultProfile,
                },
              }
            : {}),
        }
      : null;

  const control = chromeControlFor(chrome, input.spaceId, viewOnly, z);
  // A machine of this fleet carries the name the person gave it. Another fleet's default name can be its address.
  const machineName = input.viewerSnapshot
    ? sanitizeExecutionHostLabel(input.machineName, input.serverIdentity)
    : input.machineName?.trim() || null;

  return {
    surface: {
      connectionId: input.surface.connectionId,
      surfaceId: input.surface.surfaceId,
    },
    lang: input.lang,
    platform: input.platform,
    mode: input.mode,
    chrome,
    spaceId: input.spaceId,
    pinned: input.pinned,
    orientation: input.orientation,
    autoExpand: input.autoExpand,
    leading,
    trailing,
    zoom: z,
    busy: input.busy,
    notice: safeNotice,
    info: safeInfo,
    suggest: input.suggest
      ? {
          enabled: input.suggest.enabled,
          prompted: input.suggest.prompted,
          saving: input.suggest.saving,
          failed: input.suggest.failed,
        }
      : null,
    captureAvailable: input.captureAvailable ?? true,
    importUnavailable: input.importUnavailable ?? input.platform === "win32",
    ...(input.profileFollowsHome || input.chrome?.profileFollowsHome === true ? { profileFollowsHome: true as const } : {}),
    draft: input.draft,
    control,
    ...(input.pageDialogFocus !== undefined ? { pageDialogFocus: input.pageDialogFocus } : {}),
    passwordPrompt: localPasswords.passwordPrompt,
    passwordPicker: localPasswords.passwordPicker,
    viewOnly,
    ...(machineName ? { machineName } : {}),
  };
}
