/**
 * Cross-platform native bridge types and helpers shared between Android WebView and iOS WKWebView
 * (mobile-internal-spec v1.1 §4.1–§4.3).
 */

export type ColorMode = "system" | "dark" | "light";
export type TextSize = "small" | "default" | "large";
export type ColorScheme = "dark" | "light";
export type TopSurfaceToken = "bg" | "bg-deep" | "scrim";
export type BottomSurfaceToken = "bg" | "bg-deep" | "surface" | "scrim";
export type ServerIdentityTone =
  | "crimson"
  | "amber"
  | "moss"
  | "teal"
  | "cerulean"
  | "indigo"
  | "plum"
  | "rose";
export type NativeServerState = "ready" | "unpaired" | "closed";
export type LifecycleWakeReason = "resume" | "online";

export interface SafeAreaInsets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export interface NativeAppearanceSnapshot {
  readonly v: 1;
  readonly colorMode: ColorMode;
  readonly systemScheme: ColorScheme;
  readonly fontScale: TextSize;
  readonly systemFontScale: number;
  readonly appVersion: string | null;
  readonly insets: SafeAreaInsets;
  readonly foldWindow: { readonly width: number; readonly height: number } | null;
  readonly gestureNavigation: boolean;
}

export interface NativeStorageSnapshot {
  readonly v: 1;
  readonly values: Readonly<Record<string, string>>;
}

export interface NativeServerEntry {
  readonly id: string;
  readonly label: string;
  readonly letters: string;
  readonly tone: ServerIdentityTone;
  readonly state: NativeServerState;
}

export interface NativeServersSnapshot {
  readonly v: 1;
  readonly preferred: string | null;
  readonly servers: readonly NativeServerEntry[];
}

export type NativeLinkResult =
  | { readonly v: 1; readonly ok: true; readonly id: string; readonly seq: number }
  | {
      readonly v: 1;
      readonly ok: false;
      readonly reason: string;
      readonly retryAfterSeconds?: number;
      readonly seq: number;
    };

export type NativeAppearanceOutMessage =
  | { readonly v: 1; readonly type: "set"; readonly colorMode: ColorMode; readonly fontScale: TextSize }
  | { readonly v: 1; readonly type: "chrome"; readonly top: TopSurfaceToken; readonly bottom: BottomSurfaceToken }
  | { readonly v: 1; readonly type: "edge"; readonly on: boolean }
  | {
      readonly v: 1;
      readonly type: "colors";
      readonly scheme: ColorScheme;
      readonly background: string;
      readonly foreground: string;
      readonly bg: string;
      readonly bgDeep: string;
      readonly surface: string;
      readonly scrim: string;
    }
  | { readonly v: 1; readonly type: "store"; readonly key: string; readonly value: string | null }
  | { readonly v: 1; readonly type: "open"; readonly url: string }
  | { readonly v: 1; readonly type: "locale"; readonly locale: string }
  | { readonly v: 1; readonly type: "ready" };

export interface NativeAppearancePoster {
  postMessage(message: string): void;
}

export interface MobileBridgeWindow {
  readonly fleetAppearance?: NativeAppearancePoster;
  readonly webkit?: {
    readonly messageHandlers?: {
      readonly fleetAppearance?: NativeAppearancePoster;
    };
  };
  readonly __fleetMobileAppearance?: unknown;
  readonly __fleetMobileStorage?: unknown;
  readonly __fleetMobileServers?: unknown;
  readonly history?: Pick<History, "state" | "back">;
  __fleetMobileBack?: () => boolean;
  readonly location?: { readonly host: string; readonly protocol?: string; readonly origin?: string };
  addEventListener(type: string, listener: (event: Event) => void): void;
  removeEventListener(type: string, listener: (event: Event) => void): void;
}

const VALID_TONES = new Set<string>([
  "crimson",
  "amber",
  "moss",
  "teal",
  "cerulean",
  "indigo",
  "plum",
  "rose",
]);

const VALID_SERVER_STATES = new Set<string>(["ready", "unpaired", "closed"]);

export function postAppearanceMessage(
  win: MobileBridgeWindow | undefined,
  message: NativeAppearanceOutMessage,
): boolean {
  if (!win) return false;
  const serialized = JSON.stringify(message);
  if (typeof win.fleetAppearance?.postMessage === "function") {
    win.fleetAppearance.postMessage(serialized);
    return true;
  }
  const iosHandler = win.webkit?.messageHandlers?.fleetAppearance;
  if (typeof iosHandler?.postMessage === "function") {
    iosHandler.postMessage(serialized);
    return true;
  }
  return false;
}

function asNonNegativeNumber(raw: unknown): number {
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? raw : 0;
}

function asPositiveNumber(raw: unknown, fallback: number): number {
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : fallback;
}

export function normalizeAppearanceSnapshot(raw: unknown): NativeAppearanceSnapshot {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const colorMode: ColorMode =
    obj.colorMode === "light" || obj.colorMode === "dark" || obj.colorMode === "system"
      ? obj.colorMode
      : "system";
  const systemScheme: ColorScheme = obj.systemScheme === "light" ? "light" : "dark";
  const fontScale: TextSize =
    obj.fontScale === "small" || obj.fontScale === "large" || obj.fontScale === "default"
      ? obj.fontScale
      : "default";
  const systemFontScale = asPositiveNumber(obj.systemFontScale, 1);

  const appObj = obj.app && typeof obj.app === "object" ? (obj.app as Record<string, unknown>) : null;
  const rawVersion = typeof appObj?.version === "string" ? appObj.version.trim() : "";
  const appVersion = rawVersion.length > 0 ? rawVersion : null;

  const fold = obj.foldWindow && typeof obj.foldWindow === "object" ? (obj.foldWindow as Record<string, unknown>) : null;
  const width = asPositiveNumber(fold?.width, 0);
  const height = asPositiveNumber(fold?.height, 0);
  const insetsObj = obj.insets && typeof obj.insets === "object" ? (obj.insets as Record<string, unknown>) : null;
  const insets: SafeAreaInsets = {
    top: asNonNegativeNumber(insetsObj?.top),
    right: asNonNegativeNumber(insetsObj?.right),
    bottom: asNonNegativeNumber(insetsObj?.bottom),
    left: asNonNegativeNumber(insetsObj?.left),
  };

  return {
    v: 1,
    colorMode,
    systemScheme,
    fontScale,
    systemFontScale,
    appVersion,
    foldWindow: width && height ? { width, height } : null,
    insets,
    gestureNavigation: obj.gestureNavigation === true,
  };
}

export function normalizeStorageSnapshot(raw: unknown): Readonly<Record<string, string>> {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
  const values = obj?.values;
  if (!values || typeof values !== "object" || Array.isArray(values)) {
    return {};
  }
  const copy: Record<string, string> = {};
  for (const [key, value] of Object.entries(values as Record<string, unknown>)) {
    if (typeof value === "string") {
      copy[key] = value;
    }
  }
  return copy;
}

export function normalizeServersSnapshot(raw: unknown): NativeServersSnapshot {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
  const rawServers = Array.isArray(obj?.servers) ? obj.servers : [];
  const servers: NativeServerEntry[] = [];
  const seenIds = new Set<string>();

  for (const item of rawServers) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === "string" ? rec.id : "";
    const label = typeof rec.label === "string" ? rec.label : "";
    const letters = typeof rec.letters === "string" ? rec.letters : "";
    const tone = typeof rec.tone === "string" && VALID_TONES.has(rec.tone) ? (rec.tone as ServerIdentityTone) : null;
    const state =
      typeof rec.state === "string" && VALID_SERVER_STATES.has(rec.state)
        ? (rec.state as NativeServerState)
        : null;
    if (!id || !label || !letters || !tone || !state || seenIds.has(id)) continue;
    seenIds.add(id);
    servers.push({ id, label, letters, tone, state });
  }

  const rawPreferred = typeof obj?.preferred === "string" && seenIds.has(obj.preferred) ? obj.preferred : null;
  return {
    v: 1,
    preferred: rawPreferred,
    servers,
  };
}

export function readEventDetail(event: Event): unknown {
  return "detail" in event ? (event as CustomEvent<unknown>).detail : undefined;
}

/**
 * Parse a `fleet-mobile-link-result` event payload (mobile-internal-spec v1.1 §4.2).
 * Security boundary: accepts only opaque `id` or `reason`/`retryAfterSeconds` + positive `seq`.
 */
export function normalizeLinkResult(raw: unknown): NativeLinkResult | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.v !== 1) return null;
  const seq = obj.seq;
  if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 1) return null;
  if (obj.ok === true) {
    const id = typeof obj.id === "string" && obj.id.length > 0 ? obj.id : null;
    if (!id) return null;
    return { v: 1, ok: true, id, seq };
  }
  if (obj.ok === false) {
    const reason = typeof obj.reason === "string" && obj.reason.length > 0 ? obj.reason : null;
    if (!reason) return null;
    const retryRaw = obj.retryAfterSeconds;
    const retryAfterSeconds =
      typeof retryRaw === "number" && Number.isFinite(retryRaw) && retryRaw >= 0
        ? Math.floor(retryRaw)
        : undefined;
    return retryAfterSeconds !== undefined
      ? { v: 1, ok: false, reason, retryAfterSeconds, seq }
      : { v: 1, ok: false, reason, seq };
  }
  return null;
}

/**
 * Subscribe to OS deep-link results (`fleet-mobile-link-result`, spec §4.2).
 * Never deduplicates by `reason`, so consecutive identical failures with distinct `seq` both deliver.
 */
export function subscribeLinkResult(
  win: MobileBridgeWindow | undefined,
  listener: (result: NativeLinkResult) => void,
): () => void {
  if (!win) return () => undefined;
  const handler = (event: Event): void => {
    const parsed = normalizeLinkResult(readEventDetail(event));
    if (parsed) listener(parsed);
  };
  win.addEventListener("fleet-mobile-link-result", handler);
  return () => {
    win.removeEventListener("fleet-mobile-link-result", handler);
  };
}
