import { createDurableJsonStore } from "@fleet-console/infra";

import { priceAnthropicTurn } from "./anthropic-pricing.js";
import type {
  AnthropicBlockObservation,
  AnthropicBlockReason,
  AnthropicUsagePort,
} from "./anthropic-usage.js";
import {
  budgetUsedPercent,
  normalizeBudgetUsd,
  picoUsdFromUsd,
  spendWeekBounds,
  usdFromPicoUsd,
} from "./gemini-pricing.js";
import {
  clampText,
  isRecord,
  MAX_BLOCK_TEXT,
  MONTH_KEY_PATTERN,
  safeTime,
  sanitizeAmounts,
  sanitizePicoUsd,
  WEEK_KEY_PATTERN,
} from "./ledger-document.js";
import type { ProviderBlock, ProviderSpend } from "./types.js";

/**
 * Anthropic 지출 원장.
 *
 * 크레딧 잔액을 읽을 API가 없으므로(2026-11-18 실측) 게이트웨이가 응답마다 넘겨 준 usage 토큰에 확인한 단가를
 * 곱해 누적한다. 주 경계·자동 리셋은 없으며, 예산을 저장(같은 금액 포함)하거나 삭제할 때 누적 지출을 0으로
 * 초기화한다. 이 원장은 "플릿이 센 누적 사용액"이지 크레딧 잔액이 아니다. 단가·계산은 `anthropic-pricing.ts`가 갖는다.
 *
 * 자리는 호스트가 넘긴다. 저장 파일은 누적 지출과 예산 상한, 마지막 차단, 추정·미단가 모델 기록뿐이고 키·요청 본문은
 * 담지 않는다. 기존 주별 원장(v1)은 전환 시점에 화면에 보이던 그 주 사용액·상한·추정/미단가 기록만 1회 승계하고,
 * 이전 달·주 기록은 다시 합산하지 않은 채 보존한다.
 *
 * 금액은 pico-USD 정수(bigint)로만 더하고, 파일에는 십진 정수 문자열로 쓴다.
 */
export interface AnthropicSpendLedger extends AnthropicUsagePort {
  /** 현재 누적 지출과 아직 유효한 마지막 차단. `at` 생략 시 지금. */
  read(at?: number): AnthropicSpendReading;
  /**
   * 예산 상한(USD) 설정. 같은 금액을 포함해 유효한 저장이면 누적 지출을 0으로 초기화한다.
   * 0 이하·숫자 아님·형식 오류면 저장·초기화하지 않고 false.
   */
  setBudget(value: unknown): boolean;
  /** 예산 상한을 미설정으로 돌리고 누적 지출을 0으로 초기화한다. 이후 지출은 계속 누적한다. */
  clearBudget(): void;
}

export interface AnthropicSpendReading {
  readonly spend: ProviderSpend;
  /** 마지막 거절. 다음 `observeUsage`가 걷는다. */
  readonly block?: ProviderBlock;
}

export interface AnthropicSpendLedgerDeps {
  readonly filePath: string;
  readonly now?: () => number;
  /** 누적·예산·차단·한도가 바뀌었을 때. 호스트가 사용량 캐시를 무효화하는 자리다. 실패는 삼킨다. */
  readonly onChange?: () => void;
}

interface StoredBlock {
  readonly httpStatus: 400 | 402 | 429;
  readonly reason: AnthropicBlockReason;
  readonly at: number;
  readonly model?: string;
  readonly code?: string;
  readonly message?: string;
}

interface AnthropicSpendDocument {
  readonly version: 2;
  /** 누적 지출(pico-USD 십진 정수 문자열). 예산 저장·삭제 시 "0"으로 초기화된다. */
  readonly spentPicoUsd: string;
  /** 사람이 정한 예산 상한(USD 십진 문자열). 없으면 금액만 보인다. */
  readonly budgetUsd?: string;
  readonly block?: StoredBlock;
  /**
   * 단가표에 없는 버전을 같은 가족의 가장 최근 표 버전 단가로 **추정해** 센 턴 — 상류 id → 기록.
   * 현재 누적 기간(마지막 예산 저장·삭제 이후)의 추정치만 담으며, 예산 저장·삭제 시 함께 초기화된다.
   * 정확한 단가로 센 턴은 여기에 없다.
   */
  readonly estimates?: Readonly<Record<string, StoredEstimate>>;
  /**
   * 가족이 표에 없어 **세지 못한** 턴 — 상류 id → 횟수. 지출에는 더하지 않는다(0으로도 지어내지 않는다).
   * 예산 저장·삭제 시 누적과 함께 초기화된다.
   */
  readonly unpriced?: Readonly<Record<string, StoredUnpriced>>;
  /** 레거시 달·주 누적 기록. v1→v2 전환 시 1회 승계 뒤에는 읽지도 쓰지도 않고 보존만 한다. */
  readonly months?: Readonly<Record<string, string>>;
  readonly weeks?: Readonly<Record<string, string>>;
}

interface StoredEstimate {
  /** 단가를 가져온 표의 상류 id. */
  readonly pricedAs: string;
  readonly turns: number;
  /** 이 상류 id의 추정 지출 합(pico-USD 십진 정수 문자열). */
  readonly costPicoUsd: string;
  readonly lastAt: number;
}

interface StoredUnpriced {
  readonly turns: number;
  readonly lastAt: number;
}

interface SanitizedDocument {
  readonly document: AnthropicSpendDocument;
  readonly migrated: boolean;
}

const MAX_MODELS = 16;
const MAX_MODEL_ID_LENGTH = 64;

const EMPTY_DOCUMENT: AnthropicSpendDocument = { version: 2, spentPicoUsd: "0" };

export function createAnthropicSpendLedger(deps: AnthropicSpendLedgerDeps): AnthropicSpendLedger {
  const now = deps.now ?? Date.now;
  let migratedOnLoad = false;
  const store = createDurableJsonStore<AnthropicSpendDocument>({
    filePath: deps.filePath,
    lockDir: `${deps.filePath}.lock`,
    lockOwnerFileName: "owner.json",
    sanitize: (value) => {
      const result = sanitizeDocument(value, now);
      if (result.migrated) migratedOnLoad = true;
      return result.document;
    },
    sensitivity: "sensitive",
    tempCleanupPrefix: "anthropic-spend.json.",
  });
  let document: AnthropicSpendDocument = loadDocument();

  function loadDocument(): AnthropicSpendDocument {
    migratedOnLoad = false;
    try {
      const loaded = store.load();
      if (migratedOnLoad) {
        try {
          store.save(loaded);
        } catch {
          // 디스크가 거절해도 이번 프로세스의 전환 결과는 메모리에 남는다.
        }
      }
      return loaded;
    } catch {
      // 깨진 파일은 없는 것과 같다. 다음 관측이 다시 쓴다.
      return EMPTY_DOCUMENT;
    }
  }

  function notify(): void {
    try {
      deps.onChange?.();
    } catch {
      // 구독자가 실패해도 원장은 그대로다.
    }
  }

  function commit(next: AnthropicSpendDocument): void {
    document = next;
    try {
      store.save(next);
    } catch {
      // 디스크가 거절해도 이번 프로세스의 누적·예산은 남는다.
    }
    notify();
  }

  function currentSpentPico(): bigint {
    const clean = sanitizePicoUsd(document.spentPicoUsd);
    return clean !== undefined ? BigInt(clean) : 0n;
  }

  /** 아직 유효한 마지막 차단. 주 경계로 자동 해제하지 않고 다음 성공 사용량이 걷는다. */
  function currentBlock(at: number): ProviderBlock | undefined {
    const block = document.block;
    if (block === undefined || block.at > at) return undefined;
    return block;
  }

  return {
    read(at = now()) {
      const spentPicoUsd = currentSpentPico();
      const budget = document.budgetUsd;
      const budgetPicoUsd = budget === undefined ? undefined : picoUsdFromUsd(budget);
      const usedPercent = budgetPicoUsd === undefined ? undefined : budgetUsedPercent(spentPicoUsd, budgetPicoUsd);
      const spend: ProviderSpend = {
        currency: "USD",
        spent: usdFromPicoUsd(spentPicoUsd),
        ...(budget !== undefined && usedPercent !== undefined ? { budget, usedPercent } : {}),
        basis: "fleet_measured",
      };
      const block = currentBlock(at);
      return {
        spend,
        ...(block !== undefined ? { block } : {}),
      };
    },

    observeUsage(observation) {
      try {
        const at = Number.isFinite(observation.at) ? observation.at : now();
        const model = observation.model.slice(0, MAX_MODEL_ID_LENGTH);
        const turn = priceAnthropicTurn(observation);
        // 성공한 턴은 이전 차단을 걷는다(포트 계약). 0원 관측은 누적을 바꾸지 않으므로 지울 차단이 없으면
        // 파일도 건드리지 않는다. 추정·단가 없음은 0원이어도 남긴다 — 그 기록이 이 자리의 목적이다.
        if (turn !== undefined && turn.costPicoUsd === 0n && !turn.estimated && document.block === undefined) return;
        const { block: _cleared, ...rest } = document;
        if (turn === undefined) {
          // 가족이 표에 없다: 비용을 지어내지 않고, 센 턴이 아니라 못 센 턴으로만 남긴다.
          const unpriced = { ...document.unpriced };
          const previous = unpriced[model];
          if (previous === undefined && Object.keys(unpriced).length >= MAX_MODELS) {
            if (document.block !== undefined) commit(rest);
            return;
          }
          unpriced[model] = { turns: (previous?.turns ?? 0) + 1, lastAt: at };
          commit({ ...rest, unpriced });
          return;
        }
        const spentPicoUsd = (currentSpentPico() + turn.costPicoUsd).toString();
        if (!turn.estimated) {
          commit({ ...rest, spentPicoUsd });
          return;
        }
        const estimates = { ...document.estimates };
        const previous = estimates[model];
        if (previous !== undefined || Object.keys(estimates).length < MAX_MODELS) {
          estimates[model] = {
            pricedAs: turn.pricedAs,
            turns: (previous?.turns ?? 0) + 1,
            costPicoUsd: (BigInt(previous?.costPicoUsd ?? "0") + turn.costPicoUsd).toString(),
            lastAt: at,
          };
        }
        commit({ ...rest, spentPicoUsd, estimates });
      } catch {
        // 원장 실패는 추론을 막지 않는다.
      }
    },

    observeBlock(observation: AnthropicBlockObservation) {
      try {
        const at = Number.isFinite(observation.at) ? observation.at : now();
        commit({
          ...document,
          block: {
            httpStatus: observation.httpStatus,
            reason: observation.reason,
            at,
            model: observation.model,
            ...(observation.code !== undefined ? { code: clampText(observation.code) } : {}),
            ...(observation.message !== undefined ? { message: clampText(observation.message) } : {}),
          },
        });
      } catch {
        // 원장 실패는 추론을 막지 않는다.
      }
    },

    setBudget(value) {
      const budgetUsd = normalizeBudgetUsd(value);
      if (budgetUsd === undefined) return false;
      const { estimates: _estimates, unpriced: _unpriced, ...rest } = document;
      commit({ ...rest, budgetUsd, spentPicoUsd: "0" });
      return true;
    },

    clearBudget() {
      if (
        document.budgetUsd === undefined
        && currentSpentPico() === 0n
        && document.estimates === undefined
        && document.unpriced === undefined
      ) {
        return;
      }
      const { budgetUsd: _removed, estimates: _estimates, unpriced: _unpriced, ...rest } = document;
      commit({ ...rest, spentPicoUsd: "0" });
    },
  };
}

function sanitizeBlock(value: unknown): StoredBlock | undefined {
  if (!isRecord(value)) return undefined;
  const httpStatus = value.httpStatus;
  const reason = value.reason;
  const at = safeTime(value.at);
  if ((httpStatus !== 400 && httpStatus !== 402 && httpStatus !== 429) || at === undefined) return undefined;
  if (reason !== "balance_depleted" && reason !== "spend_limit" && reason !== "rate_limited") return undefined;
  return {
    httpStatus,
    reason,
    at,
    ...(typeof value.model === "string" && value.model.length <= 64 ? { model: value.model } : {}),
    ...(typeof value.code === "string" && value.code.length <= MAX_BLOCK_TEXT ? { code: value.code } : {}),
    ...(typeof value.message === "string" && value.message.length <= MAX_BLOCK_TEXT + 1 ? { message: value.message } : {}),
  };
}

function sanitizeEstimate(value: unknown): StoredEstimate | undefined {
  if (!isRecord(value)) return undefined;
  const lastAt = safeTime(value.lastAt);
  const turns = safeTime(value.turns);
  if (lastAt === undefined || turns === undefined) return undefined;
  if (typeof value.pricedAs !== "string" || value.pricedAs.length > MAX_MODEL_ID_LENGTH) return undefined;
  const costPicoUsd = sanitizePicoUsd(value.costPicoUsd);
  if (costPicoUsd === undefined) return undefined;
  return { pricedAs: value.pricedAs, turns, costPicoUsd, lastAt };
}

function sanitizeUnpriced(value: unknown): StoredUnpriced | undefined {
  if (!isRecord(value)) return undefined;
  const lastAt = safeTime(value.lastAt);
  const turns = safeTime(value.turns);
  return lastAt === undefined || turns === undefined ? undefined : { turns, lastAt };
}

/** 상류 id → 기록 맵. 형식이 틀린 id·기록은 버리고 {@link MAX_MODELS}개까지만 남긴다. */
function sanitizeModelRecords<T>(
  value: unknown,
  sanitizeEntry: (entry: unknown) => T | undefined,
): Record<string, T> | undefined {
  if (!isRecord(value)) return undefined;
  const kept: Record<string, T> = {};
  for (const [model, entry] of Object.entries(value)) {
    if (model.length > MAX_MODEL_ID_LENGTH || Object.keys(kept).length >= MAX_MODELS) continue;
    const clean = sanitizeEntry(entry);
    if (clean !== undefined) kept[model] = clean;
  }
  return Object.keys(kept).length > 0 ? kept : undefined;
}

/** 레거시 v1 주별 기록(주 키 → 상류 id → 기록)에서 전환 주만 꺼낼 때 쓴다. */
function sanitizeLegacyPeriodRecords<T>(
  value: unknown,
  sanitizeEntry: (entry: unknown) => T | undefined,
): Record<string, Record<string, T>> | undefined {
  if (!isRecord(value)) return undefined;
  const result: Record<string, Record<string, T>> = {};
  for (const [key, models] of Object.entries(value)) {
    if (!WEEK_KEY_PATTERN.test(key)) continue;
    const kept = sanitizeModelRecords(models, sanitizeEntry);
    if (kept !== undefined) result[key] = kept;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

/**
 * 깨진 파일·손으로 고친 값은 버린다.
 * v2는 누적 지출·모델 기록을 그대로 읽고, 레거시 v1 주별 문서는 전환 시점 주의 사용액·상한·모델 기록만 1회 승계한다.
 */
function sanitizeDocument(value: unknown, now: () => number): SanitizedDocument {
  if (!isRecord(value)) return { document: EMPTY_DOCUMENT, migrated: false };
  if (value.version === 2) {
    const spentPicoUsd = sanitizePicoUsd(value.spentPicoUsd) ?? "0";
    const budgetUsd = normalizeBudgetUsd(value.budgetUsd);
    const block = sanitizeBlock(value.block);
    const estimates = sanitizeModelRecords(value.estimates, sanitizeEstimate);
    const unpriced = sanitizeModelRecords(value.unpriced, sanitizeUnpriced);
    const months = sanitizeAmounts(value.months, MONTH_KEY_PATTERN);
    const weeks = sanitizeAmounts(value.weeks, WEEK_KEY_PATTERN);
    return {
      migrated: false,
      document: {
        version: 2,
        spentPicoUsd,
        ...(budgetUsd !== undefined ? { budgetUsd } : {}),
        ...(block !== undefined ? { block } : {}),
        ...(estimates !== undefined ? { estimates } : {}),
        ...(unpriced !== undefined ? { unpriced } : {}),
        ...(months !== undefined ? { months } : {}),
        ...(weeks !== undefined ? { weeks } : {}),
      },
    };
  }
  if (value.version === 1) {
    const transitionAt = now();
    const bounds = spendWeekBounds(transitionAt);
    const months = sanitizeAmounts(value.months, MONTH_KEY_PATTERN);
    const weeks = sanitizeAmounts(value.weeks, WEEK_KEY_PATTERN);
    const spentPicoUsd = weeks?.[bounds.key] ?? "0";
    const budgetUsd = normalizeBudgetUsd(value.budgetUsd);
    const rawBlock = sanitizeBlock(value.block);
    const block = rawBlock !== undefined && rawBlock.at >= bounds.periodStart && rawBlock.at <= transitionAt
      ? rawBlock
      : undefined;
    const periodEstimates = sanitizeLegacyPeriodRecords(value.estimates, sanitizeEstimate);
    const periodUnpriced = sanitizeLegacyPeriodRecords(value.unpriced, sanitizeUnpriced);
    const estimates = periodEstimates?.[bounds.key];
    const unpriced = periodUnpriced?.[bounds.key];
    return {
      migrated: true,
      document: {
        version: 2,
        spentPicoUsd,
        ...(budgetUsd !== undefined ? { budgetUsd } : {}),
        ...(block !== undefined ? { block } : {}),
        ...(estimates !== undefined ? { estimates } : {}),
        ...(unpriced !== undefined ? { unpriced } : {}),
        ...(months !== undefined ? { months } : {}),
        ...(weeks !== undefined ? { weeks } : {}),
      },
    };
  }
  return { document: EMPTY_DOCUMENT, migrated: false };
}
