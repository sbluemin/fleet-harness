import { describe, expect, it, vi } from "vitest";
import { COMMODORE_ROUTES } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import { COMMODORE_CHANNEL, type CommodoreTranscriptEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { SocketLike } from "../../../slots/index.js";
import { createCommodoreFeeds, createCommodoreSpeechReader } from "../client/companion-commodore-source.js";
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

describe("commodore speech", () => {
  type Input = { readonly [Kind in CommodoreTranscriptEntry["kind"]]: Omit<Extract<CommodoreTranscriptEntry, { kind: Kind }>, "seq" | "at"> }[CommodoreTranscriptEntry["kind"]];
  const listen = () => {
    const read = createCommodoreSpeechReader();
    let seq = 0;
    return (...entries: readonly Input[]) => entries.flatMap((entry) => read({ ...entry, seq: seq += 1, at: seq } as CommodoreTranscriptEntry) ?? []);
  };
  const report = (turnId: string, text: string) => ({ kind: "text", turnId, source: "wake", threadObjectiveId: "o1", text, report: { blockId: text, objectives: [{ id: "o1", title: "Goal" }] } }) as const;
  const wake = (turnId: string) => ({ kind: "wake", turnId, source: "wake", threadObjectiveId: "o1", reasons: [] }) as const;
  const end = (turnId: string, source: "wake" | "human") => ({ kind: "result", turnId, source, outcome: "ok", actions: 0 }) as unknown as Input;

  it("relays an objective report without taking it for the answer the person is waiting for", () => {
    const hear = listen();
    expect(hear({ kind: "message", text: "From the objective", threadObjectiveId: "o1" })).toEqual([]);
    expect(hear({ kind: "message", text: "Question" })).toEqual([{ kind: "said", text: "Question" }]);
    expect(hear(wake("t1"), report("t1", "First"), report("t1", "Second"), end("t1", "wake"))).toEqual([{ kind: "relayed", text: "First\n\nSecond", fixes: 0 }]);
    expect(hear({ kind: "text", turnId: "t2", source: "human", text: "Answer" }, end("t2", "human"))).toEqual([{ kind: "replied", text: "Answer" }]);
  });

  it("answers from the report turn that took the person's message", () => {
    const hear = listen();
    hear(wake("t1"), report("t1", "Report"), { kind: "message", text: "Question" });
    expect(hear({ kind: "delivered", seqs: [3] }, { kind: "text", turnId: "t1", source: "mixed", text: "Answer" }, end("t1", "wake"))).toEqual([{ kind: "replied", text: "Answer" }]);
  });
});
