import {
  type BufferGeometry, Group, InstancedMesh, Matrix4, Mesh, type MeshStandardMaterial,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { mountLandmarkModel } from "../landmark-model.js";
import { acquireNavalMaterials, type NavalSurface } from "../naval-base/materials.js";
import type { RegionStageContext } from "../region-contract.js";

/** landmarks/maple.glb에서 `<부품>_<재질>` 메시로 묶인 근경 부품. */
export type StoneworkPart =
  | "Site" | "Dome" | "Lamp"
  | "Step0" | "Step1" | "Step2" | "Curb0" | "Curb1" | "Newel";

export interface Stonework {
  /** 부품을 자리마다 한 번씩 그린다. 자리가 없으면 원점에 하나 둔다. */
  mount(part: StoneworkPart, places?: readonly Matrix4[]): Group;
  /** 한 번씩만 쓰는 여러 부품을 재질별 메시 하나로 합친다. */
  mountMerged(name: string, pieces: readonly (readonly [StoneworkPart, Matrix4])[]): Group;
  release(): void;
}

type Finish = (name: string) => MeshStandardMaterial;

/** 정점 색의 rgb는 구운 그늘, 알파의 빈 만큼은 밤에 등불이 닿는 정도다. */
function createFinish(ctx: RegionStageContext, surfaces: Readonly<Record<NavalSurface, MeshStandardMaterial>>): Finish {
  const made = new Map<string, MeshStandardMaterial>();
  const { roof, window: pane, lanternGlass } = ctx.materials;

  function lit(source: MeshStandardMaterial): MeshStandardMaterial {
    const mat = source.clone();
    mat.userData = {};
    mat.vertexColors = true;
    mat.customProgramCacheKey = () => "maple-lit-glass";
    mat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <emissivemap_fragment>",
        "#include <emissivemap_fragment>\ntotalEmissiveRadiance *= vColor.rgb;",
      );
    };
    // 창과 등의 밤 밝기는 월드가 공용 재질에서 조절한다.
    mat.onBeforeRender = () => { mat.emissiveIntensity = source.emissiveIntensity; };
    return mat;
  }

  function solid(name: NavalSurface): MeshStandardMaterial {
    const mat = surfaces[name].clone();
    mat.vertexColors = true;
    mat.customProgramCacheKey = () => "maple-stonework";
    mat.onBeforeCompile = (shader, renderer) => {
      roof.onBeforeCompile(shader, renderer);
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
         float lampReach = 1.0 - vColor.a;
         totalEmissiveRadiance += diffuseColor.rgb * mix(0.1, 0.05, uNight);
         totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.56, 0.22) * lampReach * uNight * 1.7;`,
      );
    };
    return mat;
  }

  return (name) => {
    let mat = made.get(name);
    if (!mat) {
      mat = name === "window" ? lit(pane) : name === "lantern" ? lit(lanternGlass) : solid(name as NavalSurface);
      mat.name = `maple-${name}`;
      made.set(name, mat);
    }
    return mat;
  };
}

/** `Site_limestone`에서 부품과 재질을 나눈다. */
function partsOf(model: Group, part: StoneworkPart): [string, BufferGeometry][] {
  const found: [string, BufferGeometry][] = [];
  for (const child of model.children) {
    if (child instanceof Mesh && child.name.startsWith(`${part}_`)) {
      found.push([child.name.slice(part.length + 1), child.geometry as BufferGeometry]);
    }
  }
  if (!found.length) console.warn(`[the-world] Missing maple part: ${part}`);
  return found;
}

/** 근경 단계가 만들 때 얻고, 단계를 버릴 때 `release`로 공용 텍스처의 사용권을 반납한다. */
export function acquireStonework(ctx: RegionStageContext): Stonework {
  const naval = acquireNavalMaterials();
  const finish = createFinish(ctx, naval.materials);

  function add(root: Group, name: string, mesh: Mesh): void {
    mesh.name = name;
    // 유리 너머에는 그릴 것이 없으니 그림자는 석재와 금속만 드리운다.
    mesh.castShadow = !name.endsWith("window") && !name.endsWith("lantern");
    mesh.receiveShadow = true;
    root.add(mesh);
  }

  return {
    mount(part, places) {
      const root = new Group();
      root.name = part;
      mountLandmarkModel(ctx, root, (model) => {
        for (const [material, geometry] of partsOf(model, part)) {
          let mesh: Mesh;
          if (places) {
            const batch = new InstancedMesh(geometry, finish(material), places.length);
            places.forEach((matrix, i) => batch.setMatrixAt(i, matrix));
            batch.computeBoundingSphere();
            mesh = batch;
          } else {
            mesh = new Mesh(geometry, finish(material));
          }
          add(root, `maple-${part}-${material}`, mesh);
        }
      });
      return root;
    },
    mountMerged(name, pieces) {
      const root = new Group();
      root.name = name;
      mountLandmarkModel(ctx, root, (model) => {
        const batches = new Map<string, BufferGeometry[]>();
        for (const [part, matrix] of pieces) {
          for (const [material, geometry] of partsOf(model, part)) {
            const batch = batches.get(material) ?? [];
            batches.set(material, batch);
            batch.push(geometry.clone().applyMatrix4(matrix));
          }
        }
        for (const [material, batch] of batches) {
          const merged = mergeGeometries(batch);
          for (const geometry of batch) geometry.dispose();
          if (merged) add(root, `maple-${name}-${material}`, new Mesh(merged, finish(material)));
        }
      });
      return root;
    },
    release: naval.release,
  };
}
