import { createContext, useContext, useLayoutEffect, useMemo, useState, type RefObject } from "react";
import { useChromeHeightProperty } from "@fleet-console/ui/react";

/** 대화 셸이 명시적으로 내주는 독 높이의 수신 면. 폰·주차된 본문은 이 포트를 받지 않는다. */
export const ConversationDockHost = createContext<HTMLElement | null>(null);

/** 독의 진행 줄·입력 캡슐이 자라면 같은 셸의 오버레이도 그 위에서 끝난다. */
export function useConversationDockHeight(dock: RefObject<HTMLElement | null>): void {
  const host = useContext(ConversationDockHost);
  const target = useMemo(() => ({ current: host }), [host]);
  useChromeHeightProperty(dock, target, "--conversation-dock-height", (element) => {
    if (element.getClientRects().length === 0) return 0;
    return (host?.getBoundingClientRect().bottom ?? element.getBoundingClientRect().bottom) - element.getBoundingClientRect().top;
  });
}

/** 대화 스테이지(`.conversation-stage`)의 현재 폭·좌측 오프셋(CSS px). 사이드바 동반 축소·작업대 등으로 바뀌면 즉시 반영된다. */
export function useConversationStageGeometry(): { readonly width: number; readonly left: number } {
  const host = useContext(ConversationDockHost);
  const [geometry, setGeometry] = useState<{ readonly width: number; readonly left: number }>(() => ({
    width: Math.round(host?.clientWidth ?? 0),
    left: Math.round(host?.offsetLeft ?? 0),
  }));
  useLayoutEffect(() => {
    if (!host) {
      setGeometry((current) => (current.width === 0 && current.left === 0 ? current : { width: 0, left: 0 }));
      return;
    }
    const measure = () => {
      const width = Math.round(host.clientWidth);
      const left = Math.round(host.offsetLeft);
      setGeometry((current) => (current.width === width && current.left === left ? current : { width, left }));
    };
    const onResize = () => {
      if (typeof document !== "undefined" && document.documentElement.dataset.browserPanelMotion === "true") {
        return;
      }
      measure();
    };
    measure();
    host.addEventListener("fleet:browser-panel-settled", measure);
    if (typeof ResizeObserver === "undefined") {
      return () => host.removeEventListener("fleet:browser-panel-settled", measure);
    }
    const observer = new ResizeObserver(onResize);
    observer.observe(host);
    return () => {
      host.removeEventListener("fleet:browser-panel-settled", measure);
      observer.disconnect();
    };
  }, [host]);
  return geometry;
}

/** 대화 스테이지(`.conversation-stage`)의 현재 폭(CSS px). 사이드 작업대·사이드바 등으로 좁아지면 즉시 반영된다. */
export function useConversationStageWidth(): number {
  return useConversationStageGeometry().width;
}

/** React 바깥(명령 팔레트·온보딩 등)에서 현재 대화 스테이지 폭(CSS px)을 읽는다. 마운트 전이면 `0`. */
export function getConversationStageWidth(): number {
  if (typeof document === "undefined") return 0;
  return Math.round(document.querySelector<HTMLElement>(".conversation-stage")?.clientWidth ?? 0);
}

/** React 바깥에서 현재 대화 스테이지 좌측 오프셋(CSS px)을 읽는다. 마운트 전이면 `0`. */
export function getConversationStageLeft(): number {
  if (typeof document === "undefined") return 0;
  return Math.round(document.querySelector<HTMLElement>(".conversation-stage")?.offsetLeft ?? 0);
}
