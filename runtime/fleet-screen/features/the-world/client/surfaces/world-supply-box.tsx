import type { ConsoleLocale } from "@fleet-console/i18n";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { pickActivityText } from "../activities/activity-contract.js";
import { BATH_SALTS } from "../activities/bath-salts/catalog.js";
import { resolveRoastIngredient } from "../activities/shell-snack-share/catalog.js";
import { getWorldT } from "../i18n/index.js";
import type { WorldBoxReceipt, WorldCollection } from "../props/contract.js";
import {
  getWorldBlueprintPool, getWorldProp, summarizeWorldBoxes, WORLD_BOX_BATCH, WORLD_BOX_FRAGMENTS, WORLD_BOX_MATERIALS, WORLD_WORKSHOP,
} from "../props/index.js";
import { openWorldBoxes } from "../world-store.js";
import { KitButton } from "./kit/world-kit.js";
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
  // Enter must not open crates by surprise, so only 「더 열기」 hands the focus on.
  const [again, setAgain] = useState(false);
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
    // The reveal unfolds from the small sheet, so measure it after the contents list is gone.
    flushSync(() => setOddsOpen(false));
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

  /** 나온 것을 다 봤으니 남은 상자 앞으로 돌아간다. */
  function openMore() {
    setAgain(true);
    setReceipt(null);
    setUnconfirmed(null);
    setError("");
  }

  function name(id: string) {
    const item = getWorldProp(id) ?? resolveRoastIngredient(id) ?? BATH_SALTS.find(salt => salt.itemId === id);
    return item ? pickActivityText(item.name, locale) : id;
  }

  const itemLine = (entries: Readonly<Record<string, number>>) =>
    Object.entries(entries).map(([id, quantity]) => `${name(id)} ×${quantity}`).join(", ");

  const art = (id: string) => {
    const prop = getWorldProp(id);
    return <span className="twk-books-loot-art">{prop ? <PropArt prop={prop} /> : <WorldMaterialArt id={id} size={44} />}</span>;
  };

  const chances = (ids: readonly string[]) => (
    <ul className="twk-books-loot">{ids.map(id => <li key={id}>{art(id)}<span>{name(id)}</span></li>)}</ul>
  );

  function loot({ materials, fragments: pieces, dust }: WorldBoxReceipt) {
    return (
      <ul className="twk-books-loot">
        {Object.entries(materials).map(([id, quantity]) => (
          <li key={id}>{art(id)}<span>{name(id)}</span><b>×{quantity}</b></li>
        ))}
        {Object.entries(pieces).map(([id, quantity]) => {
          const have = fragments[id] ?? 0;
          return (
            <li key={id}>
              {art(id)}<span>{name(id)}</span><b>×{quantity}</b>
              {have >= WORLD_WORKSHOP.fragments
                ? <KitButton size="sm" tone="soft" onClick={() => onWorkshop(id)}>{t("theWorld.books2.sup.craft")}</KitButton>
                : <small className="twk-sub">{t("theWorld.books2.sup.pieces", { have, need: WORLD_WORKSHOP.fragments })}</small>}
            </li>
          );
        })}
        {dust > 0 && (
          <li><span className="twk-books-loot-art"><WorldIcon name="sparkle" size={44} /></span><span>{t("theWorld.supply.stardust")}</span><b>×{dust}</b></li>
        )}
      </ul>
    );
  }

  const gains = result ? [
    total(result.materials) > 0 && t("theWorld.books2.sup.gotMaterials", { count: total(result.materials) }),
    total(result.fragments) > 0 && t("theWorld.books2.sup.gotPieces", { count: total(result.fragments) }),
    result.dust > 0 && t("theWorld.books2.sup.gotDust", { count: result.dust }),
  ].filter(Boolean).join(", ") : "";

  const announcement = result && !busy ? [
    t("theWorld.supply.opened", { count: result.count }),
    itemLine(result.materials), itemLine(result.fragments),
    result.dust && t("theWorld.supply.dust", { count: result.dust }),
  ].filter(Boolean).join(", ") : "";

  const actions = (
    <footer className="twk-books-sup-acts">
      {opening.phase ? (
        <KitButton key="skip" size="lg" tone="soft" autoFocus>{t("theWorld.supply.skip")}</KitButton>
      ) : pending ? (
        <span className="twk-sub">{t("theWorld.supply.busy")}</span>
      ) : result || count === 0 ? (
        count > 0
          ? <KitButton key="more" size="lg" tone="pri" autoFocus onClick={openMore}>{t("theWorld.books2.sup.more", { count })}</KitButton>
          : <KitButton key="done" size="lg" tone="pri" autoFocus onClick={onClose}>{t("theWorld.supply.done")}</KitButton>
      ) : <>
        {batch > 1 && <KitButton size="lg" tone="soft" onClick={() => void open(1)}>{t("theWorld.books2.sup.openOne")}</KitButton>}
        {canOpenAll && count > batch && (
          <KitButton size="lg" tone="soft" onClick={() => void open(batch)}>{t("theWorld.supply.open", { count: batch })}</KitButton>
        )}
        <KitButton key="open" size="lg" tone="pri" autoFocus={again} onClick={() => void open(canOpenAll ? count : batch)}>
          {canOpenAll ? t("theWorld.books2.sup.openAll") : batch > 1 ? t("theWorld.supply.open", { count: batch }) : t("theWorld.books2.sup.openOne")}
        </KitButton>
      </>}
    </footer>
  );

  const crates = opening.initialCount ?? count;

  return (
    <div className="the-world-panel-backdrop twk twk-veil" ref={backdrop} role="presentation"
      onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
      <section className="twk-win is-reading twk-books-sup" ref={panel} role="dialog" data-view={result ? "loot" : oddsOpen ? "odds" : "wait"}
        onClick={opening.phase ? opening.stop : undefined}
        aria-modal="true" aria-label={t("theWorld.supply.title")} data-reduced={reducedMotion} data-opening={opening.phase}>
        <span className="twk-books-sup-said" role="status" aria-atomic="true">{announcement}</span>
        <header className="twk-head">
          <h3 className="twk-sp">{t("theWorld.supply.title")}</h3>
          <KitButton icon="close" label={t("theWorld.panel.closeAria")} disabled={pending} onClick={onClose} />
        </header>
        <div className="twk-books-sup-hero" key={result ? "loot" : "wait"}>
          <div className="twk-books-sup-art" data-open={!!result} aria-hidden="true">
            {opening.phase === "reveal" && <div className="twk-books-sup-burst">
              {Array.from({ length: 16 }, (_, i) => <i key={i} style={{
                rotate: `${i * 22.5}deg`, animationDelay: `${140 + i % 3 * 40}ms`,
              }} />)}
            </div>}
          </div>
          <h2>{result ? t("theWorld.supply.opened", { count: result.count })
            : crates > 0 ? t("theWorld.books2.sup.arrived", { count: crates }) : t("theWorld.supply.empty")}</h2>
          {gains && <p className="twk-sub">{gains}</p>}
        </div>
        {result && (
          <div className="twk-books-sup-list twk-scroll" inert={busy}>
            {loot(result)}
            {Object.keys(result.duplicates).length > 0 && <p className="twk-sub"><b>{t("theWorld.supply.duplicates")}</b> {itemLine(result.duplicates)}</p>}
            {Object.keys(result.overflow).length > 0 && <p className="twk-sub"><b>{t("theWorld.supply.overflow")}</b> {itemLine(result.overflow)}</p>}
          </div>
        )}
        {error && !result && <p role="alert">{error}</p>}
        {actions}
        {!result && (
          <KitButton size="sm" aria-expanded={oddsOpen} disabled={busy} className="twk-books-sup-ask" onClick={() => setOddsOpen(visible => !visible)}>
            {t(oddsOpen ? "theWorld.books2.sup.hideOdds" : "theWorld.books2.sup.showOdds")}
          </KitButton>
        )}
        {!result && oddsOpen && !opening.phase && (
          <div className="twk-books-sup-list twk-scroll">
            <h3>{t("theWorld.supply.materials")} <small>{t("theWorld.books2.sup.materialOdds", { chance: chance(WORLD_BOX_MATERIALS.length) })}</small></h3>
            {chances(WORLD_BOX_MATERIALS)}
            {pool.length > 0 && <>
              <h3>{t("theWorld.supply.fragments")} <small>{t("theWorld.books2.sup.pieceOdds", { count: WORLD_BOX_FRAGMENTS, chance: chance(pool.length) })}</small></h3>
              {chances(pool)}
            </>}
            <p className="twk-sub">{t("theWorld.supply.repeat")}</p>
          </div>
        )}
      </section>
    </div>
  );
}
