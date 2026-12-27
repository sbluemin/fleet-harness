import type { ConsoleLocale } from "@fleet-console/i18n";
import { useRef, useState } from "react";
import { pickActivityText } from "../activities/activity-contract.js";
import { BATH_SALTS } from "../activities/bath-salts/catalog.js";
import { resolveRoastIngredient } from "../activities/shell-snack-share/catalog.js";
import { getWorldT } from "../i18n/index.js";
import type { WorldBoxDrop, WorldCollection } from "../props/contract.js";
import {
  getWorldBlueprintPool, getWorldProp, WORLD_BOX_BATCH, WORLD_BOX_FRAGMENTS, WORLD_BOX_MATERIALS, WORLD_WORKSHOP,
} from "../props/index.js";
import { openWorldBoxes } from "../world-store.js";
import { WorldIcon } from "./world-icons.js";
import { WorldMaterialArt } from "./world-material-art.js";
import { useWorldPanelDismiss } from "./world-panel-controls.js";
import { PropArt } from "./world-prop-art.js";
import "./world-supply-box.css";

interface Props {
  locale: ConsoleLocale | undefined;
  collection: WorldCollection;
  onWorkshop: (propId: string) => void;
  owned: readonly string[];
  reducedMotion: boolean;
  onClose: () => void;
}

function summarize(drops: readonly WorldBoxDrop[]) {
  const materials = new Map<string, number>();
  const overflow = new Map<string, number>();
  const fragments = new Map<string, number>();
  const duplicates = new Map<string, number>();
  let dust = 0;
  function add(items: Map<string, number>, id: string, delta = 1) {
    const total = (items.get(id) ?? 0) + delta;
    if (total > 0) items.set(id, total);
    else items.delete(id);
  }
  for (const drop of drops) {
    add(drop.materialOverflow ? overflow : materials, drop.materialId);
    for (const id of drop.propIds) add(fragments, id);
    for (const id of drop.dustPropIds) {
      add(fragments, id, -1);
      add(duplicates, id);
    }
    dust += drop.dust;
  }
  return { materials, fragments, dust, duplicates, overflow };
}

function chance(size: number) {
  const percent = 100 / size;
  return Number.isInteger(percent) ? `${percent}%` : `1/${size} (≈${percent.toFixed(2)}%)`;
}

export function WorldSupplyBox({ locale, collection, owned, reducedMotion, onClose, onWorkshop }: Props) {
  const { boxes: count, fragments } = collection;
  const t = getWorldT(locale);
  const panel = useRef<HTMLElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [drops, setDrops] = useState<readonly WorldBoxDrop[]>([]);
  const received = drops.length > 0;
  const batch = Math.min(count, WORLD_BOX_BATCH);
  const pool = getWorldBlueprintPool(owned);
  useWorldPanelDismiss(true, panel, backdrop, () => { if (!pending) onClose(); });

  async function open(amount: number) {
    if (pending || amount > count) return;
    setPending(true);
    setError("");
    try {
      const result = await openWorldBoxes(amount);
      if (result.applied && result.drops?.length) {
        setDrops(result.drops);
      } else {
        const stale = !result.applied && (result.reason === "stale_collection" || result.reason === "insufficient_items");
        setError(t(stale ? "theWorld.supply.changed" : "theWorld.supply.failed"));
      }
    } catch {
      setError(t("theWorld.supply.failed"));
    } finally {
      setPending(false);
    }
  }

  function name(id: string) {
    const item = getWorldProp(id) ?? resolveRoastIngredient(id) ?? BATH_SALTS.find(salt => salt.itemId === id);
    return item ? pickActivityText(item.name, locale) : id;
  }

  function items(entries: ReadonlyMap<string, number>) {
    return (
      <ul>
        {Array.from(entries, ([id, quantity]) => {
          const prop = getWorldProp(id);
          return (
            <li key={id}>
              {prop ? <PropArt prop={prop} /> : <WorldMaterialArt id={id} size={32} />}
              {prop && quantity > 0 && (fragments[id] ?? 0) >= WORLD_WORKSHOP.fragments ? (
                <button type="button" className="the-world-supply-craft" onClick={() => onWorkshop(id)}>
                  {name(id)} · {t("theWorld.collection.workshop")}
                </button>
              ) : <span>{name(id)}</span>}
              {quantity > 0 && <b>×{quantity}{prop && ` · ${fragments[id] ?? 0}/${WORLD_WORKSHOP.fragments}`}</b>}
            </li>
          );
        })}
      </ul>
    );
  }

  const result = summarize(drops);
  const dustLine = (entries: ReadonlyMap<string, number>) =>
    Array.from(entries, ([id, quantity]) => `${name(id)} ×${quantity}`).join(" · ");

  return (
    <div className="the-world-panel-backdrop" ref={backdrop}
      onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
      <section className="the-world-panel the-world-supply" ref={panel} role="dialog"
        aria-modal="true" aria-label={t("theWorld.supply.title")} data-reduced={reducedMotion}>
        <div className="the-world-crest" aria-hidden="true" />
        <header>
          <WorldIcon name="crate" size={22} tone="amber" />
          <h2>{t("theWorld.supply.title")}</h2>
          <button type="button" onClick={onClose} disabled={pending} aria-label={t("theWorld.panel.closeAria")}>
            <WorldIcon name="close" size={18} />
          </button>
        </header>
        <div className="the-world-supply-body" key={received ? "receipt" : "odds"}>
          <div className="the-world-supply-hero">
            <div className="the-world-supply-art" data-open={received} aria-hidden="true" />
            <strong aria-live="polite">{received
              ? t("theWorld.supply.opened", { count: drops.length })
              : t("theWorld.supply.waiting", { count })}</strong>
            {received && <span>{t("theWorld.supply.remaining", { count })}</span>}
          </div>
          {received ? (
            <div className="the-world-supply-list" role="status">
              {result.materials.size > 0 && <><h3>{t("theWorld.supply.materials")}</h3>{items(result.materials)}</>}
              {result.fragments.size > 0 && <><h3>{t("theWorld.supply.fragments")}</h3>{items(result.fragments)}</>}
              {result.dust > 0 && (
                <div className="the-world-supply-dust">
                  <h3><WorldIcon name="sparkle" size={19} tone="amber" />{t("theWorld.supply.dust", { count: result.dust })}</h3>
                  {result.duplicates.size > 0 && <p><b>{t("theWorld.supply.duplicates")}</b> {dustLine(result.duplicates)}</p>}
                  {result.overflow.size > 0 && <p><b>{t("theWorld.supply.overflow")}</b> {dustLine(result.overflow)}</p>}
                </div>
              )}
            </div>
          ) : (
            <div className="the-world-supply-list">
              <h3>{t("theWorld.supply.materials")}
                <small>{t("theWorld.supply.materialOdds", { chance: chance(WORLD_BOX_MATERIALS.length) })}</small>
              </h3>
              {items(new Map(WORLD_BOX_MATERIALS.map(id => [id, 0])))}
              {pool.length > 0 && <>
                <h3>{t("theWorld.supply.fragments")}
                  <small>{t("theWorld.supply.fragmentOdds", { count: WORLD_BOX_FRAGMENTS, chance: chance(pool.length) })}</small>
                </h3>
                {items(new Map(pool.map(id => [id, 0])))}
              </>}
              <p>{t("theWorld.supply.repeat")}</p>
            </div>
          )}
        </div>
        {error && <p role="alert">{error}</p>}
        <footer>
          {received && count > 0 && <button type="button" disabled={pending} onClick={() => setDrops([])}>{t("theWorld.supply.odds")}</button>}
          {count > 0 && !received && !pending && <>
            {batch > 1 && <button type="button" onClick={() => void open(1)}>{t("theWorld.supply.open", { count: 1 })}</button>}
            <button type="button" className="is-primary" onClick={() => void open(batch)}>{t("theWorld.supply.open", { count: batch })}</button>
          </>}
          {pending && <span role="status">{t("theWorld.supply.busy")}</span>}
          {count === 0 && !received && !pending && <span>{t("theWorld.supply.empty")}</span>}
          {(received || count === 0) && !pending && <button type="button" className="is-primary" onClick={onClose}>{t("theWorld.supply.done")}</button>}
        </footer>
      </section>
    </div>
  );
}
