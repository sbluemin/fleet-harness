import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type TransitionEvent } from "react";
import type { TaskforceMemberStatusKind } from "./display-model.js";

/**
 * 태스크포스 입력 캡슐 안 맨 위 트레이 — 성원 상태·새 답변 이동·활성 앞선 요청 대체를 캡슐과 같은 면 위 한 줄로 세운다.
 * 보일 것이 없으면 접힘 전환이 끝난 뒤 DOM 을 거둬, 캡슐이 줄바꿈·간격·헤어라인 흔적 없이 원래 모양(0px) 그대로 남는다.
 * 앞선 요청 대체를 켜는 단추는 이 트레이가 아니라 캡슐 오른쪽 원형 단추(`taskforce-supersede-toggle`)다.
 */

/** 닫힘 전환 시간(CSS `.taskforce-composer-tray` 의 220ms 와 같다) — transitionend 가 오지 않을 때 거두는 안전망에 여유를 더한다. */
const TRAY_CLOSE_MS = 220;
const TRAY_CLOSE_FALLBACK_MS = TRAY_CLOSE_MS + 80;

export interface TaskforceTrayStatus {
  readonly kind: TaskforceMemberStatusKind;
  readonly names: readonly string[];
  readonly label: string;
}

export interface TaskforceTrayContent {
  readonly statuses: readonly TaskforceTrayStatus[];
  /** 새 답변 이동 — 미열람이 있고 첫 미열람 항목을 알 때만. */
  readonly unread: { readonly label: string; readonly ariaLabel: string } | null;
  /** 활성 앞선 요청 대체 — 켜져 있을 때만. 누르면 즉시 해제된다. */
  readonly supersede: { readonly label: string; readonly ariaLabel: string } | null;
}

export function taskforceTrayHasContent(content: TaskforceTrayContent): boolean {
  return content.statuses.length > 0 || content.unread !== null || content.supersede !== null;
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

export function TaskforceComposerTray({ content, onJumpToUnread, onCancelSupersede }: {
  readonly content: TaskforceTrayContent;
  readonly onJumpToUnread: () => void;
  readonly onCancelSupersede: () => void;
}) {
  const open = taskforceTrayHasContent(content);
  // 대화를 열 때 이미 있던 줄은 조용히 선다 — 등장 강조는 이 화면을 보는 동안 새로 생기거나 바뀐 항목에만 돈다.
  const intro = useRef(true);
  useEffect(() => { intro.current = false; }, []);
  // 닫히는 동안에는 마지막으로 보인 내용을 그대로 접는다(내용이 먼저 사라져 높이가 튀지 않게).
  const lastShown = useRef(content);
  if (open) lastShown.current = content;
  const shown = open ? content : lastShown.current;

  const rootRef = useRef<HTMLDivElement | null>(null);
  const [mounted, setMounted] = useState(open);
  const [expanded, setExpanded] = useState(open);

  // 초점이 트레이 안에 있으면 같은 캡슐의 입력으로 돌려준다 — 누른 단추가 사라져도 초점이 BODY 로 빠지지 않는다.
  const returnFocusToInput = () => {
    const root = rootRef.current;
    if (root && root.contains(document.activeElement)) root.closest(".fc-composer-capsule")?.querySelector<HTMLElement>(".fc-composer-input")?.focus({ preventScroll: true });
  };

  // 열림: 0fr 로 먼저 그린 뒤(스타일 확정) 다음 프레임에 1fr 로 바꿔 전환이 반드시 돈다. 닫히던 중이면 그 자리에서 되돌아 펼친다.
  useLayoutEffect(() => {
    if (!open) return;
    if (!mounted) { setMounted(true); return; }
    if (expanded) return;
    if (prefersReducedMotion()) { setExpanded(true); return; }
    void rootRef.current?.getBoundingClientRect();
    const frame = requestAnimationFrame(() => setExpanded(true));
    return () => cancelAnimationFrame(frame);
  }, [open, mounted, expanded]);

  // 닫힘: 접힘 전환이 끝나면 거둔다. 움직임 줄이기에서는 기다리지 않고 바로 거둔다.
  useEffect(() => {
    if (open || !mounted) return;
    setExpanded(false);
    // 트레이 안 단추를 누른 채 트레이 전체가 닫히면 초점이 사라지지 않게 같은 캡슐의 입력으로 돌려준다.
    returnFocusToInput();
    if (prefersReducedMotion()) { setMounted(false); return; }
    const timer = window.setTimeout(() => setMounted(false), TRAY_CLOSE_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [open, mounted]);

  // 대체 해제는 트레이가 계속 열려 있어도(상태·새 답변이 남아) 그 단추를 거두므로, 해제 전에 초점부터 입력으로 옮긴다.
  const cancelSupersede = () => {
    returnFocusToInput();
    onCancelSupersede();
  };

  const onTransitionEnd = (event: TransitionEvent<HTMLDivElement>) => {
    if (open || event.target !== event.currentTarget || event.propertyName !== "grid-template-rows") return;
    setMounted(false);
  };

  if (!mounted) return null;
  const quiet = intro.current;
  return (
    <div
      ref={rootRef}
      className="fc-composer-top-tray taskforce-composer-tray"
      data-open={expanded ? "true" : "false"}
      inert={!open || undefined}
      onTransitionEnd={onTransitionEnd}
    >
      <div className="taskforce-composer-tray-clip">
        <div className="taskforce-composer-tray-body">
          {shown.statuses.length > 0 ? (
            <div className="taskforce-status-list" role="status" aria-live="polite">
              {shown.statuses.map(({ kind, names, label }) => (
                <span key={kind} className={`taskforce-status-item is-${kind}`} data-status={kind}>
                  <TrayFace key={names.join("\u0000")} quiet={quiet} mark={null}>
                    <span className="taskforce-status-names">{names.join(", ")}</span>
                    <span className="taskforce-status-sep" aria-hidden="true">·</span>
                    <span className="taskforce-status-label">{label}</span>
                  </TrayFace>
                </span>
              ))}
            </div>
          ) : null}
          {shown.unread || shown.supersede ? (
            // 새 답변 이동을 오른쪽 끝에 둔다 — 대체를 켜고 꺼도 그 단추는 제자리를 지킨다.
            <div className="taskforce-composer-actions">
              {shown.supersede ? (
                <button type="button" className="taskforce-tray-action taskforce-supersede-active" aria-label={shown.supersede.ariaLabel} onClick={cancelSupersede}>
                  <TrayFace key={shown.supersede.label} quiet={quiet} mark={<SupersedeGlyph />}>{shown.supersede.label}</TrayFace>
                  <span className="taskforce-supersede-dismiss" aria-hidden="true"><DismissGlyph /></span>
                </button>
              ) : null}
              {shown.unread ? (
                <button type="button" className="taskforce-tray-action taskforce-unread-jump" aria-label={shown.unread.ariaLabel} onClick={onJumpToUnread}>
                  <TrayFace key={shown.unread.label} quiet={quiet} mark={<UnreadGlyph />}>{shown.unread.label}</TrayFace>
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/**
 * 항목 하나의 표식·글·등장 워시. 부모가 내용 시그니처를 key 로 주므로 시그니처가 바뀔 때만 새로 마운트되어 등장 모션이 한 번 돈다 —
 * 같은 내용의 리렌더에서는 다시 돌지 않고, 단추 자체는 그대로라 키보드 초점도 잃지 않는다.
 */
function TrayFace({ quiet, mark, children }: { readonly quiet: boolean; readonly mark: ReactNode; readonly children: ReactNode }) {
  const [entering] = useState(!quiet);
  const motion = entering ? " is-entering" : "";
  return (
    <>
      {entering ? <span className="taskforce-tray-wash" aria-hidden="true" /> : null}
      <span className={`taskforce-tray-mark${motion}`} aria-hidden="true">{mark}</span>
      <span className={`taskforce-tray-text${motion}`}>{children}</span>
    </>
  );
}

const trayGlyph = (d: string) => <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d={d} /></svg>;
function UnreadGlyph() { return trayGlyph("M8 3.5v8.5M4.5 8.5 8 12l3.5-3.5"); }
function DismissGlyph() { return trayGlyph("M5 5l6 6M11 5l-6 6"); }
/** 앞선 요청 대체 — 위 화살표가 아래 줄을 갈아 끼운다(교체). 트레이의 활성 표시와 캡슐 오른쪽 원형 단추가 같은 글리프를 쓴다. */
export function SupersedeGlyph() { return trayGlyph("M3 5.5h8.5M9.5 3l2.5 2.5L9.5 8M13 10.5H4.5M6.5 8 4 10.5 6.5 13"); }
