import type { ExecutionMode } from "@fleet-console/protocol/features/objectives/shared/types";
import type { ObjectivesClientDeps } from "./deps.js";
import type { ClientFeatureDescriptor } from "../../workspace/shared/feature-surfaces.js";
import type { CommodoreClientHost } from "../../commodore/shared/contracts/client.js";
import type { RailEntryDescriptor } from "../../workspace/shared/rail.js";

import { isCommodoreConversationOpen } from "../../commodore/client/commodore-conversation-nav.js";
import { installCommodoreHost } from "./board-commodore.js";
import { objectivesClusterSource } from "./clusters.js";
import { installLaunchRoster } from "./launch-control.js";
import { connectFreshConversation, connectFreshWorldObjective, freshConversationSurface, goToObjective } from "./fresh-conversation.js";
import { getT } from "./i18n/index.js";
import { resetEvidenceViewer } from "./evidence-viewer.js";
import { installObjectiveState, objectivesApi } from "./objectives-state.js";
import { objectiveStatusLabel } from "./objective-status-chip.js";
import "./objectives.css";

const ObjectiveIcon = () => (
  <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2.5 4.5l1.2 1.2 2-2.4M2.5 8.5l1.2 1.2 2-2.4M2.5 12.5l1.2 1.2 2-2.4M8 4.5h5.5M8 8.5h5.5M8 12.5h3.5" />
  </svg>
);

const archivedObjectivesEntry: RailEntryDescriptor = {
  id: "archived-objectives",
  title: (locale) => getT(locale)("objectives.panel.title"),
  icon: () => <ObjectiveIcon />,
  scope: "theater",
  // 팔레트가 현재 Theater와 검색어가 있을 때만 부른다. 플로우에서도 출발한 사령관 대화의 범위를 지킨다.
  search: async ({ commodoreId, query, theaterId, limit, language, signal }) => {
    const api = objectivesApi();
    if (!api || !commodoreId || !isCommodoreConversationOpen(commodoreId)) return [];
    const response = await api.fetch("/objectives/palette-search", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ commodoreId, query, limit }), signal,
    });
    if (!response.ok) return [];
    const { objectives } = await response.json() as { objectives: { id: string; title: string; readonly executionMode?: ExecutionMode | undefined; done?: boolean; archived?: boolean }[] };
    const t = getT(language);
    // 미보관 목표는 기본 목록이 맡는다. 완료 후 보관한 목표만 복원 없이 완료 화면으로 연다.
    return objectives.filter((goal) => goal.done && goal.archived).map((goal) => ({
      id: `objectives:${goal.id}`, executionMode: goal.executionMode, title: goal.title,
      subtitle: `${t("objectives.panel.title")} · ${objectiveStatusLabel(goal, t("objectives.graph.state.done"), language ?? "en")}`,
      activate: () => goToObjective(goal.id, theaterId, true),
    }));
  },
};

export { commodoreBoard as objectivesCommodoreBoard } from "./board-commodore.js";

export function createObjectivesClient(commodore: CommodoreClientHost) {
  const install = (ctx: ObjectivesClientDeps): (() => void) => {
      const disposeCommodore = installCommodoreHost(commodore);
      const dispose = installObjectiveState(ctx, commodore);
      // 시작 전 목표의 시작 화면도 같은 능력으로 가운데 칸에 선다.
      const disposeFresh = connectFreshConversation(ctx.conversation);
      const disposeWorldObjective = connectFreshWorldObjective(ctx.worldObjective);
      // 지휘관·구성원 메뉴는 Console 모델 로스터를 구독한다.
      const disposeRoster = installLaunchRoster(ctx.models);
      return () => { resetEvidenceViewer(); disposeRoster(); disposeWorldObjective(); disposeFresh(); disposeCommodore(); dispose(); };

  };
  const surface: ClientFeatureDescriptor = {
    id: "objectives",

    railEntries: [archivedObjectivesEntry],
    persistentComponents: [],
    // 지휘관과 담당 Objective은 한 묶음이다 — 호스트는 이 서술자로 지휘관 패널의 구성원·임무 줄을 그린다.
    objectiveRecordClusters: objectivesClusterSource,
    conversationSurfaces: [freshConversationSurface],
  };
  return { surface, install };
}
