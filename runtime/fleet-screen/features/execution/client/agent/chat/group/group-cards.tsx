import { MobileAskContext } from "./mobile-ask-context.js";
import { createDecisionDraft } from "../../../../shared/conversation/decision-draft.js";
import type { ConversationDecision, ConversationSpeaker, GroupConversationActions, GroupDecisionAnswer } from "../../../../shared/conversation/types.js";
import type { ConsoleLocale } from "@fleet-console/i18n";
import { resolveLocalizedText } from "@fleet-console/i18n/translate";
import * as React from "react";

import type { ObjectiveUseRequest } from "../../../../../computer-use/client/computer-screen-share.js";
import { StreamedMarkdown } from "../../streamed-markdown.js";
import { useUseRequestClock } from "../../use-request-card.js";
import { ApprovalComputerCard } from "../../../approval/cards.js";
import { getGroupT } from "./group-chat-i18n.js";
import { SpeakerMark } from "./speaker-mark.js";

/**
 * 대화 안 카드 — 사령관의 질문과 컴퓨터 사용 허용 요청.
 *
 * 어느 카드도 초점을 가져가지 않는다: 사람이 입력창에 치던 Enter 가 답이나 허용을 누르면 안 된다. 단추는 클릭이나 Tab 으로만
 * 닿고, 누르고 있는 Enter·Space 의 반복으로는 확정되지 않는다.
 *
 * 결정 카드의 글(질문·넘긴 이유·선택지 설명)은 대화 말풍선과 같은 마크다운 렌더(사이트 링크)로 그린다. 링크를 여는 길은 따로 두지
 * 않는다 — 말풍선의 앵커와 같은 자리에 서므로 그 표면의 링크 길(가운데 칸 문서 링크 라우터)을 그대로 탄다.
 * 경계)이 그대로 연다. 앵커는 단추 안에 두지 않는다: 선택지 이름은 단추 안 평문이고, 설명은 단추 밖 같은 줄 안에 선다.
 */

/**
 * 사령관 질문 카드 — 질문마다 선택지와 직접 답하기. 모든 질문에 답해야 계약의 `decision.answer`로 보낸다.
 * 실패하면 고른 것과 쓴 답을 지키고 사유 한 줄을 보인다.
 */
interface DecisionCardProps {
  readonly scrollQuestions?: boolean;
  readonly decision: ConversationDecision;
  readonly actions: GroupConversationActions | null;
  readonly asker: ConversationSpeaker | null;
  readonly language: ConsoleLocale | undefined;
  /** 답이 받아들여졌다 — 답 자체는 보드가 결정으로 남긴 대화 줄(`decision-answer`)로 그 시각 자리에 선다. */
  readonly onAnswered: (decisionId: string) => void;
}

export function DecisionCard(props: DecisionCardProps) {
  return <DecisionForm key={props.decision.id} {...props} />;
}

function DecisionForm({ decision, asker, language, onAnswered, scrollQuestions }: DecisionCardProps) {
  const t = getGroupT(language);
  const [localDraft] = React.useState(createDecisionDraft);
  const draft = decision.draft ?? localDraft;
  const snapshot = React.useSyncExternalStore(draft.subscribe, draft.read, draft.read);
  const { picks, texts } = snapshot;
  const mobile = React.useContext(MobileAskContext);
  const [notes, setNotes] = React.useState<Record<string, boolean>>({});
  // An empty array or string means the person cleared their answer.
  const untouched = (state: typeof snapshot, id: string) => state.picks[id] === undefined && state.texts[id] === undefined;
  const canFill = decision.questions.some(({ id, evidence }) => evidence && untouched(snapshot, id));
  const fill = () => draft.update((current) => {
    const next = { ...current.picks };
    for (const { id, evidence } of decision.questions) {
      if (evidence && untouched(current, id)) next[id] = evidence.selected;
    }
    return { ...current, picks: next };
  }, "fill");
  const [sending, setSending] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const [givingBack, setGivingBack] = React.useState(false);
  const [giveBackFailed, setGiveBackFailed] = React.useState(false);
  const locale = language ?? "en";
  const text = (value: Parameters<typeof resolveLocalizedText>[0] | undefined) => (value === undefined ? "" : resolveLocalizedText(value, locale));
  const handed = decision.handed;
  const giveBack = handed?.giveBack;
  const busy = sending || givingBack;
  // 맡은 이에게 돌려주기 — 성공하면 보드가 넘김을 걷어 카드가 다시 그려진다. 실패는 한 줄로 말하고 카드를 그대로 둔다.
  const returnToHandler = async () => {
    if (!giveBack || busy) return;
    setGivingBack(true);
    setGiveBackFailed(false);
    try { await giveBack.run(); } catch { setGiveBackFailed(true); } finally { setGivingBack(false); }
  };
  const answered = (questionId: string) => (picks[questionId]?.length ?? 0) > 0 || (texts[questionId] ?? "").trim().length > 0;
  const ready = decision.questions.every((question) => answered(question.id));
  const submitPath = decision.answer;

  const toggle = (questionId: string, optionId: string, multi: boolean) => draft.update((current) => {
    const now = current.picks[questionId] ?? [];
    const on = now.includes(optionId);
    const selected = multi ? (on ? now.filter((id) => id !== optionId) : [...now, optionId]) : (on ? [] : [optionId]);
    // 단일 선택을 바꿀 때 이전 직접 답이나 설명을 새 선택에 붙이지 않는다.
    return {
      picks: { ...current.picks, [questionId]: selected },
      texts: mobile && !multi ? { ...current.texts, [questionId]: "" } : current.texts,
    };
  });

  const submit = async () => {
    if (!submitPath || busy || !ready || draft.read() !== snapshot) return;
    const answers: GroupDecisionAnswer[] = decision.questions.map((question) => ({
      questionId: question.id,
      selectedOptionIds: picks[question.id] ?? [],
      text: (texts[question.id] ?? "").trim(),
    }));
    setSending(true);
    setFailed(false);
    try {
      await submitPath(answers);
      onAnswered(decision.id);
    } catch {
      setFailed(true);
    } finally {
      setSending(false);
    }
  };

  const many = decision.questions.length > 1;
  const inlineSend = !scrollQuestions && decision.questions.length > 0;
  const hasEvidence = decision.questions.some((q) => q.evidence);
  const hasFoot = !inlineSend || failed || giveBackFailed || Boolean(decision.route) || hasEvidence || Boolean(giveBack);
  const sendLabel = sending ? t("group.decision.sending") : t(many ? "group.decision.sendAll" : "group.decision.send");
  const summary = mobile && ready && !sending ? decision.questions.map((q) => {
    const ids = picks[q.id] ?? [];
    const choice = q.multiSelect && ids.length ? mobile.selected(ids.length) : q.options.find(o => ids.includes(o.id))?.label;
    return [choice, texts[q.id]?.trim()].filter(Boolean).join(" — ");
  }).join(" · ") : "";
  const sendButton = (
    <button type="button" className="group-card-send" disabled={!submitPath || !ready || busy} onClick={() => { void submit(); }}>
      {summary && <span className="group-card-answer-preview">{summary}</span>}{sendLabel}
    </button>
  );
  const idBase = React.useId();
  const questions = decision.questions.map((question, at) => {
    const count = picks[question.id]?.length ?? 0;
    // 복원한 초안에 두 값이 모두 있으면 글은 추가 설명이다.
    const note = mobile && count > 0 && (question.multiSelect || notes[question.id] || texts[question.id]);
    const label = note ? mobile.note : count > 0 && decision.noteLabel ? text(decision.noteLabel) : t("group.decision.own");
    const ownInput = (
      <input
        className="group-card-own"
        type="text"
        value={texts[question.id] ?? ""}
        maxLength={decision.answerMaxLength}
        disabled={busy}
        placeholder={label}
        aria-label={label}
        onChange={(event) => {
          const value = event.target.value;
          draft.update((current) => ({
            picks: mobile && !question.multiSelect && !note ? { ...current.picks, [question.id]: [] } : current.picks,
            texts: { ...current.texts, [question.id]: value },
          }));
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.repeat) return;
          event.preventDefault();
          void submit();
        }}
      />
    );
    const selection = question.options.length > 0
      ? t(question.multiSelect ? "group.decision.chooseMany" : "group.decision.chooseOne")
      : null;
    const isLast = at === decision.questions.length - 1;
    return (
      <div key={question.id} className="group-card-question">
        {question.header || selection ? (
          <span className="group-card-header">{[question.header, selection].filter(Boolean).join(" · ")}</span>
        ) : null}
        <div className="group-card-title">{many ? <span className="group-card-title-no">{at + 1}. </span> : null}<CardMarkdown text={question.text} language={locale} lead /></div>
        {question.evidence ? (
          <div className="group-card-source">
            {t("group.decision.source", {
              answer: question.options.filter((option) => question.evidence!.selected.includes(option.id)).map((option) => option.label).join(", "),
              date: new Date(question.evidence.at).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" }),
              reason: question.evidence.reason,
            })}
          </div>
        ) : null}
        {question.options.map((option) => {
          const on = (picks[question.id] ?? []).includes(option.id);
          const subId = `${idBase}-${question.id}-${option.id}`;
          // 줄 전체가 선택지다 — 단추(이름)의 클릭·Enter·Space 도 여기로 올라와 한 번 고른다. 설명 속 조작 요소(링크·코드 복사
          // 단추·펼침 머리 등)의 클릭은 고르지 않는다: 링크는 그대로 위로 흘려 링크 길이 열고, 나머지는 제 일만 한다.
          const onRow = (event: React.MouseEvent<HTMLDivElement>) => {
            if (busy) return;
            const control = (event.target as Element).closest(ROW_CONTROLS);
            if (control && control !== event.currentTarget && event.currentTarget.contains(control) && !control.classList.contains("group-card-choice-pick")) return;
            if (mobile && !question.multiSelect) setNotes(prev => ({ ...prev, [question.id]: false }));
            toggle(question.id, option.id, question.multiSelect);
          };
          return (
            <div key={option.id} className={`group-card-choice${on ? " is-on" : ""}${busy ? " is-disabled" : ""}`} onClick={onRow}>
              <button
                type="button"
                className="group-card-choice-pick"
                aria-pressed={on}
                aria-describedby={option.description ? subId : undefined}
                disabled={busy}
              >
                <span className="group-card-key" data-single={!question.multiSelect || undefined} aria-hidden="true">
                  {on ? (question.multiSelect ? "✓" : "●") : null}
                </span>
                <span className="group-card-choice-text">{option.label}</span>
              </button>
              {option.description ? <div id={subId} className="group-card-choice-sub"><CardMarkdown text={option.description} language={locale} /></div> : null}
            </div>
          );
        })}
        {mobile && question.multiSelect && <span aria-live="polite">{mobile.selected(count)}</span>}
        {mobile && !question.multiSelect && count > 0 && (
          <button type="button" className="group-chat-link" disabled={busy} onClick={() => {
            if (note) draft.update(current => ({
              picks: { ...current.picks, [question.id]: [] },
              texts: { ...current.texts, [question.id]: "" },
            }));
            setNotes(prev => ({ ...prev, [question.id]: !note }));
          }}>{note ? t("group.decision.own") : mobile.addNote}</button>
        )}
        {inlineSend && isLast ? (
          <div className="group-card-own-row">
            {ownInput}
            {sendButton}
          </div>
        ) : ownInput}
      </div>
    );
  });
  return (
    <section data-person-only="" className="group-card is-decision" aria-label={t("group.decision.badge")} onKeyDown={ignoreRepeat}>
      <div className="group-card-head">
        {asker ? <SpeakerMark speaker={asker} size="sm" /> : null}
        <span className="group-card-who">{asker ? `${asker.name} · ${t("group.decision.badge")}` : t("group.decision.badge")}</span>
        {decision.handler && !handed ? <span className="group-card-handler">{text(decision.handler)}</span> : null}
        {decision.open ? <button type="button" className="group-chat-link" onClick={decision.open}>{t("group.decision.open")}</button> : null}
      </div>
      {handed ? (
        <div className="group-card-handed"><span className="group-card-handed-label">{text(handed.label)}</span><CardMarkdown text={handed.reason} language={locale} lead /></div>
      ) : null}
      {scrollQuestions ? <div className="group-card-questions">{questions}</div> : questions}
      {hasFoot ? (
        <div className="group-card-foot">
          {failed ? <span className="group-card-error" role="alert">{t("group.decision.failed")}</span>
            : giveBackFailed ? <span className="group-card-error" role="alert">{t("group.decision.giveBackFailed")}</span>
            : decision.route ? <span className="group-card-route">{text(decision.route)}</span>
            : <span />}
          {hasEvidence ? (
            <button type="button" className="group-card-send is-quiet" disabled={busy || !canFill} onClick={fill}>{t("group.decision.fill")}</button>
          ) : null}
          {giveBack ? (
            <button type="button" className="group-card-send is-quiet" disabled={busy} onClick={() => { void returnToHandler(); }}>{text(giveBack.label)}</button>
          ) : null}
          {inlineSend ? null : sendButton}
        </div>
      ) : null}
    </section>
  );
}

/** 허용 요청 카드 — 컴퓨터 사용은 승인 카드로 그린다. */
export function UseRequestGroupCard({ request }: { readonly request: ObjectiveUseRequest }) {
  const now = useUseRequestClock(true);
  return <ApprovalComputerCard id={request.id} objectiveId={request.objectiveId} expiresAt={request.expiresAt} now={now} />;
}

/** 선택지 줄 안에서 제 일을 하는 조작 요소 — 이 안을 누른 클릭은 선택지를 고르지 않는다(고르는 단추 자신은 예외). */
const ROW_CONTROLS = "a, button, summary, input, select, textarea, label, [role=\"button\"], [role=\"link\"], [tabindex]";

/** 카드 안 글 — 말풍선의 마크다운 렌더(사이트 링크 포함)를 쓰고 글꼴·잉크는 카드 자리를 따른다. `lead` 는 앞 글자(번호·머리말)와 한 줄로 잇는다. */
function CardMarkdown({ text, language, lead = false }: { readonly text: string; readonly language: ConsoleLocale; readonly lead?: boolean }) {
  return <StreamedMarkdown text={text} streaming={false} className={`markdown-body group-card-md${lead ? " is-lead" : ""}`} language={language} siteLinks />;
}

/** 누르고 있는 Enter·Space 의 반복은 카드 안에서 멈춘다 — 두 번째 확정이 나가지 않는다. */
function ignoreRepeat(event: React.KeyboardEvent<HTMLElement>): void {
  if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
}
