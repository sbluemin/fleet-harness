import type { ExecutionMode } from "@fleet-console/protocol/features/objectives/shared/types";
import { SwarmGlyph } from "../../../objectives/client/swarm-glyph.js";
import type { ConsoleLocale } from "@fleet-console/i18n";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { memo, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";

import { MongleAvatar } from "../../../workspace/client/components/mongle-avatar.js";
import type { WorldUniqueTheaterEntry } from "../../shared/world-theater-aggregation.js";
import type {
  WorldActorSpec,
  WorldDevelopmentTier,
  WorldDistrictSpec,
  WorldTheaterStatus,
  WorldVillageBiome,
  WorldVillageEmblem,
  WorldVillageLandmark,
  WorldVillageSpec,
} from "../../shared/world-types.js";
import { playDistrictHover, playDistrictSelect, playFlagPlant } from "../engine/world-audio.js";
import type { WorldCommodoreInboxPageId, WorldSurfaceCommodoreInboxHandler } from "../deps.js";
import { getWorldT, type TheWorldMessageKey } from "../i18n/index.js";
import {
  cycleDistrictStyleVariant,
  requestChatMention,
  resolveWorldActorEffectiveHat,
  setDistrictNote,
  setOperationFlag,
  setVillageBiome,
  setVillageEmblem,
  setVillageLandmark,
  togglePinnedDestination,
  useOperationFlag,
  usePinnedDestinations,
  useWorldStore,
  type WorldOperationFlag,
  type WorldOperationFlagDeployInput,
} from "../world-store.js";
import { WorldIcon, type WorldIconName, type WorldIconTone } from "./world-icons.js";

export type { WorldOperationFlagDeployInput };

export interface WorldDistrictLinkedObjective {
  readonly executionMode?: ExecutionMode | undefined;
  readonly id: string;
  readonly title: string;
  readonly status?: string | undefined;
  readonly commodoreId?: string | undefined;
  readonly commodoreName?: string | undefined;
  readonly progressDone?: number | undefined;
  readonly progressTotal?: number | undefined;
  readonly pendingCriteria?: number | undefined;
}

export interface WorldDistrictOrderInput {
  readonly commodoreId: string;
  readonly commodoreName: string;
  readonly theaterId: string;
  readonly districtLabel: string;
  readonly title: string;
  readonly brief: string;
  readonly autoStart: boolean;
}

export interface WorldDistrictInspectorProps {
  readonly district: WorldDistrictSpec;
  readonly village: WorldVillageSpec | null;
  readonly commodoreActor: WorldActorSpec | null;
  readonly actors?: readonly WorldActorSpec[] | undefined;
  readonly linkedObjectives: readonly WorldDistrictLinkedObjective[];
  /** 동일 `theaterId`를 2명 이상의 사령관이 공유할 때 전달되는 공동 협업 아틀라스 항목. */
  readonly sharedTheater?: WorldUniqueTheaterEntry | null | undefined;
  /** 공유 극장 전체 사령관에 걸쳐 통합 집계된 연결 목표 목록. */
  readonly sharedLinkedObjectives?: readonly WorldDistrictLinkedObjective[] | undefined;
  /** 이 공유 극장의 3D 하늘 연결선이 현재 켜져 있는지 여부. */
  readonly sharedArcActive?: boolean | undefined;
  readonly locale: ConsoleLocale | undefined;
  readonly refreshing?: boolean | undefined;
  readonly districtNote?: string | undefined;
  readonly onClose: () => void;
  readonly onRefreshMetrics: () => void;
  readonly onMentionCommodore: (actorId: string, districtLabel?: string) => void;
  readonly onInspectGitChanges?: ((actorId: string, district: WorldDistrictSpec) => void) | undefined;
  readonly onTeleportToDistrict: (x: number, z: number, label: string) => void;
  readonly onSelectDistrict?: ((district: WorldDistrictSpec, village: WorldVillageSpec) => void) | undefined;
  readonly onVisitCoOwnerDistrict?: ((district: WorldDistrictSpec, village: WorldVillageSpec) => void) | undefined;
  readonly onOpenCoOwnerRoundtable?: ((sharedTheater: WorldUniqueTheaterEntry) => void) | undefined;
  readonly onToggleSharedArc?: ((theaterId: string) => void) | undefined;
  readonly onOpenDialogue: (actorId: string) => void;
  readonly onFocusCommodore: (actorId: string) => void;
  readonly onOpenOwnerInbox?: WorldSurfaceCommodoreInboxHandler | undefined;
  readonly onOpenObjective: (commodoreActorId: string, objectiveId: string) => void;
  readonly onOrderObjective?: ((input: WorldDistrictOrderInput) => Promise<{ readonly ok: boolean; readonly error?: string | undefined }>) | undefined;
  readonly onSelectVillageBiome?: ((commodoreId: string, biome: WorldVillageBiome) => void) | undefined;
  readonly onChangeNote?: ((districtId: string, note: string) => void) | undefined;
  readonly operationFlag?: WorldOperationFlag | null | undefined;
  readonly onDeployOperationFlag?: ((input: WorldOperationFlagDeployInput) => void) | undefined;
  readonly onClearOperationFlag?: (() => void) | undefined;
  readonly onStatusBanner?: ((msg: string) => void) | undefined;
}

const VILLAGE_BIOMES: readonly {
  readonly id: WorldVillageBiome;
  readonly key: TheWorldMessageKey;
  readonly icon: WorldIconName;
  readonly tone: WorldIconTone;
}[] = [
  { id: "meadow", key: "theWorld.biome.meadow", icon: "leaf", tone: "moss" },
  { id: "sakura", key: "theWorld.biome.sakura", icon: "sakura", tone: "rose" },
  { id: "citadel", key: "theWorld.biome.citadel", icon: "crown", tone: "cerulean" },
  { id: "autumn", key: "theWorld.biome.autumn", icon: "fire", tone: "amber" },
  { id: "snow", key: "theWorld.biome.snow", icon: "snow", tone: "teal" },
];

interface VillageThemePreset {
  readonly id: string;
  readonly labelKey: TheWorldMessageKey;
  readonly icon: WorldIconName;
  readonly tone: WorldIconTone;
  readonly biome: WorldVillageBiome;
  readonly landmark: WorldVillageLandmark;
  readonly emblem: WorldVillageEmblem;
  readonly requiredStamps: number;
}

const VILLAGE_THEME_PRESETS: readonly VillageThemePreset[] = [
  {
    id: "winter-starry",
    labelKey: "theWorld.themePreset.winterStarry",
    icon: "snow",
    tone: "teal",
    biome: "snow",
    landmark: "clocktower",
    emblem: "star",
    requiredStamps: 0,
  },
  {
    id: "sakura-market",
    labelKey: "theWorld.themePreset.sakuraMarket",
    icon: "sakura",
    tone: "rose",
    biome: "sakura",
    landmark: "pavilion",
    emblem: "compass",
    requiredStamps: 0,
  },
  {
    id: "autumn-harvest",
    labelKey: "theWorld.themePreset.autumnHarvest",
    icon: "fire",
    tone: "amber",
    biome: "autumn",
    landmark: "campfire-lounge",
    emblem: "book",
    requiredStamps: 1,
  },
  {
    id: "starlight-citadel",
    labelKey: "theWorld.themePreset.starlightCitadel",
    icon: "crown",
    tone: "cerulean",
    biome: "citadel",
    landmark: "trophy",
    emblem: "crown",
    requiredStamps: 2,
  },
];

const TIER_NAME_KEYS: Readonly<Record<WorldDevelopmentTier, TheWorldMessageKey>> = {
  0: "theWorld.tier.0.name",
  1: "theWorld.tier.1.name",
  2: "theWorld.tier.2.name",
  3: "theWorld.tier.3.name",
  4: "theWorld.tier.4.name",
  5: "theWorld.tier.5.name",
};

const STATUS_KEYS: Readonly<Record<WorldTheaterStatus, TheWorldMessageKey>> = {
  available: "theWorld.district.statusAvailable",
  missing: "theWorld.district.statusMissing",
  unreadable: "theWorld.district.statusUnreadable",
};

const DISTRICT_STYLE_KEYS: Readonly<Record<1 | 2 | 3 | 4 | 5, readonly [TheWorldMessageKey, TheWorldMessageKey, TheWorldMessageKey]>> = {
  1: ["theWorld.district.style.1.0", "theWorld.district.style.1.1", "theWorld.district.style.1.2"],
  2: ["theWorld.district.style.2.0", "theWorld.district.style.2.1", "theWorld.district.style.2.2"],
  3: ["theWorld.district.style.3.0", "theWorld.district.style.3.1", "theWorld.district.style.3.2"],
  4: ["theWorld.district.style.4.0", "theWorld.district.style.4.1", "theWorld.district.style.4.2"],
  5: ["theWorld.district.style.5.0", "theWorld.district.style.5.1", "theWorld.district.style.5.2"],
};

const TIER_STEPS: readonly WorldDevelopmentTier[] = [1, 2, 3, 4, 5];

function formatNumber(n: number): string {
  return n.toLocaleString();
}

function formatGitBranchDisplay(branch: string | null, detached: boolean): string {
  if (detached) {
    return branch ? `HEAD · ${branch}` : "HEAD";
  }
  return branch ?? "HEAD";
}

function formatRelativeCommitTime(
  lastCommitAt: number,
  locale: ConsoleLocale | undefined,
  t: ReturnType<typeof getWorldT>,
): string {
  const diffMs = Math.max(0, Date.now() - lastCommitAt);
  if (diffMs < 60_000) return t("theWorld.district.gitTimeJustNow");
  if (diffMs < 3_600_000) {
    return t("theWorld.district.gitTimeMinutesAgo", { count: Math.floor(diffMs / 60_000) });
  }
  if (diffMs < 86_400_000) {
    return t("theWorld.district.gitTimeHoursAgo", { count: Math.floor(diffMs / 3_600_000) });
  }
  if (diffMs < 30 * 86_400_000) {
    return t("theWorld.district.gitTimeDaysAgo", { count: Math.floor(diffMs / 86_400_000) });
  }
  return new Intl.DateTimeFormat(locale === "en" ? "en-US" : "ko-KR", {
    month: "short",
    day: "numeric",
  }).format(new Date(lastCommitAt));
}

/**
 * 다크 크리스탈 스타일 「구역 정보 카드 (District Inspector)」.
 *
 * - 상단 핵심 정보 우선 배치: 규모(파일/폴더/Tier) · 연결된 목표 · 제독 메모 · 작전 깃발.
 * - 장식용 마을 테마 바이옴은 하단 접이식 섹션으로 정리.
 * - 보안 불변식: 원시 파일시스템 절대경로(`path`)는 절대 표시하지 않고
 *   `label` · `status` · 짧은 `theaterId` 뱃지만 노출한다.
 */
export const WorldDistrictInspector = memo(function WorldDistrictInspector({
  district,
  village,
  commodoreActor,
  actors = [],
  linkedObjectives,
  sharedTheater = null,
  sharedLinkedObjectives,
  sharedArcActive = false,
  locale,
  refreshing = false,
  districtNote = "",
  onClose,
  onRefreshMetrics,
  onMentionCommodore,
  onInspectGitChanges,
  onTeleportToDistrict,
  onSelectDistrict,
  onVisitCoOwnerDistrict,
  onOpenCoOwnerRoundtable,
  onToggleSharedArc,
  onFocusCommodore,
  onOpenOwnerInbox,
  onOpenObjective,
  onOrderObjective,
  onSelectVillageBiome,
  onChangeNote,
  operationFlag: operationFlagProp,
  onDeployOperationFlag,
  onClearOperationFlag,
  onStatusBanner: _onStatusBanner,
}: WorldDistrictInspectorProps) {
  const t = getWorldT(locale);
  const worldStore = useWorldStore();
  const pinnedDestinations = usePinnedDestinations();
  const districtPinKey = `d:${district.id}`;
  const isDistrictPinned = pinnedDestinations.includes(districtPinKey);
  const unlockedStampCount = worldStore.unlockedStamps.length;
  const storeOpFlag = useOperationFlag();
  const activeOpFlag = operationFlagProp !== undefined ? operationFlagProp : storeOpFlag;
  const isOpFlagHere = Boolean(
    activeOpFlag
    && (activeOpFlag.districtId === district.id
      || (!activeOpFlag.districtId && village && activeOpFlag.villageId === village.id)),
  );
  const commodoreActorId = commodoreActor?.id ?? `commodore:${district.commodoreId}`;
  const tierName = t(TIER_NAME_KEYS[district.tier]);
  const nextTier = district.tier < 5 ? ((district.tier + 1) as WorldDevelopmentTier) : null;
  const nextTierName = nextTier !== null ? t(TIER_NAME_KEYS[nextTier]) : "";
  const statusLabel = t(STATUS_KEYS[district.status]);
  const shortTheaterId = district.theaterId.slice(0, 8);
  const progressPct = Math.round(Math.max(0, Math.min(1, district.progress01)) * 100);
  const isScanning = refreshing || (!district.metricsLoaded && district.status === "available");
  const activeBiome: WorldVillageBiome = village?.biome ?? "meadow";
  const activeBiomeMeta = VILLAGE_BIOMES.find((b) => b.id === activeBiome) ?? VILLAGE_BIOMES[0]!;
  const [noteDraft, setNoteDraft] = useState(districtNote);
  const [opFlagFormOpen, setOpFlagFormOpen] = useState(false);
  const [opFlagDirective, setOpFlagDirective] = useState("");
  const [orderFormOpen, setOrderFormOpen] = useState(false);
  const [orderCommodoreId, setOrderCommodoreId] = useState(district.commodoreId);
  const [orderTitle, setOrderTitle] = useState("");
  const [orderBrief, setOrderBrief] = useState("");
  const [orderAutoStart, setOrderAutoStart] = useState(true);
  const [orderBusy, setOrderBusy] = useState(false);
  const [orderError, setOrderError] = useState<string | null>(null);
  const orderFormRef = useRef<HTMLFormElement | null>(null);
  const orderTitleRef = useRef<HTMLInputElement | null>(null);
  const [biomeExpanded, setBiomeExpanded] = useState(false);
  const [pendingInboxPage, setPendingInboxPage] = useState<WorldCommodoreInboxPageId | null>(null);
  const biomeSectionRef = useRef<HTMLDivElement | null>(null);
  const activeDistrictPillRef = useRef<HTMLButtonElement | null>(null);
  const routinesBtnRef = useRef<HTMLButtonElement | null>(null);
  const settingsBtnRef = useRef<HTMLButtonElement | null>(null);
  const inboxOwnerPickerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!biomeExpanded) return;
    biomeSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [biomeExpanded]);

  useEffect(() => {
    if (!orderFormOpen) return;
    const rafId = window.requestAnimationFrame(() => {
      orderFormRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
      orderTitleRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [orderFormOpen]);

  useEffect(() => {
    setNoteDraft(districtNote);
  }, [district.id, districtNote]);

  useEffect(() => {
    setOpFlagFormOpen(false);
    setOpFlagDirective("");
    setOrderFormOpen(false);
    setOrderCommodoreId(district.commodoreId);
    setOrderTitle("");
    setOrderBrief("");
    setOrderAutoStart(true);
    setOrderBusy(false);
    setOrderError(null);
    setPendingInboxPage(null);
  }, [district.commodoreId, district.id]);

  useEffect(() => {
    if (!pendingInboxPage) return;
    const rafId = window.requestAnimationFrame(() => {
      inboxOwnerPickerRef.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [pendingInboxPage]);

  useEffect(() => {
    activeDistrictPillRef.current?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [district.id]);

  const siblingDistricts = village?.districts ?? [];
  const showSiblingStrip = Boolean(village && onSelectDistrict && siblingDistricts.length >= 2);
  const currentSiblingIdx = siblingDistricts.findIndex((item) => item.id === district.id);
  const stepSiblingDistrict = (delta: -1 | 1) => {
    if (!village || !onSelectDistrict || siblingDistricts.length < 2) return;
    const baseIdx = currentSiblingIdx >= 0 ? currentSiblingIdx : 0;
    const next = siblingDistricts[(baseIdx + delta + siblingDistricts.length) % siblingDistricts.length]!;
    playDistrictHover();
    onSelectDistrict(next, village);
  };
  const isSharedTheater = Boolean(sharedTheater && sharedTheater.isShared && sharedTheater.owners.length >= 2);
  const effectiveSharedObjectives = isSharedTheater
    ? (sharedLinkedObjectives ?? linkedObjectives)
    : linkedObjectives;
  const actorByCommodoreId = new Map<string, WorldActorSpec>();
  for (const actor of actors) {
    if (actor.role === "commodore" && actor.commodoreId) {
      actorByCommodoreId.set(actor.commodoreId, actor);
    }
  }

  const cardRef = useRef<HTMLElement | null>(null);
  // 좁은 창에서는 상단 HUD가 두 줄로 접힌다. 그 아래에서 시작해야 구역 이름이 가리지 않는다.
  useLayoutEffect(() => {
    const card = cardRef.current;
    const hud = card?.closest(".the-world-root")?.querySelector<HTMLElement>(".the-world-hud-cluster");
    if (!card || !hud || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const parent = card.offsetParent;
      if (!parent) return;
      const bottom = Math.ceil(hud.getBoundingClientRect().bottom - parent.getBoundingClientRect().top);
      card.style.setProperty("--district-hud-bottom", `${bottom}px`);
    });
    observer.observe(hud);
    return () => observer.disconnect();
  }, []);
  const opFlagInputRef = useRef<HTMLInputElement | null>(null);

  usePopupDismiss({
    open: true,
    surfaceRef: cardRef,
    dismissOnOutsidePointer: false,
    outsidePolicy: "topmost",
    onDismiss: (reason, event) => {
      if (reason === "escape") {
        if (pendingInboxPage !== null) {
          const trigger = pendingInboxPage === "routines" ? routinesBtnRef.current : settingsBtnRef.current;
          setPendingInboxPage(null);
          trigger?.focus({ preventScroll: true });
          return;
        }
        const target = event?.target instanceof HTMLElement ? event.target : null;
        if (opFlagFormOpen && target && target === opFlagInputRef.current) {
          setOpFlagFormOpen(false);
          return;
        }
        if (
          target
          && cardRef.current?.contains(target)
          && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)
        ) {
          target.blur();
          return;
        }
      }
      onClose();
    },
  });

  useEffect(() => {
    if (!showSiblingStrip || !village || !onSelectDistrict) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (document.documentElement.hasAttribute("data-modal-open")) return;
      if (!event.altKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
      if (event.target instanceof HTMLElement) {
        const tag = event.target.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || event.target.isContentEditable) {
          return;
        }
      }
      const idx = siblingDistricts.findIndex((item) => item.id === district.id);
      if (idx < 0) return;
      event.preventDefault();
      event.stopPropagation();
      const delta = event.key === "ArrowRight" ? 1 : -1;
      const next = siblingDistricts[(idx + delta + siblingDistricts.length) % siblingDistricts.length]!;
      playDistrictHover();
      onSelectDistrict(next, village);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [district.id, onSelectDistrict, showSiblingStrip, siblingDistricts, village]);

  const commitNote = (nextValue: string) => {
    const trimmed = nextValue.trim();
    if (onChangeNote) {
      onChangeNote(district.id, trimmed);
    } else {
      setDistrictNote(district.id, trimmed);
    }
  };

  const handleNoteSubmit = (e: FormEvent) => {
    e.preventDefault();
    commitNote(noteDraft);
  };

  const handleSelectBiome = (biome: WorldVillageBiome) => {
    playDistrictHover();
    if (onSelectVillageBiome) {
      onSelectVillageBiome(district.commodoreId, biome);
    } else {
      setVillageBiome(district.commodoreId, biome);
    }
  };

  const hasFlagHere = isOpFlagHere;

  const handleDeployUnifiedFlag = (rawDirective: string) => {
    const directive = rawDirective.trim();
    const payload: WorldOperationFlagDeployInput = {
      villageId: village?.id ?? `village:${district.commodoreId}`,
      districtId: district.id,
      commodoreId: district.commodoreId,
      commodoreName: district.commodoreName,
      label: district.label,
      directive,
      x: district.x,
      z: district.z,
    };
    playFlagPlant();
    if (onDeployOperationFlag) {
      onDeployOperationFlag(payload);
    } else {
      setOperationFlag({
        ...payload,
        id: `opflag:${Date.now()}`,
        createdAt: Date.now(),
      });
    }
    setOpFlagDirective("");
    setOpFlagFormOpen(false);
  };

  const renderLinkedObjectiveChip = (obj: WorldDistrictLinkedObjective, showOwner: boolean) => {
    const statusLabel = obj.status === "criteria"
      ? t("theWorld.district.objectiveStatusCriteria")
      : obj.status === "fresh"
        ? t("theWorld.district.objectiveStatusFresh")
        : obj.status === "review"
          ? t("theWorld.district.objectiveStatusReview")
          : obj.status === "done"
            ? t("theWorld.district.objectiveStatusDone")
            : obj.status === "active"
              ? t("theWorld.district.objectiveStatusActive")
              : obj.status;
    const actionCue = obj.status === "review"
      ? t("theWorld.district.objectiveOpenReview")
      : obj.status === "criteria"
        ? t("theWorld.district.objectiveOpenCriteria")
        : null;
    const targetActorId = obj.commodoreId
      ? (actorByCommodoreId.get(obj.commodoreId)?.id ?? `commodore:${obj.commodoreId}`)
      : commodoreActorId;
    const needsDecision = obj.status === "review" || obj.status === "criteria";
    return (
      <button
        key={`${obj.commodoreId ?? ""}:${obj.id}`}
        type="button"
        className={`the-world-district-objective-chip${needsDecision ? " is-decision" : ""}`}
        data-objective-id={obj.id}
        data-objective-status={obj.status ?? ""}
        aria-label={t("theWorld.district.objectiveAria", { title: obj.title })}
        onClick={() => onOpenObjective(targetActorId, obj.id)}
      >
        <WorldIcon name="questMap" size={12} tone={needsDecision ? "amber" : "moss"} />
        {showOwner && obj.commodoreName ? (
          <span className="the-world-district-objective-owner">
            {obj.commodoreName}
          </span>
        ) : null}
        <span className="the-world-district-objective-title"><SwarmGlyph mode={obj.executionMode} />{obj.title}</span>
        {typeof obj.progressTotal === "number" && obj.progressTotal > 0 ? (
          <span className="the-world-district-objective-progress">
            {obj.progressDone ?? 0}/{obj.progressTotal}
          </span>
        ) : null}
        {statusLabel ? (
          <span
            className={`the-world-district-objective-status${obj.status ? ` is-${obj.status}` : ""}`}
          >
            {statusLabel}
          </span>
        ) : null}
        {actionCue ? (
          <span className="the-world-district-objective-cta" aria-hidden="true">
            {actionCue} ›
          </span>
        ) : null}
      </button>
    );
  };

  const handleOrderSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!onOrderObjective || orderBusy) return;
    const trimmedTitle = orderTitle.trim();
    if (!trimmedTitle) {
      setOrderError(t("theWorld.district.orderErrorEmpty"));
      orderTitleRef.current?.focus();
      return;
    }
    const chosenOwner = isSharedTheater && sharedTheater
      ? (sharedTheater.owners.find((o) => o.commodoreId === orderCommodoreId) ?? sharedTheater.owners[0])
      : null;
    const targetCommodoreId = chosenOwner?.commodoreId ?? district.commodoreId;
    const targetCommodoreName = chosenOwner?.commodoreName ?? district.commodoreName;
    setOrderBusy(true);
    setOrderError(null);
    try {
      const res = await onOrderObjective({
        commodoreId: targetCommodoreId,
        commodoreName: targetCommodoreName,
        theaterId: district.theaterId,
        districtLabel: district.label,
        title: trimmedTitle,
        brief: orderBrief.trim(),
        autoStart: orderAutoStart,
      });
      if (!res.ok) {
        setOrderError(t("theWorld.district.orderErrorFailed", { reason: res.error ?? "failed" }));
        return;
      }
      setOrderTitle("");
      setOrderBrief("");
      setOrderFormOpen(false);
    } catch (caught) {
      const reason = caught instanceof Error && caught.message ? caught.message : "failed";
      setOrderError(t("theWorld.district.orderErrorFailed", { reason }));
    } finally {
      setOrderBusy(false);
    }
  };

  const handleClearUnifiedFlag = () => {
    if (isOpFlagHere) {
      if (onClearOperationFlag) onClearOperationFlag();
      else setOperationFlag(null);
    }
  };

  const gitPulse = district.git;
  const gitCardState = gitPulse
    ? gitPulse.state
    : isScanning && !district.metricsLoaded
      ? "loading"
      : "unavailable";
  const gitBranchDisplay =
    gitPulse && gitPulse.state === "git"
      ? formatGitBranchDisplay(gitPulse.branch, gitPulse.detached)
      : null;

  const handleInspectGitClick = () => {
    if (!gitPulse || gitPulse.state !== "git") return;
    playDistrictSelect();
    if (onInspectGitChanges) {
      onInspectGitChanges(commodoreActorId, district);
      return;
    }
    const branchLabel = formatGitBranchDisplay(gitPulse.branch, gitPulse.detached);
    const prompt = gitPulse.dirtyCount > 0
      ? t("theWorld.district.gitInspectPromptDirty", {
          district: district.label,
          branch: branchLabel,
          count: gitPulse.dirtyCount,
        })
      : t("theWorld.district.gitInspectPromptClean", {
          district: district.label,
          branch: branchLabel,
        });
    requestChatMention(commodoreActorId, prompt, { appendDraft: true });
  };

  return (
    <aside
      ref={cardRef}
      className="the-world-district-card"
      role="dialog"
      aria-label={t("theWorld.district.inspectorAria", { name: district.label })}
      data-tone={district.tone}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <div className="the-world-crest" aria-hidden="true" />

      <header className="the-world-district-head">
        <div className="the-world-district-title-col">
          <div className="the-world-district-title-row">
            <span className="the-world-tone-dot" data-tone={district.tone} />
            <h2 className="the-world-district-name" title={district.label}>
              {district.label}
            </h2>
            <span className="the-world-district-tier-pill" data-tone={district.tone}>
              {t("theWorld.tier.badge", { tier: district.tier })}
            </span>
          </div>
          <div className="the-world-district-subrow">
            <span className="the-world-district-id-chip">#{shortTheaterId}</span>
            <span className={`the-world-district-status is-${district.status}`}>
              {district.status !== "available" ? <WorldIcon name="warning" size={11} tone="warn" /> : null}
              <span>{statusLabel}</span>
            </span>
            <span className="the-world-district-tier-name">{tierName}</span>
            {hasFlagHere ? (
              <span className="the-world-district-flag-chip">
                <WorldIcon name="flag" size={10} tone="amber" />
                <span>{t("theWorld.district.flagActive")}</span>
              </span>
            ) : null}
          </div>
        </div>

        <div className="the-world-district-head-actions">
          <button
            type="button"
            className={`the-world-chat-icon-btn${isDistrictPinned ? " is-pinned" : ""}`}
            aria-label={t(
              isDistrictPinned ? "theWorld.fastTravel.unpinAria" : "theWorld.fastTravel.pinAria",
              { name: district.label },
            )}
            aria-pressed={isDistrictPinned}
            title={t(
              isDistrictPinned ? "theWorld.fastTravel.unpinAria" : "theWorld.fastTravel.pinAria",
              { name: district.label },
            )}
            onClick={() => {
              playDistrictSelect();
              togglePinnedDestination(districtPinKey);
            }}
          >
            <WorldIcon name="pin" size={14} tone={isDistrictPinned ? "amber" : "inherit"} />
          </button>
          <button
            type="button"
            className="the-world-chat-icon-btn"
            aria-label={t("theWorld.district.teleportAria", { name: district.label })}
            title={t("theWorld.district.actionTeleport")}
            onClick={() => onTeleportToDistrict(district.x, district.z, district.label)}
          >
            <WorldIcon name="compass" size={14} tone="cerulean" />
          </button>
          <button
            type="button"
            className={`the-world-chat-icon-btn${isScanning ? " is-spinning" : ""}`}
            aria-label={t("theWorld.district.refreshAria")}
            title={t("theWorld.district.refreshTitle")}
            onClick={onRefreshMetrics}
          >
            <WorldIcon name="retry" size={14} tone="cerulean" />
          </button>
          <button
            type="button"
            className="the-world-chat-icon-btn"
            aria-label={t("theWorld.district.closeAria")}
            onClick={onClose}
          >
            <WorldIcon name="close" size={14} />
          </button>
        </div>
      </header>

      {showSiblingStrip && village && onSelectDistrict ? (
        <div className="the-world-district-switch-bar">
          <button
            type="button"
            className="the-world-district-switch-nav"
            aria-label={t("theWorld.district.switchPrevAria")}
            title={t("theWorld.district.switchPrevAria")}
            onClick={() => stepSiblingDistrict(-1)}
          >
            <span aria-hidden="true">‹</span>
          </button>
          <nav
            className="the-world-district-switch-strip"
            aria-label={t("theWorld.district.switchStripAria", { village: village.label })}
          >
            {siblingDistricts.map((item) => {
              const isCurrent = item.id === district.id;
              const itemStatus = item.hasError
                ? "error"
                : item.needsAttention
                  ? "attention"
                  : item.activeWorkStep
                    ? "working"
                    : "idle";
              return (
                <button
                  key={item.id}
                  ref={isCurrent ? activeDistrictPillRef : undefined}
                  type="button"
                  className={`the-world-district-switch-pill${isCurrent ? " is-active" : ""}`}
                  data-tone={item.tone}
                  aria-current={isCurrent ? "true" : undefined}
                  aria-label={t("theWorld.district.switchToAria", { name: item.label, tier: item.tier })}
                  onClick={() => {
                    if (isCurrent) return;
                    playDistrictHover();
                    onSelectDistrict(item, village);
                  }}
                >
                  <span className="the-world-tone-dot" data-tone={item.tone} />
                  <span className="the-world-district-switch-name">{item.label}</span>
                  <span className="the-world-district-switch-tier">T{item.tier}</span>
                  {itemStatus !== "idle" ? (
                    <span className={`the-world-drawer-switch-dot is-${itemStatus}`} aria-hidden="true" />
                  ) : null}
                </button>
              );
            })}
          </nav>
          <span
            className="the-world-district-switch-counter"
            aria-label={t("theWorld.district.switchCounterAria", {
              current: (currentSiblingIdx >= 0 ? currentSiblingIdx : 0) + 1,
              total: siblingDistricts.length,
            })}
          >
            {(currentSiblingIdx >= 0 ? currentSiblingIdx : 0) + 1}/{siblingDistricts.length}
          </span>
          <button
            type="button"
            className="the-world-district-switch-nav"
            aria-label={t("theWorld.district.switchNextAria")}
            title={t("theWorld.district.switchNextAria")}
            onClick={() => stepSiblingDistrict(1)}
          >
            <span aria-hidden="true">›</span>
          </button>
        </div>
      ) : null}

      <div className="the-world-district-body">
        {/* 담당 사령관 & 소속 마을 요약 칩 */}
        <div className="the-world-district-owner-block">
          <button
            type="button"
            className="the-world-district-owner"
            aria-label={t("theWorld.district.commodoreAria", { name: district.commodoreName })}
            onClick={() => onFocusCommodore(commodoreActorId)}
          >
            {commodoreActor ? (
              <MongleAvatar
                base={commodoreActor.baseId}
                tone={commodoreActor.tone}
                role={commodoreActor.role}
                state={commodoreActor.state}
                activity={commodoreActor.activity}
                hat={resolveWorldActorEffectiveHat(commodoreActor, worldStore.weatherMode)}
                size={24}
                label={commodoreActor.name}
                decorative
              />
            ) : (
              <span className="the-world-district-owner-fallback">
                <WorldIcon name="commodore" size={14} tone="amber" />
              </span>
            )}
            <div className="the-world-district-owner-meta">
              <span className="the-world-district-owner-name">{district.commodoreName}</span>
              {village ? (
                <span className="the-world-district-owner-sub">
                  {t("theWorld.village.signSubtitle", {
                    tier: village.overallTier,
                    count: village.districts.length,
                  })}
                </span>
              ) : null}
            </div>
            <WorldIcon name="approach" size={13} tone="cerulean" />
          </button>

          {onOpenOwnerInbox ? (
            <div className="the-world-district-owner-inbox" role="group" aria-label={district.commodoreName}>
              <button
                ref={routinesBtnRef}
                type="button"
                className={`the-world-district-inbox-btn${pendingInboxPage === "routines" ? " is-active" : ""}`}
                data-testid="world-district-open-routines"
                data-world-detail-opener={`district:${district.id}:inbox:routines`}
                aria-expanded={isSharedTheater ? pendingInboxPage === "routines" : undefined}
                aria-label={t("theWorld.district.openConsoleRoutinesAria", { name: district.commodoreName })}
                onClick={() => {
                  if (isSharedTheater && sharedTheater) {
                    setPendingInboxPage((prev) => (prev === "routines" ? null : "routines"));
                    return;
                  }
                  onOpenOwnerInbox({
                    commodoreId: district.commodoreId,
                    pageId: "routines",
                    openerKey: `district:${district.id}:inbox:routines`,
                    fallbackSelector: ".the-world-district-inspector .the-world-district-owner",
                  });
                }}
              >
                <WorldIcon name="routine" size={12} tone="amber" />
                <span>{t("theWorld.district.openConsoleRoutines")}</span>
              </button>
              <button
                ref={settingsBtnRef}
                type="button"
                className={`the-world-district-inbox-btn${pendingInboxPage === "settings" ? " is-active" : ""}`}
                data-testid="world-district-open-settings"
                data-world-detail-opener={`district:${district.id}:inbox:settings`}
                aria-expanded={isSharedTheater ? pendingInboxPage === "settings" : undefined}
                aria-label={t("theWorld.district.openConsoleSettingsAria", { name: district.commodoreName })}
                onClick={() => {
                  if (isSharedTheater && sharedTheater) {
                    setPendingInboxPage((prev) => (prev === "settings" ? null : "settings"));
                    return;
                  }
                  onOpenOwnerInbox({
                    commodoreId: district.commodoreId,
                    pageId: "settings",
                    openerKey: `district:${district.id}:inbox:settings`,
                    fallbackSelector: ".the-world-district-inspector .the-world-district-owner",
                  });
                }}
              >
                <WorldIcon name="settings" size={12} tone="cerulean" />
                <span>{t("theWorld.district.openConsoleSettings")}</span>
              </button>
            </div>
          ) : null}

          {onOpenOwnerInbox && isSharedTheater && sharedTheater && pendingInboxPage ? (
            <div
              ref={inboxOwnerPickerRef}
              className="the-world-district-inbox-picker"
              data-testid="world-district-inbox-owner-picker"
              data-inbox-page={pendingInboxPage}
              role="group"
              aria-label={t(
                pendingInboxPage === "routines"
                  ? "theWorld.district.inboxOwnerPickerRoutines"
                  : "theWorld.district.inboxOwnerPickerSettings",
              )}
            >
              <div className="the-world-district-inbox-picker-head">
                <span className="the-world-district-section-label">
                  {t(
                    pendingInboxPage === "routines"
                      ? "theWorld.district.inboxOwnerPickerRoutines"
                      : "theWorld.district.inboxOwnerPickerSettings",
                  )}
                </span>
                <button
                  type="button"
                  className="the-world-district-inbox-cancel"
                  onClick={() => {
                    const trigger = pendingInboxPage === "routines" ? routinesBtnRef.current : settingsBtnRef.current;
                    setPendingInboxPage(null);
                    trigger?.focus({ preventScroll: true });
                  }}
                >
                  {t("theWorld.district.inboxOwnerPickerCancel")}
                </button>
              </div>
              <div className="the-world-district-inbox-owners">
                {sharedTheater.owners.map((owner) => {
                  const isCurrentOwner = owner.districtId === district.id;
                  const ownerActor = actorByCommodoreId.get(owner.commodoreId);
                  return (
                    <button
                      key={owner.commodoreId}
                      type="button"
                      className={`the-world-district-coowner-chip${isCurrentOwner ? " is-current" : ""}`}
                      data-testid={`world-district-inbox-owner-${owner.commodoreId}`}
                      data-tone={owner.villageTone}
                      onClick={() => {
                        const pageId = pendingInboxPage;
                        setPendingInboxPage(null);
                        onOpenOwnerInbox({
                          commodoreId: owner.commodoreId,
                          pageId,
                          openerKey: `district:${district.id}:inbox:${pageId}`,
                          fallbackSelector: ".the-world-district-inspector .the-world-district-owner",
                        });
                      }}
                    >
                      {ownerActor ? (
                        <MongleAvatar
                          base={ownerActor.baseId}
                          tone={ownerActor.tone}
                          role={ownerActor.role}
                          state={ownerActor.state}
                          activity={ownerActor.activity}
                          hat={resolveWorldActorEffectiveHat(ownerActor, worldStore.weatherMode)}
                          size={15}
                          label={ownerActor.name}
                          decorative
                        />
                      ) : (
                        <span className="the-world-tone-dot" data-tone={owner.villageTone} />
                      )}
                      <span className="the-world-district-coowner-name">{owner.commodoreName}</span>
                      {isCurrentOwner ? (
                        <span className="the-world-district-coowner-here">
                          {t("theWorld.district.sharedOwnerCurrent")}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>

        {/* 공유 구역 공동 협업 섹션 (2명 이상 공동 담당 극장에서만 표시) */}
        {isSharedTheater && sharedTheater ? (
          <section
            className="the-world-district-collab"
            aria-label={t("theWorld.district.sharedHeading")}
            data-shared-theater-id={sharedTheater.theaterId}
          >
            <div className="the-world-district-collab-head">
              <div className="the-world-district-collab-title">
                <WorldIcon name="crew" size={12} tone="indigo" />
                <span className="the-world-district-section-label">
                  {t("theWorld.district.sharedHeading")}
                </span>
                <span className="the-world-district-collab-badge">
                  {t("theWorld.district.sharedCountBadge", { count: sharedTheater.owners.length })}
                </span>
              </div>
              {onToggleSharedArc ? (
                <button
                  type="button"
                  className={`the-world-district-arc-btn${sharedArcActive ? " is-active" : ""}`}
                  aria-pressed={sharedArcActive}
                  aria-label={t("theWorld.district.sharedArcToggleAria", { name: district.label })}
                  onClick={() => {
                    playDistrictSelect();
                    onToggleSharedArc(sharedTheater.theaterId);
                  }}
                >
                  <WorldIcon name="sparkle" size={11} tone={sharedArcActive ? "amber" : "cerulean"} />
                  <span>
                    {sharedArcActive
                      ? t("theWorld.district.sharedArcToggleOff")
                      : t("theWorld.district.sharedArcToggleOn")}
                  </span>
                </button>
              ) : null}
            </div>

            <div
              className="the-world-district-coowners"
              role="group"
              aria-label={t("theWorld.district.sharedOwnersLabel")}
            >
              {sharedTheater.owners.map((owner) => {
                const isCurrentOwner = owner.districtId === district.id;
                const ownerActor = actorByCommodoreId.get(owner.commodoreId);
                return (
                  <button
                    key={owner.commodoreId}
                    type="button"
                    className={`the-world-district-coowner-chip${isCurrentOwner ? " is-current" : ""}`}
                    data-tone={owner.villageTone}
                    aria-current={isCurrentOwner ? "true" : undefined}
                    aria-label={t("theWorld.district.sharedOwnerVisitAria", {
                      name: owner.commodoreName,
                      district: district.label,
                    })}
                    onClick={() => {
                      if (isCurrentOwner) return;
                      playDistrictSelect();
                      if (onVisitCoOwnerDistrict) {
                        onVisitCoOwnerDistrict(owner.district, owner.village);
                      } else if (onSelectDistrict) {
                        onSelectDistrict(owner.district, owner.village);
                      }
                    }}
                  >
                    {ownerActor ? (
                      <MongleAvatar
                        base={ownerActor.baseId}
                        tone={ownerActor.tone}
                        role={ownerActor.role}
                        state={ownerActor.state}
                        activity={ownerActor.activity}
                        hat={resolveWorldActorEffectiveHat(ownerActor, worldStore.weatherMode)}
                        size={16}
                        label={ownerActor.name}
                        decorative
                      />
                    ) : (
                      <span className="the-world-tone-dot" data-tone={owner.villageTone} />
                    )}
                    <span className="the-world-district-coowner-name">{owner.commodoreName}</span>
                    {isCurrentOwner ? (
                      <span className="the-world-district-coowner-here">
                        {t("theWorld.district.sharedOwnerCurrent")}
                      </span>
                    ) : (
                      <WorldIcon name="approach" size={10} tone="cerulean" />
                    )}
                  </button>
                );
              })}
            </div>

            <div className="the-world-district-collab-objectives">
              <div className="the-world-district-objectives-head">
                <span className="the-world-district-section-label">
                  {t("theWorld.district.sharedObjectivesHeading")}
                </span>
                <span className="the-world-district-objectives-count">
                  {effectiveSharedObjectives.length}
                </span>
              </div>
              {effectiveSharedObjectives.length === 0 ? (
                <div className="the-world-district-objectives-empty">
                  {t("theWorld.district.sharedObjectivesEmpty")}
                </div>
              ) : (
                <div className="the-world-district-objectives-list">
                  {effectiveSharedObjectives.map((obj) => renderLinkedObjectiveChip(obj, true))}
                </div>
              )}
            </div>

            {onOpenCoOwnerRoundtable ? (
              <button
                type="button"
                className="the-world-district-roundtable-btn"
                aria-label={t("theWorld.district.sharedOpenRoundtableAria", { name: district.label })}
                onClick={() => {
                  playDistrictSelect();
                  onOpenCoOwnerRoundtable(sharedTheater);
                }}
              >
                <WorldIcon name="crew" size={13} tone="amber" />
                <span>{t("theWorld.district.sharedOpenRoundtable")}</span>
              </button>
            ) : null}
          </section>
        ) : null}

        {/* 1) 규모(파일 · 폴더 · 총 항목) 3열 카드 — 최상단 운영 지표 */}
        <div className="the-world-district-metrics">
          <div className="the-world-district-metric-tile">
            <span className="the-world-district-metric-label">{t("theWorld.district.filesLabel")}</span>
            <span className="the-world-district-metric-value">
              {isScanning && !district.metricsLoaded ? "…" : formatNumber(district.fileCount)}
            </span>
          </div>
          <div className="the-world-district-metric-tile">
            <span className="the-world-district-metric-label">{t("theWorld.district.dirsLabel")}</span>
            <span className="the-world-district-metric-value">
              {isScanning && !district.metricsLoaded ? "…" : formatNumber(district.dirCount)}
            </span>
          </div>
          <div className="the-world-district-metric-tile is-emphasis">
            <span className="the-world-district-metric-label">{t("theWorld.district.totalLabel")}</span>
            <span className="the-world-district-metric-value">
              {isScanning && !district.metricsLoaded
                ? "…"
                : `${formatNumber(district.totalEntries)}${district.truncated ? "+" : ""}`}
            </span>
          </div>
        </div>

        {/* 1.5) 저장소 현황 (Bounded Git 펄스 요약 — 원시 절대경로 미노출) */}
        <section
          className="the-world-district-git-card"
          data-district-git-card={gitCardState}
          aria-label={t("theWorld.district.gitHeading")}
        >
          <div className="the-world-district-git-head">
            <span className="the-world-district-git-title">
              <WorldIcon name="compass" size={11} tone={gitPulse?.state === "git" && gitPulse.dirtyCount > 0 ? "amber" : "cerulean"} />
              <span className="the-world-district-section-label">{t("theWorld.district.gitHeading")}</span>
            </span>
            {gitPulse?.state === "git" ? (
              <span className="the-world-district-git-badges">
                {gitPulse.dirtyCount > 0 ? (
                  <span
                    className="the-world-district-git-badge is-dirty"
                    data-district-git-dirty={gitPulse.dirtyCount}
                  >
                    {t("theWorld.district.gitDirtyBadge", { count: gitPulse.dirtyCount })}
                  </span>
                ) : (
                  <span
                    className="the-world-district-git-badge is-clean"
                    data-district-git-dirty="0"
                  >
                    {t("theWorld.district.gitCleanBadge")}
                  </span>
                )}
                {gitPulse.worktreeCount > 0 ? (
                  <span
                    className="the-world-district-git-badge is-worktree"
                    data-district-git-worktrees={gitPulse.worktreeCount}
                  >
                    {t("theWorld.district.gitWorktreeBadge", { count: gitPulse.worktreeCount })}
                  </span>
                ) : null}
              </span>
            ) : null}
          </div>

          {gitPulse?.state === "git" ? (
            <>
              <div className="the-world-district-git-branch-row">
                <span
                  className={`the-world-district-git-branch${gitPulse.detached ? " is-detached" : ""}`}
                  data-district-git-branch={gitBranchDisplay ?? ""}
                  title={gitBranchDisplay ?? undefined}
                >
                  {gitBranchDisplay}
                </span>
                {gitPulse.detached ? (
                  <span className="the-world-district-git-detached-tag">
                    {t("theWorld.district.gitDetachedTag")}
                  </span>
                ) : null}
              </div>

              <div className="the-world-district-git-commit-row">
                {gitPulse.lastCommitSubject ? (
                  <>
                    <span
                      className="the-world-district-git-commit-subject"
                      title={gitPulse.lastCommitSubject}
                    >
                      {gitPulse.lastCommitSubject}
                    </span>
                    {gitPulse.lastCommitAt !== null ? (
                      <span className="the-world-district-git-commit-time">
                        {formatRelativeCommitTime(gitPulse.lastCommitAt, locale, t)}
                      </span>
                    ) : null}
                  </>
                ) : (
                  <span className="the-world-district-git-fallback">
                    {t("theWorld.district.gitNoCommits")}
                  </span>
                )}
              </div>

              <button
                type="button"
                className="the-world-district-git-inspect-btn"
                data-district-git-inspect-btn="true"
                aria-label={t("theWorld.district.gitInspectAria", { name: district.label })}
                onClick={handleInspectGitClick}
              >
                <WorldIcon name="inspect" size={12} tone="amber" />
                <span>{t("theWorld.district.gitInspectBtn")}</span>
              </button>
            </>
          ) : gitCardState === "not_git" ? (
            <div className="the-world-district-git-fallback">
              {t("theWorld.district.gitNotRepo")}
            </div>
          ) : gitCardState === "loading" ? (
            <div className="the-world-district-git-fallback">
              {t("theWorld.district.gitLoading")}
            </div>
          ) : (
            <div className="the-world-district-git-fallback">
              {t("theWorld.district.gitUnavailable")}
            </div>
          )}
        </section>

        {/* 2) Tier 발전도 5단계 게이지 */}
        <div className="the-world-district-progress-block">
          <div className="the-world-district-progress-head">
            <span className="the-world-district-section-label">{t("theWorld.district.progressLabel")}</span>
            <span className="the-world-district-progress-pct">{progressPct}%</span>
          </div>
          <div className="the-world-district-tier-track" aria-hidden="true">
            {TIER_STEPS.map((step) => {
              const filled = district.tier >= step;
              const isCurrent = district.tier === step - 1;
              return (
                <span
                  key={step}
                  className={`the-world-district-tier-seg${filled ? " is-filled" : ""}${isCurrent ? " is-next" : ""}`}
                  data-tone={district.tone}
                >
                  {isCurrent && progressPct > 0 ? (
                    <span
                      className="the-world-district-tier-seg-fill"
                      style={{ width: `${progressPct}%` }}
                    />
                  ) : null}
                </span>
              );
            })}
          </div>
          <div className="the-world-district-progress-caption">
            {isScanning && !district.metricsLoaded
              ? t("theWorld.district.metricsLoading")
              : nextTier !== null
                ? t("theWorld.district.nextTierRemaining", {
                  count: formatNumber(district.remainingToNext),
                  nextTier,
                  nextName: nextTierName,
                })
                : t("theWorld.district.maxTierReached")}
          </div>
          {district.truncated ? (
            <div className="the-world-district-truncated-note">
              {t("theWorld.district.truncatedNote")}
            </div>
          ) : null}
          {district.tier >= 1 ? (() => {
            const variantIdx = district.styleVariant ?? 0;
            const styleKey = DISTRICT_STYLE_KEYS[district.tier as 1 | 2 | 3 | 4 | 5][variantIdx];
            return (
              <div className="the-world-district-style-row">
                <span className="the-world-district-style-meta">
                  <WorldIcon name="sparkle" size={11} tone="amber" />
                  <span className="the-world-district-style-label">{t("theWorld.district.styleLabel")}</span>
                  <strong className="the-world-district-style-name">{t(styleKey)}</strong>
                  <span className="the-world-district-style-count">{variantIdx + 1}/3</span>
                </span>
                <button
                  type="button"
                  className="the-world-district-style-btn"
                  aria-label={t("theWorld.district.styleRerollAria", { name: district.label })}
                  onClick={() => {
                    playDistrictSelect();
                    cycleDistrictStyleVariant(district.id, variantIdx);
                  }}
                >
                  <WorldIcon name="retry" size={11} tone="cerulean" />
                  <span>{t("theWorld.district.styleReroll")}</span>
                </button>
              </div>
            );
          })() : null}
        </div>

        {/* 3) 연결된 목표 목록 (단독 구역에서만 별도 표시; 공유 구역은 상단 공동 협업 섹션에 통합) */}
        {!isSharedTheater ? (
        <div className="the-world-district-objectives">
          <div className="the-world-district-objectives-head">
            <span className="the-world-district-section-label">{t("theWorld.district.objectivesHeading")}</span>
            <span className="the-world-district-objectives-count">{linkedObjectives.length}</span>
          </div>
          {linkedObjectives.length === 0 ? (
            <div className="the-world-district-objectives-empty">
              {t("theWorld.district.objectivesEmpty")}
            </div>
          ) : (
            <div className="the-world-district-objectives-list">
              {linkedObjectives.map((obj) => renderLinkedObjectiveChip(obj, false))}
            </div>
          )}
        </div>
        ) : null}

        {/* 3.5) 구역 기반 빠른 목표 발주 (대상 극장 theaterId 자동 지정) */}
        {onOrderObjective ? (
          <section className="the-world-district-order-block" data-testid="world-district-order-block">
            {!orderFormOpen ? (
              <button
                type="button"
                className="the-world-district-order-trigger"
                data-testid="world-district-order-open"
                aria-label={t("theWorld.district.orderTriggerAria", { name: district.label })}
                aria-expanded={false}
                onClick={() => {
                  playDistrictSelect();
                  setOrderFormOpen(true);
                  setOrderError(null);
                }}
              >
                <WorldIcon name="sparkle" size={13} tone="amber" />
                <span>{t("theWorld.district.orderTrigger")}</span>
                <span className="the-world-district-order-theater-tag">#{shortTheaterId}</span>
              </button>
            ) : (
              <form
                ref={orderFormRef}
                className="the-world-district-order-form"
                data-testid="world-district-order-form"
                onSubmit={(event) => { void handleOrderSubmit(event); }}
              >
                <div className="the-world-district-order-head">
                  <span className="the-world-district-section-label">{t("theWorld.district.orderHeading")}</span>
                  <span className="the-world-district-order-theater-tag">
                    {district.label} · #{shortTheaterId}
                  </span>
                </div>
                {isSharedTheater && sharedTheater && sharedTheater.owners.length >= 2 ? (
                  <div className="the-world-district-order-owners" role="radiogroup" aria-label={t("theWorld.district.orderOwnerLabel")}>
                    {sharedTheater.owners.map((owner) => {
                      const active = orderCommodoreId === owner.commodoreId;
                      return (
                        <button
                          key={owner.commodoreId}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          className={`the-world-district-order-owner-pill${active ? " is-active" : ""}`}
                          onClick={() => setOrderCommodoreId(owner.commodoreId)}
                        >
                          <span className="the-world-tone-dot" data-tone={owner.villageTone} />
                          <span>{owner.commodoreName}</span>
                        </button>
                      );
                    })}
                  </div>
                ) : null}
                <input
                  ref={orderTitleRef}
                  type="text"
                  className="the-world-district-note-input"
                  data-testid="world-district-order-title"
                  value={orderTitle}
                  disabled={orderBusy}
                  maxLength={120}
                  placeholder={t("theWorld.district.orderTitlePlaceholder", { name: district.label })}
                  aria-label={t("theWorld.district.orderTitleLabel")}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Escape" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                      setOrderFormOpen(false);
                    }
                  }}
                  onChange={(e) => {
                    setOrderTitle(e.target.value);
                    if (orderError) setOrderError(null);
                  }}
                />
                <textarea
                  className="the-world-district-order-textarea"
                  data-testid="world-district-order-brief"
                  rows={2}
                  value={orderBrief}
                  disabled={orderBusy}
                  maxLength={1000}
                  placeholder={t("theWorld.district.orderBriefPlaceholder")}
                  aria-label={t("theWorld.district.orderBriefLabel")}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Escape" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                      setOrderFormOpen(false);
                    }
                  }}
                  onChange={(e) => setOrderBrief(e.target.value)}
                />
                <div className="the-world-district-order-foot">
                  <div className="the-world-district-order-modes" role="group">
                    <button
                      type="button"
                      className={`the-world-district-order-mode-btn${orderAutoStart ? " is-active" : ""}`}
                      aria-pressed={orderAutoStart}
                      disabled={orderBusy}
                      onClick={() => setOrderAutoStart(true)}
                    >
                      {t("theWorld.district.orderModeStart")}
                    </button>
                    <button
                      type="button"
                      className={`the-world-district-order-mode-btn${!orderAutoStart ? " is-active" : ""}`}
                      aria-pressed={!orderAutoStart}
                      disabled={orderBusy}
                      onClick={() => setOrderAutoStart(false)}
                    >
                      {t("theWorld.district.orderModeRegister")}
                    </button>
                  </div>
                  <div className="the-world-district-order-actions">
                    <button
                      type="button"
                      className="the-world-district-note-btn"
                      disabled={orderBusy}
                      onClick={() => {
                        setOrderFormOpen(false);
                        setOrderError(null);
                      }}
                    >
                      {t("theWorld.district.orderCancel")}
                    </button>
                    <button
                      type="submit"
                      className="the-world-district-note-btn is-save"
                      data-testid="world-district-order-submit"
                      disabled={orderBusy || !orderTitle.trim()}
                    >
                      {orderBusy ? t("theWorld.district.orderSubmitting") : t("theWorld.district.orderSubmit")}
                    </button>
                  </div>
                </div>
                {orderError ? (
                  <p className="the-world-objective-review-error" role="alert">{orderError}</p>
                ) : null}
              </form>
            )}
          </section>
        ) : null}

        {/* 4) 제독 메모 (인라인 저장 — localStorage 영속 + 3D 노란 메모핀 연동) */}
        <form className="the-world-district-note-block" onSubmit={handleNoteSubmit}>
          <span className="the-world-district-note-head">
            <WorldIcon name="note" size={11} tone="amber" />
            <span className="the-world-district-section-label">{t("theWorld.district.noteLabel")}</span>
          </span>
          <div className="the-world-district-note-row">
            <input
              type="text"
              className="the-world-district-note-input"
              value={noteDraft}
              onChange={(e) => setNoteDraft(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) {
                  e.preventDefault();
                  return;
                }
                if (e.key === "Escape" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                  (e.currentTarget as HTMLInputElement).blur();
                }
              }}
              placeholder={t("theWorld.district.notePlaceholder")}
              aria-label={t("theWorld.district.noteInputAria", { name: district.label })}
              maxLength={240}
            />
            <button
              type="submit"
              className="the-world-district-note-btn is-save"
              disabled={noteDraft.trim() === districtNote.trim()}
            >
              {t("theWorld.district.noteSave")}
            </button>
            {districtNote || noteDraft ? (
              <button
                type="button"
                className="the-world-district-note-btn"
                onClick={() => {
                  setNoteDraft("");
                  commitNote("");
                }}
              >
                {t("theWorld.district.noteClear")}
              </button>
            ) : null}
          </div>
        </form>

        {/* 5) 통합 작전 깃발 블록 (고유 aria-label 분리) */}
        <div className="the-world-district-opflag-block">
          {hasFlagHere ? (
            <div className="the-world-district-opflag-active">
              <div className="the-world-district-opflag-info">
                <WorldIcon name="flag" size={13} tone="amber" />
                <div className="the-world-district-opflag-copy">
                  <span className="the-world-district-opflag-kicker">
                    {t("theWorld.district.opFlagActive")}
                  </span>
                  <span className="the-world-district-opflag-text">
                    {activeOpFlag?.directive || district.label}
                  </span>
                </div>
              </div>
              <button
                type="button"
                className="the-world-district-note-btn is-opflag-clear"
                onClick={handleClearUnifiedFlag}
              >
                {t("theWorld.district.opFlagClear")}
              </button>
            </div>
          ) : (
            <>
              <div className="the-world-district-opflag-row">
                <button
                  type="button"
                  className={`the-world-district-opflag-trigger${opFlagFormOpen ? " is-active" : ""}`}
                  aria-label={t("theWorld.district.plantFlagOrderAria", { name: district.label })}
                  aria-expanded={opFlagFormOpen}
                  onClick={() => setOpFlagFormOpen((prev) => !prev)}
                >
                  <WorldIcon name="flag" size={13} tone="amber" />
                  <span>{t("theWorld.district.plantFlagOrder")}</span>
                </button>
                <button
                  type="button"
                  className="the-world-district-note-btn is-save"
                  aria-label={t("theWorld.district.plantFlagQuickAria", { name: district.label })}
                  onClick={() => handleDeployUnifiedFlag("")}
                >
                  {t("theWorld.district.plantFlagQuick")}
                </button>
              </div>
              {opFlagFormOpen ? (
                <form
                  className="the-world-opflag-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleDeployUnifiedFlag(opFlagDirective);
                  }}
                >
                  <input
                    ref={opFlagInputRef}
                    type="text"
                    className="the-world-district-note-input"
                    value={opFlagDirective}
                    maxLength={240}
                    placeholder={t("theWorld.district.opFlagPlaceholder")}
                    aria-label={t("theWorld.district.plantFlagOrderAria", { name: district.label })}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) {
                        e.preventDefault();
                        return;
                      }
                      if (e.key === "Escape" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                        setOpFlagFormOpen(false);
                      }
                    }}
                    onChange={(e) => setOpFlagDirective(e.target.value)}
                  />
                  <button
                    type="submit"
                    className="the-world-district-note-btn is-save"
                  >
                    {t("theWorld.district.opFlagDeploy")}
                  </button>
                </form>
              ) : null}
            </>
          )}
        </div>

        {/* 6) 마을 테마 바이옴 — 하단 접이식 섹션 */}
        {village ? (
          <div ref={biomeSectionRef} className="the-world-district-biome-block the-world-district-biome-collapsible">
            <button
              type="button"
              className="the-world-district-biome-toggle"
              aria-expanded={biomeExpanded}
              aria-label={t("theWorld.district.biomeToggleAria")}
              onClick={() => {
                playDistrictHover();
                setBiomeExpanded((prev) => !prev);
              }}
            >
              <span className="the-world-district-biome-toggle-left">
                <WorldIcon name={activeBiomeMeta.icon} size={12} tone={activeBiomeMeta.tone} />
                <span className="the-world-district-section-label">{t("theWorld.biome.pickerLabel")}</span>
              </span>
              <span className="the-world-district-biome-toggle-right">
                <span className="the-world-district-biome-current">{t(activeBiomeMeta.key)}</span>
                <span className="the-world-tools-caret" aria-hidden="true">{biomeExpanded ? "▴" : "▾"}</span>
              </span>
            </button>

            {biomeExpanded ? (
              <>
                {/* 큐레이션 마을 테마 프리셋 (바이옴 + 랜드마크 + 문장 1클릭 일괄 적용) */}
                <div className="the-world-village-custom-group">
                  <span className="the-world-district-section-label">{t("theWorld.themePreset.heading")}</span>
                  <div
                    className="the-world-theme-preset-grid"
                    role="group"
                    aria-label={t("theWorld.themePreset.groupAria")}
                  >
                    {VILLAGE_THEME_PRESETS.map((preset) => {
                      const active =
                        activeBiome === preset.biome
                        && (village.landmark ?? "default") === preset.landmark
                        && (village.emblem ?? "star") === preset.emblem;
                      const unlocked =
                        unlockedStampCount >= preset.requiredStamps
                        || village.completedObjectiveCount >= preset.requiredStamps;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          className={`the-world-theme-preset-btn${active ? " is-active" : ""}${!unlocked ? " is-locked" : ""}`}
                          aria-pressed={active}
                          disabled={!unlocked}
                          title={!unlocked
                            ? t("theWorld.themePreset.lockedHint", { count: preset.requiredStamps })
                            : t(preset.labelKey)}
                          onClick={() => {
                            if (!unlocked) return;
                            playDistrictSelect();
                            handleSelectBiome(preset.biome);
                            setVillageLandmark(village.commodoreId, preset.landmark);
                            setVillageEmblem(village.commodoreId, preset.emblem);
                          }}
                        >
                          <WorldIcon name={preset.icon} size={12} tone={active ? "amber" : preset.tone} />
                          <span className="the-world-theme-preset-name">{t(preset.labelKey)}</span>
                          {!unlocked ? (
                            <span className="the-world-theme-preset-lock">
                              {t("theWorld.themePreset.stampReq", { count: preset.requiredStamps })}
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div
                  className="the-world-district-biome-pills the-world-biome-picker"
                  role="group"
                  aria-label={t("theWorld.biome.groupAria")}
                >
                  {VILLAGE_BIOMES.map((item) => {
                    const active = activeBiome === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={`the-world-district-biome-pill${active ? " is-active" : ""}`}
                        aria-pressed={active}
                        onClick={() => handleSelectBiome(item.id)}
                      >
                        <WorldIcon name={item.icon} size={12} tone={active ? "amber" : item.tone} />
                        <span>{t(item.key)}</span>
                      </button>
                    );
                  })}
                </div>

                {/* (#4) 마을 중앙 랜드마크 선택 */}
                <div className="the-world-village-custom-group">
                  <span className="the-world-district-section-label">{t("theWorld.village.landmarkLabel")}</span>
                  <div
                    className="the-world-district-biome-pills"
                    role="group"
                    aria-label={t("theWorld.village.landmarkGroupAria")}
                  >
                    {(
                      [
                        { id: "default", key: "theWorld.village.landmark.default", icon: "compass" },
                        { id: "fountain", key: "theWorld.village.landmark.fountain", icon: "sparkle" },
                        { id: "pavilion", key: "theWorld.village.landmark.pavilion", icon: "sakura" },
                        { id: "clocktower", key: "theWorld.village.landmark.clocktower", icon: "clock" },
                        { id: "campfire-lounge", key: "theWorld.village.landmark.campfire-lounge", icon: "fire" },
                        { id: "trophy", key: "theWorld.village.landmark.trophy", icon: "trophy" },
                      ] as readonly { readonly id: WorldVillageLandmark; readonly key: TheWorldMessageKey; readonly icon: WorldIconName }[]
                    ).map((lm) => {
                      const active = (village.landmark ?? "default") === lm.id;
                      return (
                        <button
                          key={lm.id}
                          type="button"
                          className={`the-world-district-biome-pill${active ? " is-active" : ""}`}
                          aria-pressed={active}
                          onClick={() => {
                            playDistrictSelect();
                            setVillageLandmark(village.commodoreId, lm.id);
                          }}
                        >
                          <WorldIcon name={lm.icon} size={11} tone={active ? "amber" : "cerulean"} />
                          <span>{t(lm.key)}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* (#4) 마을 성문 문장(Emblem) 선택 */}
                <div className="the-world-village-custom-group">
                  <span className="the-world-district-section-label">{t("theWorld.village.emblemLabel")}</span>
                  <div
                    className="the-world-district-biome-pills"
                    role="group"
                    aria-label={t("theWorld.village.emblemGroupAria")}
                  >
                    {(
                      [
                        { id: "star", key: "theWorld.village.emblem.star", icon: "sparkle" },
                        { id: "compass", key: "theWorld.village.emblem.compass", icon: "compass" },
                        { id: "sword", key: "theWorld.village.emblem.sword", icon: "flag" },
                        { id: "book", key: "theWorld.village.emblem.book", icon: "scroll" },
                        { id: "gear", key: "theWorld.village.emblem.gear", icon: "settings" },
                        { id: "crown", key: "theWorld.village.emblem.crown", icon: "crown" },
                      ] as readonly { readonly id: WorldVillageEmblem; readonly key: TheWorldMessageKey; readonly icon: WorldIconName }[]
                    ).map((em) => {
                      const active = (village.emblem ?? "star") === em.id;
                      return (
                        <button
                          key={em.id}
                          type="button"
                          className={`the-world-district-biome-pill${active ? " is-active" : ""}`}
                          aria-pressed={active}
                          onClick={() => {
                            playDistrictSelect();
                            setVillageEmblem(village.commodoreId, em.id);
                          }}
                        >
                          <WorldIcon name={em.icon} size={11} tone={active ? "amber" : "moss"} />
                          <span>{t(em.key)}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* 하단 액션 바: 담당 사령관에게 지시하기 */}
      <footer className="the-world-district-actions">
        <button
          type="button"
          className="the-world-district-action is-primary"
          data-tone={district.tone}
          aria-label={t("theWorld.district.mentionAria", { name: district.commodoreName })}
          onClick={() => onMentionCommodore(commodoreActorId, district.label)}
        >
          <WorldIcon name="chat" size={13} tone="amber" />
          <span>{t("theWorld.district.actionOrder")}</span>
        </button>
      </footer>
    </aside>
  );
});
