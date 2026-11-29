import * as React from "react";

/**
 * 흐름 카드 와이어 위를 도는 패킷.
 *
 * 예전에는 SVG `<animateMotion>`(SMIL)으로 그렸다. SMIL은 매 vsync마다 SVG 레이아웃과
 * 다시 그리기를 메인 스레드에서 돌려, 다른 움직임이 모두 멈춰 있어도 렌더러가 120Hz로
 * 프레임을 만들게 했다(같은 화면에서 탭 렌더러 CPU: 부드러운 모드 21%→16%, 가벼운 모션
 * 23%→7%가 이 패킷 하나 몫이었다). 같은 경로·같은 속도를 transform 키프레임으로 바꾸면
 * 합성 스레드가 움직임을 맡는다.
 *
 * animateMotion의 기본 calcMode는 paced(경로 길이에 대해 일정한 속도)다. 그래서 키프레임은
 * 곡선 위에서 같은 호 길이 간격으로 뽑고, 선형으로 잇는다. 부드러운 모드의 겉모습(크기·색·속도·겹침)은
 * 예전과 같고, 가벼운 모션에서만 다른 무한 모션처럼 100ms 칸으로 끊는다(가벼운 모션 11%→8%).
 */

interface Point {
  readonly x: number;
  readonly y: number;
}

type Cubic = readonly [Point, Point, Point, Point];

/** commander-flow-model의 cubicPath가 만드는 `M x y C x y, x y, x y` 한 구간만 읽는다. */
export function parseCubicPath(path: string): Cubic | null {
  const match = /^\s*M\s*(-?[\d.]+)[\s,]+(-?[\d.]+)\s*C\s*(-?[\d.]+)[\s,]+(-?[\d.]+)[\s,]+(-?[\d.]+)[\s,]+(-?[\d.]+)[\s,]+(-?[\d.]+)[\s,]+(-?[\d.]+)\s*$/i.exec(path);
  if (!match) return null;
  const [x0, y0, x1, y1, x2, y2, x3, y3] = match.slice(1).map(Number) as [number, number, number, number, number, number, number, number];
  if (![x0, y0, x1, y1, x2, y2, x3, y3].every(Number.isFinite)) return null;
  return [{ x: x0, y: y0 }, { x: x1, y: y1 }, { x: x2, y: y2 }, { x: x3, y: y3 }];
}

function cubicAt([p0, p1, p2, p3]: Cubic, t: number): Point {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return {
    x: a * p0.x + b * p1.x + c * p2.x + d * p3.x,
    y: a * p0.y + b * p1.y + c * p2.y + d * p3.y,
  };
}

const ARC_SAMPLES = 256;

/** 경로를 같은 호 길이로 나눈 점들. 점 사이를 선형으로 이으면 paced 이동과 같은 속도가 된다. */
export function pacedPathPoints(path: string): readonly Point[] | null {
  const curve = parseCubicPath(path);
  if (!curve) return null;
  const pts: Point[] = [];
  const cum: number[] = [];
  let length = 0;
  let prev = curve[0];
  for (let i = 0; i <= ARC_SAMPLES; i += 1) {
    const pt = cubicAt(curve, i / ARC_SAMPLES);
    length += Math.hypot(pt.x - prev.x, pt.y - prev.y);
    pts.push(pt);
    cum.push(length);
    prev = pt;
  }
  if (length === 0) return [curve[0], curve[0]];
  // 4px마다 한 점, 8~64개. 키프레임 사이 직선과 곡선의 차이는 1/10px 아래로 남는다.
  const steps = Math.min(64, Math.max(8, Math.ceil(length / 4)));
  const out: Point[] = [];
  let j = 1;
  for (let k = 0; k <= steps; k += 1) {
    const target = (length * k) / steps;
    while (j < ARC_SAMPLES && (cum[j] ?? length) < target) j += 1;
    const a = pts[j - 1] ?? curve[0];
    const b = pts[j] ?? curve[3];
    const ca = cum[j - 1] ?? 0;
    const span = (cum[j] ?? length) - ca;
    const f = span > 0 ? Math.min(1, Math.max(0, (target - ca) / span)) : 0;
    out.push({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f });
  }
  return out;
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}

export function packetKeyframes(path: string): Keyframe[] | null {
  const points = pacedPathPoints(path);
  if (!points) return null;
  return points.map((pt) => ({ transform: `translate(${round(pt.x)}px, ${round(pt.y)}px)` }));
}

export function FlowPacket({ path, status }: { readonly path: string; readonly status: "live" | "await" }) {
  const ref = React.useRef<HTMLSpanElement>(null);
  const duration = status === "live" ? 1700 : 2400;

  React.useLayoutEffect(() => {
    const el = ref.current;
    const keyframes = packetKeyframes(path);
    if (!el || !keyframes) return undefined;
    // 애니메이션이 붙기 전 한 프레임도 원점(0,0)에 그려지지 않게 시작점에 둔다.
    el.style.transform = String(keyframes[0]?.transform ?? "");
    if (typeof el.animate !== "function") return undefined;
    const animation = el.animate(keyframes, { duration, iterations: Infinity, easing: "linear" });
    // 가벼운 모션(data-state-motion="stepped")은 CSS 무한 모션을 100ms 칸으로 끊는다(state-motion.ts).
    // 그 규칙은 CSSAnimation만 덮으므로 이 WAAPI 패킷은 같은 칸 규칙을 여기서 따른다.
    const root = document.documentElement;
    const ticks = Math.max(1, Math.round(duration / 100));
    const follow = () => {
      if (root.dataset.stateMotion === "stepped") {
        if (animation.effect?.getTiming().easing !== "linear") return;
        animation.effect?.updateTiming({ duration: ticks * 100, easing: `steps(${ticks}, end)` });
        if (animation.startTime !== null) animation.startTime = Math.round(Number(animation.startTime) / 100) * 100;
      } else if (animation.effect?.getTiming().easing !== "linear") {
        animation.effect?.updateTiming({ duration, easing: "linear" });
      }
    };
    follow();
    const observer = typeof MutationObserver === "undefined" ? null : new MutationObserver(follow);
    observer?.observe(root, { attributes: true, attributeFilter: ["data-state-motion"] });
    return () => {
      observer?.disconnect();
      animation.cancel();
    };
  }, [path, duration]);

  return <span ref={ref} className={`commander-flow-packet${status === "await" ? " is-await" : ""}`} aria-hidden="true" />;
}
