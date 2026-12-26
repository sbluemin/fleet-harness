import type { PointerEvent } from "react";
import { COMPANION_CHAT_EDGES, type CompanionChatEdge } from "@fleet-console/protocol/features/workspace/shared/companion-chat-placement";

export interface CompanionChatResize {
  readonly edge: CompanionChatEdge;
  /** 누른 곳에서 얼마나 왔는가. 창이 함께 움직여도 어긋나지 않게 화면에서 잰다. */
  readonly dx: number;
  readonly dy: number;
  readonly phase: "start" | "move" | "end";
}

/** 대화 카드의 변과 모서리. 콘솔과 바탕화면의 창이 같은 손잡이로 크기를 바꾼다. */
export function CompanionChatEdges({ onResize }: { readonly onResize: (resize: CompanionChatResize) => void }) {
  const start = (edge: CompanionChatEdge, event: PointerEvent<HTMLElement>): void => {
    event.stopPropagation();
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const { pointerId, screenX, screenY } = event;
    let last = { dx: 0, dy: 0 };
    const move = (next: globalThis.PointerEvent): void => {
      if (next.pointerId !== pointerId) return;
      // 단추를 뗀 것을 놓쳤으면 여기서 끝낸다. 남겨 두면 다음 끌기와 겹친다.
      if (next.buttons === 0) {
        end(next);
        return;
      }
      last = { dx: next.screenX - screenX, dy: next.screenY - screenY };
      onResize({ edge, ...last, phase: "move" });
    };
    const end = (next: globalThis.PointerEvent): void => {
      if (next.pointerId !== pointerId) return;
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      handle.removeEventListener("lostpointercapture", end);
      onResize({ edge, ...last, phase: "end" });
    };
    handle.setPointerCapture(pointerId);
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
    handle.addEventListener("lostpointercapture", end);
    onResize({ edge, ...last, phase: "start" });
  };
  return COMPANION_CHAT_EDGES.map((edge) => (
    <span key={edge} className={`companion-chat-edge is-${edge}`} aria-hidden="true" onPointerDown={(event) => start(edge, event)} />
  ));
}
