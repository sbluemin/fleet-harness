import fs from "node:fs";
import path from "node:path";
import type { createCommodoreOwnership } from "./ownership.js";
import { createCommodoreStore, type CommodoreStore } from "./store.js";
import type { CommodoreCoordinates } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { MAX_TRANSCRIPT_TEXT } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { CommodoreStoreError } from "./errors.js";
import type { CommodoreMessageInput } from "./messaging.js";
import { canonicalModelId, clampRosterEffort, findRosterRow, isAgentEffort, rosterRowEfforts, type ModelRosterTarget } from "@fleet-console/protocol/features/ai-gateway/shared/models";
import type { ModelRosterHost } from "../../ai-gateway/host/model-ports.js";

/** 생성 도구에서 모델을 생략했을 때의 사령관·지휘관 기본 좌표. */
const CREATE_DEFAULTS = { model: "opus[1m]", effort: "high", commanderEffort: "medium" } as const;

export interface CommodoreCreateInput {
  readonly alias: string;
  readonly theaters: readonly string[];
  readonly description: string;
  readonly handoff: string;
  readonly memoryRefs?: readonly string[];
  readonly model?: string;
  readonly effort?: CommodoreCoordinates["effort"];
  readonly commanderModel?: string;
  readonly commanderEffort?: string;
}

/** 생성 도구와 편집 화면의 저장 API에서만 사용한다. 라우팅 선택에는 관여하지 않는다. */
export async function personModelRow(models: Pick<ModelRosterHost, "personModel"> | undefined, target: ModelRosterTarget, model: string) {
  if (!models) throw new CommodoreStoreError("provider_status_unavailable", undefined, { model });
  const result = await models.personModel(target, canonicalModelId(model));
  if ("error" in result) throw new CommodoreStoreError(result.error, undefined, { model });
  return result.row;
}

/** 사령관 전용 생성 경로. 초기화는 비공개 staging 저장소에서 끝낸 뒤 한 번에 공개한다. */
export function createCommodoreCreator(deps: {
  readonly ownership: ReturnType<typeof createCommodoreOwnership>;
  readonly store: CommodoreStore;
  readonly sendMessage: (from: string, input: CommodoreMessageInput) => { readonly messageId: string; readonly to: string; readonly delivered: boolean };
  readonly models?: Pick<ModelRosterHost, "personModel" | "roster" | "enabled">;
  readonly created?: (commodoreId: string) => void;
}) {
  return async (sourceId: string, input: CommodoreCreateInput) => {
    deps.ownership.assertWritable(sourceId);
    const handoff = typeof input.handoff === "string" ? input.handoff.trim() : "";
    if (!handoff || handoff.length > MAX_TRANSCRIPT_TEXT) throw new CommodoreStoreError("invalid_request");
    if (!deps.store.read(sourceId)) throw new CommodoreStoreError("unknown_commodore");
    const coordinate = async (target: ModelRosterTarget, model: string | undefined, effort: string | undefined, fallbackEffort: string) => {
      const row = model !== undefined ? await personModelRow(deps.models, target, model) : findRosterRow(deps.models?.roster(target), CREATE_DEFAULTS.model);
      const id = row?.launch.model ?? CREATE_DEFAULTS.model;
      const ladder = rosterRowEfforts(row);
      if (effort !== undefined && ladder.length > 0 && !ladder.includes(effort)) throw new CommodoreStoreError("invalid_effort", undefined, { model: id, efforts: ladder });
      const chosen = effort ?? (row ? clampRosterEffort(ladder, fallbackEffort) : fallbackEffort);
      return { model: id, ...(chosen !== undefined ? { effort: chosen } : {}) };
    };
    const own = await coordinate("agent", input.model, input.effort, CREATE_DEFAULTS.effort);
    const commander = await coordinate("launch", input.commanderModel, input.commanderEffort, CREATE_DEFAULTS.commanderEffort);
    // 사람이 명시하지 않은 지휘관 기본값은 기존 활성 목록 검사를 유지한다.
    if (input.commanderModel === undefined && deps.models?.enabled) {
      const enabled = deps.models.enabled();
      if (!enabled) throw new CommodoreStoreError("gateway_settings_unavailable");
      if (!enabled.has(commander.model)) throw new CommodoreStoreError("model_not_enabled", undefined, { model: commander.model });
    }
    deps.ownership.assertWritable(sourceId);
    const { entities } = deps.ownership;
    const ownPaths = new Set(entities.theatersOf(sourceId).map((row) => row.path));
    const theaters = [...new Set(input.theaters.map((root) => {
      if (!path.isAbsolute(root)) throw new CommodoreStoreError("theater_unavailable");
      let canonical: string;
      try {
        canonical = fs.realpathSync.native(root);
        if (!fs.statSync(canonical).isDirectory()) throw new Error();
      } catch { throw new CommodoreStoreError("theater_unavailable"); }
      if (!ownPaths.has(canonical)) throw new CommodoreStoreError("theater_not_owned");
      return canonical;
    }))].map((root) => ({ path: root }));
    // 다른 사령관의 기억이나 파일 경로는 받지 않는다. 복사할 항목만 읽어 출처·검증 시각을 보존한다.
    const memories = [...new Set(input.memoryRefs ?? [])].map((ref) => deps.store.memory.read(sourceId, ref));
    const refs = new Set(memories.map((entry) => entry.ref));
    const id = entities.create(undefined, (newId, directory) => {
      let rows: readonly { readonly path: string }[] = [];
      const staged = createCommodoreStore({
        dirOf: (candidate) => candidate === newId ? directory : null,
        theatersOf: () => rows, theaterIdsOf: () => [],
        replaceTheatersInIndex: (_candidate, next) => { rows = next; },
        emit: () => {},
      });
      staged.setAutoMemoryEnabled(newId, false);
      staged.setAlias(newId, input.alias);
      staged.setTheaters(newId, theaters);
      staged.setDescription(newId, input.description);
      staged.setCoordinates(newId, { model: own.model, effort: isAgentEffort(own.effort) ? own.effort : CREATE_DEFAULTS.effort });
      staged.setCommander(newId, commander);
      for (const entry of memories) staged.memory.copy(newId, { ...entry, links: entry.links.filter((ref) => refs.has(ref)) });
    });
    try {
      deps.created?.(id);
      deps.sendMessage(sourceId, { to: id, text: handoff });
    }
    catch (error) {
      // 호스트 초기화나 첫 인계 전달이 실패하면 공개된 새 UUID를 거둔다. 기존 사령관에는 손대지 않는다.
      const retired = entities.remove(id);
      deps.store.forget(id);
      fs.rmSync(retired, { recursive: true, force: true });
      throw error;
    }
    deps.store.announceCreated(id);
    return { commodoreId: id, target: `commodore:${id}` };
  };
}
