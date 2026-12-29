import { createSendReceipts, ReceiptConflict, receiptQuery } from "../../execution/host/send-receipts.js";
import { SEND_RECEIPT_PATH } from "@fleet-console/protocol/features/execution/shared/send-receipt";
import { inputIssues } from "../../execution/shared/tools.js";
import fs from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import type http from "node:http";
import { pipeline } from "node:stream/promises";

import type { ObjectivesFeatureDeps } from "./deps.js";
import type { RouteHandler } from "@fleet-console/infra/http/routing";
import { z } from "zod";

import { computerReferenceAllowed, toolReferenceSchema, tabReferenceSchema } from "../../execution/host/composer-tools.js";
import { createObjectiveActions } from "./actions.js";
import { attachmentName, imageInfo, MAX_ATTACHMENT_BYTES } from "./attachments.js";
import { MAX_LAUNCH_ATTACHMENTS_PER_LAUNCH } from "../../execution/host/agent/launch-attachments.js";
import { createLaunchService, type LaunchService } from "./launch.js";
import type { PrStatusService } from "./pr-status.js";
import { encodeSharedFilename, inspectShared, isSharedText, isUnsafeSharedPath, listSharedFolder, openSharedFile, sameSharedFile, SHARED_HEAD_BYTES, UnknownSharedFile } from "./shared-folder.js";
import { ObjectiveStoreError, type ObjectiveStore } from "./store.js";
import { SHARED_FOLDER_LIMITS, type SharedFileChunk, type SharedFolderList } from "@fleet-console/protocol/features/objectives/shared/shared-folder";
import { ObjectiveArchiveError } from "../../workspace/host/objective-archive-storage.js";
import { MAX_COMPOSER_CONTEXT_REFERENCES } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import { MAX_CONSULTATION_TEXT, MAX_CONTEXT, MAX_RETURN_ANNOTATION, OBJECTIVE_MODES_LIMIT, PERSON_HOLD_TARGETS, type ExecutionMode, type Objective, type ObjectiveModesResponse } from "@fleet-console/protocol/features/objectives/shared/types";
import {
  OBJECTIVE_PHONE_HANDOFF_COMMODORE_NAME_MAX_LENGTH,
  OBJECTIVE_PHONE_HANDOFF_TITLE_MAX_LENGTH,
  OBJECTIVE_PHONE_HANDOFF_VERSION,
  sanitizePhoneHandoffText,
} from "@fleet-console/protocol/features/objectives/shared/phone-handoff";
import { toolTitle, boardBrief, criterionAddSchema, criterionPatchSchema, followupSelectionSchema, memberAddSchema, memberPatchSchema, missionAddSchema, missionPatchSchema, patchObjectiveSchema } from "./schemas/types.js";

/**
 * 브라우저가 부르는 라우트. 전부 POST + JSON, 같은 origin 의 Console 만 지난다(`isTerminalAuthorized`).
 * 응답은 바뀐 항목 하나 — 화면은 응답이 아니라 `objectives:objective` 사건으로 갱신되므로 응답은 확인용이다.
 */

export interface ObjectiveRoute {
  readonly name: string;
  readonly method: "GET" | "POST";
  readonly summary: string;
  readonly handler: RouteHandler;
}

const ids = z.string().min(1).max(128);
// 말풍선 표시와 중복 방지에 같은 요청 키를 쓴다. 없거나 올바르지 않아도 본문의 전송 계약은 그대로다.
const sendId = z.uuid();
function sendCorrelation(req: http.IncomingMessage): { clientSendId?: string } {
  const clientSendId = sendId.safeParse(req.headers?.["x-fleet-client-send"]).data;
  return clientSendId ? { clientSendId } : {};
}
const language = z.enum(["en", "ko"]).optional();
const objectiveRef = z.object({ objectiveId: ids, language });
const missionRef = z.object({ objectiveId: ids, missionId: ids, language });
/** 사람이 지휘관에게 덧붙이는 말 — 구상·개시·스티어링이 같은 상한을 쓴다. */
const context = z.string().max(MAX_CONTEXT).optional();
const referenceLabel = { label: z.string().max(200).default("") };
const composerContextReferenceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("plugin"), id: z.string().min(1).max(256), ...referenceLabel }).strict(),
  toolReferenceSchema.extend(referenceLabel),
  tabReferenceSchema.extend(referenceLabel),
]);
const contextReferencesSchema = z.array(composerContextReferenceSchema).max(MAX_COMPOSER_CONTEXT_REFERENCES).optional();

export function createObjectiveRoutes(ctx: ObjectivesFeatureDeps, store: ObjectiveStore, launch: LaunchService = createLaunchService(ctx, store), prStatus?: PrStatusService): readonly ObjectiveRoute[] {
  const receipts = createSendReceipts(ctx.paths.consoleFile("objectivesSendReceipts"), "objectives");
  const actions = createObjectiveActions(ctx, store, launch, "human");
  const checkComputer = (req: http.IncomingMessage) => () => computerReferenceAllowed(ctx.composerTools, req);
  const { unlessBusy, steerable, edited } = actions;
  const json = <S extends z.ZodTypeAny>(schema: S, run: (body: z.output<S>, req: http.IncomingMessage) => Promise<unknown> | unknown, operation?: string): RouteHandler => async ({ req, res }) => {
    if (req.method !== "POST") { ctx.http.writeJson(res, 405, { error: "method_not_allowed" }); return true; }
    if (!ctx.security.isTerminalAuthorized(req)) { ctx.http.writeJson(res, 401, { error: "unauthorized" }); return true; }
    const body = await ctx.http.readJsonBody<unknown>(req);
    const parsed = schema.safeParse(body ?? {});
    if (!parsed.success) { ctx.http.writeJson(res, 400, { error: "invalid_request", issues: inputIssues(parsed.error.issues) }); return true; }
    try {
      const value = operation
        ? await receipts.send(req, operation, parsed.data, () => run(parsed.data, req), error => error instanceof ObjectiveStoreError)
        : await run(parsed.data, req);
      ctx.http.writeJson(res, 200, value ?? { ok: true });
    } catch (error) { fail(res, error); }
    return true;
  };
  const fail = (res: http.ServerResponse, error: unknown) => {
    if (error instanceof ReceiptConflict) { ctx.http.writeJson(res, 409, { error: error.message }); return; }
    if (error instanceof ObjectiveStoreError) { ctx.http.writeJson(res, ["unknown_objective", "unknown_mission", "unknown_member", "unknown_attachment", "unknown_criterion", "unknown_proposal", "unknown_followup", "unknown_evidence", "unknown_result", "unknown_consultation"].includes(error.code) ? 404 : ["invalid_context_reference", "plugin_not_found"].includes(error.code) ? 400 : 409, { error: error.code }); return; }
    if (error instanceof ObjectiveArchiveError) { ctx.http.writeJson(res, error.status, { error: error.message }); return; }
    const code = error instanceof Error ? error.message : "objective_failed";
    ctx.http.writeJson(res, 500, { error: code.length <= 64 && /^[a-z_]+$/.test(code) ? code : "objective_failed" });
  };
  const query = (req: http.IncomingMessage) => new URL(req.url ?? "/", "http://localhost").searchParams;
  /** 이미지 바이트를 한도까지 읽는다 — 넘으면 나머지는 흘려보내고 null. JSON 본문 한도(1MB)를 피하려고 원시 본문으로 받는다. */
  const readBytes = (req: http.IncomingMessage, limit: number): Promise<Buffer | null> => new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let over = false;
    req.on("data", (chunk: Buffer) => { total += chunk.length; if (total > limit) { over = true; chunks.length = 0; return; } if (!over) chunks.push(chunk); });
    req.on("end", () => resolve(over ? null : Buffer.concat(chunks)));
    req.on("error", reject);
  });

  // 메모 첨부 — 올리기(원시 이미지 바이트, 형식은 머리 바이트로 판정)·받기(id 로, 경로는 브라우저에 나가지 않는다)·지우기.
  const attachmentAdd: RouteHandler = async ({ req, res }) => {
    if (req.method !== "POST") { ctx.http.writeJson(res, 405, { error: "method_not_allowed" }); return true; }
    if (!ctx.security.isTerminalAuthorized(req)) { ctx.http.writeJson(res, 401, { error: "unauthorized" }); return true; }
    const params = query(req);
    const objectiveId = params.get("objectiveId");
    if (!objectiveId || objectiveId.length > 128) { ctx.http.writeJson(res, 400, { error: "invalid_request" }); return true; }
    try {
      const data = await readBytes(req, MAX_ATTACHMENT_BYTES);
      if (!data) { ctx.http.writeJson(res, 413, { error: "attachment_too_large" }); return true; }
      const info = imageInfo(data);
      if (!info) { ctx.http.writeJson(res, 415, { error: "attachment_type" }); return true; }
      // 첨부는 메모의 일부다 — 지휘관이 일하는 동안에도 받고, 지휘관이 있으면 「메모」 편집으로 쌓인다.
      const add = steerable(() => true, ({ objectiveId: target }: { objectiveId: string }) => store.attachmentAdd(target, { name: attachmentName(params.get("name"), info.type), type: info.type, data, ...(info.width ? { width: info.width } : {}), ...(info.height ? { height: info.height } : {}) }));
      const result = await add({ objectiveId });
      ctx.http.writeJson(res, 200, { objective: actions.markEdited(objectiveId, ["note"]), attachmentId: result.attachment.id });
    } catch (error) { fail(res, error); }
    return true;
  };
  const attachmentFile: RouteHandler = async ({ req, res }) => {
    if (req.method !== "GET") { ctx.http.writeJson(res, 405, { error: "method_not_allowed" }); return true; }
    if (!ctx.security.isTerminalAuthorized(req)) { ctx.http.writeJson(res, 401, { error: "unauthorized" }); return true; }
    const params = query(req);
    const found = store.find(params.get("objectiveId") ?? "");
    const attachment = found?.attachments?.find((entry) => entry.id === params.get("attachmentId"));
    if (!found || !attachment) { ctx.http.writeJson(res, 404, { error: "unknown_attachment" }); return true; }
    try {
      const data = await fs.promises.readFile(store.attachmentPath(found, attachment));
      res.writeHead(200, { "Content-Type": attachment.type, "Content-Length": data.length, "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Cache-Control": "private, max-age=3600", "Content-Security-Policy": "default-src 'none'" });
      res.end(data);
    } catch { ctx.http.writeJson(res, 404, { error: "unknown_attachment" }); }
    return true;
  };

  /**
   * 봉인한 동영상 — 재생기는 앞머리와 뒤쪽 색인을 따로 청하므로 Range를 받는다(iOS는 206이 아니면 재생하지 않는다). 연 파일 하나에서만
   * 흘려보내고, 크기가 기록과 다르면 바뀐 파일로 보고 내보내지 않는다.
   */
  const sendVideo = async (req: http.IncomingMessage, res: http.ServerResponse, { file, video }: NonNullable<ReturnType<ObjectiveStore["sealedVideo"]>>, download: boolean): Promise<void> => {
    const handle = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    let streaming = false;
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.nlink !== 1 || stat.size !== video.bytes) throw new ObjectiveStoreError("invalid_evidence");
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
      const suffix = range && !range[1] && range[2] ? Number(range[2]) : null;
      const start = suffix !== null ? Math.max(0, stat.size - suffix) : range?.[1] ? Number(range[1]) : 0;
      const end = suffix === null && range?.[1] && range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
      const partial = !!range && (suffix !== null || !!range[1]);
      const headers = {
        "Content-Type": video.mediaType, "Accept-Ranges": "bytes", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
        "Cache-Control": "private, no-store", "Content-Security-Policy": "default-src 'none'",
        "Content-Disposition": download ? `attachment; filename*=UTF-8''${encodeSharedFilename(video.name)}` : "inline",
      };
      if (partial && (start > end || suffix === 0)) { res.writeHead(416, { ...headers, "Content-Range": `bytes */${stat.size}` }); res.end(); return; }
      res.writeHead(partial ? 206 : 200, { ...headers, "Content-Length": end - start + 1, ...(partial ? { "Content-Range": `bytes ${start}-${end}/${stat.size}` } : {}) });
      streaming = true;
      // 재생기가 자리를 옮기면 연결을 끊는다. 오류가 아니다.
      await pipeline(handle.createReadStream({ start, end, autoClose: true }), res).catch(() => res.destroy());
    } finally { if (!streaming) await handle.close(); }
  };

  const resultFile: RouteHandler = async ({ req, res }) => {
    if (req.method !== "GET") { ctx.http.writeJson(res, 405, { error: "method_not_allowed" }); return true; }
    if (!ctx.security.isTerminalAuthorized(req)) { ctx.http.writeJson(res, 401, { error: "unauthorized" }); return true; }
    const params = query(req);
    try {
      const sealed = store.sealedVideo(params.get("objectiveId") ?? "", params.get("resultId") ?? "");
      if (sealed) { await sendVideo(req, res, sealed, params.get("download") === "1"); return true; }
      const { data, metadata } = await store.evidenceRead(params.get("objectiveId") ?? "", params.get("resultId") ?? "");
      res.writeHead(200, { "Content-Type": metadata.mediaType === "text/plain" ? "text/plain; charset=utf-8" : metadata.mediaType, "Content-Length": data.length, "Content-Disposition": "inline", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Cache-Control": "private, no-store", "Content-Security-Policy": "default-src 'none'" });
      res.end(data);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") ctx.http.writeJson(res, 404, { error: "unknown_evidence" });
      else fail(res, error);
    }
    return true;
  };

  // 사람이 브라우저에서 보는 읽기 전용 경로 — 지휘관·구성원이 함께 쓰는 shared/ 폴더를 목록·파일로 연다. 쓰기 경로 없음.
  const sharedList: RouteHandler = async ({ req, res }) => {
    if (req.method !== "GET") { ctx.http.writeJson(res, 405, { error: "method_not_allowed" }); return true; }
    if (!ctx.security.isTerminalAuthorized(req)) { ctx.http.writeJson(res, 401, { error: "unauthorized" }); return true; }
    const params = query(req);
    try {
      const found = store.find(params.get("objectiveId") ?? "");
      if (!found) { ctx.http.writeJson(res, 404, { error: "unknown_objective" }); return true; }
      // shared/ 가 아직 없으면 만들지 말고 빈 목록 — 목록 조회가 디렉터리를 만들지 않는다.
      const root = store.sharedPath(found.commodoreId, found.id);
      ctx.http.writeJson(res, 200, root ? await listSharedFolder(root) : { entries: [], truncated: false } satisfies SharedFolderList);
    } catch (error) { fail(res, error); }
    return true;
  };

  // 큰 공유 파일도 같은 containment를 지난 bounded 조각으로 읽는다. 세대가 바뀌면 이어 붙이지 않는다.
  const sharedChunk: RouteHandler = async ({ req, res }) => {
    if (req.method !== "GET") { ctx.http.writeJson(res, 405, { error: "method_not_allowed" }); return true; }
    if (!ctx.security.isTerminalAuthorized(req)) { ctx.http.writeJson(res, 401, { error: "unauthorized" }); return true; }
    const params = query(req);
    const raw = params.get("path") ?? "";
    const offset = Number(params.get("offset") ?? "0");
    if (isUnsafeSharedPath(raw) || !Number.isSafeInteger(offset) || offset < 0) { ctx.http.writeJson(res, 400, { error: "unsafe_path" }); return true; }
    try {
      const found = store.find(params.get("objectiveId") ?? "");
      const root = found ? store.sharedPath(found.commodoreId, found.id) : null;
      if (!root) { ctx.http.writeJson(res, 404, { error: "unknown_shared_file" }); return true; }
      const file = await openSharedFile(root, raw);
      try {
        const version = createHash("sha256").update([file.stat.dev, file.stat.ino, file.stat.size, file.stat.mtimeNs, file.stat.ctimeNs].join(":")).digest("hex");
        if ((offset > 0 && params.get("version") !== version) || (params.has("version") && params.get("version") !== version)) { ctx.http.writeJson(res, 409, { error: "shared_file_changed" }); return true; }
        if (offset > file.size) { ctx.http.writeJson(res, 416, { error: "invalid_offset" }); return true; }
        const data = Buffer.alloc(Math.min(768 * 1024, file.size - offset));
        let read = 0;
        while (read < data.length) {
          const next = await file.handle.read(data, read, data.length - read, offset + read);
          if (next.bytesRead === 0) throw new UnknownSharedFile();
          read += next.bytesRead;
        }
        const after = await file.handle.stat({ bigint: true });
        const named = await inspectShared(root, raw.split("/"));
        if (!sameSharedFile(file.stat, after) || !sameSharedFile(after, named.stat)) throw new UnknownSharedFile();
        const type = imageInfo(file.head)?.type ?? (file.whole && isSharedText(file.head) ? "text/plain" : "application/octet-stream");
        res.setHeader("Cache-Control", "private, no-store");
        ctx.http.writeJson(res, 200, { offset, next: offset + read < file.size ? offset + read : null, size: file.size, version, type, data: data.toString("base64") } satisfies SharedFileChunk);
      } finally { await file.handle.close(); }
    } catch (error) { if (error instanceof UnknownSharedFile) ctx.http.writeJson(res, 404, { error: "unknown_shared_file" }); else fail(res, error); }
    return true;
  };

  const sharedFile: RouteHandler = async ({ req, res }) => {
    if (req.method !== "GET") { ctx.http.writeJson(res, 405, { error: "method_not_allowed" }); return true; }
    if (!ctx.security.isTerminalAuthorized(req)) { ctx.http.writeJson(res, 401, { error: "unauthorized" }); return true; }
    const params = query(req);
    try {
      const found = store.find(params.get("objectiveId") ?? "");
      if (!found) { ctx.http.writeJson(res, 404, { error: "unknown_objective" }); return true; }
      const raw = params.get("path") ?? "";
      if (isUnsafeSharedPath(raw)) { ctx.http.writeJson(res, 400, { error: "unsafe_path" }); return true; }
      const root = store.sharedPath(found.commodoreId, found.id);
      if (!root) { ctx.http.writeJson(res, 404, { error: "unknown_shared_file" }); return true; }
      const download = params.get("download") === "1";
      const file = await openSharedFile(root, raw);
      let streaming = false;
      try {
        const headers: Record<string, string | number> = {
          "Content-Length": file.size,
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "no-referrer",
          "Cache-Control": "private, no-store",
          "Content-Security-Policy": "default-src 'none'",
        };
        const image = imageInfo(file.head);
        // 목록의 kind 를 믿지 말고 읽은 바이트로 다시 판정 — 1 MiB 을 넘는 텍스트도 내려받기로만 나간다.
        if (image && !download) {
          headers["Content-Type"] = image.type;
          headers["Content-Disposition"] = "inline";
        } else if (!download && file.whole && isSharedText(file.head)) {
          headers["Content-Type"] = "text/plain; charset=utf-8";
          headers["Content-Disposition"] = "inline";
        } else {
          headers["Content-Type"] = "application/octet-stream";
          headers["Content-Disposition"] = `attachment; filename*=UTF-8''${encodeSharedFilename(file.name)}`;
        }
        res.writeHead(200, headers);
        if (file.whole) { res.end(file.head); return true; }
        // 큰 파일은 같은 열린 핸들에서 조금씩 흘려보낸다 — 경로를 다시 열지 않으므로 확인한 그 파일만 나간다.
        streaming = true;
        await pipeline(file.handle.createReadStream({ start: 0, end: file.size - 1, highWaterMark: SHARED_HEAD_BYTES, autoClose: true }), res).catch(() => res.destroy());
      } finally {
        if (!streaming) await file.handle.close();
      }
    } catch (error) {
      if (error instanceof UnknownSharedFile) ctx.http.writeJson(res, 404, { error: "unknown_shared_file" });
      else fail(res, error);
    }
    return true;
  };

  const objective = (value: Objective) => ({ objective: value });

  // 목표 ID 목록으로 최신 수행 방식을 돌려주는 공통 경로 — 본문을 받지 않는 화면이 과거 기록·참조의 최신 모드를 읽는다.
  const objectiveModes: RouteHandler = async ({ req, res }) => {
    if (req.method !== "GET") { ctx.http.writeJson(res, 405, { error: "method_not_allowed" }); return true; }
    if (!ctx.security.isTerminalAuthorized(req)) { ctx.http.writeJson(res, 401, { error: "unauthorized" }); return true; }
    const objectiveIds = query(req).getAll("objectiveId");
    if (!objectiveIds.length || objectiveIds.length > OBJECTIVE_MODES_LIMIT || objectiveIds.some((id) => !id || id.length > 128)) {
      ctx.http.writeJson(res, 400, { error: "invalid_request" });
      return true;
    }
    try {
      const modes: Record<string, ExecutionMode | null> = {};
      for (const objectiveId of new Set(objectiveIds)) {
        const found = store.find(objectiveId);
        modes[objectiveId] = found && !found.removed ? (found.executionMode ?? "members") : null;
      }
      ctx.http.writeJson(res, 200, { modes } satisfies ObjectiveModesResponse);
    } catch (error) { fail(res, error); }
    return true;
  };

  return [
    { name: "state", method: "POST", summary: "Read the objectives of a Commodore.", handler: json(z.object({ commodoreId: ids, language }), ({ commodoreId }) => { prStatus?.refresh(); return { objectives: store.list(commodoreId), launch: launch.describe() }; }) },
    // 완료는 보관하지 않는다 — 완료 목표 중 사람이 따로 보관해 /state 에서 빠진 것만 담는다. 폰 지휘관 목록 끝의 「보관한 완료 N」 접기가 그 목표들을 읽기 전용으로 다시 연다.
    { name: "finished", method: "POST", summary: "Read the completed objectives of a Commodore that a person archived (completion itself does not archive), most recent first (the phone's archived completed section).", handler: json(z.object({ commodoreId: ids, language }), ({ commodoreId }) => ({ objectives: store.all().filter((item) => item.commodoreId === commodoreId && item.archived === true && !!item.done && !item.removed && item.recorded !== false).sort((a, b) => (b.done?.at ?? 0) - (a.done?.at ?? 0)) })) },
    // 따로 만든 Objective 도 목표다 — 화면이 처음 보는 에이전트 Objective 을 목표 모양으로 받아 간다.
    { name: "objective/create", method: "POST", summary: "Register a human objective without starting it.", handler: json(z.object({
      commodoreId: ids, requestId: ids, title: toolTitle, briefing: boardBrief.default(""), theaterId: ids.optional(),
    }).strict(), async ({ commodoreId, requestId, title, briefing, theaterId }) => {
      const owned = ctx.ownedTheaterIds?.(commodoreId) ?? [];
      if (theaterId === undefined && owned.length > 1) throw new ObjectiveStoreError("theater_required");
      if (theaterId !== undefined && !owned.includes(theaterId)) throw new ObjectiveStoreError("theater_not_owned");
      const target = theaterId ?? owned[0] ?? "";
      // 응답을 잃어 재전송해도 같은 사령관의 같은 목표를 찾는다. 생성과 저장은 첫 await 전에 끝난다.
      const hex = createHash("sha256").update(JSON.stringify(["objectives.register", commodoreId, requestId])).digest("hex");
      const objectiveId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
      const created = await launch.create({
        objectiveId, commodoreId, title, note: briefing, theaterId: target, theaterIdSpecified: !!target,
      }, { actor: "human" });
      if (created.commodoreId !== commodoreId || created.title !== title || created.note !== briefing ||
          (target ? created.theaterId !== target : store.pending(objectiveId)?.theaterIdExplicit)) {
        throw new ObjectiveStoreError("request_conflict");
      }
      return { objectiveId };
    }) },
    { name: "objective/get", method: "POST", summary: "Read one objective (any agent Objective of the Theater).", handler: json(objectiveRef, ({ objectiveId }) => { prStatus?.refresh(objectiveId); const found = store.find(objectiveId); if (!found) throw new ObjectiveStoreError("unknown_objective"); return objective(found); }) },
    // 라우팅 확인 스위치는 사람의 개시 방식이라 지휘관이 일하는 동안에도 받고, 지휘관에게 알릴 편집도 아니다.
    { name: "objective/patch", method: "POST", summary: "Edit an objective (its title is its Commander Objective's).", handler: json(objectiveRef.extend({ patch: patchObjectiveSchema }), actions.patch) },
    // 목표를 지우면 지휘관 Objective 이 닫힌다(삭제 유예 동안 복원할 수 있고, 담당도 함께 닫힌다).
    // 사령관에게 돌려주기 — 사령관이 사람에게 넘긴 항목을 사람이 되돌린다. 넘김은 「돌려줌」으로 남고 사령관이 깨어나 그 항목을 다시 맡는다.
    { name: "person-hold/return", method: "POST", summary: "Return an item the Commodore handed to the person (criteria, review or followup) to the Commodore; it can answer it again and is woken.", handler: json(objectiveRef.extend({ target: z.enum(PERSON_HOLD_TARGETS), annotation: z.string().max(MAX_RETURN_ANNOTATION).optional() }), actions.returnToCommodore) },
    // 옛 페이지의 restorable 필드는 받아 두되, 값과 기동 여부에 관계없이 복원 가능한 보관만 한다.
    { name: "objective/archive", method: "POST", summary: "Archive the Commander conversation restorably, including never-launched objectives. Permanent deletion is available only through archived-objective purge with its undo grace period.", handler: json(objectiveRef.extend({ restorable: z.boolean().optional() }), ({ objectiveId }) => launch.archive(objectiveId)) },
    // 후속 후보를 고른 완료는 새 경계다 — 검토 대기·스티어링 우선·제안 대기를 서버가 원자적으로 다시 따진다. 고른 것이 없으면 지금 완료 그대로.
    { name: "objective/complete", method: "POST", summary: "Complete an objective (its Commander Objective stays where it is; archiving is a separate action), or reopen it with undone. With followups, the chosen candidates become dormant objectives; batchId is an optional retry key.", handler: json(objectiveRef.extend({ undone: z.boolean().optional(), batchId: followupSelectionSchema.shape.batchId.optional(), followups: followupSelectionSchema.shape.followups.optional() }), actions.complete) },
    { name: "objective/extend", method: "POST", summary: "Extend a completed or review-ready objective in place: restore its Commander when archived, preserve the previous hand-off, and open a new planning round with criterion proposals.", handler: json(objectiveRef.extend({ context: z.string().trim().min(1).max(MAX_CONTEXT) }).strict(), actions.extend) },
    // 사람의 넘기기 — 지휘관이 넘기지 않은 인계 대기를 검토 대기로. 사람이 넘겼다는 사실이 인계 기록에 남는다.
    { name: "objective/hand-off", method: "POST", summary: "Hand an objective awaiting hand-off to review; the record says the person handed it off.", handler: json(objectiveRef, actions.handOff) },
    // 후속 후보에 대한 사람의 판단 — 지휘관이 알아야 할 보드 편집이 아니므로 edited 를 쌓지 않는다(기준 제안의 거절과 같다).
    { name: "followup/discard", method: "POST", summary: "Discard an open follow-up candidate; its title and summary stay as a trace.", handler: json(objectiveRef.extend({ candidateId: ids }), actions.followupDiscard) },
    { name: "followup/adopt", method: "POST", summary: "Turn the chosen open follow-up candidates into dormant objectives without completing the objective; allowed while it awaits review or after it is done. batchId is the retry key.", handler: json(objectiveRef.extend({ batchId: followupSelectionSchema.shape.batchId, followups: followupSelectionSchema.shape.followups }), actions.followupAdopt) },
    { name: "followup/retry", method: "POST", summary: "Re-check or re-create a failed or unconfirmed follow-up with the same snapshot and key.", handler: json(objectiveRef.extend({ batchId: ids, candidateId: ids }), actions.followupRetry) },
    { name: "member/add", method: "POST", summary: "Add a member to the roster.", handler: json(objectiveRef.extend({ member: memberAddSchema }), actions.memberAdd) },
    // 띄운 구성원의 모델만 바꾸면 그 세션의 좌표 변경이다(곧바로 또는 이번 턴 뒤) — 지휘관의 일과 무관한 값이라 편집으로 쌓지 않는다.
    { name: "member/patch", method: "POST", summary: "Edit a member's role, brief, or launch selection. For a member whose session exists, a launch selection switches that session's model now (dormant or idle) or after its current turn (working).", handler: json(objectiveRef.extend({ memberId: ids, patch: memberPatchSchema }), actions.memberPatch) },
    { name: "member/next-cancel", method: "POST", summary: "Cancel a member's after-turn model reservation (or dismiss its failure): the session keeps its running model and the earlier selection returns.", handler: json(objectiveRef.extend({ memberId: ids }), steerable(() => true, async ({ objectiveId, memberId }) => objective(await launch.memberNextCancel(objectiveId, memberId)))) },
    { name: "member/remove", method: "POST", summary: "Remove a member and return its mission ids for undo.", handler: json(objectiveRef.extend({ memberId: ids }), actions.memberRemove) },
    { name: "mission/add", method: "POST", summary: "Add a mission.", handler: json(objectiveRef.extend({ mission: missionAddSchema }), actions.missionAdd) },
    { name: "mission/patch", method: "POST", summary: "Edit a mission (text, done, dependencies, member).", handler: json(missionRef.extend({ patch: missionPatchSchema }), actions.missionPatch) },
    // 읽음은 편집이 아니다 — 지휘관이 일하는 동안에도 받고, 지휘관에게 알릴 것도 없다.
    { name: "mission/seen", method: "POST", summary: "Mark every record of a mission as read by the person.", handler: json(missionRef, ({ objectiveId, missionId }) => objective(store.missionSeen(objectiveId, missionId))) },
    { name: "mission/remove", method: "POST", summary: "Remove a mission.", handler: json(missionRef, actions.missionRemove) },
    { name: "edge/toggle", method: "POST", summary: "Link or unlink two missions in the lineup.", handler: json(objectiveRef.extend({ from: ids, to: ids, linked: z.boolean().optional() }), actions.edge) },
    { name: "plan/request", method: "POST", summary: "Ask the Commander to plan the objective (starts one when missing): it lays out missions, prerequisites and delegation; nothing runs until Commence. Optional context travels with the request and is kept on the objective.", handler: json(objectiveRef.extend({ context }), actions.plan) },
    { name: "commander/compact", method: "POST", summary: "Send /compact to the Commander and every member Objective of an objective through the normal delivery path; returns per-target outcomes.", handler: json(objectiveRef, actions.compact) },
    { name: "commander/stop", method: "POST", summary: "Interrupt the Commander and every member Objective of an objective (roster stays).", handler: json(objectiveRef, actions.stop) },
    { name: "commander/start", method: "POST", summary: "Commence: launch or resume every member before sending the Commander's first turn. Optional context from the person is quoted under it once. Members the host refused or that have no model are listed in failed.", handler: json(objectiveRef.extend({ context }), actions.commence) },
    { name: SEND_RECEIPT_PATH, method: "POST", summary: "Reserve or check one Objective send without delivering it.", handler: json(receiptQuery, receipts.query) },
    { name: "commander/message", method: "POST", summary: "Send the person's words verbatim to the Commander or one member session, with the images the person attached (attachmentIds from the Console attachment upload) riding only that one session and optional validated contextReferences (active objective plugins, Fleet tools or open tabs in the owner's space); text may be empty only when attachmentIds are present; a member message is also quoted to the Commander in one line.", handler: json(objectiveRef.extend({ receiptKey: z.uuid().optional(), memberId: ids.nullable().optional(), text: z.string().trim().max(MAX_CONTEXT), attachmentIds: z.array(z.string().min(1).max(128)).min(1).max(MAX_LAUNCH_ATTACHMENTS_PER_LAUNCH).optional(), contextReferences: contextReferencesSchema })
      // 문면이 비어도 첨부가 있으면 보낼 말이다 — 둘 다 없으면 문면 길이 위반으로 거절한다.
      .superRefine((body, issue) => {
        if (!body.text && !body.attachmentIds?.length) issue.addIssue({ code: "too_small", origin: "string", minimum: 1, inclusive: true, path: ["text"], message: "text is required without attachmentIds" });
      }), ({ receiptKey: _key, ...body }, req) => actions.message({ ...body, ...sendCorrelation(req), checkComputer: checkComputer(req) }), "commander/message") },
    { name: "conversation/broadcast", method: "POST", summary: "Send the person's words to the live Commander and members concurrently, including idle or restored chats, but skipping dormant terminals, with optional validated contextReferences.", handler: json(objectiveRef.extend({ receiptKey: z.uuid().optional(), text: z.string().trim().min(1).max(MAX_CONTEXT), contextReferences: contextReferencesSchema }).strict(), ({ objectiveId, text, contextReferences }, req) => launch.broadcast(objectiveId, text, { actor: "human", ...sendCorrelation(req), checkComputer: checkComputer(req), ...(contextReferences?.length ? { contextReferences } : {}) }), "conversation/broadcast") },
    { name: "commander/steer", method: "POST", summary: "Tell the Commander (working or awaiting review) the person changed the board (one line, with the person's optional context quoted), clear the pending changes and the criteria it had judged met.", handler: json(objectiveRef.extend({ context }), actions.steer) },
    { name: "commander/next-cancel", method: "POST", summary: "Cancel the Commander's after-turn model reservation (or dismiss its failure): the session keeps its running model.", handler: json(objectiveRef, steerable(() => true, async ({ objectiveId }) => objective(await launch.commanderNextCancel(objectiveId)))) },
    { name: "palette-search", method: "POST", summary: "Search objectives by title for the command palette: open ones first, then completed ones, archived or not.", handler: json(z.object({ commodoreId: ids, language, query: z.string().trim().min(1).max(200), limit: z.number().int().min(1).max(50).optional() }), ({ commodoreId, query, limit }) => {
      const needle = query.toLowerCase();
      const matches = (candidate: Objective) => !candidate.removed && candidate.title.toLowerCase().includes(needle);
      // 끝나지 않은 목표가 먼저, 그다음 보관 여부와 무관한 완료 목표 — 완료는 보관하지 않으므로 아직 보관하지 않은 완료도 찾아 보관할 수 있어야 한다.
      const open = store.list(commodoreId).filter((candidate) => !candidate.done && matches(candidate));
      const done = store.all().filter((candidate) => candidate.commodoreId === commodoreId && !!candidate.done && candidate.recorded !== false && matches(candidate)).sort((a, b) => (b.done?.at ?? 0) - (a.done?.at ?? 0));
      const hits = [...open, ...done].slice(0, limit ?? 20);
      return { objectives: hits.map((candidate) => ({ id: candidate.id, title: candidate.title, ...(candidate.executionMode ? { executionMode: candidate.executionMode } : {}), ...(candidate.done ? { done: true } : {}), ...(candidate.archived ? { archived: true } : {}) })) };
    }) },
    // 달성 기준 — 브리핑처럼 지휘관이 일하는 동안에도 받고, 지휘관이 있으면 「달성 기준」 편집으로 쌓여 스티어링이 알린다.
    { name: "criterion/add", method: "POST", summary: "Add a success criterion below the missions.", handler: json(objectiveRef.extend({ criterion: criterionAddSchema }), actions.criterionAdd) },
    { name: "criterion/patch", method: "POST", summary: "Edit a success criterion.", handler: json(objectiveRef.extend({ criterionId: ids, patch: criterionPatchSchema }), actions.criterionPatch) },
    { name: "criterion/remove", method: "POST", summary: "Remove a success criterion.", handler: json(objectiveRef.extend({ criterionId: ids }), actions.criterionRemove) },
    // 제안에 대한 사람의 판단·어노테이션은 지휘관 자신의 제안에 대한 답이라 edited 종류를 쌓지 않는다.
    { name: "criterion/approve", method: "POST", summary: "Approve one proposed success criterion change.", handler: json(objectiveRef.extend({ proposalId: ids }), actions.approve) },
    { name: "criterion/approve-all", method: "POST", summary: "Approve all proposed success criterion changes.", handler: json(objectiveRef, actions.approveAll) },
    { name: "criterion/reject", method: "POST", summary: "Reject one proposed success criterion change.", handler: json(objectiveRef.extend({ proposalId: ids }), actions.reject) },
    { name: "criterion/annotate", method: "POST", summary: "Annotate a proposed success criterion change (empty text removes the annotation).", handler: json(objectiveRef.extend({ proposalId: ids, annotation: z.string().max(300) }), actions.annotate) },
    { name: "consult/answer", method: "POST", summary: "Persist a reply to a Commander consultation and deliver notice to the Commander.", handler: json(objectiveRef.extend({ consultId: ids, answer: z.string().trim().min(1).max(MAX_CONSULTATION_TEXT).optional() }), actions.consultAnswer) },
    { name: "result/file", method: "GET", summary: "Read preserved evidence by objectiveId and resultId; images are inline, documents are plain UTF-8 text and sealed videos accept Range.", handler: resultFile },
    { name: "attachment/add", method: "POST", summary: "Attach an image to an objective's brief (raw PNG/JPEG/WebP/GIF body, up to 10 MB, 20 per objective).", handler: attachmentAdd },
    { name: "attachment/file", method: "GET", summary: "Read an attached image by id.", handler: attachmentFile },
    { name: "modes", method: "GET", summary: "Read the latest execution mode of objectives by repeated objectiveId, covering active, completed, archived, and pending objectives.", handler: objectiveModes },
    { name: "shared/list", method: "GET", summary: "Read an objective's shared folder file list (read-only).", handler: sharedList },
    { name: "shared/chunk", method: "GET", summary: "Read a bounded generation-checked chunk of a shared file.", handler: sharedChunk },
    { name: "shared/file", method: "GET", summary: "Read one file from an objective's shared folder by relative path (read-only).", handler: sharedFile },
    { name: "attachment/remove", method: "POST", summary: "Remove an image from an objective's brief.", handler: json(objectiveRef.extend({ attachmentId: ids }), steerable(() => true, ({ objectiveId, attachmentId }) => edited(objectiveId, ["note"], () => store.attachmentRemove(objectiveId, attachmentId)))) },
    {
      name: "phone-handoff/targets",
      method: "POST",
      summary: "List online full-control mobile devices connected to this Console that support objective handoff.",
      handler: json(z.object({}).strict(), () => ({ targets: ctx.phoneHandoff?.listTargets() ?? [] })),
    },
    {
      name: "phone-handoff/send",
      method: "POST",
      summary: "Send an objective reference to one designated online full-control phone connected to this Console.",
      handler: json(
        z.object({ objectiveId: ids, commodoreId: ids, deviceId: ids }).strict(),
        ({ objectiveId, commodoreId, deviceId }) => {
          const found = store.find(objectiveId);
          if (!found || found.removed || found.commodoreId !== commodoreId) {
            throw new ObjectiveStoreError("unknown_objective");
          }
          if (!ctx.phoneHandoff) {
            throw new ObjectiveStoreError("target_not_found");
          }
          const sentAt = Date.now();
          const handoffId = randomUUID();
          const commodoreName = sanitizePhoneHandoffText(
            ctx.phoneHandoff.commodoreName(found.commodoreId),
            "Commodore",
            OBJECTIVE_PHONE_HANDOFF_COMMODORE_NAME_MAX_LENGTH,
          );
          const objectiveTitle = sanitizePhoneHandoffText(
            found.title,
            found.id,
            OBJECTIVE_PHONE_HANDOFF_TITLE_MAX_LENGTH,
          );
          const outcome = ctx.phoneHandoff.send(deviceId, {
            v: OBJECTIVE_PHONE_HANDOFF_VERSION,
            handoffId,
            commodoreId: found.commodoreId,
            objectiveId: found.id,
            commodoreName,
            objectiveTitle,
            sentAt,
          });
          if (!outcome.ok) {
            throw new ObjectiveStoreError(outcome.code);
          }
          return {
            ok: true as const,
            handoffId,
            deviceId: outcome.deviceId,
            deviceName: outcome.deviceName,
            kind: outcome.kind,
            sentAt,
          };
        },
      ),
    },
  ];
}
