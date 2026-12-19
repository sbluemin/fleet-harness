export * from "@fleet-console/protocol/features/objectives/shared/records/archive";
export { readObjectiveLaunch, wasObjectiveBornDormant } from "@fleet-console/protocol/features/objectives/shared/records/types";
import * as React from "react";

import { readLaunchVariantGroups } from "@fleet-console/protocol/features/objectives/shared/records/launch-variants";
import type { ObjectiveCatalogPlugin, ObjectiveLaunchKind, ObjectiveRecord } from "@fleet-console/protocol/features/objectives/shared/records/types";
import { getActiveServer, requestServer } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";

export interface ObjectiveBodyProps {
  readonly children: React.ReactNode;
  readonly className?: string;
}

const OBJECTIVE_BODY_CLASS = "fc-objective-body";

export class ApiError extends Error {
  readonly status: number;
  /** Parsed JSON error payload when the failing response carried one — lets callers surface route-specific error contracts. */
  readonly body: unknown;

  constructor(status: number, message: string, body: unknown = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

export const OBJECTIVE_CATALOG_CHANGED_EVENT = "fleet:objective-catalog-changed";

import { OBJECTIVE_DESCRIPTIONS_PATH, type ObjectiveDescriptionsResponse } from "@fleet-console/protocol/features/objectives/shared/records/archive";
import type { ObjectiveAccessIntent, ObjectiveAccessResult, ObjectiveArchiveReceipt, ObjectiveArchiveRestoreResult, ObjectiveArchiveSnapshot, ObjectiveDescription, ObjectivePurgeConfirmation, ObjectivePurgeResult } from "@fleet-console/protocol/features/objectives/shared/records/archive";

async function archiveRequest<T>(path: string, body?: unknown, signal?: AbortSignal, targetStore?: ServerStore | null): Promise<T> {
  const response = await requestServer(`/api/v1/objectives/records${path}`, {
    method: body === undefined ? "GET" : "POST",
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    signal,
  }, targetStore ?? getActiveServer());
  const payload = await response.json();
  if (!response.ok) throw new ApiError(response.status, typeof payload?.error === "string" ? payload.error : "Objective archive request failed", payload);
  return payload as T;
}

export function archiveObjective(objectiveId: string, signal?: AbortSignal, targetStore?: ServerStore | null): Promise<ObjectiveArchiveReceipt> {
  return archiveRequest(`/${encodeURIComponent(objectiveId)}/archive`, {}, signal, targetStore);
}
export async function accessObjective(
  objectiveId: string,
  intent: ObjectiveAccessIntent = "ensure-active",
  signal?: AbortSignal,
  targetStore?: ServerStore | null,
): Promise<ObjectiveAccessResult> {
  const result = await archiveRequest<ObjectiveAccessResult>(`/${encodeURIComponent(objectiveId)}/access`, { intent }, signal, targetStore);
  return { ...result, objectiveRecords: result.objectiveRecords.map(assertObjectiveRecord) };
}
export function restoreObjectiveCluster(objectiveId: string, signal?: AbortSignal, targetStore?: ServerStore | null): Promise<ObjectiveAccessResult> {
  return accessObjective(objectiveId, "ensure-active", signal, targetStore);
}
export async function undoObjectiveArchive(
  receipt: Pick<ObjectiveArchiveReceipt, "targetId" | "archiveId">,
  signal?: AbortSignal,
  targetStore?: ServerStore | null,
): Promise<ObjectiveAccessResult> {
  const result = await archiveRequest<ObjectiveAccessResult>("/archive/undo", receipt, signal, targetStore);
  return { ...result, objectiveRecords: result.objectiveRecords.map(assertObjectiveRecord) };
}
export async function describeObjective(objectiveId: string, signal?: AbortSignal, targetStore?: ServerStore | null): Promise<ObjectiveDescription | null> {
  const result = await archiveRequest<ObjectiveDescription | null>(`/${encodeURIComponent(objectiveId)}/describe`, undefined, signal, targetStore);
  return result ? { ...result, objectiveRecord: assertObjectiveRecord(result.objectiveRecord) } : null;
}
/** 개별 조회처럼 자식 ID의 설명은 부모 레코드를 담을 수 있다. 요청 ID로 응답 순서를 확인한다. */
export async function describeObjectives(ids: readonly string[], store: ServerStore): Promise<readonly (ObjectiveDescription | null)[]> {
  if (ids.length === 1) return [await describeObjective(ids[0]!, undefined, store)];
  const query = new URLSearchParams();
  for (const id of ids) query.append("objectiveId", id);
  const response = await requestServer(`${OBJECTIVE_DESCRIPTIONS_PATH}?${query}`, { method: "GET" }, store);
  if (!response.ok) throw new ApiError(response.status, "Objective descriptions request failed");
  const { descriptions } = await response.json() as ObjectiveDescriptionsResponse;
  if (!Array.isArray(descriptions) || descriptions.length !== ids.length) throw new ApiError(500, "Invalid objective descriptions");
  return descriptions.map(({ objectiveId, description }, index) => {
    if (objectiveId !== ids[index]) throw new ApiError(500, "Unexpected objective description");
    return description === null ? null : { ...description, objectiveRecord: assertObjectiveRecord(description.objectiveRecord) };
  });
}

export async function fetchObjectiveArchive(theaterId?: string, signal?: AbortSignal, targetStore?: ServerStore | null): Promise<ObjectiveArchiveSnapshot> {
  const result = await archiveRequest<ObjectiveArchiveSnapshot>(`/archive${theaterId ? `?theaterId=${encodeURIComponent(theaterId)}` : ""}`, undefined, signal, targetStore);
  return { ...result, entries: result.entries.map((entry) => ({ ...entry, objectiveRecord: assertObjectiveRecord(entry.objectiveRecord) })) };
}
export function previewObjectivePurge(objectiveId: string, signal?: AbortSignal, targetStore?: ServerStore | null): Promise<ObjectivePurgeConfirmation> {
  return archiveRequest(`/archive/${encodeURIComponent(objectiveId)}/purge-preview`, undefined, signal, targetStore);
}
export function purgeArchivedObjectiveRecords(confirmation: ObjectivePurgeConfirmation, signal?: AbortSignal, targetStore?: ServerStore | null): Promise<ObjectivePurgeResult> {
  return archiveRequest("/archive/purge", confirmation, signal, targetStore);
}
export function previewObjectiveBatch(objectiveIds: readonly string[], signal?: AbortSignal, targetStore?: ServerStore | null): Promise<ObjectivePurgeConfirmation> {
  return archiveRequest("/archive/purge-preview", { objectiveIds }, signal, targetStore);
}
export function undoObjectivePurge(purgeId: string, signal?: AbortSignal, targetStore?: ServerStore | null): Promise<ObjectivePurgeResult> {
  return archiveRequest("/archive/purge-undo", { purgeId }, signal, targetStore);
}
export async function restoreArchivedObjectiveRecords(
  confirmation: ObjectivePurgeConfirmation,
  signal?: AbortSignal,
  targetStore?: ServerStore | null,
): Promise<ObjectiveArchiveRestoreResult> {
  const result = await archiveRequest<ObjectiveArchiveRestoreResult>("/archive/restore", confirmation, signal, targetStore);
  return { ...result, objectiveRecords: result.objectiveRecords.map(assertObjectiveRecord) };
}

export async function fetchObjectiveCatalog(signal?: AbortSignal, targetStore?: ServerStore | null): Promise<readonly ObjectiveCatalogPlugin[]> {
  const response = await requestServer("/api/v1/objectives/records/catalog", { signal }, targetStore ?? getActiveServer());
  if (!response.ok) throw new ApiError(response.status, `Objective catalog request failed: ${response.status}`);
  const payload = await response.json() as { readonly plugins?: unknown };
  return Array.isArray(payload.plugins) ? payload.plugins.map(readCatalogPlugin).filter((plugin): plugin is ObjectiveCatalogPlugin => plugin !== null) : [];
}

export function assertObjectiveRecord(value: unknown): ObjectiveRecord {
  const payload = value as Partial<ObjectiveRecord>;
  if (
    !payload
    || typeof payload.id !== "string"
    || typeof payload.theaterId !== "string"
    || typeof payload.title !== "string"
    || !payload
    || typeof payload !== "object"
    || Array.isArray(payload)
    || hasForbiddenBrowserPayloadKey(payload)
  ) {
    throw new ApiError(500, "Invalid objectiveRecord response");
  }
  return payload as ObjectiveRecord;
}

export function hasForbiddenBrowserPayloadKey(value: unknown): boolean {
  return containsForbiddenKey(value, new Set(["canonicalCwd", "cwd", "persona", "prompt", "providerSession", "ticket", "token", "toolAllowlist", "tools", "transcriptPath"]));
}

export function ObjectiveBody({ children, className }: ObjectiveBodyProps): React.ReactElement {
  return <div className={joinClassNames(OBJECTIVE_BODY_CLASS, className)}>{children}</div>;
}

function readCatalogPlugin(value: unknown): ObjectiveCatalogPlugin | null {
  if (!isRecord(value) || (value.id !== null && typeof value.id !== "string") || typeof value.title !== "string" || !Array.isArray(value.kinds)) return null;
  const kinds = value.kinds.map(readLaunchKind).filter((kind): kind is ObjectiveLaunchKind => kind !== null);
  if (kinds.length === 0) return null;
  return { id: value.id === "agent" ? null : value.id, title: value.title, kinds };
}

function readLaunchKind(value: unknown): ObjectiveLaunchKind | null {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.type !== "string" || typeof value.title !== "string") return null;
  const variants = readLaunchVariantGroups(value.variants);
  return {
    id: value.id,
    type: value.type,
    title: value.title,
    ...(typeof value.disabled === "boolean" ? { disabled: value.disabled } : {}),
    ...(typeof value.disabledReason === "string" ? { disabledReason: value.disabledReason } : {}),
    ...(variants.length > 0 ? { variants } : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function containsForbiddenKey(value: unknown, forbidden: ReadonlySet<string>): boolean {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some((item) => containsForbiddenKey(item, forbidden));
  return Object.entries(value as Record<string, unknown>).some(([key, item]) => forbidden.has(key) || containsForbiddenKey(item, forbidden));
}

function joinClassNames(...classNames: readonly (string | undefined)[]): string {
  return classNames.filter((className): className is string => Boolean(className)).join(" ");
}
