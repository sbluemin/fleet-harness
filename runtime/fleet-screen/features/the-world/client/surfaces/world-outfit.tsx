import type { ConsoleLocale } from "@fleet-console/i18n";
import {
  WORLD_BASIC_PROPS, WORLD_PROP_SLOTS, requiredWorldStamps, type WorldBasicProp, type WorldOutfitSlots,
} from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { WorldActorSpec, WorldAdmiralHat } from "../../shared/world-types.js";
import { isRestingWorldMonggle, pickActivityText } from "../activities/activity-contract.js";
import { playDistrictSelect, playStampUnlock } from "../engine/world-audio.js";
import { getWorldT } from "../i18n/index.js";
import type { PropTarget, WorldProp } from "../props/contract.js";
import { getWorldProp, WORLD_PROPS, WORLD_PROP_SETS } from "../props/index.js";
import { matchOutfitTaste, outfitTaste } from "../props/outfit-tastes.js";
import { randomOutfit, sameOutfit, setOutfit, wornSlots } from "../props/outfits.js";
import { equipWorldOutfit, equipWorldProp, subscribeWorldPropUnlocks, useWorldStore } from "../world-store.js";
import { WorldIcon } from "./world-icons.js";
import { WorldPanelSelect } from "./world-panel-controls.js";
import { PropArt } from "./world-prop-art.js";
import type { CollectionPage } from "./world-collection.js";

export interface OutfitActions {
  actors: readonly WorldActorSpec[];
  target: PropTarget;
  onTarget: (target: PropTarget) => void;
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

type WearerChoice = { value: PropTarget; label: string };
type WearerProps = Pick<OutfitActions, "target" | "onTarget"> & {
  label: string;
  options: readonly WearerChoice[];
  disabled: boolean;
};

// The select scrolls to the active option when its list changes. Actor activity can
// change while the player is browsing, without changing any of the visible choices.
const WearerSelect = memo(function WearerSelect({ target, label, options, disabled, onTarget }: WearerProps) {
  const icon = target === "admiral" ? "sparkle" : target.startsWith("commodore:") ? "commodore" : "commander";
  return (
    <WorldPanelSelect kind="outfit" ariaLabel={label} options={options}
      icon={<WorldIcon name={icon} size={16} tone="amber" />}
      value={target} disabled={disabled} onChange={value => {
        const choice = options.find(option => option.value === value);
        if (choice) onTarget(choice.value);
      }} />
  );
}, (a, b) => a.target === b.target && a.label === b.label && a.disabled === b.disabled
  && a.onTarget === b.onTarget && a.options.length === b.options.length
  && a.options.every(({ value, label }, i) => value === b.options[i]?.value && label === b.options[i]?.label));

export function WorldOutfit({ actors, locale, target, onTarget, onBook, onPreview, onGiftHat, onLocked, children }: OutfitProps) {
  const t = getWorldT(locale);
  const { wardrobe, collection, admiralStyle, commodoreGifts, unlockedStamps, wardrobeRead } = useWorldStore();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [last, setLast] = useState<{ target: PropTarget; before: WorldOutfitSlots; after: WorldOutfitSlots }>();
  const changeTarget = useCallback((next: PropTarget) => {
    setFailed(false);
    onTarget(next);
  }, [onTarget]);
  const options = useMemo(() => {
    const owners = new Set(actors.filter(actor => actor.role === "commander").map(actor => actor.commodoreId));
    const choices: WearerChoice[] = [
      { value: "admiral", label: t("theWorld.collection.admiral") },
    ];
    for (const actor of actors) {
      const { name, commodoreId } = actor;
      if (actor.role !== "commodore" || !commodoreId) continue;
      choices.push({ value: `commodore:${commodoreId}`, label: t("theWorld.collection.commodore", { name }) });
      if (owners.has(commodoreId)) {
        choices.push({ value: `commanders:${commodoreId}`, label: t("theWorld.collection.commanders", { name }) });
      }
    }
    return choices;
  }, [actors, t]);
  const recipient = options.find(o => o.value === target);
  const actor = actors.find(a => a.role === "commodore" && target === `commodore:${a.commodoreId}`);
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
  const available = !!recipient;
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
  const disabled = pending || !recipient || wardrobeRead === false;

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

  function choice(item: WorldProp | WorldBasicProp) {
    const basic = "value" in item ? item : null;
    const active = worn[item.slot] === item.id;
    const count = basic ? requiredWorldStamps(basic.value) : 0;
    const locked = !active && unlockedStamps.length < count;
    const name = "name" in item ? pickActivityText(item.name, locale)
      : item.slot === "head" ? t(`theWorld.admiral.hat.${item.value}`)
      : item.slot === "back" ? t(`theWorld.admiral.cape.${item.value}`)
      : t(`theWorld.admiral.trail.${item.value}`);
    const action = locked ? t("theWorld.stamps.lockedHint", { count })
      : t(active ? "theWorld.collection.remove" : actor ? "theWorld.collection.gift" : "theWorld.collection.wear");
    return (
      <button type="button" key={item.id} aria-pressed={active} data-locked={locked}
        data-rarity={"rarity" in item ? item.rarity : undefined}
        disabled={disabled}
        onClick={() => locked ? onLocked(count) : wear(item, active)}
        title={`${name} · ${action}`} aria-label={`${name} · ${action}`}>
        {"value" in item
          ? <img className="the-world-prop-art" src={basicArt[`../../../../assets/icons/basic-props/${item.id}.svg`]} alt="" />
          : <PropArt prop={item} />}
        <span>{name}</span>
        {active && <span aria-hidden="true" className="the-world-outfit-check" />}
        {locked && <small aria-hidden="true"><WorldIcon name="trophy" size={11} />{unlockedStamps.length}/{count}</small>}
      </button>
    );
  }

  // 아직 얻지 못한 신화 소품은 그림자로 남겨 두고, 누르면 도감에서 얻는 방법을 보여 준다.
  const dreams = WORLD_PROPS.filter(p => p.rarity === "mythic" && !owned.has(p.id));
  function goal(prop: WorldProp) {
    const name = pickActivityText(prop.name, locale);
    const action = locale === "en" ? "See how to earn it" : "얻는 방법 보기";
    return (
      <button type="button" key={prop.id} data-rarity={prop.rarity} data-locked="true"
        title={`${name} · ${action}`} aria-label={`${name} · ${action}`} onClick={() => onBook("catalog", prop.id)}>
        <PropArt prop={prop} hidden />
        <span>{t("theWorld.collection.mythic")}</span>
        <small aria-hidden="true"><WorldIcon name="trophy" size={11} /></small>
      </button>
    );
  }

  return (
    <div className="the-world-outfit">
      <div className="the-world-outfit-target">
        <span>{t("theWorld.collection.wearer")}</span>
        <WearerSelect label={t("theWorld.collection.wearer")} options={options} target={target}
          disabled={pending} onTarget={changeTarget} />
      </div>
      {target === "admiral" && children}
      {taste && (
        <div className="the-world-outfit-taste">
          <strong><WorldIcon name="sparkle" size={15} tone="amber" />{t("theWorld.collection.likes")}</strong>
          <div>
            {known.size ? [...known].map(label => <div key={label}>{label}</div>) : t("theWorld.collection.tryGifts")}
          </div>
          {waiting && <span className="the-world-outfit-wait"><WorldIcon name="clock" size={14} />{t("theWorld.collection.afterWork")}</span>}
        </div>
      )}
      <div className="the-world-outfit-actions">
        <WorldPanelSelect kind="outfit" ariaLabel={t("theWorld.collection.set")} options={sets}
          icon={<WorldIcon name="cape" size={16} tone="amber" />}
          triggerLabel={selected?.label ?? t("theWorld.collection.set")} value={selected?.value ?? ""} disabled={disabled}
          onChange={id => {
            const set = sets.find(option => option.value === id);
            if (set && !set.disabled) void change(set.slots, "outfit");
          }} />
        <button type="button" className="the-world-btn" disabled={disabled}
          onClick={() => change(randomOutfit(items, unlockedStamps.length, worn), "outfit")}>
          <WorldIcon name="shuffle" size={16} tone="teal" />{t("theWorld.collection.random")}
        </button>
        <button type="button" className="the-world-btn" disabled={disabled || !previous}
          onClick={() => previous && change(previous, "undo")}>
          <WorldIcon name="wheelBack" size={16} />{t("theWorld.collection.undo")}
        </button>
      </div>
      {failed && <span role="alert">{t("theWorld.collection.failed")}</span>}
      <div className="the-world-outfit-list" key={target}>
        {WORLD_PROP_SLOTS.map(slot => {
          const choices = items.filter(item => item.slot === slot);
          const goals = dreams.filter(item => item.slot === slot);
          return (
            <section key={slot} aria-label={t(`theWorld.collection.${slot}`)}>
              <strong>{t(`theWorld.collection.${slot}`)}</strong>
              {choices.length || goals.length
                ? <div className="the-world-outfit-grid">{choices.map(choice)}{goals.map(goal)}</div>
                : <span>{t("theWorld.collection.empty")}</span>}
            </section>
          );
        })}
      </div>
    </div>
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
  const set = WORLD_PROP_SETS.find(group => group.props.includes(item));
  return (
    <div key={item.id} className="the-world-prop-pop" data-reduced-motion={reducedMotion} role="status"
      onPointerDown={e => e.stopPropagation()} onWheel={e => e.stopPropagation()}>
      <PropArt prop={item} />
      <div>
        <span>{t(reward ? "theWorld.collection.complete" : "theWorld.collection.found")}</span>
        <strong>{pickActivityText(item.name, locale)}</strong>
        {set && <small>{pickActivityText(set.name, locale)}</small>}
      </div>
      <button type="button" className="the-world-prop-primary"
        onClick={() => { setQueue(items => items.slice(1)); onWear(item); }}>
        {t(reward ? "theWorld.collection.apply" : "theWorld.collection.try")}
      </button>
      <button type="button" className="the-world-prop-skip" onClick={() => setQueue(items => items.slice(1))}
        aria-label={t(queue.length > 1 ? "theWorld.collection.next" : "theWorld.collection.close")}>
        <WorldIcon name={queue.length > 1 ? "chevronDown" : "close"} size={14} />
      </button>
    </div>
  );
}
