import {
  CircleGeometry, Color, CylinderGeometry, InstancedMesh, LatheGeometry, Object3D, PlaneGeometry, ShaderMaterial, Vector2, Vector3,
} from "three";
import type { RegionStageContext } from "../region-contract.js";
import { DECK, LAMPS, POOLS, POSTS, SPOUT_REACH, random } from "./springs-layout.js";

const NOISE = /* glsl */ `
  float hash(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * .1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
  }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3. - 2. * f);
    return mix(mix(hash(i), hash(i + vec2(1., 0.)), f.x), mix(hash(i + vec2(0., 1.)), hash(i + 1.), f.x), f.y);
  }
`;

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
      uSun: { value: sun }, uLamps: { value: REFLECTED_LAMPS },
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
      ${NOISE}
      // Slope of a few crossing swells, plus rings spreading from the falling water.
      vec2 slope(vec2 p, float t, float fall) {
        vec2 s = vec2(0.);
        s += vec2(.82, .57) * cos(dot(p, vec2(.82, .57)) * 1.7 + t * 1.1) * .040;
        s += vec2(-.45, .89) * cos(dot(p, vec2(-.45, .89)) * 2.9 - t * 1.5) * .036;
        s += vec2(.98, -.2) * cos(dot(p, vec2(.98, -.2)) * 5.3 + t * 2.1 + sin(p.y * 1.3)) * .026;
        vec2 q = p * 2.2 + vec2(t * .35, -t * .28);
        float n = noise(q);
        s += (vec2(noise(q + vec2(.12, 0.)), noise(q + vec2(0., .12))) - n) * .42;
        vec2 away = p - vec2(vRadius - ${SPOUT_REACH.toFixed(2)}, 0.);
        s += normalize(away + 1e-4) * cos(fall * 8.5 - t * 6.) * .24 * exp(-fall * .62) * smoothstep(.12, .5, fall);
        return s;
      }
      float basin(vec2 p) {
        return .14 + 1.75 * smoothstep(0., -3.4, length(p) - vRadius);
      }
      // Rounded river stones. Returns tone in x and the distance to the joint in y.
      vec2 pebbles(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        float best = 8., next = 8., tone = 0.;
        for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
          vec2 g = vec2(x, y);
          float h = hash(i + g);
          float d = length(g + .5 + .36 * vec2(cos(h * 40.), sin(h * 57.)) - f);
          if (d < best) { next = best; best = d; tone = h; } else next = min(next, d);
        }
        return vec2(tone, next - best);
      }
      float caustics(vec2 p, float t) {
        vec2 q = p + .5 * vec2(sin(p.y * 1.1 + t), cos(p.x * 1.2 - t * .8));
        float a = abs(sin(q.x * 1.7 + 1.3 * sin(q.y * 1.4 + t * .7)));
        float b = abs(sin(q.y * 1.9 + 1.3 * sin(q.x * 1.3 - t * .6)));
        return pow(max(0., 1. - min(a, b)), 7.);
      }
      void main() {
        vec2 p = vOffset;
        float t = uClock;
        float edge = length(p) - vRadius;
        float fall = distance(p, vec2(vRadius - ${SPOUT_REACH.toFixed(2)}, 0.));
        vec3 away = cameraPosition - vWorld;
        float reach = length(away);
        vec3 eye = away / reach;
        // Fine waves settle with distance, so far pools do not shimmer.
        vec2 tilt = slope(p, t, fall) * (1. - .72 * smoothstep(14., 70., reach));
        vec3 n = normalize(vec3(-tilt.x, 1., -tilt.y));

        // Bend the sight line and follow it to the stones on the floor.
        vec3 down = refract(-eye, n, .75);
        vec2 run = down.xz / max(.35, -down.y);
        vec2 bedAt = p + run * basin(p);
        float deep = basin(bedAt);
        bedAt = p + run * deep;
        vec2 cell = bedAt * 2.1 + .55 * vec2(noise(bedAt * 1.7), noise(bedAt * 1.7 + 9.));
        vec2 stone = pebbles(cell);
        float fine = 1. - smoothstep(.12, .55, length(fwidth(cell)));
        vec3 bed = mix(vec3(.30, .33, .29), vec3(.70, .63, .50), stone.x);
        bed = mix(bed, vec3(.36, .52, .44), step(.72, fract(stone.x * 7.)));
        bed *= mix(.92, mix(.56, 1.06, smoothstep(0., .34, stone.y)), fine);
        float day = 1. - uNight;
        float web = caustics(bedAt, t * .9) * (1. - smoothstep(24., 60., reach));
        bed *= .86 + web * (1.5 * day + .25) * (1. - .32 * deep / 1.9);

        // Each terrace keeps its own mineral hue.
        float terrace = clamp((vLevel - 2.) / 6., 0., 1.);
        vec3 body = mix(vec3(.004, .33, .42), vec3(.010, .40, .22), terrace);
        vec3 lit = mix(vec3(.05, .66, .64), vec3(.12, .68, .36), terrace);
        float path = deep * (1. + .55 * length(run));
        vec3 clear = exp(-path * mix(vec3(1.45, .42, .40), vec3(1.25, .36, .70), terrace));
        float cloud = noise(p * .32 + vec2(t * .05, -t * .04)) * .6 + noise(p * .9 - t * .06) * .4;
        vec3 mineral = mix(body, lit, .06 + .26 * cloud + .30 * (1. - deep / 1.9));
        vec3 col = bed * clear + mineral * (1. - clear);

        // The bath house shades the corner under its eaves.
        float eaves = smoothstep(2.8, 3.8, p.y) * (1. - smoothstep(4.2, 5.8, abs(p.x))) * (1. - step(3., vLevel));
        col *= 1. - .30 * eaves * day;
        col = mix(col, col * vec3(1.25, .74, .55) + vec3(.05, .012, 0.), uSunset * .55);
        col *= mix(vec3(1.), vec3(.13, .30, .46), uNight);
        // 빛나는 버섯 사이에서 물도 옅게 빛을 머금는다.
        col += uNight * mix(vec3(.004, .085, .125), vec3(.006, .095, .075), terrace) * (.55 + .7 * cloud + .5 * web);

        float fresnel = .02 + .62 * pow(clamp(1. - dot(n, eye), 0., 1.), 4.6);
        vec3 bounce = reflect(-eye, normalize(n * vec3(1.6, 1., 1.6)));
        vec3 sky = mix(uAtmo, mix(vec3(.17, .43, .82), vec3(.012, .022, .06), uNight), smoothstep(.08, .75, bounce.y));
        vec3 woods = mix(vec3(.10, .20, .075), vec3(.008, .020, .022), uNight) * (.75 + .5 * noise(vec2(atan(bounce.z, bounce.x) * 7., bounce.y * 5.)));
        vec3 mirror = mix(woods, sky, smoothstep(.10, .34, bounce.y + .07 * noise(vec2(atan(bounce.z, bounce.x) * 11., 2.))));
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
        float lap = smoothstep(-.30, -.04, edge + .13 * noise(p * 2.6 + t * .35) - .05 * sin(t * 1.1 + p.x));
        float froth = (1. - smoothstep(.10, .62, fall + .28 * noise(p * 7. + vec2(t * 1.7, -t)))) * (.6 + .4 * noise(p * 16. - t * 2.));
        float white = max(lap * .55, froth * .92);
        float mist = smoothstep(.42, .86, noise(p * .42 + vec2(t * .13, t * .05)) * .65 + noise(p * 1.1 - vec2(t * .09, t * .12)) * .35);
        white = max(white, mist * (.05 + .13 * pow(clamp(1. - eye.y, 0., 1.), 2.)));
        vec3 foam = mix(mix(vec3(.93, 1., .97), vec3(1., .80, .62), uSunset * .6), vec3(.20, .30, .42), uNight);
        col = mix(col, foam, white);
        gl_FragColor = vec4(col, 1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const mesh = new InstancedMesh(new CircleGeometry(1, 64), material, POOLS.length);
  const pose = new Object3D();
  pose.rotation.x = -Math.PI / 2;
  POOLS.forEach(({ x, z, level, r }, i) => {
    pose.position.set(x, level, z);
    pose.scale.setScalar(r);
    pose.updateMatrix();
    mesh.setMatrixAt(i, pose.matrix);
  });
  return mesh;
}

/** 대나무 끝에서 탕으로 떨어지는 물줄기. */
export function spoutFalls(ctx: RegionStageContext, clock: { value: number }): InstancedMesh {
  const height = 1.62;
  const geometry = new CylinderGeometry(1, 1, 1, 10, 10, true);
  const pos = geometry.getAttribute("position");
  for (let i = 0; i < pos.count; i++) {
    const drop = 0.5 - pos.getY(i);
    // 흐름은 앞으로 밀려 나오다 가늘어지고, 수면 가까이에서 다시 퍼진다.
    const r = 0.115 - 0.045 * Math.sin(Math.PI * Math.min(1, drop * 1.35)) + 0.05 * drop ** 5;
    pos.setXYZ(i, -0.20 * Math.sqrt(drop) + pos.getX(i) * r, height * (1 - drop), pos.getZ(i) * r * 1.15);
  }
  geometry.computeVertexNormals();
  const material = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { uClock: clock, uNight: ctx.uniforms.uNight, uSunset: ctx.uniforms.uSunset },
    vertexShader: /* glsl */ `
      varying vec2 vFlow;
      varying float vFacing;
      void main() {
        vFlow = uv;
        vec4 view = modelViewMatrix * instanceMatrix * vec4(position, 1.);
        vFacing = abs(dot(normalize(normalMatrix * normal), normalize(view.xyz)));
        gl_Position = projectionMatrix * view;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vFlow;
      varying float vFacing;
      uniform float uClock;
      uniform float uNight;
      uniform float uSunset;
      ${NOISE}
      void main() {
        float drop = clamp(1. - vFlow.y, 0., 1.);
        float strand = noise(vec2(vFlow.x * 14., sqrt(drop) * 9. - uClock * 6.5)) * .6
          + noise(vec2(vFlow.x * 31., sqrt(drop) * 20. - uClock * 11.)) * .4;
        float white = smoothstep(.42, .78, strand + drop * .20) * .8 + (1. - vFacing) * .35;
        vec3 col = mix(vec3(.30, .78, .80), vec3(.95, 1., 1.), clamp(white, 0., 1.));
        col = mix(col, vec3(1., .72, .48), uSunset * .3) * mix(vec3(1.), vec3(.22, .32, .46), uNight);
        gl_FragColor = vec4(col, .46 + .46 * clamp(white, 0., 1.));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const mesh = new InstancedMesh(geometry, material, POOLS.length);
  const pose = new Object3D();
  POOLS.forEach(({ x, z, level, r }, i) => {
    pose.position.set(x + r - 2.32, level - 0.04, z);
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
      ${NOISE}
      void main() {
        float y = clamp(vPoint.y, 0., 1.);
        float x = vPoint.x - .5;
        // Two rolling layers fold the plume into soft billows instead of a ribbon.
        vec2 q = vec2(x * 3.2 + vSeed, y * 3.4 - vTime * 1.9);
        float roll = noise(q);
        x += (roll - .5) * (.16 + .34 * y);
        float puff = noise(vec2(x * 5.5 - vSeed, y * 5.2 - vTime * 2.6) + roll * 1.3);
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
