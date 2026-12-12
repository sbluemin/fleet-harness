import { useCallback, useEffect, useRef, useState, type MouseEvent, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { getFixedOrigin } from "@fleet-console/ui/console-area";
import type { AiGatewayCatalogModel, AiGatewayCatalogProvider } from "../../settings/client/execution-settings.js";

interface PoolDrag {
  readonly group: AiGatewayCatalogProvider;
  readonly model: AiGatewayCatalogModel;
  readonly dropIndex: number | null;
}

/** 스크롤로 가려진 카드 부분은 받을 수 없다. 행 높이가 제각각이라 각 행의 중점을 기준으로 나눈다. */
function insertionIndex(card: HTMLElement | null, host: HTMLElement, x: number, y: number): number | null {
  if (!card) return null;
  for (const element of [host, card]) {
    const rect = element.getBoundingClientRect();
    if (x < rect.left || x >= rect.right || y < rect.top || y >= rect.bottom) return null;
  }
  const rows = card.querySelectorAll<HTMLElement>("[data-pool-id]");
  for (let i = 0; i < rows.length; i++) {
    const rect = rows[i]!.getBoundingClientRect();
    if (y < rect.top + rect.height / 2) return i;
  }
  return rows.length;
}

/** 마우스·펜의 끌기만 맡는다. 탭과 키보드 입력은 행 단추의 기본 click에 맡긴다. */
export function useModelsPoolDrag(
  poolCardRef: RefObject<HTMLElement | null>,
  onDrop: (group: AiGatewayCatalogProvider, model: AiGatewayCatalogModel, insertIndex: number) => void,
) {
  const [drag, setDrag] = useState<PoolDrag | null>(null);
  const cancel = useRef<(() => void) | null>(null);
  const ghost = useRef<HTMLDivElement | null>(null);
  const moveGhost = useRef<(() => void) | null>(null);
  const suppressedRow = useRef<HTMLElement | null>(null);
  const ghostRef = useCallback((node: HTMLDivElement | null) => {
    ghost.current = node;
    if (node) moveGhost.current?.();
  }, []);
  useEffect(() => () => cancel.current?.(), []);

  function startPointerDrag(event: ReactPointerEvent<HTMLElement>, group: AiGatewayCatalogProvider, model: AiGatewayCatalogModel) {
    const row = event.currentTarget;
    suppressedRow.current = null;
    if (!event.isPrimary || event.button !== 0 || event.pointerType === "touch" || row.classList.contains("is-in")) return;
    const host = row.closest<HTMLElement>(".models-stage-scroll");
    const win = row.ownerDocument.defaultView;
    if (!host || !win) return;
    cancel.current?.();
    const { pointerId, clientX: startX, clientY: startY } = event;
    const controller = new AbortController();
    const { signal } = controller;
    let x = startX;
    let y = startY;
    let active = false;
    let frame = 0;
    let index: number | null | undefined;

    // 포인터 이동은 미리보기만 옮기고, 삽입 위치가 바뀔 때만 목록을 다시 그린다.
    moveGhost.current = () => {
      const node = ghost.current;
      if (!node) return;
      const origin = getFixedOrigin(node);
      node.style.transform = `translate3d(${x + 12 - origin.x}px, ${y + 14 - origin.y}px, 0)`;
    };
    const updateGuide = () => {
      if (!active) return;
      const next = insertionIndex(poolCardRef.current, host, x, y);
      if (index === next) return;
      index = next;
      setDrag({ group, model, dropIndex: index });
    };
    const scrollAtEdge = () => {
      frame = 0;
      const rect = host.getBoundingClientRect();
      const edge = 48;
      const distance = y < rect.top + edge ? y - rect.top - edge : Math.max(0, y - rect.bottom + edge);
      if (!distance) return;
      const before = host.scrollTop;
      host.scrollTop += Math.sign(distance) * Math.ceil(14 * Math.min(1, Math.abs(distance) / edge));
      if (host.scrollTop !== before) frame = win.requestAnimationFrame(scrollAtEdge);
    };
    const finish = () => {
      controller.abort();
      if (frame) win.cancelAnimationFrame(frame);
      if (row.hasPointerCapture(pointerId)) row.releasePointerCapture(pointerId);
      moveGhost.current = null;
      cancel.current = null;
      if (active) setDrag(null);
    };
    cancel.current = finish;
    win.addEventListener("pointermove", (e) => {
      if (e.pointerId !== pointerId) return;
      x = e.clientX;
      y = e.clientY;
      if (!active) {
        if (Math.hypot(x - startX, y - startY) < 5) return;
        active = true;
        suppressedRow.current = row;
        row.setPointerCapture(pointerId);
      }
      moveGhost.current?.();
      updateGuide();
      if (!frame) frame = win.requestAnimationFrame(scrollAtEdge);
    }, { signal });
    win.addEventListener("pointerup", (e) => {
      if (e.pointerId !== pointerId) return;
      const at = active ? insertionIndex(poolCardRef.current, host, e.clientX, e.clientY) : null;
      finish();
      if (at !== null) onDrop(group, model, at);
    }, { signal });
    win.addEventListener("pointercancel", (e) => { if (e.pointerId === pointerId) finish(); }, { signal });
    row.addEventListener("lostpointercapture", (e) => {
      if ("pointerId" in e && e.pointerId === pointerId) finish();
    }, { signal });
    win.addEventListener("scroll", updateGuide, { capture: true, signal });
    win.addEventListener("blur", finish, { signal });
    win.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      finish();
    }, { signal });
  }

  // 취소하거나 놓은 다음의 click이 방금 추가한 행을 다시 빼지 않도록 한다.
  function consumeSuppressedClick(event: MouseEvent<HTMLElement>) {
    if (!event.detail || suppressedRow.current !== event.currentTarget) return false;
    suppressedRow.current = null;
    return true;
  }
  return { drag, ghostRef, startPointerDrag, consumeSuppressedClick };
}
