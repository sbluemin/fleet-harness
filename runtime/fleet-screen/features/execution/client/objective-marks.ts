// Per-Objective transient marks. Each is state the server never stores: a card is
// leaving, a card went idle while unwatched, or a status line needs a detail suffix.
// Departure and idle arrival have independent subscriptions. Status details are
// read from a snapshot. All three are isolated per server via ServerStore.retain.

import { createServerBucket } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import type { ObjectiveActivityVisual } from "./objective-activity.js";

export const OBJECTIVE_MARKS_RETAIN_KEY = "execution:marks";

const DEPARTURE_COOLDOWN_MS = 60_000;
const DEPARTURE_EXPIRY_MS = 30_000;

interface ObjectiveMarksBucket {
  departureMarkedAt: Map<string, number>;
  lastDepartureAt: Map<string, number>;
  expiryTimer: ReturnType<typeof setTimeout> | null;
  idleArrivalIds: Set<string>;
  acknowledgementSuspended: boolean;
  readonly details: Map<string, string>;
  readonly activities: Map<string, ObjectiveActivityVisual>;
  readonly activityChangedAt: Map<string, number>;
}

function createBucket(): ObjectiveMarksBucket {
  return {
    departureMarkedAt: new Map(),
    lastDepartureAt: new Map(),
    expiryTimer: null,
    idleArrivalIds: new Set(),
    acknowledgementSuspended: false,
    details: new Map(),
    activities: new Map(),
    activityChangedAt: new Map(),
  };
}

function disposeBucket(bucket: ObjectiveMarksBucket): void {
  if (bucket.expiryTimer !== null) clearTimeout(bucket.expiryTimer);
  bucket.expiryTimer = null;
  bucket.departureMarkedAt.clear();
  bucket.lastDepartureAt.clear();
  bucket.idleArrivalIds.clear();
  bucket.acknowledgementSuspended = false;
  bucket.details.clear();
  bucket.activities.clear();
  bucket.activityChangedAt.clear();
}

const objectiveMarksBucket = createServerBucket<ObjectiveMarksBucket>({
  key: OBJECTIVE_MARKS_RETAIN_KEY,
  create: createBucket,
  dispose: disposeBucket,
});

function getBucket(server: ServerStore | null): ObjectiveMarksBucket {
  return objectiveMarksBucket.of(server);
}

// ─── departure ─────────────────────────────────────────────────────────────────

const departureListeners = new Set<() => void>();

export function markDeparture(id: string, server: ServerStore | null): void {
  const bucket = getBucket(server);
  const now = Date.now();
  pruneCooldowns(bucket, now);
  const lastMarkedAt = bucket.lastDepartureAt.get(id);
  if (lastMarkedAt !== undefined && now - lastMarkedAt < DEPARTURE_COOLDOWN_MS) return;
  bucket.departureMarkedAt = new Map(bucket.departureMarkedAt).set(id, now);
  bucket.lastDepartureAt = new Map(bucket.lastDepartureAt).set(id, now);
  scheduleExpirySweep(bucket, now);
  emitDeparture();
}

export function clearDeparture(id: string, server: ServerStore | null): void {
  const bucket = getBucket(server);
  if (!bucket.departureMarkedAt.has(id)) return;
  bucket.departureMarkedAt = new Map(bucket.departureMarkedAt);
  bucket.departureMarkedAt.delete(id);
  scheduleExpirySweep(bucket, Date.now());
  emitDeparture();
}




function scheduleExpirySweep(bucket: ObjectiveMarksBucket, now: number): void {
  if (bucket.expiryTimer !== null) clearTimeout(bucket.expiryTimer);
  bucket.expiryTimer = null;
  let expiresAt: number | null = null;
  for (const markedAt of bucket.departureMarkedAt.values()) {
    const candidate = markedAt + DEPARTURE_EXPIRY_MS;
    if (expiresAt === null || candidate < expiresAt) expiresAt = candidate;
  }
  if (expiresAt === null) return;
  bucket.expiryTimer = setTimeout(() => {
    bucket.expiryTimer = null;
    const sweepNow = Date.now();
    const changed = sweepExpired(bucket, sweepNow);
    scheduleExpirySweep(bucket, sweepNow);
    if (changed) emitDeparture();
  }, Math.max(0, expiresAt - now));
}

function sweepExpired(bucket: ObjectiveMarksBucket, now: number): boolean {
  let changed = false;
  const current = new Map<string, number>();
  for (const [id, markedAt] of bucket.departureMarkedAt) {
    if (now - markedAt < DEPARTURE_EXPIRY_MS) current.set(id, markedAt);
    else changed = true;
  }
  if (changed) bucket.departureMarkedAt = current;
  pruneCooldowns(bucket, now);
  return changed;
}

function pruneCooldowns(bucket: ObjectiveMarksBucket, now: number): void {
  let next: Map<string, number> | null = null;
  for (const [id, markedAt] of bucket.lastDepartureAt) {
    if (now - markedAt < DEPARTURE_COOLDOWN_MS) continue;
    if (next === null) next = new Map(bucket.lastDepartureAt);
    next.delete(id);
  }
  if (next !== null) bucket.lastDepartureAt = next;
}

function emitDeparture(): void {
  for (const listener of [...departureListeners]) listener();
}

// ─── idle arrival ──────────────────────────────────────────────────────────────

const idleArrivalListeners = new Set<() => void>();

function emitIdleArrival(): void {
  for (const listener of [...idleArrivalListeners]) listener();
}

export function markIdleArrival(id: string, server: ServerStore | null): void {
  const bucket = getBucket(server);
  if (bucket.idleArrivalIds.has(id)) return;
  bucket.idleArrivalIds = new Set(bucket.idleArrivalIds);
  bucket.idleArrivalIds.add(id);
  emitIdleArrival();
}

export function acknowledgeIdleArrival(id: string, server: ServerStore | null): boolean {
  const bucket = getBucket(server);
  if (bucket.acknowledgementSuspended) return false;
  clearIdleArrival(id, server);
  return true;
}


export function isIdleArrivalAcknowledgementSuspended(server: ServerStore | null): boolean {
  return getBucket(server).acknowledgementSuspended;
}

export function clearIdleArrival(id: string, server: ServerStore | null): void {
  const bucket = getBucket(server);
  if (!bucket.idleArrivalIds.has(id)) return;
  bucket.idleArrivalIds = new Set(bucket.idleArrivalIds);
  bucket.idleArrivalIds.delete(id);
  emitIdleArrival();
}

export function getIdleArrivalIds(server: ServerStore | null): ReadonlySet<string> {
  return getBucket(server).idleArrivalIds;
}

export function subscribeIdleArrival(listener: () => void): () => void {
  idleArrivalListeners.add(listener);
  return () => {
    idleArrivalListeners.delete(listener);
  };
}


// ─── status detail ─────────────────────────────────────────────────────────────



export function clearObjectiveStatusDetail(objectiveId: string, server: ServerStore | null): void {
  const bucket = getBucket(server);
  bucket.details.delete(objectiveId);
  bucket.activities.delete(objectiveId);
  bucket.activityChangedAt.delete(objectiveId);
}

export function clearObjectiveMarks(objectiveId: string, server: ServerStore | null): void {
  clearIdleArrival(objectiveId, server);
  clearObjectiveStatusDetail(objectiveId, server);
}

export function pruneObjectiveMarks(liveIds: ReadonlySet<string>, server: ServerStore | null): void {
  const bucket = getBucket(server);
  let idleChanged = false;
  for (const id of bucket.idleArrivalIds) {
    if (!liveIds.has(id)) {
      if (!idleChanged) bucket.idleArrivalIds = new Set(bucket.idleArrivalIds);
      bucket.idleArrivalIds.delete(id);
      idleChanged = true;
    }
  }
  for (const id of [...bucket.details.keys()]) {
    if (!liveIds.has(id)) {
      bucket.details.delete(id);
    }
  }
  for (const id of [...bucket.activities.keys()]) {
    if (!liveIds.has(id)) {
      bucket.activities.delete(id);
    }
  }
  for (const id of [...bucket.activityChangedAt.keys()]) {
    if (!liveIds.has(id)) {
      bucket.activityChangedAt.delete(id);
    }
  }
  if (idleChanged) emitIdleArrival();
}


