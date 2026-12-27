import { useEffect, useState } from "react";
import type { AdmiralTalk } from "@fleet-console/protocol/features/workspace/shared/admiral-talk";
import type { CompanionBounds } from "@fleet-console/protocol/features/workspace/shared/companion-chat-placement";

/** 퀵 입력에서 넓어진 채팅이면 그 퀵 입력 카드의 자리. 처음부터 채팅으로 열었으면 없다. */
export function useWidened(form: AdmiralTalk["form"], card: CompanionBounds): CompanionBounds | undefined {
  const [seen, setSeen] = useState<{ readonly form: AdmiralTalk["form"]; readonly card: CompanionBounds; readonly from?: CompanionBounds | undefined }>({ form, card });
  if (seen.form !== form) setSeen({ form, card, from: seen.form === "quick" && form === "chat" ? seen.card : undefined });
  else if (seen.card !== card) setSeen({ ...seen, card });
  return seen.from;
}

/** 끝났다는 소식이 없어도 움직임을 마치는 한도. 움직임(340ms)이 늦게 시작해도 넉넉하게 둔다. */
const MOTION_LIMIT_MS = 600;

/** `on`이 새로 서면 `end`를 부르거나 한도가 지날 때까지 참이다. */
export function useCardMotion<T>(on: T | undefined): readonly [on: T | undefined, end: () => void] {
  const [done, setDone] = useState<T | undefined>(undefined);
  if (on === undefined && done !== undefined) setDone(undefined);
  const moving = on !== undefined && done !== on ? on : undefined;
  useEffect(() => {
    if (moving === undefined) return undefined;
    const timer = window.setTimeout(() => setDone(() => moving), MOTION_LIMIT_MS);
    return () => window.clearTimeout(timer);
  }, [moving]);
  return [moving, () => setDone(() => on)];
}

/** 플로우를 크게 펼치거나 되돌린 횟수. 처음에는 없다. */
export function useEnlargeTurns(enlarge: "can" | "on" | null): number | undefined {
  const [seen, setSeen] = useState({ enlarge, turns: 0 });
  if (seen.enlarge !== enlarge) setSeen({ enlarge, turns: seen.enlarge && enlarge ? seen.turns + 1 : 0 });
  return seen.turns || undefined;
}
