import fs from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { desktopThemeSnapshot } from "../core/host/shell/desktop-contract.js";
import type { ConsoleThemeId } from "../features/settings/host/settings-domain.js";

interface DesktopThemeTokenVector {
  readonly browser: Readonly<Record<string, string>>;
  readonly entryInkAbyss: string;
}

const ALL_THEMES: Record<ConsoleThemeId, true> = { dark: true, light: true };
const THEME_IDS = Object.keys(ALL_THEMES) as ConsoleThemeId[];
const VECTOR_PATH = new URL(
  "../../fleet-protocol/features/settings/shared/vectors/desktop-theme-tokens.json",
  import.meta.url,
);

describe("Desktop theme snapshot contract", () => {
  it("emits the exact browser chrome and entry tokens pinned in the shared theme vector", () => {
    const vectors = JSON.parse(fs.readFileSync(fileURLToPath(VECTOR_PATH), "utf8")) as Record<
      ConsoleThemeId,
      DesktopThemeTokenVector
    >;
    expect(Object.keys(vectors).sort()).toEqual([...THEME_IDS].sort());

    for (const id of THEME_IDS) {
      const snapshot = desktopThemeSnapshot(id);
      const vector = vectors[id];
      expect(snapshot.entry.browser, id).toEqual(vector.browser);
      expect(snapshot.entry.tokens["ink-abyss"], `${id} entry --ink-abyss`).toBe(vector.entryInkAbyss);
      // 진입 화면 바탕과 창 배경은 Windows 캡션 버튼 오버레이(대화 바탕 --canvas-abyss)와 같은 색이어야 경계가 뜨지 않는다.
      expect(snapshot.entry.canvas, `${id} entry.canvas`).toBe(snapshot.titleBarOverlay.color);
    }
  });
});
