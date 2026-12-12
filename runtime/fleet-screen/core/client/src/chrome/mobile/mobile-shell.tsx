import { pluginRuntimeState } from "../../../../../features/execution/client/objective-activity.js";
import { publishConversationClusters, publishConversationSubject } from "../../../../../features/workspace/client/conversation/conversation-slots.js";
import { useObjectiveClusters } from "../../../../../features/workspace/client/objective-clusters.js";
import { useContext, useEffect, useState } from "react";

import type { ConsoleTheme } from "@fleet-console/protocol/features/settings/shared/theme";
import type { ObjectiveKindDescriptor, ObjectiveRuntimeHydration, ObjectiveRuntimeState } from "../../../../../features/execution/shared/client-contract.js";

import type { createHostCapabilities } from "../../integration/feature-capabilities.js";

import { useT } from "../../i18n/index.js";
import { selectNestedBody, focusObjective } from "../../integration/store.js";
import type { ObjectiveRecord, ObjectiveNotification } from "../../integration/types.js";
import { useOptionalActiveServerStore, useOptionalSlotValue } from "../../runtime/screen-context.js";
import { MobileCommandBoard } from "../../../../../features/workspace/client/command-board/command-board.js";
import { useCommandBoardEnabled, useCommandBoardSettingKnown } from "../../../../../features/workspace/client/command-board/command-board-experiment.js";
import { openCommanderConversation } from "../../../../../features/workspace/client/commander-tab/commander-navigation.js";
import { useClaimMobileBar } from "./mobile-bar-context.js";
import { MobileIcon } from "./mobile-icons.js";
import { MobilePluginScreen } from "./mobile-plugin-screen.js";
import { MobileSessionView } from "./mobile-session-view.js";
import { MobileTools } from "./mobile-tools.js";
import { getMobileDestination, setMobileDestination, setMobileReturnDestination, useMobileDestination, useMobileTool } from "./mobile-store.js";
import { openMobileConversation, openMobileHome } from "./mobile-shortcut-sheet.js";
import { useConsoleState } from "../../hooks/use-store.js";
import { MobileArchiveScreen } from "./mobile-archive-screen.js";
import { MobileSearchScreen } from "./mobile-search-screen.js";
import { MobileAttentionScreen } from "./mobile-attention-screen.js";
import { MobileConversationInfo } from "./mobile-conversation-info.js";
import { MobileHome } from "./mobile-home.js";
import { MobileFoldList, MobileFoldWidth } from "./mobile-fold-list.js";
import { openMobileHomeCommodore, useMobileConsoleArrival, useMobileConsolesSeamless, useMobileFirstPaintSignal } from "./mobile-consoles.js";
import { useCommodoreList, useMobileCommodoreSelection } from "../../../../../features/commodore/client/commodore-list.js";
import { requestCommodoreCreate } from "../../../../../features/commodore/client/commodore-create-modal.js";
import { rememberArchivedTitle } from "./mobile-toast.js";
import { closeMobileObjective, readMobileObjectiveId, replaceMobileObjectiveId } from "./mobile-objective-url.js";
import "../../styles/mobile.css";

/**
 * `/objectives` 안의 화면. 홈은 대화 목록이고 — 열린 Objective이 `?op=` 한 곳에 있으면 그 Objective 화면이 홈 자리에 선다.
 * 그 밖의 화면(확인 필요, 검색, 플러그인 목록, 플러그인이 올린 목적지)은 고른 목적지가 정한다. 다른 목적지로 갔다 돌아와도
 * 열린 Objective은 그 자리에 그대로 있다.
 */
export function MobileShell({ objectiveRecords, activeObjectiveId, objectiveRecordRuntime, objectiveRecordRuntimeHydration, objectiveRecordNotifications: _objectiveRecordNotifications, theme, language, objectiveRecordKinds, capabilities, onSelectObjective, onCloseObjective }: {
  readonly objectiveRecords: readonly ObjectiveRecord[];
  readonly activeObjectiveId: string | null;
  readonly objectiveRecordRuntime: Readonly<Record<string, ObjectiveRuntimeState>>;
  readonly objectiveRecordRuntimeHydration: ObjectiveRuntimeHydration;
  readonly objectiveRecordNotifications: Readonly<Record<string, ObjectiveNotification>>;
  readonly theme: ConsoleTheme;
  readonly language: "en" | "ko";
  readonly objectiveRecordKinds: readonly ObjectiveKindDescriptor[];
  readonly capabilities: ReturnType<typeof createHostCapabilities>;
  readonly onSelectObjective: (objectiveId: string | null) => void;
  readonly onCloseObjective: (objectiveId: string) => void;
}) {
  const t = useT();
  const activeTool = useMobileTool();
  const storedDestination = useMobileDestination();
  // 목표 보드 실험이 꺼져 있으면 저장·복원된 보드 목적지도 홈으로 떨어진다(빈 화면 대신).
  const commandBoardEnabled = useCommandBoardEnabled();
  const commandBoardSettingKnown = useCommandBoardSettingKnown();
  const commandBoardBlocked = storedDestination.kind === "command-board" && !commandBoardEnabled;
  const destination = commandBoardBlocked ? { kind: "home" as const } : storedDestination;
  useEffect(() => {
    if (commandBoardBlocked && commandBoardSettingKnown) setMobileDestination({ kind: "home" });
  }, [commandBoardBlocked, commandBoardSettingKnown]);
  const consoleState = useConsoleState();
  const commodores = useCommodoreList();
  // 심리스 콘솔 도착(계약 6절·r1) — 문서 적재 때 실려 온 사령관(·목표)을 한 번 연다.
  useMobileConsoleArrival();
  const seamless = useMobileConsolesSeamless();
  const activeServerStore = useOptionalActiveServerStore();
  const activeServerStatus = useOptionalSlotValue(activeServerStore?.connection.status ?? null, null);
  const activeServerOffline = activeServerStatus === "reconnecting" || activeServerStatus === "closed";
  const activeServerKey = activeServerStore?.id ?? "__standalone__";
  const showHome = commodores.length > 0 || seamless || activeServerOffline;
  const [trackedServerKey, setTrackedServerKey] = useState(activeServerKey);
  const [selectedObjectiveId, setSelectedObjectiveId] = useState(() => readMobileObjectiveId());
  const effectiveSelectedObjectiveId = trackedServerKey === activeServerKey ? selectedObjectiveId : readMobileObjectiveId();
  if (trackedServerKey !== activeServerKey) {
    setTrackedServerKey(activeServerKey);
    if (selectedObjectiveId !== effectiveSelectedObjectiveId) {
      setSelectedObjectiveId(effectiveSelectedObjectiveId);
    }
  }
  const selectedObjective = objectiveRecords.find((objectiveRecord) => objectiveRecord.id === effectiveSelectedObjectiveId) ?? null;
  // 지휘관 화면은 고른 구성원의 본문을 보인다 — 데스크톱 지휘관 패널과 같은 원천(코어의 부모 관계 + 본문 선택)이다.
  const chosenBody = selectedObjective ? consoleState.nestedBodySelection[selectedObjective.id] : undefined;
  const bodyNode = chosenBody && selectedObjective
    ? consoleState.nestedObjectiveRecords.find((candidate) => candidate.id === chosenBody && candidate.parentObjectiveId === selectedObjective.id) ?? null
    : null;

  useEffect(() => {
    const onPopState = () => {
      const objectiveId = readMobileObjectiveId();
      setSelectedObjectiveId(objectiveId);
      onSelectObjective(objectiveId);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [onSelectObjective]);

  // 주소의 `?op=`가 없는 Objective을 가리키면 목록으로 돌린다 — 단 Objective 목록이 아직 오기 전이면 새로고침이 보던 대화를 잃지 않게 기다린다.
  const objectiveRecordsHydrated = consoleState.objectiveRecordsHydrated;
  useEffect(() => {
    if (effectiveSelectedObjectiveId === null || selectedObjective || !objectiveRecordsHydrated) return;
    // 그 대화의 정보 화면이 서 있었으면(완료로 지휘관이 보관됨 등) 함께 접는다 — 주소에 `?dest=info`가 남으면 다음 뒤로가 아무 일 없이 소모된다.
    if (getMobileDestination().kind === "info") setMobileDestination({ kind: "home" });
    replaceMobileObjectiveId(null);
    setSelectedObjectiveId(null);
    onSelectObjective(null);
  }, [onSelectObjective, objectiveRecordsHydrated, selectedObjective, effectiveSelectedObjectiveId]);

  useEffect(() => {
    if (!selectedObjective) return;
    onSelectObjective(selectedObjective.id);
  }, [onSelectObjective, selectedObjective]);

  // 열린 Objective은 데스크톱 대화 칸의 주인과 같은 자리(`conversation-slots`)에 선다 — 구성원 탭 같은 대화 탭(대화 정보 화면이 읽는다)이
  // 이 주인과 묶음을 읽는다.
  const clusters = useObjectiveClusters();
  useEffect(() => { publishConversationClusters(clusters); }, [clusters]);
  useEffect(() => { publishConversationSubject(selectedObjective); }, [selectedObjective]);
  useEffect(() => () => publishConversationSubject(null), []);

  const closeObjective = (objectiveId: string) => {
    // Leave the session immediately so Close is not stuck on a disposing terminal, then
    // dispose through the same host path the canvas and palette already use.
    // 보관 뒤에는 대화 목록으로 돌아간다 — 홈이 목록이라 다음 Objective을 대신 열지 않는다.
    // 정보 화면에서 보관해도 대화 목록(홈)으로 돌아간다.
    if (destination.kind === "info") setMobileDestination({ kind: "home" });
    replaceMobileObjectiveId(null);
    setSelectedObjectiveId(null);
    onSelectObjective(null);
    onCloseObjective(objectiveId);
  };

  let content;
  if (destination.kind === "attention") {
    content = <MobileAttentionScreen key={activeServerKey} />;
  } else if (destination.kind === "command-board") {
    content = <MobileCommandBoardScreen key={activeServerKey} commodoreId={destination.commodoreId ?? null} />;
  } else if (destination.kind === "archive") {
    content = <MobileArchiveScreen key={activeServerKey} state={consoleState} />;
  } else if (destination.kind === "search") {
    content = <MobileSearchScreen key={`${activeServerKey}:${destination.scope ?? "all"}`} state={consoleState} scope={destination.scope} onBack={() => setMobileDestination(destination.scope === "archive" ? { kind: "archive" } : { kind: "home" })} />;
  } else if (destination.kind === "plugins") {
    content = <MobileTools key={activeServerKey} theme={theme} language={language} />;
  } else if (destination.kind === "plugin") {
    // 목적지·서버마다 화면을 새로 세운다 — 앞 목적지나 이전 서버의 막대 깊이·history·페인 상태를 물려받지 않게.
    content = <MobilePluginScreen key={`${activeServerKey}:${destination.entryId}`} entryId={destination.entryId} theme={theme} language={language} />;
  } else if (selectedObjective) {
    const infoOpen = destination.kind === "info";
    content = (
      <>
        <MobileSessionView
          key={`${activeServerKey}:${selectedObjective.id}`}
          objectiveRecord={selectedObjective}
          theme={theme}
          language={language}
          objectiveRecordKinds={objectiveRecordKinds}
          capabilities={capabilities}
          active={activeObjectiveId === selectedObjective.id}
          runtimeState={pluginRuntimeState(objectiveRecordRuntime, objectiveRecordRuntimeHydration, selectedObjective.id)}
          objectiveRecordRuntime={objectiveRecordRuntime}
          onActivate={() => onSelectObjective(selectedObjective.id)}
          onClose={() => closeObjective(selectedObjective.id)}
          bodyObjective={bodyNode ? { objectiveRecord: bodyNode, runtimeState: pluginRuntimeState(objectiveRecordRuntime, objectiveRecordRuntimeHydration, bodyNode.id), onClose: () => selectNestedBody(selectedObjective.id, null) } : null}
          covered={infoOpen}
        />
        {/* 대화 정보는 대화 화면 위에 선다 — 아래 본문은 내려가지 않아 PTY 크기와 ⋮ 항목이 그대로다. */}
        {infoOpen ? <MobileConversationInfo key={`${activeServerKey}:${selectedObjective.id}`} objectiveRecord={selectedObjective} bodyOwner={bodyNode ?? selectedObjective} onArchive={() => { rememberArchivedTitle(selectedObjective.id, selectedObjective.title); closeObjective(selectedObjective.id); }} /> : null}
      </>
    );
  } else {
    // 심리스·오프라인 상태에서는 이 콘솔에 사령관이 아직 없어도 홈 목록·전환 UI를 세운다.
    content = showHome ? <MobileHome state={consoleState} /> : <MobileEmptyHome />;
  }

  // r7 — 실제 compact 화면이 커밋된 뒤 셸에 한 번 알린다(빈 MobileEmptyHome 상태에서는 보내지 않는다).
  const paintedKind = destination.kind === "plugin"
    ? destination.entryId === "commodore" ? "commodore" as const : "other" as const
    : destination.kind === "home" || destination.kind === "info"
      ? selectedObjective ? "objective" as const : "home" as const
      : "other" as const;
  const hasGenuineContent = destination.kind !== "home"
    || selectedObjective !== null
    || showHome
    || consoleState.bootstrapped;
  useMobileFirstPaintSignal({ ready: hasGenuineContent, kind: paintedKind });

  const commodorePage = destination.kind === "plugin" && destination.entryId === "commodore";
  const showNav = !activeTool && (destination.kind === "home" || destination.kind === "plugins" || commodorePage);
  const conversation = commodorePage || (destination.kind === "home" && selectedObjective !== null);
  const selectedCommodoreId = useMobileCommodoreSelection();
  const split = useContext(MobileFoldWidth) !== null && (conversation || destination.kind === "info"
    || (destination.kind === "plugin" && destination.entryId === "objectives"));
  const owner = destination.kind === "plugin" ? destination.params?.commodoreId : selectedObjective?.commodoreId;
  const selectConversation = (id: string) => {
    const target = commodores.find((item) => item.commodoreId === id);
    if (!target) return;
    if (readMobileObjectiveId() !== null) closeMobileObjective(false);
    openMobileHomeCommodore(target);
    // 같은 목적지 안에서는 페인을 다시 마운트하지 않으므로 현재 페인의 수신자도 바꾼다.
    if (commodorePage) capabilities.rail.open("commodore", { commodoreId: id });
  };
  return (
    <main className="mobile-shell">
      {split && <MobileFoldList key={activeServerKey} selectedId={owner ?? selectedCommodoreId} onSelect={selectConversation} />}
      <div className="mobile-shell-content">{content}</div>
      {showNav && <nav className="mobile-primary-nav" aria-label={t("mobile.list.shortcutsAria")}>
        <button type="button" aria-label={t("conversation.rail.origin.home")} aria-current={destination.kind === "home" && !conversation ? "page" : undefined} onClick={openMobileHome}><MobileIcon name="home" /></button>
        <button type="button" aria-label={t("mobile.nav.conversation")} aria-current={conversation ? "page" : undefined} onClick={openMobileConversation}><MobileIcon name="chat" /></button>
        <button type="button" aria-label={t("mobile.list.more")} aria-current={destination.kind === "plugins" ? "page" : undefined} onClick={() => setMobileDestination({ kind: "plugins" })}><MobileIcon name="grid" /></button>
      </nav>}
    </main>
  );
}

/**
 * 모바일 지휘판 — 전체 사령관 목표를 4열 탭(시작 전 · 진행 중 · 검토 대기 · 완료)으로 보고 카드에서 바로 사령관에게 지시한다.
 */
function MobileCommandBoardScreen({ commodoreId }: { readonly commodoreId: string | null }) {
  const t = useT();
  const state = useConsoleState();
  useClaimMobileBar({
    variant: "centered",
    title: t("commandBoard.title"),
    leading: "back",
    onBack: () => setMobileDestination({ kind: "home" }),
  });
  return (
    <MobileCommandBoard
      initialCommodoreId={commodoreId}
      onOpenObjective={(item) => {
        setMobileReturnDestination(commodoreId ? { kind: "command-board", commodoreId } : { kind: "command-board" });
        const record = state.objectiveRecords.find((entry) => entry.id === item.id && entry.commodoreId === item.commodoreId);
        if (record) {
          setMobileDestination({ kind: "home" });
          focusObjective(record.id);
        } else {
          setMobileDestination({ kind: "home" });
          openCommanderConversation(item.commodoreId, item.id);
        }
      }}
    />
  );
}

/**
 * 사령관이 하나도 없을 때의 홈 — 첫 실행 화면(S-49, 상단 막대 없음). 아직 부트스트랩 전이면 빈 화면이다.
 * 사령관이 있으면 홈은 사령관 목록이다(`MobileHome`).
 */
function MobileEmptyHome() {
  const t = useT();
  const state = useConsoleState();
  const commodores = useCommodoreList();
  const firstRun = state.bootstrapped && commodores.length === 0;
  useClaimMobileBar({ variant: "centered", title: "", leading: "back", hidden: true });
  if (!firstRun) return null;
  return (
    <section className="mobile-first-run">
      <span className="mobile-wordmark">Fleet</span>
      <p className="mobile-first-run-lead">{t("mobile.home.noCommodore")}</p>
      <button type="button" className="mobile-pill" onClick={() => requestCommodoreCreate()}><MobileIcon name="plus" size={18} />{t("sidebar.commodore.createTitle")}</button>
    </section>
  );
}
