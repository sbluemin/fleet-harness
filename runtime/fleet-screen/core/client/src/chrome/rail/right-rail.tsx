import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { getConsoleAreaWidth, subscribeConsoleAreaResize } from "@fleet-console/ui/console-area";

import type { ConsoleLocale } from "@fleet-console/i18n";
import { resolveLocalizedText } from "@fleet-console/i18n/translate";

import "../../styles/rail.css";
import { useT } from "../../i18n/index.js";
import { ReconnectButton } from "../components/reconnect-button.js";
import { useViewedCommodoreId } from "../../integration/viewed-theater.js";
import { getServerConsoleState, subscribeServerConsoleState } from "../../integration/store.js";
import { useMachine } from "../../runtime/machine-scope.js";
import { sideBarOccupiedWidth, useSideBarState } from "../../../../../features/workbench/client/sidebar/objective-records-side-bar-store.js";
import type { ConnectionState } from "../../integration/types.js";
import { openRailPanel, reportRailOccupiedPx, useRailActivePanelId } from "./rail-store.js";
import {
  MIN_PANEL_WIDTH,
  clearStoredOuterWidth,
  readStoredOuterWidth,
  resolvePaneDefaultWidth,
  saveStoredOuterWidth,
} from "./pane-width.js";
import { useDeviceDisplaySettingsStore } from "../../../../../features/settings/client/global-settings-store.js";
import { resolveConsoleLanguage } from "../../../../../features/updates/client/whatsnew-i18n.js";
import { SETTINGS_RAIL_ENTRY_ID } from "../../../../../features/settings/client/settings-entry.js";
import { primaryPaneOf, useDesktopRailEntries, type RailEntryBinding } from "../pane/pane-registry.js";
import { RailSurface } from "../pane/rail-surface.js";

interface RightRailProps {
  readonly theaterId: string | null;
  /**
   * 열린 카드 맨 위에 서는 머리 — 대화 중심 화면이 도구 글자 탭을 싣는다. 없으면 카드는 지금처럼 본문뿐이다.
   */
  readonly header?: ReactNode;
  /** 대화 소유자가 명시적으로 주는 패널 강조. 다른 도구·전역 테마에는 전파하지 않는다. */
  readonly panelClassName?: string;
  readonly panelStyle?: CSSProperties;
  /**
   * 레일이 남겨 둘 가운데 폭(px). 생략하면 148px이다. 대화 중심 화면은 대화 칸의
   * 최소 폭과 여백을 넘긴다. 카드 폭 상한만 바뀌고, 기억한 외곽 폭은 그대로 보존된다.
   */
  readonly reservedArenaWidth?: number;
  /** 참이면 열린 패널의 선택·폭 기억을 건드리지 않고 시각·점유 폭(0)만 숨긴다(독립 본문 스테이지용). */
  readonly hidden?: boolean;
}

/** 대화 셸도 같은 하한으로 사이드바의 임시 compact 여부를 판정한다. */
export { MIN_PANEL_WIDTH } from "./pane-width.js";

/** 이 도구가 손대지 않은 상태에서 서는 폭 — 대표 페인이 선언한 픽셀 또는 등급. */
function declaredWidthOf(binding: RailEntryBinding | null): number {
  return Math.max(MIN_PANEL_WIDTH, resolvePaneDefaultWidth(primaryPaneOf(binding)));
}

/**
 * 도구 패널 카드 — 화면 오른쪽에 뜨는 부유 카드. 도구 아이콘은 여기 없다: 대화 중심 화면이 패널 머리에
 * 탭(RailTabs)을 세우고, 카드는 켜진 도구가 있을 때만 선다.
 */
// 부모(ObjectiveRecords)는 운영 상태가 바뀔 때마다 다시 그린다 — 받는 값이 그대로면 레일(과 열린 패널 본문)은 따라 그리지 않는다.
export const RightRail = memo(function RightRail({ theaterId, header, panelClassName, panelStyle, reservedArenaWidth = 148, hidden = false }: RightRailProps) {
  const t = useT();
  const server = useMachine();
  const subscribeState = useCallback((listener: () => void) => subscribeServerConsoleState(server, listener), [server]);
  const connection = useSyncExternalStore(subscribeState, () => getServerConsoleState(server).connection, () => "connecting" as const);
  const connectionLostAt = useSyncExternalStore(subscribeState, () => getServerConsoleState(server).connectionLostAt, () => null);
  const language = resolveConsoleLanguage(useDeviceDisplaySettingsStore().state?.language ?? "auto");
  const activePanelId = useRailActivePanelId();
  const bindings = useDesktopRailEntries();
  // 등록 목록에 없는 id는 조용히 무시한다 — 저장된 id는 유지되어 그 탭이 돌아오면 다시 선다.
  const activeBinding = activePanelId === null
    ? null
    : (bindings.find((binding) => binding.panes.length > 0 && binding.entry.id === activePanelId) ?? null);
  // 빈 대화에서는 Theater 도구의 본문을 내린다. 선택한 도구 id는 보존해 다음 대화에서 같은 도구가 다시 선다.
  const hasPanel = !hidden && activeBinding !== null && theaterId !== null;
  const [viewportWidth, setViewportWidth] = useState(() => getConsoleAreaWidth());
  // 부유 사이드바 카드의 점유 폭 — 두 카드는 같은 층(z --z-rail)의 절대 배치라 그리드가
  // 겹침을 막아 주지 않는다. 레일 폭 상한이 이 점유를 빼지 않으면 드래그·End 키 한 번에
  // 레일 카드가 사이드바 카드를 덮는다(Codex 리뷰 확정). 아레나 좌측 인셋과 같은 산식이다.
  const sideBar = useSideBarState();
  // 대화 중심 화면은 세 열이 맞붙는다 — 사이드바 카드 바깥 틈(24)이 없다.
  const sideBarOccupiedPx = sideBarOccupiedWidth(sideBar);
  const maxPanelWidth = Math.max(MIN_PANEL_WIDTH, Math.floor(viewportWidth - reservedArenaWidth - sideBarOccupiedPx));

  // 외곽 폭은 하나다. 조절값은 탭·도구를 바꿔도 유지되고, 없으면 처음 선 패널의 선언값을
  // 세션 동안 붙잡는다 — 탭마다 선언 기본값으로 다시 덮지 않는다.
  const [storedOuter, setStoredOuter] = useState<number | null>(() => readStoredOuterWidth(activePanelId));
  const [latchedDefault, setLatchedDefault] = useState<number | null>(null);
  if (storedOuter === null && latchedDefault === null && activeBinding !== null) {
    setLatchedDefault(declaredWidthOf(activeBinding));
  }
  const declaredWidthRef = useRef(0);
  declaredWidthRef.current = declaredWidthOf(activeBinding);

  // 저장 폭은 클램프 없이 desired로 보존한다 — init에서 클램프한 값을 desired로 심으면
  // 큰 화면에서 저장한 폭이 좁은 창 로드 한 번에 소실되어, 창을 다시 넓혀도 복원되지
  // 않는다(Codex 리뷰 확정 — 구 폭 기억 effect의 restore-on-expansion 계약 승계).
  const desiredWidth = Math.max(MIN_PANEL_WIDTH, storedOuter ?? latchedDefault ?? declaredWidthOf(activeBinding));
  const [cardWidth, setCardWidthState] = useState(() => Math.min(maxPanelWidth, desiredWidth));
  const cardWidthRef = useRef(cardWidth);
  const [isDragging, setIsDragging] = useState(false);
  const maxPanelWidthRef = useRef(maxPanelWidth);
  maxPanelWidthRef.current = maxPanelWidth;
  // 조절은 언제나 **화면에 선 도구**의 몫이다 — 핸들러는 안정 참조로 두고 대상만 ref로 읽는다.
  const activePaneIdRef = useRef<string | null>(null);
  activePaneIdRef.current = activeBinding?.entry.id ?? null;

  useLayoutEffect(() => {
    const syncWidth = () => {
      const next = getConsoleAreaWidth();
      setViewportWidth((current) => current === next ? current : next);
    };
    syncWidth();
    return subscribeConsoleAreaResize((rect) => {
      setViewportWidth((current) => current === rect.width ? current : rect.width);
    });
  }, []);

  // 뷰포트 클램프 — 좁아지면 즉시 줄이고, 다시 넓어지면 기억한 외곽 폭으로 복귀한다.
  // 탭이 바뀌어도 desired는 같은 외곽 폭이다.
  // 드래그 중에는 포인터가 폭의 주인이라 desired를 보지 않는다. 클램프된 표시 폭은 저장하지 않는다.
  useLayoutEffect(() => {
    const target = isDragging ? cardWidthRef.current : desiredWidth;
    const next = Math.max(MIN_PANEL_WIDTH, Math.min(maxPanelWidth, target));
    if (next === cardWidthRef.current) return;
    cardWidthRef.current = next;
    setCardWidthState(next);
  }, [isDragging, maxPanelWidth, desiredWidth]);

  // 아레나 계산의 원료 — 레일이 가운데 칸 위에서 점유하는 폭을 스토어로 보고한다.
  // 대화 칸과 지도 인셋이 이 값으로 열린 카드를 피한다.
  const slotWidth = hasPanel ? Math.min(cardWidth, maxPanelWidth) : 0;
  useLayoutEffect(() => {
    reportRailOccupiedPx(slotWidth, !isDragging);
  }, [slotWidth, isDragging]);

  const resizeDragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => {
    resizeDragCleanupRef.current?.();
    resizeDragCleanupRef.current = null;
  }, []);

  const handleResizeDragStart = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    resizeDragCleanupRef.current?.();
    resizeDragCleanupRef.current = null;
    const startX = e.clientX;
    const startWidth = cardWidthRef.current;
    // 끌기의 주인은 손잡이를 잡은 그 도구다 — 시작점의 다른 값들과 함께 여기서 고정한다.
    // 제스처가 지속되는 동안 라우트 변경이 다른 패널을 세울 수 있고, 놓는 순간의 활성 도구를
    // 읽으면 끌던 폭이 도착한 도구의 기억으로 샌다.
    const dragPanelId = activePaneIdRef.current;
    setIsDragging(true);

    const onMove = (ev: PointerEvent) => {
      const dx = startX - ev.clientX;
      const next = Math.max(MIN_PANEL_WIDTH, Math.min(maxPanelWidthRef.current, Math.round(startWidth + dx)));
      cardWidthRef.current = next;
      setCardWidthState(next);
    };

    const cleanup = () => {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      document.removeEventListener("pointercancel", onUp);
      if (resizeDragCleanupRef.current === cleanup) resizeDragCleanupRef.current = null;
    };

    const onUp = () => {
      cleanup();
      setIsDragging(false);
      if (dragPanelId !== null) {
        const saved = saveStoredOuterWidth(cardWidthRef.current);
        if (saved !== null) setStoredOuter(saved);
      }
    };

    resizeDragCleanupRef.current = cleanup;
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
    document.addEventListener("pointercancel", onUp);
  }, []);

  const handleResizeKeyDown = useCallback((event: React.KeyboardEvent) => {
    let next: number;
    const step = event.shiftKey ? 64 : 16;
    const currentMaxWidth = maxPanelWidthRef.current;

    switch (event.key) {
      case "ArrowLeft":
        next = cardWidthRef.current + step;
        break;
      case "ArrowRight":
        next = cardWidthRef.current - step;
        break;
      case "Home":
        next = MIN_PANEL_WIDTH;
        break;
      case "End":
        next = currentMaxWidth;
        break;
      default:
        return;
    }

    event.preventDefault();
    next = Math.max(MIN_PANEL_WIDTH, Math.min(currentMaxWidth, Math.round(next)));
    cardWidthRef.current = next;
    setCardWidthState(next);
    if (activePaneIdRef.current !== null) {
      const saved = saveStoredOuterWidth(next);
      if (saved !== null) setStoredOuter(saved);
    }
  }, []);

  // 가장자리 더블클릭의 "패널 폭 초기화" — 외곽 폭 기억을 지우고, 지금 패널의 선언값을
  // 이후 탭의 폭으로 붙잡는다.
  const handleResetCardWidth = useCallback(() => {
    if (activePaneIdRef.current === null) return;
    clearStoredOuterWidth();
    setStoredOuter(null);
    setLatchedDefault(declaredWidthRef.current);
  }, []);

  return (
    <div
      className={`right-rail${hasPanel ? " is-open" : ""}${isDragging ? " is-dragging" : ""}`}
      role="complementary"
      aria-label={t("rail.chrome.aria")}
      inert={!hasPanel}
      style={{ "--right-rail-panel-width": `${slotWidth}px` } as CSSProperties}
    >
      <div className={`right-rail-panel-slot${hasPanel && header ? " has-header" : ""}${panelClassName ? ` ${panelClassName}` : ""}`} style={panelStyle}>
        {hasPanel && header ? <div className="right-rail-panel-header">{header}</div> : null}
        {hasPanel && (
          <div
            className="right-rail-resize-handle"
            onPointerDown={handleResizeDragStart}
            // 옛 톱니 메뉴의 "패널 폭 초기화"는 조작 대상 위의 직접 조작으로 온다 —
            // 더블클릭이 기억된 폭을 지우고 패널이 선언한 기본값으로 되돌린다.
            onDoubleClick={handleResetCardWidth}
            title={t("rail.chrome.resetWidth")}
            onKeyDown={handleResizeKeyDown}
            role="separator"
            aria-orientation="vertical"
            tabIndex={0}
            aria-label={t("rail.chrome.resizeCard")}
            aria-valuenow={Math.round(cardWidth)}
            aria-valuemin={MIN_PANEL_WIDTH}
            aria-valuemax={maxPanelWidth}
          />
        )}
        {hasPanel && activeBinding !== null && (
          // 패널이 바뀌면 본문을 새로 세운다 — 떠난 패널의 구독과 요청이 도착한 패널로 새지 않는다.
          <RailSection
            key={activeBinding.entry.id}
            binding={activeBinding}
            theaterId={theaterId}
            connection={connection}
            connectionLostAt={connectionLostAt}
            language={language}
          />
        )}
      </div>
    </div>
  );
});

/**
 * 패널 머리의 글자 탭 — 지금 선 Theater Inbox 칸들이다. 배타 전환이라 한 번에 하나만 켜지고, 켜진 탭을 다시 눌러도 닫히지
 * 않는다. 설정은 톱니로만 열리므로 여기 서지 않는다. 탭의 문서 id(rail-tab-*)는 패널 영역의 이름표가 가리킨다.
 */
export function RailTabs({ language, filter }: {
  readonly language: ConsoleLocale;
  /** 세울 탭만 고른다 — 패널 머리가 고른 Theater 섹션의 탭만 세울 때 쓴다. */
  readonly filter?: (entryId: string) => boolean;
}) {
  const t = useT();
  const activePanelId = useRailActivePanelId();
  const tabs = useDesktopRailEntries().filter(({ entry, panes }) => panes.length > 0 && entry.id !== SETTINGS_RAIL_ENTRY_ID && (filter?.(entry.id) ?? true));
  return (
    <div className="right-rail-tabs" role="group" aria-label={t("rail.chrome.panelsAria")}>
      {tabs.map(({ entry }) => {
        const active = activePanelId === entry.id;
        const title = resolveLocalizedText(entry.title, language);
        return (
          <button
            key={entry.id}
            id={`rail-tab-${entry.id}`}
            className={`right-rail-ico is-text${active ? " is-active" : ""}`}
            type="button"
            aria-pressed={active}
            aria-label={title}
            data-tip={title}
            onClick={() => openRailPanel(entry.id)}
          >
            <span className="right-rail-ico-label">{title}</span>
          </button>
        );
      })}
    </div>
  );
}

interface RailSectionProps {
  readonly binding: RailEntryBinding;
  readonly theaterId: string | null;
  readonly connection: ConnectionState;
  readonly connectionLostAt: number | null;
  readonly language: ConsoleLocale;
}

/** 카드의 독점 상주자 — 본문뿐이다. 무엇인지는 활성 레일 아이콘이 이미 말하고, 닫는 길도 그
 *  아이콘(토글)과 접기 버튼이 갖고 있으므로 제목·닫기 줄을 따로 세우지 않는다. 그 30px은 패널
 *  본문이 카드 위 가장자리까지 채운다. 패널은 하나만 상주하므로 접기도 없다: 안 볼 패널은 접는
 *  게 아니라 닫거나 다른 패널로 교체한다. */
function RailSection(props: RailSectionProps) {
  return (
    <section className="right-rail-section" aria-label={resolveLocalizedText(props.binding.entry.title, props.language)}>
      <RailPanelBody {...props} />
    </section>
  );
}

// 폭과 무관한 props만 받는 memo 경계로 리사이즈 중 본문 재렌더를 건너뛴다. 본문 렌더는
// RailSurface가 소유한다 — 이 껍데기는 stale 덮개와 포커스 복원만 진다.
const RailPanelBody = memo(function RailPanelBody({ binding, theaterId, connection, connectionLostAt, language }: RailSectionProps) {
  const t = useT();
  const server = useMachine();
  const commodoreId = useViewedCommodoreId();
  const staleVisible = connection !== "live" && connectionLostAt !== null;
  const panelBodyRef = useRef<HTMLDivElement>(null);
  const panelContentRef = useRef<HTMLDivElement>(null);
  const staleVeilRef = useRef<HTMLDivElement>(null);
  const reconnectButtonRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const previousStaleVisibleRef = useRef(false);
  useLayoutEffect(() => {
    const wasVisible = previousStaleVisibleRef.current;
    previousStaleVisibleRef.current = staleVisible;
    if (!wasVisible && staleVisible) {
      const activeElement = document.activeElement;
      if (activeElement instanceof HTMLElement && panelContentRef.current?.contains(activeElement)) {
        returnFocusRef.current = activeElement;
        reconnectButtonRef.current?.focus();
      }
      return;
    }
    if (!wasVisible || staleVisible) return;

    // 이 layout effect가 실행될 때는 React가 wrapper의 inert를 이미 해제했다. 그 전에는
    // 실브라우저가 focus()를 조용히 무시하므로, 렌더 중 직접 복원하지 않는다.
    const returnFocus = returnFocusRef.current;
    returnFocusRef.current = null;
    if (returnFocus === null) return;
    const activeElement = document.activeElement;
    const focusStillOwned = activeElement === document.body
      || (activeElement instanceof HTMLElement && staleVeilRef.current?.contains(activeElement));
    if (!focusStillOwned) return;
    if (returnFocus?.isConnected && panelContentRef.current?.contains(returnFocus)) {
      returnFocus.focus();
    } else {
      panelBodyRef.current?.focus();
    }
  }, [staleVisible]);

  // 독점 섹션도 region이다. 설정은 탭이 아니라 문(톱니 토글)이 열므로 문을 라벨로
  // 삼고, 나머지 섹션은 자기 레일 탭(rail-tab-*)을 라벨로 삼는다.
  const doorSurface = binding.entry.id === SETTINGS_RAIL_ENTRY_ID;
  return (
    <div
      ref={panelBodyRef}
      id={`rail-panel-${binding.entry.id}`}
      className="right-rail-panel-body"
      role="region"
      aria-labelledby={doorSurface ? "rail-settings-toggle" : `rail-tab-${binding.entry.id}`}
      tabIndex={-1}
    >
      <div ref={panelContentRef} className="right-rail-panel-content" inert={staleVisible || undefined}>
        <RailSurface binding={binding} theaterId={theaterId} commodoreId={commodoreId} language={language} />
      </div>
      {/* 덮개도 배너와 같은 축으로 건다 — 재연결 시도 중에도 패널 값은 여전히 멈춰 있다. */}
      {staleVisible ? (
        <div ref={staleVeilRef} className="right-rail-stale-veil">
          <strong>{t("chrome.link.staleHeadline")}</strong>
          {server ? <ReconnectButton server={server} buttonRef={reconnectButtonRef} /> : null}
        </div>
      ) : null}
    </div>
  );
});
