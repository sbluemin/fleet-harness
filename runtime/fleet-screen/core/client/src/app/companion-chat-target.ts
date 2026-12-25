import { leaveAdmiralPlanStage } from "../../../../features/admiral/client/admiral-state.js";

/** 제독 위에서 고른 소식. id는 승인 요청·맡기기, `맡은 곳:질문`, 목표나 끝내지 못한 위임을 가리킨다. */
export interface CompanionChatNotice {
  readonly kind: "approval" | "ask" | "review";
  readonly id: string;
}

export interface CompanionChatTarget {
  readonly open: boolean;
  readonly connectionId: string | null;
  /** 답을 기다리는 첫 질문으로 바로 간다. */
  readonly openAsk?: boolean;
  /** `chat`·`ask`는 알림이나 배지가 골라, 입안 무대가 떠 있으면 대화로 돌아온다. `plan`은 작전 입안을 고른 채 연다. */
  readonly openMode?: "chat" | "ask" | "plan";
  /** 바탕화면에서 고른 소식 하나로 바로 간다. 같은 `seq`는 한 번만 따른다. */
  readonly notice?: CompanionChatNotice & { readonly seq: number };
}

export interface CompanionChatSelection {
  readonly open: boolean;
  readonly connectionId: string | null;
  readonly openAsk: boolean;
  readonly openPlan: boolean;
  /** 제독이나 단축키로 열어 바로 말을 걸 때다. 소식이나 메뉴로 고른 것이 있으면 거짓이다. */
  readonly openComposer: boolean;
  /** 아직 보여 주지 않은 소식. */
  readonly notice: CompanionChatNotice | null;
  readonly selectionNonce: number;
  readonly leaveStageNonce: number;
}

/** 대화창이 무엇을 보일지 정하는 신호. 0이면 고르지 않은 것이다. */
export interface CompanionChatSignals {
  readonly askNonce: number;
  readonly planNonce: number;
  /** 바로 말을 걸려고 열 때마다 바뀐다. 0이면 소식이나 메뉴로 열었다. */
  readonly composerNonce: number;
  /** 알림이나 배지로 대화를 열 때마다 바뀐다. 입안 무대가 떠 있으면 대화로 돌아온다. */
  readonly leaveStageNonce: number;
  /** 아직 보여 주지 않은 소식. */
  readonly notice: CompanionChatNotice | null;
}

export function companionChatSignals(selection: CompanionChatSelection): CompanionChatSignals {
  return {
    askNonce: selection.openAsk ? selection.selectionNonce : 0,
    planNonce: selection.openPlan ? selection.selectionNonce : 0,
    composerNonce: selection.openComposer ? selection.selectionNonce : 0,
    leaveStageNonce: selection.leaveStageNonce,
    notice: selection.notice,
  };
}

export interface CompanionChatTargetStore<Extra extends object> {
  get(): CompanionChatSelection & Extra;
  subscribe(listener: () => void): () => void;
  update(patch: Partial<CompanionChatSelection & Extra>): void;
  setTarget(next: CompanionChatTarget): void;
  /** 입안 무대가 떠 있는가. 화면을 다시 그릴 일은 아니다. */
  planning(): boolean;
  setPlanning(planning: boolean): void;
}

/** 제독 대화창 하나의 대상. 별도 창과 콘솔 팝오버가 저마다 하나씩 가진다. */
export function createCompanionChatTargetStore<Extra extends object>(extra: Extra): CompanionChatTargetStore<Extra> {
  let snapshot: CompanionChatSelection & Extra = {
    open: false,
    connectionId: null,
    openAsk: false,
    openPlan: false,
    openComposer: false,
    notice: null,
    selectionNonce: 0,
    leaveStageNonce: 0,
    ...extra,
  };
  let planning = false;
  let noticeSeq: number | null = null;
  const listeners = new Set<() => void>();
  const update = (patch: Partial<CompanionChatSelection & Extra>): void => {
    if ((Object.keys(patch) as (keyof typeof patch)[]).every((key) => snapshot[key] === patch[key])) return;
    const next = { ...snapshot, ...patch };
    snapshot = next;
    for (const listener of [...listeners]) listener();
  };
  return {
    get: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    update,
    planning: () => planning,
    setPlanning(next) { planning = next; },
    setTarget(next) {
      const leavesStage = planning && next.open && (next.openMode === "chat" || next.openMode === "ask");
      // 새로 그린 화면이 무대를 한 번 더 띄우지 않도록 먼저 나온다.
      if (leavesStage) leaveAdmiralPlanStage();
      const notice = next.open ? next.notice : undefined;
      // 같은 대상을 다시 알린 것이면 이미 보여 준 소식으로 돌아가지 않는다.
      const repeated = notice !== undefined && notice.seq === noticeSeq;
      if (notice) noticeSeq = notice.seq;
      const selection: Partial<CompanionChatSelection> = {
        open: next.open,
        connectionId: next.connectionId,
        openAsk: next.open && !notice && next.openAsk === true,
        notice: repeated ? snapshot.notice : notice ? { kind: notice.kind, id: notice.id } : null,
        openPlan: next.open && next.openMode === "plan",
        openComposer: next.open && !next.openMode && !notice,
        // 같은 대상을 다시 눌러도 질문으로 다시 옮겨 가도록 여는 횟수를 센다.
        selectionNonce: snapshot.selectionNonce + (next.open ? 1 : 0),
        leaveStageNonce: snapshot.leaveStageNonce + (leavesStage ? 1 : 0),
      };
      update(selection as Partial<CompanionChatSelection & Extra>);
    },
  };
}
