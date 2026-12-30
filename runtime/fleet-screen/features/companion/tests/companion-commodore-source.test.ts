import { describe, expect, it, vi } from "vitest";
import { COMMODORE_ROUTES } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import { COMMODORE_CHANNEL } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { SocketLike } from "../../../slots/index.js";
import { createCommodoreFeeds } from "../client/companion-commodore-source.js";
import type { CompanionHostTransport } from "../shared/companion-types.js";

describe("commodore feed", () => {
  it("draws a Commodore whose news arrived before the first list did", async () => {
    let answer = (_: unknown): void => undefined;
    const list = new Promise((resolve) => { answer = resolve; });
    const socket = { readyState: 1, close: () => undefined, onmessage: null, onclose: null, onerror: null } as unknown as SocketLike;
    const feed = createCommodoreFeeds({
      request: async (_connection: string, path: string) => new Response(JSON.stringify(path === COMMODORE_ROUTES.list ? await list : {})),
      openEventsSocket: async () => socket,
    } as unknown as CompanionHostTransport)("home");
    const leave = feed.subscribe({ commodoreId: "c1", changed: () => undefined, spoke: () => undefined, gone: () => undefined });
    await vi.waitFor(() => expect(socket.onmessage).toBeTypeOf("function"));
    const say = (payload: object): void => socket.onmessage?.({ data: JSON.stringify({ event: COMMODORE_CHANNEL, data: { commodoreId: "c1", ...payload } }) } as MessageEvent);
    say({ op: "state", state: { alias: "New name", asks: [] } });
    say({ op: "run", run: "running" });
    answer({ commodores: [{ commodoreId: "c1", alias: "Old name", run: "idle", theaterId: "t1" }] });
    await vi.waitFor(() => expect(feed.row("c1")).toMatchObject({ alias: "New name", run: "running", theaterId: "t1" }));
    leave();
  });
});
