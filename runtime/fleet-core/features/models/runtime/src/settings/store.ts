import { createDurableJsonStore } from "@fleet-console/infra";

import { defaultEffortSelection } from "@fleet-console/protocol/features/models/runtime/src/model-family";
import { findCatalogModel } from "../models.js";
import {
  ROSTER_SEED_VERSION,
  exposableEffortLadder,
  normalizeModelPoolSettings,
  type StoredModelSettings,
  type ModelPoolUpdateValue,
} from "./index.js";

export interface ModelSettingsStore {
  readonly path: string;
  readonly read: () => StoredModelSettings;
  /** 모델 선별만 교체하고 나머지 설정은 보존한다. */
  readonly write: (value: ModelPoolUpdateValue | undefined) => StoredModelSettings;
  /**
   * 모델 로스터 일회 이행 — `rosterSeedVersion` 표식이 {@link ROSTER_SEED_VERSION}에 닿지 않은 설치에서 한 번만 돈다. 표식이
   * 가리키는 판보다 뒤의 단계만 돈다.
   *
   * 1판(Claude 시드):
   * - `models` 키 부재(한 번도 고르지 않음): 주어진 모델을 로스터로 써 넣는다.
   * - Claude 항목 없이 비어 있지 않은 목록: 주어진 모델을 뒤에 더한다 — 예전에는 Claude가 늘 깔려 있었으므로, Claude 없는
   *   목록은 Claude를 끈다는 선택이 아니었다.
   * - 빈 배열(사용자가 모두 끔)·Claude 항목이 이미 있는 목록: 목록은 건드리지 않는다.
   *
   * 2판(Claude 호스트 전용 일회 해제): 남아 있는 Claude 항목의 `hostOnly:true`를 지운다. Claude 호스트 전용이 무시되던 시기의
   * 값이라 화면은 그것을 꺼진 것으로 보였다. 다른 공급자의 표식과 노출 강도는 그대로다.
   *
   * 3판(Claude 1M 단일화): 읽기 정규화가 이미 bare/200k scoped Claude id를 가족의 1M id로 접고 같은 가족 두 행을 합쳤다
   * (노출 강도 합집합·호스트 전용 OR). 이 판은 그 정준형을 표식과 함께 파일에 영속할 뿐, 끈 Claude·빈 로스터·호스트 전용을
   * 되살리거나 해제하지 않는다.
   *
   * 4판(켠 목록 = 위임 후보): `hostOnly: true` 항목을 켠 목록에서 뺀다. 2판이 풀어 둔 Claude는 남는다.
   * 이어서 정규화가 계열당 창이 가장 큰 변형 하나만 남기고, 강도에 low·medium·high를 합친다. 반환값은 1·2·4판의
   * 목록 변경만 알린다.
   *
   * 5판(high 선택): 읽기 정규화가 구 목록에 합친 high와 독립 강도 의미 표식을 영속한다.
   * CLI·HTTP가 이행 전에 새로 쓴 high 끔도 독립 표식으로 보존한다.
   *
   * 어느 경우든 표식을 남기므로 다시 불러도, 그 뒤 사용자가 Claude를 꺼도 되돌리지 않는다(멱등).
   * 목록을 바꿨으면 true.
   */
  readonly seedModels: (ids: readonly string[]) => boolean;
}

export interface CreateModelSettingsStoreDeps {
  /** 이 설정 파일의 절대 경로. 기본값을 두면 넘기는 것을 잊은 호출자가 사용자의 다른 자리를 읽고 덮어쓴다. */
  readonly filePath: string;
  readonly now?: () => number;
  readonly staleLockMs?: number;
  readonly timeoutMs?: number;
}

const isClaudeEntry = (id: string): boolean => findCatalogModel(id)?.provider === "claude";

interface LegacyRosterModel {
  readonly id: string;
  readonly efforts?: readonly string[];
  readonly hostOnly?: boolean;
}

export function createModelSettingsStore(
  deps: CreateModelSettingsStoreDeps,
): ModelSettingsStore {
  const store = createDurableJsonStore<StoredModelSettings>({
    filePath: deps.filePath,
    sanitize: (value) => normalizeModelPoolSettings(value),
    sensitivity: "sensitive",
    timeoutMs: deps.timeoutMs,
    staleLockMs: deps.staleLockMs,
    tempCleanupPrefix: "settings.json.",
    now: deps.now,
  });

  return {
    path: deps.filePath,
    read: () => store.load(),
    write: (value) => store.update((current) => normalizeModelPoolSettings({
      version: 1,
      // 우선순위는 이 update 계약이 나르지 않는 별도 표면의 설정이다. 이월하지 않으면
      // 무관한 모델 노출 저장 한 번이 사용자의 소진 순서를 지운다.
      ...(current.providerPriority ? { providerPriority: current.providerPriority } : {}),
      // 새 강도 선택의 의미만 표시한다. 로스터 표식은 그대로 이월하여 아직 끝내지 않은 이행을 건너뛰지 않는다.
      effortSelectionVersion: 1,
      ...(current.rosterSeedVersion !== undefined ? { rosterSeedVersion: current.rosterSeedVersion } : {}),
      // 선별을 저장하는 것은 그 자체로 선택이다. 모델이 없으면 빈 배열로 남겨 기본 로스터 이행과 구별한다.
      models: [],
      ...(value ?? {}),
    })),
    seedModels: (ids) => {
      let seeded = false;
      store.update((current) => {
        const from = current.rosterSeedVersion ?? 0;
        if (from >= ROSTER_SEED_VERSION) {
          // 최신 로스터·강도 표식이 이미 있으면 부팅 시 불필요한 재저장을 건너뛴다.
          // 디스크에 남아 있는 미지원 항목은 읽기 정규화에서만 무시하고 원본 파일을 건드리지 않는다.
          if (current.effortSelectionVersion === 1) return undefined;
          return normalizeModelPoolSettings({ ...current, effortSelectionVersion: 1 });
        }
        let models = current.models;
        if (from < 1) {
          // 새로 켜는 모델과 같다. 강도 없이 넣으면 사다리 전체로 읽혀 xhigh·max가 기본으로 켜진다.
          // 이미 저장된 항목의 부재(전체)는 4판 이행이 그대로 둔다.
          const seed = ids.map((id) => {
            const model = findCatalogModel(id);
            const efforts = model ? defaultEffortSelection(exposableEffortLadder(model)) : undefined;
            return { id, ...(efforts ? { efforts: [...efforts] } : {}) };
          });
          if (models === undefined) {
            seeded = true;
            models = seed;
          } else if (models.length > 0 && !models.some((entry) => isClaudeEntry(entry.id))) {
            seeded = true;
            const present = new Set(models.map((entry) => entry.id));
            models = [...models, ...seed.filter((entry) => !present.has(entry.id))];
          }
        }
        const legacy = models as readonly LegacyRosterModel[] | undefined;
        if (from < 2 && legacy?.some((entry) => entry.hostOnly === true && isClaudeEntry(entry.id))) {
          seeded = true;
          models = legacy.map((entry) => {
            if (entry.hostOnly !== true || !isClaudeEntry(entry.id)) return entry;
            const { hostOnly: _released, ...rest } = entry;
            return rest;
          });
        }
        if (from < 4 && models) {
          const rows = models as readonly LegacyRosterModel[];
          const kept = rows
            .filter((entry) => entry.hostOnly !== true)
            .map(({ hostOnly: _removed, ...entry }) => entry);
          if (kept.length !== rows.length) seeded = true;
          else if (rosterRulesChange(kept, current.effortSelectionVersion)) seeded = true;
          models = kept;
        }
        return normalizeModelPoolSettings({ ...current, ...(models !== undefined ? { models } : {}), rosterSeedVersion: ROSTER_SEED_VERSION, effortSelectionVersion: 1 });
      });
      return seeded;
    },
  };
}

function rosterRulesChange(models: readonly LegacyRosterModel[], effortSelectionVersion: 1 | undefined): boolean {
  const before = normalizeModelPoolSettings({ version: 1, models, rosterSeedVersion: 3, effortSelectionVersion }).models;
  const after = normalizeModelPoolSettings({ version: 1, models, rosterSeedVersion: 4, effortSelectionVersion }).models;
  return JSON.stringify(before) !== JSON.stringify(after);
}
