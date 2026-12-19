import { useSyncExternalStore } from "react";
import {
  ADMIRAL_API_PATHS,
  ADMIRAL_CHANNEL,
  ADMIRAL_DEFAULT_COORDINATES,
  EMPTY_ADMIRAL_RUN_TOTALS,
  type AdmiralActivityItem,
  type AdmiralCoordinates,
  type AdmiralDelegation,
  type AdmiralEvent,
  type AdmiralLiveEvent,
  type AdmiralStateView,
  type AdmiralTranscriptEntry,
  type AdmiralTranscriptPage,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { ClientApiCapability } from "@fleet-console/protocol/foundation/infra/src/http/client-ports";
import type { ClientConsoleEventsCapability } from "../../workspace/shared/navigation-ports.js";
import type { ClientModelsCapability } from "../../models/shared/model-ports.js";
import type { ClientConversationCapability } from "../../workspace/shared/conversation-surfaces.js";
import { getGlobalSettingsStoreState, subscribe as subscribeGlobalSettings } from "../../settings/client/global-settings-store.js";
import { openConversationSurface } from "../../workspace/client/conversation/conversation-surface-store.js";
import { registerConnectionSwitchReset } from "../../../core/client/src/runtime/store-classification.js";

export const ADMIRAL_SURFACE_ID = "admiral" as const;

export type AdmiralRailView =
  | { readonly kind: "overview" }
  | { readonly kind: "detail"; readonly delegationId: string };

export interface AdmiralSteerQuote {
  readonly label: string;
  readonly commodoreId?: string;
  readonly commodoreAlias?: string;
  readonly objectiveId?: string;
  readonly delegationId?: string;
}

export interface AdmiralLiveStream {
  readonly text: string;
  readonly thinking: string;
  readonly activeTool: string | null;
}

export interface AdmiralClientSnapshot {
  readonly installed: boolean;
  readonly state: AdmiralStateView | null;
  readonly loaded: boolean;
  readonly loading: boolean;
  readonly transcript: readonly AdmiralTranscriptEntry[];
  readonly transcriptLoaded: boolean;
  readonly hasMoreTranscript: boolean;
  readonly loadingOlder: boolean;
  readonly live: AdmiralLiveStream;
  readonly sending: boolean;
  readonly error: string | null;
  readonly railOpen: boolean;
  readonly railView: AdmiralRailView;
  readonly steerQuote: AdmiralSteerQuote | null;
  readonly focusComposerNonce: number;
  readonly pendingDraft: { readonly text: string; readonly nonce: number } | null;
}

const EMPTY_LIVE: AdmiralLiveStream = Object.freeze({
  text: "",
  thinking: "",
  activeTool: null,
});

const INITIAL_SNAPSHOT: AdmiralClientSnapshot = Object.freeze({
  installed: false,
  state: null,
  loaded: false,
  loading: false,
  transcript: [],
  transcriptLoaded: false,
  hasMoreTranscript: false,
  loadingOlder: false,
  live: EMPTY_LIVE,
  sending: false,
  error: null,
  railOpen: true,
  railView: { kind: "overview" } as AdmiralRailView,
  steerQuote: null,
  focusComposerNonce: 0,
  pendingDraft: null,
});

interface AdmiralRuntimeDeps {
  readonly api: ClientApiCapability;
  readonly consoleEvents: ClientConsoleEventsCapability;
  readonly models: ClientModelsCapability;
  readonly conversation?: ClientConversationCapability;
}

let deps: AdmiralRuntimeDeps | null = null;
let snapshot: AdmiralClientSnapshot = INITIAL_SNAPSHOT;
const listeners = new Set<() => void>();
let autoSettleTimer: ReturnType<typeof setTimeout> | null = null;

function emit(): void {
  for (const listener of [...listeners]) listener();
}

function update(patch: Partial<AdmiralClientSnapshot>): void {
  snapshot = { ...snapshot, ...patch };
  emit();
}

function clearAutoSettle(): void {
  if (autoSettleTimer !== null) {
    clearTimeout(autoSettleTimer);
    autoSettleTimer = null;
  }
}

function scheduleAutoSettleIfComplete(state: AdmiralStateView | null): void {
  clearAutoSettle();
  if (state?.star.state !== "complete") return;
  autoSettleTimer = setTimeout(() => {
    autoSettleTimer = null;
    if (snapshot.state?.star.state === "complete") {
      void acknowledgeAdmiral();
    }
  }, 6500);
}

export function isAdmiralExperimentEnabled(): boolean {
  return getGlobalSettingsStoreState().state?.experiments.admiral === true;
}

export function useAdmiralExperimentEnabled(): boolean {
  return useSyncExternalStore(
    subscribeGlobalSettings,
    isAdmiralExperimentEnabled,
    () => false,
  );
}

export function getAdmiralModelsCapability(): ClientModelsCapability | null {
  return deps?.models ?? null;
}

export function readAdmiralSnapshot(): AdmiralClientSnapshot {
  return snapshot;
}

export function subscribeAdmiral(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useAdmiralSnapshot(): AdmiralClientSnapshot {
  return useSyncExternalStore(subscribeAdmiral, readAdmiralSnapshot, () => INITIAL_SNAPSHOT);
}

function normalizeAdmiralApiPath(path: string): string {
  return path.startsWith("/api/v1/") ? path.slice("/api/v1".length) : path;
}

async function postAdmiralJson<T>(path: string, body: Record<string, unknown> = {}): Promise<T> {
  if (!deps) throw new Error("admiral_not_installed");
  let res: Response;
  try {
    res = await deps.api.fetch(normalizeAdmiralApiPath(path), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (err) {
    const apiBody = (err as { body?: { error?: unknown } } | null)?.body;
    if (typeof apiBody?.error === "string" && apiBody.error) {
      throw new Error(apiBody.error);
    }
    throw err;
  }
  if (!res.ok) {
    let code = `http_${res.status}`;
    try {
      const data = await res.json() as { error?: string };
      if (typeof data?.error === "string" && data.error) code = data.error;
    } catch {
      // ignore non-json error bodies
    }
    throw new Error(code);
  }
  return await res.json() as T;
}

function upsertDelegation(
  list: readonly AdmiralDelegation[],
  item: AdmiralDelegation,
): readonly AdmiralDelegation[] {
  const index = list.findIndex((entry) => entry.id === item.id);
  if (index === -1) return [item, ...list];
  const next = list.slice();
  next[index] = item;
  return next;
}

function prependActivity(
  list: readonly AdmiralActivityItem[],
  item: AdmiralActivityItem,
): readonly AdmiralActivityItem[] {
  if (list.some((entry) => entry.id === item.id)) return list;
  return [item, ...list].slice(0, 200);
}

function appendTranscript(
  list: readonly AdmiralTranscriptEntry[],
  entry: AdmiralTranscriptEntry,
): readonly AdmiralTranscriptEntry[] {
  if (entry.kind === "clear") return [];
  if (list.some((existing) => existing.seq === entry.seq)) return list;
  return [...list, entry];
}

function applyLiveEvent(live: AdmiralLiveStream, event: AdmiralLiveEvent): AdmiralLiveStream {
  switch (event.kind) {
    case "text-delta":
      return { ...live, text: live.text + event.text };
    case "thinking-delta":
      return { ...live, thinking: live.thinking + event.text };
    case "tool-start":
      return { ...live, activeTool: event.name };
    case "tool-end":
      return { ...live, activeTool: live.activeTool === event.name ? null : live.activeTool };
  }
}

function handleAdmiralEvent(raw: unknown): void {
  if (!raw || typeof raw !== "object") return;
  const event = raw as AdmiralEvent;
  switch (event.op) {
    case "state":
      update({ state: event.state, loaded: true, error: null });
      scheduleAutoSettleIfComplete(event.state);
      break;
    case "transcript": {
      const nextTranscript = appendTranscript(snapshot.transcript, event.entry);
      const resetLive = event.entry.kind === "text" || event.entry.kind === "result" || event.entry.kind === "clear";
      update({
        transcript: nextTranscript,
        ...(resetLive ? { live: EMPTY_LIVE } : {}),
      });
      break;
    }
    case "live":
      update({ live: applyLiveEvent(snapshot.live, event.event) });
      break;
    case "run": {
      const current = snapshot.state;
      const nextState: AdmiralStateView = current
        ? { ...current, run: event.run, star: event.star, updatedAt: Date.now() }
        : {
            enabled: true,
            singleChannel: true,
            language: "ko",
            coordinates: null,
            defaults: ADMIRAL_DEFAULT_COORDINATES,
            star: event.star,
            run: event.run,
            routines: [],
            delegations: [],
            activity: [],
            commodores: [],
            clearedThrough: 0,
            updatedAt: Date.now(),
          };
      update({
        state: nextState,
        ...(event.run.phase !== "turn" ? { live: EMPTY_LIVE } : {}),
      });
      scheduleAutoSettleIfComplete(nextState);
      break;
    }
    case "delegation": {
      if (!snapshot.state) break;
      const nextState: AdmiralStateView = {
        ...snapshot.state,
        delegations: upsertDelegation(snapshot.state.delegations, event.delegation),
        star: event.star,
        updatedAt: Date.now(),
      };
      update({ state: nextState });
      scheduleAutoSettleIfComplete(nextState);
      break;
    }
    case "activity": {
      if (!snapshot.state) break;
      const nextState: AdmiralStateView = {
        ...snapshot.state,
        activity: prependActivity(snapshot.state.activity, event.item),
        star: event.star,
        updatedAt: Date.now(),
      };
      update({ state: nextState });
      scheduleAutoSettleIfComplete(nextState);
      break;
    }
    case "cleared": {
      const nextState = snapshot.state
        ? { ...snapshot.state, clearedThrough: event.clearedThrough, star: event.star, updatedAt: Date.now() }
        : null;
      update({
        state: nextState,
        transcript: [],
        hasMoreTranscript: false,
        live: EMPTY_LIVE,
      });
      clearAutoSettle();
      break;
    }
  }
}

export function installAdmiralState(nextDeps: AdmiralRuntimeDeps): () => void {
  deps = nextDeps;
  update({ installed: true });
  const offEvents = nextDeps.consoleEvents.subscribe(ADMIRAL_CHANNEL, handleAdmiralEvent);
  const offReconnect = nextDeps.consoleEvents.onReconnect?.(() => {
    if (isAdmiralExperimentEnabled()) {
      void loadAdmiralState();
      void loadAdmiralTranscript();
    }
  });
  const offSettings = subscribeGlobalSettings(() => {
    if (isAdmiralExperimentEnabled()) {
      if (!snapshot.loaded && !snapshot.loading) {
        void loadAdmiralState();
      }
      if (!snapshot.transcriptLoaded) {
        void loadAdmiralTranscript();
      }
    } else {
      clearAutoSettle();
    }
  });
  if (isAdmiralExperimentEnabled()) {
    void loadAdmiralState();
    if (!snapshot.transcriptLoaded) {
      void loadAdmiralTranscript();
    }
  }
  return () => {
    offEvents();
    offReconnect?.();
    offSettings();
    clearAutoSettle();
    if (deps === nextDeps) {
      deps = null;
      update({ installed: false });
    }
  };
}

export async function loadAdmiralState(language?: "en" | "ko"): Promise<AdmiralStateView | null> {
  if (!deps || !isAdmiralExperimentEnabled()) return null;
  update({ loading: true, error: null });
  try {
    const state = await postAdmiralJson<AdmiralStateView>(
      ADMIRAL_API_PATHS.state,
      language ? { language } : {},
    );
    update({ state, loaded: true, loading: false, error: null });
    scheduleAutoSettleIfComplete(state);
    return state;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    update({ loading: false, error: message === "admiral_disabled" ? null : message });
    return null;
  }
}

export async function loadAdmiralTranscript(limit = 50): Promise<void> {
  if (!deps || !isAdmiralExperimentEnabled()) return;
  try {
    const page = await postAdmiralJson<AdmiralTranscriptPage>(ADMIRAL_API_PATHS.transcript, { limit });
    update({
      transcript: page.entries,
      transcriptLoaded: true,
      hasMoreTranscript: page.hasMore,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    update({ transcriptLoaded: true, error: message === "admiral_disabled" ? null : message });
  }
}

export async function loadOlderAdmiralTranscript(limit = 50): Promise<void> {
  if (!deps || snapshot.loadingOlder || !snapshot.hasMoreTranscript) return;
  const earliest = snapshot.transcript[0]?.seq;
  if (earliest === undefined) return;
  update({ loadingOlder: true });
  try {
    const page = await postAdmiralJson<AdmiralTranscriptPage>(ADMIRAL_API_PATHS.transcript, {
      limit,
      before: earliest,
    });
    const existingSeqs = new Set(snapshot.transcript.map((e) => e.seq));
    const merged = [
      ...page.entries.filter((e) => !existingSeqs.has(e.seq)),
      ...snapshot.transcript,
    ];
    update({
      transcript: merged,
      hasMoreTranscript: page.hasMore,
      loadingOlder: false,
    });
  } catch {
    update({ loadingOlder: false });
  }
}

export async function sendAdmiralMessage(rawText: string, language?: "en" | "ko"): Promise<boolean> {
  const trimmed = rawText.trim();
  if (!trimmed || !deps || !isAdmiralExperimentEnabled()) return false;
  const quote = snapshot.steerQuote;
  const payloadText = quote
    ? `[${quote.label}]\n${trimmed}`
    : trimmed;
  clearAutoSettle();
  update({ sending: true, error: null, steerQuote: null });
  try {
    await postAdmiralJson(ADMIRAL_API_PATHS.message, {
      text: payloadText,
      ...(language ? { language } : {}),
    });
    update({ sending: false });
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    update({ sending: false, error: message, steerQuote: quote });
    return false;
  }
}

export async function setAdmiralCoordinates(coordinates: AdmiralCoordinates | null): Promise<boolean> {
  if (!deps || !isAdmiralExperimentEnabled()) return false;
  try {
    const state = await postAdmiralJson<AdmiralStateView>(ADMIRAL_API_PATHS.coordinates, {
      model: coordinates ? coordinates.model : null,
      effort: coordinates ? coordinates.effort : null,
      ...(coordinates?.speed ? { speed: coordinates.speed } : {}),
    });
    update({ state, error: null });
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    update({ error: message });
    return false;
  }
}

export async function stopAdmiralTurn(): Promise<void> {
  if (!deps || !isAdmiralExperimentEnabled()) return;
  try {
    await postAdmiralJson(ADMIRAL_API_PATHS.stop, {});
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    update({ error: message });
  }
}

export async function clearAdmiralTranscript(): Promise<void> {
  if (!deps || !isAdmiralExperimentEnabled()) return;
  try {
    await postAdmiralJson(ADMIRAL_API_PATHS.clear, {});
    update({ transcript: [], hasMoreTranscript: false, live: EMPTY_LIVE, error: null });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    update({ error: message });
  }
}

export async function acknowledgeAdmiral(): Promise<void> {
  if (!deps || !isAdmiralExperimentEnabled()) return;
  clearAutoSettle();
  try {
    const state = await postAdmiralJson<AdmiralStateView>(ADMIRAL_API_PATHS.acknowledge, {});
    update({ state });
  } catch {
    // ignore transient acknowledge error
  }
}

export async function toggleAdmiralRoutine(routineId: string, enabled: boolean): Promise<void> {
  if (!deps || !isAdmiralExperimentEnabled()) return;
  const state = await postAdmiralJson<AdmiralStateView>(ADMIRAL_API_PATHS.routineToggle, {
    routineId,
    enabled,
  });
  update({ state, error: null });
}

export async function removeAdmiralRoutine(routineId: string): Promise<void> {
  if (!deps || !isAdmiralExperimentEnabled()) return;
  const state = await postAdmiralJson<AdmiralStateView>(ADMIRAL_API_PATHS.routineRemove, {
    routineId,
  });
  update({ state, error: null });
}

export function fillAdmiralComposerDraft(text: string): void {
  update({
    pendingDraft: { text, nonce: (snapshot.pendingDraft?.nonce ?? 0) + 1 },
    focusComposerNonce: snapshot.focusComposerNonce + 1,
  });
}

export function clearAdmiralPendingDraft(nonce: number): void {
  if (snapshot.pendingDraft?.nonce === nonce) {
    update({ pendingDraft: null });
  }
}

export function setAdmiralRailOpen(open: boolean): void {
  if (snapshot.railOpen === open) return;
  update({ railOpen: open });
}

export function toggleAdmiralRail(): void {
  if (snapshot.state?.star.state === "complete") {
    void acknowledgeAdmiral();
  }
  if (!snapshot.railOpen) {
    update({ railOpen: true, railView: { kind: "overview" } });
    return;
  }
  if (snapshot.railView.kind === "detail") {
    update({ railView: { kind: "overview" } });
    return;
  }
  update({ railOpen: false });
}

export function openAdmiralRailOverview(): void {
  if (snapshot.state?.star.state === "complete") {
    void acknowledgeAdmiral();
  }
  update({ railOpen: true, railView: { kind: "overview" } });
}

export function openAdmiralDelegationDetail(delegationId: string): void {
  update({ railOpen: true, railView: { kind: "detail", delegationId } });
}

export function setAdmiralSteerQuote(quote: AdmiralSteerQuote | null): void {
  update({
    steerQuote: quote,
    focusComposerNonce: quote ? snapshot.focusComposerNonce + 1 : snapshot.focusComposerNonce,
  });
}

export function openAdmiralConversation(steerQuote?: AdmiralSteerQuote | null): boolean {
  if (steerQuote !== undefined) {
    setAdmiralSteerQuote(steerQuote);
  }
  if (deps?.conversation) {
    return deps.conversation.open(ADMIRAL_SURFACE_ID, {});
  }
  return openConversationSurface(ADMIRAL_SURFACE_ID, {});
}

export function getFallbackAdmiralRun() {
  return { phase: "idle" as const, totals: EMPTY_ADMIRAL_RUN_TOTALS };
}

registerConnectionSwitchReset("admiral:state", () => {
  clearAutoSettle();
  snapshot = { ...INITIAL_SNAPSHOT, installed: deps !== null };
  emit();
});
