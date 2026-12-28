import {
  BufferGeometry, CatmullRomCurve3, CircleGeometry, Group, LatheGeometry, Mesh, MeshBasicMaterial, MeshStandardMaterial,
  TubeGeometry, Vector2, Vector3, type IUniform,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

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
  mat.customProgramCacheKey = () => "naval-plaza-water-v1";
  mat.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, u);
    shader.vertexShader = `varying vec2 vPool;\n${shader.vertexShader}`
      .replace("#include <begin_vertex>", "#include <begin_vertex>\n vPool = position.xz;");
    shader.fragmentShader = /* glsl */ `
      varying vec2 vPool;
      uniform float uTime;
      uniform float uNight;
      uniform float uSnow;
      float poolWave(vec2 p) {
        float r = length(p);
        float fall = abs(r - ${SPLASH.toFixed(2)});
        float ring = sin(fall * 15.0 - uTime * 5.2) * exp(-fall * 1.5);
        float cross = sin(p.x * 5.1 + uTime * 1.3 + sin(p.y * 3.7)) * sin(p.y * 5.9 - uTime * 1.1);
        return (ring * 0.72 + cross * 0.34) * (1.0 - uSnow);
      }
    ${shader.fragmentShader}`
      .replace("#include <color_fragment>", /* glsl */ `
        #include <color_fragment>
        float poolR = length(vPool);
        float wave = poolWave(vPool);
        float bell = smoothstep(0.34, 0.0, abs(poolR - ${SPLASH.toFixed(2)}));
        float churn = 0.5 + 0.5 * sin(atan(vPool.y, vPool.x) * 26.0 + sin(poolR * 21.0 - uTime * 6.0) * 2.4);
        float foam = bell * smoothstep(0.38, 0.9, churn + wave * 0.4) * (1.0 - uSnow);
        diffuseColor.rgb = mix(diffuseColor.rgb * 0.62, diffuseColor.rgb * 1.2, smoothstep(-0.6, 0.7, wave) * 0.7 + poolR * 0.08);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.9, 0.98, 1.0), clamp(foam * 0.82 + smoothstep(0.62, 0.86, wave) * 0.4, 0.0, 1.0));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.8, 0.9, 0.97), uSnow * 0.8);
      `)
      .replace("#include <normal_fragment_maps>", /* glsl */ `
        #include <normal_fragment_maps>
        vec2 slope = vec2(poolWave(vPool + vec2(0.03, 0.0)) - wave, poolWave(vPool + vec2(0.0, 0.03)) - wave) * 1.1;
        normal = normalize(normal - (viewMatrix * vec4(slope.x, 0.0, slope.y, 0.0)).xyz);
      `)
      .replace("#include <emissivemap_fragment>", /* glsl */ `
        #include <emissivemap_fragment>
        float lit = 0.55 + 0.5 * smoothstep(-0.4, 0.8, wave) + 0.6 * exp(-pow(poolR - 3.1, 2.0) * 5.0);
        totalEmissiveRadiance += (vec3(0.05, 0.42, 0.52) * lit + vec3(0.42, 0.52, 0.5) * foam) * uNight * (1.0 - 0.6 * uSnow);
      `);
  };
  return mat;
}

/** 물줄기와 위 수반의 물막. uv.y를 따라 흰 결이 흘러내린다. */
function streamMaterial(u: WaterUniforms): MeshBasicMaterial {
  const mat = new MeshBasicMaterial({ color: 0xe9fbff, transparent: true, depthWrite: false });
  mat.customProgramCacheKey = () => "naval-plaza-stream-v2";
  mat.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, u);
    shader.vertexShader = `varying vec2 vFlow;\n${shader.vertexShader}`
      .replace("#include <begin_vertex>", "#include <begin_vertex>\n vFlow = uv;");
    shader.fragmentShader = /* glsl */ `
      varying vec2 vFlow;
      uniform float uTime;
      uniform float uNight;
      uniform float uSnow;
    ${shader.fragmentShader}`.replace("#include <color_fragment>", /* glsl */ `
        #include <color_fragment>
        float jet = step(vFlow.x, -0.5);
        float turn = vFlow.x * 6.2832;
        float strand = 0.5 + 0.5 * sin(turn * 46.0 + sin(turn * 7.0) * 3.0);
        float thread = 0.5 + 0.5 * sin(turn * 83.0 + sin(turn * 5.0 + 1.7) * 4.0);
        float pulse = 0.5 + 0.5 * sin(vFlow.y * 19.0 - uTime * 11.0 + sin(turn * 23.0) * 2.6);
        // 물막은 위에서 얇고 고르게 넘치고 아래로 갈수록 가닥으로 갈라진다.
        float sheet = mix(0.34, smoothstep(0.35, 0.95, strand * 0.55 + thread * 0.45) * 0.62, vFlow.y);
        sheet = sheet * (0.62 + 0.38 * pulse) + 0.3 * smoothstep(0.86, 1.0, vFlow.y);
        diffuseColor.a = mix(sheet, 0.48 + 0.4 * pulse, jet) * (1.0 - uSnow);
        diffuseColor.rgb *= mix(vec3(0.96), vec3(0.52, 0.86, 1.0), uNight);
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
    const tube = new TubeGeometry(curve, 18, 0.034, 5);
    // 물막과 한 번에 그리면서 물줄기만 구분하도록 uv.x를 음수로 옮긴다.
    const source = tube.getAttribute("uv");
    for (let k = 0; k < source.count; k++) source.setXY(k, -1 - i * 0.37, source.getX(k));
    return tube;
  });
  const sheet = new LatheGeometry([[1.6, 1.93], [1.72, 1.88], [1.84, 1.6], [1.95, 1.12], [SPLASH, 0.53]].map(([r, y]) => new Vector2(r, y)), 72);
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
