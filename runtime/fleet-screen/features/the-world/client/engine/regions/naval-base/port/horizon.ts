import {
  BufferGeometry, Float32BufferAttribute, Group, LOD, Matrix4, Mesh, MeshStandardMaterial,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { NAVAL_BASE_LAYOUT } from "../layout.js";

// 양자화한 GLB의 정점에 월드 행렬을 바로 쓰면 정수 범위를 넘는다.
// 원경에 필요한 속성만 실수로 복사하고, 남쪽 방파제의 반전도 여기서 처리한다.
function transform(mesh: Mesh, matrix: Matrix4, lamp: boolean): BufferGeometry {
  const geometry = new BufferGeometry();
  const source = mesh.geometry;
  for (const key of lamp ? ["position", "normal", "uv"] : ["position", "normal", "color"]) {
    const attribute = source.getAttribute(key);
    const size = key === "uv" ? 2 : 3;
    const values = new Float32Array(attribute.count * size);
    for (let i = 0; i < attribute.count; i++) {
      values[i * size] = attribute.getX(i);
      values[i * size + 1] = attribute.getY(i);
      if (size === 3) values[i * size + 2] = attribute.getZ(i);
    }
    geometry.setAttribute(key, new Float32BufferAttribute(values, size));
  }
  if (lamp) {
    const rgb = (mesh.material as MeshStandardMaterial).emissive;
    const values = new Float32Array(source.getAttribute("position").count * 3);
    for (let i = 0; i < values.length; i += 3) rgb.toArray(values, i);
    geometry.setAttribute("color", new Float32BufferAttribute(values, 3));
  }
  const index = source.getIndex()!.clone();
  if (matrix.determinant() < 0) {
    for (let i = 0; i < index.count; i += 3) {
      const first = index.getX(i);
      index.setX(i, index.getX(i + 2));
      index.setX(i + 2, first);
    }
  }
  geometry.setIndex(index);
  return geometry.applyMatrix4(matrix);
}

// 두 종류의 등은 같은 유리와 야간 계수를 쓴다. 정점색은 발광에만 적용한다.
function lightMaterial(source: MeshStandardMaterial, night: { value: number }): MeshStandardMaterial {
  const material = source.clone();
  material.vertexColors = true;
  material.onBeforeCompile = shader => {
    shader.uniforms["uPortNight"] = night;
    shader.fragmentShader = "uniform float uPortNight;\n" + shader.fragmentShader
      .replace("#include <color_fragment>", "")
      .replace("#include <emissivemap_fragment>", `
        float dayLight = vColor.b > vColor.r ? 0.27 : 0.075;
        totalEmissiveRadiance = vColor.rgb * (dayLight + 2.15 * uPortNight);
      `);
  };
  material.customProgramCacheKey = () => "naval-port-lights";
  return material;
}

/** 모든 시설이 각자의 원경 범위에 들어온 뒤에만 합친 실루엣으로 교체한다. */
export function batchHorizon(detail: Group, night: { value: number }): void {
  const parent = detail.parent;
  if (!parent) return;
  const pivot = (NAVAL_BASE_LAYOUT.shipyard.x + NAVAL_BASE_LAYOUT.breakwaters[0].x) / 2;
  const body: BufferGeometry[] = [];
  const lights: BufferGeometry[] = [];
  let surface: MeshStandardMaterial | undefined;
  let glass: MeshStandardMaterial | undefined;
  let reach = 0;
  detail.updateWorldMatrix(true, true);
  const inverse = detail.matrixWorld.clone().invert();
  for (const lod of detail.children) {
    if (!(lod instanceof LOD)) continue;
    const far = lod.levels[1]!;
    const { x, y, z } = lod.position;
    reach = Math.max(reach, Math.hypot(x - pivot, y, z) + far.distance);
    far.object.traverse(mesh => {
      if (!(mesh instanceof Mesh) || !(mesh.material instanceof MeshStandardMaterial)) return;
      const lamp = mesh.material.name === "glass";
      if (lamp) glass = mesh.material;
      else surface = mesh.material;
      const matrix = new Matrix4().multiplyMatrices(inverse, mesh.matrixWorld);
      (lamp ? lights : body).push(transform(mesh, matrix, lamp));
    });
  }
  if (!surface || !glass) return;
  const horizon = new Group();
  horizon.name = "port-horizon";
  const hull = new Mesh(mergeGeometries(body), surface);
  const windows = new Mesh(mergeGeometries(lights), lightMaterial(glass, night));
  hull.castShadow = windows.castShadow = false;
  hull.receiveShadow = windows.receiveShadow = false;
  horizon.add(hull, windows);
  const port = new LOD();
  port.name = "port";
  port.position.x = pivot;
  detail.position.x = horizon.position.x = -pivot;
  port.addLevel(detail, 0);
  port.addLevel(horizon, reach + 12, 0.02);
  parent.add(port);
}
