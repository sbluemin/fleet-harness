import { isExecutionMode, type ExecutionMode } from "@fleet-console/protocol/features/objectives/shared/types";
import { OBJECTIVES_LAUNCH_SOURCE, readObjectiveLaunchSource } from "../../shared/records/launch-source.js";
const EXECUTION_FIELDS = ["cwd", "session", "dormantBorn", "restoredDormant", "launchedBy", "consoleUse", "computerUse", "labelSource", "providerTitle", "objectiveLanguage", "subagentCalls"];
// launchedBy는 소유·권한 검사에 쓰는 서버 전용 출처이고 subagentCalls는 실행이 관측한 기록이다. HTTP POST/PATCH 본문에서는 받지 않는다.
const HTTP_EXECUTION_FIELDS = EXECUTION_FIELDS.filter((key) => key !== "launchedBy" && key !== "subagentCalls");
function httpExecutionFields(value: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([key]) => HTTP_EXECUTION_FIELDS.includes(key)));
}
import type { ObjectiveCatalogPlugin } from "@fleet-console/protocol/features/objectives/shared/records/types";
import { MESSAGE_CHANNEL_KNOWN_KEY, type ObjectiveRecordCreateInput as SdkObjectiveRecordCreateInput, type ObjectiveRecord as SdkObjectiveRecord, type ObjectiveRecordPatchInput as SdkObjectiveRecordPatchInput, type ChildSession } from "@fleet-console/protocol/features/objectives/shared/records/types";

export type { ObjectiveGeometry, ObjectiveTimestamps } from "@fleet-console/protocol/features/objectives/shared/records/types";

export interface ObjectiveRecord extends SdkObjectiveRecord {
  readonly [key: string]: unknown;
  /** 기존 기록의 순서 값 — 키보드 포커스 순환 등 읽기 소비자용으로 보존한다(수동 재배치 쓰기 경로 없음). */
  readonly order?: number;
}

export interface ObjectiveRecordCreateInput extends SdkObjectiveRecordCreateInput {
  readonly [key: string]: unknown;
}

export interface ObjectiveRecordPatchInput extends SdkObjectiveRecordPatchInput {
  readonly [key: string]: unknown;
}

export interface ObjectiveRecordsStore {
  list(): readonly ObjectiveRecord[];
  listByTheater(theaterId: string): readonly ObjectiveRecord[];
  get(id: string): ObjectiveRecord | null;
  getChild(id: string): { readonly parent: ObjectiveRecord; readonly child: ChildSession } | null;
  listChildren(parentId: string): readonly ChildSession[];
  createChild(input: { readonly parentObjectiveId: string; readonly childSessionId: string; readonly [key: string]: unknown }): ObjectiveRecord;
  deleteChild(id: string, requesterPluginId?: string): boolean;
  create(input: ObjectiveRecordCreateInput): ObjectiveRecord;
  upsert(input: ObjectiveRecordCreateInput): ObjectiveRecord;
  /** keepTimestamps는 사람·에이전트 활동이 아닌 기동 복원 정규화용이다 — 부모·자식의 ts를 그대로 둔다. */
  patch(id: string, input: ObjectiveRecordPatchInput, options?: { readonly keepTimestamps?: boolean }): ObjectiveRecord | null;
  delete(id: string): boolean;
  replace(nodes: readonly ObjectiveRecord[]): void;
}

export const DELETION_GRACE_MS = 8000;

export interface ObjectiveSanitizeOptions {
  readonly sensitiveFields?: readonly string[];
  /** 보관함 표시용 이름만 추가 허용한다. provider 세션 id·경로 허용목록은 바꾸지 않는다. */
  readonly includeSessionNames?: boolean;
}

const FIXED_SENSITIVE_OBJECTIVE_FIELDS = new Set([
  "canonicalCwd",
  "cwd",
  "persona",
  "prompt",
  "providerSession",
  "subagentCalls",
  "ticket",
  "token",
  "toolAllowlist",
  "transcriptPath",
]);

export function createSanitizedOpDto(node: ObjectiveRecord, options: ObjectiveSanitizeOptions = {}): ObjectiveRecord {
  const keys = ["id", "commodoreId", "theaterId", "title", "order", "parentObjectiveId", "ts", "dormantBorn", "restoredDormant", "consoleUse", "computerUse", "labelSource", "session"];
  const fields = Object.fromEntries(keys.filter((key) => node[key] !== undefined).map((key) => [key, node[key]]));
  const executionMode = isExecutionMode(node.executionMode) ? node.executionMode : undefined;
  const sensitive = new Set([...FIXED_SENSITIVE_OBJECTIVE_FIELDS, ...(options.sensitiveFields ?? [])]);
  return { ...sanitizeChildPayload(fields, sensitive, options),
    ...(executionMode ? { executionMode } : {}),
    ...(node.sessions ? { sessions: node.sessions.map((child) => ({ ...sanitizeChildPayload(child, sensitive, options), id: child.id, ts: child.ts })) } : {}),
  } as ObjectiveRecord;
}

// resume 라우트가 현재 지원하는 provider/sessionId 최소형과 동일하게 판정한다.
// 제거된 provider의 durable payload는 보존하되, 실행 불가능한 Resume 표면은 노출하지 않는다.
function sanitizeChildPayload(input: Record<string, unknown>, sensitiveFields: ReadonlySet<string>, options: ObjectiveSanitizeOptions): Record<string, unknown> {
  const payload = sanitizeRecord(input, new Set([...sensitiveFields, "providerTitle"]));
  if (isRecord(payload.session)) {
    const session = payload.session;
    payload.session = {
      ...(session.harness === "claude-code" ? { harness: "claude-code" } : {}),
      ...(typeof session.model === "string" ? { model: session.model } : {}),
      ...(typeof session.effort === "string" ? { effort: session.effort } : {}),
      ...(options.includeSessionNames && typeof session.sessionName === "string" ? { sessionName: session.sessionName } : {}),
    };
  }
  delete payload.resumeAvailable;
  if (isResumableSession(input.session)) payload.resumeAvailable = true;
  return payload;
}

function isResumableSession(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return value.harness === "claude-code" && typeof value.id === "string" && value.id.length > 0;
}

function sanitizeRecord(value: Record<string, unknown>, sensitiveFields: ReadonlySet<string>): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (sensitiveFields.has(key)) continue;
    output[key] = sanitizeValue(item, sensitiveFields);
  }
  return output;
}

function sanitizeValue(value: unknown, sensitiveFields: ReadonlySet<string>): unknown {
  if (Array.isArray(value)) return value.map((item) => sanitizeValue(item, sensitiveFields));
  if (!isRecord(value)) return value;
  return sanitizeRecord(value, sensitiveFields);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

import crypto from "node:crypto";

export interface ObjectiveRecordsStoreDeps {
  readonly now?: () => number;
  readonly resolveCreation?: (input: ObjectiveRecordCreateInput) => { readonly commodoreId: string; readonly cwd: string };
  readonly isReserved?: (id: string) => boolean;
  readonly assertRelationMutable?: (id: string) => void;
  readonly assertOwnerMutable?: (commodoreId: string) => void;
}

export function createObjectiveRecordsStore(deps: ObjectiveRecordsStoreDeps = {}): ObjectiveRecordsStore {
  const now = deps.now ?? Date.now;
  const nodes = new Map<string, ObjectiveRecord>();

  function list(): readonly ObjectiveRecord[] {
    return Array.from(nodes.values()).sort(compareObjectiveRecords);
  }

  function listByTheater(theaterId: string): readonly ObjectiveRecord[] {
    return list().filter((node) => node.theaterId === theaterId);
  }

  function getChild(id: string): { readonly parent: ObjectiveRecord; readonly child: ChildSession } | null {
    for (const parent of nodes.values()) {
      const child = parent.sessions?.find((candidate) => candidate.id === id);
      if (child) return { parent, child };
    }
    return null;
  }

  function listChildren(parentId: string): readonly ChildSession[] {
    return nodes.get(parentId)?.sessions ?? [];
  }

  /** 실행 라우트용 읽기 뷰이며 nodes 맵이나 영속 snapshot에는 넣지 않는다. */
  function projectChild(parent: ObjectiveRecord, child: ChildSession): ObjectiveRecord {
    const session = child.session;
    const name = session && typeof session === "object" && !Array.isArray(session) ? (session as Record<string, unknown>).sessionName : undefined;
    return { ...child, id: child.id, commodoreId: parent.commodoreId, cwd: parent.cwd, theaterId: parent.theaterId,
      title: typeof name === "string" && name.length > 0 ? name : child.id.slice(0, 8),
      parentObjectiveId: parent.id, ts: child.ts };

  }

  function get(id: string): ObjectiveRecord | null {
    const parent = nodes.get(id);
    if (parent) return parent;
    const found = getChild(id);
    return found ? projectChild(found.parent, found.child) : null;
  }

  function createChild(input: { readonly parentObjectiveId: string; readonly childSessionId: string; readonly [key: string]: unknown }): ObjectiveRecord {
    deps.assertRelationMutable?.(input.parentObjectiveId);
    deps.assertRelationMutable?.(input.childSessionId);
    const parent = nodes.get(input.parentObjectiveId);
    if (parent) deps.assertOwnerMutable?.(parent.commodoreId);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.childSessionId)) throw new Error("invalid_child_session_id");
    if (!parent || parent.id === input.childSessionId || getChild(parent.id)) throw new Error("invalid_parent_objectiveRecord");
    const existing = getChild(input.childSessionId);
    if (existing) {
      if (existing.parent.id !== parent.id) throw new Error("objectiveRecord_exists");
      return projectChild(existing.parent, existing.child);
    }
    if (nodes.has(input.childSessionId) || deps.isReserved?.(input.childSessionId)) throw new Error("objectiveRecord_exists");
    const at = now();
    const { parentObjectiveId: _parent, childSessionId, ...fields } = input;
    const child: ChildSession = { ...fields, id: childSessionId, [MESSAGE_CHANNEL_KNOWN_KEY]: true, ts: { createdAt: at, updatedAt: at } };
    nodes.set(parent.id, { ...parent, sessions: [...(parent.sessions ?? []), child], ts: { ...parent.ts, updatedAt: at } });
    return projectChild(nodes.get(parent.id)!, child);
  }

  function deleteChild(id: string, requesterPluginId?: string): boolean {
    const found = getChild(id);
    if (!found) return false;
    deps.assertOwnerMutable?.(found.parent.commodoreId);
    deps.assertRelationMutable?.(found.parent.id);
    deps.assertRelationMutable?.(id);
    if (requesterPluginId) {
      const by = readObjectiveLaunchSource(found.parent.launchedBy);
      if (by?.kind !== "feature" || by.featureId !== requesterPluginId) throw new Error("child_delete_forbidden");
    }
    const at = now();
    const { sessions: _removed, ...rest } = found.parent;
    const remaining = found.parent.sessions!.filter((child) => child.id !== id);
    nodes.set(found.parent.id, { ...rest, ...(remaining.length ? { sessions: remaining } : {}), ts: { ...found.parent.ts, updatedAt: at } });
    return true;
  }

  function create(input: ObjectiveRecordCreateInput): ObjectiveRecord {
    const id = input.id ?? crypto.randomUUID();
    if (nodes.has(id) || getChild(id) || deps.isReserved?.(id)) throw new Error("objectiveRecord_exists");
    deps.assertOwnerMutable?.(input.commodoreId);
    const node = normalizeCreateInput({ ...input, ...deps.resolveCreation?.(input) }, id, now());
    nodes.set(node.id, node);
    return node;
  }

  function upsert(input: ObjectiveRecordCreateInput): ObjectiveRecord {
    const existing = input.id ? nodes.get(input.id) : null;
    if (!existing) return create(input);
    deps.assertOwnerMutable?.(existing.commodoreId);
    const updated = normalizePatch(existing, input, now());
    nodes.set(existing.id, updated);
    return updated;
  }

  function patch(id: string, input: ObjectiveRecordPatchInput, options?: { readonly keepTimestamps?: boolean }): ObjectiveRecord | null {
    const owner = get(id)?.commodoreId;
    if (owner) deps.assertOwnerMutable?.(owner);
    const existing = nodes.get(id);
    if (!existing) {
      const found = getChild(id);
      if (!found) return null;
      const at = now();
      const child = { ...patchedFields(found.child, input), id, ts: options?.keepTimestamps ? found.child.ts : { ...found.child.ts, updatedAt: at } };
      nodes.set(found.parent.id, { ...found.parent, sessions: found.parent.sessions!.map((candidate) => candidate.id === id ? child : candidate), ts: options?.keepTimestamps ? found.parent.ts : { ...found.parent.ts, updatedAt: at } });
      return projectChild(nodes.get(found.parent.id)!, child);
    }
    const updated = normalizePatch(existing, input, options?.keepTimestamps ? existing.ts.updatedAt : now());
    nodes.set(id, updated);
    return updated;
  }

  function deleteNode(id: string): boolean {
    if (getChild(id)) return deleteChild(id);
    if (!nodes.has(id)) return false;
    deps.assertOwnerMutable?.(nodes.get(id)!.commodoreId);
    nodes.delete(id);
    return true;
  }

  function replace(nextNodes: readonly ObjectiveRecord[]): void {
    nodes.clear();
    const validNodes = sanitizeReplacementNodes(nextNodes);
    const used = new Set(validNodes.map((node) => node.id));
    for (const node of validNodes) {
      const sessions = (node.sessions ?? []).filter((child) => {
        if (used.has(child.id)) return false;
        used.add(child.id);
        return true;
      });
      const { sessions: _unverified, ...rest } = node;
      nodes.set(node.id, { ...rest, ...(sessions.length ? { sessions } : {}) });
    }
  }

  return { list, listByTheater, get, getChild, listChildren, createChild, deleteChild, create, upsert, patch, delete: deleteNode, replace };
}

function normalizeCreateInput(input: ObjectiveRecordCreateInput, id: string, timestamp: number): ObjectiveRecord {
  const { createdAt, sourceObjectiveId: _source, ...fields } = input;
  return { ...fields, id, [MESSAGE_CHANNEL_KNOWN_KEY]: true, title: input.title.trim() || "Untitled Objective", ts: { createdAt: createdAt ?? timestamp, updatedAt: timestamp } };
}
function patchedFields<T extends { readonly id: string }>(existing: T, input: Record<string, unknown>): T & Record<string, unknown> {
  const fields = { ...existing } as T & Record<string, unknown>;
  if (input.id === existing.id) for (const key of EXECUTION_FIELDS) if (!(key in input)) delete fields[key];
  return { ...fields, ...input };
}
function normalizePatch(existing: ObjectiveRecord, input: ObjectiveRecordPatchInput, timestamp: number): ObjectiveRecord {
  const title = input.title?.trim();
  return { ...patchedFields(existing, input),
    id: existing.id, commodoreId: existing.commodoreId, cwd: existing.cwd, theaterId: existing.theaterId,
    ...(title !== undefined ? { title: title || existing.title } : {}),
    ts: { ...existing.ts, updatedAt: timestamp },
  };
}

function compareObjectiveRecords(a: ObjectiveRecord, b: ObjectiveRecord): number {
  if (a.order !== undefined && b.order !== undefined) return a.order - b.order || a.ts.createdAt - b.ts.createdAt || a.id.localeCompare(b.id);
  if (a.order !== undefined) return -1;
  if (b.order !== undefined) return 1;
  return a.ts.createdAt - b.ts.createdAt || a.id.localeCompare(b.id);
}

function sanitizeReplacementNodes(nextNodes: readonly ObjectiveRecord[]): readonly ObjectiveRecord[] {
  const seen = new Set<string>();
  const result: ObjectiveRecord[] = [];
  for (const node of nextNodes) {
    if (!seen.has(node.id)) {
      seen.add(node.id);
      result.push(node);
    }
  }
  return result;
}

import type http from "node:http";

import type { ApiCatalogEntry } from "@fleet-console/infra/http/catalog";

import type { DeferredDeletionReceipt } from "../../../workspace/host/deferred-deletion.js";


export interface ObjectiveRecordsRouterDeps {
  readonly store: ObjectiveRecordsStore;
  readonly isAuthorized: (req: http.IncomingMessage) => boolean;
  readonly readJsonBody: <T>(req: http.IncomingMessage) => Promise<T | null>;
  readonly writeJson: (res: http.ServerResponse, status: number, payload: unknown) => void;
  readonly persist: () => void;
  readonly deleteObjective: (id: string) => DeferredDeletionReceipt | null;
  readonly isPendingDeletion?: (id: string) => boolean;
  readonly publishRenameEvent?: (event: ObjectiveRenameEvent) => void;
  readonly broadcastObjectiveChanged?: (node: ObjectiveRecord) => void;
  // 요청도 함께 넘긴다 — 구독자가 어느 리스너에서 왔는지에 따라 받을 이벤트가 갈린다.
  readonly subscribeObjectiveSse?: (req: http.IncomingMessage, res: http.ServerResponse) => void;
  readonly sensitiveFields?: readonly string[];
  readonly executionModeOf?: (objectiveId: string) => ExecutionMode | undefined;
  /** 새로 만든 목표의 보드를 세운다 — 방식이 정해지지 않은 채 옛 목표로 읽히지 않게 한다. */
  readonly onCreated?: (objectiveId: string) => void;
  readonly resolveLaunchCatalog?: () => Promise<{ readonly plugins: readonly ObjectiveCatalogPlugin[] }>;
}

export type ObjectiveRecordsRouter = (ctx: { readonly req: http.IncomingMessage; readonly res: http.ServerResponse; readonly pathname: string }) => Promise<boolean>;

type ObjectiveRenameEvent = {
  readonly objectiveId: string;
  readonly pluginId: string | null;
  readonly type: string;
  readonly title: string;
  readonly previousTitle: string;
};

type CreateObjectiveBody = Partial<ObjectiveRecordCreateInput>;
type PatchObjectiveBody = {
  readonly title?: unknown;
};

export const OBJECTIVE_RECORDS_API_CATALOG: readonly ApiCatalogEntry[] = [
  { method: "GET", path: "/api/v1/objectives/records", summary: "List Objectives.", category: "Objectives", gate: "loopback", transport: "http" },
  { method: "POST", path: "/api/v1/objectives/records", summary: "Create an Objective.", category: "Objectives", gate: "origin-write", transport: "http" },
  { method: "GET", path: "/api/v1/objectives/records/:objectiveId", summary: "Get an Objective.", category: "Objectives", gate: "loopback", transport: "http" },
  { method: "PATCH", path: "/api/v1/objectives/records/:objectiveId", summary: "Update an Objective.", category: "Objectives", gate: "origin-write", transport: "http" },
  { method: "DELETE", path: "/api/v1/objectives/records/:objectiveId", summary: "Delete an Objective.", category: "Objectives", gate: "origin-write", transport: "http" },
  { method: "GET", path: "/api/v1/objectives/records/catalog", summary: "List available Objective launch kinds.", category: "Objectives", gate: "loopback", transport: "http" },
  { method: "GET", path: "/api/v1/objectives/events", summary: "Stream Objective changes.", category: "Objectives", gate: "loopback", transport: "sse" },
];

export function createObjectiveRecordsRouter(deps: ObjectiveRecordsRouterDeps): ObjectiveRecordsRouter {
  return async ({ req, res, pathname }) => {
    if (pathname === "/api/v1/objectives/records") {
      await handleCollection(req, res, deps);
      return true;
    }
    if (pathname === "/api/v1/objectives/records/catalog") {
      if (req.method !== "GET") {
        deps.writeJson(res, 405, { error: "Method not allowed" });
        return true;
      }
      deps.writeJson(res, 200, deps.resolveLaunchCatalog ? await deps.resolveLaunchCatalog() : { plugins: [] });
      return true;
    }
    if (pathname === "/api/v1/objectives/events") {
      if (req.method !== "GET") {
        deps.writeJson(res, 405, { error: "Method not allowed" });
        return true;
      }
      deps.subscribeObjectiveSse?.(req, res);
      return true;
    }
    const itemMatch = pathname.match(/^\/api\/v1\/objectives\/records\/([^/]+)$/);
    if (itemMatch) {
      await handleItem(req, res, decodeURIComponent(itemMatch[1] ?? ""), deps);
      return true;
    }
    return false;
  };
}

async function handleCollection(req: http.IncomingMessage, res: http.ServerResponse, deps: ObjectiveRecordsRouterDeps): Promise<void> {
  if (req.method === "GET") {
    const theaterId = readRequestUrl(req).searchParams.get("theaterId");
    const nodes = theaterId ? deps.store.listByTheater(theaterId) : deps.store.list();
    deps.writeJson(res, 200, { objectiveRecords: nodes.map((node) => sanitizeObjectiveRecord(node, deps)) });
    return;
  }
  if (req.method !== "POST") {
    deps.writeJson(res, 405, { error: "Method not allowed" });
    return;
  }
  if (!deps.isAuthorized(req)) {
    deps.writeJson(res, 401, { error: "unauthorized" });
    return;
  }
  const body = await deps.readJsonBody<CreateObjectiveBody>(req);
  if (!body || typeof body.commodoreId !== "string" || typeof body.theaterId !== "string" || typeof body.title !== "string") {
    deps.writeJson(res, 400, { error: "invalid_objectiveRecord" });
    return;
  }
  if (typeof body.id === "string" && deps.isPendingDeletion?.(body.id)) {
    deps.writeJson(res, 409, { error: "pending_deletion" });
    return;
  }
  try {
    const fields = httpExecutionFields(body);
    const hasSession = isRecord(fields.session);
    const node = deps.store.create({
      id: typeof body.id === "string" ? body.id : undefined,
      commodoreId: body.commodoreId as string,
      theaterId: body.theaterId,
      title: body.title,
      ...fields,
      // 세션 없이 만든 목표(컴패니언 등)도 첫 구상·개시를 지날 수 있게 기본 휴면 에이전트 세션을 채운다.
      ...(!hasSession ? { session: { harness: "claude-code" }, ...(fields.dormantBorn === undefined ? { dormantBorn: true } : {}) } : {}),
      launchedBy: OBJECTIVES_LAUNCH_SOURCE,
    });
    deps.persist();
    deps.onCreated?.(node.id);
    deps.broadcastObjectiveChanged?.(node);
    deps.writeJson(res, 201, { objectiveRecord: sanitizeObjectiveRecord(node, deps) });
  } catch (error) {
    deps.writeJson(res, 400, { error: error instanceof Error ? error.message : "invalid_objectiveRecord" });
  }
}

async function handleItem(req: http.IncomingMessage, res: http.ServerResponse, id: string, deps: ObjectiveRecordsRouterDeps): Promise<void> {
  if (req.method === "GET") {
    const node = deps.store.get(id);
    deps.writeJson(res, node ? 200 : 404, node ? { objectiveRecord: sanitizeObjectiveRecord(node, deps) } : { error: "objectiveRecord_not_found" });
    return;
  }
  if (req.method !== "PATCH" && req.method !== "DELETE") {
    deps.writeJson(res, 405, { error: "Method not allowed" });
    return;
  }
  if (!deps.isAuthorized(req)) {
    deps.writeJson(res, 401, { error: "unauthorized" });
    return;
  }
  if (req.method === "DELETE") {
    if (deps.store.getChild(id)) {
      deps.writeJson(res, 403, { error: "child_delete_requires_plugin" });
      return;
    }
    const deletion = deps.deleteObjective(id);
    deps.writeJson(res, 200, { ok: true, deletion });
    return;
  }
  const body = await deps.readJsonBody<PatchObjectiveBody>(req);
  if (!body) {
    deps.writeJson(res, 400, { error: "invalid_objectiveRecord_patch" });
    return;
  }
  if (deps.store.getChild(id) && Object.keys(body).some((key) => !HTTP_EXECUTION_FIELDS.includes(key))) {
    deps.writeJson(res, 400, { error: "invalid_child_patch" });
    return;
  }
  try {
    const previousNode = typeof body.title === "string" ? deps.store.get(id) : null;
    const node = deps.store.patch(id, {
      ...(typeof body.title === "string" ? { title: body.title } : {}),
      ...httpExecutionFields(body),
    });
    if (!node) {
      deps.writeJson(res, 404, { error: "objectiveRecord_not_found" });
      return;
    }
    deps.persist();
    // 사용자 개시 rename(HTTP PATCH의 title)은 텍스트 변경 여부와 무관하게 rename 이벤트를 발행한다.
    // 같은 텍스트로 커밋해도 사용자가 이름을 "확정"한 것이므로 terminal 구독자가 labelSource를 user로 무장해야 한다.
    // 빈 텍스트는 reset(title:"")으로 발행해 기본 표시명 복원 + auto 재활성을 유도한다.
    if (previousNode && typeof body.title === "string") {
      deps.publishRenameEvent?.({
        objectiveId: node.id,
        pluginId: null,
        type: "agent",
        title: body.title.trim() === "" ? "" : node.title,
        previousTitle: previousNode.title,
      });
    }
    deps.broadcastObjectiveChanged?.(deps.store.get(deps.store.getChild(id)?.parent?.id ?? id) ?? node);
    deps.writeJson(res, 200, { objectiveRecord: sanitizeObjectiveRecord(node, deps) });
  } catch (error) {
    deps.writeJson(res, 400, { error: error instanceof Error ? error.message : "invalid_objectiveRecord_patch" });
  }
}

function sanitizeObjectiveRecord(node: ObjectiveRecord, deps: ObjectiveRecordsRouterDeps): ObjectiveRecord {
  const sanitized = createSanitizedOpDto(node, { sensitiveFields: deps.sensitiveFields ?? [] });
  const executionMode = deps.executionModeOf?.(node.id) ?? sanitized.executionMode;
  return executionMode && sanitized.executionMode !== executionMode ? { ...sanitized, executionMode } : sanitized;
}

function readRequestUrl(req: http.IncomingMessage): URL {
  return new URL(req.url ?? "/", "http://127.0.0.1");
}

