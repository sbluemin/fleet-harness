import type { CSSProperties } from "react";

/** 제독은 아바타 책과 독립된 고정 별빛을 쓴다. 밝은 별 위에서는 말풍선도 얼굴과 같은 어두운 잉크를 쓴다. */
export const admiralAccent = {
  "--conversation-accent": "var(--identity-admiral-star-ink)",
  "--conversation-accent-body": "var(--identity-admiral-star)",
  "--conversation-bubble-fill": "color-mix(in oklab, var(--identity-admiral-star) 75%, var(--mongle-amber))",
  "--conversation-human-ink": "var(--mongle-face)",
  "--conversation-action-ink": "var(--mongle-face)",
  "--conversation-action-idle-opacity": "var(--control-disabled-opacity)",
} as CSSProperties;
