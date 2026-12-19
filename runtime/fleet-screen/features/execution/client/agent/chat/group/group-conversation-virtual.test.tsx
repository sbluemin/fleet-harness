// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
import { createScreenStorage } from "../../../../../../core/client/src/runtime/screen-storage.js";
import { ScreenRuntimeProvider, type ScreenRuntimeValue } from "../../../../../../core/client/src/runtime/screen-context.js";
import { createServerStoreRegistry } from "../../../../../../core/client/src/runtime/server-store.js";
import { bindActiveServerForTest, createFakeScreenSlots, createFakeServerConnection } from "../../../../../../core/client/src/runtime/fake-slots.js";
import { getServerScrollMemory } from "../../../../../../core/client/src/runtime/scroll-memory.js";
import { openConversationSurface } from "../../../../../workspace/client/conversation/conversation-surface-store.js";
import type { AgentConversationEntry } from "../../../../shared/chat-renderer.js";
import type { ConversationParticipant, ConversationSpeaker } from "../../../../shared/conversation/types.js";
import { noteSentBubbleEcho, SentBubbleContext } from "../../../composer-primitives/sent-bubble.js";
import { captureConversationPosition } from "./conversation-position.js";
import { GroupConversation, type ConversationLogSnapshot } from "./group-conversation.js";
import { ConversationCommodoreContext } from "./speaker-mark.js";
import { VIRTUALIZE_MIN_ITEMS } from "./group-conversation-virtual.js";

const COMMANDER: ConversationSpeaker = { kind: "commander", name: "지휘관", objectiveId: "obj-root" };
const COMMODORE: ConversationSpeaker = { kind: "commodore", name: "사령관", commodoreId: "comm-1" };
const HUMAN: ConversationSpeaker = { kind: "human", name: "사람" };

const DEFAULT_PARTICIPANTS: readonly ConversationParticipant[] = [
  { speaker: COMMODORE, activity: "idle" },
  { speaker: COMMANDER, activity: "idle" },
];

function makeMessage(index: number, overrides: Partial<Extract<AgentConversationEntry, { kind: "message" }>> = {}): Extract<AgentConversationEntry, { kind: "message" }> {
  return {
    kind: "message",
    id: `msg-${index}`,
    at: 1_700_000_000_000 + index * 1_000,
    objectiveId: "obj-root",
    speaker: index % 2 === 0 ? HUMAN : COMMANDER,
    text: `Message body #${index}`,
    streaming: false,
    ...overrides,
  };
}

function makeBoardAction(index: number, overrides: Partial<Extract<AgentConversationEntry, { kind: "board-action" }>> = {}): Extract<AgentConversationEntry, { kind: "board-action" }> {
  return {
    kind: "board-action",
    id: `act-${index}`,
    at: 1_700_000_000_000 + index * 1_000,
    speaker: COMMODORE,
    objectiveId: `obj-${index}`,
    action: "commence",
    actionKey: "commence",
    target: { id: `obj-${index}`, label: `목표 ${index}` },
    text: `Board action detail #${index}`,
    ...overrides,
  };
}

function makeConsult(index: number): AgentConversationEntry {
  return {
    kind: "delegation", via: "consult", id: `consult-${index}`,
    at: 1_700_000_000_000 + index * 1_000,
    sender: COMMANDER, recipients: [COMMODORE], text: "What next?", result: "", ok: true, received: true,
  };
}

function makeSnapshot(entries: readonly AgentConversationEntry[], overrides: Partial<ConversationLogSnapshot> = {}): ConversationLogSnapshot {
  return {
    rootObjectiveId: "obj-root",
    entries,
    participants: DEFAULT_PARTICIPANTS,
    working: [],
    decision: null,
    holds: [],
    preview: null,
    loading: false,
    truncated: false,
    unavailableObjectiveIds: [],
    ...overrides,
  };
}

interface LayoutHarness {
  readonly attach: (log: HTMLElement) => void;
  readonly rowHeights: Map<string, number>;
  readonly defaultRowHeight: number;
  readonly fireResize: (targets?: readonly Element[]) => void;
  readonly getRowViewportTop: (key: string) => number | null;
  readonly dispose: () => void;
}

/**
 * jsdom 에서 `.group-chat-log` 와 마운트 행/스페이서의 실제 세로 레이아웃 기하(높이·gap·scrollHeight·getBoundingClientRect)를
 * 일관되게 시뮬레이션하는 테스트 하니스. 마운트 전에 ResizeObserver 를 먼저 설치한다.
 */
const ORIGINAL_GET_RECT = HTMLElement.prototype.getBoundingClientRect;

function createGeometryHarness(
  options: { readonly viewportHeight?: number; readonly viewportWidth?: number; readonly gap?: number; readonly defaultRowHeight?: number } = {},
): LayoutHarness {
  const viewportHeight = options.viewportHeight ?? 600;
  const viewportWidth = options.viewportWidth ?? 720;
  const gap = options.gap ?? 12;
  const defaultRowHeight = options.defaultRowHeight ?? 80;
  const rowHeights = new Map<string, number>();
  let currentLog: HTMLElement | null = null;

  type ObserverEntry = { readonly cb: ResizeObserverCallback; readonly targets: Set<Element>; readonly instance: ResizeObserver };
  const observers: ObserverEntry[] = [];
  const OriginalResizeObserver = globalThis.ResizeObserver;
  class HarnessResizeObserver {
    private readonly record: ObserverEntry;
    constructor(cb: ResizeObserverCallback) {
      this.record = { cb, targets: new Set(), instance: this as unknown as ResizeObserver };
      observers.push(this.record);
    }
    observe(target: Element): void { this.record.targets.add(target); }
    unobserve(target: Element): void { this.record.targets.delete(target); }
    disconnect(): void {
      this.record.targets.clear();
      const idx = observers.indexOf(this.record);
      if (idx !== -1) observers.splice(idx, 1);
    }
  }
  vi.stubGlobal("ResizeObserver", HarnessResizeObserver);

  const heightOfChild = (el: Element): number => {
    if (el.hasAttribute("data-virtual-spacer")) {
      const parsed = Number.parseFloat((el as HTMLElement).style.height || "0");
      return Number.isFinite(parsed) ? parsed : 0;
    }
    if (el.hasAttribute("data-virtual-row")) {
      const key = el.getAttribute("data-virtual-key") ?? "";
      return rowHeights.get(key) ?? defaultRowHeight;
    }
    if (el.classList.contains("group-chat-older")) return 32;
    return 24;
  };

  const computeColumnMetrics = (log: HTMLElement): { readonly total: number; readonly tops: Map<Element, number>; readonly heights: Map<Element, number> } => {
    const column = log.firstElementChild;
    const tops = new Map<Element, number>();
    const heights = new Map<Element, number>();
    if (!column) return { total: 0, tops, heights };
    let y = 0;
    let count = 0;
    for (const child of Array.from(column.children)) {
      if (child.hasAttribute("data-virtual-a11y-expand")) continue;
      const h = heightOfChild(child);
      if (count > 0) y += gap;
      tops.set(child, y);
      heights.set(child, h);
      y += h;
      count += 1;
    }
    return { total: y, tops, heights };
  };

  const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement): DOMRect {
    const log = currentLog;
    if (!log) return ORIGINAL_GET_RECT.call(this);
    if (this === log) {
      return { x: 0, y: 0, top: 0, left: 0, width: viewportWidth, height: viewportHeight, right: viewportWidth, bottom: viewportHeight, toJSON: () => ({}) } as DOMRect;
    }
    const column = log.firstElementChild;
    if (column && this.parentElement === column) {
      const metrics = computeColumnMetrics(log);
      const topInCol = metrics.tops.get(this) ?? 0;
      const h = metrics.heights.get(this) ?? 0;
      const top = topInCol - log.scrollTop;
      return { x: 0, y: top, top, left: 0, width: viewportWidth, height: h, right: viewportWidth, bottom: top + h, toJSON: () => ({}) } as DOMRect;
    }
    if (column && log.contains(this)) {
      const row = this.closest<HTMLElement>("[data-virtual-row]");
      if (row && row.parentElement === column) {
        const metrics = computeColumnMetrics(log);
        const topInCol = metrics.tops.get(row) ?? 0;
        const h = metrics.heights.get(row) ?? 0;
        const top = topInCol - log.scrollTop;
        return { x: 0, y: top, top, left: 0, width: viewportWidth, height: h, right: viewportWidth, bottom: top + h, toJSON: () => ({}) } as DOMRect;
      }
    }
    return ORIGINAL_GET_RECT.call(this);
  });

  const attach = (log: HTMLElement) => {
    currentLog = log;
    Object.defineProperty(log, "clientHeight", { configurable: true, get: () => viewportHeight });
    Object.defineProperty(log, "clientWidth", { configurable: true, get: () => viewportWidth });
    Object.defineProperty(log, "scrollHeight", { configurable: true, get: () => Math.max(viewportHeight, computeColumnMetrics(log).total) });
  };

  const fireResize = (targets?: readonly Element[]) => {
    act(() => {
      for (const obs of [...observers]) {
        const matched = targets
          ? targets.filter((t) => obs.targets.has(t))
          : Array.from(obs.targets);
        if (matched.length === 0) continue;
        const entries = matched.map((target) => ({ target } as ResizeObserverEntry));
        obs.cb(entries, obs.instance);
      }
    });
  };

  const getRowViewportTop = (key: string): number | null => {
    const el = currentLog?.querySelector<HTMLElement>(`[data-virtual-key="${key}"]`);
    if (!el) return null;
    return el.getBoundingClientRect().top;
  };

  const dispose = () => {
    currentLog = null;
    rectSpy.mockRestore();
    if (OriginalResizeObserver === undefined) {
      delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
    } else {
      vi.stubGlobal("ResizeObserver", OriginalResizeObserver);
    }
  };

  return { attach, rowHeights, defaultRowHeight, fireResize, getRowViewportTop, dispose };
}

describe("GroupConversation mount-window integration contracts", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  function mountConversation(initialProps: React.ComponentProps<typeof GroupConversation>, wrapper?: (node: React.ReactNode) => React.ReactNode) {
    const harness = createGeometryHarness({ viewportHeight: 600, defaultRowHeight: 80 });
    cleanups.push(harness.dispose);
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root: Root = createRoot(host);
    cleanups.push(() => {
      act(() => { root.unmount(); });
      host.remove();
    });
    const render = (props: React.ComponentProps<typeof GroupConversation>) => {
      const node = <GroupConversation {...props} />;
      act(() => { root.render(wrapper ? wrapper(node) : node); });
    };
    render(initialProps);
    const log = host.querySelector<HTMLElement>(".group-chat-log")!;
    harness.attach(log);
    harness.fireResize();
    return { host, log, harness, render };
  }

  it("limits mounted rows on large conversations to viewport + overscan with accessible spacers and keeps bottom pin on append", () => {
    const entries = Array.from({ length: 200 }, (_, i) => makeMessage(i));
    const { log, harness, render } = mountConversation({ snapshot: makeSnapshot(entries), language: "en" });

    const mountedRows = log.querySelectorAll("[data-virtual-row]");
    expect(mountedRows.length).toBeGreaterThan(0);
    expect(mountedRows.length).toBeLessThan(45);
    expect(log.querySelector('[data-entry-id="msg-199"]')).not.toBeNull();
    expect(log.querySelector('[data-entry-id="msg-0"]')).toBeNull();

    // 스페이서는 보조기술에서 숨겨지고 log role 은 유지된다.
    expect(log.getAttribute("role")).toBe("log");
    const spacers = Array.from(log.querySelectorAll<HTMLElement>("[data-virtual-spacer]"));
    expect(spacers.length).toBeGreaterThan(0);
    for (const spacer of spacers) {
      expect(spacer.getAttribute("aria-hidden")).toBe("true");
      expect(spacer.getAttribute("role")).toBe("presentation");
    }

    // 바닥 고정 상태에서 새 메시지가 오면 최신 행이 마운트되고 바닥 고정이 유지된다.
    const appended = [...entries, makeMessage(200), makeMessage(201)];
    render({ snapshot: makeSnapshot(appended), language: "en" });
    harness.fireResize();
    expect(log.querySelector('[data-entry-id="msg-201"]')).not.toBeNull();
    expect(log.scrollTop).toBeGreaterThanOrEqual(log.scrollHeight - log.clientHeight - 1);

    // 짧은 대화(<= VIRTUALIZE_MIN_ITEMS)는 스페이서 없이 전체 마운트한다.
    const shortEntries = Array.from({ length: VIRTUALIZE_MIN_ITEMS - 4 }, (_, i) => makeMessage(i));
    render({ snapshot: makeSnapshot(shortEntries), language: "en" });
    expect(log.querySelectorAll("[data-virtual-spacer]").length).toBe(0);
    expect(log.querySelectorAll("[data-virtual-row]").length).toBe(shortEntries.length);
  });

  it("keeps other live messages in the tail while a local echo awaits its receipt", () => {
    vi.stubGlobal("CSS", { escape: (value: string) => value.replace(/([^\w-])/gu, "\\$1") });
    cleanups.push(() => vi.unstubAllGlobals());
    const entries = Array.from({ length: 80 }, (_, i) => makeMessage(i));
    const local = makeMessage(80);
    const other = makeMessage(81, { speaker: HUMAN, text: local.text });
    let clientSendId: string | undefined;
    const composer = <SentBubbleContext.Consumer>{(begin) => (
      <button onClick={(event) => { clientSendId = begin(event.currentTarget).clientSendId; }}>Send</button>
    )}</SentBubbleContext.Consumer>;
    const props = { composer, language: "en" } as const;
    const { host, log, render } = mountConversation({ snapshot: makeSnapshot(entries), ...props });
    act(() => { host.querySelector<HTMLButtonElement>(".group-chat-dock button")!.click(); });
    expect(clientSendId).toBeTruthy();
    act(() => { noteSentBubbleEcho(clientSendId, local.id); });
    render({ snapshot: makeSnapshot([...entries, local]), ...props });
    render({ snapshot: makeSnapshot([...entries, local, other]), ...props });
    expect(log.querySelector(`[data-entry-id="${other.id}"]`)?.textContent).toContain(other.text);
    expect(log.scrollTop).toBeGreaterThanOrEqual(log.scrollHeight - log.clientHeight - 1);
  });

  it("expires cleanly when a sent bubble target disconnects before the first rAF, and recovers when it reconnects in time", () => {
    vi.stubGlobal("CSS", { escape: (value: string) => value.replace(/([^\w-])/gu, "\\$1") });
    const queued = new Map<number, FrameRequestCallback>();
    let nextFrameId = 1;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      const id = nextFrameId++;
      queued.set(id, cb);
      return id;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      queued.delete(id);
    });
    cleanups.push(() => {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    });

    const flushFrame = (time: number) => {
      const batch = [...queued.entries()];
      queued.clear();
      for (const [, cb] of batch) cb(time);
    };

    const entries = Array.from({ length: 10 }, (_, i) => makeMessage(i));
    let finishSend: ((entryId?: string) => void) | null = null;
    const composer = <SentBubbleContext.Consumer>{(begin) => (
      <button onClick={(event) => { finishSend = begin(event.currentTarget).finish; }}>Send</button>
    )}</SentBubbleContext.Consumer>;
    const props = { composer, language: "en" } as const;

    // 1) 첫 rAF 전 target 소실 후 복귀하지 않으면 독립 만료 시각(470ms) 이후 무한 재시도 없이 종료한다.
    const lost = makeMessage(10, { speaker: HUMAN });
    const { host, log, render } = mountConversation({ snapshot: makeSnapshot(entries), ...props });
    act(() => { host.querySelector<HTMLButtonElement>(".group-chat-dock button")!.click(); });
    act(() => { finishSend?.(lost.id); });
    render({ snapshot: makeSnapshot([...entries, lost]), ...props });
    expect(host.querySelector("[data-sent-bubble]")).not.toBeNull();
    // 첫 rAF 전 target 행 제거
    render({ snapshot: makeSnapshot(entries), ...props });
    act(() => { flushFrame(100); });
    expect(queued.size).toBe(1);
    act(() => { flushFrame(600); });
    expect(queued.size).toBe(0);
    expect(host.querySelector("[data-sent-bubble]")).toBeNull();

    // 2) 첫 rAF 전 target이 잠시 끊겼다가 만료 전 새 노드로 복구되면 정상 착지까지 완료한다.
    const recovered = makeMessage(11, { speaker: HUMAN });
    act(() => { host.querySelector<HTMLButtonElement>(".group-chat-dock button")!.click(); });
    act(() => { finishSend?.(recovered.id); });
    render({ snapshot: makeSnapshot([...entries, recovered]), ...props });
    expect(host.querySelector("[data-sent-bubble]")).not.toBeNull();
    render({ snapshot: makeSnapshot(entries), ...props });
    act(() => { flushFrame(1000); });
    expect(queued.size).toBe(1);
    render({ snapshot: makeSnapshot([...entries, recovered]), ...props });
    act(() => { flushFrame(1100); });
    expect(host.querySelector("[data-sent-bubble]")).not.toBeNull();
    act(() => { flushFrame(1600); });
    expect(queued.size).toBe(0);
    expect(host.querySelector("[data-sent-bubble]")).toBeNull();
    expect(log.querySelector(`[data-entry-id="${recovered.id}"]`)).not.toBeNull();
  });

  it("preserves reading row anchor on dynamic height changes, older history prepend, and new message append while scrolled up", () => {
    const entries = Array.from({ length: 120 }, (_, i) => makeMessage(100 + i));
    const { log, harness, render } = mountConversation({ snapshot: makeSnapshot(entries), language: "en" });

    // 사용자가 위로 스크롤해 앞쪽(인덱스 ~10 부근)을 읽는다.
    act(() => {
      log.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -800 }));
      log.scrollTop = 920;
      log.dispatchEvent(new Event("scroll"));
    });
    const visibleBefore = Array.from(log.querySelectorAll<HTMLElement>("[data-virtual-row]"))
      .find((el) => el.getBoundingClientRect().bottom > 1 && el.getBoundingClientRect().top < 600)!;
    expect(visibleBefore).toBeTruthy();
    const anchorKey = visibleBefore.dataset.virtualKey!;
    const anchorIndex = Number.parseInt(visibleBefore.dataset.virtualIndex!, 10);
    const anchorTopBefore = harness.getRowViewportTop(anchorKey)!;

    // 1) 읽는 행 위쪽의 마운트 행이 동적으로 140px 커져도(이미지·마크다운 로드) 읽던 행의 화면 위치가 유지된다.
    const aboveRow = log.querySelector<HTMLElement>(`[data-virtual-index="${Math.max(0, anchorIndex - 2)}"]`)!;
    expect(aboveRow).toBeTruthy();
    harness.rowHeights.set(aboveRow.dataset.virtualKey!, 220);
    harness.fireResize([aboveRow]);
    expect(Math.abs((harness.getRowViewportTop(anchorKey) ?? Infinity) - anchorTopBefore)).toBeLessThan(1);

    // 2) 이전 기록 40건을 앞에 prepend 해도 읽던 행이 언마운트되지 않고 같은 화면 좌표를 유지한다.
    const topBeforePrepend = harness.getRowViewportTop(anchorKey)!;
    const olderBatch = Array.from({ length: 40 }, (_, i) => makeMessage(60 + i));
    const withOlder = [...olderBatch, ...entries];
    render({ snapshot: makeSnapshot(withOlder), language: "en" });
    expect(log.querySelector(`[data-virtual-key="${anchorKey}"]`)).not.toBeNull();
    expect(Math.abs((harness.getRowViewportTop(anchorKey) ?? Infinity) - topBeforePrepend)).toBeLessThan(1);

    // 3) 위로 읽는 도중 새 메시지가 바닥에 도착해도 바닥으로 튀지 않고 읽던 행을 지킨다.
    const scrollBeforeAppend = log.scrollTop;
    const withAppended = [...withOlder, makeMessage(220), makeMessage(221)];
    render({ snapshot: makeSnapshot(withAppended), language: "en" });
    harness.fireResize();
    expect(log.scrollTop).toBe(scrollBeforeAppend);
    expect(Math.abs((harness.getRowViewportTop(anchorKey) ?? Infinity) - topBeforePrepend)).toBeLessThan(1);

    // 4) 읽기 중 Home → 이전 페이지 추가 후 로그에서 End 키를 누르면 꼬리 실측 높이가 추정보다 커지고(+96px)
    //    구 추정 끝 좌표로 잔여 scroll 이벤트가 들어와도 bottomDistance=0·data-reading=false 로 바닥 고정을 회복한다.
    act(() => {
      log.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -9000 }));
      log.scrollTop = 0;
      log.dispatchEvent(new Event("scroll"));
    });
    const moreOlder = Array.from({ length: 30 }, (_, i) => makeMessage(30 + i));
    const withMoreOlder = [...moreOlder, ...withAppended];
    render({ snapshot: makeSnapshot(withMoreOlder), language: "en" });
    const chatRoot = log.closest<HTMLElement>(".group-chat")!;
    expect(chatRoot.hasAttribute("data-reading")).toBe(true);

    // 꼬리 마지막 행이 추정보다 96px 더 크다고 가정
    harness.rowHeights.set("msg-221", 176);
    const endEvent = new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true });
    act(() => {
      log.dispatchEvent(endEvent);
    });
    expect(endEvent.defaultPrevented).toBe(false);
    // End 직후 구 추정 끝(96px 위)으로 잔여 스무스 스크롤이 들어오고 꼬리 ResizeObserver 가 다시 울려도 바닥에 고정된다.
    const maxAfterEnd = log.scrollHeight - log.clientHeight;
    act(() => {
      log.scrollTop = Math.max(0, maxAfterEnd - 96);
      log.dispatchEvent(new Event("scroll"));
    });
    harness.fireResize();
    expect(log.scrollHeight - log.clientHeight - log.scrollTop).toBeLessThanOrEqual(1);
    expect(chatRoot.hasAttribute("data-reading")).toBe(false);

    // 바닥 고정 회복 뒤 새 메시지가 오면 계속 바닥을 추적한다.
    const afterEndMsg = [...withMoreOlder, makeMessage(222)];
    render({ snapshot: makeSnapshot(afterEndMsg), language: "en" });
    harness.fireResize();
    expect(log.querySelector('[data-entry-id="msg-222"]')).not.toBeNull();
    expect(log.scrollHeight - log.clientHeight - log.scrollTop).toBeLessThanOrEqual(1);
    expect(chatRoot.hasAttribute("data-reading")).toBe(false);
  });

  it("preserves both window-find (Cmd+F/G/F3 -> Escape) and off-screen reveal (with older paging & consultation auto-expand) separately", () => {
    const recentEntries: AgentConversationEntry[] = [
      ...Array.from({ length: 80 }, (_, i) => makeMessage(100 + i)),
      makeConsult(180),
      ...Array.from({ length: 20 }, (_, i) => makeMessage(181 + i)),
    ];
    const applied = vi.fn();
    const { log, render, harness } = mountConversation({
      snapshot: makeSnapshot(recentEntries),
      language: "en",
      commodoreExchanges: true,
      reveal: { entryId: "consult-12", nonce: 1, applied },
    });

    // 아직 이전 페이지에 있는 consult-12 는 소비되지 않는다.
    expect(applied).not.toHaveBeenCalled();

    // 경로 A: 추가 페이지가 앞에 도착해 consult-12 가 화면 밖(앞쪽)에 생기면 전체를 풀지 않고 해당 창만 마운트·이동·펼침 후 applied 호출.
    const olderPage: AgentConversationEntry[] = [
      ...Array.from({ length: 12 }, (_, i) => makeMessage(i)),
      makeConsult(12),
      ...Array.from({ length: 87 }, (_, i) => makeMessage(13 + i)),
    ];
    const allEntries = [...olderPage, ...recentEntries];
    render({
      snapshot: makeSnapshot(allEntries),
      language: "en",
      commodoreExchanges: true,
      reveal: { entryId: "consult-12", nonce: 1, applied },
    });
    expect(applied).toHaveBeenCalledTimes(1);
    const revealedNode = log.querySelector<HTMLElement>('[data-entry-id="consult-12"]');
    expect(revealedNode).not.toBeNull();
    expect(revealedNode!.classList.contains("is-revealed")).toBe(true);
    // reveal 경로는 전체 200+ 행을 풀지 않고 대상 주변 창만 마운트한다.
    expect(log.querySelectorAll("[data-virtual-row]").length).toBeLessThan(50);

    // 경로 B: End 로 바닥에 고정한 직후 ⌘F 창 찾기 키를 누르면 전체 DOM 이 즉시 마운트되고,
    // 바닥 근처 클램프 scroll(비제스처)·외부 scrollIntoView 이동·ResizeObserver 가 와도 바닥으로 되돌리지 않는다.
    const chatRoot = log.closest<HTMLElement>(".group-chat")!;
    act(() => {
      log.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }));
    });
    expect(chatRoot.hasAttribute("data-reading")).toBe(false);
    expect(log.querySelector('[data-entry-id="msg-20"]')).toBeNull();

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "f", metaKey: true, bubbles: true }));
    });
    expect(chatRoot.hasAttribute("data-reading")).toBe(true);
    expect(log.querySelector('[data-entry-id="msg-20"]')).not.toBeNull();
    expect(log.querySelector('[data-entry-id="msg-199"]')).not.toBeNull();
    expect(log.querySelectorAll("[data-virtual-spacer]").length).toBe(0);

    // ⌘F 직후 바닥 근처에서 사람 입력 없는 서브픽셀 클램프 scroll 이 와도 따라가기(data-reading=false)가 재점화되지 않는다.
    const bottomBeforeFindJump = Math.max(0, log.scrollHeight - log.clientHeight);
    act(() => {
      log.scrollTop = Math.max(0, bottomBeforeFindJump - 0.5);
      log.dispatchEvent(new Event("scroll"));
    });
    expect(chatRoot.hasAttribute("data-reading")).toBe(true);

    // window.find + scrollIntoView 로 앞쪽 매치 행(msg-20)으로 이동한 직후 onScroll 전후로 RO 가 울려도 좌표가 유지된다.
    const jumpTargetTop = 1800;
    harness.rowHeights.set("msg-20", 136);
    act(() => {
      log.scrollTop = jumpTargetTop;
    });
    harness.fireResize();
    expect(log.scrollTop).toBe(jumpTargetTop);
    act(() => {
      log.dispatchEvent(new Event("scroll"));
    });
    expect(log.scrollTop).toBe(jumpTargetTop);
    expect(chatRoot.hasAttribute("data-reading")).toBe(true);

    // Escape 로 창 찾기를 닫으면 현재 매치 위치 기준으로 가상화 창에 안전 복귀한다.
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(log.querySelectorAll("[data-virtual-spacer]").length).toBeGreaterThan(0);
    expect(log.querySelectorAll("[data-virtual-row]").length).toBeLessThan(50);
    expect(log.querySelector('[data-entry-id="msg-20"]')).not.toBeNull();

    // 사람이 직접 바닥으로 스크롤(제스처)하면 다시 바닥 추적이 켜진다.
    act(() => {
      log.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 20000 }));
      log.scrollTop = Math.max(0, log.scrollHeight - log.clientHeight);
      log.dispatchEvent(new Event("scroll"));
    });
    expect(chatRoot.hasAttribute("data-reading")).toBe(false);
  });

  it("pins focused and expanded (<details>) rows off-screen in document order and expands cleanly when Tab/Shift+Tab crosses unmounted boundaries", () => {
    const entries: AgentConversationEntry[] = [];
    for (let i = 0; i < 90; i += 1) {
      if (i === 2) {
        entries.push(makeBoardAction(2, { id: "msg-2" }));
      } else if (i === 5) {
        entries.push(makeBoardAction(5));
      } else {
        entries.push(makeMessage(i, {
          speaker: i === 88 ? COMMANDER : HUMAN,
        }));
      }
    }
    const { host, log } = mountConversation({
      snapshot: makeSnapshot(entries),
      language: "en",
      older: { label: "Load older", loading: false, load: vi.fn() },
      composer: <button type="button" data-testid="composer-btn">Send</button>,
    });

    // 1) 맨 위로 스크롤해 msg-2 에 포커스하고 act-5(<details>)를 펼친 뒤 맨 아래로 스크롤한다.
    act(() => {
      log.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -9000 }));
      log.scrollTop = 0;
      log.dispatchEvent(new Event("scroll"));
    });
    const actionSummary = log.querySelector<HTMLElement>('[data-entry-id="msg-2"] summary')!;
    const detailsEl = log.querySelector<HTMLDetailsElement>('[data-entry-id="act-5"]')!;
    expect(actionSummary).not.toBeNull();
    expect(detailsEl).not.toBeNull();
    act(() => {
      actionSummary.focus();
      detailsEl.open = true;
      detailsEl.dispatchEvent(new Event("toggle"));
    });

    act(() => {
      log.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 9000 }));
      log.scrollTop = log.scrollHeight - log.clientHeight;
      log.dispatchEvent(new Event("scroll"));
    });
    // 화면 밖으로 나가도 포커스 행(msg-2)과 펼친 <details> 행(act-5)은 언마운트되지 않고 상태·포커스를 보존한다.
    expect(document.activeElement).toBe(actionSummary);
    expect(log.querySelector<HTMLDetailsElement>('[data-entry-id="act-5"]')?.open).toBe(true);
    expect(log.querySelectorAll("[data-virtual-spacer]").length).toBeGreaterThan(0);

    // 2) 문서 순서 보존: 핀 행과 창 행이 항상 엄격한 오름차순으로 배치된다.
    const mountedIndices = Array.from(log.querySelectorAll<HTMLElement>("[data-virtual-row]"))
      .map((el) => Number.parseInt(el.dataset.virtualIndex!, 10));
    for (let i = 1; i < mountedIndices.length; i += 1) {
      expect(mountedIndices[i]!).toBeGreaterThan(mountedIndices[i - 1]!);
    }

    // 3) 핀 행(msg-2)에서 Tab 으로 비마운트 간격을 넘으려 하면 preventDefault 없이 전체 읽기 모드로 동기 확장해
    //    브라우저 기본 탭 순서가 중간 링크·단추를 하나도 건너뛰지 않도록 한다.
    const tabEvent = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    act(() => {
      actionSummary.dispatchEvent(tabEvent);
    });
    expect(tabEvent.defaultPrevented).toBe(false);
    expect(log.querySelectorAll("[data-virtual-spacer]").length).toBe(0);
    expect(log.querySelectorAll("[data-virtual-row]").length).toBe(entries.length);

    // 4) 별도 인스턴스에서 「Load older」→Tab 및 컴포저→Shift+Tab 경계 진입도 전체 읽기 모드로 동기 확장한다.
    const olderMount = mountConversation({
      snapshot: makeSnapshot(entries),
      language: "en",
      older: { label: "Load older", loading: false, load: vi.fn() },
      composer: <button type="button" data-testid="composer-btn-2">Send</button>,
    });
    const olderBtn = olderMount.log.querySelector<HTMLButtonElement>(".group-chat-older")!;
    expect(olderMount.log.querySelector('[data-entry-id="msg-2"]')).toBeNull();
    const olderTab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    act(() => {
      olderBtn.focus();
      olderBtn.dispatchEvent(olderTab);
    });
    expect(olderTab.defaultPrevented).toBe(false);
    expect(olderMount.log.querySelector('[data-entry-id="msg-2"]')).not.toBeNull();

    const dockMount = mountConversation({
      snapshot: makeSnapshot(entries),
      language: "en",
      composer: <button type="button" data-testid="composer-btn-3">Send</button>,
    });
    act(() => {
      dockMount.log.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -9000 }));
      dockMount.log.scrollTop = 0;
      dockMount.log.dispatchEvent(new Event("scroll"));
    });
    expect(dockMount.log.querySelector('[data-entry-id="msg-88"]')).toBeNull();
    const composerBtn3 = dockMount.host.querySelector<HTMLButtonElement>('[data-testid="composer-btn-3"]')!;
    const shiftTab = new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true });
    act(() => {
      composerBtn3.focus();
      composerBtn3.dispatchEvent(shiftTab);
    });
    expect(shiftTab.defaultPrevented).toBe(false);
    expect(dockMount.log.querySelector('[data-entry-id="msg-88"]')).not.toBeNull();
    expect(host).toBeTruthy();
  });

  it("resumes a paged conversation once and yields to the reader while history is loading", () => {
    const entries = Array.from({ length: 240 }, (_, i) => makeMessage(i));
    const load = vi.fn();
    const props = {
      language: "en" as const,
      readingPosition: { entryId: "msg-32" },
      older: { label: "Older", loading: false, load },
    };
    const recent = makeSnapshot(entries.slice(100));
    const { log, harness, render } = mountConversation({ ...props, snapshot: recent });
    expect(captureConversationPosition(log)).toBeUndefined();
    render({ ...props, snapshot: recent });
    expect(load).toHaveBeenCalledTimes(1);
    render({ ...props, snapshot: makeSnapshot(entries) });
    harness.fireResize();
    expect(captureConversationPosition(log)).toEqual(props.readingPosition);

    const next = { ...props, readingPosition: { entryId: "msg--1" } };
    render({ ...next, snapshot: makeSnapshot(entries) });
    expect(load).toHaveBeenCalledTimes(2);
    act(() => {
      log.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 300 }));
      log.scrollTop += 300;
      log.dispatchEvent(new Event("scroll"));
    });
    const chosen = captureConversationPosition(log);
    expect(chosen?.entryId).toBeDefined();
    expect(chosen).not.toEqual(props.readingPosition);
    render({ ...next, readingPosition: { ...next.readingPosition }, snapshot: makeSnapshot([makeMessage(-1), ...entries]) });
    harness.fireResize();
    expect(captureConversationPosition(log)).toEqual(chosen);
  });

  it("restores the previously read row anchor on re-entry to a large virtualized conversation", () => {
    const connA = createFakeServerConnection({ id: "srv-a", kind: "home", status: "open" });
    const fake = createFakeScreenSlots({ connections: [connA] });
    const storage = createScreenStorage({ backend: fake.storage });
    const servers = createServerStoreRegistry({ connections: fake.slots.connections, screenStorage: storage });
    const runtime: ScreenRuntimeValue = { slots: fake.slots, storage, servers };
    const serverA = servers.get("srv-a")!;
    const unbind = bindActiveServerForTest(serverA);
    cleanups.push(() => {
      unbind();
      servers.disposeAll();
      storage.dispose();
    });

    const entries = Array.from({ length: 140 }, (_, i) => makeMessage(i));
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root: Root = createRoot(host);
    cleanups.push(() => {
      act(() => { root.unmount(); });
      host.remove();
    });

    const renderWithRuntime = (mounted: boolean, snapshot?: ConversationLogSnapshot) => {
      act(() => {
        root.render(
          <ScreenRuntimeProvider value={runtime}>
            {mounted && snapshot ? (
              <ConversationCommodoreContext.Provider value="comm-1">
                <GroupConversation snapshot={snapshot} language="en" />
              </ConversationCommodoreContext.Provider>
            ) : null}
          </ScreenRuntimeProvider>,
        );
      });
    };

    const h1 = createGeometryHarness({ viewportHeight: 600, defaultRowHeight: 80 });
    cleanups.push(h1.dispose);
    renderWithRuntime(true, makeSnapshot(entries, { rootObjectiveId: null }));
    const log1 = host.querySelector<HTMLElement>(".group-chat-log")!;
    h1.attach(log1);
    h1.fireResize();

    // 중간 행 부근(scrollTop = 3600)으로 스크롤해 읽는다.
    act(() => {
      log1.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -4000 }));
      log1.scrollTop = 3600;
      log1.dispatchEvent(new Event("scroll"));
    });
    const readRow = Array.from(log1.querySelectorAll<HTMLElement>("[data-virtual-row]"))
      .find((el) => el.getBoundingClientRect().bottom > 1 && el.getBoundingClientRect().top < 600)!;
    const readKey = readRow.dataset.virtualKey!;
    const readOffset = readRow.getBoundingClientRect().top;

    // 화면 이탈(언마운트) 후 재진입(비동기 loading -> 데이터 도착).
    h1.dispose();
    renderWithRuntime(false);
    const h2 = createGeometryHarness({ viewportHeight: 600, defaultRowHeight: 80 });
    cleanups.push(h2.dispose);
    renderWithRuntime(true, makeSnapshot([], { rootObjectiveId: null, loading: true }));
    const log2 = host.querySelector<HTMLElement>(".group-chat-log")!;
    h2.attach(log2);
    h2.fireResize();

    renderWithRuntime(true, makeSnapshot(entries, { rootObjectiveId: null, loading: false }));
    h2.fireResize();

    // 재진입 직후 읽던 행이 마운트되어 있고 같은 화면 오프셋으로 복원되며 전체를 마운트하지 않는다.
    expect(log2.querySelector(`[data-virtual-key="${readKey}"]`)).not.toBeNull();
    expect(log2.querySelectorAll("[data-virtual-row]").length).toBeLessThan(45);
    expect(Math.abs((h2.getRowViewportTop(readKey) ?? Infinity) - readOffset)).toBeLessThan(1);

    // 같은 첫 번째 사령관 참여자를 공유하는 태스크포스라도 각 태스크포스별 scrollKey 를 격리해
    // 이전 1:1/다른 TF 의 scrollTop=0 스냅숏이 새 TF 로 누수되지 않고, scrollTop=0 복원·리사이즈에서도 상단 행이 즉시 마운트된다.
    h2.dispose();
    renderWithRuntime(false);
    getServerScrollMemory(serverA).save("commodore-chat:comm-1", {
      scrollTop: 0,
      following: false,
      bottomDistance: 3200,
      anchorKey: "foreign-entry",
      anchorOffset: 0,
    });
    const tfParticipants: readonly ConversationParticipant[] = [
      { speaker: COMMODORE, activity: "idle" },
      { speaker: { kind: "commodore", name: "사령관 2", commodoreId: "comm-2" }, activity: "idle" },
    ];
    act(() => {
      openConversationSurface("taskforce", { taskforceId: "tf-15" }, serverA);
    });
    const h3 = createGeometryHarness({ viewportHeight: 600, defaultRowHeight: 80 });
    cleanups.push(h3.dispose);
    act(() => {
      root.render(
        <ScreenRuntimeProvider value={runtime}>
          <GroupConversation snapshot={makeSnapshot([], { rootObjectiveId: null, participants: [], loading: true })} language="en" />
        </ScreenRuntimeProvider>,
      );
    });
    const log3 = host.querySelector<HTMLElement>(".group-chat-log")!;
    h3.attach(log3);
    h3.fireResize();
    act(() => {
      root.render(
        <ScreenRuntimeProvider value={runtime}>
          <GroupConversation snapshot={makeSnapshot(entries, { rootObjectiveId: null, participants: tfParticipants, loading: false })} language="en" />
        </ScreenRuntimeProvider>,
      );
    });
    h3.fireResize();
    expect(log3.scrollTop).toBeGreaterThan(0);
    expect(log3.querySelector(`[data-entry-id="msg-${entries.length - 1}"]`)).not.toBeNull();

    // 리사이즈 후 scrollTop=0 으로 이동했을 때도 빈 스페이서에 갇히지 않고 첫 행이 즉시 마운트된다.
    act(() => {
      log3.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -12000 }));
      log3.scrollTop = 0;
      log3.dispatchEvent(new Event("scroll"));
    });
    h3.fireResize();
    expect(log3.scrollTop).toBe(0);
    expect(log3.querySelector('[data-entry-id="msg-0"]')).not.toBeNull();
  });

  it("exposes a discoverable screen-reader full-log control without changing AX log name or Tab order, and preserves consultation expanded state off-screen", () => {
    const entries: AgentConversationEntry[] = [
      makeMessage(0, { text: "oldest hidden line" }),
      makeConsult(1),
      ...Array.from({ length: 80 }, (_, i) => makeMessage(2 + i)),
      makeConsult(90),
    ];
    const { log } = mountConversation({
      snapshot: makeSnapshot(entries),
      language: "ko",
      commodoreExchanges: true,
    });

    // 기준선과 동일한 AX log 이름('그룹 대화') 보존.
    expect(log.getAttribute("role")).toBe("log");
    expect(log.getAttribute("aria-label")).toBe("그룹 대화");

    // 1) 위로 스크롤해 접혀 있던 과거 자문(consult-1)을 펼친 뒤 다시 바닥으로 내려와도 펼쳐진 채 고정된다.
    act(() => {
      log.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -9000 }));
      log.scrollTop = 0;
      log.dispatchEvent(new Event("scroll"));
    });
    const ribbon = log.querySelector<HTMLButtonElement>('[data-entry-id="consult-1"] .dispatch-flow-ribbon')!;
    expect(ribbon).not.toBeNull();
    act(() => {
      ribbon.click();
    });
    expect(log.querySelector('.dispatch-exchange[data-entry-ids="consult-1"]')).not.toBeNull();

    act(() => {
      log.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 9000 }));
      log.scrollTop = log.scrollHeight - log.clientHeight;
      log.dispatchEvent(new Event("scroll"));
    });
    expect(log.querySelector('.dispatch-exchange[data-entry-ids="consult-1"]')).not.toBeNull();

    // 2) 스크린리더 읽기 커서가 aria-hidden spacer 너머 숨겨진 기록을 발견·확장할 수 있으며 tabIndex=-1 로 Tab 순서를 바꾸지 않는다.
    const earlierExpandBtn = log.querySelector<HTMLButtonElement>('[data-virtual-a11y-expand="earlier"]');
    expect(earlierExpandBtn).not.toBeNull();
    expect(earlierExpandBtn!.tabIndex).toBe(-1);
    expect(earlierExpandBtn!.textContent).toContain("숨겨진 이전 기록");
    expect(log.querySelector('[data-entry-id="msg-0"]')).toBeNull();

    // 스크린리더 경계 단추에 포커스 후 활성화하면 전체 기록이 마운트되고 activeElement 가 BODY 로 떨어지지 않고
    // 원래 경계에 이어지는 논리 행(msg-0)으로 포커스가 인계되며 Escape 로도 풀리지 않는다.
    act(() => {
      earlierExpandBtn!.focus();
      earlierExpandBtn!.click();
    });
    const firstRow = log.querySelector<HTMLElement>('[data-virtual-key="msg-0"]');
    expect(firstRow).not.toBeNull();
    expect(document.activeElement).toBe(firstRow);
    expect(document.activeElement).not.toBe(document.body);
    expect(log.querySelectorAll("[data-virtual-spacer]").length).toBe(0);

    // 포커스가 떠나면 임시 tabindex 는 정리되어 일반 클릭/탭 동작을 오염시키지 않는다.
    act(() => {
      firstRow!.blur();
    });
    expect(firstRow!.hasAttribute("tabindex")).toBe(false);

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(log.querySelector('[data-entry-id="msg-0"]')).not.toBeNull();
  });

  it("preserves local state of interacted OpenUI form, checklist, and sent action rows off-screen while still unmounting uninteracted OpenUI rows", async () => {
    const formMd = ["```openui-lang", 'root = Card("입력", [Form([Input("pr", "PR"), Select("mode", "방식", ["병합", "대기"])], "{pr}을 {mode}", "보내기")])', "```"].join("\n");
    const checklistMd = ["```openui-lang", 'root = Card("확인", [Checklist([CheckItem("항목 A", "A"), CheckItem("항목 B", "B")], "선택: {selected}", "전송")])', "```"].join("\n");
    const actionMd = ["```openui-lang", 'root = Card("실행", [Actions([Button("요약 요청", @ToAssistant("요약해 줘"))])])', "```"].join("\n");
    const idleMd = ["```openui-lang", 'root = Card("유휴", [Checklist([CheckItem("하나", "1"), CheckItem("둘", "2")], "선택: {selected}", "전송")])', "```"].join("\n");

    const entries: AgentConversationEntry[] = [
      makeMessage(0, { speaker: COMMANDER, text: formMd }),
      makeMessage(1, { speaker: COMMANDER, text: checklistMd }),
      makeMessage(2, { speaker: COMMANDER, text: actionMd }),
      makeMessage(3, { speaker: COMMANDER, text: idleMd }),
      ...Array.from({ length: 85 }, (_, i) => makeMessage(4 + i)),
    ];
    const onOpenUISend = vi.fn();
    const { log } = mountConversation({
      snapshot: makeSnapshot(entries),
      language: "ko",
      onOpenUISend,
    });

    // 맨 위로 스크롤해 OpenUI 4개 행을 마운트하고 하이드레이션 완료를 기다린다.
    act(() => {
      log.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -9000 }));
      log.scrollTop = 0;
      log.dispatchEvent(new Event("scroll"));
    });
    await vi.waitFor(() => {
      expect(log.querySelector('[data-entry-id="msg-0"] [data-openui-owned] input.openui-input')).not.toBeNull();
      expect(log.querySelector('[data-entry-id="msg-1"] [data-openui-owned] input.openui-checkbox')).not.toBeNull();
      expect(log.querySelector('[data-entry-id="msg-2"] [data-openui-owned] button.openui-button')).not.toBeNull();
      expect(log.querySelector('[data-entry-id="msg-3"] [data-openui-owned] input.openui-checkbox')).not.toBeNull();
    }, { timeout: 5000 });

    // 1) msg-0 Form 입력 및 Select 변경 + 입력창 안에서의 End 키는 로그 바닥 고정을 탈취하지 않는다.
    const formInput = log.querySelector<HTMLInputElement>('[data-entry-id="msg-0"] input.openui-input')!;
    const formSelect = log.querySelector<HTMLSelectElement>('[data-entry-id="msg-0"] select.openui-select')!;
    act(() => {
      formInput.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(formInput, "2905");
      formInput.dispatchEvent(new Event("input", { bubbles: true }));
      const inputEnd = new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true });
      formInput.dispatchEvent(inputEnd);
      expect(inputEnd.defaultPrevented).toBe(false);
      formSelect.value = "1";
      formSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(log.scrollTop).toBe(0);
    expect(formInput.value).toBe("2905");
    expect(formSelect.value).toBe("1");

    // 2) msg-1 Checklist 체크
    const checkInput = log.querySelector<HTMLInputElement>('[data-entry-id="msg-1"] input.openui-checkbox')!;
    act(() => {
      checkInput.click();
    });
    expect(checkInput.checked).toBe(true);

    // 3) msg-2 Action 단추 클릭 (jsdom 은 isTrusted=true 를 생성할 수 없어 sent 잠금 양성 실행은 실앱 검증 대상이나,
    //    동일한 OpenUI 단추 클릭이 해당 행을 핀 고정해 OpenUI React 루트 언마운트를 막는지 확인한다.)
    const actionBtn = log.querySelector<HTMLButtonElement>('[data-entry-id="msg-2"] [data-openui-owned] button.openui-button')!;
    const ownedViewBefore = log.querySelector('[data-entry-id="msg-2"] [data-openui-owned]');
    act(() => {
      actionBtn.click();
    });

    // 포커스를 대화 밖으로 옮겨 포커스 핀에 기대지 않고 순수 상호작용 상태 보존만 검증한다.
    act(() => {
      (document.activeElement as HTMLElement | null)?.blur();
    });

    // 4) 맨 아래로 스크롤해 msg-0..3 을 뷰포트 밖으로 보낸다.
    act(() => {
      log.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 9000 }));
      log.scrollTop = log.scrollHeight - log.clientHeight;
      log.dispatchEvent(new Event("scroll"));
    });

    // 상호작용하지 않은 OpenUI 행(msg-3)은 강제 마운트되지 않고 정상 언마운트된다.
    expect(log.querySelector('[data-entry-id="msg-3"]')).toBeNull();

    // 상호작용한 OpenUI 행(msg-0, msg-1, msg-2)은 언마운트되지 않고 지역 상태·소유 루트를 유지한다.
    expect(log.querySelector<HTMLInputElement>('[data-entry-id="msg-0"] input.openui-input')?.value).toBe("2905");
    expect(log.querySelector<HTMLSelectElement>('[data-entry-id="msg-0"] select.openui-select')?.value).toBe("1");
    expect(log.querySelector<HTMLInputElement>('[data-entry-id="msg-1"] input.openui-checkbox')?.checked).toBe(true);
    expect(log.querySelector('[data-entry-id="msg-2"] [data-openui-owned]')).toBe(ownedViewBefore);
  });
});
