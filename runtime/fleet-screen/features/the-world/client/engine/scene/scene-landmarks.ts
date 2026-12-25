/** 초원 외곽 랜드마크(등대·전망 정자·풍차 언덕·유적 아치·암반). */

import { AdditiveBlending, Color, ConeGeometry, DoubleSide, GLSL3, Group, Mesh, ShaderMaterial } from "three";

import type { InstancedBucketBuilder } from "../instanced-buckets.js";
import { GLSL3_TONEMAP_AND_COLORSPACE } from "../meadow-shaders.js";
import { WORLD_FOOTHILL_CRAG_COUNT, WORLD_FOOTHILL_CRAG_MIN_RADIUS } from "../world-scale.js";
import type { SceneContext } from "./scene-context.js";
import { addStorybookFlowerbed } from "./scene-flowerbeds.js";
import { bindWellWater } from "./scene-materials.js";
import { hash2, isInBrookChannel, smoothstep } from "./scene-math.js";
import { addContactShadow, addFenceRun, addHangingStreetlamp, addHouseRoof, addWoodenBench } from "./scene-props.js";
import type { WorldRebuildPass } from "./scene-rebuild.js";
import { isMeadowGround } from "./scene-regions.js";
import { minRoadDistance } from "./scene-road-query.js";
import { queueInstancedSlot } from "./scene-slot-queue.js";
import { addCameraOccluder, addGrassClearZone, hasPropOverlap, isClearPropSpot } from "./scene-spatial.js";
import { getTerrainBaseHeight } from "./scene-terrain.js";
import { OUTER_GAZEBO_POS, OUTER_LIGHTHOUSE_POS } from "./scene-types.js";
import type { SceneFrame } from "./scene-update.js";
import { addBushAndRockCluster, tryAddMeadowTree } from "./scene-vegetation.js";
import { TONE_ROOF_HEX } from "./scene-village-theme.js";

export interface LandmarksState {
  lighthouseBeamPivot: Group;
  lighthouseBeamGeo: ConeGeometry;
  matLighthouseBeam: ShaderMaterial;
}

/** 등대 회전 빔을 만든다. */
export function setupLighthouseBeam(ctx: SceneContext): void {
  const { root } = ctx.core;

  // 서쪽 언덕 「별빛 등대」 야간·노을 회전 볼류메트릭 황금빛 탐조등 빔 (끝단 알파 페이드 + 프레넬 소프트 엣지, 원반 단면 제거)
  const lighthouseBeamPivot = (ctx.landmarks.lighthouseBeamPivot = new Group());
  const lighthouseBeamGeo = (ctx.landmarks.lighthouseBeamGeo = new ConeGeometry(3.8, 30, 20, 1, true));
  // 꼭짓점(uv.y = 1)이 원점(등실 중심)에 오고 +Z 방향으로 수평 조사되도록 변환
  lighthouseBeamGeo.translate(0, -15, 0);
  lighthouseBeamGeo.rotateX(-Math.PI * 0.5);
  const matLighthouseBeam = (ctx.landmarks.matLighthouseBeam = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    blending: AdditiveBlending,
    uniforms: {
      uAlpha: { value: 0.0 },
      uColor: { value: new Color(0xffe79a) },
    },
    vertexShader: /* glsl */ `
      out vec2 vUv;
      out vec3 vNormalView;
      out vec3 vViewDir;
      void main() {
        vUv = uv;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vNormalView = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uAlpha;
      uniform vec3 uColor;
      in vec2 vUv;
      in vec3 vNormalView;
      in vec3 vViewDir;
      out vec4 fragColor;
      void main() {
        // vUv.y: 1.0(등실 꼭짓점) → 0.0(먼 끝단). 끝단 훨씬 전부터 부드럽게 0으로 소멸해 원반 캡 제거
        float along = smoothstep(0.02, 0.72, vUv.y) * smoothstep(1.0, 0.92, vUv.y);
        float fresnel = pow(abs(dot(normalize(vNormalView), normalize(vViewDir))), 1.35);
        float a = uAlpha * along * fresnel;
        if (a < 0.002) discard;
        fragColor = vec4(uColor * (0.95 + 0.35 * vUv.y), a);
${GLSL3_TONEMAP_AND_COLORSPACE}
      }
    `,
  }));
  const lighthouseBeamMesh = new Mesh(lighthouseBeamGeo, matLighthouseBeam);
  lighthouseBeamMesh.rotation.x = 0.06;
  lighthouseBeamMesh.renderOrder = 4;
  lighthouseBeamPivot.add(lighthouseBeamMesh);
  lighthouseBeamPivot.position.set(
    OUTER_LIGHTHOUSE_POS.x,
    getTerrainBaseHeight(ctx, OUTER_LIGHTHOUSE_POS.x, OUTER_LIGHTHOUSE_POS.z) + 11.4,
    OUTER_LIGHTHOUSE_POS.z,
  );
  lighthouseBeamPivot.visible = false;
  root.add(lighthouseBeamPivot);
}

/** 외곽 언덕 원경 랜드마크 2곳 (서쪽 별빛 등대 + 동쪽 바람 전망 정자 — Blender GLB 우선, 미로드 시 프로시저럴 폴백) */
export function buildOuterHilltopLandmarks(ctx: SceneContext, b: InstancedBucketBuilder, parent: Group): void {
  const { assetRegistry } = ctx.core;
  const {
    matBrass, matIron, matLanternGlass, matPlaster, matPlasterWarm, matRoofBase, matStone, matStoneDark, matTimber,
    matWood, matWoodLight,
  } = ctx.materials;
  const { lighthouseBeamPivot } = ctx.landmarks;
  // 1. 서쪽 언덕 「별빛 등대 (Starlight Lighthouse)」 (-86, -42)
  const lhx = OUTER_LIGHTHOUSE_POS.x;
  const lhz = OUTER_LIGHTHOUSE_POS.z;
  const lhy = getTerrainBaseHeight(ctx, lhx, lhz) - 0.35;
  const lhYaw = Math.atan2(-lhx, -lhz);
  if (assetRegistry.hasCustomModel("lighthouse")) {
    const lhGroup = new Group();
    lhGroup.position.set(lhx, lhy, lhz);
    lhGroup.rotation.y = lhYaw;
    assetRegistry.mountSlot({
      slot: "lighthouse",
      container: lhGroup,
      targetHeight: 14.2,
      mountFallback: () => {},
    });
    parent.add(lhGroup);
  } else {
    b.withFrame(lhx, lhy, lhz, lhYaw, 1, () => {
      // 석조 기단 테라스 + 하단 등대지기 작은 부속실
      b.addCylinder(matStoneDark, [0, 0.55, 0], [5.8, 1.10, 5.8], undefined, { tapered: true, receiveShadow: true });
      b.addCylinder(matStone, [0, 1.45, 0], [4.5, 0.90, 4.5], undefined, { tapered: true, receiveShadow: true });
      b.addBox(matPlaster, [2.15, 2.05, 0], [2.4, 1.85, 2.2], undefined, { receiveShadow: true });
      addHouseRoof(ctx, b, matPlasterWarm, { x: 2.15, y: 2.975, width: 2.40, depth: 2.20, rise: 1.14, eave: 0.35, color: TONE_ROOF_HEX.crimson });
      // 흰색·크림슨 띠 원통 등대탑 (5단 교차)
      b.addCylinder(matPlaster, [0, 2.95, 0], [3.15, 2.25, 3.15], undefined, { tapered: true });
      b.addCylinder(matRoofBase, [0, 4.95, 0], [2.78, 1.85, 2.78], undefined, { tapered: true, color: TONE_ROOF_HEX.crimson });
      b.addCylinder(matPlaster, [0, 6.85, 0], [2.44, 2.00, 2.44], undefined, { tapered: true });
      b.addCylinder(matRoofBase, [0, 8.65, 0], [2.16, 1.65, 2.16], undefined, { tapered: true, color: TONE_ROOF_HEX.crimson });
      b.addCylinder(matPlaster, [0, 10.05, 0], [1.96, 1.25, 1.96], undefined, { tapered: true });
      // 상단 철제 갤러리 데크 + 난간 기둥
      b.addCylinder(matIron, [0, 10.75, 0], [2.75, 0.22, 2.75]);
      b.addTorus(matIron, [0, 11.22, 0], [2.62, 0.14, 2.62]);
      for (let i = 0; i < 8; i += 1) {
        const a = (i / 8) * Math.PI * 2;
        b.addCylinder(matIron, [Math.cos(a) * 1.28, 11.02, Math.sin(a) * 1.28], [0.08, 0.56, 0.08]);
      }
      // 발광 유리 등실 + 크림슨 돔 지붕 + 황금 피뢰침
      b.addCylinder(matLanternGlass, [0, 11.75, 0], [1.72, 1.68, 1.72]);
      b.addCone(matRoofBase, [0, 13.35, 0], [2.68, 1.65, 2.68], undefined, { color: TONE_ROOF_HEX.crimson });
      b.addSphere(matBrass, [0, 14.28, 0], [0.36, 0.36, 0.36]);
      b.addCylinder(matBrass, [0, 14.85, 0], [0.09, 1.05, 0.09]);
    });
  }
  lighthouseBeamPivot.position.set(lhx, lhy + 11.45, lhz);

  // 2. 동쪽 언덕 「바람 전망 정자 (Hilltop Gazebo)」
  const gzx = OUTER_GAZEBO_POS.x;
  const gzz = OUTER_GAZEBO_POS.z;
  const gzy = getTerrainBaseHeight(ctx, gzx, gzz) - 0.32;
  const gzYaw = Math.atan2(-gzx, -gzz);
  if (assetRegistry.hasCustomModel("pavilion")) {
    const pavGroup = new Group();
    pavGroup.position.set(gzx, gzy, gzz);
    pavGroup.rotation.y = gzYaw;
    assetRegistry.mountSlot({
      slot: "pavilion",
      container: pavGroup,
      targetHeight: 6.4,
      mountFallback: () => {},
    });
    parent.add(pavGroup);
  } else {
    b.withFrame(gzx, gzy, gzz, gzYaw, 1, () => {
      // 2단 육각 석조 기단 테라스
      b.addCylinder(matStoneDark, [0, 0.42, 0], [6.4, 0.84, 6.4], undefined, { tapered: true, receiveShadow: true });
      b.addCylinder(matStone, [0, 1.08, 0], [5.4, 0.52, 5.4], undefined, { tapered: true, receiveShadow: true });
      // 6기둥 원목 정자 + 목재 난간
      const colR = 2.15;
      for (let i = 0; i < 6; i += 1) {
        const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
        const cx = Math.cos(a) * colR;
        const cz = Math.sin(a) * colR;
        b.addCylinder(matTimber, [cx, 2.75, cz], [0.32, 3.05, 0.32], undefined, { tapered: true });
        if (i !== 0) {
          const aNext = ((i + 1) / 6) * Math.PI * 2 + Math.PI / 6;
          const nx = Math.cos(aNext) * colR;
          const nz = Math.sin(aNext) * colR;
          const mx = (cx + nx) * 0.5;
          const mz = (cz + nz) * 0.5;
          const segLen = Math.hypot(nx - cx, nz - cz);
          const segYaw = Math.atan2(nx - cx, nz - cz);
          b.addBox(matWood, [mx, 1.92, mz], [0.10, 0.12, segLen], [0, segYaw, 0]);
          b.addBox(matWoodLight, [mx, 1.58, mz], [0.08, 0.08, segLen], [0, segYaw, 0]);
        }
      }
      // 상단 횡보 + 2단 뾰족한 청록 지브리 지붕 + 황금 첨탑
      b.addCylinder(matWood, [0, 4.30, 0], [5.30, 0.30, 5.30]);
      b.addCone(matRoofBase, [0, 5.18, 0], [6.62, 1.60, 6.62], undefined, { color: TONE_ROOF_HEX.teal });
      b.addCone(matRoofBase, [0, 6.35, 0], [3.28, 1.70, 3.28], undefined, { color: TONE_ROOF_HEX.amber });
      b.addSphere(matBrass, [0, 7.28, 0], [0.34, 0.34, 0.34]);
      b.addCylinder(matBrass, [0, 7.68, 0], [0.08, 0.72, 0.08]);
      // 중앙 걸이 등불 (야간 자동 점등) + 석조 원형 벤치
      b.addCylinder(matIron, [0, 3.92, 0], [0.06, 0.65, 0.06]);
      b.addCylinder(matLanternGlass, [0, 3.38, 0], [0.46, 0.54, 0.46]);
      b.addCone(matIron, [0, 3.72, 0], [0.62, 0.22, 0.62]);
      b.addCylinder(matStone, [0, 1.56, 0], [1.45, 0.36, 1.45]);
    });
  }
}

/** 외곽 초원 풍차 언덕을 놓는다. */
export function placeHillWindmills(ctx: SceneContext, pass: WorldRebuildPass): void {
  const { assetRegistry } = ctx.core;
  const { matBrass, matPlasterWarm, matRoofBase, matStone } = ctx.materials;
  const { customBladePivots } = ctx.architecture;
  const { bucketBuilder, gladeFlowerAnchors, villages, worldEpochGroup, zones } = pass;

  // 4a-3. 고리길에서 멀리 보이는 전원 풍차 언덕 최대 6곳
  const hillWindmillCandidates: readonly [number, number, number][] = [
    [-70.0, -118.0, 0.55],
    [118.0, 132.0, -2.15],
    [346.0, -246.0, -1.20],
    [-234.0, -354.0, 0.40],
    [-250.0, 354.0, 2.75],
    [346.0, 176.0, -1.70],
    [-150.0, -330.0, 0.80],
    [232.0, 354.0, 3.05],
  ];
  let placedHillWindmills = 0;
  const hasCustomWindmillModel = assetRegistry.hasCustomModel("windmill");
  for (const [wx, wz, wyaw] of hillWindmillCandidates) {
    if (placedHillWindmills >= 6) break;
    if (isInBrookChannel(wx, wz, 5.0) || !isMeadowGround(ctx, wx, wz)) continue;
    if (zones.some((z) => z.kind !== "plaza" && Math.hypot(wx - z.x, wz - z.z) < z.radius + 5.2)) continue;
    if (villages.some((v) => Math.hypot(wx - v.x, wz - v.z) < v.radius + 5.8)) continue;
    const rd = minRoadDistance(ctx, wx, wz);
    if (rd.dist < rd.halfWidth + 4.0) continue;
    const wgy = getTerrainBaseHeight(ctx, wx, wz);
    if (wgy < 0.20) continue;

    if (hasCustomWindmillModel) {
      const hillMill = new Group();
      hillMill.position.set(wx, wgy, wz);
      hillMill.rotation.y = wyaw;
      assetRegistry.mountSlot({
        slot: "windmill",
        container: hillMill,
        targetHeight: 5.85,
        mountFallback: () => {},
        onMounted: (inst) => {
          if (inst.bladePivot) customBladePivots.push(inst.bladePivot);
        },
      });
      worldEpochGroup.add(hillMill);
    } else {
      bucketBuilder.withFrame(wx, wgy, wz, wyaw, 0.92, () => {
        bucketBuilder.addCylinder(matStone, [0, 0.47, 0], [2.65, 0.95, 2.65], undefined, { tapered: true, castShadow: true, receiveShadow: true });
        bucketBuilder.addCylinder(matPlasterWarm, [0, 2.42, 0], [2.20, 3.05, 2.20], undefined, { tapered: true, castShadow: true, receiveShadow: true });
        bucketBuilder.addCone(matRoofBase, [0, 4.65, 0], [2.32, 1.48, 2.32], undefined, { color: TONE_ROOF_HEX.amber, castShadow: true });
        bucketBuilder.addSphere(matBrass, [0, 5.42, 0], [0.22, 0.30, 0.22]);
      });
    }
    addContactShadow(ctx, bucketBuilder, wx, wz, 2.1, 2.1);
    addGrassClearZone(ctx, wx, wz, 2.5);
    addCameraOccluder(ctx, wx, wz, 1.65, 6.0);
    ctx.spatial.colliders.push({ x: wx, z: wz, r: 1.55 });
    // 풍차 주변 전원 목장 울타리 + 벤치 + 화단 + 소나무/벚나무
    const cY = Math.cos(wyaw);
    const sY = Math.sin(wyaw);
    addFenceRun(ctx, bucketBuilder, wx - cY * 3.8 - sY * 2.4, wz + sY * 3.8 - cY * 2.4, wx + cY * 3.8 - sY * 2.4, wz - sY * 3.8 - cY * 2.4, 5);
    addWoodenBench(ctx, bucketBuilder, wx + sY * 2.8, wz + cY * 2.8, wyaw);
    {
      const fbX = wx + cY * 2.6 + sY * 1.4;
      const fbZ = wz - sY * 2.6 + cY * 1.4;
      addStorybookFlowerbed(ctx, bucketBuilder, fbX, fbZ, wyaw, 1.02, false);
      addContactShadow(ctx, bucketBuilder, fbX, fbZ, 0.92, 0.92);
      addGrassClearZone(ctx, fbX, fbZ, 1.2);
    }
    tryAddMeadowTree(ctx, pass, wx - cY * 4.4, wz + sY * 4.4, 1.26, placedHillWindmills === 0 ? "blossom" : "oak", 1.8, 2.6);
    tryAddMeadowTree(ctx, pass, wx + cY * 4.6 - sY * 1.6, wz - sY * 4.6 - cY * 1.6, 1.32, "pine", 1.8, 2.6);
    gladeFlowerAnchors.push({ x: wx, z: wz, count: 28, minR: 2.8, spread: 4.5 });
    placedHillWindmills += 1;
  }
}

/** 마을 사이 공터의 우물 쉼터와 피크닉 정원을 놓는다. */
export function placeMeadowGlades(ctx: SceneContext, pass: WorldRebuildPass): void {
  const { assetRegistry } = ctx.core;
  const { matPlaster, matRoofBase, matStone, matStoneDark, matTimber, matWaterTile } = ctx.materials;
  const { bucketBuilder, gladeFlowerAnchors, villages, worldEpochGroup, zones } = pass;

  // 4a-4. 마을 사이 넓은 공터 우물 쉼터와 피크닉 정원
  const meadowGlades: readonly [number, number, "oak" | "blossom", number, boolean][] = [
    [-28.0, -22.0, "blossom", 0.55, true],
    [29.0, -22.5, "oak", -0.60, false],
    [31.0, 36.0, "blossom", -2.35, true],
    [-31.0, 35.0, "oak", 2.35, false],
    [-68.0, -38.0, "blossom", 0.85, false],
    [70.0, -38.0, "oak", -0.85, true],
    [0.0, -38.0, "blossom", 0.0, false],
    [-28.0, 74.0, "blossom", 2.65, false],
    [29.0, 76.0, "oak", -2.65, true],
    [-104.0, -18.0, "oak", 1.15, false],
    [106.0, -16.0, "blossom", -1.15, true],
    [-86.0, 78.0, "blossom", 2.15, false],
    [88.0, 76.0, "oak", -2.15, false],
    [24.0, -140.0, "blossom", 0.15, true],
    [-24.0, 146.0, "oak", 3.0, true],
    [104.0, -196.0, "blossom", 0.40, true],
    [-216.0, -308.0, "oak", 2.90, true],
    [-300.0, -262.0, "blossom", -1.40, false],
    [300.0, -240.0, "oak", 1.40, true],
    [-250.0, 300.0, "blossom", 0.20, true],
    [232.0, 106.0, "oak", 3.10, false],
    [-232.0, -106.0, "blossom", 0.10, true],
    [104.0, 250.0, "oak", 1.30, false],
  ];
  const hasCustomWell = assetRegistry.hasCustomModel("well");
  let placedGlades = 0;
  for (const [gx, gz, treeKind, faceYaw, withWell] of meadowGlades) {
    if (placedGlades >= 24) break;
    const gy = getTerrainBaseHeight(ctx, gx, gz);
    if (gy < 0.20 || isInBrookChannel(gx, gz, 3.6) || !isMeadowGround(ctx, gx, gz)) continue;
    if (zones.some((z) => z.kind !== "plaza" && Math.hypot(gx - z.x, gz - z.z) < z.radius + 3.8)) continue;
    if (villages.some((v) => Math.hypot(gx - v.x, gz - v.z) < v.radius + 4.2)) continue;
    const rd = minRoadDistance(ctx, gx, gz);
    if (rd.dist < rd.halfWidth + 3.0) continue;

    if (withWell) {
      if (hasCustomWell) {
        const wellGrp = new Group();
        wellGrp.position.set(gx, gy, gz);
        wellGrp.rotation.y = faceYaw;
        assetRegistry.mountSlot({ slot: "well", container: wellGrp, targetHeight: 2.35, onMounted: (instance) => bindWellWater(ctx, instance), mountFallback: () => {} });
        worldEpochGroup.add(wellGrp);
      } else {
        bucketBuilder.withFrame(gx, gy, gz, faceYaw, 0.92, () => {
          bucketBuilder.addCylinder(matStoneDark, [0, 0.09, 0], [1.80, 0.18, 1.80], undefined, { tapered: true, receiveShadow: true });
          bucketBuilder.addCylinder(matStone, [0, 0.44, 0], [1.46, 0.68, 1.46], undefined, { castShadow: true, receiveShadow: true });
          bucketBuilder.addCylinder(matWaterTile, [0, 0.66, 0], [1.16, 0.26, 1.16]);
          bucketBuilder.addPitchedRoof(matRoofBase, matPlaster, matTimber, {
            y: 1.72,
            width: 1.58,
            height: 0.60,
            depth: 1.20,
            roofColor: TONE_ROOF_HEX.cerulean,
            includeGableWall: false,
            castShadow: true,
          });
        });
      }
      addContactShadow(ctx, bucketBuilder, gx, gz, 1.30, 1.30);
      addGrassClearZone(ctx, gx, gz, 1.55);
      ctx.spatial.colliders.push({ x: gx, z: gz, r: 0.96 });
      tryAddMeadowTree(ctx, pass, gx - Math.cos(faceYaw) * 2.8, gz + Math.sin(faceYaw) * 2.8, 1.18, treeKind, 1.6, 2.5);
      addWoodenBench(ctx, bucketBuilder, gx + Math.sin(faceYaw) * 2.2, gz + Math.cos(faceYaw) * 2.2, faceYaw);
      addHangingStreetlamp(ctx, bucketBuilder, gx + Math.cos(faceYaw) * 2.3, gz - Math.sin(faceYaw) * 2.3, faceYaw - 1.2, true);
    } else {
      tryAddMeadowTree(ctx, pass, gx, gz, 1.20, treeKind, 1.6, 2.5);
      addWoodenBench(ctx, bucketBuilder, gx + Math.sin(faceYaw) * 1.95, gz + Math.cos(faceYaw) * 1.95, faceYaw);
      addBushAndRockCluster(ctx, bucketBuilder, gx - Math.cos(faceYaw) * 2.05, gz + Math.sin(faceYaw) * 2.05, 0.96);
      if (placedGlades % 2 === 0) {
        addHangingStreetlamp(ctx, bucketBuilder, gx - Math.sin(faceYaw) * 2.2, gz - Math.cos(faceYaw) * 2.2, faceYaw + Math.PI, true);
      }
    }

    const bedX = gx + Math.cos(faceYaw) * 2.15;
    const bedZ = gz - Math.sin(faceYaw) * 2.15;
    const bedY = getTerrainBaseHeight(ctx, bedX, bedZ);
    if (bedY >= 0.16 && !withWell) {
      addStorybookFlowerbed(ctx, bucketBuilder, bedX, bedZ, faceYaw + 0.4, 0.96, treeKind === "blossom");
      addContactShadow(ctx, bucketBuilder, bedX, bedZ, 0.90, 0.90);
      addGrassClearZone(ctx, bedX, bedZ, 1.15);
    }
    gladeFlowerAnchors.push({ x: gx, z: gz, count: 22, minR: 2.3, spread: 3.4 });
    placedGlades += 1;
  }
}

/** 산맥 경계 층상 암반을 두른다. */
export function placeFoothillCrags(ctx: SceneContext, pass: WorldRebuildPass): void {
  const { assetRegistry } = ctx.core;
  const { bucketBuilder, placedMicroProps, villages } = pass;

  // (e) 산맥 경계 층상 암반 (foothill-crag.glb)
  if (assetRegistry.hasCustomModel("foothill-crag")) {
    const cragCount = WORLD_FOOTHILL_CRAG_COUNT;
    for (let ci = 0; ci < cragCount; ci += 1) {
      const ang = (ci / cragCount) * Math.PI * 2 + (hash2(ci * 2.9, 6.7) - 0.5) * 0.12;
      const rad = WORLD_FOOTHILL_CRAG_MIN_RADIUS + hash2(ci * 5.1, 14.3) * 13.0;
      const cx = Math.cos(ang) * rad;
      const cz = Math.sin(ang) * rad;
      if (isInBrookChannel(cx, cz, 4.5)) continue;
      if (villages.some((v) => Math.hypot(cx - v.x, cz - v.z) < v.radius + 4.5)) continue;
      const cy = getTerrainBaseHeight(ctx, cx, cz);
      if (cy < 0.18 || !isMeadowGround(ctx, cx, cz)) continue;
      const csc = 0.88 + hash2(cx, cz) * 0.58;
      queueInstancedSlot(ctx, "foothill-crag", {
        x: cx,
        y: cy - 0.14,
        z: cz,
        rotationY: ang + Math.PI * 0.5 + (hash2(cz, cx) - 0.5) * 0.8,
        scale: csc,
      });
      addContactShadow(ctx, bucketBuilder, cx, cz, 2.1 * csc, 1.6 * csc, ang);
      addGrassClearZone(ctx, cx, cz, 2.4 * csc);
      ctx.spatial.colliders.push({ x: cx, z: cz, r: 1.9 * csc });
      placedMicroProps.add(cx, cz, 2.4 * csc);
    }
  }
}

/** 외곽 고대 석조 아치를 놓는다. */
export function placeRuinArches(ctx: SceneContext, pass: WorldRebuildPass): void {
  const { assetRegistry } = ctx.core;
  const { bucketBuilder, gladeFlowerAnchors, placedMicroProps } = pass;

  // (f) 외곽 탐험용 이끼 낀 고대 석조 아치 (ruin-arch.glb, 고리길 길목)
  if (assetRegistry.hasCustomModel("ruin-arch")) {
    const ruinCandidates: readonly [number, number, number][] = [
      [92.0, -182.0, 0.35],
      [-92.0, -182.0, -0.35],
      [138.0, -308.0, 0.80],
      [-346.0, -238.0, 1.45],
      [-94.0, 186.0, 2.80],
      [94.0, 226.0, -2.80],
      [-138.0, 308.0, 2.35],
      [346.0, 236.0, -1.45],
    ];
    let ruinsPlaced = 0;
    for (const [rx, rz, ryaw] of ruinCandidates) {
      if (ruinsPlaced >= 8) break;
      if (!isClearPropSpot(ctx, pass, rx, rz, 3.2) || hasPropOverlap(ctx, pass, rx, rz, 2.8)) continue;
      const ry = getTerrainBaseHeight(ctx, rx, rz);
      queueInstancedSlot(ctx, "ruin-arch", { x: rx, y: ry - 0.04, z: rz, rotationY: ryaw, scale: 1.05 });
      addContactShadow(ctx, bucketBuilder, rx, rz, 1.95, 0.95, ryaw);
      addGrassClearZone(ctx, rx, rz, 2.25);
      placedMicroProps.add(rx, rz, 2.8);
      gladeFlowerAnchors.push({ x: rx, z: rz, count: 16, minR: 1.8, spread: 3.4 });
      ruinsPlaced += 1;
    }
  }
}

/** 별빛 등대 회전 빔을 갱신한다. */
export function updateLighthouseBeam(ctx: SceneContext, frame: SceneFrame): void {
  const { lighthouseBeamPivot, matLighthouseBeam } = ctx.landmarks;
  const { elapsed, nightFactor } = frame;
  // 서쪽 언덕 「별빛 등대」 야간·노을 회전 볼류메트릭 빔 콘
  const lhBeamFade = smoothstep(0.16, 0.72, nightFactor);
  lighthouseBeamPivot.visible = lhBeamFade > 0.01;
  if (lighthouseBeamPivot.visible) {
    lighthouseBeamPivot.rotation.y = elapsed * 0.44;
    matLighthouseBeam.uniforms["uAlpha"]!.value = lhBeamFade * 0.34;
  }
}
