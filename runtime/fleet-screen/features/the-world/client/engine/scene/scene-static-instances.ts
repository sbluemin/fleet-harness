/** 정적 소품의 원본 순서는 캠프와 꾸미기 화면이 위치를 숨겼다가 복구할 때 쓴다.
 * 원본은 그대로 두고, 그릴 인스턴스만 자식 메시의 버퍼 앞쪽에 모은다. */
import { DynamicDrawUsage, InstancedBufferAttribute, InstancedMesh } from "three";
import { type Sight, sphereInFrustum } from "./scene-sight.js";

export class StaticInstanceView extends InstancedMesh {
  private readonly indices: Int32Array;
  private matrixVersion = -1;
  private colorVersion = -1;
  private drawn = 0;
  private total = 0;

  constructor(readonly source: InstancedMesh) {
    // 구획이 바뀌면 현재 표시 수보다 더 많이 담길 수 있다.
    super(source.geometry, source.material, source.instanceMatrix.count);
    this.indices = new Int32Array(source.instanceMatrix.count).fill(-1);
    this.instanceMatrix.setUsage(DynamicDrawUsage);
    if (source.instanceColor) {
      this.instanceColor = new InstancedBufferAttribute(new Float32Array(source.instanceMatrix.count * 3), 3).setUsage(DynamicDrawUsage);
    }
    this.frustumCulled = false;
    this.matrixAutoUpdate = false;
    this.receiveShadow = source.receiveShadow;
    this.renderOrder = source.renderOrder;
    this.boundingSphere = source.boundingSphere;
    this.onBeforeShadow = () => { this.count = this.total; };
    this.onAfterShadow = () => { this.count = this.drawn; };
    source.add(this);
    source.layers.mask = 0;
    this.updateMatrixWorld(true);
  }

  select(sight: Sight, spheres: Float32Array): void {
    const { source, indices } = this;
    const matrix = source.instanceMatrix;
    const color = source.instanceColor;
    const changed = matrix.version !== this.matrixVersion || (color?.version ?? -1) !== this.colorVersion;
    let dirty = false;
    let count = 0;
    let casts = false;
    const shadow = source.castShadow && sight.shadow;
    // 화면에 드는 것은 앞에, 화면 밖에서 그림자만 드리우는 것은 뒤에 둔다.
    // 그림자를 갱신하지 않는 프레임에는 뒤쪽을 다시 쓰지 않는다.
    for (let pass = 0; pass < (shadow ? 2 : 1); pass++) {
      for (let i = 0; i < source.count; i++) {
        const j = i * 4;
        const x = spheres[j]!, y = spheres[j + 1]!, z = spheres[j + 2]!, r = spheres[j + 3]!;
        if (pass === 1) {
          if (!shadow || !sphereInFrustum(shadow, x, y, z, r)) continue;
          casts = true;
        }
        if (sphereInFrustum(sight.view, x, y, z, r) !== (pass === 0)) continue;
        if (changed || indices[count] !== i) {
          this.instanceMatrix.copyAt(count, matrix, i);
          if (color) this.instanceColor!.copyAt(count, color, i);
          indices[count] = i;
          dirty = true;
        }
        count++;
      }
      if (pass === 0) this.drawn = count;
    }
    if (changed) indices.fill(-1, count);
    this.matrixVersion = matrix.version;
    this.colorVersion = color?.version ?? -1;
    this.count = this.drawn;
    this.total = count;
    this.visible = count > 0;
    this.castShadow = casts;
    if (dirty) {
      // 그리기 전에 다시 고르면 아직 GPU에 보내지 못한 앞부분까지 한 범위로 남긴다.
      for (const attribute of [this.instanceMatrix, this.instanceColor]) {
        if (!attribute) continue;
        const length = count * attribute.itemSize;
        const pending = attribute.updateRanges[0];
        if (pending) pending.count = Math.max(pending.count, length);
        else attribute.addUpdateRange(0, length);
        attribute.needsUpdate = true;
      }
    }
  }
}
