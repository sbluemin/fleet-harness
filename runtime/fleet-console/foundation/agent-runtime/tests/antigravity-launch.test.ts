import { describe, expect, it } from "vitest";

import { agyCandidates } from "../src/antigravity/index.js";

describe("Antigravity launch on Windows", () => {
  it("finds the official install after a stale PATH, before the legacy home fallback", () => {
    expect(agyCandidates({
      platform: "win32",
      env: { Path: "C:\\Windows\\System32", LOCALAPPDATA: "D:\\Local App Data", USERPROFILE: "C:\\Users\\tester" },
    })).toEqual([
      "agy",
      "D:\\Local App Data\\agy\\bin\\agy.exe",
      "C:\\Users\\tester\\.local\\bin\\agy.exe",
      "C:\\Users\\tester\\.local\\bin\\agy.cmd",
    ]);
  });
});
