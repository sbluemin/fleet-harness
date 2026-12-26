import { useCallback, useEffect, useRef, useState } from "react";
import type { ConsoleLocale } from "@fleet-console/i18n";
import type { WorldCameraOverrideSpec } from "../activity-contract.js";
import { WorldIcon } from "../../surfaces/world-icons.js";
import { playStoneStackSound } from "./audio.js";
import {
  clampStoneTowerCount,
  createAddStoneMutation,
  getStoneTowerMilestone,
  MAX_STONE_TOWER_STONES,
  readStoneTowerCount,
  STONE_TOWER_CAMERA_OVERRIDE,
  STONE_TOWER_COMMAND_PLACE,
  STONE_TOWER_DROP_DURATION_SEC,
  type StoneTowerLocalizedText,
  type StoneTowerMutation,
  type StoneTowerMutationResult,
} from "./data.js";

function pickText(text: StoneTowerLocalizedText, locale: ConsoleLocale | undefined): string {
  return locale === "en" ? text.en : text.ko;
}

const UI_COPY = {
  title: { ko: "고산 돌탑", en: "Alpine Stone Tower" },
  subtitle: { ko: "눈 덮인 첫 굽이의 흔적", en: "A quiet trace at the alpine bend" },
  closeLabel: { ko: "닫기", en: "Close" },
  emptyCount: { ko: "아직 얹은 돌이 없어요", en: "No stones placed yet" },
  placeButton: { ko: "돌 하나 얹기", en: "Place a stone" },
  placingButton: { ko: "돌을 얹는 중…", en: "Placing stone…" },
  completeLabel: { ko: "돌탑이 고요히 완성되었어요", en: "Your cairn stands complete" },
  saveFailedNote: {
    ko: "지금은 돌을 얹지 못했어요. 잠시 뒤 다시 시도해 보세요.",
    en: "Could not place the stone just now. Feel free to try again in a moment.",
  },
  meterAria: { ko: "돌탑 높이", en: "Stone tower progress" },
} as const;

interface SilhouetteStone {
  readonly index: number;
  readonly cx: number;
  readonly cy: number;
  readonly rx: number;
  readonly ry: number;
}

/**
 * 36개 돌의 3갈래 실루엣(주탑 1..14, 서쪽 15..25, 동쪽 26..33, 머릿돌 34..36)을
 * 컴팩트한 SVG(180×92) 좌표로 미리 배치한다.
 */
function buildSilhouetteStones(): readonly SilhouetteStone[] {
  const stones: SilhouetteStone[] = [];

  // 1..14: 가운데 주탑
  let mainY = 82;
  for (let i = 0; i < 14; i += 1) {
    const t = i / 13;
    const rx = 22 * (1 - t * 0.64);
    const ry = 3.1 - t * 0.85;
    const cx = 90 + Math.sin(i * 1.9) * (1.8 * (1 - t * 0.5));
    stones.push({ index: i + 1, cx, cy: mainY, rx, ry });
    mainY -= ry * 1.62;
  }

  // 15..25: 왼쪽 동반 돌무더기
  let westY = 82;
  for (let i = 0; i < 11; i += 1) {
    const t = i / 10;
    const rx = 14.5 * (1 - t * 0.6);
    const ry = 2.65 - t * 0.65;
    const cx = 46 + Math.cos(i * 2.1) * 1.4;
    stones.push({ index: 15 + i, cx, cy: westY, rx, ry });
    westY -= ry * 1.6;
  }

  // 26..33: 오른쪽 작은 동반 돌무더기
  let eastY = 82;
  for (let i = 0; i < 8; i += 1) {
    const t = i / 7;
    const rx = 12.2 * (1 - t * 0.54);
    const ry = 2.5 - t * 0.5;
    const cx = 132 + Math.sin(i * 2.3) * 1.2;
    stones.push({ index: 26 + i, cx, cy: eastY, rx, ry });
    eastY -= ry * 1.6;
  }

  // 34..36: 세 봉우리의 꼭대기 머릿돌
  stones.push({ index: 34, cx: 132, cy: eastY - 0.5, rx: 4.8, ry: 2.1 });
  stones.push({ index: 35, cx: 46, cy: westY - 0.5, rx: 5.2, ry: 2.2 });
  stones.push({ index: 36, cx: 90, cy: mainY - 0.8, rx: 6.2, ry: 2.6 });

  return stones;
}

const SILHOUETTE_STONES: readonly SilhouetteStone[] = buildSilhouetteStones();

function StoneTowerSilhouette({
  count,
  latestIndex,
  ariaLabel,
}: {
  readonly count: number;
  readonly latestIndex: number | null;
  readonly ariaLabel: string;
}) {
  return (
    <svg
      className="the-world-stone-tower-silhouette"
      viewBox="0 0 180 92"
      role="img"
      aria-label={ariaLabel}
    >
      {/* 눈 덮인 바닥선 */}
      <path
        className="the-world-stone-tower-ground"
        d="M 16 86 Q 90 81 164 86"
        fill="none"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      {SILHOUETTE_STONES.map((stone) => {
        const placed = stone.index <= count;
        const isLatest = placed && latestIndex === stone.index;
        return (
          <ellipse
            key={stone.index}
            className={`the-world-stone-tower-pebble${placed ? " is-placed" : " is-empty"}${isLatest ? " is-latest" : ""}`}
            cx={stone.cx}
            cy={stone.cy}
            rx={stone.rx}
            ry={stone.ry}
          />
        );
      })}
    </svg>
  );
}

export interface StoneTowerOverlayProps {
  readonly count: number;
  readonly locale?: ConsoleLocale | undefined;
  readonly onPlaceStone: () => Promise<StoneTowerMutationResult> | StoneTowerMutationResult;
  readonly onClose: () => void;
  readonly reducedMotion?: boolean | undefined;
}

/**
 * 3D 돌탑을 가리지 않도록 화면 구석에 조용히 뜨는 컴팩트 오버레이.
 */
export function StoneTowerOverlay({
  count,
  locale,
  onPlaceStone,
  onClose,
  reducedMotion = false,
}: StoneTowerOverlayProps) {
  const safeCount = clampStoneTowerCount(count);
  const isComplete = safeCount >= MAX_STONE_TOWER_STONES;
  const [busy, setBusy] = useState(false);
  const [latestIndex, setLatestIndex] = useState<number | null>(null);
  const [statusError, setStatusError] = useState(false);
  const cooldownTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (cooldownTimerRef.current !== null) {
        window.clearTimeout(cooldownTimerRef.current);
        cooldownTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  const handlePlaceClick = useCallback(async () => {
    if (busy || isComplete) return;
    setBusy(true);
    setStatusError(false);

    try {
      const result = await onPlaceStone();
      if (!mountedRef.current) return;

      if (!result.applied) {
        setStatusError(true);
        setBusy(false);
        return;
      }

      const nextCount = clampStoneTowerCount(safeCount + 1);
      setLatestIndex(nextCount);
      const waitMs = reducedMotion ? 120 : Math.round(STONE_TOWER_DROP_DURATION_SEC * 1000);
      cooldownTimerRef.current = window.setTimeout(() => {
        cooldownTimerRef.current = null;
        if (mountedRef.current) setBusy(false);
      }, waitMs);
    } catch {
      if (!mountedRef.current) return;
      setStatusError(true);
      setBusy(false);
    }
  }, [busy, isComplete, onPlaceStone, reducedMotion, safeCount]);

  const milestoneText = pickText(getStoneTowerMilestone(safeCount), locale);
  const countHeading =
    safeCount === 0
      ? pickText(UI_COPY.emptyCount, locale)
      : locale === "en"
        ? `${safeCount} ${safeCount === 1 ? "stone" : "stones"} stacked`
        : `쌓은 돌 ${safeCount}개`;

  const meterAria =
    locale === "en"
      ? `${UI_COPY.meterAria.en}: ${safeCount} of ${MAX_STONE_TOWER_STONES}`
      : `${UI_COPY.meterAria.ko}: ${safeCount} / ${MAX_STONE_TOWER_STONES}`;

  return (
    <section
      className="the-world-stone-tower"
      role="dialog"
      aria-modal="false"
      aria-label={pickText(UI_COPY.title, locale)}
    >
      <header className="the-world-stone-tower-header">
        <div className="the-world-stone-tower-title-group">
          <span className="the-world-stone-tower-badge-icon" aria-hidden="true">
            <WorldIcon name="snow" size={16} tone="cerulean" />
          </span>
          <div className="the-world-stone-tower-titles">
            <h2 className="the-world-stone-tower-title">{pickText(UI_COPY.title, locale)}</h2>
            <p className="the-world-stone-tower-subtitle">{pickText(UI_COPY.subtitle, locale)}</p>
          </div>
        </div>
        <button
          type="button"
          className="the-world-stone-tower-close"
          onClick={onClose}
          aria-label={pickText(UI_COPY.closeLabel, locale)}
        >
          <WorldIcon name="close" size={14} />
        </button>
      </header>

      <div className="the-world-stone-tower-visual">
        <StoneTowerSilhouette
          count={safeCount}
          latestIndex={latestIndex}
          ariaLabel={meterAria}
        />
        <div className="the-world-stone-tower-count-row">
          <span className="the-world-stone-tower-count">{countHeading}</span>
          <span className="the-world-stone-tower-cap" aria-hidden="true">
            {safeCount} / {MAX_STONE_TOWER_STONES}
          </span>
        </div>
      </div>

      <p className="the-world-stone-tower-milestone">{milestoneText}</p>

      {statusError ? (
        <p className="the-world-stone-tower-status" role="status">
          {pickText(UI_COPY.saveFailedNote, locale)}
        </p>
      ) : null}

      <footer className="the-world-stone-tower-footer">
        {isComplete ? (
          <div className="the-world-stone-tower-complete" role="status">
            <WorldIcon name="sparkle" size={14} tone="cerulean" />
            <span>{pickText(UI_COPY.completeLabel, locale)}</span>
          </div>
        ) : (
          <button
            type="button"
            className="the-world-stone-tower-action"
            onClick={() => {
              void handlePlaceClick();
            }}
            disabled={busy}
          >
            <WorldIcon name="sparkle" size={14} />
            <span>{pickText(busy ? UI_COPY.placingButton : UI_COPY.placeButton, locale)}</span>
          </button>
        )}
      </footer>
    </section>
  );
}

/**
 * 공용 활동 틀(`WorldActivityOverlayProps`)과 1:1로 맞물리는 어댑터 타입.
 */
export interface StoneTowerFrameworkActionContext {
  readonly locale: ConsoleLocale | undefined;
  readonly storage: {
    readonly records: Readonly<Record<string, number>>;
    mutate(mutation: StoneTowerMutation): Promise<StoneTowerMutationResult>;
  };
  sendEngineCommand(command: string, payload?: unknown): void;
  setCameraOverride?: ((spec: WorldCameraOverrideSpec | null) => void) | undefined;
}

export interface StoneTowerActivityOverlayProps {
  readonly session: {
    readonly activityId: string;
    readonly spotId: string;
    readonly payload?: unknown;
  };
  readonly ctx: StoneTowerFrameworkActionContext;
  readonly onClose: () => void;
}

/**
 * 엄격 저장 규칙 준수 어댑터:
 * `storage.mutate(...)`가 `{ applied: true }`로 확정된 뒤에만 효과음·3D 낙하 애니메이션을 실행한다.
 * 실패 시 낙관적 증가나 자동 재시도를 하지 않고 서버 상태를 그대로 유지한다.
 */
export function StoneTowerActivityOverlay({ ctx, onClose }: StoneTowerActivityOverlayProps) {
  const count = readStoneTowerCount(ctx.storage.records);
  const setCameraOverrideRef = useRef(ctx.setCameraOverride);
  setCameraOverrideRef.current = ctx.setCameraOverride;

  useEffect(() => {
    setCameraOverrideRef.current?.(STONE_TOWER_CAMERA_OVERRIDE);
    return () => {
      setCameraOverrideRef.current?.(null);
    };
  }, []);

  const handlePlaceStone = useCallback(async (): Promise<StoneTowerMutationResult> => {
    const mutation = createAddStoneMutation(ctx.storage.records);
    if (!mutation) return { applied: false, reason: "record_value_cap" };
    const nextCount = mutation.recordOps[0].value;

    const result = await ctx.storage.mutate(mutation);
    if (result.applied) {
      playStoneStackSound(nextCount);
      ctx.sendEngineCommand(STONE_TOWER_COMMAND_PLACE, { count: nextCount });
    }
    return result;
  }, [ctx]);

  return (
    <StoneTowerOverlay
      count={count}
      locale={ctx.locale}
      onPlaceStone={handlePlaceStone}
      onClose={onClose}
    />
  );
}
