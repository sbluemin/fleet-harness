import { useCallback, useMemo, useState } from "react";
import type { MemoryEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/memory";

import type { AdmiralNavigationOverrides } from "../../../../features/admiral/client/admiral-nav-context.js";
import { actionFailureWord } from "../../../../features/commodore/client/commodore-chat.js";
import { CommodoreChatPane } from "../../../../features/commodore/client/commodore-chat-pane.js";
import { useCommodoreChatWidth } from "../../../../features/commodore/client/commodore-chat-width.js";
import {
  CommodoreBrowserReturnStrip,
  CommodoreBrowserTabPreviews,
  CommodoreComputerScreenShare,
} from "../../../../features/commodore/client/commodore-conversation.js";
import { openCommodoreConversation } from "../../../../features/commodore/client/commodore-conversation-nav.js";
import { CommodoreDescription, fillCommodoreComposerDraft } from "../../../../features/commodore/client/commodore-inbox-section.js";
import { requestCommodoreMapEdit, setCommodoreMapMode, useCommodoreMapEditRequest, useCommodoreMapMode } from "../../../../features/commodore/client/commodore-map/map-mode.js";
import { formatMemoryReviewDraft, mapPanelFacts } from "../../../../features/commodore/client/commodore-map/map-panel.js";
import { CommodoreMapScreen } from "../../../../features/commodore/client/commodore-map/map-view.js";
import { useCommodoreView } from "../../../../features/commodore/client/commodore-state.js";
import { getT } from "../../../../features/commodore/client/i18n/index.js";
import { TaskforceBody } from "../../../../features/commodore/client/taskforce/taskforce.js";
import { useCommodoreOpenUIPort } from "../../../../features/commodore/client/openui-ports.js";
import type { AgentConversationProps } from "../../../../features/execution/shared/chat-renderer.js";
import { ShareStackHost } from "../../../../foundation/share-card/index.js";

/**
 * 제독 대화창에서 고른 사령관의 대화. 가운데 화면과 같은 `CommodoreChatPane`이고,
 * 목표와 다른 사령관을 여는 길만 이 창이 놓인 곳을 따른다.
 */
export function CompanionCommodoreBody({ commodoreId, openSingleReview, language, navigation }: {
  readonly openSingleReview: boolean;
  readonly commodoreId: string;
  readonly language: "en" | "ko";
  readonly navigation: AdmiralNavigationOverrides;
}) {
  const t = getT(language);
  const view = useCommodoreView(commodoreId);
  const mapMode = useCommodoreMapMode(commodoreId);
  const editRequest = useCommodoreMapEditRequest(commodoreId);
  const chatWidth = useCommodoreChatWidth();
  const [mapFailure, setMapFailure] = useState<string | null>(null);
  const failMap = useCallback((error: unknown) => setMapFailure(actionFailureWord(t, error)), [t]);
  const clearMapFailure = useCallback(() => setMapFailure(null), []);
  const showChat = useCallback(() => setCommodoreMapMode(commodoreId, "chat"), [commodoreId]);

  const openObjective = useCallback((objectiveId: string) => navigation.openObjective?.(objectiveId, commodoreId), [commodoreId, navigation]);
  const openReportObjective = useCallback((objectiveId: string, ownerId?: string) => navigation.openObjective?.(objectiveId, ownerId ?? commodoreId), [commodoreId, navigation]);
  const openUIOpen = useCommodoreOpenUIPort(commodoreId, openObjective, navigation.openCommodore ?? openCommodoreConversation);
  const openBoardAction = useMemo<AgentConversationProps["openBoardAction"]>(() => ({
    label: t("commodore.trail.open"),
    open: (entry) => { if (entry.objectiveId) openObjective(entry.objectiveId); },
  }), [openObjective, t]);
  const requestReview = useCallback((entry: MemoryEntry) => {
    fillCommodoreComposerDraft(commodoreId, formatMemoryReviewDraft(t, entry), { preserveExisting: true });
    showChat();
  }, [commodoreId, showChat, t]);

  return (
    <CommodoreChatPane
      commodoreId={commodoreId}
      language={language}
      openSingleReview={openSingleReview}
      onOpenReportObjective={openReportObjective}
      openBoardAction={openBoardAction}
      openUIOpen={openUIOpen}
      inlineWorking="persistent"
      composerTopEntries
      composerSettings
      composerActions
      composerNamed
      chatWidth={chatWidth}
      separateObjectives
      alternateBody={mapMode === "map" && view ? (
        <CommodoreMapScreen
          t={t}
          commodoreId={commodoreId}
          state={view.state}
          facts={mapPanelFacts(view.run, view.defaults.model)}
          floatingPanel
          onQuickEdit={(target) => { clearMapFailure(); requestCommodoreMapEdit(commodoreId, target); }}
          onPanelClear={clearMapFailure}
          editors={() => ({
            description: <CommodoreDescription key={commodoreId} t={t} commodoreId={commodoreId} description={view.state.description} {...(editRequest?.target === "desc" ? { autoEditKey: editRequest.nonce } : {})} onFail={failMap} onClear={clearMapFailure} />,
          })}
          failureLine={mapFailure ? <p className="objectives-commodore-failure" role="alert">{mapFailure}</p> : null}
          onRequestReview={requestReview}
          onOpenObjective={openObjective}
          onExit={showChat}
        />
      ) : null}
      beforeLog={mapMode === "chat" ? <CommodoreBrowserReturnStrip commodoreId={commodoreId} /> : null}
      afterLog={mapMode === "chat" ? (
        <ShareStackHost language={language}>
          <CommodoreComputerScreenShare commodoreId={commodoreId} language={language} />
          <CommodoreBrowserTabPreviews commodoreId={commodoreId} language={language} />
        </ShareStackHost>
      ) : null}
    />
  );
}

/** 제독 대화창에서 고른 태스크포스의 대화. 받는 사람은 입력창 위 줄이 알린다. */
export function CompanionTaskforceBody({ taskforceId, request, language, navigation }: {
  readonly taskforceId: string;
  /** 이 말부터 보인다. */
  readonly request?: { readonly seq: number } | undefined;
  readonly language: "en" | "ko";
  readonly navigation: AdmiralNavigationOverrides;
}) {
  const chatWidth = useCommodoreChatWidth();
  const openObjective = useCallback((commodoreId: string, objectiveId: string) => navigation.openObjective?.(objectiveId, commodoreId), [navigation]);
  return <TaskforceBody id={taskforceId} request={request} language={language} chatWidth={chatWidth} onOpenReportDetail={openObjective} onOpenBoardAction={openObjective} />;
}
