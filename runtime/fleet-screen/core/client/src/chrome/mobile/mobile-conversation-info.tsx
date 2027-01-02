import { SwarmGlyph } from "../../../../../features/objectives/client/swarm-glyph.js";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";

import { FeatureErrorBoundary } from "@fleet-console/ui/react";
import { resolveLocalizedText } from "@fleet-console/i18n/translate";

import { readAgentChatSessionCoordinates } from "../../../../../features/execution/client/agent/chat/session-coordinates.js";
import { selectMobileCommodore } from "../../../../../features/commodore/client/commodore-list.js";
import { openCommodoreMobile } from "../../../../../features/commodore/client/commodore-state.js";
import { commodoreAliasOf } from "../../../../../features/objectives/client/board-commodore.js";
import { subscribeObjectiveOrFinished } from "../../../../../features/objectives/client/objectives-state.js";
import { formatAbsoluteDateTime, useConsoleLocale, useT } from "../../i18n/index.js";
import type { ObjectiveRecord } from "../../integration/types.js";
import { useConsoleState } from "../../hooks/use-store.js";
import { useMachine } from "../../runtime/machine-scope.js";
import { PaneBody } from "../pane/pane-body.js";
import { useRailEntries, type RailEntryBinding } from "../pane/pane-registry.js";
import { objectiveOfObjective, useObjectiveMobileRowValues } from "../../../../../features/objectives/client/mobile.js";
import { useClaimMobileBar } from "./mobile-bar-context.js";
import { ConversationAvatar, conversationStateWord, useMobileConversationOf } from "./mobile-conversation-row.js";
import { MobileIcon } from "./mobile-icons.js";
import { objectiveRecordHarnessLabel } from "./mobile-objective-label.js";
import { closeMobileConversationInfo, closeMobileObjective, readMobileObjectiveId } from "./mobile-objective-url.js";
import { MobileSegmentedTabs } from "./mobile-segmented-tabs.js";
import { conversationTabId, pushMobileSheet, setMobileDestination, setMobileReturnDestination, useMobileDestination, useMobileObjectiveMenu } from "./mobile-store.js";
import { theaterFolderName, theaterLabelOf } from "../../../../../features/commodore/client/theater-owner.js";

type InfoTab =
  | { readonly kind: "info"; readonly id: "info"; readonly title: string }
  /** 레일 엔트리가 `conversationTab`과 `mobile.conversationPane`으로 선언한 도구(목표) — 그 페인을 탭 본문에 그대로 세운다. */
  | { readonly kind: "pane"; readonly id: string; readonly routeId: string; readonly title: string; readonly paneId: string; readonly selected: boolean; readonly external?: boolean; readonly select?: () => void; readonly dot?: { readonly tone: "attention" | "unseen"; readonly label: string } };

/** 옛 `?dest=info:conversation.members` 주소를 목표의 구성원 탭으로 넘길 때 매칭하는 id. */
const LEGACY_MEMBERS_TAB_ID = "conversation.members";

/**
 * 대화 정보 화면 — Objective 화면 머리 pill이 연다. 구역이 둘 이상이면 사령관 세부와 같이 큰 아바타 · 이름 · 상태 · 「편집」과
 * 구역 행(정보·목표·구성원·증거)이고, 증거는 본문으로 들어가지 않고 증거 뷰어를 연다. 나머지 행은 그 본문으로 들어갔다가 ‹ 로 프로필에 돌아온다. 구역이 정보 하나뿐이면 그 본문을 바로 그린다.
 * 「정보」는 모델·강도·하네스·Theater·이름 변경·보관(본문이 ⋮에 끼운 항목)이고, 대화 탭 등록부(구성원 등)는 그 본문을 그대로 그리며,
 * `conversationTab` 엔트리(목표)는 `mobile.conversationPane`이 말한 페인을 대화 주인 Objective으로 세운다(막대 창구 없이).
 * 구성원 구역에서 구성원을 고르면 그 대화로 돌아간다. 고른 구역은 목적지(`?dest=info:<탭>`)가 들어 새로고침·착지 요청이 그 구역을 세운다.
 * 주의(안 읽은 기록·구성원 활동)는 행의 요약 글이다 — 둥근 점을 두지 않는다.
 */
export function MobileConversationInfo({ objectiveRecord, bodyOwner, onArchive }: {
  readonly objectiveRecord: ObjectiveRecord;
  /** 지금 본문을 보이는 Objective — 지휘관이 구성원 본문을 고르고 있으면 그 구성원. */
  readonly bodyOwner: ObjectiveRecord;
  readonly onArchive: () => void;
}) {
  const t = useT();
  const locale = useConsoleLocale();
  const state = useConsoleState();
  const machine = useMachine();
  const conversation = useMobileConversationOf(state)(objectiveRecord);
  const objective = useSyncExternalStore(
    subscribeObjectiveOrFinished,
    () => objectiveOfObjective(objectiveRecord.id),
    () => objectiveOfObjective(objectiveRecord.id),
  );
  const isDone = Boolean(objective?.done);
  const commodoreId = objective?.commodoreId ?? objectiveRecord.commodoreId ?? null;
  const commodoreName = commodoreId ? (commodoreAliasOf(commodoreId, machine) || t("mobile.search.label.commodore")) : null;
  const theaterLabel = theaterLabelOf(
    objectiveRecord.commodoreId,
    objectiveRecord.theaterId,
    theaterFolderName(typeof objectiveRecord.cwd === "string" ? objectiveRecord.cwd : null),
  );
  const bodyItems = useMobileObjectiveMenu(bodyOwner.id);
  const bindings = useRailEntries();
  const destination = useMobileDestination();
  const paneShown = useConversationPaneShown(bindings, objectiveRecord.id);
  const paneTabsKey = useSyncExternalStore(
    (listener) => {
      const offs = bindings.flatMap((binding) => {
        const source = binding.entry.mobile?.conversationPane?.tabs;
        return source ? [source.subscribe(listener)] : [];
      });
      return () => { for (const off of offs) off(); };
    },
    () => JSON.stringify(bindings.map((binding) => {
      const value = binding.entry.mobile?.conversationPane?.tabs?.read(objectiveRecord.id);
      return [binding.entry.id, value?.selected, value?.tabs.map((item) => [item.id, resolveLocalizedText(item.title, locale), item.dot?.tone, item.dot && resolveLocalizedText(item.dot.label, locale)])];
    })),
  );
  const tabs = useMemo<readonly InfoTab[]>(() => {
    const paneTabs: InfoTab[] = [];
    for (const binding of bindings) {
      const pane = binding.entry.mobile?.conversationPane;
      if (binding.entry.conversationTab !== true || pane === undefined || !paneShown.has(binding.entry.id)) continue;
      const routeId = conversationTabId(binding.entry.id);
      const source = pane.tabs;
      const views = source?.read(objectiveRecord.id);
      if (source && views && views.tabs.length > 0) {
        for (const view of views.tabs) paneTabs.push({
          kind: "pane", id: `${routeId}:${view.id}`, routeId, paneId: pane.paneId,
          title: resolveLocalizedText(view.title, locale), selected: view.id === views.selected,
          ...(view.external ? { external: true } : {}),
          select: () => source.select(view.id, objectiveRecord.id),
          ...(view.dot ? { dot: { tone: view.dot.tone, label: resolveLocalizedText(view.dot.label, locale) } } : {}),
        });
      } else paneTabs.push({ kind: "pane", id: routeId, routeId, title: resolveLocalizedText(binding.entry.mobile?.destination?.label ?? binding.entry.title, locale), paneId: pane.paneId, selected: true });
    }
    return [...paneTabs, { kind: "info", id: "info", title: t("mobile.info.tabInfo") }];
  }, [bindings, locale, objectiveRecord.id, paneShown, paneTabsKey, t]);
  // 기본 탭 — 목표 탭(goal)이 있으면 곧바로 목표로, 없으면 정보로 연다. 중간 프로필 허브 없이 세그먼트 막대로 1탭 교차 전환한다.
  const defaultTabId = useMemo(() => {
    const goal = tabs.find((item) => item.kind === "pane" && item.id.endsWith(":goal"));
    return goal?.id ?? tabs.find((item) => item.kind === "pane" && !item.external)?.id ?? "info";
  }, [tabs]);
  const tabId = destination.kind === "info" ? destination.tab ?? defaultTabId : defaultTabId;
  const setTabId = useCallback((id: string) => setMobileDestination({ kind: "info", tab: id }), []);
  const tab = tabs.find((item) => item.id === tabId)
    ?? (tabId === LEGACY_MEMBERS_TAB_ID ? tabs.find((item) => item.kind === "pane" && item.id.endsWith(":crew")) : undefined)
    ?? tabs.find((item) => item.kind === "pane" && item.routeId === tabId && item.id.endsWith(":goal"))
    ?? tabs.find((item) => item.kind === "pane" && item.routeId === tabId && item.selected)
    ?? tabs[0]!;
  // 주소로 들어온 보기는 플러그인에 적용한다. 반대로 본문 동작이 보기를 바꾸면 그 선택을 주소에 남긴다.
  const paneNavigation = useRef<{ readonly route: string; selected: string } | null>(null);
  useEffect(() => {
    if (tab.kind !== "pane") { paneNavigation.current = null; return; }
    if (tabId === LEGACY_MEMBERS_TAB_ID || (tabId === tab.routeId && tab.id !== tabId)) {
      if (!tab.selected) tab.select?.();
      setTabId(tab.id);
      return;
    }
    const selected = tabs.find((item) => item.kind === "pane" && item.routeId === tab.routeId && item.selected);
    if (!selected) return;
    const navigationKey = `${objectiveRecord.id}:${tabId}`;
    if (paneNavigation.current?.route !== navigationKey) {
      paneNavigation.current = { route: navigationKey, selected: selected.id };
      if (tab.id === tabId && !tab.selected) tab.select?.();
      return;
    }
    if (paneNavigation.current.selected !== selected.id) {
      paneNavigation.current.selected = selected.id;
      if (tabId !== selected.id) setTabId(selected.id);
    }
  }, [objectiveRecord.id, setTabId, tab, tabId, tabs]);

  // 구성원 탭에서 구성원(또는 지휘관)을 고르면 그 본문이 대화 화면에 서므로 정보 화면을 닫고 돌아간다 — 선택이 바뀐 것을 본다.
  const selection = state.nestedBodySelection[objectiveRecord.id] ?? null;
  const initialSelectionRef = useRef(selection);
  useEffect(() => {
    if (initialSelectionRef.current === selection) return;
    setMobileDestination({ kind: "home" });
  }, [selection]);

  const harnessLabel = objectiveRecordHarnessLabel(objectiveRecord, t);
  const coordinates = readAgentChatSessionCoordinates(objectiveRecord);
  const hasCoordinates = harnessLabel !== undefined;
  const rowValues = useObjectiveMobileRowValues(objectiveRecord.id, locale);
  const statusWord = conversationStateWord(conversation.face, t);
  const returnTo = destination.kind === "info" ? destination.returnTo : undefined;

  const openCommodoreChat = useCallback(() => {
    if (!commodoreId) return;
    setMobileReturnDestination(null);
    if (readMobileObjectiveId() !== null) closeMobileObjective(false);
    selectMobileCommodore(commodoreId);
    openCommodoreMobile("log", commodoreId);
  }, [commodoreId]);

  // 이름 변경·보관은 정보 탭이 맡는다 — ⋮ 에는 본문이 끼운 항목만 둔다(완료 목표에는 ⋮ 없음).
  // 대화 밖(플로우·보관함·검색 등)에서 열었을 때만 상단 막대에 대화로 가는 그림 단추 하나를 둔다.
  useClaimMobileBar({
    variant: "centered",
    title: objectiveRecord.title,
    objectiveMode: conversation.executionMode,
    ...(statusWord ? { subtitle: statusWord } : {}),
    leading: "back",
    round: true,
    surface: "glass",
    onBack: closeMobileConversationInfo,
    ...(returnTo ? {
      actions: [{
        id: "chat",
        label: t("commandBoard.card.openChat"),
        icon: <MobileIcon name="chat" />,
        run: () => {
          setMobileReturnDestination(returnTo);
          setMobileDestination({ kind: "home" });
        },
      }],
    } : {}),
    ...(!isDone && bodyItems.length > 0 ? {
      menu: {
        label: t("mobile.bar.objectiveRecordMenu"),
        caption: objectiveRecord.title,
        items: bodyItems,
      },
    } : {}),
  });

  const segmentItems = useMemo(() => tabs.map((item) => ({
    id: item.id,
    title: item.title,
    alert: item.kind === "pane" && item.id.endsWith(":crew") && rowValues.crew?.tone === "awaiting",
  })), [rowValues.crew?.tone, tabs]);

  const handleSelectTab = useCallback((id: string) => {
    const picked = tabs.find((item) => item.id === id);
    if (!picked) return;
    if (picked.kind === "pane" && picked.external) { picked.select?.(); return; }
    if (picked.kind === "pane") picked.select?.();
    setTabId(picked.id);
  }, [setTabId, tabs]);

  const infoBody = tab.kind === "info" ? (
          <>
            <div className="mobile-group">
              {hasCoordinates ? (
                <div className="mobile-group-row">
                  <span className="mobile-group-row-icon" aria-hidden="true"><MobileIcon name="harness" /></span>
                  <span className="mobile-group-row-copy">{t("mobile.info.model")}<small>{[coordinates.model ?? t("mobile.info.modelDefault"), coordinates.effort].filter(Boolean).join(" · ")}</small></span>
                </div>
              ) : null}
              {hasCoordinates ? (
                <div className="mobile-group-row">
                  <span className="mobile-group-row-icon" aria-hidden="true"><MobileIcon name="gate" /></span>
                  <span className="mobile-group-row-copy">{t("mobile.info.harness")}<small>{harnessLabel}</small></span>
                </div>
              ) : null}
              {bodyItems.map((item) => (
                <button type="button" key={item.id} className="mobile-group-row" disabled={item.disabled} onClick={item.run}>
                  <span className="mobile-group-row-icon" aria-hidden="true">{item.icon}</span>
                  <span className="mobile-group-row-copy">{item.label}</span>
                  <MobileIcon name="right" size={18} className="mobile-group-row-caret" />
                </button>
              ))}
              {commodoreId ? (
                <button type="button" data-press="r2" className="mobile-group-row" onClick={openCommodoreChat}>
                  <span className="mobile-group-row-icon" aria-hidden="true"><MobileIcon name="chat" /></span>
                  <span className="mobile-group-row-copy">{t("mobile.search.label.commodore")}</span>
                  <span className="mobile-group-row-value">{commodoreName}</span>
                  <MobileIcon name="right" size={18} className="mobile-group-row-caret" />
                </button>
              ) : null}
              <div className="mobile-group-row">
                <span className="mobile-group-row-icon" aria-hidden="true"><MobileIcon name="folder" /></span>
                <span className="mobile-group-row-copy">{t("mobile.info.theater")}</span>
                <span className="mobile-group-row-value">{theaterLabel}</span>
              </div>
              <div className="mobile-group-row">
                <span className="mobile-group-row-icon" aria-hidden="true"><MobileIcon name="info" /></span>
                <span className="mobile-group-row-copy">{t("mobile.info.started")}</span>
                <span className="mobile-group-row-value">{formatAbsoluteDateTime(objectiveRecord.ts.createdAt, locale)}</span>
              </div>
            </div>
            <div className="mobile-group">
              {!isDone ? (
                <button type="button" className="mobile-group-row" onClick={() => pushMobileSheet({ kind: "rename", objectiveId: objectiveRecord.id })}>
                  <span className="mobile-group-row-icon" aria-hidden="true"><MobileIcon name="pencil" /></span>
                  <span className="mobile-group-row-copy">{t("mobile.menu.rename")}</span>
                </button>
              ) : null}
              <button type="button" className="mobile-group-row" onClick={onArchive}>
                <span className="mobile-group-row-icon" aria-hidden="true"><MobileIcon name="archive" /></span>
                <span className="mobile-group-row-copy">{t("mobile.menu.archive")}</span>
              </button>
            </div>
          </>
        ) : (
    <div className="mobile-info-panel" key={tab.id}>
      <MobileConversationPane paneId={tab.paneId} objectiveId={objectiveRecord.id} theaterId={objectiveRecord.theaterId} />
    </div>
  );
  return (
    <MobileSegmentedTabs
      tabs={segmentItems}
      activeTabId={tab.id}
      onSelectTab={handleSelectTab}
      tabsAriaLabel={t("mobile.info.tabsAria")}
      header={(
        <div className="mobile-info-hero">
          <ConversationAvatar conversation={conversation} size={110} />
          <button type="button" data-press="r1" className="mobile-info-title" onClick={() => pushMobileSheet({ kind: "rename", objectiveId: objectiveRecord.id })}>
            <strong><SwarmGlyph mode={conversation.executionMode} />{objectiveRecord.title}</strong>
            <small>{[theaterLabel, harnessLabel].filter(Boolean).join(" · ")}</small>
          </button>
        </div>
      )}
    >
      {infoBody}
    </MobileSegmentedTabs>
  );
}

/** 대화 탭을 선언한 엔트리 가운데 이 대화에 탭을 세우는 것(`conversationPane.shown`) — 엔트리마다 구독해 판정이 바뀌면 다시 그린다. */
function useConversationPaneShown(bindings: readonly RailEntryBinding[], objectiveId: string): ReadonlySet<string> {
  const key = useSyncExternalStore(
    (listener) => {
      const disposers = bindings.flatMap((binding) => binding.entry.mobile?.conversationPane?.shown ? [binding.entry.mobile.conversationPane.shown.subscribe(listener)] : []);
      return () => { for (const dispose of disposers) dispose(); };
    },
    () => shownPaneKey(bindings, objectiveId),
    () => shownPaneKey(bindings, objectiveId),
  );
  return useMemo(() => new Set(key === "" ? [] : key.split("|")), [key]);
}

function shownPaneKey(bindings: readonly RailEntryBinding[], objectiveId: string): string {
  return bindings.filter((binding) => {
    const pane = binding.entry.mobile?.conversationPane;
    return pane !== undefined && pane.shown?.get(objectiveId) !== false;
  }).map((binding) => binding.entry.id).join("|");
}

const NO_OP = () => undefined;

/**
 * 대화 탭의 본문 — 엔트리가 `mobile.conversationPane`으로 말한 페인을 그 대화 주인 Objective(`params.objectiveId`)으로 세운다. 막대 창구(`mobileBar`)는
 * 싣지 않는다 — 이 화면의 막대는 정보 화면의 것이다. 주소가 없으므로 주소 바꾸기는 아무 일도 하지 않는다.
 */
function MobileConversationPane({ paneId, objectiveId, theaterId }: { readonly paneId: string; readonly objectiveId: string; readonly theaterId: string }) {
  const descriptor = useRailEntries().flatMap((binding) => binding.panes).find((pane) => pane.id === paneId);
  const language = useConsoleLocale();
  const params = useMemo(() => ({ objectiveId }), [objectiveId]);
  if (!descriptor) return null;
  return (
    <FeatureErrorBoundary fallback={null}>
      <PaneBody key={`${paneId}:${objectiveId}`} descriptor={descriptor} params={params} theaterId={theaterId} language={language} onReplaceParams={NO_OP} />
    </FeatureErrorBoundary>
  );
}
