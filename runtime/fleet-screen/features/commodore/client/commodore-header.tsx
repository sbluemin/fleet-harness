import { useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import { serverOfCommodore } from "./commodore-list.js";
import { useEffect, useMemo, useSyncExternalStore, type ReactNode } from "react";

import { mongleStateOf, type MongleState } from "@fleet-console/protocol/features/commodore/shared/avatars";
import type { TheaterContribution, TheaterContributionContext } from "../../workbench/shared/surface-contracts.js";

import {
  loadCommodore,
  noteCommodoreLanguage,
  openAsks,
  readCommodore,
  readCommodoreExperiment,
  COMMODORE_INBOX_SECTION_ID,
  setCommodorePeek,
  subscribeCommodore,
  useCommodoreView,
  useCommodoreName,
} from "./commodore-state.js";
import { CommodoreAvatar } from "./commodore-avatar.js";
import { clockTime } from "./commodore-chat.js";
import { openCommodoreConversation, isCommodoreConversationSelected, subscribeCommodoreConversationActive } from "./commodore-conversation-nav.js";
import { subscribeServerConsoleState } from "../../../core/client/src/integration/store.js";
import { onEveryMachine } from "../../../core/client/src/runtime/fleet.js";
import { subscribeConversationSubject } from "../../workbench/client/conversation/conversation-slots.js";
import { subscribeConversationSurface } from "../../workbench/client/conversation/conversation-surface-store.js";
import { getT } from "./i18n/index.js";
import { finishedObjectives, finishedObjectivesLoaded, isRunningObjective, isCommodoreWaiting, loadFinishedObjectives, readTheater, subscribeFinishedObjectivesStore, subscribeObjective, useObjectiveTheater } from "./board.js";
import type { CommodoreBoardObjective as Objective } from "../../objectives/shared/commodore-board-client.js";

export { clockTime };

function subscribeCommodoreFace(listener: () => void): () => void {
  const offCommodore = subscribeCommodore(listener);
  const offObjectives = subscribeObjective(listener);
  const offConversation = subscribeCommodoreConversationActive(listener);
  const offConsole = onEveryMachine((server) => subscribeServerConsoleState(server, listener));
  const offSubject = subscribeConversationSubject(listener);
  const offSurface = subscribeConversationSurface(listener);
  return () => { offCommodore(); offObjectives(); offConversation(); offConsole(); offSubject(); offSurface(); };
}

/**
 * 사이드바 Theater 머리에 사령관이 빌려 주는 것 — 이니셜 칩 자리의 사령관 글리프, 턴을 도는 동안의 이름 물결, 머리를 누르면 여는
 * Inbox 칸. 루틴 설정과 무관하게 활성 얼굴이며, 표식을 누르면 사령관 대화를 연다.
 */
export const commodoreTheaterContribution: TheaterContribution = {
  id: "commodore",
  mark: (context) => (readCommodoreExperiment(serverOfCommodore(context.theater.id)).enabled ? <CommodoreHeaderMark {...context} /> : null),
  header: {
    // 얼굴은 사령관 상태와 그 Theater 목표 보드를 함께 읽는다 — 어느 쪽이 바뀌어도 머리가 다시 읽는다.
    subscribe: subscribeCommodoreFace,
    selected: isCommodoreConversationSelected,
    // 사이드바 머리의 id 는 사령관 UUID 다(사령관 줄) — 그 사령관을 그대로 읽는다.
    live: (commodoreId) => readCommodore(commodoreId).view?.run.phase === "turn",
    landing: () => ({ sectionId: COMMODORE_INBOX_SECTION_ID, pageId: "conversation" }),
  },
};

/**
 * 머리의 사령관 표식 — 루틴과 무관하게 제 색인 몽글 아바타다. 누르면 사령관 대화를 연다.
 * 얼굴과 몸짓이 지금을 말한다: 오류·재시도면 어지러운 얼굴과 땀방울,
 * 사람이 답할 차례면 결정, 턴을 도는 동안 작업 중, 그 밖에는 쉼이다.
 * 머무는(또는 키보드로 들어온) 동안 사이드바에서 사령관의 목표 표식이 함께 밝아지고, 툴팁이 상태 문장을 말한다.
 */
function CommodoreHeaderMark({ theater, language, theaterInbox, boardPersonDecisionCount = 0 }: TheaterContributionContext) {
  const t = getT(language);
  // 사이드바 머리는 사령관 줄이다 — 머리의 id 가 곧 사령관 UUID 다.
  const commodoreId = theater.id;
  const server = useMachine();
  const view = useCommodoreView(commodoreId);
  const board = useObjectiveTheater(commodoreId);
  useEffect(() => { if (commodoreId && !finishedObjectivesLoaded(commodoreId, server)) loadFinishedObjectives(commodoreId, server); }, [commodoreId, server]);
  noteCommodoreLanguage(language);
  const loaded = view !== null && view !== undefined;
  useEffect(() => { if (commodoreId && !loaded) void loadCommodore(commodoreId, false, server); }, [commodoreId, loaded, server]);
  // 표식이 사라지면(Theater 잊기 등) 밝힘을 거둔다.
  useEffect(() => () => setCommodorePeek(commodoreId, false, server), [commodoreId, server]);
  const { meta, routine, errorReason } = commodoreSummary(t, view, board.objectives);
  const warn = (view?.run.phase === "error" || view?.run.phase === "retrying");
  const name = useCommodoreName(commodoreId, t);
  const status = [`${name} · ${meta.map((part) => part.text).join(" · ")}`, routine, errorReason].filter(Boolean).join("\n");
  // 사람에게 넘긴 기준·검토·후속 — 펼친 목록의 줄과 같은 묶음 판정을 호스트가 `boardPersonDecisionCount` 로
  // 넘긴다. 채팅을 열어 보고 답 없이 떠나도 머리의 아바타 상태·숫자가 유지된다. 사령관이 직접 묻는
  // 질문(`asks`)도 같은 사람 차례라 얼굴은 함께, 숫자는 합산한다.
  const asks = openAsks(commodoreId, server).length;
  const holds = usePersonHoldCount(commodoreId, board.objectives);
  const holdCount = board.loaded ? holds : boardPersonDecisionCount;
  const total = asks + holdCount;
  const state = commodoreMongleState(view, total > 0);
  const glyph = <CommodoreAvatar commodoreId={commodoreId} state={state} size={18} label={name} decorative className="objectives-commodore-mark-glyph" figure />;
  // 숫자 배지와 말풍선은 대기함과 같은 합계다 — 질문 수와 살아있는 넘김 건수.
  const decisionWords = formatCommodoreDecisionWords(t, holdCount, asks);
  return <CommodoreMark glyph={glyph} total={total} warn={warn}
    label={[t("commodore.mark.open", { theater: theater.label }), decisionWords || null].filter((part) => part !== null && part !== "").join(", ")}
    title={[theater.label, status, decisionWords || null, t("commodore.mark.open", { theater: theater.label })].filter((part) => part !== null && part !== "").join("\n")}
    onOpen={() => { if (!commodoreId || !openCommodoreConversation(commodoreId)) theaterInbox?.open({ theaterId: theater.id, sectionId: COMMODORE_INBOX_SECTION_ID, pageId: "conversation" }); }}
    onPeek={(inside) => setCommodorePeek(commodoreId, inside, server)} />;
}

/** 사령관 행 툴팁·aria-label의 대기 항목 문구 — 목표 행과 같은 용어(검토 대기 · 열린 질문)로 0보다 큰 항목만 적는다. */
export function formatCommodoreDecisionWords(
  t: ReturnType<typeof getT>,
  holdCount: number,
  asks: number,
): string | null {
  const total = holdCount + asks;
  if (total <= 0) return null;
  const base = t("commodore.inbox.waiting", { n: total });
  const parts: string[] = [];
  if (holdCount > 0) parts.push(t("commodore.inbox.waiting.review", { n: holdCount }));
  if (asks > 0) parts.push(t("commodore.inbox.waiting.asks", { n: asks }));
  return parts.length > 0 ? `${base} (${parts.join(" · ")})` : base;
}

type CommodoreView = ReturnType<typeof useCommodoreView>;

/** 사이드바 머리가 명부와 견주는 이 사령관의 얼굴 — 표식(`CommodoreHeaderMark`)과 같은 셈이다. 아직 못 읽었으면 null. */
export function useCommodoreFaceFacts(commodoreId: string): { readonly state: MongleState; readonly decisions: number } | null {
  const view = useCommodoreView(commodoreId);
  const board = useObjectiveTheater(commodoreId);
  const holds = usePersonHoldCount(commodoreId, board.objectives);
  // 표식이 아직 서지 않은 동안에도 표식이 읽을 것을 읽어 둔다.
  useEffect(() => { if (commodoreId && !finishedObjectivesLoaded(commodoreId)) loadFinishedObjectives(commodoreId); }, [commodoreId]);
  useEffect(() => { if (commodoreId && !view) void loadCommodore(commodoreId); }, [commodoreId, !view]);
  if (!view || !board.loaded) return null;
  const decisions = openAsks(commodoreId).length + holds;
  return { state: commodoreMongleState(view, decisions > 0), decisions };
}

/** 머리 표식의 단추와 답할 항목 수. 얼굴은 부르는 쪽이 그린다. */
export function CommodoreMark({ glyph, total, warn, label, title, onOpen, onPeek }: {
  readonly glyph: ReactNode;
  readonly total: number;
  readonly warn: boolean;
  readonly label: string;
  readonly title: string;
  readonly onOpen: () => void;
  readonly onPeek?: (inside: boolean) => void;
}) {
  return (
    <button
      type="button"
      className={`objectives-commodore-mark${warn ? " is-warn" : ""}`}
      aria-label={label}
      title={title}
      onClick={(event) => { event.stopPropagation(); onOpen(); }}
      onMouseEnter={() => onPeek?.(true)}
      onMouseLeave={() => onPeek?.(false)}
      onFocus={() => onPeek?.(true)}
      onBlur={() => onPeek?.(false)}
    >
      {glyph}
      {total > 0 ? <span className="objectives-commodore-mark-badge" aria-hidden="true">{total}</span> : null}
    </button>
  );
}

/** 완료한 목표의 후속도 사람 차례다. 두 목록에 걸친 목표는 현재 보드를 우선한다. */
function countPersonHolds(objectives: readonly Objective[], finished: readonly Objective[]): number {
  let count = 0;
  for (const objective of objectives) count += objective.inboxHolds.length;
  const seen = new Set(objectives.map((objective) => objective.id));
  for (const objective of finished) {
    if (!seen.has(objective.id)) count += objective.inboxHolds.length;
  }
  return count;
}

function usePersonHoldCount(commodoreId: string, objectives: readonly Objective[]): number {
  const finished = useSyncExternalStore(subscribeFinishedObjectivesStore, () => finishedObjectives(commodoreId), () => finishedObjectives(commodoreId));
  return useMemo(() => countPersonHolds(objectives, finished), [objectives, finished]);
}

/** 사령관의 세션과 사람 차례만 얼굴에 반영한다. 실패·재시도는 공통 활동 축에 없는 세션 오류다. */
export function commodoreMongleState(view: CommodoreView, personTurn: boolean): MongleState {
  if (!view) return "idle";
  if (view.run.phase === "error" || view.run.phase === "retrying") return "error";
  return mongleStateOf({ activity: view.run.phase === "turn" ? "running" : "idle", personTurn });
}

export function readCommodoreMongleState(commodoreId: string): MongleState {
  const server = serverOfCommodore(commodoreId);
  const { view } = readCommodore(commodoreId, server);
  const personTurn = openAsks(commodoreId, server).length > 0 || countPersonHolds(readTheater(commodoreId, server).objectives, finishedObjectives(commodoreId, server)) > 0;
  return commodoreMongleState(view, personTurn);
}

export function useCommodoreMongleState(commodoreId: string): MongleState {
  const server = useMachine();
  const view = useCommodoreView(commodoreId);
  const { objectives } = useObjectiveTheater(commodoreId);
  const holds = usePersonHoldCount(commodoreId, objectives);
  return commodoreMongleState(view, openAsks(commodoreId, server).length > 0 || holds > 0);
}

export type CommodoreMetaPart = { readonly key: string; readonly text: string; readonly tone?: "on" | "warn" };

/**
 * 사령관의 지금을 말하는 짧은 조각들 — 사이드바 머리 표식의 툴팁과 화면이 같은 말을 쓴다.
 * 자동 운영 여부와 지금 턴의 진행·오류를 구분한다. 다음 루틴과 오류 사유는 따로 돌려준다.
 */
export function commodoreSummary(t: ReturnType<typeof getT>, view: CommodoreView, objectives: readonly Objective[]): { readonly on: boolean; readonly meta: readonly CommodoreMetaPart[]; readonly routine: string | null; readonly errorReason: string | null } {
  const on = view?.active === true;
  const run = view?.run;
  const running = objectives.filter(isRunningObjective).length;
  // 대기는 사람에게 넘기지 않은 항목만 센다.
  const waiting = objectives.filter((objective) => isCommodoreWaiting(objective)).length;
  const meta: CommodoreMetaPart[] = [
    { key: "mode", text: t(on ? "commodore.meta.autonomous" : "commodore.meta.inactive"), ...(on ? { tone: "on" as const } : {}) },
    ...(run?.phase === "turn" ? [{ key: "turn", text: t("commodore.meta.turn") }] : []),
    ...(run?.phase === "retrying" && run.nextWakeAt ? [{ key: "retry", text: t("commodore.meta.retrying", { time: clockTime(run.nextWakeAt) }), tone: "warn" as const }] : []),
    ...(run?.phase === "error" ? [{ key: "error", text: t("commodore.meta.error"), tone: "warn" as const }] : []),
    ...(on ? [
      { key: "running", text: t("commodore.meta.running", { n: running }) },
      { key: "handled", text: t("commodore.meta.handled", { n: run?.totals.actions ?? 0 }) },
    ] : [{ key: "waiting", text: t("commodore.meta.waiting", { n: waiting }) }]),
  ];
  const routine = nextRoutineWord(t, view);
  const errorReason = (run?.phase === "error" || run?.phase === "retrying") ? run.reason ?? null : null;
  return { on, meta, routine, errorReason };
}

/** 다음 루틴은 감독자의 시각을 쓴다. 브라우저가 다른 시간대여도 등록한 지역 일정과 같다. */
export function nextRoutineWord(t: ReturnType<typeof getT>, view: CommodoreView): string | null {
  if (!view?.active || view.run.phase !== "idle") return null;
  const times = view.run.routineNextRuns ?? {};
  const routine = (view.state.routines ?? []).filter((r) => r.enabled && times[r.id] !== undefined).sort((a, b) => times[a.id]! - times[b.id]!)[0];
  if (!routine) return null;
  const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", timeZone: view.run.routineTimeZone }).format(times[routine.id]!);
  return t("commodore.drawer.nextRoutine", { name: routine.name, time });
}
