import { useInsertionEffect, useLayoutEffect, useReducer, useRef, useState } from "react";

interface AnchoredItem<T> {
  readonly id: string;
  readonly anchor: HTMLElement;
  readonly value: T;
}

interface AnchoredPopoverOptions<T> {
  readonly active: AnchoredItem<T> | null;
  readonly side: "top" | "right";
  readonly onSuperseded?: () => void;
}

// 포털의 문서가 아니라 닻이 서 있는 칸에서 한 면만 유지한다. 다른 칸의 메뉴는 그대로 둔다.
const owners = new WeakMap<Element | Document, () => void>();

function measureOrigin(anchor: HTMLElement, surface: HTMLElement) {
  const from = anchor.getBoundingClientRect();
  const to = surface.getBoundingClientRect();
  // 배치가 끝난 면의 네 변을 기준으로 한다. 면 바깥에 서 있는 닻 쪽 여백은 음수다.
  const x = to.width ? surface.offsetWidth / to.width : 1;
  const y = to.height ? surface.offsetHeight / to.height : 1;
  surface.style.setProperty("--anchored-top", `${(from.top - to.top) * y}px`);
  surface.style.setProperty("--anchored-right", `${(to.right - from.right) * x}px`);
  surface.style.setProperty("--anchored-bottom", `${(to.bottom - from.bottom) * y}px`);
  surface.style.setProperty("--anchored-left", `${(from.left - to.left) * x}px`);
}

function animate(anchor: HTMLElement, surface: HTMLElement, onClosed: () => void) {
  const win = anchor.ownerDocument.defaultView;
  const reduced = win?.matchMedia?.("(prefers-reduced-motion: reduce)");
  let position = 0;
  let velocity = 0;
  let target = 0;
  let last = 0;
  let frame: number | null = null;

  function paint() {
    const t = Math.max(0, Math.min(1, position));
    const alpha = Math.max(0, (t - 0.33) / 0.67);
    for (const node of [surface, anchor]) {
      node.style.setProperty("--anchored-t", String(t));
      node.style.setProperty("--anchored-a", String(alpha));
    }
  }

  function cancel() {
    if (frame !== null) win?.cancelAnimationFrame(frame);
    frame = null;
  }

  function settle() {
    cancel();
    position = target;
    velocity = 0;
    paint();
    if (!target) onClosed();
  }

  function tick(now: number) {
    frame = null;
    if (!win || !anchor.isConnected || !surface.isConnected) return onClosed();
    // 움직이는 동안만 실측한다. 칩 스크롤·패널 크기·최종 배치가 바뀌어도 같은 닻으로 돌아간다.
    measureOrigin(anchor, surface);
    const dt = Math.min(0.055, Math.max(0, (now - last) / 1000));
    last = now;
    // 임계 감쇠 해를 적용한다. 반전하면 목표만 바뀌고 직전 프레임의 위치와 속도에서 이어 간다.
    const rate = 22;
    const delta = position - target;
    const decay = Math.exp(-rate * dt);
    const blend = velocity + rate * delta;
    position = target + (delta + blend * dt) * decay;
    velocity = (velocity - rate * blend * dt) * decay;
    if (Math.abs(position - target) < 0.001 && Math.abs(velocity) < 0.022) return settle();
    paint();
    frame = win.requestAnimationFrame(tick);
  }

  const reduce = () => { if (reduced?.matches) settle(); };
  reduced?.addEventListener?.("change", reduce);
  return {
    setOpen(open: boolean) {
      if (target === Number(open)) return;
      target = Number(open);
      surface.toggleAttribute("inert", !open);
      surface.setAttribute("aria-hidden", String(!open));
      if (!win?.requestAnimationFrame || reduced?.matches || !anchor.getClientRects().length) return settle();
      if (frame !== null) return;
      measureOrigin(anchor, surface);
      paint();
      last = win.performance.now();
      frame = win.requestAnimationFrame(tick);
    },
    dispose() {
      cancel();
      reduced?.removeEventListener?.("change", reduce);
      for (const node of [surface, anchor]) {
        node.style.removeProperty("--anchored-t");
        node.style.removeProperty("--anchored-a");
      }
    },
  };
}

/**
 * 내용은 present로 그리되 입력·포커스·하위 메뉴의 수명은 active를 따른다.
 * surfaceRef는 최종 위치와 크기를 정하는 .anchored-popover에 연결한다.
 */
export function useAnchoredPopover<T>(options: AnchoredPopoverOptions<T>) {
  const { active, side } = options;
  // PopupPortal의 문서가 늦게 준비되거나 교체되어도 면을 연결한다. 배치·포커스 호출부는 같은 ref를 즉시 읽는다.
  const [surface, setSurface] = useState<HTMLDivElement | null>(null);
  const [surfaceRef] = useState(() => {
    let current: HTMLDivElement | null = null;
    return {
      get current() { return current; },
      set current(node: HTMLDivElement | null) { current = node; setSurface(node); },
    };
  });
  const motion = useRef<ReturnType<typeof animate> | null>(null);
  const latest = useRef(options);
  const retained = useRef<AnchoredItem<T> | null>(null);
  const superseded = useRef<AnchoredItem<T> | null>(null);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const blocked = active && superseded.current?.id === active.id && superseded.current.anchor === active.anchor;
  const present = blocked ? null : active ?? retained.current;
  const anchor = present?.anchor;
  const id = present?.id;

  // 같은 커밋에서 다른 팝오버의 layout effect가 먼저 실행돼도, 이미 닫힌 소유자에게 다시 닫기를 요청하지 않는다.
  useInsertionEffect(() => {
    latest.current = options;
    if (!blocked) {
      superseded.current = null;
      if (active) retained.current = active;
    }
  });

  useLayoutEffect(() => {
    if (!anchor || !surface || surface !== surfaceRef.current) return;
    const scope = anchor.closest(".conversation-column") ?? anchor.ownerDocument;
    const retire = () => {
      const current = latest.current;
      retained.current = null;
      superseded.current = current.active;
      redraw();
      if (current.active) current.onSuperseded?.();
    };
    owners.get(scope)?.();
    owners.set(scope, retire);
    surface.dataset.anchoredSide = side;
    const animation = animate(anchor, surface, retire);
    motion.current = animation;
    return () => {
      if (owners.get(scope) === retire) owners.delete(scope);
      animation.dispose();
      motion.current = null;
    };
  }, [anchor, id, side, surface, surfaceRef]);

  const open = active !== null;
  useLayoutEffect(() => {
    if (!open && !surface && retained.current) {
      retained.current = null;
      redraw();
    } else {
      motion.current?.setOpen(open);
    }
  }, [anchor, id, side, surface, open]);

  return { present, surfaceRef };
}
