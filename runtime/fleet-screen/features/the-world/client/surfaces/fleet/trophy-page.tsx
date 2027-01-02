import type { ConsoleLocale } from "@fleet-console/i18n";
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useState, type ReactNode } from "react";

import { SwarmGlyph } from "../../../../objectives/client/swarm-glyph.js";
import type {
  WorldActorSpec,
  WorldDeliverableEvidenceItem,
  WorldDeliverablePrItem,
  WorldOpenFollowupItem,
  WorldQuestBoardData,
  WorldTrophyFollowupBatchGroup,
  WorldTrophyHallSection,
  WorldVillageSpec,
} from "../../../shared/world-types.js";
import type {
  TheWorldClientDeps,
  WorldObjectiveDetailIntent,
  WorldObjectiveDetailSection,
  WorldSurfaceObjectiveDetailHandler,
} from "../../deps.js";
import { playDistrictHover, playDistrictSelect } from "../../engine/world-audio.js";
import { getWorldT } from "../../i18n/index.js";
import { suspendTheWorld } from "../../world-store.js";
import { KitButton, KitPage, KitSeg, KitStatus, type KitStatusKind } from "../kit/world-kit.js";
import { WorldIcon } from "../world-icons.js";
import { indexCommodoreActors } from "../world-panel-data.js";
import { FLEET_RETURN_SELECTOR, FleetEmpty, FleetFace, FleetMenu, FleetSearch, matchesSearch, splitSearch } from "./fleet-parts.js";
import {
  classifyPrDisplayState,
  getPrDisplayStateLabel,
  getPrErrorReasonLabel,
  getTrophyHallT,
  type TrophyMessageKey,
  type WorldPrDisplayState,
} from "./trophy-copy.js";
import { TrophyPreview } from "./trophy-preview.js";

export interface WorldTrophyPageProps {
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

interface FollowupActionState {
  readonly status: "adopting" | "discarding" | "error";
  readonly error?: string | undefined;
}

interface TrophyOwned {
  readonly commodoreId: string;
  readonly commodoreActorId: string | null;
  readonly commodoreName: string;
  readonly commodoreTone: WorldActorSpec["tone"];
  readonly theaterId: string;
  readonly theaterLabel: string;
}

const SECTIONS: readonly WorldTrophyHallSection[] = ["all", "prs", "evidences", "followups"];
const SECTION_LABEL: Readonly<Record<WorldTrophyHallSection, TrophyMessageKey>> = {
  all: "sectionAll",
  prs: "sectionPrs",
  evidences: "sectionEvidences",
  followups: "sectionFollowups",
};
const EMPTY_LABEL: Readonly<Record<WorldTrophyHallSection, TrophyMessageKey>> = {
  all: "emptyAll",
  prs: "emptyPrs",
  evidences: "emptyEvidences",
  followups: "emptyFollowups",
};
const PR_STATUS: Readonly<Record<WorldPrDisplayState, KitStatusKind>> = {
  merged: "done",
  open: "work",
  closed: "idle",
  unchecked: "idle",
  unavailable: "idle",
  error: "err",
};

/** 끝낸 목표가 수백 건이어도 처음 열 때 그리는 양은 같다. */
const PAGE_SIZE = 24;
const PAGE_STEP = 30;
const DAY = 86_400_000;

const isSafeExternalUrl = (url: string | null | undefined): url is string => Boolean(url && /^https?:\/\//i.test(url.trim()));

const followupKey = (item: Pick<WorldOpenFollowupItem, "objectiveId" | "id">): string => `${item.objectiveId}:${item.id}`;
const followupTargetOpenerKey = (objectiveId: string): string => `th:fub-target:${objectiveId}`;
const batchCount = (group: WorldTrophyFollowupBatchGroup): number =>
  group.itemCount > 0 ? group.itemCount : group.historyBatchCount > 0 ? 1 : 0;

function prFields(pr: WorldDeliverablePrItem): readonly (string | number | null)[] {
  return [`${pr.owner}/${pr.repo}`, `#${pr.number}`, `pr #${pr.number}`, pr.title, pr.label, pr.note];
}

/** 오늘, 어제, 지난 7일, 그 앞은 달마다 묶는다. */
function dayLabel(at: number, now: number, locale: ConsoleLocale, t: ReturnType<typeof getWorldT>): string {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  if (at >= start.getTime()) return t("theWorld.fleet2.done.today");
  if (at >= start.getTime() - DAY) return t("theWorld.fleet2.done.yesterday");
  if (at >= start.getTime() - 7 * DAY) return t("theWorld.fleet2.done.week");
  const date = new Date(at);
  return new Intl.DateTimeFormat(locale === "en" ? "en-US" : "ko-KR", {
    month: "long",
    ...(date.getFullYear() === start.getFullYear() ? {} : { year: "numeric" as const }),
  }).format(date);
}

function sameCommodoreActors(prev: readonly WorldActorSpec[], next: readonly WorldActorSpec[]): boolean {
  if (prev === next) return true;
  const a = prev.filter((actor) => actor.role === "commodore" && actor.commodoreId);
  const b = next.filter((actor) => actor.role === "commodore" && actor.commodoreId);
  return a.length === b.length && a.every((actor, index) => {
    const other = b[index]!;
    return actor.id === other.id && actor.commodoreId === other.commodoreId && actor.name === other.name
      && actor.tone === other.tone && actor.baseId === other.baseId && actor.state === other.state;
  });
}

/** 함대 창의 전과: 끝낸 목표를 날짜로 묶고, PR과 결과물과 이어서 할 일을 따로 본다. */
function WorldTrophyPageInner({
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
}: WorldTrophyPageProps) {
  const language: ConsoleLocale = deps.commodore.language() === "en" ? "en" : "ko";
  const t = useMemo(() => getTrophyHallT(language), [language]);
  const tw = getWorldT(language);

  const [section, setSection] = useState<WorldTrophyHallSection>(() => initialSection ?? "all");
  const [commodoreId, setCommodoreId] = useState<string | null>(() => initialCommodoreId ?? null);
  const [theaterId, setTheaterId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [openFollowup, setOpenFollowup] = useState<string | null>(null);
  const [followupActions, setFollowupActions] = useState<Readonly<Record<string, FollowupActionState>>>({});
  const [retryErrors, setRetryErrors] = useState<Readonly<Record<string, string>>>({});
  const [preview, setPreview] = useState<WorldDeliverableEvidenceItem | null>(null);
  const [extra, setExtra] = useState<{ readonly scope: string; readonly count: number }>({ scope: "", count: 0 });

  // 마을 기념비나 일보에서 온 사령관과 묶음은 그대로 걸러 보여 준다.
  useEffect(() => { if (initialSection) setSection(initialSection); }, [initialSection]);
  useEffect(() => {
    if (initialCommodoreId === undefined) return;
    setCommodoreId(initialCommodoreId);
    setTheaterId(null);
  }, [initialCommodoreId]);

  const hall = data.trophyHall;
  const actorByCommodoreId = useMemo(() => indexCommodoreActors(actors), [actors]);
  const villageByCommodoreId = useMemo(() => new Map((villages ?? []).map((village) => [village.commodoreId, village])), [villages]);

  const tokens = useMemo(() => splitSearch(deferredQuery), [deferredQuery]);
  const found = useMemo(() => {
    const owner = (item: TrophyOwned) => [item.commodoreName, item.theaterLabel];
    return {
      // 검토를 기다리는 목표는 아직 전과가 아니다.
      objectives: (hall?.objectives ?? []).filter((item) => item.done && matchesSearch([
        item.title,
        ...owner(item),
        ...item.prs.flatMap(prFields),
        ...item.evidences.flatMap((ev) => [ev.name, ev.label, ev.note]),
        ...item.artifacts.flatMap((art) => [art.label, art.note, art.url]),
        ...item.openFollowups.flatMap((fu) => [fu.title, fu.summary, fu.userImpact, fu.brief]),
      ], tokens)).sort((a, b) => (b.doneAt ?? b.activityAt) - (a.doneAt ?? a.activityAt)),
      prs: (hall?.prs ?? []).filter((pr) => matchesSearch([...prFields(pr), pr.objectiveTitle, ...owner(pr)], tokens)),
      evidences: (hall?.evidences ?? []).filter((ev) => matchesSearch([ev.name, ev.label, ev.note, ev.mediaType, ev.objectiveTitle, ...owner(ev)], tokens)),
      artifacts: (hall?.artifacts ?? []).filter((art) => matchesSearch([art.label, art.note, art.url, art.objectiveTitle, ...owner(art)], tokens)),
      followups: (hall?.openFollowups ?? []).filter((fu) => matchesSearch([
        fu.title, fu.summary, fu.userImpact, fu.brief, fu.objectiveTitle, ...owner(fu), ...fu.evidence.flatMap((ev) => [ev.path, ev.text, ev.note]),
      ], tokens)),
      batches: (hall?.followupBatchGroups ?? []).filter((group) => matchesSearch([
        group.objectiveTitle, ...owner(group), ...group.items.flatMap((item) => [item.title, item.summary, item.userImpact, item.state, item.error]),
      ], tokens)),
    };
  }, [hall, tokens]);

  // 거를 수 있는 사령관과 구역. 고른 사령관 안의 구역만 센다.
  const { owners, theaters } = useMemo(() => {
    const byOwner = new Map<string, { readonly name: string; count: number }>();
    const byTheater = new Map<string, { readonly name: string; count: number }>();
    const bump = (map: typeof byOwner, id: string, name: string, count: number) => {
      if (!id || count <= 0) return;
      const entry = map.get(id);
      if (entry) entry.count += count;
      else map.set(id, { name: name || id, count });
    };
    const add = (item: TrophyOwned, count = 1) => {
      bump(byOwner, item.commodoreId, item.commodoreName, count);
      if (item.theaterLabel && (!commodoreId || item.commodoreId === commodoreId)) bump(byTheater, item.theaterId, item.theaterLabel, count);
    };
    for (const list of [found.objectives, found.prs, found.evidences, found.artifacts, found.followups]) for (const item of list) add(item);
    for (const group of found.batches) add(group, batchCount(group));
    if (commodoreId && !byOwner.has(commodoreId)) {
      byOwner.set(commodoreId, { name: actorByCommodoreId.get(commodoreId)?.name ?? villageByCommodoreId.get(commodoreId)?.label ?? commodoreId, count: 0 });
    }
    const sorted = (map: typeof byOwner) => [...map].map(([id, entry]) => ({ id, ...entry })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    return { owners: sorted(byOwner), theaters: sorted(byTheater) };
  }, [actorByCommodoreId, commodoreId, found, villageByCommodoreId]);
  const theater = theaterId ? theaters.find((entry) => entry.id === theaterId) ?? null : null;

  const view = useMemo(() => {
    const keep = (item: TrophyOwned) => (!commodoreId || item.commodoreId === commodoreId) && (!theater || item.theaterId === theater.id);
    return {
      objectives: found.objectives.filter(keep),
      prs: found.prs.filter(keep),
      evidences: found.evidences.filter(keep),
      artifacts: found.artifacts.filter(keep),
      followups: found.followups.filter(keep),
      batches: found.batches.filter(keep),
    };
  }, [commodoreId, found, theater]);
  const counts: Readonly<Record<WorldTrophyHallSection, number>> = {
    all: view.objectives.length,
    prs: view.prs.length,
    evidences: view.evidences.length + view.artifacts.length,
    followups: view.followups.length + view.batches.reduce((sum, group) => sum + batchCount(group), 0),
  };

  // 보기나 거르기를 바꾸면 더 편 만큼을 다시 접는다.
  const scope = [section, commodoreId, theater?.id, tokens.join(" ")].join("|");
  const limit = PAGE_SIZE + (extra.scope === scope ? extra.count : 0);
  const more = (shown: number, total: number) => shown < total ? (
    <div className="twk-fleet-loadmore">
      <KitButton tone="soft" data-testid="world-trophy-more" onClick={() => { playDistrictSelect(); setExtra({ scope, count: limit - PAGE_SIZE + PAGE_STEP }); }}>
        {t("loadMoreBtn", { count: Math.min(PAGE_STEP, total - shown) })}
      </KitButton>
    </div>
  ) : null;

  const openDetail = useCallback((params: {
    readonly objectiveId: string;
    readonly commodoreId?: string | null | undefined;
    readonly commodoreActorId?: string | null | undefined;
    readonly section?: WorldObjectiveDetailSection | undefined;
    readonly intent?: WorldObjectiveDetailIntent | undefined;
    readonly openerKey: string;
    readonly returnToWorld?: boolean | undefined;
  }) => {
    if (onOpenObjectiveDetail) {
      onOpenObjectiveDetail({
        objectiveId: params.objectiveId,
        commodoreId: params.commodoreId,
        section: params.section,
        intent: params.intent,
        openerKey: params.openerKey,
        fallbackSelector: FLEET_RETURN_SELECTOR,
        returnToWorld: params.returnToWorld ?? true,
        questBoardContext: { tab: "completed", commodoreId, section },
      });
    } else if (params.returnToWorld !== false && params.commodoreActorId) {
      playDistrictSelect();
      onInspectObjective(params.commodoreActorId, params.objectiveId);
    } else if (params.commodoreId) {
      playDistrictSelect();
      deps.openObjectiveInConsole(params.commodoreId, params.objectiveId);
      suspendTheWorld();
    }
  }, [commodoreId, deps, onInspectObjective, onOpenObjectiveDetail, section]);

  const settleFollowup = async (fu: WorldOpenFollowupItem, status: "adopting" | "discarding") => {
    const run = status === "adopting"
      ? deps.adoptObjectiveFollowup && (() => deps.adoptObjectiveFollowup!(fu.objectiveId, fu.id, fu.rev, language))
      : deps.discardObjectiveFollowup && (() => deps.discardObjectiveFollowup!(fu.objectiveId, fu.id, language));
    if (!run) return;
    const key = followupKey(fu);
    setFollowupActions((prev) => ({ ...prev, [key]: { status } }));
    let error: string | null = null;
    try {
      const result = await run();
      if (result.ok) { if (status === "adopting") playDistrictSelect(); }
      else error = result.error ?? t("followupUnknownError");
    } catch (caught) {
      error = caught instanceof Error ? caught.message : t("followupUnknownError");
    }
    setFollowupActions((prev) => {
      const next = { ...prev };
      if (error) next[key] = { status: "error", error };
      else delete next[key];
      return next;
    });
  };

  const retryFollowup = async (objectiveId: string, batchId: string, candidateId: string) => {
    if (!deps.retryObjectiveFollowup) return;
    const put = (error: string | null) => setRetryErrors((prev) => {
      const next = { ...prev };
      if (error) next[objectiveId] = error;
      else delete next[objectiveId];
      return next;
    });
    put(null);
    try {
      const result = await deps.retryObjectiveFollowup(objectiveId, batchId, candidateId, language);
      if (result.ok) playDistrictSelect();
      else put(result.error ?? t("followupUnknownError"));
    } catch (caught) {
      put(caught instanceof Error ? caught.message : t("followupUnknownError"));
    }
  };

  const face = (item: TrophyOwned, size = 28) => {
    const actor = actorByCommodoreId.get(item.commodoreId);
    return <FleetFace actor={actor} tone={actor?.tone ?? item.commodoreTone} size={size} still />;
  };
  /** PR, 결과물, 링크, 이어서 할 일이 나온 목표로 간다. */
  const sourceButton = (item: TrophyOwned & { readonly objectiveId: string; readonly objectiveTitle: string }, openerKey: string, target: { readonly section: WorldObjectiveDetailSection; readonly intent: WorldObjectiveDetailIntent }) => item.objectiveId ? (
    <KitButton
      size="sm"
      data-world-detail-opener={openerKey}
      aria-label={t("actionInspectObjectiveAria", { title: item.objectiveTitle })}
      title={tw("theWorld.fleet2.consoleReturns")}
      onClick={() => openDetail({ ...target, objectiveId: item.objectiveId, commodoreId: item.commodoreId, commodoreActorId: item.commodoreActorId, openerKey })}
    >
      {tw("theWorld.fleet2.openInConsole")}
    </KitButton>
  ) : null;
  const errorLine = (error: string): ReactNode => (
    <p className="twk-fleet-alert" role="alert"><WorldIcon name="warning" size={14} />{t("followupActionFailed", { error })}</p>
  );

  const now = Date.now();
  const renderObjectives = () => {
    const shown = view.objectives.slice(0, limit);
    const groups: { readonly label: string; readonly items: typeof shown }[] = [];
    for (const item of shown) {
      const label = dayLabel(item.doneAt ?? item.activityAt, now, language, tw);
      const last = groups.at(-1);
      if (last?.label === label) last.items.push(item);
      else groups.push({ label, items: [item] });
    }
    return (
      <>
        {groups.map((group) => (
          <section key={group.label} aria-label={group.label}>
            <div className="twk-cap" aria-hidden="true">{group.label}</div>
            {group.items.map((item) => {
              const openerKey = `th:obj:${item.objectiveId}`;
              const detail = { objectiveId: item.objectiveId, commodoreId: item.commodoreId, commodoreActorId: item.commodoreActorId, intent: "detail" as const, openerKey };
              const village = villageByCommodoreId.get(item.commodoreId) ?? null;
              const line = [
                item.commodoreName,
                item.theaterLabel,
                item.prs.length > 0 ? t("objectivePrPill", { count: item.prs.length }) : null,
                item.evidences.length + item.artifacts.length > 0 ? t("objectiveEvidencePill", { count: item.evidences.length + item.artifacts.length }) : null,
                item.openFollowups.length > 0 ? t("objectiveFollowupPill", { count: item.openFollowups.length }) : null,
                item.archived ? t("objectiveArchived") : null,
              ].filter(Boolean).join(", ");
              return (
                <div key={item.objectiveId} className="twk-row" onMouseEnter={playDistrictHover}>
                  <button
                    type="button"
                    className="twk-row-hit"
                    data-world-detail-opener={openerKey}
                    aria-label={t("actionInspectObjectiveAria", { title: item.title })}
                    title={tw("theWorld.fleet2.consoleReturns")}
                    onClick={() => openDetail(detail)}
                  >
                    {face(item)}
                    <span className="twk-main">
                      <b className="twk-fleet-title"><SwarmGlyph mode={item.executionMode} /><span className="twk-one">{item.title}</span></b>
                      <span className="twk-sub twk-fleet-line">{line}</span>
                    </span>
                  </button>
                  <span className="twk-acts">
                    {item.commodoreActorId ? (
                      <KitButton size="sm" aria-label={t("actionDialogueAria", { name: item.commodoreName })} onClick={() => { playDistrictSelect(); onClose(); onOpenDialogue(item.commodoreActorId!); }}>{tw("theWorld.fleet2.talk")}</KitButton>
                    ) : null}
                    <FleetMenu
                      icon="more"
                      size="sm"
                      label={t("actionMoreAria", { title: item.title })}
                      testId="world-trophy-more-btn"
                      groups={[{
                        id: "more",
                        items: [
                          ...((village && onWarpToVillage) || item.commodoreActorId ? [{
                            id: "village",
                            icon: "approach" as const,
                            label: tw("theWorld.fleet2.toVillage"),
                            ariaLabel: t("actionWarpVillageAria", { name: item.commodoreName }),
                            onSelect: () => {
                              playDistrictSelect();
                              if (village && onWarpToVillage) { onClose(); onWarpToVillage(village); }
                              else onVisitCommodore(item.commodoreActorId!, item.objectiveId);
                            },
                          }] : []),
                          {
                            id: "stay",
                            icon: "portalExit",
                            label: tw("theWorld.fleet2.stayInConsole"),
                            ariaLabel: t("actionOpenConsoleAria", { title: item.title }),
                            onSelect: () => openDetail({ ...detail, returnToWorld: false }),
                          },
                        ],
                      }]}
                    />
                  </span>
                  <span className="twk-fleet-trophy"><WorldIcon name="trophy" size={16} /></span>
                </div>
              );
            })}
          </section>
        ))}
        {more(shown.length, view.objectives.length)}
      </>
    );
  };

  const renderPrs = () => {
    const shown = view.prs.slice(0, limit);
    return (
      <>
        {shown.map((pr) => {
          const slug = `${pr.owner}/${pr.repo} #${pr.number}`;
          const state = classifyPrDisplayState(pr);
          const reason = pr.state === "error" ? getPrErrorReasonLabel(pr.errorCode, t) : null;
          const title = pr.title ?? pr.label ?? slug;
          const head = (
            <>
              {face(pr)}
              <span className="twk-main">
                <b className="twk-fleet-line">{title}</b>
                <span className="twk-sub twk-fleet-line"><SwarmGlyph mode={pr.executionMode} />{[pr.commodoreName, title === slug ? null : slug, title === pr.objectiveTitle ? null : pr.objectiveTitle, pr.note].filter(Boolean).join(", ")}</span>
              </span>
            </>
          );
          return (
            <div key={pr.id} className="twk-row" onMouseEnter={playDistrictHover}>
              {isSafeExternalUrl(pr.url)
                ? <a className="twk-row-hit" href={pr.url} target="_blank" rel="noopener noreferrer" aria-label={t("prOpenExternalAria", { repo: `${pr.owner}/${pr.repo}`, number: pr.number })}>{head}</a>
                : <span className="twk-row-hit">{head}</span>}
              <span className="twk-acts">{sourceButton(pr, `th:pr:${pr.id}`, { section: "evidence", intent: "results" })}</span>
              <span data-pr-display-state={state} title={reason ?? (pr.stale ? t("prStaleBadge") : undefined)}>
                <KitStatus kind={PR_STATUS[state]}>{getPrDisplayStateLabel(state, t)}</KitStatus>
              </span>
            </div>
          );
        })}
        {more(shown.length, view.prs.length)}
      </>
    );
  };

  const renderEvidences = () => {
    const shown = view.evidences.slice(0, limit);
    return (
      <>
        {shown.length > 0 ? (
          <div className="twk-cells twk-fleet-shots">
            {shown.map((ev) => {
              const name = ev.label || ev.name;
              return (
                <div key={ev.id} className="twk-fleet-shot">
                  <button
                    type="button"
                    className="twk-cell"
                    data-testid={`world-trophy-evidence-${ev.id}`}
                    aria-label={t(ev.isImage ? "evidenceOpenImageAria" : "evidenceOpenReportAria", { name })}
                    title={ev.note ?? undefined}
                    onClick={() => { playDistrictSelect(); setPreview(ev); }}
                  >
                    {ev.isImage
                      ? <img src={ev.mediaUrl} alt="" loading="lazy" decoding="async" />
                      : <span className="twk-fleet-doc"><WorldIcon name={ev.mediaType.startsWith("video/") ? "cinema" : "scroll"} size={26} /></span>}
                    <span className="twk-fleet-line">{name}</span>
                    <span className="twk-sub twk-fleet-line">{ev.commodoreName}, {ev.objectiveTitle}</span>
                  </button>
                  <KitButton
                    size="sm"
                    tone="soft"
                    icon="inspect"
                    label={tw("theWorld.fleet2.openInConsole")}
                    aria-label={t("actionInspectObjectiveAria", { title: ev.objectiveTitle })}
                    data-world-detail-opener={`th:ev:${ev.id}`}
                    onClick={() => openDetail({ objectiveId: ev.objectiveId, commodoreId: ev.commodoreId, commodoreActorId: ev.commodoreActorId, section: "evidence", intent: "results", openerKey: `th:ev:${ev.id}` })}
                  />
                </div>
              );
            })}
          </div>
        ) : null}
        {more(shown.length, view.evidences.length)}
        {view.artifacts.length > 0 ? (
          <section aria-label={t("headingArtifacts")}>
            <div className="twk-cap" aria-hidden="true">{t("headingArtifacts")} {view.artifacts.length}</div>
            {view.artifacts.map((artifact) => {
              const label = artifact.label || artifact.url;
              const head = (
                <>
                  {face(artifact)}
                  <span className="twk-main">
                    <b className="twk-fleet-line">{label}</b>
                    <span className="twk-sub twk-fleet-line"><SwarmGlyph mode={artifact.executionMode} />{[artifact.commodoreName, artifact.objectiveTitle, artifact.note].filter(Boolean).join(", ")}</span>
                  </span>
                </>
              );
              return (
                <div key={artifact.id} className="twk-row" onMouseEnter={playDistrictHover}>
                  {isSafeExternalUrl(artifact.url)
                    ? <a className="twk-row-hit" href={artifact.url} target="_blank" rel="noopener noreferrer" aria-label={t("artifactOpenExternalAria", { label })}>{head}</a>
                    : <span className="twk-row-hit">{head}</span>}
                  <span className="twk-acts">{sourceButton(artifact, `th:art:${artifact.id}`, { section: "evidence", intent: "results" })}</span>
                  <span className="twk-dim"><WorldIcon name="portalExit" size={14} /></span>
                </div>
              );
            })}
          </section>
        ) : null}
      </>
    );
  };

  const renderFollowups = () => {
    const shown = view.followups.slice(0, limit);
    return (
      <>
        {shown.map((fu) => {
          const key = followupKey(fu);
          const action = followupActions[key];
          const busy = action?.status === "adopting" || action?.status === "discarding";
          const open = openFollowup === key;
          return (
            <div key={key} className={`twk-row twk-fleet-fold${open ? " is-open" : ""}`} data-trophy-followup-card={key} onMouseEnter={playDistrictHover}>
              <button type="button" className="twk-row-hit" aria-expanded={open} onClick={() => setOpenFollowup(open ? null : key)}>
                {face(fu)}
                <span className="twk-main">
                  <b className="twk-fleet-line">{fu.title}</b>
                  <span className="twk-sub twk-fleet-line"><SwarmGlyph mode={fu.executionMode} />{[fu.commodoreName, fu.objectiveTitle, fu.summary].filter(Boolean).join(", ")}</span>
                </span>
              </button>
              <span className="twk-acts">
                {sourceButton(fu, `th:fu:${key}`, { section: "followup", intent: "followup" })}
                {fu.canAdopt && deps.discardObjectiveFollowup && deps.renderFollowupDiscardButton ? deps.renderFollowupDiscardButton({
                  candidateId: fu.id,
                  title: fu.title,
                  language,
                  disabled: busy,
                  busy: action?.status === "discarding",
                  className: "twk-btn is-sm",
                  onDiscard: () => void settleFollowup(fu, "discarding"),
                }) : null}
              </span>
              {fu.canAdopt && deps.adoptObjectiveFollowup ? (
                <KitButton size="sm" tone="soft" data-trophy-adopt-btn="true" aria-busy={action?.status === "adopting" || undefined} aria-label={t("followupAdoptAria", { title: fu.title })} disabled={busy} onClick={() => void settleFollowup(fu, "adopting")}>
                  {t(action?.status === "adopting" ? "followupAdoptingBtn" : "followupAdoptBtn")}
                </KitButton>
              ) : (
                <KitButton size="sm" tone="soft" data-trophy-adopt-btn="true" data-world-detail-opener={`th:fu-review:${key}`} aria-label={t("followupReviewOnBoardAria", { title: fu.title })} onClick={() => openDetail({ objectiveId: fu.objectiveId, commodoreId: fu.commodoreId, commodoreActorId: fu.commodoreActorId, section: "followup", intent: "followup", openerKey: `th:fu-review:${key}` })}>
                  {t("followupReviewOnBoardBtn")}
                </KitButton>
              )}
              {open || action?.status === "error" ? (
                <div className="twk-fleet-more">
                  {open ? (
                    <dl className="twk-fleet-facts">
                      {fu.summary ? <><dt>{t("followupSummaryLabel")}</dt><dd>{fu.summary}</dd></> : null}
                      {fu.userImpact ? <><dt>{t("followupImpactLabel")}</dt><dd>{fu.userImpact}</dd></> : null}
                      {fu.brief ? <><dt>{t("followupBriefLabel")}</dt><dd>{fu.brief}</dd></> : null}
                      {fu.evidence.length > 0 ? (
                        <>
                          <dt>{t("followupEvidenceLabel")}</dt>
                          {fu.evidence.map((ev, index) => (
                            <dd key={index}>{[ev.path ? `${ev.path}${ev.line !== null ? `:${ev.line}` : ""}` : null, ev.text ?? ev.note].filter(Boolean).join(" ")}</dd>
                          ))}
                        </>
                      ) : null}
                    </dl>
                  ) : null}
                  {action?.status === "error" && action.error ? errorLine(action.error) : null}
                </div>
              ) : null}
            </div>
          );
        })}
        {more(shown.length, view.followups.length)}
        {view.batches.length > 0 ? (
          <section aria-label={t("headingFollowupBatches")}>
            <div className="twk-cap" aria-hidden="true">{t("headingFollowupBatches")} {view.batches.reduce((sum, group) => sum + batchCount(group), 0)}</div>
            {view.batches.map((group) => (
              <div key={group.objectiveId} className="twk-row twk-fleet-fold" data-trophy-followup-batch-group={group.objectiveId}>
                {face(group)}
                <span className="twk-main">
                  <b className="twk-fleet-title"><SwarmGlyph mode={group.executionMode} /><span className="twk-one">{group.objectiveTitle}</span></b>
                  <span className="twk-sub twk-fleet-line">{group.commodoreName}</span>
                </span>
                <span className="twk-acts">{sourceButton(group, `th:fub:${group.objectiveId}`, { section: "followup", intent: "followup" })}</span>
                <div className="twk-fleet-more twk-fleet-shared">
                  {deps.renderFollowupBatchResults?.({
                    objectiveId: group.objectiveId,
                    language,
                    onRetry: (batchId, candidateId) => void retryFollowup(group.objectiveId, batchId, candidateId),
                    onOpenObjective: (objectiveId) => openDetail({ objectiveId, commodoreId: group.commodoreId, commodoreActorId: group.commodoreActorId, section: "brief", intent: "detail", openerKey: followupTargetOpenerKey(objectiveId) }),
                    getOpenTargetOpenerKey: followupTargetOpenerKey,
                  })}
                  {retryErrors[group.objectiveId] ? errorLine(retryErrors[group.objectiveId]!) : null}
                </div>
              </div>
            ))}
          </section>
        ) : null}
      </>
    );
  };

  const filtered = commodoreId !== null || theater !== null;
  const showAll = () => { playDistrictSelect(); setCommodoreId(null); setTheaterId(null); setQuery(""); };
  const filterName = [commodoreId ? owners.find((entry) => entry.id === commodoreId)?.name : null, theater?.name].filter(Boolean).join(", ");

  return (
    <KitPage
      tools={(
        <>
          <KitSeg
            label={t("sectionTabsAria")}
            value={section}
            options={SECTIONS.map((value) => ({ value, label: t(SECTION_LABEL[value]), count: counts[value] }))}
            testId={(value) => `world-trophy-section-${value}`}
            onChange={(next) => { playDistrictSelect(); setSection(next); }}
          />
          <FleetSearch value={query} onChange={setQuery} label={t("searchPlaceholder")} clearLabel={tw("theWorld.fleet2.clearSearch")} count={counts[section]} testId="world-trophy-search" />
          {owners.length > 0 ? (
            <FleetMenu
              icon="filter"
              label={tw("theWorld.fleet2.filter")}
              on={filtered}
              testId="world-trophy-filter"
              groups={[
                {
                  id: "commodore",
                  label: tw("theWorld.fleet2.commodore"),
                  items: [
                    { id: "all", label: tw("theWorld.fleet2.all"), checked: commodoreId === null, onSelect: () => { setCommodoreId(null); setTheaterId(null); } },
                    ...owners.map((entry) => ({ id: entry.id, label: entry.name, count: entry.count, checked: commodoreId === entry.id, testId: `world-trophy-filter-commodore-${entry.id}`, onSelect: () => { setCommodoreId(entry.id); setTheaterId(null); } })),
                  ],
                },
                ...(theaters.length > 0 ? [{
                  id: "theater",
                  label: tw("theWorld.fleet2.theater"),
                  items: [
                    { id: "all", label: tw("theWorld.fleet2.all"), checked: theater === null, onSelect: () => setTheaterId(null) },
                    ...theaters.map((entry) => ({ id: entry.id, label: entry.name, count: entry.count, checked: theater?.id === entry.id, testId: `world-trophy-filter-theater-${entry.id}`, onSelect: () => setTheaterId(entry.id) })),
                  ],
                }] : []),
              ]}
            />
          ) : null}
        </>
      )}
    >
      <div className="twk-body twk-scroll" data-trophy-hall="true" data-testid={`world-trophy-list-${section}`}>
        {filtered ? (
          <div className="twk-fleet-note">
            <span className="twk-sub twk-one">{tw("theWorld.fleet2.done.only", { name: filterName })}</span>
            <KitButton size="sm" tone="soft" data-testid="world-trophy-filter-clear" onClick={showAll}>{tw("theWorld.fleet2.showAll")}</KitButton>
          </div>
        ) : null}
        {hall?.loading ? <p className="twk-sub twk-fleet-note" role="status">{t("loadingHint")}</p> : null}
        {counts[section] === 0 ? (hall?.loading ? null
          : <FleetEmpty action={filtered || tokens.length > 0 ? tw("theWorld.fleet2.showAll") : undefined} onAction={showAll}>
              {filtered || tokens.length > 0 ? tw("theWorld.fleet2.noMatch") : t(EMPTY_LABEL[section])}
            </FleetEmpty>)
          : section === "all" ? renderObjectives()
            : section === "prs" ? renderPrs()
              : section === "evidences" ? renderEvidences()
                : renderFollowups()}
      </div>
      {preview ? (
        <TrophyPreview
          item={preview}
          language={language}
          t={t}
          render={deps.renderEvidencePreview}
          onClose={() => setPreview(null)}
        />
      ) : null}
    </KitPage>
  );
}

export const WorldTrophyPage = memo(WorldTrophyPageInner, (prev, next) => (
  prev.data.trophyHall === next.data.trophyHall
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
