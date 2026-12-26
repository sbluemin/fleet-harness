import { openObjectiveSearch } from "../../../core/client/src/integration/store.js";
import { shortcutCommandLabel } from "../../../core/client/src/integration/shortcut-bindings.js";
import { useCommodoreList } from "../../commodore/client/commodore-list.js";
import { searchDestinations } from "./search-destinations.js";
import { ArchiveGlyph } from "../../workspace/client/components/archive-glyph.js";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  getOwnerDocument,
  PopupPortal,
  usePopupDismiss,
  usePopupFocus,
  usePopupLayerId,
  type PopupDismissReason,
} from "@fleet-console/ui/popup-layer";

import { SettingsHelp } from "../../../core/client/src/chrome/components/settings-help.js";
import { getPaneStoreSnapshot } from "../../../core/client/src/chrome/pane/pane-store.js";
import { closeRailPanel, openRailPanel, useRailActivePanelId } from "../../../core/client/src/chrome/rail/rail-store.js";
import { useConsoleLocale, useT } from "../../../core/client/src/i18n/index.js";
import { useFeatureRegistry } from "../../../core/client/src/integration/feature-registry.js";
import { useOptionalActiveServerStore, useOptionalScreenSlots } from "../../../core/client/src/runtime/screen-context.js";
import {
  getEngagedStageComposerConversationId,
  restoreStageComposerFocus,
} from "../../workspace/client/conversation/conversation-composer-focus.js";
import { useBrowserEngine } from "../../browser/client/browser-engine.js";
import { ensureDisplaySettingsLoaded, loadGlobalSettings, useDeviceDisplaySettingsStore, useGlobalSettingsStore } from "./global-settings-store.js";
import { suppressSettingsHelpHover } from "./preferences-context.js";
import {
  browserSettingsSectionVisible,
  buildCoreSettingsSections,
  collectPluginSettingsSections,
  isDisplaySettingsSection,
  renderSettingsSection,
  resolveSettingsSectionId,
  SearchIcon,
  selectConsoleTheme,
  useNativeBrowserSettingsCapability,
  type SettingsSectionId,
} from "./sections.js";
import {
  closeSettingsModal,
  getSettingsSurfaceIntent,
  openSettingsModal,
  setSettingsModalSection,
  SettingsModalHeaderAction,
  SettingsReturnToWork,
  SettingsSectionEscape,
  useSettingsModal,
} from "./settings-door.js";
import { SETTINGS_PANE_ID, SETTINGS_RAIL_ENTRY_ID, pluginSettingsSectionId } from "./settings-entry.js";
import { buildChips, hostSectionOf, type SettingsChip } from "./settings-pane.js";
import {
  buildSettingsSearchItems,
  matchSettingsSearchItems,
  resolveSettingsItemElement,
  SettingsRevealContext,
  type SettingsRevealRequest,
  type SettingsSearchItem,
} from "./settings-search-index.js";
import "./settings-modal.css";

/**
 * 데스크톱 설정 — 대화 중심 화면 가운데 모달(심리스 미니멀리즘).
 *
 * 왼쪽은 항목 단위 전체 검색과 범주 목록, 오른쪽은 비스크롤 상단 바(제목·?·인플레이스 다크/라이트 전환·닫기)와
 * 독립 스크롤 본문이다. 항목 검색에서 Enter·클릭하면 해당 섹션으로 옮기고 접힌 영역을 펼친 뒤, 대상 항목이
 * 추가 스크롤 없이 즉시 가시 영역에 들어오도록 scrollTop을 맞추고 강조 펄스를 준다.
 */
export function SettingsModalHost({ visible }: {
  /** 대화 중심 화면이 지금 그려져 있는가(ObjectiveRecords 화면). */
  readonly visible: boolean;
}) {
  const modal = useSettingsModal();
  const railActive = useRailActivePanelId();
  const lastPanelRef = useRef<string | null>(null);
  if (railActive !== null && railActive !== SETTINGS_RAIL_ENTRY_ID) lastPanelRef.current = railActive;

  // 설정의 문은 레일을 열지 않지만, 이전 릴리스가 저장한 레일 활성 패널(localStorage)이나
  // 플러그인의 rail.open("settings")이 레일에 설정을 세우면 같은 섹션의 모달로 옮겨 선다.
  useLayoutEffect(() => {
    if (railActive === SETTINGS_RAIL_ENTRY_ID) {
      const section = getPaneStoreSnapshot().rail.find((instance) => instance.paneId === SETTINGS_PANE_ID)?.params.section;
      closeRailPanel(SETTINGS_RAIL_ENTRY_ID);
      // 레일은 독점 슬롯이라 설정이 서며 앞의 패널을 내렸다 — 모달은 패널을 밀어내지 않으므로 그 패널을 되세운다.
      if (lastPanelRef.current !== null) openRailPanel(lastPanelRef.current);
      openSettingsModal(section ?? null);
    }
  }, [railActive]);

  const intent = getSettingsSurfaceIntent();
  return visible && modal.open
    ? <SettingsModal section={modal.section} reveal={intent.reveal} returnConversationId={intent.returnConversationId} />
    : null;
}

const SEARCH_HIT_DURATION_MS = 2300;
const REVEAL_LAZY_TIMEOUT_MS = 4000;
const REVEAL_SWITCH_TIMEOUT_MS = 800;
const REVEAL_FAST_FALLBACK_MS = 180;

function highlightQueryMatch(text: string, query: string): ReactNode {
  const needle = query.trim();
  if (needle === "") return text;
  const idx = text.toLowerCase().indexOf(needle.toLowerCase());
  if (idx < 0) return text;
  return (
    <>
      {text.slice(0, idx)}
      <mark>{text.slice(idx, idx + needle.length)}</mark>
      {text.slice(idx + needle.length)}
    </>
  );
}

function SettingsModal({ section, reveal, returnConversationId }: {
  readonly section: string | null;
  readonly reveal: { readonly itemId: string; readonly seq: number } | null;
  readonly returnConversationId: string | null;
}) {
  const t = useT();
  const locale = useConsoleLocale();
  const registry = useFeatureRegistry();
  const activeServer = useOptionalActiveServerStore();
  const slots = useOptionalScreenSlots();
  const serverSettings = useGlobalSettingsStore();
  const displaySettings = useDeviceDisplaySettingsStore();
  const state = serverSettings.state;
  const saving = serverSettings.savingFields;
  const [query, setQuery] = useState(() => getSettingsSurfaceIntent().searchQuery ?? "");
  const [searchActiveIdx, setSearchActiveIdx] = useState(0);
  const [headerAction, setHeaderAction] = useState<{ readonly sectionId: SettingsSectionId; readonly node: ReactNode } | null>(null);
  const [revealRequest, setRevealRequest] = useState<SettingsRevealRequest | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const revealSeqRef = useRef(0);
  const handledRevealSeqRef = useRef(0);
  const hitTimerRef = useRef<number | null>(null);
  const id = useId();
  const layerId = usePopupLayerId();
  const sectionEscape = useRef<(() => boolean) | null>(null);
  const [engagedConversationId, setEngagedConversationId] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void loadGlobalSettings(controller.signal);
    void ensureDisplaySettingsLoaded(controller.signal);
    return () => {
      controller.abort();
      if (hitTimerRef.current !== null) {
        window.clearTimeout(hitTimerRef.current);
        hitTimerRef.current = null;
      }
    };
  }, []);

  // 처음 손이 닿는 자리는 지금 보는 범주다 — 검색에 커서를 세우면 열자마자 입력 상태가 되어 시끄럽다.
  // 입력창에 쓰던 중 설정을 열었다가 같은 대화로 돌아오면 입력창 커서를 되돌리고, 아니면 열기 직전 요소(사라졌으면 아바타)로 돌아간다.
  useLayoutEffect(() => {
    const popupDoc = getOwnerDocument(dialogRef.current);
    const screenDoc = typeof document !== "undefined" ? document : null;
    const active = popupDoc?.activeElement ?? screenDoc?.activeElement ?? null;
    const returnTo = active instanceof HTMLElement ? active : null;
    const engaged = getEngagedStageComposerConversationId(activeServer);
    setEngagedConversationId(engaged);
    if (getSettingsSurfaceIntent().searchQuery !== undefined) searchInputRef.current?.focus();
    else navRef.current?.querySelector<HTMLElement>('[role=tab][aria-selected="true"]')?.focus({ preventScroll: true });
    return () => {
      // 연 쪽이 대화를 말했으면(복구 바로가기) 그 대화가 우선이다 — 버튼이 입력창 포커스를 가져간 뒤에 열렸을 수 있다.
      const returnComposerConversationId = getSettingsSurfaceIntent().returnConversationId ?? engaged;
      if (returnComposerConversationId !== null && restoreStageComposerFocus(returnComposerConversationId, activeServer)) {
        return;
      }
      const target = returnTo?.isConnected && returnTo.offsetParent !== null
        ? returnTo
        : screenDoc?.querySelector<HTMLElement>(".sidebar-emblem") ?? null;
      if (!target) return;
      target.ownerDocument.defaultView?.focus?.();
      target.focus({ preventScroll: true });
    };
  }, [activeServer]);

  const engine = useBrowserEngine();
  const nativeBrowser = useNativeBrowserSettingsCapability();
  const browserVisible = browserSettingsSectionVisible({ ...nativeBrowser, state, engine });
  const coreSections = useMemo(
    () => buildCoreSettingsSections(t, state, browserVisible),
    [t, state, browserVisible],
  );
  const pluginSections = useMemo(
    () => collectPluginSettingsSections(registry.providers, locale, t),
    [registry.providers, locale, t],
  );
  const chips = useMemo(() => buildChips(coreSections, pluginSections), [coreSections, pluginSections]);
  const available = useMemo(() => new Set<string>(chips.map((chip) => chip.id)), [chips]);
  const activeId = resolveSettingsSectionId(hostSectionOf(section, coreSections, pluginSections), available) ?? "appearance";
  const active = chips.find((chip) => chip.id === activeId) ?? null;

  const hasRemoteAccess = state === null || state.remoteAccess !== undefined;
  const hasCompanion = slots?.shell.companion != null;

  const owners = useCommodoreList();
  const destinations = useMemo(() => searchDestinations(locale, owners), [locale, owners]);
  const searchItems = useMemo(
    () => [...destinations, ...buildSettingsSearchItems({
      t,
      locale,
      available,
      coreSections,
      pluginSections,
      objectiveRecordKinds: registry.objectiveRecordKinds,
      hasRemoteAccess,
      hasCompanion,
    })],
    [destinations, t, locale, available, coreSections, pluginSections, registry.objectiveRecordKinds, hasRemoteAccess, hasCompanion],
  );

  // 검색칸 안에 서는 짧은 표기 — 조합을 지웠거나 길게 바꿨으면 낱말로 대신해 입력 자리를 지킨다.
  const findShortcut = shortcutCommandLabel("console.search-objectiveRecords");
  const findText = locale === "ko" ? "찾기" : "Find";
  const findLabel = `${findShortcut} ${findText}`.trim();
  const findHint = findShortcut !== "" && findShortcut.length <= "Ctrl+K".length ? findShortcut : findText;

  const trimmed = query.trim();
  const isSearching = trimmed !== "";
  const matchedItems = useMemo(
    () => (isSearching ? matchSettingsSearchItems(searchItems, trimmed) : []),
    [isSearching, searchItems, trimmed],
  );
  const clampedActiveIdx = matchedItems.length === 0 ? 0 : Math.min(searchActiveIdx, matchedItems.length - 1);

  const activeError = isDisplaySettingsSection(activeId) ? displaySettings.error : serverSettings.error;
  const activeTheme = displaySettings.state?.theme ?? "dark";
  const themeReady = displaySettings.state !== null;
  const themeSaving = displaySettings.savingFields.has("theme");

  // 섹션별 헤더 액션을 활성 섹션 ID와 묶어 보관한다 — 자식 useLayoutEffect가 부모보다 먼저 실행돼도
  // 새로 등록된 액션(예: 단축키 '모두 기본값으로')이 부모 effect에 지워지지 않고, 이전 섹션의 정리 호출도
  // 새 섹션의 액션을 덮어쓰지 못한다.
  const registerHeaderAction = useCallback(
    (node: ReactNode) => {
      setHeaderAction((previous) => {
        if (node === null) return previous?.sectionId === activeId ? null : previous;
        return { sectionId: activeId, node };
      });
    },
    [activeId],
  );
  const visibleHeaderAction = headerAction?.sectionId === activeId ? headerAction.node : null;

  const select = useCallback((next: SettingsSectionId) => {
    suppressSettingsHelpHover();
    setRevealRequest(null);
    setQuery("");
    setSearchActiveIdx(0);
    setSettingsModalSection(next);
  }, []);

  const jumpToItem = useCallback((item: SettingsSearchItem) => {
    suppressSettingsHelpHover();
    const destination = destinations.find((entry) => entry.id === item.id);
    if (destination) {
      closeSettingsModal();
      destination.open();
      return;
    }
    revealSeqRef.current += 1;
    setRevealRequest({
      seq: revealSeqRef.current,
      sectionId: item.sectionId,
      itemId: item.id,
      ...(item.revealKey ? { revealKey: item.revealKey } : {}),
      ...(item.fallbackId ? { fallbackId: item.fallbackId } : {}),
    });
    setQuery("");
    setSearchActiveIdx(0);
    if (item.sectionId !== activeId) {
      setSettingsModalSection(item.sectionId);
    }
  }, [activeId, destinations]);

  // 바깥 입구(복구 바로가기)가 항목을 말하며 열면 검색 점프와 같은 길로 그 항목을 펼쳐 강조한다.
  useEffect(() => {
    if (reveal === null) return;
    revealSeqRef.current += 1;
    setRevealRequest({ seq: revealSeqRef.current, sectionId: activeId, itemId: reveal.itemId });
    // activeId 가 바뀔 때마다 다시 부르지 않는다 — 같은 seq 는 한 번만 펼친다.
  }, [reveal?.seq]);

  const returnTarget = returnConversationId ?? engagedConversationId;
  const returnToWork = useMemo(() => (returnTarget !== null ? () => closeSettingsModal() : null), [returnTarget]);

  // 검색 점프 요청이 현재 활성 섹션에 도착하면 React.lazy/Suspense 마운트·접힘 전개 완료까지
  // MutationObserver로 기다린 뒤 대상 항목이 가시 영역에 안착하도록 스크롤·강조·포커스한다.
  useEffect(() => {
    if (!revealRequest || revealRequest.sectionId !== activeId) return;
    if (handledRevealSeqRef.current === revealRequest.seq) return;
    const scrollEl = scrollRef.current;
    if (!scrollEl) return;

    let cancelled = false;
    let raf1 = 0;
    let raf2 = 0;
    let observer: MutationObserver | null = null;
    let timeoutId: number | null = null;

    const cleanupPending = () => {
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
        timeoutId = null;
      }
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };

    const applyHighlightAndFocus = (target: HTMLElement) => {
      handledRevealSeqRef.current = revealRequest.seq;
      cleanupPending();
      // 접힘(<details>·자동 정리 패널 등)이 useSettingsRevealKey로 방금 열렸을 수 있으므로
      // 레이아웃이 완전히 정착한 뒤(이중 rAF) 최종 스크롤 좌표·강조 펄스·포커스를 적용한다.
      raf1 = requestAnimationFrame(() => {
        if (cancelled) return;
        raf2 = requestAnimationFrame(() => {
          if (cancelled || !target.isConnected) return;
          const scroller = target.closest<HTMLElement>(".archive-sheet-body") ?? scrollEl;
          const cRect = scroller.getBoundingClientRect();
          const tRect = target.getBoundingClientRect();
          if (cRect.height > 0) {
            const desiredTop = scroller.scrollTop + (tRect.top - cRect.top) - Math.max(24, (cRect.height - tRect.height) * 0.34);
            const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
            scroller.scrollTop = Math.max(0, Math.min(desiredTop, maxTop));
          }
          if (hitTimerRef.current !== null) {
            window.clearTimeout(hitTimerRef.current);
            hitTimerRef.current = null;
          }
          target.classList.remove("is-settings-search-hit");
          delete target.dataset.settingsSearchHit;
          void target.offsetWidth;
          target.classList.add("is-settings-search-hit");
          target.dataset.settingsSearchHit = "true";
          hitTimerRef.current = window.setTimeout(() => {
            target.classList.remove("is-settings-search-hit");
            delete target.dataset.settingsSearchHit;
            hitTimerRef.current = null;
          }, SEARCH_HIT_DURATION_MS);
          if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
          target.focus({ preventScroll: true });
        });
      });
    };

    const tryLocate = (allowFallback: boolean): boolean => {
      if (cancelled) return true;
      const target = resolveSettingsItemElement(scrollEl, revealRequest, { allowFallback });
      if (!target) return false;
      applyHighlightAndFocus(target);
      return true;
    };

    // 대기·관찰 구간에서는 정확 대상(`[data-settings-item]`)만 찾는다 — 원격 보조 탭 전환이나 lazy 마운트 전에
    // 섹션 폴백(`.remote-section` 등)이 먼저 걸리는 레이스를 차단하고, 대기 만료 후에만 폴백을 허용한다.
    if (!tryLocate(false)) {
      const waitMs = activeId === "archive"
        ? REVEAL_LAZY_TIMEOUT_MS
        : revealRequest.revealKey
          ? REVEAL_SWITCH_TIMEOUT_MS
          : REVEAL_FAST_FALLBACK_MS;
      if (typeof MutationObserver !== "undefined") {
        observer = new MutationObserver(() => {
          tryLocate(false);
        });
        observer.observe(scrollEl, { childList: true, subtree: true, attributes: true });
      }
      timeoutId = window.setTimeout(() => {
        if (!cancelled) {
          tryLocate(true);
          cleanupPending();
        }
      }, waitMs);
    }

    return () => {
      cancelled = true;
      cleanupPending();
    };
  }, [activeId, revealRequest]);

  const handleDismiss = useCallback((reason: PopupDismissReason) => {
    // LIFO: 열린 자식 팝업(? 도움말·메뉴·단축키 기록)은 usePopupDismiss 스택이 먼저 소비한다.
    // 그다음 섹션 내부 Esc(내부 검색·삭제 대기) → 전역 검색 비우기 → 모달 닫기 순으로 내려간다.
    if (reason === "escape" && sectionEscape.current?.()) {
      suppressSettingsHelpHover();
      return;
    }
    if (reason === "escape" && trimmed !== "") {
      suppressSettingsHelpHover();
      setQuery("");
      setSearchActiveIdx(0);
      return;
    }
    closeSettingsModal();
  }, [trimmed]);

  usePopupDismiss({
    open: true,
    layerId,
    surfaceRef: dialogRef,
    outsidePolicy: "topmost",
    onDismiss: handleDismiss,
  });

  usePopupFocus({
    open: true,
    layerId,
    containerRef: dialogRef,
    autoFocus: false,
    trapTab: true,
    restoreFocus: false,
  });

  const handleNavKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const buttons = [...(navRef.current?.querySelectorAll<HTMLButtonElement>("[role=tab]") ?? [])];
    if (buttons.length === 0) return;
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
    buttons[next]?.click();
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (!isSearching || event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" && matchedItems.length > 0) {
      event.preventDefault();
      setSearchActiveIdx((prev) => (prev + 1) % matchedItems.length);
      return;
    }
    if (event.key === "ArrowUp" && matchedItems.length > 0) {
      event.preventDefault();
      setSearchActiveIdx((prev) => (prev - 1 + matchedItems.length) % matchedItems.length);
      return;
    }
    if (event.key === "Enter" && matchedItems.length > 0) {
      event.preventDefault();
      jumpToItem(matchedItems[clampedActiveIdx] ?? matchedItems[0]!);
    }
  };

  return (
    <PopupPortal open layerId={layerId} mode="modal" blocking>
      <div className="settings-modal-scrim">
        <div
          ref={dialogRef}
          className="settings-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby={`${id}-title`}
        >
          <nav className="settings-modal-nav" aria-label={t("settings.pane.chipsAria")}>
            <div className="settings-modal-search">
              <SearchIcon />
              <input
                ref={searchInputRef}
                type="search"
                value={query}
                placeholder={t("settings.search.placeholder")}
                aria-label={t("settings.search.aria")}
                autoComplete="off"
                onChange={(event) => {
                  setQuery(event.target.value);
                  setSearchActiveIdx(0);
                }}
                onKeyDown={handleSearchKeyDown}
              />
              <button
                type="button"
                className="settings-modal-search-clear"
                aria-label={t("archive.searchClear")}
                hidden={query === ""}
                onClick={() => {
                  setQuery("");
                  setSearchActiveIdx(0);
                  searchInputRef.current?.focus();
                }}
              >
                ×
              </button>
              <button
                type="button"
                className="settings-modal-find"
                aria-label={findLabel}
                title={findLabel}
                onClick={() => {
                  closeSettingsModal();
                  openObjectiveSearch(query);
                }}
              >
                {findHint}
              </button>
            </div>
            <div
              ref={navRef}
              className="settings-modal-tabs"
              role="tablist"
              aria-orientation="vertical"
              aria-label={t("settings.pane.chipsAria")}
              hidden={isSearching}
              onKeyDown={handleNavKeyDown}
            >
              {chips.map((chip) => (
                <button
                  key={chip.id}
                  id={`${id}-tab-${chip.id}`}
                  type="button"
                  role="tab"
                  className="settings-modal-tab"
                  aria-selected={chip.id === activeId}
                  aria-controls={`${id}-panel`}
                  tabIndex={chip.id === activeId ? 0 : -1}
                  onClick={() => select(chip.id)}
                >
                  <span className="settings-modal-tab-glyph" aria-hidden="true">{sectionGlyph(chip)}</span>
                  <span className="settings-modal-tab-label">{chip.label}</span>
                </button>
              ))}
            </div>
            <div
              className="settings-modal-results"
              role="listbox"
              aria-label={t("settings.pane.resultsAria")}
              hidden={!isSearching}
            >
              {isSearching ? (
                matchedItems.length === 0 ? (
                  <p className="settings-modal-empty">{t("settings.search.empty")}</p>
                ) : (
                  <>
                    <div className="settings-modal-result-count">
                      {t("settings.search.resultsCount", { count: matchedItems.length })}
                    </div>
                    {matchedItems.map((item, index) => (
                      <button
                        key={item.id}
                        type="button"
                        role="option"
                        aria-selected={index === clampedActiveIdx}
                        className={`settings-modal-result${index === clampedActiveIdx ? " is-active" : ""}`}
                        onMouseEnter={() => setSearchActiveIdx(index)}
                        onClick={() => jumpToItem(item)}
                      >
                        <span className="settings-modal-result-glyph" aria-hidden="true">
                          {sectionGlyphById(item.sectionId)}
                        </span>
                        <span className="settings-modal-result-title">
                          {highlightQueryMatch(item.label, trimmed)}
                        </span>
                        <span className="settings-modal-result-path">{item.path}</span>
                      </button>
                    ))}
                  </>
                )
              ) : null}
            </div>
          </nav>
          <section className="settings-modal-main">
            <header className="settings-modal-header">
              <div className="settings-modal-head-left">
                <h2 id={`${id}-title`} className="settings-modal-title">
                  <span className="settings-modal-title-text">{active?.label ?? t("settings.title")}</span>
                  {active?.help ? <SettingsHelp title={active.label}>{active.help}</SettingsHelp> : null}
                </h2>
              </div>
              <div className="settings-modal-head-right">
                {visibleHeaderAction ? <div className="settings-modal-head-action">{visibleHeaderAction}</div> : null}
                <div className="settings-modal-head-utils">
                  <div className="settings-modal-theme-switch" role="group" aria-label={t("settings.theme.aria")}>
                    <button
                      type="button"
                      className="settings-modal-theme-btn"
                      aria-pressed={activeTheme === "dark"}
                      disabled={!themeReady || themeSaving}
                      onClick={() => selectConsoleTheme("dark", activeTheme)}
                    >
                      <MoonGlyph />
                      <span className="settings-modal-theme-label">{t("settings.theme.group.dark")}</span>
                    </button>
                    <button
                      type="button"
                      className="settings-modal-theme-btn"
                      aria-pressed={activeTheme === "light"}
                      disabled={!themeReady || themeSaving}
                      onClick={() => selectConsoleTheme("light", activeTheme)}
                    >
                      <SunGlyph />
                      <span className="settings-modal-theme-label">{t("settings.theme.group.light")}</span>
                    </button>
                  </div>
                  <button
                    type="button"
                    className="settings-modal-close"
                    aria-label={t("conversation.panel.close")}
                    title={t("conversation.panel.close")}
                    onClick={closeSettingsModal}
                  >
                    <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
                  </button>
                </div>
              </div>
            </header>
            {/* 섹션 전환은 재마운트다 — 한 플러그인 섹션의 렌더 실패가 다음 섹션으로 번지지 않고, 스크롤도 맨 위에서 선다.
                테마 전환은 activeId를 바꾸지 않으므로 현재 스크롤 위치가 그대로 유지된다. */}
            <div
              key={activeId}
              ref={scrollRef}
              id={`${id}-panel`}
              className="settings-modal-scroll"
              data-section={activeId}
              role="tabpanel"
              aria-labelledby={`${id}-tab-${activeId}`}
            >
              {activeError ? <p className="global-settings-error" role="alert">{activeError}</p> : null}
              <div className="settings-pane settings-modal-sections">
                <SettingsSectionEscape.Provider value={sectionEscape}>
                  <SettingsModalHeaderAction.Provider value={registerHeaderAction}>
                    <SettingsRevealContext.Provider value={revealRequest}>
                      <SettingsReturnToWork.Provider value={returnToWork}>
                        {renderSettingsSection(activeId, state, saving, pluginSections, t, displaySettings)}
                      </SettingsReturnToWork.Provider>
                    </SettingsRevealContext.Provider>
                  </SettingsModalHeaderAction.Provider>
                </SettingsSectionEscape.Provider>
              </div>
            </div>
          </section>
        </div>
      </div>
    </PopupPortal>
  );
}

/** 범주의 글리프 — 코어 섹션과 코어가 아는 플러그인 섹션은 자기 그림을, 그 밖의 플러그인 섹션은 조절기 그림을 쓴다. */
function sectionGlyph(chip: SettingsChip): ReactNode {
  return sectionGlyphById(chip.id);
}

function sectionGlyphById(sectionId: string): ReactNode {
  return GLYPHS[sectionId] ?? GLYPHS.fallback;
}

const stroke = { fill: "none", stroke: "currentColor", strokeWidth: 1.3, strokeLinecap: "round", strokeLinejoin: "round" } as const;

function MoonGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M12.4 9.7A5.1 5.1 0 0 1 6.3 3.6a5.2 5.2 0 1 0 6.1 6.1Z" {...stroke} />
    </svg>
  );
}

function SunGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="2.8" {...stroke} />
      <path d="M8 2.2v1.3M8 12.5v1.3M2.2 8h1.3M12.5 8h1.3M3.9 3.9l.9.9M11.2 11.2l.9.9M12.1 3.9l-.9.9M4.8 11.2l-.9.9" {...stroke} />
    </svg>
  );
}

const GLYPHS: Readonly<Record<string, ReactNode>> = {
  appearance: (
    <svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.6" {...stroke} /><path d="M8 2.4a5.6 5.6 0 0 1 0 11.2Z" fill="currentColor" /></svg>
  ),
  shortcuts: (
    <svg viewBox="0 0 16 16"><rect x="1.8" y="4" width="12.4" height="8" rx="1.8" {...stroke} /><path d="M4.4 6.6h.01M6.8 6.6h.01M9.2 6.6h.01M11.6 6.6h.01M5.6 9.4h4.8" {...stroke} /></svg>
  ),
  [pluginSettingsSectionId(null, "agent-cli")]: (
    <svg viewBox="0 0 16 16"><circle cx="3.6" cy="8" r="1.6" {...stroke} /><circle cx="12.4" cy="3.8" r="1.6" {...stroke} /><circle cx="12.4" cy="12.2" r="1.6" {...stroke} /><path d="M5.2 8h2.4l3.2-3.4M7.6 8l3.2 3.4" {...stroke} /></svg>
  ),
  connectivity: (
    <svg viewBox="0 0 16 16">
      <circle cx="8" cy="8" r="1.4" fill="currentColor" />
      <path d="M5.6 5.6a3.4 3.4 0 0 0 0 4.8M10.4 5.6a3.4 3.4 0 0 1 0 4.8M3.4 3.6a6.4 6.4 0 0 0 0 8.8M12.6 3.6a6.4 6.4 0 0 1 0 8.8" {...stroke} />
    </svg>
  ),
  advanced: (
    <svg viewBox="0 0 16 16"><path d="M5.6 3C4 3 4 4 4 5.2v.9c0 .9-.6 1.6-1.6 1.9.9.3 1.6 1 1.6 1.9v.9C4 12 4 13 5.6 13M10.4 3C12 3 12 4 12 5.2v.9c0 .9.6 1.6 1.6 1.9-.9.3-1.6 1-1.6 1.9v.9c0 1.2 0 2.2-1.6 2.2" {...stroke} /></svg>
  ),
  browser: (
    <svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.6" {...stroke} /><path d="M2.6 8h10.8M8 2.4c1.6 1.7 2.4 3.6 2.4 5.6s-.8 3.9-2.4 5.6c-1.6-1.7-2.4-3.6-2.4-5.6s.8-3.9 2.4-5.6" {...stroke} /></svg>
  ),
  "computer-use": (
    <svg viewBox="0 0 16 16"><rect x="1.6" y="2.5" width="12.8" height="8.6" rx="1.5" {...stroke} /><path d="M8 11.1v2.4m-3 0h6" {...stroke} /></svg>
  ),
  archive: <ArchiveGlyph />,
  experiments: (
    <svg viewBox="0 0 16 16"><path d="M6.2 2.2h3.6M6.8 2.2v4L3.2 12.4c-.5.8.1 1.6 1 1.6h7.6c.9 0 1.5-.8 1-1.6L9.2 6.2v-4M4.8 9.8h6.4" {...stroke} /></svg>
  ),
  fallback: (
    <svg viewBox="0 0 16 16"><path d="M2.4 4.8h6.4M11.6 4.8h2M2.4 11.2h2M7.2 11.2h6.4" {...stroke} /><circle cx="10.2" cy="4.8" r="1.4" {...stroke} /><circle cx="5.8" cy="11.2" r="1.4" {...stroke} /></svg>
  ),
};
