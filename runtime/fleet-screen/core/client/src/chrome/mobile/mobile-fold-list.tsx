import { createContext, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import { commodoreAvatarKey } from "@fleet-console/protocol/features/workspace/shared/avatars";

import {
  commodoreSectionLabel,
  useCommodoreList,
  useSidebarOrder,
} from "../../../../../features/commodore/client/commodore-list.js";
import { commodoreSidebarBuckets, useCommodoreSidebarCommands } from "../../../../../features/commodore/client/sidebar-sections.js";
import { openApprovalList } from "../../../../../features/execution/client/approval/store.js";
import { KeyedAvatar, useAvatarClaims } from "../../../../../features/workspace/client/avatars.js";
import { useConsoleState } from "../../hooks/use-store.js";
import { useT } from "../../i18n/index.js";
import { useMobileAppearance } from "../../integration/mobile-appearance-store.js";
import { focusObjective } from "../../integration/store.js";
import { getViewedCommodoreId, getViewedTheaterId } from "../../integration/viewed-theater.js";
import { useOptionalActiveServerStore, useOptionalSlotValue } from "../../runtime/screen-context.js";
import { resolveServerMark } from "../../runtime/server-store.js";
import { useRailEntries } from "../pane/pane-registry.js";
import { AttentionReason, useMobileAttentionRows } from "./mobile-attention.js";
import { useConversationTime } from "./mobile-conversation-row.js";
import { attentionMovesFirst, entryIconOf, type MobileAttentionRow } from "./mobile-destinations.js";
import { MobileIcon } from "./mobile-icons.js";
import { MobileMonogram } from "./mobile-monogram.js";
import { openMobilePluginDestination, setMobileDestination, setMobileReturnDestination } from "./mobile-store.js";
import "./mobile-fold-list.css";

export const MobileFoldWidth = createContext<number | null>(null);

interface MobileFoldListProps {
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
}

function attentionRowTitle(row: MobileAttentionRow): string {
  if (row.kind === "objectiveRecord") return row.objectiveRecord.title;
  if (row.kind === "approval") return row.title;
  return row.item.title;
}

/**
 * 폴더블 펼침 2면 배치의 왼쪽 레일 — 실제 「확인 필요」 행과 사령관 목록을 독립 스크롤로 보여준다.
 * 사령관 전환은 호출부가 넘긴 `onSelect`에 위임하고, 확인 필요 행은 기존 열기 동작을 그대로 따른다.
 */
export function MobileFoldList({ selectedId, onSelect }: MobileFoldListProps) {
  const t = useT(true);
  const state = useConsoleState();
  const appearance = useMobileAppearance();
  const commodores = useCommodoreList();
  const order = useSidebarOrder();
  const sections = useCommodoreSidebarCommands();
  const attentionRows = useMobileAttentionRows();
  const bindings = useRailEntries();
  const time = useConversationTime();

  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");

  useAvatarClaims();

  const activeServerStore = useOptionalActiveServerStore();
  const activeServerLabel = useOptionalSlotValue(activeServerStore?.connection.label ?? null, null);
  const activeServerStatus = useOptionalSlotValue(activeServerStore?.connection.status ?? null, null);
  useOptionalSlotValue(activeServerStore?.connection.mark ?? null, null);
  const activeMark = activeServerStore ? resolveServerMark(activeServerStore.connection) : null;

  const consoleName = activeServerLabel?.trim() || appearance.console?.label || (state.consoleName || "Fleet Console");
  const consoleTone = activeMark?.tone ?? appearance.console?.tone ?? null;
  const consoleMonogram = activeMark?.letters ?? appearance.console?.monogram ?? consoleName.charAt(0).toUpperCase();
  const consoleDotState = activeServerStatus === "closed" || activeServerStatus === "unauthorized" || activeServerStatus === "incompatible"
    ? "failed"
    : activeServerStatus === "reconnecting" || activeServerStatus === "connecting"
      ? "reconnecting"
      : state.connection === "live"
        ? "live"
        : state.connection === "offline"
          ? "failed"
          : "reconnecting";

  const waiting = new Set(attentionRows.flatMap((row) => row.kind === "objectiveRecord" ? [row.objectiveRecord.commodoreId] : []));

  const orderedCommodores = useMemo(() => {
    const rank = new Map(order.map((id, index) => [id, index]));
    return [...commodores].sort((left, right) => (rank.get(left.commodoreId) ?? order.length) - (rank.get(right.commodoreId) ?? order.length));
  }, [commodores, order]);

  const fallbackName = t("sidebar.commodore.fallback");
  const trimmedQuery = query.trim().toLowerCase();

  const filteredCommodores = useMemo(() => {
    if (!trimmedQuery) return orderedCommodores;
    return orderedCommodores.filter((commodore) => {
      const name = commodoreSectionLabel(commodore, fallbackName).toLowerCase();
      const preview = (commodore.last?.text ?? "").toLowerCase();
      return name.includes(trimmedQuery) || preview.includes(trimmedQuery);
    });
  }, [fallbackName, orderedCommodores, trimmedQuery]);

  const buckets = useMemo(
    () => commodoreSidebarBuckets(sections.layout, orderedCommodores, (commodore) => commodore.commodoreId),
    [orderedCommodores, sections.layout],
  );

  const openAttentionRow = (row: MobileAttentionRow) => {
    if (row.kind === "objectiveRecord") {
      setMobileReturnDestination(selectedId ? { kind: "plugin", entryId: "commodore", params: { commodoreId: selectedId } } : null);
      setMobileDestination({ kind: "home" });
      focusObjective(row.objectiveRecord.id);
      return;
    }
    if (row.kind === "approval") {
      openApprovalList();
      return;
    }
    setMobileReturnDestination(null);
    if (attentionMovesFirst(bindings, row.entryId)) {
      openMobilePluginDestination(row.entryId, getViewedTheaterId(), getViewedCommodoreId());
    }
    row.item.open();
  };

  const renderCommodoreRow = (commodore: ConsoleCommodoreSummary) => {
    const name = commodoreSectionLabel(commodore, fallbackName);
    const isSelected = selectedId === commodore.commodoreId;
    const avatarState = waiting.has(commodore.commodoreId) ? "awaiting" : commodore.run.phase === "turn" ? "running" : "idle";
    return (
      <button
        key={commodore.commodoreId}
        type="button"
        data-press="r1"
        className="mobile-conv-row mobile-fold-list-person"
        data-commodore-id={commodore.commodoreId}
        aria-current={isSelected ? "true" : undefined}
        onClick={() => onSelect(commodore.commodoreId)}
      >
        <span className="mobile-conv-row-av">
          <KeyedAvatar
            avatarKey={commodoreAvatarKey(commodore.commodoreId)}
            role="commodore"
            state={avatarState}
            size={44}
            label=""
            decorative
          />
        </span>
        <span className="mobile-conv-row-copy">
          <span className="mobile-conv-row-top">
            <span className="mobile-conv-row-title">{name}</span>
            {isSelected ? <span className="mobile-fold-list-active-dot" aria-hidden="true" /> : null}
            {commodore.last ? (
              <time className="mobile-conv-row-aside">
                {time(commodore.last.at)}
              </time>
            ) : null}
          </span>
          <span className="mobile-conv-row-sub">{commodore.last?.text ?? t("mobile.home.noMessage")}</span>
        </span>
      </button>
    );
  };

  const asideRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const frame = asideRef.current?.closest(".mobile-frame");
    if (!frame) return;
    frame.setAttribute("data-fold-split", "");
    return () => { frame.removeAttribute("data-fold-split"); };
  }, []);

  return (
    <aside ref={asideRef} className="mobile-fold-list" aria-label={t("mobile.search.kind.commodore")}>
      <header className="mobile-fold-list-head">
        <h2 className="mobile-fold-list-heading">{t("mobile.search.kind.commodore")}</h2>
        <button
          type="button"
          data-press="r1"
          className="mobile-fold-list-search-btn"
          aria-label={t("mobile.home.search")}
          aria-expanded={searchOpen}
          onClick={() => { setSearchOpen(!searchOpen); setQuery(""); }}
        >
          <MobileIcon name={searchOpen ? "x" : "search"} size={19} />
        </button>
      </header>

      {searchOpen ? (
        <div className="mobile-fold-list-find">
          <div className="mobile-fold-list-find-field">
            <MobileIcon name="search" size={16} className="mobile-fold-list-find-icon" />
            <input
              autoFocus
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("mobile.home.search")}
              aria-label={t("mobile.search.aria")}
              autoComplete="off"
            />
          </div>
        </div>
      ) : null}

      <div className="mobile-fold-list-body">
        {!trimmedQuery && attentionRows.length > 0 ? (
          <section className="mobile-fold-list-attention" aria-label={t("mobile.home.attention")}>
            <div className="mobile-fold-list-category is-attention">
              <span>{t("mobile.home.attention")}</span>
              <span className="mobile-fold-list-count">{attentionRows.length}</span>
            </div>
            <div className="mobile-fold-list-pending-list">
              {attentionRows.map((row) => (
                <button
                  key={row.key}
                  type="button"
                  data-press="r1"
                  className="mobile-conv-row mobile-fold-list-pending"
                  onClick={() => openAttentionRow(row)}
                >
                  <span className="mobile-fold-list-pending-icon" aria-hidden="true">
                    {row.kind === "plugin"
                      ? (entryIconOf(bindings, row.entryId) ?? <MobileIcon name="help" size={20} />)
                      : row.kind === "approval"
                        ? <MobileIcon name="spark" size={20} />
                        : <MobileIcon name="help" size={20} />}
                  </span>
                  <span className="mobile-conv-row-copy">
                    <span className="mobile-conv-row-title">{attentionRowTitle(row)}</span>
                    <span className="mobile-conv-row-sub">
                      <AttentionReason row={row} />
                    </span>
                  </span>
                  <MobileIcon name="right" size={15} className="mobile-fold-list-caret" />
                </button>
              ))}
            </div>
          </section>
        ) : null}

        <section className="mobile-fold-list-roster" aria-label={t("mobile.search.kind.commodore")}>
          {trimmedQuery ? (
            <>
              <div className="mobile-fold-list-category">
                <span>{t("mobile.search.kind.commodore")}</span>
              </div>
              {filteredCommodores.length > 0
                ? filteredCommodores.map(renderCommodoreRow)
                : <p className="mobile-fold-list-empty">{t("mobile.search.empty")}</p>}
            </>
          ) : (
            <>
              {sections.layout.sections.length === 0 ? (
                <div className="mobile-fold-list-category">
                  <span>{t("mobile.fold.allChats")}</span>
                </div>
              ) : null}
              {orderedCommodores.length === 0 && sections.layout.sections.length === 0 ? (
                <p className="mobile-fold-list-empty">{t("mobile.home.noCommodore")}</p>
              ) : null}
              {buckets.map((bucket) => {
                const rows = bucket.rows.map(renderCommodoreRow);
                if (bucket.id === undefined) return rows;
                const sectionId = bucket.id;
                const section = sections.layout.sections.find((item) => item.id === sectionId);
                const sectionName = section?.name ?? t("sidebar.commodoreSection.none");
                const collapsed = section?.collapsed ?? sections.layout.unsectionedCollapsed;
                return (
                  <div key={bucket.id ?? "none"} className="mobile-fold-list-section">
                    <button
                      type="button"
                      data-press="r1"
                      className="mobile-fold-list-section-toggle"
                      aria-expanded={!collapsed}
                      disabled={sections.busy}
                      onClick={() => { void sections.run({ op: "collapse", sectionId, collapsed: !collapsed }); }}
                    >
                      <span className="mobile-fold-list-section-name">{sectionName}</span>
                      <MobileIcon name={collapsed ? "right" : "down"} size={13} />
                    </button>
                    {!collapsed ? (
                      rows.length > 0 ? rows : <p className="mobile-fold-list-empty">{t("mobile.home.sectionEmpty")}</p>
                    ) : null}
                  </div>
                );
              })}
            </>
          )}
        </section>
      </div>

      <footer className="mobile-fold-list-foot">
        <MobileMonogram
          label={consoleName}
          toneKey={consoleName}
          tone={consoleTone}
          letters={consoleMonogram}
          round
          size={22}
        />
        <span className="mobile-fold-list-foot-name">{consoleName}</span>
        <span className="mobile-fold-list-foot-dot" data-state={consoleDotState} aria-hidden="true" />
      </footer>
    </aside>
  );
}
