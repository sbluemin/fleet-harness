import { createSendReceipts, ReceiptConflict, receiptQuery } from "../../execution/host/send-receipts.js";
import { SEND_RECEIPT_PATH } from "@fleet-console/protocol/features/execution/shared/send-receipt";
import { isExecutionMode, type ExecutionMode } from "@fleet-console/protocol/features/objectives/shared/types";
import { isDefaultMemoryBranch } from "@fleet-console/protocol/features/commodore/shared/contracts/memory";
import type { CommodoreListResponse, ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import { CONSOLE_ROSTER_MAX_COMMANDERS, CONSOLE_ROSTER_BOARDS_PATH, CONSOLE_ROSTER_MAX_COMMODORES, CONSOLE_ROSTER_PATH, type ConsoleRosterCommodore, type ConsoleRosterCommander, type ConsoleRosterSummary, type ConsoleRosterTaskforce } from "@fleet-console/protocol/desktop/console-section";
import { CONSOLE_ROSTER_SUMMARY_BYTES, consoleRosterBoards, consoleRosterLook, consoleRosterPreview, consoleRosterSections, consoleRosterTitle, type RosterCommodoreEntry } from "./roster.js";
import { commodoreSidebarCommandSchema } from "./schemas/sidebar-layout.js";
import type { createCommodoreSidebar } from "./sidebar-layout.js";
import type { HttpSecurityPort } from "@fleet-console/infra/http/host-ports";
import type { HttpPort } from "@fleet-console/infra/http/host-ports";
import { readClaimedImages } from "../../execution/host/agent/resident-attachments.js";
import type { AttachmentHost } from "../../execution/shared/agent.js";
import type { ExperimentsHost } from "../../settings/shared/experiment-ports.js";
import type http from "node:http";
import { randomUUID } from "node:crypto";
import { MAX_COMMODORE_MESSAGE_IMAGE_BYTES, MAX_COMMODORE_MESSAGE_IMAGES } from "@fleet-console/protocol/features/commodore/shared/contracts/attachment-budget";
import { recordingPoster } from "../../execution/shared/recording.js";
import { validCommodoreImageId } from "./images.js";

import { computerReferenceAllowed, type ComposerTools } from "../../execution/host/composer-tools.js";
import { messageReferencesSchema, resolveMessageReferences } from "./message-references.js";
import type { ModelRosterHost } from "../../models/host/model-ports.js";
import { personModelRow } from "./creation.js";

export interface CommodoreRouteContext {
  readonly consoleDataDir: string;
  readonly host: { readonly experiments?: ExperimentsHost; readonly attachments?: AttachmentHost; readonly http: HttpPort; readonly security: HttpSecurityPort; };
}
import type { RouteHandler } from "@fleet-console/infra/http/routing";
import { DEFAULT_EXPERIMENT_SETTINGS, experimentAideSelection, isExperimentModelId, type ExperimentAideSelection } from "@fleet-console/protocol/features/settings/shared/experiments";
import { z } from "zod";
import { normalizeCommodoreAlias } from "@fleet-console/protocol/features/commodore/shared/alias";

import { CommodoreStoreError, safeErrorCode } from "./errors.js";
import { isCustomMcp, MAX_GLOBAL_PLUGINS, splitPluginId } from "@fleet-console/protocol/features/commodore/shared/contracts/plugins";
import type { GlobalPluginsView } from "@fleet-console/protocol/features/commodore/shared/contracts/plugins";
import { customMcpEnableSchema, customMcpSaveSchema, globalPluginSetSchema, marketplaceAddSchema, marketplaceEnableSchema, marketplaceIconQuerySchema, marketplaceNameRefSchema, marketplaceUpdateSchema, pluginAuthActionSchema, pluginAuthCallbackSchema, pluginAuthStatusSchema, pluginIconQuerySchema, pluginInspectSchema, pluginKeySetSchema, pluginUpdateSchema } from "./schemas/plugins.js";
import { decisionAnswersSchema } from "./schemas/questions.js";
import { commodoreChatState, type CommodoreStore } from "./store.js";
import type { MemoryConsolidationRequestResult } from "./memory-consolidation-types.js";
import { COMMODORE_EFFORTS, EMPTY_RUN_TOTALS, MAX_DESCRIPTION, MAX_TRANSCRIPT_PAGE, MAX_TRANSCRIPT_TEXT, type CommodoreRunStatus, type CommodoreState } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { WORLD_ADMIRAL_HATS } from "@fleet-console/protocol/features/workspace/shared/avatars";
import {
  requiredWorldStamps,
  MAX_COMMODORE_WORLD_DISTRICTS,
  MAX_DISTRICT_NOTE_LEN,
  MAX_WORLD_DISTRICT_KEY_LEN,
  WORLD_VILLAGE_BIOMES,
  WORLD_VILLAGE_EMBLEMS,
  WORLD_VILLAGE_LANDMARKS,
} from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import type { CommodoreCliStatusView } from "@fleet-console/protocol/features/commodore/shared/contracts/cli-status";

/**
 * 「사령관 기록」 서랍이 부르는 라우트 — 이미지 사본 읽기만 GET이고 나머지는 POST + JSON, 같은 origin 의 Console 만 지난다. 화면은 응답이 아니라
 * `commodore` 사건으로 갱신되므로 응답은 확인용이다.
 *
 * 설명·정보는 실행 여부와 무관하게 읽고 쓸 수 있다. 사람 메시지는
 * 감독자가 한 턴을 받을 수 있을 때만 기록한다 — 받을 실행기가 없는데 문장만 남겨 조용히 잃지 않는다.
 */

export interface CommodoreRoute {
  readonly name: string;
  readonly method: "GET" | "POST";
  readonly summary: string;
  readonly handler: RouteHandler;
}

export type { CommodoreStateView } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { CommodoreStateView } from "@fleet-console/protocol/features/commodore/shared/contracts/types";

/** 감독자가 라우트에 꽂는 손 — 메시지는 실제 runner가 있을 때만 받는다. */
export interface CommodoreRouteHooks {
  readonly worldStampCount?: (() => number) | undefined;
  readonly composerTools?: ComposerTools;
  readonly models?: Pick<ModelRosterHost, "personModel">;
  /** 마켓플레이스 등록부와 카탈로그. 없으면 플러그인 라우트는 commodore_unavailable 로 거절한다. */
  readonly plugins?: import("./plugins.js").CommodorePlugins;
  /** 플러그인 MCP 인증. 없으면 인증 라우트는 commodore_unavailable 로 거절한다. */
  readonly pluginAuth?: import("./fleet-plugin-auth.js").FleetPluginAuth;
  /** 키·토큰·버전이 바뀐 플러그인 — 전역 목록에 있으면 모든 사령관의 다음 턴이 새 세션으로 이어진다. */
  readonly pluginsChanged?: (pluginIds: readonly string[]) => void;
  /** 전역 설치 목록이 바뀌었다 — 모든 사령관의 다음 턴이 새 세션으로 이어지고 `global-plugins` 사건이 난다. */
  readonly globalPluginsChanged?: (plugins: readonly string[]) => void;
  /** 전역 토글만 바뀌었다 — 사령관 세션은 그대로 두고 `global-plugins` 사건만 낸다. 목표 세션은 다음 실행부터 받는다. */
  readonly globalPluginReachChanged?: (admiral: boolean) => void;
  readonly deletion?: ReturnType<typeof import("./deletion.js").createCommodoreDeletion>;
  readonly assertWritable?: (commodoreId: string) => void;
  readonly create?: (alias: string) => string;
  readonly list?: () => readonly ConsoleCommodoreSummary[];
  readonly listSnapshot?: () => CommodoreListResponse;
  readonly roster?: () => readonly RosterCommodoreEntry[];
  readonly rosterTaskforces?: () => readonly ConsoleRosterTaskforce[];
  readonly sidebar?: ReturnType<typeof createCommodoreSidebar>;
  readonly setOrder?: (commodoreIds: readonly string[]) => void;
  /** 좌측 목록 한 줄의 전체 순서(사령관 + TF). 목록·순서·섹션 응답이 함께 내린다. */
  readonly order?: () => readonly string[];
  readonly summary?: (id: string) => ConsoleCommodoreSummary;
  readonly addTheater?: (id: string, folderGrantId: string) => Promise<string>;
  readonly removeTheater?: (id: string, theaterId: string) => void;
  readonly createForAlias?: (theaterId: string) => string;
  readonly theaterIds?: (commodoreId: string) => readonly string[];
  /** 사람 메시지 한 턴을 받을 수 있는가. */
  readonly acceptsMessage?: (commodoreId: string) => boolean;
  readonly run?: (commodoreId: string) => Omit<CommodoreRunStatus, "totals"> | null;
  /** 재시도 대기(`retrying`·`error`)를 지금 깨운다. 그 상태가 아니면 `commodore_not_retrying` 을 던진다. */
  readonly retry?: (commodoreId: string) => Promise<void> | void;
  /** 재시도 대기를 새 세션으로 깨운다 — 막힌 세션만 바꾸고 대화 전체는 남긴다. */
  readonly retryNewSession?: (commodoreId: string) => Promise<void> | void;
  /** 재시도를 기다리는 실패 메시지 한 건을 건너뛴다. 그런 메시지가 없으면 `commodore_not_retrying` 을 던진다. */
  readonly skipFailed?: (commodoreId: string) => Promise<void> | void;
  readonly stopTurn?: (commodoreId: string) => Promise<void>;
  readonly clear?: (commodoreId: string) => Promise<void>;
  readonly consolidateMemory?: (commodoreId: string) => MemoryConsolidationRequestResult;
  readonly objective?: (objectiveId: string) => { readonly id: string; readonly commodoreId: string; readonly title: string; readonly executionMode?: ExecutionMode; readonly removed?: unknown } | null;
  /** 보드 어댑터가 등록돼 있는가 — 없으면 감독자가 runner를 세우지 않으므로 사령관은 꺼진 것으로 보이고 켜지지 않는다. */
  readonly boardReady?: () => boolean;
  /**
   * 사령관 채팅이 답할 수 있는가 — 사령관이 쓰는 것과 같은 CLI 리졸버·실행 환경으로 읽기 전용 판정한다.
   * 없으면(옛 호스트·테스트) `ready`다 — 근거 없이 보내기를 막지 않는다.
   */
  readonly cliStatus?: (commodoreId: string) => Promise<CommodoreCliStatusView>;
}

const ids = z.string().min(1).max(128);
/** 모든 요청은 사람의 언어를 실을 수 있다 — 목표 라우트와 같은 출처(브라우저 로케일)이고, Theater 의 사령관 기록 언어가 된다. */
const commodoreRef = z.object({ commodoreId: ids, language: z.enum(["en", "ko"]).optional() });

const ROSTER_RUNS = new Set(["working", "waiting", "quiet"]);

/** 응답 경계 — 훅이 넘긴 줄을 계약 길이로 맞춘다. 빈 추가 필드는 빼서 옛 응답 모양을 유지한다. */
function publishRosterCommodore(row: ConsoleRosterCommodore, sectionIds: ReadonlySet<string>): ConsoleRosterCommodore {
  const preview = consoleRosterPreview(row.preview);
  const incoming = row.commanders ?? [];
  const commanders: ConsoleRosterCommander[] = [];
  for (const commander of incoming.slice(0, CONSOLE_ROSTER_MAX_COMMANDERS)) {
    const title = consoleRosterTitle(commander.title);
    if (!title || commander.id.length === 0 || commander.id.length > 128 || /[\u0000-\u001f\u007f]/u.test(commander.id)) continue;
    if (!ROSTER_RUNS.has(commander.run)) continue;
    const total = Number.isSafeInteger(commander.total) && commander.total >= 0 ? Math.min(commander.total, 100_000) : 0;
    const done = Math.min(Number.isSafeInteger(commander.done) && commander.done >= 0 ? commander.done : 0, total);
    const look = consoleRosterLook(commander.look);
    const executionMode = commander.executionMode !== "voyage" && isExecutionMode(commander.executionMode) ? commander.executionMode : undefined;
    commanders.push({ id: commander.id, title, done, total, run: commander.run, ...(look !== undefined ? { look } : {}), ...(executionMode ? { executionMode } : {}), ...(commander.voyage ? { voyage: true as const } : {}) });
  }
  const moreCommanders = Math.min(100_000, (row.moreCommanders ?? 0) + Math.max(0, incoming.length - CONSOLE_ROSTER_MAX_COMMANDERS));
  const section = row.section && sectionIds.has(row.section) ? row.section : undefined;
  return { id: row.id, name: row.name, look: row.look === null ? null : { base: row.look.base, tone: row.look.tone }, run: row.run,
    ...(section ? { section } : {}),
    ...(preview ? { preview } : {}), ...(commanders.length > 0 ? { commanders } : {}), ...(moreCommanders > 0 ? { moreCommanders } : {}) };
}

export function createCommodoreRoutes(ctx: CommodoreRouteContext, store: CommodoreStore, hooks: CommodoreRouteHooks = {}): readonly CommodoreRoute[] {
  const receipts = createSendReceipts(ctx.consoleDataDir, "commodore");
  const experiments = () => ctx.host.experiments?.read() ?? DEFAULT_EXPERIMENT_SETTINGS;
  const view = (commodoreId: string, state: CommodoreState): CommodoreStateView => {
    const settings = experiments();
    const boardReady = hooks.boardReady?.() ?? true;
    const active = settings.commodore && boardReady;
    const run = hooks.run?.(commodoreId) ?? { phase: active ? "idle" : "off" };
    state = commodoreChatState(state);
    const asks = state.asks ?? [];
    const objectives = Object.fromEntries([...new Set(asks.flatMap((ask) => (ask.objectiveId ? [ask.objectiveId] : [])))].map((id) => {
      const found = hooks.objective?.(id);
      return [id, found && found.commodoreId === commodoreId ? { title: found.title, ...(found.executionMode ? { executionMode: found.executionMode } : {}) } : null];
    }));
    return { commodoreId, theaterIds: hooks.theaterIds?.(commodoreId) ?? [], state, boardReady, enabled: settings.commodore, defaults: experimentAideSelection(settings, "commodore"), active, run: { ...run, totals: state.run ?? EMPTY_RUN_TOTALS }, asks: { open: asks.filter((ask) => !ask.settled).length, objectives } };
  };
  const json = <S extends z.ZodTypeAny>(schema: S, run: (body: z.output<S>, req: http.IncomingMessage) => Promise<unknown> | unknown, persistLanguage = true, operation?: "commodore/message"): RouteHandler => async ({ req, res }) => {
    if (req.method !== "POST") { ctx.host.http.writeJson(res, 405, { error: "method_not_allowed" }); return true; }
    if (!ctx.host.security.isTerminalAuthorized(req)) { ctx.host.http.writeJson(res, 401, { error: "unauthorized" }); return true; }
    const body = await ctx.host.http.readJsonBody<unknown>(req);
    const parsed = schema.safeParse(body ?? {});
    if (!parsed.success) { ctx.host.http.writeJson(res, 400, { error: "invalid_request" }); return true; }
    try {
      const execute = () => {
        const { commodoreId, language } = parsed.data as { readonly commodoreId?: string; readonly language?: "en" | "ko" };
        if (commodoreId) hooks.assertWritable?.(commodoreId);
        if (persistLanguage && commodoreId && language && store.read(commodoreId)) store.setLanguage(commodoreId, language);
        return run(parsed.data, req);
      };
      const value = operation
        ? await receipts.send(req, operation, parsed.data, execute, error => error instanceof CommodoreStoreError)
        : await execute();
      ctx.host.http.writeJson(res, 200, value ?? { ok: true });
    } catch (error) { fail(res, error); }
    return true;
  };
  const fail = (res: http.ServerResponse, error: unknown) => {
    if (error instanceof ReceiptConflict) { ctx.host.http.writeJson(res, 409, { error: error.message }); return; }
    if (error instanceof CommodoreStoreError) {
      const status = error.code === "unknown_commodore" || error.code === "theater_unavailable" || error.code === "unknown_routine" || error.code === "unknown_ask" || error.code === "unknown_memory" ? 404 : error.code === "invalid_request" || error.code === "invalid_folder_grant" || error.code === "invalid_ref" || error.code.startsWith("attachment_") ? 400 : 409;
      ctx.host.http.writeJson(res, status, error.details ? { error: error.code, details: error.details } : { error: error.code });
      return;
    }
    const code = error instanceof Error ? error.message : "commodore_failed";
    ctx.host.http.writeJson(res, 500, { error: safeErrorCode(code) });
  };
  const writeRoster = (req: http.IncomingMessage, res: http.ServerResponse, withBoards: boolean): true => {
    if (req.method !== "GET" && req.method !== "HEAD") { ctx.host.http.writeJson(res, 405, { error: "method_not_allowed" }); return true; }
    if (!ctx.host.security.isTerminalAuthorized(req)) { ctx.host.http.writeJson(res, 401, { error: "unauthorized" }); return true; }
    const all = hooks.roster?.() ?? [];
    // 개수와 UTF-8 바이트를 함께 제한한다. 미리보기·지휘관·섹션이 붙어도 요약은 16 KiB를 넘지 않고, `boards` 는 따로 제한한다.
    // 추가 필드는 이 경로의 읽기 권한 안에서만 나간다. 길이·제어 문자가 계약을 넘으면 잘라 검증을 통과시킨다.
    // 섹션이 없으면 sections·unsectionedCollapsed·사령관 section 을 모두 빼 옛 응답 모양을 유지한다.
    const placement = consoleRosterSections(hooks.sidebar?.read());
    const sectionIds = new Set(placement.sections?.map((section) => section.id) ?? []);
    const commodores = all.slice(0, CONSOLE_ROSTER_MAX_COMMODORES).map((row) => publishRosterCommodore(row, sectionIds));
    const summary = (): ConsoleRosterSummary => ({ v: 1, commodores, more: all.length - commodores.length, ...placement });
    while (Buffer.byteLength(JSON.stringify(summary()), "utf8") > CONSOLE_ROSTER_SUMMARY_BYTES && commodores.length > 0) commodores.pop();
    res.setHeader("Cache-Control", "no-store");
    // 페어링만으로 읽는 최소 명부에는 `boards` 를 싣지 않는다.
    ctx.host.http.writeJson(res, 200, { ...summary(), ...(withBoards ? consoleRosterBoards(all.slice(0, commodores.length), hooks.rosterTaskforces?.() ?? []) : {}) });
    return true;
  };
  const plugins = () => { if (!hooks.plugins) throw new CommodoreStoreError("commodore_unavailable"); return hooks.plugins; };
  const pluginAuth = () => { if (!hooks.pluginAuth) throw new CommodoreStoreError("commodore_unavailable"); return hooks.pluginAuth; };
  const read = (commodoreId: string): CommodoreState => {
    const state = store.read(commodoreId);
    if (!state) throw new CommodoreStoreError("theater_unavailable");
    return state;
  };
  /**
   * 전역 목록 읽기 — 파일 경로는 싣지 않는다. `global-plugins` 사건이 오면 다시 읽는다.
   */
  const globalView = (): GlobalPluginsView => ({
    plugins: plugins().listGlobal(),
    objectiveExcluded: plugins().listGlobalExcluded(),
    admiralExcluded: plugins().listAdmiralExcluded(),
  });
  /** 플러그인 MCP 인증·키 범위 — 전역 설치 목록 단일 스코프다. */
  const authScope = (): { readonly key: string; readonly ids: readonly string[] } =>
    ({ key: "global", ids: plugins().listGlobal() });

  const imageQuery = z.object({ commodoreId: ids, messageId: z.string().refine(validCommodoreImageId), attachmentId: z.string().refine(validCommodoreImageId), poster: z.literal("1").optional() }).strict();
  const image: RouteHandler = ({ req, res }) => {
    if (req.method !== "GET") { ctx.host.http.writeJson(res, 405, { error: "method_not_allowed" }); return true; }
    if (!ctx.host.security.isTerminalAuthorized(req)) { ctx.host.http.writeJson(res, 401, { error: "unauthorized" }); return true; }
    const parsed = imageQuery.safeParse(Object.fromEntries(new URL(req.url ?? "/", "http://localhost").searchParams));
    if (!parsed.success) { ctx.host.http.writeJson(res, 400, { error: "invalid_request" }); return true; }
    const { commodoreId, messageId, attachmentId } = parsed.data;
    const found = store.images.read(commodoreId, messageId, attachmentId);
    const bytes = found && parsed.data.poster ? recordingPoster(found.bytes) : found?.bytes;
    if (!found || !bytes) { ctx.host.http.writeJson(res, 404, { error: "attachment_not_found" }); return true; }
    res.writeHead(200, { "Content-Type": found.mime, "Content-Length": bytes.byteLength, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    res.end(bytes);
    return true;
  };
  const sendSandboxedIcon = (res: http.ServerResponse, found: { readonly bytes: Buffer; readonly mime: string } | null) => {
    if (!found) { ctx.host.http.writeJson(res, 404, { error: "icon_not_found" }); return; }
    res.writeHead(200, {
      "Content-Type": found.mime,
      "Content-Length": found.bytes.byteLength,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    });
    res.end(found.bytes);
  };
  /**
   * 플러그인 아이콘 — 제3자 저장소의 파일 또는 캐시된 GitHub owner 아바타다. 화면은 `<img>` 로만 읽고,
   * 주소를 문서로 직접 열어도 svg 안의 스크립트·외부 읽기가 돌지 않게 CSP sandbox 를 함께 보낸다.
   */
  const pluginIcon: RouteHandler = async ({ req, res }) => {
    if (req.method !== "GET") { ctx.host.http.writeJson(res, 405, { error: "method_not_allowed" }); return true; }
    if (!ctx.host.security.isTerminalAuthorized(req)) { ctx.host.http.writeJson(res, 401, { error: "unauthorized" }); return true; }
    const parsed = pluginIconQuerySchema.safeParse(Object.fromEntries(new URL(req.url ?? "/", "http://localhost").searchParams));
    if (!parsed.success) { ctx.host.http.writeJson(res, 400, { error: "invalid_request" }); return true; }
    sendSandboxedIcon(res, (await hooks.plugins?.icon(parsed.data.pluginId)) ?? null);
    return true;
  };
  const marketplaceIcon: RouteHandler = async ({ req, res }) => {
    if (req.method !== "GET") { ctx.host.http.writeJson(res, 405, { error: "method_not_allowed" }); return true; }
    if (!ctx.host.security.isTerminalAuthorized(req)) { ctx.host.http.writeJson(res, 401, { error: "unauthorized" }); return true; }
    const parsed = marketplaceIconQuerySchema.safeParse(Object.fromEntries(new URL(req.url ?? "/", "http://localhost").searchParams));
    if (!parsed.success) { ctx.host.http.writeJson(res, 400, { error: "invalid_request" }); return true; }
    sendSandboxedIcon(res, (await hooks.plugins?.marketplaceIcon(parsed.data.name)) ?? null);
    return true;
  };

  return [
    { name: "commodore/delete-preview", method: "POST", summary: "Preview the impact of permanently deleting a Commodore; Theaters are preserved.", handler: json(commodoreRef.strict(), ({ commodoreId, language }) => {
      if (!hooks.deletion) throw new CommodoreStoreError("commodore_unavailable");
      return hooks.deletion.preview(commodoreId, language);
    }, false) },
    { name: "commodore/delete", method: "POST", summary: "Permanently delete a Commodore after explicit confirmation and an exact alias match.", handler: json(commodoreRef.extend({ confirm: z.literal(true), alias: z.string() }).strict(), ({ commodoreId, alias, language }) => {
      if (!hooks.deletion) throw new CommodoreStoreError("commodore_unavailable");
      return hooks.deletion.remove(commodoreId, alias, language);
    }, false) },
    { name: "commodore/alias", method: "POST", summary: "Set or clear a Commodore alias by UUID, independently of autonomous work.", handler: json(commodoreRef.extend({ alias: z.union([z.string(), z.null()]).transform(normalizeCommodoreAlias).pipe(z.string().nullable()) }).strict(), ({ commodoreId, alias }) => { read(commodoreId); return view(commodoreId, store.setAlias(commodoreId, alias)); }) },
    { name: "commodore/world", method: "POST", summary: "Update a Commodore's shared The World state (giftHat, villageBiome, villageLandmark, villageEmblem, districtStyle, districtNote; Santa hat rejected) with optional ifUnset one-time migration guard. leadStamps carries the fleet lead's stamp count, which decides whether a hat is unlocked on another machine.", handler: json(commodoreRef.extend({
      giftHat: z.enum(WORLD_ADMIRAL_HATS).nullable().optional(),
      villageBiome: z.enum(WORLD_VILLAGE_BIOMES).nullable().optional(),
      villageLandmark: z.enum(WORLD_VILLAGE_LANDMARKS).nullable().optional(),
      villageEmblem: z.enum(WORLD_VILLAGE_EMBLEMS).nullable().optional(),
      districtStyle: z.record(
        z.string().min(1).max(MAX_WORLD_DISTRICT_KEY_LEN),
        z.union([z.literal(0), z.literal(1), z.literal(2)]).nullable(),
      ).refine((rec) => Object.keys(rec).length <= MAX_COMMODORE_WORLD_DISTRICTS, "too_many_districts").nullable().optional(),
      districtNote: z.record(
        z.string().min(1).max(MAX_WORLD_DISTRICT_KEY_LEN),
        z.string().max(MAX_DISTRICT_NOTE_LEN).nullable(),
      ).refine((rec) => Object.keys(rec).length <= MAX_COMMODORE_WORLD_DISTRICTS, "too_many_districts").nullable().optional(),
      ifUnset: z.boolean().optional(),
      leadStamps: z.number().int().nonnegative().optional(),
    }).strict().refine(
      (data) =>
        data.giftHat !== undefined
        || data.villageBiome !== undefined
        || data.villageLandmark !== undefined
        || data.villageEmblem !== undefined
        || data.districtStyle !== undefined
        || data.districtNote !== undefined,
      "empty_world_patch",
    ), ({ commodoreId, ifUnset, leadStamps = 0, ...worldPatch }) => {
      const current = read(commodoreId);
      const hat = worldPatch.giftHat;
      if (!ifUnset && hat && hat !== current.world?.giftHat && hooks.worldStampCount
        && Math.max(hooks.worldStampCount(), leadStamps) < requiredWorldStamps(hat)) {
        throw new CommodoreStoreError("invalid_request");
      }
      const { state, changed } = store.setWorld(commodoreId, worldPatch, ifUnset ? { ifUnset: true } : undefined);
      return { ...view(commodoreId, state), changed };
    }, false) },
    { name: CONSOLE_ROSTER_PATH.slice("/api/v1/".length), method: "GET", summary: "Read the minimized sidebar roster without opening a remote session.", handler: ({ req, res }) => writeRoster(req, res, false) },
    { name: CONSOLE_ROSTER_BOARDS_PATH.slice("/api/v1/".length), method: "GET", summary: "Read the sidebar roster with full Commander rows for an attached screen.", handler: ({ req, res }) => writeRoster(req, res, true) },
    { name: "commodore/list", method: "POST", summary: "List Commodores independently of registered Theaters.", handler: json(z.object({}).strict(), () => hooks.listSnapshot?.() ?? ({ commodores: hooks.list?.() ?? [], order: hooks.order?.() ?? [], sidebarLayout: hooks.sidebar?.read() })) },
    { name: "commodore/sidebar", method: "POST", summary: "Manage shared sidebar sections without changing Commodore ownership.", handler: json(commodoreSidebarCommandSchema, (command) => {
      if (!hooks.sidebar) throw new CommodoreStoreError("commodore_unavailable");
      const result = hooks.sidebar.update(command);
      return { ...result, commodores: hooks.list?.() ?? [], order: hooks.order?.() ?? [], sidebarLayout: hooks.sidebar.read() };
    }, false) },
    { name: "commodore/order", method: "POST", summary: "Save the display order of sidebar rows (Commodores and TaskForces).", handler: json(z.object({ commodoreIds: z.array(ids) }).strict(), ({ commodoreIds }) => {
      if (!hooks.setOrder || !hooks.list) throw new CommodoreStoreError("commodore_unavailable");
      hooks.setOrder(commodoreIds);
      return { commodores: hooks.list(), order: hooks.order?.() ?? [] };
    }) },
    { name: "commodore/create", method: "POST", summary: "Create a Commodore with no Theaters.", handler: json(z.object({ alias: z.string().transform(normalizeCommodoreAlias).pipe(z.string().min(1)) }).strict(), ({ alias }) => {
      if (!hooks.create || !hooks.summary) throw new CommodoreStoreError("commodore_unavailable");
      const commodoreId = hooks.create(alias);
      return { commodoreId, commodore: hooks.summary(commodoreId) };
    }) },
    { name: "commodore/theaters/add", method: "POST", summary: "Add a granted folder to this Commodore's Theater list.", handler: json(commodoreRef.extend({ folderGrantId: ids, claudeTrustConsent: z.boolean().optional() }).strict(), async ({ commodoreId, folderGrantId }) => {
      read(commodoreId);
      if (!hooks.addTheater || !hooks.summary) throw new CommodoreStoreError("commodore_unavailable");
      const theaterId = await hooks.addTheater(commodoreId, folderGrantId);
      return { commodore: hooks.summary(commodoreId), theaterId };
    }, false) },
    { name: "commodore/theaters/remove", method: "POST", summary: "Remove a folder only from this Commodore's Theater list.", handler: json(commodoreRef.extend({ theaterId: ids }).strict(), ({ commodoreId, theaterId }) => {
      read(commodoreId);
      if (!hooks.removeTheater || !hooks.summary) throw new CommodoreStoreError("commodore_unavailable");
      hooks.removeTheater(commodoreId, theaterId);
      return { commodore: hooks.summary(commodoreId) };
    }, false) },
    { name: "commodore/marketplaces/list", method: "POST", summary: "List marketplaces and the plugin catalog of enabled ones; registers the Anthropic presets in the background.", handler: json(z.object({}).strict(), () => plugins().catalog()) },
    { name: "commodore/marketplaces/add", method: "POST", summary: "Add a custom marketplace from a GitHub owner/repo, a git https or ssh address, or a marketplace.json URL.", handler: json(marketplaceAddSchema, async ({ source, ref }) => ({ marketplace: await plugins().add(source, ref) })) },
    { name: "commodore/marketplaces/update", method: "POST", summary: "Fetch one marketplace again, or all when no name is given, then update its installed plugins that have a newer version; one whose new version runs untrusted commands stays for a confirmed per-plugin update.", handler: json(marketplaceUpdateSchema, ({ name }) => plugins().refresh(name, (pluginIds) => {
      // 갱신으로 함께 올린 플러그인 — 개별 업데이트와 같이 인증 캐시를 버리고 고른 사령관에 알린다.
      hooks.pluginAuth?.invalidate();
      hooks.pluginsChanged?.(pluginIds);
    })) },
    { name: "commodore/marketplaces/enable", method: "POST", summary: "Turn a marketplace on or off; off hides its plugins and blocks new installs, installed ones stay.", handler: json(marketplaceEnableSchema, ({ name, enabled }) => plugins().enable(name, enabled)) },
    { name: "commodore/marketplaces/remove", method: "POST", summary: "Remove a custom marketplace; presets can only be turned off.", handler: json(marketplaceNameRefSchema, ({ name }) => plugins().remove(name)) },
    { name: "commodore/plugins/inspect", method: "POST", summary: "Fetch a plugin into Console's plugin home and report its components and the commands it would run.", handler: json(pluginInspectSchema, async ({ pluginId }) => ({ plugin: await plugins().inspect(pluginId) })) },
    { name: "commodore/plugins/detail", method: "POST", summary: "Read a plugin's component names, run commands and README from inside its folder without executing plugin code.", handler: json(pluginInspectSchema, async ({ pluginId }) => ({ plugin: await plugins().detail(pluginId) })) },
    { name: "commodore/plugins/global/list", method: "POST", summary: "Read the global plugin installs and the ones left out of objective and Admiral sessions.", handler: json(z.object({}).strict(), () => globalView(), false) },
    { name: "commodore/plugins/global/set", method: "POST", summary: "Install or remove a global plugin, or set whether objective or Admiral sessions load it. A reach-only change does not replace Commodore sessions.", handler: json(globalPluginSetSchema, async ({ pluginId, installed, trusted, forObjectives, forAdmiral }) => {
      const reachAsked = forObjectives !== undefined || forAdmiral !== undefined;
      const setReach = () => {
        const reach = plugins().setGlobalReach(pluginId, { forObjectives, forAdmiral });
        if (reach.changed) hooks.globalPluginReachChanged?.(reach.admiralChanged);
      };
      const installedNow = plugins().listGlobal().includes(pluginId);
      if (reachAsked && installed === installedNow) {
        if (!installed) throw new CommodoreStoreError("plugin_not_found");
        setReach();
        return globalView();
      }
      if (installed) {
        // 직접 추가한 서버는 `custom/save` 로만 들어온다.
        if (isCustomMcp(pluginId) && !installedNow) throw new CommodoreStoreError("plugin_not_found");
        const before = plugins().listGlobal();
        if (!before.includes(pluginId) && before.length >= MAX_GLOBAL_PLUGINS) throw new CommodoreStoreError("limit");
        await plugins().prepareInstall(pluginId, trusted === true);
        // 받는 동안 다른 전역 설치·제거가 끝났을 수 있다 — 저장 직전의 목록에 더한다.
        const latest = plugins().listGlobal();
        if (!latest.includes(pluginId) && latest.length >= MAX_GLOBAL_PLUGINS) throw new CommodoreStoreError("limit");
      }
      const customUrl = plugins().customUrl(pluginId);
      const next = plugins().setGlobal(pluginId, installed);
      if (!installed && isCustomMcp(pluginId)) plugins().removeCustom(pluginId);
      // 목록이 그대로면 쓰지도 알리지도 않았다 — 세션을 헛되이 교체하지 않는다. 플러그인은 세션마다 주입하므로 홈에 설치하지 않는다.
      if (next.changed) hooks.globalPluginsChanged?.(next.plugins);
      if (!installed && customUrl) await hooks.pluginAuth?.forget(customUrl);
      if (reachAsked && plugins().listGlobal().includes(pluginId)) setReach();
      return globalView();
    }, false) },
    { name: "commodore/plugins/update", method: "POST", summary: "Update one plugin with the Claude Code CLI; applies from its next session and reports the old and new versions with the refreshed catalog.", handler: json(pluginUpdateSchema, async ({ pluginId, trusted, version, runs }) => {
      const result = await plugins().updatePlugin(pluginId, trusted === true, version, runs);
      // 인증 캐시를 버리고, 전역 목록에 있으면 모든 사령관에 알린다. 적용은 다음 세션부터다.
      hooks.pluginAuth?.invalidate();
      hooks.pluginsChanged?.([pluginId]);
      return result;
    }, false) },
    { name: "commodore/plugins/custom/save", method: "POST", summary: "Add or edit an MCP server the person entered, kept as a plugin Console generates; token, header and environment values are stored as plugin keys and never returned. A new command needs trust.", handler: json(customMcpSaveSchema, async ({ pluginId, server, trusted }) => {
      const before = pluginId === undefined ? undefined : plugins().customUrl(pluginId);
      const saved = plugins().saveCustom(server, trusted === true, pluginId);
      hooks.globalPluginsChanged?.(plugins().listGlobal());
      if (before && before !== plugins().customUrl(saved.pluginId)) await hooks.pluginAuth?.forget(before);
      return saved;
    }, false) },
    { name: "commodore/plugins/custom/enable", method: "POST", summary: "Turn an added MCP server on or off for every session, keeping its settings and stored values.", handler: json(customMcpEnableSchema, ({ pluginId, enabled }) => {
      const { view, changed } = plugins().enableCustom(pluginId, enabled);
      if (changed) hooks.globalPluginsChanged?.(plugins().listGlobal());
      return view;
    }, false) },
    { name: "commodore/plugins/custom/check", method: "POST", summary: "Connect once to an added MCP server the way a session does and list its tool names.", handler: json(pluginInspectSchema, ({ pluginId }) => {
      const plugin = isCustomMcp(pluginId) && plugins().listGlobal().includes(pluginId) ? plugins().resolve([pluginId])[0] : undefined;
      if (!plugin) throw new CommodoreStoreError("plugin_not_found");
      return pluginAuth().check(plugin);
    }, false) },
    { name: "commodore/plugins/updates", method: "POST", summary: "List newer versions of globally installed plugins; fetches marketplaces older than a day in the background.", handler: json(z.object({}).strict(), () => plugins().updates(), false) },
    { name: "commodore/plugins/auth/status", method: "POST", summary: "Read whether global plugin MCP servers need a sign-in or a key; checks Figma and native transports through Claude.", handler: json(pluginAuthStatusSchema, ({ refresh }) => {
      const { key, ids } = authScope();
      return pluginAuth().status(key, ids, refresh === true);
    }, false) },
    { name: "commodore/plugins/auth/action", method: "POST", summary: "Start, cancel or clear the MCP OAuth connection for one global plugin server; start returns the address to open in a browser.", handler: json(pluginAuthActionSchema, async ({ pluginId, server, action, client }) => {
      const { key, ids } = authScope();
      if (action === "start") return await pluginAuth().start(key, ids, pluginId, server, client);
      return { view: action === "cancel" ? await pluginAuth().cancel(key, ids, pluginId, server) : await pluginAuth().clear(key, ids, pluginId, server) };
    }, false) },
    { name: "commodore/plugins/auth/callback", method: "POST", summary: "Hand an OAuth callback address copied from another device's browser to the sign-in waiting on this computer.", handler: json(pluginAuthCallbackSchema, async ({ pluginId, server, callbackUrl }) => {
      const { key, ids } = authScope();
      return { view: await pluginAuth().callback(key, ids, pluginId, server, callbackUrl) };
    }, false) },
    { name: "commodore/plugins/key", method: "POST", summary: "Store or clear a key a plugin's MCP declaration asks for with ${VAR}; the value is never returned.", handler: json(pluginKeySetSchema, async ({ pluginId, name, value }) => {
      const { key, ids } = authScope();
      if (!ids.includes(pluginId)) throw new CommodoreStoreError("plugin_not_found");
      plugins().setKey(pluginId, name, value);
      pluginAuth().invalidate();
      hooks.pluginsChanged?.([pluginId]);
      return { view: await pluginAuth().status(key, ids, true) };
    }, false) },
    { name: "commodore/attachment", method: "GET", summary: "Read a preserved Commodore message image by Theater, message and attachment id.", handler: image },
    { name: "commodore/plugins/icon", method: "GET", summary: "Read a plugin's icon image from inside the plugin folder or its cached external GitHub owner avatar.", handler: pluginIcon },
    { name: "commodore/marketplaces/icon", method: "GET", summary: "Read a marketplace's icon image from its local manifest folder or its cached GitHub owner avatar.", handler: marketplaceIcon },
    { name: "commodore/state", method: "POST", summary: "Read a Commodore's state: routines, description and model coordinates.", handler: json(commodoreRef, ({ commodoreId }) => view(commodoreId, read(commodoreId))) },
    { name: "commodore/cli-status", method: "POST", summary: "Read whether this Commodore's chat can answer: the selected model’s CLI is missing, signed out, or ready. Read-only; credentials are checked, never written.", handler: json(commodoreRef.strict(), async ({ commodoreId }) => {
      read(commodoreId);
      if (!hooks.cliStatus) return { status: "ready" } satisfies CommodoreCliStatusView;
      return hooks.cliStatus(commodoreId);
    }, false) },
    { name: "commodore/description", method: "POST", summary: "Set a Commodore's standing description; changing the text raises its revision.", handler: json(commodoreRef.extend({ text: z.string().max(MAX_DESCRIPTION) }).strict(), ({ commodoreId, text }) => { read(commodoreId); return view(commodoreId, store.setDescription(commodoreId, text)); }) },
    { name: "commodore/coordinates", method: "POST", summary: "Set or clear a Theater's Commodore model and effort; cleared falls back to the experiment defaults. Applies from the next turn.", handler: json(commodoreRef.extend({ model: z.string().refine(isExperimentModelId).nullable(), effort: z.enum(COMMODORE_EFFORTS).nullable(), speed: z.enum(["standard", "fast", "ultrafast"]).optional(), fast: z.boolean().optional() }).strict(), async ({ commodoreId, model, effort, speed, fast, language }) => {
      read(commodoreId);
      if (speed !== undefined && fast !== undefined) throw new CommodoreStoreError("invalid_request");
      const selectedSpeed = speed ?? (fast === true ? "fast" : fast === false ? "standard" : undefined);
      if ((model === null) !== (effort === null) || (model === null && selectedSpeed !== undefined)) throw new CommodoreStoreError("invalid_request");
      const selected = model === null ? null : (await personModelRow(hooks.models, "agent", model)).id;
      hooks.assertWritable?.(commodoreId);
      if (language) store.setLanguage(commodoreId, language);
      return view(commodoreId, store.setCoordinates(commodoreId, selected !== null && effort !== null ? { model: selected, effort, ...(selectedSpeed !== undefined ? { speed: selectedSpeed } : {}) } : null));
    }, false) },
    { name: "commodore/commander", method: "POST", summary: "Set or clear the Commander model for objectives the Commodore creates. A model keeps that coordinate; cleared, Automatic model routing chooses the Commander model for each objective unless the Commodore passes one.", handler: json(commodoreRef.extend({ model: z.string().trim().min(1).max(128).nullable().optional(), effort: z.string().trim().min(1).max(32).nullable().optional(), speed: z.enum(["standard", "fast", "ultrafast"]).optional(), fast: z.boolean().optional() }).strict(), async ({ commodoreId, model, effort, speed, fast, language }) => {
      read(commodoreId);
      if (model === undefined) throw new CommodoreStoreError("invalid_request");
      if (speed !== undefined && fast !== undefined) throw new CommodoreStoreError("invalid_request");
      const selectedSpeed = speed ?? (fast === true ? "fast" : fast === false ? "standard" : undefined);
      if (model === null && (effort || selectedSpeed !== undefined)) throw new CommodoreStoreError("invalid_request");
      const selected = model === null ? null : (await personModelRow(hooks.models, "launch", model)).id;
      hooks.assertWritable?.(commodoreId);
      if (language) store.setLanguage(commodoreId, language);
      return view(commodoreId, store.setCommander(commodoreId, selected === null ? null : { model: selected, ...(effort ? { effort } : {}), ...(selectedSpeed !== undefined ? { speed: selectedSpeed } : {}) }));
    }, false) },
    { name: "commodore/routine-toggle", method: "POST", summary: "Enable or pause a routine as the person.", handler: json(commodoreRef.extend({ routineId: ids, enabled: z.boolean() }).strict(), ({ commodoreId, routineId, enabled }) => {
      read(commodoreId);
      return view(commodoreId, store.routineUpdate(commodoreId, routineId, { enabled }, "person"));
    }) },
    { name: "commodore/routine-remove", method: "POST", summary: "Remove a routine as the person without waking the Commodore; notify its next turn.", handler: json(commodoreRef.extend({ routineId: ids }).strict(), ({ commodoreId, routineId }) => {
      read(commodoreId);
      return view(commodoreId, store.routineRemove(commodoreId, routineId, "person"));
    }) },
    { name: `commodore/${SEND_RECEIPT_PATH}`, method: "POST", summary: "Reserve or check one Commodore message without delivering it.", handler: json(receiptQuery, receipts.query) },
    { name: "commodore/message", method: "POST", summary: "Send the person's message to this Commodore. Optional threadObjectiveId attributes a message sent from an objective panel to that owned objective. Inline U+FFFC references name owned objectives (id strings), ready peer Commodores, their objectives ({kind: peerObjective, id, commodoreId}), installed global plugins, Fleet tools or open tabs in this Commodore's space. References do not change the recipient. Refused while the experiment or board is unavailable.", handler: json(commodoreRef.extend({ receiptKey: z.uuid().optional(), text: z.string().trim().min(1).max(MAX_TRANSCRIPT_TEXT), objectiveId: ids.optional(), threadObjectiveId: ids.optional(), references: messageReferencesSchema.optional(), attachmentIds: z.array(ids).max(MAX_COMMODORE_MESSAGE_IMAGES).optional() }).strict(), async ({ commodoreId, text: raw, objectiveId, threadObjectiveId, references: referenceIds = [], attachmentIds = [] }, req) => {
      if (referenceIds.some((ref) => typeof ref !== "string" && ref.kind === "tool" && ref.id === "computer")) {
        if (!await computerReferenceAllowed(hooks.composerTools, req)) throw new CommodoreStoreError("invalid_context_reference");
        hooks.assertWritable?.(commodoreId);
      }
      const clientSendId = z.uuid().safeParse(req.headers?.["x-fleet-client-send"]).data;
      read(commodoreId);
      // 서버가 권위다 — 종료·Clear 중이거나 보드가 없으면 기록에 남기기 전에 거절한다.
      if (!experiments().commodore) throw new CommodoreStoreError("commodore_disabled");
      if (!(hooks.acceptsMessage?.(commodoreId) ?? !!hooks.run?.(commodoreId))) throw new CommodoreStoreError("commodore_inactive");
      const objective = objectiveId ? hooks.objective?.(objectiveId) : null;
      if (objectiveId && !objective) throw new CommodoreStoreError("unknown_objective");
      if (objective && objective.commodoreId !== commodoreId) throw new CommodoreStoreError("objective_owner_mismatch");
      const threadObjective = threadObjectiveId ? hooks.objective?.(threadObjectiveId) : null;
      if (threadObjectiveId && (!threadObjective || threadObjective.removed)) throw new CommodoreStoreError("unknown_objective");
      if (threadObjective && threadObjective.commodoreId !== commodoreId) throw new CommodoreStoreError("objective_owner_mismatch");
      const { text, references } = resolveMessageReferences(raw, referenceIds, {
        commodoreId,
        composerTools: hooks.composerTools,
        objective: hooks.objective,
        peer: (id) => {
          const peer = store.read(id);
          return peer && { title: peer.alias ?? "Commodore", available: !!hooks.acceptsMessage?.(id) };
        },
        plugin: (id) => hooks.plugins?.listGlobal().includes(id)
          ? hooks.plugins.displayName?.(id) || hooks.plugins.resolve?.([id])?.[0]?.name || splitPluginId(id).plugin
          : null,
      });
      const messageId = randomUUID();
      if (attachmentIds.length && !ctx.host.attachments) throw new CommodoreStoreError("attachments_unavailable");
      let imageBytes = 0;
      try { imageBytes = attachmentIds.length ? ctx.host.attachments!.claim(commodoreId, messageId, attachmentIds, MAX_COMMODORE_MESSAGE_IMAGE_BYTES) : 0; }
      catch (error) {
        const code = (error as { code?: string }).code;
        if (code?.startsWith("attachment_")) throw new CommodoreStoreError(code);
        throw error;
      }
      // 기록 사본 실패는 전달을 막지 않는다 — 그 메시지는 예전처럼 참조 자리로 남는다.
      let preview = false;
      if (attachmentIds.length) {
        try {
          const images = readClaimedImages(ctx.host.attachments, commodoreId, messageId, attachmentIds);
          preview = store.images.save(commodoreId, messageId, images);
        } catch { /* 전달용 원본의 수명은 감독자가 그대로 소유한다. */ }
      }
      try {
        return { commodoreId, entry: store.transcriptAppend(commodoreId, { kind: "message", text, ...(attachmentIds.length ? { messageId, attachments: attachmentIds.map((id) => ({ id, ...(preview ? { preview: true as const } : {}) })), imageBytes } : {}), ...(objective ? { objective: { id: objective.id, title: objective.title } } : {}), ...(threadObjective ? { threadObjectiveId: threadObjective.id } : {}), ...(references.length ? { references } : {}) }, clientSendId) };
      } catch (error) {
        if (preview) { try { store.images.remove(commodoreId, messageId); } catch { /* 다음 정리 때 다시 거둔다. */ } }
        if (attachmentIds.length) ctx.host.attachments!.rollbackClaim(commodoreId, messageId);
        throw error;
      }
    }, true, "commodore/message") },
    // 사령관의 질문에 대한 사람의 답 — 자율 운영이 꺼져 있어도 받는다(답은 상태에 남고, 사령관은 다음에 돌 때 읽는다). 끝난 질문은 다시 답하지 못한다.
    { name: "commodore/ask/answer", method: "POST", summary: "Answer one of the Commodore's open questions to the person: every question at once. The answer is kept with the question, logged, and wakes a running Commodore, which reads it with its asks tool. An answered or withdrawn question cannot be answered again.", handler: json(commodoreRef.extend({ askId: ids, answers: decisionAnswersSchema.shape.answers }).strict(), ({ commodoreId, askId, answers }) => {
      read(commodoreId);
      const { state, ask, repeated } = store.askAnswer(commodoreId, askId, answers);
      return { ...view(commodoreId, state), ask, ...(repeated ? { repeated: true } : {}) };
    }) },
    { name: "commodore/retry", method: "POST", summary: "Retry now instead of waiting for the next scheduled retry after a failed Commodore turn.", handler: json(commodoreRef, async ({ commodoreId }) => {
      read(commodoreId);
      if (!hooks.retry) throw new CommodoreStoreError("commodore_not_retrying");
      await hooks.retry(commodoreId);
      return view(commodoreId, read(commodoreId));
    }) },
    { name: "commodore/retry-new-session", method: "POST", summary: "Retry now in a fresh session instead of waiting, keeping the transcript, settings and queued inputs.", handler: json(commodoreRef, async ({ commodoreId }) => {
      read(commodoreId);
      if (!hooks.retryNewSession) throw new CommodoreStoreError("commodore_not_retrying");
      await hooks.retryNewSession(commodoreId);
      return view(commodoreId, read(commodoreId));
    }) },
    { name: "commodore/skip-failed", method: "POST", summary: "Skip the queued message that keeps failing, mark it as not processed in the log, and continue with the messages behind it.", handler: json(commodoreRef, async ({ commodoreId }) => {
      read(commodoreId);
      if (!hooks.skipFailed) throw new CommodoreStoreError("commodore_not_retrying");
      await hooks.skipFailed(commodoreId);
      return view(commodoreId, read(commodoreId));
    }) },
    { name: "commodore/stop", method: "POST", summary: "Stop only the running Commodore turn, keeping the session context, transcript and queued inputs without changing autonomous settings. No-op when no turn is running.", handler: json(commodoreRef.strict(), async ({ commodoreId }) => {
      read(commodoreId);
      await hooks.stopTurn?.(commodoreId);
      return view(commodoreId, read(commodoreId));
    }, false) },
    { name: "commodore/clear", method: "POST", summary: "Cancel the current turn, discard the session context and delete the transcript. Keep the description, settings, the board, routines and errands.", handler: json(commodoreRef.extend({ confirm: z.literal(true) }).strict(), async ({ commodoreId }) => {
      read(commodoreId);
      if (!hooks.clear) throw new CommodoreStoreError("commodore_inactive");
      await hooks.clear(commodoreId);
      return view(commodoreId, read(commodoreId));
    }) },
    // fleet-memory 는 사령관만 쓴다 — 사람 화면은 이 읽기 하나로 목록 전체를 받는다(항목 상한이 작아 쪽 나눔이 없다).
    { name: "commodore/memory", method: "POST", summary: "Read a Commodore's fleet-memory: set dynamicBranches for entries beyond the four built-in branches. Read-only; only the Commodore writes it.", handler: json(commodoreRef.extend({ dynamicBranches: z.boolean().optional() }), ({ commodoreId, dynamicBranches }) => {
      read(commodoreId);
      // 이전 앱은 모르는 갈래 하나만 있어도 응답 전체를 읽지 못한다.
      const entries = store.memory.list(commodoreId);
      return { commodoreId, entries: dynamicBranches ? entries : entries.filter((entry) => isDefaultMemoryBranch(entry.branch)) };
    }) },
    { name: "commodore/memory/consolidate", method: "POST", summary: "Request one fleet-memory consolidation run for this Commodore when idle; no model call when unsupported or no candidates.", handler: json(commodoreRef.strict(), ({ commodoreId }) => {
      read(commodoreId);
      if (!hooks.consolidateMemory) throw new CommodoreStoreError("memory_consolidation_unavailable");
      return { commodoreId, ...hooks.consolidateMemory(commodoreId) };
    }, false) },
    { name: "commodore/transcript", method: "POST", summary: "Read a page of the Commodore log, newest last; pass the first entry's seq as before to read older entries.", handler: json(commodoreRef.extend({ limit: z.number().int().min(1).max(MAX_TRANSCRIPT_PAGE).optional(), before: z.number().int().nonnegative().optional() }).strict(), ({ commodoreId, limit, before }) => { read(commodoreId); return { commodoreId, ...store.transcriptRead(commodoreId, { limit, before, person: true }) }; }) },
  ];
}

export function commodoreActive(ctx: CommodoreRouteContext, store: CommodoreStore, commodoreId: string): boolean {
  if (!(ctx.host.experiments?.read() ?? DEFAULT_EXPERIMENT_SETTINGS).commodore) return false;
  return store.read(commodoreId) !== null;
}
