import { getFleetLead } from "../../../../core/client/src/runtime/fleet.js";
import { worldDay, worldSailings } from "@fleet-console/protocol/features/the-world/shared/world-collection";
import { sailingSky } from "./sailings.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  challengePerfectRecordId, challengeRecordId, challengeRecordOps, type WorldChallengeTier,
} from "../../shared/world-challenge.js";
import type { WorldProp } from "../props/contract.js";
import { WORLD_PROPS } from "../props/index.js";
import { getWorldStoreSnapshot, mutateWorldActivityState } from "../world-store.js";
import type {
  WorldActivityActionContext, WorldActivityDefinition, WorldChallengeAtmosphere, WorldChallengeControls,
  WorldChallengeProgress, WorldChallengeResult,
} from "./activity-contract.js";

/** 틀이 쓰는 오버레이 세션 값. 놀이의 `Overlay`에는 전달되지 않는다. */
export type ChallengeScreen =
  | { readonly challenge: "pick"; readonly sailingDay?: number | undefined }
  | {
      readonly challenge: "result";
      readonly sailingDay?: number | undefined;
      readonly tier: WorldChallengeTier;
      readonly result: WorldChallengeResult;
      readonly rewards: readonly WorldProp[];
      /** 이번 성공으로 다음 단계가 처음 열렸는지. */
      readonly opened: boolean;
    };

export function challengeScreen(payload: unknown): ChallengeScreen | null {
  return payload && typeof payload === "object" && "challenge" in payload ? payload as ChallengeScreen : null;
}

export interface ChallengeRun {
  readonly sailingDay?: number | undefined;
  readonly activityId: string;
  readonly tier: WorldChallengeTier;
}

/** 진행 값은 이 표시만 다시 그린다. 매 프레임 부르는 값이 더 월드 화면 전체를 다시 그리지 않게 한다. */
export class ChallengeFeed {
  state: WorldChallengeProgress = {};
  private key = "";
  private listener: (() => void) | null = null;

  push(next: WorldChallengeProgress) {
    const { goal, timeLeft, elapsed, lives, count, rank, distance, beat, perfect } = next;
    const tick = timeLeft === undefined ? undefined : timeLeft < 10 ? Math.ceil(timeLeft * 10) : Math.ceil(timeLeft);
    const key = [goal?.ko, tick, elapsed === undefined ? undefined : Math.floor(elapsed), lives?.left, lives?.max,
      count?.value, count?.max, count?.label?.ko, rank?.value, rank?.of,
      distance === undefined ? undefined : Math.ceil(distance), beat?.count, beat?.hit, perfect].join("|");
    if (key === this.key) return;
    this.key = key;
    this.state = next;
    this.listener?.();
  }

  readonly subscribe = (listener: () => void) => {
    this.listener = listener;
    return () => { if (this.listener === listener) this.listener = null; };
  };
}

function newRewards(activityId: string, tier: WorldChallengeTier, perfect: boolean, cleared: number, best: number) {
  const plain = challengeRecordId(activityId);
  const flawless = challengePerfectRecordId(activityId);
  const { owned } = getWorldStoreSnapshot().wardrobe;
  return WORLD_PROPS.filter(({ id, unlock }) => {
    if (unlock.kind !== "record" || owned.includes(id)) return false;
    const min = unlock.min ?? 1;
    return (unlock.id === plain && min > cleared && min <= tier)
      || (perfect && unlock.id === flawless && min > best && min <= tier);
  });
}

export function useChallengeRun({ activity, context, show, rideId, open }: {
  activity: (id: string) => WorldActivityDefinition | undefined;
  context: (activityId: string) => WorldActivityActionContext;
  show: (activityId: string, screen: ChallengeScreen | null) => void;
  rideId: string | null;
  open: boolean;
}) {
  const [run, setRun] = useState<ChallengeRun | null>(null);
  const feed = useMemo(() => new ChallengeFeed(), []);
  // 엔진 콜백은 렌더링 사이에 여러 번 불릴 수 있어 진행 상태를 즉시 읽는다.
  const live = useRef<ChallengeRun | null>(null);
  const rode = useRef(false);
  // 결과 화면이 떠 있는 동안 놀이는 아직 치워지지 않았다.
  const finished = useRef<string | null>(null);
  const latest = useRef({ activity, context, show });
  latest.current = { activity, context, show };

  const end = useCallback((stop: boolean) => {
    const prev = live.current;
    if (!prev) return;
    live.current = null;
    setRun(null);
    if (stop) latest.current.activity(prev.activityId)?.challenge?.stop?.();
  }, []);

  const start = useCallback((activityId: string, tier: WorldChallengeTier, sailingDay?: number) => {
    const challenge = latest.current.activity(activityId)?.challenge;
    if (!challenge) return;
    end(true);
    finished.current = null;
    latest.current.show(activityId, null);
    rode.current = false;
    live.current = { activityId, tier, sailingDay: sailingDay === worldDay() ? sailingDay : undefined };
    feed.push({});
    setRun(live.current);
    if (challenge.start(tier, latest.current.context(activityId)) === false) end(false);
  }, [end, feed]);

  /** 결과나 진행을 두고 나간다. */
  const leave = useCallback((activityId: string) => {
    end(false);
    finished.current = null;
    const { context: at, activity: find } = latest.current;
    at(activityId).stopRide();
    find(activityId)?.challenge?.stop?.();
  }, [end]);

  const controls = useCallback((activityId: string): WorldChallengeControls => ({
    get tier() {
      return live.current?.activityId === activityId ? live.current.tier : null;
    },
    get headwind() {
      const now = live.current;
      return now?.activityId === activityId && now.sailingDay !== undefined && worldSailings(now.sailingDay)[0] === activityId;
    },
    open(sailingDay) {
      if (live.current?.activityId !== activityId) latest.current.show(activityId, { challenge: "pick", sailingDay });
    },
    progress(state) {
      if (live.current?.activityId === activityId) feed.push(state);
    },
    finish(result) {
      const now = live.current;
      if (now?.activityId !== activityId) return;
      const { tier, sailingDay } = now;
      const server = getFleetLead();
      const { activityRecords, collection } = getWorldStoreSnapshot(server);
      const cleared = activityRecords[challengeRecordId(activityId)] ?? 0;
      const perfect = result.success && result.perfect === true;
      const rewards = result.success
        ? newRewards(activityId, tier, perfect, cleared, activityRecords[challengePerfectRecordId(activityId)] ?? 0) : [];
      end(false);
      finished.current = activityId;
      if (result.success) {
        void mutateWorldActivityState({ recordOps: challengeRecordOps(activityId, tier, perfect) }, server);
        const before = collection?.sailings;
        if (server && sailingDay !== undefined && !(before?.day === sailingDay && before.cleared.includes(activityId))) {
          const ctx = latest.current.context(activityId);
          // 두 요청은 같은 콘솔의 쓰기 큐에 차례로 넣는다. 전환 후 다른 월드에 알림을 띄우지 않는다.
          void mutateWorldActivityState({ collection: { kind: "sailing", day: sailingDay, id: activityId } }, server).then(response => {
            if (server !== getFleetLead()) return;
            const progress = getWorldStoreSnapshot(server).collection?.sailings;
            if (!response.applied) {
              if (progress?.day !== sailingDay || !progress.cleared.includes(activityId)) {
                ctx.pushToast({ ko: "오늘의 출항 기록을 저장하지 못했어요.", en: "Could not save today's sailing." });
              }
            } else if (progress?.cleared.length === 3) {
              ctx.pushToast({ ko: "오늘의 출항 완료! 보급 상자를 받았어요.", en: "All three sailings complete! You earned a supply box." });
            }
          });
        }
      }
      latest.current.show(activityId, {
        challenge: "result", tier, sailingDay, result: { ...result, perfect }, rewards, opened: result.success && tier < 3 && cleared < tier,
      });
    },
    cancel() {
      if (live.current?.activityId === activityId) end(false);
    },
  }), [end, feed]);

  useEffect(() => {
    if (!run) return;
    if (rideId !== null) {
      rode.current = true;
      return;
    }
    if (!rode.current) return;
    // 도착과 동시에 내리는 놀이가 결과를 먼저 알릴 틈을 준다.
    const timer = window.setTimeout(() => { if (live.current === run) end(true); }, 0);
    return () => window.clearTimeout(timer);
  }, [run, rideId, end]);

  useEffect(() => {
    if (open) return;
    end(true);
    const id = finished.current;
    finished.current = null;
    if (id) latest.current.activity(id)?.challenge?.stop?.();
  }, [open, end]);

  const atmosphere: WorldChallengeAtmosphere | undefined = run
    ? activity(run.activityId)?.challenge?.tiers[run.tier - 1]?.atmosphere : undefined;
  return { run, feed, start, leave, controls,
    atmosphere: run?.sailingDay !== undefined ? sailingSky(run.activityId, run.sailingDay) ?? atmosphere : atmosphere };
}
