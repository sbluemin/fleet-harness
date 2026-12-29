import {
  Color, DoubleSide, InstancedMesh, Mesh, MeshStandardMaterial, RepeatWrapping, TextureLoader, type Group, type Matrix4,
} from "three";
import { mountLandmarkModel } from "../landmark-model.js";
import type { RegionStageContext } from "../region-contract.js";
import { worldAsset } from "../../../world-assets.js";

export interface SpringsFinishUniforms {
  readonly uTime?: { value: number };
  readonly uNight: { value: number };
  readonly uSnow?: { value: number };
}

/**
 * 온천 모델이 함께 쓰는 재질. 색과 음영은 정점색에 있고, 정점 알파는 인스턴스 색을 받는 비율이다.
 * UV.x에 더한 32의 배수가 마감을 가른다: 1 목재, 2 바위, 3 섬유, 4 갓 주름, 5 갓 점, 6 잎.
 */
export function createSpringsFinish(uniforms: SpringsFinishUniforms, leaf = false): MeshStandardMaterial {
  const grain = new TextureLoader().load(worldAsset("regions/springs/grain.webp"));
  grain.wrapS = grain.wrapT = RepeatWrapping;
  grain.flipY = false;
  grain.anisotropy = 4;
  const mat = new MeshStandardMaterial({ vertexColors: true, roughness: 0.8 });
  if (leaf) mat.side = DoubleSide;
  mat.addEventListener("dispose", () => grain.dispose());
  mat.customProgramCacheKey = () => "springs-finish-v1";
  mat.onBeforeCompile = shader => {
    shader.uniforms["uGrain"] = { value: grain };
    shader.uniforms["uNight"] = uniforms.uNight;
    shader.uniforms["uSnow"] = uniforms.uSnow ?? { value: 0 };
    shader.uniforms["uTime"] = uniforms.uTime ?? { value: 0 };
    shader.vertexShader = `uniform float uTime;
      varying vec2 vGrain;
      varying vec4 vHue;
      ${shader.vertexShader
        .replace("#include <color_vertex>", /* glsl */ `
          vHue = vec4(1., 1., 1., color.a);
          #ifdef USE_INSTANCING_COLOR
            vHue.rgb = instanceColor.rgb;
          #endif
          vColor = vec4(color.rgb * mix(vec3(1.), vHue.rgb, color.a), 1.);
          vGrain = uv;
        `)
        .replace("#include <begin_vertex>", /* glsl */ `
          #include <begin_vertex>
          #ifdef USE_INSTANCING
            if (uv.x > 176.) {
              float gust = dot(instanceMatrix[3].xz, vec2(.31, .23)) + uTime * 1.35;
              transformed.xz += vec2(sin(gust), .7 * cos(gust * .83)) * .05 * position.y * position.y;
            }
          #endif
        `)}`;
    shader.fragmentShader = `uniform sampler2D uGrain;
      uniform float uNight;
      uniform float uSnow;
      varying vec2 vGrain;
      varying vec4 vHue;
      float springsZone;
      float springsGrain(vec2 at) {
        vec3 g = texture2D(uGrain, at).rgb;
        return springsZone < 1.5 ? g.r - .37 : springsZone < 2.5 ? g.g - .45 : g.b - .5;
      }
      ${shader.fragmentShader
        .replace("#include <color_fragment>", /* glsl */ `
          #include <color_fragment>
          springsZone = floor((vGrain.x + 16.) / 32.);
          vec2 grainDx = dFdx(vGrain), grainDy = dFdy(vGrain);
          float grain = 0.;
          if (springsZone > .5 && springsZone < 3.5) {
            grain = springsGrain(vGrain);
            diffuseColor.rgb *= 1. + grain * (vHue.a > .5 ? .22 : springsZone < 1.5 ? .85 : .75);
          }
        `)
        .replace("#include <normal_fragment_maps>", /* glsl */ `
          #include <normal_fragment_maps>
          if (springsZone > .5 && springsZone < 3.5) {
            vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition);
            float relief = springsZone < 1.5 ? .022 : springsZone < 2.5 ? .075 : vHue.a > .5 ? .03 : .07;
            vec2 dh = relief * vec2(springsGrain(vGrain + grainDx) - grain, springsGrain(vGrain + grainDy) - grain);
            vec3 r1 = cross(sy, normal), r2 = cross(normal, sx);
            float det = dot(sx, r1) * faceDirection;
            vec3 bent = abs(det) * normal - sign(det) * (dh.x * r1 + dh.y * r2);
            // 비스듬히 스친 화소에서 길이가 0이 되면 밤의 번짐 효과가 화면 전체로 퍼뜨린다.
            float size = dot(bent, bent);
            if (size > 1e-20) normal = bent * inversesqrt(size);
          }
          float up = (vec4(normal, 0.) * viewMatrix).y;
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.86, .92, 1.), smoothstep(.34, .8, up + grain * .3) * uSnow * .9);
        `)
        .replace("#include <emissivemap_fragment>", /* glsl */ `
          #include <emissivemap_fragment>
          float gill = step(3.5, springsZone) * step(springsZone, 4.5);
          float pearl = step(4.5, springsZone) * step(springsZone, 5.5);
          float leafy = step(5.5, springsZone);
          totalEmissiveRadiance += diffuseColor.rgb * mix(vec3(.15, .13, .11), vec3(.05, .048, .055), uNight) * (1. + leafy * .5);
          totalEmissiveRadiance += uNight * (
            gill * diffuseColor.rgb * mix(vHue.rgb, vec3(1., .66, .33), .5) * .62
            + vHue.a * diffuseColor.rgb * .17
            + pearl * vec3(.40, .28, .13)
          );
        `)}`;
  };
  return mat;
}

const finishes = new WeakMap<RegionStageContext, { solid: MeshStandardMaterial; leaf: MeshStandardMaterial }>();

export type SpringsModel = "Bath" | "Fern" | "Hosta" | "Sedge" | "Moss" | "Pebble" | "Rock0" | "Rock1" | "Rock2" | "Rock3"
  | "Post" | "Rail" | "Lantern" | "Spout" | `${"Dome" | "Parasol" | "Bell"}${0 | 1 | 2}`;

const tint = new Color();
const LEAVES = new Set<SpringsModel>(["Fern", "Hosta", "Sedge"]);

export interface SpringsPlacement {
  readonly matrix: Matrix4;
  readonly color?: number | undefined;
}

/** 모델이 도착하면 자리마다 한 번에 그리는 인스턴스로 `root`에 붙인다. */
export function mountSpringsModels(
  ctx: RegionStageContext, root: Group, models: ReadonlyMap<SpringsModel, readonly SpringsPlacement[]>, shadow: boolean,
): Group {
  mountLandmarkModel(ctx, root, source => {
    let finish = finishes.get(ctx);
    if (!finish) finishes.set(ctx, finish = { solid: createSpringsFinish(ctx.uniforms), leaf: createSpringsFinish(ctx.uniforms, true) });
    for (const [name, sites] of models) {
      if (!sites.length) continue;
      const part = source.getObjectByName(name);
      if (!(part instanceof Mesh)) {
        console.warn(`[the-world] Missing hot spring mesh: ${name}`);
        continue;
      }
      const leaf = LEAVES.has(name);
      const mesh = new InstancedMesh(part.geometry, leaf ? finish.leaf : finish.solid, sites.length);
      mesh.name = `springs-${name}`;
      sites.forEach(({ matrix, color }, i) => {
        mesh.setMatrixAt(i, matrix);
        mesh.setColorAt(i, tint.setHex(color ?? 0xffffff));
      });
      mesh.computeBoundingSphere();
      mesh.castShadow = shadow && !leaf && name !== "Moss" && name !== "Pebble";
      mesh.receiveShadow = true;
      root.add(mesh);
    }
  });
  return root;
}
