import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { FeatureErrorBoundary, ChevronGlyph } from "@fleet-console/ui/react";
import { resolveLocalizedText } from "@fleet-console/i18n/translate";
import type { ConsoleTheme } from "@fleet-console/protocol/features/settings/shared/theme";

import { MODELS_SETTINGS_SECTION_ID } from "../../../../../features/models/client/models-page-nav.js";
import { collectPluginSettingsSections } from "../../../../../features/settings/client/sections.js";
import { CommandBoardGlyph, MobileCommandBoard } from "../../../../../features/workspace/client/command-board/command-board.js";
import { useCommandBoardCounts } from "../../../../../features/workspace/client/command-board/command-board-data.js";
import { openCommanderOnPhone } from "../../../../../features/commodore/client/board.js";

import { useConsoleState } from "../../hooks/use-store.js";
import { useT } from "../../i18n/index.js";
import { useExpandedSurfaceDescriptors, useFeatureRegistry } from "../../integration/feature-registry.js";
import { useObjectiveArchive } from "../../integration/objective-archive.js";
import { standOn } from "../../integration/fleet-machines.js";
import { focusObjective, getState, subscribe } from "../../integration/store.js";
import { useHostCapabilities } from "../../integration/use-host-capabilities.js";
import { getViewedCommodoreId, getViewedTheaterId, useViewedCommodoreId } from "../../integration/viewed-theater.js";
import { useOptionalActiveServerStore } from "../../runtime/screen-context.js";
import { SurfacePane } from "../expanded-surface/layer.js";
import { closeExpandedSurface, useExpandedSurfaces } from "../expanded-surface/store.js";
import { useRailEntries } from "../pane/pane-registry.js";
import { RailSurface } from "../pane/rail-surface.js";
import { closePane, useFocusedPaneId, useRailPanes } from "../pane/pane-store.js";
import { closeRailPanel, useRailActivePanelId } from "../rail/rail-store.js";
import { MobileArchiveScreen } from "./mobile-archive-screen.js";
import { useMobileAttentionRows } from "./mobile-attention.js";
import { MobileAttentionScreen } from "./mobile-attention-screen.js";
import { pushBackLayer } from "./mobile-back.js";
import { useClaimMobileBar } from "./mobile-bar-context.js";
import {
  featuredDestinationBinding,
  isChipDestination,
  mobileHomeCommodoreId,
  mobilePluginRows,
  renderEntryIcon,
  useMobileDestinationBindings,
  useMobileDestinationTrailing,
} from "./mobile-destinations.js";
import { MobileFoldWidth, MobileSplitRailHead } from "./mobile-fold-list.js";
import { MobileIcon } from "./mobile-icons.js";
import { openedByKeyboard } from "./mobile-input-modality.js";
import { MobilePluginScreen } from "./mobile-plugin-screen.js";
import { MobileSearchScreen } from "./mobile-search-screen.js";
import { MobileEmbeddedSettingsSection, openMobileSettings } from "./mobile-settings-page.js";
import {
  openMobilePluginDestination,
  setMobileDestination,
  setMobileMoreSelection,
  setMobileReturnDestination,
  setMobileTool,
  useMobileMoreSelection,
  useMobileTool,
} from "./mobile-store.js";
import "../../styles/rail.css";
import "./mobile-overlay-motion.css";
import "./mobile-tools-search.css";

type ToolCardTone = "amber" | "awaiting" | "cerulean" | "teal" | "plum" | "indigo" | "neutral";

interface MoreToolCard {
  readonly key: string;
  readonly icon: ReactNode;
  readonly tone: ToolCardTone;
  readonly title: string;
  readonly sub: string | null;
  readonly badge?: { readonly text: string; readonly tone?: "awaiting" | "danger" };
  readonly desktopOnly: boolean;
  readonly disabled: boolean;
  readonly run: () => void;
}

const ignoreMinimum = () => undefined;
const ignoreDivider = () => undefined;

function useMoreToolCards(language: "ko" | "en", includeSearch: boolean): {
  readonly cards: readonly MoreToolCard[];
  readonly attentionCount: number;
} {
  const t = useT();
  const capabilities = useHostCapabilities();
  const theaterId = useSyncExternalStore(subscribe, () => getViewedTheaterId());
  const registry = useFeatureRegistry();
  const attentionRows = useMobileAttentionRows();
  const archiveTotal = useObjectiveArchive().total;
  const boardCounts = useCommandBoardCounts(true);
  const allSettingsSections = collectPluginSettingsSections(registry.providers, language, t, "mobile");
  const settingsRows = allSettingsSections.filter((section) => section.mobile?.pluginRow !== undefined);
  const modelsSection = allSettingsSections.find((section) => section.id === MODELS_SETTINGS_SECTION_ID && section.mobile?.pluginRow === undefined);
  const bindings = useRailEntries();
  const homeCommodoreId = mobileHomeCommodoreId();
  const shownDestinations = useMobileDestinationBindings(bindings, homeCommodoreId);
  const trailingMap = useMobileDestinationTrailing(bindings, homeCommodoreId);
  const featured = featuredDestinationBinding(shownDestinations);

  const cards: MoreToolCard[] = [
    {
      key: "core:attention",
      icon: <MobileIcon name="spark" size={22} />,
      tone: attentionRows.length > 0 ? "awaiting" : "amber",
      title: t("mobile.home.attention"),
      sub: null,
      ...(attentionRows.length > 0 ? { badge: { text: String(attentionRows.length), tone: "awaiting" as const } } : {}),
      desktopOnly: false,
      disabled: false,
      run: () => {
        setMobileReturnDestination({ kind: "plugins" });
        setMobileDestination({ kind: "attention" });
      },
    },
    {
      key: "core:archive",
      icon: <MobileIcon name="archive" size={22} />,
      tone: "cerulean",
      title: t("mobile.home.archive"),
      sub: null,
      ...(archiveTotal > 0 ? { badge: { text: String(archiveTotal) } } : {}),
      desktopOnly: false,
      disabled: false,
      run: () => {
        setMobileReturnDestination({ kind: "plugins" });
        setMobileDestination({ kind: "archive" });
      },
    },
    {
      key: "core:command-board",
      icon: <CommandBoardGlyph size={22} />,
      tone: "indigo",
      title: t("commandBoard.title"),
      sub: null,
      ...(boardCounts.review > 0 ? { badge: { text: String(boardCounts.review), tone: "awaiting" as const } } : {}),
      desktopOnly: false,
      disabled: false,
      run: () => {
        setMobileReturnDestination(null);
        setMobileDestination({ kind: "command-board" });
      },
    },
  ];

  for (const section of settingsRows) {
    cards.push({
      key: `settings:${section.id}`,
      icon: section.mobile?.pluginRow?.icon ?? <MobileIcon name="chart" size={22} />,
      tone: "teal",
      title: section.sectionTitle,
      sub: section.mobile?.pluginRow?.subtitle ? resolveLocalizedText(section.mobile.pluginRow.subtitle, language) : null,
      desktopOnly: false,
      disabled: false,
      run: () => openMobileSettings(section.id),
    });
  }

  if (modelsSection) {
    cards.push({
      key: `settings:${modelsSection.id}`,
      icon: <MobileIcon name="gate" size={22} />,
      tone: "plum",
      title: modelsSection.sectionTitle,
      sub: null,
      desktopOnly: false,
      disabled: false,
      run: () => openMobileSettings(modelsSection.id),
    });
  }

  for (const destBinding of shownDestinations) {
    if (destBinding === featured || !isChipDestination(destBinding)) continue;
    const trail = trailingMap.get(destBinding.entry.id);
    const count = attentionRows.filter((row) => row.kind === "plugin" && row.entryId === destBinding.entry.id).length;
    cards.push({
      key: `dest:${destBinding.entry.id}`,
      icon: renderEntryIcon(destBinding.entry.mobile?.icon ?? destBinding.entry.icon),
      tone: "indigo",
      title: resolveLocalizedText(destBinding.entry.mobile?.destination?.label ?? destBinding.entry.title, language),
      sub: destBinding.entry.mobile?.description ? resolveLocalizedText(destBinding.entry.mobile.description, language) : null,
      ...(trail
        ? { badge: { text: trail.text, ...(trail.tone === "danger" ? { tone: "danger" as const } : {}) } }
        : count > 0
          ? { badge: { text: String(count), tone: "awaiting" as const } }
          : {}),
      desktopOnly: false,
      disabled: false,
      run: () => openMobilePluginDestination(destBinding.entry.id, getViewedTheaterId(), getViewedCommodoreId()),
    });
  }

  const pluginCards = mobilePluginRows(bindings).map((row): MoreToolCard => {
    const icon = row.entry.mobile?.icon ?? row.entry.icon;
    const desktopOnly = row.entry.mobile?.available === false;
    return {
      key: `rail:${row.entry.id}`,
      icon: renderEntryIcon(icon),
      tone: "neutral",
      title: resolveLocalizedText(row.entry.title, language),
      sub: row.entry.mobile?.description ? resolveLocalizedText(row.entry.mobile.description, language) : null,
      desktopOnly,
      disabled: desktopOnly || (theaterId === null && row.entry.scope !== "fleet"),
      run: () => {
        if (row.entry.surfaceId) capabilities.surfaces.open({ surfaceId: row.entry.surfaceId });
        else capabilities.rail.open(row.entry.id);
      },
    };
  });

  if (includeSearch) {
    cards.push({
      key: "core:search",
      icon: <MobileIcon name="search" size={20} />,
      tone: "neutral",
      title: t("mobile.home.search"),
      sub: null,
      desktopOnly: false,
      disabled: false,
      run: () => {
        setMobileReturnDestination({ kind: "plugins" });
        setMobileDestination({ kind: "search" });
      },
    });
  }

  const orderedCards = [...cards, ...pluginCards].sort((left, right) => Number(left.desktopOnly) - Number(right.desktopOnly));
  return { cards: orderedCards, attentionCount: attentionRows.length };
}

function resolveDefaultMoreSelection(cards: readonly MoreToolCard[], attentionCount: number): string | null {
  if (attentionCount > 0 && cards.some((card) => card.key === "core:attention" && !card.disabled)) {
    return "core:attention";
  }
  if (cards.some((card) => card.key === "core:command-board" && !card.disabled)) {
    return "core:command-board";
  }
  return cards.find((card) => !card.disabled)?.key ?? null;
}

function resolveEffectiveMoreSelection(
  selection: string | null,
  cards: readonly MoreToolCard[],
  attentionCount: number,
): string | null {
  if (selection === "core:search:archive") return selection;
  if (selection !== null && cards.some((card) => card.key === selection && !card.disabled)) return selection;
  return resolveDefaultMoreSelection(cards, attentionCount);
}

/**
 * 2분할 더보기 좌측 레일 — 상단 콘솔 선택 + 우측 설정(gear) 단추 + 실제 기능 메뉴 리스트.
 */
export function MobileMoreSplitRail({ language }: { readonly language: "ko" | "en" }) {
  const t = useT();
  const selection = useMobileMoreSelection();
  const { cards, attentionCount } = useMoreToolCards(language, true);
  const activeKey = resolveEffectiveMoreSelection(selection, cards, attentionCount);
  const highlightedKey = activeKey === "core:search:archive" ? "core:archive" : activeKey;

  return (
    <aside className="mobile-fold-list" aria-label={t("mobile.list.more")}>
      <MobileSplitRailHead
        actions={
          <button
            type="button"
            data-press="r1"
            className="mobile-fold-list-icon-btn"
            aria-label={t("mobile.home.settingsAria")}
            onClick={() => openMobileSettings()}
          >
            <MobileIcon name="gear" size={19} />
          </button>
        }
      />
      <div className="mobile-fold-list-body">
        <div className="mobile-more-rail-list" role="navigation" aria-label={t("mobile.list.more")}>
          {cards.map((card) => {
            const selected = highlightedKey === card.key;
            const subText = [card.sub, card.desktopOnly ? t("mobile.plugins.desktopOnly") : null].filter(Boolean).join(" — ");
            return (
              <button
                key={card.key}
                type="button"
                data-press="r1"
                className={`mobile-more-rail-row${card.desktopOnly ? " is-dim" : ""}`}
                aria-current={selected ? "true" : undefined}
                aria-disabled={card.desktopOnly || undefined}
                disabled={card.disabled}
                onClick={() => {
                  setMobileTool(null);
                  setMobileMoreSelection(card.key);
                }}
              >
                <span className="mobile-more-rail-row-icon" data-tone={card.tone} aria-hidden="true">{card.icon}</span>
                <span className="mobile-more-rail-row-copy">
                  <span className="mobile-more-rail-row-title">{card.title}</span>
                  {subText ? <span className="mobile-more-rail-row-sub">{subText}</span> : null}
                </span>
                {card.badge ? (
                  <span className={`mobile-more-rail-row-badge${card.badge.tone ? ` is-${card.badge.tone}` : ""}`}>
                    {card.badge.text}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>
    </aside>
  );
}

/**
 * 「더보기」 화면(첨부 6) — 단일열에서는 실제 존재하는 Fleet 도구와 목적지를 두 열 카드 + 하단 검색 알약으로 세우고,
 * 2분할에서는 좌측 기능 메뉴에서 고른 실제 기능 화면을 우측 68% 패널에 바로 렌더링한다.
 */
export function MobileTools({
  theme,
  language,
  active = true,
}: {
  readonly theme: ConsoleTheme;
  readonly language: "ko" | "en";
  readonly active?: boolean;
}) {
  const isSplit = useContext(MobileFoldWidth) !== null;
  if (isSplit) {
    return <MobileToolsSplitPane theme={theme} language={language} active={active} />;
  }
  return <MobileToolsSinglePane theme={theme} language={language} />;
}

function MobileToolsSplitPane({
  theme,
  language,
  active,
}: {
  readonly theme: ConsoleTheme;
  readonly language: "ko" | "en";
  readonly active: boolean;
}) {
  const t = useT();
  const consoleState = useConsoleState();
  const activeServerKey = useOptionalActiveServerStore()?.id ?? "__standalone__";
  const selection = useMobileMoreSelection();
  const { cards, attentionCount } = useMoreToolCards(language, true);
  const effectiveKey = resolveEffectiveMoreSelection(selection, cards, attentionCount);
  const selectedCard = useMemo(
    () => cards.find((card) => card.key === effectiveKey) ?? null,
    [cards, effectiveKey],
  );

  // 처음 진입하거나 선택 항목이 사라졌을 때 첫 사용 가능 기능을 자동 선택해 우측이 비지 않게 한다.
  useEffect(() => {
    if (effectiveKey !== null && selection !== effectiveKey) {
      setMobileMoreSelection(effectiveKey);
    }
  }, [effectiveKey, selection]);

  if (effectiveKey === null) {
    return (
      <section className="mobile-tools-split-empty" aria-label={t("mobile.list.more")}>
        <p>{t("mobile.split.selectTool")}</p>
      </section>
    );
  }

  if (effectiveKey === "core:attention") {
    return <MobileAttentionScreen key={`${activeServerKey}:attention`} embedded />;
  }

  if (effectiveKey === "core:archive") {
    return (
      <MobileArchiveScreen
        key={`${activeServerKey}:archive`}
        state={consoleState}
        embedded
        onOpenSearch={() => setMobileMoreSelection("core:search:archive")}
      />
    );
  }

  if (effectiveKey === "core:search:archive") {
    return (
      <MobileSearchScreen
        key={`${activeServerKey}:search:archive`}
        state={consoleState}
        scope="archive"
        embedded
        active={active}
        onBack={() => setMobileMoreSelection("core:archive")}
      />
    );
  }

  if (effectiveKey === "core:command-board") {
    return <EmbeddedCommandBoard key={`${activeServerKey}:command-board`} />;
  }

  if (effectiveKey === "core:search") {
    return (
      <MobileSearchScreen
        key={`${activeServerKey}:search`}
        state={consoleState}
        embedded
        onBack={() => setMobileMoreSelection(resolveDefaultMoreSelection(cards, attentionCount))}
      />
    );
  }

  if (effectiveKey.startsWith("settings:")) {
    const sectionId = effectiveKey.slice("settings:".length);
    return (
      <MobileEmbeddedSettingsSection
        key={`${activeServerKey}:settings:${sectionId}`}
        sectionId={sectionId}
        title={selectedCard?.title ?? t("mobile.home.settings")}
      />
    );
  }

  if (effectiveKey.startsWith("dest:")) {
    const entryId = effectiveKey.slice("dest:".length);
    return (
      <MobilePluginScreen
        key={`${activeServerKey}:dest:${entryId}`}
        entryId={entryId}
        theme={theme}
        language={language}
        active={active}
        passive
        embedded
      />
    );
  }

  if (effectiveKey.startsWith("rail:")) {
    const entryId = effectiveKey.slice("rail:".length);
    return (
      <EmbeddedRailTool
        key={`${activeServerKey}:rail:${entryId}`}
        entryId={entryId}
        title={selectedCard?.title ?? t("mobile.list.more")}
        theme={theme}
        language={language}
        active={active}
      />
    );
  }

  return (
    <section className="mobile-tools-split-empty" aria-label={t("mobile.list.more")}>
      <p>{t("mobile.split.selectTool")}</p>
    </section>
  );
}

function EmbeddedCommandBoard() {
  const t = useT();
  useClaimMobileBar({
    variant: "centered",
    title: t("commandBoard.title"),
    leading: "menu",
    round: true,
  });
  return (
    <MobileCommandBoard
      initialCommodoreId={null}
      onOpenObjective={(item) => {
        // 돌아올 자리도 옮겨 간 머신의 화면에 적는다.
        standOn(item.server);
        setMobileReturnDestination({ kind: "plugins" });
        const record = getState().objectiveRecords.find((entry) => entry.id === item.id && entry.commodoreId === item.commodoreId);
        if (record) {
          setMobileDestination({ kind: "home" });
          focusObjective(record.id);
        } else {
          setMobileDestination({ kind: "home" });
          openCommanderOnPhone(item.commodoreId, item.id);
        }
      }}
    />
  );
}

function EmbeddedRailTool({
  entryId,
  title,
  theme,
  language,
  active,
}: {
  readonly entryId: string;
  readonly title: string;
  readonly theme: ConsoleTheme;
  readonly language: "ko" | "en";
  readonly active: boolean;
}) {
  const capabilities = useHostCapabilities();
  const bindings = useRailEntries();
  const binding = bindings.find((item) => item.entry.id === entryId);
  const theaterId = useSyncExternalStore(subscribe, () => getViewedTheaterId());
  const commodoreId = useViewedCommodoreId();
  const descriptors = useExpandedSurfaceDescriptors();
  const { instances } = useExpandedSurfaces();
  const surfaceId = binding?.entry.surfaceId;
  const instance = surfaceId ? instances.find((item) => item.surfaceId === surfaceId) : undefined;
  const descriptor = instance ? descriptors.get(instance.surfaceId) : undefined;
  const bodyRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useClaimMobileBar({
    variant: "centered",
    title,
    leading: "menu",
    round: true,
  });

  useEffect(() => {
    if (!active || !binding) return;
    if (surfaceId) {
      if (!instance) capabilities.surfaces.open({ surfaceId });
      return;
    }
    capabilities.rail.open(entryId);
    return () => { closeRailPanel(entryId); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, entryId, surfaceId, binding === undefined]);

  useLayoutEffect(() => {
    const node = bodyRef.current;
    if (!node) return;
    const measure = () => setWidth(node.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [instance?.instanceId]);

  return (
    <section className="mobile-plugin-screen mobile-tools-embedded-rail" data-host-surface="mobile-screen" aria-label={title}>
      <div className="mobile-tools-embedded-rail-body" ref={bodyRef}>
        <FeatureErrorBoundary>
          {binding && !surfaceId ? (
            <RailSurface
              key={binding.entry.id}
              binding={binding}
              singlePane
              theaterId={theaterId}
              commodoreId={commodoreId}
              api={capabilities.api}
              surfaces={capabilities.surfaces}
              theme={theme}
              language={language}
            />
          ) : null}
          {instance && descriptor ? (
            <SurfacePane
              key={instance.instanceId}
              instance={instance}
              descriptor={descriptor}
              index={0}
              paneCount={1}
              paneWidth={width}
              focused
              theaterId={theaterId}
              commodoreId={commodoreId}
              theme={theme}
              language={language}
              capabilities={capabilities}
              isLast
              onReportMinimum={ignoreMinimum}
              onDividerPointerDown={ignoreDivider}
              onDividerNudge={ignoreDivider}
            />
          ) : null}
        </FeatureErrorBoundary>
      </div>
    </section>
  );
}

function MobileToolsSinglePane({ theme, language }: { readonly theme: ConsoleTheme; readonly language: "ko" | "en" }) {
  const t = useT();
  const capabilities = useHostCapabilities();
  const theaterId = useSyncExternalStore(subscribe, () => getViewedTheaterId());
  const commodoreId = useViewedCommodoreId();
  const tool = useMobileTool();
  const bindings = useRailEntries();
  const activeRail = useRailActivePanelId();
  const panes = useRailPanes();
  const focusedPaneId = useFocusedPaneId();
  const descriptors = useExpandedSurfaceDescriptors();
  const { instances } = useExpandedSurfaces();
  const binding = tool?.kind === "rail" ? bindings.find((item) => item.entry.id === tool.id) : undefined;
  const instance = tool?.kind === "surface" ? instances.find((item) => item.instanceId === tool.instanceId) : undefined;
  const descriptor = instance ? descriptors.get(instance.surfaceId) : undefined;
  const details = binding ? panes.filter((pane) => pane.visible && binding.panes.some((item) => item.id === pane.paneId && item.role !== "primary")) : [];
  const detail = details.find((pane) => pane.paneId === focusedPaneId) ?? details.at(-1);
  const backRef = useRef<HTMLButtonElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const prevToolOpenRef = useRef(tool !== null);
  const returningFromTool = tool === null && prevToolOpenRef.current;
  prevToolOpenRef.current = tool !== null;
  const { cards: orderedCards } = useMoreToolCards(language, false);

  // 더보기 루트는 좌측 글래스 드로어(menu) + 우측 전체 화면 설정(gear) 원형 상단 막대를 올린다.
  useClaimMobileBar(tool === null
    ? {
      variant: "centered",
      title: "",
      leading: "menu",
      round: true,
      actions: [{
        id: "settings",
        icon: <MobileIcon name="gear" />,
        label: t("mobile.home.settingsAria"),
        run: openMobileSettings,
      }],
    }
    : { variant: "centered", title: "", leading: "back", hidden: true });

  useLayoutEffect(() => {
    const node = surfaceRef.current;
    if (!node) return;
    const measure = () => setWidth(node.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [instance?.instanceId]);

  useEffect(() => {
    if ((tool?.kind === "rail" && activeRail !== tool.id) || (tool?.kind === "surface" && !instance)) setMobileTool(null);
  }, [activeRail, instance, tool]);
  useLayoutEffect(() => { if (tool && openedByKeyboard()) backRef.current?.focus({ preventScroll: true }); }, [tool, detail?.instanceId]);

  const close = () => {
    if (tool?.kind === "rail") closeRailPanel(tool.id);
    if (instance) closeExpandedSurface(instance.instanceId);
    setMobileTool(null);
  };
  const back = () => {
    if (!detail) { close(); return; }
    const pane = binding?.panes.find((item) => item.id === detail.paneId);
    closePane(detail.paneId, { keepAlive: pane?.keepAlive === true, ...(pane?.onClose ? { onClose: pane.onClose } : {}) });
  };
  const backFnRef = useRef(back);
  backFnRef.current = back;
  useEffect(() => (tool !== null ? pushBackLayer(() => backFnRef.current()) : undefined), [tool]);

  if (tool === null) {
    return (
      <section className={`mobile-plugin-list is-more-grid${returningFromTool ? " mobile-ov-pop" : ""}`} aria-label={t("mobile.list.more")}>
        <div className="mobile-tools-scroll">
          {orderedCards.length === 0 ? <p className="mobile-plugin-list-empty">{t("mobile.plugins.empty")}</p> : (
            <div className="mobile-tools-grid">
              {orderedCards.map((card) => {
                const subText = [card.sub, card.desktopOnly ? t("mobile.plugins.desktopOnly") : null].filter(Boolean).join(" — ");
                return (
                  <button
                    type="button"
                    data-press="r1"
                    className={`mobile-tool-card${card.desktopOnly ? " is-dim" : ""}`}
                    key={card.key}
                    aria-disabled={card.desktopOnly || undefined}
                    disabled={card.disabled}
                    onClick={card.run}
                  >
                    <span className="mobile-tool-card-top">
                      <span className="mobile-tool-card-head">
                        <span className="mobile-tool-card-title">{card.title}</span>
                        {card.badge ? (
                          <span className={`mobile-tool-card-badge${card.badge.tone ? ` is-${card.badge.tone}` : ""}`}>{card.badge.text}</span>
                        ) : null}
                      </span>
                      {subText ? <span className="mobile-tool-card-sub">{subText}</span> : null}
                    </span>
                    <span className="mobile-tool-card-icon" data-tone={card.tone} aria-hidden="true">{card.icon}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
        <div className="mobile-tools-search-dock">
          <button
            type="button"
            data-press="r1"
            className="mobile-tools-search-pill"
            aria-label={t("mobile.search.aria")}
            onClick={() => {
              setMobileReturnDestination({ kind: "plugins" });
              setMobileDestination({ kind: "search" });
            }}
          >
            <MobileIcon name="search" size={20} className="mobile-tools-search-icon" />
            <span className="mobile-tools-search-label">{t("mobile.home.search")}</span>
          </button>
        </div>
      </section>
    );
  }

  const title = binding ? resolveLocalizedText(binding.entry.title, language) : t("mobile.list.more");
  // 플러그인 CSS에 공개하는 배치 신호 — 내부 호스트 클래스 대신 시트 문맥만 판별한다.
  return <section className="mobile-tool-sheet mobile-ov-push" data-host-surface="mobile-sheet" aria-label={title}>
    <header className="mobile-tool-sheet-bar">
      <button type="button" ref={backRef} onClick={back} aria-label={t("mobile.tools.back")}><ChevronGlyph direction="left" /> <span>{t("mobile.tools.back")}</span></button>
      <h1>{title}</h1>
      <button type="button" onClick={close} aria-label={t("mobile.tools.close")}>×</button>
    </header>
    <div className="mobile-tool-sheet-body" ref={surfaceRef}>
      <FeatureErrorBoundary>
        {binding ? <RailSurface key={binding.entry.id} binding={binding} singlePane theaterId={theaterId} commodoreId={commodoreId} api={capabilities.api} surfaces={capabilities.surfaces} theme={theme} language={language} /> : null}
        {instance && descriptor ? <SurfacePane key={instance.instanceId} instance={instance} descriptor={descriptor} index={0} paneCount={1} paneWidth={width} focused theaterId={theaterId} commodoreId={commodoreId} theme={theme} language={language} capabilities={capabilities} isLast onReportMinimum={ignoreMinimum} onDividerPointerDown={ignoreDivider} onDividerNudge={ignoreDivider} /> : null}
      </FeatureErrorBoundary>
    </div>
  </section>;
}
