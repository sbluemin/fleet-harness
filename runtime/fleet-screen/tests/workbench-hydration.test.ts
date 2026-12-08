import { afterEach, expect, it, vi } from "vitest";

import {
  bindActiveServerForTest,
  bindTestStorage,
  createFakeServerConnection,
  type BoundTestStorage,
} from "../core/client/src/runtime/fake-slots.js";
import { createServerStore } from "../core/client/src/runtime/server-store.js";
import * as workbench from "../features/workspace/client/conversation/workbench/workbench-store.js";
import { getContextRailState, revealContextCard, toggleContextCard } from "../features/workspace/client/conversation/context-rail/store.js";
import { EMPTY_WORKBENCH_LAYOUT, sanitizeWorkbenchLayout, workbenchTiles, type WorkbenchLayout, type WorkbenchWrite } from "@fleet-console/protocol/features/workspace/shared/conversation-workbench";

const key = "session:commodore:commodore:owner";
const stored: WorkbenchLayout = {
  ...EMPTY_WORKBENCH_LAYOUT,
  columns: [{ tiles: [
    { id: "wiki", kind: "entry", entryId: "wiki" },
    { id: "objectives", kind: "entry", entryId: "objectives" },
  ], weights: [3, 1] }],
  columnWeights: [1],
  splitRatio: 0.6,
};

let boundStorage: BoundTestStorage | null = null;
let unbindServer: (() => void) | null = null;

function server() {
  let read!: (response: Response) => void;
  const writes: WorkbenchWrite[] = [];
  let saved = stored;
  unbindServer?.();
  boundStorage?.unbind();
  boundStorage = bindTestStorage();
  const conn = createFakeServerConnection({
    id: "srv-workbench-test",
    kind: "home",
    status: "open",
    onRequest: (_path, init) => {
      if (init?.method === "PUT") {
        const write = JSON.parse(String(init.body)) as WorkbenchWrite;
        writes.push(write);
        if (write.key === key) saved = write.layout ?? EMPTY_WORKBENCH_LAYOUT;
        return Promise.resolve(new Response("{}"));
      }
      return new Promise<Response>((resolve) => { read = resolve; });
    },
  });
  const store = createServerStore({ connection: conn, screenStorage: boundStorage.storage });
  const unbind = bindActiveServerForTest(store);
  unbindServer = () => {
    unbind();
    store.dispose();
  };
  return {
    writes,
    async hydrate(ok = true) {
      read(new Response(JSON.stringify({ layouts: { [key]: { layout: saved, updatedAt: 1 } } }), { status: ok ? 200 : 503 }));
      await vi.advanceTimersByTimeAsync(0);
    },
  };
}

afterEach(() => {
  workbench.resetWorkbenchForTest();
  unbindServer?.();
  unbindServer = null;
  boundStorage?.unbind();
  boundStorage = null;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// 서버 작업대의 GET/PUT 경합을 지나지 않는다. 읽기보다 먼저 온 도구 열기·닫기가
// 다른 칸을 영구 삭제하지 않는 저장 무결성 경계를 검증한다.
it("applies startup edits to the saved workbench before persisting, including a reused tool on reload", async () => {
  vi.useFakeTimers();
  const api = server();
  workbench.setWorkbenchConversation(key);
  workbench.loadWorkbenchLayouts();
  workbench.openWorkbenchEntry("commodore");
  workbench.setWorkbenchSplitRatio(0.7);
  workbench.openWorkbenchEntry("wiki");
  workbench.openWorkbenchEntry("quota");
  workbench.closeWorkbenchEntry("quota");
  workbench.setWorkbenchConversation("another-owner");
  workbench.openWorkbenchEntry("wiki");
  await vi.advanceTimersByTimeAsync(1_000);
  workbench.flushWorkbenchSaves();
  expect(api.writes).toEqual([]);

  await api.hydrate();
  expect(workbench.getWorkbenchKey()).toBe("another-owner");
  expect(workbenchTiles(workbench.getWorkbenchLayout())).toMatchObject([{ kind: "entry", entryId: "wiki" }]);
  workbench.setWorkbenchConversation(key);
  const layout = workbench.getWorkbenchLayout();
  expect(workbenchTiles(layout)).toEqual([
    stored.columns[0]!.tiles[0],
    stored.columns[0]!.tiles[1],
    expect.objectContaining({ kind: "entry", entryId: "commodore" }),
  ]);
  expect(layout.columns[0]!.weights).toEqual([3, 1, 2]);
  expect(layout.splitRatio).toBe(0.7);
  workbench.flushWorkbenchSaves();
  expect(api.writes.find((write) => write.key === key)?.layout).toEqual(layout);

  workbench.resetWorkbenchForTest();
  workbench.setWorkbenchConversation(key);
  workbench.loadWorkbenchLayouts();
  workbench.openWorkbenchEntry("commodore");
  await api.hydrate();
  expect(workbench.getWorkbenchLayout()).toEqual(layout);
  expect(workbench.getWorkbenchFocusedTileId()).toBe(workbenchTiles(layout).find((tile) => tile.kind === "entry" && tile.entryId === "commodore")!.id);
});

it("does not overwrite an unread layout after a failed load and retries the pending edits", async () => {
  vi.useFakeTimers();
  const api = server();
  workbench.setWorkbenchConversation(key);
  workbench.loadWorkbenchLayouts();
  workbench.openWorkbenchEntry("commodore");
  await api.hydrate(false);
  await vi.advanceTimersByTimeAsync(1_000);
  workbench.flushWorkbenchSaves();
  expect(api.writes).toEqual([]);

  workbench.loadWorkbenchLayouts();
  await api.hydrate();
  workbench.flushWorkbenchSaves();
  expect(workbenchTiles(api.writes[0]!.layout!)).toEqual([
    ...workbenchTiles(stored),
    expect.objectContaining({ kind: "entry", entryId: "commodore" }),
  ]);
});

// 퇴역 진입점·표면(#2343 Files·Repository·Shell, #2035 Skills, 관측된 "files")은
// 저장된 배치에서 걷어낸다 — 남은 칸이 빈 패널 안내로 그려지지 않게 저장 무결성을 지킨다.
it("drops retired entry and surface tiles from saved layouts", () => {
  const layout = sanitizeWorkbenchLayout({
    columns: [
      { tiles: [
        { id: "r1", kind: "entry", entryId: "codex" },
        { id: "r2", kind: "entry", entryId: "files" },
        { id: "r3", kind: "entry", entryId: "skills" },
      ], weights: [1, 1, 1] },
      { tiles: [
        { id: "r4", kind: "entry", entryId: "file-explorer" },
        { id: "r5", kind: "entry", entryId: "repository" },
        { id: "r6", kind: "entry", entryId: "global-shell" },
      ], weights: [1, 1, 1] },
      { tiles: [
        { id: "r7", kind: "surface", surfaceId: "repository", params: {} },
        { id: "r8", kind: "surface", surfaceId: "shell", params: {} },
        { id: "live", kind: "entry", entryId: "objectives" },
      ], weights: [1, 1, 1] },
    ],
    columnWeights: [1, 1, 1],
    below: { tiles: [{ id: "retired-browser", kind: "browser" }, { id: "live-below", kind: "entry", entryId: "commodore" }], weights: [2, 1] },
    splitRatio: null,
    belowRatio: null,
    expandedTileId: null,
  });
  expect(workbenchTiles(layout!)).toEqual([
    { id: "live", kind: "entry", entryId: "objectives" },
    { id: "live-below", kind: "entry", entryId: "commodore" },
  ]);
});

it("scopes parked rail panes to ServerStore, evicts forgotten conversations, and caps context-rail card memory", () => {
  server();
  workbench.setWorkbenchParkedPanes(key, [{ paneId: "pane-a", params: { tab: "1" } }]);
  expect(workbench.getWorkbenchParkedPanes(key)).toEqual([{ paneId: "pane-a", params: { tab: "1" } }]);
  workbench.setWorkbenchParkedPanes(key, []);
  expect(workbench.getWorkbenchParkedPanes(key)).toBeUndefined();

  workbench.setWorkbenchParkedPanes(key, [{ paneId: "pane-a", params: {} }]);
  workbench.forgetWorkbenchConversation(key);
  expect(workbench.getWorkbenchParkedPanes(key)).toBeUndefined();
  workbench.setWorkbenchParkedPanes(key, [{ paneId: "pane-b", params: {} }]);
  expect(workbench.getWorkbenchParkedPanes(key)).toBeUndefined();

  for (let i = 0; i < 230; i += 1) {
    toggleContextCard(`focus-${i}`, true);
    revealContextCard(`other-${i}`);
  }
  const rail = getContextRailState();
  expect(rail.memory.collapsedFocus).toHaveLength(200);
  expect(rail.memory.collapsedFocus[0]).toBe("focus-30");
  expect(rail.memory.collapsedFocus[199]).toBe("focus-229");
  expect(rail.memory.expandedOthers).toHaveLength(200);
  expect(rail.memory.expandedOthers[0]).toBe("other-30");
  expect(rail.memory.expandedOthers[199]).toBe("other-229");
});
