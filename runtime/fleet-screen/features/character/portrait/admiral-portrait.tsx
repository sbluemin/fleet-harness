import { useEffect, useMemo, useRef, type CSSProperties } from "react";
import type { AdmiralStarState, AdmiralStyle } from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { WorldCollection } from "@fleet-console/protocol/features/the-world/shared/world-collection";
import type { WorldOutfit } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import type { IdentityTone } from "@fleet-console/protocol/features/commodore/shared/identity-tones";
import type { AdmiralAttentionTone, AdmiralAvatarCape, AdmiralAvatarHat } from "../look/admiral-glsl.js";
import { outfitAdmiralStyle, renderOutfit } from "../props/prop-outfit.js";
import { mountAdmiral3DCanvas, updateAdmiral3DCanvas, type Admiral3DSpec } from "./admiral-renderer.js";
import { portraitClearance } from "./portrait-outfit.js";
import "./admiral-portrait.css";

export interface AdmiralPortraitProps {
  /** 작업 상태 (`idle` | `working` | `complete` | `attention`). */
  readonly state: AdmiralStarState;
  /** 작업 중 세부 활동(선택). `working` 상태에서 고개·팔 리듬에 반영된다. */
  readonly activity?: string | null;
  /** `attention` 상태에서 경고(`warn`) vs 오류(`coral`) 주의 후광 구분. 기본값 `"warn"`. */
  readonly attentionTone?: AdmiralAttentionTone;
  /** 한 변(px). 사이드바 20, 카드레일 26, 앵커 40~44, 상단 아바타 헤더 80 등. 기본값 40. */
  readonly size?: number;
  /** 모자 종류. 생략 시 `style`의 `hat`을 따른다. */
  readonly hat?: AdmiralAvatarHat;
  /** 별빛 본체 톤. 생략 시 `style`의 `tone`을 따른다. */
  readonly tone?: IdentityTone;
  /** 망토 종류. 생략 시 `style`의 `cape`를 따른다. */
  readonly cape?: AdmiralAvatarCape;
  /** 접근성 이름. `decorative`가 아니면 `role="img"`와 `aria-label`로 노출한다. */
  readonly label?: string;
  /** 감싼 버튼 등이 이미 접근성 이름을 제공하면 `true`로 중복 낭독을 막는다. */
  readonly decorative?: boolean;
  readonly testId?: string;
  readonly className?: string;
}

/**
 * 제독의 작은 아바타. 상태, 스타일, 입은 옷을 받아 그리기만 한다. 서버에서 읽는 일은 `admiral/client/admiral-avatar.tsx`가 한다.
 *
 * 공용 오프스크린 WebGL2 렌더러(`admiral-renderer.ts`)를 여러 크기의 인스턴스가 함께 쓴다.
 * 렌더러 소유 관찰 속성(`data-star-trick`, `data-star-trick-count`, `data-star-renderer`,
 * `data-star-phase`, `data-star-motion`, `data-star-frames`)은 React 리렌더와 충돌하지 않도록
 * 렌더러가 상태·트릭 전환 시점에만 갱신한다.
 */
export function AdmiralPortrait({
  style: sharedStyle,
  worn,
  collection,
  state,
  activity = null,
  attentionTone = "warn",
  size = 40,
  hat,
  tone,
  cape,
  label,
  decorative,
  testId = "admiral-avatar",
  className,
}: AdmiralPortraitProps & {
  readonly style: AdmiralStyle;
  /** `null`이면 입은 옷을 아직 모른다. */
  readonly worn: WorldOutfit | null | undefined;
  readonly collection: WorldCollection | undefined;
}) {
  const outfit = useMemo(() => worn && renderOutfit(worn, collection), [worn, collection]);
  const dressed = outfitAdmiralStyle(sharedStyle, worn);
  const resolvedHat = hat ?? dressed.hat;
  const resolvedTone = tone ?? sharedStyle.tone;
  const resolvedCape = cape ?? dressed.cape;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const spec = useMemo<Admiral3DSpec>(() => ({
    state,
    activity,
    attentionTone,
    hat: resolvedHat,
    tone: resolvedTone,
    cape: resolvedCape,
    size,
    outfit: outfit ?? undefined,
    awaitingWardrobe: outfit === null,
  }), [outfit, activity, attentionTone, resolvedCape, resolvedHat, resolvedTone, size, state]);

  const specRef = useRef(spec);
  specRef.current = spec;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    return mountAdmiral3DCanvas(canvas, specRef.current);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    updateAdmiral3DCanvas(canvas, spec);
  }, [spec]);

  const classes = [
    "admiral-avatar",
    `is-${state}`,
    state === "attention" && attentionTone === "coral" ? "is-coral" : null,
    className,
  ].filter(Boolean).join(" ");

  const isDecorative = decorative ?? !label;
  const a11y = isDecorative ? { "aria-hidden": true as const } : { role: "img", "aria-label": label ?? "Admiral" };
  const style = { "--admiral-size": `${size}px` } as CSSProperties;

  return (
    <span
      className={classes}
      style={style}
      data-testid={testId}
      data-admiral-avatar="3d"
      data-star-state={state}
      data-star-hat={resolvedHat}
      data-star-tone={resolvedTone}
      data-star-cape={resolvedCape}
      data-star-attention-tone={state === "attention" ? attentionTone : undefined}
      {...a11y}
    >
      <span className="admiral-avatar-ink" data-clearance={portraitClearance(outfit)}><canvas ref={canvasRef} /></span>
    </span>
  );
}
