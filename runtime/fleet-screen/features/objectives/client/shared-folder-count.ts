import { useEffect, useState } from "react";

import type { SharedFolderList } from "@fleet-console/protocol/features/objectives/shared/shared-folder";
import { OBJECTIVE_CHANNEL, type Objective, type ObjectiveEvent } from "@fleet-console/protocol/features/objectives/shared/types";
import { subscribeServerConsoleChannel, subscribeServerConsoleReconnect } from "../../../core/client/src/integration/objective-records-sse.js";
import { requestTo } from "../../../core/client/src/runtime/fleet.js";
import { useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import { isNoActiveConnectionError, type ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { sharedListUrl } from "./file-urls.js";






type Load = { readonly server: ServerStore; readonly objectiveId: string; readonly list: SharedFolderList | null; readonly failed: boolean };

function sameList(previous: SharedFolderList, next: SharedFolderList): boolean {
  return previous.truncated === next.truncated && previous.entries.length === next.entries.length
    && previous.entries.every((entry, i) => {
      const other = next.entries[i]!;
      return entry.path === other.path && entry.kind === other.kind && entry.bytes === other.bytes && entry.modifiedAt === other.modifiedAt;
    });
}

/**
 * 파일 쓰기는 보드에 기록되지 않으므로 펼칠 때와 그 목표의 실제 방송·재연결 때 다시 읽는다.
 * boardUpdatedAt 이 그대로인 방송도 있고, 같은 변경의 HTTP 응답도 목표 객체를 교체한다.
 */
export function useSharedFolder(
  objective: Objective | null,
  open: boolean,
  serverOverride?: ServerStore | null,
): { readonly list: SharedFolderList | null; readonly failed: boolean } {
  const ambient = useMachine();
  const server = serverOverride === undefined ? ambient : serverOverride;
  const objectiveId = objective?.id;
  const [load, setLoad] = useState<Load | null>(null);
  useEffect(() => {
    if (!open || !objectiveId || !server) return;
    let disposed = false;
    let displayed: SharedFolderList | null = null;
    let request: AbortController | null = null;
    let dirty = false;
    const refresh = async () => {
      if (disposed) return;
      if (request) {
        dirty = true;
        return;
      }
      do {
        request = new AbortController();
        dirty = false;
        try {
          const response = await requestTo(server, sharedListUrl(objectiveId), { signal: request.signal });
          if (!response.ok) throw new Error(`http_${response.status}`);
          const list = (await response.json()) as SharedFolderList;
          // 방송이 조회보다 잦아도 성공한 목록은 바로 보여 준다.
          if (!disposed && (!displayed || !sameList(displayed, list))) {
            displayed = list;
            setLoad({ server, objectiveId, list, failed: false });
          }
        } catch (error) {
          if (!disposed && !dirty && !isNoActiveConnectionError(error)) {
            displayed = null;
            setLoad({ server, objectiveId, list: null, failed: true });
          }
        }
        // 읽는 사이의 방송은 한 번으로 합친다. 실패한 읽기도 뒤의 갱신을 잃지 않는다.
      } while (dirty && !disposed);
      request = null;
    };
    const offUpdate = subscribeServerConsoleChannel(server, OBJECTIVE_CHANNEL, (payload) => {
      const event = payload as ObjectiveEvent | null;
      if (event?.op === "upsert" && event.objectiveId === objectiveId) void refresh();
    });
    const offReconnect = subscribeServerConsoleReconnect(server, () => { void refresh(); });
    void refresh();
    return () => {
      disposed = true;
      offUpdate();
      offReconnect();
      request?.abort();
    };
  }, [open, objectiveId, server]);
  return objectiveId && load?.objectiveId === objectiveId && load.server === server ? load : { list: null, failed: false };
}
