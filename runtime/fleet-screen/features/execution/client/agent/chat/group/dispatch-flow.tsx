import type { ConsoleLocale } from "@fleet-console/i18n";
import * as React from "react";
import { ChevronGlyph } from "@fleet-console/ui/react";
import { StreamedMarkdown } from "../../streamed-markdown.js";
import { ChatReferenceContext } from "../chat-reference.js";
import type { BoardActionRecordRequest } from "./group-conversation.js";
import { getGroupT } from "./group-chat-i18n.js";
import type { RelayOpener } from "./group-relay.js";
import { SpeakerMark, SpeakerName } from "./speaker-mark.js";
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

function formatTimeRange(startedAt: number | null, endedAt: number | null, language: ConsoleLocale | undefined): string | null {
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

function wireToneClass(target: DispatchObjectiveNode, isLive: boolean): string {
  if (isLive) return "is-live";
  if (target.finalTone === "fail") return "is-fail";
  if (target.finalTone === "warn") return "is-warn";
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

interface WireGeometry {
  readonly height: number;
  readonly startY: number;
  readonly endYs: readonly number[];
}

/**
 * 사령관 1:1 대화의 인라인 디스패치 플로우 블록.
 * - 단일 목표(1개)는 불필요한 허브·와이어·도트 그리드 없이 컴팩트 카드로 표시한다.
 * - 다중 목표(2개+)는 사령관 허브 → 실제 카드 중앙에 맞춘 베지어 와이어 → 목표 노드 캔버스로 펼친다.
 * - 같은 목표의 여러 턴 행위는 최신 카드 1개에 누적(append)되며, 과거 다른 목표 그룹은 1줄 리본으로 접는다.
 */
export const DispatchFlowBlock = React.memo(function DispatchFlowBlock({
  group,
  language,
  onOpenRecord,
  openLabel,
  revealedEntryId,
  revealedNonce,
  rowKey,
  onStickyStateChange,
}: {
  readonly group: DispatchFlowGroup;
  readonly language: ConsoleLocale | undefined;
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
  const [selectedStepId, setSelectedStepId] = React.useState<string | null>(null);
  const [expandedStepTargets, setExpandedStepTargets] = React.useState<Readonly<Record<string, boolean>>>({});
  const hasStickyState = userExpanded !== null || selectedStepId !== null || Object.keys(expandedStepTargets).length > 0;
  React.useEffect(() => {
    if (!rowKey || !onStickyStateChange) return;
    if (hasStickyState) onStickyStateChange(rowKey, true);
    else onStickyStateChange(rowKey, false);
  }, [hasStickyState, onStickyStateChange, rowKey]);

  // `reveal` 점프가 들어오면 렌더 단계에서 동기 상태로 1회만 자동 펼침·숨겨진 과거 단계 해제·해당 단계 선택을 반영한다.
  // nonce 를 함께 키로 삼아 같은 단계를 접었다가 다시 점프해도 재펼침이 동작하고,
  // 부모 `GroupConversation` 의 reveal effect 가 펼쳐진 최종 DOM·대상 칩 좌표를 측정한 뒤 요청을 소비한다.
  const [appliedRevealKey, setAppliedRevealKey] = React.useState<string | null>(null);
  const revealedHere = revealedEntryId != null && group.entryIds.includes(revealedEntryId);
  const revealKey = revealedHere && revealedEntryId ? `${revealedNonce ?? ""}:${revealedEntryId}` : null;
  if (revealKey && appliedRevealKey !== revealKey) {
    setAppliedRevealKey(revealKey);
    if (userExpanded !== true) setUserExpanded(true);
    for (const target of group.targets) {
      const hit = target.steps.find((step) => step.id === revealedEntryId);
      if (hit) {
        if (!expandedStepTargets[target.key]) {
          setExpandedStepTargets((prev) => (prev[target.key] ? prev : { ...prev, [target.key]: true }));
        }
        if (hit.reason.length > 0 && selectedStepId !== hit.id) setSelectedStepId(hit.id);
        break;
      }
    }
  } else if (!revealKey && appliedRevealKey !== null) {
    setAppliedRevealKey(null);
  }

  const expanded = group.forceOpen || (userExpanded ?? group.defaultExpanded);
  const isMultiTarget = group.targets.length >= 2;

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

  const graphRef = React.useRef<HTMLDivElement | null>(null);
  const hubRef = React.useRef<HTMLDivElement | null>(null);
  const nodeRefs = React.useRef<Array<HTMLDivElement | null>>([]);
  const [wireGeometry, setWireGeometry] = React.useState<WireGeometry | null>(null);

  const targetKeysSig = group.targets.map((target) => `${target.key}:${target.steps.length}`).join("|");
  React.useLayoutEffect(() => {
    if (!expanded || !isMultiTarget) {
      setWireGeometry(null);
      return;
    }
    const graph = graphRef.current;
    const hub = hubRef.current;
    if (!graph || !hub) return;

    const measure = () => {
      const graphRect = graph.getBoundingClientRect();
      if (graphRect.width <= 0 || graphRect.height <= 0) return;
      const hubRect = hub.getBoundingClientRect();
      const startY = hubRect.top - graphRect.top + hubRect.height / 2;
      const endYs: number[] = [];
      for (let i = 0; i < group.targets.length; i += 1) {
        const node = nodeRefs.current[i];
        if (!node) return;
        const rect = node.getBoundingClientRect();
        endYs.push(rect.top - graphRect.top + rect.height / 2);
      }
      const height = Math.max(64, Math.round(graphRect.height));
      setWireGeometry((prev) => {
        if (
          prev &&
          prev.height === height &&
          Math.abs(prev.startY - startY) < 0.5 &&
          prev.endYs.length === endYs.length &&
          prev.endYs.every((y, idx) => Math.abs(y - endYs[idx]!) < 0.5)
        ) {
          return prev;
        }
        return { height, startY, endYs };
      });
    };

    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(graph);
    observer.observe(hub);
    for (let i = 0; i < group.targets.length; i += 1) {
      const node = nodeRefs.current[i];
      if (node) observer.observe(node);
    }
    return () => observer.disconnect();
  }, [expanded, isMultiTarget, group.targets.length, targetKeysSig, selectedStepId, expandedStepTargets]);

  if (!expanded) {
    const visibleTargets = group.targets.slice(0, 2);
    const hiddenCount = group.targets.length - visibleTargets.length;
    const singleTarget = group.targets.length === 1 ? group.targets[0]! : null;
    return (
      <div
        className="dispatch-flow"
        data-entry-id={group.entryIds[0]!}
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
            {isMultiTarget ? (
              <>
                <SpeakerMark speaker={group.hub} size="sm" />
                <span className="dispatch-flow-ribbon-arrow" aria-hidden="true">⇢</span>
              </>
            ) : null}
            <span className="dispatch-flow-ribbon-nodes">
              {singleTarget ? (() => {
                const mark = singleTarget.targetId && references?.mark ? references.mark(singleTarget.targetId) : null;
                const trail = singleTarget.steps.slice(-2);
                const skipped = singleTarget.steps.length - trail.length;
                return (
                  <span className="dispatch-flow-ribbon-single">
                    {mark ? <span className="dispatch-flow-ribbon-mark" aria-hidden="true">{mark}</span> : null}
                    <span className="dispatch-flow-ribbon-title">{singleTarget.title}</span>
                    <span className="dispatch-flow-ribbon-trail">
                      {skipped > 0 ? <span className="dispatch-flow-ribbon-more">… +{skipped} →</span> : null}
                      {trail.map((step, idx) => (
                        <React.Fragment key={step.id}>
                          {idx > 0 ? <span className="dispatch-flow-ribbon-arrow" aria-hidden="true">→</span> : null}
                          <span className={idx === trail.length - 1 ? `dispatch-flow-ribbon-state is-${step.tone}` : ""}>{step.action}</span>
                        </React.Fragment>
                      ))}
                    </span>
                  </span>
                );
              })() : (
                <>
                  {visibleTargets.map((target, index) => {
                    const mark = target.targetId && references?.mark ? references.mark(target.targetId) : null;
                    return (
                      <React.Fragment key={target.key}>
                        {index > 0 ? <span className="dispatch-flow-ribbon-arrow" aria-hidden="true">+</span> : null}
                        <span className="dispatch-flow-ribbon-node">
                          {mark ? <span className="dispatch-flow-ribbon-mark" aria-hidden="true">{mark}</span> : null}
                          <span className="dispatch-flow-ribbon-title">{target.title}</span>
                          <span className={`dispatch-flow-ribbon-state is-${target.finalTone}`}>
                            · {target.liveStatus?.text ?? target.finalLabel}
                          </span>
                        </span>
                      </React.Fragment>
                    );
                  })}
                  {hiddenCount > 0 ? <span className="dispatch-flow-ribbon-more">+{hiddenCount}</span> : null}
                </>
              )}
            </span>
          </span>
          <span className="dispatch-flow-ribbon-meta">
            {singleTarget?.liveStatus ? (
              <span className={`dispatch-flow-live-status is-${singleTarget.liveStatus.tone}`}>
                <span className="dispatch-flow-live-status-dot" aria-hidden="true" />
                <span>{singleTarget.liveStatus.text}</span>
              </span>
            ) : group.totalSteps > 1 ? (
              <span>{t("group.flow.stepCount", { count: group.totalSteps })}</span>
            ) : null}
            {timeRange ? <span>{timeRange}</span> : null}
            <ChevronGlyph direction="down" className="dispatch-flow-ribbon-chev" />
          </span>
        </button>
      </div>
    );
  }

  const renderTargetBody = (target: DispatchObjectiveNode) => {
    const mark = target.targetId && references?.mark ? references.mark(target.targetId) : null;
    const openTarget = openEntry(onOpenRecord, target.openableEntry);
    const liveStatus = target.liveStatus;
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
              <span className="dispatch-flow-node-title">{target.title}</span>
              <span className="dispatch-flow-open-glyph" aria-hidden="true">↗</span>
            </button>
          ) : (
            <span className="dispatch-flow-node-target">
              {mark ? <span className="dispatch-flow-node-mark" aria-hidden="true">{mark}</span> : null}
              <span className="dispatch-flow-node-title">{target.title}</span>
            </span>
          )}
          {liveStatus ? (
            <span className={`dispatch-flow-live-status is-${liveStatus.tone}`}>
              <span className="dispatch-flow-live-status-dot" aria-hidden="true" />
              <span>{t("group.dispatch.liveStatusNow", { status: liveStatus.text })}</span>
            </span>
          ) : null}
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

  // 단일 목표(1개): 허브·와이어·도트 그리드 없이 컴팩트 카드로 표시한다.
  if (!isMultiTarget) {
    const target = group.targets[0]!;
    const isDoneCard = !group.isLive && target.liveStatus?.tone === "done";
    return (
      <div
        className="dispatch-flow"
        data-entry-ids={group.entryIds.join(" ")}
      >
        <section
          className={`dispatch-flow-compact${group.isLive ? " is-live" : ""}${isDoneCard ? " is-done" : ""}`}
          aria-label={t("group.dispatch.aria")}
        >
          <div className="dispatch-flow-head">
            <span className="dispatch-flow-head-left">
              {group.isLive ? <span className="dispatch-flow-live-dot" aria-hidden="true" /> : null}
              <span>{group.isLive ? t("group.dispatch.liveCompact") : t("group.dispatch.flowTitle")}</span>
              {timeRange ? (
                <>
                  <span className="dispatch-flow-sep" aria-hidden="true">·</span>
                  <span className="dispatch-flow-head-time">{timeRange}</span>
                </>
              ) : null}
              {target.turnCount > 1 ? (
                <>
                  <span className="dispatch-flow-sep" aria-hidden="true">·</span>
                  <span className="dispatch-flow-head-time">{t("group.dispatch.stepsTotal", { count: target.steps.length })}</span>
                </>
              ) : null}
            </span>
            {group.forceOpen ? null : (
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

          <div className="dispatch-flow-compact-body">
            {renderTargetBody(target)}
          </div>

          {renderStepDetails()}
        </section>
      </div>
    );
  }

  // 다중 목표(2개+): 허브 → 실제 카드 중앙에 맞춘 베지어 와이어 → 목표 노드 그래프
  const targetCount = group.targets.length;
  const fallbackHeight = Math.max(64, targetCount * 78);
  const svgHeight = wireGeometry?.height ?? fallbackHeight;
  const startY = wireGeometry?.startY ?? svgHeight / 2;

  return (
    <div
      className="dispatch-flow"
      data-entry-ids={group.entryIds.join(" ")}
    >
      <section
        className={`dispatch-flow-canvas${group.isLive ? " is-live" : ""}`}
        aria-label={t("group.dispatch.aria")}
      >
        <div className="dispatch-flow-head">
          <span className="dispatch-flow-head-left">
            {group.isLive ? <span className="dispatch-flow-live-dot" aria-hidden="true" /> : null}
            <span>{group.isLive ? t("group.dispatch.live") : t("group.dispatch.title")}</span>
            {timeRange ? (
              <>
                <span className="dispatch-flow-sep" aria-hidden="true">·</span>
                <span className="dispatch-flow-head-time">{timeRange}</span>
              </>
            ) : null}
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

        <div ref={graphRef} className="dispatch-flow-graph">
          <div className="dispatch-flow-hub-col">
            <div ref={hubRef} className={`dispatch-flow-hub${group.isLive ? " is-live" : ""}`}>
              <SpeakerMark speaker={group.hub} size="md" state={group.isLive ? "running" : undefined} acting={group.isLive} />
              <SpeakerName speaker={group.hub} avatarTone className="dispatch-flow-hub-name" />
              <span className="dispatch-flow-hub-sub">{hubSub}</span>
            </div>
          </div>

          <svg className="dispatch-flow-wires" viewBox={`0 0 44 ${svgHeight}`} width={44} height={svgHeight} aria-hidden="true">
            {group.targets.map((target, index) => {
              const targetY = wireGeometry?.endYs[index] ?? ((svgHeight / targetCount) * (index + 0.5));
              const toneClass = wireToneClass(target, group.isLive);
              return (
                <React.Fragment key={target.key}>
                  <path
                    className={`dispatch-flow-wire${toneClass ? ` ${toneClass}` : ""}`}
                    d={`M 0 ${startY} C 22 ${startY}, 22 ${targetY}, 41 ${targetY}`}
                  />
                  <circle
                    className={`dispatch-flow-wire-dot${toneClass ? ` ${toneClass}` : ""}`}
                    cx="41.2"
                    cy={targetY}
                    r="2.6"
                  />
                </React.Fragment>
              );
            })}
          </svg>

          <div className="dispatch-flow-targets">
            {group.targets.map((target, index) => (
              <div
                key={target.key}
                ref={(el) => { nodeRefs.current[index] = el; }}
                className={`dispatch-flow-node${group.isLive ? " is-live" : ""}`}
              >
                {renderTargetBody(target)}
              </div>
            ))}
          </div>
        </div>

        {renderStepDetails()}
      </section>
    </div>
  );
});

/**
 * 지휘관 자문(consult)·동료 사령관 연락(peer)·사람 확인 질문/답변(ask) 카드.
 * 자문은 목표 흐름과 같은 1줄 리본으로 기본 접어 두고, 클릭 또는 reveal 점프 시 질문·답변을 한 카드로 펼친다.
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
  const time = formatTime(exchange.at, language);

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
