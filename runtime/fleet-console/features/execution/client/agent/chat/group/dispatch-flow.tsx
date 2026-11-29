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
  DispatchErrorRecord,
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

function formatTime(at: number | null, language: ConsoleLocale | undefined): string | null {
  return at === null ? null : TIME_FORMATS[language ?? "en"].format(new Date(at));
}

function formatTimeRange(startedAt: number | null, endedAt: number | null, language: ConsoleLocale | undefined): string | null {
  const start = formatTime(startedAt, language);
  const end = formatTime(endedAt, language);
  if (!start) return end;
  if (!end || start === end) return start;
  return `${start}–${end}`;
}

function conciseExcerpt(text: string, max = 220): string {
  const cleaned = text.replace(/\r?\n+/g, "\n").trim();
  return cleaned.length > max ? `${cleaned.slice(0, max - 1)}…` : cleaned;
}

function wireToneClass(target: DispatchObjectiveNode, isLive: boolean): string {
  if (target.hasUnrecoveredFailure) return "is-fail";
  if (isLive) return "is-live";
  if (target.hasFailure || target.finalTone === "warn") return "is-warn";
  if (target.finalTone === "done") return "is-done";
  if (target.finalTone === "active") return "is-active";
  return "";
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

/**
 * 사령관 1:1 대화의 인라인 디스패치 플로우 블록.
 * 완료된 과거 턴은 1줄 미니 리본으로 접고, 미해결 오류·진행 중 턴·최신 복합 턴은
 * 사령관 허브 → 베지어 와이어 → 목표 노드 캔버스로 펼친다.
 */
export const DispatchFlowBlock = React.memo(function DispatchFlowBlock({
  group,
  language,
  onOpenRecord,
  openLabel,
  revealedEntryId,
}: {
  readonly group: DispatchFlowGroup;
  readonly language: ConsoleLocale | undefined;
  readonly onOpenRecord: ((request: BoardActionRecordRequest) => void) | undefined;
  readonly openLabel?: string | undefined;
  readonly revealedEntryId?: string | null | undefined;
}) {
  const t = getGroupT(language);
  const references = React.useContext(ChatReferenceContext);
  const [userExpanded, setUserExpanded] = React.useState<boolean | null>(null);
  const [selectedStepId, setSelectedStepId] = React.useState<string | null>(null);
  const revealedHere = revealedEntryId != null && group.entryIds.includes(revealedEntryId);
  const expanded = group.forceOpen || revealedHere || (userExpanded ?? group.defaultExpanded);

  const timeRange = formatTimeRange(group.startedAt, group.endedAt, language);
  const hubSub = group.targets.length === 1
    ? t("group.dispatch.targetOne")
    : t("group.dispatch.targetsCount", { count: group.targets.length });

  const selectedStep = React.useMemo<{ readonly target: DispatchObjectiveNode; readonly step: DispatchStep } | null>(() => {
    if (!selectedStepId) return null;
    for (const target of group.targets) {
      const step = target.steps.find((candidate) => candidate.id === selectedStepId && candidate.reason.length > 0);
      if (step) return { target, step };
    }
    return null;
  }, [group.targets, selectedStepId]);

  const rootEntryId = revealedHere ? revealedEntryId : group.entryIds[0]!;
  const allErrors: readonly DispatchErrorRecord[] = [...group.unrecoveredErrors, ...group.recoveredErrors];

  if (!expanded) {
    const visibleTargets = group.targets.slice(0, 2);
    const hiddenCount = group.targets.length - visibleTargets.length;
    return (
      <div
        className="dispatch-flow"
        data-entry-id={rootEntryId}
        data-entry-ids={group.entryIds.join(" ")}
      >
        <button
          type="button"
          className="dispatch-flow-ribbon"
          aria-expanded={false}
          aria-label={t("group.dispatch.expand")}
          onClick={() => setUserExpanded(true)}
        >
          <span className="dispatch-flow-ribbon-chain">
            <SpeakerMark speaker={group.hub} size="sm" />
            <span className="dispatch-flow-ribbon-arrow" aria-hidden="true">⇢</span>
            <span className="dispatch-flow-ribbon-nodes">
              {visibleTargets.map((target, index) => {
                const mark = target.targetId && references?.mark ? references.mark(target.targetId) : null;
                return (
                  <React.Fragment key={target.key}>
                    {index > 0 ? <span className="dispatch-flow-ribbon-arrow" aria-hidden="true">+</span> : null}
                    <span className="dispatch-flow-ribbon-node">
                      {mark ? <span className="dispatch-flow-ribbon-mark" aria-hidden="true">{mark}</span> : null}
                      <span className="dispatch-flow-ribbon-title">{target.title}</span>
                      <span className={`dispatch-flow-ribbon-state is-${target.finalTone}`}>· {target.finalLabel}</span>
                    </span>
                  </React.Fragment>
                );
              })}
              {hiddenCount > 0 ? <span className="dispatch-flow-ribbon-more">+{hiddenCount}</span> : null}
            </span>
          </span>
          <span className="dispatch-flow-ribbon-meta">
            {group.recoveredErrors.length > 0 ? <span className="dispatch-flow-ribbon-retry">⚠ {t("group.dispatch.retried")}</span> : null}
            {group.totalSteps > 1 ? <span>{t("group.flow.stepCount", { count: group.totalSteps })}</span> : null}
            {timeRange ? <span>{timeRange}</span> : null}
            <ChevronGlyph direction="down" className="dispatch-flow-ribbon-chev" />
          </span>
        </button>
      </div>
    );
  }

  const targetCount = group.targets.length;
  const svgHeight = Math.max(64, targetCount * 76);
  const midY = svgHeight / 2;

  return (
    <div
      className="dispatch-flow"
      data-entry-id={rootEntryId}
      data-entry-ids={group.entryIds.join(" ")}
    >
      <section
        className={`dispatch-flow-canvas${group.isLive ? " is-live" : ""}${group.unrecoveredErrors.length > 0 ? " has-error" : ""}`}
        aria-label={t("group.dispatch.aria")}
      >
        <div className="dispatch-flow-head">
          <span className="dispatch-flow-head-left">
            {group.isLive ? <span className="dispatch-flow-live-dot" aria-hidden="true" /> : null}
            <span>
              {group.isLive
                ? t("group.dispatch.live")
                : group.unrecoveredErrors.length > 0
                  ? t("group.dispatch.blocked")
                  : t("group.dispatch.title")}
            </span>
            {timeRange ? <span className="dispatch-flow-head-time">· {timeRange}</span> : null}
          </span>
          {group.forceOpen ? null : (
            <button
              type="button"
              className="dispatch-flow-collapse"
              aria-expanded={true}
              onClick={() => setUserExpanded(false)}
            >
              <span>{t("group.dispatch.collapse")}</span>
              <ChevronGlyph direction="down" className="dispatch-flow-collapse-chev" />
            </button>
          )}
        </div>

        <div className="dispatch-flow-graph">
          <div className={`dispatch-flow-hub${group.isLive ? " is-live" : ""}`}>
            <SpeakerMark speaker={group.hub} size="md" state={group.isLive ? "running" : undefined} acting={group.isLive} />
            <span className="dispatch-flow-hub-name">{group.hub.name}</span>
            <span className="dispatch-flow-hub-sub">{hubSub}</span>
          </div>

          <svg className="dispatch-flow-wires" viewBox={`0 0 44 ${svgHeight}`} preserveAspectRatio="none" aria-hidden="true">
            {group.targets.map((target, index) => {
              const targetY = targetCount === 1 ? midY : (svgHeight / (targetCount + 1)) * (index + 1);
              const toneClass = wireToneClass(target, group.isLive);
              return (
                <React.Fragment key={target.key}>
                  <path
                    className={`dispatch-flow-wire${toneClass ? ` ${toneClass}` : ""}`}
                    d={`M 0 ${midY} C 22 ${midY}, 22 ${targetY}, 44 ${targetY}`}
                  />
                  <circle
                    className={`dispatch-flow-wire-dot${toneClass ? ` ${toneClass}` : ""}`}
                    cx="41.5"
                    cy={targetY}
                    r="2.5"
                  />
                </React.Fragment>
              );
            })}
          </svg>

          <div className="dispatch-flow-targets">
            {group.targets.map((target) => {
              const mark = target.targetId && references?.mark ? references.mark(target.targetId) : null;
              const openTarget = openEntry(onOpenRecord, target.openableEntry);
              const stateTone = target.hasUnrecoveredFailure ? "fail" : group.isLive ? "live" : target.finalTone;
              return (
                <div
                  key={target.key}
                  className={`dispatch-flow-node${target.hasUnrecoveredFailure ? " is-fail" : ""}${group.isLive ? " is-live" : ""}`}
                >
                  <div className="dispatch-flow-node-head">
                    {openTarget ? (
                      <button type="button" className="dispatch-flow-node-target" title={openLabel} onClick={openTarget}>
                        {mark ? <span className="dispatch-flow-node-mark" aria-hidden="true">{mark}</span> : null}
                        <span className="dispatch-flow-node-title">{target.title}</span>
                      </button>
                    ) : (
                      <span className="dispatch-flow-node-target">
                        {mark ? <span className="dispatch-flow-node-mark" aria-hidden="true">{mark}</span> : null}
                        <span className="dispatch-flow-node-title">{target.title}</span>
                      </span>
                    )}
                    <div className="dispatch-flow-node-actions">
                      <span className={`dispatch-flow-state is-${stateTone}`}>{target.finalLabel}</span>
                      {openTarget ? (
                        <button
                          type="button"
                          className="dispatch-flow-open"
                          aria-label={openLabel ? `${openLabel} · ${target.title}` : target.title}
                          onClick={openTarget}
                        >
                          <span>{t("group.dispatch.openTarget")}</span>
                          <span aria-hidden="true">↗</span>
                        </button>
                      ) : null}
                    </div>
                  </div>

                  <div className="dispatch-flow-steps">
                    {target.steps.map((step, stepIndex) => {
                      const hasReason = step.reason.length > 0;
                      const isSelected = selectedStepId === step.id;
                      const cls = `dispatch-flow-step is-${step.tone}${isSelected ? " is-selected" : ""}`;
                      const prefix = step.failed ? "✕ " : hasReason ? "◆ " : "";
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
                              onClick={() => setSelectedStepId((current) => (current === step.id ? null : step.id))}
                            >
                              <span>{prefix}{step.action}</span>
                              {step.statusText ? <span className="dispatch-flow-step-status">· {step.statusText}</span> : null}
                            </button>
                          ) : (
                            <span className={cls} data-entry-id={step.id}>
                              <span>{prefix}{step.action}</span>
                              {step.statusText ? <span className="dispatch-flow-step-status">· {step.statusText}</span> : null}
                            </span>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {selectedStep ? (
          <div className="dispatch-flow-reason" role="region" aria-label={t("group.dispatch.reasonHeading", { action: selectedStep.step.action })}>
            <div className="dispatch-flow-reason-head">
              <span>◆ {t("group.dispatch.reasonHeading", { action: selectedStep.step.action })}</span>
              {formatTime(selectedStep.step.at, language) ? (
                <span className="dispatch-flow-reason-time">{formatTime(selectedStep.step.at, language)}</span>
              ) : null}
            </div>
            <StreamedMarkdown text={selectedStep.step.reason} streaming={false} className="group-chat-md markdown-body" language={language} />
          </div>
        ) : null}

        {allErrors.map((err) => {
          const openErrTarget = openEntry(onOpenRecord, err.openableEntry);
          const sec = err.recoveredAfterMs !== null ? Math.max(1, Math.round(err.recoveredAfterMs / 1000)) : null;
          const time = formatTime(err.at, language);
          return (
            <div
              key={err.id}
              className={`dispatch-alert${err.recovered ? " is-warn" : ""}`}
              role={err.recovered ? "status" : "alert"}
            >
              <div className="dispatch-alert-head">
                <span className="dispatch-alert-title">
                  {err.recovered
                    ? `⚠ ${t("group.dispatch.retryRecovered", { action: err.action })}`
                    : `✕ ${t("group.dispatch.failed", { action: err.action })} · ${err.targetTitle}`}
                </span>
                <span className="dispatch-alert-meta">
                  {err.recovered && sec !== null ? t("group.dispatch.retryAfterSec", { sec }) : time}
                </span>
                {!err.recovered && openErrTarget ? (
                  <button type="button" className="dispatch-flow-open" onClick={openErrTarget}>
                    <span>{t("group.dispatch.openTarget")}</span>
                    <span aria-hidden="true">↗</span>
                  </button>
                ) : null}
              </div>
              <div className="dispatch-alert-body">{err.message}</div>
            </div>
          );
        })}
      </section>
    </div>
  );
});

/**
 * 지휘관 자문(consult)·동료 사령관 연락(peer)·사람 확인 질문/답변(ask) 카드.
 */
export const DispatchExchangeCard = React.memo(function DispatchExchangeCard({
  exchange,
  language,
  onOpenRelay,
  onOpenRecord,
  openLabel,
  revealedEntryId,
}: {
  readonly exchange: DispatchExchange;
  readonly language: ConsoleLocale | undefined;
  readonly onOpenRelay: RelayOpener | undefined;
  readonly onOpenRecord: ((request: BoardActionRecordRequest) => void) | undefined;
  readonly openLabel?: string | undefined;
  readonly revealedEntryId?: string | null | undefined;
}) {
  const t = getGroupT(language);
  const references = React.useContext(ChatReferenceContext);
  const revealedHere = revealedEntryId != null && exchange.entryIds.includes(revealedEntryId);
  const rootEntryId = revealedHere ? revealedEntryId : exchange.entryIds[0]!;
  const time = formatTime(exchange.at, language);

  if (exchange.kind === "consult") {
    return (
      <div
        className={`dispatch-exchange${exchange.failureText ? " has-error" : ""}`}
        data-entry-id={rootEntryId}
        data-entry-ids={exchange.entryIds.join(" ")}
      >
        <div className="dispatch-exchange-head">
          <span className="dispatch-exchange-pair">
            <SpeakerMark speaker={exchange.commander} size="sm" />
            <span>{exchange.commander.name}</span>
            <span className="dispatch-exchange-sep" aria-hidden="true">⇄</span>
            <SpeakerMark speaker={exchange.commodore} size="sm" />
            <span>{t("group.dispatch.consultPair", { name: exchange.commodore.name })}</span>
          </span>
          <div className="dispatch-flow-node-actions">
            {time ? <span className="dispatch-alert-meta">{time}</span> : null}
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
          </div>
        </div>
        <div className="dispatch-exchange-body">
          {exchange.questionText ? (
            <div className="dispatch-exchange-row">
              <span className="dispatch-exchange-label">{t("group.dispatch.consultQuestion")}</span>
              <p className="dispatch-exchange-text">{conciseExcerpt(exchange.questionText, 240)}</p>
            </div>
          ) : null}
          {exchange.replyText || exchange.noAdvice ? (
            <div className="dispatch-exchange-reply">
              <span className="dispatch-exchange-label">{t("group.dispatch.consultAnswer")}</span>
              <p className="dispatch-exchange-text">
                {exchange.noAdvice ? t("group.consult.noAdvice") : conciseExcerpt(exchange.replyText ?? "", 240)}
              </p>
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

  if (exchange.kind === "peer") {
    return (
      <div
        className={`dispatch-exchange${exchange.failureText ? " has-error" : ""}`}
        data-entry-id={rootEntryId}
        data-entry-ids={exchange.entryIds.join(" ")}
      >
        <div className="dispatch-exchange-head">
          <span className="dispatch-exchange-pair">
            <SpeakerMark speaker={exchange.sender} size="sm" />
            <span>{exchange.sender.name}</span>
            <span className="dispatch-exchange-sep" aria-hidden="true">→</span>
            <SpeakerMark speaker={exchange.recipient} size="sm" />
            <span>{exchange.recipient.name}</span>
          </span>
          <div className="dispatch-flow-node-actions">
            {time ? <span className="dispatch-alert-meta">{time}</span> : null}
            {onOpenRelay ? (
              <button
                type="button"
                className="dispatch-flow-open"
                aria-haspopup="dialog"
                onClick={(event) => onOpenRelay(exchange.sourceEntry.id, event.currentTarget)}
              >
                <span>{t("group.dispatch.peerOpen")}</span>
                <span aria-hidden="true">↗</span>
              </button>
            ) : null}
          </div>
        </div>
        {exchange.text ? (
          <div className="dispatch-exchange-body">
            <p className="dispatch-exchange-text">{conciseExcerpt(exchange.text, 240)}</p>
          </div>
        ) : null}
        {exchange.failureText ? (
          <div className="dispatch-alert" role="alert">
            <div className="dispatch-alert-title">✕ {t("group.delegation.failed")}</div>
            <div className="dispatch-alert-body">{exchange.failureText}</div>
          </div>
        ) : null}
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
