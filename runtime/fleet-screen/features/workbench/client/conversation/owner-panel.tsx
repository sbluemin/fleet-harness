import { AdmiralActivityPanel } from "../../../admiral/client/admiral-activity-panel.js";
import { CommodoreObjectivePanel } from "../../../commodore/client/commodore-objective-panel.js";
import { TaskforceActivityPanel } from "../../../commodore/client/taskforce/taskforce-activity-panel.js";

/** 대화 옆에 일을 펼쳐 보이는 사람. 둘 다 없으면 제독이다. */
export interface PanelOwner {
  readonly commodoreId: string | null;
  readonly taskforceId: string | null;
}

/** 그 사람의 작전, 목표, 활동. 콘솔에서는 대화 칸 안에, 바탕화면에서는 오른쪽 칸에 선다. */
export function OwnerPanel({ owner: { commodoreId, taskforceId }, language }: {
  readonly owner: PanelOwner;
  readonly language: "en" | "ko";
}) {
  if (taskforceId !== null) return <TaskforceActivityPanel id={taskforceId} language={language} />;
  if (commodoreId !== null) return <CommodoreObjectivePanel commodoreId={commodoreId} theaterId={null} language={language} />;
  return <AdmiralActivityPanel language={language} />;
}
