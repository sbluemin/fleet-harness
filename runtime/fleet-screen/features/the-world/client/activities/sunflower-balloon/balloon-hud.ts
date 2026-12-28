import { CanvasTexture, Group, Sprite, SpriteMaterial, SRGBColorSpace } from "three";
import { layerAt, windOf } from "./balloon-course.js";
import type { BalloonFlight } from "./balloon-flight.js";

/**
 * 비행 중 화면을 돌리지 않고 읽는 표시 두 가지.
 *
 * - 바람 기둥: 높이마다 부는 바람의 방향(화면 기준), 내 높이, 별등의 높이, 남은 연료.
 * - 호흡 고리: 바깥 고리가 금빛 원에 겹치는 순간이 신호할 때다.
 */

const W = 200;
const H = 440;
const TOP = 28;
export const LAYER_COLORS = ["#4fd3c4", "#ffd76a", "#c59bff"] as const;

function canvas(w: number, h: number): [CanvasRenderingContext2D, CanvasTexture] {
  const el = document.createElement("canvas");
  el.width = w;
  el.height = h;
  const texture = new CanvasTexture(el);
  texture.colorSpace = SRGBColorSpace;
  return [el.getContext("2d")!, texture];
}

function overlay(texture: CanvasTexture, order: number): Sprite {
  const sprite = new Sprite(new SpriteMaterial({ map: texture, transparent: true, depthTest: false, depthWrite: false, toneMapped: false, fog: false }));
  sprite.renderOrder = order;
  return sprite;
}

export interface BalloonHud {
  readonly root: Group;
  /** right는 화면 오른쪽 방향의 월드 단위 벡터, bearing은 화면 앞을 0으로 본 바람 방향(rad)을 구한다. */
  update(flight: BalloonFlight, at: { x: number; y: number; z: number }, right: { x: number; z: number },
    bearing: (u: number, v: number) => number, goalY: number | null, dt: number): void;
  beat(matched: boolean): void;
  dispose(): void;
}

export function createBalloonHud(): BalloonHud {
  const root = new Group();
  root.visible = false;
  const [g, panelTexture] = canvas(W, H);
  const panel = overlay(panelTexture, 60);
  panel.scale.set(3, 3 * H / W, 1);

  const ring = (color: string, width: number): CanvasTexture => {
    const [c, texture] = canvas(256, 256);
    c.lineWidth = width + 8;
    c.strokeStyle = "rgba(38,29,53,.55)";
    c.beginPath(); c.arc(128, 128, 104, 0, Math.PI * 2); c.stroke();
    c.lineWidth = width;
    c.strokeStyle = color;
    c.beginPath(); c.arc(128, 128, 104, 0, Math.PI * 2); c.stroke();
    return texture;
  };
  const mark = overlay(ring("#ffc63a", 17), 61);
  const breath = overlay(ring("#ffffff", 9), 62);
  root.add(panel, mark, breath);

  let flash = 0;
  let good = false;
  let drawn = 1;

  function arrow(x: number, y: number, angle: number, color: string, size: number): void {
    g.save();
    g.translate(x, y);
    g.rotate(angle);
    g.fillStyle = color;
    g.strokeStyle = "rgba(24,22,44,.8)";
    g.lineWidth = 4;
    g.lineJoin = "round";
    g.beginPath();
    g.moveTo(0, -size); g.lineTo(size * 0.72, 0); g.lineTo(size * 0.26, 0); g.lineTo(size * 0.26, size * 0.8);
    g.lineTo(-size * 0.26, size * 0.8); g.lineTo(-size * 0.26, 0); g.lineTo(-size * 0.72, 0);
    g.closePath(); g.stroke(); g.fill();
    g.restore();
  }

  function star(x: number, y: number, r: number): void {
    g.beginPath();
    for (let i = 0; i < 10; i += 1) {
      const a = i * Math.PI / 5;
      const s = i % 2 ? r * 0.48 : r;
      g.lineTo(x + Math.sin(a) * s, y - Math.cos(a) * s);
    }
    g.closePath();
    g.fillStyle = "#fff3a8";
    g.strokeStyle = "#8a4a12";
    g.lineWidth = 4;
    g.stroke(); g.fill();
  }

  function draw(flight: BalloonFlight, bearing: (u: number, v: number) => number, goalY: number | null): void {
    const { course } = flight;
    const count = course.winds.length;
    g.clearRect(0, 0, W, H);
    g.beginPath();
    g.roundRect(4, 4, W - 8, H - 8, 30);
    g.fillStyle = "rgba(24,22,44,.72)";
    g.fill();

    const low = 1;
    const high = course.winds[count - 2]!.top + 11;
    const bottom = H - 30;
    const at = (y: number) => bottom - (Math.max(low, Math.min(high, y)) - low) / (high - low) * (bottom - TOP);
    const mine = layerAt(course, flight.y);
    for (let i = 0; i < count; i += 1) {
      const upper = at(i === count - 1 ? high : course.winds[i]!.top);
      const lower = at(i ? course.winds[i - 1]!.top : low);
      g.beginPath();
      g.roundRect(58, upper + 3, 84, lower - upper - 6, 16);
      g.globalAlpha = i === mine ? 0.55 : 0.22;
      g.fillStyle = LAYER_COLORS[count === 2 && i === 1 ? 2 : i]!;
      g.fill();
      g.globalAlpha = 1;
      const wind = windOf(course, i, flight.time);
      arrow(100, (upper + lower) / 2, bearing(wind.u, wind.v), i === mine ? "#ffffff" : LAYER_COLORS[count === 2 && i === 1 ? 2 : i]!, i === mine ? 33 : 27);
    }
    if (goalY !== null) star(165, at(goalY - 1.4), 19);
    // 내 높이
    const y = at(flight.y);
    g.fillStyle = "#ffb52e";
    g.strokeStyle = "#ffffff";
    g.lineWidth = 4;
    g.beginPath(); g.moveTo(58, y); g.lineTo(34, y - 15); g.lineTo(34, y + 15); g.closePath(); g.stroke(); g.fill();
    // 연료
    const fuel = Math.max(0, flight.fuel / course.fuel);
    g.fillStyle = "rgba(255,255,255,.18)";
    g.beginPath(); g.roundRect(14, TOP, 12, bottom - TOP, 6); g.fill();
    g.fillStyle = fuel < 0.25 ? "#ff5d4a" : "#ff9a3d";
    const h = (bottom - TOP) * fuel;
    if (h > 1) { g.beginPath(); g.roundRect(14, bottom - h, 12, h, 6); g.fill(); }
    panelTexture.needsUpdate = true;
  }

  return {
    root,
    update(flight, at, right, bearing, goalY, dt) {
      drawn += dt;
      if (drawn > 0.09) {
        drawn = 0;
        draw(flight, bearing, goalY);
      }
      panel.position.set(at.x + right.x * 6.1, at.y + 3.4, at.z + right.z * 6.1);
      flash = Math.max(0, flash - dt * 3.2);
      const y = at.y + 0.85;
      mark.position.set(at.x, y, at.z);
      breath.position.copy(mark.position);
      const base = 2.5;
      mark.scale.setScalar(base * (1 + flash * (good ? 0.4 : -0.12)));
      mark.material.color.set(flash > 0 ? good ? 0xb8ff9a : 0xff8272 : 0xffffff);
      // 겹치는 순간 뒤에도 신호를 받아 주는 만큼 고리를 잠깐 붙잡아 둔다.
      const late = flight.breath * flight.course.beat < flight.course.window && flight.time > flight.course.window;
      const k = late ? 1 : flight.breath;
      breath.scale.setScalar(base * (1 + (1 - k) * 1.5));
      breath.material.opacity = 0.25 + 0.75 * k;
      const now = late || (1 - flight.breath) * flight.course.beat < flight.course.window;
      breath.material.color.set(now ? 0xffe27a : 0xffffff);
    },
    beat(matched) {
      flash = 1;
      good = matched;
    },
    dispose() {
      for (const s of [panel, mark, breath]) {
        s.material.map?.dispose();
        s.material.dispose();
      }
    },
  };
}
