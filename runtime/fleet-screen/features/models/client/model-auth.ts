import * as React from "react";

import { requestTo } from "../../../core/client/src/runtime/fleet.js";
import { useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import { createServerBucket } from "../../../core/client/src/runtime/server-bucket.js";
import {
  isNoActiveConnectionError,
  type ServerStore,
} from "../../../core/client/src/runtime/server-store.js";
import { fetchAgentState } from "../../execution/client/agent/api.js";
import { hydrateAgentClis } from "../../execution/client/agent/store.js";

export interface ModelAuthProviderState {
  readonly provider: string;
  readonly displayName: string;
  readonly signedIn: boolean;
}

export interface ModelAuthState {
  readonly providers: readonly ModelAuthProviderState[];
}

export interface ModelAuthMutationResult {
  readonly state: ModelAuthState;
}

class TerminalModelAuthApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "TerminalModelAuthApiError";
    this.status = status;
  }
}

async function fetchModelAuthState(signal: AbortSignal | undefined, server: ServerStore | null): Promise<ModelAuthState> {
  const response = await requestTo(server, "/api/v1/model-auth/state", { signal });
  await assertOk(response);
  return assertModelAuthState(await response.json(), response.status);
}

async function signInModelProvider(
  provider: string,
  apiKey: string,
  server: ServerStore | null,
): Promise<ModelAuthMutationResult> {
  const response = await requestTo(server, `/api/v1/model-auth/providers/${encodeURIComponent(provider)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ apiKey }),
  });
  await assertOk(response);
  return assertMutationResult(await response.json(), response.status);
}

async function signOutModelProvider(
  provider: string,
  server: ServerStore | null,
): Promise<ModelAuthMutationResult> {
  const response = await requestTo(server, `/api/v1/model-auth/providers/${encodeURIComponent(provider)}`, {
    method: "DELETE",
  });
  await assertOk(response);
  return assertMutationResult(await response.json(), response.status);
}

async function assertOk(response: Response): Promise<void> {
  if (response.ok) return;
  let message = response.statusText || `HTTP ${response.status}`;
  try {
    const payload = await response.json() as { readonly error?: unknown };
    if (typeof payload.error === "string") message = payload.error;
  } catch {
    // Non-JSON failures keep the HTTP status text.
  }
  throw new TerminalModelAuthApiError(response.status, message);
}

function assertMutationResult(value: unknown, status: number): ModelAuthMutationResult {
  const payload = value as { readonly state?: unknown };
  if (!payload || typeof payload !== "object" || !("state" in payload)) {
    throw new TerminalModelAuthApiError(status, "Invalid model auth mutation response");
  }
  return { state: assertModelAuthState(payload.state, status) };
}

function assertModelAuthState(value: unknown, status: number): ModelAuthState {
  const payload = value as { readonly providers?: unknown };
  if (!payload || typeof payload !== "object" || !Array.isArray(payload.providers)) {
    throw new TerminalModelAuthApiError(status, "Invalid model auth state response");
  }
  return { providers: payload.providers.map((provider) => assertProviderState(provider, status)) };
}

function assertProviderState(value: unknown, status: number): ModelAuthProviderState {
  const payload = value as Partial<ModelAuthProviderState>;
  if (
    typeof payload.provider !== "string"
    || typeof payload.displayName !== "string"
    || typeof payload.signedIn !== "boolean"
  ) {
    throw new TerminalModelAuthApiError(status, "Invalid model auth provider response");
  }
  return {
    provider: payload.provider,
    displayName: payload.displayName,
    signedIn: payload.signedIn,
  };
}

export const MODEL_AUTH_RETAIN_KEY = "models:model-auth";

interface ModelAuthStoreState {
  readonly loading: boolean;
  readonly state: ModelAuthState | null;
  readonly busyProvider: string | null;
  readonly error: string | null;
}

interface ModelAuthBucket {
  snapshot: ModelAuthStoreState;
  requestGeneration: number;
  readonly listeners: Set<Listener>;
}

type Listener = () => void;

function createInitialSnapshot(): ModelAuthStoreState {
  return {
    loading: false,
    state: null,
    busyProvider: null,
    error: null,
  };
}

const modelAuthBucket = createServerBucket<ModelAuthBucket>({
  key: MODEL_AUTH_RETAIN_KEY,
  create: () => ({
    snapshot: createInitialSnapshot(),
    requestGeneration: 0,
    listeners: new Set(),
  }),
  dispose: (bucket) => {
    bucket.requestGeneration += 1;
    bucket.snapshot = createInitialSnapshot();
    bucket.listeners.clear();
  },
});

/** 가장 가까운 `MachineScope`의 자격. */
export function useModelAuthStore(): ModelAuthStoreState {
  const machine = useMachine();
  const on = React.useCallback((listener: Listener) => subscribe(listener, machine), [machine]);
  const read = React.useCallback(() => getModelAuthStoreState(machine), [machine]);
  return React.useSyncExternalStore(on, read, read);
}

export function getModelAuthStoreState(server: ServerStore | null): ModelAuthStoreState {
  return modelAuthBucket.of(server).snapshot;
}

export function subscribe(listener: Listener, server: ServerStore | null): () => void {
  const { listeners } = modelAuthBucket.of(server);
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export async function loadModelAuth(signal: AbortSignal | undefined, server: ServerStore | null): Promise<void> {
  const bucket = modelAuthBucket.of(server);
  const generation = ++bucket.requestGeneration;
  setBucketSnapshot(bucket, { loading: true, error: null });
  try {
    const state = await fetchModelAuthState(signal, server);
    if (generation !== bucket.requestGeneration) return;
    setBucketSnapshot(bucket, { loading: false, state, error: null });
  } catch (error) {
    if (isNoActiveConnectionError(error)) {
      if (generation === bucket.requestGeneration) setBucketSnapshot(bucket, { loading: false, error: null });
      return;
    }
    if (signal?.aborted || generation !== bucket.requestGeneration) return;
    setBucketSnapshot(bucket, { loading: false, error: toErrorMessage(error) });
  }
}

export async function signInModel(provider: string, apiKey: string, server: ServerStore | null): Promise<boolean> {
  const bucket = modelAuthBucket.of(server);
  const generation = ++bucket.requestGeneration;
  setBucketSnapshot(bucket, { busyProvider: provider, error: null });
  try {
    const result = await signInModelProvider(provider, apiKey, server);
    if (generation !== bucket.requestGeneration) return true;
    setBucketSnapshot(bucket, { state: result.state, busyProvider: null, error: null });
    await refreshLaunchMetadata(server);
    return true;
  } catch (error) {
    if (isNoActiveConnectionError(error)) {
      if (generation === bucket.requestGeneration) setBucketSnapshot(bucket, { busyProvider: null, error: null });
      return false;
    }
    if (generation !== bucket.requestGeneration) return false;
    setBucketSnapshot(bucket, { busyProvider: null, error: toErrorMessage(error) });
    return false;
  }
}

export async function signOutModel(provider: string, server: ServerStore | null): Promise<boolean> {
  const bucket = modelAuthBucket.of(server);
  const generation = ++bucket.requestGeneration;
  setBucketSnapshot(bucket, { busyProvider: provider, error: null });
  try {
    const result = await signOutModelProvider(provider, server);
    if (generation !== bucket.requestGeneration) return true;
    setBucketSnapshot(bucket, { state: result.state, busyProvider: null, error: null });
    await refreshLaunchMetadata(server);
    return true;
  } catch (error) {
    if (isNoActiveConnectionError(error)) {
      if (generation === bucket.requestGeneration) setBucketSnapshot(bucket, { busyProvider: null, error: null });
      return false;
    }
    if (generation !== bucket.requestGeneration) return false;
    setBucketSnapshot(bucket, { busyProvider: null, error: toErrorMessage(error) });
    return false;
  }
}

async function refreshLaunchMetadata(server: ServerStore | null): Promise<void> {
  try {
    hydrateAgentClis(await fetchAgentState(undefined, server), server);
  } catch {
    // A later bootstrap refreshes metadata if this best-effort request fails.
  }
}

function setBucketSnapshot(bucket: ModelAuthBucket, patch: Partial<ModelAuthStoreState>): void {
  bucket.snapshot = { ...bucket.snapshot, ...patch };
  for (const listener of [...bucket.listeners]) listener();
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
