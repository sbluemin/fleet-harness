import {
  BufferGeometry, CatmullRomCurve3, CircleGeometry, Group, LatheGeometry, Mesh, MeshBasicMaterial, MeshStandardMaterial,
  TubeGeometry, Vector2, Vector3, type IUniform,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { WATER_NOISE_GLSL, WATER_SURFACE_GLSL } from "../../../water-shaders.js";

interface WaterUniforms {
  readonly uTime: IUniform<number>;
  readonly uNight: IUniform<number>;
  readonly uSnow: IUniform<number>;
}

const JETS = 8;
/** 위 수반에서 떨어진 물이 닿는 반경(m). 물결 고리와 물막이 같은 자리를 쓴다. */
const SPLASH = 2.05;

/** 두 수반의 수면. 낙수 고리에서 물결이 퍼지고 밤에는 물속 조명이 켜진다. */
function surfaceMaterial(u: WaterUniforms): MeshStandardMaterial {
  const mat = new MeshStandardMaterial({ color: 0x4fb4c6, roughness: 0.16, metalness: 0 });
  mat.customProgramCacheKey = () => "naval-plaza-water-v3";
  mat.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, u);
    shader.vertexShader = `varying vec3 vPool;\n${shader.vertexShader}`
      .replace("#include <begin_vertex>", "#include <begin_vertex>\n vPool = position.xzy;");
    shader.fragmentShader = /* glsl */ `
      varying vec3 vPool;
      uniform float uTime;
      uniform float uNight;
      uniform float uSnow;
      ${WATER_NOISE_GLSL}
      ${WATER_SURFACE_GLSL}
    ${shader.fragmentShader}`
      .replace("#include <color_fragment>", /* glsl */ `
        #include <color_fragment>
        float poolR = length(vPool.xy);
        bool bowl = vPool.z > 1.0;
        float rim = poolR / (bowl ? 1.5 : 3.57);
        float fall = abs(poolR - (bowl ? 1.15 : ${SPLASH.toFixed(2)}));
        WaterRipples w = waterRipples(vPool.xy * 1.6, uTime * 0.78, length(vViewPosition));
        float wave = sin(fall * 15.0 - uTime * 5.2 + w.swell) * exp(-fall * 1.6);
        float bell = 1.0 - smoothstep(0.02, 0.35, fall + w.swell * 0.12);
        float foam = (bell * smoothstep(-0.4, 0.7, w.fleck + wave * 0.46) + waterWash(rim, w)) * (1.0 - uSnow);
        // 돌 수반 안쪽의 넓은 대리석 결이 잔물결에 굴절된다. 얕은 턱에도 맑은 물빛을 남긴다.
        float depth = 0.77 - 0.42 * smoothstep(0.36, 1.0, rim + w.swell * 0.04);
        vec2 bed = vPool.xy - w.tilt * depth * 0.55;
        float vein = abs(sin(dot(bed, vec2(1.54, 2.2)) + 2.3 * vnoise(bed * 1.2)));
        vec3 marble = mix(vec3(0.43, 0.64, 0.69), vec3(0.72, 0.87, 0.9), smoothstep(0.0, 0.22, vein));
        vec3 aqua = mix(vec3(0.018, 0.31, 0.50), vec3(0.04, 0.51, 0.56), rim);
        vec3 through = exp(-depth * vec3(5.8, 2.5, 2.2));
        diffuseColor.rgb = mix(aqua, marble, through) * (1.0 + 0.085 * w.swell);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.82, 0.98, 1.0), min(foam * 0.60, 0.76));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.8, 0.9, 0.97), uSnow * 0.8);
      `)
      .replace("#include <normal_fragment_maps>", /* glsl */ `
        #include <normal_fragment_maps>
        vec2 slope = (w.tilt * 0.60 + vPool.xy / max(0.01, poolR) * wave * 0.10) * (1.0 - uSnow);
        normal = normalize(normal - (viewMatrix * vec4(slope.x, 0.0, slope.y, 0.0)).xyz);
      `)
      .replace("#include <emissivemap_fragment>", /* glsl */ `
        #include <emissivemap_fragment>
        if (uNight > 0.0) {
          // 여덟 노즐을 같은 팔분면으로 접어 가장 가까운 조명까지의 거리를 잰다.
          vec2 q = abs(vPool.xy);
          vec2 jet = vec2(max(q.x, q.y), min(q.x, q.y)) - vec2(2.864, 1.186);
          float nozzle = bowl ? 0.0 : exp(-dot(jet, jet) * 8.0);
          float center = 1.0 - smoothstep(0.30, 0.85, rim);
          float lit = 0.055 + 0.52 * center + 0.42 * nozzle + 0.28 * bell;
          lit *= 1.0 + wave * 0.22;
          totalEmissiveRadiance += (vec3(0.045, 0.39, 0.5) + vec3(0.28, 0.38, 0.43) * foam)
            * lit * uNight * (1.0 - 0.6 * uSnow);
        }
      `);
  };
  return mat;
}

/** 물줄기와 위 수반의 물막. uv.y를 따라 흰 결이 흘러내린다. */
function streamMaterial(u: WaterUniforms): MeshBasicMaterial {
  const mat = new MeshBasicMaterial({ color: 0xe9fbff, transparent: true, depthWrite: false });
  mat.customProgramCacheKey = () => "naval-plaza-stream-v3";
  mat.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, u);
    shader.vertexShader = `varying vec2 vFlow;\n${shader.vertexShader}`
      .replace("#include <begin_vertex>", "#include <begin_vertex>\n vFlow = uv;");
    shader.fragmentShader = /* glsl */ `
      varying vec2 vFlow;
      ${WATER_NOISE_GLSL}
      uniform float uTime;
      uniform float uNight;
      uniform float uSnow;
    ${shader.fragmentShader}`.replace("#include <color_fragment>", /* glsl */ `
        #include <color_fragment>
        float jet = step(vFlow.x, -0.5);
        float travel = vFlow.y * 5.2 - uTime * 4.1;
        float thread = vnoise(vec2(vFlow.x * 74.0, travel * 0.6));
        float bead = vnoise(vec2(vFlow.x * 137.0 + thread, travel * 2.8));
        float crest = smoothstep(0.38, 0.84, thread * 0.58 + bead * 0.42);
        float sheet = mix(0.54, 0.07 + 0.79 * crest, vFlow.y) + 0.18 * smoothstep(0.86, 1.0, vFlow.y);
        diffuseColor.a = mix(sheet, 0.66 + 0.31 * bead, jet) * (1.0 - uSnow);
        diffuseColor.rgb = mix(vec3(0.09, 0.60, 0.69), vec3(0.96, 1.0, 1.0), 0.16 + 0.84 * crest);
        diffuseColor.rgb *= mix(vec3(1.0), vec3(0.52, 0.86, 1.0), uNight);
        if (diffuseColor.a < 0.02) discard;
      `);
  };
  return mat;
}

function jetGeometry(): BufferGeometry {
  const jets = Array.from({ length: JETS }, (_, i) => {
    const angle = (i + 0.5) * Math.PI * 2 / JETS;
    const curve = new CatmullRomCurve3(Array.from({ length: 9 }, (_, k) => {
      const t = k / 8;
      const r = 3.1 - 1.95 * t;
      return new Vector3(r * Math.cos(angle), 0.6 + 1.3 * t + 3.4 * t * (1 - t), r * Math.sin(angle));
    }));
    const tube = new TubeGeometry(curve, 22, 0.049, 7);
    // 물막과 한 번에 그리면서 물줄기만 구분하도록 uv.x를 음수로 옮긴다.
    const source = tube.getAttribute("uv");
    for (let k = 0; k < source.count; k++) source.setXY(k, -1 - i * 0.37, source.getX(k));
    return tube;
  });
  // Blender에서 잡은 수반 테두리 단면을 따라 물막을 말아 내린다.
  const profile = [
    [1.49, 1.903], [1.59, 1.936], [1.68, 1.921], [1.76, 1.862],
    [1.84, 1.689], [1.91, 1.407], [1.986, 1.02], [SPLASH, 0.53],
  ];
  const sheet = new LatheGeometry(profile.map(([r, y]) => new Vector2(r, y)), 96);
  const merged = mergeGeometries([...jets, sheet]);
  for (const part of [...jets, sheet]) part.dispose();
  return merged;
}

export function createFountainWater(uniforms: WaterUniforms): Group {
  const root = new Group();
  const basin = new CircleGeometry(3.57, 64).rotateX(-Math.PI / 2).translate(0, 0.55, 0);
  const bowl = new CircleGeometry(1.5, 40).rotateX(-Math.PI / 2).translate(0, 1.9, 0);
  const pools = new Mesh(mergeGeometries([basin, bowl]), surfaceMaterial(uniforms));
  pools.receiveShadow = true;
  basin.dispose();
  bowl.dispose();
  const stream = new Mesh(jetGeometry(), streamMaterial(uniforms));
  stream.material.side = 2;
  stream.renderOrder = 2;
  root.add(pools, stream);
  return root;
}
