import { Color, InstancedMesh, Matrix4, SphereGeometry, type Group } from "three";
import { createInstancedBucketBuilder, type InstancedBucketBuilder } from "../../instanced-buckets.js";
import type { RegionMaterialPalette } from "../region-contract.js";

const VERDIGRIS = 0x087d89;
const INK = 0x153759;
const GOLD = 0xffba3c;
const IVORY = 0xffe7b2;
const BAY = Math.PI / 5;
const DRUM = 11.2;
const shell = { castShadow: true, receiveShadow: true };

/** 원통의 열 면에 창을 한 칸씩 맞추고, 입구 칸에는 북극성 문양을 단다. */
export function addHall(b: InstancedBucketBuilder, m: RegionMaterialPalette): void {
  const face = [0, BAY / 2, 0] as const;
  b.addCylinder(m.stone, [0, 0.45, 0], [17.2, 1.15, 17.2], face, shell);
  b.addCylinder(m.plaster, [0, 5, 0], [16.4, 8.4, 16.4], face, shell);
  b.addCylinder(m.accent, [0, 9.65, 0], [17.6, 0.9, 17.6], face, { color: INK });
  b.addCylinder(m.brass, [0, 9.15, 0], [17.8, 0.22, 17.8], face);
  b.addCylinder(m.accent, [0, 10.6, 0], [16.8, 1.15, 16.8], face, { color: VERDIGRIS });
  b.addCylinder(m.brass, [0, DRUM, 0], [17.5, 0.32, 17.5], face);
  for (let i = 0; i < 10; i++) {
    b.withFrame(0, 0, 0, BAY * i, 1, () => {
      b.addCylinder(m.marble, [2.51, 5, 7.76], [0.62, 8.1, 0.62]);
      for (const y of [1.15, 8.84]) b.addCylinder(m.brass, [2.51, y, 7.76], [0.82, 0.34, 0.82]);
      b.addBox(m.window, [0, 10.57, 8], [3.3, 0.56, 0.11]);
      for (const x of [-1, 0, 1]) b.addBox(m.accent, [x, 10.57, 8.09], [0.12, 0.66, 0.08], undefined, { color: INK });
      b.addOctahedron(m.brass, [0, 9.64, 8.43], [0.56, 0.63, 0.2]);
      const door = i === 0;
      const w = door ? 3.6 : 2.44;
      const sill = door ? 0 : 2;
      const arch = door ? 3.56 : 5.8;
      for (const frame of [true, false]) {
        const mat = frame ? m.accent : door ? m.wood : m.window;
        const size = frame ? w + 0.48 : w;
        const z = frame ? 8.03 : 8.16;
        const opts = frame ? { color: INK } : undefined;
        b.addBox(mat, [0, (arch + sill) / 2, z], [size, arch - sill, 0.42], undefined, opts);
        b.addCylinder(mat, [0, arch, z], [size, 0.41, size], [Math.PI / 2, 0, 0], opts);
      }
      b.addBox(m.brass, [0, arch, 8.41], [w, 0.13, 0.1]);
      b.addBox(m.accent, [0, (arch + sill + w / 2) / 2, 8.4], [0.14, arch - sill + w / 2, 0.13], undefined, { color: INK });
      if (!door) {
        b.addBox(m.marble, [0, 1.84, 8.15], [3.24, 0.32, 0.86]);
        b.addBox(m.accent, [0, 3.9, 8.4], [w, 0.15, 0.12], undefined, { color: INK });
        return;
      }
      for (const side of [-1, 1]) {
        b.addSphere(m.brass, [side * 0.31, 1.52, 8.5], [0.25, 0.25, 0.25]);
        b.addBox(m.lanternGlass, [side * 2.27, 3.07, 8.37], [0.45, 0.78, 0.45]);
      }
      b.addCylinder(m.accent, [0, 7.23, 7.95], [2.58, 0.4, 2.58], [Math.PI / 2, 0, 0], { color: INK });
      b.addTorus(m.brass, [0, 7.23, 8.2], [2.44, 0.94, 2.44], [Math.PI / 2, 0, 0]);
      for (let j = 0; j < 4; j++) {
        b.addOctahedron(m.lanternGlass, [0, 7.23, 8.28], [0.41, j % 2 ? 1.42 : 2.1, 0.22], [0, 0, j * Math.PI / 4]);
      }
    });
  }
}

/** 망원경의 광축은 +z에서 위로 34도. 원경에서도 같은 길이와 황동 테를 남긴다. */
function addTelescope(b: InstancedBucketBuilder, m: RegionMaterialPalette, far: boolean): void {
  const tilt = 0.98;
  const tube = (d: number, length: number, size: number, color: number): void => {
    b.addCylinder(m.accent, [0, d * Math.cos(tilt), d * Math.sin(tilt)], [size, length, size], [tilt, 0, 0], { color });
  };
  tube(10.4, 7.9, 2.85, GOLD);
  tube(13.3, 3.9, 3.55, 0xd37b21);
  tube(15.2, 0.88, 4.06, GOLD);
  tube(15.67, 0.16, 3.45, INK);
  if (far) return;
  tube(15.77, 0.1, 2.74, 0x33b6cf);
  for (const d of [8.2, 10.7, 11.42, 14.74]) tube(d, 0.27, d > 11 ? 3.81 : 3.12, INK);
  b.addCylinder(m.brass, [1.63, 6.58, 9.82], [0.64, 5.4, 0.64], [tilt, 0, 0]);
  for (const d of [10.1, 12.8]) {
    b.addBox(m.brass, [1.58, d * Math.cos(tilt), d * Math.sin(tilt)], [0.86, 0.26, 0.67], [tilt, 0, 0]);
  }
}

export function addSkyline(b: InstancedBucketBuilder, m: RegionMaterialPalette): void {
  b.addCylinder(m.accent, [0, 5.6, 0], [16.6, DRUM, 16.6], [0, BAY / 2, 0], { color: IVORY });
  b.addCylinder(m.accent, [0, 10, 0], [17.5, 1.8, 17.5], undefined, { color: INK });
  // 진입 방향에서 먼저 보이는 다섯 면만 드럼과 같은 버킷으로 묶는다.
  for (let i = -2; i <= 2; i++) {
    b.withFrame(0, 0, 0, i * BAY, 1, () => {
      b.addCylinder(m.accent, [0, i === 0 ? 2.6 : 4.6, 8.12], [i === 0 ? 3.8 : 2.6, 5.2, 1.2], undefined, { color: i === 0 ? 0x733f1b : INK });
    });
  }
  b.addSphere(m.roof, [0, DRUM, 0], [16, 16, 16], undefined, { color: VERDIGRIS });
  b.withFrame(0, DRUM, 0, 1.04, 1, () => addTelescope(b, m, true));
}

export function createDome(m: RegionMaterialPalette): Group {
  const b = createInstancedBucketBuilder();
  addTelescope(b, m, false);
  // 황동 자오선과 검은 개폐부는 반구 표면을 따라 짧은 현으로 잇는다.
  for (let i = 0; i < 12; i++) {
    b.withFrame(0, 0, 0, i * Math.PI / 6, 1, () => {
      for (let j = 0; j < 12; j++) {
        const angle = (j + 0.5) * Math.PI / 24;
        const y = Math.sin(angle), z = Math.cos(angle);
        if (i === 0) {
          b.addBox(m.accent, [0, 8 * y, 8 * z], [3.6, 1.1, 0.19], [-angle, 0, 0], { color: INK });
          for (const x of [-1.86, 1.86]) b.addBox(m.brass, [x, 8 * y, 8 * z], [0.2, 1.12, 0.32], [-angle, 0, 0]);
        } else {
          b.addBox(m.brass, [0, 8 * y, 8 * z], [0.09, 1.07, 0.1], [-angle, 0, 0]);
        }
      }
    });
  }
  b.addCylinder(m.brass, [0, 8.12, 0], [2.3, 0.35, 2.3]);
  b.addOctahedron(m.lanternGlass, [0, 8.98, 0], [0.86, 1.65, 0.86]);
  const dome = b.build("maple-dome");
  const cap = new InstancedMesh(new SphereGeometry(8, 48, 12, 0, Math.PI * 2, 0, Math.PI / 2), m.roof, 1);
  cap.setMatrixAt(0, new Matrix4());
  cap.setColorAt(0, new Color(VERDIGRIS));
  cap.castShadow = true;
  cap.receiveShadow = true;
  dome.add(cap);
  dome.position.y = DRUM;
  dome.rotation.y = 1.04;
  return dome;
}
