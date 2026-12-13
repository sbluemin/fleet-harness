// 한 문서에 한 개만 띄운다. 스트리밍 중에도 앵커마다 리스너를 달지 않는다.
const active = new WeakMap<Document, () => void>();

export function bindChatLinkTooltip(root: HTMLElement): () => void {
  const doc = root.ownerDocument;
  const view = doc.defaultView!;
  let close: (() => void) | undefined;
  function show(event: PointerEvent | FocusEvent) {
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[data-md-destination]") : null;
    if (!link || !root.contains(link) || (event.relatedTarget instanceof Node && link.contains(event.relatedTarget))) return;
    if (event.type === "focusin" && !link.matches(":focus-visible")) return;
    if ("pointerType" in event && event.pointerType === "touch") return;
    active.get(doc)?.();
    const tip = doc.createElement("div");
    tip.id = "md-chat-link-tooltip";
    tip.className = "md-link-tooltip";
    tip.role = "tooltip";
    tip.textContent = link.dataset.mdDestination!;
    doc.body.append(tip);
    link.setAttribute("aria-describedby", tip.id);
    const rects = Array.from(link.getClientRects());
    const rect = ("clientY" in event && rects.find(r => event.clientY >= r.top && event.clientY <= r.bottom)) || rects[0] || link.getBoundingClientRect();
    const { width, height } = tip.getBoundingClientRect();
    const clamp = (value: number, max: number) => Math.max(8, Math.min(value, max - 8));
    const above = rect.top - height - 8;
    tip.style.left = `${clamp(rect.left + (rect.width - width) / 2, doc.documentElement.clientWidth - width)}px`;
    tip.style.top = `${clamp(above >= 8 ? above : rect.bottom + 8, doc.documentElement.clientHeight - height)}px`;

    const listeners = new AbortController();
    const hide = () => {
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
    view.addEventListener("resize", hide, options);
    view.addEventListener("scroll", hide, options);
    link.addEventListener("pointerleave", hide, options);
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
