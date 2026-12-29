import {
  CatmullRomCurve3,
  Color,
  ConeGeometry,
  Float32BufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  Quaternion,
  TubeGeometry,
  Vector3,
  type BufferGeometry,
  type Group,
  type Material,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { hash2 } from "../../engine/regions/forest/forest-layout.js";
import type { SwingModel } from "./models.js";
import { SWING_MUSHROOMS, SWING_SIGN, SWING_STATIONS, SWING_STATION_S, swingLianaY, swingLineAt, swingTreeAt } from "./place.js";

/** 덩굴 그네의 움직이지 않는 조형물: 거목 발판, 종틀, 꼭대기 고목, 덩굴 줄, 버섯 대, 출발 표지. */

const UP = new Vector3(0, 1, 0);
const place = (x: number, y: number, z: number, yaw: number, scale = 1): Matrix4 =>
  new Matrix4().compose(new Vector3(x, y, z), new Quaternion().setFromAxisAngle(UP, yaw), new Vector3(scale, scale, scale));

/** 모델의 +X는 코스 반대쪽, -Z는 거목 쪽(북쪽)을 향한다. */
export const swingYaw = (dx: number, dz: number): number => Math.atan2(dz, -dx);

export const swingStationMatrix = (i: number): Matrix4 => {
  const at = swingLineAt(SWING_STATION_S[i]!);
  return place(at.x, SWING_STATIONS[i]!.deckY, at.z, swingYaw(at.dx, at.dz));
};

/** 종이 걸리는 발판. 1·2·3단계의 끝이다. */
export const SWING_BELL_STATIONS = [2, 3, 4] as const;

function painted(geometry: BufferGeometry, hex: number, jitter: number): BufferGeometry {
  const g = geometry.toNonIndexed();
  // 줄과 잎의 원래 UV를 아틀라스의 잎 무늬 안에 넣는다.
  const uv = g.getAttribute("uv");
  for (let i = 0; i < uv.count; i += 1) {
    uv.setXY(i, (522 + 492 * uv.getX(i)) / 1024, (522 + 236 * uv.getY(i)) / 1024);
  }
  const count = g.getAttribute("position").count;
  const colors = new Float32Array(count * 3);
  const base = new Color(hex);
  for (let i = 0; i < count; i += 1) {
    const k = 1 + (hash2(Math.floor(i / 3), jitter) - 0.5) * 0.3;
    colors.set([base.r * k, base.g * k, base.b * k], i * 3);
  }
  g.setAttribute("color", new Float32BufferAttribute(colors, 3));
  geometry.dispose();
  return g;
}

/** 거목 줄기에서 나와 코스 위를 지나 다음 거목으로 이어지는 덩굴 줄. */
function buildLianas(): BufferGeometry {
  const parts: BufferGeometry[] = [];
  const leaf = new Matrix4();
  const turn = new Quaternion();
  for (let leg = 0; leg < SWING_STATIONS.length - 1; leg += 1) {
    const s0 = SWING_STATION_S[leg]!;
    const s1 = SWING_STATION_S[leg + 1]!;
    const points: Vector3[] = [];
    const a = swingTreeAt(leg);
    points.push(new Vector3(a.x, swingLianaY(s0 + 0.01) + 0.7, a.z));
    for (let i = 0; i <= 7; i += 1) {
      const s = s0 + 3 + ((s1 - s0 - 6) * i) / 7;
      const p = swingLineAt(s);
      points.push(new Vector3(p.x, swingLianaY(s), p.z + 0.12 * Math.sin(i * 2.3)));
    }
    const b = swingTreeAt(leg + 1);
    // 마지막 줄은 고목에서 솟은 가시 줄기 끝에 걸린다.
    const spur = leg === SWING_STATIONS.length - 2 ? 0.42 : 1;
    const c = swingLineAt(s1);
    points.push(new Vector3(c.x + (b.x - c.x) * spur, swingLianaY(s1 - 0.01) + 0.4, c.z + (b.z - c.z) * spur));
    const curve = new CatmullRomCurve3(points);
    parts.push(painted(new TubeGeometry(curve, 44, 0.19, 6), 0x5d6b33, leg));
    // 한 가닥이 겉을 감고 돈다.
    const coil = curve.getSpacedPoints(70).map((p, i) =>
      p.clone().add(new Vector3(0, 0.2 * Math.sin(i * 0.8), 0.2 * Math.cos(i * 0.8))));
    parts.push(painted(new TubeGeometry(new CatmullRomCurve3(coil), 140, 0.07, 4), 0x7d9a3f, leg + 9));
    for (let i = 0; i < 46; i += 1) {
      const p = curve.getPointAt((i + 0.5) / 46);
      const roll = hash2(i, leg + 3);
      turn.setFromAxisAngle(new Vector3(Math.cos(i * 2.4), 0, Math.sin(i * 2.4)), 1.9 + roll * 0.8);
      leaf.compose(
        p.add(new Vector3(-Math.sin(i * 2.4) * 0.3, -0.12, Math.cos(i * 2.4) * 0.3)), turn,
        new Vector3(1 + roll * 0.6, 1 + roll * 0.7, 0.3),
      );
      parts.push(painted(new ConeGeometry(0.2, 0.62, 4).applyMatrix4(leaf), roll > 0.5 ? 0x7fc04c : 0x4a8f3b, i));
    }
  }
  const merged = mergeGeometries(parts);
  for (const part of parts) part.dispose();
  return merged;
}

/** 멀리서도 남는 것(발판·고목·종틀)은 `far`에, 가까이에서만 그릴 것은 `near`에 넣는다. */
export function mountSwingStructures(
  models: ReadonlyMap<string, BufferGeometry>,
  far: Group,
  near: Group,
  paint: Material,
  lamp: Material,
  ground: (x: number, z: number) => number,
): void {
  const put = (root: Group, id: SwingModel, matrices: readonly Matrix4[], material = paint): void => {
    const geometry = models.get(id);
    if (!geometry) return;
    const mesh = new InstancedMesh(geometry, material, matrices.length);
    matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
    mesh.castShadow = material === paint;
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    root.add(mesh);
  };
  const stations = SWING_STATIONS.map((_, i) => swingStationMatrix(i));
  put(far, "Deck", stations);
  put(far, "Snag", [stations[stations.length - 1]!]);
  put(far, "BellFrame", SWING_BELL_STATIONS.map((i) => stations[i]!));
  put(near, "DeckLamp", stations, lamp);
  put(near, "DeckLampCap", stations);
  put(near, "MushroomStem", SWING_MUSHROOMS.map((m) => place(m.x, ground(m.x, m.z), m.z, m.yaw, m.scale)));
  put(near, "Sign", [place(SWING_SIGN.x, ground(SWING_SIGN.x, SWING_SIGN.z), SWING_SIGN.z, SWING_SIGN.yaw, 1.15)]);
  const lianas = new Mesh(buildLianas(), paint);
  lianas.castShadow = true;
  near.add(lianas);
}
