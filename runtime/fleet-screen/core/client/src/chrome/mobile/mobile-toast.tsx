import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createListenerSet } from "../../integration/listener-set.js";
import { isMobileReducedMotion, MOBILE_MOTION_MS } from "./mobile-motion.js";
import "./mobile-overlay-motion.css";

/**
 * 모바일 토스트(S-33). 문구 하나와 선택적 글자 버튼 하나, 6초 뒤 사라진다. 앱 루트의 토스트 호스트(보관 되돌리기 등
 * 상태가 있는 것)와 같은 문법을 입는다 — 이 스토어는 「이름을 바꿨습니다」 같은 한 줄 알림만 든다.
 */
export interface MobileToast {
  readonly id: number;
  readonly text: string;
  readonly action?: { readonly label: string; readonly run: () => void };
}

const SHOW_MS = 6000;
const { emit, subscribe } = createListenerSet();
let current: MobileToast | null = null;
let clearedImmediately = false;
let nextId = 1;

export function showMobileToast(text: string, action?: MobileToast["action"]): void {
  clearedImmediately = false;
  current = { id: nextId++, text, ...(action ? { action } : {}) };
  emit();
}

function dismiss(id: number): void {
  if (current?.id !== id) return;
  clearedImmediately = false;
  current = null;
  emit();
}

/** 멈춤 오버레이 진입·서버 전환 시 떠 있던 모바일 토스트와 보관 제목 캐시를 즉시 걷는다. */
export function clearMobileToast(): void {
  archivedTitles.clear();
  if (current === null) return;
  clearedImmediately = true;
  current = null;
  emit();
}

export function MobileToastHost() {
  const toast = useSyncExternalStore(subscribe, () => current);
  const [shown, setShown] = useState<MobileToast | null>(toast);
  const [leaving, setLeaving] = useState(false);
  const leaveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => dismiss(toast.id), SHOW_MS);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (leaveTimerRef.current !== null) {
      window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
    if (toast !== null) {
      setShown(toast);
      setLeaving(false);
      return;
    }
    if (shown === null) return;
    if (clearedImmediately) {
      setShown(null);
      setLeaving(false);
      return;
    }
    setLeaving(true);
    const delay = isMobileReducedMotion() ? MOBILE_MOTION_MS.reducedFade : MOBILE_MOTION_MS.toastOut;
    leaveTimerRef.current = window.setTimeout(() => {
      leaveTimerRef.current = null;
      setShown(null);
      setLeaving(false);
    }, delay);
    return () => {
      if (leaveTimerRef.current !== null) {
        window.clearTimeout(leaveTimerRef.current);
        leaveTimerRef.current = null;
      }
    };
  }, [toast, shown]);

  if (!shown) return null;
  return (
    <div className="mobile-toast-host">
      <div key={shown.id} className={`app-toast app-toast--info${leaving ? " is-leaving" : ""}`} data-motion="toast" role="status" aria-live="polite">
        <div className="app-toast-body"><p className="app-toast-title">{shown.text}</p></div>
        {shown.action ? <button type="button" className="app-toast-action" onClick={() => { const action = shown.action; dismiss(shown.id); action?.run(); }}>{shown.action.label}</button> : null}
      </div>
    </div>
  );
}

/**
 * 상태가 앱 루트에 있는 토스트(보관·삭제 되돌리기)의 모바일 모양 — 문구 하나와 오른쪽 글자 버튼 여럿(S-33: 「되돌리기」·「보관함」).
 * 열림·닫힘은 호출한 쪽이 정한다(되돌리기 창이 끝나면 닫힌다).
 */
export function MobileActionToast({ open, text, actions }: { readonly open: boolean; readonly text: string; readonly actions: readonly { readonly label: string; readonly run: () => void }[] }) {
  const [rendered, setRendered] = useState<{ readonly text: string; readonly actions: readonly { readonly label: string; readonly run: () => void }[] } | null>(
    open ? { text, actions } : null,
  );
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setRendered({ text, actions });
    setLeaving(false);
  }, [open, text, actions]);

  useEffect(() => {
    if (open) return;
    setLeaving(true);
    const delay = isMobileReducedMotion() ? MOBILE_MOTION_MS.reducedFade : MOBILE_MOTION_MS.toastOut;
    const timer = window.setTimeout(() => {
      setRendered(null);
      setLeaving(false);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [open]);

  if (!rendered) return null;
  return (
    <div className="mobile-toast-host">
      <div className={`app-toast app-toast--undo${leaving ? " is-leaving" : ""}`} data-motion="toast" role="status" aria-live="polite">
        <div className="app-toast-body"><p className="app-toast-title">{rendered.text}</p></div>
        {rendered.actions.map((action) => <button key={action.label} type="button" className="app-toast-action" onClick={action.run}>{action.label}</button>)}
      </div>
    </div>
  );
}

// 보관한 Objective의 제목 — 보관 뒤에는 목록에서 사라지므로 토스트가 부를 수 있게 보관하는 순간 적어 둔다.
const archivedTitles = new Map<string, string>();
export function rememberArchivedTitle(objectiveId: string, title: string): void {
  archivedTitles.set(objectiveId, title);
  if (archivedTitles.size > 20) archivedTitles.delete(archivedTitles.keys().next().value as string);
}
export function recallArchivedTitle(objectiveId: string): string | undefined {
  return archivedTitles.get(objectiveId);
}
