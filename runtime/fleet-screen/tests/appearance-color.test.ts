// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
  assertValidAppearanceColors,
  cssColorToHex,
  isSrgbHexColor,
  readTokenColorHex,
} from "../core/client/src/runtime/appearance-color.js";
import { createFakeScreenSlots } from "../core/client/src/runtime/fake-slots.js";

describe("appearance-color (ShellSlot.setAppearance sRGB hex contract)", () => {
  afterEach(() => {
    document.documentElement.removeAttribute("style");
  });

  it("normalises hex, rgb/rgba, hsl/hsla, color(), oklch/oklab, and named colours to #rrggbb or #rrggbbaa", () => {
    // Hex forms (#rgb, #rgba, #rrggbb, #rrggbbaa with opaque ff stripped)
    expect(cssColorToHex("#151515")).toBe("#151515");
    expect(cssColorToHex("#ABC")).toBe("#aabbcc");
    expect(cssColorToHex("#0008")).toBe("#00000088");
    expect(cssColorToHex("#112233FF")).toBe("#112233");
    expect(cssColorToHex("#000000b2")).toBe("#000000b2");

    // rgb() & rgba() — legacy comma and CSS Color 4 space/slash (including mobile scrims from theme.css)
    expect(cssColorToHex("rgb(21, 21, 21)")).toBe("#151515");
    expect(cssColorToHex("rgba(255, 128, 0, 0.5)")).toBe("#ff800080");
    expect(cssColorToHex("rgb(0 0 0 / 69.7%)")).toBe("#000000b2");
    expect(cssColorToHex("rgb(0 0 0 / 50%)")).toBe("#00000080");
    expect(cssColorToHex("rgba(100%, 0%, 50%, 1)")).toBe("#ff0080");

    // color() spaces — srgb, srgb-linear, display-p3, xyz-d65
    expect(cssColorToHex("color(srgb 1 0.5 0)")).toBe("#ff8000");
    expect(cssColorToHex("color(srgb 0 0 0 / 0.5)")).toBe("#00000080");
    expect(cssColorToHex("color(srgb-linear 1 1 1)")).toBe("#ffffff");
    expect(cssColorToHex("color(display-p3 0 0 0 / 50%)")).toBe("#00000080");
    expect(cssColorToHex("color(xyz-d65 0.9504559 1 1.0890577)")).toBe("#ffffff");

    // oklch() / oklab() — desktop tokens from theme.css (including translucent scrim)
    expect(cssColorToHex("oklch(100% 0 0)")).toBe("#ffffff");
    expect(cssColorToHex("oklch(0% 0 0 / 69.7%)")).toBe("#000000b2");
    const desktopBg = cssColorToHex("oklch(13% 0.014 245)");
    const desktopScrim = cssColorToHex("oklch(6% 0 0 / 26%)");
    expect(desktopBg).toMatch(/^#[0-9a-f]{6}$/);
    expect(desktopScrim).toMatch(/^#[0-9a-f]{8}$/);
    expect(desktopScrim?.slice(-2)).toBe("42");
    expect(cssColorToHex("oklab(0 0 0 / 0.5)")).toBe("#00000080");

    // hsl() / hsla()
    expect(cssColorToHex("hsl(120, 100%, 50%)")).toBe("#00ff00");
    expect(cssColorToHex("hsla(240 100% 50% / 50%)")).toBe("#0000ff80");

    // Named CSS colours and transparent
    expect(cssColorToHex("white")).toBe("#ffffff");
    expect(cssColorToHex("RebeccaPurple")).toBe("#663399");
    expect(cssColorToHex("slategrey")).toBe("#708090");
    expect(cssColorToHex("transparent")).toBe("#00000000");
  });

  it("returns null for empty, unknown, or malformed colour strings", () => {
    for (const invalid of ["", "   ", "not-a-color", "#12345", "#gggggg", "rgb(0, 0, 0 / 50%)", "inherit", "currentColor"]) {
      expect(cssColorToHex(invalid)).toBeNull();
    }
  });

  it("resolves document custom properties including nested var() references and returns null when unset", () => {
    document.documentElement.style.setProperty("--base-ink", "rgb(28 28 28)");
    document.documentElement.style.setProperty("--alias-ink", "var(--base-ink)");
    document.documentElement.style.setProperty("--fallback-scrim", "var(--missing-token, rgb(0 0 0 / 50%))");
    document.documentElement.style.setProperty("--empty-token", "   ");

    expect(readTokenColorHex("--alias-ink")).toBe("#1c1c1c");
    expect(readTokenColorHex("--fallback-scrim")).toBe("#00000080");
    expect(readTokenColorHex("--empty-token")).toBeNull();
    expect(readTokenColorHex("--never-defined")).toBeNull();
  });

  it("rejects non-hex colours in the fake ShellSlot.setAppearance test double", () => {
    const bundle = createFakeScreenSlots({ connections: [] });
    const valid = {
      scheme: "dark" as const,
      background: "#151515",
      foreground: "#f5f5f5",
      surfaces: {
        bg: "#151515",
        bgDeep: "#111111",
        surface: "#1f1f1f",
        scrim: "#000000b2",
      },
    };
    expect(() => bundle.slots.shell.setAppearance(valid)).not.toThrow();
    expect(() => bundle.slots.shell.setAppearance({ scheme: "light", background: "#fcfcfc", foreground: "#1c1c1c" })).not.toThrow();
    expect(isSrgbHexColor("#151515")).toBe(true);
    expect(isSrgbHexColor("#000000b2")).toBe(true);
    expect(isSrgbHexColor("#fff")).toBe(false);
    expect(isSrgbHexColor("")).toBe(false);

    // Non-hex values in background, foreground, or any surfaces.* must throw so tests fail immediately.
    const badCalls = [
      { ...valid, background: "" },
      { ...valid, background: "rgb(21, 21, 21)" },
      { ...valid, background: "oklch(13% 0.014 245)" },
      { ...valid, background: "black" },
      { ...valid, background: "#151" },
      { ...valid, foreground: "color(srgb 0.96 0.96 0.96)" },
      { ...valid, surfaces: { ...valid.surfaces, scrim: "rgb(0 0 0 / 69.7%)" } },
      { ...valid, surfaces: { ...valid.surfaces, bgDeep: "" } },
    ];
    for (const bad of badCalls) {
      expect(() => bundle.slots.shell.setAppearance(bad)).toThrow(/non-sRGB-hex/i);
      expect(() => assertValidAppearanceColors(bad)).toThrow(/non-sRGB-hex/i);
    }
  });
});
