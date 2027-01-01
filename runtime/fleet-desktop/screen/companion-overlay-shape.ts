import type { CompanionBounds } from "@fleet-console/protocol/features/companion/shared/companion-chat-placement";
import type { CompanionWorkArea } from "@fleet-console/screen/companion";

interface ActorHit {
  readonly hitX: number;
  readonly hitY: number;
  readonly hitRadius: number;
  readonly topY?: number | undefined;
  readonly propRects?: readonly { left: number; top: number; right: number; bottom: number }[] | undefined;
  /** 미끄러지며 옮겨 가는 동안, 가서 설 자리. */
  readonly bound?: { readonly x: number; readonly y: number } | undefined;
}

/** 미끄러지는 이의 머리 위 배지와 접히는 말, 발밑 칩까지 드는 둘레. */
const GLIDE_REACH_PX = 150;

const CONTROL_SELECTOR = ".companion-overlay-marker, [data-companion-hit], .companion-admiral-ways, .companion-admiral-words, .md-link-tooltip, [role=menu]";

/** 이미 열어 둔 길 안에서 몸과 소품, 칩이 움직여도 창 모양은 그대로다. */
function removeCoveredRects(shape: CompanionBounds[]): CompanionBounds[] {
  return shape.filter((a, i) => !shape.some((b, j) =>
    a.x >= b.x && a.y >= b.y && a.x + a.width <= b.x + b.width && a.y + a.height <= b.y + b.height
    && (a.width < b.width || a.height < b.height || j < i),
  ));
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
  /** 미끄러지기 시작한 자리. */
  const glides = new Map<string, { readonly x: number; readonly y: number }>();
  let last = "";
  let frame = 0;
  let disposed = false;
  let retry = 0;
  const schedule = (): void => {
    if (!frame && !disposed) frame = requestAnimationFrame(update);
  };
  let controls: { width: number; height: number; rects: CompanionBounds[] } | undefined;
  const invalidate = (): void => {
    controls = undefined;
    schedule();
  };
  // 본문이 뒤늦게 길어지거나 글꼴이 바뀌어도 실제 스크롤 상자의 끝까지 받는다.
  const sizes = new ResizeObserver(invalidate);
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
    const dragging = actors.size > 0 && root.querySelector('[data-companion-dragging="true"]') !== null;
    if (actors.size > 0 && !dragging) {
      for (const [who, { hitX: x, hitY: y, hitRadius: r, topY, propRects, bound }] of actors) {
        // 창 모양은 그림보다 한두 장 늦게 바뀐다. 떠나기 전에 갈 길을 모두 열어 두고, 다 가면 제 크기로 돌아온다.
        const from = glides.get(who);
        if (bound && from) {
          const reach = r + GLIDE_REACH_PX;
          add(Math.min(from.x, x, bound.x) - reach, Math.min(from.y, y, bound.y) - reach, Math.max(from.x, x, bound.x) + reach, Math.max(from.y, y, bound.y) + reach);
        }
        // 터치 원 너머로 모자와 구슬, 발밑 그림자가 보인다.
        const edge = r * 1.3;
        add(x - edge, Math.min(y - edge, topY ?? y), x + edge, y + edge);
        for (const rect of propRects ?? []) add(rect.left, rect.top, rect.right, rect.bottom);
      }
      if (controls && controls.width === width && controls.height === height) {
        shape.push(...controls.rects);
      } else {
        const start = shape.length;
        const sx = width / window.innerWidth;
        const sy = height / window.innerHeight;
        const targets = new Set(root.querySelectorAll(CONTROL_SELECTOR));
        for (const el of targets) {
          if (!observed.has(el)) sizes.observe(el);
          if (!frame && el.getAnimations().some((a) => a.playState === "running")) schedule();
          if (getComputedStyle(el).visibility === "hidden") continue;
          const rect = el.getBoundingClientRect();
          if (!rect.width || !rect.height) continue;
          const isMenu = el.matches("[role=menu]");
          const pad = isMenu
            ? { top: 20, right: 30, bottom: 40, left: 30 }
            : el.matches(".companion-overlay-marker, .companion-notice-badge")
              ? { top: 4, right: 4, bottom: 4, left: 4 }
              : { top: 12, right: 12, bottom: 12, left: 12 };
          add((rect.left - pad.left) * sx, (rect.top - pad.top) * sy, (rect.right + pad.right) * sx, (rect.bottom + pad.bottom) * sy);
        }
        for (const el of observed) if (!targets.has(el)) sizes.unobserve(el);
        observed = targets;
        // 전환이 끝나는 장까지는 매번 잰다. 몸만 움직일 때는 배치를 다시 계산하지 않는다.
        controls = frame ? undefined : { width, height, rects: shape.slice(start) };
      }
    } else {
      controls = undefined;
      for (const el of observed) sizes.unobserve(el);
      observed.clear();
    }
    const next = dragging ? "drag" : glides.size ? removeCoveredRects(shape) : shape;
    const key = JSON.stringify(next);
    if (key === last) return;
    window.clearTimeout(retry);
    last = key;
    void send(next).catch(() => {
      if (key !== last || disposed) return;
      retry = window.setTimeout(() => { last = ""; schedule(); }, 100);
    });
  };
  const observer = new MutationObserver((records) => {
    // 몸은 투영으로 이미 반영했다. 발밑에 누를 칩이 있을 때만 칩 자리의 이동이 배치를 바꾼다.
    for (const { attributeName, target } of records) {
      if (attributeName === "style" && target instanceof Element) {
        if (target.matches(".companion-overlay-canvas, .companion-overlay-hit")) continue;
        if (target.matches(".companion-work-chip-seat") && !target.querySelector(CONTROL_SELECTOR)) continue;
      }
      invalidate();
      break;
    }
  });
  observer.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
  // 호버처럼 DOM 변경 없이 시작되는 전환도 첫 장부터 따라간다.
  const onMotion = (event: Event): void => {
    if (event.target instanceof Element && event.target.matches(CONTROL_SELECTOR)) invalidate();
  };
  root.addEventListener("transitionrun", onMotion);
  root.addEventListener("animationstart", onMotion);
  root.addEventListener("scroll", invalidate, true);
  window.addEventListener("resize", invalidate);
  return {
    onActorHitChange(hit: ActorHit | null, who = "admiral") {
      if (hit) actors.set(who, hit);
      else actors.delete(who);
      if (!hit?.bound) glides.delete(who);
      else if (!glides.has(who)) glides.set(who, { x: hit.hitX, y: hit.hitY });
      schedule();
    },
    dispose() {
      disposed = true;
      window.clearTimeout(retry);
      cancelAnimationFrame(frame);
      observer.disconnect();
      sizes.disconnect();
      root.removeEventListener("transitionrun", onMotion);
      root.removeEventListener("animationstart", onMotion);
      root.removeEventListener("scroll", invalidate, true);
      window.removeEventListener("resize", invalidate);
    },
  };
}
