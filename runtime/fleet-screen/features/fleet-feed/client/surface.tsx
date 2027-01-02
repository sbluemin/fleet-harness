import { useContext, useMemo, useRef, useSyncExternalStore, type ComponentProps } from "react";
import { fleetCommodores } from "../../../core/client/src/integration/fleet-read.js";
import { isMachineOff } from "../../../core/client/src/integration/fleet-machines.js";
import { createListenerSet } from "../../../core/client/src/integration/listener-set.js";
import { MachineScope } from "../../../core/client/src/runtime/machine-scope.js";
import { useConsoleLocale } from "../../../core/client/src/i18n/index.js";
import { CommodoreAvatar } from "../../commodore/client/commodore-avatar.js";
import { useCommodoreChatWidth } from "../../commodore/client/commodore-chat-width.js";
import { openCommodoreConversation } from "../../commodore/client/commodore-conversation-nav.js";
import { useCommodoreMongleState } from "../../commodore/client/commodore-header.js";
import { ObjectivePanelShell } from "../../commodore/client/commodore-objective-panel.js";
import { useObjectivePanelDrawerMode } from "../../commodore/client/commodore-objective-panel-store.js";
import { CommodorePanelHostContext } from "../../commodore/client/commodore-panel-host.js";
import { commodoreRevision, openAsks, subscribeCommodore } from "../../commodore/client/commodore-state.js";
import { TaskforceActivityGlyph } from "../../commodore/client/taskforce/taskforce-activity-panel.js";
import { taskforceAccent } from "../../commodore/client/taskforce/taskforce-accent.js";
import { openCommanderConversation } from "../../objectives/client/commanders/commander-navigation.js";
import { registerContextRailProvider, type ContextRailProvider } from "../../workbench/client/conversation/context-rail/registry.js";
import { selectAdmiral } from "../../workbench/client/conversation/show-console-chat.js";
import type { ContextRailExtraItem } from "../../workbench/shared/context-rail.js";
import type { ConversationSurfaceDescriptor } from "../../workbench/shared/conversation-surfaces.js";
import type { ClientFeatureDescriptor } from "../../workbench/shared/feature-surfaces.js";
import type { FleetFeedTarget } from "../shared/call.js";
import { FleetFeedConversation } from "./fleet-feed-conversation.js";
import { FleetFeedViewPicker } from "./feed-view-picker.js";
import { useFleetFeedPrefs } from "./feed-prefs.js";
import { FleetFeedGlyph, fleetFeedName } from "./identity.js";
import { connectFleetFeedConversation, FLEET_FEED_SURFACE_ID, leaveFleetFeedFor } from "./nav.js";
import { feedText } from "./i18n.js";

/** 콘솔의 가운데 화면과 오른쪽 세로 줄(활동, 볼 것, 멤버). 바탕화면의 가운데 칸도 같은 것을 쓴다. */

const finding = createListenerSet();
let query = "";
/** 콘솔에서 찾는 말. 세로 줄의 「볼 것」에서 적고 대화가 읽는다. 새로 열면 비어 있다. */
const readQuery = (): string => query;
function setQuery(next: string): void { query = next; finding.emit(); }
const clearQuery = (): void => setQuery("");
const useQuery = (): string => useSyncExternalStore(finding.subscribe, readQuery, readQuery);

/** 누른 사람과의 대화를 연다. 돌아가는 단추가 이 자리로 데려오게 온 길을 남긴다. */
function openFrom(target: FleetFeedTarget): void {
  if (target.kind === "admiral") { selectAdmiral(); leaveFleetFeedFor("admiral"); }
  else if (target.kind === "commodore") { openCommodoreConversation(target.commodoreId); leaveFleetFeedFor(target.commodoreId); }
  else if (target.kind === "crew") { openCommanderConversation("", target.objectiveId); leaveFleetFeedFor(target.objectiveId); }
}

/** `open`은 가운데 화면의 주인이 제 길로 여는 방법이다. */
export function FleetFeedSurfaceBody({ language, open = openFrom }: { readonly language: "en" | "ko"; readonly open?: (target: FleetFeedTarget) => void }) {
  return <FleetFeedConversation language={language} query={useQuery()} onClearQuery={clearQuery} chatWidth={useCommodoreChatWidth()} onOpenSpeaker={open} composer={CONSOLE_COMPOSER} />;
}
const CONSOLE_COMPOSER = { showWidth: true } as const;

interface CrewRow { readonly commodoreId: string; readonly name: string; readonly state: "asking" | "working" | "resting" | "away" }
const STATE_RANK: Readonly<Record<CrewRow["state"], number>> = { asking: 0, working: 1, resting: 2, away: 3 };

function useCrewRows(): readonly (CrewRow & { readonly server: ReturnType<typeof fleetCommodores.get>[number]["server"] })[] {
  const rows = fleetCommodores.use();
  const revision = useSyncExternalStore(subscribeCommodore, commodoreRevision, commodoreRevision);
  return useMemo(() => rows.map(({ server, item }) => ({
    server, commodoreId: item.commodoreId, name: item.alias || item.label || item.commodoreId.slice(0, 8),
    state: isMachineOff(server) && rows.some((row) => row.server !== server) ? "away" as const
      : openAsks(item.commodoreId, server).length > 0 ? "asking" as const : item.run?.phase === "turn" ? "working" as const : "resting" as const,
  })), [rows, revision]); // eslint-disable-line react-hooks/exhaustive-deps -- `revision`이 질문의 변화를 알린다.
}

function CrewAvatar({ commodoreId, name, size, className }: { readonly commodoreId: string; readonly name: string; readonly size: number; readonly className?: string }) {
  return <CommodoreAvatar commodoreId={commodoreId} state={useCommodoreMongleState(commodoreId)} size={size} label={name} decorative {...(className ? { className } : {})} />;
}

/** 누가 지금 무엇을 하는지. 답을 기다리는 사람, 일하는 사람이 먼저 선다. 누르면 그 사람과의 대화로 간다. */
export function FleetFeedActivityPanel({ language }: { readonly language: "en" | "ko" }) {
  const text = feedText(language);
  const host = useContext(CommodorePanelHostContext);
  const rows = useCrewRows();
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const ordered = useMemo(() => rows.map((row, index) => ({ row, index })).sort((a, b) => STATE_RANK[a.row.state] - STATE_RANK[b.row.state] || a.index - b.index).map(({ row }) => row), [rows]);
  const sizes = useObjectivePanelDrawerMode();
  if (!host) return null;
  const close = (): void => host.setOpen(false);
  return (
    <ObjectivePanelShell
      contextKey={FLEET_FEED_SURFACE_ID}
      visible={host.open}
      isDrawerViewport={host.isDrawer}
      dockStageWidth={host.dockStageWidth || sizes.dockStageWidth}
      areaWidth={host.areaWidth || sizes.areaWidth}
      language={language}
      accent={taskforceAccent}
      panelMode="single"
      closeButtonRef={closeButtonRef}
      onCloseDrawer={close}
      onEscape={(event) => { event.preventDefault(); if (host.isDrawer) event.stopPropagation(); close(); }}
      widthKey={host.widthKey}
      tab={{ id: "activity", label: text("activity"), icon: <TaskforceActivityGlyph />, tabsAriaLabel: text("activity") }}
      returnFocusSelector='[data-edge-chip="activity"]'
      testId="fleet-feed-activity-panel"
      renderBody={() => (
        <div className="commodore-objective-panel-scroll fleet-feed-activity">
          <ul className="taskforce-activity-tree" aria-label={text("activity")}>
            {ordered.map(({ server, commodoreId, name, state }) => (
              <li key={commodoreId} className="taskforce-activity-branch is-empty">
                <MachineScope machine={server}>
                  <button type="button" className={`taskforce-activity-commodore-link${state === "resting" || state === "away" ? " is-quiet" : ""}`} aria-label={`${text("open", { name })}, ${text(state)}`}
                    onClick={() => { if (host.isDrawer) close(); host.openCommodore(commodoreId); leaveFleetFeedFor(commodoreId); }}>
                    <CrewAvatar commodoreId={commodoreId} name={name} size={22} className="taskforce-activity-commodore-avatar" />
                    <span className="taskforce-activity-commodore-name">{name}</span>
                    <span className="taskforce-activity-commodore-status">{text(state)}</span>
                  </button>
                </MachineScope>
              </li>
            ))}
          </ul>
        </div>
      )}
    />
  );
}

const glyph = (path: string) => <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={path} /></svg>;
const SEE_GLYPH = glyph("M2 5h6m4 0h2M2 11h2m4 0h6M10 3v4M6 9v4");
const MEMBERS_GLYPH = glyph("M9.5 5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0ZM2 13c0-4.8 10-4.8 10 0m-.5-10a2.4 2.4 0 0 1 0 4.5M13 9.4q2 .8 2 3.4");

function SeeCard({ language }: { readonly language: "en" | "ko" }) {
  return <FleetFeedViewPicker language={language} query={useQuery()} onQuery={setQuery} />;
}

function MembersCard({ language, onOpen }: { readonly language: "en" | "ko"; readonly onOpen: (commodoreId: string) => void }) {
  const text = feedText(language);
  const rows = useCrewRows();
  return (
    <div className="taskforce-details workbench-avatar-panel" style={taskforceAccent}>
      <div className="taskforce-member-list">
        {rows.map(({ server, commodoreId, name, state }) => (
          <MachineScope key={commodoreId} machine={server}>
            <div className="taskforce-member" data-away={state === "away" || undefined}>
              <button type="button" className="taskforce-member-open" aria-label={text("open", { name })} onClick={() => onOpen(commodoreId)}>
                <CrewAvatar commodoreId={commodoreId} name={name} size={28} /><strong>{name}</strong>
              </button>
            </div>
          </MachineScope>
        ))}
      </div>
    </div>
  );
}

const FleetFeedRail: ContextRailProvider = ({ scope, children }) => {
  const open = scope.kind === "surface" && scope.surfaceId === FLEET_FEED_SURFACE_ID;
  return open ? <FleetFeedRailItems>{children}</FleetFeedRailItems> : null;
};

function FleetFeedRailItems({ children }: { readonly children: ComponentProps<ContextRailProvider>["children"] }) {
  const language = useConsoleLocale() === "ko" ? "ko" : "en";
  const text = feedText(language);
  const host = useContext(CommodorePanelHostContext);
  const rows = useCrewRows();
  const { view } = useFleetFeedPrefs();
  const searching = useQuery().trim() !== "";
  const asking = rows.filter(({ state }) => state === "asking").length;
  const working = rows.filter(({ state }) => state === "working").length;
  const name = fleetFeedName(language);
  const openMember = (commodoreId: string): void => {
    if (host) host.openCommodore(commodoreId); else openCommodoreConversation(commodoreId);
    leaveFleetFeedFor(commodoreId);
  };
  const extras: readonly ContextRailExtraItem[] = [
    {
      id: "activity", label: text("activity"), icon: <TaskforceActivityGlyph />, value: text("activity"), badge: asking || undefined,
      dot: asking === 0 && working > 0, pressed: host?.open === true, onPress: () => host?.setOpen(!host.open), separateFromSessions: true,
      bubbleTitle: text("activity"), bubbleDetail: asking ? `${text("asking")} ${asking}` : working ? `${text("working")} ${working}` : text("resting"),
      panelTitle: text("activity"), render: () => null,
    },
    {
      id: "fleet-feed:see", label: text("see"), icon: SEE_GLYPH, value: text("see"), dot: searching || view !== "all",
      bubbleTitle: text("see"), panelTitle: text("see"), panelSubtitle: name, render: () => <SeeCard language={language} />,
    },
    {
      id: "fleet-feed:members", label: text("members"), icon: MEMBERS_GLYPH, value: text("members"), bubbleTitle: text("members"),
      bubbleDetail: text("people", { count: rows.length }), panelTitle: text("members"), panelSubtitle: name,
      render: (close) => <MembersCard language={language} onOpen={(commodoreId) => { close(); openMember(commodoreId); }} />,
    },
  ];
  return <>{children([], extras, { accent: taskforceAccent, quota: true })}</>;
}

const surface: ConversationSurfaceDescriptor = {
  id: FLEET_FEED_SURFACE_ID,
  title: ({ language }) => fleetFeedName(language),
  mark: () => <FleetFeedGlyph size={16} />,
  render: ({ language }) => <FleetFeedSurfaceBody language={language} />,
};

/** 대화 종류로 등록한다. */
export const fleetFeedFeature: ClientFeatureDescriptor = { id: FLEET_FEED_SURFACE_ID, conversationSurfaces: [surface] };

export function installFleetFeed(deps: { readonly conversation: Parameters<typeof connectFleetFeedConversation>[0] }): () => void {
  const offs = [connectFleetFeedConversation(deps.conversation), registerContextRailProvider(FleetFeedRail)];
  return () => { for (const off of offs) off(); };
}
