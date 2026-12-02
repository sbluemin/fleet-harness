import { APPROVAL_ANSWER_ROUTE, APPROVAL_CHANNEL, APPROVAL_LIST_ROUTE, APPROVAL_NOTICE_CHANNEL, type ApprovalDecision, type ApprovalEndReason, type ApprovalRequestView, type ApprovalSnapshot } from "@fleet-console/protocol/foundation/approval/contract";
import { subscribeConsoleChannel } from "../../../../core/client/src/integration/objective-records-sse.js";
import { isServerBootAuthorized } from "../../../../core/client/src/runtime/server-boot.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { getTransitionalServer, serverRequest, subscribeTransitionalServer } from "../../../../core/client/src/runtime/transitional/index.js";

/**
 * 전역 승인 목록. 스냅숏은 대기만 담고, 끝난 요청은 `approval:notice` 한 번으로만 알린다.
 * 새 요청은 낭독 문구만 올리고 초점은 옮기지 않는다.
 * 서버별 `ServerStore.retain("execution:approvals")`로 분리되어 A의 대기 목록·이미 본 요청(`seen`)이
 * B와 섞이지 않고 복귀 시 즉시 복원된다(일시 팝오버 `open`·`toasts`만 전환 시 닫음).
 */

export const APPROVALS_RETAIN_KEY = "execution:approvals";

export interface ApprovalItem {
  readonly id: string;
  readonly type: string;
  readonly createdAt: number;
  readonly expiresAt?: number;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface ApprovalToast {
  readonly key: string;
  readonly status: string;
  readonly reason?: ApprovalEndReason;
  readonly type: string;
}

interface ApprovalBucket {
  items: readonly ApprovalItem[];
  open: boolean;
  toasts: readonly ApprovalToast[];
  announce: string;
  seen: ReadonlySet<string> | null;
  /** 첫 스냅숏 이후에 새로 생긴 대기 id마다 1씩. 첫 로드에 이미 있던 요청은 세지 않는다. */
  arrival: number;
  streamed: boolean;
  fetchGeneration: number;
  readonly toastTimers: Set<ReturnType<typeof setTimeout>>;
}

function createBucket(): ApprovalBucket {
  return {
    items: [],
    open: false,
    toasts: [],
    announce: "",
    seen: null,
    arrival: 0,
    streamed: false,
    fetchGeneration: 0,
    toastTimers: new Set(),
  };
}

function clearTransientChrome(bucket: ApprovalBucket): boolean {
  let changed = bucket.open || bucket.toasts.length > 0;
  for (const timer of bucket.toastTimers) clearTimeout(timer);
  bucket.toastTimers.clear();
  if (bucket.open) bucket.open = false;
  if (bucket.toasts.length > 0) bucket.toasts = [];
  return changed;
}

function disposeBucket(bucket: ApprovalBucket): void {
  bucket.fetchGeneration += 1;
  clearTransientChrome(bucket);
  bucket.items = [];
  bucket.announce = "";
  bucket.seen = null;
  bucket.arrival = 0;
  bucket.streamed = false;
}

const unboundBucket: ApprovalBucket = createBucket();

function getBucket(targetStore?: ServerStore | null): ApprovalBucket {
  const store = targetStore === undefined ? getTransitionalServer() : targetStore;
  if (!store) return unboundBucket;
  return store.retain<ApprovalBucket>(APPROVALS_RETAIN_KEY, createBucket, disposeBucket);
}

const listeners = new Set<() => void>();
let tick = 0;
let installed = false;
let lastActiveStore: ServerStore | null = getTransitionalServer();

function emit(): void {
  tick += 1;
  for (const listener of [...listeners]) listener();
}

function fetchInitialApprovalsFor(targetStore: ServerStore | null): void {
  if (targetStore !== null && !isServerBootAuthorized(targetStore)) return;
  const bucket = getBucket(targetStore);
  if (bucket.streamed || bucket.seen !== null) return;
  const capturedGeneration = ++bucket.fetchGeneration;
  const request = targetStore
    ? targetStore.request(`/api/v1/${APPROVAL_LIST_ROUTE}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })
    : serverRequest(`/api/v1/${APPROVAL_LIST_ROUTE}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  void request
    .then(async (response) => {
      if (!response.ok || bucket.streamed || capturedGeneration !== bucket.fetchGeneration) return;
      const payload = await response.json();
      if (bucket.streamed || capturedGeneration !== bucket.fetchGeneration) return;
      applySnapshot(payload, targetStore);
    })
    .catch(() => undefined);
}

subscribeTransitionalServer((nextStore) => {
  if (lastActiveStore !== nextStore) {
    if (lastActiveStore !== null) {
      clearTransientChrome(getBucket(lastActiveStore));
    }
    lastActiveStore = nextStore;
  }
  if (installed && nextStore !== null) {
    fetchInitialApprovalsFor(nextStore);
  }
  emit();
});

export function subscribeApprovals(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function approvalTick(): number {
  return tick;
}

export function approvalItems(targetStore?: ServerStore | null): readonly ApprovalItem[] {
  return getBucket(targetStore).items;
}

export function approvalOpen(targetStore?: ServerStore | null): boolean {
  return getBucket(targetStore).open;
}

export function approvalToasts(targetStore?: ServerStore | null): readonly ApprovalToast[] {
  return getBucket(targetStore).toasts;
}

export function approvalAnnounce(targetStore?: ServerStore | null): string {
  return getBucket(targetStore).announce;
}

export function approvalArrival(targetStore?: ServerStore | null): number {
  return getBucket(targetStore).arrival;
}

export function openApprovalList(targetStore?: ServerStore | null): void {
  const bucket = getBucket(targetStore);
  if (bucket.open) return;
  bucket.open = true;
  emit();
}

export function closeApprovalList(targetStore?: ServerStore | null): void {
  const bucket = getBucket(targetStore);
  if (!bucket.open) return;
  bucket.open = false;
  emit();
}

export function toggleApprovalList(targetStore?: ServerStore | null): void {
  const bucket = getBucket(targetStore);
  bucket.open = !bucket.open;
  emit();
}

function readPayload(value: unknown): Readonly<Record<string, unknown>> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Readonly<Record<string, unknown>>;
}

function readItem(value: unknown): ApprovalItem | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Partial<ApprovalRequestView>;
  if (typeof record.id !== "string" || typeof record.type !== "string" || record.status !== "pending") return null;
  if (typeof record.createdAt !== "number") return null;
  return {
    id: record.id,
    type: record.type,
    createdAt: record.createdAt,
    ...(typeof record.expiresAt === "number" ? { expiresAt: record.expiresAt } : {}),
    payload: readPayload(record.payload),
  };
}

function applySnapshot(value: unknown, targetStore?: ServerStore | null): void {
  const bucket = getBucket(targetStore);
  const requests = value && typeof value === "object" ? (value as Partial<ApprovalSnapshot>).requests : undefined;
  const next = Array.isArray(requests) ? requests.flatMap((entry) => { const item = readItem(entry); return item ? [item] : []; }) : [];
  const ids = new Set(next.map((item) => item.id));
  if (bucket.seen !== null) {
    const fresh = next.find((item) => !bucket.seen!.has(item.id));
    if (fresh) {
      bucket.announce = fresh.type;
      bucket.arrival += 1;
    }
  }
  bucket.seen = ids;
  bucket.items = next;
  emit();
}

function pushToast(record: Partial<ApprovalRequestView>, targetStore?: ServerStore | null): void {
  if (typeof record.id !== "string" || typeof record.type !== "string" || typeof record.status !== "string" || record.status === "pending") return;
  const bucket = getBucket(targetStore);
  const reason = record.reason;
  const toast: ApprovalToast = { key: `${record.id}:${record.status}:${reason ?? ""}`, status: record.status, type: record.type, ...(reason ? { reason } : {}) };
  bucket.toasts = [...bucket.toasts.filter((entry) => entry.key !== toast.key), toast].slice(-4);
  bucket.announce = `notice:${toast.key}`;
  emit();
  const capturedGeneration = bucket.fetchGeneration;
  const timer = setTimeout(() => {
    bucket.toastTimers.delete(timer);
    if (capturedGeneration !== bucket.fetchGeneration) return;
    bucket.toasts = bucket.toasts.filter((entry) => entry.key !== toast.key);
    emit();
  }, 3800);
  bucket.toastTimers.add(timer);
}

export function installApprovals(): () => void {
  if (installed) return () => {};
  installed = true;
  lastActiveStore = getTransitionalServer();
  const stopState = subscribeConsoleChannel(APPROVAL_CHANNEL, (payload) => {
    const store = getTransitionalServer();
    getBucket(store).streamed = true;
    applySnapshot(payload, store);
  });
  const stopNotice = subscribeConsoleChannel(APPROVAL_NOTICE_CHANNEL, (payload) => {
    if (payload && typeof payload === "object") pushToast(payload as Partial<ApprovalRequestView>, getTransitionalServer());
  });
  fetchInitialApprovalsFor(lastActiveStore);
  return () => {
    installed = false;
    stopState();
    stopNotice();
  };
}

export async function answerApproval(id: string, decision: ApprovalDecision): Promise<void> {
  const response = await serverRequest(`/api/v1/${APPROVAL_ANSWER_ROUTE}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id, decision }),
  });
  if (response.ok) return;
  let code = "failed";
  try {
    const body = await response.json() as { error?: unknown };
    if (body.error === "experiment_disabled") code = "experiment_disabled";
  } catch { /* 본문이 없으면 일반 실패 */ }
  throw new Error(code);
}
