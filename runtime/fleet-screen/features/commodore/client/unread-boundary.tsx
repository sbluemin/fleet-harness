import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { AgentConversationEntry } from "../../execution/shared/chat-renderer.js";
import { getServerScrollMemory } from "../../../core/client/src/runtime/scroll-memory.js";
import { getActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import "./unread-boundary.css";

// 기존 스크롤 앵커와 presence에서 쓰던 키를 유지한다.
export const UNREAD_BOUNDARY_ID = "taskforce-unread-boundary";

export function unreadBoundary(text: string): AgentConversationEntry {
  return {
    kind: "note", id: UNREAD_BOUNDARY_ID, at: null, text,
    render: (
      <div className="taskforce-unread-boundary" role="separator" aria-label={text}>
        <span className="taskforce-unread-boundary-line" aria-hidden="true" />
        <span className="taskforce-unread-boundary-label">{text}</span>
        <span className="taskforce-unread-boundary-line" aria-hidden="true" />
      </div>
    ),
  };
}

interface Reply {
  readonly id: string;
  readonly seq: number;
  readonly streaming?: boolean;
}

/** 경계는 이 창에 들어온 순간에 고정하고, 읽은 위치만 다른 창과 나눈다. */
export function useUnreadBoundary({
  rootRef, scrollKey, loaded, replies, readSeq, unread, explicitTarget, reveal, markRead, waitingForText = false,
}: {
  rootRef: RefObject<HTMLElement | null>;
  scrollKey: string;
  loaded: boolean;
  waitingForText?: boolean;
  replies: readonly Reply[];
  readSeq: number | undefined;
  unread: boolean;
  explicitTarget: boolean;
  reveal: (entryId: string, align: "top", applied: () => void) => void;
  markRead: (seq: number) => void;
}) {
  const server = useOptionalActiveServerStore() ?? getActiveServer();
  const key = `${server?.id ?? ""}\0${scrollKey}`;
  const [entry, setEntry] = useState<{ key: string; after: number | null } | null>(null);
  const first = readSeq === undefined ? undefined : replies.find((row) => row.seq > readSeq);
  const initial = loaded && entry?.key !== key && (!waitingForText || !!first);
  const byId = useMemo(() => new Map(replies.map((row) => [row.id, row])), [replies]);
  const after = initial ? (first ? readSeq : null) : entry?.key === key ? entry.after : null;
  const boundary = loaded && after != null ? replies.find((row) => row.seq > after) : undefined;
  const awaiting = useRef<string | null>(null);

  const measure = useRef<() => void>(() => undefined);
  measure.current = () => {
    if (!loaded || !unread || readSeq === undefined || awaiting.current === key || document.visibilityState === "hidden") return;
    const log = rootRef.current?.querySelector<HTMLElement>(".group-chat-log");
    if (!log || log.closest("[inert]") || log.clientHeight === 0) return;
    // 기록은 헤더와 입력창 뒤까지 흐른다. 고정 영역을 뺀 본문만 읽음으로 잡는다.
    const logRect = log.getBoundingClientRect();
    const style = getComputedStyle(log);
    const top = logRect.top + (parseFloat(style.paddingTop) || 0);
    const bottom = logRect.bottom - (parseFloat(style.paddingBottom) || 0);
    if (bottom <= top) return;
    let viewed = readSeq;
    for (const row of log.querySelectorAll<HTMLElement>("[data-entry-id]")) {
      const reply = byId.get(row.dataset.entryId ?? "");
      if (!reply || reply.streaming || reply.seq <= viewed) continue;
      const rect = (row.querySelector(".group-chat-md") ?? row).getBoundingClientRect();
      const overlap = Math.min(rect.bottom, bottom) - Math.max(rect.top, top);
      if (rect.height > 0 && overlap >= Math.min(24, rect.height * 0.5)) viewed = reply.seq;
    }
    if (viewed > readSeq) markRead(viewed);
  };
  const scheduleMeasureRead = useCallback(() => {
    window.requestAnimationFrame(() => measure.current());
  }, []);

  useEffect(() => {
    if (!loaded) {
      awaiting.current = null;
      if (entry) setEntry(null);
      return;
    }
    if (explicitTarget || !boundary) awaiting.current = null;
    if (initial) {
      setEntry({ key, after: after ?? null });
      const saved = server && (getServerScrollMemory(server).read(scrollKey)
        ?? (scrollKey.startsWith("commodore-chat:") ? server.conversations?.readPosition(scrollKey) : null));
      if (first && !explicitTarget && (!saved || saved.following)) {
        awaiting.current = key;
        reveal(UNREAD_BOUNDARY_ID, "top", () => {
          if (awaiting.current === key) awaiting.current = null;
          scheduleMeasureRead();
        });
      }
      return;
    }
    // 바닥을 따라가던 중의 새 답에는 선을 긋지 않는다.
    if (after != null && !boundary && !waitingForText) {
      setEntry({ key, after: null });
    } else if (after == null && unread && readSeq !== undefined && first) {
      const log = rootRef.current?.querySelector<HTMLElement>(".group-chat-log");
      if (log && log.clientHeight > 0 && log.scrollHeight - log.scrollTop - log.clientHeight > 60) {
        setEntry({ key, after: readSeq });
      }
    }
  }, [loaded, initial, entry, key, after, first, boundary, waitingForText, explicitTarget, unread, readSeq, rootRef, server, scrollKey, reveal, scheduleMeasureRead]);

  useEffect(() => {
    if (!loaded) return;
    const log = rootRef.current?.querySelector<HTMLElement>(".group-chat-log");
    if (!log) return;
    let raf = 0;
    const schedule = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        measure.current();
      });
    };
    log.addEventListener("scroll", schedule, { passive: true });
    document.addEventListener("visibilitychange", schedule);
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
    observer?.observe(log);
    schedule();
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      log.removeEventListener("scroll", schedule);
      document.removeEventListener("visibilitychange", schedule);
      observer?.disconnect();
    };
  }, [key, loaded, rootRef, unread, replies.length, first?.id]);

  return { boundary, scheduleMeasureRead };
}
