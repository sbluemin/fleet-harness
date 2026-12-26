import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { CompanionFinishedWork } from "../shared/companion-types.js";

const TEXT_MS = 8_000;
/** 커서가 글 위에 머무는 동안에는 이 간격으로 떠났는지 다시 본다. */
const HOVER_RECHECK_MS = 300;
/** 채팅 밖에서 위임이 많이 끝나면 여기까지만 하나씩 말하고, 나머지는 표시 하나로 남긴다. */
const MAX_IN_TURN = 3;

export interface FinishedWorkView {
  /** 지금 이름과 결과를 보여 줄 일. */
  readonly current: CompanionFinishedWork | null;
  /** 글이 지나간 뒤 표시를 누르면 열 일. */
  readonly passed: CompanionFinishedWork | null;
  add(work: CompanionFinishedWork, live: boolean): void;
  /** 사람이 지금 글을 봤다. 이 글은 지나간 뒤 표시를 남기지 않는다. */
  markSeen(): void;
  /** 이 일을 골라 열었다. 나머지는 차례를 기다린다. */
  open(work: CompanionFinishedWork): void;
  /** 채팅을 열었거나 다른 곳에서 확인했다. */
  clear(): void;
}

/**
 * 끝난 일을 하나씩 차례로 말한다. 채팅이 닫혀 있을 때만 보지 못한 일에 표시 하나를 남긴다.
 * `held`이면 설 자리가 날 때까지 차례를 미룬다.
 */
export function useFinishedWork({ visible, inChat, held, isPointerOnText }: {
  readonly visible: boolean;
  readonly inChat: boolean;
  readonly held: boolean;
  readonly isPointerOnText: () => boolean;
}): FinishedWorkView {
  const [queue, setQueue] = useState<readonly CompanionFinishedWork[]>([]);
  const [passed, setPassed] = useState<CompanionFinishedWork | null>(null);
  const seen = useRef(false);
  const latest = useRef({ visible, inChat, isPointerOnText });
  latest.current = { visible, inChat, isPointerOnText };
  const queueRef = useRef(queue);

  const replaceQueue = useCallback((next: readonly CompanionFinishedWork[]): void => {
    queueRef.current = next;
    setQueue(next);
  }, []);
  /** 실패는 배지가 남으므로 표시를 남기지 않는다. */
  const leaveMark = useCallback((works: readonly CompanionFinishedWork[]): void => {
    if (latest.current.inChat) return;
    // 글 없이 지나간 일이 먼저 끝난 일의 글보다 최근일 수 있어 끝난 시각으로 고른다.
    setPassed((current) => works.reduce<CompanionFinishedWork | null>(
      (latest, work) => work.failed || (latest && latest.at > work.at) ? latest : work, current,
    ));
  }, []);
  const clear = useCallback((): void => {
    if (queueRef.current.length) replaceQueue([]);
    setPassed(null);
  }, [replaceQueue]);
  const add = useCallback((work: CompanionFinishedWork, live: boolean): void => {
    if (!live || !latest.current.visible || (!latest.current.inChat && queueRef.current.length >= MAX_IN_TURN)) leaveMark([work]);
    else replaceQueue([...queueRef.current, work]);
  }, [leaveMark, replaceQueue]);
  const markSeen = useCallback((): void => { seen.current = true; }, []);
  const open = useCallback((work: CompanionFinishedWork): void => {
    replaceQueue(queueRef.current.filter((item) => item !== work));
    setPassed((left) => left === work ? null : left);
  }, [replaceQueue]);

  const current = held ? null : queue[0] ?? null;
  useEffect(() => {
    if (!current) return undefined;
    seen.current = false;
    let timer = window.setTimeout(function pass() {
      if (latest.current.isPointerOnText()) {
        seen.current = true;
        timer = window.setTimeout(pass, HOVER_RECHECK_MS);
        return;
      }
      if (!seen.current) leaveMark([current]);
      replaceQueue(queueRef.current.slice(1));
    }, TEXT_MS);
    return () => window.clearTimeout(timer);
  }, [current, leaveMark, replaceQueue]);

  // 채팅을 여닫을 때 위임 결과와 작전명 두 가지가 섞이지 않게 한다.
  useLayoutEffect(clear, [clear, inChat]);
  useEffect(() => {
    if (visible || queueRef.current.length === 0) return;
    // 숨은 동안 글만 혼자 흐르지 않게 하고, 다시 나왔을 때 표시로 알린다.
    leaveMark(queueRef.current);
    replaceQueue([]);
  }, [leaveMark, replaceQueue, visible]);

  return { current, passed, add, markSeen, open, clear };
}
