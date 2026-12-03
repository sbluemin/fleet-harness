import { useSyncExternalStore } from "react";

import { ApiError } from "../../../core/client/src/integration/api.js";
import { createServerBucket, requestServer } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";

/**
 * 이 콘솔에서 건너갈 수 있는 다른 콘솔들(`remote-access:hosts`, 서버별 `ServerStore.retain` 분리).
 * 목록은 각 서버가 들고 있고 화면은 활성 서버의 버킷을 비춘다 —
 * 1대 웹(`RemoteHostsCard`) 동작은 canary 그대로 유지하고, 다중 서버에서는 늦은 응답이 시작 서버 버킷에만 기록된다.
 */
export const REMOTE_HOSTS_RETAIN_KEY = "remote-access:hosts";

export interface RemoteHost {
  readonly id: string;
  readonly label: string;
  readonly origin: string;
  readonly hostname: string;
  readonly port: number;
  readonly fingerprint: string;
  readonly addedAt: number;
  readonly lastOpenedAt: number | null;
}

export interface RemoteHostReach {
  readonly reachable: boolean;
  /** 응답은 왔지만 인증서가 핀과 다르다는 것은 "꺼짐"과 전혀 다른 사실이다. */
  readonly trusted: boolean;
}

const HOSTS_PATH = "/api/v1/remote-hosts";

type Listener = () => void;

interface RemoteHostsBucket {
  snapshot: readonly RemoteHost[];
  loaded: boolean;
}

const EMPTY: readonly RemoteHost[] = [];
const listeners = new Set<Listener>();
const buckets = createServerBucket<RemoteHostsBucket>({
  key: REMOTE_HOSTS_RETAIN_KEY,
  create: () => ({ snapshot: EMPTY, loaded: false }),
  dispose: (bucket) => {
    bucket.snapshot = EMPTY;
    bucket.loaded = false;
  },
});

export function useRemoteHosts(): readonly RemoteHost[] {
  const bucket = buckets.useActive();
  return useSyncExternalStore(subscribeRemoteHostsChanged, () => bucket.snapshot, () => bucket.snapshot);
}

export async function refreshRemoteHosts(
  signal?: AbortSignal,
  targetStore?: ServerStore | null,
): Promise<readonly RemoteHost[]> {
  const originStore = targetStore ?? buckets.activeServer();
  const bucket = buckets.current(originStore);
  const response = await requestServer(HOSTS_PATH, { signal }, originStore);
  await assertOk(response);
  const payload = await response.json() as { readonly hosts?: unknown };
  publish(bucket, originStore, Array.isArray(payload.hosts) ? payload.hosts.filter(isRemoteHost) : EMPTY);
  return bucket.snapshot;
}

/** 링크는 서버가 연다 — 화면은 봉투를 열지 않고 문자열 그대로 넘긴다. */
export async function addRemoteHost(link: string, signal?: AbortSignal): Promise<RemoteHost> {
  const originStore = buckets.activeServer();
  const response = await requestServer(HOSTS_PATH, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ link: link.trim() }),
    signal,
  }, originStore);
  await assertOk(response);
  const payload = await response.json() as { readonly host?: unknown };
  if (!isRemoteHost(payload.host)) throw new ApiError(response.status, "pairing_target_invalid");
  await refreshRemoteHosts(undefined, originStore);
  return payload.host;
}

export async function renameRemoteHost(id: string, label: string, signal?: AbortSignal): Promise<void> {
  const originStore = buckets.activeServer();
  const response = await requestServer(`${HOSTS_PATH}/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ label }),
    signal,
  }, originStore);
  await assertOk(response);
  await refreshRemoteHosts(undefined, originStore);
}

export async function forgetRemoteHost(id: string, signal?: AbortSignal): Promise<void> {
  const originStore = buckets.activeServer();
  const response = await requestServer(`${HOSTS_PATH}/${encodeURIComponent(id)}`, { method: "DELETE", signal }, originStore);
  // 이미 사라진 호스트를 지운 것은 실패가 아니다 — 사용자가 원한 상태는 이미 참이다.
  if (response.status !== 404) await assertOk(response);
  await refreshRemoteHosts(undefined, originStore);
}

export async function probeRemoteHost(id: string, signal?: AbortSignal): Promise<RemoteHostReach> {
  const originStore = buckets.activeServer();
  const response = await requestServer(`${HOSTS_PATH}/${encodeURIComponent(id)}/probes`, { method: "POST", signal }, originStore);
  await assertOk(response);
  const payload = await response.json() as Partial<RemoteHostReach>;
  return { reachable: payload.reachable === true, trusted: payload.trusted === true };
}

/** 이 기계에서 지금 돌고 있는 콘솔들. 저장하지 않고 열 때마다 다시 본다. */
export interface LocalConsole {
  readonly origin: string;
  readonly version: string;
  readonly owner: "cli" | "desktop" | null;
  /** WSL 배포판 안에서 돌고 있다면 그 이름. 같은 루프백 주소라도 어디 사는지가 다르다. */
  readonly distro: string | null;
  /**
   * 서버가 계약의 공개 관측으로 본 상태(docs/console-lifecycle-contract.md). 화면은 이 값만 읽고 따로 묻거나 재지 않는다.
   * stopping은 리스너가 닫혀 열리지 않고, unresponsive는 정해진 시간 안에 답이 없었을 뿐 느린 정상 Console일 수 있다.
   */
  readonly state: LocalConsoleState;
}

export type LocalConsoleState = "ready" | "stopping" | "unresponsive";

/**
 * 원격 콘솔을 보고 있을 때 이 요청은 401로 끝난다 — 그쪽 루프백 주소는 여기서 다른 기계를
 * 가리키므로, 빈 목록이 정답이다.
 */
export async function fetchLocalConsoles(signal?: AbortSignal): Promise<readonly LocalConsole[]> {
  const originStore = buckets.activeServer();
  const response = await requestServer("/api/v1/local-consoles", { signal }, originStore);
  if (!response.ok) return [];
  const payload = await response.json() as { readonly consoles?: unknown };
  return Array.isArray(payload.consoles) ? payload.consoles.filter(isLocalConsole).map(withState) : [];
}

/**
 * 상태는 가산 필드다. 그것을 모르는 서버(업데이트 직후 새로 고치지 않은 창의 반대편 등)나 이 화면이 모르는 값은 ready로
 * 읽는다 — 상태가 생기기 전의 모습 그대로이고, 모르는 것을 막지는 않는다.
 */
function withState(entry: LocalConsole): LocalConsole {
  const state = (entry as { readonly state?: unknown }).state;
  return { ...entry, state: state === "stopping" || state === "unresponsive" ? state : "ready" };
}

function isLocalConsole(value: unknown): value is LocalConsole {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  return typeof entry.origin === "string" && entry.origin.startsWith("http://")
    && typeof entry.version === "string"
    && (entry.owner === null || entry.owner === "cli" || entry.owner === "desktop")
    && (entry.distro === null || typeof entry.distro === "string");
}

function publish(bucket: RemoteHostsBucket, owner: ServerStore | null, next: readonly RemoteHost[]): void {
  bucket.loaded = true;
  if (next.length === bucket.snapshot.length && next.every((host, index) => same(host, bucket.snapshot[index]))) return;
  bucket.snapshot = next;
  if (buckets.activeServer() === owner) {
    for (const listener of listeners) listener();
  }
}

/** 다른 화면에서 목록을 편집했음을 알린다. 구독자에게 원본 레코드를 넘기지 않는다. */
export function subscribeRemoteHostsChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function same(left: RemoteHost, right: RemoteHost | undefined): boolean {
  return right !== undefined && left.id === right.id && left.label === right.label
    && left.origin === right.origin && left.fingerprint === right.fingerprint && left.lastOpenedAt === right.lastOpenedAt;
}

function isRemoteHost(value: unknown): value is RemoteHost {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  return typeof entry.id === "string" && entry.id.length > 0
    && typeof entry.label === "string"
    && typeof entry.origin === "string"
    && typeof entry.hostname === "string"
    && typeof entry.port === "number"
    && typeof entry.fingerprint === "string"
    && typeof entry.addedAt === "number"
    && (entry.lastOpenedAt === null || typeof entry.lastOpenedAt === "number");
}

async function assertOk(response: Response): Promise<void> {
  if (response.ok) return;
  let message = response.statusText || `HTTP ${response.status}`;
  try {
    const payload = await response.json() as { error?: unknown };
    if (typeof payload.error === "string") message = payload.error;
  } catch {
    // 응답 본문이 JSON이 아니면 statusText를 쓴다.
  }
  throw new ApiError(response.status, message);
}
