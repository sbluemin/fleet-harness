import { useState, type CSSProperties } from "react";
import { ADMIRAL_CHIP, type AdmiralChipId } from "@fleet-console/protocol/features/companion/shared/companion-chat-placement";
import { CommandBoardGlyph } from "../../flow/client/command-board-glyph.js";
import "./companion-work-chip.css";

interface Point { readonly x: number; readonly y: number }

const IDS: readonly AdmiralChipId[] = ["list", "flow", "console"];
/** 이름표가 서는 데 드는 폭. 화면 끝이라 모자라면 이름표를 접고 칩만 둔다. */
const LABEL_ROOM = 64;

const GLYPHS: Record<AdmiralChipId, React.JSX.Element> = {
  list: <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d="M6 4h7.5M6 8h7.5M6 12h7.5M2.8 4h.01M2.8 8h.01M2.8 12h.01" /></svg>,
  flow: <CommandBoardGlyph size={13} />,
  console: <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="2" y="2.8" width="12" height="10.4" rx="2.2" /><path d="M2.2 6h11.6M4.4 4.5h.01M6.2 4.5h.01" /></svg>,
};

/** 제독의 바깥쪽 어깨를 따라 서는 작은 칩 셋. 평소에는 숨어 있다가 제독에 커서를 올리면 함께 나온다. 목록은 왼쪽 칸을, 플로우는 가운데 칸을, 콘솔은 콘솔 창을 연다. 면과 활성 색은 발밑 칩의 것이다. */
export function CompanionAdmiralChips({ shown, open, near, at, actorX, areaWidth, accent, labels, onPress, onHover }: {
  readonly shown: boolean;
  /** 지금 펴져 있는 칸의 칩. */
  readonly open: Readonly<Partial<Record<AdmiralChipId, boolean>>>;
  /** 커서가 제독이나 칩 가까이에 있다. 이름도 이때 보인다. */
  readonly near: boolean;
  /** 칩의 가운데. 무대 왼쪽 위에서 잰다. */
  readonly at: Readonly<Record<AdmiralChipId, Point>>;
  readonly actorX: number;
  readonly areaWidth: number;
  readonly accent: CSSProperties | undefined;
  readonly labels: Readonly<Record<AdmiralChipId, string>>;
  readonly onPress: (id: AdmiralChipId) => void;
  readonly onHover: (hovering: boolean) => void;
}) {
  const side = at.flow.x > actorX ? "right" : "left";
  const reach = at.flow.x + (side === "right" ? 1 : -1) * (ADMIRAL_CHIP / 2 + LABEL_ROOM);
  const named = near && reach >= 0 && reach <= areaWidth;
  /** 키보드로 온 칩. 감춰 둔 것도 초점이 오면 보인다. */
  const [focused, setFocused] = useState<AdmiralChipId | null>(null);
  return (
    <>
      {IDS.map((id) => {
        // 감춘 칩은 누르는 자리도 내놓는다. 그 자리를 누르면 뒤 앱이 받는다.
        const out = shown && (near || focused === id);
        return <button
          key={id}
          type="button"
          className="companion-work-chip companion-admiral-chip"
          data-chip={id}
          data-side={side}
          data-on={out || undefined}
          data-named={named || undefined}
          {...(out ? { "data-companion-hit": "" } : {})}
          inert={!shown}
          aria-haspopup={id === "flow" ? "dialog" : undefined}
          aria-expanded={id === "console" ? undefined : open[id] === true}
          aria-label={labels[id]}
          title={named ? undefined : labels[id]}
          data-testid={`companion-${id}-chip`}
          // `transform`으로 옮기면 숨으며 줄어드는 크기가 자리까지 줄인다.
          style={{ ...accent, translate: `${at[id].x}px ${at[id].y}px` }}
          onPointerDown={(event) => event.stopPropagation()}
          onPointerEnter={() => onHover(true)}
          onPointerLeave={() => onHover(false)}
          onFocus={(event) => { if (event.currentTarget.matches(":focus-visible")) setFocused(id); }}
          onBlur={() => setFocused(null)}
          onClick={() => onPress(id)}
        >
          {GLYPHS[id]}
          <span className="companion-admiral-chip-label" aria-hidden="true" {...(shown && named ? { "data-companion-hit": "" } : {})}>{labels[id]}</span>
        </button>;
      })}
    </>
  );
}
