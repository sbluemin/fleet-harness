import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { SwarmGlyph } from "../../../../objectives/client/swarm-glyph.js";
import type {
  WorldActorSpec,
  WorldQuestApprovalSummary,
  WorldQuestBoardData,
  WorldQuestBoardTab,
  WorldQuestMissionSummary,
} from "../../../shared/world-types.js";
import type { TheWorldClientDeps, WorldSurfaceObjectiveDetailHandler } from "../../deps.js";
import { playDistrictHover, playDistrictSelect } from "../../engine/world-audio.js";
import { getWorldT } from "../../i18n/index.js";
import { resolveApprovalCommodoreId } from "../../standup/standup-status-adapter.js";
import { suspendTheWorld } from "../../world-store.js";
import { DecisionCard } from "../decide/decision-card.js";
import { KitButton, KitPage, KitProgress, KitSeg } from "../kit/world-kit.js";
import { useApprovalClock, WorldApprovalItem } from "../world-approval-card.js";
import { WorldIcon } from "../world-icons.js";
import { indexCommodoreActors } from "../world-panel-data.js";
import { FLEET_RETURN_SELECTOR, PageEmpty, PageFace, PageMenu, PageSearch, matchesSearch, splitSearch } from "./page-parts.js";
import "./fleet.css";

type QuestTab = "urgent" | "active" | "dormant";
type UrgentType = "all" | "approvals" | "asks" | "reviews";

export interface WorldQuestPageProps {
  readonly data: WorldQuestBoardData;
  readonly actors: readonly WorldActorSpec[];
  readonly deps: TheWorldClientDeps;
  readonly initialTab?: WorldQuestBoardTab | null | undefined;
  readonly onClose: () => void;
  readonly onVisitCommodore: (actorId: string, objectiveId?: string | null) => void;
  readonly onOpenDialogue: (actorId: string, askId?: string | null) => void;
  readonly onInspectObjective: (commodoreActorId: string, objectiveId: string) => void;
  readonly onOpenObjectiveDetail?: WorldSurfaceObjectiveDetailHandler | undefined;
  /** 승인의 내용이 아직 오지 않고 수만 왔을 때 여는 곳. */
  readonly onOpenApprovals?: (() => void) | undefined;
}

const asQuestTab = (tab: WorldQuestBoardTab | null | undefined): QuestTab | null =>
  tab === "urgent" || tab === "active" || tab === "dormant" ? tab : null;

/** 할 일의 이름 앞에 붙어 오는 차례 번호는 목록에서 쓰지 않는다. */
const stepName = (label: string): string => label.replace(/^\d+\.\s+/, "");

/** 함대 창의 퀘스트: 정할 것, 진행, 시작 전. 줄을 누르면 그 자리에서 펼쳐지고 하나만 펼쳐진다. */
export const WorldQuestPage = memo(function WorldQuestPage({
  data,
  actors,
  deps,
  initialTab,
  onClose,
  onVisitCommodore,
  onOpenDialogue,
  onInspectObjective,
  onOpenObjectiveDetail,
  onOpenApprovals,
}: WorldQuestPageProps) {
  const t = getWorldT(deps.commodore.language());
  const dormant = useMemo(
    () => data.dormantMissions ?? data.activeMissions.filter((mission) => mission.status === "dormant"),
    [data.activeMissions, data.dormantMissions],
  );
  const running = useMemo(
    () => (data.dormantMissions ? data.activeMissions : data.activeMissions.filter((mission) => mission.status !== "dormant")),
    [data.activeMissions, data.dormantMissions],
  );
  const [tab, setTab] = useState<QuestTab>(() => asQuestTab(initialTab)
    ?? (data.totalUrgentCount > 0 ? "urgent" : running.length > 0 || dormant.length === 0 ? "active" : "dormant"));
  const [query, setQuery] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [urgentType, setUrgentType] = useState<UrgentType>("all");
  const [urgentOwner, setUrgentOwner] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const next = asQuestTab(initialTab);
    if (next) setTab(next);
  }, [initialTab]);

  const actorByCommodoreId = useMemo(() => indexCommodoreActors(actors), [actors]);
  const now = useApprovalClock(tab === "urgent" && data.pendingApprovals.some((item) => item.expiresAt !== undefined));
  const tokens = useMemo(() => splitSearch(query), [query]);

  const changeTab = (next: QuestTab) => {
    playDistrictHover();
    setTab(next);
    setOpenId(null);
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  };
  const toggle = (id: string) => {
    playDistrictSelect();
    setOpenId((current) => (current === id ? null : id));
  };

  // ── 정할 것: 승인, 질문, 검토 ──
  const nameOf = (approval: WorldQuestApprovalSummary): string => {
    const actor = actorByCommodoreId.get(resolveApprovalCommodoreId(approval) ?? "");
    return approval.proposerName ?? actor?.name ?? approval.targetName ?? approval.subjectName ?? "";
  };
  const titleOf = (approval: WorldQuestApprovalSummary): string => {
    if (approval.type === "commodore.description") return t("theWorld.fleet2.quest.approveDescription", { name: approval.targetName ?? approval.subjectName ?? "" });
    if (approval.type === "computer.use") return t("theWorld.fleet2.quest.approveComputer");
    if (approval.type === "browser.handoff") return t("theWorld.fleet2.quest.approveBrowser");
    return approval.subjectName || approval.type || t("theWorld.approval.typeGeneric");
  };

  const owners = new Map<string, { readonly name: string; count: number }>();
  const countOwner = (id: string | null | undefined, name: string) => {
    if (!id) return;
    const found = owners.get(id);
    if (found) found.count += 1;
    else owners.set(id, { name: actorByCommodoreId.get(id)?.name ?? name, count: 1 });
  };
  for (const approval of data.pendingApprovals) countOwner(resolveApprovalCommodoreId(approval), nameOf(approval));
  for (const ask of data.asks) countOwner(ask.commodoreId, ask.commodoreName);
  for (const mission of data.reviewMissions) countOwner(mission.commodoreId, mission.commodoreName);
  const owner = urgentOwner && owners.has(urgentOwner) ? urgentOwner : null;

  const approvals = data.pendingApprovals.filter((item) => (!owner || resolveApprovalCommodoreId(item) === owner) && matchesSearch([
    nameOf(item), titleOf(item), item.subjectName, item.targetName, item.currentText, item.proposedText,
    item.browserTabTitle, item.browserReason, item.type, ...(item.tools ?? []), ...(item.requestedBy ?? []),
  ], tokens));
  const asks = data.asks.filter((ask) => (!owner || ask.commodoreId === owner) && matchesSearch([ask.commodoreName, ask.reason, ask.firstQuestion], tokens));
  const reviews = data.reviewMissions.filter((mission) => (!owner || mission.commodoreId === owner) && matchesSearch([mission.title, mission.commodoreName], tokens));
  // 아직 내용이 오지 않은 승인은 수만 안다.
  const unreadApprovals = owner || tokens.length > 0 ? 0 : Math.max(0, data.pendingApprovalsCount - data.pendingApprovals.length);
  const approvalCount = approvals.length + unreadApprovals;
  const urgentFiltered = urgentType !== "all" || owner !== null;
  const shows = (type: UrgentType) => urgentType === "all" || urgentType === type;
  const urgentCount = (shows("approvals") ? approvalCount : 0) + (shows("asks") ? asks.length : 0) + (shows("reviews") ? reviews.length : 0);
  const resetUrgent = () => { playDistrictSelect(); setUrgentType("all"); setUrgentOwner(null); setQuery(""); };

  const openDetail = (mission: WorldQuestMissionSummary, kind: "review" | "active" | "dormant", returnToWorld: boolean) => {
    if (!mission.objectiveId) return;
    if (onOpenObjectiveDetail) {
      onOpenObjectiveDetail({
        objectiveId: mission.objectiveId,
        commodoreId: mission.commodoreId,
        ...(kind === "review" ? { intent: "review" } : { intent: "detail", section: kind === "active" ? "missions" : "brief" }),
        openerKey: `qb:${kind}:${mission.objectiveId}`,
        fallbackSelector: FLEET_RETURN_SELECTOR,
        returnToWorld,
        questBoardContext: { tab },
      });
    } else if (returnToWorld && mission.commodoreActorId) {
      onInspectObjective(mission.commodoreActorId, mission.objectiveId);
    } else if (mission.commodoreId) {
      playDistrictSelect();
      deps.openObjectiveInConsole(mission.commodoreId, mission.objectiveId);
      suspendTheWorld();
    }
  };

  /** 목표 줄의 버튼: 대화, 가기, 콘솔에서 보기, 콘솔에 머물기. */
  const missionActions = (mission: WorldQuestMissionSummary, kind: "review" | "active" | "dormant"): ReactNode => {
    const tone = kind === "review" ? undefined : "soft";
    const canOpen = Boolean(mission.objectiveId && (onOpenObjectiveDetail || mission.commodoreActorId || mission.commodoreId));
    return (
      <>
        {mission.commodoreActorId ? (
          <>
            <KitButton size="sm" tone={tone} aria-label={t("theWorld.fleet2.talkAria", { name: mission.commodoreName })} onClick={() => onOpenDialogue(mission.commodoreActorId!)}>{t("theWorld.fleet2.talk")}</KitButton>
            <KitButton size="sm" tone={tone} aria-label={t("theWorld.questBoard.visitAria", { name: mission.commodoreName })} onClick={() => onVisitCommodore(mission.commodoreActorId!, mission.objectiveId)}>{t("theWorld.fleet2.go")}</KitButton>
          </>
        ) : null}
        {canOpen && kind !== "review" ? (
          <KitButton size="sm" tone="soft" data-testid={`world-quest-open-${mission.objectiveId}`} title={t("theWorld.fleet2.consoleReturns")} onClick={() => openDetail(mission, kind, true)}>{t("theWorld.fleet2.openInConsole")}</KitButton>
        ) : null}
        {mission.commodoreId && mission.objectiveId ? (
          <KitButton
            size="sm"
            tone={tone}
            icon="portalExit"
            label={t("theWorld.fleet2.stayInConsole")}
            aria-label={t("theWorld.questBoard.openInConsoleAria", { title: mission.title })}
            data-world-detail-stay-console={`qb:${kind}:${mission.objectiveId}`}
            onClick={() => openDetail(mission, kind, false)}
          />
        ) : null}
      </>
    );
  };

  const missionRow = (mission: WorldQuestMissionSummary, kind: "active" | "dormant") => {
    const open = openId === mission.id;
    const steps = mission.steps ?? [];
    const next = steps.find((step) => step.active) ?? steps.find((step) => !step.done);
    return (
      <div key={mission.id} className={`twk-row twk-fleet-fold${open ? " is-open" : ""}`} onMouseEnter={playDistrictHover}>
        <button
          type="button"
          className="twk-row-hit"
          aria-expanded={open}
          data-world-detail-opener={mission.objectiveId ? `qb:${kind}:${mission.objectiveId}` : undefined}
          onClick={() => toggle(mission.id)}
        >
          <PageFace actor={actorByCommodoreId.get(mission.commodoreId ?? "")} size={28} />
          <span className="twk-main">
            <b className="twk-fleet-title"><SwarmGlyph mode={mission.executionMode} /><span className="twk-one">{mission.title}</span></b>
            <span className="twk-sub twk-fleet-line">
              {kind === "dormant" ? t("theWorld.fleet2.quest.notStarted", { name: mission.commodoreName })
                : next ? t("theWorld.fleet2.quest.next", { name: mission.commodoreName, step: stepName(next.label) })
                  : mission.progressTotal > 0 && mission.progressDone >= mission.progressTotal ? t("theWorld.fleet2.quest.nextReview", { name: mission.commodoreName })
                    : mission.commodoreName}
            </span>
          </span>
        </button>
        {mission.progressTotal > 0 ? (
          <>
            <KitProgress className="twk-fleet-progress" done={mission.progressDone} total={mission.progressTotal} label={t("theWorld.fleet2.quest.progress")} />
            <span className="twk-dim twk-fleet-ratio">{mission.progressDone}/{mission.progressTotal}</span>
          </>
        ) : null}
        {kind === "dormant" ? (
          <KitButton size="sm" tone="soft" data-testid={`world-quest-start-${mission.objectiveId}`} title={t("theWorld.fleet2.consoleReturns")} onClick={() => openDetail(mission, kind, true)}>{t("theWorld.fleet2.quest.start")}</KitButton>
        ) : null}
        {open ? (
          <div className="twk-fleet-more">
            {steps.length > 0 ? (
              <ul>
                {steps.map((step) => (
                  <li key={step.id} className={step.done ? "is-done" : undefined}>
                    <span className="twk-page-check">{step.done ? <WorldIcon name="check" size={14} /> : null}</span>
                    {stepName(step.label)}
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="twk-fleet-buttons">{missionActions(mission, kind)}</div>
          </div>
        ) : null}
      </div>
    );
  };

  let firstUrgent = true;
  /** 정할 것의 줄. 노란 버튼은 하나뿐이라, 펼친 것이 있으면 그 안의 답하기가 갖는다. */
  const urgentRow = (id: string, head: { readonly actor: WorldActorSpec | null | undefined; readonly tone: WorldActorSpec["tone"]; readonly title: string; readonly line: string; readonly button: string; readonly testId: string }, acts: ReactNode, body: () => ReactNode) => {
    const open = openId === id;
    const pri = firstUrgent && openId === null;
    firstUrgent = false;
    return (
      <div key={id} className={`twk-row twk-fleet-fold${open ? " is-open" : ""}`} data-testid={head.testId} onMouseEnter={playDistrictHover}>
        <button type="button" className="twk-row-hit" aria-expanded={open} onClick={() => toggle(id)}>
          <PageFace actor={head.actor} size={32} />
          <span className="twk-main">
            <b className="twk-fleet-line">{head.title}</b>
            <span className="twk-sub twk-fleet-line">{head.line}</span>
          </span>
        </button>
        <span className="twk-acts">{acts}</span>
        {open ? null : <KitButton size="sm" tone={pri ? "pri" : "soft"} tabIndex={-1} aria-hidden="true" onClick={() => toggle(id)}>{head.button}</KitButton>}
        {open ? <div className="twk-fleet-more twk-fleet-answer"><DecisionCard itemKey={id}>{body()}</DecisionCard></div> : null}
      </div>
    );
  };

  const urgent = () => (
    <>
      {shows("approvals") && approvalCount > 0 ? (
        <section data-testid="world-quest-urgent-approvals">
          <div className="twk-cap">{t("theWorld.fleet2.quest.approvals")} {approvalCount}</div>
          {approvals.map((approval) => {
            const focus = approval.actorId ? (
              <button
                type="button"
                className="approval-btn"
                data-testid={`world-quest-approval-focus-${approval.id}`}
                aria-label={t("theWorld.approval.focusActorAria")}
                onClick={() => { playDistrictSelect(); onVisitCommodore(approval.actorId!, approval.objectiveId); }}
              >
                {t("theWorld.approval.focusActor")}
              </button>
            ) : undefined;
            const actor = actorByCommodoreId.get(resolveApprovalCommodoreId(approval) ?? "");
            return urgentRow(
              `approval:${approval.id}`,
              { actor, tone: actor?.tone ?? "amber", title: titleOf(approval), line: nameOf(approval), button: t("theWorld.fleet2.quest.look"), testId: `world-quest-approval-item-${approval.id}` },
              null,
              () => deps.renderApprovalCard?.({ approvalId: approval.id, actions: focus, onOpenBrowserTab: onClose }) ?? (
                <WorldApprovalItem
                  approval={approval}
                  deps={deps}
                  now={now}
                  onFocusActor={approval.actorId ? (actorId) => onVisitCommodore(actorId, approval.objectiveId) : undefined}
                  allowTestId={`world-quest-approval-allow-${approval.id}`}
                  denyTestId={`world-quest-approval-deny-${approval.id}`}
                  focusTestId={`world-quest-approval-focus-${approval.id}`}
                />
              ),
            );
          })}
          {unreadApprovals > 0 && onOpenApprovals ? (
            <div className="twk-row">
              <button type="button" className="twk-row-hit" data-testid="world-quest-board-open-approvals" onClick={() => { playDistrictSelect(); onClose(); onOpenApprovals(); }}>
                <span className="twk-fleet-face" style={{ width: 32 }}><WorldIcon name="bell" size={18} /></span>
                <b className="twk-main">{t("theWorld.fleet2.quest.moreApprovals", { count: unreadApprovals })}</b>
              </button>
            </div>
          ) : null}
        </section>
      ) : null}
      {shows("asks") && asks.length > 0 ? (
        <section data-testid="world-quest-urgent-asks">
          <div className="twk-cap">{t("theWorld.fleet2.quest.asks")} {asks.length}</div>
          {asks.map((ask) => urgentRow(
            `ask:${ask.askId}`,
            { actor: actorByCommodoreId.get(ask.commodoreId), tone: ask.commodoreTone, title: ask.firstQuestion || ask.reason, line: ask.firstQuestion && openId !== `ask:${ask.askId}` ? [ask.commodoreName, ask.reason].filter(Boolean).join(", ") : ask.commodoreName, button: t("theWorld.fleet2.quest.answer"), testId: `world-quest-ask-item-${ask.askId}` },
            <>
              <KitButton size="sm" aria-label={t("theWorld.questBoard.visitAria", { name: ask.commodoreName })} onClick={() => onVisitCommodore(ask.commodoreActorId)}>{t("theWorld.fleet2.go")}</KitButton>
              <KitButton
                size="sm"
                data-testid={`world-quest-ask-dialogue-${ask.askId}`}
                aria-label={t("theWorld.questBoard.openAskInDialogueAria", { name: ask.commodoreName, question: ask.firstQuestion || ask.reason })}
                onClick={() => onOpenDialogue(ask.commodoreActorId, ask.askId)}
              >
                {t("theWorld.fleet2.talk")}
              </KitButton>
            </>,
            () => deps.renderCommodoreAsks(ask.commodoreId, ask.askId),
          ))}
        </section>
      ) : null}
      {shows("reviews") && reviews.length > 0 ? (
        <section data-testid="world-quest-urgent-reviews">
          <div className="twk-cap">{t("theWorld.fleet2.quest.reviews")} {reviews.length}</div>
          {reviews.map((mission) => (
            <div key={mission.id} className="twk-row" onMouseEnter={playDistrictHover}>
              <button
                type="button"
                className="twk-row-hit"
                data-world-detail-opener={mission.objectiveId ? `qb:review:${mission.objectiveId}` : undefined}
                aria-label={t("theWorld.questBoard.reviewInConsoleAria", { title: mission.title })}
                title={t("theWorld.fleet2.consoleReturns")}
                onClick={() => openDetail(mission, "review", true)}
              >
                <PageFace actor={actorByCommodoreId.get(mission.commodoreId ?? "")} size={32} />
                <span className="twk-main">
                  <b className="twk-fleet-title"><SwarmGlyph mode={mission.executionMode} /><span className="twk-one">{mission.title}</span></b>
                  <span className="twk-sub twk-fleet-line">{t("theWorld.fleet2.quest.allDone", { name: mission.commodoreName })}</span>
                </span>
              </button>
              <span className="twk-acts">{missionActions(mission, "review")}</span>
              <KitButton size="sm" tone="soft" tabIndex={-1} aria-hidden="true" onClick={() => openDetail(mission, "review", true)}>{t("theWorld.fleet2.quest.review")}</KitButton>
            </div>
          ))}
        </section>
      ) : null}
    </>
  );

  const missions = (tab === "dormant" ? dormant : running).filter((mission) => matchesSearch([mission.title, mission.commodoreName, mission.theaterLabel], tokens));
  const filterGroups = [
    {
      id: "type",
      label: t("theWorld.fleet2.quest.filterType"),
      items: (["all", "approvals", "asks", "reviews"] as const).map((type) => ({
        id: type,
        label: t(type === "all" ? "theWorld.fleet2.all" : `theWorld.fleet2.quest.${type}`),
        checked: urgentType === type,
        testId: `world-quest-filter-type-${type}`,
        onSelect: () => setUrgentType(type),
      })),
    },
    {
      id: "owner",
      label: t("theWorld.fleet2.commodore"),
      items: [
        { id: "all", label: t("theWorld.fleet2.all"), checked: owner === null, testId: "world-quest-filter-commodore-all", onSelect: () => setUrgentOwner(null) },
        ...[...owners].sort((a, b) => b[1].count - a[1].count || a[1].name.localeCompare(b[1].name)).map(([id, entry]) => ({
          id,
          label: entry.name,
          count: entry.count,
          checked: owner === id,
          testId: `world-quest-filter-commodore-${id}`,
          onSelect: () => setUrgentOwner(id),
        })),
      ],
    },
  ];

  return (
    <KitPage
      tools={(
        <>
          <KitSeg
            label={t("theWorld.questBoard.tabsAria")}
            value={tab}
            options={[
              { value: "urgent", label: t("theWorld.fleet2.quest.urgent"), count: data.totalUrgentCount },
              { value: "active", label: t("theWorld.fleet2.quest.running"), count: running.length },
              { value: "dormant", label: t("theWorld.fleet2.quest.dormant"), count: dormant.length },
            ]}
            testId={(value) => `world-quest-tab-${value}`}
            onChange={changeTab}
          />
          <PageSearch value={query} onChange={setQuery} label={t("theWorld.fleet2.quest.find")} clearLabel={t("theWorld.fleet2.clearSearch")} count={tab === "urgent" ? urgentCount : missions.length} testId="world-quest-search" />
          {tab === "urgent" && data.totalUrgentCount > 0 ? (
            <PageMenu icon="filter" label={t("theWorld.fleet2.filter")} groups={filterGroups} on={urgentFiltered} testId="world-quest-filter" />
          ) : null}
        </>
      )}
    >
      <div ref={bodyRef} className="twk-body twk-scroll" data-testid={`world-quest-list-${tab}`}>
        {tab === "urgent" ? (
          data.totalUrgentCount === 0 ? <PageEmpty>{t("theWorld.fleet2.quest.urgentEmpty")}</PageEmpty>
            : urgentCount === 0 ? <PageEmpty action={<KitButton tone="soft" size="sm" data-testid="world-quest-filter-reset" onClick={resetUrgent}>{t("theWorld.fleet2.showAll")}</KitButton>} testId="world-quest-filter-empty">{t("theWorld.fleet2.noMatch")}</PageEmpty>
              : urgent()
        ) : missions.length > 0 ? missions.map((mission) => missionRow(mission, tab))
          : <PageEmpty>{t(tokens.length > 0 ? "theWorld.fleet2.noMatch" : tab === "active" ? "theWorld.fleet2.quest.runningEmpty" : "theWorld.fleet2.quest.dormantEmpty")}</PageEmpty>}
      </div>
    </KitPage>
  );
});
