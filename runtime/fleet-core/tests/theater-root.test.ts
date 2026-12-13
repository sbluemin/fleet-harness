import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { inspectChatFile, resolveChatRoot } from "../features/workspace/host/chat-file.js";
import { resolveTheaterRoot } from "../features/workspace/host/theaters/theater-domain.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("Theater root resolver", () => {
  it("returns the canonical real directory", async () => {
    const root = makeRoot();
    const alias = `${root}-alias`;
    fs.symlinkSync(root, alias);
    tempDirs.push(alias);
    await expect(resolveTheaterRoot(alias)).resolves.toEqual({ realRoot: fs.realpathSync(root) });
  });

  it("fails closed for missing and non-directory roots", async () => {
    const root = makeRoot();
    await expect(resolveTheaterRoot(path.join(root, "missing"))).rejects.toMatchObject({ code: "not_found" });
    const file = path.join(root, "file");
    fs.writeFileSync(file, "x");
    await expect(resolveTheaterRoot(file)).rejects.toMatchObject({ code: "invalid_path" });
  });
});

function makeRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-theater-root-"));
  tempDirs.push(root);
  return root;
}

it("previews only bounded regular files inside the real Theater, without sending document paths remotely", () => {
  const root = fs.realpathSync.native(makeRoot());
  const outside = fs.realpathSync.native(makeRoot());
  fs.writeFileSync(path.join(outside, "private.txt"), "outside");
  fs.symlinkSync(outside, path.join(root, "escape"), "junction");
  const paths = {
    listCommodoreTheaters: () => [{ id: "a" }, { id: "b" }],
    resolveCommodoreTheaterPath: (_owner: string, id: string) => id === "a" ? root : outside,
  } as unknown as Parameters<typeof resolveChatRoot>[0];
  expect(resolveChatRoot(paths, { commodoreId: "owner", theaterId: "a" }, "doc.pdf")).toBeNull();
  expect(resolveChatRoot(paths, { commodoreId: "owner" }, path.join(root, "doc.pdf"))).toBe(root);
  const inspect = (name: string) => inspectChatFile(root, name, false);
  for (const file of [path.relative(root, path.join(outside, "private.txt")), "escape/private.txt", path.join(outside, "private.txt")]) {
    expect(inspect(file)).toEqual({ kind: "error", reason: "outside_theater" });
  }
  expect(inspect(".")).toMatchObject({ reason: "unsupported" });
  expect(inspect("missing.txt")).toMatchObject({ reason: "not_found" });
  fs.writeFileSync(path.join(root, "doc.pdf"), "%PDF");
  expect(inspect("doc.pdf")).toEqual({ kind: "document" });
  expect(inspectChatFile(root, "doc.pdf", true)).toEqual({ kind: "document", canonicalPath: path.join(root, "doc.pdf") });
  fs.writeFileSync(path.join(root, "drawing.svg"), "<svg/>");
  expect(inspect("drawing.svg")).toEqual({ kind: "text", text: "<svg/>" });
  fs.writeFileSync(path.join(root, "image.png"), "image");
  expect(inspect("image.png")).toMatchObject({ kind: "image", mime: "image/png" });
  fs.writeFileSync(path.join(root, "script.sh"), Buffer.from([0, 1]));
  expect(inspect("script.sh")).toMatchObject({ reason: "unsupported" });
  fs.truncateSync(path.join(root, "script.sh"), 1024 * 1024 + 1);
  expect(inspect("script.sh")).toMatchObject({ reason: "too_large" });
});

it("resolves Commander project links from the owned Theater, not the Objective metadata directory", () => {
  const home = fs.realpathSync.native(makeRoot());
  const cwd = path.join(home, "commodore", "owner", "objectives");
  const project = path.join(home, "Alpha");
  const extra = path.join(home, "Granted");
  const unrelated = path.join(home, "Beta");
  for (const dir of [cwd, project, extra, unrelated]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(project, "view.tsx"), "project");
  fs.writeFileSync(path.join(cwd, "view.tsx"), "metadata");
  const paths = {
    resolveObjectiveOwner: (id: string) => id === "obj" ? "owner" : null,
    resolveObjectivePath: () => cwd,
    resolveObjectiveTheaterId: () => "alpha",
    resolveCommodoreTheaterPath: (owner: string, id: string) => owner === "owner" && id === "alpha" ? project : null,
    resolveObjectiveAdditionalDirectories: () => [extra],
  } as unknown as Parameters<typeof resolveChatRoot>[0];
  const source = { objectiveId: "obj" };
  const resolve = (file: string) => resolveChatRoot(paths, source, file);
  for (const file of ["view.tsx", path.join(project, "view.tsx")]) {
    expect(inspectChatFile(resolve(file)!, file, false)).toEqual({ kind: "text", text: "project" });
  }
  expect(resolve(path.join(cwd, "view.tsx"))).toBe(cwd);
  expect(resolve(path.join(extra, "view.tsx"))).toBe(extra);
  expect(resolve(path.join(unrelated, "view.tsx"))).toBeNull();
  expect(resolve(path.join(home, "private.txt"))).toBeNull();
  expect(resolveChatRoot(paths, { ...source, commodoreId: "other" }, "view.tsx")).toBeNull();
  expect(resolveChatRoot(paths, { ...source, theaterId: "beta" }, "view.tsx")).toBeNull();
  expect(resolveChatRoot({ ...paths, resolveObjectiveTheaterId: () => null }, source, "view.tsx")).toBe(cwd);
});
