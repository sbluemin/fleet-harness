import {
  BufferAttribute, BufferGeometry, Color, DynamicDrawUsage, InstancedMesh, Mesh, Object3D, ShaderMaterial, Vector3,
  type MeshStandardMaterial,
} from "three";
import { createBrookLifeMaterial } from "../../../brook-life-models.js";
import { WATER_NOISE_GLSL, WATER_SURFACE_GLSL } from "../../../water-shaders.js";
import type { SceneContext } from "../../../scene/scene-context.js";
import { GARDEN_BRIDGE as bridge, GARDEN_ORIGIN as origin, POND, pondReach } from "./garden-layout.js";

const SPOKES = 72;
const RINGS = [0.3, 0.6, 0.8, 0.92, 1];

/** 물결·하늘 반사와 등불의 긴 반사를 한 장의 수면에 그린다. */
export function createPondWater(ctx: SceneContext, plazaY: number): Mesh<BufferGeometry, ShaderMaterial> {
  const { windTimeUniform, meadowNightUniform, meadowSunsetUniform, meadowSnowUniform } = ctx.core;
  const position = [0, 0, 0];
  const shore = [0];
  const index: number[] = [];
  RINGS.forEach((k, ring) => {
    for (let i = 0; i < SPOKES; i++) {
      const a = i * Math.PI * 2 / SPOKES;
      // 바깥 고리는 물가 돌 밑으로 넣어 지면과 만나는 틈을 숨긴다.
      const r = pondReach(a) * k + (k === 1 ? 0.8 : 0);
      position.push(r * Math.cos(a), 0, r * Math.sin(a));
      shore.push(k);
      const j = (i + 1) % SPOKES;
      const at = 1 + ring * SPOKES;
      if (ring === 0) index.push(0, at + j, at + i);
      else index.push(at - SPOKES + i, at - SPOKES + j, at + i, at + i, at - SPOKES + j, at + j);
    }
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(position), 3));
  geometry.setAttribute("aShore", new BufferAttribute(new Float32Array(shore), 1));
  geometry.setIndex(index);
  geometry.computeBoundingSphere();
  // 물 위의 등과 다리 네 귀퉁이, 온실 쪽 불빛
  const lights = [[0.35, -5], [0.9, -3.6], [2.3, -4], [3.05, -6], [3.5, -3.4], [4.9, -3.2], [5.9, -6]].map(([a, off]) => {
    const r = pondReach(a!) + off!;
    return new Vector3(r * Math.cos(a!), r * Math.sin(a!), 0.75);
  });
  for (const x of [-1, 1]) for (const z of [-1, 1]) {
    lights.push(new Vector3(bridge.x - POND.x + x * 1.6, z * 10, 1));
  }
  lights.push(new Vector3(-18.6, -4, 1.5));
  const material = new ShaderMaterial({
    transparent: true,
    uniforms: {
      uTime: windTimeUniform, uNight: meadowNightUniform, uSunset: meadowSunsetUniform, uSnow: meadowSnowUniform,
      uLights: { value: lights }, uBed: { value: ctx.core.textures.gravelTile },
    },
    vertexShader: /* glsl */ `
      attribute float aShore;
      varying float vShore;
      varying vec2 vPoint;
      varying vec3 vEye;
      void main() {
        vShore = aShore;
        vPoint = position.xz;
        vEye = cameraPosition - (modelMatrix * vec4(position, 1.)).xyz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime, uNight, uSunset, uSnow;
      uniform vec3 uLights[${lights.length}];
      varying float vShore;
      varying vec2 vPoint;
      varying vec3 vEye;
      ${WATER_NOISE_GLSL}
      ${WATER_SURFACE_GLSL}
      void main() {
        float t = uTime * .9;
        vec3 eye = normalize(vEye);
        float range = length(vEye);
        WaterRipples waves = waterRipples(vPoint, t * .37, range);
        vec2 slope = -waves.tilt * mix(.86, .32, uSnow);
        vec3 n = normalize(vec3(slope.x, 1., slope.y));
        float facing = max(dot(eye, n), 0.);
        float fresnel = .05 + .8 * pow(1. - facing, 3.6);

        float shore = vShore + .048 * waves.swell + .045 * (vnoise(vPoint * 1.36) - .5);
        float shallow = smoothstep(.52, .96, shore);
        vec3 deep = mix(vec3(.012, .20, .27), vec3(.006, .032, .085), uNight);
        vec3 bank = mix(vec3(.1, .47, .39), vec3(.02, .1, .15), uNight);
        vec3 light = mix(vec3(.88, 1., .89), vec3(1.04, .74, .5), uSunset);
        light = mix(light, vec3(.06, .11, .18), uNight);
        vec3 col = waterBed(vPoint, waves, shore, mix(deep, bank, shallow), light);

        vec3 bounce = reflect(-eye, n);
        float high = clamp(bounce.y, 0., 1.);
        vec3 sky = mix(vec3(.66, .84, .93), vec3(.16, .46, .82), sqrt(high));
        sky = mix(sky, mix(vec3(1., .54, .3), vec3(.36, .34, .62), sqrt(high)), uSunset);
        sky = mix(sky, mix(vec3(.09, .15, .32), vec3(.015, .03, .1), sqrt(high)), uNight);
        col = mix(col, sky, fresnel * (0.80 - 0.37 * shallow));

        // 해와 달이 부서지는 윤슬
        vec3 lamp = normalize(vec3(.64, .84, .38));
        float glint = pow(max(dot(normalize(lamp + eye), n), 0.), 260.);
        col += glint * mix(vec3(1.6, 1.45, 1.1), vec3(.45, .58, .9), uNight);

        // 등불은 보는 사람 쪽으로 길게 늘어진다.
        vec2 toward = normalize(vEye.xz + vec2(1e-4));
        vec2 side = vec2(-toward.y, toward.x);
        float warm = 0.;
        for (int i = 0; i < ${lights.length}; i++) {
          vec2 d = vPoint - uLights[i].xy + slope * 7.;
          float along = dot(d, toward);
          float across = dot(d, side);
          float reach = along > 0. ? .055 : 1.8;
          warm += uLights[i].z * exp(-across * across * 11. - along * along * reach);
        }
        col += warm * vec3(1., .56, .2) * (.03 + .85 * uNight);

        float lip = waterWash(shore, waves);
        col = mix(col, mix(vec3(.86, .95, .92), vec3(.12, .2, .3), uNight), lip);
        col = mix(col, vec3(.72, .85, .93) * mix(1., .3, uNight), uSnow * .5);
        // 가까이 내려다볼 때만 물 아래 비늘이 비친다. 비스듬한 반사와 먼 수면은 유지한다.
        float clearWater = (1. - smoothstep(4., 12., range)) * smoothstep(.32, .88, facing);
        float opacity = mix(.90, .61, shallow) + .10 * fresnel;
        gl_FragColor = vec4(col, mix(opacity, .46, clearWater * (1. - uSnow)));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const mesh = new Mesh(geometry, material);
  mesh.name = "garden-pond";
  mesh.position.set(POND.x - origin.x, POND.level - plazaY, POND.z - origin.z);
  return mesh;
}

const KOI = [0xff7a2f, 0xfff2e4, 0xffb13d, 0xf4543a, 0xfff2e4, 0xff8f3a, 0xffd36b, 0xf4543a, 0xfff2e4, 0xff7a2f];
const pose = new Object3D();

/** 물에 비치는 잉어와 천천히 도는 백조. 모두 묶음 두 개로 그린다. */
export function createPondLife(
  ctx: SceneContext, koi: BufferGeometry, swan: BufferGeometry, leaf: MeshStandardMaterial, plazaY: number,
): InstancedMesh[] {
  const time = ctx.core.windTimeUniform;
  const water = POND.level - plazaY;
  const cx = POND.x - origin.x;
  const cz = POND.z - origin.z;
  // 개울과 같은 그림에서 개체별로 다른 칸을 읽는다. 예전 정원 모델은 잎과 정점 색 재질을 공유한다.
  const patterned = koi.userData["wildlife"] && swan.userData["wildlife"];
  const material = patterned ? createBrookLifeMaterial({ roughness: 0.72 }, 0) : leaf;
  const fish = new InstancedMesh(koi, material, KOI.length);
  const tint = new Color();
  const white = new Color(0xffffff);
  KOI.forEach((hex, i) => fish.setColorAt(i, tint.setHex(hex).lerp(white, patterned ? 0.76 : 0)));
  const birds = new InstancedMesh(swan, material, 3);
  function swim(mesh: InstancedMesh, move: (i: number, t: number) => void): void {
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.frustumCulled = false;
    let drawn = Number.NaN;
    const update = () => {
      if (drawn === time.value) return;
      drawn = time.value;
      for (let i = 0; i < mesh.count; i++) {
        move(i, time.value);
        pose.updateMatrix();
        mesh.setMatrixAt(i, pose.matrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
    };
    update();
    mesh.onBeforeRender = update;
  }
  swim(fish, (i, t) => {
    const home = i % 2 ? 9.6 : -9.4;
    const speed = 0.16 + 0.03 * (i % 4);
    const a = t * speed + i * 2.1;
    const rx = 3.2 + (i % 3) * 1.3;
    const rz = 2 + (i % 4) * 0.9;
    const turn = i % 3 ? 1 : -1;
    pose.position.set(cx + home + rx * Math.cos(a * turn), water - 0.075, cz + rz * Math.sin(a * turn));
    pose.rotation.set(0, Math.atan2(-rz * turn * Math.cos(a * turn), -rx * turn * Math.sin(a * turn)) + 0.16 * Math.sin(t * 5 + i), 0);
    pose.scale.setScalar(0.7 + 0.1 * (i % 4));
  });
  swim(birds, (i, t) => {
    // 둘은 동쪽 물에서 나란히, 하나는 서쪽에서 혼자 돈다. 다리 밑은 지나지 않는다.
    const west = i === 2;
    const a = t * 0.055 + (west ? 2 : i * 0.34);
    const rx = west ? 5 : 5.4;
    const rz = west ? 3.4 : 3.8 - i * 0.7;
    pose.position.set(cx + (west ? -9.6 : 10.4) + rx * Math.cos(a), water + 0.015 * Math.sin(t * 1.1 + i), cz + rz * Math.sin(a));
    pose.rotation.set(0, Math.atan2(-rz * Math.cos(a), -rx * Math.sin(a)), 0.012 * Math.sin(t + i));
    pose.scale.setScalar(west ? 1.15 : 1.25 - i * 0.12);
  });
  fish.name = "garden-koi";
  birds.name = "garden-swans";
  birds.castShadow = true;
  return [fish, birds];
}
