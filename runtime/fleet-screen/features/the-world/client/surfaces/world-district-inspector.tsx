import type { ExecutionMode } from "@fleet-console/protocol/features/objectives/shared/types";
import { SwarmGlyph } from "../../../objectives/client/swarm-glyph.js";
import type { ConsoleLocale } from "@fleet-console/i18n";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { memo, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";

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
import type { WorldCommodoreInboxPageId, WorldSurfaceCommodoreInboxHandler } from "../deps.js";
import { playDistrictHover, playDistrictSelect, playFlagPlant } from "../engine/world-audio.js";
import { getWorldT, type TheWorldMessageKey } from "../i18n/index.js";
import {
  cycleDistrictStyleVariant,
  requestChatMention,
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
import { CommodoreFace } from "./decide/decision-card.js";
import "./decide/district.css";
import { KitButton, KitProgress, KitStatus, type KitStatusKind } from "./kit/world-kit.js";
import { WorldIcon, type WorldIconName } from "./world-icons.js";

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
  /** 지시한 자리에 작전 깃발을 함께 꽂는다. */
  readonly flagDistrictId?: string | undefined;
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
  /** 빠른 메뉴에서 「지시하고 깃발 꽂기」로 열었다. 적는 칸을 펴고 깃발을 미리 고른다. */
  readonly orderRequest?: { readonly districtId: string } | null | undefined;
  readonly onClose: () => void;
  readonly onRefreshMetrics: () => void;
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
}

const VILLAGE_BIOMES: readonly {
  readonly id: WorldVillageBiome;
  readonly key: TheWorldMessageKey;
}[] = [
  { id: "meadow", key: "theWorld.biome.meadow" },
  { id: "sakura", key: "theWorld.biome.sakura" },
  { id: "citadel", key: "theWorld.biome.citadel" },
  { id: "autumn", key: "theWorld.biome.autumn" },
  { id: "snow", key: "theWorld.biome.snow" },
];

interface VillageThemePreset {
  readonly id: string;
  readonly labelKey: TheWorldMessageKey;
  readonly biome: WorldVillageBiome;
  readonly landmark: WorldVillageLandmark;
  readonly emblem: WorldVillageEmblem;
  readonly requiredStamps: number;
}

const VILLAGE_THEME_PRESETS: readonly VillageThemePreset[] = [
  {
    id: "winter-starry",
    labelKey: "theWorld.themePreset.winterStarry",
    biome: "snow",
    landmark: "clocktower",
    emblem: "star",
    requiredStamps: 0,
  },
  {
    id: "sakura-market",
    labelKey: "theWorld.themePreset.sakuraMarket",
    biome: "sakura",
    landmark: "pavilion",
    emblem: "compass",
    requiredStamps: 0,
  },
  {
    id: "autumn-harvest",
    labelKey: "theWorld.themePreset.autumnHarvest",
    biome: "autumn",
    landmark: "campfire-lounge",
    emblem: "book",
    requiredStamps: 1,
  },
  {
    id: "starlight-citadel",
    labelKey: "theWorld.themePreset.starlightCitadel",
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

const STATUS_KEYS: Readonly<Record<Exclude<WorldTheaterStatus, "available">, TheWorldMessageKey>> = {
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

const GOAL_STATUS: Readonly<Record<string, { readonly kind: KitStatusKind; readonly key: TheWorldMessageKey }>> = {
  criteria: { kind: "ask", key: "theWorld.standup2.dist.goalAsk" },
  review: { kind: "ask", key: "theWorld.standup2.dist.goalAsk" },
  active: { kind: "work", key: "theWorld.standup2.dist.goalRun" },
  done: { kind: "done", key: "theWorld.standup2.dist.goalDone" },
  fresh: { kind: "idle", key: "theWorld.standup2.dist.goalFresh" },
};

const LANDMARKS: readonly { readonly id: WorldVillageLandmark; readonly key: TheWorldMessageKey }[] = [
  { id: "default", key: "theWorld.village.landmark.default" },
  { id: "fountain", key: "theWorld.village.landmark.fountain" },
  { id: "pavilion", key: "theWorld.village.landmark.pavilion" },
  { id: "clocktower", key: "theWorld.village.landmark.clocktower" },
  { id: "campfire-lounge", key: "theWorld.village.landmark.campfire-lounge" },
  { id: "trophy", key: "theWorld.village.landmark.trophy" },
];

const EMBLEMS: readonly { readonly id: WorldVillageEmblem; readonly key: TheWorldMessageKey }[] = [
  { id: "star", key: "theWorld.village.emblem.star" },
  { id: "compass", key: "theWorld.village.emblem.compass" },
  { id: "sword", key: "theWorld.village.emblem.sword" },
  { id: "book", key: "theWorld.village.emblem.book" },
  { id: "gear", key: "theWorld.village.emblem.gear" },
  { id: "crown", key: "theWorld.village.emblem.crown" },
];

const ORDER_TITLE_MAX = 120;

/** 한 칸에 적은 지시를 제목과 내용으로 나눈다. 첫 줄이 제목이고, 너무 길면 줄이고 온 글을 내용으로 보낸다. */
function splitOrder(text: string): { readonly title: string; readonly brief: string } {
  const [first = "", ...rest] = text.trim().split("\n");
  const title = first.trim();
  return title.length <= ORDER_TITLE_MAX
    ? { title, brief: rest.join("\n").trim() }
    : { title: `${title.slice(0, ORDER_TITLE_MAX - 1)}…`, brief: text.trim() };
}

function PickRow<T extends string>({ label, current, options, onPick }: {
  readonly label: string;
  readonly current: T | null;
  readonly options: readonly { readonly id: T; readonly label: string; readonly icon?: WorldIconName; readonly locked?: string | undefined }[];
  readonly onPick: (id: T) => void;
}) {
  return (
    <div className="twk-district-picks" role="group" aria-label={label}>
      <span className="twk-sub">{label}</span>
      {options.map((option) => (
        <KitButton
          key={option.id}
          size="sm"
          on={current === option.id}
          aria-pressed={current === option.id}
          disabled={option.locked !== undefined}
          title={option.locked}
          icon={option.icon}
          onClick={() => onPick(option.id)}
        >
          {option.label}
        </KitButton>
      ))}
    </div>
  );
}

/**
 * 구역 패널. 담당 사령관, 크기, 목표를 먼저 보이고 저장소·모습·메모는 한 번 눌러 펼친다.
 * 지금 누를 것은 「새 목표 지시하기」 하나다. 누르면 그 자리에서 적고, 작전 깃발도 함께 고른다.
 *
 * 폴더의 실제 경로는 보이지 않는다. 구역 이름과 상태만 쓴다.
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
  orderRequest = null,
  onClose,
  onRefreshMetrics,
  onInspectGitChanges,
  onTeleportToDistrict,
  onSelectDistrict,
  onVisitCoOwnerDistrict,
  onOpenCoOwnerRoundtable,
  onToggleSharedArc,
  onOpenDialogue,
  onFocusCommodore,
  onOpenOwnerInbox,
  onOpenObjective,
  onOrderObjective,
  onSelectVillageBiome,
  onChangeNote,
  operationFlag: operationFlagProp,
  onDeployOperationFlag,
  onClearOperationFlag,
}: WorldDistrictInspectorProps) {
  const t = getWorldT(locale);
  const worldStore = useWorldStore();
  const pinnedDestinations = usePinnedDestinations();
  const pinKey = `d:${district.id}`;
  const pinned = pinnedDestinations.includes(pinKey);
  const storeFlag = useOperationFlag();
  const flag = operationFlagProp !== undefined ? operationFlagProp : storeFlag;
  const flagHere = Boolean(flag && (flag.districtId === district.id || (!flag.districtId && village && flag.villageId === village.id)));
  const commodoreActorId = commodoreActor?.id ?? `commodore:${district.commodoreId}`;
  const counting = refreshing || (!district.metricsLoaded && district.status === "available");
  const unknown = counting && !district.metricsLoaded;

  const cardRef = useRef<HTMLElement | null>(null);
  const orderRef = useRef<HTMLTextAreaElement | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState(districtNote);
  const [orderOpen, setOrderOpen] = useState(false);
  const [orderText, setOrderText] = useState("");
  const [orderOwnerId, setOrderOwnerId] = useState(district.commodoreId);
  const [orderFlag, setOrderFlag] = useState(false);
  const [orderStart, setOrderStart] = useState(true);
  const [orderBusy, setOrderBusy] = useState(false);
  const [orderError, setOrderError] = useState<string | null>(null);

  useEffect(() => { setNoteDraft(districtNote); }, [district.id, districtNote]);

  useEffect(() => {
    setOrderText("");
    setOrderOwnerId(district.commodoreId);
    setOrderStart(true);
    setOrderBusy(false);
    setOrderError(null);
    setOrderOpen(orderRequest?.districtId === district.id);
    setOrderFlag(orderRequest?.districtId === district.id);
  }, [district.commodoreId, district.id, orderRequest]);

  useEffect(() => {
    if (orderOpen) orderRef.current?.focus({ preventScroll: true });
  }, [orderOpen]);

  // 좁은 창에서는 위쪽 막대가 두 줄로 접힌다. 그 아래에서 시작해야 구역 이름이 가리지 않는다.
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

  usePopupDismiss({
    open: true,
    surfaceRef: cardRef,
    dismissOnOutsidePointer: false,
    outsidePolicy: "topmost",
    onDismiss: (reason, event) => {
      const target = event?.target instanceof HTMLElement ? event.target : null;
      if (reason === "escape" && target && cardRef.current?.contains(target) && /^(?:INPUT|TEXTAREA)$/.test(target.tagName)) {
        target.blur();
        return;
      }
      if (reason === "escape" && orderOpen && orderText.trim().length === 0) {
        setOrderOpen(false);
        return;
      }
      onClose();
    },
  });

  const siblings = village?.districts ?? [];
  const canStep = Boolean(village && onSelectDistrict && siblings.length >= 2);
  const index = Math.max(0, siblings.findIndex((item) => item.id === district.id));
  const step = (delta: -1 | 1) => {
    if (!village || !onSelectDistrict || siblings.length < 2) return;
    playDistrictHover();
    onSelectDistrict(siblings[(index + delta + siblings.length) % siblings.length]!, village);
  };
  const stepRef = useRef(step);
  stepRef.current = step;
  useEffect(() => {
    if (!canStep) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (document.documentElement.hasAttribute("data-modal-open")) return;
      if (!event.altKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target && (/^(?:INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable)) return;
      event.preventDefault();
      event.stopPropagation();
      stepRef.current(event.key === "ArrowRight" ? 1 : -1);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [canStep]);

  const owners = sharedTheater?.isShared ? sharedTheater.owners : [];
  const shared = owners.length >= 2;
  const objectives = shared ? sharedLinkedObjectives ?? linkedObjectives : linkedObjectives;
  const actorOf = (commodoreId: string) => actors.find((actor) => actor.role === "commodore" && actor.commodoreId === commodoreId) ?? null;

  // 드롭다운이 아닌 글 칸의 키는 월드로 새지 않는다. Esc는 창이 받는다.
  const holdKeys = (event: ReactKeyboardEvent) => {
    if (event.key !== "Escape") event.stopPropagation();
  };

  const commitNote = () => {
    const note = noteDraft.trim();
    if (note === districtNote.trim()) return;
    if (onChangeNote) onChangeNote(district.id, note);
    else setDistrictNote(district.id, note);
  };

  const pickBiome = (biome: WorldVillageBiome) => {
    playDistrictHover();
    if (onSelectVillageBiome) onSelectVillageBiome(district.commodoreId, biome);
    else setVillageBiome(district.commodoreId, biome);
  };

  const plantFlag = () => {
    const payload: WorldOperationFlagDeployInput = {
      villageId: village?.id ?? `village:${district.commodoreId}`,
      districtId: district.id,
      commodoreId: district.commodoreId,
      commodoreName: district.commodoreName,
      label: district.label,
      directive: "",
      x: district.x,
      z: district.z,
    };
    playFlagPlant();
    if (onDeployOperationFlag) onDeployOperationFlag(payload);
    else setOperationFlag({ ...payload, id: `opflag:${Date.now()}`, createdAt: Date.now() });
  };

  const submitOrder = async (event?: FormEvent) => {
    event?.preventDefault();
    const { title, brief } = splitOrder(orderText);
    if (!onOrderObjective || orderBusy || !title) return;
    const owner = shared ? owners.find((item) => item.commodoreId === orderOwnerId) ?? owners[0]! : district;
    setOrderBusy(true);
    setOrderError(null);
    try {
      const result = await onOrderObjective({
        commodoreId: owner.commodoreId,
        commodoreName: owner.commodoreName,
        theaterId: district.theaterId,
        districtLabel: district.label,
        title,
        brief,
        autoStart: orderStart,
        ...(orderFlag ? { flagDistrictId: district.id } : {}),
      });
      if (!result.ok) {
        setOrderError(t("theWorld.district.orderErrorFailed", { reason: result.error ?? "failed" }));
        return;
      }
      setOrderText("");
      setOrderOpen(false);
    } catch (caught) {
      setOrderError(t("theWorld.district.orderErrorFailed", { reason: caught instanceof Error && caught.message ? caught.message : "failed" }));
    } finally {
      setOrderBusy(false);
    }
  };

  const git = district.git;
  const inspectGit = () => {
    if (git?.state !== "git") return;
    playDistrictSelect();
    if (onInspectGitChanges) {
      onInspectGitChanges(commodoreActorId, district);
      return;
    }
    const branch = formatGitBranchDisplay(git.branch, git.detached);
    requestChatMention(commodoreActorId, git.dirtyCount > 0
      ? t("theWorld.district.gitInspectPromptDirty", { district: district.label, branch, count: git.dirtyCount })
      : t("theWorld.district.gitInspectPromptClean", { district: district.label, branch }), { appendDraft: true });
  };

  const renderGoal = (objective: WorldDistrictLinkedObjective): ReactNode => {
    const status = objective.status ? GOAL_STATUS[objective.status] : undefined;
    return (
      <button
        key={`${objective.commodoreId ?? ""}:${objective.id}`}
        type="button"
        className="twk-row twk-district-goal"
        data-objective-id={objective.id}
        data-objective-status={objective.status ?? ""}
        aria-label={t("theWorld.district.objectiveAria", { title: objective.title })}
        onClick={() => onOpenObjective(objective.commodoreId ? actorOf(objective.commodoreId)?.id ?? `commodore:${objective.commodoreId}` : commodoreActorId, objective.id)}
      >
        <span className="twk-main twk-one" title={objective.title}>
          <SwarmGlyph mode={objective.executionMode} />{objective.title}
          {shared && objective.commodoreName ? <span className="twk-dim"> {objective.commodoreName}</span> : null}
        </span>
        {objective.progressTotal ? <span className="twk-dim">{objective.progressDone ?? 0}/{objective.progressTotal}</span> : null}
        {status?.kind === "idle" ? <span className="twk-dim">{t(status.key)}</span> : status ? <KitStatus kind={status.kind}>{t(status.key)}</KitStatus> : null}
      </button>
    );
  };

  const inboxButton = (pageId: WorldCommodoreInboxPageId, icon: WorldIconName, label: string, aria: string) => (
    <KitButton
      size="sm"
      tone="soft"
      icon={icon}
      aria-label={aria}
      data-testid={`world-district-open-${pageId}`}
      data-world-detail-opener={`district:${district.id}:inbox:${pageId}`}
      onClick={() => onOpenOwnerInbox?.({
        commodoreId: district.commodoreId,
        pageId,
        openerKey: `district:${district.id}:inbox:${pageId}`,
        fallbackSelector: '[data-testid="world-district-more"]',
      })}
    >
      {label}
    </KitButton>
  );

  const styleIndex = district.styleVariant ?? 0;
  const stamps = worldStore.unlockedStamps.length;
  const doing = commodoreActor?.workTicker?.label ?? commodoreActor?.objectiveTitle ?? commodoreActor?.summaryLines[0] ?? null;

  return (
    <aside
      ref={cardRef}
      className="twk twk-win twk-in twk-district the-world-district-card"
      role="dialog"
      aria-label={t("theWorld.district.inspectorAria", { name: district.label })}
      onPointerDown={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
    >
      <header className="twk-district-head">
        <h3 className="twk-main twk-one" title={district.label}>{district.label}</h3>
        {canStep ? (
          <>
            <KitButton icon="chevronLeft" size="sm" label={t("theWorld.district.switchPrevAria")} onClick={() => step(-1)} />
            <span className="twk-dim" aria-label={t("theWorld.district.switchCounterAria", { current: index + 1, total: siblings.length })}>{index + 1}/{siblings.length}</span>
            <KitButton icon="chevronRight" size="sm" label={t("theWorld.district.switchNextAria")} onClick={() => step(1)} />
          </>
        ) : null}
        <KitButton icon="close" size="sm" label={t("theWorld.standup2.close")} onClick={onClose} />
      </header>

      <div className="twk-scroll twk-district-body">
        <div className="twk-row">
          <button type="button" className="twk-row-hit" aria-label={t("theWorld.standup2.dist.talk", { name: district.commodoreName })} onClick={() => onOpenDialogue(commodoreActorId)}>
            <CommodoreFace actor={commodoreActor} size={32} />
            <span className="twk-main">
              <b className="twk-one" style={{ display: "block" }}>{district.commodoreName}</b>
              <span className="twk-sub twk-one" style={{ display: "block" }}>{doing ?? t("theWorld.standup2.dist.resting")}</span>
            </span>
          </button>
          <span className="twk-acts">
            <KitButton size="sm" title={t("theWorld.district.commodoreAria", { name: district.commodoreName })} onClick={() => onFocusCommodore(commodoreActorId)}>{t("theWorld.standup2.dist.near")}</KitButton>
          </span>
          <WorldIcon name="chat" size={16} />
        </div>

        {shared && sharedTheater ? (
          <div className="twk-district-owners" role="group" aria-label={t("theWorld.standup2.dist.shared")} data-shared-theater-id={sharedTheater.theaterId}>
            <span className="twk-sub">{t("theWorld.standup2.dist.shared")}</span>
            {owners.filter((owner) => owner.commodoreId !== district.commodoreId).map((owner) => (
              <KitButton
                key={owner.commodoreId}
                size="sm"
                title={t("theWorld.district.sharedOwnerVisitAria", { name: owner.commodoreName, district: district.label })}
                onClick={() => {
                  playDistrictSelect();
                  if (onVisitCoOwnerDistrict) onVisitCoOwnerDistrict(owner.district, owner.village);
                  else onSelectDistrict?.(owner.district, owner.village);
                }}
              >
                <CommodoreFace actor={actorOf(owner.commodoreId)} size={20} />
                {owner.commodoreName}
              </KitButton>
            ))}
            {onOpenCoOwnerRoundtable ? (
              <KitButton size="sm" tone="soft" onClick={() => { playDistrictSelect(); onOpenCoOwnerRoundtable(sharedTheater); }}>{t("theWorld.standup2.dist.table")}</KitButton>
            ) : null}
          </div>
        ) : null}

        <div className="twk-district-size">
          <dl>
            <div>
              <dd title={`${t("theWorld.district.filesLabel")} ${formatNumber(district.fileCount)}, ${t("theWorld.district.dirsLabel")} ${formatNumber(district.dirCount)}`}>
                {unknown ? "…" : `${formatNumber(district.totalEntries)}${district.truncated ? "+" : ""}`}
              </dd>
              <dt className="twk-sub">{t("theWorld.standup2.dist.files")}</dt>
            </div>
            <div>
              <dd title={t(TIER_NAME_KEYS[district.tier])}>{t("theWorld.standup2.dist.tier", { tier: district.tier })}</dd>
              <dt className="twk-sub">
                {unknown ? t("theWorld.standup2.dist.counting")
                  : district.tier < 5 ? t("theWorld.standup2.dist.tierNext", { count: formatNumber(district.remainingToNext) }) : t("theWorld.standup2.dist.tierMax")}
              </dt>
            </div>
          </dl>
          <KitProgress done={district.tier < 5 ? Math.round(Math.max(0, Math.min(1, district.progress01)) * 100) : 100} total={100} label={t("theWorld.district.progressLabel")} />
          {district.status !== "available" ? <KitStatus kind="err">{t(STATUS_KEYS[district.status])}</KitStatus> : null}
        </div>

        {flagHere ? (
          <div className="twk-row twk-district-goal">
            <WorldIcon name="flag" size={16} />
            <span className="twk-main twk-one">{flag?.directive || t("theWorld.standup2.dist.flagHere")}</span>
            <KitButton size="sm" onClick={() => { if (onClearOperationFlag) onClearOperationFlag(); else setOperationFlag(null); }}>{t("theWorld.standup2.dist.flagClear")}</KitButton>
          </div>
        ) : null}

        <div className="twk-cap">{t("theWorld.standup2.dist.goals")}</div>
        {objectives.length > 0 ? objectives.map(renderGoal) : <p className="twk-sub twk-district-pad">{t("theWorld.standup2.dist.goalsEmpty")}</p>}

        {moreOpen ? (
          <>
            {git?.state !== "not_git" ? (
              <>
                <div className="twk-cap">{t("theWorld.standup2.dist.repo")}</div>
                <div className="twk-district-pad" data-district-git-card={git?.state ?? (unknown ? "loading" : "unavailable")}>
                  {git?.state === "git" ? (
                    <>
                      <p className="twk-sub">
                        <span data-district-git-branch={formatGitBranchDisplay(git.branch, git.detached)}>{formatGitBranchDisplay(git.branch, git.detached)}</span>
                        {", "}
                        {git.dirtyCount > 0 ? t("theWorld.standup2.dist.repoDirty", { count: git.dirtyCount }) : t("theWorld.standup2.dist.repoClean")}
                        {git.worktreeCount > 0 ? `, ${t("theWorld.standup2.dist.repoTrees", { count: git.worktreeCount })}` : null}
                        {git.lastCommitAt !== null ? `, ${t("theWorld.standup2.dist.repoAt", { time: formatRelativeCommitTime(git.lastCommitAt, locale, t) })}` : null}
                      </p>
                      {git.lastCommitSubject ? <p className="twk-dim twk-one" title={git.lastCommitSubject}>{git.lastCommitSubject}</p> : null}
                      <KitButton size="sm" tone="soft" data-district-git-inspect-btn="true" onClick={inspectGit}>{t("theWorld.standup2.dist.repoLook")}</KitButton>
                    </>
                  ) : <p className="twk-sub">{t(unknown ? "theWorld.district.gitLoading" : "theWorld.district.gitUnavailable")}</p>}
                </div>
              </>
            ) : null}

            <div className="twk-cap">{t("theWorld.standup2.dist.look")}</div>
            {district.tier >= 1 ? (
              <div className="twk-row twk-district-goal">
                <WorldIcon name="stage" size={16} />
                <span className="twk-main twk-one">{t(DISTRICT_STYLE_KEYS[district.tier as 1 | 2 | 3 | 4 | 5][styleIndex])}</span>
                <KitButton size="sm" tone="soft" aria-label={t("theWorld.district.styleRerollAria", { name: district.label })} onClick={() => { playDistrictSelect(); cycleDistrictStyleVariant(district.id, styleIndex); }}>
                  {t("theWorld.standup2.dist.lookOther")}
                </KitButton>
              </div>
            ) : null}
            {village ? (
              <>
                <PickRow
                  label={t("theWorld.standup2.dist.ground")}
                  current={village.biome ?? "meadow"}
                  options={VILLAGE_BIOMES.map((biome) => ({ id: biome.id, label: t(biome.key) }))}
                  onPick={pickBiome}
                />
                <PickRow
                  label={t("theWorld.standup2.dist.theme")}
                  current={VILLAGE_THEME_PRESETS.find((preset) =>
                    (village.biome ?? "meadow") === preset.biome && (village.landmark ?? "default") === preset.landmark && (village.emblem ?? "star") === preset.emblem)?.id ?? null}
                  options={VILLAGE_THEME_PRESETS.map((preset) => ({
                    id: preset.id,
                    label: t(preset.labelKey),
                    locked: stamps >= preset.requiredStamps || village.completedObjectiveCount >= preset.requiredStamps
                      ? undefined
                      : t("theWorld.themePreset.lockedHint", { count: preset.requiredStamps }),
                  }))}
                  onPick={(id) => {
                    const preset = VILLAGE_THEME_PRESETS.find((item) => item.id === id);
                    if (!preset) return;
                    playDistrictSelect();
                    pickBiome(preset.biome);
                    setVillageLandmark(village.commodoreId, preset.landmark);
                    setVillageEmblem(village.commodoreId, preset.emblem);
                  }}
                />
                <PickRow
                  label={t("theWorld.standup2.dist.landmark")}
                  current={village.landmark ?? "default"}
                  options={LANDMARKS.map((item) => ({ id: item.id, label: t(item.key) }))}
                  onPick={(id) => { playDistrictSelect(); setVillageLandmark(village.commodoreId, id); }}
                />
                <PickRow
                  label={t("theWorld.standup2.dist.emblem")}
                  current={village.emblem ?? "star"}
                  options={EMBLEMS.map((item) => ({ id: item.id, label: t(item.key) }))}
                  onPick={(id) => { playDistrictSelect(); setVillageEmblem(village.commodoreId, id); }}
                />
              </>
            ) : null}

            <div className="twk-cap">{t("theWorld.standup2.dist.note")}</div>
            <div className="twk-district-pad">
              <textarea
                className="twk-area"
                rows={2}
                maxLength={240}
                value={noteDraft}
                placeholder={t("theWorld.standup2.dist.notePlaceholder")}
                aria-label={t("theWorld.district.noteInputAria", { name: district.label })}
                data-testid="world-district-note"
                onKeyDown={holdKeys}
                onChange={(event) => setNoteDraft(event.target.value)}
                onBlur={commitNote}
              />
            </div>

            <div className="twk-district-tools">
              <KitButton size="sm" tone="soft" icon="compass" aria-label={t("theWorld.district.teleportAria", { name: district.label })} onClick={() => onTeleportToDistrict(district.x, district.z, district.label)}>{t("theWorld.standup2.dist.go")}</KitButton>
              <KitButton
                size="sm"
                tone="soft"
                icon="pin"
                aria-pressed={pinned}
                aria-label={t(pinned ? "theWorld.fastTravel.unpinAria" : "theWorld.fastTravel.pinAria", { name: district.label })}
                onClick={() => { playDistrictSelect(); togglePinnedDestination(pinKey); }}
              >
                {t(pinned ? "theWorld.standup2.dist.unpin" : "theWorld.standup2.dist.pin")}
              </KitButton>
              <KitButton size="sm" tone="soft" icon="retry" disabled={counting} aria-label={t("theWorld.district.refreshAria")} onClick={onRefreshMetrics}>{t("theWorld.standup2.dist.recount")}</KitButton>
              {onOpenOwnerInbox ? (
                <>
                  {inboxButton("routines", "routine", t("theWorld.district.openConsoleRoutines"), t("theWorld.district.openConsoleRoutinesAria", { name: district.commodoreName }))}
                  {inboxButton("settings", "settings", t("theWorld.district.openConsoleSettings"), t("theWorld.district.openConsoleSettingsAria", { name: district.commodoreName }))}
                </>
              ) : null}
              {flagHere ? null : <KitButton size="sm" tone="soft" icon="flag" onClick={plantFlag}>{t("theWorld.standup2.dist.flagOnly")}</KitButton>}
              {shared && sharedTheater && onToggleSharedArc ? (
                <KitButton size="sm" tone="soft" icon="sparkle" aria-pressed={sharedArcActive} aria-label={t("theWorld.district.sharedArcToggleAria", { name: district.label })} onClick={() => { playDistrictSelect(); onToggleSharedArc(sharedTheater.theaterId); }}>
                  {t(sharedArcActive ? "theWorld.standup2.dist.arcOff" : "theWorld.standup2.dist.arcOn")}
                </KitButton>
              ) : null}
            </div>
          </>
        ) : null}

        <button type="button" className="twk-row twk-district-more" aria-expanded={moreOpen} data-testid="world-district-more" onClick={() => setMoreOpen((prev) => !prev)}>
          <span className="twk-main">{t(moreOpen ? "theWorld.standup2.dist.less" : "theWorld.standup2.dist.more")}</span>
          <WorldIcon name={moreOpen ? "chevronUp" : "chevronDown"} size={14} />
        </button>
      </div>

      {onOrderObjective ? (
        <footer className="twk-district-foot" data-testid="world-district-order-block">
          {orderOpen ? (
            <form data-testid="world-district-order-form" onSubmit={(event) => { void submitOrder(event); }}>
              {shared ? (
                <div className="twk-district-owners is-pick" role="radiogroup" aria-label={t("theWorld.district.orderOwnerLabel")}>
                  {owners.map((owner) => (
                    <KitButton key={owner.commodoreId} size="sm" role="radio" aria-checked={orderOwnerId === owner.commodoreId} on={orderOwnerId === owner.commodoreId} onClick={() => setOrderOwnerId(owner.commodoreId)}>
                      <CommodoreFace actor={actorOf(owner.commodoreId)} size={20} />
                      {owner.commodoreName}
                    </KitButton>
                  ))}
                </div>
              ) : null}
              <textarea
                ref={orderRef}
                className="twk-area"
                rows={2}
                maxLength={ORDER_TITLE_MAX + 1000}
                value={orderText}
                disabled={orderBusy}
                data-testid="world-district-order-text"
                placeholder={t("theWorld.standup2.dist.orderField", { name: shared ? owners.find((owner) => owner.commodoreId === orderOwnerId)?.commodoreName ?? district.commodoreName : district.commodoreName })}
                aria-label={t("theWorld.district.orderTitleLabel")}
                onKeyDown={(event) => {
                  holdKeys(event);
                  if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) void submitOrder();
                }}
                onChange={(event) => {
                  setOrderText(event.target.value);
                  setOrderError(null);
                }}
              />
              {orderError ? <p className="twk-sub twk-district-error" role="alert">{orderError}</p> : null}
              <div className="twk-district-send">
                <button type="button" role="checkbox" aria-checked={orderFlag} className="twk-check" onClick={() => setOrderFlag((prev) => !prev)}>
                  <i><WorldIcon name="check" size={12} /></i>{t("theWorld.standup2.dist.orderFlag")}
                </button>
                <button type="button" role="checkbox" aria-checked={orderStart} className="twk-check" onClick={() => setOrderStart((prev) => !prev)}>
                  <i><WorldIcon name="check" size={12} /></i>{t("theWorld.standup2.dist.orderStart")}
                </button>
                <span className="twk-sp" />
                <KitButton size="sm" disabled={orderBusy} onClick={() => setOrderOpen(false)}>{t("theWorld.standup2.dist.orderCancel")}</KitButton>
                <KitButton type="submit" tone="pri" data-testid="world-district-order-submit" disabled={orderBusy || orderText.trim().length === 0}>
                  {t(orderBusy ? "theWorld.standup2.dist.orderSending" : "theWorld.standup2.dist.orderSend")}
                </KitButton>
              </div>
            </form>
          ) : (
            <KitButton icon="flag" tone="pri" size="lg" data-testid="world-district-order-open" onClick={() => { playDistrictSelect(); setOrderOpen(true); }}>{t("theWorld.standup2.dist.order")}</KitButton>
          )}
        </footer>
      ) : null}
    </aside>
  );
});
