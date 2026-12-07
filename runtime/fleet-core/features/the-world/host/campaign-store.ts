import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  WORLD_CAMPAIGN_LIMITS,
  type WorldCampaign,
  type WorldCampaignCreatedObjective,
  type WorldCampaignDispatchRequest,
  type WorldCampaignDraftSaveRequest,
  type WorldCampaignExecutionMode,
  type WorldCampaignPlaybook,
  type WorldCampaignPlaybookSlot,
  type WorldCampaignSlot,
  type WorldCampaignSourceKind,
  type WorldCampaignStatus,
  type WorldCampaignStatusAction,
  type WorldPlaybookSaveRequest,
} from "@fleet-console/protocol/features/the-world/shared/world-campaign-contract";

/**
 * 「더 월드 (The World)」 인월드 합동 캠페인 & 플레이북 영속 저장소.
 *
 * - Console 데이터 디렉터리 하위 `the-world/campaigns.json`에 원자적으로 기록한다.
 * - 초안 작성/저장/수정만으로는 절대 사령관 목표나 모델 턴을 만들지 않는다.
 * - 일괄 발주는 명시적 확인(`confirmed: true`, 일치하는 `revision` · `expectedSlotCount`)과
 *   전 슬롯 소유권 검증을 통과한 뒤에만 주입된 `createObjective` 포트로 휴면 목표를 생성한다.
 */

export class WorldCampaignStoreError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Readonly<Record<string, unknown>> | undefined;

  constructor(
    status: number,
    code: string,
    details?: Readonly<Record<string, unknown>>,
  ) {
    super(code);
    this.name = "WorldCampaignStoreError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface WorldCampaignObjectiveCreateInput {
  readonly commodoreId: string;
  readonly theaterId: string;
  readonly title: string;
  readonly note: string;
  readonly requestSource?: { readonly kind: "direct" } | { readonly kind: "taskforce"; readonly taskforceId: string } | undefined;
  readonly language?: "ko" | "en" | undefined;
}

export interface WorldCampaignObjectiveCreateResult {
  readonly id: string;
  readonly commodoreId: string;
  readonly theaterId: string;
  readonly title: string;
}

export interface WorldCampaignStoreOptions {
  /** 영속 저장 루트(`FLEET_CONSOLE_DATA_DIR`). 미주입 시 메모리 전용(테스트용). */
  readonly storageDir?: string | undefined;
  /** 사령관별 배정 Theater ID 조회 포트(소유권 선검증). */
  readonly listOwnedTheaterIds?: ((commodoreId: string) => readonly string[]) | undefined;
  /** 실제 휴면 목표를 생성하는 호스트 포트(모델 턴을 자동 시작하지 않는다). */
  readonly createObjective?: ((input: WorldCampaignObjectiveCreateInput) => Promise<WorldCampaignObjectiveCreateResult>) | undefined;
}

interface PersistedCampaignDocument {
  readonly version: 1;
  readonly campaigns: WorldCampaign[];
  readonly playbooks: WorldCampaignPlaybook[];
}

const VALID_MODES = new Set<WorldCampaignExecutionMode>(["parallel", "sequential"]);
const VALID_SOURCES = new Set<WorldCampaignSourceKind>(["roundtable", "district", "playbook", "manual"]);
const VALID_STATUSES = new Set<WorldCampaignStatus>(["draft", "active", "completed", "archived"]);

function cleanSingleLine(value: unknown, maxLen: number): string {
  if (typeof value !== "string") return "";
  // eslint-disable-next-line no-control-regex
  const stripped = value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return stripped.length > maxLen ? stripped.slice(0, maxLen) : stripped;
}

function cleanMultiLine(value: unknown, maxLen: number): string {
  if (typeof value !== "string") return "";
  // eslint-disable-next-line no-control-regex
  const stripped = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, "").trim();
  return stripped.length > maxLen ? stripped.slice(0, maxLen) : stripped;
}

function clampStage(value: unknown, mode: WorldCampaignExecutionMode): number {
  if (mode === "parallel") return 1;
  const n = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : 1;
  return Math.max(1, Math.min(WORLD_CAMPAIGN_LIMITS.maxStages, n));
}

function sanitizeStoredSlot(raw: unknown, mode: WorldCampaignExecutionMode): WorldCampaignSlot | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const commodoreId = cleanSingleLine(obj.commodoreId, 128);
  const theaterId = cleanSingleLine(obj.theaterId, 128);
  if (!commodoreId) return null;
  const slotId = cleanSingleLine(obj.slotId, 128) || randomUUID();
  const theaterLabel = cleanSingleLine(obj.theaterLabel, 120) || theaterId;
  const role = cleanSingleLine(obj.role, WORLD_CAMPAIGN_LIMITS.maxRoleChars) || "담당";
  const objectiveTitle = cleanSingleLine(obj.objectiveTitle, WORLD_CAMPAIGN_LIMITS.maxTitleChars) || role;
  const briefSummary = cleanMultiLine(obj.briefSummary, WORLD_CAMPAIGN_LIMITS.maxBriefChars);
  const stage = clampStage(obj.stage, mode);
  const objectiveId = typeof obj.objectiveId === "string" && obj.objectiveId.trim().length > 0
    ? cleanSingleLine(obj.objectiveId, 128)
    : null;
  const dispatchedAt = typeof obj.dispatchedAt === "number" && Number.isFinite(obj.dispatchedAt)
    ? Math.floor(obj.dispatchedAt)
    : null;
  return {
    slotId,
    commodoreId,
    theaterId,
    theaterLabel,
    role,
    objectiveTitle,
    briefSummary,
    stage,
    objectiveId,
    dispatchedAt,
  };
}

function sanitizeStoredCampaign(raw: unknown): WorldCampaign | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = cleanSingleLine(obj.id, 128);
  const title = cleanSingleLine(obj.title, WORLD_CAMPAIGN_LIMITS.maxTitleChars);
  if (!id || !title) return null;
  const executionMode: WorldCampaignExecutionMode = VALID_MODES.has(obj.executionMode as WorldCampaignExecutionMode)
    ? (obj.executionMode as WorldCampaignExecutionMode)
    : "parallel";
  const sourceKind: WorldCampaignSourceKind = VALID_SOURCES.has(obj.sourceKind as WorldCampaignSourceKind)
    ? (obj.sourceKind as WorldCampaignSourceKind)
    : "manual";
  const status: WorldCampaignStatus = VALID_STATUSES.has(obj.status as WorldCampaignStatus)
    ? (obj.status as WorldCampaignStatus)
    : "draft";
  const rawSlots = Array.isArray(obj.slots) ? obj.slots : [];
  const slots: WorldCampaignSlot[] = [];
  for (const item of rawSlots.slice(0, WORLD_CAMPAIGN_LIMITS.maxSlots)) {
    const slot = sanitizeStoredSlot(item, executionMode);
    if (slot) slots.push(slot);
  }
  if (slots.length === 0) return null;
  const now = Date.now();
  const createdAt = typeof obj.createdAt === "number" && Number.isFinite(obj.createdAt) ? Math.floor(obj.createdAt) : now;
  const updatedAt = typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) ? Math.floor(obj.updatedAt) : createdAt;
  const dispatchedAt = typeof obj.dispatchedAt === "number" && Number.isFinite(obj.dispatchedAt) ? Math.floor(obj.dispatchedAt) : null;
  const completedAt = typeof obj.completedAt === "number" && Number.isFinite(obj.completedAt) ? Math.floor(obj.completedAt) : null;
  const revision = typeof obj.revision === "number" && Number.isFinite(obj.revision) && obj.revision >= 1
    ? Math.floor(obj.revision)
    : 1;
  return {
    id,
    title,
    summary: cleanMultiLine(obj.summary, WORLD_CAMPAIGN_LIMITS.maxSummaryChars),
    sourceKind,
    sourceId: typeof obj.sourceId === "string" && obj.sourceId.trim().length > 0 ? cleanSingleLine(obj.sourceId, 128) : null,
    sourceLabel: typeof obj.sourceLabel === "string" && obj.sourceLabel.trim().length > 0 ? cleanSingleLine(obj.sourceLabel, 120) : null,
    executionMode,
    status,
    revision,
    slots,
    createdAt,
    updatedAt,
    dispatchedAt,
    completedAt,
    playbookId: typeof obj.playbookId === "string" && obj.playbookId.trim().length > 0 ? cleanSingleLine(obj.playbookId, 128) : null,
  };
}

function sanitizeStoredPlaybookSlot(raw: unknown, mode: WorldCampaignExecutionMode): WorldCampaignPlaybookSlot | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const commodoreId = cleanSingleLine(obj.commodoreId, 128);
  const theaterId = cleanSingleLine(obj.theaterId, 128);
  if (!commodoreId) return null;
  const theaterLabel = cleanSingleLine(obj.theaterLabel, 120) || theaterId;
  const role = cleanSingleLine(obj.role, WORLD_CAMPAIGN_LIMITS.maxRoleChars) || "담당";
  const objectiveTitle = cleanSingleLine(obj.objectiveTitle, WORLD_CAMPAIGN_LIMITS.maxTitleChars) || role;
  const briefSummary = cleanMultiLine(obj.briefSummary, WORLD_CAMPAIGN_LIMITS.maxBriefChars);
  return {
    commodoreId,
    theaterId,
    theaterLabel,
    role,
    objectiveTitle,
    briefSummary,
    stage: clampStage(obj.stage, mode),
  };
}

function sanitizeStoredPlaybook(raw: unknown): WorldCampaignPlaybook | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = cleanSingleLine(obj.id, 128);
  const name = cleanSingleLine(obj.name, WORLD_CAMPAIGN_LIMITS.maxPlaybookNameChars);
  if (!id || !name) return null;
  const executionMode: WorldCampaignExecutionMode = VALID_MODES.has(obj.executionMode as WorldCampaignExecutionMode)
    ? (obj.executionMode as WorldCampaignExecutionMode)
    : "parallel";
  const rawSlots = Array.isArray(obj.slots) ? obj.slots : [];
  const slots: WorldCampaignPlaybookSlot[] = [];
  for (const item of rawSlots.slice(0, WORLD_CAMPAIGN_LIMITS.maxSlots)) {
    const slot = sanitizeStoredPlaybookSlot(item, executionMode);
    if (slot) slots.push(slot);
  }
  if (slots.length === 0) return null;
  const now = Date.now();
  const createdAt = typeof obj.createdAt === "number" && Number.isFinite(obj.createdAt) ? Math.floor(obj.createdAt) : now;
  const updatedAt = typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) ? Math.floor(obj.updatedAt) : createdAt;
  const usageCount = typeof obj.usageCount === "number" && Number.isFinite(obj.usageCount) && obj.usageCount >= 0
    ? Math.floor(obj.usageCount)
    : 0;
  return {
    id,
    name,
    description: cleanMultiLine(obj.description, WORLD_CAMPAIGN_LIMITS.maxPlaybookDescriptionChars),
    executionMode,
    slots,
    createdAt,
    updatedAt,
    usageCount,
  };
}

function formatCampaignObjectiveNote(
  campaign: WorldCampaign,
  slot: WorldCampaignSlot,
  language: "ko" | "en",
): string {
  const isEn = language === "en";
  const modeLabel = campaign.executionMode === "sequential"
    ? (isEn ? `Sequential guidance (Stage ${slot.stage})` : `순차 안내 (${slot.stage}단계)`)
    : (isEn ? "Parallel simultaneous launch" : "병렬 동시 착수");
  const lines: string[] = [
    isEn ? `[Joint Campaign] ${campaign.title}` : `[합동 캠페인] ${campaign.title}`,
    isEn ? `- Role: ${slot.role}` : `- 역할: ${slot.role}`,
    isEn ? `- Execution mode: ${modeLabel}` : `- 실행 모드: ${modeLabel}`,
    ...(slot.theaterLabel
      ? [isEn ? `- Target theater: ${slot.theaterLabel}` : `- 대상 극장: ${slot.theaterLabel}`]
      : []),
    ...(campaign.sourceLabel
      ? [isEn ? `- Origin: ${campaign.sourceLabel}` : `- 출처: ${campaign.sourceLabel}`]
      : []),
  ];
  if (campaign.summary) {
    lines.push("", isEn ? `Campaign summary:\n${campaign.summary}` : `캠페인 요약:\n${campaign.summary}`);
  }
  if (slot.briefSummary) {
    lines.push("", isEn ? `Assignment brief:\n${slot.briefSummary}` : `사령관 지시 요약:\n${slot.briefSummary}`);
  }
  if (campaign.executionMode === "sequential" && slot.stage > 1) {
    lines.push(
      "",
      isEn
        ? `Sequential note: Proceed after Stage ${slot.stage - 1} completes or upon Commodore handoff.`
        : `순차 진행 안내: ${slot.stage - 1}단계 완료 후 또는 사령관 인계 확인 뒤 착수하세요.`,
    );
  }
  return lines.join("\n").slice(0, 18_000);
}

export function createWorldCampaignStore(options: WorldCampaignStoreOptions) {
  const filePath = options.storageDir
    ? path.join(options.storageDir, "the-world", "campaigns.json")
    : null;

  let campaigns: WorldCampaign[] = [];
  let playbooks: WorldCampaignPlaybook[] = [];
  const inFlightDispatches = new Set<string>();

  function loadFromDisk(): void {
    if (!filePath) return;
    try {
      if (!fs.existsSync(filePath)) return;
      const raw = fs.readFileSync(filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<PersistedCampaignDocument> | null;
      if (!parsed || typeof parsed !== "object") return;
      const loadedCampaigns: WorldCampaign[] = [];
      if (Array.isArray(parsed.campaigns)) {
        for (const item of parsed.campaigns.slice(0, WORLD_CAMPAIGN_LIMITS.maxCampaigns)) {
          const clean = sanitizeStoredCampaign(item);
          if (clean) loadedCampaigns.push(clean);
        }
      }
      const loadedPlaybooks: WorldCampaignPlaybook[] = [];
      if (Array.isArray(parsed.playbooks)) {
        for (const item of parsed.playbooks.slice(0, WORLD_CAMPAIGN_LIMITS.maxPlaybooks)) {
          const clean = sanitizeStoredPlaybook(item);
          if (clean) loadedPlaybooks.push(clean);
        }
      }
      campaigns = loadedCampaigns;
      playbooks = loadedPlaybooks;
    } catch {
      // 손상된 JSON이면 빈 상태로 안전하게 복구한다.
      campaigns = [];
      playbooks = [];
    }
  }

  function persistToDisk(): void {
    if (!filePath) return;
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    const payload: PersistedCampaignDocument = {
      version: 1,
      campaigns,
      playbooks,
    };
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), "utf8");
    fs.renameSync(tmpPath, filePath);
  }

  loadFromDisk();

  function list() {
    return {
      campaigns: [...campaigns].sort((a, b) => b.updatedAt - a.updatedAt),
      playbooks: [...playbooks].sort((a, b) => b.updatedAt - a.updatedAt),
    };
  }

  function saveDraft(input: WorldCampaignDraftSaveRequest): WorldCampaign {
    const title = cleanSingleLine(input.title, WORLD_CAMPAIGN_LIMITS.maxTitleChars);
    if (!title) throw new WorldCampaignStoreError(400, "invalid_title");
    if (!Array.isArray(input.slots) || input.slots.length === 0) {
      throw new WorldCampaignStoreError(400, "slots_required");
    }
    if (input.slots.length > WORLD_CAMPAIGN_LIMITS.maxSlots) {
      throw new WorldCampaignStoreError(400, "too_many_slots");
    }
    const executionMode: WorldCampaignExecutionMode = VALID_MODES.has(input.executionMode)
      ? input.executionMode
      : "parallel";
    const sourceKind: WorldCampaignSourceKind = VALID_SOURCES.has(input.sourceKind)
      ? input.sourceKind
      : "manual";

    const existingIndex = input.id ? campaigns.findIndex((c) => c.id === input.id) : -1;
    const existing = existingIndex >= 0 ? campaigns[existingIndex]! : null;
    if (existing && existing.status !== "draft") {
      throw new WorldCampaignStoreError(409, "campaign_already_dispatched");
    }
    if (!existing && campaigns.length >= WORLD_CAMPAIGN_LIMITS.maxCampaigns) {
      throw new WorldCampaignStoreError(409, "campaign_limit_reached");
    }

    const existingSlotsById = new Map<string, WorldCampaignSlot>();
    for (const prev of existing?.slots ?? []) {
      existingSlotsById.set(prev.slotId, prev);
    }
    const seenDispatchedSlotIds = new Set<string>();
    const slots: WorldCampaignSlot[] = [];
    for (const rawSlot of input.slots) {
      const commodoreId = cleanSingleLine(rawSlot.commodoreId, 128);
      if (!commodoreId) throw new WorldCampaignStoreError(400, "invalid_slot_commodore");
      const theaterId = cleanSingleLine(rawSlot.theaterId, 128);
      const theaterLabel = cleanSingleLine(rawSlot.theaterLabel, 120) || theaterId;
      const role = cleanSingleLine(rawSlot.role, WORLD_CAMPAIGN_LIMITS.maxRoleChars);
      const objectiveTitle = cleanSingleLine(rawSlot.objectiveTitle, WORLD_CAMPAIGN_LIMITS.maxTitleChars);
      if (!role || !objectiveTitle) {
        throw new WorldCampaignStoreError(400, "invalid_slot_content");
      }
      const slotId = cleanSingleLine(rawSlot.slotId, 128) || randomUUID();
      const prevSlot = existingSlotsById.get(slotId);
      if (prevSlot?.objectiveId) {
        if (seenDispatchedSlotIds.has(slotId)) {
          throw new WorldCampaignStoreError(409, "dispatched_slot_locked");
        }
        seenDispatchedSlotIds.add(slotId);
        // 부분 발주 복구 중 이미 생성된 목표 슬롯은 링크 유실·중복 발주를 막기 위해 기존 할당과 objectiveId를 보존한다.
        slots.push({
          ...prevSlot,
          stage: clampStage(rawSlot.stage, executionMode),
        });
        continue;
      }
      slots.push({
        slotId,
        commodoreId,
        theaterId,
        theaterLabel,
        role,
        objectiveTitle,
        briefSummary: cleanMultiLine(rawSlot.briefSummary, WORLD_CAMPAIGN_LIMITS.maxBriefChars),
        stage: clampStage(rawSlot.stage, executionMode),
        objectiveId: null,
        dispatchedAt: null,
      });
    }
    for (const prev of existing?.slots ?? []) {
      if (prev.objectiveId && !seenDispatchedSlotIds.has(prev.slotId)) {
        throw new WorldCampaignStoreError(409, "dispatched_slot_locked");
      }
    }

    const now = Date.now();
    const saved: WorldCampaign = {
      id: existing?.id ?? randomUUID(),
      title,
      summary: cleanMultiLine(input.summary, WORLD_CAMPAIGN_LIMITS.maxSummaryChars),
      sourceKind,
      sourceId: input.sourceId ? cleanSingleLine(input.sourceId, 128) : null,
      sourceLabel: input.sourceLabel ? cleanSingleLine(input.sourceLabel, 120) : null,
      executionMode,
      status: "draft",
      revision: (existing?.revision ?? 0) + 1,
      slots,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      dispatchedAt: null,
      completedAt: null,
      playbookId: input.playbookId ? cleanSingleLine(input.playbookId, 128) : null,
    };

    if (existingIndex >= 0) {
      campaigns = campaigns.map((c, idx) => (idx === existingIndex ? saved : c));
    } else {
      campaigns = [saved, ...campaigns];
    }

    if (saved.playbookId && !existing) {
      playbooks = playbooks.map((pb) =>
        pb.id === saved.playbookId
          ? { ...pb, usageCount: pb.usageCount + 1, updatedAt: now }
          : pb,
      );
    }

    persistToDisk();
    return saved;
  }

  async function dispatch(
    input: WorldCampaignDispatchRequest,
  ): Promise<{ readonly campaign: WorldCampaign; readonly createdObjectives: readonly WorldCampaignCreatedObjective[] }> {
    // 비용 안전장치: 명시적 확인이 아니면 어떤 목표도 생성하지 않는다.
    if (input.confirmed !== true) {
      throw new WorldCampaignStoreError(400, "confirmation_required");
    }
    const index = campaigns.findIndex((c) => c.id === input.campaignId);
    if (index < 0) throw new WorldCampaignStoreError(404, "unknown_campaign");
    const target = campaigns[index]!;
    if (target.status !== "draft") {
      throw new WorldCampaignStoreError(409, "campaign_not_draft");
    }
    if (target.revision !== input.revision || target.slots.length !== input.expectedSlotCount) {
      throw new WorldCampaignStoreError(409, "campaign_draft_changed", {
        expectedRevision: target.revision,
        expectedSlotCount: target.slots.length,
      });
    }
    if (!options.createObjective) {
      throw new WorldCampaignStoreError(503, "objective_creation_unavailable");
    }
    if (inFlightDispatches.has(target.id)) {
      throw new WorldCampaignStoreError(409, "campaign_dispatch_in_progress");
    }

    // 발주 전 전체 슬롯 소유권·유효성 선검증(부분 생성 방지)
    if (options.listOwnedTheaterIds) {
      for (const slot of target.slots) {
        const owned = options.listOwnedTheaterIds(slot.commodoreId);
        if (slot.theaterId && owned.length > 0 && !owned.includes(slot.theaterId)) {
          throw new WorldCampaignStoreError(400, "theater_not_owned", {
            slotId: slot.slotId,
            commodoreId: slot.commodoreId,
            theaterId: slot.theaterId,
          });
        }
      }
    }

    inFlightDispatches.add(target.id);
    const language: "ko" | "en" = input.language === "en" ? "en" : "ko";
    const createdObjectives: WorldCampaignCreatedObjective[] = [];
    const updatedSlots: WorldCampaignSlot[] = [...target.slots];
    const now = Date.now();
    try {
      for (let i = 0; i < updatedSlots.length; i += 1) {
        const slot = updatedSlots[i]!;
        if (slot.objectiveId) continue;
        const requestSource = target.sourceKind === "roundtable" && target.sourceId
          ? ({ kind: "taskforce" as const, taskforceId: target.sourceId })
          : ({ kind: "direct" as const });
        const created = await options.createObjective({
          commodoreId: slot.commodoreId,
          theaterId: slot.theaterId,
          title: slot.objectiveTitle,
          note: formatCampaignObjectiveNote(target, slot, language),
          requestSource,
          language,
        });
        updatedSlots[i] = {
          ...slot,
          theaterId: created.theaterId || slot.theaterId,
          objectiveId: created.id,
          dispatchedAt: now,
        };
        createdObjectives.push({
          slotId: slot.slotId,
          commodoreId: created.commodoreId,
          theaterId: created.theaterId,
          objectiveId: created.id,
          title: created.title,
        });
      }

      const dispatched: WorldCampaign = {
        ...target,
        status: "active",
        revision: target.revision + 1,
        slots: updatedSlots,
        dispatchedAt: now,
        updatedAt: now,
      };
      campaigns = campaigns.map((c) => (c.id === dispatched.id ? dispatched : c));
      persistToDisk();
      return { campaign: dispatched, createdObjectives };
    } catch (error) {
      // 일부 슬롯이 이미 생성되었다면 링크 유실을 막기 위해 생성된 objectiveId를 초안에 반영 저장한다.
      if (createdObjectives.length > 0) {
        const partial: WorldCampaign = {
          ...target,
          revision: target.revision + 1,
          slots: updatedSlots,
          updatedAt: Date.now(),
        };
        campaigns = campaigns.map((c) => (c.id === partial.id ? partial : c));
        persistToDisk();
      }
      if (error instanceof WorldCampaignStoreError) throw error;
      const code = error instanceof Error && /^[a-z0-9_]{1,64}$/.test(error.message)
        ? error.message
        : "dispatch_failed";
      throw new WorldCampaignStoreError(400, code);
    } finally {
      inFlightDispatches.delete(target.id);
    }
  }

  function updateStatus(
    campaignId: string,
    action: WorldCampaignStatusAction,
  ): { readonly campaign?: WorldCampaign; readonly deletedId?: string } {
    const index = campaigns.findIndex((c) => c.id === campaignId);
    if (index < 0) throw new WorldCampaignStoreError(404, "unknown_campaign");
    const target = campaigns[index]!;
    const now = Date.now();

    if (action === "delete") {
      if (target.status !== "draft" && target.status !== "archived") {
        throw new WorldCampaignStoreError(409, "campaign_delete_requires_draft_or_archived");
      }
      campaigns = campaigns.filter((c) => c.id !== campaignId);
      persistToDisk();
      return { deletedId: campaignId };
    }

    let nextStatus: WorldCampaignStatus = target.status;
    let completedAt = target.completedAt;
    if (action === "archive") {
      nextStatus = "archived";
    } else if (action === "complete") {
      if (target.status === "draft") {
        throw new WorldCampaignStoreError(409, "cannot_complete_draft");
      }
      nextStatus = "completed";
      completedAt = completedAt ?? now;
    } else if (action === "reopen") {
      nextStatus = target.dispatchedAt ? "active" : "draft";
      completedAt = null;
    }

    const updated: WorldCampaign = {
      ...target,
      status: nextStatus,
      completedAt,
      revision: target.revision + 1,
      updatedAt: now,
    };
    campaigns = campaigns.map((c) => (c.id === updated.id ? updated : c));
    persistToDisk();
    return { campaign: updated };
  }

  function savePlaybook(input: WorldPlaybookSaveRequest): WorldCampaignPlaybook {
    const name = cleanSingleLine(input.name, WORLD_CAMPAIGN_LIMITS.maxPlaybookNameChars);
    if (!name) throw new WorldCampaignStoreError(400, "invalid_playbook_name");
    if (!Array.isArray(input.slots) || input.slots.length === 0) {
      throw new WorldCampaignStoreError(400, "slots_required");
    }
    if (input.slots.length > WORLD_CAMPAIGN_LIMITS.maxSlots) {
      throw new WorldCampaignStoreError(400, "too_many_slots");
    }
    const executionMode: WorldCampaignExecutionMode = VALID_MODES.has(input.executionMode)
      ? input.executionMode
      : "parallel";

    const existingIndex = input.id ? playbooks.findIndex((p) => p.id === input.id) : -1;
    const existing = existingIndex >= 0 ? playbooks[existingIndex]! : null;
    if (!existing && playbooks.length >= WORLD_CAMPAIGN_LIMITS.maxPlaybooks) {
      throw new WorldCampaignStoreError(409, "playbook_limit_reached");
    }

    const slots: WorldCampaignPlaybookSlot[] = [];
    for (const rawSlot of input.slots) {
      const clean = sanitizeStoredPlaybookSlot(rawSlot, executionMode);
      if (!clean) throw new WorldCampaignStoreError(400, "invalid_slot_commodore");
      slots.push(clean);
    }

    const now = Date.now();
    const saved: WorldCampaignPlaybook = {
      id: existing?.id ?? randomUUID(),
      name,
      description: cleanMultiLine(input.description, WORLD_CAMPAIGN_LIMITS.maxPlaybookDescriptionChars),
      executionMode,
      slots,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      usageCount: existing?.usageCount ?? 0,
    };

    if (existingIndex >= 0) {
      playbooks = playbooks.map((p, idx) => (idx === existingIndex ? saved : p));
    } else {
      playbooks = [saved, ...playbooks];
    }
    persistToDisk();
    return saved;
  }

  function deletePlaybook(playbookId: string): string {
    const exists = playbooks.some((p) => p.id === playbookId);
    if (!exists) throw new WorldCampaignStoreError(404, "unknown_playbook");
    playbooks = playbooks.filter((p) => p.id !== playbookId);
    persistToDisk();
    return playbookId;
  }

  return {
    list,
    saveDraft,
    dispatch,
    updateStatus,
    savePlaybook,
    deletePlaybook,
  };
}

export type WorldCampaignStore = ReturnType<typeof createWorldCampaignStore>;
