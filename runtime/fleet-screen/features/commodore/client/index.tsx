import { getActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import { subscribeCommodoreLifecycle } from "./commodore-delete-events.js";
import type { CommodoreClientDeps } from "./deps.js";
import type { ClientFeatureDescriptor } from "../../workspace/shared/feature-surfaces.js";
import type { CommodoreBoardClient } from "../../objectives/shared/commodore-board-client.js";
import type { CommodoreClientHost, CommodoreClientSnapshot } from "../shared/contracts/client.js";
import type { PaneDescriptor } from "../../workspace/shared/pane.js";
import type { RailEntryDescriptor } from "../../workspace/shared/rail.js";
import { commodoreInboxSection } from "./commodore-inbox-section.js";
import { GlobalPluginsHost, GlobalPluginsEntry, GlobalPluginsStage, installCommodorePluginCatalog } from "./commodore-plugins.js";
import { installGlobalPlugins } from "./global-plugins.js";
import { installModels, modelsSettingsSection, modelsSidebarEntry, modelsStageView } from "../../ai-gateway/client/models-feature.js";
import { COMMODORE_MOBILE_PANE, commodoreDestinationTrailing, MobileCommodore, PennantIcon } from "./commodore-mobile.js";
import { commodoreTheaterContribution } from "./commodore-header.js";
import { commodoreMentionTargets, messageCommodoreMention } from "./commodore-mention.js";
import { installCommodoreList, readCommodoreList, subscribeCommodoreList, waitForInflightCommodoreListRefresh } from "./commodore-list.js";
import { COMMODORE_ENTRY_ID, commodoreBoardOf, commodoreDestinationShown, commodoreLanguage, commodoreName, commodoreRevision, commodoreTabOf, installCommodoreState, loadCommodore, noteCommodoreLanguage, openAsks, openCommodoreMobile, readCommodore, subscribeCommodore, subscribeCommodoreMentions } from "./commodore-state.js";
import { registerCommodoreContextRail } from "./commodore-context-rail.js";
import { CommodoreZoneHost, commodoreConversationSurface, commodoreHomeTheater, connectCommodoreConversation, isCommodoreConversationActive, openCommodoreConversation, openCommodoreLog, openCommodoreMap, openCommodoreTasksPanel, openCommodoreTheaterSettings, subscribeCommodoreConversationActive } from "./commodore-conversation.js";
import { installCommodoreBoard } from "./board.js";
import { getT } from "./i18n/index.js";
import { connectTaskforceConversation, TaskforceHost, taskforceConversationSurface } from "./taskforce/taskforce.js";
import { installTaskforces } from "./taskforce/state.js";
import "./commodore.css";

/** 모바일 사령관 화면 — 바로가기 목적지 「사령관」의 본문. 데스크톱은 사이드바 줄과 「사령관 기록」 시트를 그대로 쓴다. */
export const commodoreMobilePane: PaneDescriptor = {
  id: COMMODORE_MOBILE_PANE,
  role: "primary",
  mounts: ["rail"],
  title: (ctx) => commodoreName(ctx.params.commodoreId ?? ctx.consoleState.getViewedCommodoreId?.() ?? "", getT(ctx.language)),
  hideCaption: true,
  render: (ctx) => ctx.mobileBar ? <MobileCommodore ctx={ctx} /> : null,
};

/**
 * 폰 전용 엔트리 — 실험 기능 「자율 운영」이 켜져 있을 때 「사령관」 목적지로 선다. 폰 홈의 사령관 행이 그 화면을 연다(바로가기 시트에는 서지 않는다).
 * 데스크톱 레일에는 오르지 않는다(`mobile.desktop: false`) — 팔레트의 사령관 행은 호스트가 Theater Inbox 섹션(`commodoreInboxSection`)에서 세운다.
 */
export const commodoreEntry: RailEntryDescriptor = {
  id: COMMODORE_ENTRY_ID,
  title: (locale) => getT(locale)("commodore.name"),
  icon: () => <PennantIcon />,
  scope: "theater",
  panes: [COMMODORE_MOBILE_PANE],
  // 목적지 order 5(「목표」 목적지 10 앞). 칩 오른쪽 칸은 자율 운영 루프의 상태(S-53 CM-1c)다.
  mobile: { desktop: false, destination: { order: 5, shown: commodoreDestinationShown, trailing: commodoreDestinationTrailing }, icon: () => <PennantIcon /> },
  // 사령관 칩 배지 — 사령관이 사람에게 물어 답을 기다리는 질문 수(`openAsks`). 행은 「목표」의 확인 필요가 같은 질문을 이미 세우므로 두지 않는다.
  attention: {
    subscribe: subscribeCommodore,
    count: (commodoreId) => commodoreId ? openAsks(commodoreId).length : 0,
    label: (count, locale) => getT(locale)("commodore.board.ask.badge", { count }),
  },
};


export function createCommodoreClient(board: CommodoreBoardClient | null) {
  const snapshots = new Map<string, { readonly serverId: string | null; readonly revision: number; readonly value: CommodoreClientSnapshot }>();
  let lastSnapshotServerId: string | null = null;
  let lastSnapshotRevision = -1;
  const host: CommodoreClientHost = {
    read(commodoreId) {
      const serverId = getActiveServer()?.id ?? null;
      const revision = commodoreRevision();
      if (serverId !== lastSnapshotServerId || revision !== lastSnapshotRevision) {
        snapshots.clear();
        lastSnapshotServerId = serverId;
        lastSnapshotRevision = revision;
      }
      const hit = snapshots.get(commodoreId); if (hit?.revision === revision && hit.serverId === serverId) return hit.value;
      const value = { commodoreId: readCommodore(commodoreId).view?.commodoreId ?? commodoreId, ...commodoreBoardOf(commodoreId), view: readCommodore(commodoreId).view, asks: openAsks(commodoreId) };
      snapshots.set(commodoreId, { serverId, revision, value }); return value;
    },
    subscribe: (listener) => { const offState = subscribeCommodore(listener); const offList = subscribeCommodoreList(listener); return () => { offState(); offList(); }; },
    ids: () => readCommodoreList().map((row) => row.commodoreId),
    waitForListRefresh: () => waitForInflightCommodoreListRefresh(),
    revision: commodoreRevision,
    load: (commodoreId) => loadCommodore(commodoreId),
    open(commodoreId, options) {
      const theaterId = commodoreHomeTheater(commodoreId) ?? null;
      // 폰 화면의 문맥은 기억된 Theater가 아니라 사령관 UUID다. 빠진 Theater 이름이 부제로 남지 않는다.
      if (options?.mobile) { openCommodoreMobile(options?.tab === "goals" ? "info" : commodoreTabOf(options?.tab) ?? "log", commodoreId); return true; }
      if (options?.tab && options.tab !== "log") {
        // 데스크톱 대화 배치에서는 사령관 대화와 해당 패널·지도·설정을 직접 연다 — 모바일 전용 레일 엔트리로 보내면 빈 데스크톱 화면에 착지한다.
        if (options.tab === "goals" && isCommodoreConversationActive()) { openCommodoreTasksPanel(commodoreId); return true; }
        if ((options.tab === "info" || options.tab === "memory") && openCommodoreMap(commodoreId, null)) return true;
        if (options.tab === "settings" && openCommodoreTheaterSettings(commodoreId)) return true;
        openCommodoreMobile(options.tab === "goals" ? "info" : commodoreTabOf(options.tab) ?? "log", commodoreId); return true;
      }
      if (options?.revealAt !== undefined || options?.readOnly || options?.objectiveId) return openCommodoreConversation(commodoreId, options);
      openCommodoreLog(commodoreId, theaterId); return true;
    },
    language: commodoreLanguage,
    conversationActive: () => isCommodoreConversationActive(),
    subscribeConversation: (listener) => subscribeCommodoreConversationActive(listener),
  };
  const install = (ctx: CommodoreClientDeps): (() => void) => {
      const offRemoved = subscribeCommodoreLifecycle((event) => { if (event.op === "removed") snapshots.delete(event.commodoreId); });
      const offBoard = installCommodoreBoard(board);
      const offList = installCommodoreList(ctx.consoleEvents);
      const offState = installCommodoreState(ctx);
      const offGlobalPlugins = installGlobalPlugins(ctx.consoleEvents);
      const offPluginCatalog = installCommodorePluginCatalog(ctx.consoleEvents);
      const offConversation = connectCommodoreConversation(ctx.conversation, ctx.theaterInbox);
      const offContextRail = registerCommodoreContextRail();
      const offTaskforces = installTaskforces(ctx);
      const offTaskforceConversation = connectTaskforceConversation(ctx.conversation);
      const offModels = installModels();
      return () => { offModels(); offRemoved(); offContextRail(); offTaskforceConversation(); offTaskforces(); offConversation(); offPluginCatalog(); offGlobalPlugins(); offState(); offList(); offBoard(); snapshots.clear(); };

  };
  const plugin: ClientFeatureDescriptor = {
    id: "commodore",

    railEntries: [commodoreEntry],
    panes: [commodoreMobilePane],
    theaterContributions: [commodoreTheaterContribution],
    mentionTargets: commodoreMentionTargets,
    subscribeMentionTargets: subscribeCommodoreMentions,
    messageMentionTarget: messageCommodoreMention,
    theaterInboxSections: [commodoreInboxSection],
    // 「모델」(모든 사령관 공통 라우팅 풀·공급자 연결)은 「플러그인」 바로 위에 선다 — 같은 placement 안에서는 등록 순서를 따른다.
    sidebarTopEntries: [modelsSidebarEntry, { id: "global-plugins", placement: "last", render: () => <GlobalPluginsEntry /> }],
    stageViews: [modelsStageView, { id: "global-plugins", render: () => <GlobalPluginsStage /> }],
    settingsSections: [modelsSettingsSection],
    persistentComponents: [
      { id: "global-plugins", render: () => <GlobalPluginsHost /> },
      { id: "commodore-language", render: ({ language }) => { if (language) noteCommodoreLanguage(language); return null; } },
      { id: "commodore-zone", render: () => <CommodoreZoneHost /> },
      { id: "taskforce-host", render: () => <TaskforceHost /> },
    ],
    conversationSurfaces: [commodoreConversationSurface, taskforceConversationSurface],
  };
  return { plugin, host, install };
}
