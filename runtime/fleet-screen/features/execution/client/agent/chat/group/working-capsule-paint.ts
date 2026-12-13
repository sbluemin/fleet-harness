type Tool = "work" | "think" | "read" | "fetch" | "delegate" | "edit" | "run" | "compact" | "text";
export type WorkingGlyph = Tool | "three" | "two" | "one";
type Weights = ReadonlyMap<WorkingGlyph, { readonly weight: number }>;
type Point = [number, number];
type Segment = Point | [number, number, number, number] | [number, number, number, number, number, number];
type Shape = [Point, ...Segment[]];
type Paint = string | CanvasGradient | null;

const tau = Math.PI * 2;
const shine = "#ffffffbf";
const rim = "#ffffff6e";
const navy = "#132343";
const shade = "#0b102b88";

// 전환용 에나멜의 RGB와 12시부터 시계 방향으로 측정한 여덟 반지름.
const profiles = {
  work:     [209, 227, 250,   9, 10, 11,  8,  7,  8, 11, 10],
  think:    [157, 113, 255,  10, 10, 10, 10, 10, 10, 10, 10],
  read:     [ 34, 192, 208,   6, 11, 11, 10,  7, 10, 11, 11],
  fetch:    [ 60, 188, 245,   5, 12,  8,  5,  5, 11,  7,  5],
  delegate: [255,  90, 100,   8, 10, 10,  6,  7, 10,  7, 10],
  edit:     [ 50, 217, 151,   7, 12,  7,  5,  5, 12,  6,  5],
  run:      [255, 131,  48,  10, 10,  6, 11,  7, 10,  9,  8],
  compact:  [171, 124, 255,  10, 10, 10, 10, 10, 10, 10, 10],
  text:     [222, 233, 249,   9, 10, 11,  9,  8, 11, 11, 10],
  boats:    [ 71, 184, 255,   9,  9, 10, 10,  9, 10, 10,  9],
} as const;

function outline(glyph: WorkingGlyph): Tool | "boats" {
  return glyph === "one" || glyph === "two" || glyph === "three" ? "boats" : glyph;
}

function ease(input: number): number {
  const x = Math.min(1, Math.max(0, input));
  return x * x * (3 - 2 * x);
}

function beat(glyph: WorkingGlyph, i: number, t: number): number {
  const pulse = (period: number, delay: number, power = 3) =>
    ((1 + Math.cos(tau * (t / period - delay))) / 2) ** power;
  switch (glyph) {
    case "work": return pulse(1.62, i * 0.16, 2);
    case "think": return pulse(1.94, Math.abs(i - 1) * 0.24, 1.6);
    case "read": return pulse(1.68, (2 - i) * 0.19);
    case "fetch": return pulse(1.16, i * 0.21, 4);
    case "delegate": return pulse(1.52, Math.abs(i - 1) * 0.27, 4);
    case "edit": return pulse(1.32, i === 0 ? 0 : i === 1 ? 0.13 : 0.52, 5);
    case "run": return pulse(0.94, i / 3, 2.5);
    case "compact": return pulse(1.46, i === 1 ? 0.34 : 0.08, 5);
    case "text": return pulse(1.18, i * 0.16, 5);
    case "three": return 0.24 + 0.76 * pulse(1.72, i * 0.13, 2);
    case "two": return i === 2 ? 0.1 : 0.26 + 0.74 * pulse(1.88, i * 0.24, 2);
    case "one": return i === 0 ? 0.3 + 0.7 * pulse(2.06, 0, 2) : 0.1;
  }
}

function stops(gradient: CanvasGradient, colors: readonly string[]) {
  colors.forEach((color, i) => gradient.addColorStop(i / (colors.length - 1), color));
  return gradient;
}

/** 90×40 좌표계. 캔버스마다 한 번만 도구와 그리기 함수를 만든다. */
export function createWorkingPainter(c: CanvasRenderingContext2D, compact = false) {
  let time = 0;
  const wave = (period: number, shift = 0) => Math.sin(tau * (time / period - shift));
  const linear = (x: number, y: number, u: number, v: number, ...colors: string[]) =>
    stops(c.createLinearGradient(x, y, u, v), colors);
  const radial = (x: number, y: number, radius: number, ...colors: string[]) =>
    stops(c.createRadialGradient(x, y, 0, x, y, radius), colors);

  function ink(fill: Paint, line?: Paint, width = 0.5) {
    if (fill) {
      c.fillStyle = fill;
      c.fill();
    }
    if (line) {
      c.strokeStyle = line;
      c.lineWidth = width;
      c.stroke();
    }
  }

  // 시작점 이후 좌표쌍의 수가 각각 직선, 이차 곡선, 삼차 곡선을 뜻한다.
  function path(points: Shape, fill: Paint, line?: Paint, width?: number) {
    c.beginPath();
    c.moveTo(...points[0]);
    for (let i = 1; i < points.length; i++) {
      const segment = points[i]!;
      if (segment.length === 2) c.lineTo(...segment);
      else if (segment.length === 4) c.quadraticCurveTo(...segment);
      else c.bezierCurveTo(...segment);
    }
    if (fill) c.closePath();
    ink(fill, line, width);
  }

  function stroke(points: Shape, color: Paint, width: number) {
    path(points, null, color, width);
  }

  function oval(x: number, y: number, rx: number, ry: number, fill: Paint, line?: Paint, width?: number) {
    c.beginPath();
    c.ellipse(x, y, rx, ry, 0, 0, tau);
    ink(fill, line, width);
  }

  function dot(x: number, y: number, r: number, fill: Paint, line?: Paint, width?: number) {
    oval(x, y, r, r, fill, line, width);
  }

  function rect(x: number, y: number, w: number, h: number, r: number, fill: Paint, line?: Paint, width?: number) {
    c.beginPath();
    c.roundRect(x, y, w, h, r);
    ink(fill, line, width);
  }

  const pearl = (x: number, y: number, r: number) => radial(x, y, r, "#fff", "#fffdf6", "#e2e7ed", "#91a5c1");
  const gold = (x: number, y: number, u: number, v: number) =>
    linear(x, y, u, v, "#cb7828", "#fff2a5", "#ffc851", "#bb621a", "#ffe593");
  const pin = (x: number, y: number, r: number) =>
    dot(x, y, r, radial(x - 0.32 * r, y - 0.45 * r, 1.55 * r, "#fffde3", "#ffdb68", "#bb5619", "#ffda62"));

  function capsule(weights: Weights, light: boolean) {
    const width = compact ? 40 : 90;
    if (light) {
      rect(0, 0, width, 40, 20, "#f1f1f2");
    } else {
      rect(0, 0, width, 40, 20, linear(0, 0, 0, 40, "#363636", "#303030", "#303030", "#2d2d2d"));
      rect(0.35, 0.35, width - 0.7, 39.3, 19.65, null, linear(0, 0, 0, 40, "#ffffff1b", "#ffffff05", "#0000001e"), 0.62);
    }
    for (let i = 0; i < 3; i++) {
      let intensity = 0;
      for (const [glyph, { weight }] of weights) intensity += weight * beat(compact && glyph === "one" ? "work" : glyph, i, time);
      const v = light ? Math.round((compact ? 159 : 198) - 70 * intensity) : Math.round(107 + 94 * intensity);
      const ink = `rgb(${v},${v},${v + 2})`;
      if (compact) dot(12.2 + 7.8 * i, 30 - 1.1 * intensity, 2.2 + 0.44 * intensity, ink);
      else dot(45.5 + 12.3 * i, 20.36 - 1.38 * intensity, 2.95 + 0.55 * intensity, ink);
    }
  }

  // 과반이 없는 순간에도 두 그림이 비치지 않도록 공통 윤곽 하나로 수렴한다.
  function enamel(weights: Weights, mix: number) {
    const blend = (index: number) => {
      let value = 0;
      for (const [glyph, { weight }] of weights) value += weight * profiles[outline(glyph)][index]!;
      return value;
    };
    const channels = [blend(0), blend(1), blend(2)];
    const color = (factor: number) => `rgb(${channels.map(v => Math.min(255, Math.round(v * factor))).join(",")})`;
    const knots = Array.from({ length: 8 }, (_, i): Point => {
      const r = blend(i + 3);
      return [r * Math.sin(i * tau / 8), -r * Math.cos(i * tau / 8)];
    });
    const middle = (i: number): Point => {
      const [x, y] = knots[i]!;
      const [u, v] = knots[(i + 1) % knots.length]!;
      return [(x + u) / 2, (y + v) / 2];
    };
    const contour: Shape = [middle(7)];
    knots.forEach(([x, y], i) => contour.push([x, y, ...middle(i)]));
    c.save();
    c.globalAlpha *= ease(mix * 2.4);
    c.scale(0.88 - 0.21 * mix, 0.88 - 0.13 * mix);
    path(contour, radial(-3, -5, 15, "#fff", color(1.16), color(0.88), color(0.45)), rim, 0.45);
    stroke([[-5.6, -2.4], [-4.2, -5.6, -0.9, -5.8]], shine, 1.06);
    c.restore();
  }

  function cap() {
    c.rotate(-0.085 + 0.025 * wave(3.8));
    path(
      [
        [-8.2, 1.9],
        [-8.6, -0.3, -11, -1.5, -10.7, -4.4],
        [-10.4, -7.6, -4.2, -9, 0, -9.1],
        [5, -9, 10.5, -7.7, 10.8, -4.5],
        [11, -2.1, 8.3, -0.7, 8.1, 1.9],
      ],
      pearl(-3, -7, 10), rim, 0.34,
    );
    stroke([[-9, -5], [-7.2, -7.2, -2, -7.6]], shine, 0.77);
    path(
      [[-8.3, 1.5], [-4, -0.3, 4, -0.3, 8.3, 1.5], [8.4, 5.1], [5.9, 9.6, -5.8, 9.6, -8.4, 5.1]],
      linear(0, 3, 0, 8.7, "#091326", "#344467", "#11213b", "#8192ac"),
    );
    path(
      [[-8.6, 0.3], [-5, -1.8, 5, -1.8, 8.6, 0.3], [8.2, 4.1], [4.5, 2.3, -4.4, 2.3, -8.2, 4.1]],
      linear(-8, 1, 8, 2, "#10213e", "#43567c", "#142440", "#081224", "#253759"),
    );
    stroke([[-7.5, 2.6], [0, 4.9, 7.6, 2.6]], gold(-8, 1, 8, 2), 1.02);
    pin(-7.2, 2.3, 1.01);
    pin(7.2, 2.3, 1.01);
    dot(0, -2.4, 3.56, navy, "#ffe692", 0.5);
    dot(0, -4, 0.67, null, "#ffe392", 0.58);
    stroke([[0, -3.3], [0, -0.4]], "#ffcc57", 0.76);
    stroke([[-1.94, -1.88], [-1.3, -0.58, 0, -0.44], [1.38, -0.61, 1.95, -1.88]], "#ffdb6e", 0.79);
    stroke([[-1.2, -2.77], [1.2, -2.77]], "#ffeaa5", 0.52);
    stroke([[-5.5, 6.1], [-3.8, 7.1, -1.2, 7.05]], rim, 0.5);
  }

  function compass() {
    dot(0, 0.5, 10.35, linear(-7, -8, 7, 10, "#fff0a1", "#f5ba45", "#934d21", "#ffcb6b"));
    dot(0, -0.35, 10.1, gold(-7, -8, 8, 9));
    dot(0, -0.35, 8.92, "#342653", "#653c22", 0.38);
    dot(0, -0.25, 8.14, radial(-3.4, -5, 13.4, "#dec6ff", "#a076f8", "#6842cc", "#3d207d"));
    c.save();
    c.translate(0, -0.25);
    for (let j = 0; j < 16; j++) {
      stroke([[0, -7.67], [0, j % 4 === 0 ? -5.96 : -7.08]], j % 4 === 0 ? "#fff8d3" : rim, j % 4 === 0 ? 0.79 : 0.43);
      c.rotate(tau / 16);
    }
    c.rotate(0.68 + 0.23 * wave(3.25));
    path([[0.45, -6.7], [3, 1.1], [0.45, 7.65], [-2, 1.1]], shade);
    path([[0, -7.37], [2.66, 0.07], [0, 1.23], [-2.66, 0.07]], linear(-2.1, 0, 2.2, 0, "#ffced0", "#ff526a", "#cb153e"));
    path([[0, -7.37], [0, 0], [-2.66, 0.07]], "#ff9399");
    path([[0, 7.4], [2.66, 0], [-2.66, 0]], linear(-2, 0, 2, 0, "#f8f9ff", "#fff", "#92a4d5"));
    dot(0, 0, 1.62, navy);
    pin(0, 0, 1.17);
    c.restore();
    stroke([[-7, -3.17], [-5.8, -6.52, -2.44, -7.29]], shine, 0.85);
  }

  function logbook() {
    c.rotate(-0.065 + 0.025 * wave(3.4));
    path(
      [
        [-11, -6.96],
        [-6, -8.6, 0, -5.8],
        [5.2, -8.4, 11, -6.9],
        [11, 7.9],
        [5.4, 6.6, 1.6, 8.83],
        [-1.6, 8.83],
        [-5.7, 6.8, -11, 7.88],
      ],
      linear(-6, -9, 6, 9, "#aefff6", "#1dd1ce", "#157a9a", "#62d7ef"), rim, 0.38,
    );
    for (const side of [-1, 1]) {
      c.save();
      c.scale(side, 1);
      path(
        [[0, -5.78], [3.7, -8.67, 9.52, -7.56], [9.52, 6.07], [4.66, 5.16, 0, 7.38]],
        linear(0, 0, 10, 0, "#7c969e", "#f7eccf", "#e6d6bc", "#fff5da"),
      );
      path(
        [[0.13, -6.05], [3.28, -8.82, 9.12, -8.06], [9.12, 4.67], [4.54, 3.96, 0.13, 6.48]],
        linear(0, 0, 9, 1, "#b9c2c9", "#fff4d8", "#fffef2", "#f2ebda"),
      );
      for (let j = 0; j < 3; j++) {
        const y = -4.52 + j * 2.72;
        stroke([[2.35, y + 1.05], [4.2, y, j === 2 ? 5.37 : 7.4, y]], j ? "#8799ac" : "#238c9f", j ? 0.62 : 1.05);
      }
      c.restore();
    }
    path(
      [[5.3, -7.8], [7.46, -7.89], [7.46, -0.27], [6.35, -1.31], [5.3, 0.03]],
      linear(5, -7, 7, 0, "#ff8679", "#e43850"),
    );
    stroke([[0, -5.77], [0, 6.97]], "#53628788", 0.6);
  }

  function spyglass() {
    c.rotate(-0.61 + 0.054 * wave(2.82));
    const barrel = (x: number, y: number, a: number, b: number, cols: string[]) =>
      rect(x, y, a, b, 1.05, linear(0, y, 0, y + b, ...cols), shade, 0.25);
    const brass = ["#be712b", "#fff3aa", "#f8b639", "#9f5120", "#ffda69"];
    barrel(-11.8, -2.6, 4.4, 5.2, ["#d9dded", "#344970", "#0c1835", "#65759a"]);
    barrel(-9.6, -2.18, 5.3, 4.36, brass);
    barrel(-6.8, -3.13, 6.4, 6.26, ["#4788ad", "#a5f9ff", "#18a6dc", "#144f8a", "#23a9d2"]);
    barrel(-2.8, -4.09, 10.09, 8.18, ["#1e6a92", "#92f5fd", "#23bfe4", "#126097", "#063565", "#328caa"]);
    barrel(-3.6, -4.18, 1.83, 8.36, brass);
    barrel(4.7, -5.21, 4.14, 10.42, brass);
    oval(8.55, 0, 3.66, 5.21, gold(6, -5, 10, 5));
    oval(8.62, 0.03, 2.98, 4.45, "#122e56");
    oval(8.77, 0.06, 2.53, 3.95, radial(9.91, 2.42, 6.23, "#abfffe", "#22d9fd", "#1186d6", "#123475"));
    oval(8, -1.88, 0.78, 1.24, "#fff");
    dot(9.47, -0.75, 0.41, shine);
    stroke([[-0.82, -2.36], [3.71, -2.36]], shine, 0.67);
  }

  function pennant() {
    c.rotate(0.07);
    const lift = wave(2.18) * 0.63;
    path(
      [
        [-6.6, -7.9],
        [0.9, -11.2, 2, -4.7, 10, -7.66 + lift],
        [6.65, -1.9 + lift],
        [10.6, 3.9 + lift],
        [3.39, 6.78 + lift, 0.08, -0.09, -6.6, 3.62],
      ],
      linear(-4, -8, 6, 5, "#ffac8e", "#ff6159", "#ed2744", "#b51c48"), rim, 0.3,
    );
    path(
      [[-6.6, -7.9], [-3.31, -9.66, -0.52, -8.6, 1.98, -7.58], [1.58, 3.44], [-1.72, 2.19, -3.36, 2.04, -6.6, 3.62]],
      linear(-7, 0, 2, 0, "#d02836", "#ff997d", "#ff554e", "#dc1f38"),
    );
    stroke([[-4.57, -7.64], [-2.66, -8.04, -0.61, -7.35]], shine, 0.59);
    stroke([[-2.36, -5.26], [1.64, -2], [-2.36, 0.08]], "#fff4c7", 1.86);
    rect(-8.16, -8.75, 2.02, 18.97, 0.91, gold(-8.17, 0, -6.01, 0));
    pin(-7.1, -8.72, 1.93);
    rect(-9.49, 7.74, 4.8, 2.33, 1, linear(0, 7.7, 0, 10, "#fff2a8", "#f0a338", "#9a5526"));
  }

  function quill() {
    c.rotate(0.02 + 0.06 * wave(1.93));
    const feather: Shape = [
      [-6.14, 6.33],
      [-6.4, 1.23, -5.28, -1.2],
      [-4, -0.27],
      [-4.17, -3.31],
      [-1.55, -8.4, 9.48, -10.04],
      [9.34, -4.67, 7.76, -1.79],
      [4.48, -1.04],
      [6.77, -0.47],
      [4.7, 3.04, 0.34, 4.51],
      [-1.87, 4.24],
      [-1.3, 5.47],
      [-3.72, 6.22, -6.14, 6.33],
    ];
    path(feather, linear(-4, -6, 6, 4, "#ecffbb", "#84f1ac", "#12b88b", "#036c67"), rim, 0.42);
    path(
      [[-6, 6.29], [1.03, -3.57, 9.34, -9.85], [6.14, -3.98, 1.33, 0.56], [-2.38, 4.69, -6, 6.29]],
      linear(-3, 3, 8, -8, "#07776c", "#36c587", "#c2ff9e"),
    );
    stroke([[-7.66, 8.09], [-4.38, 2.58, 2.3, -4.65, 8, -8.99]], "#fcf9bd", 0.94);
    stroke([[-3.58, 0.72], [-3.11, 1.47, -2.85, 1.7]], shine, 0.45);
    stroke([[-1.5, -4.46], [-1.59, -2.49, -0.74, -0.5]], shine, 0.55);
    path([[-10, 10.16], [-8.91, 5.58], [-6.35, 4.29], [-4.36, 6.3], [-5.58, 8.8]], gold(-10, 6, -5, 9), "#ffda68", 0.24);
    stroke([[-9.88, 10.05], [-7.21, 7.36]], "#704623", 0.44);
    dot(-7.21, 7.36, 0.56, "#6f4525");
  }

  function propeller() {
    c.save();
    c.rotate(time * tau / 5.2);
    for (let i = 0; i < 3; i++) {
      c.rotate(tau / 3);
      path(
        [
          [-1.67, -0.91],
          [-5.1, -5.08, -3.96, -9.7, -0.32, -10.18],
          [3.75, -10.74, 6.05, -8.05, 4.4, -5.44],
          [3.25, -3.5, 1.32, -3.03, 1.43, -1.16],
        ],
        linear(-4, -9, 4, -3, "#fff1a8", "#ffb03e", "#ff6521", "#aa2e19"), rim, 0.29,
      );
      path(
        [[-1.99, -2.31], [-3.73, -6.8, -1.67, -9.63, 1.81, -9.64], [-1.05, -8.34, -1.17, -5.1, -1.99, -2.31]],
        "#fff6b999",
      );
      stroke([[-1.47, -8.94], [0.37, -9.95, 2.5, -9.16]], shine, 0.58);
    }
    c.restore();
    dot(0, 0, 3.86, navy, "#ffdc82", 0.65);
    pin(0, 0, 2.65);
    dot(0, 0, 1.06, "#633622");
  }

  function cargo() {
    c.scale(1, 1 - 0.026 * wave(1.46));
    path(
      [[-9.72, -5.16], [0, -10.1], [9.73, -5.16], [9.73, 5.67], [0, 10.6], [-9.72, 5.67]],
      linear(-7, -10, 5, 9, "#b3a7ff", "#9165ea", "#673da8"), rim, 0.47,
    );
    path([[0, 0.05], [9.73, -5.16], [9.73, 5.67], [0, 10.6]], linear(1, 0, 10, 5, "#542d99", "#6841ab", "#9761d3"));
    path([[-9.72, -5.16], [0, -10.1], [9.73, -5.16], [0, 0.05]], linear(-8, -8, 4, 0, "#f6e0ff", "#c292ff", "#a977e5"));
    stroke([[-9.41, -2.7], [0, 2.35], [9.42, -2.7]], "#3a185b77", 0.82);
    stroke([[-9.41, -3.15], [0, 1.86], [9.42, -3.15]], rim, 0.32);
    for (const side of [-1, 1]) {
      c.save();
      c.scale(side, 1);
      path(
        [[-5.95, -7.99], [-3.65, -8.98], [6.01, -3.17], [3.72, -1.89]],
        linear(-6, -8, 5, -2, "#ffedac", "#ffdc62", "#ffc044"),
      );
      path(
        [[3.72, -1.89], [6.01, -3.17], [6.01, 7.61], [3.72, 8.76]],
        linear(3.72, 0, 6, 0, "#fff2aa", "#ffbd4f", "#e58124"),
      );
      c.restore();
    }
    pin(0, -5.37, 1.4);
  }

  function dispatch() {
    const body: Shape = [
      [-6.2, 5.41],
      [-9.48, 3.98, -10.65, 1.58, -10.65, -1.6],
      [-10.65, -7.11, -6.07, -9.72, 0, -9.72],
      [6.7, -9.72, 10.66, -6.69, 10.66, -1.28],
      [10.66, 4.33, 6.94, 7.23, 1.08, 7.23],
      [-0.32, 7.23, -1.6, 7.02],
      [-3.96, 9.62, -8.85, 10.02],
      [-6.48, 7.8, -6.2, 5.41],
    ];
    path(body, pearl(-3, -6, 14.22), rim, 0.42);
    stroke([[-8.23, -4.82], [-6.32, -8.11, -1.65, -8.22]], "#fff", 0.84);
    stroke([[-5.39, -2.81], [4.72, -2.81]], "#304d75", 1.84);
    stroke([[-5.39, 0.88], [1.22, 0.88]], "#466388", 1.74);
    path(
      [[6.81, -0.39], [7.79, 2.43], [10.66, 3.37], [7.8, 4.35], [6.81, 7.44], [5.85, 4.35], [2.96, 3.37], [5.87, 2.43]],
      gold(4.4, 0.3, 8.51, 6.7), "#fff5c2", 0.37,
    );
  }

  function boat(x: number, y: number, s: number, palette: [string, string, string], phase: number) {
    if (s < 0.006) return;
    c.save();
    c.translate(x, y + 0.36 * s * wave(2.42, phase));
    c.scale(s, s);
    c.rotate(0.045 * wave(2.42, phase));
    const [light, main, dark] = palette;
    path(
      [[-10, 4.25], [10, 4.25], [7.5, 9.17, -0.2, 9.16], [-7.54, 9.16, -10, 4.25]],
      linear(0, 4, 0, 9.7, "#ffffde", main, dark), rim, 0.47,
    );
    stroke([[-8.42, 5.78], [7.67, 5.78]], navy, 0.88);
    stroke([[1, 4.26], [1, -9.83]], "#ffdc83", 1.06);
    path(
      [[-9, 2.65], [-2.96, -1.57, 0.7, -10.23], [-0.74, -2.8, 0.53, 2.65]],
      linear(-7, -6, 1, 3, light, main, dark), light, 0.44,
    );
    path([[2.25, -6.96], [8.22, -0.96, 8.95, 2.65], [2.25, 2.65]], pearl(3.6, -3, 8));
    stroke([[-6.41, 1.24], [-3.02, -2.29, -1.3, -5.47]], shine, 0.72);
    path([[0.73, -10.13], [-3.91, -9.35], [0.73, -7.72]], "#ff886b");
    c.restore();
  }

  // 판단 인원 변화는 같은 편대 안에서 돛배의 위치와 크기만 바꾼다.
  function formation(weights: Weights, fleet: number) {
    const one = (weights.get("one")?.weight ?? 0) / fleet;
    const two = (weights.get("two")?.weight ?? 0) / fleet;
    const three = (weights.get("three")?.weight ?? 0) / fleet;
    boat(-6.58 * three, -3.78 * three, 0.446 * three, ["#ffd5b6", "#ff846d", "#c74246"], 0.45);
    boat(5.03 * two + 6.58 * three, -1.83 * two - 3.78 * three, 0.555 * two + 0.446 * three,
      ["#baffff", "#4cd5ed", "#217be2"], 0.24);
    boat(-5.05 * two, 1.93 * two + 4.16 * three, 0.981 * one + 0.574 * two + 0.535 * three,
      ["#fff5b2", "#ffca44", "#ed781a"], 0);
  }

  const tools: Record<Tool, () => void> = {
    work: cap, think: compass, read: logbook, fetch: spyglass, delegate: pennant,
    edit: quill, run: propeller, compact: cargo, text: dispatch,
  };

  return (weights: Weights, seconds: number, light = false) => {
    time = seconds;
    c.save();
    c.lineCap = "round";
    c.lineJoin = "round";
    capsule(weights, light);
    if (compact) {
      c.translate(20, 14.3 + 0.2 * wave(3.8));
      c.scale(0.76, 0.76);
    } else c.translate(24, 20 + 0.24 * wave(3.8));
    c.save();
    c.translate(0, 9.7);
    c.scale(1, 0.18);
    dot(
      0,
      0,
      10,
      light
        ? radial(0, 0, 10, "#0b122424", "#0b122410", "#0b122400")
        : radial(0, 0, 10, "#0508158a", "#080a1448", "#08091200"),
    );
    c.restore();

    let fleet = 0;
    let peak = 0;
    let tool: Tool = "work";
    for (const [glyph, { weight }] of weights) {
      const kind = outline(glyph);
      if (kind === "boats") fleet += weight;
      else if (weight > peak) {
        peak = weight;
        tool = kind;
      }
    }
    peak = Math.max(peak, fleet);
    const mix = 1 - ease((peak - 0.48) / 0.52);
    if (mix > 0.0001) enamel(weights, mix);
    const detail = ease((peak - 0.5) / 0.41);
    if (detail > 0) {
      c.globalAlpha *= Math.min(1, detail * 1.55);
      const scale = 0.26 + 0.74 * detail;
      c.scale(scale, scale);
      if (fleet > 0.5) formation(weights, fleet);
      else tools[tool]();
    }
    c.restore();
  };
}
