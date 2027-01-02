import type { ConsoleLocale } from "@fleet-console/i18n";
import { useState, type ReactNode } from "react";

import { pickActivityText } from "../../activities/activity-contract.js";
import { playDistrictHover } from "../../engine/world-audio.js";
import { getWorldT } from "../../i18n/index.js";
import type { WorldCollection, WorldProp } from "../../props/contract.js";
import { getWorldPropLevel, getWorldWorkshopRank, WORLD_PROP_SETS, WORLD_WORKSHOP } from "../../props/index.js";
import { craftWorldBlueprint, craftWorldPropResult } from "../../world-store.js";
import { KitButton, KitPage, KitSeg } from "../kit/world-kit.js";
import { materialName, WorldMaterialBag } from "../world-material-bag.js";
import { pauseThumbnailPainting, PropArt } from "../world-prop-art.js";
import { WorldPropGrowth } from "../world-prop-growth.js";
import {
  NeedRow, PropDetail, PropHero, revealSelection, useCollectionState, useWorkshopPreview, type CollectionActions,
} from "./collection-parts.js";

export interface WorldCraftPageProps extends Omit<CollectionActions, "villages"> {
  readonly locale: ConsoleLocale | undefined;
}

function rankText(collection: WorldCollection, locale: ConsoleLocale | undefined): string {
  const t = getWorldT(locale);
  const rank = getWorldWorkshopRank(collection);
  if (rank === 3) return t("theWorld.books2.rank", { rank });
  const count = Math.max(0, (rank === 1 ? WORLD_WORKSHOP.rank2 : WORLD_WORKSHOP.rank3) - collection.collected);
  const grow = rank === 2 ? Math.max(0, WORLD_WORKSHOP.upgrades - Object.keys(collection.levels).length) : 0;
  return t(count && grow ? "theWorld.books2.rankBoth" : grow ? "theWorld.books2.rankGrow" : "theWorld.books2.rankMore",
    { rank, count, grow, next: rank + 1 });
}

export function WorldCraftPage(props: WorldCraftPageProps) {
  useWorkshopPreview();
  return <CraftPage key={props.initialPropId} {...props} />;
}

function CraftPage({ locale, reducedMotion, initialPropId, onWear, onVisit }: WorldCraftPageProps) {
  const t = getWorldT(locale);
  const { state, collection, costs, blueprint, isOwned, ready } = useCollectionState();
  const [bag, setBag] = useState(false);
  const [material, setMaterial] = useState("");
  const [selected, select] = useState(initialPropId);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();

  const text = (value: { ko: string; en: string }) => pickActivityText(value, locale);
  const canMake = (prop: WorldProp) => !isOwned(prop) && ready(prop);
  const sets = WORLD_PROP_SETS.map(set => ({
    id: set.id, name: text(set.name),
    items: set.props.filter(p => p.unlock.kind === "craft" || blueprint(p) || (collection && isOwned(p))),
  })).filter(set => set.items.length > 0);
  const all = sets.flatMap(set => set.items);
  // 지금 만들 수 있는 것을 먼저 모아 보이고, 나머지는 세트끼리 세운다.
  const makeable = all.filter(canMake);
  const groups = [
    { id: "ready", name: t("theWorld.books2.canCraft"), items: makeable },
    ...sets.map(set => ({ ...set, items: set.items.filter(p => !canMake(p)) })),
  ].filter(group => group.items.length > 0);
  const prop = all.find(p => p.id === selected)
    ?? makeable.find(p => collection?.fragments[p.id]) ?? makeable[0] ?? all.find(p => !isOwned(p)) ?? all[0];

  const choose = (item: WorldProp) => {
    playDistrictHover();
    select(item.id);
    setBag(false);
    setError(undefined);
  };
  const openBag = (id: string) => {
    setMaterial(id);
    setBag(true);
  };

  function rowState(item: WorldProp): ReactNode {
    const cost = costs.get(item.id);
    if (isOwned(item)) {
      return cost?.available ? <span className="twk-status is-done">{t("theWorld.books2.canGrow")}</span>
        : collection ? t("theWorld.books2.level", { level: getWorldPropLevel(item.id, collection) }) : t("theWorld.collection.earned");
    }
    // 지금 만들 수 있는 것은 묶음 이름이 이미 말한다.
    if (ready(item)) return null;
    const held = collection?.fragments[item.id] ?? 0;
    if (cost?.fragments && (held || item.unlock.kind !== "craft")) return t("theWorld.books2.piecesMet", { have: held, need: cost.fragments });
    const needs = item.unlock.kind === "craft" ? item.unlock.costs : cost?.items ?? [];
    return t("theWorld.books2.materialsMet", {
      have: needs.filter(({ id, count }) => (state.activityItems[id] ?? 0) >= count).length, need: needs.length,
    });
  }

  async function craft(target: WorldProp, method: "ordinary" | "blueprint") {
    if (pending) return;
    setPending(true);
    setError(undefined);
    select(target.id);
    const result = method === "ordinary"
      ? await craftWorldPropResult(target.id).catch(() => "request_failed")
      : await craftWorldBlueprint(target.id).then(r => r.applied ? "crafted" : r.reason, () => "request_failed");
    setPending(false);
    if (result !== "crafted") {
      setError(t(result === "insufficient_items" ? "theWorld.collection.need"
        : result === "already_owned" ? "theWorld.collection.already" : "theWorld.collection.failed"));
    }
  }

  function detail(target: WorldProp) {
    const owned = isOwned(target);
    const cost = blueprint(target);
    const seasonal = cost?.fragments === 0;
    const ordinary = !owned && target.unlock.kind === "craft" && !seasonal ? target.unlock.costs : null;
    const have = (id: string) => state.activityItems[id] ?? 0;
    const craftable = !!ordinary?.every(({ id, count }) => have(id) >= count);
    const pieces = collection?.fragments[target.id] ?? 0;
    const dust = collection?.dust ?? 0;
    // 별가루가 넉넉하면 모자란 재료나 조각을 채우므로 모자란 것으로 세지 않는다.
    const filled = !!cost && dust >= cost.dust;
    const need = ({ id, count }: { id: string; count: number }, covered = false) => (
      <NeedRow key={id} locale={locale} have={have(id)} need={count} short={have(id) < count && !covered}
        disabled={pending} onOpen={() => openBag(id)}>{materialName(id, locale)}</NeedRow>
    );
    return (
      <PropDetail key={target.id} prop={target} name={text(target.name)} locale={locale}
        art={<PropHero prop={target} owned={owned} hidden={false} reducedMotion={reducedMotion} />}
        actions={owned
          ? <KitButton tone="soft" onClick={() => onWear(target)}>{t("theWorld.books2.tryOn")}</KitButton>
          : <>
            {error && <p role="alert">{error}</p>}
            {ordinary && <KitButton tone={craftable || !cost?.available ? "pri" : "soft"} disabled={pending || !craftable} onClick={() => void craft(target, "ordinary")}>
              {t(pending ? "theWorld.collection.making" : "theWorld.books2.make")}
            </KitButton>}
            {cost && <KitButton tone={!ordinary || (!craftable && cost.available) ? "pri" : "soft"} disabled={pending || !cost.available} onClick={() => void craft(target, "blueprint")}>
              {pending ? t("theWorld.collection.making")
                : cost.dust ? t("theWorld.books2.craftDust", { count: cost.dust })
                  : t(seasonal ? "theWorld.books2.make" : "theWorld.books2.craftBlueprint")}
            </KitButton>}
            {!!cost?.dust && <p className="twk-sub">{t("theWorld.books2.dustFills")}</p>}
            {!!cost?.fragments && <p className="twk-sub">{t("theWorld.books2.piecesFrom")}</p>}
          </>}>
        {ordinary && <div className="twk-books2-needs">{ordinary.map(item => need(item))}</div>}
        {cost && <div className="twk-books2-needs">
          {ordinary && <h4>{t("theWorld.books2.fromBlueprint")}</h4>}
          {cost.items.map(item => need(item, seasonal && filled))}
          {cost.fragments > 0 && <NeedRow locale={locale} have={pieces} need={cost.fragments} short={pieces < cost.fragments && !filled}>{t("theWorld.books2.pieces")}</NeedRow>}
          {cost.dust > 0 && <NeedRow locale={locale} have={dust} need={cost.dust} short={!filled}>{t("theWorld.books2.dust")}</NeedRow>}
        </div>}
        {owned && <WorldPropGrowth prop={target} locale={locale} primary />}
      </PropDetail>
    );
  }

  return (
    <KitPage tools={<>
      <KitSeg label={t("theWorld.collection.workshop")} value={bag ? "bag" : "make"}
        options={[{ value: "make", label: t("theWorld.books2.make") }, { value: "bag", label: t("theWorld.books2.bag") }]}
        onChange={value => { if (!pending) setBag(value === "bag"); }} />
      {collection ? <>
        <span className="twk-sub twk-sp twk-one" title={rankText(collection, locale)}>{rankText(collection, locale)}</span>
        <span className="twk-fx twk-books2-purse">
          <span>{t("theWorld.books2.dust")} <b>{collection.dust}</b></span>
          <span>{t("theWorld.books2.pieces")} <b>{Object.values(collection.fragments).reduce((sum, count) => sum + count, 0)}</b></span>
        </span>
      </> : <span className="twk-sp" />}
    </>}>
      {bag ? (
        <WorldMaterialBag locale={locale} state={state} costs={costs} selected={material} select={setMaterial}
          visit={onVisit} showRecipe={choose} reveal={revealSelection} />
      ) : prop ? (
        <div className="twk-two" onScrollCapture={pauseThumbnailPainting}>
          <div className="twk-scroll twk-books2-recipes">
            {initialPropId && initialPropId === selected && prop.id !== selected &&
              <p role="status" className="twk-sub">{t("theWorld.books2.notCraftable")}</p>}
            {groups.map(group => (
              <section key={group.id} aria-label={group.name}>
                <h4 className="twk-cap">{group.name}</h4>
                {group.items.map(item => (
                  <button type="button" key={item.id} ref={prop === item ? revealSelection : undefined}
                    className={`twk-row${prop === item ? " is-on" : ""}`} aria-pressed={prop === item} disabled={pending} onClick={() => choose(item)}>
                    <PropArt prop={item} color={collection?.colors[item.id]} />
                    <b className="twk-main twk-one">{text(item.name)}</b>
                    <span className="twk-dim">{rowState(item)}</span>
                  </button>
                ))}
              </section>
            ))}
          </div>
          {detail(prop)}
        </div>
      ) : <p className="twk-body">{t("theWorld.collection.noRecipes")}</p>}
    </KitPage>
  );
}
