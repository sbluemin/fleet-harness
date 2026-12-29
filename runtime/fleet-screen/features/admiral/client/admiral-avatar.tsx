import { useEffect, useMemo, useRef, type CSSProperties } from "react";
import type { AdmiralStarState } from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import {
  mountAdmiral3DCanvas,
  updateAdmiral3DCanvas,
  type Admiral3DSpec,
} from "../../character/portrait/admiral-renderer.js";
import type {
  AdmiralAttentionTone,
  AdmiralAvatarCape,
  AdmiralAvatarHat,
  AdmiralStarTrick,
} from "../../character/look/admiral-glsl.js";
import { renderOutfit } from "../../character/props/prop-outfit.js";
import { useAdmiralOutfit, useServerAdmiralOutfit, useWorldCollection } from "../../the-world/client/world-store.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { useAdmiralStyle, useServerAdmiralStyle } from "./admiral-state.js";
import "./admiral-avatar.css";

export type { AdmiralAttentionTone, AdmiralAvatarCape, AdmiralAvatarHat, AdmiralStarTrick };

export interface AdmiralAvatarProps {
  /** 작업 상태 (`idle` | `working` | `complete` | `attention`). */
  readonly state: AdmiralStarState;
  /** 작업 중 세부 활동(선택). `working` 상태에서 고개·팔 리듬에 반영된다. */
  readonly activity?: string | null;
  /** `attention` 상태에서 경고(`warn`) vs 오류(`coral`) 주의 후광 구분. 기본값 `"warn"`. */
  readonly attentionTone?: AdmiralAttentionTone;
  /** 한 변(px). 사이드바 20, 카드레일 26, 앵커 40~44, 상단 아바타 헤더 80 등. 기본값 40. */
  readonly size?: number;
  /** 모자 종류. 생략 시 공유 제독 스타일 스토어의 `hat`을 따른다. */
  readonly hat?: AdmiralAvatarHat;
  /** 별빛 본체 톤. 생략 시 공유 제독 스타일 스토어의 `tone`을 따른다. */
  readonly tone?: IdentityTone;
  /** 망토 종류. 생략 시 공유 제독 스타일 스토어의 `cape`를 따른다. */
  readonly cape?: AdmiralAvatarCape;
  /** 접근성 이름. `decorative`가 아니면 `role="img"`와 `aria-label`로 노출한다. */
  readonly label?: string;
  /** 감싼 버튼 등이 이미 접근성 이름을 제공하면 `true`로 중복 낭독을 막는다. */
  readonly decorative?: boolean;
  readonly testId?: string;
  readonly className?: string;
}

/**
 * 더 월드 3D 별빛 요정(`ACTOR_KIND == 2`) + 공유 제독 스타일(5종 모자 · 8종 톤 · 5종 망토) Admiral 아바타.
 *
 * 공용 오프스크린 WebGL2 렌더러(`admiral-3d-renderer.ts`)를 공유해 사이드바·카드레일·상단 헤더 등
 * 여러 크기의 인스턴스를 효율적으로 복사 렌더링하며, 작업 4상태 모션과 대기 중 랜덤 역동 트릭 5종을 재생한다.
 * `hat`, `tone`, `cape` prop을 생략하면 공유 제독 스타일 스토어를 실시간 구독하고, 명시적 prop 전달 시 override를 존중한다.
 * 렌더러 소유 관찰 속성(`data-star-trick`, `data-star-trick-count`, `data-star-renderer`,
 * `data-star-phase`, `data-star-motion`, `data-star-frames`)은 React 리렌더와 충돌하지 않도록
 * 렌더러가 상태·트릭 전환 시점에만 갱신한다.
 */
export function AdmiralAvatar(props: AdmiralAvatarProps) {
  const style = useAdmiralStyle();
  const worn = useAdmiralOutfit();
  const collection = useWorldCollection();
  return <AdmiralAvatarCanvas {...props} style={style} worn={worn} collection={collection} />;
}

/** 한 함대의 제독 얼굴. 지금 보고 있지 않은 서버의 외형으로 그린다. */
export function ServerAdmiralAvatar({ server, ...props }: AdmiralAvatarProps & { readonly server: ServerStore }) {
  const style = useServerAdmiralStyle(server);
  const { worn, collection } = useServerAdmiralOutfit(server);
  return <AdmiralAvatarCanvas {...props} style={style} worn={worn} collection={collection} />;
}

function AdmiralAvatarCanvas({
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
}: AdmiralAvatarProps & {
  readonly style: ReturnType<typeof useAdmiralStyle>;
  readonly worn: ReturnType<typeof useAdmiralOutfit>;
  readonly collection: ReturnType<typeof useWorldCollection>;
}) {
  const outfit = useMemo(() => worn && renderOutfit(worn, collection), [worn, collection]);
  const resolvedHat = hat ?? sharedStyle.hat;
  const resolvedTone = tone ?? sharedStyle.tone;
  const resolvedCape = cape ?? sharedStyle.cape;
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
      <span className="admiral-avatar-ink" data-clearance={outfit?.halo ? "high" : outfit?.head ? "medium" : undefined}><canvas ref={canvasRef} /></span>
    </span>
  );
}
