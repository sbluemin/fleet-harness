import { afterEach, describe, expect, it } from "vitest";

import { searchPaletteHistory, type HistoryHit } from "../core/client/src/integration/palette-history.js";
import { bindTestStorage, createFakeServerConnection } from "../core/client/src/runtime/fake-slots.js";
import { bindFleetForTest } from "../core/client/src/runtime/fleet.js";
import { createServerStore } from "../core/client/src/runtime/server-store.js";
import { refreshCommodoreList } from "../features/commodore/client/commodore-list.js";
import { refreshTaskforces } from "../features/commodore/client/taskforce/state.js";

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

async function setupMachine(handler: (path: string, body: Record<string, unknown>) => { status?: number; json: unknown }) {
  const boundStorage = bindTestStorage();
  cleanups.push(() => boundStorage.unbind());

  const paths: string[] = [];
  const connection = createFakeServerConnection({
    id: "lead",
    kind: "home",
    status: "open",
    onRequest: (path, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
      paths.push(path);
      if (path === "/api/v1/commodore/list") {
        return new Response(JSON.stringify({
          commodores: [
            { commodoreId: "c1", alias: "Bori", label: "Bori", theaters: [] },
            { commodoreId: "c2", alias: "Haru", label: "Haru", theaters: [] },
          ],
          order: ["c1", "c2"],
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (path === "/api/v1/taskforce/list") {
        return new Response(JSON.stringify({
          taskforces: [
            { id: "tf1", name: "Ops Room", topic: "Ops", members: ["c1", "c2"], createdAt: 1, lastSeq: 2, counts: { person: 1, commodore: 1 } },
          ],
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      const res = handler(path, body);
      return new Response(JSON.stringify(res.json), {
        status: res.status ?? 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  });
  const lead = createServerStore({ connection, screenStorage: boundStorage.storage });
  cleanups.push(bindFleetForTest([lead]));
  await Promise.all([refreshCommodoreList(lead), refreshTaskforces(lead)]);
  paths.length = 0;
  return { lead, paths };
}

describe("searchPaletteHistory", () => {
  it("uses the single server conversation search endpoint when available", async () => {
    const { lead, paths } = await setupMachine((path) => {
      if (path === "/api/v1/conversations/history-search") {
        return {
          json: {
            hits: [
              { id: "c1", kind: "commodore", seq: 14, at: 100, text: "항구 점검 완료", person: false },
              { id: "admiral", kind: "admiral", seq: 5, at: 200, text: "항구 브리핑", person: true },
              { id: "tf1", kind: "taskforce", seq: 2, at: 300, text: "단체방 항구 회의", person: true },
            ],
          },
        };
      }
      return { status: 500, json: { error: "unexpected_call" } };
    });

    const published: HistoryHit[][] = [];
    await searchPaletteHistory(lead, "항구", "Admiral", new AbortController().signal, (hits) => published.push(hits));

    expect(paths).toEqual(["/api/v1/conversations/history-search"]);
    expect(published.at(-1)?.map((h) => `${h.kind}:${h.label}:${h.seq}`)).toEqual([
      "commodore:Bori:14",
      "admiral:Admiral:5",
      "taskforce:Ops Room:2",
    ]);
  });

  it("falls back automatically to legacy per-room transcript endpoints on 404 from an older Core", async () => {
    const { lead, paths } = await setupMachine((path, body) => {
      if (path === "/api/v1/conversations/history-search") {
        return { status: 404, json: { error: "Not found" } };
      }
      if (path === "/api/v1/commodore/transcript") {
        return {
          json: {
            entries: body.commodoreId === "c1"
              ? [{ seq: 9, at: 100, kind: "text", text: "구코어 항구 응답" }]
              : [],
            hasMore: false,
          },
        };
      }
      if (path === "/api/v1/admiral/transcript") {
        return {
          json: {
            entries: [{ seq: 3, at: 200, kind: "message", text: "구코어 제독 항구 질문" }],
            hasMore: false,
          },
        };
      }
      if (path === "/api/v1/taskforce/read") {
        return {
          json: {
            entries: [{ seq: 2, at: 300, speaker: { kind: "person" }, text: "구코어 단체방 항구" }],
            hasMore: false,
          },
        };
      }
      return { status: 404, json: { error: "Not found" } };
    });

    const published: HistoryHit[][] = [];
    await searchPaletteHistory(lead, "항구", "Admiral", new AbortController().signal, (hits) => published.push(hits));

    expect(paths[0]).toBe("/api/v1/conversations/history-search");
    expect(paths).toContain("/api/v1/commodore/transcript");
    expect(paths).toContain("/api/v1/admiral/transcript");
    expect(paths).toContain("/api/v1/taskforce/read");
    expect(published.at(-1)?.map((h) => `${h.kind}:${h.label}:${h.seq}`)).toEqual([
      "commodore:Bori:9",
      "admiral:Admiral:3",
      "taskforce:Ops Room:2",
    ]);
  });
});
