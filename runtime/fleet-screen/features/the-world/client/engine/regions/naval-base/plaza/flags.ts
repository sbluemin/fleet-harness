import {
  CanvasTexture, DoubleSide, InstancedBufferAttribute, InstancedMesh, Matrix4, MeshStandardMaterial, PlaneGeometry,
  SRGBColorSpace, type IUniform,
} from "three";

const WIDTH = 2.7;
const HEIGHT = 1.65;
/** 바닷바람 방향. 광장과 시작 자리 양쪽에서 깃발 면이 보인다. */
const YAW = -Math.PI / 4;
const DESIGNS = 3;

function star(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, points: number, inner: number) {
  ctx.beginPath();
  for (let i = 0; i < points * 2; i++) {
    const a = i * Math.PI / points - Math.PI / 2;
    const k = i % 2 ? r * inner : r;
    ctx.lineTo(x + Math.cos(a) * k, y + Math.sin(a) * k);
  }
  ctx.closePath();
  ctx.fill();
}

/** 함대 별기, 항구 닻기, 나침반 신호기를 한 장에 나란히 그린다. */
function drawFlags(): CanvasTexture {
  const w = 384;
  const h = 236;
  const canvas = document.createElement("canvas");
  canvas.width = w * DESIGNS;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  const gold = "#f3c25a";
  const ivory = "#f6efdd";
  const navy = "#173c63";
  ctx.fillStyle = navy;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = gold;
  ctx.fillRect(0, 16, w, 9);
  ctx.fillRect(0, h - 25, w, 9);
  star(ctx, w / 2, h / 2 + 4, 74, 5, 0.42);
  for (const side of [-1, 1]) star(ctx, w / 2 + side * 122, h / 2, 22, 5, 0.42);

  ctx.fillStyle = ivory;
  ctx.fillRect(w, 0, w, h);
  ctx.fillStyle = "#d5604a";
  ctx.fillRect(w, 0, w, 42);
  ctx.fillRect(w, h - 42, w, 42);
  ctx.strokeStyle = navy;
  ctx.lineWidth = 13;
  ctx.lineCap = "round";
  const x = w * 1.5;
  ctx.beginPath();
  ctx.arc(x, 70, 11, 0, Math.PI * 2);
  ctx.moveTo(x, 82);
  ctx.lineTo(x, 178);
  ctx.moveTo(x - 29, 101);
  ctx.lineTo(x + 29, 101);
  ctx.moveTo(x - 52, 138);
  ctx.arc(x, 128, 52, Math.PI * 0.94, Math.PI * 0.06, true);
  ctx.stroke();

  ctx.fillStyle = "#2b7f7d";
  ctx.fillRect(w * 2, 0, w, h);
  ctx.fillStyle = ivory;
  ctx.fillRect(w * 2 + 96, 0, 26, h);
  ctx.fillRect(w * 2, h / 2 - 13, w, 26);
  ctx.beginPath();
  ctx.arc(w * 2 + 109, h / 2, 62, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = navy;
  star(ctx, w * 2 + 109, h / 2, 54, 8, 0.36);
  ctx.fillStyle = gold;
  star(ctx, w * 2 + 109, h / 2, 40, 4, 0.3);
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 4;
  return map;
}

export function createFlags(
  sites: readonly { readonly x: number; readonly z: number; readonly tone: number }[],
  origin: { readonly x: number; readonly z: number },
  uniforms: { readonly uTime: IUniform<number>; readonly uNight: IUniform<number> },
): InstancedMesh {
  const geometry = new PlaneGeometry(WIDTH, HEIGHT, 16, 5).translate(WIDTH / 2 + 0.06, 0, 0);
  geometry.setAttribute("aTone", new InstancedBufferAttribute(new Float32Array(sites.map(s => s.tone)), 1));
  const map = drawFlags();
  const material = new MeshStandardMaterial({ map, roughness: 0.82, side: DoubleSide });
  // 장면 해제는 재질까지만 거두므로 직접 그린 텍스처를 함께 놓아준다.
  material.addEventListener("dispose", () => map.dispose());
  material.customProgramCacheKey = () => "naval-plaza-flags-v1";
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = `attribute float aTone;\nuniform float uTime;\n${shader.vertexShader}`
      .replace("#include <uv_vertex>", `#include <uv_vertex>\n vMapUv.x = (vMapUv.x * 0.992 + 0.004 + aTone) / ${DESIGNS}.0;`)
      .replace("#include <beginnormal_vertex>", /* glsl */ `
        float along = position.x / ${WIDTH.toFixed(2)};
        float phase = uTime * 4.3 + instanceMatrix[3].x * 0.7 + instanceMatrix[3].z * 0.43;
        float sway = 0.27 * smoothstep(0.0, 0.55, along);
        float ripple = position.x * 3.5 + position.y * 0.55 - phase;
        vec3 objectNormal = normalize(vec3(-sway * 3.5 * cos(ripple) - 0.05, 0.0, 1.0));
      `)
      .replace("#include <begin_vertex>", /* glsl */ `
        vec3 transformed = position;
        transformed.z += sway * sin(ripple) + along * 0.1 * sin(phase * 0.41);
        transformed.y -= along * along * (0.17 + 0.07 * sin(phase * 0.6));
      `);
    shader.fragmentShader = `uniform float uNight;\n${shader.fragmentShader}`
      .replace("#include <emissivemap_fragment>", /* glsl */ `
        #include <emissivemap_fragment>
        totalEmissiveRadiance += diffuseColor.rgb * mix(0.1, 0.26, uNight);
      `);
  };
  const mesh = new InstancedMesh(geometry, material, sites.length);
  mesh.name = "naval-plaza-flags";
  sites.forEach(({ x, z }, i) => {
    mesh.setMatrixAt(i, new Matrix4().makeRotationY(YAW).setPosition(x - origin.x, 7.25, z - origin.z));
  });
  mesh.computeBoundingSphere();
  return mesh;
}
