import { ComposerStopButton } from "../../../execution/client/composer-primitives/attachment-surface.js";
import { DeliveryNotice } from "../../../execution/client/composer-primitives/delivery-notice.js";
import { DeliveryDismissed, useMessageDelivery } from "../../../execution/client/composer-primitives/message-delivery.js";
import { JumpToLatest } from "../../../execution/client/agent/chat/group/jump-to-latest.js";
import { captureElementScrollSnapshot } from "../../../../core/client/src/runtime/scroll-memory.js";
import { SwarmGlyph } from "../../../objectives/client/swarm-glyph.js";
import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent, type ReactNode, type RefObject } from "react";
import { CONVERSATION_REFERENCE_MARK } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import { missionTitle, type Objective } from "@fleet-console/protocol/features/objectives/shared/types";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { ChevronGlyph } from "@fleet-console/ui/react";
import { useT } from "../../../../core/client/src/i18n/index.js";
import { useOptionalActiveServerStore } from "../../../../core/client/src/runtime/screen-context.js";
import { getActiveServer } from "../../../../core/client/src/runtime/server-bucket.js";
import { isServerLive } from "../../../../core/client/src/runtime/server-watch.js";
import { CommodoreReferenceInput, EMPTY_REFERENCE_VALUE, type CommodoreReferenceInputHandle, type CommodoreReferenceValue } from "../../../commodore/client/commodore-reference-input.js";
import { isPhoneTouchEnterNewline } from "../../../execution/client/composer-primitives/input.js";
import { loadCommodore, loadTranscript, readCommodore, stopCommodore, transcriptNeeded, useCommodore, useCommodoreName } from "../../../commodore/client/commodore-state.js";
import { getT as getCommodoreT } from "../../../commodore/client/i18n/index.js";
import { CommodoreLinkNavigation } from "../../../commodore/client/commodore-link-navigation.js";
import { openCommodoreConversation } from "../../../commodore/client/commodore-conversation-nav.js";
import { CommandBoardRecipient } from "./command-board-recipient.js";
import { FlowNavigationContext } from "./flow-navigation.js";
import { BehindConversationContext, InPlaceNavigationContext } from "../conversation/in-place-navigation.js";
import { useCommodoreOpenUIPort } from "../../../commodore/client/openui-ports.js";
import { OpenUIPluginBoundary } from "../../../execution/client/agent/openui-boundary.js";
import { StreamedMarkdown } from "../../../execution/client/agent/streamed-markdown.js";
import { SpeakerMark } from "../../../execution/client/agent/chat/group/speaker-mark.js";
import { getT } from "../../../objectives/client/i18n/index.js";
import { LinkText } from "../../../objectives/client/link-text.js";
import { projectObjectiveConversation, type ConversationDecision } from "./command-board-conversation.js";
import { dispatchObjectivePrompt } from "./command-board-data.js";
import { cardDraftKey, recordCardInstruction, getQuickDraft, type ConversationOpenRequest } from "./command-board-store.js";
import "./command-board-conversation-drawer.css";

function DecisionRow({ item, objective, language, time, expanded, toggle, visit }: {
  visit: (missionId: string, link: HTMLButtonElement) => void;
  item: ConversationDecision; objective: Objective; language: "en" | "ko"; time: string; expanded: boolean; toggle: () => void;
}) {
  const t = useT();
  const ot = getT(language);
  const { decision, speaker } = item;
  const { question, by, missionId, memberId } = decision;
  const why = typeof by === "object" && by.kind === "commodore" ? by.why : null;
  const index = missionId ? objective.missions.findIndex((mission) => mission.id === missionId) : -1;
  const mission = objective.missions[index];
  const member = memberId ? objective.members.find((candidate) => candidate.id === memberId) : null;
  const details = useId();
  return <div className="command-board-chat-decision" data-chat-row={item.id} data-decision-id={decision.id}>
    <button type="button" className="command-board-chat-row" aria-expanded={expanded} aria-controls={details} onClick={toggle}>
      <span className="command-board-chat-label" data-declined={decision.declined}>
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
          <circle cx="8" cy="8" r="6.3" /><path d={decision.declined ? "M5 8h6" : "M5 8l2 2 4-4"} />
        </svg>
        {t("commandBoard.chat.decision")}
      </span>
      <strong title={item.title}>{item.title}</strong>
      <time>{time}</time>
      <ChevronGlyph direction={expanded ? "up" : "down"} />
    </button>
    <div className="command-board-chat-reason" id={details} inert={!expanded}>
      <div>
        <p><LinkText text={question.text} /></p>
        {question.options.length > 0 && <ul>{question.options.map((option) => <li key={option.id}>
          <LinkText text={[option.label, option.description].filter(Boolean).join(" — ")} />
        </li>)}</ul>}
        <p><b>{t("commandBoard.chat.reply")}</b> <LinkText text={item.answer} /></p>
        {why && <p><b>{t("commandBoard.chat.why")}</b> <LinkText text={why} /></p>}
        <div className="command-board-chat-meta">
          <span>{t("commandBoard.chat.decision")} · {speaker.name}</span>
          {mission && <button type="button" className="command-board-chat-mission"
            onClick={(event) => visit(mission.id, event.currentTarget)}>
            {ot("objectives.decisions.mission", { n: index + 1 })} · {missionTitle(mission)}
            <ChevronGlyph direction="right" />
          </button>}
          {member && <span>{member.role}</span>}
        </div>
      </div>
    </div>
  </div>;
}

export function CommandBoardConversationDrawer({ objective, language, onDispatch, onVisitMission, boundaryRef, flow, openRequest }: {
  openRequest?: ConversationOpenRequest;
  onVisitMission: (missionId: string, returnToDecision: () => void) => void;
  objective: Objective; language: "en" | "ko"; onDispatch?: (value: CommodoreReferenceValue) => Promise<void>;
  boundaryRef?: RefObject<HTMLElement | null>;
  /** 입력창 바로 위에 고정되는 목표 흐름 줄. 서랍은 스크롤 영역만 덮으므로 흐름 줄과 입력창은 제자리에 남는다. */
  flow?: ReactNode;
}) {
  const t = useT();
  const ct = getCommodoreT(language);
  const ot = getT(language);
  const { commodoreId, id } = objective;
  const server = useOptionalActiveServerStore() ?? getActiveServer();
  const key = cardDraftKey(commodoreId, id);
  const draft = getQuickDraft(key, server);
  const { drawer } = draft;
  const { open, seen, decisionsOnly, expanded } = useSyncExternalStore(drawer.subscribe, drawer.read, drawer.read);
  const { view, entries, live, transcriptLoaded, transcriptError, hasMore } = useCommodore(commodoreId);
  const name = useCommodoreName(commodoreId, ct);
  const navigation = useContext(CommodoreLinkNavigation);
  const board = useContext(FlowNavigationContext);
  const here = useContext(InPlaceNavigationContext);
  const behind = useContext(BehindConversationContext);
  // 돌아오면 상세보다 나중에 Esc 층을 등록해, 처음처럼 이 서랍부터 접힌다.
  const [front, setFront] = useState(!behind);
  useLayoutEffect(() => setFront(!behind), [behind]);
  const openUIOpen = useCommodoreOpenUIPort(commodoreId, navigation?.openObjective ?? (here ? (id) => here.openObjective(id, commodoreId) : undefined), navigation?.openCommodore ?? board?.openCommodore ?? here?.openCommodore ?? openCommodoreConversation);
  const [error, setError] = useState<string | null>(null);
  const stopLabel = t("commandBoard.chat.stopReply");
  const [stopping, setStopping] = useState(false);
  // Only a human turn attributed to this one thread can be stopped from its mobile drawer.
  const ownTurn = (run: NonNullable<typeof view>["run"] | undefined) =>
    run?.phase === "turn" && run.turn?.source === "human" && run.turn.threadObjectiveId === id
      ? run.turn.turnId : undefined;
  const turnId = navigation && open ? ownTurn(view?.run) : undefined;
  const stopTurn = async () => {
    if (!turnId || stopping || !isServerLive(server) ||
      ownTurn(readCommodore(commodoreId, server).view?.run) !== turnId) return;
    setStopping(true);
    setError(null);
    try {
      await stopCommodore(commodoreId, server);
    } catch (caught) {
      setError(ct("commodore.failed", { code: caught instanceof Error ? caught.message : "failed" }));
    } finally {
      setStopping(false);
    }
  };
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [activated, setActivated] = useState(false);
  const panelId = useId();
  const panel = useRef<HTMLElement>(null);
  const footer = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<CommodoreReferenceInputHandle>(null);
  const drag = useRef<{ pointer: number; y: number } | null>(null);
  // 끝으로 이동한 뒤 scroll 이벤트가 오기 전에 OpenUI가 커져도 사용자 스크롤로 보지 않는다.
  const followTop = useRef<number | null>(null);
  const followEnd = (el: HTMLDivElement) => {
    panel.current?.removeAttribute("data-reading");
    if (drawer.scroll.conversation !== null) {
      drawer.scroll.conversation = null;
      server?.conversations?.savePosition(key, null);
    }
    el.scrollTop = el.scrollHeight;
    followTop.current = el.scrollTop;
  };
  const prependHeight = useRef<number | null>(null);
  const { items, decisions, participants } = useMemo(() => projectObjectiveConversation({
    objective, entries, live, asks: view?.state.asks, name, language,
  }), [objective, entries, live, view?.state.asks, name, language]);
  const clock = useMemo(() => new Intl.DateTimeFormat(language, { hour: "numeric", minute: "2-digit" }), [language]);
  const date = useMemo(() => new Intl.DateTimeFormat(language, { month: "long", day: "numeric", weekday: "long" }), [language]);
  const today = new Date().toDateString();
  const pending = objective.consultations?.some((consult) => !consult.reply) ?? false;
  const position = decisionsOnly ? "decisions" : "conversation";

  useEffect(() => {
    void loadCommodore(commodoreId, false, server);
    if (transcriptNeeded(commodoreId, server)) void loadTranscript(commodoreId, { server });
  }, [commodoreId, server]);

  // 같은 목표를 다시 눌러도 요청마다 한 번만 적용한다. 이후 필터 변경과 접힘은 그대로 둔다.
  useLayoutEffect(() => {
    if (!openRequest) return;
    drawer.setOpen(true, openRequest);
    const frame = requestAnimationFrame(() => {
      if (drawer.read().open) list.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [drawer, openRequest]);

  // 첫 열기 전에는 숨겨진 마크다운과 아바타를 만들지 않는다. 복원 시에도 상세보다 나중에 Esc 층을 등록한다.
  useLayoutEffect(() => { if (open) setActivated(true); }, [open]);

  const restoring = useRef({ done: false, pages: 0 });
  const remember = () => {
    const el = list.current;
    if (!el || !el.clientHeight || !restoring.current.done) return;
    if (decisionsOnly) {
      drawer.scroll.decisions = el.scrollTop;
      return;
    }
    const snapshot = captureElementScrollSnapshot(el, 2);
    panel.current?.toggleAttribute("data-reading", snapshot.bottomDistance > 60);
    drawer.scroll.conversation = snapshot.following ? null : snapshot.scrollTop;
    const top = el.getBoundingClientRect().top;
    const row = snapshot.following ? null : Array.from(content.current?.children ?? []).find(
      child => child.hasAttribute("data-chat-row") && child.getBoundingClientRect().bottom > top,
    );
    server?.conversations?.savePosition(key, {
      ...snapshot,
      ...(row ? { anchorKey: row.getAttribute("data-chat-row"), anchorOffset: row.getBoundingClientRect().top - top } : {}),
    });
  };
  const dismiss = (focusTrigger: boolean, blurInput = false) => {
    remember();
    drag.current = null;
    prependHeight.current = null;
    panel.current?.style.removeProperty("transform");
    panel.current?.removeAttribute("data-dragging");
    drawer.setOpen(false);
    if (focusTrigger) {
      requestAnimationFrame(() => {
        if (trigger.current?.hidden) footer.current?.querySelector<HTMLElement>(".command-board-sheet-send")?.focus({ preventScroll: true });
        else trigger.current?.focus({ preventScroll: true });
      });
    } else if (blurInput) {
      const active = footer.current?.ownerDocument.activeElement;
      if (active instanceof HTMLElement && footer.current?.contains(active)) active.blur();
    }
  };
  const collapse = () => dismiss(true);
  const visit = (missionId: string, link: HTMLButtonElement) => {
    dismiss(false);
    onVisitMission(missionId, () => {
      drawer.setOpen(true);
      requestAnimationFrame(() => {
        if (!drawer.read().open || !link.isConnected) return;
        link.focus({ preventScroll: true });
        link.scrollIntoView({ block: "nearest" });
      });
    });
  };
  const anchors = useMemo(() => (boundaryRef ? [footer, boundaryRef] : [footer]), [boundaryRef]);
  usePopupDismiss({
    open: activated && open && front && !behind,
    surfaceRef: panel,
    anchorRefs: anchors,
    dismissOnOutsidePointer: true,
    onDismiss: (reason, event) => {
      if (reason === "outside") {
        // 목표 상세나 대화 시트 위에서 열린 별도 모달 팝업(링크 카드·기동 설정 등) 내부 클릭은 외부 클릭으로 접지 않는다.
        const target = event?.target as { closest?: (selector: string) => Element | null; parentElement?: Element | null } | null | undefined;
        const pressed = typeof target?.closest === "function" ? target : target?.parentElement;
        const modalSlot = pressed?.closest?.('[data-popup-mode="modal"]') ?? null;
        if (modalSlot && !modalSlot.contains(panel.current)) return;
        // 같은 목표를 콘솔과 제독 대화창에서 함께 열면 두 서랍이 한 상태를 쓴다. 저쪽을 누른 것은 바깥이 아니다.
        if (pressed?.closest?.(`[data-chat-drawer="${id}"]`)) return;
      }
      dismiss(reason === "escape", reason === "outside");
    },
  });

  useLayoutEffect(() => {
    restoring.current = { done: false, pages: 0 };
    followTop.current = null;
  }, [open, position, drawer]);

  // 과거 기록을 읽는 동안에는 새 델타가 와도 움직이지 않는다. 최초 열기와 전송 때만 끝으로 옮긴다.
  useLayoutEffect(() => {
    const el = list.current;
    if (!activated || !open || !el || restoring.current.done) return;
    if (!decisionsOnly && !transcriptLoaded) return;
    const saved = decisionsOnly ? null : server?.conversations?.readPosition(key);
    const anchor = saved?.anchorKey && Array.from(content.current?.children ?? []).find(
      child => child.getAttribute("data-chat-row") === saved.anchorKey,
    );
    if (saved?.anchorKey && !anchor && hasMore && !transcriptError) {
      if (loadingOlder) return;
      if (restoring.current.pages < 10) {
        restoring.current.pages++;
        setLoadingOlder(true);
        void loadTranscript(commodoreId, { older: true, server }).finally(() => setLoadingOlder(false));
        return;
      }
    }
    restoring.current.done = true;
    el.scrollTop = anchor
      ? el.scrollTop + anchor.getBoundingClientRect().top - el.getBoundingClientRect().top - (saved?.anchorOffset ?? 0)
      : drawer.scroll[position] ?? saved?.scrollTop ?? el.scrollHeight;
    panel.current?.toggleAttribute("data-reading", !decisionsOnly && el.scrollHeight - el.clientHeight - el.scrollTop > 60);
    if (!decisionsOnly && saved) drawer.scroll.conversation = el.scrollTop;
    followTop.current = !decisionsOnly && el.scrollHeight - el.clientHeight - el.scrollTop <= 2 ? el.scrollTop : null;
  }, [open, position, decisionsOnly, drawer, activated, transcriptLoaded, server, key, hasMore, transcriptError, loadingOlder, commodoreId]);
  useLayoutEffect(() => {
    const el = list.current;
    if (!open || !el) return;
    const before = prependHeight.current;
    if (before !== null) {
      const delta = el.scrollHeight - before;
      if (delta > 0) {
        prependHeight.current = null;
        el.scrollTop += delta;
        drawer.scroll.conversation = el.scrollTop;
        return;
      }
      if (!loadingOlder) prependHeight.current = null;
      return;
    }
    if (followTop.current !== null) followEnd(el);
  }, [items, open, loadingOlder, drawer]);

  // OpenUI는 목록 배치가 끝난 뒤 높이가 생긴다. 끝을 따라가던 대화만 새 높이에 맞춘다.
  useLayoutEffect(() => {
    const el = list.current;
    if (!activated || !open || decisionsOnly || !el || !content.current) return;
    const observer = new ResizeObserver(() => {
      if (followTop.current !== null && prependHeight.current === null) followEnd(el);
    });
    observer.observe(content.current);
    observer.observe(el); // 접수 안내·정지·초안이 늘어 목록 자체가 줄어들 때도 끝을 맞춘다.
    return () => observer.disconnect();
  }, [activated, open, decisionsOnly]);

  const send = async (preset?: string) => {
    if (!preset) input.current?.flush();
    const { text, sending } = draft.read();
    if (!(preset ?? text).trim() || sending) return;
    if (!preset) input.current?.finishComposition(EMPTY_REFERENCE_VALUE);
    setError(null);
    // 전송을 시작할 때만 과거 위치를 지운다. 닫힌 서랍과 결정 목록은 대화가 열릴 때 끝을 잡는다.
    prependHeight.current = null;
    drawer.scroll.conversation = null;
    server?.conversations?.savePosition(key, null);
    if (open && !decisionsOnly && list.current) followEnd(list.current);
    drawer.setOpen(true, { decisionsOnly: false });
    input.current?.focus({ preventScroll: true });
    try {
      await draft.send(onDispatch ?? (async (body) => {
        const receipt = await dispatchObjectivePrompt(commodoreId, id, body, server);
        recordCardInstruction(cardDraftKey(commodoreId, id), receipt, server);
      }), preset);
      if (!list.current || !drawer.read().open || drawer.read().decisionsOnly) return;
      if (followTop.current !== null) followEnd(list.current);
    } catch (caught) {
      if (caught instanceof DeliveryDismissed) return;
      setError(t("commandBoard.error.sendFailed", { code: caught instanceof Error ? caught.message : "failed" }));
    }
  };

  const fillDraft = (text: string) => {
    draft.edit(text.replaceAll(CONVERSATION_REFERENCE_MARK, ""));
    input.current?.focus({ preventScroll: true });
  };

  const endDrag = (event: PointerEvent<HTMLElement>) => {
    if (drag.current?.pointer !== event.pointerId) return;
    const dy = event.clientY - drag.current.y;
    drag.current = null;
    const el = panel.current;
    if (!el) return;
    el.removeAttribute("data-dragging");
    el.style.removeProperty("transform");
    if (event.type === "pointerup" && dy >= Math.min(80, el.clientHeight * 0.24)) collapse();
  };
  const rows = decisionsOnly ? decisions : items;
  return <>
    <div className="command-board-chat-layer" data-open={open} inert={!open}>
      <button type="button" className="command-board-chat-scrim" onClick={collapse} tabIndex={-1} aria-label={t("commandBoard.chat.close")} />
      <section className="command-board-chat" data-chat-drawer={id} ref={panel} id={panelId} aria-label={t("commandBoard.chat.title")}>
        <header className="command-board-chat-head"
          onPointerDown={(event) => {
            if (event.button !== 0 || !event.isPrimary || (event.target as Element).closest("button")) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = { pointer: event.pointerId, y: event.clientY };
            panel.current?.setAttribute("data-dragging", "");
          }}
          onPointerMove={(event) => {
            if (!panel.current || drag.current?.pointer !== event.pointerId) return;
            panel.current.style.transform = `translateY(${Math.max(0, event.clientY - drag.current.y)}px)`;
          }}
          onPointerUp={endDrag} onPointerCancel={endDrag} onLostPointerCapture={endDrag}>
          <h3><SwarmGlyph mode={objective.executionMode} />{t("commandBoard.chat.title")}</h3>
          <span className="command-board-chat-people">{participants.map((speaker) => speaker.name).join(" · ")}</span>
          {!decisionsOnly && <JumpToLatest language={language} onClick={() => {
            if (list.current) followEnd(list.current);
          }} />}
          <button type="button" className="command-board-chat-filter" role="switch" aria-checked={decisionsOnly}
            onClick={() => { prependHeight.current = null; remember(); drawer.setDecisionsOnly(!decisionsOnly); }}>
            {t("commandBoard.chat.only")}<span aria-hidden="true" />
          </button>
          <button type="button" className="command-board-chat-toggle" onClick={collapse} aria-label={t("commandBoard.chat.close")}>
            <ChevronGlyph direction="down" />
          </button>
        </header>
        <div className="command-board-chat-list" ref={list} tabIndex={0} onScroll={(event) => {
          if (!open || !restoring.current.done) return;
          const el = event.currentTarget;
          if (el.scrollTop === followTop.current && !decisionsOnly) return;
          remember();
          followTop.current = !decisionsOnly && el.scrollHeight - el.clientHeight - el.scrollTop <= 2 ? el.scrollTop : null;
        }}>
          {decisionsOnly ? <p className="command-board-chat-summary">{t("commandBoard.chat.summary", { n: decisions.length })}</p>
            : (hasMore || transcriptError) && <button className="command-board-chat-older" type="button" disabled={loadingOlder}
              onClick={async () => {
                prependHeight.current = hasMore && list.current ? list.current.scrollHeight : null;
                setLoadingOlder(true);
                followTop.current = null;
                try { await loadTranscript(commodoreId, { older: hasMore, server }); } finally { setLoadingOlder(false); }
              }}>{transcriptError ? t("commandBoard.chat.retry") : ct("commodore.log.older")}</button>}
          {!rows.length && <p className="command-board-chat-empty">{decisionsOnly ? t("commandBoard.chat.noDecisions")
            : !transcriptLoaded ? ct("commodore.transcript.loading") : t("commandBoard.chat.empty")}</p>}
          {activated && <OpenUIPluginBoundary port={openUIOpen} language={language}>
            <div ref={content}>{rows.map((item) => {
              if (item.kind === "date") return <div key={item.id} className="command-board-chat-date">
                {new Date(item.at).toDateString() === today ? t("archive.day.today") : date.format(item.at)}
              </div>;
              if (item.kind === "decision") return <DecisionRow key={item.id} item={item} objective={objective} language={language} visit={visit}
                time={clock.format(item.at)} expanded={expanded.has(item.decision.id)} toggle={() => drawer.toggleDecision(item.decision.id)} />;
              const human = item.speaker.kind === "human";
              const label = item.kind === "consult" ? t("commandBoard.chat.consult") : item.kind === "ask" ? t("commandBoard.chat.ask")
                : item.kind === "message" ? null : t("commandBoard.chat.reply");
              const mission = item.consultation?.missionId;
              const index = mission ? objective.missions.findIndex((candidate) => candidate.id === mission) : -1;
              return <div key={item.id} className="command-board-chat-line" data-chat-row={item.id} data-author={item.speaker.kind}>
                {!human && <SpeakerMark speaker={item.speaker} />}
                <div className="command-board-chat-message">
                  <div className="command-board-chat-meta">
                    {!human && <b>{item.speaker.name}</b>}
                    {label && <span>{label}</span>}
                    {item.kind === "consult" && !item.consultation?.reply && <span className="command-board-chat-pending">{ot("objectives.consultations.unanswered")}</span>}
                    {index >= 0 && <span>{ot("objectives.decisions.mission", { n: index + 1 })}</span>}
                    {!item.streaming && <time>{clock.format(item.at)}</time>}
                  </div>
                  <div className="command-board-chat-bubble" data-streaming={item.streaming}>
                    {human ? <LinkText text={item.text} /> : <StreamedMarkdown
                      text={item.text} streaming={!!item.streaming} preserveStreamingDom className="markdown-body"
                      language={language} siteLinks openui onOpenUISend={send} onOpenUIDraft={fillDraft} />}
                  </div>
                </div>
              </div>;
            })}</div>
          </OpenUIPluginBoundary>}
        </div>
      </section>
    </div>
    <ConversationComposer recipient={name} objective={objective} draft={draft} open={open} seen={seen} footer={footer} input={input} list={list} trigger={trigger} language={language}
      recipientMark={board && !navigation && <CommandBoardRecipient commodoreId={commodoreId} running={view?.run.phase === "turn"} label={name} title={name} />}
      panelId={panelId} hasMessages={items.length > 0} pending={pending} error={error} send={send} flow={flow}
      stop={turnId && <ComposerStopButton key={turnId} aria-label={stopLabel}
        title={stopLabel} disabled={stopping} onClick={() => void stopTurn()}>
        {stopLabel}
      </ComposerStopButton>} />
  </>;
}

/** 빠른 지시와 초안은 공유하되, 한 글자마다 대화 목록 전체를 다시 그리지는 않는다. */
function ConversationComposer({ recipient, recipientMark, objective, draft, open, seen, footer, input, list, trigger, language, panelId, hasMessages, pending, error, send, flow, stop }: {
  recipient: string;
  recipientMark: ReactNode;
  objective: Objective;
  draft: ReturnType<typeof getQuickDraft>; open: boolean; seen: boolean; language: "en" | "ko"; panelId: string;
  footer: RefObject<HTMLElement | null>; input: RefObject<CommodoreReferenceInputHandle | null>; list: RefObject<HTMLDivElement | null>; trigger: RefObject<HTMLButtonElement | null>;
  hasMessages: boolean; pending: boolean; error: string | null; send: () => Promise<void>; flow?: ReactNode; stop?: ReactNode;
}) {
  const t = useT();
  const ct = getCommodoreT(language);
  const ot = getT(language);
  const delivery = useMessageDelivery(cardDraftKey(objective.commodoreId, objective.id));
  const value = useSyncExternalStore(draft.subscribe, draft.read, draft.read);
  const { text, sending } = value;
  const [settingError, setSettingError] = useState<string | null>(null);
  const placeholder = t("commandBoard.chat.recipient", { name: recipient });
  const hasText = !!text.trim();
  const showRecipient = !!recipientMark && hasText;
  const sendButton = (open || hasText) && <button type="submit" className="command-board-sheet-send" aria-label={ct("commodore.panel.composerSend")} disabled={sending || delivery?.busy || !hasText}>
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 12.5V3.5M4.2 7.2 8 3.4l3.8 3.8" />
    </svg>
  </button>;
  const showDot = !open && (pending || (!seen && hasMessages));
  return (
    <footer ref={footer} className="command-board-sheet-footer" data-chat-drawer={objective.id}>
      {(error || settingError) && <p className="command-board-error" role="alert">{error || settingError}</p>}
      {flow}
      <DeliveryNotice delivery={delivery} editor={draft.editor} hasDraft={hasText} language={language} openChat={open ? undefined : () => draft.drawer.setOpen(true)} />
      {stop}
      <form className="command-board-sheet-composer"
        data-recipient={showRecipient ? (text.includes("\n") ? "below" : "inline") : undefined}
        onSubmit={(event) => { event.preventDefault(); void send(); }}>
        {showDot && <span className="command-board-chat-dot" data-pending={pending} title={pending ? ot("objectives.consultations.unanswered") : t("commandBoard.chat.title")} />}
        <CommodoreReferenceInput ref={input} t={ct} theaterId={objective.commodoreId} threadObjectiveId={objective.id}
          className="command-board-sheet-input" value={value}
          onChange={(next) => { setSettingError(null); draft.edit(next); }}
          onSettingError={(caught) => setSettingError(ct("commodore.failed", { code: caught instanceof Error ? caught.message : "failed" }))}
          placeholder={placeholder} ariaLabel={placeholder}
          onFocus={() => { if (!open) draft.drawer.setOpen(true); }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229 || isPhoneTouchEnterNewline()) return;
            event.preventDefault();
            if (!event.repeat) void send();
          }} />
        <button type="button" ref={trigger} className="command-board-chat-toggle" hidden={open || hasText} aria-controls={panelId} aria-expanded={open}
          aria-label={t("commandBoard.chat.open")} onClick={() => { draft.drawer.setOpen(true); requestAnimationFrame(() => list.current?.focus({ preventScroll: true })); }}>
          <ChevronGlyph direction="up" />
        </button>
        {showRecipient ? (
          <span className="command-board-sheet-dispatch">{recipientMark}{sendButton}</span>
        ) : sendButton}
      </form>
    </footer>
  );
}
