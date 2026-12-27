import { useSyncExternalStore } from "react";
import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import { isAdmiralDelegationEntry, type CommodoreTranscriptEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { stripCommodoreReportMarkers } from "@fleet-console/protocol/features/commodore/shared/report-markers";
import { createServerBucket } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { fetchReplyPage } from "./theaters-api.js";

interface Cursor {
  readonly at: number;
  // 목록의 첫 기준점에는 시각만 있다. 본문을 읽은 뒤에는 같은 시각의 답도 순번으로 구별한다.
  readonly seq?: number;
}

export function isReply(entry: CommodoreTranscriptEntry): boolean {
  return entry.kind === "text" && !isAdmiralDelegationEntry(entry) && !!stripCommodoreReportMarkers(entry.text).trim();
}

export function pastCursor(row: { seq: number; at: number }, cursor: Cursor): boolean {
  return cursor.seq === undefined ? row.at > cursor.at : row.seq > cursor.seq;
}

function parseCursor(raw: string | null): Cursor | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    if (Number.isSafeInteger(value?.at) && value.at >= 0 &&
        (value.seq === undefined || (Number.isSafeInteger(value.seq) && value.seq >= 0))) return value;
  } catch { /* 손상된 값은 처음 여는 대화처럼 처리한다. */ }
  return null;
}

const key = (id: string) => `fleet-console.commodore.readCursor.v1.${id}`;

class ReplyReads {
  private readonly listeners = new Set<() => void>();
  private readonly stops = new Map<string, () => void>();
  private readonly pending = new Map<string, Map<number, number>>();
  private readonly flights = new Map<string, AbortController>();
  private readonly cursors = new Map<string, Cursor>();
  private counts = new Map<string, number>();
  constructor(private readonly server: ServerStore | null) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  snapshot = () => this.counts;
  cursor = (id: string) => this.cursors.get(id);

  private publish(id: string) {
    const count = this.pending.get(id)?.size ?? 0;
    if ((this.counts.get(id) ?? 0) !== count) {
      this.counts = new Map(this.counts);
      if (count) this.counts.set(id, count);
      else this.counts.delete(id);
    }
    for (const listener of this.listeners) listener();
  }

  private advance(id: string, cursor: Cursor, persist: boolean) {
    const current = this.cursor(id);
    if (current && (cursor.seq === undefined || !pastCursor({ at: cursor.at, seq: cursor.seq }, current))) return;
    this.cursors.set(id, cursor);
    const pending = this.pending.get(id);
    for (const [seq, at] of pending ?? []) {
      if (!pastCursor({ seq, at }, cursor)) pending?.delete(seq);
    }
    if (persist) this.server?.storage.set(key(id), JSON.stringify(cursor));
    this.publish(id);
  }

  mark(id: string, seq: number, at: number) {
    this.advance(id, { seq, at }, true);
  }

  // 1:1 목록에는 총 답 수가 없다. 평소에는 기록 사건을 세고, 접속 사이에 새 답이
  // 생긴 대화만 마지막으로 읽은 곳까지 거슬러 올라간다. 본문은 보관하지 않는다.
  list(rows: readonly ConsoleCommodoreSummary[]) {
    for (const row of rows) {
      const id = row.commodoreId;
      const latest = row.lastResponse?.at ?? 0;
      if (!this.cursor(id)) {
        const storage = this.server?.storage;
        const saved = parseCursor(storage?.get(key(id)) ?? null);
        this.advance(id, saved ?? { at: latest }, !saved);
        const stop = storage?.subscribe?.(key(id), () => {
          const next = parseCursor(storage.get(key(id)));
          if (next) this.advance(id, next, false);
        });
        if (stop) this.stops.set(id, stop);
      }
      const cursor = this.cursor(id)!;
      if (latest <= cursor.at || this.flights.has(id) || !this.server) continue;
      const pending = this.pending.get(id);
      if (pending && Array.from(pending.values()).includes(latest)) continue;
      const flight = new AbortController();
      this.flights.set(id, flight);
      void this.catchUp(id, flight.signal).catch(() => {
        // 다음 목록 갱신 때 다시 시도한다.
      }).finally(() => {
        if (this.flights.get(id) === flight) this.flights.delete(id);
      });
    }
  }

  private async catchUp(id: string, signal: AbortSignal) {
    let before: number | undefined;
    const missed: { seq: number; at: number }[] = [];
    while (!signal.aborted) {
      const { entries, hasMore } = await fetchReplyPage(id, before, signal, this.server);
      if (signal.aborted) return;
      for (const row of entries) if (isReply(row)) missed.push({ seq: row.seq, at: row.at });
      const first = entries[0];
      const cursor = this.cursor(id);
      if (!hasMore || !first || !cursor || !pastCursor(first, cursor) || (before !== undefined && first.seq >= before)) break;
      before = first.seq;
    }
    this.add(id, missed);
  }

  record(id: string, entries: readonly CommodoreTranscriptEntry[]) {
    const replies = entries.filter(isReply);
    if (replies.length) this.add(id, replies);
  }

  private add(id: string, replies: readonly { seq: number; at: number }[]) {
    const cursor = this.cursor(id);
    if (!cursor) return;
    const pending = this.pending.get(id) ?? new Map<number, number>();
    const previous = pending.size;
    for (const entry of replies) {
      if (pastCursor(entry, cursor)) pending.set(entry.seq, entry.at);
    }
    if (pending.size === previous) return;
    this.pending.set(id, pending);
    this.publish(id);
  }

  clear(id: string) {
    this.flights.get(id)?.abort();
    this.flights.delete(id);
    this.pending.delete(id);
    this.stops.get(id)?.();
    this.stops.delete(id);
    this.cursors.delete(id);
    this.server?.storage.set(key(id), null);
    this.publish(id);
  }

  dispose() {
    for (const flight of this.flights.values()) flight.abort();
    for (const stop of this.stops.values()) stop();
    this.listeners.clear();
  }
}

export const commodoreReads = createServerBucket({
  key: "commodore:reply-reads", create: (server) => new ReplyReads(server), dispose: (reads) => reads.dispose(),
});

export function useCommodoreUnreadCounts() {
  const reads = commodoreReads.useActive();
  return useSyncExternalStore(reads.subscribe, reads.snapshot, reads.snapshot);
}

export function useCommodoreReads(id: string) {
  const reads = commodoreReads.useActive();
  const cursor = useSyncExternalStore(reads.subscribe, () => reads.cursor(id), () => undefined);
  return { reads, cursor };
}
