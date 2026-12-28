import {
  BufferAttribute, BufferGeometry, CanvasTexture, Color, DoubleSide, Group, IcosahedronGeometry, InstancedMesh, Mesh,
  MeshBasicMaterial, MeshStandardMaterial, Object3D, RingGeometry, Sprite, SpriteMaterial,
} from "three";
import { COURT_YAW } from "./court-layout.js";
import { loadSeesawModel, SEESAW_PIVOT_Y, seesawRig } from "./court.js";
import type { WorldActivityEngineContext, WorldActivityEngineFrame } from "../activity-contract.js";
import { pickActivityText } from "../activity-contract.js";
import { GRADE_TEXT } from "./seesaw-copy.js";
import { ORIGIN } from "./seesaw-place.js";
import { type Grade, PAD_X, type SeesawSim, type SkyLantern, TILT_MAX } from "./seesaw-sim.js";

const LANTERN_POOL = 12;
const CLOUD_BANKS = 11;
const PUFFS = 7;
const CLOUDS = CLOUD_BANKS * PUFFS;
const LEAVES = 26;
const RING_LEAD_SEC = 0.85;
const GRADE_COLORS: Record<Grade, string> = { perfect: "#ffd75e", good: "#8ff0d0", miss: "#ff9aa8" };

const hash = (i: number): number => {
  const n = Math.sin(i * 91.7 + 4.1) * 43758.5453;
  return n - Math.floor(n);
};

function gradeSprite(text: string, color: string): Sprite {
  const canvas = document.createElement("canvas");
  canvas.width = 384;
  canvas.height = 128;
  const g = canvas.getContext("2d");
  if (g) {
    g.font = "800 76px system-ui, sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.lineJoin = "round";
    g.lineWidth = 18;
    g.strokeStyle = "rgba(34, 26, 52, .92)";
    g.strokeText(text, 192, 66);
    g.fillStyle = color;
    g.fillText(text, 192, 66);
  }
  const sprite = new Sprite(new SpriteMaterial({ map: new CanvasTexture(canvas), transparent: true, depthTest: false, toneMapped: false }));
  sprite.renderOrder = 12;
  sprite.visible = false;
  return sprite;
}

function leafGeometry(): BufferGeometry {
  const outline = [[0, 1], [0.24, 0.5], [0.8, 0.5], [0.5, 0.1], [0.62, -0.4], [0, -0.28], [-0.62, -0.4], [-0.5, 0.1], [-0.8, 0.5], [-0.24, 0.5]] as const;
  const points: number[] = [0, 0.1, 0.12];
  const index: number[] = [];
  for (const [i, [x, y]] of outline.entries()) {
    points.push(x, y, 0);
    index.push(0, i + 1, ((i + 1) % outline.length) + 1);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(points), 3));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}

interface LanternView {
  readonly root: Group;
  readonly glow: Mesh;
  source: SkyLantern | null;
  age: number;
  leaving: number;
}

/** 등불, 박자 고리, 구름, 바람 낙엽처럼 뛰는 동안에만 보이는 것들을 맡는다. */
export function createSeesawStage(ctx: WorldActivityEngineContext) {
  const root = new Group();
  root.name = "maple-seesaw-play";
  root.position.set(ORIGIN.x, ORIGIN.y, ORIGIN.z);
  root.rotation.y = COURT_YAW;
  const play = new Group();
  play.visible = false;
  root.add(play);

  const lit = new MeshStandardMaterial({ vertexColors: true, color: 0xff9d3f, emissive: 0xff6a14, emissiveIntensity: 0.6, roughness: 0.9 });
  const dim = new MeshStandardMaterial({ vertexColors: true, color: 0xe9a465, emissive: 0x9c3f14, emissiveIntensity: 0.2, roughness: 0.9 });
  const frame = new MeshStandardMaterial({ vertexColors: true, roughness: 0.6 });
  const views: LanternView[] = [];
  let disposed = false;
  void loadSeesawModel().then((model) => {
    const paper = model.getObjectByName("LanternGlow");
    const ribs = model.getObjectByName("Lantern");
    if (disposed || !(paper instanceof Mesh) || !(ribs instanceof Mesh)) return;
    for (let i = 0; i < LANTERN_POOL; i += 1) {
      const node = new Group();
      const glow = new Mesh(paper.geometry, dim);
      node.add(glow, new Mesh(ribs.geometry, frame));
      node.visible = false;
      play.add(node);
      views.push({ root: node, glow, source: null, age: 0, leaving: 0 });
    }
  }).catch((error: unknown) => console.warn("[the-world] Failed to load sky lanterns", error));

  const ringMaterial = new MeshBasicMaterial({ color: 0xffffff, transparent: true, depthTest: false, side: DoubleSide, toneMapped: false });
  const targetMaterial = ringMaterial.clone();
  const target = new Mesh(new RingGeometry(0.86, 0.95, 48), targetMaterial);
  const closing = new Mesh(new RingGeometry(0.93, 1, 48), ringMaterial);
  target.renderOrder = closing.renderOrder = 11;
  play.add(target, closing);

  const popups = {} as Record<Grade, Sprite>;
  for (const grade of ["perfect", "good", "miss"] as const) {
    popups[grade] = gradeSprite(pickActivityText(GRADE_TEXT[grade], ctx.getLocale()), GRADE_COLORS[grade]);
    play.add(popups[grade]);
  }
  let popup: { sprite: Sprite; x: number; y: number; age: number } | null = null;

  const dummy = new Object3D();
  const cloudMaterial = new MeshStandardMaterial({ color: 0xfff1e6, roughness: 1, emissive: 0x7f8fd0, emissiveIntensity: 0.12 });
  const clouds = new InstancedMesh(new IcosahedronGeometry(1, 2), cloudMaterial, CLOUDS);
  clouds.frustumCulled = false;
  clouds.visible = false;
  play.add(clouds);
  const leafMaterial = new MeshStandardMaterial({ color: 0xffffff, side: DoubleSide, roughness: 0.8 });
  const leaves = new InstancedMesh(leafGeometry(), leafMaterial, LEAVES);
  leaves.frustumCulled = false;
  leaves.visible = false;
  const palette = [0xd9402c, 0xf0792b, 0xf5b63c];
  const tint = new Color();
  for (let i = 0; i < LEAVES; i += 1) leaves.setColorAt(i, tint.setHex(palette[i % palette.length]!));
  play.add(leaves);

  let sim: SeesawSim | null = null;
  let cloudRise = 0;
  let restTilt = TILT_MAX;

  function syncLanterns(current: SeesawSim, dt: number, elapsed: number, reduced: boolean): void {
    for (const view of views) {
      if (!view.source) continue;
      if (view.source.state !== "waiting" || !current.lanterns.includes(view.source)) view.leaving += dt;
      // 잡은 등불은 환하게 커지며 하늘로 떠나고, 놓친 등불은 어둡게 사라진다.
      const caught = view.source.state === "caught";
      if (view.leaving > (caught ? 0.9 : 0.35)) {
        view.source = null;
        view.root.visible = false;
      }
    }
    for (const lantern of current.lanterns) {
      if (lantern.state !== "waiting" || views.some((v) => v.source === lantern)) continue;
      // 등불길은 솟는 순간 이어지고, 낮은 등불은 다음 두 개까지만 미리 보인다.
      if (lantern.flight > current.flight + (current.spec.chain ? 0 : 2)) continue;
      const free = views.find((v) => v.source === null);
      if (!free) break;
      free.source = lantern;
      free.age = -(current.spec.chain ? (lantern.y % 3) * 0.05 : 0);
      free.leaving = 0;
    }
    for (const [i, view] of views.entries()) {
      const { source } = view;
      if (!source) continue;
      view.age += dt;
      const now = source.flight === current.flight;
      const caught = source.state === "caught";
      view.glow.material = now || caught ? lit : dim;
      const pop = Math.min(1, Math.max(0, view.age * 5));
      const sway = reduced ? 0 : Math.sin(elapsed * 1.4 + i * 2.1);
      view.root.visible = pop > 0;
      view.root.position.set(source.x + sway * 0.06, source.y + (caught ? view.leaving * view.leaving * 5 : sway * 0.05), 0);
      view.root.rotation.set(0, elapsed * (caught ? 6 : 0.3) + i, sway * 0.08);
      const leave = view.leaving > 0 ? (caught ? 1 + view.leaving * 0.5 - Math.max(0, view.leaving - 0.6) * 4 : 1 - view.leaving / 0.35) : 1;
      view.root.scale.setScalar(Math.max(0.01, pop * leave * (now || caught ? 0.92 : 0.6)));
    }
  }

  return {
    root,
    begin(next: SeesawSim): void {
      sim = next;
      play.visible = true;
      cloudRise = 0;
      popup = null;
      for (const s of Object.values(popups)) s.visible = false;
      for (const view of views) {
        view.source = null;
        view.root.visible = false;
      }
    },
    end(): void {
      sim = null;
      play.visible = false;
      restTilt = seesawRig.tilt >= 0 ? TILT_MAX : -TILT_MAX;
    },
    showGrade(grade: Grade, x: number, y: number): void {
      if (popup) popup.sprite.visible = false;
      popup = { sprite: popups[grade], x, y, age: 0 };
    },
    update(f: WorldActivityEngineFrame): void {
      const reduced = ctx.isReducedMotion();
      if (!sim) {
        // 아무도 없을 때 널은 한쪽으로 기울어 쉰다.
        seesawRig.tilt += (restTilt - seesawRig.tilt) * Math.min(1, f.dt * 3);
        return;
      }
      seesawRig.tilt = sim.tilt;
      lit.emissiveIntensity = 0.55 + f.night * 1.35;
      dim.emissiveIntensity = 0.16 + f.night * 0.3;
      syncLanterns(sim, f.dt, f.elapsed, reduced);

      const { countdown } = sim;
      const flyer = sim.flyer === "admiral" ? sim.admiral : sim.commander;
      const near = countdown === null ? 0 : 1 - Math.max(0, countdown) / RING_LEAD_SEC;
      const show = near > 0 && !sim.pressed && flyer.vy <= 0;
      closing.visible = target.visible = show;
      if (show && countdown !== null) {
        const y = flyer.y + 0.6;
        target.position.set(flyer.x, y, 0.7);
        closing.position.copy(target.position);
        closing.scale.setScalar(1 + (1 - near) * 2.4);
        const hot = Math.abs(countdown) <= sim.spec.perfectSec;
        ringMaterial.color.setHex(hot ? 0xffd75e : Math.abs(countdown) <= sim.spec.goodSec ? 0x8ff0d0 : 0xffffff);
        ringMaterial.opacity = 0.35 + near * 0.6;
        targetMaterial.color.setHex(hot ? 0xffd75e : 0xfff4da);
        targetMaterial.opacity = 0.35 + near * 0.35;
      }

      if (popup) {
        popup.age += f.dt;
        const { sprite, age, x, y } = popup;
        const grow = Math.min(1, age * 9);
        sprite.visible = age < 0.75;
        sprite.position.set(x, y + 1.9 + age * 0.9, 0.8);
        sprite.scale.set(2.1 * grow, 0.7 * grow, 1);
        sprite.material.opacity = Math.min(1, (0.75 - age) * 4);
        if (age >= 0.75) popup = null;
      }

      clouds.visible = sim.spec.chain;
      if (clouds.visible) {
        cloudRise = Math.min(1, cloudRise + f.dt * 0.5);
        const drift = reduced ? 0 : f.elapsed * 0.12;
        for (let i = 0; i < CLOUDS; i += 1) {
          // 앞을 가리지 않도록 뛰는 두 사람 뒤와 양옆에만 구름 무리를 깐다.
          const bank = Math.floor(i / PUFFS);
          const puff = i % PUFFS;
          const width = 2.2 + hash(bank + 40) * 1.6;
          const along = (puff / (PUFFS - 1)) * 2 - 1;
          const bulk = (1 - along * along * 0.72) * (0.75 + hash(i + 7) * 0.5) * cloudRise;
          const size = 1.45 * bulk;
          dummy.position.set(
            (bank / (CLOUD_BANKS - 1) - 0.5) * 38 + along * width * 1.5 + Math.sin(drift + bank * 2.1) * 0.9,
            14.5 + (bank % 2) * 6.5 + hash(bank + 80) * 2 + (hash(i + 3) - 0.35) * 0.7 * bulk,
            -7 - hash(bank + 120) * 7 + (hash(i + 21) - 0.5) * 1.6,
          );
          dummy.scale.set(size * 1.2, size * 0.86, size);
          dummy.rotation.set(0, i, 0);
          dummy.updateMatrix();
          clouds.setMatrixAt(i, dummy.matrix);
        }
        clouds.instanceMatrix.needsUpdate = true;
        cloudMaterial.emissiveIntensity = 0.1 + f.night * 0.16;
      }

      const { wind } = sim;
      leaves.visible = wind !== 0;
      if (leaves.visible) {
        for (let i = 0; i < LEAVES; i += 1) {
          const lap = hash(i) * 16 + (reduced ? 0 : f.elapsed * (2.6 + hash(i + 9) * 2.4) * Math.sign(wind));
          dummy.position.set(
            sim.admiral.x + (((lap % 16) + 16) % 16) - 8,
            Math.max(0.4, sim.admiral.y + (hash(i + 30) - 0.45) * 8 + Math.sin(f.elapsed * 2 + i) * 0.3),
            -1.4 - hash(i + 60) * 3,
          );
          dummy.rotation.set(f.elapsed * 2 + i, i, f.elapsed * 3 + i);
          dummy.scale.setScalar(0.13 + hash(i + 15) * 0.1);
          dummy.updateMatrix();
          leaves.setMatrixAt(i, dummy.matrix);
        }
        leaves.instanceMatrix.needsUpdate = true;
      }
    },
    dispose(): void {
      disposed = true;
      seesawRig.tilt = TILT_MAX;
      for (const sprite of Object.values(popups)) {
        sprite.material.map?.dispose();
        sprite.material.dispose();
      }
      lit.dispose();
      dim.dispose();
    },
  };
}

/** 널 위에 선 사람의 발 높이. 널의 기울기를 그대로 따른다. */
export function padY(x: number, tilt: number): number {
  return SEESAW_PIVOT_Y + 0.12 - Math.sin(tilt) * (x > 0 ? PAD_X : -PAD_X);
}
