import type { ConsoleLocale } from "@fleet-console/i18n";
import { memo, type ReactNode } from "react";

import { PlayCard, PlayRideBar } from "../surfaces/acts/play-card.js";
import { KitButton } from "../surfaces/kit/world-kit.js";
import {
  CAMPFIRE_SEAT_ID,
  pickActivityText,
  type ActivityLocalizedText,
  type WorldActivityActionContext,
  type WorldActivityDefinition,
  type WorldActivityOverlaySession,
  type WorldActivitySeatView,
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
 * - 활성 활동의 오버레이(`Overlay`), 쉬는 자리의 카드, 모닥불 옆의 할 일, 탈것의 조작 안내를
 *   `world-stage.tsx` 한 곳에서 렌더링한다. 카드는 한 번에 하나만 보인다.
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
  readonly activeSession: WorldActivityOverlaySession | null;
  readonly activeActivity: WorldActivityDefinition | null;
  readonly actionCtx: WorldActivityActionContext | null;
  readonly activeSeat: WorldSeatSpec | null;
  readonly seatView?: WorldActivitySeatView | null | undefined;
  readonly seatActions: readonly ResolvedActivitySeatAction[];
  readonly activeRideId: string | null;
  readonly rideBannerText: ActivityLocalizedText | null;
  readonly campfireBanner?: ReactNode;
  readonly focusTimer?: ReactNode;
  readonly onStandUpSeat: () => void;
  readonly onStopRide: () => void;
  readonly onCloseOverlay: () => void;
  readonly onTriggerSeatAction: (entry: ResolvedActivitySeatAction) => void;
  readonly onPhoto?: (() => void) | undefined;
}

const DEFAULT_SEAT_NAME: ActivityLocalizedText = { ko: "쉬는 중", en: "Resting" };

const DEFAULT_RIDE_BANNER: ActivityLocalizedText = {
  ko: "탑승 중",
  en: "Riding",
};

export const WorldActivityHost = memo(function WorldActivityHost({
  challenge,
  locale,
  suppressed,
  activeSession,
  activeActivity,
  actionCtx,
  activeSeat,
  seatView,
  seatActions,
  activeRideId,
  rideBannerText,
  campfireBanner,
  focusTimer,
  onStandUpSeat,
  onStopRide,
  onCloseOverlay,
  onTriggerSeatAction,
  onPhoto,
}: WorldActivityHostProps) {
  const screen = challenge && activeActivity?.challenge ? challengeScreen(activeSession?.payload) : null;
  const alternate = activeActivity?.challenge?.alternate;
  const other = alternate ? challenge?.activity(alternate.id)?.challenge : undefined;
  const running = challenge?.state.run ? challenge.activity(challenge.state.run.activityId) : undefined;
  const Overlay = activeSession && !screen && activeActivity?.Overlay ? activeActivity.Overlay : null;
  const resting = !suppressed && activeSession === null && activeSeat !== null;
  const seatCard = resting && activeSeat.id !== CAMPFIRE_SEAT_ID;
  // 도전 중에는 위쪽 막대 하나만 남긴다. 조작은 고를 때 이미 보여 줬다.
  const showRide = !suppressed && activeRideId !== null && !challenge?.state.run && !screen;
  const primary = seatCard ? seatActions.find((entry) => entry.action.primary) : undefined;
  const say = (text: ActivityLocalizedText) => pickActivityText(text, locale);
  const seatButton = (entry: ResolvedActivitySeatAction, size: "sm" | "md" | "lg", tone: "soft" | "pri" | "plain") => (
    <KitButton key={entry.key} size={size} tone={tone} icon={entry.action.icon ?? "sparkle"} data-activity-seat-action={entry.key}
      onClick={() => onTriggerSeatAction(entry)}>{say(entry.action.label)}</KitButton>
  );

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

      {seatCard ? (
        <PlayCard locale={locale} icon={activeSeat.kind === "onsen" ? "rain" : "compass"}
          name={say(seatView?.name ?? activeSeat.bannerLabel ?? DEFAULT_SEAT_NAME)} line={seatView ? say(seatView.line) : null} onClose={onStandUpSeat}
          leave={<KitButton keyHint="E" data-activity-seat-banner={activeSeat.id} onClick={onStandUpSeat}>{locale === "en" ? "Stand up" : "일어나기"}</KitButton>}
          action={primary ? seatButton(primary, "lg", "pri") : null}>
          <div className="twk-acts-wrap" role="toolbar" aria-label={locale === "en" ? "While you rest" : "쉬면서 할 일"}>
            {seatActions.filter((entry) => entry !== primary).map((entry) => seatButton(entry, "sm", "soft"))}
            {onPhoto && activeSeat.kind === "scenic" ? <KitButton size="sm" tone="soft" icon="camera" onClick={onPhoto}>{locale === "en" ? "Photo" : "사진"}</KitButton> : null}
          </div>
          {seatView?.body}
        </PlayCard>
      ) : null}

      <div className={activeSeat !== null ? "the-world-seat-dock" : "the-world-seat-dock-passthrough"}>
        {!suppressed ? campfireBanner : null}
        {focusTimer}
        {resting && !seatCard && seatActions.length > 0 ? (
          <div className="twk twk-bar twk-acts-seat" role="toolbar" onPointerDown={(e) => e.stopPropagation()}>
            {seatActions.map((entry) => seatButton(entry, "md", "plain"))}
          </div>
        ) : null}
      </div>

      {showRide ? (
        <PlayRideBar key={activeRideId} locale={locale} rideId={activeRideId} text={say(rideBannerText ?? DEFAULT_RIDE_BANNER)} onStop={onStopRide} />
      ) : null}
    </>
  );
});
