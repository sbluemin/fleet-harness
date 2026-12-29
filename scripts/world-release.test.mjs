import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { runWorldRelease } from "./world-release.mjs";

const REPO = "owner/repo";

/** 스크립트가 쓰는 gh 명령만 흉내 내는 메모리 속 릴리스. */
function fakeGitHub() {
  const releases = [];
  const calls = [];
  const flag = (args, name) => args[args.indexOf(name) + 1];
  const find = (tag) => releases.find((release) => release.tag === tag);
  const gh = (args) => {
    calls.push(args.slice(0, 3).join(" "));
    if (args[0] === "api" && args[1] === "-X") {
      const id = Number(args[3].split("/").at(-1));
      assert.equal(releases.find((release) => release.id === id).draft, true, "only a draft may be deleted");
      releases.splice(releases.findIndex((release) => release.id === id), 1);
      return "";
    }
    if (args[0] === "api") return releases.map(({ tag, draft, id }) => JSON.stringify([tag, draft, id])).join("\n");
    const tag = args[2];
    if (args[1] === "create") {
      assert.ok(args.includes("--draft") && args.includes("--prerelease") && args.includes("--latest=false"));
      releases.push({ tag, draft: true, id: releases.length + 100, assets: new Map() });
    } else if (args[1] === "upload") {
      for (const file of args.filter((arg) => path.isAbsolute(arg))) find(tag).assets.set(path.basename(file), readFileSync(file));
    } else if (args[1] === "edit") {
      assert.ok(args.includes("--latest=false"));
      find(tag).draft = false;
    } else if (args[1] === "download") {
      writeFileSync(flag(args, "--output"), find(tag).assets.get(flag(args, "--pattern")));
    }
    return "";
  };
  return { gh, releases, calls };
}

test("uploads only changed files, skips an unchanged world and gives builds the matching list", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "fleet-world-release-"));
  try {
    const dir = path.join(root, "world");
    mkdirSync(path.join(dir, "common"), { recursive: true });
    const write = (name, text) => writeFileSync(path.join(dir, "common", name), text);
    const github = fakeGitHub();
    github.releases.push({ tag: "v1.0.0", draft: false, id: 1, assets: new Map() }, { tag: "world-v1", draft: true, id: 2, assets: new Map() });
    const run = (...argv) => runWorldRelease([...argv, "--repo", REPO], { gh: github.gh, dir, log: () => {} });
    const published = () => github.releases.filter(({ tag, draft }) => tag.startsWith("world-") && !draft);

    write("well.glb", "well");
    write("bench.glb", "bench");
    assert.throws(() => run("list", "--out", path.join(root, "list.json")), /No published World release/);
    assert.deepEqual(run("publish", "--target", "sha1"), { published: "world-v1" });
    assert.equal(published()[0].assets.size, 3);

    const before = github.calls.length;
    assert.deepEqual(run("publish", "--target", "sha2"), { published: null });
    assert.ok(github.calls.slice(before).every((call) => !/create|upload|edit|-X/.test(call)));

    write("well.glb", "deeper well");
    assert.deepEqual(run("publish", "--target", "sha3"), { published: "world-v2" });
    assert.equal(published().find(({ tag }) => tag === "world-v2").assets.size, 2);

    const out = path.join(root, "list.json");
    assert.deepEqual(run("list", "--out", out), { tag: "world-v2" });
    const { files } = JSON.parse(readFileSync(out, "utf8"));
    assert.equal(files["common/bench.glb"].release, "world-v1");
    assert.equal(files["common/well.glb"].release, "world-v2");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
