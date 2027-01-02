import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import type { Translate } from "@fleet-console/i18n";
import { MAX_ROLE, type Objective, type ObjectiveMember, type ObjectiveSubagents } from "@fleet-console/protocol/features/objectives/shared/types";
import type { ObjectiveMessageKey } from "./i18n/index.js";
import { ObjectiveOpensMark } from "../../workbench/client/conversation/in-place-navigation.js";
import { LinkText } from "./link-text.js";
import { ToolbarTipLayer } from "../../../core/client/src/chrome/toolbar/toolbar-tip.js";
import { commanderMongleState, memberMongleState, ObjectiveAvatar } from "./objective-avatar.js";
import { CommanderLaunchControl, hasLaunchReason, launchedWords, MemberLaunchControl, memberLaunched, memberNotes, memberStatus, launchReason, useLaunchRows, type CommanderLaunchChoice, type MemberLaunchChoice } from "./launch-control.js";
import { SyncedTextarea } from "../../execution/client/composer-primitives/input.js";

type T = Translate<ObjectiveMessageKey>;

const CloseGlyph = () => <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>;
const TrashGlyph = () => <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.4} aria-hidden="true"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M5 4.5l.6 8h4.8l.6-8" /></svg>;

function submitKey(event: ReactKeyboardEvent<HTMLElement>): boolean { return event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229; }

function MemberMark({ objective, member, objectiveRecordState, still, size }: { objective: Objective; member: ObjectiveMember; objectiveRecordState: (objectiveId: string) => string; still?: boolean; size?: number }) {
  return <ObjectiveAvatar objectiveId={member.id} role="member" state={memberMongleState(objective, member.id, member.sessionName !== null ? objectiveRecordState(member.id) : "closed")} still={still} {...(size ? { size } : {})} />;
}

/**
 * 지휘관 표식 — 목표 Objective 의 몽글 아바타. 구성원과는 머리 위 안테나(역할 특징)로 갈린다. 상태는 사이드바·레일과 같은
 * 기준이라 구성원 활동을 끌어올린 값(`objectiveRecordState`)을 읽는다 — 자기 활동(ownActivity)은 결정 대기 같은 글자에만 쓴다.
 */
function CommanderMark({ objective, objectiveRecordState, size }: { objective: Objective; objectiveRecordState: (objectiveId: string) => string; size?: number }) {
  return <ObjectiveAvatar objectiveId={objective.id} role="commander" state={commanderMongleState(objective, objectiveRecordState(objective.id))} {...(size ? { size } : {})} />;
}

/** 부른 서브에이전트 — 호출 사실만 읽는 줄이다. 누를 것이 없고, 구성원과 헷갈리지 않게 아바타·모델도 없다. 상태는 CLI 가 알려 준 때만 선다. */
function SubagentLines({ role, subagents, t }: { readonly role: string; readonly subagents: ObjectiveSubagents | undefined; readonly t: T }) {
  if (!subagents) return null;
  const rest = subagents.total - subagents.shown.length;
  return <ul className="objectives-subagents" aria-label={t("objectives.subagents.aria", { role })}>
    {subagents.shown.map((call, index) => {
      const name = call.label ?? call.agent;
      return <li key={`${call.at}:${index}`}>
        <span className="objectives-subagent-word">{t("objectives.subagents.word")}</span>
        {name ? <span className="objectives-subagent-name" title={name}>{name}</span> : null}
        {call.state ? <span className={`objectives-subagent-state is-${call.state}`}>{t(`objectives.subagents.${call.state}`)}</span> : null}
      </li>;
    })}
    {rest > 0 ? <li>{t("objectives.subagents.more", { count: rest })}</li> : null}
  </ul>;
}

const COMMANDER_SLOT_ID = "__commander__";

type NextBubbleFailure = { readonly model?: string; readonly effort?: string; readonly code: string; readonly cause?: string; readonly dismiss: () => void };

/** 모델 변경의 경과 말풍선 — 지휘관과 구성원이 같은 예약·실패·적용 표시를 공유한다. */
function NextModelBubble({ role, reserved, failure, applied, touchable, rows, labels, t, onCancel }: {
  readonly role: string;
  readonly reserved: { readonly model: string; readonly effort?: string } | null;
  readonly failure: NextBubbleFailure | null;
  readonly applied: boolean;
  readonly touchable: boolean;
  readonly rows: ReturnType<typeof useLaunchRows>;
  readonly labels: { readonly auto: string; readonly fallback: string };
  readonly t: T;
  readonly onCancel: () => void;
}) {
  if (reserved) {
    const words = launchedWords(rows, reserved.model, reserved.effort, labels);
    return (
      <span className="objectives-member-bubble" role="status" title={`${t("objectives.members.next.whenTurn")} → ${words.title}`}>
        <span className="objectives-member-bubble-when">{t("objectives.members.next.whenTurn")}</span>
        <span className="objectives-member-bubble-arrow" aria-hidden="true">→</span>
        <span className="objectives-member-bubble-to">{words.words.model}<span className="objectives-member-bubble-effort"> · {words.words.effort}</span></span>
        {touchable ? <button type="button" className="objectives-glyph objectives-member-bubble-x" aria-label={t("objectives.members.next.cancel", { role })} title={t("objectives.members.next.cancel", { role })} onClick={onCancel}><CloseGlyph /></button> : null}
      </span>
    );
  }
  if (failure) {
    // 자식이 던진 원문이 있으면 사유 문장 뒤에 그대로 붙인다 — 같은 코드 뒤의 서로 다른 원인을 사람이 읽는 자리다.
    const sentence = `${t("objectives.members.next.failedBody", { model: launchedWords(rows, failure.model, failure.effort, labels).title, reason: launchReason(t, failure.code) })}${failure.cause ? `\n${failure.cause}` : ""}`;
    return (
      <span className="objectives-member-bubble is-failed" role="alert" title={sentence}>
        <span className="objectives-member-bubble-when">{t("objectives.members.next.failed")}</span>
        <span className="objectives-sr">{sentence}</span>
        {touchable ? <button type="button" className="objectives-glyph objectives-member-bubble-x" aria-label={t("objectives.members.next.dismiss")} title={t("objectives.members.next.dismiss")} onClick={failure.dismiss}><CloseGlyph /></button> : null}
      </span>
    );
  }
  if (applied) {
    return <span className="objectives-member-bubble is-applied" role="status"><span className="objectives-member-bubble-when">{t("objectives.members.next.applied")}</span></span>;
  }
  return null;
}

/** 바뀌지 않은 모델 전환의 사유 — 세션이 거절하며 남긴 원문을 자르지 않고 펼쳐 보인다. */
function NextFailureDetails({ cause, summary, t }: { readonly cause: NonNullable<NonNullable<ObjectiveMember["next"]>["cause"]>; readonly summary?: string; readonly t: T }) {
  const meta = [cause.errorClass, cause.code, cause.exitCode !== undefined ? `exit ${cause.exitCode}` : undefined, cause.signal].filter((value) => value !== undefined && value !== "").join(" · ");
  return (
    <details className="objectives-member-note is-error objectives-member-failure">
      <summary>{summary ?? t("objectives.members.next.causeSummary")}</summary>
      <pre>{cause.message}</pre>
      {meta ? <p>{meta}</p> : null}
    </details>
  );
}

/** 구성원 탭의 명단 — 머리(셈) 아래 첫 줄에 지휘관 실행 설정이 같은 줄 문법으로 서고, 이어서 구성원 줄이다. 탭이 접힘을 대신하므로 머리는 접지 않는다. */
export function MemberRoster({ objective, t, call, request, objectiveRecordState, objectiveRecordOwnState, touchable, showAvatar = true, onRequest }: {
  onRequest?: (member: ObjectiveMember) => void;
  objective: Objective;
  t: T;
  call: (path: string, body: Record<string, unknown>) => Promise<unknown>;
  request: (path: string, body: Record<string, unknown>) => Promise<unknown>;
  objectiveRecordState: (objectiveId: string) => string;
  objectiveRecordOwnState: (objectiveId: string) => string;
  touchable: boolean;
  showAvatar?: boolean;
}) {
  const rows = useLaunchRows();
  const readOnly = !touchable;
  // 빼면 맡던 임무는 지휘관 직접으로 돌아간다 — 달성 기준처럼 되돌리기 없이 바로.
  const remove = (member: ObjectiveMember) => void call("/member/remove", { objectiveId: objective.id, memberId: member.id });
  // picked 는 모델 선택이 거절된 경우 — 그 실패는 칩의 말풍선으로 서고, 나머지는 행 아래 안내로 선다.
  const [fault, setFault] = useState<{ id: string; code: string; picked?: { readonly model?: string; readonly effort?: string } } | null>(null);
  const cancelNext = (member: ObjectiveMember) => void call("/member/next-cancel", { objectiveId: objective.id, memberId: member.id });
  const cancelCommanderNext = () => void call("/commander/next-cancel", { objectiveId: objective.id });
  // 바뀐 순간의 확인 — 곧바로 적용된 응답이나 이번 턴 뒤 예약의 정산을 보면 그 칩에 잠깐 「바꿨습니다」 말풍선을 세운다. 서버에 남기지 않는 화면의 일시 상태다.
  const [applied, setApplied] = useState<ReadonlyMap<string, { readonly model?: string; readonly effort?: string }>>(new Map());
  const appliedTimers = useRef(new Map<string, number>());
  const flashApplied = (id: string, to: { readonly model?: string; readonly effort?: string }) => {
    const timer = appliedTimers.current.get(id);
    if (timer !== undefined) window.clearTimeout(timer);
    setApplied((current) => new Map(current).set(id, to));
    appliedTimers.current.set(id, window.setTimeout(() => {
      appliedTimers.current.delete(id);
      setApplied((current) => { if (!current.has(id)) return current; const updated = new Map(current); updated.delete(id); return updated; });
    }, 2_600));
  };
  // 턴 뒤 예약은 서버 방송으로 정산된다 — 직전 렌더에 그 예약이 있었고, 이제 실패 없이 사라져 실행값이 그 값이면 바뀐 순간이다.
  const pendingSeen = useRef(new Map<string, { readonly model: string; readonly effort?: string }>());
  useEffect(() => {
    pendingSeen.current = new Map();
    setFault(null);
    setApplied(new Map());
  }, [objective.id]);
  useEffect(() => {
    const seen = new Map<string, { readonly model: string; readonly effort?: string }>();
    const commanderNext = objective.commander.next ?? null;
    const commanderBefore = pendingSeen.current.get(COMMANDER_SLOT_ID);
    if (commanderBefore && !commanderNext && objective.commander.model === commanderBefore.model && (objective.commander.effort ?? "") === (commanderBefore.effort ?? "")) flashApplied(COMMANDER_SLOT_ID, commanderBefore);
    if (commanderNext && !commanderNext.failed) seen.set(COMMANDER_SLOT_ID, { model: commanderNext.model, ...(commanderNext.effort ? { effort: commanderNext.effort } : {}) });
    for (const member of objective.members) {
      const before = pendingSeen.current.get(member.id);
      if (before && !member.next && member.model === before.model && (member.effort ?? "") === (before.effort ?? "")) flashApplied(member.id, before);
      if (member.next && !member.next.failed) seen.set(member.id, { model: member.next.model, ...(member.next.effort ? { effort: member.next.effort } : {}) });
    }
    pendingSeen.current = seen;
  }, [objective.commander, objective.members]);

  useEffect(() => () => {
    for (const timer of appliedTimers.current.values()) window.clearTimeout(timer);
  }, []);

  // 지휘관의 모델 — 휴면·유휴면 곧바로, 일하는 중이면 이번 턴 뒤 바뀐다. 예약 표시는 서버가 확인한 commander.next 만 따른다.
  const pickCommander = (launch: CommanderLaunchChoice) => {
    const picked = { model: launch.model, effort: launch.effort };
    void request("/objective/patch", { objectiveId: objective.id, patch: { launch } }).then(
      (payload) => {
        setFault((current) => current?.id === COMMANDER_SLOT_ID ? null : current);
        const echoed = (payload as { objective?: Objective } | null)?.objective?.commander;
        if (echoed && !echoed.next && (echoed.model !== objective.commander.model || (echoed.effort ?? "") !== (objective.commander.effort ?? ""))) {
          flashApplied(COMMANDER_SLOT_ID, { ...(echoed.model ? { model: echoed.model } : {}), ...(echoed.effort ? { effort: echoed.effort } : {}) });
        }
      },
      (error: unknown) => setFault({ id: COMMANDER_SLOT_ID, code: error instanceof Error ? error.message : "unknown", picked }));
  };

  // 띄운 구성원의 모델 — 휴면·유휴면 곧바로, 일하는 중이면 이번 턴 뒤 바뀐다. 바꾸지 못하면(문맥이 새 모델의 창보다 큼 등) 그 칩에 사유가 선다.
  const pickLaunched = (member: ObjectiveMember, launch: MemberLaunchChoice) => {
    const picked = { model: launch.model, effort: launch.effort };
    void request("/member/patch", { objectiveId: objective.id, memberId: member.id, patch: { launch } }).then(
      (payload) => {
        setFault((current) => current?.id === member.id ? null : current);
        // 곧바로 바뀌었다 — 예약 없이 실행값이 달라졌으면 그 순간이다.
        const echoed = (payload as { objective?: Objective } | null)?.objective?.members.find((entry) => entry.id === member.id);
        if (echoed && !echoed.next && (echoed.model !== member.model || (echoed.effort ?? "") !== (member.effort ?? ""))) flashApplied(member.id, { ...(echoed.model ? { model: echoed.model } : {}), ...(echoed.effort ? { effort: echoed.effort } : {}) });
      },
      (error: unknown) => setFault({ id: member.id, code: error instanceof Error ? error.message : "unknown", picked }));
  };

  const commanderStateWord = (state: string, outcome?: string) => {
    const isWorkingOrAwaiting = state === "running" || state === "awaiting";
    if (objective.stoppedAt != null && !isWorkingOrAwaiting) return t("objectives.members.stopped");
    if (outcome === "failed" && !isWorkingOrAwaiting) return t("objectives.members.failed");
    if (state === "archived") return t("objectives.members.archived");
    if (state === "ended") return t("objectives.members.dormant");
    if (state === "running") return t("objectives.members.working");
    if (state === "awaiting") return t("objectives.awaiting.word");
    return t("objectives.members.idle");
  };

  const labels = { auto: t("objectives.commander.effortAuto"), fallback: t("objectives.launch.default") };
  const commanderState = objectiveRecordOwnState(objective.id);
  const commanderHasSession = objective.commander.started || objective.hasSession === true;
  const commanderNext = commanderHasSession ? (objective.commander.next ?? null) : null;
  const commanderReserved = commanderNext && !commanderNext.failed ? commanderNext : null;
  const commanderApplied = commanderHasSession && applied.has(COMMANDER_SLOT_ID);
  const commanderPicked = commanderHasSession && fault?.id === COMMANDER_SLOT_ID ? fault.picked ?? null : null;
  const commanderFailure: NextBubbleFailure | null = commanderPicked && fault
    ? { model: commanderPicked.model, effort: commanderPicked.effort, code: fault.code, dismiss: () => setFault(null) }
    : commanderNext?.failed ? { model: commanderNext.model, effort: commanderNext.effort, code: commanderNext.failed, cause: commanderNext.cause?.message, dismiss: cancelCommanderNext } : null;

  const rosterRef = useRef<HTMLDivElement | null>(null);
  return <div data-person-only="" ref={rosterRef} className={`objectives-members${readOnly ? " is-compact" : ""}${!showAvatar ? " is-no-avatar" : ""}`}>
    <div id="objectives-sec-members">
    <div className="objectives-member-slot">
      <div className="objectives-member is-commander">
          {showAvatar ? <CommanderMark objective={objective} objectiveRecordState={objectiveRecordState} size={28} /> : null}
        <div className="objectives-member-body">
          <span className="objectives-member-name"><span className="objectives-member-role-fit">{t("objectives.commander.title")}</span></span>
        </div>
        <div className="objectives-member-meta">
          {commanderHasSession ? <CommanderLaunchControl t={t} commander={objective.commander} state={commanderState} rows={rows} touchable={touchable} onPick={pickCommander} /> : null}
          {commanderState !== "closed" ? <span className={`objectives-member-status is-${objective.stoppedAt != null ? "stopped" : commanderState}${objective.stoppedAt == null && objective.commander.outcome === "failed" && commanderState !== "running" && commanderState !== "awaiting" ? " is-failed" : ""}`}>{commanderStateWord(commanderState, objective.commander.outcome)}</span> : null}
        </div>
        <NextModelBubble role={t("objectives.commander.title")} reserved={commanderReserved} failure={commanderFailure} applied={commanderApplied} touchable={touchable} rows={rows} labels={labels} t={t} onCancel={cancelCommanderNext} />
      </div>
      <SubagentLines role={t("objectives.commander.title")} subagents={objective.commander.subagents} t={t} />
      {commanderHasSession && commanderNext?.failed && commanderNext.cause ? <NextFailureDetails cause={commanderNext.cause} t={t} /> : null}
      {fault?.id === COMMANDER_SLOT_ID && !commanderPicked ? <p className="objectives-member-note is-error" role="alert">{hasLaunchReason(fault.code) ? launchReason(t, fault.code) : t("objectives.toast.failed", { code: fault.code })}</p> : null}
    </div>
    {objective.members.map((member, index) => {
      const state = member.sessionName !== null ? objectiveRecordState(member.id) : "closed";
      const launched = memberLaunched(member, objectiveRecordState);
      const diagnostics = memberNotes(member, launched, t);
      const noteOf = (kind: (typeof diagnostics)[number]["kind"]) => diagnostics.find((note) => note.kind === kind);
      const next = launched ? member.next : null;
      const reserved = next && !next.failed ? next : null;
      const appliedTo = launched ? applied.get(member.id) ?? null : null;
      // 바꾸지 못한 변경 — 방금 고른 값을 호스트가 거절했거나(닫으면 표시만 지운다), 이번 턴 뒤 예약이 적용되지 못했다(닫으면 예약 전 선택으로 돌아간다).
      const picked = launched && fault?.id === member.id ? fault.picked ?? null : null;
      const failure: NextBubbleFailure | null = picked && fault ? { model: picked.model, effort: picked.effort, code: fault.code, dismiss: () => setFault(null) }
        : next?.failed ? { model: next.model, effort: next.effort, code: next.failed, cause: next.cause?.message, dismiss: () => cancelNext(member) } : null;
      const { text, status } = memberStatus(member, state, objective, t);
      return (
        <div key={member.id} className="objectives-member-slot" data-member-id={member.id}>
        <div className="objectives-member" {...(readOnly ? { "data-toolbar-tip": "", ...(member.brief ? { "data-tip": member.brief } : {}) } : {})}>
            {showAvatar ? <MemberMark objective={objective} member={member} objectiveRecordState={objectiveRecordState} still={false} size={28} /> : null}
          <div className="objectives-member-body">
            <span className="objectives-member-name">
              <MemberRoleField key={`role:${member.role}`} label={t("objectives.members.roleAria", { n: index + 1 })} value={member.role} readOnly={!touchable}
                onCommit={(role) => void call("/member/patch", { objectiveId: objective.id, memberId: member.id, patch: { role } })} />
              {member.by === "commander" && !readOnly ? <span className="objectives-member-by">{t("objectives.members.proposed")}</span> : null}
            </span>
            {readOnly ? (member.brief ? <span className="objectives-sr">{member.brief}</span> : null) : <WrapText key={`brief:${member.brief ?? ""}`} className="objectives-member-brief" label={t("objectives.members.briefAria", { role: member.role })} editLabel={t("objectives.link.edit")} value={member.brief ?? ""} placeholder={t("objectives.members.briefPlaceholder")} readOnly={!touchable} maxLength={300}
              onCommit={(value) => { if (value !== (member.brief ?? "")) void call("/member/patch", { objectiveId: objective.id, memberId: member.id, patch: { brief: value || null } }); return true; }} />}
          </div>
          <div className="objectives-member-meta">
            <MemberLaunchControl key={member.id} t={t} objective={objective} member={member} state={state} rows={rows} touchable={touchable}
              onPickLaunched={(launch) => pickLaunched(member, launch)}
              onPatchLaunch={(launch) => void call("/member/patch", { objectiveId: objective.id, memberId: member.id, patch: { launch } })}
              onClearLaunch={() => void call("/member/patch", { objectiveId: objective.id, memberId: member.id, patch: { launch: null } })} />
            <span className={`objectives-member-status is-${status ?? state}`} title={!status && state === "ended" ? t("objectives.members.dormantHint") : undefined}>{text}</span>
          </div>
          {/* 모델 변경의 경과는 칩 아래(설명 줄의 오른쪽 칸)에 서서 칩을 가리키는 한 줄 말풍선이다 — 행의 칸이라 다른 행이나 조작을 덮지
              않고 레일 밖으로 넘치지 않는다. 실패의 사유는 길어서 말풍선의 title(과 읽기 도구용 문장)로 싣고, 다른 모델은 칩에서 고른다. */}
          <NextModelBubble role={member.role} reserved={reserved} failure={failure} applied={appliedTo !== null} touchable={touchable} rows={rows} labels={labels} t={t} onCancel={() => cancelNext(member)} />
          {touchable ? <button type="button" className="objectives-glyph objectives-member-remove" title={t("objectives.members.remove")} aria-label={t("objectives.members.removeAria", { role: member.role })} onClick={() => remove(member)}><TrashGlyph /></button> : null}
        </div>
        <SubagentLines role={member.role} subagents={member.subagents} t={t} />
        {member.failure && !(status === "stopped" && member.failure.error === "cancelled") ? <details data-turn-failure="" className={`objectives-member-note objectives-member-failure${status === "failed" ? " is-error" : ""}`}>
          <summary>{status === "failed" ? noteOf("failure")?.text : t("objectives.members.previousFailure")}</summary>
          <pre>{[member.failure.error, member.failure.error_details, member.failure.last_assistant_message].filter((value) => value !== undefined).join("\n")}</pre>
        </details> : status === "failed" ? <p className="objectives-member-note">{t("objectives.members.noReason")}</p> : null}
        {touchable && onRequest && member.sessionName && (status === "failed" || status === "stopped") ?
          <button type="button" className="objectives-member-request" onClick={() => onRequest(member)}>{t("objectives.members.request", { role: member.role })} <ObjectiveOpensMark /></button> : null}
        {/* 바뀌지 않은 모델 전환의 사유 — 세션이 거절하며 남긴 원문을 자르지 않고 펼쳐 보인다(말풍선 title 만으로는 마우스를 올려야 읽힌다). */}
        {launched && member.next?.failed && member.next.cause ? <NextFailureDetails cause={member.next.cause} summary={noteOf("switch")?.text} t={t} /> : null}
        {member.noReportTool ? <p className="objectives-member-note is-warn" role="status">{noteOf("noReportTool")?.text}</p> : null}
        {fault?.id === member.id && !picked ? <p className="objectives-member-note is-error" role="alert">{hasLaunchReason(fault.code) ? launchReason(t, fault.code) : t("objectives.toast.failed", { code: fault.code })}</p> : null}
        </div>
      );
    })}
    </div>
    {/* 컴팩트 명단의 역할 문구는 채팅 머리 도구와 같은 한 장의 말풍선이 말한다. */}
    {readOnly ? <ToolbarTipLayer rootRef={rosterRef} /> : null}
  </div>;
}

/** 한 줄로 저장하는 문구 — 붙여넣은 줄바꿈은 저장 때 공백이 된다. */
const oneLine = (text: string): string => text.replace(/\s*[\r\n]+\s*/g, " ").trim();
/** `field-sizing: content` 가 없는 엔진(WebKit)은 글상자 높이를 직접 잰다. */
const FIELD_SIZING = typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("field-sizing", "content");
function fitHeight(element: HTMLTextAreaElement | null): void {
  if (!element || FIELD_SIZING) return;
  element.style.height = "0px";
  element.style.height = `${element.scrollHeight}px`;
}

/** 누른 자리의 글자 오프셋. 읽기 표시의 편집 단추 글자는 세지 않고, 못 구하면 null. */
function readCaretOffset(root: HTMLElement, x: number, y: number): number | null {
  const legacy = document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null };
  const position = document.caretPositionFromPoint?.(x, y);
  const hit = position ? null : legacy.caretRangeFromPoint?.(x, y);
  const node = position?.offsetNode ?? hit?.startContainer ?? null;
  const offset = position ? position.offset : hit?.startOffset;
  if (!node || offset === undefined || !root.contains(node)) return null;
  const host = node instanceof Element ? node : node.parentElement;
  if (host?.closest("button")) return null;
  const range = document.createRange();
  try {
    range.setStart(root, 0);
    range.setEnd(node, offset);
  } catch {
    return null;
  }
  const fragment = range.cloneContents();
  fragment.querySelectorAll("button").forEach((button) => button.remove());
  return fragment.textContent?.length ?? null;
}

function placeCaret(field: HTMLTextAreaElement, offset: number | null): void {
  const at = offset === null ? field.value.length : Math.min(Math.max(0, offset), field.value.length);
  field.setSelectionRange(at, at);
}

/**
 * 편집 중인 칸을 맨 위 층으로 세운다. Esc는 그 칸이 먼저 받아 되돌리고, 칸을 품은 상세나 패널은 열린 채 남는다.
 * 층을 세우지 않으면 상세가 먼저 닫히면서 칸을 떠난 것으로 처리돼, 취소하려던 글이 저장된다.
 */
function useFieldEscape(editing: boolean, fieldRef: RefObject<HTMLElement | null>, revert: () => void): void {
  usePopupDismiss({
    open: editing,
    surfaceRef: fieldRef,
    dismissOnOutsidePointer: false,
    onDismiss: (reason) => { if (reason === "escape") revert(); },
  });
}

/**
 * 구성원 역할 — 달성 기준·임무 줄과 같은 문법으로 글자 자체가 입력칸이고, 떠나면 저장한다. Enter 는 확정, Escape 는 되돌린다.
 * 너비는 글자 수가 아니라 실제 글자 폭으로 — 숨은 복제(data-value)가 칸을 잡는다(한글처럼 넓은 글자도 잘리지 않게).
 */
function MemberRoleField({ label, value, readOnly, onCommit }: {
  readonly label: string;
  readonly value: string;
  readonly readOnly: boolean;
  readonly onCommit: (role: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const ref = useRef<HTMLInputElement | null>(null);
  const write = (field: HTMLInputElement, next: string) => { field.value = next; field.parentElement!.dataset.value = next; };
  const revert = () => {
    const field = ref.current;
    if (!field) return;
    write(field, value);
    field.blur();
  };
  useFieldEscape(editing, ref, revert);
  return (
    <span className="objectives-member-role-fit" data-value={value}>
      <input ref={ref} className="objectives-member-role" aria-label={label} defaultValue={value} readOnly={readOnly} maxLength={MAX_ROLE} size={1}
        onFocus={() => setEditing(!readOnly)}
        onInput={(event) => { event.currentTarget.parentElement!.dataset.value = event.currentTarget.value; }}
        onKeyDown={(event) => { if (submitKey(event)) event.currentTarget.blur(); }}
        onBlur={(event) => {
          setEditing(false);
          const next = event.target.value.trim();
          if (next && next !== value) onCommit(next);
          else write(event.target, value);
        }} />
    </span>
  );
}

function WrapText({ className, label, editLabel, value, readOnly, maxLength, placeholder, onCommit }: {
  readonly className: string;
  readonly label: string;
  /** 읽기 표시에서 원문 입력으로 들어가는 단추 이름. */
  readonly editLabel: string;
  readonly value: string;
  readonly readOnly: boolean;
  readonly maxLength?: number;
  readonly placeholder?: string;
  /** 줄바꿈을 공백으로 바꾼 값. 저장하지 않을 값이면 false 를 돌려 칸을 원래 글로 되돌린다. */
  readonly onCommit: (value: string) => boolean;
}) {
  const [editing, setEditing] = useState(false);
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const caretRef = useRef<number | null>(null);
  const placedCaret = useRef(false);
  useLayoutEffect(() => {
    if (!editing) { placedCaret.current = false; return; }
    const field = ref.current;
    if (!field) return;
    fitHeight(field);
    if (placedCaret.current) return;
    placedCaret.current = true;
    field.focus();
    placeCaret(field, caretRef.current);
  }, [editing, value]);
  // 폴백 엔진에서는 폭이 바뀌면 줄 수도 바뀐다.
  useEffect(() => {
    if (!editing) return;
    const element = ref.current;
    if (FIELD_SIZING || !element || typeof ResizeObserver === "undefined") return;
    let width = element.clientWidth;
    const observer = new ResizeObserver(() => { if (element.clientWidth !== width) { width = element.clientWidth; fitHeight(element); } });
    observer.observe(element);
    return () => observer.disconnect();
  }, [editing]);
  useFieldEscape(editing, ref, () => {
    const field = ref.current;
    if (!field) return;
    field.value = value;
    fitHeight(field);
    field.blur();
  });
  if (!editing) {
    const start = (offset: number | null) => { if (!readOnly) { caretRef.current = offset; setEditing(true); } };
    return (
      <div
        className={`${className} is-read`}
        onClick={(event) => {
          if (readOnly) return;
          const target = event.target;
          if (target instanceof Element && target.closest("a, button")) return;
          if (window.getSelection()?.toString()) return;
          start(readCaretOffset(event.currentTarget, event.clientX, event.clientY));
        }}
      >
        {value ? <LinkText text={value} /> : placeholder ? <span className="objectives-read-placeholder">{placeholder}</span> : null}
        {readOnly ? null : <button type="button" className="objectives-read-edit" aria-label={`${editLabel}: ${label}`} onClick={() => start(null)}>{editLabel}</button>}
      </div>
    );
  }
  return (
    <SyncedTextarea
      ref={ref}
      className={className}
      rows={1}
      aria-label={label}
      value={value}
      readOnly={readOnly}
      maxLength={maxLength}
      placeholder={placeholder}
      onInput={(event) => fitHeight(event.currentTarget)}
      onKeyDown={(event) => {
        if (submitKey(event)) { event.preventDefault(); event.currentTarget.blur(); }
      }}
      onBlur={(event) => {
        const next = oneLine(event.currentTarget.value);
        event.currentTarget.value = onCommit(next) ? next : value;
        fitHeight(event.currentTarget);
        setEditing(false);
      }}
    />
  );
}
