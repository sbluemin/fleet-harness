import type { ConsoleLocale } from "@fleet-console/i18n";
import { useEffect, useState } from "react";

import type { WorldActorSpec } from "../../shared/world-types.js";
import { isRestingWorldMonggle, pickActivityText } from "../activities/activity-contract.js";
import { playDistrictSelect, playStampUnlock } from "../engine/world-audio.js";
import { getWorldT } from "../i18n/index.js";
import type { PropTarget, WorldProp } from "../props/contract.js";
import { getWorldProp, WORLD_PROPS, WORLD_PROP_SETS } from "../props/index.js";
import { matchOutfitTaste, outfitTaste } from "../props/outfit-tastes.js";
import { equipWorldProp, subscribeWorldPropUnlocks, useWorldStore } from "../world-store.js";
import { WorldIcon } from "./world-icons.js";
import { WorldPanelSelect } from "./world-panel-controls.js";
import { PropArt } from "./world-prop-art.js";
import type { CollectionPage } from "./world-collection.js";

export interface OutfitActions {
  actors: readonly WorldActorSpec[];
  target: PropTarget;
  onTarget: (target: PropTarget) => void;
  onBook: (page: CollectionPage) => void;
  onPreview: (prop: WorldProp, recipient?: WorldActorSpec) => void;
}

type Localized = { locale: ConsoleLocale | undefined };

export function WorldOutfit({ actors, locale, target, onTarget, onBook, onPreview }: OutfitActions & Localized) {
  const t = getWorldT(locale);
  const { wardrobe, collection } = useWorldStore();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const options: { value: PropTarget; label: string; actor?: WorldActorSpec }[] = [
    { value: "admiral", label: t("theWorld.collection.admiral") },
  ];
  for (const actor of actors) {
    const { name, commodoreId } = actor;
    if (actor.role !== "commodore" || !commodoreId) continue;
    options.push({ value: `commodore:${commodoreId}`, label: t("theWorld.collection.commodore", { name }), actor });
    if (actors.some(a => a.role === "commander" && a.commodoreId === commodoreId)) {
      options.push({ value: `commanders:${commodoreId}`, label: t("theWorld.collection.commanders", { name }) });
    }
  }
  const recipient = options.find(o => o.value === target);
  const actor = recipient?.actor;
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
  const outfit = wardrobe.outfits[target];
  const items = WORLD_PROPS.filter(p => wardrobe.owned.includes(p.id));
  const slots = new Set(items.map(p => p.slot));

  async function wear(item: WorldProp, remove: boolean) {
    if (pending || !recipient) return;
    setPending(true);
    setFailed(false);
    const applied = await equipWorldProp(target, item.slot, remove ? null : item.id).catch(() => false);
    setFailed(!applied);
    setPending(false);
    if (applied) {
      playDistrictSelect();
      onPreview(item, remove ? undefined : recipient.actor);
    }
  }

  return (
    <div className="the-world-customizer-body the-world-outfit">
      <div className="the-world-outfit-links">
        {(["catalog", "workshop"] as const).map(page => (
          <button key={page} type="button" className="the-world-prop-link" onClick={() => onBook(page)}>
            <WorldIcon name={page === "catalog" ? "scroll" : "tool"} size={14} tone="teal" />
            {t(`theWorld.collection.${page}`)}
          </button>
        ))}
      </div>
      <div className="the-world-outfit-target">
        <span>{t("theWorld.collection.wearer")}</span>
        <WorldPanelSelect kind="outfit" ariaLabel={t("theWorld.collection.wearer")} options={options}
          value={target} disabled={pending} onChange={value => {
            const choice = options.find(option => option.value === value);
            if (choice) onTarget(choice.value);
          }} />
      </div>
      {taste && (
        <div className="the-world-outfit-taste">
          <strong><WorldIcon name="sparkle" size={15} tone="amber" />{t("theWorld.collection.likes")}</strong>
          <div>
            {known.size ? [...known].map(label => <div key={label}>{label}</div>) : t("theWorld.collection.tryGifts")}
          </div>
          {waiting && <span className="the-world-outfit-wait"><WorldIcon name="clock" size={14} />{t("theWorld.collection.afterWork")}</span>}
        </div>
      )}
      {failed && <span role="alert">{t("theWorld.collection.failed")}</span>}
      {items.length === 0 && <p>{t("theWorld.collection.empty")}</p>}
      {[...slots].map(slot => (
        <section key={slot}>
          <strong>{t(`theWorld.collection.${slot}`)}</strong>
          <div className="the-world-outfit-grid">
            {items.filter(p => p.slot === slot).map(item => {
              const active = outfit?.[slot] === item.id;
              const name = pickActivityText(item.name, locale);
              const action = t(active ? "theWorld.collection.remove"
                : recipient?.actor ? "theWorld.collection.gift" : "theWorld.collection.wear");
              return (
                <button type="button" key={item.id} data-rarity={item.rarity} aria-pressed={active}
                  disabled={pending || !recipient} onClick={() => wear(item, active)}
                  title={action} aria-label={`${name} · ${action}`}>
                  <PropArt prop={item} />
                  <span>{name}</span>
                  {active && <strong>{t("theWorld.collection.wearing")}</strong>}
                </button>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}

export function WorldPropUnlock({ locale, onWear, reducedMotion }: Localized & {
  onWear: (item: WorldProp) => void;
  reducedMotion: boolean;
}) {
  const [queue, setQueue] = useState<WorldProp[]>([]);
  const t = getWorldT(locale);
  useEffect(() => subscribeWorldPropUnlocks((ids, origin) => {
    if (origin !== "play") return;
    const added = ids.map(getWorldProp).filter((item): item is WorldProp => !!item);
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
