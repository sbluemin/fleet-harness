import { SwarmGlyph } from "../swarm-glyph.js";
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type AnimationEvent as ReactAnimationEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { ChevronGlyph, MenuCheckGlyph, useSelect, type SelectOption } from "@fleet-console/ui/react";
import { isDomElement, PopupPortal, usePopupDismiss } from "@fleet-console/ui/popup-layer";

import { ApiError, previewObjectivePurge, previewObjectiveBatch, purgeArchivedObjectiveRecords, restoreArchivedObjectiveRecords, restoreObjectiveCluster, undoObjectivePurge } from "../../../execution/client/objective-records.js";
import { readObjectiveLaunch } from "@fleet-console/protocol/features/objectives/shared/records/types";
import { OBJECTIVE_PURGE_GRACE_MS, type ObjectiveArchiveSnapshot, type ObjectiveDescription, type ObjectivePendingPurge, type ObjectivePurgeConfirmation, type ObjectivePurgeResult } from "@fleet-console/protocol/features/objectives/shared/records/archive";
import type { ConsoleLocale } from "@fleet-console/i18n";
import { ARCHIVE_RETENTION_MAX_DAYS, ARCHIVE_RETENTION_MIN_DAYS, type ArchiveRetentionDays } from "../../../../core/client/src/integration/types.js";

import { closeSettingsModal, getSettingsSurfaceIntent, SettingsSectionEscape } from "../../../settings/client/settings-door.js";
import { getGlobalSettingsStoreState, loadGlobalSettings, setGlobalSettingsField, subscribe as subscribeGlobalSettings, useGlobalSettingsStore } from "../../../settings/client/global-settings-store.js";
import { useSettingsRevealKey } from "../../../settings/client/settings-search-index.js";
import { useConsoleLocale, useT, type CoreMessageKey } from "../../../../core/client/src/i18n/index.js";
import { observeArchiveSection, openRestoredObjective, refreshObjectiveArchive, useFleetArchives } from "../../../../core/client/src/integration/objective-archive.js";
import { fetchObjectiveRecords } from "../../../../core/client/src/integration/api.js";
import { getServerConsoleState, hydrateServerObjectiveRecords } from "../../../../core/client/src/integration/store.js";
import { MachineChip } from "../../../../core/client/src/chrome/components/machine-chip.js";
import { machineLabelOf, useShownMachineLabel } from "../../../../core/client/src/runtime/machine-label.js";
import { MachineScope, useMachine } from "../../../../core/client/src/runtime/machine-scope.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { useArchiveSections } from "./archive-entry.js";
import { CommodoreAvatar } from "../../../commodore/client/commodore-avatar.js";

const RETENTION_DAY_MS = 24 * 60 * 60 * 1000;
const RETENTION_HOUR_MS = 60 * 60 * 1000;
const EXIT_MOTION_FALLBACK_MS = 180;
const RETENTION_PRESETS = ["off", "1", "3", "7", "30", "90", "custom"] as const;
const RETENTION_PRESET_NUMBERS = new Set([1, 3, 7, 30, 90]);
const RETENTION_QUICK_EXAMPLES = [2, 14, 60, 180] as const;
type RetentionMode = typeof RETENTION_PRESETS[number];
type AgeFilter = "all" | "expiring" | "old30";

/** 닫힘 애니메이션이 끝난 뒤 DOM을 언마운트한다(onAnimationEnd + 안전 타이머). */
function usePresence(present: boolean, exitMs = EXIT_MOTION_FALLBACK_MS): {
  readonly mounted: boolean;
  readonly closing: boolean;
  readonly onAnimationEnd: (event: ReactAnimationEvent<HTMLElement>) => void;
} {
  const [mounted, setMounted] = useState(present);

  useLayoutEffect(() => {
    if (present) setMounted(true);
  }, [present]);

  useEffect(() => {
    if (present || !mounted) return;
    const timer = window.setTimeout(() => setMounted(false), exitMs);
    return () => window.clearTimeout(timer);
  }, [present, mounted, exitMs]);

  const onAnimationEnd = useCallback((event: ReactAnimationEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget) return;
    if (!present) setMounted(false);
  }, [present]);

  return {
    mounted: present || mounted,
    closing: !present && mounted,
    onAnimationEnd,
  };
}

const retentionModeOf = (days: ArchiveRetentionDays): RetentionMode => {
  if (days === null) return "off";
  return RETENTION_PRESET_NUMBERS.has(days) ? String(days) as RetentionMode : "custom";
};

function parseRetentionDraft(mode: RetentionMode, customText: string):
  | { readonly valid: true; readonly days: ArchiveRetentionDays; readonly errorKey: null }
  | { readonly valid: false; readonly days: null; readonly errorKey: CoreMessageKey } {
  if (mode === "off") return { valid: true, days: null, errorKey: null };
  if (mode === "custom") {
    const raw = customText.trim();
    if (!raw) return { valid: false, days: null, errorKey: "archive.retention.customErrorEmpty" };
    if (!/^\d+$/.test(raw)) return { valid: false, days: null, errorKey: "archive.retention.customErrorInteger" };
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < ARCHIVE_RETENTION_MIN_DAYS || value > ARCHIVE_RETENTION_MAX_DAYS) {
      return { valid: false, days: null, errorKey: "archive.retention.customErrorRange" };
    }
    return { valid: true, days: value, errorKey: null };
  }
  return { valid: true, days: Number(mode), errorKey: null };
}

function expiryBadgeOf(archivedAt: number, now: number, days: ArchiveRetentionDays):
  | { readonly kind: "due" }
  | { readonly kind: "soon"; readonly hours: number }
  | null {
  if (days === null || !Number.isFinite(archivedAt)) return null;
  const remainMs = archivedAt + days * RETENTION_DAY_MS - now;
  if (remainMs <= 0) return { kind: "due" };
  if (remainMs <= RETENTION_DAY_MS) return { kind: "soon", hours: Math.max(1, Math.ceil(remainMs / RETENTION_HOUR_MS)) };
  return null;
}

/**
 * 보관함 상단 자동 정리 정책 바·인라인 드로어. 가장 가까운 `MachineScope`의 머신 것 하나이고, 머신이 둘 이상이면 이름을 함께 적는다. 고르기는 이 화면의 초안일 뿐이고, 서버 정책은 「적용」이
 * 서버 응답을 받은 뒤에만 바뀐 것으로 말한다 — 스토어는 저장 중 값을 낙관적으로 얹으므로 저장 중에는 값 대신
 * 「저장 중」을 보인다. 실제 삭제는 서버의 주기 확인이 맡고, 여기서는 아무것도 지우지 않는다.
 */
export function ArchiveRetention({ open, onOpenChange, archivedAts, archiveLoaded = true, onPreviewDaysChange, children }: {
  readonly open: boolean;
  readonly children?: ReactNode;
  readonly onOpenChange: (open: boolean) => void;
  /** 자동 정리 대상(그 머신의 보관 루트 중 삭제 보류가 아닌 것)의 보관 시각. */
  readonly archivedAts: readonly number[];
  /** 보관 목록 스냅숏이 실제로 로드됐는지. 미로드·실패 상태에서는 즉시 삭제 영향을 계산할 수 없으므로 켜기·기간 변경을 막는다. */
  readonly archiveLoaded?: boolean;
  /** 드로어가 열려 유효한 초안을 고르는 동안 목록 하이라이트에 반영할 미리보기 일수. */
  readonly onPreviewDaysChange?: (days: ArchiveRetentionDays | undefined) => void;
}) {
  const t = useT();
  const machine = useMachine();
  const machineLabel = useShownMachineLabel(machine);
  const settings = useGlobalSettingsStore();
  const saving = settings.savingFields.has("archiveRetentionDays");
  const saved = settings.state?.archiveRetentionDays ?? null;
  const [mode, setMode] = useState<RetentionMode>(() => retentionModeOf(saved));
  const [customText, setCustomText] = useState<string>(() => (saved !== null && !RETENTION_PRESET_NUMBERS.has(saved) ? String(saved) : "14"));
  const [confirmImmediate, setConfirmImmediate] = useState(false);
  const [result, setResult] = useState<"saved" | "failed" | null>(null);
  // 확인하지 못한 저장 뒤의 불확실 — 실패한 PUT은 서버에 기록됐을 수 있다. 이 필드의 PUT이 다음에
  // 성공할 때만 거둔다. 시트를 닫았다 열어 이 플래그가 사라져도, 재조회가 실패하거나 건너뛰어진 동안은
  // 스토어의 저장 실패(error)가 남아 같은 보수 표시를 잇는다(무관한 필드의 실패라도). 재조회가 성공해
  // error가 거둬졌다면 서버 값이 hydrate된 것이므로 정상 요약으로 돌아가도 된다.
  const [uncertainSave, setUncertainSave] = useState(false);
  const uncertain = uncertainSave || settings.error !== null;
  const toggleRef = useRef<HTMLButtonElement>(null);
  const panelElRef = useRef<HTMLDivElement>(null);
  const customInputRef = useRef<HTMLInputElement>(null);
  const restoreFocus = useRef(false);
  const titleId = useId();
  const panelId = useId();
  const customInputId = useId();
  const confirmId = useId();

  const savedRef = useRef(saved);
  savedRef.current = saved;
  // 열 때의 서버 값으로만 초안을 시작한다 — 열린 동안 다른 창의 저장이 초안을 덮지 않는다.
  useEffect(() => {
    if (!open) return;
    const initialMode = retentionModeOf(savedRef.current);
    setMode(initialMode);
    if (initialMode === "custom" && savedRef.current !== null) setCustomText(String(savedRef.current));
    setConfirmImmediate(false);
  }, [open]);

  // 패널이 닫히며(적용·취소·Esc) 그 안의 초점이 사라지면 「변경」 단추로 돌려보낸다.
  // 닫힘 모션 동안 DOM이 잠깐 남아 있으므로 패널 내부에 남은 초점도 즉시 되돌린다.
  // 시트의 레이아웃 효과가 BODY 초점을 줄로 옮기기 전에 자식인 여기서 먼저 잡는다.
  useLayoutEffect(() => {
    if (open) { restoreFocus.current = true; return; }
    if (!restoreFocus.current) return;
    restoreFocus.current = false;
    const doc = toggleRef.current?.ownerDocument;
    const active = doc?.activeElement;
    if (doc && (active === doc.body || !active?.isConnected || (active !== null && panelElRef.current?.contains(active)))) {
      toggleRef.current?.focus();
    }
  }, [open]);

  const parsed = parseRetentionDraft(mode, customText);
  const previewValue = open && parsed.valid ? parsed.days : undefined;
  useEffect(() => {
    onPreviewDaysChange?.(previewValue);
  }, [onPreviewDaysChange, previewValue]);

  const close = () => onOpenChange(false);
  const draftDays = parsed.valid ? parsed.days : null;
  // 불확실하면 같은 값(특히 꺼짐)도 다시 명시적으로 적용할 수 있어야 한다.
  const unchanged = parsed.valid && !uncertain && draftDays === saved;
  const now = Date.now();
  const expired = archiveLoaded && parsed.valid && draftDays !== null
    ? archivedAts.filter((at) => Number.isFinite(at) && at <= now && now - at >= draftDays * RETENTION_DAY_MS).length
    : 0;
  const unavailable = settings.state === null;
  const panelPresence = usePresence(open && !unavailable);
  const impactUnknown = !archiveLoaded && parsed.valid && draftDays !== null;
  const needsConfirm = archiveLoaded && parsed.valid && draftDays !== null && !unchanged && expired > 0;
  const applyBlocked = saving || unavailable || !parsed.valid || unchanged || impactUnknown || (needsConfirm && !confirmImmediate);

  const selectMode = (next: RetentionMode) => {
    setMode(next);
    setConfirmImmediate(false);
    setResult(null);
    if (next === "custom") {
      queueMicrotask(() => { customInputRef.current?.focus(); });
    }
  };

  const apply = async () => {
    if (applyBlocked) return;
    setResult(null);
    const ok = await setGlobalSettingsField("archiveRetentionDays", draftDays, machine);
    // 실패는 「저장 안 됨」이 아니다 — 서버가 기록한 뒤 응답만 잃었을 수 있다. 스토어의 되돌림을 믿지 않고
    // 서버 값을 다시 읽어 요약이 실제 정책을 말하게 한다. 재조회까지 실패하면 실패 안내만 남는다.
    if (!ok) { setUncertainSave(true); await loadGlobalSettings(undefined, machine); }
    else setUncertainSave(false);
    setResult(ok ? "saved" : "failed");
    if (ok) {
      setConfirmImmediate(false);
      close();
    }
  };

  const named = (text: string) => machineLabel ? `${machineLabel} · ${text}` : text;
  const summary = saving ? t("archive.retention.saving")
    : uncertain ? t("archive.retention.summaryUncertain")
    : saved === null ? t("archive.retention.summaryOff") : t("archive.retention.summaryOn", { days: saved });
  const currentValueText = saved === null ? t("archive.retention.off") : t("archive.retention.days", { days: saved });
  const isShort = !saving && !uncertain && saved !== null && saved <= 3;
  const isOn = !saving && !uncertain && saved !== null;
  const applyLabel = saving ? t("archive.retention.saving")
    : !parsed.valid ? t("archive.retention.apply")
    : draftDays === null ? t("archive.retention.applyOff")
    : needsConfirm ? t("archive.retention.applyImmediate", { days: draftDays, count: expired })
    : t("archive.retention.applyDays", { days: draftDays });

  return <section className={`archive-retention${open ? " is-open" : ""}`} data-settings-item="archive-retention" aria-labelledby={titleId}>
    <div className="archive-retention-row">
      {unavailable ? <span id={titleId} className="archive-retention-summary" aria-live="polite">{named(t("archive.retention.unavailable"))}</span> : (
        <button
          ref={toggleRef}
          type="button"
          className={`archive-retention-toggle${isOn ? " is-on" : ""}${isShort ? " is-short" : ""}${uncertain ? " is-uncertain" : ""}${open ? " is-open" : ""}`}
          aria-expanded={open}
          aria-controls={panelId}
          aria-disabled={saving || undefined}
          title={t("archive.retention.helpScope")}
          onClick={() => { if (!saving) { setResult(null); onOpenChange(!open); } }}
        >
          <span className="archive-retention-dot" aria-hidden="true" />
          <span id={titleId} className="archive-retention-summary" aria-live="polite">{named(summary)}</span>
          <span className="archive-retention-toggle-action">{t(open ? "archive.retention.close" : "archive.retention.change")}</span>
        </button>
      )}
      {children}
    </div>
    {result ? <p className={`archive-retention-result${result === "failed" ? " is-failed" : ""}`} role={result === "failed" ? "alert" : "status"}>
      {t(result === "failed" ? "archive.retention.failed" : "archive.retention.saved")}
    </p> : null}
    {panelPresence.mounted ? <div
      ref={panelElRef}
      id={panelId}
      className={`archive-retention-panel${panelPresence.closing ? " is-closing" : ""}`}
      data-motion-state={panelPresence.closing ? "closing" : "open"}
      inert={panelPresence.closing}
      onAnimationEnd={panelPresence.onAnimationEnd}
    >
      <div className="archive-retention-panel-head">
        <strong className="archive-retention-label">{t("archive.retention.label")} · {t("archive.retention.scopeAll")}</strong>
        <span className="archive-retention-current">{t("archive.retention.current", { value: currentValueText })}</span>
      </div>
      <div className="archive-retention-presets" role="group" aria-label={t("archive.retention.choiceAria")}>
        {RETENTION_PRESETS.map((choice) => {
          const pressed = mode === choice;
          const shortPreset = choice === "1" || choice === "3";
          const label = choice === "off" ? t("archive.retention.off")
            : choice === "custom" ? t("archive.retention.custom")
            : t("archive.retention.days", { days: choice });
          return <button
            key={choice}
            type="button"
            className={`archive-retention-chip${shortPreset ? " is-short" : ""}`}
            aria-pressed={pressed}
            disabled={saving}
            onClick={() => selectMode(choice)}
          >{label}</button>;
        })}
      </div>
      {mode === "custom" ? <div className="archive-retention-custom">
        <div className="archive-retention-custom-field">
          <input
            ref={customInputRef}
            id={customInputId}
            type="text"
            inputMode="numeric"
            className={`archive-retention-custom-input${!parsed.valid ? " is-invalid" : ""}`}
            value={customText}
            disabled={saving}
            aria-label={t("archive.retention.customInputAria")}
            aria-invalid={!parsed.valid || undefined}
            placeholder="14"
            onChange={(event) => { setCustomText(event.target.value); setConfirmImmediate(false); setResult(null); }}
          />
          <label htmlFor={customInputId} className="archive-retention-custom-suffix">{t("archive.retention.customSuffix")}</label>
        </div>
        <span className="archive-retention-custom-hint">{t("archive.retention.customHint")}</span>
        <div className="archive-retention-quick">
          {RETENTION_QUICK_EXAMPLES.map((days) => (
            <button
              key={days}
              type="button"
              className="archive-retention-quick-chip"
              disabled={saving}
              onClick={() => { setCustomText(String(days)); setConfirmImmediate(false); setResult(null); }}
            >{t("archive.retention.days", { days })}</button>
          ))}
        </div>
      </div> : null}
      {!parsed.valid ? (
        <div className="archive-retention-impact is-danger" role="alert">
          <strong>{t(parsed.errorKey)}</strong>
        </div>
      ) : draftDays === null ? (
        <div className="archive-retention-impact is-safe">
          <span>{t("archive.retention.impactOff")}</span>
        </div>
      ) : impactUnknown ? (
        <div className="archive-retention-impact is-warn" role="status">
          <span>{t("archive.retention.impactUnknown")}</span>
        </div>
      ) : expired > 0 ? (
        <div className="archive-retention-impact is-danger" role="status">
          <strong>{t("archive.retention.expiredTitle", { count: expired, total: archivedAts.length, days: draftDays })}</strong>
          <span>{t("archive.retention.expiredNow", { count: expired })}</span>
        </div>
      ) : (
        <div className="archive-retention-impact is-warn" role="status">
          <span>{t("archive.retention.impactSafe", { days: draftDays })}</span>
        </div>
      )}
      {needsConfirm ? (
        <label htmlFor={confirmId} className="archive-retention-confirm">
          <input
            id={confirmId}
            type="checkbox"
            checked={confirmImmediate}
            disabled={saving}
            onChange={(event) => setConfirmImmediate(event.target.checked)}
          />
          <span>{t("archive.retention.confirmImmediate", { count: expired })}</span>
        </label>
      ) : null}
      <ul className="archive-retention-help">
        <li className="is-warning">{t("archive.retention.helpPermanent")}</li>
        <li>{t("archive.retention.helpScope")}</li>
        <li>{t("archive.retention.helpAge")}</li>
        <li>{t("archive.retention.helpOff")}</li>
      </ul>
      <div className="archive-retention-actions">
        <button
          type="button"
          className={`archive-retention-apply${draftDays === null ? "" : " is-destructive"}`}
          aria-disabled={applyBlocked || undefined}
          onClick={() => { void apply(); }}
        >{applyLabel}</button>
        <button
          type="button"
          className="archive-retention-cancel"
          aria-disabled={saving || undefined}
          onClick={() => { if (!saving) { setResult(null); close(); } }}
        >{t("archive.retention.cancel")}</button>
      </div>
    </div> : null}
  </section>;
}

/** Console 조합 계층이 이름·순서·소유 Theater를 전달한다. 보관 항목의 소유자는 commodoreId다. */
export interface ArchiveContentDeps {
  readonly commodores: readonly {
    readonly commodoreId: string;
    readonly label: string;
    readonly theaters: readonly { readonly theaterId: string; readonly label: string }[];
  }[];
}

function ArchiveCommodoreAvatar({ id, label }: { readonly id: string; readonly label: string }) {
  return <CommodoreAvatar commodoreId={id} state="idle" size={18} label={label} decorative />;
}

const LOCALE_TAG: Readonly<Record<ConsoleLocale, string>> = { en: "en-US", ko: "ko-KR" };
/** 보관 항목 하나와 그것을 보관한 머신. 복원과 삭제는 이 머신으로 보낸다. */
interface ArchivedEntry {
  readonly server: ServerStore | null;
  readonly entry: ObjectiveDescription;
}
interface ArchiveCluster {
  readonly server: ServerStore | null;
  readonly rootId: string;
  readonly root: ObjectiveDescription;
  readonly members: readonly string[];
  readonly archivedAt: number;
}
/** 목표 id는 함대에서 하나뿐이라 여러 머신의 것을 한 목록에 섞어도 겹치지 않는다. */
function clustersOf(entries: readonly ArchivedEntry[]): readonly ArchiveCluster[] {
  return entries.map(({ server, entry: root }) => ({ server, rootId: root.objectiveRecord.id, root,
    members: (root.objectiveRecord.sessions ?? []).map((child) => readObjectiveLaunch(child).sessionName ?? child.id.slice(0, 8)),
    archivedAt: root.archivedAt ?? 0,
  })).sort((a, b) => b.archivedAt - a.archivedAt);
}
/** 고른 목표를 머신마다 나눈다. 요청 하나는 한 머신의 것만 싣는다. */
function byMachine(clusters: readonly ArchiveCluster[]): readonly { readonly server: ServerStore | null; readonly ids: readonly string[] }[] {
  const groups = new Map<ServerStore | null, string[]>();
  for (const { server, rootId } of clusters) groups.set(server, [...groups.get(server) ?? [], rootId]);
  return [...groups].map(([server, ids]) => ({ server, ids }));
}
/** 머신마다 저장된 자동 정리 기간. 스냅숏이 문자열이라 다른 설정이 바뀌어도 다시 그리지 않는다. */
function useRetentionDays(servers: readonly (ServerStore | null)[]): (server: ServerStore | null) => ArchiveRetentionDays {
  const read = () => JSON.stringify(servers.map((server) => getGlobalSettingsStoreState(server).state?.archiveRetentionDays ?? null));
  const days = JSON.parse(useSyncExternalStore(subscribeGlobalSettings, read, read)) as readonly ArchiveRetentionDays[];
  return (server) => days[servers.indexOf(server)] ?? null;
}
function dayKeyOf(at: number): string {
  const date = new Date(at);
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}
function isRecent(at: number, now: number): boolean {
  const yesterday = new Date(now); yesterday.setDate(yesterday.getDate() - 1);
  return dayKeyOf(at) === dayKeyOf(now) || dayKeyOf(at) === dayKeyOf(yesterday.getTime());
}
function ArchiveFilter({ label, value, options, onChange, summary, disabled }: {
  readonly label: string;
  readonly value: string;
  readonly options: readonly (SelectOption & { readonly ownerId?: string })[];
  readonly onChange: (value: string) => void;
  readonly summary: string;
  readonly disabled?: boolean;
}) {
  const select = useSelect({ value, options, onChange, disabled, compact: true });
  const selected = options.find((option) => option.value === value);
  return <div {...select.rootProps} className="fc-select fc-select--compact archive-sheet-filter">
    <button {...select.triggerProps} aria-label={label + " · " + (selected?.label ?? summary)} title={selected?.label}
      data-active={value !== options[0]?.value}>
      <span>{summary}</span><ChevronGlyph direction="down" className="fc-select__caret" />
    </button>
    <PopupPortal open={select.isOpen} mode="modal">
      <ul {...select.listboxProps} className={select.listboxProps.className + " archive-sheet-options"} aria-label={label}>
        {options.map((option, index) => <li key={option.value} {...select.getOptionProps(index)}>
          {option.ownerId ? <ArchiveCommodoreAvatar id={option.ownerId} label={option.label} /> : null}
          <span>{option.label}</span><MenuCheckGlyph className="fc-select__check" size={14} />
        </li>)}
      </ul>
    </PopupPortal>
  </div>;
}

function ArchiveMore({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const id = useId();
  usePopupDismiss({
    open, surfaceRef: surface, anchorRefs: [trigger], outsidePolicy: "topmost",
    onDismiss: (reason) => {
      setOpen(false);
      if (reason === "escape") trigger.current?.focus();
    },
  });
  useLayoutEffect(() => {
    const menu = surface.current;
    if (!open || !menu) return;
    const bounds = menu.closest(".archive-sheet-body")?.getBoundingClientRect();
    const anchor = trigger.current?.getBoundingClientRect();
    if (bounds && anchor && bounds.bottom - anchor.bottom < menu.offsetHeight + 4) menu.classList.add("is-above");
    menu.querySelector("button")?.focus();
  }, [open]);

  return <div className="archive-sheet-more" onBlur={(event) => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }}>
    <button ref={trigger} className="archive-sheet-more-trigger" type="button" aria-label={t("archive.more", { title })}
      aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>
      <svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor" aria-hidden="true">
        <circle cx="4" cy="9" r="1.4" /><circle cx="9" cy="9" r="1.4" /><circle cx="14" cy="9" r="1.4" />
      </svg>
    </button>
    {open ? <div id={id} ref={surface} className="archive-sheet-more-panel">{children}</div> : null}
  </div>;
}

function Highlight({ text, query }: { readonly text: string; readonly query: string }) {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return <>{text}</>;
  const lower = text.toLocaleLowerCase();
  const parts = [];
  let start = 0;
  let index = lower.indexOf(needle);
  while (index >= 0) {
    parts.push(text.slice(start, index), <mark key={index}>{text.slice(index, index + needle.length)}</mark>);
    start = index + needle.length;
    index = lower.indexOf(needle, start);
  }
  parts.push(text.slice(start));
  return <>{parts}</>;
}

export function ArchiveContent({ deps, onClose }: { readonly deps: ArchiveContentDeps; readonly onClose?: () => void }) {
  const dismiss = onClose ?? closeSettingsModal;
  const t = useT();
  const locale = useConsoleLocale();
  const archives = useFleetArchives();
  const servers = useMemo(() => archives.map(({ server }) => server), [archives]);
  const manyMachines = servers.length > 1;
  const savedRetention = useRetentionDays(servers);
  const panelRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [target, setTarget] = useState(() => getSettingsSurfaceIntent().archiveTarget);
  const [query, setQuery] = useState(target?.title ?? "");
  const [scope, setScope] = useState("");
  const batchRestoreRef = useRef<HTMLButtonElement>(null);
  const [ageFilter, setAgeFilter] = useState<AgeFilter>("all");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const anchorRef = useRef<string | null>(null);
  const [batchArmed, setBatchArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  // 복원 기록은 열린 시트 수명만 가진다. 원본 위치·날짜를 보존하고 다시 열면 사라진다.
  const [restored, setRestored] = useState<readonly ArchivedEntry[]>([]);
  const [notice, setNotice] = useState<CoreMessageKey | null>(null);
  // 자동 정리 기간은 머신마다 따로다. 한 번에 하나만 펼치고, 미리 보기는 그 머신의 줄에만 비친다.
  const [retentionMachine, setRetentionMachine] = useState<{ readonly server: ServerStore | null } | null>(null);
  useSettingsRevealKey("archive-retention", () => setRetentionMachine({ server: servers[0] ?? null }));
  const [previewRetentionDays, setPreviewRetentionDays] = useState<ArchiveRetentionDays | undefined>(undefined);
  const [clock, setClock] = useState(Date.now());
  // 확정 응답의 영수증 — 뒤따르는 목록 새로고침이 실패해도 유예 동안 되돌리기를 보여 준다.
  // 만료는 서버 시각 대신 받은 순간부터의 유예로 잰다(기기 시계 차이로 바로 사라지지 않게).
  const [receipts, setReceipts] = useState<readonly { readonly batch: ObjectivePendingPurge; readonly until: number }[]>([]);
  const focusRequest = useRef<{ id: string; index: number; kind: "next" | "restore" | "undo" } | null>(null);
  const lastFocused = useRef<{ id: string; index: number } | null>(null);

  const retentionOf = (server: ServerStore | null): ArchiveRetentionDays =>
    retentionMachine?.server === server && previewRetentionDays !== undefined ? previewRetentionDays : savedRetention(server);
  const retentionOn = servers.some((server) => retentionOf(server) !== null);

  // 제공자 계약은 Theater만 안다. 사령관 소유권으로 추정하지 않고 별도의 「기타 보관」에 둔다.
  const theaterIds = [...new Set([...deps.commodores.flatMap((owner) => owner.theaters.map((theater) => theater.theaterId))])];
  const archiveSections = useArchiveSections(query, theaterIds);
  const other = archiveSections.filter((entry) => entry.count > 0);
  const sections = scope === "" || scope === "other" ? other : [];
  const restoredIds = new Set(restored.map(({ entry }) => entry.objectiveRecord.id));
  const entries: readonly ArchivedEntry[] = [
    ...archives.flatMap(({ server, archive }) => (archive.snapshot?.entries ?? []).filter((entry) => !restoredIds.has(entry.objectiveRecord.id)).map((entry) => ({ server, entry }))),
    ...restored,
  ];
  const allClusters = clustersOf(entries);
  const owners = [...deps.commodores];
  // 목록과 보관 스냅숏의 갱신 순서가 달라도 항목을 숨기거나 Theater에 소유권을 넘기지 않는다.
  for (const { root } of allClusters) {
    const id = root.objectiveRecord.commodoreId;
    if (!owners.some((owner) => owner.commodoreId === id)) owners.push({ commodoreId: id, label: t("archive.unknownCommodore", { id: id.slice(0, 8) }), theaters: [] });
  }
  const ownerOf = (cluster: ArchiveCluster) => owners.find((owner) => owner.commodoreId === cluster.root.objectiveRecord.commodoreId);
  const theaterLabelOf = (cluster: ArchiveCluster) => ownerOf(cluster)?.theaters.find((theater) => theater.theaterId === cluster.root.objectiveRecord.theaterId)?.label;
  const pendingOf = (id: string) => archives.flatMap(({ archive }) => archive.snapshot?.pendingPurges ?? []).find((batch) => batch.objectiveIds.includes(id))
    ?? receipts.find((entry) => entry.until > clock && entry.batch.objectiveIds.includes(id))?.batch;

  const matchesText = (cluster: ArchiveCluster) => {
    const node = cluster.root.objectiveRecord;
    if (target) return node.id === target.id;
    const haystack = [node.title, ownerOf(cluster)?.label, theaterLabelOf(cluster), manyMachines && cluster.server ? machineLabelOf(cluster.server) : null, ...cluster.members].filter(Boolean).join(" ");
    return haystack.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
  };
  // 유예·복원 후에도 같은 위치에서 되돌리기·열기를 제공한다. 선택 대상에서만 제외한다.
  const matchesAge = (cluster: ArchiveCluster) => {
    if (ageFilter === "all") return true;
    if (ageFilter === "old30") return cluster.archivedAt < clock - 30 * RETENTION_DAY_MS;
    if (ageFilter === "expiring") return expiryBadgeOf(cluster.archivedAt, clock, retentionOf(cluster.server)) !== null;
    return true;
  };
  const matches = (cluster: ArchiveCluster) => matchesText(cluster) && matchesAge(cluster);

  const groups = owners.map((owner) => {
    const owned = allClusters.filter((cluster) => cluster.root.objectiveRecord.commodoreId === owner.commodoreId);
    const matching = owned.filter(matches);
    return { owner, clusters: matching, total: owned.filter((cluster) => !restoredIds.has(cluster.rootId)).length,
      count: matching.filter((cluster) => !restoredIds.has(cluster.rootId)).length,
      showTheater: new Set([...owner.theaters.map((theater) => theater.theaterId), ...owned.map((cluster) => cluster.root.objectiveRecord.theaterId)]).size > 1 };
  });
  const visibleGroups = groups.filter(({ owner, clusters }) => (!scope || owner.commodoreId === scope) && clusters.length > 0);
  // 선택 범위와 초점 인덱스는 화면의 사령관·날짜 순서를 그대로 따른다.
  const clusters = visibleGroups.flatMap((group) => group.clusters);
  const scopedGroups = groups.filter(({ owner }) => !scope || owner.commodoreId === scope);
  const total = scopedGroups.reduce((sum, group) => sum + group.total, 0);
  const matchingCount = scopedGroups.reduce((sum, group) => sum + group.count, 0);
  const allMatchingCount = groups.reduce((sum, group) => sum + group.count, 0);
  const selectable = clusters.filter((cluster) => !restoredIds.has(cluster.rootId) && !pendingOf(cluster.rootId));
  const selectedClusters = selectable.filter((cluster) => selected.has(cluster.rootId));
  const selectedIds = selectedClusters.map((cluster) => cluster.rootId);
  const scopedActive = allClusters.filter((cluster) => (!scope || cluster.root.objectiveRecord.commodoreId === scope)
    && !restoredIds.has(cluster.rootId) && !pendingOf(cluster.rootId) && matchesText(cluster));
  const old = scopedActive.filter((cluster) => cluster.archivedAt < clock - 30 * RETENTION_DAY_MS);
  const expiringCount = !retentionOn ? 0 : scopedActive.filter((cluster) => expiryBadgeOf(cluster.archivedAt, clock, retentionOf(cluster.server)) !== null).length;
  const selectedOwners = groups.map((group) => ({ label: group.owner.label, count: group.clusters.filter((cluster) => selectedIds.includes(cluster.rootId)).length })).filter((group) => group.count > 0);
  // 자동 정리는 화면의 검색·범위와 무관하게 그 머신의 모든 보관 루트가 대상이다(삭제 보류 중인 묶음은 서버도 건너뛴다).
  const retentionTargets = (snapshot: ObjectiveArchiveSnapshot | null) => (snapshot?.entries ?? [])
    .filter((entry) => !restoredIds.has(entry.objectiveRecord.id) && !pendingOf(entry.objectiveRecord.id)).map((entry) => entry.archivedAt ?? Number.NaN);
  const anyPending = archives.some(({ archive }) => archive.snapshot?.pendingPurges?.length);
  const loading = archives.some(({ archive }) => archive.loading && archive.snapshot === null);
  const failed = archives.some(({ archive }) => archive.error && archive.snapshot === null);
  const refreshError = archives.some(({ archive }) => archive.error);

  useEffect(() => {
    const offs = servers.map(observeArchiveSection);
    return () => { for (const off of offs) off(); };
  }, [servers.map((server) => server?.id ?? "").join("\n")]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (ageFilter === "expiring" && !retentionOn) setAgeFilter("all");
  }, [ageFilter, retentionOn]);
  useEffect(() => {
    if (!anyPending && !receipts.length) return;
    setClock(Date.now());
    const timer = setInterval(() => {
      const now = Date.now();
      setClock(now);
      setReceipts((previous) => previous.some((entry) => entry.until <= now) ? previous.filter((entry) => entry.until > now) : previous);
    }, 1000);
    return () => clearInterval(timer);
  }, [anyPending, receipts.length]);
  // 스냅숏·다른 창의 변경으로 사라진 줄의 초점도 삭제 단추로 보내지 않는다.
  useLayoutEffect(() => {
    let request = focusRequest.current;
    if (!request && panelRef.current?.ownerDocument.activeElement === panelRef.current?.ownerDocument.body && lastFocused.current) request = { ...lastFocused.current, kind: "next" };
    if (!request || (busy && request.kind === "next")) return;
    const rows = [...(panelRef.current?.querySelectorAll<HTMLElement>(".archive-sheet-item") ?? [])];
    const row = rows.find((item) => item.dataset.objectiveId === request!.id);
    let target: HTMLElement | null = null;
    if (request.kind !== "next") target = row?.querySelector<HTMLElement>(request.kind === "undo" ? ".archive-sheet-undo" : ".archive-sheet-restore") ?? null;
    if (request.kind !== "next" && row && !target && !refreshError) return;
    if (!target) {
      const next = rows.slice(request.index + (row ? 1 : 0)).find((item) => item.querySelector(".archive-sheet-restore:not([aria-disabled])"));
      const previous = rows.slice(0, request.index).reverse().find((item) => item.querySelector(".archive-sheet-restore:not([aria-disabled])"));
      target = (next ?? previous)?.querySelector<HTMLElement>(".archive-sheet-restore") ?? searchRef.current ?? panelRef.current;
    }
    target?.focus();
    focusRequest.current = null;
  });
  const clearSelection = () => { setSelected(new Set()); anchorRef.current = null; setBatchArmed(false); };
  const changeQuery = (value: string) => { setTarget(undefined); setQuery(value); clearSelection(); };
  const changeScope = (value: string) => {
    setScope(value);
    if (value === "other") setAgeFilter("all");
    clearSelection();
  };
  const changeAgeFilter = (value: AgeFilter) => { setAgeFilter(value); clearSelection(); };
  const sectionEscape = useContext(SettingsSectionEscape);
  const escape = () => {
    if (batchArmed) setBatchArmed(false);
    else if (retentionMachine) setRetentionMachine(null);
    else if (selectedIds.length) clearSelection();
    else if (query) { changeQuery(""); searchRef.current?.focus(); }
    else if (ageFilter !== "all") changeAgeFilter("all");
    else if (scope) changeScope("");
    else return false;
    return true;
  };
  useLayoutEffect(() => {
    if (!sectionEscape) return;
    sectionEscape.current = escape;
    return () => { sectionEscape.current = null; };
  });
  const select = (id: string, extend: boolean) => {
    if (busyRef.current) return;
    setBatchArmed(false);
    const ids = selectable.map((cluster) => cluster.rootId);
    if (!ids.includes(id)) return;
    const next = new Set(selectedIds);
    const anchor = anchorRef.current ? ids.indexOf(anchorRef.current) : -1;
    if (extend && anchor >= 0) {
      const end = ids.indexOf(id);
      for (const candidate of ids.slice(Math.min(anchor, end), Math.max(anchor, end) + 1)) next.add(candidate);
    } else {
      if (next.has(id)) next.delete(id); else next.add(id);
      anchorRef.current = id;
    }
    setSelected(next);
  };
  const open = ({ rootId, server }: ArchiveCluster) => {
    if (!openRestoredObjective(rootId, server)) { setNotice("archive.notice.restoreFailed"); return; }
    dismiss();
  };
  const restore = async (targets: readonly ArchiveCluster[]) => {
    if (busyRef.current || !targets[0]) return;
    busyRef.current = true; setBusy(true); setBatchArmed(false); setNotice(null);
    const first = targets[0].rootId;
    const index = clusters.findIndex((cluster) => cluster.rootId === first);
    const failures: unknown[] = [];
    // 한 머신이 거절해도 다른 머신의 것은 복원한다.
    const machines = await Promise.all(byMachine(targets).map(async ({ server, ids }) => {
      try {
        const result = ids.length === 1
          ? await restoreObjectiveCluster(ids[0]!, undefined, server)
          : await restoreArchivedObjectiveRecords(await previewObjectiveBatch(ids, undefined, server), undefined, server);
        if (server) hydrateServerObjectiveRecords(server, [...getServerConsoleState(server).objectiveRecords.filter((node) => !ids.includes(node.id)), ...result.objectiveRecords]);
        return { server, ids };
      } catch (error) {
        failures.push(error);
        return { server, ids: [] };
      }
    }));
    const done = new Set(machines.flatMap(({ ids }) => ids));
    if (done.size > 0) {
      setRestored((previous) => [...previous, ...entries.filter(({ entry }) => done.has(entry.objectiveRecord.id))]);
      clearSelection();
      focusRequest.current = { id: first, index, kind: "next" };
    }
    if (failures.length > 0) {
      setNotice(failures.some((error) => error instanceof ApiError && error.message === "restore_parent_missing") ? "archive.notice.restoreParentMissing" : "archive.notice.restoreFailed");
    }
    await Promise.all(machines.map(async ({ server, ids }) => {
      if (server && ids.length > 0) await fetchObjectiveRecords(null, undefined, server).then((records) => hydrateServerObjectiveRecords(server, records)).catch(() => {});
      await refreshObjectiveArchive(server);
    }));
    busyRef.current = false; setBusy(false);
  };
  const purged = async (id: string, results: readonly MachinePurge[]) => {
    const until = Date.now() + OBJECTIVE_PURGE_GRACE_MS;
    const batches = results.flatMap(({ result }) => receiptOf(result) ?? []);
    setReceipts((previous) => [...previous.filter((entry) => !batches.some((batch) => batch.purgeId === entry.batch.purgeId)), ...batches.map((batch) => ({ batch, until }))]);
    if (results.some(({ failed }) => failed)) setNotice("archive.notice.purgeFailed");
    clearSelection();
    focusRequest.current = { id, index: clusters.findIndex((cluster) => cluster.rootId === id), kind: "undo" };
    await Promise.all(results.map(({ server }) => refreshObjectiveArchive(server)));
  };
  const undo = async (batch: ObjectivePendingPurge, { rootId: id, server }: ArchiveCluster) => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setBatchArmed(false);
    try {
      await undoObjectivePurge(batch.purgeId, undefined, server);
      setReceipts((previous) => previous.filter((entry) => entry.batch.purgeId !== batch.purgeId));
      focusRequest.current = { id, index: clusters.findIndex((cluster) => cluster.rootId === id), kind: "restore" };
      await refreshObjectiveArchive(server);
    } catch {
      setNotice("archive.notice.undoFailed"); void refreshObjectiveArchive(server);
    }
    finally { busyRef.current = false; setBusy(false); }
  };
  /** 삭제 확정에 쓰는 요청 — 머신마다 나눠 미리 보고, 그 판 그대로일 때만 각 머신에 지우게 한다. */
  const purgeOf = (targets: readonly ArchiveCluster[]) => {
    const groups = byMachine(targets);
    const revisionOf = (server: ServerStore | null) => archives.find((item) => item.server === server)?.archive.revision ?? -1;
    return {
      currentRevision: revisionKey(groups.map(({ server }) => revisionOf(server))),
      preview: async () => {
        const confirmations = await Promise.all(groups.map(async ({ server, ids }) => ({
          server, confirmation: ids.length === 1 ? await previewObjectivePurge(ids[0]!, undefined, server) : await previewObjectiveBatch(ids, undefined, server),
        })));
        return { revision: revisionKey(confirmations.map(({ confirmation }) => confirmation.revision)), confirmations };
      },
      purge: async ({ confirmations }: { readonly confirmations: readonly { readonly server: ServerStore | null; readonly confirmation: ObjectivePurgeConfirmation }[] }): Promise<readonly MachinePurge[]> => {
        const settled = await Promise.allSettled(confirmations.map(({ server, confirmation }) => purgeArchivedObjectiveRecords(confirmation, undefined, server)));
        const failure = settled.find((item) => item.status === "rejected");
        // 모두 거절됐을 때만 실패다. 일부만 지웠으면 지운 것의 되돌리기를 세우고 실패를 함께 알린다.
        if (failure && settled.every((item) => item.status === "rejected")) throw failure.reason;
        return settled.map((item, index) => ({ server: confirmations[index]!.server, failed: item.status === "rejected", result: item.status === "fulfilled" ? item.value : null }));
      },
      onRefused: (message: CoreMessageKey) => { setNotice(message); for (const { server } of groups) void refreshObjectiveArchive(server); },
    };
  };
  const selectAll = () => {
    if (busyRef.current) return;
    setBatchArmed(false);
    setSelected(new Set(selectable.map((cluster) => cluster.rootId)));
    anchorRef.current = null;
  };
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!sectionEscape && event.key === "Escape" && !event.nativeEvent.isComposing && escape()) {
      event.preventDefault(); event.stopPropagation(); return;
    }
    if (event.repeat && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); event.stopPropagation(); return; }
    const input = isDomElement(event.target) && !!event.target.closest("input, textarea, [contenteditable='true']");
    if (!input && event.key === "/") { event.preventDefault(); event.stopPropagation(); searchRef.current?.focus(); return; }
    if (!input && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") {
      event.preventDefault(); event.stopPropagation(); selectAll(); return;
    }
  };

  const hasFilter = query.trim().length > 0 || ageFilter !== "all";
  const countDisplay = hasFilter ? `${matchingCount} / ${total}` : String(total);
  const selectionOpen = selectedIds.length > 0;
  const selectionPresence = usePresence(selectionOpen);
  const selectionSummaryText = [t("archive.selected", { count: selectedIds.length }), ...selectedOwners.map((owner) => `${owner.label} ${owner.count}`)].join(" · ");
  const lastSelectionRef = useRef({ summary: selectionSummaryText, count: selectedIds.length });
  if (selectionOpen) {
    lastSelectionRef.current = { summary: selectionSummaryText, count: selectedIds.length };
  }
  const shownSelection = selectionOpen
    ? { summary: selectionSummaryText, count: selectedIds.length }
    : lastSelectionRef.current;

  const otherCount = other.reduce((sum, entry) => sum + entry.count, 0);
  const scopeOptions = [
    { value: "", label: t("archive.allCommodores") + " " + (allMatchingCount + otherCount) },
    ...groups.map(({ owner, count, total }) => ({
      value: owner.commodoreId, ownerId: owner.commodoreId, label: owner.label + " " + count, disabled: total === 0,
    })),
    ...(archiveSections.length || scope === "other" ? [{ value: "other", label: t("archive.otherArchives") + " " + otherCount }] : []),
  ];
  const ageOptions = [
    { value: "all", label: t("archive.filterAll") },
    ...(!retentionOn ? [] : [{ value: "expiring", label: t("archive.filterExpiring", { count: expiringCount }) }]),
    { value: "old30", label: t("archive.filterOld30", { count: old.length }) },
  ];
  const dateFormat = new Intl.DateTimeFormat(LOCALE_TAG[locale], { month: "short", day: "numeric", weekday: "short" });
  const fullDateFormat = new Intl.DateTimeFormat(LOCALE_TAG[locale], { year: "numeric", month: "short", day: "numeric", weekday: "short" });
  const timeFormat = new Intl.DateTimeFormat(LOCALE_TAG[locale], { hour: "numeric", minute: "2-digit" });

  return (
    <div ref={panelRef} className="archive-sheet" tabIndex={-1} onKeyDownCapture={handleKeyDown}>
      {archives.map(({ server, archive }, index) => <MachineScope key={server?.id ?? "unbound"} machine={server}>
        <ArchiveRetention
          open={retentionMachine !== null && retentionMachine.server === server}
          onOpenChange={(next) => { setPreviewRetentionDays(undefined); setRetentionMachine(next ? { server } : null); }}
          archivedAts={retentionTargets(archive.snapshot)}
          archiveLoaded={archive.snapshot !== null}
          onPreviewDaysChange={setPreviewRetentionDays}
        >
          {index === 0 && expiringCount > 0 ? <button type="button" className="archive-sheet-expiring" aria-pressed={ageFilter === "expiring"}
            onClick={() => changeAgeFilter(ageFilter === "expiring" ? "all" : "expiring")}>
            {t("archive.filterExpiring", { count: expiringCount })}
          </button> : null}
        </ArchiveRetention>
      </MachineScope>)}
      <div className="archive-sheet-toolbar" data-settings-item="archive-search">
        <div className="archive-sheet-tools">
          <div className="archive-sheet-search-box">
            <svg className="archive-sheet-search-icon" viewBox="0 0 16 16" aria-hidden="true">
              <circle cx="7" cy="7" r="4.8" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <path d="M10.8 10.8 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
            <input ref={searchRef} className="archive-sheet-search" value={query} onChange={(event) => changeQuery(event.target.value)} placeholder={t("archive.search")} aria-label={t("archive.search")} />
            {total > 0 && scope !== "other" ? <span className="archive-sheet-count">{countDisplay}</span> : null}
            {query ? (
              <button type="button" className="archive-sheet-search-clear" aria-label={t("archive.searchClear")} onClick={() => { changeQuery(""); searchRef.current?.focus(); }}>✕</button>
            ) : <kbd className="archive-sheet-search-kbd" aria-hidden="true">/</kbd>}
          </div>
          <ArchiveFilter label={t("archive.scope")} value={scope} options={scopeOptions} onChange={changeScope}
            summary={scope === "other" ? t("archive.otherArchives") : owners.find((owner) => owner.commodoreId === scope)?.label ?? t("archive.scope")} />
          <ArchiveFilter disabled={scope === "other"} label={t("archive.filterAria")} value={ageFilter} options={ageOptions}
            onChange={(value) => changeAgeFilter(value as AgeFilter)}
            summary={ageFilter === "all" ? t("archive.filterAria") : ageFilter === "expiring" ? t("archive.expiring") : t("archive.old")} />
        </div>
        {ageFilter === "old30" && selectable.length > 0 ? (
          <div className="archive-sheet-old">
            <span>{t("archive.oldCount", { count: selectable.length })}</span>
            <button type="button" aria-disabled={busy || undefined} onClick={selectAll}>{t("archive.clearOld")}</button>
          </div>
        ) : null}
      </div>
      {notice ? <p className="archive-sheet-notice" role="status">{t(notice)}</p> : null}
      <div className="archive-sheet-body">
        {clusters.length === 0 && sections.length === 0 ? <div className="archive-sheet-empty" role="status">
          {loading ? t("archive.loading") : failed ? t("archive.loadFailed") : query.trim() ?
            <p>{t("archive.noMatches", { query })}</p> : ageFilter !== "all" ?
            <p>{t("archive.noFilterMatches")}</p> : <><strong>{t("archive.emptyTitle")}</strong><p>{t("archive.emptyGuide")}</p><p>{t("archive.emptyDormant")}</p></>}
        </div> : null}
        <div>
          {visibleGroups.map(({ owner, clusters: ownedClusters, count, showTheater }) => <section key={owner.commodoreId} className="archive-sheet-commodore" aria-labelledby={`archive-sheet-owner-${owner.commodoreId}`}>
            <h3 id={`archive-sheet-owner-${owner.commodoreId}`} className="archive-sheet-commodore-head">
              <ArchiveCommodoreAvatar id={owner.commodoreId} label={owner.label} /><span>{owner.label}</span><span className="archive-sheet-section-count">{count}</span>
            </h3>
            {ownedClusters.map((cluster) => {
              const node = cluster.root.objectiveRecord;
              const archived = new Date(cluster.archivedAt);
              const date = archived.getFullYear() === new Date(clock).getFullYear() ? dateFormat : fullDateFormat;
              const day = isRecent(cluster.archivedAt, clock)
                ? t(dayKeyOf(cluster.archivedAt) === dayKeyOf(clock) ? "archive.day.today" : "archive.day.yesterday")
                : date.format(archived);
              const theaterLabel = showTheater ? theaterLabelOf(cluster) : null;
              const isRestored = restoredIds.has(cluster.rootId);
              const pending = pendingOf(cluster.rootId);
              const isSelected = selectedIds.includes(cluster.rootId);
              const badge = !isRestored && !pending ? expiryBadgeOf(cluster.archivedAt, clock, retentionOf(cluster.server)) : null;
              const willPurge = retentionMachine?.server === cluster.server && badge?.kind === "due";
              const index = clusters.indexOf(cluster);
              return <article key={cluster.rootId} data-objective-id={cluster.rootId} className={`archive-sheet-item${isSelected ? " is-selected" : ""}${isRestored ? " is-restored" : ""}${pending ? " is-pending" : ""}${willPurge ? " is-will-purge" : ""}`}
                aria-label={node.title} onFocus={() => { lastFocused.current = { id: cluster.rootId, index }; }}>
                <button type="button" className="archive-sheet-item-main" role="checkbox" aria-checked={isSelected}
                  aria-label={t("archive.selectItemAria", { title: node.title })} aria-describedby={"archive-meta-" + cluster.rootId}
                  disabled={isRestored || !!pending || busy}
                  onClick={(event) => select(cluster.rootId, event.shiftKey)}>
                  <span className="archive-sheet-check" aria-hidden="true">{isSelected ? "✓" : null}</span>
                  <span className="archive-sheet-item-title" title={node.title}><SwarmGlyph mode={cluster.root.executionMode} /><Highlight text={node.title} query={query} /></span>
                  <span className="archive-sheet-item-meta" id={"archive-meta-" + cluster.rootId}>
                    <time title={fullDateFormat.format(archived)}>{day} {timeFormat.format(archived)}</time>
                    <span title={cluster.members.join(", ")}>{t(cluster.members.length === 1 ? "archive.oneSession" : "archive.sessionCount", { count: cluster.members.length })}</span>
                    {theaterLabel ? <span><Highlight text={theaterLabel} query={query} /></span> : null}
                    <MachineChip server={cluster.server} lead />
                    {badge ? <span className={badge.kind === "due" ? "is-due" : "is-soon"}>{badge.kind === "due" ? t("archive.expiryDue") : t("archive.expiryHours", { hours: badge.hours })}</span> : null}
                  </span>
                </button>
                <div className="archive-sheet-actions">
                  {isSelected ? <button type="button" className="archive-sheet-skip" onClick={() => {
                    batchRestoreRef.current?.focus();
                  }}>{t("archive.selectionActions")}</button> : null}
                  {isRestored ? <><span>{t("archive.restored")}</span><span aria-hidden="true">·</span><button type="button" className="archive-sheet-open" onClick={() => open(cluster)}>{t("archive.open")}</button></> : pending ?
                    <><span>{t("archive.pending", { seconds: Math.max(0, Math.ceil((pending.purgeAt - clock) / 1000)) })}</span><button type="button" className="archive-sheet-undo" aria-disabled={busy || undefined} onClick={() => { void undo(pending, cluster); }}>{t("archive.undo")}{pending.objectiveIds.length > 1 ? ` (${pending.objectiveIds.length})` : ""}</button></> :
                    <><button type="button" className="archive-sheet-restore" aria-disabled={busy || undefined} onClick={() => { void restore([cluster]); }}>{t("archive.restore")}</button>
                      <ArchiveMore title={node.title}>
                        <ArchivePurgeButton title={node.title} {...purgeOf([cluster])} disabled={busy}
                          onStart={() => setNotice(null)} onPurged={(result) => { void purged(cluster.rootId, result); }} />
                      </ArchiveMore></>}
                </div>
              </article>;
            })}
          </section>)}
        </div>
        {sections.length > 0 ? <section className="archive-sheet-other-archives" aria-labelledby="archive-sheet-other-title">
          <h3 id="archive-sheet-other-title" className="archive-sheet-section-head">{t("archive.otherArchives")}</h3>
          {sections.map(({ section, count }) => <section key={section.id} className="archive-sheet-section" aria-labelledby={`archive-sheet-section-${section.id}`} data-archive-section={section.id}>
            <h4 id={`archive-sheet-section-${section.id}`} className="archive-sheet-section-head"><span>{section.title(locale)}</span><span className="archive-sheet-section-count">{count}</span></h4>
            <div className="archive-sheet-section-body">{theaterIds.filter((id) => section.count(id, query) > 0).map((id) => <div key={id}><p className="archive-sheet-plugin-theater">{deps.commodores.flatMap((owner) => owner.theaters).find((theater) => theater.theaterId === id)?.label}</p>{section.render({ language: locale, theaterId: id, query, close: dismiss })}</div>)}</div>
          </section>)}
        </section> : null}
      </div>
      {selectionPresence.mounted ? <footer
        className={`archive-sheet-selection${selectionPresence.closing ? " is-closing" : ""}`}
        data-motion-state={selectionPresence.closing ? "closing" : "open"}
        inert={selectionPresence.closing}
        onAnimationEnd={selectionPresence.onAnimationEnd}
      >
        <span className="archive-sheet-selection-summary" role="status">{shownSelection.summary}</span>
        {ageFilter !== "old30" && shownSelection.count < selectable.length ? (
          <button type="button" className="archive-sheet-deselect" onClick={() => { selectAll(); batchRestoreRef.current?.focus(); }}>{t("archive.selectAll")}</button>
        ) : null}
        <button ref={batchRestoreRef} type="button" className="archive-sheet-restore" aria-disabled={busy || selectionPresence.closing || undefined} onClick={() => { if (!selectionPresence.closing && selectedIds.length > 0) void restore(selectedClusters); }}>{t("archive.restoreAll")}</button>
        <ArchivePurgeButton title={t("archive.selected", { count: shownSelection.count })} {...purgeOf(selectedClusters)}
          armed={batchArmed} onArm={() => setBatchArmed(true)} onDisarm={() => setBatchArmed(false)} armedLabel={t("archive.purgeBatchArmed", { count: shownSelection.count })} disabled={busy || selectionPresence.closing}
          onStart={() => setNotice(null)} onPurged={(result) => { if (selectedIds[0]) void purged(selectedIds[0], result); }} />
        <button type="button" className="archive-sheet-deselect" onClick={() => { if (!selectionPresence.closing) clearSelection(); }}>{t("archive.deselect")}</button>
      </footer> : null}
    </div>
  );
}

interface MachinePurge {
  readonly server: ServerStore | null;
  readonly failed: boolean;
  readonly result: ObjectivePurgeResult | null;
}

/** 여러 머신의 보관함 판을 하나로 견준다. 아직 모르는 판이 있으면 null이다. */
const revisionKey = (revisions: readonly number[]): string | null => revisions.some((revision) => revision < 0) ? null : revisions.join(",");

/** 확정 응답에 보류 영수증이 있으면 꺼낸다. */
function receiptOf(result: unknown): ObjectivePendingPurge | null {
  if (!result || typeof result !== "object") return null;
  const { purgeId, purgeAt, objectiveIds } = result as Partial<ObjectivePurgeResult>;
  return typeof purgeId === "string" && typeof purgeAt === "number" && Array.isArray(objectiveIds) ? { purgeId, purgeAt, objectiveIds } : null;
}

/** 두 번 눌러 확정하며, 첫 누름의 revision과 서버가 preview한 대상 집합을 끝까지 검증한다. */
export function ArchivePurgeButton<C extends { readonly revision: string | number | null }, R>({ title, currentRevision, preview, purge, onStart, onRefused, onPurged, armed, onArm, onDisarm, armedLabel, disabled }: {
  readonly title: string;
  /** 아직 모르면 null이다. */
  readonly currentRevision: C["revision"] | null;
  readonly preview: () => Promise<C>;
  readonly purge: (confirmation: C) => Promise<R>;
  readonly onStart: () => void;
  readonly onRefused: (notice: CoreMessageKey) => void;
  readonly onPurged: (result: R) => void;
  readonly armed?: boolean;
  readonly onArm?: () => void;
  readonly onDisarm?: () => void;
  readonly armedLabel?: string;
  readonly disabled?: boolean;
}) {
  const t = useT();
  const [localArmed, setLocalArmed] = useState(false);
  const isArmed = armed ?? localArmed;
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const armedAt = useRef(0);
  const armRevision = useRef(currentRevision);
  const revisionRef = useRef(currentRevision); revisionRef.current = currentRevision;
  const disarmRef = useRef(onDisarm); disarmRef.current = onDisarm;
  const disarm = () => { setLocalArmed(false); disarmRef.current?.(); };
  useEffect(() => {
    if (!isArmed) return;
    const timer = setTimeout(() => { setLocalArmed(false); disarmRef.current?.(); }, 3000);
    return () => clearTimeout(timer);
  }, [isArmed]);
  const run = async () => {
    if (busyRef.current || disabled) return;
    if (!isArmed || Date.now() - armedAt.current >= 3000) {
      armedAt.current = Date.now(); armRevision.current = currentRevision;
      setLocalArmed(true); onArm?.(); return;
    }
    disarm(); busyRef.current = true; setBusy(true); onStart();
    let notice: CoreMessageKey | null = null;
    let done: { readonly result: R } | null = null;
    try {
      const confirmation = await preview();
      if ((revisionRef.current !== null && revisionRef.current !== confirmation.revision) || armRevision.current !== confirmation.revision) notice = "archive.notice.purgeStale";
      else done = { result: await purge(confirmation) };
    } catch (error) {
      notice = error instanceof ApiError && error.message === "archive_revision_conflict" ? "archive.notice.purgeStale" : "archive.notice.purgeFailed";
    }
    busyRef.current = false; setBusy(false);
    if (done) onPurged(done.result); else onRefused(notice ?? "archive.notice.purgeFailed");
  };
  return <button data-person-only="" type="button" onBlur={() => { if (isArmed) disarm(); }} className={`archive-sheet-purge${isArmed ? " is-armed" : ""}`} onClick={() => { void run(); }}
    onKeyDown={(event) => {
      if (event.repeat && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); event.stopPropagation(); }
      if (event.key === "Escape" && isArmed) { event.preventDefault(); event.stopPropagation(); disarm(); }
    }} aria-disabled={busy || disabled || undefined} aria-label={t(isArmed ? "archive.purgeArmedAria" : "archive.purgeAria", { title })} data-armed-label={armedLabel ?? t("archive.purgeArmed")}>
    <span>{isArmed ? armedLabel ?? t("archive.purgeArmed") : t("archive.purge")}</span>
  </button>;
}
