import type { AdmiralStarState } from "@fleet-console/protocol/features/admiral/shared/contracts";

export type AdmiralStarSize = "anchor" | "hero" | "sidebar";

export interface AdmiralStarMotifProps {
  readonly state: AdmiralStarState;
  readonly size?: AdmiralStarSize;
  /** `attention` 상태에서 오류(`coral`) vs 확인 대기(`warn`) 구분. */
  readonly attentionTone?: "warn" | "coral";
  readonly testId?: string;
  readonly className?: string;
}

const SIZE_PX: Record<AdmiralStarSize, number> = {
  anchor: 44,
  hero: 40,
  sidebar: 22,
};

/**
 * 더 월드 별빛 요정 몽글이(`mongle-actor-rig.ts`) 유래 5각 쿠션 별 모티프.
 * - 뾰족한 직선 다각형이 아닌 둥근 5각 마시멜로 쿠션 실루엣 + 소프트 새틴 하이라이트 1획
 * - 꼭짓점 주변 크기 차등 별빛 입자 2기 (몽글이 시그니처)
 * - 4상태(idle / working / complete / attention)를 단일 색 채널 + 선 두께 + 외곽 링 패턴 + 보조 기호 4중 단서로 구별
 * - `prefers-reduced-motion: reduce` 및 라이트 테마에서도 움직임·글로우 없이 4상태가 즉시 구별된다.
 */
export function AdmiralStarMotif({
  state,
  size = "anchor",
  attentionTone = "warn",
  testId = "admiral-star-motif",
  className = "",
}: AdmiralStarMotifProps) {
  const px = SIZE_PX[size];
  const isSidebar = size === "sidebar";
  const classes = [
    "admiral-star-motif",
    `admiral-star-motif--${size}`,
    `admiral-star-motif--${state}`,
    state === "attention" && attentionTone === "coral" ? "is-coral" : "",
    className,
  ].filter(Boolean).join(" ");

  return (
    <span
      className={classes}
      data-testid={testId}
      data-state={state}
      data-size={size}
      data-attention-tone={state === "attention" ? attentionTone : undefined}
      aria-hidden="true"
    >
      <svg
        width={px}
        height={px}
        viewBox="0 0 64 64"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="admiral-star-svg"
        aria-hidden="true"
      >
        {/* 상태 외곽 링 — 사이드바 22px 마크에서는 생략하고 본체+우상단 점만 표시 */}
        {!isSidebar && state !== "idle" ? (
          <circle
            cx="32"
            cy="32"
            r="26.5"
            className="admiral-star-ring"
          />
        ) : null}

        {/* 몽글이 시그니처: 꼭짓점 주변 크기 차등 별빛 입자 2기 */}
        <circle
          cx="47"
          cy="16"
          r="2.4"
          className="admiral-star-particle admiral-star-particle--primary"
        />
        <circle
          cx="17"
          cy="20"
          r="1.7"
          className="admiral-star-particle admiral-star-particle--secondary"
        />

        {/* 말랑·통통한 5각 쿠션 별 본체 (중심 32,33 · 외접 ~18.5 · 내접 ~10.8) */}
        <path
          className="admiral-star-body"
          d="M32 14.5 C34.8 14.5 36.2 21.8 38.4 23.4 C40.6 25.0 48.2 24.4 49.1 27.1 C50.0 29.8 43.6 33.4 42.8 36.0 C42.0 38.6 44.8 45.6 42.5 47.3 C40.2 49.0 34.7 43.9 32.0 43.9 C29.3 43.9 23.8 49.0 21.5 47.3 C19.2 45.6 22.0 38.6 21.2 36.0 C20.4 33.4 14.0 29.8 14.9 27.1 C15.8 24.4 23.4 25.0 25.6 23.4 C27.8 21.8 29.2 14.5 32 14.5 Z"
          strokeLinejoin="round"
          strokeLinecap="round"
        />

        {/* 몽글이 쿠션 볼륨감을 전하는 좌상단 초승달 소프트 새틴 하이라이트 1획 */}
        <path
          className="admiral-star-highlight"
          d="M27.2 24.2 C25.0 26.0 23.4 28.4 23.2 31.2"
          strokeLinecap="round"
        />

        {/* complete 정적 보조 기호: 우하단 체크 마크 */}
        {state === "complete" && !isSidebar ? (
          <g className="admiral-star-complete-badge">
            <circle cx="48" cy="48" r="7.5" className="admiral-star-badge-bg" />
            <path
              d="M44.6 48.1 L47.0 50.5 L51.6 45.7"
              className="admiral-star-badge-check"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </g>
        ) : null}

        {/* attention 정적 보조 기호: 우상단 채움 비콘 점 */}
        {state === "attention" ? (
          <circle
            cx="49"
            cy="15"
            r={isSidebar ? 5.2 : 3.8}
            className="admiral-star-beacon"
          />
        ) : null}

        {/* 사이드바 22px 마크에서 working/complete 상태를 알려주는 작은 우상단 점 */}
        {isSidebar && (state === "working" || state === "complete") ? (
          <circle
            cx="50"
            cy="14"
            r="4.5"
            className="admiral-star-sidebar-dot"
          />
        ) : null}
      </svg>
    </span>
  );
}
