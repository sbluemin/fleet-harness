import { SwarmGlyph } from "./swarm-glyph.js";
import { PopupPortal, usePopupDismiss, usePopupLayerId } from "@fleet-console/ui/popup-layer";
import { MenuCheckGlyph } from "@fleet-console/ui/react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";

import type { ConsoleLocale, Translate } from "@fleet-console/i18n";
import type { ConsoleObjectiveSummary } from "../../execution/shared/client-contract.js";
import type { MobileBarMenuItem, PaneContext } from "../../workbench/shared/pane.js";
import type { RailEntryAttentionItem, RailEntryFinishedItem } from "../../workbench/shared/rail.js";
import { SettingsCard, SettingsRow } from "../../settings/client/preferences-context.js";
import { useMobileSettingsHost } from "../../settings/client/mobile-host.js";
import { useMobileOverlayBack } from "../../settings/client/mobile-overlay-back.js";
import { focusAdmiralAsk } from "../../admiral/client/admiral-state.js";

import type { MongleState } from "@fleet-console/protocol/features/commodore/shared/avatars";
import { heldItemStands, livePersonHold } from "@fleet-console/protocol/features/objectives/shared/board-state";
import { MAX_CONTEXT, MAX_RETURN_ANNOTATION, unseenRecords, type Decision, type Objective, type ObjectiveMember, type PersonHoldTarget } from "@fleet-console/protocol/features/objectives/shared/types";
import type { SharedFolderEntry } from "@fleet-console/protocol/features/objectives/shared/shared-folder";
import { bandChoices, bandFailure } from "./board-actions.js";
import { commodoreAliasOf, livePersonHolds, openAsks, openCommodoreMobile } from "./board-commodore.js";
import { getT, type ObjectiveMessageKey } from "./i18n/index.js";
import { CommanderLaunchControl, hasLaunchReason, launchedWords, MemberLaunchControl, memberStatus, launchReason, useLaunchRows, type MemberLaunchChoice } from "./launch-control.js";
import { openResultViewer, openSharedFolderViewer } from "./evidence-viewer.js";
import { resultFileUrl, sharedFileUrl } from "./file-urls.js";
import { groupSharedFolderEntries, sharedFolderPreviewable } from "./result-content.js";
import { useSharedFolder } from "./shared-folder-count.js";
import { consumeMobileReturnDestination, setMobileDestination, setMobileReturnDestination } from "../../../core/client/src/chrome/mobile/mobile-store.js";
import { MobileIcon } from "../../../core/client/src/chrome/mobile/mobile-icons.js";
import { closeMobileObjective, readMobileObjectiveId } from "../../../core/client/src/chrome/mobile/mobile-objective-url.js";
import { MobileSegmentedTabs } from "../../../core/client/src/chrome/mobile/mobile-segmented-tabs.js";
import { showMobileToast } from "../../../core/client/src/chrome/mobile/mobile-toast.js";
import { openCommodoreMobile as openCommodoreTab } from "../../commodore/client/commodore-state.js";
import { selectMobileCommodore, serverOfCommodore } from "../../commodore/client/commodore-list.js";
import { theaterLabelOf } from "../../commodore/client/theater-owner.js";
import { restoreObjectiveCluster } from "../../execution/client/objective-records.js";
import { conversationStateWord } from "../../../core/client/src/chrome/mobile/mobile-conversation-row.js";
import { formatAbsoluteDateTime, useT as useCoreT } from "../../../core/client/src/i18n/index.js";
import { fetchObjectiveRecords } from "../../../core/client/src/integration/api.js";
import { refreshObjectiveArchive } from "../../../core/client/src/integration/objective-archive.js";
import { getServerConsoleState, hydrateServerObjectiveRecords } from "../../../core/client/src/integration/store.js";
import { isMobileReducedMotion, MOBILE_MOTION_MS } from "../../../core/client/src/chrome/mobile/mobile-motion.js";
import { findServer } from "../../../core/client/src/runtime/fleet.js";
import { MachineScope, useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { commanderMongleState, memberMongleState, ObjectiveAvatar } from "./objective-avatar.js";
import { BriefMarkdown } from "@fleet-console/markdown/brief";
import "@fleet-console/markdown/styles.css";
import { LinkText, useObjectiveBriefOpenLink } from "./link-text.js";
import { NoteAttachments } from "./attachments.js";
import { clearSelection, discardedFollowups, followupHoldRoute, isFollowupSelectable, newBatchId, openFollowups, pruneSelection, readBatches, readHistory, readSelectionRevs, steeredEdits, toggleFollowupSelection, useFollowupSelection } from "./followups.js";
import { FollowupBatchResults, FollowupCandidateList, FollowupDiscardedTrace } from "./followups-view.js";
import { detailTabOf, type DetailTab } from "./objectives-panel.js";
import { myTurnItems } from "./my-turn.js";
import { readTurnSource, subscribeTurnSource } from "./turn-source.js";
import { reviewInfo } from "./swarm-review.js";
import { loadObjective, findAnyObjective, serverOfObjective, finishedObjectives, focusObjective, followMobileFinishedObjectives, objectiveRecordSummaries, openObjectiveOnPhone, personHoldEnded, post, readAllTheaters, readBoard, returnPersonHold, subscribeFinishedObjectivesStore, subscribeObjective, subscribeObjectiveOrFinished, takeReveal, upsertObjectiveLocally, useOwnerView, useObjectiveSummaries, useReveal } from "./objectives-state.js";
import "./mobile.css";

/**
 * 폰의 목표 — 상세(브리핑·달성 기준·결정 기록·지휘관·구성원·임무) 하나를 두 자리에 세운다. 증거는 증거 뷰어가 연다. 폰에는 목표 목록(보드)이 없다.
 * 대화 정보 화면의 「목표」 탭(호스트가 `mobile.conversationPane` 으로 대화 주인 Objective 을 싣는다, 막대 없음 — 동작은 본문 맨 위 줄)과,
 * 지휘관 Objective 이 없는 목표가 착지하는 목표 화면(칩 없는 목적지, 호스트가 `mobileBar` 를 싣는다 — 제목·⋮ 항목만 선언한다)이다.
 * 데스크톱 목표 팝업·대화와 같은 스토어·같은 API를 쓴다 — 메시지·완료·인계·중단·개시 모두 보드와 같은 경로이고, ⋮ 와 개시 카드의
 * 노출 판정도 구성원 채팅 입력창의 보드 동작과 같은 판정(`bandChoices`)을 쓴다. 지휘관·구성원의 모델·강도는 데스크톱 명단과 같은 어댑터(`LaunchControl`)이고,
 * 호스트의 모바일 설정 문법 안에서 공유 선택기가 좌표 시트로 선다.
 */

type T = Translate<ObjectiveMessageKey>;

export const OBJECTIVE_MOBILE_DETAIL_PANE = "objectives-mobile-detail";

const TOAST_MS = 6_000;
const SHEET_CLOSE_MS = 220;
const SHEET_DISMISS_PX = 100;
const SHEET_DRAG_SLOP_PX = 6;
const SHEET_FLICK_VELOCITY = 0.45;
const WORKING = new Set(["running"]);
/** 시안 아이콘 문법 — 24 viewBox, 선 1.7, 둥근 끝. */
const Icon = ({ children, size = 20 }: { readonly children: ReactNode; readonly size?: number }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);
const Chevron = ({ open, size }: { readonly open: boolean; readonly size?: number }) => <Icon size={size ?? 22}><path d={open ? "M6 9l6 6 6-6" : "M9 6l6 6-6 6"} /></Icon>;
const MessageIcon = () => <Icon><path d="M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-8l-5 4v-4H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z" /><path d="M12 7.5v6M9 10.5h6" /></Icon>;
const CheckIcon = ({ size }: { readonly size?: number }) => <MenuCheckGlyph size={size ?? 20} strokeWidth={1.7 / 1.5} />;
const ExtendIcon = () => <Icon><path d="M12 5v14M5 12h14" /><path d="M4 4h4M4 4v4M20 20h-4M20 20v-4" /></Icon>;
const SendIcon = () => <Icon><path d="M12 19V5M6 11l6-6 6 6" /></Icon>;
const ReturnIcon = () => <Icon><path d="M9 14 4 9l5-5" /><path d="M20 20v-7a4 4 0 0 0-4-4H4" /></Icon>;
const FollowupIcon = () => <Icon><path d="M4 12a8 8 0 1 0 2.3-5.6L4 9" /><path d="M4 4.5V9h4.5" /></Icon>;
const StopIcon = () => <Icon><rect x="7.5" y="7.5" width="9" height="9" rx="1.5" fill="currentColor" stroke="none" /></Icon>;
const CloseIcon = () => <Icon><path d="M6 6l12 12M18 6L6 18" /></Icon>;
const LockIcon = () => <Icon size={14}><rect x="5.5" y="10.5" width="13" height="9.5" rx="2" /><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" /></Icon>;

/** 턴 뒤에 남은 백그라운드 작업(background)은 화면에서 진행 중(running)이다 — 색인을 세울 때 한 번 접는다. */
const shownActivity = <A extends string | undefined>(activity: A) => (activity === "background" ? "running" : activity) as A;
const shownObjective = (objectiveRecord: ConsoleObjectiveSummary): ConsoleObjectiveSummary => objectiveRecord.activity !== "background" && objectiveRecord.ownActivity !== "background" ? objectiveRecord : {
  ...objectiveRecord,
  activity: shownActivity(objectiveRecord.activity),
  ...(objectiveRecord.ownActivity === undefined ? {} : { ownActivity: shownActivity(objectiveRecord.ownActivity) }),
};
const objectiveRecordIndex = (objectiveRecords: readonly ConsoleObjectiveSummary[]) => new Map(objectiveRecords.map((objectiveRecord) => [objectiveRecord.id, shownObjective(objectiveRecord)]));
type ObjectiveIndex = ReturnType<typeof objectiveRecordIndex>;
const activityOf = (objectiveRecords: ObjectiveIndex, id: string): string => objectiveRecords.get(id)?.activity ?? "closed";
/** 지휘관 자신의 활동 — 코어가 구성원 활동을 끌어올리기 전 값. 보드와 같은 셈이다. */
const ownActivityOf = (objectiveRecords: ObjectiveIndex, id: string): string => { const objectiveRecord = objectiveRecords.get(id); return objectiveRecord ? objectiveRecord.ownActivity ?? objectiveRecord.activity : "closed"; };

/**
 * 지휘관 표식 — 목표 Objective 의 몽글 아바타. 데스크톱 팝업·사이드바와 같은 기준(검토 대기 › 구성원 활동을 끌어올린 활동)이다.
 * 표식은 장식이다 — 이름은 곁의 글자가 말한다.
 */
const CommanderMark = ({ objective, objectiveRecords }: { readonly objective: Objective; readonly objectiveRecords: ObjectiveIndex }) =>
  <ObjectiveAvatar objectiveId={objective.id} role="commander" state={commanderMongleState(objective, activityOf(objectiveRecords, objective.id))} />;
/** 구성원 표식 — 그 구성원 Objective 의 몽글 아바타. 세션이 아직 없으면 시작 전 얼굴이다. */
const MemberMark = ({ objective, member, objectiveRecords }: { readonly objective: Objective; readonly member: ObjectiveMember; readonly objectiveRecords: ObjectiveIndex }) =>
  <ObjectiveAvatar objectiveId={member.id} role="member" state={memberMongleState(objective, member.id, member.sessionName !== null ? activityOf(objectiveRecords, member.id) : "closed")} />;

const criteriaMet = (objective: Objective) => objective.criteria.filter((criterion) => criterion.met !== undefined).length;

export type ObjectiveMobileRowValue = { readonly text: string; readonly tone?: "awaiting" | "danger" } | null;
export type ObjectiveMobileRowValues = {
  readonly goal: ObjectiveMobileRowValue;
  readonly crew: ObjectiveMobileRowValue;
  readonly results: ObjectiveMobileRowValue;
  /** 카드 아래 한 줄 — 행 값과 다른 묶음 요약(구성원 수·기준). */
  readonly foot: string;
};

/**
 * 상세 첫 화면 행의 오른쪽 값. 안 읽은 임무 기록은 둥근 점 대신 글과 톤으로 말한다.
 * 구성원 활동(작업 중·허용 대기)도 같은 칸의 글이다. 같은 목표·같은 요약이면 같은 객체를 돌려준다.
 */
let rowValueCache: { readonly objective: Objective | null; readonly records: readonly ConsoleObjectiveSummary[]; readonly locale: ConsoleLocale; readonly id: string; readonly value: ObjectiveMobileRowValues } | null = null;
function readObjectiveMobileRowValues(objectiveId: string, locale: ConsoleLocale): ObjectiveMobileRowValues {
  // 보관된 완료 목표는 진행 보드에 없다 — 상세가 찾는 것과 같은 완료 저장소까지 본다.
  const server = serverOfObjective(objectiveId);
  const objective = objectiveOfObjective(objectiveId) ?? findAnyObjective(objectiveId, server);
  const records = objectiveRecordSummaries(server);
  const hit = rowValueCache;
  if (hit && hit.objective === objective && hit.records === records && hit.locale === locale && hit.id === objectiveId) return hit.value;
  const t = getT(locale, true);
  const indexed = objectiveRecordIndex(records);
  const empty: ObjectiveMobileRowValues = { goal: null, crew: null, results: null, foot: "" };
  if (!objective) {
    rowValueCache = { objective, records, locale, id: objectiveId, value: empty };
    return empty;
  }
  const unseen = objective.missions.reduce((sum, mission) => sum + unseenRecords(mission), 0);
  let running = 0;
  let awaiting = 0;
  for (const member of objective.members) {
    const activity = member.sessionName !== null ? activityOf(indexed, member.id) : "closed";
    if (activity === "running") running += 1;
    else if (activity === "awaiting") awaiting += 1;
  }
  const videoCount = objective.criteria.reduce((sum, criterion) => sum + (criterion.seal?.videos?.length ?? 0), 0);
  const totalResults = objective.results.length + videoCount;
  const value: ObjectiveMobileRowValues = {
    goal: objective.criteria.length > 0 ? { text: t("objectives.mobile.criteria", { met: criteriaMet(objective), total: objective.criteria.length }) } : null,
    crew: unseen > 0 ? { text: t("objectives.tabs.unseenDot"), tone: "awaiting" }
      : awaiting > 0 ? { text: t("objectives.awaiting.word"), tone: "awaiting" }
      : running > 0 ? { text: t("objectives.mobile.crewWorking", { count: running }) }
      : { text: t("objectives.mobile.row.members", { members: objective.members.length }) },
    results: totalResults > 0 ? { text: t("objectives.results.count", { count: totalResults }) } : null,
    foot: objective.criteria.length > 0
      ? t("objectives.mobile.row.summary", { members: objective.members.length, met: criteriaMet(objective), total: objective.criteria.length })
      : t("objectives.mobile.row.members", { members: objective.members.length }),
  };
  rowValueCache = { objective, records, locale, id: objectiveId, value };
  return value;
}

/** 대화 정보 화면의 행 값 — 목표 스토어(완료 목표 포함)가 바뀔 때만 다시 읽는다. */
export function useObjectiveMobileRowValues(objectiveId: string, locale: ConsoleLocale): ObjectiveMobileRowValues {
  return useSyncExternalStore(subscribeObjectiveOrFinished, () => readObjectiveMobileRowValues(objectiveId, locale), () => readObjectiveMobileRowValues(objectiveId, locale));
}
/**
 * 목록에 서는 목표 — 기록이 없는 항목(`recorded === false`, 따로 만든 에이전트 Objective 이 「목표 밖」에 선 것)은 목표가 아니다.
 * 모바일 목표 화면은 목표가 없는 일반 세션을 목록에 싣지 않는다.
 */
const isListedObjective = (objective: Objective) => !objective.removed && objective.recorded !== false;

/** 살아 있는 목록에 없으면 「보관한 완료 N」(보관된 완료 목표)에서 찾는다. 같은 상태면 같은 참조. */
function useObjective(objectiveId: string): Objective | null {
  const machine = useMachine();
  const read = () => findAnyObjective(objectiveId, machine);
  return useSyncExternalStore(subscribeObjectiveOrFinished, read, read);
}
const machineOf = (commodoreId: string | null): ServerStore | null => commodoreId === null ? null : serverOfCommodore(commodoreId);

// ── 「확인 필요」 행 ──

const NO_ITEMS: readonly RailEntryAttentionItem[] = [];

/** 「확인 필요」 행의 갱신 신호 — 목표·사령관·제독의 위임이 모두 행을 바꾼다. */
export const subscribeDecisionAttention = subscribeTurnSource;

/**
 * 레일 아이콘 배지의 수 — 「확인 필요」 행·사이드바 「내 결정」과 같은 판정이라 사람의 차례만 센다: 사람이 답할 목표(`personTurnAt`)와
 * 사령관이 사람에게 직접 물은 질문(`openAsks`). 표면이 닫혀 있어도 사령관 보드는 미리 읽혀 있다(installObjectiveState).
 * `commodoreId`는 호스트가 건넨 지금 화면의 사령관이다.
 */
export function personTurnCount(commodoreId: string | null): number {
  const server = machineOf(commodoreId);
  const holds = readBoard(commodoreId, server).objectives.reduce((count, objective) => count + (isListedObjective(objective) ? livePersonHolds(objective).length : 0), 0);
  return holds + openAsks(commodoreId, server).length;
}

/**
 * 사람의 차례마다 한 행 — 사령관의 질문(누르면 사령관 화면의 질문 카드)과 사령관이 사람에게 넘긴 항목. 확인 필요 화면의
 * 「결정」과 같은 원천·같은 판정(`myTurnItems`)이라 홈·도구의 건수가 그 목록과 어긋나지 않는다.
 * 호스트는 행의 값을 견주어 다시 그리므로 배열을 기억해 두지 않는다.
 */
export function decisionAttentionItems(commodoreId: string | null, locale: ConsoleLocale): readonly RailEntryAttentionItem[] {
  if (commodoreId === null) return NO_ITEMS;
  const server = machineOf(commodoreId);
  const turns = myTurnItems([readTurnSource(commodoreId, server)]);
  if (turns.length === 0) return NO_ITEMS;
  const t = getT(locale, true);
  return turns.map((item) => item.kind === "ask"
    ? {
      id: item.key,
      title: item.ask.questions[0]?.text ?? item.ask.reason,
      reason: t("objectives.ask.title"),
      open: item.ask.admiralDelegationId
        ? () => {
          const delegationId = item.ask.admiralDelegationId!;
          setMobileReturnDestination(null);
          setMobileDestination({ kind: "admiral" });
          focusAdmiralAsk(delegationId, item.ask.id);
        }
        : () => openCommodoreMobile("log", commodoreId),
    }
    : { id: item.key, clusterId: item.objective.id, title: item.objective.title, reason: t("objectives.autonomy.note.handed"), open: () => openObjectiveOnPhone(item.objective.id, item.objective.theaterId, server) });
}

// ── 지휘관 목록의 「보관한 완료 N」 ──

/** 「보관한 완료 N」 행의 갱신 신호 — 목표 상태가 바뀌면 명단을 살피고, 보관된 목표를 다시 읽으면 알린다. */
export function subscribeFinishedObjectives(listener: () => void): () => void {
  const offFinished = subscribeFinishedObjectivesStore(listener);
  const off = subscribeObjective(() => { followMobileFinishedObjectives(); listener(); });
  followMobileFinishedObjectives();
  return () => { offFinished(); off(); };
}

/**
 * 폰 「보관한 완료 N」 접기의 행(`RailEntryMobile.finished`) — 사람이 보관한 완료 목표만 올린다.
 * 보관하지 않았거나 복원된 완료 목표는 지휘관 정렬 목록에 선다. 누르면 복원 없이 읽기 전용 목표 화면을 연다(`openObjectiveOnPhone`).
 */
export function finishedObjectiveItems(commodoreId: string | null, locale: ConsoleLocale): readonly RailEntryFinishedItem[] {
  if (commodoreId === null) return [];
  const t = getT(locale, true);
  const server = machineOf(commodoreId);
  const live = new Set(readBoard(commodoreId, server).objectives.map((objective) => objective.id));
  return finishedObjectives(commodoreId, server)
    .filter((objective) => isListedObjective(objective) && !!objective.done && !live.has(objective.id))
    .map((objective) => {
      // 구성원 수는 명단(roster) 그대로다 — 지휘관은 구성원이 아니다(보드·데이터와 같은 셈).
      const members = objective.members.length;
      const total = objective.criteria.length;
      return {
        id: objective.id,
        title: objective.title,
        detail: total > 0 ? t("objectives.mobile.row.summary", { members, met: criteriaMet(objective), total }) : t("objectives.mobile.row.members", { members }),
        avatarObjectiveId: objective.id,
        open: () => openObjectiveOnPhone(objective.id, objective.theaterId, server),
      };
    });
}

// ── 목표 화면 ──

/**
 * 폰의 목표 화면 — 칩 없는 목적지(`destination.chip: false`)의 본문이다. 목표 목록은 폰에 없고, 이 화면의 입구는 플러그인의 착지(`openObjectiveOnPhone`)뿐이다:
 * 지휘관 Objective 이 없는 목표나 대화 탭이 서지 못한 목표를 reveal(또는 호스트가 돌려준 params)로 받아 그 상세를 뿌리(depth 0)로 세운다 — ‹ 는 홈이다.
 * 고른 목표는 페인 params(`objectiveId`)에 두어 호스트의 목적지 주소로 새로고침을 넘긴다.
 */
export function MobileObjectiveScreen({ ctx }: { readonly ctx: PaneContext }) {
  const reveal = useReveal();
  const { panes } = ctx;
  // 보이는 목표는 페인 주소(params)가 든다 — 호스트가 목적지 주소에 옮겨 적어, 새로고침·딥링크에도 같은 목표가 선다.
  // primary params 는 화면을 닫아도 남는다(호스트 계약) — 새 착지의 reveal 이 아직 집히기 전이면 그것을 먼저 그려 옛 목표가 한 번 비치지 않게 한다.
  const objectiveId = reveal?.objectiveId ?? ctx.params.objectiveId ?? "";
  useEffect(() => {
    if (!reveal) return;
    const target = takeReveal();
    if (target) panes.replaceParams({ objectiveId: target.objectiveId, ...(target.server ? { machineId: target.server.id } : {}) });
  }, [reveal, panes]);
  const readMachine = () => reveal?.server ?? serverOfObjective(objectiveId) ?? (ctx.params.machineId ? findServer(ctx.params.machineId) : null);
  const machine = useSyncExternalStore(subscribeObjectiveOrFinished, readMachine, readMachine);
  return <MachineScope machine={machine}><MobileObjectiveOnMachine ctx={ctx} objectiveId={objectiveId} /></MachineScope>;
}

function MobileObjectiveOnMachine({ ctx, objectiveId }: { readonly ctx: PaneContext; readonly objectiveId: string }) {
  const machine = useMachine();
  // 보관된 끝난 목표로 착지했다면(「보관한 완료 N」 행·새로고침) 그 목록을 아직 읽지 않았을 수 있다.
  const known = useObjective(objectiveId) !== null;
  useEffect(() => { if (objectiveId && !known) void loadObjective(objectiveId, machine).catch(() => {}); }, [objectiveId, known, machine, ctx.theaterId]);
  // 시작 화면에서 개시해 지휘관 Objective 이 서면 그 대화로 넘긴다 — 보는 동안 새로 선 때만이다(이미 Objective 이 있는 목표로 착지했으면 그대로 둔다).
  const hasCommander = useObjectiveSummaries().some((objectiveRecord) => objectiveRecord.id === objectiveId);
  const seen = useRef<{ readonly id: string; readonly had: boolean } | null>(null);
  useEffect(() => {
    if (!objectiveId) return;
    const previous = seen.current;
    seen.current = { id: objectiveId, had: hasCommander };
    if (previous?.id === objectiveId && !previous.had && hasCommander) focusObjective(objectiveId, machine);
  }, [objectiveId, hasCommander, machine]);
  return <MobileObjectiveDetail ctx={ctx} objectiveId={objectiveId} />;
}

/** 대화 주인 Objective 의 목표 — 지휘관 Objective 이면 그 목표, 구성원 Objective 이면 그 구성원이 속한 목표. 같은 상태면 같은 참조. */
export function objectiveOfObjective(objectiveId: string): Objective | null {
  for (const state of readAllTheaters(serverOfObjective(objectiveId))) {
    const found = state.objectives.find((objective) => isListedObjective(objective) && (objective.id === objectiveId || objective.members.some((member) => member.id === objectiveId)));
    if (found) return found;
  }
  return null;
}

/** 구성원 세션 id에 해당하는 역할 이름 — 구성원이 아니면 null. */
export function objectiveMemberRole(objectiveId: string): string | null {
  const objective = objectiveOfObjective(objectiveId);
  return objective?.members.find((member) => member.id === objectiveId)?.role ?? null;
}

// ── 상세 ──

interface Recipient { readonly id: string; readonly role: string; readonly state: string }
/** 띠가 지금 「완료」를 세우지 못하는 사정 — 누르기 전의 상태다(거절 문구가 아니다). */
type FinishBlock = "awaiting" | "working" | "gated" | "steer" | "notInReview";

interface ObjectiveActions {
  readonly recipients: readonly Recipient[];
  readonly message: boolean;
  /** 범위 넓히기 — 데스크톱 띠(`choose`)와 같은 판정: 검토 대기이거나 완료한 목표에서 고를 수 있다. 한마디(필수)는 시트가 받는다. */
  readonly extend: boolean;
  readonly complete: boolean;
  readonly handOff: boolean;
  readonly stop: boolean;
  /** 개시 카드 — null 이면 서지 않는다. 띠가 개시·재개를 고를 수 있으면 누를 수 있고, 아니면 reason 이 막힌 사정을 말한다. */
  readonly commence: { readonly kind: "start" | "resume"; readonly reason: string | null; readonly primary: boolean } | null;
  /**
   * 완료 검토 — 검토 대기일 때만 선다. blocked 는 띠가 지금 「완료」를 세우지 못하는 사정(띠의 판정 순서와 같다), null 이면
   * 누를 수 있다. followups 는 완료가 후속 후보 고르기를 거쳐야 하는가(띠의 followupAvailable) — 그러면 완료는 고르기 시트를 연다.
   */
  readonly finish: { readonly blocked: FinishBlock | null; readonly followups: boolean } | null;
}

/**
 * ⋮ 의 사람 동작 — 데스크톱 하단 띠와 같은 판정에서, 폰에서 의미 있는 다섯(메시지·범위 넓히기·완료·검토로 넘기기·중단)만 고른다.
 * 개시는 ⋮ 가 아니라 본문 카드로 세운다(누름 한 번). 덧붙일 말 칸은 폰에 없으므로 바로 `/commander/start` 를 보낸다.
 * 제안 대기(띠가 잠김)·작업 중에는 카드가 막힌 채 서서 이유를 말하고, 그 밖의 다른 할 일이 먼저인 상태에서는 서지 않는다.
 */
function objectiveActions(objective: Objective, objectiveRecords: ObjectiveIndex, t: T, launchAvailable: boolean): ObjectiveActions {
  const done = !!objective.done;
  if (objective.archived) {
    return { recipients: [], message: false, extend: false, complete: false, handOff: false, stop: false, commence: null, finish: null };
  }
  const working = !done && (WORKING.has(ownActivityOf(objectiveRecords, objective.id)) || objective.members.some((member) => member.sessionName !== null && WORKING.has(activityOf(objectiveRecords, member.id))));
  const commanderAwaiting = !done && ownActivityOf(objectiveRecords, objective.id) === "awaiting";
  const awaitingMember = done ? undefined : objective.members.find((member) => member.sessionName !== null && activityOf(objectiveRecords, member.id) === "awaiting");
  const memberMission = awaitingMember ? objective.missions.findIndex((mission) => !mission.done && mission.member === awaitingMember.id) : -1;
  const memberAwaiting = awaitingMember ? { objectiveId: awaitingMember.id, role: awaitingMember.role, mission: memberMission >= 0 ? memberMission + 1 : null } : null;
  // 완료한 목표는 지휘관에게만 — 구성원은 임무를 닫았다. 보관된 지휘관(closed)도 서버가 휴면으로 되살려 전하므로 휴면으로 보인다.
  const commanderState = ownActivityOf(objectiveRecords, objective.id);
  const recipients = done
    ? (objective.commander.started ? [{ id: objective.id, role: t("objectives.graph.commander"), state: commanderState === "closed" ? "ended" : commanderState }] : [])
    : [
      { id: objective.id, role: t("objectives.graph.commander"), state: commanderState },
      ...objective.members.filter((member) => member.sessionName !== null).map((member) => ({ id: member.id, role: member.role, state: activityOf(objectiveRecords, member.id) })),
    ].filter((recipient) => recipient.state !== "closed");
  const choices = bandChoices({ objective, working, commanderAwaiting, memberAwaiting, commanderExists: activityOf(objectiveRecords, objective.id) !== "closed", recipientCount: recipients.length });
  const has = (key: (typeof choices.alts)[number]) => choices.primary === key || choices.alts.includes(key);
  const kind: "start" | "resume" = !has("start") && objective.commander.started ? "resume" : "start";
  // 띠의 주 동작이 개시·재개일 때 개시 카드가 주 단추다 — 폰에 있는 다른 할 일(답·인계·완료 등)이 먼저면 보조 단추로 내려 다음 걸음이 둘로 갈리지 않게 한다.
  // 띠의 주 동작이 폰에 없는 것(구상·재구상·스티어링·확장)이면 이 화면에서 경쟁할 걸음이 없으므로 개시가 주 단추다.
  const primary = choices.primary === "start" || choices.primary === "resume" || (choices.primary !== null && !PHONE_STEPS.has(choices.primary));
  const commence = done ? null
    : has("start") || has("resume")
      ? { kind, reason: !launchAvailable ? t("objectives.band.reason.unavailable") : null, primary }
      : choices.gated ? { kind, reason: t("objectives.band.gated", { count: objective.criteriaProposals.length }), primary }
        : null;
  const finish: ObjectiveActions["finish"] = done || !objective.awaitingReview ? null : {
    blocked: choices.primary === "complete" && !choices.gated ? null
      : commanderAwaiting ? "awaiting"
        : working ? "working"
          : memberAwaiting ? "awaiting"
            : choices.gated ? "gated"
              : steeredEdits(objective) ? "steer" : "notInReview",
    followups: choices.followupAvailable,
  };
  // 후속 후보가 있으면 완료는 띠처럼 곧바로 하지 않고 후보 고르기 시트를 거친다(finish.followups).
  return { recipients, message: has("message"), extend: has("extend"), complete: has("complete"), handOff: has("handOff"), stop: has("stop"), commence, finish };
}

/** 폰 상세가 직접 세우는 띠의 걸음 — 결정 답(본문 카드)과 동작 줄의 메시지·완료·검토로 넘기기·중단. 구상·스티어링은 폰에 없다(범위 넓히기는 ⋮ 의 시트로 받는다). */
const PHONE_STEPS: ReadonlySet<string> = new Set(["decide", "decideMember", "message", "complete", "handOff", "stop"]);

/** 가려진 입력을 끌어올린 뒤 키보드 윗변과 남기는 틈. */
const FIELD_GAP_PX = 8;
const TEXT_FIELD = "textarea, input:is(:not([type]), [type=text], [type=search], [type=email], [type=url], [type=tel], [type=number], [type=password])";

/**
 * 가상 키보드가 뷰포트를 줄여도 포커스한 입력이 화면 안에 남게 한다. WebView(adjustResize)는 높이만 줄이고 이 화면의
 * 내부 스크롤 칸(.objectives-m) 안의 입력은 끌어올리지 않는다(실기기: 결정 질문 2의 자유 입력이 키보드 아래 214.8px에 숨었다).
 * 포커스와 뷰포트 resize 때, 이미 보이는 입력은 그대로 두고 가려진 만큼만 이 칸을 스크롤한다(nearest). 셸·문서의 다른 스크롤
 * 조상은 건드리지 않는다. 시트(포털)의 입력은 이 칸 밖이라 대상이 아니다. 대화 정보 화면에 심긴 상세는 스스로 스크롤하지 않으므로
 * 그때 이 칸은 가장 가까운 스크롤 조상(정보 화면)이다.
 */
function useFocusedFieldInView(rootRef: { readonly current: HTMLDivElement | null }) {
  useEffect(() => {
    let frame = 0;
    const settle = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const root = rootRef.current;
        const field = document.activeElement;
        // 키보드를 부르는 글 입력만 — 설정 토글(checkbox)처럼 키보드 없는 입력은 포커스돼도 움직이지 않는다.
        if (!root || !(field instanceof HTMLElement) || !field.matches(TEXT_FIELD) || !root.contains(field)) return;
        const scroller = scrollerOf(root);
        const viewport = window.visualViewport;
        const box = scroller.getBoundingClientRect();
        const top = Math.max(box.top, viewport?.offsetTop ?? 0);
        const bottom = Math.min(box.bottom, viewport ? viewport.offsetTop + viewport.height : window.innerHeight);
        const rect = field.getBoundingClientRect();
        if (rect.bottom > bottom) scroller.scrollTop += Math.min(rect.bottom - bottom + FIELD_GAP_PX, rect.top - top);
        else if (rect.top < top) scroller.scrollTop -= top - rect.top + FIELD_GAP_PX;
      });
    };
    document.addEventListener("focusin", settle);
    window.addEventListener("resize", settle);
    window.visualViewport?.addEventListener("resize", settle);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("focusin", settle);
      window.removeEventListener("resize", settle);
      window.visualViewport?.removeEventListener("resize", settle);
    };
  }, [rootRef]);
}

/** 입력을 끌어올릴 스크롤 칸 — 상세 자신(.objectives-m)이 스크롤하면 그것, 아니면 가장 가까운 스크롤 조상이다. */
function scrollerOf(root: HTMLElement): HTMLElement {
  for (let node: HTMLElement | null = root; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if (overflow === "auto" || overflow === "scroll") return node;
  }
  return root;
}

/** 대화 정보 화면의 「목표」 탭 본문 — 호스트가 `mobile.conversationPane` 으로 대화 주인 Objective 을 params 로 싣는다(막대 창구 없음). */
export function MobileConversationObjective({ ctx }: { readonly ctx: PaneContext }) {
  const objectiveId = ctx.params.objectiveId ?? "";
  const objective = useSyncExternalStore(subscribeObjective, () => objectiveOfObjective(objectiveId), () => objectiveOfObjective(objectiveId));
  return <MachineScope machine={serverOfObjective(objectiveId)}><MobileObjectiveDetail ctx={ctx} objectiveId={objective?.id ?? ""} /></MachineScope>;
}

/**
 * 목표 상세 — 대화 정보 화면과 단독 목표 화면이 같은 4탭(목표 · 구성원 · 증거 · 정보) 모양으로 선다.
 * 대화 정보 화면(`embedded`)은 호스트가 상단 막대와 탭 막대를 싣고, 단독 목표 화면은 공용 `MobileSegmentedTabs`로 같은 틀을 세운다.
 * 상태별 동작(시작하기·완료·사령관에게 돌려주기·후속 고르기·범위 넓히기·검토로 넘기기)은 목표 탭 맨 위 줄에 두고,
 * 이름 변경·보관·복원은 정보 탭이 맡는다.
 */
export function MobileObjectiveDetail({ ctx, objectiveId }: { readonly ctx: PaneContext; readonly objectiveId: string }) {
  const t = getT(ctx.language, true);
  const coreT = useCoreT();
  const language = ctx.language ?? "en";
  const objective = useObjective(objectiveId);
  const objectiveRecords = objectiveRecordIndex(useObjectiveSummaries());
  const { mobileBar } = ctx;
  const machine = useMachine();
  // 막대가 없으면 대화 정보 화면에 심긴 것이다 — 상단 막대와 탭은 호스트가 그린다.
  const embedded = !mobileBar;
  const title = objective?.title ?? t("objectives.panel.title");
  const [sheet, setSheet] = useState(false);
  const [extendSheet, setExtendSheet] = useState(false);
  const [messageDraft, setMessageDraft] = useState("");
  const [extendDraft, setExtendDraft] = useState("");
  const [standaloneTab, setStandaloneTab] = useState<DetailTab | "info">("goal");
  const [returningReview, setReturningReview] = useState(false);
  const [restoring, setRestoring] = useState(false);
  useEffect(() => {
    setMessageDraft("");
    setExtendDraft("");
    setStandaloneTab("goal");
    setReturningReview(false);
  }, [objectiveId]);
  const [followupSheet, setFollowupSheet] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  useFocusedFieldInView(rootRef);
  const [toast, setToast] = useState<{ readonly text: string; readonly at: number } | null>(null);
  const say = useCallback((text: string) => setToast({ text, at: Date.now() }), []);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast]);
  // 탭으로 착지한 목표의 reveal 은 이 자리가 집는다 — 남겨 두면 나중에 목표 화면이 열릴 때 엉뚱하게 이 목표를 세운다.
  const reveal = useReveal();
  useEffect(() => { if (embedded && reveal && reveal.objectiveId === objectiveId) takeReveal(); }, [embedded, reveal, objectiveId]);

  const launchAvailable = useSyncExternalStore(subscribeObjective, () => launchAvailableFor(objectiveId, machine), () => launchAvailableFor(objectiveId, machine));
  const actions = objective ? objectiveActions(objective, objectiveRecords, t, launchAvailable) : null;
  const openSession = useCallback((targetId: string) => {
    if (!embedded && objective?.commodoreId) {
      setMobileReturnDestination({ kind: "plugin", entryId: "commodore", params: { commodoreId: objective.commodoreId } });
    }
    focusObjective(targetId, machine);
  }, [embedded, machine, objective?.commodoreId]);
  const crew = useCrewActions(objective, objectiveRecords, t, machine, language, say);
  const sharedFolder = useSharedFolder(objective, true);
  const sharedEntries = sharedFolder.list?.entries ?? [];
  const sharedGroups = groupSharedFolderEntries(sharedEntries);
  const sharedOrdered = sharedGroups.flatMap((group) => group.entries);
  // 후속 시트는 볼 후보가 남아 있는 동안만 선다 — 그새 완료됐거나 모두 정리됐으면 닫는다.
  const followupCount = objective && !objective.done ? openFollowups(objective).length : 0;
  useEffect(() => { if (followupCount === 0) setFollowupSheet(false); }, [followupCount]);
  const archived = !!objective?.archived;
  const reviewHold = objective && !objective.removed && !archived ? livePersonHold(objective, "review") : null;
  const criteriaHold = objective && !objective.removed && !archived ? livePersonHold(objective, "criteria") : null;
  const followupHold = objective && !objective.removed && !archived ? livePersonHold(objective, "followup") : null;
  useEffect(() => { if (!reviewHold) setReturningReview(false); }, [reviewHold]);
  // 막대 선언은 내용이 바뀔 때만 다시 한다 — 매 렌더 선언하면 호스트 갱신과 맞물려 돈다. 동작은 ref 로 최신을 부른다.
  const latest = useRef({ actions, objectiveId, say, language, t });
  latest.current = { actions, objectiveId, say, language, t };
  const act = useCallback((path: string) => {
    const { objectiveId: id, say: speak, language: locale, t: translate } = latest.current;
    void post(machine, path, { objectiveId: id, language: locale }).catch((error: unknown) => speak(bandFailure(translate, error, { message: false, talk: false })));
  }, [machine]);
  // 목표 탭의 사람 동작 — 대화 입력창과 겹치는 메시지·중단은 빼고, 완료·사령관에게 돌려주기·후속 고르기·범위 넓히기·검토로 넘기기만 둔다.
  const personActions = useCallback((current: ObjectiveActions | null): MobileBarMenuItem[] => {
    if (!current) return [];
    const items: MobileBarMenuItem[] = [];
    if (current.message) items.push({ id: "message", label: t("objectives.message"), icon: <MessageIcon />, run: () => setSheet(true) });
    if (current.complete) items.push({ id: "complete", label: t("objectives.review.complete"), icon: <CheckIcon />, run: () => { if (latest.current.actions?.finish?.followups) setFollowupSheet(true); else act("/objective/complete"); } });
    if (current.extend) items.push({ id: "extend", label: t("objectives.extend.action"), icon: <ExtendIcon />, run: () => setExtendSheet(true) });
    if (current.handOff) items.push({ id: "handOff", label: t("objectives.handoff.send"), icon: <SendIcon />, run: () => act("/objective/hand-off") });
    if (current.stop) items.push({ id: "stop", label: t("objectives.stop"), icon: <StopIcon />, run: () => act("/commander/stop") });
    return items;
  }, [act, t]);
  const fresh = !!objective && !archived && !objective.done && !objective.awaitingReview && !objective.commander.started && !objectiveRecords.has(objective.id);
  const heroStatus = !objective ? ""
    : archived ? t("objectives.members.archived")
    : objective.done ? conversationStateWord("done", coreT)
    : fresh ? conversationStateWord("fresh", coreT)
    : conversationStateWord(commanderMongleState(objective, ownActivityOf(objectiveRecords, objective.id)), coreT);
  const settingsHost = useMobileSettingsHost();
  const rename = useCallback(() => {
    const current = findAnyObjective(latest.current.objectiveId, machine);
    if (!current || !settingsHost?.openInput) return;
    const { t: translate, say: speak } = latest.current;
    settingsHost.openInput({
      title: translate("objectives.mobile.rename"),
      value: current.title,
      onSave: async (value) => {
        const next = value.trim();
        if (!next || next === current.title) return;
        await post(machine, "/objective/patch", { objectiveId: current.id, patch: { title: next } }).catch((error: unknown) => speak(bandFailure(translate, error, { message: false, talk: false })));
      },
    });
  }, [machine, settingsHost]);
  const { rail } = ctx;
  const handleRootBack = useCallback(() => {
    const returnTo = consumeMobileReturnDestination();
    if (!returnTo) { window.history.back(); return; }
    if (returnTo.kind === "plugin" && returnTo.entryId === "commodore" && returnTo.params?.returnTab === "sessions" && returnTo.params.commodoreId) {
      openCommodoreTab("sessions", returnTo.params.commodoreId, true);
      return;
    }
    setMobileDestination(returnTo);
  }, []);
  const archive = useCallback(() => {
    const { objectiveId: id, say: speak, t: translate } = latest.current;
    void post<{ objective: Objective; deleted: boolean }>(machine, "/objective/archive", { objectiveId: id, restorable: true })
      .then((result) => {
        if (result?.objective) upsertObjectiveLocally(result.objective, machine);
        const returnTo = consumeMobileReturnDestination();
        if (returnTo) setMobileDestination(returnTo);
        else rail.close("objectives");
      })
      .catch((error: unknown) => speak(bandFailure(translate, error, { message: false, talk: false })));
  }, [machine, rail]);
  const restore = useCallback(() => {
    const current = findAnyObjective(latest.current.objectiveId, machine);
    if (!current || !machine || restoring) return;
    setRestoring(true);
    void restoreObjectiveCluster(current.id, undefined, machine)
      .then(async (result) => {
        hydrateServerObjectiveRecords(machine, [
          ...getServerConsoleState(machine).objectiveRecords.filter((node) => node.id !== current.id),
          ...result.objectiveRecords,
        ]);
        showMobileToast(coreT("mobile.toast.restored"));
        await Promise.all([
          loadObjective(current.id, machine).catch(() => undefined),
          fetchObjectiveRecords(null, undefined, machine)
            .then((records) => hydrateServerObjectiveRecords(machine, records))
            .catch(() => undefined),
          refreshObjectiveArchive(machine).catch(() => undefined),
        ]);
      })
      .catch(() => {
        showMobileToast(coreT("mobile.archive.restoreFailed"));
      })
      .finally(() => setRestoring(false));
  }, [coreT, machine, restoring]);
  const hasCommanderSession = !!objective && !archived && objectiveRecords.has(objective.id);
  const commodoreId = objective?.commodoreId ?? null;
  const openCommodoreChat = useCallback(() => {
    if (!commodoreId) return;
    setMobileReturnDestination(null);
    if (readMobileObjectiveId() !== null) closeMobileObjective(false);
    selectMobileCommodore(commodoreId);
    openCommodoreTab("log", commodoreId);
  }, [commodoreId]);
  const openTopChat = useCallback(() => {
    if (hasCommanderSession && objective) {
      setMobileReturnDestination(null);
      setMobileDestination({ kind: "home" });
      focusObjective(objective.id, machine);
      return;
    }
    openCommodoreChat();
  }, [hasCommanderSession, machine, objective, openCommodoreChat]);
  const hasChatTarget = hasCommanderSession || commodoreId !== null;
  const chatActionLabel = hasCommanderSession ? coreT("commandBoard.card.openChat") : t("objectives.actor.commodore");
  useEffect(() => {
    if (!mobileBar) return;
    mobileBar.set({
      title,
      ...(heroStatus ? { subtitle: heroStatus } : {}),
      round: true,
      surface: "glass",
      depth: 0,
      onBack: handleRootBack,
      ...(hasChatTarget ? {
        actions: [{
          id: "chat",
          label: chatActionLabel,
          icon: <MobileIcon name="chat" />,
          run: openTopChat,
        }],
      } : {}),
    });
  }, [mobileBar, title, heroStatus, handleRootBack, hasChatTarget, chatActionLabel, openTopChat]);

  const tab = detailTabOf(useOwnerView(objective?.commodoreId ?? null).detailTab);
  const activeTab: DetailTab | "info" = embedded ? tab : standaloneTab;
  if (!objective || !actions) {
    return embedded ? <div ref={rootRef} className="objectives-m is-embedded" /> : <div ref={rootRef} className="objectives-m" data-mobile-chrome="flow" />;
  }
  const locale = language === "ko" ? "ko" : "en";
  const baseGoalActions = personActions(actions).filter((item) => item.id !== "message" && item.id !== "stop");
  const goalActions: MobileBarMenuItem[] = [];
  for (const item of baseGoalActions) {
    goalActions.push(item);
    if (item.id === "complete" && reviewHold) {
      goalActions.push({
        id: "giveBack",
        label: t("objectives.decision.giveBack"),
        icon: <ReturnIcon />,
        run: () => setReturningReview((current) => !current),
      });
    }
  }
  if (reviewHold && !goalActions.some((item) => item.id === "giveBack")) {
    goalActions.unshift({
      id: "giveBack",
      label: t("objectives.decision.giveBack"),
      icon: <ReturnIcon />,
      run: () => setReturningReview((current) => !current),
    });
  }
  if (!archived && !objective.done && followupCount > 0) {
    goalActions.push({
      id: "followups",
      label: t("objectives.followup.title"),
      icon: <FollowupIcon />,
      run: () => setFollowupSheet(true),
    });
  }
  const rowActions = goalActions.some((item) => !item.disabled) ? goalActions : [];
  const rows = readObjectiveMobileRowValues(objective.id, locale);
  const commodoreName = objective.commodoreId ? (commodoreAliasOf(objective.commodoreId, machine) || t("objectives.actor.commodore")) : null;
  const theaterLabel = theaterLabelOf(objective.commodoreId, objective.theaterId);
  const overlays = (
    <>
      {followupSheet && followupCount > 0 ? <FollowupSheet objective={objective} finish={actions.finish} t={t} language={language} onClose={() => setFollowupSheet(false)} /> : null}
      {extendSheet ? <ExtendSheet t={t} objectiveId={objective.id} language={language} say={say} draft={extendDraft} onDraftChange={setExtendDraft} onClose={() => setExtendSheet(false)} /> : null}
      {sheet ? <MessageSheet t={t} objectiveId={objective.id} recipients={actions.recipients} language={language} say={say} draft={messageDraft} onDraftChange={setMessageDraft} onClose={() => setSheet(false)} /> : null}
      <PopupPortal open={toast !== null} mode="passive">
        {toast ? <div key={toast.at} className="objectives-m-toast" role="status">{toast.text}</div> : null}
      </PopupPortal>
    </>
  );
  const goalAttention = (
    <>
      {rowActions.length > 0 ? (
        <div className="objectives-m-acts" data-person-only="" role="group" aria-label={t("objectives.mobile.menuLabel")}>
          {rowActions.map((item) => (
            <button
              type="button"
              key={item.id}
              data-press="r3"
              className={`objectives-m-act${item.id === "complete" ? " is-primary" : ""}`}
              disabled={item.disabled}
              aria-expanded={item.id === "giveBack" ? returningReview : undefined}
              onClick={item.run}
            >
              {item.icon}<span>{item.label}</span>
            </button>
          ))}
        </div>
      ) : null}
      {returningReview && reviewHold ? (
        <ReturnHoldForm objectiveId={objective.id} target="review" t={t} say={say} onClose={() => setReturningReview(false)} />
      ) : null}
      {/* 안내만 있고 누를 것이 없는 개시 칸은 그리지 않는다. */}
      {actions.commence && !actions.commence.reason ? <CommenceCard objective={objective} commence={actions.commence} t={t} language={language} say={say} /> : null}
    </>
  );
  const tabBody = activeTab === "goal" ? <>
    {goalAttention}
    <ReviewCard objective={objective} commodoreName={commodoreName} t={t} />
    <BriefCard objective={objective} t={t} language={language} say={say} />
    <CriteriaCard objective={objective} t={t} />
    <ProposalsCard objective={objective} criteriaHold={criteriaHold !== null} t={t} language={language} say={say} />
    <DecisionHistory objective={objective} t={t} />
    <FollowupResults objective={objective} followupHold={followupHold !== null} t={t} language={language} say={say} onOpenObjective={(targetId) => openObjectiveOnPhone(targetId, objective.theaterId, machine)} />
  </> : activeTab === "evidence" ? (
    <ArtifactsSection objective={objective} sharedEntries={sharedEntries} sharedOrdered={sharedOrdered} sharedFailed={sharedFolder.failed} sharedTruncated={sharedFolder.list?.truncated === true} t={t} />
  ) : activeTab === "crew" ? <>
    <CrewSection objective={objective} objectiveRecords={objectiveRecords} t={t} crew={crew} onOpenSession={openSession} />
    {/* 임무 — 구성원 탭 맨 아래. 폰은 그래프 대신 글 목록이다 — 머리는 맡은 사람(구성원이 없으면 지휘관), 끝남은 줄 끝의 체크가 말한다. */}
    {objective.missions.length > 0 ? (
      <section className="objectives-m-section" aria-label={t("objectives.missions.title")}>
        <h2 className="objectives-m-glab">
          <span>{t("objectives.missions.title")}</span>
          <span className="objectives-m-glab-count">{t("objectives.missions.count", { done: objective.missions.filter((m) => m.done).length, total: objective.missions.length })}</span>
        </h2>
        <div className="objectives-m-grp">
          {objective.missions.map((mission, index) => {
            const member = mission.member ? objective.members.find((candidate) => candidate.id === mission.member) : undefined;
            const latestLine = mission.records.at(-1)?.lines[0]?.trim();
            const missionResults = objective.results.filter((entry) => entry.sourceMissionId === mission.id);
            return (
              <div key={mission.id} className={`objectives-m-row is-mission${mission.done ? " is-done" : ""}`}>
                {member ? <MemberMark objective={objective} member={member} objectiveRecords={objectiveRecords} /> : <CommanderMark objective={objective} objectiveRecords={objectiveRecords} />}
                {/* 폰은 임무 팝업이 없다 — 이름이 있으면 그 아래에 상세 전문을, 없으면 상세 전문을 그대로 세워 지시를 다 읽게 한다. */}
                <span className="objectives-m-tx">
                  <span className="objectives-m-mission-head">
                    <span className="objectives-m-mission-n">{index + 1}</span>
                    <span>{mission.title || mission.text}</span>
                  </span>
                  {mission.title ? <span className="objectives-m-detail">{mission.text}</span> : null}
                  {latestLine ? <span className="objectives-m-mission-record">{latestLine}</span> : null}
                  {missionResults.length > 0 ? (
                    <button type="button" data-press="r3" className="objectives-m-mission-ev" onClick={(event) => openResultViewer(objective.id, missionResults[0]!.id, event.currentTarget, { server: machine })}>
                      <ResultsIcon size={14} />
                      <span>{t("objectives.graph.results", { count: missionResults.length })}</span>
                    </button>
                  ) : null}
                </span>
                {mission.done ? <span className="objectives-m-mission-done"><CheckIcon size={18} /></span> : null}
              </div>
            );
          })}
        </div>
      </section>
    ) : null}
  </> : null;

  if (embedded) {
    return (
      <div ref={rootRef} className="objectives-m is-embedded">
        <div className="objectives-m-pad">{tabBody}</div>
        {overlays}
      </div>
    );
  }

  const standaloneTabs = [
    { id: "goal", title: t("objectives.tabs.goal") },
    { id: "crew", title: t("objectives.tabs.crew"), alert: rows.crew?.tone === "awaiting" },
    { id: "evidence", title: t("objectives.results.title") },
    { id: "info", title: coreT("mobile.info.tabInfo") },
  ] as const;

  return (
    <>
      <MobileSegmentedTabs
        chromeFlow
        tabs={standaloneTabs}
        activeTabId={standaloneTab}
        onSelectTab={(next) => setStandaloneTab(next as DetailTab | "info")}
        tabsAriaLabel={coreT("mobile.info.tabsAria")}
      >
        {standaloneTab === "info" ? (
          <>
            <div className="mobile-group">
              {commodoreId ? (
                <button type="button" data-press="r2" className="mobile-group-row" onClick={openCommodoreChat}>
                  <span className="mobile-group-row-icon" aria-hidden="true"><MobileIcon name="chat" /></span>
                  <span className="mobile-group-row-copy">{t("objectives.actor.commodore")}</span>
                  <span className="mobile-group-row-value">{commodoreName}</span>
                  <MobileIcon name="right" size={18} className="mobile-group-row-caret" />
                </button>
              ) : null}
              <div className="mobile-group-row">
                <span className="mobile-group-row-icon" aria-hidden="true"><MobileIcon name="folder" /></span>
                <span className="mobile-group-row-copy">{coreT("mobile.info.theater")}</span>
                <span className="mobile-group-row-value">{theaterLabel}</span>
              </div>
              <div className="mobile-group-row">
                <span className="mobile-group-row-icon" aria-hidden="true"><MobileIcon name="info" /></span>
                <span className="mobile-group-row-copy">{coreT("mobile.info.started")}</span>
                <span className="mobile-group-row-value">{formatAbsoluteDateTime(objective.createdAt, locale)}</span>
              </div>
            </div>
            <div className="mobile-group">
              {archived ? (
                <button type="button" className="mobile-group-row" disabled={restoring} onClick={restore}>
                  <span className="mobile-group-row-icon" aria-hidden="true"><MobileIcon name="swap" /></span>
                  <span className="mobile-group-row-copy">{coreT("mobile.archive.restore")}</span>
                </button>
              ) : (
                <>
                  {!objective.done && settingsHost?.openInput ? (
                    <button type="button" className="mobile-group-row" onClick={rename}>
                      <span className="mobile-group-row-icon" aria-hidden="true"><MobileIcon name="pencil" /></span>
                      <span className="mobile-group-row-copy">{t("objectives.mobile.rename")}</span>
                    </button>
                  ) : null}
                  <button type="button" className="mobile-group-row" onClick={archive}>
                    <span className="mobile-group-row-icon" aria-hidden="true"><MobileIcon name="archive" /></span>
                    <span className="mobile-group-row-copy">{t("objectives.objective.archive")}</span>
                  </button>
                </>
              )}
            </div>
          </>
        ) : (
          <div className="mobile-info-panel" key={standaloneTab}>
            <div ref={rootRef} className="objectives-m is-embedded">
              <div className="objectives-m-pad">{tabBody}</div>
            </div>
          </div>
        )}
      </MobileSegmentedTabs>
      {overlays}
    </>
  );
}

const ResultsIcon = ({ size }: { readonly size?: number }) => <Icon size={size ?? 20}><path d="M7 3h7l5 5v13H7z" /><path d="M14 3v5h5" /></Icon>;
const ImageIcon = () => <Icon><rect x="3.5" y="4.5" width="17" height="15" rx="2" /><circle cx="9" cy="10" r="1.5" /><path d="m20.5 16-4.8-4.8L9 18" /></Icon>;
const VideoIcon = () => <Icon><rect x="3.5" y="5.5" width="13" height="13" rx="2" /><path d="m16.5 10 4-2.5v9l-4-2.5" /></Icon>;

/** 사령관에게 돌려주기 인라인 입력 — 플로우 카드 시트와 같은 `/person-hold/return` 경로(`returnPersonHold`)를 부른다. */
function ReturnHoldForm({ objectiveId, target, t, say, onClose }: {
  readonly objectiveId: string;
  readonly target: PersonHoldTarget;
  readonly t: T;
  readonly say: (text: string) => void;
  readonly onClose: () => void;
}) {
  const machine = useMachine();
  const [reason, setReason] = useState("");
  const [sending, setSending] = useState(false);
  const submit = async () => {
    if (sending) return;
    setSending(true);
    try {
      await returnPersonHold(objectiveId, target, reason, machine);
      onClose();
    } catch (failure) {
      if (await personHoldEnded(objectiveId, target, machine)) onClose();
      else say(bandFailure(t, failure, { message: false, talk: false }));
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="objectives-m-return" data-person-only="">
      <textarea
        className="objectives-m-field objectives-m-return-field"
        rows={2}
        maxLength={MAX_RETURN_ANNOTATION}
        disabled={sending}
        value={reason}
        aria-label={t("objectives.review.reason")}
        placeholder={t("objectives.review.reason")}
        onChange={(event) => setReason(event.target.value)}
      />
      <div className="objectives-m-return-acts">
        <button type="button" data-press="r3" className="objectives-m-pbtn" disabled={sending} onClick={onClose}>{t("objectives.link.cancel")}</button>
        <button type="button" data-press="r3" className="objectives-m-pbtn is-approve" disabled={sending} aria-busy={sending || undefined} onClick={() => void submit()}>{t("objectives.review.confirm")}</button>
      </div>
    </div>
  );
}

// ── 넘김 답하기 ──

/** 막힌 사정을 누르기 전의 상태로 말한다 — 개시 카드와 같은 상태 문구를 먼저 쓰고, 띠의 거절 문구는 쓰지 않는다. */
function finishBlockText(t: T, objective: Objective, block: FinishBlock): string {
  switch (block) {
    case "working": return t("objectives.mobile.commence.working");
    case "awaiting": return t("objectives.mobile.finish.awaiting");
    case "gated": return t("objectives.band.gated", { count: objective.criteriaProposals.length });
    case "steer": return t("objectives.band.reason.steerRequired");
    case "notInReview": return t("objectives.band.reason.notInReview");
  }
}

/**
 * 후속 후보를 지금 고를 수 있는지의 한 줄 — 띠가 다른 할 일을 먼저 세우면 그 상태로, 고를 수 없으면 데스크톱 넘김 카드와 같은 판정
 * (`followupHoldRoute`: 완료 뒤 남은 후보·스티어링·기준 잠금·인계 대기·검토 대기에서 고르기)으로 말한다.
 */
function followupNote(objective: Objective, finish: ObjectiveActions["finish"], t: T, count: number): string {
  if (finish?.followups) return t("objectives.followup.listTip", { n: count });
  if (isFollowupSelectable(objective)) return finishBlockText(t, objective, finish?.blocked ?? "notInReview");
  return t(followupHoldRoute(objective), { n: count });
}

/**
 * 후속 후보 고르기 시트 — 데스크톱 띠의 후속 칸과 같은 줄·상세(`FollowupCandidateList`)와 같은 선택 초안(`useFollowupSelection`, 탭 메모리)이다.
 * 고를 수 있으면 바닥 「완료」가 선택 순간의 rev 로 `/objective/complete` 에 한 번 보낸다 — 고른 게 없으면 그대로 완료다. 그새 바뀐 후보는
 * 서버가 followup_changed 로 거절하고, 시트는 열린 채 띠와 같은 사유를 말한다(바뀐 후보의 선택은 풀려 다시 읽고 고른다).
 * 고를 수 없는 상태면 읽기·폐기만 하고 막힌 사정을 말한다.
 */
function FollowupSheet({ objective, finish, t, language, onClose }: {
  readonly objective: Objective;
  readonly finish: ObjectiveActions["finish"];
  readonly t: T;
  readonly language: ConsoleLocale;
  readonly onClose: () => void;
}) {
  const machine = useMachine();
  const sheet = useBottomSheet(onClose);
  const objectiveId = objective.id;
  const candidates = openFollowups(objective);
  const selectable = !!finish?.followups;
  const selection = useFollowupSelection(objectiveId);
  const [openId, setOpenId] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 고른 후보가 고쳐져 선택이 풀렸다 — 사람이 모르고 0건으로 완료하지 않게, 다시 고르거나 닫을 때까지 시트에 한 줄 남긴다.
  const [revised, setRevised] = useState(false);
  // 이 시트가 마지막으로 본 선택(id → 고른 순간의 rev) — 다른 곳에서 먼저 풀어도 무엇이 풀렸는지 안다.
  const seenRevs = useRef(new Map(readSelectionRevs(objectiveId, machine)));
  const idsKey = candidates.map((candidate) => `${candidate.id}:${candidate.rev}`).join(",");
  // 띠와 같다 — 목록에서 사라진 id 는 초안에서 거두고, rev 가 바뀐 id 는 선택을 풀어 고친 본문을 확인한 뒤 다시 고르게 한다.
  useEffect(() => {
    const openRevs = new Map(idsKey ? idsKey.split(",").map((entry) => { const at = entry.lastIndexOf(":"); return [entry.slice(0, at), Number(entry.slice(at + 1))] as const; }) : []);
    const changed = [...seenRevs.current].some(([id, rev]) => openRevs.has(id) && openRevs.get(id) !== rev);
    pruneSelection(objectiveId, openRevs, machine);
    seenRevs.current = new Map(readSelectionRevs(objectiveId, machine));
    if (changed) setRevised(true);
  }, [objectiveId, idsKey]);
  // 선택이 바뀌면 본 선택도 따라간다 — 위 효과가 먼저 돌아 같은 커밋의 rev 변경을 놓치지 않는다.
  useEffect(() => { seenRevs.current = new Map(readSelectionRevs(objectiveId, machine)); }, [objectiveId, selection]);
  const total = candidates.length;
  const picked = candidates.filter((candidate) => selection.has(candidate.id)).length;
  const submit = async () => {
    if (sending || !selectable) return;
    const live = new Set(candidates.map((candidate) => candidate.id));
    const chosen = [...readSelectionRevs(objectiveId, machine)].filter(([id]) => live.has(id));
    setSending(true);
    setError(null);
    try {
      await post(machine, "/objective/complete", chosen.length === 0
        ? { objectiveId, language }
        : { objectiveId, batchId: newBatchId(), followups: chosen.map(([id, rev]) => ({ id, rev })), language });
      clearSelection(objectiveId, machine);
      sheet.close();
    } catch (failure) {
      setError(bandFailure(t, failure, { message: false, talk: false }));
    } finally { setSending(false); }
  };
  const discard = (candidateId: string) => {
    setError(null);
    void post(machine, "/followup/discard", { objectiveId, candidateId, language }).catch((failure: unknown) => setError(bandFailure(t, failure, { message: false, talk: false })));
  };
  return (
    <BottomSheet sheet={sheet} t={t} title={t("objectives.followup.title")} busy={sending} focusOnOpen
      foot={selectable ? (
        <button type="button" data-press="r3" className="objectives-m-pill2 is-inv" disabled={sending} aria-busy={sending || undefined} onClick={() => void submit()}>
          {t(sending ? "objectives.band.sending" : "objectives.review.complete")}
        </button>
      ) : null}>
      <p className="objectives-m-secnote" aria-live="polite">{selectable ? `${t("objectives.followup.pick")} · ${t("objectives.followup.count", { k: picked, n: total })}` : followupNote(objective, finish, t, total)}</p>
      <div className="objectives-m-followups">
        <FollowupCandidateList
          candidates={candidates}
          selectable={selectable}
          selection={selection}
          t={t}
          idPrefix={`m-${objectiveId}`}
          openId={openId}
          onOpenChange={setOpenId}
          onToggleCheck={(candidateId, checked) => { const rev = candidates.find((candidate) => candidate.id === candidateId)?.rev ?? 1; toggleFollowupSelection(objectiveId, candidateId, checked, rev, machine); setError(null); setRevised(false); }}
          onDiscard={discard}
        />
        <FollowupDiscardedTrace discarded={discardedFollowups(objective)} t={t} />
      </div>
      {revised && !error ? <p className="objectives-m-fault" role="status">{t("objectives.band.reason.followupChanged")}</p> : null}
      {error ? <p className="objectives-m-fault" role="alert">{error}</p>
        : selectable ? <p className="objectives-m-secnote">{picked === 0 ? t("objectives.followup.sendEmpty", { n: total }) : t("objectives.followup.sendSome", { k: picked })}</p>
        : null}
    </BottomSheet>
  );
}

// ── 개시 ──

/** 목표가 속한 Theater 의 호스트가 Objective 을 띄울 수 있는가 — 데스크톱 띠의 launchAvailable 과 같은 값. */
const launchAvailableFor = (objectiveId: string, server: ServerStore | null): boolean =>
  readAllTheaters(server).find((state) => state.objectives.some((objective) => objective.id === objectiveId))?.launchAvailable ?? false;

/**
 * 개시 카드 — 누름 한 번으로 데스크톱 입력창의 「개시」와 같은 `/commander/start` 를 보낸다(덧붙일 말 없이). 막혔으면 단추를 흐리게 두고
 * 그 아래에 이유를 말한다. 보낸 요청이 돌아올 때까지 단추를 잠가 두 번 보내지 않는다. 실패 문구는 띠와 같은 `bandFailure` 다.
 */
function CommenceCard({ objective, commence, t, language, say }: { readonly objective: Objective; readonly commence: NonNullable<ObjectiveActions["commence"]>; readonly t: T; readonly language: ConsoleLocale; readonly say: (text: string) => void }) {
  const machine = useMachine();
  const [busy, setBusy] = useState(false);
  const members = objective.members.length;
  const desc = commence.reason ?? (commence.kind === "resume" ? t("objectives.start.resume")
    : members ? t("objectives.start.members", { count: members }) : objective.missions.length ? t("objectives.start.direct") : t("objectives.band.start.bare"));
  const start = () => {
    if (busy || commence.reason) return;
    setBusy(true);
    void post<{ failed?: readonly { role: string }[] }>(machine, "/commander/start", { objectiveId: objective.id, language })
      .then((result) => {
        const failed = result?.failed ?? [];
        if (failed.length) say(t("objectives.start.failedMembers", { count: failed.length, roles: failed.map((entry) => entry.role).join(", ") }));
      })
      .catch((error: unknown) => say(bandFailure(t, error, { message: false, talk: false })))
      .finally(() => setBusy(false));
  };
  return (
    <section className="objectives-m-card" aria-label={t("objectives.commander.start")}>
      <h3 className="objectives-m-card-label">{t("objectives.commander.title")}</h3>
      <p className="objectives-m-prop-sub">{desc}</p>
      {/* 막힌 동안은 단추 없이 사유만 — 누를 수 없는 넓은 막대가 다음 걸음처럼 서지 않게 한다. */}
      {commence.reason ? null : (
        <button type="button" data-press="r3" className={`objectives-m-pbtn${commence.primary ? " is-approve" : ""} objectives-m-approve-all`} disabled={busy} aria-busy={busy || undefined} onClick={start}>
          {t("objectives.commander.start")}
        </button>
      )}
    </section>
  );
}

/**
 * 후속 목표 — 데스크톱 목표 탭의 「후속 목표」 묶음과 같은 내용이다. 진행 중에는 모인 후보를 읽기만 하고(고르기·폐기는
 * 검토 대기의 시트), 완료 뒤에는 고른 후보의 생성 결과(다시 시도)와 남긴 후보를 보인다. 폰은 접지 않고 펼쳐 둔다.
 */
function FollowupResults({ objective, followupHold, t, language, say, onOpenObjective }: { readonly objective: Objective; readonly followupHold: boolean; readonly t: T; readonly language: ConsoleLocale; readonly say: (text: string) => void; readonly onOpenObjective: (objectiveId: string) => void }) {
  const machine = useMachine();
  const [openId, setOpenId] = useState<string | null>(null);
  const [picks, setPicks] = useState<ReadonlyMap<string, number>>(new Map());
  const [busy, setBusy] = useState(false);
  const [returning, setReturning] = useState(false);
  useEffect(() => { setPicks(new Map()); setReturning(false); }, [objective.id, followupHold]);
  const open = openFollowups(objective);
  const batches = readBatches(objective);
  const history = readHistory(objective);
  if (batches.length === 0 && !history && open.length === 0) return null;
  const collected = objective.done && !followupHold ? [] : open;
  const chosen = open.filter((candidate) => picks.get(candidate.id) === candidate.rev);
  const adopt = async () => {
    if (busy || chosen.length === 0) return;
    setBusy(true);
    try {
      await post(machine, "/followup/adopt", { objectiveId: objective.id, batchId: newBatchId(), followups: chosen.map(({ id, rev }) => ({ id, rev })), language });
      setPicks(new Map());
    } catch (failure) {
      say(bandFailure(t, failure, { message: false, talk: false }));
    } finally { setBusy(false); }
  };
  const discard = (candidateId: string) => {
    void post(machine, "/followup/discard", { objectiveId: objective.id, candidateId, language })
      .catch((failure: unknown) => say(bandFailure(t, failure, { message: false, talk: false })));
  };
  return (
    <section className="objectives-m-followup-results" aria-label={t("objectives.followup.results")}>
      <h2 className="objectives-m-glab">{t("objectives.followup.results")}</h2>
      {collected.length ? <>
        <p className="objectives-m-secnote">{followupHold ? t(chosen.length === 0 ? "objectives.followup.adoptEmpty" : "objectives.followup.adoptSome", { k: chosen.length, n: collected.length }) : t("objectives.followup.collected", { n: collected.length })}</p>
        <div className="objectives-m-followups">
          <FollowupCandidateList
            candidates={collected}
            selectable={followupHold}
            rowDiscard={followupHold}
            selection={followupHold ? new Set(chosen.map((candidate) => candidate.id)) : NO_SELECTION}
            t={t}
            idPrefix={`m-res-${objective.id}`}
            openId={openId}
            onOpenChange={setOpenId}
            onToggleCheck={(candidateId, checked) => {
              if (!followupHold) return;
              const rev = collected.find((candidate) => candidate.id === candidateId)?.rev ?? 1;
              setPicks((current) => {
                const next = new Map(current);
                if (checked) next.set(candidateId, rev);
                else next.delete(candidateId);
                return next;
              });
            }}
            onDiscard={followupHold ? discard : undefined}
          />
          {followupHold ? <FollowupDiscardedTrace discarded={discardedFollowups(objective)} t={t} /> : null}
        </div>
        {followupHold ? (
          <div className="objectives-m-prop-acts" data-person-only="">
            <button type="button" data-press="r3" className="objectives-m-pbtn" disabled={busy} onClick={() => setReturning((current) => !current)}>{t("objectives.decision.giveBack")}</button>
            <button type="button" data-press="r3" className="objectives-m-pbtn is-approve" disabled={busy || chosen.length === 0} aria-busy={busy || undefined} onClick={() => void adopt()}>{t("objectives.followup.adopt")}</button>
          </div>
        ) : null}
        {followupHold && returning ? <ReturnHoldForm objectiveId={objective.id} target="followup" t={t} say={say} onClose={() => setReturning(false)} /> : null}
      </> : null}
      <FollowupBatchResults
        batches={batches}
        leftover={objective.done && !followupHold ? open : []}
        historyTotal={history}
        language={language === "ko" ? "ko" : "en"}
        t={t}
        onRetry={(batchId, candidateId) => { void post(machine, "/followup/retry", { objectiveId: objective.id, batchId, candidateId, language }).catch((error: unknown) => say(bandFailure(t, error, { message: false, talk: false }))); }}
        onOpenObjective={onOpenObjective}
      />
    </section>
  );
}
const NO_SELECTION: ReadonlySet<string> = new Set();

// ── 지휘관·구성원 ──

/** 거절 코드 → 토스트 한 줄. 전환 사유는 사람의 말로, 지휘관이 일하는 중이면 그 사정으로. */
const launchFailure = (t: T, error: unknown): string => {
  const code = error instanceof Error ? error.message : "unknown";
  return code === "objective_busy" ? t("objectives.toast.busy") : hasLaunchReason(code) ? launchReason(t, code) : t("objectives.toast.failed", { code });
};

/** 행의 예외 줄 — 이번 턴 뒤 예약, 바꾸지 못한 예약. 지휘관과 구성원이 같은 형식을 쓴다. 없으면 null. */
function nextModelNote(next: ObjectiveMember["next"], rows: ReturnType<typeof useLaunchRows>, t: T): { readonly text: string; readonly failed: boolean } | null {
  if (!next) return null;
  const labels = { auto: t("objectives.commander.effortAuto"), fallback: t("objectives.launch.default") };
  if (!next.failed) {
    const words = launchedWords(rows, next.model, next.effort, labels).words;
    return { text: `${t("objectives.members.next.whenTurn")} → ${words.model} · ${words.effort}`, failed: false };
  }
  return { text: t("objectives.members.next.failedBody", { model: launchedWords(rows, next.model, next.effort, labels).title, reason: launchReason(t, next.failed) }), failed: true };
}

/** 구성원 행의 예외 줄 — 세션이 살아 있을 때만. */
const memberNote = (member: ObjectiveMember, state: string, rows: ReturnType<typeof useLaunchRows>, t: T) =>
  member.sessionName !== null && state !== "closed" ? nextModelNote(member.next, rows, t) : null;

interface CrewActions {
  readonly send: (path: string, body: Record<string, unknown>) => Promise<{ objective?: Objective } | undefined>;
  readonly fail: (error: unknown) => void;
  readonly memberState: (member: ObjectiveMember) => string;
}

function useCrewActions(objective: Objective | null, objectiveRecords: ObjectiveIndex, t: T, machine: ServerStore | null, language: ConsoleLocale, say: (text: string) => void): CrewActions {
  const objectiveId = objective?.id ?? "";
  const send = (path: string, body: Record<string, unknown>) => post<{ objective?: Objective }>(machine, path, { objectiveId, ...body, language });
  const fail = (error: unknown) => say(launchFailure(t, error));
  const memberState = (member: ObjectiveMember) => (member.sessionName !== null ? activityOf(objectiveRecords, member.id) : "closed");
  return { send, fail, memberState };
}

/**
 * 한 사람의 행 안 조작부 — 세션이 있으면 첫 조작부가 「세션 열기」(›)다. 호스트 모바일 행은 <label>이라 행 어디를 눌러도 첫 조작부가
 * 대신 눌리므로 행 탭 = 세션 열기이고, 값 칩(단추)을 직접 누르면 칩만 눌려 좌표 시트가 선다. 세션이 없으면 첫 조작부가 칩이라 행 탭 = 시트다.
 * 잠긴 값은 단추가 아니라 자물쇠 + 값 글자이고, 잠긴 사유는 보이는 문장 대신 보조기술용 설명으로만 둔다.
 */
function CrewControls({ open, role, locked, lockedNote, note, t, children }: { readonly open: (() => void) | null; readonly role: string; readonly locked: boolean; readonly lockedNote?: string; readonly note: { readonly text: string; readonly failed: boolean } | null; readonly t: T; readonly children: ReactNode }) {
  return (
    <>
      {open ? (
        <button type="button" className="objectives-m-open" aria-label={t("objectives.decision.openSession", { role })} onClick={open}>
          <Chevron open={false} />
        </button>
      ) : null}
      {/* 좌표 시트(스크림)는 DOM 으로도 이 행 <label> 안에 그려진다 — 시트 안·바깥 탭이 label 활성화로 › 를 눌러 세션을 열지 않게 그 기본 동작만 막는다. */}
      <span className={`objectives-m-val${locked ? " is-locked" : ""}`} onClickCapture={(event) => { if (event.target instanceof Element && event.target.closest(".mobile-choice-scrim")) event.preventDefault(); }}>
        {locked ? <LockIcon /> : null}
        {children}
        {lockedNote ? <span className="objectives-m-sr">{lockedNote}</span> : null}
      </span>
      {note ? <span className={`objectives-m-note-line${note.failed ? " is-failed" : ""}`}>{note.text}</span> : null}
    </>
  );
}

/**
 * 지휘관·구성원 — 호스트의 모바일 설정 묶음 한 장이 세션 진입과 모델·강도를 함께 진다. 행(글리프 · 이름 · 배지 / 세션 제목 / 값 칩 /
 * 예외 줄 · ›)을 누르면 그 세션이 열리고, 값 칩을 누르면 공유 선택기가 좌표 시트로 선다. 모델과 강도를 차례로 골라도 시트가 닫힐 때 한 번만
 * 저장한다(데스크톱 메뉴와 같은 확정 규칙). 세션 판정은 지휘관 = Objective 이
 * 있거나 개시함, 구성원 = 세션 이름이 있음이다. 지휘관은 데스크톱과 같이 개시 전에만 바꾼다.
 */
function activityToMongleFace(state: string): MongleState {
  if (state === "running") return "running";
  if (state === "awaiting") return "awaiting";
  if (state === "ended") return "ended";
  return "idle";
}

function CrewSection({ objective, objectiveRecords, t, crew, onOpenSession }: { readonly objective: Objective; readonly objectiveRecords: ObjectiveIndex; readonly t: T; readonly crew: CrewActions; readonly onOpenSession: (targetId: string) => void }) {
  const coreT = useCoreT();
  const rows = useLaunchRows();
  const touchable = !objective.done;
  const commanderObjective = objectiveRecords.get(objective.id);
  const commanderState = ownActivityOf(objectiveRecords, objective.id);
  const commanderHasSession = objective.commander.started || objective.hasSession === true;
  const commanderSession = !!commanderObjective || commanderHasSession;
  // 지휘관 제목이 목표 제목과 같으면 상단 막대가 이미 말한다.
  const commanderTitle = commanderObjective && commanderObjective.title !== objective.title ? commanderObjective.title : undefined;
  const commanderWord = commanderState === "closed" ? null : conversationStateWord(activityToMongleFace(commanderState), coreT);
  const patchMember = (member: ObjectiveMember, launch: MemberLaunchChoice) => { crew.send("/member/patch", { memberId: member.id, patch: { launch } }).catch(crew.fail); };
  return (
    <SettingsCard title={t("objectives.mobile.crew")}>
      <SettingsRow label={t("objectives.commander.title")} icon={<CommanderMark objective={objective} objectiveRecords={objectiveRecords} />}
        {...(commanderWord ? { badge: <span className="objectives-m-badge">{commanderWord}</span> } : {})}
        {...(commanderTitle ? { hint: commanderTitle } : {})}>
        <CrewControls open={commanderSession ? () => onOpenSession(objective.id) : null} role={t("objectives.commander.title")} locked={!touchable} note={commanderHasSession ? nextModelNote(objective.commander.next ?? null, rows, t) : null} t={t}>
          {commanderHasSession ? <CommanderLaunchControl t={t} commander={objective.commander} state={commanderState} rows={rows} touchable={touchable}
            onPick={(next) => { crew.send("/objective/patch", { patch: { launch: next } }).catch(crew.fail); }} /> : null}
        </CrewControls>
      </SettingsRow>
      {objective.members.map((member) => {
        const state = crew.memberState(member);
        const badge = memberStatus(member, state, objective, t);
        const badgeText = badge.status || state === "closed" ? badge.text : conversationStateWord(activityToMongleFace(state), coreT);
        const session = member.sessionName !== null;
        const rawTitle = session ? objectiveRecords.get(member.id)?.title ?? member.sessionName ?? undefined : undefined;
        // 내부 세션 ID가 역할 이름 아래 보조 줄로 노출되지 않게 걸러낸다.
        const title = rawTitle && rawTitle !== member.role && rawTitle !== member.sessionName && !member.id.startsWith(rawTitle) ? rawTitle : undefined;
        return (
          <SettingsRow key={member.id} label={member.role} icon={<MemberMark objective={objective} member={member} objectiveRecords={objectiveRecords} />}
            badge={<span className={`objectives-m-badge${badge.status === "failed" ? " is-failed" : ""}`}>{badgeText}</span>}
            {...(title ? { hint: title } : {})}>
            <CrewControls open={session ? () => onOpenSession(member.id) : null} role={member.role} locked={!touchable} note={memberNote(member, state, rows, t)} t={t}>
              <MemberLaunchControl t={t} objective={objective} member={member} state={state} rows={rows} touchable={touchable}
                onPickLaunched={(launch) => patchMember(member, launch)}
                onPatchLaunch={(launch) => patchMember(member, launch)}
                onClearLaunch={() => { crew.send("/member/patch", { memberId: member.id, patch: { launch: null } }).catch(crew.fail); }} />
            </CrewControls>
          </SettingsRow>
        );
      })}
    </SettingsCard>
  );
}

/**
 * 브리핑(3줄 접힘)과 달성 기준 막대. 접힌 글이 넘칠 때만 「더 보기」가 선다.
 * 첨부는 데스크톱과 같은 썸네일 띠를 본문 위에 세우고, 누르면 같은 결과물 창의 「브리핑」 모드로 연다.
 * 지우기도 데스크톱과 같은 뜻이다(끝나지 않은 목표에서만). 폰에는 붙이는 입구를 두지 않는다.
 */
function BriefCard({ objective, t, language, say }: { readonly objective: Objective; readonly t: T; readonly language: ConsoleLocale; readonly say: (text: string) => void }) {
  const machine = useMachine();
  const openBriefLink = useObjectiveBriefOpenLink();
  const [open, setOpen] = useState(false);
  const [clamped, setClamped] = useState(true);
  const [overflows, setOverflows] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const collapsedHeightRef = useRef<number | null>(null);
  const animTimerRef = useRef<number | null>(null);
  const brief = objective.note.trim();

  useLayoutEffect(() => {
    const element = textRef.current;
    if (!element || !clamped) return;
    const clientH = element.clientHeight;
    if (clientH > 0) collapsedHeightRef.current = clientH;
    setOverflows(element.scrollHeight > clientH + 1);
  }, [brief, clamped]);

  useEffect(() => () => {
    if (animTimerRef.current !== null) window.clearTimeout(animTimerRef.current);
  }, []);

  const toggleBrief = useCallback(() => {
    const nextOpen = !open;
    const wrap = wrapRef.current;
    const text = textRef.current;
    if (animTimerRef.current !== null) {
      window.clearTimeout(animTimerRef.current);
      animTimerRef.current = null;
    }
    if (!wrap || !text || isMobileReducedMotion()) {
      if (wrap) { wrap.style.height = ""; wrap.style.transition = ""; }
      setOpen(nextOpen);
      setClamped(!nextOpen);
      return;
    }
    const startHeight = wrap.getBoundingClientRect().height;
    if (nextOpen) {
      if (clamped && startHeight > 0) collapsedHeightRef.current = startHeight;
      setOpen(true);
      setClamped(false);
      wrap.style.transition = "none";
      wrap.style.height = `${startHeight}px`;
      requestAnimationFrame(() => {
        const endHeight = text.scrollHeight;
        wrap.style.transition = "";
        wrap.style.height = `${endHeight}px`;
        animTimerRef.current = window.setTimeout(() => {
          animTimerRef.current = null;
          wrap.style.height = "";
        }, 250);
      });
    } else {
      const targetHeight = collapsedHeightRef.current ?? Math.min(startHeight, 66);
      setOpen(false);
      wrap.style.transition = "none";
      wrap.style.height = `${startHeight}px`;
      void wrap.offsetHeight;
      requestAnimationFrame(() => {
        wrap.style.transition = "";
        wrap.style.height = `${targetHeight}px`;
        animTimerRef.current = window.setTimeout(() => {
          animTimerRef.current = null;
          setClamped(true);
          wrap.style.height = "";
        }, 250);
      });
    }
  }, [clamped, open]);

  const attached = objective.attachments.length > 0;
  if (!brief && !attached) return null;
  return (
    <section className="objectives-m-card objectives-m-brief-sec" aria-label={t("objectives.objective.memo")}>
      <h3 className="objectives-m-card-label">{t("objectives.objective.memo")}</h3>
      <NoteAttachments objective={objective} t={t} touchable={!objective.done}
        onRemove={(attachment) => { void post(machine, "/attachment/remove", { objectiveId: objective.id, attachmentId: attachment.id, language }).catch((error: unknown) => say(bandFailure(t, error, { message: false, talk: false }))); }} />
      {brief ? (
        <>
          <div ref={wrapRef} className="objectives-m-brief-wrap">
            <BriefMarkdown ref={textRef} text={brief} className={`objectives-m-brief${clamped ? " is-clamped" : ""}`} onOpenLink={openBriefLink} />
          </div>
          {overflows || open ? (
            <button type="button" data-press="r1" className={`objectives-m-more${open ? " is-open" : ""}`} aria-expanded={open} onClick={toggleBrief}>
              <span>{t(open ? "objectives.mobile.brief.less" : "objectives.mobile.brief.more")}</span>
              <span className="objectives-m-more-ic" aria-hidden="true"><Chevron open size={14} /></span>
            </button>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

/** 사람이 답할 차례인 목표의 맨 위 — 사령관이 넘긴 이유·돌려준 알림·지휘관 보고를 먼저 읽고 위의 단추로 답한다. */
function ReviewCard({ objective, commodoreName, t }: { readonly objective: Objective; readonly commodoreName: string | null; readonly t: T }) {
  const holds = livePersonHolds(objective);
  const returned = !objective.removed && !objective.archived
    ? (objective.personHolds ?? []).filter((hold) => hold.settled?.outcome === "returned"
      && heldItemStands(objective, { target: hold.target, ...(hold.requestId ? { requestId: hold.requestId } : {}) }))
    : [];
  if (holds.length === 0 && returned.length === 0 && !(objective.awaitingReview && !objective.done)) return null;
  const { report } = reviewInfo(objective);
  const summary = report?.summary ?? [];
  // 보고와 같은 말로 넘겼으면 한 번만 보인다.
  const reasons = holds.flatMap((hold) => hold.reason && !summary.includes(hold.reason) ? [hold.reason] : []);
  return <>
    {returned.map((hold) => {
      const reason = hold.settled?.annotation?.trim();
      const label = !commodoreName || commodoreName === t("objectives.actor.commodore")
        ? t("objectives.review.returned")
        : t("objectives.review.returnedNamed", { name: commodoreName });
      return (
        <section key={hold.target} className="objectives-m-card" role="status">
          <h3 className="objectives-m-card-label">{label}</h3>
          <p className="objectives-m-prop-sub">{reason || t("objectives.review.noReason")}</p>
        </section>
      );
    })}
    {reasons.length > 0 ? (
      <section className="objectives-m-card" aria-label={t("objectives.mobile.review.reason")}>
        <h3 className="objectives-m-card-label">{t("objectives.mobile.review.reason")}</h3>
        {reasons.map((reason, index) => <p key={index} className="objectives-m-brief"><LinkText text={reason} /></p>)}
      </section>
    ) : null}
    {summary.length > 0 ? (
      <section className="objectives-m-card" aria-label={t("objectives.mobile.review.report")}>
        <h3 className="objectives-m-card-label">{t("objectives.mobile.review.report")}</h3>
        {summary.map((line, index) => <p key={index} className="objectives-m-brief"><LinkText text={line} /></p>)}
      </section>
    ) : null}
    {reasons.length === 0 && summary.length === 0 && returned.length === 0 ? <p className="objectives-m-secnote">{t("objectives.mobile.review.empty")}</p> : null}
  </>;
}

/** 달성 기준 목록 — 충족 여부와 근거를 묶음 행 카드로 보여 준다. */
function CriteriaCard({ objective, t }: { readonly objective: Objective; readonly t: T }) {
  const total = objective.criteria.length;
  if (total === 0) return null;
  const met = criteriaMet(objective);
  const doneCriteria = met >= total;
  return (
    <section className="objectives-m-section" aria-label={t("objectives.criteria.title")}>
      <h2 className="objectives-m-glab">
        <span>{t("objectives.criteria.title")}</span>
        <span className="objectives-m-glab-count">{t("objectives.criteria.count", { met, total })}</span>
      </h2>
      <div className="objectives-m-meter" role="meter" aria-valuemin={0} aria-valuemax={total} aria-valuenow={met} aria-label={t("objectives.criteria.title")}><i className={doneCriteria ? "is-done" : undefined} style={{ width: `${(met / total) * 100}%` }} /></div>
      <div className="objectives-m-grp">
        {objective.criteria.map((criterion) => {
          const isMet = criterion.met !== undefined;
          const evidence = criterion.met?.trim();
          return (
            <div key={criterion.id} className={`objectives-m-row is-criterion${isMet ? " is-done" : ""}`}>
              <span className={`objectives-m-crit-ic${isMet ? " is-met" : ""}`} aria-label={t(isMet ? "objectives.criteria.met" : "objectives.criteria.unchecked")}>
                {isMet ? <CheckIcon size={16} /> : <span className="objectives-m-crit-ring" aria-hidden="true" />}
              </span>
              <span className="objectives-m-tx">
                <LinkText text={criterion.text} />
                {evidence ? <span className="objectives-m-detail">{t("objectives.criteria.evidence", { evidence })}</span> : null}
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** 증거·공유 폴더 행의 56×42 썸네일 또는 톤 아이콘 타일 — 이미지 로드 실패 시 아이콘 폴백으로 안전하게 전환한다. */
function ArtifactThumb({ src, fallback }: { readonly src: string | null; readonly fallback: ReactNode }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); }, [src]);
  if (src && !failed) {
    return (
      <span className="objectives-m-art-thumb" aria-hidden="true">
        <img src={src} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setFailed(true)} />
      </span>
    );
  }
  return <span className="objectives-m-art-tile" aria-hidden="true">{fallback}</span>;
}

/** 증거·공유 폴더(`shared/`) 실제 열람 묶음 — 목표 탭에서 각 결과물·공유 파일을 한 번 눌러 뷰어로 연다. */
function ArtifactsSection({ objective, sharedEntries, sharedOrdered, sharedFailed, sharedTruncated, t }: {
  readonly objective: Objective;
  readonly sharedEntries: readonly SharedFolderEntry[];
  readonly sharedOrdered: readonly SharedFolderEntry[];
  readonly sharedFailed: boolean;
  readonly sharedTruncated: boolean;
  readonly t: T;
}) {
  const machine = useMachine();
  const resolveMedia = (path: string) => machine?.mediaUrl(path) ?? path;
  const videos = objective.criteria.flatMap((criterion) => criterion.seal?.videos ?? []);
  const totalResults = objective.results.length + videos.length;
  const hasResults = totalResults > 0;
  const hasShared = sharedOrdered.length > 0 || sharedFailed;
  if (!hasResults && !hasShared) return <p className="objectives-m-secnote">{t("objectives.results.window.empty")}</p>;
  return (
    <>
      {hasResults ? (
        <section className="objectives-m-section" aria-label={t("objectives.results.title")}>
          <h2 className="objectives-m-glab">
            <span>{t("objectives.results.title")}</span>
            <span className="objectives-m-glab-count">{totalResults}</span>
          </h2>
          <div className="objectives-m-grp">
            {objective.results.map((entry) => {
              const prRef = entry.kind === "pr" ? `${entry.owner}/${entry.repo} #${entry.number}` : "";
              const title = entry.label ?? (entry.kind === "evidence" ? entry.name : entry.kind === "pr" ? entry.observation.title ?? prRef : t("objectives.results.artifact.untitled"));
              const sub = entry.kind === "evidence"
                ? (entry.label ? entry.name : "")
                : entry.kind === "pr"
                  ? (title === prRef ? t(`objectives.results.pr.${entry.observation.state}`) : `${prRef} · ${t(`objectives.results.pr.${entry.observation.state}`)}`)
                  : (entry.note ?? entry.url);
              const isImage = entry.kind === "evidence" && entry.mediaType !== "text/plain";
              const thumbSrc = isImage ? resolveMedia(resultFileUrl(objective.id, entry)) : null;
              return (
                <button key={entry.id} type="button" data-press="r2" className="objectives-m-row is-nav is-artifact" onClick={(event) => openResultViewer(objective.id, entry.id, event.currentTarget, { server: machine })}>
                  <ArtifactThumb src={thumbSrc} fallback={isImage ? <ImageIcon /> : <ResultsIcon />} />
                  <span className="objectives-m-tx">
                    <span className="objectives-m-row-title">{title}</span>
                    {sub ? <span className="objectives-m-detail">{sub}</span> : null}
                  </span>
                  <span className="objectives-m-prow-caret"><Chevron open={false} size={18} /></span>
                </button>
              );
            })}
            {videos.map((video) => (
              <button key={video.id} type="button" data-press="r2" className="objectives-m-row is-nav is-artifact" onClick={(event) => openResultViewer(objective.id, video.id, event.currentTarget, { server: machine })}>
                <ArtifactThumb src={null} fallback={<VideoIcon />} />
                <span className="objectives-m-tx">
                  <span className="objectives-m-row-title">{video.label ?? video.name}</span>
                  {video.label ? <span className="objectives-m-detail">{video.name}</span> : null}
                </span>
                <span className="objectives-m-prow-caret"><Chevron open={false} size={18} /></span>
              </button>
            ))}
          </div>
        </section>
      ) : null}
      {hasShared ? (
        <section className="objectives-m-section" aria-label={t("objectives.shared.title")}>
          <h2 className="objectives-m-glab">
            <span>{t("objectives.shared.title")}</span>
            {sharedOrdered.length > 0 ? <span className="objectives-m-glab-count">{sharedOrdered.length}</span> : null}
          </h2>
          {sharedFailed && sharedOrdered.length === 0 ? (
            <div className="objectives-m-grp">
              <div className="objectives-m-row is-mission"><span className="objectives-m-detail">{t("objectives.shared.failed")}</span></div>
            </div>
          ) : (
            <div className="objectives-m-grp">
              {sharedOrdered.map((entry) => {
                const slash = entry.path.lastIndexOf("/");
                const name = slash >= 0 ? entry.path.slice(slash + 1) : entry.path;
                const dir = slash > 0 ? entry.path.slice(0, slash) : "";
                const isImage = entry.kind === "image";
                const thumbSrc = isImage ? resolveMedia(sharedFileUrl(objective.id, entry.path)) : null;
                const body = <>
                  <ArtifactThumb src={thumbSrc} fallback={isImage ? <ImageIcon /> : <ResultsIcon />} />
                  <span className="objectives-m-tx">
                    <span className="objectives-m-row-title">{name}</span>
                    {dir ? <span className="objectives-m-detail is-mono">{dir}</span> : null}
                  </span>
                </>;
                if (!sharedFolderPreviewable(entry)) return (
                  <a key={entry.path} data-press="r2" className="objectives-m-row is-artifact" href={resolveMedia(sharedFileUrl(objective.id, entry.path, true))} download>
                    {body}
                    <span className="objectives-m-detail">{t("objectives.shared.download")}</span>
                  </a>
                );
                return (
                  <button key={entry.path} type="button" data-press="r2" className="objectives-m-row is-nav is-artifact" aria-label={t("objectives.shared.openAria", { name: entry.path })} onClick={(event) => openSharedFolderViewer(objective.id, sharedEntries, entry.path, event.currentTarget, { server: machine })}>
                    {body}
                    <span className="objectives-m-prow-caret"><Chevron open={false} size={18} /></span>
                  </button>
                );
              })}
            </div>
          )}
          {sharedTruncated ? <p className="objectives-m-secnote">{t("objectives.shared.truncated")}</p> : null}
        </section>
      ) : null}
    </>
  );
}

// ── 달성 기준 제안 ──

/**
 * 지휘관의 달성 기준 제안 — 줄마다 거절·승인, 2건 이상이면 「모두 승인」. 제안이 남아 있으면 서버가 개시·스티어링을
 * `criteria_pending`으로 거부하므로, 폰에서도 이 카드로 풀 수 있어야 한다. 데스크톱 `ProposalRow`와 같은 경로(/criterion/*)이고
 * 어노테이션·기준 직접 편집은 데스크톱 목표 팝업에서, 「다시 구상」은 대화 입력창에서 한다.
 */
function ProposalsCard({ objective, criteriaHold, t, language, say }: { readonly objective: Objective; readonly criteriaHold: boolean; readonly t: T; readonly language: ConsoleLocale; readonly say: (text: string) => void }) {
  const machine = useMachine();
  // 보낸 요청이 돌아올 때까지 모든 단추를 잠근다 — 두 번 눌러 이미 처리된 제안에 다시 보내지 않게.
  const [busy, setBusy] = useState(false);
  const [returning, setReturning] = useState(false);
  useEffect(() => { if (!criteriaHold) setReturning(false); }, [criteriaHold]);
  const proposals = objective.criteriaProposals;
  if (proposals.length === 0) return null;
  const touchable = !objective.done;
  const send = (path: "/criterion/approve" | "/criterion/reject" | "/criterion/approve-all", proposalId?: string) => {
    setBusy(true);
    void post(machine, path, { objectiveId: objective.id, ...(proposalId ? { proposalId } : {}), language })
      .catch((error: unknown) => say(launchFailure(t, error)))
      .finally(() => setBusy(false));
  };
  return (
    <section className="objectives-m-card objectives-m-props" data-person-only="" aria-label={t("objectives.criteria.title")}>
      <h3 className="objectives-m-card-label">{t("objectives.criteria.pending", { count: proposals.length })}</h3>
      {proposals.map((proposal) => {
        const index = proposal.target ? objective.criteria.findIndex((criterion) => criterion.id === proposal.target) : -1;
        const target = index >= 0 ? objective.criteria[index]! : null;
        const n = index + 1;
        const label = proposal.kind === "add" ? t("objectives.proposal.add") : t(proposal.kind === "revise" ? "objectives.proposal.revise" : proposal.kind === "recheck" ? "objectives.proposal.recheck" : "objectives.proposal.retire", { n });
        return (
          <div key={proposal.id} className="objectives-m-prop" role="group" aria-label={label}>
            <p className="objectives-m-prop-kind">{label}</p>
            {proposal.kind === "revise" && target ? <del className="objectives-m-prop-tx is-old"><LinkText text={target.text} /></del> : null}
            {proposal.kind === "retire" ? <del className="objectives-m-prop-tx"><LinkText text={target?.text ?? ""} /></del>
              : proposal.kind === "recheck" ? <p className="objectives-m-prop-tx"><LinkText text={target?.text ?? ""} /></p>
              : <p className="objectives-m-prop-tx"><LinkText text={proposal.text ?? ""} /></p>}
            {proposal.reason && (proposal.kind === "retire" || proposal.kind === "recheck") ? <p className="objectives-m-prop-sub"><LinkText text={t("objectives.proposal.reason", { reason: proposal.reason })} /></p> : null}
            {proposal.kind === "recheck" ? <p className="objectives-m-prop-sub">{t("objectives.proposal.recheckHint")}</p> : null}
            {touchable ? (
              <div className="objectives-m-prop-acts">
                <button type="button" data-press="r3" className="objectives-m-pbtn is-reject" disabled={busy} onClick={() => send("/criterion/reject", proposal.id)}>{t("objectives.proposal.reject")}</button>
                <button type="button" data-press="r3" className="objectives-m-pbtn is-approve" disabled={busy} onClick={() => send("/criterion/approve", proposal.id)}>{t("objectives.proposal.approve")}</button>
              </div>
            ) : null}
          </div>
        );
      })}
      {touchable && proposals.length > 1 ? (
        <button type="button" data-press="r3" className="objectives-m-pbtn is-approve objectives-m-approve-all" disabled={busy} onClick={() => send("/criterion/approve-all")}>{t("objectives.criteria.approveAll")}</button>
      ) : null}
      {touchable && criteriaHold ? (
        returning
          ? <ReturnHoldForm objectiveId={objective.id} target="criteria" t={t} say={say} onClose={() => setReturning(false)} />
          : <button type="button" data-press="r3" className="objectives-m-pbtn objectives-m-approve-all" disabled={busy} onClick={() => setReturning(true)}>{t("objectives.decision.giveBack")}</button>
      ) : null}
    </section>
  );
}

/** 보낸 답 — 고른 것은 「 · 」로 잇고, 직접 쓴 말은 다음 줄에 그대로. 「결정 안 함」으로 닫힌 건은 그 문구 하나로 선다. */
const answerText = (decision: Decision, declinedText: string): string => {
  if (decision.declined === true) return declinedText;
  const picked = decision.question.options.filter((option) => decision.answer.selectedOptionIds.includes(option.id)).map((option) => option.label);
  return [picked.join(" · "), decision.answer.text.trim()].filter((part) => part.length > 0).join("\n");
};

/** 목표 탭 맨 아래의 결정 내역 — 사령관의 결정과 기존 답이, 최근 것이 위. 보낸 답 카드와 같은 문법(질문 → 답)이다. 답이 없으면 서지 않는다. */
function DecisionHistory({ objective, t }: { readonly objective: Objective; readonly t: T }) {
  if (objective.decisions.length === 0) return null;
  return (
    <section className="objectives-m-section" aria-label={t("objectives.decisions.title")}>
      <h2 className="objectives-m-glab">{t("objectives.decisions.title")}</h2>
      <div className="objectives-m-ucard">
        {[...objective.decisions].reverse().map((decision) => (
          <p key={decision.id} className="objectives-m-ucard-p"><LinkText text={decision.question.text} /><br /><span className="objectives-m-answer">→ {answerText(decision, t("objectives.decisions.declined"))}</span></p>
        ))}
      </div>
    </section>
  );
}

// ── 하단 시트 ──

interface SheetControl {
  readonly close: () => void;
  readonly dismissImmediate: () => void;
  readonly closing: boolean;
  readonly dragging: boolean;
  readonly drag: number;
  readonly scrimOpacity: number | null;
  readonly handle: {
    readonly onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
    readonly onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
    readonly onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
    readonly onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => void;
  };
}

/** 하단 시트의 닫기 — ×·스크림·Escape·손잡이/머리 끌어내리기가 현재 위치에서 점프 없이 닫힘 애니메이션을 거친 뒤 onClose 를 부른다. */
function useBottomSheet(onClose: () => void): SheetControl {
  const [closing, setClosing] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [drag, setDrag] = useState(0);
  const [scrimOpacity, setScrimOpacity] = useState<number | null>(null);
  const dragStart = useRef<{
    pointerId: number;
    y: number;
    lastY: number;
    lastTime: number;
    velocity: number;
    moved: boolean;
    height: number;
  } | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => () => {
    if (closeTimerRef.current !== null) clearTimeout(closeTimerRef.current);
  }, []);
  const close = useCallback(() => {
    if (closing) return;
    setDragging(false);
    setDrag(0);
    setScrimOpacity(null);
    setClosing(true);
    const delay = isMobileReducedMotion() ? MOBILE_MOTION_MS.reducedFade : SHEET_CLOSE_MS;
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      onCloseRef.current();
    }, delay);
  }, [closing]);
  const dismissImmediate = useCallback(() => {
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    onCloseRef.current();
  }, []);
  // 손잡이·머리에서 끌어내리기 — 임계값(거리 또는 속도)을 넘으면 현재 위치에서 곧장 100%로 이어 닫고, 미만이면 0px로 부드럽게 복귀한다.
  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = dragStart.current;
    dragStart.current = null;
    if (!start || start.pointerId !== event.pointerId) return;
    const dy = Math.max(0, event.clientY - start.y);
    if (start.moved && (dy > SHEET_DISMISS_PX || (dy > 24 && start.velocity > SHEET_FLICK_VELOCITY))) {
      close();
      return;
    }
    setDragging(false);
    setDrag(0);
    setScrimOpacity(null);
  };
  return {
    close,
    dismissImmediate,
    closing,
    dragging,
    drag,
    scrimOpacity,
    handle: {
      onPointerDown: (event) => {
        if (closing) return;
        if (event.currentTarget.classList.contains("objectives-m-sheet-head")
          && event.target instanceof Element
          && event.target.closest("button, a, input, textarea, select") !== null) {
          return;
        }
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* ignore */ }
        const sheetEl = event.currentTarget.closest<HTMLElement>(".objectives-m-sheet");
        dragStart.current = {
          pointerId: event.pointerId,
          y: event.clientY,
          lastY: event.clientY,
          lastTime: performance.now(),
          velocity: 0,
          moved: false,
          height: Math.max(180, sheetEl?.offsetHeight ?? 420),
        };
      },
      onPointerMove: (event) => {
        const start = dragStart.current;
        if (!start || start.pointerId !== event.pointerId) return;
        const dy = event.clientY - start.y;
        if (!start.moved && Math.abs(dy) < SHEET_DRAG_SLOP_PX) return;
        start.moved = true;
        const now = performance.now();
        const dt = now - start.lastTime;
        if (dt > 0) {
          const instant = (event.clientY - start.lastY) / dt;
          start.velocity = start.velocity * 0.4 + instant * 0.6;
          start.lastY = event.clientY;
          start.lastTime = now;
        }
        const offset = Math.max(0, dy);
        setDragging(true);
        setDrag(offset);
        setScrimOpacity(Math.max(0, Math.min(1, 1 - offset / start.height)));
      },
      onPointerUp,
      onPointerCancel: onPointerUp,
    },
  };
}

/**
 * 하단 시트 틀 — 스크림 + 손잡이 + 제목·× + 본문(스크롤) + 바닥 단추 줄. focusOnOpen 이면 열릴 때 포커스를 대화상자로 옮긴다 —
 * 키보드·보조기기로 연 사람의 포커스가 배경에 남지 않게. 입력칸에 직접 포커스를 주는 시트(메시지)는 넘기지 않는다.
 */
function BottomSheet({ sheet, t, title, busy, focusOnOpen, children, foot }: { readonly sheet: SheetControl; readonly t: T; readonly title: string; readonly busy?: boolean; readonly focusOnOpen?: boolean; readonly children: ReactNode; readonly foot: ReactNode }) {
  const layerId = usePopupLayerId();
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (focusOnOpen) dialogRef.current?.focus({ preventScroll: true }); }, [focusOnOpen]);
  useMobileOverlayBack(!sheet.closing, sheet.close);
  usePopupDismiss({
    open: !sheet.closing,
    layerId,
    surfaceRef: dialogRef,
    dismissOnOutsidePointer: false,
    dismissOnEscape: true,
    onDismiss: (reason) => {
      if (reason === "escape") sheet.close();
      else sheet.dismissImmediate();
    },
  });
  return (
    <PopupPortal open layerId={layerId} mode="modal" blocking>
      <div className={`objectives-m-sheet-layer${sheet.closing ? " is-closing" : ""}`}>
        <div
          className="objectives-m-scrim"
          style={sheet.dragging && sheet.scrimOpacity !== null ? { opacity: sheet.scrimOpacity, transition: "none", animation: "none" } : undefined}
          onClick={sheet.close}
        />
        <div
          ref={dialogRef}
          tabIndex={focusOnOpen ? -1 : undefined}
          className={`objectives-m-sheet${sheet.dragging ? " is-dragging" : ""}`}
          role="dialog"
          aria-modal="true"
          aria-label={title}
          aria-busy={busy || undefined}
          style={sheet.dragging ? { transform: `translateY(${sheet.drag}px)` } : undefined}
        >
          <div className="objectives-m-sheet-handle" {...sheet.handle}><i /></div>
          <div className="objectives-m-sheet-head" {...sheet.handle}>
            <h2>{title}</h2>
            <button type="button" data-press="r1" className="objectives-m-sheet-x" aria-label={t("objectives.detail.close")} onClick={sheet.close}><CloseIcon /></button>
          </div>
          <div className="objectives-m-sheet-body">{children}</div>
          <div className="objectives-m-sheet-ft">{foot}</div>
        </div>
      </div>
    </PopupPortal>
  );
}

// ── 메시지 시트 ──

const HOW_KEYS: Readonly<Record<string, ObjectiveMessageKey>> = {
  running: "objectives.band.message.how.working",
  background: "objectives.band.message.how.working",
  ended: "objectives.band.message.how.dormant",
  awaiting: "objectives.band.message.how.awaiting",
};

/**
 * 「범위 넓히기」 하단 시트 — 한마디(필수)를 받아 `/objective/extend`로 보낸다. 보드 띠의 범위 넓히기와 같은 길이라, 사령관이 넘긴 검토면
 * 그 넘김이 「사람이 답함」으로 끝나고 새 계획 회차가 열린다. 실패하면 시트가 열린 채 사유를 말하고 글은 남는다.
 */
function ExtendSheet({ t, objectiveId, language, say, draft, onDraftChange, onClose }: {
  readonly t: T;
  readonly objectiveId: string;
  readonly language: ConsoleLocale;
  readonly say: (text: string) => void;
  readonly draft: string;
  readonly onDraftChange: (value: string) => void;
  readonly onClose: () => void;
}) {
  const machine = useMachine();
  const text = draft;
  const setText = onDraftChange;
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sheet = useBottomSheet(onClose);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { fieldRef.current?.focus({ preventScroll: true }); }, []);
  const send = async () => {
    if (sending || !text.trim()) return;
    setSending(true);
    setError(null);
    try {
      await post(machine, "/objective/extend", { objectiveId, context: text.trim(), language });
      setText("");
      say(t("objectives.mobile.extend.sent"));
      sheet.close();
    } catch (failure) {
      setError(bandFailure(t, failure, { message: false, talk: true }));
    } finally { setSending(false); }
  };
  return (
    <BottomSheet sheet={sheet} t={t} title={t("objectives.extend.action")}
      foot={(
        <button type="button" data-press="r3" className="objectives-m-pill2 is-inv" disabled={sending || !text.trim()} onClick={() => void send()}>
          {t(sending ? "objectives.decision.sending" : "objectives.extend.action")}
        </button>
      )}>
      <textarea
        ref={fieldRef}
        className="objectives-m-field"
        maxLength={MAX_CONTEXT}
        disabled={sending}
        value={text}
        aria-label={t("objectives.extend.placeholder")}
        placeholder={t("objectives.extend.placeholder")}
        onChange={(event) => { setText(event.target.value); setError(null); }}
      />
      {error ? <p className="objectives-m-fault" role="status">{error}</p> : null}
    </BottomSheet>
  );
}

/**
 * 「메시지」 하단 시트 — 받는 사람 칩 줄 + 여러 줄 입력칸 + 「보내기」. 보드 띠의 메시지와 같은 `/commander/message`다.
 * 허용 요청을 기다리는 받는 이는 호스트가 거절하므로 보내기를 잠그고 그 사정을 한 줄로 보인다.
 */
function MessageSheet({ t, objectiveId, recipients, language, say, draft, onDraftChange, onClose }: {
  readonly t: T;
  readonly objectiveId: string;
  readonly recipients: readonly Recipient[];
  readonly language: ConsoleLocale;
  readonly say: (text: string) => void;
  readonly draft: string;
  readonly onDraftChange: (value: string) => void;
  readonly onClose: () => void;
}) {
  const machine = useMachine();
  const [to, setTo] = useState(recipients[0]?.id ?? "");
  const text = draft;
  const setText = onDraftChange;
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sheet = useBottomSheet(onClose);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const recipient = recipients.find((candidate) => candidate.id === to) ?? recipients[0] ?? null;
  const blocked = recipient?.state === "awaiting";

  useEffect(() => { fieldRef.current?.focus({ preventScroll: true }); }, []);

  const send = async () => {
    if (!recipient || blocked || sending || !text.trim()) return;
    setSending(true);
    setError(null);
    try {
      await post(machine, "/commander/message", { objectiveId, memberId: recipient.id === objectiveId ? null : recipient.id, text: text.trim(), language });
      setText("");
      say(t("objectives.message.sent", { role: recipient.role }));
      sheet.close();
    } catch (failure) {
      setError(bandFailure(t, failure, { message: true, talk: true }));
    } finally { setSending(false); }
  };

  const how = recipient ? `${t(HOW_KEYS[recipient.state] ?? "objectives.band.message.how.idle")}${recipient.id !== objectiveId && !blocked ? t("objectives.band.message.alsoCommander") : ""}` : "";
  return (
    <BottomSheet sheet={sheet} t={t} title={t("objectives.message")}
      foot={(
        <button type="button" data-press="r3" className="objectives-m-pill2 is-inv" disabled={!recipient || blocked || sending || !text.trim()} onClick={() => void send()}>
          {t(sending ? "objectives.decision.sending" : "objectives.mobile.message.send")}
        </button>
      )}>
      <div className="objectives-m-chips" role="radiogroup" aria-label={t("objectives.message")}>
        {recipients.map((candidate) => (
          <button key={candidate.id} type="button" role="radio" aria-checked={candidate.id === recipient?.id} data-press="r3" className={`objectives-m-pill2${candidate.id === recipient?.id ? " is-inv" : ""}`} onClick={() => { setTo(candidate.id); setError(null); }}>{candidate.role}</button>
        ))}
      </div>
      <textarea
        ref={fieldRef}
        className="objectives-m-field"
        maxLength={8000}
        disabled={sending}
        value={text}
        aria-label={t("objectives.band.message.ph", { role: recipient?.role ?? "" })}
        placeholder={t("objectives.band.message.ph", { role: recipient?.role ?? "" })}
        onChange={(event) => { setText(event.target.value); setError(null); }}
      />
      {error ? <p className="objectives-m-fault" role="status">{error}</p> : how ? <p className="objectives-m-secnote">{how}</p> : null}
    </BottomSheet>
  );
}
