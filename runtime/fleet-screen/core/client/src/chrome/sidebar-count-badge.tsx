export type SidebarCountBadgeTone = "warn" | "danger";

export interface SidebarCountBadgeProps {
  readonly count: number;
  readonly compact?: boolean;
  readonly tone?: SidebarCountBadgeTone;
  readonly className?: string;
}

/**
 * 좌측 사이드바 상단 진입 행(승인 · 목표)이 공유하는 숫자 배지.
 * 기본은 `--warn` / `--canvas-abyss`, 긴급·기한 초과(`danger`)는 `--danger-fill` / `--text-on-coral`을 쓴다.
 */
export function SidebarCountBadge({
  count,
  compact = false,
  tone = "warn",
  className,
}: SidebarCountBadgeProps) {
  if (count <= 0) return null;
  const classes = [
    "sidebar-count-badge",
    compact ? "is-compact" : "",
    tone === "danger" ? "is-danger" : "",
    "num",
    className ?? "",
  ].filter(Boolean).join(" ");
  return <span className={classes}>{count}</span>;
}
