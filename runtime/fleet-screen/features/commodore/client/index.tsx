import { getActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import { subscribeCommodoreLifecycle } from "./commodore-delete-events.js";
import type { CommodoreClientDeps } from "./deps.js";
import type { ClientFeatureDescriptor } from "../../workspace/shared/feature-surfaces.js";
import type { CommodoreBoardClient } from "../../objectives/shared/commodore-board-client.js";
import type { CommodoreClientHost, CommodoreClientSnapshot } from "../shared/contracts/client.js";
import type { PaneDescriptor } from "../../workspace/shared/pane.js";
import type { RailEntryDescriptor } from "../../workspace/shared/rail.js";
import { CommodoreChatPane } from "./commodore-chat-pane.js";
import { createCommodoreInboxSection } from "./commodore-inbox-section.js";
import { GlobalPluginsEntry, GlobalPluginsStage, installCommodorePluginCatalog } from "./commodore-plugins.js";
import { installGlobalPlugins } from "./global-plugins.js";
import { installModels, modelsSettingsSection, modelsSidebarEntry, modelsStageView } from "../../models/client/models-feature.js";
import { commodoreTheaterContribution } from "./commodore-header.js";
import { commodoreMentionTargets, messageCommodoreMention } from "./commodore-mention.js";
import { installCommodoreList, readCommodoreList, subscribeCommodoreList, waitForInflightCommodoreListRefresh } from "./commodore-list.js";
import { COMMODORE_ENTRY_ID, commodoreBoardOf, commodoreDestinationShown, commodoreLanguage, commodoreName, commodoreRevision, installCommodoreState, loadCommodore, noteCommodoreLanguage, openAsks, openCommodoreMobile, readCommodore, subscribeCommodore, subscribeCommodoreLive, subscribeCommodoreMentions, type CommodoreMobileTab } from "./commodore-state.js";
import { COMMODORE_MOBILE_PANE, commodoreDestinationTrailing, MobileCommodore, PennantIcon } from "./commodore-mobile.js";
import { getT } from "./i18n/index.js";
import { registerCommodoreContextRail } from "./commodore-context-rail.js";
import { CommodoreZoneHost, commodoreConversationSurface, commodoreHomeTheater, connectCommodoreConversation, isCommodoreConversationActive, openCommodoreConversation, openCommodoreLog, openCommodoreMap, openCommodoreTasksPanel, openCommodoreTheaterSettings, subscribeCommodoreConversationActive } from "./commodore-conversation.js";
import { installCommodoreBoard } from "./board.js";
import { connectTaskforceConversation, connectTaskforceRoundtable, TaskforceHost, taskforceConversationSurface } from "./taskforce/taskforce.js";
import { installTaskforces } from "./taskforce/state.js";
import "./commodore.css";

function mobileTabForOpen(tab: string | undefined): CommodoreMobileTab {
  if (tab === "goals") return "info";
  if (tab === "info" || tab === "memory") return "info";
  if (tab === "settings") return "settings";
  return "log";
}

export const commodoreMobilePane: PaneDescriptor = {
  id: COMMODORE_MOBILE_PANE,
  role: "primary",
  mounts: ["rail"],
  title: (ctx) => commodoreName(ctx.params.commodoreId ?? ctx.consoleState.getViewedCommodoreId?.() ?? "", getT(ctx.language)),
  hideCaption: true,
  render: (ctx) => ctx.mobileBar ? <MobileCommodore ctx={ctx} /> : null,
};

export const commodoreEntry: RailEntryDescriptor = {
  id: COMMODORE_ENTRY_ID,
  title: (locale) => getT(locale)("commodore.name"),
  icon: () => <PennantIcon />,
  scope: "theater",
  panes: [COMMODORE_MOBILE_PANE],
  mobile: { desktop: false, destination: { order: 5, shown: commodoreDestinationShown, trailing: commodoreDestinationTrailing }, icon: () => <PennantIcon /> },
  attention: {
    subscribe: subscribeCommodore,
    count: (commodoreId) => commodoreId ? openAsks(commodoreId).length : 0,
    label: (count, locale) => getT(locale)("commodore.board.ask.badge", { count }),
  },
};

export function createCommodoreClient(board: CommodoreBoardClient | null) {
  const snapshots = new Map<string, CommodoreClientSnapshot>();
  let lastSnapshotRevision = -1;
  const host: CommodoreClientHost = {
    read(commodoreId, server = getActiveServer()) {
      const revision = commodoreRevision();
      if (revision !== lastSnapshotRevision) {
        snapshots.clear();
        lastSnapshotRevision = revision;
      }
      const key = `${server?.id ?? ""}\0${commodoreId}`;
      const hit = snapshots.get(key); if (hit) return hit;
      const { view } = readCommodore(commodoreId, server);
      const value = { commodoreId: view?.commodoreId ?? commodoreId, ...commodoreBoardOf(commodoreId, server), view, asks: openAsks(commodoreId, server) };
      snapshots.set(key, value); return value;
    },
    subscribe: (listener, server) => { const offState = server ? subscribeCommodoreLive(listener, server) : subscribeCommodore(listener); const offList = subscribeCommodoreList(listener, server); return () => { offState(); offList(); }; },
    ids: (server) => readCommodoreList(server).map((row) => row.commodoreId),
    waitForListRefresh: (server) => waitForInflightCommodoreListRefresh(server),
    revision: commodoreRevision,
    load: (commodoreId, server) => loadCommodore(commodoreId, false, server),
    open(commodoreId, options) {
      const theaterId = commodoreHomeTheater(commodoreId) ?? null;
      if (options?.mobile) { openCommodoreMobile(mobileTabForOpen(options.tab), commodoreId, options.tab !== undefined && options.tab !== "log"); return true; }
      if (options?.tab && options.tab !== "log") {
        if (options.tab === "goals" && isCommodoreConversationActive()) { openCommodoreTasksPanel(commodoreId); return true; }
        if ((options.tab === "info" || options.tab === "memory") && openCommodoreMap(commodoreId, null)) return true;
        if (options.tab === "settings" && openCommodoreTheaterSettings(commodoreId)) return true;
        openCommodoreMobile(mobileTabForOpen(options.tab), commodoreId, true); return true;
      }
      if (options?.revealAt !== undefined || options?.readOnly || options?.objectiveId) return openCommodoreConversation(commodoreId, options);
      openCommodoreLog(commodoreId, theaterId); return true;
    },
    language: commodoreLanguage,
    conversationActive: () => isCommodoreConversationActive(),
    subscribeConversation: (listener) => subscribeCommodoreConversationActive(listener),
  };
  const install = (ctx: CommodoreClientDeps): (() => void) => {
      const offRemoved = subscribeCommodoreLifecycle((event) => { if (event.op === "removed") snapshots.clear(); });
      const offBoard = installCommodoreBoard(board);
      const offList = installCommodoreList(ctx.consoleEvents);
      const offState = installCommodoreState(ctx);
      const offGlobalPlugins = installGlobalPlugins(ctx.consoleEvents);
      const offPluginCatalog = installCommodorePluginCatalog(ctx.consoleEvents);
      const offConversation = connectCommodoreConversation(ctx.conversation, ctx.theaterInbox);
      const offContextRail = registerCommodoreContextRail();
      const offTaskforces = installTaskforces(ctx);
      const offTaskforceConversation = connectTaskforceConversation(ctx.conversation);
      const offTaskforceRoundtable = connectTaskforceRoundtable(ctx.worldRoundtable);
      const offModels = installModels();
      return () => { offModels(); offRemoved(); offContextRail(); offTaskforceRoundtable(); offTaskforceConversation(); offTaskforces(); offConversation(); offPluginCatalog(); offGlobalPlugins(); offState(); offList(); offBoard(); snapshots.clear(); };

  };
  const plugin: ClientFeatureDescriptor = {
    id: "commodore",
    railEntries: [commodoreEntry],
    panes: [commodoreMobilePane],
    theaterContributions: [commodoreTheaterContribution],
    mentionTargets: commodoreMentionTargets,
    subscribeMentionTargets: subscribeCommodoreMentions,
    messageMentionTarget: messageCommodoreMention,
    theaterInboxSections: [createCommodoreInboxSection((id, language) => <CommodoreChatPane commodoreId={id} language={language} />)],
    // 「모델」(모든 사령관 공통 라우팅 풀·공급자 연결)은 「플러그인」 바로 위에 선다 — 같은 placement 안에서는 등록 순서를 따른다.
    sidebarTopEntries: [modelsSidebarEntry, { id: "global-plugins", placement: "last", render: () => <GlobalPluginsEntry /> }],
    stageViews: [modelsStageView, { id: "global-plugins", render: () => <GlobalPluginsStage /> }],
    settingsSections: [modelsSettingsSection],
    persistentComponents: [
      { id: "commodore-language", render: ({ language }) => { if (language) noteCommodoreLanguage(language); return null; } },
      { id: "commodore-zone", render: () => <CommodoreZoneHost /> },
      { id: "taskforce-host", render: () => <TaskforceHost /> },
    ],
    conversationSurfaces: [commodoreConversationSurface, taskforceConversationSurface],
  };
  return { plugin, host, install };
}
