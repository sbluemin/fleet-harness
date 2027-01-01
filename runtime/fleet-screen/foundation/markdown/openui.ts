/**
 * OpenUI 하이드레이터 — 정제된 자리표시자 옆의 소유 칸에 블록별 React 루트를 둔다.
 * 원문·확정 여부가 바뀌면 같은 루트를 갱신하고, 블록 제거·호스트 해제 때 루트를 걷는다.
 * 렌더러에는 정제한 원문만 넘긴다. 확정 실패 시에만 원문을 읽기 전용 텍스트로 펼칠 수 있다.
 * 렌더러는 처음 블록을 만날 때 지연 로드한다. 모듈 상태는 이 번들 안에서만 쓰며 다른 번들과 조율하지 않는다.
 * 전송·초안·열기 포트는 설치 root마다 주입하고 React 컴포넌트의 클릭 클로저로만 건넨다. DOM 속성은 행동의 권한이 아니다.
 */

import { decodeMermaidSource } from "@fleet-console/markdown/core";
import { FeatureErrorBoundary } from "@fleet-console/ui/react";
import { createElement, Fragment } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";

import type { OpenUIEntityAvatarRenderer, OpenUIRenderLabels, OpenUIState, OpenUITone } from "./openui-library.js";

export interface OpenUIHydratorLabels extends OpenUIRenderLabels {
  /** 뿌리 문장이 아직 오지 않은 블록의 한 줄 보조 글자. */
  readonly pending: string;
  readonly unavailableCard: string;
  readonly viewSource: string;
  readonly omitted: (count: number) => string;
}

export type { OpenUIEntityAvatarRenderer, OpenUIRenderLabels, OpenUIState, OpenUITone };

import type { OpenUIDraftPort, OpenUIOpenPort, OpenUISendPort } from "@fleet-console/openui/actions";
export { composeChecklistDraft, composeDraft, parseOpenUIOpenTarget, sendableDraft, sendableReply } from "@fleet-console/openui/actions";
export type { OpenUIDraftPort, OpenUIEntityAvatarState, OpenUIEntityBadgeTone, OpenUIIdentityTone, OpenUIOpenPort, OpenUIOpenTarget, OpenUIResolvedEntity, OpenUISendPort } from "@fleet-console/openui/actions";

type Library = typeof import("./openui-library.js");
interface Content {
  readonly original: string;
  readonly final: boolean;
  readonly card: { library: Library; source: string; omitted: number } | null;
}
interface Mounted {
  readonly root: Root;
  readonly view: HTMLElement;
  content: Content;
}
interface Installation {
  configure(labels: OpenUIHydratorLabels, send: OpenUISendPort | null, open: OpenUIOpenPort | null, draft: OpenUIDraftPort | null, renderEntityAvatar: OpenUIEntityAvatarRenderer | null): void;
  dispose(): void;
}

const BLOCK_SELECTOR = ".openui-block[data-openui-source]";
const OWNED_SELECTOR = ":scope > [data-openui-owned]";
export const DEFAULT_OPENUI_LABELS: OpenUIHydratorLabels = {
  pending: "Drawing…",
  unavailableCard: "Couldn’t display this card.",
  viewSource: "View source",
  omitted: (count) => count === 1 ? "1 item omitted" : `${count} items omitted`,
  states: { todo: "Queued", running: "Running", waiting: "Waiting", done: "Done", blocked: "Blocked" },
  tones: { good: "Good", warn: "Caution", bad: "Problem" },
  open: "Open",
  unavailable: "Unavailable",
  copy: "Copy",
  copied: "Copied",
  fillDraft: "Edit in input",
  draftFilled: "Filled",
  sent: "Sent",
  previewLabel: "Message to send",
  selectedCount: "{count} selected",
  selectOneHint: "Select at least one item",
  cardView: "Cards",
  tableView: "Table",
  entityKinds: { commodore: "Commodore", taskforce: "TaskForce", objective: "Objective", mission: "Mission", https: "Link" },
};

const installations = new WeakMap<Element, Installation>();
const roots = new WeakMap<HTMLElement, Mounted>();
let libraryLoader: Promise<Library> | null = null;

function loadLibrary(): Promise<Library> {
  libraryLoader ??= import("./openui-library.js").catch((error: unknown) => { libraryLoader = null; throw error; });
  return libraryLoader;
}

/** 같은 root에 다시 설치하면 라벨·포트만 갱신해 단추 노드와 초점을 지킨다. */
export function installOpenUIHydrator(root: Element, nextLabels?: OpenUIHydratorLabels, send?: OpenUISendPort | null, open?: OpenUIOpenPort | null, draft?: OpenUIDraftPort | null, renderEntityAvatar?: OpenUIEntityAvatarRenderer | null): void {
  const existing = installations.get(root);
  if (existing) {
    existing.configure(nextLabels ?? DEFAULT_OPENUI_LABELS, send ?? null, open ?? null, draft ?? null, renderEntityAvatar ?? null);
    return;
  }
  let labels = nextLabels ?? DEFAULT_OPENUI_LABELS;
  let port = send ?? null;
  let openPort = open ?? null;
  let draftPort = draft ?? null;
  let entityAvatarRenderer = renderEntityAvatar ?? null;
  let disposed = false;
  const generations = new WeakMap<HTMLElement, number>();
  // 제거된 블록도 찾을 수 있도록 설치마다 소유 블록을 추적한다. 전역 맵은 약한 참조만 갖는다.
  const mine = new Set<HTMLElement>();
  const release = (block: HTMLElement) => {
    const mounted = roots.get(block);
    if (!mounted) return;
    roots.delete(block);
    mine.delete(block);
    // StrictMode 해제→재설치가 같은 컨테이너에 createRoot를 두 번 걸지 않도록 소유 칸은 즉시 뗀다.
    mounted.view.remove();
    block.removeAttribute("data-openui-state");
    // 바깥 React 루트의 커밋 중일 수 있으므로 실제 unmount는 다음 마이크로태스크에 한다.
    queueMicrotask(() => mounted.root.unmount());
  };
  const paint = ({ root, content }: Mounted) => {
    const { original, final, card } = content;
    // 원문은 React 텍스트 노드 하나로만 출력한다. 마크다운·코드 도구 모음·행동 포트를 거치지 않는다.
    const fallback = final ? createElement("div", { className: "openui-recovery" },
      labels.unavailableCard,
      original && createElement("details", { key: original },
        createElement("summary", null, labels.viewSource),
        createElement("pre", null, original)),
    ) : createElement("span", { className: "openui-pending" }, labels.pending);
    if (!card) return root.render(fallback);
    root.render(createElement(FeatureErrorBoundary, {
      key: final ? original : "streaming",
      fallback,
      children: createElement(Fragment, null,
        createElement(card.library.OpenUIView, { source: card.source, final, labels, send: port, open: openPort, draft: draftPort, renderEntityAvatar: entityAvatarRenderer }),
        card.omitted > 0 && createElement("div", { className: "openui-omitted" }, labels.omitted(card.omitted))),
    }));
  };
  async function hydrate(block: HTMLElement): Promise<void> {
    const generation = (generations.get(block) ?? 0) + 1;
    generations.set(block, generation);
    const final = block.getAttribute("data-openui-final") !== "0";
    let source: string;
    try { source = decodeMermaidSource(block.getAttribute("data-openui-source") ?? ""); } catch { source = ""; }
    if (!block.hasAttribute("data-openui-state")) showPending(block, labels);
    let card: Content["card"] = null;
    try {
      const library = await loadLibrary();
      if (disposed || generations.get(block) !== generation || !root.contains(block) || !block.isConnected) return;
      const verdict = library.judge(source, final);
      if (verdict.kind === "render") card = { library, source: verdict.source, omitted: verdict.omitted };
    } catch {
      // 청크를 못 읽거나 판정에 실패해도 확정된 원문은 남긴다.
    }
    if (disposed || generations.get(block) !== generation || !root.contains(block) || !block.isConnected) return;
    const mounted = roots.get(block);
    if (!card && !final) {
      // 아직 완성되지 않은 블록은 직전 스트리밍 그림 또는 대기 문구를 유지한다.
      if (mounted?.content.final) { release(block); showPending(block, labels); }
      return;
    }
    const content = { original: source, final, card };
    if (!mounted) {
      const view = owned(block);
      view.replaceChildren();
      const created: Mounted = { root: createRoot(view, { identifierPrefix: "openui-" }), view, content };
      roots.set(block, created);
      mine.add(block);
      // await loadLibrary() 뒤라 설치 effect·옵저버의 호출 스택(React 커밋 포함)을 이미 벗어났다.
      // 첫 그림은 브라우저가 빈 칸을 그리기 전에 커밋하고, 그 뒤에만 rendered 표식을 세운다.
      flushSync(() => paint(created));
    } else {
      mounted.content = content;
      // 살아 있는 루트는 이전 DOM이 남아 있으므로 흐르는 중 갱신을 동기로 강제하지 않는다.
      paint(mounted);
    }
    block.setAttribute("data-openui-state", card ? "rendered" : "fallback");
  }

  const isHtmlElement = (value: unknown): value is HTMLElement =>
    typeof value === "object" && value !== null && (value as { readonly nodeType?: unknown }).nodeType === 1;
  const observer = new MutationObserver((mutations) => {
    const touched = new Set<HTMLElement>();
    for (const mutation of mutations) {
      if (mutation.type === "attributes") {
        if (isHtmlElement(mutation.target) && mutation.target.matches(BLOCK_SELECTOR)) touched.add(mutation.target);
        continue;
      }
      for (const node of mutation.addedNodes) {
        if (!isHtmlElement(node)) continue;
        if (node.matches(BLOCK_SELECTOR)) touched.add(node);
        for (const block of node.querySelectorAll<HTMLElement>(BLOCK_SELECTOR)) touched.add(block);
      }
    }
    for (const block of mine) if (!root.contains(block) || !block.isConnected) release(block);
    for (const block of touched) if (root.contains(block) && block.isConnected) void hydrate(block);
  });
  observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-openui-source", "data-openui-final"] });
  installations.set(root, {
    configure(next, send, open, draft, nextEntityAvatar) {
      labels = next;
      port = send;
      openPort = open;
      draftPort = draft;
      entityAvatarRenderer = nextEntityAvatar;
      for (const block of mine) {
        const mounted = roots.get(block);
        if (mounted) paint(mounted);
      }
    },
    dispose() {
      disposed = true;
      observer.disconnect();
      for (const block of mine) release(block);
    },
  });
  for (const block of root.querySelectorAll<HTMLElement>(BLOCK_SELECTOR)) void hydrate(block);
}

/** 호스트 언마운트·OpenUI 비활성화 때 옵저버와 모든 블록 루트를 해제한다. */
export function releaseOpenUIHydrator(root: Element): void {
  installations.get(root)?.dispose();
  installations.delete(root);
}

function owned(block: HTMLElement): HTMLElement {
  const existing = block.querySelector<HTMLElement>(OWNED_SELECTOR);
  if (existing) return existing;
  const view = block.ownerDocument.createElement("div");
  view.className = "openui-view";
  view.setAttribute("data-openui-owned", "");
  block.append(view);
  return view;
}

function showPending(block: HTMLElement, labels: OpenUIHydratorLabels): void {
  const caption = block.ownerDocument.createElement("p");
  caption.className = "openui-pending";
  caption.textContent = labels.pending;
  owned(block).replaceChildren(caption);
  block.setAttribute("data-openui-state", "pending");
}
