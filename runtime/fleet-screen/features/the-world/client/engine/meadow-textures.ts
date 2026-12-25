import {
  CanvasTexture,
  ClampToEdgeWrapping,
  RepeatWrapping,
  SRGBColorSpace,
  type Texture,
} from "three";

import { WORLD_TERRAIN_SIZE } from "./world-scale.js";

/**
 * 초원 마을(지형·건물·목재·석재·지붕·나뭇잎·접지 AO·이정표·성문 배너·낚시터·청사진) 전용 절차적 PBR/캔버스 텍스처 팩.
 *
 * 외부 이미지 파일 없이 런타임 캔버스에서 심리스(tileable) Albedo + Bump 맵 및
 * 마을 표지판·성문 배너·광장 이정표·낚시터 팻말·Tier 0 청사진 텍스처를 생성한다.
 * 보안 불변식: 어떤 텍스처에도 원시 파일시스템 `path`/`cwd` 문자열을 절대 그리지 않는다.
 */

export interface MeadowTexturePack {
  readonly terrainMap: CanvasTexture;
  readonly terrainBump: CanvasTexture;
  readonly plasterMap: CanvasTexture;
  readonly plasterBump: CanvasTexture;
  readonly woodMap: CanvasTexture;
  readonly woodBump: CanvasTexture;
  readonly barkMap: CanvasTexture;
  readonly barkBump: CanvasTexture;
  readonly stoneMap: CanvasTexture;
  readonly stoneBump: CanvasTexture;
  readonly villageFlagstoneMap: CanvasTexture;
  readonly villageFlagstoneBump: CanvasTexture;
  readonly villageGravelMap: CanvasTexture;
  readonly villageGravelBump: CanvasTexture;
  readonly roofMap: CanvasTexture;
  readonly roofBump: CanvasTexture;
  readonly foliageMap: CanvasTexture;
  readonly foliageBump: CanvasTexture;
  readonly contactShadowMap: CanvasTexture;
  readonly fishingSignMap: CanvasTexture;
  readonly blueprintEaselMap: CanvasTexture;
  readonly plazaSignRightMap: CanvasTexture;
  readonly plazaSignLeftMap: CanvasTexture;
  readonly roadSignRightMap: CanvasTexture;
  readonly roadSignLeftMap: CanvasTexture;
  dispose(): void;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeCanvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas context unavailable");
  return [canvas, ctx];
}

function finalizeTexture(
  canvas: HTMLCanvasElement,
  repeatX: number,
  repeatY: number,
  isColor: boolean,
): CanvasTexture {
  const tex = new CanvasTexture(canvas);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  if (isColor) tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/** 타일 경계에서 끊기지 않게 3x3 래핑으로 브러시 스트로크를 찍는다 (화면 밖 타일은 스킵). */
function drawWrapped(
  size: number,
  x: number,
  y: number,
  margin: number,
  draw: (ox: number, oy: number) => void,
): void {
  for (let ox = -size; ox <= size; ox += size) {
    const px = x + ox;
    if (px + margin < 0 || px - margin > size) continue;
    for (let oy = -size; oy <= size; oy += size) {
      const py = y + oy;
      if (py + margin < 0 || py - margin > size) continue;
      draw(px, py);
    }
  }
}

/** 지형 무늬 한 장이 덮는 길이(m). 지형이 커져도 붓결 크기는 그대로다. */
const TERRAIN_TILE_METERS = 760 / 14;

function buildTerrainPair(): [CanvasTexture, CanvasTexture] {
  const size = 512;
  const [cCol, ctxC] = makeCanvas(size);
  const [cBmp, ctxB] = makeCanvas(size);
  const rng = mulberry32(101);

  // 정점 컬러(잔디·오솔길·광장 돌·강변)와 곱해지므로 밝은 중립 회화 톤을 베이스로 둔다
  ctxC.fillStyle = "#ecece6";
  ctxC.fillRect(0, 0, size, size);
  ctxB.fillStyle = "#808080";
  ctxB.fillRect(0, 0, size, size);

  // 원경에는 따뜻한 볕과 서늘한 그늘이 큰 덩어리로 남고, 가까이선 그 위의 짧은 붓결이 보인다.
  const layers = [ctxC, ctxB];
  for (let i = 0; i < 1680; i += 1) {
    const x = rng() * size;
    const y = rng() * size;
    const rx = 7 + rng() * 22;
    const ry = rx * (0.26 + rng() * 0.36);
    const rot = (rng() - 0.5) * 1.8;
    const lit = rng() > 0.48;
    ctxC.fillStyle = lit ? "rgba(255,253,221,0.28)" : "rgba(198,215,212,0.24)";
    ctxB.fillStyle = lit ? "rgba(166,166,166,0.28)" : "rgba(94,94,94,0.28)";
    drawWrapped(size, x, y, rx, (px, py) => {
      for (const ctx of layers) {
        ctx.beginPath();
        ctx.ellipse(px, py, rx, ry, rot, 0, Math.PI * 2);
        ctx.fill();
      }
    });
  }

  // 같은 씨앗으로 그늘 두 획과 햇빛 두 획을 짝짓고 색·높이별로 한 번씩 묶어 칠한다.
  for (const bright of [false, true]) {
    ctxC.fillStyle = bright ? "rgba(255,255,234,0.62)" : "rgba(139,162,134,0.32)";
    ctxB.fillStyle = bright ? "rgba(188,188,188,0.40)" : "rgba(72,72,72,0.38)";
    for (const ctx of layers) ctx.beginPath();
    const tuft = mulberry32(107);
    for (let i = 0; i < 1600; i += 1) {
      const x = tuft() * size;
      const y = tuft() * size;
      const lean = tuft() - 0.5;
      const span = 3 + tuft() * 4;
      drawWrapped(size, x, y, 9, (px, py) => {
        for (let j = 0; j < 2; j += 1) {
          const len = span * (1 - j * 0.32);
          const bend = len * (lean + j * 0.6) - (bright ? 1.25 : 0);
          for (const ctx of layers) {
            ctx.moveTo(px, py);
            ctx.quadraticCurveTo(px + len * 0.46, py + bend * 0.5 - 1.5, px + len, py + bend);
            ctx.lineTo(px + 1, py + 0.65);
            ctx.closePath();
          }
        }
      });
    }
    for (const ctx of layers) ctx.fill();
  }

  const repeat = WORLD_TERRAIN_SIZE / TERRAIN_TILE_METERS;
  return [
    finalizeTexture(cCol, repeat, repeat, true),
    finalizeTexture(cBmp, repeat, repeat, false),
  ];
}

function buildPlasterPair(): [CanvasTexture, CanvasTexture] {
  const size = 256;
  const [cCol, ctxC] = makeCanvas(size);
  const [cBmp, ctxB] = makeCanvas(size);
  const rng = mulberry32(202);

  ctxC.fillStyle = "#f4ede0";
  ctxC.fillRect(0, 0, size, size);
  ctxB.fillStyle = "#808080";
  ctxB.fillRect(0, 0, size, size);

  // 손미장 흙벽(스타코) 붓결
  for (let i = 0; i < 520; i += 1) {
    const x = rng() * size;
    const y = rng() * size;
    const r = 8 + rng() * 24;
    const v = Math.round(226 + rng() * 24);
    const bv = Math.round(108 + rng() * 44);
    drawWrapped(size, x, y, r + 2, (px, py) => {
      ctxC.fillStyle = `rgba(${v}, ${v - 7}, ${v - 16}, 0.18)`;
      ctxC.beginPath();
      ctxC.ellipse(px, py, r, r * 0.65, rng() * Math.PI, 0, Math.PI * 2);
      ctxC.fill();

      ctxB.fillStyle = `rgba(${bv}, ${bv}, ${bv}, 0.22)`;
      ctxB.beginPath();
      ctxB.ellipse(px, py, r * 0.9, r * 0.55, rng() * Math.PI, 0, Math.PI * 2);
      ctxB.fill();
    });
  }

  // 미세 모래 알갱이
  for (let i = 0; i < 1800; i += 1) {
    const x = rng() * size;
    const y = rng() * size;
    const g = rng() > 0.5 ? 250 : 196;
    ctxC.fillStyle = `rgba(${g}, ${g - 6}, ${g - 12}, 0.25)`;
    ctxC.fillRect(x, y, 1.5, 1.5);
    const bg = rng() > 0.5 ? 168 : 96;
    ctxB.fillStyle = `rgba(${bg}, ${bg}, ${bg}, 0.35)`;
    ctxB.fillRect(x, y, 1.5, 1.5);
  }

  return [
    finalizeTexture(cCol, 2, 2, true),
    finalizeTexture(cBmp, 2, 2, false),
  ];
}

function buildWoodPair(): [CanvasTexture, CanvasTexture] {
  const size = 256;
  const [cCol, ctxC] = makeCanvas(size);
  const [cBmp, ctxB] = makeCanvas(size);
  const rng = mulberry32(303);

  ctxC.fillStyle = "#dfd7cc";
  ctxC.fillRect(0, 0, size, size);
  ctxB.fillStyle = "#888888";
  ctxB.fillRect(0, 0, size, size);

  const planks = 4;
  const plankH = size / planks;
  for (let p = 0; p < planks; p += 1) {
    const y0 = p * plankH;
    const tone = Math.round(212 + (rng() - 0.5) * 28);
    ctxC.fillStyle = `rgb(${tone}, ${tone - 6}, ${tone - 14})`;
    ctxC.fillRect(0, y0, size, plankH);

    // 나뭇결 섬유선
    for (let g = 0; g < 34; g += 1) {
      const gy = y0 + rng() * plankH;
      const dark = rng() > 0.45;
      ctxC.strokeStyle = dark ? "rgba(110, 88, 66, 0.22)" : "rgba(255, 248, 236, 0.20)";
      ctxC.lineWidth = 1 + rng() * 1.6;
      ctxC.beginPath();
      ctxC.moveTo(0, gy);
      for (let x = 0; x <= size; x += 32) {
        ctxC.lineTo(x, gy + Math.sin(x * 0.05 + g) * 2.2);
      }
      ctxC.stroke();

      ctxB.strokeStyle = dark ? "rgba(86, 86, 86, 0.35)" : "rgba(176, 176, 176, 0.3)";
      ctxB.lineWidth = 1.2;
      ctxB.beginPath();
      ctxB.moveTo(0, gy);
      ctxB.lineTo(size, gy);
      ctxB.stroke();
    }

    // 판자 이음새 홈
    ctxC.fillStyle = "rgba(62, 46, 32, 0.48)";
    ctxC.fillRect(0, y0, size, 2.5);
    ctxB.fillStyle = "#262626";
    ctxB.fillRect(0, y0, size, 3);
  }

  return [
    finalizeTexture(cCol, 1.5, 1.5, true),
    finalizeTexture(cBmp, 1.5, 1.5, false),
  ];
}

function buildBarkPair(): [CanvasTexture, CanvasTexture] {
  const size = 256;
  const [cCol, ctxC] = makeCanvas(size);
  const [cBmp, ctxB] = makeCanvas(size);
  const rng = mulberry32(404);

  // 따뜻한 동화풍 회화 수피 바탕 (머티리얼 color와 곱해져 참나무·자작·소나무 모두 자연스럽게 조화)
  ctxC.fillStyle = "#d4cabd";
  ctxC.fillRect(0, 0, size, size);
  ctxB.fillStyle = "#7e7e7e";
  ctxB.fillRect(0, 0, size, size);

  // 부드러운 세로 수피 붓결 패치
  for (let i = 0; i < 90; i += 1) {
    const x = rng() * size;
    const y = rng() * size;
    const rx = 3 + rng() * 6;
    const ry = 18 + rng() * 34;
    const tone = Math.round(188 + (rng() - 0.5) * 44);
    drawWrapped(size, x, y, Math.max(rx, ry) + 2, (px, py) => {
      ctxC.fillStyle = `rgba(${tone}, ${tone - 8}, ${tone - 16}, 0.24)`;
      ctxC.beginPath();
      ctxC.ellipse(px, py, rx, ry, 0, 0, Math.PI * 2);
      ctxC.fill();
    });
  }

  // 세로 수피 골 및 미세 결
  for (let i = 0; i < 135; i += 1) {
    const x = rng() * size;
    const w = 1.8 + rng() * 4.8;
    const dark = rng() > 0.44;
    ctxC.fillStyle = dark ? "rgba(84, 62, 44, 0.28)" : "rgba(238, 228, 212, 0.24)";
    ctxB.fillStyle = dark ? "rgba(48, 48, 48, 0.42)" : "rgba(192, 192, 192, 0.36)";
    let y = 0;
    while (y < size) {
      const seg = 16 + rng() * 36;
      const drift = (rng() - 0.5) * 2.6;
      drawWrapped(size, x + drift, y, Math.max(w, seg) + 2, (px, py) => {
        ctxC.fillRect(px, py, w, seg);
        ctxB.fillRect(px, py, w, seg);
      });
      y += seg + 4;
    }
  }

  // 은은한 이끼·지의류 회화 점묘
  for (let i = 0; i < 65; i += 1) {
    const x = rng() * size;
    const y = rng() * size;
    const r = 2.5 + rng() * 6.5;
    drawWrapped(size, x, y, r + 2, (px, py) => {
      ctxC.fillStyle = "rgba(154, 174, 146, 0.14)";
      ctxC.beginPath();
      ctxC.ellipse(px, py, r, r * 0.72, rng() * Math.PI, 0, Math.PI * 2);
      ctxC.fill();
    });
  }

  return [
    finalizeTexture(cCol, 1.5, 2, true),
    finalizeTexture(cBmp, 1.5, 2, false),
  ];
}

function buildStonePair(): [CanvasTexture, CanvasTexture] {
  const size = 256;
  const [cCol, ctxC] = makeCanvas(size);
  const [cBmp, ctxB] = makeCanvas(size);
  const rng = mulberry32(505);

  // 줄눈(모르타르) 배경
  ctxC.fillStyle = "#9aa3ad";
  ctxC.fillRect(0, 0, size, size);
  ctxB.fillStyle = "#2c2c2c";
  ctxB.fillRect(0, 0, size, size);

  const rows = 6;
  const cols = 4;
  const rh = size / rows;
  const cw = size / cols;

  for (let r = 0; r < rows; r += 1) {
    const offset = (r % 2) * (cw * 0.5);
    for (let c = -1; c <= cols; c += 1) {
      const x = c * cw + offset;
      const y = r * rh;
      const pad = 3.2;
      const tone = Math.round(206 + (rng() - 0.5) * 38);
      const tint = Math.round((rng() - 0.5) * 14);
      ctxC.fillStyle = `rgb(${tone + tint}, ${tone}, ${tone - tint * 0.5})`;
      ctxC.beginPath();
      ctxC.roundRect(x + pad, y + pad, cw - pad * 2, rh - pad * 2, 6);
      ctxC.fill();

      const bTone = Math.round(168 + (rng() - 0.5) * 42);
      ctxB.fillStyle = `rgb(${bTone}, ${bTone}, ${bTone})`;
      ctxB.beginPath();
      ctxB.roundRect(x + pad, y + pad, cw - pad * 2, rh - pad * 2, 6);
      ctxB.fill();
    }
  }

  // 돌 표면 미세 얼룩
  for (let i = 0; i < 1200; i += 1) {
    const x = rng() * size;
    const y = rng() * size;
    const bright = rng() > 0.5;
    ctxC.fillStyle = bright ? "rgba(255,255,255,0.14)" : "rgba(65,75,88,0.15)";
    ctxC.fillRect(x, y, 2.2, 2.2);
    ctxB.fillStyle = bright ? "rgba(215,215,215,0.22)" : "rgba(70,70,70,0.24)";
    ctxB.fillRect(x, y, 2, 2);
  }

  return [
    finalizeTexture(cCol, 2, 2, true),
    finalizeTexture(cBmp, 2, 2, false),
  ];
}

function buildRoofPair(): [CanvasTexture, CanvasTexture] {
  const size = 256;
  const [cCol, ctxC] = makeCanvas(size);
  const [cBmp, ctxB] = makeCanvas(size);
  const rng = mulberry32(606);

  // 중립 밝은 회백색 기와 베이스 (머티리얼 color가 지붕 색상을 자연스럽게 입힘)
  ctxC.fillStyle = "#d4d4d4";
  ctxC.fillRect(0, 0, size, size);
  ctxB.fillStyle = "#505050";
  ctxB.fillRect(0, 0, size, size);

  const rows = 8;
  const cols = 6;
  const rh = size / rows;
  const cw = size / cols;

  for (let r = 0; r < rows; r += 1) {
    const offset = (r % 2) * (cw * 0.5);
    const y = r * rh;
    for (let c = -1; c <= cols; c += 1) {
      const x = c * cw + offset;
      const v = Math.round(214 + (rng() - 0.5) * 34);

      const gradC = ctxC.createLinearGradient(0, y, 0, y + rh);
      gradC.addColorStop(0, `rgb(${Math.max(120, v - 36)}, ${Math.max(120, v - 36)}, ${Math.max(120, v - 32)})`);
      gradC.addColorStop(0.75, `rgb(${v}, ${v}, ${v})`);
      gradC.addColorStop(1, `rgb(${Math.min(255, v + 18)}, ${Math.min(255, v + 18)}, ${Math.min(255, v + 16)})`);
      ctxC.fillStyle = gradC;
      ctxC.beginPath();
      ctxC.roundRect(x + 1.5, y + 1, cw - 3, rh - 1.5, [2, 2, 8, 8]);
      ctxC.fill();

      ctxC.strokeStyle = "rgba(40, 40, 46, 0.32)";
      ctxC.lineWidth = 1.4;
      ctxC.stroke();

      const gradB = ctxB.createLinearGradient(0, y, 0, y + rh);
      gradB.addColorStop(0, "#464646");
      gradB.addColorStop(0.82, "#d8d8d8");
      gradB.addColorStop(1, "#2a2a2a");
      ctxB.fillStyle = gradB;
      ctxB.beginPath();
      ctxB.roundRect(x + 1.5, y + 1, cw - 3, rh - 1.5, [2, 2, 8, 8]);
      ctxB.fill();
    }
  }

  return [
    finalizeTexture(cCol, 2.2, 2.2, true),
    finalizeTexture(cBmp, 2.2, 2.2, false),
  ];
}

function buildFoliagePair(): [CanvasTexture, CanvasTexture] {
  const size = 256;
  const [cCol, ctxC] = makeCanvas(size);
  const [cBmp, ctxB] = makeCanvas(size);
  const rng = mulberry32(707);

  // 은은한 동화풍 수채화 수관 바탕 (벚나무·활엽수·침엽수·덤불 공용 중립 명도 베이스)
  ctxC.fillStyle = "#cfd6cc";
  ctxC.fillRect(0, 0, size, size);
  ctxB.fillStyle = "#6c6c6c";
  ctxB.fillRect(0, 0, size, size);

  // 1) 수관 내부 부드러운 음영 덩어리(언더페인트)로 고무·플라스틱 단조로움 제거
  for (let i = 0; i < 120; i += 1) {
    const x = rng() * size;
    const y = rng() * size;
    const r = 12 + rng() * 24;
    const shade = Math.round(166 + rng() * 48);
    drawWrapped(size, x, y, r + 2, (px, py) => {
      const g = ctxC.createRadialGradient(px, py, 2, px, py, r);
      g.addColorStop(0, `rgba(${shade - 4}, ${shade + 2}, ${shade - 4}, 0.34)`);
      g.addColorStop(1, `rgba(${shade - 4}, ${shade + 2}, ${shade - 4}, 0.0)`);
      ctxC.fillStyle = g;
      ctxC.beginPath();
      ctxC.arc(px, py, r, 0, Math.PI * 2);
      ctxC.fill();
    });
  }

  // 2) 다층 회화 잎사귀 붓터치 클러스터 (어두운 속잎 → 중간 잎 → 햇살 받은 겉잎)
  for (let i = 0; i < 820; i += 1) {
    const x = rng() * size;
    const y = rng() * size;
    const layer = i < 240 ? 0 : i < 620 ? 1 : 2;
    const rx = layer === 0 ? 7 + rng() * 11 : layer === 1 ? 5 + rng() * 9 : 3.5 + rng() * 6.5;
    const ry = rx * (0.48 + rng() * 0.24);
    const rot = rng() * Math.PI * 2;
    const light = layer === 0 ? 0.15 + rng() * 0.30 : layer === 1 ? 0.45 + rng() * 0.35 : 0.78 + rng() * 0.22;
    const shade = Math.round(158 + light * 92);
    const warm = layer === 2 ? 6 : layer === 0 ? -6 : 0;
    const bVal = Math.round(58 + light * 168);
    const alpha = layer === 0 ? 0.46 : layer === 1 ? 0.56 : 0.48;
    drawWrapped(size, x, y, Math.max(rx, ry) + 2, (px, py) => {
      ctxC.save();
      ctxC.translate(px, py);
      ctxC.rotate(rot);
      ctxC.fillStyle = `rgba(${Math.min(255, shade + warm)}, ${Math.min(255, shade + 4)}, ${Math.max(132, shade - 5)}, ${alpha})`;
      ctxC.beginPath();
      ctxC.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctxC.fill();
      ctxC.restore();

      ctxB.save();
      ctxB.translate(px, py);
      ctxB.rotate(rot);
      ctxB.fillStyle = `rgba(${bVal}, ${bVal}, ${bVal}, 0.48)`;
      ctxB.beginPath();
      ctxB.ellipse(0, 0, rx * 0.88, ry * 0.88, 0, 0, Math.PI * 2);
      ctxB.fill();
      ctxB.restore();
    });
  }

  return [
    finalizeTexture(cCol, 2.2, 2.2, true),
    finalizeTexture(cBmp, 2.2, 2.2, false),
  ];
}

function buildVillageFlagstonePair(): [CanvasTexture, CanvasTexture] {
  const size = 512;
  const [cCol, ctxC] = makeCanvas(size);
  const [cBmp, ctxB] = makeCanvas(size);
  const rng = mulberry32(911);

  // 따뜻한 다져진 흙·모래 줄눈 바탕 + 은은한 잔자갈·이끼 점묘
  ctxC.fillStyle = "#9d947f";
  ctxC.fillRect(0, 0, size, size);
  ctxB.fillStyle = "#2a2a2a";
  ctxB.fillRect(0, 0, size, size);

  for (let i = 0; i < 900; i += 1) {
    const x = rng() * size;
    const y = rng() * size;
    const r = 1.2 + rng() * 2.4;
    const moss = rng() < 0.22;
    ctxC.fillStyle = moss
      ? `rgba(104, 134, 84, ${(0.18 + rng() * 0.20).toFixed(2)})`
      : rng() > 0.5
        ? "rgba(216, 206, 184, 0.24)"
        : "rgba(92, 82, 68, 0.24)";
    drawWrapped(size, x, y, r, (px, py) => {
      ctxC.beginPath();
      ctxC.arc(px, py, r, 0, Math.PI * 2);
      ctxC.fill();
    });
  }

  // 이웃 판석끼리 절단선을 공유하고 타일을 넘는 돌은 같은 모양·빛으로 이어 붙인다.
  const layers = [ctxC, ctxB];
  const rowH = size / 6;
  const pad = rowH * 0.065;
  for (let r = 0; r < 6; r += 1) {
    const cols = 4 + (r % 2);
    const pitch = size / cols;
    const shift = ((r * 0.37) % 1) * pitch;
    let left = shift;
    for (let c = 1; c <= cols; c += 1) {
      const right = shift + c * pitch + (c === cols ? 0 : (rng() - 0.5) * pitch * 0.28);
      const cx = (left + right) * 0.5;
      const w = right - left - 2 * pad;
      left = right;
      const h = rowH - pad * (1.7 + rng() * 0.6);
      const cut = h * (0.10 + rng() * 0.16);
      const chip = h * (0.08 + rng() * 0.12);
      const tone = Math.round(198 + (rng() - 0.5) * 36);
      const tint = Math.round(9 + (rng() - 0.5) * 12);
      const height = Math.round(174 + (rng() - 0.5) * 34);
      drawWrapped(size, cx, (r + 0.5) * rowH, w * 0.5 + pad, (px, py) => {
        const x = px - w * 0.5;
        const y = py - h * 0.5;
        const face = ctxC.createLinearGradient(x, y, x + w * 0.6, y + h);
        face.addColorStop(0, `rgb(${tone + tint + 12},${tone + 11},${tone - tint + 9})`);
        face.addColorStop(1, `rgb(${tone + tint - 12},${tone - 12},${tone - tint - 11})`);
        const rim = ctxC.createLinearGradient(x, y, x + w * 0.3, y + h);
        rim.addColorStop(0, "rgba(255,251,233,0.76)");
        rim.addColorStop(1, "rgba(71,64,56,0.54)");
        ctxC.fillStyle = face;
        ctxC.strokeStyle = rim;
        ctxB.fillStyle = `rgb(${height},${height},${height})`;
        ctxB.strokeStyle = "#747474";
        for (const ctx of layers) {
          ctx.lineJoin = "round";
          ctx.lineWidth = pad * 0.85;
          ctx.beginPath();
          ctx.moveTo(x + cut, y);
          ctx.lineTo(x + w - chip, y + pad * 0.35);
          ctx.quadraticCurveTo(x + w, y, x + w, y + chip);
          ctx.lineTo(x + w - pad * 0.35, y + h - cut);
          ctx.lineTo(x + w - cut * 0.8, y + h);
          ctx.lineTo(x + chip, y + h - pad * 0.3);
          ctx.quadraticCurveTo(x, y + h, x, y + h - chip);
          ctx.lineTo(x, y + cut * 0.7);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        }
      });
    }
  }

  // 밝은 광물 조각과 패인 결을 크기별로 섞되 경계에서 잘리지 않게 한다.
  for (const bright of [false, true]) {
    ctxC.fillStyle = bright ? "rgba(255,250,238,0.21)" : "rgba(74,68,56,0.14)";
    ctxB.fillStyle = bright ? "rgba(225,225,225,0.18)" : "rgba(65,65,65,0.20)";
    for (const ctx of layers) ctx.beginPath();
    for (let i = 0; i < 1100; i += 1) {
      const len = 1.6 + rng() * 5.6;
      drawWrapped(size, rng() * size, rng() * size, len, (x, y) => {
        for (const ctx of layers) {
          ctx.moveTo(x, y);
          ctx.lineTo(x + len, y - len * 0.24);
          ctx.lineTo(x + len * 0.36, y + 1.6);
          ctx.closePath();
        }
      });
    }
    for (const ctx of layers) ctx.fill();
  }

  return [
    finalizeTexture(cCol, 1, 1, true),
    finalizeTexture(cBmp, 1, 1, false),
  ];
}

function buildVillageGravelPair(): [CanvasTexture, CanvasTexture] {
  const size = 512;
  const [cCol, ctxC] = makeCanvas(size);
  const [cBmp, ctxB] = makeCanvas(size);
  const rng = mulberry32(977);

  // 따뜻한 다져진 흙길·강자갈 바탕
  ctxC.fillStyle = "#c2b497";
  ctxC.fillRect(0, 0, size, size);
  ctxB.fillStyle = "#5c5c5c";
  ctxB.fillRect(0, 0, size, size);

  // 부드러운 흙 톤 얼룩 패치
  for (let i = 0; i < 95; i += 1) {
    const x = rng() * size;
    const y = rng() * size;
    const r = 18 + rng() * 44;
    const warm = rng() > 0.45;
    drawWrapped(size, x, y, r + 4, (px, py) => {
      const g = ctxC.createRadialGradient(px, py, 2, px, py, r);
      g.addColorStop(0, warm ? "rgba(182, 162, 128, 0.26)" : "rgba(148, 154, 124, 0.18)");
      g.addColorStop(1, "rgba(182, 162, 128, 0.0)");
      ctxC.fillStyle = g;
      ctxC.beginPath();
      ctxC.arc(px, py, r, 0, Math.PI * 2);
      ctxC.fill();
    });
  }

  // 크고 작은 강자갈·납작 판석 디딤돌 산포 (시인성 좋은 자갈 질감)
  const pebblePalette = [
    [214, 205, 186],
    [194, 186, 170],
    [174, 167, 154],
    [206, 191, 164],
    [156, 152, 144],
  ] as const;

  const layers = [ctxC, ctxB];
  // 다섯 색의 잔자갈 950개를 먼저 깐다. 큰 돌 위를 덮지 않도록 하고 범프도 회전한 타원에 맞춘다.
  for (const [r, g, b] of pebblePalette) {
    ctxC.fillStyle = `rgb(${r},${g},${b})`;
    ctxC.strokeStyle = "rgba(96,78,56,0.36)";
    ctxB.fillStyle = g > 180 ? "#aaaaaa" : "#838383";
    ctxB.strokeStyle = "#383838";
    for (const ctx of layers) ctx.beginPath();
    for (let i = 0; i < 190; i += 1) {
      const rx = 2.4 + rng() * 5.2;
      const ry = 1.8 + rng() * 3.8;
      const rot = rng() * Math.PI;
      drawWrapped(size, rng() * size, rng() * size, Math.max(rx, ry) + 1, (px, py) => {
        for (const ctx of layers) {
          ctx.moveTo(px + rx * Math.cos(rot), py + rx * Math.sin(rot));
          ctx.ellipse(px, py, rx, ry, rot, 0, Math.PI * 2);
        }
      });
    }
    for (const ctx of layers) {
      ctx.lineWidth = 1.8;
      ctx.stroke();
      ctx.fill();
    }
  }

  // 모가 닳은 디딤돌은 윤곽만 회전시켜 둥근 윗면과 아래쪽 접지 그림자의 방향을 맞춘다.
  for (let i = 0; i < 42; i += 1) {
    const x = rng() * size;
    const y = rng() * size;
    const rx = 14 + rng() * 18;
    const ry = 10 + rng() * 13;
    const rot = rng() * Math.PI;
    const [r, g, b] = pebblePalette[Math.floor(rng() * pebblePalette.length)]!;
    drawWrapped(size, x, y, Math.hypot(rx, ry) + 3, (px, py) => {
      const face = ctxC.createLinearGradient(px - rx * 0.5, py - ry, px + rx * 0.5, py + ry);
      face.addColorStop(0, `rgb(${r + 27},${g + 26},${b + 20})`);
      face.addColorStop(0.62, `rgb(${r},${g},${b})`);
      face.addColorStop(1, `rgb(${r - 32},${g - 31},${b - 28})`);
      const dome = ctxB.createRadialGradient(px, py, 0, px, py, Math.max(rx, ry));
      dome.addColorStop(0, "#e4e4e4");
      dome.addColorStop(1, "#888888");
      ctxC.fillStyle = face;
      ctxC.strokeStyle = "rgba(75,64,48,0.42)";
      ctxB.fillStyle = dome;
      ctxB.strokeStyle = "#323232";
      for (const ctx of layers) {
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(rot);
        ctx.scale(rx, ry);
        ctx.beginPath();
        ctx.moveTo(-0.92, -0.36);
        ctx.quadraticCurveTo(-0.48, -1.18, 0.36, -0.91);
        ctx.quadraticCurveTo(1.08, -0.65, 0.94, 0.34);
        ctx.quadraticCurveTo(0.74, 1.05, -0.26, 0.94);
        ctx.quadraticCurveTo(-1.18, 0.73, -0.92, -0.36);
        ctx.closePath();
        ctx.restore();
        ctx.lineWidth = 4;
        ctx.stroke();
        ctx.fill();
      }
    });
  }

  return [
    finalizeTexture(cCol, 1, 1, true),
    finalizeTexture(cBmp, 1, 1, false),
  ];
}

function buildContactShadowMap(): CanvasTexture {
  const size = 128;
  const [canvas, ctx] = makeCanvas(size);
  // 발밑의 짧은 차폐와 하늘빛이 도는 넓은 반그림자를 한 장에 굽는다.
  const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size * 0.5);
  grad.addColorStop(0.0, "rgba(18, 23, 36, 0.84)");
  grad.addColorStop(0.18, "rgba(24, 31, 45, 0.74)");
  grad.addColorStop(0.36, "rgba(36, 46, 66, 0.50)");
  grad.addColorStop(0.58, "rgba(50, 65, 94, 0.28)");
  grad.addColorStop(0.80, "rgba(61, 81, 116, 0.10)");
  grad.addColorStop(1.0, "rgba(61, 81, 116, 0.0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function makeRectCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas context unavailable");
  return [canvas, ctx];
}

function finalizeSignTexture(canvas: HTMLCanvasElement): CanvasTexture {
  const tex = new CanvasTexture(canvas);
  tex.wrapS = ClampToEdgeWrapping;
  tex.wrapT = ClampToEdgeWrapping;
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function hexToCss(hex: number, alpha = 1): string {
  const r = (hex >> 16) & 0xff;
  const g = (hex >> 8) & 0xff;
  const b = hex & 0xff;
  return alpha >= 0.999 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * 표지판·배너 캔버스 표시용 안전 라벨 정제 (보안 불변식: 원시 파일시스템 path/cwd 조각 원천 차단).
 */
export function sanitizeSignDisplayText(raw: string, maxChars = 10): string {
  const trimmed = raw.trim();
  if (!trimmed) return "FLEET";
  // 경로 구분자(/, \, :, ~)가 포함된 문자열은 마지막 안전 토큰만 취하거나 일반 약칭으로 대체한다.
  if (/[\\/]|^[a-zA-Z]:|^~/.test(trimmed)) {
    return "FLEET";
  }
  const cleaned = trimmed.replace(/\s+/g, " ");
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxChars - 1))}…`;
}

function extractSignMonogram(raw: string): string {
  const safe = sanitizeSignDisplayText(raw, 12);
  const words = safe.split(" ").filter(Boolean);
  if (words.length >= 2) {
    const a = Array.from(words[0]!)[0] ?? "";
    const b = Array.from(words[1]!)[0] ?? "";
    const combo = `${a}${b}`.trim();
    if (combo) return combo.toUpperCase();
  }
  const chars = Array.from(safe);
  return chars.slice(0, Math.min(2, chars.length)).join("").toUpperCase() || "★";
}

function drawWoodPlankBackdrop(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  seed: number,
  baseLight = "#e8cfa6",
  baseDark = "#d6b482",
): void {
  const rng = mulberry32(seed);
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, baseLight);
  grad.addColorStop(1, baseDark);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  for (let i = 0; i < 42; i += 1) {
    const y = rng() * h;
    ctx.strokeStyle = rng() > 0.45 ? "rgba(116, 78, 42, 0.16)" : "rgba(255, 248, 232, 0.18)";
    ctx.lineWidth = 1 + rng() * 1.8;
    ctx.beginPath();
    ctx.moveTo(0, y);
    for (let x = 0; x <= w; x += 32) {
      ctx.lineTo(x, y + Math.sin(x * 0.03 + i) * 2.2);
    }
    ctx.stroke();
  }
}

function drawEmblemStar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  points = 5,
): void {
  ctx.beginPath();
  for (let i = 0; i < points * 2; i += 1) {
    const r = i % 2 === 0 ? outerR : innerR;
    const ang = -Math.PI * 0.5 + (i * Math.PI) / points;
    const px = cx + Math.cos(ang) * r;
    const py = cy + Math.sin(ang) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

/**
 * 마을 입구 나무 표지판 전용 캔버스 텍스처 (사령관 약칭 · 문양 배지 · 발전도 별).
 * 호출자가 수명 종료 시 `dispose()`로 해제한다.
 */
export function createVillageSignTexture(
  label: string,
  toneHex: number,
  tier: number,
  theme: string,
): CanvasTexture {
  const w = 256;
  const h = 128;
  const [canvas, ctx] = makeRectCanvas(w, h);
  const safeLabel = sanitizeSignDisplayText(label, 9);
  const monogram = extractSignMonogram(safeLabel);

  const isSnow = theme === "snow";
  const isSakura = theme === "sakura";
  const isAutumn = theme === "autumn";

  drawWoodPlankBackdrop(
    ctx,
    w,
    h,
    811 + tier * 31 + safeLabel.length * 7,
    isSnow ? "#e5edf4" : isSakura ? "#f3dfdc" : isAutumn ? "#ecd0a6" : "#ebd4ad",
    isSnow ? "#cad8e6" : isSakura ? "#dfc0bd" : isAutumn ? "#d4a671" : "#d3b180",
  );

  // 어두운 목재 테두리 + 사각 황동 리벳
  ctx.strokeStyle = isSnow ? "#475d73" : "#5a3a22";
  ctx.lineWidth = 8;
  ctx.strokeRect(4, 4, w - 8, h - 8);
  ctx.strokeStyle = hexToCss(toneHex, 0.72);
  ctx.lineWidth = 2.5;
  ctx.strokeRect(12, 12, w - 24, h - 24);

  for (const [rx, ry] of [[18, 18], [w - 18, 18], [18, h - 18], [w - 18, h - 18]] as const) {
    ctx.fillStyle = "#d4a437";
    ctx.beginPath();
    ctx.arc(rx, ry, 3.8, 0, Math.PI * 2);
    ctx.fill();
  }

  // 좌측 원형 문양 엠블럼
  const badgeX = 48;
  const badgeY = h * 0.5;
  ctx.fillStyle = hexToCss(toneHex, 0.94);
  ctx.beginPath();
  ctx.arc(badgeX, badgeY, 24, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#fff7df";
  ctx.lineWidth = 2.5;
  ctx.stroke();

  ctx.fillStyle = "#fffdf6";
  ctx.font = "700 20px system-ui, -apple-system, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(monogram, badgeX, badgeY + 1);

  // 우측 마을 약칭 텍스트
  ctx.fillStyle = isSnow ? "#1e2e40" : "#3a2212";
  const fontSize = safeLabel.length > 7 ? 24 : safeLabel.length > 5 ? 27 : 31;
  ctx.font = `800 ${fontSize}px system-ui, -apple-system, sans-serif`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(safeLabel, 84, 52, w - 102);

  // 하단 발전도 별 + 테마 소형 장식선
  const clampedTier = Math.max(0, Math.min(5, Math.round(tier)));
  for (let i = 0; i < 5; i += 1) {
    const sx = 92 + i * 21;
    const sy = 90;
    drawEmblemStar(ctx, sx, sy, 7.2, 3.3, 5);
    ctx.fillStyle = i < clampedTier ? "#d97706" : "rgba(90, 58, 34, 0.24)";
    ctx.fill();
  }

  return finalizeSignTexture(canvas);
}

function drawVillageEmblemIcon(
  ctx: CanvasRenderingContext2D,
  emblem: string,
  cx: number,
  cy: number,
  r: number,
  theme: string,
): void {
  ctx.save();
  ctx.fillStyle = "#fef3c7";
  ctx.strokeStyle = "#fef3c7";
  ctx.lineWidth = 2.6;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (emblem === "compass") {
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.88, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx, cy - r * 0.85);
    ctx.lineTo(cx + r * 0.28, cy);
    ctx.lineTo(cx, cy + r * 0.85);
    ctx.lineTo(cx - r * 0.28, cy);
    ctx.closePath();
    ctx.fill();
  } else if (emblem === "sword") {
    ctx.beginPath();
    ctx.moveTo(cx, cy - r * 0.95);
    ctx.lineTo(cx + r * 0.20, cy + r * 0.22);
    ctx.lineTo(cx - r * 0.20, cy + r * 0.22);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(cx - r * 0.62, cy + r * 0.25);
    ctx.lineTo(cx + r * 0.62, cy + r * 0.25);
    ctx.moveTo(cx, cy + r * 0.25);
    ctx.lineTo(cx, cy + r * 0.88);
    ctx.stroke();
  } else if (emblem === "book") {
    ctx.beginPath();
    ctx.moveTo(cx - r * 0.82, cy - r * 0.55);
    ctx.quadraticCurveTo(cx - r * 0.35, cy - r * 0.72, cx, cy - r * 0.45);
    ctx.quadraticCurveTo(cx + r * 0.35, cy - r * 0.72, cx + r * 0.82, cy - r * 0.55);
    ctx.lineTo(cx + r * 0.82, cy + r * 0.58);
    ctx.quadraticCurveTo(cx + r * 0.35, cy + r * 0.40, cx, cy + r * 0.65);
    ctx.quadraticCurveTo(cx - r * 0.35, cy + r * 0.40, cx - r * 0.82, cy + r * 0.58);
    ctx.closePath();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx, cy - r * 0.45);
    ctx.lineTo(cx, cy + r * 0.65);
    ctx.stroke();
  } else if (emblem === "gear") {
    const teeth = 8;
    ctx.beginPath();
    for (let i = 0; i < teeth * 2; i += 1) {
      const a = (i / (teeth * 2)) * Math.PI * 2;
      const rr = i % 2 === 0 ? r * 0.92 : r * 0.62;
      const px = cx + Math.cos(a) * rr;
      const py = cy + Math.sin(a) * rr;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "rgba(24, 24, 34, 0.72)";
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.34, 0, Math.PI * 2);
    ctx.fill();
  } else if (emblem === "crown") {
    ctx.beginPath();
    ctx.moveTo(cx - r * 0.82, cy + r * 0.55);
    ctx.lineTo(cx - r * 0.88, cy - r * 0.42);
    ctx.lineTo(cx - r * 0.36, cy + r * 0.06);
    ctx.lineTo(cx, cy - r * 0.78);
    ctx.lineTo(cx + r * 0.36, cy + r * 0.06);
    ctx.lineTo(cx + r * 0.88, cy - r * 0.42);
    ctx.lineTo(cx + r * 0.82, cy + r * 0.55);
    ctx.closePath();
    ctx.fill();
  } else {
    drawEmblemStar(ctx, cx, cy, r, r * 0.44, theme === "snow" ? 6 : 5);
    ctx.fill();
  }
  ctx.restore();
}

/**
 * 마을 성문 좌/우 드리운 세로 문장 배너 캔버스 텍스처.
 * 호출자가 수명 종료 시 `dispose()`로 해제한다.
 */
export function createGateBannerTexture(
  label: string,
  toneHex: number,
  theme: string,
  emblem: string = "star",
): CanvasTexture {
  const w = 128;
  const h = 256;
  const [canvas, ctx] = makeRectCanvas(w, h);
  const monogram = extractSignMonogram(label);

  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, hexToCss(toneHex, 1));
  grad.addColorStop(0.75, hexToCss(toneHex, 0.88));
  grad.addColorStop(1, "#27232c");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // 직물 미세 세로결
  ctx.fillStyle = "rgba(255, 255, 255, 0.06)";
  for (let x = 6; x < w; x += 8) {
    ctx.fillRect(x, 0, 2, h);
  }

  // 황금 테두리 & 하단 V자 장식 띠
  ctx.strokeStyle = "#f8df8c";
  ctx.lineWidth = 6;
  ctx.strokeRect(9, 9, w - 18, h - 22);

  ctx.strokeStyle = "rgba(255, 245, 205, 0.55)";
  ctx.lineWidth = 2;
  ctx.strokeRect(16, 16, w - 32, h - 36);

  // 중앙 방패 문양 + 별빛 장식
  ctx.fillStyle = "rgba(24, 24, 34, 0.36)";
  ctx.beginPath();
  ctx.moveTo(w * 0.5, 48);
  ctx.lineTo(w - 28, 64);
  ctx.lineTo(w - 30, 128);
  ctx.quadraticCurveTo(w * 0.5, 162, 30, 128);
  ctx.lineTo(28, 64);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = "#f8df8c";
  ctx.lineWidth = 3;
  ctx.stroke();

  // 마을 커스텀 문장 아이콘 (별·나침반·검·책·톱니·왕관)
  drawVillageEmblemIcon(ctx, emblem, w * 0.5, 76, 12.5, theme);

  // 사령관 약칭 모노그램
  ctx.fillStyle = "#fffdf5";
  ctx.font = "800 32px system-ui, -apple-system, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(monogram, w * 0.5, 118);

  // 하단 3단 황금 문양선
  ctx.fillStyle = "#f8df8c";
  ctx.fillRect(28, 184, w - 56, 4);
  drawEmblemStar(ctx, w * 0.5, 210, 10, 4.5, 4);
  ctx.fill();

  return finalizeSignTexture(canvas);
}

/**
 * 마을 성문 중앙 상인방 현판 캔버스 텍스처.
 * 호출자가 수명 종료 시 `dispose()`로 해제한다.
 */
export function createGatePlaqueTexture(
  label: string,
  toneHex: number,
  tier: number,
): CanvasTexture {
  const w = 256;
  const h = 96;
  const [canvas, ctx] = makeRectCanvas(w, h);
  const safeLabel = sanitizeSignDisplayText(label, 10);

  drawWoodPlankBackdrop(ctx, w, h, 919 + tier * 17, "#4d3524", "#362317");

  ctx.strokeStyle = "#e8c66b";
  ctx.lineWidth = 5;
  ctx.strokeRect(5, 5, w - 10, h - 10);
  ctx.strokeStyle = hexToCss(toneHex, 0.85);
  ctx.lineWidth = 2.5;
  ctx.strokeRect(12, 12, w - 24, h - 24);

  // 좌우 다이아몬드 문양
  for (const dx of [28, w - 28]) {
    drawEmblemStar(ctx, dx, h * 0.5, 9, 4, 4);
    ctx.fillStyle = "#f8df8c";
    ctx.fill();
  }

  ctx.fillStyle = "#fff8e7";
  const fontSize = safeLabel.length > 8 ? 24 : safeLabel.length > 5 ? 28 : 32;
  ctx.font = `800 ${fontSize}px system-ui, -apple-system, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(safeLabel, w * 0.5, h * 0.5 + 1, w - 76);

  return finalizeSignTexture(canvas);
}

/**
 * 광장 및 갈림길 방향 이정표 화살표 판자 텍스처.
 */
export function createDirectionalSignTexture(
  text: string,
  direction: "left" | "right",
  accentHex = 0x3b82f6,
): CanvasTexture {
  const w = 256;
  const h = 64;
  const [canvas, ctx] = makeRectCanvas(w, h);
  const safeText = sanitizeSignDisplayText(text, 16);

  drawWoodPlankBackdrop(ctx, w, h, direction === "right" ? 711 : 733, "#e9d0a4", "#cfb07d");

  ctx.strokeStyle = "#5c3b22";
  ctx.lineWidth = 4;
  ctx.strokeRect(2, 2, w - 4, h - 4);

  // 방향 화살표 심볼
  const arrowX = direction === "right" ? w - 34 : 34;
  ctx.fillStyle = hexToCss(accentHex, 0.92);
  ctx.beginPath();
  if (direction === "right") {
    ctx.moveTo(arrowX - 10, 20);
    ctx.lineTo(arrowX + 12, 32);
    ctx.lineTo(arrowX - 10, 44);
  } else {
    ctx.moveTo(arrowX + 10, 20);
    ctx.lineTo(arrowX - 12, 32);
    ctx.lineTo(arrowX + 10, 44);
  }
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = "#3b2313";
  const fontSize = safeText.length > 11 ? 20 : safeText.length > 8 ? 22 : 24;
  ctx.font = `800 ${fontSize}px system-ui, -apple-system, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(safeText, direction === "right" ? w * 0.44 : w * 0.56, h * 0.5 + 1, w - 72);

  return finalizeSignTexture(canvas);
}

/**
 * 시냇가 상시 낚시 포인트 3D 팻말 캔버스 텍스처 (물고기 아이콘 + 파도 + 낚시터 안내).
 */
export function createFishingSpotSignTexture(isEn = false): CanvasTexture {
  const w = 256;
  const h = 160;
  const [canvas, ctx] = makeRectCanvas(w, h);

  drawWoodPlankBackdrop(ctx, w, h, 1049, "#dff3fb", "#b7e1f4");

  ctx.strokeStyle = "#4b3421";
  ctx.lineWidth = 10;
  ctx.strokeRect(5, 5, w - 10, h - 10);
  ctx.strokeStyle = "#0284c7";
  ctx.lineWidth = 3;
  ctx.strokeRect(14, 14, w - 28, h - 28);

  // 아기자기한 물고기 실루엣
  ctx.save();
  ctx.translate(w * 0.5 - 6, 62);
  ctx.fillStyle = "#0369a1";
  ctx.beginPath();
  ctx.ellipse(0, 0, 38, 20, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(-34, 0);
  ctx.lineTo(-56, -18);
  ctx.lineTo(-56, 18);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#e0f2fe";
  ctx.beginPath();
  ctx.arc(18, -5, 4.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#0f172a";
  ctx.beginPath();
  ctx.arc(19.5, -5, 2.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // 잔잔한 물결 2줄
  ctx.strokeStyle = "#0284c7";
  ctx.lineWidth = 3.5;
  for (const wy of [94, 105]) {
    ctx.beginPath();
    for (let x = 42; x <= w - 42; x += 8) {
      const y = wy + Math.sin(x * 0.14) * 3.2;
      if (x === 42) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  ctx.fillStyle = "#0c4a6e";
  ctx.font = isEn ? "800 22px system-ui, -apple-system, sans-serif" : "800 24px system-ui, -apple-system, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(isEn ? "Fishing Spot" : "낚시터", w * 0.5, 131, w - 44);

  return finalizeSignTexture(canvas);
}

/**
 * Tier 0 확장 예정지 이젤 청사진 캔버스 텍스처 (건축 그리드 + 주택 입면도 스케치 + 나침반).
 */
export function createBlueprintEaselTexture(): CanvasTexture {
  const w = 256;
  const h = 192;
  const [canvas, ctx] = makeRectCanvas(w, h);

  // 클래식 청사진 시아노타입 배경
  const grad = ctx.createLinearGradient(0, 0, w, h);
  grad.addColorStop(0, "#1d4e89");
  grad.addColorStop(1, "#163a6b");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // 모눈 그리드
  ctx.strokeStyle = "rgba(186, 230, 253, 0.18)";
  ctx.lineWidth = 1;
  for (let x = 16; x < w; x += 16) {
    ctx.beginPath();
    ctx.moveTo(x, 12);
    ctx.lineTo(x, h - 12);
    ctx.stroke();
  }
  for (let y = 16; y < h; y += 16) {
    ctx.beginPath();
    ctx.moveTo(12, y);
    ctx.lineTo(w - 12, y);
    ctx.stroke();
  }

  // 이중 도면 테두리
  ctx.strokeStyle = "rgba(224, 242, 254, 0.85)";
  ctx.lineWidth = 3;
  ctx.strokeRect(10, 10, w - 20, h - 20);
  ctx.lineWidth = 1.2;
  ctx.strokeRect(16, 16, w - 32, h - 32);

  // 좌측: 아담한 공방 주택 입면도 청사진 스케치
  ctx.strokeStyle = "#e0f2fe";
  ctx.lineWidth = 2.6;
  ctx.strokeRect(42, 86, 86, 56);
  ctx.beginPath();
  ctx.moveTo(32, 88);
  ctx.lineTo(85, 44);
  ctx.lineTo(138, 88);
  ctx.stroke();
  // 문·창문·굴뚝
  ctx.strokeRect(58, 112, 22, 30);
  ctx.strokeRect(94, 100, 20, 20);
  ctx.strokeRect(108, 48, 12, 24);

  // 치수 보조선 (점선)
  ctx.save();
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = "rgba(186, 230, 253, 0.72)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(42, 154);
  ctx.lineTo(128, 154);
  ctx.stroke();
  ctx.restore();

  // 우측: 원형 부지 평면도 + 나침반 별
  ctx.strokeStyle = "#bae6fd";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(192, 82, 28, 0, Math.PI * 2);
  ctx.stroke();
  drawEmblemStar(ctx, 192, 82, 16, 6, 4);
  ctx.fillStyle = "rgba(224, 242, 254, 0.85)";
  ctx.fill();

  // 우하단 도면 표제란
  ctx.strokeStyle = "rgba(224, 242, 254, 0.78)";
  ctx.lineWidth = 1.8;
  ctx.strokeRect(150, 128, 84, 38);
  ctx.fillStyle = "#e0f2fe";
  ctx.font = "700 15px system-ui, -apple-system, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("PLAN T0", 192, 147);

  return finalizeSignTexture(canvas);
}

interface CachedMeadowTextures {
  readonly localeKey: "en" | "ko";
  readonly pack: Omit<MeadowTexturePack, "dispose">;
  readonly all: readonly Texture[];
  refCount: number;
}

let cachedMeadowTextures: CachedMeadowTextures | null = null;

function resolveMeadowTextureLocale(): "en" | "ko" {
  if (typeof document !== "undefined" && document.documentElement.lang.toLowerCase().startsWith("en")) {
    return "en";
  }
  return "ko";
}

function disposeMeadowEntry(entry: CachedMeadowTextures): void {
  for (const tex of entry.all) {
    const img: unknown = tex.image;
    if (typeof HTMLCanvasElement !== "undefined" && img instanceof HTMLCanvasElement) {
      img.width = 0;
      img.height = 0;
    }
    tex.dispose();
  }
}

function ensureCachedMeadowTextures(): CachedMeadowTextures {
  const localeKey = resolveMeadowTextureLocale();
  if (cachedMeadowTextures && cachedMeadowTextures.localeKey === localeKey) {
    return cachedMeadowTextures;
  }
  if (cachedMeadowTextures && cachedMeadowTextures.refCount === 0) {
    disposeMeadowEntry(cachedMeadowTextures);
    cachedMeadowTextures = null;
  }

  const isEn = localeKey === "en";
  const [terrainMap, terrainBump] = buildTerrainPair();
  const [plasterMap, plasterBump] = buildPlasterPair();
  const [woodMap, woodBump] = buildWoodPair();
  const [barkMap, barkBump] = buildBarkPair();
  const [stoneMap, stoneBump] = buildStonePair();
  const [villageFlagstoneMap, villageFlagstoneBump] = buildVillageFlagstonePair();
  const [villageGravelMap, villageGravelBump] = buildVillageGravelPair();
  const [roofMap, roofBump] = buildRoofPair();
  const [foliageMap, foliageBump] = buildFoliagePair();
  const contactShadowMap = buildContactShadowMap();
  const fishingSignMap = createFishingSpotSignTexture(isEn);
  const blueprintEaselMap = createBlueprintEaselTexture();
  const plazaSignRightMap = createDirectionalSignTexture(isEn ? "Guild Plaza" : "길드 광장", "right", 0xd97706);
  const plazaSignLeftMap = createDirectionalSignTexture(isEn ? "Brook Fishing" : "시냇가 낚시", "left", 0x0284c7);
  const roadSignRightMap = createDirectionalSignTexture(isEn ? "Village Road" : "마을 길", "right", 0x16a34a);
  const roadSignLeftMap = createDirectionalSignTexture(isEn ? "Central Plaza" : "중앙 광장", "left", 0xd97706);

  const all: readonly Texture[] = [
    terrainMap,
    terrainBump,
    plasterMap,
    plasterBump,
    woodMap,
    woodBump,
    barkMap,
    barkBump,
    stoneMap,
    stoneBump,
    villageFlagstoneMap,
    villageFlagstoneBump,
    villageGravelMap,
    villageGravelBump,
    roofMap,
    roofBump,
    foliageMap,
    foliageBump,
    contactShadowMap,
    fishingSignMap,
    blueprintEaselMap,
    plazaSignRightMap,
    plazaSignLeftMap,
    roadSignRightMap,
    roadSignLeftMap,
  ];

  cachedMeadowTextures = {
    localeKey,
    pack: {
      terrainMap,
      terrainBump,
      plasterMap,
      plasterBump,
      woodMap,
      woodBump,
      barkMap,
      barkBump,
      stoneMap,
      stoneBump,
      villageFlagstoneMap,
      villageFlagstoneBump,
      villageGravelMap,
      villageGravelBump,
      roofMap,
      roofBump,
      foliageMap,
      foliageBump,
      contactShadowMap,
      fishingSignMap,
      blueprintEaselMap,
      plazaSignRightMap,
      plazaSignLeftMap,
      roadSignRightMap,
      roadSignLeftMap,
    },
    all,
    refCount: 0,
  };
  return cachedMeadowTextures;
}

/**
 * 초원 PBR 텍스처 팩을 생성·반환한다.
 * 참조 수로 중첩 런타임을 보호하며, 마지막 참조가 멱등하게 `dispose()`될 때 텍스처와 Canvas2D 백킹을
 * 전부 정리해 이전 WebGLRenderer 참조 누적을 끊는다.
 */
export function createMeadowTexturePack(): MeadowTexturePack {
  const entry = ensureCachedMeadowTextures();
  entry.refCount += 1;
  let disposed = false;
  return {
    ...entry.pack,
    dispose() {
      if (disposed) return;
      disposed = true;
      if (entry.refCount > 0) entry.refCount -= 1;
      if (entry.refCount > 0) return;
      if (cachedMeadowTextures === entry) cachedMeadowTextures = null;
      disposeMeadowEntry(entry);
    },
  };
}

/** 활성 참조가 없을 때만 모듈 캐시 텍스처와 Canvas2D 백킹을 정리한다. */
export function disposeMeadowTexturePackCache(): void {
  if (!cachedMeadowTextures || cachedMeadowTextures.refCount > 0) return;
  const entry = cachedMeadowTextures;
  cachedMeadowTextures = null;
  disposeMeadowEntry(entry);
}
