import { useLayoutEffect, useRef, useState } from "react";
import type { Translate } from "@fleet-console/i18n";
import type { AdmiralPlan } from "@fleet-console/protocol/features/admiral/shared/contracts";
import {
  computeAdmiralQuickBounds,
  type CompanionPlacementAnchor,
} from "@fleet-console/protocol/features/workspace/shared/companion-chat-placement";

import { deckQuestion } from "../../admiral/client/deck/deck-model.js";
import type { CompanionWorkArea } from "../shared/companion-types.js";
import type { CompanionMessageKey } from "./i18n.js";
import "./admiral-berth.css";

/** 접어 둔 입안에서 제독 곁에 남는 것. */
export interface AdmiralBerthPlan {
  readonly name: string;
  /** 사람이 정할 것. */
  readonly question: string | null;
  /** 정할 것이 더 없어 개시할 수 있다. */
  readonly ready: boolean;
}

export function readAdmiralBerth(plan: AdmiralPlan | null | undefined, working: boolean): AdmiralBerthPlan | null {
  if (!plan) return null;
  const question = deckQuestion(plan);
  return {
    name: plan.name || plan.aim,
    question,
    ready: question === null && !working && plan.talking !== true && plan.ships.length > 0 && !plan.ships.some((ship) => ship.goalOpen),
  };
}

/** 접어 둔 입안. 정할 것이 생기면 그 질문이 바로 보인다. 누르면 하던 자리에서 잇는다. */
export function AdmiralBerth({ plan, tone, anchor, workArea, raised, t, onOpen }: {
  readonly plan: AdmiralBerthPlan;
  readonly tone: "dark" | "light";
  readonly anchor: CompanionPlacementAnchor;
  readonly workArea: CompanionWorkArea;
  /** 지나간 답의 표시가 같은 자리에 있어 그 위로 비켜 선다. */
  readonly raised: boolean;
  readonly t: Translate<CompanionMessageKey>;
  readonly onOpen: () => void;
}) {
  const box = useRef<HTMLButtonElement | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return undefined;
    const measure = (): void => setSize({ width: Math.ceil(element.offsetWidth), height: Math.ceil(element.offsetHeight) });
    measure();
    const sizes = new ResizeObserver(measure);
    sizes.observe(element);
    return () => sizes.disconnect();
  }, []);
  const spot = computeAdmiralQuickBounds({ ...workArea, x: 0, y: 0 }, anchor, { width: size.width || 1, height: (size.height || 1) + (raised ? 36 : 0) });
  const note = plan.question === null ? plan.ready ? t("companion.berth.ready") : null : plan.question || t("companion.berth.ask");
  return (
    <button
      ref={box}
      type="button"
      className="companion-admiral-berth"
      data-companion-hit=""
      data-admiral-tone={tone}
      data-testid="companion-admiral-berth"
      aria-label={t("companion.berth.aria", { name: plan.name, note: note ?? "" })}
      style={{ left: spot.x, top: spot.y, visibility: size.width ? undefined : "hidden" }}
      onPointerDown={(event) => { if (event.button === 0) event.stopPropagation(); }}
      onClick={onOpen}
    >
      <b>{plan.name}</b>
      {note ? <span>{note}</span> : null}
    </button>
  );
}
