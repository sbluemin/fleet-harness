import { mobileObjectiveMode } from "./mobile-objective-label.js";
import { SwarmGlyph } from "../../../../../features/objectives/client/swarm-glyph.js";
import { type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { resolveLocalizedText } from "@fleet-console/i18n/translate";
import { livePersonHold } from "@fleet-console/protocol/features/objectives/shared/board-state";

import { ObjectiveStatusIcon } from "../../../../../features/execution/client/components/objective-status-icon.js";
import { resolveObjectiveActivity, resolveObjectiveMarkVisual } from "../../../../../features/execution/client/objective-activity.js";
import { getIdleArrivalIds, subscribeIdleArrival } from "../../../../../features/execution/client/objective-marks.js";
import { openApprovalList } from "../../../../../features/execution/client/approval/store.js";
import { commodoreSectionLabel, selectMobileCommodore } from "../../../../../features/commodore/client/commodore-list.js";
import { loadCommodore, openAsks, readCommodore, subscribeCommodore } from "../../../../../features/commodore/client/commodore-state.js";
import { useAdmiralSettled } from "../../../../../features/admiral/client/admiral-state.js";
import { myTurnItems, type MyTurnSource } from "../../../../../features/objectives/client/my-turn.js";
import { liveObjectiveEntityState, objectiveEntityBadge } from "../../../../../features/objectives/client/objective-status-chip.js";
import {
  finishedObjectives,
  finishedObjectivesLoaded,
  finishedObjectivesRevision,
  loadFinishedObjectives,
  openObjectiveOnPhone,
  subscribeFinishedObjectivesStore,
} from "../../../../../features/objectives/client/objectives-state.js";

import { useConsoleLocale, useT } from "../../i18n/index.js";
import { navigateConsoleRoute } from "../../integration/console-location.js";
import { focusObjective } from "../../integration/store.js";
import { fleetObjectives } from "../../integration/fleet-read.js";
import { getServerConsoleState } from "../../integration/store.js";
import { MachineScope } from "../../runtime/machine-scope.js";
import type { ServerStore } from "../../runtime/server-store.js";
import { MachineChip } from "../components/machine-chip.js";
import { AttentionReason, useMobileAttentionRows } from "./mobile-attention.js";
import { pushBackLayer } from "./mobile-back.js";
import { useEachMachine, useFleetClusterIndexes, useFleetCommodores } from "./mobile-fleet.js";
import { MobileMarkedRow } from "./mobile-row-mark.js";
import { useRailEntries } from "../pane/pane-registry.js";
import { useClaimMobileBar } from "./mobile-bar-context.js";
import { attentionMovesFirst, entryIconOf } from "./mobile-destinations.js";
import { MobileIcon } from "./mobile-icons.js";
import { getViewedCommodoreId, getViewedTheaterId } from "../../integration/viewed-theater.js";
import {
  consumeMobileReturnDestination,
  getMobileDestination,
  openMobilePluginDestination,
  setMobileDestination,
  setMobileReturnDestination,
} from "./mobile-store.js";
import "./mobile-tools-search.css";

const FILTER_TABS = ["turn", "running", "done", "all"] as const;
type FilterTab = typeof FILTER_TABS[number];

const FILTER_COPY = {
  ko: {
    turn: "내 차례",
    running: "진행 중",
    done: "완료",
    all: "전체",
    find: "사령관이나 목표 찾기",
    ready: "지금 답할 일이 없습니다.",
    none: "해당하는 항목이 없습니다.",
    ask: "답할 질문",
    criteria: "기준 승인",
    review: "완료 검토",
    followup: "후속 검토",
    fresh: "시작 전",
  },
  en: {
    turn: "My turn",
    running: "Running",
    done: "Done",
    all: "All",
    find: "Find a Commodore or objective",
    ready: "You're all caught up.",
    none: "No matching items.",
    ask: "Question",
    criteria: "Approve criteria",
    review: "Review",
    followup: "Follow-up",
    fresh: "Not started",
  },
} as const;

function stripOwnerPrefix(title: string, owner: string): string {
  const prefix = `${owner} · `;
  return title.startsWith(prefix) ? title.slice(prefix.length).trim() || title : title;
}

/** 답과 이동이 갈 머신을 함께 든다. */
type FleetTurnSource = MyTurnSource & { readonly server: ServerStore };

const NO_IDS: ReadonlySet<string> = new Set();
const finishedRevisionOf = (server: ServerStore): number => finishedObjectivesRevision(server);

/**
 * S-35 「확인 필요 / 내 차례」 전체 화면 — 0.31.0 목록 문법 위에 #4021 거르기(내 차례 · 진행 중 · 완료 · 전체)와
 * 검색, 사령관 질문 바로 답하기(#4011)를 결합한다.
 */
export function MobileAttentionScreen({ embedded = false }: { readonly embedded?: boolean } = {}) {
  const t = useT();
  const locale = useConsoleLocale();
  const lang = locale === "ko" ? "ko" : "en";
  const copy = FILTER_COPY[lang];
  const rows = useMobileAttentionRows();
  const bindings = useRailEntries();
  const clusterIndexes = useFleetClusterIndexes();
  const owners = useFleetCommodores();
  const goals = fleetObjectives.use();
  const admiralSnap = useAdmiralSettled();
  const idleArrivals = useEachMachine(subscribeIdleArrival, getIdleArrivalIds);

  const [filter, setFilter] = useState<FilterTab>("turn");
  const [query, setQuery] = useState("");

  useEffect(() => {
    for (const { server, item: owner } of owners) {
      if (!readCommodore(owner.commodoreId, server).view) void loadCommodore(owner.commodoreId, false, server);
      if (!finishedObjectivesLoaded(owner.commodoreId, server)) loadFinishedObjectives(owner.commodoreId, server);
    }
  }, [owners]);

  const finishedRev = useEachMachine(subscribeFinishedObjectivesStore, finishedRevisionOf);
  const commodoreRev = useSyncExternalStore(
    subscribeCommodore,
    () => owners.map(({ server, item: o }) => `${o.commodoreId}:${openAsks(o.commodoreId, server).length}:${readCommodore(o.commodoreId, server).view?.run.phase ?? ""}`).join("|"),
    () => "",
  );

  const sources = useMemo<readonly FleetTurnSource[]>(() => {
    void finishedRev;
    void commodoreRev;
    const byOwner = new Map<string, typeof goals[number]["item"][]>();
    for (const { item: goal } of goals) {
      const list = byOwner.get(goal.commodoreId) ?? [];
      list.push(goal);
      byOwner.set(goal.commodoreId, list);
    }
    const admiralAsksByOwner = new Map<string, ReturnType<typeof openAsks>[number][]>();
    for (const del of admiralSnap.state?.delegations ?? []) {
      if (!del.openAsks?.length) continue;
      const list = admiralAsksByOwner.get(del.commodoreId) ?? [];
      for (const ask of del.openAsks) {
        list.push({
          id: ask.id,
          at: del.updatedAt ?? del.createdAt ?? 0,
          reason: ask.reason,
          objectiveId: ask.objectiveId,
          admiralDelegationId: del.id,
          questions: ask.questions,
        } as ReturnType<typeof openAsks>[number]);
      }
      admiralAsksByOwner.set(del.commodoreId, list);
    }
    return owners.map(({ server, item: owner }) => {
      const liveAsks = openAsks(owner.commodoreId, server);
      const extraAsks = admiralAsksByOwner.get(owner.commodoreId) ?? [];
      const asks = liveAsks.length > 0 ? liveAsks : extraAsks;
      return {
        server,
        commodoreId: owner.commodoreId,
        active: readCommodore(owner.commodoreId, server).view?.active,
        asks,
        objectives: byOwner.get(owner.commodoreId) ?? [],
        finished: finishedObjectives(owner.commodoreId, server),
      };
    });
  }, [owners, goals, admiralSnap.state?.delegations, finishedRev, commodoreRev]);

  const turnItems = useMemo(() => myTurnItems(sources), [sources]);

  const handleBack = () => {
    const returnTo = consumeMobileReturnDestination();
    setMobileDestination(returnTo ?? { kind: "home" });
  };
  const backRef = useRef(handleBack);
  backRef.current = handleBack;

  const sourceName = (entryId: string): string | null => {
    const entry = bindings.find((binding) => binding.entry.id === entryId)?.entry;
    return entry ? resolveLocalizedText(entry.mobile?.destination?.label ?? entry.title, locale) : null;
  };
  useClaimMobileBar(embedded
    ? { variant: "centered", title: t("mobile.home.attention"), leading: "menu", round: true }
    : { variant: "centered", title: t("mobile.home.attention"), leading: "back", round: true, onBack: handleBack });
  useEffect(() => (embedded ? undefined : pushBackLayer(() => backRef.current())), [embedded]);
  useEffect(() => () => {
    if (!embedded && getMobileDestination().kind !== "attention") setMobileReturnDestination(null);
  }, [embedded]);

  const ownerNames = useMemo(
    () => new Map(owners.map(({ item: owner }) => [owner.commodoreId, commodoreSectionLabel(owner, t("sidebar.commodore.fallback"))])),
    [owners, t],
  );
  const ownerServers = useMemo(() => new Map(owners.map(({ server, item }) => [item.commodoreId, server])), [owners]);
  const serverOf = (commodoreId: string): ServerStore | null => ownerServers.get(commodoreId) ?? null;
  const lookupOwner = (id: string) => ownerNames.get(id) ?? t("sidebar.commodore.fallback");
  const needle = query.trim().toLocaleLowerCase();
  const matches = (...parts: string[]) => !needle || parts.join(" ").toLocaleLowerCase().includes(needle);

  const openCommodoreAsk = (commodoreId: string, askId?: string) => {
    setMobileReturnDestination(null);
    selectMobileCommodore(commodoreId);
    setMobileDestination({
      kind: "plugin",
      entryId: "commodore",
      params: askId ? { commodoreId, ask: askId } : { commodoreId },
    });
    navigateConsoleRoute("/objectives");
  };

  const openGoal = (objectiveId: string, theaterId: string | undefined, server: ServerStore | null) => {
    setMobileReturnDestination(null);
    openObjectiveOnPhone(objectiveId, theaterId, server);
  };

  const filteredList = useMemo(() => {
    if (filter === "turn") return [];
    const options: { readonly id: string; readonly label: string; readonly title: ReactNode; readonly server: ServerStore | null; readonly onOpen: () => void }[] = [];
    if (filter === "all") {
      for (const [id, name] of ownerNames) {
        if (matches(name)) {
          options.push({
            id: `room:${id}`,
            label: t("sidebar.commodore.fallback"),
            title: name,
            server: serverOf(id),
            onOpen: () => openCommodoreAsk(id),
          });
        }
      }
    }
    const byId = new Map(goals.map(({ item: goal }) => [goal.id, goal]));
    if (filter !== "running") {
      for (const source of sources) {
        for (const goal of source.finished ?? []) {
          if (goal.done && !byId.has(goal.id)) byId.set(goal.id, goal);
        }
      }
    }
    const all = Array.from(byId.values());
    const list = filter === "done"
      ? all.filter((g) => g.done).sort((a, b) => (b.done?.at ?? 0) - (a.done?.at ?? 0))
      : all;
    const format = new Intl.DateTimeFormat(lang, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    for (const goal of list) {
      if (goal.removed) continue;
      const ownerName = lookupOwner(goal.commodoreId);
      const status = liveObjectiveEntityState(goal);
      if (filter === "running" && status !== "running") continue;
      if (!matches(ownerName, goal.title)) continue;
      const badge = livePersonHold(goal, "criteria")
        ? copy.criteria
        : objectiveEntityBadge(goal, status, lang).badge ?? copy.fresh;
      const date = goal.done ? ` · ${format.format(goal.done.at)}` : "";
      options.push({
        id: `goal:${goal.id}`,
        label: `${ownerName} · ${badge}${date}`,
        title: <><SwarmGlyph mode={goal.executionMode} />{stripOwnerPrefix(goal.title, ownerName)}</>,
        server: serverOf(goal.commodoreId),
        onOpen: () => openGoal(goal.id, goal.theaterId, serverOf(goal.commodoreId)),
      });
    }
    return options;
  }, [filter, ownerNames, ownerServers, goals, sources, needle, lang, copy, t]);

  const nonPluginAttentionRows = rows.filter((row) => row.kind !== "plugin" && matches(
    row.kind === "objectiveRecord" ? row.objectiveRecord.title : row.title,
  ));

  return (
    <section className="mobile-attention-screen is-glass-list">
      <div className="mobile-attention-controls">
        <div className="mobile-attention-search">
          <MobileIcon name="search" size={16} />
          <input
            type="search"
            value={query}
            placeholder={copy.find}
            aria-label={copy.find}
            onChange={(event) => {
              const next = event.currentTarget.value;
              if (!query && next && filter === "turn") setFilter("all");
              setQuery(next);
            }}
          />
        </div>
        <div className="mobile-attention-filters" role="tablist" aria-label={copy.turn}>
          {FILTER_TABS.map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={filter === tab}
              className={`mobile-attention-filter${filter === tab ? " is-active" : ""}`}
              onClick={() => setFilter(tab)}
            >
              {copy[tab]}
              {tab === "turn" && turnItems.length > 0 ? <span className="mobile-attention-filter-count">{turnItems.length}</span> : null}
            </button>
          ))}
        </div>
      </div>

      {filter === "turn" ? (
        turnItems.length === 0 && nonPluginAttentionRows.length === 0 && rows.length === 0 ? (
          <p className="mobile-attention-empty">{needle ? copy.none : copy.ready}</p>
        ) : (
          <>
            <div className="mobile-group">
              {turnItems.filter((item) => {
                const ownerName = lookupOwner(item.commodoreId);
                const title = item.kind === "ask"
                  ? item.ask.questions[0]?.text || item.ask.reason
                  : stripOwnerPrefix(item.objective.title, ownerName);
                return matches(ownerName, title, copy[item.kind]);
              }).map((item) => {
                const ownerName = lookupOwner(item.commodoreId);
                const title = item.kind === "ask"
                  ? item.ask.questions[0]?.text || item.ask.reason
                  : stripOwnerPrefix(item.objective.title, ownerName);
                return (
                  <button
                    key={item.key}
                    type="button"
                    data-press="r1"
                    className="mobile-group-row is-two"
                    onClick={() => (
                      item.kind === "ask"
                        ? openCommodoreAsk(item.commodoreId, item.ask.id)
                        : openGoal(item.objective.id, item.objective.theaterId, serverOf(item.commodoreId))
                    )}
                  >
                    {item.kind === "ask" ? (
                      <span className="mobile-group-row-icon" aria-hidden="true"><MobileIcon name="chat" size={18} /></span>
                    ) : null}
                    <span className="mobile-group-row-copy">
                      {item.kind !== "ask" ? <SwarmGlyph mode={item.objective.executionMode} /> : null}{title}
                      <small className="is-awaiting">{`${ownerName} · ${copy[item.kind]}`} <MachineChip server={serverOf(item.commodoreId)} /></small>
                    </span>
                    <MobileIcon name="right" size={16} className="mobile-home-chip-caret" />
                  </button>
                );
              })}
              {nonPluginAttentionRows.map((row) => {
                const clusterIndex = row.server ? clusterIndexes.get(row.server) : undefined;
                const mark = row.kind === "objectiveRecord" ? clusterIndex?.rowOf.get(row.objectiveRecord.id) : undefined;
                return (
                  <MachineScope key={row.key} machine={row.server}>
                  <MobileMarkedRow mark={mark?.cluster.row?.mark}>
                    {row.kind === "objectiveRecord" ? (
                      <button
                        type="button"
                        data-press="r1"
                        className="mobile-group-row is-two"
                        onClick={() => {
                          setMobileReturnDestination(null);
                          setMobileDestination({ kind: "home" });
                          navigateConsoleRoute("/objectives");
                          focusObjective(row.objectiveRecord.id);
                        }}
                      >
                        <ObjectiveStatusIcon
                          objectiveRecord={row.objectiveRecord}
                          status={resolveObjectiveMarkVisual({
                            activity: resolveObjectiveActivity(row.objectiveRecord, getServerConsoleState(row.server).objectiveRecordRuntime),
                            objectiveId: row.objectiveRecord.id,
                            idleArrivalIds: idleArrivals.find(({ server }) => server === row.server)?.value ?? NO_IDS,
                          })}
                          size={28}
                          decorative
                        />
                        <span className="mobile-group-row-copy">
                          <SwarmGlyph mode={clusterIndex && mobileObjectiveMode(clusterIndex, row.objectiveRecord.id)} />{row.objectiveRecord.title}
                          <small className="is-awaiting"><AttentionReason row={row} /> <MachineChip server={row.server} /></small>
                        </span>
                      </button>
                    ) : row.kind === "approval" ? (
                      <button
                        type="button"
                        data-press="r1"
                        className="mobile-group-row is-two"
                        onClick={() => {
                          setMobileReturnDestination(null);
                          openApprovalList();
                        }}
                      >
                        <span className="mobile-attention-approval-icon" aria-hidden="true"><MobileIcon name="spark" size={16} /></span>
                        <span className="mobile-group-row-copy">
                          {row.title}
                          <small className="is-awaiting"><AttentionReason row={row} /> <MachineChip server={row.server} /></small>
                        </span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        data-press="r1"
                        className="mobile-group-row is-two"
                        onClick={() => {
                          setMobileReturnDestination(null);
                          if (attentionMovesFirst(bindings, row.entryId)) {
                            openMobilePluginDestination(row.entryId, getViewedTheaterId(), getViewedCommodoreId());
                            navigateConsoleRoute("/objectives");
                          }
                          row.item.open();
                        }}
                      >
                        <span className="mobile-group-row-icon" aria-hidden="true">{entryIconOf(bindings, row.entryId)}</span>
                        <span className="mobile-group-row-copy">
                          <SwarmGlyph mode={row.clusterId ? clusterIndex?.layouts.get(row.clusterId)?.cluster.executionMode : undefined} />{row.item.title}
                          <small className="is-awaiting"><AttentionReason row={row} /> <MachineChip server={row.server} /></small>
                        </span>
                        {sourceName(row.entryId) ? <span className="mobile-group-row-value">{sourceName(row.entryId)}</span> : null}
                      </button>
                    )}
                  </MobileMarkedRow>
                  </MachineScope>
                );
              })}
            </div>
            <p className="mobile-secnote">{t("mobile.attention.note")}</p>
          </>
        )
      ) : filteredList.length === 0 ? (
        <p className="mobile-attention-empty">{copy.none}</p>
      ) : (
        <div className="mobile-group">
          {filteredList.map((row) => (
            <button key={row.id} type="button" data-press="r1" className="mobile-group-row is-two" onClick={row.onOpen}>
              <span className="mobile-group-row-copy">
                {row.title}
                <small>{row.label} <MachineChip server={row.server} /></small>
              </span>
              <MobileIcon name="right" size={16} className="mobile-home-chip-caret" />
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
