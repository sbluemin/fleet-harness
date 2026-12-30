import type { ExecutionMode } from "@fleet-console/protocol/features/objectives/shared/types";
import { SwarmGlyph } from "../../objectives/client/swarm-glyph.js";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type {
  AdmiralAskAnswer,
  AdmiralDelegation,
  AdmiralOpenAsk,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import { MAX_DECISION_ANSWER_INPUT } from "@fleet-console/protocol/features/commodore/shared/contracts/questions";
import { ChevronGlyph } from "@fleet-console/ui/react";
import { createDecisionDraft, type DecisionDraft } from "../../execution/shared/conversation/decision-draft.js";
import type { ConversationDecision, ConversationSpeaker } from "../../execution/shared/conversation/types.js";
import { commodoreDecisionCardRenderer } from "../../commodore/client/commodore-state.js";
import { getT as getCommodoreT } from "../../commodore/client/i18n/index.js";
import { openTaskforce } from "../../commodore/client/taskforce/taskforce.js";
import { openObjectiveDetail } from "../../objectives/client/unified-detail-nav.js";
import { MachineChip } from "../../../core/client/src/chrome/components/machine-chip.js";
import { getFleetLead, useFleetLead } from "../../../core/client/src/runtime/fleet.js";
import { createServerBucket } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { useAdmiralNavigation } from "./admiral-nav-context.js";
import {
  answerAdmiralAsk,
  type AdmiralAskFocusRequest,
} from "./admiral-state.js";
import { formatAdmiralAttentionReason, getAdmiralT, type AdmiralLanguage } from "./i18n.js";
import { delegationObjectives } from "./openui-ports.js";

const CARD_CAP_RATIO = 0.4;
const FOLD_MS = 320;
const HOST_SELECTOR = ".group-chat, .objectives-cm-fill, [data-decision-host]";

export const ADMIRAL_ENDED_ASK_CODES: ReadonlySet<string> = new Set([
  "ask_withdrawn",
  "ask_already_answered",
  "unknown_ask",
  "unknown_delegation",
]);

/** 아직 보내지 않은 답은 화면이 닫혀도 함대별로 남는다. 서버를 목록에서 빼면 함께 사라진다. */
const askDrafts = createServerBucket<Map<string, DecisionDraft>>({
  key: "admiral:ask-drafts",
  create: () => new Map(),
  dispose: (drafts) => drafts.clear(),
});

/** 같은 질문을 여는 모든 자리(제독 입력창·승인 목록)가 쓰던 답 하나를 나눈다. */
export function admiralAskDraft(key: string): DecisionDraft {
  const drafts = askDrafts.of(getFleetLead());
  const existing = drafts.get(key);
  if (existing) return existing;
  const created = createDecisionDraft();
  drafts.set(key, created);
  return created;
}

export interface AdmiralAskItem {
  readonly key: string;
  readonly delegation: AdmiralDelegation;
  readonly ask: AdmiralOpenAsk;
  readonly objectiveId: string | null;
  readonly executionMode?: ExecutionMode | undefined;
  readonly objectiveTitle: string | null;
  /** 제독이 맡긴 일이 아니라 사람이 직접 시킨 일의 질문이면, 그 사령관에게 답을 보내는 길. */
  readonly answerDirectly?: (answers: AdmiralAskAnswer["answers"]) => Promise<void>;
  /** 직접 시킨 일의 질문이면 그 사령관의 머신. */
  readonly server?: ServerStore | null;
}

/** 사람이 직접 시킨 일의 질문 하나. */
export interface AdmiralDirectAsk {
  readonly server?: ServerStore | null;
  readonly commodoreId: string;
  readonly commodoreAlias: string;
  readonly executionMode?: ExecutionMode | undefined;
  readonly objectiveTitle: string | null;
  readonly ask: AdmiralOpenAsk;
  readonly answer: (answers: AdmiralAskAnswer["answers"]) => Promise<void>;
}

/** 제독 밖에서 넘겨 같은 자리에서 답하는 질문. `loaded`는 제독 상태와 따로다 — 받기 전에는 쓰던 답을 지우지 않는다. */
export interface AdmiralDirectAsks {
  readonly items: readonly AdmiralDirectAsk[];
  readonly loaded: boolean;
}

const DIRECT_PREFIX = "direct:";

/** 이미 펼쳐 보인 요청. 대화를 닫았다 다시 열 때 같은 질문이 또 펼쳐지며 초점을 가져가지 않게 한다. */
const appliedRequests = new WeakSet<AdmiralAskFocusRequest>();

/** 직접 시킨 일의 질문을 `focusAdmiralAsk`로 가리킬 때 쓰는 위임 자리의 id. */
export function directAskDelegationId(commodoreId: string): string {
  return `${DIRECT_PREFIX}${commodoreId}`;
}

export interface AdmiralDecisionDock {
  readonly count: number;
  readonly expandedAskKey: string | null;
  readonly line: ReactNode;
  readonly card: ReactNode;
}

function resolveAskObjectiveTitle(delegation: AdmiralDelegation, objectiveId: string | null): string | null {
  if (!objectiveId) return null;
  const match = delegationObjectives(delegation).find((item) => item.objectiveId === objectiveId);
  return match?.title ?? null;
}

export function collectAdmiralAskItems(delegations: readonly AdmiralDelegation[]): readonly AdmiralAskItem[] {
  const out: AdmiralAskItem[] = [];
  const seen = new Set<string>();
  for (const delegation of delegations) {
    if (delegation.excludedAt !== undefined) continue;
    const asks = delegation.openAsks;
    if (!asks || asks.length === 0) continue;
    for (const ask of asks) {
      const key = `${delegation.id}:${ask.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const objectiveId = ask.objectiveId ?? delegation.objectiveId ?? null;
      out.push({
        key,
        delegation,
        ask,
        objectiveId,
        executionMode: delegationObjectives(delegation).find(item => item.objectiveId === objectiveId)?.executionMode,
        objectiveTitle: resolveAskObjectiveTitle(delegation, objectiveId),
      });
    }
  }
  return out;
}

/** 제독이 맡긴 일의 질문 뒤에 직접 시킨 일의 질문을 잇는다. 양쪽에 있는 질문은 제독 쪽 하나만 남긴다. */
export function mergeAdmiralAskItems(
  delegated: readonly AdmiralAskItem[],
  direct: readonly AdmiralDirectAsk[],
): readonly AdmiralAskItem[] {
  if (direct.length === 0) return delegated;
  const seen = new Set(delegated.map((item) => item.ask.id));
  const out = [...delegated];
  for (const { server, commodoreId, commodoreAlias, objectiveTitle, executionMode, ask, answer } of direct) {
    if (seen.has(ask.id)) continue;
    seen.add(ask.id);
    const id = directAskDelegationId(commodoreId);
    out.push({
      key: `${id}:${ask.id}`,
      delegation: { id, taskId: "", commodoreId, commodoreAlias, request: "", status: "waiting_input", needsAttention: true, createdAt: 0, updatedAt: 0 },
      ask,
      objectiveId: ask.objectiveId ?? null,
      executionMode,
      objectiveTitle,
      answerDirectly: answer,
      server: server ?? null,
    });
  }
  return out;
}

/** 질문마다 물은 쪽으로 답을 보낸다. */
async function answerAsk(item: AdmiralAskItem, answers: AdmiralAskAnswer["answers"]): Promise<void> {
  if (item.answerDirectly) await item.answerDirectly(answers);
  else await answerAdmiralAsk({ delegationId: item.delegation.id, askId: item.ask.id, answers });
}

/** 제독이 맡긴 일의 질문에 답하는 칸. 답을 보내는 길은 여기 하나다. */
export function AdmiralAskForm({ item, draft, language, onEnded, onAnswered, open, submit = answerAsk }: {
  readonly item: AdmiralAskItem;
  readonly draft: DecisionDraft;
  readonly language: AdmiralLanguage;
  readonly onEnded: (error: unknown) => void;
  readonly onAnswered: (key: string) => void;
  readonly open?: (() => void) | undefined;
  readonly submit?: typeof answerAsk;
}) {
  const ct = getCommodoreT(language);
  const Card = commodoreDecisionCardRenderer();
  const askingCommodoreId = item.ask.commodoreId ?? item.delegation.commodoreId;
  const askingCommodoreAlias = item.ask.commodoreAlias ?? item.delegation.commodoreAlias;
  const asker = useMemo<ConversationSpeaker>(
    () => ({
      kind: "commodore",
      name: askingCommodoreAlias,
      commodoreId: askingCommodoreId,
    }),
    [askingCommodoreAlias, askingCommodoreId],
  );
  const reason = formatAdmiralAttentionReason(item.ask.reason, language);
  const decision = useMemo<ConversationDecision>(() => ({
    draft,
    id: item.ask.id,
    noteLabel: locale => getAdmiralT(locale)("admiral.conversation.noteLabel"),
    title: item.ask.questions[0]?.text ?? reason ?? item.ask.reason,
    createdAt: 0,
    questions: item.ask.questions.map((question) => ({
      id: question.id,
      ...(question.header ? { header: question.header } : {}),
      text: question.text,
      multiSelect: Boolean(question.multiSelect),
      options: question.options.map((option) => ({
        id: option.id,
        label: option.label,
        ...(option.description ? { description: option.description } : {}),
      })),
    })),
    answerMaxLength: MAX_DECISION_ANSWER_INPUT,
    ...(reason && !item.ask.questions.some((question) => question.text.trim() === reason) ? {
      handed: { label: ct("commodore.board.ask.reason"), reason },
    } : {}),
    ...(open ? { open } : {}),
    answer: async (answers) => {
      try {
        await submit(item, answers);
      } catch (error) {
        const code = error instanceof Error ? error.message : "";
        if (ADMIRAL_ENDED_ASK_CODES.has(code)) {
          onEnded(error);
          return;
        }
        throw error;
      }
    },
  }), [draft, item, ct, reason, open, onEnded, submit]);

  if (!Card) return null;
  return (
    <Card
      decision={decision}
      asker={asker}
      language={language}
      commodoreId={askingCommodoreId}
      onAnswered={() => onAnswered(item.key)}
    />
  );
}

function AdmiralAskDecisionCard({
  item,
  draft,
  language,
  focusNonce,
  focusChoice,
  submit,
  onEnded,
  onAnswered,
}: {
  readonly item: AdmiralAskItem;
  readonly draft: DecisionDraft;
  readonly language: AdmiralLanguage;
  readonly focusNonce: number | null;
  readonly focusChoice: boolean;
  readonly submit: typeof answerAsk;
  readonly onEnded: (error: unknown) => void;
  readonly onAnswered: (key: string) => void;
}) {
  const t = getAdmiralT(language);
  const ct = getCommodoreT(language);
  const nav = useAdmiralNavigation();
  const ref = useRef<HTMLDivElement | null>(null);
  const appliedFocusNonceRef = useRef<number | null>(null);
  const [fadeBottom, setFadeBottom] = useState(false);

  const syncFade = useCallback(() => {
    const card = ref.current;
    if (!card) return;
    const next = card.scrollHeight - card.clientHeight > 1 && card.scrollTop + card.clientHeight < card.scrollHeight - 1;
    setFadeBottom((current) => (current === next ? current : next));
  }, []);

  useLayoutEffect(() => {
    const card = ref.current;
    if (!card) return;
    const host = card.closest<HTMLElement>(HOST_SELECTOR);
    const measure = () => {
      if (host) card.style.setProperty("--decision-cap", `${Math.round(host.clientHeight * CARD_CAP_RATIO)}px`);
      syncFade();
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    if (host) observer.observe(host);
    observer.observe(card);
    return () => observer.disconnect();
  }, [item.key, syncFade]);

  useLayoutEffect(() => {
    const card = ref.current;
    if (!focusChoice || !card) return;
    const target = card.querySelector<HTMLElement>(".group-card-choice-pick")
      ?? card.querySelector<HTMLElement>(".group-card-own");
    target?.focus({ preventScroll: true });
  }, [focusChoice]);

  useEffect(() => {
    if (focusNonce === null || appliedFocusNonceRef.current === focusNonce) return;
    appliedFocusNonceRef.current = focusNonce;
    const rafId = window.requestAnimationFrame(() => {
      const card = ref.current;
      if (!card || !card.isConnected) return;
      card.scrollIntoView?.({ block: "nearest" });
      card.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [focusNonce]);

  const askingCommodoreId = item.ask.commodoreId ?? item.delegation.commodoreId;
  const askingCommodoreAlias = item.ask.commodoreAlias ?? item.delegation.commodoreAlias;
  const isTaskforce = item.delegation.targetKind === "taskforce" && Boolean(item.delegation.taskforceId);
  const taskforceId = item.delegation.taskforceId ?? null;
  const taskforceTitle = item.delegation.taskforceName ?? item.delegation.commodoreAlias;

  const openObjective = useCallback(() => {
    if (!item.objectiveId) return;
    if (nav?.openObjective) {
      nav.openObjective(item.objectiveId, askingCommodoreId);
      return;
    }
    openObjectiveDetail({
      objectiveId: item.objectiveId,
      commodoreId: askingCommodoreId,
    });
  }, [item.objectiveId, askingCommodoreId, nav]);

  const openRoom = useCallback(() => {
    if (!taskforceId) return;
    if (nav?.openTaskforce) {
      nav.openTaskforce(taskforceId);
      return;
    }
    openTaskforce(taskforceId);
  }, [taskforceId, nav]);

  return (
    <div
      data-person-only=""
      ref={ref}
      className="commodore-decision-card workbench-avatar-panel"
      tabIndex={-1}
      data-testid="admiral-decision-card"
      data-admiral-ask-id={item.ask.id}
      data-admiral-delegation-id={item.delegation.id}
      data-fade-bottom={fadeBottom ? "" : undefined}
      onScroll={syncFade}
    >
      {item.objectiveId || isTaskforce ? (
        <div className="commodore-decision-card-head">
          <span className="commodore-decision-card-title">
            {item.objectiveTitle && <SwarmGlyph mode={item.executionMode} />}
            {item.objectiveId ? (item.objectiveTitle ?? askingCommodoreAlias) : taskforceTitle}
          </span>
          <button
            type="button"
            className="group-chat-link commodore-person-inbox-open"
            onClick={item.objectiveId ? openObjective : openRoom}
          >
            {item.objectiveId ? ct("commodore.inbox.open") : t("admiral.rail.action.openTaskforce")}
          </button>
        </div>
      ) : null}
      <AdmiralAskForm
        item={item}
        draft={draft}
        language={language}
        submit={submit}
        onEnded={onEnded}
        onAnswered={onAnswered}
        open={item.objectiveId ? openObjective : isTaskforce ? openRoom : undefined}
      />
    </div>
  );
}

/**
 * 제독 위임의 미응답 질문(`openAsks`)을 사령관 대화와 동일한 입력창 상단 결정 셸로 조립한다.
 */
export function useAdmiralDecisionDock({
  delegations,
  loaded,
  directAsks,
  language,
  quick = false,
  onQuickReturn,
  requestedAsk = null,
  onEnded,
}: {
  readonly delegations: readonly AdmiralDelegation[];
  /** 서버 상태를 받았는가. 받기 전의 빈 목록은 "질문이 없다"가 아니라 "아직 모른다"이다. */
  readonly loaded: boolean;
  readonly directAsks?: AdmiralDirectAsks | undefined;
  readonly language: AdmiralLanguage;
  readonly quick?: boolean;
  readonly onQuickReturn?: () => void;
  readonly requestedAsk?: AdmiralAskFocusRequest | null;
  readonly onEnded?: (message: string) => void;
}): AdmiralDecisionDock | null {
  const t = getAdmiralT(language);
  const ct = getCommodoreT(language);
  const nav = useAdmiralNavigation();
  const drafts = askDrafts.of(useFleetLead());
  const [pending, setPending] = useState<{
    item: AdmiralAskItem;
    index: number;
    drafts: typeof drafts;
    succeeded: boolean;
  } | null>(null);
  const [answeredKeys, setAnsweredKeys] = useState<readonly string[]>([]);
  const [focus, setFocus] = useState<{ readonly key: string | null; readonly index: number }>({ key: null, index: 0 });
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [appliedNonce, setAppliedNonce] = useState(() => requestedAsk && appliedRequests.has(requestedAsk) ? requestedAsk.nonce : null);
  const [cardFocusRequest, setCardFocusRequest] = useState<{ readonly key: string; readonly nonce: number } | null>(null);

  const allItems = useMemo(
    // 제독 상태를 받아야 어느 질문이 맡긴 일의 것인지 안다. 그 전에 직접 시킨 일로 보였다가 바뀌면 쓰던 답이 자리를 잃는다.
    () => mergeAdmiralAskItems(collectAdmiralAskItems(delegations), loaded ? directAsks?.items ?? [] : []),
    [delegations, directAsks, loaded],
  );
  const remaining = useMemo(
    // 제독에게 답한 질문이 사령관 쪽 목록에서 늦게 빠지는 동안 직접 시킨 일로 다시 보이지 않게 한다.
    () => allItems.filter((item) => !answeredKeys.some((key) => key === item.key || (item.answerDirectly && key.endsWith(`:${item.ask.id}`)))),
    [allItems, answeredKeys],
  );

  // 응답보다 먼저 서버 목록에서 빠져도 전송 중인 질문은 그대로 둔다.
  // 접거나 다른 질문으로 이동하면 늦게 온 응답이 초점을 가져가지 않는다.
  const active = quick && pending?.drafts === drafts && pending.item.key === openKey ? pending : null;
  const advancing = active?.succeeded === true && answeredKeys.includes(active.item.key);
  const items = useMemo(() => {
    if (!active || answeredKeys.includes(active.item.key) || remaining.some(item => item.key === active.item.key)) return remaining;
    const pinned = remaining.filter(item => item.ask.id !== active.item.ask.id);
    pinned.splice(active.index, 0, active.item);
    return pinned;
  }, [remaining, active, answeredKeys]);

  // 서버 상태가 질문 제거를 반영하면 로컬 answeredKeys에서 정리해 재질문 시 누락되지 않게 한다.
  useEffect(() => {
    if (answeredKeys.length === 0) return;
    const stillPresent = answeredKeys.filter((key) => allItems.some((item) => item.key === key || (item.answerDirectly && key.endsWith(`:${item.ask.id}`))));
    if (stillPresent.length !== answeredKeys.length) {
      setAnsweredKeys(stillPresent);
    }
  }, [allItems, answeredKeys]);

  // 사라진 질문의 초안 정리. 상태를 받기 전에 지우면 다시 연 화면에서 쓰던 답을 잃는다.
  useEffect(() => {
    // 직접 시킨 일의 답은 그 목록까지 받은 뒤에만 정리한다.
    const settled = (key: string): boolean => loaded && (!key.startsWith(DIRECT_PREFIX) || directAsks?.loaded === true);
    const liveKeys = new Set(allItems.map((item) => item.key));
    if (active) liveKeys.add(active.item.key);
    for (const key of drafts.keys()) {
      if (!liveKeys.has(key) && settled(key)) drafts.delete(key);
    }
  }, [allItems, directAsks?.loaded, drafts, loaded, active]);

  const requestedKey = requestedAsk ? `${requestedAsk.delegationId}:${requestedAsk.askId}` : null;
  const requestedIndex = requestedKey !== null ? items.findIndex((item) => item.key === requestedKey) : -1;
  const applyingRequest = requestedAsk !== null && appliedNonce !== requestedAsk.nonce && requestedIndex >= 0;

  const found = items.findIndex((item) => item.key === focus.key);
  const index = applyingRequest
    ? requestedIndex
    : items.length === 0
      ? 0
      : found >= 0
        ? found
        : advancing ? focus.index % items.length : Math.min(focus.index, items.length - 1);
  const current = items[index] ?? null;
  const currentKey = current?.key ?? null;
  const open = applyingRequest || (currentKey !== null && (advancing || openKey === currentKey));

  useEffect(() => {
    if (pending && (applyingRequest || advancing || !active)) setPending(null);
    if (applyingRequest && currentKey !== null && requestedAsk) {
      setFocus({ key: currentKey, index });
      setOpenKey(currentKey);
      setAppliedNonce(requestedAsk.nonce);
      appliedRequests.add(requestedAsk);
      setCardFocusRequest({ key: currentKey, nonce: requestedAsk.nonce });
      return;
    }
    if (currentKey !== null && (focus.key !== currentKey || focus.index !== index)) {
      setFocus({ key: currentKey, index });
    }
    if (advancing) {
      setOpenKey(currentKey);
      setCardFocusRequest(null);
    } else if (openKey !== null && openKey !== currentKey) {
      setOpenKey(null);
    }
  }, [applyingRequest, currentKey, index, requestedAsk, focus.key, focus.index, openKey, pending, active, advancing]);

  // 질문을 직접 접거나 마지막 답을 보냈을 때만 입력창으로 돌아간다.
  // 다른 곳에서 끝난 질문이나 응답을 기다리는 동안 연 메뉴의 초점은 건드리지 않는다.
  const collapseTarget = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    const toggle = collapseTarget.current;
    collapseTarget.current = null;
    if (!quick || open || (!toggle && !advancing)) return;
    const focused = document.activeElement;
    if (!focused || focused === document.body || focused === toggle) onQuickReturn?.();
  }, [quick, open, advancing, onQuickReturn]);

  const [shownKey, setShownKey] = useState<string | null>(null);
  useEffect(() => {
    if (open && currentKey !== null) {
      setShownKey(currentKey);
      return;
    }
    if (currentKey === null || shownKey !== currentKey) {
      setShownKey(null);
      return;
    }
    const timer = window.setTimeout(() => setShownKey(null), FOLD_MS);
    return () => window.clearTimeout(timer);
  }, [open, currentKey, shownKey]);

  const onEndedRef = useRef(onEnded);
  onEndedRef.current = onEnded;

  const handleEnded = useCallback(() => {
    onEndedRef.current?.(t("admiral.conversation.askEnded"));
  }, [t]);

  const markAnswered = useCallback((key: string) => {
    drafts.delete(key);
    setAnsweredKeys((prev) => (prev.includes(key) ? prev : [...prev, key]));
  }, [drafts]);

  const submitQuick = useCallback(async (item: AdmiralAskItem, answers: AdmiralAskAnswer["answers"]) => {
    const request = { item, index, drafts, succeeded: false };
    setPending(request);
    try {
      await answerAsk(item, answers);
      setPending(current => current === request ? { ...request, succeeded: true } : current);
    } catch (error) {
      // 종료된 질문도 카드에서 제거되지만, 내가 답을 보낸 경우에만 다음 질문을 연다.
      setPending(current => current === request ? null : current);
      throw error;
    }
  }, [index, drafts]);

  if (!current) return null;

  const draft = admiralAskDraft(current.key);

  const go = (step: number) => {
    if (items.length === 0) return;
    const nextIndex = (index + step + items.length) % items.length;
    const next = items[nextIndex];
    if (!next) return;
    setPending(null);
    setFocus({ key: next.key, index: nextIndex });
    setOpenKey(open ? next.key : null);
  };

  const toggleDetail = (toggle: HTMLButtonElement) => {
    collapseTarget.current = quick && open ? toggle : null;
    setPending(null);
    setFocus({ key: current.key, index });
    setOpenKey(open ? null : current.key);
  };

  const singleQuestionText = current.ask.questions.length === 1 ? current.ask.questions[0]!.text.trim() : "";
  const isCurrentTaskforce = current.delegation.targetKind === "taskforce";
  const currentSource = isCurrentTaskforce && current.ask.commodoreAlias
    ? `${current.delegation.taskforceName ?? current.delegation.commodoreAlias} (${current.ask.commodoreAlias})`
    : current.answerDirectly
      ? t("admiral.conversation.directAsk", { name: current.delegation.commodoreAlias })
      : current.ask.commodoreAlias ?? current.delegation.commodoreAlias;
  const kindLabel = ct("commodore.inbox.kind.ask");
  const heading = singleQuestionText
    ? `${currentSource} · ${singleQuestionText}`
    : `${currentSource} · ${formatAdmiralAttentionReason(current.ask.reason, language) ?? kindLabel}`;
  const collapseLabel = ct("commodore.decision.collapse");
  const showCard = open || shownKey === current.key;

  const line = (
    <div
      className={`commodore-decision-line${open ? " is-open is-compact" : ""}`}
      data-testid="admiral-decision-line"
    >
      {items.length > 1 ? (
        <span className="commodore-decision-nav">
          <button
            type="button"
            aria-label={ct("commodore.decision.prev")}
            onClick={() => go(-1)}
          >
            ‹
          </button>
          <span>{`${index + 1}/${items.length}`}</span>
          <button
            type="button"
            aria-label={ct("commodore.decision.next")}
            onClick={() => go(1)}
          >
            ›
          </button>
        </span>
      ) : null}
      {!open && <span className="commodore-decision-kind is-ask">{kindLabel}</span>}
      <button
        type="button"
        className={`commodore-decision-title${open ? " is-compact" : ""}`}
        aria-expanded={open}
        aria-label={open ? `${collapseLabel} — ${kindLabel} · ${heading}` : heading}
        data-testid="admiral-decision-toggle"
        onClick={event => toggleDetail(event.currentTarget)}
      >
        <span className="commodore-decision-title-text">{open ? `${currentSource} · ${collapseLabel}` : heading}</span>
        <MachineChip server={current.server ?? null} />
        <ChevronGlyph direction="up" className="commodore-decision-title-chev" />
      </button>
    </div>
  );

  const card = (
    <div className={`commodore-decision-detail${open ? " is-open" : ""}`} inert={!open} aria-hidden={!open || undefined}>
      <div className="commodore-decision-detail-in">
        {showCard ? (
          <AdmiralAskDecisionCard
            key={current.key}
            item={current}
            draft={draft}
            language={language}
            submit={quick ? submitQuick : answerAsk}
            focusChoice={advancing && !applyingRequest}
            focusNonce={open && !advancing && cardFocusRequest?.key === current.key ? cardFocusRequest.nonce : null}
            onEnded={handleEnded}
            onAnswered={markAnswered}
          />
        ) : null}
      </div>
    </div>
  );

  return {
    count: items.length,
    expandedAskKey: open ? current.key : null,
    line,
    card,
  };
}
