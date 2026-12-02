// @vitest-environment jsdom

import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bindTestStorage, createFakeServerConnection, type BoundTestStorage } from "../../../../../core/client/src/runtime/fake-slots.js";
import { createServerStore } from "../../../../../core/client/src/runtime/server-store.js";
import { bindTransitionalServer } from "../../../../../core/client/src/runtime/transitional/index.js";

import { connectTerminalSettings } from "../../terminal/shared/terminal-preferences.js";
import { useAgentChatStream, type AgentChatViewState, type ChatWebSocketLike } from "./chat-store.js";
import { splitAgentChatTurn, type AgentChatStreamEvent, type AgentChatTurn } from "./chat-events.js";
import { AgentChatView } from "./chat-view.js";
import { HistoryFoldButton } from "./composer.js";
import { DEFAULT_EXPERIMENT_SETTINGS } from "@fleet-console/protocol/features/settings/shared/experiments";
import type { GroupTimelineSnapshot } from "@fleet-console/protocol/features/execution/shared/conversation/types";
import type { ObjectiveClusterSource } from "../../../../objectives/shared/objective-clusters.js";
import { clearObjectiveRuntime, getState, setObjectiveRuntime, setState } from "../../../../../core/client/src/integration/store.js";
import { getAgentState, setAgentState } from "../store.js";
import { GroupClusterProvider, installGroupTimeline, useGroupTimeline } from "./group-timeline-store.js";
import { disposeObjectiveViewState, getComposerDraft, installObjectiveViewState, readTerminalViewPosition, saveTerminalViewPosition } from "../../objective-view-state.js";
import type { ClientConsoleStateCapability } from "@fleet-console/protocol/features/workspace/shared/console-state";

class FakeWebSocket implements ChatWebSocketLike {
  static instances: FakeWebSocket[] = [];
  readonly url: string;
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { readonly data: string | ArrayBuffer }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  sent: string[] = [];

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
    this.onclose?.();
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let latest: AgentChatViewState | null = null;
const ticketFetches: Array<{ readonly url: string; readonly body: unknown }> = [];

function Probe({ objectiveId, live }: { readonly objectiveId: string; readonly live: boolean }) {
  latest = useAgentChatStream(objectiveId, live);
  return null;
}

function mount(objectiveId: string, live: boolean): void {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root!.render(createElement(Probe, { objectiveId, live }));
  });
}

let testStorage: BoundTestStorage | null = null;
let unbindServer: (() => void) | null = null;

function bindFakeServer(onRequest: (path: string, init?: RequestInit) => Promise<Response> | Response): void {
  unbindServer?.();
  const conn = createFakeServerConnection({ id: "srv-chat-test", kind: "home", status: "open", onRequest });
  const server = createServerStore({ connection: conn, screenStorage: testStorage!.storage });
  const unbind = bindTransitionalServer(server);
  unbindServer = () => {
    unbind();
    server.dispose();
  };
}

beforeEach(() => {
  testStorage = bindTestStorage();
  FakeWebSocket.instances = [];
  ticketFetches.length = 0;
  latest = null;
  vi.stubGlobal("WebSocket", FakeWebSocket);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    ticketFetches.push({ url, body });
    return {
      ok: true,
      json: async () => ({ ticket: `ticket-for-${body?.objectiveId ?? "unknown"}`, ttlMs: 10_000, role: "control" }),
    } as Response;
  });
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  latest = null;
  unbindServer?.();
  unbindServer = null;
  testStorage?.unbind();
  testStorage = null;
  vi.unstubAllGlobals();
});

describe("Objective composer lifetime", () => {
  it("keeps a send alive without a view and does not resend or erase a newer draft", async () => {
    let finish!: (response: Response) => void;
    const onRequest = vi.fn(() => new Promise<Response>((resolve) => { finish = resolve; }));
    bindFakeServer(onRequest);
    const draft = getComposerDraft("op-send-lifetime");
    const unsubscribe = draft.subscribe(() => {});
    draft.setText("send once");
    const sending = draft.send(draft.read().text);
    unsubscribe(); // HTTP 응답을 기다리는 동안 표시 본문만 레이아웃에서 내려간다.
    const returned = getComposerDraft("op-send-lifetime");
    expect(returned.read()).toMatchObject({ text: "send once", sending: true });
    expect(await returned.send("send once")).toBe(false);
    returned.setText("next instruction");
    finish(new Response(null, { status: 200 }));
    expect(await sending).toBe(true);
    expect(onRequest).toHaveBeenCalledTimes(1);
    expect(returned.read()).toMatchObject({ text: "next instruction", sending: false, failed: false });
    disposeObjectiveViewState("op-send-lifetime");
  });

  it("releases deleted Objective drafts and rejects a late upload and terminal cleanup", async () => {
    const revoke = vi.fn();
    vi.stubGlobal("URL", { createObjectURL: () => "blob:owned-draft", revokeObjectURL: revoke });
    let finish!: (response: Response) => void;
    const onRequest = vi.fn((path: string) => path === "/api/v1/agent/attachments"
      ? new Promise<Response>((resolve) => { finish = resolve; })
      : Promise.resolve(new Response(null, { status: 200 })));
    bindFakeServer(onRequest);
    let ids = ["op-upload-lifetime"];
    let changed!: () => void;
    const dispose = installObjectiveViewState({
      getObjectiveRecords: () => ids.map((id) => ({ id })),
      subscribe: (listener: () => void) => { changed = listener; return () => {}; },
    } as unknown as ClientConsoleStateCapability);
    const draft = getComposerDraft(ids[0]!);
    draft.setText("keep until closed");
    draft.addFile(new File(["image"], "owned.png", { type: "image/png" }));
    expect(getComposerDraft(ids[0]!).read().attachments).toHaveLength(1);
    ids = [];
    changed();
    expect(revoke).toHaveBeenCalledWith("blob:owned-draft");
    saveTerminalViewPosition("op-upload-lifetime", { following: false, bottomDistance: 20 });
    expect(readTerminalViewPosition("op-upload-lifetime")).toBeUndefined();
    finish(new Response(JSON.stringify({ id: "late-attachment" }), { status: 200, headers: { "content-type": "application/json" } }));
    await vi.waitFor(() => {
      expect(onRequest).toHaveBeenCalledWith("/api/v1/agent/attachments/late-attachment", expect.objectContaining({ method: "DELETE" }));
    });
    expect(draft.read()).toMatchObject({ text: "", attachments: [] });
    dispose();
  });
});

describe("useAgentChatStream", () => {
  it("requests a chat ticket and opens one WebSocket while the body is live", async () => {
    mount("op-live", true);
    await act(async () => {
      await Promise.resolve();
    });
    expect(ticketFetches).toHaveLength(1);
    expect(ticketFetches[0]?.url).toBe("/api/v1/agent/ticket");
    expect(ticketFetches[0]?.body).toEqual({ objectiveId: "op-live", channel: "chat" });
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(FakeWebSocket.instances[0]?.url).toContain("/api/v1/terminal/ws?ticket=ticket-for-op-live");
    expect(FakeWebSocket.instances[0]?.closed).toBe(false);
    expect(latest?.connection).toBe("connecting");
  });

  it("does not open a WebSocket while the body is parked", () => {
    mount("op-parked", false);
    expect(ticketFetches).toHaveLength(0);
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(latest?.connection).toBe("idle");
  });

  it("closes the WebSocket when the body leaves the live surface", async () => {
    mount("op-toggle", true);
    await act(async () => {
      await Promise.resolve();
    });
    const source = FakeWebSocket.instances[0];
    expect(source?.closed).toBe(false);
    act(() => {
      root!.render(createElement(Probe, { objectiveId: "op-toggle", live: false }));
    });
    expect(source?.closed).toBe(true);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(latest?.connection).toBe("idle");
  });

  it("opens a new WebSocket when a parked body becomes live", async () => {
    mount("op-return", false);
    expect(FakeWebSocket.instances).toHaveLength(0);
    act(() => {
      root!.render(createElement(Probe, { objectiveId: "op-return", live: true }));
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(FakeWebSocket.instances[0]?.url).toContain("/api/v1/terminal/ws?ticket=ticket-for-op-return");
    expect(latest?.connection).toBe("connecting");
  });

  it("resets the journal when a socket reconnects so replay does not duplicate turns", async () => {
    mount("op-replay", true);
    await act(async () => {
      await Promise.resolve();
    });
    const first = FakeWebSocket.instances[0];
    expect(first).toBeTruthy();
    // 다른 세션의 수신은 도구 사이·최종 답변 직후·정비 명령 도중에 독립적으로 끼어든다.
    // 재접속도 같은 저널을 읽으므로 턴 경계와 답변·명령의 순서를 바꾸면 안 된다.
    const events: AgentChatStreamEvent[] = [
      // 답하기 전에 종료된 과거 지시는 turn-end가 없다. 재접속이 내부 replay 경계를 빼도 수신은 별도 머리다.
      { kind: "replay-start" },
      { kind: "dispatch", text: "unfinished history" },
      { kind: "replay-end", turns: 1 },
      { kind: "received", id: "after-history", from: "commander", text: "Resume work.", inTurn: false },
      { kind: "dispatch", text: "hello" },
      { kind: "turn-start" },
      { kind: "tool", id: "tool-1", name: "Read", detail: "file", toolDetail: { sections: [{ kind: "command", text: "requested input" }] } },
      { kind: "tool-result", id: "tool-1", ok: true, summary: "", toolDetail: { sections: [{ kind: "read", text: "actual read content" }] } },
      { kind: "received", id: "mid", from: "commander", text: "Check this too.", inTurn: true },
      { kind: "text", text: "FINAL" },
      { kind: "received", id: "late", from: "commander", text: "Next task.", inTurn: true },
      { kind: "turn-end", ok: true, answer: "FINAL" },
      { kind: "command", name: "compact" },
      { kind: "received", id: "command", from: "commander", text: "After compact.", inTurn: false },
      { kind: "command-progress", phase: "compacting" },
    ];
    const journal = events.map((event, index) => ({ seq: index + 1, event }));
    act(() => {
      first!.open();
      for (const frame of journal) first!.onmessage?.({ data: JSON.stringify(frame) });
    });
    expect(latest?.turns).toHaveLength(6);
    expect(latest?.turns[0]?.items).toHaveLength(0);
    expect(latest?.turns[1]?.items[0]?.id).toBe("after-history");
    expect(latest?.turns[2]?.dispatch?.text).toBe("hello");
    expect(latest?.turns[2]?.items.map((item) => item.type)).toEqual(["tool", "received", "text"]);
    const view = splitAgentChatTurn(latest!.turns[2]!);
    expect(view.answer).toBe("FINAL");
    expect(view.ledger.map((item) => item.type)).toEqual(["tool", "received"]);
    expect(view.ledger[0]?.toolDetail?.sections.map((section) => section.text)).toEqual(["requested input", "actual read content"]);
    expect(latest?.turns[3]?.items[0]?.id).toBe("late");
    expect(latest?.turns[4]).toMatchObject({ state: "working", command: { name: "compact", phase: "compacting" } });
    expect(latest?.turns[5]?.items[0]?.id).toBe("command");
    const end = { seq: journal.length + 1, event: { kind: "command-end" as const, ok: true, summary: "compacted" } };
    journal.push(end);
    act(() => first!.onmessage?.({ data: JSON.stringify(end) }));
    expect(latest?.turns[4]).toMatchObject({ state: "done", command: { summary: "compacted" } });
    const liveTurns = latest!.turns;

    act(() => {
      first!.close();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    const second = FakeWebSocket.instances[1];
    expect(second).toBeTruthy();
    act(() => {
      second!.open();
      second!.onmessage?.({ data: JSON.stringify({ seq: 0, event: { kind: "replay-start" } }) });
      for (const frame of journal) {
        if (frame.event.kind !== "replay-start" && frame.event.kind !== "replay-end") second!.onmessage?.({ data: JSON.stringify(frame) });
      }
      second!.onmessage?.({ data: JSON.stringify({ seq: journal.length + 1, event: { kind: "replay-end", turns: 1 } }) });
    });
    // settledAt은 라이브 애니메이션 전용 시각이므로 재생 계약에 포함되지 않는다.
    const durableTurns = (turns: readonly AgentChatTurn[] | undefined) => turns?.map((turn) => ({
      ...turn,
      items: turn.items.map(({ settledAt: _settledAt, ...item }) => item),
    }));
    expect(durableTurns(latest?.turns)).toEqual(durableTurns(liveTurns));
    expect(latest?.connection).toBe("open");
  });
});

describe("AgentChatView history auto-fold", () => {
  it("folds earlier turns on a new turn by default and keeps them open once the persisted setting is off", async () => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const context = { objectiveId: "op-fold", language: "en", bodyLive: true, objectiveRecord: { id: "op-fold", payload: {} }, runtimeState: null } as never;
    act(() => {
      root!.render(createElement(Fragment, null,
        createElement(AgentChatView, { context }),
        createElement(HistoryFoldButton, { language: "en", caption: true }),
      ));
    });
    await act(async () => {
      await Promise.resolve();
    });
    const socket = FakeWebSocket.instances[0]!;
    let seq = 0;
    const emit = (...events: AgentChatStreamEvent[]) => act(() => {
      for (const event of events) socket.onmessage?.({ data: JSON.stringify({ seq: ++seq, event }) });
    });
    const newTurn = (text: string) => emit({ kind: "dispatch", text }, { kind: "turn-start" });
    const history = () => container!.querySelector<HTMLElement>(".agent-chat-history")!;
    act(() => socket.open());
    emit(
      { kind: "replay-start" },
      { kind: "dispatch", text: "first" },
      { kind: "turn-start" },
      { kind: "turn-end", ok: true, answer: "done" },
      { kind: "replay-end", turns: 1 },
      { kind: "snapshot-end", turns: 1 },
    );
    newTurn("second");

    // 기본(켜짐)은 현행 그대로다 — 손으로 펼친 이전 대화도 새 턴이 서면 다시 접힌다.
    expect(history().hidden).toBe(true);
    act(() => container!.querySelector<HTMLElement>(".fc-history-band")!.click());
    expect(history().hidden).toBe(false);
    newTurn("third");
    expect(history().hidden).toBe(true);

    // 서버 설정에 저장된 꺼짐이 하이드레이트로 돌아오면 열린 패널이 곧바로 펼치고, 새 턴에도 접지 않는다.
    let stored: Record<string, unknown> = { chatReadingWidth: "wide", chatHistoryAutoFold: false };
    connectTerminalSettings({
      read: async () => stored,
      write: async (value) => { stored = value; },
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(history().hidden).toBe(false);
    newTurn("fourth");
    expect(history().hidden).toBe(false);

    // 글리프로 다시 켜면 접히고, 값은 같은 설정 레코드에 다른 키를 지우지 않고 병합된다.
    const toggle = container!.querySelector<HTMLButtonElement>("button[aria-pressed]")!;
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    await act(async () => {
      toggle.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(history().hidden).toBe(true);
    expect(stored).toEqual({ chatReadingWidth: "wide", chatHistoryAutoFold: true });
  });
});

it("keeps independent group journals alive across view closure, merges only confirmed message identities, and reads dormant history without waking", async () => {
  const previous = getState();
  const previousAgent = getAgentState();
  let group: GroupTimelineSnapshot | undefined;
  const board = { objectiveId: "root", members: [{ kind: "member" as const, objectiveId: "member", name: "Verifier", mark: { number: 1, tone: "teal" } }], events: [], decision: null };
  const clusters = [{ id: "objective", theaterId: "theater", title: "Objective", root: "root", members: [], conversation: board }];
  const clusterSource: ObjectiveClusterSource = { get: () => clusters, subscribe: () => () => {} };
  const session = (id: string) => ({ sessionId: id, terminalSessionId: id, cwdLabel: "fixture", status: "live" as const, turnState: "running" as const, chatActive: true, createdAt: 1, resumeAvailable: true });
  setState({ objectiveRecords: [{ id: "root", commodoreId: "c1", theaterId: "theater", title: "Commander",
    ts: { createdAt: 1, updatedAt: 1 }, sessions: [{ id: "member", ts: { createdAt: 2, updatedAt: 2 } },
      { id: "archived", ts: { createdAt: 3, updatedAt: 3 } }, { id: "waking", ts: { createdAt: 4, updatedAt: 4 } }] }],
    objectiveRecordRuntime: { root: { lifecycle: "live", activity: "running" }, member: { lifecycle: "live", activity: "running" } } });
  setObjectiveRuntime("root", { lifecycle: "live", activity: "running" });
  setObjectiveRuntime("member", { lifecycle: "live", activity: "running" });
  setObjectiveRuntime("archived", { lifecycle: "dormant" });
  setObjectiveRuntime("waking", { lifecycle: "dormant" });
  const dormant = (id: string) => ({ ...session(id), status: "dormant" as const, chatActive: false });
  setAgentState({ sessions: { root: session("root"), member: session("member"), archived: dormant("archived"), waking: dormant("waking") } });
  // 휴면 참여자의 지난 대화는 연결 객체의 파일 읽기 라우트로만 온다. 응답 시점은 테스트가 쥔다.
  const histories = new Map<string, (text: string) => void>();
  bindFakeServer(async (path) => {
    const history = /\/sessions\/([^/]+)\/chat-history$/.exec(path);
    if (!history) return new Response(null, { status: 404 });
    const text = await new Promise<string>((resolve) => histories.set(history[1]!, resolve));
    return new Response(JSON.stringify({ entries: [{ seq: 1, at: 50, event: { kind: "text", text } }], truncated: false }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  const dispose = installGroupTimeline({ experiments: { read: () => DEFAULT_EXPERIMENT_SETTINGS, subscribe: () => () => {} } });
  function GroupProbe() { group = useGroupTimeline("root"); return null; }
  const render = () => act(() => root!.render(createElement(GroupClusterProvider, { value: clusterSource }, createElement(GroupProbe))));
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  try {
    render();
    await act(async () => { await Promise.resolve(); });
    expect(FakeWebSocket.instances).toHaveLength(2);
    const source = FakeWebSocket.instances.find((socket) => socket.url.includes("ticket-for-root"))!;
    const target = FakeWebSocket.instances.find((socket) => socket.url.includes("ticket-for-member"))!;
    const emit = (socket: FakeWebSocket, seq: number, event: AgentChatStreamEvent) => socket.onmessage?.({ data: JSON.stringify({ seq, at: seq * 100, event }) });
    act(() => {
      source.open(); target.open();
      emit(source, 1, { kind: "dispatch", text: "Start the review" });
      emit(source, 2, { kind: "text", text: "I will delegate." });
      emit(source, 3, { kind: "tool", id: "send-1", name: "mcp__fleet-objectives__message", detail: "→ Verifier", toolDetail: { sections: [{ kind: "message", text: "→ Verifier\nReview this" }] } });
      emit(source, 4, { kind: "tool-result", id: "send-1", ok: true, summary: "Delivered" });
      emit(source, 5, { kind: "snapshot-end", turns: 1 });
    });
    expect(group!.entries.find((entry) => entry.kind === "delegation")).toMatchObject({
      received: false, ok: true, text: "Review this", recipients: [{ objectiveId: "member", name: "Verifier", mark: { number: 1, tone: "teal" } }],
    });
    act(() => {
      emit(target, 5, { kind: "dispatch", text: "Review this", by: { kind: "objectiveRecord", objectiveId: "root", title: "Commander", roster: true } });
      emit(target, 6, { kind: "text", text: "Review complete" });
      emit(source, 7, { kind: "snapshot-end", turns: 1 });
      emit(target, 8, { kind: "snapshot-end", turns: 1 });
    });
    expect(group!.entries.filter((entry) => entry.kind === "delegation")).toHaveLength(1);
    expect(group!.entries.find((entry) => entry.kind === "message" && entry.text === "Review this")).toBeUndefined();
    expect(group!.working.map((speaker) => speaker.objectiveId)).toEqual(["root", "member"]);
    expect(group!.preview).toMatchObject({ text: "Review complete", speaker: { objectiveId: "member" } });
    act(() => {
      emit(target, 9, { kind: "tool", id: "reply", name: "mcp__fleet-objectives__message", detail: "→ commander", toolDetail: { sections: [{ kind: "message", text: "→ commander\nReport" }] } });
      emit(target, 10, { kind: "tool-result", id: "reply", ok: true, summary: "Delivered" });
      emit(source, 8, { kind: "tool", id: "sess", name: "mcp__fleet-objectives__message", detail: "", toolDetail: { sections: [{ kind: "message", text: "→ objective-abc123-member-1\nHidden" }] } });
    });
    expect(group!.entries.find((entry) => entry.id === "delegation:member:reply")).toMatchObject({ received: false, recipients: [{ objectiveId: "root", kind: "commander" }] });
    expect(group!.entries.find((entry) => entry.id === "delegation:root:sess")).toMatchObject({ recipients: [] });
    expect(group!.entries.find((entry) => entry.kind === "message" && entry.text === "Report")).toBeUndefined();
    // 휴면 참여자: ticket·소켓 없이 지난 대화가 읽기 전용으로 선다.
    expect(ticketFetches.some(({ body }) => ["archived", "waking"].includes((body as { objectiveId?: string } | null)?.objectiveId ?? ""))).toBe(false);
    expect([...histories.keys()].sort()).toEqual(["archived", "waking"]);
    await act(async () => { histories.get("archived")!("Earlier verdict"); await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(group!.entries.find((entry) => entry.kind === "message" && entry.objectiveId === "archived")).toMatchObject({ text: "Earlier verdict", at: 50 });
    expect(group!.unavailableObjectiveIds).toEqual(["waking"]);
    // 이력을 받기 전에 재개되면 live 스냅숏이 권위다 — 늦게 도착한 이력이 그것을 덮지 않는다.
    act(() => {
      setObjectiveRuntime("waking", { lifecycle: "live", activity: "idle" });
      setAgentState({ sessions: { ...getAgentState().sessions, waking: session("waking") } });
    });
    await act(async () => { await Promise.resolve(); });
    const waking = FakeWebSocket.instances.find((socket) => socket.url.includes("ticket-for-waking"))!;
    act(() => { waking.open(); emit(waking, 1, { kind: "text", text: "Live answer" }); emit(waking, 2, { kind: "snapshot-end", turns: 1 }); });
    await act(async () => { histories.get("waking")!("Stale history"); await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(group!.entries.filter((entry) => entry.kind === "message" && entry.objectiveId === "waking").map((entry) => entry.kind === "message" ? entry.text : "")).toEqual(["Live answer"]);
    act(() => { root!.render(null); });
    expect(source.closed || target.closed).toBe(false);
    act(() => { emit(target, 11, { kind: "received", id: "root:different-call", from: "Commander", text: "Review this", inTurn: false }); });
    render();
    expect(group!.entries.filter((entry) => entry.kind === "delegation")).toHaveLength(3);
    act(() => { emit(source, 10, { kind: "cleared" }); });
    expect(group!.entries.some((entry) => entry.kind === "message" && entry.objectiveId === "root")).toBe(false);
    expect(group!.preview?.text).toBe("Review complete");
    const humanInput = { id: "10d824d9-7c30-4c0b-a15f-47f122e95b29", targetObjectiveId: "member" };
    act(() => {
      emit(source, 11, { kind: "dispatch", text: "Person told Verifier: exact words", by: { kind: "plugin", pluginId: "objectives", humanInput: { ...humanInput, copy: true } } });
      emit(target, 12, { kind: "dispatch", text: "exact words", by: { kind: "plugin", pluginId: "objectives", humanInput } });
    });
    const authored = group!.entries.filter((entry) => entry.id === `human:${humanInput.id}`);
    expect(authored).toHaveLength(1);
    expect(authored[0]).toMatchObject({ text: "exact words", speaker: { kind: "human" }, recipient: { objectiveId: "member", name: "Verifier" } });
  } finally {
    act(() => { dispose(); root?.unmount(); root = null; });
    clearObjectiveRuntime("root"); clearObjectiveRuntime("member"); clearObjectiveRuntime("archived"); clearObjectiveRuntime("waking");
    setState(previous); setAgentState(previousAgent);
  }
  expect(FakeWebSocket.instances.every((socket) => socket.closed)).toBe(true);
});

it("keeps group timeline sockets and dormant history closed until the conversation layout is active and a view demands the root, or a live mobile group is open", async () => {
  const previous = getState();
  const previousAgent = getAgentState();
  let active = false;
  let subject: string | null = null;
  const listeners = new Set<() => void>();
  setState({ objectiveRecords: [{ id: "root", commodoreId: "c1", theaterId: "theater", title: "Commander",
    ts: { createdAt: 1, updatedAt: 1 }, sessions: [{ id: "archived", ts: { createdAt: 3, updatedAt: 3 } }] },
  { id: "unviewed", commodoreId: "c1", theaterId: "theater", title: "Elsewhere", ts: { createdAt: 5, updatedAt: 5 } }],
    objectiveRecordRuntime: { root: { lifecycle: "live", activity: "running" }, archived: { lifecycle: "dormant" }, unviewed: { lifecycle: "live", activity: "idle" } } });
  setObjectiveRuntime("root", { lifecycle: "live", activity: "running" });
  setObjectiveRuntime("archived", { lifecycle: "dormant" });
  const session = { sessionId: "root", terminalSessionId: "root", cwdLabel: "fixture", status: "live" as const, turnState: "running" as const, chatActive: true, createdAt: 1, resumeAvailable: true };
  setAgentState({ sessions: { root: session, archived: { ...session, sessionId: "archived", terminalSessionId: "archived", status: "dormant" as const, chatActive: false }, unviewed: { ...session, sessionId: "unviewed", terminalSessionId: "unviewed" } } });
  const historyRequests: string[] = [];
  bindFakeServer(async (path) => {
    historyRequests.push(path);
    return new Response(JSON.stringify({ entries: [], truncated: false }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  const dispose = installGroupTimeline({
    experiments: { read: () => DEFAULT_EXPERIMENT_SETTINGS, subscribe: () => () => {} },
    conversation: { isActive: () => active, subjectObjectiveId: () => subject, subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; } },
  });
  function GroupProbe() { useGroupTimeline("root"); return null; }
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  try {
    act(() => { root!.render(createElement(GroupProbe)); });
    await act(async () => { await Promise.resolve(); });
    // 대화 중심 화면이 아니면 채팅이 살아 있어도 그룹 소켓과 휴면 이력을 열지 않는다.
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(historyRequests.some((path) => path.includes("chat-history"))).toBe(false);
    active = true;
    act(() => { for (const listener of listeners) listener(); });
    await act(async () => { await Promise.resolve(); });
    // 화면이 본 루트의 몫만 연다 — 채팅이 살아 있어도 아무 화면도 보지 않은 루트는 티켓·소켓을 열지 않는다.
    expect(FakeWebSocket.instances.filter((socket) => !socket.closed)).toHaveLength(1);
    expect(FakeWebSocket.instances.some((socket) => socket.url.includes("ticket-for-root"))).toBe(true);
    expect(FakeWebSocket.instances.some((socket) => socket.url.includes("ticket-for-unviewed"))).toBe(false);
    expect(historyRequests.some((path) => path.includes("/sessions/archived/chat-history"))).toBe(true);
    active = false;
    act(() => { for (const listener of listeners) listener(); });
    expect(FakeWebSocket.instances.every((socket) => socket.closed)).toBe(true);
    // 모바일: 채팅 어댑터가 살아 있지 않으면 열린 그룹 루트여도 소켓을 열지 않는다.
    act(() => { setAgentState({ sessions: { ...getAgentState().sessions, root: { ...session, chatActive: false } } }); });
    subject = "root";
    act(() => { for (const listener of listeners) listener(); });
    await act(async () => { await Promise.resolve(); });
    expect(FakeWebSocket.instances.every((socket) => socket.closed)).toBe(true);
    // 살아 있는 그룹 채팅은 설정 없이 그 루트의 몫만 열고, 대화 목록(주인 없음)으로 돌아가면 닫는다.
    act(() => { setAgentState({ sessions: { ...getAgentState().sessions, root: session } }); });
    await act(async () => { await Promise.resolve(); });
    expect(FakeWebSocket.instances.filter((socket) => !socket.closed).map((socket) => socket.url.includes("ticket-for-root"))).toEqual([true]);
    subject = null;
    act(() => { for (const listener of listeners) listener(); });
    expect(FakeWebSocket.instances.every((socket) => socket.closed)).toBe(true);
  } finally {
    act(() => { dispose(); root?.unmount(); root = null; });
    clearObjectiveRuntime("root"); clearObjectiveRuntime("archived");
    setState(previous); setAgentState(previousAgent);
  }
});

describe("AgentChatView session_id_conflict state", () => {
  it("shows conflict guidance instead of connecting/hero, stops reconnecting, and disables input", async () => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const context = { objectiveId: "op-conflict", language: "ko", bodyLive: true, objectiveRecord: { id: "op-conflict", payload: {} }, runtimeState: null } as never;
    act(() => {
      root!.render(createElement(AgentChatView, { context }));
    });
    await act(async () => {
      await Promise.resolve();
    });
    const first = FakeWebSocket.instances[0]!;
    expect(first).toBeTruthy();
    act(() => {
      first.open();
      first.onmessage?.({ data: JSON.stringify({ seq: 0, event: { kind: "error", code: "session_id_conflict" } }) });
      first.close();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(container.querySelector(".agent-chat-hero")).toBeNull();
    const alert = container.querySelector('.agent-chat-sys--error[role="alert"]');
    expect(alert?.textContent).toContain("새 목표");
    expect(container.textContent).not.toContain("세션에 연결하는 중");
    const input = container.querySelector<HTMLTextAreaElement>(".agent-chat-composer-input");
    const sendBtn = container.querySelector<HTMLButtonElement>(".agent-chat-composer-send");
    expect(input?.disabled).toBe(true);
    expect(sendBtn?.disabled).toBe(true);
  });

  it("renders conflict alert below turns when a live stream hits session_id_conflict", async () => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const context = { objectiveId: "op-conflict-live", language: "en", bodyLive: true, objectiveRecord: { id: "op-conflict-live", payload: {} }, runtimeState: null } as never;
    act(() => {
      root!.render(createElement(AgentChatView, { context }));
    });
    await act(async () => {
      await Promise.resolve();
    });
    const socket = FakeWebSocket.instances[0]!;
    act(() => {
      socket.open();
      socket.onmessage?.({ data: JSON.stringify({ seq: 1, event: { kind: "dispatch", text: "hello" } }) });
      socket.onmessage?.({ data: JSON.stringify({ seq: 2, event: { kind: "turn-start" } }) });
      socket.onmessage?.({ data: JSON.stringify({ seq: 3, event: { kind: "error", code: "session_id_conflict" } }) });
    });
    const alert = container.querySelector('.agent-chat-sys--error[role="alert"]');
    expect(alert?.textContent).toContain("Start a new objective to continue.");
    const input = container.querySelector<HTMLTextAreaElement>(".agent-chat-composer-input");
    expect(input?.disabled).toBe(true);
  });
});
