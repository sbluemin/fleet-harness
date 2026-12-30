import { DoubleSide, GLSL3, MeshStandardMaterial, RepeatWrapping, ShaderMaterial, TextureLoader, UniformsLib, UniformsUtils, Vector3 } from "three";
import { GLSL3_TONEMAP_AND_COLORSPACE } from "../../meadow-shaders.js";
import { applyPainterlyClothShader } from "../../world-prop-geometry.js";
import { WATER_NOISE_GLSL, WATER_SURFACE_GLSL } from "../../water-shaders.js";
import type { RegionSharedUniforms, RegionStageContext } from "../region-contract.js";
import { worldAsset } from "../../../world-assets.js";

/** 바위·눈·나무·목재가 모두 쓰는 정점 색 재질. */
export function createAlpineSolidMaterial(): MeshStandardMaterial {
  return new MeshStandardMaterial({ vertexColors: true, roughness: 0.86, metalness: 0 });
}

/** 불투명한 한 겹에 표면의 빛과 그 아래 켜켜이 갇힌 기포를 서로 다른 깊이로 투영한다. */
export function createAlpineIceMaterial(uniforms: RegionSharedUniforms): MeshStandardMaterial {
  const grain = new TextureLoader().load(worldAsset("regions/alpine/ice.webp"));
  grain.wrapS = grain.wrapT = RepeatWrapping;
  const mat = new MeshStandardMaterial({ vertexColors: true, roughness: 0.24 });
  mat.addEventListener("dispose", () => grain.dispose());
  mat.customProgramCacheKey = () => "the-world-alpine-ice-v3";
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
      float rim = pow(1.0 - clamp(dot(N, eye), 0.0, 1.0), 2.3);
      // R은 휘어진 층, G는 가는 반사광, B는 얼음 안에 갇힌 기포.
      vec2 uv = vec2(dot(vIce.xz, vec2(0.72, -0.694)), vIce.y + 0.16 * vIce.z) * 0.32;
      vec2 flow = vSlope.xy * vec2(0.094, 0.065);
      vec2 faceUV = mix(uv, flow, vSlope.z);
      vec2 offset = vec2(eye.x - eye.z, eye.y) - vec2(N.x - N.z, N.y) * 0.54;
      vec3 face = texture2D(uIce, faceUV).rgb;
      vec3 deep = texture2D(uIce, faceUV * 0.73 + vec2(0.37, 0.15) + offset * 0.064).rgb;
      float layer = smoothstep(0.21, 0.81, face.r * 0.36 + deep.r * 0.64);
      float air = smoothstep(0.14, 0.86, deep.b) + smoothstep(0.28, 0.95, face.b) * 0.56;
      float glint = smoothstep(0.74, 0.93, reflect(-eye, N).y + (face.r - 0.5) * 0.14);
      float cut = smoothstep(0.2, 0.86, face.g) * (0.46 + 0.44 * layer);
      vec3 body = diffuseColor.rgb * (0.46 + layer * 0.93) + vec3(0.005, 0.12, 0.14) * layer;
      vec3 light = vec3(0.67, 1.0, 1.0);
      float bright = min(1.0, air + cut + glint * 0.52 + rim * 0.82);
      float cap = smoothstep(0.62, 0.96, N.y + (face.r - 0.5) * 0.33) * (1.0 - 0.82 * vSlope.z);
      diffuseColor.rgb = mix(mix(body, light, bright), vec3(0.84, 0.96, 1.0), cap);
      totalEmissiveRadiance += (1.0 - cap) * (light * bright * 0.54 + body * 0.19)
        * mix(1.0, 0.42, uNight);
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
 * `aFlow` = 수면은 (흐름 방향 거리, 가로 거리, 여울 세기, 수심),
 * 폭포는 (흐름 방향 거리, 가로 -1..1, 진행도 2..3, 불투명도).
 * 포말은 (화면 가로, 화면 세로, -1, 위상). 눈 날씨에는 초원 강처럼 언다.
 */
export function createAlpineWaterMaterial({ uniforms, gravelTile }: RegionStageContext): ShaderMaterial {
  return new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    forceSinglePass: true,
    depthWrite: false,
    side: DoubleSide,
    fog: true,
    uniforms: {
      ...UniformsUtils.clone(UniformsLib.fog),
      uBed: { value: gravelTile },
      uTime: uniforms.uTime,
      uNight: uniforms.uNight,
      uSnow: uniforms.uSnow,
      uSunset: uniforms.uSunset,
      uSunDir: { value: new Vector3(0.5, 0.85, 0.4) },
    },
    vertexShader: /* glsl */ `
      #include <fog_pars_vertex>
      attribute vec4 aFlow;
      uniform float uTime;
      uniform float uSnow;
      out vec4 vFlow;
      out vec3 vWorld;
      void main() {
        vFlow = aFlow;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        vec4 mvPosition = viewMatrix * wp;
        if (aFlow.z < 0.0) {
          float phase = aFlow.w;
          float age = fract(uTime * (1.14 + phase * 0.65) + phase * 19.0);
          float spray = 1.0 - smoothstep(0.15, 0.85, uSnow);
          float mist = step(0.57, phase);
          float size = mix(0.018 + 0.036 * phase, 0.15 + 0.28 * age, mist);
          float lift = mix(0.36 + phase * 2.0, 0.09 + 0.42 * phase, mist);
          float angle = phase * 83.0;
          vec3 drift = vec3(cos(angle) * age * 1.56, 4.0 * age * (1.0 - age) * lift, sin(angle) * age * 1.56);
          mvPosition.xyz += mat3(viewMatrix) * drift * spray;
          float stretch = mix(1.0 + abs(1.0 - 2.0 * age), 0.8, mist);
          mvPosition.xy += aFlow.xy * vec2(1.0, stretch) * size * spray;
          vFlow.w = spray * smoothstep(0.0, 0.10, age) * (1.0 - smoothstep(0.45, 1.0, age));
          vFlow.z -= mist;
        }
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
      ${WATER_NOISE_GLSL}
      ${WATER_SURFACE_GLSL}

      void main() {
        bool cascade = vFlow.z > 1.5;
        bool spray = vFlow.z < 0.0;
        float ice = smoothstep(0.15, 0.85, uSnow);
        float t = uTime * (1.0 - ice);
        float night = smoothstep(0.46, 0.94, uNight);
        float dusk = uSunset * (1.0 - night);
        vec3 foam = mix(mix(vec3(0.91, 0.98, 1.0), vec3(1.0, 0.81, 0.65), dusk), vec3(0.20, 0.33, 0.51), night);
        vec3 light = mix(mix(vec3(0.94, 1.01, 1.08), vec3(1.06, 0.75, 0.54), dusk), vec3(0.06, 0.11, 0.19), night);
        vec3 sky = mix(mix(vec3(0.68, 0.90, 1.0), vec3(0.99, 0.65, 0.40), dusk), vec3(0.055, 0.13, 0.26), night);
        vec3 deep = mix(mix(vec3(0.014, 0.27, 0.40), vec3(0.21, 0.22, 0.31), dusk), vec3(0.012, 0.052, 0.13), night);
        vec3 shallow = mix(mix(vec3(0.13, 0.53, 0.55), vec3(0.46, 0.37, 0.29), dusk), vec3(0.05, 0.16, 0.24), night);

        // 속도를 정점마다 바꾸면 누적 시간에 비례해 여울의 무늬가 가로줄로 늘어난다.
        float dist = distance(cameraPosition, vWorld);
        vec2 current = cascade ? vFlow.xy * vec2(0.32, 2.65) : vFlow.xy;
        WaterRipples w = waterRipples(current, t * (cascade ? 3.5 : 1.08), dist);
        vec2 p = vWorld.xz;
        float shore = 1.0 - vFlow.w + (vnoise(p * 1.4) - 0.5) * 0.09 + w.fleck * 0.025;
        float shelf = smoothstep(0.02, 0.87, shore);
        // 하류는 초원의 시냇물과 같은 물빛으로 잇는다.
        float outlet = smoothstep(-284.0, -254.0, p.x) * (1.0 - night) * (1.0 - dusk);
        vec3 body = mix(mix(deep, vec3(0.008, 0.20, 0.27), outlet), mix(shallow, vec3(0.10, 0.46, 0.40), outlet), shelf);
        // 고정 바닥의 미분은 폭포와 물보라 분기 전에 구한다.
        vec3 col = waterBed(p, w, shore, body, light);
        float alpha;
        if (spray) {
          float mist = step(vFlow.z, -1.5);
          float r = length(vFlow.xy);
          alpha = vFlow.w * (1.0 - smoothstep(mix(0.40, 0.0, mist), 1.0, r)) * mix(0.94, 0.42, mist);
          col = mix(foam, shallow, 0.34 * r);
        } else {
          vec3 V = normalize(cameraPosition - vWorld);
          vec3 N = normalize(vec3(-w.tilt.x, 1.0, -w.tilt.y));
          float fresnel = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 3.0);
          if (cascade) {
            // 두꺼운 주름 사이로 안쪽의 청록빛이 보이고, 물줄기가 갈라지는 곳에 기포가 생긴다.
            float down = vFlow.z - 2.0;
            float side = vFlow.y + w.swell * 0.068;
            float curl = 0.5 + 0.5 * cos(side * 10.0 + sin(vFlow.x * 0.58) * 0.49);
            float rim = smoothstep(0.78, 1.0, abs(side));
            float threads = smoothstep(0.10, 0.74, w.fleck + w.swell * 0.54);
            float plunge = smoothstep(0.46, 1.0, down + w.swell * 0.15);
            float air = 0.05 + threads * 0.63 + curl * 0.12 + plunge * 0.21 + rim * 0.18;
            col = mix(mix(deep, shallow, 0.24 + curl * 0.66), foam, min(0.96, air));
            alpha = vFlow.w * (0.86 + 0.12 * threads) * (1.0 - rim * (0.64 - 0.31 * threads));
          } else {
            float openWater = 1.0 - smoothstep(0.48, 1.02, shore);
            float spec = pow(max(0.0, dot(N, normalize(normalize(uSunDir) + V))), 78.0);
            float crest = smoothstep(0.28, 0.70, w.swell) * smoothstep(0.12, 0.67, w.fleck);
            col *= 1.0 + w.swell * 0.095;
            col = mix(col, sky, fresnel * mix(0.20, 0.42, openWater));
            col = mix(col, foam, (spec * 0.63 + crest * 0.12) * openWater);
            float tumble = smoothstep(0.03, 0.89, vFlow.z + w.swell * 0.22);
            float wash = waterWash(shore, w);
            if (tumble > 0.01) {
              // 여울의 가는 기포는 물살과 나란히 길게 흩어진다.
              vec2 run = vec2((current.x - t * 1.56) * 0.74, current.y * 7.8 + w.swell * 0.65);
              float foamLine = vnoise(run);
              float bubbles = smoothstep(0.41, 0.91, foamLine + w.fleck * 0.19);
              wash += tumble * (0.08 + bubbles * 0.57);
            }
            col = mix(col, foam, min(0.92, wash));
            alpha = smoothstep(0.0, 0.19, vFlow.w) * mix(0.61, 0.82, openWater);
            alpha *= 1.0 - smoothstep(-247.0, -241.0, vWorld.x);
          }
          if (ice > 0.0) {
            // 눈이 내리면 흐름과 물보라가 멎고 푸른 얼음 위를 서리와 흰 금이 덮는다.
            float vein = 1.0 - smoothstep(0.0, 0.055, abs(vnoise(p * 0.55) - 0.5));
            float powder = smoothstep(0.45, 0.75, vnoise(p * 0.23 + 4.0));
            float frost = powder * 0.61 + vein * 0.58 + shelf * 0.27 + fresnel * 0.19 + min(1.0, vFlow.z) * (0.5 + w.swell * 0.5) * 0.55;
            vec3 frozen = mix(vec3(0.12, 0.53, 0.83), vec3(0.85, 0.97, 1.0), min(1.0, frost));
            col = mix(col, frozen * mix(vec3(1.0), vec3(0.20, 0.31, 0.50), night), ice);
            alpha = mix(alpha, min(0.96, alpha * 1.22), ice);
          }
        }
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
