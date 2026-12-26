import { describe, expect, it } from "vitest";
import { mergeCustomColors } from "../shell/palette";

describe("mergeCustomColors", () => {
  it("accepts scheme/background/foreground without surfaces, retains previous surfaces on same scheme, and falls back to background on scheme change", () => {
    const first = mergeCustomColors(null, {
      scheme: "dark",
      background: "#1a1b1c",
      foreground: "#f0f0f0",
    });
    expect(first).toEqual({
      scheme: "dark",
      background: "#1a1b1c",
      foreground: "#f0f0f0",
      bg: "#1a1b1c",
      bgDeep: "#1a1b1c",
      surface: "#1a1b1c",
      scrim: "#1a1b1c",
    });

    const full = mergeCustomColors(first, {
      scheme: "dark",
      background: "#151515",
      foreground: "#f5f5f5",
      bg: "#151515",
      bgDeep: "#0d0d0d",
      surface: "#202020",
      scrim: "#060606",
    });
    expect(full).toEqual({
      scheme: "dark",
      background: "#151515",
      foreground: "#f5f5f5",
      bg: "#151515",
      bgDeep: "#0d0d0d",
      surface: "#202020",
      scrim: "#060606",
    });

    // Surfaces omitted on same scheme -> updates background/foreground, keeps prior surfaces.
    const partialSameScheme = mergeCustomColors(full, {
      scheme: "dark",
      background: "#161616",
      foreground: "#fafafa",
    });
    expect(partialSameScheme).toEqual({
      scheme: "dark",
      background: "#161616",
      foreground: "#fafafa",
      bg: "#151515",
      bgDeep: "#0d0d0d",
      surface: "#202020",
      scrim: "#060606",
    });

    // Surfaces omitted on scheme switch -> falls back to new background rather than stale dark surfaces.
    const partialNewScheme = mergeCustomColors(partialSameScheme, {
      scheme: "light",
      background: "#fcfcfc",
      foreground: "#1c1c1c",
    });
    expect(partialNewScheme).toEqual({
      scheme: "light",
      background: "#fcfcfc",
      foreground: "#1c1c1c",
      bg: "#fcfcfc",
      bgDeep: "#fcfcfc",
      surface: "#fcfcfc",
      scrim: "#fcfcfc",
    });

    // Missing required fields leaves state unchanged.
    expect(mergeCustomColors(partialNewScheme, { scheme: "light", background: "#ffffff" })).toBe(partialNewScheme);
  });
});
