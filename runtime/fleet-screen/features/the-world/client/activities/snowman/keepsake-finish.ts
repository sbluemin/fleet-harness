import { BackSide, Color, DoubleSide, Mesh, MeshStandardMaterial, type BufferGeometry, type ColorRepresentation, type Object3D } from "three";

import { disposeObjectTree } from "../../engine/instanced-buckets.js";
import { loadNavalModel } from "../../engine/regions/naval-base/load-model.js";

/**
 * 눈·바닷가 놀이 소품(눈사람·돌탑·조개와 간식·물수제비·소리 병)이 함께 쓰는 재질과 불러오기.
 *
 * 모델은 텍스처 없이 정점에 마감을 담는다.
 * - 색 rgb: 그늘까지 구운 칠, 색 a: 고른 색(`dye`)을 받는 비율
 * - UV.x: 결 종류(1 눈, 2 뜨개, 3 나무, 4 돌, 5 모직) + 거칠기, UV.y: 1 금속, 2 스스로 빛남
 */
export interface KeepsakeFinish extends MeshStandardMaterial {
  readonly dye: Color;
}

export function createKeepsakeFinish(night: { value: number }, dye: ColorRepresentation = 0xffffff, lamp = 0): KeepsakeFinish {
  const tint = new Color(dye);
  const mat = new MeshStandardMaterial({ vertexColors: true, roughness: 0.8, side: DoubleSide, shadowSide: BackSide });
  mat.customProgramCacheKey = () => "keepsake-finish-v1";
  mat.onBeforeCompile = (shader) => {
    shader.uniforms["uDye"] = { value: tint };
    shader.uniforms["uNight"] = night;
    shader.uniforms["uLamp"] = { value: lamp };
    shader.vertexShader = `uniform vec3 uDye;
      varying vec3 vKeep;
      varying vec3 vKeepAt;
      ${shader.vertexShader
        .replace("#include <color_vertex>", /* glsl */ `
          vec3 dye = uDye;
          #ifdef USE_INSTANCING_COLOR
            dye *= instanceColor.rgb;
          #endif
          vColor = vec4(color.rgb * mix(vec3(1.), dye, color.a), 1.);
          vKeep = vec3(floor(uv.x + .001), fract(uv.x + .001), uv.y);
          vKeepAt = position;
          #ifdef USE_INSTANCING
            vKeepAt = position * vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz)) + instanceMatrix[3].xyz;
          #endif
        `)}`;
    shader.fragmentShader = `uniform float uNight;
      uniform float uLamp;
      varying vec3 vKeep;
      varying vec3 vKeepAt;
      vec3 keepGrain;
      float keepHash(vec3 p) { p = fract(p * .3183099 + .1) * 17.; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
      float keepCloud(vec3 p) {
        vec3 i = floor(p), f = fract(p);
        f = f * f * (3. - 2. * f);
        return mix(mix(mix(keepHash(i), keepHash(i + vec3(1,0,0)), f.x), mix(keepHash(i + vec3(0,1,0)), keepHash(i + vec3(1,1,0)), f.x), f.y),
          mix(mix(keepHash(i + vec3(0,0,1)), keepHash(i + vec3(1,0,1)), f.x), mix(keepHash(i + vec3(0,1,1)), keepHash(i + vec3(1,1,1)), f.x), f.y), f.z);
      }
      // x 높이, y 칠에 섞는 정도, z 돋을 정도. 화소보다 잘아지기 전에 사라진다.
      vec3 keepPattern(float kind, vec3 p, float px) {
        float h = .5, amount = 0., relief = 0., rate = 1.;
        if (kind < .5) return vec3(.5, 0., 0.);
        if (kind < 1.5) { rate = 60.; amount = .07; relief = .006; h = .6 * keepCloud(p * 19.) + .4 * keepCloud(p * 60.); }
        else if (kind < 2.5) {
          rate = 30.; amount = .5; relief = .009;
          vec3 n = abs(normalize(cross(dFdx(p), dFdy(p)) + 1e-9));
          vec2 q = (n.y > max(n.x, n.z) ? p.xz : n.x > n.z ? p.zy : p.xy) * vec2(rate, rate * 1.15);
          float side = abs(fract(q.x) - .5) * 2., row = abs(fract(q.y + side * .75) - .5) * 2.;
          h = (1. - row * row) * (.45 + .55 * sin(3.14159 * min(side * 1.15, 1.)));
        }
        else if (kind < 3.5) { rate = 52.; amount = .55; relief = .004; h = .5 * keepCloud(p * vec3(52., 9., 52.)) + .5 * keepCloud(p * vec3(20., 14., 20.)); }
        else if (kind < 4.5) { rate = 48.; amount = .42; relief = .007; h = .6 * keepCloud(p * 15.) + .4 * keepCloud(p * 48.); }
        else { rate = 85.; amount = .22; relief = .0016; h = keepCloud(p * 85.); }
        return vec3(h, vec2(amount, relief) * (1. - smoothstep(.3, .85, px * rate)));
      }
      ${shader.fragmentShader
        .replace("#include <color_fragment>", /* glsl */ `
          #include <color_fragment>
          float keepPx = max(length(dFdx(vKeepAt)), length(dFdy(vKeepAt)));
          keepGrain = keepPattern(vKeep.x, vKeepAt, keepPx);
          diffuseColor.rgb *= 1. + keepGrain.y * (keepGrain.x - .5);
        `)
        .replace("#include <roughnessmap_fragment>", "float roughnessFactor = clamp(vKeep.y, .06, 1.);")
        .replace("#include <metalnessmap_fragment>", "float metalnessFactor = vKeep.z > .5 && vKeep.z < 1.5 ? .45 : 0.;")
        .replace("#include <normal_fragment_maps>", /* glsl */ `
          #include <normal_fragment_maps>
          if (keepGrain.z > 0.) {
            vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition);
            float height = keepGrain.x * keepGrain.z;
            vec2 dh = clamp(vec2(dFdx(height), dFdy(height)), -.7 * vec2(length(sx), length(sy)), .7 * vec2(length(sx), length(sy)));
            vec3 r1 = cross(sy, normal), r2 = cross(normal, sx);
            float det = dot(sx, r1) * faceDirection;
            vec3 bent = abs(det) * normal - sign(det) * (dh.x * r1 + dh.y * r2);
            // 비스듬히 스친 화소에서 길이가 0이 되면 밤의 번짐 효과가 화면 전체로 퍼뜨린다.
            float size = dot(bent, bent);
            if (size > 1e-20) normal = bent * inversesqrt(size);
          }
        `)
        .replace("#include <emissivemap_fragment>", /* glsl */ `
          #include <emissivemap_fragment>
          vec3 keepEye = normalize(vViewPosition);
          float keepRim = pow(1. - clamp(dot(normal, keepEye), 0., 1.), 3.);
          totalEmissiveRadiance += diffuseColor.rgb * mix(vec3(.085, .09, .10), vec3(.05, .055, .075), uNight);
          totalEmissiveRadiance += diffuseColor.rgb * uLamp * (.12 + .75 * uNight);
          if (vKeep.z > 1.5) totalEmissiveRadiance += diffuseColor.rgb * mix(.45, 1.1, uNight);
          else if (vKeep.x < .5) {
            // 매끈한 면은 하늘을 살짝 비춘다.
            totalEmissiveRadiance += (1. - vKeep.y) * mix(vec3(.30, .36, .42), vec3(.05, .07, .13), uNight) * (keepRim * .7 + vKeep.z * diffuseColor.rgb * .8);
          } else if (vKeep.x < 1.5) {
            vec3 cell = floor(vKeepAt * 95.);
            float glint = step(.988, keepHash(cell)) * smoothstep(.8, 1., sin(dot(keepEye * 34. + cell, vec3(1.7, 2.3, 1.1))));
            totalEmissiveRadiance += vec3(.75, .88, 1.) * (glint * (1. - smoothstep(.3, .9, keepPx * 95.)) * (1. - .6 * uNight) + keepRim * .07 * (1. - uNight));
          }
        `)}`;
  };
  return Object.assign(mat, { dye: tint });
}

export type KeepsakeModels = ReadonlyMap<string, BufferGeometry>;

/**
 * 가까이 갔을 때만 모델을 받는다. 반환된 `request`는 매 프레임 불러도 한 번만 요청한다.
 * 받은 모양은 `dispose`가 해제한다.
 */
export function createKeepsakeModels(url: URL, label: string, onReady: (models: KeepsakeModels) => void) {
  const models = new Map<string, BufferGeometry>();
  let requested = false;
  let disposed = false;
  return {
    request(): void {
      if (requested || disposed) return;
      requested = true;
      void loadNavalModel(url).then(({ scene }) => {
        if (disposed) return disposeObjectTree(scene);
        scene.traverse((node: Object3D) => {
          if (!(node instanceof Mesh)) return;
          models.set(node.name, node.geometry as BufferGeometry);
          for (const mat of Array.isArray(node.material) ? node.material : [node.material]) mat.dispose();
        });
        onReady(models);
      }).catch((error: unknown) => {
        if (!disposed) console.warn(`[the-world] Failed to load ${label}`, error);
      });
    },
    dispose(): void {
      disposed = true;
      for (const geometry of models.values()) geometry.dispose();
      models.clear();
    },
  };
}
