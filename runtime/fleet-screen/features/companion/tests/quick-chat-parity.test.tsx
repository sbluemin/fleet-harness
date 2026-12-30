// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ADMIRAL_CHANNEL, ADMIRAL_DEFAULT_COORDINATES, EMPTY_ADMIRAL_RUN_TOTALS, type AdmiralTranscriptEntry } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { COMMODORE_CHANNEL, type CommodoreTranscriptEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { CompanionCommodoreQuick } from "../../../core/client/src/app/companion-commodore-quick.js";
import { CompanionQuickBubbles } from "../../../core/client/src/app/companion-quick-words.js";
import { ensureServerSseConnected, subscribeLiveConsoleChannel, subscribeLiveConsoleReconnect } from "../../../core/client/src/integration/objective-records-sse.js";
import { bindFleetForTest, bindTestStorage, createFakeServerConnection } from "../../../core/client/src/runtime/fake-slots.js";
import { getOptionalScreenStorage } from "../../../core/client/src/runtime/screen-runtime.js";
import { createScreenStorage } from "../../../core/client/src/runtime/screen-storage.js";
import { createServerStore } from "../../../core/client/src/runtime/server-store.js";
import { AdmiralConversationBody } from "../../admiral/client/admiral-conversation.js";
import { installAdmiralState } from "../../admiral/client/admiral-state.js";
import { CommodoreConversationBody } from "../../commodore/client/commodore-conversation.js";
import { installCommodoreState } from "../../commodore/client/commodore-state.js";
import { AgentConversation } from "../../execution/client/agent/chat/agent-conversation.js";
import { hydrateGlobalSettings } from "../../settings/client/global-settings-store.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const RICH = [
  "**Done.** See [the PR](https://github.com/example/app/pull/1).",
  "- one\n- two",
  "| Item | State |\n|---|---|\n| Pay | ok |",
  "```openui-lang\nroot = Card(\"Ship it?\", [ask])\nask = Actions([Button(\"Go\", @ToAssistant(\"Go\"))])\n```",
].join("\n\n");

/** 화면마다 다른 것은 말한 이의 이름뿐이다. React가 붙이는 번호와 등장 움직임의 남은 시간은 내용이 아니다. */
function contents(root: ParentNode): string[] {
  return [...root.querySelectorAll(":is(.group-chat-bubble.is-agent, .companion-quick-bubble) .group-chat-bubble-body")].map((body) => {
    const copy = body.cloneNode(true) as Element;
    copy.querySelector(".companion-quick-bubble-speaker")?.remove();
    copy.querySelector(".admiral-asks")?.remove();
    return copy.innerHTML.replace(/_r_\w+_|«\w+»|animation-delay: [^;]+/gu, "");
  });
}

describe("quick input bubbles draw what the Console conversation draws", () => {
  const cleanups: (() => void)[] = [];
  afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });

  async function mount(chat: ReactNode, quick: (card: HTMLElement) => ReactNode) {
    const card = document.createElement("div");
    const host = document.createElement("div");
    document.body.append(host, card);
    const root = createRoot(host);
    cleanups.push(() => { act(() => root.unmount()); host.remove(); card.remove(); });
    await act(async () => { root.render(<><section data-chat="">{chat}</section><section data-quick="">{quick(card)}</section></>); });
    await act(async () => { await new Promise((done) => setTimeout(done, 50)); });
    return () => [contents(host.querySelector("[data-chat]")!), [...contents(host.querySelector("[data-quick]")!), ...contents(card)]] as const;
  }

  function setup(respond: (path: string) => unknown) {
    const storage = bindTestStorage();
    const scroll = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = vi.fn();
    const connection = createFakeServerConnection({ id: "home", status: "open", onRequest: async (path) => Response.json(respond(path)) });
    const server = createServerStore({ connection, screenStorage: getOptionalScreenStorage() ?? createScreenStorage({ backend: null }) });
    hydrateGlobalSettings({ experiments: { admiral: true, commodore: true } } as never, server);
    const models = { read: () => null, load: async () => null, subscribe: () => () => undefined } as never;
    cleanups.push(() => { HTMLElement.prototype.scrollIntoView = scroll; }, () => storage.unbind(), () => server.dispose(), bindFleetForTest(server));
    ensureServerSseConnected(server);
    cleanups.push(
      installCommodoreState({ chat: { Conversation: AgentConversation }, navigate: () => undefined, consoleEvents: { subscribe: subscribeLiveConsoleChannel, onReconnect: subscribeLiveConsoleReconnect }, experiments: { read: () => ({ commodore: true, admiral: true }), subscribe: () => () => undefined }, models } as never),
      installAdmiralState({ models }),
    );
    return (channel: string, event: unknown) => act(async () => {
      for (const stream of connection.openStreams) (stream as unknown as { emit(channel: string, data: string): void }).emit(channel, JSON.stringify(event));
      await new Promise((done) => setTimeout(done, 50));
    });
  }

  it("matches the Admiral's conversation, settled and streaming", async () => {
    const goal = { objectiveId: "o1", commodoreId: "c1", title: "Fix payments", state: "done", note: "Fixed" } as const;
    const row = { delegationId: "d1", taskId: "t1", commodoreId: "c1", alias: "Bori", state: "done", objectives: [goal] } as const;
    const entries: AdmiralTranscriptEntry[] = [
      { seq: 1, at: 1, kind: "text", turnId: "a", text: "Launched", launch: { taskId: "t1", title: "Payments", emoji: "⚡", text: "Off we go" } },
      { seq: 2, at: 2, kind: "text", turnId: "b", text: RICH, report: { rows: [row] }, reportDelegationIds: ["d1"] },
      { seq: 3, at: 3, kind: "text", turnId: "c", text: "Conclusion\n\nRest", answer: { questionIds: [], asked: [{ seq: 1, text: "Why?" }], fixes: [{ before: "twice", after: "once" }] } },
    ];
    const state = {
      enabled: true, language: "en", reportLevel: "milestones", coordinates: null, defaults: ADMIRAL_DEFAULT_COORDINATES,
      star: { state: "idle", activeTasks: 0, attentionCount: 0, updatedAt: 1 }, run: { phase: "idle", totals: EMPTY_ADMIRAL_RUN_TOTALS },
      routines: [], tasks: [], historyCount: 0, lastAcknowledgedAt: 0, activity: [], commodores: [], clearedThrough: 0, updatedAt: 1,
      delegations: [{ id: "d1", taskId: "t1", commodoreId: "c1", commodoreAlias: "Bori", request: "", status: "completed", createdAt: 1, updatedAt: 1 }],
    };
    const emit = setup((path) => path.endsWith("/transcript") ? { entries, hasMore: false, clearedThrough: 0 } : state);
    const read = await mount(
      <AdmiralConversationBody language="en" />,
      () => <CompanionQuickBubbles reportId={null} language="en" onSent={() => undefined} />,
    );
    const [chat, quick] = read();
    expect(chat).toHaveLength(3);
    expect(chat[1]).toMatch(/Fix payments[\s\S]*<table[\s\S]*openui/u);
    expect(quick).toEqual(chat);

    await emit(ADMIRAL_CHANNEL, { op: "live", event: { kind: "text-delta", turnId: "e", text: "Wri**ting**", reportDelegationIds: ["d1"] } });
    const [flowingChat, flowingQuick] = read();
    expect(flowingChat).toHaveLength(4);
    expect(flowingQuick).toEqual(flowingChat.slice(-3));
  });

  it("matches the Commodore's conversation, settled and streaming", async () => {
    const report = (blockId: string) => ({ blockId, objectives: [{ id: "o1", title: "Fix payments", state: "edit" as const }] });
    const entries: CommodoreTranscriptEntry[] = [
      { seq: 1, at: 1, kind: "wake", turnId: "a", source: "wake", reasons: [] },
      { seq: 2, at: 2, kind: "text", turnId: "a", source: "wake", text: RICH, report: report("b1") },
      { seq: 3, at: 3, kind: "text", turnId: "a", source: "wake", text: "Plain" },
    ];
    const emit = setup((path) => path.endsWith("/transcript") ? { entries, hasMore: false }
      : { boardReady: true, enabled: true, state: { alias: "Bori", asks: [] }, run: { phase: "idle" }, defaults: {}, asks: { open: 0 }, objectives: [] });
    const talk = { words: null, notice: null, selectionNonce: 0, openComposer: false } as never;
    const read = await mount(
      <CommodoreConversationBody commodoreId="c1" readOnly={false} startMap={null} language="en" onBack={() => undefined} />,
      (card) => <CompanionCommodoreQuick commodoreId="c1" root={card} talk={talk} onTalk={() => undefined} onQuickHeight={() => undefined} language="en" theme="dark" side="left" closing={false} />,
    );
    const [chat, quick] = read();
    expect(chat).toHaveLength(2);
    expect(chat[0]).toMatch(/Fix payments[\s\S]*<table[\s\S]*openui/u);
    expect(quick).toEqual(chat);

    await emit(COMMODORE_CHANNEL, { commodoreId: "c1", theaterIds: [], op: "live", live: { kind: "text-delta", turnId: "a", source: "wake", text: "Wri**ting**", report: report("b2") } });
    const [flowingChat, flowingQuick] = read();
    expect(flowingChat).toHaveLength(3);
    expect(flowingQuick).toEqual(flowingChat);
  });
});
