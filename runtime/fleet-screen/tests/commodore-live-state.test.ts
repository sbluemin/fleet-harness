// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_EXPERIMENT_SETTINGS } from "@fleet-console/protocol/features/settings/shared/experiments";
import { ensureServerSseConnected, resetConsoleChannelsForTest, subscribeLiveConsoleChannel, subscribeLiveConsoleReconnect } from "../core/client/src/integration/objective-records-sse.js";
import { bindTestStorage, createFakeServerConnection, type BoundTestStorage, type FakeServerConnection } from "../core/client/src/runtime/fake-slots.js";
import { bindFleetForTest } from "../core/client/src/runtime/fleet.js";
import { createServerStore, type ServerStore } from "../core/client/src/runtime/server-store.js";
import type { CommodoreClientDeps } from "../features/commodore/client/deps.js";
import { installCommodoreList, readCommodoreList, refreshCommodoreList } from "../features/commodore/client/commodore-list.js";
import { answerCommodoreAsk, installCommodoreState, loadCommodore, loadTranscript, openAsks, readCommodore } from "../features/commodore/client/commodore-state.js";
import { hydrateGlobalSettings } from "../features/settings/client/global-settings-store.js";

/** A Commodore's state as two sources tell it: the answer to a request and the machine's own news. */
describe("a Commodore's live state", () => {
  let storage: BoundTestStorage;
  let connection: FakeServerConnection;
  let server: ServerStore;
  let answer: (path: string, body: Record<string, unknown>) => Response | Promise<Response>;
  const cleanups: (() => void)[] = [];

  const names = new Map<string, string>();
  const view = (commodoreId: string, state: { readonly asks?: readonly object[]; readonly description?: object } = {}) => ({
    commodoreId, theaterIds: ["folder"], enabled: true, active: true, boardReady: true, defaults: {}, run: { phase: "idle", totals: { actions: 0 } }, asks: { open: (state.asks ?? []).filter((ask) => !("settled" in ask)).length, objectives: {} },
    state: { alias: names.get(commodoreId), asks: [], routines: [], theaters: [], ...state },
  });
  const tell = (commodoreId: string, change: string, state: Parameters<typeof view>[1] = {}) =>
    connection.emitEvent("commodore", JSON.stringify({ op: "state", commodoreId, theaterIds: ["folder"], change, state: view(commodoreId, state).state }));
  const asked = (path: string, commodoreId?: string) => connection.requests.filter((request) =>
    request.path === `/api/v1/commodore/${path}` && (commodoreId === undefined || (JSON.parse(String(request.init?.body)) as { commodoreId: string }).commodoreId === commodoreId)).length;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

  beforeEach(async () => {
    storage = bindTestStorage();
    names.clear();
    answer = (path, body) => path.endsWith("/state") ? Response.json(view(body.commodoreId as string)) : Response.json({});
    connection = createFakeServerConnection({
      id: "box", kind: "remote", accessPath: "ssh",
      onRequest: (path, init) => {
        if (path !== "/api/v1/commodore/list") return answer(path, JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        const rows = [...names].map(([commodoreId, alias]) => ({ commodoreId, alias, theaters: [], run: { phase: "idle", totals: { actions: 0 } } }));
        return Response.json({ commodores: rows, order: [...names.keys()] });
      },
    });
    server = createServerStore({ connection, screenStorage: storage.storage });
    const consoleEvents = { subscribe: subscribeLiveConsoleChannel, onReconnect: subscribeLiveConsoleReconnect };
    cleanups.push(() => server.dispose(), bindFleetForTest(server));
    hydrateGlobalSettings({ experiments: { ...DEFAULT_EXPERIMENT_SETTINGS, commodore: true } } as never, server);
    ensureServerSseConnected(server);
    cleanups.push(installCommodoreList(consoleEvents as never), installCommodoreState({ consoleEvents } as unknown as CommodoreClientDeps));
  });

  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    resetConsoleChannelsForTest();
    storage.unbind();
    vi.unstubAllGlobals();
  });

  it("keeps a later decision when the reply to an earlier answer arrives last", async () => {
    names.set("live", "Dawn");
    const questions = ["first", "second", "waiting"];
    const asks = (answered: number) => questions.map((id, at) => ({
      id, at, reason: id, objectiveId: null, questions: [], ...(at < answered ? { settled: { at: 10 + at, by: "human", outcome: "answered" } } : {}),
    }));
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    answer = async (path, body) => {
      if (!path.endsWith("/ask/answer")) return Response.json(view("live", { asks: asks(0) }));
      const answered = questions.indexOf(body.askId as string) + 1;
      const reply = Response.json(view("live", { asks: asks(answered) }));
      tell("live", "asks", { asks: asks(answered) });
      if (body.askId === "first") await held;
      return reply;
    };
    await refreshCommodoreList(server);
    await vi.waitFor(() => expect(openAsks("live", server)).toHaveLength(3));
    const first = answerCommodoreAsk("live", "first", [], server);
    await answerCommodoreAsk("live", "second", [], server);
    await vi.waitFor(() => expect(openAsks("live", server).map(({ id }) => id)).toEqual(["waiting"]));
    release();
    await first;
    await settle();
    expect(openAsks("live", server).map(({ id }) => id)).toEqual(["waiting"]);
    expect(readCommodore("live", server).view?.asks.open).toBe(1);
  });

  it("folds news that lands during a read into one more read, and reads the list again only for what the list shows", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let description = "before";
    answer = async (path, body) => {
      const first = asked("state") === 1;
      if (path.endsWith("/state") && first) await held;
      return Response.json(view(body.commodoreId as string, { description: { text: description } }));
    };
    names.set("live", "Dawn");
    await refreshCommodoreList(server);
    await vi.waitFor(() => expect(asked("state", "live")).toBe(1));
    description = "after";
    for (const change of ["asks", "description", "plugins"]) tell("live", change);
    await settle();
    expect(asked("state", "live")).toBe(1);
    release();
    await vi.waitFor(() => expect(readCommodore("live", server).view?.state.description).toEqual({ text: "after" }));
    await settle();
    expect(asked("state", "live")).toBe(2);

    const lists = asked("list");
    tell("live", "description", { description: { text: "told" } });
    await vi.waitFor(() => expect(readCommodore("live", server).view?.state.description).toEqual({ text: "told" }));
    expect(asked("list")).toBe(lists);
    names.set("live", "Dusk");
    tell("live", "alias");
    await vi.waitFor(() => expect(readCommodoreList(server)[0]?.alias).toBe("Dusk"));
    expect(asked("list")).toBe(lists + 1);
  });

  it("keeps the Admiral's exchanges apart from the person's record, on the machine the Commodore lives on", async () => {
    const lead = createServerStore({ connection: createFakeServerConnection({ id: "home", kind: "home", onRequest: () => Response.json({}) }), screenStorage: storage.storage });
    cleanups.push(() => lead.dispose(), bindFleetForTest([lead, server]));
    names.set("live", "Dawn");
    const entries = [{ seq: 1, at: 1, kind: "message", text: "hello" }];
    answer = (path) => Response.json(path.endsWith("/transcript")
      ? { entries, admiral: [{ seq: 2, at: 2, id: "d1", kind: "request", text: "from the Admiral" }], hasMore: false, clearedThrough: 0 } : view("live"));
    await refreshCommodoreList(server);
    await loadTranscript("live");
    connection.emitEvent("commodore", JSON.stringify({ op: "admiral", commodoreId: "live", theaterIds: ["folder"], line: { seq: 3, at: 3, id: "d1", kind: "turn" } }));
    await vi.waitFor(() => expect(readCommodore("live", server).admiral.map(({ kind }) => kind)).toEqual(["request", "turn"]));
    expect(readCommodore("live", server).entries).toEqual(entries);
    expect(readCommodore("live", lead).admiral).toEqual([]);
    expect(asked("transcript", "live")).toBe(1);
  });

  it("forgets a Commodore the machine no longer has, and asks nothing about it after the line comes back", async () => {
    names.set("live", "Dawn").set("deleted", "Gone").set("missing", "Lost");
    await refreshCommodoreList(server);
    await vi.waitFor(() => expect(["live", "deleted", "missing"].every((id) => readCommodore(id, server).view)).toBe(true));
    answer = (path, body) => body.commodoreId === "missing" ? Response.json({ error: "unknown_commodore" }, { status: 404 }) : Response.json(view(body.commodoreId as string));
    await loadCommodore("missing", true, server);
    expect(readCommodore("missing", server).view).toBeNull();

    // It was deleted while the line was down, so its removal was never told.
    names.delete("deleted");
    names.delete("missing");
    const [stream] = [...connection.openStreams];
    stream!.state.set("connecting");
    const before = { live: asked("state", "live"), deleted: asked("state", "deleted"), missing: asked("state", "missing") };
    stream!.state.set("open");
    await vi.waitFor(() => expect(asked("state", "live")).toBe(before.live + 1));
    await settle();
    expect(readCommodore("deleted", server).view).toBeNull();
    expect(asked("state", "deleted")).toBe(before.deleted);
    expect(asked("state", "missing")).toBe(before.missing);
    expect(asked("state", "live")).toBe(before.live + 1);
  });
});
