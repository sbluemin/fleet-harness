import type { CSSProperties } from "react";

/** 태스크포스 합동 대화는 사령관 8톤·제독 별빛·상태 신호와 겹치지 않는 고유 시그니처 색을 쓴다. */
export const taskforceAccent = {
  "--conversation-accent": "var(--identity-taskforce-ink)",
  "--conversation-accent-body": "var(--identity-taskforce)",
  "--conversation-bubble-fill": "var(--identity-taskforce-bubble)",
  "--conversation-human-ink": "var(--text-on-identity)",
  "--conversation-action-ink": "var(--identity-taskforce-action-ink)",
  "--conversation-action-idle-opacity": "var(--control-disabled-opacity)",
} as CSSProperties;
