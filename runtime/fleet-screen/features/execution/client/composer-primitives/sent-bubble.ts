import { createContext, useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";

/** 발신자가 실제로 접수한 행만 연결한다. 수신·기록 복원·다른 창의 같은 본문은 대상이 아니다. */
type BeginSend = (capsule: HTMLElement | null, animateOnEcho?: boolean) => { clientSendId?: string; finish: (entryId?: string) => void };
const noMotion = { finish: () => {} };
export const SentBubbleContext = createContext<BeginSend>(() => noMotion);

// 실시간 통지가 HTTP 응답을 앞지를 수 있다. 한 요청에 한 번만, 보낸 화면에서만
// 해당 행을 잠시 가린다. 저장·재생·중복 제거에는 서버의 기존 행 ID만 쓴다.
const pendingEchoes = new Map<string, (entryId: string) => void>();
export function noteSentBubbleEcho(clientSendId: string | undefined, entryId: string): void {
  if (!clientSendId) return;
  const accept = pendingEchoes.get(clientSendId);
  pendingEchoes.delete(clientSendId);
  accept?.(entryId);
}

interface SendSurface {
  readonly scope: string | null;
  readonly logRef: RefObject<HTMLElement | null>;
  readonly findBubble: (log: HTMLElement, entryId: string) => HTMLElement | null;
  readonly onStart?: (log: HTMLElement) => void;
  readonly onScroll?: (log: HTMLElement) => void;
  readonly onFinish: (log: HTMLElement, arrived: boolean) => void;
}

interface Departure {
  readonly capsule: HTMLElement;
  readonly box: DOMRect;
  readonly background: string;
  readonly radius: number;
  readonly inset: number;
  readonly entryId: string;
}

const duration = 470;
// 임계 감쇠의 단위 계단 응답. 두 끝을 정확히 맞추고 입력창·말풍선·목록에 같은 시계를 쓴다.
function response(t: number): number {
  const u = 9 * t;
  return (1 - (1 + u) * Math.exp(-u)) / (1 - 10 * Math.exp(-9));
}

interface TargetStyleSnapshot {
  readonly background: string;
  readonly inset: number;
  readonly corners: readonly number[];
  readonly arrivalOpacity: number;
  readonly font: string;
  readonly color: string;
  readonly lineHeight: string;
}

function readTargetStyle(view: Window, target: HTMLElement): TargetStyleSnapshot {
  const style = view.getComputedStyle(target);
  return {
    background: style.backgroundColor,
    inset: parseFloat(style.paddingLeft) || 0,
    corners: [
      parseFloat(style.borderTopLeftRadius) || 0,
      parseFloat(style.borderTopRightRadius) || 0,
      parseFloat(style.borderBottomRightRadius) || 0,
      parseFloat(style.borderBottomLeftRadius) || 0,
    ],
    arrivalOpacity: Number(style.opacity),
    font: style.font,
    color: style.color,
    lineHeight: style.lineHeight,
  };
}

function animateSend(log: HTMLElement, target: HTMLElement, origin: Departure, surface: RefObject<SendSurface>, finish: (arrived: boolean) => void): () => void {
  const { capsule, box } = origin;
  const view = log.ownerDocument.defaultView!;
  const startTop = log.scrollTop;
  let targetStyle = readTargetStyle(view, target);
  const naturalHeight = capsule.getBoundingClientRect().height;
  const previousMin = capsule.style.minHeight;
  let previousOpacity = target.style.opacity;
  const previousAnchor = log.style.overflowAnchor;
  log.style.overflowAnchor = "none";

  // 목록의 실제 행은 배치·접근성의 기준으로 남긴다. 사본은 대화 안에서만 그리고
  // 글자와 그림을 비등방 확대하지 않도록 외곽과 들여쓰기만 보간한다.
  const layer = log.ownerDocument.createElement("div");
  layer.dataset.sentBubble = "";
  layer.inert = true;
  layer.setAttribute("aria-hidden", "true");
  layer.style.cssText = "position:absolute;inset:0;pointer-events:none;overflow:clip;z-index:4;contain:strict";
  function copyFace() {
    const copy = target.cloneNode(true) as HTMLElement;
    copy.removeAttribute("id");
    copy.removeAttribute("data-entry-id");
    copy.removeAttribute("data-agent-queue-id");
    copy.querySelectorAll("[id]").forEach((child) => child.removeAttribute("id"));
    Object.assign(copy.style, {
      position: "absolute", top: "0", left: "0", margin: "0", boxSizing: "border-box", maxWidth: "none", maxHeight: "none",
      overflow: "hidden", pointerEvents: "none", transition: "none", contain: "layout style paint", willChange: "transform",
      font: targetStyle.font, color: targetStyle.color, lineHeight: targetStyle.lineHeight,
    });
    layer.replaceChildren(copy);
    target.style.opacity = "0";
    return copy;
  }
  let face = copyFace();
  let host = log.parentElement!;
  while (host.parentElement && !host.contains(capsule)) host = host.parentElement;
  host.append(layer);
  const createdAt = view.performance.now();
  let frame = 0;
  let start: number | null = null;
  let missingStart: number | null = null;
  let lastWidth = "";
  let lastHeight = "";
  let lastPadLeft = "";
  let lastRadius = "";
  let lastMinHeight = Number.NaN;
  let minHeightReleased = false;

  function draw(time: number | null) {
    if (!log.isConnected || !capsule.isConnected || !log.clientHeight || log.closest("[inert]")) {
      finish(false);
      return;
    }
    // 대기 줄이 확정 말풍선으로 바뀌어도 같은 접수 건의 남은 시간만 잇는다.
    if (!target.isConnected) {
      const next = surface.current.findBubble(log, origin.entryId);
      if (!next) {
        const withinWall = view.performance.now() - createdAt < duration;
        let withinClock = withinWall;
        if (time !== null) {
          if (start !== null) {
            withinClock = time - start < duration;
          } else {
            if (missingStart === null) missingStart = time;
            withinClock = time - missingStart < duration && withinWall;
          }
        }
        if (withinClock) frame = view.requestAnimationFrame(draw);
        else finish(false);
        return;
      }
      missingStart = null;
      target.style.opacity = previousOpacity;
      target = next;
      previousOpacity = next.style.opacity;
      targetStyle = readTargetStyle(view, next);
      face = copyFace();
      lastWidth = "";
      lastHeight = "";
      lastPadLeft = "";
      lastRadius = "";
    }

    // 첫 실제 rAF 프레임 시각을 t=0 기준으로 삼아 초기 페인트 지연으로 출발점이 밀리지 않게 한다.
    if (time !== null && start === null) start = time;
    const elapsed = time === null || start === null ? 0 : time - start;
    const t = Math.max(0, Math.min(1, elapsed / duration));
    const p = response(t);
    const mix = (a: number, b: number) => a + (b - a) * p;

    // Phase 1: 모든 기하 읽기를 쓰기 전에 일괄 수행해 프레임 내 강제 동기 레이아웃을 막는다.
    const end = target.getBoundingClientRect();
    const base = layer.getBoundingClientRect();
    const liveCapsule = capsule.getBoundingClientRect();
    const scrollHeight = log.scrollHeight;
    const clientHeight = log.clientHeight;
    const scrollTop = log.scrollTop;

    // IME 열림·닫힘·visualViewport 리사이즈가 비행 전·도중에 일어나도 출발점을 캡슐의 현재 바닥에 고정해 추적한다.
    const departLeft = liveCapsule.width > 0 ? liveCapsule.left : box.left;
    const departTop = liveCapsule.height > 0 ? liveCapsule.bottom - box.height : box.top;
    const excess = Math.max(0, liveCapsule.height - naturalHeight);
    const bottom = Math.max(0, scrollHeight - clientHeight - excess);
    const left = mix(departLeft, end.left) - base.left;
    const top = mix(departTop, end.top - (bottom - scrollTop)) - base.top;
    const nextWidth = `${mix(box.width, end.width).toFixed(2)}px`;
    const nextHeight = `${mix(box.height, end.height).toFixed(2)}px`;
    const nextPadLeft = `${mix(origin.inset, targetStyle.inset).toFixed(2)}px`;
    const nextRadius = targetStyle.corners.map((r) => `${mix(origin.radius, r).toFixed(2)}px`).join(" ");
    const backing = Math.min(1, (1 - t) * 3);
    const fill = `color-mix(in srgb, ${origin.background}, ${targetStyle.background} ${(p * 100).toFixed(2)}%)`;
    // 비행 중 IME가 닫혀 뷰포트가 커지면 bottom이 startTop보다 작아지므로 상한을 클램프해
    // 브라우저 스크롤 클램핑과 충돌하며 매 프레임 onScroll이 재발화하는 현상을 막는다.
    const nextScrollTop = mix(Math.min(startTop, bottom), bottom);

    // Phase 2: 모든 DOM 쓰기를 일괄 수행하고, 동일 값 쓰기·꼬리 구간 minHeight RO 연쇄를 억제한다.
    face.style.transform = `translate3d(${left.toFixed(2)}px,${top.toFixed(2)}px,0)`;
    if (nextWidth !== lastWidth) { face.style.width = nextWidth; lastWidth = nextWidth; }
    if (nextHeight !== lastHeight) { face.style.height = nextHeight; lastHeight = nextHeight; }
    if (nextPadLeft !== lastPadLeft) { face.style.paddingLeft = nextPadLeft; lastPadLeft = nextPadLeft; }
    if (nextRadius !== lastRadius) { face.style.borderRadius = nextRadius; lastRadius = nextRadius; }
    // 대기 중인 반투명 말풍선도 이동 중에는 뒤의 대화와 글자가 겹치지 않게 한다.
    // 도착점에 거의 붙은 뒤에만 바탕을 걷고 실제 행의 투명도를 돌려준다.
    face.style.backgroundImage = `linear-gradient(${fill}, ${fill})`;
    face.style.backgroundColor = `color-mix(in srgb, var(--surface-panel) ${(backing * 100).toFixed(2)}%, transparent)`;
    face.style.opacity = String(targetStyle.arrivalOpacity + (1 - targetStyle.arrivalOpacity) * backing);
    if (box.height > naturalHeight && !minHeightReleased) {
      if (p >= 0.995) {
        capsule.style.minHeight = previousMin;
        minHeightReleased = true;
      } else {
        const nextMin = Math.round(mix(box.height, naturalHeight) * 2) / 2;
        if (Number.isNaN(lastMinHeight) || Math.abs(nextMin - lastMinHeight) >= 0.5) {
          capsule.style.minHeight = `${nextMin}px`;
          lastMinHeight = nextMin;
        }
      }
    }
    if (Math.abs(nextScrollTop - scrollTop) >= 0.5) {
      log.scrollTop = nextScrollTop;
      surface.current.onScroll?.(log);
    }
    if (t === 1) finish(true);
    else frame = view.requestAnimationFrame(draw);
  }
  // 첫 프레임 전에도 확정 행이 보였다가 사라지지 않게 출발 위치부터 그린다.
  draw(null);
  return () => {
    view.cancelAnimationFrame(frame);
    layer.remove();
    target.style.opacity = previousOpacity;
    capsule.style.minHeight = previousMin;
    log.style.overflowAnchor = previousAnchor;
  };
}

/** 화면 하나가 발신 수명 하나를 소유한다. 요청 중 개입과 화면 이탈도 늦은 접수보다 우선한다. */
export function useSentBubble(surface: SendSurface) {
  const { logRef, scope } = surface;
  const current = useRef(surface);
  const active = useRef(false);
  const request = useRef<{ clientSendId?: string } | null>(null);
  const forget = useCallback(() => {
    if (request.current?.clientSendId) pendingEchoes.delete(request.current.clientSendId);
    request.current = null;
  }, []);
  const phase = useRef<{ waiting: boolean; restore: () => void } | null>(null);
  const [departure, setDeparture] = useState<(Departure & { ready: boolean }) | null>(null);
  const finish = useCallback((arrived: boolean) => {
    if (!arrived) forget();
    if (!active.current) return;
    active.current = false;
    phase.current?.restore();
    phase.current = null;
    setDeparture(null);
    const log = logRef.current;
    if (!log) return;
    if (arrived) log.scrollTop = log.scrollHeight;
    current.current.onFinish(log, arrived);
  }, [forget, logRef]);
  const cancel = useCallback(() => finish(false), [finish]);
  const begin = useCallback<BeginSend>((capsule, animateOnEcho = false) => {
    const log = logRef.current;
    if (!capsule || !log?.clientHeight || !capsule.isConnected) return noMotion;
    forget();
    // 연속 전송(burst) 시 직전 비행의 minHeight·레이어를 먼저 정착시켜 새 출발 좌표(box)가 오염되지 않게 한다.
    if (phase.current) {
      const wasInFlight = !phase.current.waiting;
      phase.current.restore();
      phase.current = null;
      active.current = false;
      setDeparture(null);
      if (wasInFlight) log.scrollTop = log.scrollHeight;
    }
    const ticket = { clientSendId: globalThis.crypto?.randomUUID?.() };
    request.current = ticket;
    const box = capsule.getBoundingClientRect();
    const field = capsule.querySelector<HTMLElement>("textarea, [contenteditable=true]");
    const inset = field ? field.getBoundingClientRect().left - box.left : 0;
    const style = getComputedStyle(capsule);
    const radius = parseFloat(style.borderTopLeftRadius);
    const background = style.backgroundColor;
    let echoed: string | undefined;
    const claim = (entryId: string | undefined, ready: boolean) => {
      if (request.current !== ticket) return;
      if (ready) forget();
      if (!entryId || log !== logRef.current || !log.clientHeight || !capsule.isConnected || log.closest("[inert]") || (echoed && entryId !== echoed)) {
        if (echoed) cancel();
        return;
      }
      if (!echoed) {
        // 구형 서버가 상관키 없이 먼저 보여 준 행은 입력창으로 되돌리지 않는다.
        if (ready) {
          const row = current.current.findBubble(log, entryId)?.getBoundingClientRect();
          if (row?.height && row.bottom > log.getBoundingClientRect().top && row.top < box.top) return;
        }
        phase.current?.restore();
        // 초안이 비워져도 행이 올 때까지 출발 높이를 지킨다.
        const previousMin = capsule.style.minHeight;
        capsule.style.minHeight = `${box.height}px`;
        phase.current = { waiting: true, restore: () => { capsule.style.minHeight = previousMin; } };
        active.current = true;
        current.current.onStart?.(log);
      }
      if (!ready) echoed = entryId;
      setDeparture({ entryId, capsule, box, inset, radius, background, ready });
    };
    if (ticket.clientSendId) pendingEchoes.set(ticket.clientSendId, (id) => claim(id, animateOnEcho));
    return { ...ticket, finish: (id) => claim(id, true) };
  }, [cancel, forget, logRef]);

  useLayoutEffect(() => {
    const log = logRef.current;
    const key = (event: KeyboardEvent) => {
      if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) cancel();
    };
    log?.addEventListener("wheel", cancel, { passive: true });
    log?.addEventListener("touchstart", cancel, { passive: true });
    log?.addEventListener("pointerdown", cancel);
    log?.addEventListener("keydown", key);
    return () => {
      log?.removeEventListener("wheel", cancel);
      log?.removeEventListener("touchstart", cancel);
      log?.removeEventListener("pointerdown", cancel);
      log?.removeEventListener("keydown", key);
      forget();
      active.current = false;
      phase.current?.restore();
      phase.current = null;
      setDeparture(null);
    };
  }, [cancel, forget, logRef, scope]);
  useLayoutEffect(() => {
    current.current = surface;
    const log = logRef.current;
    if (!log || !departure || !phase.current?.waiting) return;
    if (!departure.capsule.isConnected || !log.clientHeight || log.closest("[inert]")) { cancel(); return; }
    const target = surface.findBubble(log, departure.entryId);
    if (!target) return;
    if (!departure.ready) {
      const opacity = target.style.opacity;
      target.style.opacity = "0";
      return () => { target.style.opacity = opacity; };
    }
    phase.current.restore();
    phase.current = { waiting: false, restore: animateSend(log, target, departure, current, finish) };
  });
  // 접수와 실제 행의 커밋 순서는 정해져 있지 않다. 이미 사라진 행을 나중에 재생하지 않는다.
  useLayoutEffect(() => {
    if (!departure) return;
    const timer = setTimeout(() => { if (phase.current?.waiting) cancel(); }, 3000);
    return () => clearTimeout(timer);
  }, [departure, cancel]);
  return { begin, active, cancel, targetId: departure?.entryId ?? null };
}
