import fs from "node:fs";

import type { Objective } from "@fleet-console/protocol/features/objectives/shared/types";
import { describe, expect, it, vi } from "vitest";

import type { LocalizedText } from "@fleet-console/i18n";
import type { ConsoleObjectiveSummary } from "../../execution/shared/client-contract.js";
import type { GroupBoardActions } from "../../execution/shared/conversation/types.js";
import type { ObjectiveCluster, ObjectiveClusterRow } from "../shared/objective-clusters.js";
import { catchUpServer, ensureServerSseConnected } from "../../../core/client/src/integration/objective-records-sse.js";
import { bindTestStorage, createFakeServerConnection } from "../../../core/client/src/runtime/fake-slots.js";
import { bindFleetForTest } from "../../../core/client/src/runtime/fleet.js";
import { createServerStore } from "../../../core/client/src/runtime/server-store.js";
import * as state from "../client/objectives-state.js";
import * as fresh from "../client/fresh-conversation.js";
import { commodoreBoardOf, installCommodoreHost } from "../client/commodore-host.js";
import { reviewSubKey } from "../client/followups.js";
import { getT } from "../client/i18n/index.js";
import { clustersOf, objectiveSidebarRow, objectivesClusterSource } from "../client/clusters.js";
import { isDueDateOverdue, localTodayIso, subscribeLocalToday } from "../client/local-date.js";
import {
  findAnyObjective,
  finishedObjectives,
  finishedObjectivesLoaded,
  installObjectiveState,
  loadFinishedObjectives,
  loadObjective,
  serverOfObjective,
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

// 이전 전체 배열 서명을 독립적인 대조 기준으로 고정한다. 함수로 주어진 문구도 같은 언어로 비교한다.
const rowSignature = (row: ObjectiveClusterRow | undefined) => (row ? [row.order, row.fold, row.glyph ?? "", row.today === true, row.due ?? null, row.personTurnAt ?? 0, row.personItems ?? 0, row.personNote ? resolveText(row.personNote) : "", row.commodore === true, row.progress ?? null, row.followup ?? null, row.notes?.map((note) => note.kind ?? "") ?? [], row.selected === true,
  // 출처 글은 영어로 풀어 비교한다 — 손·행위·경과 칸이 바뀌면 글이 바뀐다(로케일 전환은 호스트가 다시 그린다).
  row.provenance?.map((part) => [resolveText(part.text), part.tone ?? ""]) ?? [], row.mark ? [row.mark.square, row.mark.emphasized === true, resolveText(row.mark.label), row.mark.toggle?.pressed ?? null, row.mark.toggle ? resolveText(row.mark.toggle.label) : ""] : null] : null);
const resolveText = (text: LocalizedText): string => (typeof text === "string" ? text : text("en"));
// 보드 동작의 글도 함수다 — 칩·안내·자리표시를 영어로 풀어 비교한다(상태 사다리가 바뀌면 글이나 칩이 바뀐다).
const boardSignature = (board: GroupBoardActions | undefined) => (board ? [
  board.suggestions.map((action) => [action.id, resolveText(action.label), action.detail ? resolveText(action.detail) : "", action.context ? resolveText(action.context.placeholder) : "", action.unavailable ? resolveText(action.unavailable) : ""]),
  board.note ? [resolveText(board.note.text), board.note.reveal ? resolveText(board.note.reveal.label) : ""] : null, board.hint ? resolveText(board.hint) : "",
  board.placeholder ? resolveText(board.placeholder) : "",
  board.commanderOnly === true, board.actionsOnly === true,
] : null);
const legacySignature = (clusters: readonly ObjectiveCluster[]) => JSON.stringify(clusters.map((cluster) => [cluster.id, cluster.commodoreId ?? null, cluster.root ?? null, cluster.title, cluster.conversation ?? null, boardSignature(cluster.conversation?.actions?.board), rowSignature(cluster.row), cluster.members.map((member) => [member.objectiveId, member.pending ?? false, member.name ?? "", member.tone ?? "", member.order ?? -1, member.label, member.missionNumber ?? null, member.after, member.progress, member.awaitingInput ?? null, member.result ?? ""])]));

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

  it("publishes the same ordered snapshots as the full signature across board, runtime, selection and clock changes", () => {
    const base = OBJECTIVE_CLUSTERS_VECTOR.beforeDone;
    let now = new Date(2026, 11, 18, 23, 50).getTime();
    let current: Objective = { ...base, boardUpdatedAt: now - 26 * 60_000 };
    const other: Objective = { ...base, id: "other", title: "Other", members: [], missions: [], actions: [] };
    let owner = { objectives: [current, other], loaded: true, launchAvailable: true };
    let archived: Objective = { ...other, id: "archived", archived: true, done: { at: now } };
    let finishedRevision = 0;
    let selected: string | null = null;
    let viewed = base.commodoreId;
    let ready = true;
    let listed: ConsoleObjectiveSummary[] = [base.id, ...base.members.map((member) => member.id)].map((id) => ({
      id, title: id, theaterId: base.theaterId, commodoreId: base.commodoreId, type: "agent", activity: "idle",
    }));
    let summaries = listed;
    let active = false;
    let alias: string | null = null;
    let stalled: string[] = [];
    const server = createServerStore({ connection: createFakeServerConnection({ status: "closed" }), screenStorage: bindTestStorage().storage });
    const unbind = bindFleetForTest(server);
    let notify = () => {};
    const dispose = installCommodoreHost({
      read: () => ({ active, stalled, view: { state: { alias } } }),
      ids: () => [base.commodoreId],
      subscribe: (handler: () => void) => { notify = handler; return () => {}; },
      subscribeConversation: () => () => {},
    } as never);
    try {
      vi.spyOn(Date, "now").mockImplementation(() => now);
      vi.spyOn(state, "readAllTheaters").mockImplementation(() => [owner]);
      vi.spyOn(state, "readBoard").mockImplementation(() => owner);
      vi.spyOn(state, "viewedCommodoreId").mockImplementation(() => viewed);
      vi.spyOn(state, "objectiveRecordSummaries").mockImplementation(() => summaries);
      vi.spyOn(state, "listedObjectiveSummaries").mockImplementation(() => listed);
      vi.spyOn(state, "runtimeHydration").mockImplementation(() => ready ? "ready" : "degraded");
      vi.spyOn(state, "finishedObjectivesRevision").mockImplementation(() => finishedRevision);
      vi.spyOn(state, "findAnyObjective").mockImplementation((id) => id === archived.id ? archived : null);
      vi.spyOn(fresh, "freshConversationObjectiveId").mockImplementation(() => selected);

      let previous: readonly ObjectiveCluster[] = [];
      let published: readonly ObjectiveCluster[] = [];
      let signature = "";
      const check = (step: string) => {
        const full = clustersOf(owner.objectives, new Map(summaries.map((s) => [s.id, s.activity])),
          (o) => o.commodoreId === viewed && o.id === selected, (id) => commodoreBoardOf(id, null), (id) => {
            const summary = listed.find((s) => s.id === id);
            if (!ready || !summary) return null;
            const activity = summary.ownActivity ?? summary.activity;
            return { lifecycle: activity === "ended" ? "dormant" : "live", activity };
          }, now);
        if (selected === archived.id && archived.done) {
          const { row, ...standIn } = clustersOf([archived], new Map())[0]!;
          full.push(standIn);
        }
        const nextSignature = legacySignature(full);
        const changed = signature !== nextSignature;
        if (changed) published = full;
        const actual = objectivesClusterSource.get(server);
        expect(actual !== previous, step).toBe(changed);
        expect(legacySignature(actual), step).toBe(nextSignature);
        expect(JSON.stringify(actual), step).toBe(JSON.stringify(published));
        expect(objectivesClusterSource.get(server), step).toBe(actual);
        signature = nextSignature;
        previous = actual;
        return actual;
      };
      const update = (step: string, patch: Partial<Objective>) => {
        current = { ...current, ...patch };
        owner = { ...owner, objectives: [current, other] };
        return check(step);
      };
      const initial = check("initial");
      summaries = [...listed, { ...listed[0]!, id: "unrelated" }];
      check("unrelated describe");
      update("memo", { note: "updated" });
      update("activity timestamp alone", { boardUpdatedAt: now - 27 * 60_000 });
      selected = other.id;
      check("publish pending timestamp with selection");
      selected = null;
      check("clear selection");
      const beforeTitle = previous;
      expect(update("title", { title: "Changed" })[1]).toBe(beforeTitle[1]);
      expect(previous[0]).not.toBe(initial[0]);
      const [first, second, third] = base.missions;
      update("mission", { missions: [{ ...first!, text: "Investigate" }, second!, third!] });
      update("prerequisites", { missions: [current.missions[0]!, { ...second!, prerequisites: [] }, third!] });
      update("member order", { members: [...base.members].reverse() });
      update("failure", { members: [{ ...base.members[1]!, failure: { error: "rate_limit", consecutiveFailures: 1 } }, base.members[0]!] });
      update("acknowledge", { members: base.members });
      update("today", { today: true });
      update("clear today", { today: false });
      now += 5 * 60_000;
      check("stall tick");
      update("due", { dueDate: localTodayIso(now) });
      now += 5 * 60_000;
      check("local midnight");
      update("recent action", { actions: [{ id: "edit", at: now - 4 * 60_000, by: "human", kind: "edit" }] });
      now += 60_000;
      notify();
      check("action age changes within one tick");
      ready = false;
      check("untrusted observations");
      ready = true;
      check("hydrated");
      summaries = listed = listed.map((s, i) => i === 0 ? { ...s, ownActivity: "running" } : s);
      check("commander own activity");
      summaries = listed = listed.map((s, i) => i === 0 ? { ...s, ownActivity: "idle" } : i === 1 ? { ...s, activity: "awaiting" } : s);
      check("member awaits input");
      listed = listed.slice(0, 1);
      summaries = [...summaries];
      check("describe only members");
      summaries = listed;
      check("missing members");
      owner = { ...owner, launchAvailable: false };
      check("launch unavailable");
      selected = current.id;
      check("selected");
      viewed = "another";
      check("view switch");
      active = true;
      notify();
      check("board enabled");
      stalled = [base.id];
      notify();
      check("board stalled");
      alias = "Atlas";
      notify();
      check("alias");
      notify();
      check("unrelated revision");
      update("review", { awaitingReview: true });
      update("complete", { awaitingReview: false, done: { at: now } });
      update("completion timestamp alone", { done: { at: now + 1 } });
      owner = { ...owner, objectives: [other, current] };
      check("reorder");
      selected = archived.id;
      check("archived conversation");
      archived = { ...archived, title: "Renamed archive" };
      finishedRevision++;
      check("finished revision");
      selected = null;
      check("close archive");
    } finally {
      vi.restoreAllMocks();
      dispose();
      unbind();
      server.dispose();
    }
  });

  it("retains a fetched incomplete archived objective on its own machine across finished-list reloads and reconciles it on reconnect", async () => {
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
    const connection = createFakeServerConnection({
      id: "ssh", kind: "remote", accessPath: "ssh", status: "open",
      onRequest: (path, init) => {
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
    });
    const storage = bindTestStorage().storage;
    const lead = createServerStore({ connection: createFakeServerConnection({ id: "home", kind: "home", status: "closed" }), screenStorage: storage });
    const server = createServerStore({ connection, screenStorage: storage });
    const unbind = bindFleetForTest([lead, server]);
    ensureServerSseConnected(server);
    const dispose = installObjectiveState({ objectiveRecords: { focus: () => undefined }, rail: { open: () => undefined } } as never);
    try {
      await loadObjective(archivedIncomplete.id, server);
      await loadObjective(purgedWhileDisconnected.id, server);
      expect(findAnyObjective(archivedIncomplete.id, server)?.title).toBe("보관된 미완료 목표");
      expect(findAnyObjective(purgedWhileDisconnected.id, server)?.title).toBe("단절 중 영구 삭제된 목표");
      expect(findAnyObjective(archivedIncomplete.id, lead)).toBeNull();
      expect(serverOfObjective(archivedIncomplete.id)).toBe(server);
      expect(finishedObjectivesLoaded("comm-archive", server)).toBe(false);
      expect(finishedObjectives("comm-archive", server)).toEqual([]);

      // `/finished`는 완료 후 보관된 목표만 내려주므로 빈 배열이 와도 단건 조회해 둔 미완료 보관 목표는 유지된다.
      loadFinishedObjectives("comm-archive", server);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(finishedObjectivesLoaded("comm-archive", server)).toBe(true);
      expect(finishedObjectives("comm-archive", server)).toEqual([]);
      expect(findAnyObjective(archivedIncomplete.id, server)?.id).toBe(archivedIncomplete.id);

      // 단절 중 영구 삭제된 보관 목표는 재연결 시 제거되고, 살아 있는 미완료 보관 목표는 유지된다.
      purged = true;
      catchUpServer(server);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(findAnyObjective(purgedWhileDisconnected.id, server)).toBeNull();
      expect(findAnyObjective(archivedIncomplete.id, server)?.id).toBe(archivedIncomplete.id);

      // 실시간 영구 삭제 사건이 오면 단건 보관 캐시에서도 내려간다.
      connection.emitEvent("objective:purged", JSON.stringify({ objectiveId: archivedIncomplete.id }));
      expect(findAnyObjective(archivedIncomplete.id, server)).toBeNull();
    } finally {
      dispose();
      unbind();
      server.dispose();
      lead.dispose();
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

      const yesterdayRow = objectiveSidebarRow(makeDueObjective("obj-y", "2026-12-18"), 0, [], undefined, false, undefined, undefined, false, now);
      const todayRow = objectiveSidebarRow(makeDueObjective("obj-t", "2026-12-19"), 1, [], undefined, false, undefined, undefined, false, now);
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

      const dec18Row = objectiveSidebarRow(makeDueObjective("obj-u", "2026-12-18"), 0, [], undefined, false, undefined, undefined, false, now);
      expect(dec18Row?.due).toEqual({ date: "2026-12-18", overdue: false });
    });

    // America/Los_Angeles (UTC-8): 2026-12-19T02:30:00Z is local 2026-12-18 18:30 after UTC already rolled to 2026-12-19.
    withTimeZone("America/Los_Angeles", () => {
      const now = Date.parse("2026-12-19T02:30:00Z");
      const today = localTodayIso(now);
      expect(today).toBe("2026-12-18");
      expect(isDueDateOverdue("2026-12-18", false, today)).toBe(false);
      expect(isDueDateOverdue("2026-12-17", false, today)).toBe(true);

      const dec18Row = objectiveSidebarRow(makeDueObjective("obj-la", "2026-12-18"), 0, [], undefined, false, undefined, undefined, false, now);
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

  it("keeps archived-and-restored unstarted objectives fresh even when a dormant session record exists", () => {
    const base = OBJECTIVE_CLUSTERS_VECTOR.beforeDone;
    const restoredUnstarted: Objective = {
      ...base,
      id: "obj-restored-fresh",
      hasSession: true,
      commenced: false,
      planning: false,
      done: null,
      awaitingReview: false,
      awaitingHandoff: false,
      commander: { sessionName: "cmd-restored", started: false },
      members: [],
      missions: [],
      actions: [],
      actionCounts: {},
    };
    const [freshCluster] = clustersOf([restoredUnstarted], new Map([[restoredUnstarted.id, "ended"]]));
    expect(freshCluster?.row?.glyph).toBe("fresh");
    expect(freshCluster?.row?.fold).toEqual([restoredUnstarted.id]);

    // First turn in flight (before commander.started / commenced persist) becomes active.
    const [runningCluster] = clustersOf([restoredUnstarted], new Map([[restoredUnstarted.id, "running"]]));
    expect(runningCluster?.row?.glyph).toBeUndefined();

    // Planning, commenced, started, review, and done preserve their lifecycle states.
    expect(objectiveSidebarRow({ ...restoredUnstarted, planning: true }, 0, [], "ended", false, undefined)?.glyph).toBeUndefined();
    expect(objectiveSidebarRow({ ...restoredUnstarted, commenced: true }, 0, [], "ended", false, undefined)?.glyph).toBeUndefined();
    expect(objectiveSidebarRow({ ...restoredUnstarted, commander: { sessionName: "cmd-restored", started: true } }, 0, [], "ended", false, undefined)?.glyph).toBeUndefined();
    expect(objectiveSidebarRow({ ...restoredUnstarted, awaitingReview: true }, 0, [], "ended", false, undefined)?.glyph).toBe("review");
    expect(objectiveSidebarRow({ ...restoredUnstarted, done: { at: 2_000, by: "human" } }, 0, [], "ended", false, undefined)?.glyph).toBe("done");
  });

  it("does not mention missions when a Voyage or Swarm waits for review", () => {
    for (const language of ["ko", "en"] as const) {
      const sub = (mode: Objective["executionMode"]) => getT(language)(reviewSubKey(mode, "objectives.review.subCriteria"));
      for (const mode of ["voyage", "swarm"] as const) expect(sub(mode)).not.toMatch(/임무|mission/);
      expect(sub("members")).toMatch(/임무|mission/);
    }
  });
});
