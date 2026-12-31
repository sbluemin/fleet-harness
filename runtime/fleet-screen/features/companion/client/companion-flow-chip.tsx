import type { CSSProperties } from "react";
import { CommandBoardGlyph } from "../../flow/client/command-board-glyph.js";
import "./companion-work-chip.css";

/** 제독의 바깥쪽 어깨 옆에 늘 떠 있는 작은 칩. 누르면 화면 가운데에 플로우가 뜬다. 면과 활성 색은 발밑 칩의 것이다. */
export function CompanionFlowChip({ shown, open, near, at, accent, label, onPress, onHover }: {
  readonly shown: boolean;
  /** 플로우가 떠 있다. */
  readonly open: boolean;
  /** 제독에 커서를 올렸다. 평소에는 조금 옅게 선다. */
  readonly near: boolean;
  /** 칩의 가운데. 무대 왼쪽 위에서 잰다. */
  readonly at: { readonly x: number; readonly y: number };
  readonly accent: CSSProperties | undefined;
  readonly label: string;
  readonly onPress: () => void;
  readonly onHover: (hovering: boolean) => void;
}) {
  return (
    <button
      type="button"
      className="companion-work-chip companion-flow-chip"
      data-on={shown || undefined}
      data-near={near || undefined}
      {...(shown ? { "data-companion-hit": "" } : {})}
      inert={!shown}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={label}
      title={label}
      data-testid="companion-flow-chip"
      style={{ ...accent, transform: `translate(${at.x}px, ${at.y}px) translate(-50%, -50%)` }}
      onPointerDown={(event) => event.stopPropagation()}
      onPointerEnter={() => onHover(true)}
      onPointerLeave={() => onHover(false)}
      onClick={onPress}
    >
      <CommandBoardGlyph size={13} />
    </button>
  );
}
