import type { MouseEventHandler } from "react";

import "./tool-use-title.css";

export interface SidebarToolUseTitleProps {
  readonly text: string;
  readonly toolUsing: boolean;
  readonly titleClassName: string;
  readonly boxClassName?: string;
  readonly onClick?: MouseEventHandler<HTMLSpanElement>;
  readonly onDoubleClick?: MouseEventHandler<HTMLSpanElement>;
  readonly onMouseDown?: MouseEventHandler<HTMLSpanElement>;
}

/**
 * 사령관·지휘관 행이 공유하는 브라우저·컴퓨터 제어 제목 표시.
 * 제어 중에는 제어 시그니처 dim→vivid 톤과 GPU 합성 물결 마루(aria-hidden 사본)를 겹쳐 긴 제목 말줄임을 유지한다.
 */
export function SidebarToolUseTitle({
  text,
  toolUsing,
  titleClassName,
  boxClassName,
  onClick,
  onDoubleClick,
  onMouseDown,
}: SidebarToolUseTitleProps) {
  const boxClass = [
    "side-bar-tool-title-box",
    toolUsing ? "is-tool-using" : "",
    boxClassName ?? "",
  ].filter(Boolean).join(" ");
  const textClass = ["side-bar-tool-title-text", titleClassName].filter(Boolean).join(" ");

  return (
    <span className={boxClass}>
      <span
        className={textClass}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
        onMouseDown={onMouseDown}
      >
        {text}
      </span>
      {toolUsing ? (
        <span className="side-bar-tool-title-crest" aria-hidden="true">
          <span>{text}</span>
        </span>
      ) : null}
    </span>
  );
}
