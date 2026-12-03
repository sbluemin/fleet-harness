import { useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { commodoreListLoaded, subscribeCommodoreList, useMobileCommodoreSelection } from "../../../../../features/commodore/client/commodore-list.js";

import { useConsoleState } from "../../hooks/use-store.js";
import { forgetReportedMobileChrome, forgetReportedMobileEdge, reportMobileEdge } from "../../integration/mobile-appearance-store.js";
import { useConsoleLocale, useT } from "../../i18n/index.js";
import { focusObjective } from "../../integration/store.js";
import type { ConsoleState } from "../../integration/types.js";
import { useOptionalActiveServerStore } from "../../runtime/screen-context.js";
import { useRailEntries } from "../pane/pane-registry.js";
import { MobileAttentionProvider } from "./mobile-attention.js";
import { mobileHomeCommodoreId, useMobileAttention, useMobileDestinationBindings } from "./mobile-destinations.js";
import { MobileRequestBanner } from "./mobile-request-banner.js";
import { MobileToastHost } from "./mobile-toast.js";
import { MobileSheetHost } from "./mobile-sheet-host.js";
import { MobileChoicePopup, MobileCoordinateChoice, MobileModelChoice } from "./mobile-choice-popup.js";
import { reportShellChrome } from "./mobile-chrome.js";
import { openMobileChoice, useMobileChoice } from "./mobile-choice-store.js";
import { openMobileInput } from "./mobile-input-sheet.js";
import { openMobileSubScreen } from "./mobile-subscreen-store.js";
import { MobileSettingsHostContext } from "../../../../../features/settings/client/mobile-host.js";
import { useChromeHeightProperty } from "@fleet-console/ui/react";
import { MobileTopBar } from "./mobile-top-bar.js";
import { installMobileBackBridge } from "./mobile-back.js";
import { closeMobileObjective, readMobileObjectiveId } from "./mobile-objective-url.js";
import { installMobileHistory } from "./mobile-history.js";
import { consumeMobileReturnDestination, getMobileDestination, useMobileBar, useMobileDestination, useMobileSheetStack, registerMobileDestinationEntries, setMobileDestination, syncMobileDestinationUrl, pushMobileSheet, getMobileSheetStack } from "./mobile-store.js";
import { ledgerObjectiveId, openLedger } from "../../../../../features/execution/client/agent/chat/group/index.js";
import "../../styles/mobile.css";

/**
 * 모바일 배치의 틀: 상단 막대 · 화면(라우트) · 하단 시트. 탭 막대와 드로어는 없다 — 홈(사령관 목록)이 루트이고, 목적지는 홈의
 * 바로가기 시트가 연다. 「확인 필요」를 여기서 한 번 계산해 바로가기 건수·전체 화면·요청 배너가 같은 행을 읽게 한다.
 */
export function MobileFrame({ state, bands, children }: { readonly state: ConsoleState; readonly bands: ReactNode; readonly children: ReactNode }) {
  const navigate = useNavigate();
  const location = useLocation();
  const bindings = useRailEntries();
  const locale = useConsoleLocale();
  const { rows } = useMobileAttention(state);
  const destination = useMobileDestination();
  const selectedCommodoreId = useMobileCommodoreSelection();
  const commodoresLoaded = useSyncExternalStore(subscribeCommodoreList, commodoreListLoaded, commodoreListLoaded);

  // 저장된 선택을 확인하기 전에는 기다린다. 고른 사령관이 없으면 빈 화면 대신 홈 목록에서 고르게 한다.
  useEffect(() => {
    if (!commodoresLoaded || selectedCommodoreId !== null) return;
    const current = getMobileDestination();
    if (current.kind !== "plugin" || current.entryId !== "commodore" || current.params?.commodoreId) return;
    setMobileDestination({ kind: "home" });
    closeMobileObjective(false);
  }, [commodoresLoaded, destination, selectedCommodoreId]);

  // 목적지로 선언된 레일 엔트리를 스토어에 알린다 — 그 id를 연 요청(플러그인의 rail.open 등)은 시트가 아니라 화면이 된다.
  const shownDestinations = useMobileDestinationBindings(bindings, mobileHomeCommodoreId());
  const destinationIds = useMemo(() => new Set(shownDestinations.map((binding) => binding.entry.id)), [shownDestinations]);
  registerMobileDestinationEntries(destinationIds);
  // 보고 있던 목적지가 `shown`에서 거둬지면(실험 기능을 끔·Theater 전환) 막다른 길이 되지 않게 홈으로 돌려보낸다.
  useEffect(() => {
    if (destination.kind !== "plugin") return;
    const entryId = destination.entryId;
    const binding = bindings.find((candidate) => candidate.entry.id === entryId);
    // 레지스트리에 없는 id(옛 주소·지워진 플러그인)는 빈 화면이 아니라 홈이다 — 레지스트리는 앱이 마운트되기 전에 만들어져 있다.
    if (bindings.length > 0 && binding === undefined) { setMobileDestination({ kind: "home" }); return; }
    const declared = binding?.entry.mobile?.destination?.shown;
    if (declared !== undefined && !destinationIds.has(entryId)) setMobileDestination({ kind: "home" });
  }, [bindings, destination, destinationIds]);

  // 다른 화면에서 /objectives로 돌아오는 길이 도구·목적지 상태를 붙들고 있지 않게: 라우트가 홈이 아니면 홈으로 되돌려 둔다.
  const activeServerKey = useOptionalActiveServerStore()?.id ?? "__standalone__";
  const path = location.pathname.replace(/\/+$/, "");
  useEffect(() => { if (path === "/settings") setMobileDestination({ kind: "home" }); }, [path]);
  // 프로필 시트의 행으로 연 설정 상세(`/settings`)를 어떤 뒤로(브라우저·제스처·‹·브리지)로 떠나든 그 시트로 돌아온다 — 행이 시트의 history 항목을
  // 상세로 바꿔 쓰므로(S-51, 항목이 늘지 않는다) 브라우저 뒤로는 시트 없는 홈에 닿는다. ‹·브리지는 이미 시트를 열었으면 다시 열지 않는다.
  // 서버 전환 1차 커밋(`activeServerKey` 변경)에는 이전 서버의 `/settings`(`mobileProfileReturn`)가 아직 남아 있으므로
  // 서버가 바뀐 커밋에서는 `profileDetail`을 새 서버에 넘기지 않아 2차 커밋(`/objectives`)의 유령 프로필 시트 복귀를 막는다.
  const routeRef = useRef({ serverKey: activeServerKey, path, profileDetail: false });
  const profileDetail = path === "/settings" && (location.state as { readonly mobileProfileReturn?: true } | null)?.mobileProfileReturn === true;
  useEffect(() => {
    const previous = routeRef.current;
    const serverChanged = previous.serverKey !== activeServerKey;
    routeRef.current = { serverKey: activeServerKey, path, profileDetail: serverChanged ? false : profileDetail };
    if (!serverChanged && previous.profileDetail && path === "/objectives" && getMobileSheetStack().length === 0) {
      pushMobileSheet({ kind: "profile" });
    }
  }, [activeServerKey, path, profileDetail]);
  // 라우트 이동(replace)이 주소의 `?dest=`를 지울 수 있다 — 라우트가 정착한 뒤 목적지를 주소에 다시 적는다(새로고침 복원용).
  useEffect(() => { syncMobileDestinationUrl(); }, [path, destination]);

  // 뒤로가 마지막 가드에 닿으면 — 열린 Objective이나 홈이 아닌 목적지 루트이면 대화 목록(홈)으로 돌아간다(S-51 3).
  // 대화 목록이 루트다(4): 앱이면 false를 돌려 앱 기본(Console 목록)에 맡기고, 브라우저는 가드 두 칸을 넘어 이전 페이지로 간다.
  const backRef = useRef<() => boolean>(() => false);
  backRef.current = () => {
    const currentDest = getMobileDestination();
    if (path !== "/objectives" || currentDest.kind !== "home") {
      const returnTo = currentDest.kind === "plugin" && currentDest.entryId === "objectives" ? consumeMobileReturnDestination() : null;
      setMobileDestination(returnTo ?? { kind: "home" });
      if (path !== "/objectives") navigate("/objectives", { replace: true });
      return true;
    }
    const objectiveId = readMobileObjectiveId();
    if (objectiveId !== null) {
      if (ledgerObjectiveId(objectiveId) !== null) { openLedger(objectiveId, null); return true; }
      closeMobileObjective();
      return true;
    }
    return false;
  };
  // 이전 항목이 없는 새 탭은 [가드][루트] 두 칸뿐이라 go(-2)가 범위를 벗어난다 — 나갈 곳이 없으면 닫기만 시도하고 페이지에 남는다.
  useEffect(() => installMobileHistory(() => { if (backRef.current()) return; if (window.history.length > 2) window.history.go(-2); else window.close(); }), []);
  // 앱의 하드웨어 뒤로: 같은 우선순위를 함수 호출로 받는다(history.back을 따로 쓰지 않는다).
  useEffect(() => installMobileBackBridge(() => backRef.current()), []);

  // 시스템 바 색(S-03): 시트가 열리면 아래가 시트 면. 앱이면 네이티브가 칠하고 브라우저는 무시한다.
  const sheetOpen = useMobileSheetStack().length > 0;
  const t = useT();
  const settingsHost = useMemo(() => ({ moreLabel: t("mobile.settings.more"), openChoice: openMobileChoice, openInput: openMobileInput, openSubScreen: openMobileSubScreen, ModelChoice: MobileModelChoice, CoordinateChoice: MobileCoordinateChoice }), [t]);
  const connection = useConsoleState().connection;
  const choiceOpen = useMobileChoice() !== null;
  const reportChrome = reportShellChrome;
  const reportChromeRef = useRef(reportChrome);
  reportChromeRef.current = reportChrome;
  // 엣지투엣지 opt-in도 같은 흐름으로: 첫 마운트·겹침 변화에 보내고, 재연결·페이지 복귀에 다시 보낸다(계약 §2).
  const reportFrameChrome = () => { reportChromeRef.current(); reportMobileEdge(); };
  const forgetFrameChrome = () => { forgetReportedMobileChrome(); forgetReportedMobileEdge(); };
  useEffect(() => { reportFrameChrome(); }, [sheetOpen, choiceOpen]);
  // 재연결·페이지 복귀 뒤에는 지금 겹침 상태를 앱에 다시 알린다(NV-7) — 앱이 상태 바를 되돌려 놓았을 수 있다.
  useEffect(() => {
    if (connection !== "live") return;
    forgetFrameChrome();
    reportFrameChrome();
  }, [connection]);
  useEffect(() => {
    const resend = () => { if (document.visibilityState === "hidden") return; forgetFrameChrome(); reportFrameChrome(); };
    window.addEventListener("pageshow", resend);
    document.addEventListener("visibilitychange", resend);
    return () => { window.removeEventListener("pageshow", resend); document.removeEventListener("visibilitychange", resend); };
  }, []);

  // 상단 막대와 연결·상태 띠는 화면 위에 떠 있다 — 본문은 그 뒤로 흐르고, 화면의 스크롤 영역은 이 높이(`--m-chrome-top`)만큼 위를 비운다.
  // 막대 상태도 구독해, 화면이 막대를 올리거나 숨기는 커밋에 이 틀도 서서 그 그림에서 바로 다시 잰다(다음 프레임으로 미루지 않는다).
  useMobileBar();
  const frameRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  useChromeHeightProperty(headRef, frameRef, "--m-chrome-top");

  const openObjective = (objectiveId: string) => {
    setMobileDestination({ kind: "home" });
    if (path !== "/objectives") navigate("/objectives");
    focusObjective(objectiveId);
  };

  return (
    <MobileSettingsHostContext.Provider value={settingsHost}>
    <MobileAttentionProvider rows={rows}>
      <div ref={frameRef} className="mobile-frame" lang={locale}>
        <div ref={headRef} className="mobile-frame-head">
          <MobileTopBar />
          {/* 연결·상태 띠는 상단 막대 바로 아래에 선다(S-34). */}
          {bands}
        </div>
        {children}
        <MobileRequestBanner
          key={activeServerKey}
          state={state}
          viewingObjectiveId={path === "/objectives" && (destination.kind === "home" || destination.kind === "info") ? state.activeObjectiveId : null}
          onOpen={openObjective}
        />
        <MobileSheetHost state={state} />
        <MobileChoicePopup />
        <MobileToastHost />
      </div>
    </MobileAttentionProvider>
    </MobileSettingsHostContext.Provider>
  );
}
