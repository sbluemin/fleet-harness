import type { ConsoleLocale } from "@fleet-console/i18n";
import { memo } from "react";

import { getTransitionalServer } from "../../../../core/client/src/runtime/transitional/index.js";
import type { WorldVillageSpec } from "../../shared/world-types.js";
import { getWorldT } from "../i18n/index.js";
import { WorldIcon } from "./world-icons.js";

const RECAP_BASELINE_STORAGE_KEY = "fleet.theWorld.lastRecapBaseline.v1";

export interface WorldRecapVillageRecord {
  readonly completed: number;
  readonly tier: number;
  readonly asks: number;
}

export interface WorldRecapBaseline {
  readonly savedAt: number;
  readonly villages: Readonly<Record<string, WorldRecapVillageRecord>>;
}

export interface WorldRecapDeltaItem {
  readonly id: string;
  readonly kind: "ask" | "done" | "tier";
  readonly village: WorldVillageSpec;
  readonly delta: number;
}

export function readWorldRecapBaseline(): WorldRecapBaseline | null {
  try {
    const raw = getTransitionalServer()?.storage.get(RECAP_BASELINE_STORAGE_KEY) ?? null;
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const obj = parsed as { savedAt?: unknown; villages?: unknown };
    if (typeof obj.savedAt !== "number" || !obj.villages || typeof obj.villages !== "object") {
      return null;
    }
    const sanitized: Record<string, WorldRecapVillageRecord> = {};
    for (const [vid, val] of Object.entries(obj.villages as Record<string, unknown>)) {
      if (!val || typeof val !== "object") continue;
      const rec = val as Record<string, unknown>;
      sanitized[vid] = {
        completed: typeof rec.completed === "number" ? rec.completed : 0,
        tier: typeof rec.tier === "number" ? rec.tier : 0,
        asks: typeof rec.asks === "number" ? rec.asks : 0,
      };
    }
    return { savedAt: obj.savedAt, villages: sanitized };
  } catch {
    return null;
  }
}

export function writeWorldRecapBaseline(villages: readonly WorldVillageSpec[]): void {
  if (villages.length === 0) return;
  try {
    const map: Record<string, WorldRecapVillageRecord> = {};
    for (const v of villages) {
      map[v.id] = {
        completed: v.completedObjectiveCount,
        tier: v.overallTier,
        asks: v.openAsksCount,
      };
    }
    getTransitionalServer()?.storage.set(
      RECAP_BASELINE_STORAGE_KEY,
      JSON.stringify({ savedAt: Date.now(), villages: map } satisfies WorldRecapBaseline),
    );
  } catch {
    // 저장소 접근 불가 환경에서는 무시한다.
  }
}

export function computeWorldRecapDeltas(
  villages: readonly WorldVillageSpec[],
  baseline: WorldRecapBaseline | null,
): readonly WorldRecapDeltaItem[] {
  if (!baseline) return [];
  const items: WorldRecapDeltaItem[] = [];
  for (const v of villages) {
    const prev = baseline.villages[v.id];
    if (!prev) continue;
    if (v.openAsksCount > prev.asks) {
      items.push({
        id: `${v.id}:ask`,
        kind: "ask",
        village: v,
        delta: v.openAsksCount - prev.asks,
      });
    }
    if (v.completedObjectiveCount > prev.completed) {
      items.push({
        id: `${v.id}:done`,
        kind: "done",
        village: v,
        delta: v.completedObjectiveCount - prev.completed,
      });
    }
    if (v.overallTier > prev.tier) {
      items.push({
        id: `${v.id}:tier`,
        kind: "tier",
        village: v,
        delta: v.overallTier,
      });
    }
  }
  const priority: Record<WorldRecapDeltaItem["kind"], number> = { ask: 0, tier: 1, done: 2 };
  items.sort((a, b) => priority[a.kind] - priority[b.kind]);
  return items.slice(0, 3);
}

export interface WorldRecapCardProps {
  readonly items: readonly WorldRecapDeltaItem[];
  readonly locale?: ConsoleLocale | undefined;
  readonly onSelectItem: (item: WorldRecapDeltaItem) => void;
  readonly onDismiss: () => void;
}

/**
 * 더 월드 재진입 시 부재중 변경 사항(새 질문 · 완료 목표 · 마을 티어 승급)만
 * 2~3줄 카드로 요약해 주는 귀환 브리핑 카드. 변경이 없으면 렌더하지 않는다.
 */
export const WorldRecapCard = memo(function WorldRecapCard({
  items,
  locale,
  onSelectItem,
  onDismiss,
}: WorldRecapCardProps) {
  const t = getWorldT(locale);
  if (items.length === 0) return null;

  return (
    <section
      className="the-world-recap-card"
      role="status"
      aria-live="polite"
      aria-label={t("theWorld.recap.aria")}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="the-world-recap-head">
        <span className="the-world-recap-kicker">
          <WorldIcon name="sparkle" size={13} tone="amber" />
          <span>{t("theWorld.recap.title")}</span>
        </span>
        <button
          type="button"
          className="the-world-recap-close"
          aria-label={t("theWorld.recap.dismissAria")}
          onClick={onDismiss}
        >
          <WorldIcon name="close" size={12} />
        </button>
      </div>

      <div className="the-world-recap-list">
        {items.map((item) => {
          const icon = item.kind === "ask" ? "bell" : item.kind === "tier" ? "trophy" : "questBoard";
          const tone = item.kind === "ask" ? "amber" : item.kind === "tier" ? "cerulean" : "teal";
          const label = item.kind === "ask"
            ? t("theWorld.recap.itemAsk", { name: item.village.label, count: item.delta })
            : item.kind === "tier"
              ? t("theWorld.recap.itemTier", { name: item.village.label, tier: item.delta })
              : t("theWorld.recap.itemDone", { name: item.village.label, count: item.delta });
          return (
            <button
              key={item.id}
              type="button"
              className={`the-world-recap-row is-${item.kind}`}
              onClick={() => onSelectItem(item)}
            >
              <WorldIcon name={icon} size={12} tone={tone} />
              <span className="the-world-recap-row-text">{label}</span>
              <span className="the-world-recap-row-go" aria-hidden="true">→</span>
            </button>
          );
        })}
      </div>
    </section>
  );
});
