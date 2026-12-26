import { memo, useCallback, useEffect, useRef, useState } from "react";

import type { WorldActivityOverlayProps } from "../activity-contract.js";
import { WorldIcon } from "../../surfaces/world-icons.js";
import {
  formatLiveBounce,
  formatSkipCount,
  getStonePreset,
  pickText,
  STONE_SKIP_COPY,
  STONE_SKIP_PRESETS,
  STONE_SKIP_RECORD_ID,
  type StonePresetId,
} from "./stone-skip-copy.js";
import {
  buildStoneThrowPlan,
  evaluateThrowGauge,
  type StoneThrowGrade,
} from "./stone-skip-physics.js";
import "./stone-skip.css";

interface ThrowSummary {
  readonly skips: number;
  readonly grade: StoneThrowGrade;
  readonly isNewBest: boolean;
}

export const StoneSkipOverlay = memo(function StoneSkipOverlay({
  ctx,
  onClose,
}: WorldActivityOverlayProps) {
  const locale = ctx.locale;
  const [presetId, setPresetId] = useState<StonePresetId>("flat");
  const [gaugePos, setGaugePos] = useState(0.5);
  const [throwing, setThrowing] = useState(false);
  const [liveBounces, setLiveBounces] = useState(0);
  const [lastResult, setLastResult] = useState<ThrowSummary | null>(null);
  const [confirmedBest, setConfirmedBest] = useState<number>(() => ctx.storage.getRecord(STONE_SKIP_RECORD_ID));

  const gaugeRef = useRef(0.5);
  const directionRef = useRef(1);
  const throwingRef = useRef(false);
  const mountedRef = useRef(true);
  const throwTimerRef = useRef<number | null>(null);
  const presetRef = useRef<StonePresetId>(presetId);
  presetRef.current = presetId;
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;

  // 저장소에서 최신 기록이 갱신되면 동기화한다.
  const storeBest = ctx.storage.getRecord(STONE_SKIP_RECORD_ID);
  useEffect(() => {
    setConfirmedBest((prev) => Math.max(prev, storeBest));
  }, [storeBest]);

  // 오버레이가 열리면 물가 수면 구도로 카메라를 옮기고, 닫히면 즉시 해제한다.
  useEffect(() => {
    mountedRef.current = true;
    ctxRef.current.sendEngineCommand("focus", { active: true });
    return () => {
      mountedRef.current = false;
      if (throwTimerRef.current !== null) {
        window.clearTimeout(throwTimerRef.current);
        throwTimerRef.current = null;
      }
      ctxRef.current.sendEngineCommand("focus", { active: false });
    };
  }, []);

  // 타이밍 게이지 스윙 (투척 중에는 멈춰서 결과를 선명하게 보여준다)
  useEffect(() => {
    if (throwing) return;
    let rafId = 0;
    let lastTs = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0, (now - lastTs) / 1000));
      lastTs = now;
      const preset = getStonePreset(presetRef.current);
      let next = gaugeRef.current + directionRef.current * preset.gaugeSpeed * dt;
      if (next >= 1) {
        next = 1;
        directionRef.current = -1;
      } else if (next <= 0) {
        next = 0;
        directionRef.current = 1;
      }
      gaugeRef.current = next;
      setGaugePos(next);
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [throwing]);

  const handleThrow = useCallback(() => {
    if (throwingRef.current) return;
    const activePresetId = presetRef.current;
    const pos = gaugeRef.current;
    const evalResult = evaluateThrowGauge(pos, activePresetId);
    const currentBest = Math.max(confirmedBest, ctxRef.current.storage.getRecord(STONE_SKIP_RECORD_ID));
    const beatsBest = evalResult.skipCount > currentBest;

    // 3D 궤적 비행 시간을 계산해 착수 완료 시점에 UI 결과를 띄운다.
    const planPreview = buildStoneThrowPlan({
      originX: 0,
      originY: 1.5,
      originZ: 0,
      waterY: 0.36,
      gaugePos: pos,
      presetId: activePresetId,
    });
    const yawJitterNorm = (Math.random() - 0.5) * 2;

    throwingRef.current = true;
    setThrowing(true);
    setLiveBounces(0);
    setLastResult(null);
    ctxRef.current.sendEngineCommand("throw", {
      gaugePos: pos,
      presetId: activePresetId,
      yawJitterNorm,
      expectedNewBest: beatsBest,
      onBounce: (count: number) => {
        if (mountedRef.current) setLiveBounces(count);
      },
    });

    const settleMs = Math.round((planPreview.totalFlightSec + 0.22) * 1000);
    throwTimerRef.current = window.setTimeout(() => {
      throwTimerRef.current = null;
      if (!mountedRef.current) return;

      const finish = (savedNewBest: boolean) => {
        if (!mountedRef.current) return;
        setLastResult({
          skips: evalResult.skipCount,
          grade: evalResult.grade,
          isNewBest: savedNewBest,
        });
        throwingRef.current = false;
        setThrowing(false);
      };

      if (beatsBest) {
        // 계약 준수: mutate가 applied: true를 돌려준 뒤에만 새 기록을 반영하고 자동 재전송하지 않는다.
        void ctxRef.current.storage.mutate({
          recordOps: [{ id: STONE_SKIP_RECORD_ID, mode: "max", value: evalResult.skipCount }],
        }).then((res) => {
          if (!mountedRef.current) return;
          if (res.applied) {
            setConfirmedBest((prev) => Math.max(prev, evalResult.skipCount));
            finish(true);
          } else {
            ctxRef.current.pushToast(STONE_SKIP_COPY.saveRejected);
            finish(false);
          }
        }).catch(() => {
          finish(false);
        });
      } else {
        finish(false);
      }
    }, settleMs);
  }, [confirmedBest]);

  // Space 키로 즉시 던지기 (캡처 단계에서 소비해 플레이어 점프와 겹치지 않게 한다)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code === "Space" && !event.repeat && !event.metaKey && !event.ctrlKey && !event.altKey) {
        const target = event.target as HTMLElement | null;
        if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
        event.preventDefault();
        event.stopPropagation();
        handleThrow();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [handleThrow]);

  const preset = getStonePreset(presetId);
  const goodLeft = (0.5 - preset.goodHalfWidth) * 100;
  const goodWidth = preset.goodHalfWidth * 200;
  const sweetLeft = (0.5 - preset.sweetHalfWidth) * 100;
  const sweetWidth = preset.sweetHalfWidth * 200;

  const gradeCopy = lastResult
    ? lastResult.grade === "perfect"
      ? STONE_SKIP_COPY.gradePerfect
      : lastResult.grade === "good"
        ? STONE_SKIP_COPY.gradeGood
        : STONE_SKIP_COPY.gradeSoft
    : null;

  return (
    <section
      className="the-world-stone-skip-hud"
      role="dialog"
      aria-label={pickText(STONE_SKIP_COPY.title, locale)}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <header className="the-world-stone-skip-head">
        <div className="the-world-stone-skip-title-wrap">
          <WorldIcon name="sparkle" tone="teal" size={16} />
          <h3 className="the-world-stone-skip-title">{pickText(STONE_SKIP_COPY.title, locale)}</h3>
        </div>
        <span className="the-world-stone-skip-best" data-testid="stone-skip-best">
          <WorldIcon name="trophy" tone="amber" size={13} />
          <span>{pickText(STONE_SKIP_COPY.bestLabel, locale)}:</span>
          <strong>
            {confirmedBest > 0
              ? formatSkipCount(confirmedBest, locale)
              : pickText(STONE_SKIP_COPY.bestEmpty, locale)}
          </strong>
        </span>
      </header>

      <div className="the-world-stone-skip-presets" role="radiogroup" aria-label={pickText(STONE_SKIP_COPY.title, locale)}>
        {STONE_SKIP_PRESETS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="radio"
            aria-checked={presetId === item.id}
            disabled={throwing}
            className={`the-world-stone-skip-preset${presetId === item.id ? " is-active" : ""}`}
            onClick={() => setPresetId(item.id)}
            title={pickText(item.hint, locale)}
          >
            {pickText(item.label, locale)}
          </button>
        ))}
      </div>

      <div className="the-world-stone-skip-meter-wrap">
        <div className="the-world-stone-skip-meter" aria-hidden="true">
          <div
            className="the-world-stone-skip-meter-good"
            style={{ left: `${goodLeft}%`, width: `${goodWidth}%` }}
          />
          <div
            className="the-world-stone-skip-meter-sweet"
            style={{ left: `${sweetLeft}%`, width: `${sweetWidth}%` }}
          />
          <div
            className="the-world-stone-skip-meter-cursor"
            style={{ left: `${gaugePos * 100}%` }}
          />
        </div>
        <div className="the-world-stone-skip-status">
          {throwing ? (
            <span className="the-world-stone-skip-result" data-testid="stone-skip-live">
              {liveBounces > 0
                ? formatLiveBounce(liveBounces, locale)
                : pickText(STONE_SKIP_COPY.throwingButton, locale)}
            </span>
          ) : lastResult && gradeCopy ? (
            <>
              <span className="the-world-stone-skip-result" data-testid="stone-skip-last">
                {formatSkipCount(lastResult.skips, locale)} · {pickText(gradeCopy, locale)}
              </span>
              {lastResult.isNewBest && (
                <span className="the-world-stone-skip-new-best">
                  {pickText(STONE_SKIP_COPY.newRecordBadge, locale)}
                </span>
              )}
            </>
          ) : (
            <span>
              {ctx.weatherMode === "snow"
                ? pickText(STONE_SKIP_COPY.iceHint, locale)
                : pickText(STONE_SKIP_COPY.hintKey, locale)}
            </span>
          )}
        </div>
      </div>

      <div className="the-world-stone-skip-actions">
        <button
          type="button"
          className="the-world-stone-skip-btn is-primary"
          disabled={throwing}
          onClick={handleThrow}
          data-testid="stone-skip-throw"
        >
          {throwing
            ? pickText(STONE_SKIP_COPY.throwingButton, locale)
            : `${pickText(STONE_SKIP_COPY.throwButton, locale)} (Space)`}
        </button>
        <button
          type="button"
          className="the-world-stone-skip-btn"
          onClick={onClose}
          data-testid="stone-skip-close"
        >
          {pickText(STONE_SKIP_COPY.closeButton, locale)}
        </button>
      </div>
    </section>
  );
});
