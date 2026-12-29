import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { worldAssetFileName, type WorldAssetList, type WorldAssetsStatus } from "@fleet-console/protocol/features/the-world/shared/world-assets";
import { createWorldAssetStore } from "../features/the-world/host/world-assets.js";

const hashOf = (text: string): string => createHash("sha256").update(text).digest("hex");
const listOf = (files: Readonly<Record<string, readonly [text: string, release: string]>>): WorldAssetList => ({
  schema: 1,
  files: Object.fromEntries(Object.entries(files).map(([file, [text, release]]) => [file, { hash: hashOf(text), size: text.length, release }])),
});

describe("월드 파일 보관소", () => {
  const dirs: string[] = [];
  afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

  function setup() {
    const consoleDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-world-assets-"));
    dirs.push(consoleDataDir);
    const published = new Map<string, string>();
    const requests: { readonly url: string; readonly range: string | undefined }[] = [];
    const network = { online: true };
    const publish = (list: WorldAssetList, texts: Readonly<Record<string, string>>): void => {
      for (const [file, text] of Object.entries(texts)) {
        const { hash, release } = list.files[file]!;
        published.set(`https://github.com/sbluemin/fleet-harness/releases/download/${release}/${worldAssetFileName(file, hash)}`, text);
      }
    };
    const open = () => createWorldAssetStore({
      consoleDataDir,
      fetch: async (url, init) => {
        const range = init.headers?.range;
        requests.push({ url, range });
        if (!network.online) throw new TypeError("fetch failed");
        const text = published.get(url);
        if (text === undefined) return new Response(null, { status: 404 });
        const from = range ? Number(/^bytes=(\d+)-$/.exec(range)![1]) : 0;
        return new Response(text.slice(from), { status: range ? 206 : 200 });
      },
    });
    const root = path.join(consoleDataDir, "the-world", "assets");
    const stored = (): string[] => fs.readdirSync(path.join(root, "files")).sort();
    return { open, publish, requests, network, root, stored };
  }

  async function settle(store: ReturnType<typeof createWorldAssetStore>, list: WorldAssetList): Promise<WorldAssetsStatus> {
    let status = store.ensure(list, true);
    while (status.state === "downloading") {
      await new Promise((resolve) => { setTimeout(resolve, 5); });
      status = store.ensure(list, false);
    }
    return status;
  }

  it("처음에는 전부, 업데이트 뒤에는 바뀐 파일만 받고 안 쓰는 파일을 지운다", async () => {
    const { open, publish, requests, stored } = setup();
    const first = listOf({ "common/well.glb": ["well", "world-v1"], "landmarks/maple.glb": ["maple", "world-v1"] });
    publish(first, { "common/well.glb": "well", "landmarks/maple.glb": "maple" });
    expect(await settle(open(), first)).toEqual({ state: "ready" });
    expect(requests).toHaveLength(2);
    expect(await settle(open(), first)).toEqual({ state: "ready" });
    expect(requests).toHaveLength(2);

    const second = listOf({ "common/well.glb": ["well", "world-v1"], "landmarks/maple.glb": ["maple tree", "world-v2"] });
    publish(second, { "landmarks/maple.glb": "maple tree" });
    expect(await settle(open(), second)).toEqual({ state: "ready" });
    expect(requests.slice(2).map(({ url }) => url)).toEqual([expect.stringContaining("/world-v2/")]);
    expect(stored()).toEqual([`${hashOf("well")}.glb`, `${hashOf("maple tree")}.glb`].sort());
  });

  it("끊긴 파일은 이어서 받고, 목록과 다른 내용은 두지 않는다", async () => {
    const { open, publish, requests, root, stored } = setup();
    const list = listOf({ "common/well.glb": ["stone well", "world-v1"] });
    publish(list, { "common/well.glb": "stone well" });
    fs.mkdirSync(path.join(root, "downloading"), { recursive: true });
    fs.writeFileSync(path.join(root, "downloading", `${hashOf("stone well")}.glb`), "stone");
    expect(await settle(open(), list)).toEqual({ state: "ready" });
    expect(requests).toEqual([expect.objectContaining({ range: "bytes=5-" })]);

    const tampered = listOf({ "common/well.glb": ["fresh well", "world-v2"] });
    publish(tampered, { "common/well.glb": "wrong well" });
    expect(await settle(open(), tampered)).toMatchObject({ state: "stale", error: "release" });
    expect(stored()).toEqual([`${hashOf("stone well")}.glb`]);
  });

  it("인터넷이 없으면 전에 받은 월드로 들어가고, 받은 적이 없으면 실패를 알린다", async () => {
    const { open, publish, network, stored } = setup();
    const first = listOf({ "common/well.glb": ["well", "world-v1"] });
    network.online = false;
    expect(await settle(open(), first)).toEqual({ state: "failed", error: "offline" });
    network.online = true;
    publish(first, { "common/well.glb": "well" });
    expect(await settle(open(), first)).toEqual({ state: "ready" });
    network.online = false;
    expect(await settle(open(), first)).toEqual({ state: "ready" });
    const second = listOf({ "common/well.glb": ["new well", "world-v2"] });
    const store = open();
    expect(await settle(store, second)).toEqual({
      state: "stale", error: "offline", substitutes: { "common/well.glb": `${hashOf("well")}.glb` },
    });
    // 옛 파일로 들어온 화면이 열려 있는 동안에는 새 파일을 다 받아도 옛 파일을 남긴다.
    network.online = true;
    publish(second, { "common/well.glb": "new well" });
    expect(await settle(store, second)).toEqual({ state: "ready" });
    expect(stored()).toHaveLength(2);
  });
});
