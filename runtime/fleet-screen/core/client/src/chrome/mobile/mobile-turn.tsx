import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ChevronGlyph } from "@fleet-console/ui/react";
import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import type { Objective, PersonHoldTarget } from "@fleet-console/protocol/features/objectives/shared/types";
import { livePersonHold } from "@fleet-console/protocol/features/objectives/shared/board-state";
import { commodoreSectionLabel } from "../../../../../features/commodore/client/commodore-list.js";
import { openAsks, readCommodore, subscribeCommodore } from "../../../../../features/commodore/client/commodore-state.js";
import { myTurnItems, type MyTurnSource } from "../../../../../features/objectives/client/my-turn.js";
import { liveObjectiveEntityState, objectiveEntityBadge } from "../../../../../features/objectives/client/objective-status-chip.js";
import {
  finishedObjectives, finishedObjectivesLoaded, finishedObjectivesRevision,
  loadFinishedObjectives, subscribeFinishedObjectivesStore,
} from "../../../../../features/objectives/client/objectives-state.js";
import { useOptionalActiveServerStore } from "../../runtime/screen-context.js";
import { useConsoleLocale, useT } from "../../i18n/index.js";
import "./mobile-turn.css";

const tabs = ["turn", "running", "done", "all"] as const;
type Filter = typeof tabs[number];
const labels = {
  ko: {
    turn: "내 차례", running: "진행 중", done: "완료", all: "전체", count: (n: number) => `내 차례 ${n}건`,
    find: "사령관이나 목표 찾기", ready: "지금 답할 일이 없습니다.", none: "해당하는 항목이 없습니다.",
    ask: "답할 질문", criteria: "기준 승인", review: "완료 검토", followup: "후속 검토", close: "닫기", list: "대화와 목표",
  },
  en: {
    turn: "My turn", running: "Running", done: "Done", all: "All", count: (n: number) => `My turn · ${n}`,
    find: "Find a Commodore or objective", ready: "You’re all caught up.", none: "No matching items.",
    ask: "Question", criteria: "Approve criteria", review: "Review", followup: "Follow-up", close: "Close", list: "Chats and objectives",
  },
};

export function goalTitle(title: string, owner: string) {
  const prefix = owner + " · ";
  return title.startsWith(prefix) ? title.slice(prefix.length).trim() || title : title;
}

interface Props {
  readonly owners: readonly ConsoleCommodoreSummary[];
  readonly goals: readonly Objective[];
  readonly open: boolean;
  readonly show: () => void;
  readonly close: () => void;
  readonly onRoom: (id: string, askId?: string) => void;
  readonly onGoal: (id: string, target?: PersonHoldTarget) => void;
}

// Compare the memoized ask lists rather than subscribing the whole chat to every token.
function useTurnSources(owners: Props["owners"], goals: Props["goals"]) {
  const server = useOptionalActiveServerStore();
  const revision = useSyncExternalStore(subscribeFinishedObjectivesStore, () => finishedObjectivesRevision(server));
  useEffect(() => {
    for (const { commodoreId } of owners) {
      if (!finishedObjectivesLoaded(commodoreId, server)) loadFinishedObjectives(commodoreId, server);
    }
  }, [owners, server]);
  const read = useMemo(() => {
    const grouped = new Map<string, Objective[]>();
    for (const goal of goals) {
      const list = grouped.get(goal.commodoreId) ?? [];
      list.push(goal);
      grouped.set(goal.commodoreId, list);
    }
    let cached: MyTurnSource[] | undefined;
    return () => {
      if (cached?.every(source =>
        source.asks === openAsks(source.commodoreId, server)
        && source.active === readCommodore(source.commodoreId, server).view?.active
      )) return cached;
      cached = owners.map(({ commodoreId }) => ({
        commodoreId, active: readCommodore(commodoreId, server).view?.active,
        asks: openAsks(commodoreId, server), objectives: grouped.get(commodoreId) ?? [],
        finished: finishedObjectives(commodoreId, server),
      }));
      return cached;
    };
  }, [goals, owners, revision, server]);
  return useSyncExternalStore(subscribeCommodore, read);
}

export function MobileTurn({ owners, goals, open, show, close, onRoom, onGoal }: Props) {
  const language = useConsoleLocale();
  const copy = labels[language];
  const t = useT();
  const sources = useTurnSources(owners, goals);
  const items = useMemo(() => myTurnItems(sources), [sources]);
  const [filter, setFilter] = useState<Filter>("turn");
  const [query, setQuery] = useState("");
  const heading = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const results = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current;
    if (open) el?.showModal();
    else el?.close();
  }, [open]);
  useLayoutEffect(() => { if (results.current) results.current.scrollTop = 0; }, [filter, query]);

  const names = new Map(owners.map(owner => [owner.commodoreId, commodoreSectionLabel(owner, t("mobile.commodore"))]));
  const lookup = (id: string) => names.get(id) ?? t("mobile.commodore");
  const rows = () => {
    const needle = query.trim().toLocaleLowerCase();
    const matches = (...parts: string[]) => parts.join(" ").toLocaleLowerCase().includes(needle);
    const options: { id: string; label: string; title: string; select: () => void }[] = [];
    if (filter === "turn") {
      for (const item of items) {
        const owner = lookup(item.commodoreId);
        const title = item.kind === "ask" ? item.ask.questions[0]?.text || item.ask.reason : goalTitle(item.objective.title, owner);
        if (!matches(owner, title, copy[item.kind])) continue;
        options.push({
          id: item.key, title, label: owner + " · " + copy[item.kind],
          select: () => item.kind === "ask" ? onRoom(item.commodoreId, item.ask.id) : onGoal(item.objective.id, item.kind),
        });
      }
    } else {
      if (filter === "all") {
        for (const [id, name] of names) {
          if (matches(name)) options.push({ id: "room:" + id, label: t("mobile.commodore"), title: name, select: () => onRoom(id) });
        }
      }
      // Prefer the live board when an objective is restored before its archive cache refreshes.
      const byId = new Map(goals.map(goal => [goal.id, goal]));
      if (filter !== "running") {
        for (const source of sources) {
          for (const goal of source.finished ?? []) {
            if (goal.done && !byId.has(goal.id)) byId.set(goal.id, goal);
          }
        }
      }
      const all = Array.from(byId.values());
      const list = filter === "done" ? all.filter(g => g.done).sort((a, b) => b.done!.at - a.done!.at) : all;
      const format = new Intl.DateTimeFormat(language, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
      for (const goal of list) {
        const owner = lookup(goal.commodoreId);
        const status = liveObjectiveEntityState(goal);
        if (goal.removed || (filter === "running" && status !== "running") || !matches(owner, goal.title)) continue;
        const state = livePersonHold(goal, "criteria") ? copy.criteria : objectiveEntityBadge(goal, status, language).badge ?? t("mobile.fresh");
        const date = goal.done ? " · " + format.format(goal.done.at) : "";
        options.push({ id: "goal:" + goal.id, title: goalTitle(goal.title, owner), label: owner + " · " + state + date, select: () => onGoal(goal.id) });
      }
    }
    return options.length ? options.map(row => (
      <button type="button" className="mobile-turn-row" key={row.id} onClick={row.select}>
        <small>{row.label}</small>{row.title}
      </button>
    )) : <p role="status">{filter === "turn" && !needle ? copy.ready : copy.none}</p>;
  };

  return <>
    <button type="button" className="mobile-turn-open" aria-haspopup="dialog" onClick={() => {
      setQuery(""); setFilter(items.length ? "turn" : "all"); show();
    }}>
      {items.length > 0 && <span aria-live="polite">{copy.count(items.length)}</span>}
      <span>{copy.list}<ChevronGlyph direction="right" /></span>
    </button>
    <dialog className="mobile-turn" ref={dialog} aria-labelledby={heading}
      onCancel={event => { event.preventDefault(); close(); }}
      onClick={event => { if (event.target === event.currentTarget) close(); }}>
      {open && <div className="mobile-turn-body">
        <header><h2 id={heading}>{copy.list}</h2><button type="button" onClick={close}>{copy.close}</button></header>
        <input type="search" aria-label={copy.find} placeholder={copy.find} value={query} onChange={event => {
          const value = event.currentTarget.value;
          if (!query && value && filter === "turn") setFilter("all");
          setQuery(value);
        }} />
        <div className="mobile-turn-filters">
          {tabs.map(tab => <button key={tab} type="button" aria-pressed={filter === tab} onClick={() => setFilter(tab)}>{copy[tab]}</button>)}
        </div>
        <div className="mobile-turn-results" ref={results}>{rows()}</div>
      </div>}
    </dialog>
  </>;
}
