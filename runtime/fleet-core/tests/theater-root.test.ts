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
