import * as React from "react";
import "./chat-inline-header.css";

export const CHAT_INLINE_HEADER_SETTLE_MS = 1120;
const CHAT_INLINE_HEADER_STAGGER_STEP_MS = 60;
const CHAT_INLINE_HEADER_STAGGER_MAX_MS = 120;

export type ChatInlineHeaderStateTone = "default" | "active" | "warn" | "error";

export interface ChatInlineHeaderRowProps extends React.HTMLAttributes<HTMLDivElement> {
  readonly children: React.ReactNode;
}

export function ChatInlineHeaderRow({ className, children, ...rest }: ChatInlineHeaderRowProps) {
  return (
    <div {...rest} className={className ? `chat-inline-header-row ${className}` : "chat-inline-header-row"}>
      {children}
    </div>
  );
}

export interface ChatInlineHeaderItemProps {
  readonly glyph: React.ReactNode;
  /** 글리프가 스스로 이름이나 숨김을 정한다. 없으면 장식으로 보고 통째로 숨긴다. */
  readonly glyphLabelled?: boolean | undefined;
  readonly label: React.ReactNode;
  readonly stateLabel?: string | undefined;
  readonly stateTone?: ChatInlineHeaderStateTone | undefined;
  readonly stateClassName?: string | undefined;
  readonly tone: string;
  readonly index?: number | undefined;
  readonly receivedAt?: number | undefined;
  readonly onClick?: (() => void) | undefined;
  readonly className?: string | undefined;
  readonly labelClassName?: string | undefined;
  readonly labelDataAttributes?: Readonly<Record<string, string | undefined>> | undefined;
  readonly dataAttributes?: Readonly<Record<string, string | undefined>> | undefined;
  readonly testId?: string | undefined;
  readonly title?: string | undefined;
}

/**
 * 공용 대화 인라인 헤더 항목 — 사령관·TF 목표 보고, 제독 위임, 제독 자동 보고가
 * 동일한 2단 색 문법(`제목 · 상태`)과 3단 등장 애니메이션(배경 1000ms + 글리프 320ms + 라벨 600ms)을 공유한다.
 * 마운트 시 최종 이름 자리를 먼저 확보해 펼침 중 본문이 밀리지 않게 하며,
 * `receivedAt`이 정착 창(1120ms) 이내인 신규 도착 항목에만 등장 애니메이션을 재생한다.
 */
export function ChatInlineHeaderItem({
  glyph,
  glyphLabelled = false,
  label,
  stateLabel,
  stateTone = "default",
  stateClassName,
  tone,
  index = 0,
  receivedAt,
  onClick,
  className,
  labelClassName,
  labelDataAttributes,
  dataAttributes,
  testId,
  title,
}: ChatInlineHeaderItemProps) {
  const [elapsedMs] = React.useState<number | null>(() => (
    typeof receivedAt === "number" && Number.isFinite(receivedAt) ? Math.max(0, Date.now() - receivedAt) : null
  ));
  const entering = elapsedMs !== null && elapsedMs < CHAT_INLINE_HEADER_SETTLE_MS;
  const delayStyle = entering
    ? { animationDelay: `${Math.min(index * CHAT_INLINE_HEADER_STAGGER_STEP_MS, CHAT_INLINE_HEADER_STAGGER_MAX_MS) - elapsedMs}ms` }
    : undefined;

  const stateToneClass = stateTone === "active"
    ? "is-state-active"
    : stateTone === "warn"
      ? "is-state-warn"
      : stateTone === "error"
        ? "is-state-error"
        : "";

  const itemClasses = [
    "chat-inline-header-item",
    className,
    `is-tone-${tone}`,
    entering ? "is-entering" : "",
  ].filter(Boolean).join(" ");

  const labelClasses = ["chat-inline-header-label", labelClassName].filter(Boolean).join(" ");
  const stateClasses = ["chat-inline-header-state", stateClassName, stateToneClass].filter(Boolean).join(" ");

  return (
    <button
      type="button"
      disabled={!onClick}
      onClick={onClick}
      title={title}
      data-testid={testId}
      {...dataAttributes}
      className={itemClasses}
    >
      {entering ? <span className="chat-inline-header-bg" aria-hidden="true" style={delayStyle} /> : null}
      <span className="chat-inline-header-glyph-wrap" aria-hidden={glyphLabelled ? undefined : true} style={delayStyle}>
        {glyph}
      </span>
      <span className={labelClasses} {...labelDataAttributes} style={delayStyle}>
        {label}
      </span>
      {stateLabel ? (
        <span className={stateClasses} style={delayStyle}>
          <span className="chat-inline-header-state-sep" aria-hidden="true">·</span>
          {" "}
          {stateLabel}
        </span>
      ) : null}
    </button>
  );
}
