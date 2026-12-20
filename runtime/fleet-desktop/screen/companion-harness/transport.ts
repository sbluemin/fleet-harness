import { ADMIRAL_API_PATHS, ADMIRAL_CHANNEL, type AdmiralStarState } from "@fleet-console/protocol/features/admiral/shared/contracts";
import {
  COMMODORE_ROUTES,
  type CommodoreListResponse,
  type ConsoleCommodoreSummary,
} from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import {
  COMMODORE_CHANNEL,
  EMPTY_RUN_TOTALS,
  type CommodoreAsk,
  type CommodoreRunStatus,
  type CommodoreState,
} from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import {
  OBJECTIVE_CHANNEL,
  type Objective,
} from "@fleet-console/protocol/features/objectives/shared/types";
import {
  DEFAULT_WORLD_WEATHER_MODE,
  THE_WORLD_CHANNEL,
  THE_WORLD_STATE_PATH,
  THE_WORLD_STATE_VERSION,
  sanitizeWorldWeatherMode,
  type WorldWeatherMode,
} from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import {
  AVATARS_API_PATH,
  DEFAULT_AVATAR_FUZZ,
  commodoreAvatarKey,
  isPlainMongleBaseId,
  isPromotedBaseId,
  isWorldAdmiralHat,
  type AvatarBook,
  type MongleLook,
  type WorldAdmiralHat,
} from "@fleet-console/protocol/features/workspace/shared/avatars";
import {
  APPROVAL_CHANNEL,
  APPROVAL_LIST_ROUTE,
} from "@fleet-console/protocol/foundation/approval/contract";
import { encodeConsoleEventFrame } from "@fleet-console/protocol/foundation/events/contract";
import type { CompanionHostTransport } from "@fleet-console/screen/companion";
import type { SocketLike } from "@fleet-console/screen/slots";

import type { HarnessRoster } from "./roster";

export type HarnessCommodoreStateKind =
  | "idle"
  | "working"
  | "working-edit"
  | "question"
  | "approval"
  | "both"
  | "tool-approval"
  | "error";

export interface HarnessTransportController {
  readonly transport: CompanionHostTransport;
  setAdmiral(state: AdmiralStarState | null): void;
  getAdmiralHat(): WorldAdmiralHat;
  setAdmiralHat(hat: WorldAdmiralHat): void;
  getRoster(): HarnessRoster;
  getCommodoreState(commodoreId: string): HarnessCommodoreStateKind;
  setCommodoreState(commodoreId: string, kind: HarnessCommodoreStateKind): void;
  getCommodoreGiftHat(commodoreId: string): WorldAdmiralHat | null;
  setCommodoreGiftHat(commodoreId: string, giftHat: WorldAdmiralHat | null): void;
  getWeatherMode(): WorldWeatherMode;
  setWeatherMode(mode: WorldWeatherMode): void;
  setRoster(roster: HarnessRoster): void;
  resetStates(): void;
  closeStreams(): void;
}

const OBJECTIVES_STATE_API_PATH = "/api/v1/objectives/state";
const COMMODORE_STATE_API_PATH = "/api/v1/commodore/state";
const APPROVALS_LIST_API_PATH = `/api/v1/${APPROVAL_LIST_ROUTE}`;
const GLOBAL_SETTINGS_API_PATH = "/api/v1/settings/global";

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function buildRunStatus(kind: HarnessCommodoreStateKind): CommodoreRunStatus {
  if (kind === "working") {
    // V2 안 A: step을 비워 폴백 포즈 리듬(work-think/read/edit) 순환을 검증할 수 있게 한다.
    return {
      phase: "turn",
      totals: EMPTY_RUN_TOTALS,
    };
  }
  if (kind === "working-edit") {
    return {
      phase: "turn",
      step: "edit",
      totals: EMPTY_RUN_TOTALS,
    };
  }
  if (kind === "approval" || kind === "both" || kind === "tool-approval") {
    return {
      phase: "turn",
      step: "delegate",
      totals: EMPTY_RUN_TOTALS,
    };
  }
  if (kind === "error") {
    return {
      phase: "error",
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
  if (kind === "question" || kind === "both") {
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
  giftHat: WorldAdmiralHat | null = null,
): CommodoreState {
  return {
    alias: label,
    description: { text: "", rev: 0, updatedAt: 0 },
    asks: [...asks],
    world: { giftHat },
  };
}

const DEFAULT_HOME_CONNECTION_ID = "companion-harness-local";

export function createHarnessTransport(initialRoster: HarnessRoster): HarnessTransportController {
  let roster: HarnessRoster = initialRoster;
  const states = new Map<string, HarnessCommodoreStateKind>();
  const asksByCommodore = new Map<string, readonly CommodoreAsk[]>();
  const giftHatsByCommodore = new Map<string, WorldAdmiralHat | null>();
  let weatherMode: WorldWeatherMode = DEFAULT_WORLD_WEATHER_MODE;
  let weatherUpdatedAt = Date.now();
  const eventSockets = new Set<SocketLike & { readonly connectionId: string; deliver(frame: string): void; forceClose(): void }>();
  let askSeq = 0;
  let admiral: AdmiralStarState | null = null;
  let admiralHat: WorldAdmiralHat = "admiral";
  const admiralSnapshot = () => ({
    star: { state: admiral },
    style: { tone: "amber", hat: admiralHat, cape: "starlight", trail: "stardust" },
    delegations: admiral === "attention"
      ? [{ id: "demo", commodoreId: roster.commodores[0]?.commodoreId, openAsks: [{ id: "demo-ask" }] }]
      : [],
  });

  const initRosterState = (next: HarnessRoster): void => {
    roster = next;
    states.clear();
    asksByCommodore.clear();
    giftHatsByCommodore.clear();
    for (const entry of roster.commodores) {
      states.set(entry.commodoreId, "idle");
      asksByCommodore.set(entry.commodoreId, []);
      giftHatsByCommodore.set(entry.commodoreId, null);
    }
  };

  initRosterState(initialRoster);

  const pushEvent = (eventName: string, payload: unknown, targetConnectionId = DEFAULT_HOME_CONNECTION_ID): void => {
    const frame = encodeConsoleEventFrame(eventName, payload);
    for (const sock of [...eventSockets]) {
      if (sock.connectionId !== targetConnectionId) continue;
      try {
        sock.deliver(frame);
      } catch {
        eventSockets.delete(sock);
      }
    }
  };

  const buildCommodoreList = (): CommodoreListResponse => {
    const commodores: ConsoleCommodoreSummary[] = roster.commodores.map((entry) => {
      const kind = states.get(entry.commodoreId) ?? "idle";
      const giftHat = giftHatsByCommodore.get(entry.commodoreId) ?? null;
      return {
        commodoreId: entry.commodoreId,
        alias: entry.label,
        label: entry.label,
        theaters: [],
        active: true,
        run: buildRunStatus(kind),
        world: { giftHat },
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

  const buildApprovalSnapshot = () => {
    const requests = roster.commodores
      .filter((entry) => states.get(entry.commodoreId) === "tool-approval")
      .map((entry) => ({
        id: `harness-approval-${entry.commodoreId}`,
        type: "computer.use",
        retention: "memory" as const,
        status: "pending" as const,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        payload: { commodoreId: entry.commodoreId },
      }));
    return { requests };
  };

  const buildRemoteCommodoreList = (connectionId: string): CommodoreListResponse => {
    const first = roster.commodores[0];
    if (!first) return { commodores: [], order: [] };
    return {
      commodores: [
        {
          commodoreId: first.commodoreId,
          alias: `${first.label} (${connectionId})`,
          label: `${first.label} (${connectionId})`,
          theaters: [],
          active: true,
          run: buildRunStatus("idle"),
        },
      ],
      order: [first.commodoreId],
    };
  };

  const transport: CompanionHostTransport = {
    async request(connectionId, contractPath, init) {
      const path = contractPath.split("?")[0] ?? contractPath;
      const isRemote = connectionId !== "companion-harness-local";

      if (path === COMMODORE_ROUTES.list) {
        return jsonResponse(isRemote ? buildRemoteCommodoreList(connectionId) : buildCommodoreList());
      }

      if (path === AVATARS_API_PATH) {
        return jsonResponse({ avatars: buildAvatarBook() });
      }

      if (path === THE_WORLD_STATE_PATH) {
        const mode = isRemote ? DEFAULT_WORLD_WEATHER_MODE : weatherMode;
        return jsonResponse({
          state: {
            version: THE_WORLD_STATE_VERSION,
            weatherMode: mode,
            updatedAt: weatherUpdatedAt,
          },
          persisted: !isRemote,
          updatedAt: weatherUpdatedAt,
        });
      }

      if (path === GLOBAL_SETTINGS_API_PATH) {
        return jsonResponse({ avatarFuzz: DEFAULT_AVATAR_FUZZ, experiments: { admiral: admiral !== null } });
      }

      if (path === ADMIRAL_API_PATHS.state) {
        return jsonResponse(admiralSnapshot());
      }

      if (path === APPROVALS_LIST_API_PATH) {
        return jsonResponse(isRemote ? { requests: [] } : buildApprovalSnapshot());
      }

      if (path === OBJECTIVES_STATE_API_PATH) {
        if (isRemote) return jsonResponse({ objectives: [] });
        const commodoreId = parseRequestedCommodoreId(init);
        const kind = commodoreId ? (states.get(commodoreId) ?? "idle") : "idle";
        const objectives = commodoreId && (kind === "approval" || kind === "both")
          ? [buildApprovalObjective(commodoreId)]
          : [];
        return jsonResponse({ objectives });
      }

      if (path === COMMODORE_STATE_API_PATH) {
        if (isRemote) {
          const commodoreId = parseRequestedCommodoreId(init);
          return jsonResponse({
            commodoreId: commodoreId ?? "",
            asks: { open: 0, objectives: {} },
            state: buildCommodoreState(commodoreId ?? "", []),
          });
        }
        const commodoreId = parseRequestedCommodoreId(init);
        const entry = roster.commodores.find((row) => row.commodoreId === commodoreId);
        const asks = commodoreId ? (asksByCommodore.get(commodoreId) ?? []) : [];
        const giftHat = commodoreId ? (giftHatsByCommodore.get(commodoreId) ?? null) : null;
        const openCount = asks.filter((ask) => !ask.settled).length;
        return jsonResponse({
          commodoreId: commodoreId ?? "",
          asks: { open: openCount, objectives: {} },
          state: buildCommodoreState(entry?.label ?? "", asks, giftHat),
        });
      }

      return jsonResponse({ error: `Unhandled harness contract path: ${path}` }, 404);
    },

    async openEventsSocket(connectionId) {
      let state: 0 | 1 | 2 | 3 = 1;
      const sock: SocketLike & { readonly connectionId: string; deliver(frame: string): void; forceClose(): void } = {
        connectionId,
        get readyState() {
          return state;
        },
        onmessage: null,
        onclose: null,
        onerror: null,
        send() {
          // read-only events harness socket
        },
        close(code = 1000, reason = "") {
          if (state === 3) return;
          state = 3;
          eventSockets.delete(sock);
          sock.onclose?.({ code, reason });
        },
        deliver(frame: string) {
          if (state !== 1) return;
          sock.onmessage?.({ data: frame });
        },
        forceClose() {
          if (state === 3) return;
          state = 3;
          eventSockets.delete(sock);
          sock.onclose?.({ code: 1006, reason: "" });
        },
      };
      eventSockets.add(sock);
      return sock;
    },
  };

  return {
    transport,

    setAdmiral(state) {
      const wasEnabled = admiral !== null;
      admiral = state;
      if (wasEnabled !== (state !== null)) {
        pushEvent("settings:experiments", { experiments: { admiral: state !== null } });
      } else if (state) {
        pushEvent(ADMIRAL_CHANNEL, { op: "state", state: admiralSnapshot() });
      }
    },

    getAdmiralHat() {
      return admiralHat;
    },

    setAdmiralHat(hat) {
      admiralHat = hat;
      if (admiral !== null) {
        pushEvent(ADMIRAL_CHANNEL, { op: "state", state: admiralSnapshot() });
      }
    },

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

      pushEvent(COMMODORE_CHANNEL, {
        op: "run",
        commodoreId,
        theaterIds: [],
        run: buildRunStatus(kind),
      });
      pushEvent(COMMODORE_CHANNEL, {
        op: "state",
        commodoreId,
        theaterIds: [],
        change: "asks",
        state: buildCommodoreState(entry.label, nextAsks, giftHatsByCommodore.get(commodoreId) ?? null),
      });
      if (kind === "approval" || kind === "both") {
        pushEvent(OBJECTIVE_CHANNEL, {
          op: "update",
          commodoreId,
          objectiveId: `harness-obj-${commodoreId}`,
          objective: buildApprovalObjective(commodoreId),
        });
      } else {
        pushEvent(OBJECTIVE_CHANNEL, {
          op: "remove",
          commodoreId,
          objectiveId: `harness-obj-${commodoreId}`,
        });
      }
      pushEvent(APPROVAL_CHANNEL, buildApprovalSnapshot());
    },

    getCommodoreGiftHat(commodoreId) {
      return giftHatsByCommodore.get(commodoreId) ?? null;
    },

    setCommodoreGiftHat(commodoreId, giftHat) {
      const entry = roster.commodores.find((row) => row.commodoreId === commodoreId);
      if (!entry) return;
      const sanitized: WorldAdmiralHat | null = isWorldAdmiralHat(giftHat) ? giftHat : null;
      giftHatsByCommodore.set(commodoreId, sanitized);
      pushEvent(COMMODORE_CHANNEL, {
        op: "state",
        commodoreId,
        theaterIds: [],
        change: "world",
        state: buildCommodoreState(entry.label, asksByCommodore.get(commodoreId) ?? [], sanitized),
      });
    },

    getWeatherMode() {
      return weatherMode;
    },

    setWeatherMode(mode) {
      const sanitized = sanitizeWorldWeatherMode(mode, DEFAULT_WORLD_WEATHER_MODE);
      weatherMode = sanitized;
      weatherUpdatedAt = Date.now();
      pushEvent(THE_WORLD_CHANNEL, {
        op: "state",
        state: {
          version: THE_WORLD_STATE_VERSION,
          weatherMode: sanitized,
          updatedAt: weatherUpdatedAt,
        },
        persisted: true,
        updatedAt: weatherUpdatedAt,
      });
    },

    setRoster(nextRoster) {
      initRosterState(nextRoster);
    },

    resetStates() {
      weatherMode = DEFAULT_WORLD_WEATHER_MODE;
      weatherUpdatedAt = Date.now();
      pushEvent(THE_WORLD_CHANNEL, {
        op: "state",
        state: {
          version: THE_WORLD_STATE_VERSION,
          weatherMode,
          updatedAt: weatherUpdatedAt,
        },
        persisted: true,
        updatedAt: weatherUpdatedAt,
      });
      for (const entry of roster.commodores) {
        states.set(entry.commodoreId, "idle");
        asksByCommodore.set(entry.commodoreId, []);
        giftHatsByCommodore.set(entry.commodoreId, null);
        pushEvent(COMMODORE_CHANNEL, {
          op: "run",
          commodoreId: entry.commodoreId,
          theaterIds: [],
          run: buildRunStatus("idle"),
        });
        pushEvent(COMMODORE_CHANNEL, {
          op: "state",
          commodoreId: entry.commodoreId,
          theaterIds: [],
          change: "asks",
          state: buildCommodoreState(entry.label, [], null),
        });
        pushEvent(COMMODORE_CHANNEL, {
          op: "state",
          commodoreId: entry.commodoreId,
          theaterIds: [],
          change: "world",
          state: buildCommodoreState(entry.label, [], null),
        });
        pushEvent(OBJECTIVE_CHANNEL, {
          op: "remove",
          commodoreId: entry.commodoreId,
          objectiveId: `harness-obj-${entry.commodoreId}`,
        });
      }
      pushEvent(APPROVAL_CHANNEL, { requests: [] });
    },

    closeStreams() {
      for (const sock of [...eventSockets]) {
        sock.forceClose();
      }
    },
  };
}
