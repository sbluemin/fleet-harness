import type { ConsoleLocale } from "@fleet-console/i18n";
import { PopupPortal, usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { ChevronGlyph, MenuCheckGlyph, useSelect, type SelectOption } from "@fleet-console/ui/react";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";

import { MongleAvatar } from "../../../workspace/client/components/mongle-avatar.js";
import {
  buildCreateRoutineMessage,
  buildEditRoutineMessage,
  buildPresetSchedule,
  buildRunRoutineNowMessage,
  formatRoutineScheduleSummary,
  type WorldRoutinePresetId,
} from "../../shared/world-routine-commands.js";
import type {
  WorldActorSpec,
  WorldRoutineItem,
  WorldRoutineSchedule,
  WorldSnapshot,
  WorldVillageSpec,
} from "../../shared/world-types.js";
import type { TheWorldClientDeps } from "../deps.js";
import { playDistrictHover, playDistrictSelect } from "../engine/world-audio.js";
import { getWorldT, type TheWorldMessageKey } from "../i18n/index.js";
import { resolveWorldActorEffectiveHat, useWorldWeatherMode } from "../world-store.js";
import { WorldIcon } from "./world-icons.js";

export type RoutineTimelineBucket = "all" | "next24h" | "running" | "attention" | "recent" | "paused";

function useAlwaysOnline(): boolean {
  return true;
}

const WEEKDAY_INDICES = [1, 2, 3, 4, 5, 6, 0] as const;

const PRESET_OPTIONS: readonly {
  readonly id: WorldRoutinePresetId;
  readonly labelKey: TheWorldMessageKey;
}[] = [
  { id: "daily_0900", labelKey: "theWorld.routines.presetDaily0900" },
  { id: "weekdays_0900", labelKey: "theWorld.routines.presetWeekdays0900" },
  { id: "every_60m", labelKey: "theWorld.routines.presetEvery60m" },
  { id: "every_240m", labelKey: "theWorld.routines.presetEvery240m" },
  { id: "once_in_1h", labelKey: "theWorld.routines.presetOnce1h" },
  { id: "custom", labelKey: "theWorld.routines.presetCustom" },
];

function formatClockTime(
  epochMs: number | null,
  locale: ConsoleLocale | undefined,
  timeZone?: string,
): string {
  if (epochMs === null || !Number.isFinite(epochMs)) return "—";
  const intlLocale = locale === "en" ? "en-US" : "ko-KR";
  try {
    return new Intl.DateTimeFormat(intlLocale, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      ...(timeZone ? { timeZone } : {}),
    }).format(epochMs);
  } catch {
    return new Intl.DateTimeFormat(intlLocale, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(epochMs);
  }
}

function toDatetimeLocalValue(epochMs: number): string {
  const d = new Date(epochMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

interface WorldRoutineSelectProps {
  readonly value: string;
  readonly options: readonly SelectOption[];
  readonly ariaLabel: string;
  readonly testId: string;
  readonly disabled?: boolean | undefined;
  readonly className?: string | undefined;
  readonly onChange: (value: string) => void;
}

function WorldRoutineSelect({
  value,
  options,
  ariaLabel,
  testId,
  disabled = false,
  className = "",
  onChange,
}: WorldRoutineSelectProps) {
  const select = useSelect({
    value,
    options,
    compact: true,
    disabled,
    onChange,
  });
  const currentLabel = options.find((opt) => opt.value === value)?.label ?? "";
  return (
    <div {...select.rootProps} className={`${select.rootProps.className} fc-select--compact the-world-rh-select-wrap ${className}`.trim()}>
      <button
        {...select.triggerProps}
        type="button"
        className="the-world-rh-select-btn"
        aria-label={ariaLabel}
        data-testid={testId}
        disabled={disabled}
      >
        <span className="the-world-rh-select-text">{currentLabel}</span>
        <ChevronGlyph direction="down" className="the-world-rh-select-chevron" />
      </button>
      <PopupPortal open={select.isOpen} mode="modal">
        <ul
          {...select.listboxProps}
          className={`${select.listboxProps.className} the-world-rh-select-popup`}
          aria-label={ariaLabel}
        >
          {options.map((option, index) => (
            <li
              key={option.value}
              {...select.getOptionProps(index)}
              className="fc-select__option"
              data-testid={`${testId}-opt-${option.value}`}
            >
              <span>{option.label}</span>
              <MenuCheckGlyph className="fc-select__check" size={14} />
            </li>
          ))}
        </ul>
      </PopupPortal>
    </div>
  );
}

export interface WorldRoutineHubContentProps {
  readonly snapshot: WorldSnapshot;
  readonly deps: TheWorldClientDeps;
  readonly locale: ConsoleLocale | undefined;
  readonly initialCommodoreId?: string | null | undefined;
  readonly onVisitVillage?: ((village: WorldVillageSpec) => void) | undefined;
  readonly onOpenDialogue?: ((actorId: string) => void) | undefined;
}

/**
 * 18사령관 함대 루틴 통합 관제 보드 본문.
 *
 * 상황실·퀘스트 게시판 상단 탭과 3D 마을 풍차 모달이 이 단일 컴포넌트를 공유한다.
 * - 일시정지·재개·삭제: 기존 Console HTTP API(`routine-toggle`·`routine-remove`) 즉시 반영
 * - 생성·수정·즉시 실행: 구조화 지시문을 `sendMessageToCommodore`로 전송(더 월드 밖 수정 없음)
 */
export const WorldRoutineHubContent = memo(function WorldRoutineHubContent({
  snapshot,
  deps,
  locale,
  initialCommodoreId = null,
  onVisitVillage,
  onOpenDialogue,
}: WorldRoutineHubContentProps) {
  const t = getWorldT(locale);
  const weatherMode = useWorldWeatherMode();
  const online = (deps.useCommodoreOnline ?? useAlwaysOnline)();
  const routines = snapshot.routines ?? [];
  const [bucket, setBucket] = useState<RoutineTimelineBucket>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [selectedCommodoreId, setSelectedCommodoreId] = useState<string>(initialCommodoreId ?? "all");
  const [selectedDistrictId, setSelectedDistrictId] = useState<string>("all");
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // 1-click Create / Edit form state
  const [formOpen, setFormOpen] = useState(false);
  const [editingRoutine, setEditingRoutine] = useState<WorldRoutineItem | null>(null);
  const [formCommodoreId, setFormCommodoreId] = useState<string>(
    initialCommodoreId ?? snapshot.villages[0]?.commodoreId ?? "",
  );
  const [formDistrictId, setFormDistrictId] = useState<string>("");
  const [formName, setFormName] = useState("");
  const [formTask, setFormTask] = useState("");
  const [formPreset, setFormPreset] = useState<WorldRoutinePresetId>("weekdays_0900");
  const [customKind, setCustomKind] = useState<"daily" | "every" | "once">("daily");
  const [customTime, setCustomTime] = useState("09:00");
  const [customDays, setCustomDays] = useState<readonly number[]>([1, 2, 3, 4, 5]);
  const [customMinutes, setCustomMinutes] = useState(60);
  const [customOnceLocal, setCustomOnceLocal] = useState(() => toDatetimeLocalValue(Date.now() + 60 * 60_000));

  const [submitting, setSubmitting] = useState(false);
  const [busyRoutineId, setBusyRoutineId] = useState<string | null>(null);
  const [armedDeleteId, setArmedDeleteId] = useState<string | null>(null);
  const [openMenuRoutineId, setOpenMenuRoutineId] = useState<string | null>(null);
  const [subtleNoteByKey, setSubtleNoteByKey] = useState<Readonly<Record<string, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
  const formNameRef = useRef<HTMLInputElement | null>(null);
  const openMenuRef = useRef<HTMLDivElement | null>(null);

  usePopupDismiss({
    open: openMenuRoutineId !== null,
    surfaceRef: openMenuRef,
    dismissOnOutsidePointer: true,
    dismissOnEscape: true,
    outsidePolicy: "topmost",
    onDismiss: () => {
      setOpenMenuRoutineId(null);
      setArmedDeleteId(null);
    },
  });

  // 인라인 루틴 생성·수정 폼이 열려 있는 동안 Escape는 상위 모달(퀘스트 게시판·상황실·풍차)을 닫지 않고
  // 이 인라인 폼만 먼저 닫는다(폼 내부 Select 팝업은 자식 층이라 Select가 먼저 소비한다).
  usePopupDismiss({
    open: searchFocused && searchQuery.length > 0 && !formOpen,
    surfaceRef: searchInputRef,
    dismissOnOutsidePointer: false,
    dismissOnEscape: true,
    outsidePolicy: "topmost",
    onDismiss: (reason) => {
      if (reason === "escape") {
        setSearchQuery("");
      }
    },
  });

  usePopupDismiss({
    open: formOpen,
    surfaceRef: formRef,
    dismissOnOutsidePointer: false,
    dismissOnEscape: true,
    outsidePolicy: "topmost",
    onDismiss: (reason) => {
      if (reason === "escape") {
        setFormOpen(false);
        setEditingRoutine(null);
        setFormError(null);
      }
    },
  });

  useEffect(() => {
    if (initialCommodoreId) {
      setSelectedCommodoreId(initialCommodoreId);
      setFormCommodoreId(initialCommodoreId);
    }
  }, [initialCommodoreId]);

  useEffect(() => {
    if (!formCommodoreId && snapshot.villages[0]?.commodoreId) {
      setFormCommodoreId(snapshot.villages[0].commodoreId);
    }
  }, [formCommodoreId, snapshot.villages]);

  // 루틴이 있는 사령관 기록을 온디맨드 수화(LRU 8 상한 보호를 위해 최대 6명)해 실행 중·최근 결과를 정확히 투영한다.
  const routineCommodoreIdsKey = useMemo(() => {
    const ids: string[] = [];
    for (const v of snapshot.villages) {
      if ((v.routineTotalCount ?? v.routineCount) > 0) ids.push(v.commodoreId);
    }
    return ids.slice(0, 6).join(",");
  }, [snapshot.villages]);

  useEffect(() => {
    if (!routineCommodoreIdsKey) return;
    for (const cid of routineCommodoreIdsKey.split(",")) {
      if (cid) deps.ensureCommodoreTranscript(cid);
    }
  }, [deps, routineCommodoreIdsKey]);

  const subtleNoteTimersRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    const timers = subtleNoteTimersRef.current;
    const visibleBucketTabs = bucketTabs.filter(
    (item) => item.id === "all" || item.count > 0 || bucket === item.id,
  );

  return () => {
      for (const id of timers.values()) {
        window.clearTimeout(id);
      }
      timers.clear();
    };
  }, []);

  const flashSubtleNote = useCallback((key: string, text: string) => {
    setSubtleNoteByKey((prev) => ({ ...prev, [key]: text }));
    const timers = subtleNoteTimersRef.current;
    const prevTimer = timers.get(key);
    if (prevTimer !== undefined) {
      window.clearTimeout(prevTimer);
    }
    const timerId = window.setTimeout(() => {
      timers.delete(key);
      setSubtleNoteByKey((prev) => {
        if (prev[key] !== text) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }, 3_500);
    timers.set(key, timerId);
  }, []);

  const villageByCommodoreId = useMemo(() => {
    const map = new Map<string, WorldVillageSpec>();
    for (const v of snapshot.villages) map.set(v.commodoreId, v);
    return map;
  }, [snapshot.villages]);

  const actorByCommodoreId = useMemo(() => {
    const map = new Map<string, WorldActorSpec>();
    for (const a of snapshot.actors) {
      if (a.role === "commodore" && a.commodoreId) map.set(a.commodoreId, a);
    }
    return map;
  }, [snapshot.actors]);

  const districtOptions = useMemo(() => {
    const byTheaterId = new Map<string, { readonly theaterId: string; readonly label: string }>();
    for (const v of snapshot.villages) {
      if (selectedCommodoreId !== "all" && v.commodoreId !== selectedCommodoreId) continue;
      for (const d of v.districts) {
        if (!byTheaterId.has(d.theaterId)) {
          byTheaterId.set(d.theaterId, { theaterId: d.theaterId, label: d.label });
        }
      }
    }
    return [...byTheaterId.values()].sort((a, b) => a.label.localeCompare(b.label));
  }, [snapshot.villages, selectedCommodoreId]);

  const formDistrictOptions = useMemo(() => {
    const village = villageByCommodoreId.get(formCommodoreId);
    return village?.districts ?? [];
  }, [villageByCommodoreId, formCommodoreId]);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const scopedRoutines = useMemo(() => {
    return routines.filter((item) => {
      if (selectedCommodoreId !== "all" && item.commodoreId !== selectedCommodoreId) return false;
      const village = villageByCommodoreId.get(item.commodoreId);
      if (selectedDistrictId !== "all") {
        const ownsDistrict = village?.districts.some((d) => d.theaterId === selectedDistrictId) ?? false;
        if (!ownsDistrict) return false;
      }
      if (normalizedQuery.length > 0) {
        const scheduleLabel = formatRoutineScheduleSummary(item.schedule, locale, item.timeZone).toLowerCase();
        const matchesDistrict = village?.districts.some((d) => d.label.toLowerCase().includes(normalizedQuery)) ?? false;
        const matches =
          item.name.toLowerCase().includes(normalizedQuery)
          || item.task.toLowerCase().includes(normalizedQuery)
          || item.commodoreName.toLowerCase().includes(normalizedQuery)
          || scheduleLabel.includes(normalizedQuery)
          || matchesDistrict;
        if (!matches) return false;
      }
      return true;
    });
  }, [routines, selectedCommodoreId, selectedDistrictId, villageByCommodoreId, normalizedQuery, locale]);

  const counts = useMemo(() => {
    let active = 0;
    let next24h = 0;
    let running = 0;
    let attention = 0;
    let recent = 0;
    let paused = 0;
    for (const r of scopedRoutines) {
      if (r.enabled) active += 1;
      else paused += 1;
      if (r.isRunning) running += 1;
      if (r.needsAttention) attention += 1;
      if (r.isScheduledWithin24h) next24h += 1;
      if (r.lastRunAt !== null || r.needsAttention) recent += 1;
    }
    return {
      total: scopedRoutines.length,
      active,
      next24h,
      running,
      attention,
      recent,
      paused,
    };
  }, [scopedRoutines]);

  const timelineSections = useMemo(() => {
    const sortByNext = (a: WorldRoutineItem, b: WorldRoutineItem) =>
      (a.nextRunAt ?? Number.MAX_SAFE_INTEGER) - (b.nextRunAt ?? Number.MAX_SAFE_INTEGER);
    const sortByRecent = (a: WorldRoutineItem, b: WorldRoutineItem) =>
      (b.lastRunAt ?? b.updatedAt) - (a.lastRunAt ?? a.updatedAt);

    if (bucket === "running") {
      const items = scopedRoutines.filter((r) => r.isRunning);
      return items.length ? [{ id: "running", label: t("theWorld.routines.sectionRunning"), tone: "amber" as const, items }] : [];
    }
    if (bucket === "attention") {
      const items = scopedRoutines.filter((r) => r.needsAttention).sort(sortByRecent);
      return items.length ? [{ id: "attention", label: t("theWorld.routines.sectionAttention"), tone: "warn" as const, items }] : [];
    }
    if (bucket === "next24h") {
      const items = scopedRoutines.filter((r) => r.isScheduledWithin24h).sort(sortByNext);
      return items.length ? [{ id: "next24h", label: t("theWorld.routines.sectionNext24h"), tone: "cerulean" as const, items }] : [];
    }
    if (bucket === "recent") {
      const items = scopedRoutines.filter((r) => r.lastRunAt !== null || r.needsAttention).sort(sortByRecent);
      return items.length ? [{ id: "recent", label: t("theWorld.routines.sectionRecent"), tone: "moss" as const, items }] : [];
    }
    if (bucket === "paused") {
      const items = scopedRoutines.filter((r) => !r.enabled).sort(sortByRecent);
      return items.length ? [{ id: "paused", label: t("theWorld.routines.sectionPaused"), tone: "brass" as const, items }] : [];
    }

    // "all": 중복 노출 없이 최우선 상태 섹션별로 정돈
    const runningItems: WorldRoutineItem[] = [];
    const attentionItems: WorldRoutineItem[] = [];
    const next24hItems: WorldRoutineItem[] = [];
    const upcomingItems: WorldRoutineItem[] = [];
    const pausedItems: WorldRoutineItem[] = [];

    for (const r of scopedRoutines) {
      if (r.isRunning) runningItems.push(r);
      else if (r.needsAttention) attentionItems.push(r);
      else if (!r.enabled) pausedItems.push(r);
      else if (r.isScheduledWithin24h) next24hItems.push(r);
      else upcomingItems.push(r);
    }

    next24hItems.sort(sortByNext);
    upcomingItems.sort(sortByNext);
    attentionItems.sort(sortByRecent);
    pausedItems.sort(sortByRecent);

    const out: {
      readonly id: string;
      readonly label: string;
      readonly tone: "amber" | "warn" | "cerulean" | "moss" | "brass";
      readonly items: readonly WorldRoutineItem[];
    }[] = [];
    if (runningItems.length) out.push({ id: "running", label: t("theWorld.routines.sectionRunning"), tone: "amber", items: runningItems });
    if (attentionItems.length) out.push({ id: "attention", label: t("theWorld.routines.sectionAttention"), tone: "warn", items: attentionItems });
    if (next24hItems.length) out.push({ id: "next24h", label: t("theWorld.routines.sectionNext24h"), tone: "cerulean", items: next24hItems });
    if (upcomingItems.length) out.push({ id: "scheduled", label: t("theWorld.routines.sectionScheduled"), tone: "moss", items: upcomingItems });
    if (pausedItems.length) out.push({ id: "paused", label: t("theWorld.routines.sectionPaused"), tone: "brass", items: pausedItems });
    return out;
  }, [bucket, scopedRoutines, t]);

  const openCreateForm = useCallback(() => {
    setEditingRoutine(null);
    setFormError(null);
    setFormCommodoreId(
      selectedCommodoreId !== "all"
        ? selectedCommodoreId
        : (snapshot.villages[0]?.commodoreId ?? ""),
    );
    setFormDistrictId(selectedDistrictId !== "all" ? selectedDistrictId : "");
    setFormName("");
    setFormTask("");
    setFormPreset("weekdays_0900");
    setFormOpen(true);
    window.requestAnimationFrame(() => formNameRef.current?.focus());
  }, [selectedCommodoreId, selectedDistrictId, snapshot.villages]);

  const openEditForm = useCallback((item: WorldRoutineItem) => {
    setEditingRoutine(item);
    setFormError(null);
    setFormCommodoreId(item.commodoreId);
    setFormDistrictId("");
    setFormName(item.name);
    setFormTask(item.task);
    setFormPreset("custom");
    if (item.schedule.kind === "daily") {
      setCustomKind("daily");
      setCustomTime(item.schedule.time);
      setCustomDays([...item.schedule.days]);
    } else if (item.schedule.kind === "every") {
      setCustomKind("every");
      setCustomMinutes(item.schedule.minutes);
    } else {
      setCustomKind("once");
      setCustomOnceLocal(toDatetimeLocalValue(item.schedule.at));
    }
    setFormOpen(true);
    window.requestAnimationFrame(() => formNameRef.current?.focus());
  }, []);

  const resolveFormSchedule = useCallback((): WorldRoutineSchedule => {
    if (formPreset !== "custom") {
      return buildPresetSchedule(formPreset);
    }
    if (customKind === "every") {
      const clamped = Math.max(30, Math.min(1440, Math.round(Number(customMinutes) || 60)));
      return { kind: "every", minutes: clamped };
    }
    if (customKind === "once") {
      const parsed = Date.parse(customOnceLocal);
      return { kind: "once", at: Number.isFinite(parsed) ? parsed : Date.now() + 60 * 60_000 };
    }
    const validDays = customDays.length > 0 ? [...customDays].sort((a, b) => a - b) : [1, 2, 3, 4, 5];
    const time = /^\d{2}:\d{2}$/.test(customTime) ? customTime : "09:00";
    return { kind: "daily", time, days: validDays };
  }, [formPreset, customKind, customMinutes, customOnceLocal, customDays, customTime]);

  const handleSubmitForm = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting || !online) return;
    const trimmedName = formName.trim();
    const trimmedTask = formTask.trim();
    if (!trimmedName || !trimmedTask || !formCommodoreId) {
      setFormError(t("theWorld.routines.errorRequired"));
      return;
    }

    const schedule = resolveFormSchedule();
    const targetVillage = villageByCommodoreId.get(formCommodoreId);
    const targetName = targetVillage?.label ?? formCommodoreId;
    const selectedDist = targetVillage?.districts.find((d) => d.theaterId === formDistrictId) ?? null;
    const timeZone = routines.find((r) => r.commodoreId === formCommodoreId)?.timeZone;

    const message = editingRoutine
      ? buildEditRoutineMessage(
          {
            routineId: editingRoutine.id,
            currentName: editingRoutine.name,
            name: trimmedName,
            task: trimmedTask,
            schedule,
          },
          locale,
          timeZone,
        )
      : buildCreateRoutineMessage(
          {
            commodoreId: formCommodoreId,
            commodoreName: targetName,
            districtLabel: selectedDist?.label ?? null,
            theaterId: selectedDist?.theaterId ?? null,
            name: trimmedName,
            task: trimmedTask,
            schedule,
          },
          locale,
          timeZone,
        );

    setSubmitting(true);
    setFormError(null);
    setActionError(null);
    try {
      const res = await deps.sendMessageToCommodore(formCommodoreId, message);
      if (!res.ok) {
        setFormError(t("theWorld.routines.errorAction", { code: res.error ?? "failed" }));
        return;
      }
      playDistrictSelect();
      const noteKey = editingRoutine ? `routine:${editingRoutine.id}` : "form";
      const noteText = editingRoutine
        ? t("theWorld.routines.sentEditNote", { name: targetName })
        : t("theWorld.routines.sentCreateNote", { name: targetName });
      flashSubtleNote(noteKey, noteText);
      setFormOpen(false);
      setEditingRoutine(null);
      setFormName("");
      setFormTask("");
    } catch (err) {
      setFormError(t("theWorld.routines.errorAction", { code: err instanceof Error ? err.message : "failed" }));
    } finally {
      setSubmitting(false);
    }
  };

  const anyBusy = busyRoutineId !== null;

  const handleToggleRoutine = useCallback(async (item: WorldRoutineItem) => {
    if (!deps.toggleCommodoreRoutine || anyBusy || !online) return;
    setBusyRoutineId(item.id);
    setActionError(null);
    setArmedDeleteId(null);
    try {
      await deps.toggleCommodoreRoutine(item.commodoreId, item.id, !item.enabled);
      playDistrictSelect();
    } catch (err) {
      setActionError(t("theWorld.routines.errorAction", { code: err instanceof Error ? err.message : "failed" }));
    } finally {
      setBusyRoutineId(null);
    }
  }, [anyBusy, deps, online, t]);

  const handleRemoveRoutine = useCallback(async (item: WorldRoutineItem) => {
    if (!deps.removeCommodoreRoutine || anyBusy || !online) return;
    if (armedDeleteId !== item.id) {
      setArmedDeleteId(item.id);
      return;
    }
    setBusyRoutineId(item.id);
    setActionError(null);
    try {
      await deps.removeCommodoreRoutine(item.commodoreId, item.id);
      playDistrictSelect();
      setArmedDeleteId(null);
    } catch (err) {
      setActionError(t("theWorld.routines.errorAction", { code: err instanceof Error ? err.message : "failed" }));
    } finally {
      setBusyRoutineId(null);
    }
  }, [anyBusy, deps, armedDeleteId, online, t]);

  const handleRunNow = useCallback(async (item: WorldRoutineItem) => {
    if (anyBusy || !online || !item.enabled) return;
    setBusyRoutineId(item.id);
    setActionError(null);
    setArmedDeleteId(null);
    try {
      const msg = buildRunRoutineNowMessage({ routineId: item.id, name: item.name, task: item.task }, locale);
      const res = await deps.sendMessageToCommodore(item.commodoreId, msg);
      if (!res.ok) {
        setActionError(t("theWorld.routines.errorAction", { code: res.error ?? "failed" }));
        return;
      }
      playDistrictSelect();
      flashSubtleNote(`routine:${item.id}`, t("theWorld.routines.sentRunNowNote"));
    } catch (err) {
      setActionError(t("theWorld.routines.errorAction", { code: err instanceof Error ? err.message : "failed" }));
    } finally {
      setBusyRoutineId(null);
    }
  }, [anyBusy, deps, flashSubtleNote, locale, online, t]);

  const toggleCustomDay = (day: number) => {
    setCustomDays((prev) => {
      if (prev.includes(day)) {
        return prev.length > 1 ? prev.filter((d) => d !== day) : prev;
      }
      return [...prev, day].sort((a, b) => a - b);
    });
  };

  const dayLabel = (day: number) =>
    new Intl.DateTimeFormat(locale === "en" ? "en-US" : "ko-KR", { weekday: "short" }).format(
      new Date(2024, 0, 7 + day),
    );

  const bucketTabs: readonly {
    readonly id: RoutineTimelineBucket;
    readonly label: string;
    readonly count: number;
    readonly pulse?: boolean;
  }[] = [
    { id: "all", label: t("theWorld.routines.bucketAll"), count: counts.total },
    { id: "next24h", label: t("theWorld.routines.bucketNext24h"), count: counts.next24h },
    { id: "running", label: t("theWorld.routines.bucketRunning"), count: counts.running, pulse: counts.running > 0 },
    { id: "attention", label: t("theWorld.routines.bucketAttention"), count: counts.attention, pulse: counts.attention > 0 },
    { id: "recent", label: t("theWorld.routines.bucketRecent"), count: counts.recent },
    { id: "paused", label: t("theWorld.routines.bucketPaused"), count: counts.paused },
  ];

  const visibleBucketTabs = bucketTabs.filter(
    (item) => item.id === "all" || item.count > 0 || bucket === item.id,
  );

  return (
    <div className="the-world-rh-root" data-testid="world-routine-hub">
      {/* 검색 + 필터 바 + 새 루틴 버튼 (4종 KPI 숫자는 하단 버킷 칩으로 통합 유지) */}
      <div className="the-world-rh-toolbar">
        <div className="the-world-rh-controls">
          <div className="the-world-rh-search-wrap">
            <WorldIcon name="inspect" size={13} tone="cerulean" />
            <input
              ref={searchInputRef}
              type="text"
              role="searchbox"
              className="the-world-rh-search-input"
              data-testid="world-routine-search"
              value={searchQuery}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setSearchFocused(false)}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  if (searchQuery.length > 0) {
                    e.preventDefault();
                    e.stopPropagation();
                    setSearchQuery("");
                  }
                  return;
                }
                e.stopPropagation();
              }}
              placeholder={t("theWorld.routines.searchPlaceholder")}
              aria-label={t("theWorld.routines.searchAria")}
            />
            {searchQuery.length > 0 ? (
              <button
                type="button"
                className="the-world-rh-search-clear"
                data-testid="world-routine-search-clear"
                aria-label={t("theWorld.routines.searchClearAria")}
                onClick={() => {
                  setSearchQuery("");
                  searchInputRef.current?.focus();
                }}
              >
                <WorldIcon name="close" size={11} />
              </button>
            ) : null}
          </div>

          <WorldRoutineSelect
            value={selectedCommodoreId}
            ariaLabel={t("theWorld.routines.filterCommodoreAria")}
            testId="world-routine-filter-commodore"
            options={[
              {
                value: "all",
                label: t("theWorld.routines.filterCommodoreAll", { count: snapshot.villages.length }),
              },
              ...snapshot.villages.map((v) => {
                const total = v.routineTotalCount ?? v.routineCount;
                return {
                  value: v.commodoreId,
                  label: total > 0 ? `${v.label} (${total})` : v.label,
                };
              }),
            ]}
            onChange={(val) => {
              setSelectedCommodoreId(val);
              setSelectedDistrictId("all");
            }}
          />

          {districtOptions.length > 0 ? (
            <WorldRoutineSelect
              value={selectedDistrictId}
              ariaLabel={t("theWorld.routines.filterDistrictAria")}
              testId="world-routine-filter-district"
              options={[
                { value: "all", label: t("theWorld.routines.filterDistrictAll") },
                ...districtOptions.map((d) => ({ value: d.theaterId, label: d.label })),
              ]}
              onChange={(val) => setSelectedDistrictId(val)}
            />
          ) : null}

          <button
            type="button"
            className={`the-world-btn${formOpen && !editingRoutine ? " is-active" : ""}`}
            data-testid="world-routine-new-btn"
            onClick={() => {
              playDistrictHover();
              if (formOpen && !editingRoutine) {
                setFormOpen(false);
              } else {
                openCreateForm();
              }
            }}
          >
            <WorldIcon name="windmill" size={13} tone="amber" />
            <span>
              {formOpen && !editingRoutine
                ? t("theWorld.routines.newCancel")
                : t("theWorld.routines.newBtn")}
            </span>
          </button>
        </div>

        <div
          className="the-world-rh-buckets"
          role="tablist"
          aria-label={t("theWorld.routines.filterTimelineAria")}
        >
          {visibleBucketTabs.map((item) => {
            const active = bucket === item.id;
            const visibleBucketTabs = bucketTabs.filter(
    (item) => item.id === "all" || item.count > 0 || bucket === item.id,
  );

  return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`world-routine-bucket-${item.id}`}
                className={`the-world-rh-bucket-btn${active ? " is-active" : ""}${item.pulse ? " is-pulse" : ""}`}
                onClick={() => {
                  playDistrictHover();
                  setBucket(item.id);
                }}
              >
                <span>{item.label}</span>
                <span className="the-world-rh-bucket-count">{item.count}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 사령관 단독 필터 중이면 전체 전환 링크 제공 */}
      {selectedCommodoreId !== "all" ? (
        <div className="the-world-rh-scope-bar">
          <span>
            {villageByCommodoreId.get(selectedCommodoreId)?.label ?? selectedCommodoreId}
          </span>
          <button
            type="button"
            className="the-world-rh-link-btn"
            data-testid="world-routine-reset-scope"
            onClick={() => {
              setSelectedCommodoreId("all");
              setSelectedDistrictId("all");
            }}
          >
            {t("theWorld.routines.showAllCommodores")}
          </button>
        </div>
      ) : null}

      {subtleNoteByKey.form ? (
        <div className="the-world-rh-subtle-note" role="status">
          {subtleNoteByKey.form}
        </div>
      ) : null}

      {actionError ? (
        <div className="the-world-dialogue-feedback is-error" role="alert">
          {actionError}
        </div>
      ) : null}

      {/* 1클릭 루틴 생성 · 수정 폼 */}
      {formOpen ? (
        <form
          ref={formRef}
          className="the-world-rh-form"
          data-testid="world-routine-form"
          onSubmit={(e) => void handleSubmitForm(e)}
        >
          <div className="the-world-rh-form-head">
            <strong className="the-world-rh-form-title">
              <WorldIcon name="routine" size={13} tone="amber" />
              <span>
                {editingRoutine
                  ? t("theWorld.routines.formEditTitle", { name: editingRoutine.name })
                  : t("theWorld.routines.formCreateTitle")}
              </span>
            </strong>
            <button
              type="button"
              className="the-world-rh-link-btn"
              onClick={() => {
                setFormOpen(false);
                setEditingRoutine(null);
                setFormError(null);
              }}
            >
              {t("theWorld.routines.newCancel")}
            </button>
          </div>

          <div className="the-world-rh-form-grid">
            <div className="the-world-rh-field">
              <span>{t("theWorld.routines.fieldCommodore")}</span>
              <WorldRoutineSelect
                className="is-full"
                value={formCommodoreId}
                ariaLabel={t("theWorld.routines.fieldCommodore")}
                testId="world-routine-form-commodore"
                disabled={Boolean(editingRoutine)}
                options={snapshot.villages.map((v) => ({
                  value: v.commodoreId,
                  label: v.label,
                }))}
                onChange={(val) => {
                  setFormCommodoreId(val);
                  setFormDistrictId("");
                }}
              />
            </div>

            {!editingRoutine ? (
              <div className="the-world-rh-field">
                <span>{t("theWorld.routines.fieldDistrict")}</span>
                <WorldRoutineSelect
                  className="is-full"
                  value={formDistrictId}
                  ariaLabel={t("theWorld.routines.fieldDistrict")}
                  testId="world-routine-form-district"
                  options={[
                    { value: "", label: t("theWorld.routines.fieldDistrictNone") },
                    ...formDistrictOptions.map((d) => ({
                      value: d.theaterId,
                      label: d.label,
                    })),
                  ]}
                  onChange={(val) => setFormDistrictId(val)}
                />
              </div>
            ) : null}

            <label className="the-world-rh-field is-wide">
              <span>{t("theWorld.routines.fieldName")}</span>
              <input
                ref={formNameRef}
                type="text"
                maxLength={60}
                className="the-world-rh-input"
                data-testid="world-routine-form-name"
                placeholder={t("theWorld.routines.fieldNamePlaceholder")}
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
              />
            </label>
          </div>

          <div className="the-world-rh-field">
            <span>{t("theWorld.routines.fieldPreset")}</span>
            <div className="the-world-rh-presets" role="group">
              {PRESET_OPTIONS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  data-testid={`world-routine-preset-${preset.id}`}
                  className={`the-world-rh-preset-btn${formPreset === preset.id ? " is-active" : ""}`}
                  onClick={() => setFormPreset(preset.id)}
                >
                  {t(preset.labelKey)}
                </button>
              ))}
            </div>
          </div>

          {formPreset === "custom" ? (
            <div className="the-world-rh-custom-schedule">
              <div className="the-world-rh-presets" role="group">
                <button
                  type="button"
                  className={`the-world-rh-preset-btn${customKind === "daily" ? " is-active" : ""}`}
                  onClick={() => setCustomKind("daily")}
                >
                  {t("theWorld.routines.customKindDaily")}
                </button>
                <button
                  type="button"
                  className={`the-world-rh-preset-btn${customKind === "every" ? " is-active" : ""}`}
                  onClick={() => setCustomKind("every")}
                >
                  {t("theWorld.routines.customKindEvery")}
                </button>
                <button
                  type="button"
                  className={`the-world-rh-preset-btn${customKind === "once" ? " is-active" : ""}`}
                  onClick={() => setCustomKind("once")}
                >
                  {t("theWorld.routines.customKindOnce")}
                </button>
              </div>

              {customKind === "daily" ? (
                <div className="the-world-rh-custom-row">
                  <input
                    type="time"
                    className="the-world-rh-input is-compact"
                    value={customTime}
                    onChange={(e) => setCustomTime(e.target.value)}
                  />
                  <div className="the-world-rh-days">
                    {WEEKDAY_INDICES.map((day) => {
                      const on = customDays.includes(day);
                      const visibleBucketTabs = bucketTabs.filter(
    (item) => item.id === "all" || item.count > 0 || bucket === item.id,
  );

  return (
                        <button
                          key={day}
                          type="button"
                          className={`the-world-rh-day-btn${on ? " is-active" : ""}`}
                          aria-pressed={on}
                          onClick={() => toggleCustomDay(day)}
                        >
                          {dayLabel(day)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : customKind === "every" ? (
                <label className="the-world-rh-custom-row">
                  <span>{t("theWorld.routines.customMinutesLabel")}</span>
                  <input
                    type="number"
                    min={30}
                    max={1440}
                    step={15}
                    className="the-world-rh-input is-compact"
                    value={customMinutes}
                    onChange={(e) => setCustomMinutes(Number(e.target.value))}
                  />
                </label>
              ) : (
                <div className="the-world-rh-custom-row">
                  <input
                    type="datetime-local"
                    className="the-world-rh-input"
                    value={customOnceLocal}
                    onChange={(e) => setCustomOnceLocal(e.target.value)}
                  />
                </div>
              )}
            </div>
          ) : null}

          <label className="the-world-rh-field">
            <span>{t("theWorld.routines.fieldTask")}</span>
            <textarea
              rows={2}
              maxLength={1000}
              className="the-world-rh-textarea"
              data-testid="world-routine-form-task"
              placeholder={t("theWorld.routines.fieldTaskPlaceholder")}
              value={formTask}
              onChange={(e) => setFormTask(e.target.value)}
            />
          </label>

          {formError ? (
            <div className="the-world-dialogue-feedback is-error" role="alert">
              {formError}
            </div>
          ) : null}

          <div className="the-world-rh-form-actions">
            <button
              type="submit"
              className="the-world-btn is-active"
              data-testid="world-routine-form-submit"
              disabled={submitting || !online}
            >
              <WorldIcon name="routine" size={13} tone="inherit" />
              <span>
                {submitting
                  ? t("theWorld.routines.sending")
                  : editingRoutine
                    ? t("theWorld.routines.submitEdit")
                    : t("theWorld.routines.submitCreate")}
              </span>
            </button>
          </div>
        </form>
      ) : null}

      {/* 타임라인 섹션 목록 */}
      {timelineSections.length === 0 ? (
        <div className="the-world-qb-empty" data-testid="world-routine-empty">
          <WorldIcon name="windmill" size={24} tone="amber" />
          <span>
            {routines.length === 0
              ? t("theWorld.routines.emptyAll")
              : t("theWorld.routines.emptyFiltered")}
          </span>
          <button
            type="button"
            className="the-world-btn is-active"
            onClick={openCreateForm}
          >
            <WorldIcon name="routine" size={13} tone="inherit" />
            <span>{t("theWorld.routines.newBtn")}</span>
          </button>
        </div>
      ) : (
        <div className="the-world-rh-timeline" data-testid="world-routine-timeline">
          {timelineSections.map((section) => (
            <section key={section.id} className="the-world-qb-section">
              <h3 className="the-world-qb-section-title">
                <WorldIcon
                  name={section.id === "running" ? "windmill" : section.id === "attention" ? "warning" : "clock"}
                  size={13}
                  tone={section.tone}
                />
                <span>{section.label}</span>
                <span className="the-world-rh-sec-count">{section.items.length}</span>
              </h3>

              <div className="the-world-rh-list">
                {section.items.map((item) => {
                  const actor = actorByCommodoreId.get(item.commodoreId);
                  const village = villageByCommodoreId.get(item.commodoreId);
                  const isBusy = busyRoutineId === item.id;
                  const isArmedDelete = armedDeleteId === item.id;
                  const isMenuOpen = openMenuRoutineId === item.id;
                  const cardNote = subtleNoteByKey[`routine:${item.id}`];
                  const nextRunClock = item.enabled && item.nextRunAt !== null
                    ? formatClockTime(item.nextRunAt, locale, item.timeZone)
                    : null;
                  const fullScheduleSummary = formatRoutineScheduleSummary(item.schedule, locale, item.timeZone);
                  const schedulePillLabel = (() => {
                    if (item.schedule.kind === "once" && nextRunClock && fullScheduleSummary.includes(nextRunClock)) {
                      return locale === "en" ? "Once" : "1회";
                    }
                    if (item.schedule.kind === "daily" && nextRunClock) {
                      const days = [...item.schedule.days].sort((a, b) => a - b);
                      if (days.length === 7) return locale === "en" ? "Daily" : "매일";
                      if (days.join(",") === "1,2,3,4,5") return locale === "en" ? "Weekdays" : "평일";
                      return days.map((d) => dayLabel(d)).join("·");
                    }
                    return fullScheduleSummary;
                  })();

                  const stateBadge = item.isRunning
                    ? { label: t("theWorld.routines.stateRunning"), cls: "is-running" }
                    : item.needsAttention
                      ? { label: t("theWorld.routines.stateAttention"), cls: "is-attention" }
                      : !item.enabled
                        ? { label: t("theWorld.routines.statePaused"), cls: "is-paused" }
                        : null;

                  const outcomeText = item.lastOutcome === "error"
                    ? `${t("theWorld.routines.outcomeError")}${item.lastError ? ` · ${item.lastError}` : ""}`
                    : item.lastOutcome === "cancelled"
                      ? t("theWorld.routines.outcomeCancelled")
                      : item.lastOutcome === "ok"
                        ? t("theWorld.routines.outcomeOk")
                        : null;

                  const visibleBucketTabs = bucketTabs.filter(
    (item) => item.id === "all" || item.count > 0 || bucket === item.id,
  );

  return (
                    <article
                      key={`${item.commodoreId}:${item.id}`}
                      className={`the-world-rh-card${item.isRunning ? " is-running" : ""}${item.needsAttention ? " is-attention" : ""}${!item.enabled ? " is-paused" : ""}${isMenuOpen ? " is-menu-open" : ""}`}
                      data-testid={`world-routine-card-${item.id}`}
                      data-routine-state={item.runtimeState}
                    >
                      <div className="the-world-rh-card-head">
                        <div className="the-world-rh-card-id">
                          <button
                            type="button"
                            className="the-world-rh-cmdr-chip"
                            onClick={() => {
                              if (selectedCommodoreId === item.commodoreId && onOpenDialogue) {
                                onOpenDialogue(item.commodoreActorId);
                              } else {
                                setSelectedCommodoreId(item.commodoreId);
                              }
                            }}
                          >
                            {actor ? (
                              <MongleAvatar
                                base={actor.baseId}
                                tone={actor.tone}
                                role={actor.role}
                                state={actor.state}
                                activity={actor.activity}
                                hat={resolveWorldActorEffectiveHat(actor, weatherMode)}
                                size={18}
                                label={actor.name}
                                decorative
                              />
                            ) : null}
                            <span>{item.commodoreName}</span>
                          </button>
                          <strong className="the-world-rh-name">{item.name}</strong>
                        </div>

                        <div className="the-world-rh-card-badges">
                          <span className="the-world-rh-schedule-pill">
                            {schedulePillLabel}
                          </span>
                          {stateBadge ? (
                            <span className={`the-world-rh-state-pill ${stateBadge.cls}`}>
                              {stateBadge.label}
                            </span>
                          ) : null}
                        </div>
                      </div>

                      <p className="the-world-rh-task" title={item.task}>
                        {item.task}
                      </p>

                      <div className="the-world-rh-card-foot">
                        <div className="the-world-rh-meta">
                          <span>
                            {item.enabled
                              ? t("theWorld.routines.nextRun", {
                                  time: formatClockTime(item.nextRunAt, locale, item.timeZone),
                                })
                              : t("theWorld.routines.noNextRun")}
                          </span>
                          {item.lastRunAt !== null || outcomeText ? (
                            <span className={item.lastOutcome === "error" ? "is-error" : undefined}>
                              {item.lastRunAt !== null
                                ? t("theWorld.routines.lastRun", {
                                    time: formatClockTime(item.lastRunAt, locale, item.timeZone),
                                  })
                                : ""}
                              {outcomeText ? ` · ${outcomeText}` : ""}
                            </span>
                          ) : null}
                          {cardNote ? (
                            <span className="the-world-rh-card-note">{cardNote}</span>
                          ) : null}
                        </div>

                        <div className="the-world-rh-actions">
                          <button
                            type="button"
                            className="the-world-rh-act-btn is-primary"
                            data-testid={`world-routine-run-${item.id}`}
                            disabled={!online || anyBusy || !item.enabled}
                            title={!item.enabled ? t("theWorld.routines.runNowPausedHint") : undefined}
                            onClick={() => void handleRunNow(item)}
                          >
                            {t("theWorld.routines.runNowBtn")}
                          </button>
                          {deps.toggleCommodoreRoutine ? (
                            <button
                              type="button"
                              className="the-world-rh-act-btn"
                              data-testid={`world-routine-toggle-${item.id}`}
                              disabled={!online || anyBusy}
                              onClick={() => void handleToggleRoutine(item)}
                            >
                              {item.enabled
                                ? t("theWorld.routines.pauseBtn")
                                : t("theWorld.routines.resumeBtn")}
                            </button>
                          ) : null}
                          <div
                            ref={isMenuOpen ? openMenuRef : null}
                            className="the-world-rh-more-wrap"
                          >
                            <button
                              type="button"
                              className={`the-world-rh-act-btn is-more${isMenuOpen ? " is-open" : ""}`}
                              data-testid={`world-routine-more-${item.id}`}
                              aria-label={t("theWorld.routines.moreActionsAria")}
                              aria-haspopup="menu"
                              aria-expanded={isMenuOpen}
                              disabled={isBusy}
                              onClick={() => {
                                playDistrictHover();
                                setArmedDeleteId(null);
                                setOpenMenuRoutineId((prev) => (prev === item.id ? null : item.id));
                              }}
                            >
                              <span aria-hidden="true">⋯</span>
                            </button>
                            {isMenuOpen ? (
                              <div
                                className="the-world-rh-more-menu"
                                role="menu"
                                aria-label={t("theWorld.routines.moreActionsAria")}
                              >
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="the-world-rh-more-item"
                                  data-testid={`world-routine-edit-${item.id}`}
                                  disabled={!online || anyBusy}
                                  onClick={() => {
                                    setOpenMenuRoutineId(null);
                                    openEditForm(item);
                                  }}
                                >
                                  <span>{t("theWorld.routines.editBtn")}</span>
                                </button>
                                {onOpenDialogue ? (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    className="the-world-rh-more-item"
                                    data-testid={`world-routine-chat-${item.id}`}
                                    aria-label={t("theWorld.routines.chatCommodoreAria", { name: item.commodoreName })}
                                    onClick={() => {
                                      setOpenMenuRoutineId(null);
                                      playDistrictSelect();
                                      onOpenDialogue(item.commodoreActorId);
                                    }}
                                  >
                                    <WorldIcon name="chat" size={11} tone="amber" />
                                    <span>{t("theWorld.routines.chatCommodoreBtn")}</span>
                                  </button>
                                ) : null}
                                {village && onVisitVillage ? (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    className="the-world-rh-more-item"
                                    aria-label={t("theWorld.routines.visitVillageAria", { name: village.label })}
                                    onClick={() => {
                                      setOpenMenuRoutineId(null);
                                      playDistrictSelect();
                                      onVisitVillage(village);
                                    }}
                                  >
                                    <WorldIcon name="windmill" size={11} tone="amber" />
                                    <span>{t("theWorld.routines.visitVillageBtn")}</span>
                                  </button>
                                ) : null}
                                {deps.removeCommodoreRoutine ? (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    className={`the-world-rh-more-item is-danger${isArmedDelete ? " is-armed" : ""}`}
                                    data-testid={`world-routine-remove-${item.id}`}
                                    disabled={!online || anyBusy}
                                    onClick={() => {
                                      const willDelete = armedDeleteId === item.id;
                                      void handleRemoveRoutine(item);
                                      if (willDelete) setOpenMenuRoutineId(null);
                                    }}
                                  >
                                    <span>
                                      {isArmedDelete
                                        ? t("theWorld.routines.removeConfirmBtn")
                                        : t("theWorld.routines.removeBtn")}
                                    </span>
                                  </button>
                                ) : null}
                              </div>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
});

export interface WorldRoutineBoardModalProps {
  readonly snapshot: WorldSnapshot;
  readonly deps: TheWorldClientDeps;
  readonly locale: ConsoleLocale | undefined;
  readonly initialCommodoreId?: string | null | undefined;
  readonly onClose: () => void;
  readonly onVisitVillage?: ((village: WorldVillageSpec) => void) | undefined;
  readonly onOpenDialogue?: ((actorId: string) => void) | undefined;
}

/**
 * 3D 마을 루틴 풍차(`[E]` · 클릭)에서 열리는 단독 다크 크리스탈 「함대 루틴 관제」 모달.
 */
export const WorldRoutineBoardModal = memo(function WorldRoutineBoardModal({
  snapshot,
  deps,
  locale,
  initialCommodoreId = null,
  onClose,
  onVisitVillage,
  onOpenDialogue,
}: WorldRoutineBoardModalProps) {
  const t = getWorldT(locale);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);

  usePopupDismiss({
    open: true,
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
          && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")
        ) {
          target.blur();
          return;
        }
      }
      onClose();
    },
  });

  const focusVillage = initialCommodoreId
    ? snapshot.villages.find((v) => v.commodoreId === initialCommodoreId) ?? null
    : null;

  return (
    <div
      ref={backdropRef}
      className="the-world-panel-backdrop"
      role="presentation"
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <section
        ref={panelRef}
        className="the-world-panel the-world-routine-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t("theWorld.routines.aria")}
        data-testid="world-routine-modal"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="the-world-crest" aria-hidden="true" />

        <header className="the-world-panel-head">
          <div className="the-world-dialogue-speaker">
            <span className="the-world-qb-emblem" aria-hidden="true">
              <WorldIcon name="windmill" size={20} tone="amber" />
            </span>
            <div className="the-world-dialogue-meta">
              <h2 className="the-world-dialogue-name">{t("theWorld.routines.title")}</h2>
              <p className="the-world-dialogue-sub">
                {focusVillage
                  ? t("theWorld.routines.subtitleVillage", { name: focusVillage.label })
                  : t("theWorld.routines.subtitle")}
              </p>
            </div>
          </div>

          <button
            type="button"
            className="the-world-chat-icon-btn"
            aria-label={t("theWorld.routines.closeAria")}
            onClick={onClose}
          >
            <WorldIcon name="close" size={15} />
          </button>
        </header>

        <div className="the-world-panel-body the-world-rh-modal-body">
          <WorldRoutineHubContent
            snapshot={snapshot}
            deps={deps}
            locale={locale}
            initialCommodoreId={initialCommodoreId}
            onVisitVillage={
              onVisitVillage
                ? (village) => {
                    onClose();
                    onVisitVillage(village);
                  }
                : undefined
            }
            onOpenDialogue={
              onOpenDialogue
                ? (actorId) => {
                    onClose();
                    onOpenDialogue(actorId);
                  }
                : undefined
            }
          />
        </div>
      </section>
    </div>
  );
});
