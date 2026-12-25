import { DoubleSide, GLSL3, MeshStandardMaterial, ShaderMaterial, UniformsLib, UniformsUtils, Vector3 } from "three";
import { GLSL3_TONEMAP_AND_COLORSPACE } from "../../meadow-shaders.js";
import { applyPainterlyClothShader } from "../../world-prop-geometry.js";
import type { RegionSharedUniforms } from "../region-contract.js";

/** 바위·눈·나무·목재가 모두 쓰는 정점 색 재질. */
export function createAlpineSolidMaterial(): MeshStandardMaterial {
  return new MeshStandardMaterial({ vertexColors: true, roughness: 0.86, metalness: 0 });
}

/** 가장자리가 밝고 밤에 은은히 푸른 얼음. */
export function createAlpineIceMaterial(uniforms: RegionSharedUniforms): MeshStandardMaterial {
  const mat = new MeshStandardMaterial({ vertexColors: true, roughness: 0.16, metalness: 0.02 });
  mat.customProgramCacheKey = () => "the-world-alpine-ice-v1";
  mat.onBeforeCompile = (shader) => {
    shader.uniforms["uNight"] = uniforms.uNight;
    shader.fragmentShader = `uniform float uNight;\n${shader.fragmentShader}`.replace(
      "#include <emissivemap_fragment>",
      /* glsl */ `
      #include <emissivemap_fragment>
      float iceRim = pow(1.0 - abs(dot(normalize(vNormal), normalize(vViewPosition))), 2.2);
      totalEmissiveRadiance += diffuseColor.rgb * mix(0.10, 0.16, uNight);
      totalEmissiveRadiance += vec3(0.36, 0.80, 1.0) * iceRim * mix(0.34, 0.30, uNight);
      `,
    );
  };
  return mat;
}

/** 마을 깃발과 같은 천 셰이더. */
export function createAlpineFlagMaterial(uniforms: RegionSharedUniforms): MeshStandardMaterial {
  const mat = new MeshStandardMaterial({ color: 0xffffff });
  applyPainterlyClothShader(mat, { mode: "flag", timeUniform: uniforms.uTime, weather: uniforms });
  return mat;
}

/**
 * 못·계류·폭포가 함께 쓰는 물.
 *
 * `aFlow` = (흐름 방향 거리, 가로 -1..1, 떨어지는 정도 0..1, 가장자리 0..1). 눈 날씨에는 초원 강처럼 언다.
 */
export function createAlpineWaterMaterial(uniforms: RegionSharedUniforms): ShaderMaterial {
  return new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    fog: true,
    uniforms: {
      ...UniformsUtils.clone(UniformsLib.fog),
      uTime: uniforms.uTime,
      uNight: uniforms.uNight,
      uSnow: uniforms.uSnow,
      uSunset: uniforms.uSunset,
      uSunDir: { value: new Vector3(0.5, 0.85, 0.4) },
    },
    vertexShader: /* glsl */ `
      #include <fog_pars_vertex>
      attribute vec4 aFlow;
      out vec4 vFlow;
      out vec3 vWorld;
      void main() {
        vFlow = aFlow;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        vec4 mvPosition = viewMatrix * wp;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }
    `,
    fragmentShader: /* glsl */ `
      #include <fog_pars_fragment>
      in vec4 vFlow;
      in vec3 vWorld;
      out vec4 fragColor;
      uniform float uTime;
      uniform float uNight;
      uniform float uSnow;
      uniform float uSunset;
      uniform vec3 uSunDir;
      float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float vn(vec2 p) {
        vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y);
      }
      void main() {
        float fall = vFlow.z;
        float edge = vFlow.w;
        float ice = smoothstep(0.15, 0.85, uSnow);
        float t = uTime * (1.0 - ice);
        float speed = mix(0.62, 5.5, fall);
        vec2 q = vec2(vFlow.x - t * speed, vFlow.y * 3.0);
        float streak = vn(vec2(q.x * mix(0.55, 0.32, fall), q.y * mix(1.4, 3.4, fall)));
        float fine = vn(vec2(q.x * 1.7, q.y * mix(2.6, 6.0, fall)) + 7.3);
        float nightT = smoothstep(0.46, 0.94, uNight);
        vec3 deep = mix(vec3(0.05, 0.44, 0.60), vec3(0.02, 0.09, 0.19), nightT);
        vec3 pale = mix(vec3(0.30, 0.80, 0.86), vec3(0.06, 0.22, 0.36), nightT);
        // 초원 강과 만나는 하류에서는 강의 차분한 물빛으로 바뀐다.
        float outlet = smoothstep(-284.0, -256.0, vWorld.x);
        deep = mix(deep, mix(vec3(0.25, 0.45, 0.50), vec3(0.03, 0.08, 0.15), nightT), outlet);
        pale = mix(pale, mix(vec3(0.42, 0.62, 0.64), vec3(0.07, 0.16, 0.25), nightT), outlet);
        vec3 col = mix(pale, deep, smoothstep(0.0, 0.55, edge));
        col = mix(col, vec3(0.86, 0.55, 0.42), uSunset * 0.28 * (1.0 - nightT));
        vec3 foam = mix(vec3(0.93, 0.98, 1.0), vec3(0.30, 0.44, 0.62), nightT);
        float ripple = smoothstep(0.62, 0.86, streak * 0.6 + fine * 0.4);
        float shore = (1.0 - smoothstep(0.04, 0.16, edge + (fine - 0.5) * 0.12));
        float white = max(ripple * 0.35, shore * 0.7);
        white = mix(white, smoothstep(0.25, 0.72, streak * 0.65 + fine * 0.35), fall);
        col = mix(col, foam, white);
        vec3 V = normalize(cameraPosition - vWorld);
        vec3 N = normalize(vec3((fine - 0.5) * 0.22, 1.0, (streak - 0.5) * 0.22));
        float spec = pow(max(0.0, dot(N, normalize(normalize(uSunDir) + V))), 90.0) * (1.0 - fall) * (1.0 - ice);
        col += vec3(1.0, 0.95, 0.82) * spec * mix(0.8, 0.25, nightT);
        // 얼음: 푸른 판에 흰 금이 가고 눈결이 덮인다.
        float vein = 1.0 - smoothstep(0.0, 0.055, abs(vn(vWorld.xz * 0.55) - 0.5));
        float powder = smoothstep(0.45, 0.75, vn(vWorld.xz * 0.23 + 4.0));
        vec3 iceCol = mix(vec3(0.42, 0.76, 0.94), vec3(0.80, 0.93, 1.0), powder * 0.7 + vein * 0.5 + fall * (0.2 + streak * 0.4));
        iceCol *= mix(vec3(1.0), vec3(0.20, 0.31, 0.50), nightT);
        col = mix(col, iceCol, ice);
        float alpha = smoothstep(0.0, 0.09, edge) * mix(0.90, 0.96, fall) * (1.0 - smoothstep(-247.0, -241.0, vWorld.x));
        fragColor = vec4(col, alpha);
        ${GLSL3_TONEMAP_AND_COLORSPACE}
        #ifdef USE_FOG
          float fogFactor = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
          fragColor.rgb = mix(fragColor.rgb, linearToOutputTexel(vec4(fogColor, 1.0)).rgb, fogFactor);
        #endif
      }
    `,
  });
}
