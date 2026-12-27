import * as React from "react";
import "./chat-inline-header.css";

export const CHAT_INLINE_HEADER_SETTLE_MS = 1120;
const CHAT_INLINE_HEADER_STAGGER_STEP_MS = 60;
const CHAT_INLINE_HEADER_STAGGER_MAX_MS = 120;

export type ChatInlineHeaderStateTone = "default" | "active" | "warn" | "error";

/** 상태 앞에 서는 표시. 색도 여기서 정한다. */
export type ChatInlineMark = "queued" | "running" | "stopped" | "failed" | "waiting" | "done" | "archived" | "cancelled";

const MARK_TONE: Readonly<Partial<Record<ChatInlineMark, ChatInlineHeaderStateTone>>> = { running: "active", waiting: "warn", failed: "error" };

const MARK_STROKES: Readonly<Record<ChatInlineMark, readonly string[]>> = {
  queued: [], running: [],
  stopped: ["M4.2 3v6", "M7.8 3v6"],
  failed: ["M3.2 3.2l5.6 5.6", "M8.8 3.2l-5.6 5.6"],
  waiting: ["M4.1 4.4a1.9 1.9 0 1 1 2.8 1.7c-.6.35-.9.6-.9 1.2"],
  done: ["M2.2 6.4 4.8 9l5-5.8"],
  archived: ["M1.8 2.6h8.4v2H1.8z", "M2.6 4.6v4.8h6.8V4.6", "M5 6.7h2"],
  cancelled: ["M3 6h6"],
};

function MarkGlyph({ mark, leaving = false }: { readonly mark: ChatInlineMark; readonly leaving?: boolean }) {
  return (
    <svg viewBox="0 0 12 12" className={leaving ? "is-leaving" : undefined} aria-hidden="true" focusable="false">
      {mark === "running" ? <circle className="is-dot" cx="6" cy="6" r="1.8" /> : null}
      {mark === "queued" ? <circle cx="6" cy="6" r="2.2" /> : null}
      {MARK_STROKES[mark].map((d) => <path key={d} pathLength={1} d={d} />)}
      {mark === "waiting" ? <circle className="is-dot" cx="6" cy="9.7" r=".85" /> : null}
    </svg>
  );
}

/** 배경 강조가 다 지나간 뒤에 바뀐 흔적을 걷는다. */
const STATE_TURN_MS = 1050;

function isCalm(): boolean {
  return typeof document !== "undefined" && document.documentElement.dataset.reduceMotion === "on"
    || typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

interface StateTurn {
  readonly mark: ChatInlineMark | undefined;
  readonly label: string | undefined;
  /** 직전 상태. 바뀌는 동안에만 남는다. */
  readonly left: { readonly mark: ChatInlineMark; readonly label: string | undefined } | null;
  readonly turn: number;
}

/** 상태가 바뀐 때를 센다. 처음 서거나 상태를 뒤늦게 알게 된 줄은 움직이지 않는다. */
function useStateTurn(mark: ChatInlineMark | undefined, label: string | undefined): StateTurn {
  const [view, setView] = React.useState<StateTurn>({ mark, label, left: null, turn: 0 });
  if (view.mark !== mark || view.label !== label) {
    const moved = view.mark !== undefined && mark !== undefined && view.mark !== mark && !isCalm();
    setView({ mark, label, left: moved ? { mark: view.mark, label: view.label } : null, turn: moved ? view.turn + 1 : view.turn });
  }
  React.useEffect(() => {
    if (!view.left) return undefined;
    const timer = window.setTimeout(() => setView((current) => current.turn === view.turn ? { ...current, left: null } : current), STATE_TURN_MS);
    return () => window.clearTimeout(timer);
  }, [view.left, view.turn]);
  return view;
}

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
  /** 있으면 가운뎃점 자리에 서고, 바뀔 때 이 줄만 움직인다. `stateTone`은 표시가 정한다. */
  readonly mark?: ChatInlineMark | undefined;
  /** 이 줄을 적을 때의 상태. 지금 상태 앞에 흐리게 남는다. */
  readonly pastLabel?: string | undefined;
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
 * 상태는 이름의 마지막 낱말 뒤에 이어져 이름이 길어도 잘리지 않는다.
 * 마운트 시 최종 이름 자리를 먼저 확보해 펼침 중 본문이 밀리지 않게 하며,
 * `receivedAt`이 정착 창(1120ms) 이내인 신규 도착 항목에만 등장 애니메이션을 재생한다.
 */
export function ChatInlineHeaderItem({
  glyph,
  glyphLabelled = false,
  label,
  stateLabel,
  mark,
  pastLabel,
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

  const { left, turn } = useStateTurn(mark, stateLabel);
  const stateRef = React.useRef<HTMLSpanElement | null>(null);
  const stateWidth = React.useRef(0);
  const moved = React.useRef(turn);
  React.useLayoutEffect(() => {
    const node = stateRef.current;
    const from = stateWidth.current;
    const to = node?.offsetWidth ?? 0;
    stateWidth.current = to;
    if (moved.current === turn) return;
    moved.current = turn;
    if (node?.animate && from && to && from !== to) {
      node.animate([{ width: `${from}px` }, { width: `${to}px` }], { duration: 260, easing: "cubic-bezier(.22, 1, .36, 1)" });
    }
  }, [turn, mark, stateLabel, pastLabel]);

  const stateInk = mark ? MARK_TONE[mark] ?? "default" : stateTone;
  const stateToneClass = stateInk === "default" ? "" : `is-state-${stateInk}`;

  const itemClasses = [
    "chat-inline-header-item",
    className,
    `is-tone-${tone}`,
    entering ? "is-entering" : "",
    left ? "is-changed" : "",
    mark === "archived" ? "is-archived" : "",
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
      {entering && !left ? <span className="chat-inline-header-bg" aria-hidden="true" style={delayStyle} /> : null}
      {left ? <span key={turn} className="chat-inline-header-bg" aria-hidden="true" /> : null}
      <span className="chat-inline-header-glyph-wrap" aria-hidden={glyphLabelled ? undefined : true} style={delayStyle}>
        {glyph}
      </span>
      <span className="chat-inline-header-text" style={delayStyle}>
        <span className={labelClasses} {...labelDataAttributes}>{label}</span>
        {stateLabel ? <>
          {" "}
          <span ref={stateRef} className={stateClasses}>
            {mark ? (
              <span className="chat-inline-header-mark" aria-hidden="true">
                {left ? <MarkGlyph key={`left-${turn}`} mark={left.mark} leaving /> : null}
                <MarkGlyph key={turn} mark={mark} />
              </span>
            ) : <span className="chat-inline-header-state-sep" aria-hidden="true">·</span>}
            {pastLabel ? <span className="chat-inline-header-past">{pastLabel} <span aria-hidden="true">→</span></span> : null}
            <span className="chat-inline-header-word">
              <span key={turn} className="chat-inline-header-word-now">{stateLabel}</span>
              {left?.label ? <span key={`left-${turn}`} className="chat-inline-header-word-left" aria-hidden="true">{left.label}</span> : null}
            </span>
          </span>
        </> : null}
      </span>
    </button>
  );
}
