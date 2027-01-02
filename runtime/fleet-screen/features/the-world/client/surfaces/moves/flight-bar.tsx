import type { ConsoleLocale } from "@fleet-console/i18n";
import { memo, type Ref } from "react";

import { getWorldT } from "../../i18n/index.js";
import { KitButton } from "../kit/world-kit.js";
import { WorldIcon } from "../world-icons.js";
import { MoveBar, MoveKey, MoveLead } from "./move-bar.js";

export interface WorldFlightTrip {
  readonly phase: "traveling" | "landed";
  readonly originLabel: string | null;
  readonly destinationLabel: string;
  readonly fromSky: boolean;
}

/** 옮겨 가는 동안과 닿은 뒤 잠깐 뜨는 막대. 닿은 뒤에는 누르면 사라진다. */
export function WorldTripBar({ trip, locale, onDismiss }: {
  readonly trip: WorldFlightTrip;
  readonly locale: ConsoleLocale | undefined;
  readonly onDismiss: () => void;
}) {
  const t = getWorldT(locale);
  const { phase, originLabel, destinationLabel: target, fromSky } = trip;
  const landed = phase === "landed";
  const from = originLabel && originLabel !== target ? originLabel : null;
  return (
    <MoveBar live className={landed ? "is-tappable" : undefined} testId="world-trip-bar" onClick={landed ? onDismiss : undefined}>
      <MoveLead icon={landed ? "compass" : "mapOverview"}>
        {landed
          ? t(fromSky ? "theWorld.flight.statusLanded" : "theWorld.flight.statusArrived", { target })
          : from
            ? t("theWorld.flight.statusRouteMoving", { origin: from, target })
            : t(fromSky ? "theWorld.flight.statusLanding" : "theWorld.flight.statusMoving", { target })}
      </MoveLead>
    </MoveBar>
  );
}

/**
 * 별빛 비행의 막대 하나. 지금 하늘, 조종 키, 가장 가까운 별빛 고리의 방향과 거리, 고리 놀이, 내리기.
 * 고리의 방향과 거리는 무대가 매 프레임 `guide`의 요소에 바로 적는다.
 */
export const WorldFlightBar = memo(function WorldFlightBar({ place, landing, combo, guide, ringsLabel, locale, onOpenRings, onLand }: {
  readonly place: string;
  /** 가리킨 곳. 있으면 그리로 내릴 수 있다고 알린다. */
  readonly landing: string | null;
  readonly combo: number | null;
  readonly guide: {
    readonly root: Ref<HTMLSpanElement>;
    readonly arrow: Ref<HTMLSpanElement>;
    readonly distance: Ref<HTMLSpanElement>;
    readonly height: Ref<HTMLSpanElement>;
  };
  readonly ringsLabel: string;
  readonly locale: ConsoleLocale | undefined;
  readonly onOpenRings?: (() => void) | undefined;
  readonly onLand: () => void;
}) {
  const t = getWorldT(locale);
  return (
    <MoveBar label={t("theWorld.play2.flight")} className="is-flight" testId="world-flight-bar">
      <MoveLead icon="mapOverview">
        {landing ? t("theWorld.flight.statusDestination", { target: landing }) : t("theWorld.flight.statusOver", { place })}
      </MoveLead>
      <i className="twk-sep" />
      {landing ? null : (
        <span className="twk-moves-keys">
          <MoveKey name="Q">{t("theWorld.flight.holdLand")}</MoveKey>
          <MoveKey name="E">{t("theWorld.flight.ascend")}</MoveKey>
          <MoveKey name="Space">{t("theWorld.play2.roll")}</MoveKey>
          <i className="twk-sep" />
        </span>
      )}
      <span ref={guide.root} className={`twk-moves-ring${combo ? " is-combo" : ""}`} data-visible="false" aria-hidden={combo ? undefined : "true"}>
        <span className="twk-moves-ring-way"><span ref={guide.arrow}><WorldIcon name="send" size={14} /></span><WorldIcon name="sparkle" size={14} /></span>
        {t("theWorld.flight.ringGuideLabel")}
        {combo ? <b role="status">{t("theWorld.flight.ringCombo", { count: combo })}</b> : null}
        <span className="twk-moves-ring-far"><span ref={guide.distance} /><span ref={guide.height} /></span>
      </span>
      {onOpenRings ? <KitButton onClick={onOpenRings}>{ringsLabel}</KitButton> : null}
      <KitButton keyHint="F" onClick={onLand}>{t("theWorld.flight.dive")}</KitButton>
    </MoveBar>
  );
});
