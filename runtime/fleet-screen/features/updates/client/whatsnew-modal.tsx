import { getOwnerWindow, PopupPortal, usePopupDismiss, usePopupFocus, usePopupLayerId } from "@fleet-console/ui/popup-layer";
import { ChevronGlyph } from "@fleet-console/ui/react";
import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { Select } from "../../settings/client/select.js";

import { MobileIcon } from "../../../core/client/src/chrome/mobile/mobile-icons.js";
import { MobileSheet } from "../../../core/client/src/chrome/mobile/mobile-sheet.js";
import { openMobileChoice } from "../../../core/client/src/chrome/mobile/mobile-choice-store.js";
import { useViewMode } from "../../../core/client/src/integration/view-mode-store.js";
import { useMobileOverlayBack } from "../../settings/client/mobile-overlay-back.js";
import { useDeviceDisplaySettingsStore } from "../../settings/client/global-settings-store.js";
import { useT, type CoreMessageKey } from "../../../core/client/src/i18n/index.js";
import { deriveWhatsNewOverview, deriveWhatsNewTabs, filterWhatsNewSections, isWhatsNewTabAvailable, requestReleaseNotes, type WhatsNewTabId } from "./whatsnew.js";
import { closeWhatsNew, selectReleaseNote } from "../../../core/client/src/integration/store.js";
import type { ConsoleState, ReleaseNoteItem, ReleaseNoteSection } from "../../../core/client/src/integration/types.js";
import { resolveReleaseNotesLocale } from "./whatsnew-i18n.js";

interface WhatsNewModalProps {
  readonly state: ConsoleState;
}

type WhatsNewSectionStyle = CSSProperties & {
  readonly "--whatsnew-delay": string;
};

const RELEASE_NOTE_PAGE_SIZE = 10;

export function WhatsNewModal({ state }: WhatsNewModalProps) {
  const t = useT();
  const layerId = usePopupLayerId();
  const returnFocusRef = useRef<HTMLElement | null>(null);
  // 돌아갈 자리만 기억한다. 그 사이 닫힌 화면까지 붙잡아 두지 않는다.
  const outsideFocusHistoryRef = useRef<WeakRef<HTMLElement>[]>([]);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const cardRef = useRef<HTMLElement | null>(null);
  const tabRefs = useRef(new Map<WhatsNewTabId, HTMLButtonElement>());
  const [activeTab, setActiveTab] = useState<WhatsNewTabId>("overview");
  const displaySettings = useDeviceDisplaySettingsStore();
  const mobileLayout = useViewMode().effective === "mobile";
  // 본문은 마지막으로 적용된 릴리스 노트 언어를 따르고, 첫 fetch 전만 Console 언어에서 기본값을 얻는다.
  // 모달 chrome은 별도로 useT()를 사용하므로 Settings의 Auto/명시 언어를 계속 따른다.
  const locale = state.releaseNotesLocale ?? resolveReleaseNotesLocale(displaySettings.state?.language ?? "auto");
  const selectedKey = state.selectedReleaseNoteKey ?? releaseNoteKey(state.releaseNotes[0]?.version ?? "", 0);
  const selectedIndex = state.releaseNotes.findIndex((note, index) => releaseNoteKey(note.version, index) === selectedKey);
  const selected = state.releaseNotes[selectedIndex] ?? state.releaseNotes[0];
  const selectedValue = selected ? releaseNoteKey(selected.version, selectedIndex >= 0 ? selectedIndex : 0) : "";
  const tabs = selected ? deriveWhatsNewTabs(selected) : [];
  const contentLanguage = locale === "ko" && !selected?.localizationFallback ? "ko" : "en";

  useEffect(() => {
    setActiveTab("overview");
  }, [selectedValue]);

  useEffect(() => {
    if (selected && !isWhatsNewTabAvailable(selected, activeTab)) setActiveTab("overview");
  }, [activeTab, selected]);

  useEffect(() => {
    const rememberOutsideFocus = (event: FocusEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (!target || target.closest(".whatsnew-card")) return;
      const history = outsideFocusHistoryRef.current.filter((ref) => {
        const element = ref.deref();
        return element !== target && element?.isConnected === true;
      });
      outsideFocusHistoryRef.current = [...history.slice(-4), new WeakRef(target)];
    };
    document.addEventListener("focusin", rememberOutsideFocus, true);
    return () => document.removeEventListener("focusin", rememberOutsideFocus, true);
  }, []);

  // 다른 우선 오버레이가 떠 있거나 아직 theater bootstrap이 끝나지 않은 동안에는 양보한다. 그렇지 않으면
  // 뒤에 숨은 What's new의 window capture 리스너가 stopImmediatePropagation으로 visible 다이얼로그
  // (commissioning·quick search·timeline)의 Esc/Tab을 가로챈다. 억제가 풀리면 whatsNewOpen이 유지된 채
  // 아래 효과/렌더가 다시 살아나 그때 표시된다.
  const whatsNewSuppressed =
    !state.bootstrapped ||
    state.onboardingOpen ||
    state.objectiveRecordSearchOpen ||
    state.keyboardShortcutsOpen;
  const open = state.whatsNewOpen && !whatsNewSuppressed;
  const desktopOpen = open && !mobileLayout;
  useMobileOverlayBack(open && mobileLayout, closeWhatsNew);
  if (desktopOpen && returnFocusRef.current === null) {
    returnFocusRef.current = document.activeElement as HTMLElement | null;
  }

  usePopupDismiss({
    open: desktopOpen,
    layerId,
    surfaceRef: cardRef,
    outsidePolicy: "topmost",
    onDismiss: closeWhatsNew,
  });

  usePopupFocus({
    open: desktopOpen,
    layerId,
    containerRef: cardRef,
    initialFocusRef: closeButtonRef,
    trapTab: true,
    restoreFocus: false,
  });

  useEffect(() => {
    if (!desktopOpen) return;
    return () => {
      const target = returnFocusRef.current?.isConnected
        ? returnFocusRef.current
        : outsideFocusHistoryRef.current.map((ref) => ref.deref()).reverse().find((element) => element?.isConnected);
      returnFocusRef.current = null;
      if (target) {
        getOwnerWindow(target)?.focus?.();
        target.focus?.();
      }
    };
  }, [desktopOpen]);

  if (!open) return null;
  const handleRefresh = () => {
    void requestReleaseNotes({ force: true, locale });
  };
  const selectLanguage = (nextLocale: "en" | "ko") => {
    if (state.releaseNotesLoading) return;
    if (nextLocale === locale) {
      // 한국어 모드가 영어 fallback을 보여 주는 동안에는 같은 버튼으로 번역을 다시 시도할 수 있다.
      if (nextLocale === "ko" && selected?.localizationFallback) {
        void requestReleaseNotes({ force: true, locale: nextLocale });
      }
      return;
    }
    void requestReleaseNotes({ locale: nextLocale });
  };
  // 셀렉터는 한 페이지에 최근 RELEASE_NOTE_PAGE_SIZE개만 노출한다. 현재 페이지는 선택된 버전에서 파생하므로
  // 별도 상태가 필요 없고, 선택이 항상 현재 페이지에 포함된다. 페이지 이동은 그 페이지의 가장 최신 버전을 선택한다.
  const pageCount = Math.max(1, Math.ceil(state.releaseNotes.length / RELEASE_NOTE_PAGE_SIZE));
  const currentPage = Math.min(pageCount - 1, Math.floor((selectedIndex >= 0 ? selectedIndex : 0) / RELEASE_NOTE_PAGE_SIZE));
  const pageStart = currentPage * RELEASE_NOTE_PAGE_SIZE;
  const pageNotes = state.releaseNotes.slice(pageStart, pageStart + RELEASE_NOTE_PAGE_SIZE);
  const goToReleasePage = (delta: number) => {
    const targetPage = currentPage + delta;
    if (targetPage < 0 || targetPage >= pageCount) return;
    const targetIndex = targetPage * RELEASE_NOTE_PAGE_SIZE;
    const target = state.releaseNotes[targetIndex];
    if (target) selectReleaseNote(releaseNoteKey(target.version, targetIndex));
  };
  const versionLabelOf = (version: string) => version === "Unreleased"
    ? t("chrome.whatsnew.versionUnreleased")
    : t("chrome.whatsnew.versionTagged", { version });
  const versionOption = (note: ConsoleState["releaseNotes"][number], index: number) => ({
    value: releaseNoteKey(note.version, index),
    label: `${versionLabelOf(note.version)}${note.date ? ` · ${note.date}` : ""}`,
  });
  const selectTabAndFocus = (tabId: WhatsNewTabId) => {
    setActiveTab(tabId);
    requestAnimationFrame(() => tabRefs.current.get(tabId)?.focus());
  };

  const languagePicker = (
    <div className="whatsnew-language-picker" role="group" aria-label={t("chrome.whatsnew.displayLanguage")}>
      {(["en", "ko"] as const).map((nextLocale) => (
        <button
          key={nextLocale}
          type="button"
          className={locale === nextLocale ? "is-active" : ""}
          aria-pressed={locale === nextLocale}
          disabled={state.releaseNotesLoading}
          onClick={() => selectLanguage(nextLocale)}
        >
          {nextLocale === "en" ? t("chrome.whatsnew.langEn") : t("chrome.whatsnew.langKo")}
        </button>
      ))}
    </div>
  );
  const tabList = selected ? (
    <div
      className="whatsnew-tabs"
      role="tablist"
      aria-label={t("chrome.whatsnew.releaseCategories")}
      onKeyDown={(event) => {
        if (handleTabNavigation(event.nativeEvent, event.currentTarget, setActiveTab)) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      {tabs.map((tab) => (
        <button
          key={tab.id}
          ref={(element) => {
            if (element) tabRefs.current.set(tab.id, element);
            else tabRefs.current.delete(tab.id);
          }}
          id={`whatsnew-tab-${tab.id}`}
          type="button"
          role="tab"
          className="whatsnew-tab"
          data-tab-id={tab.id}
          aria-selected={activeTab === tab.id}
          aria-controls="whatsnew-tab-panel"
          tabIndex={activeTab === tab.id ? 0 : -1}
          onClick={() => setActiveTab(tab.id)}
        >
          {tab.label}
        </button>
      ))}
    </div>
  ) : null;
  const notes = selected ? (
    <>
      {state.releaseNotesStale ? <p className="whatsnew-stale">{t("chrome.whatsnew.stale")}</p> : null}
      {locale === "ko" && selected.localizationFallback ? <p className="whatsnew-fallback">{t("chrome.whatsnew.englishFallback")}</p> : null}
      {state.releaseNotesError ? <p className="whatsnew-error" role="alert">{t("chrome.whatsnew.refreshError")}</p> : null}
      <div id="whatsnew-tab-panel" role="tabpanel" aria-labelledby={`whatsnew-tab-${activeTab}`}>
        {activeTab === "overview" ? mobileLayout ? (
          <div className="mobile-group is-flush" aria-label={t("chrome.whatsnew.overviewAria")}>
            {deriveWhatsNewOverview(selected).map((item) => (
              <button key={item.id} type="button" className="mobile-group-row is-two" onClick={() => selectTabAndFocus(item.id)}>
                <span className="mobile-group-row-icon" aria-hidden="true"><MobileIcon name="spark" /></span>
                <span className="mobile-group-row-copy">{item.label}<small lang={contentLanguage}>{item.summary}</small></span>
                <MobileIcon name="right" size={16} className="mobile-settings-chevron" />
              </button>
            ))}
          </div>
        ) : (
          <div className="whatsnew-overview" aria-label={t("chrome.whatsnew.overviewAria")}>
            {deriveWhatsNewOverview(selected).map((item) => (
              <button key={item.id} type="button" className="whatsnew-overview-card" onClick={() => selectTabAndFocus(item.id)}>
                <span className="whatsnew-overview-label">{item.label}</span>
                <span className="whatsnew-overview-count">{t(item.count === 1 ? "chrome.whatsnew.updateCount_one" : "chrome.whatsnew.updateCount_other", { count: item.count })}</span>
                <ChevronGlyph direction="right" />
                <span className="whatsnew-overview-summary" lang={contentLanguage}>{item.summary}</span>
              </button>
            ))}
          </div>
        ) : filterWhatsNewSections(selected, activeTab).map((section, index) => (
          <ReleaseNoteSectionView key={section.heading} section={section} index={index} contentLanguage={contentLanguage} />
        ))}
      </div>
    </>
  ) : (
    <>
      {state.releaseNotesError ? <p className="whatsnew-error" role="alert">{t("chrome.whatsnew.refreshError")}</p> : null}
      {state.releaseNotesLoading || !state.releaseNotesError ? <p className="whatsnew-stale" role="status">{t("chrome.whatsnew.refreshing")}</p> : null}
    </>
  );

  // 폰은 아래에서 올라오는 시트다. 큰 버전 제목이 곧 버전 고르기이고(모든 버전이 한 목록), 언어와 새로고침이 같은 줄 오른쪽에 선다. 닫기는 시트 머리 하나다.
  if (mobileLayout) {
    return (
      <MobileSheet title={t("mobile.whatsnew.title")} onClose={closeWhatsNew} className="whatsnew-sheet">
        <div className="whatsnew-sheet-head">
          {selected ? (
            <button
              type="button"
              className="whatsnew-sheet-version"
              aria-haspopup="listbox"
              aria-label={`${t("chrome.whatsnew.releaseVersion")}: ${versionLabelOf(selected.version)}`}
              onClick={(event) => openMobileChoice({
                title: t("chrome.whatsnew.releaseVersion"),
                value: selectedValue,
                options: state.releaseNotes.map(versionOption),
                onSelect: selectReleaseNote,
                anchor: event.currentTarget.getBoundingClientRect(),
              })}
            >
              <span className="mobile-whatsnew-version">{selected.version === "Unreleased" ? t("chrome.whatsnew.versionUnreleased") : selected.version}</span>
              <ChevronGlyph direction="down" />
            </button>
          ) : null}
          {languagePicker}
          <button
            type="button"
            className="whatsnew-sheet-refresh"
            onClick={handleRefresh}
            disabled={state.releaseNotesLoading}
            aria-label={state.releaseNotesLoading ? t("chrome.whatsnew.refreshing") : t("common.refresh")}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3L19.5 9M19.5 4.5V9H15" />
            </svg>
          </button>
        </div>
        {tabList}
        <div className="whatsnew-sheet-notes" key={`${selectedValue}:${activeTab}`}>{notes}</div>
      </MobileSheet>
    );
  }

  return (
    <PopupPortal open layerId={layerId} mode="modal" blocking>
      <div className="whatsnew-overlay" role="dialog" aria-modal="true" aria-labelledby="whatsnew-title">
        <div className="whatsnew-scrim" role="presentation" aria-hidden="true" />
        <section className="whatsnew-card" ref={cardRef}>
        <header className="whatsnew-header">
          <div className="whatsnew-heading-row">
            <h2 id="whatsnew-title">{t("chrome.whatsnew.title")}</h2>
            <button ref={closeButtonRef} type="button" className="whatsnew-close" onClick={closeWhatsNew} aria-label={t("chrome.whatsnew.closeAria")}>
              ×
            </button>
          </div>
          <div className="whatsnew-version-selector">
            {selected ? (
              <Select
                label={t("chrome.whatsnew.releaseVersion")}
                className="whatsnew-version-select"
                value={selectedValue}
                onChange={selectReleaseNote}
                options={pageNotes.map((note, localIndex) => versionOption(note, pageStart + localIndex))}
              />
            ) : null}
            {selected && pageCount > 1 ? (
              <div className="whatsnew-pagination">
                <button type="button" className="whatsnew-page-button" onClick={() => goToReleasePage(-1)} disabled={currentPage === 0} aria-label={t("chrome.whatsnew.newerVersions")}>
                  <ChevronGlyph direction="left" />
                </button>
                <span className="whatsnew-page-status">{currentPage + 1} / {pageCount}</span>
                <button type="button" className="whatsnew-page-button" onClick={() => goToReleasePage(1)} disabled={currentPage >= pageCount - 1} aria-label={t("chrome.whatsnew.olderVersions")}>
                  <ChevronGlyph direction="right" />
                </button>
              </div>
            ) : null}
            {languagePicker}
            <button type="button" className="whatsnew-refresh" onClick={handleRefresh} disabled={state.releaseNotesLoading}>
              {state.releaseNotesLoading ? t("chrome.whatsnew.refreshing") : t("common.refresh")}
            </button>
          </div>
          {tabList}
        </header>
        <div className="whatsnew-body" key={`${selectedValue}:${activeTab}`}>
          {notes}
        </div>
        <footer className="whatsnew-footer">
          <button type="button" className="whatsnew-done" onClick={closeWhatsNew}>
            {t("common.close")}
          </button>
        </footer>
        </section>
      </div>
    </PopupPortal>
  );
}

// 섹션 이름은 CHANGELOG.md의 프로토콜 enum이라 영어로 고정된다. 화면에 보이는 라벨만 로케일화한다.
const SECTION_LABEL_KEYS = {
  "Added": "whatsnew.section.added",
  "Changed": "whatsnew.section.changed",
  "Fixed": "whatsnew.section.fixed",
  "Removed": "whatsnew.section.removed",
  "Breaking Changes": "whatsnew.section.breakingChanges",
} as const satisfies Record<ReleaseNoteSection["heading"], CoreMessageKey>;

function ReleaseNoteSectionView({
  section,
  index,
  contentLanguage,
}: {
  readonly section: ReleaseNoteSection;
  readonly index: number;
  readonly contentLanguage: "en" | "ko";
}) {
  const t = useT();
  const style: WhatsNewSectionStyle = { "--whatsnew-delay": `${index * 55}ms` };
  return (
    <section className="whatsnew-section" style={style}>
      <h3>{t(SECTION_LABEL_KEYS[section.heading])}</h3>
      <ul>
        {section.items.map((item, itemIndex) => (
          <li key={`${item.text}:${itemIndex}`}>
            <ReleaseNoteItemView item={item} contentLanguage={contentLanguage} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function ReleaseNoteItemView({ item, contentLanguage }: { readonly item: ReleaseNoteItem; readonly contentLanguage: "en" | "ko" }) {
  return (
    <>
      {item.packageTags.length > 0 ? <span className="whatsnew-package">{item.packageTags.join(" · ")} </span> : null}
      <span lang={contentLanguage}>{item.text}</span>
    </>
  );
}

function releaseNoteKey(version: string, index: number): string {
  return `${version}:${index}`;
}

function handleTabNavigation(
  event: KeyboardEvent,
  container: HTMLElement | null,
  setActiveTab: (tab: WhatsNewTabId) => void,
): boolean {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight" && event.key !== "Home" && event.key !== "End") return false;
  const target = event.target instanceof HTMLElement ? event.target.closest<HTMLButtonElement>(".whatsnew-tab[role='tab']") : null;
  if (!target || !container) return false;
  const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>(".whatsnew-tab[role='tab']"));
  const currentIndex = tabs.indexOf(target);
  if (currentIndex < 0 || tabs.length === 0) return false;
  const nextIndex = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (currentIndex + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
  const next = tabs[nextIndex]!;
  const tabId = next.dataset.tabId as WhatsNewTabId | undefined;
  if (!tabId) return false;
  setActiveTab(tabId);
  next.focus();
  return true;
}
