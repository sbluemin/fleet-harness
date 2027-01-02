import type { ReactNode } from "react";

import type { WorldIconName } from "../world-icons.js";
import { WorldIcon } from "../world-icons.js";
import "../kit/world-kit.css";
import "./moves.css";

/** 비행, 관전, 낚시, 쉬기가 같은 자리에 같은 모양으로 쓰는 아래 막대. 끝내는 버튼은 늘 오른쪽 끝이다. */
export function MoveBar({ label, live, docked = true, className, testId, above, onClick, children }: {
  readonly label?: string | undefined;
  /** 바뀐 말을 읽어 줄 막대. */
  readonly live?: boolean | undefined;
  /** 다른 것과 함께 쌓이는 자리(`the-world-seat-dock`)에서는 `false`. */
  readonly docked?: boolean | undefined;
  readonly className?: string | undefined;
  readonly testId?: string | undefined;
  /** 막대 바로 위에 뜨는 것. */
  readonly above?: ReactNode;
  readonly onClick?: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  return (
    <div
      className={`twk twk-moves-dock${docked ? " is-docked" : ""}`}
      data-testid={testId}
      role={live ? "status" : label ? "region" : undefined}
      aria-live={live ? "polite" : undefined}
      aria-label={label}
      onPointerDown={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
      onClick={(event) => {
        // 눌린 버튼에 초점이 남으면 Space와 Enter가 월드의 단축키 대신 그 버튼을 다시 누른다.
        const focused = document.activeElement;
        if (event.detail > 0 && focused instanceof HTMLElement && event.currentTarget.contains(focused)) focused.blur();
      }}
    >
      {above}
      <div className={`twk-bar twk-moves-bar twk-in${className ? ` ${className}` : ""}`} onClick={onClick}>{children}</div>
    </div>
  );
}

export function MoveLead({ icon, children }: { readonly icon?: WorldIconName | undefined; readonly children: ReactNode }) {
  return (
    <span className="twk-moves-lead">
      {icon ? <WorldIcon name={icon} size={18} /> : null}
      <span className="twk-one">{children}</span>
    </span>
  );
}

export function MoveKey({ name, children }: { readonly name: string; readonly children: ReactNode }) {
  return <span className="twk-moves-key"><kbd className="twk-key">{name}</kbd>{children}</span>;
}
