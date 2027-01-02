import { useLayoutEffect, useRef, type MouseEvent, type ReactNode } from "react";

import { MongleAvatar } from "../../../../character/portrait/mongle-avatar.js";
import type { WorldActorSpec } from "../../../shared/world-types.js";
import { resolveWorldActorEffectiveHat, useWorldWeatherMode } from "../../world-store.js";
import { WorldIcon } from "../world-icons.js";
import "./decide.css";

/** 답하고 넘어간 자리에 바로 새 버튼이 선다. 두 번 누른 손이 다음 것까지 답하지 않게 잠깐 막는다. */
const SETTLE_MS = 350;

/**
 * 콘솔과 함께 쓰는 답하기 부품이 월드에서 입는 옷. 부품은 그대로 두고 놓이는 자리와 색만 `decide.css`가 정한다.
 * 보내기·승인·거절 버튼은 스크롤 밖, 이 카드를 담은 창의 오른쪽 아래에 선다.
 */
export function DecisionCard({ itemKey, children }: { readonly itemKey: string; readonly children: ReactNode }) {
  const shownAt = useRef(0);
  useLayoutEffect(() => { shownAt.current = performance.now(); }, [itemKey]);
  const settle = (event: MouseEvent) => {
    if (event.detail === 0 || performance.now() - shownAt.current >= SETTLE_MS) return;
    event.preventDefault();
    event.stopPropagation();
  };
  return <div key={itemKey} className="twk-decide-card" onClickCapture={settle}>{children}</div>;
}

export function CommodoreFace({ actor, size }: { readonly actor: WorldActorSpec | null; readonly size: number }) {
  const weatherMode = useWorldWeatherMode();
  if (!actor) return <span className="twk-badge twk-decide-face" style={{ width: size, height: size }}><WorldIcon name="crew" size={Math.round(size * 0.6)} /></span>;
  return (
    <MongleAvatar
      base={actor.baseId}
      tone={actor.tone}
      role={actor.role}
      state={actor.state}
      activity={actor.activity}
      hat={resolveWorldActorEffectiveHat(actor, weatherMode)}
      size={size}
      label={actor.name}
      decorative
      hideBadge
      placement="transcript"
    />
  );
}
