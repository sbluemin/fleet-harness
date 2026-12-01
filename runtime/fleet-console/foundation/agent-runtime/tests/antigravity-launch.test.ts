import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

import { locateAgyExecutable } from "../src/antigravity/index.js";

it.runIf(process.platform === "win32")("resolves the official Antigravity install when Windows PATH is stale", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "fleet-agy-locate-"));
  try {
    const localAppData = path.join(root, "Local App Data");
    const installed = path.join(localAppData, "agy", "bin", "agy.exe");
    const stalePath = path.join(root, "old PATH");
    mkdirSync(stalePath);
    mkdirSync(path.dirname(installed), { recursive: true });
    writeFileSync(installed, "");

    expect(locateAgyExecutable({ env: { Path: stalePath, LOCALAPPDATA: localAppData } }))
      .toEqual({ command: installed, prefixArgs: [] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
