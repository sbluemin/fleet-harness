/** 활공 중에만 보이는 바람결, 물안개, 해 질 녘 폭풍. 한 번 만든 메쉬를 숨겼다 다시 쓴다. */
import {
  AdditiveBlending, BackSide, BufferAttribute, BufferGeometry, Color, DoubleSide, DynamicDrawUsage, Group, InstancedMesh,
  LessEqualDepth, LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial, Object3D, PlaneGeometry, ShaderMaterial, SphereGeometry,
} from "three";
import type { GlideCourse } from "./glide-courses.js";
import type { GlideState } from "./glide-sim.js";
import { glideFloor } from "./glide-space.js";

const STREAKS = 150;
const PUFFS = 34;
/** 폭풍 하늘을 먼저 그리고 번개·고리의 빛을 그 위에 그린다. */
export const SKY_ORDER = 20;
const RAIN = 260;
const UPDRAFT = new Color(0xffe2a0);
const BREEZE = new Color(0xe6fbff);

const fract = (v: number): number => v - Math.floor(v);
const noise = (i: number, salt: number): number => fract(Math.sin(i * 127.1 + salt * 311.7) * 43758.5453);

/** 끝이 가늘고 투명해지는 바람 한 줄기. */
function streakGeometry(): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Float32Array([0, -0.5, 0, 0.06, 0, 0, -0.06, 0, 0, 0, 0.5, 0]), 3));
  g.setIndex([0, 1, 2, 2, 1, 3]);
  return g;
}

/** 가장자리가 풀리는 안개 덩이. 텍스처 없이 셰이더로 그린다. */
function puffMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { shade: { value: new Color(0xdff3f2) }, amount: { value: 0 } },
    vertexShader: `
      varying vec2 at;
      void main() {
        at = uv * 2. - 1.;
        vec4 view = modelViewMatrix * instanceMatrix * vec4(0., 0., 0., 1.);
        float size = length(instanceMatrix[0].xyz);
        view.xy += position.xy * size;
        gl_Position = projectionMatrix * view;
      }`,
    fragmentShader: `
      uniform vec3 shade;
      uniform float amount;
      varying vec2 at;
      void main() {
        float a = smoothstep(1., .1, length(at)) * amount;
        if (a < .004) discard;
        gl_FragColor = vec4(shade, a);
        #include <colorspace_fragment>
      }`,
  });
}

/** 해 질 녘 먹구름 하늘. 가장 먼 깊이에 그려 땅과 산은 가리지 않는다. */
function stormSky(): ShaderMaterial {
  return new ShaderMaterial({
    side: BackSide, transparent: true, depthWrite: false, depthFunc: LessEqualDepth, fog: false,
    uniforms: { amount: { value: 0 }, flash: { value: 0 }, time: { value: 0 } },
    vertexShader: `
      varying vec3 dir;
      void main() {
        dir = position;
        gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.);
        gl_Position.z = gl_Position.w * .999999;
      }`,
    fragmentShader: `
      uniform float amount, flash, time;
      varying vec3 dir;
      float wave(vec2 p) {
        return sin(p.x * 2.1 + sin(p.y * 1.7 + time * .11) * 1.4) * sin(p.y * 2.6 - time * .07 + sin(p.x * 1.3) * 1.2);
      }
      void main() {
        vec3 d = normalize(dir);
        vec2 p = d.xz / (.22 + max(0., d.y)) * .7;
        float cloud = .5 + .28 * wave(p) + .15 * wave(p * 2.3 + 4.) + .07 * wave(p * 5.1);
        float low = 1. - smoothstep(-.02, .42, d.y);
        float dusk = low * (.55 + .45 * d.x);
        vec3 rgb = mix(vec3(.045, .035, .10), vec3(.19, .13, .27), smoothstep(.25, .85, cloud));
        rgb = mix(rgb, vec3(.93, .30, .10), dusk * (.35 + .5 * smoothstep(.3, .8, cloud)));
        rgb = mix(rgb, vec3(1., .58, .24), pow(low, 5.) * .6 * (.6 + .4 * d.x));
        rgb += flash * vec3(.55, .6, .85) * (.35 + cloud);
        gl_FragColor = vec4(rgb, amount);
        #include <colorspace_fragment>
      }`,
  });
}

function boltGeometry(seed: number): BufferGeometry {
  const p: number[] = [];
  let x = 0;
  let z = 0;
  const nodes: [number, number, number][] = [[0, 0, 0]];
  for (let i = 1; i <= 9; i += 1) {
    x += (noise(i, seed) - 0.5) * 9;
    z += (noise(i, seed + 5) - 0.5) * 5;
    nodes.push([x, -i * 6.5, z]);
  }
  const strip = (a: [number, number, number], b: [number, number, number], w0: number, w1: number): void => {
    p.push(a[0] - w0, a[1], a[2], a[0] + w0, a[1], a[2], b[0] - w1, b[1], b[2], b[0] - w1, b[1], b[2], a[0] + w0, a[1], a[2], b[0] + w1, b[1], b[2]);
  };
  for (let i = 1; i < nodes.length; i += 1) strip(nodes[i - 1]!, nodes[i]!, 0.75 - i * 0.07, 0.68 - i * 0.07);
  for (const i of [3, 5]) {
    const a = nodes[i]!;
    const side = noise(i, seed + 9) > 0.5 ? 1 : -1;
    const b: [number, number, number] = [a[0] + side * 7, a[1] - 6, a[2]];
    strip(a, b, 0.3, 0.2);
    strip(b, [b[0] + side * 3, b[1] - 7, b[2]], 0.2, 0.02);
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Float32Array(p), 3));
  return g;
}

export function createGlideWeather() {
  const root = new Group();
  root.visible = false;
  const dummy = new Object3D();

  const streakMat = new MeshBasicMaterial({ transparent: true, opacity: 0.5, depthWrite: false, side: DoubleSide, blending: AdditiveBlending, fog: false });
  const streaks = new InstancedMesh(streakGeometry(), streakMat, STREAKS);
  streaks.instanceMatrix.setUsage(DynamicDrawUsage);
  streaks.frustumCulled = false;
  streaks.renderOrder = SKY_ORDER + 3;
  root.add(streaks);

  const puffMat = puffMaterial();
  const puffs = new InstancedMesh(new PlaneGeometry(2, 2), puffMat, PUFFS);
  puffs.frustumCulled = false;
  puffs.renderOrder = 4;
  root.add(puffs);

  const storm = new Group();
  const skyMat = stormSky();
  const sky = new Mesh(new SphereGeometry(210, 24, 16), skyMat);
  sky.frustumCulled = false;
  sky.renderOrder = SKY_ORDER + 1;
  const rainPos = new Float32Array(RAIN * 6);
  const rainGeo = new BufferGeometry();
  rainGeo.setAttribute("position", new BufferAttribute(rainPos, 3).setUsage(DynamicDrawUsage));
  const rainMat = new LineBasicMaterial({ color: 0xc9d8f2, transparent: true, opacity: 0.34, depthWrite: false, fog: false });
  const rain = new LineSegments(rainGeo, rainMat);
  rain.frustumCulled = false;
  rain.renderOrder = SKY_ORDER + 3;
  const boltMat = new MeshBasicMaterial({ color: 0xeaf0ff, side: DoubleSide, transparent: true, depthWrite: false, fog: false });
  const bolts = [1, 2, 3].map((seed) => {
    const mesh = new Mesh(boltGeometry(seed), boltMat);
    mesh.visible = false;
    mesh.frustumCulled = false;
    mesh.renderOrder = SKY_ORDER + 2;
    storm.add(mesh);
    return mesh;
  });
  storm.add(sky, rain);
  root.add(storm);

  let course: GlideCourse | null = null;
  let amount = 0;
  let flash = 0;
  let nextBolt = 2.5;
  let boltLeft = 0;
  let boltCount = 0;
  const floors: number[] = [];

  function begin(next: GlideCourse): void {
    course = next;
    root.visible = true;
    storm.visible = next.storm;
    streaks.visible = next.thermals.length + next.winds.length > 0;
    puffs.visible = next.winds.some((w) => w.mist);
    amount = 0;
    nextBolt = 2.2;
    const zones = next.thermals.length * 2 + next.winds.length;
    floors.length = 0;
    for (const t of next.thermals) floors.push(glideFloor(t.x, t.z));
    for (let i = 0; i < STREAKS; i += 1) streaks.setColorAt(i, i % zones < next.thermals.length * 2 ? UPDRAFT : BREEZE);
    if (streaks.instanceColor) streaks.instanceColor.needsUpdate = true;
  }

  return {
    root,
    begin,
    end(): void {
      root.visible = false;
      course = null;
    },
    /** 번개가 막 쳤으면 true. */
    update(s: GlideState, dt: number, cam: { x: number; y: number; z: number }, reduced: boolean): boolean {
      if (!course) return false;
      amount = Math.min(1, amount + dt * 1.6);
      const time = s.time;
      const hot = course.thermals.length * 2;
      const zones = hot + course.winds.length;
      for (let i = 0; i < STREAKS; i += 1) {
        const zone = i % zones;
        const a = noise(i, 1);
        const b = noise(i, 2);
        const life = fract(noise(i, 3) + time * (0.28 + 0.12 * a));
        const fade = Math.sin(life * Math.PI);
        if (zone < hot) {
          const t = course.thermals[zone >> 1]!;
          const low = floors[zone >> 1]!;
          // 나선으로 감아 오르며 기둥 모양을 드러낸다.
          const angle = a * 6.283 + time * 1.1 + life * 2.4;
          const r = 0.35 + 0.6 * Math.sqrt(b);
          const along = Math.cos(angle) * r * t.a;
          const across = Math.sin(angle) * r * t.b;
          dummy.position.set(
            t.x + Math.sin(t.yaw) * along + Math.cos(t.yaw) * across,
            low + 1 + life * (t.top - low),
            t.z + Math.cos(t.yaw) * along - Math.sin(t.yaw) * across,
          );
          dummy.rotation.set(0, Math.PI / 2 - angle, 0.75, "YXZ");
          dummy.scale.set(0.7 * fade, (1.2 + 1.8 * a) * fade, 1);
        } else {
          const w = course.winds[zone - hot]!;
          const yaw = Math.atan2(w.wx, w.wz);
          const along = (life - 0.5) * w.r * 1.8;
          const across = (a - 0.5) * w.r * 1.7;
          dummy.position.set(
            w.x + Math.sin(yaw) * along + Math.cos(yaw) * across,
            Math.max(glideFloor(w.x, w.z) + 2, s.y - 5) + b * 11,
            w.z + Math.cos(yaw) * along - Math.sin(yaw) * across,
          );
          dummy.rotation.set(Math.PI / 2, yaw, 0, "YXZ");
          dummy.scale.set(0.7 * fade, (3 + 3 * a) * fade, 1);
        }
        // 카메라 바로 앞을 가리지 않는다.
        const near = Math.hypot(dummy.position.x - cam.x, dummy.position.y - cam.y, dummy.position.z - cam.z);
        dummy.scale.multiplyScalar(Math.max(0.001, Math.min(1, (near - 5) / 9)));
        dummy.updateMatrix();
        streaks.setMatrixAt(i, dummy.matrix);
      }
      streaks.instanceMatrix.needsUpdate = true;
      streakMat.opacity = (reduced ? 0.4 : 0.62) * amount;

      if (puffs.visible) {
        const mist = course.winds.find((w) => w.mist)!;
        for (let i = 0; i < PUFFS; i += 1) {
          const a = noise(i, 11) * 6.283 + time * 0.06;
          const r = (0.25 + 0.8 * noise(i, 12)) * mist.r;
          const life = fract(noise(i, 13) + time * 0.05);
          dummy.position.set(mist.x - 3 + Math.cos(a) * r, 1.6 + life * 13, mist.z + Math.sin(a) * r);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.setScalar((3 + 4.5 * noise(i, 14)) * (0.5 + 0.5 * Math.sin(life * Math.PI)));
          dummy.updateMatrix();
          puffs.setMatrixAt(i, dummy.matrix);
        }
        puffs.instanceMatrix.needsUpdate = true;
        puffMat.uniforms["amount"]!.value = 0.2 * amount;
      }

      if (!course.storm) return false;
      let struck = false;
      storm.position.set(cam.x, cam.y, cam.z);
      nextBolt -= dt;
      boltLeft -= dt;
      if (nextBolt <= 0 && !s.outcome) {
        boltCount += 1;
        nextBolt = 2.8 + noise(boltCount, 21) * 3.2;
        boltLeft = 0.3;
        flash = reduced ? 0.25 : 0.85;
        struck = true;
        const ahead = s.yaw + (noise(boltCount, 22) - 0.5) * 1.3;
        bolts.forEach((bolt, i) => {
          bolt.visible = i === boltCount % bolts.length;
          bolt.position.set(Math.sin(ahead) * 150, 62 - cam.y * 0.4, Math.cos(ahead) * 150);
          bolt.rotation.y = ahead;
        });
      }
      if (boltLeft <= 0) for (const bolt of bolts) bolt.visible = false;
      boltMat.opacity = boltLeft > 0.2 || (boltLeft < 0.14 && boltLeft > 0) ? 1 : 0.35;
      flash = Math.max(0, flash - dt * 2.6);
      skyMat.uniforms["amount"]!.value = amount;
      skyMat.uniforms["flash"]!.value = flash;
      skyMat.uniforms["time"]!.value = time;
      for (let i = 0; i < RAIN; i += 1) {
        const fall = fract(noise(i, 31) - time * (1.5 + noise(i, 32) * 0.5));
        const a = noise(i, 33) * 6.283;
        const r = 2.5 + 15 * noise(i, 34);
        const x = Math.cos(a) * r;
        const z = Math.sin(a) * r;
        const y = fall * 18 - 9;
        rainPos.set([x + y * 0.16, y, z, x + (y + 0.8) * 0.16, y + 0.8, z], i * 6);
      }
      rainGeo.getAttribute("position").needsUpdate = true;
      rain.visible = !reduced;
      return struck;
    },
    dispose(): void {
      for (const g of [streaks.geometry, puffs.geometry, sky.geometry, rainGeo, ...bolts.map((b) => b.geometry)]) g.dispose();
      for (const m of [streakMat, puffMat, skyMat, rainMat, boltMat]) m.dispose();
      streaks.dispose();
      puffs.dispose();
    },
  };
}
