import { useEffect, useRef } from "react";
import { getConsoleAreaPopupRoot } from "@fleet-console/ui/console-area";

import { AdmiralAvatar, type AdmiralAvatarProps } from "../../../../features/admiral/client/admiral-avatar.js";
import type { AdmiralLanguage } from "../../../../features/admiral/client/i18n.js";
import { CommandBoardStage } from "../../../../features/workspace/client/command-board/command-board.js";
import type { FlowNavigation } from "../../../../features/workspace/client/command-board/flow-navigation.js";

import "./companion-flow.css";

const TEXT = {
  ko: { back: (name: string) => `${name} 대화로 돌아가기` },
  en: { back: (name: string) => `Back to the ${name} chat` },
} as const;

/**
 * 채팅창이 통째로 플로우가 된 모습. 대화는 뒤에 그대로 있고, 왼쪽 아래에 선 제독을 누르면 돌아간다.
 * 플로우의 속은 어디서나 같은 `CommandBoardStage`다. 여기서는 창에 맞게 세우고 나가는 길만 맡는다.
 */
export function CompanionFlow({ language, admiralFace, partnerName, navigation, onBack, onLeave }: {
  readonly language: AdmiralLanguage;
  readonly admiralFace: AdmiralAvatarProps;
  /** 돌아가면 이어질 대화의 상대. */
  readonly partnerName: string;
  readonly navigation: FlowNavigation;
  /** 대화로 돌아간다. 제독이 없는 서버에는 돌아갈 대화가 없다. */
  readonly onBack: (() => void) | null;
  /** Esc로 물러난다. 플로우로 새로 연 창이면 창이 닫힌다. */
  readonly onLeave: () => void;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const label = TEXT[language === "ko" ? "ko" : "en"].back(partnerName);
  useEffect(() => { rootRef.current?.focus({ preventScroll: true }); }, []);

  // 플로우 안에서 열린 것이 먼저 물러난다. 그것들이 모두 닫힌 뒤의 Esc만 플로우에서 나간다.
  const leave = useRef(onLeave);
  leave.current = onLeave;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const root = rootRef.current;
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229 || !root) return;
      const focused = document.activeElement;
      if (focused !== null && focused !== document.body && !root.contains(focused)) return;
      if (getConsoleAreaPopupRoot()?.childElementCount || root.querySelector("[data-holds-escape]")) return;
      event.preventDefault();
      leave.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div ref={rootRef} className="companion-flow" tabIndex={-1} data-testid="companion-flow">
      <CommandBoardStage navigation={navigation} />
      {onBack ? (
        <button type="button" className="companion-flow-admiral" aria-label={label} title={label} data-testid="companion-flow-admiral" onClick={onBack}>
          <AdmiralAvatar {...admiralFace} size={58} decorative testId="companion-flow-admiral-avatar" />
        </button>
      ) : null}
    </div>
  );
}
