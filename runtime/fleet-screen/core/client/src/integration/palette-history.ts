import { referencePlainText } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import { readCommodoreList } from "../../../../features/commodore/client/commodore-list.js";
import { readTaskforces } from "../../../../features/commodore/client/taskforce/state.js";
import { getFleetLead } from "../runtime/fleet.js";
import { isServerBootAuthorized } from "../runtime/server-boot.js";
import type { ServerStore } from "../runtime/server-store.js";
import { getServerConsoleState, objectiveRecordsIncludingNested } from "./store.js";

interface Line {
  seq: number;
  at?: number;
  text: string;
  person: boolean;
  previous?: string;
  next?: string;
}
export interface HistoryHit extends Line {
  id: string;
  kind: "admiral" | "commodore" | "taskforce" | "objective";
  label: string;
  /** 이 대화가 있는 머신. */
  server: ServerStore;
}
interface PageEntry {
  seq: number;
  at: number;
  kind?: string;
  speaker?: { kind: string };
  text?: string;
  references?: { id: string; title: string }[];
  questions?: { text: string; options: string[] }[];
}
interface Page { entries: PageEntry[]; hasMore: boolean }

function displayLines(page: Page, group: boolean): Line[] {
  return page.entries.flatMap((entry) => {
    const text = entry.kind === "ask" ? entry.questions?.map((q) => [q.text, ...q.options].join(" · ")).join("\n")
      : group || entry.kind === "message" || entry.kind === "text"
        ? entry.text && referencePlainText(entry.text, entry.references?.map(({ id, title }) => ({ id, label: title }))) : undefined;
    return text ? [{ seq: entry.seq, at: entry.at, text, person: entry.kind === "message" || entry.speaker?.kind === "person" }] : [];
  });
}

/** Search one machine. Keep it transient and never resume a session. Only the fleet lead keeps Admiral history. */
export async function searchPaletteHistory(
  server: ServerStore, query: string, admiral: string, signal: AbortSignal, publish: (hits: HistoryHit[]) => void, limit = 16,
) {
  const current = () => !signal.aborted && isServerBootAuthorized(server);
  const post = async <T>(path: string, body: unknown): Promise<T | null> => {
    if (!current()) return null;
    try {
      const response = await server.request("/api/v1/" + path, {
        method: "POST", signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      return response.ok && current() ? await response.json() as T : null;
    } catch { return null; }
  };
  const hits: HistoryHit[] = [];
  const needle = query.toLowerCase();
  const records = objectiveRecordsIncludingNested(getServerConsoleState(server));
  const byId = new Map(records.map((row) => [row.id, row]));
  const searchObjectives = async () => {
    for (let i = 0; current() && i < records.length && hits.length < limit; i += 12) {
      const ids = records.slice(i, i + 12).map((record) => record.id);
      const result = await post<{ hits: (Line & { id: string })[] }>("agent/history-search", { ids, query });
      if (!result || !Array.isArray(result.hits) || !current()) return;
      for (const hit of result.hits) {
        const record = byId.get(hit.id);
        if (!record || hits.length >= limit) break;
        const parent = record.parentObjectiveId && byId.get(record.parentObjectiveId);
        hits.push({ ...hit, server, kind: "objective", label: parent ? parent.title + " › " + record.title : record.title });
      }
      if (result.hits.length) publish([...hits]);
    }
  };
  // Visit recent pages in every room before walking older pages. One page request at a time.
  const rooms: { id: string; kind: HistoryHit["kind"]; label: string; path: string; body: object; before?: number }[] = [
    ...readCommodoreList(server).map((row) => ({
      id: row.commodoreId, kind: "commodore" as const, label: row.alias || row.label,
      path: "commodore/transcript", body: { commodoreId: row.commodoreId },
    })),
    ...(server === getFleetLead() ? [{ id: "admiral", kind: "admiral" as const, label: admiral, path: "admiral/transcript", body: {} }] : []),
    ...readTaskforces(server).map((row) => ({
      id: row.id, kind: "taskforce" as const, label: row.name, path: "taskforce/read", body: { taskforceId: row.id },
    })),
  ];
  const searchRooms = async () => {
    while (current() && rooms.length && hits.length < limit) {
      const room = rooms.shift()!;
      const page = await post<Page>(room.path, { ...room.body, before: room.before, limit: room.kind === "admiral" ? 100 : 250 });
      if (!page || !Array.isArray(page.entries) || !current()) continue;
      const before = page.entries[0]?.seq;
      if (page.hasMore && before && before < (room.before ?? Infinity)) rooms.push({ ...room, before });
      const lines = displayLines(page, room.kind === "taskforce");
      const count = hits.length;
      for (let i = lines.length - 1; i >= 0 && hits.length < limit && hits.length < count + 4; i--) {
        const line = lines[i]!;
        const offset = line.text.toLowerCase().indexOf(needle);
        if (offset < 0) continue;
        hits.push({
          ...line, server, id: room.id, kind: room.kind, label: room.label,
          text: line.text.slice(Math.max(0, offset - 320), offset + query.length + 480),
          previous: lines[i - 1]?.text.slice(-320), next: lines[i + 1]?.text.slice(0, 320),
        });
      }
      if (count !== hits.length) publish([...hits]);
    }
  };
  await Promise.all([searchObjectives(), searchRooms()]);
}
