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

export function SearchGlyph({ size = 14 }: GlyphProps): ReactElement {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" {...strokeProps}>
      <circle cx="6.5" cy="6.5" r="4.5" />
      <path d="m10 10 4 4" />
    </svg>
  );
}

export function CameraGlyph({ size = 14 }: GlyphProps): ReactElement {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" {...strokeProps}>
      <path d="M5.5 3.5 6.6 2h2.8l1.1 1.5H13a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 13 13.5H3A1.5 1.5 0 0 1 1.5 12V5A1.5 1.5 0 0 1 3 3.5h2.5Z" />
      <circle cx="8" cy="8.5" r="2.6" />
    </svg>
  );
}

export function CommentGlyph({ size = 14 }: GlyphProps): ReactElement {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" {...strokeProps}>
      <path d="M2.5 3.5A1.5 1.5 0 0 1 4 2h8a1.5 1.5 0 0 1 1.5 1.5v6A1.5 1.5 0 0 1 12 11H7l-3.2 2.6V11H4a1.5 1.5 0 0 1-1.5-1.5v-6Z" />
      <path d="M5.5 5.5h5M5.5 8h3" />
    </svg>
  );
}

export function ExternalGlyph({ size = 14 }: GlyphProps): ReactElement {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" {...strokeProps}>
      <path d="M6.5 3.5H4A1.5 1.5 0 0 0 2.5 5v7A1.5 1.5 0 0 0 4 13.5h7a1.5 1.5 0 0 0 1.5-1.5V9.5M9.5 2.5H13.5V6.5M13.5 2.5 7.5 8.5" />
    </svg>
  );
}

export function ProfileGlyph({ size = 14 }: GlyphProps): ReactElement {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" {...strokeProps}>
      <path d="M8 1.8 13 3.6v4.1c0 3-2 5.2-5 6.5-3-1.3-5-3.5-5-6.5V3.6z" />
    </svg>
  );
}

export function EphemeralGlyph({ size = 14 }: GlyphProps): ReactElement {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" {...strokeProps}>
      <path d="M3 7.4 4.4 3.4h7.2L13 7.4" />
      <path d="M1.8 7.4h12.4" />
      <circle cx="5" cy="10.4" r="2" />
      <circle cx="11" cy="10.4" r="2" />
      <path d="M7 10.4h2" />
    </svg>
  );
}

export function ImportGlyph({ size = 14 }: GlyphProps): ReactElement {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" {...strokeProps}>
      <path d="M8 2v8M4.8 6.8 8 10l3.2-3.2" />
      <path d="M2.5 10.5V12A1.5 1.5 0 0 0 4 13.5h8a1.5 1.5 0 0 0 1.5-1.5v-1.5" />
    </svg>
  );
}

export function EraseGlyph({ size = 14 }: GlyphProps): ReactElement {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" {...strokeProps}>
      <path d="M2.6 4.4h10.8" />
      <path d="M6.4 4.4V2.9h3.2v1.5" />
      <path d="M4 4.4l.6 8a1 1 0 0 0 1 .9h4.8a1 1 0 0 0 1-.9l.6-8" />
    </svg>
  );
}

export function MonitorGlyph({ size = 14 }: GlyphProps): ReactElement {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" {...strokeProps}>
      <rect x="1.5" y="2.5" width="13" height="8.5" rx="1.5" />
      <path d="M5.5 14h5M8 11v3" />
    </svg>
  );
}

export function PhoneGlyph({ size = 14 }: GlyphProps): ReactElement {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" {...strokeProps}>
      <rect x="4.5" y="1.5" width="7" height="13" rx="1.5" />
      <path d="M7 12.2h2" />
    </svg>
  );
}

export function TabletGlyph({ size = 14 }: GlyphProps): ReactElement {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" {...strokeProps}>
      <rect x="2.5" y="1.5" width="11" height="13" rx="1.5" />
      <path d="M7 12.4h2" />
    </svg>
  );
}

export function PlusGlyph({ size = 14 }: GlyphProps): ReactElement {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" {...strokeProps}>
      <path d="M8 3v10M3 8h10" />
    </svg>
  );
}

export function CloseGlyph({ size = 14 }: GlyphProps): ReactElement {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" {...strokeProps}>
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}

export function TabsHorizontalGlyph({ size = 14 }: GlyphProps): ReactElement {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" {...strokeProps}>
      <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" />
      <path d="M1.5 6.2h13" />
    </svg>
  );
}

export function TabsVerticalGlyph({ size = 14 }: GlyphProps): ReactElement {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" {...strokeProps}>
      <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" />
      <path d="M5.7 2.5v11" />
    </svg>
  );
}

export function TabsCollapseGlyph({ size = 14 }: GlyphProps): ReactElement {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" {...strokeProps}>
      <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" />
      <path d="M5.7 2.5v11" />
      <path d="M11 6.2 9.2 8l1.8 1.8" />
    </svg>
  );
}

export function PointerGlyph({ size = 14 }: GlyphProps): ReactElement {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" {...strokeProps}>
      <path d="M3.2 2.6 12.6 6.6 8.7 8.3 7 12.4z" />
    </svg>
  );
}

export function KeyGlyph({ size = 14 }: GlyphProps): ReactElement {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" {...strokeProps}>
      <rect x="4" y="7" width="8" height="6.5" rx="1.5" />
      <path d="M5.5 7V5.5a2.5 2.5 0 0 1 5 0V7" />
    </svg>
  );
}

export function PenGlyph({ size = 14 }: GlyphProps): ReactElement {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" {...strokeProps}>
      <path d="M10.8 2.8 13.2 5.2 5.5 12.9 2.5 13.5 3.1 10.5z" />
    </svg>
  );
}

export function ArrowGlyph({ size = 14 }: GlyphProps): ReactElement {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" {...strokeProps}>
      <path d="M3 13 13 3M6.5 3H13v6.5" />
    </svg>
  );
}

export function RectGlyph({ size = 14 }: GlyphProps): ReactElement {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" {...strokeProps}>
      <rect x="2.5" y="3.5" width="11" height="9" rx="1" />
    </svg>
  );
}

export function UndoGlyph({ size = 14 }: GlyphProps): ReactElement {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" {...strokeProps}>
      <path d="M6 3.5 2.5 7 6 10.5" />
      <path d="M2.5 7H10a3.5 3.5 0 0 1 0 7H8" />
    </svg>
  );
}

export function CheckGlyph({ size = 14 }: GlyphProps): ReactElement {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false" {...strokeProps}>
      <path d="m3.5 8.5 3 3 6-7" />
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

export function GuardCursorGlyph({ size = 18 }: GlyphProps): ReactElement {
  return (
    <svg viewBox="0 0 20 20" width={size} height={size} aria-hidden="true" focusable="false">
      <path d="M3.5 2.5 16.5 10.5 10.5 11.8 7.8 17.5Z" />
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
