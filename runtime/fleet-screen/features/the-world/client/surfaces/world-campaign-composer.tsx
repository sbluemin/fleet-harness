import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import type { SelectOption } from "@fleet-console/ui/react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Select } from "../../../settings/client/mobile-host.js";
import { MongleAvatar } from "../../../workspace/client/components/mongle-avatar.js";
import type {
  WorldActorSpec,
  WorldCampaign,
  WorldCampaignDraftSeed,
  WorldCampaignExecutionMode,
  WorldCampaignPlaybook,
  WorldCampaignSlotDraftInput,
  WorldCampaignSourceKind,
  WorldVillageSpec,
} from "../../shared/world-types.js";
import type { TheWorldClientDeps } from "../deps.js";
import { playDistrictHover, playDistrictSelect } from "../engine/world-audio.js";
import { getWorldT } from "../i18n/index.js";
import { useWorldCampaigns } from "./use-world-campaigns.js";
import { WorldIcon } from "./world-icons.js";

interface EditableSlotRow {
  readonly key: string;
  readonly slotId?: string | undefined;
  readonly commodoreId: string;
  readonly theaterId: string;
  readonly theaterLabel: string;
  readonly role: string;
  readonly objectiveTitle: string;
  readonly briefSummary: string;
  readonly stage: number;
}

export interface WorldCampaignComposerModalProps {
  readonly open: boolean;
  readonly seed: WorldCampaignDraftSeed | null;
  readonly draftId: string | null;
  readonly actors: readonly WorldActorSpec[];
  readonly villages: readonly WorldVillageSpec[];
  readonly deps: TheWorldClientDeps;
  readonly onClose: () => void;
  readonly onDispatched: (campaign: WorldCampaign) => void;
}

let rowCounter = 1;
function nextRowKey(): string {
  rowCounter += 1;
  return `slot-row-${rowCounter}`;
}

export const WorldCampaignComposerModal = memo(function WorldCampaignComposerModal({
  open,
  seed,
  draftId,
  actors,
  villages,
  deps,
  onClose,
  onDispatched,
}: WorldCampaignComposerModalProps) {
  const language = deps.commodore.language() === "en" ? "en" : "ko";
  const t = getWorldT(language);
  const campaignState = useWorldCampaigns(deps);

  const commodoreActors = useMemo(
    () => actors.filter((a): a is WorldActorSpec & { readonly commodoreId: string } => a.role === "commodore" && Boolean(a.commodoreId)),
    [actors],
  );

  const actorByCommodoreId = useMemo(() => {
    const map = new Map<string, WorldActorSpec>();
    for (const actor of commodoreActors) map.set(actor.commodoreId, actor);
    return map;
  }, [commodoreActors]);

  const theatersByCommodoreId = useMemo(() => {
    const map = new Map<string, readonly { readonly theaterId: string; readonly label: string }[]>();
    for (const village of villages) {
      const unique = new Map<string, string>();
      for (const d of village.districts) {
        if (d.theaterId && !unique.has(d.theaterId)) {
          unique.set(d.theaterId, d.label || d.theaterId);
        }
      }
      map.set(
        village.commodoreId,
        [...unique.entries()].map(([theaterId, label]) => ({ theaterId, label })),
      );
    }
    return map;
  }, [villages]);

  const commodoreOptions = useMemo<readonly SelectOption[]>(
    () => commodoreActors.map((a) => ({ value: a.commodoreId, label: a.name })),
    [commodoreActors],
  );

  const theaterOptionsByCommodoreId = useMemo(() => {
    const map = new Map<string, readonly SelectOption[]>();
    for (const [commodoreId, list] of theatersByCommodoreId.entries()) {
      map.set(
        commodoreId,
        list.map((th) => ({ value: th.theaterId, label: th.label })),
      );
    }
    return map;
  }, [theatersByCommodoreId]);

  const stageOptions = useMemo<readonly SelectOption[]>(
    () => [1, 2, 3, 4, 5].map((stageNum) => ({
      value: String(stageNum),
      label: t("theWorld.campaign.stageLabel", { stage: stageNum }),
    })),
    [t],
  );

  const defaultTheaterFor = useCallback(
    (commodoreId: string, preferredTheaterId?: string): { readonly theaterId: string; readonly label: string } => {
      const list = theatersByCommodoreId.get(commodoreId) ?? [];
      if (preferredTheaterId) {
        const hit = list.find((item) => item.theaterId === preferredTheaterId);
        if (hit) return hit;
      }
      return list[0] ?? { theaterId: preferredTheaterId ?? "", label: preferredTheaterId ?? "" };
    },
    [theatersByCommodoreId],
  );

  const existingDraft = useMemo(
    () => (draftId ? campaignState.campaigns.find((c) => c.id === draftId && c.status === "draft") ?? null : null),
    [campaignState.campaigns, draftId],
  );

  const [step, setStep] = useState<"edit" | "confirm">("edit");
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [sourceKind, setSourceKind] = useState<WorldCampaignSourceKind>("manual");
  const [sourceId, setSourceId] = useState<string | null>(null);
  const [sourceLabel, setSourceLabel] = useState<string | null>(null);
  const [playbookId, setPlaybookId] = useState<string | null>(null);
  const [executionMode, setExecutionMode] = useState<WorldCampaignExecutionMode>("parallel");
  const [rows, setRows] = useState<readonly EditableSlotRow[]>([]);
  const [savedDraft, setSavedDraft] = useState<WorldCampaign | null>(null);
  const [confirmedChecked, setConfirmedChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [inlineStatus, setInlineStatus] = useState<string | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);

  const [playbookFormOpen, setPlaybookFormOpen] = useState(false);
  const [playbookName, setPlaybookName] = useState("");
  const [playbookDesc, setPlaybookDesc] = useState("");

  const initializedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!open) {
      initializedKeyRef.current = null;
      return;
    }
    const initKey = draftId
      ? `draft:${draftId}`
      : seed
        ? `seed:${seed.sourceKind}:${seed.sourceId ?? ""}:${seed.title}:${seed.slots.length}`
        : "manual";
    if (initializedKeyRef.current === initKey) return;
    initializedKeyRef.current = initKey;

    setStep("edit");
    setConfirmedChecked(false);
    setBusy(false);
    setInlineStatus(null);
    setInlineError(null);
    setPlaybookFormOpen(false);
    setPlaybookName("");
    setPlaybookDesc("");

    if (existingDraft) {
      setSavedDraft(existingDraft);
      setTitle(existingDraft.title);
      setSummary(existingDraft.summary);
      setSourceKind(existingDraft.sourceKind);
      setSourceId(existingDraft.sourceId);
      setSourceLabel(existingDraft.sourceLabel);
      setPlaybookId(existingDraft.playbookId);
      setExecutionMode(existingDraft.executionMode);
      setRows(
        existingDraft.slots.map((slot) => ({
          key: nextRowKey(),
          slotId: slot.slotId,
          commodoreId: slot.commodoreId,
          theaterId: slot.theaterId,
          theaterLabel: slot.theaterLabel,
          role: slot.role,
          objectiveTitle: slot.objectiveTitle,
          briefSummary: slot.briefSummary,
          stage: slot.stage,
        })),
      );
      return;
    }

    setSavedDraft(null);
    if (seed) {
      const mode: WorldCampaignExecutionMode = seed.executionMode ?? "parallel";
      setTitle(seed.title);
      setSummary(seed.summary ?? "");
      setSourceKind(seed.sourceKind);
      setSourceId(seed.sourceId ?? null);
      setSourceLabel(seed.sourceLabel ?? null);
      setPlaybookId(seed.playbookId ?? null);
      setExecutionMode(mode);
      setRows(
        seed.slots.map((slot, idx) => {
          const th = defaultTheaterFor(slot.commodoreId, slot.theaterId);
          const actor = actorByCommodoreId.get(slot.commodoreId);
          const defaultRole = slot.role?.trim()
            || (language === "en" ? `Lead ${idx + 1}` : `${actor?.name ?? "사령관"} 담당`);
          const defaultObjTitle = slot.objectiveTitle?.trim()
            || (language === "en"
              ? `${seed.title} · ${actor?.name ?? `Slot ${idx + 1}`}`
              : `${seed.title} · ${actor?.name ?? `단계 ${idx + 1}`}`).slice(0, 120);
          return {
            key: nextRowKey(),
            commodoreId: slot.commodoreId,
            theaterId: th.theaterId,
            theaterLabel: slot.theaterLabel?.trim() || th.label,
            role: defaultRole,
            objectiveTitle: defaultObjTitle,
            briefSummary: slot.briefSummary ?? "",
            stage: mode === "sequential" ? Math.max(1, Math.min(5, slot.stage ?? (idx === 0 ? 1 : 2))) : 1,
          };
        }),
      );
      return;
    }

    setTitle("");
    setSummary("");
    setSourceKind("manual");
    setSourceId(null);
    setSourceLabel(null);
    setPlaybookId(null);
    setExecutionMode("parallel");
    const firstTwo = commodoreActors.slice(0, Math.min(2, commodoreActors.length));
    setRows(
      firstTwo.map((actor, idx) => {
        const th = defaultTheaterFor(actor.commodoreId);
        return {
          key: nextRowKey(),
          commodoreId: actor.commodoreId,
          theaterId: th.theaterId,
          theaterLabel: th.label,
          role: language === "en" ? `Role ${idx + 1}` : `${actor.name} 담당`,
          objectiveTitle: "",
          briefSummary: "",
          stage: 1,
        };
      }),
    );
  }, [open, draftId, seed, existingDraft, commodoreActors, actorByCommodoreId, defaultTheaterFor, language]);

  const backdropRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);

  usePopupDismiss({
    open,
    surfaceRef: panelRef,
    outsidePolicy: "topmost",
    onDismiss: (reason, event) => {
      if (reason === "outside") {
        if (event?.target === backdropRef.current) onClose();
        return;
      }
      if (reason === "escape") {
        const target = event?.target instanceof HTMLElement ? event.target : null;
        if (
          target
          && panelRef.current?.contains(target)
          && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")
        ) {
          target.blur();
          return;
        }
        if (step === "confirm") {
          if (!busy) {
            playDistrictHover();
            setStep("edit");
          }
          return;
        }
      }
      onClose();
    },
  });

  const handleApplyPlaybook = useCallback(
    (pb: WorldCampaignPlaybook) => {
      playDistrictSelect();
      setTitle(pb.name);
      setSummary(pb.description);
      setSourceKind("playbook");
      setSourceId(pb.id);
      setSourceLabel(pb.name);
      setPlaybookId(pb.id);
      setExecutionMode(pb.executionMode);
      setSavedDraft(null);
      setStep("edit");
      setConfirmedChecked(false);
      setInlineError(null);
      setInlineStatus(null);
      setRows(
        pb.slots.map((slot) => {
          const fallbackActor = actorByCommodoreId.has(slot.commodoreId)
            ? slot.commodoreId
            : (commodoreActors[0]?.commodoreId ?? slot.commodoreId);
          const th = defaultTheaterFor(fallbackActor, slot.theaterId);
          return {
            key: nextRowKey(),
            commodoreId: fallbackActor,
            theaterId: th.theaterId,
            theaterLabel: slot.theaterLabel || th.label,
            role: slot.role,
            objectiveTitle: slot.objectiveTitle,
            briefSummary: slot.briefSummary,
            stage: pb.executionMode === "sequential" ? slot.stage : 1,
          };
        }),
      );
    },
    [actorByCommodoreId, commodoreActors, defaultTheaterFor],
  );

  const handleAddRow = useCallback(() => {
    const usedIds = new Set(rows.map((r) => r.commodoreId));
    const candidate = commodoreActors.find((a) => !usedIds.has(a.commodoreId)) ?? commodoreActors[0];
    if (!candidate) return;
    const th = defaultTheaterFor(candidate.commodoreId);
    setRows((prev) => [
      ...prev,
      {
        key: nextRowKey(),
        commodoreId: candidate.commodoreId,
        theaterId: th.theaterId,
        theaterLabel: th.label,
        role: language === "en" ? `Role ${prev.length + 1}` : `${candidate.name} 담당`,
        objectiveTitle: title.trim() ? `${title.trim()} · ${candidate.name}`.slice(0, 120) : "",
        briefSummary: "",
        stage: executionMode === "sequential" ? Math.min(5, prev.length + 1) : 1,
      },
    ]);
  }, [rows, commodoreActors, defaultTheaterFor, language, title, executionMode]);

  const handleRemoveRow = useCallback((rowKey: string) => {
    setRows((prev) => (prev.length <= 1 ? prev : prev.filter((r) => r.key !== rowKey)));
  }, []);

  const updateRow = useCallback(
    (rowKey: string, patch: Partial<EditableSlotRow>) => {
      setRows((prev) =>
        prev.map((row) => {
          if (row.key !== rowKey) return row;
          if (patch.commodoreId && patch.commodoreId !== row.commodoreId) {
            const th = defaultTheaterFor(patch.commodoreId);
            return {
              ...row,
              ...patch,
              theaterId: th.theaterId,
              theaterLabel: th.label,
            };
          }
          if (patch.theaterId !== undefined) {
            const list = theatersByCommodoreId.get(row.commodoreId) ?? [];
            const hit = list.find((item) => item.theaterId === patch.theaterId);
            return {
              ...row,
              ...patch,
              theaterLabel: hit?.label ?? patch.theaterLabel ?? patch.theaterId,
            };
          }
          return { ...row, ...patch };
        }),
      );
    },
    [defaultTheaterFor, theatersByCommodoreId],
  );

  const buildValidatedSlots = useCallback((): readonly WorldCampaignSlotDraftInput[] | null => {
    if (!title.trim() || rows.length === 0) return null;
    const slots: WorldCampaignSlotDraftInput[] = [];
    for (const row of rows) {
      if (!row.commodoreId.trim() || !row.role.trim() || !row.objectiveTitle.trim()) {
        return null;
      }
      slots.push({
        ...(row.slotId ? { slotId: row.slotId } : {}),
        commodoreId: row.commodoreId.trim(),
        theaterId: row.theaterId.trim(),
        theaterLabel: row.theaterLabel.trim() || row.theaterId.trim(),
        role: row.role.trim(),
        objectiveTitle: row.objectiveTitle.trim(),
        briefSummary: row.briefSummary.trim(),
        stage: executionMode === "sequential" ? Math.max(1, Math.min(5, row.stage)) : 1,
      });
    }
    return slots;
  }, [title, rows, executionMode]);

  const persistDraft = useCallback(async (): Promise<WorldCampaign | null> => {
    const slots = buildValidatedSlots();
    if (!slots) {
      setInlineError(t("theWorld.campaign.errorValidation"));
      return null;
    }
    if (!deps.saveWorldCampaignDraft) {
      setInlineError(t("theWorld.campaign.errorAction", { code: "unavailable" }));
      return null;
    }
    setBusy(true);
    setInlineError(null);
    const res = await deps.saveWorldCampaignDraft({
      ...(savedDraft?.id ? { id: savedDraft.id } : {}),
      title: title.trim(),
      summary: summary.trim(),
      sourceKind,
      sourceId,
      sourceLabel,
      executionMode,
      playbookId,
      slots,
    });
    setBusy(false);
    if (!res.ok || !res.campaign) {
      setInlineError(t("theWorld.campaign.errorAction", { code: res.error ?? "save_failed" }));
      return null;
    }
    setSavedDraft(res.campaign);
    return res.campaign;
  }, [
    buildValidatedSlots,
    deps,
    savedDraft?.id,
    title,
    summary,
    sourceKind,
    sourceId,
    sourceLabel,
    executionMode,
    playbookId,
    t,
  ]);

  const handleSaveDraftOnly = useCallback(async () => {
    playDistrictSelect();
    const saved = await persistDraft();
    if (saved) {
      setInlineStatus(t("theWorld.campaign.draftSavedInline"));
    }
  }, [persistDraft, t]);

  const handleProceedToConfirm = useCallback(async () => {
    playDistrictSelect();
    const saved = await persistDraft();
    if (saved) {
      setConfirmedChecked(false);
      setInlineStatus(null);
      setStep("confirm");
    }
  }, [persistDraft]);

  const handleConfirmDispatch = useCallback(async () => {
    if (!savedDraft || !confirmedChecked || busy || !deps.dispatchWorldCampaign) return;
    playDistrictSelect();
    setBusy(true);
    setInlineError(null);
    const res = await deps.dispatchWorldCampaign({
      campaignId: savedDraft.id,
      revision: savedDraft.revision,
      expectedSlotCount: savedDraft.slots.length,
      confirmed: true,
      language,
    });
    setBusy(false);
    if (!res.ok || !res.campaign) {
      setInlineError(t("theWorld.campaign.errorAction", { code: res.error ?? "dispatch_failed" }));
      return;
    }
    onDispatched(res.campaign);
  }, [savedDraft, confirmedChecked, busy, deps, language, t, onDispatched]);

  const handleSavePlaybook = useCallback(async () => {
    const slots = buildValidatedSlots();
    const pbName = playbookName.trim() || title.trim();
    if (!slots || !pbName || !deps.saveWorldPlaybook) {
      setInlineError(t("theWorld.campaign.errorValidation"));
      return;
    }
    playDistrictSelect();
    setBusy(true);
    setInlineError(null);
    const res = await deps.saveWorldPlaybook({
      name: pbName,
      description: playbookDesc.trim() || summary.trim(),
      executionMode,
      slots: slots.map((s) => ({
        commodoreId: s.commodoreId,
        theaterId: s.theaterId,
        theaterLabel: s.theaterLabel,
        role: s.role,
        objectiveTitle: s.objectiveTitle,
        briefSummary: s.briefSummary,
        stage: s.stage,
      })),
    });
    setBusy(false);
    if (!res.ok || !res.playbook) {
      setInlineError(t("theWorld.campaign.errorAction", { code: res.error ?? "playbook_failed" }));
      return;
    }
    setPlaybookId(res.playbook.id);
    setPlaybookFormOpen(false);
    setInlineStatus(t("theWorld.campaign.playbookSavedInline", { name: res.playbook.name }));
  }, [buildValidatedSlots, playbookName, title, deps, playbookDesc, summary, executionMode, t]);

  if (!open) return null;

  return (
    <div
      ref={backdropRef}
      className="the-world-panel-backdrop"
      data-testid="world-campaign-composer-backdrop"
    >
      <section
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={t("theWorld.campaign.composerTitle")}
        className="the-world-panel the-world-campaign-composer"
        data-testid="world-campaign-composer"
        data-step={step}
      >
        <div className="the-world-crest" aria-hidden="true" />

        <header className="the-world-panel-head">
          <div className="the-world-dialogue-speaker">
            <div className="the-world-qb-emblem" aria-hidden="true">
              <WorldIcon name="crew" size={20} tone="indigo" />
            </div>
            <div className="the-world-dialogue-meta">
              <div className="the-world-dialogue-name-row">
                <h2 className="the-world-dialogue-name">
                  {step === "confirm"
                    ? t("theWorld.campaign.reviewHeading")
                    : t("theWorld.campaign.composerTitle")}
                </h2>
                {sourceLabel ? (
                  <span className="the-world-dialogue-badge">{sourceLabel}</span>
                ) : null}
              </div>
              <div className="the-world-dialogue-sub">
                {t("theWorld.campaign.composerSubtitle")}
              </div>
            </div>
          </div>

          <div className="the-world-dialogue-controls">
            <button
              type="button"
              className="the-world-chat-icon-btn"
              aria-label={t("theWorld.campaign.close")}
              data-testid="world-campaign-composer-close"
              onClick={onClose}
            >
              <WorldIcon name="close" size={15} />
            </button>
          </div>
        </header>

        <div className="the-world-panel-body the-world-campaign-composer-body">
          {step === "edit" ? (
            <>
              {campaignState.playbooks.length > 0 ? (
                <div className="the-world-campaign-pb-strip">
                  <span className="the-world-campaign-pb-strip-label">
                    <WorldIcon name="memory" size={12} tone="amber" />
                    <span>{t("theWorld.campaign.fromPlaybook")}</span>
                  </span>
                  <div className="the-world-campaign-pb-chips">
                    {campaignState.playbooks.map((pb) => (
                      <button
                        key={pb.id}
                        type="button"
                        className="the-world-btn"
                        data-testid={`world-campaign-composer-playbook-${pb.id}`}
                        onMouseEnter={() => playDistrictHover()}
                        onClick={() => handleApplyPlaybook(pb)}
                      >
                        <span>{pb.name}</span>
                        <span className="the-world-qb-tab-count">{pb.slots.length}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              <div className="the-world-campaign-form-grid">
                <label className="the-world-campaign-field">
                  <span className="the-world-campaign-label">{t("theWorld.campaign.fieldTitle")}</span>
                  <input
                    type="text"
                    className="the-world-campaign-input"
                    data-testid="world-campaign-title-input"
                    value={title}
                    maxLength={120}
                    placeholder={t("theWorld.campaign.fieldTitlePlaceholder")}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                </label>

                <div className="the-world-campaign-field">
                  <span className="the-world-campaign-label">{t("theWorld.campaign.fieldMode")}</span>
                  <div className="the-world-campaign-mode-toggle" role="radiogroup" aria-label={t("theWorld.campaign.fieldMode")}>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={executionMode === "parallel"}
                      data-testid="world-campaign-mode-parallel"
                      className={`the-world-btn${executionMode === "parallel" ? " is-active" : ""}`}
                      onClick={() => setExecutionMode("parallel")}
                    >
                      <span>{t("theWorld.campaign.modeParallel")}</span>
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={executionMode === "sequential"}
                      data-testid="world-campaign-mode-sequential"
                      className={`the-world-btn${executionMode === "sequential" ? " is-active" : ""}`}
                      onClick={() => {
                        setExecutionMode("sequential");
                        setRows((prev) =>
                          prev.map((row, idx) => ({
                            ...row,
                            stage: row.stage > 1 ? row.stage : (idx === 0 ? 1 : 2),
                          })),
                        );
                      }}
                    >
                      <span>{t("theWorld.campaign.modeSequential")}</span>
                    </button>
                  </div>
                </div>

                <label className="the-world-campaign-field is-full">
                  <span className="the-world-campaign-label">{t("theWorld.campaign.fieldSummary")}</span>
                  <textarea
                    className="the-world-campaign-textarea"
                    data-testid="world-campaign-summary-input"
                    rows={2}
                    maxLength={1000}
                    value={summary}
                    placeholder={t("theWorld.campaign.fieldSummaryPlaceholder")}
                    onChange={(e) => setSummary(e.target.value)}
                  />
                </label>
              </div>

              <div className="the-world-campaign-slots-head">
                <h3 className="the-world-qb-section-title">
                  <WorldIcon name="crew" size={13} tone="indigo" />
                  <span>{t("theWorld.campaign.slotsHeading", { count: rows.length })}</span>
                </h3>
                <div className="the-world-campaign-slots-tools">
                  <button
                    type="button"
                    className="the-world-btn"
                    data-testid="world-campaign-toggle-playbook-save"
                    onClick={() => {
                      setPlaybookName((prev) => prev || title);
                      setPlaybookFormOpen((v) => !v);
                    }}
                  >
                    <WorldIcon name="memory" size={12} tone="amber" />
                    <span>{t("theWorld.campaign.saveAsPlaybook")}</span>
                  </button>
                  <button
                    type="button"
                    className="the-world-btn"
                    data-testid="world-campaign-add-slot"
                    disabled={rows.length >= 18}
                    onClick={handleAddRow}
                  >
                    <span>+ {t("theWorld.campaign.addSlot")}</span>
                  </button>
                </div>
              </div>

              {playbookFormOpen ? (
                <div className="the-world-campaign-pb-save-box" data-testid="world-campaign-playbook-form">
                  <input
                    type="text"
                    className="the-world-campaign-input"
                    data-testid="world-campaign-playbook-name-input"
                    maxLength={80}
                    value={playbookName}
                    placeholder={t("theWorld.campaign.playbookNamePlaceholder")}
                    onChange={(e) => setPlaybookName(e.target.value)}
                  />
                  <input
                    type="text"
                    className="the-world-campaign-input"
                    data-testid="world-campaign-playbook-desc-input"
                    maxLength={300}
                    value={playbookDesc}
                    placeholder={t("theWorld.campaign.playbookDescPlaceholder")}
                    onChange={(e) => setPlaybookDesc(e.target.value)}
                  />
                  <button
                    type="button"
                    className="the-world-btn is-active"
                    data-testid="world-campaign-playbook-save-submit"
                    disabled={busy}
                    onClick={() => void handleSavePlaybook()}
                  >
                    <span>{t("theWorld.campaign.playbookSaveSubmit")}</span>
                  </button>
                </div>
              ) : null}

              <div className="the-world-campaign-slot-list">
                {rows.map((row, idx) => {
                  const actor = actorByCommodoreId.get(row.commodoreId);
                  const theaterOptions = theaterOptionsByCommodoreId.get(row.commodoreId) ?? [];
                  return (
                    <div
                      key={row.key}
                      className="the-world-campaign-slot-editor"
                      data-testid={`world-campaign-slot-row-${idx}`}
                    >
                      <div className="the-world-campaign-slot-top">
                        <div className="the-world-campaign-slot-who">
                          {actor ? (
                            <MongleAvatar
                              base={actor.baseId}
                              tone={actor.tone}
                              role={actor.role}
                              state={actor.state}
                              activity={actor.activity}
                              size={20}
                              label={actor.name}
                              decorative
                            />
                          ) : null}
                          <Select
                            className="the-world-campaign-select is-commodore"
                            popupClassName="the-world-campaign-select-popup"
                            label={t("theWorld.campaign.colCommodore")}
                            value={row.commodoreId}
                            options={commodoreOptions}
                            disabled={busy || commodoreOptions.length === 0}
                            onChange={(next) => updateRow(row.key, { commodoreId: next })}
                          />

                          <Select
                            className="the-world-campaign-select is-theater"
                            popupClassName="the-world-campaign-select-popup"
                            label={t("theWorld.campaign.colTheater")}
                            value={row.theaterId}
                            options={theaterOptions}
                            disabled={busy || theaterOptions.length === 0}
                            onChange={(next) => updateRow(row.key, { theaterId: next })}
                          />

                          {executionMode === "sequential" ? (
                            <Select
                              className="the-world-campaign-select is-stage"
                              popupClassName="the-world-campaign-select-popup"
                              label={t("theWorld.campaign.colStage")}
                              value={String(row.stage)}
                              options={stageOptions}
                              disabled={busy}
                              onChange={(next) => updateRow(row.key, { stage: Number(next) })}
                            />
                          ) : null}
                        </div>

                        {rows.length > 1 ? (
                          <button
                            type="button"
                            className="the-world-btn"
                            onClick={() => handleRemoveRow(row.key)}
                          >
                            <span>{t("theWorld.campaign.removeSlot")}</span>
                          </button>
                        ) : null}
                      </div>

                      <div className="the-world-campaign-slot-inputs">
                        <label className="the-world-campaign-slot-field">
                          <span className="the-world-campaign-slot-field-label">
                            {t("theWorld.campaign.colRole")}
                          </span>
                          <input
                            type="text"
                            className="the-world-campaign-input"
                            placeholder={t("theWorld.campaign.colRole")}
                            aria-label={t("theWorld.campaign.colRole")}
                            value={row.role}
                            maxLength={80}
                            onChange={(e) => updateRow(row.key, { role: e.target.value })}
                          />
                        </label>
                        <label className="the-world-campaign-slot-field">
                          <span className="the-world-campaign-slot-field-label">
                            {t("theWorld.campaign.colObjectiveTitle")}
                          </span>
                          <input
                            type="text"
                            className="the-world-campaign-input"
                            placeholder={t("theWorld.campaign.colObjectiveTitle")}
                            aria-label={t("theWorld.campaign.colObjectiveTitle")}
                            value={row.objectiveTitle}
                            maxLength={120}
                            onChange={(e) => updateRow(row.key, { objectiveTitle: e.target.value })}
                          />
                        </label>
                        <label className="the-world-campaign-slot-field is-brief">
                          <span className="the-world-campaign-slot-field-label">
                            {t("theWorld.campaign.colBrief")}
                          </span>
                          <input
                            type="text"
                            className="the-world-campaign-input is-brief"
                            placeholder={t("theWorld.campaign.colBrief")}
                            aria-label={t("theWorld.campaign.colBrief")}
                            value={row.briefSummary}
                            maxLength={2000}
                            onChange={(e) => updateRow(row.key, { briefSummary: e.target.value })}
                          />
                        </label>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          ) : (
            <div className="the-world-campaign-confirm-stage" data-testid="world-campaign-confirm-stage">
              <div className="the-world-campaign-safety-callout" role="note">
                <WorldIcon name="warning" size={15} tone="amber" />
                <span>
                  {t("theWorld.campaign.safetyNotice", { count: savedDraft?.slots.length ?? rows.length })}
                </span>
              </div>

              <div className="the-world-campaign-review-table-wrap">
                <table className="the-world-campaign-review-table" data-testid="world-campaign-review-table">
                  <thead>
                    <tr>
                      <th>{t("theWorld.campaign.colCommodore")}</th>
                      <th>{t("theWorld.campaign.colTheater")}</th>
                      <th>{t("theWorld.campaign.colRole")} · {t("theWorld.campaign.colObjectiveTitle")}</th>
                      <th>{t("theWorld.campaign.colBrief")}</th>
                      <th>{t("theWorld.campaign.colMode")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(savedDraft?.slots ?? []).map((slot) => {
                      const actor = actorByCommodoreId.get(slot.commodoreId);
                      return (
                        <tr key={slot.slotId}>
                          <td>
                            <div className="the-world-campaign-table-actor">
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
                              <span>{actor?.name ?? slot.commodoreId}</span>
                            </div>
                          </td>
                          <td>{slot.theaterLabel || slot.theaterId}</td>
                          <td>
                            <strong>{slot.role}</strong>
                            <div className="the-world-campaign-table-sub">{slot.objectiveTitle}</div>
                          </td>
                          <td>{slot.briefSummary || "—"}</td>
                          <td>
                            {savedDraft?.executionMode === "sequential"
                              ? `${t("theWorld.campaign.modeSequentialShort")} · ${t("theWorld.campaign.stageLabel", { stage: slot.stage })}`
                              : t("theWorld.campaign.modeParallelShort")}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <label className="the-world-campaign-confirm-check">
                <input
                  type="checkbox"
                  data-testid="world-campaign-confirm-checkbox"
                  checked={confirmedChecked}
                  onChange={(e) => setConfirmedChecked(e.target.checked)}
                />
                <span>{t("theWorld.campaign.confirmCheckbox")}</span>
              </label>
            </div>
          )}

          {inlineError ? (
            <div className="the-world-campaign-inline-msg is-error" role="alert" data-testid="world-campaign-inline-error">
              {inlineError}
            </div>
          ) : null}
          {inlineStatus ? (
            <div className="the-world-campaign-inline-msg is-ok" role="status" data-testid="world-campaign-inline-status">
              {inlineStatus}
            </div>
          ) : null}
        </div>

        <footer className="the-world-campaign-composer-foot">
          {step === "edit" ? (
            <>
              <button
                type="button"
                className="the-world-btn"
                data-testid="world-campaign-save-draft"
                disabled={busy}
                onClick={() => void handleSaveDraftOnly()}
              >
                <span>{t("theWorld.campaign.saveDraft")}</span>
              </button>
              <button
                type="button"
                className="the-world-btn is-active"
                data-testid="world-campaign-review-btn"
                disabled={busy}
                onClick={() => void handleProceedToConfirm()}
              >
                <span>{t("theWorld.campaign.proceedReview")}</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="the-world-btn"
                data-testid="world-campaign-back-edit"
                disabled={busy}
                onClick={() => {
                  setConfirmedChecked(false);
                  setStep("edit");
                }}
              >
                <span>{t("theWorld.campaign.backToEdit")}</span>
              </button>
              <button
                type="button"
                className="the-world-btn is-active"
                data-testid="world-campaign-confirm-dispatch"
                disabled={busy || !confirmedChecked || !savedDraft}
                onClick={() => void handleConfirmDispatch()}
              >
                <span>
                  {busy
                    ? t("theWorld.campaign.dispatching")
                    : t("theWorld.campaign.confirmDispatch", { count: savedDraft?.slots.length ?? rows.length })}
                </span>
              </button>
            </>
          )}
        </footer>
      </section>
    </div>
  );
});
