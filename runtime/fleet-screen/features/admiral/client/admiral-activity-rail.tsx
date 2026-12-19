import { useMemo } from "react";
import type {
  AdmiralActivityItem,
  AdmiralDelegation,
  AdmiralDelegationStatus,
  AdmiralStarStatus,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import { openObjectiveDetail } from "../../objectives/client/unified-detail-nav.js";
import { openCommandBoard } from "../../workspace/client/command-board/command-board-store.js";
import { openCommodoreConversation } from "../../commodore/client/commodore-conversation-nav.js";
import { AdmiralStarMotif } from "./admiral-star-motif.js";
import {
  acknowledgeAdmiral,
  openAdmiralDelegationDetail,
  openAdmiralRailOverview,
  setAdmiralRailOpen,
  setAdmiralSteerQuote,
  useAdmiralSnapshot,
} from "./admiral-state.js";
import { formatAdmiralRelativeTime, getAdmiralT, type AdmiralLanguage } from "./i18n.js";

export interface AdmiralActivityRailProps {
  readonly language: AdmiralLanguage;
}

export function resolveStarStatusPhrase(
  star: AdmiralStarStatus | undefined,
  runPhase: string | undefined,
  language: AdmiralLanguage,
): string {
  const t = getAdmiralT(language);
  const state = star?.state ?? "idle";
  if (state === "attention") {
    if (star?.reason === "admiral_turn_error") return t("admiral.star.attentionError");
    const count = Math.max(1, star?.attentionCount ?? 1);
    return t("admiral.star.attention", { n: count });
  }
  if (state === "working") {
    const active = star?.activeDelegations ?? 0;
    if (active > 1) return t("admiral.star.workingDelegations", { n: active });
    if (active === 1) return t("admiral.star.workingSingle");
    if (runPhase === "turn") return t("admiral.star.working");
    return t("admiral.star.workingSynthesizing");
  }
  if (state === "complete") {
    return t("admiral.star.complete");
  }
  return t("admiral.star.idle");
}

function delegationStatusLabel(status: AdmiralDelegationStatus, language: AdmiralLanguage): string {
  const t = getAdmiralT(language);
  switch (status) {
    case "queued": return t("admiral.status.queued");
    case "working": return t("admiral.status.working");
    case "waiting_input": return t("admiral.status.waiting_input");
    case "completed": return t("admiral.status.completed");
    case "failed": return t("admiral.status.failed");
    case "cancelled": return t("admiral.status.cancelled");
  }
}

function delegationTitle(delegation: AdmiralDelegation): string {
  return delegation.objectiveTitle?.trim() || delegation.request.trim().slice(0, 72) || delegation.commodoreAlias;
}

function drilldownToDelegation(delegation: Pick<AdmiralDelegation, "commodoreId" | "objectiveId">): void {
  if (delegation.objectiveId) {
    openObjectiveDetail({
      objectiveId: delegation.objectiveId,
      commodoreId: delegation.commodoreId,
    });
    return;
  }
  if (delegation.commodoreId) {
    openCommodoreConversation(delegation.commodoreId);
    return;
  }
  openCommandBoard();
}

interface MergedActivityRow {
  readonly id: string;
  readonly kind: AdmiralActivityItem["kind"];
  readonly title: string;
  readonly detail?: string;
  readonly at: number;
  readonly count: number;
  readonly objectiveId?: string;
  readonly commodoreId?: string;
}

function mergeRepeatedActivity(items: readonly AdmiralActivityItem[]): readonly MergedActivityRow[] {
  const merged: MergedActivityRow[] = [];
  for (const item of items) {
    const prev = merged[merged.length - 1];
    if (prev && prev.kind === item.kind && prev.title === item.title) {
      merged[merged.length - 1] = {
        ...prev,
        at: Math.max(prev.at, item.at),
        count: prev.count + 1,
        detail: item.detail ?? prev.detail,
      };
    } else {
      merged.push({
        id: item.id,
        kind: item.kind,
        title: item.title,
        ...(item.detail ? { detail: item.detail } : {}),
        at: item.at,
        count: 1,
        ...(item.objectiveId ? { objectiveId: item.objectiveId } : {}),
        ...(item.commodoreId ? { commodoreId: item.commodoreId } : {}),
      });
    }
  }
  return merged;
}

function ReplyGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="9 14 4 9 9 4" />
      <path d="M20 20v-7a4 4 0 0 0-4-4H4" />
    </svg>
  );
}

function ExternalDrillGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="7" y1="17" x2="17" y2="7" />
      <polyline points="7 7 17 7 17 17" />
    </svg>
  );
}

function EvidenceDocGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
      <line x1="8" y1="13" x2="16" y2="13" />
      <line x1="8" y1="17" x2="13" y2="17" />
    </svg>
  );
}

function CheckDoneGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

export function AdmiralActivityRail({ language }: AdmiralActivityRailProps) {
  const t = getAdmiralT(language);
  const snap = useAdmiralSnapshot();
  const state = snap.state;
  const starState = state?.star.state ?? "idle";
  const attentionTone = state?.run.phase === "error" || state?.star.reason === "admiral_turn_error" ? "coral" : "warn";
  const statusPhrase = resolveStarStatusPhrase(state?.star, state?.run.phase, language);

  const delegations = state?.delegations ?? [];
  const attentionItems = useMemo(
    () => delegations.filter((d) => d.needsAttention || d.status === "waiting_input" || d.status === "failed"),
    [delegations],
  );
  const activeItems = useMemo(
    () => delegations.filter((d) => (d.status === "queued" || d.status === "working") && !d.needsAttention),
    [delegations],
  );
  const recentItems = useMemo(
    () => delegations
      .filter((d) => d.status === "completed" || d.status === "cancelled" || (d.status === "failed" && !d.needsAttention))
      .slice(0, 10),
    [delegations],
  );

  const detailDelegationId = snap.railView.kind === "detail" ? snap.railView.delegationId : null;
  const selectedDelegation = detailDelegationId !== null
    ? delegations.find((d) => d.id === detailDelegationId) ?? null
    : null;

  const detailTimeline = useMemo(() => {
    if (!selectedDelegation || !state) return [];
    const matching = state.activity
      .filter((item) =>
        item.delegationId === selectedDelegation.id
        || (selectedDelegation.objectiveId && item.objectiveId === selectedDelegation.objectiveId),
      )
      .slice()
      .reverse();
    return mergeRepeatedActivity(matching);
  }, [selectedDelegation, state]);

  const isEmpty = attentionItems.length === 0 && activeItems.length === 0 && recentItems.length === 0;
  const railOpen = snap.railOpen;

  const attachSteerQuote = (delegation: AdmiralDelegation) => {
    const title = delegationTitle(delegation);
    setAdmiralSteerQuote({
      label: `${delegation.commodoreAlias} · ${title}`,
      commodoreId: delegation.commodoreId,
      commodoreAlias: delegation.commodoreAlias,
      ...(delegation.objectiveId ? { objectiveId: delegation.objectiveId } : {}),
      delegationId: delegation.id,
    });
  };

  return (
    <aside
      className={`admiral-activity-rail${railOpen ? " is-open" : " is-collapsed"}`}
      data-testid="admiral-activity-rail"
      data-rail-open={railOpen ? "true" : "false"}
      data-rail-view={selectedDelegation ? "detail" : "overview"}
      aria-label={t("admiral.rail.title")}
    >
      {/* <640px 접힘 상태에서 상시 노출되는 컴팩트 1줄 활동 스트립 */}
      <button
        type="button"
        className="admiral-rail-compact-strip"
        onClick={() => setAdmiralRailOpen(!railOpen)}
        aria-expanded={railOpen}
      >
        <span className={`admiral-rail-strip-dot is-${starState}`} aria-hidden="true" />
        <span className="admiral-rail-strip-label">
          {t("admiral.rail.expandStrip", {
            attention: attentionItems.length,
            active: activeItems.length,
          })}
        </span>
      </button>

      {railOpen ? (
        <div className="admiral-activity-panel" data-testid="admiral-activity-panel">
          {selectedDelegation ? (
            /* ── 마스터-디테일: 위임 상세 뷰 ── */
            <>
              <header className="admiral-rail-header">
                <button
                  type="button"
                  className="admiral-rail-icon-btn"
                  aria-label={t("admiral.rail.backAria")}
                  title={t("admiral.rail.backAria")}
                  onClick={openAdmiralRailOverview}
                  data-testid="admiral-rail-back"
                >
                  <span aria-hidden="true">←</span>
                </button>
                <h2 className="admiral-rail-title admiral-rail-title--truncate">
                  {delegationTitle(selectedDelegation)}
                </h2>
                <button
                  type="button"
                  className="admiral-rail-icon-btn"
                  aria-label={t("admiral.rail.closeAria")}
                  title={t("admiral.rail.closeAria")}
                  onClick={() => setAdmiralRailOpen(false)}
                >
                  <span aria-hidden="true">×</span>
                </button>
              </header>

              <div className="admiral-rail-scroll">
                <div className="admiral-detail-summary">
                  <div className="admiral-detail-meta">
                    <span className="admiral-detail-commodore">{selectedDelegation.commodoreAlias}</span>
                    <span className={`admiral-detail-status is-${selectedDelegation.status}`}>
                      {delegationStatusLabel(selectedDelegation.status, language)}
                    </span>
                  </div>
                  {selectedDelegation.summary || selectedDelegation.attentionReason ? (
                    <p className="admiral-detail-copy">
                      {selectedDelegation.attentionReason || selectedDelegation.summary}
                    </p>
                  ) : null}
                  <div className="admiral-detail-actions">
                    <button
                      type="button"
                      className="admiral-rail-btn is-primary"
                      onClick={() => attachSteerQuote(selectedDelegation)}
                    >
                      <ReplyGlyph />
                      <span>{t("admiral.rail.action.steer")}</span>
                    </button>
                    <button
                      type="button"
                      className="admiral-rail-btn"
                      data-testid="admiral-drilldown-link"
                      onClick={() => drilldownToDelegation(selectedDelegation)}
                    >
                      <ExternalDrillGlyph />
                      <span>{t("admiral.rail.action.openObjective")}</span>
                    </button>
                  </div>
                </div>

                {selectedDelegation.evidence && selectedDelegation.evidence.length > 0 ? (
                  <section className="admiral-rail-section">
                    <h3 className="admiral-rail-section-heading">{t("admiral.rail.evidenceHeading")}</h3>
                    <ul className="admiral-rail-list">
                      {selectedDelegation.evidence.map((ev, idx) => (
                        <li key={`${ev.kind}-${idx}`} className="admiral-rail-evidence-item">
                          <button
                            type="button"
                            className="admiral-evidence-link"
                            data-testid="admiral-drilldown-link"
                            onClick={() => {
                              if (ev.objectiveId) {
                                openObjectiveDetail({
                                  objectiveId: ev.objectiveId,
                                  commodoreId: ev.commodoreId ?? selectedDelegation.commodoreId,
                                });
                              } else if (ev.commodoreId) {
                                openCommodoreConversation(ev.commodoreId);
                              } else {
                                drilldownToDelegation(selectedDelegation);
                              }
                            }}
                          >
                            <EvidenceDocGlyph />
                            <span className="admiral-evidence-label">{ev.label}</span>
                          </button>
                          {ev.detail ? <p className="admiral-evidence-detail">{ev.detail}</p> : null}
                        </li>
                      ))}
                    </ul>
                  </section>
                ) : null}

                <section className="admiral-rail-section">
                  <h3 className="admiral-rail-section-heading">{t("admiral.rail.timelineHeading")}</h3>
                  {detailTimeline.length === 0 ? (
                    <p className="admiral-rail-empty-inline">{t("admiral.rail.timelineEmpty")}</p>
                  ) : (
                    <ol className="admiral-timeline-list">
                      {detailTimeline.map((row) => (
                        <li key={row.id} className="admiral-timeline-row">
                          <span className="admiral-timeline-dot" aria-hidden="true" />
                          <div className="admiral-timeline-body">
                            <div className="admiral-timeline-head">
                              <span className="admiral-timeline-title">{row.title}</span>
                              <span className="admiral-timeline-time">
                                {formatAdmiralRelativeTime(row.at, language)}
                                {row.count > 1 ? ` ${t("admiral.rail.repeatCount", { n: row.count })}` : ""}
                              </span>
                            </div>
                            {row.detail ? <p className="admiral-timeline-detail">{row.detail}</p> : null}
                          </div>
                        </li>
                      ))}
                    </ol>
                  )}
                </section>
              </div>
            </>
          ) : (
            /* ── 개요 뷰 ── */
            <>
              <header className="admiral-rail-header">
                <h2 className="admiral-rail-title">{t("admiral.rail.title")}</h2>
                <button
                  type="button"
                  className="admiral-rail-icon-btn"
                  aria-label={t("admiral.rail.closeAria")}
                  title={t("admiral.rail.closeAria")}
                  onClick={() => setAdmiralRailOpen(false)}
                >
                  <span aria-hidden="true">×</span>
                </button>
              </header>

              <div className="admiral-rail-scroll">
                {/* 영웅 블록 (단일 영웅 이동: 개요 열림 시 중앙 상단 별이 이 자리로 이동) */}
                <div className="admiral-rail-hero">
                  <button
                    type="button"
                    className="admiral-rail-hero-star-btn"
                    aria-label={t("admiral.star.closeRail")}
                    title={t("admiral.star.closeRail")}
                    onClick={() => {
                      if (starState === "complete") void acknowledgeAdmiral();
                      setAdmiralRailOpen(false);
                    }}
                  >
                    <AdmiralStarMotif
                      state={starState}
                      size="hero"
                      attentionTone={attentionTone}
                      testId="admiral-star-motif"
                    />
                  </button>
                  <div className="admiral-rail-hero-name">{t("admiral.name")}</div>
                  <div className={`admiral-rail-hero-status is-${starState}${attentionTone === "coral" ? " is-coral" : ""}`}>
                    {statusPhrase}
                  </div>
                </div>

                {/* 섹션 1: 확인 필요 (최상단) */}
                {attentionItems.length > 0 ? (
                  <section className="admiral-rail-section">
                    <h3 className="admiral-rail-section-heading is-attention">
                      <span>{t("admiral.rail.section.attention")}</span>
                      <span className="admiral-rail-section-count">{attentionItems.length}</span>
                    </h3>
                    <ul className="admiral-rail-list">
                      {attentionItems.map((item) => (
                        <li key={item.id} className="admiral-rail-row is-attention">
                          <button
                            type="button"
                            className="admiral-rail-row-main"
                            onClick={() => openAdmiralDelegationDetail(item.id)}
                          >
                            <span className="admiral-rail-status-dot is-attention" aria-hidden="true" />
                            <span className="admiral-rail-row-content">
                              <span className="admiral-rail-row-title">{delegationTitle(item)}</span>
                              <span className="admiral-rail-row-sub">
                                {item.commodoreAlias}
                                {item.attentionReason ? ` · ${item.attentionReason}` : ""}
                              </span>
                            </span>
                          </button>
                          <div className="admiral-rail-row-actions is-visible">
                            <button
                              type="button"
                              className="admiral-rail-inline-btn is-primary"
                              onClick={() => attachSteerQuote(item)}
                            >
                              {t("admiral.rail.action.decide")}
                            </button>
                            <button
                              type="button"
                              className="admiral-rail-inline-btn"
                              data-testid="admiral-drilldown-link"
                              onClick={() => drilldownToDelegation(item)}
                            >
                              {t("admiral.rail.action.openObjective")}
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </section>
                ) : null}

                {/* 섹션 2: 진행 중 위임 */}
                {activeItems.length > 0 ? (
                  <section className="admiral-rail-section">
                    <h3 className="admiral-rail-section-heading">
                      <span>{t("admiral.rail.section.active")}</span>
                      <span className="admiral-rail-section-count">{activeItems.length}</span>
                    </h3>
                    <ul className="admiral-rail-list">
                      {activeItems.map((item) => (
                        <li key={item.id} className="admiral-rail-row">
                          <button
                            type="button"
                            className="admiral-rail-row-main"
                            onClick={() => openAdmiralDelegationDetail(item.id)}
                          >
                            <span className="admiral-rail-status-dot is-working" aria-hidden="true" />
                            <span className="admiral-rail-row-content">
                              <span className="admiral-rail-row-title">{delegationTitle(item)}</span>
                              <span className="admiral-rail-row-sub">
                                {item.commodoreAlias} · {item.summary || delegationStatusLabel(item.status, language)} · {formatAdmiralRelativeTime(item.updatedAt, language)}
                              </span>
                            </span>
                          </button>
                          <div className="admiral-rail-row-hover-actions">
                            <button
                              type="button"
                              className="admiral-rail-icon-btn"
                              aria-label={t("admiral.rail.action.steer")}
                              title={t("admiral.rail.action.steer")}
                              onClick={() => attachSteerQuote(item)}
                            >
                              <ReplyGlyph />
                            </button>
                            <button
                              type="button"
                              className="admiral-rail-icon-btn"
                              aria-label={t("admiral.rail.action.openObjective")}
                              title={t("admiral.rail.action.openObjective")}
                              data-testid="admiral-drilldown-link"
                              onClick={() => drilldownToDelegation(item)}
                            >
                              <ExternalDrillGlyph />
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </section>
                ) : null}

                {/* 섹션 3: 최근 결과 · 목표 */}
                {recentItems.length > 0 ? (
                  <section className="admiral-rail-section">
                    <h3 className="admiral-rail-section-heading">
                      <span>{t("admiral.rail.section.recent")}</span>
                      <span className="admiral-rail-section-count">{recentItems.length}</span>
                    </h3>
                    <ul className="admiral-rail-list">
                      {recentItems.map((item) => {
                        const hasEvidence = Boolean(item.evidence && item.evidence.length > 0);
                        return (
                          <li key={item.id} className="admiral-rail-row">
                            <button
                              type="button"
                              className="admiral-rail-row-main"
                              onClick={() => openAdmiralDelegationDetail(item.id)}
                            >
                              <span className={`admiral-rail-result-icon${item.status === "completed" ? " is-complete" : ""}`} aria-hidden="true">
                                {hasEvidence ? <EvidenceDocGlyph /> : <CheckDoneGlyph />}
                              </span>
                              <span className="admiral-rail-row-content">
                                <span className="admiral-rail-row-title">{delegationTitle(item)}</span>
                                <span className="admiral-rail-row-sub">
                                  {item.commodoreAlias} · {formatAdmiralRelativeTime(item.completedAt ?? item.updatedAt, language)}
                                </span>
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                ) : null}

                {isEmpty ? (
                  <p className="admiral-rail-empty">{t("admiral.rail.empty")}</p>
                ) : null}
              </div>
            </>
          )}
        </div>
      ) : null}
    </aside>
  );
}
