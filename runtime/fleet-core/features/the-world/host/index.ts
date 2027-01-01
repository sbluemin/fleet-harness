import { WORLD_ALBUM_PATH } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import { albumRoute, type AlbumPaths } from "./album.js";
import { pipeline } from "node:stream/promises";

import type { ApiCatalogEntry } from "@fleet-console/infra/http/catalog";
import type { EventPort, HttpPort, HttpSecurityPort } from "@fleet-console/infra/http/host-ports";
import type { RouteHandler } from "@fleet-console/infra/http/routing";
import { z } from "zod";

import {
  parseWorldAssetList,
  THE_WORLD_ASSETS_PATH,
} from "@fleet-console/protocol/features/the-world/shared/world-assets";
import {
  THE_WORLD_METRICS_PATH,
  type WorldMetricsResponse,
} from "@fleet-console/protocol/features/the-world/shared/world-metrics-contract";
import {
  isValidWorldActivityId,
  isWorldFishId,
  MAX_ACTIVITY_ITEM_STACK,
  MAX_ACTIVITY_MUTATION_OPS,
  MAX_ACTIVITY_NOTE_LEN,
  MAX_ACTIVITY_RECORD_VALUE,
  MAX_CAUGHT_FISH_COUNT,
  MAX_FOCUS_DAILY_SESSIONS,
  MAX_MAILBOX_READ_KEY_LEN,
  MAX_MAILBOX_READ_KEYS,
  MAX_PINNED_DESTINATION_LEN,
  MAX_PINNED_DESTINATIONS,
  MAX_RELEASED_FISH_COUNT,
  normalizeWorldActivityNoteText,
  THE_WORLD_CHANNEL,
  THE_WORLD_STATE_PATH,
  WORLD_FISH_IDS,
  WORLD_OUTFIT_TARGET,
  WORLD_PROP_ID,
  WORLD_PROP_SLOTS,
  WORLD_STAMP_IDS,
  WORLD_WEATHER_MODES,
  type TheWorldEvent,
  type TheWorldStatePatch,
  type TheWorldStateResponse,
} from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import { collectionActionSchema } from "./collection.js";
import { createTheWorldStateStore, type TheWorldStateStore } from "./state-store.js";
import {
  createTheaterMetricsScanner,
  type TheaterMetricsScannerOptions,
  type TheaterScanTarget,
} from "./theater-metrics.js";
import { createWorldAssetStore, type WorldAssetStoreOptions } from "./world-assets.js";

/**
 * 「더 월드 (The World)」 호스트 피처.
 *
 * `features/commodore/host` 내부를 직접 import하지 않고, 코어가 명시적으로 주입한
 * `listCommodoreTheaters` 포트를 통해 Theater 지표만 집계한다.
 * 브라우저 응답 DTO에는 원시 파일시스템 경로를 절대 싣지 않는다.
 */

export const THE_WORLD_API_CATALOG: readonly ApiCatalogEntry[] = [
  {
    method: "GET",
    path: THE_WORLD_METRICS_PATH,
    summary: "Read cached file and folder development metrics for Commodore Theaters in The World.",
    category: "The World",
    gate: "origin-write",
    transport: "http",
  },
];

export const THE_WORLD_STATE_API_CATALOG: readonly ApiCatalogEntry[] = [
  {
    method: "GET",
    path: THE_WORLD_STATE_PATH,
    summary: "Read shared The World state persisted in the-world/state.json (safe fallback when missing or corrupt).",
    category: "The World",
    gate: "origin-strict",
    transport: "http",
  },
  {
    method: "POST",
    path: THE_WORLD_STATE_PATH,
    summary: "Update shared The World state in the-world/state.json with atomic merge and broadcast live realtime sync.",
    category: "The World",
    gate: "origin-write",
    transport: "http",
  },
];

export const THE_WORLD_ASSETS_API_CATALOG: readonly ApiCatalogEntry[] = [
  {
    method: "POST",
    path: THE_WORLD_ASSETS_PATH,
    summary: "Download the World models and textures a screen's list names into the-world/assets, or report the progress.",
    category: "The World",
    gate: "origin-write",
    transport: "http",
  },
  {
    method: "GET",
    path: `${THE_WORLD_ASSETS_PATH}/:file`,
    summary: "Read one downloaded World model or texture by its content hash.",
    category: "The World",
    gate: "origin-strict",
    transport: "http",
  },
];

export interface TheWorldFeatureDeps {
  /** Console 데이터 디렉터리(`<consoleDataDir>/the-world/state.json` 영속화용). */
  readonly consoleDataDir?: string;
  readonly album?: AlbumPaths;
  /** 실시간 동기화 이벤트 버스(`the-world` 채널 방송용). */
  readonly events?: EventPort;
  readonly now?: () => number;
  /** 사령관별 배정 Theater 좌표 조회 포트(코어가 commodore ownership에서 주입). */
  readonly listCommodoreTheaters: (commodoreId?: string) => readonly TheaterScanTarget[];
  readonly http: HttpPort;
  readonly security: HttpSecurityPort;
  readonly scanner?: TheaterMetricsScannerOptions;
  /** 월드 릴리스를 읽는 fetch. 생략하면 GitHub에서 받는다. */
  readonly assetFetch?: WorldAssetStoreOptions["fetch"];
}

const metricsQuerySchema = z.object({
  commodoreId: z.string().min(1).max(128).optional(),
  refresh: z.enum(["0", "1"]).optional(),
}).strict();

const operationFlagSchema = z.object({
  id: z.string().trim().min(1).max(80),
  villageId: z.string().trim().min(1).max(160),
  districtId: z.string().trim().min(1).max(200).optional(),
  commodoreId: z.string().trim().min(1).max(128),
  commodoreName: z.string().trim().min(1).max(120),
  label: z.string().trim().max(80),
  directive: z.string().max(240),
  x: z.number().finite(),
  z: z.number().finite(),
  createdAt: z.number().finite().nonnegative(),
}).strict();

const focusDailySessionsSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  count: z.number().int().min(0).max(MAX_FOCUS_DAILY_SESSIONS),
}).strict();

const activityIdSchema = z.string().refine(isValidWorldActivityId, "invalid_activity_id");

const propId = z.string().regex(WORLD_PROP_ID);
const activityMutationSchema = z.object({
  collection: collectionActionSchema.optional(),
  wardrobe: z.union([
    z.object({ acquire: z.array(propId).min(1).max(MAX_ACTIVITY_MUTATION_OPS) }).strict(),
    z.object({
      target: z.string().regex(WORLD_OUTFIT_TARGET),
      replace: z.partialRecord(z.enum(WORLD_PROP_SLOTS), propId),
      undo: z.literal(true).optional(),
    }).strict(),
    z.object({
      target: z.string().regex(WORLD_OUTFIT_TARGET),
      slot: z.enum(WORLD_PROP_SLOTS),
      id: propId.nullable(),
    }).strict(),
  ]).optional(),
  itemDeltas: z.array(z.object({
    id: activityIdSchema,
    delta: z.number().int().min(-MAX_ACTIVITY_ITEM_STACK).max(MAX_ACTIVITY_ITEM_STACK),
  }).strict()).max(MAX_ACTIVITY_MUTATION_OPS).optional(),
  recordOps: z.array(z.object({
    id: activityIdSchema,
    expected: z.number().int().min(0).max(MAX_ACTIVITY_RECORD_VALUE).optional(),
    mode: z.enum(["set", "max", "add"]),
    value: z.number().int().min(0).max(MAX_ACTIVITY_RECORD_VALUE),
  }).strict()).max(MAX_ACTIVITY_MUTATION_OPS).optional(),
  noteOps: z.array(z.object({
    id: activityIdSchema,
    expected: z.string().max(MAX_ACTIVITY_NOTE_LEN).nullable().optional(),
    value: z.string().refine(
      (val) => normalizeWorldActivityNoteText(val).length <= MAX_ACTIVITY_NOTE_LEN,
      "activity_note_too_long",
    ).nullable(),
  }).strict()).max(MAX_ACTIVITY_MUTATION_OPS).optional(),
}).strict().refine((m) => {
  const total = (m.itemDeltas?.length ?? 0) + (m.recordOps?.length ?? 0) + (m.noteOps?.length ?? 0);
  if (m.collection) return Object.keys(m).length === 1;
  if (m.wardrobe) {
    if (m.recordOps || m.noteOps) return false;
    return "acquire" in m.wardrobe
      ? !m.itemDeltas || (m.wardrobe.acquire.length === 1 && m.itemDeltas.every(({ delta }) => delta < 0))
      : !m.itemDeltas;
  }
  return total >= 1 && total <= MAX_ACTIVITY_MUTATION_OPS;
}, "invalid_activity_mutation_ops");

const DIRECT_PATCH_FIELDS = [
  "weatherMode",
  "auroraEnabled",
  "unlockedStamps",
  "caughtFishCounts",
  "releasedFishIds",
  "operationFlag",
  "pinnedDestinations",
  "mailboxReadKeys",
  "focusDailySessions",
] as const;

const stateUpdateSchema = z.object({
  weatherMode: z.enum(WORLD_WEATHER_MODES).optional(),
  auroraEnabled: z.boolean().optional(),
  unlockedStamps: z.array(z.enum(WORLD_STAMP_IDS)).max(WORLD_STAMP_IDS.length).optional(),
  caughtFishCounts: z.record(
    z.string(),
    z.number().int().min(1).max(MAX_CAUGHT_FISH_COUNT),
  ).refine(
    (rec) => Object.keys(rec).every((key) => isWorldFishId(key)),
    "invalid_fish_id",
  ).optional(),
  releasedFishIds: z.array(z.enum(WORLD_FISH_IDS)).max(MAX_RELEASED_FISH_COUNT).optional(),
  operationFlag: operationFlagSchema.nullable().optional(),
  pinnedDestinations: z.array(z.string().trim().min(1).max(MAX_PINNED_DESTINATION_LEN)).max(MAX_PINNED_DESTINATIONS).optional(),
  mailboxReadKeys: z.array(z.string().min(1).max(MAX_MAILBOX_READ_KEY_LEN)).max(MAX_MAILBOX_READ_KEYS).optional(),
  focusDailySessions: focusDailySessionsSchema.nullable().optional(),
  activityMutation: activityMutationSchema.optional(),
  clearActivityState: z.literal(true).optional(),
  clearWardrobe: z.literal(true).optional(),
  ifUnset: z.boolean().optional(),
}).strict().refine(
  (data) => {
    const hasDirect = DIRECT_PATCH_FIELDS.some((field) => data[field] !== undefined);
    if (data.clearWardrobe && !data.clearActivityState) return false;
    if (data.activityMutation !== undefined) {
      // activityMutation은 단독으로만 허용(다른 필드·clearActivityState·ifUnset과 혼합 금지).
      return !hasDirect && data.clearActivityState === undefined && data.ifUnset === undefined;
    }
    if (data.clearActivityState !== undefined) {
      // 초기화와 일반 변경은 섞지 않는다.
      return !hasDirect && data.ifUnset === undefined;
    }
    return hasDirect;
  },
  "invalid_world_state_patch",
);

export function createTheWorldFeature(deps: TheWorldFeatureDeps) {
  const scanner = createTheaterMetricsScanner(deps.scanner);
  const stateStore: TheWorldStateStore | null = deps.consoleDataDir
    ? createTheWorldStateStore({
        consoleDataDir: deps.consoleDataDir,
        ...(deps.now ? { now: deps.now } : {}),
      })
    : null;
  const assetStore = deps.consoleDataDir
    ? createWorldAssetStore({ consoleDataDir: deps.consoleDataDir, ...(deps.assetFetch ? { fetch: deps.assetFetch } : {}) })
    : null;
  const releaseChannel = stateStore && deps.events
    ? deps.events.registerSseChannel(THE_WORLD_CHANNEL)
    : null;

  function publishState(response: TheWorldStateResponse) {
    const { state, persisted, persistedFields, updatedAt } = response;
    const event: TheWorldEvent = { op: "state", state, persisted, persistedFields, updatedAt };
    deps.events?.publish(THE_WORLD_CHANNEL, event);
  }

  // 상태 쓰기가 실패하면 미지급 목표만 따로 남겨 다음 조회나 재시작 때 다시 시도한다.
  // 지급 뒤 대기 파일 정리에 실패해도 상태 파일의 지급 이력이 중복을 막는다.
  const pending = new Set(stateStore?.readPendingAwards());
  let hasPendingFile = pending.size > 0;
  function flushAwards() {
    if (!stateStore) return;
    for (const id of pending) {
      try {
        const response = stateStore.awardObjective(id);
        pending.delete(id);
        if (response) publishState(response);
      } catch {
        console.warn("[the-world] objective_award_write_failed");
        break;
      }
    }
    if (pending.size || hasPendingFile) {
      try {
        stateStore.savePendingAwards(pending);
        hasPendingFile = pending.size > 0;
      } catch {
        console.warn("[the-world] pending_awards_write_failed");
      }
    }
  }
  if (pending.size) flushAwards();

  const handleMetrics: RouteHandler = async ({ req, res, pathname }) => {
    if (pathname !== THE_WORLD_METRICS_PATH) return false;
    if (req.method !== "GET") {
      deps.http.writeJson(res, 405, { error: "method_not_allowed" });
      return true;
    }
    if (!deps.security.isTerminalAuthorized(req)) {
      deps.http.writeJson(res, 401, { error: "unauthorized" });
      return true;
    }
    const url = new URL(req.url ?? THE_WORLD_METRICS_PATH, "http://localhost");
    const rawParams = Object.fromEntries(url.searchParams.entries());
    const parsed = metricsQuerySchema.safeParse(rawParams);
    if (!parsed.success) {
      deps.http.writeJson(res, 400, { error: "invalid_request" });
      return true;
    }

    const targets = deps.listCommodoreTheaters(parsed.data.commodoreId);
    const metrics = await scanner.scanTargets(targets, {
      refresh: parsed.data.refresh === "1",
    });
    const response: WorldMetricsResponse = {
      metrics,
      generatedAt: Date.now(),
    };
    deps.http.writeJson(res, 200, response);
    return true;
  };

  const handleState: RouteHandler = async ({ req, res, pathname }) => {
    if (pathname !== THE_WORLD_STATE_PATH || !stateStore) return false;
    if (req.method !== "GET" && req.method !== "POST") {
      deps.http.writeJson(res, 405, { error: "method_not_allowed" });
      return true;
    }
    if (!deps.security.isTerminalAuthorized(req)) {
      deps.http.writeJson(res, 401, { error: "unauthorized" });
      return true;
    }
    if (req.method === "GET") {
      if (pending.size) flushAwards();
      deps.http.writeJson(res, 200, stateStore.readState());
      return true;
    }
    const raw = await deps.http.readJsonBody<unknown>(req);
    const parsed = stateUpdateSchema.safeParse(raw ?? {});
    if (!parsed.success) {
      deps.http.writeJson(res, 400, { error: "invalid_request" });
      return true;
    }
    const { ifUnset, ...patchFields } = parsed.data;
    const patch: TheWorldStatePatch = patchFields;
    try {
      const { response, changed } = stateStore.setState(
        patch,
        ifUnset ? { ifUnset: true } : undefined,
      );
      if (changed) publishState(response);
      deps.http.writeJson(res, 200, response);
    } catch (error) {
      const code = error instanceof Error ? error.message : "world_state_write_failed";
      if (code === "world_state_path_invalid") {
        deps.http.writeJson(res, 409, { error: code });
      } else {
        deps.http.writeJson(res, 500, { error: "world_state_write_failed" });
      }
    }
    return true;
  };

  const handleAssets: RouteHandler = async ({ req, res, pathname }) => {
    if (!assetStore) return false;
    if (!deps.security.isTerminalAuthorized(req)) {
      deps.http.writeJson(res, 401, { error: "unauthorized" });
      return true;
    }
    if (pathname === THE_WORLD_ASSETS_PATH) {
      if (req.method !== "POST") {
        deps.http.writeJson(res, 405, { error: "method_not_allowed" });
        return true;
      }
      const body = await deps.http.readJsonBody<{ readonly list?: unknown; readonly retry?: unknown }>(req);
      const list = parseWorldAssetList(body?.list, { released: true });
      if (!list) {
        deps.http.writeJson(res, 400, { error: "invalid_request" });
        return true;
      }
      deps.http.writeJson(res, 200, assetStore.ensure(list, body?.retry === true));
      return true;
    }
    if (req.method !== "GET") {
      deps.http.writeJson(res, 405, { error: "method_not_allowed" });
      return true;
    }
    const name = pathname.slice(THE_WORLD_ASSETS_PATH.length + 1);
    const file = await assetStore.open(name);
    if (!file) {
      deps.http.writeJson(res, 404, { error: "unknown_world_asset" });
      return true;
    }
    res.writeHead(200, {
      "Content-Type": name.endsWith(".webp") ? "image/webp" : name.endsWith(".jpg") ? "image/jpeg" : "application/octet-stream",
      "Content-Length": file.size,
      // 이름이 내용의 해시라 바뀌지 않는다.
      "Cache-Control": "private, max-age=31536000, immutable",
      "Content-Security-Policy": "default-src 'none'",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    });
    // 월드를 나가면 화면이 받던 것을 끊는다. 오류가 아니다.
    await pipeline(file.handle.createReadStream({ autoClose: true }), res).catch(() => res.destroy());
    return true;
  };

  const routes: {
    readonly path: string;
    readonly handler: RouteHandler;
    readonly catalog: readonly ApiCatalogEntry[];
  }[] = [
    {
      path: THE_WORLD_METRICS_PATH,
      handler: handleMetrics,
      catalog: THE_WORLD_API_CATALOG,
    },
  ];
  if (stateStore) {
    routes.push({
      path: THE_WORLD_STATE_PATH,
      handler: handleState,
      catalog: THE_WORLD_STATE_API_CATALOG,
    });
  }
  if (deps.album) {
    routes.push({ path: WORLD_ALBUM_PATH, handler: albumRoute(deps, deps.album), catalog: [
      { method: "GET", path: WORLD_ALBUM_PATH, summary: "Read the World album or a saved photograph.",
        category: "The World", gate: "origin-strict", transport: "http" },
      { method: "POST", path: WORLD_ALBUM_PATH, summary: "Save or exhibit a photograph in the World album.",
        category: "The World", gate: "origin-write", transport: "http" },
      { method: "DELETE", path: WORLD_ALBUM_PATH, summary: "Permanently remove a photograph from the World album.",
        category: "The World", gate: "origin-write", transport: "http" },
    ] });
  }
  if (assetStore) {
    routes.push({ path: THE_WORLD_ASSETS_PATH, handler: handleAssets, catalog: THE_WORLD_ASSETS_API_CATALOG });
  }

  return {
    routes,
    stateStore,
    awardObjective(id: string) {
      if (!stateStore) return;
      pending.add(id);
      flushAwards();
    },
    invalidatePath: scanner.invalidatePath,
    dispose() {
      releaseChannel?.();
      assetStore?.dispose();
      scanner.dispose();
    },
  };
}
