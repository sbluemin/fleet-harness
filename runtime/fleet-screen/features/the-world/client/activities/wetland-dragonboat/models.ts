import {
  AdditiveBlending, BackSide, BufferAttribute, CanvasTexture, Color, DoubleSide, Group, InstancedMesh, Matrix4, Mesh,
  MeshBasicMaterial, MeshStandardMaterial, Object3D, PlaneGeometry, ShaderMaterial, SphereGeometry, Sprite, SpriteMaterial,
  SRGBColorSpace, type BufferGeometry, type Material,
} from "three";
import { loadNavalModel } from "../../engine/regions/naval-base/load-model.js";
import { worldAsset } from "../../world-assets.js";
import { createRippleTexture } from "../wetland-boat/ripple.js";

/** 용선 놀이가 쓰는 블렌더 모델과 재질. 놀이 무대가 사라질 때 한꺼번에 정리한다. */

export interface DragonboatParts {
  readonly hull: BufferGeometry;
  readonly drum: BufferGeometry;
  readonly oar: BufferGeometry;
  readonly frog: BufferGeometry;
  readonly pearl: BufferGeometry;
  readonly gate: BufferGeometry;
  readonly gateGlow: BufferGeometry;
  readonly landing: BufferGeometry;
  readonly landingGlow: BufferGeometry;
  readonly buoy: BufferGeometry;
  readonly buoyGlow: BufferGeometry;
  readonly pad: BufferGeometry;
  readonly bollard?: BufferGeometry;
  readonly drumPost: BufferGeometry;
}

export async function loadDragonboatParts(): Promise<DragonboatParts> {
  const [boat, scenery] = await Promise.all([
    loadNavalModel(worldAsset("activities/wetland-dragonboat/dragonboat.glb.gz")),
    loadNavalModel(worldAsset("activities/wetland-dragonboat/scenery.glb.gz")),
  ]);
  const pick = (root: Object3D, name: string): BufferGeometry => {
    const mesh = root.getObjectByName(name);
    if (!(mesh instanceof Mesh)) throw new Error(`Missing dragon boat mesh: ${name}`);
    return mesh.geometry as BufferGeometry;
  };
  const b = (name: string) => pick(boat.scene, name);
  const s = (name: string) => pick(scenery.scene, name);
  // 다운로드에 실패해 이전 풍경을 쓸 때는 별도 말뚝 모델이 없다.
  const bollard = scenery.scene.getObjectByName("Bollard");
  return {
    hull: b("Hull"), drum: b("Drum"), oar: b("Oar"), frog: b("Frog"), pearl: b("Pearl"),
    gate: s("Gate"), gateGlow: s("GateGlow"), landing: s("Landing"), landingGlow: s("LandingGlow"),
    buoy: s("Buoy"), buoyGlow: s("BuoyGlow"), pad: s("GiantPad"), drumPost: s("DrumPost"),
    ...(bollard instanceof Mesh ? { bollard: bollard.geometry } : {}),
  };
}

/** 경쟁 배는 같은 선체에서 옥빛만 다른 색으로 바꾼다. 금장식과 나무는 그대로 둔다. */
export function recolorHull(source: BufferGeometry, hue: number): BufferGeometry {
  const geometry = source.clone();
  const color = geometry.getAttribute("color");
  const out = new Float32Array(color.count * 3);
  const c = new Color();
  const hsl = { h: 0, s: 0, l: 0 };
  for (let i = 0; i < color.count; i += 1) {
    c.setRGB(color.getX(i), color.getY(i), color.getZ(i)).getHSL(hsl);
    if (hsl.h > 0.36 && hsl.h < 0.62 && hsl.s > 0.2) c.setHSL(hue, Math.min(1, hsl.s * 0.95), hsl.l);
    out[i * 3] = c.r;
    out[i * 3 + 1] = c.g;
    out[i * 3 + 2] = c.b;
  }
  geometry.setAttribute("color", new BufferAttribute(out, 3));
  return geometry;
}

function canvasTexture(width: number, height: number, draw: (g: CanvasRenderingContext2D) => void): CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const g = canvas.getContext("2d");
  if (g) draw(g);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

function ringTexture(width: number, glow: number): CanvasTexture {
  return canvasTexture(128, 128, (g) => {
    g.strokeStyle = "#fff";
    g.shadowColor = "#fff";
    g.shadowBlur = glow;
    g.lineWidth = width;
    g.beginPath();
    g.arc(64, 64, 42, 0, Math.PI * 2);
    g.stroke();
  });
}

function wakeTexture(): CanvasTexture {
  return canvasTexture(256, 512, (g) => {
    g.scale(2, 2);
    g.lineCap = "round";
    // 뱃머리에서 양옆으로 밀린 물결은 선미로 갈수록 잘게 흩어진다.
    for (const side of [-1, 1]) {
      for (let i = 0; i < 3; i++) {
        const fade = g.createLinearGradient(0, 0, 0, 256);
        fade.addColorStop(0, "rgba(210,248,242,0)");
        fade.addColorStop(0.23, `rgba(220,255,249,${0.44 - i * 0.1})`);
        fade.addColorStop(1, "rgba(255,255,255,0)");
        g.strokeStyle = fade;
        g.lineWidth = 4.6 - i * 1.3;
        g.beginPath();
        g.moveTo(64 + side * 4, 6 + i * 26);
        g.quadraticCurveTo(64 + side * 26, 80 + i * 22, 64 + side * (48 - i * 6), 246);
        g.stroke();
        g.lineWidth = 1.6 - i * 0.35;
        g.setLineDash([4, 3, 11, 5, 2, 7, 6, 2]);
        g.lineDashOffset = side * 13 + i * 7;
        g.stroke();
        g.setLineDash([]);
      }
    }
    for (let i = 0; i < 110; i += 1) {
      const y = 70 + ((i * 67) % 180);
      const spread = (y - 40) * 0.12;
      g.fillStyle = `rgba(255,255,255,${0.42 * (1 - y / 256)})`;
      g.beginPath();
      g.arc(64 + Math.sin(i * 12.9) * spread, y, 0.5 + (i % 4) * 0.35, 0, Math.PI * 2);
      g.fill();
    }
  });
}

function whirlTexture(): CanvasTexture {
  return canvasTexture(256, 256, (g) => {
    const deep = g.createRadialGradient(128, 128, 4, 128, 128, 124);
    deep.addColorStop(0, "rgba(3,38,62,0.95)");
    deep.addColorStop(0.45, "rgba(8,86,110,0.6)");
    deep.addColorStop(1, "rgba(20,130,140,0)");
    g.fillStyle = deep;
    g.fillRect(0, 0, 256, 256);
    g.lineCap = "round";
    for (let arm = 0; arm < 5; arm += 1) {
      for (let i = 0; i < 44; i += 1) {
        const t = i / 44;
        const a = arm * Math.PI * 0.4 + t * 4.6;
        const r = 10 + t * 108 + 2.2 * Math.sin(i * 0.65 + arm);
        g.strokeStyle = `rgba(235,255,255,${0.75 * (1 - t) + 0.08})`;
        g.lineWidth = 2 + 2.6 * Math.sin(t * Math.PI) + 1.3 * Math.cos(i * 0.8);
        g.beginPath();
        g.arc(128, 128, r, a, a + 0.14);
        g.stroke();
      }
    }
  });
}

function labelTexture(text: string, color: string): CanvasTexture {
  const width = Math.min(512, 80 + Math.ceil([...text].reduce((sum, ch) => sum + (ch.charCodeAt(0) > 255 ? 54 : 32), 0)));
  return canvasTexture(width, 96, (g) => {
    g.font = "900 56px system-ui, sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.lineJoin = "round";
    g.lineWidth = 12;
    g.strokeStyle = "rgba(12,30,48,0.88)";
    g.strokeText(text, width / 2, 50, width - 14);
    g.fillStyle = color;
    g.fillText(text, width / 2, 50, width - 14);
  });
}

export interface DragonboatMaterials {
  readonly lacquer: MeshStandardMaterial;
  readonly glow: MeshBasicMaterial;
  readonly pearl: MeshBasicMaterial;
  readonly ghost: ShaderMaterial;
  readonly wake: MeshBasicMaterial;
  readonly whirl: MeshBasicMaterial;
  readonly ripple: MeshBasicMaterial;
  readonly fog: readonly ShaderMaterial[];
  sprite(kind: "target" | "cue"): Sprite;
  label(text: string, color: string): SpriteMaterial;
  dispose(): void;
}

export function createDragonboatMaterials(): DragonboatMaterials {
  const owned: { dispose(): void }[] = [];
  const own = <T extends { dispose(): void }>(item: T): T => {
    owned.push(item);
    return item;
  };
  const flat = (map: CanvasTexture | null, extra: ConstructorParameters<typeof MeshBasicMaterial>[0] = {}) => own(
    new MeshBasicMaterial({ map, transparent: true, depthWrite: false, side: DoubleSide, ...extra }),
  );
  const targetMap = own(ringTexture(11, 6));
  const cueMap = own(ringTexture(7, 14));
  const labels = new Map<string, SpriteMaterial>();
  const ghost = own(new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    uniforms: { uTime: { value: 0 }, uFade: { value: 1 } },
    vertexShader: `
      varying vec3 vN; varying vec3 vV; varying vec3 vP; varying float vC;
      attribute vec3 color;
      void main() {
        vP = position; vC = dot(color, vec3(.3, .6, .1));
        vec4 mv = modelViewMatrix * vec4(position, 1.);
        vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      varying vec3 vN; varying vec3 vV; varying vec3 vP; varying float vC;
      uniform float uTime; uniform float uFade;
      void main() {
        float rim = pow(1. - abs(dot(normalize(vN), normalize(vV))), 1.7);
        float drift = .72 + .28 * sin(vP.z * 2.1 - uTime * 2.4 + sin(vP.y * 3. + uTime));
        vec3 tint = mix(vec3(.10, .42, .62), vec3(.55, 1., .92), rim);
        gl_FragColor = vec4(tint * (rim * 1.15 + .16 + vC * .3) * drift * uFade, 1.);
      }`,
  }));
  const fog = [17, 27, 40].map((_, i) => own(new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: BackSide,
    uniforms: { uAlpha: { value: 0 }, uTime: { value: 0 }, uSeed: { value: i * 7.3 } },
    vertexShader: "varying vec3 vP; void main() { vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }",
    fragmentShader: `
      varying vec3 vP; uniform float uAlpha; uniform float uTime; uniform float uSeed;
      void main() {
        float a = atan(vP.x, vP.z);
        float roll = .5 + .25 * sin(a * 5. + uTime * .13 + uSeed + sin(vP.y * 9.) * .7) + .25 * sin(a * 9. - uTime * .09 + uSeed * 2.);
        float low = 1. - smoothstep(-.02, .55, vP.y);
        vec3 tint = mix(vec3(.012, .026, .075), vec3(.10, .20, .30), low * roll);
        gl_FragColor = vec4(tint, uAlpha * (.62 + .30 * low * roll));
      }`,
  })));
  return {
    lacquer: own(new MeshStandardMaterial({ vertexColors: true, roughness: 0.6 })),
    glow: own(new MeshBasicMaterial({ vertexColors: true })),
    pearl: own(new MeshBasicMaterial({ vertexColors: true, transparent: true })),
    ghost,
    wake: flat(own(wakeTexture()), { opacity: 0 }),
    whirl: flat(own(whirlTexture())),
    ripple: flat(own(createRippleTexture()), { blending: AdditiveBlending }),
    fog,
    sprite(kind) {
      const material = own(new SpriteMaterial({
        map: kind === "target" ? targetMap : cueMap, transparent: true, depthTest: false, depthWrite: false,
      }));
      const sprite = new Sprite(material);
      sprite.renderOrder = 40;
      return sprite;
    },
    label(text, color) {
      const key = `${color}:${text}`;
      let material = labels.get(key);
      if (!material) {
        const map = own(labelTexture(text, color));
        material = own(new SpriteMaterial({ map, transparent: true, depthTest: false, depthWrite: false }));
        material.userData.aspect = (map.image as HTMLCanvasElement).width / 96;
        labels.set(key, material);
      }
      return material;
    },
    dispose() {
      for (const item of owned) item.dispose();
    },
  };
}

export function createFog(materials: DragonboatMaterials): Group {
  const group = new Group();
  const geometry = new SphereGeometry(1, 40, 16);
  [40, 27, 17].forEach((radius, i) => {
    const shell = new Mesh(geometry, materials.fog[i]);
    shell.scale.setScalar(radius);
    shell.renderOrder = 20 + i;
    shell.frustumCulled = false;
    group.add(shell);
  });
  group.visible = false;
  return group;
}

export function flatPlane(width: number, length: number): PlaneGeometry {
  const geometry = new PlaneGeometry(width, length);
  geometry.rotateX(-Math.PI / 2);
  // 캔버스의 위쪽(v=1)이 뱃머리(+z)를 보게 돌린다.
  geometry.rotateY(Math.PI);
  return geometry;
}

const hidden = new Matrix4().makeScale(0, 0, 0);

export function instances(geometry: BufferGeometry, material: Material, count: number): InstancedMesh {
  const mesh = new InstancedMesh(geometry, material, count);
  mesh.frustumCulled = false;
  for (let i = 0; i < count; i += 1) mesh.setMatrixAt(i, hidden);
  return mesh;
}

export function hideInstance(mesh: InstancedMesh, index: number): void {
  mesh.setMatrixAt(index, hidden);
}
