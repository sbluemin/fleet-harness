import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { FeatureErrorBoundary, ChevronGlyph } from "@fleet-console/ui/react";
import { resolveLocalizedText } from "@fleet-console/i18n/translate";
import type { ConsoleTheme } from "@fleet-console/protocol/features/settings/shared/theme";

import { MODELS_SETTINGS_SECTION_ID } from "../../../../../features/ai-gateway/client/models-page-nav.js";
import { collectPluginSettingsSections } from "../../../../../features/settings/client/sections.js";
import { CommandBoardGlyph } from "../../../../../features/workspace/client/command-board/command-board.js";
import { useCommandBoardCounts } from "../../../../../features/workspace/client/command-board/command-board-data.js";
import { useCommandBoardEnabled } from "../../../../../features/workspace/client/command-board/command-board-experiment.js";

import { useT } from "../../i18n/index.js";
import { useExpandedSurfaceDescriptors, useFeatureRegistry } from "../../integration/feature-registry.js";
import { useObjectiveArchive } from "../../integration/objective-archive.js";
import { subscribe } from "../../integration/store.js";
import { useHostCapabilities } from "../../integration/use-host-capabilities.js";
import { getViewedCommodoreId, getViewedTheaterId, useViewedCommodoreId } from "../../integration/viewed-theater.js";
import { SurfacePane } from "../expanded-surface/layer.js";
import { closeExpandedSurface, useExpandedSurfaces } from "../expanded-surface/store.js";
import { useRailEntries } from "../pane/pane-registry.js";
import { RailSurface } from "../pane/rail-surface.js";
import { closePane, useFocusedPaneId, useRailPanes } from "../pane/pane-store.js";
import { closeRailPanel, useRailActivePanelId } from "../rail/rail-store.js";
import { useMobileAttentionRows } from "./mobile-attention.js";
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
import { MobileIcon } from "./mobile-icons.js";
import { openedByKeyboard } from "./mobile-input-modality.js";
import { openMobileSettings } from "./mobile-settings-page.js";
import {
  openMobilePluginDestination,
  setMobileDestination,
  setMobileReturnDestination,
  setMobileTool,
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

/**
 * 「더보기」 화면(첨부 6) — 실제 존재하는 Fleet 도구와 목적지만 두 열 카드로 세우고, 하단 내비 위에 검색 알약을 둔다.
 * 좌측 상단 메뉴 단추는 공용 글래스 드로어를, 우측 설정 단추는 프로필·설정 시트를 연다.
 * 도구 시트(레일 페인 한 장씩 / 확대 표면)가 열리면 본문은 SDK 계약 그대로, 모바일 호스트는 진입·뒤로·닫기만 소유한다.
 */
export function MobileTools({ theme, language }: { readonly theme: ConsoleTheme; readonly language: "ko" | "en" }) {
  const t = useT();
  const capabilities = useHostCapabilities();
  const theaterId = useSyncExternalStore(subscribe, () => getViewedTheaterId());
  const commodoreId = useViewedCommodoreId();
  const tool = useMobileTool();
  const registry = useFeatureRegistry();
  const attentionRows = useMobileAttentionRows();
  const archiveTotal = useObjectiveArchive().total;
  const commandBoardEnabled = useCommandBoardEnabled();
  const boardCounts = useCommandBoardCounts();
  const allSettingsSections = collectPluginSettingsSections(registry.providers, language, t, "mobile");
  const settingsRows = allSettingsSections.filter((section) => section.mobile?.pluginRow !== undefined);
  const modelsSection = allSettingsSections.find((section) => section.id === MODELS_SETTINGS_SECTION_ID && section.mobile?.pluginRow === undefined);
  const bindings = useRailEntries();
  const homeCommodoreId = mobileHomeCommodoreId();
  const shownDestinations = useMobileDestinationBindings(bindings, homeCommodoreId);
  const trailingMap = useMobileDestinationTrailing(bindings, homeCommodoreId);
  const featured = featuredDestinationBinding(shownDestinations);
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
    ];

    if (commandBoardEnabled) {
      cards.push({
        key: "core:command-board",
        icon: <CommandBoardGlyph size={22} />,
        tone: "indigo",
        title: t("settings.commandBoard.title"),
        sub: null,
        ...(boardCounts.review > 0 ? { badge: { text: String(boardCounts.review), tone: "awaiting" as const } } : {}),
        desktopOnly: false,
        disabled: false,
        run: () => {
          setMobileReturnDestination(null);
          setMobileDestination({ kind: "command-board" });
        },
      });
    }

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

    const orderedCards = [...cards, ...pluginCards].sort((left, right) => Number(left.desktopOnly) - Number(right.desktopOnly));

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
