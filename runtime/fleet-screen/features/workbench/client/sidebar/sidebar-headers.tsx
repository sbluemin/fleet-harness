import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import type { TaskforceSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import { previewPlainText } from "@fleet-console/protocol/features/commodore/shared/last-message";
import { useConsoleState } from "../../../../core/client/src/hooks/use-store.js";
import { useMachine } from "../../../../core/client/src/runtime/machine-scope.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { selectBrowserSpaceForCommodore } from "../../../browser/client/browser-surface.js";
import type { SidebarCommodore } from "../../../commodore/client/commodore-list.js";
import { TaskforceStack } from "../../../commodore/client/taskforce/taskforce-stack.js";
import { TheaterSectionHeader, type TheaterAliasEditing, type TheaterAvatarEditing } from "../../../commodore/client/theaters/theater-section-header.js";
import { resolveObjectiveActivity } from "../../../execution/client/objective-activity.js";
import { useClusterIndex } from "../../../objectives/client/objective-clusters.js";
import { clusterHasPersonDecision } from "../../../objectives/shared/objective-clusters.js";

/** 줄이 선 자리의 사실. 배치와 끌기는 목록이, 내용은 그 줄의 머신이 정한다. */
export interface SidebarHeaderFrame {
  readonly accessory?: ReactNode;
  readonly dragging: boolean;
  readonly dropTarget: boolean;
  readonly dragOffsetY: number;
  readonly menuTarget: boolean;
  readonly onMenu: (anchor: DOMRect, opener: HTMLElement | null, focusFirst?: boolean) => void;
  readonly onPointerDragStart: (event: ReactPointerEvent<HTMLDivElement>, id: string) => void;
}

/** 어느 머신의 줄이든 똑같이 쓰는 선택과 동작. id는 함대에서 하나뿐이라 여는 쪽이 머신을 찾는다. */
export interface SidebarRowNavigation {
  /** 지금 연 대화의 사령관. 단체방이면 `taskforce:`를 붙인다. */
  readonly currentId: string | null;
  readonly onOpenCommodore: (commodoreId: string, returnFocus: HTMLElement | null) => void;
  readonly onReselectCommodore: (commodoreId: string) => void;
  /** 전체 채팅 줄을 눌렀다. */
  readonly onOpenFleetFeed: () => void;
  readonly onOpenTaskforce: (taskforceId: string) => void;
  /** 그 사령관의 목록에서 밝힐 목표. */
  readonly selectedObjective: (commodoreId: string) => string | null;
  readonly aliasEditingFor: (server: ServerStore | null, commodoreId: string) => TheaterAliasEditing;
  readonly taskforceNameEditingFor: (server: ServerStore | null, taskforceId: string) => TheaterAliasEditing;
  readonly avatarEditingFor: (server: ServerStore | null, commodoreId: string) => TheaterAvatarEditing;
}

/** 가장 가까운 `MachineScope`의 사령관 머리. */
export function SidebarCommodoreHeader({ commodore, frame, nav }: {
  readonly commodore: SidebarCommodore;
  readonly frame: SidebarHeaderFrame;
  readonly nav: SidebarRowNavigation;
}) {
  const machine = useMachine();
  const { commodoreId: id, alias, label, lastResponse } = commodore;
  const { objectiveRecords, objectiveRecordRuntime } = useConsoleState();
  const { clusters } = useClusterIndex();
  const { onMenu, ...place } = frame;
  const current = nav.currentId === id;
  // 사령관 카드 요약과 대기 틱은 미확인 도착을 세지 않는다.
  const waiting = objectiveRecords.some((record) => record.commodoreId === id && resolveObjectiveActivity(record, objectiveRecordRuntime) === "awaiting");
  return <TheaterSectionHeader {...place} {...nav.aliasEditingFor(machine, id)} {...nav.avatarEditingFor(machine, id)}
    theater={{ id, label: alias ?? label, createdAt: "", lastOpenedAt: "", activeAdmiralCount: 0, commodore: { id, ...(alias ? { alias } : {}) } }}
    active={current} selectedOverride={current} lastResponse={lastResponse?.text}
    showStatusLiveTick={waiting}
    // 접힌 머리에도 결정 대기가 남는다. 펼친 목록의 줄과 같은 판정이다.
    hasPersonDecision={clusters.some((cluster) => cluster.commodoreId === id && clusterHasPersonDecision(cluster))}
    onReselect={() => nav.onReselectCommodore(id)} onMarkSelect={() => selectBrowserSpaceForCommodore(id)}
    onOpenInbox={(_theater, returnFocus) => nav.onOpenCommodore(id, returnFocus)} onContextMenu={onMenu} />;
}

/** 단체방 머리 — 사령관 줄과 같은 카드를 쓰고 멤버 묶음, 이름, 미리보기, 판단 중 표시만 다르다. */
export function SidebarTaskforceHeader({ taskforce, frame, nav }: {
  readonly taskforce: TaskforceSummary;
  readonly frame: SidebarHeaderFrame;
  readonly nav: SidebarRowNavigation;
}) {
  const machine = useMachine();
  const { onMenu, ...place } = frame;
  const current = nav.currentId === `taskforce:${taskforce.id}`;
  return <TheaterSectionHeader {...place} {...nav.taskforceNameEditingFor(machine, taskforce.id)} theater={{ id: taskforce.id, label: taskforce.name, createdAt: "", lastOpenedAt: "", activeAdmiralCount: 0 }}
    active={current} selectedOverride={current} lastResponse={previewPlainText(taskforce.preview?.text ?? "") || taskforce.topic}
    showStatusLiveTick={false} liveOverride={taskforce.judging.length > 0 && !taskforce.chainPaused} taskforce={taskforce}
    onOpenInbox={() => nav.onOpenTaskforce(taskforce.id)} onContextMenu={onMenu}
    avatarOverride={<span className="side-bar-theater-anchor is-avatar" aria-hidden="true"><TaskforceStack members={taskforce.members} judging={taskforce.judging} /></span>} />;
}
