import type { ConsoleLocale } from "@fleet-console/i18n";
import { useEffect, useMemo, type ReactNode, type WheelEvent } from "react";

import type { WorldVillageSpec } from "../../../shared/world-types.js";
import type { WorldRegionId } from "../../engine/regions/region-contract.js";
import { getWorldT } from "../../i18n/index.js";
import type { WorldProp } from "../../props/contract.js";
import { getWorldCollectionCost, getWorldPropLevel, getWorldPropStatus, WORLD_PROPS } from "../../props/index.js";
import { useWorldStore } from "../../world-store.js";
import { PropArt, PropStage } from "../world-prop-art.js";
import "./collection.css";

/** 소품 도감과 공방이 함께 쓰는 것. 둘 다 `KitWindow` 안에서 `KitPage`를 그린다. */

export type CollectionPage = "catalog" | "workshop";

export interface CollectionActions {
  /** 처음 고를 소품. 도감에서 공방으로 넘어갈 때도 이것으로 이어진다. */
  readonly initialPropId?: string | undefined;
  readonly villages: readonly WorldVillageSpec[];
  readonly reducedMotion: boolean;
  readonly onWear: (prop: WorldProp) => void;
  readonly onVisit: (region: WorldRegionId | "plaza") => void;
}

/** 소품마다 만들거나 키우는 데 드는 것과 지금 상태. */
export function useCollectionState() {
  const state = useWorldStore();
  const { collection, wardrobe, activityItems } = state;
  const costs = useMemo(() => {
    const snapshot = { collection, wardrobe, activityItems };
    return new Map(WORLD_PROPS.map(({ id }) => [
      id, collection ? getWorldCollectionCost(id, snapshot, wardrobe.owned.includes(id) ? "upgrade" : "craft") : null,
    ]));
  }, [collection, wardrobe, activityItems]);
  const isOwned = (prop: WorldProp) => wardrobe.owned.includes(prop.id);
  /** 아직 없는 소품의 설계도(또는 계절 재료) 값. */
  const blueprint = (prop: WorldProp) => isOwned(prop) ? null : costs.get(prop.id) ?? null;
  const ready = (prop: WorldProp) => getWorldPropStatus(prop.id, state) === "craftable" || !!blueprint(prop)?.available;
  return { state, collection, costs, isOwned, blueprint, ready };
}

/** 소품을 그리는 작은 WebGL 판을 창이 열린 동안 쥐고 있는다. */
export function useWorkshopPreview() {
  useEffect(() => {
    const controller = new AbortController();
    void import("../../../../character/props/paint-choices.js").then(({ holdWorkshopPreview }) => {
      holdWorkshopPreview(controller.signal);
    }).catch(() => { /* Static pictures remain available. */ });
    return () => controller.abort();
  }, []);
}

/** 가로로만 넘치는 줄은 위아래로 굴려도 옆으로 움직인다. */
export function rollSideways(event: WheelEvent<HTMLElement>) {
  if (!event.deltaX) event.currentTarget.scrollLeft += event.deltaY;
}

export function revealSelection(element: HTMLElement | null) {
  element?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/** 오른쪽 자세히: 위는 굴려 읽고 아래 버튼은 늘 보인다. */
export function PropDetail({ prop, name, locale, art, actions, children }: {
  readonly prop: WorldProp;
  readonly name: string;
  readonly locale: ConsoleLocale | undefined;
  readonly art: ReactNode;
  readonly actions?: ReactNode;
  readonly children?: ReactNode;
}) {
  const t = getWorldT(locale);
  return (
    <section className="twk-det twk-books2-det" data-rarity={prop.rarity} aria-label={name}>
      <div className="twk-scroll twk-books2-det-body">
        {art}
        <h3>{name}</h3>
        <span className="twk-fx twk-books2-kind">
          <span className="twk-status twk-books2-rarity">{t(`theWorld.collection.${prop.rarity}`)}</span>
          <span className="twk-sub">{t(`theWorld.collection.favorite.${prop.slot}`)}</span>
        </span>
        {children}
      </div>
      {actions ? <div className="twk-books2-det-acts">{actions}</div> : null}
    </section>
  );
}

/** 가진 소품은 빛과 움직임까지, 아닌 것은 그림만 보인다. */
export function PropHero({ prop, owned, hidden, reducedMotion }: {
  readonly prop: WorldProp; readonly owned: boolean; readonly hidden: boolean; readonly reducedMotion: boolean;
}) {
  const { collection } = useWorldStore();
  const color = collection?.colors[prop.id];
  return prop.effect && owned
    ? <PropStage prop={prop} color={color} reducedMotion={reducedMotion} level={getWorldPropLevel(prop.id, collection)} />
    : <PropArt prop={prop} color={color} hidden={hidden} />;
}

/** 가진 수/필요한 수. 모자란 것만 오류 색이다. */
export function NeedRow({ have, need, short, locale, onOpen, disabled, children }: {
  readonly have: number;
  readonly need: number | string;
  readonly short: boolean;
  readonly locale: ConsoleLocale | undefined;
  readonly onOpen?: (() => void) | undefined;
  readonly disabled?: boolean | undefined;
  readonly children?: ReactNode;
}) {
  const t = getWorldT(locale);
  return (
    <div className="twk-books2-need" data-short={short || undefined}>
      {onOpen ? <button type="button" disabled={disabled} onClick={onOpen}>{children}</button> : <span>{children}</span>}
      <b title={t("theWorld.books2.haveNeed", { have, need })}>{have}/{need}</b>
    </div>
  );
}
