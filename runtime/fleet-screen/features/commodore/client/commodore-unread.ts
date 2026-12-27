import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CommodoreTranscriptEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { AgentConversationEntry, AgentConversationProps } from "../../execution/shared/chat-renderer.js";
import { isReply, pastCursor, useCommodoreReads } from "./commodore-reads.js";
import { taskforceT } from "./taskforce/i18n.js";
import { unreadBoundary, useUnreadBoundary } from "./unread-boundary.js";

export function useCommodoreUnread({
  id, language, entries, rows, loaded, explicitTarget, turning, hasMore, readOlder,
}: {
  id: string;
  language: string;
  entries: readonly CommodoreTranscriptEntry[];
  rows: readonly AgentConversationEntry[];
  loaded: boolean;
  explicitTarget: boolean;
  turning: boolean;
  hasMore: boolean;
  readOlder: () => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const { reads, cursor } = useCommodoreReads(id);
  const [target, setTarget] = useState<AgentConversationProps["reveal"]>(null);
  const nonce = useRef(0);
  const reveal = useCallback((entryId: string, align: "top", applied: () => void) => {
    setTarget({ entryId, align, followAtEnd: true, nonce: --nonce.current, applied: () => { setTarget(null); applied(); } });
  }, []);
  const liveId = rows.find((row) => row.kind === "message" && row.streaming && row.speaker.kind === "commodore")?.id;
  // 작성 중인 글은 자리를 잡을 때만 쓴다. 확정되면 같은 경계 뒤의 실제 기록 순번으로 읽는다.
  const replies = useMemo(() => {
    const confirmed = entries.filter(isReply).map(({ seq }) => ({ id: `c${seq}`, seq }));
    return liveId ? [...confirmed, { id: liveId, seq: (entries.at(-1)?.seq ?? 0) + 1, streaming: true }] : confirmed;
  }, [entries, liveId]);
  const readSeq = cursor?.seq ?? (cursor && (entries.findLast((entry) => !pastCursor(entry, cursor))?.seq ?? 0));
  const first = entries[0];
  const needsPage = loaded && !explicitTarget && hasMore && cursor && first && pastCursor(first, cursor);
  useEffect(() => {
    if (needsPage) readOlder();
  }, [needsPage, readOlder]);
  useEffect(() => {
    if (loaded && cursor) reads.record(id, entries);
  }, [reads, id, loaded, cursor, entries]);

  // 처음 연 대화는 이미 지나간 델타가 없다. 턴 도중 들어오면 첫 본문이 올 때 진입 경계를 정한다.
  const waitingForText = turning && !liveId && entries.findLast((row) =>
    row.kind === "wake" || row.kind === "result" || row.kind === "text" || row.kind === "error")?.kind === "wake";
  const { boundary } = useUnreadBoundary({
    rootRef, scrollKey: `commodore-chat:${id}`,
    loaded: loaded && !!cursor && !needsPage, replies, readSeq,
    unread: readSeq !== undefined && replies.some((row) => row.seq > readSeq),
    explicitTarget, reveal, waitingForText,
    markRead: (seq) => {
      const entry = entries.find((row) => row.seq === seq);
      if (entry) reads.mark(id, seq, entry.at);
    },
  });
  const decorated = useMemo(() => {
    const index = boundary ? rows.findIndex((row) => row.id === boundary.id) : -1;
    if (index < 0) return rows;
    return [...rows.slice(0, index), unreadBoundary(taskforceT(language)("taskforce.unreadBoundary")), ...rows.slice(index)];
  }, [rows, boundary, language]);
  return { rootRef, rows: decorated, reveal: boundary && !explicitTarget ? target : null };
}
