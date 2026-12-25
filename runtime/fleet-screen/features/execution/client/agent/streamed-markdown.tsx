import { ObjectiveIcon, SwarmGlyph } from "../../../objectives/client/swarm-glyph.js";
import { createRoot } from "react-dom/client";
import { useOptionalActiveServerStore } from "../../../../core/client/src/runtime/screen-context.js";
import { useOpenUIEntityAvatarRenderer, useOpenUIOpenPort } from "./openui-boundary.js";
import { bindChatLinkTooltip } from "./chat-link-tooltip.js";
import { useMarkdownLinkResolver } from "./markdown-link-boundary.js";
import { renderMarkdown, type RenderMarkdownOptions } from "@fleet-console/markdown/core";
import { bindMarkdownLinkActivation, type MarkdownLinkTarget } from "@fleet-console/markdown/link-activation";
import { installDiagramHydrator, releaseDiagramHydrator } from "@fleet-console/markdown/mermaid";
import { installOpenUIHydrator, releaseOpenUIHydrator, type OpenUIOpenPort } from "@fleet-console/markdown/openui";
import type { ConsoleLocale } from "@fleet-console/i18n";
import * as React from "react";

import { diagramHydratorLabels, getT, openUIHydratorLabels } from "./i18n/index.js";

const STREAM_RENDER_DELAY_MS = 32;
const OBJECTIVE_MARKDOWN_HREF = /^objective:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const COMMODORE_MARKDOWN_HREF = /^commodore:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

function resolveInternalMarkdownLink(href: string, port: OpenUIOpenPort): MarkdownLinkTarget | null {
  const trimmed = href.trim();
  const objMatch = OBJECTIVE_MARKDOWN_HREF.exec(trimmed);
  if (objMatch) {
    const id = objMatch[1]!.toLowerCase();
    const target = { kind: "objective" as const, id };
    if (!port.accepts(target)) return null;
    const resolved = port.resolve?.(target) ?? null;
    const destination = resolved
      ? [resolved.title, resolved.subtitle, resolved.badge].filter(Boolean).join(" · ")
      : undefined;
    return {
      kind: "objective",
      data: { objectiveId: id },
      ...(destination ? { destination } : {}),
    };
  }
  const cmdMatch = COMMODORE_MARKDOWN_HREF.exec(trimmed);
  if (cmdMatch) {
    const id = cmdMatch[1]!.toLowerCase();
    const target = { kind: "commodore" as const, id };
    if (!port.accepts(target)) return null;
    const resolved = port.resolve?.(target) ?? null;
    const destination = resolved
      ? [resolved.title, resolved.subtitle, resolved.badge].filter(Boolean).join(" · ")
      : undefined;
    return {
      kind: "commodore",
      data: { commodoreId: id },
      ...(destination ? { destination } : {}),
    };
  }
  return null;
}

function markdownCopyOptions(locale: ConsoleLocale) {
  const t = getT(locale);
  return {
    copyLabel: t("terminal.markdown.copy"),
    copyAriaLabel: (language: string) => t("terminal.markdown.copyCodeAria", { language }),
  };
}

function isDiagramBlock(node: Node): node is Element {
  return node instanceof Element && node.classList.contains("diagram-block") && node.hasAttribute("data-mermaid-source");
}

function sameDiagramSource(current: Node, next: Node): boolean {
  if (!isDiagramBlock(current) || !isDiagramBlock(next)) return false;
  const source = current.getAttribute("data-mermaid-source");
  return source !== null && source === next.getAttribute("data-mermaid-source");
}

/**
 * 하이드레이터가 이미 손을 댄 블록. 자리표시자와 isEqualNode로 다르다고 보고 속성을 덮으면
 * SVG가 지워지고, 그 변경은 자식 추가가 아니라서 MutationObserver가 다시 스캔하지 않는다.
 */
function drawnDiagram(node: Node, keepErrors: boolean): boolean {
  if (!isDiagramBlock(node)) return false;
  const state = node.getAttribute("data-diagram-state");
  if (state === "rendered" || node.getAttribute("data-diagram-hydrating") === "true") return true;
  return keepErrors && state === "error";
}

function isOpenUIBlock(node: Node): node is Element {
  return node instanceof Element && node.classList.contains("openui-block");
}

/** OpenUI 하이드레이터가 블록 안에 만든 그림 칸. 정제 결과에는 없으므로 맞춤이 지우면 안 된다. */
function isOpenUIOwned(node: Node): boolean {
  return node instanceof Element && node.hasAttribute("data-openui-owned");
}

// 자리표시자가 실어 오는 OpenUI 속성은 이 둘뿐이다. 상태(data-openui-state)는 하이드레이터가 쓰므로 맞춤이 건드리지 않는다.
const OPENUI_SOURCE_ATTRIBUTES = ["data-openui-source", "data-openui-final"] as const;

/** 이미 정제를 마친 HTML끼리만 맞춘다. 같은 블록·글자 노드를 지켜 델타마다 전체 렌더 트리를 버리지 않는다. */
function reconcileStreamedChildren(target: Element, source: DocumentFragment | Element, keepDiagramErrors: boolean): void {
  let current = target.firstChild;
  for (const next of Array.from(source.childNodes)) {
    if (current && isOpenUIOwned(current)) current = current.nextSibling;
    if (!current) {
      const tail = target.ownerDocument.createDocumentFragment();
      let node: ChildNode | null = next;
      while (node) { const after: ChildNode | null = node.nextSibling; tail.appendChild(node); node = after; }
      target.appendChild(tail);
      break;
    }
    const after = current.nextSibling;
    // OpenUI 블록은 그린 그림을 지킨다 — 원문·확정 속성만 맞추면 하이드레이터가 그 자리에서 다시 그린다.
    if (isOpenUIBlock(current) && isOpenUIBlock(next)) {
      for (const name of OPENUI_SOURCE_ATTRIBUTES) {
        const value = next.getAttribute(name);
        if (value === null) current.removeAttribute(name);
        else if (current.getAttribute(name) !== value) current.setAttribute(name, value);
      }
      current = after;
      continue;
    }
    // 같은 원문으로 그린 그림은 둔다. 원문이 바뀌면 자리표시자로 갈아 끼워 다시 그린다.
    if (!current.isEqualNode(next) && !(sameDiagramSource(current, next) && drawnDiagram(current, keepDiagramErrors))) {
      if (current.nodeType !== next.nodeType || current.nodeName !== next.nodeName || (isDiagramBlock(current) && isDiagramBlock(next)) || isOpenUIBlock(current) !== isOpenUIBlock(next)) {
        target.replaceChild(next, current);
      } else if (current instanceof Element && next instanceof Element) {
        for (const attribute of Array.from(current.attributes)) if (!next.hasAttribute(attribute.name)) current.removeAttribute(attribute.name);
        for (const attribute of Array.from(next.attributes)) if (current.getAttribute(attribute.name) !== attribute.value) current.setAttribute(attribute.name, attribute.value);
        reconcileStreamedChildren(current, next, keepDiagramErrors);
      } else current.nodeValue = next.nodeValue;
    }
    current = after;
  }
  while (current) { const after = current.nextSibling; if (!isOpenUIOwned(current)) target.removeChild(current); current = after; }
}

// 가상 창을 오갈 때 다시 마운트되는 최근 말풍선만 담는다. 대화 전환 시 창과 함께 버린다.
export const VirtualMarkdownCache = React.createContext<Map<string, string> | null>(null);
const MAX_CACHED_MESSAGES = 48;
const MAX_CACHED_CHARS = 16_384;

export const StreamedMarkdown = React.memo(function StreamedMarkdown({
  text,
  streaming,
  className,
  language = "en",
  transformHtml,
  siteLinks = false,
  preserveStreamingDom = false,
  openui = false,
  onOpenUISend,
  onOpenUIDraft,
}: {
  readonly text: string;
  readonly streaming: boolean;
  readonly className?: string;
  readonly language?: ConsoleLocale;
  /* sanitize 이후의 HTML 후처리 훅(예: 증거 인용 칩). 호출자는 참조가 안정된 함수를 넘겨야
     memo 이득이 유지된다. */
  readonly transformHtml?: (html: string) => string;
  /* AI 응답 본문만 켠다 — 외부 링크를 사이트 아이콘 + 이름으로 그린다(사람이 쓴 말풍선은 그대로). */
  readonly siteLinks?: boolean;
  /** 대화의 흐르는 말풍선만 선택한다. 확정 글·원장 등 다른 소비자는 기존 렌더를 유지한다. */
  readonly preserveStreamingDom?: boolean;
  /** `openui-lang` 펜스를 생성형 UI로 그린다 — 사령관·지휘관 말풍선만 켠다. 그리지 못한 확정 블록은 접힌 원문으로 남긴다. */
  readonly openui?: boolean;
  /**
   * OpenUI 답 단추를 사람이 누르면 기존 전송 경로로 보낸다. 초안은 건드리지 않는다. 포트 없는 읽기 전용 원장은 정적 칩이다.
   * 참조가 바뀌어도 다시 그리지 않는다(최신 함수를 ref로 부른다).
   */
  readonly onOpenUISend?: (reply: string) => void;
  /** OpenUI 초안 단추를 사람이 누르면 보내지 않고 입력창 초안에만 채운다. */
  readonly onOpenUIDraft?: (draft: string) => void;
}) {
  const inheritedResolveLink = useMarkdownLinkResolver();
  const openPort = useOpenUIOpenPort();
  const server = useOptionalActiveServerStore();
  const renderEntityAvatar = useOpenUIEntityAvatarRenderer();
  const internalPort = /(?:objective|commodore):/i.test(text) ? openPort : null;
  const resolveLink = React.useMemo<RenderMarkdownOptions["resolveLink"]>(() => {
    if (!internalPort) return inheritedResolveLink;
    return (href: string) => resolveInternalMarkdownLink(href, internalPort) ?? inheritedResolveLink?.(href) ?? null;
  }, [inheritedResolveLink, internalPort]);
  const resolveLinkRef = React.useRef(resolveLink);
  resolveLinkRef.current = resolveLink;
  const openPortRef = React.useRef(openPort);
  openPortRef.current = openPort;
  const hasOpenPort = openPort !== null;
  const latestText = React.useRef(text);
  const renderedText = React.useRef(streaming ? text : "");
  const renderTimer = React.useRef<number | null>(null);
  const transform = React.useRef(transformHtml);
  transform.current = transformHtml;
  const render = (value: string, deferUnclosedMermaid: boolean) => {
    const html = renderMarkdown(value, { ...markdownCopyOptions(language), resolveLink: resolveLinkRef.current, siteLinks, deferUnclosedMermaid, openui }).html;
    return transform.current ? transform.current(html) : html;
  };
  const [streamedHtml, setStreamedHtml] = React.useState(() => streaming ? render(text, true) : "");
  latestText.current = text;

  const cache = React.useContext(VirtualMarkdownCache);
  const completedHtml = React.useMemo(
    () => {
      if (streaming) return null;
      if (cache && text.length <= MAX_CACHED_CHARS && !transformHtml) {
        const key = `${language}:${siteLinks}:${openui}:${text}`;
        const cached = cache.get(key);
        if (cached !== undefined) return cached;
        // 링크 대상과 표시 이름은 현재 화면에서 다시 해석한다. 해석기가 없을 때도 링크가 있으면 저장하지 않는다.
        let hasLink = false;
        const { html } = renderMarkdown(text, {
          ...markdownCopyOptions(language), siteLinks, openui,
          resolveLink: (href) => {
            hasLink = true;
            return resolveLink?.(href) ?? null;
          },
        });
        if (!hasLink && html.length <= MAX_CACHED_CHARS) {
          if (cache.size >= MAX_CACHED_MESSAGES) cache.delete(cache.keys().next().value!);
          cache.set(key, html);
        }
        return html;
      }
      const html = renderMarkdown(text, { ...markdownCopyOptions(language), resolveLink, siteLinks, openui }).html;
      return transformHtml ? transformHtml(html) : html;
    },
    [cache, streaming, text, language, transformHtml, resolveLink, siteLinks, openui],
  );

  React.useEffect(() => {
    if (streaming) setStreamedHtml(render(latestText.current, true));
  }, [streaming, language, resolveLink]);

  React.useEffect(() => {
    if (!streaming) {
      if (renderTimer.current !== null) window.clearTimeout(renderTimer.current);
      renderTimer.current = null;
      return;
    }
    if (renderedText.current === text || renderTimer.current !== null) return;
    renderTimer.current = window.setTimeout(() => {
      renderTimer.current = null;
      const nextText = latestText.current;
      if (nextText === renderedText.current) return;
      renderedText.current = nextText;
      setStreamedHtml(render(nextText, true));
    }, STREAM_RENDER_DELAY_MS);
  }, [streaming, text, language]);

  React.useEffect(() => () => {
    if (renderTimer.current !== null) window.clearTimeout(renderTimer.current);
  }, []);

  // 흐르는 동안만 다는 표식 — 캐럿과 끝단 옅어짐은 CSS가 이 클래스에 건다. 글이 멈추면
  // 클래스가 함께 걷혀 확정된 글에 "아직 자란다"가 남지 않는다.
  const streamingClass = streaming ? `${className ?? ""} is-streaming`.trim() : className;
  const html = completedHtml ?? streamedHtml;
  const root = React.useRef<HTMLDivElement | null>(null);
  React.useEffect(() => siteLinks && root.current ? bindChatLinkTooltip(root.current) : undefined, [siteLinks]);
  const preserved = React.useRef(false);
  // 한 번 흐른 인스턴스는 확정 뒤에도 DOM을 직접 맞춘다. dangerouslySetInnerHTML로 돌아가면
  // 그려 둔 SVG가 통째로 갈아끼워져 그림이 비었다가 다시 그려진다.
  const streamedDom = React.useRef(false);
  const preserve = preserveStreamingDom && (streaming || preserved.current);
  const manageDom = streaming || preserve || streamedDom.current;
  React.useLayoutEffect(() => {
    const target = root.current;
    if (!target) return;
    if (manageDom) {
      if (streaming) streamedDom.current = true;
      if (preserve) preserved.current = true;
      // renderMarkdown의 sanitize와 기존 후처리를 통과한 출력만 파싱한다. 새로운 HTML 입력 경로는 없다.
      const template = target.ownerDocument.createElement("template");
      template.innerHTML = html;
      // 확정도 같은 맞춤이다. 정제 결과가 권위이고, 같은 원문으로 이미 그린 다이어그램만 그 자리에 남긴다.
      // 스트리밍 중의 오류 블록은 델타마다 되돌리지 않고, 확정 때는 최종 원문으로 한 번 다시 그린다.
      reconcileStreamedChildren(target, template.content, streaming);
    }
    // 확정 순간 HTML이 그대로여도 위 맞춤은 링크 슬롯을 걷는다. 맞춘 직후 같은 효과에서 다시 꽂는다.
    if (!internalPort || !html.includes('data-md-link-kind="objective"')) return;
    const cleanup: (() => void)[] = [];
    for (const anchor of target.querySelectorAll<HTMLAnchorElement>('a[data-md-link-kind="objective"]')) {
      let id: unknown;
      try { id = JSON.parse(anchor.dataset.mdLinkData ?? "{}").objectiveId; } catch { continue; }
      if (typeof id !== "string" || !OBJECTIVE_MARKDOWN_HREF.test(`objective:${id}`)) continue;
      const slot = anchor.ownerDocument.createElement("span");
      const icon = anchor.querySelector(":scope > .md-site-lead > .md-site-icon");
      slot.className = "md-objective-slot";
      if (icon) icon.after(slot);
      else anchor.prepend(slot);
      const view = createRoot(slot);
      view.render(icon
        ? <ObjectiveIcon referenceId={id} server={server} language={language} className="md-site-icon" targetShown />
        : <SwarmGlyph referenceId={id} server={server} language={language} />);
      cleanup.push(() => {
        slot.remove();
        queueMicrotask(() => view.unmount());
      });
    }
    return () => { for (const release of cleanup) release(); };
  }, [html, internalPort, manageDom, preserve, streaming, server, language]);
  React.useEffect(() => {
    const target = root.current;
    if (!target) return;
    installDiagramHydrator(target, diagramHydratorLabels(language));
  }, [language]);
  React.useEffect(() => {
    const target = root.current;
    if (!target) return;
    return () => releaseDiagramHydrator(target);
  }, []);
  React.useEffect(() => {
    const target = root.current;
    if (!target || !hasOpenPort) return;
    return bindMarkdownLinkActivation(target, (kind, data, event) => {
      const port = openPortRef.current;
      if (!port) return;
      const anchor = event.target instanceof Element ? event.target.closest<HTMLElement>("a[data-md-link-kind]") : null;
      const rect = anchor?.getBoundingClientRect();
      const at = "clientX" in event && (event.clientX !== 0 || event.clientY !== 0)
        ? { x: event.clientX, y: event.clientY }
        : rect
          ? { x: rect.left + rect.width / 2, y: rect.bottom }
          : { x: 0, y: 0 };
      if (kind === "objective" && data.objectiveId) {
        port.open({ kind: "objective", id: data.objectiveId }, at);
      } else if (kind === "commodore" && data.commodoreId) {
        port.open({ kind: "commodore", id: data.commodoreId }, at);
      }
    }, (kind) => kind === "objective" || kind === "commodore");
  }, [hasOpenPort]);
  const reply = React.useRef(onOpenUISend);
  reply.current = onOpenUISend;
  const hasReply = onOpenUISend !== undefined;
  const replyPort = React.useCallback((text: string) => reply.current?.(text), []);
  const draft = React.useRef(onOpenUIDraft);
  draft.current = onOpenUIDraft;
  const hasDraft = onOpenUIDraft !== undefined;
  const draftPort = React.useCallback((text: string) => draft.current?.(text), []);
  React.useEffect(() => {
    const target = root.current;
    if (!target || !openui) return;
    installOpenUIHydrator(target, {
      ...openUIHydratorLabels(language),
      // OpenUI 카드는 독립 React 루트에서 그리므로 서버와 언어를 함께 넘긴다.
      renderEntityPrefix: (entity, targetShown) => entity.kind === "objective"
        ? <SwarmGlyph referenceId={entity.id} server={server} language={language} targetShown={targetShown} /> : null,
    }, hasReply ? replyPort : null, openPort, hasDraft ? draftPort : null, renderEntityAvatar);
  }, [openui, language, hasReply, replyPort, openPort, hasDraft, draftPort, renderEntityAvatar, server]);
  React.useEffect(() => {
    const target = root.current;
    if (!target || !openui) return;
    return () => releaseOpenUIHydrator(target);
  }, [openui]);
  // React 19 는 dangerouslySetInnerHTML 을 객체 참조로 비교한다 — 같은 HTML 로 다시 렌더될 때(답 단추 콜백·발화자 객체가 새로
  // 만들어지는 턴 끝 등) 새 객체를 주면 innerHTML 이 통째로 다시 들어가 그려 둔 OpenUI·다이어그램이 빈 칸부터 다시 그려진다.
  const innerHtml = React.useMemo(() => ({ __html: html }), [html]);
  return manageDom
    ? <div ref={root} className={streamingClass} />
    : <div ref={root} className={streamingClass} dangerouslySetInnerHTML={innerHtml} />;
});
