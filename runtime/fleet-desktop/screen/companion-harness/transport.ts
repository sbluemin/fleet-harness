import { ADMIRAL_API_PATHS, ADMIRAL_CHANNEL, type AdmiralStarState } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { DEFAULT_AVATAR_FUZZ, type WorldAdmiralHat } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { encodeConsoleEventFrame } from "@fleet-console/protocol/foundation/events/contract";
import type { CompanionHostTransport } from "@fleet-console/screen/companion";
import type { SocketLike } from "@fleet-console/screen/slots";

export const HARNESS_HOME_CONNECTION_ID = "companion-harness-local";

export interface HarnessTransportController {
  readonly transport: CompanionHostTransport;
  /** null이면 홈 서버의 제독 실험을 끈다. */
  setAdmiral(state: AdmiralStarState | null): void;
  setAdmiralHat(hat: WorldAdmiralHat): void;
  closeStreams(): void;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json" } });
}

/** 홈 서버만 제독을 바꾼다. 다른 연결의 제독은 늘 일하는 중이어서, 바탕화면에 나오면 바로 드러난다. */
export function createHarnessTransport(): HarnessTransportController {
  const sockets = new Set<{ readonly connectionId: string; readonly socket: SocketLike }>();
  let star: AdmiralStarState | null = "idle";
  let hat: WorldAdmiralHat = "admiral";

  const snapshot = (connectionId: string) => {
    const state = connectionId === HARNESS_HOME_CONNECTION_ID ? star ?? "idle" : "working";
    return {
      star: { state },
      style: { tone: "amber", hat, cape: "starlight", trail: "stardust" },
      delegations: state === "attention"
        ? [{ id: "demo", commodoreId: "demo-commodore", openAsks: [{ id: "demo-ask" }] }]
        : [],
    };
  };
  const push = (event: string, payload: unknown): void => {
    for (const { connectionId, socket } of sockets) {
      if (connectionId === HARNESS_HOME_CONNECTION_ID) socket.onmessage?.({ data: encodeConsoleEventFrame(event, payload) });
    }
  };
  const pushState = (): void => push(ADMIRAL_CHANNEL, { op: "state", state: snapshot(HARNESS_HOME_CONNECTION_ID) });

  return {
    transport: {
      async request(connectionId, contractPath) {
        if (contractPath === "/api/v1/settings/global") {
          const admiral = connectionId !== HARNESS_HOME_CONNECTION_ID || star !== null;
          return jsonResponse({ avatarFuzz: DEFAULT_AVATAR_FUZZ, experiments: { admiral } });
        }
        if (contractPath === ADMIRAL_API_PATHS.state) return jsonResponse(snapshot(connectionId));
        return jsonResponse({ error: `Unhandled harness contract path: ${contractPath}` }, 404);
      },
      async openEventsSocket(connectionId) {
        let readyState: SocketLike["readyState"] = 1;
        const socket: SocketLike = {
          get readyState() {
            return readyState;
          },
          onmessage: null,
          onclose: null,
          onerror: null,
          send() {},
          close(code = 1000, reason = "") {
            if (readyState === 3) return;
            readyState = 3;
            sockets.delete(entry);
            socket.onclose?.({ code, reason });
          },
        };
        const entry = { connectionId, socket };
        sockets.add(entry);
        return socket;
      },
    },
    setAdmiral(next) {
      const toggled = (star === null) !== (next === null);
      star = next;
      if (toggled) push("settings:experiments", { experiments: { admiral: next !== null } });
      if (next !== null) pushState();
    },
    setAdmiralHat(next) {
      hat = next;
      if (star !== null) pushState();
    },
    closeStreams() {
      for (const { socket } of [...sockets]) socket.close(1006);
    },
  };
}
