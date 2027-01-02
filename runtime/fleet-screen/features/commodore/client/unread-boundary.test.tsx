// @vitest-environment jsdom

import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { useUnreadBoundary } from "./unread-boundary.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren(); });

/** The desktop center grows from a dot, so what is on the screen is smaller than the layout until it settles. */
it.each([1, 0.05])("marks the visible reply read while the conversation is drawn at %s of its size", async (scale) => {
  const LOG = { top: 100, height: 600 };
  const rows: Record<string, { readonly top: number; readonly height: number }> = { seen: { top: 300, height: 24 }, below: { top: 720, height: 24 } };
  const drawn = ({ top, height }: { readonly top: number; readonly height: number }) => new DOMRect(0, LOG.top + (top - LOG.top) * scale, 500 * scale, height * scale);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return drawn(rows[this.dataset.entryId ?? ""] ?? LOG);
  });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(LOG.height);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(LOG.height);
  const markRead = vi.fn();
  const replies = [{ id: "seen", seq: 2 }, { id: "below", seq: 3 }];
  function Conversation() {
    const rootRef = useRef<HTMLDivElement | null>(null);
    useUnreadBoundary({ rootRef, scrollKey: "feed", loaded: true, replies, readSeq: 1, unread: true, explicitTarget: true, reveal: () => undefined, markRead });
    return <div ref={rootRef}><div className="group-chat-log" style={{ paddingTop: 124, paddingBottom: 8 }}>{replies.map(({ id }) => <p key={id} data-entry-id={id} />)}</div></div>;
  }
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => { root.render(<Conversation />); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
  expect(markRead).toHaveBeenCalledWith(2);
  expect(markRead).not.toHaveBeenCalledWith(3);
  act(() => root.unmount());
});
