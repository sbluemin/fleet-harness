import type { ConsoleLocale } from "@fleet-console/i18n";
import { useRef, useState } from "react";
import { pickActivityText } from "../activities/activity-contract.js";
import { BATH_SALTS } from "../activities/bath-salts/catalog.js";
import { resolveRoastIngredient } from "../activities/shell-snack-share/catalog.js";
import { getWorldT } from "../i18n/index.js";
import type { WorldBoxReceipt, WorldCollection } from "../props/contract.js";
import {
  getWorldBlueprintPool, getWorldProp, summarizeWorldBoxes, WORLD_BOX_BATCH, WORLD_BOX_FRAGMENTS, WORLD_BOX_MATERIALS, WORLD_WORKSHOP,
} from "../props/index.js";
import { openWorldBoxes } from "../world-store.js";
import { WorldIcon } from "./world-icons.js";
import { WorldMaterialArt } from "./world-material-art.js";
import { useWorldPanelDismiss } from "./world-panel-controls.js";
import { PropArt } from "./world-prop-art.js";
import { useSupplyOpening } from "./world-supply-opening.js";
import "./world-supply-box.css";

interface Props {
  locale: ConsoleLocale | undefined;
  collection: WorldCollection;
  onWorkshop: (propId: string) => void;
  owned: readonly string[];
  reducedMotion: boolean;
  onClose: () => void;
}

function total(entries: Readonly<Record<string, number>>) {
  return Object.values(entries).reduce((sum, count) => sum + count, 0);
}

function savedReceipt(collection: WorldCollection, attempt: { opened: number; count: number }) {
  if (collection.opened !== attempt.opened + attempt.count) return null;
  const receipt = collection.lastBulkReceipt ?? summarizeWorldBoxes(collection.lastDrops);
  return receipt.count === attempt.count ? receipt : null;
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
  const [oddsOpen, setOddsOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState<WorldBoxReceipt | null>(null);
  // A committed opening may reach us through the state refresh or live event after a lost response.
  const [unconfirmed, setUnconfirmed] = useState<{ opened: number; count: number } | null>(null);
  const opening = useSupplyOpening(panel, !!receipt, reducedMotion);
  const busy = pending || !!opening.phase;
  const result = opening.phase === "rattle" ? null : receipt ?? (unconfirmed && savedReceipt(collection, unconfirmed));
  const batch = Math.min(count, WORLD_BOX_BATCH);
  const canOpenAll = count > 1 && (count <= WORLD_BOX_BATCH || collection.lastBulkReceipt !== undefined);
  const pool = getWorldBlueprintPool(owned);
  useWorldPanelDismiss(true, panel, backdrop, () => { if (!pending) onClose(); });

  async function open(amount: number) {
    if (busy || result || amount > count) return;
    opening.start(count);
    setPending(true);
    setError("");
    const action = { count: amount, opened: collection.opened };
    try {
      const response = await openWorldBoxes({ ...action, kind: amount > WORLD_BOX_BATCH ? "openAll" : "open" });
      if (response.applied && (response.receipt || response.drops?.length)) {
        setReceipt(response.receipt ?? summarizeWorldBoxes(response.drops!));
        return;
      }
      opening.stop();
      const stale = !response.applied && (response.reason === "stale_collection" || response.reason === "insufficient_items");
      if (!stale) setUnconfirmed(action);
      setError(t(stale ? "theWorld.supply.changed" : "theWorld.supply.failed"));
    } catch {
      opening.stop();
      setUnconfirmed(action);
      setError(t("theWorld.supply.failed"));
    } finally {
      setPending(false);
    }
  }

  function showOdds() {
    setOddsOpen(true);
    setReceipt(null);
    setUnconfirmed(null);
    setError("");
  }

  function name(id: string) {
    const item = getWorldProp(id) ?? resolveRoastIngredient(id) ?? BATH_SALTS.find(salt => salt.itemId === id);
    return item ? pickActivityText(item.name, locale) : id;
  }

  function items(entries: Readonly<Record<string, number>>) {
    return (
      <ul>
        {Object.entries(entries).map(([id, quantity]) => {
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

  const itemLine = (entries: Readonly<Record<string, number>>) =>
    Object.entries(entries).map(([id, quantity]) => `${name(id)} ×${quantity}`).join(" · ");

  const announcement = result && !busy ? [
    t("theWorld.supply.opened", { count: result.count }),
    itemLine(result.materials), itemLine(result.fragments),
    result.dust && t("theWorld.supply.dust", { count: result.dust }),
  ].filter(Boolean).join(" · ") : "";

  return (
    <div className="the-world-panel-backdrop" ref={backdrop}
      onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
      <section className="the-world-panel the-world-supply" ref={panel} role="dialog" data-compact={!result && !oddsOpen}
        onClick={opening.phase ? opening.stop : undefined}
        aria-modal="true" aria-label={t("theWorld.supply.title")} data-reduced={reducedMotion} data-opening={opening.phase}>
        <div className="the-world-crest" aria-hidden="true" />
        <span className="the-world-supply-summary" role="status" aria-atomic="true">{announcement}</span>
        <header>
          <WorldIcon name="crate" size={22} tone="amber" />
          <h2>{t("theWorld.supply.title")}</h2>
          <button type="button" onClick={onClose} disabled={pending} aria-label={t("theWorld.panel.closeAria")}>
            <WorldIcon name="close" size={18} />
          </button>
        </header>
        <div className="the-world-supply-body" inert={busy} key={result ? "receipt" : "odds"}>
          <div className="the-world-supply-hero">
            <div className="the-world-supply-art" data-open={!!result} aria-hidden="true">
              {opening.phase === "reveal" && <div className="the-world-supply-burst">
                {Array.from({ length: 16 }, (_, i) => <i key={i} style={{
                  rotate: `${i * 22.5}deg`, animationDelay: `${140 + i % 3 * 40}ms`,
                }} />)}
              </div>}
            </div>
            <strong>{result
              ? t("theWorld.supply.opened", { count: result.count })
              : t("theWorld.supply.waiting", { count: opening.initialCount ?? count })}</strong>
            {!result && (
              <button type="button" aria-expanded={oddsOpen} onClick={() => setOddsOpen(visible => !visible)}>
                {t(oddsOpen ? "theWorld.supply.hideOdds" : "theWorld.supply.showOdds")}
                <span aria-hidden="true">{oddsOpen ? "▴" : "▾"}</span>
              </button>
            )}
            {result && <>
              <span>{t("theWorld.supply.remaining", { count })}</span>
              <dl className="the-world-supply-totals">
                <dt>{t("theWorld.supply.materials")}</dt><dd>+{total(result.materials)}</dd>
                <dt>{t("theWorld.supply.fragments")}</dt><dd>+{total(result.fragments)}</dd>
                <dt>{t("theWorld.supply.stardust")}</dt><dd>+{result.dust}</dd>
              </dl>
            </>}
          </div>
          {result ? (
            <div className="the-world-supply-list">
              {Object.keys(result.materials).length > 0 && <><h3>{t("theWorld.supply.materials")}</h3>{items(result.materials)}</>}
              {Object.keys(result.fragments).length > 0 && <><h3>{t("theWorld.supply.fragments")}</h3>{items(result.fragments)}</>}
              {result.dust > 0 && (
                <div className="the-world-supply-dust">
                  <h3><WorldIcon name="sparkle" size={19} tone="amber" />{t("theWorld.supply.dust", { count: result.dust })}</h3>
                  {Object.keys(result.duplicates).length > 0 && <p><b>{t("theWorld.supply.duplicates")}</b> {itemLine(result.duplicates)}</p>}
                  {Object.keys(result.overflow).length > 0 && <p><b>{t("theWorld.supply.overflow")}</b> {itemLine(result.overflow)}</p>}
                </div>
              )}
            </div>
          ) : oddsOpen ? (
            <div className="the-world-supply-list">
              <h3>{t("theWorld.supply.materials")}
                <small>{t("theWorld.supply.materialOdds", { chance: chance(WORLD_BOX_MATERIALS.length) })}</small>
              </h3>
              {items(Object.fromEntries(WORLD_BOX_MATERIALS.map(id => [id, 0])))}
              {pool.length > 0 && <>
                <h3>{t("theWorld.supply.fragments")}
                  <small>{t("theWorld.supply.fragmentOdds", { count: WORLD_BOX_FRAGMENTS, chance: chance(pool.length) })}</small>
                </h3>
                {items(Object.fromEntries(pool.map(id => [id, 0])))}
              </>}
              <p>{t("theWorld.supply.repeat")}</p>
            </div>
          ) : null}
        </div>
        {error && !result && <p role="alert">{error}</p>}
        <footer>
          {result && !busy && count > 0 && <button type="button" onClick={showOdds}>{t("theWorld.supply.odds")}</button>}
          {count > 0 && !result && !busy && <>
            {batch > 1 && <button type="button" onClick={() => void open(1)}>{t("theWorld.supply.open", { count: 1 })}</button>}
            {canOpenAll && count > batch && (
              <button type="button" onClick={() => void open(batch)}>{t("theWorld.supply.open", { count: batch })}</button>
            )}
            <button type="button" className="is-primary" onClick={() => void open(canOpenAll ? count : batch)}>
              {canOpenAll ? t("theWorld.supply.openAll", { count }) : t("theWorld.supply.open", { count: batch })}
            </button>
          </>}
          {opening.phase ? (
            <button type="button" autoFocus>{t("theWorld.supply.skip")}</button>
          ) : pending && <span>{t("theWorld.supply.busy")}</span>}
          {count === 0 && !result && !busy && <span>{t("theWorld.supply.empty")}</span>}
          {(result || count === 0) && !busy && <button type="button" className="is-primary" autoFocus onClick={onClose}>{t("theWorld.supply.done")}</button>}
        </footer>
      </section>
    </div>
  );
}
