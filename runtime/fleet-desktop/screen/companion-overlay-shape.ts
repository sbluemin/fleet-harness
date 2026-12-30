import type { CompanionBounds } from "@fleet-console/protocol/features/companion/shared/companion-chat-placement";
import type { CompanionWorkArea } from "@fleet-console/screen/companion";

interface ActorHit {
  readonly hitX: number;
  readonly hitY: number;
  readonly hitRadius: number;
  readonly topY?: number | undefined;
  readonly propRects?: readonly { left: number; top: number; right: number; bottom: number }[] | undefined;
}

/**
 * Windows는 창 모양 밖의 그림도 자른다. 제독은 지금 재생한 프레임의 투영을 쓰고,
 * 이름표와 배지, 목록, 펴고 접는 중인 말과 팝오버, 메뉴는 실제 배치된 자리를 잰다.
 */
export function watchOverlayShape(
  root: HTMLElement,
  area: () => CompanionWorkArea,
  send: (shape: CompanionBounds[] | "drag") => Promise<unknown>,
) {
  /** 제독과 꺼낸 사령관마다 지금 재생한 프레임의 투영. */
  const actors = new Map<string, ActorHit>();
  let last = "";
  let frame = 0;
  let disposed = false;
  let retry = 0;
  const schedule = (): void => {
    if (!frame && !disposed) frame = requestAnimationFrame(update);
  };
  // 본문이 뒤늦게 길어지거나 글꼴이 바뀌어도 실제 스크롤 상자의 끝까지 받는다.
  const sizes = new ResizeObserver(schedule);
  let observed = new Set<Element>();
  const update = (): void => {
    frame = 0;
    const { width, height } = area();
    const shape: CompanionBounds[] = [];
    const add = (left: number, top: number, right: number, bottom: number): void => {
      const x = Math.max(0, Math.floor(left));
      const y = Math.max(0, Math.floor(top));
      const w = Math.min(width, Math.ceil(right)) - x;
      const h = Math.min(height, Math.ceil(bottom)) - y;
      if (w > 0 && h > 0) shape.push({ x, y, width: w, height: h });
    };
    const targets = new Set<Element>();
    const dragging = actors.size > 0 && root.querySelector('[data-companion-dragging="true"]') !== null;
    if (actors.size > 0 && !dragging) {
      for (const { hitX: x, hitY: y, hitRadius: r, topY, propRects } of actors.values()) {
        // 터치 원 너머로 모자와 구슬, 발밑 그림자가 보인다.
        const edge = r * 1.3;
        add(x - edge, Math.min(y - edge, topY ?? y), x + edge, y + edge);
        for (const rect of propRects ?? []) add(rect.left, rect.top, rect.right, rect.bottom);
      }
      const sx = width / window.innerWidth;
      const sy = height / window.innerHeight;
      for (const el of root.querySelectorAll(
        ".companion-overlay-marker, [data-companion-hit], .companion-admiral-ways, .companion-admiral-words, .md-link-tooltip, [role=menu]",
      )) {
        targets.add(el);
        if (!observed.has(el)) sizes.observe(el);
        if (el.getAnimations().some((a) => a.playState === "running")) schedule();
        if (getComputedStyle(el).visibility === "hidden") continue;
        const rect = el.getBoundingClientRect();
        if (!rect.width || !rect.height) continue;
        const shadow = el.matches(".companion-overlay-marker, .companion-notice-badge") ? 4 : 12;
        add((rect.left - shadow) * sx, (rect.top - shadow) * sy, (rect.right + shadow) * sx, (rect.bottom + shadow) * sy);
      }
    }
    for (const el of observed) if (!targets.has(el)) sizes.unobserve(el);
    observed = targets;
    const key = dragging ? "drag" : JSON.stringify(shape);
    if (key === last) return;
    window.clearTimeout(retry);
    last = key;
    void send(dragging ? "drag" : shape).catch(() => {
      if (key !== last || disposed) return;
      retry = window.setTimeout(() => { last = ""; schedule(); }, 100);
    });
  };
  const observer = new MutationObserver(schedule);
  observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["style", "class", "data-open", "data-companion-hit", "data-companion-dragging"] });
  window.addEventListener("resize", schedule);
  return {
    onActorHitChange(hit: ActorHit | null, who = "admiral") {
      if (hit) actors.set(who, hit);
      else actors.delete(who);
      schedule();
    },
    dispose() {
      disposed = true;
      window.clearTimeout(retry);
      cancelAnimationFrame(frame);
      observer.disconnect();
      sizes.disconnect();
      window.removeEventListener("resize", schedule);
    },
  };
}
