import { useEffect, useState } from "react";
import { getState, subscribe as subscribeStore } from "../../../core/client/src/integration/store.js";
import { subscribeConsoleChannel } from "../../../core/client/src/integration/objective-records-sse.js";
import { requestServer } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import {
  REMOTE_PREVIEW_AFTER_PARAM,
  REMOTE_PREVIEW_AGE_HEADER,
  REMOTE_PREVIEW_FRAME_PATH,
  REMOTE_PREVIEW_INTERVAL_MS,
  REMOTE_PREVIEW_SEQ_HEADER,
  REMOTE_PREVIEW_STATE_EVENT,
  REMOTE_PREVIEW_STATE_PATH,
  REMOTE_PREVIEW_TARGET_PARAM,
  readRemotePreviewState,
} from "@fleet-console/protocol/features/computer-use/shared/remote-preview";

import type { Capture, CaptureTarget } from "./capture-types.js";

const EMPTY_CAPTURES: readonly Capture[] = [];

interface TargetEntry {
  target: CaptureTarget;
  loop: AbortController | null;
  url: string | null;
  afterSeq: number;
  lastFrameAt: number | null;
  waitingSince: number;
}

/**
 * 시간 제한(선택적으로 부모 중단 신호와 결합) `AbortSignal`을 만든다.
 * `AbortSignal.any`(iOS 17.4 미만)·`AbortSignal.timeout`(iOS 16.4 미만)이 없는 WebView에서도
 * 둘 중 먼저 끝나는 쪽에서 중단하고 `dispose()`로 타이머·리스너를 정리한다.
 */
function createRequestSignal(
  timeoutMs: number,
  parent?: AbortSignal,
): { readonly signal: AbortSignal; readonly dispose: () => void } {
  const hasTimeout = typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function";
  const hasAny = typeof AbortSignal !== "undefined" && typeof AbortSignal.any === "function";
  if (!parent && hasTimeout) {
    return { signal: AbortSignal.timeout(timeoutMs), dispose: () => undefined };
  }
  if (parent && hasTimeout && hasAny) {
    return { signal: AbortSignal.any([parent, AbortSignal.timeout(timeoutMs)]), dispose: () => undefined };
  }
  const controller = new AbortController();
  if (parent?.aborted) {
    controller.abort(parent.reason);
    return { signal: controller.signal, dispose: () => undefined };
  }
  let timer: ReturnType<typeof setTimeout> | null = null;
  const onParentAbort = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (!controller.signal.aborted) {
      controller.abort(parent?.reason);
    }
  };
  timer = setTimeout(() => {
    timer = null;
    parent?.removeEventListener("abort", onParentAbort);
    if (!controller.signal.aborted) {
      controller.abort(new DOMException("The operation timed out.", "TimeoutError"));
    }
  }, timeoutMs);
  parent?.addEventListener("abort", onParentAbort, { once: true });
  return {
    signal: controller.signal,
    dispose: () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      parent?.removeEventListener("abort", onParentAbort);
    },
  };
}

function remoteFrameUrl(targetId: string, afterSeq: number): string {
  return `${REMOTE_PREVIEW_FRAME_PATH}?${REMOTE_PREVIEW_TARGET_PARAM}=${encodeURIComponent(targetId)}&${REMOTE_PREVIEW_AFTER_PARAM}=${afterSeq}`;
}

/**
 * 원격 full 화면이 서버의 `computer-preview:state`와 대상별 long-poll로 정지 화면 목록을 받는다.
 * 각 대상(`target.id`)은 독립된 요청 루프·시퀀스·객체 URL 수명을 가져 서로 이미지를 혼입하거나 정리하지 않는다.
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

    const hideEntry = (entry: TargetEntry) => {
      if (entry.url !== null) {
        URL.revokeObjectURL(entry.url);
        entry.url = null;
      }
    };

    const resetEntry = (entry: TargetEntry) => {
      entry.loop?.abort();
      entry.loop = null;
      hideEntry(entry);
      entry.afterSeq = 0;
      entry.lastFrameAt = null;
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
            url: entry.url,
            lastFrameAt: entry.lastFrameAt,
            waitingSince: entry.waitingSince,
            off: !sending,
          },
        });
      }
      setCaptures(next);
    };

    const pause = (signal: AbortSignal) => new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, REMOTE_PREVIEW_INTERVAL_MS);
      signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
    });

    const runEntry = async (entry: TargetEntry, signal: AbortSignal) => {
      const targetId = entry.target.id;
      while (!signal.aborted && !disposed && entries.get(targetId) === entry) {
        let response: Response;
        try {
          response = await requestServer(remoteFrameUrl(targetId, entry.afterSeq), { cache: "no-store", signal }, originServer);
        } catch {
          // 네트워크 지연·끊김 — 이 대상의 마지막 이미지는 그대로 두고 경과 시간으로 알린다.
          if (signal.aborted || disposed || entries.get(targetId) !== entry) return;
          await pause(signal);
          continue;
        }
        if (signal.aborted || disposed || entries.get(targetId) !== entry) return;
        if (response.status === 200) {
          const seq = Number(response.headers.get(REMOTE_PREVIEW_SEQ_HEADER));
          const age = Number(response.headers.get(REMOTE_PREVIEW_AGE_HEADER));
          let blob: Blob;
          try { blob = await response.blob(); } catch { continue; }
          if (signal.aborted || disposed || entries.get(targetId) !== entry) return;
          hideEntry(entry);
          entry.url = URL.createObjectURL(blob);
          if (Number.isFinite(seq) && seq > entry.afterSeq) entry.afterSeq = seq;
          entry.lastFrameAt = Date.now() - (Number.isFinite(age) && age > 0 ? age : 0);
          publish();
          continue;
        }
        if (response.status === 204) continue;
        // 거부(401·403·409 등)는 이 대상의 이전 이미지만 바로 가린다. 꺼졌다는 판단은 서버 상태(`sending: false`)로만 한다.
        hideEntry(entry);
        publish();
        await pause(signal);
      }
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
      const toStart: TargetEntry[] = [];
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
            // 복원 — 최소화 동안은 새 장이 없었다. 그 공백을 지연으로 세지 않고 다시 기다리기 시작한 때부터 센다.
            existing.lastFrameAt = null;
            existing.waitingSince = Date.now();
          } else if (nextTarget.minimized === true && existing.target.minimized !== true) {
            hideEntry(existing);
          }
          existing.target = nextTarget;
          if (sending && existing.loop === null) toStart.push(existing);
          ordered.set(rawTarget.id, existing);
        } else {
          const entry: TargetEntry = {
            target: nextTarget,
            loop: null,
            url: null,
            afterSeq: 0,
            lastFrameAt: null,
            waitingSince: Date.now(),
          };
          if (sending) toStart.push(entry);
          ordered.set(rawTarget.id, entry);
        }
      }
      entries = ordered;
      for (const entry of toStart) {
        entry.loop = new AbortController();
        void runEntry(entry, entry.loop.signal);
      }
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
      // 끊기면 다시 붙을 때 서버가 지금 상태를 다시 보낸다. 그 사이 낡은 이미지를 남기지 않는다.
      clearAll();
      publish();
    };
    const unsubscribeConnection = subscribeStore(releaseOffline);

    return () => {
      disposed = true;
      initial.abort();
      clearAll();
      unsubscribe();
      unsubscribeConnection();
      setCaptures(EMPTY_CAPTURES);
    };
  }, [activeServer, resolvedConnectionId, serverCanFetch]);

  return captures;
}
