import type { ShellSlot } from "../../../../slots/index.js";

export type ScreenAppearance = Parameters<ShellSlot["setAppearance"]>[0];

const SRGB_HEX_RE = /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i;
const NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
const ANGLE_RE = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(deg|rad|grad|turn)?$/i;

/**
 * 표준 CSS Color 4 이름 색(148개) + `transparent`.
 * 브라우저 DOM에 기대지 않고 Node/jsdom/WebView 어디서나 동일하게 sRGB 16진수로 바꾼다.
 */
const CSS_NAMED_COLORS: Readonly<Record<string, string>> = {
  transparent: "#00000000",
  aliceblue: "#f0f8ff",
  antiquewhite: "#faebd7",
  aqua: "#00ffff",
  aquamarine: "#7fffd4",
  azure: "#f0ffff",
  beige: "#f5f5dc",
  bisque: "#ffe4c4",
  black: "#000000",
  blanchedalmond: "#ffebcd",
  blue: "#0000ff",
  blueviolet: "#8a2be2",
  brown: "#a52a2a",
  burlywood: "#deb887",
  cadetblue: "#5f9ea0",
  chartreuse: "#7fff00",
  chocolate: "#d2691e",
  coral: "#ff7f50",
  cornflowerblue: "#6495ed",
  cornsilk: "#fff8dc",
  crimson: "#dc143c",
  cyan: "#00ffff",
  darkblue: "#00008b",
  darkcyan: "#008b8b",
  darkgoldenrod: "#b8860b",
  darkgray: "#a9a9a9",
  darkgreen: "#006400",
  darkgrey: "#a9a9a9",
  darkkhaki: "#bdb76b",
  darkmagenta: "#8b008b",
  darkolivegreen: "#556b2f",
  darkorange: "#ff8c00",
  darkorchid: "#9932cc",
  darkred: "#8b0000",
  darksalmon: "#e9967a",
  darkseagreen: "#8fbc8f",
  darkslateblue: "#483d8b",
  darkslategray: "#2f4f4f",
  darkslategrey: "#2f4f4f",
  darkturquoise: "#00ced1",
  darkviolet: "#9400d3",
  deeppink: "#ff1493",
  deepskyblue: "#00bfff",
  dimgray: "#696969",
  dimgrey: "#696969",
  dodgerblue: "#1e90ff",
  firebrick: "#b22222",
  floralwhite: "#fffaf0",
  forestgreen: "#228b22",
  fuchsia: "#ff00ff",
  gainsboro: "#dcdcdc",
  ghostwhite: "#f8f8ff",
  gold: "#ffd700",
  goldenrod: "#daa520",
  gray: "#808080",
  green: "#008000",
  greenyellow: "#adff2f",
  grey: "#808080",
  honeydew: "#f0fff0",
  hotpink: "#ff69b4",
  indianred: "#cd5c5c",
  indigo: "#4b0082",
  ivory: "#fffff0",
  khaki: "#f0e68c",
  lavender: "#e6e6fa",
  lavenderblush: "#fff0f5",
  lawngreen: "#7cfc00",
  lemonchiffon: "#fffacd",
  lightblue: "#add8e6",
  lightcoral: "#f08080",
  lightcyan: "#e0ffff",
  lightgoldenrodyellow: "#fafad2",
  lightgray: "#d3d3d3",
  lightgreen: "#90ee90",
  lightgrey: "#d3d3d3",
  lightpink: "#ffb6c1",
  lightsalmon: "#ffa07a",
  lightseagreen: "#20b2aa",
  lightskyblue: "#87cefa",
  lightslategray: "#778899",
  lightslategrey: "#778899",
  lightsteelblue: "#b0c4de",
  lightyellow: "#ffffe0",
  lime: "#00ff00",
  limegreen: "#32cd32",
  linen: "#faf0e6",
  magenta: "#ff00ff",
  maroon: "#800000",
  mediumaquamarine: "#66cdaa",
  mediumblue: "#0000cd",
  mediumorchid: "#ba55d3",
  mediumpurple: "#9370db",
  mediumseagreen: "#3cb371",
  mediumslateblue: "#7b68ee",
  mediumspringgreen: "#00fa9a",
  mediumturquoise: "#48d1cc",
  mediumvioletred: "#c71585",
  midnightblue: "#191970",
  mintcream: "#f5fffa",
  mistyrose: "#ffe4e1",
  moccasin: "#ffe4b5",
  navajowhite: "#ffdead",
  navy: "#000080",
  oldlace: "#fdf5e6",
  olive: "#808000",
  olivedrab: "#6b8e23",
  orange: "#ffa500",
  orangered: "#ff4500",
  orchid: "#da70d6",
  palegoldenrod: "#eee8aa",
  palegreen: "#98fb98",
  paleturquoise: "#afeeee",
  palevioletred: "#db7093",
  papayawhip: "#ffefd5",
  peachpuff: "#ffdab9",
  peru: "#cd853f",
  pink: "#ffc0cb",
  plum: "#dda0dd",
  powderblue: "#b0e0e6",
  purple: "#800080",
  rebeccapurple: "#663399",
  red: "#ff0000",
  rosybrown: "#bc8f8f",
  royalblue: "#4169e1",
  saddlebrown: "#8b4513",
  salmon: "#fa8072",
  sandybrown: "#f4a460",
  seagreen: "#2e8b57",
  seashell: "#fff5ee",
  sienna: "#a0522d",
  silver: "#c0c0c0",
  skyblue: "#87ceeb",
  slateblue: "#6a5acd",
  slategray: "#708090",
  slategrey: "#708090",
  snow: "#fffafa",
  springgreen: "#00ff7f",
  steelblue: "#4682b4",
  tan: "#d2b48c",
  teal: "#008080",
  thistle: "#d8bfd8",
  tomato: "#ff6347",
  turquoise: "#40e0d0",
  violet: "#ee82ee",
  wheat: "#f5deb3",
  white: "#ffffff",
  whitesmoke: "#f5f5f5",
  yellow: "#ffff00",
  yellowgreen: "#9acd32",
};

type Matrix3 = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];

// W3C CSS Color 4 exact matrices
const XYZ_D65_TO_LIN_SRGB: Matrix3 = [
  [3.2409699419045226, -1.537383177570094, -0.4986107602930034],
  [-0.9692436362808796, 1.8759675015077202, 0.04155505740717559],
  [0.05563007969699366, -0.20397695888897652, 1.0569715142428786],
];

const XYZ_D50_TO_XYZ_D65: Matrix3 = [
  [0.9554734527042182, -0.023098536874261423, 0.0632593086610217],
  [-0.028369706963208136, 1.0099954580058226, 0.021041398966943008],
  [0.012314001688319899, -0.020507696433477912, 1.3303659366080753],
];

const LIN_P3_TO_XYZ_D65: Matrix3 = [
  [0.4865709486482162, 0.26566769316909306, 0.1982172852343625],
  [0.2289745640697488, 0.6917385218365064, 0.079286914093745],
  [0, 0.04511338185890264, 1.043944368900976],
];

const LIN_A98_TO_XYZ_D65: Matrix3 = [
  [0.5766690429101305, 0.1855582379065463, 0.1882286462349947],
  [0.29734497525053605, 0.6273635662554661, 0.07529145849399788],
  [0.02703136138641234, 0.07068885253582723, 0.9913375368376388],
];

const LIN_PROPHOTO_TO_XYZ_D50: Matrix3 = [
  [0.7977604896723027, 0.13518583717574031, 0.0313493495815248],
  [0.2880711282292934, 0.7118432178101014, 0.00008565396060525902],
  [0, 0, 0.8251046025104601],
];

const LIN_2020_TO_XYZ_D65: Matrix3 = [
  [0.6369580483012914, 0.14461690358620832, 0.1688809751641721],
  [0.2627002120112671, 0.6779980715188708, 0.05930171646986196],
  [0, 0.028072693049087428, 1.060985057710791],
];

function mul3(m: Matrix3, v: readonly [number, number, number]): [number, number, number] {
  return [
    m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
    m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
    m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
  ];
}

function clamp(value: number, min: number, max: number): number {
  if (value <= min) return min;
  if (value >= max) return max;
  return value;
}

function hexByte(value: number): string {
  return clamp(Math.round(value), 0, 255).toString(16).padStart(2, "0");
}

function formatRgbaHex(r: number, g: number, b: number, alpha: number): string {
  const rHex = hexByte(r);
  const gHex = hexByte(g);
  const bHex = hexByte(b);
  const aByte = clamp(Math.round(clamp(alpha, 0, 1) * 255), 0, 255);
  return aByte >= 255
    ? `#${rHex}${gHex}${bHex}`
    : `#${rHex}${gHex}${bHex}${hexByte(aByte)}`;
}

function linearToSrgbChannel(value: number): number {
  const c = clamp(value, 0, 1);
  return c <= 0.0031308 ? 12.92 * c : 1.055 * (c ** (1 / 2.4)) - 0.055;
}

function srgbToLinearChannel(value: number): number {
  const sign = value < 0 ? -1 : 1;
  const abs = Math.abs(value);
  return sign * (abs <= 0.04045 ? abs / 12.92 : ((abs + 0.055) / 1.055) ** 2.4);
}

function rec2020ToLinearChannel(value: number): number {
  const alpha = 1.09929682680944;
  const beta = 0.018053968510807;
  const sign = value < 0 ? -1 : 1;
  const abs = Math.abs(value);
  return sign * (abs < beta * 4.5 ? abs / 4.5 : ((abs + alpha - 1) / alpha) ** (1 / 0.45));
}

function formatLinearSrgbHex(lin: readonly [number, number, number], alpha: number): string {
  return formatRgbaHex(
    linearToSrgbChannel(lin[0]) * 255,
    linearToSrgbChannel(lin[1]) * 255,
    linearToSrgbChannel(lin[2]) * 255,
    alpha,
  );
}

function parseNumber(token: string): number | null {
  if (!NUMBER_RE.test(token)) return null;
  const parsed = Number(token);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseAlpha(token: string, allowNone: boolean): number | null {
  const lower = token.toLowerCase();
  if (allowNone && lower === "none") return 0;
  if (lower.endsWith("%")) {
    const pct = parseNumber(lower.slice(0, -1));
    return pct === null ? null : clamp(pct / 100, 0, 1);
  }
  const num = parseNumber(lower);
  return num === null ? null : clamp(num, 0, 1);
}

function parseAngleDeg(token: string, allowNone: boolean): number | null {
  const lower = token.toLowerCase();
  if (allowNone && lower === "none") return 0;
  const match = ANGLE_RE.exec(lower);
  if (!match) return null;
  const num = Number(match[1]);
  if (!Number.isFinite(num)) return null;
  const unit = match[2] ?? "deg";
  if (unit === "deg") return num;
  if (unit === "rad") return (num * 180) / Math.PI;
  if (unit === "grad") return num * 0.9;
  if (unit === "turn") return num * 360;
  return null;
}

function parseScaledComponent(token: string, percentScale: number, allowNone: boolean): number | null {
  const lower = token.toLowerCase();
  if (allowNone && lower === "none") return 0;
  if (lower.endsWith("%")) {
    const pct = parseNumber(lower.slice(0, -1));
    return pct === null ? null : (pct / 100) * percentScale;
  }
  return parseNumber(lower);
}

/**
 * 함수형 색 인자를 `(channels, alpha, isLegacyComma)`로 분해한다.
 * CSS Color 4 규칙대로 쉼표 문법과 슬래시 문법의 혼합은 거절한다.
 */
function splitColorFunctionArgs(
  body: string,
  allowLegacyComma: boolean,
): { readonly parts: string[]; readonly alphaToken: string | null; readonly modern: boolean } | null {
  const trimmed = body.trim();
  if (!trimmed) return null;
  if (trimmed.includes(",")) {
    if (!allowLegacyComma || trimmed.includes("/")) return null;
    const rawParts = trimmed.split(",").map((p) => p.trim());
    if (rawParts.some((p) => p.length === 0)) return null;
    if (rawParts.length === 3) return { parts: rawParts, alphaToken: null, modern: false };
    if (rawParts.length === 4) return { parts: rawParts.slice(0, 3), alphaToken: rawParts[3]!, modern: false };
    return null;
  }
  const slashParts = trimmed.split("/");
  if (slashParts.length > 2) return null;
  const parts = slashParts[0]!.trim().split(/\s+/).filter(Boolean);
  if (slashParts.length === 2) {
    const alphaParts = slashParts[1]!.trim().split(/\s+/).filter(Boolean);
    if (alphaParts.length !== 1) return null;
    return { parts, alphaToken: alphaParts[0]!, modern: true };
  }
  return { parts, alphaToken: null, modern: true };
}

function parseRgbFunction(body: string): string | null {
  const split = splitColorFunctionArgs(body, true);
  if (!split || split.parts.length !== 3) return null;
  const r = parseScaledComponent(split.parts[0]!, 255, split.modern);
  const g = parseScaledComponent(split.parts[1]!, 255, split.modern);
  const b = parseScaledComponent(split.parts[2]!, 255, split.modern);
  if (r === null || g === null || b === null) return null;
  const alpha = split.alphaToken === null ? 1 : parseAlpha(split.alphaToken, split.modern);
  if (alpha === null) return null;
  return formatRgbaHex(r, g, b, alpha);
}

function parseHslFunction(body: string): string | null {
  const split = splitColorFunctionArgs(body, true);
  if (!split || split.parts.length !== 3) return null;
  const h = parseAngleDeg(split.parts[0]!, split.modern);
  const s = parseScaledComponent(split.parts[1]!, 100, split.modern);
  const l = parseScaledComponent(split.parts[2]!, 100, split.modern);
  if (h === null || s === null || l === null) return null;
  // 레거시 쉼표 문법에서는 S, L이 반드시 백분율이어야 한다.
  if (!split.modern && (!split.parts[1]!.endsWith("%") || !split.parts[2]!.endsWith("%"))) return null;
  const alpha = split.alphaToken === null ? 1 : parseAlpha(split.alphaToken, split.modern);
  if (alpha === null) return null;

  const hue = ((h % 360) + 360) % 360;
  const sat = clamp(s, 0, 100) / 100;
  const lig = clamp(l, 0, 100) / 100;
  const channel = (n: number): number => {
    const k = (n + hue / 30) % 12;
    const a = sat * Math.min(lig, 1 - lig);
    return lig - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return formatRgbaHex(channel(0) * 255, channel(8) * 255, channel(4) * 255, alpha);
}

function oklabToLinearSrgb(L: number, a: number, b: number): [number, number, number] {
  const l_ = L + 0.3963377773761749 * a + 0.2158037573099136 * b;
  const m_ = L - 0.1055613458156586 * a - 0.0638541728258133 * b;
  const s_ = L - 0.0894841775298119 * a - 1.2914855480194092 * b;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  return [
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ];
}

function parseOklabFunction(body: string): string | null {
  const split = splitColorFunctionArgs(body, false);
  if (!split || split.parts.length !== 3) return null;
  const L = parseScaledComponent(split.parts[0]!, 1, true);
  const a = parseScaledComponent(split.parts[1]!, 0.4, true);
  const b = parseScaledComponent(split.parts[2]!, 0.4, true);
  if (L === null || a === null || b === null) return null;
  const alpha = split.alphaToken === null ? 1 : parseAlpha(split.alphaToken, true);
  if (alpha === null) return null;
  return formatLinearSrgbHex(oklabToLinearSrgb(clamp(L, 0, 1), a, b), alpha);
}

function parseOklchFunction(body: string): string | null {
  const split = splitColorFunctionArgs(body, false);
  if (!split || split.parts.length !== 3) return null;
  const L = parseScaledComponent(split.parts[0]!, 1, true);
  const C = parseScaledComponent(split.parts[1]!, 0.4, true);
  const H = parseAngleDeg(split.parts[2]!, true);
  if (L === null || C === null || H === null) return null;
  const alpha = split.alphaToken === null ? 1 : parseAlpha(split.alphaToken, true);
  if (alpha === null) return null;
  const chroma = Math.max(0, C);
  const rad = (H * Math.PI) / 180;
  return formatLinearSrgbHex(
    oklabToLinearSrgb(clamp(L, 0, 1), chroma * Math.cos(rad), chroma * Math.sin(rad)),
    alpha,
  );
}

function labToLinearSrgb(L: number, a: number, b: number): [number, number, number] {
  const kappa = 24389 / 27;
  const epsilon = 216 / 24389;
  const fy = (L + 16) / 116;
  const fx = a / 500 + fy;
  const fz = fy - b / 200;
  const xr = fx ** 3 > epsilon ? fx ** 3 : (116 * fx - 16) / kappa;
  const yr = L > kappa * epsilon ? ((L + 16) / 116) ** 3 : L / kappa;
  const zr = fz ** 3 > epsilon ? fz ** 3 : (116 * fz - 16) / kappa;
  // CIE D50 white point (CSS Color 4)
  const xyzD50: [number, number, number] = [xr * 0.3457 / 0.3585, yr, zr * (1 - 0.3457 - 0.3585) / 0.3585];
  const xyzD65 = mul3(XYZ_D50_TO_XYZ_D65, xyzD50);
  return mul3(XYZ_D65_TO_LIN_SRGB, xyzD65);
}

function parseLabFunction(body: string): string | null {
  const split = splitColorFunctionArgs(body, false);
  if (!split || split.parts.length !== 3) return null;
  const L = parseScaledComponent(split.parts[0]!, 100, true);
  const a = parseScaledComponent(split.parts[1]!, 125, true);
  const b = parseScaledComponent(split.parts[2]!, 125, true);
  if (L === null || a === null || b === null) return null;
  const alpha = split.alphaToken === null ? 1 : parseAlpha(split.alphaToken, true);
  if (alpha === null) return null;
  return formatLinearSrgbHex(labToLinearSrgb(clamp(L, 0, 100), a, b), alpha);
}

function parseLchFunction(body: string): string | null {
  const split = splitColorFunctionArgs(body, false);
  if (!split || split.parts.length !== 3) return null;
  const L = parseScaledComponent(split.parts[0]!, 100, true);
  const C = parseScaledComponent(split.parts[1]!, 150, true);
  const H = parseAngleDeg(split.parts[2]!, true);
  if (L === null || C === null || H === null) return null;
  const alpha = split.alphaToken === null ? 1 : parseAlpha(split.alphaToken, true);
  if (alpha === null) return null;
  const chroma = Math.max(0, C);
  const rad = (H * Math.PI) / 180;
  return formatLinearSrgbHex(labToLinearSrgb(clamp(L, 0, 100), chroma * Math.cos(rad), chroma * Math.sin(rad)), alpha);
}

function parseColorFunction(body: string): string | null {
  const split = splitColorFunctionArgs(body, false);
  if (!split || split.parts.length !== 4) return null;
  const space = split.parts[0]!.toLowerCase();
  const c1 = parseScaledComponent(split.parts[1]!, 1, true);
  const c2 = parseScaledComponent(split.parts[2]!, 1, true);
  const c3 = parseScaledComponent(split.parts[3]!, 1, true);
  if (c1 === null || c2 === null || c3 === null) return null;
  const alpha = split.alphaToken === null ? 1 : parseAlpha(split.alphaToken, true);
  if (alpha === null) return null;

  if (space === "srgb") {
    return formatRgbaHex(clamp(c1, 0, 1) * 255, clamp(c2, 0, 1) * 255, clamp(c3, 0, 1) * 255, alpha);
  }
  if (space === "srgb-linear") {
    return formatLinearSrgbHex([c1, c2, c3], alpha);
  }
  if (space === "display-p3") {
    const linP3: [number, number, number] = [
      srgbToLinearChannel(c1),
      srgbToLinearChannel(c2),
      srgbToLinearChannel(c3),
    ];
    return formatLinearSrgbHex(mul3(XYZ_D65_TO_LIN_SRGB, mul3(LIN_P3_TO_XYZ_D65, linP3)), alpha);
  }
  if (space === "a98-rgb") {
    const decode = (v: number): number => (v < 0 ? -1 : 1) * (Math.abs(v) ** (563 / 256));
    const linA98: [number, number, number] = [decode(c1), decode(c2), decode(c3)];
    return formatLinearSrgbHex(mul3(XYZ_D65_TO_LIN_SRGB, mul3(LIN_A98_TO_XYZ_D65, linA98)), alpha);
  }
  if (space === "prophoto-rgb") {
    const decode = (v: number): number => {
      const sign = v < 0 ? -1 : 1;
      const abs = Math.abs(v);
      return sign * (abs <= 16 / 512 ? abs / 16 : abs ** 1.8);
    };
    const linPro: [number, number, number] = [decode(c1), decode(c2), decode(c3)];
    const xyzD65 = mul3(XYZ_D50_TO_XYZ_D65, mul3(LIN_PROPHOTO_TO_XYZ_D50, linPro));
    return formatLinearSrgbHex(mul3(XYZ_D65_TO_LIN_SRGB, xyzD65), alpha);
  }
  if (space === "rec2020") {
    const lin2020: [number, number, number] = [
      rec2020ToLinearChannel(c1),
      rec2020ToLinearChannel(c2),
      rec2020ToLinearChannel(c3),
    ];
    return formatLinearSrgbHex(mul3(XYZ_D65_TO_LIN_SRGB, mul3(LIN_2020_TO_XYZ_D65, lin2020)), alpha);
  }
  if (space === "xyz" || space === "xyz-d65") {
    return formatLinearSrgbHex(mul3(XYZ_D65_TO_LIN_SRGB, [c1, c2, c3]), alpha);
  }
  if (space === "xyz-d50") {
    return formatLinearSrgbHex(mul3(XYZ_D65_TO_LIN_SRGB, mul3(XYZ_D50_TO_XYZ_D65, [c1, c2, c3])), alpha);
  }
  return null;
}

function parseHexLiteral(raw: string): string | null {
  if (!raw.startsWith("#")) return null;
  const digits = raw.slice(1).toLowerCase();
  if (!/^[0-9a-f]+$/.test(digits)) return null;
  if (digits.length === 3) {
    const [r, g, b] = digits;
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  if (digits.length === 4) {
    const [r, g, b, a] = digits;
    return a === "f" ? `#${r}${r}${g}${g}${b}${b}` : `#${r}${r}${g}${g}${b}${b}${a}${a}`;
  }
  if (digits.length === 6) {
    return `#${digits}`;
  }
  if (digits.length === 8) {
    return digits.endsWith("ff") ? `#${digits.slice(0, 6)}` : `#${digits}`;
  }
  return null;
}

/**
 * 계약 6.2 `ShellSlot.setAppearance`의 엄격한 sRGB 16진수 형식(`#rrggbb` 또는 `#rrggbbaa`) 검사.
 */
export function isSrgbHexColor(value: string): boolean {
  return typeof value === "string" && SRGB_HEX_RE.test(value);
}

/**
 * 가짜 자리(`fake-slots.ts`)가 `setAppearance`로 받은 모든 색 필드를 검사한다.
 * `#rrggbb`·`#rrggbbaa` 외의 값(빈 문자열, `rgb()`, `oklch()`, 이름 색 등)이 하나라도 있으면 예외를 던진다.
 */
export function assertValidAppearanceColors(appearance: ScreenAppearance): void {
  const check = (field: string, value: string): void => {
    if (!isSrgbHexColor(value)) {
      throw new Error(
        `ShellSlot.setAppearance received non-sRGB-hex colour for "${field}": ${JSON.stringify(value)} (expected #rrggbb or #rrggbbaa)`,
      );
    }
  };
  check("background", appearance.background);
  check("foreground", appearance.foreground);
  if (appearance.surfaces !== undefined) {
    check("surfaces.bg", appearance.surfaces.bg);
    check("surfaces.bgDeep", appearance.surfaces.bgDeep);
    check("surfaces.surface", appearance.surfaces.surface);
    check("surfaces.scrim", appearance.surfaces.scrim);
  }
}

/**
 * CSS 색 문자열(`#hex`, `rgb()`, `rgba()`, `hsl()`, `hsla()`, `color()`, `oklch()`, `oklab()`,
 * `lab()`, `lch()`, 이름 색, `transparent`)을 sRGB 16진수(`#rrggbb` 또는 반투명일 때 `#rrggbbaa`)로 바꾼다.
 * 빈 문자열이거나 해석할 수 없는 값이면 `null`을 돌려준다.
 */
export function cssColorToHex(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("#")) return parseHexLiteral(trimmed);

  const named = CSS_NAMED_COLORS[trimmed.toLowerCase()];
  if (named) return named;

  const openIdx = trimmed.indexOf("(");
  if (openIdx <= 0 || !trimmed.endsWith(")")) return null;
  const fn = trimmed.slice(0, openIdx).trim().toLowerCase();
  const body = trimmed.slice(openIdx + 1, -1);

  if (fn === "rgb" || fn === "rgba") return parseRgbFunction(body);
  if (fn === "hsl" || fn === "hsla") return parseHslFunction(body);
  if (fn === "color") return parseColorFunction(body);
  if (fn === "oklch") return parseOklchFunction(body);
  if (fn === "oklab") return parseOklabFunction(body);
  if (fn === "lab") return parseLabFunction(body);
  if (fn === "lch") return parseLchFunction(body);
  return null;
}

const MAX_VAR_RESOLVE_DEPTH = 8;

function resolveCssVarExpression(raw: string, style: CSSStyleDeclaration, depth = 0): string {
  if (depth >= MAX_VAR_RESOLVE_DEPTH || !raw.includes("var(")) return raw;
  const varMatch = /^var\(\s*(--[a-z0-9_-]+)\s*(?:,\s*([\s\S]+))?\)$/i.exec(raw.trim());
  if (!varMatch) return raw;
  const refName = varMatch[1]!;
  const fallback = varMatch[2]?.trim() ?? "";
  const resolved = style.getPropertyValue(refName).trim();
  if (resolved) return resolveCssVarExpression(resolved, style, depth + 1);
  if (fallback) return resolveCssVarExpression(fallback, style, depth + 1);
  return "";
}

function resolveColorViaDocumentProbe(raw: string, root: HTMLElement): string | null {
  if (typeof window === "undefined" || typeof document === "undefined" || typeof window.getComputedStyle !== "function") {
    return null;
  }
  const probe = document.createElement("span");
  probe.setAttribute("aria-hidden", "true");
  probe.style.position = "fixed";
  probe.style.width = "0";
  probe.style.height = "0";
  probe.style.overflow = "hidden";
  probe.style.pointerEvents = "none";
  probe.style.visibility = "hidden";
  probe.style.color = "";
  probe.style.color = raw;
  // 유효하지 않은 CSS 색 문자열은 브라우저가 버려 빈 문자열로 남긴다(상속 색 오판 방지).
  if (!probe.style.color) return null;

  root.appendChild(probe);
  try {
    const computed = window.getComputedStyle(probe).color.trim();
    return computed ? cssColorToHex(computed) : null;
  } finally {
    probe.remove();
  }
}

/**
 * 문서 루트(`<html>`)의 CSS 토큰(`--m-bg`, `--dialog-scrim` 등)을 읽어
 * 계약 6.2의 sRGB 16진수(`#rrggbb` 또는 `#rrggbbaa`)로 돌려준다.
 * 토큰이 없거나 빈 문자열이거나 유효한 색이 아니면 `null`.
 */
export function readTokenColorHex(name: string, root?: HTMLElement): string | null {
  if (typeof window === "undefined" || typeof document === "undefined" || typeof window.getComputedStyle !== "function") {
    return null;
  }
  const target = root ?? document.documentElement;
  const computed = window.getComputedStyle(target);
  const raw = computed.getPropertyValue(name).trim();
  if (!raw) return null;

  const expanded = resolveCssVarExpression(raw, computed);
  if (!expanded) return null;

  const direct = cssColorToHex(expanded);
  if (direct !== null) return direct;

  // `color-mix(...)`, `light-dark(...)` 등 브라우저가 계산해야 하는 색식은 임시 probe로 해석한다.
  return resolveColorViaDocumentProbe(expanded, target);
}
