import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { commodoreCliCause } from "@fleet-console/protocol/features/commodore/shared/contracts/cli-status";
import type { CommodoreChatWidth } from "@fleet-console/protocol/features/commodore/shared/chat-width";
import type { AgentConversationProps } from "../../execution/shared/chat-renderer.js";
import type { ConversationParticipant, ConversationSpeaker } from "../../execution/shared/conversation/types.js";
import { useConversationDockHeight } from "../../workspace/client/conversation/conversation-dock-height.js";
import { useViewMode } from "../../../core/client/src/integration/view-mode-store.js";

import { useObjectiveTheater } from "./board.js";
import { useCommodoreMongleActivity } from "./commodore-avatar.js";
import {
  actionFailureWord,
  commodoreChatEntries,
  commodoreCliFailure,
  commodoreConsultationCutoff,
  commodoreConversationEntries,
  commodoreConversationLiveEntries,
  commodoreConversationTarget,
  errorWord,
} from "./commodore-chat.js";
import type { CommodoreReveal } from "./commodore-conversation-nav.js";
import { projectCommodoreObjectiveSplit } from "./commodore-objective-timeline.js";
import { CommodoreCliFailureCard } from "./commodore-cli-status.js";
import { commodoreMongleState } from "./commodore-header.js";
import { CommodoreChatWidthButton } from "./commodore-chat-width.js";
import { CommodoreComposerSettings } from "./commodore-composer-settings.js";
import { CommodoreClearButton, CommodoreComposer, fillCommodoreComposerDraft } from "./commodore-inbox-section.js";
import { readCommodoreList } from "./commodore-list.js";
import { CommodorePeerLedger, commodoreParticipants } from "./commodore-peer-ledger.js";
import { useCommodoreDecisionDock, type CommodoreDecisionAskRequest } from "./commodore-person-inbox.js";
import { subscribeCommodoreSettingsOutcome } from "./commodore-settings-outcome.js";
import { useCommodoreObjectiveIndex, useCommodoreReferenceHost } from "./commodore-reference-input.js";
import {
  commodoreConversationRenderer,
  commodoreLedgerRenderer,
  loadCommodore,
  loadTranscript,
  messageCommodore,
  noteCommodoreLanguage,
  retryCommodore,
  retryCommodoreNewSession,
  skipCommodoreFailed,
  transcriptNeeded,
  useCommodore,
  useCommodoreName,
} from "./commodore-state.js";
import { getT } from "./i18n/index.js";
import {
  CommodoreMapActiveContext,
  consumeMapToggleOrigin,
  findLiveMapToggleOrigin,
  useMapReducedMotion,
  useMorphPresence,
  type MorphOrigin,
} from "./commodore-map/map-morph.js";
import { useCommodoreSpeakerSection } from "./sidebar-sections.js";

/** 드러낼 시각이 읽은 기록 창보다 앞이면 이전 쪽을 이만큼까지 더 읽는다 — 한 요청이 기록 전체를 끌어오지 않게. */
const REVEAL_PAGE_LIMIT = 10;

export interface CommodoreChatPaneState {
  readonly view: ReturnType<typeof useCommodore>["view"];
  readonly turning: boolean;
  readonly title: string;
  readonly speaker: ConversationSpeaker;
  readonly mongleState: ReturnType<typeof commodoreMongleState>;
  readonly decisionOpen: boolean;
  readonly fail: (error: unknown) => void;
  readonly clearFailure: () => void;
}

export interface CommodoreChatPaneProps {
  readonly commodoreId: string;
  readonly language: "en" | "ko";
  /** 사령관 목록·상태 별칭이 아직 수화되지 않았을 때 대신 쓸 표시 이름(컴패니언 팝업 초기 대상). */
  readonly displayLabel?: string | null | undefined;
  /** 마운트 시 사령관 상태와 기록을 스스로 불러올지 여부. 기본 true(메인 창). */
  readonly autoLoad?: boolean | undefined;
  readonly readOnly?: boolean | undefined;
  readonly onBack?: (() => void) | undefined;
  readonly reveal?: CommodoreReveal | null | undefined;
  readonly onConsumeReveal?: ((nonce: number) => void) | undefined;
  /** 목표 보드에서 지정해 들어온 사령관 질문 — 데스크톱 메인 대화에서만 요청 nonce당 한 번 결정 줄을 펼친다. */
  readonly boardAsk?: CommodoreDecisionAskRequest | null | undefined;
  readonly openBoardAction?: AgentConversationProps["openBoardAction"] | undefined;
  readonly openUIOpen?: AgentConversationProps["openUIOpen"] | undefined;
  /** 진행 줄을 입력창 위 한 줄로 세운다 — 쓰기 가능한 대화만. */
  readonly inlineWorking?: boolean | undefined;
  /** 진행 줄과 같은 줄 오른쪽 끝에 호스트 요약(쿼터 링)을 세운다 — 쓰기 가능한 데스크톱 대화만. */
  readonly composerTopEntries?: boolean | undefined;
  /** 입력창 위 줄 왼쪽 끝에 이 사령관의 설정 칩(사령관 모델·지휘관 모델·작전 구역)을 세운다 — 진행 줄은 그 줄 가운데로 간다. 쓰기 가능한 데스크톱 사령관 대화만. */
  readonly composerSettings?: boolean | undefined;
  /** 메인 Console 사령관 대화의 폭(대화 머리 글리프). 더 월드 서랍·컴패니언은 주지 않아 제 칸 폭을 그대로 쓴다. */
  readonly chatWidth?: CommodoreChatWidth | undefined;
  /** 메인 Console 데스크톱 사령관 대화에서만 입력창 오른쪽에 [기록 지우기] [대화 폭] 단추를 붙인다. */
  readonly composerActions?: boolean | undefined;
  /** 메인 Console 데스크톱 사령관 대화에서 자문·목표 보드 동작을 오른쪽 목표 패널로 분리한다. */
  readonly separateObjectives?: boolean | undefined;
  /** 호스트가 직접 주입할 대화·원장 렌더러. 생략 시 `installCommodoreState`가 등록한 렌더러를 쓴다. */
  readonly Conversation?: ReturnType<typeof commodoreConversationRenderer> | undefined;
  readonly Ledger?: ReturnType<typeof commodoreLedgerRenderer> | undefined;
  /** 제어형 원장 열림 상태(메인 창은 탭·표면 전환 동안 모듈 상태로 유지, 팝업은 로컬 상태). */
  readonly ledgerOpen?: boolean | undefined;
  readonly onLedgerOpenChange?: ((open: boolean) => void) | undefined;
  /** 제어형 실패 한 줄(메인 창은 머리 pill 비우기 단추와 공유). */
  readonly failure?: string | null | undefined;
  readonly onFailureChange?: ((message: string | null) => void) | undefined;
  /** 메인 창 신경망 지도 모드처럼 대화 본문 대신 세울 화면. 있으면 대화/원장 대신 그린다. */
  readonly alternateBody?: ReactNode | undefined;
  /** 대화 본문 아래에 덧붙이는 호스트 전용 부속(메인 창 화면공유·브라우저 미리보기 등). */
  readonly afterLog?: ReactNode | ((state: CommodoreChatPaneState) => ReactNode) | undefined;
  /** 팝업처럼 같은 사령관 상태(헤더 아바타·진행 상태·결정 유무)를 공유하는 바깥 틀을 감싼다. */
  readonly renderFrame?: ((conversationNode: ReactNode, state: CommodoreChatPaneState) => ReactNode) | undefined;
}

/**
 * 메인 Console 사령관 대화(`CommodoreConversationBody`)와 데스크톱 컴패니언 채팅 팝업(`mountCompanionChat`)이
 * 함께 쓰는 단일 사령관 대화 본문(SSOT). 대화 목록·라이브 스트림·재시도 배너·원장·결정 대기함·입력/전송
 * 컴포저를 한 곳에서 조립하고, 지도·화면공유·창 크롬처럼 호스트마다 다른 기능만 prop 경계로 분리한다.
 */
export function CommodoreChatPane({
  commodoreId,
  language,
  displayLabel = null,
  autoLoad = true,
  readOnly = false,
  onBack,
  reveal = null,
  onConsumeReveal,
  boardAsk = null,
  openBoardAction = null,
  openUIOpen,
  inlineWorking = false,
  composerTopEntries = false,
  composerSettings = false,
  chatWidth,
  composerActions = false,
  separateObjectives = false,
  Conversation: conversationOverride,
  Ledger: ledgerOverride,
  ledgerOpen: controlledLedgerOpen,
  onLedgerOpenChange,
  failure: controlledFailure,
  onFailureChange,
  alternateBody = null,
  afterLog = null,
  renderFrame,
}: CommodoreChatPaneProps) {
  const t = getT(language);
  noteCommodoreLanguage(language);

  const { view, entries, live, hasMore, transcriptLoaded, transcriptError, clearedAt } = useCommodore(commodoreId);
  const board = useObjectiveTheater(commodoreId);
  const resolvedName = useCommodoreName(commodoreId, t);
  const hasAuthoritativeName = Boolean(
    view?.state.alias
    || readCommodoreList().find((row) => row.commodoreId === commodoreId)?.alias,
  );
  const title = hasAuthoritativeName ? resolvedName : (displayLabel ?? resolvedName);

  const [localFailure, setLocalFailure] = useState<string | null>(null);
  const [localLedgerOpen, setLocalLedgerOpen] = useState(false);
  const [peerLedger, setPeerLedger] = useState<ConversationSpeaker | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  useEffect(() => {
    setLocalFailure(null);
    setLocalLedgerOpen(false);
    setPeerLedger(null);
    setSettingsOpen(false);
  }, [commodoreId]);

  const setFailure = useCallback((next: string | null) => {
    if (onFailureChange) onFailureChange(next);
    else setLocalFailure(next);
  }, [onFailureChange]);

  const clearFailure = useCallback(() => {
    setFailure(null);
  }, [setFailure]);

  const fail = useCallback((error: unknown) => {
    setFailure(actionFailureWord(t, error));
  }, [setFailure, t]);

  const rawFailure = onFailureChange ? (controlledFailure ?? null) : localFailure;
  const activeFailure = rawFailure ?? (transcriptError ? actionFailureWord(t, new Error(transcriptError)) : null);

  useEffect(() => {
    if (!autoLoad) return;
    void loadCommodore(commodoreId);
    if (transcriptNeeded(commodoreId)) void loadTranscript(commodoreId);
  }, [autoLoad, commodoreId]);

  const desktop = useViewMode().effective !== "mobile";
  const splitActive = separateObjectives && desktop && !readOnly;

  const run = view?.run;
  const turning = run?.phase === "turn";
  const Conversation = conversationOverride ?? commodoreConversationRenderer();
  const Ledger = ledgerOverride ?? commodoreLedgerRenderer();
  const speakerSection = useCommodoreSpeakerSection(commodoreId);
  const index = useCommodoreObjectiveIndex(commodoreId);
  const consultationCutoff = commodoreConsultationCutoff(view, clearedAt, { entries, hasMore, transcriptLoaded });
  const splitProjection = useMemo(
    () => (splitActive
      ? projectCommodoreObjectiveSplit({
          t,
          commodoreId,
          entries,
          live,
          objectives: board.objectives,
          asks: view?.state.asks,
          finished: index.finished,
          name: title,
          clearedAt: consultationCutoff,
        })
      : null),
    [splitActive, t, commodoreId, entries, live, board.objectives, view?.state.asks, index.finished, title, consultationCutoff],
  );
  const confirmed = useMemo(
    () => (splitProjection
      ? splitProjection.confirmedMainEntries
      : commodoreConversationEntries(t, commodoreId, entries, [], board.objectives, view?.state.asks, index.finished, title, consultationCutoff)),
    [splitProjection, t, commodoreId, entries, board.objectives, view?.state.asks, index.finished, title, consultationCutoff],
  );
  const items = useMemo(
    () => (splitProjection
      ? splitProjection.mainEntries
      : commodoreConversationLiveEntries(t, entries, live, confirmed, title, commodoreId)),
    [splitProjection, t, entries, live, confirmed, title, commodoreId],
  );
  const speaker = useMemo<ConversationSpeaker>(() => ({ kind: "commodore", name: title, commodoreId }), [title, commodoreId]);
  const participants = useMemo<readonly ConversationParticipant[]>(
    () => commodoreParticipants(speaker, turning, confirmed),
    [speaker, turning, confirmed],
  );
  const working = useMemo<readonly ConversationSpeaker[]>(() => (turning ? [speaker] : []), [speaker, turning]);
  const activity = useCommodoreMongleActivity(turning ? commodoreId : null);
  const references = useCommodoreReferenceHost(t, commodoreId);
  const dockRef = useRef<HTMLElement | null>(null);
  useConversationDockHeight(dockRef);

  const readOlder = useCallback(() => {
    if (loadingOlder) return;
    setLoadingOlder(true);
    void loadTranscript(commodoreId, { older: true }).finally(() => setLoadingOlder(false));
  }, [commodoreId, loadingOlder]);

  let target: string | null = null;
  if (reveal) {
    const exact = reveal.entryId ? items.find((entry) => entry.id === reveal.entryId) : null;
    if (reveal.match === "message") {
      if (exact?.kind === "message" && exact.speaker.kind === "human" && exact.at === reveal.at) target = exact.id;
    } else {
      target = exact?.id ?? commodoreConversationTarget(items, reveal.at);
    }
  }

  // 곁 칸·목표 대화가 가리킨 시각이 읽은 창보다 앞이면, 그 시각에 닿을 때까지 이전 쪽을 읽는다(상한 있음).
  const revealPages = useRef<{ nonce: number; pages: number }>({ nonce: -1, pages: 0 });
  useEffect(() => {
    if (!reveal || loadingOlder) return;
    const firstAt = entries[0]?.at;
    if (revealPages.current.nonce !== reveal.nonce) revealPages.current = { nonce: reveal.nonce, pages: 0 };
    if (hasMore && (firstAt === undefined || firstAt > reveal.at) && revealPages.current.pages < REVEAL_PAGE_LIMIT) {
      revealPages.current.pages += 1;
      readOlder();
    } else if (reveal.match === "message" && transcriptLoaded && !target) {
      onConsumeReveal?.(reveal.nonce);
    }
  }, [reveal, hasMore, entries, loadingOlder, readOlder, transcriptLoaded, target, onConsumeReveal]);

  const revealEntry = useMemo<AgentConversationProps["reveal"]>(
    () => (reveal && target ? {
      entryId: target,
      nonce: reveal.nonce,
      applied: () => { onConsumeReveal?.(reveal.nonce); },
    } : null),
    [reveal, target, onConsumeReveal],
  );

  const setLedgerOpen = useCallback((open: boolean) => {
    if (onLedgerOpenChange) onLedgerOpenChange(open);
    else setLocalLedgerOpen(open);
  }, [onLedgerOpenChange]);

  const ledgerOpen = (controlledLedgerOpen ?? localLedgerOpen) && Ledger !== null;

  useEffect(() => {
    if (!reveal || !ledgerOpen || target === null) return;
    if (reveal.match === "message") {
      setLedgerOpen(false);
      return;
    }
    const nonce = reveal.nonce;
    const frame = requestAnimationFrame(() => { onConsumeReveal?.(nonce); });
    return () => cancelAnimationFrame(frame);
  }, [reveal, ledgerOpen, target, onConsumeReveal, setLedgerOpen]);

  const hasTurn = turning || entries.some(
    (entry) => entry.kind === "wake" || entry.kind === "text" || entry.kind === "tool" || entry.kind === "result" || entry.kind === "ask",
  );
  const runningAt = turning ? entries.findLast((entry) => entry.kind === "wake")?.at ?? entries[0]?.at : undefined;
  const [ledgerReveal, setLedgerReveal] = useState<{ readonly at: number; readonly nonce: number } | null>(null);
  const showInLedger = useCallback((at: number) => {
    setLedgerReveal((previous) => ({ at, nonce: (previous?.nonce ?? 0) + 1 }));
  }, []);

  const openLedger = useMemo<AgentConversationProps["openLedger"]>(
    () => ((hasTurn || participants.length > 1) && Ledger
      ? (ledgerTarget) => {
        if (ledgerTarget.commodoreId && ledgerTarget.commodoreId !== commodoreId) {
          setPeerLedger(ledgerTarget);
          return;
        }
        if (runningAt !== undefined) showInLedger(runningAt);
        else setLedgerReveal(null);
        setLedgerOpen(true);
      }
      : null),
    [hasTurn, Ledger, runningAt, commodoreId, participants.length, showInLedger, setLedgerOpen],
  );

  useEffect(() => {
    if (reveal && reveal.match !== "message" && ledgerOpen) showInLedger(reveal.at);
  }, [reveal?.nonce, reveal, ledgerOpen, showInLedger]);

  const ledgerEntries = useMemo(
    () => (ledgerOpen ? commodoreChatEntries(t, commodoreId, entries, live, view?.state.asks, index) : []),
    [ledgerOpen, t, commodoreId, entries, live, view?.state.asks, index],
  );
  const lastSession = useMemo(
    () => entries.findLast((entry) => entry.kind === "session" && entry.model !== undefined),
    [entries],
  );
  const ledgerCoordinates = useMemo(() => {
    const liveSession = run?.session;
    if (liveSession) return { model: liveSession.model, effort: liveSession.effort ?? null };
    return lastSession?.kind === "session" && lastSession.model
      ? { model: lastSession.model, effort: lastSession.effort ?? null }
      : null;
  }, [run?.session, lastSession]);

  const sendOpenUI = useCallback((text: string) => {
    void messageCommodore(commodoreId, text).catch(() => undefined);
  }, [commodoreId]);
  const draftOpenUI = useCallback((text: string) => {
    fillCommodoreComposerDraft(commodoreId, text);
  }, [commodoreId]);

  // 데스크톱 대화 — 설정 묶음과 쿼터 링은 컨텍스트 레일이 싣고(입력창 위 줄은 일하는 동안의 진행 줄만 남는다), 결정은 입력창이 캡슐과 한 몸으로 세운다.
  // 폰은 지금 배치(입력창 위 줄의 설정 칩, 독 흐름의 결정 줄)를 그대로 쓴다.
  const decision = useCommodoreDecisionDock({
    theaterId: commodoreId,
    language,
    compactOpen: desktop,
    requestedAsk: desktop && !readOnly ? boardAsk : null,
    onEnded: fail,
  });
  const dock = readOnly ? null : decision;
  const decisionShell = desktop && Conversation !== undefined && Conversation !== null;
  // 레일의 설정 묶음이 저장에 실패하면 이 대화의 실패 줄이 말한다.
  useEffect(() => subscribeCommodoreSettingsOutcome((id, error) => {
    if (id !== commodoreId) return;
    if (error === null) clearFailure();
    else fail(error);
  }), [commodoreId, fail, clearFailure]);
  const mongleState = commodoreMongleState(view, board.objectives, decision !== null);

  const renderComposer = () => (
    <footer ref={dockRef} className="objectives-commodore-foot">
      {activeFailure ? <p className="objectives-commodore-failure" role="alert">{activeFailure}</p> : null}
      {readOnly
        ? <button type="button" className="objectives-commodore-conversation-back" onClick={onBack}>{t("commodore.conversation.back")}</button>
        : (
          <CommodoreComposer
            t={t}
            theaterId={commodoreId}
            {...(decisionShell ? { decisionDock: dock, decisionShell: true } : {})}
            active={view?.boardReady === true && view.enabled}
            running={turning}
            onFail={fail}
            onClear={clearFailure}
            cliGate
            cliModel={view?.state.model}
            cliFailure={commodoreCliFailure(entries)}
            trailingActions={composerActions && desktop && !readOnly ? (
              <>
                <CommodoreClearButton t={t} theaterId={commodoreId} variant="composer" onFail={fail} onClear={clearFailure} />
                <CommodoreChatWidthButton t={t} variant="composer" />
              </>
            ) : undefined}
          />
        )}
    </footer>
  );

  const settingsChips = composerSettings && !desktop && !readOnly && view
    ? <CommodoreComposerSettings t={t} commodoreId={commodoreId} view={view} onFail={fail} onClear={clearFailure} onOpenChange={setSettingsOpen} />
    : null;

  const mapReduced = useMapReducedMotion();
  const openToggleSnapshotRef = useRef<{
    readonly commodoreId: string;
    readonly origin: MorphOrigin;
    readonly hostW: number;
    readonly hostH: number;
  } | null>(null);
  const mapMorph = useMorphPresence<ReactNode>({
    resetKey: commodoreId,
    active: alternateBody !== null ? { key: commodoreId, value: alternateBody } : null,
    reduced: mapReduced,
    resolveStage: (host) => host.querySelector<HTMLElement>(".commodore-map-stage") ?? host,
    defaultRadius: 14,
    resolveOrigin: (host, _item, opening) => {
      const live = findLiveMapToggleOrigin(host, commodoreId);
      if (live) {
        openToggleSnapshotRef.current = null;
        return live;
      }
      if (!opening) {
        openToggleSnapshotRef.current = null;
        return null;
      }
      const rect = host.getBoundingClientRect();
      const existing = openToggleSnapshotRef.current;
      if (existing && existing.commodoreId === commodoreId) {
        if (Math.abs(rect.width - existing.hostW) <= 2 && Math.abs(rect.height - existing.hostH) <= 2) {
          return existing.origin;
        }
        openToggleSnapshotRef.current = null;
        return null;
      }
      const pending = consumeMapToggleOrigin(host, commodoreId);
      if (pending) {
        openToggleSnapshotRef.current = { commodoreId, origin: pending, hostW: rect.width, hostH: rect.height };
        return pending;
      }
      return null;
    },
  });
  useEffect(() => {
    if (mapMorph.status !== "opening") openToggleSnapshotRef.current = null;
  }, [mapMorph.status, commodoreId]);
  const showChat = mapMorph.status !== "open";
  const chatInert = mapMorph.status === "opening";

  const paneState: CommodoreChatPaneState = {
    view,
    turning,
    title,
    speaker,
    mongleState,
    decisionOpen: decision !== null,
    fail,
    clearFailure,
  };

  const conversationNode = (
    <div className="objectives-commodore-conversation" data-settings-open={composerSettings && settingsOpen ? "true" : undefined} data-chat-width={chatWidth}>
      {(run?.phase === "retrying" || run?.phase === "error") && commodoreCliCause(run.reason) === null ? (
        <div className="objectives-commodore-retry">
          <span>{run.reason ? errorWord(t, run.reason) : t("commodore.meta.error")}</span>
          <button
            type="button"
            className="objectives-commodore-text-button"
            onClick={() => {
              clearFailure();
              void retryCommodore(commodoreId).catch(fail);
            }}
          >
            {t("commodore.drawer.retryNow")}
          </button>
          <button
            type="button"
            className="objectives-commodore-text-button"
            onClick={() => {
              clearFailure();
              void retryCommodoreNewSession(commodoreId).catch(fail);
            }}
          >
            {t("commodore.drawer.retryNewSession")}
          </button>
          {run.failedMessage ? (
            <button
              type="button"
              className="objectives-commodore-text-button"
              onClick={() => {
                clearFailure();
                void skipCommodoreFailed(commodoreId).catch(fail);
              }}
            >
              {t("commodore.drawer.skipFailed")}
            </button>
          ) : null}
        </div>
      ) : null}
      <div className="objectives-commodore-conversation-stage">
        {showChat ? (
          <div className="objectives-commodore-conversation-chat" inert={chatInert} aria-hidden={chatInert || undefined}>
            {peerLedger ? (
              <div className="objectives-commodore-ledger" data-commodore-ledger="">
                <CommodorePeerLedger speaker={peerLedger} language={language} onBack={() => setPeerLedger(null)} />
              </div>
            ) : ledgerOpen && Ledger ? (
              <div className="objectives-commodore-ledger" data-commodore-ledger="">
                <Ledger
                  speaker={speaker}
                  commodoreId={commodoreId}
                  language={language}
                  onBack={() => setLedgerOpen(false)}
                  entries={ledgerEntries}
                  reveal={ledgerReveal}
                  older={hasMore ? { label: t("commodore.log.older"), loading: loadingOlder, load: readOlder } : null}
                  references={references}
                  openUIOpen={openUIOpen}
                  coordinates={ledgerCoordinates}
                  openui
                />
              </div>
            ) : (
              <div className="objectives-commodore-conversation-log">
                {Conversation ? (
                  <Conversation
                    entries={items}
                    participants={participants}
                    speakerMarks={false}
                    working={working}
                    language={language}
                    commodoreId={commodoreId}
                    speakerSection={speakerSection}
                    commodoreActivity={activity}
                    loading={!transcriptLoaded}
                    empty={t("commodore.log.empty")}
                    older={hasMore ? { label: t("commodore.log.older"), loading: loadingOlder, load: readOlder } : null}
                    reveal={revealEntry}
                    openBoardAction={openBoardAction}
                    boardActionFlow
                    openLedger={openLedger}
                    references={references}
                    openUIOpen={openUIOpen}
                    cards={readOnly ? null : <CommodoreCliFailureCard t={t} commodoreId={commodoreId} entries={entries} onFail={fail} />}
                    decision={dock}
                    decisionInComposer={decisionShell}
                    composer={renderComposer()}
                    inlineWorking={inlineWorking}
                    workingCapsule="commodore"
                    composerTopEntries={composerTopEntries}
                    composerLead={settingsChips}
                    {...(readOnly ? {} : { onOpenUISend: sendOpenUI, onOpenUIDraft: draftOpenUI })}
                  />
                ) : renderComposer()}
              </div>
            )}
            {typeof afterLog === "function" ? afterLog(paneState) : afterLog}
          </div>
        ) : null}
        {mapMorph.mounted && mapMorph.present !== null ? (
          <div
            ref={mapMorph.hostRef}
            className="commodore-map-morph"
            data-morph-state={mapMorph.animating ? mapMorph.status : undefined}
            inert={mapMorph.closing}
            aria-hidden={mapMorph.closing || undefined}
          >
            <div className="commodore-map-morph-window">
              <div className="commodore-map-morph-content">
                <CommodoreMapActiveContext.Provider value={!mapMorph.closing}>
                  {mapMorph.present.value}
                </CommodoreMapActiveContext.Provider>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );

  if (renderFrame) {
    return renderFrame(conversationNode, paneState);
  }
  return conversationNode;
}
