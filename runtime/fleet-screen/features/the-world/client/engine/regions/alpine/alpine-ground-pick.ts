import { Box3, DoubleSide, Matrix4, Ray, Vector3, type Intersection, type Mesh, type Raycaster } from "three";

/** 정적인 암벽·눈·빙하는 로드할 때 한 번 나눈다. 커서가 움직일 때는 광선이 지난 묶음만 검사한다. */
export function indexAlpineSurface(mesh: Mesh) {
  const { index } = mesh.geometry;
  const pos = mesh.geometry.getAttribute("position");
  const count = index?.count ?? pos.count;
  const groups = new Map<number, { bounds: Box3; faces: number[] }>();
  const a = new Vector3();
  const b = new Vector3();
  const c = new Vector3();
  function readTriangle(i: number) {
    a.fromBufferAttribute(pos, index ? index.getX(i) : i);
    b.fromBufferAttribute(pos, index ? index.getX(i + 1) : i + 1);
    c.fromBufferAttribute(pos, index ? index.getX(i + 2) : i + 2);
  }
  for (let i = 0; i < count; i += 3) {
    readTriangle(i);
    // 첫 꼭짓점으로 8m 구획을 고르되 경계에 걸친 삼각형 전체를 상자 안에 넣는다.
    const key = Math.floor(a.x / 8) * 65536 + Math.floor(a.y / 8) * 256 + Math.floor(a.z / 8);
    let group = groups.get(key);
    if (!group) groups.set(key, group = { bounds: new Box3(), faces: [] });
    group.bounds.expandByPoint(a).expandByPoint(b).expandByPoint(c);
    group.faces.push(i);
  }

  const inverse = new Matrix4();
  const ray = new Ray();
  const point = new Vector3();
  const closest = new Vector3();
  const cull = !Array.isArray(mesh.material) && mesh.material.side !== DoubleSide;
  return (raycaster: Raycaster, hits: Intersection[]) => {
    if (!mesh.visible) return;
    ray.copy(raycaster.ray).applyMatrix4(inverse.copy(mesh.matrixWorld).invert());
    let distance = Infinity;
    for (const { bounds, faces } of groups.values()) {
      if (!ray.intersectsBox(bounds)) continue;
      for (const i of faces) {
        readTriangle(i);
        if (!ray.intersectTriangle(a, b, c, cull, point)) continue;
        point.applyMatrix4(mesh.matrixWorld);
        const d = raycaster.ray.origin.distanceTo(point);
        if (d < raycaster.near || d > raycaster.far || d >= distance) continue;
        distance = d;
        closest.copy(point);
      }
    }
    if (distance < Infinity) hits.push({ distance, point: closest.clone(), object: mesh });
  };
}
