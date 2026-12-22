import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AdmiralActivityPanel } from "../../../../features/admiral/client/admiral-activity-panel.js";
import { buildAdmiralAvatarHeaderConfig } from "../../../../features/admiral/client/admiral-context-rail.js";
import { AdmiralConversationBody } from "../../../../features/admiral/client/admiral-conversation.js";
import { collectAdmiralAskItems } from "../../../../features/admiral/client/admiral-decision-dock.js";
import {
  AdmiralNavigationContext,
  type AdmiralNavigationOverrides,
} from "../../../../features/admiral/client/admiral-nav-context.js";
import {
  ADMIRAL_SURFACE_ID,
  acknowledgeAdmiral,
  closeAdmiralRailDrawer,
  enterAdmiralPlanning,
  focusAdmiralAsk,
  loadAdmiralState,
  openAdmiralConversation,
  useAdmiralSnapshot,
} from "../../../../features/admiral/client/admiral-state.js";
import { getAdmiralT, type AdmiralLanguage } from "../../../../features/admiral/client/i18n.js";
import { useObjectivePanelDrawerMode } from "../../../../features/commodore/client/commodore-objective-panel-store.js";
import { useGlobalSettingsStore } from "../../../../features/settings/client/global-settings-store.js";
import { ContextRailHost } from "../../../../features/workspace/client/conversation/context-rail/rail.js";
import { ConversationAvatarHeader } from "../../../../features/workspace/client/conversation/conversation-avatar-header.js";
import { ConversationDockHost } from "../../../../features/workspace/client/conversation/conversation-dock-height.js";
import type { ContextRailScope } from "../../../../features/workspace/shared/context-rail.js";
import "../../../../features/admiral/client/admiral.css";

const ADMIRAL_RAIL_SCOPE: ContextRailScope = {
  kind: "surface",
  surfaceId: ADMIRAL_SURFACE_ID,
  params: {},
};

export interface CompanionAdmiralChatProps {
  readonly language: AdmiralLanguage;
  /** 사령관·목표·태스크포스를 콘솔 본 창에서 연다. 빠뜨리면 콘솔용 기본 이동으로 떨어진다. */
  readonly navigation: AdmiralNavigationOverrides;
  readonly askNonce: number;
  readonly planNonce: number;
  /** 알림이나 배지로 대화를 열 때마다 바뀐다. 입안 무대가 떠 있으면 대화로 돌아온다. */
  readonly leaveStageNonce: number;
}

function CompanionAdmiralStageContent({
  language,
  enabled,
  navigation,
  askNonce,
  planNonce,
  leaveStageNonce,
}: CompanionAdmiralChatProps & { readonly enabled: boolean }) {
  const snap = useAdmiralSnapshot();
  const settings = useGlobalSettingsStore();
  const t = getAdmiralT(language);
  const { isDrawer: isDrawerViewport } = useObjectivePanelDrawerMode();
  const focused = useRef(0);
  const branches = snap.state?.delegations;
  const drawerOpen = enabled && isDrawerViewport && snap.railDrawerOpen;

  useLayoutEffect(() => {
    if (enabled) openAdmiralConversation();
    return closeAdmiralRailDrawer;
  }, [enabled]);

  useEffect(() => {
    if (!enabled || !askNonce || askNonce === focused.current || !branches) return;
    const first = collectAdmiralAskItems(branches)[0];
    if (!first) return;
    focused.current = askNonce;
    closeAdmiralRailDrawer();
    focusAdmiralAsk(first.delegation.id, first.ask.id);
  }, [askNonce, branches, enabled]);

  const planned = useRef(0);
  const ready = enabled && snap.installed;
  useEffect(() => {
    if (!ready || !planNonce || planNonce === planned.current) return;
    planned.current = planNonce;
    // 닫혀 있던 동안 입안이 생겼거나 끝났을 수 있어 새로 읽은 뒤에 고른다.
    void loadAdmiralState(language).then(() => enterAdmiralPlanning());
  }, [language, planNonce, ready]);

  useEffect(() => {
    if (enabled && snap.state?.star.state === "complete") void acknowledgeAdmiral();
  }, [enabled, snap.state?.star.state]);

  const avatarHeaderConfig = enabled ? buildAdmiralAvatarHeaderConfig(snap, language) : null;
  const title = t("admiral.name");

  return (
    <AdmiralNavigationContext.Provider value={navigation}>
      <div
        className={`companion-chat-body conversation-column companion-admiral${avatarHeaderConfig ? " has-avatar-header" : ""}${drawerOpen ? " is-drawer-open" : ""}`}
      >
        {avatarHeaderConfig ? (
          <div
            className="conversation-pill-row companion-chat-pill-row"
            inert={drawerOpen || undefined}
            aria-hidden={drawerOpen || undefined}
          >
            <ConversationAvatarHeader
              config={avatarHeaderConfig}
              title={title}
              takeover={null}
            />
          </div>
        ) : null}
        <ContextRailHost
          scope={ADMIRAL_RAIL_SCOPE}
          headerSessionId={avatarHeaderConfig?.context?.id}
          hidden={!enabled || !snap.installed}
        >
          <div className="conversation-body is-surface">
            {enabled && snap.installed ? (
              // 새로 그리면 출항 연출까지 함께 걷힌다. 쓰던 글과 하던 입안은 이 화면 밖에 있다.
              <AdmiralConversationBody key={leaveStageNonce} quickAnswersWhenExpanded language={language} />
            ) : (
              <p className="companion-chat-empty" role="status">
                {settings.loadStatus === "pending"
                  ? t("admiral.rail.loadingMore")
                  : language === "ko"
                    ? "이 서버에서 제독을 사용할 수 없습니다."
                    : "Admiral is unavailable on this server."}
              </p>
            )}
          </div>
        </ContextRailHost>
      </div>
      {enabled && snap.installed ? <AdmiralActivityPanel language={language} /> : null}
    </AdmiralNavigationContext.Provider>
  );
}

export function CompanionAdmiralChat(props: CompanionAdmiralChatProps) {
  const settings = useGlobalSettingsStore();
  const enabled = settings.state?.experiments.admiral === true;
  const [stageEl, setStageEl] = useState<HTMLDivElement | null>(null);

  return (
    <div
      ref={setStageEl}
      className={`conversation-stage companion-admiral-stage${enabled ? " has-side-panel" : ""}`}
    >
      <ConversationDockHost.Provider value={stageEl}>
        <CompanionAdmiralStageContent {...props} enabled={enabled} />
      </ConversationDockHost.Provider>
    </div>
  );
}
