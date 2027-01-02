import type { ConsoleLocale } from "@fleet-console/i18n";
import { memo } from "react";

import { getFleetLead } from "../../../../core/client/src/runtime/fleet.js";
import type { WorldActorSpec, WorldVillageSpec } from "../../shared/world-types.js";
import { getWorldT } from "../i18n/index.js";
import { ActorFace } from "./hud/actor-face.js";
import "./hud/hud.css";
import { KitButton } from "./kit/world-kit.js";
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
    const raw = getFleetLead()?.storage.get(RECAP_BASELINE_STORAGE_KEY) ?? null;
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
    getFleetLead()?.storage.set(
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
  readonly actors: readonly WorldActorSpec[];
  /** 좁은 창에서 위쪽 알림과 겹치지 않게 그 아래로 내린다. */
  readonly below?: boolean | undefined;
  readonly locale?: ConsoleLocale | undefined;
  readonly onSelectItem: (item: WorldRecapDeltaItem) => void;
  readonly onDismiss: () => void;
}

/** 다시 들어왔을 때 그사이 바뀐 것을 세 줄까지 보인다. 누르면 그 일이 있는 곳으로 간다. 바뀐 것이 없으면 그리지 않는다. */
export const WorldRecapCard = memo(function WorldRecapCard({
  items,
  actors,
  below = false,
  locale,
  onSelectItem,
  onDismiss,
}: WorldRecapCardProps) {
  const t = getWorldT(locale);
  if (items.length === 0) return null;

  return (
    <section className={`twk twk-pop twk-in twk-hud-recap${below ? " is-below" : ""}`} role="status" aria-live="polite" aria-label={t("theWorld.hud2.recap")} onPointerDown={(e) => e.stopPropagation()}>
      <div className="twk-fx">
        <h3 className="twk-sp">{t("theWorld.hud2.recap")}</h3>
        <KitButton size="sm" icon="close" label={t("theWorld.recap.dismissAria")} onClick={onDismiss} />
      </div>
      {items.map((item) => {
        const actor = actors.find((a) => a.role === "commodore" && a.commodoreId === item.village.commodoreId);
        return (
          <button key={item.id} type="button" className="twk-row" onClick={() => onSelectItem(item)}>
            {actor ? <ActorFace actor={actor} size={28} /> : null}
            <span className="twk-main">
              <b className="twk-one">{item.village.label}</b>
              <span className="twk-sub">
                {item.kind === "ask"
                  ? t("theWorld.hud2.recapAsk", { count: item.delta })
                  : item.kind === "tier"
                    ? t("theWorld.hud2.recapTier", { tier: item.delta })
                    : t("theWorld.hud2.recapDone", { count: item.delta })}
              </span>
            </span>
            <WorldIcon name="chevronRight" size={14} />
          </button>
        );
      })}
    </section>
  );
});
