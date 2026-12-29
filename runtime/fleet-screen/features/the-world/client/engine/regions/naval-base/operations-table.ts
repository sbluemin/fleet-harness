import {
  CanvasTexture, CircleGeometry, DoubleSide, Group, Mesh, MeshBasicMaterial, SRGBColorSpace, type Material, type Scene,
} from "three";
import { loadNavalModel } from "./load-model.js";
import { NAVAL_BASE_LAYOUT as layout } from "./layout.js";
import { acquireNavalMaterials, type NavalSurface } from "./materials.js";
import type { NavalBaseStructure } from "./structures.js";
import { worldAsset } from "../../../world-assets.js";

const { operations, plazaY } = layout;
const charts = new WeakMap<Scene, (count: number, night: number, visible: boolean) => void>();

export function updateOperationsTable(scene: Scene, count: number, night: number, visible: boolean) {
  charts.get(scene)?.(count, night, visible);
}

// 해안선과 세 항모 선석을 새긴 원판. 작전 수가 달라질 때만 해도를 갱신한다.
function drawChart(ctx: CanvasRenderingContext2D, count: number) {
  const sea = ctx.createRadialGradient(256, 256, 0, 256, 256, 256);
  sea.addColorStop(0, count ? "#187f95" : "#285775");
  sea.addColorStop(1, "#102e48");
  ctx.fillStyle = sea;
  ctx.fillRect(0, 0, 512, 512);
  ctx.strokeStyle = "#95dce84d";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (let i = 0; i < 512; i += 32) {
    ctx.moveTo(i, 0); ctx.lineTo(i, 512);
    ctx.moveTo(0, i); ctx.lineTo(512, i);
  }
  ctx.stroke();
  for (const r of [58, 116, 174, 236, 241]) {
    ctx.beginPath();
    ctx.arc(256, 256, r, 0, Math.PI * 2);
    ctx.strokeStyle = r > 230 ? "#f8d594" : "#96d7e293";
    ctx.stroke();
  }
  // 중앙 안벽, 계단식 접안부, 외항 방파제와 선석의 상대 위치를 월드 좌표에서 옮긴다.
  const { quays, pier, carriers, carrier, breakwaters } = layout;
  ctx.save();
  ctx.translate(256 - 446 * 0.91, 256);
  ctx.scale(0.91, 0.91);
  ctx.fillStyle = "#63b4ac";
  ctx.strokeStyle = "#ffe9a1";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(layout.center.x, layout.center.z, layout.radius, Math.PI / 2, 1.5 * Math.PI);
  for (const q of Object.values(quays)) {
    ctx.lineTo(q.x1, q.z0);
    ctx.lineTo(q.x1, q.z1);
  }
  ctx.lineTo(389, 208);
  ctx.lineTo(365, 152);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#fff1b8";
  ctx.fillRect(pier.deck.x0, pier.deck.z0, pier.deck.x1 - pier.deck.x0, pier.deck.z1 - pier.deck.z0);
  ctx.fillRect(295, -95, 80, 36);
  for (const arm of breakwaters) ctx.fillRect(arm.x - 4, arm.z - 62, 8, 124);
  for (const ship of carriers) {
    ctx.save();
    ctx.translate(ship.x, ship.z);
    ctx.rotate(-ship.rotationY);
    ctx.scale(carrier.length / 216, carrier.width / 42);
    ctx.fillStyle = "#cfeeff";
    ctx.fill(new Path2D("M-108 -13 L-92 -21 H50 L98 -13 L108 -5 V9 L72 17 H25 L8 21 H-80 L-108 12Z"));
    ctx.fillStyle = "#346585";
    ctx.fillRect(-95, -2, 187, 4);
    ctx.fillRect(carrier.island.x0, carrier.island.z0, 30, 13);
    ctx.restore();
  }
  ctx.restore();
  if (!count) return;
  ctx.strokeStyle = "#ffdb76";
  ctx.setLineDash([10, 6]);
  ctx.beginPath();
  ctx.moveTo(179, 239); ctx.lineTo(244, 229);
  ctx.lineTo(279, 222); ctx.lineTo(373, 213); ctx.lineTo(435, 169);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = "#fff5b6";
  for (const [x, y] of [[179, 239], [244, 229], [373, 213], [435, 169]] as const) {
    ctx.beginPath();
    ctx.moveTo(x, y - 12); ctx.lineTo(x + 8, y);
    ctx.lineTo(x, y + 12); ctx.lineTo(x - 8, y);
    ctx.fill();
  }
  ctx.font = "bold 48px monospace";
  ctx.textAlign = "center";
  ctx.fillText(String(count).padStart(2, "0"), 260, 82);
}

export const operationsTable: NavalBaseStructure = {
  colliders: [{ ...operations, r: 1.38 }],
  build(ctx, _buckets, parent) {
    const { scene } = ctx.core;
    const root = new Group();
    root.position.set(operations.x, plazaY, operations.z);
    root.scale.y = 0.62;
    parent.add(root);
    const naval = acquireNavalMaterials();
    const lamp = new MeshBasicMaterial();
    // 재질별로 정점 색(구운 그늘과 나무 색조)을 켠 사본. 텍스처는 공용 재질의 것이다.
    const finishes: Material[] = [];
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 512;
    const map = new CanvasTexture(canvas);
    map.colorSpace = SRGBColorSpace;
    map.anisotropy = 4;
    const chart = new Mesh(new CircleGeometry(1.14, 48), new MeshBasicMaterial({ map }));
    chart.rotation.x = -Math.PI / 2;
    chart.position.y = 1.008;
    const halo = document.createElement("canvas");
    halo.width = halo.height = 128;
    const paint = halo.getContext("2d")!;
    const glow = paint.createRadialGradient(64, 64, 0, 64, 64, 64);
    glow.addColorStop(0, "#8cffff");
    glow.addColorStop(0.4, "#72edff85");
    glow.addColorStop(1, "#5ccffa00");
    paint.fillStyle = glow;
    paint.fillRect(0, 0, 128, 128);
    const pool = new Mesh(new CircleGeometry(3.7, 40), new MeshBasicMaterial({
      map: new CanvasTexture(halo), transparent: true, depthWrite: false,
    }));
    pool.rotation.x = -Math.PI / 2;
    pool.position.y = 0.07;
    let lastCount = -1;
    let removed = false;
    charts.set(scene, (count, night, visible) => {
      root.visible = visible;
      if (!visible) return;
      if (lastCount !== count) {
        lastCount = count;
        lamp.color.setHex(count ? 0xffdc83 : 0x789bab);
        drawChart(canvas.getContext("2d")!, count);
        map.needsUpdate = true;
      }
      pool.visible = count > 0 && night > 0.01;
      pool.material.opacity = night * 0.56;
      chart.material.color.setScalar(count ? 1.25 + night * 0.3 : 0.75 - night * 0.45);
    });
    void loadNavalModel(worldAsset("regions/naval-base/chart.glb.gz")).then(({ scene: model }) => {
      model.traverse(node => {
        if (!(node instanceof Mesh)) return;
        const name = node.material.name;
        node.material.dispose();
        if (removed) {
          node.geometry.dispose();
          return;
        }
        if (name === "lamp") node.material = lamp;
        else {
          const finish = naval.materials[name as NavalSurface].clone();
          finish.vertexColors = true;
          finish.side = DoubleSide;
          finishes.push(finish);
          node.material = finish;
        }
        node.castShadow = node.receiveShadow = true;
      });
      if (!removed) root.add(model, chart, pool);
    }).catch((error: unknown) => {
      if (!removed) console.warn("[the-world] Failed to load operations table", error);
    });
    return () => {
      removed = true;
      charts.delete(scene);
      root.removeFromParent();
      chart.removeFromParent();
      pool.removeFromParent();
      pool.material.map?.dispose();
      pool.material.dispose();
      pool.geometry.dispose();
      root.traverse(node => { if (node instanceof Mesh) node.geometry.dispose(); });
      chart.geometry.dispose();
      chart.material.dispose();
      map.dispose();
      lamp.dispose();
      for (const finish of finishes) finish.dispose();
      naval.release();
    };
  },
};
