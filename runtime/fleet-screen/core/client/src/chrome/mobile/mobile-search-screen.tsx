import { SwarmGlyph } from "../../../../../features/objectives/client/swarm-glyph.js";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { commodoreSectionLabel, selectMobileCommodore } from "../../../../../features/commodore/client/commodore-list.js";
import { openTaskforce, TaskforceStack } from "../../../../../features/commodore/client/taskforce/taskforce.js";
import { taskforceT } from "../../../../../features/commodore/client/taskforce/i18n.js";
import { useFleetTaskforces } from "../../../../../features/commodore/client/taskforce/fleet-taskforces.js";
import { theaterFolderName, theaterLabelOf } from "../../../../../features/commodore/client/theater-owner.js";
import { KeyedAvatar } from "../../../../../features/commodore/client/avatars/avatars.js";
import { commodoreAvatarKey, objectiveRecordAvatarKey } from "@fleet-console/protocol/features/commodore/shared/avatars";
import { previewPlainText } from "@fleet-console/protocol/features/commodore/shared/last-message";
import { useConsoleLocale, useT } from "../../i18n/index.js";
import { focusObjective } from "../../integration/store.js";
import type { ServerStore } from "../../runtime/server-store.js";
import { MachineScope } from "../../runtime/machine-scope.js";
import { MachineChip } from "../components/machine-chip.js";
import { ArchiveRows, useArchiveRestore, useFleetArchive } from "./mobile-archive-screen.js";
import { pushBackLayer } from "./mobile-back.js";
import { useClaimMobileBar } from "./mobile-bar-context.js";
import { ConversationAvatar, ConversationRow, conversationStateWord, useFleetConversations } from "./mobile-conversation-row.js";
import { useFleetClusterIndexes, useFleetCommodores } from "./mobile-fleet.js";
import { MobileIcon } from "./mobile-icons.js";
import {
  getMobileDestination,
  setMobileDestination,
  setMobileListTheater,
  setMobileReturnDestination,
  type MobileDestination,
} from "./mobile-store.js";
import "./mobile-tools-search.css";

type SearchKind = "all" | "commodore" | "conversation" | "archived";
const KINDS: readonly SearchKind[] = ["all", "commodore", "conversation", "archived"];
const RECENT_LIMIT = 8;

/** 목적지 객체에 검색어·갈래를 붙여 ‹로 돌아왔을 때만 되살리고, 새로 열면 비어 있게 한다. */
const searchStateByDest = new WeakMap<MobileDestination, { readonly query: string; readonly kind: SearchKind }>();
const archiveSearchByDest = new WeakMap<MobileDestination, string>();

interface RecentCardItem {
  readonly server: ServerStore;
  readonly key: string;
  readonly title: ReactNode;
  readonly meta: string;
  readonly timestamp: number;
  readonly avatar: ReactNode;
  readonly run: () => void;
}

/**
 * 통합 검색(첨부 4) — 위에는 실제 최근 항목 가로 카드, 아래에는 떠 있는 검색 입력칸과 원형 닫기 단추를 둔다.
 * 사령관·TaskForce·진행/미시작 목표·보관된 목표를 한곳에서 찾고 실제 대상으로 연다.
 * `scope="archive"`는 보관함 화면의 🔍가 여는 보관함 안 검색이다 — 보관한 작업 제목만 찾고 하단 검색 바를 공유한다.
 */
export function MobileSearchScreen({
  scope,
  embedded = false,
  active = true,
  onBack,
}: {
  readonly scope?: "archive";
  readonly embedded?: boolean;
  readonly active?: boolean;
  readonly onBack: () => void;
}) {
  return scope === "archive"
    ? <ArchiveSearch embedded={embedded} active={active} onBack={onBack} />
    : <ConversationSearch embedded={embedded} onBack={onBack} />;
}

function ConversationSearch({
  embedded,
  onBack,
}: {
  readonly embedded: boolean;
  readonly onBack: () => void;
}) {
  const t = useT();
  const taskforceLabel = taskforceT(useConsoleLocale())("taskforce.title");
  const [query, setQueryState] = useState(() => searchStateByDest.get(getMobileDestination())?.query ?? "");
  const [kind, setKindState] = useState<SearchKind>(() => searchStateByDest.get(getMobileDestination())?.kind ?? "all");
  const persistSearch = (nextQuery: string, nextKind: SearchKind) => {
    const current = getMobileDestination();
    if (current.kind === "search" && current.scope !== "archive") searchStateByDest.set(current, { query: nextQuery, kind: nextKind });
  };
  const setQuery = (next: string) => { persistSearch(next, kind); setQueryState(next); };
  const setKind = (next: SearchKind) => { persistSearch(query, next); setKindState(next); };
  const inputRef = useRef<HTMLInputElement>(null);
  const commodores = useFleetCommodores();
  const taskforces = useFleetTaskforces();
  const conversations = useFleetConversations();
  const clusterIndexes = useFleetClusterIndexes();
  const archive = useFleetArchive();
  const { busy, restored, restore } = useArchiveRestore();

  const handleClose = () => {
    onBack();
  };
  const closeRef = useRef(handleClose);
  closeRef.current = handleClose;

  // 이 화면이 하단 검색 바·닫기를 직접 그린다 — 호스트 상단 막대는 숨기고 하드웨어 뒤로도 같은 복귀 경로를 쓴다.
  // 2분할 임베드 모드에서는 상단 좌측 글래스 드로어(=)와 제목을 유지하고 하단 탭 위에 검색 독을 띄운다.
  useClaimMobileBar(embedded
    ? { variant: "centered", title: t("mobile.home.search"), leading: "menu", round: true }
    : { variant: "centered", title: "", leading: "back", onBack: handleClose, hidden: true });
  useEffect(() => (embedded ? undefined : pushBackLayer(() => closeRef.current())), [embedded]);

  const fallbackCommodore = t("sidebar.commodore.fallback");
  const commodoreNameById = useMemo(
    () => new Map(commodores.map(({ item: commodore }) => [commodore.commodoreId, commodoreSectionLabel(commodore, fallbackCommodore)] as const)),
    [commodores, fallbackCommodore],
  );

  const rememberReturn = () => {
    if (!embedded) {
      const current = getMobileDestination();
      searchStateByDest.set(current, { query, kind });
      setMobileReturnDestination(current);
    }
  };

  const openCommodoreFromSearch = (commodore: (typeof commodores)[number]["item"]) => {
    rememberReturn();
    selectMobileCommodore(commodore.commodoreId);
    const home = commodore.theaters.find((theater) => theater.status === "available")?.theaterId ?? null;
    setMobileListTheater(home ? { commodoreId: commodore.commodoreId, theaterId: home } : null);
    setMobileDestination({ kind: "plugin", entryId: "commodore", params: { commodoreId: commodore.commodoreId } });
  };

  const openConversation = (objectiveId: string) => {
    rememberReturn();
    setMobileDestination({ kind: "home" });
    focusObjective(objectiveId);
  };

  const needle = query.trim().toLowerCase();
  const { foundCommodores, messageMatches } = useMemo(() => {
    const foundCommodores: (typeof commodores)[number][] = [];
    const messageMatches: { row: (typeof commodores)[number]; preview: ReactNode }[] = [];
    if (kind !== "all" && kind !== "commodore") return { foundCommodores, messageMatches };

    // 대소문자가 달라도 원문의 위치와 길이로 강조한다. 이름·작전 구역으로 찾은 방은 중복하지 않는다.
    const pattern = needle && new RegExp(query.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");
    for (const row of commodores) {
      const commodore = row.item;
      if (!pattern || commodoreSectionLabel(commodore, fallbackCommodore).toLowerCase().includes(needle)
        || commodore.theaters.some((theater) => theater.label.toLowerCase().includes(needle))) {
        foundCommodores.push(row);
        continue;
      }
      const text = commodore.last?.text;
      if (!text) continue;
      const match = pattern.exec(text);
      if (!match) continue;
      messageMatches.push({
        row,
        preview: (
          <span className="mobile-search-message">
            <span>{text.slice(0, match.index)}</span>
            <mark>{match[0]}</mark>
            <span>{text.slice(match.index + match[0].length)}</span>
          </span>
        ),
      });
    }
    return { foundCommodores, messageMatches };
  }, [commodores, fallbackCommodore, kind, needle, query]);

  const foundTaskforces = useMemo(() => (kind !== "all" && kind !== "commodore") ? [] : taskforces.filter((tf) => {
    if (needle === "") return true;
    return tf.name.toLowerCase().includes(needle) || (tf.topic?.toLowerCase().includes(needle) ?? false);
  }), [kind, needle, taskforces]);

  const found = useMemo(() => (kind !== "all" && kind !== "conversation") ? [] : conversations
    .filter(({ item: conversation }) => {
      if (needle === "") return true;
      if (conversation.objectiveRecord.title.toLowerCase().includes(needle)) return true;
      const owner = conversation.objectiveRecord.commodoreId ? commodoreNameById.get(conversation.objectiveRecord.commodoreId) : undefined;
      return owner ? owner.toLowerCase().includes(needle) : false;
    })
    .sort((left, right) => right.item.objectiveRecord.ts.updatedAt - left.item.objectiveRecord.ts.updatedAt), [commodoreNameById, conversations, kind, needle]);

  const foundFresh = useMemo(() => (kind !== "all" && kind !== "conversation") ? [] : [...clusterIndexes].flatMap(([server, { clusters }]) => clusters.map((item) => ({ server, item }))).filter(({ item: cluster }) => {
    if (cluster.root || !cluster.row || cluster.row.commodore || cluster.row.glyph === "done") return false;
    if (needle === "") return true;
    if (cluster.title.toLowerCase().includes(needle)) return true;
    const owner = cluster.commodoreId ? commodoreNameById.get(cluster.commodoreId) : undefined;
    return owner ? owner.toLowerCase().includes(needle) : false;
  }), [clusterIndexes, commodoreNameById, kind, needle]);

  const archived = useMemo(() => (kind !== "all" && kind !== "archived") ? [] : archive.entries
    .filter(({ item: entry }) => !restored.has(entry.objectiveRecord.id) && (needle === "" || entry.objectiveRecord.title.toLowerCase().includes(needle))), [archive.entries, kind, needle, restored]);

  // 실제 진행·갱신된 대화와 사령관만 최근 카드로 모은다(없는 데이터나 가상 파일은 만들지 않는다).
  const recentItems = useMemo<readonly RecentCardItem[]>(() => {
    const items: RecentCardItem[] = [
      ...conversations.map(({ server, item: conversation }): RecentCardItem => ({
        key: `conv:${conversation.objectiveRecord.id}`,
        title: <><SwarmGlyph mode={conversation.executionMode} />{conversation.objectiveRecord.title}</>,
        server,
        meta: conversationStateWord(conversation.face, t),
        timestamp: conversation.objectiveRecord.ts.updatedAt,
        avatar: <ConversationAvatar conversation={conversation} size={34} />,
        run: () => openConversation(conversation.objectiveRecord.id),
      })),
      ...commodores.map(({ server, item: commodore }): RecentCardItem => ({
        key: `cmd:${commodore.commodoreId}`,
        title: commodoreSectionLabel(commodore, fallbackCommodore),
        server,
        meta: t("mobile.search.label.commodore"),
        timestamp: commodore.last?.at ?? 0,
        avatar: <KeyedAvatar avatarKey={commodoreAvatarKey(commodore.commodoreId)} role="commodore" state="idle" size={34} label="" decorative />,
        run: () => openCommodoreFromSearch(commodore),
      })),
    ];
    return items.sort((left, right) => right.timestamp - left.timestamp).slice(0, RECENT_LIMIT);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 여는 함수는 순수 스토어 전환이다.
  }, [commodores, conversations, fallbackCommodore, t]);

  const renderCommodore = ({ server, item: commodore }: (typeof commodores)[number], preview?: ReactNode) => {
    const name = commodoreSectionLabel(commodore, fallbackCommodore);
    const sub = preview ?? commodore.last?.text ?? (commodore.theaters.map((th) => th.label).join(" · ") || t("mobile.home.noMessage"));
    return (
      <button
        key={commodore.commodoreId}
        type="button"
        data-press="r1"
        className="mobile-conv-row"
        onClick={() => openCommodoreFromSearch(commodore)}
      >
        <span className="mobile-conv-row-av"><KeyedAvatar avatarKey={commodoreAvatarKey(commodore.commodoreId)} role="commodore" state="idle" size={52} label="" decorative /></span>
        <span className="mobile-conv-row-copy">
          <span className="mobile-conv-row-top">
            <span className="mobile-conv-row-title">{name}</span>
            <MachineChip server={server} />
            {preview ? <span className="mobile-conv-kind">{t("mobile.search.label.commodore")}</span> : null}
          </span>
          <span className="mobile-conv-row-sub">{sub}</span>
        </span>
      </button>
    );
  };

  const showRecent = needle === "" && kind === "all" && recentItems.length > 0;
  const hasAny = messageMatches.length > 0 || foundCommodores.length > 0 || foundTaskforces.length > 0 || found.length > 0 || foundFresh.length > 0 || archived.length > 0;

  return (
    <section className="mobile-search-screen is-bottom-search" aria-label={t("mobile.search.aria")}>
      <div className="mobile-search-scroll">
        {showRecent ? (
          <div className="mobile-search-recent">
            <h2 className="mobile-search-recent-heading">{t("mobile.search.recent")}</h2>
            <div className="mobile-search-recent-rail">
              {recentItems.map((item) => (
                <button key={item.key} type="button" data-press="r1" className="mobile-search-recent-card" onClick={item.run}>
                  <span className="mobile-search-recent-title">{item.title}</span>
                  <span className="mobile-search-recent-foot">
                    <span className="mobile-search-recent-av"><MachineScope machine={item.server}>{item.avatar}</MachineScope></span>
                    <span className="mobile-search-recent-meta">{item.meta} <MachineChip server={item.server} /></span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        ) : null}

        <div className="mobile-search-filters" role="group" aria-label={t("mobile.search.kindAria")}>
          {KINDS.map((item) => (
            <button type="button" key={item} data-press="r1" className={`mobile-conv-chip${kind === item ? " is-on" : ""}`} aria-pressed={kind === item} onClick={() => setKind(item)}>
              {t(`mobile.search.kind.${item}`)}
            </button>
          ))}
        </div>

        {foundCommodores.length > 0 || foundTaskforces.length > 0 ? (
          <>
            <div className="mobile-conv-section"><span>{t("mobile.search.kind.commodore")}</span></div>
            {foundCommodores.map((row) => renderCommodore(row))}
            {foundTaskforces.map((tf) => (
              <button
                key={tf.id}
                type="button"
                data-press="r1"
                className="mobile-conv-row"
                onClick={() => { rememberReturn(); openTaskforce(tf.id); }}
              >
                <span className="mobile-conv-row-av"><TaskforceStack members={tf.members} /></span>
                <span className="mobile-conv-row-copy">
                  <span className="mobile-conv-row-top">
                    <span className="mobile-conv-row-title">{tf.name}</span>
                    <span className="mobile-conv-kind">{taskforceLabel}</span>
                  </span>
                  <span className="mobile-conv-row-sub">{previewPlainText(tf.preview?.text ?? "") || tf.topic || t("mobile.home.noMessage")}</span>
                </span>
              </button>
            ))}
          </>
        ) : null}

        {messageMatches.length > 0 && (
          <>
            <div className="mobile-conv-section">
              <span>{t("mobile.search.recentMessages", { count: messageMatches.length })}</span>
            </div>
            {messageMatches.map(({ row, preview }) => renderCommodore(row, preview))}
          </>
        )}

        {found.length > 0 || foundFresh.length > 0 ? (
          <>
            <div className="mobile-conv-section"><span>{t("mobile.search.kind.conversation")}</span></div>
            {found.map(({ server, item: conversation }) => {
              const ownerLabel = conversation.objectiveRecord.commodoreId ? commodoreNameById.get(conversation.objectiveRecord.commodoreId) : undefined;
              const theaterLabel = theaterLabelOf(
                conversation.objectiveRecord.commodoreId,
                conversation.objectiveRecord.theaterId,
                theaterFolderName(typeof conversation.objectiveRecord.cwd === "string" ? conversation.objectiveRecord.cwd : null),
              );
              return (
                <MachineScope key={conversation.objectiveRecord.id} machine={server}>
                <ConversationRow
                  conversation={conversation}
                  trailing={<span className="mobile-conv-kind">{t(conversation.isCluster ? "mobile.search.label.cluster" : "mobile.search.label.conversation")}</span>}
                  sub={<>{[ownerLabel ?? theaterLabel, conversationStateWord(conversation.face, t)].filter(Boolean).join(" · ")} <MachineChip server={server} /></>}
                  onOpen={() => openConversation(conversation.objectiveRecord.id)}
                />
                </MachineScope>
              );
            })}
            {foundFresh.map(({ server, item: cluster }) => {
              const ownerLabel = cluster.commodoreId ? commodoreNameById.get(cluster.commodoreId) : undefined;
              return (
                <button
                  key={cluster.id}
                  type="button"
                  data-press="r1"
                  className="mobile-conv-row"
                  onClick={() => {
                    rememberReturn();
                    if (cluster.commodoreId) selectMobileCommodore(cluster.commodoreId);
                    cluster.open?.();
                  }}
                >
                  <span className="mobile-conv-row-av">
                    <KeyedAvatar avatarKey={objectiveRecordAvatarKey(cluster.avatarObjectiveId ?? cluster.id)} role="commander" state="fresh" size={52} label="" decorative />
                  </span>
                  <span className="mobile-conv-row-copy">
                    <span className="mobile-conv-row-top">
                      <span className="mobile-conv-row-title"><SwarmGlyph mode={cluster.executionMode} />{cluster.title}</span>
                    </span>
                    <span className="mobile-conv-row-sub">{[ownerLabel, t("mobile.search.state.fresh")].filter(Boolean).join(" · ")} <MachineChip server={server} /></span>
                  </span>
                </button>
              );
            })}
          </>
        ) : null}

        {archived.length > 0 ? (
          <>
            <div className="mobile-conv-section"><span>{t("mobile.search.kind.archived")}</span></div>
            <ArchiveRows entries={archived} restore={restore} busy={busy} />
          </>
        ) : null}

        {!hasAny ? <p className="mobile-conv-empty-note">{t("mobile.search.empty")}</p> : null}
      </div>

      <div className="mobile-search-dock">
        <label className="mobile-search-dock-field">
          <MobileIcon name="search" size={20} />
          <input
            ref={inputRef}
            autoFocus={!embedded}
            value={query}
            placeholder={t("mobile.search.placeholder")}
            aria-label={t("mobile.search.aria")}
            spellCheck={false}
            autoComplete="off"
            type="search"
            onChange={(event) => setQuery(event.target.value)}
          />
          {query.length > 0 ? (
            <button
              type="button"
              className="mobile-search-dock-clear"
              aria-label={t("mobile.sheet.clear")}
              onClick={() => { setQuery(""); inputRef.current?.focus(); }}
            >
              <MobileIcon name="x" size={14} />
            </button>
          ) : null}
        </label>
        {!embedded ? (
          <button type="button" data-press="r1" className="mobile-search-dock-close" onClick={handleClose} aria-label={t("mobile.sheet.close")}>
            <MobileIcon name="x" size={20} />
          </button>
        ) : null}
      </div>
    </section>
  );
}

/** 보관함 안 검색: 보관한 작업 제목에서 찾고 결과 행에서 바로 복원한다. 하단 검색 바는 통합 검색과 같은 첨부 4 문법이다. */
function ArchiveSearch({
  embedded,
  active,
  onBack,
}: {
  readonly embedded: boolean;
  readonly active: boolean;
  readonly onBack: () => void;
}) {
  const t = useT();
  const [query, setQueryState] = useState(() => archiveSearchByDest.get(getMobileDestination()) ?? "");
  const setQuery = (next: string) => {
    const current = getMobileDestination();
    if (current.kind === "search" && current.scope === "archive") archiveSearchByDest.set(current, next);
    setQueryState(next);
  };
  const inputRef = useRef<HTMLInputElement>(null);
  const archive = useFleetArchive();
  const { busy, restored, restore } = useArchiveRestore();
  const handleBack = () => {
    onBack();
  };
  const backRef = useRef(handleBack);
  backRef.current = handleBack;

  const archived = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return archive.entries.filter(({ item: entry }) => !restored.has(entry.objectiveRecord.id) && (needle === "" || entry.objectiveRecord.title.toLowerCase().includes(needle)));
  }, [archive.entries, query, restored]);

  useClaimMobileBar(embedded
    ? { variant: "centered", title: t("mobile.home.archive"), leading: "back", round: true, onBack: handleBack }
    : { variant: "centered", title: "", leading: "back", onBack: handleBack, hidden: true });
  useEffect(() => (active ? pushBackLayer(() => backRef.current()) : undefined), [active]);

  return (
    <section className="mobile-search-screen is-bottom-search" aria-label={t("mobile.search.ariaArchive")}>
      <div className="mobile-search-scroll">
        {!embedded ? <h1 className="mobile-search-recent-heading">{t("mobile.home.archive")}</h1> : null}
        {archived.length === 0 ? <p className="mobile-attention-empty">{t("mobile.search.emptyArchive")}</p> : <ArchiveRows entries={archived} restore={restore} busy={busy} />}
      </div>

      <div className="mobile-search-dock">
        <label className="mobile-search-dock-field">
          <MobileIcon name="search" size={20} />
          <input
            ref={inputRef}
            autoFocus
            value={query}
            placeholder={t("mobile.search.placeholderArchive")}
            aria-label={t("mobile.search.ariaArchive")}
            spellCheck={false}
            autoComplete="off"
            type="search"
            onChange={(event) => setQuery(event.target.value)}
          />
          {query.length > 0 ? (
            <button
              type="button"
              className="mobile-search-dock-clear"
              aria-label={t("mobile.sheet.clear")}
              onClick={() => { setQuery(""); inputRef.current?.focus(); }}
            >
              <MobileIcon name="x" size={14} />
            </button>
          ) : null}
        </label>
        {!embedded ? (
          <button type="button" data-press="r1" className="mobile-search-dock-close" onClick={handleBack} aria-label={t("mobile.sheet.close")}>
            <MobileIcon name="x" size={20} />
          </button>
        ) : null}
      </div>
    </section>
  );
}
