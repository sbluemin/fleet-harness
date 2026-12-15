import type { ObjectivesClientDeps } from "./deps.js";
import type { ClientFeatureDescriptor } from "../../workspace/shared/feature-surfaces.js";
import type { CommodoreClientHost } from "../../commodore/shared/contracts/client.js";
import type { PaneDescriptor } from "../../workspace/shared/pane.js";
import type { RailEntryDescriptor } from "../../workspace/shared/rail.js";

import { installCommodoreHost } from "./board-commodore.js";
import { objectivesClusterSource } from "./clusters.js";
import { installLaunchRoster } from "./launch-control.js";
import { connectFreshConversation, freshConversationSurface, goToObjective } from "./fresh-conversation.js";
import { getT } from "./i18n/index.js";
import { resetEvidenceViewer } from "./evidence-viewer.js";
import { viewedCommodoreId, installObjectiveState, loadBoard, objectivesApi } from "./objectives-state.js";
import "./objectives.css";

const OBJECTIVES_ENTRY_ID = "objectives";
export const OBJECTIVE_SURFACE_ID = "objectives";

const ObjectiveIcon = () => (
  <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2.5 4.5l1.2 1.2 2-2.4M2.5 8.5l1.2 1.2 2-2.4M2.5 12.5l1.2 1.2 2-2.4M8 4.5h5.5M8 8.5h5.5M8 12.5h3.5" />
  </svg>
);

export const objectivesPane: PaneDescriptor = {
  id: OBJECTIVE_SURFACE_ID,
  role: "primary",
  mounts: ["rail"],
  title: (ctx) => getT(ctx.language)("objectives.panel.title"),
  widthClass: "standard",
  render: () => null,
};

export const objectivesEntry: RailEntryDescriptor = {
  id: OBJECTIVES_ENTRY_ID,
  title: (locale) => getT(locale)("objectives.panel.title"),
  icon: () => <ObjectiveIcon />,
  scope: "theater",
  opensWithoutTheater: true,
  panes: [OBJECTIVE_SURFACE_ID],
  conversationTab: true,
  search: async ({ query, theaterId, limit, language }) => {
    const api = objectivesApi();
    if (!api) return [];
    // 팔레트 검색은 지금 화면이 가리키는 사령관의 보드에서 찾는다 — Theater 에서 주인을 찾지 않는다.
    const commodoreId = viewedCommodoreId();
    if (!commodoreId) return [];
    await loadBoard(api, commodoreId);
    const response = await api.fetch("/objectives/palette-search", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ commodoreId, query, limit }) });
    if (!response.ok) return [];
    const result = await response.json() as { objectives: { id: string; title: string; done?: boolean }[] };
    const t = getT(language);
    const subtitle = t("objectives.palette.subtitle");
    // 완료로 지휘관이 보관된 목표는 복원하지 않고 가운데 칸의 완료 화면으로 연다 — 범위 넓히기는 그 화면의 입력창이 받는다.
    return result.objectives.map((objective) => ({
      id: `objectives:${objective.id}`, title: objective.title, subtitle: objective.done ? `${subtitle} · ${t("objectives.graph.state.done")}` : subtitle,
      activate: () => goToObjective(objective.id, theaterId, !!objective.done),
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
      // 지휘관·구성원 메뉴는 Console 모델 로스터를 구독한다.
      const disposeRoster = installLaunchRoster(ctx.models);
      return () => { resetEvidenceViewer(); disposeRoster(); disposeFresh(); disposeCommodore(); dispose(); };

  };
  const surface: ClientFeatureDescriptor = {
    id: "objectives",

    railEntries: [objectivesEntry],
    panes: [objectivesPane],
    persistentComponents: [],
    // 지휘관과 담당 Objective은 한 묶음이다 — 호스트는 이 서술자로 지휘관 패널의 구성원·임무 줄을 그린다.
    objectiveRecordClusters: objectivesClusterSource,
    conversationSurfaces: [freshConversationSurface],
  };
  return { surface, install };
}
