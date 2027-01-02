import type { ReactNode } from "react";

import { WorldIcon, type WorldIconName } from "../world-icons.js";

/** 가까이 다가가면 아래 가운데에 나오는 막대. 지금 할 수 있는 일을 하나씩 단다. */
export function WorldNearDock({ children }: { readonly children: ReactNode }) {
  return <div className="twk twk-hud-near">{children}</div>;
}

/** `text`가 「E · 」로 시작하면 그 일을 E 키로도 할 수 있다는 뜻이다. 키는 글에서 떼어 그림으로 보인다. */
export function NearAction({ icon, text, label, onSelect, ...data }: {
  readonly icon: WorldIconName;
  readonly text: string;
  readonly label?: string | undefined;
  readonly onSelect: () => void;
} & { readonly [key: `data-${string}`]: string | undefined }) {
  const key = /^E\s*·\s*/.exec(text);
  return (
    <button type="button" className="twk-bar twk-hud-near-act" aria-label={label} {...data} onPointerDown={(e) => e.stopPropagation()} onClick={onSelect}>
      {key ? <kbd className="twk-key">E</kbd> : null}
      <WorldIcon name={icon} size={16} />
      <span className="twk-one">{key ? text.slice(key[0].length) : text}</span>
    </button>
  );
}
