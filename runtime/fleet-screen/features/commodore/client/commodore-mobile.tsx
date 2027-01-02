import { useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import { useSidebarPlacement } from "../../workbench/client/sidebar/unified-sidebar.js";
import { commodoreSectionName } from "../../workbench/client/sidebar/sidebar-commands.js";
import { COMMODORE_SURFACE_ID, CommodoreComputerScreenShare } from "./commodore-conversation.js";
import { ShareStackHost } from "../../../foundation/share-card/index.js";
import { useMobileContextRailScope } from "../../workbench/client/conversation/context-rail/mobile.js";
import { CommodoreRoutines } from "./commodore-routines.js";
import { openCommanderOnPhone, openOwnedObjectiveOnPhone } from "./board.js";
import { useCommodoreOpenUIPort } from "./openui-ports.js";
import { useCommodoreName } from "./commodore-state.js";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { AgentConversationProps } from "../../execution/shared/chat-renderer.js";
import type { Translate } from "@fleet-console/i18n";
import type { ClientMobileBarCapability, PaneContext } from "../../workbench/shared/pane.js";
import { registerCommodoreDeparture, subscribeCommodoreDeletionComplete, wasCommodoreRemoved } from "./commodore-delete-events.js";
import { SettingsCard, SettingsRow } from "../../settings/client/preferences-context.js";
import { getMobileDestination, setMobileDestination, setMobileReturnDestination } from "../../../core/client/src/chrome/mobile/mobile-store.js";
import { getT as getCoreT } from "../../../core/client/src/i18n/index.js";

import { commodoreAvatarKey } from "@fleet-console/protocol/features/commodore/shared/avatars";
import type { MemoryEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/memory";
import type { CommodoreMobileSessions } from "./deps.js";
import { actionFailureWord, errorWord } from "./commodore-chat.js";
import { commodoreCliCause } from "@fleet-console/protocol/features/commodore/shared/contracts/cli-status";
import { CommodoreChatPane } from "./commodore-chat-pane.js";
import { commanderByJudgment, commanderCoordinates, commanderValue, CommodoreCoordinateField, commodoreCoordinates, commodoreValue } from "./commodore-controls.js";
import { CommodoreAvatar } from "./commodore-avatar.js";
import { CommodoreTheaters } from "./commodore-theater-tab.js";
import { CommodoreMobileMemory } from "./commodore-mobile-memory.js";
import { CommodoreMapScreen } from "./commodore-map/map-view.js";
import { formatMemoryReviewDraft, mapPanelFacts } from "./commodore-map/map-panel.js";
import { CommodoreMapGlyph } from "./commodore-map/map-toggle.js";
import { setCommodoreMapMode, useCommodoreMapMode } from "./commodore-map/map-mode.js";
import { clockTime, nextRoutineWord, useCommodoreMongleState } from "./commodore-header.js";
import { selectMobileCommodore, useCommodoreList, useMobileCommodoreSelection } from "./commodore-list.js";
import { RoutingPoolGlyphStack, useRoutingPoolData } from "./commodore-routing-pool.js";
import { requestModelsPage } from "./commodore-conversation-nav.js";
import { mobileRowNote, roleGuide } from "./commodore-intelligence.js";
import { rosterCoordinateWords } from "../../models/client/components/model-coordinate-list.js";
import { CommodoreDescription, fillCommodoreComposerDraft } from "./commodore-inbox-section.js";
import {
  commodoreLanguage,
  commodoreMobileActions,
  commodoreMobileSessions,
  loadCommodore,
  loadTranscript,
  noteCommodoreLanguage,
  openCommodoreMobile, transcriptNeeded,
  retryCommodore,
  retryCommodoreNewSession,
  skipCommodoreFailed,
  setCommodoreCommander,
  setCommodoreCoordinates, useCommodore,
  useCommodoreEnabled,
  useCommodoreExperimentKnown,
  useCommodoreRoster,
  useCommodoreMemory,
  useCommodoreMobileTab,
  useCommodoreMobilePanelRequest,
  useCommodoreOnline,
  type CommodoreMobileTab
} from "./commodore-state.js";
import { getT, type CommodoreMessageKey } from "./i18n/index.js";
import { COMMANDER_PRESET } from "@fleet-console/protocol/features/objectives/shared/types";
import { isRunningObjective, useObjectiveTheater } from "./board.js";
import "../../../core/client/src/chrome/mobile/mobile-overlay-motion.css";
import "../../settings/client/settings-mobile.css";
import "./commodore-mobile.css";

/**
 * 모바일 바로가기 목적지 「사령관」(impl-spec S-53·S-54) — 데스크톱의 사이드바 줄 + 「사령관 기록」 시트를 폰 화면 한 장으로.
 * 호스트가 페인 컨텍스트에 `mobileBar`를 실을 때만 선다. 데스크톱 시트와 같은 스토어·같은 API다 — 자율 운영·메시지·설명·정보·
 * 모델·루틴·지휘관 모델·재시도 모두 같은 경로를 탄다. 대상은 지금 Theater 의 사령관이다.
 */

type T = Translate<CommodoreMessageKey>;
type CommodoreView = NonNullable<ReturnType<typeof useCommodore>["view"]>;

export const COMMODORE_MOBILE_PANE = "commodore-mobile";

const panelResetListeners = new Set<() => void>();
/** 홈 등에서 사령관을 다시 고르면 열려 있던 세부·하위 화면을 닫고 대화로 시작한다. */
export function resetCommodoreMobilePanel(): void {
  for (const listener of [...panelResetListeners]) listener();
}

/** 시안 아이콘 문법 — 24 viewBox, 선 1.7, 둥근 끝. 경로는 impl-spec §A. */
const Icon = ({ children, size = 22, strokeWidth = 1.7 }: { readonly children: ReactNode; readonly size?: number; readonly strokeWidth?: number }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);
/** [pennant] 사령관 깃발(제비꼬리 장기). */
export const PennantIcon = ({ size }: { readonly size?: number }) => <Icon size={size ?? 22}><path d="M5.5 21V3.5" /><path d="M5.5 4.5h13l-3.6 4.25 3.6 4.25h-13" /></Icon>;
const SparkIcon = () => <Icon><path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M6 18l2.5-2.5M15.5 8.5L18 6" /></Icon>;
const ClockIcon = () => <Icon><circle cx="12" cy="13" r="7.5" /><path d="M12 9.5V13l2.6 1.7M9.5 2.8h5" /></Icon>;
const TargetIcon = () => <Icon><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="4.5" /><circle cx="12" cy="12" r=".8" fill="currentColor" /></Icon>;
const ChartIcon = () => <Icon><path d="M4 4v16h16" /><path d="M8 15l3-4 3 2 5-6" /></Icon>;
const PoolIcon = () => <Icon><path d="M4.5 10h15M6.5 10l1.2 8.5h8.6L17.5 10M8.5 10 12 4.5 15.5 10" /></Icon>;
/* 세부 구역 행 · ⋮ 메뉴 — 같은 문법. 연필·톱니·더하기·Theater 는 호스트 폰 아이콘과 같은 경로, 책갈피는 기억 탭의 빈 화면 아이콘이다. */
const LogIcon = () => <Icon><path d="M5 6h14M5 10h14M5 14h10M5 18h7" /></Icon>;
const InfoIcon = () => <Icon><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5.5M12 7.8v.01" /></Icon>;
const GearIcon = () => <Icon><circle cx="12" cy="12" r="3.2" /><path d="M12 2.8v2.6M12 18.6v2.6M2.8 12h2.6M18.6 12h2.6M5.5 5.5l1.8 1.8M16.7 16.7l1.8 1.8M5.5 18.5l1.8-1.8M16.7 7.3l1.8-1.8" /></Icon>;
const TrashIcon = () => <Icon><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" /></Icon>;
const TheaterIcon = () => <Icon><path d="M5 5h14M4 9h16v10H4z" /></Icon>;
const ChevronIcon = () => <Icon size={16}><path d="m9 5 7 7-7 7" /></Icon>;

/* ── 화면 ─────────────────────────────────────────────────────────────── */

export function MobileCommodore({ ctx }: { readonly ctx: PaneContext }) {
  const t = getT(ctx.language);
  const coreT = getCoreT(ctx.language === "ko" ? "ko" : "en", true);
  const enabled = useCommodoreEnabled();
  const known = useCommodoreExperimentKnown();
  const { mobileBar } = ctx;
  const rawCommodore = ctx.params["commodoreId"];
  const rawTheater = ctx.params["theaterId"];
  const paramCommodoreId = typeof rawCommodore === "string" && rawCommodore.length > 0 ? rawCommodore : null;
  const dest = getMobileDestination();
  const destCommodoreId = dest.kind === "plugin" && dest.entryId === "commodore"
    && typeof dest.params?.commodoreId === "string" && dest.params.commodoreId.length > 0
    ? dest.params.commodoreId
    : null;
  const addressedCommodoreId = paramCommodoreId ?? destCommodoreId;
  // 주소의 사령관, 없으면 기기에 기억한 선택. 고른 적 없으면 임의의 수신자를 세우지 않는다.
  const selectedCommodoreId = useMobileCommodoreSelection();
  const listed = useCommodoreList();
  const commodoreId = addressedCommodoreId ?? selectedCommodoreId;
  useEffect(() => {
    if (addressedCommodoreId && listed.some((item) => item.commodoreId === addressedCommodoreId)) {
      selectMobileCommodore(addressedCommodoreId);
    }
  }, [addressedCommodoreId, listed]);
  useEffect(() => {
    if (!commodoreId) return;
    if (paramCommodoreId === commodoreId && rawTheater === undefined) return;
    ctx.panes.replaceParams({ commodoreId });
  }, [commodoreId, ctx.panes, paramCommodoreId, rawTheater]);
  if (ctx.language) noteCommodoreLanguage(ctx.language);
  const row = commodoreId ? listed.find((item) => item.commodoreId === commodoreId) ?? null : null;
  const firstTheaterLabel = row?.theaters.find((theater) => theater.label)?.label ?? "";
  const fallbackName = t("commodore.name");
  const title = useCommodoreName(commodoreId ?? "", t);
  const named = title !== fallbackName || !commodoreId ? title : (firstTheaterLabel || fallbackName);
  const theaterLabel = firstTheaterLabel && firstTheaterLabel !== named ? firstTheaterLabel : (!firstTheaterLabel && named !== fallbackName ? fallbackName : "");

  const removed = commodoreId !== null && wasCommodoreRemoved(commodoreId);
  useEffect(() => {
    if (removed) setMobileDestination({ kind: "home" });
  }, [removed]);

  // 사령관 화면이 서면 막대는 그 화면이 올린다(대화 pill · 칩 화면 제목). 그 밖(꺼짐·Theater 없음)은 제목과 지금 Theater 이름뿐이다.
  const screen = !(known && !enabled) && commodoreId !== null && !removed;
  useEffect(() => {
    if (!screen) mobileBar?.set({ title: named, ...(theaterLabel ? { subtitle: theaterLabel } : {}), round: true, depth: 0 });
  }, [mobileBar, screen, named, theaterLabel]);

  if (known && !enabled) return <CommodoreDisabled t={t} />;
  if (!commodoreId || removed) {
    return (
      <div className="objectives-cm">
        <div className="objectives-cm-center">
          <span className="objectives-cm-bigmono"><PennantIcon /></span>
          <p className="objectives-cm-center-text">{listed.length > 0 ? t("commodore.mobile.noneSelected") : coreT("mobile.home.noCommodore")}</p>
          <button type="button" data-press="r3" className="objectives-cm-pill" onClick={() => setMobileDestination({ kind: "home" })}>{coreT("conversation.rail.origin.home")}</button>
        </div>
      </div>
    );
  }
  const scopeTheaterId = row?.theaters[0]?.theaterId ?? "";
  const rawAsk = ctx.params["ask"];
  const requestedAskId = typeof rawAsk === "string" && rawAsk.length > 0 ? rawAsk : null;
  return <CommodoreScreen key={commodoreId} t={t} theaterId={scopeTheaterId} commodoreId={commodoreId} enabled={enabled} bar={mobileBar ?? null} title={named} alias={row?.alias ?? ""} panelRequest={ctx.params.commodorePanel} requestedAskId={requestedAskId} />;
}

/** 실험 기능이 꺼진 채 들어온 화면 — 보던 중 꺼지면 호스트가 홈으로 돌려보내므로, 옛 주소로 들어온 순간에만 잠깐 선다. */
function CommodoreDisabled({ t }: { readonly t: T }) {
  return (
    <div className="objectives-cm">
      <div className="objectives-cm-center">
        <p className="objectives-cm-center-text">{t("commodore.failed.disabled")}</p>
        <a data-press="r3" className="objectives-cm-pill" href="settings?section=experiments">{t("commodore.mobile.openExperiments")}</a>
      </div>
    </div>
  );
}

/** 루틴 유무와 별개로 메시지 턴의 진행·오류도 그대로 보인다. */
function commodorePillStatus(t: T, view: CommodoreView | null): string {
  if (!view) return "";
  const run = view.run;
  const mode = t(view.active ? "commodore.meta.autonomous" : "commodore.meta.inactive");
  if (run.phase === "turn") return `${mode} · ${t("commodore.meta.turn")}`;
  if (run.phase === "retrying" && run.nextWakeAt) return `${mode} · ${t("commodore.meta.retrying", { time: clockTime(run.nextWakeAt) })}`;
  if (run.phase === "error") return `${mode} · ${t("commodore.meta.error")}`;
  const routine = nextRoutineWord(t, view);
  return routine ? `${mode} · ${routine}` : mode;
}

/** 세부 하위 화면의 막대 제목 — 지금 탭 이름과 같은 말이다. */
function sectionTitle(t: T, section: CommodoreMobileTab): string {
  switch (section) {
    case "sessions": return t("commodore.tabs.sessions");
    case "log": return t("commodore.tabs.conversation");
    case "routines": return t("commodore.tabs.routines");
    case "info": return t("commodore.tabs.info");
    case "settings": return t("commodore.tabs.settings");
  }
}

/**
 * 화면은 세 단이다. 기본(깊이 0)은 그룹 대화와 같은 대화(사령관 기록이 말풍선, 머리는 가운데 큰 아바타·이름 알약과 오른쪽 신경망 단추)이고,
 * 아바타·이름은 세부(깊이 1)를 연다. 세부는 큰 아바타 · 이름 · 「편집」과 구역 행 카드(신경망·지휘관 세션·작전 구역·기록·활동 / 정보·설정)다.
 * 신경망은 상단 단추·세부 행 어느 쪽으로 열어도 깊이 1로 서고 뒤로는 채팅으로 바로 돌아온다. 나머지 행은 그 구역 본문이 깊이 2의 하위 화면으로 서고,
 * 기억 항목은 그 위에 한 단씩 쌓인다. ‹·시스템 뒤로·하드웨어 뒤로는 모두 막대의 `onBack` 하나로 한 단씩 돌아온다.
 * 깊은 링크(`openCommodoreMobile(tab, id, true)`)와 대화의 원장 열기는 세부와 그 구역을 한 번에 세운다(깊이 0 → 2) — 뒤로는 구역 → 세부 → 대화다.
 */
function CommodoreScreen({ t, commodoreId, enabled, bar, title, alias, panelRequest, requestedAskId }: { readonly t: T; readonly theaterId: string; readonly commodoreId: string | null; readonly enabled: boolean; readonly bar: ClientMobileBarCapability | null; readonly title: string; readonly alias: string; readonly panelRequest: string | undefined; readonly requestedAskId: string | null }) {
  const server = useMachine();
  const { view, transcriptError } = useCommodore(commodoreId);
  const requested = useCommodoreMobileTab();
  const online = useCommodoreOnline();
  const sessionsPort = commodoreMobileSessions();
  const SessionsList = sessionsPort?.List ?? null;
  const actions = commodoreMobileActions();
  const [panel, setPanel] = useState(false);
  const [section, setSection] = useState<CommodoreMobileTab | null>(null);
  const openSection = useCallback((next: CommodoreMobileTab) => {
    if (next === "log") {
      setSection(null);
      setPanel(false);
      return;
    }
    setSection(next === "sessions" && !SessionsList ? "info" : next);
    setPanel(true);
  }, [SessionsList]);
  const openMap = useCallback(() => {
    if (!commodoreId) return;
    setSection(null);
    setPanel(false);
    setCommodoreMapMode(commodoreId, "map");
  }, [commodoreId]);
  const openRequested = useCallback(() => openSection(requested), [openSection, requested]);
  useCommodoreMobilePanelRequest(panelRequest, openRequested);
  const [memoryTrail, setMemoryTrail] = useState<readonly string[]>([]);
  const openMemory = useCallback((ref: string) => setMemoryTrail((trail) => [...trail, ref]), []);
  const trimMemory = useCallback((length: number) => setMemoryTrail((trail) => trail.slice(0, length)), []);
  useEffect(() => { if (!panel || section !== "info") setMemoryTrail([]); }, [panel, section]);
  const [failure, setFailure] = useState<string | null>(null);
  const shownFailure = failure ?? (transcriptError ? actionFailureWord(t, new Error(transcriptError)) : null);
  const mongle = useCommodoreMongleState(commodoreId ?? "");
  const sidebar = useSidebarPlacement();
  const commodoreSection = commodoreId ? commodoreSectionName(sidebar, commodoreId) : null;
  const mapMode = useCommodoreMapMode(commodoreId);
  // 사령관 대화 화면(세부가 아닌 동안)의 대화 머리에 컨텍스트 칩이 선다.
  // 지도일 때는 채팅 세션의 컨텍스트 칩·▥ 단추를 내려 막대에 사령관 이름 자리를 둔다(데스크톱 지도도 칩을 가린다).
  useMobileContextRailScope((!panel ? mapMode !== "map" : section === "log") && commodoreId ? { kind: "surface", surfaceId: COMMODORE_SURFACE_ID, params: { commodoreId } } : null);
  // 세부에서 다른 화면으로 옮기는 동작 — 세부(구역·기억 단계 포함)를 먼저 접어 막대가 쌓은 깊이 항목을 걷고, 그 뒤로(popstate)가 내려앉은 뒤에 옮긴다(`mobileBar.leave`).
  // 접기 전에 옮기면 그 항목이 history에 남아, 다음 뒤로가 그것을 걷으며 주소만 사령관으로 돌아가고 화면은 남는다(홈 시트의 「닫고 나서 연다」와 같은 규칙).
  const leave = useCallback((run: () => void) => {
    if (!bar) { run(); return; }
    bar.leave(() => {
      setSection(null);
      setMemoryTrail([]);
      setPanel(false);
      if (commodoreId) setCommodoreMapMode(commodoreId, "chat");
    }, run);
  }, [bar, commodoreId]);
  useEffect(() => commodoreId ? registerCommodoreDeparture(commodoreId, leave) : undefined, [commodoreId, leave]);
  useEffect(() => {
    if (!commodoreId) return undefined;
    return subscribeCommodoreDeletionComplete((notice) => {
      if (notice.commodoreId !== commodoreId) return;
      leave(() => setMobileDestination({ kind: "home" }));
    });
  }, [commodoreId, leave]);
  // 다른 사령관으로 옮기면 채팅으로 시작한다.
  useEffect(() => { if (commodoreId) setCommodoreMapMode(commodoreId, "chat"); }, [commodoreId]);
  useEffect(() => {
    const reset = () => {
      setSection(null);
      setMemoryTrail([]);
      setPanel(false);
      if (commodoreId) setCommodoreMapMode(commodoreId, "chat");
    };
    panelResetListeners.add(reset);
    return () => { panelResetListeners.delete(reset); };
  }, [commodoreId]);
  useEffect(() => {
    if (!bar) return;
    const inMap = mapMode === "map";
    const depthBase = inMap ? 1 : 0;
    if (!panel) {
      bar.set({
        title,
        depth: depthBase,
        ...(inMap && commodoreId ? { onBack: () => setCommodoreMapMode(commodoreId, "chat") } : {}),
        // 가운데 큰 아바타·이름 알약은 세부, 채팅에서는 오른쪽에 신경망 직행 단추 하나만 두고 신경망에서는 왼쪽 ‹ 만 둔다.
        portrait: {
          label: t("commodore.mobile.openPanel"),
          avatar: commodoreId ? <CommodoreAvatar commodoreId={commodoreId} state={mongle} size={72} label="" decorative /> : null,
          avatarKey: `${commodoreId ?? ""}:${mongle}`,
          ...(commodoreId ? { toneKey: commodoreAvatarKey(commodoreId) } : {}),
          ...(commodoreSection ? { section: commodoreSection } : {}),
          onPress: () => { setSection(null); setPanel(true); },
        },
        ...(!inMap && commodoreId ? {
          actions: [
            { id: "map", label: t("commodore.map.toggle.map"), icon: <CommodoreMapGlyph size={20} />, run: () => setCommodoreMapMode(commodoreId, "map") },
          ],
        } : {}),
      });
      return;
    }
    if (section === null) {
      // 세부의 막대는 둥근 ‹ · ⋮ 뿐이다 — 이름은 본문의 큰 머리가 말한다. ⋮ 는 데스크톱 사이드바 사령관 메뉴의 Theater 추가를 옮긴 것이다.
      bar.set({
        title: "",
        round: true,
        depth: depthBase + 1,
        onBack: () => setPanel(false),
        menu: {
          label: t("commodore.mobile.more"),
          caption: title,
          items: [
            { id: "theaters", label: t("commodore.mobile.theaters"), icon: <TheaterIcon />, run: () => setSection("settings") },
            ...(actions && commodoreId ? [{ id: "delete", label: t("commodore.mobile.delete"), icon: <TrashIcon />, destructive: true, disabled: !online, run: () => actions.delete(commodoreId) }] : []),
          ],
        },
      });
      return;
    }
    bar.set({
      title: sectionTitle(t, section),
      subtitle: title,
      round: true,
      depth: depthBase + 2 + (section === "info" ? memoryTrail.length : 0),
      onBack: () => { if (section === "info" && memoryTrail.length) setMemoryTrail((trail) => trail.slice(0, -1)); else setSection(null); },
    });
  }, [bar, panel, section, memoryTrail, title, mongle, commodoreId, commodoreSection, online, t, actions, mapMode]);

  useEffect(() => {
    if (!enabled) return;
    if (!commodoreId) return;
    void loadCommodore(commodoreId, false, server);
    if (transcriptNeeded(commodoreId, server)) void loadTranscript(commodoreId, { server });
  }, [commodoreId, enabled, server]);
  useEffect(() => { setFailure(null); }, [section, panel]);

  const fail = useCallback((error: unknown) => setFailure(actionFailureWord(t, error)), [t]);
  const clear = useCallback(() => setFailure(null), []);
  const requestMapReview = useCallback((entry: MemoryEntry) => {
    if (!commodoreId) return;
    fillCommodoreComposerDraft(commodoreId, formatMemoryReviewDraft(t, entry), { preserveExisting: true });
    setCommodoreMapMode(commodoreId, "chat");
  }, [commodoreId, t]);
  const openChatObjective = useCallback((objectiveId: string) => {
    if (!commodoreId) return;
    leave(() => {
      // 지휘관 목록에서 열 때와 같은 대화 착지·뒤로 가기 경로를 쓴다(시작 전 목표 포함). 정보 탭은 열지 않는다.
      setMobileReturnDestination({ kind: "plugin", entryId: "commodore", params: { commodoreId } });
      openCommanderOnPhone(commodoreId, objectiveId);
    });
  }, [commodoreId, leave]);
  const run = view?.run;
  const editLook = actions && commodoreId ? () => actions.editLook({ commodoreId, label: title, alias }) : null;

  // 화면은 호스트 상단 막대 뒤로 흐른다 — 대화는 호스트 대화 화면이, 세부와 하위 화면은 제 스크롤 영역이 막대 몫(--m-chrome-top)을 위에 비운다.
  // 재시도·오류 띠는 알림 띠라 그것이 서면 호스트가 막대 아래에서 화면을 시작한다. CLI 원인은 카드가 받으므로 띠를 세우지 않는다.
  const retryBand = (run?.phase === "retrying" || run?.phase === "error") && commodoreCliCause(run.reason) === null;
  const flow = !retryBand;
  const navDepth = !panel ? (mapMode === "map" ? 1 : 0) : section === null ? 1 : 2 + (section === "info" ? memoryTrail.length : 0);
  const navViewKey = !panel
    ? (mapMode === "map" ? "map" : "chat")
    : section === null
      ? "profile"
      : `section:${section}`;
  const prevNavRef = useRef({ depth: navDepth, key: navViewKey });
  const navMotionRef = useRef("");
  if (prevNavRef.current.key !== navViewKey) {
    navMotionRef.current = navDepth >= prevNavRef.current.depth ? " mobile-ov-push" : " mobile-ov-pop";
    prevNavRef.current = { depth: navDepth, key: navViewKey };
  }
  const navMotionClass = navMotionRef.current;
  return (
    <div className="objectives-cm" {...(flow ? { "data-mobile-chrome": "flow" } : {})}>
      {retryBand ? (
        <div className="objectives-cm-band">
          {run.phase === "retrying" ? (
            <span className="objectives-cm-band-text">{[run.reason ? errorWord(t, run.reason) : null, run.nextWakeAt ? t("commodore.drawer.retryAt", { time: clockTime(run.nextWakeAt) }) : null].filter(Boolean).join(" · ")}</span>
          ) : (
            <span className="objectives-cm-band-text is-danger">{[t("commodore.meta.error"), run.reason ? errorWord(t, run.reason) : null].filter(Boolean).join(" · ")}</span>
          )}
          <span className="objectives-cm-band-actions">
            <button type="button" data-press="r1" className="objectives-cm-band-act" disabled={!online || !commodoreId} onClick={() => { if (!commodoreId) return; clear(); void retryCommodore(commodoreId).catch(fail); }}>{t("commodore.drawer.retryNow")}</button>
            <button type="button" data-press="r1" className="objectives-cm-band-act" disabled={!online || !commodoreId} onClick={() => { if (!commodoreId) return; clear(); void retryCommodoreNewSession(commodoreId).catch(fail); }}>{t("commodore.drawer.retryNewSession")}</button>
            {run.failedMessage ? <button type="button" data-press="r1" className="objectives-cm-band-act" disabled={!online || !commodoreId} onClick={() => { if (!commodoreId) return; clear(); void skipCommodoreFailed(commodoreId).catch(fail); }}>{t("commodore.drawer.skipFailed")}</button> : null}
          </span>
        </div>
      ) : null}
      <div key={navViewKey} className={`objectives-cm-fill${panel ? " is-panel" : ""}${navMotionClass}`}>
        {panel ? (
          <>
            {section === null && commodoreId ? <CommodoreMobileProfile t={t} commodoreId={commodoreId} view={view} name={title} sessions={sessionsPort} onOpen={openSection} onOpenMap={openMap} onEdit={editLook} /> : null}
            {section === "sessions" && SessionsList && commodoreId ? <div className="objectives-cm-fill objectives-cm-sessions"><SessionsList commodoreId={commodoreId} leave={leave} /></div> : null}
            {section === "routines" ? <div className="objectives-cm-content"><div className="objectives-cm-pad"><CommodoreRoutines commodoreId={commodoreId ?? ""} language={commodoreLanguage() ?? "en"} /></div></div> : null}
            {/* 정보 화면 — 설명 · 정보 아래 기억이 한 스크롤로 선다. 기억 항목을 열면 그 항목이 화면 전체를 받는다. */}
            {section === "info" && view ? <CommodoreMobileMemory t={t} theaterId={commodoreId ?? ""} trail={memoryTrail} onOpen={openMemory} onTrim={trimMemory} leave={leave} header={<CommodoreMobileDescription t={t} theaterId={commodoreId ?? ""} view={view} online={online} failure={failure} onFail={fail} onClear={clear} />} /> : null}
            {section === "settings" && view ? <CommodoreMobileSettings t={t} theaterId={commodoreId ?? ""} view={view} online={online} failure={failure} onFail={fail} onClear={clear} /> : null}
          </>
        ) : (
          mapMode === "map" && view && commodoreId ? (
            <div className="objectives-cm-fill">
              <CommodoreMapScreen
                t={t}
                commodoreId={commodoreId}
                state={view.state}
                facts={mapPanelFacts(view.run, view.defaults.model)}
                mobilePanel
                onRequestReview={requestMapReview}
                onOpenObjective={openChatObjective}
                onExit={() => setCommodoreMapMode(commodoreId, "chat")}
              />
            </div>
          ) : (
            <CommodoreMobileChat
              t={t}
              language={commodoreLanguage() ?? "en"}
              commodoreId={commodoreId ?? ""}
              requestedAskId={requestedAskId}
              failure={shownFailure}
              onFailureChange={setFailure}
            />
          )
        )}
      </div>
    </div>
  );
}

/* ── 세부(프로필) ─────────────────────────────────────────────────────── */

const noAttentionCount = (_commodoreId: string): number => 0;
const isLive = (objective: { readonly done: object | null; readonly removed: object | null }) => objective.done === null && objective.removed === null;

/**
 * 세부 첫 화면 — 큰 아바타 · 이름 · 상태 한 줄 · 「편집」(이름·모양 시트), 그 아래 둥근 카드 두 장의 구역 행이다. 행 오른쪽 회색 값은
 * 이미 읽는 스토어에서만 얻는다(보드 목표 · 사령관 상태 · 기억). 값이 없으면 칸을 비우고 › 만 둔다.
 */
function CommodoreMobileProfile({ t, commodoreId, view, name, sessions, onOpen, onOpenMap, onEdit }: {
  readonly t: T;
  readonly commodoreId: string;
  readonly view: CommodoreView | null;
  readonly name: string;
  readonly sessions: CommodoreMobileSessions | null;
  readonly onOpen: (section: CommodoreMobileTab) => void;
  readonly onOpenMap: () => void;
  readonly onEdit: (() => void) | null;
}) {
  const board = useObjectiveTheater(commodoreId);
  const memory = useCommodoreMemory(commodoreId);
  const commodore = useCommodoreList().find((item) => item.commodoreId === commodoreId) ?? null;
  const theaters = commodore?.theaters ?? [];
  const theatersValue: ProfileValue = theaters.length === 1
    ? { text: theaters[0]!.label }
    : theaters.length > 1
      ? { text: t("commodore.mobile.count", { n: theaters.length }) }
      : null;
  const objectives = board.objectives.filter(isLive);
  const status = view && !view.boardReady ? t("commodore.failed.boardUnavailable") : commodorePillStatus(t, view);
  // 지휘관 세션 — 그 화면 머리의 「확인 필요 N」과 같은 수(호스트의 확인 필요 요약)가 먼저, 없으면 진행 중인 목표 수.
  const useAttentionCount = sessions?.useAttentionCount ?? noAttentionCount;
  const attention = useAttentionCount(commodoreId);
  const running = objectives.filter(isRunningObjective).length;
  const sessionsValue: ProfileValue = attention > 0 ? { text: t("commodore.mobile.attention", { n: attention }), tone: "awaiting" }
    : running > 0 ? { text: t("commodore.mobile.running", { n: running }) }
    : objectives.length > 0 ? { text: t("commodore.mobile.count", { n: objectives.length }) }
    : null;
  const run = view?.run;
  const logValue: ProfileValue = !run ? null
    : run.phase === "turn" ? { text: t("commodore.meta.turn") }
    : run.phase === "error" ? { text: t("commodore.meta.error"), tone: "danger" }
    : run.phase === "retrying" && run.nextWakeAt ? { text: t("commodore.meta.retrying", { time: clockTime(run.nextWakeAt) }) }
    : run.totals.actions > 0 ? { text: t("commodore.meta.handled", { n: run.totals.actions }) } : null;
  const memoryValue: ProfileValue = memory.loaded && memory.entries.length > 0 ? { text: t("commodore.mobile.count", { n: memory.entries.length }) } : null;
  // 설정 화면의 모델 줄과 같은 이름으로 말한다 — 저장된 모델 id는 보이지 않는다.
  const roster = useCommodoreRoster("agent");
  const modelWords = view ? rosterCoordinateWords(roster, view.state.model !== undefined ? commodoreValue(view.state) : view.defaults, t("commodore.board.commander.effortAuto")) : null;
  const settingsValue: ProfileValue = modelWords ? { text: [modelWords.model, modelWords.effort].filter(Boolean).join(" · ") } : null;
  const routinesValue: ProfileValue = view ? { text: t("commodore.routines.enabledCount", { n: (view.state.routines ?? []).filter((r) => r.enabled).length }) } : null;
  const usage = run ? [t("commodore.mobile.usage"), t("commodore.drawer.session", { n: run.totals.session }), t("commodore.drawer.cost", { cost: run.totals.costUsd.toFixed(2) })].join(" · ") : "";
  const mongleState = useCommodoreMongleState(commodoreId);
  return (
    <div className="objectives-cm-profile">
      <div className="objectives-cm-hero">
        <CommodoreAvatar commodoreId={commodoreId} state={mongleState} size={104} label="" decorative />
        <h2 className="objectives-cm-hero-name">{name}</h2>
        {status ? <p className="objectives-cm-hero-status">{status}</p> : null}
        {onEdit ? <button type="button" data-press="r3" className="objectives-cm-pill objectives-cm-edit" aria-label={t("commodore.mobile.editAria", { name })} onClick={onEdit}>{t("commodore.mobile.edit")}</button> : null}
      </div>
      <nav className="objectives-cm-cards" aria-label={t("commodore.mobile.sections")}>
        <div className="objectives-cm-card">
          <ProfileRow dataSection="map" icon={<CommodoreMapGlyph size={20} />} label={t("commodore.edge.network")} value={null} onPress={onOpenMap} />
          {sessions ? <ProfileRow dataSection="sessions" icon={<TargetIcon />} label={t("commodore.tabs.sessions")} value={sessionsValue} onPress={() => onOpen("sessions")} /> : null}
          <ProfileRow dataSection="theaters" icon={<TheaterIcon />} label={t("commodore.mobile.theaters")} value={theatersValue} onPress={() => onOpen("settings")} />
          <ProfileRow dataSection="log" icon={<LogIcon />} label={t("commodore.tabs.conversation")} value={logValue} onPress={() => onOpen("log")} />
          <ProfileRow dataSection="routines" icon={<ClockIcon />} label={t("commodore.tabs.routines")} value={routinesValue} onPress={() => onOpen("routines")} />
        </div>
        <div className="objectives-cm-card">
          <ProfileRow dataSection="info" icon={<InfoIcon />} label={t("commodore.tabs.info")} value={memoryValue} onPress={() => onOpen("info")} />
          <ProfileRow dataSection="settings" icon={<GearIcon />} label={t("commodore.tabs.settings")} value={settingsValue} onPress={() => onOpen("settings")} />
        </div>
      </nav>
      {usage ? <p className="objectives-cm-profile-foot">{usage}</p> : null}
    </div>
  );
}

type ProfileValue = { readonly text: string; readonly tone?: "awaiting" | "danger" } | null;

function ProfileRow({ dataSection, icon, label, value, onPress }: { readonly dataSection: string; readonly icon: ReactNode; readonly label: string; readonly value: ProfileValue; readonly onPress: () => void }) {
  return (
    <button type="button" data-press="r2" className="objectives-cm-prow" data-section={dataSection} onClick={onPress}>
      <span className="objectives-cm-prow-ic">{icon}</span>
      <span className="objectives-cm-prow-lb">{label}</span>
      {value ? <span className={`objectives-cm-prow-val${value.tone ? ` is-${value.tone}` : ""}`}>{value.text}</span> : null}
      <span className="objectives-cm-prow-caret"><ChevronIcon /></span>
    </button>
  );
}

/* ── 대화(기본 화면) — canary의 단일 사령관 대화 본문(CommodoreChatPane)을 모바일 셸에 얹는다 ── */

function CommodoreMobileChat({ t, language, commodoreId, requestedAskId, failure, onFailureChange }: {
  readonly t: T;
  readonly language: "en" | "ko";
  readonly commodoreId: string;
  readonly requestedAskId: string | null;
  readonly failure: string | null;
  readonly onFailureChange: (message: string | null) => void;
}) {
  const openReference = useCallback((objectiveId: string) => {
    setMobileReturnDestination({ kind: "plugin", entryId: "commodore", params: { commodoreId } });
    openOwnedObjectiveOnPhone(commodoreId, objectiveId);
  }, [commodoreId]);
  const openCommodore = useCallback((id: string) => openCommodoreMobile("log", id), []);
  const openUIOpen = useCommodoreOpenUIPort(commodoreId, openReference, openCommodore);
  const openBoardAction = useMemo<AgentConversationProps["openBoardAction"]>(() => ({
    label: t("commodore.trail.open"),
    open: (entry) => { if (entry.objectiveId) openReference(entry.objectiveId); },
  }), [t, openReference]);
  const boardAsk = useMemo(
    () => (requestedAskId ? { askId: requestedAskId, nonce: 1 } : null),
    [requestedAskId],
  );
  return (
    <div className="objectives-cm-fill objectives-cm-conversation">
      <CommodoreChatPane
        commodoreId={commodoreId}
        language={language}
        boardAsk={boardAsk}
        onOpenReportObjective={openReference}
        openBoardAction={openBoardAction}
        openUIOpen={openUIOpen}
        inlineWorking
        failure={failure}
        onFailureChange={onFailureChange}
        afterLog={commodoreId ? (
          <ShareStackHost language={language}>
            <CommodoreComputerScreenShare commodoreId={commodoreId} language={language} />
          </ShareStackHost>
        ) : null}
      />
    </div>
  );
}

/* ── 정보 화면의 설명(CM-2c) ──────────────────────────────────────────── */

interface TabProps {
  readonly t: T;
  readonly theaterId: string;
  readonly view: CommodoreView;
  readonly online: boolean;
  readonly failure: string | null;
  readonly onFail: (error: unknown) => void;
  readonly onClear: () => void;
}

/** 정보 화면 머리 — 설명 입력. 기억 트리가 이 아래에 이어 선다. */
function CommodoreMobileDescription({ t, theaterId, view, online, failure, onFail, onClear }: TabProps) {
  return (
    <>
      <CommodoreDescription key={theaterId} t={t} commodoreId={theaterId} description={view.state.description} online={online} onFail={onFail} onClear={onClear} />
      {failure ? <p className="objectives-cm-note" role="alert">{failure}</p> : null}
    </>
  );
}

/* ── 설정 탭(CM-2e) ───────────────────────────────────────────────────── */

function CommodoreMobileSettings({ t, theaterId, view, online, failure, onFail, onClear }: TabProps) {
  const server = useMachine();
  const { state, defaults, run } = view;
  const act = (work: () => Promise<void>) => { onClear(); void work().catch(onFail); };
  // 좌표 두 칸은 데스크톱 서랍과 같은 공유 선택기 — 폰 설정 화면 안이라 호스트의 좌표 시트로 열린다. 사령관 좌표를 비우면 기본값,
  // 지휘관 좌표를 비우면 「라우팅」이다. 저장값 null은 그대로다.
  const modelOverridden = state.model !== undefined;
  const launchRoster = useCommodoreRoster("launch");
  const pool = useRoutingPoolData(launchRoster, t);
  const commodoreGuide = roleGuide("overseer", pool.thresholds);
  const commanderGuide = roleGuide("lead", pool.thresholds);
  const usage = [t("commodore.drawer.session", { n: run.totals.session }), t("commodore.drawer.cost", { cost: run.totals.costUsd.toFixed(2) })].join(" · ");
  const poolCountLabel = pool.entries.length === 0 ? t("commodore.pool.mobileEmpty") : t("commodore.pool.mobileCount", { n: pool.entries.length });

  return (
    <div className="objectives-cm-content">
      <div className="objectives-cm-pad objectives-cm-settings">
        {failure ? <p className="objectives-cm-note" role="alert">{failure}</p> : null}
        <CommodoreTheaters commodoreId={theaterId} phone />
        <SettingsCard description={t("commodore.settings.modelHint")}>
          <SettingsRow label={t("commodore.settings.model")} icon={<SparkIcon />} disabled={!online}>
            <CommodoreCoordinateField
              t={t}
              target="agent"
              label={t("commodore.drawer.modelAria")}
              value={commodoreValue(state)}
              fallback={defaults}
              disabled={!online}
              rowNote={(row) => mobileRowNote(t, commodoreGuide, row)}
              {...(modelOverridden ? { reset: { label: t("commodore.settings.useDefault"), onSelect: () => act(() => setCommodoreCoordinates(theaterId, null, server)) } } : {})}
              onChange={(next) => act(() => setCommodoreCoordinates(theaterId, commodoreCoordinates(state, defaults, next), server))}
            />
          </SettingsRow>
        </SettingsCard>
        <SettingsCard>
          <SettingsRow label={t("commodore.settings.commander")} hint={t("commodore.settings.commanderHint")} icon={<TargetIcon />} disabled={!online}>
            <CommodoreCoordinateField
              t={t}
              target="launch"
              label={t("commodore.settings.commanderAria")}
              value={commanderValue(state)}
              fallback={COMMANDER_PRESET}
              disabled={!online}
              judgment={{ active: commanderByJudgment(state), onPick: () => act(() => setCommodoreCommander(theaterId, null, server)) }}
              rowNote={(row) => mobileRowNote(t, commanderGuide, row)}
              onChange={(next) => act(() => setCommodoreCommander(theaterId, commanderCoordinates(state, next), server))}
            />
          </SettingsRow>
          <SettingsRow label={t("commodore.pool.title")} hint={t("commodore.pool.mobileScope")} icon={<PoolIcon />} disabled={!online}>
            <button
              type="button"
              className="fc-select__trigger fc-select--mobile objectives-cm-pool-trigger"
              disabled={!online}
              aria-label={pool.chipAria(t)}
              onClick={() => requestModelsPage("pool", server)}
            >
              <RoutingPoolGlyphStack providers={pool.poolProviders} />
              {pool.poolProviders.length > 0 ? <span className="objectives-cm-pool-sep" aria-hidden="true">·</span> : null}
              <span className="fc-select__value">{poolCountLabel}</span>
            </button>
          </SettingsRow>
        </SettingsCard>
        <SettingsCard>
          {/* 정보 행 — 누름 없음. 값 줄은 다른 행의 값과 같은 자리·같은 글자다(비활성 단추가 아니다). */}
          <SettingsRow label={t("commodore.mobile.usage")} icon={<ChartIcon />}>
            <span className="fc-select__trigger fc-select--mobile objectives-cm-info-value"><span className="fc-select__value">{usage}</span></span>
          </SettingsRow>
        </SettingsCard>
      </div>
    </div>
  );
}
