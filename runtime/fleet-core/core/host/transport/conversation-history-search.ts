import type http from "node:http";

import type { HttpPort, HttpSecurityPort } from "@fleet-console/infra/http/host-ports";
import type { RouteHandler } from "@fleet-console/infra/http/routing";
import { openUIPlainText } from "@fleet-console/openui/prune";
import { conversationSearchPlainText, referencePlainText } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import { z } from "zod";

export const CONVERSATION_HISTORY_SEARCH_PATH = "/api/v1/conversations/history-search";

const MAX_QUERY_LENGTH = 200;
const MAX_ROOM_IDS = 200;
const MAX_LIMIT = 32;
const DEFAULT_LIMIT = 16;
const MAX_HITS_PER_ROOM = 4;
const MAX_PAGES_PER_ROOM = 40;
const COMMODORE_PAGE_SIZE = 250;
const TASKFORCE_PAGE_SIZE = 250;
const ADMIRAL_PAGE_SIZE = 100;

export interface ConversationSearchEntry {
  readonly seq: number;
  readonly at?: number;
  readonly kind?: string;
  readonly speaker?: { readonly kind: string };
  readonly text?: string;
  readonly references?: readonly { readonly id: string; readonly title: string }[];
  readonly questions?: readonly { readonly text: string; readonly options: readonly string[] }[];
}

export interface ConversationSearchPage {
  readonly entries: readonly ConversationSearchEntry[];
  readonly hasMore: boolean;
}

export interface ConversationHistorySearchDeps {
  readonly readCommodorePage: (
    commodoreId: string,
    options: { readonly limit: number; readonly before?: number },
  ) => ConversationSearchPage | null;
  readonly readAdmiralPage: (
    options: { readonly limit: number; readonly before?: number },
  ) => ConversationSearchPage | null;
  readonly readTaskforcePage: (
    taskforceId: string,
    options: { readonly limit: number; readonly before?: number },
  ) => ConversationSearchPage | null;
}

export interface ConversationHistoryHit {
  readonly id: string;
  readonly kind: "admiral" | "commodore" | "taskforce";
  readonly seq: number;
  readonly at?: number;
  readonly text: string;
  readonly person: boolean;
  readonly previous?: string;
  readonly next?: string;
}

interface DisplayLine {
  readonly seq: number;
  readonly at?: number;
  readonly text: string;
  readonly person: boolean;
}

const roomIdSchema = z.string().min(1).max(128);
const searchRequestSchema = z.object({
  query: z.string().trim().min(1).max(MAX_QUERY_LENGTH),
  limit: z.number().int().min(1).max(MAX_LIMIT).optional(),
  commodoreIds: z.array(roomIdSchema).max(MAX_ROOM_IDS).optional(),
  taskforceIds: z.array(roomIdSchema).max(MAX_ROOM_IDS).optional(),
  includeAdmiral: z.boolean().optional(),
}).strict();

export type ConversationHistorySearchInput = z.output<typeof searchRequestSchema>;

function displayLines(entries: readonly ConversationSearchEntry[], group: boolean): DisplayLine[] {
  const lines: DisplayLine[] = [];
  for (const entry of entries) {
    let text: string | undefined;
    if (entry.kind === "ask") {
      text = entry.questions?.map((q) => [q.text, ...q.options].join(" · ")).join("\n");
    } else if (group || entry.kind === "message" || entry.kind === "text") {
      text = entry.text
        ? conversationSearchPlainText(referencePlainText(entry.text, entry.references?.map(({ id, title }) => ({ id, label: title }))), openUIPlainText)
        : undefined;
    }
    if (!text) continue;
    lines.push({
      seq: entry.seq,
      ...(entry.at !== undefined ? { at: entry.at } : {}),
      text,
      person: entry.kind === "message" || entry.speaker?.kind === "person",
    });
  }
  return lines;
}

interface RoomCursor {
  readonly id: string;
  readonly kind: "admiral" | "commodore" | "taskforce";
  readonly pageSize: number;
  readonly before?: number;
}

/**
 * Search person-facing lines across Commodore, Admiral, and TaskForce ledgers without resuming sessions.
 * Visits recent pages in every room before walking older pages so one long room does not crowd out others,
 * yielding between pages so active HTTP/WebSocket traffic and client disconnects are processed promptly.
 */
export async function searchConversationHistory(
  input: ConversationHistorySearchInput,
  deps: ConversationHistorySearchDeps,
  isAborted: () => boolean = () => false,
): Promise<ConversationHistoryHit[]> {
  const limit = input.limit ?? DEFAULT_LIMIT;
  const needle = input.query.toLowerCase();
  const queue: RoomCursor[] = [];
  for (const id of new Set(input.commodoreIds ?? [])) {
    queue.push({ id, kind: "commodore", pageSize: COMMODORE_PAGE_SIZE });
  }
  if (input.includeAdmiral) {
    queue.push({ id: "admiral", kind: "admiral", pageSize: ADMIRAL_PAGE_SIZE });
  }
  for (const id of new Set(input.taskforceIds ?? [])) {
    queue.push({ id, kind: "taskforce", pageSize: TASKFORCE_PAGE_SIZE });
  }

  const hits: ConversationHistoryHit[] = [];
  const hitsByRoom = new Map<string, number>();
  const pagesByRoom = new Map<string, number>();

  let pagesScanned = 0;

  while (queue.length > 0 && hits.length < limit && !isAborted()) {
    if (pagesScanned > 0) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (isAborted()) break;
    }
    const room = queue.shift()!;
    const roomKey = `${room.kind}:${room.id}`;
    const roomHits = hitsByRoom.get(roomKey) ?? 0;
    const pagesRead = pagesByRoom.get(roomKey) ?? 0;
    if (roomHits >= MAX_HITS_PER_ROOM || pagesRead >= MAX_PAGES_PER_ROOM) continue;
    pagesByRoom.set(roomKey, pagesRead + 1);
    pagesScanned += 1;

    const opts = room.before === undefined ? { limit: room.pageSize } : { limit: room.pageSize, before: room.before };
    let page: ConversationSearchPage | null = null;
    try {
      page = room.kind === "commodore"
        ? deps.readCommodorePage(room.id, opts)
        : room.kind === "admiral"
          ? deps.readAdmiralPage(opts)
          : deps.readTaskforcePage(room.id, opts);
    } catch {
      page = null;
    }
    if (!page || page.entries.length === 0) continue;

    const lines = displayLines(page.entries, room.kind === "taskforce");
    let currentRoomHits = roomHits;
    for (let i = lines.length - 1; i >= 0 && hits.length < limit && currentRoomHits < MAX_HITS_PER_ROOM; i -= 1) {
      const line = lines[i]!;
      const offset = line.text.toLowerCase().indexOf(needle);
      if (offset < 0) continue;
      const previous = lines[i - 1]?.text.slice(-320);
      const next = lines[i + 1]?.text.slice(0, 320);
      hits.push({
        id: room.id,
        kind: room.kind,
        seq: line.seq,
        ...(line.at !== undefined ? { at: line.at } : {}),
        text: line.text.slice(Math.max(0, offset - 320), offset + input.query.length + 480),
        person: line.person,
        ...(previous ? { previous } : {}),
        ...(next ? { next } : {}),
      });
      currentRoomHits += 1;
    }
    hitsByRoom.set(roomKey, currentRoomHits);

    const firstSeq = page.entries[0]?.seq;
    if (
      currentRoomHits < MAX_HITS_PER_ROOM
      && page.hasMore
      && firstSeq !== undefined
      && firstSeq < (room.before ?? Infinity)
      && pagesRead + 1 < MAX_PAGES_PER_ROOM
    ) {
      queue.push({ ...room, before: firstSeq });
    }
  }

  return hits;
}

export function createConversationHistorySearchHandler(
  deps: ConversationHistorySearchDeps,
  host: { readonly http: HttpPort; readonly security: HttpSecurityPort },
): RouteHandler {
  return async ({ req, res }) => {
    if (req.method !== "POST") {
      host.http.writeJson(res, 405, { error: "method_not_allowed" });
      return true;
    }
    if (!host.security.validateHost(req) || !host.security.isTerminalAuthorized(req)) {
      host.http.writeJson(res, 401, { error: "unauthorized" });
      return true;
    }
    const raw = await host.http.readJsonBody<unknown>(req);
    const parsed = searchRequestSchema.safeParse(raw ?? {});
    if (!parsed.success) {
      host.http.writeJson(res, 400, { error: "invalid_search" });
      return true;
    }
    let disconnected = false;
    const onClose = () => { disconnected = true; };
    res.once?.("close", onClose);
    try {
      const hits = await searchConversationHistory(
        parsed.data,
        deps,
        () => disconnected || res.destroyed || res.writableEnded,
      );
      if (!disconnected && !res.destroyed && !res.writableEnded) {
        host.http.writeJson(res, 200, { hits });
      }
    } finally {
      res.off?.("close", onClose);
    }
    return true;
  };
}
