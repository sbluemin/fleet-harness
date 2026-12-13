import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { WorldQuestApprovalSummary } from "../../shared/world-types.js";
import type { StandupCommodoreEntry } from "./standup-status-adapter.js";

export interface StandupSessionSummary {
  readonly checked: number;
  readonly handled: number;
  readonly deferred: number;
}

export interface StandupSessionState {
  readonly defer: (key: string) => void;
  readonly handle: (key: string) => void;
  readonly isDeferred: (key: string) => boolean;
  readonly summary: StandupSessionSummary;
  readonly reset: () => void;
}

export function standupAskKey(askId: string): string {
  return `ask:${askId}`;
}

export function standupApprovalKey(approvalId: string): string {
  return `approval:${approvalId}`;
}

export function standupReviewKey(objectiveId: string): string {
  return `review:${objectiveId}`;
}

function collectStandupItemKeys(
  entries: readonly StandupCommodoreEntry[],
  unassignedApprovals: readonly WorldQuestApprovalSummary[],
): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const entry of entries) {
    for (const askId of entry.askIds) {
      if (askId.length > 0) keys.add(standupAskKey(askId));
    }
    for (const approval of entry.pendingApprovals) {
      if (approval.id.length > 0) keys.add(standupApprovalKey(approval.id));
    }
    for (const review of entry.reviewObjectives) {
      if (review.objectiveId.length > 0) keys.add(standupReviewKey(review.objectiveId));
    }
  }
  for (const approval of unassignedApprovals) {
    if (approval.id.length > 0) keys.add(standupApprovalKey(approval.id));
  }
  return keys;
}

interface SessionSets {
  readonly checkedIds: ReadonlySet<string>;
  readonly handledKeys: ReadonlySet<string>;
  readonly deferredKeys: ReadonlySet<string>;
}

const EMPTY_SESSION_SETS: SessionSets = {
  checkedIds: new Set<string>(),
  handledKeys: new Set<string>(),
  deferredKeys: new Set<string>(),
};

/**
 * 아침 점호 세션 진행 상태(확인·처리·보류) 추적 훅.
 *
 * - `sessionOpen`이 유지되는 동안 필터 전환·재방문·대화/목표 임시 이동을 거쳐도 집계를 보존한다.
 * - `allEntries`와 `unassignedApprovals`의 실제 요청 ID(`ask:<id>`, `approval:<id>`, `review:<objectiveId>`)
 *   기준으로 보류를 연결하며 원래 요청은 건드리지 않는다.
 * - 만료·타인 처리·목록 소실을 처리로 오인하지 않도록 `handle(key)`가 성공 시 호출될 때만
 *   처리로 집계하고 같은 ID의 보류를 해제해 중복 집계를 막는다.
 */
export function useStandupSession(
  sessionOpen: boolean,
  allEntries: readonly StandupCommodoreEntry[],
  focusedCommodoreId: string | null,
  unassignedApprovals: readonly WorldQuestApprovalSummary[] = [],
): StandupSessionState {
  const currentKeys = useMemo(
    () => collectStandupItemKeys(allEntries, unassignedApprovals),
    [allEntries, unassignedApprovals],
  );
  const validCommodoreIds = useMemo(() => {
    const ids = new Set<string>();
    for (const entry of allEntries) {
      ids.add(entry.commodoreId);
    }
    return ids;
  }, [allEntries]);

  const currentKeysRef = useRef(currentKeys);
  currentKeysRef.current = currentKeys;
  const sessionOpenRef = useRef(sessionOpen);
  sessionOpenRef.current = sessionOpen;
  const focusedIdRef = useRef(focusedCommodoreId);
  focusedIdRef.current = focusedCommodoreId;
  const validCommodoreIdsRef = useRef(validCommodoreIds);
  validCommodoreIdsRef.current = validCommodoreIds;

  const [sets, setSets] = useState<SessionSets>(EMPTY_SESSION_SETS);
  const prevSessionOpenRef = useRef(false);

  useEffect(() => {
    const wasOpen = prevSessionOpenRef.current;
    prevSessionOpenRef.current = sessionOpen;

    if (!sessionOpen) {
      if (wasOpen) {
        setSets(EMPTY_SESSION_SETS);
      }
      return;
    }

    if (!wasOpen) {
      const initialChecked = new Set<string>();
      if (focusedCommodoreId && validCommodoreIds.has(focusedCommodoreId)) {
        initialChecked.add(focusedCommodoreId);
      }
      setSets({
        checkedIds: initialChecked,
        handledKeys: new Set<string>(),
        deferredKeys: new Set<string>(),
      });
      return;
    }

    if (focusedCommodoreId && validCommodoreIds.has(focusedCommodoreId)) {
      setSets((prev) => {
        if (prev.checkedIds.has(focusedCommodoreId)) return prev;
        const nextChecked = new Set(prev.checkedIds);
        nextChecked.add(focusedCommodoreId);
        return { ...prev, checkedIds: nextChecked };
      });
    }
  }, [focusedCommodoreId, sessionOpen, validCommodoreIds]);

  const defer = useCallback((key: string) => {
    if (!sessionOpenRef.current || key.length === 0) return;
    if (!currentKeysRef.current.has(key)) return;
    setSets((prev) => {
      if (prev.handledKeys.has(key) || prev.deferredKeys.has(key)) return prev;
      const nextDeferred = new Set(prev.deferredKeys);
      nextDeferred.add(key);
      return { ...prev, deferredKeys: nextDeferred };
    });
  }, []);

  const handle = useCallback((key: string) => {
    if (!sessionOpenRef.current || key.length === 0) return;
    setSets((prev) => {
      if (prev.handledKeys.has(key) && !prev.deferredKeys.has(key)) return prev;
      const nextHandled = new Set(prev.handledKeys);
      nextHandled.add(key);
      let nextDeferred = prev.deferredKeys;
      if (prev.deferredKeys.has(key)) {
        const pruned = new Set(prev.deferredKeys);
        pruned.delete(key);
        nextDeferred = pruned;
      }
      return {
        ...prev,
        handledKeys: nextHandled,
        deferredKeys: nextDeferred,
      };
    });
  }, []);

  const isDeferred = useCallback(
    (key: string) =>
      sessionOpen
      && key.length > 0
      && sets.deferredKeys.has(key)
      && !sets.handledKeys.has(key)
      && currentKeys.has(key),
    [currentKeys, sessionOpen, sets.deferredKeys, sets.handledKeys],
  );

  const reset = useCallback(() => {
    const focused = focusedIdRef.current;
    if (sessionOpenRef.current && focused && validCommodoreIdsRef.current.has(focused)) {
      setSets({
        checkedIds: new Set([focused]),
        handledKeys: new Set<string>(),
        deferredKeys: new Set<string>(),
      });
      return;
    }
    setSets(EMPTY_SESSION_SETS);
  }, []);

  const summary = useMemo<StandupSessionSummary>(() => {
    if (!sessionOpen) {
      return { checked: 0, handled: 0, deferred: 0 };
    }
    let deferred = 0;
    for (const key of sets.deferredKeys) {
      if (!sets.handledKeys.has(key) && currentKeys.has(key)) {
        deferred += 1;
      }
    }
    return {
      checked: sets.checkedIds.size,
      handled: sets.handledKeys.size,
      deferred,
    };
  }, [currentKeys, sessionOpen, sets.checkedIds, sets.deferredKeys, sets.handledKeys]);

  return useMemo<StandupSessionState>(
    () => ({
      defer,
      handle,
      isDeferred,
      summary,
      reset,
    }),
    [defer, handle, isDeferred, reset, summary],
  );
}
