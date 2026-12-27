import { SwarmGlyph } from "../../../../features/objectives/client/swarm-glyph.js";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type RefObject } from "react";
import { useConsoleState } from "../hooks/use-store.js";
import {
  APPROVAL_CHANNEL,
  APPROVAL_LIST_ROUTE,
  type ApprovalSnapshot,
} from "@fleet-console/protocol/foundation/approval/contract";
import type { Objective } from "@fleet-console/protocol/features/objectives/shared/types";
import { ChevronGlyph } from "@fleet-console/ui/react";

import type { AdmiralDirectAsks } from "../../../../features/admiral/client/admiral-decision-dock.js";
import type { AdmiralLanguage } from "../../../../features/admiral/client/i18n.js";
import {
  commodoreListLoaded,
  readCommodoreList,
  subscribeCommodoreList,
  useCommodoreList,
  useCommodoreListFailed,
} from "../../../../features/commodore/client/commodore-list.js";
import {
  answerCommodoreAsk,
  commodoreRevision,
  loadCommodore,
  openAsks,
  readCommodore,
  subscribeCommodore,
  useCommodoreEnabled,
  useCommodoreExperimentKnown,
} from "../../../../features/commodore/client/commodore-state.js";
import { ApprovalCardFrame } from "../../../../features/execution/client/approval/cards.js";
import { ApprovalCard } from "../../../../features/execution/client/approval/panel.js";
import type { ApprovalItem } from "../../../../features/execution/client/approval/store.js";
import { livePersonHolds } from "../../../../features/objectives/client/board-commodore.js";
import { HandedFollowupCard } from "../../../../features/objectives/client/handed-followups.js";
import { HandedInboxDetail } from "../../../../features/objectives/client/handed-inbox.js";
import { isObjectiveBoardSettled, loadBoard, objectivesApi, useAllObjectives } from "../../../../features/objectives/client/objectives-state.js";
import { requestServer } from "../runtime/server-bucket.js";
import type { ServerStore } from "../runtime/server-store.js";

/** 이 채팅이 붙은 서버의 실시간 소식. */
export interface CompanionChatEvents {
  subscribe(channel: string, listener: (payload: unknown) => void): () => void;
  onReconnect(listener: () => void): () => void;
}

interface Loaded<T> {
  readonly items: readonly T[];
  /** 한 번이라도 받았는가. 받기 전의 빈 목록은 '없음'이 아니다. */
  readonly loaded: boolean;
}

/** 컴퓨터 사용과 사령관 설명 변경. 곧 끝나는 것부터 보인다. */
export function useCompanionApprovals(server: ServerStore, events: CompanionChatEvents): Loaded<ApprovalItem> & { readonly answered: (id: string) => void } {
  const [state, setState] = useState<Loaded<ApprovalItem>>({ items: [], loaded: false });
  useEffect(() => {
    let generation = 0;
    const apply = (payload: unknown): void => {
      const requests = (payload as Partial<ApprovalSnapshot> | null)?.requests;
      if (!Array.isArray(requests)) return;
      const items = requests.filter((item) => item.status === "pending")
        .map((item): ApprovalItem => ({ ...item, payload: item.payload as ApprovalItem["payload"] ?? {} }))
        .sort((a, b) => (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity) || a.createdAt - b.createdAt);
      setState({ items, loaded: true });
    };
    const read = async (): Promise<void> => {
      const current = ++generation;
      try {
        const response = await requestServer(`/api/v1/${APPROVAL_LIST_ROUTE}`, {
          method: "POST", headers: { "content-type": "application/json" }, body: "{}",
        }, server);
        const payload: unknown = response.ok ? await response.json() : null;
        // 읽는 사이 온 소식이 더 새롭다.
        if (current === generation) apply(payload);
      } catch {
        // 다음 소식이나 다시 연결될 때 받는다.
      }
    };
    const offs = [
      events.subscribe(APPROVAL_CHANNEL, (payload) => { generation += 1; apply(payload); }),
      events.onReconnect(() => void read()),
    ];
    void read();
    return () => {
      generation += 1;
      for (const off of offs) off();
    };
  }, [events, server]);
  return {
    ...state,
    answered: (id) => setState((current) => ({ ...current, items: current.items.filter((item) => item.id !== id) })),
  };
}

/** 승인마다 그 일을 요청한 사령관. 알 수 없으면 비운다. */
export function useApprovalOwners(items: readonly ApprovalItem[]): ReadonlyMap<string, string> {
  const objectives = useAllObjectives();
  const { objectiveRecords } = useConsoleState();
  return useMemo(() => new Map(items.flatMap(({ id, payload }) => {
    const { objectiveId, proposerId } = payload;
    const owner = typeof proposerId === "string" ? proposerId : typeof objectiveId !== "string" ? undefined
      : objectives.find((objective) => objective.id === objectiveId)?.commodoreId ?? objectiveRecords.find((record) => record.id === objectiveId)?.commodoreId;
    return owner ? [[id, owner] as const] : [];
  })), [items, objectiveRecords, objectives]);
}

function useCommodoreIds(): { readonly key: string; readonly loaded: boolean } {
  const key = useCommodoreList().map((row) => row.commodoreId).join("\n");
  const loaded = useSyncExternalStore(subscribeCommodoreList, () => commodoreListLoaded(), () => false);
  // 읽지 못한 목록은 비어 보여도 '없음'이 아니다.
  const failed = useCommodoreListFailed();
  return { key, loaded: loaded && !failed };
}

const idsOf = (key: string): readonly string[] => key ? key.split("\n") : [];

/** 사람이 직접 시킨 일의 질문. 제독이 맡긴 일의 질문과 겹치는 것은 답하는 자리가 하나로 합친다. */
export function useCompanionDirectAsks(): AdmiralDirectAsks {
  const { key, loaded: listLoaded } = useCommodoreIds();
  const enabled = useCommodoreEnabled();
  const known = useCommodoreExperimentKnown();
  const revision = useSyncExternalStore(subscribeCommodore, commodoreRevision, commodoreRevision);
  const objectives = useAllObjectives();
  useEffect(() => {
    if (enabled) for (const id of idsOf(key)) void loadCommodore(id).catch(() => undefined);
  }, [enabled, key]);
  return useMemo(() => {
    const ids = idsOf(key);
    const rows = new Map(readCommodoreList().map((row) => [row.commodoreId, row]));
    return {
      loaded: listLoaded && known && (!enabled || ids.every((id) => readCommodore(id).view)),
      items: ids.flatMap((commodoreId) => openAsks(commodoreId).map((ask) => ({
        commodoreId,
        commodoreAlias: rows.get(commodoreId)?.alias || rows.get(commodoreId)?.label || commodoreId.slice(0, 8),
        executionMode: objectives.find((objective) => objective.id === ask.objectiveId)?.executionMode,
        objectiveTitle: objectives.find((objective) => objective.id === ask.objectiveId)?.title ?? null,
        ask,
        answer: (answers) => answerCommodoreAsk(commodoreId, ask.id, answers),
      }))),
    };
    // `revision`이 사령관 저장소의 변화를 알린다.
  }, [enabled, key, known, listLoaded, objectives, revision]);
}

/** 사람에게 넘어온 목표. 오래 기다린 것부터 보인다. */
export function useCompanionReviews(): Loaded<Objective> {
  const { key, loaded: listLoaded } = useCommodoreIds();
  const objectives = useAllObjectives();
  useEffect(() => {
    const api = objectivesApi();
    if (api) for (const id of idsOf(key)) void loadBoard(api, id).catch(() => undefined);
  }, [key]);
  return useMemo(() => {
    const at = (objective: Objective): number => livePersonHolds(objective)[0]!.at;
    return {
      loaded: listLoaded && idsOf(key).every((id) => isObjectiveBoardSettled(id)),
      items: objectives.filter((objective) => livePersonHolds(objective).length > 0).sort((a, b) => at(a) - at(b)),
    };
  }, [key, listLoaded, objectives]);
}

const TEXT = {
  ko: { title: "확인할 일", approval: "승인", launch: "맡기기", review: "검토", waiting: "검토 대기", from: (name: string) => `사령관 ${name}`, reason: "넘긴 이유", open: "콘솔에서 자세히", openHint: "콘솔이 열리면 컴패니언은 닫혀요.", openHere: "자세히 보기", more: "아래에 내용이 더 있어요 ↓" },
  en: { title: "Waiting for you", approval: "Approval", launch: "Hand-off", review: "Review", waiting: "Review", from: (name: string) => `Commodore ${name}`, reason: "Why it's yours", open: "See details in Console", openHint: "Opening Console closes the companion.", openHere: "See details", more: "More below ↓" },
} as const;

/** 한 번에 하나만 편다. 나머지는 종류와 건수가 적힌 한 줄로 접힌다. */
type NoticeSection = "cards" | "launch" | "ask";

export interface CompanionNoticeFocus {
  readonly section: NoticeSection;
  /** 승인 요청이나 목표, 맡기기의 id. 질문은 답하는 자리가 스스로 찾아간다. */
  readonly id: string;
  readonly nonce: number;
}

/** 이보다 낮게 남은 대화는 읽을 수 없는 띠로만 보인다. */
const MIN_CONVERSATION_PX = 120;
/** 카드 아래쪽 여백과 '콘솔에서 자세히' 줄만 남았으면 다 본 것으로 친다. */
const READ_SLACK_PX = 12;
const MAX_FADE_PX = 36;

/**
 * 목록보다 큰 카드만 단추를 붙들고, 가려진 내용이 있으면 표시한다.
 * 목록에 다 들어가는 카드는 단추까지 함께 넘어가, 내용을 못 본 채 누를 일이 없다.
 */
function useCardOverflow(list: RefObject<HTMLElement | null>, active: boolean): void {
  useLayoutEffect(() => {
    const element = list.current;
    if (!active || !element || typeof ResizeObserver === "undefined") return undefined;
    const measure = (): void => {
      const end = element.getBoundingClientRect().bottom;
      let fade = 0;
      for (const card of element.children) {
        if (!(card instanceof HTMLElement)) continue;
        const box = card.getBoundingClientRect();
        card.toggleAttribute("data-tall", card.offsetHeight > element.clientHeight + READ_SLACK_PX);
        const cut = box.top < end && box.bottom - end > READ_SLACK_PX;
        let stuck = false;
        for (const bar of card.querySelectorAll(".approval-actions, .group-card-foot")) {
          // 제자리보다 위에 붙들렸을 때만 단추 위로 가려진 글이 있다.
          const covers = cut && Math.abs(bar.getBoundingClientRect().bottom - end) <= 1;
          bar.toggleAttribute("data-covers", covers);
          stuck ||= covers;
        }
        if (!cut || stuck) continue;
        // 이미 다 보이는 단추는 흐리지 않는다.
        const buttons = [...card.querySelectorAll("button")].map((button) => button.getBoundingClientRect().bottom).filter((y) => y <= end);
        fade = Math.min(MAX_FADE_PX, end - Math.max(box.top, ...buttons));
      }
      element.style.setProperty("--companion-list-fade", `${Math.round(fade)}px`);
    };
    const sizes = new ResizeObserver(measure);
    const watch = (): void => {
      sizes.disconnect();
      sizes.observe(element);
      for (const card of element.children) sizes.observe(card);
    };
    const cards = new MutationObserver(watch);
    cards.observe(element, { childList: true });
    element.addEventListener("scroll", measure, { passive: true });
    watch();
    measure();
    return () => {
      sizes.disconnect();
      cards.disconnect();
      element.removeEventListener("scroll", measure);
    };
  }, [active, list]);
}

const openQuestion = (root: HTMLElement | null): HTMLElement | null =>
  root?.parentElement?.querySelector<HTMLElement>('[data-testid="admiral-decision-toggle"][aria-expanded="true"]') ?? null;

/**
 * 제독 이름과 대화 사이의 승인·검토 카드. 자리를 따로 가져 서로 가리지 않는다.
 * 맡기기와 질문은 입력창 위의 제자리에 서고, 여기서는 무엇을 펼지만 정한다.
 */
export function CompanionNoticeCards({ approvals, onApprovalAnswered, launches, reviews, onReviewFold, focus, folded, language, host, openObjective }: {
  readonly approvals: readonly ApprovalItem[];
  readonly onApprovalAnswered: (id: string) => void;
  readonly launches: number;
  readonly reviews: readonly Objective[];
  readonly onReviewFold: ((folded: boolean) => void) | undefined;
  readonly focus: CompanionNoticeFocus | null;
  /** 고르기 전에는 한 줄로 접어 둔다. 퀵 입력에서는 말을 거는 것이 먼저다. */
  readonly folded: boolean;
  readonly language: AdmiralLanguage;
  readonly host: "desktop" | "console";
  readonly openObjective: (objective: Objective) => void;
}) {
  const text = TEXT[language === "ko" ? "ko" : "en"];
  const rows = useCommodoreList();
  /** undefined면 아직 고르지 않아 급한 것부터 펴고, null이면 모두 접는다. */
  const [chosen, setChosen] = useState<NoticeSection | null | undefined>(undefined);
  const rootRef = useRef<HTMLElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const applied = useRef(0);
  const cards = approvals.length + reviews.length;
  const has = { cards: cards > 0, launch: launches > 0, ask: true };
  const open = chosen !== undefined && (chosen === null || has[chosen]) ? chosen
    : folded ? null : has.cards ? "cards" : has.launch ? "launch" : null;

  const choose = (next: NoticeSection | null): void => {
    if (next !== "ask") openQuestion(rootRef.current)?.click();
    if (next === "cards") onReviewFold?.(false);
    if (next === null && open === "cards" && reviews.length > 0 && onReviewFold) {
      onReviewFold(true);
      setChosen(undefined);
    } else setChosen(next);
  };

  useEffect(() => {
    if (!focus || focus.nonce === applied.current) return;
    if (chosen !== focus.section || (focus.section !== "ask" && openQuestion(rootRef.current))) {
      choose(focus.section);
      return;
    }
    if (focus.section === "ask") {
      applied.current = focus.nonce;
      return;
    }
    const target = focus.section === "launch"
      ? rootRef.current?.parentElement?.querySelector<HTMLElement>(`[data-testid="admiral-approval-card-${CSS.escape(focus.id)}"]`)
      : [...rootRef.current?.querySelectorAll<HTMLElement>("[data-notice-id]") ?? []].find((node) => node.dataset.noticeId === focus.id);
    if (!target) return;
    applied.current = focus.nonce;
    target.tabIndex = -1;
    target.scrollIntoView?.({ block: focus.section === "launch" ? "nearest" : "start" });
    target.focus({ preventScroll: true });
  });

  const shown = has.cards || has.launch;
  // 셸이 재는 독 높이는 독이 아래로 밀리면 작아진다. 카드가 비켜 줄 몫은 독 자체의 키다.
  useLayoutEffect(() => {
    const root = rootRef.current;
    const dock = root?.parentElement?.querySelector<HTMLElement>(".group-chat-dock");
    if (!shown || !root || !dock || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => {
      root.style.setProperty("--companion-dock-height", `${dock.offsetHeight}px`);
      const conversation = (root.parentElement?.clientHeight ?? 0) - root.offsetHeight - dock.offsetHeight;
      root.toggleAttribute("data-squeezed", conversation < MIN_CONVERSATION_PX);
      if (openQuestion(root)) setChosen("ask");
    });
    observer.observe(dock);
    observer.observe(root);
    return () => observer.disconnect();
  }, [shown]);
  useCardOverflow(listRef, shown && open === "cards");

  if (!shown) return null;
  const toggle = (section: "cards" | "launch", label: string) => (
    <button
      type="button"
      className="companion-notice-cards-head"
      aria-expanded={open === section}
      onClick={() => choose(open === section ? null : section)}
    >
      <span>{label}</span>
      <ChevronGlyph direction={open === section ? "up" : "down"} />
    </button>
  );
  const counts = [
    ...(approvals.length > 0 ? [`${text.approval} ${approvals.length}`] : []),
    ...(reviews.length > 0 ? [`${text.review} ${reviews.length}`] : []),
  ].join(" · ");
  return (
    <section ref={rootRef} className="companion-notice-cards" aria-label={text.title} data-open={open ?? undefined} style={{ "--companion-more": JSON.stringify(text.more) } as CSSProperties}>
      <div className="companion-notice-cards-heads">
        {has.cards ? toggle("cards", counts) : null}
        {has.launch ? toggle("launch", `${text.launch} ${launches}`) : null}
      </div>
      <div ref={listRef} className="companion-notice-cards-list" hidden={open !== "cards"}>
        {approvals.map((item) => (
          <div key={item.id} data-notice-id={item.id} tabIndex={-1}>
            <ApprovalCard item={item} onAnswered={() => onApprovalAnswered(item.id)} />
          </div>
        ))}
        {reviews.map((objective) => {
          const row = rows.find((candidate) => candidate.commodoreId === objective.commodoreId);
          return (
            <div key={objective.id} data-notice-id={objective.id} tabIndex={-1}>
              <ApprovalCardFrame
                titleId={`companion-review-${objective.id}`}
                glyph="!"
                title={<><SwarmGlyph mode={objective.executionMode} />{objective.title}</>}
                from={text.from(row?.alias || row?.label || objective.commodoreId.slice(0, 8))}
                life={<span className="approval-card-life">{text.waiting}</span>}
              >
                {livePersonHolds(objective).map((hold) => (
                  <div key={hold.target} className="companion-review-hold">
                    {hold.reason ? <p className="approval-lead">{`${text.reason}: ${hold.reason}`}</p> : null}
                    {hold.target === "followup"
                      ? <HandedFollowupCard objectiveId={objective.id} language={language} inline hideReason />
                      : <HandedInboxDetail objectiveId={objective.id} kind={hold.target} language={language} />}
                  </div>
                ))}
                <p className="companion-review-open">
                  <button type="button" className="group-chat-link" onClick={() => openObjective(objective)}>{host === "console" ? text.openHere : text.open}</button>
                  {host === "console" ? null : <span>{text.openHint}</span>}
                </p>
              </ApprovalCardFrame>
            </div>
          );
        })}
      </div>
    </section>
  );
}
