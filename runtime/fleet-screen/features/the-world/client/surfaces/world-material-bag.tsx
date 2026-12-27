import type { ConsoleLocale } from "@fleet-console/i18n";

import { pickActivityText } from "../activities/activity-contract.js";
import { BATH_SALTS } from "../activities/bath-salts/catalog.js";
import { BUBBLE_ITEM_ID, BUBBLE_PLAY_COPY, BUBBLE_PLAY_REGION_ID } from "../activities/bubble-play/bubble-play-copy.js";
import { SEASONAL_SKIES } from "../activities/constellation/constellation-data.js";
import { MUSHROOM_SPECIES } from "../activities/mushroom-codex/catalog.js";
import { ALL_SNACK_SPECS, BEACH_FINDS, resolveRoastSnack } from "../activities/shell-snack-share/catalog.js";
import { getWorldT } from "../i18n/index.js";
import { destinationFor, type Destination } from "../props/collection-destinations.js";
import type { PropText, WorldCollectionCost, WorldCollectionSnapshot, WorldProp } from "../props/contract.js";
import { getWorldPropLevel, WORLD_BOX_MATERIALS, WORLD_PROPS } from "../props/index.js";
import { WORLD_SEASON_MATERIALS, type SeasonMaterial } from "../props/season-materials.js";
import { WorldIcon } from "./world-icons.js";
import { WorldMaterialArt } from "./world-material-art.js";
import { PropArt } from "./world-prop-art.js";

const groups = {
  mushroom: { ko: "버섯", en: "Mushrooms", icon: "leaf" },
  beach: { ko: "조개와 표류물", en: "Shore finds", icon: "compass" },
  bath: { ko: "입욕제와 용액", en: "Salts & bubbles", icon: "rain" },
  season: { ko: "계절과 날씨", en: "Seasons & sky", icon: "sakura" },
  snack: { ko: "완성 간식", en: "Snacks", icon: "fire" },
} as const;

interface Material {
  id: string;
  name: PropText;
  region: Destination;
  source: PropText;
  use: PropText;
  condition?: SeasonMaterial["condition"];
  growth?: 2 | 3 | undefined;
}

const campfire = (id: string) => {
  const { name } = resolveRoastSnack([id], "toasty");
  return { ko: `모닥불에서 ${name.ko} 만들기`, en: `Roast at the campfire for ${name.en}` };
};

function snackSource(snack: typeof ALL_SNACK_SPECS[number]): PropText {
  const ingredients = [...MUSHROOM_SPECIES, ...BEACH_FINDS].filter(m =>
    resolveRoastSnack(["itemId" in m ? m.itemId : m.id], "toasty").id === snack.id);
  return ingredients.length ? {
    ko: `모닥불에서 ${ingredients.map(m => m.name.ko).join(" 또는 ")} 굽기`,
    en: `Roast ${ingredients.map(m => m.name.en).join(" or ")} at the campfire`,
  } : { ko: `모닥불 · ${snack.hint.ko}`, en: `Campfire · ${snack.hint.en}` };
}

const contents: Record<keyof typeof groups, Material[]> = {
  mushroom: MUSHROOM_SPECIES.map(m => ({
    id: m.itemId, name: m.name, region: "springs", source: m.habitat, use: campfire(m.itemId),
    growth: m.slug === "violet" ? 2 : m.slug === "moonlight" || m.slug === "starlight" ? 3 : undefined,
    ...(m.nightOnly && { condition: { kind: "night" as const } }),
  })),
  beach: BEACH_FINDS.map(f => {
    const roast = campfire(f.id);
    return {
      id: f.id, name: f.name, region: destinationFor(f.id) ?? "harbor", source: { ko: "해군기지 회수 경사로", en: "Naval base slipway" },
      use: { ko: `눈사람 꾸미기 · ${roast.ko}`, en: `Decorate a snowman · ${roast.en}` },
    };
  }),
  bath: [
    ...BATH_SALTS.map(s => ({
      id: s.itemId, name: s.name, region: "springs" as const,
      source: { ko: "탕 옆 입욕제 선반", en: "Shelf beside the baths" },
      use: { ko: "온천 물들이기와 색 섞기", en: "Tint the baths or mix colors" },
    })),
    {
      id: BUBBLE_ITEM_ID, name: BUBBLE_PLAY_COPY.solutionLabel, region: BUBBLE_PLAY_REGION_ID, growth: 2,
      source: { ko: "헛간 옆 비눗방울 병", en: "Bottle by the barn" },
      use: { ko: "비눗방울 불기", en: "Blow bubbles" },
    },
  ],
  season: WORLD_SEASON_MATERIALS.map(m => ({
    id: m.id, name: m.name, region: m.regionId, condition: m.condition,
    source: { ko: "지역 입구 산책로", en: "On the path into the region" },
    use: { ko: "계절 소품 만들기", en: "Craft seasonal accessories" },
  })),
  snack: ALL_SNACK_SPECS.map(s => ({
    id: s.id, name: s.name, region: destinationFor(s.recipeId) ?? "plaza", source: snackSource(s),
    use: { ko: "바로 먹거나 쉬는 몽글과 나누기", en: "Eat or share with a resting Monggle" },
  })),
};

const groupNames = Object.keys(contents) as (keyof typeof groups)[];
const allMaterials = Object.values(contents).flat();
export function materialName(id: string, locale: ConsoleLocale | undefined) {
  const item = allMaterials.find(m => m.id === id);
  return item ? pickActivityText(item.name, locale) : id;
}

interface BagProps {
  locale: ConsoleLocale | undefined;
  state: WorldCollectionSnapshot;
  costs: ReadonlyMap<string, WorldCollectionCost | null>;
  selected: string;
  select: (id: string) => void;
  visit: (region: Destination) => void;
  showRecipe: (prop: WorldProp) => void;
  reveal: (button: HTMLButtonElement | null) => void;
}

export function WorldMaterialBag({ locale, state, costs, selected, select, visit, showRecipe, reveal }: BagProps) {
  const t = getWorldT(locale);
  const label = (text: PropText) => pickActivityText(text, locale);
  const en = locale === "en";
  const count = (m: Material) => state.activityItems[m.id] ?? 0;
  const group = groupNames.find(key => contents[key].some(m => m.id === selected)) ?? "mushroom";
  const rows = contents[group];
  const item = rows.find(m => m.id === selected) ?? rows[0]!;
  const place = (m: Material) => m.region === "plaza" ? t("theWorld.projection.plazaLabel") : t(`theWorld.region.${m.region}`);
  const condition = ({ condition: c }: Material) => {
    if (!c) return "";
    if (c.kind === "season") return label(SEASONAL_SKIES[c.season].label);
    if (c.kind === "night") return en ? "Night" : "밤";
    return t(`theWorld.weather.${c.weather}`);
  };
  const inBox = state.collection && WORLD_BOX_MATERIALS.some(id => id === item.id);
  const recipes = WORLD_PROPS.flatMap(prop => {
    const owned = state.wardrobe.owned.includes(prop.id);
    const cost = costs.get(prop.id);
    const original = prop.unlock.kind === "craft" ? prop.unlock.costs.find(c => c.id === item.id) : undefined;
    const current = cost?.items.find(c => c.id === item.id);
    const originalReady = original && !owned && prop.unlock.kind === "craft"
      && prop.unlock.costs.every(c => (state.activityItems[c.id] ?? 0) >= c.count);
    const ingredient = originalReady ? original : current ?? original;
    if (!ingredient) return [];
    const available = !!originalReady || !!(current && cost?.available);
    const level = owned && current ? getWorldPropLevel(prop.id, state.collection) + 1 : null;
    return [{ prop, count: ingredient.count, level, available, owned }];
  }).sort((a, b) => Number(b.available) - Number(a.available) || Number(a.owned) - Number(b.owned));

  return <>
    <div className="the-world-collection-sets the-world-bag-groups" role="group" aria-label={en ? "Contents" : "가방 분류"}>
      {groupNames.map(key => (
        <button key={key} type="button" ref={group === key ? reveal : undefined} aria-pressed={group === key} onClick={() => select(contents[key][0]!.id)}>
          <WorldIcon name={groups[key].icon} size={17} tone={key === "snack" ? "amber" : "teal"} />
          <strong>{label(groups[key])}</strong>
          <span>{contents[key].filter(m => count(m) > 0).length} / {contents[key].length}</span>
        </button>
      ))}
    </div>
    <div className="the-world-collection-page the-world-bag-list" key={group}>
      <header><strong>{label(groups[group])}</strong><span>{en ? "Where to find" : "얻는 곳"}</span><span>{en ? "Held" : "보유"}</span></header>
      {rows.map(m => (
        <button type="button" key={m.id} ref={m === item ? reveal : undefined} aria-pressed={m === item} onClick={() => select(m.id)}>
          <strong><WorldMaterialArt id={m.id} />{label(m.name)}</strong>
          <span>{place(m)}{condition(m) && ` · ${condition(m)}`}</span>
          <b>{count(m)}</b>
        </button>
      ))}
    </div>
    <section className="the-world-collection-detail the-world-material-detail" key={item.id} aria-label={label(item.name)}>
      <h3>{label(item.name)} <b>× {count(item)}</b></h3>
      <h4>{en ? "Where to find" : "얻는 곳"}</h4>
      <p>{[place(item), group === "season" && condition(item), label(item.source)].filter(Boolean).join(" · ")}</p>
      {inBox && <p>{en ? "Also in supply boxes" : "보급 상자에서도 나와요"}</p>}
      <button type="button" className="the-world-prop-link" onClick={() => visit(item.region)}>
        <WorldIcon name="pin" size={14} />{t("theWorld.collection.visit", { place: place(item) })}
      </button>
      <h4>{en ? "Uses" : "쓰는 곳"}</h4>
      <p>{label(item.use)}</p>
      {state.collection && item.growth && !recipes.some(r => r.level) &&
        <p>{en ? `Upgrade accessories to level ${item.growth}` : `소품을 ${item.growth}단계로 올릴 때 써요.`}</p>}
      {recipes.map(r => (
        <button type="button" className="the-world-material-recipe" key={r.prop.id} onClick={() => showRecipe(r.prop)}>
          <PropArt prop={r.prop} color={state.collection?.colors[r.prop.id]} />
          <span>{label(r.prop.name)}
            {r.level && (en ? ` · Level ${r.level}` : ` · ${r.level}단계`)}
            {r.available && <small>{r.level ? (en ? "Upgrade now" : "성장 가능") : t("theWorld.collection.ready")}</small>}
            {r.owned && !r.level && <small>{t("theWorld.collection.earned")}</small>}
          </span>
          <b>× {r.count}</b>
        </button>
      ))}
    </section>
  </>;
}
