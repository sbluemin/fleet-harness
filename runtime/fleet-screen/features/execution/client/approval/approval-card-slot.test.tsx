// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { bindTestStorage } from "../../../../core/client/src/runtime/fake-slots.js";
import { ApprovalCard } from "./panel.js";
import type { ApprovalItem } from "./store.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let mountNode: HTMLDivElement | null = null;
let unbindStorage: (() => void) | null = null;

afterEach(() => {
  act(() => root?.unmount());
  mountNode?.remove();
  unbindStorage?.();
  root = null;
  mountNode = null;
  unbindStorage = null;
});

const NOW = 1_800_000_000_000;
const item: ApprovalItem = {
  id: "approval-1",
  type: "computer.use",
  payload: { objectiveId: "objective-1" },
  createdAt: NOW - 1_000,
  expiresAt: NOW + 120_000,
};

function render(node: React.ReactNode): HTMLDivElement {
  if (!mountNode) {
    unbindStorage = bindTestStorage().unbind;
    mountNode = document.createElement("div");
    document.body.append(mountNode);
    root = createRoot(mountNode);
  }
  act(() => root!.render(node));
  return mountNode;
}

function actionButtons(host: HTMLElement): HTMLButtonElement[] {
  return [...host.querySelectorAll<HTMLButtonElement>(".approval-card .approval-action-btns > button")];
}

describe("ApprovalCard action slot", () => {
  it("places an injected action before the decision buttons and adds nothing when empty", () => {
    const host = render(<ApprovalCard item={item} now={NOW} />);
    const plain = actionButtons(host);
    expect(plain).toHaveLength(2);
    const plainLabels = plain.map((button) => button.textContent);

    render(<ApprovalCard item={item} now={NOW} actions={<button type="button" className="approval-btn">Move</button>} />);
    expect(actionButtons(host).map((button) => button.textContent)).toEqual(["Move", ...plainLabels]);
  });
});
