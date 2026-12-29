import { useId, useLayoutEffect, useRef, type MouseEventHandler, type ReactNode } from "react";

import "./tool-use-title.css";

interface WaveOriginEntry {
  originTime: number;
  activeCount: number;
  cleanupScheduled: boolean;
}

const activeWaveOrigins = new Map<string, WaveOriginEntry>();
const WAVE_ANIMATION_NAMES = new Set([
  "side-bar-title-tool-crest",
  "side-bar-title-tool-crest-text",
]);

function currentTimelineTime(): number {
  if (typeof document !== "undefined" && typeof document.timeline?.currentTime === "number") {
    return document.timeline.currentTime;
  }
  return typeof performance !== "undefined" ? performance.now() : 0;
}

function acquireWaveOrigin(key: string): number {
  const existing = activeWaveOrigins.get(key);
  if (existing) {
    existing.activeCount += 1;
    return existing.originTime;
  }
  const originTime = currentTimelineTime();
  activeWaveOrigins.set(key, { originTime, activeCount: 1, cleanupScheduled: false });
  return originTime;
}

function releaseWaveOrigin(key: string): void {
  const entry = activeWaveOrigins.get(key);
  if (!entry) return;
  entry.activeCount = Math.max(0, entry.activeCount - 1);
  if (entry.activeCount > 0 || entry.cleanupScheduled) return;
  entry.cleanupScheduled = true;
  // 같은 React 커밋 안에서 섹션 이동으로 언마운트·재마운트되는 동안은 위상을 유지하고,
  // 도구 사용이 실제로 끝났을 때만 기록을 비워 다음 시작 시 0부터 다시 흐르게 한다.
  queueMicrotask(() => {
    const latest = activeWaveOrigins.get(key);
    if (!latest) return;
    latest.cleanupScheduled = false;
    if (latest.activeCount === 0) {
      activeWaveOrigins.delete(key);
    }
  });
}

function syncWaveAnimations(crestEl: HTMLSpanElement, originTime: number): void {
  const targets: (Element | null)[] = [crestEl, crestEl.firstElementChild];
  for (const target of targets) {
    if (!target || typeof target.getAnimations !== "function") continue;
    for (const anim of target.getAnimations()) {
      const name = (anim as CSSAnimation).animationName;
      if (name && !WAVE_ANIMATION_NAMES.has(name)) continue;
      if (anim.playState === "running" || anim.pending) {
        anim.startTime = originTime;
      }
    }
  }
}

export interface SidebarToolUseTitleProps {
  readonly text: ReactNode;
  readonly toolUsing: boolean;
  readonly titleClassName: string;
  readonly boxClassName?: string;
  /** 같은 대상의 물결 위상을 DOM 이동·섹션 전환 뒤에도 이어가기 위한 식별 키. */
  readonly waveKey?: string;
  readonly onClick?: MouseEventHandler<HTMLSpanElement>;
  readonly onDoubleClick?: MouseEventHandler<HTMLSpanElement>;
  readonly onMouseDown?: MouseEventHandler<HTMLSpanElement>;
}

/**
 * 사령관·지휘관 행이 공유하는 브라우저·컴퓨터 제어 제목 표시.
 * 제어 중에는 제어 시그니처 dim→vivid 톤과 GPU 합성 물결 마루(aria-hidden 사본)를 겹쳐 긴 제목 말줄임을 유지한다.
 */
export function SidebarToolUseTitle({
  text,
  toolUsing,
  titleClassName,
  boxClassName,
  waveKey,
  onClick,
  onDoubleClick,
  onMouseDown,
}: SidebarToolUseTitleProps) {
  const fallbackId = useId();
  const effectiveWaveKey = waveKey ?? fallbackId;
  const crestRef = useRef<HTMLSpanElement | null>(null);

  useLayoutEffect(() => {
    if (!toolUsing) return undefined;
    const originTime = acquireWaveOrigin(effectiveWaveKey);
    const crestEl = crestRef.current;
    if (crestEl) {
      syncWaveAnimations(crestEl, originTime);
    }
    const handleAnimationStart = () => {
      if (crestRef.current) {
        syncWaveAnimations(crestRef.current, originTime);
      }
    };
    crestEl?.addEventListener("animationstart", handleAnimationStart);
    return () => {
      crestEl?.removeEventListener("animationstart", handleAnimationStart);
      releaseWaveOrigin(effectiveWaveKey);
    };
  }, [toolUsing, effectiveWaveKey]);

  const boxClass = [
    "side-bar-tool-title-box",
    toolUsing ? "is-tool-using" : "",
    boxClassName ?? "",
  ].filter(Boolean).join(" ");
  const textClass = ["side-bar-tool-title-text", titleClassName].filter(Boolean).join(" ");

  return (
    <span className={boxClass}>
      <span
        className={textClass}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
        onMouseDown={onMouseDown}
      >
        {text}
      </span>
      {toolUsing ? (
        <span ref={crestRef} className="side-bar-tool-title-crest" aria-hidden="true">
          <span>{text}</span>
        </span>
      ) : null}
    </span>
  );
}
