import fs from "node:fs";

import type { Objective } from "@fleet-console/protocol/features/objectives/shared/types";
import { describe, expect, it, vi } from "vitest";

import { clustersOf, objectiveSidebarRow } from "../client/clusters.js";
import { isDueDateOverdue, localTodayIso, subscribeLocalToday } from "../client/local-date.js";
import {
  findAnyObjective,
  finishedObjectives,
  finishedObjectivesLoaded,
  installObjectiveState,
  loadFinishedObjectives,
  loadObjective,
} from "../client/objectives-state.js";

const OBJECTIVE_CLUSTERS_VECTOR = JSON.parse(
  fs.readFileSync(
    new URL(
      "../../../../fleet-protocol/features/objectives/shared/vectors/objective-clusters.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as {
  readonly beforeDone: Objective;
  readonly afterDone: Objective;
};

describe("objective clusters projection contract", () => {
  it("reports member awaitingInput separately from blocked and done mission progress", () => {
    const activity = new Map<string, "idle" | "running" | "awaiting" | "background" | "dormant">([
      ["obj-1", "idle"],
      ["member-research", "idle"],
      ["member-build", "idle"],
    ]);
    const clusterMember = (objective: Objective, id: string) =>
      clustersOf([objective], new Map(activity))[0]!.members.find((member) => member.objectiveId === id)!;

    activity.set("member-build", "awaiting");
    expect(clusterMember(OBJECTIVE_CLUSTERS_VECTOR.beforeDone, "member-build")).toMatchObject({
      progress: "blocked",
      awaitingInput: true,
    });
    activity.set("member-build", "idle");
    expect(clusterMember(OBJECTIVE_CLUSTERS_VECTOR.beforeDone, "member-build")).toMatchObject({
      progress: "blocked",
      awaitingInput: false,
    });

    activity.set("member-research", "awaiting");
    expect(clusterMember(OBJECTIVE_CLUSTERS_VECTOR.afterDone, "member-research")).toMatchObject({
      progress: "done",
      awaitingInput: true,
    });
  });

  it("retains a fetched incomplete archived objective across finished-list reloads and reconciles it on reconnect", async () => {
    const archivedIncomplete: Objective = {
      ...OBJECTIVE_CLUSTERS_VECTOR.beforeDone,
      id: "obj-archived-open",
      commodoreId: "comm-archive",
      title: "보관된 미완료 목표",
      done: null,
      removed: null,
      archived: true,
    };
    const purgedWhileDisconnected: Objective = {
      ...archivedIncomplete,
      id: "obj-archived-purged",
      title: "단절 중 영구 삭제된 목표",
    };
    let purged = false;
    const reconnectHandlers = new Set<() => void>();
    const eventHandlers = new Map<string, (payload: unknown) => void>();
    const dispose = installObjectiveState({
      api: {
        fetch: async (path: string, init?: RequestInit) => {
          if (path.endsWith("/objective/get")) {
            const body = JSON.parse(String(init?.body ?? "{}")) as { objectiveId?: string };
            if (body.objectiveId === archivedIncomplete.id) {
              return new Response(JSON.stringify({ objective: archivedIncomplete }), { status: 200 });
            }
            if (body.objectiveId === purgedWhileDisconnected.id && !purged) {
              return new Response(JSON.stringify({ objective: purgedWhileDisconnected }), { status: 200 });
            }
            return new Response(JSON.stringify({ error: "unknown_objective" }), { status: 404 });
          }
          if (path.endsWith("/finished")) {
            return new Response(JSON.stringify({ objectives: [] }), { status: 200 });
          }
          return new Response(JSON.stringify({ objectives: [], launch: { available: true } }), { status: 200 });
        },
      },
      consoleEvents: {
        subscribe: (channel: string, handler: (payload: unknown) => void) => {
          eventHandlers.set(channel, handler);
          return () => { eventHandlers.delete(channel); };
        },
        onReconnect: (handler: () => void) => {
          reconnectHandlers.add(handler);
          return () => { reconnectHandlers.delete(handler); };
        },
      },
      consoleState: {
        getObjectiveRecords: () => [],
        getActiveObjectiveId: () => null,
        subscribe: () => () => undefined,
      },
      objectiveRecords: { focus: () => undefined },
      rail: { open: () => undefined },
    } as never);
    try {
      await loadObjective(archivedIncomplete.id);
      await loadObjective(purgedWhileDisconnected.id);
      expect(findAnyObjective(archivedIncomplete.id)?.title).toBe("보관된 미완료 목표");
      expect(findAnyObjective(purgedWhileDisconnected.id)?.title).toBe("단절 중 영구 삭제된 목표");
      expect(finishedObjectivesLoaded("comm-archive")).toBe(false);
      expect(finishedObjectives("comm-archive")).toEqual([]);

      // `/finished`는 완료 후 보관된 목표만 내려주므로 빈 배열이 와도 단건 조회해 둔 미완료 보관 목표는 유지된다.
      loadFinishedObjectives("comm-archive");
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(finishedObjectivesLoaded("comm-archive")).toBe(true);
      expect(finishedObjectives("comm-archive")).toEqual([]);
      expect(findAnyObjective(archivedIncomplete.id)?.id).toBe(archivedIncomplete.id);

      // 단절 중 영구 삭제된 보관 목표는 재연결 시 제거되고, 살아 있는 미완료 보관 목표는 유지된다.
      purged = true;
      for (const handler of reconnectHandlers) handler();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(findAnyObjective(purgedWhileDisconnected.id)).toBeNull();
      expect(findAnyObjective(archivedIncomplete.id)?.id).toBe(archivedIncomplete.id);

      // 실시간 영구 삭제 사건이 오면 단건 보관 캐시에서도 내려간다.
      eventHandlers.get("objective:purged")?.({ objectiveId: archivedIncomplete.id });
      expect(findAnyObjective(archivedIncomplete.id)).toBeNull();
    } finally {
      dispose();
    }
  });

  it("evaluates due dates against local calendar day across timezones and re-evaluates at local midnight and window return", () => {
    const originalTz = process.env.TZ;
    const withTimeZone = (tz: string, run: () => void) => {
      process.env.TZ = tz;
      try {
        run();
      } finally {
        if (originalTz === undefined) delete process.env.TZ;
        else process.env.TZ = originalTz;
      }
    };
    const makeDueObjective = (id: string, dueDate: string, done = false): Objective => ({
      ...OBJECTIVE_CLUSTERS_VECTOR.beforeDone,
      id,
      dueDate,
      today: false,
      done: done ? OBJECTIVE_CLUSTERS_VECTOR.afterDone.done : null,
      removed: null,
    });

    // Asia/Seoul (UTC+9): 2026-12-18T15:30:00Z is local 2026-12-19 00:30 while UTC is still 2026-12-18.
    withTimeZone("Asia/Seoul", () => {
      const now = Date.parse("2026-12-18T15:30:00Z");
      const today = localTodayIso(now);
      expect(today).toBe("2026-12-19");
      expect(isDueDateOverdue("2026-12-18", false, today)).toBe(true);
      expect(isDueDateOverdue("2026-12-19", false, today)).toBe(false);
      expect(isDueDateOverdue("2026-12-18", true, today)).toBe(false);

      const yesterdayRow = objectiveSidebarRow(makeDueObjective("obj-y", "2026-12-18"), 0, [], false, false, undefined, undefined, false, now);
      const todayRow = objectiveSidebarRow(makeDueObjective("obj-t", "2026-12-19"), 1, [], false, false, undefined, undefined, false, now);
      expect(yesterdayRow?.due).toEqual({ date: "2026-12-18", overdue: true });
      expect(yesterdayRow?.today).toBe(true);
      expect(todayRow?.due).toEqual({ date: "2026-12-19", overdue: false });
      expect(todayRow?.today).toBeUndefined();
    });

    // UTC: at the same instant (2026-12-18T15:30:00Z), today is 2026-12-18.
    withTimeZone("UTC", () => {
      const now = Date.parse("2026-12-18T15:30:00Z");
      const today = localTodayIso(now);
      expect(today).toBe("2026-12-18");
      expect(isDueDateOverdue("2026-12-18", false, today)).toBe(false);
      expect(isDueDateOverdue("2026-12-17", false, today)).toBe(true);

      const dec18Row = objectiveSidebarRow(makeDueObjective("obj-u", "2026-12-18"), 0, [], false, false, undefined, undefined, false, now);
      expect(dec18Row?.due).toEqual({ date: "2026-12-18", overdue: false });
    });

    // America/Los_Angeles (UTC-8): 2026-12-19T02:30:00Z is local 2026-12-18 18:30 after UTC already rolled to 2026-12-19.
    withTimeZone("America/Los_Angeles", () => {
      const now = Date.parse("2026-12-19T02:30:00Z");
      const today = localTodayIso(now);
      expect(today).toBe("2026-12-18");
      expect(isDueDateOverdue("2026-12-18", false, today)).toBe(false);
      expect(isDueDateOverdue("2026-12-17", false, today)).toBe(true);

      const dec18Row = objectiveSidebarRow(makeDueObjective("obj-la", "2026-12-18"), 0, [], false, false, undefined, undefined, false, now);
      expect(dec18Row?.due).toEqual({ date: "2026-12-18", overdue: false });
    });

    // Local midnight timer and window-return notification in Asia/Seoul.
    withTimeZone("Asia/Seoul", () => {
      vi.useFakeTimers();
      const windowHandlers = new Map<string, Set<() => void>>();
      const docHandlers = new Map<string, Set<() => void>>();
      const prevWindow = (globalThis as { window?: unknown }).window;
      const prevDocument = (globalThis as { document?: unknown }).document;
      (globalThis as { window?: unknown }).window = {
        addEventListener: (type: string, fn: () => void) => {
          const set = windowHandlers.get(type) ?? new Set();
          set.add(fn);
          windowHandlers.set(type, set);
        },
        removeEventListener: (type: string, fn: () => void) => {
          windowHandlers.get(type)?.delete(fn);
        },
      };
      (globalThis as { document?: unknown }).document = {
        visibilityState: "visible",
        addEventListener: (type: string, fn: () => void) => {
          const set = docHandlers.get(type) ?? new Set();
          set.add(fn);
          docHandlers.set(type, set);
        },
        removeEventListener: (type: string, fn: () => void) => {
          docHandlers.get(type)?.delete(fn);
        },
      };
      try {
        // 5 seconds before Seoul midnight (2026-12-18 23:59:55 KST, UTC 14:59:55Z).
        vi.setSystemTime(new Date("2026-12-18T14:59:55.000Z"));
        const onDayChange = vi.fn();
        const unsubscribe = subscribeLocalToday(onDayChange);
        try {
          expect(localTodayIso()).toBe("2026-12-18");
          vi.advanceTimersByTime(5_000);
          expect(localTodayIso()).toBe("2026-12-19");
          expect(onDayChange).toHaveBeenCalledTimes(1);

          // Simulate clock advancing past the next local midnight while sleeping, then returning to the window.
          vi.setSystemTime(new Date("2026-12-19T15:05:00.000Z"));
          for (const handler of windowHandlers.get("focus") ?? []) handler();
          expect(localTodayIso()).toBe("2026-12-20");
          expect(onDayChange).toHaveBeenCalledTimes(2);

          // Same-day visibility return does not spuriously notify.
          for (const handler of docHandlers.get("visibilitychange") ?? []) handler();
          expect(onDayChange).toHaveBeenCalledTimes(2);
        } finally {
          unsubscribe();
        }
      } finally {
        vi.useRealTimers();
        if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
        else (globalThis as { window?: unknown }).window = prevWindow;
        if (prevDocument === undefined) delete (globalThis as { document?: unknown }).document;
        else (globalThis as { document?: unknown }).document = prevDocument;
      }
    });
  });
});
