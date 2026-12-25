import { useEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";
import type { AdmiralTalkEvent } from "@fleet-console/protocol/features/workspace/shared/admiral-talk";
import type { AdmiralWaysPlacement } from "@fleet-console/protocol/features/workspace/shared/companion-chat-placement";

import { focusAdmiralComposer } from "../../../../features/admiral/client/admiral-state.js";
import { AdmiralWaysBox } from "../../../../features/companion/client/admiral-ways.js";
import { getCompanionT } from "../../../../features/companion/client/i18n.js";

/**
 * 바탕화면의 제독은 초점을 받지 않는 창에 있어 Tab으로 갈 수 없다. 콘솔에서 입력창 다음에 제독이 오듯,
 * 퀵 입력 다음에 같은 차례를 둔다. 두 갈래는 제독이 펴는 것과 같은 부품이고 같은 자리에 선다.
 */
export function CompanionKeyboardWays({ placement, locale, onTalk, onOpenFlow }: {
  readonly placement: AdmiralWaysPlacement;
  readonly locale: string;
  readonly onTalk: (event: AdmiralTalkEvent) => void;
  readonly onOpenFlow: () => void;
}) {
  const t = getCompanionT(locale);
  const stopRef = useRef<HTMLButtonElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const leaving = useRef(false);
  const [open, setOpen] = useState(false);
  const area = { width: window.innerWidth, height: window.innerHeight };

  useEffect(() => {
    if (!open) return undefined;
    onTalk({ type: "ways", on: true });
    // 마우스를 잡으면 제독이 있는 창이 맡는다.
    // 두 갈래가 펴지며 창 모양이 바뀌면 멈춘 커서에도 움직임이 0인 신호가 온다.
    const onMove = (event: globalThis.PointerEvent): void => {
      if (event.movementX === 0 && event.movementY === 0) return;
      setOpen(false);
      // 초점이 보이지 않는 차례에 남으면 이어 친 글이 사라진다.
      focusAdmiralComposer();
    };
    window.addEventListener("pointermove", onMove);
    return () => {
      window.removeEventListener("pointermove", onMove);
      onTalk({ type: "ways", on: false });
    };
  }, [onTalk, open]);

  const leave = (): void => {
    setOpen(false);
    leaving.current = true;
    stopRef.current?.focus({ preventScroll: true });
    leaving.current = false;
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (!open || event.nativeEvent.isComposing) return;
    if (event.key === "Escape") setOpen(false);
    else if (event.key.startsWith("Arrow")) boxRef.current?.querySelector("button")?.focus({ preventScroll: true });
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  const onBlur = (event: FocusEvent<HTMLDivElement>): void => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  };

  return (
    <div className="companion-keyboard-ways" onBlur={onBlur}>
      <button
        ref={stopRef}
        type="button"
        className="companion-keyboard-ways-stop"
        aria-label={t("companion.admiral")}
        aria-expanded={open}
        onFocus={() => { if (!leaving.current) setOpen(true); }}
        onKeyDown={onKeyDown}
        onClick={() => onTalk({ type: "press" })}
      />
      <AdmiralWaysBox
        open={open}
        placement={placement}
        area={area}
        chatOpen={false}
        t={t}
        boxRef={boxRef}
        onChat={() => onTalk({ type: "toggle-chat" })}
        onConsole={() => {
          onTalk({ type: "console" });
          onOpenFlow();
        }}
        onLeave={leave}
      />
    </div>
  );
}
