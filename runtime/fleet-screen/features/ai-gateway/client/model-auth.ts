import * as React from "react";

import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import { createServerBucket, requestServer } from "../../../core/client/src/runtime/server-bucket.js";
import {
  isConnectionSwitchedError,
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

async function fetchModelAuthState(signal?: AbortSignal, targetStore?: ServerStore | null): Promise<ModelAuthState> {
  const response = await requestServer("/api/v1/model-auth/state", { signal }, targetStore);
  await assertOk(response);
  return assertModelAuthState(await response.json(), response.status);
}

async function signInModelProvider(
  provider: string,
  apiKey: string,
  signal?: AbortSignal,
  targetStore?: ServerStore | null,
): Promise<ModelAuthMutationResult> {
  const response = await requestServer(`/api/v1/model-auth/providers/${encodeURIComponent(provider)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ apiKey }),
    signal,
  }, targetStore);
  await assertOk(response);
  return assertMutationResult(await response.json(), response.status);
}

async function signOutModelProvider(
  provider: string,
  signal?: AbortSignal,
  targetStore?: ServerStore | null,
): Promise<ModelAuthMutationResult> {
  const response = await requestServer(`/api/v1/model-auth/providers/${encodeURIComponent(provider)}`, {
    method: "DELETE",
    signal,
  }, targetStore);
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

export const MODEL_AUTH_RETAIN_KEY = "ai-gateway:model-auth";

interface ModelAuthStoreState {
  readonly loading: boolean;
  readonly state: ModelAuthState | null;
  readonly busyProvider: string | null;
  readonly error: string | null;
}

interface ModelAuthBucket {
  snapshot: ModelAuthStoreState;
  requestGeneration: number;
}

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
  }),
  dispose: (bucket) => {
    bucket.requestGeneration += 1;
    bucket.snapshot = createInitialSnapshot();
  },
});

type Listener = () => void;

const listeners = new Set<Listener>();

function emit(): void {
  for (const listener of [...listeners]) listener();
}

modelAuthBucket.subscribeActive((_, reason) => {
  if (reason === "initial") return;
  emit();
});

export function useModelAuthStore(): ModelAuthStoreState {
  const activeServer = useOptionalActiveServerStore();
  const read = () => modelAuthBucket.current(activeServer).snapshot;
  return React.useSyncExternalStore(subscribe, read, read);
}

export function getModelAuthStoreState(targetStore?: ServerStore | null): ModelAuthStoreState {
  return modelAuthBucket.current(targetStore).snapshot;
}

export function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export async function loadModelAuth(signal?: AbortSignal, targetStore?: ServerStore | null): Promise<void> {
  const { server: originStore, bucket } = modelAuthBucket.resolve(targetStore);
  const generation = ++bucket.requestGeneration;
  setBucketSnapshot(bucket, { loading: true, error: null });
  try {
    const state = await fetchModelAuthState(signal, originStore);
    if (generation !== bucket.requestGeneration) return;
    setBucketSnapshot(bucket, { loading: false, state, error: null });
  } catch (error) {
    if (isConnectionSwitchedError(error) || isNoActiveConnectionError(error)) {
      if (generation === bucket.requestGeneration) setBucketSnapshot(bucket, { loading: false, error: null });
      return;
    }
    if (signal?.aborted || generation !== bucket.requestGeneration) return;
    setBucketSnapshot(bucket, { loading: false, error: toErrorMessage(error) });
  }
}

export async function signInModel(provider: string, apiKey: string, targetStore?: ServerStore | null): Promise<boolean> {
  const { server: originStore, bucket } = modelAuthBucket.resolve(targetStore);
  const generation = ++bucket.requestGeneration;
  setBucketSnapshot(bucket, { busyProvider: provider, error: null });
  try {
    const result = await signInModelProvider(provider, apiKey, undefined, originStore);
    if (generation !== bucket.requestGeneration) return true;
    setBucketSnapshot(bucket, { state: result.state, busyProvider: null, error: null });
    await refreshLaunchMetadata(originStore);
    return true;
  } catch (error) {
    if (isConnectionSwitchedError(error) || isNoActiveConnectionError(error)) {
      if (generation === bucket.requestGeneration) setBucketSnapshot(bucket, { busyProvider: null, error: null });
      return false;
    }
    if (generation !== bucket.requestGeneration) return false;
    setBucketSnapshot(bucket, { busyProvider: null, error: toErrorMessage(error) });
    return false;
  }
}

export async function signOutModel(provider: string, targetStore?: ServerStore | null): Promise<boolean> {
  const { server: originStore, bucket } = modelAuthBucket.resolve(targetStore);
  const generation = ++bucket.requestGeneration;
  setBucketSnapshot(bucket, { busyProvider: provider, error: null });
  try {
    const result = await signOutModelProvider(provider, undefined, originStore);
    if (generation !== bucket.requestGeneration) return true;
    setBucketSnapshot(bucket, { state: result.state, busyProvider: null, error: null });
    await refreshLaunchMetadata(originStore);
    return true;
  } catch (error) {
    if (isConnectionSwitchedError(error) || isNoActiveConnectionError(error)) {
      if (generation === bucket.requestGeneration) setBucketSnapshot(bucket, { busyProvider: null, error: null });
      return false;
    }
    if (generation !== bucket.requestGeneration) return false;
    setBucketSnapshot(bucket, { busyProvider: null, error: toErrorMessage(error) });
    return false;
  }
}

async function refreshLaunchMetadata(originStore: ServerStore | null): Promise<void> {
  try {
    hydrateAgentClis(await fetchAgentState(undefined, originStore), originStore);
  } catch {
    // A later bootstrap refreshes metadata if this best-effort request fails.
  }
}

function setBucketSnapshot(bucket: ModelAuthBucket, patch: Partial<ModelAuthStoreState>): void {
  bucket.snapshot = { ...bucket.snapshot, ...patch };
  emit();
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
