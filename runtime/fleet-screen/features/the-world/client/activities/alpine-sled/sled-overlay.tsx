import { memo, useCallback, useEffect, useState } from "react";

import { PlayCard, PlayKeys } from "../../surfaces/acts/play-card.js";
import { KitButton, KitStatus } from "../../surfaces/kit/world-kit.js";
import type { ActivityLocalizedText, WorldActivityOverlayProps } from "../activity-contract.js";
import {
  SLED_ROUTE_COPY,
  SLED_UI_COPY,
  formatRunDuration,
  pickSledText,
} from "./sled-copy.js";
import {
  SLED_ROUTES,
  routesForLaunch,
  type SledLaunchKind,
  type SledRouteId,
} from "./sled-courses.js";
import type { SledFinishSummary } from "./sled-physics.js";

export type SledOverlayPayload =
  | { readonly mode: "launch"; readonly launch: SledLaunchKind; readonly defaultRouteId?: SledRouteId | undefined }
  | { readonly mode: "finish"; readonly summary: SledFinishSummary; readonly isNewBest: boolean };

export interface AlpineSledOverlayHandlers {
  readonly onLaunchRoute: (routeId: SledRouteId, ctx: WorldActivityOverlayProps["ctx"]) => void;
}

export function createAlpineSledOverlay(handlers: AlpineSledOverlayHandlers) {
  return memo(function AlpineSledOverlay({ session, ctx, onClose }: WorldActivityOverlayProps) {
    const payload = (session.payload ?? { mode: "launch", launch: "summit" }) as SledOverlayPayload;
    const locale = ctx.locale;

    const launchKind: SledLaunchKind = payload.mode === "launch" ? payload.launch : "summit";
    const availableRoutes = routesForLaunch(launchKind);
    const initialSelected: SledRouteId =
      payload.mode === "launch"
        ? (payload.defaultRouteId ?? availableRoutes[0]!.id)
        : payload.summary.routeId;

    const [selectedRouteId, setSelectedRouteId] = useState<SledRouteId>(initialSelected);

    useEffect(() => {
      setSelectedRouteId(initialSelected);
    }, [initialSelected]);

    const handleLaunch = useCallback(
      (routeId: SledRouteId) => {
        ctx.playSfx("select");
        onClose();
        handlers.onLaunchRoute(routeId, ctx);
      },
      [ctx, onClose],
    );

    if (payload.mode === "finish") {
      const { summary, isNewBest } = payload;
      const altRouteId = SLED_ROUTES[summary.routeId].alternateRouteId;
      const stat = (label: ActivityLocalizedText, value: string) => <div><dt>{pickSledText(label, locale)}</dt><dd>{value}</dd></div>;

      return (
        <PlayCard locale={locale} icon="snow" name={pickSledText(SLED_UI_COPY.finishTitle, locale)} line={pickSledText(SLED_ROUTE_COPY[summary.routeId].name, locale)} onClose={onClose}
          leave={(
            <KitButton keyHint="Esc" onClick={() => {
              ctx.playSfx("select");
              ctx.stopRide();
              onClose();
            }}>{pickSledText(SLED_UI_COPY.dismountHere, locale)}</KitButton>
          )}
          action={(
            <>
              <KitButton size="lg" tone="soft" icon="retry" onClick={() => handleLaunch(summary.routeId)}>{pickSledText(SLED_UI_COPY.rideAgain, locale)}</KitButton>
              <KitButton size="lg" tone="pri" onClick={() => handleLaunch(altRouteId)}>{pickSledText(SLED_ROUTE_COPY[altRouteId].name, locale)}</KitButton>
            </>
          )}>
          <dl className="twk-acts-stats twk-acts-pad">
            {stat(SLED_UI_COPY.statTime, formatRunDuration(summary.elapsedSec))}
            {stat(SLED_UI_COPY.statTopSpeed, `${Math.round(summary.topSpeedMps * 3.6)} km/h`)}
            {stat(SLED_UI_COPY.statGates, String(summary.gatesPassed))}
          </dl>
          {isNewBest ? <p className="twk-acts-pad"><KitStatus kind="done">{pickSledText(SLED_UI_COPY.finishNewBest, locale)}</KitStatus></p> : null}
        </PlayCard>
      );
    }

    return (
      <PlayCard locale={locale} icon="snow" name={pickSledText(SLED_UI_COPY.title, locale)} onClose={onClose}
        line={pickSledText(launchKind === "summit" ? SLED_UI_COPY.subtitleSummit : SLED_UI_COPY.subtitleShelter, locale)}
        action={<KitButton size="lg" tone="pri" onClick={() => handleLaunch(selectedRouteId)}>{pickSledText(SLED_UI_COPY.startButton, locale)}</KitButton>}>
        <div role="radiogroup" aria-label={pickSledText(SLED_UI_COPY.title, locale)}>
          {availableRoutes.map((route) => {
            const copy = SLED_ROUTE_COPY[route.id];
            const selected = selectedRouteId === route.id;
            const bestDs = ctx.storage.getRecord(route.bestRecordKey);
            return (
              <button key={route.id} type="button" role="radio" aria-checked={selected} className={`twk-row${selected ? " is-on" : ""}`}
                onClick={() => {
                  ctx.playSfx("select");
                  setSelectedRouteId(route.id);
                }}>
                <span className="twk-acts-name">
                  <b>{pickSledText(copy.name, locale)}</b>
                  <small>{pickSledText(copy.description, locale)}</small>
                  {bestDs > 0 ? <small>{pickSledText(SLED_UI_COPY.bestTimePrefix, locale)} {formatRunDuration(bestDs / 10)}</small> : null}
                </span>
                <span className="twk-acts-note twk-dim">{pickSledText(copy.distanceLabel, locale)}</span>
              </button>
            );
          })}
        </div>
        <PlayKeys text={pickSledText(SLED_UI_COPY.controlsHint, locale)} />
      </PlayCard>
    );
  });
}
