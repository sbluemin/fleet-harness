import { createDurableJsonStore } from "@fleet-console/infra";

import {
  budgetUsedPercent,
  geminiTurnCostPicoUsd,
  normalizeBudgetUsd,
  picoUsdFromUsd,
  spendWeekBounds,
  usdFromPicoUsd,
} from "./gemini-pricing.js";
import type {
  GeminiBlockObservation,
  GeminiBlockReason,
  GeminiUsageObservation,
  GeminiUsagePort,
} from "./gemini-usage.js";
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
 * Gemini 지출 원장.
 *
 * Gemini API는 잔액·지출·한도를 API로 주지 않는다(2026-11-18 실측: /usage·/quota·/billing 등
 * 404). 그래서 게이트웨이가 응답마다 넘겨 준 usageMetadata 토큰에 확인한 단가를 곱해 누적한다.
 * 주 경계·자동 리셋은 없으며, 예산을 저장(같은 금액 포함)하거나 삭제할 때 누적 지출을 0으로
 * 초기화한다. 단가·예산 계산은 `gemini-pricing.ts`가 갖는다.
 *
 * 자리는 호스트가 넘긴다 — 이 모듈은 데이터 루트를 찾지 않는다(`last-good.ts`와 같은 규칙).
 * 저장 파일은 누적 지출과 예산 상한, 마지막 402·429뿐이고 키·요청 본문은 담지 않는다.
 * 기존 주별 원장(v1)은 전환 시점에 화면에 보이던 그 주 사용액과 기존 상한만 1회 승계하고,
 * 이전 달·주 기록은 다시 합산하지 않은 채 보존한다.
 *
 * 금액은 pico-USD 정수(bigint)로만 더하고, 파일에는 십진 정수 문자열로 쓴다. 부동소수 누적은
 * 하지 않는다.
 */
export interface GeminiSpendLedger extends GeminiUsagePort {
  /** 현재 누적 지출과 아직 유효한 마지막 차단. `at` 생략 시 지금. */
  read(at?: number): GeminiSpendReading;
  /**
   * 예산 상한(USD) 설정. 같은 금액을 포함해 유효한 저장이면 누적 지출을 0으로 초기화한다.
   * 0 이하·숫자 아님·형식 오류면 저장·초기화하지 않고 false를 돌려준다(핸들러가 400으로 옮긴다).
   */
  setBudget(value: unknown): boolean;
  /** 예산 상한을 미설정으로 돌리고 누적 지출을 0으로 초기화한다. 이후 지출은 계속 누적한다. */
  clearBudget(): void;
}

export interface GeminiSpendReading {
  readonly spend: ProviderSpend;
  /** 마지막 402·429. 다음 `observeUsage`가 걷는다. */
  readonly block?: ProviderBlock;
}

export interface GeminiSpendLedgerDeps {
  readonly filePath: string;
  readonly now?: () => number;
  /**
   * 누적·예산·차단이 바뀌었을 때. 호스트가 사용량 캐시를 무효화하는 자리다.
   * 실패는 삼킨다 — 원장은 추론 경로의 곁다리다.
   */
  readonly onChange?: () => void;
}

interface StoredBlock {
  readonly httpStatus: 402 | 429;
  readonly reason: GeminiBlockReason;
  readonly at: number;
  readonly model?: string;
  readonly code?: string;
  readonly message?: string;
}

interface GeminiSpendDocument {
  readonly version: 2;
  /** 누적 지출(pico-USD 십진 정수 문자열). 예산 저장·삭제 시 "0"으로 초기화된다. */
  readonly spentPicoUsd: string;
  /** 사람이 정한 예산 상한(USD 십진 문자열). 없으면 금액만 보인다. */
  readonly budgetUsd?: string;
  readonly block?: StoredBlock;
  /** 레거시 달·주 누적 기록. v1→v2 전환 시 1회 승계 뒤에는 읽지도 쓰지도 않고 보존만 한다. */
  readonly months?: Readonly<Record<string, string>>;
  readonly weeks?: Readonly<Record<string, string>>;
}

interface SanitizedDocument {
  readonly document: GeminiSpendDocument;
  readonly migrated: boolean;
}

const EMPTY_DOCUMENT: GeminiSpendDocument = { version: 2, spentPicoUsd: "0" };

export function createGeminiSpendLedger(deps: GeminiSpendLedgerDeps): GeminiSpendLedger {
  const now = deps.now ?? Date.now;
  let migratedOnLoad = false;
  const store = createDurableJsonStore<GeminiSpendDocument>({
    filePath: deps.filePath,
    lockDir: `${deps.filePath}.lock`,
    lockOwnerFileName: "owner.json",
    sanitize: (value) => {
      const result = sanitizeDocument(value, now);
      if (result.migrated) migratedOnLoad = true;
      return result.document;
    },
    sensitivity: "sensitive",
    tempCleanupPrefix: "gemini-spend.json.",
  });
  let document: GeminiSpendDocument = loadDocument();

  function loadDocument(): GeminiSpendDocument {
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

  function commit(next: GeminiSpendDocument): void {
    document = next;
    try {
      store.save(next);
    } catch {
      // 디스크가 거절해도 이번 프로세스의 누적·예산은 남는다.
    }
    try {
      deps.onChange?.();
    } catch {
      // 구독자가 실패해도 원장은 그대로다.
    }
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
      return { spend, ...(block !== undefined ? { block } : {}) };
    },

    observeUsage(observation) {
      try {
        const at = Number.isFinite(observation.at) ? observation.at : now();
        const cost = geminiTurnCostPicoUsd(observation, at);
        // 성공한 턴은 이전 차단을 걷는다(포트 계약). 0토큰 관측은 누적을 바꾸지 않으므로
        // 지울 차단이 없으면 파일도 건드리지 않는다.
        if (cost === 0n && document.block === undefined) return;
        const spentPicoUsd = (currentSpentPico() + cost).toString();
        const { block: _cleared, ...rest } = document;
        commit({ ...rest, spentPicoUsd });
      } catch {
        // 원장 실패는 추론을 막지 않는다.
      }
    },

    observeBlock(observation: GeminiBlockObservation) {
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
      commit({ ...document, budgetUsd, spentPicoUsd: "0" });
      return true;
    },

    clearBudget() {
      if (document.budgetUsd === undefined && currentSpentPico() === 0n) return;
      const { budgetUsd: _removed, ...rest } = document;
      commit({ ...rest, spentPicoUsd: "0" });
    },
  };
}

function sanitizeBlock(value: unknown): StoredBlock | undefined {
  if (!isRecord(value)) return undefined;
  const httpStatus = value.httpStatus;
  const reason = value.reason;
  const at = safeTime(value.at);
  if ((httpStatus !== 402 && httpStatus !== 429) || at === undefined) return undefined;
  if (reason !== "balance_depleted" && reason !== "rate_limited") return undefined;
  return {
    httpStatus,
    reason,
    at,
    ...(typeof value.model === "string" && value.model.length <= 64 ? { model: value.model } : {}),
    ...(typeof value.code === "string" && value.code.length <= MAX_BLOCK_TEXT ? { code: value.code } : {}),
    ...(typeof value.message === "string" && value.message.length <= MAX_BLOCK_TEXT + 1 ? { message: value.message } : {}),
  };
}

/**
 * 깨진 파일·손으로 고친 값은 버린다.
 * v2는 누적 지출을 그대로 읽고, 레거시 v1 주별 문서는 전환 시점 주의 사용액과 기존 상한만 1회 승계한다.
 */
function sanitizeDocument(value: unknown, now: () => number): SanitizedDocument {
  if (!isRecord(value)) return { document: EMPTY_DOCUMENT, migrated: false };
  if (value.version === 2) {
    const spentPicoUsd = sanitizePicoUsd(value.spentPicoUsd) ?? "0";
    const budgetUsd = normalizeBudgetUsd(value.budgetUsd);
    const block = sanitizeBlock(value.block);
    const months = sanitizeAmounts(value.months, MONTH_KEY_PATTERN);
    const weeks = sanitizeAmounts(value.weeks, WEEK_KEY_PATTERN);
    return {
      migrated: false,
      document: {
        version: 2,
        spentPicoUsd,
        ...(budgetUsd !== undefined ? { budgetUsd } : {}),
        ...(block !== undefined ? { block } : {}),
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
    return {
      migrated: true,
      document: {
        version: 2,
        spentPicoUsd,
        ...(budgetUsd !== undefined ? { budgetUsd } : {}),
        ...(block !== undefined ? { block } : {}),
        ...(months !== undefined ? { months } : {}),
        ...(weeks !== undefined ? { weeks } : {}),
      },
    };
  }
  return { document: EMPTY_DOCUMENT, migrated: false };
}
