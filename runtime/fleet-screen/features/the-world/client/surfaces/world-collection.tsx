import type { ConsoleLocale } from "@fleet-console/i18n";
import { useState } from "react";

import type { WorldVillageSpec } from "../../shared/world-types.js";
import { pickActivityText } from "../activities/activity-contract.js";
import { BATH_SALTS } from "../activities/bath-salts/catalog.js";
import { SLED_ROUTES } from "../activities/alpine-sled/sled-courses.js";
import { SLED_ROUTE_COPY } from "../activities/alpine-sled/sled-copy.js";
import { CANYON_ECHO_SPOTS } from "../activities/canyon-echo/data.js";
import { SEASONAL_SKIES } from "../activities/constellation/constellation-data.js";
import { SOUND_BOTTLES } from "../activities/sound-bottles/catalog.js";
import { STELE_CHAPTERS } from "../activities/stele-story/data.js";
import { WORLD_REGION_SITES } from "../engine/world-layout.js";
import { resolveRoastIngredient } from "../activities/shell-snack-share/catalog.js";
import type { WorldRegionId } from "../engine/regions/region-contract.js";
import { playDistrictHover } from "../engine/world-audio.js";
import { getWorldT } from "../i18n/index.js";
import type { PropRecord, WorldProp } from "../props/contract.js";
import { getPropRecordProgress, getWorldPropStatus, getWorldSetProgress, WORLD_PROP_SETS } from "../props/index.js";
import { craftWorldPropResult, useWorldStore } from "../world-store.js";
import { WorldIcon } from "./world-icons.js";
import { PropArt } from "./world-prop-art.js";
import "./world-collection.css";

export type CollectionPage = "catalog" | "workshop";
export interface CollectionActions {
  initialPropId?: string | undefined;
  villages: readonly WorldVillageSpec[];
  onWear: (prop: WorldProp) => void;
  onVisit: (region: WorldRegionId | "plaza") => void;
}

interface CollectionProps extends CollectionActions {
  locale: ConsoleLocale | undefined;
  page: CollectionPage;
  changePage: (page: CollectionPage | "stamps" | "fish") => void;
}

type Destination = WorldRegionId | "plaza";

const locations: Readonly<Record<string, Destination>> = {
  "codex:mushroom": "springs", "codex:shell": "harbor", "codex:drift": "harbor",
  mushroom: "springs", bath_salt: "springs", onsen: "springs", shell: "harbor", drift: "harbor",
  stele: "forest", sled: "alpine", stone_tower: "alpine", echo: "canyon",
  constellation: "maple", hide_seek: "sunflower", bubble: "sunflower", boat: "wetland", stone_skip: "wetland",
  recipe: "plaza", snack_share: "plaza", snowman: "plaza",
};

function conditionLabel(rule: PropRecord, locale: ConsoleLocale | undefined): string {
  const t = getWorldT(locale);
  const { id } = rule;
  if (id === "completed" || id === "evidence" || id === "villageTier") return t(`theWorld.collection.${id}`);
  if (id === "squadron_flight") return t("theWorld.stamps.item.squadron_flight.title");
  if (id === "boat:trips") return t("theWorld.collection.boat");
  if (id === "stone_skip:best") return t("theWorld.collection.skips");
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

function destinations(prop: WorldProp): Destination[] {
  const { unlock } = prop;
  if (unlock.kind === "discover") {
    const area = WORLD_REGION_SITES.find(site => Math.hypot(unlock.x - site.x, unlock.z - site.z) <= site.radius);
    return [area?.id ?? "plaza"];
  }
  const sources = unlock.kind === "craft" ? unlock.costs : unlock.kind === "all" ? unlock.conditions
    : unlock.kind === "record" ? [unlock] : [];
  const places = new Set<Destination>();
  for (const { id } of sources) {
    const [kind, sub] = id.split(":");
    if (kind === "sound") {
      const sound = SOUND_BOTTLES.find(row => row.recordId === id);
      if (sound) places.add(sound.regionId);
    } else if (kind === "scenic" || kind === "thought") {
      const site = WORLD_REGION_SITES.find(s => s.id === sub);
      if (site) places.add(site.id);
    } else if (kind) {
      const area = locations[kind === "codex" ? `codex:${sub}` : kind];
      if (area) places.add(area);
    }
  }
  return [...places];
}

export function WorldCollection({ locale, page, changePage, villages, onWear, onVisit }: CollectionProps) {
  const t = getWorldT(locale);
  const state = useWorldStore();
  const { owned } = state.wardrobe;
  const [selected, select] = useState<string>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const workshop = page === "workshop";
  const sets = WORLD_PROP_SETS.map(set => ({
    set, progress: getWorldSetProgress(set, owned),
    pieces: set.props.filter(p => workshop ? p.unlock.kind === "craft" : p.unlock.kind !== "complete"),
  })).filter(s => s.pieces.length > 0);
  const status = (item: WorldProp) => getWorldPropStatus(item.id, state);
  const current = sets.find(s => s.pieces.some(p => p.id === selected)
    || (!workshop && s.set.props.some(p => p.id === selected)))
    ?? sets.find(s => s.pieces.some(p => status(p) === "craftable"))
    ?? sets.find(s => !s.progress.complete)
    ?? sets[0];
  if (!current) return <p className="the-world-panel-body">{t("theWorld.collection.noRecipes")}</p>;
  const { set, pieces, progress } = current;
  const firstPiece = (items: readonly WorldProp[]) => (workshop && items.find(p => status(p) === "craftable"))
    || items.find(p => status(p) !== "owned") || items[0]!;
  const prop = (workshop ? pieces : set.props).find(p => p.id === selected) ?? firstPiece(pieces);
  const rewards = set.props.filter(p => p.unlock.kind === "complete");
  const { unlock } = prop;
  const conditions = unlock.kind === "all" ? unlock.conditions : unlock.kind === "record" ? [unlock] : [];
  const collected = status(prop) === "owned";
  const craftable = status(prop) === "craftable";
  const name = pickActivityText(prop.name, locale);
  const places = destinations(prop);
  const guide = conditions.some(rule => rule.source === "fish") ? "fish"
    : conditions.some(rule => rule.source === "stamp") ? "stamps" : null;
  const choose = (item: WorldProp) => {
    playDistrictHover();
    select(item.id);
    setError(undefined);
  };

  async function craft() {
    if (pending || !craftable) return;
    setPending(true);
    setError(undefined);
    select(prop.id);
    const result = await craftWorldPropResult(prop.id).catch(() => "request_failed");
    setPending(false);
    if (result !== "crafted") {
      setError(t(result === "insufficient_items" ? "theWorld.collection.need"
        : result === "already_owned" ? "theWorld.collection.already" : "theWorld.collection.failed"));
    }
  }

  return (
    <div className="the-world-panel-body the-world-collection">
      <div className="the-world-collection-sets" role="group" aria-label={t("theWorld.collection.group")}>
        {sets.map(({ set: group, pieces: items, progress: { count, total, complete } }) => (
          <button type="button" key={group.id} aria-pressed={group === set} disabled={pending}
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
        <div className="the-world-collection-grid" data-solo={pieces.length === 1} data-workshop={workshop}>
          {pieces.map((item, index) => {
            const found = status(item) === "owned";
            const title = pickActivityText(item.name, locale);
            return (
              <button type="button" key={item.id} aria-pressed={prop === item} disabled={pending}
                data-rarity={item.rarity} aria-label={`${title} · ${t(`theWorld.collection.${item.rarity}`)} · ${t(found ? "theWorld.collection.earned" : "theWorld.collection.missing")}`}
                onClick={() => choose(item)}>
                <PropArt prop={item} hidden={!found} />
                <span>{found || workshop ? title : `№ ${String(index + 1).padStart(2, "0")}`}</span>
                {workshop ? (
                  <small>{t(found ? "theWorld.collection.earned" : status(item) === "craftable"
                    ? "theWorld.collection.ready" : "theWorld.collection.need")}</small>
                ) : status(item) === "craftable" && <WorldIcon name="tool" size={13} tone="teal" />}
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
            <PropArt prop={item} hidden={status(item) !== "owned"} />
          </button>
        ))}
      </div>
      <section className="the-world-collection-detail" key={prop.id} data-rarity={prop.rarity} aria-label={name}>
        <PropArt prop={prop} hidden={!collected} />
        <span className="the-world-prop-meta">
          {t(`theWorld.collection.${prop.rarity}`)} · {t(`theWorld.collection.${prop.slot}`)}
        </span>
        <h3>{name}</h3>
        <p>{pickActivityText(collected ? prop.description : prop.hint, locale)}</p>
        {conditions.length > 0 && !collected && <div className="the-world-prop-conditions">
          {conditions.map((rule, index) => {
            const { value, min, max, met } = getPropRecordProgress(rule, state, villages);
            const label = conditionLabel(rule, locale);
            return <div key={index} data-met={met}>
              {label && <span>{label}</span>}
              <b>{max === undefined ? Math.min(value, min) : value} / {max === undefined ? min : `${min}–${max}`}</b>
            </div>;
          })}
        </div>}
        {unlock.kind === "craft" && (workshop || !collected) && (
          <div className="the-world-recipe">
            <strong>{t("theWorld.collection.recipe")}</strong>
            {unlock.costs.map(({ id, count }) => {
              const have = state.activityItems[id] ?? 0;
              const material = resolveRoastIngredient(id) ?? BATH_SALTS.find(salt => salt.itemId === id);
              return <div key={id} data-met={have >= count}>
                <span>{material ? pickActivityText(material.name, locale) : id}</span>
                <b>{have} / {count}</b>
              </div>;
            })}
          </div>
        )}
        {!collected && guide && (
          <button type="button" className="the-world-prop-link" onClick={() => changePage(guide)}>
            {t(guide === "fish" ? "theWorld.collection.toFish" : "theWorld.collection.toStamps")}
          </button>
        )}
        {!collected && places.map(place => (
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
        ) : unlock.kind === "craft" && (workshop ? (
          <button type="button" className="the-world-prop-primary" disabled={pending || !craftable} onClick={craft}>
            {t(pending ? "theWorld.collection.making" : craftable ? "theWorld.collection.craft" : "theWorld.collection.need")}
          </button>
        ) : (
          <button type="button" className="the-world-prop-primary" onClick={() => { choose(prop); changePage("workshop"); }}>
            <WorldIcon name="tool" size={15} />{t("theWorld.collection.view")}
          </button>
        ))}
      </section>
    </div>
  );
}
