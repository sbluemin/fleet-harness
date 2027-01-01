// 한 문서에 한 개만 띄운다. 스트리밍 중에도 앵커마다 리스너를 달지 않는다.
const active = new WeakMap<Document, () => void>();

export function bindChatLinkTooltip(root: HTMLElement): () => void {
  const doc = root.ownerDocument;
  const view = doc.defaultView!;
  let close: (() => void) | undefined;
  function show(event: PointerEvent | FocusEvent) {
    const rawTarget = event.target as { readonly nodeType?: unknown } | null;
    const link = rawTarget && typeof rawTarget === "object" && rawTarget.nodeType === 1
      ? (rawTarget as unknown as Element).closest<HTMLAnchorElement>("a[data-md-destination]")
      : null;
    const rawRelated = event.relatedTarget as { readonly nodeType?: unknown } | null;
    const relatedNode = rawRelated && typeof rawRelated === "object" && typeof rawRelated.nodeType === "number"
      ? (rawRelated as unknown as Node)
      : null;
    if (!link || !root.contains(link) || (relatedNode !== null && link.contains(relatedNode))) return;
    if (event.type === "focusin" && !link.matches(":focus-visible")) return;
    if ("pointerType" in event && (event.pointerType === "touch" || (link === doc.activeElement && link.hasAttribute("aria-describedby")))) return;
    active.get(doc)?.();
    const tip = doc.createElement("div");
    tip.id = "md-chat-link-tooltip";
    tip.className = "md-link-tooltip";
    tip.role = "tooltip";
    tip.textContent = link.dataset.mdDestination!;
    doc.body.append(tip);
    link.setAttribute("aria-describedby", tip.id);
    const keyboard = event.type === "focusin";
    const pointerY = "clientY" in event ? event.clientY : null;
    const clamp = (value: number, max: number) => Math.max(8, Math.min(value, max - 8));
    let frame: number | undefined;
    const position = () => {
      frame = undefined;
      const { clientWidth, clientHeight } = doc.documentElement;
      const rects = Array.from(link.getClientRects());
      const rect = rects.find(r => pointerY === null ? r.bottom > 0 && r.top < clientHeight : pointerY >= r.top && pointerY <= r.bottom)
        ?? rects[0] ?? link.getBoundingClientRect();
      const { width, height } = tip.getBoundingClientRect();
      const above = rect.top - height - 8;
      tip.style.left = `${clamp(rect.left + (rect.width - width) / 2, clientWidth - width)}px`;
      tip.style.top = `${clamp(above >= 8 ? above : rect.bottom + 8, clientHeight - height)}px`;
    };
    const reposition = () => { frame ??= view.requestAnimationFrame(position); };
    position();

    const listeners = new AbortController();
    const hide = () => {
      if (frame !== undefined) view.cancelAnimationFrame(frame);
      listeners.abort();
      observer.disconnect();
      link.removeAttribute("aria-describedby");
      tip.remove();
      active.delete(doc);
      close = undefined;
    };
    const observer = new MutationObserver(() => {
      if (!root.contains(link) || link.dataset.mdDestination !== tip.textContent || !link.hasAttribute("aria-describedby")) hide();
    });
    observer.observe(root, { subtree: true, childList: true, attributeFilter: ["data-md-destination", "aria-describedby"] });
    close = hide;
    active.set(doc, hide);
    const options = { capture: true, signal: listeners.signal };
    view.addEventListener("keydown", e => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      hide();
    }, options);
    // Tab으로 포커스가 들어온 뒤 브라우저가 자동 스크롤해도 설명을 걷지 않는다.
    view.addEventListener("resize", keyboard ? reposition : hide, options);
    view.addEventListener("scroll", keyboard ? reposition : hide, options);
    if (keyboard) reposition();
    else link.addEventListener("pointerleave", hide, options);
    link.addEventListener("blur", hide, options);
    link.addEventListener("click", hide, options);
  }
  root.addEventListener("pointerover", show);
  root.addEventListener("focusin", show);
  return () => {
    close?.();
    root.removeEventListener("pointerover", show);
    root.removeEventListener("focusin", show);
  };
}
