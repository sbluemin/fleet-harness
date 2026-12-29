import { ObjectiveOpensGlyph } from "../../workbench/client/conversation/in-place-navigation.js";
import { VoyageCriterionDetail, VoyageReturnedReason, voyageStateLabel } from "./voyage-criteria.js";
import { SwarmGlyph } from "./swarm-glyph.js";
/**
 * 사람 차례 '결정 패킷(Decision Packet)' 연속 검토 모드.
 *
 * 보드 검토 대기함(Triage)의 대기 항목 순서 그대로(기준 제안 승인 · 검토 완료 · 후속 승격 · 기한 초과 등)와
 * 열린 사령관 확인 질문(openAsks)을 한 장의 패킷 흐름으로 묶어,
 * ① 사령관 넘김/대기 사유 ② 관련 임무·기준·봉인 증거 요약 ③ 자문·결정 맥락 ④ 바로 실행 버튼
 * 4종 맥락을 빠짐없이 표시하고, 처리로 사람 대기 상태가 해소되면 다음 항목으로 자동 전환한다.
 *
 * 사령관 확인 질문(openAsks)은 답변 폼을 복제하지 않고 요약 한 줄 + '사령관 대화에서 답하기 ↗' 딥링크만 제공한다.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import type { ConsoleLocale } from "@fleet-console/i18n";
import type { CommodoreAsk } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { livePersonHold } from "@fleet-console/protocol/features/objectives/shared/board-state";
import { criterionSealed,
  missionTitle,
  type Objective,
  type ObjectiveCriterionProposal,
  type ObjectiveMission,
  type ObjectiveResult,
  type PersonHoldTarget,
} from "@fleet-console/protocol/features/objectives/shared/types";

import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import { ServerScope } from "../../../core/client/src/runtime/server-scope.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { bandReason } from "./board-action-reasons.js";
import { livePersonHolds } from "./board-commodore.js";
import {
  commodoreAliasOf,
  commodoreRevision,
  loadCommodoreHost,
  openAsks,
  openCommodoreConversation,
  subscribeCommodore,
} from "./commodore-host.js";
import { DecisionList } from "./decisions.js";
import { FollowupCandidateList, FollowupDiscardedTrace } from "./followups-view.js";
import { discardedFollowups, isFollowupSelectable, newBatchId, openFollowups, reviewSubKey, steeredEdits } from "./followups.js";
import { graphMissionStates } from "./mission-states.js";
import { HandedFollowupCard } from "./handed-followups.js";
import { HandedInboxDetail } from "./handed-inbox.js";
import { getT, type ObjectiveMessageKey } from "./i18n/index.js";
import { ReviewFiles, ReviewSummary, reviewInfo } from "./swarm-review.js";
import { LinkText } from "./link-text.js";
import { memberMongleState, ObjectiveAvatar } from "./objective-avatar.js";
import {
  findAnyObjective,
  loadObjective,
  objectivesApi,
  subscribeObjectiveOrFinished,
  useObjectiveSummaries,
  writeObjective,
} from "./objectives-state.js";
import { bytesLabel, PrRow, safeExternalResultUrl, useNow } from "./result-content.js";
import { openResultViewer } from "./evidence-viewer.js";

export interface DecisionPacketObjectiveEntry {
  readonly id: string;
  readonly commodoreId: string;
  readonly commodoreName: string;
  readonly title: string;
  readonly column: "fresh" | "active" | "review" | "done";
  readonly due: { readonly date: string; readonly overdue: boolean } | null;
  readonly reviewNote: string | null;
  readonly updatedAt: number;
}

export interface DecisionPacketAskEntry {
  readonly commodoreId: string;
  readonly commodoreName: string;
  readonly ask: CommodoreAsk;
}

export interface DecisionPacketResume {
  readonly keys: readonly string[];
  readonly index: number;
  readonly resolvedCount: number;
}

/**
 * 사령관 대화에서 보드로 복귀할 때 기존 스냅샷 순서(`keys[index]`부터 끝까지, 끝에서는 처음으로 순환)상
 * 아직 살아 있는 첫 키를 고른다. 없으면 `undefined`를 반환해 호출자가 새 항목/빈 상태로 폴백한다.
 */
export function resumeReviewKey(
  resume: DecisionPacketResume,
  available: ReadonlySet<string>,
): string | undefined {
  const count = resume.keys.length;
  if (count === 0 || available.size === 0) return undefined;
  const start = Math.min(Math.max(0, resume.index), count - 1);
  for (let offset = 0; offset < count; offset += 1) {
    const key = resume.keys[(start + offset) % count]!;
    if (available.has(key)) return key;
  }
  return undefined;
}

export interface DecisionPacketProps {
  /** 보드 검토 대기함(triageItems)의 순서를 그대로 전달받는다(별도 경쟁 정렬 없음). */
  readonly entries: readonly DecisionPacketObjectiveEntry[];
  /** 보드 검토 대기함(triageAsks, I1 selectTriageOpenAsks)에서 이미 필터링된 열린 사령관 질문 목록. 주어지면 자체 수집 대신 그대로 사용한다. */
  readonly asks?: readonly DecisionPacketAskEntry[];
  /** 보드 필터 상태 변화 식별 키(필터 전환을 처리 완료로 오인하지 않도록 구분). */
  readonly filterKey?: string;
  /** 현재 보드 필터 기준 가시 사령관 목록(asks 미전달 시 commodore-host openAsks 폴백 경계). */
  readonly commodoreIds: readonly string[];
  /** 사령관 id -> 표시 이름 맵. */
  readonly commodoreNames: ReadonlyMap<string, string>;
  readonly language: ConsoleLocale;
  /** 특정 목표 카드에서 바로 패킷으로 진입할 때 초기 포커스할 목표 id. */
  readonly focusObjectiveId?: string | null;
  /** 같은 목표 id로 재진입할 때도 포커스를 갱신하기 위한 증가 카운터. */
  readonly focusNonce?: number;
  /** 사령관 대화에서 복귀할 때 패킷 위치와 처리 건수를 복원하는 스냅샷(마운트 시에만 사용). */
  readonly resume?: DecisionPacketResume;
  /** 선택적 사령관 아바타 렌더러(workspace/commodore 직접 import 회피). */
  readonly renderCommodoreMark?: (commodoreId: string) => ReactNode;
  /** 그 사령관이 사는 머신. 항목마다 그 머신에서 읽고 답한다. 생략하면 화면의 서버다. */
  readonly serverOf?: (commodoreId: string) => ServerStore | null;
  /** 전체 카드 뒷면 시트 열기. */
  readonly onOpenCardSheet: (objectiveId: string) => void;
  /** 지휘관 대화 열기. */
  readonly onOpenObjectiveChat: (commodoreId: string, objectiveId: string) => void;
  /** 사령관 대화 열기(열린 질문 딥링크). 없으면 commodore-host 경계로 폴백. */
  readonly onOpenCommodoreChat?: (commodoreId: string, ask?: CommodoreAsk, resume?: DecisionPacketResume) => void;
  /** 대기 목록으로 돌아가기. */
  readonly onBackToList: () => void;
  /** 보드 전체 화면으로 돌아가기. */
  readonly onBackToBoard?: () => void;
  /** 패킷 활성 항목이 자동 전환·이전/다음 이동 등으로 바뀔 때 호출(초기 마운트 제외 — 상위 스크롤 최상단 복원용). */
  readonly onStepChange?: (stepKey: string | null) => void;
  /** 닫힘 모션 진행 중 여부(상위 스테이지가 언마운트 전에 닫힘 키프레임을 재생할 때 사용). */
  readonly closing?: boolean;
}

type PacketStep =
  | { readonly kind: "objective"; readonly key: string; readonly entry: DecisionPacketObjectiveEntry }
  | { readonly kind: "ask"; readonly key: string; readonly item: DecisionPacketAskEntry };

function objectiveStepKey(objectiveId: string): string {
  return `objective:${objectiveId}`;
}

function askStepKey(commodoreId: string, askId: string): string {
  return `ask:${commodoreId}:${askId}`;
}

function resolveInitialSelection(
  steps: readonly PacketStep[],
  focusObjectiveId: string | null,
  resume?: DecisionPacketResume,
): { readonly activeKey: string | null; readonly lastIndex: number; readonly resolvedCount: number } {
  if (focusObjectiveId) {
    const nextKey = objectiveStepKey(focusObjectiveId);
    const idx = steps.findIndex((step) => step.key === nextKey);
    return { activeKey: nextKey, lastIndex: idx >= 0 ? idx : 0, resolvedCount: 0 };
  }
  if (resume) {
    const available = new Set(steps.map((step) => step.key));
    const selectedKey = resume.keys[resume.index];
    const resolvedAsk = Boolean(selectedKey?.startsWith("ask:") && !available.has(selectedKey));
    const resolvedCount = resume.resolvedCount + (resolvedAsk ? 1 : 0);
    const matchedKey = resumeReviewKey(resume, available);
    if (matchedKey !== undefined) {
      const idx = steps.findIndex((step) => step.key === matchedKey);
      return { activeKey: matchedKey, lastIndex: idx >= 0 ? idx : 0, resolvedCount };
    }
    return { activeKey: steps[0]?.key ?? null, lastIndex: 0, resolvedCount };
  }
  return { activeKey: steps[0]?.key ?? null, lastIndex: 0, resolvedCount: 0 };
}

const MAX_COMPACT_MISSIONS = 4;
const MAX_COMPACT_CONSULTS = 3;
const MAX_COMPACT_DECISIONS = 3;

const CheckGlyph = () => (
  <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2.2 6.2 4.8 8.8 9.8 3.2" />
  </svg>
);

const ExternalGlyph = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M6.5 3.5h6v6M12.5 3.5 5.5 10.5M3.5 6.5v6h6" />
  </svg>
);

function shownActivity(activity: string): string {
  return activity === "background" ? "running" : activity;
}

function formatRelativeAge(timestamp: number, language: ConsoleLocale): string {
  const diffMs = Math.max(0, Date.now() - timestamp);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return language === "ko" ? "방금" : "Just now";
  if (mins < 60) return language === "ko" ? `${mins}분 전` : `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return language === "ko" ? `${hours}시간 전` : `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return language === "ko" ? `${days}일 전` : `${days}d ago`;
}

function formatStamp(at: number, language: ConsoleLocale): string {
  const date = new Date(at);
  const locale = language === "ko" ? "ko-KR" : "en-US";
  const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date);
  if (date.toDateString() === new Date().toDateString()) return time;
  return `${new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(date)} ${time}`;
}

function formatShortDue(iso: string): string {
  const parts = iso.split("-");
  if (parts.length !== 3) return iso;
  return `${Number(parts[1])}/${Number(parts[2])}`;
}

function askOneLineSummary(ask: CommodoreAsk): string {
  const firstQuestion = ask.questions[0]?.text?.trim();
  if (firstQuestion) return firstQuestion;
  const reason = ask.reason.trim();
  if (reason) return reason;
  return ask.questions[0]?.header?.trim() ?? "";
}

function holdKindKey(target: PersonHoldTarget): ObjectiveMessageKey {
  if (target === "criteria") return "objectives.packet.kind.criteria";
  if (target === "review") return "objectives.packet.kind.review";
  return "objectives.packet.kind.followup";
}

function resultDisplayName(result: ObjectiveResult, untitled: string): string {
  if (result.label) return result.label;
  if (result.kind === "evidence") return result.name;
  if (result.kind === "pr") return result.observation.title ?? `${result.owner}/${result.repo} #${result.number}`;
  return untitled;
}

async function objectivePost(objectiveId: string, language: ConsoleLocale, path: string, body: Record<string, unknown>, server: ServerStore | undefined): Promise<void> {
  await writeObjective(path, { objectiveId, language, ...body }, server);
}

/** hold 없이 criteriaProposals만 대기 중일 때 기존 /criterion/* 서버 액션으로 제자리 처리. */
function DirectCriteriaAction({ objective, language }: {
  readonly objective: Objective;
  readonly language: ConsoleLocale;
}) {
  const t = getT(language);
  const server = useOptionalActiveServerStore() ?? undefined;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [noteId, setNoteId] = useState<string | null>(null);
  useEffect(() => { setError(null); setNoteId(null); }, [objective.id]);

  const proposals = objective.criteriaProposals;
  if (objective.done || proposals.length === 0) return null;

  const run = (path: string, body: Record<string, unknown>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    void objectivePost(objective.id, language, path, body, server)
      .catch((failure: unknown) => setError(t("objectives.band.failedAction", { reason: bandReason(t, failure) })))
      .finally(() => setBusy(false));
  };

  return (
    <div className="commodore-person-inbox-detail">
      {proposals.map((proposal: ObjectiveCriterionProposal) => {
        const index = proposal.target ? objective.criteria.findIndex((criterion) => criterion.id === proposal.target) : -1;
        const target = index >= 0 ? objective.criteria[index]! : null;
        const n = index + 1;
        const label = proposal.kind === "add"
          ? t("objectives.proposal.add")
          : t(
              proposal.kind === "revise"
                ? "objectives.proposal.revise"
                : proposal.kind === "recheck"
                  ? "objectives.proposal.recheck"
                  : "objectives.proposal.retire",
              { n },
            );
        return (
          <div key={proposal.id} className="commodore-person-inbox-proposal" role="group" aria-label={label}>
            <p className="commodore-person-inbox-kindline">{label}</p>
            {proposal.kind === "revise" && target ? <del><LinkText text={target.text} /></del> : null}
            {proposal.kind === "retire"
              ? <del><LinkText text={target?.text ?? ""} /></del>
              : proposal.kind === "recheck"
                ? <p><LinkText text={target?.text ?? ""} /></p>
                : <p><LinkText text={proposal.text ?? ""} /></p>}
            {proposal.reason ? (
              <p className="commodore-person-inbox-sub">
                <LinkText text={t("objectives.proposal.reason", { reason: proposal.reason })} />
              </p>
            ) : null}
            <div className="commodore-person-inbox-acts">
              <button type="button" className="group-card-send is-quiet" disabled={busy} onClick={() => run("/criterion/reject", { proposalId: proposal.id })}>
                {t("objectives.proposal.reject")}
              </button>
              <button type="button" className="group-card-send" disabled={busy} onClick={() => run("/criterion/approve", { proposalId: proposal.id })}>
                {t("objectives.proposal.approve")}
              </button>
              <button
                type="button"
                className="group-card-send is-quiet"
                disabled={busy}
                aria-expanded={noteId === proposal.id}
                onClick={() => setNoteId((current) => (current === proposal.id ? null : proposal.id))}
              >
                {t(proposal.annotation ? "objectives.proposal.annotateEdit" : "objectives.proposal.annotate")}
              </button>
            </div>
            {noteId === proposal.id ? (
              <textarea
                className="commodore-person-inbox-note"
                rows={2}
                maxLength={300}
                defaultValue={proposal.annotation ?? ""}
                aria-label={t("objectives.proposal.annotationAria")}
                onBlur={(event) => {
                  const value = event.target.value.trim();
                  if (value !== (proposal.annotation ?? "")) run("/criterion/annotate", { proposalId: proposal.id, annotation: value });
                }}
              />
            ) : null}
          </div>
        );
      })}
      <div className="group-card-foot">
        {error ? <span className="group-card-error" role="alert">{error}</span> : <span />}
        {proposals.length > 1 ? (
          <button type="button" className="group-card-send" disabled={busy} onClick={() => run("/criterion/approve-all", {})}>
            {t("objectives.criteria.approveAll")}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** hold 없이 awaitingReview만 켜진 목표를 실제 /objective/complete · /followup/discard 계약으로 완료. */
export function DirectReviewAction({ objective, language, summaryShown = false }: {
  readonly summaryShown?: boolean;
  readonly objective: Objective;
  readonly language: ConsoleLocale;
}) {
  const t = getT(language);
  const server = useOptionalActiveServerStore() ?? undefined;
  const review = reviewInfo(objective);
  const candidates = openFollowups(objective);
  const selectable = isFollowupSelectable(objective);
  const [picks, setPicks] = useState<ReadonlyMap<string, number>>(() => new Map());
  const [openId, setOpenId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setPicks(new Map()); setOpenId(null); setError(null); }, [objective.id]);

  if (objective.done || !objective.awaitingReview) return null;

  const chosen = candidates.filter((candidate) => picks.get(candidate.id) === candidate.rev);
  const blocked = objective.criteriaProposals.length > 0 || steeredEdits(objective);

  const guarded = (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    void work()
      .catch((failure: unknown) => setError(t("objectives.band.failedAction", { reason: bandReason(t, failure) })))
      .finally(() => setBusy(false));
  };

  const complete = () => {
    if (blocked) return;
    guarded(async () => {
      if (!selectable || chosen.length === 0) await objectivePost(objective.id, language, "/objective/complete", {}, server);
      else await objectivePost(objective.id, language, "/objective/complete", { batchId: newBatchId(), followups: chosen.map(({ id, rev }) => ({ id, rev })) }, server);
      setPicks(new Map());
    });
  };

  return (
    <div className="commodore-person-inbox-detail">
      {review.compact
        ? !summaryShown && <ReviewSummary objective={objective} t={t} />
        : <p className="objectives-packet-action-hint">{t("objectives.packet.directReviewHint")}</p>}
      {selectable && candidates.length > 0 ? (
        <>
          <FollowupCandidateList
            candidates={candidates}
            selectable
            rowDiscard
            selection={new Set(chosen.map((candidate) => candidate.id))}
            t={t}
            idPrefix={`packet-review-${objective.id}`}
            openId={openId}
            onOpenChange={setOpenId}
            onToggleCheck={(candidateId, checked) => {
              const rev = candidates.find((candidate) => candidate.id === candidateId)?.rev ?? 1;
              setPicks((current) => {
                const next = new Map(current);
                if (checked) next.set(candidateId, rev);
                else next.delete(candidateId);
                return next;
              });
              setError(null);
            }}
            onDiscard={(candidateId) => guarded(() => objectivePost(objective.id, language, "/followup/discard", { candidateId }, server))}
          />
          <FollowupDiscardedTrace discarded={discardedFollowups(objective)} t={t} />
        </>
      ) : null}
      <div className="group-card-foot">
        {error ? (
          <span className="group-card-error" role="alert">{error}</span>
        ) : review.compact && !blocked && !chosen.length ? null : (
          <span className="group-card-route">
            {blocked
              ? t(objective.criteriaProposals.length > 0 ? "objectives.followup.bodyGated" : "objectives.followup.bodyEdited")
              : selectable && chosen.length > 0
                ? t("objectives.followup.sendSome", { k: chosen.length })
                : t(reviewSubKey(objective.executionMode, objective.criteria.length > 0 ? "objectives.review.subCriteria" : "objectives.review.sub"))}
          </span>
        )}
        <button type="button" className="group-card-send" disabled={busy || blocked} aria-busy={busy || undefined} onClick={complete}>
          {t(review.label)}
        </button>
      </div>
    </div>
  );
}

export function DecisionPacket({
  entries,
  asks,
  filterKey,
  commodoreIds,
  commodoreNames,
  language,
  focusObjectiveId = null,
  focusNonce = 0,
  resume,
  renderCommodoreMark,
  serverOf,
  onOpenCardSheet,
  onOpenObjectiveChat,
  onOpenCommodoreChat,
  onBackToList,
  onBackToBoard,
  onStepChange,
  closing = false,
}: DecisionPacketProps) {
  const t = useMemo(() => getT(language), [language]);
  const now = useNow();
  const contextServer = useOptionalActiveServerStore();

  // 사령관 호스트의 openAsks 구독 + 미적재 사령관 수화(외부 asks 미전달 시 폴백)
  const commRev = useSyncExternalStore(subscribeCommodore, commodoreRevision, commodoreRevision);
  const commodoreIdsKey = useMemo(() => commodoreIds.join(","), [commodoreIds]);
  const effectiveFilterKey = filterKey ?? commodoreIdsKey;

  useEffect(() => {
    if (asks !== undefined) return;
    for (const id of commodoreIds) {
      if (id) void loadCommodoreHost(id);
    }
  }, [asks, commodoreIds, commodoreIdsKey]);

  const askItems = useMemo<readonly DecisionPacketAskEntry[]>(() => {
    if (asks !== undefined) {
      return asks.filter((item) => !item.ask.settled);
    }
    void commRev;
    const out: DecisionPacketAskEntry[] = [];
    for (const cid of commodoreIds) {
      const openList = openAsks(cid);
      if (openList.length === 0) continue;
      const name = commodoreNames.get(cid) ?? commodoreAliasOf(cid) ?? cid;
      for (const ask of openList) {
        if (ask.settled) continue;
        out.push({ commodoreId: cid, commodoreName: name, ask });
      }
    }
    return out.sort((a, b) => a.ask.at - b.ask.at || (a.ask.id < b.ask.id ? -1 : a.ask.id > b.ask.id ? 1 : 0));
  }, [asks, commRev, commodoreIds, commodoreNames]);

  // 대기 목록과 같은 순서로 미답 질문을 먼저 보여 준다.
  const steps = useMemo<readonly PacketStep[]>(() => [
    ...askItems.map((item): PacketStep => ({ kind: "ask", key: askStepKey(item.commodoreId, item.ask.id), item })),
    ...entries.map((entry): PacketStep => ({ kind: "objective", key: objectiveStepKey(entry.id), entry })),
  ], [askItems, entries]);

  const [initial] = useState(() => resolveInitialSelection(steps, focusObjectiveId, resume));
  const [activeKey, setActiveKey] = useState<string | null>(initial.activeKey);
  const [lastIndex, setLastIndex] = useState(initial.lastIndex);
  const [resolvedCount, setResolvedCount] = useState(initial.resolvedCount);
  const [advancedNotice, setAdvancedNotice] = useState(false);

  const [showAllMissions, setShowAllMissions] = useState(false);
  const [showAllConsults, setShowAllConsults] = useState(false);
  const [showAllDecisions, setShowAllDecisions] = useState(false);

  // 외부 카드 클릭으로 특정 목표 진입 시 포커스 반영
  useEffect(() => {
    if (!focusObjectiveId) return;
    const nextKey = objectiveStepKey(focusObjectiveId);
    const idx = steps.findIndex((step) => step.key === nextKey);
    setActiveKey(nextKey);
    if (idx >= 0) setLastIndex(idx);
    setAdvancedNotice(false);
  }, [focusObjectiveId, focusNonce]); // eslint-disable-line react-hooks/exhaustive-deps

  const currentIndex = useMemo(() => {
    if (steps.length === 0) return -1;
    const found = activeKey ? steps.findIndex((step) => step.key === activeKey) : -1;
    if (found >= 0) return found;
    return Math.min(lastIndex, steps.length - 1);
  }, [activeKey, lastIndex, steps]);

  const currentStep = currentIndex >= 0 ? steps[currentIndex] ?? null : null;
  const currentStepKey = currentStep?.key ?? null;
  const currentObjectiveId = currentStep?.kind === "objective" ? currentStep.entry.id : null;
  const serverOfStep = (step: PacketStep | null | undefined): ServerStore | undefined => {
    const owner = step?.kind === "objective" ? step.entry.commodoreId : step?.item.commodoreId;
    return (owner && serverOf?.(owner)) || contextServer || undefined;
  };
  const currentServer = serverOfStep(currentStep);
  const objectiveSummaries = useObjectiveSummaries(currentServer);

  // 패킷 항목이 바뀔 때만(자동 전환·이전/다음·완료 화면 전환) 스크롤 컨테이너를 최상단으로 복원한다.
  // 초기 마운트는 건드리지 않아 보드↔대화 왕복 스크롤 복원(#3115)과 충돌하지 않는다.
  const mountedStepKeyRef = useRef<string | null | undefined>(undefined);
  const onStepChangeRef = useRef(onStepChange);
  onStepChangeRef.current = onStepChange;
  useLayoutEffect(() => {
    if (mountedStepKeyRef.current === undefined) {
      mountedStepKeyRef.current = currentStepKey;
      return;
    }
    if (mountedStepKeyRef.current === currentStepKey) return;
    mountedStepKeyRef.current = currentStepKey;
    onStepChangeRef.current?.(currentStepKey);
  }, [currentStepKey]);

  // 현재 표시 목표 실시간 구독 + 전체 데이터 수화(results·consultations·decisions·followups·criteriaProposals)
  const readLiveObjective = useCallback(
    () => (currentObjectiveId ? findAnyObjective(currentObjectiveId, currentServer) : null),
    [currentObjectiveId, currentServer],
  );
  const liveObjective = useSyncExternalStore(subscribeObjectiveOrFinished, readLiveObjective, readLiveObjective);

  const nextObjectiveStep = useMemo(
    () => currentIndex < 0 ? undefined : steps.slice(currentIndex + 1).find((step) => step.kind === "objective"),
    [currentIndex, steps],
  );
  const nextObjectiveId = nextObjectiveStep?.kind === "objective" ? nextObjectiveStep.entry.id : null;
  const nextServer = serverOfStep(nextObjectiveStep);

  useEffect(() => {
    if (!currentObjectiveId || !objectivesApi()) return;
    void loadObjective(currentObjectiveId, currentServer).catch(() => undefined);
    // 다음 목표 항목도 미리 수화해 연속 전환 지연을 줄인다.
    if (nextObjectiveId && nextObjectiveId !== currentObjectiveId) {
      void loadObjective(nextObjectiveId, nextServer).catch(() => undefined);
    }
  }, [currentObjectiveId, currentServer, nextObjectiveId, nextServer]);

  // 항목 전환 시 펼침 토글 초기화
  useEffect(() => {
    setShowAllMissions(false);
    setShowAllConsults(false);
    setShowAllDecisions(false);
  }, [currentStep?.key]);

  // 자동 다음 전환 안내 문구는 3.5초 뒤 정리
  useEffect(() => {
    if (!advancedNotice) return;
    const timer = window.setTimeout(() => setAdvancedNotice(false), 3_500);
    return () => window.clearTimeout(timer);
  }, [advancedNotice]);

  // 연속 처리 자동 전환 감시: 현재 항목이 큐에서 빠지거나 사람 대기(hold/review/proposal)가 해소되면 다음 항목으로 자동 이동
  const prevStateRef = useRef<{
    readonly key: string | null;
    readonly index: number;
    readonly holdCount: number;
    readonly proposalCount: number;
    readonly awaitingReview: boolean;
    readonly filterKey: string;
  }>({
    key: null,
    index: 0,
    holdCount: 0,
    proposalCount: 0,
    awaitingReview: false,
    filterKey: effectiveFilterKey,
  });

  useEffect(() => {
    const prev = prevStateRef.current;
    const filterChanged = prev.filterKey !== effectiveFilterKey;

    // 1) 직전에 보던 항목이 큐에서 사라짐(기준 승인·검토 완료·질문 답변 등으로 대기 해소)
    if (prev.key !== null && !steps.some((step) => step.key === prev.key)) {
      if (!filterChanged) setResolvedCount((count) => count + 1);
      if (steps.length > 0) {
        const nextIdx = Math.min(prev.index, steps.length - 1);
        const nextStep = steps[nextIdx]!;
        setActiveKey(nextStep.key);
        setLastIndex(nextIdx);
        if (!filterChanged) setAdvancedNotice(true);
        prevStateRef.current = {
          key: nextStep.key,
          index: nextIdx,
          holdCount: 0,
          proposalCount: 0,
          awaitingReview: false,
          filterKey: effectiveFilterKey,
        };
      } else {
        setActiveKey(null);
        setLastIndex(0);
        setAdvancedNotice(false);
        prevStateRef.current = {
          key: null,
          index: 0,
          holdCount: 0,
          proposalCount: 0,
          awaitingReview: false,
          filterKey: effectiveFilterKey,
        };
      }
      return;
    }

    // 2) 같은 목표가 큐에 남아 있더라도(예: 기한 초과 동시 해당 또는 후속 승격 후 awaitingReview 잔존)
    //    사람 대기 상태(personHold / non-hold 기준 제안 / awaitingReview)가 0으로 해소되면 다음 항목으로 자동 이동
    if (currentStep?.kind === "objective" && prev.key === currentStep.key && liveObjective) {
      const holdCount = livePersonHolds(liveObjective).length;
      const proposalCount = liveObjective.criteriaProposals.length;
      const awaitingReview = liveObjective.awaitingReview && !liveObjective.done;
      const holdsCleared = prev.holdCount > 0 && holdCount === 0 && !awaitingReview;
      const proposalsCleared = prev.holdCount === 0 && prev.proposalCount > 0 && proposalCount === 0 && !awaitingReview;
      const reviewCleared = prev.awaitingReview && !awaitingReview;

      if (!filterChanged && (holdsCleared || proposalsCleared || reviewCleared)) {
        setResolvedCount((count) => count + 1);
        if (steps.length > 1) {
          // 넘김이 해소된 목표가 사령관 확인 그룹으로 옮겨져도 원래 자리의 다음 판단을 건너뛰지 않는다.
          const nextIdx = holdsCleared && currentIndex > prev.index ? prev.index : (currentIndex + 1) % steps.length;
          const nextStep = steps[nextIdx]!;
          setActiveKey(nextStep.key);
          setLastIndex(nextIdx);
          setAdvancedNotice(true);
          prevStateRef.current = {
            key: nextStep.key,
            index: nextIdx,
            holdCount: 0,
            proposalCount: 0,
            awaitingReview: false,
            filterKey: effectiveFilterKey,
          };
          return;
        }
      }

      prevStateRef.current = {
        key: currentStep.key,
        index: Math.max(0, currentIndex),
        holdCount,
        proposalCount,
        awaitingReview,
        filterKey: effectiveFilterKey,
      };
      if (activeKey !== currentStep.key) setActiveKey(currentStep.key);
      if (lastIndex !== currentIndex && currentIndex >= 0) setLastIndex(currentIndex);
      return;
    }

    // 3) 일반 동기화(최초 진입, 수동 이동, ask 단계)
    const holdCount = currentStep?.kind === "objective" && liveObjective ? livePersonHolds(liveObjective).length : 0;
    const proposalCount = currentStep?.kind === "objective" && liveObjective ? liveObjective.criteriaProposals.length : 0;
    const awaitingReview = currentStep?.kind === "objective" && liveObjective ? liveObjective.awaitingReview && !liveObjective.done : false;

    prevStateRef.current = {
      key: currentStep?.key ?? null,
      index: Math.max(0, currentIndex),
      holdCount,
      proposalCount,
      awaitingReview,
      filterKey: effectiveFilterKey,
    };
    if (currentStep && activeKey !== currentStep.key) setActiveKey(currentStep.key);
    if (currentIndex >= 0 && lastIndex !== currentIndex) setLastIndex(currentIndex);
  }, [activeKey, currentIndex, currentStep, effectiveFilterKey, lastIndex, liveObjective, steps]);

  const goStep = useCallback((delta: number) => {
    if (steps.length < 2 || currentIndex < 0) return;
    const nextIdx = (currentIndex + delta + steps.length) % steps.length;
    const nextStep = steps[nextIdx]!;
    setAdvancedNotice(false);
    setActiveKey(nextStep.key);
    setLastIndex(nextIdx);
  }, [currentIndex, steps]);

  const openCommodoreChat = useCallback((commodoreId: string, ask?: CommodoreAsk) => {
    if (onOpenCommodoreChat) {
      if (ask) {
        const keys = steps.map((step) => step.key);
        const askIndex = keys.indexOf(askStepKey(commodoreId, ask.id));
        const resumeSnapshot: DecisionPacketResume = {
          keys,
          index: askIndex >= 0 ? askIndex : Math.max(0, currentIndex),
          resolvedCount,
        };
        onOpenCommodoreChat(commodoreId, ask, resumeSnapshot);
      } else {
        onOpenCommodoreChat(commodoreId);
      }
      return;
    }
    openCommodoreConversation(commodoreId);
  }, [currentIndex, onOpenCommodoreChat, resolvedCount, steps]);

  const summaryMap = useMemo(
    () => new Map(objectiveSummaries.map((entry) => [entry.id, entry])),
    [objectiveSummaries],
  );
  const objectiveRecordState = useCallback(
    (id: string): string => shownActivity(summaryMap.get(id)?.activity ?? "closed"),
    [summaryMap],
  );
  const objectiveRecordOwnState = useCallback(
    (id: string): string => {
      const entry = summaryMap.get(id);
      return entry ? shownActivity(entry.ownActivity ?? entry.activity) : "closed";
    },
    [summaryMap],
  );
  const missionStates = useMemo(
    () => liveObjective?.missions?.length ? graphMissionStates(liveObjective, objectiveRecordOwnState) : new Map<string, string>(),
    [liveObjective, objectiveRecordOwnState],
  );

  // 모두 처리 완료 상태
  if (!currentStep) {
    return (
      <section
        className={`objectives-packet objectives-packet-done${closing ? " is-closing" : ""}`}
        data-motion-state={closing ? "closing" : "open"}
        aria-label={t("objectives.packet.aria")}
      >
        <div className="objectives-packet-done-icon" aria-hidden="true">
          <CheckGlyph />
        </div>
        <h4 className="objectives-packet-done-title">{t("objectives.packet.doneTitle")}</h4>
        <p className="objectives-packet-done-desc">{t("objectives.packet.doneDesc")}</p>
        {resolvedCount > 0 ? (
          <p className="objectives-packet-done-count">{t("objectives.packet.doneResolved", { n: resolvedCount })}</p>
        ) : null}
        <div className="objectives-packet-done-actions">
          <button type="button" className="objectives-packet-btn" onClick={onBackToList}>
            {t("objectives.packet.backToList")}
          </button>
          {onBackToBoard ? (
            <button type="button" className="objectives-packet-btn is-primary" onClick={onBackToBoard}>
              {t("objectives.packet.backToBoard")}
            </button>
          ) : null}
        </div>
      </section>
    );
  }

  // 큐 진행 바 (상단 공통)
  const renderQueueBar = (rightActions?: ReactNode) => (
    <div className="objectives-packet-bar">
      <div className="objectives-packet-bar-left">
        <div className="objectives-packet-nav" role="group" aria-label={t("objectives.packet.aria")}>
          <button
            type="button"
            className="objectives-packet-nav-btn"
            disabled={steps.length < 2}
            aria-label={t("objectives.packet.prev")}
            onClick={() => goStep(-1)}
          >
            ‹ {t("objectives.packet.prev")}
          </button>
          <span className="objectives-packet-progress" aria-live="polite">
            {t("objectives.packet.progress", { current: currentIndex + 1, total: steps.length })}
          </span>
          <button
            type="button"
            className="objectives-packet-nav-btn"
            disabled={steps.length < 2}
            aria-label={t("objectives.packet.next")}
            onClick={() => goStep(1)}
          >
            {t("objectives.packet.next")} ›
          </button>
        </div>
        {entries.length > 0 && askItems.length > 0 ? (
          <span className="objectives-packet-queue-meta">
            {t("objectives.packet.queueSummary", { objectives: entries.length, asks: askItems.length })}
          </span>
        ) : null}
      </div>
      {rightActions ? <div className="objectives-packet-bar-right">{rightActions}</div> : null}
    </div>
  );

  // 사령관 확인 질문(openAsks) 단계 — 답변 폼 복제 없이 요약 1줄 + 사령관 대화 딥링크만 표시
  if (currentStep.kind === "ask") {
    const { commodoreId, commodoreName, ask } = currentStep.item;
    const summary = askOneLineSummary(ask);
    const reasonText = ask.reason.trim();
    const showReason = Boolean(reasonText && reasonText !== summary);
    const linkedObjective = ask.objectiveId ? findAnyObjective(ask.objectiveId, currentServer) : null;
    return (
      <ServerScope server={currentServer ?? null}><section
        className={`objectives-packet${closing ? " is-closing" : ""}`}
        data-motion-state={closing ? "closing" : "open"}
        data-decision-packet-step={currentStep.key}
        aria-label={t("objectives.packet.aria")}
      >
        {renderQueueBar(
          <button
            type="button"
            className="objectives-packet-link-btn"
            onClick={() => openCommodoreChat(commodoreId)}
          >
            <span>{t("objectives.packet.openCommodore")}</span>
            <ObjectiveOpensGlyph />
          </button>,
        )}

        {advancedNotice ? (
          <div className="objectives-packet-notice" role="status" aria-live="polite">
            <span className="objectives-packet-notice-dot" aria-hidden="true" />
            <span>{t("objectives.packet.advancedNotice")}</span>
          </div>
        ) : null}

        <div key={currentStep.key} className="objectives-packet-ask-card">
          <div className="objectives-packet-meta-row">
            <span className="objectives-packet-badge is-warn">{t("objectives.packet.kind.ask")}</span>
            <span className="objectives-packet-comm">
              {renderCommodoreMark?.(commodoreId)}
              <span>{commodoreName}</span>
            </span>
            {ask.questions.length > 1 ? (
              <span className="objectives-packet-badge">{t("objectives.packet.askCount", { n: ask.questions.length })}</span>
            ) : null}
            <span className="objectives-packet-age">{formatRelativeAge(ask.at, language)}</span>
          </div>

          <h4 className="objectives-packet-ask-heading">{t("objectives.packet.askHeading")}</h4>

          <p className="objectives-packet-ask-summary">
            <LinkText text={summary} />
          </p>

          {showReason ? (
            <p className="objectives-packet-ask-reason">
              <LinkText text={reasonText} />
            </p>
          ) : null}

          <div className="objectives-packet-ask-foot">
            {linkedObjective ? (
              <button
                type="button"
                className="objectives-packet-link-btn"
                onClick={() => onOpenCardSheet(linkedObjective.id)}
              >
                <span><SwarmGlyph mode={linkedObjective.executionMode} />{linkedObjective.title}</span>
              </button>
            ) : <span />}
            <button
              type="button"
              className="objectives-packet-btn is-primary"
              onClick={() => openCommodoreChat(commodoreId, ask)}
            >
              {t("objectives.packet.askReplyLink")}
            </button>
          </div>
        </div>
      </section></ServerScope>
    );
  }

  // 목표 결정 패킷 단계 (4종 맥락 통합)
  const { entry } = currentStep;
  const objective = liveObjective;
  const activeHolds = objective ? livePersonHolds(objective) : [];
  const criteriaHold = objective && !objective.removed ? livePersonHold(objective, "criteria") : null;
  const reviewHold = objective && !objective.removed ? livePersonHold(objective, "review") : null;
  const followupHold = objective && !objective.removed ? livePersonHold(objective, "followup") : null;

  const missions = objective?.missions ?? [];
  const criteria = objective?.criteria ?? [];
  const criteriaProposals = objective?.criteriaProposals ?? [];
  const results = objective?.results ?? [];
  const consultations = objective?.consultations ?? [];
  const decisions = objective?.decisions ?? [];
  const members = objective?.members ?? [];
  const noteText = objective?.note?.trim() ?? "";

  const doneMissionsCount = missions.filter((mission) => mission.done).length;
  const voyage = objective?.executionMode === "voyage";
  const sealedCount = criteria.filter(criterionSealed).length;
  const metCriteriaCount = criteria.filter((criterion) => Boolean(criterion.met)).length;

  const missionIndexById = new Map(missions.map((mission, idx) => [mission.id, idx + 1]));
  const missionById = new Map(missions.map((mission) => [mission.id, mission]));
  const memberById = new Map(members.map((member) => [member.id, member]));

  // 미완료 임무를 먼저, 그다음 완료 임무 순으로 요약 표시(모두 보기 토글로 정보 손실 0)
  const orderedMissions: readonly ObjectiveMission[] = [
    ...missions.filter((mission) => !mission.done),
    ...missions.filter((mission) => mission.done),
  ];
  const visibleMissions = showAllMissions ? orderedMissions : orderedMissions.slice(0, MAX_COMPACT_MISSIONS);

  const openConsults = consultations.filter((consult) => !consult.reply);
  const orderedConsults = [
    ...openConsults,
    ...[...consultations.filter((consult) => Boolean(consult.reply))].reverse(),
  ];
  const visibleConsults = showAllConsults ? orderedConsults : orderedConsults.slice(0, MAX_COMPACT_CONSULTS);

  const decisionsForView = objective
    ? (showAllDecisions || decisions.length <= MAX_COMPACT_DECISIONS
        ? objective
        : { ...objective, decisions: decisions.slice(-MAX_COMPACT_DECISIONS) })
    : null;

  const linkedAsks = askItems.filter((item) => item.ask.objectiveId === entry.id);

  const memberMarkOf = (memberId: string) => {
    if (!objective) return null;
    const member = memberById.get(memberId);
    if (!member) return null;
    const activity = member.sessionName !== null ? objectiveRecordState(member.id) : "closed";
    return {
      mark: <ObjectiveAvatar objectiveId={member.id} role="member" state={memberMongleState(objective, member.id, activity)} size={16} />,
      role: member.role,
    };
  };

  const fallbackReason = entry.reviewNote
    ?? (objective?.awaitingReview
      ? t(reviewSubKey(objective.executionMode, criteria.length > 0 ? "objectives.review.subCriteria" : "objectives.review.sub"))
      : entry.due?.overdue
        ? t("objectives.packet.dueOverdue", { date: formatShortDue(entry.due.date) })
        : t("objectives.packet.kind.attention"));

  const fallbackBadgeKey: ObjectiveMessageKey = objective?.awaitingReview || entry.column === "review"
    ? "objectives.packet.kind.review"
    : entry.due?.overdue
      ? "objectives.packet.kind.overdue"
      : "objectives.packet.kind.attention";

  const hasDirectCriteriaAction = Boolean(objective && !criteriaHold && !objective.done && criteriaProposals.length > 0);
  const hasDirectReviewAction = Boolean(objective && !reviewHold && !followupHold && !objective.done && objective.awaitingReview);
  const compactReview = objective && reviewInfo(objective).compact;
  const hasInlineAction = Boolean(criteriaHold || reviewHold || followupHold || hasDirectCriteriaAction || hasDirectReviewAction);

  return (
    <ServerScope server={currentServer ?? null}><section
      className={`objectives-packet${closing ? " is-closing" : ""}`}
      data-motion-state={closing ? "closing" : "open"}
      data-decision-packet-step={currentStep.key}
      aria-label={t("objectives.packet.aria")}
    >
      {renderQueueBar(
        <>
          <button
            type="button"
            className="objectives-packet-link-btn"
            onClick={() => onOpenCardSheet(entry.id)}
          >
            <span>{t("objectives.packet.openSheet")}</span>
          </button>
          <button
            type="button"
            className="objectives-packet-link-btn"
            onClick={() => onOpenObjectiveChat(entry.commodoreId, entry.id)}
          >
            <span>{t("objectives.packet.openChat")}</span>
            <ObjectiveOpensGlyph />
          </button>
        </>,
      )}

      {advancedNotice ? (
        <div className="objectives-packet-notice" role="status" aria-live="polite">
          <span className="objectives-packet-notice-dot" aria-hidden="true" />
          <span>{t("objectives.packet.advancedNotice")}</span>
        </div>
      ) : null}

      <article key={currentStep.key} className="objectives-packet-card" data-decision-packet-objective={entry.id}>
        {/* 목표 머리말 */}
        <header className="objectives-packet-head">
          <div className="objectives-packet-meta-row">
            <span className="objectives-packet-comm">
              {renderCommodoreMark?.(entry.commodoreId)}
              <span>{entry.commodoreName}</span>
            </span>
            {entry.due ? (
              <span className={`objectives-packet-badge${entry.due.overdue ? " is-overdue" : ""}`}>
                {entry.due.overdue
                  ? t("objectives.packet.dueOverdue", { date: formatShortDue(entry.due.date) })
                  : formatShortDue(entry.due.date)}
              </span>
            ) : null}
            <span className="objectives-packet-age">{formatRelativeAge(entry.updatedAt, language)}</span>
            {openConsults.length > 0 ? (
              <button
                type="button"
                className="objectives-packet-link-btn"
                onClick={() => onOpenObjectiveChat(entry.commodoreId, entry.id)}
              >
                <span>{t("objectives.packet.openConsults", { n: openConsults.length })}</span>
                <ObjectiveOpensGlyph />
              </button>
            ) : null}
          </div>
          <h4 className="objectives-packet-title"><SwarmGlyph mode={objective?.executionMode} referenceId={entry.id} />{objective?.title || entry.title}</h4>
          {noteText ? <p className="objectives-packet-brief">{noteText}</p> : null}
        </header>

        {/* ① 사령관 넘김 · 대기 사유 */}
        <section
          className={`objectives-packet-sec objectives-packet-reason-sec${activeHolds.length > 0 ? (reviewHold ? " is-review" : "") : fallbackBadgeKey === "objectives.packet.kind.review" ? " is-review" : ""}`}
          data-packet-section="reason"
        >
          {compactReview ? (
            <>
              <h5 className="objectives-packet-sec-title">{t("objectives.packet.kind.review")}</h5>
              <ReviewSummary objective={objective} t={t} />
              {activeHolds.map((hold) => hold.reason && !objective.swarmReport?.summary.includes(hold.reason) ? (
                <p key={hold.target} className="objectives-packet-hold-text"><LinkText text={hold.reason} /></p>
              ) : null)}
            </>
          ) : <>
          <div className="objectives-packet-sec-head">
            <h5 className="objectives-packet-sec-title">{t("objectives.packet.sec.reason")}</h5>
            <div className="objectives-packet-badges">
              {activeHolds.length > 0 ? (
                activeHolds.map((hold) => (
                  <span key={hold.target} className={`objectives-packet-badge ${hold.target === "review" ? "is-review" : "is-warn"}`}>
                    {t(holdKindKey(hold.target))}
                  </span>
                ))
              ) : (
                <span className={`objectives-packet-badge${fallbackBadgeKey === "objectives.packet.kind.review" ? " is-review" : entry.due?.overdue && entry.column !== "review" ? " is-overdue" : " is-warn"}`}>
                  {t(fallbackBadgeKey)}
                </span>
              )}
            </div>
          </div>

          {activeHolds.length > 0 ? (
            <div className="objectives-packet-hold-list">
              {activeHolds.map((hold) => (
                <div key={hold.target} className="objectives-packet-hold-row">
                  <div className="objectives-packet-hold-row-meta">
                    <span className={`objectives-packet-hold-target${hold.target === "review" ? " is-review" : ""}`}>{t(holdKindKey(hold.target))}</span>
                    <span className="objectives-packet-age">{formatRelativeAge(hold.at, language)}</span>
                  </div>
                  {hold.reason ? (
                    <p className="objectives-packet-hold-text"><LinkText text={hold.reason} /></p>
                  ) : null}
                </div>
              ))}
            </div>
          ) : (
            <p className="objectives-packet-hold-text"><LinkText text={fallbackReason} /></p>
          )}

          </>}

          {/* 이 목표에 연결된 열린 사령관 질문이 있으면 답변 폼 없이 1줄 요약 + 딥링크만 표시 */}
          {linkedAsks.map((linked) => (
            <div key={askStepKey(linked.commodoreId, linked.ask.id)} className="objectives-packet-linked-ask">
              <span className="objectives-packet-badge is-warn">{t("objectives.packet.askLinkedLabel")}</span>
              <span className="objectives-packet-linked-ask-text">
                <LinkText text={askOneLineSummary(linked.ask)} />
              </span>
              <button
                type="button"
                className="objectives-packet-link-btn"
                onClick={() => openCommodoreChat(linked.commodoreId, linked.ask)}
              >
                {t("objectives.packet.askReplyLink")}
              </button>
            </div>
          ))}
        </section>

        {!compactReview && <>
        {/* ② 관련 임무 · 기준 · 봉인 증거 요약 */}
        <section className="objectives-packet-sec" data-packet-section="context">
          <div className="objectives-packet-sec-head">
            <h5 className="objectives-packet-sec-title">{t("objectives.packet.sec.context")}</h5>
            <div className="objectives-packet-sec-tools">
              {missions.length > 0 ? (
                <span className="objectives-packet-sec-meta">
                  {t("objectives.packet.missionsSummary", { done: doneMissionsCount, total: missions.length })}
                </span>
              ) : null}
              {criteria.length > 0 ? (
                <span className="objectives-packet-sec-meta">
                  {voyage ? t("objectives.voyage.count", { done: sealedCount, total: criteria.length }) : t("objectives.packet.criteriaSummary", { met: metCriteriaCount, total: criteria.length })}
                </span>
              ) : null}
              {results.length > 0 && objective ? (
                <button
                  type="button"
                  className="objectives-packet-link-btn"
                  onClick={(event) => openResultViewer(objective.id, results[0]!.id, event.currentTarget, { server: currentServer })}
                >
                  <span>{t("objectives.packet.openEvidence")}</span>
                  <ExternalGlyph />
                </button>
              ) : null}
            </div>
          </div>

          <div className="objectives-packet-context-grid">
            {/* 임무 요약 — 항해에는 임무가 없다. */}
            {voyage ? null : <div className="objectives-packet-subblock">
              <div className="objectives-packet-subhead">
                <span>{t("objectives.missions.title")}</span>
                {missions.length > 0 ? <span className="objectives-packet-sec-meta">{doneMissionsCount}/{missions.length}</span> : null}
              </div>
              {visibleMissions.length > 0 ? (
                <>
                  <ul className="objectives-packet-mission-list">
                    {visibleMissions.map((mission) => {
                      const state = missionStates.get(mission.id) ?? (mission.done ? "done" : "ready");
                      const latestLine = mission.records?.at(-1)?.lines[0] ?? null;
                      return (
                        <li key={mission.id} className={`objectives-packet-mission${mission.done ? " is-done" : ""}`}>
                          <span className={`objectives-packet-check${mission.done ? " is-done" : ""}`} aria-hidden="true">
                            {mission.done ? <CheckGlyph /> : <span>{missionIndexById.get(mission.id) ?? "·"}</span>}
                          </span>
                          <div className="objectives-packet-mission-main">
                            <div className="objectives-packet-mission-top">
                              <span className="objectives-packet-mission-title">{missionTitle(mission)}</span>
                              <span className={`objectives-packet-badge is-mission-${state}`}>
                                {t(`objectives.graph.state.${state}` as ObjectiveMessageKey)}
                              </span>
                            </div>
                            {latestLine ? (
                              <p className="objectives-packet-mission-rec"><LinkText text={latestLine} /></p>
                            ) : null}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                  {orderedMissions.length > MAX_COMPACT_MISSIONS ? (
                    <button
                      type="button"
                      className="objectives-packet-link-btn is-start"
                      onClick={() => setShowAllMissions((v) => !v)}
                    >
                      {showAllMissions
                        ? t("objectives.packet.missionsLess")
                        : t("objectives.packet.missionsMore", { n: orderedMissions.length })}
                    </button>
                  ) : null}
                </>
              ) : (
                <p className="objectives-packet-empty">{t("objectives.packet.missionsEmpty")}</p>
              )}
            </div>}

            {/* 달성 기준 요약 */}
            <div className="objectives-packet-subblock">
              <div className="objectives-packet-subhead">
                <span>{t("objectives.criteria.title")}</span>
                {criteriaProposals.length > 0 ? (
                  <span className="objectives-packet-badge is-warn">
                    {t("objectives.criteria.pending", { count: criteriaProposals.length })}
                  </span>
                ) : criteria.length > 0 ? (
                  <span className="objectives-packet-sec-meta">{voyage ? sealedCount : metCriteriaCount}/{criteria.length}</span>
                ) : null}
              </div>
              {criteria.length > 0 ? (
                <ul className="objectives-packet-criteria-list">
                  {criteria.map((criterion, index) => {
                    const met = Boolean(criterion.met);
                    return (
                      <li key={criterion.id} className={`objectives-packet-criterion${met ? " is-met" : ""}`}>
                        <span className="objectives-packet-criterion-num" aria-hidden="true">{index + 1}</span>
                        <div className="objectives-packet-criterion-body">
                          <p className="objectives-packet-criterion-text"><LinkText text={criterion.text} /></p>
                          {voyage && objective ? <>
                            <VoyageReturnedReason criterion={criterion} t={t} />
                            <VoyageCriterionDetail objectiveId={objective.id} criterion={criterion} t={t} />
                          </> : criterion.met ? (
                            <p className="objectives-packet-criterion-ev">
                              <LinkText text={t("objectives.criteria.evidence", { evidence: criterion.met })} />
                            </p>
                          ) : null}
                        </div>
                        <span className={`objectives-packet-badge${met ? " is-positive" : ""}`}>
                          {voyage ? voyageStateLabel(criterion, t) : t(met ? "objectives.criteria.met" : "objectives.criteria.unchecked")}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="objectives-packet-empty">{t("objectives.packet.criteriaEmpty")}</p>
              )}
            </div>
          </div>

          {/* 봉인 증거 · 결과물 */}
          <div className="objectives-packet-subblock">
            <div className="objectives-packet-subhead">
              <span>{t("objectives.packet.evidenceSummary", { n: results.length })}</span>
            </div>
            {results.length > 0 && objective ? (
              <div className="objectives-packet-evidence-list">
                {results.map((result) => {
                  const missionNum = result.sourceMissionId ? missionIndexById.get(result.sourceMissionId) ?? 0 : 0;
                  const mission = result.sourceMissionId ? missionById.get(result.sourceMissionId) : undefined;
                  const missionTag = missionNum > 0 && mission ? ` · #${missionNum} ${missionTitle(mission)}` : "";

                  if (result.kind === "pr") {
                    return (
                      <PrRow
                        key={result.id}
                        result={result}
                        t={t}
                        language={language}
                        now={now}
                        missionTag={missionTag}
                      />
                    );
                  }

                  if (result.kind === "artifact") {
                    const safeUrl = safeExternalResultUrl(result.url);
                    const title = resultDisplayName(result, t("objectives.results.artifact.untitled"));
                    return (
                      <div key={result.id} className="objectives-packet-evidence-row">
                        <div className="objectives-packet-evidence-info">
                          <span className="objectives-packet-evidence-name">{title}</span>
                          <span className="objectives-packet-evidence-sub">
                            {result.note ? `${result.note}${missionTag}` : missionTag.replace(/^ · /, "") || "artifact"}
                          </span>
                        </div>
                        {safeUrl ? (
                          <a className="objectives-packet-link-btn" href={safeUrl} target="_blank" rel="noopener noreferrer">
                            <span>{t("objectives.results.artifact.newTab")}</span>
                            <ExternalGlyph />
                          </a>
                        ) : null}
                      </div>
                    );
                  }

                  const title = resultDisplayName(result, t("objectives.results.artifact.untitled"));
                  return (
                    <button
                      key={result.id}
                      type="button"
                      className="objectives-packet-evidence-btn"
                      onClick={(event) => openResultViewer(objective.id, result.id, event.currentTarget, { server: currentServer })}
                    >
                      <span className="objectives-packet-evidence-info">
                        <span className="objectives-packet-evidence-name">{title}</span>
                        <span className="objectives-packet-evidence-sub">
                          {bytesLabel(result.bytes)}{missionTag}{result.note ? ` · ${result.note}` : ""}
                        </span>
                      </span>
                      <ExternalGlyph />
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="objectives-packet-empty">{t("objectives.packet.evidenceEmpty")}</p>
            )}
          </div>
          {objective && !results.length && <ReviewFiles objective={objective} t={t} />}
        </section>

        {/* ③ 자문 · 결정 맥락 */}
        <section className="objectives-packet-sec" data-packet-section="decisions">
          <div className="objectives-packet-sec-head">
            <h5 className="objectives-packet-sec-title">{t("objectives.packet.sec.decisions")}</h5>
            <div className="objectives-packet-sec-tools">
              {openConsults.length > 0 ? (
                <span className="objectives-packet-badge is-warn">
                  {t("objectives.consultations.unanswered")} {openConsults.length}
                </span>
              ) : null}
              {decisions.length > 0 ? (
                <span className="objectives-packet-sec-meta">
                  {t("objectives.decisions.title")} {decisions.length}
                </span>
              ) : null}
            </div>
          </div>

          {visibleConsults.length > 0 ? (
            <div className="objectives-packet-subblock">
              <div className="objectives-packet-subhead">
                <span>{t("objectives.consultations.title")}</span>
                <span className="objectives-packet-sec-meta">{consultations.length}</span>
              </div>
              <ul className="objectives-packet-consult-list">
                {visibleConsults.map((consult) => {
                  const missionNum = consult.missionId ? missionIndexById.get(consult.missionId) ?? 0 : 0;
                  const unanswered = !consult.reply;
                  return (
                    <li key={consult.id} className={`objectives-packet-consult${unanswered ? " is-open" : ""}`}>
                      <div className="objectives-packet-consult-meta">
                        <span className={`objectives-packet-badge${unanswered ? " is-warn" : ""}`}>
                          {unanswered
                            ? t("objectives.consultations.unanswered")
                            : consult.reply?.kind === "no-additional-advice"
                              ? t("objectives.consultations.none")
                              : t("objectives.consultations.title")}
                        </span>
                        {missionNum > 0 ? (
                          <span className="objectives-packet-sec-meta">{t("objectives.decisions.mission", { n: missionNum })}</span>
                        ) : null}
                        <span className="objectives-packet-sec-meta">{formatStamp(consult.at, language)}</span>
                      </div>
                      <p className="objectives-packet-consult-q"><LinkText text={consult.question} /></p>
                      {consult.reply?.kind === "advice" ? (
                        <p className="objectives-packet-consult-a"><LinkText text={consult.reply.text} /></p>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
              {orderedConsults.length > MAX_COMPACT_CONSULTS ? (
                <button
                  type="button"
                  className="objectives-packet-link-btn is-start"
                  onClick={() => setShowAllConsults((v) => !v)}
                >
                  {showAllConsults
                    ? t("objectives.packet.missionsLess")
                    : t("objectives.packet.consultMore", { n: orderedConsults.length })}
                </button>
              ) : null}
            </div>
          ) : null}

          {decisionsForView && decisions.length > 0 ? (
            <div className="objectives-packet-subblock">
              <div className="objectives-packet-subhead">
                <span>{t("objectives.decisions.title")}</span>
                <span className="objectives-packet-sec-meta">{decisions.length}</span>
              </div>
              <DecisionList
                objective={decisionsForView}
                t={t}
                language={language}
                flash={null}
                memberMark={memberMarkOf}
                onOpenResults={(missionId, opener) => {
                  const first = results.find((result) => result.sourceMissionId === missionId) ?? results[0];
                  if (first && objective) openResultViewer(objective.id, first.id, opener, { server: currentServer });
                }}
              />
              {decisions.length > MAX_COMPACT_DECISIONS ? (
                <button
                  type="button"
                  className="objectives-packet-link-btn is-start"
                  onClick={() => setShowAllDecisions((v) => !v)}
                >
                  {showAllDecisions
                    ? t("objectives.packet.missionsLess")
                    : t("objectives.packet.decisionsMore", { n: decisions.length })}
                </button>
              ) : null}
            </div>
          ) : null}

          {consultations.length === 0 && decisions.length === 0 ? (
            <p className="objectives-packet-empty">{t("objectives.packet.decisionsEmpty")}</p>
          ) : null}
        </section>

        </>}

        {/* ④ 바로 실행 버튼 (기존 서버 POST 액션만 사용 · 가짜 버튼 0개) */}
        <section className="objectives-packet-sec objectives-packet-action-sec" data-packet-section="action">
          <div className="objectives-packet-sec-head">
            <h5 className="objectives-packet-sec-title">{t("objectives.packet.sec.action")}</h5>
          </div>

          {criteriaHold && objective ? (
            <div className="objectives-packet-action-block">
              {activeHolds.length > 1 ? (
                <div className="objectives-packet-subhead">
                  <span className="objectives-packet-badge is-warn">{t("objectives.packet.kind.criteria")}</span>
                </div>
              ) : null}
              <HandedInboxDetail objectiveId={objective.id} kind="criteria" language={language} />
            </div>
          ) : null}

          {reviewHold && objective ? (
            <div className="objectives-packet-action-block">
              {activeHolds.length > 1 ? (
                <div className="objectives-packet-subhead">
                  <span className="objectives-packet-badge is-review">{t("objectives.packet.kind.review")}</span>
                </div>
              ) : null}
              <HandedInboxDetail objectiveId={objective.id} kind="review" language={language} summaryShown />
            </div>
          ) : null}

          {followupHold && objective ? (
            <div className="objectives-packet-action-block">
              {activeHolds.length > 1 ? (
                <div className="objectives-packet-subhead">
                  <span className="objectives-packet-badge is-warn">{t("objectives.packet.kind.followup")}</span>
                </div>
              ) : null}
              <HandedFollowupCard
                objectiveId={objective.id}
                language={language}
                inline
                hideReason
              />
            </div>
          ) : null}

          {hasDirectCriteriaAction && objective ? (
            <div className="objectives-packet-action-block">
              <DirectCriteriaAction objective={objective} language={language} />
            </div>
          ) : null}

          {hasDirectReviewAction && objective ? (
            <div className="objectives-packet-action-block">
              <DirectReviewAction objective={objective} language={language} summaryShown />
            </div>
          ) : null}

          {!hasInlineAction ? (
            <div className="objectives-packet-fallback-actions">
              <p className="objectives-packet-action-hint">{t("objectives.packet.nonHoldHint")}</p>
              <div className="objectives-packet-fallback-btns">
                <button type="button" className="objectives-packet-btn is-primary" onClick={() => onOpenCardSheet(entry.id)}>
                  {t("objectives.packet.openSheet")}
                </button>
                <button type="button" className="objectives-packet-btn" onClick={() => onOpenObjectiveChat(entry.commodoreId, entry.id)}>
                  {t("objectives.packet.openChat")}
                </button>
                <button type="button" className="objectives-packet-btn" onClick={() => openCommodoreChat(entry.commodoreId)}>
                  {t("objectives.packet.openCommodore")}
                </button>
                {steps.length > 1 ? (
                  <button type="button" className="objectives-packet-btn" onClick={() => goStep(1)}>
                    {t("objectives.packet.skipNext")}
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
        </section>
      </article>
    </section></ServerScope>
  );
}
