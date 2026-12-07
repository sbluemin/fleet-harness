import {
  THE_WORLD_CAMPAIGN_DISPATCH_PATH,
  THE_WORLD_CAMPAIGN_STATUS_PATH,
  THE_WORLD_CAMPAIGNS_PATH,
  THE_WORLD_PLAYBOOKS_PATH,
  type WorldCampaign,
  type WorldCampaignCreatedObjective,
  type WorldCampaignDispatchRequest,
  type WorldCampaignDispatchResponse,
  type WorldCampaignDraftSaveRequest,
  type WorldCampaignDraftSaveResponse,
  type WorldCampaignPlaybook,
  type WorldCampaignsStateResponse,
  type WorldCampaignStatusRequest,
  type WorldCampaignStatusResponse,
  type WorldPlaybookMutationResponse,
  type WorldPlaybookSaveRequest,
} from "@fleet-console/protocol/features/the-world/shared/world-campaign-contract";
import { loadCommodore } from "../../../../features/commodore/client/commodore-state.js";
import { loadObjective } from "../../../../features/objectives/client/objectives-state.js";
import { createServerBucket, requestServer } from "../runtime/server-bucket.js";
import { subscribeServerRouteSwitch } from "../runtime/server-route.js";
import type { ServerStore } from "../runtime/server-store.js";

export const WORLD_CAMPAIGNS_RETAIN_KEY = "core:world-campaigns";

interface WorldCampaignsBucket {
  state: WorldCampaignsStateResponse;
  fetchedAt: number;
  inFlight: Promise<void> | null;
}

const EMPTY_WORLD_CAMPAIGNS_STATE: WorldCampaignsStateResponse = {
  campaigns: [],
  playbooks: [],
  generatedAt: 0,
};

const worldCampaignsListeners = new Set<() => void>();
const worldCampaignsBuckets = createServerBucket<WorldCampaignsBucket>({
  key: WORLD_CAMPAIGNS_RETAIN_KEY,
  create: () => ({
    state: EMPTY_WORLD_CAMPAIGNS_STATE,
    fetchedAt: 0,
    inFlight: null,
  }),
  dispose: (bucket) => {
    bucket.state = EMPTY_WORLD_CAMPAIGNS_STATE;
    bucket.fetchedAt = 0;
    bucket.inFlight = null;
  },
});

function getWorldCampaignsBucket(targetStore?: ServerStore | null): WorldCampaignsBucket {
  return worldCampaignsBuckets.current(targetStore);
}

function emitWorldCampaigns(): void {
  for (const listener of [...worldCampaignsListeners]) listener();
}

export function readWorldCampaigns(targetStore?: ServerStore | null): WorldCampaignsStateResponse {
  return getWorldCampaignsBucket(targetStore).state;
}

export function subscribeWorldCampaigns(listener: () => void): () => void {
  worldCampaignsListeners.add(listener);
  const offSwitch = subscribeServerRouteSwitch(listener);
  return () => {
    worldCampaignsListeners.delete(listener);
    offSwitch();
  };
}

export function ensureWorldCampaigns(options?: { readonly refresh?: boolean }): Promise<void> {
  const originStore = worldCampaignsBuckets.activeServer();
  const bucket = getWorldCampaignsBucket(originStore);
  const refresh = options?.refresh === true;
  if (!refresh && bucket.fetchedAt > 0 && Date.now() - bucket.fetchedAt < 15_000) {
    return Promise.resolve();
  }
  if (bucket.inFlight) return bucket.inFlight;

  const run = async (): Promise<void> => {
    try {
      const response = await requestServer(
        THE_WORLD_CAMPAIGNS_PATH,
        { method: "GET", headers: { Accept: "application/json" } },
        originStore,
      );
      if (!response.ok) return;
      const body = await response.json() as Partial<WorldCampaignsStateResponse> | null;
      if (body && Array.isArray(body.campaigns) && Array.isArray(body.playbooks)) {
        bucket.fetchedAt = Date.now();
        bucket.state = {
          campaigns: body.campaigns,
          playbooks: body.playbooks,
          generatedAt: typeof body.generatedAt === "number" ? body.generatedAt : Date.now(),
        };
      }
    } catch {
      // 일시 오류 시 기존 스냅샷 유지
    } finally {
      bucket.inFlight = null;
      if (originStore === worldCampaignsBuckets.activeServer()) emitWorldCampaigns();
    }
  };
  bucket.inFlight = run();
  return bucket.inFlight;
}

function upsertCampaignInBucket(bucket: WorldCampaignsBucket, next: WorldCampaign): void {
  const exists = bucket.state.campaigns.some((item) => item.id === next.id);
  const campaigns = exists
    ? bucket.state.campaigns.map((item) => (item.id === next.id ? next : item))
    : [next, ...bucket.state.campaigns];
  campaigns.sort((a, b) => b.updatedAt - a.updatedAt);
  bucket.state = { ...bucket.state, campaigns, generatedAt: Date.now() };
  bucket.fetchedAt = Date.now();
}

export async function saveWorldCampaignDraft(
  input: WorldCampaignDraftSaveRequest,
): Promise<{ readonly ok: boolean; readonly campaign?: WorldCampaign; readonly error?: string }> {
  const originStore = worldCampaignsBuckets.activeServer();
  const bucket = getWorldCampaignsBucket(originStore);
  try {
    const response = await requestServer(
      THE_WORLD_CAMPAIGNS_PATH,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(input),
      },
      originStore,
    );
    const body = await response.json().catch(() => null) as (Partial<WorldCampaignDraftSaveResponse> & { error?: string }) | null;
    if (!response.ok || !body?.campaign) {
      return { ok: false, error: body?.error ?? `http_${response.status}` };
    }
    upsertCampaignInBucket(bucket, body.campaign);
    if (originStore === worldCampaignsBuckets.activeServer()) emitWorldCampaigns();
    return { ok: true, campaign: body.campaign };
  } catch {
    return { ok: false, error: "network_error" };
  }
}

export async function dispatchWorldCampaign(
  input: WorldCampaignDispatchRequest,
): Promise<{
  readonly ok: boolean;
  readonly campaign?: WorldCampaign;
  readonly createdObjectives?: readonly WorldCampaignCreatedObjective[];
  readonly error?: string;
}> {
  const originStore = worldCampaignsBuckets.activeServer();
  const bucket = getWorldCampaignsBucket(originStore);
  try {
    const response = await requestServer(
      THE_WORLD_CAMPAIGN_DISPATCH_PATH,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(input),
      },
      originStore,
    );
    const body = await response.json().catch(() => null) as (Partial<WorldCampaignDispatchResponse> & { error?: string }) | null;
    if (!response.ok || !body?.campaign) {
      return { ok: false, error: body?.error ?? `http_${response.status}` };
    }
    upsertCampaignInBucket(bucket, body.campaign);
    if (originStore === worldCampaignsBuckets.activeServer()) emitWorldCampaigns();
    const created = body.createdObjectives ?? [];
    for (const item of created) {
      void loadObjective(item.objectiveId, originStore).catch(() => undefined);
    }
    const commodoreIds = [...new Set(created.map((item) => item.commodoreId))];
    for (const commodoreId of commodoreIds) {
      void loadCommodore(commodoreId);
    }
    return { ok: true, campaign: body.campaign, createdObjectives: created };
  } catch {
    return { ok: false, error: "network_error" };
  }
}

export async function updateWorldCampaignStatus(
  input: WorldCampaignStatusRequest,
): Promise<{ readonly ok: boolean; readonly campaign?: WorldCampaign; readonly deletedId?: string; readonly error?: string }> {
  const originStore = worldCampaignsBuckets.activeServer();
  const bucket = getWorldCampaignsBucket(originStore);
  try {
    const response = await requestServer(
      THE_WORLD_CAMPAIGN_STATUS_PATH,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(input),
      },
      originStore,
    );
    const body = await response.json().catch(() => null) as (Partial<WorldCampaignStatusResponse> & { error?: string }) | null;
    if (!response.ok) {
      return { ok: false, error: body?.error ?? `http_${response.status}` };
    }
    if (body?.deletedId) {
      bucket.state = {
        ...bucket.state,
        campaigns: bucket.state.campaigns.filter((item) => item.id !== body.deletedId),
        generatedAt: Date.now(),
      };
      bucket.fetchedAt = Date.now();
    } else if (body?.campaign) {
      upsertCampaignInBucket(bucket, body.campaign);
    }
    if (originStore === worldCampaignsBuckets.activeServer()) emitWorldCampaigns();
    return { ok: true, campaign: body?.campaign, deletedId: body?.deletedId };
  } catch {
    return { ok: false, error: "network_error" };
  }
}

export async function saveWorldPlaybook(
  input: Omit<WorldPlaybookSaveRequest, "action">,
): Promise<{ readonly ok: boolean; readonly playbook?: WorldCampaignPlaybook; readonly error?: string }> {
  const originStore = worldCampaignsBuckets.activeServer();
  const bucket = getWorldCampaignsBucket(originStore);
  try {
    const response = await requestServer(
      THE_WORLD_PLAYBOOKS_PATH,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ ...input, action: "save" }),
      },
      originStore,
    );
    const body = await response.json().catch(() => null) as (Partial<WorldPlaybookMutationResponse> & { error?: string }) | null;
    if (!response.ok || !body?.playbook) {
      return { ok: false, error: body?.error ?? `http_${response.status}` };
    }
    const nextPb = body.playbook;
    const exists = bucket.state.playbooks.some((item) => item.id === nextPb.id);
    const playbooks = exists
      ? bucket.state.playbooks.map((item) => (item.id === nextPb.id ? nextPb : item))
      : [nextPb, ...bucket.state.playbooks];
    playbooks.sort((a, b) => b.updatedAt - a.updatedAt);
    bucket.state = { ...bucket.state, playbooks, generatedAt: Date.now() };
    bucket.fetchedAt = Date.now();
    if (originStore === worldCampaignsBuckets.activeServer()) emitWorldCampaigns();
    return { ok: true, playbook: nextPb };
  } catch {
    return { ok: false, error: "network_error" };
  }
}

export async function deleteWorldPlaybook(
  playbookId: string,
): Promise<{ readonly ok: boolean; readonly deletedId?: string; readonly error?: string }> {
  const originStore = worldCampaignsBuckets.activeServer();
  const bucket = getWorldCampaignsBucket(originStore);
  try {
    const response = await requestServer(
      THE_WORLD_PLAYBOOKS_PATH,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ action: "delete", playbookId }),
      },
      originStore,
    );
    const body = await response.json().catch(() => null) as (Partial<WorldPlaybookMutationResponse> & { error?: string }) | null;
    if (!response.ok || !body?.deletedId) {
      return { ok: false, error: body?.error ?? `http_${response.status}` };
    }
    bucket.state = {
      ...bucket.state,
      playbooks: bucket.state.playbooks.filter((item) => item.id !== body.deletedId),
      generatedAt: Date.now(),
    };
    bucket.fetchedAt = Date.now();
    if (originStore === worldCampaignsBuckets.activeServer()) emitWorldCampaigns();
    return { ok: true, deletedId: body.deletedId };
  } catch {
    return { ok: false, error: "network_error" };
  }
}
