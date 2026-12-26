import { getAdmiralT, type AdmiralLanguage } from "../../../../features/admiral/client/i18n.js";
import type { PointerEvent } from "react";
import { COMPANION_CHAT_EDGES, type CompanionChatEdge } from "@fleet-console/protocol/features/workspace/shared/companion-chat-placement";

export interface CompanionChatResize {
  readonly edge: CompanionChatEdge;
  /** 누른 곳에서 얼마나 왔는가. 창이 함께 움직여도 어긋나지 않게 화면에서 잰다. */
  readonly dx: number;
  readonly dy: number;
  readonly phase: "start" | "move" | "end";
}

/** 두 창에서 닫기와 크기 조절은 서버 연결이 끊겼을 때도 쓸 수 있다. */
export function CompanionChatControls({ language, label: named, onClose, onResize }: {
  readonly language: AdmiralLanguage;
  /** 닫으면 다른 곳으로 돌아갈 때의 이름. */
  readonly label?: string | undefined;
  readonly onClose: () => void;
  readonly onResize: (resize: CompanionChatResize) => void;
}) {
  const label = named ?? getAdmiralT(language)("admiral.popover.close");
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
  return (
    <>
      <button type="button" className="companion-chat-close" aria-label={label} title={label} onClick={onClose}>
        <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
      </button>
      {COMPANION_CHAT_EDGES.map((edge) => (
        <span key={edge} className={`companion-chat-edge is-${edge}`} aria-hidden="true" onPointerDown={(event) => start(edge, event)} />
      ))}
    </>
  );
}
