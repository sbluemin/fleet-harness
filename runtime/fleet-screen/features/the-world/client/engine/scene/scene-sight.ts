/** 한 번 그릴 때의 시야. 물체가 화면이나 그림자 지도에 드는지, 알아볼 만큼 큰지를 여기서 정한다. */

import {
  type Camera,
  DirectionalLight,
  Frustum,
  type Material,
  Matrix4,
  PerspectiveCamera,
  type Scene,
  Vector3,
  type WebGLRenderer,
} from "three";

/**
 * 감싸는 구의 지름이 이 화소 수보다 작아지면 그리지 않는다. 경계에서 깜빡이지 않도록 다시 켤 때는 조금 더 커야 한다.
 * 3화소만 되어도 창가의 꽃과 문고리가 사라지는 것이 보이므로, 한 점보다 작아지는 크기로 둔다.
 */
const HIDE_BELOW_PIXELS = 1.25;
const SHOW_FROM_PIXELS = 1.5;

export interface Sight {
  readonly view: Frustum;
  /** 그림자 지도를 새로 그리는 프레임에만 있다. */
  shadow: Frustum | null;
  readonly eye: Vector3;
  /** 1m 앞에 있는 1m가 차지하는 화소 수. */
  pixelsPerRadian: number;
}

const viewMatrix = new Matrix4();

export function createSight(): Sight {
  return { view: new Frustum(), shadow: null, eye: new Vector3(), pixelsPerRadian: 0 };
}

export function readSight(sight: Sight, renderer: WebGLRenderer, camera: Camera, light: DirectionalLight | null): void {
  viewMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  sight.view.setFromProjectionMatrix(viewMatrix, camera.coordinateSystem, camera.reversedDepth);
  sight.eye.setFromMatrixPosition(camera.matrixWorld);
  sight.pixelsPerRadian =
    camera instanceof PerspectiveCamera ? (camera.projectionMatrix.elements[5]! * renderer.domElement.height) / 2 : Infinity;
  const { shadowMap } = renderer;
  sight.shadow = null;
  if (light && shadowMap.enabled && (shadowMap.autoUpdate || shadowMap.needsUpdate)) {
    light.shadow.updateMatrices(light);
    sight.shadow = light.shadow.getFrustum();
  }
}

export function findShadowLight(scene: Scene): DirectionalLight | null {
  let found: DirectionalLight | null = null;
  scene.traverse((node) => {
    if (node instanceof DirectionalLight && node.castShadow) found ??= node;
  });
  return found;
}

export function sphereInFrustum(frustum: Frustum, x: number, y: number, z: number, radius: number): boolean {
  for (let i = 0; i < 6; i += 1) {
    const { normal, constant } = frustum.planes[i]!;
    if (normal.x * x + normal.y * y + normal.z * z + constant < -radius) return false;
  }
  return true;
}

/** 중심에서 `spread` 안에 흩어진, 반지름이 `radius` 이하인 물체들이 알아볼 만큼 크게 보일 수 있는지. */
export function isLargeEnough(sight: Sight, x: number, y: number, z: number, spread: number, radius: number, shown: boolean): boolean {
  const { eye, pixelsPerRadian } = sight;
  const distance = Math.hypot(x - eye.x, y - eye.y, z - eye.z) - spread;
  return 2 * radius * pixelsPerRadian >= (shown ? HIDE_BELOW_PIXELS : SHOW_FROM_PIXELS) * distance;
}

/** 스스로 빛나는 것은 한 화소보다 작아도 밤에 점으로 보이므로 크기로 숨기지 않는다. */
export function isSizeCullable(material: Material | Material[]): boolean {
  if (Array.isArray(material) || !("emissive" in material)) return false;
  return (material.emissive as { getHex(): number }).getHex() === 0;
}
