import type { ConsoleLocale } from "@fleet-console/i18n";
import { forwardRef, memo, useImperativeHandle, useMemo, useRef, useState } from "react";

import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import {
  WORLD_ROUNDTABLE_POS,
  type WorldTaskforceSummary,
  type WorldVillageSpec,
} from "../../shared/world-types.js";
import { brookProfile } from "../engine/brook-geometry.js";
import { getWorldT } from "../i18n/index.js";
import type { WorldOperationFlag } from "../world-store.js";
import { WorldIcon } from "./world-icons.js";

/**
 * 동화풍 원형 플릿 레이더 미니맵 (`React.memo` + `forwardRef`).
 *
 * - 플레이어 위치 화살표와 시야(FOV) 부채꼴은 `updatePlayer(x, z, yaw)`로 SVG `<g>` `transform`을
 *   직접 갱신해 이동·회전 중에도 React 리렌더 0Hz를 유지한다.
 * - 사령관 마을 점을 클릭하면 해당 마을로 즉시 워프(비행 중이면 유성 급강하)한다.
 * - `M` 단축키 또는 접기 버튼으로 언제든 숨기거나 펼칠 수 있다.
 */

const MAP_WORLD_RADIUS = 72;
const MAP_SVG_SIZE = 128;
const MAP_CENTER = MAP_SVG_SIZE * 0.5;
const MAP_DRAW_RADIUS = 54;

function worldToMap(wx: number, wz: number): { readonly mx: number; readonly my: number } {
  const nx = Math.max(-1, Math.min(1, wx / MAP_WORLD_RADIUS));
  const nz = Math.max(-1, Math.min(1, wz / MAP_WORLD_RADIUS));
  const mag = Math.hypot(nx, nz);
  const clampedX = mag > 0.96 ? (nx / mag) * 0.96 : nx;
  const clampedZ = mag > 0.96 ? (nz / mag) * 0.96 : nz;
  return {
    mx: MAP_CENTER + clampedX * MAP_DRAW_RADIUS,
    my: MAP_CENTER + clampedZ * MAP_DRAW_RADIUS,
  };
}

export interface WorldMinimapHandle {
  updatePlayer(x: number, z: number, yaw: number): void;
}

export interface WorldMinimapProps {
  readonly visible: boolean;
  readonly collapsed: boolean;
  readonly villages: readonly WorldVillageSpec[];
  readonly taskforces: readonly WorldTaskforceSummary[];
  readonly pinnedDestinations?: readonly string[] | undefined;
  readonly operationFlag?: WorldOperationFlag | null | undefined;
  readonly locale: ConsoleLocale | undefined;
  readonly onToggleCollapsed: () => void;
  readonly onWarpToPlaza: () => void;
  readonly onWarpToVillage: (village: WorldVillageSpec) => void;
  readonly onWarpToOperationFlag?: ((flag: WorldOperationFlag) => void) | undefined;
  readonly onClickRoundtable?: (() => void) | undefined;
}

export const WorldMinimap = memo(
  forwardRef<WorldMinimapHandle, WorldMinimapProps>(function WorldMinimap(
    {
      visible,
      collapsed,
      villages,
      taskforces,
      pinnedDestinations = [],
      operationFlag = null,
      locale,
      onToggleCollapsed,
      onWarpToPlaza,
      onWarpToVillage,
      onWarpToOperationFlag,
      onClickRoundtable,
    },
    ref,
  ) {
    const t = getWorldT(locale);
    const playerMarkerRef = useRef<SVGGElement | null>(null);
    const lastPoseRef = useRef({ mx: Number.NaN, my: Number.NaN, deg: Number.NaN });
    const [hoveredPin, setHoveredPin] = useState<{
      readonly label: string;
      readonly sub: string;
      readonly tone: IdentityTone;
    } | null>(null);

    useImperativeHandle(ref, () => ({
      updatePlayer(x: number, z: number, yaw: number) {
        const g = playerMarkerRef.current;
        if (!g) return;
        const { mx, my } = worldToMap(x, z);
        // Three.js yaw: 0은 +Z(남쪽), π는 -Z(북쪽), +π/2는 +X(동쪽). SVG는 위가 -Y(북쪽).
        const deg = 180 - (yaw * 180) / Math.PI;
        const prev = lastPoseRef.current;
        if (
          !Number.isNaN(prev.mx)
          && Math.abs(mx - prev.mx) < 0.25
          && Math.abs(my - prev.my) < 0.25
          && Math.abs(deg - prev.deg) < 1.2
        ) {
          return;
        }
        prev.mx = mx;
        prev.my = my;
        prev.deg = deg;
        g.setAttribute("transform", `translate(${mx.toFixed(1)},${my.toFixed(1)}) rotate(${deg.toFixed(1)})`);
      },
    }), []);

    const brookPathD = useMemo(() => {
      const pts: string[] = [];
      for (let x = -66; x <= 66; x += 6) {
        const bp = brookProfile(x);
        const { mx, my } = worldToMap(x, bp.centerZ);
        pts.push(`${pts.length === 0 ? "M" : "L"}${mx.toFixed(1)} ${my.toFixed(1)}`);
      }
      return pts.join(" ");
    }, []);

    const plazaPt = useMemo(() => worldToMap(0, -1.5), []);
    const roundtablePt = useMemo(() => worldToMap(WORLD_ROUNDTABLE_POS.x, WORLD_ROUNDTABLE_POS.z), []);
    const opFlagPt = useMemo(
      () => (operationFlag ? worldToMap(operationFlag.x, operationFlag.z) : null),
      [operationFlag],
    );
    const pinnedCommodoreIds = useMemo(() => {
      const set = new Set<string>();
      if (pinnedDestinations.length === 0) return set;
      const pinnedSet = new Set(pinnedDestinations);
      for (const v of villages) {
        if (pinnedSet.has(`v:${v.commodoreId}`) || v.districts.some((d) => pinnedSet.has(`d:${d.id}`))) {
          set.add(v.commodoreId);
        }
      }
      return set;
    }, [pinnedDestinations, villages]);

    if (!visible) return null;

    if (collapsed) {
      return (
        <div
          className="the-world-minimap-collapsed"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="the-world-minimap-pill"
            aria-label={t("theWorld.minimap.expandAria")}
            title={t("theWorld.minimap.toggleTitle")}
            onClick={onToggleCollapsed}
          >
            <WorldIcon name="compass" size={13} tone="amber" />
            <span>{t("theWorld.minimap.label")}</span>
            <span className="the-world-minimap-key">M</span>
          </button>
        </div>
      );
    }

    return (
      <aside
        className="the-world-minimap"
        aria-label={t("theWorld.minimap.aria")}
        onPointerDown={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
        onMouseLeave={() => setHoveredPin(null)}
      >
        {hoveredPin ? (
          <div className="the-world-minimap-tooltip" role="status" aria-live="polite">
            <span className="the-world-tone-dot" data-tone={hoveredPin.tone} />
            <span className="the-world-minimap-tooltip-name">{hoveredPin.label}</span>
            <span className="the-world-minimap-tooltip-sub">{hoveredPin.sub}</span>
          </div>
        ) : null}
        <div className="the-world-minimap-dial">
          <svg
            className="the-world-minimap-svg"
            viewBox={`0 0 ${MAP_SVG_SIZE} ${MAP_SVG_SIZE}`}
            role="img"
            aria-label={t("theWorld.minimap.aria")}
          >
            <defs>
              <clipPath id="the-world-minimap-clip">
                <circle cx={MAP_CENTER} cy={MAP_CENTER} r={MAP_DRAW_RADIUS + 4} />
              </clipPath>
            </defs>

            {/* 외곽 브라스 나침반 이중 베젤 & 방위 미세 눈금 */}
            <circle cx={MAP_CENTER} cy={MAP_CENTER} r={MAP_DRAW_RADIUS + 5.5} className="the-world-minimap-bezel" />
            <line x1={MAP_CENTER} y1={5} x2={MAP_CENTER} y2={10} className="the-world-minimap-tick is-cardinal" />
            <line x1={MAP_CENTER} y1={MAP_SVG_SIZE - 5} x2={MAP_CENTER} y2={MAP_SVG_SIZE - 10} className="the-world-minimap-tick" />
            <line x1={5} y1={MAP_CENTER} x2={10} y2={MAP_CENTER} className="the-world-minimap-tick" />
            <line x1={MAP_SVG_SIZE - 5} y1={MAP_CENTER} x2={MAP_SVG_SIZE - 10} y2={MAP_CENTER} className="the-world-minimap-tick" />

            <g clipPath="url(#the-world-minimap-clip)">
              {/* 동심원 거리 가이드 */}
              <circle
                cx={MAP_CENTER}
                cy={MAP_CENTER}
                r={MAP_DRAW_RADIUS * 0.42}
                className="the-world-minimap-ring"
              />
              <circle
                cx={MAP_CENTER}
                cy={MAP_CENTER}
                r={MAP_DRAW_RADIUS * 0.78}
                className="the-world-minimap-ring"
              />

              {/* 시냇물 곡선 */}
              <path d={brookPathD} className="the-world-minimap-brook" />

              {/* 중앙 광장 길드 회관 마커 */}
              <g
                className="the-world-minimap-plaza"
                role="button"
                tabIndex={0}
                aria-label={t("theWorld.minimap.plazaAria")}
                transform={`translate(${plazaPt.mx.toFixed(1)},${plazaPt.my.toFixed(1)})`}
                onMouseEnter={() =>
                  setHoveredPin({
                    label: t("theWorld.projection.plazaLabel"),
                    sub: t("theWorld.district.actionTeleport"),
                    tone: "amber",
                  })
                }
                onFocus={() =>
                  setHoveredPin({
                    label: t("theWorld.projection.plazaLabel"),
                    sub: t("theWorld.district.actionTeleport"),
                    tone: "amber",
                  })
                }
                onMouseLeave={() => setHoveredPin(null)}
                onBlur={() => setHoveredPin(null)}
                onClick={onWarpToPlaza}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onWarpToPlaza();
                  }
                }}
              >
                <title>{t("theWorld.projection.plazaLabel")}</title>
                <circle r={5.5} className="the-world-minimap-hit" />
                <circle r={4.2} className="the-world-minimap-plaza-dot" />
              </g>

              {/* 합동 작전 원탁 마커 */}
              <g
                className={`the-world-minimap-roundtable${taskforces.length > 0 ? " is-active" : ""}`}
                role="button"
                tabIndex={0}
                aria-label={t("theWorld.minimap.roundtableAria")}
                transform={`translate(${roundtablePt.mx.toFixed(1)},${roundtablePt.my.toFixed(1)})`}
                onMouseEnter={() =>
                  setHoveredPin({
                    label: t("theWorld.roundtable.label"),
                    sub: taskforces.length > 0 ? `${taskforces.length}` : t("theWorld.guildHall.signLabel"),
                    tone: "cerulean",
                  })
                }
                onFocus={() =>
                  setHoveredPin({
                    label: t("theWorld.roundtable.label"),
                    sub: taskforces.length > 0 ? `${taskforces.length}` : t("theWorld.guildHall.signLabel"),
                    tone: "cerulean",
                  })
                }
                onMouseLeave={() => setHoveredPin(null)}
                onBlur={() => setHoveredPin(null)}
                onClick={() => onClickRoundtable?.()}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onClickRoundtable?.();
                  }
                }}
              >
                <title>{t("theWorld.roundtable.label")}</title>
                <circle r={4.8} className="the-world-minimap-hit" />
                <circle r={3.2} className="the-world-minimap-roundtable-dot" />
              </g>

              {/* 사령관 마을 노드 (즐겨찾기 링 · 활성 펄스 · 키보드 접근성 지원) */}
              {villages.map((v) => {
                const { mx, my } = worldToMap(v.x, v.z);
                const isAttention = v.needsAttention || v.openAsksCount > 0;
                const isWorking = Boolean(v.workStep) || v.activeObjectiveCount > 0;
                const isPinned = pinnedCommodoreIds.has(v.commodoreId);
                const subParts = [t("theWorld.tier.badge", { tier: v.overallTier })];
                if (isAttention) {
                  subParts.push(t("theWorld.fastTravel.statusAttention"));
                } else if (v.activeObjectiveCount > 0) {
                  subParts.push(t("theWorld.minimap.activeGoalsSub", { count: v.activeObjectiveCount }));
                }
                if (isPinned) {
                  subParts.push(t("theWorld.minimap.pinnedSub"));
                }
                const tooltipSub = subParts.join(" · ");
                return (
                  <g
                    key={v.id}
                    className={`the-world-minimap-village${isAttention ? " is-attention" : isWorking ? " is-working" : ""}${isPinned ? " is-pinned" : ""}`}
                    data-tone={v.tone}
                    role="button"
                    tabIndex={0}
                    aria-label={t("theWorld.minimap.villageAria", { name: v.label, tier: v.overallTier })}
                    transform={`translate(${mx.toFixed(1)},${my.toFixed(1)})`}
                    onMouseEnter={() =>
                      setHoveredPin({
                        label: v.label,
                        sub: tooltipSub,
                        tone: v.tone,
                      })
                    }
                    onFocus={() =>
                      setHoveredPin({
                        label: v.label,
                        sub: tooltipSub,
                        tone: v.tone,
                      })
                    }
                    onMouseLeave={() => setHoveredPin(null)}
                    onBlur={() => setHoveredPin(null)}
                    onClick={() => onWarpToVillage(v)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onWarpToVillage(v);
                      }
                    }}
                  >
                    <title>{`${v.label} (${tooltipSub})`}</title>
                    <circle r={8} className="the-world-minimap-hit" />
                    {isAttention || isWorking ? (
                      <circle r={7.5} className="the-world-minimap-pulse" />
                    ) : null}
                    {isPinned ? (
                      <circle r={6.4} className="the-world-minimap-pin-ring" />
                    ) : null}
                    <circle r={4.4} className="the-world-minimap-village-dot" />
                  </g>
                );
              })}

              {/* 진행 중인 작전 깃발 비콘 마커 */}
              {operationFlag && opFlagPt ? (
                <g
                  className="the-world-minimap-opflag"
                  role="button"
                  tabIndex={0}
                  aria-label={t("theWorld.minimap.opFlagAria", { label: operationFlag.label })}
                  transform={`translate(${opFlagPt.mx.toFixed(1)},${opFlagPt.my.toFixed(1)})`}
                  onMouseEnter={() =>
                    setHoveredPin({
                      label: operationFlag.label,
                      sub: t("theWorld.minimap.opFlagSub", { name: operationFlag.commodoreName }),
                      tone: "amber",
                    })
                  }
                  onFocus={() =>
                    setHoveredPin({
                      label: operationFlag.label,
                      sub: t("theWorld.minimap.opFlagSub", { name: operationFlag.commodoreName }),
                      tone: "amber",
                    })
                  }
                  onMouseLeave={() => setHoveredPin(null)}
                  onBlur={() => setHoveredPin(null)}
                  onClick={() => onWarpToOperationFlag?.(operationFlag)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onWarpToOperationFlag?.(operationFlag);
                    }
                  }}
                >
                  <title>{`${operationFlag.label} (${t("theWorld.minimap.opFlagSub", { name: operationFlag.commodoreName })})`}</title>
                  <circle r={8.5} className="the-world-minimap-hit" />
                  <circle r={8.2} className="the-world-minimap-opflag-pulse" />
                  <polygon points="0,-5.4 4.8,0 0,5.4 -4.8,0" className="the-world-minimap-opflag-diamond" />
                </g>
              ) : null}

              {/* 별 제독 실시간 위치 + FOV 방향 화살표 (0Hz Direct-DOM, 하위 핀 클릭 방해 금지) */}
              <g
                ref={playerMarkerRef}
                className="the-world-minimap-player"
                pointerEvents="none"
                transform={`translate(${MAP_CENTER},${MAP_CENTER})`}
              >
                <path d="M0 0 L-10 -18 A20 20 0 0 1 10 -18 Z" className="the-world-minimap-fov" />
                <polygon points="0,-6.5 4.4,4.2 0,2.1 -4.4,4.2" className="the-world-minimap-arrow" />
              </g>
            </g>
          </svg>

          <span className="the-world-minimap-north" aria-hidden="true">N</span>

          <button
            type="button"
            className="the-world-minimap-collapse-btn"
            aria-label={t("theWorld.minimap.collapseAria")}
            title={t("theWorld.minimap.toggleTitle")}
            onClick={onToggleCollapsed}
          >
            <WorldIcon name="close" size={10} />
          </button>
        </div>
      </aside>
    );
  }),
);
