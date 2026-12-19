import { useState, type ReactNode } from "react";
import type { ComposerRefIconKey, ComposerRefTone } from "./rich-editor-model.js";

/**
 * 공용 `@`·`/` 덱 및 무장식 인라인 참조 토큰의 16px 아이콘과 시맨틱 톤.
 *
 * 색은 모두 `theme.css` 의 `--composer-ref-*` 토큰(`is-ref-<tone>`)으로만 소비한다.
 */

const REF_TONE_RING: readonly ComposerRefTone[] = [
  "blue",
  "violet",
  "emerald",
  "amber",
  "teal",
  "rose",
  "indigo",
  "red",
];

/** 설치된 플러그인 id 에 대해 테마 대비가 보장된 결정적 시맨틱 톤을 배정한다. */
export function pluginRefTone(pluginId: string): ComposerRefTone {
  let hash = 0;
  for (let i = 0; i < pluginId.length; i += 1) {
    hash = ((hash << 5) - hash + pluginId.charCodeAt(i)) | 0;
  }
  return REF_TONE_RING[Math.abs(hash) % REF_TONE_RING.length]!;
}

/** 몽글·발화자 톤 이름(`--id-*` 8톤)을 컴포저 참조 톤(`--composer-ref-*`)으로 옮긴다. */
export function refToneFromIdentityTone(tone: string | null | undefined, fallback: ComposerRefTone = "indigo"): ComposerRefTone {
  switch (tone) {
    case "amber": return "amber";
    case "teal": return "teal";
    case "indigo": return "indigo";
    case "rose": return "rose";
    case "crimson": return "red";
    case "moss": return "emerald";
    case "cerulean": return "blue";
    case "plum": return "violet";
    default: return fallback;
  }
}

export function ComposerRefIcon({ name }: { readonly name: ComposerRefIconKey }) {
  switch (name) {
    case "image":
      return (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="2.25" y="2.75" width="11.5" height="10.5" rx="2" stroke="currentColor" strokeWidth="1.35" />
          <circle cx="5.75" cy="6" r="1.1" fill="currentColor" />
          <path d="M3.25 11.5l3.2-3.2 2.25 2.15 1.9-1.85 2.15 2.9" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "quote":
      return (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M3.25 4.25h9.5M3.25 8h6.5M3.25 11.75h7.5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
        </svg>
      );
    case "file":
      return (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M4 2.25h5.2L12.5 5.5v8.25a.75.75 0 0 1-.75.75h-7.5a.75.75 0 0 1-.75-.75V3a.75.75 0 0 1 .75-.75Z" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
          <path d="M9 2.5v3.25h3.25M5.75 8.5h4.5M5.75 11h3" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
        </svg>
      );
    case "folder":
      return (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M2.25 4.5a1.25 1.25 0 0 1 1.25-1.25h3l1.3 1.5h4.7a1.25 1.25 0 0 1 1.25 1.25v5.5a1.25 1.25 0 0 1-1.25 1.25h-9a1.25 1.25 0 0 1-1.25-1.25V4.5Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
        </svg>
      );
    case "plugin":
      return (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M6 2.5v3M10 2.5v3M4 5.5h8v2.25a4 4 0 0 1-8 0V5.5ZM8 11.75v2" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "spark":
      return (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M8 2.25 9.4 6.6 13.75 8 9.4 9.4 8 13.75 6.6 9.4 2.25 8 6.6 6.6 8 2.25Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
        </svg>
      );
    case "person":
      return (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="5.5" r="2.5" stroke="currentColor" strokeWidth="1.35" />
          <path d="M3.25 13.25a4.75 4.75 0 0 1 9.5 0" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
        </svg>
      );
    case "users":
      return (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="6" cy="5.75" r="2.1" stroke="currentColor" strokeWidth="1.3" />
          <path d="M2.25 13a3.75 3.75 0 0 1 7.5 0" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
          <circle cx="11" cy="6.25" r="1.6" stroke="currentColor" strokeWidth="1.25" />
          <path d="M11 9.5c1.55 0 2.75 1.15 2.75 2.75" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
        </svg>
      );
    case "target":
      return (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.3" />
          <circle cx="8" cy="8" r="2.5" stroke="currentColor" strokeWidth="1.3" />
          <circle cx="8" cy="8" r="0.8" fill="currentColor" />
        </svg>
      );
    case "terminal":
      return (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M3.25 4.75 6.75 8l-3.5 3.25M8.25 11.25h4.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "sliders":
      return (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
          <circle cx="5.5" cy="4.5" r="1.5" fill="var(--popover-face)" stroke="currentColor" strokeWidth="1.3" />
          <circle cx="10.5" cy="8" r="1.5" fill="var(--popover-face)" stroke="currentColor" strokeWidth="1.3" />
          <circle cx="6.5" cy="11.5" r="1.5" fill="var(--popover-face)" stroke="currentColor" strokeWidth="1.3" />
        </svg>
      );
    case "browser":
      return (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
          <circle cx="8" cy="8" r="6" />
          <ellipse cx="8" cy="8" rx="2.6" ry="6" />
          <path d="M2 8h12" />
        </svg>
      );
    case "desktop":
      return (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="2.25" y="2.75" width="11.5" height="8" rx="1.5" stroke="currentColor" strokeWidth="1.35" />
          <path d="M5.5 13.25h5M8 10.75v2.5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
        </svg>
      );
  }
}

export function DeckChevronRight() {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M6 3.75 10.25 8 6 12.25" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function DeckChevronLeft() {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M10 3.75 5.75 8 10 12.25" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function DeckCheckIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M3.5 8.5 6.5 11.5 12.5 4.75" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** 설치된 플러그인 아이콘 — 실제 icon URL 이 있으면 16px img, 없거나 로드 실패 시 깔끔한 SVG 폴백. */
export function ComposerPluginIcon({ iconUrl, fallback = "plugin" }: { readonly iconUrl?: string | undefined; readonly fallback?: "plugin" | "browser" }) {
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  if (iconUrl && brokenUrl !== iconUrl) {
    return (
      <img
        src={iconUrl}
        alt=""
        width={16}
        height={16}
        loading="lazy"
        decoding="async"
        draggable={false}
        onError={() => setBrokenUrl(iconUrl)}
      />
    );
  }
  return <ComposerRefIcon name={fallback} />;
}

export interface InlineRefTokenProps {
  readonly label: string;
  readonly tone?: ComposerRefTone;
  readonly icon?: ReactNode;
  readonly title?: string;
  readonly ariaLabel?: string;
  readonly onActivate?: () => void;
}

/** 말풍선·정적 본문 속 무장식 인라인 참조 토큰 — @·배경·테두리·× 없이 16px 아이콘 + 색상 이름만 선다. */
export function InlineRefToken({ label, tone = "blue", icon, title, ariaLabel, onActivate }: InlineRefTokenProps) {
  const className = `fc-inline-ref is-ref-${tone}`;
  const body = (
    <>
      {icon !== undefined ? <span className="fc-inline-ref-icon" aria-hidden="true">{icon}</span> : null}
      <span className="fc-inline-ref-label">{label}</span>
    </>
  );
  if (onActivate) {
    return (
      <button
        type="button"
        className={className}
        title={title ?? label}
        aria-label={ariaLabel ?? label}
        onClick={(event) => {
          event.stopPropagation();
          onActivate();
        }}
      >
        {body}
      </button>
    );
  }
  return (
    <span className={className} title={title ?? label} {...(ariaLabel ? { "aria-label": ariaLabel } : {})}>
      {body}
    </span>
  );
}
