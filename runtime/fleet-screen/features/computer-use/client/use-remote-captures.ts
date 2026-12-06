import { createRequestSignal } from "./capture-request-signal.js";
import { useEffect, useState } from "react";
import { getState, subscribe as subscribeStore } from "../../../core/client/src/integration/store.js";
import { subscribeConsoleChannel } from "../../../core/client/src/integration/objective-records-sse.js";
import { requestServer } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import {
  REMOTE_PREVIEW_STALE_MS,
  REMOTE_PREVIEW_STATE_EVENT,
  REMOTE_PREVIEW_STATE_PATH,
  readRemotePreviewState,
} from "@fleet-console/protocol/features/computer-use/shared/remote-preview";
import {
  createRemoteStreamClient,
  type RemoteStreamClient,
  type RemoteStreamTargetSession,
} from "../../../foundation/remote-stream/index.js";

import type { Capture, CaptureTarget } from "./capture-types.js";

const EMPTY_CAPTURES: readonly Capture[] = [];

interface TargetEntry {
  target: CaptureTarget;
  session: RemoteStreamTargetSession | null;
  unsubscribeSession: (() => void) | null;
  hasFrame: boolean;
  lastFrameAt: number | null;
  lastFrameEpoch: number;
  lastFrameSeq: number;
  waitingSince: number;
}

/**
 * 원격 full 화면이 서버의 `computer-preview:state`와 공용 바이너리 WS 수신기(`@fleet-console/screen/remote-stream`)로
 * 다중 창 미리보기 목록을 받는다.
 * 각 대상(`target.id`)은 단일 WS 위에서 독립된 세션·디코더·세대를 유지해 서로 프레임을 혼입하지 않는다.
 */
export function useRemoteCaptures(
  activeServer: ServerStore | null,
  resolvedConnectionId: string | null,
  serverCanFetch: boolean,
): readonly Capture[] {
  const [captures, setCaptures] = useState<readonly Capture[]>(EMPTY_CAPTURES);

  useEffect(() => {
    if (!serverCanFetch) {
      setCaptures(EMPTY_CAPTURES);
      return undefined;
    }
    const originServer = activeServer;
    let disposed = false;
    let sending = false;
    let entries = new Map<string, TargetEntry>();

    const streamClient: RemoteStreamClient | null = originServer
      ? createRemoteStreamClient({
          openSocket: async () => {
            const opened = await originServer.socket("remote-stream", {});
            return opened.socket;
          },
        })
      : null;

    const releaseEntrySession = (entry: TargetEntry) => {
      entry.unsubscribeSession?.();
      entry.unsubscribeSession = null;
      if (entry.session !== null) {
        entry.session = null;
        streamClient?.releaseTarget({ channel: "computer-use", targetId: entry.target.id });
      }
      entry.hasFrame = false;
      entry.lastFrameAt = null;
      entry.lastFrameEpoch = -1;
      entry.lastFrameSeq = 0;
    };

    const resetEntry = (entry: TargetEntry) => {
      releaseEntrySession(entry);
      entry.waitingSince = Date.now();
    };

    const clearAll = () => {
      for (const entry of entries.values()) resetEntry(entry);
      entries.clear();
    };

    const publish = () => {
      if (disposed) return;
      if (entries.size === 0) {
        setCaptures(EMPTY_CAPTURES);
        return;
      }
      const next: Capture[] = [];
      for (const entry of entries.values()) {
        next.push({
          target: entry.target,
          stream: null,
          failed: false,
          remote: {
            session: entry.session,
            hasFrame: entry.hasFrame,
            lastFrameAt: entry.lastFrameAt,
            getLastFrameAt: () => entry.lastFrameAt,
            waitingSince: entry.waitingSince,
            off: !sending,
          },
        });
      }
      setCaptures(next);
    };

    const attachEntrySession = (entry: TargetEntry) => {
      if (!streamClient || entry.session !== null || entry.target.minimized === true || !sending) return;
      const targetId = entry.target.id;
      const session = streamClient.acquireTarget({ channel: "computer-use", targetId });
      entry.session = session;
      entry.unsubscribeSession = session.subscribe((snapshot) => {
        if (disposed || entries.get(targetId) !== entry || entry.session !== session) return;
        let shouldPublish = false;
        if (snapshot.lastFrame !== null) {
          const { streamEpoch, seq, renderedAtMs } = snapshot.lastFrame;
          if (!entry.hasFrame || streamEpoch !== entry.lastFrameEpoch || seq !== entry.lastFrameSeq) {
            const wasEmpty = !entry.hasFrame;
            const prevFrameAt = entry.lastFrameAt;
            const wasStale = prevFrameAt !== null && renderedAtMs - prevFrameAt > REMOTE_PREVIEW_STALE_MS;
            entry.hasFrame = true;
            entry.lastFrameEpoch = streamEpoch;
            entry.lastFrameSeq = seq;
            entry.lastFrameAt = renderedAtMs;
            // 정상 연속 프레임은 캔버스만 갱신하고 React 상태 교체는 최초 프레임·stale 복구 전이 때만 수행한다.
            if (wasEmpty || wasStale) {
              shouldPublish = true;
            }
          }
        } else if (entry.hasFrame) {
          entry.hasFrame = false;
          entry.lastFrameAt = null;
          entry.lastFrameEpoch = -1;
          entry.lastFrameSeq = 0;
          shouldPublish = true;
        }
        if (shouldPublish) publish();
      });
    };

    const apply = (payload: unknown) => {
      if (disposed) return;
      const next = readRemotePreviewState(payload);
      sending = next.sending;
      const nextIds = new Set(next.targets.map((item) => item.id));
      for (const [id, existing] of entries) {
        if (!nextIds.has(id)) {
          resetEntry(existing);
          entries.delete(id);
        }
      }
      const ordered = new Map<string, TargetEntry>();
      for (const rawTarget of next.targets) {
        const nextTarget: CaptureTarget = {
          id: rawTarget.id,
          ownerKind: rawTarget.ownerKind,
          objectiveId: rawTarget.objectiveId,
          commodoreId: rawTarget.commodoreId,
          actor: rawTarget.actor,
          title: "",
          ...(rawTarget.minimized ? { minimized: true } : {}),
        };
        const existing = entries.get(rawTarget.id);
        if (existing) {
          if (!sending) {
            resetEntry(existing);
          } else if (existing.target.minimized === true && nextTarget.minimized !== true) {
            // 복원 — 최소화 동안은 새 프레임이 없었다. 그 공백을 지연으로 세지 않고 다시 기다리기 시작한 때부터 센다.
            existing.lastFrameAt = null;
            existing.waitingSince = Date.now();
          } else if (nextTarget.minimized === true && existing.target.minimized !== true) {
            releaseEntrySession(existing);
          }
          existing.target = nextTarget;
          if (sending && nextTarget.minimized !== true && existing.session === null) {
            attachEntrySession(existing);
          }
          ordered.set(rawTarget.id, existing);
        } else {
          const entry: TargetEntry = {
            target: nextTarget,
            session: null,
            unsubscribeSession: null,
            hasFrame: false,
            lastFrameAt: null,
            lastFrameEpoch: -1,
            lastFrameSeq: 0,
            waitingSince: Date.now(),
          };
          ordered.set(rawTarget.id, entry);
          if (sending && nextTarget.minimized !== true) {
            attachEntrySession(entry);
          }
        }
      }
      entries = ordered;
      publish();
    };

    // 스트림이 먼저 말을 걸었는가. 늦게 돌아온 1회 조회가 더 새 상태를 되돌리지 않게 한다.
    let streamed = false;
    const unsubscribe = subscribeConsoleChannel(REMOTE_PREVIEW_STATE_EVENT, (payload) => {
      streamed = true;
      apply(payload);
    });

    // 채널은 지난 프레임을 다시 보내지 않는다 — 핸드셰이크 뒤에 붙은 화면이 진행 중인 사용을 놓치지 않게 1회 읽는다.
    // 원격 full이 아니면(로컬 화면 404, monitoring 403) 아무것도 하지 않는다.
    const initial = new AbortController();
    const initialRequest = createRequestSignal(3000, initial.signal);
    void requestServer(REMOTE_PREVIEW_STATE_PATH, { cache: "no-store", signal: initialRequest.signal }, originServer)
      .then(async (response) => {
        if (!response.ok) return;
        const body: unknown = await response.json();
        if (!streamed && !disposed && !initial.signal.aborted) apply(body);
      })
      .catch(() => undefined)
      .finally(initialRequest.dispose);

    const releaseOffline = () => {
      if (getState().connection !== "offline") return;
      initial.abort();
      if (entries.size === 0) return;
      // 끊기면 다시 붙을 때 서버가 지금 상태를 다시 보낸다. 그 사이 낡은 화면을 남기지 않는다.
      clearAll();
      publish();
    };
    const unsubscribeConnection = subscribeStore(releaseOffline);

    return () => {
      disposed = true;
      initial.abort();
      clearAll();
      streamClient?.dispose();
      unsubscribe();
      unsubscribeConnection();
      setCaptures(EMPTY_CAPTURES);
    };
  }, [activeServer, resolvedConnectionId, serverCanFetch]);

  return captures;
}
