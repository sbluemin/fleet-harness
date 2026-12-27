import { Group } from "three";
import type { MeadowSceneHandle } from "./scene/scene-types.js";

// 보급 지점이 이동해도 모델과 화면 표식, 클릭 영역은 같은 좌표를 따른다.
export interface SupplyCratePlacement {
  readonly x: number;
  readonly z: number;
  readonly lift: number;
  readonly yaw: number;
}

const height = 1.24;

export function createSupplyCrate(meadow: MeadowSceneHandle, delivery: SupplyCratePlacement) {
  const { x, z, lift, yaw } = delivery;
  const y = meadow.getGroundHeight(x, z) + lift;
  const root = new Group();
  root.visible = false;
  root.rotation.y = yaw;
  root.position.set(x, y, z);
  meadow.group.add(root);

  let requested = false;
  let boxes = 0;
  let age = 1;
  return {
    root,
    labelHeight: height + 0.2,
    inRange(player: { x: number; z: number }) {
      return root.visible && Math.hypot(player.x - x, player.z - z) < 15;
    },
    setCount(count: number) {
      if (count > 0 && !requested) {
        requested = true;
        meadow.getAssetRegistry().mountSlot({
          slot: "supply-crate", container: root, targetHeight: height, mountFallback: () => {},
          onMounted: () => { age = 0; },
        });
      }
      if (count > boxes) age = 0;
      boxes = count;
      root.visible = count > 0;
    },
    update(dt: number, reducedMotion: boolean) {
      if (!root.visible || age >= 1) return;
      age = reducedMotion ? 1 : Math.min(1, age + dt / 0.6);
      const fall = age / 0.66;
      const bounce = (age - 0.66) / 0.34;
      root.position.y = y + (fall < 1 ? 1.8 * (1 - fall * fall) : 0.54 * bounce * (1 - bounce));
    },
  };
}
