import type { ConsoleLocale } from "@fleet-console/i18n";
import { memo, type ReactNode } from "react";

import type { WorldTimeMode, WorldWeatherMode } from "../../shared/world-types.js";
import { WorldIcon } from "../surfaces/world-icons.js";
import {
  CAMPFIRE_SEAT_ID,
  pickActivityText,
  type ActivityLocalizedText,
  type WorldActivityActionContext,
  type WorldActivityDefinition,
  type WorldActivityOverlaySession,
  type WorldRestingMonggleSnapshot,
  type WorldSeatSpec,
} from "./activity-contract.js";
import type { ResolvedActivitySeatAction } from "./activity-registry.js";
import { ChallengePicker, ChallengeProgress, ChallengeResult } from "./challenge-panel.js";
import { challengeScreen, type useChallengeRun } from "./use-challenge-run.js";
import type { WorldProp } from "../props/contract.js";

/**
 * 「더 월드」 활동 공용 UI 호스트.
 *
 * - 활성 활동의 오버레이(`Overlay`), 임의 자리 착석 배너 + 착석 중 추가 동작 버튼(7·8·6·16),
 *   탈것 탑승 중 이동 입력 비차단 배너를 `world-stage.tsx` 한 곳에서 렌더링한다.
 */

export interface WorldActivityChallengeProps {
  readonly state: ReturnType<typeof useChallengeRun>;
  readonly activity: (id: string) => WorldActivityDefinition | undefined;
  readonly resting: () => readonly WorldRestingMonggleSnapshot[];
  readonly reducedMotion: boolean;
  readonly onWear: (prop: WorldProp) => void;
}

export interface WorldActivityHostProps {
  readonly challenge?: WorldActivityChallengeProps | undefined;
  readonly locale: ConsoleLocale | undefined;
  readonly suppressed: boolean;
  readonly weatherMode?: WorldWeatherMode | undefined;
  readonly timeMode?: WorldTimeMode | undefined;
  readonly activeSession: WorldActivityOverlaySession | null;
  readonly activeActivity: WorldActivityDefinition | null;
  readonly actionCtx: WorldActivityActionContext | null;
  readonly activeSeat: WorldSeatSpec | null;
  readonly seatActions: readonly ResolvedActivitySeatAction[];
  readonly activeRideId: string | null;
  readonly rideBannerText: ActivityLocalizedText | null;
  readonly campfireBanner?: ReactNode;
  readonly focusTimer?: ReactNode;
  readonly onStandUpSeat: () => void;
  readonly onStopRide: () => void;
  readonly onCloseOverlay: () => void;
  readonly onTriggerSeatAction: (entry: ResolvedActivitySeatAction) => void;
}

const DEFAULT_SEAT_BANNER: ActivityLocalizedText = {
  ko: "쉬는 중 · 일어날 땐 WASD · E · Esc",
  en: "Resting · WASD · E · Esc to stand",
};

const DEFAULT_RIDE_BANNER: ActivityLocalizedText = {
  ko: "탑승 중 · 내릴 땐 E · Esc",
  en: "Riding · E · Esc to dismount",
};

export const WorldActivityHost = memo(function WorldActivityHost({
  challenge,
  locale,
  suppressed,
  weatherMode = "clear",
  timeMode = "day",
  activeSession,
  activeActivity,
  actionCtx,
  activeSeat,
  seatActions,
  activeRideId,
  rideBannerText,
  campfireBanner,
  focusTimer,
  onStandUpSeat,
  onStopRide,
  onCloseOverlay,
  onTriggerSeatAction,
}: WorldActivityHostProps) {
  const screen = challenge && activeActivity?.challenge ? challengeScreen(activeSession?.payload) : null;
  const alternate = activeActivity?.challenge?.alternate;
  const other = alternate ? challenge?.activity(alternate.id)?.challenge : undefined;
  const running = challenge?.state.run ? challenge.activity(challenge.state.run.activityId) : undefined;
  const Overlay = activeSession && !screen && activeActivity?.Overlay ? activeActivity.Overlay : null;
  const isSeatedDock = activeSeat !== null;
  const showNonCampfireSeatBanner =
    !suppressed && activeSeat !== null && activeSeat.id !== CAMPFIRE_SEAT_ID;
  const seatBannerText = activeSeat
    ? (activeSeat.getBannerLabel?.({ weatherMode, timeMode }) ?? activeSeat.bannerLabel ?? DEFAULT_SEAT_BANNER)
    : DEFAULT_SEAT_BANNER;
  const showSeatExtraActions =
    !suppressed && activeSession === null && activeSeat !== null && seatActions.length > 0;
  const showRideBanner = !suppressed && activeRideId !== null;

  return (
    <>
      {challenge && screen && activeActivity && !suppressed ? (screen.challenge === "pick"
        ? <ChallengePicker sailingDay={screen.sailingDay} key={activeActivity.id} activity={activeActivity} locale={locale} resting={challenge.resting}
            alternate={other} onAlternate={() => alternate && challenge.state.controls(alternate.id).open()}
            onStart={tier => challenge.state.start(activeActivity.id, tier, screen.sailingDay)} onClose={onCloseOverlay} onWear={challenge.onWear} />
        : <ChallengeResult activity={activeActivity} screen={screen} locale={locale} reducedMotion={challenge.reducedMotion}
            alternate={other} onAlternate={() => alternate && challenge.state.start(alternate.id, 1)}
            onStart={tier => challenge.state.start(activeActivity.id, tier, screen.sailingDay)} onClose={onCloseOverlay} onWear={challenge.onWear} />
      ) : null}
      {challenge?.state.run && running?.challenge && !suppressed ? (
        <ChallengeProgress run={challenge.state.run} feed={challenge.state.feed} activity={running} locale={locale}
          onQuit={() => challenge.state.leave(running.id)} />
      ) : null}

      {Overlay && activeSession && actionCtx ? (
        <Overlay session={activeSession} ctx={actionCtx} onClose={onCloseOverlay} />
      ) : null}

      <div className={isSeatedDock ? "the-world-seat-dock" : "the-world-seat-dock-passthrough"}>
        {!suppressed ? campfireBanner : null}

        {showNonCampfireSeatBanner && activeSeat ? (
          <button
            type="button"
            className="the-world-campfire-banner"
            data-activity-seat-banner={activeSeat.id}
            aria-label={pickActivityText(seatBannerText, locale)}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={onStandUpSeat}
          >
            <WorldIcon name="sparkle" size={14} tone="teal" />
            <span>{pickActivityText(seatBannerText, locale)}</span>
            <kbd className="the-world-keycap">Esc</kbd>
          </button>
        ) : null}

        {focusTimer}

        {showSeatExtraActions ? (
          <div
            className="the-world-activity-seat-actions"
            role="toolbar"
            onPointerDown={(e) => e.stopPropagation()}
          >
            {seatActions.map((entry) => (
              <button
                key={entry.key}
                type="button"
                className="the-world-field-review-chip is-review"
                data-activity-seat-action={entry.key}
                onClick={() => onTriggerSeatAction(entry)}
              >
                <WorldIcon
                  name={entry.action.icon ?? "sparkle"}
                  size={12}
                  tone={entry.action.tone ?? "amber"}
                />
                <span className="the-world-field-review-chip-label">
                  {pickActivityText(entry.action.label, locale)}
                </span>
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {showRideBanner ? (
        <button
          type="button"
          className="the-world-campfire-banner"
          data-activity-ride-banner={activeRideId}
          aria-label={pickActivityText(rideBannerText ?? DEFAULT_RIDE_BANNER, locale)}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={onStopRide}
        >
          <WorldIcon name="sparkle" size={14} tone="amber" />
          <span>{pickActivityText(rideBannerText ?? DEFAULT_RIDE_BANNER, locale)}</span>
          <kbd className="the-world-keycap">Esc</kbd>
        </button>
      ) : null}
    </>
  );
});
