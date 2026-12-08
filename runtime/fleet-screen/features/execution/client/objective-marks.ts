// Per-Objective transient marks. Each is state the server never stores: a card is
// leaving, a card went idle while unwatched, or a status line needs a detail suffix.
// All three are read by chrome that must repaint on change, so each keeps its own
// subscribe seam rather than sharing one store. Isolated per server via ServerStore.retain.

import { useSyncExternalStore } from "react";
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

function getBucket(targetStore?: ServerStore | null): ObjectiveMarksBucket {
  return objectiveMarksBucket.current(targetStore);
}

// ─── departure ─────────────────────────────────────────────────────────────────

const departureListeners = new Set<() => void>();

export function markDeparture(id: string, targetStore?: ServerStore | null): void {
  const bucket = getBucket(targetStore);
  const now = Date.now();
  pruneCooldowns(bucket, now);
  const lastMarkedAt = bucket.lastDepartureAt.get(id);
  if (lastMarkedAt !== undefined && now - lastMarkedAt < DEPARTURE_COOLDOWN_MS) return;
  bucket.departureMarkedAt = new Map(bucket.departureMarkedAt).set(id, now);
  bucket.lastDepartureAt = new Map(bucket.lastDepartureAt).set(id, now);
  scheduleExpirySweep(bucket, now);
  emitDeparture();
}

export function clearDeparture(id: string, targetStore?: ServerStore | null): void {
  const bucket = getBucket(targetStore);
  if (!bucket.departureMarkedAt.has(id)) return;
  bucket.departureMarkedAt = new Map(bucket.departureMarkedAt);
  bucket.departureMarkedAt.delete(id);
  scheduleExpirySweep(bucket, Date.now());
  emitDeparture();
}

export function getDepartureIds(targetStore?: ServerStore | null): ReadonlySet<string> {
  const bucket = getBucket(targetStore);
  const now = Date.now();
  if (sweepExpired(bucket, now)) {
    scheduleExpirySweep(bucket, now);
    emitDeparture();
  }
  return new Set(bucket.departureMarkedAt.keys());
}

export function subscribeDeparture(listener: () => void): () => void {
  departureListeners.add(listener);
  return () => {
    departureListeners.delete(listener);
  };
}

export function resetDepartureForTests(targetStore?: ServerStore | null): void {
  const bucket = getBucket(targetStore);
  if (bucket.expiryTimer !== null) clearTimeout(bucket.expiryTimer);
  bucket.expiryTimer = null;
  bucket.departureMarkedAt = new Map();
  bucket.lastDepartureAt = new Map();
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

export function markIdleArrival(id: string, targetStore?: ServerStore | null): void {
  const bucket = getBucket(targetStore);
  if (bucket.idleArrivalIds.has(id)) return;
  bucket.idleArrivalIds = new Set(bucket.idleArrivalIds);
  bucket.idleArrivalIds.add(id);
  emitIdleArrival();
}

export function acknowledgeIdleArrival(id: string, targetStore?: ServerStore | null): boolean {
  const bucket = getBucket(targetStore);
  if (bucket.acknowledgementSuspended) return false;
  clearIdleArrival(id, targetStore);
  return true;
}

export function setIdleArrivalAcknowledgementSuspended(suspended: boolean, targetStore?: ServerStore | null): void {
  getBucket(targetStore).acknowledgementSuspended = suspended;
}

export function isIdleArrivalAcknowledgementSuspended(targetStore?: ServerStore | null): boolean {
  return getBucket(targetStore).acknowledgementSuspended;
}

export function clearIdleArrival(id: string, targetStore?: ServerStore | null): void {
  const bucket = getBucket(targetStore);
  if (!bucket.idleArrivalIds.has(id)) return;
  bucket.idleArrivalIds = new Set(bucket.idleArrivalIds);
  bucket.idleArrivalIds.delete(id);
  emitIdleArrival();
}

export function getIdleArrivalIds(targetStore?: ServerStore | null): ReadonlySet<string> {
  return getBucket(targetStore).idleArrivalIds;
}

export function subscribeIdleArrival(listener: () => void): () => void {
  idleArrivalListeners.add(listener);
  return () => {
    idleArrivalListeners.delete(listener);
  };
}

export function resetIdleArrivalForTests(targetStore?: ServerStore | null): void {
  const bucket = getBucket(targetStore);
  bucket.idleArrivalIds = new Set();
  bucket.acknowledgementSuspended = false;
}

// ─── status detail ─────────────────────────────────────────────────────────────

type Listener = () => void;

export interface ObjectiveStatusDetailSnapshot {
  readonly detail: string | null;
  readonly activityChangedAt: number | null;
}

const statusDetailListeners = new Set<Listener>();
let revision = 0;

export function setObjectiveStatusDetail(objectiveId: string, detail: string, targetStore?: ServerStore | null): void {
  const bucket = getBucket(targetStore);
  if (bucket.details.get(objectiveId) === detail) return;
  bucket.details.set(objectiveId, detail);
  emitStatusDetail();
}

export function clearObjectiveStatusDetail(objectiveId: string, targetStore?: ServerStore | null): void {
  const bucket = getBucket(targetStore);
  const detailChanged = bucket.details.delete(objectiveId);
  const activityChanged = bucket.activities.delete(objectiveId);
  const timestampChanged = bucket.activityChangedAt.delete(objectiveId);
  if (detailChanged || activityChanged || timestampChanged) emitStatusDetail();
}

export function clearObjectiveMarks(objectiveId: string, targetStore?: ServerStore | null): void {
  clearIdleArrival(objectiveId, targetStore);
  clearObjectiveStatusDetail(objectiveId, targetStore);
}

export function pruneObjectiveMarks(liveIds: ReadonlySet<string>, targetStore?: ServerStore | null): void {
  const bucket = getBucket(targetStore);
  let idleChanged = false;
  for (const id of bucket.idleArrivalIds) {
    if (!liveIds.has(id)) {
      if (!idleChanged) bucket.idleArrivalIds = new Set(bucket.idleArrivalIds);
      bucket.idleArrivalIds.delete(id);
      idleChanged = true;
    }
  }
  let statusChanged = false;
  for (const id of [...bucket.details.keys()]) {
    if (!liveIds.has(id)) {
      bucket.details.delete(id);
      statusChanged = true;
    }
  }
  for (const id of [...bucket.activities.keys()]) {
    if (!liveIds.has(id)) {
      bucket.activities.delete(id);
      statusChanged = true;
    }
  }
  for (const id of [...bucket.activityChangedAt.keys()]) {
    if (!liveIds.has(id)) {
      bucket.activityChangedAt.delete(id);
      statusChanged = true;
    }
  }
  if (idleChanged) emitIdleArrival();
  if (statusChanged) emitStatusDetail();
}

export function recordObjectiveActivityTransition(
  objectiveId: string,
  activity: ObjectiveActivityVisual,
  now = Date.now(),
  targetStore?: ServerStore | null,
): void {
  const bucket = getBucket(targetStore);
  if (bucket.activities.get(objectiveId) === activity) return;
  bucket.activities.set(objectiveId, activity);
  bucket.activityChangedAt.set(objectiveId, now);
  emitStatusDetail();
}

export function getObjectiveStatusDetailSnapshot(objectiveId: string, targetStore?: ServerStore | null): ObjectiveStatusDetailSnapshot {
  const bucket = getBucket(targetStore);
  return {
    detail: bucket.details.get(objectiveId) ?? null,
    activityChangedAt: bucket.activityChangedAt.get(objectiveId) ?? null,
  };
}

function subscribeObjectiveStatusDetail(listener: Listener): () => void {
  statusDetailListeners.add(listener);
  return () => statusDetailListeners.delete(listener);
}

function getObjectiveStatusDetailRevision(): number {
  return revision;
}

export function useObjectiveStatusDetails(): number {
  return useSyncExternalStore(
    subscribeObjectiveStatusDetail,
    getObjectiveStatusDetailRevision,
    getObjectiveStatusDetailRevision,
  );
}

function emitStatusDetail(): void {
  revision += 1;
  for (const listener of [...statusDetailListeners]) listener();
}

objectiveMarksBucket.subscribeActive(() => {
  emitDeparture();
  emitIdleArrival();
  emitStatusDetail();
}, { immediate: false });
