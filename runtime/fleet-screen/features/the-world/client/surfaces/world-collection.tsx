import type { ConsoleLocale } from "@fleet-console/i18n";
import { useEffect, useMemo, useState } from "react";

import type { WorldVillageSpec } from "../../shared/world-types.js";
import { pickActivityText } from "../activities/activity-contract.js";
import { WORLD_ACTIVITY_REGISTRY } from "../activities/index.js";
import { SLED_ROUTES } from "../activities/alpine-sled/sled-courses.js";
import { SLED_ROUTE_COPY } from "../activities/alpine-sled/sled-copy.js";
import { CANYON_ECHO_SPOTS } from "../activities/canyon-echo/data.js";
import { SEASONAL_SKIES } from "../activities/constellation/constellation-data.js";
import { SOUND_BOTTLES } from "../activities/sound-bottles/catalog.js";
import { STELE_CHAPTERS } from "../activities/stele-story/data.js";
import { resolveRoastIngredient } from "../activities/shell-snack-share/catalog.js";
import type { WorldRegionId } from "../engine/regions/region-contract.js";
import { playDistrictHover } from "../engine/world-audio.js";
import { WORLD_REGION_SITES } from "../engine/world-layout.js";
import { getWorldT } from "../i18n/index.js";
import { destinations } from "../props/collection-destinations.js";
import type { PropRecord, WorldProp, WorldCollection as CollectionState } from "../props/contract.js";
import {
  getPropRecordProgress, getPropRiddle, getWorldCollectionCost, getWorldPropLevel, getWorldPropStatus,
  getWorldSetProgress, getWorldWorkshopRank, WORLD_PROPS, WORLD_PROP_SETS, WORLD_WORKSHOP,
} from "../props/index.js";
import { craftWorldBlueprint, craftWorldPropResult, useWorldStore } from "../world-store.js";
import { WorldCollectionClue } from "./world-collection-clue.js";
import { WorldMaterialBag, materialName } from "./world-material-bag.js";
import { WorldIcon } from "./world-icons.js";
import { WorldPropGrowth } from "./world-prop-growth.js";
import { pauseThumbnailPainting, PropArt, PropStage } from "./world-prop-art.js";
import "./world-collection.css";

export type CollectionPage = "catalog" | "workshop";
export interface CollectionActions {
  initialPropId?: string | undefined;
  villages: readonly WorldVillageSpec[];
  reducedMotion: boolean;
  onWear: (prop: WorldProp) => void;
  onVisit: (region: WorldRegionId | "plaza") => void;
}

interface CollectionProps extends CollectionActions {
  locale: ConsoleLocale | undefined;
  page: CollectionPage;
  changePage: (page: CollectionPage | "stamps" | "fish") => void;
}

function conditionLabel(rule: PropRecord, locale: ConsoleLocale | undefined): string {
  const t = getWorldT(locale);
  const { id } = rule;
  if (id === "completed" || id === "evidence" || id === "villageTier") return t(`theWorld.collection.${id}`);
  if (id === "squadron_flight") return t("theWorld.stamps.item.squadron_flight.title");
  if (id === "boat:trips") return t("theWorld.collection.boat");
  if (id === "stone_skip:best") return t("theWorld.collection.skips");
  const [, activityId, perfect] = /^challenge:([^:]+)(:perfect)?$/.exec(id) ?? [];
  const challenge = activityId && WORLD_ACTIVITY_REGISTRY.byId.get(activityId)?.challenge;
  if (challenge) {
    const name = pickActivityText(challenge.name, locale);
    const tier = rule.min ?? 1;
    return locale === "en" ? `${name}: ${perfect ? "perfect" : "clear"} tier ${tier}` : `${name} ${tier}단계 ${perfect ? "완벽 " : ""}성공`;
  }
  const route = Object.values(SLED_ROUTES).find(row => row.bestRecordKey === id);
  const region = WORLD_REGION_SITES.find(site => id === `scenic:${site.id}` || id === `thought:${site.id}`);
  if (region) return t(`theWorld.region.${region.id}`);
  const label = (route && SLED_ROUTE_COPY[route.id].name)
    ?? CANYON_ECHO_SPOTS.find(row => row.recordId === id)?.name
    ?? STELE_CHAPTERS.find(row => row.recordId === id)?.title
    ?? SOUND_BOTTLES.find(row => row.recordId === id)?.name
    ?? Object.values(SEASONAL_SKIES).find(row => id.startsWith(`constellation:${row.season}-`))?.label
    ?? resolveRoastIngredient(id.replace(/^codex:/, ""))?.name;
  return label ? pickActivityText(label, locale) : "";
}

function WorkshopRank({ collection, en }: { collection: CollectionState; en: boolean }) {
  const total = Object.values(collection.fragments).reduce((sum, count) => sum + count, 0);
  const rank = getWorldWorkshopRank(collection);
  const remaining = Math.max(0, (rank === 1 ? WORLD_WORKSHOP.rank2 : WORLD_WORKSHOP.rank3) - collection.collected);
  const growth = Math.max(0, WORLD_WORKSHOP.upgrades - Object.keys(collection.levels).length);
  const next = [
    remaining > 0 && (en ? `Collect ${remaining} more` : `소품 ${remaining}종 더 모으기`),
    rank === 2 && growth > 0 && (en ? `Upgrade ${growth} more` : `${growth}종 더 키우기`),
  ].filter(Boolean).join(" · ");
  return (
    <div className="the-world-workshop-rank">
      <strong><WorldIcon name="tool" tone="amber" size={16} />{en ? `Rank ${rank}` : `공방 ${rank}등급`}</strong>
      <span>{rank === 3 ? (en ? "Light and motion unlocked" : "빛과 움직임까지 열렸어요")
        : en ? `Rank ${rank + 1} · ${next}` : `${rank + 1}등급까지 ${next}`}</span>
      <b><WorldIcon name="scroll" tone="cerulean" size={16} />{en ? "Pieces" : "설계도 조각"} {total}</b>
      <b><WorldIcon name="sparkle" tone="amber" size={16} />{en ? "Stardust" : "별가루"} {collection.dust}</b>
    </div>
  );
}

export function WorldCollection(props: CollectionProps) {
  useEffect(() => {
    const controller = new AbortController();
    void import("../../../character/props/paint-choices.js").then(({ holdWorkshopPreview }) => {
      holdWorkshopPreview(controller.signal);
    }).catch(() => { /* Static pictures remain available. */ });
    return () => controller.abort();
  }, []);
  return <CollectionBook key={props.initialPropId} {...props} />;
}

function revealSelection(button: HTMLButtonElement | null) {
  button?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function CollectionBook({ locale, page, changePage, villages, onWear, onVisit, initialPropId, reducedMotion }: CollectionProps) {
  const t = getWorldT(locale);
  const state = useWorldStore();
  const { collection, activityItems, wardrobe } = state;
  const en = locale === "en";
  const [bag, setBag] = useState(false);
  const [material, setMaterial] = useState("");
  const { owned } = wardrobe;
  const [selected, select] = useState(initialPropId);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const workshop = page === "workshop";
  const costs = useMemo(() => {
    const snapshot = { collection, wardrobe, activityItems };
    return new Map(WORLD_PROPS.map(({ id }) => [
      id, collection ? getWorldCollectionCost(id, snapshot, wardrobe.owned.includes(id) ? "upgrade" : "craft") : null,
    ]));
  }, [collection, wardrobe, activityItems]);
  const blueprint = (item: WorldProp) => owned.includes(item.id) ? null : costs.get(item.id);
  const status = (item: WorldProp) => getWorldPropStatus(item.id, state);
  const ready = (item: WorldProp) => status(item) === "craftable" || blueprint(item)?.available;
  const hasPieces = (item: WorldProp) => !!collection?.fragments[item.id] && blueprint(item)?.available;
  const sets = WORLD_PROP_SETS.map(set => ({
    set, progress: getWorldSetProgress(set, owned),
    pieces: set.props.filter(p => workshop
      ? p.unlock.kind === "craft" || blueprint(p) || (collection && owned.includes(p.id))
      : p.unlock.kind !== "complete"),
  })).filter(s => s.pieces.length > 0);
  const current = sets.find(s => s.pieces.some(p => p.id === selected)
    || (!workshop && s.set.props.some(p => p.id === selected)))
    ?? (workshop ? sets.find(s => s.pieces.some(hasPieces)) : undefined)
    ?? sets.find(s => s.pieces.some(ready))
    ?? sets.find(s => !s.progress.complete)
    ?? sets[0];
  if (!current) return <p className="the-world-panel-body">{t("theWorld.collection.noRecipes")}</p>;
  const { set, pieces, progress } = current;
  const firstPiece = (items: readonly WorldProp[]) => (workshop && (items.find(hasPieces) || items.find(ready)))
    || items.find(p => status(p) !== "owned") || items[0]!;
  const prop = (workshop ? pieces : set.props).find(p => p.id === selected) ?? firstPiece(pieces);
  const rewards = set.props.filter(p => p.unlock.kind === "complete");
  const { unlock } = prop;
  const riddle = getPropRiddle(prop, state.activityRecords);
  const conditions = riddle ? [] : unlock.kind === "all" ? unlock.conditions : unlock.kind === "record" ? [unlock] : [];
  const collected = status(prop) === "owned";
  const cost = blueprint(prop);
  const seasonal = cost?.fragments === 0;
  const ordinary = unlock.kind === "craft" && !seasonal;
  const craftable = ordinary && status(prop) === "craftable";
  const fragments = collection?.fragments[prop.id] ?? 0;
  const dust = en ? "Stardust" : "별가루";
  const fragmentLabel = en ? "Blueprint pieces" : "설계도 조각";
  const name = pickActivityText(prop.name, locale);
  const places = !collected && !riddle && (!workshop || !cost) ? destinations(prop) : [];
  const guide = conditions.some(rule => rule.source === "fish") ? "fish"
    : conditions.some(rule => rule.source === "stamp") ? "stamps" : null;
  const choose = (item: WorldProp) => {
    playDistrictHover();
    select(item.id);
    setBag(false);
    setError(undefined);
  };

  function openBag(id: string) {
    setMaterial(id);
    setBag(true);
    changePage("workshop");
  }

  function costLabel(need: number, have: number) {
    if (!workshop) return `${have} / ${need}`;
    return en ? `Need ${need} · Have ${have}` : `필요 ${need} · 보유 ${have}`;
  }

  function ingredient({ id, count }: { id: string; count: number }) {
    const have = state.activityItems[id] ?? 0;
    const met = have >= count ? true : seasonal ? undefined : false;
    return <div key={id} data-met={met}>
      <button type="button" disabled={pending} onClick={() => openBag(id)}>{materialName(id, locale)}</button>
      <b>{costLabel(count, have)}</b>
    </div>;
  }

  async function craft(method: "ordinary" | "blueprint") {
    if (pending || !(method === "ordinary" ? craftable : cost?.available)) return;
    setPending(true);
    setError(undefined);
    select(prop.id);
    const result = method === "ordinary"
      ? await craftWorldPropResult(prop.id).catch(() => "request_failed")
      : await craftWorldBlueprint(prop.id).then(r => r.applied ? "crafted" : r.reason, () => "request_failed");
    setPending(false);
    if (result !== "crafted") {
      setError(t(result === "insufficient_items" ? "theWorld.collection.need"
        : result === "already_owned" ? "theWorld.collection.already" : "theWorld.collection.failed"));
    }
  }

  return (
    <div className="the-world-panel-body the-world-collection" data-workshop={workshop} onScrollCapture={pauseThumbnailPainting}>
      {workshop && <div className="the-world-workshop-bar">
        <div role="group" aria-label={t("theWorld.collection.workshop")}>
          <button type="button" aria-pressed={!bag} disabled={pending} onClick={() => setBag(false)}>
            <WorldIcon name="hat" size={16} />{en ? "Accessories" : "소품"}
          </button>
          <button type="button" aria-pressed={bag} disabled={pending} onClick={() => setBag(true)}>
            <WorldIcon name="crate" size={16} />{en ? "Material bag" : "재료 가방"}
          </button>
        </div>
        {collection && <WorkshopRank collection={collection} en={en} />}
      </div>}
      {workshop && bag ? (
        <WorldMaterialBag locale={locale} state={state} costs={costs} selected={material} select={setMaterial}
          visit={onVisit} showRecipe={choose} reveal={revealSelection} />
      ) : <>
      <div className="the-world-collection-sets" role="group" aria-label={t("theWorld.collection.group")}>
        {sets.map(({ set: group, pieces: items, progress: { count, total, complete } }) => (
          <button type="button" key={group.id} ref={group === set ? revealSelection : undefined} aria-pressed={group === set} disabled={pending}
            onClick={() => choose(firstPiece(items))}>
            <strong>{pickActivityText(group.name, locale)}</strong>
            <span>{complete && <WorldIcon name="trophy" size={13} tone="amber" />}{count} / {total}</span>
            <i><i style={{ width: `${count / total * 100}%` }} /></i>
          </button>
        ))}
      </div>
      <div className="the-world-collection-page" key={set.id + page}>
        <header>
          <strong>{pickActivityText(set.name, locale)}</strong>
          <span>{t("theWorld.collection.progress", { count: progress.count, total: progress.total })}</span>
        </header>
        {workshop && selected && selected === initialPropId && selected !== prop.id &&
          <p role="status">{en ? "This accessory isn't in the workshop. Check the catalog." : "공방에 없는 소품이에요. 소품 도감을 확인해 주세요."}</p>}
        <div className="the-world-collection-grid" data-solo={pieces.length === 1} data-workshop={workshop}>
          {pieces.map((item, index) => {
            const found = status(item) === "owned";
            const plan = blueprint(item);
            const title = pickActivityText(item.name, locale);
            return (
              <button type="button" key={item.id} ref={prop === item ? revealSelection : undefined} aria-pressed={prop === item} disabled={pending}
                data-rarity={item.rarity} aria-label={`${title} · ${t(`theWorld.collection.${item.rarity}`)} · ${t(found ? "theWorld.collection.earned" : "theWorld.collection.missing")}`}
                onClick={() => choose(item)}>
                <PropArt prop={item} color={collection?.colors[item.id]} hidden={!found && !workshop} />
                <span>{found || workshop ? title : `№ ${String(index + 1).padStart(2, "0")}`}</span>
                {workshop ? (
                  <small>{found && collection
                    ? (en ? `Level ${getWorldPropLevel(item.id, collection)}` : `${getWorldPropLevel(item.id, collection)}단계`)
                    : t(found ? "theWorld.collection.earned" : ready(item) ? "theWorld.collection.ready" : "theWorld.collection.need")}
                    {!!plan?.fragments && ` · ${fragmentLabel} ${collection?.fragments[item.id] ?? 0} / ${plan.fragments}`}
                  </small>
                ) : ready(item) && <WorldIcon name="tool" size={13} tone="teal" />}
              </button>
            );
          })}
        </div>
        {!workshop && rewards.map(item => (
          <button type="button" key={item.id} className="the-world-collection-reward"
            aria-pressed={prop === item} disabled={pending} onClick={() => choose(item)}>
            <WorldIcon name="trophy" size={18} tone="amber" />
            <span>{t(progress.complete ? "theWorld.collection.complete" : "theWorld.collection.reward")}</span>
            <strong>{pickActivityText(item.name, locale)}</strong>
            <PropArt prop={item} color={collection?.colors[item.id]} hidden={status(item) !== "owned"} />
          </button>
        ))}
      </div>
      <section className="the-world-collection-detail" key={prop.id} data-rarity={prop.rarity} aria-label={name}>
        {prop.effect && collected
          ? <PropStage key={prop.id} prop={prop} color={collection?.colors[prop.id]} reducedMotion={reducedMotion}
              level={getWorldPropLevel(prop.id, collection)} />
          : <PropArt prop={prop} color={collection?.colors[prop.id]} hidden={!collected && !workshop} />}
        <span className="the-world-prop-meta">
          {t(`theWorld.collection.${prop.rarity}`)} · {t(`theWorld.collection.${prop.slot}`)}
        </span>
        <h3>{name}</h3>
        {!workshop && <p>{pickActivityText(collected ? prop.description : riddle ?? prop.hint, locale)}</p>}
        {!collected && !riddle && <WorldCollectionClue prop={prop} locale={locale} />}
        {!workshop && conditions.length > 0 && !collected && <div className="the-world-prop-conditions">
          {conditions.map((rule, index) => {
            const { value, min, max, met } = getPropRecordProgress(rule, state, villages);
            const label = conditionLabel(rule, locale);
            return <div key={index} data-met={met}>
              {label && <span>{label}</span>}
              <b>{max === undefined ? Math.min(value, min) : value} / {max === undefined ? min : `${min}–${max}`}</b>
            </div>;
          })}
        </div>}
        {!collected && ordinary && (
          <div className="the-world-recipe">
            <strong>{workshop ? (en ? "Materials" : "재료로 만들기") : t("theWorld.collection.recipe")}</strong>
            {unlock.costs.map(ingredient)}
            {workshop && <button type="button" className="the-world-prop-primary" disabled={pending || !craftable}
              onClick={() => craft("ordinary")}>
              {t(pending ? "theWorld.collection.making" : craftable ? "theWorld.collection.craft" : "theWorld.collection.need")}
            </button>}
          </div>
        )}
        {workshop && cost && collection && (
          <div className="the-world-recipe">
            <strong>{seasonal ? (en ? "Seasonal materials" : "계절 재료") : en ? "Craft from blueprint" : "설계도로 만들기"}</strong>
            {cost.items.map(ingredient)}
            {!seasonal && <div data-met={fragments >= cost.fragments || undefined}>
              <span>{fragmentLabel}</span><b>{costLabel(cost.fragments, fragments)}</b>
            </div>}
            {cost.dust > 0 && <>
              <div data-met={collection.dust >= cost.dust}><span>{dust}</span><b>{costLabel(cost.dust, collection.dust)}</b></div>
              <p>{seasonal
                ? (en ? "Stardust covers missing seasonal materials." : "모자란 계절 재료는 별가루로 채워요.")
                : (en ? "Stardust covers missing pieces." : "모자란 조각은 별가루로 채워요.")}</p>
            </>}
            <button type="button" className="the-world-prop-primary" disabled={pending || !cost.available}
              onClick={() => craft("blueprint")}>
              {pending ? t("theWorld.collection.making") : cost.dust
                ? en ? `Use ${cost.dust} stardust & craft` : `별가루 ${cost.dust}개 써서 만들기`
                : en ? "Craft" : seasonal ? "만들기" : "설계도로 만들기"}
            </button>
            {!seasonal && <p>{en ? "Supply boxes give pieces. Duplicates become stardust." : "보급 상자에서 조각을 얻고, 겹친 조각은 별가루가 돼요."}</p>}
          </div>
        )}
        {!workshop && !collected && guide && (
          <button type="button" className="the-world-prop-link" onClick={() => changePage(guide)}>
            {t(guide === "fish" ? "theWorld.collection.toFish" : "theWorld.collection.toStamps")}
          </button>
        )}
        {places.map(place => (
          <button type="button" className="the-world-prop-link" key={place} onClick={() => onVisit(place)}>
            <WorldIcon name="pin" size={14} />
            {t("theWorld.collection.visit", { place: t(place === "plaza" ? "theWorld.projection.plazaLabel" : `theWorld.region.${place}`) })}
          </button>
        ))}
        {error && <p role="alert">{error}</p>}
        {collected ? (
          <button type="button" className="the-world-prop-primary" onClick={() => onWear(prop)}>
            {t(unlock.kind === "complete" ? "theWorld.collection.apply" : "theWorld.collection.admiralWear")}
          </button>
        ) : !workshop && (ordinary || cost) && (
          <button type="button" className="the-world-prop-primary" onClick={() => { choose(prop); changePage("workshop"); }}>
            <WorldIcon name="tool" size={15} />{t("theWorld.collection.view")}
          </button>
        )}
        {collected && <WorldPropGrowth key={prop.id} prop={prop} locale={locale} />}
      </section>
      </>}
    </div>
  );
}
