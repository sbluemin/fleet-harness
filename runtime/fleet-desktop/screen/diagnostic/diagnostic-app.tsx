import React, { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";

import {
  createAllMemoryFakeDomainSources,
  PRELOAD_BRIDGE_METHODS,
  PRELOAD_ON_TOPIC_MAPPINGS,
  type BridgeDomainKey,
  type BridgeDomainSources,
  type DesktopBridgeClient,
  type MemoryDesktopBridgeController,
} from "../bridge-client.js";
import type {
  MountScreen,
  PageSurface,
  ScreenHandle,
  ScreenSlots,
  ServerConnection,
  ServerEventStream,
  SlotValue,
  SocketLike,
} from "../slots/contract.js";
import { DesktopSocketOpenError } from "../slots/connections.js";
import { decideScreenPopupLayerPlacement, type ScreenPopupPlacement } from "../slots/popups.js";
import { DESKTOP_ROUTE_BASE } from "../slots/shell.js";
import "./diagnostic.css";

export type DiagnosticActionStatus = "idle" | "ok" | "rejected" | "error";

export interface DiagnosticActionResult {
  readonly action: string;
  readonly status: DiagnosticActionStatus;
  readonly output: Record<string, unknown>;
}

export interface DiagnosticRuntimeContext {
  readonly mode: "preload" | "memory-fake";
  readonly bridge: DesktopBridgeClient;
  readonly domainSources?: BridgeDomainSources;
  readonly preloadDomains?: readonly BridgeDomainKey[];
  readonly unavailableDomains?: readonly BridgeDomainKey[];
  readonly missingMethods?: readonly string[];
  readonly missingTopics?: readonly string[];
  readonly onPreloadTopics?: readonly string[];
  readonly fake?: MemoryDesktopBridgeController;
}

const FORBIDDEN_PATTERNS: readonly { readonly name: string; readonly re: RegExp }[] = [
  { name: "http_url", re: /https?:\/\//iu },
  { name: "loopback_ip", re: /\b127\.0\.0\.1\b/u },
  { name: "localhost", re: /\blocalhost\b/iu },
  { name: "session_cookie", re: /fleet_console_session_/iu },
  { name: "pairing_cookie", re: /fleet_console_pairing_/iu },
  { name: "bearer_token", re: /\bBearer\s+\S+/u },
  { name: "cert_fingerprint", re: /\b(?:[0-9a-f]{2}:){8,}[0-9a-f]{2}\b/iu },
];

const ALLOWED_BRIDGE_TOP_LEVEL_KEYS = new Set([
  "bootstrap",
  "connections",
  "shell",
  "popups",
  "pages",
  "chrome",
  "updates",
  "companion",
  "on",
]);

const NOOP_UNSUBSCRIBE = () => {};
const EMPTY_STRINGS: readonly string[] = Object.freeze([]);

function useSlotValue<T>(slotValue: SlotValue<T>): T {
  return useSyncExternalStore(
    (onStoreChange) => slotValue.subscribe(onStoreChange),
    () => slotValue.get(),
    () => slotValue.get(),
  );
}

function useOptionalSlotValue<T>(slotValue: SlotValue<T> | null | undefined, fallback: T): T {
  return useSyncExternalStore(
    (onStoreChange) => (slotValue ? slotValue.subscribe(onStoreChange) : NOOP_UNSUBSCRIBE),
    () => (slotValue ? slotValue.get() : fallback),
    () => (slotValue ? slotValue.get() : fallback),
  );
}

function scanStringsForForbiddenData(root: unknown, pathPrefix: string, hits: Array<{ path: string; rule: string }>): void {
  if (typeof root === "string") {
    for (const rule of FORBIDDEN_PATTERNS) {
      if (rule.re.test(root)) {
        hits.push({ path: pathPrefix, rule: rule.name });
      }
    }
    return;
  }
  if (!root || typeof root !== "object") return;
  if (Array.isArray(root)) {
    for (let i = 0; i < root.length; i += 1) {
      scanStringsForForbiddenData(root[i], `${pathPrefix}[${i}]`, hits);
    }
    return;
  }
  for (const [key, value] of Object.entries(root as Record<string, unknown>)) {
    scanStringsForForbiddenData(value, `${pathPrefix}.${key}`, hits);
  }
}

function extractBridgeRejectionReason(err: unknown): string | null {
  if (!(err instanceof Error)) return null;
  const match = /bridge_rejected:([a-z_]+)/u.exec(err.message);
  return match?.[1] ?? null;
}

function isSocketOpenErrorLike(
  err: unknown,
): err is Error & { readonly kind: "refused" | "unreachable" | "unavailable"; readonly code: string | null } {
  if (!(err instanceof Error)) return false;
  const record = err as unknown as Record<string, unknown>;
  return (
    (record.kind === "refused" || record.kind === "unreachable" || record.kind === "unavailable")
    && (typeof record.code === "string" || record.code === null)
  );
}

function serializeError(err: unknown): Record<string, unknown> {
  if (err instanceof DesktopSocketOpenError || isSocketOpenErrorLike(err)) {
    return {
      name: err.name,
      kind: err.kind,
      code: err.code,
      message: err.message,
    };
  }
  if (err instanceof Error) {
    const rejectionReason = extractBridgeRejectionReason(err);
    return {
      name: err.name,
      message: err.message,
      code: (err as { code?: unknown }).code ?? null,
      ...(rejectionReason ? { rejectionReason } : {}),
    };
  }
  return { message: String(err) };
}

function isBridgeRejection(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return err.message.includes("bridge_rejected:") || err.name === "BridgeRejectionError";
}

function ConnectionSnapshotRow({
  connection,
  selected,
  onSelect,
}: {
  readonly connection: ServerConnection;
  readonly selected: boolean;
  readonly onSelect: (id: string) => void;
}) {
  const label = useSlotValue(connection.label);
  const detail = useSlotValue(connection.detail);
  const mark = useSlotValue(connection.mark);
  const status = useSlotValue(connection.status);
  const access = useSlotValue(connection.access);
  const contract = useSlotValue(connection.contract);

  return (
    <div
      className="diag-result-item"
      data-testid={`connection-row-${connection.id}`}
      data-connection-id={connection.id}
      data-connection-kind={connection.kind}
      data-connection-status={status}
      data-connection-detail={detail === null ? "null" : detail}
      data-connection-mark={mark === null ? "null" : mark.letters}
      data-connection-access={access ?? "null"}
    >
      <div className="diag-row">
        <button
          type="button"
          className="diag-btn"
          data-testid={`select-conn-${connection.id}`}
          onClick={() => onSelect(connection.id)}
        >
          {selected ? "[Selected] " : ""}
          {label} ({connection.id})
        </button>
        <span className="diag-badge">{connection.kind}</span>
        <span className="diag-badge">{status}</span>
        <span className="diag-badge">access:{access ?? "null"}</span>
        <span className="diag-badge">
          contract:{contract ? `${contract.contract.major}.${contract.contract.minor}` : "null"}
        </span>
      </div>
    </div>
  );
}

function DiagnosticApp({
  slots,
  context,
}: {
  readonly slots: ScreenSlots;
  readonly context: DiagnosticRuntimeContext;
}) {
  const connections = useSlotValue(slots.connections.all);
  const insets = useSlotValue(slots.shell.insets);
  const windowState = useOptionalSlotValue(slots.shell.window?.state, null);
  const cutouts = useOptionalSlotValue(slots.shell.window?.titleBar?.cutouts, null);
  const managedTargets = useOptionalSlotValue<readonly string[]>(slots.shell.managed?.targets, EMPTY_STRINGS);
  const popupRoot = useSlotValue(slots.popups.root);
  const pageViewport = useOptionalSlotValue(slots.pages?.viewport, null);
  const fontScale = useSlotValue(slots.fonts.scale);
  const updateState = useOptionalSlotValue(slots.updates?.state, null);

  const [readySignaled, setReadySignaled] = useState(false);
  const [selectedConnId, setSelectedConnId] = useState<string>(
    slots.connections.home?.id ?? connections[0]?.id ?? "",
  );
  const [locale, setLocale] = useState<"en" | "ko">(
    context.bridge.bootstrap.locale.toLowerCase().startsWith("ko") ? "ko" : "en",
  );
  const isPreviewFake = context.mode === "memory-fake";
  const domainSources: BridgeDomainSources = context.domainSources ?? createAllMemoryFakeDomainSources();
  const preloadDomains: readonly BridgeDomainKey[] =
    context.preloadDomains
    ?? (Object.keys(domainSources) as BridgeDomainKey[]).filter(
      (k) => domainSources[k] === "preload" || domainSources[k] === "preload-partial",
    );
  const unavailableDomains: readonly BridgeDomainKey[] =
    context.unavailableDomains
    ?? (Object.keys(domainSources) as BridgeDomainKey[]).filter((k) => domainSources[k] === "unavailable");
  const missingMethods = context.missingMethods ?? [];
  const missingTopics = context.missingTopics ?? [];
  const onPreloadTopics = context.onPreloadTopics ?? [];
  const [theme, setTheme] = useState<"dark" | "light">(
    typeof document !== "undefined" && document.documentElement.dataset.theme === "light" ? "light" : "dark",
  );
  const [accessLinkInput, setAccessLinkInput] = useState("fleet://join?code=diag");
  const [renameInput, setRenameInput] = useState("Renamed Server");
  const [requestPathInput, setRequestPathInput] = useState("/api/v1/contract");
  const [results, setResults] = useState<Record<string, DiagnosticActionResult>>({});
  const [lastResult, setLastResult] = useState<DiagnosticActionResult>({
    action: "init",
    status: "idle",
    output: {},
  });

  // Active SSE stream state.
  const streamRef = useRef<ServerEventStream | null>(null);
  const [streamActive, setStreamActive] = useState(false);
  const [streamState, setStreamState] = useState<string>("closed");
  const [streamEventCount, setStreamEventCount] = useState(0);

  // Active socket state.
  const socketRef = useRef<SocketLike | null>(null);
  const [socketOpen, setSocketOpen] = useState(false);

  // Active popup hold/show releases.
  const holdReleaseRef = useRef<(() => void) | null>(null);
  const showReleaseRef = useRef<(() => void) | null>(null);
  const adaptiveReleaseRef = useRef<(() => void) | null>(null);
  const [holdingPopup, setHoldingPopup] = useState(false);
  const [showingPopup, setShowingPopup] = useState(false);
  const [adaptivePlacement, setAdaptivePlacement] = useState<ScreenPopupPlacement | null>(null);

  // Pages host ref & state.
  const pageHostRef = useRef<HTMLDivElement | null>(null);
  const pageDetachRef = useRef<(() => void) | null>(null);
  const [pageAttached, setPageAttached] = useState(false);
  const [pageExpanded, setPageExpanded] = useState(false);
  const [pageShifted, setPageShifted] = useState(false);
  const [lastHostRequest, setLastHostRequest] = useState<string>("none");
  const [lastAttachment, setLastAttachment] = useState<string>("none");

  const activeConnection: ServerConnection | null =
    connections.find((c) => c.id === selectedConnId) ?? slots.connections.home ?? connections[0] ?? null;
  const homeConnection = slots.connections.home;
  const homeStatus = useOptionalSlotValue<string>(homeConnection?.status, "");

  const activeSurface: PageSurface = {
    connectionId: activeConnection?.id ?? "home",
    surfaceId: "primary",
  };
  const pagePresentationSlot = slots.pages ? slots.pages.presentation(activeSurface) : null;
  const pagePresentation = useOptionalSlotValue(pagePresentationSlot, "none");

  const recordResult = (action: string, status: DiagnosticActionStatus, output: Record<string, unknown>): void => {
    const entry: DiagnosticActionResult = { action, status, output };
    setLastResult(entry);
    setResults((prev) => ({ ...prev, [action]: entry }));
  };

  // Signal ready after the first meaningful frame paints (Contract §6.2).
  useEffect(() => {
    let canceled = false;
    const raf = typeof requestAnimationFrame === "function"
      ? requestAnimationFrame
      : (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0) as unknown as number;
    const cancelRaf = typeof cancelAnimationFrame === "function"
      ? cancelAnimationFrame
      : (id: number) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>);

    const frame1 = raf(() => {
      if (canceled) return;
      slots.shell.signalReady?.();
      setReadySignaled(true);
    });
    return () => {
      canceled = true;
      cancelRaf(frame1);
    };
  }, [slots]);

  // Subscribe to PageSlot host requests and attachments.
  useEffect(() => {
    if (!slots.pages) return;
    const offReq = slots.pages.onHostRequest((req) => {
      setLastHostRequest(`${req.action}:${req.surface.connectionId}/${req.surface.surfaceId}`);
    });
    const offAttach = slots.pages.onAttachment((att) => {
      setLastAttachment(`${att.kind}:${att.image.type}:${att.image.size}`);
      return true;
    });
    return () => {
      offReq();
      offAttach();
    };
  }, [slots]);

  // Cleanup diagnostic resources on unmount.
  useEffect(() => {
    return () => {
      streamRef.current?.close();
      streamRef.current = null;
      socketRef.current?.close(1000, "diagnostic_unmount");
      socketRef.current = null;
      holdReleaseRef.current?.();
      holdReleaseRef.current = null;
      showReleaseRef.current?.();
      showReleaseRef.current = null;
      adaptiveReleaseRef.current?.();
      adaptiveReleaseRef.current = null;
      pageDetachRef.current?.();
      pageDetachRef.current = null;
    };
  }, []);

  // --- Security & Refusal Checks ---
  const runCredentialCheck = (): void => {
    const hits: Array<{ path: string; rule: string }> = [];
    if (typeof document !== "undefined" && document.cookie) {
      scanStringsForForbiddenData(document.cookie, "document.cookie", hits);
      if (document.cookie.trim().length > 0) {
        hits.push({ path: "document.cookie", rule: "non_empty_cookie" });
      }
    }
    scanStringsForForbiddenData(context.bridge.bootstrap, "bridge.bootstrap", hits);
    for (const conn of connections) {
      if (conn.detail.get() !== null) {
        hits.push({ path: `connection[${conn.id}].detail`, rule: "detail_must_be_null" });
      }
      if (conn.mark.get() !== null) {
        hits.push({ path: `connection[${conn.id}].mark`, rule: "mark_must_be_null" });
      }
      scanStringsForForbiddenData(
        {
          id: conn.id,
          label: conn.label.get(),
          detail: conn.detail.get(),
          status: conn.status.get(),
          access: conn.access.get(),
          contract: conn.contract.get(),
        },
        `connection[${conn.id}]`,
        hits,
      );
    }
    recordResult("check-credentials", hits.length === 0 ? "ok" : "error", {
      passed: hits.length === 0,
      cookieLength: typeof document !== "undefined" ? document.cookie.length : 0,
      connectionsChecked: connections.length,
      hits,
    });
  };

  const runDeepRouteAssetCheck = (): void => {
    const scripts = Array.from(document.querySelectorAll("script[src]")).map((el) => el.getAttribute("src") ?? "");
    const styles = Array.from(document.querySelectorAll('link[rel="stylesheet"][href]')).map(
      (el) => el.getAttribute("href") ?? "",
    );
    const nonAbsolute = [...scripts, ...styles].filter((url) => !url.startsWith("/"));
    const inlineScripts = Array.from(document.querySelectorAll("script:not([src])")).length;
    const inlineStyles = Array.from(document.querySelectorAll("style")).length;
    const passed = nonAbsolute.length === 0 && inlineScripts === 0;
    recordResult("check-deep-route-assets", passed ? "ok" : "error", {
      passed,
      routeBase: DESKTOP_ROUTE_BASE,
      pathname: typeof window !== "undefined" ? window.location.pathname : "",
      scripts,
      styles,
      nonAbsolute,
      inlineScripts,
      inlineStyles,
    });
  };

  const runPreloadSurfaceCheck = (): void => {
    const win = window as unknown as Record<string, unknown>;
    const exposedElectronGlobals = ["require", "ipcRenderer", "electron", "nodeRequire"].filter(
      (key) => key in win && win[key] !== undefined,
    );
    const fleetDesktop = win.fleetDesktop as Record<string, unknown> | undefined;
    const unexpectedBridgeKeys = fleetDesktop
      ? Object.keys(fleetDesktop).filter((k) => !ALLOWED_BRIDGE_TOP_LEVEL_KEYS.has(k))
      : [];
    const passed = exposedElectronGlobals.length === 0 && unexpectedBridgeKeys.length === 0;
    recordResult("check-preload-surface", passed ? "ok" : "error", {
      passed,
      mode: context.mode,
      exposedElectronGlobals,
      unexpectedBridgeKeys,
    });
  };

  const runUnlistedActionRefusal = async (): Promise<void> => {
    const candidate = context.bridge as unknown as Record<string, Record<string, unknown>>;
    const unlistedFn = candidate.connections?.readCredentials ?? candidate.internal?.exec;
    if (typeof unlistedFn !== "function") {
      recordResult("refusal-unlisted", "rejected", {
        rejected: true,
        reason: "not_exposed",
        probed: ["connections.readCredentials", "internal.exec"],
      });
      return;
    }
    try {
      await (unlistedFn as () => Promise<unknown>)();
      recordResult("refusal-unlisted", "error", { rejected: false, reason: "unexpected_success" });
    } catch (err) {
      recordResult("refusal-unlisted", "rejected", {
        rejected: true,
        error: serializeError(err),
      });
    }
  };

  const runInvalidArgsRefusal = async (): Promise<void> => {
    const probes: Array<{ readonly name: string; readonly run: () => Promise<unknown> }> = [
      {
        name: "shell.titleBarSetBand(-1)",
        run: () => context.bridge.shell.titleBarSetBand({ height: -1 }),
      },
      {
        name: "shell.openExternal(file://)",
        run: () => context.bridge.shell.openExternal({ url: "file:///etc/passwd" }),
      },
      {
        name: "shell.setLocale(invalid)",
        run: () => context.bridge.shell.setLocale({ locale: "invalid locale!!!" }),
      },
      {
        name: "connections.add(empty)",
        run: () => context.bridge.connections.add({ accessLink: "" }),
      },
    ];
    const outcomes: Array<{ name: string; rejected: boolean; error?: Record<string, unknown> }> = [];
    for (const probe of probes) {
      try {
        await probe.run();
        outcomes.push({ name: probe.name, rejected: false });
      } catch (err) {
        outcomes.push({ name: probe.name, rejected: true, error: serializeError(err) });
      }
    }
    const allRejected = outcomes.every((o) => o.rejected);
    recordResult("refusal-invalid-args", allRejected ? "rejected" : "error", {
      allRejected,
      outcomes,
    });
  };

  const runRateLimitRefusal = async (): Promise<void> => {
    const maxAttempts = 260;
    for (let i = 1; i <= maxAttempts; i += 1) {
      try {
        await context.bridge.shell.setAppearance({
          scheme: theme,
          background: theme === "dark" ? "#121212" : "#f7f7f5",
          foreground: theme === "dark" ? "#e5e5e7" : "#161618",
        });
      } catch (err) {
        recordResult("refusal-rate-limit", "rejected", {
          rejected: true,
          afterCalls: i,
          isBridgeRejection: isBridgeRejection(err),
          error: serializeError(err),
        });
        return;
      }
    }
    recordResult("refusal-rate-limit", "error", {
      rejected: false,
      attempted: maxAttempts,
    });
  };

  const runClosedConnectionRefusal = async (): Promise<void> => {
    const target = connections.find((c) => c.status.get() === "closed") ?? activeConnection;
    if (!target) {
      recordResult("refusal-closed-conn", "error", { reason: "no_connection" });
      return;
    }
    let requestBlocked = false;
    let requestDetail: unknown = null;
    try {
      const resp = await target.request("/api/v1/contract");
      requestDetail = { ok: resp.ok, status: resp.status };
      requestBlocked = !resp.ok;
    } catch (err) {
      requestBlocked = true;
      requestDetail = serializeError(err);
    }

    let socketBlocked = false;
    let socketDetail: unknown = null;
    try {
      const opened = await target.socket("chat", {});
      opened.socket.close(1000, "unexpected_open");
      socketDetail = { opened: true, grant: opened.grant };
    } catch (err) {
      socketBlocked = true;
      socketDetail = serializeError(err);
    }

    const bothBlocked = requestBlocked && socketBlocked;
    recordResult("refusal-closed-conn", bothBlocked ? "rejected" : "error", {
      connectionId: target.id,
      connectionStatus: target.status.get(),
      requestBlocked,
      requestDetail,
      socketBlocked,
      socketDetail,
    });
  };

  // --- Connection Slot Actions ---
  const runConnectionRequest = async (): Promise<void> => {
    if (!activeConnection) {
      recordResult("conn-request", "error", { reason: "no_connection" });
      return;
    }
    try {
      const resp = await activeConnection.request(requestPathInput);
      const text = await resp.text();
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text.slice(0, 200);
      }
      recordResult("conn-request", resp.ok ? "ok" : "rejected", {
        connectionId: activeConnection.id,
        path: requestPathInput,
        httpStatus: resp.status,
        ok: resp.ok,
        body: parsed,
      });
    } catch (err) {
      recordResult("conn-request", "rejected", {
        connectionId: activeConnection.id,
        path: requestPathInput,
        error: serializeError(err),
      });
    }
  };

  const toggleEventStream = (): void => {
    if (streamRef.current) {
      streamRef.current.close();
      streamRef.current = null;
      setStreamActive(false);
      setStreamState("closed");
      recordResult("conn-events", "ok", { action: "closed", eventsReceived: streamEventCount });
      return;
    }
    if (!activeConnection) {
      recordResult("conn-events", "error", { reason: "no_connection" });
      return;
    }
    const stream = activeConnection.events("/api/v1/events");
    streamRef.current = stream;
    setStreamActive(true);
    setStreamState(stream.state.get());
    setStreamEventCount(0);
    stream.state.subscribe(() => {
      const next = stream.state.get();
      setStreamState(next);
      if (next === "closed") {
        setStreamActive(false);
        if (streamRef.current === stream) streamRef.current = null;
      }
    });
    stream.on("message", () => {
      setStreamEventCount((n) => n + 1);
    });
    recordResult("conn-events", "ok", {
      action: "opened",
      connectionId: activeConnection.id,
      state: stream.state.get(),
    });
  };

  const runOpenSocket = async (kind: "chat" | "terminal"): Promise<void> => {
    if (!activeConnection) {
      recordResult(`conn-socket-${kind}`, "error", { reason: "no_connection" });
      return;
    }
    if (socketRef.current) {
      socketRef.current.close(1000, "diagnostic_replace");
      socketRef.current = null;
      setSocketOpen(false);
    }
    const fields: Record<string, string> = kind === "terminal"
      ? { cli: "claude", role: "control" }
      : {};
    try {
      const opened = await activeConnection.socket(kind, fields);
      socketRef.current = opened.socket;
      setSocketOpen(true);
      opened.socket.onclose = (ev) => {
        setSocketOpen(false);
        if (socketRef.current === opened.socket) socketRef.current = null;
        recordResult(`conn-socket-${kind}-closed`, "ok", { code: ev.code, reason: ev.reason });
      };
      opened.socket.onmessage = (ev) => {
        const size = typeof ev.data === "string" ? ev.data.length : ev.data.byteLength;
        recordResult(`conn-socket-${kind}-message`, "ok", {
          type: typeof ev.data === "string" ? "text" : "binary",
          size,
        });
      };
      recordResult(`conn-socket-${kind}`, "ok", {
        connectionId: activeConnection.id,
        kind,
        grant: opened.grant,
        readyState: opened.socket.readyState,
      });
    } catch (err) {
      recordResult(`conn-socket-${kind}`, "rejected", {
        connectionId: activeConnection.id,
        kind,
        error: serializeError(err),
      });
    }
  };

  const closeActiveSocket = (): void => {
    if (!socketRef.current) return;
    socketRef.current.close(1000, "diagnostic_close");
    socketRef.current = null;
    setSocketOpen(false);
    recordResult("conn-socket-close", "ok", { closed: true });
  };

  const runAddServer = async (): Promise<void> => {
    if (!slots.connections.manage) return;
    try {
      const res = await slots.connections.manage.add(accessLinkInput);
      recordResult("conn-add", res.ok ? "ok" : "rejected", res as unknown as Record<string, unknown>);
    } catch (err) {
      recordResult("conn-add", isBridgeRejection(err) ? "rejected" : "error", serializeError(err));
    }
  };

  const runRenameServer = async (): Promise<void> => {
    if (!slots.connections.manage || !activeConnection) return;
    try {
      await slots.connections.manage.rename(activeConnection.id, renameInput);
      recordResult("conn-rename", "ok", { id: activeConnection.id, label: renameInput });
    } catch (err) {
      recordResult("conn-rename", isBridgeRejection(err) ? "rejected" : "error", serializeError(err));
    }
  };

  const runForgetServer = async (): Promise<void> => {
    if (!slots.connections.manage || !activeConnection) return;
    try {
      await slots.connections.manage.forget(activeConnection.id);
      recordResult("conn-forget", "ok", { id: activeConnection.id });
    } catch (err) {
      recordResult("conn-forget", isBridgeRejection(err) ? "rejected" : "error", serializeError(err));
    }
  };

  // --- Shell Slot Actions ---
  const runToggleLocale = (): void => {
    const next = locale === "en" ? "ko" : "en";
    setLocale(next);
    slots.shell.setLocale(next);
    recordResult("shell-set-locale", "ok", { locale: next });
  };

  const runToggleAppearance = (): void => {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    if (typeof document !== "undefined") {
      document.documentElement.dataset.theme = next;
    }
    slots.shell.setAppearance({
      scheme: next,
      background: next === "dark" ? "#121212" : "#f7f7f5",
      foreground: next === "dark" ? "#e5e5e7" : "#161618",
    });
    recordResult("shell-set-appearance", "ok", { scheme: next });
  };

  const runStorageRoundtrip = (): void => {
    const storage = slots.shell.storage;
    if (!storage) {
      recordResult("shell-storage-roundtrip", "error", { reason: "storage_null" });
      return;
    }
    const key = "fleet-console.diagnostic.probe";
    const expected = `probe-${Date.now()}`;
    storage.set(key, expected);
    const readBack = storage.get(key);
    storage.set(key, null);
    const afterDelete = storage.get(key);
    const ok = readBack === expected && afterDelete === null;
    recordResult("shell-storage-roundtrip", ok ? "ok" : "error", {
      ok,
      readBackMatches: readBack === expected,
      deletedCleanly: afterDelete === null,
    });
  };

  const runStoragePersist = (): void => {
    const storage = slots.shell.storage;
    if (!storage) {
      recordResult("shell-storage-persist", "error", { reason: "storage_null" });
      return;
    }
    const key = "fleet-console.diagnostic.persisted";
    const value = `persisted-${Date.now()}`;
    storage.set(key, value);
    const readBack = storage.get(key);
    recordResult("shell-storage-persist", readBack === value ? "ok" : "error", {
      key,
      value,
      readBackMatches: readBack === value,
    });
  };

  const runStorageQuotaTest = (): void => {
    const storage = slots.shell.storage;
    if (!storage) {
      recordResult("shell-storage-quota", "error", { reason: "storage_null" });
      return;
    }
    const oversized = "x".repeat(context.bridge.bootstrap.storage.maxBytes + 64);
    try {
      storage.set("fleet-console.diagnostic.oversized", oversized);
      recordResult("shell-storage-quota", "error", { threw: false });
    } catch (err) {
      recordResult("shell-storage-quota", "rejected", {
        threw: true,
        error: serializeError(err),
      });
    }
  };

  const runManagedAction = async (action: "start" | "restart" | "stop"): Promise<void> => {
    const target = managedTargets[0] ?? activeConnection?.id ?? "home";
    if (!slots.shell.managed) return;
    try {
      const res = await slots.shell.managed.run(target, action);
      recordResult(`shell-managed-${action}`, res.ok ? "ok" : "rejected", {
        target,
        action,
        ...res,
      });
    } catch (err) {
      recordResult(`shell-managed-${action}`, "rejected", serializeError(err));
    }
  };

  // --- Popup Slot Actions ---
  const togglePopupHold = (): void => {
    if (holdReleaseRef.current) {
      holdReleaseRef.current();
      holdReleaseRef.current = null;
      setHoldingPopup(false);
      recordResult("popups-hold", "ok", { holding: false });
    } else {
      holdReleaseRef.current = slots.popups.hold();
      setHoldingPopup(true);
      recordResult("popups-hold", "ok", { holding: true });
    }
  };

  const togglePopupShow = (): void => {
    if (showReleaseRef.current) {
      showReleaseRef.current();
      showReleaseRef.current = null;
      setShowingPopup(false);
      recordResult("popups-show", "ok", { showing: false });
    } else {
      showReleaseRef.current = slots.popups.show();
      setShowingPopup(true);
      recordResult("popups-show", "ok", { showing: true });
    }
  };

  const closeAdaptivePopup = (): void => {
    if (adaptiveReleaseRef.current) {
      adaptiveReleaseRef.current();
      adaptiveReleaseRef.current = null;
    }
    setAdaptivePlacement(null);
    recordResult("popups-adaptive", "ok", { open: false, placement: null });
  };

  const toggleAdaptivePopup = (): void => {
    if (adaptivePlacement !== null) {
      closeAdaptivePopup();
      return;
    }
    const vw = typeof window !== "undefined" && window.innerWidth > 0 ? window.innerWidth : 1000;
    const vh = typeof window !== "undefined" && window.innerHeight > 0 ? window.innerHeight : 760;
    const pageBox = pageAttached && pageHostRef.current ? pageHostRef.current.getBoundingClientRect() : null;
    const consoleWidth = pageBox && pageBox.width > 0 ? Math.max(0, vw - pageBox.width) : vw;
    const consoleAreaRect = { x: 0, y: 0, width: consoleWidth, height: vh };
    const placement = decideScreenPopupLayerPlacement({
      preferredSize: { width: 520, height: 260 },
      consoleAreaRect,
      marginPx: 16,
    });
    if (placement === "popup-layer") {
      adaptiveReleaseRef.current = slots.popups.hold();
    }
    setAdaptivePlacement(placement);
    recordResult("popups-adaptive", "ok", { open: true, placement, consoleAreaRect });
  };

  // --- Pages Slot Actions ---
  const togglePageAttach = (): void => {
    if (!slots.pages || !pageHostRef.current) return;
    if (pageDetachRef.current) {
      pageDetachRef.current();
      pageDetachRef.current = null;
      setPageAttached(false);
      recordResult("pages-attach", "ok", { attached: false });
    } else {
      pageDetachRef.current = slots.pages.attach(activeSurface, pageHostRef.current);
      setPageAttached(true);
      recordResult("pages-attach", "ok", {
        attached: true,
        surface: activeSurface,
      });
    }
  };

  // --- Fonts & Updates Actions ---
  const runListDeviceFonts = async (): Promise<void> => {
    const list = await slots.fonts.listDeviceFonts();
    recordResult("fonts-list-device", list !== null ? "ok" : "rejected", {
      available: list !== null,
      count: list?.length ?? 0,
      sample: list ? list.slice(0, 5).map((f) => f.family) : [],
    });
  };

  const runFontNonLeakCheck = async (): Promise<void> => {
    const list = await slots.fonts.listDeviceFonts();
    const families = (list ?? []).map((f) => f.family).filter((name) => name.length >= 4);
    const leakedInOutbound: Array<{ readonly source: string; readonly matchedCount: number }> = [];

    const checkPayload = (source: string, payload: unknown): void => {
      if (families.length < 2) return;
      let serialized = "";
      try {
        serialized = typeof payload === "string" ? payload : JSON.stringify(payload);
      } catch {
        return;
      }
      if (!serialized) return;
      let matched = 0;
      for (const family of families) {
        if (serialized.includes(family)) matched += 1;
        if (matched >= 2) break;
      }
      if (matched >= 2) {
        leakedInOutbound.push({ source, matchedCount: matched });
      }
    };

    if (context.fake) {
      for (const call of context.fake.calls) {
        checkPayload(`bridge.${call.action}`, call.args);
      }
      for (const frame of context.fake.sentSocketFrames) {
        if (typeof frame.data === "string") {
          checkPayload(`socket.${frame.socketId}`, frame.data);
        }
      }
      for (const [k, v] of context.fake.storageMap.entries()) {
        checkPayload(`storage.${k}`, v);
      }
    }

    const passed = leakedInOutbound.length === 0;
    recordResult("check-font-non-leak", passed ? "ok" : "error", {
      passed,
      deviceFontCount: list?.length ?? 0,
      checkedOutboundCalls: context.fake?.calls.length ?? 0,
      checkedSocketFrames: context.fake?.sentSocketFrames.length ?? 0,
      leakedInOutbound,
    });
  };

  const runUpdateAction = async (kind: "check" | "download" | "install"): Promise<void> => {
    if (!slots.updates) {
      recordResult(`updates-${kind}`, "rejected", { enabled: false });
      return;
    }
    try {
      if (kind === "check") await slots.updates.check();
      else if (kind === "download") await slots.updates.download?.();
      else await slots.updates.install();
      recordResult(`updates-${kind}`, "ok", { state: slots.updates.state.get() });
    } catch (err) {
      recordResult(`updates-${kind}`, "rejected", serializeError(err));
    }
  };

  const hostClassName = [
    "diag-pages-host",
    pageExpanded ? "is-expanded" : "",
    pageShifted ? "is-shifted" : "",
  ].filter(Boolean).join(" ");

  return (
    <div
      className="diag-root"
      data-fleet-diagnostic="ready"
      data-bridge-mode={context.mode}
      data-preload-domains={preloadDomains.join(",")}
      data-unavailable-domains={unavailableDomains.join(",")}
      data-missing-methods={missingMethods.join(",")}
      data-bridge-domain-sources={JSON.stringify(domainSources)}
      data-ready-signaled={String(readySignaled)}
      data-app-version={slots.shell.appVersion ?? ""}
      data-layout={slots.shell.layout}
      data-route-base={DESKTOP_ROUTE_BASE}
      data-pathname={typeof window !== "undefined" ? window.location.pathname : ""}
      data-connection-count={String(connections.length)}
      data-home-connection-id={homeConnection?.id ?? ""}
      data-home-status={homeStatus}
      data-last-action={lastResult.action}
      data-last-status={lastResult.status}
      data-last-output={JSON.stringify(lastResult.output)}
    >
      <header className="diag-header">
        <h1 className="diag-title">Fleet Desktop Screen Diagnostic</h1>
        <div className="diag-badges">
          <span className="diag-badge" data-testid="badge-mode">mode:{context.mode}</span>
          {isPreviewFake ? (
            <span className="diag-badge is-rejected" data-testid="badge-fake-count">
              fake-preview
            </span>
          ) : (
            <>
              <span className="diag-badge is-ok" data-testid="badge-preload-count">
                real:{preloadDomains.length}
              </span>
              {(missingMethods.length > 0 || missingTopics.length > 0) && (
                <span className="diag-badge is-rejected" data-testid="badge-missing-count">
                  missing:{missingMethods.length + missingTopics.length}
                </span>
              )}
            </>
          )}
          <span className="diag-badge" data-testid="badge-version">v{slots.shell.appVersion ?? "null"}</span>
          <span className="diag-badge" data-testid="badge-layout">layout:{slots.shell.layout}</span>
          <span className="diag-badge" data-testid="badge-theme">theme:{theme}</span>
          <span className="diag-badge" data-testid="badge-ready">ready:{String(readySignaled)}</span>
          <span className={`diag-badge is-${lastResult.status}`} data-testid="badge-last-result">
            {lastResult.action}:{lastResult.status}
          </span>
        </div>
      </header>

      <section className="diag-card" data-testid="section-bridge-domains">
        <h2>{isPreviewFake ? "Bridge Domains (Preview Memory Fake)" : "Bridge Domains (Real Preload)"}</h2>
        <div className="diag-badges" data-testid="bridge-domain-sources">
          {(Object.entries(domainSources) as Array<[BridgeDomainKey, string]>).map(([domain, source]) => (
            <span
              key={domain}
              className={`diag-badge ${source === "preload" ? "is-ok" : source === "unavailable" ? "" : "is-rejected"}`}
              data-testid={`domain-source-${domain}`}
              data-source={source}
            >
              {domain}:{source}
            </span>
          ))}
        </div>
        {isPreviewFake ? (
          <pre className="diag-pre" data-testid="bridge-domain-details-json">
            {JSON.stringify(
              {
                previewFakeMethods: PRELOAD_BRIDGE_METHODS,
                previewFakeTopics: PRELOAD_ON_TOPIC_MAPPINGS.map((m) => m.preloadMethod),
              },
              null,
              2,
            )}
          </pre>
        ) : (missingMethods.length > 0 || missingTopics.length > 0) && (
          <pre className="diag-pre" data-testid="bridge-domain-details-json">
            {JSON.stringify(
              {
                preloadDomains,
                unavailableDomains,
                missingMethods,
                missingTopics,
                onPreloadTopics,
              },
              null,
              2,
            )}
          </pre>
        )}
      </section>

      <div className="diag-grid">
        <section className="diag-card" data-testid="section-security">
          <h2>Security &amp; Bridge Refusal Checks</h2>
          <div className="diag-row">
            <button type="button" className="diag-btn" data-testid="btn-check-credentials" onClick={runCredentialCheck}>
              Check Credentials / Addresses
            </button>
            <button type="button" className="diag-btn" data-testid="btn-check-preload" onClick={runPreloadSurfaceCheck}>
              Check Preload Surface
            </button>
            <button type="button" className="diag-btn" data-testid="btn-check-deep-route" onClick={runDeepRouteAssetCheck}>
              Check Deep-Route Assets
            </button>
          </div>
          <div className="diag-row">
            <button type="button" className="diag-btn" data-testid="btn-refusal-unlisted" onClick={() => void runUnlistedActionRefusal()}>
              Refusal: Unlisted Action
            </button>
            <button type="button" className="diag-btn" data-testid="btn-refusal-invalid-args" onClick={() => void runInvalidArgsRefusal()}>
              Refusal: Invalid Args
            </button>
            <button type="button" className="diag-btn" data-testid="btn-refusal-rate-limit" onClick={() => void runRateLimitRefusal()}>
              Refusal: Rate Limit
            </button>
            <button type="button" className="diag-btn" data-testid="btn-refusal-closed-conn" onClick={() => void runClosedConnectionRefusal()}>
              Refusal: Closed / Blocked Conn
            </button>
          </div>
          <pre className="diag-pre" data-testid="last-result-json">
            {JSON.stringify(lastResult, null, 2)}
          </pre>
        </section>

        <section className="diag-card" data-testid="section-connections">
          <h2>Connections Slot ({connections.length})</h2>
          <div className="diag-results-list">
            {connections.map((conn) => (
              <ConnectionSnapshotRow
                key={conn.id}
                connection={conn}
                selected={activeConnection?.id === conn.id}
                onSelect={setSelectedConnId}
              />
            ))}
          </div>
          <div className="diag-row">
            <input
              type="text"
              className="diag-input"
              aria-label="Contract path"
              data-testid="input-request-path"
              value={requestPathInput}
              onChange={(e) => setRequestPathInput(e.target.value)}
            />
            <button type="button" className="diag-btn" data-testid="btn-conn-request" onClick={() => void runConnectionRequest()}>
              request()
            </button>
            <button type="button" className="diag-btn" data-testid="btn-conn-events" onClick={toggleEventStream}>
              {streamActive ? `Close events (${streamState}, ${streamEventCount})` : "Open events()"}
            </button>
          </div>
          <div className="diag-row">
            <button type="button" className="diag-btn" data-testid="btn-conn-socket-chat" onClick={() => void runOpenSocket("chat")}>
              socket(chat)
            </button>
            <button type="button" className="diag-btn" data-testid="btn-conn-socket-terminal" onClick={() => void runOpenSocket("terminal")}>
              socket(terminal)
            </button>
            <button type="button" className="diag-btn" data-testid="btn-conn-socket-close" disabled={!socketOpen} onClick={closeActiveSocket}>
              Close Socket
            </button>
            <button
              type="button"
              className="diag-btn"
              data-testid="btn-conn-reopen"
              onClick={() => {
                activeConnection?.reopen();
                recordResult("conn-reopen", "ok", { id: activeConnection?.id ?? null });
              }}
            >
              reopen()
            </button>
          </div>
          <div className="diag-row">
            <input
              type="text"
              className="diag-input"
              aria-label="Access link"
              data-testid="input-access-link"
              value={accessLinkInput}
              onChange={(e) => setAccessLinkInput(e.target.value)}
            />
            <button type="button" className="diag-btn" data-testid="btn-conn-add" onClick={() => void runAddServer()}>
              manage.add()
            </button>
          </div>
          <div className="diag-row">
            <input
              type="text"
              className="diag-input"
              aria-label="Server label"
              data-testid="input-rename-label"
              value={renameInput}
              onChange={(e) => setRenameInput(e.target.value)}
            />
            <button type="button" className="diag-btn" data-testid="btn-conn-rename" onClick={() => void runRenameServer()}>
              manage.rename()
            </button>
            <button type="button" className="diag-btn" data-testid="btn-conn-forget" onClick={() => void runForgetServer()}>
              manage.forget()
            </button>
          </div>
        </section>

        <section className="diag-card" data-testid="section-shell">
          <h2>Shell Slot</h2>
          <pre className="diag-pre" data-testid="shell-state-json">
            {JSON.stringify(
              {
                appVersion: slots.shell.appVersion,
                layout: slots.shell.layout,
                routeBase: DESKTOP_ROUTE_BASE,
                pathname: typeof window !== "undefined" ? window.location.pathname : "",
                insets,
                window: windowState,
                cutouts,
                managedTargets,
              },
              null,
              2,
            )}
          </pre>
          <div className="diag-row">
            <button
              type="button"
              className="diag-btn"
              data-testid="btn-shell-ready"
              onClick={() => {
                slots.shell.signalReady?.();
                setReadySignaled(true);
                recordResult("shell-signal-ready", "ok", { signaled: true });
              }}
            >
              signalReady()
            </button>
            <button type="button" className="diag-btn" data-testid="btn-shell-locale" onClick={runToggleLocale}>
              setLocale ({locale})
            </button>
            <button type="button" className="diag-btn" data-testid="btn-shell-appearance" onClick={runToggleAppearance}>
              setAppearance ({theme})
            </button>
            <button type="button" className="diag-btn" data-testid="btn-shell-storage" onClick={runStorageRoundtrip}>
              storage roundtrip
            </button>
            <button type="button" className="diag-btn" data-testid="btn-shell-storage-persist" onClick={runStoragePersist}>
              storage persist
            </button>
            <button type="button" className="diag-btn" data-testid="btn-shell-storage-quota" onClick={runStorageQuotaTest}>
              storage quota error
            </button>
          </div>
          <div className="diag-row">
            <button
              type="button"
              className="diag-btn"
              data-testid="btn-shell-open-external"
              onClick={() => {
                slots.shell.openExternal("https://example.com");
                recordResult("shell-open-external", "ok", { url: "https://example.com" });
              }}
            >
              openExternal()
            </button>
            <button
              type="button"
              className="diag-btn"
              data-testid="btn-window-minimize"
              onClick={() => {
                slots.shell.window?.minimize();
                recordResult("shell-window-minimize", "ok", { called: true });
              }}
            >
              minimize()
            </button>
            <button
              type="button"
              className="diag-btn"
              data-testid="btn-window-maximize"
              onClick={() => {
                slots.shell.window?.toggleMaximize();
                recordResult("shell-window-maximize", "ok", { called: true });
              }}
            >
              toggleMaximize()
            </button>
            <button
              type="button"
              className="diag-btn"
              data-testid="btn-titlebar-band"
              onClick={() => {
                const nextBand = cutouts?.bandHeight === 44 ? 52 : 44;
                slots.shell.window?.titleBar?.setBand(nextBand);
                recordResult("shell-titlebar-band", "ok", { height: nextBand });
              }}
            >
              titleBar.setBand()
            </button>
          </div>
          <div className="diag-row">
            <button type="button" className="diag-btn" data-testid="btn-managed-restart" onClick={() => void runManagedAction("restart")}>
              managed.run(restart)
            </button>
            <button
              type="button"
              className="diag-btn"
              data-testid="btn-managed-permission"
              onClick={async () => {
                const target = managedTargets[0] ?? "home";
                await slots.shell.managed?.requestPermission?.(target, "screen-recording");
                recordResult("shell-managed-permission", "ok", { target, kind: "screen-recording" });
              }}
            >
              managed.requestPermission()
            </button>
            <button
              type="button"
              className="diag-btn"
              data-testid="btn-managed-open-details"
              disabled={!managedTargets.some((id) => id !== "home")}
              onClick={() => {
                const target = managedTargets.find((id) => id !== "home");
                if (!target) return;
                slots.shell.managed?.openDetails?.(target);
                recordResult("shell-managed-open-details", "ok", { target });
              }}
            >
              managed.openDetails()
            </button>
            {slots.shell.managed?.openAddManaged ? (
              <button
                type="button"
                className="diag-btn"
                data-testid="btn-managed-open-add"
                onClick={() => {
                  slots.shell.managed?.openAddManaged?.();
                  recordResult("shell-managed-open-add", "ok", { opened: true });
                }}
              >
                managed.openAddManaged()
              </button>
            ) : null}
          </div>
        </section>

        <section className="diag-card" data-testid="section-popups">
          <h2>Popups Slot</h2>
          <div className="diag-row">
            <span className="diag-badge" data-testid="popup-root-status">root:{popupRoot ? "mounted" : "null"}</span>
            <span className="diag-badge">hold:{String(holdingPopup)}</span>
            <span className="diag-badge">show:{String(showingPopup)}</span>
          </div>
          <div className="diag-row">
            <button type="button" className="diag-btn" data-testid="btn-popups-hold" onClick={togglePopupHold}>
              {holdingPopup ? "Release hold()" : "popups.hold()"}
            </button>
            <button type="button" className="diag-btn" data-testid="btn-popups-show" onClick={togglePopupShow}>
              {showingPopup ? "Release show()" : "popups.show()"}
            </button>
            <button type="button" className="diag-btn" data-testid="btn-popups-adaptive" onClick={toggleAdaptivePopup}>
              {adaptivePlacement ? `Close Adaptive (${adaptivePlacement})` : "Adaptive Screen Popup (520px)"}
            </button>
          </div>
        </section>

        <section className="diag-card" data-testid="section-pages">
          <h2>Pages Slot</h2>
          <div className="diag-row">
            <span className="diag-badge" data-testid="pages-presentation">presentation:{pagePresentation}</span>
            <span className="diag-badge" data-testid="pages-viewport">
              viewport:{pageViewport ? `${pageViewport.width}x${pageViewport.height}` : "null"}
            </span>
            <span className="diag-badge">hostReq:{lastHostRequest}</span>
            <span className="diag-badge">attach:{lastAttachment}</span>
          </div>
          <div className="diag-row">
            <button type="button" className="diag-btn" data-testid="btn-pages-attach" onClick={togglePageAttach}>
              {pageAttached ? "Detach surface" : "pages.attach()"}
            </button>
            <button
              type="button"
              className="diag-btn"
              data-testid="btn-pages-resize"
              onClick={() => {
                setPageExpanded((v) => !v);
                recordResult("pages-resize-host", "ok", { expanded: !pageExpanded });
              }}
            >
              Toggle Host Size
            </button>
            <button
              type="button"
              className="diag-btn"
              data-testid="btn-pages-shift"
              onClick={() => {
                setPageShifted((v) => !v);
                recordResult("pages-shift-host", "ok", { shifted: !pageShifted });
              }}
            >
              Toggle Host Position
            </button>
            <button
              type="button"
              className="diag-btn"
              data-testid="btn-pages-select-space"
              onClick={() => {
                slots.pages?.selectSpace(activeSurface, "space-diag-1");
                recordResult("pages-select-space", "ok", { surface: activeSurface, spaceId: "space-diag-1" });
              }}
            >
              selectSpace()
            </button>
            <button
              type="button"
              className="diag-btn"
              data-testid="btn-pages-shortcuts"
              onClick={() => {
                slots.pages?.setForwardedShortcuts(["Mod+K", "Mod+B"]);
                recordResult("pages-shortcuts", "ok", { chords: ["Mod+K", "Mod+B"] });
              }}
            >
              setForwardedShortcuts()
            </button>
          </div>
          <div ref={pageHostRef} className={hostClassName} data-testid="pages-host" />
        </section>

        <section className="diag-card" data-testid="section-fonts-updates">
          <h2>Fonts &amp; Updates Slots</h2>
          <pre className="diag-pre" data-testid="fonts-updates-json">
            {JSON.stringify(
              {
                bundledFonts: slots.fonts.bundled,
                fontScale,
                updatesEnabled: slots.updates !== null,
                updateState,
              },
              null,
              2,
            )}
          </pre>
          <div className="diag-row">
            <button type="button" className="diag-btn" data-testid="btn-fonts-list" onClick={() => void runListDeviceFonts()}>
              fonts.listDeviceFonts()
            </button>
            <button type="button" className="diag-btn" data-testid="btn-check-font-non-leak" onClick={() => void runFontNonLeakCheck()}>
              Check Font Non-Leak
            </button>
            <button type="button" className="diag-btn" data-testid="btn-updates-check" onClick={() => void runUpdateAction("check")}>
              updates.check()
            </button>
            <button type="button" className="diag-btn" data-testid="btn-updates-download" onClick={() => void runUpdateAction("download")}>
              updates.download()
            </button>
            <button type="button" className="diag-btn" data-testid="btn-updates-install" onClick={() => void runUpdateAction("install")}>
              updates.install()
            </button>
          </div>
        </section>
      </div>

      <section className="diag-card" data-testid="section-results-ledger">
        <h2>Recorded Results Ledger</h2>
        <div className="diag-results-list">
          {Object.values(results).map((entry) => (
            <div
              key={entry.action}
              className="diag-result-item"
              data-result-for={entry.action}
              data-status={entry.status}
              data-output={JSON.stringify(entry.output)}
            >
              <strong>{entry.action}</strong> [{entry.status}]: {JSON.stringify(entry.output)}
            </div>
          ))}
        </div>
      </section>

      {popupRoot && holdingPopup
        ? createPortal(
          <div className="diag-popup-card" data-testid="popup-portal-hold">
            <strong>Diagnostic Hold Popup</strong>
            <div className="diag-row">
              <button type="button" className="diag-btn" onClick={togglePopupHold}>
                Close Hold Popup
              </button>
            </div>
          </div>,
          popupRoot,
        )
        : null}

      {popupRoot && showingPopup
        ? createPortal(
          <div className="diag-popup-toast" data-testid="popup-portal-show">
            Diagnostic Non-Interactive Show Toast
          </div>,
          popupRoot,
        )
        : null}

      {adaptivePlacement === "popup-layer" && popupRoot
        ? createPortal(
          <div
            style={{
              position: "fixed",
              inset: 0,
              display: "grid",
              placeItems: "center",
              background: "rgb(0 0 0 / 35%)",
              pointerEvents: "auto",
              zIndex: 900,
            }}
            data-testid="popup-portal-adaptive-backdrop"
            data-placement="popup-layer"
            onPointerDown={(event) => {
              if (event.target === event.currentTarget) {
                event.preventDefault();
                closeAdaptivePopup();
              }
            }}
          >
            <div
              className="diag-popup-card"
              role="dialog"
              aria-modal="true"
              data-testid="popup-portal-adaptive"
              data-placement="popup-layer"
              style={{ width: "520px", maxWidth: "calc(100vw - 32px)", pointerEvents: "auto" }}
            >
              <strong>Adaptive Screen Popup (Escalated to Popup Layer)</strong>
              <p>Opened when Console area could not fit 520px; floating over the native browser page view.</p>
              <div className="diag-row">
                <button type="button" className="diag-btn" onClick={closeAdaptivePopup}>
                  Close Adaptive Popup
                </button>
              </div>
            </div>
          </div>,
          popupRoot,
        )
        : adaptivePlacement === "inline"
          ? (
            <div
              className="diag-popup-card"
              role="dialog"
              data-testid="popup-portal-adaptive"
              data-placement="inline"
              style={{ width: "520px" }}
            >
              <strong>Adaptive Screen Popup (Inline in Console Area)</strong>
              <div className="diag-row">
                <button type="button" className="diag-btn" onClick={closeAdaptivePopup}>
                  Close Adaptive Popup
                </button>
              </div>
            </div>
          )
          : null}
    </div>
  );
}

/**
 * Produces a `MountScreen`-compatible function for the diagnostic view.
 * Once `@fleet-console/screen`'s `mountScreen` lands, `screen/main.tsx` swaps
 * out this single call with `mountScreen` directly.
 */
export function createDiagnosticMountScreen(context: DiagnosticRuntimeContext): MountScreen {
  return (root: HTMLElement, slots: ScreenSlots): ScreenHandle => {
    const reactRoot = createRoot(root);
    reactRoot.render(<DiagnosticApp slots={slots} context={context} />);
    return {
      unmount() {
        reactRoot.unmount();
      },
    };
  };
}
