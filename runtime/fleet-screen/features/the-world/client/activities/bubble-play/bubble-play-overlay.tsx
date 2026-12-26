import { memo, useCallback, useEffect, useRef, useState } from "react";

import type { WorldActivityOverlayProps } from "../activity-contract.js";
import { WorldIcon } from "../../surfaces/world-icons.js";
import {
  BUBBLE_ITEM_ID,
  BUBBLE_MAX_COMFORT_STACK,
  BUBBLE_PLAY_COPY,
  BUBBLE_RECORD_ID,
  BUBBLE_REFILL_AMOUNT,
  formatChasingStatus,
  formatSolutionCount,
  pickBubbleText,
} from "./bubble-play-copy.js";
import type { BubbleChaseStatusSnapshot } from "./bubble-play-stage.js";
import "./bubble-play.css";

export const BubblePlayOverlay = memo(function BubblePlayOverlay({
  ctx,
  onClose,
}: WorldActivityOverlayProps) {
  const locale = ctx.locale;
  const storeSolution = ctx.storage.getItemCount(BUBBLE_ITEM_ID);
  const storeBest = ctx.storage.getRecord(BUBBLE_RECORD_ID);

  const [solutionCount, setSolutionCount] = useState<number>(storeSolution);
  const [bestPops, setBestPops] = useState<number>(storeBest);
  const [busy, setBusy] = useState(false);
  const [chaseStatus, setChaseStatus] = useState<BubbleChaseStatusSnapshot>({
    activeBubbles: 0,
    chasingCount: 0,
    poppedByMonggle: 0,
  });

  const busyRef = useRef(false);
  const mountedRef = useRef(true);
  const bestRef = useRef(bestPops);
  bestRef.current = bestPops;
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;

  useEffect(() => {
    setSolutionCount(storeSolution);
  }, [storeSolution]);

  useEffect(() => {
    setBestPops((prev) => Math.max(prev, storeBest));
  }, [storeBest]);

  useEffect(() => {
    mountedRef.current = true;
    ctxRef.current.sendEngineCommand("reset-session");
    return () => {
      mountedRef.current = false;
      ctxRef.current.sendEngineCommand("detach-ui");
    };
  }, []);

  const handlePoppedByMonggle = useCallback((totalCaught: number) => {
    if (!mountedRef.current || totalCaught <= bestRef.current) return;
    // 계약 준수: mutate가 applied: true를 돌려준 뒤에만 기록을 갱신하고 자동 재전송하지 않는다.
    void ctxRef.current.storage.mutate({
      recordOps: [{ id: BUBBLE_RECORD_ID, mode: "max", value: totalCaught }],
    }).then((res) => {
      if (!mountedRef.current) return;
      if (res.applied) {
        setBestPops(Math.max(totalCaught, ctxRef.current.storage.getRecord(BUBBLE_RECORD_ID)));
      } else {
        ctxRef.current.pushToast(BUBBLE_PLAY_COPY.saveRejected);
      }
    }).catch(() => {
      // 네트워크 오류 시 자동 재전송하지 않고 조용히 유지한다.
    });
  }, []);

  const handleRefill = useCallback(() => {
    if (busyRef.current) return;
    const current = ctxRef.current.storage.getItemCount(BUBBLE_ITEM_ID);
    const add = Math.min(BUBBLE_REFILL_AMOUNT, Math.max(0, BUBBLE_MAX_COMFORT_STACK - current));
    if (add <= 0) return;

    busyRef.current = true;
    setBusy(true);
    // 계약 준수: mutate가 applied: true를 돌려준 뒤에만 소지 수량을 반영하고 자동 재전송하지 않는다.
    void ctxRef.current.storage.mutate({
      itemDeltas: [{ id: BUBBLE_ITEM_ID, delta: add }],
    }).then((res) => {
      if (!mountedRef.current) return;
      if (res.applied) {
        setSolutionCount(ctxRef.current.storage.getItemCount(BUBBLE_ITEM_ID));
      } else {
        ctxRef.current.pushToast(BUBBLE_PLAY_COPY.capRejected);
      }
    }).catch(() => {
      // 자동 재전송 금지
    }).finally(() => {
      busyRef.current = false;
      if (mountedRef.current) setBusy(false);
    });
  }, []);

  const handleBlow = useCallback(() => {
    if (busyRef.current) return;
    const current = ctxRef.current.storage.getItemCount(BUBBLE_ITEM_ID);
    if (current <= 0) {
      handleRefill();
      return;
    }

    busyRef.current = true;
    setBusy(true);
    // 써서 없어지는 물건: 서버가 -1 소비를 applied: true로 확인한 뒤에만 방울을 분다.
    void ctxRef.current.storage.mutate({
      itemDeltas: [{ id: BUBBLE_ITEM_ID, delta: -1 }],
    }).then((res) => {
      if (!mountedRef.current) return;
      if (res.applied) {
        setSolutionCount(ctxRef.current.storage.getItemCount(BUBBLE_ITEM_ID));
        ctxRef.current.sendEngineCommand("blow", {
          locale: ctxRef.current.locale,
          onStatus: (next: BubbleChaseStatusSnapshot) => {
            if (mountedRef.current) setChaseStatus(next);
          },
          onPoppedByMonggle: handlePoppedByMonggle,
        });
      } else {
        setSolutionCount(ctxRef.current.storage.getItemCount(BUBBLE_ITEM_ID));
        ctxRef.current.pushToast(BUBBLE_PLAY_COPY.consumeRejected);
      }
    }).catch(() => {
      // 자동 재전송 금지
    }).finally(() => {
      busyRef.current = false;
      if (mountedRef.current) setBusy(false);
    });
  }, [handlePoppedByMonggle, handleRefill]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code === "Space" && !event.repeat && !event.metaKey && !event.ctrlKey && !event.altKey) {
        const target = event.target as HTMLElement | null;
        if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
        event.preventDefault();
        event.stopPropagation();
        handleBlow();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [handleBlow]);

  const isEmpty = solutionCount <= 0;
  const canRefill = solutionCount < BUBBLE_MAX_COMFORT_STACK;

  let statusText: string;
  if (chaseStatus.chasingCount > 0) {
    statusText = formatChasingStatus(chaseStatus.chasingCount, chaseStatus.poppedByMonggle, locale);
  } else if (isEmpty) {
    statusText = pickBubbleText(BUBBLE_PLAY_COPY.emptyHint, locale);
  } else if (ctx.restingMonggleCount <= 0) {
    statusText = pickBubbleText(BUBBLE_PLAY_COPY.noRestingHint, locale);
  } else {
    statusText = pickBubbleText(BUBBLE_PLAY_COPY.readyHint, locale);
  }

  return (
    <section
      className="the-world-bubble-play-hud"
      role="dialog"
      aria-label={pickBubbleText(BUBBLE_PLAY_COPY.title, locale)}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <header className="the-world-bubble-play-head">
        <div className="the-world-bubble-play-title-wrap">
          <WorldIcon name="sparkle" tone="cerulean" size={16} />
          <h3 className="the-world-bubble-play-title">{pickBubbleText(BUBBLE_PLAY_COPY.title, locale)}</h3>
        </div>
        <div className="the-world-bubble-play-badges">
          <span
            className={`the-world-bubble-play-pill${isEmpty ? " is-empty" : ""}`}
            data-testid="bubble-solution-count"
          >
            <span>{pickBubbleText(BUBBLE_PLAY_COPY.solutionLabel, locale)}</span>
            <strong>{formatSolutionCount(solutionCount, locale)}</strong>
          </span>
          {bestPops > 0 && (
            <span className="the-world-bubble-play-pill" data-testid="bubble-best-pops">
              <WorldIcon name="trophy" tone="amber" size={12} />
              <strong>{bestPops}</strong>
            </span>
          )}
        </div>
      </header>

      <p
        className={`the-world-bubble-play-status${chaseStatus.chasingCount > 0 ? " is-chasing" : ""}`}
        data-testid="bubble-chase-status"
      >
        {statusText}
      </p>

      <div className="the-world-bubble-play-actions">
        <button
          type="button"
          className="the-world-bubble-play-btn is-primary"
          disabled={busy}
          onClick={handleBlow}
          data-testid="bubble-primary-action"
        >
          {isEmpty
            ? `${pickBubbleText(BUBBLE_PLAY_COPY.refillButton, locale)} (+${BUBBLE_REFILL_AMOUNT})`
            : `${pickBubbleText(BUBBLE_PLAY_COPY.blowButton, locale)} (-1 · Space)`}
        </button>
        {!isEmpty && canRefill && (
          <button
            type="button"
            className="the-world-bubble-play-btn"
            disabled={busy}
            onClick={handleRefill}
            data-testid="bubble-refill"
          >
            +{Math.min(BUBBLE_REFILL_AMOUNT, BUBBLE_MAX_COMFORT_STACK - solutionCount)}{" "}
            {pickBubbleText(BUBBLE_PLAY_COPY.refillShort, locale)}
          </button>
        )}
        <button
          type="button"
          className="the-world-bubble-play-btn"
          onClick={onClose}
          data-testid="bubble-close"
        >
          {pickBubbleText(BUBBLE_PLAY_COPY.closeButton, locale)}
        </button>
      </div>
    </section>
  );
});
