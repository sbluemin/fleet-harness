import { runsWithoutMissions, type ExecutionMode } from "@fleet-console/protocol/features/objectives/shared/types";
import { SwarmGlyph } from "../../objectives/client/swarm-glyph.js";
/**
 * 사람 대기함 — 넘긴 기준·검토·후속과 사령관 질문을 입력창 위 독 안에 세운다.
 *
 * 대기 중인 결정이 있으면 별도 칩 단계 없이 입력창 위 한 줄(쿼터·진행 줄 자리)에 바로 한 건씩 표시하고 ‹ ›로 넘긴다.
 * 제목(⌃)을 누를 때만 그 결정의 내용이 입력창 위 독 흐름 안에서 펼쳐져 독이 그만큼 자라고 대화가 밀린다(대화 칸이 독 높이를
 * 읽는 기존 길 그대로). 카드를 펼친 동안에는 한 줄의 중복 빠른 답 단추를 숨기고, 입력창은 일반 사령관 대화로 유지한다.
 *
 * 이 파일은 상태와 조각(줄·카드)을 만들어 주는 훅이다. 조각을 독의 어느 자리에 세울지는 표면이 정한다 — 그룹 대화 독
 * (`GroupConversation`의 `decision`)과 사령관 입력창(`CommodoreComposer`의 `decisionDock`).
 */

import { useContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ChevronGlyph } from "@fleet-console/ui/react";

import { useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import { CommodoreLinkNavigation } from "./commodore-link-navigation.js";
import { InPlaceNavigationContext } from "../../workbench/client/conversation/in-place-navigation.js";
import { readAllObjectives } from "../../objectives/client/objectives-state.js";
import { createServerBucket } from "../../../core/client/src/runtime/server-bucket.js";
import type { CommodoreInboxKind } from "../../objectives/shared/commodore-board-client.js";
import type { CommodoreAsk } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { extendObjective, finishedObjectives, finishedObjectivesLoaded, loadFinishedObjectives, openObjectiveFromCluster, renderHandedFollowup, renderInboxDetail, renderInboxQuick, renderObjectiveAvatar, subscribeFinishedObjectivesStore, useObjectiveTheater } from "./board.js";
import { CommodoreAskCard } from "./commodore-ask.js";
import { sendComposerText } from "./commodore-composer-bridge.js";
import { getT } from "./i18n/index.js";
import { answerCommodoreAsk, openAsks, useCommodoreView, useCommodoreName } from "./commodore-state.js";

type Kind = CommodoreInboxKind | "ask";
const KIND_ORDER: Record<Kind, number> = { criteria: 0, review: 1, followup: 2, ask: 3 };
const KIND_KEY = {
  criteria: "commodore.inbox.kind.criteria",
  review: "commodore.inbox.kind.review",
  followup: "commodore.inbox.kind.followup",
  ask: "commodore.inbox.kind.ask",
} as const;
/** 펼친 내용이 자라는 상한 — 대화 영역 높이의 몫. */
const CARD_CAP_RATIO = 0.4;
/** 접힘 전환(CSS `--duration-slow`)이 끝나기를 기다려 내용을 내린다. */
const FOLD_MS = 320;
/** 한 줄에 선택지 칩으로 두는 질문의 상한 — 그보다 많으면 펼친 카드에서 고른다. */
const QUICK_OPTION_MAX = 3;
/** 대화 영역을 이루는 칸 — 펼친 내용의 높이 상한은 이 칸의 몫이다. */
const HOST_SELECTOR = ".group-chat, .objectives-cm-fill, [data-decision-host]";

interface InboxItem {
  readonly id: string;
  readonly kind: Kind;
  readonly at: number;
  readonly reason: string;
  readonly title: string;
  readonly executionMode?: ExecutionMode | undefined;
  readonly objectiveId: string | null;
  readonly theaterId: string;
  readonly ask?: CommodoreAsk;
}

/**
 * 표면이 독 안에 세울 조각. 대기 항목이 있으면 `line`이 진행 줄 자리를 차지하고, 제목을 누르면 `card`가 그 위에 펼쳐진다.
 * 데스크톱 대화는 둘을 입력창 위 줄 가운데 칸에 함께 세워(설정 칩·쿼터 링은 양끝에 남는다) 펼친 내용이 결정 줄에서 꼬리표처럼 이어진다.
 */
export interface CommodoreDecisionDock {
  readonly expandedAskId: string | null;
  readonly line: ReactNode;
  /** 제목을 눌러 펼친 내용 — 입력창 위 독 흐름 안. */
  readonly card: ReactNode;
}

/** 보드 등에서 명시한 사령관 질문 펼침 요청 — 요청 nonce당 한 번 해당 질문만 펼친다. */
export interface CommodoreDecisionAskRequest {
  readonly askId: string;
  readonly nonce: number;
}

// 모바일 목표 화면으로 이동하면 대화가 내려간다. 돌아올 때 같은 결정만 한 번 복원한다.
const decisionReturn = createServerBucket<{ target: { scope: string; id: string } | null }>({
  key: "commodore:decision-return",
  create: () => ({ target: null }),
});

const EMPTY_IDS: readonly string[] = [];

export function useCommodoreDecisionDock({ theaterId, contextTheaterId = "", language, compactOpen = true, requestedAsk = null, openSingleReview = false, onEnded }: {
  readonly theaterId: string;
  readonly contextTheaterId?: string;
  readonly language: "en" | "ko";
  /** 펼친 상태에서 결정 줄을 「‹ n/n › · 접기」로 줄일지 여부. */
  readonly compactOpen?: boolean;
  /** 메인 대화에서 보드가 지정한 질문을 요청 nonce당 한 번 펼친다. */
  readonly requestedAsk?: CommodoreDecisionAskRequest | null | undefined;
  /** 컴패니언 물음표로 들어왔을 때만 처음 한 번, 대기 중인 검토가 하나면 펼친다. */
  readonly openSingleReview?: boolean;
  readonly onEnded?: (error: unknown) => void;
}): CommodoreDecisionDock | null {
  const t = getT(language);
  const name = useCommodoreName(theaterId, t);
  const view = useCommodoreView(theaterId);
  const board = useObjectiveTheater(theaterId);
  const server = useMachine();
  const asks = openAsks(theaterId, server);
  const navigation = useContext(CommodoreLinkNavigation);
  const here = useContext(InPlaceNavigationContext);
  const serverId = server?.id ?? "";
  const scopeKey = `${serverId}\0${theaterId}`;
  const finished = useSyncExternalStore(subscribeFinishedObjectivesStore, () => finishedObjectives(theaterId, server), () => finishedObjectives(theaterId, server));
  useEffect(() => { if (theaterId && !finishedObjectivesLoaded(theaterId, server)) loadFinishedObjectives(theaterId, server); }, [theaterId, server]);
  const mobile = navigation !== null;
  const back = decisionReturn.use();
  const returningId = navigation && !requestedAsk && back.target?.scope === scopeKey ? back.target.id : null;
  useEffect(() => { if (mobile) back.target = null; }, [back, scopeKey, mobile]);
  const [missing, setMissing] = useState<string | null>(null);
  const [answeredState, setAnsweredState] = useState<{ readonly scope: string; readonly ids: readonly string[] }>({ scope: scopeKey, ids: EMPTY_IDS });
  const answered = answeredState.scope === scopeKey ? answeredState.ids : EMPTY_IDS;
  // 현재 요청 키 하나만 기억한다: applied는 1회 펼침 적용, manual은 수동 탐색·선택으로 요청 제어를 넘긴 상태.
  const [appliedRequest, setAppliedRequest] = useState<string | null>(null);
  const [manualRequest, setManualRequest] = useState<string | null>(null);
  const [cardFocusRequest, setCardFocusRequest] = useState<{ readonly key: string; readonly nonce: number } | null>(null);
  const endedNoticeRequestRef = useRef<string | null>(null);

  const objectives = useMemo(() => {
    const seen = new Set(board.objectives.map((objective) => objective.id));
    return [...board.objectives, ...finished.filter((objective) => !seen.has(objective.id))];
  }, [board.objectives, finished]);
  const items = useMemo(() => {
    const rows: InboxItem[] = [];
    for (const objective of objectives) {
      for (const hold of objective.inboxHolds) {
        rows.push({ id: `${objective.id}:${hold.kind}`, kind: hold.kind, at: hold.at, reason: hold.reason, executionMode: objective.executionMode, title: objective.title, objectiveId: objective.id, theaterId: objective.theaterId });
      }
    }
    for (const ask of asks) {
      if (answered.includes(ask.id)) continue;
      const objective = ask.objectiveId ? objectives.find((row) => row.id === ask.objectiveId) : undefined;
      const linked = ask.objectiveId ? view?.asks.objectives[ask.objectiveId] : undefined;
      rows.push({
        id: `ask:${ask.id}`,
        kind: "ask",
        at: ask.at,
        reason: ask.reason,
        executionMode: objective?.executionMode ?? linked?.executionMode,
        title: objective?.title ?? linked?.title ?? name,
        objectiveId: objective?.id ?? (linked ? ask.objectiveId : null),
        theaterId: objective?.theaterId ?? contextTheaterId,
        ask,
      });
    }
    rows.sort((a, b) => a.at - b.at || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return rows;
  }, [objectives, asks, answered, name, contextTheaterId, view?.asks.objectives]);

  // 상대를 연 순간에만 고른다. 나중에 여러 검토가 하나로 줄거나 직접 접어도 다시 펴지 않는다.
  const [focus, setFocus] = useState(() => {
    const reviews = openSingleReview ? items.filter((item) => item.kind === "review") : [];
    return { scope: scopeKey, id: reviews.length === 1 ? reviews[0]!.id : returningId, index: 0 };
  });
  const [openKey, setOpenKey] = useState(() => focus.id ? `${scopeKey}\0${focus.id}` : null);
  const activeFocus = focus.scope === scopeKey ? focus : { scope: scopeKey, id: null, index: 0 };

  const requestKey = requestedAsk?.askId ? `${scopeKey}\0${requestedAsk.nonce}\0${requestedAsk.askId}` : null;
  const requestedItemId = requestedAsk?.askId ? `ask:${requestedAsk.askId}` : null;
  const requestedIndex = requestedItemId !== null ? items.findIndex((item) => item.id === requestedItemId) : -1;
  const applyingRequest = requestKey !== null && appliedRequest !== requestKey && manualRequest !== requestKey && requestedIndex >= 0;
  // 명시한 질문이 아직 도착하지 않았거나 소실됐고 수동 이동 전이면, 타 항목의 자동 펼침·즉답·범위 넓히기를 막는다.
  const blockedTarget = requestKey !== null && manualRequest !== requestKey && requestedIndex < 0;

  // 지금 보는 결정 — 명시적 요청 대상이 있으면 그 질문으로 한 번 맞추고, 평소에는 같은 결정을 id로 따라간다.
  // 사라진 항목은 있던 자리의 다음 결정으로 옮기되 펼침은 따라가지 않는다.
  const found = items.findIndex((item) => item.id === activeFocus.id);
  const index = applyingRequest
    ? requestedIndex
    : items.length === 0
      ? 0
      : found >= 0
        ? found
        : Math.min(activeFocus.index, items.length - 1);
  const current = items[index] ?? null;
  const currentId = current?.id ?? null;
  const currentKey = currentId !== null ? `${scopeKey}\0${currentId}` : null;
  const open = applyingRequest || (!blockedTarget && currentKey !== null && openKey === currentKey);

  useEffect(() => {
    if (applyingRequest && currentId !== null && currentKey !== null && requestKey !== null) {
      setFocus({ scope: scopeKey, id: currentId, index });
      setOpenKey(currentKey);
      setAppliedRequest(requestKey);
      setCardFocusRequest({ key: currentKey, nonce: requestedAsk?.nonce ?? 0 });
      return;
    }
    if (!blockedTarget && currentId !== null && (focus.scope !== scopeKey || activeFocus.id !== currentId || activeFocus.index !== index)) {
      setFocus({ scope: scopeKey, id: currentId, index });
    }
    if (openKey !== null && (blockedTarget || openKey !== currentKey)) {
      setOpenKey(null);
    }
  }, [scopeKey, applyingRequest, blockedTarget, requestKey, requestedAsk?.nonce, currentId, currentKey, index, focus.scope, activeFocus.id, activeFocus.index, openKey]);

  const onEndedRef = useRef(onEnded);
  onEndedRef.current = onEnded;

  // 명시적 질문 초점 요청이 이미 응답·철회돼 종료된 질문이면 다른 질문으로 초점을 넘기지 않고 종료 상태만 1회 안내한다.
  useEffect(() => {
    if (!blockedTarget || !requestKey || !requestedAsk?.askId || !view) return;
    if (appliedRequest === requestKey || endedNoticeRequestRef.current === requestKey) return;
    endedNoticeRequestRef.current = requestKey;
    const settledAsk = view.state.asks?.find((candidate) => candidate.id === requestedAsk.askId);
    const code = settledAsk?.settled?.outcome === "withdrawn" ? "ask_withdrawn" : "ask_already_answered";
    onEndedRef.current?.(new Error(code));
  }, [blockedTarget, requestKey, requestedAsk?.askId, view, appliedRequest]);
  const markAnswered = useCallback((id: string) => {
    setAnsweredState((prev) => {
      const list = prev.scope === scopeKey ? prev.ids : EMPTY_IDS;
      return list.includes(id) ? prev : { scope: scopeKey, ids: [...list, id] };
    });
  }, [scopeKey]);

  // 펼친 내용은 같은 키의 항목이 접히는 동안에만 남겨 독이 부드럽게 줄어든다.
  // 항목 소실·전환·명시적 대상 대기 중에는 접힘 도중에도 다른 질문 카드를 그리지 않는다.
  const [shownKey, setShownKey] = useState<string | null>(null);
  useEffect(() => {
    if (open && currentKey !== null) { setShownKey(currentKey); return; }
    if (blockedTarget || currentKey === null || shownKey !== currentKey) { setShownKey(null); return; }
    const timer = window.setTimeout(() => setShownKey(null), FOLD_MS);
    return () => window.clearTimeout(timer);
  }, [open, currentKey, blockedTarget, shownKey]);

  const showCard = currentKey !== null && (open || (!blockedTarget && shownKey === currentKey));

  if (!current) return null;

  const openObjective = (item: InboxItem) => {
    if (!item.objectiveId) return;
    if (!navigation && here) return here.openObjective(item.objectiveId);
    if (!navigation) return openObjectiveFromCluster(item.theaterId, item.objectiveId, server);
    if (!readAllObjectives(server).some(goal => goal.id === item.objectiveId)) {
      setMissing(currentKey);
      return;
    }
    back.target = { scope: scopeKey, id: item.id };
    navigation.openObjective(item.objectiveId);
  };
  const go = (step: number) => {
    if (items.length === 0) return;
    const nextIndex = (index + step + items.length) % items.length;
    const next = items[nextIndex];
    if (!next) return;
    setFocus({ scope: scopeKey, id: next.id, index: nextIndex });
    setOpenKey(open ? `${scopeKey}\0${next.id}` : null);
    if (requestKey !== null) {
      setAppliedRequest(requestKey);
      setManualRequest(requestKey);
    }
  };
  const toggleDetail = () => {
    setFocus({ scope: scopeKey, id: current.id, index });
    setOpenKey(open ? null : currentKey);
    if (navigation && !open && currentKey) {
      setCardFocusRequest(prev => ({ key: currentKey, nonce: (prev?.nonce ?? 0) + 1 }));
    }
    if (requestKey !== null) {
      setAppliedRequest(requestKey);
      if (current.id !== requestedItemId) setManualRequest(requestKey);
    }
  };

  // 문항이 하나인 질문은 배경(reason) 대신 실제 질문 문구를 한 줄에 보여 주어 빠른 선택지의 뜻을 바로 읽을 수 있게 한다.
  // 데스크톱에서 카드를 펼쳤을 때는 카드 머리에 이미 내용이 보이므로 하단 결정 줄을 「‹ n/n › · 접기」로 줄이고, 생략한 종류·제목은 접근성 이름으로 남긴다.
  const singleAskText = current.kind === "ask" && current.ask?.questions.length === 1 ? current.ask.questions[0]!.text.trim() : "";
  const title = singleAskText
    || ((open || (current.kind === "ask" && !current.objectiveId)) && current.reason
      ? current.reason
      : `${current.title} · ${current.reason}`);
  const showCriteria = !open && current.kind === "criteria" && !!current.reason;
  const compact = open && compactOpen;
  const collapseLabel = t("commodore.decision.collapse");
  const kindLabel = t(KIND_KEY[current.kind]);
  const line = (
    <div className={`commodore-decision-line${open ? " is-open" : ""}${compact ? " is-compact" : ""}`}>
      <span className="commodore-decision-nav">
        <button type="button" disabled={items.length < 2} aria-label={t("commodore.decision.prev")} onClick={() => go(-1)}>‹</button>
        <span>{`${index + 1}/${items.length}`}</span>
        <button type="button" disabled={items.length < 2} aria-label={t("commodore.decision.next")} onClick={() => go(1)}>›</button>
      </span>
      {compact
        ? <span className="commodore-decision-sep" aria-hidden="true">·</span>
        : <span className={`commodore-decision-kind is-${current.kind}`}>{kindLabel}</span>}
      <button
        type="button"
        className={`commodore-decision-title${compact ? " is-compact" : ""}`}
        aria-expanded={open}
        aria-label={compact ? `${collapseLabel} — ${kindLabel} · ${title}` : showCriteria ? title : undefined}
        onClick={toggleDetail}
      >
        {showCriteria
          ? <CriteriaSummary executionMode={current.executionMode} title={current.title} reason={current.reason} />
          : <span className="commodore-decision-title-text">{!compact && !open && !singleAskText && <SwarmGlyph mode={current.executionMode} />}{compact ? collapseLabel : title}</span>}
        <ChevronGlyph direction="up" className="commodore-decision-title-chev" />
      </button>
      {!navigation && !open && !blockedTarget ? <QuickAnswer key={current.id} item={current} theaterId={theaterId} language={language} onAnswered={markAnswered} onFailed={(error) => onEndedRef.current?.(error)} /> : null}
      {(!navigation || open) && !blockedTarget ? <ExtendAction key={`extend:${current.id}`} item={current} theaterId={theaterId} language={language} onFailed={(error) => onEndedRef.current?.(error)} /> : null}
    </div>
  );

  const card = (
    <div className={`commodore-decision-detail${open ? " is-open" : ""}`} inert={!open} aria-hidden={!open || undefined}>
      <div className="commodore-decision-detail-in">
        {showCard ? (
          <DecisionCard
            key={currentKey}
            missing={missing === currentKey}
            item={current}
            theaterId={theaterId}
            contextTheaterId={contextTheaterId}
            language={language}
            focusNonce={open && cardFocusRequest?.key === currentKey ? cardFocusRequest.nonce : null}
            onEnded={onEnded}
            onAnswered={markAnswered}
            openObjective={() => openObjective(current)}
          />
        ) : null}
      </div>
    </div>
  );

  return { line, card, expandedAskId: open && !blockedTarget ? current.ask?.id ?? null : null };
}

/** 사유까지 넘치면 앞의 대상과 끝의 행동을 남기고 가운데를 줄인다. 실제 생략 여부는 줄의 남은 폭으로 정한다. */
function CriteriaSummary({ title, reason, executionMode }: Pick<InboxItem, "title" | "reason" | "executionMode">) {
  const [start, end] = useMemo(() => {
    const text = reason.replace(/\s+/gu, " ");
    const chars = typeof Intl.Segmenter === "function"
      ? Array.from(new Intl.Segmenter().segment(text), ({ segment }) => segment)
      : Array.from(text);
    const split = chars.length - Math.min(6, Math.floor(chars.length / 3));
    return [chars.slice(0, split).join(""), chars.slice(split).join("")];
  }, [reason]);
  return (
    <span className="commodore-decision-criteria">
      <span className="commodore-decision-title-text"><SwarmGlyph mode={executionMode} />{title}</span>
      <span> · </span>
      <span className="commodore-decision-reason">
        <span className="commodore-decision-title-text">{start}</span>
        <span className="commodore-decision-title-text">{end}</span>
      </span>
    </span>
  );
}

/**
 * 한 줄에 두는 빠른 답 — 한 번에 끝나는 경우에만. 그 밖은 아무것도 그리지 않고, 제목을 눌러 펼친 카드에서 지금 동작 그대로 답한다.
 * 질문 선택지는 임의 문구라 아이콘으로 줄일 수 없어, 좁은 폭에서는 접혀(`is-option`) 제목 칸을 돌려주고 펼친 카드에서 답한다.
 */
function QuickAnswer({ item, theaterId, language, onAnswered, onFailed }: {
  readonly item: InboxItem;
  readonly theaterId: string;
  readonly language: "en" | "ko";
  readonly onAnswered: (id: string) => void;
  readonly onFailed: (error: unknown) => void;
}) {
  const [busy, setBusy] = useState(false);
  if (item.kind === "ask") {
    const ask = item.ask;
    const question = ask && ask.questions.length === 1 ? ask.questions[0]! : null;
    if (!ask || !question || question.multiSelect || question.options.length < 2 || question.options.length > QUICK_OPTION_MAX) return null;
    const pick = (optionId: string) => {
      if (busy) return;
      setBusy(true);
      void answerCommodoreAsk(theaterId, ask.id, [{ questionId: question.id, selectedOptionIds: [optionId], text: "" }])
        .then(() => onAnswered(ask.id))
        .catch(onFailed)
        .finally(() => setBusy(false));
    };
    return (
      <>
        {question.options.map((option, position) => (
          <button key={option.id} type="button" className={`commodore-decision-quick is-option${position === 0 ? " is-primary" : ""}`} disabled={busy} onClick={() => pick(option.id)}>{option.label}</button>
        ))}
      </>
    );
  }
  if (!item.objectiveId || item.kind === "followup") return null;
  return <>{renderInboxQuick(item.objectiveId, item.kind, { language, onFailed })}</>;
}

/**
 * 넘긴 검토의 「범위 넓히기」 — 입력창(답 칸)에 쓴 글을 한마디로 목표를 넓히고 계속 진행을 전한다. 글이 비어 있으면 아무것도 보내지 않고
 * 입력창으로 초점만 옮긴다. 보내기가 끝나면 입력창을 비우고, 실패는 빠른 답과 같은 길(`onFailed`)로 알린다. 한 줄의 높이는 그대로고,
 * 좁은 폭에서는 제목이 읽히도록 아이콘만 남는다(이름은 `aria-label`·`title`). 아이콘은 12px에서 획이 뭉치지 않도록 가운데 `+`만 쓴다.
 */
export function ExtendAction({ item, theaterId, language, onFailed }: {
  readonly item: Pick<InboxItem, "kind" | "objectiveId" | "executionMode">;
  readonly theaterId: string;
  readonly language: "en" | "ko";
  readonly onFailed: (error: unknown) => void;
}) {
  const t = getT(language);
  const [busy, setBusy] = useState(false);
  const server = useMachine();
  if (item.kind !== "review" || !item.objectiveId || runsWithoutMissions(item.executionMode)) return null;
  const objectiveId = item.objectiveId;
  const run = () => {
    if (busy) return;
    setBusy(true);
    void sendComposerText(theaterId, (context) => extendObjective(objectiveId, language, context, server)).catch(onFailed).finally(() => setBusy(false));
  };
  const label = t("commodore.decision.extend");
  return (
    <button type="button" className="commodore-decision-quick has-icon" disabled={busy} aria-busy={busy || undefined} aria-label={label} title={`${label} — ${t("commodore.decision.extendHint")}`} onClick={run}>
      <svg className="commodore-decision-quick-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9" /></svg>
      <span className="commodore-decision-quick-label">{label}</span>
    </button>
  );
}

/** 제목을 눌러 펼친 내용 — 목표 연결 결정의 머리(아바타·목표 제목·목표 열기)와 그 결정의 처리 카드. 대화 영역 높이의 40%(모바일 52%)까지 자라고 그 안에서 스크롤한다. */
function DecisionCard({ missing, item, theaterId, contextTheaterId, language, focusNonce = null, onEnded, onAnswered, openObjective }: {
  readonly item: InboxItem;
  readonly theaterId: string;
  readonly contextTheaterId: string;
  readonly language: "en" | "ko";
  readonly missing: boolean;
  readonly focusNonce?: number | null | undefined;
  readonly onEnded: ((error: unknown) => void) | undefined;
  readonly onAnswered: (id: string) => void;
  readonly openObjective: () => void;
}) {
  const t = getT(language);
  const ref = useRef<HTMLDivElement | null>(null);
  const mobile = useContext(CommodoreLinkNavigation) !== null;
  const appliedFocusNonceRef = useRef<number | null>(null);
  const [fadeBottom, setFadeBottom] = useState(false);
  const syncFade = useCallback(() => {
    const card = ref.current;
    if (!card) return;
    const next = card.scrollHeight - card.clientHeight > 1 && card.scrollTop + card.clientHeight < card.scrollHeight - 1;
    setFadeBottom((current) => current === next ? current : next);
  }, []);
  useLayoutEffect(() => {
    const card = ref.current;
    if (!card) return;
    const host = card.closest<HTMLElement>(HOST_SELECTOR);
    const measure = () => {
      if (host) card.style.setProperty("--decision-cap", `${Math.round(host.clientHeight * (mobile ? 0.52 : CARD_CAP_RATIO))}px`);
      syncFade();
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    if (host) observer.observe(host);
    observer.observe(card);
    return () => observer.disconnect();
  }, [item.id, syncFade, mobile]);
  useEffect(() => {
    if (focusNonce === null || (!mobile && appliedFocusNonceRef.current === focusNonce)) return;
    const rafId = window.requestAnimationFrame(() => {
      const card = ref.current;
      if (!card || !card.isConnected) return;
      appliedFocusNonceRef.current = focusNonce;
      if (mobile) {
        const target = card.querySelector<HTMLElement>(".group-card-choice-pick, .group-card-own") ?? card;
        target.focus({ preventScroll: true });
        const overflow = target.getBoundingClientRect().bottom - card.getBoundingClientRect().bottom;
        if (overflow > 0) card.scrollTop += overflow;
        return;
      }
      card.scrollIntoView?.({ block: "nearest" });
      card.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [focusNonce, mobile]);
  return (
    <div
      data-person-only=""
      ref={ref}
      className="commodore-decision-card"
      tabIndex={mobile || item.kind === "ask" ? -1 : undefined}
      data-commodore-ask-id={item.ask?.id}
      data-fade-bottom={fadeBottom ? "" : undefined}
      onScroll={syncFade}
    >
      {item.objectiveId ? (
        <div className="commodore-decision-card-head">
          <span className="commodore-person-inbox-avatar">{renderObjectiveAvatar(theaterId, item.objectiveId, 18)}</span>
          <span className="commodore-decision-card-title"><SwarmGlyph mode={item.executionMode} />{item.title}</span>
          <button type="button" className="group-chat-link commodore-person-inbox-open" onClick={openObjective}>{t("commodore.inbox.open")}</button>
        </div>
      ) : null}
      {missing && <div role="status">{t("commodore.board.ask.missing")}</div>}
      <InboxBody item={item} theaterId={theaterId} contextTheaterId={contextTheaterId} language={language} onEnded={onEnded} onAnswered={onAnswered} openObjective={openObjective} />
    </div>
  );
}

function InboxBody({ item, theaterId, contextTheaterId, language, onEnded, onAnswered, openObjective }: {
  readonly item: InboxItem;
  readonly theaterId: string;
  readonly contextTheaterId: string;
  readonly language: "en" | "ko";
  readonly onEnded: ((error: unknown) => void) | undefined;
  readonly onAnswered: (id: string) => void;
  readonly openObjective: () => void;
}) {
  const t = getT(language);
  if (item.kind === "ask" && item.ask) {
    return <CommodoreAskCard ask={item.ask} theaterId={theaterId} contextTheaterId={contextTheaterId} t={t} language={language} onEnded={onEnded} onAnswered={onAnswered} />;
  }
  if (!item.objectiveId || item.kind === "ask") return null;
  const ended = onEnded ? () => onEnded(new Error("decision_ended")) : undefined;
  if (item.kind === "followup") return <>{renderHandedFollowup(item.objectiveId, { language, open: openObjective, onEnded: ended })}</>;
  return <>{renderInboxDetail(item.objectiveId, item.kind, { language, onEnded: ended })}</>;
}
