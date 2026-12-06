import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { ConsoleLocale } from "@fleet-console/i18n";
import { missionTitle, type Objective, type ObjectiveMission } from "@fleet-console/protocol/features/objectives/shared/types";
import { usePointerDrag } from "@fleet-console/ui/react";
import { resolveMissionDockStates, shownObjectiveActivity, type MissionDockVisualState } from "./graph.js";
import { computeMissionDockLayout, missionDockBezierPath, type MissionDockCurve, type MissionDockDirection, type MissionDockEdge, type MissionDockEdgeState, type MissionDockNodeBox } from "./graph-dock-layout.js";
import { getT } from "./i18n/index.js";
import { commanderMongleState, memberMongleState, ObjectiveAvatar } from "./objective-avatar.js";
import { openObjectivePopup } from "./objective-popup-state.js";
import { useObjectiveSummaries } from "./objectives-state.js";
import "./mission-dock-graph.css";

export type { MissionDockDirection };

export interface MissionDockGraphProps {
  readonly objective: Objective;
  readonly direction: MissionDockDirection;
  readonly controls?: ReactNode;
  readonly language: ConsoleLocale;
  /** 선택적 활동 주입 — 미지정 시 실시간 Objective 요약 스토어를 구독한다. */
  readonly activityOf?: (objectiveId: string) => string;
}

interface RenderedBox extends MissionDockNodeBox {
  readonly opacity: number;
}

interface AnimTrack {
  readonly from: RenderedBox;
  readonly to: RenderedBox;
  readonly start: number;
  readonly dur: number;
  readonly removing: boolean;
}

interface ExitingMission {
  readonly mission: ObjectiveMission;
  readonly index: number;
  readonly state: MissionDockVisualState;
  readonly hasIn: boolean;
  readonly hasOut: boolean;
}

type MotionMode = "none" | "stepped" | "smooth";

const ENTER_MOVE_MS = 320;
const EXIT_MS = 200;
const STEPPED_FRAME_MS = 100;

function readMotionMode(): MotionMode {
  if (typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return "none";
  }
  const stateMotion = typeof document !== "undefined" ? document.documentElement.dataset.stateMotion : undefined;
  if (stateMotion === "inactive") return "none";
  if (stateMotion === "stepped") return "stepped";
  return "smooth";
}

function easeSpring(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv * inv;
}

function restingOpacity(state: MissionDockVisualState): number {
  if (state === "blocked") return 0.84;
  if (state === "unplaced") return 0.78;
  return 1;
}

function defaultViewport(direction: MissionDockDirection): { width: number; height: number } {
  return direction === "vertical" ? { width: 344, height: 480 } : { width: 720, height: 196 };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function edgeToneClass(state: MissionDockEdgeState): string {
  switch (state) {
    case "running": return " is-live";
    case "awaiting": return " is-await";
    case "error": return " is-error";
    case "blocked": return " is-dim";
    default: return "";
  }
}

function missionSummary(mission: ObjectiveMission, title: string): string {
  const latestLine = mission.records.at(-1)?.lines[0]?.trim();
  if (latestLine) return latestLine;
  const detail = mission.text.trim();
  if (detail && detail !== title.trim()) return detail;
  return "";
}

/**
 * 지휘관 채팅 상시 임무 그래프 카드.
 *
 * 오케스트레이션 카드와 같은 18px 점 격자·머리줄·둥근 노드·8px 포트·베지에 간선·활성 흐름 문법을
 * 테마 토큰으로 구현하고, 부모 카드 영역의 너비·높이를 100% 채우며 세로·가로 양 방향에서 중앙 정렬한다.
 */
export function MissionDockGraph({ objective, direction, controls, language, activityOf }: MissionDockGraphProps) {
  const t = getT(language);
  const summaries = useObjectiveSummaries();

  const ownActivityOf = useCallback((id: string): string => {
    if (activityOf) return shownObjectiveActivity(activityOf(id));
    const summary = summaries.find((candidate) => candidate.id === id) ?? null;
    return summary ? shownObjectiveActivity(summary.ownActivity ?? summary.activity) : "closed";
  }, [activityOf, summaries]);

  const recordActivityOf = useCallback((id: string): string => {
    if (activityOf) return shownObjectiveActivity(activityOf(id));
    const summary = summaries.find((candidate) => candidate.id === id) ?? null;
    return shownObjectiveActivity(summary?.activity ?? "closed");
  }, [activityOf, summaries]);

  const states = useMemo(
    () => resolveMissionDockStates(objective, ownActivityOf),
    [objective, ownActivityOf],
  );

  const canvasRef = useRef<HTMLDivElement>(null);
  const packetsRef = useRef<HTMLDivElement>(null);
  const nodeElsRef = useRef(new Map<string, HTMLButtonElement>());
  const edgeBaseElsRef = useRef(new Map<string, SVGPathElement>());
  const edgeFlowElsRef = useRef(new Map<string, SVGPathElement>());

  const [viewport, setViewport] = useState<{ width: number; height: number }>(() => defaultViewport(direction));
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const [exiting, setExiting] = useState<readonly ExitingMission[]>([]);

  // 캔버스 실제 크기를 ResizeObserver로 추적한다(드래그 리사이즈 중 즉각 재계산).
  useLayoutEffect(() => {
    const el = canvasRef.current;
    if (!el) return undefined;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const fallback = defaultViewport(direction);
      const nextW = rect.width > 0 ? Math.max(160, Math.round(rect.width)) : fallback.width;
      const nextH = rect.height > 0 ? Math.max(96, Math.round(rect.height)) : fallback.height;
      setViewport((old) => (old.width === nextW && old.height === nextH ? old : { width: nextW, height: nextH }));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [direction]);

  const prevObjectiveIdRef = useRef(objective.id);
  const prevDirectionRef = useRef(direction);
  const prevMissionKeyRef = useRef<string | null>(null);
  const prevMissionsRef = useRef<readonly ObjectiveMission[]>(objective.missions);
  const prevStatesRef = useRef<ReadonlyMap<string, MissionDockVisualState>>(states);
  const prevInSetRef = useRef<ReadonlySet<string>>(new Set());
  const prevOutSetRef = useRef<ReadonlySet<string>>(new Set());

  const renderedNodesRef = useRef(new Map<string, RenderedBox>());
  const animTracksRef = useRef(new Map<string, AnimTrack>());
  const rafIdRef = useRef(0);
  const lastStepPaintRef = useRef(0);
  const currentEdgesRef = useRef<readonly MissionDockEdge[]>([]);
  const currentDirectionRef = useRef<MissionDockDirection>(direction);
  currentDirectionRef.current = direction;

  // 방향 전환이나 목표 전환 시 팬 오프셋을 초기화해 새 그래프가 정중앙에 서게 한다.
  const effectivePan = prevObjectiveIdRef.current !== objective.id || prevDirectionRef.current !== direction
    ? { x: 0, y: 0 }
    : pan;

  const layout = useMemo(
    () => computeMissionDockLayout(objective.missions, states, direction, viewport.width, viewport.height, effectivePan.x, effectivePan.y),
    [objective.missions, states, direction, viewport.width, viewport.height, effectivePan.x, effectivePan.y],
  );

  currentEdgesRef.current = layout.edges;

  const panBoundsRef = useRef({ isPannable: layout.isPannable, overflowX: layout.overflowX, overflowY: layout.overflowY, direction });
  panBoundsRef.current = { isPannable: layout.isPannable, overflowX: layout.overflowX, overflowY: layout.overflowY, direction };

  useEffect(() => {
    if (!layout.isPannable && (pan.x !== 0 || pan.y !== 0)) {
      setPan({ x: 0, y: 0 });
    }
  }, [layout.isPannable, pan.x, pan.y]);

  // 임무가 많아 축소 하한(0.68) 뒤에도 넘칠 때 휠·트랙패드 스크롤로 캔버스를 팬한다.
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return undefined;
    const handleWheel = (event: WheelEvent) => {
      const bounds = panBoundsRef.current;
      if (!bounds.isPannable) return;
      let dx = event.deltaX;
      let dy = event.deltaY;
      // 가로 전용 넘침에서 세로 마우스 휠을 굴리면 가로 팬으로 자연스럽게 연결한다.
      if (bounds.direction === "horizontal" && bounds.overflowX > 2 && bounds.overflowY <= 2 && Math.abs(dy) > Math.abs(dx)) {
        dx = dy;
        dy = 0;
      }
      if (dx === 0 && dy === 0) return;
      event.preventDefault();
      setPan((current) => {
        const nextX = bounds.overflowX > 2 ? clamp(current.x - dx, -bounds.overflowX, bounds.overflowX) : 0;
        const nextY = bounds.overflowY > 2 ? clamp(current.y - dy, -bounds.overflowY, bounds.overflowY) : 0;
        return nextX === current.x && nextY === current.y ? current : { x: nextX, y: nextY };
      });
    };
    el.addEventListener("wheel", handleWheel, { passive: false });
    return () => el.removeEventListener("wheel", handleWheel);
  }, []);

  const inSet = useMemo(() => new Set(layout.edges.map((edge) => edge.to)), [layout.edges]);
  const outSet = useMemo(() => new Set(layout.edges.map((edge) => edge.from)), [layout.edges]);

  const settledCurves = useMemo(() => {
    const curves = new Map<string, MissionDockCurve>();
    for (const edge of layout.edges) {
      const fromBox = layout.nodes.get(edge.from);
      const toBox = layout.nodes.get(edge.to);
      if (fromBox && toBox) curves.set(edge.id, missionDockBezierPath(fromBox, toBox, direction));
    }
    return curves;
  }, [layout.edges, layout.nodes, direction]);

  const applyNodeStyle = useCallback((el: HTMLButtonElement, box: RenderedBox, settled: boolean) => {
    el.style.width = `${box.w.toFixed(1)}px`;
    el.style.height = `${box.h.toFixed(1)}px`;
    el.style.transform = `translate3d(${box.x.toFixed(1)}px, ${box.y.toFixed(1)}px, 0) scale(${box.scale.toFixed(4)})`;
    el.style.opacity = settled ? "" : box.opacity.toFixed(3);
  }, []);

  const syncEdgesDom = useCallback(() => {
    const dir = currentDirectionRef.current;
    for (const edge of currentEdgesRef.current) {
      const fromBox = renderedNodesRef.current.get(edge.from);
      const toBox = renderedNodesRef.current.get(edge.to);
      const baseEl = edgeBaseElsRef.current.get(edge.id);
      const flowEl = edgeFlowElsRef.current.get(edge.id);
      if (!fromBox || !toBox) continue;
      const edgeOpacity = Math.min(fromBox.opacity, toBox.opacity);
      const curve = missionDockBezierPath(fromBox, toBox, dir);
      if (baseEl) {
        baseEl.setAttribute("d", curve.d);
        baseEl.style.opacity = edgeOpacity >= 0.999 ? "" : edgeOpacity.toFixed(3);
      }
      if (flowEl) {
        flowEl.setAttribute("d", curve.d);
        flowEl.style.opacity = edgeOpacity >= 0.999 ? "" : edgeOpacity.toFixed(3);
      }
    }
  }, []);

  const missionShapeKey = useMemo(
    () => objective.missions.map((m) => `${m.id}:${m.prerequisites.join(",")}:${m.unplaced ? "u" : ""}`).join("|"),
    [objective.missions],
  );

  // 노드·간선 위치 적용 및 임무 증감·방향 전환 시 부드러운 보간(prefers-reduced-motion·가벼운 모션 존중).
  useLayoutEffect(() => {
    const objectiveChanged = prevObjectiveIdRef.current !== objective.id;
    const directionChanged = prevDirectionRef.current !== direction;
    const shapeChanged = prevMissionKeyRef.current !== null && prevMissionKeyRef.current !== missionShapeKey;

    if (objectiveChanged) {
      if (rafIdRef.current) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = 0;
      }
      renderedNodesRef.current.clear();
      animTracksRef.current.clear();
      setExiting([]);
      setPan({ x: 0, y: 0 });
    } else if (directionChanged) {
      setPan({ x: 0, y: 0 });
    }

    const activeIds = new Set(objective.missions.map((mission) => mission.id));
    const motionMode = readMotionMode();
    const shouldAnimate = !objectiveChanged && (directionChanged || shapeChanged) && motionMode !== "none";
    const moveDur = shouldAnimate ? ENTER_MOVE_MS : 0;
    const exitDur = shouldAnimate ? EXIT_MS : 0;
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();

    // 제거된 임무는 모션 허용 시에만 잠깐 퇴장 애니메이션을 유지한다.
    const removedEntries: ExitingMission[] = [];
    if (!objectiveChanged) {
      const prevList = prevMissionsRef.current;
      prevList.forEach((mission, idx) => {
        if (activeIds.has(mission.id)) return;
        const prevBox = renderedNodesRef.current.get(mission.id);
        if (!prevBox) return;
        if (exitDur > 0) {
          removedEntries.push({
            mission,
            index: idx + 1,
            state: prevStatesRef.current.get(mission.id) ?? "blocked",
            hasIn: prevInSetRef.current.has(mission.id),
            hasOut: prevOutSetRef.current.has(mission.id),
          });
          animTracksRef.current.set(mission.id, {
            from: prevBox,
            to: { ...prevBox, scale: prevBox.scale * 0.88, opacity: 0 },
            start: now,
            dur: exitDur,
            removing: true,
          });
        } else {
          renderedNodesRef.current.delete(mission.id);
          animTracksRef.current.delete(mission.id);
        }
      });
    }

    if (removedEntries.length > 0) {
      setExiting((old) => {
        const kept = old.filter((entry) => !activeIds.has(entry.mission.id) && !removedEntries.some((next) => next.mission.id === entry.mission.id));
        return [...kept, ...removedEntries];
      });
    } else if (objectiveChanged || motionMode === "none") {
      setExiting((old) => (old.length > 0 ? [] : old));
    } else {
      setExiting((old) => {
        const filtered = old.filter((entry) => !activeIds.has(entry.mission.id));
        return filtered.length === old.length ? old : filtered;
      });
    }

    // 활성 임무 노드의 목표 상자와 진입·이동 트랙 구성.
    for (const mission of objective.missions) {
      const target = layout.nodes.get(mission.id);
      if (!target) continue;
      const targetOpacity = restingOpacity(states.get(mission.id) ?? "blocked");
      const to: RenderedBox = { ...target, opacity: targetOpacity };
      const prev = renderedNodesRef.current.get(mission.id);

      if (moveDur <= 0) {
        // 같은 보드 사건의 두 번째 알림(명부·활동 수화)이 진행 중인 이동을 끝 위치로 건너뛰게 하지 않는다.
        const pending = animTracksRef.current.get(mission.id)?.to;
        if (motionMode !== "none" && pending && pending.x === to.x && pending.y === to.y && pending.w === to.w && pending.h === to.h && pending.scale === to.scale && pending.opacity === to.opacity) continue;
        animTracksRef.current.delete(mission.id);
        renderedNodesRef.current.set(mission.id, to);
        const el = nodeElsRef.current.get(mission.id);
        if (el) applyNodeStyle(el, to, true);
        continue;
      }

      let from: RenderedBox;
      if (prev) {
        from = prev;
      } else {
        const parentBox = mission.prerequisites.map((id) => renderedNodesRef.current.get(id)).find(Boolean);
        from = parentBox
          ? { x: parentBox.x, y: parentBox.y, w: target.w, h: target.h, scale: target.scale * 0.88, opacity: 0 }
          : { x: target.x, y: target.y - 10, w: target.w, h: target.h, scale: target.scale * 0.9, opacity: 0 };
      }

      renderedNodesRef.current.set(mission.id, from);
      const el = nodeElsRef.current.get(mission.id);
      if (el) applyNodeStyle(el, from, false);
      animTracksRef.current.set(mission.id, { from, to, start: now, dur: moveDur, removing: false });
    }

    syncEdgesDom();

    const packetsEl = packetsRef.current;
    if (animTracksRef.current.size === 0) {
      if (packetsEl) packetsEl.style.visibility = "";
      if (rafIdRef.current) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = 0;
      }
    } else {
      if (packetsEl) packetsEl.style.visibility = "hidden";
      lastStepPaintRef.current = 0;
      if (!rafIdRef.current) {
        const step = (frameNow: number) => {
          const liveMode = readMotionMode();
          // 가벼운 모션(stepped)에서는 레이아웃 보간도 100ms(10 FPS) 칸으로 그려 CPU 부담을 줄인다.
          const anyFinished = [...animTracksRef.current.values()].some((track) => track.dur <= 0 || frameNow - track.start >= track.dur);
          if (liveMode === "stepped" && !anyFinished && lastStepPaintRef.current > 0 && frameNow - lastStepPaintRef.current < STEPPED_FRAME_MS) {
            rafIdRef.current = requestAnimationFrame(step);
            return;
          }
          lastStepPaintRef.current = frameNow;

          let moving = false;
          const finishedRemovals: string[] = [];

          for (const [id, track] of animTracksRef.current.entries()) {
            const rawT = liveMode === "none" || track.dur <= 0
              ? 1
              : Math.min(1, Math.max(0, (frameNow - track.start) / track.dur));
            const eased = easeSpring(rawT);
            const cur: RenderedBox = {
              x: track.from.x + (track.to.x - track.from.x) * eased,
              y: track.from.y + (track.to.y - track.from.y) * eased,
              w: track.from.w + (track.to.w - track.from.w) * eased,
              h: track.from.h + (track.to.h - track.from.h) * eased,
              scale: track.from.scale + (track.to.scale - track.from.scale) * eased,
              opacity: track.from.opacity + (track.to.opacity - track.from.opacity) * eased,
            };
            renderedNodesRef.current.set(id, cur);

            const el = nodeElsRef.current.get(id);
            if (el) applyNodeStyle(el, cur, rawT >= 1 && !track.removing);

            if (rawT < 1) {
              moving = true;
            } else {
              animTracksRef.current.delete(id);
              if (track.removing) finishedRemovals.push(id);
            }
          }

          if (finishedRemovals.length > 0) {
            for (const id of finishedRemovals) renderedNodesRef.current.delete(id);
            const removedSet = new Set(finishedRemovals);
            setExiting((old) => old.filter((entry) => !removedSet.has(entry.mission.id)));
          }

          syncEdgesDom();

          if (moving) {
            rafIdRef.current = requestAnimationFrame(step);
          } else {
            rafIdRef.current = 0;
            if (packetsRef.current) packetsRef.current.style.visibility = "";
          }
        };
        rafIdRef.current = requestAnimationFrame(step);
      }
    }

    prevObjectiveIdRef.current = objective.id;
    prevDirectionRef.current = direction;
    prevMissionKeyRef.current = missionShapeKey;
    prevMissionsRef.current = objective.missions;
    prevStatesRef.current = states;
    prevInSetRef.current = inSet;
    prevOutSetRef.current = outSet;
  }, [objective.id, objective.missions, direction, layout, states, missionShapeKey, inSet, outSet, applyNodeStyle, syncEdgesDom]);

  useEffect(() => () => {
    if (rafIdRef.current) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = 0;
    }
  }, []);

  // 그래프가 가독성 하한(0.68) 축소 후에도 넘칠 때 빈 바탕 드래그 팬을 허용한다.
  const trackPan = usePointerDrag();
  const handleCanvasPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const el = canvasRef.current;
    if (!el || !layout.isPannable || event.button !== 0) return;
    if ((event.target as Element).closest(".objectives-mission-dock-node")) return;
    const x0 = event.clientX;
    const y0 = event.clientY;
    const startPanX = layout.panX;
    const startPanY = layout.panY;
    trackPan(event, el, {
      onStart: () => setIsPanning(true),
      onMove: (move) => {
        setPan({
          x: clamp(startPanX + (move.clientX - x0), -layout.overflowX, layout.overflowX),
          y: clamp(startPanY + (move.clientY - y0), -layout.overflowY, layout.overflowY),
        });
      },
      onEnd: () => setIsPanning(false),
    });
  };

  const handleCanvasDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!layout.isPannable || (layout.panX === 0 && layout.panY === 0)) return;
    if ((event.target as Element).closest(".objectives-mission-dock-node")) return;
    setPan({ x: 0, y: 0 });
  };

  const total = objective.missions.length;
  const doneCount = objective.missions.filter((mission) => mission.done).length;
  const hasError = [...states.values()].some((state) => state === "error");
  const hasRunning = [...states.values()].some((state) => state === "running");
  const hasAwaiting = [...states.values()].some((state) => state === "awaiting");

  const headerDotTone = hasError
    ? " is-error"
    : hasRunning || objective.planning
      ? " is-live"
      : hasAwaiting || objective.awaitingReview
        ? " is-await"
        : total > 0 && doneCount === total
          ? " is-done"
          : "";

  const headerSummary = total === 0 && objective.planning
    ? t("objectives.state.planning")
    : t("objectives.missions.count", { done: doneCount, total });

  const stateLabelOf = (state: MissionDockVisualState): string => (
    state === "error" ? t("objectives.members.failed") : t(`objectives.graph.state.${state}`)
  );

  const membersById = useMemo(
    () => new Map(objective.members.map((member) => [member.id, member])),
    [objective.members],
  );

  const inPortClass = direction === "vertical" ? "is-top" : "is-left";
  const outPortClass = direction === "vertical" ? "is-bottom" : "is-right";

  const renderNode = (
    mission: ObjectiveMission,
    index: number,
    state: MissionDockVisualState,
    hasIn: boolean,
    hasOut: boolean,
    isExiting: boolean,
  ) => {
    const member = mission.member ? membersById.get(mission.member) ?? null : null;
    const ownerName = member?.role ?? t("objectives.graph.commander");
    const title = missionTitle(mission);
    const stateLabel = stateLabelOf(state);
    const summary = missionSummary(mission, title);
    const subText = summary ? `${ownerName} · ${summary}` : ownerName;
    const avatarState = member
      ? memberMongleState(objective, member.id, member.sessionName !== null ? recordActivityOf(member.id) : "closed")
      : commanderMongleState(objective, recordActivityOf(objective.id));
    const initialBox = renderedNodesRef.current.get(mission.id) ?? layout.nodes.get(mission.id);
    const inlineStyle: CSSProperties | undefined = initialBox
      ? {
          width: `${initialBox.w.toFixed(1)}px`,
          height: `${initialBox.h.toFixed(1)}px`,
          transform: `translate3d(${initialBox.x.toFixed(1)}px, ${initialBox.y.toFixed(1)}px, 0) scale(${initialBox.scale.toFixed(4)})`,
        }
      : undefined;

    return (
      <button
        key={mission.id}
        ref={(el) => {
          if (el) nodeElsRef.current.set(mission.id, el);
          else nodeElsRef.current.delete(mission.id);
        }}
        type="button"
        data-mission-id={mission.id}
        data-mission-index={index}
        data-mission-state={state}
        data-exiting={isExiting ? "true" : undefined}
        aria-hidden={isExiting ? "true" : undefined}
        tabIndex={isExiting ? -1 : undefined}
        className={`objectives-mission-dock-node is-${state}`}
        style={inlineStyle}
        aria-label={t("objectives.graph.dock.nodeAria", { index, title, owner: ownerName, state: stateLabel })}
        title={`${index}. ${title} — ${subText}`}
        onClick={(event) => {
          if (isExiting) return;
          openObjectivePopup(objective.id, "crew", mission.id, event.currentTarget);
        }}
      >
        {hasIn ? <span className={`objectives-mission-dock-port ${inPortClass} is-${state}`} aria-hidden="true" /> : null}
        <div className="objectives-mission-dock-node-head">
          <span className="objectives-mission-dock-node-who">
            <span className="objectives-mission-dock-num">{index}</span>
            <span className="objectives-mission-dock-node-title">{title}</span>
          </span>
          <span className="objectives-mission-dock-node-state">{stateLabel}</span>
        </div>
        <div className="objectives-mission-dock-node-sub">
          <ObjectiveAvatar
            objectiveId={member ? member.id : objective.id}
            role={member ? "member" : "commander"}
            state={avatarState}
            still
            size={16}
          />
          <span className="objectives-mission-dock-node-sub-text">{subText}</span>
        </div>
        {hasOut ? <span className={`objectives-mission-dock-port ${outPortClass} is-${state}`} aria-hidden="true" /> : null}
      </button>
    );
  };

  const emptyMessage = objective.planning
    ? t("objectives.graph.dock.emptyPlanning")
    : objective.done
      ? t("objectives.graph.dock.emptyDone")
      : t("objectives.graph.dock.empty");

  return (
    <section
      className="objectives-mission-dock"
      data-mission-dock-graph="true"
      data-direction={direction}
      aria-label={t("objectives.graph.dock.aria")}
    >
      <div className="objectives-mission-dock-head">
        <div className="objectives-mission-dock-head-left">
          <span className={`objectives-mission-dock-dot${headerDotTone}`} aria-hidden="true" />
          <span className="objectives-mission-dock-title">{t("objectives.graph.title")}</span>
          <span className="objectives-mission-dock-summary">{headerSummary}</span>
        </div>
        {controls !== undefined && controls !== null ? (
          <div className="objectives-mission-dock-head-right">{controls}</div>
        ) : null}
      </div>

      <div
        ref={canvasRef}
        className={`objectives-mission-dock-canvas${layout.isPannable ? " is-pannable" : ""}${isPanning ? " is-panning" : ""}`}
        data-mission-dock-canvas="true"
        data-pannable={layout.isPannable ? "true" : "false"}
        onPointerDown={handleCanvasPointerDown}
        onDoubleClick={handleCanvasDoubleClick}
      >
        <div className="objectives-mission-dock-stage">
          <svg className="objectives-mission-dock-svg" aria-hidden="true">
            {layout.edges.map((edge) => {
              const curve = settledCurves.get(edge.id);
              const d = curve?.d ?? "";
              return (
                <g key={edge.id} data-edge-id={edge.id} data-edge-state={edge.state}>
                  <path
                    ref={(el) => {
                      if (el) edgeBaseElsRef.current.set(edge.id, el);
                      else edgeBaseElsRef.current.delete(edge.id);
                    }}
                    className={`objectives-mission-dock-wire${edgeToneClass(edge.state)}`}
                    d={d}
                  />
                  {edge.state === "running" ? (
                    <path
                      ref={(el) => {
                        if (el) edgeFlowElsRef.current.set(edge.id, el);
                        else edgeFlowElsRef.current.delete(edge.id);
                      }}
                      className="objectives-mission-dock-wire-flow"
                      d={d}
                    />
                  ) : null}
                </g>
              );
            })}
          </svg>

          <div ref={packetsRef} className="objectives-mission-dock-packets" aria-hidden="true">
            {layout.edges.map((edge) => {
              if (edge.state !== "running" && edge.state !== "awaiting") return null;
              const curve = settledCurves.get(edge.id);
              if (!curve) return null;
              return (
                <span
                  key={edge.id}
                  data-packet-edge={edge.id}
                  className={`objectives-mission-dock-packet${edge.state === "awaiting" ? " is-awaiting" : ""}`}
                  style={{ offsetPath: `path("${curve.d}")` }}
                />
              );
            })}
          </div>

          <div
            className="objectives-mission-dock-nodes"
            role="group"
            aria-label={t("objectives.graph.dock.listAria")}
          >
            {objective.missions.map((mission, idx) => renderNode(
              mission,
              idx + 1,
              states.get(mission.id) ?? "blocked",
              inSet.has(mission.id),
              outSet.has(mission.id),
              false,
            ))}
            {exiting.map((entry) => renderNode(
              entry.mission,
              entry.index,
              entry.state,
              entry.hasIn,
              entry.hasOut,
              true,
            ))}
          </div>

          {total === 0 ? (
            <div className="objectives-mission-dock-empty" data-mission-dock-empty="true">
              <span>{emptyMessage}</span>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
