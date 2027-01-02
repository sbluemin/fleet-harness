import { useContext, useEffect, useMemo, type ReactNode } from "react";
import { resolveLocalizedText } from "@fleet-console/i18n/translate";

import { MODELS_SETTINGS_SECTION_ID } from "../../../../../features/models/client/models-page-nav.js";
import { collectPluginSettingsSections } from "../../../../../features/settings/client/sections.js";
import { CommandBoardGlyph, MobileCommandBoard } from "../../../../../features/flow/client/command-board.js";
import { useCommandBoardCounts } from "../../../../../features/flow/client/command-board-data.js";
import { useT } from "../../i18n/index.js";
import { useFeatureRegistry } from "../../integration/feature-registry.js";
import { useFleetLead } from "../../runtime/fleet.js";
import { MachineScope } from "../../runtime/machine-scope.js";
import { MobileArchiveScreen } from "./mobile-archive-screen.js";
import { useMobileAttentionRows } from "./mobile-attention.js";
import { MobileAttentionScreen } from "./mobile-attention-screen.js";
import { useClaimMobileBar } from "./mobile-bar-context.js";
import { MobileFoldWidth, MobileSplitRailHead } from "./mobile-fold-list.js";
import { MobileIcon } from "./mobile-icons.js";
import { openBoardObjective } from "./mobile-consoles.js";
import { MobileSearchScreen } from "./mobile-search-screen.js";
import { MobileEmbeddedSettingsSection, openMobileSettings } from "./mobile-settings-page.js";
import { setMobileDestination, setMobileMoreSelection, setMobileReturnDestination, useMobileMoreSelection } from "./mobile-store.js";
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
  readonly disabled: boolean;
  readonly run: () => void;
}

function useMoreToolCards(language: "ko" | "en", includeSearch: boolean): {
  readonly cards: readonly MoreToolCard[];
  readonly attentionCount: number;
} {
  const t = useT();
  const registry = useFeatureRegistry();
  const attentionRows = useMobileAttentionRows();
  const boardCounts = useCommandBoardCounts();
  const allSettingsSections = collectPluginSettingsSections(registry.providers, language, t, "mobile");
  const settingsRows = allSettingsSections.filter((section) => section.mobile?.pluginRow !== undefined);
  const modelsSection = allSettingsSections.find((section) => section.id === MODELS_SETTINGS_SECTION_ID && section.mobile?.pluginRow === undefined);

  const cards: MoreToolCard[] = [
    {
      key: "core:attention",
      icon: <MobileIcon name="spark" size={22} />,
      tone: attentionRows.length > 0 ? "awaiting" : "amber",
      title: t("mobile.home.attention"),
      sub: null,
      ...(attentionRows.length > 0 ? { badge: { text: String(attentionRows.length), tone: "awaiting" as const } } : {}),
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
      disabled: false,
      run: () => {
        setMobileReturnDestination({ kind: "plugins" });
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
      disabled: false,
      run: () => openMobileSettings(modelsSection.id),
    });
  }

  if (includeSearch) {
    cards.push({
      key: "core:search",
      icon: <MobileIcon name="search" size={20} />,
      tone: "neutral",
      title: t("mobile.home.search"),
      sub: null,
      disabled: false,
      run: () => {
        setMobileReturnDestination({ kind: "plugins" });
        setMobileDestination({ kind: "search" });
      },
    });
  }

  return { cards, attentionCount: attentionRows.length };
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
            return (
              <button
                key={card.key}
                type="button"
                data-press="r1"
                className="mobile-more-rail-row"
                aria-current={selected ? "true" : undefined}
                disabled={card.disabled}
                onClick={() => {
                  setMobileMoreSelection(card.key);
                }}
              >
                <span className="mobile-more-rail-row-icon" data-tone={card.tone} aria-hidden="true">{card.icon}</span>
                <span className="mobile-more-rail-row-copy">
                  <span className="mobile-more-rail-row-title">{card.title}</span>
                  {card.sub ? <span className="mobile-more-rail-row-sub">{card.sub}</span> : null}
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
  language,
  active = true,
}: {
  readonly language: "ko" | "en";
  readonly active?: boolean;
}) {
  const lead = useFleetLead();
  const isSplit = useContext(MobileFoldWidth) !== null;
  if (isSplit) {
    return <MobileToolsSplitPane language={language} active={active} />;
  }
  return <MachineScope machine={lead}><MobileToolsSinglePane language={language} /></MachineScope>;
}

function MobileToolsSplitPane({
  language,
  active,
}: {
  readonly language: "ko" | "en";
  readonly active: boolean;
}) {
  const t = useT();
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
    return <MobileAttentionScreen embedded />;
  }

  if (effectiveKey === "core:archive") {
    return (
      <MobileArchiveScreen
        embedded
        onOpenSearch={() => setMobileMoreSelection("core:search:archive")}
      />
    );
  }

  if (effectiveKey === "core:search:archive") {
    return (
      <MobileSearchScreen
        key="search:archive"
        scope="archive"
        embedded
        active={active}
        onBack={() => setMobileMoreSelection("core:archive")}
      />
    );
  }

  if (effectiveKey === "core:command-board") {
    return <EmbeddedCommandBoard />;
  }

  if (effectiveKey === "core:search") {
    return (
      <MobileSearchScreen
        key="search"
        embedded
        onBack={() => setMobileMoreSelection(resolveDefaultMoreSelection(cards, attentionCount))}
      />
    );
  }

  if (effectiveKey.startsWith("settings:")) {
    const sectionId = effectiveKey.slice("settings:".length);
    return (
      <MobileEmbeddedSettingsSection
        key={`settings:${sectionId}`}
        sectionId={sectionId}
        title={selectedCard?.title ?? t("mobile.home.settings")}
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
      onOpenObjective={(item) => openBoardObjective(item, { kind: "plugins" })}
    />
  );
}

function MobileToolsSinglePane({ language }: { readonly language: "ko" | "en" }) {
  const t = useT();
  const { cards } = useMoreToolCards(language, false);

  // 더보기 루트는 좌측 글래스 드로어(menu) + 우측 전체 화면 설정(gear) 원형 상단 막대를 올린다.
  useClaimMobileBar({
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
  });

  return (
    <section className="mobile-plugin-list is-more-grid" aria-label={t("mobile.list.more")}>
      <div className="mobile-tools-scroll">
        {cards.length === 0 ? <p className="mobile-plugin-list-empty">{t("mobile.plugins.empty")}</p> : (
          <div className="mobile-tools-grid">
            {cards.map((card) => (
              <button
                type="button"
                data-press="r1"
                className="mobile-tool-card"
                key={card.key}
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
                  {card.sub ? <span className="mobile-tool-card-sub">{card.sub}</span> : null}
                </span>
                <span className="mobile-tool-card-icon" data-tone={card.tone} aria-hidden="true">{card.icon}</span>
              </button>
            ))}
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
