// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdmiralPlan } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { AdmiralStage } from "../client/stage/admiral-stage.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PLAN: AdmiralPlan = { id: "p1", rev: 1, name: "", aim: "", ships: [], aside: [], moves: [], consults: [], createdAt: 0, updatedAt: 0 };
const cleanups: (() => void)[] = [];
afterEach(() => { while (cleanups.length) cleanups.pop()!(); vi.unstubAllGlobals(); });

function mountStage(skipEntry: boolean) {
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const context = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  cleanups.push(() => { act(() => { root.unmount(); }); host.remove(); context.mockRestore(); });
  act(() => {
    root.render(createElement(AdmiralStage, { plan: PLAN, language: "ko", crewById: new Map(), crewList: [], skipEntry, onLeave: () => undefined } as never));
  });
  return host.querySelector<HTMLElement>('[data-testid="admiral-stage"]')!;
}

/** 기본 동작이 막히면 커서가 있던 자리에 남는다. */
const keepsCursor = (target: Element) => !target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));

describe("입장하는 동안 무대를 누를 때", () => {
  it("바다를 눌러도 커서를 빼앗지 않고, 단추와 그 안의 아이콘은 그대로 둔다", () => {
    const stage = mountStage(false);
    expect(stage.dataset.phase).toBe("entering");
    expect(keepsCursor(stage.querySelector(".admiral-stage-scene")!)).toBe(true);
    expect(keepsCursor(stage.querySelector(".admiral-stage-skip")!)).toBe(true);
    expect(keepsCursor(stage.querySelector("button")!)).toBe(false);
    expect(keepsCursor(stage.querySelector("button svg path")!)).toBe(false);
  });

  it("입장이 끝나면 막지 않는다", () => {
    const stage = mountStage(true);
    expect(stage.dataset.phase).toBe("talk");
    expect(keepsCursor(stage.querySelector(".admiral-stage-scene")!)).toBe(false);
  });
});
