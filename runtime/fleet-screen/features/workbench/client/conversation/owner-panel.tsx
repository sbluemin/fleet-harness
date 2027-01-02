import { AdmiralActivityPanel } from "../../../admiral/client/admiral-activity-panel.js";
import { CommodoreObjectivePanel } from "../../../commodore/client/commodore-objective-panel.js";
import { TaskforceActivityPanel } from "../../../commodore/client/taskforce/taskforce-activity-panel.js";
import { FleetFeedActivityPanel } from "../../../fleet-feed/client/surface.js";

/** 대화 옆에 일을 펼쳐 보이는 사람. 둘 다 없으면 제독이다. */
export interface PanelOwner {
  readonly commodoreId: string | null;
  readonly taskforceId: string | null;
  /** 모두의 말이 모이는 대화다. */
  readonly fleetFeed?: boolean | undefined;
}

/** 그 사람의 작전, 목표, 활동. 대화 칸 안에서 나뉘어 선다. */
export function OwnerPanel({ owner: { commodoreId, taskforceId, fleetFeed }, language }: {
  readonly owner: PanelOwner;
  readonly language: "en" | "ko";
}) {
  if (fleetFeed) return <FleetFeedActivityPanel language={language} />;
  if (taskforceId !== null) return <TaskforceActivityPanel id={taskforceId} language={language} />;
  if (commodoreId !== null) return <CommodoreObjectivePanel commodoreId={commodoreId} theaterId={null} language={language} />;
  return <AdmiralActivityPanel language={language} />;
}
