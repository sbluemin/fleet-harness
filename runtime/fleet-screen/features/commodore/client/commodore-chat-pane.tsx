import { useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { useCommodoreUnread } from "./commodore-unread.js";
import { useRetryCards } from "./commodore-retry.js";
import type { CommodoreChatWidth } from "@fleet-console/protocol/features/commodore/shared/chat-width";
import { CommodoreLinkChoiceContext, createChatLinkInterceptor } from "../../execution/client/agent/link-open.js";
import type { AgentConversationProps } from "../../execution/shared/chat-renderer.js";
import type { ConversationParticipant, ConversationSpeaker } from "../../execution/shared/conversation/types.js";
import { useConversationDockHeight } from "../../workbench/client/conversation/conversation-dock-height.js";

import { useObjectiveTheater } from "./board.js";
import { useCommodoreMongleActivity } from "./commodore-avatar.js";
import {
  actionFailureWord,
  commodoreCliFailure,
  commodoreConsultationCutoff,
  commodoreConversationEntries,
  commodoreConversationLiveEntries,
  commodoreConversationTarget,
} from "./commodore-chat.js";
import { admiralExchanges, withAdmiralExchanges } from "./commodore-admiral.js";
import { AdmiralExchangeRow } from "./commodore-admiral-row.js";
import type { CommodoreReveal } from "./commodore-conversation-nav.js";
import { projectCommodoreObjectiveSplit } from "./commodore-objective-timeline.js";
import { CommodoreCliFailureCard } from "./commodore-cli-status.js";
import { StartRepick } from "../../onboarding/client/start/start-repick.js";
import { commodoreMongleState } from "./commodore-header.js";
import { CommodoreChatWidthButton } from "./commodore-chat-width.js";
import { CommodoreClearButton, CommodoreComposer, fillCommodoreComposerDraft } from "./commodore-inbox-section.js";
import { readCommodoreList } from "./commodore-list.js";
import { commodoreParticipants } from "./commodore-participants.js";
import { MobileAskContext } from "../../execution/client/agent/chat/group/mobile-ask-context.js";
import { CommodoreLinkNavigation } from "./commodore-link-navigation.js";
import { AskCorrection } from "./commodore-ask.js";
import { useCommodoreDecisionDock, type CommodoreDecisionAskRequest } from "./commodore-person-inbox.js";
import { subscribeCommodoreSettingsOutcome } from "./commodore-settings-outcome.js";
import { useCommodoreObjectiveIndex, useCommodoreReferenceHost } from "./commodore-reference-input.js";
import {
  commodoreConversationRenderer,
  commodoreMessageContent,
  keepCommodoreTranscript,
  loadCommodore,
  loadTranscript,
  messageCommodore,
  noteCommodoreLanguage,
  transcriptNeeded,
  useCommodore,
  useCommodoreName,
} from "./commodore-state.js";
import { getT } from "./i18n/index.js";
import { CommodoreMapActiveContext, mapToggleOrigin, useMapReducedMotion, useMorphPresence } from "./commodore-map/map-morph.js";

/** 드러낼 시각이 읽은 기록 창보다 앞이면 이전 쪽을 이만큼까지 더 읽는다 — 한 요청이 기록 전체를 끌어오지 않게. */
const REVEAL_PAGE_LIMIT = 10;

export interface CommodoreChatPaneState {
  readonly view: ReturnType<typeof useCommodore>["view"];
  readonly turning: boolean;
  readonly title: string;
  readonly speaker: ConversationSpeaker;
  readonly mongleState: ReturnType<typeof commodoreMongleState>;
  readonly decisionOpen: boolean;
  readonly expandedAskId: string | null;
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
  readonly openSingleReview?: boolean;
  /** 목표 보드에서 지정해 들어온 사령관 질문 — 데스크톱 메인 대화에서만 요청 nonce당 한 번 결정 줄을 펼친다. */
  readonly boardAsk?: CommodoreDecisionAskRequest | null | undefined;
  readonly onOpenReportObjective?: AgentConversationProps["onOpenReportObjective"];
  readonly openBoardAction?: AgentConversationProps["openBoardAction"] | undefined;
  readonly openUIOpen?: AgentConversationProps["openUIOpen"] | undefined;
  /** 진행 줄을 입력창 위 한 줄로 세운다 — 쓰기 가능한 대화만. */
  readonly inlineWorking?: AgentConversationProps["inlineWorking"];
  /** 진행 줄과 같은 줄 오른쪽 끝에 호스트 요약(쿼터 링)을 세운다 — 쓰기 가능한 데스크톱 대화만. */
  readonly composerTopEntries?: boolean | undefined;
  /** 입력창 위 줄 왼쪽 끝에 이 사령관의 설정 칩(사령관 모델·지휘관 모델·작전 구역)을 세운다 — 진행 줄은 그 줄 가운데로 간다. 쓰기 가능한 데스크톱 사령관 대화만. */
  readonly composerSettings?: boolean | undefined;
  /** 메인 Console 사령관 대화의 폭(대화 머리 글리프). 더 월드 서랍·컴패니언은 주지 않아 제 칸 폭을 그대로 쓴다. */
  readonly chatWidth?: CommodoreChatWidth | undefined;
  /** 메인 Console 데스크톱 사령관 대화에서만 입력창 오른쪽에 [기록 지우기] [대화 폭] 단추를 붙인다. */
  readonly composerActions?: boolean | undefined;
  /** 상대를 바꿔 가며 말하는 창에서 입력창에 상대의 이름을 적는다. */
  readonly composerNamed?: boolean | undefined;
  /** 메인 Console 데스크톱 사령관 대화에서 자문·목표 보드 동작을 오른쪽 목표 패널로 분리한다. */
  readonly separateObjectives?: boolean | undefined;
  /** 호스트가 직접 주입할 대화 렌더러. 생략 시 `installCommodoreState`가 등록한 렌더러를 쓴다. */
  readonly Conversation?: ReturnType<typeof commodoreConversationRenderer> | undefined;
  /** 제어형 실패 한 줄(메인 창은 머리 pill 비우기 단추와 공유). */
  readonly failure?: string | null | undefined;
  readonly onFailureChange?: ((message: string | null) => void) | undefined;
  /** 메인 창 신경망 지도 모드처럼 대화 본문 대신 세울 화면. 있으면 대화 대신 그린다. */
  readonly alternateBody?: ReactNode | undefined;
  /** 대화 본문 위에 in-flow로 세우는 호스트 전용 안내 줄(접힌 브라우저 복귀 스트립 등). */
  readonly beforeLog?: ReactNode | ((state: CommodoreChatPaneState) => ReactNode) | undefined;
  /** 대화 본문 아래에 덧붙이는 호스트 전용 부속(메인 창 화면공유·브라우저 미리보기 등). */
  readonly afterLog?: ReactNode | ((state: CommodoreChatPaneState) => ReactNode) | undefined;
  /** 팝업처럼 같은 사령관 상태(헤더 아바타·진행 상태·결정 유무)를 공유하는 바깥 틀을 감싼다. */
  readonly renderFrame?: ((conversationNode: ReactNode, state: CommodoreChatPaneState) => ReactNode) | undefined;
}

/**
 * 콘솔의 사령관 대화(`CommodoreConversationBody`)와 Inbox, 더 월드가
 * 함께 쓰는 단일 사령관 대화 본문(SSOT). 대화 목록·라이브 스트림·재시도 배너·결정 대기함·입력/전송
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
  openSingleReview = false,
  onOpenReportObjective,
  openBoardAction = null,
  openUIOpen,
  inlineWorking = false,
  composerTopEntries = false,
  composerSettings = false,
  chatWidth,
  composerActions = false,
  composerNamed = false,
  separateObjectives = false,
  Conversation: conversationOverride,
  failure: controlledFailure,
  onFailureChange,
  alternateBody = null,
  beforeLog = null,
  afterLog = null,
  renderFrame,
}: CommodoreChatPaneProps) {
  const t = getT(language);
  const chooseLink = useContext(CommodoreLinkChoiceContext);
  // 수정키와 가운데 클릭은 기존 문서 라우터가 맡는다.
  const onLinkClick = useMemo(() => chooseLink ? createChatLinkInterceptor(chooseLink, () => false) : undefined, [chooseLink]);
  noteCommodoreLanguage(language);

  const server = useMachine();
  const { view, entries, admiral, live, hasMore, transcriptLoaded, transcriptError, clearedAt } = useCommodore(commodoreId);
  const board = useObjectiveTheater(commodoreId);
  const resolvedName = useCommodoreName(commodoreId, t);
  const hasAuthoritativeName = Boolean(
    view?.state.alias
    || readCommodoreList(server).find((row) => row.commodoreId === commodoreId)?.alias,
  );
  const title = hasAuthoritativeName ? resolvedName : (displayLabel ?? resolvedName);

  const [localFailureState, setLocalFailureState] = useState<{ readonly id: string; readonly message: string | null }>({
    id: commodoreId,
    message: null,
  });
  const localFailure = localFailureState.id === commodoreId ? localFailureState.message : null;
  const [loadingOlder, setLoadingOlder] = useState(false);

  const setFailure = useCallback((next: string | null) => {
    if (onFailureChange) onFailureChange(next);
    else setLocalFailureState({ id: commodoreId, message: next });
  }, [commodoreId, onFailureChange]);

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
    void loadCommodore(commodoreId, false, server);
    if (transcriptNeeded(commodoreId, server)) void loadTranscript(commodoreId, { server });
    else keepCommodoreTranscript(commodoreId, server);
  }, [autoLoad, commodoreId, server]);

  const splitActive = separateObjectives && !readOnly;

  const run = view?.run;
  const turning = run?.phase === "turn";
  const Conversation = conversationOverride ?? commodoreConversationRenderer();
  const index = useCommodoreObjectiveIndex(commodoreId);
  const consultationCutoff = commodoreConsultationCutoff(view, clearedAt, { entries, hasMore, transcriptLoaded });
  // 흘러나오는 글은 확정된 줄 뒤에만 붙는다. 글자마다 기록 전체를 다시 옮기지 않는다.
  const splitProjection = useMemo(
    () => (splitActive
      ? projectCommodoreObjectiveSplit({
          t,
          commodoreId,
          entries,
          live: [],
          objectives: board.objectives,
          asks: view?.state.asks,
          finished: index.finished,
          archived: index.archived,
          name: title,
          clearedAt: consultationCutoff,
        })
      : null),
    [splitActive, t, commodoreId, entries, board.objectives, view?.state.asks, index.finished, index.archived, title, consultationCutoff],
  );
  const confirmed = useMemo(
    () => (splitProjection
      ? splitProjection.confirmedMainEntries
      : commodoreConversationEntries(t, commodoreId, entries, [], board.objectives, view?.state.asks, index.finished, title, consultationCutoff, index.archived)),
    [splitProjection, t, commodoreId, entries, board.objectives, view?.state.asks, index.finished, index.archived, title, consultationCutoff],
  );
  const exchanged = useMemo(
    () => withAdmiralExchanges(confirmed, admiralExchanges(admiral, entries), (exchange) => ({
      kind: "note", id: exchange.key, at: exchange.at, text: exchange.request?.text ?? "",
      render: <AdmiralExchangeRow t={t} commodoreId={commodoreId} exchange={exchange} language={language} />,
    })),
    [confirmed, admiral, entries, t, commodoreId, language],
  );
  const items = useMemo(
    () => commodoreConversationLiveEntries(t, entries, live, exchanged, title, commodoreId),
    [t, entries, live, exchanged, title, commodoreId],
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
    void loadTranscript(commodoreId, { older: true, server }).finally(() => setLoadingOlder(false));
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

  // 도구만 있는 페이지는 가리킨 시각에 닿아도 표시할 대화가 없으므로 이전 쪽을 더 읽는다.
  const revealPages = useRef<{ nonce: number; pages: number }>({ nonce: -1, pages: 0 });
  useEffect(() => {
    if (!reveal || loadingOlder) return;
    const firstAt = entries[0]?.at;
    if (revealPages.current.nonce !== reveal.nonce) revealPages.current = { nonce: reveal.nonce, pages: 0 };
    const needsOlder = firstAt === undefined || firstAt > reveal.at || (!target && reveal.match !== "message");
    if (hasMore && needsOlder && revealPages.current.pages < REVEAL_PAGE_LIMIT) {
      revealPages.current.pages += 1;
      readOlder();
    } else if (transcriptLoaded && !target) {
      onConsumeReveal?.(reveal.nonce);
    }
  }, [reveal, hasMore, entries, loadingOlder, readOlder, transcriptLoaded, target, onConsumeReveal]);

  const revealEntry = useMemo<AgentConversationProps["reveal"]>(
    () => (reveal && target ? {
      entryId: target,
      nonce: reveal.nonce,
      smoothOnly: reveal.match === "mention",
      applied: () => { onConsumeReveal?.(reveal.nonce); },
    } : null),
    [reveal, target, onConsumeReveal],
  );

  const messageContent = useMemo(() => readOnly ? undefined : commodoreMessageContent(commodoreId, server), [commodoreId, readOnly, server]);
  const sendOpenUI = useCallback((text: string) => {
    void messageCommodore(commodoreId, text, undefined, undefined, { server }).catch(() => undefined);
  }, [commodoreId, server]);
  const draftOpenUI = useCallback((text: string) => {
    fillCommodoreComposerDraft(commodoreId, text, { server });
  }, [commodoreId, server]);

  // 설정 묶음과 쿼터 링은 컨텍스트 레일이 싣고(입력창 위 줄은 일하는 동안의 진행 줄만 남는다), 결정은 입력창이 캡슐과 한 몸으로 세운다.
  const navigation = useContext(CommodoreLinkNavigation);
  const [inlineAsk, setInlineAsk] = useState<{
    owner: string;
    boardNonce: number | undefined;
    boardId: string | undefined;
    request: CommodoreDecisionAskRequest;
  } | null>(null);
  const mobile = navigation && !readOnly;
  const request = mobile && inlineAsk?.owner === commodoreId && inlineAsk.boardNonce === boardAsk?.nonce && inlineAsk.boardId === boardAsk?.askId
    ? inlineAsk.request : boardAsk;
  const decision = useCommodoreDecisionDock({
    theaterId: commodoreId,
    language,
    compactOpen: true,
    requestedAsk: !readOnly ? request : null,
    openSingleReview: !readOnly && openSingleReview,
    onEnded: fail,
  });
  const dock = readOnly ? null : decision;
  const decisionShell = Conversation !== undefined && Conversation !== null;
  // 레일의 설정 묶음이 저장에 실패하면 이 대화의 실패 줄이 말한다.
  useEffect(() => subscribeCommodoreSettingsOutcome((id, error) => {
    if (id !== commodoreId) return;
    if (error === null) clearFailure();
    else fail(error);
  }), [commodoreId, fail, clearFailure]);
  const mongleState = commodoreMongleState(view, decision !== null);

  const firstMessage = !readOnly && transcriptLoaded && !transcriptError && !hasMore && entries.length === 0 && items.length === 0 && hasAuthoritativeName;
  const trailingActions = useMemo(() => composerActions && !readOnly ? (
    <>
      <CommodoreClearButton t={t} theaterId={commodoreId} variant="composer" onFail={fail} onClear={clearFailure} />
      <CommodoreChatWidthButton t={t} variant="composer" />
    </>
  ) : undefined, [clearFailure, commodoreId, composerActions, fail, readOnly, t]);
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
            {...(firstMessage ? {
              placeholder: t("commodore.composer.firstPrompt", { name: title }),
              ariaLabel: t("commodore.composer.firstLabel", { name: title }),
            } : composerNamed ? {
              placeholder: t("commodore.composer.recipient", { name: title }),
              ariaLabel: t("commodore.composer.firstLabel", { name: title }),
            } : {})}
            onFail={fail}
            onClear={clearFailure}
            cliGate
            cliModel={view?.state.model}
            cliFailure={commodoreCliFailure(entries)}
            trailingActions={trailingActions}
          />
        )}
    </footer>
  );

  const mapMorph = useMorphPresence<ReactNode>({
    resetKey: commodoreId,
    active: alternateBody !== null ? { key: commodoreId, value: alternateBody } : null,
    reduced: useMapReducedMotion(),
    resolveStage: (host) => host.querySelector<HTMLElement>(".commodore-map-stage") ?? host,
    defaultRadius: 14,
    resolveOrigin: (host, item, opening) => mapToggleOrigin(host, item.key, opening),
  });
  const showChat = mapMorph.status !== "open";
  const chatInert = mapMorph.status === "opening";

  const paneState: CommodoreChatPaneState = {
    view,
    turning,
    title,
    speaker,
    mongleState,
    decisionOpen: decision !== null,
    expandedAskId: dock?.expandedAskId ?? null,
    fail,
    clearFailure,
  };

  const { rows, card: retryCard, inline } = useRetryCards(commodoreId, t, entries, items, run, readOnly, clearFailure, fail);

  const unread = useCommodoreUnread({
    id: commodoreId, language, entries, rows, turning, hasMore, readOlder,
    loaded: showChat && !chatInert && !readOnly && transcriptLoaded && !transcriptError,
    explicitTarget: !!reveal,
  });

  const conversationCards = readOnly ? null : (
    <>
      {inline ? null : retryCard}
      <CommodoreCliFailureCard t={t} commodoreId={commodoreId} {...(view?.state.model ? { model: view.state.model } : {})} entries={entries} onFail={fail} />
      <StartRepick commodoreId={commodoreId} entries={entries} language={language === "ko" ? "ko" : "en"} />
    </>
  );

  const mobileActions = useMemo<React.ContextType<typeof MobileAskContext>>(() => mobile ? {
    selected: n => t("commodore.board.ask.selected", { n }),
    note: t("commodore.board.ask.note"),
    addNote: t("commodore.board.ask.addNote"),
    action: (id, answers) => {
      if (answers?.length) {
        return <AskCorrection key={id} answers={answers} t={t}
          send={text => messageCommodore(commodoreId, text, undefined, undefined, { server })} onFailed={fail} />;
      }
      const ask = view?.state.asks?.find(row => row.id === id);
      if (!ask || ask.settled) return null;
      return (
        <button type="button" className="commodore-ask-action" onClick={() => {
          setInlineAsk(prev => ({
            owner: commodoreId,
            boardNonce: boardAsk?.nonce,
            boardId: boardAsk?.askId,
            request: { askId: id, nonce: Math.min(prev?.request.nonce ?? 0, boardAsk?.nonce ?? 0) - 1 },
          }));
        }}>{t("commodore.board.ask.answerHere")}</button>
      );
    },
  } : null, [mobile, t, view?.state.asks, commodoreId, boardAsk?.nonce, boardAsk?.askId, fail]);
  const conversationNode = (
    <div className="objectives-commodore-conversation" data-chat-width={chatWidth} data-mobile-answers={mobile || undefined}>
      <div className="objectives-commodore-conversation-stage">
        {showChat ? (
          <div className="objectives-commodore-conversation-chat" inert={chatInert} aria-hidden={chatInert || undefined}>
            {typeof beforeLog === "function" ? beforeLog(paneState) : beforeLog}
            <div ref={unread.rootRef} className="objectives-commodore-conversation-log" onClick={onLinkClick}>
              {Conversation ? (
                <Conversation
                  presence={chatInert ? undefined : { scope: "commander", conversationId: commodoreId }}
                  entries={unread.rows}
                  participants={participants}
                  speakerMarks={false}
                  speakerNames={false}
                  working={working}
                  language={language}
                  commodoreId={commodoreId}
                  messageContent={messageContent}
                  commodoreActivity={activity}
                  loading={!transcriptLoaded}
                  empty={firstMessage ? null : t("commodore.log.empty")}
                  older={hasMore ? { label: t("commodore.log.older"), loading: loadingOlder, load: readOlder } : null}
                  reveal={revealEntry ?? unread.reveal}
                  onOpenReportObjective={onOpenReportObjective}
                  openBoardAction={openBoardAction}
                  commodoreExchanges
                  references={references}
                  openUIOpen={openUIOpen}
                  cards={conversationCards}
                  decision={dock}
                  decisionInComposer={decisionShell}
                  composer={renderComposer()}
                  inlineWorking={inlineWorking}
                  workingCapsule="commodore"
                  composerTopEntries={composerTopEntries}
                  {...(readOnly ? {} : { onOpenUISend: sendOpenUI, onOpenUIDraft: draftOpenUI })}
                />
              ) : (
                <>
                  {retryCard}
                  {renderComposer()}
                </>
              )}
            </div>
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

  const frame = renderFrame ? renderFrame(conversationNode, paneState) : conversationNode;
  return mobileActions ? <MobileAskContext.Provider value={mobileActions}>{frame}</MobileAskContext.Provider> : frame;
}
