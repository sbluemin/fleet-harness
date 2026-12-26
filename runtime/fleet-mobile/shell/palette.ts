/**
 * Fallback palette for the minimal native shell (boot splash, fatal error, and QR scanner).
 * Values mirror the web `--m-*` tokens until the document reports live colors via `setAppearance`.
 */

export type Scheme = "dark" | "light";

export interface Palette {
  readonly scheme: Scheme;
  readonly bgDeep: string;
  readonly bg: string;
  readonly surface: string;
  readonly text: string;
  readonly textMuted: string;
  readonly inverse: string;
  readonly onInverse: string;
  readonly danger: string;
  readonly scrim: string;
  /** `bg` under `scrim`: fallback bar color while the page dims for a sheet (`chrome: "scrim"`). */
  readonly bgUnderScrim: string;
}

export const PALETTE: Readonly<Record<Scheme, Palette>> = {
  dark: withScrimBar({
    scheme: "dark",
    bgDeep: "#000000",
    bg: "#050505",
    surface: "#2c2c2c",
    text: "#f5f5f5",
    textMuted: "rgba(245,245,245,0.54)",
    inverse: "#f5f5f5",
    onInverse: "#282828",
    danger: "#e66767",
    scrim: "rgba(0,0,0,0.697)",
  }),
  light: withScrimBar({
    scheme: "light",
    bgDeep: "#f5f5f5",
    bg: "#fcfcfc",
    surface: "#ffffff",
    text: "#1c1c1c",
    textMuted: "rgba(28,28,28,0.56)",
    inverse: "#1c1c1c",
    onInverse: "#ffffff",
    danger: "#b8352f",
    scrim: "rgba(0,0,0,0.5)",
  }),
};

function withScrimBar(palette: Omit<Palette, "bgUnderScrim">): Palette {
  return { ...palette, bgUnderScrim: overlay(palette.bg, palette.scrim) };
}

/**
 * Lays an `rgba()` color over an opaque `#rrggbb`, matching the WebView's composited scrim bar.
 */
export function overlay(base: string, rgba: string): string {
  const under = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(base);
  const over = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(rgba);
  if (!under || !over) return base;
  const alpha = Math.round(Number(over[4]) * 255) / 255;
  const channel = (index: number) => {
    const value = Math.round(parseInt(under[index]!, 16) * (1 - alpha) + Number(over[index]) * alpha);
    return value.toString(16).padStart(2, "0");
  };
  return `#${channel(1)}${channel(2)}${channel(3)}`;
}

/** The camera QR scanner stays dark regardless of the app theme. */
export const SCANNER = {
  bg: "#0d0f0e",
  ink: "#f9f9f7",
  caption: "#d7d5ce",
  button: "rgba(255,255,255,0.14)",
  inverseInk: "#151515",
  danger: PALETTE.dark.danger,
} as const;

export interface CustomColors {
  readonly scheme: Scheme;
  readonly background: string;
  readonly foreground: string;
  readonly bg: string;
  readonly bgDeep: string;
  readonly surface: string;
  readonly scrim: string;
}

export interface ColorsEventPayload {
  readonly scheme?: Scheme;
  readonly background?: string;
  readonly foreground?: string;
  readonly bg?: string;
  readonly bgDeep?: string;
  readonly surface?: string;
  readonly scrim?: string;
}

/**
 * Merge a native `colors` event into the shell's active custom colors.
 * Requires only `scheme`, `background`, and `foreground`; when surface tokens are omitted
 * (e.g., screen handoff 8 when scrim could not be resolved), retains the last surface values
 * for the same scheme or falls back to `background`.
 */
export function mergeCustomColors(
  previous: CustomColors | null,
  event: ColorsEventPayload,
): CustomColors | null {
  if (!event.scheme || !event.background || !event.foreground) return previous;
  const reuse = previous && previous.scheme === event.scheme ? previous : null;
  const bg = event.bg ?? reuse?.bg ?? event.background;
  const bgDeep = event.bgDeep ?? reuse?.bgDeep ?? event.background;
  const surface = event.surface ?? reuse?.surface ?? event.background;
  const scrim = event.scrim ?? reuse?.scrim ?? event.background;
  if (
    previous &&
    previous.scheme === event.scheme &&
    previous.background === event.background &&
    previous.foreground === event.foreground &&
    previous.bg === bg &&
    previous.bgDeep === bgDeep &&
    previous.surface === surface &&
    previous.scrim === scrim
  ) {
    return previous;
  }
  return {
    scheme: event.scheme,
    background: event.background,
    foreground: event.foreground,
    bg,
    bgDeep,
    surface,
    scrim,
  };
}
