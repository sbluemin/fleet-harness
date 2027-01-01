import type { ConsoleLocale } from "@fleet-console/i18n";
import { usePopupDismiss, usePopupLayer } from "@fleet-console/ui/popup-layer";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { getWorldT, type TheWorldMessageKey } from "../i18n/index.js";
import { WorldIcon, type WorldIconName, type WorldIconTone } from "./world-icons.js";

export interface WorldControlsGuideProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly locale?: ConsoleLocale | undefined;
  readonly admiralEnabled?: boolean | undefined;
}

interface GuideEntry {
  readonly keys?: string | undefined;
  readonly keysKey?: TheWorldMessageKey | undefined;
  readonly isMenuLocation?: boolean | undefined;
  readonly admiralOnly?: boolean | undefined;
  readonly descKey: TheWorldMessageKey;
  readonly icon: WorldIconName;
  readonly tone: WorldIconTone;
}

const GUIDE_GROUPS: readonly {
  readonly id: string;
  readonly titleKey: TheWorldMessageKey;
  readonly items: readonly GuideEntry[];
}[] = [
  {
    id: "move",
    titleKey: "theWorld.guide.groupMove",
    items: [
      { keysKey: "theWorld.guide.moveKeys", descKey: "theWorld.guide.moveDesc", icon: "compass", tone: "cerulean" },
      { keysKey: "theWorld.guide.cameraOrbitKeys", descKey: "theWorld.guide.cameraOrbitDesc", icon: "stage", tone: "moss" },
      { keys: "Shift", descKey: "theWorld.guide.sprintDesc", icon: "approach", tone: "teal" },
      { keys: "Space", descKey: "theWorld.guide.jumpDesc", icon: "sparkle", tone: "amber" },
      { keys: "F", descKey: "theWorld.guide.overviewDesc", icon: "mapOverview", tone: "moss" },
      { keys: "F / Esc", descKey: "theWorld.controls.diveDesc", icon: "mapOverview", tone: "moss" },
      { keysKey: "theWorld.controls.flightAltKeys", descKey: "theWorld.controls.flightAltDesc", icon: "compass", tone: "teal" },
      { keysKey: "theWorld.controls.barrelRollKeys", descKey: "theWorld.controls.barrelRollDesc", icon: "spin", tone: "amber" },
      { keysKey: "theWorld.controls.skyDiveKeys", descKey: "theWorld.controls.skyDiveDesc", icon: "sparkle", tone: "cerulean" },
    ],
  },
  {
    id: "interact",
    titleKey: "theWorld.guide.groupInteract",
    items: [
      { keys: "E", descKey: "theWorld.guide.interactDesc", icon: "greet", tone: "amber" },
      { keysKey: "theWorld.controls.admiralCommandRoomKeys", descKey: "theWorld.controls.admiralCommandRoomDesc", icon: "sparkle", tone: "amber", admiralOnly: true },
      { keysKey: "theWorld.controls.radialKeys", descKey: "theWorld.controls.radialDesc", icon: "greet", tone: "amber" },
      { keysKey: "theWorld.controls.campfireKeys", descKey: "theWorld.controls.campfireDesc", icon: "fire", tone: "amber" },
      { keysKey: "theWorld.controls.companionKeys", descKey: "theWorld.controls.companionDesc", icon: "crew", tone: "teal" },
      { keys: "Tab", descKey: "theWorld.guide.urgentDesc", icon: "bell", tone: "amber" },
      { keys: "B", descKey: "theWorld.controls.emoteWheelDesc", icon: "cheer", tone: "rose" },
      { keys: "1 · 2 · 3", descKey: "theWorld.guide.emoteDesc", icon: "cheer", tone: "amber" },
      { keysKey: "theWorld.guide.quickMenuKeys", descKey: "theWorld.guide.quickMenuDesc", icon: "flag", tone: "moss" },
      { keysKey: "theWorld.controls.skyQuickKeys", descKey: "theWorld.controls.skyQuickDesc", icon: "mapOverview", tone: "amber" },
      { keysKey: "theWorld.controls.pondFishingKeys", descKey: "theWorld.controls.pondFishingDesc", icon: "sparkle", tone: "cerulean" },
      { keysKey: "theWorld.controls.roundtableKeys", isMenuLocation: true, descKey: "theWorld.controls.roundtableDesc", icon: "crew", tone: "indigo" },
    ],
  },
  {
    id: "view",
    titleKey: "theWorld.guide.groupView",
    items: [
      { keys: "M", descKey: "theWorld.controls.minimapDesc", icon: "compass", tone: "teal" },
      { keysKey: "theWorld.controls.drawerSwitchKeys", descKey: "theWorld.controls.drawerSwitchDesc", icon: "crew", tone: "amber" },
      { keys: "P", descKey: "theWorld.controls.photoStudioDesc", icon: "camera", tone: "cerulean" },
      { keys: "C", descKey: "theWorld.guide.cinemaDesc", icon: "cinema", tone: "teal" },
      { keysKey: "theWorld.controls.cinemaControlsKeys", descKey: "theWorld.controls.cinemaControlsDesc", icon: "cinema", tone: "amber" },
      { keysKey: "theWorld.controls.stampBookKeys", isMenuLocation: true, descKey: "theWorld.controls.stampBookDesc", icon: "trophy", tone: "amber" },
      { keys: "Enter", descKey: "theWorld.guide.chatDesc", icon: "chat", tone: "teal" },
      { keysKey: "theWorld.controls.slashCommandsKeys", descKey: "theWorld.controls.slashCommandsDesc", icon: "sparkle", tone: "amber" },
      { keysKey: "theWorld.controls.chatSearchKeys", descKey: "theWorld.controls.chatSearchDesc", icon: "inspect", tone: "cerulean" },
      { keys: "? / H", descKey: "theWorld.guide.guideDesc", icon: "question", tone: "amber" },
    ],
  },
];

/**
 * `?` / `H` 1장짜리 다크 크리스탈 조작 가이드 모달.
 *
 * 이동·질주·점프·상호작용·불멍·감정표현·하늘 조망·포토 모드·우클릭 퀵메뉴·채팅 단축키를
 * 실시간 검색 필터와 스크롤 힌트와 함께 키캡 카드로 한눈에 정리한다.
 */
export const WorldControlsGuide = memo(function WorldControlsGuide({
  open,
  onClose,
  locale,
  admiralEnabled = false,
}: WorldControlsGuideProps) {
  const t = getWorldT(locale);
  const [query, setQuery] = useState("");
  const [hasMoreBelow, setHasMoreBelow] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  const normalizedQuery = query.trim().toLowerCase();

  const visibleGroups = useMemo(
    () => (admiralEnabled
      ? GUIDE_GROUPS
      : GUIDE_GROUPS.map((group) => ({
          ...group,
          items: group.items.filter((item) => !item.admiralOnly),
        }))),
    [admiralEnabled],
  );

  const filteredGroups = useMemo(() => {
    if (!normalizedQuery) return visibleGroups;
    return visibleGroups
      .map((group) => {
        const groupTitleMatches = t(group.titleKey).toLowerCase().includes(normalizedQuery);
        if (groupTitleMatches) return group;
        const matchedItems = group.items.filter((item) => {
          const desc = t(item.descKey).toLowerCase();
          const keyLabel = (item.keysKey ? t(item.keysKey) : (item.keys ?? "")).toLowerCase();
          return desc.includes(normalizedQuery) || keyLabel.includes(normalizedQuery);
        });
        return matchedItems.length > 0 ? { ...group, items: matchedItems } : null;
      })
      .filter((group): group is (typeof GUIDE_GROUPS)[number] => group !== null);
  }, [normalizedQuery, t, visibleGroups]);

  const updateScrollHint = useCallback(() => {
    const el = bodyRef.current;
    if (!el) {
      setHasMoreBelow(false);
      return;
    }
    setHasMoreBelow(el.scrollHeight - el.clientHeight - el.scrollTop > 6);
  }, []);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setHasMoreBelow(false);
      return;
    }
    const id = window.requestAnimationFrame(updateScrollHint);
    return () => window.cancelAnimationFrame(id);
  }, [filteredGroups.length, open, updateScrollHint]);

  const backdropRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const popupLayer = usePopupLayer();

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const composing = event.isComposing || event.keyCode === 229 || event.key === "Process";
      if (
        event.defaultPrevented
        || composing
        || event.repeat
        || event.metaKey
        || event.ctrlKey
        || event.altKey
        || query.length > 0
      ) {
        return;
      }
      const isGuideToggleKey = event.key === "?"
        || (!event.shiftKey && (event.code === "KeyH" || (event.code === "" && event.key.toLowerCase() === "h")));
      if (!isGuideToggleKey) return;
      if (event.target instanceof HTMLElement) {
        const tag = event.target.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || event.target.isContentEditable) {
          return;
        }
      }
      const hasForeignModal = Array.from(document.querySelectorAll('[aria-modal="true"]:not([hidden])')).some(
        (el) => !panelRef.current?.contains(el),
      );
      if (hasForeignModal) return;
      const popupDoc = popupLayer?.getPopupDocument() ?? null;
      if (popupDoc && popupDoc !== document && popupDoc.querySelector('[aria-modal="true"]:not([hidden])') !== null) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose, open, popupLayer, query.length]);

  usePopupDismiss({
    open,
    surfaceRef: panelRef,
    outsidePolicy: "topmost",
    onDismiss: (reason, event) => {
      if (reason === "outside") {
        if (event?.target === backdropRef.current) onClose();
        return;
      }
      if (reason === "escape" && query.trim().length > 0) {
        setQuery("");
        return;
      }
      onClose();
    },
  });

  if (!open) return null;

  return (
    <div
      ref={backdropRef}
      className="the-world-panel-backdrop"
      role="presentation"
      onPointerDown={(e) => {
        e.stopPropagation();
      }}
    >
      <section
        ref={panelRef}
        className="the-world-panel the-world-guide-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t("theWorld.guide.aria")}
        onPointerDown={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
      >
        <div className="the-world-crest" aria-hidden="true" />

        <header className="the-world-panel-head">
          <div className="the-world-dialogue-speaker">
            <span className="the-world-qb-emblem" aria-hidden="true">
              <WorldIcon name="question" size={18} tone="amber" />
            </span>
            <div>
              <h2 className="the-world-dialogue-name">{t("theWorld.guide.title")}</h2>
              <p className="the-world-dialogue-role">{t("theWorld.guide.subtitle")}</p>
            </div>
          </div>

          <button
            type="button"
            className="the-world-chat-icon-btn"
            aria-label={t("theWorld.guide.closeAria")}
            onClick={onClose}
          >
            <WorldIcon name="close" size={15} />
          </button>
        </header>

        <div className="the-world-guide-search-row">
          <div className="the-world-guide-search">
            <WorldIcon name="inspect" size={13} tone="cerulean" />
            <input
              ref={searchInputRef}
              type="text"
              className="the-world-guide-search-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                const composing = e.nativeEvent.isComposing || e.keyCode === 229 || e.key === "Process";
                if (composing) return;
                if (e.key === "Escape") {
                  e.preventDefault();
                  if (query.trim().length > 0) {
                    setQuery("");
                  } else {
                    onClose();
                  }
                }
              }}
              placeholder={t("theWorld.guide.searchPlaceholder")}
              aria-label={t("theWorld.guide.searchAria")}
            />
            {query.length > 0 ? (
              <button
                type="button"
                className="the-world-fast-travel-search-clear"
                aria-label={t("theWorld.guide.searchClearAria")}
                onClick={() => {
                  setQuery("");
                  searchInputRef.current?.focus();
                }}
              >
                <WorldIcon name="close" size={11} />
              </button>
            ) : null}
          </div>
        </div>

        <div className={`the-world-guide-scroll-wrap${hasMoreBelow ? " is-scrollable-bottom" : ""}`}>
          <div
            ref={bodyRef}
            className="the-world-panel-body the-world-guide-body"
            onScroll={updateScrollHint}
          >
            {filteredGroups.length === 0 ? (
              <div className="the-world-qb-empty">
                <WorldIcon name="inspect" size={20} tone="cerulean" />
                <span>{t("theWorld.guide.searchEmpty", { query: query.trim() })}</span>
              </div>
            ) : (
              filteredGroups.map((group) => (
                <section key={group.id} className="the-world-guide-group">
                  <h3 className="the-world-qb-section-title">{t(group.titleKey)}</h3>
                  <div className="the-world-guide-grid">
                    {group.items.map((item) => {
                      const keyLabel = item.keysKey ? t(item.keysKey) : (item.keys ?? "");
                      return (
                        <div key={item.descKey} className="the-world-guide-row">
                          <span className="the-world-guide-row-icon" aria-hidden="true">
                            <WorldIcon name={item.icon} size={13} tone={item.tone} />
                          </span>
                          <span className="the-world-guide-desc">{t(item.descKey)}</span>
                          {item.isMenuLocation ? (
                            <span className="the-world-guide-menu-tag">{keyLabel}</span>
                          ) : (
                            <kbd className="the-world-guide-kbd">{keyLabel}</kbd>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))
            )}
          </div>
          {hasMoreBelow ? (
            <div className="the-world-scroll-hint-footer">
              <button
                type="button"
                className="the-world-fast-travel-fade"
                onClick={() => {
                  bodyRef.current?.scrollBy({ top: 180, behavior: "smooth" });
                }}
              >
                <span>{t("theWorld.fastTravel.moreBelow")} ▾</span>
              </button>
            </div>
          ) : null}
        </div>
      </section>
    </div>
  );
});
