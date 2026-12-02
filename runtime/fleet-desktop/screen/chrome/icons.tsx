/**
 * Pure React SVG icons for Fleet Browser chrome.
 * Zero `dangerouslySetInnerHTML` or raw markup strings.
 */

import type { ReactElement } from "react";

interface GlyphProps {
  readonly size?: number;
  readonly className?: string;
}

const strokeProps = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.3,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

export function ReloadGlyph({ size = 14 }: GlyphProps): ReactElement {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" {...strokeProps}>
      <path d="M13 8A5 5 0 1 1 8 3" />
      <path d="M8 1v3M6.5 2.5 8 4l1.5-1.5" />
    </svg>
  );
}

export function PinGlyph({ size = 14 }: GlyphProps): ReactElement {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" {...strokeProps}>
      <path d="M6.2 2.5h3.6l-.5 3.3 2 2v1.1H4.7V7.8l2-2z" />
      <path d="M8 8.9v4.5" />
    </svg>
  );
}

export function HomeGlyph({ size = 14 }: GlyphProps): ReactElement {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" {...strokeProps}>
      <path d="M2 7.6 8 2.4l6 5.2" />
      <path d="M3.6 6.4v6.1a1 1 0 0 0 1 1h6.8a1 1 0 0 0 1-1V6.4" />
      <path d="M6.6 13.5V9.6h2.8v3.9" />
    </svg>
  );
}

export function GlobeGlyph({ size = 14 }: GlyphProps): ReactElement {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" {...strokeProps}>
      <circle cx="8" cy="8" r="6" />
      <path d="M2 8h12M8 2c2 2 2 10 0 12M8 2c-2 2-2 10 0 12" />
    </svg>
  );
}

export function AgentGlyph({ size = 10 }: GlyphProps): ReactElement {
  return (
    <svg viewBox="0 0 12 12" width={size} height={size} aria-hidden="true" focusable="false">
      <path d="M6 1.2 7.2 4.8 10.8 6 7.2 7.2 6 10.8 4.8 7.2 1.2 6 4.8 4.8Z" fill="currentColor" />
    </svg>
  );
}

export function MoreGlyph({ size = 16, className = "fc-more-glyph" }: GlyphProps): ReactElement {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" className={className}>
      <g className="fc-more-dots" fill="currentColor">
        <circle cx="8" cy="3.5" r="1.3" />
        <circle cx="8" cy="8" r="1.3" />
        <circle cx="8" cy="12.5" r="1.3" />
      </g>
      <path
        className="fc-more-x"
        d="M4.5 4.5l7 7M11.5 4.5l-7 7"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}
