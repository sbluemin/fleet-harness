import { AdmiralAvatar } from "../../../admiral/client/admiral-avatar.js";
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
import { PlayCard, PlayKeys } from "../surfaces/acts/play-card.js";
import { KitButton } from "../surfaces/kit/world-kit.js";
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
  timeLeft: { ko: "남은 시간", en: "Time left" },
  elapsed: { ko: "시간", en: "Time" },
  distance: { ko: "남은 거리", en: "To go" },
  beat: { ko: "박자", en: "Beat" },
  onBeat: { ko: "박자 맞음", en: "On beat" },
  offBeat: { ko: "박자 놓침", en: "Off beat" },
  cleared: { ko: "해냈어요", en: "Cleared" },
  flawlessDone: { ko: "완벽하게 해냈어요", en: "Cleared perfectly" },
  locked: { ko: "앞 단계를 성공하면 열려요", en: "Clear the tier before to unlock" },
  start: { ko: "단계 시작", en: "Start tier" },
  quit: { ko: "그만두기", en: "Quit" },
  leave: { ko: "나가기", en: "Leave" },
  again: { ko: "다시 하기", en: "Try again" },
  next: { ko: "단계 도전", en: "Try tier" },
  failed: { ko: "아쉬워요!", en: "So close!" },
  retryHint: { ko: "바로 다시 도전할 수 있어요.", en: "You can try again right away." },
  success: { ko: "단계 성공!", en: "cleared!" },
  flawless: { ko: "단계 완벽 성공!", en: "perfect!" },
  opened: { ko: "단계가 열렸어요", en: "is now open" },
  reward: { ko: "새 소품", en: "New accessory" },
  wear: { ko: "입어 보기", en: "Try it on" },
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
    <PlayCard locale={locale} icon={challenge.icon ?? "flag"} name={say(challenge.name)} label={`${say(challenge.name)} · ${say(copy.pick)}`}
      line={sailingDay === undefined ? null : say(sailingRule(activity.id, sailingDay))} onClose={onClose}
      tools={canSwitch && alternate ? (
        <KitButton size="sm" tone="soft" icon={alternate.icon ?? "flag"} onClick={onAlternate}>{say(alternate.name)}</KitButton>
      ) : null}
      action={(
        <KitButton size="lg" tone="pri" disabled={missing} onClick={() => onStart(tier)}>
          {locale === "en" ? `${say(copy.start)} ${tier}` : `${tier}${say(copy.start)}`}
        </KitButton>
      )}>
      {need && (
        <div className="twk-acts-with" data-ready={!missing} role="status">
          <WorldIcon name="commodore" size={18} />
          <div>
            <b>{say(copy.bring)} {Math.min(beside, need.min)}/{need.min}</b>
            {missing && <p className="twk-sub">{say(companionActorIds.length >= need.min ? copy.bringWait : copy.bringHow)}</p>}
          </div>
        </div>
      )}
      <div role="radiogroup" aria-label={say(copy.pick)}>
        {WORLD_CHALLENGE_TIERS.map(value => {
          const spec = challenge.tiers[value - 1]!;
          const locked = value > open;
          const done = cleared >= value;
          const rewards = rewardsOf(activity.id, value);
          const art = (prop: WorldProp) => <PropArt key={prop.id} prop={prop} hidden={!wardrobe.owned.includes(prop.id)} />;
          return (
            <button type="button" key={value} role="radio" aria-checked={tier === value} disabled={locked} className="twk-acts-tier"
              data-rarity={WORLD_CHALLENGE_RARITY[value]} onClick={() => setTier(value)}
              onDoubleClick={() => { if (!missing) onStart(value); }}>
              <span className={`twk-acts-no${done ? " is-clear" : ""}`} role="img" aria-label={done ? `${tierName(value, locale)}, ${say(copy.cleared)}` : tierName(value, locale)}>{value}</span>
              <span>
                {locked ? say(copy.locked) : say(spec.goal)}
                {locked ? null : spec.perfect && perfect < value
                  ? <small>{say(copy.perfect)}: {say(spec.perfect)}</small>
                  : done ? <small>{say(spec.perfect ? copy.flawlessDone : copy.cleared)}</small> : null}
              </span>
              <span className="twk-acts-loot" title={t(`theWorld.collection.${WORLD_CHALLENGE_RARITY[value]}`)}>{[...rewards.clear, ...rewards.perfect].map(art)}</span>
            </button>
          );
        })}
      </div>
      {challenge.controls && <PlayKeys text={say(challenge.controls)} />}
    </PlayCard>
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
    <aside className="twk twk-acts-run" aria-label={`${say(activity.challenge!.name)}, ${tierName(run.tier, locale)}`} onPointerDown={e => e.stopPropagation()}>
      <div className="twk-bar twk-in">
        <span className="twk-acts-goal">
          <span className="twk-acts-no" role="img" aria-label={tierName(run.tier, locale)}>{run.tier}</span>
          <span>{say(state.goal ?? activity.challenge!.tiers[run.tier - 1]!.goal)}</span>
        </span>
        <div className="twk-acts-values">
          {rank && <Value name={say(copy.rank)} of={`/ ${rank.of}`}>{rank.value}</Value>}
          {distance !== undefined && <Value name={say(copy.distance)} of="m">{Math.max(0, Math.ceil(distance))}</Value>}
          {count && <Value name={count.label && say(count.label)} of={`/ ${count.max}`}>{count.value}</Value>}
          {beat && <span className="twk-acts-beat" data-hit={beat.hit} role="img"
            aria-label={say(beat.hit === undefined ? copy.beat : beat.hit ? copy.onBeat : copy.offBeat)}>
            <i key={beat.count} style={{ animationDuration: `${beat.period}s` }} />
          </span>}
          {time !== undefined && (
            <span className="twk-acts-value is-time" data-urgent={timeLeft !== undefined && timeLeft < 10}>
              {say(timeLeft === undefined ? copy.elapsed : copy.timeLeft)} <b>{clock(time, timeLeft !== undefined)}</b>
            </span>
          )}
          {lives && (
            <span className="twk-pips" role="img"
              aria-label={locale === "en" ? `${lives.left} of ${lives.max} tries left` : `남은 기회 ${lives.left} / ${lives.max}`}>
              {Array.from({ length: Math.min(8, lives.max) }, (_, i) => <i key={i} className={i < lives.left ? "is-full" : undefined} />)}
            </span>
          )}
          {perfect !== undefined && <span className="twk-acts-perfect" data-on={perfect !== false}>
            <WorldIcon name={perfect === "done" ? "trophy" : "sparkle"} size={14} />{say(copy.perfect)}
          </span>}
        </div>
        <KitButton keyHint="Esc" onClick={onQuit}>{say(copy.quit)}</KitButton>
      </div>
    </aside>
  );
}

function Value({ name, of, children }: { readonly name?: string | undefined; readonly of: string; readonly children: number }) {
  return <span className="twk-acts-value">{name}<b>{children}</b>{of}</span>;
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
  const again = !next && !revealed;
  return (
    <section className="twk twk-win twk-in twk-acts-result" role="dialog" aria-label={title} data-success={result.success}
      data-rarity={WORLD_CHALLENGE_RARITY[tier]} data-reduced-motion={reducedMotion}
      onPointerDown={e => e.stopPropagation()} onWheel={e => e.stopPropagation()}>
      <AdmiralAvatar state={result.success ? "complete" : "idle"} size={84} decorative />
      <h2>{title}</h2>
      <p className="twk-sub">{say(activity.challenge!.name)}{result.success ? null : `. ${say(copy.retryHint)}`}</p>
      {!!result.stats?.length && (
        <dl className="twk-acts-stats">{result.stats.slice(0, 3).map(({ label, value }) => <div key={label.ko}><dt>{say(label)}</dt><dd>{value}</dd></div>)}</dl>
      )}
      {rewards.length > 0 && <div className="twk-acts-prizes">
        {rewards.map((prop, i) => {
          const ready = owned.includes(prop.id);
          return (
            <article key={prop.id} className="twk-row twk-acts-prize" data-rarity={prop.rarity} style={{ animationDelay: `${.35 + i * .45}s` }}
              title={pickActivityText(prop.description, locale)}>
              <PropStage prop={prop} reducedMotion={reducedMotion} />
              <span className="twk-main">
                <small>{say(copy.reward)}, {t(`theWorld.collection.${prop.rarity}`)}</small>
                <strong>{pickActivityText(prop.name, locale)}</strong>
              </span>
              <KitButton size="sm" tone="soft" disabled={!ready} onClick={() => onWear(prop)}>{say(ready ? copy.wear : copy.saving)}</KitButton>
            </article>
          );
        })}
      </div>}
      {waiting && late && <p className="twk-sub" role="status">{say(copy.unsaved)}</p>}
      {opened && next && <p className="twk-acts-opened">
        <WorldIcon name="flag" size={16} />
        {locale === "en" ? `${tierName(next, locale)} ${say(copy.opened)}` : `${next}${say(copy.opened)}`}
      </p>}
      {revealed && <p className="twk-acts-opened">
        <WorldIcon name={revealed.icon ?? "flag"} size={16} />
        {locale === "en" ? `${say(revealed.name)} ${say(copy.opened)}` : `${say(revealed.name)}가 열렸어요`}
      </p>}
      <footer className="twk-acts-foot">
        <KitButton size="lg" onClick={onClose}>{say(copy.leave)}</KitButton>
        <KitButton size="lg" icon="retry" tone={again ? "pri" : "soft"} onClick={() => onStart(tier)}>{say(copy.again)}</KitButton>
        {revealed && <KitButton size="lg" tone={next ? "soft" : "pri"} onClick={onAlternate}>{locale === "en" ? "Play now" : "바로 도전"}</KitButton>}
        {next && <KitButton size="lg" tone="pri" onClick={() => onStart(next)}>
          {locale === "en" ? `${say(copy.next)} ${next}` : `${next}${say(copy.next)}`}
        </KitButton>}
      </footer>
    </section>
  );
}
