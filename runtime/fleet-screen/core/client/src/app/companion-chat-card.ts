import { useEffect, useState } from "react";
import type { AdmiralTalk } from "@fleet-console/protocol/features/workspace/shared/admiral-talk";

/** 높이를 재고, 바탕화면에서는 창이 그 높이로 자리를 다시 정해 줄 때까지의 시간. */
const SETTLE_MS = 120;

/**
 * 카드의 자리와 크기를 움직임으로 이어도 되는가. 처음 자리를 잡는 동안에는 곧바로 옮긴다.
 * 그때까지 이으면 높이를 모르던 자리에서 날아온다.
 */
export function useCardMoves(placed: boolean): true | undefined {
  const [moves, setMoves] = useState(false);
  useEffect(() => {
    if (!placed) return undefined;
    const timer = window.setTimeout(() => setMoves(true), SETTLE_MS);
    return () => {
      window.clearTimeout(timer);
      setMoves(false);
    };
  }, [placed]);
  return (placed && moves) || undefined;
}

/** 퀵 입력에서 넓어진 채팅인가. 처음부터 채팅으로 열었으면 아니다. */
export function useWidened(form: AdmiralTalk["form"]): true | undefined {
  const [seen, setSeen] = useState({ form, widened: false });
  if (seen.form !== form) setSeen({ form, widened: seen.form === "quick" && form === "chat" });
  return seen.widened || undefined;
}
