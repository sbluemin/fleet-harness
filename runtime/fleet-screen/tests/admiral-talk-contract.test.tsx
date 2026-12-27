// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("CompanionChatHop calm hidden-window handoff", () => {
  it("waits for visibility and target paint before sending onDrawn, and omits onDrawn if still hidden at timeout", async () => {
    const { CompanionChatHop } = await import("../core/client/src/app/companion-chat-hop.js");
    vi.useFakeTimers();
    const rafQueue: Array<FrameRequestCallback> = [];
    const origRaf = window.requestAnimationFrame;
    const origCaf = window.cancelAnimationFrame;
    window.requestAnimationFrame = ((cb: FrameRequestCallback) => { rafQueue.push(cb); return rafQueue.length; }) as typeof window.requestAnimationFrame;
    window.cancelAnimationFrame = (() => undefined) as typeof window.cancelAnimationFrame;
    let hidden = true;
    const origHidden = Object.getOwnPropertyDescriptor(document, "hidden");
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
    const origReduce = document.documentElement.dataset.reduceMotion;
    document.documentElement.dataset.reduceMotion = "on";
    const flushRafs = (rounds: number) => {
      for (let i = 0; i < rounds; i += 1) {
        const batch = rafQueue.splice(0);
        for (const cb of batch) cb(performance.now());
      }
    };
    const shell = document.body.appendChild(document.createElement("div"));
    const header = shell.appendChild(document.createElement("div"));
    header.setAttribute("data-testid", "admiral-header-avatar");
    header.setAttribute("data-star-frames", "1");
    header.getBoundingClientRect = () => ({ left: 200, top: 20, width: 80, height: 80, right: 280, bottom: 100, x: 200, y: 20, toJSON: () => ({}) });
    const host = document.body.appendChild(document.createElement("div"));
    const root: Root = createRoot(host);
    const shellRef = { current: shell };
    const onDrawn = vi.fn();
    const onLanded = vi.fn();
    try {
      // 1. 숨긴 채 calm(lightMotion) 열기: 보이기 전에는 onDrawn/onLanded를 보내지 않는다.
      await act(async () => {
        root.render(
          <CompanionChatHop
            shellRef={shellRef}
            request={{ phase: "open", seq: 1, anchor: { x: 400, y: 400, actorSize: 48 } }}
            admiralFace={{ state: "idle", size: 80 }}
            onDrawn={onDrawn}
            onLanded={onLanded}
          />,
        );
      });
      expect(onDrawn).not.toHaveBeenCalled();
      expect(onLanded).not.toHaveBeenCalled();

      // 창이 보이고 도착 아바타가 첫 장을 그린 뒤 한 프레임이 지나면 onDrawn과 onLanded를 함께 보낸다.
      hidden = false;
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
        flushRafs(5);
      });
      expect(onDrawn).toHaveBeenCalledTimes(1);
      expect(onLanded).toHaveBeenCalledTimes(1);

      // 2. 끝내 숨어 있으면 시간 초과 시 onDrawn 없이 onLanded로 끝내 바탕화면 제독을 유지한다.
      onDrawn.mockClear();
      onLanded.mockClear();
      hidden = true;
      await act(async () => {
        root.render(
          <CompanionChatHop
            shellRef={shellRef}
            request={{ phase: "open", seq: 2, anchor: { x: 400, y: 400, actorSize: 48 } }}
            admiralFace={{ state: "idle", size: 80 }}
            onDrawn={onDrawn}
            onLanded={onLanded}
          />,
        );
      });
      await act(async () => { vi.advanceTimersByTime(1000); });
      expect(onDrawn).not.toHaveBeenCalled();
      expect(onLanded).toHaveBeenCalledTimes(1);

      // 3. 3D 불가(jsdom 폴백) + 모션 활성: prewarmAdmiral3D가 안전히 무시되고 폴백 아바타가 onDrawn 약속을 기다린 뒤 출발·착지한다.
      const { prewarmAdmiral3D } = await import("../features/admiral/client/admiral-3d-renderer.js");
      expect(() => prewarmAdmiral3D()).not.toThrow();
      delete document.documentElement.dataset.reduceMotion;
      hidden = false;
      onDrawn.mockClear();
      onLanded.mockClear();
      let resolveLowered: (() => void) | null = null;
      onDrawn.mockImplementation(() => new Promise<void>((resolve) => { resolveLowered = resolve; }));
      await act(async () => {
        root.render(
          <CompanionChatHop
            shellRef={shellRef}
            request={{ phase: "open", seq: 3, anchor: { x: 400, y: 400, actorSize: 48 } }}
            admiralFace={{ state: "idle", size: 80 }}
            onDrawn={onDrawn}
            onLanded={onLanded}
          />,
        );
      });
      await act(async () => {
        vi.advanceTimersByTime(32);
        flushRafs(6);
      });
      expect(onDrawn).toHaveBeenCalledTimes(1);
      expect(onLanded).not.toHaveBeenCalled();
      await act(async () => {
        resolveLowered?.();
        await Promise.resolve();
        for (let step = 0; step < 30; step += 1) {
          vi.advanceTimersByTime(32);
          flushRafs(2);
        }
      });
      expect(onLanded).toHaveBeenCalledTimes(1);

      // 4. 앉을 자리가 끝내 없는 창(연결 끊김 등): 대기 중 바탕화면 제독을 내리지 않고, 나중에 자리가 생기면 비로소 출발한다.
      header.remove();
      onDrawn.mockReset();
      onLanded.mockClear();
      await act(async () => {
        root.render(
          <CompanionChatHop
            shellRef={shellRef}
            request={{ phase: "open", seq: 4, anchor: { x: 400, y: 400, actorSize: 48 } }}
            admiralFace={{ state: "idle", size: 80 }}
            onDrawn={onDrawn}
            onLanded={onLanded}
          />,
        );
      });
      await act(async () => {
        for (let step = 0; step < 150; step += 1) {
          vi.advanceTimersByTime(16);
          flushRafs(1);
        }
      });
      expect(onDrawn).not.toHaveBeenCalled();
      expect(onLanded).not.toHaveBeenCalled();

      // 연결이 돌아와 상단 아바타가 나타나면 대기하던 이동이 출발해 착지한다.
      shell.appendChild(header);
      await act(async () => {
        for (let step = 0; step < 40; step += 1) {
          vi.advanceTimersByTime(32);
          flushRafs(2);
        }
      });
      expect(onDrawn).toHaveBeenCalledTimes(1);
      expect(onLanded).toHaveBeenCalledTimes(1);

      // 5. 여닫은 뒤 창이 줄어든 상태에서 다시 열어도 앞 비행의 transform이 남아 화면 밖으로 밀리지 않는다.
      const onGone = vi.fn();
      await act(async () => {
        root.render(
          <CompanionChatHop
            shellRef={shellRef}
            request={{ phase: "idle", seq: 4, anchor: { x: 900, y: 400, actorSize: 48 } }}
            admiralFace={{ state: "idle", size: 80 }}
            onDrawn={onDrawn}
            onLanded={onLanded}
            onGone={onGone}
          />,
        );
      });
      await act(async () => {
        root.render(
          <CompanionChatHop
            shellRef={shellRef}
            request={{ phase: "close", seq: 5, anchor: { x: 900, y: 400, actorSize: 48 } }}
            admiralFace={{ state: "idle", size: 80 }}
            onDrawn={onDrawn}
            onLanded={onLanded}
            onGone={onGone}
          />,
        );
      });
      await act(async () => {
        for (let step = 0; step < 30; step += 1) {
          vi.advanceTimersByTime(32);
          flushRafs(2);
        }
      });
      expect(onGone).toHaveBeenCalledTimes(1);
      await act(async () => {
        root.render(
          <CompanionChatHop
            shellRef={shellRef}
            request={{ phase: "idle", seq: 5, anchor: { x: 900, y: 400, actorSize: 48 } }}
            admiralFace={{ state: "idle", size: 80 }}
            onDrawn={onDrawn}
            onLanded={onLanded}
            onGone={onGone}
          />,
        );
      });
      await act(async () => {
        root.render(
          <CompanionChatHop
            shellRef={shellRef}
            request={{ phase: "open", seq: 6, anchor: { x: 200, y: 400, actorSize: 48 } }}
            admiralFace={{ state: "idle", size: 80 }}
            onDrawn={onDrawn}
            onLanded={onLanded}
            onGone={onGone}
          />,
        );
      });
      const hopActor = host.querySelector<HTMLElement>('[data-testid="companion-chat-hop-actor"]')!;
      expect(Number.parseFloat(hopActor.style.left) + 56).toBeCloseTo(200, 0);
      expect(Number(/translate\(([-\d.]+)px/.exec(hopActor.style.transform)?.[1] ?? 0)).toBeCloseTo(0, 1);
    } finally {
      act(() => root.unmount());
      shell.remove();
      host.remove();
      if (origReduce === undefined) delete document.documentElement.dataset.reduceMotion;
      else document.documentElement.dataset.reduceMotion = origReduce;
      if (origHidden) Object.defineProperty(document, "hidden", origHidden);
      else delete (document as { hidden?: boolean }).hidden;
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCaf;
      vi.useRealTimers();
    }
  });
});
