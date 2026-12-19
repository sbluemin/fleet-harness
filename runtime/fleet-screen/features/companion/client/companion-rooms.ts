import {
  TASKFORCE_ID, TASKFORCE_ROUTES, type TaskforceEvent, type TaskforceSummary,
} from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import type { CompanionHostTransport } from "../shared/companion-types.js";

export interface CompanionRoom extends TaskforceSummary {
  readonly connectionId: string;
  readonly pulse?: number;
  readonly chainPaused?: boolean;
  readonly judgingAt?: number;
}

// Use the existing connection's event stream. A list snapshot (including one
// after reconnect) sets a baseline and never animates historical messages.
export function createRoomDirectory(transport: CompanionHostTransport, publish: (rooms: CompanionRoom[]) => void) {
  const servers = new Map<string, Map<string, CompanionRoom>>();
  const loading = new Map<string, { events: TaskforceEvent[] }>();
  const emit = () => publish([...servers.values()].flatMap((rooms) => [...rooms.values()]));

  function apply(connectionId: string, event: TaskforceEvent) {
    const rooms = servers.get(connectionId);
    if (!rooms) return;
    const id = event.taskforceId;
    const room = rooms.get(id);
    switch (event.op) {
      case "taskforce-removed":
        rooms.delete(id);
        break;
      case "taskforce-state": {
        if (event.state?.id !== id || !event.state.chain || !Array.isArray(event.state.members) || typeof event.state.name !== "string") return;
        const { name, members, topic, counts, lastSeq, createdAt } = event.state;
        if (room && lastSeq < room.lastSeq) return;
        rooms.set(id, {
          ...room, id, name, members, topic, counts, lastSeq, createdAt, connectionId,
          chainPaused: event.state.chain.paused,
          judging: event.state.chain.paused ? [] : room?.judging ?? [],
        });
        break;
      }
      case "taskforce-judging":
        if (!room || room.chainPaused || !Array.isArray(event.judging) || (room.judgingAt ?? -1) > event.at) return;
        rooms.set(id, { ...room, judging: event.judging, judgingAt: event.at });
        break;
      case "taskforce-ledger": {
        if (!event.entry?.speaker || typeof event.entry.text !== "string" || !Number.isSafeInteger(event.entry.seq)) return;
        const { seq, at, text, speaker, images } = event.entry;
        if (!room || speaker.kind === "system" || (!text.trim() && !images?.length) || seq <= (room.preview?.seq ?? -1)) return;
        rooms.set(id, { ...room, preview: { seq, at, speaker, text }, pulse: seq });
        break;
      }
    }
  }

  return {
    async refresh(connectionId: string) {
      const request = { events: [] as TaskforceEvent[] };
      loading.set(connectionId, request);
      try {
        const response = await transport.request(connectionId, TASKFORCE_ROUTES.list, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
        });
        if (!response.ok) return;
        const { taskforces } = await response.json() as { taskforces: TaskforceSummary[] };
        if (loading.get(connectionId) !== request || !Array.isArray(taskforces)) return;
        const next = new Map<string, CompanionRoom>();
        for (const row of taskforces) {
          if (row?.preview && (!row.preview.speaker || typeof row.preview.text !== "string")) continue;
          if (row && TASKFORCE_ID.test(row.id) && typeof row.name === "string" && Array.isArray(row.members) && Array.isArray(row.judging)) {
            next.set(row.id, { ...row, connectionId });
          }
        }
        servers.set(connectionId, next);
        for (const event of request.events) apply(connectionId, event);
        emit();
      } catch {
        // Leave other connections and their placements intact on a relay failure.
      } finally {
        if (loading.get(connectionId) === request) loading.delete(connectionId);
      }
    },
    receive(connectionId: string, event: TaskforceEvent) {
      if (!TASKFORCE_ID.test(event.taskforceId)) return;
      loading.get(connectionId)?.events.push(event);
      apply(connectionId, event);
      emit();
    },
    remove(connectionId: string) {
      loading.delete(connectionId);
      if (servers.delete(connectionId)) emit();
    },
  };
}
