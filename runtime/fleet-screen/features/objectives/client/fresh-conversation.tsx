import { VoyageCriterionDetail, VoyageReturnedReason, voyageStateLabel } from "./voyage-criteria.js";
import { objectiveProgress, runsWithoutMissions } from "@fleet-console/protocol/features/objectives/shared/types";
import { SwarmGlyph } from "./swarm-glyph.js";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { objectiveRecordAvatarKey } from "@fleet-console/protocol/features/commodore/shared/avatars";
import { getT as getCoreT } from "../../../core/client/src/i18n/index.js";
import { useConsoleState } from "../../../core/client/src/hooks/use-store.js";
import { getChromeState } from "../../../core/client/src/integration/store.js";
import { useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { useAvatarAccent } from "../../commodore/client/avatars/avatar-accent.js";
import { openCommandBoard } from "../../flow/client/command-board-store.js";
import { useConversationSurface } from "../../workbench/client/conversation/conversation-surface-store.js";
import { CaptionTipHost, CaptionWorldGlyph } from "@fleet-console/ui/caption-actions";
import type { ClientConversationCapability, ConversationSurfaceDescriptor } from "../../workbench/shared/conversation-surfaces.js";
import type { ObjectivesClientDeps } from "./deps.js";

import { isObjectiveStarted } from "@fleet-console/protocol/features/objectives/shared/board-state";
import type { Objective, ObjectiveCriterionProposal, ObjectiveMember } from "@fleet-console/protocol/features/objectives/shared/types";
import type { ObjectiveLaunchVariantRow } from "@fleet-console/protocol/features/objectives/shared/records/types";
import type { Translate } from "@fleet-console/i18n";
import { getT, type ObjectiveMessageKey } from "./i18n/index.js";
import { formatShortDueDate, isDueDateOverdue, useLocalTodayIso } from "./local-date.js";
import { LaunchedText, launchedWords, pickedLaunch, useLaunchRows } from "./launch-control.js";
import { LinkText } from "./link-text.js";
import { MissionDockGraph } from "./mission-dock-graph.js";
import { MissionDockSplit } from "../../execution/client/agent/chat/group/mission-dock.js";
import { memberMongleState, ObjectiveAvatar } from "./objective-avatar.js";
import { openObjectiveDetail } from "./unified-detail-nav.js";
import { FRESH_SURFACE_ID } from "./surface-ids.js";
import { objectiveStatusLabel } from "./objective-status-chip.js";
import { loadObjective, findAnyObjective, serverOfObjective, subscribeFinishedObjectivesStore, focusObjective, listedObjectiveSummaries, subscribeObjective, subscribeObjectiveOrFinished } from "./objectives-state.js";

/**
 * 대화 중심 화면의 「시작 전」 목표 — 지휘관 Objective 이 아직 없는 목표를 첫 메시지가 없는 대화처럼 가운데 칸에 세운다.
 * 완료해 지휘관이 보관된 목표도 같은 칸에 「완료」로 선다 — 입력창의 말은 지휘관에게 가고(범위 넓히기는 고르는 칩), 보내면 서버가 지휘관을 휴면으로 복원한다.
 * 칸이 서 있는 동안 호스트는 활성 Objective 을 비우므로 가운데 칸과 사이드바 하이라이트는 이 목표를 가리키고 우측 패널은 사령관을 유지한다.
 * 개시해 지휘관 Objective 이 서면 그 대화로 넘긴다(호스트의 포커스가 이 칸을 걷는다). 여닫기는 SDK 능력(`ctx.conversation`)만 쓴다.
 */

// 표면 id 는 리프 모듈(`surface-ids.ts`)이 갖는다 — 모듈 평가 순서와 무관하게 TDZ 를 피한다.
export { FRESH_SURFACE_ID };

let port: ClientConversationCapability | null = null;
type FreshWorldObjectivePort = NonNullable<ObjectivesClientDeps["worldObjective"]>;
let worldObjectivePort: FreshWorldObjectivePort | undefined;
const worldObjectiveListeners = new Set<() => void>();

export function connectFreshConversation(next: ClientConversationCapability | undefined): () => void {
  port = next ?? null;
  return () => { if (port === next) port = null; };
}

export function connectFreshWorldObjective(next: FreshWorldObjectivePort | undefined): () => void {
  worldObjectivePort = next;
  for (const listener of worldObjectiveListeners) listener();
  return () => {
    if (worldObjectivePort === next) {
      worldObjectivePort = undefined;
      for (const listener of worldObjectiveListeners) listener();
    }
  };
}

function subscribeFreshWorldObjective(listener: () => void): () => void {
  worldObjectiveListeners.add(listener);
  return () => { worldObjectiveListeners.delete(listener); };
}

function FreshWorldQuestAction({
  objectiveId,
  commodoreId,
  title,
  language,
}: {
  readonly objectiveId: string;
  readonly commodoreId: string;
  readonly title: string;
  readonly language: "en" | "ko";
}) {
  const world = useSyncExternalStore(subscribeFreshWorldObjective, () => worldObjectivePort, () => undefined);
  const subscribeEnabled = useCallback(
    (listener: () => void) => (world ? world.subscribeEnabled(listener) : () => {}),
    [world],
  );
  const readEnabled = useCallback(() => (world ? world.isEnabled() : false), [world]);
  const enabled = useSyncExternalStore(subscribeEnabled, readEnabled, () => false);
  if (!world || !enabled) return null;
  const t = getT(language);
  const label = t("objectives.world.openQuest");
  const aria = t("objectives.world.openQuestAria", { title });
  return (
    <CaptionTipHost label={label}>
      <button
        type="button"
        className="fleet-caption-action conversation-world-quest-btn"
        data-testid="objective-world-quest-shortcut"
        data-objective-id={objectiveId}
        aria-label={aria}
        onPointerDown={(event) => { event.stopPropagation(); }}
        onClick={() => { world.openObjective(commodoreId, objectiveId); }}
      >
        <CaptionWorldGlyph />
      </button>
    </CaptionTipHost>
  );
}

/**
 * 가운데 칸에 그 목표의 시작 화면을 세운다. 대화 중심 화면이 꺼져 있으면 false — 부르는 쪽이 지금까지의 표면을 연다.
 * 목표의 사령관을 함께 싣는다 — 목표의 `theaterId` 는 사령관 목표 폴더의 id 라 등록된 Theater 가 아니다. 호스트는 그 id 가 등록 Theater 가
 * 아니면 `params.commodoreId` 의 Theater 로 머리 도구모음·오른쪽 패널을 연다(이것이 없으면 오른쪽 패널이 서지 않는다).
 * `server`는 그 목표가 사는 머신이다. `theaterId` 를 주면 보관된 완료 목표를 찾을 Theater 도 된다 — 읽어 둔 끝난 목표에 없으면(그 뒤에 완료로 보관됐다) 다시 읽고, 다 읽기 전에는 칸이 서 있다.
 */
export function openFreshConversation(objectiveId: string, server: ServerStore | null, theaterId?: string, owner?: string): boolean {
  if (!port || !port.isActive()) return false;
  void loadObjective(objectiveId, server).catch(() => {});
  const known = findAnyObjective(objectiveId, server);
  const target = (theaterId || undefined) ?? known?.theaterId;
  // 부르는 쪽이 사령관을 알면(출처 따라가기) 아직 읽지 못한 보관 목표에도 사령관의 사이드바를 그대로 둔다.
  const commodoreId = owner ?? known?.commodoreId;
  const focusTitle = getChromeState().objectiveRecordSearchOpen;
  return port.open(FRESH_SURFACE_ID, { objectiveId, ...(focusTitle ? { focusTitle } : {}), ...(target ? { theaterId: target } : {}), ...(commodoreId ? { commodoreId } : {}) }, server);
}

/**
 * 목표의 가운데 칸을 연다 — 지휘관 Objective 이 목록에 있으면 그 대화로, 없으면 복원하지 않고 가운데 칸에 시작 화면(시작 전 목표)이나
 * 완료 화면(보관된 끝난 목표)을 세운다. 범위 넓히기는 완료 화면의 입력창이 받는다. 대화 중심 화면이 꺼져 있으면 false.
 */
export function goToObjective(objectiveId: string, theaterId: string, server: ServerStore | null): boolean {
  if (commanderLive(objectiveId, server)) { focusObjective(objectiveId, server); return true; }
  return openFreshConversation(objectiveId, server, theaterId);
}

/** 지금 가운데 칸에 시작 화면이 선 목표. 없으면 null. */
export function freshConversationObjectiveId(): string | null {
  const current = port?.current() ?? null;
  if (current?.surfaceId !== FRESH_SURFACE_ID) return null;
  const objectiveId = current.params.objectiveId;
  return typeof objectiveId === "string" ? objectiveId : null;
}

/** 가운데 칸이나 끝난 목표가 바뀌면 깨운다. */
export function subscribeShownFinished(listener: () => void): () => void {
  const offFresh = subscribeFreshConversation(listener);
  const offFinished = subscribeFinishedObjectivesStore(listener);
  return () => { offFresh(); offFinished(); };
}

/** 대화 배치·가운데 칸이 바뀌면 깨운다 — 사이드바 줄의 선택 표시가 가운데 칸을 따른다. */
export function subscribeFreshConversation(listener: () => void): () => void {
  return port?.subscribe(listener) ?? (() => {});
}

const objectiveIdOf = (params: Readonly<Record<string, unknown>>): string | null => (typeof params.objectiveId === "string" ? params.objectiveId : null);
/** 살아 있는 목록에서, 없으면 읽어 둔 끝난 목표(보관)에서 — 완료 화면과 그 입력창의 보드 동작이 같은 레코드를 읽는다. */
const findObjective = (objectiveId: string | null): Objective | null => (objectiveId === null ? null : findAnyObjective(objectiveId, serverOfObjective(objectiveId)));
const commodoreIdOf = (params: Readonly<Record<string, unknown>>): string | null => (typeof params.commodoreId === "string" && params.commodoreId ? params.commodoreId : null);
/** 지휘관 Objective 이 목록에 섰고 실제 시작됐거나 완료됐다 — 보관 후 복원된 미시작 휴면 레코드와 보관 describe 요약은 세지 않는다. */
export const commanderLive = (objectiveId: string, server: ServerStore | null): boolean => {
  const summary = listedObjectiveSummaries(server).find((item) => item.id === objectiveId);
  if (!summary) return false;
  const objective = findAnyObjective(objectiveId, server);
  if (!objective || objective.done) return true;
  return isObjectiveStarted(objective, summary.ownActivity ?? summary.activity);
};

function FreshMemberLaunch({ member, rows, t }: {
  readonly member: ObjectiveMember;
  readonly rows: readonly ObjectiveLaunchVariantRow[];
  readonly t: Translate<ObjectiveMessageKey>;
}) {
  const labels = { auto: t("objectives.commander.effortAuto"), fallback: t("objectives.launch.default") };
  if (member.sessionName !== null && member.model) {
    const running = launchedWords(rows, member.model, member.effort, labels);
    return (
      <span className="objectives-fresh-member-launch" title={running.title}>
        <LaunchedText model={running.model} words={running.words} />
      </span>
    );
  }
  const picked = pickedLaunch(member);
  if (!picked) {
    return (
      <span className="objectives-fresh-member-launch is-routing" title={t("objectives.members.assignedHint")}>
        <span className="objectives-launch-model">{t("objectives.members.assigned")}</span>
      </span>
    );
  }
  const chosen = launchedWords(rows, picked.model, picked.effort, labels);
  return (
    <span className="objectives-fresh-member-launch" title={chosen.title}>
      <LaunchedText model={chosen.model} words={chosen.words} />
    </span>
  );
}

function FreshProposalItem({ objective, proposal, t }: {
  readonly objective: Objective;
  readonly proposal: ObjectiveCriterionProposal;
  readonly t: Translate<ObjectiveMessageKey>;
}) {
  const targetIndex = proposal.target ? objective.criteria.findIndex((criterion) => criterion.id === proposal.target) : -1;
  const n = targetIndex >= 0 ? targetIndex + 1 : 0;
  const target = targetIndex >= 0 ? objective.criteria[targetIndex] : undefined;
  const label = proposal.kind === "add"
    ? t("objectives.proposal.add")
    : t(proposal.kind === "revise" ? "objectives.proposal.revise" : proposal.kind === "recheck" ? "objectives.proposal.recheck" : "objectives.proposal.retire", { n });
  return (
    <li className={`objectives-fresh-proposal is-${proposal.kind}`} aria-label={label}>
      <span className="objectives-fresh-criterion-mark is-proposal" aria-hidden="true" />
      <div className="objectives-fresh-criterion-body">
        <span className="objectives-fresh-proposal-kind">{label}</span>
        {proposal.kind === "revise" && target ? <del className="objectives-fresh-proposal-text is-old"><LinkText text={target.text} /></del> : null}
        {proposal.kind === "retire" ? (
          <>
            <del className="objectives-fresh-proposal-text"><LinkText text={target?.text ?? ""} /></del>
            {proposal.reason ? <span className="objectives-fresh-criterion-sub"><LinkText text={t("objectives.proposal.reason", { reason: proposal.reason })} /></span> : null}
          </>
        ) : proposal.kind === "recheck" ? (
          <>
            <span className="objectives-fresh-proposal-text"><LinkText text={target?.text ?? ""} /></span>
            {proposal.reason ? <span className="objectives-fresh-criterion-sub"><LinkText text={t("objectives.proposal.reason", { reason: proposal.reason })} /></span> : null}
            <span className="objectives-fresh-criterion-sub">{t("objectives.proposal.recheckHint")}</span>
          </>
        ) : (
          <span className="objectives-fresh-proposal-text"><LinkText text={proposal.text ?? ""} /></span>
        )}
      </div>
      <span className="objectives-fresh-criterion-state is-proposal">{t("objectives.proposal.state")}</span>
    </li>
  );
}

export function FreshObjectiveBody({ objectiveId, language, onClose, composer, inChat }: { readonly objectiveId: string; readonly language: "en" | "ko"; readonly onClose: () => void; readonly composer: (() => ReactNode) | undefined; readonly inChat?: boolean }) {
  const t = getT(language);
  const server = useMachine();
  const { objectiveRecordsHydrated } = useConsoleState();
  const read = () => findAnyObjective(objectiveId, server);
  const objective = useSyncExternalStore(subscribeObjectiveOrFinished, read, read);
  const accent = useAvatarAccent(objectiveRecordAvatarKey(objectiveId));
  const live = useSyncExternalStore(subscribeObjective, () => commanderLive(objectiveId, server), () => commanderLive(objectiveId, server));
  const launchRows = useLaunchRows();
  const today = useLocalTodayIso();
  const surface = useConversationSurface();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const searchTarget = surface?.surfaceId === FRESH_SURFACE_ID && surface.params.objectiveId === objectiveId
    && surface.params.focusTitle === true ? surface : null;
  const titleReady = !!objective && !live;
  // 검색 결과를 연 뒤 팔레트가 포커스를 놓을 때까지 기다린다. 같은 목표를 다시 고른 경우도 포함한다.
  useEffect(() => {
    if (!titleReady || !searchTarget) return;
    const frame = requestAnimationFrame(() => {
      const title = titleRef.current;
      if (!title || getChromeState().objectiveRecordSearchOpen) return;
      const doc = title.ownerDocument;
      if (doc.activeElement === doc.body) title.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [searchTarget, titleReady]);
  const [loadState, setLoadState] = useState({ objectiveId, pending: true, failed: false });
  const [attempt, retry] = useState(0);
  const pending = loadState.objectiveId !== objectiveId || loadState.pending;
  const failed = loadState.objectiveId === objectiveId && loadState.failed;
  const waiting = () => pending;
  const failedNow = () => failed;
  useEffect(() => {
    let live = true;
    setLoadState({ objectiveId, pending: true, failed: false });
    void loadObjective(objectiveId, server).then(() => { if (live) setLoadState({ objectiveId, pending: false, failed: false }); }, () => { if (live) setLoadState({ objectiveId, pending: false, failed: true }); });
    return () => { live = false; };
  }, [objectiveId, server, attempt]);
  // 개시·범위 넓히기·완료 뒤 메시지로 지휘관 Objective 이 서면 그 대화로 넘긴다. 목표가 사라지면(정리) 칸을 걷어 직전 대화로 돌아간다.
  // 읽는 중인지는 렌더 값이 아니라 지금 값으로 본다 — 바로 위 효과가 같은 커밋에서 다시 읽기를 시작했을 수 있다.
  useEffect(() => {
    if (live) focusObjective(objectiveId, server);
    else if ((objective === null && !waiting() && !failedNow()) || objective?.removed) onClose();
  }, [live, objective, objectiveId, server, onClose, pending, failed]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!objective) {
    if (!failed) return null;
    return (
      <div className="objectives-fresh-conversation">
        <div className="objectives-fresh-start">
          <p className="objectives-fresh-brief is-empty" role="alert">{t("objectives.fresh.loadFailed")}</p>
          <button type="button" className="objectives-btn is-small" onClick={() => retry((value) => value + 1)}>{t("objectives.followup.retry")}</button>
        </div>
      </div>
    );
  }
  // 이미 개시한 목표의 기록이 아직 오지 않았다. 오면 위에서 그 대화로 넘기므로 시작 화면을 비치지 않는다.
  if (objective.commander.started && !objective.done && !objective.archived && !objectiveRecordsHydrated) return null;
  const met = objective.criteria.filter((criterion) => !!criterion.met).length;
  const dueDate = !objective.done ? objective.dueDate : null;
  const overdue = isDueDateOverdue(dueDate, !!objective.done, today);
  const dueLabel = dueDate
    ? (overdue
      ? getCoreT(language)("commandBoard.card.overdue", { date: formatShortDueDate(dueDate) })
      : formatShortDueDate(dueDate))
    : null;
  const hasCriteriaSection = objective.criteria.length > 0 || objective.criteriaProposals.length > 0;
  const voyage = objective.executionMode === "voyage";
  const hasMembersSection = objective.executionMode !== "solo" && (!objective.done || objective.members.length > 0);
  const startBody = (
        <div className="objectives-fresh-start">
          <header className="objectives-fresh-header">
            <div className="objectives-fresh-head-row">
              <div className="objectives-fresh-badges">
                <span className="objectives-fresh-label">
                  {objective.archived || objective.done
                    ? objectiveStatusLabel(objective, t("objectives.graph.state.done"), language)
                    : <><span className="objectives-fresh-ring" aria-hidden="true" />{t("objectives.state.fresh")}</>}
                </span>
                {dueLabel && dueDate ? (
                  <span className={`objectives-fresh-due${overdue ? " is-overdue" : ""}`} title={dueDate}>
                    {dueLabel}
                  </span>
                ) : null}
              </div>
              {inChat ? null : <button
                type="button"
                className="objectives-fresh-board-link"
                onClick={() => openCommandBoard()}
              >
                <span aria-hidden="true">←</span>
                <span>{t("objectives.fresh.backToBoard")}</span>
              </button>}
            </div>
            <h2 ref={titleRef} tabIndex={-1} className="objectives-fresh-title"><SwarmGlyph mode={objective.executionMode} />{objective.title}</h2>
          </header>

          <section className="objectives-fresh-section objectives-fresh-brief-section" aria-label={t("objectives.objective.memo")}>
            {objective.note.trim()
              ? <p className="objectives-fresh-brief"><LinkText text={objective.note} /></p>
              : <p className="objectives-fresh-brief is-empty">{t("objectives.fresh.noBrief")}</p>}
          </section>

          {hasCriteriaSection ? (
            <section className="objectives-fresh-section" aria-label={t("objectives.criteria.title")}>
              <div className="objectives-fresh-section-head">
                <h3 className="objectives-fresh-section-title">{t("objectives.criteria.title")}</h3>
                <div className="objectives-fresh-section-meta">
                  {objective.criteria.length > 0 ? <span>{voyage ? t("objectives.voyage.count", objectiveProgress(objective)) : t("objectives.criteria.count", { met, total: objective.criteria.length })}</span> : null}
                  {objective.criteriaProposals.length > 0 ? (
                    <span className="is-pending">{t("objectives.criteria.pending", { count: objective.criteriaProposals.length })}</span>
                  ) : null}
                </div>
              </div>
              {objective.criteria.length > 0 ? (
                <ul className="objectives-fresh-criteria">
                  {objective.criteria.map((criterion, index) => (
                    <li key={criterion.id} className={`objectives-fresh-criterion${criterion.met ? " is-met" : ""}`}>
                      <span className="objectives-fresh-criterion-mark" aria-hidden="true" />
                      <span className="objectives-fresh-criterion-num" aria-hidden="true">{index + 1}</span>
                      <div className="objectives-fresh-criterion-body">
                        <span className="objectives-fresh-criterion-text"><LinkText text={criterion.text} /></span>
                        {voyage ? <>
                          <VoyageReturnedReason criterion={criterion} t={t} />
                          <VoyageCriterionDetail objectiveId={objective.id} criterion={criterion} t={t} />
                        </> : criterion.met ? (
                          <span className="objectives-fresh-criterion-sub is-evidence">
                            <LinkText text={t("objectives.criteria.evidence", { evidence: criterion.met })} />
                          </span>
                        ) : null}
                      </div>
                      <span className={`objectives-fresh-criterion-state${criterion.met ? " is-met" : ""}`}>
                        {voyage ? voyageStateLabel(criterion, t) : t(criterion.met ? "objectives.criteria.met" : "objectives.criteria.unchecked")}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
              {objective.criteriaProposals.length > 0 ? (
                <ul className="objectives-fresh-proposals">
                  {objective.criteriaProposals.map((proposal) => (
                    <FreshProposalItem key={proposal.id} objective={objective} proposal={proposal} t={t} />
                  ))}
                </ul>
              ) : null}
            </section>
          ) : null}

          {hasMembersSection ? (
            <section className="objectives-fresh-section" aria-label={t("objectives.members.title")}>
              <div className="objectives-fresh-section-head">
                <h3 className="objectives-fresh-section-title">{t("objectives.members.title")}</h3>
                {objective.members.length > 0 ? (
                  <span className="objectives-fresh-section-meta">{t("objectives.composer.members", { count: objective.members.length })}</span>
                ) : null}
              </div>
              {objective.members.length > 0 ? (
                <ul className="objectives-fresh-members">
                  {objective.members.map((member) => (
                    <li key={member.id} className="objectives-fresh-member">
                      <ObjectiveAvatar objectiveId={member.id} role="member" state={memberMongleState(objective, member.id, "closed")} size={28} />
                      <div className="objectives-fresh-member-main">
                        <div className="objectives-fresh-member-top">
                          <span className="objectives-fresh-member-role">{member.role}</span>
                          <FreshMemberLaunch member={member} rows={launchRows} t={t} />
                        </div>
                        {member.brief?.trim() ? (
                          <p className="objectives-fresh-member-brief"><LinkText text={member.brief} /></p>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="objectives-fresh-empty">{t("objectives.members.empty")}</p>
              )}
            </section>
          ) : null}
        </div>
  );
  return (
    <div
      className="objectives-fresh-conversation"
      style={accent}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
        const target = event.target;
        if (!(target instanceof Element) || !event.currentTarget.contains(target) || target === titleRef.current) return;
        if (target.closest('input, textarea, select, [contenteditable="true"], [role="menu"], [role="dialog"], [aria-modal="true"]')) return;
        if (!searchTarget) return;
        event.preventDefault();
        titleRef.current?.focus({ preventScroll: true });
      }}
    >
      {runsWithoutMissions(objective.executionMode) && objective.missions.length === 0 ? startBody : (
        <MissionDockSplit language={language} renderMissionGraph={(direction, controls) => <MissionDockGraph objective={objective} direction={direction} controls={controls} language={language} />}>
          {startBody}
        </MissionDockSplit>
      )}
      {/* 입력창은 호스트의 그룹 입력창이다 — 시작 전에는 구상·개시, 완료한 목표는 지휘관에게 가는 말과 범위 넓히기 칩을 받는다(보드 동작 계약). */}
      {composer ? composer() : objective.archived ? null : (
        <footer className="objectives-fresh-foot">
          <div className="objectives-fresh-composer" aria-disabled="true">{t("objectives.fresh.composer")}</div>
        </footer>
      )}
    </div>
  );
}

/** Console 이 가운데 칸에 세우는 시작 전 목표. 상세·편집은 목표 팝업이, 프로필 편집은 상단 이름 pill 팝오버가 맡는다. */
export const freshConversationSurface: ConversationSurfaceDescriptor = {
  id: FRESH_SURFACE_ID,
  title: (ctx) => findObjective(objectiveIdOf(ctx.params))?.title ?? getT(ctx.language)("objectives.state.fresh"),
  subtitle: (ctx) => {
    const objective = findObjective(objectiveIdOf(ctx.params));
    return objectiveStatusLabel(objective, getT(ctx.language)(objective?.done ? "objectives.graph.state.done" : "objectives.state.fresh"), ctx.language);
  },
  // 얼굴은 사이드바 줄의 표식과 같은 지휘관 아바타다(줄이 `avatarObjectiveId` 로 고르는 키).
  avatar: (ctx) => {
    const objectiveId = objectiveIdOf(ctx.params);
    const objective = findObjective(objectiveId);
    return objectiveId && objective ? { key: objectiveRecordAvatarKey(objectiveId), role: "commander", label: objective.title, state: objective.done ? "done" : "fresh" } : null;
  },
  // 시작 전·완료 목표도 진행 중 지휘관 대화와 같은 아바타 헤더로 지휘관·구성원 전원 아바타를 세운다.
  avatarHeader: (ctx) => {
    const objectiveId = objectiveIdOf(ctx.params);
    const objective = findObjective(objectiveId);
    if (!objectiveId || !objective) return null;
    const t = getT(ctx.language);
    const seen = new Set<string>([objectiveId]);
    const members = objective.members.flatMap((member) => {
      if (!member.id || seen.has(member.id)) return [];
      seen.add(member.id);
      return [{
        id: member.id,
        name: member.role.trim() || member.id.slice(0, 6),
        avatarKey: objectiveRecordAvatarKey(member.id),
        role: "member" as const,
        state: memberMongleState(objective, member.id, "closed"),
        onPress: () => { openObjectiveDetail({ objectiveId, commodoreId: objective.commodoreId, server: serverOfObjective(objectiveId), section: "members" }); },
      }];
    });
    return {
      lead: {
        key: objectiveRecordAvatarKey(objectiveId),
        role: "commander",
        label: objective.title,
        state: objective.done ? "done" : "fresh",
        tooltip: t("objectives.commander.title"),
      },
      members,
      ...(members.length > 0 ? {
        roster: {
          count: 1 + members.length,
          triggerMode: "chip" as const,
          leadEntry: {
            id: objectiveId,
            name: t("objectives.commander.title"),
            avatarKey: objectiveRecordAvatarKey(objectiveId),
            role: "commander" as const,
            state: objective.done ? "done" as const : "fresh" as const,
            active: true,
          },
        },
      } : {}),
    };
  },
  profileFooter: (ctx, close) => {
    const objectiveId = objectiveIdOf(ctx.params);
    const objective = findObjective(objectiveId);
    if (!objectiveId || !objective) return null;
    const t = getT(ctx.language);
    return (
      <div className="conversation-profile-meta">
        {objective.members.length > 0 ? <span>{t("objectives.composer.members", { count: objective.members.length })}</span> : null}
        <button
          type="button"
          className="conversation-profile-link"
          onClick={() => { close(); openObjectiveDetail({ objectiveId, commodoreId: objective.commodoreId, server: serverOfObjective(objectiveId) }); }}
        >
          {t("objectives.tabs.goal")} · {t(objective.executionMode === "solo" ? "objectives.commander.title" : "objectives.tabs.crew")}
        </button>
      </div>
    );
  },
  actions: (ctx) => {
    const objectiveId = objectiveIdOf(ctx.params);
    if (!objectiveId) return null;
    const objective = findObjective(objectiveId);
    const commodoreId = objective?.commodoreId ?? commodoreIdOf(ctx.params) ?? "";
    const title = objective?.title ?? getT(ctx.language)("objectives.state.fresh");
    return (
      <FreshWorldQuestAction
        objectiveId={objectiveId}
        commodoreId={commodoreId}
        title={title}
        language={ctx.language === "ko" ? "ko" : "en"}
      />
    );
  },
  subscribe: (listener) => {
    const offObjective = subscribeObjectiveOrFinished(listener);
    const offWorld = subscribeFreshWorldObjective(listener);
    return () => { offObjective(); offWorld(); };
  },
  // 개시하면 이 목표 id 로 지휘관 Objective 이 선다 — 입력창과 작업대는 같은 목표 문맥을 유지한다.
  standInObjectiveId: (ctx) => objectiveIdOf(ctx.params),
  commodoreId: (ctx) => findObjective(objectiveIdOf(ctx.params))?.commodoreId ?? commodoreIdOf(ctx.params),
  render: (ctx) => {
    const objectiveId = objectiveIdOf(ctx.params);
    return objectiveId ? <FreshObjectiveBody objectiveId={objectiveId} language={ctx.language} onClose={ctx.close} composer={ctx.composer} /> : null;
  },
};
