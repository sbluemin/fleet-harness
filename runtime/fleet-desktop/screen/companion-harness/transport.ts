import {
  COMMODORE_ROUTES,
  type CommodoreListResponse,
  type ConsoleCommodoreSummary,
} from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import {
  COMMODORE_CHANNEL,
  EMPTY_RUN_TOTALS,
  type CommodoreAsk,
  type CommodoreEvent,
  type CommodoreRunStatus,
  type CommodoreState,
} from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import {
  OBJECTIVE_CHANNEL,
  type Objective,
} from "@fleet-console/protocol/features/objectives/shared/types";
import {
  AVATARS_API_PATH,
  DEFAULT_AVATAR_FUZZ,
  commodoreAvatarKey,
  isPlainMongleBaseId,
  isPromotedBaseId,
  type AvatarBook,
  type MongleLook,
} from "@fleet-console/protocol/features/workspace/shared/avatars";
import type { CompanionHostTransport } from "@fleet-console/screen/companion";

import type { HarnessRoster } from "./roster";

export type HarnessCommodoreStateKind = "idle" | "working" | "question" | "approval";

export interface HarnessTransportController {
  readonly transport: CompanionHostTransport;
  getRoster(): HarnessRoster;
  getCommodoreState(commodoreId: string): HarnessCommodoreStateKind;
  setCommodoreState(commodoreId: string, kind: HarnessCommodoreStateKind): void;
  setRoster(roster: HarnessRoster): void;
  resetStates(): void;
  closeStreams(): void;
}

const OBJECTIVES_EVENTS_PATH = "/api/v1/objectives/events";
const OBJECTIVES_STATE_API_PATH = "/api/v1/objectives/state";
const COMMODORE_STATE_API_PATH = "/api/v1/commodore/state";
const GLOBAL_SETTINGS_API_PATH = "/api/v1/settings/global";

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function buildRunStatus(kind: HarnessCommodoreStateKind): CommodoreRunStatus {
  if (kind === "working") {
    return {
      phase: "turn",
      step: "edit",
      totals: EMPTY_RUN_TOTALS,
    };
  }
  if (kind === "approval") {
    return {
      phase: "turn",
      step: "delegate",
      totals: EMPTY_RUN_TOTALS,
    };
  }
  return {
    phase: "idle",
    totals: EMPTY_RUN_TOTALS,
  };
}

function buildApprovalObjective(commodoreId: string): Partial<Objective> & { readonly id: string; readonly commodoreId: string } {
  return {
    id: `harness-obj-${commodoreId}`,
    commodoreId,
    theaterId: "harness-theater",
    title: "Harness approval objective",
    done: null,
    removed: null,
    archived: false,
    stoppedAt: null,
    awaitingReview: true,
    awaitingHandoff: false,
    planning: false,
    commenced: true,
    personHolds: [],
    criteriaProposals: [],
    missions: [],
  };
}

function buildOpenAsks(commodoreId: string, kind: HarnessCommodoreStateKind, seq: number): readonly CommodoreAsk[] {
  if (kind === "question") {
    return [
      {
        id: `harness-ask-question-${commodoreId}-${seq}`,
        at: Date.now(),
        reason: "Harness injected question",
        objectiveId: null,
        questions: [
          {
            id: "q1",
            text: "Confirm harness question state?",
            options: [
              { id: "yes", label: "Continue" },
              { id: "hold", label: "Hold" },
            ],
            multiSelect: false,
          },
        ],
      },
    ];
  }
  return [];
}

function buildCommodoreState(
  label: string,
  asks: readonly CommodoreAsk[],
): CommodoreState {
  return {
    alias: label,
    description: { text: "", rev: 0, updatedAt: 0 },
    asks: [...asks],
  };
}

export function createHarnessTransport(initialRoster: HarnessRoster): HarnessTransportController {
  let roster: HarnessRoster = initialRoster;
  const states = new Map<string, HarnessCommodoreStateKind>();
  const asksByCommodore = new Map<string, readonly CommodoreAsk[]>();
  const sseControllers = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const encoder = new TextEncoder();
  let askSeq = 0;

  const initRosterState = (next: HarnessRoster): void => {
    roster = next;
    states.clear();
    asksByCommodore.clear();
    for (const entry of roster.commodores) {
      states.set(entry.commodoreId, "idle");
      asksByCommodore.set(entry.commodoreId, []);
    }
  };

  initRosterState(initialRoster);

  const pushSseEvent = (eventName: string, payload: unknown): void => {
    const frame = encoder.encode(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
    for (const controller of [...sseControllers]) {
      try {
        controller.enqueue(frame);
      } catch {
        sseControllers.delete(controller);
      }
    }
  };

  const buildCommodoreList = (): CommodoreListResponse => {
    const commodores: ConsoleCommodoreSummary[] = roster.commodores.map((entry) => {
      const kind = states.get(entry.commodoreId) ?? "idle";
      return {
        commodoreId: entry.commodoreId,
        alias: entry.label,
        label: entry.label,
        theaters: [],
        active: true,
        run: buildRunStatus(kind),
      };
    });
    return {
      commodores,
      order: roster.commodores.map((entry) => entry.commodoreId),
    };
  };

  const buildAvatarBook = (): AvatarBook => {
    const avatars: Record<string, MongleLook> = {};
    for (const entry of roster.commodores) {
      const key = commodoreAvatarKey(entry.commodoreId);
      const promoted = isPromotedBaseId(entry.base);
      avatars[key] = {
        base: entry.base,
        tone: promoted ? null : entry.tone,
        origin: isPlainMongleBaseId(entry.base) ? entry.base : 1,
      };
    }
    return avatars;
  };

  const parseRequestedCommodoreId = (init?: RequestInit): string | null => {
    if (typeof init?.body !== "string") return null;
    try {
      const parsed: unknown = JSON.parse(init.body);
      if (typeof parsed === "object" && parsed !== null) {
        const raw = (parsed as Record<string, unknown>).commodoreId;
        if (typeof raw === "string") return raw;
      }
    } catch {
      return null;
    }
    return null;
  };

  const transport: CompanionHostTransport = {
    async request(_connectionId, contractPath, init) {
      const path = contractPath.split("?")[0] ?? contractPath;

      if (path === COMMODORE_ROUTES.list) {
        return jsonResponse(buildCommodoreList());
      }

      if (path === AVATARS_API_PATH) {
        return jsonResponse({ avatars: buildAvatarBook() });
      }

      if (path === GLOBAL_SETTINGS_API_PATH) {
        return jsonResponse({ avatarFuzz: DEFAULT_AVATAR_FUZZ });
      }

      if (path === OBJECTIVES_STATE_API_PATH) {
        const commodoreId = parseRequestedCommodoreId(init);
        const kind = commodoreId ? (states.get(commodoreId) ?? "idle") : "idle";
        const objectives = commodoreId && kind === "approval" ? [buildApprovalObjective(commodoreId)] : [];
        return jsonResponse({ objectives });
      }

      if (path === COMMODORE_STATE_API_PATH) {
        const commodoreId = parseRequestedCommodoreId(init);
        const entry = roster.commodores.find((row) => row.commodoreId === commodoreId);
        const asks = commodoreId ? (asksByCommodore.get(commodoreId) ?? []) : [];
        const openCount = asks.filter((ask) => !ask.settled).length;
        return jsonResponse({
          commodoreId: commodoreId ?? "",
          asks: { open: openCount, objectives: {} },
          state: buildCommodoreState(entry?.label ?? "", asks),
        });
      }

      if (path === OBJECTIVES_EVENTS_PATH) {
        let activeController: ReadableStreamDefaultController<Uint8Array> | null = null;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            activeController = controller;
            sseControllers.add(controller);
            controller.enqueue(encoder.encode(": harness-connected\n\n"));
            if (init?.signal) {
              const onAbort = (): void => {
                sseControllers.delete(controller);
                try {
                  controller.close();
                } catch {
                  // stream already closed
                }
              };
              if (init.signal.aborted) {
                onAbort();
              } else {
                init.signal.addEventListener("abort", onAbort, { once: true });
              }
            }
          },
          cancel() {
            if (activeController) {
              sseControllers.delete(activeController);
            }
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }

      return jsonResponse({ error: `Unhandled harness contract path: ${path}` }, 404);
    },
  };

  return {
    transport,

    getRoster() {
      return roster;
    },

    getCommodoreState(commodoreId) {
      return states.get(commodoreId) ?? "idle";
    },

    setCommodoreState(commodoreId, kind) {
      const entry = roster.commodores.find((row) => row.commodoreId === commodoreId);
      if (!entry) return;
      askSeq += 1;
      const nextAsks = buildOpenAsks(commodoreId, kind, askSeq);
      states.set(commodoreId, kind);
      asksByCommodore.set(commodoreId, nextAsks);

      pushSseEvent(COMMODORE_CHANNEL, {
        op: "run",
        commodoreId,
        theaterIds: [],
        run: buildRunStatus(kind),
      });
      pushSseEvent(COMMODORE_CHANNEL, {
        op: "state",
        commodoreId,
        theaterIds: [],
        change: "asks",
        state: buildCommodoreState(entry.label, nextAsks),
      });
      if (kind === "approval") {
        pushSseEvent(OBJECTIVE_CHANNEL, {
          op: "update",
          commodoreId,
          objectiveId: `harness-obj-${commodoreId}`,
          objective: buildApprovalObjective(commodoreId),
        });
      } else {
        pushSseEvent(OBJECTIVE_CHANNEL, {
          op: "remove",
          commodoreId,
          objectiveId: `harness-obj-${commodoreId}`,
        });
      }
    },

    setRoster(nextRoster) {
      initRosterState(nextRoster);
    },

    resetStates() {
      for (const entry of roster.commodores) {
        states.set(entry.commodoreId, "idle");
        asksByCommodore.set(entry.commodoreId, []);
        pushSseEvent(COMMODORE_CHANNEL, {
          op: "run",
          commodoreId: entry.commodoreId,
          theaterIds: [],
          run: buildRunStatus("idle"),
        });
        pushSseEvent(COMMODORE_CHANNEL, {
          op: "state",
          commodoreId: entry.commodoreId,
          theaterIds: [],
          change: "asks",
          state: buildCommodoreState(entry.label, []),
        });
        pushSseEvent(OBJECTIVE_CHANNEL, {
          op: "remove",
          commodoreId: entry.commodoreId,
          objectiveId: `harness-obj-${entry.commodoreId}`,
        });
      }
    },

    closeStreams() {
      for (const controller of [...sseControllers]) {
        sseControllers.delete(controller);
        try {
          controller.close();
        } catch {
          // ignore
        }
      }
    },
  };
}
