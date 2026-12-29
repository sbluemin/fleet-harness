import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { commodoreIdOfAvatarKey, COMPANION_APPEARANCE_INVALIDATED_HEADER, mongleVoiceOf } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { createAvatarRouter, createAvatarStore, type AvatarChange } from "../features/workspace/host/avatars.js";

/**
 * 몽글 아바타 책의 저장 무결성 — 공개 라우트 하나에서 본다.
 * 처음 배정(claim)은 비어 있는 키만 받아 이미 고른 모습을 덮지 않고, 편집(set)은 처음 뽑힌 베이스(origin)를 지키며,
 * 손상된 파일·항목과 잘못된 쓰기·권한 없는 쓰기는 책을 바꾸지 않는다.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function harness(options: {
  readonly authorized?: boolean;
  readonly canWrite?: (key: string) => boolean;
  readonly afterWrite?: (change: AvatarChange) => void;
  readonly onCommodoreChanged?: () => void;
} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-avatars-"));
  dirs.push(dir);
  const store = createAvatarStore(() => path.join(dir, "avatars.json"));
  let body: unknown = null;
  const writes: { status: number; body: unknown; headers: ReadonlyMap<string, string> }[] = [];
  let currentHeaders = new Map<string, string>();
  const router = createAvatarRouter({
    store,
    ...(options.canWrite ? { canWrite: options.canWrite } : {}),
    ...(options.afterWrite ? { afterWrite: options.afterWrite } : {}),
    ...(options.onCommodoreChanged ? { onCommodoreChanged: options.onCommodoreChanged } : {}),
    isAuthorized: () => options.authorized !== false,
    readJsonBody: async <T,>() => body as T,
    writeJson: (_res, status, payload) => { writes.push({ status, body: payload, headers: currentHeaders }); },
  });
  const call = async (method: "GET" | "PUT", next?: unknown) => {
    body = next ?? null;
    currentHeaders = new Map<string, string>();
    const req = { method, headers: { "content-type": "application/json" } } as unknown as http.IncomingMessage;
    const res = {
      setHeader(name: string, value: string) {
        currentHeaders.set(name.toLowerCase(), value);
      },
    } as unknown as http.ServerResponse;
    await router({ req, res, pathname: "/api/v1/avatars" });
    return writes.at(-1)!;
  };
  return { dir, store, call };
}

describe("avatar store", () => {
  it("claims only empty keys and keeps the first draw when an avatar is edited", async () => {
    const { call } = harness();
    await call("PUT", { mode: "claim", entries: [{ key: "theater:t1", base: 3 }, { key: "objective:o1", base: 7 }] });
    // 늦게 닿은 다른 창의 배정은 이미 있는 키를 덮지 못한다.
    const late = await call("PUT", { mode: "claim", entries: [{ key: "objective:o1", base: 12 }, { key: "objective:o2", base: 12 }] });
    expect(late.body).toEqual({ avatars: {
      "theater:t1": { base: 3, tone: null, origin: 3 },
      "objective:o1": { base: 7, tone: null, origin: 7 },
      "objective:o2": { base: 12, tone: null, origin: 12 },
    } });
    const edited = await call("PUT", { mode: "set", key: "objective:o1", base: 9, tone: "rose" });
    expect((edited.body as { avatars: Record<string, unknown> }).avatars["objective:o1"]).toEqual({ base: 9, tone: "rose", origin: 7 });
  });

  it("takes the promoted commodores only on a commodore key and locks their signature color", async () => {
    const { dir, call } = harness();
    const key = "theater:commodore:c1";
    await call("PUT", { mode: "claim", entries: [{ key, base: 4 }] });
    // 진급 캐릭터는 사령관 키에서만 서고, 보낸 색과 상관없이 색은 시그니처(null)로 굳으며 origin 은 처음 뽑힌 몽글이다.
    const promoted = await call("PUT", { mode: "set", key, base: 16, tone: "rose" });
    expect((promoted.body as { avatars: Record<string, unknown> }).avatars[key]).toEqual({ base: 16, tone: null, origin: 4 });
    expect((await call("PUT", { mode: "set", key: "objective:o1", base: 17, tone: null })).status).toBe(400);
    expect((await call("PUT", { mode: "claim", entries: [{ key: "theater:commodore:c2", base: 18 }] })).status).toBe(400);
    // 손으로 고친 파일에서 사령관이 아닌 키의 진급 항목은 버려진다.
    fs.writeFileSync(path.join(dir, "avatars.json"), JSON.stringify({ version: 1, avatars: { [key]: { base: 18, tone: "rose", origin: 17 }, "objective:o1": { base: 16, tone: null, origin: 16 } } }));
    expect((await call("GET")).body).toEqual({ avatars: { [key]: { base: 18, tone: null, origin: expect.any(Number) } } });
  });

  it("refuses malformed and unauthorized writes and reads a damaged book as empty entries", async () => {
    const { dir, call } = harness();
    expect((await call("PUT", { mode: "set", key: "objective:o1", base: 16, tone: null })).status).toBe(400);
    expect((await call("PUT", { mode: "set", key: "../escape", base: 1, tone: null })).status).toBe(400);
    expect((await call("PUT", { mode: "claim", entries: [] })).status).toBe(400);
    fs.writeFileSync(path.join(dir, "avatars.json"), JSON.stringify({ version: 1, avatars: { "objective:ok": { base: 2, tone: "sepia", origin: 99 }, "bogus key": { base: 1 }, "objective:bad": { base: 0 } } }));
    expect((await call("GET")).body).toEqual({ avatars: { "objective:ok": { base: 2, tone: null, origin: 2 } } });

    const readonly = harness({ authorized: false });
    expect((await readonly.call("PUT", { mode: "claim", entries: [{ key: "objective:o1", base: 1 }] })).status).toBe(401);
    expect((await readonly.call("GET")).body).toEqual({ avatars: {} });
  });

  it("marks companion appearance invalidation header and fires onCommodoreChanged ONLY when a commodore avatar actually changes", async () => {
    const headerKey = COMPANION_APPEARANCE_INVALIDATED_HEADER.toLowerCase();
    let commodoreChanges = 0;
    const { call } = harness({
      canWrite: (key) => key !== "theater:commodore:blocked",
      onCommodoreChanged: () => { commodoreChanges += 1; },
    });

    // Filtered claim that writes nothing still returns 200, MUST NOT emit header or callback.
    const filteredClaim = await call("PUT", {
      mode: "claim",
      entries: [{ key: "theater:commodore:blocked", base: 2 }],
    });
    expect(filteredClaim.status).toBe(200);
    expect(filteredClaim.headers.get(headerKey)).toBeUndefined();
    expect(commodoreChanges).toBe(0);

    // New writable commodore claim writes to store -> emits "avatars" and fires callback.
    const newClaim = await call("PUT", {
      mode: "claim",
      entries: [{ key: "theater:commodore:c1", base: 4 }],
    });
    expect(newClaim.status).toBe(200);
    expect(newClaim.headers.get(headerKey)).toBe("avatars");
    expect(commodoreChanges).toBe(1);

    // Duplicate commodore claim (even alongside a new objective claim that DOES write) -> MUST NOT emit header or callback.
    const dupClaim = await call("PUT", {
      mode: "claim",
      entries: [
        { key: "theater:commodore:c1", base: 9 },
        { key: "objective:o1", base: 5 },
      ],
    });
    expect(dupClaim.status).toBe(200);
    expect(dupClaim.headers.get(headerKey)).toBeUndefined();
    expect(commodoreChanges).toBe(1);

    // Same-value set on commodore -> no-op write, MUST NOT emit header or callback.
    const sameSet = await call("PUT", {
      mode: "set",
      key: "theater:commodore:c1",
      base: 4,
      tone: null,
    });
    expect(sameSet.status).toBe(200);
    expect(sameSet.headers.get(headerKey)).toBeUndefined();
    expect(commodoreChanges).toBe(1);

    // Actual set change on commodore -> emits "avatars" and fires callback.
    const changedSet = await call("PUT", {
      mode: "set",
      key: "theater:commodore:c1",
      base: 17,
      tone: null,
    });
    expect(changedSet.status).toBe(200);
    expect(changedSet.headers.get(headerKey)).toBe("avatars");
    expect(commodoreChanges).toBe(2);

    // Non-commodore set -> MUST NOT emit header or callback.
    const nonCommodoreSet = await call("PUT", {
      mode: "set",
      key: "objective:o1",
      base: 8,
      tone: "teal",
    });
    expect(nonCommodoreSet.status).toBe(200);
    expect(nonCommodoreSet.headers.get(headerKey)).toBeUndefined();
    expect(commodoreChanges).toBe(2);

    // Failed writes (404 owner unavailable, 400 malformed, 401 unauthorized) & GET -> MUST NOT emit header.
    const blockedSet = await call("PUT", {
      mode: "set",
      key: "theater:commodore:blocked",
      base: 3,
      tone: null,
    });
    expect(blockedSet.status).toBe(404);
    expect(blockedSet.headers.get(headerKey)).toBeUndefined();

    const invalidSet = await call("PUT", { mode: "set", key: "theater:commodore:c1", base: 99, tone: null });
    expect(invalidSet.status).toBe(400);
    expect(invalidSet.headers.get(headerKey)).toBeUndefined();

    const readRes = await call("GET");
    expect(readRes.status).toBe(200);
    expect(readRes.headers.get(headerKey)).toBeUndefined();

    const readonly = harness({ authorized: false });
    const unauth = await readonly.call("PUT", {
      mode: "set",
      key: "theater:commodore:c1",
      base: 2,
      tone: null,
    });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get(headerKey)).toBeUndefined();
  });

  it("reports before/after on set via afterWrite so voice rotation triggers only when a commodore voice changes", async () => {
    const changes: AvatarChange[] = [];
    const rotated: string[] = [];
    const { call } = harness({
      afterWrite: (change) => {
        changes.push(change);
        const commodoreId = commodoreIdOfAvatarKey(change.key);
        if (commodoreId === null || (change.before ? mongleVoiceOf(change.before.base) : null) === mongleVoiceOf(change.after.base)) return;
        rotated.push(commodoreId);
      },
    });
    const key = "theater:commodore:c1";

    // claim 은 set 이 아니므로 afterWrite 를 부르지 않는다.
    await call("PUT", { mode: "claim", entries: [{ key, base: 4 }] });
    expect(changes).toHaveLength(0);
    expect(rotated).toEqual([]);

    // 일반 몽글끼리 변경 — afterWrite 는 호출되지만 말투가 그대로(null -> null)라 교대하지 않는다.
    await call("PUT", { mode: "set", key, base: 9, tone: "teal" });
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ key, before: { base: 4 }, after: { base: 9 } });
    expect(rotated).toEqual([]);

    // 일반 -> 진급(토리) — 말투 변경(null -> tori)이라 교대한다.
    await call("PUT", { mode: "set", key, base: 16, tone: null });
    expect(rotated).toEqual(["c1"]);

    // 같은 진급 값 재저장 — 실제 쓰기가 없으므로 afterWrite 가 불리지 않는다.
    await call("PUT", { mode: "set", key, base: 16, tone: null });
    expect(changes).toHaveLength(2);
    expect(rotated).toEqual(["c1"]);

    // 진급 -> 다른 진급(보리) 및 진급 -> 일반 — 둘 다 말투 변경이라 교대한다.
    await call("PUT", { mode: "set", key, base: 17, tone: null });
    await call("PUT", { mode: "set", key, base: 5, tone: null });
    expect(rotated).toEqual(["c1", "c1", "c1"]);

    // 사령관이 아닌 키 — 교대하지 않는다.
    await call("PUT", { mode: "set", key: "objective:o1", base: 6, tone: null });
    expect(rotated).toEqual(["c1", "c1", "c1"]);
  });
});
