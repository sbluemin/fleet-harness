import type http from "node:http";

import type { HttpPort, HttpSecurityPort } from "@fleet-console/infra/http/host-ports";
import type { RouteHandler } from "@fleet-console/infra/http/routing";
import { z } from "zod";

import {
  TASKFORCE_AT_FLEET,
  TASKFORCE_MOVED,
  TASKFORCE_ROUTE_NAMES,
  type TaskforceJudgingStatus,
  type TaskforcePluginReference,
  type TaskforceState,
} from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import {
  taskforceContinueSchema,
  taskforceCreateSchema,
  taskforceIdOnlySchema,
  taskforceImageQuerySchema,
  taskforceMembersAddSchema,
  taskforceMembersRemoveSchema,
  taskforcePostSchema,
  taskforceReadSchema,
  taskforceUpdateSchema,
} from "../schemas/taskforce.js";
import { safeErrorCode, TaskforceStoreError } from "../errors.js";
import type { TaskforceStore } from "./store.js";

/**
 * TaskForce 라우트 — 사령관 라우트와 같은 문법이다. 사람 화면이 부르는 POST + JSON이
 * 주이고 이미지 사본 읽기만 GET이며, 같은 origin의 Console만 지난다. 화면은 응답이
 * 아니라 `commodore` 채널의 `taskforce-*` 사건으로 갱신되므로 응답은 확인용이다.
 *
 * TF는 삭제할 때까지 대화할 수 있다. 연쇄 제한의 멈춤·계속은 별도로 다룬다.
 */

export interface TaskforceRoute {
  readonly name: string;
  readonly method: "GET" | "POST";
  readonly summary: string;
  readonly handler: RouteHandler;
}

export interface TaskforceRouteContext {
  readonly host: { readonly http: HttpPort; readonly security: HttpSecurityPort };
}

export interface TaskforceRouteHooks {
  /** 아는 사령관인가 — 성원 검증이 여기에 기대어 선다. 없으면 모양만 검사한다. */
  readonly isKnownCommodore?: (commodoreId: string) => boolean;
  /** 전역 설치 플러그인 조회 — 설치된 플러그인만 참조로 허용한다. 없으면 플러그인 참조를 거절한다. */
  readonly resolveGlobalPlugin?: (pluginId: string) => { readonly id: string; readonly label: string } | null;
  /** TF가 지워진 뒤 부르는 조합의 뒷정리 — 사이드바 순서·섹션 소속에서 id를 뺀다. */
  readonly onDeleted?: (taskforceId: string) => void;
  /** 함대의 방은 함대 콘솔에만 있다. */
  readonly fleet?: {
    /** 다른 머신의 사령관을 새 성원으로 들일 수 있는가. 그 머신이 방을 알아야 한다. */
    readonly canJoin: (commodoreId: string) => boolean;
    /** 함대에 든 머신이라 여기서는 방을 만들지 않는다. */
    readonly createsAtFleet: () => boolean;
    /** 함대 콘솔로 옮긴 방인가. */
    readonly isMoved: (taskforceId: string) => boolean;
    /** 다른 머신에 사는 사령관의 이름. */
    readonly names: () => Readonly<Record<string, string>>;
  };
}

export function createTaskforceRoutes(
  ctx: TaskforceRouteContext,
  store: TaskforceStore,
  hooks: TaskforceRouteHooks = {},
): readonly TaskforceRoute[] {
  const json = <S extends z.ZodTypeAny>(schema: S, run: (body: z.output<S>, req: http.IncomingMessage) => Promise<unknown> | unknown): RouteHandler => async ({ req, res }) => {
    if (req.method !== "POST") { ctx.host.http.writeJson(res, 405, { error: "method_not_allowed" }); return true; }
    if (!ctx.host.security.isTerminalAuthorized(req)) { ctx.host.http.writeJson(res, 401, { error: "unauthorized" }); return true; }
    const body = await ctx.host.http.readJsonBody<unknown>(req);
    const parsed = schema.safeParse(body ?? {});
    if (!parsed.success) { ctx.host.http.writeJson(res, 400, { error: "invalid_request" }); return true; }
    try {
      const value = await run(parsed.data, req);
      ctx.host.http.writeJson(res, 200, value ?? { ok: true });
    } catch (error) { fail(res, error); }
    return true;
  };
  const fail = (res: http.ServerResponse, error: unknown) => {
    if (error instanceof TaskforceStoreError) {
      const status = error.code === "unknown_taskforce" ? 404
        : error.code === "invalid_request" ? 400
        : error.code === TASKFORCE_MOVED || error.code === TASKFORCE_AT_FLEET ? 409
        : 500;
      ctx.host.http.writeJson(res, status, error.details ? { error: error.code, details: error.details } : { error: error.code });
      return;
    }
    const code = error instanceof Error ? error.message : "taskforce_failed";
    ctx.host.http.writeJson(res, 500, { error: safeErrorCode(code, "taskforce_failed") });
  };
  const known = (commodoreId: string): void => {
    if (hooks.isKnownCommodore && !hooks.isKnownCommodore(commodoreId)) throw new TaskforceStoreError("invalid_request");
  };
  const joins = (commodoreId: string): void => {
    known(commodoreId);
    if (hooks.fleet && !hooks.fleet.canJoin(commodoreId)) throw new TaskforceStoreError("invalid_request");
  };
  const read = (taskforceId: string) => {
    const state = store.read(taskforceId);
    if (!state) throw new TaskforceStoreError(hooks.fleet?.isMoved(taskforceId) ? TASKFORCE_MOVED : "unknown_taskforce");
    return state;
  };
  /** 읽을 때의 판단 스냅샷 — 사건과 같은 모양에서 `op`만 뺀다. 아직 판단이 없으면 빈 모습이다. */
  const judgingOf = (state: TaskforceState): TaskforceJudgingStatus => state.judging
    ? {
      taskforceId: state.id,
      judging: state.chain.paused ? [] : [...state.judging.judging],
      ...(state.judging.reviewing ? { reviewing: state.chain.paused ? [] : [...state.judging.reviewing] } : {}),
      outcomes: { ...state.judging.outcomes }, at: state.judging.at,
    }
    : { taskforceId: state.id, judging: [], outcomes: {}, at: 0 };

  const image: RouteHandler = ({ req, res }) => {
    if (req.method !== "GET") { ctx.host.http.writeJson(res, 405, { error: "method_not_allowed" }); return true; }
    if (!ctx.host.security.isTerminalAuthorized(req)) { ctx.host.http.writeJson(res, 401, { error: "unauthorized" }); return true; }
    const parsed = taskforceImageQuerySchema.safeParse(Object.fromEntries(new URL(req.url ?? "/", "http://localhost").searchParams));
    if (!parsed.success) { ctx.host.http.writeJson(res, 400, { error: "invalid_request" }); return true; }
    const { taskforceId, seq, imageId } = parsed.data;
    const found = store.readImage(taskforceId, seq, imageId);
    if (!found) { ctx.host.http.writeJson(res, 404, { error: "attachment_not_found" }); return true; }
    res.writeHead(200, { "Content-Type": found.mime, "Content-Length": found.bytes.byteLength, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    res.end(found.bytes);
    return true;
  };

  return [
    { name: TASKFORCE_ROUTE_NAMES.list, method: "POST", summary: "List TaskForces with their last ledger preview.", handler: json(z.object({}).strict(), () => {
      const farNames = hooks.fleet?.names() ?? {};
      return { taskforces: store.list(), ...(Object.keys(farNames).length ? { farNames } : {}) };
    }) },
    { name: TASKFORCE_ROUTE_NAMES.create, method: "POST", summary: "Create a TaskForce with at least two Commodores and optionally ask a first question.", handler: json(taskforceCreateSchema, (input, req) => {
      if (hooks.fleet?.createsAtFleet()) throw new TaskforceStoreError(TASKFORCE_AT_FLEET);
      for (const member of input.members) joins(member);
      const clientSendId = z.uuid().safeParse(req.headers?.["x-fleet-client-send"]).data;
      const { state, ...entries } = store.create(input, clientSendId);
      return { taskforce: state, ...entries };
    }) },
    { name: TASKFORCE_ROUTE_NAMES.read, method: "POST", summary: "Read a TaskForce with a page of its ledger, newest last.", handler: json(taskforceReadSchema, ({ taskforceId, limit, before }) => {
      const taskforce = read(taskforceId);
      return { taskforce, judging: judgingOf(taskforce), ...store.readLedger(taskforceId, { ...(limit !== undefined ? { limit } : {}), ...(before !== undefined ? { before } : {}) }) };
    }) },
    { name: TASKFORCE_ROUTE_NAMES.post, method: "POST", summary: "Post the person's utterance to a TaskForce.", handler: json(taskforcePostSchema, ({ taskforceId, text, mentions = [], replyTo, supersedes, images = [], contextReferences = [] }, req) => {
      const clientSendId = z.uuid().safeParse(req.headers?.["x-fleet-client-send"]).data;
      read(taskforceId);
      for (const member of mentions) known(member);
      const seenPlugins = new Set<string>();
      const resolvedContextReferences: TaskforcePluginReference[] = [];
      for (const ref of contextReferences) {
        const resolved = hooks.resolveGlobalPlugin?.(ref.id) ?? null;
        if (!resolved) throw new TaskforceStoreError("invalid_request");
        if (seenPlugins.has(resolved.id)) continue;
        seenPlugins.add(resolved.id);
        resolvedContextReferences.push({ kind: "plugin", id: resolved.id, label: resolved.label.slice(0, 200) });
      }
      const decoded = images.map((image) => {
        let bytes: Buffer;
        try { bytes = Buffer.from(image.dataBase64, "base64"); }
        catch { throw new TaskforceStoreError("invalid_request"); }
        if (!bytes.byteLength) throw new TaskforceStoreError("invalid_request");
        return { name: image.name, mime: image.mime, bytes };
      });
      // 이미지 사본을 먼저 땅에 두고 원장을 덧붙인다 — seq가 어긋나면(같은 TF의 동시 post)
      // 사본 디렉터리를 실제 seq로 옮기고, append가 거절하면 우리가 둔 파일만 거둔다.
      const provisional = seqOf(store, taskforceId) + 1;
      const saved = decoded.length ? store.saveImages(taskforceId, provisional, decoded) : [];
      try {
        const { state, entry } = store.append(taskforceId, {
          speaker: { kind: "person" }, text, mentions,
          ...(replyTo !== undefined ? { replyTo } : {}),
          ...(supersedes !== undefined ? { supersedes } : {}),
          ...(saved.length ? { images: saved } : {}),
          ...(resolvedContextReferences.length ? { contextReferences: resolvedContextReferences } : {}),
        }, clientSendId);
        if (saved.length && entry.seq !== provisional) store.moveImages(taskforceId, provisional, entry.seq);
        return { taskforce: state, entry };
      } catch (error) {
        if (saved.length) store.removeImages(taskforceId, provisional, saved.map((image) => image.id));
        throw error;
      }
    }) },
    { name: TASKFORCE_ROUTE_NAMES.update, method: "POST", summary: "Rename a TaskForce, rewrite its topic, or set its discussion turn limit (15, 25, or null for no limit).", handler: json(taskforceUpdateSchema, ({ taskforceId, name, topic, chainLimit }) => {
      read(taskforceId);
      return { taskforce: store.update(taskforceId, { ...(name !== undefined ? { name } : {}), ...(topic !== undefined ? { topic } : {}), ...(chainLimit !== undefined ? { chainLimit } : {}) }) };
    }) },
    { name: TASKFORCE_ROUTE_NAMES.addMembers, method: "POST", summary: "Add Commodores to a TaskForce; a member-added system entry is appended.", handler: json(taskforceMembersAddSchema, ({ taskforceId, commodoreIds }) => {
      read(taskforceId);
      for (const member of commodoreIds) joins(member);
      return { taskforce: store.addMembers(taskforceId, commodoreIds) };
    }) },
    { name: TASKFORCE_ROUTE_NAMES.removeMembers, method: "POST", summary: "Remove a Commodore from a TaskForce; a member-removed system entry is appended.", handler: json(taskforceMembersRemoveSchema, ({ taskforceId, commodoreId }) => {
      read(taskforceId);
      return { taskforce: store.removeMember(taskforceId, commodoreId) };
    }) },
    { name: TASKFORCE_ROUTE_NAMES.continue, method: "POST", summary: "Resume a paused TaskForce and deliver its outstanding mentions once.", handler: json(taskforceContinueSchema, ({ taskforceId, pauseSeq }) => {
      // 다른 곳에서 먼저 이어 간 정지는 그대로 두고, 늦은 화면이 이미 처리됐음을 말하게 표시한다.
      const before = read(taskforceId);
      const taskforce = store.continue(taskforceId, pauseSeq);
      return { taskforce, ...(taskforce.lastSeq === before.lastSeq ? { repeated: true } : {}) };
    }) },
    { name: TASKFORCE_ROUTE_NAMES.delete, method: "POST", summary: "Permanently delete a TaskForce and its ledger.", handler: json(taskforceIdOnlySchema, ({ taskforceId }) => {
      read(taskforceId);
      store.delete(taskforceId);
      try { hooks.onDeleted?.(taskforceId); }
      catch (error) { console.warn(`[objectives] taskforce sidebar cleanup failed: ${error instanceof Error ? error.message : String(error)}`); }
      return { deleted: taskforceId };
    }) },
    { name: TASKFORCE_ROUTE_NAMES.image, method: "GET", summary: "Read a preserved TaskForce ledger image by TaskForce, entry seq and image id.", handler: image },
  ];
}

/** 다음 seq를 미리 읽는다 — 이미지 사본을 원장 append 전에 땅에 두기 위해서다. */
function seqOf(store: TaskforceStore, taskforceId: string): number {
  return store.read(taskforceId)?.lastSeq ?? 0;
}
