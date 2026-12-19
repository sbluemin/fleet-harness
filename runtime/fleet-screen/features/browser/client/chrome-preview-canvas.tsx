import { useEffect, useRef, useState } from "react";
import { CHROME_PREVIEW_PATH } from "@fleet-console/protocol/features/browser/shared/chat-preview";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";

export function ChromePreviewCanvas({ server, tabId, maximized, onEnd, waiting }: {
  readonly server: ServerStore;
  readonly tabId: string;
  readonly maximized: boolean;
  readonly onEnd: (tabId: string) => void;
  readonly waiting: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [hasFrame, setHasFrame] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number | undefined;
    const interval = maximized ? 200 : 500;
    const mode = maximized ? "expanded" : "compact";
    const target = canvas.current!;
    let width = target.clientWidth;
    let height = target.clientHeight;
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(([entry]) => {
      if (entry) ({ width, height } = entry.contentRect);
    });
    observer?.observe(target);
    // 리사이즈 중에도 폴링을 다시 시작하지 않고 다음 요청에서 최신 크기와 배율을 읽는다.
    const pixels = (size: number) => Math.min(maximized ? 16384 : 640,
      size > 0 ? Math.ceil(size * Math.min(window.devicePixelRatio || 1, 2)) : 480);

    const poll = async () => {
      const started = performance.now();
      try {
        const query = new URLSearchParams({ tabId, mode, w: String(pixels(width)), h: String(pixels(height)) });
        const response = await server.request(`${CHROME_PREVIEW_PATH}?${query}`, { cache: "no-store", signal });
        if (signal.aborted) return;
        if (response.status === 200 && response.headers.get("content-type") === "image/jpeg") {
          const blob = await response.blob();
          if (signal.aborted) return;
          const frame = await createImageBitmap(blob);
          try {
            if (signal.aborted || canvas.current !== target) return;
            if (target.width !== frame.width) target.width = frame.width;
            if (target.height !== frame.height) target.height = frame.height;
            target.getContext("2d")!.drawImage(frame, 0, 0);
            setHasFrame(true);
          } finally {
            frame.close();
          }
        } else if (response.status !== 204) {
          onEnd(tabId);
          return;
        }
      } catch {
        if (!signal.aborted) onEnd(tabId);
        return;
      }
      // 디코딩까지 마친 뒤에만 다음 요청을 예약한다. 밀린 프레임은 따라잡지 않는다.
      timer = window.setTimeout(poll, Math.max(0, Math.ceil(interval - (performance.now() - started))));
    };
    void poll();
    return () => {
      observer?.disconnect();
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [server, tabId, maximized, onEnd]);

  return (
    <>
      <canvas ref={canvas} className="browser-tab-preview-canvas" />
      {!hasFrame ? <span className="browser-tab-preview-placeholder" role="status">{waiting}</span> : null}
    </>
  );
}
