import { SwarmGlyph } from "../../../objectives/client/swarm-glyph.js";
import type { ConsoleLocale } from "@fleet-console/i18n";
import { PopupPortal, usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { ChevronGlyph, MenuCheckGlyph, useSelect, type SelectOption } from "@fleet-console/ui/react";
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import type {
  WorldActorSpec,
  WorldDeliverableArtifactItem,
  WorldDeliverableEvidenceItem,
  WorldDeliverablePrItem,
  WorldOpenFollowupItem,
  WorldQuestBoardData,
  WorldTrophyFollowupBatchGroup,
  WorldTrophyHallSection,
  WorldTrophyObjectiveItem,
  WorldVillageSpec,
} from "../../shared/world-types.js";
import type {
  TheWorldClientDeps,
  WorldObjectiveDetailIntent,
  WorldObjectiveDetailSection,
  WorldSurfaceObjectiveDetailHandler,
} from "../deps.js";
import { playDistrictHover, playDistrictSelect } from "../engine/world-audio.js";
import { suspendTheWorld } from "../world-store.js";
import { WorldIcon } from "./world-icons.js";
import {
  classifyPrDisplayState,
  getPrDisplayStateLabel,
  getPrErrorReasonLabel,
  getSectionLabel,
  getTrophyHallT,
  type TrophyTranslate,
} from "./world-trophy-hall-i18n.js";
import "./world-trophy-hall.css";

export interface WorldTrophyHallProps {
  readonly data: WorldQuestBoardData;
  readonly actors: readonly WorldActorSpec[];
  readonly villages?: readonly WorldVillageSpec[] | undefined;
  readonly deps: TheWorldClientDeps;
  readonly initialCommodoreId?: string | null | undefined;
  readonly initialSection?: WorldTrophyHallSection | null | undefined;
  readonly onVisitCommodore: (actorId: string, objectiveId?: string | null) => void;
  readonly onOpenDialogue: (actorId: string) => void;
  readonly onInspectObjective: (commodoreActorId: string, objectiveId: string) => void;
  readonly onOpenObjectiveDetail?: WorldSurfaceObjectiveDetailHandler | undefined;
  readonly onWarpToVillage?: ((village: WorldVillageSpec) => void) | undefined;
  readonly onClose: () => void;
}

type TrophyOpenDetailFn = (params: {
  readonly objectiveId: string;
  readonly commodoreId?: string | null | undefined;
  readonly commodoreActorId?: string | null | undefined;
  readonly section?: WorldObjectiveDetailSection | undefined;
  readonly intent?: WorldObjectiveDetailIntent | undefined;
  readonly openerKey: string;
  readonly returnToWorld?: boolean | undefined;
}) => void;

interface FollowupActionState {
  readonly status: "idle" | "adopting" | "discarding" | "error";
  readonly error?: string | undefined;
}

interface CommodoreFilterOption {
  readonly id: string;
  readonly name: string;
  readonly actor: WorldActorSpec | null;
  readonly tone: WorldActorSpec["tone"];
  readonly count: number;
}

interface TheaterFilterOption {
  readonly id: string;
  readonly label: string;
  readonly count: number;
}

type ProgressiveBucketKey = "objectives" | "prs" | "evidences" | "artifacts" | "followups" | "followupBatches";

const ALL_SECTIONS: readonly WorldTrophyHallSection[] = ["all", "prs", "evidences", "followups"];

/** 전체 탭 초기 노출 상한 — 대량 완료 목표(343건+)에서도 첫 오픈 DOM·레이아웃 비용을 일정하게 유지한다. */
const ALL_SECTION_INITIAL_LIMITS: Readonly<Record<ProgressiveBucketKey, number>> = {
  objectives: 12,
  prs: 8,
  evidences: 8,
  artifacts: 6,
  followups: 8,
  followupBatches: 6,
};
const SINGLE_SECTION_INITIAL_LIMIT = 24;
const ALL_SECTION_PAGE_STEP = 24;
const SINGLE_SECTION_PAGE_STEP = 30;

interface TrophyHallSelectProps {
  readonly value: string;
  readonly options: readonly SelectOption[];
  readonly ariaLabel: string;
  readonly dataAttr: "commodore" | "theater";
  readonly onChange: (value: string) => void;
}

function TrophyHallSelect({
  value,
  options,
  ariaLabel,
  dataAttr,
  onChange,
}: TrophyHallSelectProps) {
  const select = useSelect({
    value,
    options,
    compact: true,
    onChange,
  });
  const currentLabel = options.find((opt) => opt.value === value)?.label ?? "";
  return (
    <div
      {...select.rootProps}
      className={`${select.rootProps.className} fc-select--compact the-world-th-select-wrap`.trim()}
      data-trophy-commodore-filter={dataAttr === "commodore" ? "true" : undefined}
      data-trophy-theater-filter={dataAttr === "theater" ? "true" : undefined}
    >
      <button
        {...select.triggerProps}
        type="button"
        className="the-world-th-select-btn"
        aria-label={ariaLabel}
      >
        <span className="the-world-th-select-text">{currentLabel}</span>
        <ChevronGlyph direction="down" className="the-world-th-select-chevron" />
      </button>
      <PopupPortal open={select.isOpen} mode="modal">
        <ul
          {...select.listboxProps}
          className={`${select.listboxProps.className} the-world-th-select-popup`}
          aria-label={ariaLabel}
        >
          {options.map((option, index) => (
            <li
              key={option.value}
              {...select.getOptionProps(index)}
              className="fc-select__option"
              data-commodore-id={dataAttr === "commodore" && option.value !== "all" ? option.value : undefined}
              data-theater-id={dataAttr === "theater" && option.value !== "all" ? option.value : undefined}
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

const SHORT_DATE_FORMATTERS: Partial<Record<"en" | "ko", Intl.DateTimeFormat>> = {};

function getShortDateFormatter(locale: "en" | "ko"): Intl.DateTimeFormat | null {
  const existing = SHORT_DATE_FORMATTERS[locale];
  if (existing) return existing;
  try {
    const created = new Intl.DateTimeFormat(locale === "en" ? "en-US" : "ko-KR", {
      month: "short",
      day: "numeric",
    });
    SHORT_DATE_FORMATTERS[locale] = created;
    return created;
  } catch {
    return null;
  }
}

function formatShortDate(epochMs: number | null, locale: "en" | "ko"): string {
  if (epochMs === null || !Number.isFinite(epochMs)) return "";
  const formatter = getShortDateFormatter(locale);
  if (!formatter) return "";
  try {
    return formatter.format(epochMs);
  } catch {
    return "";
  }
}

function isSafeExternalUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  return /^https?:\/\//i.test(url.trim());
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function deriveFileBadge(ev: WorldDeliverableEvidenceItem, t: TrophyTranslate): string {
  const lower = ev.name.toLowerCase();
  const dotIdx = lower.lastIndexOf(".");
  if (dotIdx > 0 && dotIdx < lower.length - 1) {
    const ext = lower.slice(dotIdx);
    if (ext.length <= 6) return ext;
  }
  if (ev.isImage) return t("evidenceImageBadge");
  if (ev.isMarkdown) return ".md";
  if (ev.mediaType.includes("json")) return ".json";
  if (ev.mediaType.includes("text")) return ".txt";
  return t("evidenceFileBadge");
}

function followupKey(fu: Pick<WorldOpenFollowupItem, "objectiveId" | "id">): string {
  return `${fu.objectiveId}:${fu.id}`;
}

function followupTargetOpenerKey(targetObjectiveId: string): string {
  return `th:fub-target:${targetObjectiveId}`;
}

function batchGroupDisplayCount(group: WorldTrophyFollowupBatchGroup): number {
  if (group.itemCount > 0) return group.itemCount;
  return group.historyBatchCount > 0 ? 1 : 0;
}

function buildSearchHaystack(fields: readonly (string | number | null | undefined)[]): string {
  let out = "";
  for (let i = 0; i < fields.length; i += 1) {
    const value = fields[i];
    if (value === null || value === undefined || value === "") continue;
    const part = String(value).toLowerCase();
    if (!part) continue;
    out = out ? `${out} ${part}` : part;
  }
  return out;
}

function matchesSearchTokens(haystack: string, tokens: readonly string[]): boolean {
  if (tokens.length === 0) return true;
  if (!haystack) return false;
  for (let i = 0; i < tokens.length; i += 1) {
    if (!haystack.includes(tokens[i]!)) return false;
  }
  return true;
}

function objectivePrPillTone(prs: readonly WorldDeliverablePrItem[]): string {
  if (prs.length === 0) return "is-unchecked";
  let allMerged = true;
  let allClosed = true;
  let hasOpen = false;
  let hasError = false;
  let hasUnavailable = false;
  for (let i = 0; i < prs.length; i += 1) {
    const s = classifyPrDisplayState(prs[i]!);
    if (s !== "merged") allMerged = false;
    if (s !== "closed") allClosed = false;
    if (s === "open") hasOpen = true;
    else if (s === "error") hasError = true;
    else if (s === "unavailable") hasUnavailable = true;
  }
  if (allMerged) return "is-merged";
  if (hasOpen) return "is-open";
  if (hasError) return "is-error";
  if (hasUnavailable) return "is-unavailable";
  if (allClosed) return "is-closed";
  return "is-unchecked";
}

function sameCommodoreActors(
  prev: readonly WorldActorSpec[],
  next: readonly WorldActorSpec[],
): boolean {
  if (prev === next) return true;
  let pi = 0;
  let ni = 0;
  while (true) {
    while (pi < prev.length && (prev[pi]!.role !== "commodore" || !prev[pi]!.commodoreId)) pi += 1;
    while (ni < next.length && (next[ni]!.role !== "commodore" || !next[ni]!.commodoreId)) ni += 1;
    const pa = pi < prev.length ? prev[pi]! : null;
    const na = ni < next.length ? next[ni]! : null;
    if (pa === null && na === null) return true;
    if (pa === null || na === null) return false;
    if (
      pa.id !== na.id
      || pa.commodoreId !== na.commodoreId
      || pa.name !== na.name
      || pa.tone !== na.tone
      || pa.baseId !== na.baseId
      || pa.state !== na.state
    ) {
      return false;
    }
    pi += 1;
    ni += 1;
  }
}

/**
 * 카드 메타 행용 경량 사령관 표식.
 * 수백 장 카드마다 3D WebGL2 `MongleAvatar` 캔버스를 생성하지 않고 시맨틱 톤 도트로 표시한다.
 */
const TrophyCommodoreOwner = memo(function TrophyCommodoreOwner({
  name,
  tone,
}: {
  readonly name: string;
  readonly tone: WorldActorSpec["tone"];
}) {
  return (
    <span className="the-world-th-owner">
      <span className="the-world-tone-dot" data-tone={tone} aria-hidden="true" />
      <span>{name}</span>
    </span>
  );
});

const TrophyObjectiveCard = memo(function TrophyObjectiveCard({
  item,
  village,
  ownerTone,
  language,
  t,
  retroOpen,
  onToggleRetro,
  onWarpToVillage,
  onVisitCommodore,
  onOpenDialogue,
  onOpenDetail,
  onClose,
}: {
  readonly item: WorldTrophyObjectiveItem;
  readonly village: WorldVillageSpec | null;
  readonly ownerTone: WorldActorSpec["tone"];
  readonly language: "en" | "ko";
  readonly t: TrophyTranslate;
  readonly retroOpen: boolean;
  readonly onToggleRetro: (objectiveId: string) => void;
  readonly onWarpToVillage?: ((village: WorldVillageSpec) => void) | undefined;
  readonly onVisitCommodore: (actorId: string, objectiveId?: string | null) => void;
  readonly onOpenDialogue: (actorId: string) => void;
  readonly onOpenDetail: TrophyOpenDetailFn;
  readonly onClose: () => void;
}) {
  const retro = item.retrospective;
  const retroCount = retro ? retro.wentWell.length + retro.fellShort.length : 0;
  const dateText = formatShortDate(item.doneAt ?? item.activityAt, language);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement | null>(null);

  usePopupDismiss({
    open: moreOpen,
    surfaceRef: moreRef,
    outsidePolicy: "topmost",
    onDismiss: () => setMoreOpen(false),
  });

  const canWarp = Boolean((village && onWarpToVillage) || item.commodoreActorId);

  return (
    <article className="the-world-th-card">
      <div className="the-world-th-card-top">
        <div className="the-world-th-card-main">
          <div className="the-world-th-card-title-row">
            <span className="the-world-th-card-title"><SwarmGlyph mode={item.executionMode} />{item.title}</span>
            {item.archived ? (
              <span className="the-world-th-badge is-closed">{t("objectiveArchived")}</span>
            ) : item.done ? (
              <span className="the-world-th-badge is-positive">{t("objectiveDone")}</span>
            ) : null}
          </div>
          <div className="the-world-th-card-meta">
            <TrophyCommodoreOwner name={item.commodoreName} tone={ownerTone} />
            {item.theaterLabel ? (
              <span className="the-world-th-theater-pill">{item.theaterLabel}</span>
            ) : null}
            {dateText ? <span className="the-world-th-meta-sep">{dateText}</span> : null}
          </div>
        </div>

        <div className="the-world-th-actions">
          {item.commodoreActorId ? (
            <button
              type="button"
              className="the-world-th-btn"
              aria-label={t("actionDialogueAria", { name: item.commodoreName })}
              onClick={() => {
                playDistrictSelect();
                onClose();
                onOpenDialogue(item.commodoreActorId!);
              }}
            >
              <WorldIcon name="chat" size={12} tone="amber" />
              <span>{t("actionDialogue")}</span>
            </button>
          ) : null}
          <button
            type="button"
            className="the-world-th-btn is-accent"
            data-world-detail-opener={`th:obj:${item.objectiveId}`}
            aria-label={t("actionInspectObjectiveAria", { title: item.title })}
            title={t("actionInspectObjectiveTitle")}
            onClick={() => {
              onOpenDetail({
                objectiveId: item.objectiveId,
                commodoreId: item.commodoreId,
                commodoreActorId: item.commodoreActorId,
                intent: "detail",
                openerKey: `th:obj:${item.objectiveId}`,
              });
            }}
          >
            <WorldIcon name="inspect" size={12} tone="amber" />
            <span>{t("actionInspectObjective")}</span>
          </button>
          <div ref={moreRef} className="the-world-th-more-wrap">
            <button
              type="button"
              className="the-world-th-btn is-more-trigger"
              data-testid="world-trophy-more-btn"
              aria-label={t("actionMoreAria", { title: item.title })}
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              onClick={() => {
                playDistrictHover();
                setMoreOpen((prev) => !prev);
              }}
            >
              <span aria-hidden="true">⋯</span>
            </button>
            {moreOpen ? (
              <div className="the-world-th-more-menu" role="menu">
                {canWarp ? (
                  <button
                    type="button"
                    role="menuitem"
                    className="the-world-th-more-item"
                    aria-label={t("actionWarpVillageAria", { name: item.commodoreName })}
                    onClick={() => {
                      setMoreOpen(false);
                      playDistrictSelect();
                      if (village && onWarpToVillage) {
                        onClose();
                        onWarpToVillage(village);
                      } else if (item.commodoreActorId) {
                        onVisitCommodore(item.commodoreActorId, item.objectiveId);
                      }
                    }}
                  >
                    <WorldIcon name="approach" size={12} tone="cerulean" />
                    <span>{t("actionWarpVillage")}</span>
                  </button>
                ) : null}
                <button
                  type="button"
                  role="menuitem"
                  className="the-world-th-more-item"
                  aria-label={t("actionOpenConsoleAria", { title: item.title })}
                  title={t("actionOpenConsoleTooltip")}
                  onClick={() => {
                    setMoreOpen(false);
                    onOpenDetail({
                      objectiveId: item.objectiveId,
                      commodoreId: item.commodoreId,
                      commodoreActorId: item.commodoreActorId,
                      intent: "detail",
                      openerKey: `th:obj:${item.objectiveId}`,
                      returnToWorld: false,
                    });
                  }}
                >
                  <WorldIcon name="portalExit" size={12} tone="cerulean" />
                  <span>{t("actionOpenConsoleTitle")}</span>
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {(item.prs.length > 0 || item.evidences.length > 0 || item.openFollowups.length > 0) ? (
        <div className="the-world-th-pill-row">
          {item.prs.length > 0 ? (
            <span className={`the-world-th-badge ${objectivePrPillTone(item.prs)}`}>
              {t("objectivePrPill", { count: item.prs.length })}
            </span>
          ) : null}
          {item.evidences.length > 0 ? (
            <span className="the-world-th-badge is-unchecked">
              {t("objectiveEvidencePill", { count: item.evidences.length })}
            </span>
          ) : null}
          {item.openFollowups.length > 0 ? (
            <span className="the-world-th-badge is-warn">
              {t("objectiveFollowupPill", { count: item.openFollowups.length })}
            </span>
          ) : null}
        </div>
      ) : null}

      {retro && retroCount > 0 ? (
        <div className="the-world-th-retro">
          <button
            type="button"
            className="the-world-th-retro-toggle"
            aria-expanded={retroOpen}
            onClick={() => onToggleRetro(item.objectiveId)}
          >
            <WorldIcon name={retroOpen ? "chevronUp" : "chevronDown"} size={12} tone="brass" />
            <span>{t("objectiveRetroToggle", { count: retroCount })}</span>
          </button>
          {retroOpen ? (
            <div className="the-world-th-retro-grid">
              {retro.wentWell.length > 0 ? (
                <div className="the-world-th-retro-col">
                  <span className="the-world-th-retro-heading is-well">{t("objectiveRetroWell")}</span>
                  <ul className="the-world-th-retro-list">
                    {retro.wentWell.map((entry, idx) => (
                      <li key={idx}>
                        <span>{entry.point}</span>
                        {entry.because ? (
                          <span className="the-world-th-retro-detail">
                            {t("objectiveRetroBecause")}: {entry.because}
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {retro.fellShort.length > 0 ? (
                <div className="the-world-th-retro-col">
                  <span className="the-world-th-retro-heading is-short">{t("objectiveRetroShort")}</span>
                  <ul className="the-world-th-retro-list">
                    {retro.fellShort.map((entry, idx) => (
                      <li key={idx}>
                        <span>{entry.point}</span>
                        {entry.ifOnly ? (
                          <span className="the-world-th-retro-detail">
                            {t("objectiveRetroIfOnly")}: {entry.ifOnly}
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </article>
  );
});

const TrophyPrCard = memo(function TrophyPrCard({
  pr,
  ownerTone,
  t,
  onOpenDetail,
}: {
  readonly pr: WorldDeliverablePrItem;
  readonly ownerTone: WorldActorSpec["tone"];
  readonly t: TrophyTranslate;
  readonly onOpenDetail: TrophyOpenDetailFn;
}) {
  const repoSlug = `${pr.owner}/${pr.repo}`;
  const displayTitle = pr.title ?? pr.label ?? `${repoSlug} #${pr.number}`;
  const displayState = classifyPrDisplayState(pr);
  const reasonLabel = pr.state === "error" ? getPrErrorReasonLabel(pr.errorCode, t) : null;

  return (
    <article className="the-world-th-card">
      <div className="the-world-th-card-top">
        <div className="the-world-th-card-main">
          <div className="the-world-th-card-title-row">
            <span
              className={`the-world-th-badge is-${displayState}`}
              data-pr-display-state={displayState}
              title={reasonLabel ?? undefined}
            >
              {getPrDisplayStateLabel(displayState, t)}
            </span>
            {reasonLabel ? (
              <span className="the-world-th-pr-reason">{reasonLabel}</span>
            ) : null}
            <span className="the-world-th-code">{`${repoSlug} #${pr.number}`}</span>
            {pr.stale && displayState !== "unchecked" && displayState !== "unavailable" && displayState !== "error" ? (
              <span className="the-world-th-badge is-warn">{t("prStaleBadge")}</span>
            ) : null}
          </div>
          <div className="the-world-th-card-title">{displayTitle}</div>
          {pr.note ? <p className="the-world-th-note">{pr.note}</p> : null}
          <div className="the-world-th-card-meta">
            <TrophyCommodoreOwner name={pr.commodoreName} tone={ownerTone} />
            {pr.theaterLabel ? (
              <span className="the-world-th-theater-pill">{pr.theaterLabel}</span>
            ) : null}
            <span className="the-world-th-meta-sep"><SwarmGlyph mode={pr.executionMode} />{pr.objectiveTitle}</span>
          </div>
        </div>

        <div className="the-world-th-actions">
          {isSafeExternalUrl(pr.url) ? (
            <a
              className="the-world-th-btn is-accent"
              href={pr.url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={t("prOpenExternalAria", { repo: repoSlug, number: pr.number })}
            >
              <WorldIcon name="portalExit" size={12} tone="amber" />
              <span>{t("prOpenExternal")}</span>
            </a>
          ) : null}
          {pr.objectiveId ? (
            <button
              type="button"
              className="the-world-th-btn"
              data-world-detail-opener={`th:pr:${pr.id}`}
              aria-label={t("actionInspectObjectiveAria", { title: pr.objectiveTitle })}
              title={t("actionInspectObjectiveTitle")}
              onClick={() => {
                onOpenDetail({
                  objectiveId: pr.objectiveId,
                  commodoreId: pr.commodoreId,
                  commodoreActorId: pr.commodoreActorId,
                  section: "evidence",
                  intent: "results",
                  openerKey: `th:pr:${pr.id}`,
                });
              }}
            >
              <WorldIcon name="inspect" size={12} tone="cerulean" />
              <span>{t("actionInspectObjective")}</span>
            </button>
          ) : null}
        </div>
      </div>
    </article>
  );
});

const TrophyEvidenceCard = memo(function TrophyEvidenceCard({
  ev,
  ownerTone,
  t,
  onOpenPreview,
  onOpenDetail,
}: {
  readonly ev: WorldDeliverableEvidenceItem;
  readonly ownerTone: WorldActorSpec["tone"];
  readonly t: TrophyTranslate;
  readonly onOpenPreview: (ev: WorldDeliverableEvidenceItem) => void;
  readonly onOpenDetail: TrophyOpenDetailFn;
}) {
  const badge = deriveFileBadge(ev, t);
  const displayName = ev.label || ev.name;
  const sizeText = formatBytes(ev.bytes);
  const dimText = ev.isImage && ev.width && ev.height ? `${ev.width}×${ev.height}` : null;

  return (
    <article className="the-world-th-evidence-card">
      <button
        type="button"
        className="the-world-th-evidence-trigger"
        aria-label={
          ev.isImage
            ? t("evidenceOpenImageAria", { name: displayName })
            : t("evidenceOpenReportAria", { name: displayName })
        }
        onClick={() => onOpenPreview(ev)}
      >
        {ev.isImage ? (
          <img
            className="the-world-th-evidence-thumb"
            src={ev.mediaUrl}
            alt={displayName}
            loading="lazy"
            decoding="async"
          />
        ) : (
          <div className="the-world-th-evidence-doc">
            <WorldIcon name="scroll" size={24} tone="cerulean" />
            <span className="the-world-th-evidence-ext">{badge}</span>
            <span className="the-world-th-evidence-size">{sizeText}</span>
          </div>
        )}
      </button>

      <div className="the-world-th-evidence-body">
        <div className="the-world-th-card-title-row">
          <span className="the-world-th-card-title">{displayName}</span>
          <span className="the-world-th-badge">{badge}</span>
        </div>
        {ev.note ? <p className="the-world-th-note">{ev.note}</p> : null}
        <div className="the-world-th-card-meta">
          <TrophyCommodoreOwner name={ev.commodoreName} tone={ownerTone} />
          {ev.theaterLabel ? (
            <span className="the-world-th-theater-pill">{ev.theaterLabel}</span>
          ) : null}
        </div>
        <div className="the-world-th-card-meta">
          <span className="the-world-th-meta-sep"><SwarmGlyph mode={ev.executionMode} />{ev.objectiveTitle}</span>
          {dimText ? <span className="the-world-th-code">{dimText}</span> : null}
          {ev.isImage ? <span className="the-world-th-code">{sizeText}</span> : null}
        </div>
        <div className="the-world-th-evidence-foot">
          <button
            type="button"
            className="the-world-th-btn is-accent"
            onClick={() => onOpenPreview(ev)}
          >
            <WorldIcon name={ev.isImage ? "camera" : "scroll"} size={12} tone="amber" />
            <span>{t("evidenceOpenPreview")}</span>
          </button>
          {ev.objectiveId ? (
            <button
              type="button"
              className="the-world-th-btn"
              data-world-detail-opener={`th:ev:${ev.id}`}
              aria-label={t("actionInspectObjectiveAria", { title: ev.objectiveTitle })}
              title={t("actionInspectObjectiveTitle")}
              onClick={() => {
                onOpenDetail({
                  objectiveId: ev.objectiveId,
                  commodoreId: ev.commodoreId,
                  commodoreActorId: ev.commodoreActorId,
                  section: "evidence",
                  intent: "results",
                  openerKey: `th:ev:${ev.id}`,
                });
              }}
            >
              <WorldIcon name="inspect" size={12} tone="cerulean" />
              <span>{t("actionInspectObjective")}</span>
            </button>
          ) : null}
        </div>
      </div>
    </article>
  );
});

const TrophyArtifactCard = memo(function TrophyArtifactCard({
  artifact,
  ownerTone,
  t,
  onOpenDetail,
}: {
  readonly artifact: WorldDeliverableArtifactItem;
  readonly ownerTone: WorldActorSpec["tone"];
  readonly t: TrophyTranslate;
  readonly onOpenDetail: TrophyOpenDetailFn;
}) {
  const label = artifact.label || artifact.url;
  return (
    <article className="the-world-th-card">
      <div className="the-world-th-card-top">
        <div className="the-world-th-card-main">
          <div className="the-world-th-card-title">{label}</div>
          {artifact.note ? <p className="the-world-th-note">{artifact.note}</p> : null}
          <div className="the-world-th-card-meta">
            <TrophyCommodoreOwner name={artifact.commodoreName} tone={ownerTone} />
            {artifact.theaterLabel ? (
              <span className="the-world-th-theater-pill">{artifact.theaterLabel}</span>
            ) : null}
            <span className="the-world-th-meta-sep"><SwarmGlyph mode={artifact.executionMode} />{artifact.objectiveTitle}</span>
          </div>
        </div>
        <div className="the-world-th-actions">
          {isSafeExternalUrl(artifact.url) ? (
            <a
              className="the-world-th-btn is-accent"
              href={artifact.url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={t("artifactOpenExternalAria", { label })}
            >
              <WorldIcon name="portalExit" size={12} tone="amber" />
              <span>{t("artifactOpenExternal")}</span>
            </a>
          ) : null}
          {artifact.objectiveId ? (
            <button
              type="button"
              className="the-world-th-btn"
              data-world-detail-opener={`th:art:${artifact.id}`}
              aria-label={t("actionInspectObjectiveAria", { title: artifact.objectiveTitle })}
              title={t("actionInspectObjectiveTitle")}
              onClick={() => {
                onOpenDetail({
                  objectiveId: artifact.objectiveId,
                  commodoreId: artifact.commodoreId,
                  commodoreActorId: artifact.commodoreActorId,
                  section: "evidence",
                  intent: "results",
                  openerKey: `th:art:${artifact.id}`,
                });
              }}
            >
              <WorldIcon name="inspect" size={12} tone="cerulean" />
              <span>{t("actionInspectObjective")}</span>
            </button>
          ) : null}
        </div>
      </div>
    </article>
  );
});

const IDLE_FOLLOWUP_STATE: FollowupActionState = { status: "idle" };

const TrophyFollowupCard = memo(function TrophyFollowupCard({
  fu,
  ownerTone,
  language,
  t,
  actionState,
  isExpanded,
  canAdoptApi,
  canDiscardApi,
  renderDiscardButton,
  onToggleExpand,
  onAdopt,
  onDiscard,
  onOpenDetail,
}: {
  readonly fu: WorldOpenFollowupItem;
  readonly ownerTone: WorldActorSpec["tone"];
  readonly language: ConsoleLocale;
  readonly t: TrophyTranslate;
  readonly actionState: FollowupActionState;
  readonly isExpanded: boolean;
  readonly canAdoptApi: boolean;
  readonly canDiscardApi: boolean;
  readonly renderDiscardButton: TheWorldClientDeps["renderFollowupDiscardButton"];
  readonly onToggleExpand: (key: string) => void;
  readonly onAdopt: (fu: WorldOpenFollowupItem) => void;
  readonly onDiscard: (fu: WorldOpenFollowupItem) => void;
  readonly onOpenDetail: TrophyOpenDetailFn;
}) {
  const key = followupKey(fu);
  const isBusy = actionState.status === "adopting" || actionState.status === "discarding";
  const hasDetails = Boolean(fu.brief) || fu.evidence.length > 0;

  return (
    <article className="the-world-th-card the-world-th-followup-card" data-trophy-followup-card={key}>
      <div className="the-world-th-card-main">
        <div className="the-world-th-card-title-row">
          <WorldIcon name="sparkle" size={13} tone="amber" />
          <span className="the-world-th-card-title">{fu.title}</span>
        </div>
        {fu.summary ? <p className="the-world-th-note">{fu.summary}</p> : null}
        {fu.userImpact ? (
          <div className="the-world-th-followup-impact">
            <span className="the-world-th-followup-impact-label">{t("followupImpactLabel")}</span>
            <span>{fu.userImpact}</span>
          </div>
        ) : null}
        <div className="the-world-th-card-meta">
          <TrophyCommodoreOwner name={fu.commodoreName} tone={ownerTone} />
          {fu.theaterLabel ? (
            <span className="the-world-th-theater-pill">{fu.theaterLabel}</span>
          ) : null}
          <span className="the-world-th-meta-sep"><SwarmGlyph mode={fu.executionMode} />{fu.objectiveTitle}</span>
        </div>
      </div>

      {hasDetails ? (
        <div>
          <button
            type="button"
            className="the-world-th-retro-toggle"
            aria-expanded={isExpanded}
            onClick={() => onToggleExpand(key)}
          >
            <WorldIcon name={isExpanded ? "chevronUp" : "chevronDown"} size={12} tone="brass" />
            <span>
              {isExpanded
                ? t("followupEvidenceHide")
                : t("followupEvidenceToggle", { count: fu.evidenceCount })}
            </span>
          </button>
          {isExpanded ? (
            <div className="the-world-th-followup-evidence">
              {fu.brief ? (
                <div>
                  <strong>{t("followupBriefLabel")}:</strong> {fu.brief}
                </div>
              ) : null}
              {fu.evidence.length > 0 ? (
                <ul className="the-world-th-followup-evidence-list">
                  {fu.evidence.map((ev, idx) => (
                    <li key={idx}>
                      <span className="the-world-th-code">[{ev.kind}]</span>{" "}
                      {ev.path ? (
                        <span className="the-world-th-code">
                          {ev.path}
                          {ev.line !== null ? `:${ev.line}` : ""}
                        </span>
                      ) : null}{" "}
                      {ev.text ?? ev.note ?? ""}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="the-world-th-followup-footer">
        <div className="the-world-th-actions">
          {fu.canAdopt && canAdoptApi ? (
            <button
              type="button"
              className="the-world-th-btn is-primary"
              data-trophy-adopt-btn="true"
              aria-busy={actionState.status === "adopting" ? "true" : undefined}
              aria-label={t("followupAdoptAria", { title: fu.title })}
              disabled={isBusy}
              onClick={() => onAdopt(fu)}
            >
              <WorldIcon name="sparkle" size={12} tone="moss" />
              <span>
                {actionState.status === "adopting"
                  ? t("followupAdoptingBtn")
                  : t("followupAdoptBtn")}
              </span>
            </button>
          ) : (
            <button
              type="button"
              className="the-world-th-btn is-accent"
              data-trophy-adopt-btn="true"
              data-world-detail-opener={`th:fu-review:${key}`}
              aria-label={t("followupReviewOnBoardAria", { title: fu.title })}
              onClick={() => {
                onOpenDetail({
                  objectiveId: fu.objectiveId,
                  commodoreId: fu.commodoreId,
                  commodoreActorId: fu.commodoreActorId,
                  section: "followup",
                  intent: "followup",
                  openerKey: `th:fu-review:${key}`,
                });
              }}
            >
              <WorldIcon name="inspect" size={12} tone="amber" />
              <span>{t("followupReviewOnBoardBtn")}</span>
            </button>
          )}

          {fu.canAdopt && canDiscardApi && renderDiscardButton
            ? renderDiscardButton({
                candidateId: fu.id,
                title: fu.title,
                language,
                disabled: isBusy,
                busy: actionState.status === "discarding",
                className: "the-world-th-btn",
                onDiscard: () => onDiscard(fu),
              })
            : null}

          {fu.objectiveId ? (
            <button
              type="button"
              className="the-world-th-btn"
              data-world-detail-opener={`th:fu:${key}`}
              aria-label={t("actionInspectObjectiveAria", { title: fu.objectiveTitle })}
              title={t("actionInspectObjectiveTitle")}
              onClick={() => {
                onOpenDetail({
                  objectiveId: fu.objectiveId,
                  commodoreId: fu.commodoreId,
                  commodoreActorId: fu.commodoreActorId,
                  section: "followup",
                  intent: "followup",
                  openerKey: `th:fu:${key}`,
                });
              }}
            >
              <WorldIcon name="inspect" size={12} tone="cerulean" />
              <span>{t("actionInspectObjective")}</span>
            </button>
          ) : null}
        </div>

        {actionState.status === "error" && actionState.error ? (
          <div className="the-world-th-inline-status is-error" role="alert">
            <WorldIcon name="warning" size={13} tone="warn" />
            <span>{t("followupActionFailed", { error: actionState.error })}</span>
          </div>
        ) : null}
      </div>
    </article>
  );
});

const TrophyFollowupBatchGroupCard = memo(function TrophyFollowupBatchGroupCard({
  group,
  ownerTone,
  language,
  t,
  retryError,
  renderBatchResults,
  onRetry,
  onOpenTarget,
  onOpenDetail,
}: {
  readonly group: WorldTrophyFollowupBatchGroup;
  readonly ownerTone: WorldActorSpec["tone"];
  readonly language: ConsoleLocale;
  readonly t: TrophyTranslate;
  readonly retryError?: string | undefined;
  readonly renderBatchResults: TheWorldClientDeps["renderFollowupBatchResults"];
  readonly onRetry: (objectiveId: string, batchId: string, candidateId: string) => void;
  readonly onOpenTarget: (commodoreId: string, commodoreActorId: string | null, targetObjectiveId: string) => void;
  readonly onOpenDetail: TrophyOpenDetailFn;
}) {
  return (
    <article
      className="the-world-th-card the-world-th-followup-batch-card"
      data-trophy-followup-batch-group={group.objectiveId}
    >
      <div className="the-world-th-card-top">
        <div className="the-world-th-card-main">
          <div className="the-world-th-card-title-row">
            <WorldIcon name="trophy" size={13} tone="moss" />
            <span className="the-world-th-card-title"><SwarmGlyph mode={group.executionMode} />{group.objectiveTitle}</span>
          </div>
          <div className="the-world-th-card-meta">
            <TrophyCommodoreOwner name={group.commodoreName} tone={ownerTone} />
            {group.theaterLabel ? (
              <span className="the-world-th-theater-pill">{group.theaterLabel}</span>
            ) : null}
          </div>
        </div>
        {group.objectiveId ? (
          <div className="the-world-th-actions">
            <button
              type="button"
              className="the-world-th-btn"
              data-world-detail-opener={`th:fub:${group.objectiveId}`}
              aria-label={t("actionInspectObjectiveAria", { title: group.objectiveTitle })}
              title={t("actionInspectObjectiveTitle")}
              onClick={() => {
                onOpenDetail({
                  objectiveId: group.objectiveId,
                  commodoreId: group.commodoreId,
                  commodoreActorId: group.commodoreActorId,
                  section: "followup",
                  intent: "followup",
                  openerKey: `th:fub:${group.objectiveId}`,
                });
              }}
            >
              <WorldIcon name="inspect" size={12} tone="cerulean" />
              <span>{t("actionInspectObjective")}</span>
            </button>
          </div>
        ) : null}
      </div>

      {renderBatchResults ? (
        <div className="the-world-th-followup-batch-body">
          {renderBatchResults({
            objectiveId: group.objectiveId,
            language,
            onRetry: (batchId, candidateId) => onRetry(group.objectiveId, batchId, candidateId),
            onOpenObjective: (targetObjectiveId) =>
              onOpenTarget(group.commodoreId, group.commodoreActorId, targetObjectiveId),
            getOpenTargetOpenerKey: followupTargetOpenerKey,
          })}
        </div>
      ) : null}

      {retryError ? (
        <div className="the-world-th-inline-status is-error" role="alert">
          <WorldIcon name="warning" size={13} tone="warn" />
          <span>{t("followupActionFailed", { error: retryError })}</span>
        </div>
      ) : null}
    </article>
  );
});

const TrophyLoadMoreBar = memo(function TrophyLoadMoreBar({
  bucket,
  shown,
  total,
  step,
  sectionLabel,
  t,
  onLoadMore,
  jumpSection,
  onJumpSection,
}: {
  readonly bucket: ProgressiveBucketKey;
  readonly shown: number;
  readonly total: number;
  readonly step: number;
  readonly sectionLabel: string;
  readonly t: TrophyTranslate;
  readonly onLoadMore: (bucket: ProgressiveBucketKey) => void;
  readonly jumpSection?: Exclude<WorldTrophyHallSection, "all"> | undefined;
  readonly onJumpSection?: ((sec: Exclude<WorldTrophyHallSection, "all">) => void) | undefined;
}) {
  const remaining = total - shown;
  if (remaining <= 0) return null;
  const nextCount = Math.min(step, remaining);

  return (
    <div className="the-world-th-more-bar" data-trophy-load-more={bucket}>
      <span className="the-world-th-more-count">
        {t("showingCount", { shown, total })}
      </span>
      <div className="the-world-th-more-actions">
        <button
          type="button"
          className="the-world-th-btn"
          data-trophy-load-more-btn={bucket}
          aria-label={t("loadMoreAria", { section: sectionLabel, count: nextCount })}
          onClick={() => {
            playDistrictSelect();
            onLoadMore(bucket);
          }}
        >
          <span>{t("loadMoreBtn", { count: nextCount })}</span>
        </button>
        {jumpSection && onJumpSection ? (
          <button
            type="button"
            className="the-world-th-btn is-accent"
            onClick={() => {
              playDistrictSelect();
              onJumpSection(jumpSection);
            }}
          >
            <span>{t("viewSectionTabBtn", { section: sectionLabel })}</span>
          </button>
        ) : null}
      </div>
    </div>
  );
});

/**
 * 「함대 전과·PR & 후속 안건 전시관」 서브컴포넌트 (`React.memo`).
 *
 * `퀘스트 게시판 › 완료 보고` 탭에 마운트되며, 완료·보관 목표의 PR 현황,
 * 봉인 결과물(스크린샷 확대 / 마크다운·리포트 인월드 미리보기), 열린 후속 안건 1클릭 채택을 제공한다.
 * 대량 완료 목표(343건+)에서도 즉시 열리도록 섹션별 점진 렌더링·사전 색인 검색·경량 카드 표식을 적용한다.
 */
function WorldTrophyHallInner({
  data,
  actors,
  villages,
  deps,
  initialCommodoreId,
  initialSection,
  onVisitCommodore,
  onOpenDialogue,
  onInspectObjective,
  onOpenObjectiveDetail,
  onWarpToVillage,
  onClose,
}: WorldTrophyHallProps) {
  const language: ConsoleLocale = deps.commodore.language() === "en" ? "en" : "ko";
  const t = useMemo(() => getTrophyHallT(language), [language]);

  const [section, setSection] = useState<WorldTrophyHallSection>(
    () => initialSection ?? "all",
  );
  const [selectedCommodoreId, setSelectedCommodoreId] = useState<string>(
    () => initialCommodoreId ?? "all",
  );
  const [selectedTheaterId, setSelectedTheaterId] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [expandedRetroIds, setExpandedRetroIds] = useState<Readonly<Record<string, boolean>>>({});
  const [expandedFollowupIds, setExpandedFollowupIds] = useState<Readonly<Record<string, boolean>>>({});
  const [followupActions, setFollowupActions] = useState<Readonly<Record<string, FollowupActionState>>>({});
  const [followupRetryErrors, setFollowupRetryErrors] = useState<Readonly<Record<string, string>>>({});
  const [previewItem, setPreviewItem] = useState<WorldDeliverableEvidenceItem | null>(null);
  const [previewPlain, setPreviewPlain] = useState<boolean>(false);
  const [extraLimitsState, setExtraLimitsState] = useState<{
    readonly key: string;
    readonly extra: Readonly<Partial<Record<ProgressiveBucketKey, number>>>;
  }>({ key: "", extra: {} });
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Sync external navigation props (e.g., clicking a village trophy statue or gazette deep link)
  useEffect(() => {
    if (initialSection) {
      setSection(initialSection);
    }
  }, [initialSection]);

  useEffect(() => {
    if (initialCommodoreId !== undefined) {
      setSelectedCommodoreId(initialCommodoreId ?? "all");
      setSelectedTheaterId("all");
    }
  }, [initialCommodoreId]);

  const previewBackdropRef = useRef<HTMLDivElement | null>(null);
  const previewDialogRef = useRef<HTMLDivElement | null>(null);

  const closePreview = useCallback(() => {
    setPreviewItem(null);
    setPreviewPlain(false);
  }, []);

  const handleOpenPreview = useCallback((ev: WorldDeliverableEvidenceItem) => {
    playDistrictSelect();
    setPreviewPlain(false);
    setPreviewItem(ev);
  }, []);

  const handleToggleRetro = useCallback((objectiveId: string) => {
    setExpandedRetroIds((prev) => ({
      ...prev,
      [objectiveId]: !prev[objectiveId],
    }));
  }, []);

  const handleToggleFollowup = useCallback((key: string) => {
    setExpandedFollowupIds((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  }, []);

  usePopupDismiss({
    open: previewItem !== null,
    surfaceRef: previewDialogRef,
    outsidePolicy: "topmost",
    onDismiss: (reason, event) => {
      if (reason === "outside") {
        if (event?.target === previewBackdropRef.current) closePreview();
        return;
      }
      closePreview();
    },
  });

  // Defensive capture-phase Escape guard so closing the in-world preview never closes the outer quest board.
  useEffect(() => {
    if (!previewItem) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      closePreview();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [previewItem, closePreview]);

  // Capture-phase Escape guard for the search input: clears non-empty query before document-capture usePopupDismiss blurs it.
  useEffect(() => {
    if (previewItem || searchQuery.length === 0) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (event.target !== searchInputRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      setSearchQuery("");
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [previewItem, searchQuery]);

  const trophyHall = data.trophyHall;
  // 완료·보관 목표만 집계·표시해 미완료 '검토 대기' 혼입을 차단한다.
  const allObjectives = useMemo(
    () => (trophyHall?.objectives ?? []).filter((item) => item.done),
    [trophyHall?.objectives],
  );
  const allPrs = useMemo(() => trophyHall?.prs ?? [], [trophyHall?.prs]);
  const allEvidences = useMemo(() => trophyHall?.evidences ?? [], [trophyHall?.evidences]);
  const allArtifacts = useMemo(() => trophyHall?.artifacts ?? [], [trophyHall?.artifacts]);
  const allFollowups = useMemo(() => trophyHall?.openFollowups ?? [], [trophyHall?.openFollowups]);
  const allFollowupBatchGroups = useMemo(
    () => trophyHall?.followupBatchGroups ?? [],
    [trophyHall?.followupBatchGroups],
  );

  const actorByCommodoreId = useMemo(() => {
    const map = new Map<string, WorldActorSpec>();
    for (const actor of actors) {
      if (actor.role === "commodore" && actor.commodoreId) {
        map.set(actor.commodoreId, actor);
      }
    }
    return map;
  }, [actors]);

  const villageByCommodoreId = useMemo(() => {
    const map = new Map<string, WorldVillageSpec>();
    for (const village of villages ?? []) {
      map.set(village.commodoreId, village);
    }
    return map;
  }, [villages]);

  // 항목별 소문자 검색 문자열을 컬렉션당 1회만 사전 생성해 키 입력당 배열·문자열 재할당을 제거한다.
  const objectiveHaystacks = useMemo(
    () =>
      allObjectives.map((item) =>
        buildSearchHaystack([
          item.title,
          item.commodoreName,
          item.theaterLabel,
          ...item.prs.flatMap((pr) => [
            `${pr.owner}/${pr.repo}`,
            `#${pr.number}`,
            `pr #${pr.number}`,
            pr.number,
            pr.title,
            pr.label,
            pr.note,
          ]),
          ...item.evidences.flatMap((ev) => [ev.name, ev.label, ev.note]),
          ...item.artifacts.flatMap((art) => [art.label, art.note, art.url]),
          ...item.openFollowups.flatMap((fu) => [fu.title, fu.summary, fu.userImpact, fu.brief]),
          ...(item.retrospective
            ? [
                ...item.retrospective.wentWell.flatMap((e) => [e.point, e.because]),
                ...item.retrospective.fellShort.flatMap((e) => [e.point, e.ifOnly]),
              ]
            : []),
        ]),
      ),
    [allObjectives],
  );

  const prHaystacks = useMemo(
    () =>
      allPrs.map((item) =>
        buildSearchHaystack([
          item.owner,
          item.repo,
          `${item.owner}/${item.repo}`,
          `#${item.number}`,
          `pr #${item.number}`,
          item.number,
          item.title,
          item.label,
          item.note,
          item.objectiveTitle,
          item.commodoreName,
          item.theaterLabel,
        ]),
      ),
    [allPrs],
  );

  const evidenceHaystacks = useMemo(
    () =>
      allEvidences.map((item) =>
        buildSearchHaystack([
          item.name,
          item.label,
          item.note,
          item.mediaType,
          item.objectiveTitle,
          item.commodoreName,
          item.theaterLabel,
        ]),
      ),
    [allEvidences],
  );

  const artifactHaystacks = useMemo(
    () =>
      allArtifacts.map((item) =>
        buildSearchHaystack([
          item.label,
          item.note,
          item.url,
          item.objectiveTitle,
          item.commodoreName,
          item.theaterLabel,
        ]),
      ),
    [allArtifacts],
  );

  const followupHaystacks = useMemo(
    () =>
      allFollowups.map((item) =>
        buildSearchHaystack([
          item.title,
          item.summary,
          item.userImpact,
          item.brief,
          item.objectiveTitle,
          item.commodoreName,
          item.theaterLabel,
          ...item.evidence.flatMap((ev) => [ev.path, ev.text, ev.note]),
        ]),
      ),
    [allFollowups],
  );

  const followupBatchHaystacks = useMemo(
    () =>
      allFollowupBatchGroups.map((group) =>
        buildSearchHaystack([
          group.objectiveTitle,
          group.commodoreName,
          group.theaterLabel,
          ...group.items.flatMap((item) => [item.title, item.summary, item.userImpact, item.state, item.error]),
        ]),
      ),
    [allFollowupBatchGroups],
  );

  const normalizedSearch = deferredSearchQuery.trim().toLowerCase();
  const searchTokens = useMemo(
    () => (normalizedSearch.length === 0 ? [] : normalizedSearch.split(/\s+/).filter(Boolean)),
    [normalizedSearch],
  );

  const searchMatchedObjectives = useMemo(
    () =>
      searchTokens.length === 0
        ? allObjectives
        : allObjectives.filter((_, idx) => matchesSearchTokens(objectiveHaystacks[idx] ?? "", searchTokens)),
    [allObjectives, objectiveHaystacks, searchTokens],
  );
  const searchMatchedPrs = useMemo(
    () =>
      searchTokens.length === 0
        ? allPrs
        : allPrs.filter((_, idx) => matchesSearchTokens(prHaystacks[idx] ?? "", searchTokens)),
    [allPrs, prHaystacks, searchTokens],
  );
  const searchMatchedEvidences = useMemo(
    () =>
      searchTokens.length === 0
        ? allEvidences
        : allEvidences.filter((_, idx) => matchesSearchTokens(evidenceHaystacks[idx] ?? "", searchTokens)),
    [allEvidences, evidenceHaystacks, searchTokens],
  );
  const searchMatchedArtifacts = useMemo(
    () =>
      searchTokens.length === 0
        ? allArtifacts
        : allArtifacts.filter((_, idx) => matchesSearchTokens(artifactHaystacks[idx] ?? "", searchTokens)),
    [allArtifacts, artifactHaystacks, searchTokens],
  );
  const searchMatchedFollowups = useMemo(
    () =>
      searchTokens.length === 0
        ? allFollowups
        : allFollowups.filter((_, idx) => matchesSearchTokens(followupHaystacks[idx] ?? "", searchTokens)),
    [allFollowups, followupHaystacks, searchTokens],
  );
  const searchMatchedFollowupBatchGroups = useMemo(
    () =>
      searchTokens.length === 0
        ? allFollowupBatchGroups
        : allFollowupBatchGroups.filter((_, idx) =>
            matchesSearchTokens(followupBatchHaystacks[idx] ?? "", searchTokens),
          ),
    [allFollowupBatchGroups, followupBatchHaystacks, searchTokens],
  );

  // Build commodore filter options from search-matched trophy data (full counts when search is empty).
  const commodoreOptions = useMemo<readonly CommodoreFilterOption[]>(() => {
    const counts = new Map<string, { name: string; tone: WorldActorSpec["tone"]; count: number }>();
    const bump = (id: string, name: string, tone: WorldActorSpec["tone"], delta = 1) => {
      if (!id || delta <= 0) return;
      const existing = counts.get(id);
      if (existing) {
        existing.count += delta;
      } else {
        counts.set(id, { name: name || id, tone, count: delta });
      }
    };
    for (const item of searchMatchedObjectives) bump(item.commodoreId, item.commodoreName, item.commodoreTone);
    for (const item of searchMatchedPrs) bump(item.commodoreId, item.commodoreName, item.commodoreTone);
    for (const item of searchMatchedEvidences) bump(item.commodoreId, item.commodoreName, item.commodoreTone);
    for (const item of searchMatchedArtifacts) bump(item.commodoreId, item.commodoreName, item.commodoreTone);
    for (const item of searchMatchedFollowups) bump(item.commodoreId, item.commodoreName, item.commodoreTone);
    for (const group of searchMatchedFollowupBatchGroups) {
      bump(group.commodoreId, group.commodoreName, group.commodoreTone, batchGroupDisplayCount(group));
    }

    if (selectedCommodoreId !== "all" && !counts.has(selectedCommodoreId)) {
      const actor = actorByCommodoreId.get(selectedCommodoreId);
      const village = villageByCommodoreId.get(selectedCommodoreId);
      counts.set(selectedCommodoreId, {
        name: actor?.name ?? village?.label ?? selectedCommodoreId,
        tone: actor?.tone ?? village?.tone ?? "moss",
        count: 0,
      });
    }

    return [...counts.entries()]
      .map(([id, info]) => {
        const actor = actorByCommodoreId.get(id) ?? null;
        return {
          id,
          name: info.name,
          actor,
          tone: actor?.tone ?? info.tone,
          count: info.count,
        };
      })
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }, [
    searchMatchedObjectives,
    searchMatchedPrs,
    searchMatchedEvidences,
    searchMatchedArtifacts,
    searchMatchedFollowups,
    searchMatchedFollowupBatchGroups,
    selectedCommodoreId,
    actorByCommodoreId,
    villageByCommodoreId,
  ]);

  // Build theater filter options from search-matched data (scoped to selected commodore when active; never uses raw filesystem paths).
  const theaterOptions = useMemo<readonly TheaterFilterOption[]>(() => {
    const counts = new Map<string, { label: string; count: number }>();
    const bump = (commodoreId: string, theaterId: string, theaterLabel: string, delta = 1) => {
      if (selectedCommodoreId !== "all" && commodoreId !== selectedCommodoreId) return;
      if (!theaterId || !theaterLabel || delta <= 0) return;
      const existing = counts.get(theaterId);
      if (existing) {
        existing.count += delta;
      } else {
        counts.set(theaterId, { label: theaterLabel, count: delta });
      }
    };
    for (const item of searchMatchedObjectives) bump(item.commodoreId, item.theaterId, item.theaterLabel);
    for (const item of searchMatchedPrs) bump(item.commodoreId, item.theaterId, item.theaterLabel);
    for (const item of searchMatchedEvidences) bump(item.commodoreId, item.theaterId, item.theaterLabel);
    for (const item of searchMatchedArtifacts) bump(item.commodoreId, item.theaterId, item.theaterLabel);
    for (const item of searchMatchedFollowups) bump(item.commodoreId, item.theaterId, item.theaterLabel);
    for (const group of searchMatchedFollowupBatchGroups) {
      bump(group.commodoreId, group.theaterId, group.theaterLabel, batchGroupDisplayCount(group));
    }

    return [...counts.entries()]
      .map(([id, info]) => ({ id, label: info.label, count: info.count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  }, [
    searchMatchedObjectives,
    searchMatchedPrs,
    searchMatchedEvidences,
    searchMatchedArtifacts,
    searchMatchedFollowups,
    searchMatchedFollowupBatchGroups,
    selectedCommodoreId,
  ]);

  const effectiveTheaterId = useMemo(() => {
    if (selectedTheaterId === "all") return "all";
    return theaterOptions.some((opt) => opt.id === selectedTheaterId) ? selectedTheaterId : "all";
  }, [selectedTheaterId, theaterOptions]);

  const matchesFilters = useCallback(
    (commodoreId: string, theaterId: string) => {
      if (selectedCommodoreId !== "all" && commodoreId !== selectedCommodoreId) return false;
      if (effectiveTheaterId !== "all" && theaterId !== effectiveTheaterId) return false;
      return true;
    },
    [selectedCommodoreId, effectiveTheaterId],
  );

  const filteredObjectives = useMemo(
    () => searchMatchedObjectives.filter((item) => matchesFilters(item.commodoreId, item.theaterId)),
    [searchMatchedObjectives, matchesFilters],
  );
  const filteredPrs = useMemo(
    () => searchMatchedPrs.filter((item) => matchesFilters(item.commodoreId, item.theaterId)),
    [searchMatchedPrs, matchesFilters],
  );
  const filteredEvidences = useMemo(
    () => searchMatchedEvidences.filter((item) => matchesFilters(item.commodoreId, item.theaterId)),
    [searchMatchedEvidences, matchesFilters],
  );
  const filteredArtifacts = useMemo(
    () => searchMatchedArtifacts.filter((item) => matchesFilters(item.commodoreId, item.theaterId)),
    [searchMatchedArtifacts, matchesFilters],
  );
  const filteredFollowups = useMemo(
    () => searchMatchedFollowups.filter((item) => matchesFilters(item.commodoreId, item.theaterId)),
    [searchMatchedFollowups, matchesFilters],
  );
  const filteredFollowupBatchGroups = useMemo(
    () => searchMatchedFollowupBatchGroups.filter((group) => matchesFilters(group.commodoreId, group.theaterId)),
    [searchMatchedFollowupBatchGroups, matchesFilters],
  );
  const filteredFollowupBatchItemCount = useMemo(
    () => filteredFollowupBatchGroups.reduce((sum, group) => sum + batchGroupDisplayCount(group), 0),
    [filteredFollowupBatchGroups],
  );

  const hasAnyUnfilteredContent =
    allObjectives.length > 0
    || allPrs.length > 0
    || allEvidences.length > 0
    || allArtifacts.length > 0
    || allFollowups.length > 0
    || allFollowupBatchGroups.length > 0
    || data.completedMissions.length > 0;

  const hasAnyFilteredContent =
    filteredObjectives.length > 0
    || filteredPrs.length > 0
    || filteredEvidences.length > 0
    || filteredArtifacts.length > 0
    || filteredFollowups.length > 0
    || filteredFollowupBatchGroups.length > 0;

  const activeCommodoreOption = useMemo(
    () => commodoreOptions.find((opt) => opt.id === selectedCommodoreId) ?? null,
    [commodoreOptions, selectedCommodoreId],
  );

  // 섹션·필터·검색 조건이 바뀌면 추가 확장량을 즉시 0으로 리셋해 대량 DOM 잔류를 차단한다.
  const paginationScopeKey = `${section}|${selectedCommodoreId}|${effectiveTheaterId}|${normalizedSearch}`;
  const activeExtraLimits = extraLimitsState.key === paginationScopeKey ? extraLimitsState.extra : {};
  const pageStep = section === "all" ? ALL_SECTION_PAGE_STEP : SINGLE_SECTION_PAGE_STEP;

  const limitFor = (bucket: ProgressiveBucketKey): number => {
    const base = section === "all" ? ALL_SECTION_INITIAL_LIMITS[bucket] : SINGLE_SECTION_INITIAL_LIMIT;
    return base + (activeExtraLimits[bucket] ?? 0);
  };

  const handleLoadMore = useCallback(
    (bucket: ProgressiveBucketKey) => {
      setExtraLimitsState((prev) => {
        const currentExtra = prev.key === paginationScopeKey ? prev.extra : {};
        return {
          key: paginationScopeKey,
          extra: {
            ...currentExtra,
            [bucket]: (currentExtra[bucket] ?? 0) + pageStep,
          },
        };
      });
    },
    [paginationScopeKey, pageStep],
  );

  const handleJumpSection = useCallback((sec: Exclude<WorldTrophyHallSection, "all">) => {
    setSection(sec);
  }, []);

  const visibleObjectives = useMemo(
    () => filteredObjectives.slice(0, limitFor("objectives")),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- limitFor uses section and activeExtraLimits.objectives
    [filteredObjectives, section, activeExtraLimits.objectives],
  );
  const visiblePrs = useMemo(
    () => filteredPrs.slice(0, limitFor("prs")),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- limitFor uses section and activeExtraLimits.prs
    [filteredPrs, section, activeExtraLimits.prs],
  );
  const visibleEvidences = useMemo(
    () => filteredEvidences.slice(0, limitFor("evidences")),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- limitFor uses section and activeExtraLimits.evidences
    [filteredEvidences, section, activeExtraLimits.evidences],
  );
  const visibleArtifacts = useMemo(
    () => filteredArtifacts.slice(0, limitFor("artifacts")),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- limitFor uses section and activeExtraLimits.artifacts
    [filteredArtifacts, section, activeExtraLimits.artifacts],
  );
  const visibleFollowups = useMemo(
    () => filteredFollowups.slice(0, limitFor("followups")),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- limitFor uses section and activeExtraLimits.followups
    [filteredFollowups, section, activeExtraLimits.followups],
  );
  const visibleFollowupBatchGroups = useMemo(
    () => filteredFollowupBatchGroups.slice(0, limitFor("followupBatches")),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- limitFor uses section and activeExtraLimits.followupBatches
    [filteredFollowupBatchGroups, section, activeExtraLimits.followupBatches],
  );

  const handleOpenInConsole = useCallback(
    (commodoreId: string, objectiveId: string) => {
      playDistrictSelect();
      deps.openObjectiveInConsole(commodoreId, objectiveId);
      suspendTheWorld();
    },
    [deps],
  );

  const handleOpenDetailFromTrophy = useCallback<TrophyOpenDetailFn>(
    (params) => {
      if (onOpenObjectiveDetail) {
        onOpenObjectiveDetail({
          objectiveId: params.objectiveId,
          commodoreId: params.commodoreId,
          section: params.section,
          intent: params.intent,
          openerKey: params.openerKey,
          fallbackSelector: ".the-world-quest-board .the-world-chat-icon-btn",
          returnToWorld: params.returnToWorld ?? true,
          questBoardContext: {
            tab: "completed",
            commodoreId: selectedCommodoreId === "all" ? null : selectedCommodoreId,
            section,
          },
        });
        return;
      }
      if (params.returnToWorld !== false && params.commodoreActorId) {
        playDistrictSelect();
        onInspectObjective(params.commodoreActorId, params.objectiveId);
        return;
      }
      if (params.commodoreId) {
        handleOpenInConsole(params.commodoreId, params.objectiveId);
      }
    },
    [handleOpenInConsole, onInspectObjective, onOpenObjectiveDetail, section, selectedCommodoreId],
  );

  const handleOpenFollowupTarget = useCallback(
    (commodoreId: string, commodoreActorId: string | null, targetObjectiveId: string) => {
      handleOpenDetailFromTrophy({
        objectiveId: targetObjectiveId,
        commodoreId,
        commodoreActorId,
        section: "brief",
        intent: "detail",
        openerKey: followupTargetOpenerKey(targetObjectiveId),
      });
    },
    [handleOpenDetailFromTrophy],
  );

  const handleAdoptFollowup = useCallback(
    async (fu: WorldOpenFollowupItem) => {
      if (!deps.adoptObjectiveFollowup) return;
      const key = followupKey(fu);
      setFollowupActions((prev) => ({ ...prev, [key]: { status: "adopting" } }));
      try {
        const result = await deps.adoptObjectiveFollowup(fu.objectiveId, fu.id, fu.rev, language);
        if (result.ok) {
          playDistrictSelect();
          setFollowupActions((prev) => {
            if (!(key in prev)) return prev;
            const next = { ...prev };
            delete next[key];
            return next;
          });
        } else {
          setFollowupActions((prev) => ({
            ...prev,
            [key]: { status: "error", error: result.error ?? t("followupUnknownError") },
          }));
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : t("followupUnknownError");
        setFollowupActions((prev) => ({
          ...prev,
          [key]: { status: "error", error: message },
        }));
      }
    },
    [deps, language, t],
  );

  const handleDiscardFollowup = useCallback(
    async (fu: WorldOpenFollowupItem) => {
      if (!deps.discardObjectiveFollowup) return;
      const key = followupKey(fu);
      setFollowupActions((prev) => ({ ...prev, [key]: { status: "discarding" } }));
      try {
        const result = await deps.discardObjectiveFollowup(fu.objectiveId, fu.id, language);
        if (result.ok) {
          setFollowupActions((prev) => {
            if (!(key in prev)) return prev;
            const next = { ...prev };
            delete next[key];
            return next;
          });
        } else {
          setFollowupActions((prev) => ({
            ...prev,
            [key]: { status: "error", error: result.error ?? t("followupUnknownError") },
          }));
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : t("followupUnknownError");
        setFollowupActions((prev) => ({
          ...prev,
          [key]: { status: "error", error: message },
        }));
      }
    },
    [deps, language, t],
  );

  const handleRetryFollowup = useCallback(
    async (objectiveId: string, batchId: string, candidateId: string) => {
      if (!deps.retryObjectiveFollowup) return;
      setFollowupRetryErrors((prev) => {
        if (!(objectiveId in prev)) return prev;
        const next = { ...prev };
        delete next[objectiveId];
        return next;
      });
      try {
        const result = await deps.retryObjectiveFollowup(objectiveId, batchId, candidateId, language);
        if (result.ok) {
          playDistrictSelect();
        } else {
          setFollowupRetryErrors((prev) => ({
            ...prev,
            [objectiveId]: result.error ?? t("followupUnknownError"),
          }));
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : t("followupUnknownError");
        setFollowupRetryErrors((prev) => ({
          ...prev,
          [objectiveId]: message,
        }));
      }
    },
    [deps, language, t],
  );

  const sectionCounts: Readonly<Record<WorldTrophyHallSection, number>> = {
    all:
      filteredObjectives.length
      + filteredPrs.length
      + filteredEvidences.length
      + filteredArtifacts.length
      + filteredFollowups.length
      + filteredFollowupBatchItemCount,
    prs: filteredPrs.length,
    evidences: filteredEvidences.length + filteredArtifacts.length,
    followups: filteredFollowups.length + filteredFollowupBatchItemCount,
  };
  const isSinglePrSection = section === "prs";

  const canAdoptApi = Boolean(deps.adoptObjectiveFollowup);
  const canDiscardApi = Boolean(deps.discardObjectiveFollowup);

  const commodoreSelectOptions = useMemo<readonly SelectOption[]>(
    () => [
      { value: "all", label: t("filterCommodoreAll") },
      ...commodoreOptions.map((opt) => ({
        value: opt.id,
        label: `${opt.name} (${opt.count})`,
      })),
    ],
    [commodoreOptions, t],
  );

  const theaterSelectOptions = useMemo<readonly SelectOption[]>(
    () => [
      { value: "all", label: t("filterTheaterAll") },
      ...theaterOptions.map((opt) => ({
        value: opt.id,
        label: `${opt.label} (${opt.count})`,
      })),
    ],
    [theaterOptions, t],
  );

  if (!hasAnyUnfilteredContent && !trophyHall?.loading) {
    return (
      <div className="the-world-th-root" data-trophy-hall="true">
        <div className="the-world-th-empty">
          <WorldIcon name="trophy" size={24} tone="amber" />
          <span>{t("emptyAll")}</span>
        </div>
      </div>
    );
  }

  return (
    <div className="the-world-th-root" data-trophy-hall="true">
      {/* 검색 + 사령관·구역 드롭다운 필터 & 섹션 전환 통합 1행 */}
      <div className="the-world-th-toolbar is-single-row">
        <div
          className="the-world-th-section-tabs"
          role="tablist"
          aria-label={t("sectionTabsAria")}
        >
          {ALL_SECTIONS.map((sec) => {
            const active = section === sec;
            return (
              <button
                key={sec}
                type="button"
                role="tab"
                aria-selected={active}
                data-trophy-section-tab={sec}
                className={`the-world-th-section-chip${active ? " is-active" : ""}`}
                onClick={() => {
                  playDistrictSelect();
                  setSection(sec);
                }}
              >
                <span>{getSectionLabel(sec, t)}</span>
                <span className="the-world-th-chip-count">{sectionCounts[sec]}</span>
              </button>
            );
          })}
        </div>

        <div className="the-world-th-search-wrap">
          <WorldIcon name="inspect" size={13} tone="cerulean" />
          <input
            ref={searchInputRef}
            type="text"
            role="searchbox"
            className="the-world-th-search-input"
            data-trophy-search-input="true"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape") {
                e.preventDefault();
                if (searchQuery.length > 0) {
                  setSearchQuery("");
                } else {
                  e.currentTarget.blur();
                }
              }
            }}
            placeholder={t("searchPlaceholder")}
            aria-label={t("searchAria")}
          />
          <span
            className={isSinglePrSection || !normalizedSearch ? "the-world-th-sr-only" : "the-world-th-search-count"}
            role="status"
            data-trophy-search-count={normalizedSearch ? "true" : undefined}
          >
            {normalizedSearch ? t("searchResultCount", { count: sectionCounts[section] }) : null}
          </span>
          {searchQuery.length > 0 ? (
            <button
              type="button"
              className="the-world-th-search-clear"
              data-trophy-search-clear="true"
              aria-label={t("searchClearAria")}
              onClick={() => {
                setSearchQuery("");
                searchInputRef.current?.focus();
              }}
            >
              <WorldIcon name="close" size={11} />
            </button>
          ) : null}
        </div>

        {commodoreOptions.length > 0 ? (
          <TrophyHallSelect
            value={selectedCommodoreId}
            options={commodoreSelectOptions}
            ariaLabel={t("filterCommodoreAria")}
            dataAttr="commodore"
            onChange={(val) => {
              playDistrictSelect();
              setSelectedCommodoreId(val);
              setSelectedTheaterId("all");
            }}
          />
        ) : null}

        {theaterOptions.length > 0 ? (
          <TrophyHallSelect
            value={effectiveTheaterId}
            options={theaterSelectOptions}
            ariaLabel={t("filterTheaterAria")}
            dataAttr="theater"
            onChange={(val) => {
              playDistrictSelect();
              setSelectedTheaterId(val);
            }}
          />
        ) : null}

        {(activeCommodoreOption || effectiveTheaterId !== "all") ? (
          <button
            type="button"
            className="the-world-th-filter-clear"
            onClick={() => {
              playDistrictSelect();
              setSelectedCommodoreId("all");
              setSelectedTheaterId("all");
            }}
          >
            <WorldIcon name="close" size={10} tone="warn" />
            <span>
              {activeCommodoreOption
                ? t("filterCommodoreClear", { name: activeCommodoreOption.name })
                : t("filterResetAll")}
            </span>
          </button>
        ) : null}
      </div>

      {trophyHall?.loading ? (
        <div className="the-world-th-loading" role="status">
          <WorldIcon name="clock" size={13} tone="cerulean" />
          <span>{t("loadingHint")}</span>
        </div>
      ) : null}

      {/* 섹션 본문 */}
      {section === "all" && !hasAnyFilteredContent ? (
        <div className="the-world-th-empty">
          <WorldIcon name="trophy" size={24} tone="amber" />
          <span>
            {normalizedSearch.length > 0
              ? t("emptySearch", { query: searchQuery.trim() })
              : t("emptyFiltered")}
          </span>
          {(selectedCommodoreId !== "all" || effectiveTheaterId !== "all" || normalizedSearch.length > 0) ? (
            <button
              type="button"
              className="the-world-th-btn"
              onClick={() => {
                setSelectedCommodoreId("all");
                setSelectedTheaterId("all");
                setSearchQuery("");
              }}
            >
              <span>{t("filterResetAll")}</span>
            </button>
          ) : null}
        </div>
      ) : null}

      {/* 완료·보관 목표 카드 (전체 탭) */}
      {section === "all" && filteredObjectives.length > 0 ? (
        <section className="the-world-th-section" data-trophy-section="objectives">
          <div className="the-world-th-section-head">
            <h3 className="the-world-th-section-title">
              <WorldIcon name="trophy" size={13} tone="amber" />
              <span>{t("headingObjectives")}</span>
              <span className="the-world-th-section-count">{filteredObjectives.length}</span>
            </h3>
          </div>
          <div className="the-world-th-list">
            {visibleObjectives.map((item) => {
              const actor = actorByCommodoreId.get(item.commodoreId);
              return (
                <TrophyObjectiveCard
                  key={item.objectiveId}
                  item={item}
                  village={villageByCommodoreId.get(item.commodoreId) ?? null}
                  ownerTone={actor?.tone ?? item.commodoreTone}
                  language={language}
                  t={t}
                  retroOpen={Boolean(expandedRetroIds[item.objectiveId])}
                  onToggleRetro={handleToggleRetro}
                  onWarpToVillage={onWarpToVillage}
                  onVisitCommodore={onVisitCommodore}
                  onOpenDialogue={onOpenDialogue}
                  onOpenDetail={handleOpenDetailFromTrophy}
                  onClose={onClose}
                />
              );
            })}
          </div>
          <TrophyLoadMoreBar
            bucket="objectives"
            shown={visibleObjectives.length}
            total={filteredObjectives.length}
            step={pageStep}
            sectionLabel={t("headingObjectives")}
            t={t}
            onLoadMore={handleLoadMore}
          />
        </section>
      ) : null}

      {/* ① PR 현황 */}
      {(isSinglePrSection || (section === "all" && filteredPrs.length > 0)) ? (
        <section className="the-world-th-section" data-trophy-section="prs">
          {isSinglePrSection ? (
            <h3 className="the-world-th-sr-only">{t("headingPrs")}</h3>
          ) : (
            <div className="the-world-th-section-head">
              <h3 className="the-world-th-section-title">
                <WorldIcon name="flag" size={13} tone="plum" />
                <span>{t("headingPrs")}</span>
                <span className="the-world-th-section-count">{filteredPrs.length}</span>
              </h3>
            </div>
          )}
          {filteredPrs.length === 0 ? (
            <div className="the-world-th-empty">
              <WorldIcon name="flag" size={20} tone="plum" />
              <span>
                {normalizedSearch.length > 0
                  ? t("emptySearch", { query: searchQuery.trim() })
                  : t("emptyPrs")}
              </span>
              {normalizedSearch.length > 0 ? (
                <button
                  type="button"
                  className="the-world-th-btn"
                  onClick={() => setSearchQuery("")}
                >
                  <span>{t("filterResetAll")}</span>
                </button>
              ) : null}
            </div>
          ) : (
            <>
              <div className="the-world-th-list">
                {visiblePrs.map((pr) => {
                  const actor = actorByCommodoreId.get(pr.commodoreId);
                  return (
                    <TrophyPrCard
                      key={pr.id}
                      pr={pr}
                      ownerTone={actor?.tone ?? pr.commodoreTone}
                      t={t}
                      onOpenDetail={handleOpenDetailFromTrophy}
                    />
                  );
                })}
              </div>
              <TrophyLoadMoreBar
                bucket="prs"
                shown={visiblePrs.length}
                total={filteredPrs.length}
                step={pageStep}
                sectionLabel={t("sectionPrs")}
                t={t}
                onLoadMore={handleLoadMore}
                jumpSection={section === "all" ? "prs" : undefined}
                onJumpSection={section === "all" ? handleJumpSection : undefined}
              />
            </>
          )}
        </section>
      ) : null}

      {/* ② 봉인 결과물 & 아티팩트 */}
      {(section === "evidences"
        || (section === "all" && (filteredEvidences.length > 0 || filteredArtifacts.length > 0))) ? (
        <section className="the-world-th-section" data-trophy-section="evidences">
          <div className="the-world-th-section-head">
            <h3 className="the-world-th-section-title">
              <WorldIcon name="camera" size={13} tone="cerulean" />
              <span>{t("headingEvidences")}</span>
              <span className="the-world-th-section-count">{filteredEvidences.length}</span>
            </h3>
          </div>
          {filteredEvidences.length === 0 && filteredArtifacts.length === 0 ? (
            <div className="the-world-th-empty">
              <WorldIcon name="camera" size={20} tone="cerulean" />
              <span>
                {normalizedSearch.length > 0
                  ? t("emptySearch", { query: searchQuery.trim() })
                  : t("emptyEvidences")}
              </span>
              {normalizedSearch.length > 0 ? (
                <button
                  type="button"
                  className="the-world-th-btn"
                  onClick={() => setSearchQuery("")}
                >
                  <span>{t("filterResetAll")}</span>
                </button>
              ) : null}
            </div>
          ) : (
            <>
              {filteredEvidences.length > 0 ? (
                <>
                  <div className="the-world-th-evidence-grid">
                    {visibleEvidences.map((ev) => {
                      const actor = actorByCommodoreId.get(ev.commodoreId);
                      return (
                        <TrophyEvidenceCard
                          key={ev.id}
                          ev={ev}
                          ownerTone={actor?.tone ?? ev.commodoreTone}
                          t={t}
                          onOpenPreview={handleOpenPreview}
                          onOpenDetail={handleOpenDetailFromTrophy}
                        />
                      );
                    })}
                  </div>
                  <TrophyLoadMoreBar
                    bucket="evidences"
                    shown={visibleEvidences.length}
                    total={filteredEvidences.length}
                    step={pageStep}
                    sectionLabel={t("sectionEvidences")}
                    t={t}
                    onLoadMore={handleLoadMore}
                    jumpSection={section === "all" ? "evidences" : undefined}
                    onJumpSection={section === "all" ? handleJumpSection : undefined}
                  />
                </>
              ) : null}
              {filteredArtifacts.length > 0 ? (
                <div className="the-world-th-section">
                  <h4 className="the-world-th-section-title">
                    <WorldIcon name="portalExit" size={12} tone="amber" />
                    <span>{t("headingArtifacts")}</span>
                    <span className="the-world-th-section-count">{filteredArtifacts.length}</span>
                  </h4>
                  <div className="the-world-th-list">
                    {visibleArtifacts.map((artifact) => {
                      const actor = actorByCommodoreId.get(artifact.commodoreId);
                      return (
                        <TrophyArtifactCard
                          key={artifact.id}
                          artifact={artifact}
                          ownerTone={actor?.tone ?? artifact.commodoreTone}
                          t={t}
                          onOpenDetail={handleOpenDetailFromTrophy}
                        />
                      );
                    })}
                  </div>
                  <TrophyLoadMoreBar
                    bucket="artifacts"
                    shown={visibleArtifacts.length}
                    total={filteredArtifacts.length}
                    step={pageStep}
                    sectionLabel={t("headingArtifacts")}
                    t={t}
                    onLoadMore={handleLoadMore}
                  />
                </div>
              ) : null}
            </>
          )}
        </section>
      ) : null}

      {/* ③ 후속 안건 & 원본 배치 처리 현황 */}
      {(section === "followups"
        || (section === "all" && (filteredFollowups.length > 0 || filteredFollowupBatchGroups.length > 0))) ? (
        <section className="the-world-th-section" data-trophy-section="followups">
          {(filteredFollowups.length > 0 || filteredFollowupBatchGroups.length === 0) ? (
            <div className="the-world-th-section-head">
              <h3 className="the-world-th-section-title">
                <WorldIcon name="sparkle" size={13} tone="amber" />
                <span>{t("headingFollowups")}</span>
                <span className="the-world-th-section-count">{filteredFollowups.length}</span>
              </h3>
            </div>
          ) : null}
          {filteredFollowups.length === 0 && filteredFollowupBatchGroups.length === 0 ? (
            <div className="the-world-th-empty">
              <WorldIcon name="sparkle" size={20} tone="amber" />
              <span>
                {normalizedSearch.length > 0
                  ? t("emptySearch", { query: searchQuery.trim() })
                  : t("emptyFollowups")}
              </span>
              {normalizedSearch.length > 0 ? (
                <button
                  type="button"
                  className="the-world-th-btn"
                  onClick={() => setSearchQuery("")}
                >
                  <span>{t("filterResetAll")}</span>
                </button>
              ) : null}
            </div>
          ) : (
            <>
              {filteredFollowups.length > 0 ? (
                <>
                  <div className="the-world-th-list">
                    {visibleFollowups.map((fu) => {
                      const key = followupKey(fu);
                      const actionState = followupActions[key] ?? IDLE_FOLLOWUP_STATE;
                      const actor = actorByCommodoreId.get(fu.commodoreId);
                      return (
                        <TrophyFollowupCard
                          key={key}
                          fu={fu}
                          ownerTone={actor?.tone ?? fu.commodoreTone}
                          language={language}
                          t={t}
                          actionState={actionState}
                          isExpanded={Boolean(expandedFollowupIds[key])}
                          canAdoptApi={canAdoptApi}
                          canDiscardApi={canDiscardApi}
                          renderDiscardButton={deps.renderFollowupDiscardButton}
                          onToggleExpand={handleToggleFollowup}
                          onAdopt={handleAdoptFollowup}
                          onDiscard={handleDiscardFollowup}
                          onOpenDetail={handleOpenDetailFromTrophy}
                        />
                      );
                    })}
                  </div>
                  <TrophyLoadMoreBar
                    bucket="followups"
                    shown={visibleFollowups.length}
                    total={filteredFollowups.length}
                    step={pageStep}
                    sectionLabel={t("sectionFollowups")}
                    t={t}
                    onLoadMore={handleLoadMore}
                    jumpSection={section === "all" ? "followups" : undefined}
                    onJumpSection={section === "all" ? handleJumpSection : undefined}
                  />
                </>
              ) : null}

              {filteredFollowupBatchGroups.length > 0 ? (
                <div className="the-world-th-section" data-trophy-section="followup-batches">
                  <div className="the-world-th-section-head">
                    <h4 className="the-world-th-section-title">
                      <WorldIcon name="trophy" size={12} tone="moss" />
                      <span>{t("headingFollowupBatches")}</span>
                      <span className="the-world-th-section-count">{filteredFollowupBatchItemCount}</span>
                    </h4>
                  </div>
                  <div className="the-world-th-list">
                    {visibleFollowupBatchGroups.map((group) => {
                      const actor = actorByCommodoreId.get(group.commodoreId);
                      return (
                        <TrophyFollowupBatchGroupCard
                          key={group.objectiveId}
                          group={group}
                          ownerTone={actor?.tone ?? group.commodoreTone}
                          language={language}
                          t={t}
                          retryError={followupRetryErrors[group.objectiveId]}
                          renderBatchResults={deps.renderFollowupBatchResults}
                          onRetry={handleRetryFollowup}
                          onOpenTarget={handleOpenFollowupTarget}
                          onOpenDetail={handleOpenDetailFromTrophy}
                        />
                      );
                    })}
                  </div>
                  <TrophyLoadMoreBar
                    bucket="followupBatches"
                    shown={visibleFollowupBatchGroups.length}
                    total={filteredFollowupBatchGroups.length}
                    step={pageStep}
                    sectionLabel={t("headingFollowupBatches")}
                    t={t}
                    onLoadMore={handleLoadMore}
                    jumpSection={section === "all" ? "followups" : undefined}
                    onJumpSection={section === "all" ? handleJumpSection : undefined}
                  />
                </div>
              ) : null}
            </>
          )}
        </section>
      ) : null}

      {/* 인월드 결과물 확대·마크다운 미리보기 모달 */}
      {previewItem ? (
        <div
          ref={previewBackdropRef}
          className="the-world-th-preview-backdrop"
          data-trophy-preview-modal={previewItem.isImage ? "image" : "markdown"}
          onPointerDown={(e) => {
            e.stopPropagation();
            if (e.target === previewBackdropRef.current) closePreview();
          }}
          onWheel={(e) => e.stopPropagation()}
        >
          <div
            ref={previewDialogRef}
            className="the-world-th-preview-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={
              previewItem.isImage
                ? t("previewImageDialogAria", { name: previewItem.label || previewItem.name })
                : t("previewReportDialogAria", { name: previewItem.label || previewItem.name })
            }
            onPointerDown={(e) => e.stopPropagation()}
          >
            <header className="the-world-th-preview-head">
              <div className="the-world-th-preview-title-wrap">
                <h3 className="the-world-th-preview-title">
                  {previewItem.label || previewItem.name}
                </h3>
                <div className="the-world-th-preview-sub">
                  {previewItem.commodoreName}
                  {previewItem.theaterLabel ? ` · ${previewItem.theaterLabel}` : ""}
                   · <SwarmGlyph mode={previewItem.executionMode} />{previewItem.objectiveTitle} · {formatBytes(previewItem.bytes)}
                </div>
              </div>

              <div className="the-world-th-preview-controls">
                {!previewItem.isImage && deps.renderEvidencePreview ? (
                  <div
                    className="the-world-th-preview-seg"
                    role="group"
                    aria-label={t("previewModeAria")}
                  >
                    <button
                      type="button"
                      className={`the-world-th-preview-seg-btn${!previewPlain ? " is-active" : ""}`}
                      aria-pressed={!previewPlain}
                      onClick={() => setPreviewPlain(false)}
                    >
                      {t("previewModeFormatted")}
                    </button>
                    <button
                      type="button"
                      className={`the-world-th-preview-seg-btn${previewPlain ? " is-active" : ""}`}
                      aria-pressed={previewPlain}
                      onClick={() => setPreviewPlain(true)}
                    >
                      {t("previewModeRaw")}
                    </button>
                  </div>
                ) : null}

                <button
                  type="button"
                  className="the-world-th-btn"
                  aria-label={t("previewCloseAria")}
                  onClick={closePreview}
                >
                  <WorldIcon name="close" size={12} />
                  <span>{t("previewCloseBtn")}</span>
                </button>
              </div>
            </header>

            <div className="the-world-th-preview-body">
              {previewItem.isImage ? (
                <div className="the-world-th-preview-image-wrap">
                  <img
                    className="the-world-th-preview-image"
                    src={previewItem.mediaUrl}
                    alt={previewItem.label || previewItem.name}
                  />
                  {previewItem.note ? (
                    <p className="the-world-th-note">{previewItem.note}</p>
                  ) : null}
                </div>
              ) : deps.renderEvidencePreview ? (
                deps.renderEvidencePreview({
                  objectiveId: previewItem.objectiveId,
                  resultId: previewItem.id,
                  evidenceId: previewItem.evidenceId,
                  fileName: previewItem.name,
                  language,
                  plain: previewPlain,
                })
              ) : (
                <div className="the-world-th-empty">
                  <span>{t("previewUnavailable")}</span>
                  <a
                    className="the-world-th-btn is-accent"
                    href={previewItem.mediaUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <span>{t("previewOpenRawLink")}</span>
                  </a>
                </div>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export const WorldTrophyHall = memo(WorldTrophyHallInner, (prev, next) => (
  prev.data.trophyHall === next.data.trophyHall
  && (prev.data.completedMissions.length > 0) === (next.data.completedMissions.length > 0)
  && prev.villages === next.villages
  && prev.deps === next.deps
  && prev.initialCommodoreId === next.initialCommodoreId
  && prev.initialSection === next.initialSection
  && prev.onVisitCommodore === next.onVisitCommodore
  && prev.onOpenDialogue === next.onOpenDialogue
  && prev.onInspectObjective === next.onInspectObjective
  && prev.onOpenObjectiveDetail === next.onOpenObjectiveDetail
  && prev.onWarpToVillage === next.onWarpToVillage
  && prev.onClose === next.onClose
  && sameCommodoreActors(prev.actors, next.actors)
));
