export function CommandBoardGlyph({
  size = 15,
  strokeWidth = 1.4,
}: {
  readonly size?: number;
  readonly strokeWidth?: number;
}) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="2" width="5" height="5" rx="1.3" />
      <rect x="9" y="9" width="5" height="5" rx="1.3" />
      <path d="M4.5 7v2a2.5 2.5 0 0 0 2.5 2.5h2" />
    </svg>
  );
}
