import type { ConsoleLocale } from "@fleet-console/i18n";
import * as React from "react";
import { ChevronGlyph } from "@fleet-console/ui/react";
import { StreamedMarkdown } from "../../streamed-markdown.js";
import { ChatReferenceContext } from "../chat-reference.js";
import type { BoardActionRecordRequest } from "./group-conversation.js";
import { getGroupT } from "./group-chat-i18n.js";
import type { RelayOpener } from "./group-relay.js";
import { SpeakerMark } from "./speaker-mark.js";
import type {
  BoardActionEntry,
  DispatchExchange,
  DispatchFlowGroup,
  DispatchObjectiveNode,
  DispatchStep,
  NoteEntry,
} from "./dispatch-flow-model.js";
import "./dispatch-flow.css";

const TIME_FORMATS = {
  en: new Intl.DateTimeFormat("en", { hour: "2-digit", minute: "2-digit" }),
  ko: new Intl.DateTimeFormat("ko", { hour: "2-digit", minute: "2-digit" }),
};

const COMPRESS_STEP_THRESHOLD = 5;
const COMPRESS_VISIBLE_TAIL = 4;

function formatTime(at: number | null, language: ConsoleLocale | undefined): string | null {
  return at === null ? null : TIME_FORMATS[language ?? "en"].format(new Date(at));
}

export function formatTimeRange(startedAt: number | null, endedAt: number | null, language: ConsoleLocale | undefined): string | null {
  if (startedAt === null) return formatTime(endedAt, language);
  if (endedAt === null || startedAt === endedAt) return formatTime(startedAt, language);
  const fmt = TIME_FORMATS[language ?? "en"];
  const start = fmt.format(new Date(startedAt));
  const end = fmt.format(new Date(endedAt));
  if (start === end) return start;
  if (typeof fmt.formatRange === "function") {
    return fmt.formatRange(new Date(startedAt), new Date(endedAt));
  }
  return `${start}–${end}`;
}

function conciseExcerpt(text: string, max = 220): string {
  const cleaned = text.replace(/\r?\n+/g, "\n").trim();
  return cleaned.length > max ? `${cleaned.slice(0, max - 1)}…` : cleaned;
}

function openEntry(
  onOpenRecord: ((request: BoardActionRecordRequest) => void) | undefined,
  entry: BoardActionEntry | null,
): (() => void) | null {
  if (!onOpenRecord || !entry) return null;
  const objectiveId = entry.target?.id?.trim() || entry.objectiveId.trim();
  if (!objectiveId) return null;
  return () => onOpenRecord({ objectiveId, entryId: entry.id, at: entry.at });
}

/** 목표 상세 패널의 단계와 선택한 단계의 상세 내용. */
export const DispatchFlowBlock = React.memo(function DispatchFlowBlock({
  group,
  language,
  onOpenRecord,
  openLabel,
}: {
  readonly group: DispatchFlowGroup;
  readonly language: ConsoleLocale | undefined;
  readonly onOpenRecord: ((request: BoardActionRecordRequest) => void) | undefined;
  readonly openLabel?: string | undefined;
}) {
  const t = getGroupT(language);
  const references = React.useContext(ChatReferenceContext);
  const [selectedStepId, setSelectedStepId] = React.useState<string | null>(null);
  const [expandedStepTargets, setExpandedStepTargets] = React.useState<Readonly<Record<string, boolean>>>({});
  const isMultiTarget = group.targets.length >= 2;

  const selectedStep = React.useMemo<{ readonly target: DispatchObjectiveNode; readonly step: DispatchStep } | null>(() => {
    if (!selectedStepId) return null;
    for (const target of group.targets) {
      const step = target.steps.find((candidate) => candidate.id === selectedStepId && candidate.reason.length > 0);
      if (step) return { target, step };
    }
    return null;
  }, [group.targets, selectedStepId]);

  const renderTargetBody = (target: DispatchObjectiveNode) => {
    const mark = target.targetId && references?.mark ? references.mark(target.targetId) : null;
    const openTarget = openEntry(onOpenRecord, target.openableEntry);
    const isExpandedSteps = Boolean(expandedStepTargets[target.key]);
    const hiddenLeadCount = !isExpandedSteps && target.steps.length > COMPRESS_STEP_THRESHOLD
      ? target.steps.length - COMPRESS_VISIBLE_TAIL
      : 0;
    const selectedInHidden = hiddenLeadCount > 0 && target.steps.slice(0, hiddenLeadCount).some((step) => step.id === selectedStepId);
    const actualHidden = selectedInHidden ? 0 : hiddenLeadCount;
    const visibleSteps = actualHidden > 0 ? target.steps.slice(actualHidden) : target.steps;

    return (
      <>
        <div className="dispatch-flow-node-head">
          {openTarget ? (
            <button
              type="button"
              className="dispatch-flow-node-target"
              title={openLabel}
              aria-label={openLabel ? `${openLabel} · ${target.title}` : target.title}
              onClick={openTarget}
            >
              {mark ? <span className="dispatch-flow-node-mark" aria-hidden="true">{mark}</span> : null}
              <span className="dispatch-flow-node-title" data-objective-title={target.targetId}>{target.title}</span>
              <span className="dispatch-flow-open-glyph" aria-hidden="true">↗</span>
            </button>
          ) : (
            <span className="dispatch-flow-node-target">
              {mark ? <span className="dispatch-flow-node-mark" aria-hidden="true">{mark}</span> : null}
              <span className="dispatch-flow-node-title" data-objective-title={target.targetId}>{target.title}</span>
            </span>
          )}
        </div>

        <div className="dispatch-flow-steps">
          {actualHidden > 0 ? (
            <>
              <button
                type="button"
                className="dispatch-flow-step-more"
                onClick={() => setExpandedStepTargets((prev) => ({ ...prev, [target.key]: true }))}
              >
                {t("group.dispatch.earlierSteps", { count: actualHidden })}
              </button>
              <span className="dispatch-flow-step-arrow" aria-hidden="true">→</span>
            </>
          ) : null}
          {visibleSteps.map((step, stepIndex) => {
            const hasReason = step.reason.length > 0;
            const isSelected = selectedStepId === step.id;
            const cls = `dispatch-flow-step is-${step.tone}${step.isEarlier ? " is-earlier" : ""}${isSelected ? " is-selected" : ""}`;
            const prefix = hasReason ? "◆ " : "";
            const stepTime = formatTime(step.at, language);
            return (
              <React.Fragment key={step.id}>
                {stepIndex > 0 ? <span className="dispatch-flow-step-arrow" aria-hidden="true">→</span> : null}
                {hasReason ? (
                  <button
                    type="button"
                    className={cls}
                    data-entry-id={step.id}
                    aria-expanded={isSelected}
                    aria-label={t("group.dispatch.reasonToggle", { action: step.action })}
                    title={stepTime ? `${step.action} · ${stepTime}` : step.action}
                    onClick={() => setSelectedStepId((current) => (current === step.id ? null : step.id))}
                  >
                    <span>{prefix}{step.action}</span>
                    {step.statusText ? <span className="dispatch-flow-step-status">· {step.statusText}</span> : null}
                  </button>
                ) : (
                  <span className={cls} data-entry-id={step.id} title={stepTime ? `${step.action} · ${stepTime}` : undefined}>
                    <span>{prefix}{step.action}</span>
                    {step.statusText ? <span className="dispatch-flow-step-status">· {step.statusText}</span> : null}
                  </span>
                )}
              </React.Fragment>
            );
          })}
        </div>
      </>
    );
  };

  const renderStepDetails = () => (
    selectedStep ? (
      <div className="dispatch-flow-reason" role="region" aria-label={t("group.dispatch.reasonHeading", { action: selectedStep.step.action })}>
        <div className="dispatch-flow-reason-head">
          <span className="dispatch-flow-reason-title">
            ◆ {isMultiTarget ? `${selectedStep.target.title} · ` : ""}{t("group.dispatch.reasonHeading", { action: selectedStep.step.action })}
          </span>
          <span className="dispatch-flow-reason-meta">
            {formatTime(selectedStep.step.at, language) ? (
              <span className="dispatch-flow-reason-time">{formatTime(selectedStep.step.at, language)}</span>
            ) : null}
            <button
              type="button"
              className="dispatch-flow-collapse"
              onClick={() => setSelectedStepId(null)}
            >
              {t("group.dispatch.reasonClose")}
            </button>
          </span>
        </div>
        <StreamedMarkdown text={selectedStep.step.reason} streaming={false} className="group-chat-md markdown-body" language={language} />
      </div>
    ) : null
  );

  return (
    <div className="dispatch-flow" data-entry-ids={group.entryIds.join(" ")} aria-label={t("group.dispatch.aria")} role="group">
      {group.targets.map((target) => (
        <div key={target.key} className="dispatch-flow-compact-body">
          {renderTargetBody(target)}
        </div>
      ))}
      {renderStepDetails()}
    </div>
  );
});

/**
 * 지휘관 자문(consult)·사람 확인 질문/답변(ask) 카드.
 * 자문은 1줄 리본으로 기본 접어 두고, 클릭 또는 reveal 점프 시 질문·답변을 한 카드로 펼친다.
 * 전달 실패가 있을 때만 오류 누락을 막기 위해 자동으로 펼친다.
 */
export const DispatchExchangeCard = React.memo(function DispatchExchangeCard({
  exchange,
  language,
  onOpenRelay,
  onOpenRecord,
  openLabel,
  revealedEntryId,
  revealedNonce,
  rowKey,
  onStickyStateChange,
}: {
  readonly exchange: DispatchExchange;
  readonly language: ConsoleLocale | undefined;
  readonly onOpenRelay: RelayOpener | undefined;
  readonly onOpenRecord: ((request: BoardActionRecordRequest) => void) | undefined;
  readonly openLabel?: string | undefined;
  readonly revealedEntryId?: string | null | undefined;
  readonly revealedNonce?: number | null | undefined;
  readonly rowKey?: string | undefined;
  readonly onStickyStateChange?: ((rowKey: string, sticky: boolean) => void) | undefined;
}) {
  const t = getGroupT(language);
  const references = React.useContext(ChatReferenceContext);
  const [userExpanded, setUserExpanded] = React.useState<boolean | null>(null);
  React.useEffect(() => {
    if (!rowKey || !onStickyStateChange) return;
    onStickyStateChange(rowKey, userExpanded !== null);
  }, [onStickyStateChange, rowKey, userExpanded]);
  const [appliedRevealKey, setAppliedRevealKey] = React.useState<string | null>(null);
  const revealedHere = revealedEntryId != null && exchange.entryIds.includes(revealedEntryId);
  const revealKey = revealedHere && revealedEntryId ? `${revealedNonce ?? ""}:${revealedEntryId}` : null;
  if (exchange.kind === "consult" && revealKey && appliedRevealKey !== revealKey) {
    setAppliedRevealKey(revealKey);
    if (userExpanded !== true) setUserExpanded(true);
  } else if (!revealKey && appliedRevealKey !== null) {
    setAppliedRevealKey(null);
  }
  const rootEntryId = revealedHere ? revealedEntryId : exchange.entryIds[0]!;

  if (exchange.kind === "consult") {
    const isPending = !exchange.replyEntry;
    const hasFailure = Boolean(exchange.failureText);
    const forceOpen = hasFailure;
    const expanded = forceOpen || (userExpanded ?? false);
    const timeRange = formatTimeRange(exchange.askedAt, exchange.repliedAt, language);
    const askTime = formatTime(exchange.askedAt, language);
    const replyTime = formatTime(exchange.repliedAt, language);
    const status = hasFailure
      ? { label: t("group.delegation.failed"), tone: "fail" as const }
      : exchange.replyEntry && exchange.noAdvice
        ? { label: t("group.consult.noAdvice"), tone: "neutral" as const }
        : exchange.replyEntry
          ? { label: t("group.dispatch.consultDone"), tone: "done" as const }
          : { label: t("group.dispatch.consultPending"), tone: "active" as const };

    if (!expanded) {
      return (
        <div
          className="dispatch-flow"
          data-entry-id={rootEntryId}
          data-entry-ids={exchange.entryIds.join(" ")}
        >
          <button
            type="button"
            className={`dispatch-flow-ribbon${isPending ? " is-live" : ""}`}
            aria-expanded={false}
            aria-label={t("group.dispatch.consultExpand")}
            onClick={() => setUserExpanded(true)}
          >
            <span className="dispatch-flow-ribbon-chain">
              <span className="dispatch-flow-ribbon-single">
                <SpeakerMark speaker={exchange.commander} size="sm" />
                <span className="dispatch-flow-ribbon-title">{exchange.commander.name}</span>
                <span className="dispatch-flow-ribbon-trail">
                  <span>{t("group.dispatch.consultLabel")}</span>
                  <span className="dispatch-flow-sep" aria-hidden="true">·</span>
                  {exchange.askEntry && exchange.replyEntry ? (
                    <>
                      <span>{t("group.dispatch.consultQuestion")}</span>
                      <span className="dispatch-flow-ribbon-arrow" aria-hidden="true">→</span>
                      <span className={`dispatch-flow-ribbon-state is-${status.tone}`}>{t("group.dispatch.consultAnswer")}</span>
                    </>
                  ) : exchange.replyEntry ? (
                    <span className={`dispatch-flow-ribbon-state is-${status.tone}`}>{t("group.dispatch.consultAnswer")}</span>
                  ) : (
                    <span className={`dispatch-flow-ribbon-state is-${status.tone}`}>{t("group.dispatch.consultQuestion")}</span>
                  )}
                </span>
              </span>
            </span>
            <span className="dispatch-flow-ribbon-meta">
              <span className={`dispatch-flow-live-status is-${status.tone}`}>
                <span className={isPending ? "dispatch-flow-live-dot" : "dispatch-flow-live-status-dot"} aria-hidden="true" />
                <span>{status.label}</span>
              </span>
              {timeRange ? <span>{timeRange}</span> : null}
              <ChevronGlyph direction="down" className="dispatch-flow-ribbon-chev" />
            </span>
          </button>
        </div>
      );
    }

    const isDoneCard = !isPending && !hasFailure && !exchange.noAdvice;
    return (
      <div
        className={`dispatch-exchange${isPending ? " is-live" : ""}${isDoneCard ? " is-done" : ""}${hasFailure ? " has-error" : ""}`}
        data-entry-id={rootEntryId}
        data-entry-ids={exchange.entryIds.join(" ")}
      >
        <div className="dispatch-flow-head">
          <span className="dispatch-flow-head-left">
            {isPending ? <span className="dispatch-flow-live-dot" aria-hidden="true" /> : null}
            <span>{t("group.dispatch.consultPair", { name: exchange.commodore.name })}</span>
            {timeRange ? (
              <>
                <span className="dispatch-flow-sep" aria-hidden="true">·</span>
                <span className="dispatch-flow-head-time">{timeRange}</span>
              </>
            ) : null}
          </span>
          <div className="dispatch-flow-node-actions">
            {onOpenRelay ? (
              <button
                type="button"
                className="dispatch-flow-open"
                aria-haspopup="dialog"
                onClick={(event) => onOpenRelay(exchange.openEntryId, event.currentTarget)}
              >
                <span>{t("group.dispatch.consultOpen")}</span>
                <span aria-hidden="true">↗</span>
              </button>
            ) : null}
            {forceOpen ? null : (
              <button
                type="button"
                className="dispatch-flow-collapse"
                aria-expanded={true}
                onClick={() => setUserExpanded(false)}
              >
                <span>{t("group.dispatch.collapseShort")}</span>
                <ChevronGlyph direction="down" className="dispatch-flow-collapse-chev" />
              </button>
            )}
          </div>
        </div>
        <div className="dispatch-exchange-head">
          <span className="dispatch-exchange-pair">
            <SpeakerMark speaker={exchange.commander} size="sm" />
            <span>{exchange.commander.name}</span>
            <span className="dispatch-exchange-sep" aria-hidden="true">⇄</span>
            <SpeakerMark speaker={exchange.commodore} size="sm" />
            <span>{exchange.commodore.name}</span>
          </span>
          <span className={`dispatch-flow-live-status is-${status.tone}`}>
            <span className={isPending ? "dispatch-flow-live-dot" : "dispatch-flow-live-status-dot"} aria-hidden="true" />
            <span>{status.label}</span>
          </span>
        </div>
        <div className="dispatch-exchange-body">
          {exchange.questionText ? (
            <div className="dispatch-exchange-row">
              <div className="dispatch-exchange-row-head">
                <span className="dispatch-exchange-label">{t("group.dispatch.consultQuestion")}</span>
                {askTime ? <span className="dispatch-exchange-time">{askTime}</span> : null}
              </div>
              <p className="dispatch-exchange-text">{conciseExcerpt(exchange.questionText, 240)}</p>
            </div>
          ) : null}
          {exchange.replyText || exchange.noAdvice ? (
            <div className="dispatch-exchange-reply">
              <div className="dispatch-exchange-row-head">
                <span className="dispatch-exchange-label">{t("group.dispatch.consultAnswer")}</span>
                {replyTime ? <span className="dispatch-exchange-time">{replyTime}</span> : null}
              </div>
              <p className="dispatch-exchange-text">
                {exchange.noAdvice ? t("group.consult.noAdvice") : conciseExcerpt(exchange.replyText ?? "", 240)}
              </p>
            </div>
          ) : isPending ? (
            <div className="dispatch-exchange-waiting">
              <span className="dispatch-flow-live-dot" aria-hidden="true" />
              <span>{t("group.dispatch.consultWaitingBody")}</span>
            </div>
          ) : null}
          {exchange.failureText ? (
            <div className="dispatch-alert" role="alert">
              <div className="dispatch-alert-title">✕ {t("group.delegation.failed")}</div>
              <div className="dispatch-alert-body">{exchange.failureText}</div>
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  // kind === "ask"
  const mark = exchange.targetId && references?.mark ? references.mark(exchange.targetId) : null;
  const openTarget = openEntry(onOpenRecord, exchange.openableEntry);
  const badgeText = exchange.answerEntry ? t("group.dispatch.askAnswered") : exchange.statusText;

  return (
    <div
      className="dispatch-exchange"
      data-entry-id={rootEntryId}
      data-entry-ids={exchange.entryIds.join(" ")}
    >
      <div className="dispatch-exchange-head">
        <span className="dispatch-exchange-pair">
          {mark ? <span className="dispatch-flow-ribbon-mark" aria-hidden="true">{mark}</span> : null}
          <span>{t("group.dispatch.askHeading")}</span>
          {exchange.targetTitle ? (
            <>
              <span className="dispatch-exchange-sep" aria-hidden="true">·</span>
              <span>{exchange.targetTitle}</span>
            </>
          ) : null}
        </span>
        <div className="dispatch-flow-node-actions">
          {badgeText ? (
            <span className={`dispatch-flow-state ${exchange.answerEntry ? "is-done" : "is-warn"}`}>{badgeText}</span>
          ) : null}
          {openTarget ? (
            <button type="button" className="dispatch-flow-open" title={openLabel} onClick={openTarget}>
              <span>{t("group.dispatch.openTarget")}</span>
              <span aria-hidden="true">↗</span>
            </button>
          ) : null}
        </div>
      </div>
      <div className="dispatch-exchange-body">
        {exchange.askText ? (
          <StreamedMarkdown text={exchange.askText} streaming={false} className="group-chat-md markdown-body" language={language} />
        ) : null}
        {exchange.answerText ? (
          <div className="dispatch-exchange-reply">
            <span className="dispatch-exchange-label">{t("group.dispatch.askAnswerLabel")}</span>
            <StreamedMarkdown text={exchange.answerText} streaming={false} className="group-chat-md markdown-body" language={language} />
          </div>
        ) : null}
      </div>
    </div>
  );
});

/**
 * 사령관 대화의 경고 노트(`tone === "warn"`)를 비절단 1px 경고 카드로 표시한다.
 */
export const DispatchAlertNote = React.memo(function DispatchAlertNote({
  entry,
  language,
}: {
  readonly entry: NoteEntry;
  readonly language: ConsoleLocale | undefined;
}) {
  const t = getGroupT(language);
  const time = formatTime(entry.at, language);
  return (
    <div className="dispatch-alert is-warn" data-entry-id={entry.id} role="status">
      <div className="dispatch-alert-head">
        <span className="dispatch-alert-title">⚠ {t("group.dispatch.alertTitle")}</span>
        {time ? <span className="dispatch-alert-meta">{time}</span> : null}
      </div>
      <div className="dispatch-alert-body">{entry.text}</div>
    </div>
  );
});
