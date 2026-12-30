import { Group, Mesh, MeshStandardMaterial, SRGBColorSpace, TextureLoader } from "three";
import { indexAlpineSurface } from "./alpine-ground-pick.js";
import { disposeObjectTree } from "../../instanced-buckets.js";
import { loadNavalModel } from "../naval-base/load-model.js";
import { ALPINE_TILE_METRES, createAlpineSurfaceMaterial } from "./alpine-surfaces.js";
import { worldAsset } from "../../../world-assets.js";

/** 길가 바위 위로 부풀린 눈 처마는 정점 색의 빨강이 0.94다. */
function createLedgeMaterial() {
  const rock = createAlpineSurfaceMaterial("rock");
  const snow = createAlpineSurfaceMaterial("snow", false);
  rock.addEventListener("dispose", () => snow.dispose());
  rock.customProgramCacheKey = () => "alpine-ledges";
  rock.onBeforeCompile = shader => {
    shader.uniforms["uSnow"] = { value: snow.map };
    shader.uniforms["uSnowRepeat"] = { value: ALPINE_TILE_METRES.rock / ALPINE_TILE_METRES.snow };
    shader.fragmentShader = `uniform sampler2D uSnow;\nuniform float uSnowRepeat;\n` + shader.fragmentShader
      .replace("#include <color_fragment>", /* glsl */ `
        #include <color_fragment>
        float cover = smoothstep(0.68, 0.74, vColor.r + (sampledDiffuseColor.r - 0.88) * 0.09);
        vec3 powder = texture2D(uSnow, vMapUv * uSnowRepeat).rgb;
        // 처마 밑은 반사광이 푸르고 윗면은 햇빛을 받는다.
        float up = inverseTransformDirection(normalize(vNormal), viewMatrix).y;
        vec3 frost = powder * mix(vec3(0.59, 0.74, 0.94), vec3(1.01, 1.06, 1.12), smoothstep(-0.5, 0.65, up));
        diffuseColor.rgb = mix(diffuseColor.rgb, frost, cover);
      `)
      .replace("#include <normal_fragment_maps>", /* glsl */ `
        vec3 snowNormal = normal;
        #include <normal_fragment_maps>
        normal = normalize(mix(normal, snowNormal, cover));
      `);
  };
  return rock;
}

/** 산 전체에 구운 큰 지층 위로, 급한 사면에는 길가와 같은 크기의 붓결을 옆에서 투영한다. */
function createRidgeMaterial(ledges: MeshStandardMaterial | null) {
  const ridge = new MeshStandardMaterial({ vertexColors: !ledges, roughness: 0.9 });
  if (!ledges) return ridge;
  ridge.customProgramCacheKey = () => "alpine-ridge";
  ridge.onBeforeCompile = shader => {
    shader.uniforms["uRock"] = { value: ledges.map };
    shader.uniforms["uRockSize"] = { value: ALPINE_TILE_METRES.rock };
    shader.vertexShader = `varying vec2 vCliffUv; uniform float uRockSize;\n` + shader.vertexShader.replace(
      "#include <begin_vertex>",
      `#include <begin_vertex>
       vCliffUv = vec2(dot(position.xz, vec2(0.72, 0.69)), -position.y) / uRockSize;`,
    );
    shader.fragmentShader = `varying vec2 vCliffUv; uniform sampler2D uRock;\n` + shader.fragmentShader
      .replace("#include <map_fragment>", /* glsl */ `
        #include <map_fragment>
        vec3 grain = texture2D(uRock, vCliffUv).rgb;
        float bare = 1.0 - smoothstep(0.54, 0.8, sampledDiffuseColor.b);
        diffuseColor.rgb *= mix(vec3(1.0), grain * 1.15, bare);
      `);
  };
  return ridge;
}

/**
 * 산길·물가를 비운 채 Blender에서 조각한 암벽. 원경은 같은 표면의 정점 색만 쓴다.
 * 산 전체에는 한 번 펴서 구운 지층·눈·그늘과 법선을, 길가의 턱과 돌에는 공용 결을 입힌다.
 */
export function addMountain(root: Group, near: boolean) {
  const group = new Group();
  const surfaces: ReturnType<typeof indexAlpineSurface>[] = [];
  root.add(group);
  const url = near
    ? worldAsset("regions/alpine/mountain.glb.gz")
    : worldAsset("regions/alpine/horizon.glb.gz");
  const loader = new TextureLoader();
  const ledges = near ? createLedgeMaterial() : null;
  const ridge = createRidgeMaterial(ledges);
  let disposed = false;

  async function mount() {
    const [model, color, normal] = await Promise.allSettled([
      loadNavalModel(url),
      near ? loader.loadAsync(worldAsset("regions/alpine/beds.webp")) : null,
      near ? loader.loadAsync(worldAsset("regions/alpine/relief.webp")) : null,
    ]);
    if (disposed || model.status === "rejected" || color.status === "rejected" || normal.status === "rejected") {
      if (model.status === "fulfilled") disposeObjectTree(model.value.scene);
      if (color.status === "fulfilled") color.value?.dispose();
      if (normal.status === "fulfilled") normal.value?.dispose();
      if (!disposed) console.warn("[the-world] Failed to load alpine mountain");
      return;
    }
    if (color.value && normal.value) {
      color.value.flipY = normal.value.flipY = false;
      color.value.colorSpace = SRGBColorSpace;
      ridge.map = color.value;
      ridge.normalMap = normal.value;
      ridge.normalScale.set(0.85, -0.85);
    }
    const scene = model.value.scene;
    scene.traverse(mesh => {
      if (!(mesh instanceof Mesh)) return;
      mesh.geometry.computeVertexNormals();
      mesh.material.dispose();
      mesh.material = ledges && mesh.name === "Ledges" ? ledges : ridge;
      mesh.receiveShadow = true;
      surfaces.push(indexAlpineSurface(mesh));
      // 큰 그림자는 산 본체만 드리운다. 길가의 작은 눈턱 밑 그늘은 정점에 구웠다.
      mesh.castShadow = near && mesh.material === ridge;
    });
    group.add(scene);
  }
  void mount();

  return {
    group,
    surfaces,
    dispose() {
      disposed = true;
      ridge.map?.dispose();
      ridge.normalMap?.dispose();
      // 붙인 메시는 지역 틀이 해제한다. 로딩 도중에 사라지면 재질도 직접 해제한다.
      if (!group.children.length) {
        ridge.dispose();
        ledges?.dispose();
      }
    },
  };
}
