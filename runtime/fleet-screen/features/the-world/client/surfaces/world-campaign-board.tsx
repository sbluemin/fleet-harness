import { memo, useCallback, useMemo, useState } from "react";

import { MongleAvatar } from "../../../workspace/client/components/mongle-avatar.js";
import type {
  WorldActorSpec,
  WorldApprovalDecision,
  WorldCampaign,
  WorldCampaignDraftSeed,
  WorldCampaignPlaybook,
  WorldQuestApprovalSummary,
  WorldQuestBoardData,
} from "../../shared/world-types.js";
import type { TheWorldClientDeps } from "../deps.js";
import { playDistrictHover, playDistrictSelect } from "../engine/world-audio.js";
import { getWorldT } from "../i18n/index.js";
import { computeCampaignProgress, useWorldCampaigns } from "./use-world-campaigns.js";
import { WorldIcon } from "./world-icons.js";

export interface WorldCampaignBoardProps {
  readonly questData: WorldQuestBoardData;
  readonly actors: readonly WorldActorSpec[];
  readonly deps: TheWorldClientDeps;
  readonly starlightArcsEnabled: boolean;
  readonly onToggleStarlightArcs: () => void;
  readonly onOpenComposer: (options?: {
    readonly seed?: WorldCampaignDraftSeed | null;
    readonly draftId?: string | null;
  }) => void;
  readonly onVisitCommodore: (actorId: string, objectiveId?: string | null) => void;
  readonly onInspectObjective: (commodoreActorId: string, objectiveId: string) => void;
  readonly onOpenTrophyRecap: (campaignId: string) => void;
  readonly onOpenApprovals?: (() => void) | undefined;
}

function summarizeSlotApproval(
  approval: WorldQuestApprovalSummary,
  t: ReturnType<typeof getWorldT>,
): {
  readonly kindLabel: string;
  readonly subjectLabel: string | null;
  readonly allowDecision: WorldApprovalDecision;
  readonly denyDecision: WorldApprovalDecision;
} {
  const isComputerUse = approval.type === "computer.use";
  const isCommodoreDesc = approval.type === "commodore.description";
  const kindLabel = isComputerUse
    ? t("theWorld.approval.typeComputerUse")
    : isCommodoreDesc
      ? t("theWorld.approval.typeCommodoreDesc")
      : approval.type || t("theWorld.approval.typeGeneric");

  const baseSubject = isCommodoreDesc
    ? (approval.proposerName && approval.targetName
        ? t("theWorld.approval.proposerToTarget", {
            proposer: approval.proposerName,
            target: approval.targetName,
          })
        : approval.targetName ?? approval.proposerName ?? approval.subjectName ?? null)
    : (approval.subjectName ?? null);

  const tools = approval.tools?.filter((tool) => tool.trim().length > 0) ?? [];
  const toolsSummary = isComputerUse && tools.length > 0
    ? t("theWorld.campaign.bottleneckToolsCount", { count: tools.length })
    : null;
  const subjectParts = [baseSubject, toolsSummary].filter((part): part is string => Boolean(part));

  return {
    kindLabel,
    subjectLabel: subjectParts.length > 0 ? subjectParts.join(" · ") : null,
    allowDecision: isComputerUse ? "always" : "approve",
    denyDecision: isComputerUse ? "declined" : "reject",
  };
}

export const WorldCampaignBoard = memo(function WorldCampaignBoard({
  questData,
  actors,
  deps,
  starlightArcsEnabled,
  onToggleStarlightArcs,
  onOpenComposer,
  onVisitCommodore,
  onInspectObjective,
  onOpenTrophyRecap,
  onOpenApprovals,
}: WorldCampaignBoardProps) {
  const language = deps.commodore.language() === "en" ? "en" : "ko";
  const t = getWorldT(language);
  const { campaigns, playbooks } = useWorldCampaigns(deps);

  const [busyId, setBusyId] = useState<string | null>(null);
  const [savingPbCampaignId, setSavingPbCampaignId] = useState<string | null>(null);
  const [pbNameInput, setPbNameInput] = useState("");
  const [inlineNotice, setInlineNotice] = useState<string | null>(null);

  const activeAndCompleted = useMemo(
    () =>
      campaigns
        .filter((c) => c.status === "active" || c.status === "completed")
        .map((c) => computeCampaignProgress(c, questData, actors)),
    [campaigns, questData, actors],
  );

  const drafts = useMemo(
    () => campaigns.filter((c) => c.status === "draft"),
    [campaigns],
  );

  const activeCampaignCount = useMemo(
    () => activeAndCompleted.filter((item) => item.campaign.status === "active").length,
    [activeAndCompleted],
  );

  const handleAnswerBottleneckApproval = useCallback(
    async (approvalId: string, decision: WorldApprovalDecision) => {
      if (!deps.answerApproval) return;
      playDistrictSelect();
      setBusyId(approvalId);
      try {
        await deps.answerApproval(approvalId, decision);
      } finally {
        setBusyId(null);
      }
    },
    [deps],
  );

  const handleCampaignStatus = useCallback(
    async (campaignId: string, action: "complete" | "archive" | "reopen" | "delete") => {
      if (!deps.updateWorldCampaignStatus) return;
      playDistrictSelect();
      setBusyId(campaignId);
      try {
        await deps.updateWorldCampaignStatus({ campaignId, action });
      } finally {
        setBusyId(null);
      }
    },
    [deps],
  );

  const handleSaveCampaignAsPlaybook = useCallback(
    async (campaign: WorldCampaign) => {
      if (!deps.saveWorldPlaybook) return;
      const name = pbNameInput.trim() || campaign.title;
      playDistrictSelect();
      setBusyId(campaign.id);
      try {
        const res = await deps.saveWorldPlaybook({
          name,
          description: campaign.summary,
          executionMode: campaign.executionMode,
          slots: campaign.slots.map((s) => ({
            commodoreId: s.commodoreId,
            theaterId: s.theaterId,
            theaterLabel: s.theaterLabel,
            role: s.role,
            objectiveTitle: s.objectiveTitle,
            briefSummary: s.briefSummary,
            stage: s.stage,
          })),
        });
        if (res.ok && res.playbook) {
          setSavingPbCampaignId(null);
          setPbNameInput("");
          setInlineNotice(t("theWorld.campaign.playbookSavedInline", { name: res.playbook.name }));
        }
      } finally {
        setBusyId(null);
      }
    },
    [deps, pbNameInput, t],
  );

  const handleApplyPlaybook = useCallback(
    (pb: WorldCampaignPlaybook) => {
      playDistrictSelect();
      onOpenComposer({
        seed: {
          title: pb.name,
          summary: pb.description,
          sourceKind: "playbook",
          sourceId: pb.id,
          sourceLabel: pb.name,
          executionMode: pb.executionMode,
          playbookId: pb.id,
          slots: pb.slots.map((s) => ({
            commodoreId: s.commodoreId,
            theaterId: s.theaterId,
            theaterLabel: s.theaterLabel,
            role: s.role,
            objectiveTitle: s.objectiveTitle,
            briefSummary: s.briefSummary,
            stage: s.stage,
          })),
        },
      });
    },
    [onOpenComposer],
  );

  const handleDeletePlaybook = useCallback(
    async (playbookId: string) => {
      if (!deps.deleteWorldPlaybook) return;
      playDistrictSelect();
      setBusyId(playbookId);
      try {
        await deps.deleteWorldPlaybook(playbookId);
      } finally {
        setBusyId(null);
      }
    },
    [deps],
  );

  return (
    <section className="the-world-qb-section the-world-campaign-board" data-testid="world-campaign-board">
      <div className="the-world-campaign-board-head">
        <h3 className="the-world-qb-section-title">
          <WorldIcon name="crew" size={13} tone="indigo" />
          <span>{t("theWorld.campaign.boardTitle")}</span>
          <span className="the-world-qb-section-count">{activeAndCompleted.length}</span>
        </h3>

        <div className="the-world-campaign-board-tools">
          <button
            type="button"
            className={`the-world-btn${starlightArcsEnabled ? " is-active" : ""}`}
            aria-pressed={starlightArcsEnabled}
            title={t("theWorld.campaign.arcToggleTitle")}
            data-testid="world-campaign-arc-toggle"
            data-active-campaigns={activeCampaignCount}
            onMouseEnter={() => playDistrictHover()}
            onClick={() => {
              playDistrictSelect();
              onToggleStarlightArcs();
            }}
          >
            <WorldIcon name="sparkle" size={12} tone={starlightArcsEnabled ? "amber" : "cerulean"} />
            <span>
              {starlightArcsEnabled
                ? t("theWorld.campaign.arcToggleOn")
                : t("theWorld.campaign.arcToggleOff")}
            </span>
          </button>

          <button
            type="button"
            className="the-world-btn is-active"
            data-testid="world-campaign-new-btn"
            onMouseEnter={() => playDistrictHover()}
            onClick={() => {
              playDistrictSelect();
              onOpenComposer();
            }}
          >
            <WorldIcon name="questMap" size={12} tone="amber" />
            <span>{t("theWorld.campaign.newAction")}</span>
          </button>
        </div>
      </div>

      {inlineNotice ? (
        <div className="the-world-campaign-inline-msg is-ok" role="status" data-testid="world-campaign-board-notice">
          {inlineNotice}
        </div>
      ) : null}

      {activeAndCompleted.length === 0 ? (
        <div className="the-world-campaign-empty" data-testid="world-campaign-board-empty">
          <span>{t("theWorld.campaign.boardEmpty")}</span>
        </div>
      ) : (
        <div className="the-world-campaign-cards">
          {activeAndCompleted.map((summary) => {
            const { campaign } = summary;
            const isCompleted = campaign.status === "completed";
            return (
              <article
                key={campaign.id}
                className={`the-world-campaign-card${isCompleted ? " is-completed" : ""}${summary.bottleneckSlots.length > 0 ? " has-bottleneck" : ""}`}
                data-testid={`world-campaign-card-${campaign.id}`}
                data-campaign-status={campaign.status}
              >
                <header className="the-world-campaign-card-head">
                  <div className="the-world-campaign-card-title-col">
                    <div className="the-world-campaign-card-title-row">
                      <span className="the-world-campaign-card-title">{campaign.title}</span>
                      <span className={`the-world-campaign-pill is-${campaign.status}`}>
                        {isCompleted
                          ? t("theWorld.campaign.statusCompleted")
                          : t("theWorld.campaign.statusActive")}
                      </span>
                      <span className="the-world-campaign-pill">
                        {campaign.executionMode === "sequential"
                          ? t("theWorld.campaign.modeSequentialShort")
                          : t("theWorld.campaign.modeParallelShort")}
                      </span>
                      {campaign.sourceLabel ? (
                        <span className="the-world-campaign-pill is-source">{campaign.sourceLabel}</span>
                      ) : null}
                    </div>
                    <div className="the-world-campaign-progress-meta">
                      {t("theWorld.campaign.progressSummary", {
                        done: summary.doneCount,
                        total: summary.totalCount,
                        approval: summary.approvalCount,
                        running: summary.runningCount,
                        dormant: summary.dormantCount,
                      })}
                    </div>
                  </div>
                  <span className="the-world-campaign-pct">{summary.progressPct}%</span>
                </header>

                <div className="the-world-campaign-progress-track" aria-hidden="true">
                  <div
                    className="the-world-campaign-progress-fill"
                    style={{ width: `${summary.progressPct}%` }}
                  />
                </div>

                {summary.sequentialGuidance && summary.sequentialGuidance.kind !== "all-done" ? (
                  <div className="the-world-campaign-seq-banner" data-testid={`world-campaign-seq-${campaign.id}`}>
                    <WorldIcon name="compass" size={12} tone="cerulean" />
                    <span>
                      {summary.sequentialGuidance.kind === "ready-next"
                        ? t("theWorld.campaign.sequentialNextHint", {
                            doneStage: summary.sequentialGuidance.doneStage,
                            nextStage: summary.sequentialGuidance.nextStage ?? summary.sequentialGuidance.doneStage + 1,
                            names: summary.sequentialGuidance.nextCommodoreNames.join(", "),
                          })
                        : t("theWorld.campaign.sequentialWaitingHint", {
                            stage: summary.sequentialGuidance.currentStage,
                            nextStage: summary.sequentialGuidance.nextStage ?? summary.sequentialGuidance.currentStage + 1,
                          })}
                    </span>
                  </div>
                ) : null}

                <div className="the-world-campaign-slot-rows">
                  {summary.slots.map((entry) => {
                    const { slot, actor, pendingApproval } = entry;
                    return (
                      <div
                        key={slot.slotId}
                        className={`the-world-campaign-slot-item is-${entry.liveStatus}${entry.isBottleneck ? " is-bottleneck" : ""}`}
                        data-testid={`world-campaign-slot-${slot.slotId}`}
                        data-objective-id={slot.objectiveId ?? ""}
                      >
                        <div className="the-world-campaign-slot-info">
                          {actor ? (
                            <MongleAvatar
                              base={actor.baseId}
                              tone={actor.tone}
                              role={actor.role}
                              state={actor.state}
                              activity={actor.activity}
                              size={18}
                              label={actor.name}
                              decorative
                            />
                          ) : null}
                          <span className="the-world-campaign-slot-name">{entry.commodoreName}</span>
                          {campaign.executionMode === "sequential" ? (
                            <span className="the-world-campaign-stage-chip">
                              {t("theWorld.campaign.stageLabel", { stage: slot.stage })}
                            </span>
                          ) : null}
                          <span className="the-world-campaign-slot-role">{slot.role}</span>
                          <span className="the-world-campaign-slot-theater">{slot.theaterLabel}</span>
                          {entry.isBottleneck ? (
                            <span className="the-world-campaign-bottleneck-pill">
                              {t("theWorld.campaign.bottleneckBadge")}
                            </span>
                          ) : null}
                        </div>

                        <div className="the-world-campaign-slot-actions">
                          {pendingApproval ? (() => {
                            const approvalMeta = summarizeSlotApproval(pendingApproval, t);
                            return (
                              <>
                                <div
                                  className="the-world-campaign-approval-strip"
                                  data-testid={`world-campaign-approval-summary-${pendingApproval.id}`}
                                >
                                  <span className="the-world-campaign-approval-kind">{approvalMeta.kindLabel}</span>
                                  {approvalMeta.subjectLabel ? (
                                    <span
                                      className="the-world-campaign-approval-subject"
                                      title={approvalMeta.subjectLabel}
                                    >
                                      {approvalMeta.subjectLabel}
                                    </span>
                                  ) : null}
                                </div>
                                {onOpenApprovals ? (
                                  <button
                                    type="button"
                                    className="the-world-btn"
                                    data-testid={`world-campaign-approval-inspect-${pendingApproval.id}`}
                                    onClick={() => {
                                      playDistrictSelect();
                                      onOpenApprovals();
                                    }}
                                  >
                                    <WorldIcon name="inspect" size={11} tone="amber" />
                                    <span>{t("theWorld.campaign.bottleneckInspect")}</span>
                                  </button>
                                ) : null}
                                {deps.answerApproval ? (
                                  <>
                                    <button
                                      type="button"
                                      className="the-world-btn is-attention"
                                      data-testid={`world-campaign-approve-${pendingApproval.id}`}
                                      disabled={busyId === pendingApproval.id}
                                      onClick={() => void handleAnswerBottleneckApproval(pendingApproval.id, approvalMeta.allowDecision)}
                                    >
                                      <span>{t("theWorld.campaign.bottleneckApprove")}</span>
                                    </button>
                                    <button
                                      type="button"
                                      className="the-world-btn"
                                      data-testid={`world-campaign-deny-${pendingApproval.id}`}
                                      disabled={busyId === pendingApproval.id}
                                      onClick={() => void handleAnswerBottleneckApproval(pendingApproval.id, approvalMeta.denyDecision)}
                                    >
                                      <span>{t("theWorld.campaign.bottleneckDeny")}</span>
                                    </button>
                                  </>
                                ) : null}
                              </>
                            );
                          })() : null}
                          {actor ? (
                            <button
                              type="button"
                              className="the-world-btn"
                              data-testid={`world-campaign-jump-${slot.slotId}`}
                              onClick={() => onVisitCommodore(actor.id, slot.objectiveId)}
                            >
                              <WorldIcon name="approach" size={11} tone="cerulean" />
                              <span>{t("theWorld.campaign.jumpCommodore")}</span>
                            </button>
                          ) : null}
                          {actor && slot.objectiveId ? (
                            <button
                              type="button"
                              className="the-world-btn"
                              data-testid={`world-campaign-open-obj-${slot.objectiveId}`}
                              onClick={() => onInspectObjective(actor.id, slot.objectiveId!)}
                            >
                              <WorldIcon name="inspect" size={11} tone="amber" />
                              <span>{t("theWorld.campaign.openObjective")}</span>
                            </button>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {savingPbCampaignId === campaign.id ? (
                  <div className="the-world-campaign-pb-save-box is-inline">
                    <input
                      type="text"
                      className="the-world-campaign-input"
                      data-testid={`world-campaign-card-pb-input-${campaign.id}`}
                      value={pbNameInput}
                      maxLength={80}
                      placeholder={t("theWorld.campaign.playbookNamePlaceholder")}
                      onChange={(e) => setPbNameInput(e.target.value)}
                    />
                    <button
                      type="button"
                      className="the-world-btn is-active"
                      data-testid={`world-campaign-card-pb-submit-${campaign.id}`}
                      disabled={busyId === campaign.id}
                      onClick={() => void handleSaveCampaignAsPlaybook(campaign)}
                    >
                      <span>{t("theWorld.campaign.playbookSaveSubmit")}</span>
                    </button>
                    <button
                      type="button"
                      className="the-world-btn"
                      onClick={() => setSavingPbCampaignId(null)}
                    >
                      <span>{t("theWorld.campaign.close")}</span>
                    </button>
                  </div>
                ) : null}

                <footer className="the-world-campaign-card-foot">
                  <button
                    type="button"
                    className="the-world-btn"
                    data-testid={`world-campaign-trophy-recap-${campaign.id}`}
                    onClick={() => {
                      playDistrictSelect();
                      onOpenTrophyRecap(campaign.id);
                    }}
                  >
                    <WorldIcon name="trophy" size={12} tone="amber" />
                    <span>{t("theWorld.campaign.openTrophyRecap")}</span>
                  </button>

                  <button
                    type="button"
                    className="the-world-btn"
                    data-testid={`world-campaign-save-pb-${campaign.id}`}
                    onClick={() => {
                      setPbNameInput(campaign.title);
                      setSavingPbCampaignId(campaign.id);
                    }}
                  >
                    <WorldIcon name="memory" size={12} tone="cerulean" />
                    <span>{t("theWorld.campaign.saveAsPlaybook")}</span>
                  </button>

                  {isCompleted ? (
                    <button
                      type="button"
                      className="the-world-btn"
                      disabled={busyId === campaign.id}
                      onClick={() => void handleCampaignStatus(campaign.id, "reopen")}
                    >
                      <span>{t("theWorld.campaign.reopenCampaign")}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="the-world-btn"
                      data-testid={`world-campaign-complete-${campaign.id}`}
                      disabled={busyId === campaign.id}
                      onClick={() => void handleCampaignStatus(campaign.id, "complete")}
                    >
                      <span>{t("theWorld.campaign.markComplete")}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    className="the-world-btn"
                    disabled={busyId === campaign.id}
                    onClick={() => void handleCampaignStatus(campaign.id, "archive")}
                  >
                    <span>{t("theWorld.campaign.archiveCampaign")}</span>
                  </button>
                </footer>
              </article>
            );
          })}
        </div>
      )}

      {drafts.length > 0 ? (
        <div className="the-world-campaign-subblock" data-testid="world-campaign-drafts-section">
          <h4 className="the-world-campaign-subhead">
            <span>{t("theWorld.campaign.boardDraftsTitle")}</span>
            <span className="the-world-qb-section-count">{drafts.length}</span>
          </h4>
          <div className="the-world-campaign-mini-list">
            {drafts.map((draft) => (
              <div
                key={draft.id}
                className="the-world-campaign-mini-row"
                data-testid={`world-campaign-draft-${draft.id}`}
              >
                <div className="the-world-campaign-mini-info">
                  <span className="the-world-campaign-card-title">{draft.title}</span>
                  <span className="the-world-campaign-pill is-draft">
                    {t("theWorld.campaign.statusDraft")}
                  </span>
                  <span className="the-world-campaign-mini-meta">
                    {t("theWorld.campaign.slotsHeading", { count: draft.slots.length })}
                  </span>
                </div>
                <div className="the-world-campaign-mini-actions">
                  <button
                    type="button"
                    className="the-world-btn is-active"
                    data-testid={`world-campaign-draft-edit-${draft.id}`}
                    onClick={() => onOpenComposer({ draftId: draft.id })}
                  >
                    <span>{t("theWorld.campaign.editDraft")}</span>
                  </button>
                  <button
                    type="button"
                    className="the-world-btn"
                    data-testid={`world-campaign-draft-delete-${draft.id}`}
                    disabled={busyId === draft.id}
                    onClick={() => void handleCampaignStatus(draft.id, "delete")}
                  >
                    <span>{t("theWorld.campaign.deleteDraft")}</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <div className="the-world-campaign-subblock" data-testid="world-campaign-playbooks-section">
        <h4 className="the-world-campaign-subhead">
          <WorldIcon name="memory" size={12} tone="amber" />
          <span>{t("theWorld.campaign.playbooksTitle", { count: playbooks.length })}</span>
        </h4>
        {playbooks.length === 0 ? (
          <div className="the-world-campaign-empty is-compact">
            <span>{t("theWorld.campaign.playbooksEmpty")}</span>
          </div>
        ) : (
          <div className="the-world-campaign-mini-list">
            {playbooks.map((pb) => (
              <div
                key={pb.id}
                className="the-world-campaign-mini-row"
                data-testid={`world-playbook-card-${pb.id}`}
              >
                <div className="the-world-campaign-mini-info">
                  <span className="the-world-campaign-card-title">{pb.name}</span>
                  <span className="the-world-campaign-pill">
                    {pb.executionMode === "sequential"
                      ? t("theWorld.campaign.modeSequentialShort")
                      : t("theWorld.campaign.modeParallelShort")}
                  </span>
                  <span className="the-world-campaign-mini-meta">
                    {t("theWorld.campaign.slotsHeading", { count: pb.slots.length })}
                    {" · "}
                    {t("theWorld.campaign.playbookUsedCount", { count: pb.usageCount })}
                  </span>
                </div>
                <div className="the-world-campaign-mini-actions">
                  <button
                    type="button"
                    className="the-world-btn is-active"
                    data-testid={`world-playbook-apply-${pb.id}`}
                    onClick={() => handleApplyPlaybook(pb)}
                  >
                    <span>{t("theWorld.campaign.playbookApply")}</span>
                  </button>
                  <button
                    type="button"
                    className="the-world-btn"
                    data-testid={`world-playbook-delete-${pb.id}`}
                    disabled={busyId === pb.id}
                    onClick={() => void handleDeletePlaybook(pb.id)}
                  >
                    <span>{t("theWorld.campaign.playbookDelete")}</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
});
