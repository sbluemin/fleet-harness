import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { useRef, useState, type ReactNode } from "react";

import { MongleAvatar } from "../../../../character/portrait/mongle-avatar.js";
import type { WorldActorSpec } from "../../../shared/world-types.js";
import { resolveWorldActorEffectiveHat, useWorldWeatherMode } from "../../world-store.js";
import { KitField } from "../kit/world-kit.js";
import { WorldIcon } from "../world-icons.js";
import "./fleet-pages.css";

/** 줄마다 서는 사령관 얼굴. 떠난 사령관은 같은 크기의 빈 자리로 줄을 맞춘다. */
export function PageFace({ actor, size = 28 }: { readonly actor: WorldActorSpec | null | undefined; readonly size?: number | undefined }) {
  const weatherMode = useWorldWeatherMode();
  if (!actor) {
    return <span className="twk-page-face-gone" style={{ width: size, height: size }} aria-hidden="true"><WorldIcon name="commodore" size={Math.round(size * 0.6)} /></span>;
  }
  return (
    <MongleAvatar
      base={actor.baseId}
      tone={actor.tone}
      role={actor.role}
      state={actor.state}
      activity={actor.activity}
      hat={resolveWorldActorEffectiveHat(actor, weatherMode)}
      size={size}
      label={actor.name}
      placement="transcript"
      decorative
    />
  );
}

/** 제목 줄의 찾기 칸. 글이 있을 때 Esc는 창을 닫지 않고 글부터 지운다. */
export function PageSearch({ value, onChange, label, clearLabel, testId }: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly label: string;
  readonly clearLabel: string;
  readonly testId: string;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [focused, setFocused] = useState(false);
  usePopupDismiss({
    open: focused && value.length > 0,
    surfaceRef: inputRef,
    dismissOnOutsidePointer: false,
    dismissOnEscape: true,
    outsidePolicy: "topmost",
    onDismiss: (reason) => { if (reason === "escape") onChange(""); },
  });
  return (
    <span className="twk-page-search">
      <KitField
        ref={inputRef}
        role="searchbox"
        value={value}
        onChange={onChange}
        label={label}
        data-testid={testId}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={(event) => { if (event.key !== "Escape") event.stopPropagation(); }}
      />
      {value ? (
        <button type="button" className="twk-page-search-clear" data-testid={`${testId}-clear`} aria-label={clearLabel} onClick={() => { onChange(""); inputRef.current?.focus(); }}>
          <WorldIcon name="close" size={14} />
        </button>
      ) : null}
    </span>
  );
}

/** 보여 줄 것이 없을 때의 한 줄. */
export function PageEmpty({ children, action, testId }: { readonly children: ReactNode; readonly action?: ReactNode; readonly testId?: string | undefined }) {
  return <div className="twk-page-empty" data-testid={testId}><p>{children}</p>{action}</div>;
}
