import { memo, useCallback, useEffect, useState } from "react";

import { WorldIcon } from "../../surfaces/world-icons.js";
import "./alpine-sled.css";
import type { WorldActivityOverlayProps } from "../activity-contract.js";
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
      const routeMeta = SLED_ROUTES[summary.routeId];
      const routeCopy = SLED_ROUTE_COPY[summary.routeId];
      const altRouteId = routeMeta.alternateRouteId;
      const altCopy = SLED_ROUTE_COPY[altRouteId];

      return (
        <div className="alpine-sled-backdrop" role="dialog" aria-modal="true" aria-label={pickSledText(SLED_UI_COPY.finishTitle, locale)}>
          <div className="alpine-sled-card">
            <div className="alpine-sled-header">
              <div className="alpine-sled-title-row">
                <WorldIcon name="snow" tone="cerulean" />
                <div>
                  <h2 className="alpine-sled-title">{pickSledText(SLED_UI_COPY.finishTitle, locale)}</h2>
                  <p className="alpine-sled-subtitle">{pickSledText(routeCopy.name, locale)}</p>
                </div>
              </div>
              {isNewBest ? (
                <span className="alpine-sled-badge">{pickSledText(SLED_UI_COPY.finishNewBest, locale)}</span>
              ) : null}
            </div>

            <div className="alpine-sled-stats">
              <div className="alpine-sled-stat">
                <span className="alpine-sled-stat-label">{pickSledText(SLED_UI_COPY.statTime, locale)}</span>
                <strong className="alpine-sled-stat-value">{formatRunDuration(summary.elapsedSec)}</strong>
              </div>
              <div className="alpine-sled-stat">
                <span className="alpine-sled-stat-label">{pickSledText(SLED_UI_COPY.statTopSpeed, locale)}</span>
                <strong className="alpine-sled-stat-value">{Math.round(summary.topSpeedMps * 3.6)} km/h</strong>
              </div>
              <div className="alpine-sled-stat">
                <span className="alpine-sled-stat-label">{pickSledText(SLED_UI_COPY.statGates, locale)}</span>
                <strong className="alpine-sled-stat-value">{summary.gatesPassed}</strong>
              </div>
            </div>

            <div className="alpine-sled-actions">
              <button
                type="button"
                className="alpine-sled-btn alpine-sled-btn-primary"
                onClick={() => handleLaunch(altRouteId)}
              >
                {pickSledText(SLED_UI_COPY.tryOtherRoute, locale)} · {pickSledText(altCopy.name, locale)}
              </button>
              <button
                type="button"
                className="alpine-sled-btn"
                onClick={() => handleLaunch(summary.routeId)}
              >
                {pickSledText(SLED_UI_COPY.rideAgain, locale)}
              </button>
              <button
                type="button"
                className="alpine-sled-btn alpine-sled-btn-ghost"
                onClick={() => {
                  ctx.playSfx("select");
                  ctx.stopRide();
                  onClose();
                }}
              >
                {pickSledText(SLED_UI_COPY.dismountHere, locale)}
              </button>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="alpine-sled-backdrop" role="dialog" aria-modal="true" aria-label={pickSledText(SLED_UI_COPY.title, locale)}>
        <div className="alpine-sled-card">
          <div className="alpine-sled-header">
            <div className="alpine-sled-title-row">
              <WorldIcon name="snow" tone="cerulean" />
              <div>
                <h2 className="alpine-sled-title">{pickSledText(SLED_UI_COPY.title, locale)}</h2>
                <p className="alpine-sled-subtitle">
                  {pickSledText(
                    launchKind === "summit" ? SLED_UI_COPY.subtitleSummit : SLED_UI_COPY.subtitleShelter,
                    locale,
                  )}
                </p>
              </div>
            </div>
            <button
              type="button"
              className="alpine-sled-close"
              aria-label={pickSledText(SLED_UI_COPY.closeButton, locale)}
              onClick={onClose}
            >
              <WorldIcon name="close" />
            </button>
          </div>

          <div className="alpine-sled-routes" role="radiogroup" aria-label={pickSledText(SLED_UI_COPY.title, locale)}>
            {availableRoutes.map((route) => {
              const copy = SLED_ROUTE_COPY[route.id];
              const selected = selectedRouteId === route.id;
              const bestDs = ctx.storage.getRecord(route.bestRecordKey);
              return (
                <button
                  key={route.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className={`alpine-sled-route${selected ? " is-selected" : ""}`}
                  onClick={() => {
                    ctx.playSfx("select");
                    setSelectedRouteId(route.id);
                  }}
                >
                  <div className="alpine-sled-route-top">
                    <span className="alpine-sled-route-name">{pickSledText(copy.name, locale)}</span>
                    <span className="alpine-sled-route-dist">{pickSledText(copy.distanceLabel, locale)}</span>
                  </div>
                  <p className="alpine-sled-route-desc">{pickSledText(copy.description, locale)}</p>
                  <div className="alpine-sled-route-meta">
                    <span className={`alpine-sled-route-tag${route.prefersChute ? " is-chute" : ""}`}>
                      {pickSledText(copy.tag, locale)}
                    </span>
                    <span className="alpine-sled-route-best">
                      {bestDs > 0
                        ? `${pickSledText(SLED_UI_COPY.bestTimePrefix, locale)} ${formatRunDuration(bestDs / 10)}`
                        : pickSledText(SLED_UI_COPY.noRecordYet, locale)}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          <p className="alpine-sled-hint">{pickSledText(SLED_UI_COPY.controlsHint, locale)}</p>

          <div className="alpine-sled-actions alpine-sled-actions-row">
            <button
              type="button"
              className="alpine-sled-btn alpine-sled-btn-ghost"
              onClick={onClose}
            >
              {pickSledText(SLED_UI_COPY.closeButton, locale)}
            </button>
            <button
              type="button"
              className="alpine-sled-btn alpine-sled-btn-primary"
              onClick={() => handleLaunch(selectedRouteId)}
            >
              {pickSledText(SLED_UI_COPY.startButton, locale)}
            </button>
          </div>
        </div>
      </div>
    );
  });
}
