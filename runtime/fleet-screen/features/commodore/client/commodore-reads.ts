import { useSyncExternalStore } from "react";
import type { CommodoreReplySummary, ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import { isCountableCommodoreReply } from "@fleet-console/protocol/features/commodore/shared/last-message";
import { getFleetMachines, onEveryMachine } from "../../../core/client/src/runtime/fleet.js";
import { createServerBucket } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { fetchReplyPage } from "./theaters-api.js";

// 읽은 곳까지의 요약만 저장한다. 본문·시각·작성 중인 델타는 저장하지 않는다.
const key = (id: string) => `fleet-console.commodore.readCursor.v1.${id}`;
type Summary = CommodoreReplySummary;

function parseCursor(raw: string | null): Summary | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    if ([value?.firstSeq, value?.lastSeq, value?.count].every((n) => Number.isSafeInteger(n) && n >= 0)
      && (value.count === 0 ? value.lastSeq === 0 : value.firstSeq > 0 && value.firstSeq <= value.lastSeq && value.count <= value.lastSeq)) return value;
  } catch { /* 손상된 값은 처음 여는 대화처럼 처리한다. */ }
  return null;
}

class ReplyReads {
  private readonly listeners = new Set<() => void>();
  private readonly stops = new Map<string, () => void>();
  private readonly flights = new Map<string, AbortController>();
  private readonly totals = new Map<string, Summary>();
  private readonly cursors = new Map<string, Summary>();
  private counts = new Map<string, number>();
  constructor(private readonly server: ServerStore | null) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  snapshot = () => this.counts;
  cursor = (id: string) => this.cursors.get(id);

  private publish(id: string, cursorChanged = false) {
    const total = this.totals.get(id);
    const cursor = this.cursor(id);
    const count = total && cursor && total.lastSeq > cursor.lastSeq && total.firstSeq === cursor.firstSeq
      ? Math.max(0, total.count - cursor.count) : 0;
    if ((this.counts.get(id) ?? 0) !== count) {
      this.counts = new Map(this.counts);
      if (count) this.counts.set(id, count);
      else this.counts.delete(id);
    } else if (!cursorChanged) return;
    for (const listener of this.listeners) listener();
  }

  private save(id: string, cursor: Summary) {
    this.cursors.set(id, cursor);
    this.server?.storage.set(key(id), JSON.stringify(cursor));
    this.publish(id, true);
  }

  list(rows: readonly Pick<ConsoleCommodoreSummary, "commodoreId" | "replies">[]) {
    for (const { commodoreId: id, replies } of rows) {
      // 옛 서버는 집계를 주지 않는다. 미리보기로 대신 세면 코드만 있는 답이 빠진다.
      if (!replies) {
        if (this.totals.has(id)) this.forget(id);
        continue;
      }
      const previous = this.totals.get(id);
      if (previous && replies.lastSeq < previous.lastSeq && replies.count) continue;
      this.totals.set(id, replies);
      if (!this.cursor(id)) {
        const storage = this.server?.storage;
        const saved = parseCursor(storage?.get(key(id)) ?? null);
        this.cursors.set(id, saved ?? replies);
        if (!saved) storage?.set(key(id), JSON.stringify(replies));
        const stop = storage?.subscribe?.(key(id), () => {
          const next = parseCursor(storage.get(key(id)));
          if (next && next.lastSeq > (this.cursor(id)?.lastSeq ?? 0)) {
            this.cursors.set(id, next);
            this.publish(id, true);
          }
        });
        if (stop) this.stops.set(id, stop);
        this.publish(id, true);
      }
      const cursor = this.cursor(id)!;
      if (cursor.lastSeq >= replies.lastSeq) {
        if (cursor.lastSeq !== replies.lastSeq || cursor.firstSeq !== replies.firstSeq || cursor.count !== replies.count) this.save(id, replies);
      } else if (cursor.firstSeq !== replies.firstSeq && cursor.lastSeq < replies.firstSeq) {
        this.save(id, { firstSeq: replies.firstSeq, lastSeq: 0, count: 0 });
      } else if (cursor.firstSeq !== replies.firstSeq) {
        this.recount(id, cursor, replies);
      }
      this.publish(id);
    }
  }

  // 목록 응답과 실시간 사건이 겹치면 같은 순번도 목록의 총수가 우선한다.
  record(id: string, seq: number) {
    const total = this.totals.get(id);
    if (!total || seq <= total.lastSeq) return;
    const next = { firstSeq: total.firstSeq || seq, lastSeq: seq, count: total.count + 1 };
    this.totals.set(id, next);
    if (!total.firstSeq) this.save(id, { firstSeq: seq, lastSeq: 0, count: 0 });
    else this.publish(id);
  }

  mark(id: string, seq: number, replies: readonly { seq: number; streaming?: boolean }[]) {
    const total = this.totals.get(id);
    if (!total || seq <= (this.cursor(id)?.lastSeq ?? 0) || seq > total.lastSeq) return;
    const after = replies.filter((row) => !row.streaming && row.seq > seq && row.seq <= total.lastSeq).length;
    this.save(id, { firstSeq: total.firstSeq, lastSeq: seq, count: Math.max(0, total.count - after) });
  }

  // 압축으로 첫 답이 바뀌고 읽은 곳이 남은 원장의 중간일 때만 순번으로 다시 맞춘다.
  private recount(id: string, cursor: Summary, total: Summary) {
    if (!this.server || this.flights.has(id)) return;
    const flight = new AbortController();
    this.flights.set(id, flight);
    const run = async () => {
      let before: number | undefined;
      let unread = 0;
      for (;;) {
        const page = await fetchReplyPage(id, before, flight.signal, this.server);
        if (flight.signal.aborted || this.cursor(id) !== cursor || this.totals.get(id)?.firstSeq !== total.firstSeq) return;
        for (const row of page.entries) {
          if (row.seq > cursor.lastSeq && row.seq <= total.lastSeq && isCountableCommodoreReply(row)) unread++;
        }
        const first = page.entries[0]?.seq;
        if (!page.hasMore || !first || first <= cursor.lastSeq) break;
        if (before !== undefined && first >= before) return;
        before = first;
      }
      this.save(id, { ...cursor, firstSeq: total.firstSeq, count: Math.max(0, total.count - unread) });
    };
    void run().catch(() => { /* 다음 목록 갱신 때 다시 시도한다. */ }).finally(() => {
      if (this.flights.get(id) === flight) this.flights.delete(id);
    });
  }

  private forget(id: string) {
    this.flights.get(id)?.abort();
    this.flights.delete(id);
    this.totals.delete(id);
    this.stops.get(id)?.();
    this.stops.delete(id);
    this.cursors.delete(id);
    this.publish(id, true);
  }

  clear(id: string) {
    this.forget(id);
    this.server?.storage.set(key(id), null);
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
  const reads = commodoreReads.use();
  return useSyncExternalStore(reads.subscribe, reads.snapshot, reads.snapshot);
}

export function useCommodoreReads(id: string) {
  const reads = commodoreReads.use();
  const cursor = useSyncExternalStore(reads.subscribe, () => reads.cursor(id), () => undefined);
  return { reads, cursor };
}

export const subscribeUnreadCommodores = (listener: () => void): (() => void) => onEveryMachine((server) => commodoreReads.of(server).subscribe(listener));
/** 읽지 않은 답이 있는 사령관들. 바뀌었는지 견줄 수 있게 한 줄로 잇는다. */
export const unreadCommodores = (): string => getFleetMachines().flatMap((server) => [...commodoreReads.of(server).snapshot().keys()]).join(",");
