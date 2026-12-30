import { Fragment, useEffect, useMemo, useRef, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { canonicalModelId, findRosterRow, resolveRosterCoordinate, type ModelRoster } from "@fleet-console/protocol/features/models/shared/models";
import type { ObjectiveLaunchVariantRow } from "@fleet-console/protocol/features/objectives/shared/records/types";
import { meetsRoleThreshold, type ModelPoolRoleThresholds } from "@fleet-console/protocol/features/models/runtime/src/model-family";
import type { ConsoleLocale } from "@fleet-console/i18n";

import { LOCALE_STORAGE_KEY } from "../../../../core/client/src/runtime/screen-storage.js";
import { getOptionalScreenStorage } from "../../../../core/client/src/runtime/screen-runtime.js";
import { getT as getCommodoreT } from "../../../commodore/client/i18n/index.js";
import { effortWord, qualifying, RowIntelligence, rowLadder, rowScores, ScoreReadout, type RoleGuide } from "../../../commodore/client/commodore-intelligence.js";
import { resolveRowEffort } from "../../../execution/client/composer-primitives/effort-track.js";
import { useMachine } from "../../../../core/client/src/runtime/machine-scope.js";
import { loadSystemPromptSettings, useSystemPromptSettingsStore } from "../../../settings/client/execution-settings.js";
import { useDeviceDisplaySettingsStore } from "../../../settings/client/global-settings-store.js";
import { resolveConsoleLanguage } from "../../../updates/client/whatsnew-i18n.js";
import { compareModelProviders } from "../model-provider-order.js";
import { launchProviderFromGroupId, launchProviderFromModelId, launchProviderGlyph, removedLaunchProviderName, type LaunchProviderGlyphId } from "./launch-provider-glyphs.js";

/**
 * 모델·강도·속도 좌표 목록 — 사령관/지휘관 설정 팝오버와 목표 상세 지휘관/구성원 선택기가 공유하는 단일 목록 컴포넌트.
 *
 * 공급자 머리 아래 모델 행이 서고, 선택된 행 안에서 강도·속도 슬라이딩 트랙이 스프링으로 펼쳐진다.
 * 로스터 밖 저장값은 「꺼짐」(공급자가 사라졌으면 「공급자 제거됨」) 띠에 남고, 로스터가 비면 실행이 서는 폴백 좌표를 「폴백」으로 말한다.
 */

export type ModelCoordinateSpeedValue = "standard" | "fast" | "ultrafast";

export interface ModelCoordinateValue {
  readonly model?: string;
  readonly effort?: string;
  /** `speed`를 켠 선택기에서만 쓴다 — 속도 지원 모델에 고른 속도(일반 `standard`·Fast·Ultrafast). */
  readonly speed?: ModelCoordinateSpeedValue;
}

export interface ModelCoordinateDisplay {
  readonly shown: ModelCoordinateValue;
  readonly words: { readonly model: string; readonly effort: string };
  readonly provider: LaunchProviderGlyphId | null;
  readonly badge: string | null;
  readonly off: boolean;
  /** 저장값의 제거된 공급자 이름. 폴백을 표시할 때도 목록 띠에 남는다. */
  readonly removedProvider: string | null;
  /** 트리거가 꺼진 저장값 자체를 말하고 있는지(취소선). 로스터가 비어 폴백 좌표를 보일 때는 아니다. */
  readonly struck: boolean;
  /** 트리거의 hover 글 — 낱말과 표식을 「 · 」로 잇는다. */
  readonly title: string;
}

export interface ModelCoordinateExtra {
  readonly id: string;
  readonly label: string;
  readonly hint?: string;
  /** 낱말 앞 글리프(장식). 색·크기는 호출부 CSS가 진다. */
  readonly icon?: ReactNode;
  readonly active: boolean;
  readonly disabled?: boolean;
  /** 이 항목이 활성일 때 바로 아래에 서는 요약(예: 지휘관 라우팅 풀 요약). */
  readonly summary?: ReactNode;
  readonly onPick: () => void;
}

export interface ModelCoordinateListLabels {
  /** 강도 트랙의 접근 이름. */
  readonly effort: string;
  /** 강도가 정해지지 않았을 때의 낱말(「자동」). */
  readonly auto: string;
  readonly loading: string;
  /** 로스터가 비었을 때 목록에 서는 안내. */
  readonly empty?: string;
  /** 로스터 밖 저장값의 표식과 띠 머리(「꺼짐」). */
  readonly off?: string;
  /** 제거된 공급자의 표식과 띠 머리. */
  readonly providerRemoved?: string;
  readonly chooseAnotherModel?: string;
  /** 로스터가 비어 최후 폴백으로 설 때의 표식(「폴백」). */
  readonly fallback?: string;
}

export interface ModelCoordinateReset {
  readonly label: string;
  readonly description?: string;
  readonly onSelect: () => void;
}

export interface ModelCoordinateListProps {
  readonly roster: ModelRoster | null;
  readonly value: ModelCoordinateValue;
  readonly fallback?: ModelCoordinateValue;
  readonly labels: ModelCoordinateListLabels;
  readonly ariaLabel: string;
  /** `track`: 활성 행 안에서 강도 트랙을 펼친다. `none`: 모델만 고른다. */
  readonly effort?: "track" | "none";
  /** 「자동」(강도 비움) 슬롯을 강도 트랙 맨 앞에 세운다. */
  readonly autoEffort?: boolean;
  /** 속도 지원 모델에서 인라인 속도 트랙을 펼치고 선택 시 `speed`를 싣는다. */
  readonly speed?: boolean;
  /** 지금 값과 같은 좌표를 다시 골라도 알린다(구성원 칩의 사람 선택 확정). */
  readonly reconfirm?: boolean;
  /** 목록 맨 위의 선택 항목(예: 「라우팅」). 하나라도 active면 모델 행은 선택으로 서지 않는다. */
  readonly extras?: readonly ModelCoordinateExtra[];
  readonly extrasCaption?: string;
  /** 지능 점수 안내의 역할과 기준. null이면 추천 기준선 없이 그린다. */
  readonly guide?: RoleGuide | null;
  /** 「기본값 사용」 — 값이 바뀐 상태일 때만 넘긴다. */
  readonly reset?: ModelCoordinateReset;
  readonly onPick: (next: { readonly model?: string; readonly effort?: string; readonly speed?: ModelCoordinateSpeedValue }) => void;
}

/** 로스터 밖 id의 읽을 수 있는 이름 — 접두와 공급자 칸을 벗긴 뒤 다듬는다. */
export function prettyModelId(model: string): string {
  const id = canonicalModelId(model);
  const bare = id.includes("--") ? id.slice(id.lastIndexOf("--") + 2) : id;
  return bare.replace(/\[1m\]$/u, "-1M").split(/[-_]+/u).filter(Boolean)
    .map((token) => (/^(gpt|o\d|glm|qwen)/iu.test(token) ? token.toUpperCase() : token.charAt(0).toUpperCase() + token.slice(1))).join(" ");
}

/** 모델 id의 공급자 — 로스터에 있으면 그 띠, 없으면 id에서 읽는다. */
export function rosterProviderOf(roster: ModelRoster | null, model: string | undefined): LaunchProviderGlyphId | null {
  if (!model) return null;
  const row = findRosterRow(roster, model);
  const group = row ? roster?.find((candidate) => candidate.rows.includes(row)) : undefined;
  return (group ? launchProviderFromGroupId(group.id) : null) ?? launchProviderFromModelId(canonicalModelId(model));
}

/** 「Opus」·「HIGH」 — 트리거와 목록이 같은 낱말을 쓴다. 로스터에 없는 모델은 id를 다듬어 쓴다. */
export function rosterCoordinateWords(roster: ModelRoster | null, value: ModelCoordinateValue, autoLabel: string): { readonly model: string; readonly effort: string } {
  const row = value.model ? findRosterRow(roster, value.model) : null;
  const model = row?.label ?? (value.model ? prettyModelId(value.model) : "");
  // 강도를 받지 않는 모델(사다리가 없는 행)은 강도를 말하지 않는다 — 저장값에 남은 이전 강도는 실행에 실리지 않는다.
  if (row && (row.chips?.length ?? 0) === 0) return { model, effort: "" };
  const chip = row?.chips?.find((candidate) => candidate.id === value.effort);
  return {
    model,
    effort: chip?.label ?? (value.effort && value.effort !== "auto" ? value.effort.toUpperCase() : autoLabel),
  };
}

/**
 * 트리거가 말할 좌표와 표식. 값이 있으면 그 값(로스터 밖이면 「꺼짐」 — 다시 켜면 그대로 돌아온다), 없으면 기본 좌표.
 * 로스터가 비면 실행이 서는 최후 폴백 좌표를 「폴백」 표식과 함께 보인다(저장값은 목록의 꺼짐 띠에 남는다).
 */
export function modelCoordinateDisplay(
  roster: ModelRoster | null,
  value: ModelCoordinateValue,
  fallback: ModelCoordinateValue | undefined,
  labels: Pick<ModelCoordinateListLabels, "auto" | "off" | "fallback" | "providerRemoved">,
): ModelCoordinateDisplay {
  const stored = value.model ? value : null;
  const off = Boolean(stored?.model) && roster !== null && !findRosterRow(roster, stored!.model);
  const removedProvider = removedLaunchProviderName(stored?.model, off);
  let shown: ModelCoordinateValue = stored ?? { model: fallback?.model, effort: value.effort ?? fallback?.effort };
  let badge: string | null = off ? (removedProvider ? labels.providerRemoved : labels.off) ?? null : null;
  if (roster !== null && (!stored || roster.length === 0)) {
    const resolved = resolveRosterCoordinate(roster, stored ? { effort: stored.effort } : {}, { model: fallback?.model, effort: value.effort ?? fallback?.effort });
    shown = { model: resolved.model, ...(resolved.effort ? { effort: resolved.effort } : {}) };
    if (resolved.reason === "roster_empty") badge = labels.fallback ?? null;
  }
  const struck = off && shown === stored;
  // 제거된 공급자의 저장값은 그 강도로 다시 설 길이 없다 — 강도는 말하지 않고, 공급자 이름이 글리프 자리를 맡는다.
  const named = struck && removedProvider !== null;
  const plain = rosterCoordinateWords(roster, shown, labels.auto);
  const words = named ? { model: plain.model, effort: "" } : plain;
  return {
    shown,
    words,
    provider: rosterProviderOf(roster, shown.model),
    badge,
    off,
    removedProvider,
    struck,
    title: [named ? `${removedProvider} ${words.model}` : words.model, words.effort, badge].filter(Boolean).join(" · "),
  };
}

function subscribeOptionalDeviceLocale(listener: () => void): () => void {
  const storage = getOptionalScreenStorage();
  return storage ? storage.device.subscribe(LOCALE_STORAGE_KEY, listener) : () => {};
}

function getOptionalStoredDeviceLocale(): ConsoleLocale | null {
  const raw = getOptionalScreenStorage()?.device.get(LOCALE_STORAGE_KEY) ?? null;
  return raw === "en" || raw === "ko" ? raw : null;
}

/** `mountScreen` 바깥 단독 렌더(테스트 등)에서도 안전하게 Console 표시 언어를 읽는다. */
export function useCoordinateLocale(): ConsoleLocale {
  const deviceLocale = useSyncExternalStore(subscribeOptionalDeviceLocale, getOptionalStoredDeviceLocale, () => null);
  const displaySettings = useDeviceDisplaySettingsStore();
  if (deviceLocale !== null) return deviceLocale;
  return resolveConsoleLanguage(displaySettings.state?.language ?? "auto");
}

/** 모델 카탈로그의 역할 지능 기준값을 읽는다. 아직 읽지 않았고 `load`가 참이면 한 번 불러온다. */
export function useRoleThresholds(load = true): ModelPoolRoleThresholds | null {
  const machine = useMachine();
  const settings = useSystemPromptSettingsStore();
  const hasState = settings.state !== null;
  useEffect(() => {
    if (!load || hasState || getOptionalScreenStorage() === null) return;
    const controller = new AbortController();
    void loadSystemPromptSettings(controller.signal, machine).catch(() => {});
    return () => controller.abort();
  }, [load, hasState, machine]);
  return settings.state?.modelCatalog.roleThresholds ?? null;
}

function ProviderGlyph({ provider }: { readonly provider: LaunchProviderGlyphId | null }) {
  if (!provider) return null;
  return (
    <span className={`objective-launch-provider-glyph fc-coord-trigger-provider is-${provider}`} aria-hidden="true">
      {launchProviderGlyph(provider)}
    </span>
  );
}

function Check({ on, className = "" }: { readonly on: boolean; readonly className?: string }) {
  return <svg className={`commodore-composer-check${on ? " is-on" : ""}${className ? ` ${className}` : ""}`} viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-6.5" /></svg>;
}

export function ModelCoordinateList({
  roster,
  value,
  fallback,
  labels,
  ariaLabel,
  effort: effortMode = "track",
  autoEffort = false,
  speed: enableSpeed = false,
  reconfirm = false,
  extras,
  extrasCaption,
  guide = null,
  reset,
  onPick,
}: ModelCoordinateListProps) {
  const ct = getCommodoreT(useCoordinateLocale());
  const display = modelCoordinateDisplay(roster, value, fallback, labels);
  const extraActive = extras?.some((extra) => extra.active) ?? false;
  const activeModel = extraActive ? null : display.shown.model ?? null;
  // 아직 모델을 고르지 않은 자리(예: 구성원 「라우팅」)에서는 로스터 첫 칩의 폴백 강도를 빌리지 않는다.
  const effortNow = value.model ? (display.shown.effort ?? null) : (fallback?.effort ?? value.effort ?? null);

  // 속도를 켠 선택기에서 그 모델이 받는 속도 등급만 보인다 — 속도를 받지 않거나 꺼 둔 선택기에는 트랙이 서지 않는다.
  const speedSupported = (row: ObjectiveLaunchVariantRow) => enableSpeed && (row.fastSupported === true || row.ultrafastSupported === true);
  const speedForRow = (row: ObjectiveLaunchVariantRow): ModelCoordinateSpeedValue => {
    if (value.speed === "ultrafast" && row.ultrafastSupported === true) return "ultrafast";
    if ((value.speed === "fast" || value.speed === "ultrafast") && row.fastSupported === true) return "fast";
    return "standard";
  };

  const pickEffort = (row: ObjectiveLaunchVariantRow, nextEffort: string | null) => {
    const model = row.launch.model ?? row.id;
    onPick({
      model,
      ...(nextEffort ? { effort: nextEffort } : {}),
      ...(speedSupported(row) ? { speed: speedForRow(row) } : {}),
    });
  };

  const groups = useMemo(
    () => [...(roster ?? [])].sort((left, right) => compareModelProviders(launchProviderFromGroupId(left.id), launchProviderFromGroupId(right.id))),
    [roster],
  );

  const pickRow = (row: ObjectiveLaunchVariantRow) => {
    const model = row.launch.model ?? row.id;
    const isActive = !extraActive && activeModel !== null && !display.off && findRosterRow(roster, activeModel) === row;
    if (isActive && !reconfirm && effortMode !== "none") return;
    if (effortMode === "none") {
      onPick({ model });
      return;
    }
    const resolved = resolveRowEffort(row, effortNow) ?? undefined;
    onPick({
      model,
      ...(resolved ? { effort: resolved } : {}),
      ...(speedSupported(row) ? { speed: isActive ? speedForRow(row) : "standard" } : {}),
    });
  };

  const offRow = display.off && value.model ? { model: value.model, label: prettyModelId(value.model) } : null;

  return (
    <div className="commodore-composer-coord" role="radiogroup" aria-label={ariaLabel}>
      {extras?.map((extra) => (
        <Fragment key={extra.id}>
          <button
            type="button"
            role="radio"
            aria-checked={extra.active}
            disabled={extra.disabled}
            className={`commodore-composer-row is-extra${extra.active ? " is-active" : ""}`}
            onClick={() => { if (!extra.active) extra.onPick(); }}
          >
            {extra.icon ?? null}
            <span className="commodore-composer-row-label is-inline">
              <span className="commodore-composer-row-title">{extra.label}</span>
              {extra.hint ? <small>{extra.hint}</small> : null}
            </span>
            <Check on={extra.active} />
          </button>
          {extra.active && extra.summary ? extra.summary : null}
        </Fragment>
      ))}
      {extrasCaption ? <p className="commodore-composer-panel-note">{extrasCaption}</p> : null}
      {roster === null ? <p className="commodore-composer-panel-note">{labels.loading}</p> : null}
      {roster !== null && roster.length === 0 && labels.empty ? (
        <p className="roster-fallback-note">
          {labels.fallback ? <span className="roster-fallback-badge">{labels.fallback}</span> : null}
          <span className="roster-fallback-copy">{labels.empty}</span>
        </p>
      ) : null}
      {groups.map((group) => {
        const provider = launchProviderFromGroupId(group.id);
        return (
          <div key={group.id} className="commodore-composer-group">
            <p className="commodore-composer-group-caption">
              <ProviderGlyph provider={provider} />
              <span>{group.label}</span>
            </p>
            {group.rows.map((row) => {
              const model = row.launch.model ?? row.id;
              const rowProvider = provider ?? launchProviderFromModelId(model);
              const active = activeModel !== null && !display.off && findRosterRow(roster, activeModel) === row;
              const hasTrack = active && effortMode === "track" && (row.chips?.length ?? 0) > 0;
              const hasSpeed = active && effortMode === "track" && speedSupported(row);
              const recommended = effortMode === "track" && guide !== null && qualifying(rowScores(row), rowLadder(row), guide.threshold) !== null;
              const resolvedEffort = hasTrack ? resolveRowEffort(row, effortNow) : null;
              const showChoice = active && effortMode === "track" && (hasTrack || hasSpeed || guide !== null);
              return (
                <div
                  key={row.id}
                  className={`commodore-composer-row-line${active ? " is-active" : ""}${recommended ? " is-recommended" : ""}`}
                >
                  <button type="button" role="radio" aria-checked={active} className={`commodore-composer-row${active ? " is-active" : ""}${reconfirm && active ? " is-reconfirmable" : ""}`} onClick={() => pickRow(row)}>
                    {recommended ? <span className="commodore-rec-wash" aria-hidden="true" /> : null}
                    <span className="commodore-composer-row-head">
                      <Check on={active} className="commodore-composer-chosen-tick" />
                      <ProviderGlyph provider={rowProvider} />
                      <span className="commodore-composer-row-label" title={row.label}>{row.label}</span>
                    </span>
                    {effortMode === "track" ? <RowIntelligence t={ct} guide={guide} row={row} /> : null}
                  </button>
                  {effortMode === "track" ? (
                    <div className={`commodore-composer-fold${showChoice ? " is-open" : ""}`}>
                      <div className="commodore-composer-fold-inner">
                        {showChoice ? (
                          <div className="commodore-composer-choice">
                            {hasTrack ? (
                              <EffortSegment
                                row={row}
                                value={resolvedEffort}
                                auto={autoEffort ? labels.auto : null}
                                ariaLabel={labels.effort}
                                reconfirm={reconfirm}
                                qualifies={guide ? (level) => meetsRoleThreshold(rowScores(row)[level], guide.threshold) : null}
                                scoreTitle={guide ? (level) => {
                                  const score = rowScores(row)[level];
                                  return typeof score === "number" ? ct("commodore.intel.effortTitle", { effort: effortWord(level), n: score }) : ct("commodore.intel.effortTitleNone", { effort: effortWord(level) });
                                } : null}
                                onPick={(nextEffort) => pickEffort(row, nextEffort)}
                              />
                            ) : null}
                            {guide !== null || hasSpeed ? (
                              <div className="commodore-composer-reading">
                                {guide ? (
                                  <ScoreReadout
                                    t={ct}
                                    guide={guide}
                                    row={row}
                                    effort={resolvedEffort}
                                  />
                                ) : <span />}
                                {hasSpeed ? (
                                  <SpeedSegment
                                    t={ct}
                                    row={row}
                                    value={speedForRow(row)}
                                    onPick={(nextSpeed) => onPick({ model, ...(effortNow ? { effort: effortNow } : {}), speed: nextSpeed })}
                                  />
                                ) : null}
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        );
      })}
      {offRow ? (
        <div className="commodore-composer-group">
          <p className="commodore-composer-group-caption is-off">{display.removedProvider ? labels.providerRemoved : labels.off}</p>
          <div className="commodore-composer-row-line is-active">
            <span className="commodore-composer-row is-active is-off" aria-current="true">
              <span className="commodore-composer-row-head">
                <Check on className="commodore-composer-chosen-tick" />
                {display.removedProvider
                  ? <span className="fc-coord-provider-name">{display.removedProvider}</span>
                  : <ProviderGlyph provider={launchProviderFromModelId(offRow.model)} />}
                <span className="commodore-composer-row-label" title={offRow.label}>{offRow.label}</span>
              </span>
            </span>
          </div>
          {labels.chooseAnotherModel ? <p className="commodore-composer-panel-note">{labels.chooseAnotherModel}</p> : null}
        </div>
      ) : null}
      {reset ? (
        <div className="commodore-composer-reset-wrap">
          <button type="button" className="commodore-composer-row is-extra is-reset" onClick={reset.onSelect}>
            <span className="commodore-composer-row-label is-inline">
              <span className="commodore-composer-row-title">{reset.label}</span>
              {reset.description ? <small>{reset.description}</small> : null}
            </span>
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** 활성 행 안의 인라인 속도 세그먼트 — 일반·Fast·Ultrafast 중 지원 티어만 한 줄 균등 트랙으로 펼친다. */
function SpeedSegment({ t, row, value, onPick }: {
  readonly t: ReturnType<typeof getCommodoreT>;
  readonly row: ObjectiveLaunchVariantRow;
  readonly value: ModelCoordinateSpeedValue;
  readonly onPick: (next: ModelCoordinateSpeedValue) => void;
}) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const options: readonly { readonly id: ModelCoordinateSpeedValue; readonly label: string }[] = [
    { id: "standard", label: t("commodore.settings.speedStandard") },
    ...(row.fastSupported === true ? [{ id: "fast" as const, label: t("commodore.settings.fast") }] : []),
    ...(row.ultrafastSupported === true ? [{ id: "ultrafast" as const, label: t("commodore.settings.ultrafast") }] : []),
  ];
  const activeIndex = Math.max(0, options.findIndex((option) => option.id === value));
  const current = options[activeIndex]?.id ?? "standard";
  const choose = (speed: ModelCoordinateSpeedValue) => {
    if (speed === current) return;
    onPick(speed);
  };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const next = options[Math.min(options.length - 1, Math.max(0, activeIndex + (event.key === "ArrowRight" ? 1 : -1)))];
    if (!next) return;
    choose(next.id);
    listRef.current?.querySelector<HTMLButtonElement>(`[data-speed="${next.id}"]`)?.focus();
  };
  return (
    <div className="commodore-composer-speed-wrap">
      <small className="commodore-composer-speed-label">{t("commodore.pool.detailSpeed")}</small>
      <div
        ref={listRef}
        className={`commodore-composer-speed-track${options.length >= 3 ? " is-wide" : ""}`}
        role="radiogroup"
        aria-label={t("commodore.settings.speedAria")}
        onKeyDown={onKeyDown}
      >
        <span
          className="commodore-composer-indicator"
          style={{ width: `calc((100% - 6px) / ${options.length})`, transform: `translateX(${activeIndex * 100}%)` }}
          aria-hidden="true"
        />
        {options.map((option) => (
          <button
            key={option.id}
            type="button"
            role="radio"
            data-speed={option.id}
            aria-checked={option.id === current}
            tabIndex={option.id === current ? 0 : -1}
            onClick={() => choose(option.id)}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * 활성 행 안의 강도 세그먼트 — 행이 내놓는 강도 낱말(로스터 칩)을 균등폭 트랙에 세우고, 고른 칸으로 면 하나가 미끄러진다.
 * 방향키로 옮기며 고른다.
 */
function EffortSegment({ row, value, auto, ariaLabel, reconfirm = false, qualifies = null, scoreTitle = null, onPick }: {
  readonly row: ObjectiveLaunchVariantRow;
  readonly value: string | null;
  readonly auto: string | null;
  readonly ariaLabel: string;
  readonly reconfirm?: boolean;
  /** 지능 점수가 역할 기준에 닿는 강도 — 그 단 아래에 금빛 막대를 긋는다. */
  readonly qualifies?: ((effort: string) => boolean) | null;
  readonly scoreTitle?: ((effort: string) => string) | null;
  readonly onPick: (effort: string | null) => void;
}) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const options: readonly { readonly id: string | null; readonly label: string }[] = [
    ...(auto !== null ? [{ id: null, label: auto }] : []),
    ...(row.chips ?? []).map((chip) => ({ id: chip.id, label: chip.label })),
  ];
  const matchedIndex = options.findIndex((option) => option.id === value);
  const activeIndex = matchedIndex >= 0 ? matchedIndex : 0;
  const current = matchedIndex >= 0 ? value : (options[0]?.id ?? null);
  const choose = (effort: string | null) => {
    if (!reconfirm && effort === current) return;
    onPick(effort);
  };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const next = options[Math.min(options.length - 1, Math.max(0, activeIndex + (event.key === "ArrowRight" ? 1 : -1)))];
    if (!next) return;
    choose(next.id);
    listRef.current?.querySelector<HTMLButtonElement>(`[data-effort="${next.id ?? "auto"}"]`)?.focus();
  };
  return (
    <div ref={listRef} className="commodore-composer-effort" role="radiogroup" aria-label={ariaLabel} onKeyDown={onKeyDown}>
      {options.length > 0 ? (
        <span
          className="commodore-composer-indicator"
          style={{ width: `calc((100% - 6px) / ${options.length})`, transform: `translateX(${activeIndex * 100}%)` }}
          aria-hidden="true"
        />
      ) : null}
      {options.map((option) => (
        <button
          key={option.id ?? "auto"}
          type="button"
          role="radio"
          data-effort={option.id ?? "auto"}
          className={option.id !== null && qualifies?.(option.id) ? "is-qualified" : undefined}
          title={option.id !== null && scoreTitle ? scoreTitle(option.id) : undefined}
          aria-checked={option.id === current}
          tabIndex={option.id === current ? 0 : -1}
          onClick={() => choose(option.id)}
        >{option.label}</button>
      ))}
    </div>
  );
}
