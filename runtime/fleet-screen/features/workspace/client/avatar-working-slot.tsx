import { useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ownObjectiveRuntime, subscribe } from "../../../core/client/src/integration/store.js";
import { WorkingCapsule, type WorkingGlyph } from "../../execution/client/agent/chat/group/working-capsule.js";
import "./avatar-working-slot.css";

const motion = typeof window !== "undefined" ? window.matchMedia?.("(prefers-reduced-motion: reduce)") : undefined;
function subscribeMotion(change: () => void) {
  motion?.addEventListener("change", change);
  return () => motion?.removeEventListener("change", change);
}
const reducedMotion = () => motion?.matches ?? false;

// 구성원의 실행·승인 대기를 끌어올린 공개 상태가 아니라, 이 세션 자신의 턴만 표시한다.
export function useOwnTurn(id?: string | null): boolean {
  const read = () => {
    const own = id ? ownObjectiveRuntime()[id] : undefined;
    return own?.lifecycle === "live" && own.activity === "running";
  };
  return useSyncExternalStore(subscribe, read, read);
}

function paintLayers(avatar: HTMLElement, chip: HTMLElement, p: number, reduced: boolean) {
  const tuck = Math.min(1, p / 0.46);
  const bloom = Math.max(0, (p - 0.54) / 0.46);
  const ease = 1 + 2.15 * (bloom - 1) ** 3 + 1.15 * (bloom - 1) ** 2;
  avatar.style.opacity = String(reduced ? 1 - p : 1 - tuck ** 2);
  chip.style.opacity = String(reduced ? p : Math.min(1, bloom * 1.35));
  avatar.style.transform = reduced || p === 0 ? "none" : `translateY(${3.2 * tuck}px) scale(${1 - 0.58 * tuck ** 2})`;
  chip.style.transform = reduced || p === 1 ? "none" : `translateY(${-2.2 * (1 - bloom)}px) scale(${0.6 + 0.4 * ease})`;
}

export function AvatarWorkingSlot({ size, working, glyph = "work", children }: {
  readonly size: number;
  readonly working: boolean;
  readonly glyph?: WorkingGlyph;
  readonly children: ReactNode;
}) {
  const reduced = useSyncExternalStore(subscribeMotion, reducedMotion, reducedMotion);
  const avatar = useRef<HTMLSpanElement>(null);
  const chip = useRef<HTMLSpanElement>(null);
  const phase = useRef(Number(working));
  const [visibleGlyph, setVisibleGlyph] = useState(working ? glyph : null);
  useLayoutEffect(() => {
    if (working) setVisibleGlyph(glyph);
  }, [working, glyph]);

  // 한 위상을 반대로 따라간다. 반전해도 마지막으로 그린 위치에서 같은 속도로 출발한다.
  useLayoutEffect(() => {
    const start = performance.now();
    const from = phase.current;
    const goal = Number(working);
    let frame = 0;
    const tick = (now: number) => {
      const distance = Math.max(0, now - start) / (reduced ? 60 : 420);
      const p = working ? Math.min(goal, from + distance) : Math.max(goal, from - distance);
      phase.current = p;
      paintLayers(avatar.current!, chip.current!, p, reduced);
      if (p !== goal) frame = requestAnimationFrame(tick);
      else if (!working) setVisibleGlyph(null);
    };
    tick(start);
    return () => cancelAnimationFrame(frame);
  }, [working, reduced]);

  return (
    <span data-avatar-working-slot="" data-working={working} style={{ width: size, height: size }}>
      <span ref={avatar} data-layer="avatar">{children}</span>
      <span ref={chip} data-layer="chip" aria-hidden="true">
        {visibleGlyph && <WorkingCapsule glyph={visibleGlyph} avatarSize={size} still={reduced} />}
      </span>
    </span>
  );
}
