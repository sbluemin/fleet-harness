import { encodeConsoleEventFrame } from "@fleet-console/protocol/foundation/events/contract";

import { COMPANION_SOURCE_EVENTS } from "../../../../features/companion/client/companion-admiral-source.js";
import type { CompanionHostTransport } from "../../../../features/companion/shared/companion-types.js";
import type { SocketLike } from "../../../../slots/index.js";
import type { ServerStore } from "../runtime/server-store.js";

type MutableSocket = { -readonly [Key in keyof SocketLike]: SocketLike[Key] };

/** 연결마다 하나뿐인 실시간 소식을 아바타가 읽는 소켓 모양으로 건넨다. 소켓을 새로 열지 않는다. */
function openSharedEvents(store: ServerStore): Promise<SocketLike> {
  return new Promise((resolve, reject) => {
    const stream = store.events();
    const offs: Array<() => void> = [];
    let socket: MutableSocket | null = null;
    const release = (): void => {
      for (const off of offs.splice(0)) off();
      stream.close();
    };
    const sync = (): void => {
      const state = stream.state.get();
      if (!socket) {
        if (state === "closed") {
          release();
          reject(new Error("events_unavailable"));
        } else if (state === "open") {
          const opened: MutableSocket = {
            readyState: 1,
            onmessage: null,
            onclose: null,
            onerror: null,
            send: () => undefined,
            close: () => {
              if (opened.readyState === 3) return;
              opened.readyState = 3;
              release();
            },
          };
          for (const event of COMPANION_SOURCE_EVENTS) {
            offs.push(stream.on(event, (data) => {
              opened.onmessage?.({ data: encodeConsoleEventFrame(event, JSON.parse(data)) });
            }));
          }
          socket = opened;
          resolve(opened);
        }
        return;
      }
      if (state === "open" || socket.readyState === 3) return;
      socket.readyState = 3;
      release();
      // 받은 쪽이 다시 열면 그사이의 상태도 새로 읽는다.
      socket.onclose?.({ code: 1006, reason: "events_interrupted" });
    };
    offs.push(stream.state.subscribe(sync));
    sync();
  });
}

export function createConsoleCompanionTransport(store: ServerStore): CompanionHostTransport {
  return {
    request: (_connectionId, path, init) => store.request(path, init),
    openEventsSocket: () => openSharedEvents(store),
  };
}
