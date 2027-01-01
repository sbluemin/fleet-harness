import type { WorldActivityEngineContext, WorldActivityEngineStage, WorldMonggleLease, WorldMonggleSeatPose } from "../activity-contract.js";
import { fairModels } from "./fair.js";

export const relayId = "village-relay";
export type RaceView = {
  names: string[][];
  progress: number[];
  pulse: number;
  tally: number;
  winner: number | null;
  direct: boolean;
  ready: boolean;
  legCount: number;
};

export type RacePanel = (view: RaceView) => void;
const START = -25;
const LENGTH = 17;
const beat = .66;
const x = (team: number) => team === 0 ? 333.75 : 336.25;
const legZ = (leg: number, fraction: number) => START - (leg % 2 ? 1 - fraction : fraction) * LENGTH;

export function relayStage(ctx: WorldActivityEngineContext): WorldActivityEngineStage {
  const props = fairModels();
  const runners = new Map<number, { lease: WorldMonggleLease; name: string }>();
  const crowd: WorldMonggleLease[] = [];
  let sprinting = false;
  let notify: RacePanel | undefined;
  let userSlot = -1;
  let legCount = 0;
  let started = false;
  let clock = 0;
  let boost = 0;
  let lastBeat = -1;
  let tally = 0;
  let nextUpdate = 0;
  let finished: number | null = null;
  const distance = [0, 0];

  function runnerPosition(team: number, slot: number): WorldMonggleSeatPose {
    const progress = distance[team]!;
    const isRunning = Math.floor(progress) === slot && started && finished === null;
    const done = slot < Math.floor(progress);
    const side = team === 0 ? -1 : 1;
    const px = x(team) + (isRunning ? 0 : side * (2.6 + slot * 1.38));
    const pz = legZ(slot, isRunning ? progress - slot : done ? .94 : .06);
    const y = ctx.getGroundHeight(px, pz);
    return {
      x: px, z: pz, y: y + (isRunning && !ctx.isReducedMotion() ? Math.abs(Math.sin(clock * 13)) * .14 : 0),
      yaw: isRunning ? slot % 2 ? 0 : Math.PI : -side * Math.PI / 2,
      pose: isRunning ? "walk" : done ? "cheer" : "idle",
    };
  }

  function release() {
    if (ctx.getActiveRideId() === relayId) ctx.stopRide();
    ctx.releaseAllBorrowedMonggles();
    runners.clear();
    crowd.length = 0;
    sprinting = false;
    userSlot = -1;
    started = false;
    ctx.setCameraOverride(null);
    props.root.visible = false;
    notify = undefined;
  }

  const available = () => ctx.getRestingMonggles({
    roles: ["commodore"], includeCompanions: false, includeLeased: false,
  });

  function recruit() {
    // 자리가 비면 응원석의 선수가 바로 이어받는다. 일이 생긴 배우는 틀이 먼저 회수한다.
    if (crowd.length) {
      for (const guest of crowd) guest.release();
      crowd.length = 0;
    }
    const resting = available();
    let index = 0;
    for (let id = 0; id < legCount * 2; id++) {
      if (id === userSlot || runners.get(id)?.lease.active) continue;
      runners.delete(id);
      while (index < resting.length) {
        const candidate = resting[index++]!;
        const lease = ctx.borrowMonggle(candidate.id);
        if (!lease) continue;
        const slot = Math.floor(id / 2);
        const team = id % 2;
        const home = { x: candidate.x, z: candidate.z };
        if (!lease.attach(() => runnerPosition(team, slot), { exit: () => home })) { lease.release(); continue; }
        lease.setLabelHidden(true);
        runners.set(id, { lease, name: candidate.name });
        break;
      }
    }
  }

  function inviteCrowd() {
    for (const candidate of available().slice(0, 6)) {
      const lease = ctx.borrowMonggle(candidate.id);
      if (!lease) continue;
      const home = { x: candidate.x, z: candidate.z };
      const sx = 330.3;
      const sz = -29.5 - crowd.length * 1.6;
      const pose = { x: sx, z: sz, y: ctx.getGroundHeight(sx, sz), yaw: Math.PI / 2, pose: "cheer" as const };
      if (!lease.attach(() => pose, { exit: () => home })) { lease.release(); continue; }
      lease.setLabelHidden(true);
      crowd.push(lease);
    }
  }

  function publish() {
    notify?.({
      direct: userSlot >= 0, tally, winner: finished, legCount,
      ready: legCount >= 2 && runners.size + Number(userSlot >= 0) === legCount * 2,
      pulse: Math.abs(clock / beat - Math.round(clock / beat)) * 2,
      names: [0, 1].map(team => Array.from({ length: legCount }, (_, leg) => {
        const id = leg * 2 + team;
        return id === userSlot ? ctx.getLocale() === "en" ? "You" : "나" : runners.get(id)?.name ?? "…";
      })),
      progress: [...distance],
    });
  }

  function prepare(panel: RacePanel) {
    release();
    notify = panel;
    ctx.village?.ring();
    ctx.playSfx("drum");
    legCount = Math.min(4, Math.floor(available().length / 2));
    distance[0] = distance[1] = clock = tally = nextUpdate = boost = 0;
    lastBeat = -1;
    finished = null;
    if (legCount >= 2) {
      recruit();
      inviteCrowd();
      props.root.visible = true;
      ctx.setCameraOverride({ id: relayId, posX: 356.2, posY: 17.8, posZ: -28.6,
        lookAtX: 337.8, lookAtY: .5, lookAtZ: -29.2, fov: 55 });
    }
    publish();
  }

  function start(direct: boolean) {
    if (started || legCount < 2 || runners.size !== legCount * 2) return;
    if (direct) {
      const ok = ctx.startRide({
        id: relayId,
        step(input) {
          sprinting = input.forward > 0;
          const pos = runnerPosition(0, 0);
          const moving = pos.pose === "walk" && (sprinting || boost > 0);
          return { ...pos, playerPose: moving ? "walk" : "idle", speed: moving ? 5 : 0 };
        },
      });
      if (!ok) return;
      userSlot = 0;
      runners.get(0)?.lease.release();
      runners.delete(0);
    }
    started = true;
    ctx.playSfx("cheer");
    publish();
  }

  function cheer() {
    if (!started || finished !== null) return;
    const current = Math.round(clock / beat);
    if (lastBeat === current || Math.abs(clock - current * beat) > .165) return;
    lastBeat = current;
    tally++;
    boost = .68;
    ctx.playSfx("drum");
    const p = runnerPosition(0, Math.floor(distance[0]!));
    ctx.spawnBurst(p.x, p.y + 1.4, p.z, 0x4fc3ff, 5);
    publish();
  }

  return {
    root: props.root,
    update(frame) {
      if (!notify || legCount < 2 || finished !== null) return;
      if (!props.root.children.length && props.load()) {
        for (const z of [START, START - LENGTH]) {
          const y = ctx.getGroundHeight(335, z);
          props.add("Gate", 335, y, z);
          props.add("Line", 335, y, z);
        }
        for (let i = 1; i < 8; i++) for (const side of [-1, 1]) {
          const z = START - i * LENGTH / 8;
          props.add(side < 0 ? "Blue" : "Red", 335 + side * 2.8, ctx.getGroundHeight(335, z), z);
        }
      }
      if (userSlot >= 0 && ctx.getActiveRideId() !== relayId) {
        userSlot = -1;
        recruit();
      }
      for (const runner of runners.values()) if (!runner.lease.active) { recruit(); publish(); break; }
      if (runners.size + Number(userSlot >= 0) !== legCount * 2) {
        if (frame.elapsed >= nextUpdate) { recruit(); publish(); nextUpdate = frame.elapsed + .5; }
        return;
      }
      if (!started) return;
      const dt = Math.min(frame.dt, .1);
      clock += dt;
      boost = Math.max(0, boost - dt);
      for (let team = 0; team < 2; team++) {
        const leg = Math.floor(distance[team]!);
        const direct = userSlot >= 0 && leg === 0;
        const pace = team === 1 ? 4.6 : direct
          ? (sprinting ? 4.6 : 0) + (boost > 0 ? 5 : 0)
          : 4.07 + (boost > 0 ? 2.9 : 0);
        distance[team] = Math.min(legCount, distance[team]! + dt * pace / LENGTH);
        if (distance[team]! < leg + 1) continue;
        ctx.playSfx("chime");
        ctx.spawnBurst(x(team), 2.1, legZ(leg, 1), team ? 0xff5b49 : 0x5bccff, 14);
        if (distance[team] === legCount) {
          finished = team;
          if (!team) {
            ctx.triggerPlayerEmote("cheer");
            void ctx.getStorage().mutate({ recordOps: [{ id: "relay:wins", mode: "add", value: 1 }] });
          }
          publish();
          break;
        }
      }
      if (frame.elapsed >= nextUpdate) { publish(); nextUpdate = frame.elapsed + .055; }
    },
    onCommand(cmd, payload) {
      if (cmd === "gather" && typeof payload === "function") prepare(payload as RacePanel);
      if (cmd === "start") start(payload === true);
      if (cmd === "cheer") cheer();
      if (notify && (cmd === "leave" || cmd === "world-leave")) release();
    },
    dispose() { if (notify) release(); props.dispose(); },
  };
}
