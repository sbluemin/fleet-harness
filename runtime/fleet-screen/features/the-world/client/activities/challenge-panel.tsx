import { sailingRule } from "./sailings.js";
import type { ConsoleLocale } from "@fleet-console/i18n";
import { useEffect, useState, useSyncExternalStore } from "react";

import {
  challengePerfectRecordId, challengeRecordId, openChallengeTier, WORLD_CHALLENGE_RARITY, WORLD_CHALLENGE_TIERS,
  type WorldChallengeTier,
} from "../../shared/world-challenge.js";
import { getWorldT } from "../i18n/index.js";
import type { WorldProp } from "../props/contract.js";
import { WORLD_PROPS } from "../props/index.js";
import { WorldIcon } from "../surfaces/world-icons.js";
import { PropArt, PropStage } from "../surfaces/world-prop-art.js";
import { useWorldStore } from "../world-store.js";
import {
  pickActivityText, selectNearbyCompanions, type ActivityLocalizedText, type WorldActivityDefinition,
  type WorldRestingMonggleSnapshot,
} from "./activity-contract.js";
import type { ChallengeFeed, ChallengeRun, ChallengeScreen } from "./use-challenge-run.js";
import "./challenge.css";

interface ChallengeActions {
  readonly locale: ConsoleLocale | undefined;
  readonly activity: WorldActivityDefinition;
  readonly alternate: WorldActivityDefinition["challenge"];
  readonly onAlternate: () => void;
  readonly onStart: (tier: WorldChallengeTier) => void;
  readonly onClose: () => void;
  readonly onWear: (prop: WorldProp) => void;
}

const copy = {
  pick: { ko: "단계 고르기", en: "Choose a tier" },
  perfect: { ko: "완벽", en: "Perfect" },
  rank: { ko: "등수", en: "Place" },
  distance: { ko: "남은 거리", en: "To go" },
  beat: { ko: "박자", en: "Beat" },
  onBeat: { ko: "박자 맞음", en: "On beat" },
  offBeat: { ko: "박자 놓침", en: "Off beat" },
  cleared: { ko: "성공", en: "Cleared" },
  locked: { ko: "앞 단계를 성공하면 열려요", en: "Clear the tier before to unlock" },
  start: { ko: "단계 시작", en: "Start tier" },
  close: { ko: "닫기", en: "Close" },
  quit: { ko: "그만두기", en: "Quit" },
  leave: { ko: "나가기", en: "Leave" },
  again: { ko: "바로 다시", en: "Try again" },
  next: { ko: "단계 도전", en: "Try tier" },
  failed: { ko: "아쉬워요!", en: "So close!" },
  retryHint: { ko: "바로 다시 도전할 수 있어요.", en: "You can try again right away." },
  success: { ko: "단계 성공!", en: "cleared!" },
  flawless: { ko: "단계 완벽 성공!", en: "perfect!" },
  opened: { ko: "단계가 열렸어요", en: "is now open" },
  reward: { ko: "새 소품", en: "New accessory" },
  wear: { ko: "바로 입기", en: "Wear now" },
  saving: { ko: "보관하는 중", en: "Saving" },
  unsaved: { ko: "소품은 다음에 더 월드에 들어올 때 다시 확인해요.", en: "We’ll check for this accessory the next time you visit." },
  bring: { ko: "사령관과 함께하는 놀이예요", en: "Bring a Commodore along" },
  bringHow: {
    ko: "사령관에게 말을 걸고 ‘함께 산책하기’를 골라 데려와 주세요.",
    en: "Talk to a Commodore, choose “Walk together” and lead them here.",
  },
  bringWait: { ko: "동행이 쉬는 채로 곁에 오면 시작할 수 있어요.", en: "Wait until they’re resting beside you." },
} satisfies Record<string, ActivityLocalizedText>;

const tierName = (tier: WorldChallengeTier, locale: ConsoleLocale | undefined) => locale === "en" ? `Tier ${tier}` : `${tier}단계`;

function rewardsOf(activityId: string, tier: WorldChallengeTier) {
  const find = (record: string) => WORLD_PROPS.filter(({ unlock }) =>
    unlock.kind === "record" && unlock.id === record && (unlock.min ?? 1) === tier);
  return { clear: find(challengeRecordId(activityId)), perfect: find(challengePerfectRecordId(activityId)) };
}

export function ChallengePicker({ sailingDay, activity, alternate, onAlternate, locale, onStart, onClose, resting }: ChallengeActions & {
  readonly sailingDay?: number | undefined;
  readonly resting: () => readonly WorldRestingMonggleSnapshot[];
}) {
  const { activityRecords, wardrobe, companionActorIds } = useWorldStore();
  const say = (text: ActivityLocalizedText) => pickActivityText(text, locale);
  const challenge = activity.challenge!;
  const canSwitch = challenge.alternate && (activityRecords[challenge.alternate.record] ?? 0) > 0;
  const cleared = activityRecords[challengeRecordId(activity.id)] ?? 0;
  const perfect = activityRecords[challengePerfectRecordId(activity.id)] ?? 0;
  const open = openChallengeTier(cleared);
  const [tier, setTier] = useState<WorldChallengeTier>(open);
  const need = activity.companions;
  const [beside, setBeside] = useState(() => need ? selectNearbyCompanions(resting(), need).length : 0);
  useEffect(() => {
    if (!need) return;
    const timer = window.setInterval(() => setBeside(selectNearbyCompanions(resting(), need).length), 400);
    return () => window.clearInterval(timer);
  }, [need, resting]);
  const missing = !!need && beside < need.min;
  const t = getWorldT(locale);

  return (
    <section className="the-world-challenge is-picker" role="dialog" aria-label={`${say(challenge.name)} · ${say(copy.pick)}`}
      onPointerDown={e => e.stopPropagation()} onWheel={e => e.stopPropagation()}>
      <header>
        <WorldIcon name={challenge.icon ?? "flag"} size={22} tone="amber" />
        <h2>{say(challenge.name)}</h2>
        {canSwitch && alternate && (
          <button type="button" className="the-world-challenge-switch" onClick={onAlternate}>
            <WorldIcon name={alternate.icon ?? "flag"} size={15} tone="amber" />
            {say(alternate.name)}
          </button>
        )}
        <button type="button" className="the-world-btn is-icon-only" aria-label={say(copy.close)} onClick={onClose}>
          <WorldIcon name="close" size={16} />
        </button>
      </header>
      {sailingDay !== undefined && <p>{say(sailingRule(activity.id, sailingDay))}</p>}
      {need && (
        <div className="the-world-challenge-company" data-ready={!missing} role="status">
          <WorldIcon name="commodore" size={20} tone={missing ? "amber" : "teal"} />
          <div>
            <strong>{say(copy.bring)} <b>{Math.min(beside, need.min)} / {need.min}</b></strong>
            {missing && <span>{say(companionActorIds.length >= need.min ? copy.bringWait : copy.bringHow)}</span>}
          </div>
        </div>
      )}
      <div className="the-world-challenge-tiers" role="radiogroup" aria-label={say(copy.pick)}>
        {WORLD_CHALLENGE_TIERS.map(value => {
          const spec = challenge.tiers[value - 1]!;
          const locked = value > open;
          const rewards = rewardsOf(activity.id, value);
          const art = (prop: WorldProp) => <PropArt key={prop.id} prop={prop} hidden={!wardrobe.owned.includes(prop.id)} />;
          return (
            <button type="button" key={value} role="radio" aria-checked={tier === value} disabled={locked}
              data-rarity={WORLD_CHALLENGE_RARITY[value]} onClick={() => setTier(value)}
              onDoubleClick={() => { if (!missing) onStart(value); }}>
              <strong>
                {tierName(value, locale)}
                <em>{t(`theWorld.collection.${WORLD_CHALLENGE_RARITY[value]}`)}</em>
                {cleared >= value && <i><WorldIcon name="trophy" size={13} tone="amber" />
                  {say(perfect >= value ? copy.perfect : copy.cleared)}</i>}
              </strong>
              <span>{locked ? say(copy.locked) : say(spec.goal)}</span>
              {!locked && spec.perfect && <small><b>{say(copy.perfect)}</b> {say(spec.perfect)}</small>}
              <span className="the-world-challenge-loot">{[...rewards.clear, ...rewards.perfect].map(art)}</span>
            </button>
          );
        })}
      </div>
      {challenge.controls && <p>{say(challenge.controls)}</p>}
      <button type="button" className="the-world-prop-primary" disabled={missing} onClick={() => onStart(tier)}>
        {locale === "en" ? `${say(copy.start)} ${tier}` : `${tier}${say(copy.start)}`}
      </button>
    </section>
  );
}

function clock(seconds: number, fine: boolean) {
  const value = Math.max(0, seconds);
  if (fine && value < 10) return value.toFixed(1);
  const whole = fine ? Math.ceil(value) : Math.floor(value);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

export function ChallengeProgress({ run, feed, activity, locale, onQuit }: {
  readonly run: ChallengeRun;
  readonly feed: ChallengeFeed;
  readonly activity: WorldActivityDefinition;
  readonly locale: ConsoleLocale | undefined;
  readonly onQuit: () => void;
}) {
  const state = useSyncExternalStore(feed.subscribe, () => feed.state, () => feed.state);
  const say = (text: ActivityLocalizedText) => pickActivityText(text, locale);
  const { timeLeft, elapsed, lives, count, rank, distance, beat, perfect } = state;
  const time = timeLeft ?? elapsed;
  return (
    <aside className="the-world-challenge-run" data-rarity={WORLD_CHALLENGE_RARITY[run.tier]} onPointerDown={e => e.stopPropagation()}>
      <div>
        <em>{tierName(run.tier, locale)}</em>
        <span>{say(state.goal ?? activity.challenge!.tiers[run.tier - 1]!.goal)}</span>
        <button type="button" onClick={onQuit}>{say(copy.quit)}</button>
      </div>
      <div className="the-world-challenge-values">
      {rank && <b><small>{say(copy.rank)}</small>{rank.value}<small> / {rank.of}</small></b>}
      {distance !== undefined && <b><small>{say(copy.distance)}</small>{Math.max(0, Math.ceil(distance))}<small> m</small></b>}
      {count && <b>{count.label && <small>{say(count.label)}</small>}{count.value}<small> / {count.max}</small></b>}
      {lives && (
        <span className="the-world-challenge-lives" role="img"
          aria-label={locale === "en" ? `${lives.left} of ${lives.max} tries left` : `남은 기회 ${lives.left} / ${lives.max}`}>
          {Array.from({ length: Math.min(8, lives.max) }, (_, i) => <i key={i} data-left={i < lives.left} />)}
        </span>
      )}
      {beat && <span className="the-world-challenge-beat" data-hit={beat.hit} role="img"
        aria-label={say(beat.hit === undefined ? copy.beat : beat.hit ? copy.onBeat : copy.offBeat)}>
        <i key={beat.count} style={{ animationDuration: `${beat.period}s` }} />
      </span>}
      {time !== undefined && (
        <b className="the-world-challenge-time" data-urgent={timeLeft !== undefined && timeLeft < 10}>
          <WorldIcon name="clock" size={14} />{clock(time, timeLeft !== undefined)}
        </b>
      )}
      {perfect !== undefined && <small className="the-world-challenge-perfect" data-on={perfect !== false}>
        <WorldIcon name={perfect === "done" ? "trophy" : "sparkle"} size={13} />{say(copy.perfect)}
      </small>}
      </div>
    </aside>
  );
}

export function ChallengeResult({ screen, activity, alternate, onAlternate, locale, onStart, onClose, onWear, reducedMotion }: ChallengeActions & {
  readonly screen: Extract<ChallengeScreen, { challenge: "result" }>;
  readonly reducedMotion: boolean;
}) {
  const { wardrobe: { owned }, activityRecords } = useWorldStore();
  const { tier, result, rewards, opened } = screen;
  const say = (text: ActivityLocalizedText) => pickActivityText(text, locale);
  const t = getWorldT(locale);
  const name = tierName(tier, locale);
  const title = !result.success ? say(copy.failed)
    : locale === "en" ? `${name} ${say(result.perfect ? copy.flawless : copy.success)}`
    : `${tier}${say(result.perfect ? copy.flawless : copy.success)}`;
  const next = result.success && tier < 3 ? (tier + 1) as WorldChallengeTier : null;
  const record = activity.challenge?.alternate?.record;
  const revealed = result.revealed && alternate && record && (activityRecords[record] ?? 0) > 0 ? alternate : null;
  const [late, setLate] = useState(false);
  const waiting = rewards.some(prop => !owned.includes(prop.id));
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setTimeout(() => setLate(true), 6000);
    return () => window.clearTimeout(timer);
  }, [waiting]);
  return (
    <section className="the-world-challenge is-result" role="dialog" aria-label={title} data-success={result.success}
      data-rarity={WORLD_CHALLENGE_RARITY[tier]} data-reduced-motion={reducedMotion}
      onPointerDown={e => e.stopPropagation()} onWheel={e => e.stopPropagation()}>
      <span>{say(activity.challenge!.name)}</span>
      <h2>{title}</h2>
      {!result.success && <p>{say(copy.retryHint)}</p>}
      {!!result.stats?.length && (
        <dl>{result.stats.slice(0, 3).map(({ label, value }) => <div key={label.ko}><dt>{say(label)}</dt><dd>{value}</dd></div>)}</dl>
      )}
      {rewards.map((prop, i) => {
        const ready = owned.includes(prop.id);
        return (
          <article key={prop.id} data-rarity={prop.rarity} style={{ animationDelay: `${.35 + i * .45}s` }}>
            <PropStage prop={prop} reducedMotion={reducedMotion} />
            <div>
              <small>{say(copy.reward)} · {t(`theWorld.collection.${prop.rarity}`)}</small>
              <strong>{pickActivityText(prop.name, locale)}</strong>
              <span>{pickActivityText(prop.description, locale)}</span>
            </div>
            <button type="button" className="the-world-prop-primary" disabled={!ready} onClick={() => onWear(prop)}>
              {say(ready ? copy.wear : copy.saving)}
            </button>
          </article>
        );
      })}
      {waiting && late && <p role="status">{say(copy.unsaved)}</p>}
      {opened && next && <p className="the-world-challenge-opened">
        <WorldIcon name="flag" size={15} tone="amber" />
        {locale === "en" ? `${tierName(next, locale)} ${say(copy.opened)}` : `${next}${say(copy.opened)}`}
      </p>}
      {revealed && <p className="the-world-challenge-opened">
        <WorldIcon name={revealed.icon ?? "flag"} size={15} tone="amber" />
        {locale === "en" ? `${say(revealed.name)} ${say(copy.opened)}` : `${say(revealed.name)}가 열렸어요`}
      </p>}
      <footer>
        <button type="button" onClick={onClose}>{say(copy.leave)}</button>
        <button type="button" className={next || revealed ? undefined : "the-world-prop-primary"} onClick={() => onStart(tier)}>
          <WorldIcon name="retry" size={14} />{say(copy.again)}
        </button>
        {revealed && <button type="button" className="the-world-prop-primary" onClick={onAlternate}>
          {locale === "en" ? "Play now" : "바로 도전"}
        </button>}
        {next && <button type="button" className="the-world-prop-primary" onClick={() => onStart(next)}>
          {locale === "en" ? `${say(copy.next)} ${next}` : `${next}${say(copy.next)}`}
        </button>}
      </footer>
    </section>
  );
}
