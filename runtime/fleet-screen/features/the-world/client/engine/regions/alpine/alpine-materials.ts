import { DoubleSide, GLSL3, MeshStandardMaterial, RepeatWrapping, ShaderMaterial, TextureLoader, UniformsLib, UniformsUtils, Vector3 } from "three";
import { GLSL3_TONEMAP_AND_COLORSPACE } from "../../meadow-shaders.js";
import { applyPainterlyClothShader } from "../../world-prop-geometry.js";
import type { RegionSharedUniforms } from "../region-contract.js";

/** 바위·눈·나무·목재가 모두 쓰는 정점 색 재질. */
export function createAlpineSolidMaterial(): MeshStandardMaterial {
  return new MeshStandardMaterial({ vertexColors: true, roughness: 0.86, metalness: 0 });
}

/** 불투명한 한 겹에 표면의 금과 그 아래 흐르는 푸른 결을 서로 다른 깊이로 투영한다. */
export function createAlpineIceMaterial(uniforms: RegionSharedUniforms): MeshStandardMaterial {
  const grain = new TextureLoader().load(new URL("./ice.webp", import.meta.url).href);
  grain.wrapS = grain.wrapT = RepeatWrapping;
  const mat = new MeshStandardMaterial({ vertexColors: true, roughness: 0.24 });
  mat.addEventListener("dispose", () => grain.dispose());
  mat.customProgramCacheKey = () => "the-world-alpine-ice-v2";
  mat.onBeforeCompile = (shader) => {
    shader.uniforms["uNight"] = uniforms.uNight;
    shader.uniforms["uIce"] = { value: grain };
    shader.vertexShader = `varying vec3 vIce; varying vec3 vSlope;\n${shader.vertexShader}`.replace(
      "#include <project_vertex>",
      /* glsl */ `
      #include <project_vertex>
      vec4 icePoint = vec4(transformed, 1.0);
      #ifdef USE_INSTANCING
        icePoint = instanceMatrix * icePoint;
      #endif
      vIce = (modelMatrix * icePoint).xyz;
      // 북동 사면만 빙하의 흐름에 맞춘 좌표를 쓴다. 경사면의 거리에 높이 차도 반영한다.
      vec2 across = vec2(0.555, 0.832);
      float downhill = dot(icePoint.xz, vec2(across.y, -across.x));
      vSlope = vec3(dot(icePoint.xz, across), downhill * 0.82 - icePoint.y * 0.57,
                    step(0.0, icePoint.x) * step(icePoint.z, 0.0));
      `,
    );
    shader.fragmentShader = `varying vec3 vIce; varying vec3 vSlope; uniform float uNight; uniform sampler2D uIce;\n${shader.fragmentShader}`.replace(
      "#include <emissivemap_fragment>",
      /* glsl */ `
      #include <emissivemap_fragment>
      vec3 eye = normalize(cameraPosition - vIce);
      vec3 N = inverseTransformDirection(normal, viewMatrix);
      float rim = pow(1.0 - clamp(dot(N, eye), 0.0, 1.0), 2.6);
      vec2 uv = vec2(vIce.x - 0.72 * vIce.z, vIce.y + 0.19 * vIce.z) * 0.195;
      vec2 inside = vec2(vIce.z + 0.47 * vIce.x, vIce.y + 0.38 * vIce.x) * 0.15;
      float glacier = vSlope.z;
      vec2 flow = vSlope.xy * vec2(0.10, 0.077);
      vec3 face = texture2D(uIce, mix(uv, flow, glacier)).rgb;
      inside = mix(inside, flow * 0.72 + vec2(0.43, 0.0), glacier);
      vec3 veil = texture2D(uIce, inside + (eye.xz - N.xz * 0.46) * 0.055).rgb;
      float cloud = smoothstep(0.29, 0.76, face.r * 0.32 + veil.r * 0.68);
      float stria = smoothstep(0.38, 0.78, face.g * 0.72 + veil.g * 0.28);
      float snow = smoothstep(0.62, 0.96, N.y + (face.r - 0.5) * 0.38);
      float fissure = (face.b * 0.71 + veil.b * 0.25) * (1.0 - glacier * 0.6);
      // 빙하에는 넓은 얼음판 사이의 어두운 골을 남기고 흰 결을 줄인다.
      float groove = glacier * (1.0 - smoothstep(0.22, 0.41, face.r * 0.56 + veil.g * 0.44));
      snow *= mix(1.0, smoothstep(0.44, 0.82, face.r), glacier);
      stria = mix(stria, 0.42, glacier * 0.65);
      vec3 body = diffuseColor.rgb * (0.51 + cloud * 0.54 + stria * 0.36);
      body += vec3(0.05, 0.36, 0.41) * cloud * stria;
      body = mix(body, vec3(0.008, 0.065, 0.20), groove);
      body = mix(body, vec3(0.79, 0.97, 1.0), min(1.0, fissure + rim * 0.42));
      diffuseColor.rgb = mix(body, vec3(0.87, 0.95, 1.0), snow);
      float glint = smoothstep(0.84, 0.98, reflect(-eye, N).y + (face.g - 0.5) * 0.29);
      totalEmissiveRadiance += (1.0 - snow) * (
        vec3(0.52, 0.93, 1.0) * (glint * 0.38 + rim * 0.44 + fissure * 0.32)
        + body * (0.11 + stria * 0.15 + uNight * 0.14)
      ) * mix(1.0, 0.73, uNight);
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
    forceSinglePass: true,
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
        q.x += 0.17 * sin(q.y * 3.6 + vFlow.x * 1.7);
        float streak = vn(vec2(q.x * mix(0.55, 0.32, fall), q.y * mix(1.4, 3.4, fall)));
        float fine = vn(vec2(q.x * 1.7, q.y * mix(2.6, 6.0, fall)) + 7.3);
        float nightT = smoothstep(0.46, 0.94, uNight);
        vec3 deep = mix(vec3(0.025, 0.29, 0.52), vec3(0.02, 0.09, 0.19), nightT);
        vec3 pale = mix(vec3(0.24, 0.84, 0.83), vec3(0.06, 0.22, 0.36), nightT);
        // 초원 강과 만나는 하류에서는 강의 차분한 물빛으로 바뀐다.
        float outlet = smoothstep(-284.0, -256.0, vWorld.x);
        deep = mix(deep, mix(vec3(0.25, 0.45, 0.50), vec3(0.03, 0.08, 0.15), nightT), outlet);
        pale = mix(pale, mix(vec3(0.42, 0.62, 0.64), vec3(0.07, 0.16, 0.25), nightT), outlet);
        vec3 col = mix(pale, deep, smoothstep(0.0, 0.55, edge));
        col = mix(col, vec3(0.86, 0.55, 0.42), uSunset * 0.28 * (1.0 - nightT));
        vec3 foam = mix(vec3(0.93, 0.98, 1.0), vec3(0.30, 0.44, 0.62), nightT);
        float ripple = smoothstep(0.62, 0.86, streak * 0.6 + fine * 0.4);
        float shore = (1.0 - smoothstep(0.04, 0.16, edge + (fine - 0.5) * 0.12));
        // 얕은 물의 바닥에 모이는 빛과 물가에서 부서지는 물결.
        float net = 1.0 - smoothstep(0.0, 0.052, abs(streak - fine * 0.38 - 0.32));
        float shallow = 1.0 - smoothstep(0.12, 0.87, edge);
        col += vec3(0.20, 0.43, 0.34) * net * shallow * (1.0 - nightT) * (1.0 - fall);
        float white = max(ripple * 0.23, shore * (0.57 + 0.43 * streak));
        white = mix(white, smoothstep(0.32, 0.78, streak * 0.46 + fine * 0.54) + shore * 0.17, fall);
        col = mix(col, foam, min(1.0, white));
        vec3 V = normalize(cameraPosition - vWorld);
        vec3 N = normalize(vec3((fine - 0.5) * 0.22, 1.0, (streak - 0.5) * 0.22));
        float spec = pow(max(0.0, dot(N, normalize(normalize(uSunDir) + V))), 90.0) * (1.0 - fall) * (1.0 - ice);
        float line = abs(fract(vFlow.x * 1.35 - t * 0.58 + fine * 1.55) - 0.5);
        float crest = (1.0 - smoothstep(0.01, 0.08, line)) * smoothstep(0.67, 0.92, streak);
        col = mix(col, foam, crest * (1.0 - fall) * 0.6);
        float sky = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 3.0);
        col = mix(col, foam, sky * 0.32 * (1.0 - fall));
        col += vec3(1.0, 0.95, 0.82) * spec * mix(0.8, 0.25, nightT);
        // 얼음: 푸른 판에 흰 금이 가고 눈결이 덮인다.
        float vein = 1.0 - smoothstep(0.0, 0.055, abs(vn(vWorld.xz * 0.55) - 0.5));
        float powder = smoothstep(0.45, 0.75, vn(vWorld.xz * 0.23 + 4.0));
        vec3 iceCol = mix(vec3(0.12, 0.53, 0.83), vec3(0.85, 0.97, 1.0), min(1.0, powder * 0.61 + vein * 0.58 + shallow * 0.27 + sky * 0.19 + fall * streak * 0.55));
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
