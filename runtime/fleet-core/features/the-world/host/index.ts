import type { ApiCatalogEntry } from "@fleet-console/infra/http/catalog";
import type { HttpPort, HttpSecurityPort } from "@fleet-console/infra/http/host-ports";
import type { RouteHandler } from "@fleet-console/infra/http/routing";
import { z } from "zod";

import {
  THE_WORLD_CAMPAIGN_DISPATCH_PATH,
  THE_WORLD_CAMPAIGN_STATUS_PATH,
  THE_WORLD_CAMPAIGNS_PATH,
  THE_WORLD_PLAYBOOKS_PATH,
  WORLD_CAMPAIGN_LIMITS,
  type WorldCampaignDispatchResponse,
  type WorldCampaignDraftSaveResponse,
  type WorldCampaignsStateResponse,
  type WorldCampaignStatusResponse,
  type WorldPlaybookMutationResponse,
} from "@fleet-console/protocol/features/the-world/shared/world-campaign-contract";
import {
  THE_WORLD_METRICS_PATH,
  type WorldMetricsResponse,
} from "@fleet-console/protocol/features/the-world/shared/world-metrics-contract";
import {
  createWorldCampaignStore,
  WorldCampaignStoreError,
  type WorldCampaignObjectiveCreateInput,
  type WorldCampaignObjectiveCreateResult,
} from "./campaign-store.js";
import {
  createTheaterMetricsScanner,
  type TheaterMetricsScannerOptions,
  type TheaterScanTarget,
} from "./theater-metrics.js";

/**
 * 「더 월드 (The World)」 호스트 피처.
 *
 * `features/commodore/host` · `features/objectives/host` 내부를 직접 import하지 않고,
 * 코어가 명시적으로 주입한 포트를 통해 Theater 지표·합동 캠페인·플레이북 영속화 및
 * 명시적 사람 확인 후 일괄 휴면 목표 생성만 처리한다.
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
  {
    method: "GET",
    path: THE_WORLD_CAMPAIGNS_PATH,
    summary: "Read persisted Joint Campaigns and Playbook templates for The World.",
    category: "The World",
    gate: "origin-write",
    transport: "http",
  },
  {
    method: "POST",
    path: THE_WORLD_CAMPAIGNS_PATH,
    summary: "Save a Joint Campaign draft without creating Objectives or starting model turns.",
    category: "The World",
    gate: "origin-write",
    transport: "http",
  },
  {
    method: "POST",
    path: THE_WORLD_CAMPAIGN_DISPATCH_PATH,
    summary: "Explicitly confirmed batch dispatch of a Joint Campaign into dormant Commodore Objectives.",
    category: "The World",
    gate: "origin-write",
    transport: "http",
  },
  {
    method: "POST",
    path: THE_WORLD_CAMPAIGN_STATUS_PATH,
    summary: "Archive, complete, reopen, or delete a draft/archived Joint Campaign.",
    category: "The World",
    gate: "origin-write",
    transport: "http",
  },
  {
    method: "POST",
    path: THE_WORLD_PLAYBOOKS_PATH,
    summary: "Save or delete a reusable multi-Commodore Campaign Playbook template.",
    category: "The World",
    gate: "origin-write",
    transport: "http",
  },
];

export interface TheWorldFeatureDeps {
  /** 실험 기능(`experiments.theWorld`) 활성 여부. 주입 시 꺼져 있으면 403으로 차단한다. */
  readonly isEnabled?: () => boolean;
  /** 사령관별 배정 Theater 좌표 조회 포트(코어가 commodore ownership에서 주입). */
  readonly listCommodoreTheaters: (commodoreId?: string) => readonly TheaterScanTarget[];
  /** 캠페인·플레이북 영속화 루트(`FLEET_CONSOLE_DATA_DIR`). 미주입 시 메모리 전용. */
  readonly storageDir?: string | undefined;
  /** 사령관별 소유 Theater ID 조회 포트(캠페인 일괄 발주 전 소유권 검증). */
  readonly listOwnedTheaterIds?: ((commodoreId: string) => readonly string[]) | undefined;
  /** 명시적 확정 이후 실제 휴면 목표를 생성하는 포트(코어가 objectives feature에서 주입). */
  readonly createCampaignObjective?: ((input: WorldCampaignObjectiveCreateInput) => Promise<WorldCampaignObjectiveCreateResult>) | undefined;
  readonly http: HttpPort;
  readonly security: HttpSecurityPort;
  readonly scanner?: TheaterMetricsScannerOptions;
}

const metricsQuerySchema = z.object({
  commodoreId: z.string().min(1).max(128).optional(),
  refresh: z.enum(["0", "1"]).optional(),
}).strict();

const slotDraftSchema = z.object({
  slotId: z.string().min(1).max(128).optional(),
  commodoreId: z.string().min(1).max(128),
  theaterId: z.string().max(128),
  theaterLabel: z.string().max(120),
  role: z.string().trim().min(1).max(WORLD_CAMPAIGN_LIMITS.maxRoleChars),
  objectiveTitle: z.string().trim().min(1).max(WORLD_CAMPAIGN_LIMITS.maxTitleChars),
  briefSummary: z.string().max(WORLD_CAMPAIGN_LIMITS.maxBriefChars),
  stage: z.number().int().min(1).max(WORLD_CAMPAIGN_LIMITS.maxStages),
}).strict();

const campaignDraftSaveSchema = z.object({
  id: z.string().min(1).max(128).optional(),
  title: z.string().trim().min(1).max(WORLD_CAMPAIGN_LIMITS.maxTitleChars),
  summary: z.string().max(WORLD_CAMPAIGN_LIMITS.maxSummaryChars).optional(),
  sourceKind: z.enum(["roundtable", "district", "playbook", "manual"]),
  sourceId: z.string().max(128).nullable().optional(),
  sourceLabel: z.string().max(120).nullable().optional(),
  executionMode: z.enum(["parallel", "sequential"]),
  playbookId: z.string().max(128).nullable().optional(),
  slots: z.array(slotDraftSchema).min(1).max(WORLD_CAMPAIGN_LIMITS.maxSlots),
}).strict();

const campaignDispatchSchema = z.object({
  campaignId: z.string().min(1).max(128),
  revision: z.number().int().min(1),
  expectedSlotCount: z.number().int().min(1).max(WORLD_CAMPAIGN_LIMITS.maxSlots),
  confirmed: z.boolean(),
  language: z.enum(["ko", "en"]).optional(),
}).strict();

const campaignStatusSchema = z.object({
  campaignId: z.string().min(1).max(128),
  action: z.enum(["archive", "complete", "reopen", "delete"]),
}).strict();

const playbookSlotSchema = z.object({
  commodoreId: z.string().min(1).max(128),
  theaterId: z.string().max(128),
  theaterLabel: z.string().max(120),
  role: z.string().trim().min(1).max(WORLD_CAMPAIGN_LIMITS.maxRoleChars),
  objectiveTitle: z.string().trim().min(1).max(WORLD_CAMPAIGN_LIMITS.maxTitleChars),
  briefSummary: z.string().max(WORLD_CAMPAIGN_LIMITS.maxBriefChars),
  stage: z.number().int().min(1).max(WORLD_CAMPAIGN_LIMITS.maxStages),
}).strict();

const playbookMutationSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("save"),
    id: z.string().min(1).max(128).optional(),
    name: z.string().trim().min(1).max(WORLD_CAMPAIGN_LIMITS.maxPlaybookNameChars),
    description: z.string().max(WORLD_CAMPAIGN_LIMITS.maxPlaybookDescriptionChars).optional(),
    executionMode: z.enum(["parallel", "sequential"]),
    slots: z.array(playbookSlotSchema).min(1).max(WORLD_CAMPAIGN_LIMITS.maxSlots),
  }).strict(),
  z.object({
    action: z.literal("delete"),
    playbookId: z.string().min(1).max(128),
  }).strict(),
]);

export function createTheWorldFeature(deps: TheWorldFeatureDeps) {
  const scanner = createTheaterMetricsScanner(deps.scanner);
  const campaignStore = createWorldCampaignStore({
    storageDir: deps.storageDir,
    listOwnedTheaterIds: deps.listOwnedTheaterIds,
    createObjective: deps.createCampaignObjective,
  });

  function guardAccess(
    req: Parameters<RouteHandler>[0]["req"],
    res: Parameters<RouteHandler>[0]["res"],
    requireWrite: boolean,
  ): boolean {
    if (!deps.security.isTerminalAuthorized(req)) {
      deps.http.writeJson(res, 401, { error: "unauthorized" });
      return false;
    }
    if (requireWrite && !deps.security.isWriteAdmitted(req)) {
      deps.http.writeJson(res, 403, { error: "write_not_admitted" });
      return false;
    }
    if (deps.isEnabled && !deps.isEnabled()) {
      deps.http.writeJson(res, 403, { error: "the_world_disabled" });
      return false;
    }
    return true;
  }

  function writeStoreError(res: Parameters<RouteHandler>[0]["res"], error: unknown): void {
    if (error instanceof WorldCampaignStoreError) {
      deps.http.writeJson(res, error.status, {
        error: error.code,
        ...(error.details ? { details: error.details } : {}),
      });
      return;
    }
    deps.http.writeJson(res, 500, { error: "the_world_campaign_failed" });
  }

  const handleMetrics: RouteHandler = async ({ req, res, pathname }) => {
    if (pathname !== THE_WORLD_METRICS_PATH) return false;
    if (req.method !== "GET") {
      deps.http.writeJson(res, 405, { error: "method_not_allowed" });
      return true;
    }
    if (!guardAccess(req, res, false)) return true;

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

  const handleCampaigns: RouteHandler = async ({ req, res, pathname }) => {
    if (pathname !== THE_WORLD_CAMPAIGNS_PATH) return false;
    if (req.method === "GET") {
      if (!guardAccess(req, res, false)) return true;
      const state = campaignStore.list();
      const response: WorldCampaignsStateResponse = {
        campaigns: state.campaigns,
        playbooks: state.playbooks,
        generatedAt: Date.now(),
      };
      deps.http.writeJson(res, 200, response);
      return true;
    }
    if (req.method === "POST") {
      if (!guardAccess(req, res, true)) return true;
      const raw = await deps.http.readJsonBody<unknown>(req);
      const parsed = campaignDraftSaveSchema.safeParse(raw);
      if (!parsed.success) {
        deps.http.writeJson(res, 400, { error: "invalid_request" });
        return true;
      }
      try {
        const campaign = campaignStore.saveDraft(parsed.data);
        const response: WorldCampaignDraftSaveResponse = {
          campaign,
          generatedAt: Date.now(),
        };
        deps.http.writeJson(res, 200, response);
      } catch (error) {
        writeStoreError(res, error);
      }
      return true;
    }
    deps.http.writeJson(res, 405, { error: "method_not_allowed" });
    return true;
  };

  const handleCampaignDispatch: RouteHandler = async ({ req, res, pathname }) => {
    if (pathname !== THE_WORLD_CAMPAIGN_DISPATCH_PATH) return false;
    if (req.method !== "POST") {
      deps.http.writeJson(res, 405, { error: "method_not_allowed" });
      return true;
    }
    if (!guardAccess(req, res, true)) return true;
    const raw = await deps.http.readJsonBody<unknown>(req);
    const parsed = campaignDispatchSchema.safeParse(raw);
    if (!parsed.success) {
      deps.http.writeJson(res, 400, { error: "invalid_request" });
      return true;
    }
    if (parsed.data.confirmed !== true) {
      deps.http.writeJson(res, 400, { error: "confirmation_required" });
      return true;
    }
    try {
      const result = await campaignStore.dispatch({
        campaignId: parsed.data.campaignId,
        revision: parsed.data.revision,
        expectedSlotCount: parsed.data.expectedSlotCount,
        confirmed: true,
        language: parsed.data.language,
      });
      const response: WorldCampaignDispatchResponse = {
        campaign: result.campaign,
        createdObjectives: result.createdObjectives,
        generatedAt: Date.now(),
      };
      deps.http.writeJson(res, 200, response);
    } catch (error) {
      writeStoreError(res, error);
    }
    return true;
  };

  const handleCampaignStatus: RouteHandler = async ({ req, res, pathname }) => {
    if (pathname !== THE_WORLD_CAMPAIGN_STATUS_PATH) return false;
    if (req.method !== "POST") {
      deps.http.writeJson(res, 405, { error: "method_not_allowed" });
      return true;
    }
    if (!guardAccess(req, res, true)) return true;
    const raw = await deps.http.readJsonBody<unknown>(req);
    const parsed = campaignStatusSchema.safeParse(raw);
    if (!parsed.success) {
      deps.http.writeJson(res, 400, { error: "invalid_request" });
      return true;
    }
    try {
      const updated = campaignStore.updateStatus(parsed.data.campaignId, parsed.data.action);
      const response: WorldCampaignStatusResponse = {
        ...(updated.campaign ? { campaign: updated.campaign } : {}),
        ...(updated.deletedId ? { deletedId: updated.deletedId } : {}),
        generatedAt: Date.now(),
      };
      deps.http.writeJson(res, 200, response);
    } catch (error) {
      writeStoreError(res, error);
    }
    return true;
  };

  const handlePlaybooks: RouteHandler = async ({ req, res, pathname }) => {
    if (pathname !== THE_WORLD_PLAYBOOKS_PATH) return false;
    if (req.method !== "POST") {
      deps.http.writeJson(res, 405, { error: "method_not_allowed" });
      return true;
    }
    if (!guardAccess(req, res, true)) return true;
    const raw = await deps.http.readJsonBody<unknown>(req);
    const parsed = playbookMutationSchema.safeParse(raw);
    if (!parsed.success) {
      deps.http.writeJson(res, 400, { error: "invalid_request" });
      return true;
    }
    try {
      let response: WorldPlaybookMutationResponse;
      if (parsed.data.action === "save") {
        const playbook = campaignStore.savePlaybook(parsed.data);
        response = { playbook, generatedAt: Date.now() };
      } else {
        const deletedId = campaignStore.deletePlaybook(parsed.data.playbookId);
        response = { deletedId, generatedAt: Date.now() };
      }
      deps.http.writeJson(res, 200, response);
    } catch (error) {
      writeStoreError(res, error);
    }
    return true;
  };

  const routes: readonly {
    readonly path: string;
    readonly handler: RouteHandler;
    readonly catalog: readonly ApiCatalogEntry[];
  }[] = [
    {
      path: THE_WORLD_METRICS_PATH,
      handler: handleMetrics,
      catalog: [THE_WORLD_API_CATALOG[0]!],
    },
    {
      path: THE_WORLD_CAMPAIGNS_PATH,
      handler: handleCampaigns,
      catalog: [THE_WORLD_API_CATALOG[1]!, THE_WORLD_API_CATALOG[2]!],
    },
    {
      path: THE_WORLD_CAMPAIGN_DISPATCH_PATH,
      handler: handleCampaignDispatch,
      catalog: [THE_WORLD_API_CATALOG[3]!],
    },
    {
      path: THE_WORLD_CAMPAIGN_STATUS_PATH,
      handler: handleCampaignStatus,
      catalog: [THE_WORLD_API_CATALOG[4]!],
    },
    {
      path: THE_WORLD_PLAYBOOKS_PATH,
      handler: handlePlaybooks,
      catalog: [THE_WORLD_API_CATALOG[5]!],
    },
  ];

  return {
    routes,
    invalidatePath: scanner.invalidatePath,
    dispose: scanner.dispose,
  };
}

export type TheWorldFeature = ReturnType<typeof createTheWorldFeature>;
