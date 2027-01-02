import type { ConsoleLocale } from "@fleet-console/i18n";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { AdmiralAvatar } from "../../../admiral/client/admiral-avatar.js";
import type { WorldQuestApprovalSummary } from "../../shared/world-types.js";
import type { TheWorldClientDeps } from "../deps.js";
import { getWorldT } from "../i18n/index.js";
import type { MusterNoteFrozenBatch } from "../standup/muster-note-delivery.js";
import type { StandupCommodoreEntry } from "../standup/standup-status-adapter.js";
import { standupApprovalKey, standupAskKey, standupReviewKey, useStandupSession } from "../standup/use-standup-session.js";
import { DecisionCard } from "./decide/decision-card.js";
import type { WorldDecision } from "./decide/decisions.js";
import { StandupFace } from "./decide/standup-face.js";
import "./decide/standup.css";
import { useDecisionKeys } from "./decide/use-decision-keys.js";
import { KitButton, KitStatus } from "./kit/world-kit.js";
import { useApprovalClock, WorldApprovalItem } from "./world-approval-card.js";
import { WorldIcon } from "./world-icons.js";
import { WorldMusterNote } from "./world-muster-note.js";

export interface WorldStandupOverlayProps {
  readonly open: boolean;
  readonly sessionOpen: boolean;
  /** 차례. 정할 것이 있던 사람들이며, 답을 마쳐도 점호가 끝날 때까지 남는다. */
  readonly entries: readonly StandupCommodoreEntry[];
  readonly allEntries: readonly StandupCommodoreEntry[];
  readonly unassignedApprovals?: readonly WorldQuestApprovalSummary[] | undefined;
  readonly decisions?: readonly WorldDecision[] | undefined;
  readonly totalCommodoreCount: number;
  readonly focusedCommodoreId: string | null;
  readonly clearedIds: ReadonlySet<string>;
  readonly deps: Pick<
    TheWorldClientDeps,
    | "commodore"
    | "renderCommodoreAsks"
    | "openCreateCommodore"
    | "answerApproval"
    | "renderApprovalDiff"
    | "renderApprovalLifeRing"
  > &
    Partial<
      Pick<
        TheWorldClientDeps,
        "readCommodores" | "subscribeCommodores" | "sendMessageToCommodore" | "renderApprovalCard" | "renderDecision"
      >
    >;
  readonly locale: ConsoleLocale | undefined;
  readonly onSelectCommodore: (commodoreId: string) => void;
  readonly onStepCommodore: (delta: -1 | 1) => void;
  readonly onCheckOffCommodore: (commodoreId: string, options?: { readonly quiet?: boolean | undefined }) => void;
  readonly onOpenChat: (actorId: string) => void;
  readonly onOpenObjective: (commodoreId: string, objectiveId: string) => void;
  readonly onResetCleared: () => void;
  readonly onClose: () => void;
}

type StandupView = "one" | "rest" | "other" | "note" | "sum";

interface StandupItem {
  /** 점호 동안의 처리와 미룸을 세는 열쇠(`ask:`, `approval:`, `review:`). */
  readonly key: string;
  readonly kind: "approval" | "ask" | "review";
  readonly node: ReactNode;
}

const isResting = (entry: StandupCommodoreEntry): boolean =>
  entry.status === "idle" && entry.report.goal === null && entry.report.activity.length === 0;

/**
 * 아침 점호. 정할 것이 있는 사람부터 한 명씩, 한 번에 하나씩 본다. 나머지는 한 장으로 본다.
 *
 * - 얼굴 줄이 곧 차례다. 끝난 사람에는 체크가 붙고 미룬 사람은 흐려진다.
 * - 숫자 키로 고르고 Enter로 답하고 다음 사람에게 간다. ←/→로 앞뒤 사람, Esc로 점호를 나간다.
 */
export const WorldStandupOverlay = memo(function WorldStandupOverlay({
  open,
  sessionOpen,
  entries,
  allEntries,
  unassignedApprovals = [],
  decisions = [],
  totalCommodoreCount,
  focusedCommodoreId,
  clearedIds,
  deps,
  locale,
  onSelectCommodore,
  onStepCommodore,
  onCheckOffCommodore,
  onOpenChat,
  onOpenObjective,
  onResetCleared,
  onClose,
}: WorldStandupOverlayProps) {
  const t = getWorldT(locale);
  const session = useStandupSession(sessionOpen, allEntries, focusedCommodoreId, unassignedApprovals);
  const firstView: StandupView = entries.length > 0 ? "one" : unassignedApprovals.length > 0 ? "other" : "rest";
  const [view, setView] = useState<StandupView>(firstView);
  const [logOpen, setLogOpen] = useState(false);
  const [noteSending, setNoteSending] = useState(false);
  const [savedBatch, setSavedBatch] = useState<MusterNoteFrozenBatch | null>(null);
  const dockRef = useRef<HTMLElement | null>(null);
  const primaryRef = useRef<HTMLButtonElement | null>(null);
  const queueRef = useRef<HTMLDivElement | null>(null);
  const touchedReviewRef = useRef<string | null>(null);

  const queueIds = useMemo(() => new Set(entries.map((entry) => entry.commodoreId)), [entries]);
  const rest = useMemo(() => allEntries.filter((entry) => !queueIds.has(entry.commodoreId)), [allEntries, queueIds]);
  const focused = allEntries.find((entry) => entry.commodoreId === focusedCommodoreId) ?? entries[0] ?? allEntries[0] ?? null;
  const allCleared = entries.length > 0 && entries.every((entry) => clearedIds.has(entry.commodoreId));
  const isLast = entries.every((entry) => entry.commodoreId === focused?.commodoreId || clearedIds.has(entry.commodoreId));
  const openUnassigned = unassignedApprovals.filter((approval) => !session.isDeferred(standupApprovalKey(approval.id)));
  const approvalNow = useApprovalClock(
    open && [...(focused?.pendingApprovals ?? []), ...unassignedApprovals].some((approval) => approval.expiresAt !== undefined),
  );

  const approvalDeps = useMemo(() => {
    const answerApproval = deps.answerApproval;
    if (!answerApproval) return deps;
    return {
      ...deps,
      answerApproval: async (id: string, decision: Parameters<typeof answerApproval>[1]) => {
        await answerApproval(id, decision);
        session.handle(standupApprovalKey(id));
      },
    };
  }, [deps, session]);

  const approvalItem = (approval: WorldQuestApprovalSummary): StandupItem => {
    const key = standupApprovalKey(approval.id);
    const shared = deps.renderApprovalCard?.({
      approvalId: approval.id,
      onOpenBrowserTab: onClose,
      onAnswered: () => session.handle(key),
    });
    return {
      key,
      kind: "approval",
      node: shared ?? (
        <WorldApprovalItem
          approval={approval}
          deps={approvalDeps}
          now={approvalNow}
          allowTestId={`world-standup-approval-allow-${approval.id}`}
          denyTestId={`world-standup-approval-deny-${approval.id}`}
        />
      ),
    };
  };

  const itemsOf = (entry: StandupCommodoreEntry): readonly StandupItem[] => [
    ...entry.pendingApprovals.map(approvalItem),
    ...entry.askIds.map((askId): StandupItem => ({
      key: standupAskKey(askId),
      kind: "ask",
      node: deps.renderCommodoreAsks(entry.commodoreId, askId, () => session.handle(standupAskKey(askId))),
    })),
    ...entry.reviewObjectives.map((objective): StandupItem => {
      const decision = decisions.find((item) => item.objectiveId === objective.objectiveId && item.kind !== "ask" && item.approval === null);
      return {
        key: standupReviewKey(objective.objectiveId),
        kind: "review",
        node: decision && deps.renderDecision ? (
          <>
            <h3 className="twk-decide-lead">{objective.title}</h3>
            {deps.renderDecision("person", decision.key)}
          </>
        ) : (
          <div className="twk-fx twk-stand-review">
            <span className="twk-main"><b>{objective.title}</b></span>
            <KitButton tone="soft" onClick={() => onOpenObjective(entry.commodoreId, objective.objectiveId)}>{t("theWorld.standup2.stand.openGoal")}</KitButton>
          </div>
        ),
      };
    }),
  ];

  const items = !open ? [] : view === "other" ? unassignedApprovals.map(approvalItem) : view === "one" && focused ? itemsOf(focused) : [];
  // 미룬 것은 나머지를 다 본 뒤에 다시 나온다.
  const item = items.find(({ key }) => !session.isDeferred(key)) ?? items[0] ?? null;
  const itemKey = item?.key ?? null;
  const person = view === "one" ? focused : null;

  useDecisionKeys(dockRef, itemKey, { enabled: open && item !== null, enterApproves: true });

  // 점호를 새로 열 때마다 첫 사람부터 본다. 대화를 열었다 돌아온 것은 새로 연 것이 아니다.
  useEffect(() => {
    if (!sessionOpen) return;
    setView(firstView);
    setSavedBatch(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 처음 열릴 때의 차례만 본다.
  }, [sessionOpen]);

  // 마을에서 사람을 누르거나 답을 마쳐 차례가 넘어가면 그 사람을 보인다.
  const shownIdRef = useRef(focusedCommodoreId);
  useEffect(() => {
    setLogOpen(false);
    if (shownIdRef.current === focusedCommodoreId) return;
    shownIdRef.current = focusedCommodoreId;
    if (focusedCommodoreId) setView((prev) => (prev === "note" ? prev : "one"));
  }, [focusedCommodoreId]);

  useEffect(() => {
    if (!sessionOpen || !allCleared) return;
    setView((prev) => (prev === "note" ? prev : openUnassigned.length > 0 ? "other" : "sum"));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 모두 끝난 그때 한 번만 넘긴다.
  }, [allCleared, sessionOpen]);

  // 검토는 부품이 끝났다고 알려 주지 않는다. 내가 누른 검토가 목록에서 빠지면 정한 것으로 센다.
  useEffect(() => {
    const touched = touchedReviewRef.current;
    if (!touched || allEntries.some((entry) => entry.reviewObjectives.some(({ objectiveId }) => standupReviewKey(objectiveId) === touched))) return;
    touchedReviewRef.current = null;
    session.handle(touched);
  }, [allEntries, session]);

  useEffect(() => {
    queueRef.current?.querySelector("[aria-selected='true']")?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [focusedCommodoreId, open, view]);

  const select = useCallback((commodoreId: string) => {
    setView("one");
    onSelectCommodore(commodoreId);
  }, [onSelectCommodore]);

  useEffect(() => {
    if (!open || view === "note") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.isComposing) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target && (/^(?:INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable)) return;
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        if (entries.length < 2) return;
        event.preventDefault();
        event.stopPropagation();
        setView("one");
        onStepCommodore(event.key === "ArrowLeft" ? -1 : 1);
      } else if (event.key === "Enter" && !event.repeat && !target?.closest("button, a") && primaryRef.current) {
        event.preventDefault();
        event.stopPropagation();
        primaryRef.current.click();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [entries.length, onStepCommodore, open, view]);

  const finish = () => setView("sum");
  const end = () => {
    if (noteSending) return;
    if (view === "sum" || entries.length === 0) onClose();
    else finish();
  };

  useEffect(() => {
    if (open) dockRef.current?.focus({ preventScroll: true });
  }, [open]);

  // Esc는 쓰던 칸에서 먼저 나오고, 그다음 점호를 마친 화면, 그다음 점호 밖이다. 오늘의 한마디는 제가 받는다.
  usePopupDismiss({
    open,
    surfaceRef: dockRef,
    dismissOnOutsidePointer: false,
    outsidePolicy: "topmost",
    onDismiss: (_reason, event) => {
      if (view === "note") return;
      const target = event?.target instanceof HTMLElement ? event.target : null;
      if (target && dockRef.current?.contains(target) && /^(?:INPUT|TEXTAREA)$/.test(target.tagName)) {
        dockRef.current.focus({ preventScroll: true });
        return;
      }
      end();
    },
  });

  if (!open) return null;

  const goNext = () => {
    if (!person) return;
    if (allCleared || (isLast && clearedIds.has(person.commodoreId)) || !queueIds.has(person.commodoreId)) {
      const waiting = entries.find((entry) => !clearedIds.has(entry.commodoreId));
      if (waiting) select(waiting.commodoreId);
      else finish();
      return;
    }
    onCheckOffCommodore(person.commodoreId);
  };
  const later = () => {
    if (!item) return;
    session.defer(item.key);
    if (items.some(({ key }) => key !== item.key && !session.isDeferred(key))) return;
    if (view === "other") finish();
    else if (person) onCheckOffCommodore(person.commodoreId, { quiet: true });
  };
  const closeNote = () => {
    setSavedBatch(null);
    setView(entries.length > 0 ? "one" : "rest");
  };
  const turnState = (entry: StandupCommodoreEntry): "done" | "later" | null => {
    if (!clearedIds.has(entry.commodoreId)) return null;
    return entry.attentionCount > 0 ? "later" : "done";
  };
  const canNote = typeof deps.sendMessageToCommodore === "function" && totalCommodoreCount > 0;
  const remaining = items.filter(({ key }) => !session.isDeferred(key)).length;

  return (
    <section
      ref={dockRef}
      className="twk twk-win twk-stand"
      role="region"
      aria-label={t("theWorld.standup2.stand.title")}
      tabIndex={-1}
      data-testid="world-standup"
      data-standup-view={view}
      onPointerDown={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
    >
      {view !== "sum" ? (
        <header className="twk-stand-head">
          <h3>{t("theWorld.standup2.stand.title")}</h3>
          <div ref={queueRef} className="twk-decide-queue" role="tablist" aria-label={t("theWorld.standup2.stand.queue")}>
            {entries.map((entry) => {
              const state = turnState(entry);
              const selected = view === "one" && focused?.commodoreId === entry.commodoreId;
              return (
                <button
                  key={entry.commodoreId}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  className={`twk-decide-turn${selected ? " is-on" : ""}${state ? ` is-${state}` : ""}`}
                  data-standup-commodore={entry.commodoreId}
                  title={entry.name}
                  aria-label={state ? t(state === "done" ? "theWorld.standup2.stand.turnDone" : "theWorld.standup2.stand.turnLater", { name: entry.name }) : entry.name}
                  onClick={() => select(entry.commodoreId)}
                >
                  <StandupFace entry={entry} size={28} />
                </button>
              );
            })}
            {unassignedApprovals.length > 0 ? (
              <button
                type="button"
                role="tab"
                aria-selected={view === "other"}
                className={`twk-decide-turn${view === "other" ? " is-on" : ""}${openUnassigned.length === 0 ? " is-later" : ""}`}
                title={t("theWorld.standup2.stand.other")}
                aria-label={t("theWorld.standup2.stand.other")}
                onClick={() => setView("other")}
              >
                <WorldIcon name="shield" size={18} />
              </button>
            ) : null}
          </div>
          {rest.length > 0 ? (
            <KitButton size="sm" on={view === "rest"} data-testid="world-standup-rest" onClick={() => setView("rest")}>
              {t("theWorld.standup2.stand.rest", { count: rest.length })}
            </KitButton>
          ) : null}
          <span className="twk-sp" />
          {canNote ? (
            <KitButton
              icon="note"
              size="sm"
              on={view === "note"}
              aria-pressed={view === "note"}
              data-testid="world-muster-note-open"
              disabled={noteSending}
              onClick={() => (view === "note" ? closeNote() : setView("note"))}
            >
              <span className="twk-stand-note-label">{t("theWorld.standup2.stand.note")}</span>
            </KitButton>
          ) : null}
          <KitButton size="sm" keyHint="Esc" data-testid="world-standup-end" disabled={noteSending} onClick={end}>{t("theWorld.standup2.stand.end")}</KitButton>
        </header>
      ) : null}

      {view === "note" && deps.sendMessageToCommodore ? (
        <WorldMusterNote
          standupEntries={allEntries}
          deps={{
            sendMessageToCommodore: deps.sendMessageToCommodore,
            readCommodores: deps.readCommodores,
            subscribeCommodores: deps.subscribeCommodores,
          }}
          locale={locale}
          initialResultBatch={savedBatch}
          onOpenChat={(actorId, batch) => {
            setSavedBatch(batch);
            onOpenChat(actorId);
          }}
          onClearSavedResult={() => setSavedBatch(null)}
          onSendingChange={setNoteSending}
          onClose={closeNote}
        />
      ) : allEntries.length === 0 ? (
        <div className="twk-decide-done">
          <p className="twk-sub">{t("theWorld.standup.emptyDesc")}</p>
          <KitButton icon="recruit" tone="pri" onClick={() => { onClose(); deps.openCreateCommodore(); }}>{t("theWorld.emptyWorld.cta")}</KitButton>
        </div>
      ) : view === "sum" ? (
        <>
          <div className="twk-stand-sum" data-testid="world-standup-summary" data-standup-summary-handled={session.summary.handled} data-standup-summary-deferred={session.summary.deferred}>
            <AdmiralAvatar state="idle" size={96} decorative />
            <div className="twk-main">
              <h2>{t(allCleared || entries.length === 0 ? "theWorld.standup2.stand.sumTitle" : "theWorld.standup2.stand.sumTitleOpen")}</h2>
              <p className="twk-sub">{t(decisions.length > 0 || session.summary.deferred > 0 ? "theWorld.standup2.stand.sumLater" : "theWorld.standup2.stand.sumAll")}</p>
              <dl>
                <div><dd>{session.summary.handled}</dd><dt className="twk-sub">{t("theWorld.standup2.stand.sumHandled")}</dt></div>
                <div><dd>{session.summary.deferred}</dd><dt className="twk-sub">{t("theWorld.standup2.stand.sumDeferred")}</dt></div>
                <div><dd>{rest.length}</dd><dt className="twk-sub">{t("theWorld.standup2.stand.sumFine")}</dt></div>
              </dl>
            </div>
          </div>
          <footer className="twk-stand-foot">
            {entries.length > 0 ? (
              <KitButton
                data-testid="world-standup-again"
                onClick={() => {
                  const waiting = entries.find((entry) => !clearedIds.has(entry.commodoreId));
                  if (waiting) select(waiting.commodoreId);
                  else {
                    onResetCleared();
                    setView("one");
                  }
                }}
              >
                {t(allCleared ? "theWorld.standup2.stand.again" : "theWorld.standup2.stand.resume")}
              </KitButton>
            ) : null}
            <span className="twk-sp" />
            <KitButton ref={primaryRef} tone="pri" size="lg" keyHint="Enter" onClick={onClose}>{t("theWorld.standup2.stand.close")}</KitButton>
          </footer>
        </>
      ) : view === "rest" ? (
        <>
          <div className="twk-scroll twk-stand-rest">
            <h3>{entries.length > 0 ? t("theWorld.standup2.stand.restTitle", { count: rest.length }) : t("theWorld.standup2.stand.restTitleAll")}</h3>
            {rest.filter((entry) => !isResting(entry)).map((entry) => (
              <div key={entry.commodoreId} className="twk-row">
                <button type="button" className="twk-row-hit" onClick={() => select(entry.commodoreId)}>
                  <StandupFace entry={entry} size={28} />
                  <b className="twk-one">{entry.name}</b>
                  <span className="twk-main twk-one">{entry.report.blocker ?? entry.report.goal ?? entry.report.progress ?? entry.summaryLine}</span>
                </button>
                {entry.status === "running" ? <KitStatus kind="work">{t("theWorld.standup2.stand.working")}</KitStatus>
                  : entry.status === "error" ? <KitStatus kind="err">{entry.statusLabel}</KitStatus> : null}
                <span className="twk-acts">
                  <KitButton size="sm" onClick={() => onOpenChat(entry.actorId)}>{t("theWorld.standup2.chat")}</KitButton>
                </span>
              </div>
            ))}
            {rest.some(isResting) ? (
              <div className="twk-stand-resting">
                {rest.filter(isResting).map((entry) => (
                  <button key={entry.commodoreId} type="button" className="twk-btn is-sm" onClick={() => select(entry.commodoreId)}>
                    <StandupFace entry={entry} size={22} />
                    {entry.name}
                  </button>
                ))}
                <span className="twk-sub">{t("theWorld.standup2.stand.resting")}</span>
              </div>
            ) : null}
          </div>
          <footer className="twk-stand-foot">
            <span className="twk-sp" />
            <KitButton ref={primaryRef} tone="pri" size="lg" keyHint="Enter" onClick={entries.length > 0 && !allCleared ? () => select((entries.find((entry) => !clearedIds.has(entry.commodoreId)) ?? entries[0]!).commodoreId) : entries.length > 0 ? finish : onClose}>
              {t(entries.length > 0 && !allCleared ? "theWorld.standup2.stand.resume" : "theWorld.standup2.stand.finish")}
            </KitButton>
          </footer>
        </>
      ) : (
        <>
          <div className="twk-scroll twk-stand-body">
            <div className="twk-stand-who">
              {person ? <StandupFace entry={person} size={88} /> : <span className="twk-badge"><WorldIcon name="shield" size={20} /></span>}
              <div className="twk-main">
                <h2>{person ? person.name : t("theWorld.standup2.stand.other")}</h2>
                {person ? (
                  <p className="twk-stand-facts">
                    {person.report.goal ? <span>{person.report.goal}</span> : null}
                    {person.report.progress ? <span className="twk-sub">{person.report.progress}</span> : null}
                    {remaining > 1 ? <KitStatus kind="ask">{t("theWorld.standup2.stand.left", { count: remaining })}</KitStatus> : null}
                  </p>
                ) : null}
                {person?.report.blocker ? <KitStatus kind="err">{person.report.blocker}</KitStatus> : null}
                {person && logOpen ? (
                  person.report.activity.length > 0
                    ? <ul className="twk-stand-log twk-sub">{person.report.activity.map((line, index) => <li key={index}>{line}</li>)}</ul>
                    : <p className="twk-sub">{t("theWorld.standup2.stand.logEmpty")}</p>
                ) : null}
              </div>
            </div>
            {item ? (
              <div
                data-standup-item={item.key}
                onClickCapture={(event) => {
                  if (item.kind === "review" && event.target instanceof Element && event.target.closest(".group-card-send:not(.is-quiet)")) touchedReviewRef.current = item.key;
                }}
              >
                <DecisionCard itemKey={item.key}>{item.node}</DecisionCard>
              </div>
            ) : (
              <p className="twk-det twk-stand-clear">
                <WorldIcon name="check" size={18} />
                <b>{t(person && queueIds.has(person.commodoreId) && person.status !== "error" ? "theWorld.standup2.stand.answered" : "theWorld.standup2.stand.nothing")}</b>
              </p>
            )}
          </div>
          <footer className="twk-stand-foot">
            {person ? <KitButton icon="chat" onClick={() => onOpenChat(person.actorId)}>{t("theWorld.standup2.chat")}</KitButton> : null}
            {person ? (
              <KitButton icon="clock" on={logOpen} aria-expanded={logOpen} data-standup-activity-toggle="true" onClick={() => setLogOpen((prev) => !prev)}>
                {t("theWorld.standup2.stand.log")}
              </KitButton>
            ) : null}
            {item ? <KitButton data-standup-defer-key={item.key} onClick={later}>{t("theWorld.standup2.later")}</KitButton> : null}
            <span className="twk-sp" />
            {item ? null : (
              <KitButton ref={primaryRef} tone="pri" size="lg" keyHint="Enter" data-testid="world-standup-next" onClick={goNext}>
                {t(isLast ? "theWorld.standup2.stand.finish" : "theWorld.standup2.stand.next")}
              </KitButton>
            )}
          </footer>
        </>
      )}
    </section>
  );
});
