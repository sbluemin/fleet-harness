/** 바닥에 까는 납작한 평면을 땅 기울기에 맞춘다. 수평으로 두면 비탈에서 절반이 땅에 묻혀 곧은 선으로 잘린다. */

import { Quaternion, Vector3 } from "three";

const WORLD_UP = new Vector3(0, 1, 0);
const normal = new Vector3();
const yawTurn = new Quaternion();

/** 이보다 가파르면 물가나 단의 모서리라서 기울기가 평면을 대표하지 못한다. */
const MIN_NORMAL_Y = 0.94;

/** `yaw`로 돌린 평면을 (x, z) 둘레 `reach` 안의 땅 기울기에 맞춘 회전을 `out`에 쓴다. */
export function groundTiltInto(
  out: Quaternion,
  heightAt: (x: number, z: number) => number,
  x: number,
  z: number,
  reach: number,
  yaw = 0,
): Quaternion {
  normal.set(
    heightAt(x - reach, z) - heightAt(x + reach, z),
    reach * 2,
    heightAt(x, z - reach) - heightAt(x, z + reach),
  ).normalize();
  yawTurn.setFromAxisAngle(WORLD_UP, yaw);
  if (normal.y < MIN_NORMAL_Y) return out.copy(yawTurn);
  return out.setFromUnitVectors(WORLD_UP, normal).multiply(yawTurn);
}
