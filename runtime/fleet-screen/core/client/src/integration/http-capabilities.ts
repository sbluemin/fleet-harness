import { assertObjectiveRecord, ApiError } from "../../../../features/execution/client/objective-records.js";
import { getFleetLead, requestTo, subscribeFleetLead } from "../runtime/fleet.js";
import { isServerBootAuthorized } from "../runtime/server-boot.js";
import type { ServerStore } from "../runtime/server-store.js";
import type { ServerEventStream } from "../../../../slots/index.js";
import type { ConsoleClientCapabilities } from "./client-capabilities.js";


/** `server`를 주면 그 서버에만 묶인다. 생략하면 부를 때의 함대 대표다. */
export function createClientCapabilities(
  resync: () => void = () => undefined,
  server?: ServerStore,
): Pick<ConsoleClientCapabilities, "api" | "lifecycle"> & { readonly renameObjective: ConsoleClientCapabilities["objectiveRecords"]["rename"] } {
  const disposables = new Set<() => void>();
  const target = (): ServerStore | null => server ?? getFleetLead();
  const request = (path: string, init?: RequestInit): Promise<Response> => requestTo(target(), path, init);
  return {
    api: {
      fetch: (path, init) => request(resolveApiPath(path), init).then(assertSafeResponse),
      subscribe: (path, onMessage) => {
        resolveApiPath(path);
        let disposed = false;
        let currentStream: ServerEventStream | null = null;
        let currentOff: (() => void) | null = null;

        const detach = (): void => {
          currentOff?.();
          currentOff = null;
          currentStream?.close();
          currentStream = null;
        };

        let offStatus: (() => void) | null = null;
        const attach = (): void => {
          if (disposed) return;
          detach();
          const store = target();
          if (!store || !isServerBootAuthorized(store)) return;
          const stream = store.events();
          currentStream = stream;
          currentOff = stream.on("message", (data) => {
            if (disposed || currentStream !== stream) return;
            onMessage({ data } as MessageEvent);
          });
        };
        const follow = (): void => {
          offStatus?.();
          offStatus = target()?.subscribeStatus(() => { if (currentStream === null) attach(); }) ?? null;
          attach();
        };
        const offLead = server ? null : subscribeFleetLead(follow);
        follow();
        const cleanup = () => {
          if (disposed) return;
          disposed = true;
          offLead?.();
          offStatus?.();
          detach();
        };
        disposables.add(cleanup);
        return () => {
          cleanup();
          disposables.delete(cleanup);
        };
      },
      resync,
    },
    lifecycle: {
      onDispose: (cleanup) => {
        disposables.add(cleanup);
        return () => disposables.delete(cleanup);
      },
    },
    renameObjective: async (objectiveId, title) => {
      const response = await request(`/api/v1/objectives/records/${encodeURIComponent(objectiveId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title }),
      });
      if (!response.ok) throw new ApiError(response.status, `Objective rename failed: ${response.status}`);
      const payload = await response.json() as { readonly objectiveRecord?: unknown };
      return assertObjectiveRecord(payload.objectiveRecord);
    },
  };
}


const serverApis = new WeakMap<ServerStore, ConsoleClientCapabilities["api"]>();

/** 이 서버로 보내는 요청. */
export function apiOfServer(server: ServerStore): ConsoleClientCapabilities["api"] {
  let api = serverApis.get(server);
  if (!api) {
    api = createClientCapabilities(undefined, server).api;
    serverApis.set(server, api);
  }
  return api;
}

async function assertSafeResponse(response: Response): Promise<Response> {
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new ApiError(response.status, `Plugin request failed: ${response.status}`, body);
  }
  return response;
}


function resolveApiPath(path: string): string {
  const suffix = path.startsWith("/") ? path : `/${path}`;
  if (suffix.includes("..")) throw new ApiError(400, "Invalid API path");
  return `/api/v1${suffix}`;
}
