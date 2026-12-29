import type { ConsoleLocale } from "@fleet-console/i18n";
import { useEffect, useRef, useState } from "react";
import { pickActivityText } from "../activities/activity-contract.js";
import { MUSHROOM_SPECIES } from "../activities/mushroom-codex/catalog.js";
import type { WorldProp } from "../props/contract.js";
import { getWorldCollectionCost, getWorldPropLevel, getWorldWorkshopRank, WORLD_WORKSHOP } from "../props/index.js";
import { propPalette } from "../../../character/props/prop-palette.js";
import { setWorldPropColor, upgradeWorldProp, useWorldStore } from "../world-store.js";
import "./world-prop-growth.css";

interface GrowthProps {
  prop: WorldProp;
  locale: ConsoleLocale | undefined;
}

function PaintChoices({ prop, locale, color, pending, onPick }: GrowthProps & {
  color: number;
  pending: boolean;
  onPick: (choice: number) => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const target = row.current;
    if (!target) return;
    const controller = new AbortController();
    void import("../../../character/props/paint-choices.js").then(({ paintChoices }) =>
      paintChoices(prop, target.querySelectorAll("canvas"), controller.signal),
    ).catch(() => { /* Keep the labeled choices available without WebGL. */ });
    return () => controller.abort();
  }, [prop]);
  const en = locale === "en";
  const palette = propPalette(prop.id);
  const names = [en ? "Original" : "원래 색", pickActivityText(palette.first, locale), pickActivityText(palette.second, locale)];
  return <div className="the-world-paint-choices" ref={row} role="group" aria-label={en ? "Color" : "색 고르기"}>
    {names.map((name, i) =>
      <button key={i} type="button" aria-pressed={color === i} disabled={pending}
        onClick={() => { if (color !== i) onPick(i); }}>
        <canvas aria-hidden="true" width={112} height={96} />
        {name}
      </button>)}
  </div>;
}

export function WorldPropGrowth({ prop, locale }: GrowthProps) {
  const snapshot = useWorldStore();
  const { collection, wardrobe, activityItems } = snapshot;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const { id } = prop;
  if (!collection || !wardrobe.owned.includes(id)) return null;
  const en = locale === "en";
  const level = getWorldPropLevel(id, collection);
  const rank = getWorldWorkshopRank(collection);
  const cost = level < 3 ? getWorldCollectionCost(id, snapshot, "upgrade") : null;
  const { rank2, rank3, upgrades } = WORLD_WORKSHOP;
  const needRank = cost && cost.rank > rank;
  const rankHint = cost?.rank === 2
    ? (en ? `Collect ${rank2} props to reach workshop rank 2.` : `소품 ${rank2}종을 모으면 공방 2등급이 돼요.`)
    : (en ? `Collect ${rank3} props and upgrade ${upgrades} of them to reach workshop rank 3.`
      : `소품 ${rank3}종을 모으고 ${upgrades}종의 단계를 올리면 공방 3등급이 돼요.`);
  const amounts = (need: number, have: number) => en ? `Need ${need} · Have ${have}` : `필요 ${need} · 보유 ${have}`;
  const failed = en ? "Couldn’t save. Try again." : "저장하지 못했어요. 다시 시도해 주세요.";

  async function save(choice?: number) {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      const result = await (choice === undefined ? upgradeWorldProp(id) : setWorldPropColor(id, choice));
      if (!result.applied) setError(result.reason === "insufficient_items"
        ? (en ? "Check your materials." : "재료가 모자라요.") : failed);
    } catch {
      setError(failed);
    } finally {
      setPending(false);
    }
  }

  return <section className="the-world-prop-growth" aria-busy={pending}>
    <strong>{en ? `Level ${level} of 3` : `${level}단계 / 3단계`}</strong>
    {level >= 2 && <PaintChoices prop={prop} locale={locale} color={collection.colors[id] ?? 0}
      pending={pending} onPick={save} />}
    {level === 3 && <p>{en ? "Light and motion unlocked" : "빛과 움직임이 더해졌어요."}</p>}
    {cost && <>
      <div className="the-world-prop-conditions">
        {cost.items.map(({ id: item, count }) => {
          const owned = activityItems[item] ?? 0;
          const mushroom = MUSHROOM_SPECIES.find(m => m.itemId === item);
          const name = mushroom ? pickActivityText(mushroom.name, locale)
            : item === "bubble:solution" ? (en ? "Bubble solution" : "비눗방울 용액") : item;
          return <div key={item} data-met={owned >= count}><span>{name}</span><b>{amounts(count, owned)}</b></div>;
        })}
        <div data-met={collection.dust >= cost.dust}>
          <span>{en ? "Stardust" : "별가루"}</span><b>{amounts(cost.dust, collection.dust)}</b>
        </div>
      </div>
      {needRank && <p>{rankHint}</p>}
      <button type="button" className="the-world-prop-primary" disabled={pending || !cost.available}
        onClick={() => void save()}>
        {level === 1 ? (en ? "Level 2 · Unlock colors" : "2단계로 올려 색 고르기")
          : (en ? "Level 3 · Add light and motion" : "3단계로 올려 빛과 움직임 더하기")}
      </button>
    </>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
