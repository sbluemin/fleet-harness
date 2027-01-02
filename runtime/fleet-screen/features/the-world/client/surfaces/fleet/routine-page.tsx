import type { ConsoleLocale } from "@fleet-console/i18n";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";

import {
  buildCreateRoutineMessage,
  buildEditRoutineMessage,
  buildPresetSchedule,
  buildRunRoutineNowMessage,
  formatRoutineScheduleSummary,
  type WorldRoutinePresetId,
} from "../../../shared/world-routine-commands.js";
import type {
  WorldRoutineItem,
  WorldRoutineSchedule,
  WorldSnapshot,
  WorldVillageSpec,
} from "../../../shared/world-types.js";
import { rawTheaterId } from "../../../shared/world-types.js";
import type { TheWorldClientDeps } from "../../deps.js";
import { playDistrictHover, playDistrictSelect } from "../../engine/world-audio.js";
import { getWorldT, type TheWorldMessageKey } from "../../i18n/index.js";
import { KitButton, KitPage, KitSeg, KitStatus, KitSwitch } from "../kit/world-kit.js";
import { WorldPanelSelect } from "../world-panel-controls.js";
import { indexCommodoreActors } from "../world-panel-data.js";
import { PageEmpty, PageFace, PageSearch } from "./page-parts.js";

type RoutineBucket = "all" | "next24h" | "running" | "attention" | "recent" | "paused";
type CustomKind = "daily" | "every" | "once";

const ROUTINE_NAME_MAX = 60;
const WEEKDAY_INDICES = [1, 2, 3, 4, 5, 6, 0] as const;
const DAY_MS = 24 * 60 * 60_000;

const PRESETS: readonly { readonly value: WorldRoutinePresetId; readonly key: TheWorldMessageKey }[] = [
  { value: "weekdays_0900", key: "theWorld.routines.presetWeekdays0900" },
  { value: "daily_0900", key: "theWorld.routines.presetDaily0900" },
  { value: "every_60m", key: "theWorld.routines.presetEvery60m" },
  { value: "every_240m", key: "theWorld.routines.presetEvery240m" },
  { value: "once_in_1h", key: "theWorld.routines.presetOnce1h" },
  { value: "custom", key: "theWorld.routines.presetCustom" },
];

const CUSTOM_KINDS: readonly { readonly value: CustomKind; readonly key: TheWorldMessageKey }[] = [
  { value: "daily", key: "theWorld.routines.customKindDaily" },
  { value: "every", key: "theWorld.routines.customKindEvery" },
  { value: "once", key: "theWorld.routines.customKindOnce" },
];

const BUCKETS: readonly { readonly value: RoutineBucket; readonly key: TheWorldMessageKey; readonly has: (item: WorldRoutineItem) => boolean }[] = [
  { value: "all", key: "theWorld.routines.bucketAll", has: () => true },
  { value: "next24h", key: "theWorld.routines.bucketNext24h", has: (item) => item.isScheduledWithin24h },
  { value: "running", key: "theWorld.routines.bucketRunning", has: (item) => item.isRunning },
  { value: "attention", key: "theWorld.routines.bucketAttention", has: (item) => item.needsAttention },
  { value: "recent", key: "theWorld.routines.bucketRecent", has: (item) => item.lastRunAt !== null || item.needsAttention },
  { value: "paused", key: "theWorld.routines.bucketPaused", has: (item) => !item.enabled },
];

function useAlwaysOnline(): boolean {
  return true;
}

function format(epochMs: number, locale: ConsoleLocale | undefined, timeZone: string | undefined, options: Intl.DateTimeFormatOptions): string {
  const tag = locale === "en" ? "en-US" : "ko-KR";
  try {
    return new Intl.DateTimeFormat(tag, { ...options, ...(timeZone ? { timeZone } : {}) }).format(epochMs);
  } catch {
    return new Intl.DateTimeFormat(tag, options).format(epochMs);
  }
}

function toDatetimeLocalValue(epochMs: number): string {
  const d = new Date(epochMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 줄 맨 앞의 다음 시각: 크게 쓰는 시각과 그 아래의 날. */
function nextRunLabel(item: WorldRoutineItem, locale: ConsoleLocale | undefined, t: ReturnType<typeof getWorldT>): { readonly time: string; readonly day: string } {
  if (!item.enabled || item.nextRunAt === null) {
    return { time: item.schedule.kind === "daily" ? item.schedule.time : "–", day: t("theWorld.fleet2.rout.off") };
  }
  const dayKey = (at: number) => format(at, locale, item.timeZone, { year: "numeric", month: "numeric", day: "numeric" });
  const weekday = (at: number) => format(at, locale, item.timeZone, { weekday: "long" });
  const now = Date.now();
  const next = dayKey(item.nextRunAt);
  const day = next === dayKey(now)
    ? t("theWorld.fleet2.rout.today")
    : next === dayKey(now + DAY_MS)
      ? t("theWorld.fleet2.rout.tomorrow")
      : item.nextRunAt - now < 7 * DAY_MS && weekday(item.nextRunAt) !== weekday(now)
        ? weekday(item.nextRunAt)
        : format(item.nextRunAt, locale, item.timeZone, { month: "short", day: "numeric" });
  return { time: format(item.nextRunAt, locale, item.timeZone, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }), day };
}

export interface WorldRoutinePageProps {
  readonly snapshot: WorldSnapshot;
  readonly deps: TheWorldClientDeps;
  readonly locale: ConsoleLocale | undefined;
  readonly initialCommodoreId?: string | null | undefined;
  /** 대화와 마을 가기는 창을 닫고 옮겨 간다. */
  readonly onClose: () => void;
  readonly onVisitVillage?: ((village: WorldVillageSpec) => void) | undefined;
  readonly onOpenDialogue?: ((actorId: string) => void) | undefined;
}

/**
 * 함대 창의 「루틴」 화면. 마을 풍차에서 열면 그 사령관의 것부터 보인다.
 * - 켜기·끄기·지우기: Console HTTP API(`routine-toggle`·`routine-remove`)로 바로 바꾼다.
 * - 새로 만들기·고치기·지금 하기: 구조화 지시문을 `sendMessageToCommodore`로 보낸다.
 */
export const WorldRoutinePage = memo(function WorldRoutinePage({
  snapshot,
  deps,
  locale,
  initialCommodoreId = null,
  onClose,
  onVisitVillage,
  onOpenDialogue,
}: WorldRoutinePageProps) {
  const t = getWorldT(locale);
  const online = (deps.useCommodoreOnline ?? useAlwaysOnline)();
  const routines = snapshot.routines ?? [];
  const [query, setQuery] = useState("");
  const [filterOpen, setFilterOpen] = useState(Boolean(initialCommodoreId));
  const [bucket, setBucket] = useState<RoutineBucket>("all");
  const [commodoreId, setCommodoreId] = useState<string>(initialCommodoreId ?? "all");
  const [districtId, setDistrictId] = useState<string>("all");

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<WorldRoutineItem | null>(null);
  const [formCommodoreId, setFormCommodoreId] = useState<string>(initialCommodoreId ?? snapshot.villages[0]?.commodoreId ?? "");
  const [formDistrictId, setFormDistrictId] = useState("");
  const [formName, setFormName] = useState("");
  const [formTask, setFormTask] = useState("");
  const [preset, setPreset] = useState<WorldRoutinePresetId>("weekdays_0900");
  const [customKind, setCustomKind] = useState<CustomKind>("daily");
  const [customTime, setCustomTime] = useState("09:00");
  const [customDays, setCustomDays] = useState<readonly number[]>([1, 2, 3, 4, 5]);
  const [customMinutes, setCustomMinutes] = useState(60);
  const [customOnceLocal, setCustomOnceLocal] = useState(() => toDatetimeLocalValue(Date.now() + 60 * 60_000));

  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [armedDeleteId, setArmedDeleteId] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [notes, setNotes] = useState<Readonly<Record<string, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
  const taskRef = useRef<HTMLTextAreaElement | null>(null);

  const closeForm = useCallback(() => {
    setFormOpen(false);
    setEditing(null);
    setFormError(null);
  }, []);

  // 적는 중의 Esc는 창이 아니라 이 칸부터 닫는다(안쪽 고르기 목록은 자식 층이라 먼저 닫힌다).
  usePopupDismiss({
    open: formOpen,
    surfaceRef: formRef,
    dismissOnOutsidePointer: false,
    dismissOnEscape: true,
    outsidePolicy: "topmost",
    onDismiss: (reason) => { if (reason === "escape") closeForm(); },
  });

  useEffect(() => {
    if (!initialCommodoreId) return;
    setCommodoreId(initialCommodoreId);
    setFormCommodoreId(initialCommodoreId);
    setFilterOpen(true);
  }, [initialCommodoreId]);

  useEffect(() => {
    if (!formCommodoreId && snapshot.villages[0]?.commodoreId) setFormCommodoreId(snapshot.villages[0].commodoreId);
  }, [formCommodoreId, snapshot.villages]);

  // 루틴이 있는 사령관의 기록만 불러(LRU 8을 지키려 최대 6명) 실행 중과 최근 결과를 맞게 보인다.
  const transcriptIds = useMemo(
    () => snapshot.villages.filter((v) => (v.routineTotalCount ?? v.routineCount) > 0).slice(0, 6).map((v) => v.commodoreId).join(","),
    [snapshot.villages],
  );
  useEffect(() => {
    if (!transcriptIds) return;
    for (const id of transcriptIds.split(",")) deps.ensureCommodoreTranscript(id);
  }, [deps, transcriptIds]);

  const noteTimersRef = useRef<Map<string, number>>(new Map());
  useEffect(() => {
    const timers = noteTimersRef.current;
    return () => {
      for (const id of timers.values()) window.clearTimeout(id);
      timers.clear();
    };
  }, []);

  const flashNote = useCallback((key: string, text: string) => {
    setNotes((prev) => ({ ...prev, [key]: text }));
    const timers = noteTimersRef.current;
    window.clearTimeout(timers.get(key));
    timers.set(key, window.setTimeout(() => {
      timers.delete(key);
      setNotes(({ [key]: _gone, ...rest }) => rest);
    }, 3_500));
  }, []);

  const villageByCommodoreId = useMemo(() => new Map(snapshot.villages.map((v) => [v.commodoreId, v])), [snapshot.villages]);
  const actorByCommodoreId = useMemo(() => indexCommodoreActors(snapshot.actors), [snapshot.actors]);

  const districtOptions = useMemo(() => {
    const labels = new Map<string, string>();
    for (const v of snapshot.villages) {
      if (commodoreId !== "all" && v.commodoreId !== commodoreId) continue;
      for (const d of v.districts) if (!labels.has(d.theaterId)) labels.set(d.theaterId, d.label);
    }
    return [...labels].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));
  }, [snapshot.villages, commodoreId]);

  const needle = query.trim().toLowerCase();
  const scoped = useMemo(() => routines.filter((item) => {
    if (commodoreId !== "all" && item.commodoreId !== commodoreId) return false;
    const districts = villageByCommodoreId.get(item.commodoreId)?.districts ?? [];
    if (districtId !== "all" && !districts.some((d) => d.theaterId === districtId)) return false;
    return !needle || [item.name, item.task, item.commodoreName, formatRoutineScheduleSummary(item.schedule, locale, item.timeZone), ...districts.map((d) => d.label)]
      .some((text) => text.toLowerCase().includes(needle));
  }), [routines, commodoreId, districtId, villageByCommodoreId, needle, locale]);

  const shown = useMemo(() => {
    const keep = BUCKETS.find((entry) => entry.value === bucket)!.has;
    const order = (item: WorldRoutineItem) => (item.isRunning ? 0 : item.needsAttention ? 1 : item.enabled ? 2 : 3);
    const recent = (item: WorldRoutineItem) => item.lastRunAt ?? item.updatedAt;
    return scoped.filter(keep).sort((a, b) =>
      bucket === "recent"
        ? recent(b) - recent(a)
        : order(a) - order(b) || (a.nextRunAt ?? Number.MAX_SAFE_INTEGER) - (b.nextRunAt ?? Number.MAX_SAFE_INTEGER) || recent(b) - recent(a));
  }, [bucket, scoped]);

  const bucketOptions = BUCKETS
    .map((entry) => ({ value: entry.value, label: t(entry.key), count: scoped.filter(entry.has).length }))
    .filter((option) => option.value === "all" || option.value === bucket || option.count > 0);
  const filtered = bucket !== "all" || commodoreId !== "all" || districtId !== "all";

  const openForm = useCallback(() => {
    setFormError(null);
    setFormOpen(true);
    window.requestAnimationFrame(() => taskRef.current?.focus());
  }, []);

  const openCreateForm = () => {
    setEditing(null);
    setFormCommodoreId(commodoreId !== "all" ? commodoreId : (snapshot.villages[0]?.commodoreId ?? ""));
    setFormDistrictId(districtId !== "all" ? districtId : "");
    setFormName("");
    setFormTask("");
    setPreset("weekdays_0900");
    openForm();
  };

  const openEditForm = (item: WorldRoutineItem) => {
    setEditing(item);
    setFormCommodoreId(item.commodoreId);
    setFormDistrictId("");
    setFormName(item.name);
    setFormTask(item.task);
    setPreset("custom");
    setCustomKind(item.schedule.kind);
    if (item.schedule.kind === "daily") {
      setCustomTime(item.schedule.time);
      setCustomDays([...item.schedule.days]);
    } else if (item.schedule.kind === "every") {
      setCustomMinutes(item.schedule.minutes);
    } else {
      setCustomOnceLocal(toDatetimeLocalValue(item.schedule.at));
    }
    openForm();
  };

  const formSchedule = (): WorldRoutineSchedule => {
    if (preset !== "custom") return buildPresetSchedule(preset);
    if (customKind === "every") {
      return { kind: "every", minutes: Math.max(30, Math.min(1440, Math.round(Number(customMinutes) || 60))) };
    }
    if (customKind === "once") {
      const parsed = Date.parse(customOnceLocal);
      return { kind: "once", at: Number.isFinite(parsed) ? parsed : Date.now() + 60 * 60_000 };
    }
    return {
      kind: "daily",
      time: /^\d{2}:\d{2}$/.test(customTime) ? customTime : "09:00",
      days: customDays.length > 0 ? [...customDays].sort((a, b) => a - b) : [1, 2, 3, 4, 5],
    };
  };

  const errorText = (err: unknown) => t("theWorld.routines.errorAction", { code: err instanceof Error ? err.message : "failed" });

  const submitForm = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting || !online) return;
    const task = formTask.trim();
    // 이름을 비우면 할 일의 첫 줄이 이름이 된다.
    const name = (formName.trim() || task.split("\n", 1)[0]!.trim()).slice(0, ROUTINE_NAME_MAX);
    if (!task || !formCommodoreId) {
      setFormError(t("theWorld.routines.errorRequired"));
      return;
    }
    const schedule = formSchedule();
    const village = villageByCommodoreId.get(formCommodoreId);
    const commodoreName = village?.label ?? formCommodoreId;
    const district = village?.districts.find((d) => d.theaterId === formDistrictId) ?? null;
    const timeZone = routines.find((r) => r.commodoreId === formCommodoreId)?.timeZone;
    const message = editing
      ? buildEditRoutineMessage({ routineId: editing.id, currentName: editing.name, name, task, schedule }, locale, timeZone)
      : buildCreateRoutineMessage({
          commodoreId: formCommodoreId,
          commodoreName,
          districtLabel: district?.label ?? null,
          theaterId: district ? rawTheaterId(district.theaterId) : null,
          name,
          task,
          schedule,
        }, locale, timeZone);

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
      flashNote(editing ? editing.id : "form", t(editing ? "theWorld.routines.sentEditNote" : "theWorld.routines.sentCreateNote", { name: commodoreName }));
      closeForm();
      setFormName("");
      setFormTask("");
    } catch (err) {
      setFormError(errorText(err));
    } finally {
      setSubmitting(false);
    }
  };

  const locked = busyId !== null || !online;

  const act = async (item: WorldRoutineItem, run: () => Promise<void>) => {
    setBusyId(item.id);
    setActionError(null);
    try {
      await run();
      playDistrictSelect();
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setArmedDeleteId(null);
      setBusyId(null);
    }
  };

  const runNow = (item: WorldRoutineItem) => act(item, async () => {
    const res = await deps.sendMessageToCommodore(item.commodoreId, buildRunRoutineNowMessage({ routineId: item.id, name: item.name, task: item.task }, locale));
    if (!res.ok) throw new Error(res.error ?? "failed");
    flashNote(item.id, t("theWorld.routines.sentRunNowNote"));
  });

  const toggleOpen = (id: string) => {
    playDistrictHover();
    setArmedDeleteId(null);
    setOpenId((prev) => (prev === id ? null : id));
  };

  const leave = (go: () => void) => {
    playDistrictSelect();
    onClose();
    go();
  };

  const dayName = (day: number, weekday: "short" | "long" = "short") =>
    new Intl.DateTimeFormat(locale === "en" ? "en-US" : "ko-KR", { weekday }).format(new Date(2024, 0, 7 + day));

  const scheduleLabel = (item: WorldRoutineItem): string => {
    const { schedule } = item;
    if (schedule.kind === "once") return t("theWorld.routines.customKindOnce");
    if (schedule.kind === "every") return formatRoutineScheduleSummary(schedule, locale, item.timeZone);
    const days = [...schedule.days].sort((a, b) => a - b);
    if (days.length === 7) return t("theWorld.fleet2.rout.everyDay");
    if (days.join() === "1,2,3,4,5") return t("theWorld.fleet2.rout.weekdays");
    return days.length === 1 ? t("theWorld.fleet2.rout.weekly", { day: dayName(days[0]!, "long") }) : days.map((day) => dayName(day)).join(", ");
  };

  const formVillage = villageByCommodoreId.get(formCommodoreId);
  const form = formOpen ? (
    <form ref={formRef} className="twk-rout-form" data-testid="world-routine-form" aria-label={editing ? t("theWorld.routines.formEditTitle", { name: editing.name }) : t("theWorld.routines.newBtn")} onSubmit={(event) => void submitForm(event)}>
      <textarea
        ref={taskRef}
        rows={2}
        maxLength={1000}
        className="twk-area"
        data-testid="world-routine-form-task"
        placeholder={t("theWorld.fleet2.rout.what")}
        aria-label={t("theWorld.routines.fieldTask")}
        value={formTask}
        onChange={(event) => setFormTask(event.target.value)}
      />
      <KitSeg
        value={preset}
        label={t("theWorld.routines.fieldPreset")}
        options={PRESETS.map((entry) => ({ value: entry.value, label: t(entry.key) }))}
        testId={(value) => `world-routine-preset-${value}`}
        onChange={setPreset}
      />
      {preset === "custom" ? (
        <div className="twk-rout-line">
          <KitSeg
            value={customKind}
            label={t("theWorld.routines.presetCustom")}
            options={CUSTOM_KINDS.map((entry) => ({ value: entry.value, label: t(entry.key) }))}
            onChange={setCustomKind}
          />
          {customKind === "daily" ? (
            <>
              <label className="twk-field"><input type="time" aria-label={t("theWorld.fleet2.rout.time")} value={customTime} onChange={(event) => setCustomTime(event.target.value)} /></label>
              <span className="twk-rout-days" role="group" aria-label={t("theWorld.fleet2.rout.days")}>
                {WEEKDAY_INDICES.map((day) => (
                  <KitButton
                    key={day}
                    size="sm"
                    on={customDays.includes(day)}
                    aria-pressed={customDays.includes(day)}
                    onClick={() => setCustomDays((prev) => (prev.includes(day) ? (prev.length > 1 ? prev.filter((d) => d !== day) : prev) : [...prev, day].sort((a, b) => a - b)))}
                  >
                    {dayName(day)}
                  </KitButton>
                ))}
              </span>
            </>
          ) : customKind === "every" ? (
            <label className="twk-field">
              <input type="number" min={30} max={1440} step={15} value={customMinutes} onChange={(event) => setCustomMinutes(Number(event.target.value))} />
              <span>{t("theWorld.fleet2.rout.minutes")}</span>
            </label>
          ) : (
            <label className="twk-field"><input type="datetime-local" aria-label={t("theWorld.fleet2.rout.time")} value={customOnceLocal} onChange={(event) => setCustomOnceLocal(event.target.value)} /></label>
          )}
        </div>
      ) : null}
      <div className="twk-rout-line">
        {editing ? null : (
          <>
            <WorldPanelSelect
              kind="page"
              value={formCommodoreId}
              ariaLabel={t("theWorld.routines.fieldCommodore")}
              testId="world-routine-form-commodore"
              options={snapshot.villages.map((v) => ({ value: v.commodoreId, label: v.label }))}
              onChange={(value) => {
                setFormCommodoreId(value);
                setFormDistrictId("");
              }}
            />
            <WorldPanelSelect
              kind="page"
              value={formDistrictId}
              ariaLabel={t("theWorld.routines.fieldDistrict")}
              testId="world-routine-form-district"
              options={[{ value: "", label: t("theWorld.routines.filterDistrictAll") }, ...(formVillage?.districts ?? []).map((d) => ({ value: d.theaterId, label: d.label }))]}
              onChange={setFormDistrictId}
            />
          </>
        )}
        <label className="twk-field">
          <input
            type="text"
            maxLength={ROUTINE_NAME_MAX}
            data-testid="world-routine-form-name"
            placeholder={t("theWorld.fleet2.rout.name")}
            aria-label={t("theWorld.routines.fieldName")}
            value={formName}
            onChange={(event) => setFormName(event.target.value)}
          />
        </label>
        {editing ? <KitButton onClick={closeForm}>{t("theWorld.routines.newCancel")}</KitButton> : null}
        <KitButton type="submit" tone="pri" data-testid="world-routine-form-submit" disabled={submitting || !online}>
          {submitting ? t("theWorld.routines.sending") : t(editing ? "theWorld.fleet2.rout.change" : "theWorld.fleet2.rout.give", { name: formVillage?.label ?? "" })}
        </KitButton>
      </div>
      {formError ? <p className="twk-page-error" role="alert">{formError}</p> : null}
    </form>
  ) : null;
  const editingInPlace = editing !== null && shown.some((item) => item.id === editing.id);

  return (
    <KitPage
      tools={(
        <>
          <PageSearch value={query} onChange={setQuery} label={t("theWorld.fleet2.rout.search")} clearLabel={t("theWorld.routines.searchClearAria")} testId="world-routine-search" />
          <KitButton icon="filter" label={t("theWorld.fleet2.filter")} on={filterOpen || filtered} aria-expanded={filterOpen} onClick={() => { playDistrictHover(); setFilterOpen((prev) => !prev); }} />
          <KitButton
            icon="plus"
            tone={formOpen ? "plain" : "pri"}
            on={formOpen && !editing}
            aria-expanded={formOpen && !editing}
            data-testid="world-routine-new-btn"
            onClick={() => {
              playDistrictHover();
              if (formOpen && !editing) closeForm();
              else openCreateForm();
            }}
          >
            {t("theWorld.routines.newBtn")}
          </KitButton>
        </>
      )}
    >
      {filterOpen ? (
        <div className="twk-page-filter">
          <WorldPanelSelect
            kind="page"
            value={commodoreId}
            ariaLabel={t("theWorld.routines.filterCommodoreAria")}
            testId="world-routine-filter-commodore"
            options={[
              { value: "all", label: t("theWorld.fleet2.everyone") },
              ...snapshot.villages.map((v) => {
                const total = v.routineTotalCount ?? v.routineCount;
                return { value: v.commodoreId, label: total > 0 ? `${v.label} ${total}` : v.label };
              }),
            ]}
            onChange={(value) => {
              setCommodoreId(value);
              setDistrictId("all");
            }}
          />
          {districtOptions.length > 0 ? (
            <WorldPanelSelect
              kind="page"
              value={districtId}
              ariaLabel={t("theWorld.routines.filterDistrictAria")}
              testId="world-routine-filter-district"
              options={[{ value: "all", label: t("theWorld.routines.filterDistrictAll") }, ...districtOptions]}
              onChange={setDistrictId}
            />
          ) : null}
          <KitSeg value={bucket} label={t("theWorld.routines.filterTimelineAria")} options={bucketOptions} testId={(value) => `world-routine-bucket-${value}`} onChange={(value) => { playDistrictHover(); setBucket(value); }} />
        </div>
      ) : null}
      <div className="twk-body twk-scroll" data-testid="world-routine-hub">
        {online ? null : <p className="twk-page-note" role="status">{t("theWorld.fleet2.rout.offline")}</p>}
        {notes.form ? <p className="twk-page-note" role="status">{notes.form}</p> : null}
        {actionError ? <p className="twk-page-error" role="alert">{actionError}</p> : null}
        {editingInPlace ? null : form}
        {shown.length === 0 && !formOpen ? (
          <PageEmpty testId="world-routine-empty">{t(routines.length === 0 ? "theWorld.routines.emptyAll" : "theWorld.routines.emptyFiltered")}</PageEmpty>
        ) : shown.map((item) => {
          const open = openId === item.id;
          const when = nextRunLabel(item, locale, t);
          const village = villageByCommodoreId.get(item.commodoreId);
          const armed = armedDeleteId === item.id;
          const note = notes[item.id];
          const outcome = item.lastOutcome === "error"
            ? `${t("theWorld.routines.outcomeError")}${item.lastError ? `: ${item.lastError}` : ""}`
            : item.lastOutcome === "cancelled"
              ? t("theWorld.routines.outcomeCancelled")
              : item.lastOutcome === "ok" ? t("theWorld.routines.outcomeOk") : null;
          const lastRun = [
            item.lastRunAt !== null ? t("theWorld.routines.lastRun", { time: format(item.lastRunAt, locale, item.timeZone, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) }) : null,
            outcome,
          ].filter(Boolean).join(", ");
          return (
            <article key={`${item.commodoreId}:${item.id}`} className={`twk-page-item${open || editing?.id === item.id ? " is-open" : ""}`} data-testid={`world-routine-card-${item.id}`} data-routine-state={item.runtimeState}>
              <div className="twk-row twk-rout-row">
                <button type="button" className={`twk-row-hit${item.enabled ? "" : " is-off"}`} aria-expanded={open} onClick={() => toggleOpen(item.id)}>
                  <span className="twk-rout-when"><b>{when.time}</b><span className="twk-sub">{when.day}</span></span>
                  <PageFace actor={actorByCommodoreId.get(item.commodoreId)} />
                  <span className="twk-main">
                    <span className="twk-page-name">
                      <b className="twk-one">{item.name}</b>
                      {item.isRunning ? <KitStatus kind="work">{t("theWorld.routines.stateRunning")}</KitStatus> : item.needsAttention ? <KitStatus kind="err">{t("theWorld.routines.stateAttention")}</KitStatus> : null}
                    </span>
                    <span className="twk-sub twk-one" role={note ? "status" : undefined}>{note ?? (open ? item.commodoreName : item.task)}</span>
                  </span>
                </button>
                <span className="twk-acts">
                  <KitButton size="sm" data-testid={`world-routine-run-${item.id}`} disabled={locked || !item.enabled} title={item.enabled ? undefined : t("theWorld.routines.runNowPausedHint")} onClick={() => void runNow(item)}>
                    {t("theWorld.routines.runNowBtn")}
                  </KitButton>
                  <KitButton size="sm" icon="more" label={t("theWorld.routines.moreActionsAria")} data-testid={`world-routine-more-${item.id}`} aria-expanded={open} onClick={() => toggleOpen(item.id)} />
                </span>
                <span className="twk-dim">{scheduleLabel(item)}</span>
                {deps.toggleCommodoreRoutine ? (
                  <KitSwitch
                    on={item.enabled}
                    label={t("theWorld.fleet2.rout.switch", { name: item.name })}
                    data-testid={`world-routine-toggle-${item.id}`}
                    disabled={locked}
                    onChange={(enabled) => void act(item, () => deps.toggleCommodoreRoutine!(item.commodoreId, item.id, enabled))}
                  />
                ) : null}
              </div>
              {open && editing?.id !== item.id ? (
                <div className="twk-page-more twk-rout-more">
                  <p>{item.task}</p>
                  {lastRun ? <p className="twk-sub">{lastRun}</p> : null}
                  <div className="twk-page-acts">
                    <KitButton size="sm" tone="soft" data-testid={`world-routine-edit-${item.id}`} disabled={locked} onClick={() => openEditForm(item)}>{t("theWorld.routines.editBtn")}</KitButton>
                    {onOpenDialogue ? (
                      <KitButton size="sm" tone="soft" data-testid={`world-routine-chat-${item.id}`} aria-label={t("theWorld.routines.chatCommodoreAria", { name: item.commodoreName })} onClick={() => leave(() => onOpenDialogue(item.commodoreActorId))}>{t("theWorld.routines.chatCommodoreBtn")}</KitButton>
                    ) : null}
                    {village && onVisitVillage ? (
                      <KitButton size="sm" tone="soft" aria-label={t("theWorld.routines.visitVillageAria", { name: village.label })} onClick={() => leave(() => onVisitVillage(village))}>{t("theWorld.routines.visitVillageBtn")}</KitButton>
                    ) : null}
                    <span className="twk-sp" />
                    {deps.removeCommodoreRoutine ? (
                      <KitButton
                        size="sm"
                        tone="bad"
                        data-testid={`world-routine-remove-${item.id}`}
                        disabled={locked}
                        onClick={() => {
                          if (armed) void act(item, () => deps.removeCommodoreRoutine!(item.commodoreId, item.id));
                          else setArmedDeleteId(item.id);
                        }}
                      >
                        {t(armed ? "theWorld.routines.removeConfirmBtn" : "theWorld.routines.removeBtn")}
                      </KitButton>
                    ) : null}
                  </div>
                </div>
              ) : null}
              {editing?.id === item.id ? form : null}
            </article>
          );
        })}
      </div>
    </KitPage>
  );
});
