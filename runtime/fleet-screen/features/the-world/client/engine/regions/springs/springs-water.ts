import {
  CircleGeometry, Color, CylinderGeometry, InstancedMesh, LatheGeometry, Object3D, PlaneGeometry, ShaderMaterial, Vector2, Vector3,
} from "three";
import { WATER_NOISE_GLSL, WATER_SURFACE_GLSL } from "../../water-shaders.js";
import type { RegionStageContext } from "../region-contract.js";
import { DECK, LAMPS, PAIL_WATER, POOLS, POSTS, SPOUT_REACH, random } from "./springs-layout.js";

// 밤에 물 위로 비치는 등불. 정자 기둥의 초롱과 탕마다 가까운 석등 둘을 쓴다.
const REFLECTED_LAMPS = [
  ...POSTS.map(p => new Vector3(p.x + Math.sign(DECK.x - p.x) * 0.94, DECK.y + 3.02, p.z)),
  ...POOLS.flatMap(p => [...LAMPS]
    .sort((a, b) => Math.hypot(a.x - p.x, a.z - p.z) - Math.hypot(b.x - p.x, b.z - p.z)).slice(0, 2)
    .map(l => new Vector3(l.x, p.level + 1.8, l.z))),
];

/** 바닥 자갈까지 비치는 온천 물. 깊이에 따라 색이 짙어지고, 비스듬히 보면 하늘과 숲이 비친다. */
export function bathWater(ctx: RegionStageContext, clock: { value: number }, sun: Vector3): InstancedMesh {
  const material = new ShaderMaterial({
    uniforms: {
      uClock: clock, uNight: ctx.uniforms.uNight, uSunset: ctx.uniforms.uSunset, uAtmo: ctx.uniforms.uAtmoColor,
      uSun: { value: sun }, uBed: { value: ctx.gravelTile }, uLamps: { value: REFLECTED_LAMPS },
    },
    vertexShader: /* glsl */ `
      varying vec2 vOffset;
      varying vec3 vWorld;
      varying vec3 vLocal;
      varying float vRadius;
      varying float vLevel;
      void main() {
        vLevel = instanceMatrix[3].y;
        vRadius = instanceMatrix[0].x;
        vOffset = vec2(position.x, -position.y) * vRadius;
        vec4 local = instanceMatrix * vec4(position, 1.);
        vLocal = local.xyz;
        vWorld = (modelMatrix * local).xyz;
        gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vOffset;
      varying vec3 vWorld;
      varying vec3 vLocal;
      varying float vRadius;
      varying float vLevel;
      uniform float uClock;
      uniform float uNight;
      uniform float uSunset;
      uniform vec3 uAtmo;
      uniform vec3 uSun;
      uniform vec3 uLamps[${REFLECTED_LAMPS.length}];
      ${WATER_NOISE_GLSL}
      ${WATER_SURFACE_GLSL}
      void main() {
        vec2 p = vOffset;
        float t = uClock;
        vec3 away = cameraPosition - vWorld;
        float reach = length(away);
        vec3 eye = away / reach;
        float day = 1. - uNight;

        // 대나무가 있는 동쪽에서 안쪽으로 흐른다. 낙수 파문은 잔결과 같은 법선으로 바닥과 반사를 흔든다.
        vec2 impact = p - vec2(vRadius - ${SPOUT_REACH.toFixed(2)}, 0.);
        bool pail = vRadius < 1.;
        float fall = pail ? 20. : length(impact);
        float detail = 1. - smoothstep(14., 65., reach);
        WaterRipples waves = waterRipples(vec2(-p.x, p.y), t * .58, reach);
        float rings = cos(fall * 8.5 - t * 6. + .48 * waves.swell) * exp(-fall * .62);
        waves.tilt *= vec2(-.62, .62);
        waves.tilt += impact / max(fall, .001) * rings * .24 * smoothstep(.12, .5, fall);
        waves.tilt *= .28 + .72 * detail;
        vec3 n = normalize(vec3(-waves.tilt.x, 1., -waves.tilt.y));

        // 탕마다 다른 광물빛이 남는다. 얕은 돌턱은 따뜻하게, 깊은 곳은 작은 자갈이 흐려지게 한다.
        float bank = vRadius - length(p);
        float deep = smoothstep(.0, 3.4, bank + waves.swell * .12);
        float terrace = clamp((vLevel - 2.) / 6., 0., 1.);
        vec3 body = mix(vec3(.004, .33, .42), vec3(.010, .40, .22), terrace);
        vec3 lit = mix(vec3(.05, .66, .64), vec3(.12, .68, .36), terrace);
        float cloud = vnoise(p * .32 + vec2(t * .05, -t * .04)) * .6 + vnoise(p * .9 - t * .06) * .4;
        vec3 mineral = mix(body, lit, .06 + .26 * cloud + .30 * (1. - deep));
        float glimmer = smoothstep(.16, .86, waves.swell + .26 * waves.fleck) * detail;
        vec3 light = mix(vec3(1.08, 1.13, 1.20), vec3(.98, 1.22, .91), terrace);
        light *= .93 + .26 * glimmer + .14 * rings;
        vec3 col = waterBed(vLocal.xz, waves, .95 - deep * .54, mineral, light);

        // 물통 아래로는 나무 바닥이 비치고 가장자리를 따라 그늘이 진다.
        if (pail) {
          col = mix(vec3(.24, .18, .09), mineral, .68) * (.83 + .2 * smoothstep(0., .1, bank) + .16 * glimmer);
        }

        // The bath house shades the corner under its eaves.
        float eaves = smoothstep(2.8, 3.8, p.y) * (1. - smoothstep(4.2, 5.8, abs(p.x))) * (1. - step(3., vLevel));
        col *= 1. - .30 * eaves * day;
        col = mix(col, col * vec3(1.25, .74, .55) + vec3(.05, .012, 0.), uSunset * .55);
        col *= mix(vec3(1.), vec3(.13, .30, .46), uNight);
        // 빛나는 버섯 사이에서 물도 옅게 빛을 머금는다.
        col += uNight * mix(vec3(.004, .085, .125), vec3(.006, .095, .075), terrace) * (.55 + .7 * cloud + .5 * glimmer);

        float fresnel = .02 + .62 * pow(clamp(1. - dot(n, eye), 0., 1.), 4.6);
        vec3 bounce = reflect(-eye, normalize(n * vec3(1.6, 1., 1.6)));
        vec3 sky = mix(uAtmo, mix(vec3(.17, .43, .82), vec3(.012, .022, .06), uNight), smoothstep(.08, .75, bounce.y));
        vec3 woods = mix(vec3(.10, .20, .075), vec3(.008, .020, .022), uNight) * (.75 + .5 * vnoise(vec2(atan(bounce.z, bounce.x) * 7., bounce.y * 5.)));
        vec3 mirror = mix(woods, sky, smoothstep(.10, .34, bounce.y + .07 * vnoise(vec2(atan(bounce.z, bounce.x) * 11., 2.))));
        col = mix(col, mirror, fresnel * (1. - .35 * eaves));

        float glint = pow(max(0., dot(bounce, normalize(uSun))), 260.) * 2.6 + pow(max(0., dot(bounce, normalize(uSun))), 40.) * .10;
        col += glint * day * mix(vec3(1., .96, .84), vec3(1., .62, .30), uSunset);
        if (uNight > .02) {
          float warm = 0.;
          for (int i = 0; i < ${REFLECTED_LAMPS.length}; i++) {
            vec3 l = uLamps[i] - vLocal;
            float d = length(l);
            warm += pow(max(0., dot(bounce, l / d)), 120.) * .55 / (1. + d * .05) + .012 / (1. + d * d * .05);
          }
          col += uNight * min(warm, .8) * vec3(1., .52, .16);
        }

        // Lapping line, bubbles under the spout and a drifting film of mist.
        float lap = pail ? .2 * (1. - smoothstep(.0, .018, bank)) : waterWash(1. - bank * .31, waves);
        float froth = 1. - smoothstep(.08, .54, fall + .14 * waves.fleck);
        float bubbles = vnoise(impact * 18. - vec2(t * 2., t * 1.4));
        float white = max(lap * .78, froth * (.28 + .62 * bubbles));
        white += .20 * smoothstep(.37, .82, rings) * smoothstep(.15, .36, fall) * bubbles;
        float mist = smoothstep(.42, .86, vnoise(p * .42 + vec2(t * .13, t * .05)) * .65 + vnoise(p * 1.1 - vec2(t * .09, t * .12)) * .35);
        white = max(white, mist * (.05 + .13 * pow(clamp(1. - eye.y, 0., 1.), 2.)));
        vec3 foam = mix(mix(vec3(.93, 1., .97), vec3(1., .80, .62), uSunset * .6), vec3(.20, .30, .42), uNight);
        col = mix(col, foam, white);
        gl_FragColor = vec4(col, 1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const surfaces = [...POOLS, PAIL_WATER];
  const mesh = new InstancedMesh(new CircleGeometry(1, 64), material, surfaces.length);
  const pose = new Object3D();
  pose.rotation.x = -Math.PI / 2;
  surfaces.forEach(({ x, z, level, r }, i) => {
    pose.position.set(x, level, z);
    pose.scale.setScalar(r);
    pose.updateMatrix();
    mesh.setMatrixAt(i, pose.matrix);
  });
  return mesh;
}

/** 대나무 끝에서 탕으로 떨어지는 물줄기. */
export function spoutFalls(ctx: RegionStageContext, clock: { value: number }): InstancedMesh {
  // 블렌더 단면. 같은 시간 간격으로 나눈 고리들이 중력에 따라 벌어진다.
  const flight = 0.20;
  const geometry = new CylinderGeometry(1, 1, 1, 12, 12, true);
  const pos = geometry.getAttribute("position");
  const uv = geometry.getAttribute("uv");
  for (let i = 0; i < pos.count; i++) {
    const t = 0.5 - pos.getY(i);
    const a = uv.getX(i) * Math.PI * 2;
    const radius = (0.065 + 0.05 * (1 - t) ** 3 + 0.048 * t ** 12)
      * (1 + 0.09 * Math.cos(a * 3 + t * 3) + 0.06 * Math.cos(a * 2 - t));
    pos.setXYZ(i, -flight * t + pos.getX(i) * radius, 1.62 * (1 - 0.1 * t - 0.9 * t * t), pos.getZ(i) * radius * 1.15);
  }
  geometry.computeVertexNormals();
  const material = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { uClock: clock, uNight: ctx.uniforms.uNight, uSunset: ctx.uniforms.uSunset },
    vertexShader: /* glsl */ `
      varying vec3 vFlow;
      varying float vFacing;
      uniform float uClock;
      void main() {
        float angle = 6.283185 * uv.x;
        vFlow = vec3(sin(angle), cos(angle), 1. - uv.y);
        vec3 jet = position;
        float drift = sin(vFlow.z * 14. - uClock * 8.);
        jet.xz += vFlow.xy * (drift * .006 * sin(3.14159 * vFlow.z));
        vec4 view = modelViewMatrix * instanceMatrix * vec4(jet, 1.);
        vFacing = abs(dot(normalize(normalMatrix * normal), normalize(view.xyz)));
        gl_Position = projectionMatrix * view;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vFlow;
      varying float vFacing;
      uniform float uClock;
      uniform float uNight;
      uniform float uSunset;
      ${WATER_NOISE_GLSL}
      void main() {
        // 가느다란 물줄기 안쪽은 맑고 외곽과 떨어지는 물방울만 햇빛을 받는다.
        float drop = vFlow.z;
        float travel = drop * 9. - uClock * 5.6;
        vec3 strand = waveNoise(vec2(vFlow.x * 2.6 + vFlow.y, travel));
        float beads = vnoise(vec2(vFlow.y * 4.8 - vFlow.x, travel * 2.3) + strand.x * .32);
        float rim = 1. - smoothstep(.04, .83, vFacing);
        float white = clamp(.12 + rim * .55 + .14 * strand.x + .36 * smoothstep(.56, .92, beads) + .28 * pow(drop, 8.), 0., 1.);
        vec3 col = mix(vec3(.18, .68, .68), vec3(.95, 1., 1.), white);
        col = mix(col, vec3(1., .72, .48), uSunset * .3) * mix(vec3(1.), vec3(.22, .32, .46), uNight);
        gl_FragColor = vec4(col, .39 + .52 * white);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const mesh = new InstancedMesh(geometry, material, POOLS.length);
  const pose = new Object3D();
  POOLS.forEach(({ x, z, level, r }, i) => {
    pose.position.set(x + r - SPOUT_REACH + flight, level - 0.04, z);
    pose.updateMatrix();
    mesh.setMatrixAt(i, pose.matrix);
  });
  mesh.renderOrder = 1;
  return mesh;
}

export function steam(ctx: RegionStageContext, clock: { value: number }): InstancedMesh {
  const material = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { uClock: clock, uNight: ctx.uniforms.uNight, uSnow: ctx.uniforms.uSnow, uSunset: ctx.uniforms.uSunset },
    vertexShader: /* glsl */ `
      uniform float uClock;
      varying vec2 vPoint;
      varying float vTime;
      varying float vSeed;
      varying float vNear;
      void main() {
        vec4 center = modelViewMatrix * instanceMatrix[3];
        vSeed = instanceMatrix[3].x * 1.7 + instanceMatrix[3].z * .9;
        vTime = uClock * .30 + vSeed;
        vPoint = uv;
        float h = instanceMatrix[1].y;
        float rise = uv.y * h;
        center.y += rise;
        center.x += position.x * instanceMatrix[0].x * (.72 + .5 * uv.y) + rise * (.13 + .07 * sin(vTime));
        // 카메라가 김 속에 있을 때 화면을 덮지 않게 한다.
        vNear = smoothstep(1.4, 5.5, -center.z);
        gl_Position = projectionMatrix * center;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vPoint;
      varying float vTime;
      varying float vSeed;
      varying float vNear;
      uniform float uSnow;
      uniform float uNight;
      uniform float uSunset;
      ${WATER_NOISE_GLSL}
      void main() {
        float y = clamp(vPoint.y, 0., 1.);
        float x = vPoint.x - .5;
        // Two rolling layers fold the plume into soft billows instead of a ribbon.
        vec2 q = vec2(x * 3.2 + vSeed, y * 3.4 - vTime * 1.9);
        float roll = vnoise(q);
        x += (roll - .5) * (.16 + .34 * y);
        float puff = vnoise(vec2(x * 5.5 - vSeed, y * 5.2 - vTime * 2.6) + roll * 1.3);
        float width = .13 + .27 * y;
        float body = 1. - smoothstep(width * .15, width, abs(x));
        float density = body * smoothstep(0., .10, y) * pow(1. - y, 1.25) * smoothstep(.16, .82, puff * .75 + body * .35);
        density *= smoothstep(0., .08, .5 - abs(vPoint.x - .5));
        // Soft blue edges remain visible against a white snow bank.
        vec3 tint = mix(mix(vec3(.94, .98, 1.), vec3(.30, .66, .79), uSnow), vec3(1.25), smoothstep(.10, .5, density));
        tint = mix(tint, vec3(1.18, .84, .66), uSunset * .5);
        tint = mix(tint, vec3(.42, .60, .82), uNight);
        gl_FragColor = vec4(tint, density * vNear * (.68 + .15 * uSnow - .40 * uNight));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const count = 12;
  const mesh = new InstancedMesh(new PlaneGeometry(), material, POOLS.length * count);
  const pose = new Object3D();
  POOLS.forEach(({ x, z, level, r }, i) => {
    for (let j = 0; j < count; j++) {
      const a = j * 2.4 + i, d = r * (0.16 + 0.62 * random(j + 13 * i));
      const dz = Math.sin(a) * d;
      pose.position.set(x + Math.cos(a) * d, level, z + (i === 0 ? Math.min(2.3, dz) : dz));
      pose.scale.set(4.6 + 3 * random(j), 4 + 7 * random(j + 35), 1);
      pose.updateMatrix();
      mesh.setMatrixAt(i * count + j, pose.matrix);
    }
  });
  mesh.computeBoundingSphere();
  mesh.boundingSphere!.radius += 13;
  mesh.renderOrder = 2;
  return mesh;
}

// A tapered curl keeps the steam legible at a distance without compiling
// the animated, transparent material when the world first opens.
export function distantSteam(ctx: RegionStageContext): InstancedMesh {
  const profile = Array.from({ length: 11 }, (_, i) => new Vector2(0.46 * Math.sin(i * Math.PI / 10), i));
  const geometry = new LatheGeometry(profile, 4);
  const pos = geometry.getAttribute("position");
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    pos.setX(i, pos.getX(i) + 0.64 * Math.sin(y * 0.72) + y * 0.16);
  }
  geometry.computeVertexNormals();
  const mesh = new InstancedMesh(geometry, ctx.materials.accent, 3 * POOLS.length);
  const pose = new Object3D();
  const tint = new Color(0xd8ffff);
  POOLS.forEach(({ x, z, level }, i) => {
    for (let j = 0; j < 3; j++) {
      pose.position.set(x + (j - 1) * 3, level, z);
      pose.scale.y = j === 1 ? 1.52 : 1.13;
      pose.updateMatrix();
      mesh.setMatrixAt(3 * i + j, pose.matrix);
      mesh.setColorAt(3 * i + j, tint);
    }
  });
  return mesh;
}
