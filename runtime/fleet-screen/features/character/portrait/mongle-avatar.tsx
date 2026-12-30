import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";

import type { EffectiveCommodoreHat } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import { mongleBase, type MongleActivity, type MongleRole, type MongleState } from "@fleet-console/protocol/features/commodore/shared/avatars";
import type { IdentityTone } from "@fleet-console/protocol/features/commodore/shared/identity-tones";
import { ACTIVITY_CYCLE_MS, HOLD_MS, TEMPO } from "../look/mongle-palette.js";
import { mountMongle3DCanvas, updateMongle3DCanvas, type Mongle3DSpec, type MonglePlacement } from "./mongle-renderer.js";
import type { PortraitOutfit } from "./portrait-outfit.js";

/**
 * 몽글 아바타 — 사령관·지휘관·구성원·Objective 을 3D 플러시 볼류메트릭 셰이더로 그린다.
 *
 * 일반 몽글(1–15)은 사령관에게 Plush Vivid, 지휘관·구성원에게 Fleet Pastel 색감과 미니멀 눈으로,
 * 진급 퀘이커 사령관(16–18: 토리·보리·도리)은 Fleet Pastel 색감과 약모·휘장·견장·날개짓으로 렌더링한다. 역할 특징(사령관 브래스 별 배지·지휘관 안테나),
 * 10가지 상태, 작업 중 9가지 활동 소품 연기를 공용 WebGL2 렌더러(`mongle-renderer.ts`)가 수행한다.
 */

type MongleTier = "full" | "mid" | "sil" | "mini";

function mongleTier(size: number): MongleTier {
  return size >= 48 ? "full" : size >= 22 ? "mid" : size >= 13 ? "sil" : "mini";
}

const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

/** 짧은 도구 연타가 깜빡이지 않도록 현재 활동에 최소 1.2초 머문 뒤 반복 경계에서 다음 활동으로 넘긴다. */
function useSettledActivity(running: boolean, target: MongleActivity | null, tempo: number): MongleActivity | null {
  const [shown, setShown] = useState<MongleActivity | null>(() => (running ? target : null));
  const shownRef = useRef<MongleActivity | null>(shown);
  const shownAtRef = useRef<number>(now());
  const targetRef = useRef<MongleActivity | null>(target);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  targetRef.current = target;

  useEffect(() => {
    const clear = () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    if (!running) {
      clear();
      if (shownRef.current !== null) {
        shownRef.current = null;
        shownAtRef.current = now();
        setShown(null);
      }
      return;
    }

    if (shownRef.current === target) {
      clear();
      return;
    }

    if (shownRef.current === null && target !== null) {
      clear();
      shownRef.current = target;
      shownAtRef.current = now();
      setShown(target);
      return;
    }

    if (timerRef.current !== null) return;
    const cycle = ACTIVITY_CYCLE_MS[shownRef.current ?? "default"] * tempo;
    const elapsed = Math.max(HOLD_MS, now() - shownAtRef.current);
    const nextAt = shownAtRef.current + Math.ceil(elapsed / cycle) * cycle;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      shownRef.current = targetRef.current;
      shownAtRef.current = now();
      setShown(targetRef.current);
    }, Math.max(0, nextAt - now()));
  }, [running, target, tempo]);

  useEffect(() => () => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  return running ? shown : null;
}

interface MongleAvatarProps {
  /** 베이스 번호(1–15, 사령관 전용 진급은 16–18). 모르는 값은 1번으로 그린다. */
  readonly base: number;
  /** 바꾼 색. null 이면 베이스의 원래 톤이다. */
  readonly tone?: IdentityTone | null;
  readonly role: MongleRole;
  readonly state: MongleState;
  /**
   * 작업 중일 때 지금 하는 일. 모르면 null(기본 리듬)이고, 작업 중이 아니면 읽지 않는다. 바뀐 값은 바로 그리지 않고
   * 지금 동작의 반복 경계에서 넘어간다.
   */
  readonly activity?: MongleActivity | null;
  /** 사령관 모자(선물 모자 4종·모자 벗김 `"none"`·눈 산타 `"santa"`·기본 `null`). */
  readonly hat?: EffectiveCommodoreHat | null;
  /** 월드에서 입은 옷(강화와 색까지 풀어 둔 것). 머리 소품은 모자를 대신한다. */
  readonly outfit?: PortraitOutfit | undefined;
  /** 한 변(px). 사이드바 20, 대화 행 28, 오른쪽 패널 64. 크기가 연기의 단계를 정한다. */
  readonly size: number;
  readonly label: string;
  /** 감싼 요소가 이미 이 사실을 접근성 이름으로 말하는 자리 — 중복 낭독을 막는다. */
  readonly decorative?: boolean;
  readonly className?: string;
  /** 3D 진급 사령관은 모든 자리에서 모자·견장·날개짓을 함께 그린다(호출부 호환용). */
  readonly figure?: boolean;
  /** 태스크포스 묶음처럼 사령관 별 배지를 숨겨야 하는 자리. */
  readonly hideBadge?: boolean;
  /**
   * 선 자리. 대화 기록 줄마다 반복되는 발화자 표식은 `transcript` — 쉬는 동안 정지하고, 가벼운 모션에서는 작업 중·호출이
   * 아니면 정지한다. 기본은 지금 상태를 보여 주는 살아 있는 자리(`live`)다.
   */
  readonly placement?: MonglePlacement;
  /** 겹쳐 서는 자리의 작은 그림자. CSS `filter`로 얹으면 둘레가 움직이는 동안 화면을 GPU로 다시 합성하므로 그림에 담는다. */
  readonly shadow?: boolean;
}

export const MongleAvatar = memo(function MongleAvatar({
  base,
  tone = null,
  role,
  state,
  activity = null,
  hat = null,
  outfit,
  size,
  label,
  decorative = false,
  className,
  hideBadge = false,
  placement = "live",
  shadow = false,
}: MongleAvatarProps) {
  const preset = mongleBase(base);
  const tier = mongleTier(size);
  const tempo = TEMPO[preset.id - 1] ?? 1;
  const quaker = preset.quaker ?? null;
  const acting = useSettledActivity(state === "running", tier === "mini" ? null : activity, tempo);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const spec = useMemo<Mongle3DSpec>(() => ({
    baseId: preset.id,
    shape: preset.shape,
    tone: quaker ? preset.tone : (tone ?? preset.tone),
    quaker,
    role,
    state,
    activity: acting,
    hat,
    outfit,
    size,
    tempo,
    mini: tier === "mini",
    hideBadge,
    placement,
    shadow,
  }), [acting, hat, hideBadge, outfit, placement, preset.id, preset.shape, preset.tone, quaker, role, shadow, size, state, tempo, tier, tone]);

  const specRef = useRef(spec);
  specRef.current = spec;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    return mountMongle3DCanvas(canvas, specRef.current);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    updateMongle3DCanvas(canvas, spec);
  }, [spec]);

  const classes = [
    "mongle-avatar",
    `is-${state}`,
    `is-${role}`,
    `is-tone-${quaker ? preset.tone : (tone ?? preset.tone)}`,
    `is-tier-${tier}`,
    acting ? `is-act-${acting}` : null,
    className,
  ].filter(Boolean).join(" ");

  const a11y = decorative ? { "aria-hidden": true as const } : { role: "img", "aria-label": label };

  return (
    <span className={classes} style={{ "--mongle-size": `${size}px` } as CSSProperties} data-clearance={outfit?.clearance} {...a11y}>
      <canvas ref={canvasRef} />
    </span>
  );
});
