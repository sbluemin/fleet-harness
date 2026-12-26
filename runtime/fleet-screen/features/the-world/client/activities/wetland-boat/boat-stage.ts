import { REGION_PLACEMENTS } from "../../engine/regions/region-layout.js";
import { setMarshBoatFootprint } from "../../engine/regions/wetland/grove.js";
import type {
  WorldActivityEngineContext,
  WorldActivityEngineFrame,
  WorldActivityEngineStage,
  WorldRideEnvironment,
  WorldRideHandle,
  WorldRideInput,
} from "../activity-contract.js";
import { BOAT_COPY } from "./boat-copy.js";
import { createWetlandBoatMeshRig } from "./boat-mesh.js";
import {
  WETLAND_BOAT_RIDE_ID,
  WETLAND_BOAT_TRIPS_RECORD_ID,
  resolveSafeBoatDismount,
  worldToMarshUV,
} from "./boat-navigation.js";
import {
  createBoatRidePoseOut,
  createWetlandBoatState,
  resetBoatToMooring,
  stepBoatRide,
  stepMooredBoatIdle,
} from "./boat-physics.js";

/**
 * 습지 나룻배 3D 스테이지와 `WorldRideHandle` 구현.
 *
 * - 습지 근경 거리와 맞춘 `culling`으로 멀리서 다가갈 때 갑작스러운 팝인을 막고,
 *   중앙 광장에서는 드로우·CPU 부하를 0으로 유지한다.
 * - `E`·`Esc`·월드 나가기·재우기 등 어떤 경로로 하차하더라도 가장 가까운 마른 땅이나
 *   부두 위로 안전하게 돌려보내고, 배도 부두 끝 정박 자리로 되돌린다.
 */

const WETLAND_CENTER = REGION_PLACEMENTS.wetland;
/** `region-stages.ts`의 근경 가시 거리(`radius + 120 / 150`)와 정확히 맞춰 팝인을 막고 광장 부하 0을 유지한다. */
const BOAT_SHOW_DISTANCE = WETLAND_CENTER.radius + 120;
const BOAT_HIDE_DISTANCE = WETLAND_CENTER.radius + 150;

export function createWetlandBoatStage(host: WorldActivityEngineContext): WorldActivityEngineStage {
  const state = createWetlandBoatState();
  const rig = createWetlandBoatMeshRig();
  const poseOut = createBoatRidePoseOut();

  let lastNight = 0;
  let lastSnow = 0;
  let lastDt = 1 / 60;
  let lastElapsed = 0;
  let lastRideEnv: WorldRideEnvironment | null = null;
  let trailSparkleCarry = 0;
  const footprintUV = { u: 0, v: 0 };

  function syncBoatFootprint(): void {
    if (state.moored) {
      setMarshBoatFootprint(false, 0, 0, -1, 0);
      return;
    }
    worldToMarshUV(state.x, state.z, footprintUV);
    const sinY = Math.sin(state.yaw);
    const cosY = Math.cos(state.yaw);
    const fwdU = (sinY - cosY) * Math.SQRT1_2;
    const fwdV = (sinY + cosY) * Math.SQRT1_2;
    setMarshBoatFootprint(true, footprintUV.u, footprintUV.v, fwdU, fwdV);
  }

  // 초기 정박 포즈 즉시 동기화
  rig.sync(state, 0, 0, 0, 0, host.isReducedMotion());
  syncBoatFootprint();

  const rideHandle: WorldRideHandle = {
    id: WETLAND_BOAT_RIDE_ID,
    bannerLabel: BOAT_COPY.rideBanner,
    step(input: WorldRideInput, env: WorldRideEnvironment) {
      lastRideEnv = env;
      const reducedMotion = host.isReducedMotion();
      const result = stepBoatRide(state, input, reducedMotion, poseOut);

      // 선체 메시를 step 안에서 바로 동기화해 플레이어와 1프레임도 어긋나지 않게 한다.
      rig.sync(state, input.dt, input.elapsed, lastNight, lastSnow, reducedMotion);
      syncBoatFootprint();

      if (result.shouldRecordTrip) {
        void host.getStorage().mutate({
          recordOps: [{ id: WETLAND_BOAT_TRIPS_RECORD_ID, mode: "add", value: 1 }],
        });
      }

      if (result.chimeTriggered) {
        rig.spawnChimeRipple(state.x, state.z);
        const sinY = Math.sin(state.yaw);
        const cosY = Math.cos(state.yaw);
        const lanternX = state.x + sinY * 3.7;
        const lanternZ = state.z + cosY * 3.7;
        const isNight = lastNight > 0.2;
        host.playSfx(isNight ? "chime" : "splash");
        host.pushToast(isNight ? BOAT_COPY.lanternChimeNight : BOAT_COPY.lanternChimeDay);
        host.spawnBurst(
          lanternX,
          state.y + 1.55,
          lanternZ,
          isNight ? 0xffd35e : 0x9be7ff,
          isNight ? 14 : 10,
        );
      }

      // 노를 젓거나 미끄러질 때 선미 물보라/반딧불 반짝임을 가볍게 남긴다.
      if (!reducedMotion && result.splashIntensity > 0.25) {
        trailSparkleCarry += input.dt * (1.8 + result.splashIntensity * 2.4);
        if (trailSparkleCarry >= 1) {
          trailSparkleCarry -= 1;
          const sinY = Math.sin(state.yaw);
          const cosY = Math.cos(state.yaw);
          const sternX = state.x - sinY * 3.2;
          const sternZ = state.z - cosY * 3.2;
          const isNight = lastNight > 0.2;
          host.spawnTrailSparkle(
            sternX,
            state.y + 0.16,
            sternZ,
            isNight ? 0xd8ff66 : 0xbef5ff,
            isNight ? 0.55 : 0.42,
            isNight,
          );
        }
      }

      return result.pose;
    },
    onDismount() {
      const dismount = resolveSafeBoatDismount(state.x, state.z, lastRideEnv ?? host);
      resetBoatToMooring(state);
      trailSparkleCarry = 0;
      syncBoatFootprint();
      rig.sync(state, 0, lastElapsed, lastNight, lastSnow, host.isReducedMotion());
      host.playSfx("select");
      return { x: dismount.x, z: dismount.z, yaw: dismount.yaw };
    },
  };

  return {
    root: rig.root,
    culling: {
      x: WETLAND_CENTER.x,
      z: WETLAND_CENTER.z,
      showDistance: BOAT_SHOW_DISTANCE,
      hideDistance: BOAT_HIDE_DISTANCE,
    },
    update(frame: WorldActivityEngineFrame) {
      lastDt = frame.dt;
      lastElapsed = frame.elapsed;
      lastNight = frame.night;
      lastSnow = frame.weather === "snow" ? 1 : 0;

      const riding = host.getActiveRideId() === WETLAND_BOAT_RIDE_ID;
      if (riding) {
        return;
      }

      if (!state.moored) {
        // 월드 나가기·재우기 등 외부 사유로 탑승이 끊겼을 때도 배를 부두로 되돌린다.
        resetBoatToMooring(state);
        trailSparkleCarry = 0;
        syncBoatFootprint();
      }
      stepMooredBoatIdle(state, lastDt, lastElapsed, host.isReducedMotion());
      rig.sync(state, lastDt, lastElapsed, lastNight, lastSnow, host.isReducedMotion());
    },
    onCommand(command: string) {
      if (command === "board") {
        if (host.getActiveRideId() === WETLAND_BOAT_RIDE_ID) {
          host.stopRide();
          return;
        }
        resetBoatToMooring(state);
        const started = host.startRide(rideHandle);
        if (started) {
          state.moored = false;
          syncBoatFootprint();
          rig.spawnChimeRipple(state.x, state.z);
          rig.sync(state, 0, lastElapsed, lastNight, lastSnow, host.isReducedMotion());
          host.playSfx("splash");
          host.spawnBurst(state.x, state.y + 0.55, state.z, lastNight > 0.2 ? 0xffe074 : 0xa9eeff, 10);
        }
      } else if (command === "dismount") {
        if (host.getActiveRideId() === WETLAND_BOAT_RIDE_ID) {
          host.stopRide();
        }
      }
    },
    dispose() {
      if (host.getActiveRideId() === WETLAND_BOAT_RIDE_ID) {
        host.stopRide();
      }
      resetBoatToMooring(state);
      setMarshBoatFootprint(false, 0, 0, -1, 0);
      rig.dispose();
    },
  };
}
