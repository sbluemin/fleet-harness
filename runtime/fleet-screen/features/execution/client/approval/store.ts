import { APPROVAL_ANSWER_ROUTE, APPROVAL_CHANNEL, APPROVAL_LIST_ROUTE, APPROVAL_NOTICE_CHANNEL, type ApprovalDecision, type ApprovalEndReason, type ApprovalRequestView, type ApprovalSnapshot } from "@fleet-console/protocol/foundation/approval/contract";
import { subscribeLiveConsoleChannel, subscribeServerConsoleOpen } from "../../../../core/client/src/integration/objective-records-sse.js";
import { isServerBootAuthorized } from "../../../../core/client/src/runtime/server-boot.js";
import { onEveryMachine, requestTo } from "../../../../core/client/src/runtime/fleet.js";
import { createServerBucket } from "../../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";

/**
 * 승인 목록. 대기 요청은 머신마다 `ServerStore.retain("execution:approvals")`에 두고, 목록 창과 알림은 화면에 하나다.
 * 스냅숏은 대기만 담고, 끝난 요청은 `approval:notice` 한 번으로만 알린다.
 * 새 요청은 낭독 문구만 올리고 초점은 옮기지 않는다.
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
  /** 이미 본 요청. 아직 한 번도 읽지 못했으면 null이다. */
  seen: ReadonlySet<string> | null;
  inFlight: boolean;
  fetchGeneration: number;
}

const approvalBucket = createServerBucket<ApprovalBucket>({
  key: APPROVALS_RETAIN_KEY,
  create: () => ({ items: [], seen: null, inFlight: false, fetchGeneration: 0 }),
  dispose: (bucket) => {
    bucket.fetchGeneration += 1;
    bucket.items = [];
    bucket.seen = null;
    bucket.inFlight = false;
  },
});

/** 화면에 하나인 목록 창과 알림. */
let open = false;
let toasts: readonly ApprovalToast[] = [];
let announce = "";
/** 첫 스냅숏 이후에 새로 생긴 대기 id마다 1씩. 첫 로드에 이미 있던 요청은 세지 않는다. */
let arrival = 0;

const listeners = new Set<() => void>();
let tick = 0;
let installed = false;

function emit(): void {
  tick += 1;
  for (const listener of [...listeners]) listener();
}

function fetchApprovals(server: ServerStore): void {
  const bucket = approvalBucket.of(server);
  if (!isServerBootAuthorized(server) || (bucket.inFlight && bucket.seen === null)) return;
  const generation = ++bucket.fetchGeneration;
  bucket.inFlight = true;
  void server.request(`/api/v1/${APPROVAL_LIST_ROUTE}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })
    .then(async (response) => {
      if (!response.ok) return;
      const payload = await response.json();
      if (generation === bucket.fetchGeneration) applySnapshot(payload, server);
    })
    .catch(() => undefined)
    .finally(() => {
      if (generation === bucket.fetchGeneration) bucket.inFlight = false;
    });
}

export function subscribeApprovals(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function approvalTick(): number {
  return tick;
}

export function approvalItems(server: ServerStore | null): readonly ApprovalItem[] {
  return approvalBucket.of(server).items;
}

export function approvalsLoaded(server: ServerStore | null): boolean {
  return approvalBucket.of(server).seen !== null;
}

export const approvalOpen = (): boolean => open;
export const approvalToasts = (): readonly ApprovalToast[] => toasts;
export const approvalAnnounce = (): string => announce;
export const approvalArrival = (): number => arrival;

export function openApprovalList(): void {
  if (open) return;
  open = true;
  emit();
}

export function closeApprovalList(): void {
  if (!open) return;
  open = false;
  emit();
}

export function toggleApprovalList(): void {
  open = !open;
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

function applySnapshot(value: unknown, server: ServerStore): void {
  const bucket = approvalBucket.of(server);
  const requests = value && typeof value === "object" ? (value as Partial<ApprovalSnapshot>).requests : undefined;
  const next = Array.isArray(requests) ? requests.flatMap((entry) => { const item = readItem(entry); return item ? [item] : []; }) : [];
  const fresh = bucket.seen === null ? undefined : next.find((item) => !bucket.seen!.has(item.id));
  if (fresh) {
    announce = fresh.type;
    arrival += 1;
  }
  bucket.seen = new Set(next.map((item) => item.id));
  bucket.items = next;
  emit();
}

function pushToast(record: Partial<ApprovalRequestView>): void {
  if (typeof record.id !== "string" || typeof record.type !== "string" || typeof record.status !== "string" || record.status === "pending") return;
  const reason = record.reason;
  const toast: ApprovalToast = { key: `${record.id}:${record.status}:${reason ?? ""}`, status: record.status, type: record.type, ...(reason ? { reason } : {}) };
  toasts = [...toasts.filter((entry) => entry.key !== toast.key), toast].slice(-4);
  announce = `notice:${toast.key}`;
  emit();
  setTimeout(() => {
    toasts = toasts.filter((entry) => entry !== toast);
    emit();
  }, 3800);
}

/** 승인 목록에서 처리한 것이 이미 끝난 결정이었을 때의 한 줄 알림. 결정 자체는 사령관 상태와 목표 보드가 들고 있다. */
export const DECISION_NOTICE = "commodore.decision";
export function noteEndedDecision(key: string, withdrawn: boolean): void {
  pushToast({ id: key, type: DECISION_NOTICE, status: withdrawn ? "withdrawn" : "approved" });
}

export function installApprovals(): () => void {
  if (installed) return () => {};
  installed = true;
  const offs = [
    subscribeLiveConsoleChannel(APPROVAL_CHANNEL, (payload, server) => {
      const bucket = approvalBucket.of(server);
      bucket.fetchGeneration += 1;
      bucket.inFlight = false;
      applySnapshot(payload, server);
    }),
    subscribeLiveConsoleChannel(APPROVAL_NOTICE_CHANNEL, (payload) => {
      if (payload && typeof payload === "object") pushToast(payload as Partial<ApprovalRequestView>);
    }),
    // 머신이 처음 열리거나 다시 이어질 때마다 그 머신의 목록을 읽는다.
    onEveryMachine((server) => {
      fetchApprovals(server);
      return subscribeServerConsoleOpen(server, () => fetchApprovals(server));
    }),
  ];
  return () => {
    installed = false;
    for (const off of offs) off();
  };
}

export async function answerApproval(id: string, decision: ApprovalDecision, server: ServerStore | null): Promise<void> {
  const response = await requestTo(server, `/api/v1/${APPROVAL_ANSWER_ROUTE}`, {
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
