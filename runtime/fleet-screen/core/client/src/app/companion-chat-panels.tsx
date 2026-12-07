import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { TaskforceLedgerEntry, TaskforceSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import type { CommodoreRoutine, CommodoreStateView } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { SharedFolderEntry, SharedFolderList } from "@fleet-console/protocol/features/objectives/shared/shared-folder";
import type { Objective } from "@fleet-console/protocol/features/objectives/shared/types";

import { rosterModelOptions, useModelRoster } from "../../../../features/ai-gateway/client/model-roster-store.js";
import { readCommodoreList } from "../../../../features/commodore/client/commodore-list.js";
import {
  messageCommodore,
  setCommodoreCoordinates,
  toggleCommodoreRoutine,
} from "../../../../features/commodore/client/commodore-state.js";
import {
  loadTaskforce,
  mutateTaskforce,
  refreshTaskforces,
  useTaskforce,
  useTaskforces,
} from "../../../../features/commodore/client/taskforce/state.js";
import { bytesLabel } from "../../../../features/objectives/client/result-content.js";
import type { ServerStore } from "../runtime/server-store.js";

export type PanelLocale = "en" | "ko";

function localeTag(locale: PanelLocale): string {
  return locale === "ko" ? "ko-KR" : "en-US";
}

function panelStrings(locale: PanelLocale) {
  if (locale === "ko") {
    return {
      modelChipDefault: "기본 모델",
      modelPickerLabel: "사령관 모델 · 추론 강도",
      modelHeading: "사령관 모델",
      effortHeading: "추론 강도",
      modelResetDefault: "기본값 사용",
      modelEmpty: "사용 가능한 모델이 없어요.",
      modelSaveFailed: "모델을 변경하지 못했어요.",
      routinesLabel: "루틴",
      routinesHeading: "예약 루틴",
      routinesEmpty: "등록된 루틴이 없어요.",
      routinesNextRun: "다음 실행",
      routinesOff: "꺼짐",
      routinesRunNow: "즉시 실행",
      routinesActionFailed: "루틴 작업을 처리하지 못했어요.",
      routinesDaily: "매일",
      routinesWeekdays: "평일",
      routinesEveryMinutes: (n: number) => `${n}분마다`,
      routinesEveryHours: (n: number) => `${n}시간마다`,
      briefSectionTitle: "브리프 · 기준",
      briefNoteLabel: "목표 브리프",
      briefNotePlaceholder: "목표 배경과 요구사항을 입력하세요…",
      briefSave: "브리프 저장",
      criteriaAddPlaceholder: "새 달성 기준 추가…",
      criteriaAddBtn: "추가",
      criteriaEditBtn: "수정",
      criteriaSaveBtn: "저장",
      criteriaCancelBtn: "취소",
      criteriaRemoveBtn: "삭제",
      sharedSectionTitle: "공유 문서",
      sharedEmpty: "공유 문서가 아직 없어요.",
      sharedLoading: "문서를 불러오는 중…",
      sharedLoadError: "문서를 불러오지 못했어요.",
      sharedBackToGoal: "목표로",
      sharedClose: "닫기",
      sharedBinaryNotice: "텍스트 또는 이미지 파일만 미리볼 수 있어요.",
      taskforceHeading: "단체방",
      taskforceClose: "단체방 닫기",
      taskforceBack: "목록",
      taskforceEmpty: "참여 중인 단체방이 없어요.",
      taskforceMembersCount: (n: number) => `${n}명`,
      taskforceSpeaking: "발언 중…",
      taskforceLoading: "대화를 불러오는 중…",
      taskforceLoadError: "단체방 대화를 불러오지 못했어요.",
      taskforceInputPlaceholder: "단체방에 한 줄 지시 보내기…",
      taskforceSend: "전송",
      taskforcePersonLabel: "나",
      taskforceSystemLabel: "시스템",
      taskforceNoMessages: "아직 대화가 없어요.",
      actionFailed: "요청을 처리하지 못했어요.",
    } as const;
  }
  return {
    modelChipDefault: "Default model",
    modelPickerLabel: "Commodore model & effort",
    modelHeading: "Commodore model",
    effortHeading: "Reasoning effort",
    modelResetDefault: "Use default",
    modelEmpty: "No models available.",
    modelSaveFailed: "Could not update model.",
    routinesLabel: "Routines",
    routinesHeading: "Scheduled routines",
    routinesEmpty: "No routines configured.",
    routinesNextRun: "Next run",
    routinesOff: "Off",
    routinesRunNow: "Run now",
    routinesActionFailed: "Could not complete routine action.",
    routinesDaily: "Daily",
    routinesWeekdays: "Weekdays",
    routinesEveryMinutes: (n: number) => `Every ${n}m`,
    routinesEveryHours: (n: number) => `Every ${n}h`,
    briefSectionTitle: "Brief & criteria",
    briefNoteLabel: "Goal brief",
    briefNotePlaceholder: "Describe goal context and requirements…",
    briefSave: "Save brief",
    criteriaAddPlaceholder: "Add a success criterion…",
    criteriaAddBtn: "Add",
    criteriaEditBtn: "Edit",
    criteriaSaveBtn: "Save",
    criteriaCancelBtn: "Cancel",
    criteriaRemoveBtn: "Remove",
    sharedSectionTitle: "Shared files",
    sharedEmpty: "No shared files yet.",
    sharedLoading: "Loading file…",
    sharedLoadError: "Could not load shared file.",
    sharedBackToGoal: "Back to goal",
    sharedClose: "Close",
    sharedBinaryNotice: "Only text or image files can be previewed inline.",
    taskforceHeading: "Rooms",
    taskforceClose: "Close rooms",
    taskforceBack: "List",
    taskforceEmpty: "No taskforce rooms yet.",
    taskforceMembersCount: (n: number) => `${n} members`,
    taskforceSpeaking: "Speaking…",
    taskforceLoading: "Loading thread…",
    taskforceLoadError: "Could not load taskforce thread.",
    taskforceInputPlaceholder: "Send a one-line directive to the room…",
    taskforceSend: "Send",
    taskforcePersonLabel: "You",
    taskforceSystemLabel: "System",
    taskforceNoMessages: "No messages yet.",
    actionFailed: "Could not complete action.",
  } as const;
}

function formatRoutineSchedule(
  routine: CommodoreRoutine,
  locale: PanelLocale,
  timeZone?: string,
): string {
  const strings = panelStrings(locale);
  const { schedule } = routine;
  if (schedule.kind === "every") {
    return schedule.minutes % 60 === 0
      ? strings.routinesEveryHours(schedule.minutes / 60)
      : strings.routinesEveryMinutes(schedule.minutes);
  }
  if (schedule.kind === "once") {
    return new Intl.DateTimeFormat(localeTag(locale), {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZone,
    }).format(schedule.at);
  }
  const [hour = 0, minute = 0] = schedule.time.split(":").map(Number);
  const time = new Intl.DateTimeFormat(localeTag(locale), {
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(2024, 0, 7, hour, minute));
  const days = [...schedule.days].sort((a, b) => a - b);
  const dayLabel = days.length === 7
    ? strings.routinesDaily
    : days.join(",") === "1,2,3,4,5"
      ? strings.routinesWeekdays
      : days
        .map((day) => new Intl.DateTimeFormat(localeTag(locale), { weekday: "short" }).format(new Date(2024, 0, 7 + day)))
        .join(" · ");
  return `${dayLabel} ${time}`;
}

function formatDateTime(at: number | undefined, locale: PanelLocale, timeZone?: string): string {
  if (!at || !Number.isFinite(at)) return "—";
  return new Intl.DateTimeFormat(localeTag(locale), {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  }).format(at);
}

/**
 * D3: Lightweight model & effort selector for the floating chat composer bar.
 * Uses the official model-roster-store and `setCommodoreCoordinates` without writing global settings.
 */
export function CompanionModelEffortPicker({
  commodoreId,
  view,
  locale,
}: {
  readonly commodoreId: string;
  readonly view: CommodoreStateView | null;
  readonly locale: PanelLocale;
}) {
  const strings = panelStrings(locale);
  const roster = useModelRoster("agent");
  const options = useMemo(() => (roster ? rosterModelOptions(roster) : []), [roster]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const currentModelId = view?.state.model ?? view?.defaults.model ?? "";
  const currentEffort = view?.state.effort ?? view?.defaults.effort ?? "";
  const isOverridden = Boolean(view?.state.model || view?.state.effort);
  const currentOption = useMemo(
    () => options.find((opt) => opt.id === currentModelId) ?? null,
    [options, currentModelId],
  );
  const chipLabel = currentOption?.label ?? (currentModelId || strings.modelChipDefault);
  const effortLevels = currentOption?.effortLevels ?? [];

  useEffect(() => {
    setOpen(false);
    setError(null);
  }, [commodoreId]);

  useEffect(() => {
    if (!open || typeof document === "undefined" || typeof window === "undefined") return undefined;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (target instanceof Node && rootRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const applyCoordinates = useCallback(
    (next: { readonly model: string; readonly effort: string } | null) => {
      if (busy) return;
      setBusy(true);
      setError(null);
      void setCommodoreCoordinates(commodoreId, next)
        .catch(() => setError(strings.modelSaveFailed))
        .finally(() => setBusy(false));
    },
    [busy, commodoreId, strings.modelSaveFailed],
  );

  return (
    <div ref={rootRef} className="companion-model-picker" data-companion-model-picker="true">
      <button
        type="button"
        className={`companion-model-chip${open ? " is-active" : ""}`}
        data-companion-model-trigger="true"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={strings.modelPickerLabel}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="companion-model-chip-name">{chipLabel}</span>
        {currentEffort ? (
          <span className="companion-model-chip-effort" data-companion-model-effort-badge={currentEffort}>
            {currentEffort}
          </span>
        ) : null}
      </button>

      {open ? (
        <div
          className="companion-model-popover"
          role="dialog"
          aria-label={strings.modelPickerLabel}
          data-companion-model-popover="true"
        >
          <div className="companion-popover-head">
            <span className="companion-popover-title">{strings.modelHeading}</span>
            {isOverridden ? (
              <button
                type="button"
                className="companion-objective-btn"
                data-companion-model-reset="true"
                disabled={busy}
                onClick={() => applyCoordinates(null)}
              >
                {strings.modelResetDefault}
              </button>
            ) : null}
          </div>
          {error ? <p className="companion-objective-error" role="alert">{error}</p> : null}
          {options.length === 0 ? (
            <p className="companion-objective-empty">{strings.modelEmpty}</p>
          ) : (
            <div className="companion-model-list" role="listbox" aria-label={strings.modelHeading}>
              {options.map((opt) => {
                const selected = opt.id === currentModelId;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className={`companion-model-option${selected ? " is-selected" : ""}`}
                    data-companion-model-option={opt.id}
                    disabled={busy}
                    onClick={() => {
                      const levels = opt.effortLevels ?? [];
                      const nextEffort = levels.includes(currentEffort)
                        ? currentEffort
                        : (levels[0] ?? currentEffort);
                      applyCoordinates({ model: opt.id, effort: nextEffort });
                    }}
                  >
                    <span className="companion-model-option-label">{opt.label}</span>
                    {opt.provider ? (
                      <span className="companion-model-option-meta">{opt.provider}</span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          )}

          {effortLevels.length > 0 ? (
            <div className="companion-effort-section" data-companion-effort-section="true">
              <span className="companion-popover-title">{strings.effortHeading}</span>
              <div className="companion-effort-row">
                {effortLevels.map((level) => {
                  const selected = level === currentEffort;
                  return (
                    <button
                      key={level}
                      type="button"
                      className={`companion-effort-chip${selected ? " is-selected" : ""}`}
                      data-companion-effort-option={level}
                      aria-pressed={selected}
                      disabled={busy || !currentModelId}
                      onClick={() => {
                        if (!currentModelId) return;
                        applyCoordinates({ model: currentModelId, effort: level });
                      }}
                    >
                      {level}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * D3: Lightweight header popover for per-commodore scheduled routines
 * (list, next run time, enable/disable toggle, and immediate Run Now via `/api/v1/commodore/message`).
 */
export function CompanionRoutinesPopover({
  commodoreId,
  view,
  locale,
}: {
  readonly commodoreId: string;
  readonly view: CommodoreStateView | null;
  readonly locale: PanelLocale;
}) {
  const strings = panelStrings(locale);
  const routines = view?.state.routines ?? [];
  const enabledCount = routines.filter((r) => r.enabled).length;
  const [open, setOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setOpen(false);
    setError(null);
  }, [commodoreId]);

  useEffect(() => {
    if (!open || typeof document === "undefined" || typeof window === "undefined") return undefined;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (target instanceof Node && rootRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const handleToggle = useCallback(
    (routine: CommodoreRoutine) => {
      if (busyId !== null) return;
      setBusyId(routine.id);
      setError(null);
      void toggleCommodoreRoutine(commodoreId, routine.id, !routine.enabled)
        .catch(() => setError(strings.routinesActionFailed))
        .finally(() => setBusyId(null));
    },
    [busyId, commodoreId, strings.routinesActionFailed],
  );

  const handleRunNow = useCallback(
    (routine: CommodoreRoutine) => {
      if (busyId !== null) return;
      setBusyId(routine.id);
      setError(null);
      const prompt = locale === "ko"
        ? `루틴 "${routine.name}" 작업을 지금 즉시 실행해 주세요:\n${routine.task}`
        : `Please run routine "${routine.name}" right now:\n${routine.task}`;
      void messageCommodore(commodoreId, prompt)
        .then(() => setOpen(false))
        .catch(() => setError(strings.routinesActionFailed))
        .finally(() => setBusyId(null));
    },
    [busyId, commodoreId, locale, strings.routinesActionFailed],
  );

  return (
    <div ref={rootRef} className="companion-routines-host">
      <button
        type="button"
        className={`companion-chat-head-btn companion-chat-routines-btn${open ? " is-active" : ""}`}
        data-companion-routines-toggle="true"
        data-routines-count={String(enabledCount)}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span>{strings.routinesLabel}</span>
        {enabledCount > 0 ? (
          <span className="companion-chat-head-count">{enabledCount}</span>
        ) : null}
      </button>

      {open ? (
        <div
          className="companion-routines-popover"
          role="dialog"
          aria-label={strings.routinesHeading}
          data-companion-routines-popover="true"
        >
          <div className="companion-popover-head">
            <span className="companion-popover-title">
              {strings.routinesHeading} ({enabledCount}/{routines.length})
            </span>
          </div>
          {error ? <p className="companion-objective-error" role="alert">{error}</p> : null}
          {routines.length === 0 ? (
            <p className="companion-objective-empty">{strings.routinesEmpty}</p>
          ) : (
            <div className="companion-routines-list">
              {routines.map((routine) => {
                const nextAt = view?.run.routineNextRuns?.[routine.id];
                const isBusy = busyId === routine.id;
                return (
                  <div
                    key={routine.id}
                    className={`companion-routine-row${routine.enabled ? "" : " is-off"}`}
                    data-companion-routine-row={routine.id}
                  >
                    <div className="companion-routine-info">
                      <span className="companion-routine-name">{routine.name}</span>
                      <span className="companion-routine-meta">
                        {formatRoutineSchedule(routine, locale, view?.run.routineTimeZone)} · {strings.routinesNextRun}:{" "}
                        {routine.enabled
                          ? formatDateTime(nextAt, locale, view?.run.routineTimeZone)
                          : strings.routinesOff}
                      </span>
                    </div>
                    <div className="companion-routine-actions">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={routine.enabled}
                        className={`companion-routine-switch${routine.enabled ? " is-on" : ""}`}
                        data-companion-routine-toggle={routine.id}
                        disabled={isBusy}
                        onClick={() => handleToggle(routine)}
                      >
                        {routine.enabled ? "ON" : "OFF"}
                      </button>
                      <button
                        type="button"
                        className="companion-objective-btn"
                        data-companion-routine-run={routine.id}
                        disabled={isBusy}
                        onClick={() => handleRunNow(routine)}
                      >
                        {strings.routinesRunNow}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

/**
 * D2: Collapsible Brief (`note`) & Criteria inline editor inside the Objective Drawer.
 */
export function CompanionBriefCriteriaEditor({
  objective,
  locale,
  busy,
  onPost,
}: {
  readonly objective: Objective;
  readonly locale: PanelLocale;
  readonly busy: boolean;
  readonly onPost: (path: string, body: Record<string, unknown>) => Promise<void>;
}) {
  const strings = panelStrings(locale);
  const [expanded, setExpanded] = useState(false);
  const [noteDraft, setNoteDraft] = useState(objective.note ?? "");
  const [newCriterionText, setNewCriterionText] = useState("");
  const [editingCriterionId, setEditingCriterionId] = useState<string | null>(null);
  const [editingCriterionText, setEditingCriterionText] = useState("");

  useEffect(() => {
    setNoteDraft(objective.note ?? "");
    setEditingCriterionId(null);
    setEditingCriterionText("");
  }, [objective.id, objective.note]);

  const criteria = Array.isArray(objective.criteria) ? objective.criteria : [];
  const noteDirty = noteDraft !== (objective.note ?? "");

  return (
    <section className="companion-objective-section" data-companion-objective-brief-section="true">
      <button
        type="button"
        className="companion-objective-collapse-toggle"
        data-companion-objective-brief-toggle="true"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
      >
        <span className="companion-objective-section-title">{strings.briefSectionTitle}</span>
        <span className="companion-objective-check-meta" aria-hidden="true">
          {expanded ? "▾" : "▸"}
        </span>
      </button>

      {expanded ? (
        <div className="companion-brief-editor" data-companion-brief-editor="true">
          <div className="companion-brief-note-block">
            <label className="companion-brief-label" htmlFor={`companion-note-${objective.id}`}>
              {strings.briefNoteLabel}
            </label>
            <textarea
              id={`companion-note-${objective.id}`}
              className="companion-objective-extend-input"
              data-companion-objective-note-input="true"
              rows={3}
              value={noteDraft}
              placeholder={strings.briefNotePlaceholder}
              disabled={busy}
              onChange={(event) => setNoteDraft(event.target.value)}
            />
            <div className="companion-objective-btn-row">
              <button
                type="button"
                className="companion-objective-btn is-primary"
                data-companion-objective-note-save="true"
                disabled={busy || !noteDirty}
                onClick={() => {
                  void onPost("/objective/patch", { patch: { note: noteDraft } });
                }}
              >
                {strings.briefSave}
              </button>
            </div>
          </div>

          <div className="companion-criteria-editor">
            <ul className="companion-objective-list">
              {criteria.map((criterion) => {
                const isEditing = editingCriterionId === criterion.id;
                return (
                  <li
                    key={criterion.id}
                    className={`companion-criterion-edit-row${criterion.met ? " is-done" : ""}`}
                    data-companion-criterion-row={criterion.id}
                  >
                    {isEditing ? (
                      <div className="companion-inline-form">
                        <input
                          type="text"
                          className="companion-inline-input"
                          data-companion-criterion-edit-input={criterion.id}
                          value={editingCriterionText}
                          disabled={busy}
                          onChange={(event) => setEditingCriterionText(event.target.value)}
                        />
                        <button
                          type="button"
                          className="companion-objective-btn is-primary"
                          data-companion-criterion-save={criterion.id}
                          disabled={busy || editingCriterionText.trim().length === 0}
                          onClick={() => {
                            const trimmed = editingCriterionText.trim();
                            if (!trimmed) return;
                            void onPost("/criterion/patch", {
                              criterionId: criterion.id,
                              patch: { text: trimmed },
                            }).then(() => {
                              setEditingCriterionId(null);
                              setEditingCriterionText("");
                            });
                          }}
                        >
                          {strings.criteriaSaveBtn}
                        </button>
                        <button
                          type="button"
                          className="companion-objective-btn"
                          disabled={busy}
                          onClick={() => {
                            setEditingCriterionId(null);
                            setEditingCriterionText("");
                          }}
                        >
                          {strings.criteriaCancelBtn}
                        </button>
                      </div>
                    ) : (
                      <div className="companion-criterion-display">
                        <span className="companion-objective-check-mark" aria-hidden="true">
                          {criterion.met ? "✓" : "○"}
                        </span>
                        <span className="companion-objective-check-text">{criterion.text}</span>
                        <div className="companion-criterion-actions">
                          <button
                            type="button"
                            className="companion-objective-btn"
                            data-companion-criterion-edit={criterion.id}
                            disabled={busy}
                            onClick={() => {
                              setEditingCriterionId(criterion.id);
                              setEditingCriterionText(criterion.text);
                            }}
                          >
                            {strings.criteriaEditBtn}
                          </button>
                          <button
                            type="button"
                            className="companion-objective-btn is-danger"
                            data-companion-criterion-remove={criterion.id}
                            disabled={busy}
                            onClick={() => {
                              void onPost("/criterion/remove", { criterionId: criterion.id });
                            }}
                          >
                            {strings.criteriaRemoveBtn}
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>

            <form
              className="companion-inline-form"
              onSubmit={(event) => {
                event.preventDefault();
                const trimmed = newCriterionText.trim();
                if (!trimmed || busy) return;
                void onPost("/criterion/add", { criterion: { text: trimmed } }).then(() => {
                  setNewCriterionText("");
                });
              }}
            >
              <input
                type="text"
                className="companion-inline-input"
                data-companion-criterion-add-input="true"
                value={newCriterionText}
                placeholder={strings.criteriaAddPlaceholder}
                disabled={busy}
                onChange={(event) => setNewCriterionText(event.target.value)}
              />
              <button
                type="submit"
                className="companion-objective-btn is-primary"
                data-companion-criterion-add-submit="true"
                disabled={busy || newCriterionText.trim().length === 0}
              >
                {strings.criteriaAddBtn}
              </button>
            </form>
          </div>
        </div>
      ) : null}
    </section>
  );
}

/**
 * D2: Shared folder (`shared/list`) file list inside the Objective Drawer.
 */
export function CompanionSharedFilesSection({
  store,
  objectiveId,
  locale,
  onOpenFile,
}: {
  readonly store: ServerStore;
  readonly objectiveId: string;
  readonly locale: PanelLocale;
  readonly onOpenFile: (entry: SharedFolderEntry) => void;
}) {
  const strings = panelStrings(locale);
  const [entries, setEntries] = useState<readonly SharedFolderEntry[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoaded(false);
    setEntries([]);
    void store
      .request(`/api/v1/objectives/shared/list?objectiveId=${encodeURIComponent(objectiveId)}`)
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json().catch(() => null)) as SharedFolderList | null;
      })
      .then((data) => {
        if (cancelled) return;
        setEntries(Array.isArray(data?.entries) ? data.entries : []);
        setLoaded(true);
      })
      .catch(() => {
        if (!cancelled) {
          setEntries([]);
          setLoaded(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [store, objectiveId]);

  if (!loaded || entries.length === 0) return null;

  return (
    <section className="companion-objective-section" data-companion-objective-shared="true">
      <h3 className="companion-objective-section-title">
        {strings.sharedSectionTitle} ({entries.length})
      </h3>
      <div className="companion-objective-results">
        {entries.map((entry) => (
          <button
            key={entry.path}
            type="button"
            className="companion-objective-result-link"
            data-companion-shared-file={entry.path}
            onClick={() => onOpenFile(entry)}
          >
            <span className="companion-objective-result-tag">{entry.kind.toUpperCase()}</span>
            <span className="companion-objective-result-label">{entry.path}</span>
            <span className="companion-objective-result-note">{bytesLabel(entry.bytes)}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

/**
 * D2: Lightweight inline preview sheet for a `shared/` file (`GET /api/v1/objectives/shared/file`).
 */
export function CompanionSharedFileViewer({
  store,
  objectiveId,
  entry,
  locale,
  onBack,
  onClose,
}: {
  readonly store: ServerStore;
  readonly objectiveId: string;
  readonly entry: SharedFolderEntry;
  readonly locale: PanelLocale;
  readonly onBack: () => void;
  readonly onClose: () => void;
}) {
  const strings = panelStrings(locale);
  const [content, setContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(entry.kind === "text");
  const [failed, setFailed] = useState(false);

  const filePath = `/api/v1/objectives/shared/file?objectiveId=${encodeURIComponent(objectiveId)}&path=${encodeURIComponent(entry.path)}`;

  useEffect(() => {
    if (entry.kind !== "text") {
      setLoading(false);
      setFailed(false);
      setContent(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    setContent(null);
    void store
      .request(filePath)
      .then(async (res) => {
        if (!res.ok) throw new Error(`http_${res.status}`);
        return await res.text();
      })
      .then((text) => {
        if (!cancelled) {
          setContent(text);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFailed(true);
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [store, filePath, entry.kind]);

  return (
    <div className="companion-objective-drawer-body" data-companion-shared-viewer={entry.path}>
      <div className="companion-objective-subhead">
        <button
          type="button"
          className="companion-objective-nav-btn"
          data-companion-shared-back="true"
          onClick={onBack}
        >
          ← {strings.sharedBackToGoal}
        </button>
        <button
          type="button"
          className="companion-chat-head-btn is-close"
          aria-label={strings.sharedClose}
          title={strings.sharedClose}
          onClick={onClose}
        >
          ×
        </button>
      </div>
      <div className="companion-objective-detail-scroll">
        <div className="companion-objective-detail-head">
          <h2 className="companion-objective-detail-title">{entry.path}</h2>
          <span className="companion-objective-badge">{bytesLabel(entry.bytes)}</span>
        </div>
        <div className="companion-evidence-body">
          {entry.kind === "image" ? (
            <img
              className="companion-evidence-image"
              src={store.mediaUrl(filePath)}
              alt={entry.path}
              draggable={false}
            />
          ) : entry.kind === "text" ? (
            loading ? (
              <p className="companion-objective-empty">{strings.sharedLoading}</p>
            ) : failed ? (
              <p className="companion-objective-error" role="alert">{strings.sharedLoadError}</p>
            ) : (
              <pre className="companion-shared-preview-text" data-companion-shared-content="true">
                {content ?? ""}
              </pre>
            )
          ) : (
            <p className="companion-objective-empty">{strings.sharedBinaryNotice}</p>
          )}
        </div>
      </div>
    </div>
  );
}

function speakerLabel(
  entry: TaskforceLedgerEntry,
  commodoreLabels: ReadonlyMap<string, string>,
  locale: PanelLocale,
): string {
  const strings = panelStrings(locale);
  if (entry.speaker.kind === "person") return strings.taskforcePersonLabel;
  if (entry.speaker.kind === "system") return strings.taskforceSystemLabel;
  return commodoreLabels.get(entry.speaker.commodoreId) ?? entry.speaker.commodoreId;
}

/**
 * F1: Lightweight Taskforce (단체방) command bridge drawer — room list, thread reader,
 * one-line directive poster (`taskforce/post`), and live SSE updates.
 */
export function CompanionTaskforceDrawer({
  activeServer,
  selectedTaskforceId,
  seenSeqById,
  locale,
  onSelectTaskforce,
  onMarkSeen,
  onClose,
}: {
  readonly activeServer?: ServerStore | null;
  readonly selectedTaskforceId: string | null;
  readonly seenSeqById: Readonly<Record<string, number>>;
  readonly locale: PanelLocale;
  readonly onSelectTaskforce: (taskforceId: string | null) => void;
  readonly onMarkSeen: (taskforceId: string, seq: number) => void;
  readonly onClose: () => void;
}) {
  const strings = panelStrings(locale);
  const taskforces = useTaskforces();
  const activeServerId = activeServer?.id ?? null;
  const activeServerStatus = useSyncExternalStore(
    useCallback(
      (listener) => (activeServer ? activeServer.subscribeStatus(listener) : () => undefined),
      [activeServer],
    ),
    () => activeServer?.connection.status.get() ?? null,
    () => null,
  );

  useEffect(() => {
    if (activeServer && activeServerStatus !== "open") return;
    void refreshTaskforces(activeServer ?? undefined).catch(() => undefined);
  }, [activeServer, activeServerStatus]);

  const commodoreLabels = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of readCommodoreList()) {
      map.set(row.commodoreId, row.alias?.trim() || row.label?.trim() || row.commodoreId);
    }
    return map;
  }, [taskforces, activeServerId]);

  if (selectedTaskforceId) {
    return (
      <CompanionTaskforceThread
        taskforceId={selectedTaskforceId}
        summary={taskforces.find((tf) => tf.id === selectedTaskforceId) ?? null}
        commodoreLabels={commodoreLabels}
        locale={locale}
        onMarkSeen={onMarkSeen}
        onBack={() => onSelectTaskforce(null)}
        onClose={onClose}
      />
    );
  }

  return (
    <aside
      id="companion-taskforce-drawer"
      className="companion-taskforce-drawer"
      aria-label={strings.taskforceHeading}
      data-companion-taskforce-drawer="true"
    >
      <div className="companion-objective-subhead">
        <h2 className="companion-objective-drawer-heading">
          {strings.taskforceHeading} ({taskforces.length})
        </h2>
        <button
          type="button"
          className="companion-chat-head-btn is-close"
          data-companion-taskforce-close="true"
          aria-label={strings.taskforceClose}
          title={strings.taskforceClose}
          onClick={onClose}
        >
          ×
        </button>
      </div>

      <div className="companion-objective-detail-scroll" data-companion-taskforce-list="true">
        {taskforces.length === 0 ? (
          <p className="companion-objective-empty" data-companion-taskforce-empty="true">
            {strings.taskforceEmpty}
          </p>
        ) : (
          <div className="companion-taskforce-list">
            {taskforces.map((tf: TaskforceSummary) => {
              const seenSeq = seenSeqById[tf.id] ?? 0;
              const unread = tf.lastSeq > seenSeq && seenSeq > 0;
              const isSpeaking = tf.judging.length > 0;
              return (
                <button
                  key={tf.id}
                  type="button"
                  className={`companion-taskforce-item${unread ? " is-unread" : ""}`}
                  data-companion-taskforce-item={tf.id}
                  onClick={() => onSelectTaskforce(tf.id)}
                >
                  <div className="companion-taskforce-item-head">
                    <span className="companion-objective-item-title">{tf.name}</span>
                    <div className="companion-taskforce-item-badges">
                      {isSpeaking ? (
                        <span className="companion-objective-badge" data-tone="live">
                          {strings.taskforceSpeaking}
                        </span>
                      ) : null}
                      {unread ? (
                        <span className="companion-chat-attention-dot" aria-hidden="true" />
                      ) : null}
                      <span className="companion-objective-check-meta">
                        {strings.taskforceMembersCount(tf.members.length)}
                      </span>
                    </div>
                  </div>
                  {tf.preview?.text ? (
                    <p className="companion-taskforce-item-preview">{tf.preview.text}</p>
                  ) : tf.topic ? (
                    <p className="companion-taskforce-item-preview">{tf.topic}</p>
                  ) : null}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
}

function CompanionTaskforceThread({
  taskforceId,
  summary,
  commodoreLabels,
  locale,
  onMarkSeen,
  onBack,
  onClose,
}: {
  readonly taskforceId: string;
  readonly summary: TaskforceSummary | null;
  readonly commodoreLabels: ReadonlyMap<string, string>;
  readonly locale: PanelLocale;
  readonly onMarkSeen: (taskforceId: string, seq: number) => void;
  readonly onBack: () => void;
  readonly onClose: () => void;
}) {
  const strings = panelStrings(locale);
  const snapshot = useTaskforce(taskforceId);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const logEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setError(null);
    void loadTaskforce(taskforceId).catch(() => undefined);
  }, [taskforceId]);

  const latestSeq = snapshot.entries.at(-1)?.seq ?? snapshot.state?.lastSeq ?? summary?.lastSeq ?? 0;
  useEffect(() => {
    if (latestSeq > 0) {
      onMarkSeen(taskforceId, latestSeq);
    }
  }, [taskforceId, latestSeq, onMarkSeen]);

  useEffect(() => {
    logEndRef.current?.scrollIntoView?.({ block: "end" });
  }, [snapshot.entries.length]);

  const title = snapshot.state?.name ?? summary?.name ?? taskforceId;
  const speakingNames = snapshot.judging.map((id) => commodoreLabels.get(id) ?? id);

  return (
    <aside
      id="companion-taskforce-drawer"
      className="companion-taskforce-drawer"
      aria-label={title}
      data-companion-taskforce-drawer="true"
      data-companion-taskforce-thread={taskforceId}
    >
      <div className="companion-objective-subhead">
        <button
          type="button"
          className="companion-objective-nav-btn"
          data-companion-taskforce-back="true"
          onClick={onBack}
        >
          ← {strings.taskforceBack}
        </button>
        <h2 className="companion-objective-drawer-heading companion-taskforce-thread-title">{title}</h2>
        <button
          type="button"
          className="companion-chat-head-btn is-close"
          data-companion-taskforce-close="true"
          aria-label={strings.taskforceClose}
          title={strings.taskforceClose}
          onClick={onClose}
        >
          ×
        </button>
      </div>

      <div className="companion-taskforce-thread-scroll">
        {!snapshot.loaded && !snapshot.error ? (
          <p className="companion-objective-empty">{strings.taskforceLoading}</p>
        ) : snapshot.error ? (
          <p className="companion-objective-error" role="alert">{strings.taskforceLoadError}</p>
        ) : snapshot.entries.length === 0 ? (
          <p className="companion-objective-empty">{strings.taskforceNoMessages}</p>
        ) : (
          <div className="companion-taskforce-messages" data-companion-taskforce-messages="true">
            {snapshot.entries.map((entry) => (
              <div
                key={entry.seq}
                className={`companion-taskforce-msg is-${entry.speaker.kind}`}
                data-companion-taskforce-entry={String(entry.seq)}
              >
                <div className="companion-taskforce-msg-head">
                  <span className="companion-taskforce-msg-speaker">
                    {speakerLabel(entry, commodoreLabels, locale)}
                  </span>
                  <span className="companion-objective-check-meta">
                    {formatDateTime(entry.at, locale)}
                  </span>
                </div>
                <p className="companion-taskforce-msg-text">{entry.text}</p>
              </div>
            ))}
            <div ref={logEndRef} />
          </div>
        )}
      </div>

      {speakingNames.length > 0 ? (
        <div className="companion-taskforce-judging" data-companion-taskforce-judging="true">
          {speakingNames.join(", ")} · {strings.taskforceSpeaking}
        </div>
      ) : null}

      {error ? <p className="companion-objective-error" role="alert">{error}</p> : null}

      <form
        className="companion-taskforce-composer"
        onSubmit={(event) => {
          event.preventDefault();
          const trimmed = draft.trim();
          if (!trimmed || sending) return;
          setSending(true);
          setError(null);
          void mutateTaskforce("post", { taskforceId, text: trimmed })
            .then(() => setDraft(""))
            .catch(() => setError(strings.actionFailed))
            .finally(() => setSending(false));
        }}
      >
        <input
          type="text"
          className="companion-inline-input"
          data-companion-taskforce-input="true"
          value={draft}
          placeholder={strings.taskforceInputPlaceholder}
          disabled={sending}
          onChange={(event) => setDraft(event.target.value)}
        />
        <button
          type="submit"
          className="companion-objective-btn is-primary"
          data-companion-taskforce-submit="true"
          disabled={sending || draft.trim().length === 0}
        >
          {strings.taskforceSend}
        </button>
      </form>
    </aside>
  );
}
