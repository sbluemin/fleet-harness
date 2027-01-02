import type { ConsoleLocale } from "@fleet-console/i18n";
import { useEffect, useRef, useState } from "react";

import { pickActivityText } from "../../activities/activity-contract.js";
import { SLED_ROUTE_COPY } from "../../activities/alpine-sled/sled-copy.js";
import { SLED_ROUTES } from "../../activities/alpine-sled/sled-courses.js";
import { CANYON_ECHO_SPOTS } from "../../activities/canyon-echo/data.js";
import { SEASONAL_SKIES } from "../../activities/constellation/constellation-data.js";
import { WORLD_ACTIVITY_REGISTRY } from "../../activities/index.js";
import { resolveRoastIngredient } from "../../activities/shell-snack-share/catalog.js";
import { SOUND_BOTTLES } from "../../activities/sound-bottles/catalog.js";
import { STELE_CHAPTERS } from "../../activities/stele-story/data.js";
import { playDistrictHover } from "../../engine/world-audio.js";
import { WORLD_REGION_SITES } from "../../engine/world-layout.js";
import { getWorldT } from "../../i18n/index.js";
import { destinations } from "../../props/collection-destinations.js";
import type { PropRecord, WorldProp } from "../../props/contract.js";
import { getPropRecordProgress, getPropRiddle, getWorldSetProgress, WORLD_PROP_SETS } from "../../props/index.js";
import { KitButton, KitPage, KitSeg } from "../kit/world-kit.js";
import { WorldCollectionClue } from "../world-collection-clue.js";
import { WorldIcon } from "../world-icons.js";
import { materialName } from "../world-material-bag.js";
import { pauseThumbnailPainting, PropArt } from "../world-prop-art.js";
import { WorldPropGrowth } from "../world-prop-growth.js";
import {
  NeedRow, PropDetail, PropHero, revealSelection, rollSideways, useCollectionState, useWorkshopPreview, type CollectionActions,
} from "./collection-parts.js";

export interface WorldPropsPageProps extends CollectionActions {
  readonly locale: ConsoleLocale | undefined;
  /** 공방, 어류, 스탬프로 넘어간다. 공방에는 보던 소품을 함께 넘긴다. */
  readonly changePage: (page: "workshop" | "fish" | "stamps", propId?: string) => void;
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

/** 세트를 고르는 위쪽 한 줄. 넘치는 것은 옆으로 굴려 본다. */
function SetStrip({ value, options, onChange, locale, reducedMotion }: {
  readonly value: string;
  readonly options: readonly { readonly value: string; readonly label: string; readonly count: string }[];
  readonly onChange: (id: string) => void;
  readonly locale: ConsoleLocale | undefined;
  readonly reducedMotion: boolean;
}) {
  const t = getWorldT(locale);
  const rail = useRef<HTMLDivElement>(null);
  useEffect(() => {
    revealSelection(rail.current?.querySelector<HTMLElement>("[aria-selected=true]") ?? null);
  }, [value]);
  const slide = (direction: number) => rail.current?.scrollBy({
    left: direction * rail.current.clientWidth * .8, behavior: reducedMotion ? "auto" : "smooth",
  });
  return (
    <div className="twk-books2-strip">
      <KitButton icon="chevronLeft" size="sm" label={t("theWorld.books2.setsPrev")} onClick={() => slide(-1)} />
      <div ref={rail} onWheel={rollSideways}>
        <KitSeg label={t("theWorld.collection.group")} value={value} options={options} onChange={onChange} />
      </div>
      <KitButton icon="chevronRight" size="sm" label={t("theWorld.books2.setsNext")} onClick={() => slide(1)} />
    </div>
  );
}

export function WorldPropsPage(props: WorldPropsPageProps) {
  useWorkshopPreview();
  return <PropsPage key={props.initialPropId} {...props} />;
}

function PropsPage({ locale, villages, reducedMotion, initialPropId, onWear, onVisit, changePage }: WorldPropsPageProps) {
  const t = getWorldT(locale);
  const { state, collection, blueprint, isOwned, ready } = useCollectionState();
  const { owned } = state.wardrobe;
  const [selected, select] = useState(initialPropId);
  const sets = WORLD_PROP_SETS.map(set => ({
    set, progress: getWorldSetProgress(set, owned), pieces: set.props.filter(p => p.unlock.kind !== "complete"),
  })).filter(row => row.pieces.length > 0);
  const current = sets.find(row => row.set.props.some(p => p.id === selected))
    ?? sets.find(row => row.pieces.some(ready))
    ?? sets.find(row => !row.progress.complete)
    ?? sets[0];
  if (!current) return <KitPage>{null}</KitPage>;
  const { set, pieces } = current;
  const firstPiece = (items: readonly WorldProp[]) => items.find(p => !isOwned(p)) ?? items[0]!;
  const prop = set.props.find(p => p.id === selected) ?? firstPiece(pieces);
  const found = isOwned(prop);
  const { unlock } = prop;
  const riddle = getPropRiddle(prop, state.activityRecords);
  const conditions = found || riddle ? [] : unlock.kind === "all" ? unlock.conditions : unlock.kind === "record" ? [unlock] : [];
  const craftable = !found && (!!blueprint(prop) || unlock.kind === "craft");
  const places = found || riddle ? [] : destinations(prop);
  const guide = conditions.some(rule => rule.source === "fish") ? "fish"
    : conditions.some(rule => rule.source === "stamp") ? "stamps" : null;
  const name = pickActivityText(prop.name, locale);
  const choose = (item: WorldProp) => {
    playDistrictHover();
    select(item.id);
  };

  const cell = (item: WorldProp) => {
    const have = isOwned(item);
    const title = pickActivityText(item.name, locale);
    const making = ready(item);
    return (
      <button type="button" key={item.id} ref={prop === item ? revealSelection : undefined} className="twk-cell"
        aria-pressed={prop === item} onClick={() => choose(item)}
        title={making ? t("theWorld.books2.canCraft") : undefined}
        aria-label={`${title} · ${t(`theWorld.collection.${item.rarity}`)} · ${t(have ? "theWorld.collection.earned" : "theWorld.collection.missing")}`}>
        <PropArt prop={item} color={collection?.colors[item.id]} hidden={!have} />
        <span>{have ? title : "?"}</span>
        {making && <WorldIcon name="tool" size={14} />}
      </button>
    );
  };

  return (
    <KitPage tools={
      <SetStrip value={set.id} locale={locale} reducedMotion={reducedMotion}
        options={sets.map(row => ({
          value: row.set.id, label: pickActivityText(row.set.name, locale),
          count: row.progress.complete ? t("theWorld.books2.setDone") : `${row.progress.count}/${row.progress.total}`,
        }))}
        onChange={id => {
          const next = sets.find(row => row.set.id === id);
          if (next) choose(firstPiece(next.pieces));
        }} />
    }>
      <div className="twk-two" onScrollCapture={pauseThumbnailPainting}>
        <div className="twk-scroll twk-books2-shelf" key={set.id}>
          <div className="twk-cells twk-books2-cells">{pieces.map(cell)}</div>
          {set.props.filter(p => p.unlock.kind === "complete").map(item => (
            <button type="button" key={item.id} className={`twk-row${prop === item ? " is-on" : ""}`} aria-pressed={prop === item} onClick={() => choose(item)}>
              <PropArt prop={item} color={collection?.colors[item.id]} hidden={!isOwned(item)} />
              <span className="twk-main">
                <b>{pickActivityText(item.name, locale)}</b>
                <span className="twk-sub">{t(current.progress.complete ? "theWorld.collection.complete" : "theWorld.collection.reward")}</span>
              </span>
            </button>
          ))}
        </div>
        <PropDetail key={prop.id} prop={prop} name={name} locale={locale}
          art={<PropHero prop={prop} owned={found} hidden={!found} reducedMotion={reducedMotion} />}
          actions={found
            ? <KitButton tone="pri" onClick={() => onWear(prop)}>{t("theWorld.books2.tryOn")}</KitButton>
            : <>
              {craftable && <KitButton tone="pri" icon="tool" onClick={() => changePage("workshop", prop.id)}>{t("theWorld.books2.toWorkshop")}</KitButton>}
              {places.map((place, index) => (
                <KitButton key={place} tone={!craftable && index === 0 ? "pri" : "soft"} onClick={() => onVisit(place)}>
                  {t("theWorld.books2.goTo", { place: t(place === "plaza" ? "theWorld.projection.plazaLabel" : `theWorld.region.${place}`) })}
                </KitButton>
              ))}
              {guide && <KitButton tone="soft" onClick={() => changePage(guide)}>
                {t(guide === "fish" ? "theWorld.collection.toFish" : "theWorld.collection.toStamps")}
              </KitButton>}
              {!riddle && <WorldCollectionClue prop={prop} locale={locale} />}
            </>}>
          <p>{pickActivityText(found ? prop.description : riddle ?? prop.hint, locale)}</p>
          {conditions.length > 0 && <div className="twk-books2-needs">
            {conditions.map((rule, index) => {
              const { value, min, max, met } = getPropRecordProgress(rule, state, villages);
              return <NeedRow key={index} locale={locale} short={!met}
                have={max === undefined ? Math.min(value, min) : value} need={max === undefined ? min : `${min}–${max}`}>
                {conditionLabel(rule, locale)}
              </NeedRow>;
            })}
          </div>}
          {!found && unlock.kind === "craft" && <div className="twk-books2-needs">
            {unlock.costs.map(({ id, count }) => {
              const have = state.activityItems[id] ?? 0;
              return <NeedRow key={id} locale={locale} have={have} need={count} short={have < count}>{materialName(id, locale)}</NeedRow>;
            })}
          </div>}
          {found && <WorldPropGrowth prop={prop} locale={locale} />}
        </PropDetail>
      </div>
    </KitPage>
  );
}
