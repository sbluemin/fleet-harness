import type { ConsoleLocale } from "@fleet-console/i18n";
import {
  WORLD_BASIC_PROPS, WORLD_PROP_SLOTS, requiredWorldStamps, type WorldBasicProp, type WorldOutfitSlots,
} from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { AdmiralAvatar } from "../../../admiral/client/admiral-avatar.js";
import { MongleAvatar } from "../../../character/portrait/mongle-avatar.js";
import type { WorldActorSpec, WorldAdmiralHat } from "../../shared/world-types.js";
import { isRestingWorldMonggle, pickActivityText } from "../activities/activity-contract.js";
import { playDistrictSelect, playStampUnlock } from "../engine/world-audio.js";
import { getWorldT } from "../i18n/index.js";
import type { PropSlot, PropTarget, WorldProp } from "../props/contract.js";
import { getWorldProp, WORLD_PROPS, WORLD_PROP_SETS } from "../props/index.js";
import { matchOutfitTaste, outfitTaste } from "../props/outfit-tastes.js";
import { randomOutfit, sameOutfit, setOutfit, wornSlots } from "../props/outfits.js";
import {
  equipWorldOutfit, equipWorldProp, subscribeWorldPropUnlocks, useCommodoreEffectiveHat, useCommodoreOutfit, useWorldStore,
} from "../world-store.js";
import { revealSelection, rollSideways, type CollectionPage } from "./books/collection-parts.js";
import { KitButton, KitSeg } from "./kit/world-kit.js";
import { WorldPanelSelect } from "./world-panel-controls.js";
import { PropArt } from "./world-prop-art.js";

export interface OutfitActions {
  actors: readonly WorldActorSpec[];
  target: PropTarget;
  onTarget: (target: PropTarget) => void;
  /** 보고 있는 자리. 새 소품을 입으면 그 자리가 열린다. */
  slot: PropSlot;
  onSlot: (slot: PropSlot) => void;
  onBook: (page: CollectionPage, propId?: string) => void;
  onPreview: (prop: WorldProp | WorldBasicProp, recipient?: WorldActorSpec) => void;
}

type Localized = { locale: ConsoleLocale | undefined };

const basicArt = import.meta.glob<string>("../../../../assets/icons/basic-props/*.svg", {
  eager: true, query: "?url", import: "default",
});

type OutfitProps = OutfitActions & Localized & {
  children: ReactNode;
  onLocked: (count: number) => void;
  onGiftHat: ((id: string, hat: WorldAdmiralHat | null, name: string) => void) | undefined;
};

function CommodoreFace({ actor }: { actor: WorldActorSpec }) {
  const hat = useCommodoreEffectiveHat(actor.commodoreId);
  const outfit = useCommodoreOutfit(actor.commodoreId);
  return <MongleAvatar base={actor.baseId} tone={actor.tone} role="commodore" state="idle" hat={hat} outfit={outfit} size={30}
    label={actor.name} hideBadge placement="transcript" decorative />;
}

export function WorldOutfit({ actors, locale, target, onTarget, slot, onSlot, onBook, onPreview, onGiftHat, onLocked, children }: OutfitProps) {
  const t = getWorldT(locale);
  const { wardrobe, collection, admiralStyle, commodoreGifts, unlockedStamps, wardrobeRead } = useWorldStore();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [last, setLast] = useState<{ target: PropTarget; before: WorldOutfitSlots; after: WorldOutfitSlots }>();
  const changeTarget = useCallback((next: PropTarget) => {
    setFailed(false);
    onTarget(next);
  }, [onTarget]);
  const commodores = useMemo(() => {
    const owners = new Set(actors.filter(actor => actor.role === "commander").map(actor => actor.commodoreId));
    return actors.flatMap(actor => actor.role === "commodore" && actor.commodoreId
      ? [{ actor, id: actor.commodoreId, commanders: owners.has(actor.commodoreId) }] : []);
  }, [actors]);
  const wearer = commodores.find(({ id }) => target === `commodore:${id}` || target === `commanders:${id}`);
  const toCommanders = target.startsWith("commanders:");
  const available = target === "admiral" || (!!wearer && (!toCommanders || wearer.commanders));
  const actor = toCommanders ? undefined : wearer?.actor;
  const commodoreId = actor?.commodoreId;
  const taste = collection && actor && commodoreId ? outfitTaste(actor.baseId, commodoreId) : null;
  const known = new Set<string>();
  if (collection && actor && commodoreId && taste) {
    for (const id of collection.tastes[commodoreId]?.[actor.baseId] ?? []) {
      const prop = getWorldProp(id);
      if (!prop) continue;
      const match = matchOutfitTaste(taste, prop, WORLD_PROP_SETS);
      if (match.set) known.add(pickActivityText(match.set.name, locale));
      if (match.slot) known.add(t(`theWorld.collection.favorite.${taste.slot}`));
    }
  }
  const waiting = actor && commodoreId && collection?.reactions[commodoreId] && !isRestingWorldMonggle(actor);
  useEffect(() => {
    if (!available) onTarget("admiral");
  }, [available, onTarget]);
  const worn = wornSlots(wardrobe.outfits[target], target === "admiral" ? admiralStyle : undefined,
    commodoreId ? commodoreGifts[commodoreId] : undefined);
  const owned = useMemo(() => new Set(wardrobe.owned), [wardrobe.owned]);
  const items = [...WORLD_BASIC_PROPS, ...WORLD_PROPS.filter(p => owned.has(p.id))];
  const sets = useMemo(() => WORLD_PROP_SETS.map(set => {
    const pieces = set.props.filter(prop => owned.has(prop.id));
    return {
      value: set.id,
      label: `${pickActivityText(set.name, locale)} ${pieces.length}/${set.props.length}`,
      disabled: !pieces.length,
      slots: setOutfit(pieces),
    };
  }).sort((a, b) => Number(a.disabled) - Number(b.disabled)), [owned, locale]);
  const selected = sets.find(set => !set.disabled && sameOutfit(worn, set.slots));
  const previous = last?.target === target && sameOutfit(worn, last.after) ? last.before : undefined;
  const disabled = pending || !available || wardrobeRead === false;

  async function change(next: WorldOutfitSlots, action: WorldProp | WorldBasicProp | "undo" | "outfit") {
    if (disabled || sameOutfit(next, worn)) return;
    setPending(true);
    setFailed(false);
    const undo = action === "undo";
    const item = typeof action === "string" ? undefined : action;
    const applied = await (item ? equipWorldProp(target, item.slot, next[item.slot] ?? null)
      : equipWorldOutfit(target, next, undo)).catch(() => false);
    setFailed(!applied);
    setPending(false);
    if (!applied) return;
    setLast(undo ? undefined : { target, before: worn, after: next });
    playDistrictSelect();
    if (item) {
      const remove = !next[item.slot];
      onPreview(item, remove ? undefined : actor);
      if (actor && commodoreId && "value" in item && item.slot === "head") {
        onGiftHat?.(commodoreId, remove ? null : item.value, actor.name);
      }
    } else {
      // 수집 소품의 선물 반응은 서버가 한 건만 예약한다. 기본 소품만 입을 때는 여기서 한 번 보여 준다.
      const pieces = items.filter(prop => next[prop.slot] === prop.id);
      const preview = pieces.find(prop => !("value" in prop)) ?? pieces.find(prop => prop.slot !== "head") ?? pieces[0];
      if (preview) onPreview(preview, undo ? undefined : actor);
      if (!undo && actor && commodoreId && preview && "value" in preview && preview.slot === "head") {
        onGiftHat?.(commodoreId, preview.value, actor.name);
      }
    }
  }

  function wear(item: WorldProp | WorldBasicProp, remove: boolean) {
    const next = { ...worn };
    if (remove) delete next[item.slot];
    else next[item.slot] = item.id;
    void change(next, item);
  }

  const nameOf = (item: WorldProp | WorldBasicProp) => "name" in item ? pickActivityText(item.name, locale)
    : item.slot === "head" ? t(`theWorld.admiral.hat.${item.value}`)
    : item.slot === "back" ? t(`theWorld.admiral.cape.${item.value}`)
    : t(`theWorld.admiral.trail.${item.value}`);

  function choice(item: WorldProp | WorldBasicProp) {
    const basic = "value" in item ? item : null;
    const active = worn[item.slot] === item.id;
    const count = basic ? requiredWorldStamps(basic.value) : 0;
    const locked = !active && unlockedStamps.length < count;
    const name = nameOf(item);
    const action = locked ? t("theWorld.stamps.lockedHint", { count })
      : t(active ? "theWorld.collection.remove" : actor ? "theWorld.collection.gift" : "theWorld.collection.wear");
    return (
      <button type="button" key={item.id} className="twk-cell" aria-pressed={active} data-locked={locked || undefined} disabled={disabled}
        onClick={() => locked ? onLocked(count) : wear(item, active)}
        title={`${name}, ${action}`} aria-label={`${name}, ${action}`}>
        {"value" in item
          ? <img className="the-world-prop-art" src={basicArt[`../../../../assets/icons/basic-props/${item.id}.svg`]} alt="" />
          : <PropArt prop={item} color={collection?.colors[item.id]} />}
        <span>{name}</span>
        {locked && <small className="twk-sub" aria-hidden="true">{t("theWorld.books2.fitStamps", { have: unlockedStamps.length, need: count })}</small>}
      </button>
    );
  }

  // 아직 없는 소품은 그림자로 남겨 두고, 누르면 도감에서 얻는 방법을 보여 준다.
  const missing = WORLD_PROPS.filter(p => p.slot === slot && !owned.has(p.id));
  function goal(prop: WorldProp) {
    const label = `${pickActivityText(prop.name, locale)}, ${t("theWorld.books2.fitHow")}`;
    return (
      <button type="button" key={prop.id} className="twk-cell" title={label} aria-label={label} onClick={() => onBook("catalog", prop.id)}>
        <PropArt prop={prop} hidden />
      </button>
    );
  }

  const choices = items.filter(item => item.slot === slot);
  const wearing = choices.find(item => worn[slot] === item.id);
  return (
    <>
      <div className="twk-scroll twk-books2-wearers" onWheel={rollSideways} role="group" aria-label={t("theWorld.collection.wearer")}>
        <button type="button" className="twk-cell" aria-pressed={target === "admiral"} disabled={pending} onClick={() => changeTarget("admiral")}>
          <AdmiralAvatar size={30} state="idle" label="" decorative /><span>{t("theWorld.collection.admiral")}</span>
        </button>
        {commodores.map(({ actor: row, id }) => (
          <button type="button" key={id} ref={wearer?.id === id ? revealSelection : undefined} className="twk-cell" aria-pressed={wearer?.id === id} disabled={pending}
            title={row.name} onClick={() => changeTarget(`commodore:${id}`)}>
            <CommodoreFace actor={row} /><span className="twk-one">{row.name}</span>
          </button>
        ))}
      </div>
      {target === "admiral" && children}
      {wearer && (wearer.commanders || taste) && (
        <div className="twk-books2-taste">
          {wearer.commanders && <KitSeg label={t("theWorld.collection.wearer")} value={toCommanders ? "commanders" : "commodore"}
            options={[
              { value: "commodore", label: t("theWorld.books2.fitCommodore") },
              { value: "commanders", label: t("theWorld.books2.fitCommanders") },
            ]}
            onChange={kind => { if (!pending) changeTarget(`${kind}:${wearer.id}`); }} />}
          {taste && <p>
            <b>{t("theWorld.collection.likes")}</b>{" "}
            <span className="twk-sub">{known.size ? [...known].join(", ") : t("theWorld.collection.tryGifts")}</span>
            {waiting && <span className="twk-sub">{t("theWorld.collection.afterWork")}</span>}
          </p>}
        </div>
      )}
      <KitSeg className="twk-books2-slots" label={t("theWorld.hud.lookLabel")} value={slot} onChange={onSlot}
        options={WORLD_PROP_SLOTS.map(value => ({ value, label: t(`theWorld.collection.${value}`) }))} />
      <div className="twk-scroll twk-books2-closet" key={`${target}:${slot}`}>
        {choices.length > 0 && <div className="twk-cells">{choices.map(choice)}</div>}
        {missing.length > 0 && <>
          <h4 className="twk-cap">{t("theWorld.books2.fitMissing")}</h4>
          <div className="twk-cells">{missing.map(goal)}</div>
        </>}
      </div>
      <footer className="twk-foot">
        {failed ? <span role="alert" className="twk-sp twk-one">{t("theWorld.collection.failed")}</span>
          : <span className="twk-sub twk-sp twk-one">{wearing ? t("theWorld.books2.fitWearing", { name: nameOf(wearing) }) : t("theWorld.books2.fitDrag")}</span>}
        <WorldPanelSelect kind="outfit" ariaLabel={t("theWorld.collection.set")} options={sets}
          triggerLabel={t("theWorld.collection.set")} value={selected?.value ?? ""} disabled={disabled}
          onChange={id => {
            const set = sets.find(option => option.value === id);
            if (set && !set.disabled) void change(set.slots, "outfit");
          }} />
        <KitButton size="sm" icon="shuffle" label={t("theWorld.collection.random")} disabled={disabled}
          onClick={() => change(randomOutfit(items, unlockedStamps.length, worn), "outfit")} />
        <KitButton size="sm" icon="retry" label={t("theWorld.collection.undo")} disabled={disabled || !previous}
          onClick={() => previous && change(previous, "undo")} />
      </footer>
    </>
  );
}

export function WorldPropUnlock({ locale, onWear, reducedMotion, shownElsewhere }: Localized & {
  /** 도전 결과 화면이 이미 보여 주는 소품은 따로 알리지 않는다. */
  shownElsewhere: (id: string) => boolean;
  onWear: (item: WorldProp) => void;
  reducedMotion: boolean;
}) {
  const [queue, setQueue] = useState<WorldProp[]>([]);
  const t = getWorldT(locale);
  const shown = useRef(shownElsewhere);
  shown.current = shownElsewhere;
  useEffect(() => subscribeWorldPropUnlocks((ids, origin) => {
    if (origin !== "play") return;
    const added = ids.map(getWorldProp).filter((item): item is WorldProp => !!item && !shown.current(item.id));
    setQueue(previous => [...previous, ...added]);
  }), []);
  const item = queue[0];
  useEffect(() => {
    if (!item) return;
    playStampUnlock();
    const timer = window.setTimeout(() => setQueue(items => items.slice(1)), 5500);
    return () => window.clearTimeout(timer);
  }, [item]);
  if (!item) return null;
  const reward = item.unlock.kind === "complete";
  return (
    <div key={item.id} className="twk twk-pop twk-books2-pop" data-reduced-motion={reducedMotion} role="status"
      onPointerDown={e => e.stopPropagation()} onWheel={e => e.stopPropagation()}>
      <PropArt prop={item} />
      <span>
        <span className="twk-sub">{t(reward ? "theWorld.collection.complete" : "theWorld.collection.found")}</span>
        <strong>{pickActivityText(item.name, locale)}</strong>
      </span>
      <KitButton tone="pri" onClick={() => { setQueue(items => items.slice(1)); onWear(item); }}>{t("theWorld.books2.tryOn")}</KitButton>
      <KitButton icon={queue.length > 1 ? "chevronRight" : "close"} label={t(queue.length > 1 ? "theWorld.collection.next" : "theWorld.collection.close")}
        onClick={() => setQueue(items => items.slice(1))} />
    </div>
  );
}
