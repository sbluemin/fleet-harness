import { SwarmGlyph } from "../../../objectives/client/swarm-glyph.js";
import type { ReactNode } from "react";

/**
 * 멘션 칩 — 받는 이 알약과 본문 속 참조 토큰이 같은 마크업을 쓴다.
 *
 * 구조만 소유한다. 외양은 호스트 `components.css`의 `.fc-mention-chip`이고, 아바타는
 * `-mark` 슬롯을 호출부가 채운다. 이 모듈은 상태를 두지 않는다. contenteditable 삽입은
 * React가 아니라 `mentionChipHtml` 문자열이다 — 실행 취소 기록에 들어가는 편집 명령이
 * HTML을 받기 때문이다. React `MentionChip`과 그 문자열은 같은 클래스·같은 자식 순서다.
 *
 * 겉모습은 면 없는 인라인 멘션이다 — 16px 아바타 + 이름, `@`는 말풍선 툴팁에만 남고
 * 눈에는 보이지 않는다. 이름은 대상의 기존 톤 잉크(`tone`)이고, 톤이 없으면 본문색이다.
 */

export const MENTION_CHIP_CLASS = "fc-mention-chip";
export const MENTION_CHIP_MARK_CLASS = "fc-mention-chip-mark";
export const MENTION_CHIP_LABEL_CLASS = "fc-mention-chip-label";
export const MENTION_CHIP_REMOVE_CLASS = "fc-mention-chip-x";
const MENTION_CHIP_AT_CLASS = "fc-mention-chip-at";






/** 이름이 알아들을 톤 — 그룹 발화자 머리(`group-chat-name is-tone-*`)와 같은 여덟 가지. 모르면 본문색이다. */
const MENTION_TONES = new Set(["teal", "amber", "plum", "moss", "cerulean", "rose", "indigo", "crimson"]);

export interface MentionChipProps {
  readonly objectiveId?: string | undefined;
  readonly label: string;
  readonly title?: string;
  readonly mark?: ReactNode;
  /** 대상의 기존 톤 잉크. 없거나 모르는 값이면 본문색이다. */
  readonly tone?: string | null;
  readonly removeLabel?: string;
  readonly onRemove?: () => void;
  /** 있으면 루트가 버튼이다 — 기록 말풍선이 목표를 열 때. ✕와 함께 쓰지 않는다. */
  readonly onActivate?: () => void;
  readonly ariaLabel?: string;
}

/** 그룹 수신자 칩·기록 토큰. 인라인 contenteditable 토큰은 `mentionChipHtml`을 쓴다. */
export function MentionChip({ objectiveId, label, title, mark, tone, removeLabel, onRemove, onActivate, ariaLabel }: MentionChipProps) {
  const shown = `@${label}`;
  const tip = title ?? shown;
  const toneClass = tone !== null && tone !== undefined && MENTION_TONES.has(tone) ? ` is-tone-${tone}` : "";
  const className = `${mark === undefined ? `${MENTION_CHIP_CLASS} is-bare` : MENTION_CHIP_CLASS}${toneClass}`;
  const body = (
    <>
      {mark !== undefined ? <span className={MENTION_CHIP_MARK_CLASS} aria-hidden="true">{mark}</span> : null}
      <span className={MENTION_CHIP_LABEL_CLASS}><SwarmGlyph referenceId={objectiveId} /><span className={MENTION_CHIP_AT_CLASS}>@</span>{label}</span>
      {removeLabel ? (
        <span
          role="button"
          tabIndex={0}
          className={MENTION_CHIP_REMOVE_CLASS}
          aria-label={removeLabel}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => { event.stopPropagation(); onRemove?.(); }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            event.stopPropagation();
            onRemove?.();
          }}
        >
          ×
        </span>
      ) : null}
    </>
  );
  if (onActivate) {
    return (
      <button type="button" data-objective-title={objectiveId} className={className} title={tip} aria-label={ariaLabel ?? shown} onClick={(event) => { event.stopPropagation(); onActivate(); }}>
        {body}
      </button>
    );
  }
  return (
    <span className={className} title={tip} {...(ariaLabel ? { "aria-label": ariaLabel } : {})}>
      {body}
    </span>
  );
}
