import { createContext, useMemo, useRef, useState, type ReactNode } from "react";

import type { TaskforceSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import { previewPlainText } from "@fleet-console/protocol/features/commodore/shared/last-message";
import { commodoreAvatarKey } from "@fleet-console/protocol/features/workspace/shared/avatars";

import {
  commodoreListLoaded,
  commodoreSectionLabel,
  useCommodoreList,
  useSidebarOrder,
} from "../../../../../features/commodore/client/commodore-list.js";
import { commodoreSidebarBuckets, useCommodoreSidebarCommands } from "../../../../../features/commodore/client/sidebar-sections.js";
import { useTaskforces } from "../../../../../features/commodore/client/taskforce/state.js";
import { TaskforceStack } from "../../../../../features/commodore/client/taskforce/taskforce.js";
import { KeyedAvatar, useAvatarClaims } from "../../../../../features/workspace/client/avatars.js";
import { useLongPress } from "../../../../../features/workspace/client/long-press.js";
import { useConsoleState } from "../../hooks/use-store.js";
import { useT } from "../../i18n/index.js";
import { openConsoleSwitcher, useMobileAppearance } from "../../integration/mobile-appearance-store.js";
import {
  useOptionalActiveServerStore,
  useOptionalServerStores,
  useOptionalSlotValue,
} from "../../runtime/screen-context.js";
import { useOtherServersAttentionSummary } from "../../runtime/server-navigation.js";
import { resolveServerMark } from "../../runtime/server-store.js";
import { useMobileAttentionRows } from "./mobile-attention.js";
import { MobileConsoleHomeList } from "./mobile-consoles.js";
import { useConversationTime } from "./mobile-conversation-row.js";
import { MobileIcon } from "./mobile-icons.js";
import { MobileMonogram } from "./mobile-monogram.js";
import { MobileAdmiralRosterRow } from "./mobile-admiral-screen.js";
import { CommodoreRowActions } from "./mobile-sheet-host.js";
import { pushMobileSheet } from "./mobile-store.js";
import "./mobile-fold-list.css";

export const MobileFoldWidth = createContext<number | null>(null);

interface MobileFoldListProps {
  readonly selectedId: string | null;
  readonly selectedTaskforceId: string | null;
  readonly selectedAdmiral?: boolean;
  readonly onSelect: (id: string) => void;
  readonly onSelectTaskforce: (id: string) => void;
  readonly onSelectAdmiral?: () => void;
  readonly hidden?: boolean;
}

type SplitRosterFace =
  | { readonly kind: "commodore"; readonly id: string; readonly commodore: ConsoleCommodoreSummary }
  | { readonly kind: "taskforce"; readonly id: string; readonly taskforce: TaskforceSummary };

/**
 * 2분할 좌측 레일 공통 헤더 — 콘솔 선택 단추(모노그램 · 이름 · 상태 점 · 타 콘솔 배지 · 꺾쇠)와
 * 우측 탭별 동작 단추(홈/대화: 검색·+, 더보기: 설정)를 44px 이상 터치 타깃으로 고정한다.
 */
export function MobileSplitRailHead({ actions }: { readonly actions?: ReactNode }) {
  const t = useT(true);
  const state = useConsoleState();
  const appearance = useMobileAppearance();
  const serverStores = useOptionalServerStores();
  const activeServerStore = useOptionalActiveServerStore();
  const activeServerLabel = useOptionalSlotValue(activeServerStore?.connection.label ?? null, null);
  const activeServerStatus = useOptionalSlotValue(activeServerStore?.connection.status ?? null, null);
  useOptionalSlotValue(activeServerStore?.connection.mark ?? null, null);
  const activeMark = activeServerStore ? resolveServerMark(activeServerStore.connection) : null;
  const otherAttention = useOtherServersAttentionSummary(serverStores, activeServerStore?.id ?? null);
  const hasMultiServer = serverStores.length > 1;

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

  const otherBadgeCount = hasMultiServer
    ? (otherAttention.urgentCount > 0 ? otherAttention.urgentCount : otherAttention.unreadCount)
    : 0;
  const otherBadgeUrgent = hasMultiServer && otherAttention.urgentCount > 0;
  const otherBadgeAria = otherBadgeCount > 0
    ? t(otherBadgeUrgent ? "screen.servers.otherServerBadge" : "screen.servers.otherServerUnread", { count: String(otherBadgeCount) })
    : null;
  const consoleSwitchAria = otherBadgeAria
    ? `${t("mobile.home.consoleSwitchAria", { name: consoleName })} · ${otherBadgeAria}`
    : t("mobile.home.consoleSwitchAria", { name: consoleName });

  return (
    <header className="mobile-fold-list-head">
      <button
        type="button"
        data-press="r1"
        className="mobile-fold-console-btn"
        data-mobile-console-switcher=""
        aria-label={consoleSwitchAria}
        onClick={() => { if (!openConsoleSwitcher()) pushMobileSheet({ kind: "console" }); }}
      >
        <MobileMonogram
          label={consoleName}
          toneKey={consoleName}
          tone={consoleTone}
          letters={consoleMonogram}
          round
          size={24}
        />
        <span className="mobile-fold-console-name">{consoleName}</span>
        <span className="mobile-fold-console-dot" data-state={consoleDotState} aria-hidden="true" />
        {otherBadgeCount > 0 && otherBadgeAria ? (
          <span
            className={`mobile-fold-console-badge${otherBadgeUrgent ? " is-urgent" : ""}`}
            aria-label={otherBadgeAria}
          >
            {otherBadgeCount}
          </span>
        ) : null}
        <MobileIcon name="down" size={14} className="mobile-fold-console-caret" />
      </button>
      {actions ? <div className="mobile-fold-list-actions">{actions}</div> : null}
    </header>
  );
}

/**
 * 태블릿·폴드 2분할 좌측 레일(홈·대화 공용) — 상단 콘솔 선택 + 사령관·태스크포스 통합 목록.
 * 홈 ↔ 대화 전환 시 같은 인스턴스를 유지해 스크롤과 검색 상태를 잃지 않는다.
 */
export function MobileFoldList({
  selectedId,
  selectedTaskforceId,
  selectedAdmiral = false,
  onSelect,
  onSelectTaskforce,
  onSelectAdmiral,
  hidden = false,
}: MobileFoldListProps) {
  const t = useT(true);
  const commodores = useCommodoreList();
  const allTaskforces = useTaskforces();
  const order = useSidebarOrder();
  const sections = useCommodoreSidebarCommands();
  const attentionRows = useMobileAttentionRows();
  const time = useConversationTime();
  const bodyRef = useRef<HTMLDivElement>(null);

  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");

  useAvatarClaims();

  const waiting = useMemo(
    () => new Set(attentionRows.flatMap((row) => row.kind === "objectiveRecord" ? [row.objectiveRecord.commodoreId] : [])),
    [attentionRows],
  );

  const faces = useMemo((): readonly SplitRosterFace[] => {
    const rank = new Map(order.map((id, index) => [id, index]));
    return [
      ...commodores.map((commodore): SplitRosterFace => ({ kind: "commodore", id: commodore.commodoreId, commodore })),
      ...allTaskforces.map((taskforce): SplitRosterFace => ({ kind: "taskforce", id: taskforce.id, taskforce })),
    ].sort((left, right) => (rank.get(left.id) ?? order.length) - (rank.get(right.id) ?? order.length));
  }, [allTaskforces, commodores, order]);

  const fallbackName = t("sidebar.commodore.fallback");
  const trimmedQuery = query.trim().toLowerCase();

  const filteredFaces = useMemo(() => {
    if (!trimmedQuery) return faces;
    return faces.filter((face) => {
      if (face.kind === "commodore") {
        const name = commodoreSectionLabel(face.commodore, fallbackName).toLowerCase();
        const preview = (face.commodore.last?.text ?? "").toLowerCase();
        return name.includes(trimmedQuery) || preview.includes(trimmedQuery);
      }
      const name = face.taskforce.name.toLowerCase();
      const preview = (face.taskforce.preview?.text ?? face.taskforce.topic ?? "").toLowerCase();
      return name.includes(trimmedQuery) || preview.includes(trimmedQuery);
    });
  }, [faces, fallbackName, trimmedQuery]);

  const buckets = useMemo(
    () => commodoreSidebarBuckets(sections.layout, faces, (face) => face.id),
    [faces, sections.layout],
  );

  const renderFaceRow = (face: SplitRosterFace) => {
    if (face.kind === "commodore") {
      const isSelected = selectedTaskforceId === null && selectedId === face.commodore.commodoreId;
      return (
        <SplitCommodoreRow
          key={face.id}
          commodore={face.commodore}
          name={commodoreSectionLabel(face.commodore, fallbackName)}
          selected={isSelected}
          avatarState={waiting.has(face.commodore.commodoreId) ? "awaiting" : face.commodore.run.phase === "turn" ? "running" : "idle"}
          time={time}
          onSelect={() => onSelect(face.commodore.commodoreId)}
        />
      );
    }
    const isSelected = selectedTaskforceId === face.taskforce.id;
    return (
      <button
        key={face.id}
        type="button"
        data-press="r1"
        className="mobile-conv-row mobile-fold-list-person is-taskforce"
        data-taskforce-id={face.taskforce.id}
        aria-current={isSelected ? "true" : undefined}
        onClick={() => onSelectTaskforce(face.taskforce.id)}
      >
        <span className="mobile-conv-row-av"><TaskforceStack members={face.taskforce.members} /></span>
        <span className="mobile-conv-row-copy">
          <span className="mobile-conv-row-top">
            <span className="mobile-conv-row-title">{face.taskforce.name}</span>
            {isSelected ? <span className="mobile-fold-list-active-dot" aria-hidden="true" /> : null}
            <time className="mobile-conv-row-aside">
              {time(face.taskforce.preview?.at ?? face.taskforce.createdAt)}
            </time>
          </span>
          <span className="mobile-conv-row-sub">
            {previewPlainText(face.taskforce.preview?.text ?? "") || face.taskforce.topic || t("mobile.home.noMessage")}
          </span>
        </span>
      </button>
    );
  };

  return (
    <aside
      className="mobile-fold-list"
      aria-label={t("mobile.search.kind.commodore")}
      hidden={hidden}
    >
      <MobileSplitRailHead
        actions={
          <>
            <button
              type="button"
              data-press="r1"
              className="mobile-fold-list-icon-btn"
              aria-label={t("mobile.home.search")}
              aria-expanded={searchOpen}
              onClick={() => { setSearchOpen(!searchOpen); setQuery(""); }}
            >
              <MobileIcon name={searchOpen ? "x" : "search"} size={18} />
            </button>
            <button
              type="button"
              data-press="r1"
              className="mobile-fold-list-icon-btn"
              aria-label={t("mobile.list.create")}
              onClick={() => pushMobileSheet({ kind: "create" })}
            >
              <MobileIcon name="plus" size={18} />
            </button>
          </>
        }
      />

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

      <div ref={bodyRef} className="mobile-fold-list-body">
        <section className="mobile-fold-list-roster" aria-label={t("mobile.search.kind.commodore")}>
          {trimmedQuery ? (
            <>
              <div className="mobile-fold-list-category">
                <span>{t("mobile.search.kind.commodore")}</span>
              </div>
              {filteredFaces.length > 0
                ? filteredFaces.map(renderFaceRow)
                : <p className="mobile-fold-list-empty">{t("mobile.search.empty")}</p>}
            </>
          ) : (
            <MobileConsoleHomeList
              scrollRef={bodyRef}
              local={
                <>
                  {onSelectAdmiral ? (
                    <MobileAdmiralRosterRow compact selected={selectedAdmiral} onSelect={onSelectAdmiral} />
                  ) : null}
                  {sections.layout.sections.length === 0 ? (
                    <div className="mobile-fold-list-category">
                      <span>{t("mobile.fold.allChats")}</span>
                    </div>
                  ) : null}
                  {faces.length === 0 && commodoreListLoaded() && sections.layout.sections.length === 0 ? (
                    <p className="mobile-fold-list-empty">{t("mobile.home.noCommodore")}</p>
                  ) : null}
                  {buckets.map((bucket) => {
                    const rows = bucket.rows.map(renderFaceRow);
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
              }
            />
          )}
        </section>
      </div>
    </aside>
  );
}

function SplitCommodoreRow({
  commodore,
  name,
  selected,
  avatarState,
  time,
  onSelect,
}: {
  readonly commodore: ConsoleCommodoreSummary;
  readonly name: string;
  readonly selected: boolean;
  readonly avatarState: "awaiting" | "running" | "idle";
  readonly time: (timestamp: number) => string;
  readonly onSelect: () => void;
}) {
  const t = useT();
  const openActions = () => pushMobileSheet({
    kind: "custom",
    render: (dismiss) => <CommodoreRowActions commodoreId={commodore.commodoreId} label={name} alias={commodore.alias ?? ""} onClose={dismiss} />,
  });
  const longPress = useLongPress<HTMLButtonElement>(openActions);
  return (
    <button
      type="button"
      data-press="r1"
      className="mobile-conv-row mobile-fold-list-person"
      data-commodore-id={commodore.commodoreId}
      aria-current={selected ? "true" : undefined}
      onPointerDown={longPress.onPointerDown}
      onPointerMove={longPress.onPointerMove}
      onPointerUp={longPress.onPointerUp}
      onPointerCancel={longPress.onPointerCancel}
      onContextMenu={(event) => {
        event.preventDefault();
        if (longPress.claimContextMenu(event)) return;
        openActions();
      }}
      onClick={onSelect}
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
          {selected ? <span className="mobile-fold-list-active-dot" aria-hidden="true" /> : null}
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
}
