import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** 같은 출처의 두 창이 나눠 쓰는 채널. 보낸 쪽에는 돌아가지 않는다. */
const rooms = new Map<string, Set<FakeChannel>>();
class FakeChannel {
  onmessage: ((event: { readonly data: unknown }) => void) | null = null;
  constructor(readonly name: string) { rooms.set(name, (rooms.get(name) ?? new Set()).add(this)); }
  postMessage(data: unknown): void {
    if (!rooms.get(this.name)?.has(this)) throw new Error("closed");
    for (const peer of rooms.get(this.name)!) if (peer !== this) queueMicrotask(() => { if (rooms.get(this.name)?.has(peer)) peer.onmessage?.({ data }); });
  }
  close(): void { rooms.get(this.name)?.delete(this); }
}

const shot = (name: string) => new File([new Uint8Array([1, 2, 3])], name, { type: "image/png" });
const settle = () => vi.advanceTimersByTimeAsync(0);

/** 창 하나. 문서마다 모듈이 따로 있으므로 새로 불러온다. `uploads`가 끝나는 때는 시험이 정한다. */
async function openWindow(label: string, uploads: "instant" | "held" = "instant") {
  vi.resetModules();
  const state = await import("../features/admiral/client/admiral-state.js");
  const handoff = await import("../features/admiral/client/admiral-planning-handoff.js");
  const { resetUnmigratedStoresForConnectionSwitch } = await import("../core/client/src/runtime/store-classification.js");
  const calls: string[] = [];
  let seq = 0;
  state.installAdmiralState({
    api: { fetch: (path: string, init?: RequestInit) => {
      calls.push(`${init?.method} ${path}`);
      return uploads === "held" && init?.method === "POST" ? new Promise<Response>(() => undefined)
        : Promise.resolve(new Response(JSON.stringify({ id: `${label}-${++seq}` })));
    } },
    consoleEvents: { subscribe: () => () => undefined },
  } as never);
  return {
    ...handoff, calls,
    draft: () => state.readAdmiralDraft(),
    names: () => state.readAdmiralDraft().attachments.read().items.map((item) => item.name),
    switchServer: () => resetUnmigratedStoresForConnectionSwitch(),
  };
}

describe("planning hand-over from the companion chat", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    let urls = 0;
    vi.stubGlobal("BroadcastChannel", FakeChannel);
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => `blob:${++urls}`, revokeObjectURL: () => undefined }));
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); rooms.clear(); });

  it("adds the chat's words, references and images behind what the main window holds, and only then empties the chat", async () => {
    const chat = await openWindow("chat");
    const main = await openWindow("main");
    const reference = (id: string) => ({ id, title: id });
    main.draft().set({ text: "Already here \uFFFC", references: [reference("tern")] });
    main.draft().attachments.add([shot("mine.png")]);
    chat.draft().set({ text: "Plan login \uFFFC", references: [reference("gull")] });
    chat.draft().attachments.add(Array.from({ length: 15 }, (_, i) => shot(`${i + 1}.png`)));
    await settle();

    const id = chat.offerAdmiralDraft("home");
    // 아직 받지 않았으면 다시 눌러도 같은 초안이고, 채팅 창은 그대로다.
    expect(chat.offerAdmiralDraft("home")).toBe(id);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(chat.draft().read().text).toBe("Plan login \uFFFC");
    expect(chat.names()).toHaveLength(15);

    main.takeAdmiralDraft("home", id);
    await settle();
    expect(main.draft().read()).toEqual({ text: "Already here \uFFFC\n\nPlan login \uFFFC", references: [reference("tern"), reference("gull")] });
    // 이미 올라간 그림은 번호만 넘어가 다시 올리지 않는다. 상한을 넘은 한 장은 채팅 창에 남는다.
    expect(main.draft().attachments.ids()).toEqual(["main-1", ...Array.from({ length: 14 }, (_, i) => `chat-${i + 1}`)]);
    expect(main.draft().attachments.read().notice).toEqual({ kind: "limit" });
    expect(chat.draft().read()).toEqual({ text: "", references: [] });
    expect(chat.names()).toEqual(["15.png"]);
    expect([...chat.calls, ...main.calls].filter((call) => call.startsWith("DELETE"))).toEqual([]);

    // 같은 신호가 또 와도 두 번 붙지 않는다.
    main.takeAdmiralDraft("home", id);
    await settle();
    expect(main.draft().read().text).toBe("Already here \uFFFC\n\nPlan login \uFFFC");
  });

  it("uploads an image that was still on its way, and leaves the chat alone when the main window moved to another server", async () => {
    const chat = await openWindow("chat", "held");
    const main = await openWindow("main");
    chat.draft().set({ text: "Plan login", references: [] });
    chat.draft().attachments.add([shot("late.png")]);
    const id = chat.offerAdmiralDraft("home");

    main.takeAdmiralDraft("home", id);
    main.switchServer();
    await settle();
    expect(main.draft().read().text).toBe("");
    expect([chat.draft().read().text, ...chat.names()]).toEqual(["Plan login", "late.png"]);

    main.takeAdmiralDraft("home", id);
    await settle();
    expect(main.draft().read().text).toBe("Plan login");
    expect(main.draft().attachments.ids()).toEqual(["main-1"]);
    expect(main.names()).toEqual(["late.png"]);
    expect([chat.draft().read().text, ...chat.names()]).toEqual([""]);
  });
});
