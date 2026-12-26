import {
  AdditiveBlending,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  OctahedronGeometry,
  Points,
  PointsMaterial,
  RingGeometry,
  TorusGeometry,
  type Material,
} from "three";
import {
  STELE_CHAPTERS,
  STELE_CLEARING_CENTER,
  isSteleDiscovered,
  type SteleChapterSpec,
  type SteleGlyphKind,
  type SteleSlug,
} from "./data.js";

/**
 * 유적의 숲 비석 이야기 3D 스테이지.
 *
 * - 다섯 비석 앞면과 잠든 돌 수호상 이마에 고유 기하 문양 메달리온을 배치한다.
 * - 미발견 시 은은한 달빛 청옥색으로 깜빡이고, 발견 시 따뜻한 금빛 옥색으로 깨어난다.
 * - 발견 직후에는 사전 할당된 파티클 풀(메모리 할당 0)로 빛가루가 떠오르며,
 *   여섯 조각을 모두 맞추면 비석터 한가운데에 고대 이야기의 빛무리가 고요히 맴돈다.
 */

const CULL_DISTANCE_SQ = 175 * 175;
const MOTE_POOL_COUNT = 36;
const RING_MOTE_COUNT = 18;

const UNDISCOVERED_COLOR = new Color(0x7cd8c4);
const DISCOVERED_COLOR = new Color(0xf5c869);
const COMPLETE_COLOR = new Color(0xffe49e);
const SCRATCH_COLOR = new Color();

export interface SteleStageOptions {
  /** 월드 좌표 (x, z)의 지면 높이를 돌려주는 함수(`WorldActivityEngineContext.getGroundHeight`). */
  readonly groundHeight: (worldX: number, worldZ: number) => number;
  readonly initialRecords?: Readonly<Record<string, number>> | undefined;
  /** 지역 중심의 월드 좌표(`REGION_PLACEMENTS.forest`). 기본(0, 0). */
  readonly regionOffset?: { readonly x: number; readonly z: number } | undefined;
  readonly isReducedMotion?: (() => boolean) | undefined;
}

export interface SteleStageFrame {
  readonly dt: number;
  readonly elapsed: number;
  readonly night: number;
  readonly cameraX: number;
  readonly cameraZ: number;
  readonly reducedMotion?: boolean | undefined;
}

export interface SteleStoryStageHandle {
  readonly root: Group;
  readonly culling: {
    readonly x: number;
    readonly z: number;
    readonly showDistance: number;
    readonly hideDistance: number;
  };
  syncRecords(records: Readonly<Record<string, number>> | undefined): void;
  pulseChapter(slug: SteleSlug): void;
  onCommand(command: string, payload?: unknown): void;
  update(frame: SteleStageFrame): void;
  dispose(): void;
}

interface GlyphNode {
  readonly chapter: SteleChapterSpec;
  readonly group: Group;
  readonly halo: Mesh;
  readonly ringMat: MeshBasicMaterial;
  readonly glyphMat: MeshBasicMaterial;
  readonly baseX: number;
  readonly baseY: number;
  readonly baseZ: number;
  discovered: boolean;
  pulseAge: number;
}

interface BurstMote {
  active: boolean;
  age: number;
  life: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
}

function buildGlyphMeshes(
  kind: SteleGlyphKind,
  material: MeshBasicMaterial,
  sharedGeos: {
    readonly bar: BoxGeometry;
    readonly diamond: OctahedronGeometry;
    readonly ring: RingGeometry;
    readonly torus: TorusGeometry;
  },
): Group {
  const holder = new Group();
  switch (kind) {
    case "root": {
      // 갈라지는 뿌리 문양: 중앙 줄기 + 대칭 두 갈래 + 중심 보석
      const stem = new Mesh(sharedGeos.bar, material);
      stem.scale.set(0.055, 0.34, 0.02);
      holder.add(stem);
      for (const side of [-1, 1]) {
        const branch = new Mesh(sharedGeos.bar, material);
        branch.scale.set(0.045, 0.22, 0.02);
        branch.position.set(side * 0.09, -0.09, 0);
        branch.rotation.z = side * 0.62;
        holder.add(branch);
      }
      const seed = new Mesh(sharedGeos.diamond, material);
      seed.scale.setScalar(0.065);
      seed.position.set(0, 0.14, 0);
      holder.add(seed);
      break;
    }
    case "arch": {
      // 반쯤 열린 돌문 아치 문양
      const ring = new Mesh(sharedGeos.torus, material);
      ring.scale.set(0.18, 0.18, 0.06);
      holder.add(ring);
      const pillar = new Mesh(sharedGeos.bar, material);
      pillar.scale.set(0.05, 0.26, 0.02);
      pillar.position.set(-0.14, -0.04, 0);
      holder.add(pillar);
      const keystone = new Mesh(sharedGeos.diamond, material);
      keystone.scale.setScalar(0.06);
      keystone.position.set(0, 0.17, 0);
      holder.add(keystone);
      break;
    }
    case "lamp": {
      // 빛버섯 등불 마름모 문양
      const core = new Mesh(sharedGeos.diamond, material);
      core.scale.set(0.11, 0.16, 0.05);
      holder.add(core);
      const halo = new Mesh(sharedGeos.ring, material);
      halo.scale.setScalar(0.2);
      holder.add(halo);
      break;
    }
    case "tower": {
      // 고대 탑과 꼭대기 잎 문양
      const spire = new Mesh(sharedGeos.bar, material);
      spire.scale.set(0.09, 0.3, 0.02);
      spire.position.set(0, -0.04, 0);
      holder.add(spire);
      const crown = new Mesh(sharedGeos.diamond, material);
      crown.scale.set(0.11, 0.09, 0.05);
      crown.position.set(0, 0.16, 0);
      holder.add(crown);
      const base = new Mesh(sharedGeos.bar, material);
      base.scale.set(0.22, 0.04, 0.02);
      base.position.set(0, -0.18, 0);
      holder.add(base);
      break;
    }
    case "wave": {
      // 바람결 문양: 기울어진 세 줄기
      for (let i = -1; i <= 1; i += 1) {
        const line = new Mesh(sharedGeos.bar, material);
        line.scale.set(0.24 - Math.abs(i) * 0.04, 0.036, 0.02);
        line.position.set(0, i * 0.1, 0);
        line.rotation.z = 0.22;
        holder.add(line);
      }
      break;
    }
    case "guardian": {
      // 수호의 별 문양: 겹친 십자 별 + 바깥 고리
      const ring = new Mesh(sharedGeos.torus, material);
      ring.scale.set(0.24, 0.24, 0.07);
      holder.add(ring);
      const vert = new Mesh(sharedGeos.diamond, material);
      vert.scale.set(0.08, 0.22, 0.04);
      holder.add(vert);
      const horiz = new Mesh(sharedGeos.diamond, material);
      horiz.scale.set(0.22, 0.08, 0.04);
      holder.add(horiz);
      break;
    }
  }
  return holder;
}

export function createSteleStoryStage(options: SteleStageOptions): SteleStoryStageHandle {
  const root = new Group();
  root.name = "activity:stele-story";
  const offX = options.regionOffset?.x ?? 0;
  const offZ = options.regionOffset?.z ?? 0;
  root.position.set(offX, 0, offZ);

  const sharedGeos = {
    bar: new BoxGeometry(1, 1, 1),
    diamond: new OctahedronGeometry(1, 0),
    ring: new RingGeometry(0.76, 1.0, 24),
    torus: new TorusGeometry(1, 0.16, 8, 24),
  };
  const haloGeo = new RingGeometry(0.32, 0.42, 28);
  const ownedGeometries: BufferGeometry[] = [
    sharedGeos.bar,
    sharedGeos.diamond,
    sharedGeos.ring,
    sharedGeos.torus,
    haloGeo,
  ];
  const ownedMaterials: Material[] = [];

  const nodes: GlyphNode[] = [];
  const nodeBySlug = new Map<SteleSlug, GlyphNode>();

  for (const chapter of STELE_CHAPTERS) {
    const ringMat = new MeshBasicMaterial({
      color: UNDISCOVERED_COLOR.clone(),
      transparent: true,
      opacity: 0.46,
      side: DoubleSide,
      depthWrite: false,
      blending: AdditiveBlending,
    });
    const glyphMat = new MeshBasicMaterial({
      color: UNDISCOVERED_COLOR.clone(),
      transparent: true,
      opacity: 0.72,
      side: DoubleSide,
      depthWrite: false,
      blending: AdditiveBlending,
    });
    ownedMaterials.push(ringMat, glyphMat);

    const group = new Group();
    const groundY = options.groundHeight(offX + chapter.stoneX, offZ + chapter.stoneZ);
    const forwardDist = chapter.isGuardian ? 2.15 : chapter.stoneScale * 0.17 + 0.14;
    const baseX = chapter.stoneX + Math.sin(chapter.stoneYaw) * forwardDist;
    const baseZ = chapter.stoneZ + Math.cos(chapter.stoneYaw) * forwardDist;
    const baseY = groundY + (chapter.isGuardian ? 4.25 : chapter.stoneScale * 0.62);

    group.position.set(baseX, baseY, baseZ);
    group.rotation.y = chapter.stoneYaw;
    const scale = chapter.isGuardian ? 1.55 : Math.max(0.88, chapter.stoneScale * 0.36);
    group.scale.setScalar(scale);

    const halo = new Mesh(haloGeo, ringMat);
    group.add(halo);
    group.add(buildGlyphMeshes(chapter.glyph, glyphMat, sharedGeos));
    root.add(group);

    const node: GlyphNode = {
      chapter,
      group,
      halo,
      ringMat,
      glyphMat,
      baseX,
      baseY,
      baseZ,
      discovered: false,
      pulseAge: 99,
    };
    nodes.push(node);
    nodeBySlug.set(chapter.slug, node);
  }

  // 발견 직후 떠오르는 빛가루 풀 (사전 할당)
  const motePositions = new Float32Array(MOTE_POOL_COUNT * 3);
  const motes: BurstMote[] = Array.from({ length: MOTE_POOL_COUNT }, () => ({
    active: false,
    age: 0,
    life: 1,
    x: 0,
    y: -999,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
  }));
  for (let i = 0; i < MOTE_POOL_COUNT; i += 1) {
    motePositions[i * 3 + 1] = -999;
  }
  const moteGeo = new BufferGeometry();
  const moteAttr = new BufferAttribute(motePositions, 3);
  moteGeo.setAttribute("position", moteAttr);
  const moteMat = new PointsMaterial({
    color: 0xffe49e,
    size: 0.24,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
    blending: AdditiveBlending,
  });
  const motePoints = new Points(moteGeo, moteMat);
  motePoints.frustumCulled = false;
  motePoints.visible = false;
  root.add(motePoints);
  ownedGeometries.push(moteGeo);
  ownedMaterials.push(moteMat);

  // 여섯 조각 완성 시 비석터 가운데를 맴도는 고대 이야기 빛무리
  const ringPositions = new Float32Array(RING_MOTE_COUNT * 3);
  const ringGeo = new BufferGeometry();
  const ringAttr = new BufferAttribute(ringPositions, 3);
  ringGeo.setAttribute("position", ringAttr);
  const ringMat = new PointsMaterial({
    color: 0xfbe29b,
    size: 0.28,
    transparent: true,
    opacity: 0.78,
    depthWrite: false,
    blending: AdditiveBlending,
  });
  const clearingCenterY = options.groundHeight(
    offX + STELE_CLEARING_CENTER.x,
    offZ + STELE_CLEARING_CENTER.z,
  );
  const clearingMotes = new Points(ringGeo, ringMat);
  clearingMotes.frustumCulled = false;
  clearingMotes.visible = false;
  root.add(clearingMotes);
  ownedGeometries.push(ringGeo);
  ownedMaterials.push(ringMat);

  let allComplete = false;
  let activeMoteCount = 0;

  const syncRecords = (records: Readonly<Record<string, number>> | undefined): void => {
    let foundCount = 0;
    for (const node of nodes) {
      node.discovered = isSteleDiscovered(records, node.chapter.slug);
      if (node.discovered) foundCount += 1;
    }
    allComplete = foundCount === STELE_CHAPTERS.length;
    clearingMotes.visible = allComplete;
  };

  const pulseChapter = (slug: SteleSlug): void => {
    const node = nodeBySlug.get(slug);
    if (!node) return;
    node.pulseAge = 0;
    let spawned = 0;
    for (let i = 0; i < MOTE_POOL_COUNT && spawned < 16; i += 1) {
      const m = motes[i]!;
      if (m.active && spawned < 12) continue;
      const angle = (spawned / 16) * Math.PI * 2 + node.chapter.index * 0.7;
      const spread = 0.22 + (spawned % 4) * 0.14;
      m.active = true;
      m.age = 0;
      m.life = 1.25 + (spawned % 3) * 0.3;
      m.x = node.baseX + Math.cos(angle) * spread;
      m.y = node.baseY - 0.15 + (spawned % 5) * 0.08;
      m.z = node.baseZ + Math.sin(angle) * spread;
      m.vx = Math.cos(angle) * 0.35;
      m.vy = 0.85 + (spawned % 4) * 0.28;
      m.vz = Math.sin(angle) * 0.35;
      spawned += 1;
    }
    activeMoteCount = MOTE_POOL_COUNT;
    motePoints.visible = true;
  };

  syncRecords(options.initialRecords);

  const update = (frame: SteleStageFrame): void => {
    const camLocalX = frame.cameraX - offX;
    const camLocalZ = frame.cameraZ - offZ;
    const dx = camLocalX - STELE_CLEARING_CENTER.x;
    const dz = camLocalZ - (STELE_CLEARING_CENTER.z - 20);
    const inRange = dx * dx + dz * dz <= CULL_DISTANCE_SQ;
    root.visible = inRange;
    if (!inRange) return;

    const reduced = frame.reducedMotion ?? options.isReducedMotion?.() ?? false;
    const motion = reduced ? 0 : 1;
    const nightBoost = 1 + frame.night * 0.35;

    for (const node of nodes) {
      if (node.pulseAge < 2.2) {
        node.pulseAge += frame.dt;
      }
      const pulse = node.pulseAge < 1.6 ? Math.sin((1 - node.pulseAge / 1.6) * Math.PI) : 0;
      const bob = motion * Math.sin(frame.elapsed * 1.6 + node.chapter.index * 1.1) * 0.06;
      node.group.position.y = node.baseY + bob;
      node.halo.rotation.z = motion * (frame.elapsed * (node.discovered ? 0.38 : 0.16) + node.chapter.index);

      const haloScale = 1 + pulse * 0.55;
      node.halo.scale.setScalar(haloScale);

      const targetColor = allComplete
        ? COMPLETE_COLOR
        : node.discovered
          ? DISCOVERED_COLOR
          : UNDISCOVERED_COLOR;
      SCRATCH_COLOR.copy(targetColor);
      node.ringMat.color.copy(SCRATCH_COLOR);
      node.glyphMat.color.copy(SCRATCH_COLOR);

      const shimmer = 0.86 + 0.14 * Math.sin(frame.elapsed * 2.4 + node.chapter.index * 1.7) * motion;
      const baseRingOpacity = node.discovered ? 0.58 : 0.32;
      const baseGlyphOpacity = node.discovered ? 0.92 : 0.62;
      node.ringMat.opacity = Math.min(1, (baseRingOpacity * shimmer + pulse * 0.38) * nightBoost);
      node.glyphMat.opacity = Math.min(1, (baseGlyphOpacity * shimmer + pulse * 0.25) * nightBoost);
    }

    if (activeMoteCount > 0) {
      let alive = 0;
      for (let i = 0; i < MOTE_POOL_COUNT; i += 1) {
        const m = motes[i]!;
        if (!m.active) continue;
        m.age += frame.dt;
        if (m.age >= m.life) {
          m.active = false;
          motePositions[i * 3 + 1] = -999;
          continue;
        }
        m.x += m.vx * frame.dt;
        m.y += m.vy * frame.dt;
        m.z += m.vz * frame.dt;
        m.vx *= 0.96;
        m.vz *= 0.96;
        motePositions[i * 3] = m.x;
        motePositions[i * 3 + 1] = m.y;
        motePositions[i * 3 + 2] = m.z;
        alive += 1;
      }
      activeMoteCount = alive;
      motePoints.visible = alive > 0;
      moteAttr.needsUpdate = true;
    }

    if (allComplete) {
      for (let i = 0; i < RING_MOTE_COUNT; i += 1) {
        const phase = (i / RING_MOTE_COUNT) * Math.PI * 2 + frame.elapsed * 0.24 * motion;
        const radius = 5.2 + Math.sin(phase * 3 + frame.elapsed * 0.4 * motion) * 0.7;
        ringPositions[i * 3] = STELE_CLEARING_CENTER.x + Math.cos(phase) * radius;
        ringPositions[i * 3 + 1] = clearingCenterY + 1.4 + Math.sin(phase * 2 + frame.elapsed * 0.9 * motion) * 0.55;
        ringPositions[i * 3 + 2] = STELE_CLEARING_CENTER.z + Math.sin(phase) * radius;
      }
      ringAttr.needsUpdate = true;
      ringMat.opacity = Math.min(0.95, (0.58 + frame.night * 0.28) * (0.85 + 0.15 * Math.sin(frame.elapsed * 1.4)));
    }
  };

  const dispose = (): void => {
    for (const geo of ownedGeometries) geo.dispose();
    for (const mat of ownedMaterials) mat.dispose();
  };

  const onCommand = (command: string, payload?: unknown): void => {
    if (command === "sync" && payload && typeof payload === "object") {
      syncRecords(payload as Readonly<Record<string, number>>);
    } else if (command === "pulse" && payload && typeof payload === "object") {
      const p = payload as { readonly slug?: SteleSlug; readonly records?: Readonly<Record<string, number>> };
      if (p.records) syncRecords(p.records);
      if (p.slug) pulseChapter(p.slug);
    }
  };

  return {
    root,
    culling: {
      x: offX + STELE_CLEARING_CENTER.x,
      z: offZ + STELE_CLEARING_CENTER.z - 20,
      showDistance: 165,
      hideDistance: 185,
    },
    syncRecords,
    pulseChapter,
    onCommand,
    update,
    dispose,
  };
}
