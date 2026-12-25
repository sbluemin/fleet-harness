import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { ChevronGlyph } from "@fleet-console/ui/react";
import "./floating-share-card.css";

export type ShareStackLanguage = "en" | "ko";

export type ShareCardStatusTone = "neutral" | "active" | "warn" | "danger";

/**
 * 공용 공유화면 스택 캡슐·라이트박스가 소비하는 확장 상태 인터페이스.
 * 브라우저·컴퓨터 유스 등 각 기능이 꼭 필요한 상태만 채워 넣고, 스택 호스트가 일관된 한 줄 캡슐로 그린다.
 */
export interface ShareCardStatus {
  readonly label: string;
  readonly title?: string | undefined;
  readonly tone?: ShareCardStatusTone | undefined;
  readonly pulse?: boolean | undefined;
  readonly onClick?: (() => void) | undefined;
  readonly ariaLabel?: string | undefined;
  readonly className?: string | undefined;
  readonly labelClassName?: string | undefined;
  readonly dataAttributes?: Readonly<Record<string, string | number | undefined>> | undefined;
}

export interface ShareCardAction {
  readonly key: string;
  readonly label: string;
  readonly title?: string | undefined;
  readonly icon: ReactNode;
  readonly text?: string | undefined;
  readonly pressed?: boolean | undefined;
  readonly className?: string | undefined;
  readonly dataAttributes?: Readonly<Record<string, string | number | undefined>> | undefined;
  readonly onClick: () => void;
}

export interface FloatingShareCardProps {
  /** 스택 내에서 카드를 식별하는 안정 ID. 생략 시 React useId()를 사용한다. */
  readonly cardId?: string | undefined;
  readonly cardRef?: ((node: HTMLElement | null) => void) | undefined;
  readonly className?: string | undefined;
  readonly stageClassName?: string | undefined;
  readonly maximizeClassName?: string | undefined;
  readonly dataAttributes?: Readonly<Record<string, string | number | undefined>> | undefined;
  readonly ariaLabel: string;
  readonly actor?: ReactNode | undefined;
  /** 한 줄 캡슐 앞부분 요약 라벨 (예: "브라우저", "컴퓨터 유스", "내 조치 필요"). */
  readonly caption?: string | null | undefined;
  /** 한 줄 캡슐 뒷부분 상세 라벨 (예: "페이지 확인 중", 창 제목). */
  readonly captionDetail?: string | null | undefined;
  readonly title?: string | null | undefined;
  readonly titleTooltip?: string | null | undefined;
  readonly actions?: readonly ShareCardAction[] | undefined;
  readonly trailingControl?: ReactNode | undefined;
  readonly showMaximize?: boolean | undefined;
  readonly maximizeLabel: string;
  readonly restoreLabel: string;
  readonly onMaximizeChange?: ((maximized: boolean) => void) | undefined;
  readonly hasMedia?: boolean | undefined;
  readonly status?: ShareCardStatus | null | undefined;
  /** true로 전환될 때 뒤쪽 카드라도 자동으로 앞장(depth=0)으로 승격하고 경고 림을 표시한다. */
  readonly urgent?: boolean | undefined;
  /** true이면 호버·포커스 없이도 앞장 캡슐을 계속 드러낸다(예: 다른 탭에서 돌아오기 동작). */
  readonly keepCaptionVisible?: boolean | undefined;
  readonly stageOverlay?: ReactNode | undefined;
  readonly language?: ShareStackLanguage | undefined;
  readonly children: ReactNode;
}

export interface ShareStackHostProps {
  readonly language?: ShareStackLanguage | undefined;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}

interface RegisteredShareCard {
  readonly id: string;
  readonly ariaLabel: string;
  readonly actor: ReactNode;
  readonly caption: string | null;
  readonly captionDetail: string | null;
  readonly title: string | null;
  readonly titleTooltip: string | null;
  readonly actions: readonly ShareCardAction[] | undefined;
  readonly trailingControl: ReactNode;
  readonly showMaximize: boolean;
  readonly maximizeLabel: string;
  readonly restoreLabel: string;
  readonly maximizeClassName: string | undefined;
  readonly onMaximizeChange: ((maximized: boolean) => void) | undefined;
  readonly hasMedia: boolean;
  readonly status: ShareCardStatus | null;
  readonly urgent: boolean;
  readonly keepCaptionVisible: boolean;
}

interface ReleaseOffset {
  readonly x: number;
  readonly y: number;
  readonly rot: number;
}

interface DragSession {
  readonly id: number;
  readonly followerId: string | null;
  readonly startX: number;
  readonly startY: number;
  lastX: number;
  lastY: number;
  lastT: number;
  vx: number;
  vy: number;
  dx: number;
  dy: number;
  rot: number;
}

interface ShareStackActionsContextValue {
  readonly registerCard: (card: RegisteredShareCard) => void;
  readonly unregisterCard: (id: string) => void;
  readonly registerCardNode: (id: string, node: HTMLElement | null) => void;
  readonly promoteCard: (id: string) => void;
  readonly cycleNext: (releaseOffset?: ReleaseOffset | null) => void;
  readonly openMaximize: (id: string) => void;
  readonly startDrag: (cardId: string, event: ReactPointerEvent<HTMLElement>) => void;
  readonly moveDrag: (cardId: string, event: ReactPointerEvent<HTMLElement>) => void;
  readonly endDrag: (cardId: string, event: ReactPointerEvent<HTMLElement>) => void;
}

interface ShareStackStateContextValue {
  readonly order: readonly string[];
  readonly maximizedCardId: string | null;
  /** 확대 보기에서 넘겨 볼 수 있는 카드(등록 순서). 확대 중이 아니면 비어 있다. */
  readonly lightboxIds: readonly string[];
}

const ShareStackActionsContext = createContext<ShareStackActionsContextValue | null>(null);
const ShareStackStateContext = createContext<ShareStackStateContextValue | null>(null);

const NO_LIGHTBOX_IDS: readonly string[] = [];

const THRESHOLD_DIST = 64;
const FLICK_VELOCITY = 0.5;
const FLICK_MIN_DIST = 28;

const STACK_COPY = {
  en: {
    stackAria: (count: number, frontLabel: string) => `Shared screen stack (${count}, front: ${frontLabel})`,
    cycleNext: "Switch to next shared screen (→)",
    dragPull: "Drag further to switch",
    dragArmed: "Release to switch",
    lightboxAria: "Expanded shared screen",
    closeLightbox: "Close (Esc)",
    lightboxPrev: "Previous shared screen",
    lightboxNext: "Next shared screen",
    lightboxPosition: (index: number, count: number) => `${index} of ${count}`,
  },
  ko: {
    stackAria: (count: number, frontLabel: string) => `공유화면 스택 (${count}장, 현재 앞장: ${frontLabel})`,
    cycleNext: "다음 공유화면으로 전환 (→)",
    dragPull: "조금 더 끌어 넘기기",
    dragArmed: "놓으면 다음 화면으로 전환",
    lightboxAria: "공유화면 확대 보기",
    closeLightbox: "닫기 (Esc)",
    lightboxPrev: "이전 공유화면",
    lightboxNext: "다음 공유화면",
    lightboxPosition: (index: number, count: number) => `${count}개 중 ${index}번째`,
  },
} as const;

function damp(value: number, limit: number): number {
  const sign = value < 0 ? -1 : 1;
  const abs = Math.abs(value);
  if (abs <= limit) return value;
  return sign * (limit + (abs - limit) * 0.32);
}

function canMaximize(card: RegisteredShareCard | undefined): boolean {
  return card !== undefined && card.showMaximize && card.hasMedia;
}

/** 상대 순서를 지킨 채 `id`를 앞장으로 돌린다. */
function rotateToFront(order: readonly string[], id: string): readonly string[] {
  const idx = order.indexOf(id);
  return idx <= 0 ? order : [...order.slice(idx), ...order.slice(0, idx)];
}

function MaximizeGlyph() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 2.5H2.5V6m7.5-3.5h3.5V6M2.5 10v3.5H6m7.5-3.5v3.5H10" />
    </svg>
  );
}

function resolveDotToneClass(status: ShareCardStatus | null, urgent: boolean): string {
  const tone = status?.tone ?? (urgent ? "warn" : "active");
  if (tone === "danger") return "is-danger";
  if (tone === "warn") return "is-warn";
  if (tone === "neutral") return "is-neutral";
  return "";
}

/** 현재 트리가 상위 `ShareStackHost` 안에 마운트되었는지 반환한다. */
export function useHasShareStack(): boolean {
  return useContext(ShareStackActionsContext) !== null;
}

/**
 * 컴퓨터 유스·브라우저 유스 공유화면을 우측 상단 하나의 프레임레스 스택으로 통합하는 호스트.
 *
 * - 평소 앞장(`depth=0`) 1장과 뒤쪽 가장자리(`depth=1, 2`)만 절제되게 노출하고 뒤쪽에만 페더 백드롭 블러를 깐다.
 * - 호버·포커스 시 공유화면을 1px도 가리지 않는 스택 아래쪽 한 줄 캡슐에 상태·제어·순환·확대를 표시한다.
 * - 확대 보기에서 넘길 수 있는 공유가 둘 이상이면 파일 오버레이와 같은 이전/다음 버튼·←/→ 키·위치 표시를 붙인다.
 * - 각 feature 카드는 호스트의 덱(`.fc-share-stack-deck`) 내부에 직접 마운트되므로 순서 전환·확대 복귀 시 라이브 `<video>`/`<canvas>`/`<img>`가 끊기지 않는다.
 */
export function ShareStackHost({
  language = "en",
  className,
  children,
}: ShareStackHostProps) {
  const copy = STACK_COPY[language] ?? STACK_COPY.en;
  const [order, setOrder] = useState<readonly string[]>([]);
  const [registeredIds, setRegisteredIds] = useState<readonly string[]>([]);
  const [, setMetaVersion] = useState(0);
  const [hovered, setHovered] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [maximizedCardId, setMaximizedCardId] = useState<string | null>(null);
  /** 열린 확대 보기 안에서 다른 공유로 넘어온 상태 — 열기 모션과 넘기기 모션을 구분한다. */
  const [paged, setPaged] = useState(false);

  const cardsRef = useRef<Map<string, RegisteredShareCard>>(new Map());
  const prevUrgentRef = useRef<Map<string, boolean>>(new Map());
  const cardNodesRef = useRef<Map<string, HTMLElement>>(new Map());
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const dragCueRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const dragSessionRef = useRef<{ readonly cardId: string; readonly session: DragSession } | null>(null);
  const orderRef = useRef<readonly string[]>(order);
  orderRef.current = order;
  const maximizedRef = useRef<string | null>(maximizedCardId);
  maximizedRef.current = maximizedCardId;
  const sendingBackTimersRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    const timers = sendingBackTimersRef.current;
    return () => {
      for (const timer of timers.values()) window.clearTimeout(timer);
      timers.clear();
    };
  }, []);

  const clearActiveDrag = useCallback((pointerId?: number) => {
    const active = dragSessionRef.current;
    if (!active) return null;
    dragSessionRef.current = null;
    setDragging(false);
    const frontEl = cardNodesRef.current.get(active.cardId);
    const followerEl = active.session.followerId ? cardNodesRef.current.get(active.session.followerId) : null;
    frontEl?.classList.remove("is-dragging");
    if (frontEl) {
      frontEl.style.transform = "";
    }
    followerEl?.classList.remove("is-drag-follower");
    if (followerEl) {
      followerEl.style.transform = "";
      followerEl.style.filter = "";
    }
    if (dragCueRef.current) {
      dragCueRef.current.classList.remove("is-visible", "is-armed");
    }
    try {
      frontEl?.releasePointerCapture?.(pointerId ?? active.session.id);
    } catch {
      // ignore
    }
    return active;
  }, []);

  const registerCard = useCallback((card: RegisteredShareCard) => {
    const existed = cardsRef.current.has(card.id);
    const prevUrgent = prevUrgentRef.current.get(card.id) ?? false;
    cardsRef.current.set(card.id, card);
    prevUrgentRef.current.set(card.id, card.urgent);

    const shouldPromoteUrgent = card.urgent && (!existed || !prevUrgent);
    if (shouldPromoteUrgent && dragSessionRef.current && dragSessionRef.current.cardId !== card.id) {
      clearActiveDrag();
    }
    if (!existed) {
      setRegisteredIds((prev) => (prev.includes(card.id) ? prev : [...prev, card.id]));
      setOrder((prev) => {
        if (prev.includes(card.id)) return prev;
        return shouldPromoteUrgent ? [card.id, ...prev] : [...prev, card.id];
      });
    } else if (shouldPromoteUrgent) {
      setOrder((prev) => {
        if (prev[0] === card.id || !prev.includes(card.id)) return prev;
        return [card.id, ...prev.filter((item) => item !== card.id)];
      });
    }
    setMetaVersion((v) => v + 1);
  }, [clearActiveDrag]);

  const unregisterCard = useCallback((id: string) => {
    if (
      dragSessionRef.current
      && (dragSessionRef.current.cardId === id || dragSessionRef.current.session.followerId === id)
    ) {
      clearActiveDrag();
    }
    // 확대해 보던 공유가 끝나면 다음(없으면 이전) 공유로 이어 보고, 남은 공유가 없을 때만 닫는다.
    let successor: string | null = null;
    if (maximizedRef.current === id) {
      const ids = [...cardsRef.current.keys()];
      const idx = ids.indexOf(id);
      successor = [...ids.slice(idx + 1), ...ids.slice(0, idx).reverse()]
        .find((item) => canMaximize(cardsRef.current.get(item))) ?? null;
      maximizedRef.current = successor;
      setMaximizedCardId(successor);
      setPaged(successor !== null);
    }
    const existed = cardsRef.current.delete(id);
    prevUrgentRef.current.delete(id);
    cardNodesRef.current.delete(id);
    const timer = sendingBackTimersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      sendingBackTimersRef.current.delete(id);
    }
    if (!existed) return;
    setRegisteredIds((prev) => prev.filter((item) => item !== id));
    setOrder((prev) => {
      const next = prev.filter((item) => item !== id);
      if (next.length === 0) setHovered(false);
      return successor ? rotateToFront(next, successor) : next;
    });
    setMetaVersion((v) => v + 1);
  }, [clearActiveDrag]);

  const registerCardNode = useCallback((id: string, node: HTMLElement | null) => {
    if (node) cardNodesRef.current.set(id, node);
    else cardNodesRef.current.delete(id);
  }, []);

  const openMaximize = useCallback((id: string) => {
    if (!canMaximize(cardsRef.current.get(id))) return;
    if (maximizedRef.current === id) return;
    clearActiveDrag();
    setPaged(maximizedRef.current !== null);
    setMaximizedCardId(id);
    // 닫았을 때 마지막으로 보던 화면이 앞장으로 돌아오게 한다.
    setOrder((prev) => rotateToFront(prev, id));
  }, [clearActiveDrag]);

  const closeMaximize = useCallback(() => {
    setMaximizedCardId(null);
  }, []);

  // 열기·넘기기·닫기·확대 중 종료가 모두 이 한 곳에서 카드에 확대 여부를 알린다.
  useEffect(() => {
    if (!maximizedCardId) return undefined;
    cardsRef.current.get(maximizedCardId)?.onMaximizeChange?.(true);
    return () => cardsRef.current.get(maximizedCardId)?.onMaximizeChange?.(false);
  }, [maximizedCardId]);

  const lightboxOpen = maximizedCardId !== null;
  useEffect(() => {
    if (!lightboxOpen) return undefined;
    closeBtnRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeMaximize();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [lightboxOpen, closeMaximize]);

  const animateSendBack = useCallback((cardId: string, releaseOffset: ReleaseOffset) => {
    const sentEl = cardNodesRef.current.get(cardId);
    if (!sentEl) return;
    const existingTimer = sendingBackTimersRef.current.get(cardId);
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
    }
    sentEl.classList.add("is-sending-back");
    sentEl.style.transition = "none";
    sentEl.style.transform = `translate3d(${releaseOffset.x}px, ${releaseOffset.y}px, 0) rotate(${releaseOffset.rot}deg) scale(0.95)`;
    sentEl.style.opacity = "0.94";
    void sentEl.offsetWidth;
    requestAnimationFrame(() => {
      sentEl.style.transition = "";
      sentEl.style.transform = "";
      sentEl.style.opacity = "";
      const timer = window.setTimeout(() => {
        sentEl.classList.remove("is-sending-back");
        sendingBackTimersRef.current.delete(cardId);
      }, 430);
      sendingBackTimersRef.current.set(cardId, timer);
    });
  }, []);

  const cycleNext = useCallback((releaseOffset?: ReleaseOffset | null) => {
    const current = orderRef.current;
    if (current.length <= 1) return;
    const [first, ...rest] = current;
    if (!first) return;
    setOrder([...rest, first]);
    if (releaseOffset) {
      animateSendBack(first, releaseOffset);
    }
  }, [animateSendBack]);

  const cyclePrev = useCallback(() => {
    const current = orderRef.current;
    if (current.length <= 1) return;
    const last = current[current.length - 1]!;
    setOrder([last, ...current.slice(0, -1)]);
  }, []);

  const promoteCard = useCallback((id: string) => {
    const current = orderRef.current;
    const idx = current.indexOf(id);
    if (idx <= 0) return;
    if (dragSessionRef.current && dragSessionRef.current.cardId !== id) {
      clearActiveDrag();
    }
    setOrder([id, ...current.filter((item) => item !== id)]);
  }, [clearActiveDrag]);

  const startDrag = useCallback((cardId: string, event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || maximizedRef.current !== null) return;
    if (orderRef.current[0] !== cardId) return;
    if (event.target instanceof Element && event.target.closest("button, a, input, textarea, select")) return;
    const frontEl = cardNodesRef.current.get(cardId);
    if (!frontEl) return;

    event.preventDefault();
    event.stopPropagation();
    try {
      frontEl.setPointerCapture?.(event.pointerId);
    } catch {
      // jsdom 등 pointer capture 미지원 환경 무시
    }
    const backId = orderRef.current[1] ?? null;
    dragSessionRef.current = {
      cardId,
      session: {
        id: event.pointerId,
        followerId: backId,
        startX: event.clientX,
        startY: event.clientY,
        lastX: event.clientX,
        lastY: event.clientY,
        lastT: performance.now(),
        vx: 0,
        vy: 0,
        dx: 0,
        dy: 0,
        rot: 0,
      },
    };
    setDragging(true);
    frontEl.classList.add("is-dragging");
    const backEl = backId ? cardNodesRef.current.get(backId) : null;
    backEl?.classList.add("is-drag-follower");
  }, []);

  const moveDrag = useCallback((cardId: string, event: ReactPointerEvent<HTMLElement>) => {
    const active = dragSessionRef.current;
    if (!active || active.cardId !== cardId || active.session.id !== event.pointerId) return;
    const frontEl = cardNodesRef.current.get(cardId);
    if (!frontEl) return;

    const session = active.session;
    const now = performance.now();
    const dt = Math.max(1, now - session.lastT);
    const rawDx = event.clientX - session.startX;
    const rawDy = event.clientY - session.startY;
    session.vx = (event.clientX - session.lastX) / dt;
    session.vy = (event.clientY - session.lastY) / dt;
    session.lastX = event.clientX;
    session.lastY = event.clientY;
    session.lastT = now;

    const rawDist = Math.hypot(rawDx, rawDy);
    const dx = damp(rawDx, 130);
    const dy = damp(rawDy, 110);
    const rot = Math.max(-7.5, Math.min(7.5, dx * 0.036));
    session.dx = dx;
    session.dy = dy;
    session.rot = rot;

    const canCycle = orderRef.current.length > 1;
    const progress = Math.min(1, rawDist / THRESHOLD_DIST);
    const scale = canCycle ? 1 - progress * 0.03 : 1 - progress * 0.015;
    frontEl.style.transform = `translate3d(${dx}px, ${dy}px, 0) rotate(${rot}deg) scale(${scale})`;

    const backEl = session.followerId ? cardNodesRef.current.get(session.followerId) : null;
    if (backEl && canCycle) {
      const bx = -11 * (1 - progress * 0.9);
      const by = 11 * (1 - progress * 0.9);
      const bScale = 0.955 + progress * 0.043;
      const isLight = typeof document !== "undefined" && document.documentElement.getAttribute("data-theme") === "light";
      const bright = isLight ? 0.95 + progress * 0.05 : 0.84 + progress * 0.16;
      backEl.style.transform = `translate3d(${bx}px, ${by}px, 0) scale(${bScale})`;
      backEl.style.filter = `brightness(${bright})`;
    }

    const dragCue = dragCueRef.current;
    if (dragCue) {
      if (canCycle && rawDist > 14) {
        dragCue.classList.add("is-visible");
        if (rawDist >= THRESHOLD_DIST) {
          dragCue.textContent = copy.dragArmed;
          dragCue.classList.add("is-armed");
        } else {
          dragCue.textContent = copy.dragPull;
          dragCue.classList.remove("is-armed");
        }
      } else {
        dragCue.classList.remove("is-visible", "is-armed");
      }
    }
  }, [copy.dragArmed, copy.dragPull]);

  const endDrag = useCallback((cardId: string, event: ReactPointerEvent<HTMLElement>) => {
    const active = dragSessionRef.current;
    if (!active || active.cardId !== cardId || active.session.id !== event.pointerId) return;
    const ended = active.session;
    clearActiveDrag(event.pointerId);

    const anchor = anchorRef.current;
    if (anchor) {
      const rect = anchor.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const inside = event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom;
        setHovered(inside);
      }
    }

    const dist = Math.hypot(ended.dx, ended.dy);
    const speed = Math.hypot(ended.vx, ended.vy);
    const shouldCycle = orderRef.current[0] === cardId
      && orderRef.current.length > 1
      && (dist >= THRESHOLD_DIST || (dist >= FLICK_MIN_DIST && speed >= FLICK_VELOCITY));

    if (shouldCycle) {
      cycleNext({ x: ended.dx, y: ended.dy, rot: ended.rot });
    }
  }, [clearActiveDrag, cycleNext]);

  const handleAnchorKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (maximizedRef.current !== null) return;
    const isInnerControl = event.target instanceof Element && event.target !== event.currentTarget && Boolean(event.target.closest("button, a, input"));
    if (event.key === "ArrowRight" || event.key === "ArrowDown" || (event.key === " " && !isInnerControl)) {
      event.preventDefault();
      cycleNext();
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      cyclePrev();
    } else if (event.key === "Enter" && !isInnerControl) {
      const frontId = orderRef.current[0];
      if (frontId) {
        event.preventDefault();
        openMaximize(frontId);
      }
    }
  }, [cycleNext, cyclePrev, openMaximize]);

  const actionsValue = useMemo<ShareStackActionsContextValue>(() => ({
    registerCard,
    unregisterCard,
    registerCardNode,
    promoteCard,
    cycleNext,
    openMaximize,
    startDrag,
    moveDrag,
    endDrag,
  }), [
    registerCard,
    unregisterCard,
    registerCardNode,
    promoteCard,
    cycleNext,
    openMaximize,
    startDrag,
    moveDrag,
    endDrag,
  ]);

  // 카드의 영상 유무는 등록 메타(ref)에서 바뀌므로 매 렌더 계산하고, 내용이 같으면 이전 배열을 재사용한다.
  const lightboxIdsRef = useRef<readonly string[]>(NO_LIGHTBOX_IDS);
  const nextLightboxIds = maximizedCardId
    ? registeredIds.filter((id) => id === maximizedCardId || canMaximize(cardsRef.current.get(id)))
    : NO_LIGHTBOX_IDS;
  if (nextLightboxIds.join("\0") !== lightboxIdsRef.current.join("\0")) lightboxIdsRef.current = nextLightboxIds;
  const lightboxIds = lightboxIdsRef.current;
  const lightboxIndex = maximizedCardId ? lightboxIds.indexOf(maximizedCardId) : -1;
  const canPage = lightboxIds.length > 1 && lightboxIndex >= 0;

  const stepLightbox = (delta: -1 | 1) => {
    const target = canPage ? lightboxIds[lightboxIndex + delta] : undefined;
    if (target) openMaximize(target);
  };

  const handleOverlayKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!canPage || event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"]')) return;
    event.preventDefault();
    event.stopPropagation();
    stepLightbox(event.key === "ArrowLeft" ? -1 : 1);
  };

  // 양 끝에서 비활성화되거나 공유 종료로 사라진 버튼에 있던 포커스를 확대 보기 안에 붙잡아 ←/→ 키가 이어지게 한다.
  useLayoutEffect(() => {
    const overlay = overlayRef.current;
    if (!lightboxOpen || !overlay) return;
    const active = overlay.ownerDocument.activeElement;
    if (!active || active === overlay.ownerDocument.body || (overlay.contains(active) && active.matches(":disabled"))) {
      overlay.focus({ preventScroll: true });
    }
  }, [lightboxOpen, maximizedCardId, lightboxIndex, lightboxIds]);

  const stateValue = useMemo<ShareStackStateContextValue>(() => ({
    order,
    maximizedCardId,
    lightboxIds,
  }), [order, maximizedCardId, lightboxIds]);

  const total = order.length;
  const frontId = order[0] ?? null;
  const frontCard = frontId ? (cardsRef.current.get(frontId) ?? null) : null;
  const maximizedCard = maximizedCardId ? (cardsRef.current.get(maximizedCardId) ?? null) : null;

  const frontPosition = frontId ? Math.max(1, registeredIds.indexOf(frontId) + 1) : 1;
  const frontToneClass = frontCard?.status?.tone === "danger"
    ? "is-danger"
    : frontCard?.status?.tone === "warn" || frontCard?.urgent
      ? "is-warn"
      : "";
  const frontDotClass = frontCard ? resolveDotToneClass(frontCard.status, frontCard.urgent) : "";
  const frontPrimaryLabel = frontCard?.actor ?? frontCard?.caption ?? frontCard?.title ?? frontCard?.ariaLabel ?? "";
  const frontDetailText = frontCard?.status?.label ?? frontCard?.captionDetail ?? (frontCard?.actor ? frontCard.title : null);
  const frontStatusDataAttrs = frontCard?.status?.dataAttributes ?? {};

  const renderCaptionMainContent = () => {
    if (!frontCard) return null;
    const statusClass = frontCard.status?.className ?? "";
    const statusLabelClass = frontCard.status?.labelClassName ?? "";
    const detailNode = frontDetailText ? (
      <>
        {frontPrimaryLabel ? <span className="fc-share-stack-caption-sep" aria-hidden="true">·</span> : null}
        <span className={["fc-share-stack-caption-detail", statusLabelClass].filter(Boolean).join(" ")}>
          {frontDetailText}
        </span>
      </>
    ) : null;

    const inner = (
      <>
        <span className={["fc-share-stack-caption-dot", frontDotClass].filter(Boolean).join(" ")} aria-hidden="true" />
        <span className="fc-share-stack-caption-text">
          {frontPrimaryLabel}
          {detailNode}
        </span>
      </>
    );

    if (frontCard.status?.onClick) {
      return (
        <button
          type="button"
          className={["fc-share-stack-caption-main", statusClass].filter(Boolean).join(" ")}
          data-status-tone={frontCard.status.tone ?? "neutral"}
          title={frontCard.status.title ?? frontCard.status.label}
          aria-label={frontCard.status.ariaLabel ?? frontCard.status.label}
          {...frontStatusDataAttrs}
          onClick={(event) => {
            event.stopPropagation();
            frontCard.status?.onClick?.();
          }}
        >
          {inner}
        </button>
      );
    }

    return (
      <span
        className={["fc-share-stack-caption-main", statusClass].filter(Boolean).join(" ")}
        data-status-tone={frontCard.status?.tone}
        title={frontCard.status?.title ?? frontCard.titleTooltip ?? frontCard.title ?? undefined}
        {...frontStatusDataAttrs}
      >
        {inner}
      </span>
    );
  };

  return (
    <ShareStackActionsContext.Provider value={actionsValue}>
      <ShareStackStateContext.Provider value={stateValue}>
        <div
          ref={overlayRef}
          className={[
            "fc-share-stack-overlay",
            total === 0 ? "is-empty" : "",
            maximizedCard ? "has-maximized" : "",
            maximizedCard && canPage ? "is-pageable" : "",
            maximizedCard && paged ? "is-paged" : "",
            className ?? "",
          ].filter(Boolean).join(" ")}
          data-share-stack-count={total}
          {...(maximizedCard ? {
            role: "dialog",
            "aria-modal": true,
            "aria-label": copy.lightboxAria,
            tabIndex: -1,
            onKeyDown: handleOverlayKeyDown,
          } : {})}
        >
          {total > 0 && maximizedCard ? (
            <>
              <div
                className="fc-share-stack-lightbox-backdrop"
                data-share-stack-lightbox-backdrop="true"
                onClick={closeMaximize}
              />
              <div className="fc-share-stack-lightbox-bar">
                <div className="fc-share-stack-lightbox-title">
                  <span
                    className={[
                      "fc-share-stack-caption-dot",
                      resolveDotToneClass(maximizedCard.status, maximizedCard.urgent),
                    ].filter(Boolean).join(" ")}
                    aria-hidden="true"
                  />
                  <span className="fc-share-stack-lightbox-title-text">
                    {maximizedCard.actor ?? maximizedCard.caption ?? maximizedCard.ariaLabel}
                    {maximizedCard.title ? (
                      <>
                        <span className="fc-share-stack-caption-sep" aria-hidden="true"> · </span>
                        <span className="fc-share-stack-caption-detail">{maximizedCard.title}</span>
                      </>
                    ) : null}
                  </span>
                </div>
                <div className="fc-share-stack-lightbox-controls">
                  {maximizedCard.trailingControl}
                  {maximizedCard.actions?.map((action) => (
                    <button
                      key={action.key}
                      type="button"
                      className={["fc-share-stack-icon-btn", action.text ? "has-label" : "", action.className ?? ""].filter(Boolean).join(" ")}
                      aria-label={action.label}
                      title={action.title ?? action.label}
                      aria-pressed={action.pressed}
                      {...(action.dataAttributes ?? {})}
                      onClick={(event) => {
                        event.stopPropagation();
                        action.onClick();
                      }}
                    >
                      {action.icon}
                      {action.text ? <span className="fc-share-stack-action-label">{action.text}</span> : null}
                    </button>
                  ))}
                  <button
                    ref={closeBtnRef}
                    type="button"
                    className="fc-share-stack-lightbox-close"
                    aria-label={maximizedCard.restoreLabel}
                    onClick={closeMaximize}
                  >
                    {copy.closeLightbox}
                  </button>
                </div>
              </div>
              {canPage ? (
                <>
                  <button
                    type="button"
                    className="fc-share-stack-lightbox-step is-prev"
                    aria-label={copy.lightboxPrev}
                    title={`${copy.lightboxPrev} (←)`}
                    disabled={lightboxIndex === 0}
                    onClick={() => stepLightbox(-1)}
                  >
                    <ChevronGlyph direction="left" />
                  </button>
                  <button
                    type="button"
                    className="fc-share-stack-lightbox-step is-next"
                    aria-label={copy.lightboxNext}
                    title={`${copy.lightboxNext} (→)`}
                    disabled={lightboxIndex === lightboxIds.length - 1}
                    onClick={() => stepLightbox(1)}
                  >
                    <ChevronGlyph direction="right" />
                  </button>
                  <span className="fc-share-stack-lightbox-position" role="status">
                    {copy.lightboxPosition(lightboxIndex + 1, lightboxIds.length)}
                  </span>
                </>
              ) : null}
            </>
          ) : null}

          <div className="fc-share-stack-footprint" aria-hidden="true" />

          <div
            ref={anchorRef}
            className={[
              "fc-share-stack-anchor",
              hovered ? "is-hovered" : "",
              dragging ? "is-dragging" : "",
              frontCard?.keepCaptionVisible ? "has-visible-caption" : "",
            ].filter(Boolean).join(" ")}
            data-count={total}
            data-count-many={total >= 3 ? "true" : undefined}
            tabIndex={total > 0 ? 0 : undefined}
            role={total > 0 ? "region" : undefined}
            aria-label={total > 0 ? copy.stackAria(total, frontCard?.ariaLabel ?? "") : undefined}
            aria-hidden={total === 0 ? true : undefined}
            onPointerEnter={total > 0 ? () => setHovered(true) : undefined}
            onPointerLeave={total > 0 ? () => setHovered(false) : undefined}
            onKeyDown={total > 0 ? handleAnchorKeyDown : undefined}
          >
            {total > 0 ? <div className="fc-share-stack-aura" aria-hidden="true" /> : null}
            <div className="fc-share-stack-deck">{children}</div>

            {total > 0 && frontCard && !maximizedCard ? (
              <div className="fc-share-stack-caption-zone">
                <div className={["fc-share-stack-caption", frontToneClass].filter(Boolean).join(" ")}>
                  {renderCaptionMainContent()}
                  <span className="fc-share-stack-caption-actions">
                    {total > 1 ? (
                      <button
                        type="button"
                        className="fc-share-stack-count-btn"
                        title={copy.cycleNext}
                        aria-label={copy.cycleNext}
                        onClick={(event) => {
                          event.stopPropagation();
                          cycleNext();
                        }}
                      >
                        {frontPosition}/{total}
                      </button>
                    ) : null}
                    {frontCard.trailingControl}
                    {frontCard.actions?.map((action) => (
                      <button
                        key={action.key}
                        type="button"
                        className={["fc-share-stack-icon-btn", action.text ? "has-label" : "", action.className ?? ""].filter(Boolean).join(" ")}
                        aria-label={action.label}
                        title={action.title ?? action.label}
                        aria-pressed={action.pressed}
                        {...(action.dataAttributes ?? {})}
                        onClick={(event) => {
                          event.stopPropagation();
                          action.onClick();
                        }}
                      >
                        {action.icon}
                        {action.text ? <span className="fc-share-stack-action-label">{action.text}</span> : null}
                      </button>
                    ))}
                    {frontCard.showMaximize && frontCard.hasMedia ? (
                      <button
                        type="button"
                        className={["fc-share-stack-icon-btn", frontCard.maximizeClassName ?? ""].filter(Boolean).join(" ")}
                        aria-label={frontCard.maximizeLabel}
                        title={frontCard.maximizeLabel}
                        aria-pressed={false}
                        onClick={(event) => {
                          event.stopPropagation();
                          openMaximize(frontCard.id);
                        }}
                      >
                        <MaximizeGlyph />
                      </button>
                    ) : null}
                  </span>
                </div>
              </div>
            ) : null}

            {total > 0 ? (
              <div ref={dragCueRef} className="fc-share-stack-drag-cue" aria-hidden="true">
                {copy.dragPull}
              </div>
            ) : null}
          </div>
        </div>
      </ShareStackStateContext.Provider>
    </ShareStackActionsContext.Provider>
  );
}

function FloatingShareCardInner({
  cardId,
  cardRef,
  className,
  stageClassName,
  maximizeClassName,
  dataAttributes,
  ariaLabel,
  actor = null,
  caption = null,
  captionDetail = null,
  title = null,
  titleTooltip = null,
  actions,
  trailingControl = null,
  showMaximize = true,
  maximizeLabel,
  restoreLabel,
  onMaximizeChange,
  hasMedia = true,
  status = null,
  urgent = false,
  keepCaptionVisible = false,
  stageOverlay,
  children,
}: FloatingShareCardProps) {
  const stackActions = useContext(ShareStackActionsContext)!;
  const stackState = useContext(ShareStackStateContext)!;
  const generatedId = useId();
  const id = cardId ?? generatedId;

  const setCombinedRef = useCallback((node: HTMLElement | null) => {
    stackActions.registerCardNode(id, node);
    cardRef?.(node);
  }, [stackActions, id, cardRef]);

  useLayoutEffect(() => {
    stackActions.registerCard({
      id,
      ariaLabel,
      actor,
      caption,
      captionDetail,
      title,
      titleTooltip,
      actions,
      trailingControl,
      showMaximize,
      maximizeLabel,
      restoreLabel,
      maximizeClassName,
      onMaximizeChange,
      hasMedia,
      status,
      urgent,
      keepCaptionVisible,
    });
  }, [
    stackActions,
    id,
    ariaLabel,
    actor,
    caption,
    captionDetail,
    title,
    titleTooltip,
    actions,
    trailingControl,
    showMaximize,
    maximizeLabel,
    restoreLabel,
    maximizeClassName,
    onMaximizeChange,
    hasMedia,
    status,
    urgent,
    keepCaptionVisible,
  ]);

  useLayoutEffect(() => () => {
    stackActions.unregisterCard(id);
  }, [stackActions, id]);

  const depthIndex = stackState.order.indexOf(id);
  const depthAttr = depthIndex < 0 ? "hidden" : depthIndex <= 2 ? String(depthIndex) : "hidden";
  const isFront = depthIndex === 0;
  const isMaximized = stackState.maximizedCardId === id;
  // 확대 중 넘겨 볼 수 있는 이웃은 같은 확대 자리의 앞뒤에서 대기한다. 언마운트·크기 변경 없이 자리만 미끄러져 전환된다.
  const lightboxPosition = stackState.lightboxIds.indexOf(id);
  const lightboxSide = isMaximized || lightboxPosition < 0
    ? undefined
    : lightboxPosition < stackState.lightboxIds.indexOf(stackState.maximizedCardId ?? "") ? "before" : "after";

  const toneClass = status?.tone === "danger"
    ? "is-danger"
    : status?.tone === "warn" || urgent
      ? "is-handoff"
      : "";

  const cardClasses = [
    "fc-share-stack-card",
    className ?? "",
    toneClass,
    isMaximized ? "is-maximized" : "",
    !hasMedia ? "is-non-media" : "",
  ].filter(Boolean).join(" ");

  return (
    <article
      ref={setCombinedRef}
      className={cardClasses}
      data-card-id={id}
      data-depth={depthAttr}
      data-lightbox-side={lightboxSide}
      inert={stackState.maximizedCardId !== null && !isMaximized}
      aria-label={ariaLabel}
      {...(dataAttributes ?? {})}
      onPointerDown={isFront && !isMaximized ? (event) => stackActions.startDrag(id, event) : undefined}
      onPointerMove={!isMaximized ? (event) => stackActions.moveDrag(id, event) : undefined}
      onPointerUp={!isMaximized ? (event) => stackActions.endDrag(id, event) : undefined}
      onPointerCancel={!isMaximized ? (event) => stackActions.endDrag(id, event) : undefined}
      onClick={(event) => {
        event.stopPropagation();
        if (!isFront && !isMaximized) {
          stackActions.promoteCard(id);
        }
      }}
      onDoubleClick={(event) => {
        if (!isFront || isMaximized || !showMaximize || !hasMedia) return;
        event.stopPropagation();
        stackActions.openMaximize(id);
      }}
    >
      {hasMedia ? (
        <div className={["fc-share-stack-stage", stageClassName ?? ""].filter(Boolean).join(" ")}>
          {children}
          {stageOverlay}
        </div>
      ) : (
        <div className="fc-share-stack-body">
          {children}
          {stageOverlay}
        </div>
      )}
    </article>
  );
}

/**
 * 사령관 채팅·더 월드에서 플릿 브라우저 미리보기와 컴퓨터 유스 화면공유가 공유하는
 * 통합 스택 카드 컴포넌트(SSOT).
 *
 * - 상위 `ShareStackHost`가 있으면 그 통합 스택에 등록·포털한다.
 * - 단독 마운트(예: 단위 테스트)에서는 자체 `ShareStackHost` 폴백으로 안전하게 동작한다.
 */
export function FloatingShareCard(props: FloatingShareCardProps) {
  const hasHost = useHasShareStack();
  if (hasHost) {
    return <FloatingShareCardInner {...props} />;
  }
  return (
    <ShareStackHost language={props.language}>
      <FloatingShareCardInner {...props} />
    </ShareStackHost>
  );
}
